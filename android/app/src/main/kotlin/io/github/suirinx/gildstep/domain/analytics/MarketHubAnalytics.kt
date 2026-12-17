package io.github.suirinx.gildstep.domain.analytics

import io.github.suirinx.gildstep.domain.money.MoneyMath
import java.time.DayOfWeek
import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneId
import java.time.ZonedDateTime
import kotlinx.serialization.Serializable

/**
 * Snapshot of a major global stock index including 52-week peak drawdown and live session state.
 */
@Serializable
data class MajorIndexSnapshot(
    val code: String,
    val nameZh: String,
    val nameEn: String,
    val market: String,
    /** Latest index level scaled by `PRICE_SCALE` (`1e6`). */
    val priceScaled: Long,
    /** Daily change in basis points (`+125 = +1.25%`). */
    val changeBps: Int,
    /** 52-week high index level scaled by `PRICE_SCALE` (`1e6`). */
    val peak52wScaled: Long,
    /**
     * Drawdown from 52-week peak in signed basis points (`<= 0`, e.g. `-1250` = `-12.50%` below peak;
     * `0` when at or above peak).
     */
    val drawdownFromPeakBps: Int,
    val isMarketOpen: Boolean,
    val sessionStatusZh: String,
    val sessionStatusEn: String,
    val isLive: Boolean = false,
    /** True only when [peak52wScaled] comes from a verified 52-week high rather than day high. */
    val peak52wVerified: Boolean = true,
)

/**
 * Exchange trading-hours and holiday status for `CN`, `HK`, `US`, `JP`, `KR`.
 */
@Serializable
data class MarketHolidayStatus(
    val market: String,
    val isOpenNow: Boolean,
    val statusLabelZh: String,
    val statusLabelEn: String,
    val nextEventHintZh: String,
    val nextEventHintEn: String,
)

/**
 * Category of upcoming market calendar event.
 */
@Serializable
enum class MarketCalendarEventKind {
    EARNINGS,
    DIVIDEND,
    MACRO,
    HOLIDAY,
}

/**
 * Global financial calendar item (earnings, dividends, macro releases, exchange holidays).
 */
@Serializable
data class MarketCalendarEvent(
    val id: String,
    val dateIso: String,
    val kind: MarketCalendarEventKind,
    val symbol: String? = null,
    val titleZh: String,
    val titleEn: String,
    val summaryZh: String,
    val summaryEn: String,
    val market: String,
    val verified: Boolean = true,
    val dataQuality: DataQuality = DataQuality.CONFIRMED,
    /** Exact timed event start timestamp in epoch millis (UTC) for system calendar export. */
    val startEpochMs: Long? = null,
    /** Exact timed event end timestamp in epoch millis (UTC) for system calendar export. */
    val endEpochMs: Long? = null,
    val timeLabelZh: String? = null,
    val timeLabelEn: String? = null,
    val sourceLabel: String = "",
)

/**
 * Calendar item annotated with direct-holding and look-through fund relevance for the "与我相关" toggle.
 */
@Serializable
data class MatchedCalendarEvent(
    val event: MarketCalendarEvent,
    val isDirectHolding: Boolean,
    val heldByFundNames: List<String>,
    val heldByFundCount: Int,
    val isRelevantToMe: Boolean = isDirectHolding || heldByFundCount > 0,
)

/**
 * Single rectangular tile for portfolio or market-sector treemap/heatmap visualization.
 * Uses pure text [monogram] (1–3 characters) and NEVER Emoji UI icons.
 */
@Serializable
data class HeatmapTile(
    val key: String,
    val symbol: String,
    val name: String,
    val sector: String,
    val market: String,
    val weightBps: Int,
    val changeBps: Int,
    val cumulativeReturnBps: Int? = null,
    val isLookthrough: Boolean,
    val monogram: String,
    val nameEn: String = "",
) {
    fun displayName(isZh: Boolean): String = if (isZh) name else nameEn.ifBlank {
        io.github.suirinx.gildstep.domain.money.UsStockNamePolicy.resolveCanonicalDisplayName(
            symbol = symbol,
            market = market,
            nameZh = name,
            nameEn = nameEn,
            localeIsZh = false,
        )
    }
}

/**
 * Public SEC Form 13F institutional holding disclosure summary.
 */
@Serializable
data class Institutional13FEntry(
    val id: String,
    val institutionNameZh: String,
    val institutionNameEn: String,
    val filingQuarter: String,
    val filingDate: String,
    val symbol: String,
    val companyName: String,
    val actionTag: HoldingChangeTag,
    val portfolioWeightBps: Int,
    val shareChangeBps: Int?,
    val summaryZh: String,
    val summaryEn: String,
    val sourceNote: String,
    val sourceNoteZh: String = "美国证监会 EDGAR 13F 季报",
) {
    fun displaySourceNote(isZh: Boolean): String = if (isZh) sourceNoteZh else sourceNote
}

/**
 * Public exchange, fund-manager, or regulatory disclosure entry.
 */
