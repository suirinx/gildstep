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
 *   2. Intraday estimated NAV (`fundgz.1234567.com.cn`) is STRICTLY flagged `isEstimatedNav=true`,
 *      `priceType="estimated_nav"`, `quality="pending_nav"` and NEVER used to fabricate confirmed shares
 *      or overwrite official historical NAV!
 * - Redline #8: `firstAvailableAt` for official Chinese fund NAV is set to 21:00 Asia/Shanghai (13:00Z)
 *   on `navDate` so Point-in-Time historical valuations before evening NAV publication never peek ahead!
 */
class CnFundOfficialNavProvider(
    private val officialNavBaseUrl: String = DEFAULT_OFFICIAL_NAV_BASE_URL,
    private val estimatedNavBaseUrl: String = DEFAULT_ESTIMATED_NAV_BASE_URL,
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

    /**
     * Fetches intraday estimated NAV preview ONLY — NEVER treated as confirmed official NAV!
     */
    suspend fun fetchIntradayEstimatedNavPreview(identity: InstrumentIdentity): UnifiedQuote? = withContext(Dispatchers.IO) {
        if (identity.market != "CN_OTC_FUND") return@withContext null
        val fundCode = identity.providerSymbolMap["eastmoney_otc_nav"] ?: identity.standardSymbol
        val url = "${estimatedNavBaseUrl.trimEnd('/')}/js/$fundCode.js"
        NetworkPolicies.assertOutboundUrl(NetworkPolicyId.MARKET_DATA_POLICY, url, validationOptions)

        val req = Request.Builder()
            .url(url)
            .header("User-Agent", "Mozilla/5.0")
            .get()
            .build()

        client.newCall(req).execute().use { resp ->
            if (!resp.isSuccessful) return@withContext null
            val body = resp.body?.string().orEmpty()
            parseEstimatedNavJsonp(identity, fundCode, body, nowProvider())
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

        // Official CN OTC fund NAV is published after market close (~21:00 Asia/Shanghai = 13:00Z).
        // Enforce Redline #8: firstAvailableAt is 13:00Z on navDate (no intraday look-ahead bias!).
        val firstAvailableAt = runCatching {
            LocalDate.parse(navDate).atTime(21, 0).atZone(ZoneId.of("Asia/Shanghai")).toInstant().toString()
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

    internal fun parseEstimatedNavJsonp(
        identity: InstrumentIdentity,
        fundCode: String,
        body: String,
        fetchedInstant: Instant,
    ): UnifiedQuote? {
        val start = body.indexOf('{')
        val end = body.lastIndexOf('}')
        if (start < 0 || end <= start) return null
        val obj = runCatching { json.parseToJsonElement(body.substring(start, end + 1)).jsonObject }.getOrNull()
            ?: return null

        val gsz = obj["gsz"]?.jsonPrimitive?.content?.trim().orEmpty()
        val dwjz = obj["dwjz"]?.jsonPrimitive?.content?.trim().orEmpty()
        val gztime = obj["gztime"]?.jsonPrimitive?.content?.trim().orEmpty()
        val estScaled = (MoneyMath.parseScaledPrice(gsz) as? MoneyParseResult.Ok)?.value
            ?.takeIf { it > 0L } ?: return null
        val prevNavScaled = (MoneyMath.parseScaledPrice(dwjz) as? MoneyParseResult.Ok)?.value
            ?.takeIf { it > 0L }
        val changeBps = if (prevNavScaled != null && prevNavScaled > 0L) {
            MoneyMath.mulDivHalfEven(estScaled - prevNavScaled, MoneyMath.BPS_SCALE, prevNavScaled).toInt()
        } else {
            null
        }

        val zone = ZoneId.of("Asia/Shanghai")
        val observedInstant = runCatching {
            LocalDateTime.parse(gztime, DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm")).atZone(zone).toInstant()
        }.getOrNull()
        val tradeDate = (observedInstant ?: fetchedInstant).atZone(zone).toLocalDate()
            .format(DateTimeFormatter.ISO_LOCAL_DATE)

        return UnifiedQuote(
            instrumentId = identity.identityKey,
            source = "eastmoney_otc_est",
            originalSymbol = fundCode,
            market = "CN_OTC_FUND",
            currency = "CNY",
            priceUnit = "unit_nav",
            priceScaled = estScaled,
            prevCloseScaled = prevNavScaled,
            changeBps = changeBps,
            priceType = "estimated_nav",
            marketTradeDate = tradeDate,
            observedAt = observedInstant?.toString(),
            fetchedAt = fetchedInstant.toString(),
            quality = "pending_nav",
            firstAvailableAt = observedInstant?.toString() ?: fetchedInstant.toString(),
            navDate = obj["jzrq"]?.jsonPrimitive?.content,
            isEstimatedNav = true,
        )
    }

    companion object {
        const val DEFAULT_OFFICIAL_NAV_BASE_URL = "https://api.fund.eastmoney.com"
        const val DEFAULT_ESTIMATED_NAV_BASE_URL = "https://fundgz.1234567.com.cn"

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
