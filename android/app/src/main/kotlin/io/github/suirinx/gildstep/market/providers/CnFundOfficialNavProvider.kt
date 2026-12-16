package io.github.suirinx.gildstep.market.providers

import io.github.suirinx.gildstep.domain.money.InstrumentIdentity
import io.github.suirinx.gildstep.domain.money.MoneyMath
import io.github.suirinx.gildstep.domain.money.MoneyParseResult
import io.github.suirinx.gildstep.market.models.MarketRedlineException
import io.github.suirinx.gildstep.market.models.UnifiedQuote
import io.github.suirinx.gildstep.sync.NetworkPolicies
import io.github.suirinx.gildstep.sync.NetworkPolicyId
import io.github.suirinx.gildstep.sync.PolicyValidationOptions
import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.OkHttpClient
import okhttp3.Request

data class PendingFundShareConfirmationResult(
    val confirmed: Boolean,
    val confirmedSharesScaled: Long? = null,
    val officialNavScaled: Long? = null,
    val navDate: String? = null,
    val pendingReason: String? = null,
)

/**
 * China OTC Mutual Fund Official NAV Provider (`CN_OTC_FUND`) under `MARKET_DATA_POLICY`:
 * - Redline #7 strictly enforced:
 *   1. Official confirmed NAV (`priceType="official_nav"`, `quality="official_nav"`, `isEstimatedNav=false`)
 *      is fetched from `api.fund.eastmoney.com` and persisted to `quote_snapshots` & `quote_history`.
 *   2. Any estimated/reference NAV (`isEstimatedNav=true`, `priceType="estimated_nav"`) is strictly isolated
 *      and NEVER used to fabricate confirmed shares or overwrite official historical NAV!
 * - Redline #8: `firstAvailableAt` for official Chinese fund NAV uses the evening publish instant when
 *   fetched later or `fetchedInstant` when observed live on `navDate` (never future-dating already-published NAV,
 *   while preserving no-look-ahead protection for intraday queries prior to official publication!).
 */