@Serializable
data class PublicDisclosureEntry(
    val id: String,
    val dateIso: String,
    val market: String,
    val symbol: String,
    val entityName: String,
    val entityNameEn: String = "",
    val categoryZh: String,
    val categoryEn: String,
    val titleZh: String,
    val titleEn: String,
    val summaryZh: String,
    val summaryEn: String,
    val sourceName: String,
    val sourceNameEn: String = "",
) {
    fun displayEntityName(isZh: Boolean): String =
        io.github.suirinx.gildstep.domain.money.UsStockNamePolicy.resolveCanonicalDisplayName(
            symbol = symbol,
            market = market,
            nameZh = entityName,
            nameEn = entityNameEn,
            localeIsZh = isZh,
        )

    fun displaySourceName(isZh: Boolean): String =
        if (isZh) sourceName else sourceNameEn.ifBlank { "Public Regulatory Filing" }
}

/**
 * Pure deterministic analytics & curated public reference models for the Market Hub (C04 + C11 + 13F/Disclosures).
 */
object MarketHubAnalytics {

    val SUPPORTED_EXCHANGE_MARKETS: List<String> = listOf("CN", "HK", "US", "JP", "KR")

    /** Representative public statutory exchange holiday dates (ISO `YYYY-MM-DD`). */
    val DEFAULT_EXCHANGE_HOLIDAYS: Map<String, Set<String>> = mapOf(
        "CN" to setOf(
            "2026-01-01", "2026-02-17", "2026-02-18", "2026-02-19", "2026-02-20", "2026-02-23",
            "2026-04-06", "2026-05-01", "2026-06-19", "2026-09-25",
            "2026-10-01", "2026-10-02", "2026-10-05", "2026-10-06", "2026-10-07",
            "2027-01-01",
        ),
        "HK" to setOf(
            "2026-01-01", "2026-02-17", "2026-02-18", "2026-02-19", "2026-04-03", "2026-04-06",
            "2026-05-01", "2026-07-01", "2026-10-01", "2026-12-25", "2027-01-01",
        ),
        "US" to setOf(
            "2026-01-01", "2026-01-19", "2026-02-16", "2026-04-03", "2026-05-25",
            "2026-06-19", "2026-07-03", "2026-09-07", "2026-11-26", "2026-12-25",
            "2027-01-01",
        ),
        "JP" to setOf(
            "2026-01-01", "2026-01-02", "2026-01-12", "2026-02-11", "2026-02-23",
            "2026-03-20", "2026-04-29", "2026-05-04", "2026-05-05", "2026-05-06",
            "2026-07-20", "2026-09-21", "2026-11-03", "2026-11-23", "2026-12-31",
            "2027-01-01",
        ),
        "KR" to setOf(
            "2026-01-01", "2026-02-16", "2026-02-17", "2026-02-18", "2026-03-02",
            "2026-05-01", "2026-05-05", "2026-08-17", "2026-09-24", "2026-09-25",
            "2026-10-09", "2026-12-25", "2026-12-31", "2027-01-01",
        ),
    )

    /**
     * Computes signed drawdown from 52-week peak in basis points (`<= 0`).
     *
     * Examples:
     * - `currentScaled = 80_000_000`, `peakScaled = 100_000_000` -> `-2000` (`-20.00%`)
     * - `currentScaled >= peakScaled` -> `0`
     */
    fun computeDrawdownFromPeakBps(currentScaled: Long, peakScaled: Long): Int {
        if (peakScaled <= 0L || currentScaled <= 0L || currentScaled >= peakScaled) return 0
        return MoneyMath.mulDivHalfEven(
            currentScaled - peakScaled,
            MoneyMath.BPS_SCALE,
            peakScaled,
        ).toInt().coerceIn(-MoneyMath.BPS_SCALE.toInt(), 0)
    }

    /**
     * Evaluates live exchange session & holiday status for `CN`, `HK`, `US`, `JP`, or `KR`
     * using exchange-local `ZonedDateTime`, trading schedules, weekends, and holiday calendar.
     */
    fun evaluateMarketStatus(
        market: String,
        nowUtc: Instant = Instant.now(),
        holidayDatesByMarket: Map<String, Set<String>> = DEFAULT_EXCHANGE_HOLIDAYS,
    ): MarketHolidayStatus {
        val norm = normalizeExchangeMarket(market)
        val zone = exchangeZoneId(norm)
        return evaluateMarketStatusAt(norm, nowUtc.atZone(zone), holidayDatesByMarket)
    }

    fun evaluateAllMarketStatuses(
        nowUtc: Instant = Instant.now(),
        holidayDatesByMarket: Map<String, Set<String>> = DEFAULT_EXCHANGE_HOLIDAYS,
    ): List<MarketHolidayStatus> = SUPPORTED_EXCHANGE_MARKETS.map { m ->
        evaluateMarketStatus(m, nowUtc, holidayDatesByMarket)
    }

