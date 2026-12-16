package io.github.suirinx.gildstep.market

import io.github.suirinx.gildstep.domain.analytics.DataQuality
import io.github.suirinx.gildstep.domain.analytics.DisclosedStockPosition
import io.github.suirinx.gildstep.sync.NetworkPolicies
import io.github.suirinx.gildstep.sync.NetworkPolicyId
import io.github.suirinx.gildstep.sync.PolicyValidationOptions
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.util.concurrent.TimeUnit
import kotlin.math.roundToInt
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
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
    PRE("盘前", "Pre-Market"),
    REGULAR("盘中", "Regular"),
    POST("盘后", "After-Hours"),
    OVERNIGHT("夜盘", "Overnight"),
    CLOSED("休市", "Closed"),
}

data class UsExtendedQuoteSnapshot(
    val symbol: String,
    val regularPrice: Double?,
    val regularChangeBps: Int?,
    val preMarketPrice: Double?,
    val preMarketChangeBps: Int?,
    val postMarketPrice: Double?,
    val postMarketChangeBps: Int?,
    val sessionState: ExtendedSessionState,
    val degradedFromOvernight: Boolean,
    val marketCapUsd: Double?,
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
)

enum class MatrixMethodology(val labelZh: String, val labelEn: String) {
    TOTAL_RETURN("全收益指数 (含股息)", "Total Return"),
    PRICE_RETURN("价格指数 (不含股息)", "Price Return"),
}

data class MonthlyMatrixStatsColumn(
    val month: Int, // 1..12
    val sampleCount: Int,
    val upRatePct: Int,
    val medianBps: Int,
    val meanBps: Int,
    val bestBps: Int,
    val worstBps: Int,
)

data class XndxMonthlyMatrixSnapshot(
    val symbol: String, // "^XNDX" | "^NDX" | "^GSPC"
    val titleZh: String,
    val titleEn: String,
    val methodology: MatrixMethodology,
    val rows: List<YearMonthlyReturnRow>, // descending year, null month entries preserved as blank gaps!
    val monthStats: List<MonthlyMatrixStatsColumn>,
    val dataQuality: DataQuality,
    val errorZh: String? = null,
    val errorEn: String? = null,
)

data class YearMonthlyReturnRow(
    val year: Int,
    val isYtd: Boolean,
    val annualReturnBps: Int?,
    val monthsBps: List<Int?>, // length 12, index 0 = Jan .. 11 = Dec; null = missing blank gap!
)

data class FearGreedHistoryPoint(
    val dateIso: String,
    val score: Int, // 0..100
    val rating: String,
)

data class FearGreedTrendResult(
    val points: List<FearGreedHistoryPoint>,
    val dataQuality: DataQuality,
    val errorZh: String? = null,
    val errorEn: String? = null,
)

data class FundMultiQuarterEvolution(
    val fundCode: String,
    val quarters: List<FundTopHoldingsDisclosure>, // latest first
    val fullHoldingsPeriod: String?,
    val fullHoldingsPositions: List<DisclosedStockPosition>,
    val dataQuality: DataQuality,
)

/**
 * Round 5 Batch 4–5 Live Public Market Feed Service:
 * - Pro P1 US Overnight / Extended-Hours Quotes (`MARKET_QUOTE_POLICY`)
 * - 20-Item Categorized Market Indices Directory w/ 52W peak drawdown (`MARKET_QUOTE_POLICY`)
 * - `^XNDX` Total-Return vs `^NDX`/`^GSPC` Monthly Matrix with explicit methodology & blank gaps (`MARKET_QUOTE_POLICY`)
 * - CNN Fear & Greed 1-Year Continuous Historical Series (`MARKET_INTEL_POLICY`, zero `+/-` fabrication!)
 * - Pro P3 & P13 Single-Fund Full Holdings (Semi-Annual/Annual) & Multi-Quarter History (`MARKET_INTEL_POLICY`)
 */
