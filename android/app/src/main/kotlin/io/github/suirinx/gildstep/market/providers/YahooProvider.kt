package io.github.suirinx.gildstep.market.providers

import io.github.suirinx.gildstep.domain.money.InstrumentIdentity
import io.github.suirinx.gildstep.domain.money.MoneyMath
import io.github.suirinx.gildstep.domain.money.MoneyParseResult
import io.github.suirinx.gildstep.market.models.MarketQuoteRedlines
import io.github.suirinx.gildstep.market.models.UnifiedQuote
import io.github.suirinx.gildstep.sync.NetworkPolicies
import io.github.suirinx.gildstep.sync.NetworkPolicyId
import io.github.suirinx.gildstep.sync.PolicyValidationOptions
import java.net.URLEncoder
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import okhttp3.OkHttpClient
import okhttp3.Request

/**
 * Yahoo Finance v8 Chart Quote Provider (`query1.finance.yahoo.com`) under `MARKET_DATA_POLICY`:
 * - Supports `US`, `HK`, `JP`, `KR`, `GOLD_INTL` (`XAUUSD=X` spot ONLY), and global stocks/ETFs.
 * - Strictly enforces Redline #2: rejects `GC=F` / `*=F` / `instrumentType == "FUTURE"`!
 * - Strictly enforces 13-field contract: `observedAt` stays `null` if `regularMarketTime` is omitted!
 */
class YahooProvider(
    private val baseUrl: String = DEFAULT_BASE_URL,
    private val validationOptions: PolicyValidationOptions = PolicyValidationOptions(),
    private val client: OkHttpClient = NetworkPolicies.buildClient(NetworkPolicyId.MARKET_DATA_POLICY, 6_000L, 6_000L),
    private val nowProvider: () -> Instant = { Instant.now() },
) {
    val sourceId: String = "yahoo"
    private val json = Json { ignoreUnknownKeys = true }

    suspend fun fetchQuote(identity: InstrumentIdentity): UnifiedQuote? = withContext(Dispatchers.IO) {
        val yahooSym = identity.providerSymbolMap["yahoo"] ?: return@withContext null
        // Redline #2: strictly forbid futures symbols (e.g. GC=F) for spot instruments!
        MarketQuoteRedlines.assertNotFuturesOrPerpetual(identity.standardSymbol)
        MarketQuoteRedlines.assertNotFuturesOrPerpetual(yahooSym)

        val encoded = io.github.suirinx.gildstep.market.YahooQuoteNormalizer.encodeYahooPathSymbol(yahooSym)
        val url = "${baseUrl.trimEnd('/')}/v8/finance/chart/$encoded?interval=1d&range=5d"
        NetworkPolicies.assertOutboundUrl(NetworkPolicyId.MARKET_DATA_POLICY, url, validationOptions)

        val req = Request.Builder()
            .url(url)
            .header("User-Agent", "Mozilla/5.0")
            .get()
            .build()

        client.newCall(req).execute().use { resp ->
            if (!resp.isSuccessful) return@withContext null
            val body = resp.body?.string().orEmpty()
            parseYahooChartJson(identity, yahooSym, body, nowProvider())
        }
    }

    internal fun parseYahooChartJson(
        identity: InstrumentIdentity,
        yahooSym: String,
        body: String,
        fetchedInstant: Instant,
    ): UnifiedQuote? {
        val root = runCatching { json.parseToJsonElement(body).jsonObject }.getOrNull() ?: return null
        val result0 = root["chart"]?.jsonObject?.get("result")?.jsonArray?.firstOrNull()?.jsonObject ?: return null
        val meta = result0["meta"]?.jsonObject ?: return null

        // Redline #2: reject futures instrumentType returned by provider
        val instrumentType = meta["instrumentType"]?.jsonPrimitive?.content
        MarketQuoteRedlines.assertNotFuturesOrPerpetual(yahooSym, quoteType = instrumentType)

        val rawPrice = meta["regularMarketPrice"]?.jsonPrimitive?.doubleOrNull ?: return null
        if (!rawPrice.isFinite() || rawPrice <= 0.0) return null
        val priceScaled = doubleToScaledPrice(rawPrice) ?: return null

        val tzName = meta["exchangeTimezoneName"]?.jsonPrimitive?.content ?: identity.tradingTimezone
        val zone = runCatching { ZoneId.of(tzName) }.getOrDefault(ZoneId.of("UTC"))

        // Round 6 R6-01/R6-03: NEVER use multi-day `meta.chartPreviousClose` on 5d ranges!
        val prevClose = io.github.suirinx.gildstep.market.YahooQuoteNormalizer.resolveSafePreviousClose(
            resultObj = result0,
            rangeIsMultiDay = true,
            fallbackZone = zone,
        )
        val prevCloseScaled = prevClose?.takeIf { it.isFinite() && it > 0.0 }?.let { doubleToScaledPrice(it) }
        val changeBps = if (prevCloseScaled != null && prevCloseScaled > 0L) {
            MoneyMath.mulDivHalfEven(priceScaled - prevCloseScaled, MoneyMath.BPS_SCALE, prevCloseScaled).toInt()
        } else {
            null
        }

        // CRITICAL: observedAt MUST remain null when regularMarketTime is omitted!
        val regTimeSec = meta["regularMarketTime"]?.jsonPrimitive?.longOrNull?.takeIf { it > 1_000_000_000L }
        val observedInstant = regTimeSec?.let { Instant.ofEpochSecond(it) }
        val observedAt = observedInstant?.toString()
        val fetchedAt = fetchedInstant.toString()

        val tradeDate = (observedInstant ?: fetchedInstant).atZone(zone).toLocalDate()
            .format(DateTimeFormatter.ISO_LOCAL_DATE)

        val currency = meta["currency"]?.jsonPrimitive?.content?.uppercase() ?: identity.currency
        MarketQuoteRedlines.assertGoldUnitAndCurrency(identity, currency, identity.quoteUnit)

        return UnifiedQuote(
            instrumentId = identity.identityKey,
            source = sourceId,
            originalSymbol = yahooSym,
            market = identity.market,
            currency = currency,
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
        val formatted = String.format(java.util.Locale.US, "%.6f", v)
        return (MoneyMath.parseScaledPrice(formatted) as? MoneyParseResult.Ok)?.value
    }

    companion object {
        const val DEFAULT_BASE_URL = "https://query1.finance.yahoo.com"
    }
}