    fun evaluateMarketStatusAt(
        market: String,
        localZdt: ZonedDateTime,
        holidayDatesByMarket: Map<String, Set<String>> = DEFAULT_EXCHANGE_HOLIDAYS,
    ): MarketHolidayStatus {
        val norm = normalizeExchangeMarket(market)
        val dateIso = localZdt.toLocalDate().toString()
        val dow = localZdt.dayOfWeek
        val time = localZdt.toLocalTime()
        val holidays = holidayDatesByMarket[norm].orEmpty()

        if (dow == DayOfWeek.SATURDAY || dow == DayOfWeek.SUNDAY) {
            return MarketHolidayStatus(
                market = norm,
                isOpenNow = false,
                statusLabelZh = "周末休市",
                statusLabelEn = "Weekend Closed",
                nextEventHintZh = "下一交易日开盘：周一 ${defaultOpenTimeLabel(norm)}",
                nextEventHintEn = "Next open: Mon ${defaultOpenTimeLabel(norm)} local",
            )
        }

        if (dateIso in holidays) {
            return MarketHolidayStatus(
                market = norm,
                isOpenNow = false,
                statusLabelZh = "节假日休市",
                statusLabelEn = "Holiday Closed",
                nextEventHintZh = "法定节假日休市，顺延至下一交易日 ${defaultOpenTimeLabel(norm)}",
                nextEventHintEn = "Exchange holiday; resumes next trading day ${defaultOpenTimeLabel(norm)} local",
            )
        }

        return when (norm) {
            "CN" -> when {
                time < LocalTime.of(9, 30) -> MarketHolidayStatus(
                    market = "CN",
                    isOpenNow = false,
                    statusLabelZh = "盘前待开盘",
                    statusLabelEn = "Pre-Open",
                    nextEventHintZh = "今日 09:30 开盘（北京时间）",
                    nextEventHintEn = "Opens 09:30 CST",
                )
                time < LocalTime.of(11, 30) -> MarketHolidayStatus(
                    market = "CN",
                    isOpenNow = true,
                    statusLabelZh = "交易中",
                    statusLabelEn = "Market Open",
                    nextEventHintZh = "11:30 午间休市",
                    nextEventHintEn = "Midday break at 11:30 CST",
                )
                time < LocalTime.of(13, 0) -> MarketHolidayStatus(
                    market = "CN",
                    isOpenNow = false,
                    statusLabelZh = "午间休市",
                    statusLabelEn = "Midday Break",
                    nextEventHintZh = "13:00 午盘复市",
                    nextEventHintEn = "Resumes 13:00 CST",
                )
                time < LocalTime.of(15, 0) -> MarketHolidayStatus(
                    market = "CN",
                    isOpenNow = true,
                    statusLabelZh = "交易中",
                    statusLabelEn = "Market Open",
                    nextEventHintZh = "15:00 收盘",
                    nextEventHintEn = "Closes 15:00 CST",
                )
                else -> MarketHolidayStatus(
                    market = "CN",
                    isOpenNow = false,
                    statusLabelZh = "已收盘",
                    statusLabelEn = "Closed",
                    nextEventHintZh = "下一交易日 09:30 开盘",
                    nextEventHintEn = "Next open 09:30 CST",
                )
            }

            "HK" -> when {
                time < LocalTime.of(9, 30) -> MarketHolidayStatus(
                    market = "HK",
                    isOpenNow = false,
                    statusLabelZh = "盘前竞价",
                    statusLabelEn = "Pre-Open",
                    nextEventHintZh = "今日 09:30 开盘（香港时间）",
                    nextEventHintEn = "Opens 09:30 HKT",
                )
                time < LocalTime.of(12, 0) -> MarketHolidayStatus(
                    market = "HK",
                    isOpenNow = true,
                    statusLabelZh = "交易中",
                    statusLabelEn = "Market Open",
                    nextEventHintZh = "12:00 午间休市",
                    nextEventHintEn = "Midday break at 12:00 HKT",
                )
                time < LocalTime.of(13, 0) -> MarketHolidayStatus(
                    market = "HK",
                    isOpenNow = false,
                    statusLabelZh = "午间休市",
                    statusLabelEn = "Midday Break",
                    nextEventHintZh = "13:00 午盘复市",
                    nextEventHintEn = "Resumes 13:00 HKT",
                )
                time < LocalTime.of(16, 0) -> MarketHolidayStatus(
                    market = "HK",
                    isOpenNow = true,
                    statusLabelZh = "交易中",
                    statusLabelEn = "Market Open",
                    nextEventHintZh = "16:00 收盘",
                    nextEventHintEn = "Closes 16:00 HKT",
                )
                else -> MarketHolidayStatus(
                    market = "HK",
                    isOpenNow = false,
                    statusLabelZh = "已收盘",
                    statusLabelEn = "Closed",
                    nextEventHintZh = "下一交易日 09:30 开盘",
                    nextEventHintEn = "Next open 09:30 HKT",
                )
            }

            "US" -> when {
                time >= LocalTime.of(9, 30) && time < LocalTime.of(16, 0) -> MarketHolidayStatus(
                    market = "US",
                    isOpenNow = true,
                    statusLabelZh = "美股交易中",
                    statusLabelEn = "Regular Session",
                    nextEventHintZh = "美东 16:00 收盘",
                    nextEventHintEn = "Closes 16:00 ET",
                )
                time >= LocalTime.of(4, 0) && time < LocalTime.of(9, 30) -> MarketHolidayStatus(
                    market = "US",
                    isOpenNow = false,
                    statusLabelZh = "美股盘前",
                    statusLabelEn = "Pre-Market",
                    nextEventHintZh = "美东 09:30 正式开盘",
                    nextEventHintEn = "Regular open 09:30 ET",
                )
                time >= LocalTime.of(16, 0) && time < LocalTime.of(20, 0) -> MarketHolidayStatus(
                    market = "US",
                    isOpenNow = false,
                    statusLabelZh = "美股盘后",
                    statusLabelEn = "After-Hours",
                    nextEventHintZh = "美东 20:00 盘后结束",
                    nextEventHintEn = "After-hours ends 20:00 ET",
                )
                else -> MarketHolidayStatus(
                    market = "US",
                    isOpenNow = false,
                    statusLabelZh = "已休市",
                    statusLabelEn = "Closed",
                    nextEventHintZh = "下一交易日美东 09:30 开盘",
                    nextEventHintEn = "Next open 09:30 ET",
                )
            }

            "JP" -> when {
                time < LocalTime.of(9, 0) -> MarketHolidayStatus(
                    market = "JP",
                    isOpenNow = false,
                    statusLabelZh = "盘前待开盘",
                    statusLabelEn = "Pre-Open",
                    nextEventHintZh = "东京时间 09:00 开盘",
                    nextEventHintEn = "Opens 09:00 JST",
                )
                time < LocalTime.of(11, 30) -> MarketHolidayStatus(
                    market = "JP",
                    isOpenNow = true,
                    statusLabelZh = "交易中",
                    statusLabelEn = "Market Open",
                    nextEventHintZh = "东京时间 11:30 午休",
                    nextEventHintEn = "Midday break 11:30 JST",
                )
                time < LocalTime.of(12, 30) -> MarketHolidayStatus(
                    market = "JP",
                    isOpenNow = false,
                    statusLabelZh = "午间休市",
                    statusLabelEn = "Midday Break",
                    nextEventHintZh = "东京时间 12:30 复市",
                    nextEventHintEn = "Resumes 12:30 JST",
                )
                time < LocalTime.of(15, 30) -> MarketHolidayStatus(
                    market = "JP",
                    isOpenNow = true,
                    statusLabelZh = "交易中",
                    statusLabelEn = "Market Open",
                    nextEventHintZh = "东京时间 15:30 收盘",
                    nextEventHintEn = "Closes 15:30 JST",
                )
                else -> MarketHolidayStatus(
                    market = "JP",
                    isOpenNow = false,
                    statusLabelZh = "已收盘",
                    statusLabelEn = "Closed",
                    nextEventHintZh = "下一交易日东京时间 09:00 开盘",
                    nextEventHintEn = "Next open 09:00 JST",
                )
            }

            else -> when { // KR
                time < LocalTime.of(9, 0) -> MarketHolidayStatus(
                    market = "KR",
                    isOpenNow = false,
                    statusLabelZh = "盘前待开盘",
                    statusLabelEn = "Pre-Open",
                    nextEventHintZh = "首尔时间 09:00 开盘",
                    nextEventHintEn = "Opens 09:00 KST",
                )
                time < LocalTime.of(15, 30) -> MarketHolidayStatus(
                    market = "KR",
                    isOpenNow = true,
                    statusLabelZh = "交易中",
                    statusLabelEn = "Market Open",
                    nextEventHintZh = "首尔时间 15:30 收盘",
                    nextEventHintEn = "Closes 15:30 KST",
                )
                else -> MarketHolidayStatus(
                    market = "KR",
                    isOpenNow = false,
                    statusLabelZh = "已收盘",
                    statusLabelEn = "Closed",
                    nextEventHintZh = "下一交易日首尔时间 09:00 开盘",
                    nextEventHintEn = "Next open 09:00 KST",
                )
            }
        }
    }

