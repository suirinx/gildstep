package io.github.suirinx.gildstep.market

import io.github.suirinx.gildstep.domain.analytics.DisclosedStockPosition
import io.github.suirinx.gildstep.domain.analytics.FundLookthroughAndOverlapEngine
import io.github.suirinx.gildstep.domain.analytics.HoldingChangeTag
import io.github.suirinx.gildstep.domain.analytics.MajorIndexSnapshot
import io.github.suirinx.gildstep.domain.analytics.MarketHubAnalytics
import io.github.suirinx.gildstep.domain.money.MoneyMath
import io.github.suirinx.gildstep.domain.money.MoneyParseResult
import io.github.suirinx.gildstep.sync.NetworkPolicies
import io.github.suirinx.gildstep.sync.NetworkPolicyId
import io.github.suirinx.gildstep.sync.PolicyValidationOptions
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.util.Locale
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.OkHttpClient
import okhttp3.Request

/**
 * Subscription purchase limit status for QDII mutual funds (C08).
 */
@Serializable
enum class QdiiQuotaStatus {
    OPEN,
    LIMITED,
    SUSPENDED,
}

/**
 * Primary asset/index category for QDII quota monitoring.
 */
@Serializable
enum class QdiiCategory {
    NASDAQ100,
    SP500,
    TECH,
    GLOBAL,
    GOLD,
}

/**
 * Single QDII fund subscription quota / daily limit entry.
 */
@Serializable
data class QdiiQuotaItem(
    val fundCode: String,
    val fundName: String,
    val category: QdiiCategory,
    val status: QdiiQuotaStatus,
    /** Daily per-account subscription cap in minor units (`1000_00L = 1,000.00`), or `null` if uncapped / suspended. */
    val dailyLimitMinor: Long? = null,
    val currency: String = "CNY",
    val ytdReturnBps: Int? = null,
    val oneYearReturnBps: Int? = null,
    val limitChangedNoticeZh: String? = null,
    val limitChangedNoticeEn: String? = null,
    val updatedDate: String,
    val isLive: Boolean = false,
    val fundNameEn: String = "",
) {
    fun displayName(isZh: Boolean): String = if (isZh) fundName else fundNameEn.ifBlank { "Fund $fundCode" }
}

/**
 * Quarterly Top-10 fund holding disclosure bundle including optional prior quarter for QoQ diffing.
 */
@Serializable
data class FundTopHoldingsDisclosure(
    val fundCode: String,
    val fundName: String,
    val reportPeriod: String,
    val disclosureDate: String,
    val coverageBps: Int,
    val positions: List<DisclosedStockPosition>,
    val previousPositions: List<DisclosedStockPosition> = emptyList(),
    val isLive: Boolean = false,
    val fundNameEn: String = "",
) {
    fun displayName(isZh: Boolean): String = if (isZh) fundName else fundNameEn.ifBlank { "Fund $fundCode" }
}

/**
 * Public market fetcher under strict `MARKET_DATA_POLICY` (C08 + C02 + C04):
 * - Fetches QDII quota status (`api.fund.eastmoney.com`),
 * - Fetches quarterly Top-10 fund disclosures (`fundf10.eastmoney.com`),
 * - Fetches all 11 global Major Index snapshots (`push2.eastmoney.com`).
 *
 * Strictly zero ledger data sent; every URL validated by [NetworkPolicies.assertOutboundUrl].
 * Falls back cleanly to deterministic curated snapshots whenever offline (`allowOnline = false`)
 * or when an upstream public endpoint is unreachable.
 */
