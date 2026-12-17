package io.github.suirinx.gildstep.market

import io.github.suirinx.gildstep.domain.analytics.DataQuality
import io.github.suirinx.gildstep.domain.analytics.DisclosedStockPosition
import io.github.suirinx.gildstep.domain.analytics.FearGreedSnapshot
import io.github.suirinx.gildstep.domain.analytics.FearGreedSubFactor
import io.github.suirinx.gildstep.domain.analytics.FearGreedZone
import io.github.suirinx.gildstep.model.MarketDataSourcePreference
import io.github.suirinx.gildstep.sync.NetworkPolicies
import io.github.suirinx.gildstep.sync.NetworkPolicyId
import io.github.suirinx.gildstep.sync.PolicyValidationOptions
import java.net.URLEncoder
import java.nio.charset.Charset
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.util.Locale
import kotlin.math.roundToInt
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import okhttp3.OkHttpClient
import okhttp3.Request

enum class ExtendedSessionState(val labelZh: String, val labelEn: String) {
    PRE("美股盘前", "Pre-Market"),
    REGULAR("美股盘中", "Regular"),
    POST("美股盘后", "After-Hours"),
    OVERNIGHT("美股夜盘", "Overnight"),
    CLOSED("休市", "Closed"),
    UNKNOWN("状态未知", "Unknown"),
}

data class UsExtendedQuoteSnapshot(
    val symbol: String,
    val regularPrice: Double?,
    val prevClosePrice: Double? = null,
    val regularChangeBps: Int?,
    val preMarketPrice: Double?,
    val preMarketChangeBps: Int?,
    val postMarketPrice: Double?,
    val postMarketChangeBps: Int?,
    val sessionState: ExtendedSessionState,
    val degradedFromOvernight: Boolean,
    val marketCapUsd: Double?,
    val observedAtUtc: String? = null,
    val fetchedAtUtc: String? = null,
    val dataQuality: DataQuality,
)

enum class IndexDirectoryCategory(val key: String, val labelZh: String, val labelEn: String) {
    US_BROAD("us_broad", "美股大盘", "US Broad"),
    US_SECTORS("us_sectors", "美股行业", "US Sectors"),
    INDEX_FUTURES("index_futures", "指数期货参考", "Futures Ref"),
    GLOBAL("global", "全球指数", "Global"),
}

data class CategorizedIndexItem(
    val code: String,
    val yahooSymbol: String,
    val nameZh: String,
    val nameEn: String,
    val category: IndexDirectoryCategory,
    val lastPrice: Double?,
    val changeBps: Int?,
    val high52w: Double?,
    val drawdown52wBps: Int?,
    val isReferenceFuturesOnly: Boolean = false,
    val dataQuality: DataQuality = DataQuality.UNAVAILABLE,
    val prevClose: Double? = null,
    val peak52wVerified: Boolean = false,
    val sessionState: ExtendedSessionState = ExtendedSessionState.UNKNOWN,
    val observedAtUtc: String? = null,
    val fetchedAtUtc: String? = null,
    val market: String = "US",
)

enum class MatrixMethodology(val labelZh: String, val labelEn: String) {
    PRICE_RETURN("价格指数（不含分红）", "Price Return"),
    ETF_ADJ_CLOSE("ETF 复权表现（含分红再投，含基金费用差异）", "ETF Adjusted Close (includes distributions, net of fees)"),
    TOTAL_RETURN("全收益指数（包含分红再投资）", "Total Return (includes dividends)"),
}

data class MonthlyMatrixStatsColumn(
    val month: Int, // 1..12
    val sampleCount: Int,
    val upRatePct: Int?, // null when sampleCount == 0 (NEVER fake 0!)
    val medianBps: Int?,
    val meanBps: Int?,
    val bestBps: Int?,
    val worstBps: Int?,
)

data class XndxMonthlyMatrixSnapshot(
    val symbol: String, // "^NDX" | "^GSPC" | "QQQ" | "^XNDX"
    val titleZh: String,
    val titleEn: String,
    val methodology: MatrixMethodology,
    val rows: List<YearMonthlyReturnRow>, // descending year, null month entries preserved as blank gaps!
    val monthStats: List<MonthlyMatrixStatsColumn>,
    val dataQuality: DataQuality,
    val errorZh: String? = null,
    val errorEn: String? = null,
    val fetchedAtUtc: String? = null,
)

data class YearMonthlyReturnRow(
    val year: Int,
    val isYtd: Boolean,
    val annualReturnBps: Int?, // null when partial/incomplete year (except current YTD explicitly tagged!)
    val monthsBps: List<Int?>, // length 12, index 0 = Jan .. 11 = Dec; null = missing blank gap!
    val isCompleteYear: Boolean = true,
)

data class FearGreedHistoryPoint(
    val dateIso: String,
    val score: Int, // 0..100 rounded
    val rating: String,
    val scoreExact: Double = score.toDouble(), // 1dp precision unified across platforms!
)

data class FearGreedTrendResult(
    val points: List<FearGreedHistoryPoint>,
    val dataQuality: DataQuality,
    val errorZh: String? = null,
    val errorEn: String? = null,
    val currentSnapshot: FearGreedSnapshot? = null,
    val fetchedAtUtc: String? = null,
)

enum class UsSentimentDimensionId(
    val key: String,
    val labelZh: String,
    val labelEn: String,
) {
    CNN_FEAR_GREED("cnn_fng", "CNN 恐贪", "CNN F&G"),
    VIX("vix", "VIX 恐慌", "VIX"),
    VIX_TERM("vix_term", "VIX期限结构", "VIX/VIX3M"),
    SKEW("skew", "SKEW 尾部风险", "SKEW"),
    CREDIT_RISK("credit_risk", "信用偏好 HYG/TLT", "HYG/TLT"),
    US10Y("us10y", "10Y 美债", "US 10Y"),
    SPX_MA200("spx_ma200", "标普200日偏离", "SPX vs 200D"),
    CRYPTO_FNG("crypto_fng", "加密恐贪", "Crypto F&G"),
}

data class SentimentCurvePoint(
    val dateIso: String,
    val value: Double,
    val rating: String = "",
)

data class UsSentimentDimensionSnapshot(
    val id: UsSentimentDimensionId,
    val currentValue: Double?,
    val unitLabel: String = "",
    val prevValue: Double? = null,
    val changePct: Double? = null,
    val percentile1Y: Int? = null, // 0..100 rank within 1Y window
    val statusZh: String,
    val statusEn: String,
    val tone: String = "neutral", // "positive" | "neutral" | "warn" | "danger"
    val sourceLabelZh: String,
    val sourceLabelEn: String,
    val points: List<SentimentCurvePoint>,
    val isBackwardationWarning: Boolean = false,
    val cnnSnapshot: FearGreedSnapshot? = null,
    val dataQuality: DataQuality,
    val errorZh: String? = null,
    val errorEn: String? = null,
    val fetchedAtUtc: String? = null,
)

data class FundMultiQuarterEvolution(
    val fundCode: String,
    val quarters: List<FundTopHoldingsDisclosure>, // latest first
    val fullHoldingsPeriod: String?,
    val fullHoldingsDisclosureDate: String? = null,
    val fullHoldingsPositions: List<DisclosedStockPosition>,
    val dataQuality: DataQuality,
    val fetchedAtUtc: String? = null,
)

/**
 * Round 6 Upgraded Public Market Feed Service:
 * - Single-pass Yahoo path encoding (`^` -> `%5E`, zero `Malformed URL`!)
 * - Safe previous-close resolution (NEVER uses multi-day `chartPreviousClose`!)
 * - Bounded concurrent progressive index & extended quote fetches
 * - `^NDX` (default), `^GSPC`, `QQQ` (adjclose), `^XNDX` monthly matrix with gap preservation & window-scoped stats
 * - Unified single-request CNN Fear & Greed (Current + 7 factors + 1Y continuous trend w/ 1dp precision & NY date)
 * - Semi-Annual / Annual full-holdings & multi-quarter disclosure parser (strictly by report type, not count > 10!)
 */