    /**
     * Matches global calendar events against both direct portfolio holdings AND fund Top-10 look-through
     * disclosures to power the **"与我相关"** toggle (e.g. showing that an NVDA earnings call affects
     * 3 of the user's held QDII/tech funds).
     */
    fun matchCalendarToPortfolio(
        events: List<MarketCalendarEvent>,
        directHoldingSymbols: Collection<String>,
        fundDisclosures: List<FundDisclosureProfile>,
        onlyRelevant: Boolean = false,
    ): List<MatchedCalendarEvent> {
        val directSet = directHoldingSymbols
            .map { FundLookthroughAndOverlapEngine.normalizeSymbolKey(it) }
            .filter { it.isNotEmpty() }
            .toSet()

        // Reverse index: normalized stock symbol -> linked fund names holding it
        val stockToFunds = linkedMapOf<String, LinkedHashSet<String>>()
        for (fund in fundDisclosures) {
            val fundLabel = fund.fundName.ifBlank { fund.fundSymbol }
            for (pos in fund.holdings) {
                if (pos.weightBps <= 0 || pos.changeTag == HoldingChangeTag.EXITED) continue
                val normStock = FundLookthroughAndOverlapEngine.normalizeSymbolKey(pos.symbol, pos.market)
                if (normStock.isNotEmpty()) {
                    stockToFunds.getOrPut(normStock) { linkedSetOf() }.add(fundLabel)
                }
            }
            // Also match events directly targeting the fund symbol itself (e.g. fund dividend)
            val normFundSym = FundLookthroughAndOverlapEngine.normalizeSymbolKey(fund.fundSymbol)
            if (normFundSym.isNotEmpty()) {
                stockToFunds.getOrPut(normFundSym) { linkedSetOf() }.add(fundLabel)
            }
        }

        val matched = events.map { event ->
            val rawSym = event.symbol
            if (rawSym.isNullOrBlank()) {
                MatchedCalendarEvent(
                    event = event,
                    isDirectHolding = false,
                    heldByFundNames = emptyList(),
                    heldByFundCount = 0,
                    isRelevantToMe = false,
                )
            } else {
                val normEventSym = FundLookthroughAndOverlapEngine.normalizeSymbolKey(rawSym, event.market)
                val isDirect = normEventSym in directSet
                val fundsHolding = stockToFunds[normEventSym]?.toList().orEmpty()
                MatchedCalendarEvent(
                    event = event,
                    isDirectHolding = isDirect,
                    heldByFundNames = fundsHolding,
                    heldByFundCount = fundsHolding.size,
                    isRelevantToMe = isDirect || fundsHolding.isNotEmpty(),
                )
            }
        }

        val filtered = if (onlyRelevant) matched.filter { it.isRelevantToMe } else matched
        return filtered.sortedWith(
            compareBy<MatchedCalendarEvent> { it.event.dateIso }
                .thenByDescending { it.isRelevantToMe }
                .thenByDescending { it.heldByFundCount },
        )
    }

