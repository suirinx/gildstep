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
import java.time.ZoneOffset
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
 * Spot-ONLY Cryptocurrency Quote Provider (OKX / Binance / CoinGecko) under `MARKET_DATA_POLICY`:
 * - Enforces Redline #2: STRICTLY rejects perpetual/swap/futures contracts (`-SWAP`, `-PERP`, `instType != SPOT`).
 * - Enforces Redline #3: Explicitly preserves `quoteCurrencyRaw` (`"USDT"` vs `"USD"`) so UI & valuation
 *   NEVER silently confuse USDT stablecoin spot quotes with USD fiat quotes!
 */
class CryptoProvider(
    private val okxBaseUrl: String = DEFAULT_OKX_BASE_URL,
    private val binanceBaseUrl: String = DEFAULT_BINANCE_BASE_URL,
    private val coinGeckoBaseUrl: String = DEFAULT_COINGECKO_BASE_URL,
    private val validationOptions: PolicyValidationOptions = PolicyValidationOptions(),
    private val client: OkHttpClient = NetworkPolicies.buildClient(NetworkPolicyId.MARKET_DATA_POLICY, 6_000L, 6_000L),
    private val nowProvider: () -> Instant = { Instant.now() },
) {
    val sourceId: String = "crypto"
    private val json = Json { ignoreUnknownKeys = true }

    suspend fun fetchFromOkx(identity: InstrumentIdentity, instIdOverride: String? = null): UnifiedQuote? =
        withContext(Dispatchers.IO) {
            val instId = instIdOverride ?: identity.providerSymbolMap["okx"] ?: return@withContext null
            MarketQuoteRedlines.assertNotFuturesOrPerpetual(identity.standardSymbol)
            MarketQuoteRedlines.assertNotFuturesOrPerpetual(instId)

            val url = "${okxBaseUrl.trimEnd('/')}/api/v5/market/ticker?instId=$instId"
            NetworkPolicies.assertOutboundUrl(NetworkPolicyId.MARKET_DATA_POLICY, url, validationOptions)

            val req = Request.Builder().url(url).get().build()
            client.newCall(req).execute().use { resp ->
                if (!resp.isSuccessful) return@withContext null
                parseOkxJson(identity, instId, resp.body?.string().orEmpty(), nowProvider())
            }
        }

    suspend fun fetchFromBinance(identity: InstrumentIdentity, symbolOverride: String? = null): UnifiedQuote? =
        withContext(Dispatchers.IO) {
            val sym = symbolOverride ?: identity.providerSymbolMap["binance"] ?: return@withContext null
            MarketQuoteRedlines.assertNotFuturesOrPerpetual(identity.standardSymbol)
            MarketQuoteRedlines.assertNotFuturesOrPerpetual(sym)

            val url = "${binanceBaseUrl.trimEnd('/')}/api/v3/ticker/24hr?symbol=$sym"
            NetworkPolicies.assertOutboundUrl(NetworkPolicyId.MARKET_DATA_POLICY, url, validationOptions)

            val req = Request.Builder().url(url).get().build()
            client.newCall(req).execute().use { resp ->
                if (!resp.isSuccessful) return@withContext null
                parseBinanceJson(identity, sym, resp.body?.string().orEmpty(), nowProvider())
            }
        }

    suspend fun fetchFromCoinGecko(identity: InstrumentIdentity): UnifiedQuote? =
        withContext(Dispatchers.IO) {
            val slug = identity.providerSymbolMap["coingecko"] ?: return@withContext null
            MarketQuoteRedlines.assertNotFuturesOrPerpetual(identity.standardSymbol)

            val url = "${coinGeckoBaseUrl.trimEnd('/')}/api/v3/simple/price?ids=$slug&vs_currencies=usd&include_24hr_change=true&include_last_updated_at=true"
            NetworkPolicies.assertOutboundUrl(NetworkPolicyId.MARKET_DATA_POLICY, url, validationOptions)

            val req = Request.Builder().url(url).get().build()
            client.newCall(req).execute().use { resp ->
                if (!resp.isSuccessful) return@withContext null
                parseCoinGeckoJson(identity, slug, resp.body?.string().orEmpty(), nowProvider())
            }
        }

    internal fun parseOkxJson(
        identity: InstrumentIdentity,
        instId: String,
        body: String,
        fetchedInstant: Instant,
    ): UnifiedQuote? {
        val root = runCatching { json.parseToJsonElement(body).jsonObject }.getOrNull() ?: return null
        val row = root["data"]?.jsonArray?.firstOrNull()?.jsonObject ?: return null

        val instType = row["instType"]?.jsonPrimitive?.content
        MarketQuoteRedlines.assertNotFuturesOrPerpetual(instId, quoteType = instType)

        val lastStr = row["last"]?.jsonPrimitive?.content ?: return null
        val priceScaled = (MoneyMath.parseScaledPrice(lastStr) as? MoneyParseResult.Ok)?.value
            ?.takeIf { it > 0L } ?: return null
        val openStr = row["open24h"]?.jsonPrimitive?.content
        val prevCloseScaled = openStr?.let { (MoneyMath.parseScaledPrice(it) as? MoneyParseResult.Ok)?.value }
            ?.takeIf { it > 0L }
        val changeBps = if (prevCloseScaled != null && prevCloseScaled > 0L) {
            MoneyMath.mulDivHalfEven(priceScaled - prevCloseScaled, MoneyMath.BPS_SCALE, prevCloseScaled).toInt()
        } else {
            null
        }

        val tsMs = row["ts"]?.jsonPrimitive?.content?.toLongOrNull()?.takeIf { it > 1_000_000_000_000L }
        val observedInstant = tsMs?.let { Instant.ofEpochMilli(it) }
        val observedAt = observedInstant?.toString()
        val fetchedAt = fetchedInstant.toString()
        val tradeDate = (observedInstant ?: fetchedInstant).atZone(ZoneOffset.UTC).toLocalDate()
            .format(DateTimeFormatter.ISO_LOCAL_DATE)

        // Redline #3: Explicitly identify USDT vs USD raw quote denomination
        val rawQuoteCurrency = instId.substringAfter('-', "USDT").uppercase()

        return UnifiedQuote(
            instrumentId = identity.identityKey,
            source = "okx",
            originalSymbol = instId,
            market = "CRYPTO",
            currency = "USD",
            priceUnit = "coin",
            priceScaled = priceScaled,
            prevCloseScaled = prevCloseScaled,
            changeBps = changeBps,
            priceType = "spot",
            marketTradeDate = tradeDate,
            observedAt = observedAt,
            fetchedAt = fetchedAt,
            quality = "live",
            firstAvailableAt = observedAt ?: fetchedAt,
            quoteCurrencyRaw = rawQuoteCurrency,
        )
    }

    internal fun parseBinanceJson(
        identity: InstrumentIdentity,
        sym: String,
        body: String,
        fetchedInstant: Instant,
    ): UnifiedQuote? {
        val obj = runCatching { json.parseToJsonElement(body).jsonObject }.getOrNull() ?: return null
        val lastStr = obj["lastPrice"]?.jsonPrimitive?.content ?: obj["price"]?.jsonPrimitive?.content ?: return null
        val priceScaled = (MoneyMath.parseScaledPrice(lastStr) as? MoneyParseResult.Ok)?.value
            ?.takeIf { it > 0L } ?: return null
        val openStr = obj["prevClosePrice"]?.jsonPrimitive?.content ?: obj["openPrice"]?.jsonPrimitive?.content
        val prevCloseScaled = openStr?.let { (MoneyMath.parseScaledPrice(it) as? MoneyParseResult.Ok)?.value }
            ?.takeIf { it > 0L }
        val changeBps = if (prevCloseScaled != null && prevCloseScaled > 0L) {
            MoneyMath.mulDivHalfEven(priceScaled - prevCloseScaled, MoneyMath.BPS_SCALE, prevCloseScaled).toInt()
        } else {
            null
        }
        val closeTimeMs = obj["closeTime"]?.jsonPrimitive?.longOrNull?.takeIf { it > 1_000_000_000_000L }
        val observedInstant = closeTimeMs?.let { Instant.ofEpochMilli(it) }
        val observedAt = observedInstant?.toString()
        val fetchedAt = fetchedInstant.toString()
        val tradeDate = (observedInstant ?: fetchedInstant).atZone(ZoneOffset.UTC).toLocalDate()
            .format(DateTimeFormatter.ISO_LOCAL_DATE)

        val rawQuoteCurrency = when {
            sym.endsWith("USDT", ignoreCase = true) -> "USDT"
            sym.endsWith("USDC", ignoreCase = true) -> "USDC"
            else -> "USD"
        }

        return UnifiedQuote(
            instrumentId = identity.identityKey,
            source = "binance",
            originalSymbol = sym,
            market = "CRYPTO",
            currency = "USD",
            priceUnit = "coin",
            priceScaled = priceScaled,
            prevCloseScaled = prevCloseScaled,
            changeBps = changeBps,
            priceType = "spot",
            marketTradeDate = tradeDate,
            observedAt = observedAt,
            fetchedAt = fetchedAt,
            quality = "live",
            firstAvailableAt = observedAt ?: fetchedAt,
            quoteCurrencyRaw = rawQuoteCurrency,
        )
    }

    internal fun parseCoinGeckoJson(
        identity: InstrumentIdentity,
        slug: String,
        body: String,
        fetchedInstant: Instant,
    ): UnifiedQuote? {
        val root = runCatching { json.parseToJsonElement(body).jsonObject }.getOrNull() ?: return null
        val row = root[slug]?.jsonObject ?: return null
        val usdPrice = row["usd"]?.jsonPrimitive?.doubleOrNull ?: return null
        if (!usdPrice.isFinite() || usdPrice <= 0.0) return null
        val formatted = String.format(java.util.Locale.US, "%.6f", usdPrice)
        val priceScaled = (MoneyMath.parseScaledPrice(formatted) as? MoneyParseResult.Ok)?.value ?: return null

        val changePct = row["usd_24h_change"]?.jsonPrimitive?.doubleOrNull
        val changeBps = changePct?.takeIf { it.isFinite() }?.let { kotlin.math.round(it * 100.0).toInt() }
        val updatedSec = row["last_updated_at"]?.jsonPrimitive?.longOrNull?.takeIf { it > 1_000_000_000L }
        val observedInstant = updatedSec?.let { Instant.ofEpochSecond(it) }
        val observedAt = observedInstant?.toString()
        val fetchedAt = fetchedInstant.toString()
        val tradeDate = (observedInstant ?: fetchedInstant).atZone(ZoneOffset.UTC).toLocalDate()
            .format(DateTimeFormatter.ISO_LOCAL_DATE)

        return UnifiedQuote(
            instrumentId = identity.identityKey,
            source = "coingecko",
            originalSymbol = slug,
            market = "CRYPTO",
            currency = "USD",
            priceUnit = "coin",
            priceScaled = priceScaled,
            prevCloseScaled = null,
            changeBps = changeBps,
            priceType = "spot",
            marketTradeDate = tradeDate,
            observedAt = observedAt,
            fetchedAt = fetchedAt,
            quality = "delayed",
            firstAvailableAt = observedAt ?: fetchedAt,
            quoteCurrencyRaw = "USD", // Fiat USD reference
        )
    }

    companion object {
        const val DEFAULT_OKX_BASE_URL = "https://www.okx.com"
        const val DEFAULT_BINANCE_BASE_URL = "https://api.binance.com"
        const val DEFAULT_COINGECKO_BASE_URL = "https://api.coingecko.com"
    }
}
