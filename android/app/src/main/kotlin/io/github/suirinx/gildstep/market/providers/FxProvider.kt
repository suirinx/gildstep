package io.github.suirinx.gildstep.market.providers

import io.github.suirinx.gildstep.domain.money.MoneyMath
import io.github.suirinx.gildstep.market.models.MarketQuoteRedlines
import io.github.suirinx.gildstep.market.models.UnifiedFxQuote
import io.github.suirinx.gildstep.sync.NetworkPolicies
import io.github.suirinx.gildstep.sync.NetworkPolicyId
import io.github.suirinx.gildstep.sync.PolicyValidationOptions
import java.time.Instant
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
 * Multi-source FX Provider (Frankfurter ECB / Open ER-API / Yahoo FX) under `MARKET_DATA_POLICY`:
 * - Redline #4: Explicitly separates onshore `CNY` vs offshore `CNH` (`isCnhOffshore = true`).
 * - Redline #5: ZERO silent `1:1` fallback! Returns `null` when unavailable for distinct currencies.
 * - Redline #6: Explicit `JPY/100` -> per-1 JPY micros normalization (`parsePer100CnyQuote`) so
 *   100-unit FX quotes NEVER cause 100x valuation spikes!
 */
class FxProvider(
    private val frankfurterBaseUrl: String = DEFAULT_FRANKFURTER_BASE_URL,
    private val openErBaseUrl: String = DEFAULT_OPEN_ER_BASE_URL,
    private val yahooBaseUrl: String = DEFAULT_YAHOO_BASE_URL,
    private val validationOptions: PolicyValidationOptions = PolicyValidationOptions(),
    private val client: OkHttpClient = NetworkPolicies.buildClient(NetworkPolicyId.MARKET_DATA_POLICY, 6_000L, 6_000L),
    private val nowProvider: () -> Instant = { Instant.now() },
) {
    private val json = Json { ignoreUnknownKeys = true }

    /**
     * Fetches FX rate `1 [fromCurrency] = rate [toCurrency]` from Frankfurter (ECB reference).
     * Note: Frankfurter only publishes onshore `CNY` (not `CNH`).
     */
    suspend fun fetchFromFrankfurter(fromCurrency: String, toCurrency: String): UnifiedFxQuote? =
        withContext(Dispatchers.IO) {
            val from = fromCurrency.uppercase()
            val to = toCurrency.uppercase()
            if (from == to) return@withContext identityFx(from, nowProvider())
            if (from == "CNH" || to == "CNH") return@withContext null

            val url = "${frankfurterBaseUrl.trimEnd('/')}/latest?from=$from&to=$to"
            NetworkPolicies.assertOutboundUrl(NetworkPolicyId.MARKET_DATA_POLICY, url, validationOptions)

            val req = Request.Builder().url(url).get().build()
            client.newCall(req).execute().use { resp ->
                if (!resp.isSuccessful) return@withContext null
                parseFrankfurterJson(from, to, resp.body?.string().orEmpty(), nowProvider())
            }
        }

    suspend fun fetchFromOpenErApi(fromCurrency: String, toCurrency: String): UnifiedFxQuote? =
        withContext(Dispatchers.IO) {
            val from = fromCurrency.uppercase()
            val to = toCurrency.uppercase()
            if (from == to) return@withContext identityFx(from, nowProvider())
            if (from == "CNH" || to == "CNH") return@withContext null

            val url = "${openErBaseUrl.trimEnd('/')}/v6/latest/$from"
            NetworkPolicies.assertOutboundUrl(NetworkPolicyId.MARKET_DATA_POLICY, url, validationOptions)

            val req = Request.Builder().url(url).get().build()
            client.newCall(req).execute().use { resp ->
                if (!resp.isSuccessful) return@withContext null
                parseOpenErJson(from, to, resp.body?.string().orEmpty(), nowProvider())
            }
        }

    /**
     * Fetches live spot FX from Yahoo Finance (supports explicit `CNH` offshore pairs such as `USDCNH=X`).
     */
    suspend fun fetchFromYahooFx(
        fromCurrency: String,
        toCurrency: String,
        useOffshoreCnh: Boolean = false,
    ): UnifiedFxQuote? = withContext(Dispatchers.IO) {
        val from = fromCurrency.uppercase()
        val to = toCurrency.uppercase()
        if (from == to && !useOffshoreCnh) return@withContext identityFx(from, nowProvider())

        val effectiveFrom = if (useOffshoreCnh && from == "CNY") "CNH" else from
        val effectiveTo = if (useOffshoreCnh && to == "CNY") "CNH" else to
        val isOffshore = useOffshoreCnh || effectiveFrom == "CNH" || effectiveTo == "CNH"

        val yahooPair = "$effectiveFrom$effectiveTo=X"
        val url = "${yahooBaseUrl.trimEnd('/')}/v8/finance/chart/$yahooPair?interval=1d&range=2d"
        NetworkPolicies.assertOutboundUrl(NetworkPolicyId.MARKET_DATA_POLICY, url, validationOptions)

        val req = Request.Builder().url(url).header("User-Agent", "Mozilla/5.0").get().build()
        client.newCall(req).execute().use { resp ->
            if (!resp.isSuccessful) return@withContext null
            parseYahooFxJson(
                fromCurrency = if (from == "CNH") "CNY" else from,
                toCurrency = if (to == "CNH") "CNY" else to,
                pairLabel = "$effectiveFrom/$effectiveTo",
                isCnhOffshore = isOffshore,
                body = resp.body?.string().orEmpty(),
                fetchedInstant = nowProvider(),
            )
        }
    }

    internal fun parseFrankfurterJson(
        from: String,
        to: String,
        body: String,
        fetchedInstant: Instant,
    ): UnifiedFxQuote? {
        val root = runCatching { json.parseToJsonElement(body).jsonObject }.getOrNull() ?: return null
        val rate = root["rates"]?.jsonObject?.get(to)?.jsonPrimitive?.doubleOrNull ?: return null
        val rateMicros = rateDoubleToMicros(rate) ?: return null
        val dateStr = root["date"]?.jsonPrimitive?.content
        val observedAt = dateStr?.let { "${it}T15:00:00Z" } // ECB 16:00 CET reference
        val fetchedAt = fetchedInstant.toString()

        return UnifiedFxQuote(
            pair = "$from/$to",
            fromCurrency = from,
            toCurrency = to,
            rateMicros = rateMicros,
            source = "frankfurter_ecb",
            isCnhOffshore = false,
            referenceType = "ecb_reference",
            observedAt = observedAt,
            firstAvailableAt = observedAt ?: fetchedAt,
            fetchedAt = fetchedAt,
            quality = "reference",
        )
    }

    internal fun parseOpenErJson(
        from: String,
        to: String,
        body: String,
        fetchedInstant: Instant,
    ): UnifiedFxQuote? {
        val root = runCatching { json.parseToJsonElement(body).jsonObject }.getOrNull() ?: return null
        val rate = root["rates"]?.jsonObject?.get(to)?.jsonPrimitive?.doubleOrNull ?: return null
        val rateMicros = rateDoubleToMicros(rate) ?: return null
        val updatedSec = root["time_last_update_unix"]?.jsonPrimitive?.longOrNull?.takeIf { it > 1_000_000_000L }
        val observedAt = updatedSec?.let { Instant.ofEpochSecond(it).toString() }
        val fetchedAt = fetchedInstant.toString()

        return UnifiedFxQuote(
            pair = "$from/$to",
            fromCurrency = from,
            toCurrency = to,
            rateMicros = rateMicros,
            source = "open_er_api",
            isCnhOffshore = false,
            referenceType = "open_reference",
            observedAt = observedAt,
            firstAvailableAt = observedAt ?: fetchedAt,
            fetchedAt = fetchedAt,
            quality = "reference",
        )
    }

    internal fun parseYahooFxJson(
        fromCurrency: String,
        toCurrency: String,
        pairLabel: String,
        isCnhOffshore: Boolean,
        body: String,
        fetchedInstant: Instant,
    ): UnifiedFxQuote? {
        val root = runCatching { json.parseToJsonElement(body).jsonObject }.getOrNull() ?: return null
        val meta = root["chart"]?.jsonObject?.get("result")?.jsonArray?.firstOrNull()?.jsonObject?.get("meta")?.jsonObject
            ?: return null
        val rate = meta["regularMarketPrice"]?.jsonPrimitive?.doubleOrNull ?: return null
        val rateMicros = rateDoubleToMicros(rate) ?: return null
        val regTimeSec = meta["regularMarketTime"]?.jsonPrimitive?.longOrNull?.takeIf { it > 1_000_000_000L }
        val observedAt = regTimeSec?.let { Instant.ofEpochSecond(it).toString() }
        val fetchedAt = fetchedInstant.toString()

        return UnifiedFxQuote(
            pair = pairLabel,
            fromCurrency = fromCurrency,
            toCurrency = toCurrency,
            rateMicros = rateMicros,
            source = "yahoo_fx",
            isCnhOffshore = isCnhOffshore,
            referenceType = "market_spot",
            observedAt = observedAt,
            firstAvailableAt = observedAt ?: fetchedAt,
            fetchedAt = fetchedAt,
            quality = "live",
        )
    }

    private fun rateDoubleToMicros(rate: Double): Long? {
        if (!rate.isFinite() || rate <= 0.0) return null
        val micros = kotlin.math.round(rate * MoneyMath.FX_SCALE.toDouble()).toLong()
        return micros.takeIf { it > 0L }
    }

    private fun identityFx(currency: String, fetchedInstant: Instant): UnifiedFxQuote {
        val ts = fetchedInstant.toString()
        return UnifiedFxQuote(
            pair = "$currency/$currency",
            fromCurrency = currency,
            toCurrency = currency,
            rateMicros = MoneyMath.FX_SCALE,
            source = "identity",
            isCnhOffshore = false,
            referenceType = "market_spot",
            observedAt = ts,
            firstAvailableAt = ts,
            fetchedAt = ts,
            quality = "live",
        )
    }

    companion object {
        const val DEFAULT_FRANKFURTER_BASE_URL = "https://api.frankfurter.app"
        const val DEFAULT_OPEN_ER_BASE_URL = "https://open.er-api.com"
        const val DEFAULT_YAHOO_BASE_URL = "https://query1.finance.yahoo.com"

        /**
         * Redline #6 Helper: Converts a Chinese bank "per 100 units" FX quote (e.g., `4.85 CNY per 100 JPY`)
         * strictly into a normalized per-1 `UnifiedFxQuote` (`0.048500 CNY per 1 JPY` -> `48500` micros).
         */
        fun fromPer100Quote(
            fromCurrency: String,
            toCurrency: String,
            ratePer100: Double,
            source: String,
            observedAt: String? = null,
            fetchedAt: String = Instant.now().toString(),
        ): UnifiedFxQuote {
            val from = fromCurrency.uppercase()
            val to = toCurrency.uppercase()
            val micros = MarketQuoteRedlines.normalizePer100RateToPer1Micros(ratePer100)
            return UnifiedFxQuote(
                pair = "$from/$to",
                fromCurrency = from,
                toCurrency = to,
                rateMicros = micros,
                source = source,
                isCnhOffshore = false,
                referenceType = "open_reference",
                observedAt = observedAt,
                firstAvailableAt = observedAt ?: fetchedAt,
                fetchedAt = fetchedAt,
                quality = "reference",
            )
        }
    }
}