    /**
     * Builds portfolio heatmap tiles from either direct holdings or recursive look-through exposures.
     */
    fun buildPortfolioHeatmap(
        directHoldings: List<DirectHoldingInput>,
        lookthroughResult: RecursiveLookthroughResult? = null,
        useLookthrough: Boolean = false,
    ): List<HeatmapTile> {
        if (useLookthrough && lookthroughResult != null && lookthroughResult.exposures.isNotEmpty()) {
            return lookthroughResult.exposures
                .filter { it.portfolioWeightBps > 0 }
                .sortedByDescending { it.portfolioWeightBps }
                .map { exp ->
                    HeatmapTile(
                        key = "lt:${exp.market}:${exp.symbol}",
                        symbol = exp.symbol,
                        name = exp.name,
                        sector = exp.sector,
                        market = exp.market,
                        weightBps = exp.portfolioWeightBps,
                        changeBps = exp.liveChangeBps ?: 0,
                        cumulativeReturnBps = null,
                        isLookthrough = true,
                        monogram = buildMonogram(exp.symbol, exp.name),
                    )
                }
        }

        val positive = directHoldings.filter { it.marketValueBaseMinor > 0L }
        val total = positive.sumOf { it.marketValueBaseMinor }
        if (total <= 0L) return emptyList()

        return positive
            .sortedByDescending { it.marketValueBaseMinor }
            .map { h ->
                val wBps = MoneyMath.mulDivHalfEven(
                    h.marketValueBaseMinor,
                    MoneyMath.BPS_SCALE,
                    total,
                ).toInt().coerceIn(0, MoneyMath.BPS_SCALE.toInt())
                HeatmapTile(
                    key = "direct:${h.market}:${h.symbol}",
                    symbol = h.symbol,
                    name = h.name,
                    sector = FundLookthroughAndOverlapEngine.normalizeSectorKey(h.sector),
                    market = h.market,
                    weightBps = wBps,
                    changeBps = h.liveChangeBps ?: 0,
                    cumulativeReturnBps = h.cumulativeReturnBps,
                    isLookthrough = false,
                    monogram = buildMonogram(h.symbol, h.name),
                )
            }
    }

    /**
     * Builds market-wide sector heatmap tiles strictly from live tiles (ZERO hardcoded fake sector moves!).
     * Returns empty list when no live sector tiles are available yet.
     */
    fun buildMarketSectorHeatmap(
        customTiles: List<HeatmapTile>? = null,
    ): List<HeatmapTile> {
        if (!customTiles.isNullOrEmpty()) {
            return customTiles.sortedByDescending { it.weightBps }
        }
        return emptyList()
    }

    /**
     * Aggregates REAL live US heatmap tiles into sector-level [HeatmapTile] summaries (zero fabricated moves!).
     */
    fun buildSectorHeatmapFromUsTiles(
        usTiles: List<UsHeatmapQuoteTile>,
        isZh: Boolean = true,
    ): List<HeatmapTile> {
        val liveTiles = usTiles.filter { it.isLive }
        if (liveTiles.isEmpty()) return emptyList()
        val grouped = liveTiles.groupBy { it.category }
        val totalWeight = grouped.values.sumOf { list -> list.sumOf { it.weightBps.coerceAtLeast(1) } }.coerceAtLeast(1)
        return grouped.map { (cat, list) ->
            val catWeight = list.sumOf { it.weightBps.coerceAtLeast(1) }
            val wBps = ((catWeight.toDouble() / totalWeight.toDouble()) * 10_000.0).toInt().coerceIn(100, 10_000)
            val avgChange = list.map { it.changeBps }.average().toInt()
            val leader = list.maxByOrNull { it.weightBps } ?: list.first()
            HeatmapTile(
                key = "sec:${cat.id}",
                symbol = leader.symbol,
                name = cat.labelZh,
                sector = cat.id.uppercase(),
                market = "US",
                weightBps = wBps,
                changeBps = avgChange,
                cumulativeReturnBps = null,
                isLookthrough = false,
                monogram = leader.monogram.take(3),
                nameEn = cat.labelEn,
            )
        }.sortedByDescending { it.weightBps }
    }