class Round5MarketFeedService(
    private val quoteClient: OkHttpClient = NetworkPolicies.buildClient(NetworkPolicyId.MARKET_QUOTE_POLICY, 8_000L, 10_000L),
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
        val clean = symbols.map { it.trim().uppercase() }.filter { it.isNotBlank() }.distinct().take(25)
        if (!allowOnline || clean.isEmpty()) return@withContext emptyMap()
        val out = linkedMapOf<String, UsExtendedQuoteSnapshot>()
        for (sym in clean) {
            val url = "$yahooBaseUrl/v8/finance/chart/$sym?range=5d&interval=1d&includePrePost=true"
            val raw = runCatching { fetchText(url, NetworkPolicyId.MARKET_QUOTE_POLICY, quoteClient) }.getOrNull() ?: continue
            val parsed = runCatching { parseYahooExtendedChartMeta(sym, raw) }.getOrNull() ?: continue
            out[sym] = parsed
        }
        out
    }

    fun parseYahooExtendedChartMeta(symbol: String, rawJson: String): UsExtendedQuoteSnapshot? {
        val meta = json.parseToJsonElement(rawJson).jsonObject["chart"]?.jsonObject
            ?.get("result")?.jsonArray?.firstOrNull()?.jsonObject?.get("meta")?.jsonObject ?: return null
        val regPrice = meta["regularMarketPrice"]?.jsonPrimitive?.doubleOrNull
        val prevClose = meta["chartPreviousClose"]?.jsonPrimitive?.doubleOrNull
            ?: meta["previousClose"]?.jsonPrimitive?.doubleOrNull
        val prePrice = meta["preMarketPrice"]?.jsonPrimitive?.doubleOrNull
        val postPrice = meta["postMarketPrice"]?.jsonPrimitive?.doubleOrNull
        val regBps = computeChangeBps(regPrice, prevClose)
        val preBps = computeChangeBps(prePrice, regPrice ?: prevClose)
        val postBps = computeChangeBps(postPrice, regPrice ?: prevClose)
        val marketCap = meta["marketCap"]?.jsonPrimitive?.doubleOrNull

        val nowEtHour = Instant.now().atZone(nyZone).hour
        val session = when {
            prePrice != null && prePrice > 0.0 && nowEtHour in 4..9 -> ExtendedSessionState.PRE
            postPrice != null && postPrice > 0.0 && nowEtHour in 16..20 -> ExtendedSessionState.POST
            nowEtHour in 9..16 -> ExtendedSessionState.REGULAR
            nowEtHour >= 20 || nowEtHour < 4 -> ExtendedSessionState.CLOSED
            else -> ExtendedSessionState.CLOSED
        }
        return UsExtendedQuoteSnapshot(
            symbol = symbol.uppercase(),
            regularPrice = regPrice,
            regularChangeBps = regBps,
            preMarketPrice = prePrice,
            preMarketChangeBps = preBps,
            postMarketPrice = postPrice,
            postMarketChangeBps = postBps,
            sessionState = session,
            degradedFromOvernight = (nowEtHour >= 20 || nowEtHour < 4),
            marketCapUsd = marketCap,
            dataQuality = if (regPrice != null && regPrice > 0.0) DataQuality.CONFIRMED else DataQuality.UNAVAILABLE,
        )
    }

    suspend fun fetchCategorizedIndicesDirectory(
        allowOnline: Boolean = true,
    ): List<CategorizedIndexItem> = withContext(Dispatchers.IO) {
        if (!allowOnline) return@withContext DEFAULT_INDEX_DIRECTORY
        DEFAULT_INDEX_DIRECTORY.map { base ->
            val url = "$yahooBaseUrl/v8/finance/chart/${base.yahooSymbol}?range=1y&interval=1d"
            val raw = runCatching { fetchText(url, NetworkPolicyId.MARKET_QUOTE_POLICY, quoteClient) }.getOrNull()
            if (raw == null) {
                base
            } else {
                parseCategorizedIndexFromChart(base, raw) ?: base
            }
        }
    }

    private fun parseCategorizedIndexFromChart(base: CategorizedIndexItem, rawJson: String): CategorizedIndexItem? {
        val result = json.parseToJsonElement(rawJson).jsonObject["chart"]?.jsonObject
            ?.get("result")?.jsonArray?.firstOrNull()?.jsonObject ?: return null
        val meta = result["meta"]?.jsonObject ?: return null
        val last = meta["regularMarketPrice"]?.jsonPrimitive?.doubleOrNull ?: return null
        val prev = meta["chartPreviousClose"]?.jsonPrimitive?.doubleOrNull
            ?: meta["previousClose"]?.jsonPrimitive?.doubleOrNull
        val high52w = meta["fiftyTwoWeekHigh"]?.jsonPrimitive?.doubleOrNull
            ?: result["indicators"]?.jsonObject?.get("quote")?.jsonArray?.firstOrNull()?.jsonObject
                ?.get("high")?.jsonArray?.mapNotNull { it.jsonPrimitive.doubleOrNull }?.maxOrNull()
        val ddBps = if (high52w != null && high52w > 0.0 && last <= high52w) {
            (((last - high52w) / high52w) * 10_000.0).roundToInt()
        } else if (high52w != null && last > high52w) {
            0
        } else null
        return base.copy(
            lastPrice = last,
            changeBps = computeChangeBps(last, prev),
            high52w = high52w,
            drawdown52wBps = ddBps,
            dataQuality = DataQuality.CONFIRMED,
        )
    }

    /**
     * Fetches real monthly return matrix for `^XNDX` (Total Return), `^NDX` (Price Return), or `^GSPC` (Price Return).
     * Strictly NEVER substitutes `^NDX` when `^XNDX` is requested and unavailable!
     */
    suspend fun fetchMonthlyMatrix(
        symbol: String = "^XNDX",
        allowOnline: Boolean = true,
    ): XndxMonthlyMatrixSnapshot = withContext(Dispatchers.IO) {
        val norm = symbol.trim().uppercase()
        val (titleZh, titleEn, methodology) = when (norm) {
            "^XNDX", "XNDX" -> Triple("纳指 100 全收益 (XNDX)", "Nasdaq-100 Total Return (XNDX)", MatrixMethodology.TOTAL_RETURN)
            "^GSPC", "SPX" -> Triple("标普 500 价格指数 (SPX)", "S&P 500 Price Return (SPX)", MatrixMethodology.PRICE_RETURN)
            else -> Triple("纳指 100 价格指数 (NDX)", "Nasdaq-100 Price Return (NDX)", MatrixMethodology.PRICE_RETURN)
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
                errorZh = "离线模式暂无法拉取月度历史矩阵，请联网后重试。",
                errorEn = "Offline mode; connect to load monthly returns matrix.",
            )
        }
        val url = "$yahooBaseUrl/v8/finance/chart/$querySymbol?range=max&interval=1mo"
        val raw = runCatching { fetchText(url, NetworkPolicyId.MARKET_QUOTE_POLICY, quoteClient) }.getOrElse { err ->
            return@withContext XndxMonthlyMatrixSnapshot(
                symbol = querySymbol,
                titleZh = titleZh,
                titleEn = titleEn,
                methodology = methodology,
                rows = emptyList(),
                monthStats = emptyList(),
                dataQuality = DataQuality.UNAVAILABLE,
                errorZh = "未能获取 $querySymbol 真实月度行情（未以其他指数替代）：${err.message?.take(36) ?: "网络异常"}",
                errorEn = "Unable to load $querySymbol monthly data (not substituted): ${err.message?.take(36) ?: "error"}",
            )
        }
        buildMonthlyMatrixFromYahooJson(querySymbol, titleZh, titleEn, methodology, raw)
    }

    fun buildMonthlyMatrixFromYahooJson(
        symbol: String,
        titleZh: String,
        titleEn: String,
        methodology: MatrixMethodology,
        rawJson: String,
    ): XndxMonthlyMatrixSnapshot {
        val result = runCatching {
            json.parseToJsonElement(rawJson).jsonObject["chart"]?.jsonObject
                ?.get("result")?.jsonArray?.firstOrNull()?.jsonObject
        }.getOrNull() ?: return XndxMonthlyMatrixSnapshot(
            symbol, titleZh, titleEn, methodology, emptyList(), emptyList(),
            DataQuality.UNAVAILABLE, "数据源未返回有效月度数据。", "No monthly bars returned.",
        )

        val timestamps = result["timestamp"]?.jsonArray.orEmpty().mapNotNull { it.jsonPrimitive.longOrNull }
        val closes = result["indicators"]?.jsonObject?.get("adjclose")?.jsonArray?.firstOrNull()?.jsonObject
            ?.get("adjclose")?.jsonArray
            ?: result["indicators"]?.jsonObject?.get("quote")?.jsonArray?.firstOrNull()?.jsonObject?.get("close")?.jsonArray
            ?: return XndxMonthlyMatrixSnapshot(
                symbol, titleZh, titleEn, methodology, emptyList(), emptyList(),
                DataQuality.UNAVAILABLE, "缺少月度收盘序列。", "Missing monthly closes.",
            )

        // Pair (year, month) -> closing price, keeping last valid bar per (year, month)
        val byYm = linkedMapOf<Pair<Int, Int>, Double>()
        for (i in timestamps.indices) {
            val c = closes.getOrNull(i)?.jsonPrimitive?.doubleOrNull ?: continue
            if (c <= 0.0 || c.isNaN()) continue
            val d = Instant.ofEpochSecond(timestamps[i]).atZone(nyZone).toLocalDate()
            byYm[d.year to d.monthValue] = c
        }
        if (byYm.size < 2) {
            return XndxMonthlyMatrixSnapshot(
                symbol, titleZh, titleEn, methodology, emptyList(), emptyList(),
                DataQuality.UNAVAILABLE, "历史月度样本不足。", "Insufficient monthly history.",
            )
        }

        val sortedYms = byYm.keys.sortedWith(compareBy<Pair<Int, Int>> { it.first }.thenBy { it.second })
        val monthlyRet = mutableMapOf<Pair<Int, Int>, Int>()
        for (i in 1 until sortedYms.size) {
            val prevKey = sortedYms[i - 1]
            val curKey = sortedYms[i]
            // Only compute monthly return when previous month is the immediately preceding month (gap-safe!)
            val expectedPrevYear = if (curKey.second == 1) curKey.first - 1 else curKey.first
            val expectedPrevMonth = if (curKey.second == 1) 12 else curKey.second - 1
            if (prevKey.first == expectedPrevYear && prevKey.second == expectedPrevMonth) {
                val pVal = byYm[prevKey] ?: continue
                val cVal = byYm[curKey] ?: continue
                monthlyRet[curKey] = (((cVal - pVal) / pVal) * 10_000.0).roundToInt()
            }
        }

        val years = monthlyRet.keys.map { it.first }.distinct().sortedDescending()
        val currentYear = LocalDate.now().year
        val rows = years.map { yr ->
            val monthsList = (1..12).map { m -> monthlyRet[yr to m] } // Missing months stay NULL (blank gap!)
            val present = monthsList.filterNotNull()
            val annualBps = if (present.isNotEmpty()) {
                var prod = 1.0
                for (bps in present) prod *= (1.0 + bps / 10_000.0)
                ((prod - 1.0) * 10_000.0).roundToInt()
            } else null
            YearMonthlyReturnRow(
                year = yr,
                isYtd = yr == currentYear,
                annualReturnBps = annualBps,
                monthsBps = monthsList,
            )
        }

        val stats = (1..12).map { m ->
            val vals = rows.mapNotNull { it.monthsBps[m - 1] }.sorted()
            if (vals.isEmpty()) {
                MonthlyMatrixStatsColumn(m, 0, 0, 0, 0, 0, 0)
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

        return XndxMonthlyMatrixSnapshot(
            symbol = symbol,
            titleZh = titleZh,
            titleEn = titleEn,
            methodology = methodology,
            rows = rows,
            monthStats = stats,
            dataQuality = DataQuality.CONFIRMED,
        )
    }

    /**
     * Fetches real 1-Year CNN Fear & Greed continuous historical trend (`fear_and_greed_historical.data`).
     * Strictly ZERO synthetic `+/-` offset fabrication!
     */
    suspend fun fetchCnnFearGreed1YTrend(allowOnline: Boolean = true): FearGreedTrendResult = withContext(Dispatchers.IO) {
        if (!allowOnline) {
            return@withContext FearGreedTrendResult(
                emptyList(),
                DataQuality.UNAVAILABLE,
                "离线模式未连接 CNN 历史情绪接口。",
                "Offline mode; CNN 1Y Fear & Greed trend unavailable.",
            )
        }
        val startDate = LocalDate.now().minusYears(1).toString()
        val url = "$cnnBaseUrl/index/fearandgreed/graphdata/$startDate"
        val raw = runCatching { fetchText(url, NetworkPolicyId.MARKET_INTEL_POLICY, intelClient) }.getOrElse { err ->
            return@withContext FearGreedTrendResult(
                emptyList(),
                DataQuality.UNAVAILABLE,
                "CNN 1年期情绪趋势暂不可用（${err.message?.take(36) ?: "网络异常"}）。",
                "CNN 1Y Fear & Greed trend unavailable (${err.message?.take(36) ?: "error"}).",
            )
        }
        val pts = runCatching { parseCnnFearGreedHistoryJson(raw) }.getOrDefault(emptyList())
        if (pts.isEmpty()) {
            FearGreedTrendResult(emptyList(), DataQuality.UNAVAILABLE, "未返回有效历史情绪曲线。", "No historical trend points returned.")
        } else {
            FearGreedTrendResult(pts, DataQuality.CONFIRMED)
        }
    }

    fun parseCnnFearGreedHistoryJson(rawJson: String): List<FearGreedHistoryPoint> {
        val root = json.parseToJsonElement(rawJson).jsonObject
        val data = root["fear_and_greed_historical"]?.jsonObject?.get("data")?.jsonArray ?: return emptyList()
        return data.mapNotNull { el ->
            val o = el as? JsonObject ?: return@mapNotNull null
            val xMs = o["x"]?.jsonPrimitive?.doubleOrNull?.toLong() ?: return@mapNotNull null
            val y = o["y"]?.jsonPrimitive?.doubleOrNull?.roundToInt()?.coerceIn(0, 100) ?: return@mapNotNull null
            val rating = o["rating"]?.jsonPrimitive?.contentOrNull.orEmpty()
            val dateIso = Instant.ofEpochMilli(xMs).atZone(nyZone).toLocalDate().toString()
            FearGreedHistoryPoint(dateIso = dateIso, score = y, rating = rating)
        }.distinctBy { it.dateIso }.sortedBy { it.dateIso }
    }

    /**
     * Pro P3 & P13: Fetches multi-quarter Top-10 & Semi-Annual/Annual Full Holdings disclosures from EastMoney F10
     * strictly under `MARKET_INTEL_POLICY`.
     */
    suspend fun fetchFundMultiQuarterAndFullHoldings(
        fundCode: String,
        allowOnline: Boolean = true,
    ): FundMultiQuarterEvolution = withContext(Dispatchers.IO) {
        val code = fundCode.trim().removeSuffix(".OF")
        if (!allowOnline || code.length != 6) {
            return@withContext FundMultiQuarterEvolution(code, emptyList(), null, emptyList(), DataQuality.UNAVAILABLE)
        }
        val url = "$eastmoneyF10BaseUrl/FundArchivesDatas.aspx?type=jjcc&code=$code&topline=50&year=&month="
        val html = runCatching { fetchText(url, NetworkPolicyId.MARKET_INTEL_POLICY, intelClient) }.getOrNull()
            ?: return@withContext FundMultiQuarterEvolution(code, emptyList(), null, emptyList(), DataQuality.UNAVAILABLE)
        parseEastMoneyMultiQuarterHtml(code, html)
    }

    fun parseEastMoneyMultiQuarterHtml(fundCode: String, rawHtml: String): FundMultiQuarterEvolution {
        // Each <div class='box'> corresponds to one quarterly/semi-annual filing period
        val boxRegex = Regex("<div class='box'>(.*?)</table>", setOf(RegexOption.DOT_MATCHES_ALL, RegexOption.IGNORE_CASE))
        val periodRegex = Regex("(\\d{4})年(\\d)季度|(\\d{4})年(中期|年度)")
        val rowRegex = Regex("<tr[^>]*>(.*?)</tr>", setOf(RegexOption.DOT_MATCHES_ALL, RegexOption.IGNORE_CASE))
        val cellRegex = Regex("<td[^>]*>(.*?)</td>", setOf(RegexOption.DOT_MATCHES_ALL, RegexOption.IGNORE_CASE))
        val tagStripRegex = Regex("<[^>]+>")

        val quarters = mutableListOf<FundTopHoldingsDisclosure>()
        var fullPeriod: String? = null
        var fullPositions: List<DisclosedStockPosition> = emptyList()

        for (boxMatch in boxRegex.findAll(rawHtml).take(4)) {
            val block = boxMatch.groupValues[1]
            val pMatch = periodRegex.find(block)
            val periodLabel = when {
                pMatch == null -> "Report"
                pMatch.groupValues[1].isNotBlank() -> "${pMatch.groupValues[1]}Q${pMatch.groupValues[2]}"
                else -> "${pMatch.groupValues[3]}${if (pMatch.groupValues[4] == "中期") "H1" else "FY"}"
            }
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
            val isSemiOrAnnualReport = periodLabel.endsWith("H1") || periodLabel.endsWith("FY")
            if ((isSemiOrAnnualReport || positions.size > 10) && fullPositions.isEmpty()) {
                fullPeriod = periodLabel
                fullPositions = positions
            }
            quarters += FundTopHoldingsDisclosure(
                fundCode = fundCode,
                fundName = "Fund $fundCode",
                reportPeriod = periodLabel,
                disclosureDate = LocalDate.now().toString(),
                coverageBps = positions.take(10).sumOf { it.weightBps }.coerceAtMost(10_000),
                positions = positions.take(10),
                isLive = true,
            )
        }
        return FundMultiQuarterEvolution(
            fundCode = fundCode,
            quarters = quarters,
            fullHoldingsPeriod = fullPeriod,
            fullHoldingsPositions = fullPositions,
            dataQuality = if (quarters.isNotEmpty()) DataQuality.CONFIRMED else DataQuality.UNAVAILABLE,
        )
    }

    private fun computeChangeBps(cur: Double?, prev: Double?): Int? {
        if (cur == null || prev == null || prev <= 0.0) return null
        return (((cur - prev) / prev) * 10_000.0).roundToInt()
    }

    private fun fetchText(url: String, policy: NetworkPolicyId, client: OkHttpClient): String {
        NetworkPolicies.assertOutboundUrl(
            policy = policy,
            rawUrl = url,
            options = PolicyValidationOptions(allowLoopbackForTest = allowLoopbackForTest),
        )
        val req = Request.Builder()
            .url(url)
            .header("User-Agent", "Mozilla/5.0 Gildstep/1.0")
            .header("Accept", "application/json, text/html, */*")
            .build()
        client.newCall(req).execute().use { resp ->
            if (!resp.isSuccessful) throw IllegalStateException("HTTP ${resp.code}")
            return resp.body?.string().orEmpty()
        }
    }

    companion object {
        val DEFAULT_INDEX_DIRECTORY: List<CategorizedIndexItem> = listOf(
            // US Broad
            CategorizedIndexItem("NDX", "^NDX", "纳斯达克 100", "Nasdaq-100", IndexDirectoryCategory.US_BROAD, null, null, null, null),
            CategorizedIndexItem("SPX", "^GSPC", "标普 500", "S&P 500", IndexDirectoryCategory.US_BROAD, null, null, null, null),
            CategorizedIndexItem("DJI", "^DJI", "道琼斯工业", "Dow Jones", IndexDirectoryCategory.US_BROAD, null, null, null, null),
            CategorizedIndexItem("RUT", "^RUT", "罗素 2000", "Russell 2000", IndexDirectoryCategory.US_BROAD, null, null, null, null),
            // US Sectors
            CategorizedIndexItem("SOX", "^SOX", "费城半导体", "PHLX Semiconductor", IndexDirectoryCategory.US_SECTORS, null, null, null, null),
            CategorizedIndexItem("XLK", "XLK", "科技精选 ETF", "Technology Select ETF", IndexDirectoryCategory.US_SECTORS, null, null, null, null),
            CategorizedIndexItem("SMH", "SMH", "半导体 ETF", "Semiconductor ETF", IndexDirectoryCategory.US_SECTORS, null, null, null, null),
            CategorizedIndexItem("VGT", "VGT", "信息技术 ETF", "Vanguard IT ETF", IndexDirectoryCategory.US_SECTORS, null, null, null, null),
            CategorizedIndexItem("XLF", "XLF", "金融精选 ETF", "Financial Select ETF", IndexDirectoryCategory.US_SECTORS, null, null, null, null),
            CategorizedIndexItem("XLV", "XLV", "医疗保健 ETF", "Health Care ETF", IndexDirectoryCategory.US_SECTORS, null, null, null, null),
            CategorizedIndexItem("XLE", "XLE", "能源精选 ETF", "Energy Select ETF", IndexDirectoryCategory.US_SECTORS, null, null, null, null),
            // Index Futures Reference (strictly reference-only!)
            CategorizedIndexItem("NQ=F", "NQ=F", "纳指期货 (参考)", "Nasdaq-100 Futures (Ref)", IndexDirectoryCategory.INDEX_FUTURES, null, null, null, null, isReferenceFuturesOnly = true),
            CategorizedIndexItem("ES=F", "ES=F", "标普期货 (参考)", "S&P 500 Futures (Ref)", IndexDirectoryCategory.INDEX_FUTURES, null, null, null, null, isReferenceFuturesOnly = true),
            CategorizedIndexItem("YM=F", "YM=F", "道指期货 (参考)", "Dow Futures (Ref)", IndexDirectoryCategory.INDEX_FUTURES, null, null, null, null, isReferenceFuturesOnly = true),
            // Global
            CategorizedIndexItem("CSI300", "000300.SS", "沪深 300", "CSI 300", IndexDirectoryCategory.GLOBAL, null, null, null, null),
            CategorizedIndexItem("HSI", "^HSI", "恒生指数", "Hang Seng Index", IndexDirectoryCategory.GLOBAL, null, null, null, null),
            CategorizedIndexItem("HSTECH", "HSTECH.HK", "恒生科技", "Hang Seng Tech", IndexDirectoryCategory.GLOBAL, null, null, null, null),
            CategorizedIndexItem("N225", "^N225", "日经 225", "Nikkei 225", IndexDirectoryCategory.GLOBAL, null, null, null, null),
            CategorizedIndexItem("DAX", "^GDAXI", "德国 DAX", "DAX 40", IndexDirectoryCategory.GLOBAL, null, null, null, null),
            CategorizedIndexItem("FTSE", "^FTSE", "英国富时 100", "FTSE 100", IndexDirectoryCategory.GLOBAL, null, null, null, null),
        )
    }
}
