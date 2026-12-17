package io.github.suirinx.gildstep.market

import io.github.suirinx.gildstep.domain.analytics.DataQuality
import io.github.suirinx.gildstep.domain.analytics.DisclosedStockPosition
import io.github.suirinx.gildstep.domain.analytics.FearGreedSnapshot
import io.github.suirinx.gildstep.domain.analytics.FearGreedSubFactor
import io.github.suirinx.gildstep.domain.analytics.FearGreedZone
import io.github.suirinx.gildstep.sync.NetworkPolicies
import io.github.suirinx.gildstep.sync.NetworkPolicyId
import io.github.suirinx.gildstep.sync.PolicyValidationOptions
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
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
    private val allowLoopbackForTest: Boolean = false,
) {
    private val json = Json { ignoreUnknownKeys = true; isLenient = true }
    private val nyZone = ZoneId.of("America/New_York")

    suspend fun fetchExtendedUsQuotes(
        symbols: List<String>,
        allowOnline: Boolean = true,
    ): Map<String, UsExtendedQuoteSnapshot> = withContext(Dispatchers.IO) {
        val clean = symbols.map { it.trim().uppercase() }.filter { it.isNotBlank() }.distinct().take(28)
        if (!allowOnline || clean.isEmpty()) return@withContext emptyMap()
        val sem = Semaphore(4)
        val out = linkedMapOf<String, UsExtendedQuoteSnapshot>()
        coroutineScope {
            clean.map { sym ->
                async {
                    sem.withPermit {
                        val enc = YahooQuoteNormalizer.encodeYahooPathSymbol(sym)
                        val url = "$yahooBaseUrl/v8/finance/chart/$enc?range=5d&interval=1d&includePrePost=true"
                        val raw = runCatching { fetchText(url, NetworkPolicyId.MARKET_QUOTE_POLICY, quoteClient) }.getOrNull()
                        val parsed = raw?.let { runCatching { parseYahooExtendedChartMeta(sym, it) }.getOrNull() }
                        if (parsed != null) {
                            synchronized(out) { out[sym] = parsed }
                        }
                    }
                }
            }.awaitAll()
        }
        out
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
        return coroutineScope {
            targets.map { base ->
                async {
                    sem.withPermit {
                        val enc = YahooQuoteNormalizer.encodeYahooPathSymbol(base.yahooSymbol)
                        val url = "$yahooBaseUrl/v8/finance/chart/$enc?range=1y&interval=1d"
                        val raw = runCatching { fetchText(url, NetworkPolicyId.MARKET_QUOTE_POLICY, quoteClient) }.getOrNull()
                        if (raw == null) {
                            base.copy(sessionState = ExtendedSessionState.UNKNOWN, fetchedAtUtc = nowUtc.toString())
                        } else {
                            parseCategorizedIndexFromChart(base, raw, nowUtc)
                                ?: base.copy(sessionState = ExtendedSessionState.UNKNOWN, fetchedAtUtc = nowUtc.toString())
                        }
                    }
                }
            }.awaitAll()
        }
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
            CategorizedIndexItem("FTSE", "^FTSE", "英国富时 100", "FTSE 100", IndexDirectoryCategory.GLOBAL, null, null, null, null, market = "EU"),
        )
    }
}