    /**
     * Official published Federal Reserve FOMC scheduled policy decision dates (fixed official calendar,
     * 14:00 America/New_York). NEVER generated via `today + N` offsets (P0-03).
     */
    val OFFICIAL_FOMC_DECISION_DATES: List<String> = listOf(
        "2026-01-28", "2026-03-18", "2026-04-29", "2026-06-17",
        "2026-07-29", "2026-09-16", "2026-10-28", "2026-12-09",
        "2027-01-27", "2027-03-17", "2027-04-28", "2027-06-09",
        "2027-07-28", "2027-09-22", "2027-10-27", "2027-12-08",
    )

    /**
     * Official scheduled statutory exchange holidays & Federal Reserve FOMC dates around [referenceDate].
     *
     * P0-03 Honesty Redline:
     * - ZERO fabricated `referenceDate.plusDays(N)` earnings, dividend, or macro events!
     * - Every event returned here carries a fixed official published date, real session start/end
     *   timestamps (`startEpochMs`/`endEpochMs`), and `verified = true`.
     * - Company earnings events come ONLY from live public feeds (`MarketRadarService.fetchRealMarketCalendarEvents`).
     */
    fun defaultCuratedCalendarEvents(
        referenceDate: LocalDate = LocalDate.now(),
    ): List<MarketCalendarEvent> {
        val windowStart = referenceDate.minusDays(7)
        val windowEnd = referenceDate.plusDays(90)
        val nyZone = ZoneId.of("America/New_York")
        val shZone = ZoneId.of("Asia/Shanghai")
        val events = mutableListOf<MarketCalendarEvent>()

        // 1. Official published Federal Reserve FOMC rate decisions (14:00–15:00 ET)
        for (iso in OFFICIAL_FOMC_DECISION_DATES) {
            val date = runCatching { LocalDate.parse(iso) }.getOrNull() ?: continue
            if (date.isBefore(windowStart) || date.isAfter(windowEnd)) continue
            val startEt = ZonedDateTime.of(date, LocalTime.of(14, 0), nyZone)
            val endEt = startEt.plusHours(1)
            val bjTime = startEt.withZoneSameInstant(shZone)
            val bjHour = "%02d:%02d".format(bjTime.hour, bjTime.minute)
            val bjDateStr = bjTime.toLocalDate().toString()
            events += MarketCalendarEvent(
                id = "cal-fomc-$iso",
                dateIso = iso,
                kind = MarketCalendarEventKind.MACRO,
                symbol = null,
                titleZh = "美联储 FOMC 利率决议公布",
                titleEn = "Federal Reserve FOMC Rate Decision",
                summaryZh = "美联储官方预定议息日，美东时间 14:00（北京时间 $bjDateStr $bjHour）公布利率决议声明。",
                summaryEn = "Scheduled Federal Reserve FOMC policy statement release at 14:00 ET.",
                market = "US",
                verified = true,
                dataQuality = DataQuality.CONFIRMED,
                startEpochMs = startEt.toInstant().toEpochMilli(),
                endEpochMs = endEt.toInstant().toEpochMilli(),
                timeLabelZh = "北京时间 $bjDateStr $bjHour",
                timeLabelEn = "14:00 ET",
                sourceLabel = "Federal Reserve",
            )
        }

        // 2. Statutory exchange holidays grouped by date across CN / HK / US / JP / KR
        val holidaysByDate = sortedMapOf<LocalDate, MutableList<String>>()
        for ((mkt, dates) in DEFAULT_EXCHANGE_HOLIDAYS) {
            for (iso in dates) {
                val d = runCatching { LocalDate.parse(iso) }.getOrNull() ?: continue
                if (d.isBefore(windowStart) || d.isAfter(windowEnd)) continue
                holidaysByDate.getOrPut(d) { mutableListOf() }.add(mkt)
            }
        }
        for ((date, markets) in holidaysByDate) {
            val iso = date.toString()
            val primaryMarket = markets.first()
            val mktListZh = markets.joinToString(" / ") {
                when (it) {
                    "CN" -> "A股"
                    "HK" -> "港股"
                    "US" -> "美股"
                    "JP" -> "日股"
                    "KR" -> "韩股"
                    else -> it
                }
            }
            val mktListEn = markets.joinToString(" / ")
            val zone = when (primaryMarket) {
                "US" -> nyZone
                "JP" -> ZoneId.of("Asia/Tokyo")
                "KR" -> ZoneId.of("Asia/Seoul")
                else -> shZone
            }
            val start = ZonedDateTime.of(date, LocalTime.of(9, 30), zone)
            val end = ZonedDateTime.of(date, LocalTime.of(16, 0), zone)
            events += MarketCalendarEvent(
                id = "cal-holiday-$iso-${markets.joinToString("_")}",
                dateIso = iso,
                kind = MarketCalendarEventKind.HOLIDAY,
                symbol = null,
                titleZh = "$mktListZh 法定节假日休市",
                titleEn = "$mktListEn Market Holiday (Closed)",
                summaryZh = "相关交易所全天休市，对应 QDII 申赎与官方净值公布相应顺延。",
                summaryEn = "Listed exchanges closed for statutory holiday; QDII NAV publication deferred accordingly.",
                market = primaryMarket,
                verified = true,
                dataQuality = DataQuality.CONFIRMED,
                startEpochMs = start.toInstant().toEpochMilli(),
                endEpochMs = end.toInstant().toEpochMilli(),
                timeLabelZh = "休市日",
                timeLabelEn = "Exchange Holiday",
                sourceLabel = "Exchange Holiday Calendar",
            )
        }

        return events.sortedBy { it.dateIso }
    }

