package io.github.suirinx.gildstep.market

import android.content.Context
import androidx.core.content.edit
import android.content.SharedPreferences
import io.github.suirinx.gildstep.domain.analytics.CongressTradeDisclosure
import io.github.suirinx.gildstep.domain.analytics.DataCredibility
import io.github.suirinx.gildstep.domain.analytics.DataQuality
import io.github.suirinx.gildstep.domain.analytics.DcaBacktestFrequency
import io.github.suirinx.gildstep.domain.analytics.FearGreedMarketFallbackInput
import io.github.suirinx.gildstep.domain.analytics.FearGreedSnapshot
import io.github.suirinx.gildstep.domain.analytics.FearGreedSubFactor
import io.github.suirinx.gildstep.domain.analytics.FundLookthroughAndOverlapEngine
import io.github.suirinx.gildstep.domain.analytics.HistoricalPricePoint
import io.github.suirinx.gildstep.domain.analytics.InsiderForm4Disclosure
import io.github.suirinx.gildstep.domain.analytics.Institutional13FPosition
import io.github.suirinx.gildstep.domain.analytics.ManualFundDisclosureOverride
import io.github.suirinx.gildstep.domain.analytics.MarketCalendarEvent
import io.github.suirinx.gildstep.domain.analytics.MarketCalendarEventKind
import io.github.suirinx.gildstep.domain.analytics.MarketHubAnalytics
import io.github.suirinx.gildstep.domain.analytics.MarketRadarAnalytics
import io.github.suirinx.gildstep.domain.analytics.MonthlyReturnsMatrix
import io.github.suirinx.gildstep.domain.analytics.UsHeatmapCategory
import io.github.suirinx.gildstep.domain.analytics.UsHeatmapQuoteTile
import io.github.suirinx.gildstep.domain.analytics.UsHeatmapSessionMode
import io.github.suirinx.gildstep.domain.analytics.UsIndexFutureQuote
import io.github.suirinx.gildstep.domain.money.MoneyMath
import io.github.suirinx.gildstep.domain.money.MoneyParseResult
import io.github.suirinx.gildstep.domain.money.UsStockNamePolicy
import io.github.suirinx.gildstep.sync.NetworkPolicies
import io.github.suirinx.gildstep.sync.NetworkPolicyId
import io.github.suirinx.gildstep.sync.PolicyValidationOptions
import java.net.URLEncoder
import java.nio.charset.Charset
import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneId
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlin.math.roundToInt
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.builtins.MapSerializer
import kotlinx.serialization.builtins.serializer
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import okhttp3.OkHttpClient
import okhttp3.Request

data class MarketRadarDisclosureBundle(
    val institutional13F: List<Institutional13FPosition>,
    val congressTrades: List<CongressTradeDisclosure>,
    val insiderForm4: List<InsiderForm4Disclosure>,
)

data class DcaSeriesResolution(
    val points: List<HistoricalPricePoint>,
    val isLive: Boolean,
    val sourceLabelZh: String,
    val sourceLabelEn: String,
    val isAvailable: Boolean = points.isNotEmpty(),
    val errorReasonZh: String? = null,
    val errorReasonEn: String? = null,
    val dataQuality: DataQuality = if (isLive && points.isNotEmpty()) DataQuality.CONFIRMED else DataQuality.UNAVAILABLE,
)

/**
 * Live Public Market Radar & Backtest Service (Round 4 + Round 5 Batch 1 P0 Honesty).
 *
 * Security & financial redline invariants:
 * - Quote/FX requests strictly enforce [NetworkPolicyId.MARKET_QUOTE_POLICY];
 *   CNN sentiment & public calendar/earnings intel strictly enforce [NetworkPolicyId.MARKET_INTEL_POLICY].
 * - ZERO ledger data, ZERO OAuth tokens, and ZERO broker credentials are ever sent.
 * - US index futures (`ES=F`, `NQ=F`, `YM=F`) are strictly tagged `isReferenceFuturesOnly = true`
 *   and NEVER written to `quote_history` or used to value spot portfolio holdings.
 * - Manual fund disclosure overrides (G8) are persisted strictly on-device in [SharedPreferences].
 */