class Round5MarketFeedService(
    private val quoteClient: OkHttpClient = NetworkPolicies.buildClient(NetworkPolicyId.MARKET_QUOTE_POLICY, 7_000L, 9_000L),
    private val intelClient: OkHttpClient = NetworkPolicies.buildClient(NetworkPolicyId.MARKET_INTEL_POLICY, 8_000L, 10_000L),
    private val yahooBaseUrl: String = "https://query1.finance.yahoo.com",
    private val cnnBaseUrl: String = "https://production.dataviz.cnn.io",
    private val eastmoneyF10BaseUrl: String = "https://fundf10.eastmoney.com",
    private val tencentQuoteBaseUrl: String = "https://qt.gtimg.cn",
    private val eastMoneyHisBaseUrl: String = "https://push2his.eastmoney.com",
    private val alternativeMeBaseUrl: String = "https://api.alternative.me",
    private val getMarketDataSourcePreference: () -> MarketDataSourcePreference = { MarketDataSourcePreference.AUTO },
    private val allowLoopbackForTest: Boolean = false,
) {
    private val json = Json { ignoreUnknownKeys = true; isLenient = true }
    private val nyZone = ZoneId.of("America/New_York")

    suspend fun fetchExtendedUsQuotes(
        symbols: List<String>,
        allowOnline: Boolean = true,
    ): Map<String, UsExtendedQuoteSnapshot> = withContext(Dispatchers.IO) {
        val clean = symbols.map { it.trim().uppercase() }.filter { it.isNotBlank() }.distinct().take(40)
        if (!allowOnline || clean.isEmpty()) return@withContext emptyMap()
        val nowUtc = Instant.now()
        val out = linkedMapOf<String, UsExtendedQuoteSnapshot>()

        // 1. Fast single-batch Tencent US quote fetch -> yields real-time price, daily % AND real `marketCapUsd`!
        val tencentMap = runCatching { fetchTencentUsExtendedBatch(clean, nowUtc) }.getOrDefault(emptyMap())
        out.putAll(tencentMap)

        // 2. Enrich with Yahoo extended pre/post session prices + fallback for any symbol missing from Tencent
        val pref = getMarketDataSourcePreference()
        val yahooTargets = if (pref == MarketDataSourcePreference.TENCENT) {
            // Still fetch top 4 for pre/post/overnight strip + any symbol Tencent missed
            (clean.filter { it !in out } + listOf("QQQ", "SPY", "NVDA", "AAPL").filter { it in clean }).distinct()
        } else {
            clean
        }
        val sem = Semaphore(4)
        coroutineScope {
            yahooTargets.map { sym ->
                async {
                    sem.withPermit {
                        val enc = YahooQuoteNormalizer.encodeYahooPathSymbol(sym)
                        val url = "$yahooBaseUrl/v8/finance/chart/$enc?range=5d&interval=1d&includePrePost=true"
                        val raw = runCatching { fetchText(url, NetworkPolicyId.MARKET_QUOTE_POLICY, quoteClient) }.getOrNull()
                        val parsed = raw?.let { runCatching { parseYahooExtendedChartMeta(sym, it, nowUtc) }.getOrNull() }
                        if (parsed != null) {
                            synchronized(out) {
                                val existing = out[sym]
                                out[sym] = if (existing != null) {
                                    // Preserve real marketCapUsd from Tencent when Yahoo chart meta omits marketCap!
                                    parsed.copy(
                                        marketCapUsd = parsed.marketCapUsd ?: existing.marketCapUsd,
                                        regularPrice = parsed.regularPrice ?: existing.regularPrice,
                                        regularChangeBps = parsed.regularChangeBps ?: existing.regularChangeBps,
                                        prevClosePrice = parsed.prevClosePrice ?: existing.prevClosePrice,
                                    )
                                } else {
                                    parsed
                                }
                            }
                        }
                    }
                }
            }.awaitAll()
        }
        out
    }

    internal fun fetchTencentUsExtendedBatch(
        symbols: List<String>,
        nowUtc: Instant = Instant.now(),
    ): Map<String, UsExtendedQuoteSnapshot> {
        if (symbols.isEmpty()) return emptyMap()
        val out = linkedMapOf<String, UsExtendedQuoteSnapshot>()
        for (chunk in symbols.chunked(30)) {
            val q = chunk.joinToString(",") { sym ->
                val norm = sym.trim().uppercase(Locale.US).replace('-', '.')
                "us$norm"
            }
            val url = "${tencentQuoteBaseUrl.trimEnd('/')}/q=$q"
            NetworkPolicies.assertOutboundUrl(
                policy = NetworkPolicyId.MARKET_QUOTE_POLICY,
                rawUrl = url,
                options = PolicyValidationOptions(allowLoopbackForTest = allowLoopbackForTest),
            )
            val req = Request.Builder()
                .url(url)
                .header("User-Agent", CHROME_USER_AGENT)
                .get()
                .build()
            quoteClient.newCall(req).execute().use { resp ->
                if (!resp.isSuccessful) return@use
                val bytes = resp.body?.bytes() ?: return@use
                val text = runCatching { String(bytes, Charset.forName("GB18030")) }.getOrElse { String(bytes, Charsets.UTF_8) }
                out.putAll(parseTencentUsExtendedBatchBody(text, nowUtc))
            }
        }
        return out
    }

    internal fun parseTencentUsExtendedBatchBody(
        body: String,
        nowUtc: Instant = Instant.now(),
    ): Map<String, UsExtendedQuoteSnapshot> {
        val out = linkedMapOf<String, UsExtendedQuoteSnapshot>()
        val session = YahooQuoteNormalizer.resolveExchangeSessionState(
            market = "US",
            providerMarketState = null,
            nowUtc = nowUtc,
            fetchSucceeded = true,
        )
        for (line in body.lines()) {
            val eqIdx = line.indexOf('=')
            if (eqIdx <= 0) continue
            val rawPayload = line.substring(eqIdx + 1).trim().trimEnd(';').trim('"')
            if (rawPayload.isEmpty()) continue
            val cols = rawPayload.split('~')
            if (cols.size < 33) continue
            val rawCode = cols[2].trim().uppercase(Locale.US)
            val cleanSym = normalizeTencentUsSymbol(rawCode)
            if (cleanSym.isBlank()) continue
            val price = cols[3].trim().toDoubleOrNull()?.takeIf { it.isFinite() && it > 0.0 } ?: continue
            val prevClose = cols[4].trim().toDoubleOrNull()?.takeIf { it.isFinite() && it > 0.0 }
            val pct = cols[32].trim().toDoubleOrNull()?.takeIf { it.isFinite() }
            val changeBps = when {
                pct != null -> (pct * 100.0).roundToInt()
                prevClose != null -> (((price - prevClose) / prevClose) * 10_000.0).roundToInt()
                else -> null
            }
            // Tencent US field 45 (total cap) & field 44 (float cap) are reported in 亿 USD (1e8 USD)!
            // e.g. NVDA = "29587.20" -> $2.9587T; AAPL = "47457.75" -> $4.7458T.
            val rawCapYi = cols.getOrNull(45)?.trim()?.toDoubleOrNull()?.takeIf { it.isFinite() && it > 0.0 }
                ?: cols.getOrNull(44)?.trim()?.toDoubleOrNull()?.takeIf { it.isFinite() && it > 0.0 }
            val capUsd = rawCapYi?.let { v -> if (v < 10_000_000.0) v * 100_000_000.0 else v }
            out[cleanSym] = UsExtendedQuoteSnapshot(
                symbol = cleanSym,
                regularPrice = price,
                prevClosePrice = prevClose,
                regularChangeBps = changeBps,
                preMarketPrice = null,
                preMarketChangeBps = null,
                postMarketPrice = null,
                postMarketChangeBps = null,
                sessionState = session,
                degradedFromOvernight = false,
                marketCapUsd = capUsd,
                observedAtUtc = nowUtc.toString(),
                fetchedAtUtc = nowUtc.toString(),
                dataQuality = DataQuality.CONFIRMED,
            )
        }
        return out
    }

    internal fun normalizeTencentUsSymbol(rawCode: String): String {
        val upper = rawCode.trim().uppercase(Locale.US)
        if (upper.isEmpty()) return ""
        // Handle BRK.B.N / BRK.B / BRK_B / BRK-B -> canonical "BRK.B"
        val brkNorm = upper.replace('_', '.').replace('-', '.')
        if (brkNorm.startsWith("BRK.")) {
            val parts = brkNorm.split('.')
            return if (parts.size >= 2 && parts[1].length == 1) "${parts[0]}.${parts[1]}" else "BRK.B"
        }
        return upper.substringBefore('.')
    }

    fun parseYahooExtendedChartMeta(
        symbol: String,
        rawJson: String,
        nowUtc: Instant = Instant.now(),
    ): UsExtendedQuoteSnapshot? {
        val result = json.parseToJsonElement(rawJson).jsonObject["chart"]?.jsonObject
            ?.get("result")?.jsonArray?.firstOrNull()?.jsonObject ?: return null
        val meta = result["meta"]?.jsonObject ?: return null
        val regPrice = meta["regularMarketPrice"]?.jsonPrimitive?.doubleOrNull
            ?.takeIf { it.isFinite() && it > 0.0 }
        // Round 6 R6-01/R6-03: NEVER use multi-day chartPreviousClose on 5d ranges!
        val prevClose = YahooQuoteNormalizer.resolveSafePreviousClose(
            resultObj = result,
            rangeIsMultiDay = true,
            fallbackZone = nyZone,
        )
        val prePrice = meta["preMarketPrice"]?.jsonPrimitive?.doubleOrNull?.takeIf { it.isFinite() && it > 0.0 }
        val postPrice = meta["postMarketPrice"]?.jsonPrimitive?.doubleOrNull?.takeIf { it.isFinite() && it > 0.0 }
        val regBps = YahooQuoteNormalizer.computeChangeBps(regPrice, prevClose)
        val preBps = YahooQuoteNormalizer.computeChangeBps(prePrice, regPrice ?: prevClose)
        val postBps = YahooQuoteNormalizer.computeChangeBps(postPrice, regPrice ?: prevClose)
        val marketCap = meta["marketCap"]?.jsonPrimitive?.doubleOrNull?.takeIf { it.isFinite() && it > 0.0 }
        val providerState = meta["marketState"]?.jsonPrimitive?.contentOrNull
        val regTimeSec = meta["regularMarketTime"]?.jsonPrimitive?.longOrNull?.takeIf { it > 1_000_000_000L }
        val observedAtUtc = regTimeSec?.let { Instant.ofEpochSecond(it).toString() }

        val session = YahooQuoteNormalizer.resolveExchangeSessionState(
            market = "US",
            providerMarketState = providerState,
            nowUtc = nowUtc,
            fetchSucceeded = regPrice != null,
        )
        return UsExtendedQuoteSnapshot(
            symbol = symbol.uppercase(),
            regularPrice = regPrice,
            prevClosePrice = prevClose,
            regularChangeBps = regBps,
            preMarketPrice = prePrice,
            preMarketChangeBps = preBps,
            postMarketPrice = postPrice,
            postMarketChangeBps = postBps,
            sessionState = session,
            degradedFromOvernight = session == ExtendedSessionState.OVERNIGHT && prePrice == null && postPrice == null,
            marketCapUsd = marketCap,
            observedAtUtc = observedAtUtc,
            fetchedAtUtc = nowUtc.toString(),
            dataQuality = if (regPrice != null && regPrice > 0.0) DataQuality.CONFIRMED else DataQuality.UNAVAILABLE,
        )
    }

    /**
     * Fetches a priority subset of categorized indices concurrently (e.g. Top 3 US or Core 7 Drawdown indices)
     * so primary cards paint immediately without waiting for secondary directories.
     */
    suspend fun fetchPriorityIndices(
        codes: Set<String>,
        allowOnline: Boolean = true,
    ): List<CategorizedIndexItem> = withContext(Dispatchers.IO) {
        val normCodes = codes.map { it.trim().uppercase() }.toSet()
        val targets = DEFAULT_INDEX_DIRECTORY.filter { it.code.uppercase() in normCodes }
        if (!allowOnline || targets.isEmpty()) return@withContext targets
        fetchIndicesConcurrently(targets)
    }

    suspend fun fetchCategorizedIndicesDirectory(
        allowOnline: Boolean = true,
    ): List<CategorizedIndexItem> = withContext(Dispatchers.IO) {
        if (!allowOnline) return@withContext DEFAULT_INDEX_DIRECTORY
        fetchIndicesConcurrently(DEFAULT_INDEX_DIRECTORY)
    }

    private suspend fun fetchIndicesConcurrently(targets: List<CategorizedIndexItem>): List<CategorizedIndexItem> {
        val sem = Semaphore(4)
        val nowUtc = Instant.now()
        val pref = getMarketDataSourcePreference()

        // Optional batch Tencent quote pre-fetch for mapped indices (blazing fast single call!)
        val tencentCodes = targets.mapNotNull { INDEX_TENCENT_CODE_BY_KEY[it.code.uppercase()] }.distinct()
        val tencentBatch = if (tencentCodes.isNotEmpty() && (pref == MarketDataSourcePreference.TENCENT || pref == MarketDataSourcePreference.AUTO)) {
            runCatching { fetchTencentIndexBatch(tencentCodes, nowUtc) }.getOrDefault(emptyMap())
        } else {
            emptyMap()
        }

        return coroutineScope {
            targets.map { base ->
                async {
                    sem.withPermit {
                        fetchSingleIndexMultiSource(base, pref, tencentBatch, nowUtc)
                    }
                }
            }.awaitAll()
        }
    }

    private fun fetchSingleIndexMultiSource(
        base: CategorizedIndexItem,
        pref: MarketDataSourcePreference,
        tencentBatch: Map<String, TencentIndexQuote>,
        nowUtc: Instant,
    ): CategorizedIndexItem {
        val codeKey = base.code.uppercase()
        val isCnOrHstech = codeKey in setOf("CSI300", "HSTECH")
        val order = when (pref) {
            MarketDataSourcePreference.TENCENT -> listOf("tencent", "eastmoney", "yahoo")
            MarketDataSourcePreference.EASTMONEY -> listOf("eastmoney", "tencent", "yahoo")
            MarketDataSourcePreference.YAHOO -> listOf("yahoo", "tencent", "eastmoney")
            MarketDataSourcePreference.AUTO -> if (isCnOrHstech) {
                listOf("eastmoney", "tencent", "yahoo")
            } else {
                listOf("yahoo", "tencent", "eastmoney")
            }
        }

        for (src in order) {
            val resolved: CategorizedIndexItem? = when (src) {
                "yahoo" -> {
                    val enc = YahooQuoteNormalizer.encodeYahooPathSymbol(base.yahooSymbol)
                    val url = "$yahooBaseUrl/v8/finance/chart/$enc?range=1y&interval=1d"
                    val raw = runCatching { fetchText(url, NetworkPolicyId.MARKET_QUOTE_POLICY, quoteClient) }.getOrNull()
                    raw?.let { runCatching { parseCategorizedIndexFromChart(base, it, nowUtc) }.getOrNull() }
                }
                "eastmoney" -> {
                    val secid = INDEX_EASTMONEY_SECID_BY_KEY[codeKey]
                    if (secid != null) {
                        runCatching { fetchEastMoneyIndex1Y(base, secid, nowUtc) }.getOrNull()
                    } else null
                }
                "tencent" -> {
                    val tcSym = INDEX_TENCENT_CODE_BY_KEY[codeKey]
                    val hit = tcSym?.let { tencentBatch[it.lowercase()] }
                        ?: tcSym?.let { runCatching { fetchTencentIndexBatch(listOf(it), nowUtc)[it.lowercase()] }.getOrNull() }
                    hit?.let { q ->
                        val session = YahooQuoteNormalizer.resolveExchangeSessionState(
                            market = base.market,
                            providerMarketState = null,
                            nowUtc = nowUtc,
                            fetchSucceeded = true,
                        )
                        val high52 = q.high52w?.takeIf { it > 0.0 }
                        base.copy(
                            lastPrice = q.lastPrice,
                            prevClose = q.prevClose,
                            changeBps = q.changeBps,
                            high52w = high52,
                            drawdown52wBps = YahooQuoteNormalizer.computeDrawdownBps(q.lastPrice, high52),
                            peak52wVerified = high52 != null,
                            sessionState = session,
                            observedAtUtc = nowUtc.toString(),
                            fetchedAtUtc = nowUtc.toString(),
                            dataQuality = DataQuality.CONFIRMED,
                        )
                    }
                }
                else -> null
            }
            if (resolved != null && resolved.dataQuality == DataQuality.CONFIRMED && resolved.lastPrice != null) {
                return resolved
            }
        }
        return base.copy(sessionState = ExtendedSessionState.UNKNOWN, fetchedAtUtc = nowUtc.toString())
    }

    internal data class TencentIndexQuote(
        val tencentSym: String,
        val lastPrice: Double,
        val prevClose: Double?,
        val changeBps: Int?,
        val high52w: Double? = null,
    )

    internal fun fetchTencentIndexBatch(
        tencentSymbols: List<String>,
        nowUtc: Instant = Instant.now(),
    ): Map<String, TencentIndexQuote> {
        if (tencentSymbols.isEmpty()) return emptyMap()
        val url = "${tencentQuoteBaseUrl.trimEnd('/')}/q=${tencentSymbols.joinToString(",")}"
        NetworkPolicies.assertOutboundUrl(
            policy = NetworkPolicyId.MARKET_QUOTE_POLICY,
            rawUrl = url,
            options = PolicyValidationOptions(allowLoopbackForTest = allowLoopbackForTest),
        )
        val req = Request.Builder().url(url).header("User-Agent", CHROME_USER_AGENT).get().build()
        return quoteClient.newCall(req).execute().use { resp ->
            if (!resp.isSuccessful) return emptyMap()
            val bytes = resp.body?.bytes() ?: return emptyMap()
            val text = runCatching { String(bytes, Charset.forName("GB18030")) }.getOrElse { String(bytes, Charsets.UTF_8) }
            parseTencentIndexBatchBody(text)
        }
    }

    internal fun parseTencentIndexBatchBody(body: String): Map<String, TencentIndexQuote> {
        val out = linkedMapOf<String, TencentIndexQuote>()
        for (line in body.lines()) {
            val eqIdx = line.indexOf('=')
            if (eqIdx <= 0) continue
            val keyPart = line.substring(0, eqIdx).substringAfter("v_").trim().lowercase(Locale.US)
            val rawPayload = line.substring(eqIdx + 1).trim().trimEnd(';').trim('"')
            if (keyPart.isEmpty() || rawPayload.isEmpty()) continue
            val cols = rawPayload.split('~')
            if (cols.size < 33) continue
            val price = cols[3].trim().toDoubleOrNull()?.takeIf { it.isFinite() && it > 0.0 } ?: continue
            val prevClose = cols[4].trim().toDoubleOrNull()?.takeIf { it.isFinite() && it > 0.0 }
            val pct = cols[32].trim().toDoubleOrNull()?.takeIf { it.isFinite() }
            val changeBps = when {
                pct != null -> (pct * 100.0).roundToInt()
                prevClose != null -> (((price - prevClose) / prevClose) * 10_000.0).roundToInt()
                else -> null
            }
            out[keyPart] = TencentIndexQuote(
                tencentSym = keyPart,
                lastPrice = price,
                prevClose = prevClose,
                changeBps = changeBps,
                high52w = null,
            )
        }
        return out
    }

    private fun fetchEastMoneyIndex1Y(
        base: CategorizedIndexItem,
        secid: String,
        nowUtc: Instant,
    ): CategorizedIndexItem? {
        val url = "${eastMoneyHisBaseUrl.trimEnd('/')}/api/qt/stock/kline/get" +
            "?secid=${URLEncoder.encode(secid, "UTF-8")}&klt=101&fqt=1&beg=0&end=20500101&lmt=260" +
            "&fields1=f1,f2,f3,f4,f5,f6&fields2=f51,f52,f53,f54,f55,f56"
        NetworkPolicies.assertOutboundUrl(
            policy = NetworkPolicyId.MARKET_QUOTE_POLICY,
            rawUrl = url,
            options = PolicyValidationOptions(allowLoopbackForTest = allowLoopbackForTest),
        )
        val req = Request.Builder()
            .url(url)
            .header("User-Agent", CHROME_USER_AGENT)
            .header("Referer", "https://quote.eastmoney.com/")
            .get()
            .build()
        val body = quoteClient.newCall(req).execute().use { resp ->
            if (!resp.isSuccessful) return null
            resp.body?.string().orEmpty()
        }
        return parseEastMoneyIndex1YJson(base, body, nowUtc)
    }

    internal fun parseEastMoneyIndex1YJson(
        base: CategorizedIndexItem,
        rawJson: String,
        nowUtc: Instant = Instant.now(),
    ): CategorizedIndexItem? {
        val data = json.parseToJsonElement(rawJson).jsonObject["data"]?.jsonObject ?: return null
        val klines = data["klines"]?.jsonArray ?: return null
        val closes = mutableListOf<Double>()
        val highs = mutableListOf<Double>()
        for (el in klines) {
            val cols = el.jsonPrimitive.content.split(',')
            if (cols.size < 5) continue
            val close = cols[2].trim().toDoubleOrNull()?.takeIf { it.isFinite() && it > 0.0 } ?: continue
            val high = cols[3].trim().toDoubleOrNull()?.takeIf { it.isFinite() && it > 0.0 } ?: close
            closes += close
            highs += maxOf(high, close)
        }
        if (closes.isEmpty()) return null
        val last = closes.last()
        val prev = if (closes.size >= 2) closes[closes.lastIndex - 1] else null
        val high52w = if (highs.size >= 180) highs.maxOrNull() else null
        val session = YahooQuoteNormalizer.resolveExchangeSessionState(
            market = base.market,
            providerMarketState = null,
            nowUtc = nowUtc,
            fetchSucceeded = true,
        )
        return base.copy(
            lastPrice = last,
            prevClose = prev,
            changeBps = YahooQuoteNormalizer.computeChangeBps(last, prev),
            high52w = high52w,
            drawdown52wBps = YahooQuoteNormalizer.computeDrawdownBps(last, high52w),
            peak52wVerified = high52w != null,
            sessionState = session,
            observedAtUtc = nowUtc.toString(),
            fetchedAtUtc = nowUtc.toString(),
            dataQuality = DataQuality.CONFIRMED,
        )
    }

    internal fun parseCategorizedIndexFromChart(
        base: CategorizedIndexItem,
        rawJson: String,
        nowUtc: Instant = Instant.now(),
    ): CategorizedIndexItem? {
        val result = json.parseToJsonElement(rawJson).jsonObject["chart"]?.jsonObject
            ?.get("result")?.jsonArray?.firstOrNull()?.jsonObject ?: return null
        val meta = result["meta"]?.jsonObject ?: return null
        val last = meta["regularMarketPrice"]?.jsonPrimitive?.doubleOrNull
            ?.takeIf { it.isFinite() && it > 0.0 } ?: return null

        val tzName = meta["exchangeTimezoneName"]?.jsonPrimitive?.contentOrNull
        val zone = tzName?.let { runCatching { ZoneId.of(it) }.getOrNull() } ?: nyZone
        // Round 6 R6-01/R6-02/R6-03: strictly safe prior-day close (NEVER 1y chartPreviousClose!)
        val prev = YahooQuoteNormalizer.resolveSafePreviousClose(
            resultObj = result,
            rangeIsMultiDay = true,
            fallbackZone = zone,
        )
        // Round 6 Batch 1: verified 52-week high ONLY (never intraday dayHigh!)
        val high52w = YahooQuoteNormalizer.resolveVerified52WeekHigh(
            resultObj = result,
            isOneYearRange = true,
        )
        val ddBps = YahooQuoteNormalizer.computeDrawdownBps(last, high52w)
        val regTimeSec = meta["regularMarketTime"]?.jsonPrimitive?.longOrNull?.takeIf { it > 1_000_000_000L }
        val observedAtUtc = regTimeSec?.let { Instant.ofEpochSecond(it).toString() }
        val session = YahooQuoteNormalizer.resolveExchangeSessionState(
            market = base.market,
            providerMarketState = meta["marketState"]?.jsonPrimitive?.contentOrNull,
            nowUtc = nowUtc,
            fetchSucceeded = true,
        )
        return base.copy(
            lastPrice = last,
            prevClose = prev,
            changeBps = YahooQuoteNormalizer.computeChangeBps(last, prev),
            high52w = high52w,
            drawdown52wBps = ddBps,
            peak52wVerified = high52w != null,
            sessionState = session,
            observedAtUtc = observedAtUtc,
            fetchedAtUtc = nowUtc.toString(),
            dataQuality = DataQuality.CONFIRMED,
        )
    }

    /**
     * Fetches real monthly return matrix for `^NDX` (default), `^GSPC`, `QQQ` (ETF adjusted close), or `^XNDX` (Total Return).
     * Strictly NEVER substitutes `^NDX` when `^XNDX` is requested and unavailable (R6-05)!
     */
    suspend fun fetchMonthlyMatrix(
        symbol: String = "^NDX",
        allowOnline: Boolean = true,
    ): XndxMonthlyMatrixSnapshot = withContext(Dispatchers.IO) {
        val norm = symbol.trim().uppercase()
        val (titleZh, titleEn, methodology) = when (norm) {
            "^XNDX", "XNDX" -> Triple("纳指 100 全收益 (^XNDX)", "Nasdaq-100 Total Return (^XNDX)", MatrixMethodology.TOTAL_RETURN)
            "QQQ" -> Triple("纳指 ETF 复权表现 (QQQ)", "Nasdaq-100 ETF Adj. Return (QQQ)", MatrixMethodology.ETF_ADJ_CLOSE)
            "^GSPC", "SPX" -> Triple("标普 500 (^GSPC)", "S&P 500 (^GSPC)", MatrixMethodology.PRICE_RETURN)
            else -> Triple("纳指 100 (^NDX)", "Nasdaq-100 (^NDX)", MatrixMethodology.PRICE_RETURN)
        }
        val querySymbol = when (norm) {
            "XNDX" -> "^XNDX"
            "NDX" -> "^NDX"
            "SPX" -> "^GSPC"
            else -> norm
        }
        if (!allowOnline) {
            return@withContext XndxMonthlyMatrixSnapshot(
                symbol = querySymbol,
                titleZh = titleZh,
                titleEn = titleEn,
                methodology = methodology,
                rows = emptyList(),
                monthStats = emptyList(),
                dataQuality = DataQuality.UNAVAILABLE,
                errorZh = "当前为离线状态，暂无法获取月度历史表现，联网后点击重试。",
                errorEn = "Offline mode; connect to load monthly returns matrix.",
            )
        }
        val url = buildMonthlyMatrixUrl(querySymbol)
        val raw = runCatching { fetchText(url, NetworkPolicyId.MARKET_QUOTE_POLICY, quoteClient) }.getOrElse { err ->
            return@withContext XndxMonthlyMatrixSnapshot(
                symbol = querySymbol,
                titleZh = titleZh,
                titleEn = titleEn,
                methodology = methodology,
                rows = emptyList(),
                monthStats = emptyList(),
                dataQuality = DataQuality.UNAVAILABLE,
                errorZh = YahooQuoteNormalizer.friendlyMarketError(err, isZh = true),
                errorEn = YahooQuoteNormalizer.friendlyMarketError(err, isZh = false),
            )
        }
        buildMonthlyMatrixFromYahooJson(querySymbol, titleZh, titleEn, methodology, raw)
    }

    /**
     * Round 6.1 Live-Audit Fix:
     * Yahoo Finance silently downgrades `range=max&interval=1mo` to 3-month quarterly bars on `^NDX`.
     * Explicit `period1=473385600` (1985-01-01 UTC) .. `period2=now` with `interval=1mo&includeAdjustedClose=true`
     * returns true 1-month bars across the full history (496+ consecutive monthly bars).
     */
    internal fun buildMonthlyMatrixUrl(
        querySymbol: String,
        period2EpochSec: Long = Instant.now().epochSecond,
    ): String {
        val enc = YahooQuoteNormalizer.encodeYahooPathSymbol(querySymbol)
        return "$yahooBaseUrl/v8/finance/chart/$enc?period1=$MONTHLY_MATRIX_START_EPOCH_SEC&period2=$period2EpochSec&interval=1mo&includeAdjustedClose=true"
    }

    fun buildMonthlyMatrixFromYahooJson(
        symbol: String,
        titleZh: String,
        titleEn: String,
        methodology: MatrixMethodology,
        rawJson: String,
        today: LocalDate = LocalDate.now(nyZone),
    ): XndxMonthlyMatrixSnapshot {
        val fetchedAt = Instant.now().toString()
        val result = runCatching {
            json.parseToJsonElement(rawJson).jsonObject["chart"]?.jsonObject
                ?.get("result")?.jsonArray?.firstOrNull()?.jsonObject
        }.getOrNull() ?: return XndxMonthlyMatrixSnapshot(
            symbol, titleZh, titleEn, methodology, emptyList(), emptyList(),
            DataQuality.UNAVAILABLE, "暂未获取到该指数的月度历史数据，请稍后重试。", "No monthly bars returned.", fetchedAt,
        )

        val timestamps = result["timestamp"]?.jsonArray.orEmpty().mapNotNull { it.jsonPrimitive.longOrNull }
        // Use adjclose ONLY for ETF_ADJ_CLOSE (QQQ) or TOTAL_RETURN; use close for price indices (^NDX, ^GSPC)
        val closes = if (methodology == MatrixMethodology.ETF_ADJ_CLOSE) {
            result["indicators"]?.jsonObject?.get("adjclose")?.jsonArray?.firstOrNull()?.jsonObject?.get("adjclose")?.jsonArray
                ?: result["indicators"]?.jsonObject?.get("quote")?.jsonArray?.firstOrNull()?.jsonObject?.get("close")?.jsonArray
        } else {
            result["indicators"]?.jsonObject?.get("quote")?.jsonArray?.firstOrNull()?.jsonObject?.get("close")?.jsonArray
                ?: result["indicators"]?.jsonObject?.get("adjclose")?.jsonArray?.firstOrNull()?.jsonObject?.get("adjclose")?.jsonArray
        } ?: return XndxMonthlyMatrixSnapshot(
            symbol, titleZh, titleEn, methodology, emptyList(), emptyList(),
            DataQuality.UNAVAILABLE, "暂未获取到有效月度收盘序列。", "Missing monthly closes.", fetchedAt,
        )

        val byYm = linkedMapOf<Pair<Int, Int>, Double>()
        for (i in timestamps.indices) {
            val c = closes.getOrNull(i)?.jsonPrimitive?.doubleOrNull ?: continue
            if (!c.isFinite() || c <= 0.0) continue
            val d = Instant.ofEpochSecond(timestamps[i]).atZone(nyZone).toLocalDate()
            byYm[d.year to d.monthValue] = c
        }
        // R6-05: < 2 monthly bars (e.g. ^XNDX single-bar feed) -> honest UNAVAILABLE, NEVER substitute!
        if (byYm.size < 2) {
            return XndxMonthlyMatrixSnapshot(
                symbol, titleZh, titleEn, methodology, emptyList(), emptyList(),
                DataQuality.UNAVAILABLE,
                "公开数据源暂未提供 $symbol 足够的历史月线数据（不会以其他指数替代），可切换查看纳指100 (^NDX) 或 QQQ 复权表现。",
                "Insufficient public monthly history for $symbol (not substituted). Try ^NDX or QQQ adjusted return.",
                fetchedAt,
            )
        }

        val sortedYms = byYm.keys.sortedWith(compareBy<Pair<Int, Int>> { it.first }.thenBy { it.second })
        val monthlyRet = mutableMapOf<Pair<Int, Int>, Int>()
        for (i in 1 until sortedYms.size) {
            val prevKey = sortedYms[i - 1]
            val curKey = sortedYms[i]
            // R6-06: Strictly require immediately preceding month — NEVER bridge across missing months!
            val expectedPrevYear = if (curKey.second == 1) curKey.first - 1 else curKey.first
            val expectedPrevMonth = if (curKey.second == 1) 12 else curKey.second - 1
            if (prevKey.first == expectedPrevYear && prevKey.second == expectedPrevMonth) {
                val pVal = byYm[prevKey] ?: continue
                val cVal = byYm[curKey] ?: continue
                monthlyRet[curKey] = (((cVal - pVal) / pVal) * 10_000.0).roundToInt()
            }
        }

        val years = monthlyRet.keys.map { it.first }.distinct().sortedDescending()
        val currentYear = today.year
        val rows = years.map { yr ->
            val monthsList = (1..12).map { m -> monthlyRet[yr to m] } // Missing months stay NULL!
            val present = monthsList.filterNotNull()
            val isYtd = yr == currentYear
            val isCompleteYear = present.size == 12
            // Only compute compounded annual return for COMPLETE 12-month years OR explicit current YTD (when contiguous from Jan)!
            val ytdContiguous = isYtd && monthsList.take(present.size).all { it != null } && present.isNotEmpty()
            val annualBps = if (isCompleteYear || ytdContiguous) {
                var prod = 1.0
                for (bps in present) prod *= (1.0 + bps / 10_000.0)
                ((prod - 1.0) * 10_000.0).roundToInt()
            } else {
                null
            }
            YearMonthlyReturnRow(
                year = yr,
                isYtd = isYtd,
                annualReturnBps = annualBps,
                monthsBps = monthsList,
                isCompleteYear = isCompleteYear,
            )
        }

        val stats = computeStatsForRows(rows, excludeInProgressMonth = today.year to today.monthValue)

        return XndxMonthlyMatrixSnapshot(
            symbol = symbol,
            titleZh = titleZh,
            titleEn = titleEn,
            methodology = methodology,
            rows = rows,
            monthStats = stats,
            dataQuality = if (rows.isNotEmpty()) DataQuality.CONFIRMED else DataQuality.UNAVAILABLE,
            fetchedAtUtc = fetchedAt,
        )
    }

    /**
     * Window-scoped statistics helper (R6-07):
     * Computes up-rate, median, mean, best, worst strictly over the visible [rows] window,
     * returning `null` (NEVER `0`) when a month has zero samples, and excluding the still-open current month!
     */
    fun computeStatsForRows(
        rows: List<YearMonthlyReturnRow>,
        excludeInProgressMonth: Pair<Int, Int>? = LocalDate.now(nyZone).let { it.year to it.monthValue },
    ): List<MonthlyMatrixStatsColumn> = (1..12).map { m ->
        val vals = rows.mapNotNull { row ->
            if (excludeInProgressMonth != null && row.year == excludeInProgressMonth.first && m == excludeInProgressMonth.second) {
                null
            } else {
                row.monthsBps.getOrNull(m - 1)
            }
        }.sorted()
        if (vals.isEmpty()) {
            MonthlyMatrixStatsColumn(m, 0, null, null, null, null, null)
        } else {
            val upRate = ((vals.count { it > 0 } * 100.0) / vals.size).roundToInt()
            val median = if (vals.size % 2 == 1) vals[vals.size / 2] else (vals[vals.size / 2 - 1] + vals[vals.size / 2]) / 2
            MonthlyMatrixStatsColumn(
                month = m,
                sampleCount = vals.size,
                upRatePct = upRate,
                medianBps = median,
                meanBps = vals.average().roundToInt(),
                bestBps = vals.last(),
                worstBps = vals.first(),
            )
        }
    }

    /**
     * Unified CNN Fear & Greed fetcher (Round 6 Batch 4):
     * ONE single `MARKET_INTEL_POLICY` request with Chrome `User-Agent` + `Referer: https://www.cnn.com/markets/fear-and-greed`
     * returning BOTH current score + 7 sub-factors AND 1-year continuous history (`America/New_York` ISO date + 1dp precision)!
     */
    suspend fun fetchCnnFearGreed1YTrend(allowOnline: Boolean = true): FearGreedTrendResult = withContext(Dispatchers.IO) {
        val nowIso = Instant.now().toString()
        if (!allowOnline) {
            return@withContext FearGreedTrendResult(
                points = emptyList(),
                dataQuality = DataQuality.UNAVAILABLE,
                errorZh = "当前为离线状态，暂无法获取市场情绪指数，联网后点击重试。",
                errorEn = "Offline mode; CNN Fear & Greed unavailable.",
                fetchedAtUtc = nowIso,
            )
        }
        val startDate = LocalDate.now(nyZone).minusYears(1).toString()
        val url = "$cnnBaseUrl/index/fearandgreed/graphdata/$startDate"
        val raw = runCatching {
            fetchCnnText(url)
        }.getOrElse { err ->
            return@withContext FearGreedTrendResult(
                points = emptyList(),
                dataQuality = DataQuality.UNAVAILABLE,
                errorZh = YahooQuoteNormalizer.friendlyMarketError(err, isZh = true),
                errorEn = YahooQuoteNormalizer.friendlyMarketError(err, isZh = false),
                fetchedAtUtc = nowIso,
            )
        }
        val pts = runCatching { parseCnnFearGreedHistoryJson(raw) }.getOrDefault(emptyList())
        val currentSnap = runCatching { parseCnnCurrentSnapshotJson(raw, nowIso) }.getOrNull()
        if (pts.isEmpty() && currentSnap == null) {
            FearGreedTrendResult(
                points = emptyList(),
                dataQuality = DataQuality.UNAVAILABLE,
                errorZh = "暂未获取到有效市场情绪数据，请点击重试。",
                errorEn = "No market sentiment data returned. Tap to retry.",
                fetchedAtUtc = nowIso,
            )
        } else {
            FearGreedTrendResult(
                points = pts,
                dataQuality = DataQuality.CONFIRMED,
                currentSnapshot = currentSnap,
                fetchedAtUtc = nowIso,
            )
        }
    }

    fun parseCnnFearGreedHistoryJson(rawJson: String): List<FearGreedHistoryPoint> {
        val root = json.parseToJsonElement(rawJson).jsonObject
        val data = root["fear_and_greed_historical"]?.jsonObject?.get("data")?.jsonArray ?: return emptyList()
        return data.mapNotNull { el ->
            val o = el as? JsonObject ?: return@mapNotNull null
            val xMs = o["x"]?.jsonPrimitive?.doubleOrNull?.toLong() ?: return@mapNotNull null
            val yRaw = o["y"]?.jsonPrimitive?.doubleOrNull?.takeIf { it.isFinite() } ?: return@mapNotNull null
            val y1dp = (yRaw.coerceIn(0.0, 100.0) * 10.0).roundToInt() / 10.0
            val yInt = y1dp.roundToInt().coerceIn(0, 100)
            val rating = o["rating"]?.jsonPrimitive?.contentOrNull.orEmpty()
            val dateIso = Instant.ofEpochMilli(xMs).atZone(nyZone).toLocalDate().toString()
            FearGreedHistoryPoint(dateIso = dateIso, score = yInt, rating = rating, scoreExact = y1dp)
        }.distinctBy { it.dateIso }.sortedBy { it.dateIso }
    }

    fun parseCnnCurrentSnapshotJson(rawJson: String, updatedAtUtc: String = Instant.now().toString()): FearGreedSnapshot? {
        val root = json.parseToJsonElement(rawJson).jsonObject
        val fg = root["fear_and_greed"]?.jsonObject ?: return null
        val scoreRaw = fg["score"]?.jsonPrimitive?.doubleOrNull?.takeIf { it.isFinite() } ?: return null
        val scoreInt = scoreRaw.roundToInt().coerceIn(0, 100)
        val prevClose = fg["previous_close"]?.jsonPrimitive?.doubleOrNull?.roundToInt()?.coerceIn(0, 100)
        val prev1W = fg["previous_1_week"]?.jsonPrimitive?.doubleOrNull?.roundToInt()?.coerceIn(0, 100)
        val prev1M = fg["previous_1_month"]?.jsonPrimitive?.doubleOrNull?.roundToInt()?.coerceIn(0, 100)
        val prev1Y = fg["previous_1_year"]?.jsonPrimitive?.doubleOrNull?.roundToInt()?.coerceIn(0, 100)
        val ts = fg["timestamp"]?.jsonPrimitive?.contentOrNull ?: updatedAtUtc

        val factorSpecs = listOf(
            Triple("market_momentum_sp500", "市场动量 (标普500)", "Market Momentum"),
            Triple("stock_price_strength", "股价强度 (52周新高/新低)", "Stock Price Strength"),
            Triple("stock_price_breadth", "市场广度", "Stock Price Breadth"),
            Triple("put_call_options", "期权看跌/看涨比", "Put & Call Options"),
            Triple("market_volatility_vix", "市场波动率 (VIX)", "Market Volatility (VIX)"),
            Triple("junk_bond_demand", "高收益债需求", "Junk Bond Demand"),
            Triple("safe_haven_demand", "避险资产需求", "Safe Haven Demand"),
        )
        val factors = factorSpecs.mapNotNull { (key, labelZh, labelEn) ->
            val fo = root[key]?.jsonObject ?: return@mapNotNull null
            val sc = fo["score"]?.jsonPrimitive?.doubleOrNull?.roundToInt()?.coerceIn(0, 100) ?: return@mapNotNull null
            FearGreedSubFactor(
                id = key,
                labelZh = labelZh,
                labelEn = labelEn,
                score = sc,
                zone = FearGreedZone.fromScore(sc),
            )
        }
        return FearGreedSnapshot(
            score = scoreInt,
            zone = FearGreedZone.fromScore(scoreInt),
            previousCloseScore = prevClose,
            oneWeekAgoScore = prev1W,
            oneMonthAgoScore = prev1M,
            oneYearAgoScore = prev1Y,
            factors = factors,
            sourceId = "cnn_fear_and_greed",
            sourceLabelZh = "CNN 市场恐惧与贪婪指数",
            sourceLabelEn = "CNN Fear & Greed Index",
            updatedAtUtc = ts,
            isLive = true,
            isAvailable = true,
            dataQuality = DataQuality.CONFIRMED,
        )
    }

    /**
     * Round 7 Wave 1: 8-Dimension US Market Sentiment Cockpit!
     * Concurrently fetches CNN Fear & Greed, VIX, VIX/VIX3M Term Structure (Backwardation > 1.0),
     * SKEW Tail Risk, Credit Risk Appetite (HYG/TLT), US 10Y Yield (^TNX), S&P 500 vs 200D SMA Deviation,
     * and Crypto Fear & Greed (alternative.me) with per-card graceful degradation!
     */
    suspend fun fetchUsSentimentCockpit(
        allowOnline: Boolean = true,
    ): Map<UsSentimentDimensionId, UsSentimentDimensionSnapshot> = withContext(Dispatchers.IO) {
        val nowIso = Instant.now().toString()
        if (!allowOnline) {
            return@withContext UsSentimentDimensionId.entries.associateWith { id ->
                unavailableSentiment(
                    id = id,
                    zh = "当前为离线状态，联网后点击刷新即可查看。",
                    en = "Offline mode; connect and refresh to load.",
                    fetchedAtUtc = nowIso,
                )
            }
        }
        val sem = Semaphore(4)
        coroutineScope {
            val cnnDef = async { sem.withPermit { runCatching { fetchCnnDimension(nowIso) }.getOrElse { err -> unavailableSentiment(UsSentimentDimensionId.CNN_FEAR_GREED, err, nowIso) } } }
            val vixSeriesDef = async { sem.withPermit { runCatching { fetchYahooDailySeries("^VIX", "1y") }.getOrDefault(emptyList()) } }
            val vix3mSeriesDef = async { sem.withPermit { runCatching { fetchYahooDailySeries("^VIX3M", "1y") }.getOrDefault(emptyList()) } }
            val skewSeriesDef = async { sem.withPermit { runCatching { fetchYahooDailySeries("^SKEW", "1y") }.getOrDefault(emptyList()) } }
            val hygSeriesDef = async { sem.withPermit { runCatching { fetchYahooDailySeries("HYG", "1y") }.getOrDefault(emptyList()) } }
            val tltSeriesDef = async { sem.withPermit { runCatching { fetchYahooDailySeries("TLT", "1y") }.getOrDefault(emptyList()) } }
            val tnxSeriesDef = async { sem.withPermit { runCatching { fetchYahooDailySeries("^TNX", "1y") }.getOrDefault(emptyList()) } }
            val spxSeriesDef = async { sem.withPermit { runCatching { fetchYahooDailySeries("^GSPC", "2y") }.getOrDefault(emptyList()) } }
            val cryptoDef = async { sem.withPermit { runCatching { fetchCryptoFearGreedDimension(nowIso) }.getOrElse { err -> unavailableSentiment(UsSentimentDimensionId.CRYPTO_FNG, err, nowIso) } } }

            val cnnSnap = cnnDef.await()
            val vixPts = vixSeriesDef.await()
            val vix3mPts = vix3mSeriesDef.await()
            val skewPts = skewSeriesDef.await()
            val hygPts = hygSeriesDef.await()
            val tltPts = tltSeriesDef.await()
            val tnxPts = tnxSeriesDef.await()
            val spxPts = spxSeriesDef.await()
            val cryptoSnap = cryptoDef.await()

            linkedMapOf(
                UsSentimentDimensionId.CNN_FEAR_GREED to cnnSnap,
                UsSentimentDimensionId.VIX to buildVixDimension(vixPts, nowIso),
                UsSentimentDimensionId.VIX_TERM to buildVixTermDimension(vixPts, vix3mPts, nowIso),
                UsSentimentDimensionId.SKEW to buildSkewDimension(skewPts, nowIso),
                UsSentimentDimensionId.CREDIT_RISK to buildCreditRiskDimension(hygPts, tltPts, nowIso),
                UsSentimentDimensionId.US10Y to buildUs10yDimension(tnxPts, nowIso),
                UsSentimentDimensionId.SPX_MA200 to buildSpxMa200Dimension(spxPts, nowIso),
                UsSentimentDimensionId.CRYPTO_FNG to cryptoSnap,
            )
        }
    }

    private suspend fun fetchCnnDimension(nowIso: String): UsSentimentDimensionSnapshot {
        val trend = fetchCnnFearGreed1YTrend(allowOnline = true)
        val pts = trend.points.map { SentimentCurvePoint(it.dateIso, it.scoreExact, it.rating) }
        val curVal = trend.currentSnapshot?.score?.toDouble() ?: pts.lastOrNull()?.value
        if (curVal == null || trend.dataQuality == DataQuality.UNAVAILABLE) {
            return unavailableSentiment(
                id = UsSentimentDimensionId.CNN_FEAR_GREED,
                zh = trend.errorZh ?: "CNN 恐贪暂不可用，请重试。",
                en = trend.errorEn ?: "CNN Fear & Greed unavailable.",
                fetchedAtUtc = nowIso,
            )
        }
        val zone = FearGreedZone.fromScore(curVal.roundToInt())
        val prevVal = trend.currentSnapshot?.previousCloseScore?.toDouble() ?: pts.getOrNull(pts.lastIndex - 1)?.value
        val tone = when (zone) {
            FearGreedZone.EXTREME_FEAR -> "danger"
            FearGreedZone.FEAR -> "warn"
            FearGreedZone.NEUTRAL -> "neutral"
            FearGreedZone.GREED, FearGreedZone.EXTREME_GREED -> "positive"
        }
        return UsSentimentDimensionSnapshot(
            id = UsSentimentDimensionId.CNN_FEAR_GREED,
            currentValue = curVal,
            unitLabel = "/100",
            prevValue = prevVal,
            changePct = prevVal?.takeIf { it > 0.0 }?.let { ((curVal - it) / it) * 100.0 },
            percentile1Y = computePercentile1Y(pts.map { it.value }, curVal),
            statusZh = zone.labelZh,
            statusEn = zone.labelEn,
            tone = tone,
            sourceLabelZh = "CNN 市场恐惧与贪婪指数",
            sourceLabelEn = "CNN Fear & Greed Index",
            points = pts,
            cnnSnapshot = trend.currentSnapshot,
            dataQuality = DataQuality.CONFIRMED,
            fetchedAtUtc = nowIso,
        )
    }

    internal fun buildVixDimension(points: List<SentimentCurvePoint>, nowIso: String = Instant.now().toString()): UsSentimentDimensionSnapshot {
        val cur = points.lastOrNull()?.value ?: return unavailableSentiment(UsSentimentDimensionId.VIX, "暂未获取到 ^VIX 数据。", "Unable to load ^VIX.", nowIso)
        val prev = points.getOrNull(points.lastIndex - 1)?.value
        val (zh, en, tone) = when {
            cur >= 30.0 -> Triple("极度恐慌 (高波动)", "Extreme Panic (High Vol)", "danger")
            cur >= 20.0 -> Triple("波动升温 (谨慎)", "Elevated Volatility", "warn")
            cur >= 14.0 -> Triple("常态平稳", "Normal Regime", "neutral")
            else -> Triple("低波自满", "Low Vol Complacency", "positive")
        }
        return UsSentimentDimensionSnapshot(
            id = UsSentimentDimensionId.VIX,
            currentValue = cur,
            unitLabel = "",
            prevValue = prev,
            changePct = prev?.takeIf { it > 0.0 }?.let { ((cur - it) / it) * 100.0 },
            percentile1Y = computePercentile1Y(points.map { it.value }, cur),
            statusZh = zh,
            statusEn = en,
            tone = tone,
            sourceLabelZh = "CBOE 波动率指数 (^VIX)",
            sourceLabelEn = "CBOE Volatility Index (^VIX)",
            points = points,
            dataQuality = DataQuality.CONFIRMED,
            fetchedAtUtc = nowIso,
        )
    }

    internal fun buildVixTermDimension(
        vixPoints: List<SentimentCurvePoint>,
        vix3mPoints: List<SentimentCurvePoint>,
        nowIso: String = Instant.now().toString(),
    ): UsSentimentDimensionSnapshot {
        val v3mByDate = vix3mPoints.associate { it.dateIso to it.value }
        val ratioPts = vixPoints.mapNotNull { p ->
            val v3m = v3mByDate[p.dateIso] ?: return@mapNotNull null
            if (v3m <= 0.0) return@mapNotNull null
            SentimentCurvePoint(p.dateIso, p.value / v3m)
        }
        val cur = ratioPts.lastOrNull()?.value
            ?: return unavailableSentiment(UsSentimentDimensionId.VIX_TERM, "暂未获取到 VIX/VIX3M 期限结构。", "VIX/VIX3M ratio unavailable.", nowIso)
        val prev = ratioPts.getOrNull(ratioPts.lastIndex - 1)?.value
        val backwardation = cur > 1.0
        val (zh, en, tone) = when {
            backwardation -> Triple("期限倒挂预警 (Backwardation)", "Backwardation Stress (>1.0)", "danger")
            cur >= 0.92 -> Triple("结构趋紧", "Tightening Term Structure", "warn")
            else -> Triple("正常升水 (Contango)", "Healthy Contango", "positive")
        }
        return UsSentimentDimensionSnapshot(
            id = UsSentimentDimensionId.VIX_TERM,
            currentValue = cur,
            unitLabel = "x",
            prevValue = prev,
            changePct = prev?.takeIf { it > 0.0 }?.let { ((cur - it) / it) * 100.0 },
            percentile1Y = computePercentile1Y(ratioPts.map { it.value }, cur),
            statusZh = zh,
            statusEn = en,
            tone = tone,
            sourceLabelZh = "CBOE ^VIX / ^VIX3M 期限比值",
            sourceLabelEn = "CBOE ^VIX / ^VIX3M Term Ratio",
            points = ratioPts,
            isBackwardationWarning = backwardation,
            dataQuality = DataQuality.CONFIRMED,
            fetchedAtUtc = nowIso,
        )
    }

    internal fun buildSkewDimension(points: List<SentimentCurvePoint>, nowIso: String = Instant.now().toString()): UsSentimentDimensionSnapshot {
        val cur = points.lastOrNull()?.value ?: return unavailableSentiment(UsSentimentDimensionId.SKEW, "暂未获取到 ^SKEW 数据。", "Unable to load ^SKEW.", nowIso)
        val prev = points.getOrNull(points.lastIndex - 1)?.value
        val (zh, en, tone) = when {
            cur >= 145.0 -> Triple("黑天鹅尾部对冲偏高", "Elevated Tail-Risk Hedging", "danger")
            cur >= 130.0 -> Triple("尾部风险偏警觉", "Moderate Tail Risk", "warn")
            else -> Triple("尾部定价温和", "Calm Tail Pricing", "positive")
        }
        return UsSentimentDimensionSnapshot(
            id = UsSentimentDimensionId.SKEW,
            currentValue = cur,
            unitLabel = "",
            prevValue = prev,
            changePct = prev?.takeIf { it > 0.0 }?.let { ((cur - it) / it) * 100.0 },
            percentile1Y = computePercentile1Y(points.map { it.value }, cur),
            statusZh = zh,
            statusEn = en,
            tone = tone,
            sourceLabelZh = "CBOE 尾部偏度指数 (^SKEW)",
            sourceLabelEn = "CBOE SKEW Tail Risk (^SKEW)",
            points = points,
            dataQuality = DataQuality.CONFIRMED,
            fetchedAtUtc = nowIso,
        )
    }

    internal fun buildCreditRiskDimension(
        hygPoints: List<SentimentCurvePoint>,
        tltPoints: List<SentimentCurvePoint>,
        nowIso: String = Instant.now().toString(),
    ): UsSentimentDimensionSnapshot {
        val tltByDate = tltPoints.associate { it.dateIso to it.value }
        val ratioPts = hygPoints.mapNotNull { p ->
            val tlt = tltByDate[p.dateIso] ?: return@mapNotNull null
            if (tlt <= 0.0) return@mapNotNull null
            SentimentCurvePoint(p.dateIso, p.value / tlt)
        }
        val cur = ratioPts.lastOrNull()?.value
            ?: return unavailableSentiment(UsSentimentDimensionId.CREDIT_RISK, "暂未获取到 HYG/TLT 信用比值。", "HYG/TLT ratio unavailable.", nowIso)
        val prev = ratioPts.getOrNull(ratioPts.lastIndex - 1)?.value
        val pct1y = computePercentile1Y(ratioPts.map { it.value }, cur)
        val (zh, en, tone) = when {
            (pct1y ?: 50) >= 65 -> Triple("风险偏好强劲 (Risk-On)", "Strong Risk-On Credit", "positive")
            (pct1y ?: 50) <= 30 -> Triple("避险偏向美债 (Risk-Off)", "Risk-Off Flight to Safety", "warn")
            else -> Triple("信用偏好均衡", "Balanced Credit Appetite", "neutral")
        }
        return UsSentimentDimensionSnapshot(
            id = UsSentimentDimensionId.CREDIT_RISK,
            currentValue = cur,
            unitLabel = "x",
            prevValue = prev,
            changePct = prev?.takeIf { it > 0.0 }?.let { ((cur - it) / it) * 100.0 },
            percentile1Y = pct1y,
            statusZh = zh,
            statusEn = en,
            tone = tone,
            sourceLabelZh = "高收益债/长久期美债 (HYG / TLT)",
            sourceLabelEn = "High-Yield vs Long Treasury (HYG / TLT)",
            points = ratioPts,
            dataQuality = DataQuality.CONFIRMED,
            fetchedAtUtc = nowIso,
        )
    }

    internal fun buildUs10yDimension(points: List<SentimentCurvePoint>, nowIso: String = Instant.now().toString()): UsSentimentDimensionSnapshot {
        val normalized = points.map { p ->
            val pctVal = if (p.value > 20.0) p.value / 10.0 else p.value
            p.copy(value = pctVal)
        }
        val cur = normalized.lastOrNull()?.value
            ?: return unavailableSentiment(UsSentimentDimensionId.US10Y, "暂未获取到 10Y 美债收益率。", "US 10Y yield unavailable.", nowIso)
        val prev = normalized.getOrNull(normalized.lastIndex - 1)?.value
        val (zh, en, tone) = when {
            cur >= 4.75 -> Triple("高利率估值压制区", "High Yield Valuation Pressure", "danger")
            cur >= 4.25 -> Triple("利率偏高震荡", "Elevated Yield Zone", "warn")
            else -> Triple("利率环境相对温和", "Supportive Yield Regime", "positive")
        }
        return UsSentimentDimensionSnapshot(
            id = UsSentimentDimensionId.US10Y,
            currentValue = cur,
            unitLabel = "%",
            prevValue = prev,
            changePct = prev?.takeIf { it > 0.0 }?.let { ((cur - it) / it) * 100.0 },
            percentile1Y = computePercentile1Y(normalized.map { it.value }, cur),
            statusZh = zh,
            statusEn = en,
            tone = tone,
            sourceLabelZh = "美国 10 年期国债收益率 (^TNX)",
            sourceLabelEn = "US 10Y Treasury Yield (^TNX)",
            points = normalized,
            dataQuality = DataQuality.CONFIRMED,
            fetchedAtUtc = nowIso,
        )
    }

    internal fun buildSpxMa200Dimension(points2Y: List<SentimentCurvePoint>, nowIso: String = Instant.now().toString()): UsSentimentDimensionSnapshot {
        if (points2Y.size < 200) {
            return unavailableSentiment(
                id = UsSentimentDimensionId.SPX_MA200,
                zh = "标普500 历史日线不足 200 根，暂无法计算 200 日偏离度。",
                en = "Fewer than 200 S&P 500 daily bars available.",
                fetchedAtUtc = nowIso,
            )
        }
        var rolling = 0.0
        val devPts = mutableListOf<SentimentCurvePoint>()
        for (i in points2Y.indices) {
            rolling += points2Y[i].value
            if (i >= 200) rolling -= points2Y[i - 200].value
            if (i >= 199) {
                val ma200 = rolling / 200.0
                if (ma200 > 0.0) {
                    val devPct = ((points2Y[i].value - ma200) / ma200) * 100.0
                    devPts += SentimentCurvePoint(points2Y[i].dateIso, devPct)
                }
            }
        }
        val recent1Y = devPts.takeLast(252)
        val cur = recent1Y.lastOrNull()?.value
            ?: return unavailableSentiment(UsSentimentDimensionId.SPX_MA200, "标普 200 日偏离暂不可用。", "SPX vs 200D unavailable.", nowIso)
        val prev = recent1Y.getOrNull(recent1Y.lastIndex - 1)?.value
        val (zh, en, tone) = when {
            cur >= 12.0 -> Triple("高于年线显著过热", "Stretched Above 200D SMA", "warn")
            cur >= 0.0 -> Triple("多头趋势 (年线上方)", "Bullish Above 200D SMA", "positive")
            cur >= -6.0 -> Triple("跌破年线弱势整理", "Below 200D SMA", "warn")
            else -> Triple("深幅超卖区", "Deeply Oversold vs 200D", "danger")
        }
        return UsSentimentDimensionSnapshot(
            id = UsSentimentDimensionId.SPX_MA200,
            currentValue = cur,
            unitLabel = "%",
            prevValue = prev,
            changePct = prev?.let { cur - it },
            percentile1Y = computePercentile1Y(recent1Y.map { it.value }, cur),
            statusZh = zh,
            statusEn = en,
            tone = tone,
            sourceLabelZh = "标普 500 相对 200 日均线偏离 (^GSPC)",
            sourceLabelEn = "S&P 500 % Distance vs 200D SMA",
            points = recent1Y,
            dataQuality = DataQuality.CONFIRMED,
            fetchedAtUtc = nowIso,
        )
    }

    private fun fetchCryptoFearGreedDimension(nowIso: String): UsSentimentDimensionSnapshot {
        val url = "${alternativeMeBaseUrl.trimEnd('/')}/fng/?limit=365"
        val raw = fetchText(url, NetworkPolicyId.MARKET_INTEL_POLICY, intelClient)
        return parseAlternativeMeCryptoFngJson(raw, nowIso)
            ?: unavailableSentiment(UsSentimentDimensionId.CRYPTO_FNG, "暂未解析到加密恐贪数据。", "Unable to parse Crypto F&G.", nowIso)
    }

    internal fun parseAlternativeMeCryptoFngJson(
        rawJson: String,
        nowIso: String = Instant.now().toString(),
    ): UsSentimentDimensionSnapshot? {
        val data = json.parseToJsonElement(rawJson).jsonObject["data"]?.jsonArray ?: return null
        val pts = data.mapNotNull { el ->
            val o = el as? JsonObject ?: return@mapNotNull null
            val v = o["value"]?.jsonPrimitive?.contentOrNull?.toDoubleOrNull()?.takeIf { it.isFinite() } ?: return@mapNotNull null
            val tsSec = o["timestamp"]?.jsonPrimitive?.contentOrNull?.toLongOrNull() ?: return@mapNotNull null
            val rating = o["value_classification"]?.jsonPrimitive?.contentOrNull.orEmpty()
            val dateIso = Instant.ofEpochSecond(tsSec).atZone(ZoneId.of("UTC")).toLocalDate().toString()
            SentimentCurvePoint(dateIso = dateIso, value = v.coerceIn(0.0, 100.0), rating = rating)
        }.distinctBy { it.dateIso }.sortedBy { it.dateIso }
        val cur = pts.lastOrNull()?.value ?: return null
        val prev = pts.getOrNull(pts.lastIndex - 1)?.value
        val zone = FearGreedZone.fromScore(cur.roundToInt())
        val tone = when (zone) {
            FearGreedZone.EXTREME_FEAR -> "danger"
            FearGreedZone.FEAR -> "warn"
            FearGreedZone.NEUTRAL -> "neutral"
            FearGreedZone.GREED, FearGreedZone.EXTREME_GREED -> "positive"
        }
        return UsSentimentDimensionSnapshot(
            id = UsSentimentDimensionId.CRYPTO_FNG,
            currentValue = cur,
            unitLabel = "/100",
            prevValue = prev,
            changePct = prev?.takeIf { it > 0.0 }?.let { ((cur - it) / it) * 100.0 },
            percentile1Y = computePercentile1Y(pts.map { it.value }, cur),
            statusZh = zone.labelZh,
            statusEn = zone.labelEn,
            tone = tone,
            sourceLabelZh = "Alternative.me 加密恐慌与贪婪指数",
            sourceLabelEn = "Alternative.me Crypto Fear & Greed",
            points = pts,
            dataQuality = DataQuality.CONFIRMED,
            fetchedAtUtc = nowIso,
        )
    }

    private fun fetchYahooDailySeries(yahooSymbol: String, range: String): List<SentimentCurvePoint> {
        val enc = YahooQuoteNormalizer.encodeYahooPathSymbol(yahooSymbol)
        val url = "$yahooBaseUrl/v8/finance/chart/$enc?range=$range&interval=1d"
        val raw = fetchText(url, NetworkPolicyId.MARKET_QUOTE_POLICY, quoteClient)
        return parseYahooDailyCurvePoints(raw)
    }

    internal fun parseYahooDailyCurvePoints(rawJson: String): List<SentimentCurvePoint> {
        val result = json.parseToJsonElement(rawJson).jsonObject["chart"]?.jsonObject
            ?.get("result")?.jsonArray?.firstOrNull()?.jsonObject ?: return emptyList()
        val timestamps = result["timestamp"]?.jsonArray.orEmpty().mapNotNull { it.jsonPrimitive.longOrNull }
        val closes = result["indicators"]?.jsonObject?.get("quote")?.jsonArray?.firstOrNull()?.jsonObject
            ?.get("close")?.jsonArray ?: return emptyList()
        val out = mutableListOf<SentimentCurvePoint>()
        val count = minOf(timestamps.size, closes.size)
        for (i in 0 until count) {
            val c = closes[i].jsonPrimitive.doubleOrNull?.takeIf { it.isFinite() && it > 0.0 } ?: continue
            val d = Instant.ofEpochSecond(timestamps[i]).atZone(nyZone).toLocalDate().toString()
            out += SentimentCurvePoint(dateIso = d, value = c)
        }
        return out.distinctBy { it.dateIso }.sortedBy { it.dateIso }
    }

    private fun computePercentile1Y(values: List<Double>, current: Double): Int? {
        if (values.isEmpty()) return null
        val belowOrEqual = values.count { it <= current }
        return ((belowOrEqual.toDouble() / values.size.toDouble()) * 100.0).roundToInt().coerceIn(0, 100)
    }

    private fun unavailableSentiment(
        id: UsSentimentDimensionId,
        err: Throwable,
        fetchedAtUtc: String,
    ): UsSentimentDimensionSnapshot = unavailableSentiment(
        id = id,
        zh = YahooQuoteNormalizer.friendlyMarketError(err, isZh = true),
        en = YahooQuoteNormalizer.friendlyMarketError(err, isZh = false),
        fetchedAtUtc = fetchedAtUtc,
    )

    private fun unavailableSentiment(
        id: UsSentimentDimensionId,
        zh: String,
        en: String,
        fetchedAtUtc: String,
    ): UsSentimentDimensionSnapshot = UsSentimentDimensionSnapshot(
        id = id,
        currentValue = null,
        statusZh = "暂不可用",
        statusEn = "Unavailable",
        tone = "neutral",
        sourceLabelZh = id.labelZh,
        sourceLabelEn = id.labelEn,
        points = emptyList(),
        dataQuality = DataQuality.UNAVAILABLE,
        errorZh = zh,
        errorEn = en,
        fetchedAtUtc = fetchedAtUtc,
    )

    /**
     * Pro P3 & P13 (Round 6 Batch 6):
     * Fetches multi-quarter Top-10 & Semi-Annual/Annual Full Holdings disclosures from EastMoney F10
     * strictly under `MARKET_INTEL_POLICY`.
     * - Determines `fullHoldings` STRICTLY by report period type (Semi-Annual `中期`/`H1` or Annual `年度`/`FY`),
     *   NEVER by `positions.size > 10`!
     * - Extracts actual disclosure date from page markup when present instead of fabricating `LocalDate.now()`!
     */
    suspend fun fetchFundMultiQuarterAndFullHoldings(
        fundCode: String,
        allowOnline: Boolean = true,
    ): FundMultiQuarterEvolution = withContext(Dispatchers.IO) {
        val code = fundCode.trim().removeSuffix(".OF")
        val nowIso = Instant.now().toString()
        if (!allowOnline || code.length != 6) {
            return@withContext FundMultiQuarterEvolution(code, emptyList(), null, null, emptyList(), DataQuality.UNAVAILABLE, nowIso)
        }
        val url = "$eastmoneyF10BaseUrl/FundArchivesDatas.aspx?type=jjcc&code=$code&topline=200&year=&month="
        val html = runCatching { fetchText(url, NetworkPolicyId.MARKET_INTEL_POLICY, intelClient) }.getOrNull()
            ?: return@withContext FundMultiQuarterEvolution(code, emptyList(), null, null, emptyList(), DataQuality.UNAVAILABLE, nowIso)
        parseEastMoneyMultiQuarterHtml(code, html, nowIso)
    }

    fun parseEastMoneyMultiQuarterHtml(
        fundCode: String,
        rawHtml: String,
        fetchedAtUtc: String = Instant.now().toString(),
    ): FundMultiQuarterEvolution {
        val boxRegex = Regex("<div class='box'>(.*?)</table>", setOf(RegexOption.DOT_MATCHES_ALL, RegexOption.IGNORE_CASE))
        val periodRegex = Regex("(\\d{4})年(\\d)季度|(\\d{4})年(中期|年度|半年)")
        val dateRegex = Regex("截止至[:：]?\\s*<font[^>]*>(\\d{4}-\\d{2}-\\d{2})</font>|(\\d{4}-\\d{2}-\\d{2})")
        val rowRegex = Regex("<tr[^>]*>(.*?)</tr>", setOf(RegexOption.DOT_MATCHES_ALL, RegexOption.IGNORE_CASE))
        val cellRegex = Regex("<td[^>]*>(.*?)</td>", setOf(RegexOption.DOT_MATCHES_ALL, RegexOption.IGNORE_CASE))
        val tagStripRegex = Regex("<[^>]+>")

        val quarters = mutableListOf<FundTopHoldingsDisclosure>()
        var fullPeriod: String? = null
        var fullDisclosureDate: String? = null
        var fullPositions: List<DisclosedStockPosition> = emptyList()

        for (boxMatch in boxRegex.findAll(rawHtml).take(6)) {
            val block = boxMatch.groupValues[1]
            val pMatch = periodRegex.find(block)
            val isSemiAnnualOrAnnual = pMatch != null && pMatch.groupValues[4].isNotBlank()
            val periodLabel = when {
                pMatch == null -> "Report"
                pMatch.groupValues[1].isNotBlank() -> "${pMatch.groupValues[1]}Q${pMatch.groupValues[2]}"
                else -> "${pMatch.groupValues[3]}${if (pMatch.groupValues[4] == "年度") "FY" else "H1"}"
            }
            val dMatch = dateRegex.find(block)
            val realDisclosedDate = dMatch?.groupValues?.getOrNull(1)?.takeIf { it.isNotBlank() }
                ?: dMatch?.groupValues?.getOrNull(2)?.takeIf { it.isNotBlank() }
                ?: ""

            val positions = mutableListOf<DisclosedStockPosition>()
            for (tr in rowRegex.findAll(block)) {
                val tds = cellRegex.findAll(tr.groupValues[1])
                    .map { it.groupValues[1].replace(tagStripRegex, "").trim() }
                    .toList()
                if (tds.size < 7) continue
                val sym = tds[1].trim().uppercase()
                val name = tds[2].trim()
                val pctStr = tds.firstOrNull { it.endsWith("%") }?.removeSuffix("%") ?: continue
                val pct = pctStr.toDoubleOrNull() ?: continue
                if (sym.isBlank() || pct <= 0.0) continue
                val inferredMarket = when {
                    sym.all { it.isDigit() } && sym.length == 6 -> "CN_A"
                    sym.all { it.isDigit() } && sym.length == 5 -> "HK"
                    else -> "US"
                }
                positions += DisclosedStockPosition(
                    symbol = sym,
                    name = name.ifBlank { sym },
                    market = inferredMarket,
                    weightBps = (pct * 100.0).roundToInt(),
                    nameEn = if (inferredMarket == "US") sym else name,
                )
            }
            if (positions.isEmpty()) continue
            // Round 6 Batch 6: Judge full holdings STRICTLY by Semi-Annual/Annual report period — NOT `positions.size > 10`!
            if (isSemiAnnualOrAnnual && fullPositions.isEmpty()) {
                fullPeriod = periodLabel
                fullDisclosureDate = realDisclosedDate.ifBlank { null }
                fullPositions = positions
            }
            quarters += FundTopHoldingsDisclosure(
                fundCode = fundCode,
                fundName = "Fund $fundCode",
                reportPeriod = periodLabel,
                disclosureDate = realDisclosedDate,
                coverageBps = positions.take(10).sumOf { it.weightBps }.coerceAtMost(10_000),
                positions = positions.take(10),
                isLive = true,
            )
        }
        return FundMultiQuarterEvolution(
            fundCode = fundCode,
            quarters = quarters,
            fullHoldingsPeriod = fullPeriod,
            fullHoldingsDisclosureDate = fullDisclosureDate,
            fullHoldingsPositions = fullPositions,
            dataQuality = if (quarters.isNotEmpty()) DataQuality.CONFIRMED else DataQuality.UNAVAILABLE,
            fetchedAtUtc = fetchedAtUtc,
        )
    }

    private fun fetchCnnText(url: String): String {
        NetworkPolicies.assertOutboundUrl(
            policy = NetworkPolicyId.MARKET_INTEL_POLICY,
            rawUrl = url,
            options = PolicyValidationOptions(allowLoopbackForTest = allowLoopbackForTest),
        )
        val req = Request.Builder()
            .url(url)
            .header("User-Agent", CHROME_USER_AGENT)
            .header("Referer", "https://www.cnn.com/markets/fear-and-greed")
            .header("Accept", "application/json, text/plain, */*")
            .build()
        intelClient.newCall(req).execute().use { resp ->
            if (!resp.isSuccessful) throw IllegalStateException("HTTP ${resp.code}")
            return resp.body?.string().orEmpty()
        }
    }

    private fun fetchText(url: String, policy: NetworkPolicyId, client: OkHttpClient): String {
        NetworkPolicies.assertOutboundUrl(
            policy = policy,
            rawUrl = url,
            options = PolicyValidationOptions(allowLoopbackForTest = allowLoopbackForTest),
        )
        val req = Request.Builder()
            .url(url)
            .header("User-Agent", CHROME_USER_AGENT)
            .header("Accept", "application/json, text/html, */*")
            .build()
        client.newCall(req).execute().use { resp ->
            if (!resp.isSuccessful) throw IllegalStateException("HTTP ${resp.code}")
            return resp.body?.string().orEmpty()
        }
    }

    companion object {
        private const val CHROME_USER_AGENT =
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"

        /** 1985-01-01T00:00:00Z — avoids Yahoo `range=max` quarterly 3-month bar downgrade on `^NDX`. */
        const val MONTHLY_MATRIX_START_EPOCH_SEC = 473_385_600L

        val CORE_7_DRAWDOWN_CODES: List<String> = listOf("NDX", "SPX", "DJI", "CSI300", "HSI", "HSTECH", "N225")

        val DEFAULT_INDEX_DIRECTORY: List<CategorizedIndexItem> = listOf(
            // US Broad
            CategorizedIndexItem("NDX", "^NDX", "纳斯达克 100", "Nasdaq-100", IndexDirectoryCategory.US_BROAD, null, null, null, null, market = "US"),
            CategorizedIndexItem("SPX", "^GSPC", "标普 500", "S&P 500", IndexDirectoryCategory.US_BROAD, null, null, null, null, market = "US"),
            CategorizedIndexItem("DJI", "^DJI", "道琼斯工业", "Dow Jones", IndexDirectoryCategory.US_BROAD, null, null, null, null, market = "US"),
            CategorizedIndexItem("RUT", "^RUT", "罗素 2000", "Russell 2000", IndexDirectoryCategory.US_BROAD, null, null, null, null, market = "US"),
            // US Sectors
            CategorizedIndexItem("SOX", "^SOX", "费城半导体", "PHLX Semiconductor", IndexDirectoryCategory.US_SECTORS, null, null, null, null, market = "US"),
            CategorizedIndexItem("XLK", "XLK", "科技精选 ETF", "Technology Select ETF", IndexDirectoryCategory.US_SECTORS, null, null, null, null, market = "US"),
            CategorizedIndexItem("SMH", "SMH", "半导体 ETF", "Semiconductor ETF", IndexDirectoryCategory.US_SECTORS, null, null, null, null, market = "US"),
            CategorizedIndexItem("VGT", "VGT", "信息技术 ETF", "Vanguard IT ETF", IndexDirectoryCategory.US_SECTORS, null, null, null, null, market = "US"),
            CategorizedIndexItem("XLF", "XLF", "金融精选 ETF", "Financial Select ETF", IndexDirectoryCategory.US_SECTORS, null, null, null, null, market = "US"),
            CategorizedIndexItem("XLV", "XLV", "医疗保健 ETF", "Health Care ETF", IndexDirectoryCategory.US_SECTORS, null, null, null, null, market = "US"),
            CategorizedIndexItem("XLE", "XLE", "能源精选 ETF", "Energy Select ETF", IndexDirectoryCategory.US_SECTORS, null, null, null, null, market = "US"),
            // Index Futures Reference (strictly reference-only!)
            CategorizedIndexItem("NQ=F", "NQ=F", "纳指期货 (参考)", "Nasdaq-100 Futures (Ref)", IndexDirectoryCategory.INDEX_FUTURES, null, null, null, null, isReferenceFuturesOnly = true, market = "US"),
            CategorizedIndexItem("ES=F", "ES=F", "标普期货 (参考)", "S&P 500 Futures (Ref)", IndexDirectoryCategory.INDEX_FUTURES, null, null, null, null, isReferenceFuturesOnly = true, market = "US"),
            CategorizedIndexItem("YM=F", "YM=F", "道指期货 (参考)", "Dow Futures (Ref)", IndexDirectoryCategory.INDEX_FUTURES, null, null, null, null, isReferenceFuturesOnly = true, market = "US"),
            // Global
            CategorizedIndexItem("CSI300", "000300.SS", "沪深 300", "CSI 300", IndexDirectoryCategory.GLOBAL, null, null, null, null, market = "CN"),
            CategorizedIndexItem("HSI", "^HSI", "恒生指数", "Hang Seng Index", IndexDirectoryCategory.GLOBAL, null, null, null, null, market = "HK"),
            CategorizedIndexItem("HSTECH", "HSTECH.HK", "恒生科技", "Hang Seng Tech", IndexDirectoryCategory.GLOBAL, null, null, null, null, market = "HK"),
            CategorizedIndexItem("N225", "^N225", "日经 225", "Nikkei 225", IndexDirectoryCategory.GLOBAL, null, null, null, null, market = "JP"),
            CategorizedIndexItem("DAX", "^GDAXI", "德国 DAX", "DAX 40", IndexDirectoryCategory.GLOBAL, null, null, null, null, market = "EU"),
            CategorizedIndexItem("FTSE", "^FTSE", "英国富时 100", "FTSE 100", IndexDirectoryCategory.GLOBAL, null, null, null, null, market = "UK"),
        )

        val TOP_30_US_HEATMAP_SYMBOLS: List<String> = listOf(
            "NVDA", "AAPL", "MSFT", "AMZN", "GOOGL", "META", "TSLA", "AVGO", "BRK.B", "LLY",
            "JPM", "V", "WMT", "UNH", "XOM", "MA", "ORCL", "COST", "NFLX", "AMD",
            "TSM", "PLTR", "CRM", "ADBE", "QQQ", "SPY", "VOO", "SMH", "SOXX", "GLD",
        )

        private val INDEX_TENCENT_CODE_BY_KEY: Map<String, String> = mapOf(
            "CSI300" to "sh000300",
            "HSTECH" to "hkHSTECH",
            "HSI" to "hkHSI",
            "NDX" to "usNDX",
            "SPX" to "usINX",
            "DJI" to "usDJI",
        )

        private val INDEX_EASTMONEY_SECID_BY_KEY: Map<String, String> = mapOf(
            "CSI300" to "1.000300",
            "HSTECH" to "124.HSTECH",
            "HSI" to "100.HSI",
            "NDX" to "100.NDX",
            "SPX" to "100.SPX",
            "DJI" to "100.DJIA",
            "RUT" to "100.RUT",
            "SOX" to "100.SOX",
            "N225" to "100.N225",
            "DAX" to "100.GDAXI",
            "FTSE" to "100.FTSE",
        )
    }
}