    /**
     * Curated public SEC Form 13F institutional filing summaries (clean-room factual metadata).
     */
    fun defaultCurated13FEntries(): List<Institutional13FEntry> = listOf(
        Institutional13FEntry(
            id = "13f-brk-aapl",
            institutionNameZh = "伯克希尔·哈撒韦",
            institutionNameEn = "Berkshire Hathaway",
            filingQuarter = "2026Q3",
            filingDate = "2026-11-14",
            symbol = "AAPL",
            companyName = "Apple Inc.",
            actionTag = HoldingChangeTag.UNCHANGED,
            portfolioWeightBps = 2620,
            shareChangeBps = 0,
            summaryZh = "维持第一大美股公开持仓地位，现金及短期美债储备保持充裕。",
            summaryEn = "Maintained top public US equity holding alongside substantial Treasury bill liquidity.",
            sourceNote = "SEC EDGAR Form 13F",
        ),
        Institutional13FEntry(
            id = "13f-brk-oxy",
            institutionNameZh = "伯克希尔·哈撒韦",
            institutionNameEn = "Berkshire Hathaway",
            filingQuarter = "2026Q3",
            filingDate = "2026-11-14",
            symbol = "AMZN",
            companyName = "Amazon.com Inc.",
            actionTag = HoldingChangeTag.UNCHANGED,
            portfolioWeightBps = 75,
            shareChangeBps = 0,
            summaryZh = "持仓数量环比持平，核心权重仍集中于消费、金融与能源。",
            summaryEn = "Position unchanged quarter-over-quarter; core focus stays in consumer, financials, and energy.",
            sourceNote = "SEC EDGAR Form 13F",
        ),
        Institutional13FEntry(
            id = "13f-bridgewater-spy",
            institutionNameZh = "桥水基金",
            institutionNameEn = "Bridgewater Associates",
            filingQuarter = "2026Q3",
            filingDate = "2026-11-14",
            symbol = "SPY",
            companyName = "SPDR S&P 500 ETF Trust",
            actionTag = HoldingChangeTag.INCREASED,
            portfolioWeightBps = 540,
            shareChangeBps = 820,
            summaryZh = "增持美股宽基 ETF 并保持多元跨资产分散配置。",
            summaryEn = "Added broad US equity ETF exposure within a diversified multi-asset allocation.",
            sourceNote = "SEC EDGAR Form 13F",
        ),
        Institutional13FEntry(
            id = "13f-bg-nvda",
            institutionNameZh = "柏基投资",
            institutionNameEn = "Baillie Gifford",
            filingQuarter = "2026Q3",
            filingDate = "2026-11-13",
            symbol = "NVDA",
            companyName = "NVIDIA Corp.",
            actionTag = HoldingChangeTag.DECREASED,
            portfolioWeightBps = 480,
            shareChangeBps = -650,
            summaryZh = "在股价大幅上涨后适度再平衡减仓，仍位列前五大成长重仓。",
            summaryEn = "Trimmed modestly for risk rebalancing while keeping NVDA among top-five growth holdings.",
            sourceNote = "SEC EDGAR Form 13F",
        ),
        Institutional13FEntry(
            id = "13f-himalaya-googl",
            institutionNameZh = "喜马拉雅资本",
            institutionNameEn = "Himalaya Capital",
            filingQuarter = "2026Q3",
            filingDate = "2026-11-14",
            symbol = "GOOGL",
            companyName = "Alphabet Inc.",
            actionTag = HoldingChangeTag.UNCHANGED,
            portfolioWeightBps = 1850,
            shareChangeBps = 0,
            summaryZh = "长期集中持有核心科技与金融资产，组合换手率保持低位。",
            summaryEn = "Maintained concentrated long-term technology and financial holdings with low turnover.",
            sourceNote = "SEC EDGAR Form 13F",
        ),
        Institutional13FEntry(
            id = "13f-bg-tsm",
            institutionNameZh = "柏基投资",
            institutionNameEn = "Baillie Gifford",
            filingQuarter = "2026Q3",
            filingDate = "2026-11-13",
            symbol = "TSM",
            companyName = "Taiwan Semiconductor ADR",
            actionTag = HoldingChangeTag.NEW,
            portfolioWeightBps = 210,
            shareChangeBps = null,
            summaryZh = "新进先进制程代工龙头，强化全球半导体供应链配置。",
            summaryEn = "Initiated position in leading advanced-node foundry to strengthen semiconductor exposure.",
            sourceNote = "SEC EDGAR Form 13F",
        ),
    )

