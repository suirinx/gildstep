package io.github.suirinx.gildstep.market.providers

import io.github.suirinx.gildstep.domain.money.InstrumentIdentity
import io.github.suirinx.gildstep.domain.money.MoneyMath
import io.github.suirinx.gildstep.domain.money.MoneyParseResult
import io.github.suirinx.gildstep.market.models.MarketQuoteRedlines
import io.github.suirinx.gildstep.market.models.UnifiedQuote
import io.github.suirinx.gildstep.sync.NetworkPolicies
import io.github.suirinx.gildstep.sync.NetworkPolicyId
import io.github.suirinx.gildstep.sync.PolicyValidationOptions
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import okhttp3.OkHttpClient
import okhttp3.Request

/**
 * EastMoney real-time spot quote provider (`push2.eastmoney.com`) under `MARKET_DATA_POLICY`:
 * - Supports `CN_A` (incl. BSE `920xxx -> 0.920xxx`), `CN_ETF`, `HK` (`116.xxxxx`),
 *   `GOLD_CN` SGE (`118.AU9999`, `CNY/gram`), and `GOLD_INTL` (`122.XAU`, `USD/oz`).
 * - Strictly enforces Redline #1 (SGE `CNY/gram` vs XAU `USD/oz`) and Redline #2 (zero futures substitution).
 * - Leaves `observedAt = null` whenever `f86` epoch seconds is absent!
 */
class EastMoneyProvider(
    private val baseUrl: String = DEFAULT_BASE_URL,
    private val validationOptions: PolicyValidationOptions = PolicyValidationOptions(),
    private val client: OkHttpClient = NetworkPolicies.buildClient(NetworkPolicyId.MARKET_DATA_POLICY, 6_000L, 6_000L),
    private val nowProvider: () -> Instant = { Instant.now() },
) {
    val sourceId: String = "eastmoney"
    private val json = Json { ignoreUnknownKeys = true }

    suspend fun fetchQuote(identity: InstrumentIdentity): UnifiedQuote? = withContext(Dispatchers.IO) {
        val secid = identity.providerSymbolMap["eastmoney"] ?: return@withContext null
        MarketQuoteRedlines.assertNotFuturesOrPerpetual(identity.standardSymbol)
        MarketQuoteRedlines.assertNotFuturesOrPerpetual(secid)

        val url = "${baseUrl.trimEnd('/')}/api/qt/stock/get?secid=$secid&fields=f43,f57,f58,f59,f60,f86,f170"
        NetworkPolicies.assertOutboundUrl(NetworkPolicyId.MARKET_DATA_POLICY, url, validationOptions)

        val req = Request.Builder()
            .url(url)
            .header("User-Agent", "Mozilla/5.0")
            .get()
            .build()

        client.newCall(req).execute().use { resp ->
            if (!resp.isSuccessful) return@withContext null
            val body = resp.body?.string().orEmpty()
            parseEastMoneyJson(identity, secid, body, nowProvider())
        }
    }

    internal fun parseEastMoneyJson(
        identity: InstrumentIdentity,
        secid: String,
        body: String,
        fetchedInstant: Instant,
    ): UnifiedQuote? {
        val root = runCatching { json.parseToJsonElement(body).jsonObject }.getOrNull() ?: return null
        val data = root["data"]?.jsonObject ?: return null

        val decimals = data["f59"]?.jsonPrimitive?.intOrNull ?: 2
        val divisor = Math.pow(10.0, decimals.toDouble())
        val rawPrice = data["f43"]?.jsonPrimitive?.doubleOrNull ?: return null
        if (rawPrice <= 0.0) return null

        val priceVal = rawPrice / divisor
        val priceScaled = doubleToScaledPrice(priceVal) ?: return null

        val prevCloseRaw = data["f60"]?.jsonPrimitive?.doubleOrNull
        val prevCloseScaled = if (prevCloseRaw != null && prevCloseRaw > 0.0) {
            doubleToScaledPrice(prevCloseRaw / divisor)
        } else {
            null
        }
        val changeBps = if (prevCloseScaled != null && prevCloseScaled > 0L) {
            MoneyMath.mulDivHalfEven(priceScaled - prevCloseScaled, MoneyMath.BPS_SCALE, prevCloseScaled).toInt()
        } else {
            data["f170"]?.jsonPrimitive?.intOrNull // f170 is percentage * 100 == bps
        }

        // f86 is UNIX epoch seconds; NEVER fabricate observedAt when missing!
        val f86Sec = data["f86"]?.jsonPrimitive?.longOrNull?.takeIf { it > 1_000_000_000L }
        val observedInstant = f86Sec?.let { Instant.ofEpochSecond(it) }
        val observedAt = observedInstant?.toString()
        val fetchedAt = fetchedInstant.toString()

        val zone = runCatching { ZoneId.of(identity.tradingTimezone) }.getOrDefault(ZoneId.of("UTC"))
        val tradeDate = (observedInstant ?: fetchedInstant).atZone(zone).toLocalDate()
            .format(DateTimeFormatter.ISO_LOCAL_DATE)

        // Redline #1 check for Gold markets
        MarketQuoteRedlines.assertGoldUnitAndCurrency(identity, identity.currency, identity.quoteUnit)

        return UnifiedQuote(
            instrumentId = identity.identityKey,
            source = sourceId,
            originalSymbol = secid,
            market = identity.market,
            currency = identity.currency,
            priceUnit = identity.quoteUnit,
            priceScaled = priceScaled,
            prevCloseScaled = prevCloseScaled,
            changeBps = changeBps,
            priceType = "spot",
            marketTradeDate = tradeDate,
            observedAt = observedAt,
            fetchedAt = fetchedAt,
            quality = "live",
            firstAvailableAt = observedAt ?: fetchedAt,
        )
    }

    private fun doubleToScaledPrice(v: Double): Long? {
        if (!v.isFinite() || v <= 0.0) return null
        val formatted = String.format(java.util.Locale.US, "%.6f", v)
        return (MoneyMath.parseScaledPrice(formatted) as? MoneyParseResult.Ok)?.value
    }

    companion object {
        const val DEFAULT_BASE_URL = "https://push2.eastmoney.com"
    }
}