class QdiiQuotaAndDisclosureFetcher(
    private val fundApiBaseUrl: String = DEFAULT_FUND_API_BASE_URL,
    private val fundF10BaseUrl: String = DEFAULT_FUND_F10_BASE_URL,
    private val push2BaseUrl: String = DEFAULT_PUSH2_BASE_URL,
    private val validationOptions: PolicyValidationOptions = PolicyValidationOptions(),
    private val client: OkHttpClient = NetworkPolicies.buildClient(NetworkPolicyId.MARKET_DATA_POLICY, 6_000L, 6_000L),
    private val nowProvider: () -> Instant = { Instant.now() },
) {
    private val json = Json { ignoreUnknownKeys = true }

    /**
     * Fetches QDII daily subscription quota statuses across curated QDII funds.
     * Falls back per-item (or completely when `allowOnline = false`) to representative offline entries.
     */
    suspend fun fetchQdiiQuotaList(allowOnline: Boolean = true): List<QdiiQuotaItem> {
        val baseline = curatedQdiiQuotaItems()
        if (!allowOnline) return baseline

        return withContext(Dispatchers.IO) {
            baseline.map { item ->
                runCatching { fetchSingleQdiiQuotaLive(item) }.getOrNull() ?: item
            }
        }
    }

    /**
     * Fetches quarterly Top-10 holdings disclosure for [fundCode] from `fundf10.eastmoney.com`,
     * computing quarter-over-quarter diffs via [FundLookthroughAndOverlapEngine.computeQuarterlyHoldingsDiff].
     */
    suspend fun fetchTopHoldingsDisclosure(
        fundCode: String,
        allowOnline: Boolean = true,
    ): FundTopHoldingsDisclosure {
        val cleanCode = fundCode.trim().padStart(6, '0')
        val fallback = curatedFundDisclosure(cleanCode)
        if (!allowOnline) return fallback

        return withContext(Dispatchers.IO) {
            val live = runCatching { fetchFundF10TopHoldingsLive(cleanCode, fallback.fundName) }.getOrNull()
            live?.copy(fundNameEn = fallback.fundNameEn) ?: fallback
        }
    }

    /**
     * Fetches live snapshots for all 11 global major indices
     * (上证/深证/创业板/沪深300/恒生/恒科/纳指100/标普500/道琼斯/日经225/KOSPI)
     * in a single batch call to `push2.eastmoney.com`, computing 52-week peak drawdown and exchange open state.
     */
    suspend fun fetchMajorIndexSnapshots(
        allowOnline: Boolean = true,
        nowUtc: Instant = nowProvider(),
    ): List<MajorIndexSnapshot> {
        if (!allowOnline) return curatedMajorIndexSnapshots(nowUtc)

        return withContext(Dispatchers.IO) {
            val secids = MAJOR_INDEX_SPECS.joinToString(",") { it.eastMoneySecid }
            val url = "${push2BaseUrl.trimEnd('/')}/api/qt/ulist.np/get?fltt=2&fields=f12,f14,f2,f3,f15,f18&secids=$secids"
            NetworkPolicies.assertOutboundUrl(NetworkPolicyId.MARKET_DATA_POLICY, url, validationOptions)

            val liveList = runCatching {
                val req = Request.Builder()
                    .url(url)
                    .header("User-Agent", "Mozilla/5.0")
                    .get()
                    .build()
                client.newCall(req).execute().use { resp ->
                    if (!resp.isSuccessful) return@use emptyList()
                    parseEastMoneyIndexBatchJson(resp.body?.string().orEmpty(), nowUtc)
                }
            }.getOrDefault(emptyList())

            if (liveList.isEmpty()) {
                curatedMajorIndexSnapshots(nowUtc)
            } else {
                // Fill any missing indices from curated fallback so all 11 indices are always returned in canonical order
                val liveByCode = liveList.associateBy { it.code }
                curatedMajorIndexSnapshots(nowUtc).map { fallback ->
                    liveByCode[fallback.code] ?: fallback
                }
            }
        }
    }

    private fun fetchSingleQdiiQuotaLive(baseline: QdiiQuotaItem): QdiiQuotaItem? {
        val url = "${fundApiBaseUrl.trimEnd('/')}/f10/lsjz?fundCode=${baseline.fundCode}&pageIndex=1&pageSize=1"
        NetworkPolicies.assertOutboundUrl(NetworkPolicyId.MARKET_DATA_POLICY, url, validationOptions)
        val req = Request.Builder()
            .url(url)
            .header("Referer", "https://fundf10.eastmoney.com/")
            .header("User-Agent", "Mozilla/5.0")
            .get()
            .build()
        return client.newCall(req).execute().use { resp ->
            if (!resp.isSuccessful) return null
            parseQdiiStatusJson(baseline, resp.body?.string().orEmpty())
        }
    }

    private fun fetchFundF10TopHoldingsLive(fundCode: String, fallbackName: String): FundTopHoldingsDisclosure? {
        val url = "${fundF10BaseUrl.trimEnd('/')}/FundArchivesDatas.aspx?type=jjcc&code=$fundCode&topline=10"
        NetworkPolicies.assertOutboundUrl(NetworkPolicyId.MARKET_DATA_POLICY, url, validationOptions)
        val req = Request.Builder()
            .url(url)
            .header("Referer", "https://fundf10.eastmoney.com/")
            .header("User-Agent", "Mozilla/5.0")
            .get()
            .build()
        return client.newCall(req).execute().use { resp ->
            if (!resp.isSuccessful) return null
            parseFundF10HoldingsPayload(fundCode, fallbackName, resp.body?.string().orEmpty())
        }
    }

    internal fun parseQdiiStatusJson(baseline: QdiiQuotaItem, body: String): QdiiQuotaItem? {
        val root = runCatching { json.parseToJsonElement(body).jsonObject }.getOrNull() ?: return null
        val list = root["Data"]?.jsonObject?.get("LSJZList")?.jsonArray ?: return null
        val latest = list.firstOrNull()?.jsonObject ?: return null

        val sgzt = latest["SGZT"]?.jsonPrimitive?.content?.trim().orEmpty()
        val navDate = latest["FSRQ"]?.jsonPrimitive?.content?.trim()?.takeIf { it.isNotEmpty() }
            ?: LocalDate.now(ZoneId.of("Asia/Shanghai")).toString()
        if (sgzt.isEmpty()) return null

        val parsedStatus = when {
            sgzt.contains("暂停") || sgzt.contains("封闭") -> QdiiQuotaStatus.SUSPENDED
            sgzt.contains("限大额") || sgzt.contains("限额") -> QdiiQuotaStatus.LIMITED
            sgzt.contains("开放") -> QdiiQuotaStatus.OPEN
            else -> baseline.status
        }

        val parsedLimitMinor = parseDailyLimitMinor(sgzt) ?: when (parsedStatus) {
            QdiiQuotaStatus.OPEN -> null
            QdiiQuotaStatus.SUSPENDED -> 0L
            QdiiQuotaStatus.LIMITED -> baseline.dailyLimitMinor
        }

        val noticeZh = when (parsedStatus) {
            QdiiQuotaStatus.SUSPENDED -> "最新状态：$sgzt（赎回一般不受限）"
            QdiiQuotaStatus.LIMITED -> "最新状态：$sgzt"
            QdiiQuotaStatus.OPEN -> "最新状态：$sgzt"
        }
        val noticeEn = when (parsedStatus) {
            QdiiQuotaStatus.SUSPENDED -> "Live status: Subscription suspended"
            QdiiQuotaStatus.LIMITED -> "Live status: Daily purchase cap active"
            QdiiQuotaStatus.OPEN -> "Live status: Open for subscription"
        }

        return baseline.copy(
            status = parsedStatus,
            dailyLimitMinor = parsedLimitMinor,
            limitChangedNoticeZh = noticeZh,
            limitChangedNoticeEn = noticeEn,
            updatedDate = navDate,
            isLive = true,
        )
    }

    internal fun parseFundF10HoldingsPayload(
        fundCode: String,
        fundName: String,
        body: String,
    ): FundTopHoldingsDisclosure? {
        if (body.isBlank()) return null

        // Extract report quarter headers (e.g. "2026年3季度股票投资明细" / "截止至：2026-09-30")
        val dateMatches = Regex("""(\d{4}-\d{2}-\d{2})""").findAll(body).map { it.groupValues[1] }.toList()
        val disclosureDate = dateMatches.firstOrNull() ?: "2026-09-30"
        val reportPeriod = formatReportPeriod(disclosureDate)

        // Split by <table blocks so the first table is current quarter and second table (if present) is previous quarter
        val tableBlocks = Regex("""<table\b[^>]*>([\s\S]*?)</table>""", RegexOption.IGNORE_CASE)
            .findAll(body)
            .map { it.groupValues[1] }
            .toList()
        if (tableBlocks.isEmpty()) return null

        val currentRaw = parseHoldingsTableRows(tableBlocks[0])
        if (currentRaw.isEmpty()) return null
        val previousRaw = tableBlocks.getOrNull(1)?.let { parseHoldingsTableRows(it) }.orEmpty()

        val diffed = FundLookthroughAndOverlapEngine.computeQuarterlyHoldingsDiff(currentRaw, previousRaw)
        val coverageBps = currentRaw.sumOf { it.weightBps }.coerceIn(0, MoneyMath.BPS_SCALE.toInt())

        return FundTopHoldingsDisclosure(
            fundCode = fundCode,
            fundName = fundName,
            reportPeriod = reportPeriod,
            disclosureDate = disclosureDate,
            coverageBps = coverageBps,
            positions = diffed,
            previousPositions = previousRaw,
            isLive = true,
        )
    }

    internal fun parseEastMoneyIndexBatchJson(
        body: String,
        nowUtc: Instant = nowProvider(),
    ): List<MajorIndexSnapshot> {
        val root = runCatching { json.parseToJsonElement(body).jsonObject }.getOrNull() ?: return emptyList()
        val diff = root["data"]?.jsonObject?.get("diff")?.jsonArray ?: return emptyList()
        val specByCode = MAJOR_INDEX_SPECS.associateBy { it.rawCode }
        val out = mutableListOf<MajorIndexSnapshot>()

        for (el in diff) {
            val obj = runCatching { el.jsonObject }.getOrNull() ?: continue
            val f12 = obj["f12"]?.jsonPrimitive?.content?.trim().orEmpty()
            val spec = specByCode[f12] ?: continue
            val price = obj["f2"]?.jsonPrimitive?.doubleOrNull?.takeIf { it.isFinite() && it > 0.0 } ?: continue
            val priceScaled = doubleToPriceScaled(price) ?: continue
            val changePct = obj["f3"]?.jsonPrimitive?.doubleOrNull
            val prevClose = obj["f18"]?.jsonPrimitive?.doubleOrNull?.takeIf { it.isFinite() && it > 0.0 }
            val changeBps = when {
                changePct != null && changePct.isFinite() -> kotlin.math.round(changePct * 100.0).toInt()
                prevClose != null -> {
                    val prevScaled = doubleToPriceScaled(prevClose)
                    if (prevScaled != null && prevScaled > 0L) {
                        MoneyMath.mulDivHalfEven(priceScaled - prevScaled, MoneyMath.BPS_SCALE, prevScaled).toInt()
                    } else {
                        0
                    }
                }
                else -> 0
            }

            val dayHighScaled = obj["f15"]?.jsonPrimitive?.doubleOrNull
                ?.takeIf { it.isFinite() && it > 0.0 }
                ?.let { doubleToPriceScaled(it) } ?: priceScaled
            val peak52wScaled = maxOf(spec.baselinePeak52wScaled, priceScaled, dayHighScaled)
            val drawdownBps = MarketHubAnalytics.computeDrawdownFromPeakBps(priceScaled, peak52wScaled)
            val status = MarketHubAnalytics.evaluateMarketStatus(spec.market, nowUtc)

            out += MajorIndexSnapshot(
                code = spec.canonicalCode,
                nameZh = spec.nameZh,
                nameEn = spec.nameEn,
                market = spec.market,
                priceScaled = priceScaled,
                changeBps = changeBps,
                peak52wScaled = peak52wScaled,
                drawdownFromPeakBps = drawdownBps,
                isMarketOpen = status.isOpenNow,
                sessionStatusZh = status.statusLabelZh,
                sessionStatusEn = status.statusLabelEn,
                isLive = true,
            )
        }
        return out
    }

    private fun parseHoldingsTableRows(tableHtml: String): List<DisclosedStockPosition> {
        val rows = Regex("""<tr\b[^>]*>([\s\S]*?)</tr>""", RegexOption.IGNORE_CASE).findAll(tableHtml)
        val out = mutableListOf<DisclosedStockPosition>()
        for (rowMatch in rows) {
            val cells = Regex("""<td\b[^>]*>([\s\S]*?)</td>""", RegexOption.IGNORE_CASE)
                .findAll(rowMatch.groupValues[1])
                .map { stripHtmlTags(it.groupValues[1]).trim() }
                .toList()
            if (cells.size < 4) continue
            // Typical EastMoney jjcc columns: [rank, code, name, ..., weight%]
            val code = cells.getOrNull(1)?.uppercase(Locale.ROOT).orEmpty()
            val name = cells.getOrNull(2).orEmpty()
            if (code.isEmpty() || name.isEmpty()) continue
            val pctCell = cells.firstOrNull { it.endsWith("%") } ?: continue
            val pctNum = pctCell.removeSuffix("%").trim().toDoubleOrNull() ?: continue
            if (!pctNum.isFinite() || pctNum <= 0.0) continue
            val weightBps = kotlin.math.round(pctNum * 100.0).toInt().coerceIn(1, MoneyMath.BPS_SCALE.toInt())
            val market = inferMarketFromSymbol(code)
            val region = FundLookthroughAndOverlapEngine.normalizeRegionKey(null, market)

            out += DisclosedStockPosition(
                symbol = FundLookthroughAndOverlapEngine.normalizeSymbolKey(code, market),
                name = name,
                market = market,
                weightBps = weightBps,
                changeTag = HoldingChangeTag.UNCHANGED,
                region = region,
            )
        }
        return out.take(10)
    }

    private fun parseDailyLimitMinor(statusText: String): Long? {
        val wanMatch = Regex("""(\d+(?:\.\d+)?)\s*万""").find(statusText)
        if (wanMatch != null) {
            val valWan = wanMatch.groupValues[1].toDoubleOrNull() ?: return null
            return kotlin.math.round(valWan * 10_000.0 * 100.0).toLong()
        }
        val yuanMatch = Regex("""(\d+(?:\.\d+)?)\s*元""").find(statusText)
        if (yuanMatch != null) {
            val valYuan = yuanMatch.groupValues[1].toDoubleOrNull() ?: return null
            return kotlin.math.round(valYuan * 100.0).toLong()
        }
        return null
    }

    private fun inferMarketFromSymbol(code: String): String = when {
        code.all { it.isDigit() } && code.length == 6 -> "CN_A"
        code.all { it.isDigit() } && code.length in 4..5 -> "HK"
        code.any { it in 'A'..'Z' } -> "US"
        else -> "GLOBAL"
    }

    private fun stripHtmlTags(raw: String): String =
        raw.replace(Regex("<[^>]+>"), "").replace("&nbsp;", " ").trim()

    private fun formatReportPeriod(dateIso: String): String {
        if (dateIso.length < 7) return dateIso
        val year = dateIso.take(4)
        val month = dateIso.substring(5, 7).toIntOrNull() ?: return dateIso
        val q = when (month) {
            in 1..3 -> "Q1"
            in 4..6 -> "Q2"
            in 7..9 -> "Q3"
            else -> "Q4"
        }
        return "${year}$q"
    }

    private fun doubleToPriceScaled(v: Double): Long? {
        val formatted = String.format(Locale.US, "%.6f", v)
        return (MoneyMath.parseScaledPrice(formatted) as? MoneyParseResult.Ok)?.value
    }

    private data class MajorIndexSpec(
        val canonicalCode: String,
        val rawCode: String,
        val eastMoneySecid: String,
        val nameZh: String,
        val nameEn: String,
        val market: String,
        val baselinePriceScaled: Long,
        val baselineChangeBps: Int,
        val baselinePeak52wScaled: Long,
    )

    companion object {
        const val DEFAULT_FUND_API_BASE_URL = "https://api.fund.eastmoney.com"
        const val DEFAULT_FUND_F10_BASE_URL = "https://fundf10.eastmoney.com"
        const val DEFAULT_PUSH2_BASE_URL = "https://push2.eastmoney.com"

        private val MAJOR_INDEX_SPECS: List<MajorIndexSpec> = listOf(
            MajorIndexSpec("000001.SH", "000001", "1.000001", "上证指数", "SSE Composite", "CN", 3_380_250_000L, 42, 3_674_400_000L),
            MajorIndexSpec("399001.SZ", "399001", "0.399001", "深证成指", "SZSE Component", "CN", 10_645_800_000L, 68, 11_864_110_000L),
            MajorIndexSpec("399006.SZ", "399006", "0.399006", "创业板指", "ChiNext Index", "CN", 2_218_500_000L, 115, 2_576_220_000L),
            MajorIndexSpec("000300.SH", "000300", "1.000300", "沪深300", "CSI 300", "CN", 3_965_400_000L, 54, 4_450_370_000L),
            MajorIndexSpec("HSI", "HSI", "100.HSI", "恒生指数", "Hang Seng Index", "HK", 20_480_000_000L, 86, 23_241_740_000L),
            MajorIndexSpec("HSTECH", "HSTECH", "124.HSTECH", "恒生科技", "Hang Seng TECH", "HK", 4_620_500_000L, 142, 5_451_530_000L),
            MajorIndexSpec("NDX", "NDX", "100.NDX", "纳斯达克100", "Nasdaq-100", "US", 21_420_000_000L, 95, 22_133_220_000L),
            MajorIndexSpec("SPX", "SPX", "100.SPX", "标普500", "S&P 500", "US", 6_050_250_000L, 62, 6_099_970_000L),
            MajorIndexSpec("DJI", "DJIA", "100.DJIA", "道琼斯", "Dow Jones", "US", 44_120_000_000L, 38, 45_073_630_000L),
            MajorIndexSpec("N225", "N225", "100.N225", "日经225", "Nikkei 225", "JP", 39_480_000_000L, 74, 42_426_770_000L),
            MajorIndexSpec("KS11", "KS11", "100.KS11", "韩国KOSPI", "KOSPI", "KR", 2_515_600_000L, -28, 2_896_430_000L),
        )

        /**
         * Curated representative QDII quota items across all 5 categories (`NASDAQ100`, `SP500`, `TECH`, `GLOBAL`, `GOLD`).
         */
        fun curatedQdiiQuotaItems(): List<QdiiQuotaItem> = listOf(
            QdiiQuotaItem(
                fundCode = "016532",
                fundName = "嘉实纳斯达克100ETF联接(QDII)A",
                fundNameEn = "Harvest Nasdaq-100 ETF Feeder (QDII) A",
                category = QdiiCategory.NASDAQ100,
                status = QdiiQuotaStatus.LIMITED,
                dailyLimitMinor = 500_00L,
                currency = "CNY",
                ytdReturnBps = 2240,
                oneYearReturnBps = 2680,
                limitChangedNoticeZh = "单日单账户限额 500 元（外汇额度动态调整）",
                limitChangedNoticeEn = "Daily cap CNY 500 per account (subject to QDII quota)",
                updatedDate = "2026-12-16",
                isLive = false,
            ),
            QdiiQuotaItem(
                fundCode = "270042",
                fundName = "广发纳斯达克100ETF联接(QDII)A",
                fundNameEn = "GF Nasdaq-100 ETF Feeder (QDII) A",
                category = QdiiCategory.NASDAQ100,
                status = QdiiQuotaStatus.LIMITED,
                dailyLimitMinor = 100_00L,
                currency = "CNY",
                ytdReturnBps = 2210,
                oneYearReturnBps = 2640,
                limitChangedNoticeZh = "单日单账户限额 100 元，赎回正常",
                limitChangedNoticeEn = "Daily cap CNY 100 per account; redemptions open",
                updatedDate = "2026-12-16",
                isLive = false,
            ),
            QdiiQuotaItem(
                fundCode = "040046",
                fundName = "华安纳斯达克100ETF联接(QDII)A",
                fundNameEn = "HuaAn Nasdaq-100 ETF Feeder (QDII) A",
                category = QdiiCategory.NASDAQ100,
                status = QdiiQuotaStatus.LIMITED,
                dailyLimitMinor = 1_000_00L,
                currency = "CNY",
                ytdReturnBps = 2195,
                oneYearReturnBps = 2610,
                limitChangedNoticeZh = "单日单账户限额 1,000 元",
                limitChangedNoticeEn = "Daily cap CNY 1,000 per account",
                updatedDate = "2026-12-16",
                isLive = false,
            ),
            QdiiQuotaItem(
                fundCode = "050025",
                fundName = "博时标普500ETF联接(QDII)A",
                fundNameEn = "Bosera S&P 500 ETF Feeder (QDII) A",
                category = QdiiCategory.SP500,
                status = QdiiQuotaStatus.LIMITED,
                dailyLimitMinor = 1_000_00L,
                currency = "CNY",
                ytdReturnBps = 1860,
                oneYearReturnBps = 2150,
                limitChangedNoticeZh = "单日单账户限额 1,000 元",
                limitChangedNoticeEn = "Daily cap CNY 1,000 per account",
                updatedDate = "2026-12-16",
                isLive = false,
            ),
            QdiiQuotaItem(
                fundCode = "019304",
                fundName = "摩根标普500指数(QDII)A",
                fundNameEn = "JPMorgan S&P 500 Index (QDII) A",
                category = QdiiCategory.SP500,
                status = QdiiQuotaStatus.OPEN,
                dailyLimitMinor = null,
                currency = "CNY",
                ytdReturnBps = 1830,
                oneYearReturnBps = 2110,
                limitChangedNoticeZh = "当前开放正常申购（无单日大额限制）",
                limitChangedNoticeEn = "Open for normal subscription without daily cap",
                updatedDate = "2026-12-16",
                isLive = false,
            ),
            QdiiQuotaItem(
                fundCode = "017091",
                fundName = "景顺长城纳斯达克科技ETF联接(QDII)A",
                fundNameEn = "Invesco Great Wall Nasdaq Tech Feeder (QDII) A",
                category = QdiiCategory.TECH,
                status = QdiiQuotaStatus.SUSPENDED,
                dailyLimitMinor = 0L,
                currency = "CNY",
                ytdReturnBps = 3120,
                oneYearReturnBps = 3650,
                limitChangedNoticeZh = "因 QDII 额度紧张暂停申购，场内溢价需注意风险",
                limitChangedNoticeEn = "Subscription suspended due to QDII quota; watch ETF premium risk",
                updatedDate = "2026-12-16",
                isLive = false,
            ),
            QdiiQuotaItem(
                fundCode = "161128",
                fundName = "易方达标普信息科技指数(QDII-LOF)A",
                fundNameEn = "E Fund S&P Info Tech Index (QDII-LOF) A",
                category = QdiiCategory.TECH,
                status = QdiiQuotaStatus.LIMITED,
                dailyLimitMinor = 200_00L,
                currency = "CNY",
                ytdReturnBps = 2640,
                oneYearReturnBps = 3090,
                limitChangedNoticeZh = "单日单账户限额 200 元",
                limitChangedNoticeEn = "Daily cap CNY 200 per account",
                updatedDate = "2026-12-16",
                isLive = false,
            ),
            QdiiQuotaItem(
                fundCode = "016452",
                fundName = "南方全球精选配置股票(QDII)",
                fundNameEn = "China Southern Global Select Equity (QDII)",
                category = QdiiCategory.GLOBAL,
                status = QdiiQuotaStatus.LIMITED,
                dailyLimitMinor = 10_000_00L,
                currency = "CNY",
                ytdReturnBps = 1480,
                oneYearReturnBps = 1720,
                limitChangedNoticeZh = "单日单账户限额 10,000 元",
                limitChangedNoticeEn = "Daily cap CNY 10,000 per account",
                updatedDate = "2026-12-16",
                isLive = false,
            ),
            QdiiQuotaItem(
                fundCode = "012348",
                fundName = "天弘恒生科技指数(QDII)A",
                fundNameEn = "TianHong Hang Seng Tech Index (QDII) A",
                category = QdiiCategory.TECH,
                status = QdiiQuotaStatus.OPEN,
                dailyLimitMinor = null,
                currency = "CNY",
                ytdReturnBps = 1620,
                oneYearReturnBps = 1940,
                limitChangedNoticeZh = "港股通 / QDII 双通道，当前开放申购",
                limitChangedNoticeEn = "Open for subscription",
                updatedDate = "2026-12-16",
                isLive = false,
            ),
            QdiiQuotaItem(
                fundCode = "161116",
                fundName = "易方达黄金主题(QDII-LOF)A",
                fundNameEn = "E Fund Gold Theme (QDII-LOF) A",
                category = QdiiCategory.GOLD,
                status = QdiiQuotaStatus.LIMITED,
                dailyLimitMinor = 5_000_00L,
                currency = "CNY",
                ytdReturnBps = 2410,
                oneYearReturnBps = 2780,
                limitChangedNoticeZh = "单日单账户限额 5,000 元",
                limitChangedNoticeEn = "Daily cap CNY 5,000 per account",
                updatedDate = "2026-12-16",
                isLive = false,
            ),
        )

        /**
         * Curated representative 11 major index snapshots for offline cold-start / fallback.
         */
        fun curatedMajorIndexSnapshots(nowUtc: Instant = Instant.now()): List<MajorIndexSnapshot> =
            MAJOR_INDEX_SPECS.map { spec ->
                val status = MarketHubAnalytics.evaluateMarketStatus(spec.market, nowUtc)
                MajorIndexSnapshot(
                    code = spec.canonicalCode,
                    nameZh = spec.nameZh,
                    nameEn = spec.nameEn,
                    market = spec.market,
                    priceScaled = spec.baselinePriceScaled,
                    changeBps = spec.baselineChangeBps,
                    peak52wScaled = spec.baselinePeak52wScaled,
                    drawdownFromPeakBps = MarketHubAnalytics.computeDrawdownFromPeakBps(
                        spec.baselinePriceScaled,
                        spec.baselinePeak52wScaled,
                    ),
                    isMarketOpen = status.isOpenNow,
                    sessionStatusZh = status.statusLabelZh,
                    sessionStatusEn = status.statusLabelEn,
                    isLive = false,
                )
            }

        /**
         * Curated quarterly Top-10 fund disclosures (with prior quarter baseline for QoQ diffing).
         */
        fun curatedFundDisclosure(fundCode: String): FundTopHoldingsDisclosure {
            val clean = fundCode.trim().padStart(6, '0')
            return when (clean) {
                "016532", "270042", "040046", "513100" -> {
                    val prev = listOf(
                        DisclosedStockPosition("AAPL", "Apple Inc.", "US", 890, sector = "TECHNOLOGY", region = "US"),
                        DisclosedStockPosition("NVDA", "NVIDIA Corp.", "US", 810, sector = "SEMICONDUCTORS", region = "US"),
                        DisclosedStockPosition("MSFT", "Microsoft Corp.", "US", 820, sector = "TECHNOLOGY", region = "US"),
                        DisclosedStockPosition("AMZN", "Amazon.com Inc.", "US", 520, sector = "CONSUMER_DISCRETIONARY", region = "US"),
                        DisclosedStockPosition("AVGO", "Broadcom Inc.", "US", 470, sector = "SEMICONDUCTORS", region = "US"),
                        DisclosedStockPosition("META", "Meta Platforms", "US", 490, sector = "COMMUNICATION", region = "US"),
                        DisclosedStockPosition("GOOGL", "Alphabet Inc.", "US", 460, sector = "COMMUNICATION", region = "US"),
                        DisclosedStockPosition("TSLA", "Tesla Inc.", "US", 310, sector = "CONSUMER_DISCRETIONARY", region = "US"),
                        DisclosedStockPosition("COST", "Costco Wholesale", "US", 250, sector = "CONSUMER_STAPLES", region = "US"),
                        DisclosedStockPosition("INTC", "Intel Corp.", "US", 180, sector = "SEMICONDUCTORS", region = "US"),
                    )
                    val curr = listOf(
                        DisclosedStockPosition("NVDA", "NVIDIA Corp.", "US", 940, liveChangeBps = 185, sector = "SEMICONDUCTORS", region = "US"),
                        DisclosedStockPosition("AAPL", "Apple Inc.", "US", 890, liveChangeBps = 64, sector = "TECHNOLOGY", region = "US"),
                        DisclosedStockPosition("MSFT", "Microsoft Corp.", "US", 790, liveChangeBps = 72, sector = "TECHNOLOGY", region = "US"),
                        DisclosedStockPosition("AMZN", "Amazon.com Inc.", "US", 550, liveChangeBps = 112, sector = "CONSUMER_DISCRETIONARY", region = "US"),
                        DisclosedStockPosition("AVGO", "Broadcom Inc.", "US", 510, liveChangeBps = 148, sector = "SEMICONDUCTORS", region = "US"),
                        DisclosedStockPosition("META", "Meta Platforms", "US", 480, liveChangeBps = 95, sector = "COMMUNICATION", region = "US"),
                        DisclosedStockPosition("GOOGL", "Alphabet Inc.", "US", 470, liveChangeBps = 80, sector = "COMMUNICATION", region = "US"),
                        DisclosedStockPosition("TSLA", "Tesla Inc.", "US", 340, liveChangeBps = -45, sector = "CONSUMER_DISCRETIONARY", region = "US"),
                        DisclosedStockPosition("COST", "Costco Wholesale", "US", 255, liveChangeBps = 22, sector = "CONSUMER_STAPLES", region = "US"),
                        DisclosedStockPosition("NFLX", "Netflix Inc.", "US", 215, liveChangeBps = 130, sector = "COMMUNICATION", region = "US"),
                    )
                    val diffed = FundLookthroughAndOverlapEngine.computeQuarterlyHoldingsDiff(curr, prev)
                    FundTopHoldingsDisclosure(
                        fundCode = clean,
                        fundName = when (clean) {
                            "270042" -> "广发纳斯达克100ETF联接(QDII)A"
                            "040046" -> "华安纳斯达克100ETF联接(QDII)A"
                            "513100" -> "国泰纳斯达克100ETF"
                            else -> "嘉实纳斯达克100ETF联接(QDII)A"
                        },
                        fundNameEn = when (clean) {
                            "270042" -> "GF Nasdaq-100 ETF Feeder (QDII) A"
                            "040046" -> "HuaAn Nasdaq-100 ETF Feeder (QDII) A"
                            "513100" -> "Guotai Nasdaq-100 ETF"
                            else -> "Harvest Nasdaq-100 ETF Feeder (QDII) A"
                        },
                        reportPeriod = "2026Q3",
                        disclosureDate = "2026-09-30",
                        coverageBps = curr.sumOf { it.weightBps },
                        positions = diffed,
                        previousPositions = prev,
                        isLive = false,
                    )
                }

                "050025", "513500" -> {
                    val prev = listOf(
                        DisclosedStockPosition("AAPL", "Apple Inc.", "US", 700, sector = "TECHNOLOGY", region = "US"),
                        DisclosedStockPosition("NVDA", "NVIDIA Corp.", "US", 620, sector = "SEMICONDUCTORS", region = "US"),
                        DisclosedStockPosition("MSFT", "Microsoft Corp.", "US", 660, sector = "TECHNOLOGY", region = "US"),
                        DisclosedStockPosition("AMZN", "Amazon.com Inc.", "US", 360, sector = "CONSUMER_DISCRETIONARY", region = "US"),
                        DisclosedStockPosition("META", "Meta Platforms", "US", 250, sector = "COMMUNICATION", region = "US"),
                        DisclosedStockPosition("GOOGL", "Alphabet Inc.", "US", 210, sector = "COMMUNICATION", region = "US"),
                        DisclosedStockPosition("BRK.B", "Berkshire Hathaway B", "US", 175, sector = "FINANCIALS", region = "US"),
                        DisclosedStockPosition("AVGO", "Broadcom Inc.", "US", 160, sector = "SEMICONDUCTORS", region = "US"),
                        DisclosedStockPosition("LLY", "Eli Lilly", "US", 155, sector = "HEALTHCARE", region = "US"),
                        DisclosedStockPosition("JPM", "JPMorgan Chase", "US", 125, sector = "FINANCIALS", region = "US"),
                    )
                    val curr = listOf(
                        DisclosedStockPosition("AAPL", "Apple Inc.", "US", 710, liveChangeBps = 64, sector = "TECHNOLOGY", region = "US"),
                        DisclosedStockPosition("NVDA", "NVIDIA Corp.", "US", 685, liveChangeBps = 185, sector = "SEMICONDUCTORS", region = "US"),
                        DisclosedStockPosition("MSFT", "Microsoft Corp.", "US", 640, liveChangeBps = 72, sector = "TECHNOLOGY", region = "US"),
                        DisclosedStockPosition("AMZN", "Amazon.com Inc.", "US", 380, liveChangeBps = 112, sector = "CONSUMER_DISCRETIONARY", region = "US"),
                        DisclosedStockPosition("META", "Meta Platforms", "US", 260, liveChangeBps = 95, sector = "COMMUNICATION", region = "US"),
                        DisclosedStockPosition("GOOGL", "Alphabet Inc.", "US", 215, liveChangeBps = 80, sector = "COMMUNICATION", region = "US"),
                        DisclosedStockPosition("BRK.B", "Berkshire Hathaway B", "US", 175, liveChangeBps = 25, sector = "FINANCIALS", region = "US"),
                        DisclosedStockPosition("AVGO", "Broadcom Inc.", "US", 180, liveChangeBps = 148, sector = "SEMICONDUCTORS", region = "US"),
                        DisclosedStockPosition("TSLA", "Tesla Inc.", "US", 165, liveChangeBps = -45, sector = "CONSUMER_DISCRETIONARY", region = "US"),
                        DisclosedStockPosition("LLY", "Eli Lilly", "US", 150, liveChangeBps = 35, sector = "HEALTHCARE", region = "US"),
                    )
                    val diffed = FundLookthroughAndOverlapEngine.computeQuarterlyHoldingsDiff(curr, prev)
                    FundTopHoldingsDisclosure(
                        fundCode = clean,
                        fundName = if (clean == "513500") "博时标普500ETF" else "博时标普500ETF联接(QDII)A",
                        fundNameEn = if (clean == "513500") "Bosera S&P 500 ETF" else "Bosera S&P 500 ETF Feeder (QDII) A",
                        reportPeriod = "2026Q3",
                        disclosureDate = "2026-09-30",
                        coverageBps = curr.sumOf { it.weightBps },
                        positions = diffed,
                        previousPositions = prev,
                        isLive = false,
                    )
                }

                "510300", "110020" -> {
                    val prev = listOf(
                        DisclosedStockPosition("600519", "贵州茅台", "CN_A", 510, sector = "CONSUMER_STAPLES", region = "CN", nameEn = "Kweichow Moutai"),
                        DisclosedStockPosition("300750", "宁德时代", "CN_A", 340, sector = "INDUSTRIALS", region = "CN", nameEn = "CATL"),
                        DisclosedStockPosition("601318", "中国平安", "CN_A", 285, sector = "FINANCIALS", region = "CN", nameEn = "Ping An Insurance"),
                        DisclosedStockPosition("600036", "招商银行", "CN_A", 250, sector = "FINANCIALS", region = "CN", nameEn = "China Merchants Bank"),
                        DisclosedStockPosition("600900", "长江电力", "CN_A", 210, sector = "UTILITIES", region = "CN", nameEn = "China Yangtze Power"),
                        DisclosedStockPosition("000333", "美的集团", "CN_A", 190, sector = "CONSUMER_DISCRETIONARY", region = "CN", nameEn = "Midea Group"),
                    )
                    val curr = listOf(
                        DisclosedStockPosition("600519", "贵州茅台", "CN_A", 495, liveChangeBps = 35, sector = "CONSUMER_STAPLES", region = "CN", nameEn = "Kweichow Moutai"),
                        DisclosedStockPosition("300750", "宁德时代", "CN_A", 365, liveChangeBps = 128, sector = "INDUSTRIALS", region = "CN", nameEn = "CATL"),
                        DisclosedStockPosition("601318", "中国平安", "CN_A", 295, liveChangeBps = 62, sector = "FINANCIALS", region = "CN", nameEn = "Ping An Insurance"),
                        DisclosedStockPosition("600036", "招商银行", "CN_A", 255, liveChangeBps = 40, sector = "FINANCIALS", region = "CN", nameEn = "China Merchants Bank"),
                        DisclosedStockPosition("600900", "长江电力", "CN_A", 215, liveChangeBps = 15, sector = "UTILITIES", region = "CN", nameEn = "China Yangtze Power"),
                        DisclosedStockPosition("002594", "比亚迪", "CN_A", 205, liveChangeBps = 90, sector = "CONSUMER_DISCRETIONARY", region = "CN", nameEn = "BYD Co."),
                    )
                    val diffed = FundLookthroughAndOverlapEngine.computeQuarterlyHoldingsDiff(curr, prev)
                    FundTopHoldingsDisclosure(
                        fundCode = clean,
                        fundName = if (clean == "510300") "华泰柏瑞沪深300ETF" else "易方达沪深300ETF联接A",
                        fundNameEn = if (clean == "510300") "Huatai-PineBridge CSI 300 ETF" else "E Fund CSI 300 ETF Feeder A",
                        reportPeriod = "2026Q3",
                        disclosureDate = "2026-09-30",
                        coverageBps = curr.sumOf { it.weightBps },
                        positions = diffed,
                        previousPositions = prev,
                        isLive = false,
                    )
                }

                "513180", "012348" -> {
                    val prev = listOf(
                        DisclosedStockPosition("00700", "腾讯控股", "HK", 850, sector = "COMMUNICATION", region = "HK", nameEn = "Tencent Holdings"),
                        DisclosedStockPosition("09988", "阿里巴巴-W", "HK", 820, sector = "CONSUMER_DISCRETIONARY", region = "HK", nameEn = "Alibaba Group (HK)"),
                        DisclosedStockPosition("03690", "美团-W", "HK", 790, sector = "CONSUMER_DISCRETIONARY", region = "HK", nameEn = "Meituan"),
                        DisclosedStockPosition("01810", "小米集团-W", "HK", 760, sector = "TECHNOLOGY", region = "HK", nameEn = "Xiaomi Corp."),
                        DisclosedStockPosition("09618", "京东集团-SW", "HK", 680, sector = "CONSUMER_DISCRETIONARY", region = "HK", nameEn = "JD.com (HK)"),
                        DisclosedStockPosition("09999", "网易-S", "HK", 540, sector = "COMMUNICATION", region = "HK", nameEn = "NetEase (HK)"),
                    )
                    val curr = listOf(
                        DisclosedStockPosition("00700", "腾讯控股", "HK", 860, liveChangeBps = 115, sector = "COMMUNICATION", region = "HK", nameEn = "Tencent Holdings"),
                        DisclosedStockPosition("09988", "阿里巴巴-W", "HK", 830, liveChangeBps = 140, sector = "CONSUMER_DISCRETIONARY", region = "HK", nameEn = "Alibaba Group (HK)"),
                        DisclosedStockPosition("01810", "小米集团-W", "HK", 810, liveChangeBps = 210, sector = "TECHNOLOGY", region = "HK", nameEn = "Xiaomi Corp."),
                        DisclosedStockPosition("03690", "美团-W", "HK", 780, liveChangeBps = 95, sector = "CONSUMER_DISCRETIONARY", region = "HK", nameEn = "Meituan"),
                        DisclosedStockPosition("09618", "京东集团-SW", "HK", 670, liveChangeBps = 75, sector = "CONSUMER_DISCRETIONARY", region = "HK", nameEn = "JD.com (HK)"),
                        DisclosedStockPosition("00981", "中芯国际(港)", "HK", 560, liveChangeBps = 185, sector = "SEMICONDUCTORS", region = "HK", nameEn = "SMIC (HK)"),
                    )
                    val diffed = FundLookthroughAndOverlapEngine.computeQuarterlyHoldingsDiff(curr, prev)
                    FundTopHoldingsDisclosure(
                        fundCode = clean,
                        fundName = if (clean == "513180") "华夏恒生科技指数ETF" else "天弘恒生科技指数(QDII)A",
                        fundNameEn = if (clean == "513180") "ChinaAMC Hang Seng Tech ETF" else "TianHong Hang Seng Tech Index (QDII) A",
                        reportPeriod = "2026Q3",
                        disclosureDate = "2026-09-30",
                        coverageBps = curr.sumOf { it.weightBps },
                        positions = diffed,
                        previousPositions = prev,
                        isLive = false,
                    )
                }

                "017091", "161128" -> {
                    val prev = listOf(
                        DisclosedStockPosition("NVDA", "NVIDIA Corp.", "US", 1040, sector = "SEMICONDUCTORS", region = "US", nameEn = "NVIDIA Corp."),
                        DisclosedStockPosition("AAPL", "Apple Inc.", "US", 980, sector = "TECHNOLOGY", region = "US", nameEn = "Apple Inc."),
                        DisclosedStockPosition("MSFT", "Microsoft Corp.", "US", 950, sector = "TECHNOLOGY", region = "US", nameEn = "Microsoft Corp."),
                        DisclosedStockPosition("AVGO", "Broadcom Inc.", "US", 720, sector = "SEMICONDUCTORS", region = "US", nameEn = "Broadcom Inc."),
                        DisclosedStockPosition("META", "Meta Platforms", "US", 640, sector = "COMMUNICATION", region = "US", nameEn = "Meta Platforms"),
                        DisclosedStockPosition("GOOGL", "Alphabet Inc.", "US", 590, sector = "COMMUNICATION", region = "US", nameEn = "Alphabet Inc."),
                        DisclosedStockPosition("AMD", "Advanced Micro Devices", "US", 420, sector = "SEMICONDUCTORS", region = "US", nameEn = "Advanced Micro Devices"),
                    )
                    val curr = listOf(
                        DisclosedStockPosition("NVDA", "NVIDIA Corp.", "US", 1120, liveChangeBps = 185, sector = "SEMICONDUCTORS", region = "US", nameEn = "NVIDIA Corp."),
                        DisclosedStockPosition("AAPL", "Apple Inc.", "US", 970, liveChangeBps = 64, sector = "TECHNOLOGY", region = "US", nameEn = "Apple Inc."),
                        DisclosedStockPosition("MSFT", "Microsoft Corp.", "US", 930, liveChangeBps = 72, sector = "TECHNOLOGY", region = "US", nameEn = "Microsoft Corp."),
                        DisclosedStockPosition("AVGO", "Broadcom Inc.", "US", 790, liveChangeBps = 148, sector = "SEMICONDUCTORS", region = "US", nameEn = "Broadcom Inc."),
                        DisclosedStockPosition("META", "Meta Platforms", "US", 650, liveChangeBps = 95, sector = "COMMUNICATION", region = "US", nameEn = "Meta Platforms"),
                        DisclosedStockPosition("GOOGL", "Alphabet Inc.", "US", 610, liveChangeBps = 80, sector = "COMMUNICATION", region = "US", nameEn = "Alphabet Inc."),
                        DisclosedStockPosition("TSM", "Taiwan Semiconductor (TSM)", "US", 380, liveChangeBps = 135, sector = "SEMICONDUCTORS", region = "US", nameEn = "Taiwan Semiconductor (TSM)"),
                    )
                    val diffed = FundLookthroughAndOverlapEngine.computeQuarterlyHoldingsDiff(curr, prev)
                    FundTopHoldingsDisclosure(
                        fundCode = clean,
                        fundName = if (clean == "161128") "易方达标普信息科技指数(QDII-LOF)A" else "景顺长城纳斯达克科技ETF联接(QDII)A",
                        fundNameEn = if (clean == "161128") "E Fund S&P Info Tech Index (QDII-LOF) A" else "Invesco Great Wall Nasdaq Tech Feeder (QDII) A",
                        reportPeriod = "2026Q3",
                        disclosureDate = "2026-09-30",
                        coverageBps = curr.sumOf { it.weightBps },
                        positions = diffed,
                        previousPositions = prev,
                        isLive = false,
                    )
                }

                "110011" -> {
                    val prev = listOf(
                        DisclosedStockPosition("00700", "腾讯控股", "HK", 960, sector = "COMMUNICATION", region = "HK", nameEn = "Tencent Holdings"),
                        DisclosedStockPosition("600519", "贵州茅台", "CN_A", 920, sector = "CONSUMER_STAPLES", region = "CN", nameEn = "Kweichow Moutai"),
                        DisclosedStockPosition("000858", "五粮液", "CN_A", 860, sector = "CONSUMER_STAPLES", region = "CN", nameEn = "Wuliangye Yibin"),
                        DisclosedStockPosition("00883", "中国海洋石油", "HK", 790, sector = "ENERGY", region = "HK", nameEn = "CNOOC Ltd."),
                        DisclosedStockPosition("09988", "阿里巴巴-W", "HK", 740, sector = "CONSUMER_DISCRETIONARY", region = "HK", nameEn = "Alibaba Group (HK)"),
                    )
                    val curr = listOf(
                        DisclosedStockPosition("00700", "腾讯控股", "HK", 980, liveChangeBps = 115, sector = "COMMUNICATION", region = "HK", nameEn = "Tencent Holdings"),
                        DisclosedStockPosition("600519", "贵州茅台", "CN_A", 910, liveChangeBps = 35, sector = "CONSUMER_STAPLES", region = "CN", nameEn = "Kweichow Moutai"),
                        DisclosedStockPosition("000858", "五粮液", "CN_A", 860, liveChangeBps = 20, sector = "CONSUMER_STAPLES", region = "CN", nameEn = "Wuliangye Yibin"),
                        DisclosedStockPosition("09988", "阿里巴巴-W", "HK", 810, liveChangeBps = 140, sector = "CONSUMER_DISCRETIONARY", region = "HK", nameEn = "Alibaba Group (HK)"),
                        DisclosedStockPosition("00883", "中国海洋石油", "HK", 760, liveChangeBps = -15, sector = "ENERGY", region = "HK", nameEn = "CNOOC Ltd."),
                    )
                    val diffed = FundLookthroughAndOverlapEngine.computeQuarterlyHoldingsDiff(curr, prev)
                    FundTopHoldingsDisclosure(
                        fundCode = clean,
                        fundName = "易方达蓝筹精选混合",
                        fundNameEn = "E Fund Blue Chip Select Mixed",
                        reportPeriod = "2026Q3",
                        disclosureDate = "2026-09-30",
                        coverageBps = curr.sumOf { it.weightBps },
                        positions = diffed,
                        previousPositions = prev,
                        isLive = false,
                    )
                }

                else -> FundTopHoldingsDisclosure(
                    fundCode = clean,
                    fundName = "基金 $clean",
                    fundNameEn = "Fund $clean",
                    reportPeriod = "2026Q3",
                    disclosureDate = "2026-09-30",
                    coverageBps = 0,
                    positions = emptyList(),
                    previousPositions = emptyList(),
                    isLive = false,
                )
            }
        }
    }
}