class MarketRadarService(
    context: Context? = null,
    private val publicChartService: PublicMarketChartService = PublicMarketChartService(),
    private val yahooBaseUrl: String = DEFAULT_YAHOO_BASE_URL,
    private val tencentQtBaseUrl: String = DEFAULT_TENCENT_QT_BASE_URL,
    private val cnnFearGreedUrl: String = DEFAULT_CNN_FEAR_GREED_URL,
    private val nasdaqCalendarBaseUrl: String = DEFAULT_NASDAQ_CALENDAR_BASE_URL,
    private val frankfurterBaseUrl: String = DEFAULT_FRANKFURTER_BASE_URL,
    private val validationOptions: PolicyValidationOptions = PolicyValidationOptions(),
    private val client: OkHttpClient = NetworkPolicies.buildClient(NetworkPolicyId.MARKET_QUOTE_POLICY, 4_500L, 4_500L),
    private val intelClient: OkHttpClient = client,
    private val nowProvider: () -> Instant = { Instant.now() },
) {
    private val json = Json {
        ignoreUnknownKeys = true
        encodeDefaults = true
    }

    private val prefs: SharedPreferences? =
        (context?.applicationContext ?: context)?.getSharedPreferences(PREFS_MANUAL_DISCLOSURES, Context.MODE_PRIVATE)

    @Volatile
    private var inMemoryManualOverrides: Map<String, ManualFundDisclosureOverride> = emptyMap()

    // -------------------------------------------------------------------------
    // G1: US Index Futures Reference Strip (`NQ=F`, `ES=F`, `YM=F` — Reference-Only!)
    // -------------------------------------------------------------------------
    suspend fun fetchUsIndexFuturesReference(allowOnline: Boolean = true): List<UsIndexFutureQuote> {
        val nowIso = nowProvider().toString()
        val baseline = MarketRadarAnalytics.US_INDEX_FUTURES_SPECS.map { spec ->
            UsIndexFutureQuote(
                symbol = spec.symbol,
                underlyingCode = spec.underlyingCode,
                nameZh = spec.nameZh,
                nameEn = spec.nameEn,
                priceScaled = spec.baselinePriceScaled,
                prevCloseScaled = null,
                changeBps = spec.baselineChangeBps,
                isLive = false,
                fetchedAtUtc = nowIso,
                isReferenceFuturesOnly = true,
            )
        }
        if (!allowOnline) return baseline

        return withContext(Dispatchers.IO) {
            val liveMap = linkedMapOf<String, UsIndexFutureQuote>()
            withTimeoutOrNull(4_500L) {
                coroutineScope {
                    MarketRadarAnalytics.US_INDEX_FUTURES_SPECS.map { spec ->
                        async {
                            val live = runCatching { fetchSingleYahooFutureReference(spec, nowIso) }.getOrNull()
                            if (live != null) {
                                synchronized(liveMap) { liveMap[spec.symbol] = live }
                            }
                        }
                    }.awaitAll()
                }
            }
            baseline.map { fb -> liveMap[fb.symbol] ?: fb }
        }
    }

    private fun fetchSingleYahooFutureReference(
        spec: io.github.suirinx.gildstep.domain.analytics.UsIndexFutureSpec,
        fetchedAtUtc: String,
    ): UsIndexFutureQuote? {
        val encoded = YahooQuoteNormalizer.encodeYahooPathSymbol(spec.symbol)
        val url = "${yahooBaseUrl.trimEnd('/')}/v8/finance/chart/$encoded?interval=1d&range=5d"
        NetworkPolicies.assertOutboundUrl(NetworkPolicyId.MARKET_DATA_POLICY, url, validationOptions)
        val req = Request.Builder()
            .url(url)
            .header("User-Agent", BROWSER_USER_AGENT)
            .get()
            .build()
        return client.newCall(req).execute().use { resp ->
            if (!resp.isSuccessful) return null
            parseYahooFutureReferenceJson(spec, resp.body?.string().orEmpty(), fetchedAtUtc)
        }
    }

    internal fun parseYahooFutureReferenceJson(
        spec: io.github.suirinx.gildstep.domain.analytics.UsIndexFutureSpec,
        body: String,
        fetchedAtUtc: String,
    ): UsIndexFutureQuote? {
        val root = runCatching { json.parseToJsonElement(body).jsonObject }.getOrNull() ?: return null
        val result0 = root["chart"]?.jsonObject?.get("result")?.jsonArray?.firstOrNull()?.jsonObject ?: return null
        val meta = result0["meta"]?.jsonObject ?: return null

        val lastVal = meta["regularMarketPrice"]?.jsonPrimitive?.doubleOrNull
            ?.takeIf { it.isFinite() && it > 0.0 } ?: return null
        val lastScaled = doubleToPriceScaled(lastVal) ?: return null

        // Round 6 R6-01/R6-03: NEVER use multi-day `chartPreviousClose` or static baseline change!
        val prevDouble = YahooQuoteNormalizer.resolveSafePreviousClose(
            resultObj = result0,
            rangeIsMultiDay = true,
        )

        val prevScaled = prevDouble?.let { doubleToPriceScaled(it) }
        val changeBps = if (prevScaled != null && prevScaled > 0L) {
            MoneyMath.mulDivHalfEven(lastScaled - prevScaled, MoneyMath.BPS_SCALE, prevScaled).toInt()
        } else {
            0
        }

        return UsIndexFutureQuote(
            symbol = spec.symbol,
            underlyingCode = spec.underlyingCode,
            nameZh = spec.nameZh,
            nameEn = spec.nameEn,
            priceScaled = lastScaled,
            prevCloseScaled = prevScaled,
            changeBps = changeBps,
            isLive = true,
            fetchedAtUtc = fetchedAtUtc,
            isReferenceFuturesOnly = true,
        )
    }

    // -------------------------------------------------------------------------
    // G3: 80+ US Stock Sector Heatmap Live Quotes (Batch Tencent + Graceful Fallback)
    // -------------------------------------------------------------------------
    suspend fun fetchUsHeatmapTiles(
        allowOnline: Boolean = true,
        sessionMode: UsHeatmapSessionMode = UsHeatmapSessionMode.CURRENT,
        categoryFilter: UsHeatmapCategory? = null,
    ): List<UsHeatmapQuoteTile> {
        if (!allowOnline) {
            return MarketRadarAnalytics.buildUsHeatmapTiles(
                liveQuotesBySymbol = emptyMap(),
                sessionMode = sessionMode,
                categoryFilter = categoryFilter,
            )
        }

        val liveMap = withContext(Dispatchers.IO) {
            val map = linkedMapOf<String, Pair<Long, Int>>()
            val allSymbols = MarketRadarAnalytics.US_HEATMAP_CATALOG.map { it.symbol }
            val batches = allSymbols.chunked(30)
            val sem = Semaphore(3)

            withTimeoutOrNull(4_500L) {
                coroutineScope {
                    batches.map { chunk ->
                        async {
                            sem.withPermit {
                                val parsed = runCatching { fetchTencentUsBatch(chunk) }.getOrDefault(emptyMap())
                                synchronized(map) { map.putAll(parsed) }
                            }
                        }
                    }.awaitAll()
                }
            }
            map
        }

        return MarketRadarAnalytics.buildUsHeatmapTiles(
            liveQuotesBySymbol = liveMap,
            sessionMode = sessionMode,
            categoryFilter = categoryFilter,
        )
    }

    private fun fetchTencentUsBatch(symbols: List<String>): Map<String, Pair<Long, Int>> {
        if (symbols.isEmpty()) return emptyMap()
        val query = symbols.joinToString(",") { sym -> "us${sym.uppercase(Locale.US)}" }
        val url = "${tencentQtBaseUrl.trimEnd('/')}/q=$query"
        NetworkPolicies.assertOutboundUrl(NetworkPolicyId.MARKET_DATA_POLICY, url, validationOptions)
        val req = Request.Builder()
            .url(url)
            .header("User-Agent", BROWSER_USER_AGENT)
            .get()
            .build()
        return client.newCall(req).execute().use { resp ->
            if (!resp.isSuccessful) return emptyMap()
            val bytes = resp.body?.bytes() ?: return emptyMap()
            val text = String(bytes, Charset.forName("GB18030"))
            parseTencentUsBatchBody(text)
        }
    }

    internal fun parseTencentUsBatchBody(body: String): Map<String, Pair<Long, Int>> {
        val out = linkedMapOf<String, Pair<Long, Int>>()
        for (line in body.lines()) {
            val eqIdx = line.indexOf('=')
            if (eqIdx <= 0) continue
            val rawPayload = line.substring(eqIdx + 1).trim().trimEnd(';').trim('"')
            if (rawPayload.isEmpty()) continue
            val cols = rawPayload.split('~')
            if (cols.size < 33) continue
            val rawCode = cols[2].trim().uppercase(Locale.US)
            val cleanSym = rawCode.substringBefore('.')
            val symbolKey = if (rawCode.startsWith("BRK.")) rawCode else cleanSym
            val priceVal = cols[3].trim().toDoubleOrNull()?.takeIf { it.isFinite() && it > 0.0 } ?: continue
            val priceScaled = doubleToPriceScaled(priceVal) ?: continue
            val pctVal = cols[32].trim().toDoubleOrNull()
            val prevClose = cols[4].trim().toDoubleOrNull()?.takeIf { it.isFinite() && it > 0.0 }
            val changeBps = when {
                pctVal != null && pctVal.isFinite() -> (pctVal * 100.0).roundToInt()
                prevClose != null -> (((priceVal - prevClose) / prevClose) * 10_000.0).roundToInt()
                else -> 0
            }
            out[symbolKey] = priceScaled to changeBps
            if (rawCode != symbolKey) out[rawCode] = priceScaled to changeBps
        }
        return out
    }

    // -------------------------------------------------------------------------
    // G4 + P0-07: 10-Year Monthly Returns Matrix (`^NDX` & `^GSPC`) — Honest Offline UNAVAILABLE
    // -------------------------------------------------------------------------
    suspend fun fetchMonthlyReturnsMatrix(
        symbol: String,
        labelZh: String,
        labelEn: String,
        allowOnline: Boolean = true,
    ): MonthlyReturnsMatrix {
        if (!allowOnline) {
            return MarketRadarAnalytics.computeMonthlyReturnsMatrix(
                symbol = symbol,
                labelZh = labelZh,
                labelEn = labelEn,
                monthlyBars = emptyList(),
                isLive = false,
            )
        }

        val liveBars = withContext(Dispatchers.IO) {
            runCatching { fetchYahoo10YearMonthlyBars(symbol) }.getOrNull().orEmpty()
        }
        return if (liveBars.size >= 2) {
            MarketRadarAnalytics.computeMonthlyReturnsMatrix(
                symbol = symbol,
                labelZh = labelZh,
                labelEn = labelEn,
                monthlyBars = liveBars,
                isLive = true,
            )
        } else {
            MarketRadarAnalytics.computeMonthlyReturnsMatrix(
                symbol = symbol,
                labelZh = labelZh,
                labelEn = labelEn,
                monthlyBars = emptyList(),
                isLive = false,
            )
        }
    }

    private fun fetchYahoo10YearMonthlyBars(symbol: String): List<PublicKlineBar> {
        val yahooSym = when (symbol.trim().uppercase(Locale.US)) {
            "NDX", "^NDX" -> "^NDX"
            "SPX", "^GSPC" -> "^GSPC"
            "DJI", "^DJI" -> "^DJI"
            else -> symbol.trim().uppercase(Locale.US)
        }
        val encoded = URLEncoder.encode(yahooSym, "UTF-8")
        val url = "${yahooBaseUrl.trimEnd('/')}/v8/finance/chart/$encoded?interval=1mo&range=10y"
        NetworkPolicies.assertOutboundUrl(NetworkPolicyId.MARKET_DATA_POLICY, url, validationOptions)
        val req = Request.Builder()
            .url(url)
            .header("User-Agent", BROWSER_USER_AGENT)
            .get()
            .build()
        return client.newCall(req).execute().use { resp ->
            if (!resp.isSuccessful) return emptyList()
            parseYahooMonthlyBarsJson(resp.body?.string().orEmpty())
        }
    }

    internal fun parseYahooMonthlyBarsJson(body: String): List<PublicKlineBar> {
        val root = runCatching { json.parseToJsonElement(body).jsonObject }.getOrNull() ?: return emptyList()
        val result0 = root["chart"]?.jsonObject?.get("result")?.jsonArray?.firstOrNull()?.jsonObject ?: return emptyList()
        val timestamps = result0["timestamp"]?.jsonArray ?: return emptyList()
        val quoteObj = result0["indicators"]?.jsonObject?.get("quote")?.jsonArray?.firstOrNull()?.jsonObject ?: return emptyList()
        val opens = quoteObj["open"]?.jsonArray
        val highs = quoteObj["high"]?.jsonArray
        val lows = quoteObj["low"]?.jsonArray
        val closes = quoteObj["close"]?.jsonArray ?: return emptyList()

        val zone = ZoneId.of("America/New_York")
        val bars = mutableListOf<PublicKlineBar>()
        val count = minOf(timestamps.size, closes.size)
        for (i in 0 until count) {
            val tsSec = timestamps[i].jsonPrimitive.longOrNull ?: continue
            val closeVal = closes[i].jsonPrimitive.doubleOrNull?.takeIf { it.isFinite() && it > 0.0 } ?: continue
            val closeScaled = doubleToPriceScaled(closeVal) ?: continue
            val openScaled = opens?.getOrNull(i)?.jsonPrimitive?.doubleOrNull
                ?.takeIf { it.isFinite() && it > 0.0 }?.let { doubleToPriceScaled(it) } ?: closeScaled
            val highScaled = highs?.getOrNull(i)?.jsonPrimitive?.doubleOrNull
                ?.takeIf { it.isFinite() && it > 0.0 }?.let { doubleToPriceScaled(it) } ?: maxOf(openScaled, closeScaled)
            val lowScaled = lows?.getOrNull(i)?.jsonPrimitive?.doubleOrNull
                ?.takeIf { it.isFinite() && it > 0.0 }?.let { doubleToPriceScaled(it) } ?: minOf(openScaled, closeScaled)
            val dateLabel = Instant.ofEpochSecond(tsSec).atZone(zone).toLocalDate()
                .format(DateTimeFormatter.ISO_LOCAL_DATE)
            bars += PublicKlineBar(
                timestampMs = tsSec * 1_000L,
                dateLabel = dateLabel,
                open = openScaled,
                high = maxOf(highScaled, openScaled, closeScaled),
                low = minOf(lowScaled, openScaled, closeScaled),
                close = closeScaled,
                volume = 0L,
            )
        }
        return bars
    }

    // -------------------------------------------------------------------------
    // G5: Market Fear & Greed Index (CNN Live -> Yahoo VIX/SPY/QQQ Fallback -> Offline)
    // -------------------------------------------------------------------------
    suspend fun fetchFearGreedSnapshot(allowOnline: Boolean = true): FearGreedSnapshot {
        val nowIso = nowProvider().toString()
        if (!allowOnline) {
            return MarketRadarAnalytics.computeFallbackFearGreedFromMarketData(
                input = FearGreedMarketFallbackInput(),
                updatedAtUtc = nowIso,
            )
        }

        return withContext(Dispatchers.IO) {
            // 1. Try CNN live Fear & Greed JSON under MARKET_DATA_POLICY
            val cnnLive = runCatching { fetchCnnFearGreedLive(nowIso) }.getOrNull()
            if (cnnLive != null) return@withContext cnnLive

            // 2. Deterministic live market fallback using Yahoo ^VIX + SPY + QQQ
            val fallbackInput = runCatching { fetchYahooVixAndMomentumFallback() }.getOrNull()
                ?: FearGreedMarketFallbackInput()
            MarketRadarAnalytics.computeFallbackFearGreedFromMarketData(fallbackInput, nowIso)
        }
    }

    private fun fetchCnnFearGreedLive(nowIso: String): FearGreedSnapshot? {
        NetworkPolicies.assertOutboundUrl(NetworkPolicyId.MARKET_INTEL_POLICY, cnnFearGreedUrl, validationOptions)
        val req = Request.Builder()
            .url(cnnFearGreedUrl)
            .header("User-Agent", BROWSER_USER_AGENT)
            .header("Accept", "application/json")
            .header("Referer", "https://edition.cnn.com/markets/fear-and-greed")
            .get()
            .build()
        return intelClient.newCall(req).execute().use { resp ->
            if (!resp.isSuccessful) return null
            parseCnnFearGreedJson(resp.body?.string().orEmpty(), nowIso)
        }
    }

    internal fun parseCnnFearGreedJson(body: String, updatedAtUtc: String): FearGreedSnapshot? {
        val root = runCatching { json.parseToJsonElement(body).jsonObject }.getOrNull() ?: return null
        val fg = root["fear_and_greed"]?.jsonObject ?: return null
        val scoreVal = fg["score"]?.jsonPrimitive?.doubleOrNull?.takeIf { it.isFinite() } ?: return null
        val score = scoreVal.roundToInt().coerceIn(0, 100)

        fun optInt(key: String): Int? =
            fg[key]?.jsonPrimitive?.doubleOrNull?.takeIf { it.isFinite() }?.roundToInt()?.coerceIn(0, 100)

        fun subFactor(jsonKey: String, id: String, labelZh: String, labelEn: String): FearGreedSubFactor? {
            val obj = root[jsonKey]?.jsonObject ?: return null
            val sc = obj["score"]?.jsonPrimitive?.doubleOrNull?.takeIf { it.isFinite() }?.roundToInt()?.coerceIn(0, 100)
                ?: return null
            return FearGreedSubFactor(id, labelZh, labelEn, sc, MarketRadarAnalytics.classifyFearGreedZone(sc))
        }

        val factors = listOfNotNull(
            subFactor("market_momentum_sp500", "momentum", "标普500 动能", "Market Momentum"),
            subFactor("stock_price_strength", "strength", "股价强度 (52周新高)", "Stock Price Strength"),
            subFactor("stock_price_breadth", "breadth", "上涨广度", "Stock Price Breadth"),
            subFactor("put_call_options", "put_call", "期权看跌/看涨比", "Put & Call Options"),
            subFactor("market_volatility_vix", "vix", "市场波动率 (VIX)", "Market Volatility"),
            subFactor("junk_bond_demand", "junk_bond", "高收益债偏好", "Junk Bond Demand"),
            subFactor("safe_haven_demand", "safe_haven", "避险资产需求", "Safe Haven Demand"),
        )

        return FearGreedSnapshot(
            score = score,
            zone = MarketRadarAnalytics.classifyFearGreedZone(score),
            previousCloseScore = optInt("previous_close"),
            oneWeekAgoScore = optInt("previous_1_week"),
            oneMonthAgoScore = optInt("previous_1_month"),
            oneYearAgoScore = optInt("previous_1_year"),
            factors = factors,
            sourceId = "cnn_fear_greed",
            sourceLabelZh = "CNN 市场恐慌贪婪指数",
            sourceLabelEn = "CNN Fear & Greed Index",
            updatedAtUtc = fg["timestamp"]?.jsonPrimitive?.content?.takeIf { it.isNotBlank() } ?: updatedAtUtc,
            isLive = true,
        )
    }

    private suspend fun fetchYahooVixAndMomentumFallback(): FearGreedMarketFallbackInput = coroutineScope {
        val vixDeferred = async { runCatching { fetchYahooDailyCloses("^VIX") }.getOrNull() }
        val spyDeferred = async { runCatching { fetchYahooDailyCloses("SPY") }.getOrNull() }
        val qqqDeferred = async { runCatching { fetchYahooDailyCloses("QQQ") }.getOrNull() }

        val vixCloses = vixDeferred.await().orEmpty()
        val spyCloses = spyDeferred.await().orEmpty()
        val qqqCloses = qqqDeferred.await().orEmpty()

        val vixLevel = vixCloses.lastOrNull()
        val spyVsMa125 = computeVsMaPct(spyCloses, 125)
        val qqqVsMa125 = computeVsMaPct(qqqCloses, 125)
        val spy52wPos = compute52WeekPositionPct(spyCloses)

        FearGreedMarketFallbackInput(
            vixLevel = vixLevel,
            spyPriceVsMa125Pct = spyVsMa125,
            qqqPriceVsMa125Pct = qqqVsMa125,
            stock52wHighRatioPct = spy52wPos,
            safeHavenSpreadPct = spyVsMa125?.let { it * 0.6 },
        )
    }

    private fun fetchYahooDailyCloses(yahooSym: String): List<Double> {
        val encoded = URLEncoder.encode(yahooSym, "UTF-8")
        val url = "${yahooBaseUrl.trimEnd('/')}/v8/finance/chart/$encoded?interval=1d&range=1y"
        NetworkPolicies.assertOutboundUrl(NetworkPolicyId.MARKET_DATA_POLICY, url, validationOptions)
        val req = Request.Builder()
            .url(url)
            .header("User-Agent", BROWSER_USER_AGENT)
            .get()
            .build()
        return client.newCall(req).execute().use { resp ->
            if (!resp.isSuccessful) return emptyList()
            val root = runCatching { json.parseToJsonElement(resp.body?.string().orEmpty()).jsonObject }.getOrNull()
                ?: return emptyList()
            val result0 = root["chart"]?.jsonObject?.get("result")?.jsonArray?.firstOrNull()?.jsonObject
                ?: return emptyList()
            val closes = result0["indicators"]?.jsonObject?.get("quote")?.jsonArray?.firstOrNull()?.jsonObject
                ?.get("close")?.jsonArray ?: return emptyList()
            closes.mapNotNull { it.jsonPrimitive.doubleOrNull?.takeIf { v -> v.isFinite() && v > 0.0 } }
        }
    }

    private fun computeVsMaPct(closes: List<Double>, period: Int): Double? {
        if (closes.size < 20) return null
        val window = closes.takeLast(period.coerceAtMost(closes.size))
        val ma = window.average()
        if (ma <= 0.0) return null
        return ((closes.last() - ma) / ma) * 100.0
    }

    private fun compute52WeekPositionPct(closes: List<Double>): Double? {
        if (closes.size < 20) return null
        val minP = closes.min()
        val maxP = closes.max()
        val span = maxP - minP
        if (span <= 0.0) return 50.0
        return ((closes.last() - minP) / span) * 100.0
    }

    // -------------------------------------------------------------------------
    // G6: Unified 13F, Congress & Form 4 Disclosures
    // -------------------------------------------------------------------------
    fun loadDisclosureBundle(): MarketRadarDisclosureBundle = MarketRadarDisclosureBundle(
        institutional13F = MarketRadarAnalytics.BASELINE_13F_POSITIONS,
        congressTrades = MarketRadarAnalytics.BASELINE_CONGRESS_DISCLOSURES,
        insiderForm4 = MarketRadarAnalytics.BASELINE_INSIDER_FORM4_DISCLOSURES,
    )

    // -------------------------------------------------------------------------
    // G8: Local On-Device Manual Fund Disclosure Override Persistence
    // -------------------------------------------------------------------------
    fun loadManualFundDisclosures(): Map<String, ManualFundDisclosureOverride> {
        val raw = prefs?.getString(KEY_MANUAL_DISCLOSURES_JSON, null)
            ?: return inMemoryManualOverrides
        val decoded = runCatching {
            json.decodeFromString(
                MapSerializer(String.serializer(), ManualFundDisclosureOverride.serializer()),
                raw,
            )
        }.getOrNull()
        return decoded ?: inMemoryManualOverrides
    }

    fun saveManualFundDisclosure(override: ManualFundDisclosureOverride): Map<String, ManualFundDisclosureOverride> {
        val normKey = FundLookthroughAndOverlapEngine.normalizeSymbolKey(override.fundCode, "CN_OTC_FUND")
        val updated = loadManualFundDisclosures().toMutableMap()
        updated[normKey] = override.copy(isUserCalibrated = true)
        inMemoryManualOverrides = updated
        prefs?.let { sp ->
            val encoded = json.encodeToString(
                MapSerializer(String.serializer(), ManualFundDisclosureOverride.serializer()),
                updated,
            )
            sp.edit { putString(KEY_MANUAL_DISCLOSURES_JSON, encoded) }
        }
        return updated
    }

    // -------------------------------------------------------------------------
    // P0-03: Real Verified Public Market Calendar (Official FOMC/Holidays + Nasdaq Earnings)
    // -------------------------------------------------------------------------
    suspend fun fetchRealMarketCalendarEvents(
        referenceDate: LocalDate = LocalDate.now(),
        allowOnline: Boolean = true,
    ): List<MarketCalendarEvent> {
        val officialBase = MarketHubAnalytics.defaultCuratedCalendarEvents(referenceDate)
        if (!allowOnline) return officialBase

        val onlineEarnings = withContext(Dispatchers.IO) {
            val collected = mutableListOf<MarketCalendarEvent>()
            val datesToQuery = (0L..2L).map { referenceDate.plusDays(it) }
            withTimeoutOrNull(4_500L) {
                coroutineScope {
                    datesToQuery.map { date ->
                        async {
                            val list = runCatching { fetchNasdaqEarningsForDate(date) }.getOrDefault(emptyList())
                            synchronized(collected) { collected.addAll(list) }
                        }
                    }.awaitAll()
                }
            }
            collected
        }

        return (officialBase + onlineEarnings)
            .distinctBy { it.id }
            .sortedBy { it.dateIso }
    }

    /**
     * Round 7.3 (P1 #22-Android & P2 #4-Android): Fetches next scheduled/estimated earnings dates
     * for US Mega-Cap Top 50 using `America/New_York` market date and returns explicit coverage counts
     * (`totalCount`, `coveredCount`, `pendingCount`, `failedCount`, `timedOutCount`) so UI never
     * falsely claims "no Top-50 earnings in 7 days" on partial fetch failure or timeout!
     */
    suspend fun fetchTop50NextEarningsWithCoverage(
        symbols: List<String> = TOP_50_US_EARNINGS_SYMBOLS,
        allowOnline: Boolean = true,
        referenceDate: LocalDate = usMarketToday(),
    ): Top50EarningsFetchResult = withContext(Dispatchers.IO) {
        val distinctSymbols = symbols.map { it.trim().uppercase(Locale.US) }.filter { it.isNotEmpty() }.distinct()
        if (!allowOnline) {
            return@withContext Top50EarningsFetchResult(
                events = emptyList(),
                totalCount = distinctSymbols.size,
                coveredCount = 0,
                pendingCount = 0,
                failedCount = distinctSymbols.size,
                timedOutCount = 0,
                referenceDateNy = referenceDate,
            )
        }
        val sem = Semaphore(10)
        val collected = mutableListOf<MarketCalendarEvent>()
        var coveredCount = 0
        var pendingCount = 0
        var failedCount = 0
        val lock = Any()
        withTimeoutOrNull(14_000L) {
            coroutineScope {
                distinctSymbols.map { sym ->
                    async {
                        sem.withPermit {
                            val outcome = runCatching {
                                fetchSingleNasdaqNextEarningsOutcome(sym, referenceDate)
                            }.getOrElse { SingleTop50FetchOutcome.Failed(sym) }
                            synchronized(lock) {
                                when (outcome) {
                                    is SingleTop50FetchOutcome.Covered -> {
                                        coveredCount += 1
                                        collected += outcome.event
                                    }
                                    is SingleTop50FetchOutcome.PendingTbd -> {
                                        pendingCount += 1
                                        collected += outcome.event
                                    }
                                    is SingleTop50FetchOutcome.Failed -> {
                                        failedCount += 1
                                    }
                                }
                            }
                        }
                    }
                }.awaitAll()
            }
        }
        val completed = coveredCount + pendingCount + failedCount
        val timedOutCount = (distinctSymbols.size - completed).coerceAtLeast(0)
        val sorted = collected.sortedWith(
            compareBy<MarketCalendarEvent> { if (it.dateIso == "TBD") "9999-12-31" else it.dateIso }
                .thenBy { it.symbol.orEmpty() },
        )
        Top50EarningsFetchResult(
            events = sorted,
            totalCount = distinctSymbols.size,
            coveredCount = coveredCount,
            pendingCount = pendingCount,
            failedCount = failedCount,
            timedOutCount = timedOutCount,
            referenceDateNy = referenceDate,
        )
    }

    suspend fun fetchTop50NextEarnings(
        symbols: List<String> = TOP_50_US_EARNINGS_SYMBOLS,
        allowOnline: Boolean = true,
        referenceDate: LocalDate = usMarketToday(),
    ): List<MarketCalendarEvent> = fetchTop50NextEarningsWithCoverage(
        symbols = symbols,
        allowOnline = allowOnline,
        referenceDate = referenceDate,
    ).events

    private sealed interface SingleTop50FetchOutcome {
        data class Covered(val event: MarketCalendarEvent) : SingleTop50FetchOutcome
        data class PendingTbd(val event: MarketCalendarEvent) : SingleTop50FetchOutcome
        data class Failed(val symbol: String) : SingleTop50FetchOutcome
    }

    private fun fetchSingleNasdaqNextEarningsOutcome(symbol: String, referenceDate: LocalDate): SingleTop50FetchOutcome {
        val cleanSym = symbol.trim().uppercase(Locale.US)
        val nasdaqPathSym = cleanSym.replace('.', '/')
        val url = "${nasdaqCalendarBaseUrl.trimEnd('/')}/api/analyst/${URLEncoder.encode(nasdaqPathSym, "UTF-8")}/earnings-date"
        NetworkPolicies.assertOutboundUrl(NetworkPolicyId.MARKET_INTEL_POLICY, url, validationOptions)
        val req = Request.Builder()
            .url(url)
            .header("User-Agent", BROWSER_USER_AGENT)
            .header("Accept", "application/json")
            .header("Origin", "https://www.nasdaq.com")
            .header("Referer", "https://www.nasdaq.com/")
            .get()
            .build()
        var primaryHttpOk = false
        val primary = runCatching {
            intelClient.newCall(req).execute().use { resp ->
                if (!resp.isSuccessful) {
                    null
                } else {
                    primaryHttpOk = true
                    parseNasdaqAnalystEarningsDateJson(cleanSym, resp.body?.string().orEmpty(), referenceDate)
                }
            }
        }.getOrNull()

        // P1 #21-Android: Strictly separate primary future `/earnings-date` coverage from historical `/earnings-surprise`!
        // - If primary HTTP failed -> ALWAYS report `Failed(cleanSym)` (NEVER mask primary failure with historical fallback!)
        // - Only count `Covered` when primary returns a valid future/current schedule date (`>= referenceDate`)!
        if (!primaryHttpOk) {
            return SingleTop50FetchOutcome.Failed(cleanSym)
        }
        if (primary != null) {
            val parsedDate = runCatching { LocalDate.parse(primary.dateIso) }.getOrNull()
            if (parsedDate != null && !parsedDate.isBefore(referenceDate) && primary.dataQuality != DataQuality.UNAVAILABLE) {
                return SingleTop50FetchOutcome.Covered(primary)
            }
        }

        // Primary succeeded with no upcoming schedule date (or only a past date) -> authentic Pending/TBD.
        // Optionally enrich the PendingTbd card with last reported date from `/earnings-surprise`
        // (ONLY after primary HTTP succeeded — never masks primary failure and never counts as Covered!).
        val surpriseUrl = "${nasdaqCalendarBaseUrl.trimEnd('/')}/api/company/${URLEncoder.encode(nasdaqPathSym, "UTF-8")}/earnings-surprise"
        val enrichedTbd = runCatching {
            NetworkPolicies.assertOutboundUrl(NetworkPolicyId.MARKET_INTEL_POLICY, surpriseUrl, validationOptions)
            val sReq = Request.Builder()
                .url(surpriseUrl)
                .header("User-Agent", BROWSER_USER_AGENT)
                .header("Accept", "application/json")
                .header("Origin", "https://www.nasdaq.com")
                .header("Referer", "https://www.nasdaq.com/")
                .get()
                .build()
            intelClient.newCall(sReq).execute().use { resp ->
                if (resp.isSuccessful) {
                    parseNasdaqEarningsSurpriseJson(cleanSym, resp.body?.string().orEmpty())
                } else {
                    null
                }
            }
        }.getOrNull()
        if (enrichedTbd != null) {
            return SingleTop50FetchOutcome.PendingTbd(enrichedTbd)
        }

        val company = UsStockNamePolicy.resolveCanonicalUsName(cleanSym, rawName = cleanSym)
        return SingleTop50FetchOutcome.PendingTbd(
            MarketCalendarEvent(
                id = "cal-top50-tbd-$cleanSym",
                dateIso = "TBD",
                kind = MarketCalendarEventKind.EARNINGS,
                symbol = cleanSym,
                titleZh = "$company ($cleanSym) 下季财报待公告",
                titleEn = "$company ($cleanSym) Next Earnings TBD",
                summaryZh = "公司尚未公布下一季度确切财报日期（待公告）。",
                summaryEn = "Next earnings date not yet announced (TBD).",
                market = "US",
                verified = false,
                dataQuality = DataQuality.UNAVAILABLE,
                timeLabelZh = "待公告",
                timeLabelEn = "TBD",
                sourceLabel = "待公告",
            ),
        )
    }

    internal fun parseNasdaqAnalystEarningsDateJson(
        symbol: String,
        body: String,
        referenceDate: LocalDate = LocalDate.now(),
    ): MarketCalendarEvent? {
        val root = runCatching { json.parseToJsonElement(body).jsonObject }.getOrNull() ?: return null
        val data = runCatching { root["data"]?.jsonObject }.getOrNull() ?: return null
        val reportDateField = runCatching { data["reportDate"]?.jsonPrimitive?.contentOrNull }.getOrNull()?.trim().orEmpty()
        val dateField = runCatching { data["date"]?.jsonPrimitive?.contentOrNull }.getOrNull()?.trim().orEmpty()
        val reportText = runCatching { data["reportText"]?.jsonPrimitive?.contentOrNull }.getOrNull()?.trim().orEmpty()
        val announcement = runCatching { data["announcement"]?.jsonPrimitive?.contentOrNull }.getOrNull()?.trim().orEmpty()
        val notification = runCatching { data["notification"]?.jsonPrimitive?.contentOrNull }.getOrNull()?.trim().orEmpty()
        val combined = "$reportDateField $dateField $reportText $announcement $notification"
        val company = UsStockNamePolicy.resolveCanonicalUsName(symbol, rawName = symbol)

        val parsedDate = parseNasdaqHumanDate(reportDateField)
            ?: parseNasdaqHumanDate(dateField)
            ?: parseNasdaqHumanDate(reportText)
            ?: parseNasdaqHumanDate(announcement)
            ?: parseNasdaqHumanDate(notification)
        val isZacksEstimated = announcement.contains("*") ||
            reportText.contains("*") ||
            combined.contains("zacks", ignoreCase = true) ||
            combined.contains("derived from an algorithm", ignoreCase = true) ||
            combined.contains("estimated", ignoreCase = true)

        // Return null when no date was found so caller cleanly falls through to `/earnings-surprise`
        if (parsedDate == null) return null

        val dateIso = parsedDate.toString()
        val (badgeZh, badgeEn, isOfficial) = if (isZacksEstimated) {
            Triple("Zacks 预估", "Zacks Estimate", false)
        } else {
            Triple("官方排期", "Official Schedule", true)
        }
        return MarketCalendarEvent(
            id = "cal-top50-$dateIso-$symbol",
            dateIso = dateIso,
            kind = MarketCalendarEventKind.EARNINGS,
            symbol = symbol,
            titleZh = "$company ($symbol) 财报发布",
            titleEn = "$company ($symbol) Earnings Release",
            summaryZh = if (isOfficial) {
                "Nasdaq 官方确认财报排期：$dateIso。"
            } else {
                "基于 Zacks 历史规律预估的下次财报日期：$dateIso（以公司正式公告为准）。"
            },
            summaryEn = if (isOfficial) {
                "Official Nasdaq earnings schedule: $dateIso."
            } else {
                "Zacks estimated next earnings date: $dateIso (subject to official confirmation)."
            },
            market = "US",
            verified = isOfficial,
            dataQuality = if (isOfficial) DataQuality.CONFIRMED else DataQuality.REALTIME_ESTIMATE,
            startEpochMs = null,
            endEpochMs = null,
            timeLabelZh = badgeZh,
            timeLabelEn = badgeEn,
            sourceLabel = badgeZh,
        )
    }

    internal fun parseNasdaqEarningsSurpriseJson(symbol: String, body: String): MarketCalendarEvent? {
        val root = runCatching { json.parseToJsonElement(body).jsonObject }.getOrNull() ?: return null
        val rows = runCatching {
            root["data"]?.jsonObject?.get("earningsSurpriseTable")?.jsonObject?.get("rows")?.jsonArray
        }.getOrNull() ?: return null
        val latest = rows.firstOrNull()?.let { runCatching { it.jsonObject }.getOrNull() } ?: return null
        val reported = runCatching { latest["dateReported"]?.jsonPrimitive?.contentOrNull }.getOrNull()?.trim().orEmpty()
        val eps = runCatching { latest["eps"]?.jsonPrimitive?.contentOrNull }.getOrNull()?.trim().orEmpty()
        val company = UsStockNamePolicy.resolveCanonicalUsName(symbol, rawName = symbol)
        return MarketCalendarEvent(
            id = "cal-top50-tbd-$symbol",
            dateIso = "TBD",
            kind = MarketCalendarEventKind.EARNINGS,
            symbol = symbol,
            titleZh = "$company ($symbol) 下季财报待公告",
            titleEn = "$company ($symbol) Next Earnings TBD",
            summaryZh = if (reported.isNotBlank()) "上期财报公布日 $reported（EPS $eps），下期排期待公告。" else "下期财报日期待公告。",
            summaryEn = if (reported.isNotBlank()) "Last reported $reported (EPS $eps); next schedule TBD." else "Next earnings date TBD.",
            market = "US",
            verified = false,
            dataQuality = DataQuality.UNAVAILABLE,
            timeLabelZh = "待公告",
            timeLabelEn = "TBD",
            sourceLabel = "待公告",
        )
    }

    internal fun parseNasdaqHumanDate(text: String): LocalDate? {
        if (text.isBlank()) return null
        // Match ISO YYYY-MM-DD
        Regex("\\b(\\d{4}-\\d{2}-\\d{2})\\b").find(text)?.let { m ->
            runCatching { LocalDate.parse(m.groupValues[1]) }.getOrNull()?.let { return it }
        }
        // Match "May 28, 2026" or "April 30, 2026" or "Feb 04, 2026"
        Regex("\\b([A-Za-z]{3,9})\\s+(\\d{1,2}),\\s*(\\d{4})\\b").find(text)?.let { m ->
            val raw = "${m.groupValues[1]} ${m.groupValues[2]}, ${m.groupValues[3]}"
            for (pat in listOf("MMM d, yyyy", "MMMM d, yyyy")) {
                runCatching { LocalDate.parse(raw, DateTimeFormatter.ofPattern(pat, Locale.US)) }.getOrNull()?.let { return it }
            }
        }
        // Match "MM/DD/YYYY"
        Regex("\\b(\\d{1,2})/(\\d{1,2})/(\\d{4})\\b").find(text)?.let { m ->
            runCatching {
                LocalDate.of(m.groupValues[3].toInt(), m.groupValues[1].toInt(), m.groupValues[2].toInt())
            }.getOrNull()?.let { return it }
        }
        return null
    }

    private fun fetchNasdaqEarningsForDate(date: LocalDate): List<MarketCalendarEvent> {
        val iso = date.toString()
        val url = "${nasdaqCalendarBaseUrl.trimEnd('/')}/api/calendar/earnings?date=$iso"
        NetworkPolicies.assertOutboundUrl(NetworkPolicyId.MARKET_INTEL_POLICY, url, validationOptions)
        val req = Request.Builder()
            .url(url)
            .header("User-Agent", BROWSER_USER_AGENT)
            .header("Accept", "application/json")
            .header("Origin", "https://www.nasdaq.com")
            .header("Referer", "https://www.nasdaq.com/")
            .get()
            .build()
        return intelClient.newCall(req).execute().use { resp ->
            if (!resp.isSuccessful) return emptyList()
            parseNasdaqEarningsCalendarJson(iso, resp.body?.string().orEmpty())
        }
    }

    internal fun parseNasdaqEarningsCalendarJson(dateIso: String, body: String): List<MarketCalendarEvent> {
        val root = runCatching { json.parseToJsonElement(body).jsonObject }.getOrNull() ?: return emptyList()
        val rows = root["data"]?.jsonObject?.get("rows")?.jsonArray ?: return emptyList()

        // Round 6 Batch 5: Parse market cap & prioritize major companies (NEVER alphabetical AACG/AEXA!),
        // and NEVER fabricate confirmed 07:30 / 16:15 / 08:30 clock times from BMO/AMC!
        data class ParsedRow(
            val symbol: String,
            val company: String,
            val marketCapUsd: Long,
            val timeSlot: String,
            val epsEst: String?,
        )
        val parsed = rows.mapNotNull { el ->
            val obj = runCatching { el.jsonObject }.getOrNull() ?: return@mapNotNull null
            val symbol = obj["symbol"]?.jsonPrimitive?.content?.trim()?.uppercase(Locale.US)
                ?.takeIf { it.isNotEmpty() && it.length <= 10 } ?: return@mapNotNull null
            val rawName = obj["name"]?.jsonPrimitive?.content?.trim().orEmpty()
            val company = UsStockNamePolicy.resolveCanonicalUsName(symbol, rawName = rawName.ifBlank { symbol })
            val timeSlot = obj["time"]?.jsonPrimitive?.content?.trim()?.lowercase(Locale.US).orEmpty()
            val epsEst = obj["epsForecast"]?.jsonPrimitive?.content?.trim()?.takeIf { it.isNotBlank() && it != "N/A" }
            val capStr = obj["marketCap"]?.jsonPrimitive?.content?.replace(Regex("[^0-9]"), "").orEmpty()
            val capUsd = capStr.toLongOrNull() ?: 0L
            ParsedRow(symbol, company, capUsd, timeSlot, epsEst)
        }.sortedByDescending { it.marketCapUsd }.take(25)

        return parsed.map { row ->
            val (sessionZh, sessionEn) = when {
                row.timeSlot.contains("pre") -> "盘前" to "Pre-Market"
                row.timeSlot.contains("after") -> "盘后" to "After-Hours"
                else -> "时间待公布" to "Time TBD"
            }
            val epsPartZh = row.epsEst?.let { " · 市场一致 EPS 预期 $it" }.orEmpty()
            val epsPartEn = row.epsEst?.let { " · Consensus EPS est. $it" }.orEmpty()
            MarketCalendarEvent(
                id = "cal-nasdaq-earn-$dateIso-${row.symbol}",
                dateIso = dateIso,
                kind = MarketCalendarEventKind.EARNINGS,
                symbol = row.symbol,
                titleZh = "${row.company} (${row.symbol}) 财报发布",
                titleEn = "${row.company} (${row.symbol}) Earnings Release",
                summaryZh = "美股$sessionZh 公布季度财报$epsPartZh。",
                summaryEn = "$sessionEn quarterly earnings release$epsPartEn.",
                market = "US",
                verified = false, // Session window only; no verified exact release clock time!
                dataQuality = DataQuality.CONFIRMED,
                startEpochMs = null,
                endEpochMs = null,
                timeLabelZh = sessionZh,
                timeLabelEn = sessionEn,
                sourceLabel = "Nasdaq Earnings Calendar",
            )
        }
    }

    // -------------------------------------------------------------------------
    // G9 + P0-04: Real Historical Series Loader for Native DCA Backtest Workbench
    // -------------------------------------------------------------------------
    suspend fun fetchDcaHistoricalSeries(
        symbol: String,
        market: String,
        years: Int,
        allowOnline: Boolean = true,
        frequency: DcaBacktestFrequency = DcaBacktestFrequency.MONTHLY,
        assetCurrency: String? = null,
        baseCurrency: String? = null,
    ): DcaSeriesResolution {
        val cleanSym = symbol.trim()
        if (!allowOnline || cleanSym.isEmpty()) {
            return DcaSeriesResolution(
                points = emptyList(),
                isLive = false,
                sourceLabelZh = "历史行情暂不可用",
                sourceLabelEn = "Historical Series Unavailable",
                isAvailable = false,
                errorReasonZh = if (cleanSym.isEmpty()) {
                    "请输入有效的回测标的代码。"
                } else {
                    "当前处于离线模式，无法拉取真实历史行情。请联网后点击重试。"
                },
                errorReasonEn = if (cleanSym.isEmpty()) {
                    "Enter a valid ticker symbol to run historical DCA backtest."
                } else {
                    "Offline mode active; real historical market bars are unavailable. Connect and tap Retry."
                },
                dataQuality = DataQuality.UNAVAILABLE,
            )
        }

        val interval = when (frequency) {
            DcaBacktestFrequency.DAILY_TRADING_DAY -> PublicChartInterval.D1
            DcaBacktestFrequency.WEEKLY, DcaBacktestFrequency.BIWEEKLY -> PublicChartInterval.W1
            DcaBacktestFrequency.MONTHLY -> if (years <= 2) PublicChartInterval.W1 else PublicChartInterval.MO1
        }
        val liveChart = runCatching {
            publicChartService.fetchChart(
                symbol = cleanSym,
                market = market,
                interval = interval,
            )
        }.getOrNull()

        if (liveChart != null && liveChart.bars.size >= 2) {
            val resolvedAssetCur = (assetCurrency ?: liveChart.currency).trim().uppercase(Locale.US)
            val resolvedBaseCur = (baseCurrency ?: resolvedAssetCur).trim().uppercase(Locale.US)
            val needFx = resolvedAssetCur != resolvedBaseCur

            val validBars = liveChart.bars.mapNotNull { bar ->
                val iso = bar.dateLabel.take(10)
                if (iso.length == 10 && bar.close > 0L) iso to bar.close else null
            }

            if (validBars.size >= 2) {
                val fxByDate: Map<String, Long> = if (needFx) {
                    withContext(Dispatchers.IO) {
                        runCatching {
                            fetchFrankfurterHistoricalFxSeries(
                                fromCurrency = resolvedAssetCur,
                                toCurrency = resolvedBaseCur,
                                startDate = validBars.first().first,
                                endDate = validBars.last().first,
                            )
                        }.getOrDefault(emptyMap())
                    }
                } else {
                    emptyMap()
                }

                val sortedFxDates = fxByDate.keys.sorted()
                fun resolveFxOnOrBefore(dateIso: String): Long? {
                    if (!needFx) return MoneyMath.FX_SCALE
                    fxByDate[dateIso]?.let { return it }
                    val prior = sortedFxDates.lastOrNull { it <= dateIso }
                        ?: sortedFxDates.firstOrNull { it >= dateIso }
                    return prior?.let { fxByDate[it] }
                }

                val points = validBars.map { (iso, closeScaled) ->
                    HistoricalPricePoint(
                        date = iso,
                        priceScaled = closeScaled,
                        fxToBaseMicros = resolveFxOnOrBefore(iso),
                    )
                }
                return DcaSeriesResolution(
                    points = points,
                    isLive = true,
                    sourceLabelZh = liveChart.sourceBadge(true),
                    sourceLabelEn = liveChart.sourceBadge(false),
                    isAvailable = true,
                    dataQuality = DataQuality.CONFIRMED,
                )
            }
        }

        // P0-04 Honesty: NEVER synthesize sin/cos fallback series when historical bars fail!
        return DcaSeriesResolution(
            points = emptyList(),
            isLive = false,
            sourceLabelZh = "历史行情拉取失败",
            sourceLabelEn = "Historical Fetch Failed",
            isAvailable = false,
            errorReasonZh = "未能拉取 $cleanSym 的真实历史行情，请检查网络或标的代码后点击重试。",
            errorReasonEn = "Unable to load real historical market bars for $cleanSym. Check network/ticker and tap Retry.",
            dataQuality = DataQuality.UNAVAILABLE,
        )
    }

    private fun fetchFrankfurterHistoricalFxSeries(
        fromCurrency: String,
        toCurrency: String,
        startDate: String,
        endDate: String,
    ): Map<String, Long> {
        val url = "${frankfurterBaseUrl.trimEnd('/')}/$startDate..$endDate?from=$fromCurrency&to=$toCurrency"
        NetworkPolicies.assertOutboundUrl(NetworkPolicyId.MARKET_QUOTE_POLICY, url, validationOptions)
        val req = Request.Builder()
            .url(url)
            .header("User-Agent", BROWSER_USER_AGENT)
            .get()
            .build()
        return client.newCall(req).execute().use { resp ->
            if (!resp.isSuccessful) return emptyMap()
            val root = runCatching { json.parseToJsonElement(resp.body?.string().orEmpty()).jsonObject }.getOrNull()
                ?: return emptyMap()
            val rates = root["rates"]?.jsonObject ?: return emptyMap()
            val out = linkedMapOf<String, Long>()
            for ((dateKey, el) in rates) {
                val r = runCatching { el.jsonObject[toCurrency]?.jsonPrimitive?.doubleOrNull }.getOrNull()
                    ?.takeIf { it.isFinite() && it > 0.0 } ?: continue
                val micros = kotlin.math.round(r * MoneyMath.FX_SCALE.toDouble()).toLong()
                if (micros > 0L) out[dateKey] = micros
            }
            out
        }
    }

    private fun doubleToPriceScaled(v: Double): Long? {
        val formatted = String.format(Locale.US, "%.6f", v)
        return (MoneyMath.parseScaledPrice(formatted) as? MoneyParseResult.Ok)?.value
    }

    companion object {
        const val DEFAULT_YAHOO_BASE_URL = "https://query1.finance.yahoo.com"
        const val DEFAULT_TENCENT_QT_BASE_URL = "https://qt.gtimg.cn"
        const val DEFAULT_CNN_FEAR_GREED_URL = "https://production.dataviz.cnn.io/index/fearandgreed/graphdata"
        const val DEFAULT_NASDAQ_CALENDAR_BASE_URL = "https://api.nasdaq.com"
        const val DEFAULT_FRANKFURTER_BASE_URL = "https://api.frankfurter.app"
        private const val PREFS_MANUAL_DISCLOSURES = "gildstep_manual_fund_disclosures_v1"
        private const val KEY_MANUAL_DISCLOSURES_JSON = "overrides_json"
        private const val BROWSER_USER_AGENT =
            "Mozilla/5.0 (Linux; Android 15; Pixel 6) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36"

        val US_EASTERN_ZONE: ZoneId = ZoneId.of("America/New_York")

        fun usMarketToday(nowInstant: Instant = Instant.now()): LocalDate =
            nowInstant.atZone(US_EASTERN_ZONE).toLocalDate()

        // Synced 100% with Desktop `realCalendarService.ts:46-97` (AAPL #1 .. BKNG #50)
        val TOP_50_US_EARNINGS_SYMBOLS: List<String> = listOf(
            "AAPL", "MSFT", "NVDA", "AMZN", "GOOGL", "META", "BRK.B", "AVGO", "TSLA", "LLY",
            "WMT", "JPM", "V", "XOM", "UNH", "ORCL", "MA", "COST", "HD", "PG",
            "NFLX", "JNJ", "BAC", "ABBV", "CRM", "CVX", "KO", "TMUS", "MRK", "AMD",
            "PEP", "LIN", "CSCO", "ACN", "ADBE", "WFC", "TMO", "MCD", "ABT", "NOW",
            "QCOM", "GE", "IBM", "TXN", "ISRG", "PLTR", "INTU", "DIS", "UBER", "BKNG",
        )
    }
}

data class Top50EarningsFetchResult(
    val events: List<MarketCalendarEvent>,
    val totalCount: Int,
    val coveredCount: Int,
    val pendingCount: Int,
    val failedCount: Int,
    val timedOutCount: Int,
    val referenceDateNy: LocalDate,
) {
    val isFullyCovered: Boolean
        get() = totalCount > 0 && failedCount == 0 && timedOutCount == 0 && (coveredCount + pendingCount) >= totalCount
}
