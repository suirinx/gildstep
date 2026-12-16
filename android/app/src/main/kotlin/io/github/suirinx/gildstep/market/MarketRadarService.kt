package io.github.suirinx.gildstep.market

import android.content.Context
import android.content.SharedPreferences
import io.github.suirinx.gildstep.domain.analytics.CongressTradeDisclosure
import io.github.suirinx.gildstep.domain.analytics.DcaBacktestEngine
import io.github.suirinx.gildstep.domain.analytics.FearGreedMarketFallbackInput
import io.github.suirinx.gildstep.domain.analytics.FearGreedSnapshot
import io.github.suirinx.gildstep.domain.analytics.FearGreedSubFactor
import io.github.suirinx.gildstep.domain.analytics.FundLookthroughAndOverlapEngine
import io.github.suirinx.gildstep.domain.analytics.HistoricalPricePoint
import io.github.suirinx.gildstep.domain.analytics.InsiderForm4Disclosure
import io.github.suirinx.gildstep.domain.analytics.Institutional13FPosition
import io.github.suirinx.gildstep.domain.analytics.ManualFundDisclosureOverride
import io.github.suirinx.gildstep.domain.analytics.MarketRadarAnalytics
import io.github.suirinx.gildstep.domain.analytics.MonthlyReturnsMatrix
import io.github.suirinx.gildstep.domain.analytics.UsHeatmapCategory
import io.github.suirinx.gildstep.domain.analytics.UsHeatmapQuoteTile
import io.github.suirinx.gildstep.domain.analytics.UsHeatmapSessionMode
import io.github.suirinx.gildstep.domain.analytics.UsIndexFutureQuote
import io.github.suirinx.gildstep.domain.money.MoneyMath
import io.github.suirinx.gildstep.domain.money.MoneyParseResult
import io.github.suirinx.gildstep.sync.NetworkPolicies
import io.github.suirinx.gildstep.sync.NetworkPolicyId
import io.github.suirinx.gildstep.sync.PolicyValidationOptions
import java.net.URLEncoder
import java.nio.charset.Charset
import java.time.Instant
import java.time.ZoneId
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
)