class CnFundOfficialNavProvider(
    private val officialNavBaseUrl: String = DEFAULT_OFFICIAL_NAV_BASE_URL,
    private val validationOptions: PolicyValidationOptions = PolicyValidationOptions(),
    private val client: OkHttpClient = NetworkPolicies.buildClient(NetworkPolicyId.MARKET_DATA_POLICY, 6_000L, 6_000L),
    private val nowProvider: () -> Instant = { Instant.now() },
) {
    val sourceId: String = "eastmoney_otc_nav"
    private val json = Json { ignoreUnknownKeys = true }

    /**
     * Fetches official confirmed NAV (`DWJZ` + `FSRQ`) from `api.fund.eastmoney.com`.
     */
    suspend fun fetchOfficialNav(identity: InstrumentIdentity): UnifiedQuote? = withContext(Dispatchers.IO) {
        if (identity.market != "CN_OTC_FUND") return@withContext null
        val fundCode = identity.providerSymbolMap["eastmoney_otc_nav"] ?: identity.standardSymbol
        val url = "${officialNavBaseUrl.trimEnd('/')}/f10/lsjz?fundCode=$fundCode&pageIndex=1&pageSize=2"
        NetworkPolicies.assertOutboundUrl(NetworkPolicyId.MARKET_DATA_POLICY, url, validationOptions)

        val req = Request.Builder()
            .url(url)
            .header("Referer", "https://fundf10.eastmoney.com/")
            .header("User-Agent", "Mozilla/5.0")
            .get()
            .build()

        client.newCall(req).execute().use { resp ->
            if (!resp.isSuccessful) return@withContext null
            val body = resp.body?.string().orEmpty()
            parseOfficialNavJson(identity, fundCode, body, nowProvider())
        }
    }

    internal fun parseOfficialNavJson(
        identity: InstrumentIdentity,
        fundCode: String,
        body: String,
        fetchedInstant: Instant,
    ): UnifiedQuote? {
        val root = runCatching { json.parseToJsonElement(body).jsonObject }.getOrNull() ?: return null
        val list = root["Data"]?.jsonObject?.get("LSJZList")?.jsonArray ?: return null
        val latest = list.firstOrNull()?.jsonObject ?: return null

        val navStr = latest["DWJZ"]?.jsonPrimitive?.content?.trim().orEmpty()
        val navDate = latest["FSRQ"]?.jsonPrimitive?.content?.trim().orEmpty()
        if (navStr.isBlank() || navDate.isBlank()) return null

        val navScaled = (MoneyMath.parseScaledPrice(navStr) as? MoneyParseResult.Ok)?.value
            ?.takeIf { it > 0L } ?: return null
        val prevNavScaled = list.getOrNull(1)?.jsonObject?.get("DWJZ")?.jsonPrimitive?.content?.trim()
            ?.let { (MoneyMath.parseScaledPrice(it) as? MoneyParseResult.Ok)?.value }
            ?.takeIf { it > 0L }
        val changeBps = if (prevNavScaled != null && prevNavScaled > 0L) {
            MoneyMath.mulDivHalfEven(navScaled - prevNavScaled, MoneyMath.BPS_SCALE, prevNavScaled).toInt()
        } else {
            null
        }

        // Redline #8 (No look-ahead bias without future-dating live evening NAV):
        // Official CN OTC fund NAV is published after market close (15:00 CST, typically 19:00-21:00 CST).
        // - If fetched on a later date than `navDate`, anchor at 20:00 Asia/Shanghai (12:00Z) on `navDate`.
        // - If fetched on `navDate` after 15:00 CST, use exact `fetchedInstant` (so live 19:30 NAV isn't hidden until 21:00!).
        // - If fetched on `navDate` before 15:00 CST, clamp no earlier than 20:00 CST on `navDate` (protects intraday Point-in-Time replay).
        val firstAvailableAt = runCatching {
            val zone = ZoneId.of("Asia/Shanghai")
            val parsedNavDate = LocalDate.parse(navDate)
            val closeCutoff = parsedNavDate.atTime(15, 0).atZone(zone).toInstant()
            val eveningAnchor = parsedNavDate.atTime(20, 0).atZone(zone).toInstant()
            val fetchedDate = fetchedInstant.atZone(zone).toLocalDate()
            when {
                fetchedDate.isAfter(parsedNavDate) -> eveningAnchor
                fetchedInstant.isAfter(closeCutoff) -> fetchedInstant
                else -> eveningAnchor
            }.toString()
        }.getOrElse { fetchedInstant.toString() }

        return UnifiedQuote(
            instrumentId = identity.identityKey,
            source = sourceId,
            originalSymbol = fundCode,
            market = "CN_OTC_FUND",
            currency = "CNY",
            priceUnit = "unit_nav",
            priceScaled = navScaled,
            prevCloseScaled = prevNavScaled,
            changeBps = changeBps,
            priceType = "official_nav",
            marketTradeDate = navDate,
            observedAt = firstAvailableAt,
            fetchedAt = fetchedInstant.toString(),
            quality = "official_nav",
            firstAvailableAt = firstAvailableAt,
            navDate = navDate,
            isEstimatedNav = false,
        )
    }

    companion object {
        const val DEFAULT_OFFICIAL_NAV_BASE_URL = "https://api.fund.eastmoney.com"

        /**
         * Builds an isolated non-official reference estimate [UnifiedQuote] (Redline #7) strictly
         * marked `isEstimatedNav = true`, `priceType = "estimated_nav"`, `quality = "pending_nav"`
         * so it can NEVER overwrite official NAV or confirm pending fund subscriptions.
         */
        fun buildIsolatedReferenceEstimateQuote(
            identity: InstrumentIdentity,
            estimatedNavScaled: Long,
            prevOfficialNavScaled: Long?,
            tradeDate: String,
            observedAtUtc: String,
            fetchedAtUtc: String,
            navDate: String? = null,
        ): UnifiedQuote {
            val changeBps = if (prevOfficialNavScaled != null && prevOfficialNavScaled > 0L) {
                MoneyMath.mulDivHalfEven(
                    estimatedNavScaled - prevOfficialNavScaled,
                    MoneyMath.BPS_SCALE,
                    prevOfficialNavScaled,
                ).toInt()
            } else {
                null
            }
            return UnifiedQuote(
                instrumentId = identity.identityKey,
                source = "reference_estimate",
                originalSymbol = identity.standardSymbol,
                market = "CN_OTC_FUND",
                currency = "CNY",
                priceUnit = "unit_nav",
                priceScaled = estimatedNavScaled,
                prevCloseScaled = prevOfficialNavScaled,
                changeBps = changeBps,
                priceType = "estimated_nav",
                marketTradeDate = tradeDate,
                observedAt = observedAtUtc,
                fetchedAt = fetchedAtUtc,
                quality = "pending_nav",
                firstAvailableAt = observedAtUtc,
                navDate = navDate,
                isEstimatedNav = true,
            )
        }

        /**
         * Redline #7 Gate: Evaluates whether a pending OTC fund subscription (`FUND_SUBSCRIBE_PENDING`)
         * can confirm shares against [candidateQuote].
         * STRICTLY refuses estimated NAV or stale NAV older than [subscriptionTradeDate] — NEVER fabricates shares!
         */
        fun confirmPendingSubscriptionShares(
            netSubscriptionAmountMinor: Long,
            subscriptionTradeDate: String,
            candidateQuote: UnifiedQuote?,
        ): PendingFundShareConfirmationResult {
            require(netSubscriptionAmountMinor > 0L) { "Subscription net amount must be positive" }
            if (candidateQuote == null) {
                return PendingFundShareConfirmationResult(
                    confirmed = false,
                    pendingReason = "Official NAV not yet published for $subscriptionTradeDate",
                )
            }
            if (candidateQuote.isEstimatedNav || candidateQuote.priceType != "official_nav") {
                throw MarketRedlineException(
                    "Redline #7: Cannot confirm OTC fund shares using estimated/non-official NAV (${candidateQuote.priceType})",
                )
            }
            val quoteNavDate = candidateQuote.navDate ?: candidateQuote.marketTradeDate
            if (quoteNavDate < subscriptionTradeDate) {
                return PendingFundShareConfirmationResult(
                    confirmed = false,
                    pendingReason = "Latest official NAV date ($quoteNavDate) precedes subscription trade date ($subscriptionTradeDate)",
                )
            }
            // Shares (QTY_SCALE=1e8) = (netMinor / 100) / (navScaled / 1e6) * 1e8 = netMinor * 1e12 / navScaled
            val sharesScaled = MoneyMath.mulDivHalfEven(
                netSubscriptionAmountMinor,
                1_000_000_000_000L,
                candidateQuote.priceScaled,
            )
            return PendingFundShareConfirmationResult(
                confirmed = true,
                confirmedSharesScaled = sharesScaled,
                officialNavScaled = candidateQuote.priceScaled,
                navDate = quoteNavDate,
            )
        }
    }
}
