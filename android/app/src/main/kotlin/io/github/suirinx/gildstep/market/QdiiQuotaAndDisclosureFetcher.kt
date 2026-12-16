package io.github.suirinx.gildstep.market

import io.github.suirinx.gildstep.domain.analytics.DataQuality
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
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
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
    /** Daily per-account subscription cap in minor units (`1000_00L = 1,000.00`), or `null` if unknown / unverified. */
    val dailyLimitMinor: Long? = null,
    val currency: String = "CNY",
    val ytdReturnBps: Int? = null,
    val oneYearReturnBps: Int? = null,
    val limitChangedNoticeZh: String? = null,
    val limitChangedNoticeEn: String? = null,
    val updatedDate: String,
    val isLive: Boolean = false,
    val fundNameEn: String = "",
    val fundCompanyZh: String = "",
    val fundCompanyEn: String = "",
    val proxySymbol: String = "NDX",
    val dataQuality: DataQuality = DataQuality.UNAVAILABLE,
    val verifiedAtUtc: String? = null,
    val limitVerified: Boolean = false,
    val return1YVerified: Boolean = false,
) {
    fun displayName(isZh: Boolean): String = if (isZh) fundName else fundNameEn.ifBlank { "Fund $fundCode" }
    fun displayCompany(isZh: Boolean): String = if (isZh) fundCompanyZh else fundCompanyEn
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
    val isUserCalibrated: Boolean = false,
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
     * Fetches QDII daily subscription quota statuses across ALL 52 catalog funds (P0-05).
     * Prioritizes held funds (`priorityFundCodes`), then flagship funds, then the remaining catalog
     * using bounded concurrency (`Semaphore(6)`). Each fund updates independently with its own
     * [QdiiQuotaItem.verifiedAtUtc], [QdiiQuotaItem.dataQuality], and [QdiiQuotaItem.limitVerified];
     * unprobed or failed funds are NEVER marked live or shown with unverified limits.
     */
    suspend fun fetchQdiiQuotaList(
        allowOnline: Boolean = true,
        priorityFundCodes: Set<String> = emptySet(),
    ): List<QdiiQuotaItem> {
        val baseline = curatedQdiiQuotaItems()
        if (!allowOnline) return baseline

        return withContext(Dispatchers.IO) {
            val orderedToProbe = baseline.sortedWith(
                compareBy<QdiiQuotaItem> { item ->
                    when {
                        item.fundCode in priorityFundCodes -> 0
                        item.fundCode in DEFAULT_LIVE_PROBE_CODES -> 1
                        else -> 2
                    }
                },
            )
            val sem = Semaphore(6)
            val liveMap = linkedMapOf<String, QdiiQuotaItem>()
            withTimeoutOrNull(12_000L) {
                coroutineScope {
                    orderedToProbe.map { item ->
                        async {
                            sem.withPermit {
                                val updated = runCatching { fetchSingleQdiiQuotaLive(item) }.getOrNull()
                                if (updated != null) {
                                    synchronized(liveMap) { liveMap[item.fundCode] = updated }
                                }
                            }
                        }
                    }.awaitAll()
                }
            }
            baseline.map { item -> liveMap[item.fundCode] ?: item }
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
            val url = "${push2BaseUrl.trimEnd('/')}/api/qt/ulist.np/get?fltt=2&fields=f12,f14,f2,f3,f15,f18,f174&secids=$secids"
            NetworkPolicies.assertOutboundUrl(NetworkPolicyId.MARKET_QUOTE_POLICY, url, validationOptions)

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
            sgzt.contains("限制大额") || sgzt.contains("限大额") || sgzt.contains("限额") || sgzt.contains("限购") -> QdiiQuotaStatus.LIMITED
            sgzt.contains("开放") -> QdiiQuotaStatus.OPEN
            else -> return null
        }

        // P0-05 Honesty: Never fall back to stale static limit amounts or map unknown OPEN limits to "Unlimited"!
        val parsedAmount = parseDailyLimitMinor(sgzt)
        val parsedLimitMinor: Long?
        val isLimitVerified: Boolean
        val noticeZh: String
        val noticeEn: String
        when (parsedStatus) {
            QdiiQuotaStatus.SUSPENDED -> {
                parsedLimitMinor = 0L
                isLimitVerified = true
                noticeZh = "最新状态：$sgzt（赎回一般不受限）"
                noticeEn = "Live status: Subscription suspended"
            }
            QdiiQuotaStatus.LIMITED -> {
                parsedLimitMinor = parsedAmount
                isLimitVerified = parsedAmount != null
                noticeZh = if (parsedAmount != null) {
                    "最新状态：$sgzt"
                } else {
                    "限大额申购 · 限额待核实（$sgzt）"
                }
                noticeEn = if (parsedAmount != null) {
                    "Live status: Daily purchase cap active"
                } else {
                    "Capped · Cap Amount Unverified"
                }
            }
            QdiiQuotaStatus.OPEN -> {
                parsedLimitMinor = null
                isLimitVerified = false
                noticeZh = "可申购 · 限额待核实（最新状态：$sgzt）"
                noticeEn = "Open · Cap Unverified"
            }
        }

        return baseline.copy(
            status = parsedStatus,
            dailyLimitMinor = parsedLimitMinor,
            limitChangedNoticeZh = noticeZh,
            limitChangedNoticeEn = noticeEn,
            updatedDate = navDate,
            isLive = true,
            dataQuality = if (isLimitVerified) DataQuality.CONFIRMED else DataQuality.PARTIAL,
            verifiedAtUtc = nowProvider().toString(),
            limitVerified = isLimitVerified,
            return1YVerified = false,
            ytdReturnBps = null,
            oneYearReturnBps = null,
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
            val high52wFromFeed = obj["f174"]?.jsonPrimitive?.doubleOrNull
                ?.takeIf { it.isFinite() && it > 0.0 }
                ?.let { doubleToPriceScaled(it) }
            // P0-05: Never anchor live drawdown against stale hardcoded baseline peaks!
            // Use verified 52W high (`f174`) when provided; otherwise compare honestly against live intraday high (`f15`).
            val peak52wVerified = high52wFromFeed != null
            val peak52wScaled = if (high52wFromFeed != null) {
                maxOf(high52wFromFeed, priceScaled, dayHighScaled)
            } else {
                maxOf(priceScaled, dayHighScaled)
            }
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
                peak52wVerified = peak52wVerified,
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
         * Expanded 52 widely-held QDII fund quota catalog across all 5 categories
         * (`NASDAQ100`: 20, `SP500`: 10, `TECH`: 12, `GLOBAL`: 8, `GOLD`: 2) covering A/C/E/F/I shares,
         * fund companies, YTD & 1Y returns, and limit-change notices (G7).
         */
        fun curatedQdiiQuotaItems(): List<QdiiQuotaItem> = listOf(
            // --- NASDAQ100 (20) ---
            qdii("016532", "嘉实纳斯达克100ETF联接(QDII)A", "Harvest Nasdaq-100 ETF Feeder (QDII) A", "嘉实基金", "Harvest Fund", QdiiCategory.NASDAQ100, QdiiQuotaStatus.LIMITED, 500_00L, 2240, 2680, "NDX", "单日单账户限额 500 元（外汇额度动态调整）", "Daily cap CNY 500 per account (QDII quota)"),
            qdii("016533", "嘉实纳斯达克100ETF联接(QDII)C", "Harvest Nasdaq-100 ETF Feeder (QDII) C", "嘉实基金", "Harvest Fund", QdiiCategory.NASDAQ100, QdiiQuotaStatus.LIMITED, 500_00L, 2215, 2650, "NDX", "单日单账户限额 500 元", "Daily cap CNY 500 per account"),
            qdii("270042", "广发纳斯达克100ETF联接(QDII)A", "GF Nasdaq-100 ETF Feeder (QDII) A", "广发基金", "GF Fund", QdiiCategory.NASDAQ100, QdiiQuotaStatus.LIMITED, 100_00L, 2210, 2640, "NDX", "单日单账户限额 100 元，赎回正常", "Daily cap CNY 100 per account; redemptions open"),
            qdii("006479", "广发纳斯达克100ETF联接(QDII)C", "GF Nasdaq-100 ETF Feeder (QDII) C", "广发基金", "GF Fund", QdiiCategory.NASDAQ100, QdiiQuotaStatus.LIMITED, 100_00L, 2185, 2610, "NDX", "单日单账户限额 100 元", "Daily cap CNY 100 per account"),
            qdii("040046", "华安纳斯达克100ETF联接(QDII)A", "HuaAn Nasdaq-100 ETF Feeder (QDII) A", "华安基金", "HuaAn Fund", QdiiCategory.NASDAQ100, QdiiQuotaStatus.LIMITED, 1_000_00L, 2195, 2610, "NDX", "单日单账户限额 1,000 元", "Daily cap CNY 1,000 per account"),
            qdii("014978", "华安纳斯达克100ETF联接(QDII)C", "HuaAn Nasdaq-100 ETF Feeder (QDII) C", "华安基金", "HuaAn Fund", QdiiCategory.NASDAQ100, QdiiQuotaStatus.LIMITED, 1_000_00L, 2170, 2585, "NDX", "单日单账户限额 1,000 元", "Daily cap CNY 1,000 per account"),
            qdii("160213", "国泰纳斯达克100指数(QDII)", "Guotai Nasdaq-100 Index (QDII)", "国泰基金", "Guotai Fund", QdiiCategory.NASDAQ100, QdiiQuotaStatus.LIMITED, 300_00L, 2230, 2665, "NDX", "单日单账户限额 300 元", "Daily cap CNY 300 per account"),
            qdii("019547", "招商纳斯达克100ETF联接(QDII)A", "China Merchants Nasdaq-100 Feeder (QDII) A", "招商基金", "China Merchants Fund", QdiiCategory.NASDAQ100, QdiiQuotaStatus.LIMITED, 500_00L, 2205, 2630, "NDX", "单日单账户限额 500 元", "Daily cap CNY 500 per account"),
            qdii("019548", "招商纳斯达克100ETF联接(QDII)C", "China Merchants Nasdaq-100 Feeder (QDII) C", "招商基金", "China Merchants Fund", QdiiCategory.NASDAQ100, QdiiQuotaStatus.LIMITED, 500_00L, 2180, 2600, "NDX", "单日单账户限额 500 元", "Daily cap CNY 500 per account"),
            qdii("017436", "华宝纳斯达克精选股票(QDII)A", "Hwabao Nasdaq Select Equity (QDII) A", "华宝基金", "Hwabao WP Fund", QdiiCategory.NASDAQ100, QdiiQuotaStatus.LIMITED, 2_000_00L, 2680, 3190, "NDX", "单日单账户限额 2,000 元", "Daily cap CNY 2,000 per account"),
            qdii("017437", "华宝纳斯达克精选股票(QDII)C", "Hwabao Nasdaq Select Equity (QDII) C", "华宝基金", "Hwabao WP Fund", QdiiCategory.NASDAQ100, QdiiQuotaStatus.LIMITED, 2_000_00L, 2645, 3150, "NDX", "单日单账户限额 2,000 元", "Daily cap CNY 2,000 per account"),
            qdii("019172", "摩根纳斯达克100指数(QDII)A", "JPMorgan Nasdaq-100 Index (QDII) A", "摩根资产管理", "JPMorgan AM", QdiiCategory.NASDAQ100, QdiiQuotaStatus.OPEN, null, 2190, 2605, "NDX", "当前开放正常申购", "Open for normal subscription"),
            qdii("019173", "摩根纳斯达克100指数(QDII)C", "JPMorgan Nasdaq-100 Index (QDII) C", "摩根资产管理", "JPMorgan AM", QdiiCategory.NASDAQ100, QdiiQuotaStatus.OPEN, null, 2165, 2575, "NDX", "当前开放正常申购", "Open for normal subscription"),
            qdii("016055", "博时纳斯达克100ETF联接(QDII)A", "Bosera Nasdaq-100 ETF Feeder (QDII) A", "博时基金", "Bosera Funds", QdiiCategory.NASDAQ100, QdiiQuotaStatus.LIMITED, 1_000_00L, 2200, 2625, "NDX", "单日单账户限额 1,000 元", "Daily cap CNY 1,000 per account"),
            qdii("016056", "博时纳斯达克100ETF联接(QDII)C", "Bosera Nasdaq-100 ETF Feeder (QDII) C", "博时基金", "Bosera Funds", QdiiCategory.NASDAQ100, QdiiQuotaStatus.LIMITED, 1_000_00L, 2175, 2595, "NDX", "单日单账户限额 1,000 元", "Daily cap CNY 1,000 per account"),
            qdii("015299", "华夏纳斯达克100ETF联接(QDII)A", "ChinaAMC Nasdaq-100 ETF Feeder (QDII) A", "华夏基金", "ChinaAMC", QdiiCategory.NASDAQ100, QdiiQuotaStatus.LIMITED, 500_00L, 2225, 2655, "NDX", "单日单账户限额 500 元", "Daily cap CNY 500 per account"),
            qdii("015300", "华夏纳斯达克100ETF联接(QDII)C", "ChinaAMC Nasdaq-100 ETF Feeder (QDII) C", "华夏基金", "ChinaAMC", QdiiCategory.NASDAQ100, QdiiQuotaStatus.LIMITED, 500_00L, 2195, 2620, "NDX", "单日单账户限额 500 元", "Daily cap CNY 500 per account"),
            qdii("016453", "南方纳斯达克100指数(QDII)A", "China Southern Nasdaq-100 Index (QDII) A", "南方基金", "China Southern AM", QdiiCategory.NASDAQ100, QdiiQuotaStatus.LIMITED, 1_000_00L, 2188, 2608, "NDX", "单日单账户限额 1,000 元", "Daily cap CNY 1,000 per account"),
            qdii("018043", "天弘纳斯达克100指数(QDII)A", "TianHong Nasdaq-100 Index (QDII) A", "天弘基金", "TianHong AM", QdiiCategory.NASDAQ100, QdiiQuotaStatus.LIMITED, 500_00L, 2178, 2598, "NDX", "单日单账户限额 500 元", "Daily cap CNY 500 per account"),
            qdii("018044", "天弘纳斯达克100指数(QDII)C", "TianHong Nasdaq-100 Index (QDII) C", "天弘基金", "TianHong AM", QdiiCategory.NASDAQ100, QdiiQuotaStatus.LIMITED, 500_00L, 2152, 2568, "NDX", "单日单账户限额 500 元", "Daily cap CNY 500 per account"),

            // --- SP500 (10) ---
            qdii("050025", "博时标普500ETF联接(QDII)A", "Bosera S&P 500 ETF Feeder (QDII) A", "博时基金", "Bosera Funds", QdiiCategory.SP500, QdiiQuotaStatus.LIMITED, 1_000_00L, 1860, 2150, "SPX", "单日单账户限额 1,000 元", "Daily cap CNY 1,000 per account"),
            qdii("006075", "博时标普500ETF联接(QDII)C", "Bosera S&P 500 ETF Feeder (QDII) C", "博时基金", "Bosera Funds", QdiiCategory.SP500, QdiiQuotaStatus.LIMITED, 1_000_00L, 1835, 2120, "SPX", "单日单账户限额 1,000 元", "Daily cap CNY 1,000 per account"),
            qdii("019304", "摩根标普500指数(QDII)A", "JPMorgan S&P 500 Index (QDII) A", "摩根资产管理", "JPMorgan AM", QdiiCategory.SP500, QdiiQuotaStatus.OPEN, null, 1830, 2110, "SPX", "当前开放正常申购（无单日大额限制）", "Open for normal subscription without daily cap"),
            qdii("019305", "摩根标普500指数(QDII)C", "JPMorgan S&P 500 Index (QDII) C", "摩根资产管理", "JPMorgan AM", QdiiCategory.SP500, QdiiQuotaStatus.OPEN, null, 1805, 2085, "SPX", "当前开放正常申购", "Open for normal subscription"),
            qdii("017641", "摩根标普500指数(QDII)美元现汇", "JPMorgan S&P 500 Index (QDII) USD", "摩根资产管理", "JPMorgan AM", QdiiCategory.SP500, QdiiQuotaStatus.OPEN, null, 1790, 2060, "SPX", "美元份额开放申购", "USD share class open", currency = "USD"),
            qdii("096001", "大成标普500等权重指数(QDII)A", "Dacheng S&P 500 Equal Weight (QDII) A", "大成基金", "Dacheng Fund", QdiiCategory.SP500, QdiiQuotaStatus.LIMITED, 2_000_00L, 1420, 1680, "SPX", "单日单账户限额 2,000 元", "Daily cap CNY 2,000 per account"),
            qdii("018064", "华夏标普500ETF联接(QDII)A", "ChinaAMC S&P 500 ETF Feeder (QDII) A", "华夏基金", "ChinaAMC", QdiiCategory.SP500, QdiiQuotaStatus.LIMITED, 1_000_00L, 1848, 2135, "SPX", "单日单账户限额 1,000 元", "Daily cap CNY 1,000 per account"),
            qdii("018065", "华夏标普500ETF联接(QDII)C", "ChinaAMC S&P 500 ETF Feeder (QDII) C", "华夏基金", "ChinaAMC", QdiiCategory.SP500, QdiiQuotaStatus.LIMITED, 1_000_00L, 1822, 2105, "SPX", "单日单账户限额 1,000 元", "Daily cap CNY 1,000 per account"),
            qdii("007721", "天弘标普500发起(QDII-FOF)A", "TianHong S&P 500 (QDII-FOF) A", "天弘基金", "TianHong AM", QdiiCategory.SP500, QdiiQuotaStatus.LIMITED, 500_00L, 1815, 2095, "SPX", "单日单账户限额 500 元", "Daily cap CNY 500 per account"),
            qdii("017028", "南方标普500ETF联接(QDII)A", "China Southern S&P 500 Feeder (QDII) A", "南方基金", "China Southern AM", QdiiCategory.SP500, QdiiQuotaStatus.LIMITED, 1_000_00L, 1842, 2128, "SPX", "单日单账户限额 1,000 元", "Daily cap CNY 1,000 per account"),

            // --- TECH (12) ---
            qdii("017091", "景顺长城纳斯达克科技ETF联接(QDII)A", "Invesco Great Wall Nasdaq Tech Feeder (QDII) A", "景顺长城基金", "Invesco Great Wall", QdiiCategory.TECH, QdiiQuotaStatus.SUSPENDED, 0L, 3120, 3650, "NDX", "因 QDII 额度紧张暂停申购，场内溢价需注意风险", "Subscription suspended due to QDII quota; watch ETF premium risk"),
            qdii("017093", "景顺长城纳斯达克科技ETF联接(QDII)C", "Invesco Great Wall Nasdaq Tech Feeder (QDII) C", "景顺长城基金", "Invesco Great Wall", QdiiCategory.TECH, QdiiQuotaStatus.SUSPENDED, 0L, 3085, 3610, "NDX", "暂停申购，赎回正常", "Subscriptions paused; redemptions open"),
            qdii("019118", "景顺长城纳斯达克科技ETF联接(QDII)E", "Invesco Great Wall Nasdaq Tech Feeder (QDII) E", "景顺长城基金", "Invesco Great Wall", QdiiCategory.TECH, QdiiQuotaStatus.SUSPENDED, 0L, 3095, 3620, "NDX", "暂停申购，赎回正常", "Subscriptions paused; redemptions open"),
            qdii("161128", "易方达标普信息科技指数(QDII-LOF)A", "E Fund S&P Info Tech Index (QDII-LOF) A", "易方达基金", "E Fund", QdiiCategory.TECH, QdiiQuotaStatus.LIMITED, 200_00L, 2640, 3090, "NDX", "单日单账户限额 200 元", "Daily cap CNY 200 per account"),
            qdii("012868", "易方达标普信息科技指数(QDII-LOF)C", "E Fund S&P Info Tech Index (QDII-LOF) C", "易方达基金", "E Fund", QdiiCategory.TECH, QdiiQuotaStatus.LIMITED, 200_00L, 2610, 3055, "NDX", "单日单账户限额 200 元", "Daily cap CNY 200 per account"),
            qdii("012348", "天弘恒生科技指数(QDII)A", "TianHong Hang Seng Tech Index (QDII) A", "天弘基金", "TianHong AM", QdiiCategory.TECH, QdiiQuotaStatus.OPEN, null, 1620, 1940, "HSTECH", "港股通 / QDII 双通道，当前开放申购", "Open for subscription"),
            qdii("012349", "天弘恒生科技指数(QDII)C", "TianHong Hang Seng Tech Index (QDII) C", "天弘基金", "TianHong AM", QdiiCategory.TECH, QdiiQuotaStatus.OPEN, null, 1595, 1910, "HSTECH", "开放正常申购", "Open for subscription"),
            qdii("013402", "华夏恒生科技ETF联接(QDII)A", "ChinaAMC Hang Seng Tech Feeder (QDII) A", "华夏基金", "ChinaAMC", QdiiCategory.TECH, QdiiQuotaStatus.OPEN, null, 1635, 1960, "HSTECH", "开放正常申购", "Open for subscription"),
            qdii("018463", "南方恒生科技ETF联接(QDII)A", "China Southern Hang Seng Tech Feeder A", "南方基金", "China Southern AM", QdiiCategory.TECH, QdiiQuotaStatus.OPEN, null, 1610, 1930, "HSTECH", "开放正常申购", "Open for subscription"),
            qdii("006327", "易方达中证海外互联ETF联接(QDII)A", "E Fund China Overseas Internet Feeder A", "易方达基金", "E Fund", QdiiCategory.TECH, QdiiQuotaStatus.LIMITED, 5_000_00L, 1490, 1780, "HSTECH", "单日单账户限额 5,000 元", "Daily cap CNY 5,000 per account"),
            qdii("016495", "建信新兴市场优选混合(QDII)A", "CCB Principal Emerging Markets Select A", "建信基金", "CCB Principal", QdiiCategory.TECH, QdiiQuotaStatus.LIMITED, 1_000_00L, 2140, 2490, "NDX", "单日单账户限额 1,000 元", "Daily cap CNY 1,000 per account"),
            qdii("017630", "广发全球精选股票(QDII)A", "GF Global Select Equity (QDII) A", "广发基金", "GF Fund", QdiiCategory.TECH, QdiiQuotaStatus.LIMITED, 1_000_00L, 2410, 2860, "NDX", "单日单账户限额 1,000 元", "Daily cap CNY 1,000 per account"),

            // --- GLOBAL (8) ---
            qdii("016452", "南方全球精选配置股票(QDII)", "China Southern Global Select Equity (QDII)", "南方基金", "China Southern AM", QdiiCategory.GLOBAL, QdiiQuotaStatus.LIMITED, 10_000_00L, 1480, 1720, "SPX", "单日单账户限额 10,000 元", "Daily cap CNY 10,000 per account"),
            qdii("000043", "嘉实美国成长股票(QDII)", "Harvest US Growth Equity (QDII)", "嘉实基金", "Harvest Fund", QdiiCategory.GLOBAL, QdiiQuotaStatus.LIMITED, 1_000_00L, 2080, 2440, "SPX", "单日单账户限额 1,000 元", "Daily cap CNY 1,000 per account"),
            qdii("000044", "嘉实美国成长股票(QDII)美元现汇", "Harvest US Growth Equity (QDII) USD", "嘉实基金", "Harvest Fund", QdiiCategory.GLOBAL, QdiiQuotaStatus.LIMITED, 200_00L, 2040, 2390, "SPX", "美元份额单日限额 $200", "USD share daily cap $200", currency = "USD"),
            qdii("019448", "摩根日本精选股票(QDII)A", "JPMorgan Japan Select Equity (QDII) A", "摩根资产管理", "JPMorgan AM", QdiiCategory.GLOBAL, QdiiQuotaStatus.LIMITED, 5_000_00L, 1380, 1650, "N225", "单日单账户限额 5,000 元", "Daily cap CNY 5,000 per account"),
            qdii("007280", "华夏野村日经225ETF联接(QDII)A", "ChinaAMC Nomura Nikkei 225 Feeder A", "华夏基金", "ChinaAMC", QdiiCategory.GLOBAL, QdiiQuotaStatus.LIMITED, 2_000_00L, 1410, 1690, "N225", "单日单账户限额 2,000 元", "Daily cap CNY 2,000 per account"),
            qdii("016667", "华安法国CAC40ETF联接(QDII)A", "HuaAn France CAC40 ETF Feeder (QDII) A", "华安基金", "HuaAn Fund", QdiiCategory.GLOBAL, QdiiQuotaStatus.OPEN, null, 820, 1050, "SPX", "当前开放正常申购", "Open for normal subscription"),
            qdii("000614", "华安德国(DAX)ETF联接(QDII)A", "HuaAn Germany DAX ETF Feeder (QDII) A", "华安基金", "HuaAn Fund", QdiiCategory.GLOBAL, QdiiQuotaStatus.LIMITED, 5_000_00L, 1290, 1540, "SPX", "单日单账户限额 5,000 元", "Daily cap CNY 5,000 per account"),
            qdii("164824", "工银印度基金(QDII-LOF)A", "ICBC CS India Equity (QDII-LOF) A", "工银瑞信基金", "ICBC Credit Suisse", QdiiCategory.GLOBAL, QdiiQuotaStatus.LIMITED, 1_000_00L, 1180, 1460, "SPX", "单日单账户限额 1,000 元", "Daily cap CNY 1,000 per account"),

            // --- GOLD (2) ---
            qdii("161116", "易方达黄金主题(QDII-LOF)A", "E Fund Gold Theme (QDII-LOF) A", "易方达基金", "E Fund", QdiiCategory.GOLD, QdiiQuotaStatus.LIMITED, 5_000_00L, 2410, 2780, "GLD", "单日单账户限额 5,000 元", "Daily cap CNY 5,000 per account"),
            qdii("160719", "嘉实黄金(QDII-FOF-LOF)", "Harvest Gold (QDII-FOF-LOF)", "嘉实基金", "Harvest Fund", QdiiCategory.GOLD, QdiiQuotaStatus.LIMITED, 3_000_00L, 2360, 2720, "GLD", "单日单账户限额 3,000 元", "Daily cap CNY 3,000 per account"),
        )

        private fun qdii(
            code: String,
            nameZh: String,
            nameEn: String,
            companyZh: String,
            companyEn: String,
            category: QdiiCategory,
            status: QdiiQuotaStatus,
            @Suppress("UNUSED_PARAMETER") dailyLimitMinor: Long?,
            @Suppress("UNUSED_PARAMETER") ytdBps: Int,
            @Suppress("UNUSED_PARAMETER") oneYearBps: Int,
            proxySymbol: String,
            @Suppress("UNUSED_PARAMETER") noticeZh: String,
            @Suppress("UNUSED_PARAMETER") noticeEn: String,
            currency: String = "CNY",
        ): QdiiQuotaItem = QdiiQuotaItem(
            fundCode = code,
            fundName = nameZh,
            fundNameEn = nameEn,
            fundCompanyZh = companyZh,
            fundCompanyEn = companyEn,
            category = category,
            status = status,
            dailyLimitMinor = null,
            currency = currency,
            ytdReturnBps = null,
            oneYearReturnBps = null,
            limitChangedNoticeZh = "限额与业绩待联网核实",
            limitChangedNoticeEn = "Quota & return pending live verification",
            updatedDate = "",
            isLive = false,
            proxySymbol = proxySymbol,
            dataQuality = DataQuality.UNAVAILABLE,
            verifiedAtUtc = null,
            limitVerified = false,
            return1YVerified = false,
        )

        /** Representative flagship QDII codes across all 5 categories probed concurrently for live quota updates. */
        val DEFAULT_LIVE_PROBE_CODES: Set<String> = setOf(
            "016532", "270042", "040046", "050025", "019304",
            "017091", "161128", "012348", "016452", "161116",
            "019172", "017436",
        )

        /** 24 representative hot QDII funds for the expandable multi-session estimate leaderboard (G2). */
        val HOT_QDII_ESTIMATE_CODES: List<String> = listOf(
            "016532", "270042", "040046", "160213", "019547", "017436", "019172", "016055",
            "015299", "018043", "050025", "019304", "018064", "007721", "017028", "017091",
            "161128", "012348", "013402", "006327", "016452", "000043", "007280", "161116",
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