/**
 * Live Public Market Radar & Backtest Service (Round 4 — G1, G3, G4, G5, G6, G8, G9).
 *
 * Security & financial redline invariants:
 * - Every outbound request is strictly validated under [NetworkPolicyId.MARKET_DATA_POLICY] with
 *   ZERO ledger data, ZERO OAuth tokens, and ZERO broker credentials.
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
    private val validationOptions: PolicyValidationOptions = PolicyValidationOptions(),
    private val client: OkHttpClient = NetworkPolicies.buildClient(NetworkPolicyId.MARKET_DATA_POLICY, 4_500L, 4_500L),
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
        val encoded = URLEncoder.encode(spec.symbol, "UTF-8")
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

        val closes = result0["indicators"]?.jsonObject
            ?.get("quote")?.jsonArray?.firstOrNull()?.jsonObject
            ?.get("close")?.jsonArray
            ?.mapNotNull { it.jsonPrimitive.doubleOrNull?.takeIf { v -> v.isFinite() && v > 0.0 } }
            .orEmpty()

        val prevDouble = meta["previousClose"]?.jsonPrimitive?.doubleOrNull?.takeIf { it.isFinite() && it > 0.0 }
            ?: closes.getOrNull(closes.lastIndex - 1)
            ?: meta["chartPreviousClose"]?.jsonPrimitive?.doubleOrNull?.takeIf { it.isFinite() && it > 0.0 }

        val prevScaled = prevDouble?.let { doubleToPriceScaled(it) }
        val changeBps = if (prevScaled != null && prevScaled > 0L) {
            MoneyMath.mulDivHalfEven(lastScaled - prevScaled, MoneyMath.BPS_SCALE, prevScaled).toInt()
        } else {
            spec.baselineChangeBps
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
    // G4: 10-Year Monthly Returns Matrix (`^NDX` & `^GSPC`)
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
                monthlyBars = MarketRadarAnalytics.buildOfflineBaselineMonthlyBars(symbol),
                isLive = false,
            )
        }

        val liveBars = withContext(Dispatchers.IO) {
            runCatching { fetchYahoo10YearMonthlyBars(symbol) }.getOrNull().orEmpty()
        }
        return if (liveBars.size >= 12) {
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
                monthlyBars = MarketRadarAnalytics.buildOfflineBaselineMonthlyBars(symbol),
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
        NetworkPolicies.assertOutboundUrl(NetworkPolicyId.MARKET_DATA_POLICY, cnnFearGreedUrl, validationOptions)
        val req = Request.Builder()
            .url(cnnFearGreedUrl)
            .header("User-Agent", BROWSER_USER_AGENT)
            .header("Accept", "application/json")
            .header("Referer", "https://edition.cnn.com/markets/fear-and-greed")
            .get()
            .build()
        return client.newCall(req).execute().use { resp ->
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
            sourceLabelZh = "公网免费源 · CNN 市场恐慌贪婪指数",
            sourceLabelEn = "Public · CNN Fear & Greed Index",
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
            sp.edit().putString(KEY_MANUAL_DISCLOSURES_JSON, encoded).apply()
        }
        return updated
    }

    // -------------------------------------------------------------------------
    // G9: Live Historical Series Loader for Native DCA Backtest Workbench
    // -------------------------------------------------------------------------
    suspend fun fetchDcaHistoricalSeries(
        symbol: String,
        market: String,
        years: Int,
        allowOnline: Boolean = true,
    ): DcaSeriesResolution {
        val cleanSym = symbol.trim()
        if (allowOnline && cleanSym.isNotEmpty()) {
            val interval = if (years <= 2) PublicChartInterval.W1 else PublicChartInterval.MO1
            val liveChart = runCatching {
                publicChartService.fetchChart(
                    symbol = cleanSym,
                    market = market,
                    interval = interval,
                )
            }.getOrNull()
            if (liveChart != null && liveChart.bars.size >= 6) {
                val points = liveChart.bars.mapNotNull { bar ->
                    val iso = bar.dateLabel.take(10)
                    if (iso.length == 10 && bar.close > 0L) {
                        HistoricalPricePoint(
                            date = iso,
                            priceScaled = bar.close,
                            fxToBaseMicros = MoneyMath.FX_SCALE,
                        )
                    } else {
                        null
                    }
                }
                if (points.size >= 6) {
                    return DcaSeriesResolution(
                        points = points,
                        isLive = true,
                        sourceLabelZh = liveChart.sourceBadge(true),
                        sourceLabelEn = liveChart.sourceBadge(false),
                    )
                }
            }
        }

        val fallback = DcaBacktestEngine.buildRepresentativeSeries(presetId = cleanSym, years = years)
        return DcaSeriesResolution(
            points = fallback.points,
            isLive = false,
            sourceLabelZh = fallback.labelZh,
            sourceLabelEn = fallback.labelEn,
        )
    }

    private fun doubleToPriceScaled(v: Double): Long? {
        val formatted = String.format(Locale.US, "%.6f", v)
        return (MoneyMath.parseScaledPrice(formatted) as? MoneyParseResult.Ok)?.value
    }

    companion object {
        const val DEFAULT_YAHOO_BASE_URL = "https://query1.finance.yahoo.com"
        const val DEFAULT_TENCENT_QT_BASE_URL = "https://qt.gtimg.cn"
        const val DEFAULT_CNN_FEAR_GREED_URL = "https://production.dataviz.cnn.io/index/fearandgreed/graphdata"
        private const val PREFS_MANUAL_DISCLOSURES = "gildstep_manual_fund_disclosures_v1"
        private const val KEY_MANUAL_DISCLOSURES_JSON = "overrides_json"
        private const val BROWSER_USER_AGENT =
            "Mozilla/5.0 (Linux; Android 15; Pixel 6) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36"
    }
}