    /**
     * Curated public exchange & fund disclosure notices (clean-room factual announcements).
     */
    fun defaultCuratedDisclosures(): List<PublicDisclosureEntry> = listOf(
        PublicDisclosureEntry(
            id = "disc-qdii-016532",
            dateIso = "2026-12-15",
            market = "CN_OTC_FUND",
            symbol = "016532",
            entityName = "嘉实纳斯达克100ETF联接(QDII)A",
            entityNameEn = "Harvest Nasdaq-100 ETF Feeder (QDII) A",
            categoryZh = "QDII 限额公告",
            categoryEn = "QDII Quota Notice",
            titleZh = "关于调整单日单个基金账户申购限额的公告",
            titleEn = "Notice on Daily Subscription Limit Adjustment",
            summaryZh = "受外汇投资额度约束，单日单账户申购上限维持 500 元人民币，赎回业务正常办理。",
            summaryEn = "Daily subscription cap set at CNY 500 per account due to QDII foreign exchange quota; redemptions unaffected.",
            sourceName = "基金管理人公开公告",
            sourceNameEn = "Fund Manager Official Filing",
        ),
        PublicDisclosureEntry(
            id = "disc-q3-513100",
            dateIso = "2026-10-25",
            market = "CN_ETF",
            symbol = "513100",
            entityName = "国泰纳斯达克100ETF",
            entityNameEn = "Guotai Nasdaq-100 ETF",
            categoryZh = "季度持仓披露",
            categoryEn = "Quarterly Holdings",
            titleZh = "2026 年第三季度报告及前十大重仓披露",
            titleEn = "Q3 2026 Report & Top-10 Holdings Disclosure",
            summaryZh = "前十大重仓合计占比约 52.4%，NVIDIA Corp.、Apple Inc.、Microsoft Corp. 位列前三。",
            summaryEn = "Top-10 disclosed holdings represent ~52.4% of NAV, led by NVIDIA Corp., Apple Inc., and Microsoft Corp.",
            sourceName = "交易所公开信息披露",
            sourceNameEn = "Exchange Public Disclosure",
        ),
        PublicDisclosureEntry(
            id = "disc-hk-00700",
            dateIso = "2026-12-12",
            market = "HK",
            symbol = "00700",
            entityName = "腾讯控股",
            entityNameEn = "Tencent Holdings",
            categoryZh = "股份回购披露",
            categoryEn = "Share Buyback Filing",
            titleZh = "翌日披露报表：持续执行公开市场股份回购",
            titleEn = "Next Day Disclosure Return: Ongoing Open-Market Repurchase",
            summaryZh = "按香港联交所上市规则披露最新回购股份数量与注销进度。",
            summaryEn = "Published latest repurchased share count and cancellation status per HKEX Listing Rules.",
            sourceName = "港交所披露易",
            sourceNameEn = "HKEXnews Official Filing",
        ),
        PublicDisclosureEntry(
            id = "disc-cn-510300",
            dateIso = "2026-12-10",
            market = "CN_ETF",
            symbol = "510300",
            entityName = "华泰柏瑞沪深300ETF",
            entityNameEn = "Huatai-PineBridge CSI 300 ETF",
            categoryZh = "分红公告",
            categoryEn = "Distribution Notice",
            titleZh = "年度收益分配方案及除息日公告",
            titleEn = "Annual Cash Distribution & Ex-Dividend Notice",
            summaryZh = "依据基金合同收益分配条款实施现金分红，默认现金红利发放到位。",
            summaryEn = "Annual cash distribution declared under fund contract terms.",
            sourceName = "上交所公开公告",
            sourceNameEn = "Shanghai Stock Exchange Filing",
        ),
    )

    internal fun buildMonogram(symbol: String, name: String): String {
        val cleanSym = symbol.trim().uppercase()
        val lettersOnly = cleanSym.filter { it in 'A'..'Z' }
        if (lettersOnly.length >= 2) return lettersOnly.take(2)
        val trimmedName = name.trim()
        val firstHan = trimmedName.firstOrNull { Character.UnicodeScript.of(it.code) == Character.UnicodeScript.HAN }
        if (firstHan != null) return firstHan.toString()
        return cleanSym.take(2).ifEmpty { "GS" }
    }

    private fun normalizeExchangeMarket(market: String): String = when (market.trim().uppercase()) {
        "CN", "CN_A", "CN_ETF", "CN_OTC_FUND", "SH", "SZ", "BJ" -> "CN"
        "HK", "HKEX" -> "HK"
        "US", "NASDAQ", "NYSE" -> "US"
        "JP", "TSE" -> "JP"
        "KR", "KRX", "KOSDAQ" -> "KR"
        else -> "CN"
    }

    private fun exchangeZoneId(market: String): ZoneId = when (market) {
        "CN" -> ZoneId.of("Asia/Shanghai")
        "HK" -> ZoneId.of("Asia/Hong_Kong")
        "US" -> ZoneId.of("America/New_York")
        "JP" -> ZoneId.of("Asia/Tokyo")
        "KR" -> ZoneId.of("Asia/Seoul")
        else -> ZoneId.of("Asia/Shanghai")
    }

    private fun defaultOpenTimeLabel(market: String): String = when (market) {
        "CN", "HK", "US" -> "09:30"
        "JP", "KR" -> "09:00"
        else -> "09:30"
    }
}
