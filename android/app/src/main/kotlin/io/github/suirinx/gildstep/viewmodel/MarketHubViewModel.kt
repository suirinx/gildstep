package io.github.suirinx.gildstep.viewmodel

import androidx.compose.runtime.Immutable
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import io.github.suirinx.gildstep.market.MarketRadarService
import io.github.suirinx.gildstep.domain.analytics.CongressTradeDisclosure
import io.github.suirinx.gildstep.domain.analytics.CustomMultiFundOverlapResult
import io.github.suirinx.gildstep.domain.analytics.DataQuality
import io.github.suirinx.gildstep.domain.analytics.DcaBacktestEngine
import io.github.suirinx.gildstep.domain.analytics.DcaBacktestFrequency
import io.github.suirinx.gildstep.domain.analytics.DcaBacktestInput
import io.github.suirinx.gildstep.domain.analytics.DcaBacktestResult
import io.github.suirinx.gildstep.domain.analytics.DirectHoldingInput
import io.github.suirinx.gildstep.domain.analytics.DisclosedStockPosition
import io.github.suirinx.gildstep.domain.analytics.EstimateDeviationRecord
import io.github.suirinx.gildstep.domain.analytics.EstimateDeviationStats
import io.github.suirinx.gildstep.domain.analytics.EstimateVsOfficialTracker
import io.github.suirinx.gildstep.domain.analytics.FearGreedSnapshot
import io.github.suirinx.gildstep.domain.analytics.FundDiscoveryWizardEngine
import io.github.suirinx.gildstep.domain.analytics.FundDisclosureProfile
import io.github.suirinx.gildstep.domain.analytics.FundHoldingSet
import io.github.suirinx.gildstep.domain.analytics.FundLookthroughAndOverlapEngine
import io.github.suirinx.gildstep.domain.analytics.PortfolioCompositionEngine
import io.github.suirinx.gildstep.domain.analytics.HeatmapTile
import io.github.suirinx.gildstep.domain.analytics.HotConceptThemePerformance
import io.github.suirinx.gildstep.domain.analytics.InsiderForm4Disclosure
import io.github.suirinx.gildstep.domain.analytics.Institutional13FEntry
import io.github.suirinx.gildstep.domain.analytics.Institutional13FPosition
import io.github.suirinx.gildstep.domain.analytics.MajorIndexSnapshot
import io.github.suirinx.gildstep.domain.analytics.ManualFundDisclosureOverride
import io.github.suirinx.gildstep.domain.analytics.MarketHubAnalytics
import io.github.suirinx.gildstep.domain.analytics.MarketHolidayStatus
import io.github.suirinx.gildstep.domain.analytics.MarketRadarAnalytics
import io.github.suirinx.gildstep.domain.analytics.MatchedCalendarEvent
import io.github.suirinx.gildstep.domain.analytics.MonthlyReturnsMatrix
import io.github.suirinx.gildstep.domain.analytics.OfficialNavStatus
import io.github.suirinx.gildstep.domain.analytics.OverlapMatrixResult
import io.github.suirinx.gildstep.domain.analytics.PublicDisclosureEntry
import io.github.suirinx.gildstep.domain.analytics.QdiiEstimateInput
import io.github.suirinx.gildstep.domain.analytics.QdiiHoldingMeta
import io.github.suirinx.gildstep.domain.analytics.QdiiPortfolioEstimateSummary
import io.github.suirinx.gildstep.domain.analytics.QdiiReferenceEstimate
import io.github.suirinx.gildstep.domain.analytics.QdiiReferenceEstimator
import io.github.suirinx.gildstep.domain.analytics.RecursiveLookthroughResult
import io.github.suirinx.gildstep.domain.analytics.UsHeatmapCategory
import io.github.suirinx.gildstep.domain.analytics.UsHeatmapQuoteTile
import io.github.suirinx.gildstep.domain.analytics.UsHeatmapSessionMode
import io.github.suirinx.gildstep.domain.analytics.UsIndexFutureQuote
import io.github.suirinx.gildstep.domain.analytics.WeightedHoldingQuoteInput
import io.github.suirinx.gildstep.domain.ledger.LedgerEngine
import io.github.suirinx.gildstep.domain.money.MoneyMath
import io.github.suirinx.gildstep.domain.money.MoneyParseResult
import io.github.suirinx.gildstep.domain.money.UsStockNamePolicy
import io.github.suirinx.gildstep.market.FundTopHoldingsDisclosure
import io.github.suirinx.gildstep.market.PublicChartInterval
import io.github.suirinx.gildstep.market.PublicMarketChartSnapshot
import io.github.suirinx.gildstep.market.QdiiCategory
import io.github.suirinx.gildstep.market.QdiiQuotaAndDisclosureFetcher
import io.github.suirinx.gildstep.market.QdiiQuotaItem
import io.github.suirinx.gildstep.market.QdiiQuotaStatus
import io.github.suirinx.gildstep.market.SymbolSearchResult
import io.github.suirinx.gildstep.market.TranslatedNewsflashItem
import io.github.suirinx.gildstep.model.AppLocale
import io.github.suirinx.gildstep.model.PersistedValuationDeviation
import io.github.suirinx.gildstep.model.PortfolioScope
import io.github.suirinx.gildstep.ui.components.DcaPresetTarget
import java.time.Instant
import java.time.LocalDate
import java.util.concurrent.atomic.AtomicLong
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.FlowPreview
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.debounce
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

enum class MarketHubSection {
    INDICES_AND_HEATMAP,
    QUOTES_AND_KLINE,
    LIVE_NEWS,
    QDII_ESTIMATE_AND_QUOTA,
    FUND_OVERLAP_AND_DISCOVERY,
    DISCLOSURES_13F,
    CALENDAR,
    DCA_BACKTEST,
}

enum class DisclosureSubTab {
    INSTITUTIONAL_13F,
    CONGRESS,
    INSIDER_FORM4,
}

enum class CalendarCategoryFilter {
    RECENT_48H,
    MACRO_EVENTS,
    TOP_50_EARNINGS,
    ALL,
    EARNINGS,
}

@Immutable
data class MarketChartQuickTarget(
    val symbol: String,
    val nameZh: String,
    val nameEn: String,
    val market: String,
    val currency: String,
    val isHeld: Boolean = false,
) {
    fun displayName(isZh: Boolean): String = if (isZh) nameZh else nameEn
}

enum class HeatmapViewMode {
    PORTFOLIO_DIRECT,
    PORTFOLIO_LOOKTHROUGH,
    MARKET_SECTORS,
}

enum class HeatmapMetricMode {
    DAILY_CHANGE,
    CUMULATIVE_RETURN,
}

@Immutable
data class Top50EarningsCoverageSummary(
    val totalCount: Int,
    val coveredCount: Int,
    val pendingCount: Int,
    val failedCount: Int,
    val timedOutCount: Int,
    val referenceDateNyIso: String,
) {
    val isFullyCovered: Boolean
        get() = totalCount > 0 && failedCount == 0 && timedOutCount == 0 && (coveredCount + pendingCount) >= totalCount
}

@Immutable
data class MarketHubUiState(
    val isLoading: Boolean = true,
    val isRefreshing: Boolean = false,
    val isLoadingIndices: Boolean = false,
    val isLoadingHeatmap: Boolean = false,
    val isLoadingNews: Boolean = false,
    val isLoadingTop50Earnings: Boolean = false,
    val focusHotConcepts: Boolean = false,
    val baseCurrency: String = "CNY",
    val activeSection: MarketHubSection = MarketHubSection.INDICES_AND_HEATMAP,
    // C04: Major Indices + Drawdown + Holiday/Session Status
    val majorIndices: List<MajorIndexSnapshot> = emptyList(),
    val marketStatuses: List<MarketHolidayStatus> = emptyList(),
    // Heatmap
    val heatmapMode: HeatmapViewMode = HeatmapViewMode.PORTFOLIO_DIRECT,
    val heatmapMetric: HeatmapMetricMode = HeatmapMetricMode.DAILY_CHANGE,
    val heatmapTiles: List<HeatmapTile> = emptyList(),
    val lookthroughResult: RecursiveLookthroughResult? = null,
    // C01 + C07: Multi-session QDII Reference Estimate + Deviation Review
    val qdiiEstimateEnabled: Boolean = true,
    val qdiiEstimates: List<QdiiReferenceEstimate> = emptyList(),
    val qdiiDeviationStats: EstimateDeviationStats? = null,
    // C08: QDII Subscription Quota Board
    val qdiiQuotas: List<QdiiQuotaItem> = emptyList(),
    val selectedQdiiCategory: QdiiCategory? = null, // null = ALL
    val onlyMyQdiiHoldings: Boolean = false,
    val qdiiStatusFilter: QdiiQuotaStatus? = null,
    val heldFundCodes: Set<String> = emptySet(),
    val quotaAlertFundCodes: Set<String> = emptySet(),
    // C02 + C03 + C09: Fund Disclosures, Overlap Matrix, Discovery
    val fundDisclosures: List<FundTopHoldingsDisclosure> = emptyList(),
    val overlapMatrix: OverlapMatrixResult? = null,
    val selectedDiscoveryTheme: String = "nasdaq100",
    val discoveryCompanyQuery: String = "",
    val discoveredFunds: List<SymbolSearchResult> = emptyList(),
    // 13F & Public Disclosures
    val institutional13F: List<Institutional13FEntry> = emptyList(),
    val publicDisclosures: List<PublicDisclosureEntry> = emptyList(),
    // C11 + Round 7.3: Market Calendar with "与我相关" & US Top 50 Next Earnings (NY Timezone + Honest Coverage)
    val onlyRelevantCalendar: Boolean = false,
    val calendarEvents: List<MatchedCalendarEvent> = emptyList(),
    val top50EarningsEvents: List<MatchedCalendarEvent> = emptyList(),
    val top50EarningsCoverage: Top50EarningsCoverageSummary? = null,
    // T24: 3-Layer Bidirectional Real-Time Translated Newsflashes
    val realtimeTranslationEnabled: Boolean = true,
    val newsflashes: List<TranslatedNewsflashItem> = emptyList(),
    val expandedOriginalNewsIds: Set<String> = emptySet(),
    // Round 3 Task 2: Free Public-Source Quotes & Multi-Timeframe K-Line
    val chartSymbol: String = "000300.SH",
    val chartDisplayNameZh: String = "沪深300",
    val chartDisplayNameEn: String = "CSI 300",
    val chartMarket: String = "CN_A",
    val chartCurrency: String = "CNY",
    val chartInterval: PublicChartInterval = PublicChartInterval.D1,
    val chartSnapshot: PublicMarketChartSnapshot? = null,
    val isLoadingChart: Boolean = false,
    val chartError: String? = null,
    val chartSearchQuery: String = "",
    val chartSearchResults: List<SymbolSearchResult> = emptyList(),
    val isSearchingChartSymbols: Boolean = false,
    val quickChartTargets: List<MarketChartQuickTarget> = DEFAULT_CHART_TARGETS,
    // Round 4 G1/G3/G4/G5: US Futures Reference, Fear & Greed, 80+ US Heatmap, 10 Hot Concepts, Monthly Matrix
    val usIndexFutures: List<UsIndexFutureQuote> = emptyList(),
    val fearGreed: FearGreedSnapshot? = null,
    val usHeatmapTiles: List<UsHeatmapQuoteTile> = emptyList(),
    val selectedUsHeatmapCategory: UsHeatmapCategory? = null,
    val usHeatmapSessionMode: UsHeatmapSessionMode = UsHeatmapSessionMode.CURRENT,
    val hotConceptThemes: List<HotConceptThemePerformance> = emptyList(),
    val selectedMonthlyMatrixSymbol: String = "NDX",
    val monthlyReturnsMatrixBySymbol: Map<String, MonthlyReturnsMatrix> = emptyMap(),
    // Round 4 G2: QDII 3-State Portfolio Summary + Bias Calibration + 24 Hot QDII Leaderboard
    val qdiiPortfolioSummary: QdiiPortfolioEstimateSummary? = null,
    val qdiiBiasCalibrationEnabled: Boolean = false,
    val hotQdiiEstimates: List<QdiiReferenceEstimate> = emptyList(),
    // Round 4 G8: Custom Multi-Fund Overlap Selector & Manual Disclosure Calibration
    val selectedOverlapFundCodes: Set<String> = setOf("016532", "513100"),
    val customOverlapResult: CustomMultiFundOverlapResult? = null,
    val manualFundOverrides: Map<String, ManualFundDisclosureOverride> = emptyMap(),
    // Round 4 G6: Unified 13F, Congress & Form 4 Disclosures + Relevance Filter
    val activeDisclosureSubTab: DisclosureSubTab = DisclosureSubTab.INSTITUTIONAL_13F,
    val onlyRelevantDisclosures: Boolean = false,
    val institutional13FPositions: List<Institutional13FPosition> = emptyList(),
    val congressTrades: List<CongressTradeDisclosure> = emptyList(),
    val insiderForm4Disclosures: List<InsiderForm4Disclosure> = emptyList(),
    val portfolioRelevantSymbols: Set<String> = emptySet(),
    // Round 4 G9 + Round 7: Calendar Filters (default 48h Recent) + Native DCA Backtest Workbench
    val calendarCategoryFilter: CalendarCategoryFilter = CalendarCategoryFilter.RECENT_48H,
    val calendarOnlyTodayOrUpcoming: Boolean = false,
    val dcaSymbol: String = "QQQ",
    val dcaMarket: String = "US",
    val dcaCurrency: String = "USD",
    val dcaInitialLumpSumText: String = "0",
    val dcaPeriodicAmountText: String = "1000",
    val dcaFrequency: DcaBacktestFrequency = DcaBacktestFrequency.MONTHLY,
    val dcaWindowYears: Int = 3,
    val dcaResult: DcaBacktestResult? = null,
    val dcaSourceLabelZh: String = "",
    val dcaSourceLabelEn: String = "",
    val dcaErrorZh: String? = null,
    val dcaErrorEn: String? = null,
    // Round 5 Batch 3: Real Persisted Valuation Deviations, Per-Fund Calibration & Portfolio Composition
    val persistedDeviations: List<PersistedValuationDeviation> = emptyList(),
    val calibratedFundCodes: Set<String> = emptySet(),
    val portfolioComposition: PortfolioCompositionEngine.PortfolioCompositionSnapshot? = null,
    val isRunningDcaBacktest: Boolean = false,
) {
    companion object {
        val DEFAULT_CHART_TARGETS: List<MarketChartQuickTarget> = listOf(
            MarketChartQuickTarget("NVDA", "NVIDIA Corp.", "NVIDIA Corp.", "US", "USD"),
            MarketChartQuickTarget("AAPL", "Apple Inc.", "Apple Inc.", "US", "USD"),
            MarketChartQuickTarget("600519", "贵州茅台", "Kweichow Moutai", "CN_A", "CNY"),
            MarketChartQuickTarget("510300", "沪深300ETF", "CSI 300 ETF", "CN_ETF", "CNY"),
            MarketChartQuickTarget("00700", "腾讯控股", "Tencent Holdings", "HK", "HKD"),
            MarketChartQuickTarget("000300.SH", "沪深300", "CSI 300", "CN_A", "CNY"),
            MarketChartQuickTarget("SPX", "标普500", "S&P 500", "US", "USD"),
            MarketChartQuickTarget("NDX", "纳斯达克100", "Nasdaq-100", "US", "USD"),
        )
    }
}

/**
 * Task-scoped ViewModel for the Wave C **行情与研究 (Market Hub)**:
 * - C04: 11 Major Indices + 52W Peak Drawdown + Exchange Holiday/Session Status + Portfolio/Sector Heatmap
 * - Round 3: Free Public-Source Live Quotes & Multi-Timeframe K-Line (`QUOTES_AND_KLINE`) outside Broker Connect
 * - C01+C07: Multi-Session QDII Reference Valuation (strictly isolated `isOfficialNav = false`) + Deviation Review
 * - C08: QDII Subscription Quota & Purchase Limit Board
 * - C02+C03+C09: Top-10 Disclosures with QoQ Diff + Recursive Look-Through + Multi-Fund Overlap + Fund Discovery
 * - Institutional 13F & Public Disclosures + C11 Market Calendar with "与我相关" & system calendar export
 */
@OptIn(FlowPreview::class)
class MarketHubViewModel(
    private val container: GildstepAppContainer,
) : ViewModel() {

    private val _uiState = MutableStateFlow(MarketHubUiState())
    val uiState: StateFlow<MarketHubUiState> = _uiState.asStateFlow()

    private val trigger = MutableStateFlow(0L)
    private val chartSearchFlow = MutableStateFlow("")
    private val chartLoadSeq = AtomicLong(0L)
    private val dcaRunSeq = AtomicLong(0L)
    private var lastQdiiHoldingMeta: List<QdiiHoldingMeta> = emptyList()

    init {
        viewModelScope.launch {
            combine(
                container.ledgerRevision,
                container.marketRevision,
                container.preferencesRevision,
                trigger,
            ) { l, m, p, t -> l + m + p + t }.collectLatest {
                recompute(allowOnline = false)
            }
        }
        viewModelScope.launch {
            chartSearchFlow
                .debounce(200L)
                .collectLatest { query ->
                    runOnlineChartSymbolSearch(query)
                }
        }
        // Trigger a non-blocking live refresh once after initial offline-first snapshot paints!
        refreshLive()
    }

    fun selectSection(section: MarketHubSection) {
        _uiState.update {
            it.copy(
                activeSection = section,
                focusHotConcepts = if (section != MarketHubSection.INDICES_AND_HEATMAP) false else it.focusHotConcepts,
            )
        }
        if (section == MarketHubSection.QUOTES_AND_KLINE &&
            _uiState.value.chartSnapshot == null &&
            !_uiState.value.isLoadingChart
        ) {
            loadChart()
        }
        if (section == MarketHubSection.DCA_BACKTEST &&
            _uiState.value.dcaResult == null &&
            !_uiState.value.isRunningDcaBacktest
        ) {
            runDcaBacktest()
        }
        if (section == MarketHubSection.CALENDAR &&
            _uiState.value.top50EarningsEvents.isEmpty() &&
            !_uiState.value.isLoadingTop50Earnings
        ) {
            refreshTop50Earnings()
        }
    }

    /** Round 7: Direct route from `热门板块` jumps to `INDICES_AND_HEATMAP` with Hot Concept Themes hoisted to top! */
    fun openHotConcepts() {
        _uiState.update {
            it.copy(
                activeSection = MarketHubSection.INDICES_AND_HEATMAP,
                focusHotConcepts = true,
            )
        }
        if (_uiState.value.usHeatmapTiles.none { it.isLive } && !_uiState.value.isLoadingHeatmap) {
            refreshLive()
        }
    }

    // Round 4 G3/G4: US Heatmap category/session & Monthly Returns Matrix symbol
    fun setUsHeatmapCategory(category: UsHeatmapCategory?) {
        _uiState.update { it.copy(selectedUsHeatmapCategory = category) }
    }

    fun setUsHeatmapSessionMode(mode: UsHeatmapSessionMode) {
        if (_uiState.value.usHeatmapSessionMode == mode) return
        _uiState.update { it.copy(usHeatmapSessionMode = mode) }
        viewModelScope.launch {
            val allowOnline = container.preferencesRepo.preferences.value.allowOnlineSymbolSearch
            val tiles = runCatching {
                container.marketRadarService.fetchUsHeatmapTiles(allowOnline = allowOnline, sessionMode = mode)
            }.getOrDefault(MarketRadarAnalytics.buildUsHeatmapTiles(sessionMode = mode))
            val concepts = MarketRadarAnalytics.computeConceptThemePerformance(heatmapTiles = tiles)
            _uiState.update { it.copy(usHeatmapTiles = tiles, hotConceptThemes = concepts) }
        }
    }

    fun selectMonthlyMatrixSymbol(symbol: String) {
        val norm = symbol.trim().uppercase()
        _uiState.update { it.copy(selectedMonthlyMatrixSymbol = norm) }
    }

    // Round 4 G2 + P0-02: Historical Bias Calibration toggle (strictly requires >= 10 real samples!)
    fun toggleQdiiBiasCalibration() {
        _uiState.update { cur ->
            val sampleCount = cur.qdiiDeviationStats?.sampleCount ?: 0
            val canCalibrate = sampleCount >= MarketRadarAnalytics.MIN_BIAS_CALIBRATION_SAMPLES
            val nextEnabled = if (canCalibrate) !cur.qdiiBiasCalibrationEnabled else false
            val updatedSummary = MarketRadarAnalytics.computeQdiiPortfolioEstimateSummary(
                estimates = cur.qdiiEstimates,
                holdingsMeta = lastQdiiHoldingMeta,
                baseCurrency = cur.baseCurrency,
                deviationStats = cur.qdiiDeviationStats,
                applyBiasCalibration = nextEnabled,
            )
            cur.copy(
                qdiiBiasCalibrationEnabled = nextEnabled,
                qdiiPortfolioSummary = updatedSummary,
            )
        }
    }

    // Round 4 G8 + Round 5 Batch 3: Custom Multi-Fund Overlap Selector (up to 10 funds!) & Manual Disclosure Calibration
    fun toggleOverlapFundSelection(fundCode: String) {
        val clean = FundLookthroughAndOverlapEngine.normalizeSymbolKey(fundCode, "CN_OTC_FUND")
        val isZh = container.preferencesRepo.preferences.value.locale == AppLocale.ZH_CN
        _uiState.update { cur ->
            val nextSet = if (clean in cur.selectedOverlapFundCodes) {
                if (cur.selectedOverlapFundCodes.size <= 2) cur.selectedOverlapFundCodes else cur.selectedOverlapFundCodes - clean
            } else {
                (cur.selectedOverlapFundCodes + clean).take(FundDiscoveryWizardEngine.MAX_COMPARE_FUNDS).toSet()
            }
            val customOverlap = MarketRadarAnalytics.computeCustomFundsOverlap(
                selectedFundCodes = nextSet.toList(),
                allDisclosures = cur.fundDisclosures,
                isZh = isZh,
            )
            cur.copy(
                selectedOverlapFundCodes = nextSet,
                customOverlapResult = customOverlap,
            )
        }
    }

    fun selectOverlapFunds(fundCodes: Collection<String>) {
        val normalized = fundCodes
            .map { FundLookthroughAndOverlapEngine.normalizeSymbolKey(it, "CN_OTC_FUND") }
            .filter { it.isNotBlank() }
            .distinct()
            .take(FundDiscoveryWizardEngine.MAX_COMPARE_FUNDS)
            .toSet()
        if (normalized.isEmpty()) return
        val isZh = container.preferencesRepo.preferences.value.locale == AppLocale.ZH_CN
        _uiState.update { cur ->
            val customOverlap = MarketRadarAnalytics.computeCustomFundsOverlap(
                selectedFundCodes = normalized.toList(),
                allDisclosures = cur.fundDisclosures,
                isZh = isZh,
            )
            cur.copy(
                selectedOverlapFundCodes = normalized,
                customOverlapResult = customOverlap,
            )
        }
    }

    fun recordValuationDeviationObservation(
        fundCode: String,
        fundName: String,
        tradeDate: String,
        estimatedChangeBps: Int,
        officialChangeBps: Int,
    ) {
        val cleanCode = fundCode.trim().uppercase()
        if (cleanCode.isBlank()) return
        viewModelScope.launch {
            val entry = PersistedValuationDeviation(
                id = "dev-$cleanCode-$tradeDate",
                fundCode = cleanCode,
                fundName = fundName.ifBlank { cleanCode },
                tradeDate = tradeDate,
                estimatedChangeBps = estimatedChangeBps,
                officialChangeBps = officialChangeBps,
                deviationBps = estimatedChangeBps - officialChangeBps,
                recordedAtUtc = Instant.now().toString(),
            )
            runCatching { container.preferencesRepo.recordValuationDeviation(entry) }
            trigger.value += 1L
        }
    }

    fun toggleFundCalibration(fundCode: String) {
        val clean = fundCode.trim().uppercase()
        if (clean.isBlank()) return
        val fundSampleCount = _uiState.value.persistedDeviations.count {
            it.fundCode.equals(clean, ignoreCase = true)
        }
        // Strictly gate auto-calibration behind >= 10 real persisted observations!
        if (fundSampleCount < MarketRadarAnalytics.MIN_BIAS_CALIBRATION_SAMPLES) return
        viewModelScope.launch {
            container.preferencesRepo.update { prefs ->
                val next = if (clean in prefs.calibratedFundCodes) {
                    prefs.calibratedFundCodes - clean
                } else {
                    prefs.calibratedFundCodes + clean
                }
                prefs.copy(calibratedFundCodes = next)
            }
        }
    }

    fun saveManualFundDisclosure(
        fundCode: String,
        fundName: String,
        reportPeriod: String,
        positions: List<DisclosedStockPosition>,
    ) {
        if (positions.isEmpty()) return
        val override = ManualFundDisclosureOverride(
            fundCode = fundCode.trim().padStart(6, '0'),
            fundName = fundName.trim().ifBlank { "Fund $fundCode" },
            reportPeriod = reportPeriod.trim().ifBlank { "2026Q4" },
            updatedAtIso = LocalDate.now().toString(),
            positions = positions,
            isUserCalibrated = true,
        )
        viewModelScope.launch {
            val updatedOverrides = withContext(Dispatchers.IO) {
                container.marketRadarService.saveManualFundDisclosure(override)
            }
            _uiState.update { it.copy(manualFundOverrides = updatedOverrides) }
            trigger.value += 1L
        }
    }

    // Round 4 G6: Unified 13F / Congress / Form 4 Disclosure tabs & Relevance toggle
    fun selectDisclosureSubTab(tab: DisclosureSubTab) {
        _uiState.update { it.copy(activeDisclosureSubTab = tab) }
    }

    fun toggleOnlyRelevantDisclosures() {
        _uiState.update { it.copy(onlyRelevantDisclosures = !it.onlyRelevantDisclosures) }
    }

    // Round 4 G9: Calendar category & Today jump filter
    fun setCalendarCategoryFilter(filter: CalendarCategoryFilter) {
        _uiState.update { it.copy(calendarCategoryFilter = filter) }
        if (filter == CalendarCategoryFilter.TOP_50_EARNINGS &&
            _uiState.value.top50EarningsEvents.isEmpty() &&
            !_uiState.value.isLoadingTop50Earnings
        ) {
            refreshTop50Earnings()
        }
    }

    fun refreshTop50Earnings() {
        val allowOnline = container.preferencesRepo.preferences.value.allowOnlineSymbolSearch
        if (!allowOnline || _uiState.value.isLoadingTop50Earnings) return
        viewModelScope.launch {
            _uiState.update { it.copy(isLoadingTop50Earnings = true) }
            val result = runCatching {
                container.marketRadarService.fetchTop50NextEarningsWithCoverage(
                    allowOnline = true,
                    referenceDate = MarketRadarService.usMarketToday(),
                )
            }.getOrElse {
                io.github.suirinx.gildstep.market.Top50EarningsFetchResult(
                    events = emptyList(),
                    totalCount = MarketRadarService.TOP_50_US_EARNINGS_SYMBOLS.size,
                    coveredCount = 0,
                    pendingCount = 0,
                    failedCount = MarketRadarService.TOP_50_US_EARNINGS_SYMBOLS.size,
                    timedOutCount = 0,
                    referenceDateNy = MarketRadarService.usMarketToday(),
                )
            }
            val matchedTop50 = matchEventsToCurrentPortfolio(result.events)
            val coverageSummary = Top50EarningsCoverageSummary(
                totalCount = result.totalCount,
                coveredCount = result.coveredCount,
                pendingCount = result.pendingCount,
                failedCount = result.failedCount,
                timedOutCount = result.timedOutCount,
                referenceDateNyIso = result.referenceDateNy.toString(),
            )
            _uiState.update { cur ->
                cur.copy(
                    isLoadingTop50Earnings = false,
                    top50EarningsEvents = if (matchedTop50.isNotEmpty() || result.isFullyCovered) matchedTop50 else cur.top50EarningsEvents,
                    top50EarningsCoverage = coverageSummary,
                )
            }
        }
    }

    private suspend fun matchEventsToCurrentPortfolio(
        events: List<io.github.suirinx.gildstep.domain.analytics.MarketCalendarEvent>,
    ): List<MatchedCalendarEvent> = withContext(Dispatchers.Default) {
        val cur = _uiState.value
        val heldProfiles = cur.fundDisclosures
            .filter { FundLookthroughAndOverlapEngine.normalizeSymbolKey(it.fundCode, "CN_OTC_FUND") in cur.heldFundCodes }
            .map { d ->
                FundDisclosureProfile(
                    fundSymbol = d.fundCode,
                    fundName = d.displayName(container.preferencesRepo.preferences.value.locale == AppLocale.ZH_CN),
                    reportPeriod = d.reportPeriod,
                    coverageBps = d.coverageBps,
                    holdings = d.positions,
                )
            }
        MarketHubAnalytics.matchCalendarToPortfolio(
            events = events,
            directHoldingSymbols = cur.portfolioRelevantSymbols,
            fundDisclosures = heldProfiles,
            onlyRelevant = false,
        )
    }

    fun toggleCalendarOnlyTodayOrUpcoming() {
        _uiState.update { it.copy(calendarOnlyTodayOrUpcoming = !it.calendarOnlyTodayOrUpcoming) }
    }

    // Round 4 G9: Native DCA Backtest Workbench actions
    fun selectDcaPreset(preset: DcaPresetTarget) {
        _uiState.update {
            it.copy(
                dcaSymbol = preset.symbol,
                dcaMarket = preset.market,
                dcaCurrency = preset.currency,
            )
        }
        runDcaBacktest()
    }

    fun updateDcaSymbol(symbol: String) {
        val cleaned = symbol.trim().uppercase()
        val inferredMarket = when {
            cleaned.length == 6 && cleaned.all { it.isDigit() } && cleaned.startsWith("5") -> "CN_ETF"
            cleaned.length == 6 && cleaned.all { it.isDigit() } -> "CN_A"
            cleaned.length == 5 && cleaned.all { it.isDigit() } -> "HK"
            else -> "US"
        }
        val inferredCurrency = when (inferredMarket) {
            "CN_A", "CN_ETF" -> "CNY"
            "HK" -> "HKD"
            else -> "USD"
        }
        _uiState.update {
            it.copy(
                dcaSymbol = cleaned,
                dcaMarket = inferredMarket,
                dcaCurrency = inferredCurrency,
            )
        }
    }

    fun updateDcaInitialLumpSum(text: String) {
        _uiState.update { it.copy(dcaInitialLumpSumText = text) }
    }

    fun updateDcaPeriodicAmount(text: String) {
        _uiState.update { it.copy(dcaPeriodicAmountText = text) }
    }

    fun updateDcaFrequency(frequency: DcaBacktestFrequency) {
        _uiState.update { it.copy(dcaFrequency = frequency) }
        runDcaBacktest()
    }

    fun updateDcaWindowYears(years: Int) {
        _uiState.update { it.copy(dcaWindowYears = years.coerceIn(1, 10)) }
        runDcaBacktest()
    }

    fun runDcaBacktest() {
        val state = _uiState.value
        val reqSeq = dcaRunSeq.incrementAndGet()
        val currency = state.dcaCurrency.ifBlank { "USD" }
        val initialMinor = (MoneyMath.parseMinorUnits(state.dcaInitialLumpSumText.ifBlank { "0" }, currency) as? MoneyParseResult.Ok)?.value ?: 0L
        val periodicMinor = (MoneyMath.parseMinorUnits(state.dcaPeriodicAmountText.ifBlank { "1000" }, currency) as? MoneyParseResult.Ok)?.value
            ?.takeIf { it > 0L } ?: (1_000L * MoneyMath.currencyMinorFactor(currency))

        _uiState.update { it.copy(isRunningDcaBacktest = true, dcaErrorZh = null, dcaErrorEn = null) }
        viewModelScope.launch {
            val allowOnline = container.preferencesRepo.preferences.value.allowOnlineSymbolSearch
            val series = withContext(Dispatchers.IO) {
                container.marketRadarService.fetchDcaHistoricalSeries(
                    symbol = state.dcaSymbol.ifBlank { "QQQ" },
                    market = state.dcaMarket,
                    years = state.dcaWindowYears,
                    allowOnline = allowOnline,
                    frequency = state.dcaFrequency,
                    assetCurrency = currency,
                    baseCurrency = currency,
                )
            }
            if (!series.isAvailable || series.points.size < 2) {
                if (dcaRunSeq.get() != reqSeq) return@launch
                _uiState.update {
                    it.copy(
                        isRunningDcaBacktest = false,
                        dcaResult = null,
                        dcaSourceLabelZh = series.sourceLabelZh,
                        dcaSourceLabelEn = series.sourceLabelEn,
                        dcaErrorZh = series.errorReasonZh ?: "未能拉取真实历史行情，请联网后点击重试。",
                        dcaErrorEn = series.errorReasonEn ?: "Unable to fetch real historical series. Connect and tap Retry.",
                    )
                }
                return@launch
            }
            val result = withContext(Dispatchers.Default) {
                DcaBacktestEngine.runBacktest(
                    DcaBacktestInput(
                        initialLumpSumMinor = initialMinor,
                        periodicAmountMinor = periodicMinor,
                        frequency = state.dcaFrequency,
                        windowYears = state.dcaWindowYears,
                        priceSeries = series.points,
                        currency = currency,
                        baseCurrency = currency,
                        isHistoricalSample = false,
                    ),
                )
            }
            if (dcaRunSeq.get() != reqSeq) return@launch
            _uiState.update {
                it.copy(
                    isRunningDcaBacktest = false,
                    dcaResult = if (result.isUnavailable) null else result,
                    dcaSourceLabelZh = series.sourceLabelZh,
                    dcaSourceLabelEn = series.sourceLabelEn,
                    dcaErrorZh = if (result.isUnavailable) result.unavailableReasonZh else null,
                    dcaErrorEn = if (result.isUnavailable) result.unavailableReasonEn else null,
                )
            }
        }
    }

    fun selectChartSymbol(
        symbol: String,
        nameZh: String,
        nameEn: String = nameZh,
        market: String,
        currency: String,
        switchToTab: Boolean = false,
    ) {
        val cleanSym = symbol.trim()
        if (cleanSym.isEmpty()) return
        val normalizedMarket = if (market.equals("CN", ignoreCase = true)) "CN_A" else market
        _uiState.update { cur ->
            val symbolChanged = !cur.chartSymbol.equals(cleanSym, ignoreCase = true) ||
                !cur.chartMarket.equals(normalizedMarket, ignoreCase = true)
            cur.copy(
                activeSection = if (switchToTab) MarketHubSection.QUOTES_AND_KLINE else cur.activeSection,
                chartSymbol = cleanSym,
                chartDisplayNameZh = nameZh.ifBlank { cleanSym },
                chartDisplayNameEn = nameEn.ifBlank { cleanSym },
                chartMarket = normalizedMarket,
                chartCurrency = currency.ifBlank { "USD" },
                // Round 6 H-03 (R6-19): Immediately invalidate previous symbol's snapshot on switch!
                chartSnapshot = if (symbolChanged) null else cur.chartSnapshot,
                isLoadingChart = true,
                chartSearchQuery = "",
                chartSearchResults = emptyList(),
                chartError = null,
            )
        }
        loadChart()
    }

    fun selectChartInterval(interval: PublicChartInterval) {
        if (_uiState.value.chartInterval == interval &&
            _uiState.value.chartSnapshot?.interval == interval
        ) {
            return
        }
        // P2 #5: Immediately invalidate stale chartSnapshot on interval change so weak networks never
        // display old-interval bars under the newly selected interval pill!
        _uiState.update {
            it.copy(
                chartInterval = interval,
                chartSnapshot = null,
                isLoadingChart = true,
                chartError = null,
            )
        }
        loadChart()
    }

    fun refreshChart() {
        loadChart()
    }

    fun onChartSearchQueryChanged(query: String) {
        _uiState.update { it.copy(chartSearchQuery = query) }
        val trimmed = query.trim()
        if (trimmed.isEmpty()) {
            _uiState.update { it.copy(chartSearchResults = emptyList(), isSearchingChartSymbols = false) }
            chartSearchFlow.value = ""
            return
        }
        viewModelScope.launch {
            val localAssets = runCatching { container.accountRepo.listAssets() }.getOrDefault(emptyList())
            val localMatches = withContext(Dispatchers.Default) {
                container.symbolSearchService.searchLocal(trimmed, localAssets, limit = 12)
            }
            _uiState.update { cur ->
                if (cur.chartSearchQuery.trim() == trimmed) {
                    cur.copy(chartSearchResults = localMatches)
                } else {
                    cur
                }
            }
        }
        chartSearchFlow.value = trimmed
    }

    private suspend fun runOnlineChartSymbolSearch(query: String) {
        if (query.length < 2) {
            _uiState.update { it.copy(isSearchingChartSymbols = false) }
            return
        }
        if (!container.preferencesRepo.preferences.value.allowOnlineSymbolSearch) {
            _uiState.update { it.copy(isSearchingChartSymbols = false) }
            return
        }
        _uiState.update { it.copy(isSearchingChartSymbols = true) }
        val localAssets = runCatching { container.accountRepo.listAssets() }.getOrDefault(emptyList())
        val online = runCatching {
            container.symbolSearchService.searchOnline(query, allowOnline = true, limit = 12)
        }.getOrDefault(emptyList())
        val local = container.symbolSearchService.searchLocal(query, localAssets, limit = 12)
        val merged = container.symbolSearchService.mergeLocalAndOnlineResults(local, online, limit = 16)
        _uiState.update { cur ->
            if (cur.chartSearchQuery.trim() == query) {
                cur.copy(chartSearchResults = merged, isSearchingChartSymbols = false)
            } else {
                cur.copy(isSearchingChartSymbols = false)
            }
        }
    }

    private fun loadChart() {
        val state = _uiState.value
        val reqSeq = chartLoadSeq.incrementAndGet()
        val isZh = container.preferencesRepo.preferences.value.locale == AppLocale.ZH_CN
        val displayName = if (isZh) state.chartDisplayNameZh else state.chartDisplayNameEn

        _uiState.update { it.copy(isLoadingChart = true, chartError = null) }
        viewModelScope.launch {
            val snapshot = runCatching {
                container.publicMarketChartService.fetchChart(
                    symbol = state.chartSymbol,
                    market = state.chartMarket,
                    interval = state.chartInterval,
                    displayName = displayName,
                    currencyOverride = state.chartCurrency,
                )
            }.getOrNull()

            if (chartLoadSeq.get() != reqSeq) return@launch
            _uiState.update { cur ->
                cur.copy(
                    isLoadingChart = false,
                    chartSnapshot = snapshot,
                    chartError = if (snapshot == null) {
                        if (isZh) "未能拉取实时行情或 K 线，请检查网络后重试。" else "Unable to fetch live quote or K-line. Check network and retry."
                    } else {
                        null
                    },
                )
            }
        }
    }

    fun setHeatmapMode(mode: HeatmapViewMode) {
        _uiState.update { it.copy(heatmapMode = mode) }
        trigger.value += 1L
    }

    fun setHeatmapMetric(metric: HeatmapMetricMode) {
        _uiState.update { it.copy(heatmapMetric = metric) }
    }

    fun setQdiiCategory(category: QdiiCategory?) {
        _uiState.update { it.copy(selectedQdiiCategory = category, onlyMyQdiiHoldings = false) }
    }

    fun toggleOnlyMyQdiiHoldings() {
        _uiState.update { cur ->
            val next = !cur.onlyMyQdiiHoldings
            cur.copy(
                onlyMyQdiiHoldings = next,
                selectedQdiiCategory = if (next) null else cur.selectedQdiiCategory,
            )
        }
    }

    fun setQdiiStatusFilter(status: QdiiQuotaStatus?) {
        _uiState.update { it.copy(qdiiStatusFilter = status) }
    }

    fun toggleQuotaAlert(fundCode: String) {
        val norm = fundCode.trim().uppercase()
        if (norm.isBlank()) return
        _uiState.update { state ->
            val next = if (norm in state.quotaAlertFundCodes) {
                state.quotaAlertFundCodes - norm
            } else {
                state.quotaAlertFundCodes + norm
            }
            state.copy(quotaAlertFundCodes = next)
        }
        viewModelScope.launch {
            runCatching {
                container.preferencesRepo.update { prefs ->
                    val next = if (norm in prefs.watchedQuotaFundCodes) {
                        prefs.watchedQuotaFundCodes - norm
                    } else {
                        prefs.watchedQuotaFundCodes + norm
                    }
                    prefs.copy(watchedQuotaFundCodes = next)
                }
            }
        }
    }

    fun selectDiscoveryTheme(theme: String) {
        _uiState.update { it.copy(selectedDiscoveryTheme = theme, discoveryCompanyQuery = "") }
        viewModelScope.launch {
            val localAssets = runCatching { container.accountRepo.listAssets() }.getOrDefault(emptyList())
            val found = withContext(Dispatchers.Default) {
                container.symbolSearchService.findFundsByTheme(theme, localAssets)
            }
            _uiState.update { it.copy(discoveredFunds = found) }
        }
    }

    fun searchFundsByCompany(query: String) {
        _uiState.update { it.copy(discoveryCompanyQuery = query) }
        viewModelScope.launch {
            val localAssets = runCatching { container.accountRepo.listAssets() }.getOrDefault(emptyList())
            val found = withContext(Dispatchers.Default) {
                if (query.isBlank()) {
                    container.symbolSearchService.findFundsByTheme(_uiState.value.selectedDiscoveryTheme, localAssets)
                } else {
                    container.symbolSearchService.findFundsHoldingSymbol(query, localAssets)
                }
            }
            _uiState.update { it.copy(discoveredFunds = found) }
        }
    }

    fun toggleOnlyRelevantCalendar() {
        _uiState.update { it.copy(onlyRelevantCalendar = !it.onlyRelevantCalendar) }
        trigger.value += 1L
    }

    fun toggleOriginalNews(newsId: String) {
        _uiState.update { cur ->
            val next = if (newsId in cur.expandedOriginalNewsIds) {
                cur.expandedOriginalNewsIds - newsId
            } else {
                cur.expandedOriginalNewsIds + newsId
            }
            cur.copy(expandedOriginalNewsIds = next)
        }
    }

    fun refreshLive() {
        viewModelScope.launch {
            val allowOnline = container.preferencesRepo.preferences.value.allowOnlineSymbolSearch
            val isZhPrefs = container.preferencesRepo.preferences.value.locale == AppLocale.ZH_CN
            if (!allowOnline) {
                _uiState.update { it.copy(isRefreshing = true) }
                recompute(allowOnline = false)
                _uiState.update { it.copy(isRefreshing = false) }
                return@launch
            }

            _uiState.update {
                it.copy(
                    isRefreshing = true,
                    isLoadingIndices = true,
                    isLoadingHeatmap = true,
                    isLoadingNews = true,
                )
            }
            val nowUtc = Instant.now()
            val prefs = container.preferencesRepo.preferences.value

            // Parallel progressive async fetch so heatmap & indices light up in < 2s without waiting for slow calls!
            coroutineScope {
                val heatmapTask = async(Dispatchers.IO) {
                    val tiles = runCatching {
                        container.marketRadarService.fetchUsHeatmapTiles(
                            allowOnline = true,
                            sessionMode = _uiState.value.usHeatmapSessionMode,
                        )
                    }.getOrNull()
                    if (!tiles.isNullOrEmpty()) {
                        val concepts = MarketRadarAnalytics.computeConceptThemePerformance(heatmapTiles = tiles)
                        val sectorTiles = MarketHubAnalytics.buildSectorHeatmapFromUsTiles(tiles, isZhPrefs)
                        _uiState.update { cur ->
                            val nextSectorOrPortfolio = if (cur.heatmapMode == HeatmapViewMode.MARKET_SECTORS || cur.heatmapTiles.isEmpty()) {
                                sectorTiles.ifEmpty { cur.heatmapTiles }
                            } else {
                                cur.heatmapTiles
                            }
                            cur.copy(
                                isLoading = false,
                                isLoadingHeatmap = false,
                                usHeatmapTiles = tiles,
                                hotConceptThemes = concepts,
                                heatmapTiles = nextSectorOrPortfolio,
                            )
                        }
                    } else {
                        _uiState.update { it.copy(isLoadingHeatmap = false) }
                    }
                }

                val indicesTask = async(Dispatchers.IO) {
                    val (indices, futures) = coroutineScope {
                        val iDef = async {
                            runCatching { container.qdiiFetcher.fetchMajorIndexSnapshots(allowOnline = true, nowUtc = nowUtc) }
                                .getOrDefault(emptyList())
                        }
                        val fDef = async {
                            runCatching { container.marketRadarService.fetchUsIndexFuturesReference(allowOnline = true) }
                                .getOrDefault(emptyList())
                        }
                        iDef.await() to fDef.await()
                    }
                    _uiState.update { cur ->
                        cur.copy(
                            isLoading = false,
                            isLoadingIndices = false,
                            majorIndices = if (indices.any { it.isLive } || cur.majorIndices.isEmpty()) indices else cur.majorIndices,
                            usIndexFutures = if (futures.any { it.isLive } || cur.usIndexFutures.isEmpty()) futures else cur.usIndexFutures,
                            marketStatuses = MarketHubAnalytics.evaluateAllMarketStatuses(nowUtc),
                        )
                    }
                }

                val sentimentAndMatrixTask = async(Dispatchers.IO) {
                    val (fg, ndxMat, spxMat) = coroutineScope {
                        val fgDef = async {
                            runCatching { container.marketRadarService.fetchFearGreedSnapshot(allowOnline = true) }.getOrNull()
                        }
                        val ndxDef = async {
                            runCatching { container.marketRadarService.fetchMonthlyReturnsMatrix("NDX", "纳斯达克100", "Nasdaq-100", true) }.getOrNull()
                        }
                        val spxDef = async {
                            runCatching { container.marketRadarService.fetchMonthlyReturnsMatrix("SPX", "标普500", "S&P 500", true) }.getOrNull()
                        }
                        Triple(fgDef.await(), ndxDef.await(), spxDef.await())
                    }
                    _uiState.update { cur ->
                        val nextMatrix = cur.monthlyReturnsMatrixBySymbol.toMutableMap()
                        ndxMat?.takeIf { it.isLive || !nextMatrix.containsKey("NDX") }?.let { nextMatrix["NDX"] = it }
                        spxMat?.takeIf { it.isLive || !nextMatrix.containsKey("SPX") }?.let { nextMatrix["SPX"] = it }
                        cur.copy(
                            fearGreed = if (fg?.isLive == true || cur.fearGreed == null) fg else cur.fearGreed,
                            monthlyReturnsMatrixBySymbol = nextMatrix,
                        )
                    }
                }

                val newsTask = async(Dispatchers.IO) {
                    val rawNews = runCatching {
                        container.marketNewsflashService.fetchNewsflashes(allowOnline = true, limit = 40)
                    }.getOrDefault(emptyList())
                    val translated = runCatching {
                        container.realtimeTranslationService.translateNewsflashes(
                            items = rawNews,
                            targetLocale = prefs.locale,
                            realtimeTranslationEnabled = prefs.realtimeTranslationEnabled,
                        )
                    }.getOrDefault(emptyList())
                    _uiState.update { cur ->
                        cur.copy(
                            isLoadingNews = false,
                            newsflashes = if (translated.isNotEmpty() || cur.newsflashes.isEmpty()) translated else cur.newsflashes,
                        )
                    }
                }

                val calendarTask = async(Dispatchers.IO) {
                    val verifiedCalRaw = runCatching {
                        container.marketRadarService.fetchRealMarketCalendarEvents(
                            referenceDate = LocalDate.now(),
                            allowOnline = true,
                        )
                    }.getOrDefault(MarketHubAnalytics.defaultCuratedCalendarEvents(LocalDate.now()))
                    val matched = matchEventsToCurrentPortfolio(verifiedCalRaw)
                    _uiState.update { cur ->
                        val filtered = if (cur.onlyRelevantCalendar) matched.filter { it.isRelevantToMe } else matched
                        cur.copy(calendarEvents = filtered)
                    }
                    if (_uiState.value.activeSection == MarketHubSection.CALENDAR || _uiState.value.top50EarningsEvents.isEmpty()) {
                        refreshTop50Earnings()
                    }
                }

                // Wait for fast core feeds (indices & heatmap) then recompute local portfolio/QDII estimates with live data!
                awaitAll(heatmapTask, indicesTask)
                recompute(allowOnline = false)
                awaitAll(sentimentAndMatrixTask, newsTask, calendarTask)
            }

            if (_uiState.value.activeSection == MarketHubSection.QUOTES_AND_KLINE) {
                loadChart()
            }
            _uiState.update { it.copy(isRefreshing = false, isLoadingIndices = false, isLoadingHeatmap = false, isLoadingNews = false) }
        }
    }

    internal suspend fun recompute(allowOnline: Boolean) {
        val cur = _uiState.value
        val computed = withContext(Dispatchers.Default) {
            val prefs = container.preferencesRepo.preferences.value
            val nowUtc = Instant.now()
            val today = LocalDate.now().toString()

            val accounts = if (!container.recoveryGuard.isWriteBlocked) {
                runCatching { container.accountRepo.listAccounts(includeArchived = false) }.getOrDefault(emptyList())
            } else emptyList()
            val instruments = if (!container.recoveryGuard.isWriteBlocked) {
                runCatching { container.accountRepo.listInstruments() }.getOrDefault(emptyList())
            } else emptyList()
            val assets = if (!container.recoveryGuard.isWriteBlocked) {
                runCatching { container.accountRepo.listAssets() }.getOrDefault(emptyList())
            } else emptyList()
            val events = if (!container.recoveryGuard.isWriteBlocked) {
                runCatching { container.ledgerRepo.listAllEvents() }.getOrDefault(emptyList())
            } else emptyList()
            val pos = if (!container.recoveryGuard.isWriteBlocked) {
                runCatching { container.ledgerRepo.listAllPositionEntries() }.getOrDefault(emptyList())
            } else emptyList()
            val cash = if (!container.recoveryGuard.isWriteBlocked) {
                runCatching { container.ledgerRepo.listAllCashEntries() }.getOrDefault(emptyList())
            } else emptyList()
            val quotes = runCatching { container.ledgerRepo.listQuoteSnapshots() }.getOrDefault(emptyMap())
            val fx = runCatching { container.ledgerRepo.listFxSnapshots() }.getOrDefault(emptyMap())

            val summary = LedgerEngine.computePortfolioSummary(
                scope = PortfolioScope.INVESTMENT,
                asOfDate = today,
                baseCurrency = prefs.baseCurrency,
                accounts = accounts,
                assets = assets,
                events = events,
                positionEntries = pos,
                cashEntries = cash,
                quoteSnapshots = quotes,
                fxSnapshots = fx,
                instruments = instruments,
            )

            // Round 7 Clobber Fix: NEVER overwrite already-loaded live indices/heatmap/sentiment/news on offline recompute!
            val indices = if (!allowOnline && cur.majorIndices.any { it.isLive }) {
                cur.majorIndices
            } else {
                val fetched = runCatching {
                    container.qdiiFetcher.fetchMajorIndexSnapshots(allowOnline = allowOnline, nowUtc = nowUtc)
                }.getOrDefault(emptyList())
                if (fetched.any { it.isLive } || cur.majorIndices.isEmpty()) fetched else cur.majorIndices
            }
            val statuses = MarketHubAnalytics.evaluateAllMarketStatuses(nowUtc)

            // Identify ALL held fund codes (no artificial cap!) + separate comparison catalog for Overlap Matrix only
            val heldFunds = summary.holdings.filter {
                it.assetClass in setOf("mutual_fund", "etf") || it.market == "CN_OTC_FUND"
            }
            val heldFundCodes = heldFunds.map {
                FundLookthroughAndOverlapEngine.normalizeSymbolKey(it.symbol, it.market)
            }.toSet()

            // P0-02: Aggregate cross-account holdings of the SAME fund code (sum shares & cost basis; NEVER truncate!)
            data class AggregatedHeldFund(
                val fundCode: String,
                val name: String,
                val market: String,
                val currency: String,
                val totalQuantityScaled: Long,
                val totalCostBasisNativeMinor: Long?,
                val latestOfficialNavScaled: Long?,
            )
            val aggregatedHeldFunds = heldFunds
                .groupBy { FundLookthroughAndOverlapEngine.normalizeSymbolKey(it.symbol, it.market) }
                .map { (normCode, group) ->
                    val primary = group.first()
                    val totalQty = group.sumOf { it.quantityScaled }
                    val costParts = group.mapNotNull { it.costBasisNativeMinor }
                    val totalCost = if (costParts.size == group.size && costParts.isNotEmpty()) costParts.sum() else null
                    val navScaled = group.mapNotNull { it.marketPriceScaled?.takeIf { p -> p > 0L } }.firstOrNull()
                    AggregatedHeldFund(
                        fundCode = normCode,
                        name = primary.name,
                        market = primary.market,
                        currency = primary.currency,
                        totalQuantityScaled = totalQty,
                        totalCostBasisNativeMinor = totalCost,
                        latestOfficialNavScaled = navScaled,
                    )
                }

            val quotas = if (!allowOnline && cur.qdiiQuotas.isNotEmpty()) {
                cur.qdiiQuotas
            } else {
                runCatching {
                    container.qdiiFetcher.fetchQdiiQuotaList(allowOnline = allowOnline, priorityFundCodes = heldFundCodes)
                }.getOrDefault(cur.qdiiQuotas)
            }

            // Round 4 + Round 7 Clobber Fix: preserve live futures, fearGreed, heatmap, concepts, and monthly matrix!
            val usFutures = if (!allowOnline && cur.usIndexFutures.any { it.isLive }) {
                cur.usIndexFutures
            } else {
                val fetched = runCatching {
                    container.marketRadarService.fetchUsIndexFuturesReference(allowOnline = allowOnline)
                }.getOrDefault(emptyList())
                if (fetched.any { it.isLive } || cur.usIndexFutures.isEmpty()) fetched else cur.usIndexFutures
            }
            val fearGreedSnap = if (!allowOnline && cur.fearGreed?.isLive == true) {
                cur.fearGreed
            } else {
                val fetched = runCatching {
                    container.marketRadarService.fetchFearGreedSnapshot(allowOnline = allowOnline)
                }.getOrNull()
                if (fetched?.isLive == true || cur.fearGreed == null) fetched else cur.fearGreed
            }
            val usHeatmap = if (!allowOnline && cur.usHeatmapTiles.any { it.isLive }) {
                cur.usHeatmapTiles
            } else {
                val fetched = runCatching {
                    container.marketRadarService.fetchUsHeatmapTiles(
                        allowOnline = allowOnline,
                        sessionMode = cur.usHeatmapSessionMode,
                    )
                }.getOrDefault(emptyList())
                when {
                    fetched.any { it.isLive } -> fetched
                    cur.usHeatmapTiles.isNotEmpty() -> cur.usHeatmapTiles
                    else -> fetched.ifEmpty { MarketRadarAnalytics.buildUsHeatmapTiles(sessionMode = cur.usHeatmapSessionMode) }
                }
            }
            val conceptThemes = MarketRadarAnalytics.computeConceptThemePerformance(heatmapTiles = usHeatmap)
            val matrixMap = if (!allowOnline && cur.monthlyReturnsMatrixBySymbol.values.any { it.isLive }) {
                cur.monthlyReturnsMatrixBySymbol
            } else {
                val ndxMatrix = runCatching {
                    container.marketRadarService.fetchMonthlyReturnsMatrix("NDX", "纳斯达克100", "Nasdaq-100", allowOnline)
                }.getOrNull()
                val spxMatrix = runCatching {
                    container.marketRadarService.fetchMonthlyReturnsMatrix("SPX", "标普500", "S&P 500", allowOnline)
                }.getOrNull()
                buildMap {
                    putAll(cur.monthlyReturnsMatrixBySymbol)
                    ndxMatrix?.takeIf { it.isLive || !containsKey("NDX") }?.let { put("NDX", it) }
                    spxMatrix?.takeIf { it.isLive || !containsKey("SPX") }?.let { put("SPX", it) }
                }
            }
            val disclosureBundle = container.marketRadarService.loadDisclosureBundle()
            val manualOverrides = container.marketRadarService.loadManualFundDisclosures()

            val comparisonCodes = listOf("016532", "513100", "513500", "050025", "017091", "012348")
            val targetDisclosureCodes = (heldFundCodes + comparisonCodes).distinct()
            val baseDisclosures = targetDisclosureCodes.mapNotNull { code ->
                runCatching {
                    container.qdiiFetcher.fetchTopHoldingsDisclosure(code, allowOnline = allowOnline)
                }.getOrNull()
            }
            val disclosures = MarketRadarAnalytics.mergeManualFundDisclosures(baseDisclosures, manualOverrides)

            val isZhPrefs = prefs.locale == AppLocale.ZH_CN
            val disclosureProfiles = disclosures.map { d ->
                FundDisclosureProfile(
                    fundSymbol = d.fundCode,
                    fundName = d.displayName(isZhPrefs),
                    reportPeriod = d.reportPeriod,
                    coverageBps = d.coverageBps,
                    holdings = d.positions,
                )
            }
            // P0-03: Strictly isolate user's ACTUALLY HELD fund disclosures from comparison-only catalog funds!
            val heldFundDisclosureProfiles = disclosureProfiles.filter {
                FundLookthroughAndOverlapEngine.normalizeSymbolKey(it.fundSymbol, "CN_OTC_FUND") in heldFundCodes
            }
            val disclosureMap = heldFundDisclosureProfiles.associateBy {
                FundLookthroughAndOverlapEngine.normalizeSymbolKey(it.fundSymbol)
            }

            // Recursive look-through & portfolio/sector heatmap (ZERO fake sector numbers!)
            val directInputs = summary.holdings.mapNotNull { h ->
                val mv = h.marketValueBaseMinor ?: h.costBasisBaseMinor ?: return@mapNotNull null
                if (mv <= 0L) return@mapNotNull null
                val dailyChangeBps = if (h.marketPriceScaled != null && h.prevClosePriceScaled != null && h.prevClosePriceScaled > 0L) {
                    io.github.suirinx.gildstep.domain.money.MoneyMath.mulDivHalfEven(
                        h.marketPriceScaled - h.prevClosePriceScaled,
                        io.github.suirinx.gildstep.domain.money.MoneyMath.BPS_SCALE,
                        h.prevClosePriceScaled,
                    ).toInt()
                } else null
                DirectHoldingInput(
                    symbol = h.symbol,
                    name = h.name,
                    market = h.market,
                    assetClass = h.assetClass,
                    marketValueBaseMinor = mv,
                    liveChangeBps = dailyChangeBps,
                    cumulativeReturnBps = h.returnBps,
                )
            }
            val lookthrough = FundLookthroughAndOverlapEngine.computeRecursiveLookthrough(
                directHoldings = directInputs,
                fundDisclosuresBySymbol = disclosureMap,
            )

            val liveSectorHeatmap = MarketHubAnalytics.buildSectorHeatmapFromUsTiles(usHeatmap, isZhPrefs)
            val heatmapTiles = when (cur.heatmapMode) {
                HeatmapViewMode.MARKET_SECTORS -> liveSectorHeatmap
                HeatmapViewMode.PORTFOLIO_LOOKTHROUGH -> {
                    val lt = MarketHubAnalytics.buildPortfolioHeatmap(directInputs, lookthrough, useLookthrough = true)
                    lt.ifEmpty { liveSectorHeatmap }
                }
                HeatmapViewMode.PORTFOLIO_DIRECT -> {
                    val direct = MarketHubAnalytics.buildPortfolioHeatmap(directInputs, lookthrough, useLookthrough = false)
                    direct.ifEmpty { liveSectorHeatmap }
                }
            }

            // Multi-Fund Overlap Matrix
            val holdingSets = disclosures.map { d ->
                FundHoldingSet(
                    fundCode = d.fundCode,
                    fundName = d.displayName(isZhPrefs),
                    coverageBps = d.coverageBps,
                    reportPeriod = d.reportPeriod,
                    holdings = d.positions,
                )
            }
            val overlapMatrix = if (holdingSets.size >= 2) {
                FundLookthroughAndOverlapEngine.computeOverlapMatrix(holdingSets)
            } else null

            // C01 + C07 + P0-02: Honest Full-Portfolio QDII Reference Valuation (strictly isOfficialNav = false!)
            // ZERO .take(4)/.take(6) truncation, ZERO default NDX fallback, ZERO hardcoded 12bps/7.25 FX,
            // ZERO fake 2 demo cards when user holds 0 funds, ZERO fabricated 5-day deviation samples!
            val liveIndicesByCode = indices.filter { it.isLive }.associateBy { it.code.uppercase() }
            val ndxProxyBps = liveIndicesByCode["NDX"]?.changeBps
            val spxProxyBps = liveIndicesByCode["SPX"]?.changeBps
            val hstechProxyBps = liveIndicesByCode["HSTECH"]?.changeBps
            val n225ProxyBps = liveIndicesByCode["N225"]?.changeBps
            val quotaByCode = quotas.associateBy { it.fundCode }

            fun matchProxyBpsOrNull(fundCode: String, fundName: String, fundNameEn: String = ""): Int? {
                val code = fundCode.trim().uppercase()
                val combined = "$fundName $fundNameEn".lowercase()
                val quotaProxy = quotaByCode[code]?.proxySymbol?.uppercase()
                return when {
                    quotaProxy == "SPX" || code in setOf("050025", "513500", "019304", "161128", "017641", "018064", "SPY", "VOO", "IVV") ||
                        combined.contains("标普") || combined.contains("s&p") || combined.contains("sp500") -> spxProxyBps
                    quotaProxy == "HSTECH" || code in setOf("012348", "513180", "03033", "513050") ||
                        combined.contains("恒生") || combined.contains("hang seng") || combined.contains("hstech") -> hstechProxyBps
                    quotaProxy == "N225" || combined.contains("日经") || combined.contains("nikkei") -> n225ProxyBps
                    quotaProxy == "NDX" || code in setOf("016532", "270042", "040046", "513100", "017091", "QQQ", "QQQM") ||
                        combined.contains("纳斯达克") || combined.contains("纳指") || combined.contains("nasdaq") -> ndxProxyBps
                    else -> null
                }
            }

            val estimates = if (prefs.qdiiEstimateEnabled && aggregatedHeldFunds.isNotEmpty()) {
                aggregatedHeldFunds.map { h ->
                    val disc = disclosures.firstOrNull { it.fundCode == h.fundCode }
                    val proxyBps = matchProxyBpsOrNull(h.fundCode, h.name, disc?.fundNameEn.orEmpty())
                    val prevNav = h.latestOfficialNavScaled
                    if (prevNav == null || prevNav <= 0L) {
                        QdiiReferenceEstimator.estimate(
                            QdiiEstimateInput(
                                fundCode = h.fundCode,
                                fundName = disc?.displayName(isZhPrefs) ?: h.name,
                                prevOfficialNavScaled = 1_000_000L,
                                disclosedHoldings = emptyList(),
                                proxyChangeBps = null,
                                disclosureDate = disc?.disclosureDate ?: today,
                                underlyingMarket = if (h.market == "HK") "HK" else "US",
                                fxPair = if (h.currency == "CNY") "USD/CNY" else null,
                                fxChangeBps = null,
                                holdingQuantityScaled = h.totalQuantityScaled,
                                holdingCostBasisMinor = h.totalCostBasisNativeMinor,
                                currency = h.currency,
                            ),
                            nowUtc = nowUtc,
                        ).copy(
                            unavailableReasonZh = "缺少上一交易日官方净值，暂无法计算参考估值。",
                            unavailableReasonEn = "Missing prior official NAV; reference estimate unavailable.",
                        )
                    } else {
                        QdiiReferenceEstimator.estimate(
                            QdiiEstimateInput(
                                fundCode = h.fundCode,
                                fundName = disc?.displayName(isZhPrefs) ?: h.name,
                                prevOfficialNavScaled = prevNav,
                                disclosedHoldings = disc?.positions?.map { p ->
                                    WeightedHoldingQuoteInput(
                                        symbol = p.symbol,
                                        name = p.displayName(isZhPrefs),
                                        weightBps = p.weightBps,
                                        intradayChangeBps = p.liveChangeBps,
                                    )
                                }.orEmpty(),
                                proxyChangeBps = proxyBps,
                                disclosureDate = disc?.disclosureDate ?: today,
                                underlyingMarket = if (h.market == "HK") "HK" else "US",
                                fxPair = if (h.currency == "CNY") "USD/CNY" else null,
                                fxChangeBps = null,
                                holdingQuantityScaled = h.totalQuantityScaled,
                                holdingCostBasisMinor = h.totalCostBasisNativeMinor,
                                currency = h.currency,
                            ),
                            nowUtc = nowUtc,
                        )
                    }
                }
            } else {
                emptyList()
            }

            // Round 5 Batch 3: Load REAL persisted estimate-vs-official observations from local_preferences.
            // Zero fabrication: when 0 real samples exist, devStats stays null (calibration remains strictly gated >= 10).
            val persistedDeviations = runCatching {
                container.preferencesRepo.listValuationDeviations()
            }.getOrDefault(emptyList())
            val devStats: EstimateDeviationStats? = if (persistedDeviations.isNotEmpty()) {
                EstimateVsOfficialTracker.computeStats(
                    records = persistedDeviations.map { d ->
                        EstimateDeviationRecord(
                            date = d.tradeDate,
                            fundCode = d.fundCode,
                            estimatedChangeBps = d.estimatedChangeBps,
                            officialChangeBps = d.officialChangeBps,
                            errorBps = d.deviationBps,
                        )
                    },
                    recentLimit = 30,
                )
            } else {
                null
            }
            val portfolioComposition = PortfolioCompositionEngine.compute(
                summary = summary,
                disclosures = disclosures,
                isZh = isZhPrefs,
            )

            // Round 4 G2 + P0-02: Full-Portfolio QDII 3-State Summary (ALL held funds, real FX only!)
            val nqFutureBps = usFutures.firstOrNull { it.symbol == "NQ=F" && it.isLive }?.changeBps
            val esFutureBps = usFutures.firstOrNull { it.symbol == "ES=F" && it.isLive }?.changeBps
            val holdingMetas = aggregatedHeldFunds.map { h ->
                val fxMicros: Long? = if (h.currency.equals(prefs.baseCurrency, ignoreCase = true)) {
                    MoneyMath.FX_SCALE
                } else {
                    fx["${h.currency.uppercase()}/${prefs.baseCurrency.uppercase()}"]?.rateMicros
                        ?.takeIf { it > 0L }
                }
                val isSp500 = h.fundCode in setOf("050025", "513500", "019304", "017641", "018064")
                val isNasdaq = h.fundCode in setOf("016532", "270042", "040046", "513100", "017091")
                QdiiHoldingMeta(
                    fundCode = h.fundCode,
                    fundName = h.name,
                    holdingQuantityScaled = h.totalQuantityScaled,
                    prevOfficialNavScaled = (h.latestOfficialNavScaled ?: 1_000_000L).coerceAtLeast(1L),
                    currency = h.currency,
                    fxToBaseMicros = fxMicros,
                    extendedOvernightChangeBps = when {
                        isSp500 -> esFutureBps
                        isNasdaq -> nqFutureBps
                        else -> null
                    },
                    officialNavStatus = OfficialNavStatus.PENDING,
                )
            }
            lastQdiiHoldingMeta = holdingMetas
            val qdiiPortfolioSummary = if (prefs.qdiiEstimateEnabled) {
                MarketRadarAnalytics.computeQdiiPortfolioEstimateSummary(
                    estimates = estimates,
                    holdingsMeta = holdingMetas,
                    baseCurrency = prefs.baseCurrency,
                    deviationStats = devStats,
                    applyBiasCalibration = cur.qdiiBiasCalibrationEnabled,
                )
            } else {
                null
            }
            val hotQdiiEstimates = if (prefs.qdiiEstimateEnabled) {
                QdiiQuotaAndDisclosureFetcher.HOT_QDII_ESTIMATE_CODES.mapNotNull { code ->
                    val qItem = quotaByCode[code] ?: return@mapNotNull null
                    val proxyBps = when (qItem.proxySymbol.uppercase()) {
                        "SPX" -> spxProxyBps
                        "HSTECH" -> hstechProxyBps
                        "N225" -> n225ProxyBps
                        "NDX" -> ndxProxyBps
                        else -> null
                    }
                    val disc = disclosures.firstOrNull { it.fundCode == code }
                    QdiiReferenceEstimator.estimate(
                        QdiiEstimateInput(
                            fundCode = code,
                            fundName = qItem.displayName(isZhPrefs),
                            prevOfficialNavScaled = 1_500_000L,
                            disclosedHoldings = disc?.positions?.map { p ->
                                WeightedHoldingQuoteInput(
                                    symbol = p.symbol,
                                    name = p.displayName(isZhPrefs),
                                    weightBps = p.weightBps,
                                    intradayChangeBps = p.liveChangeBps,
                                )
                            }.orEmpty(),
                            proxyChangeBps = proxyBps,
                            disclosureDate = disc?.disclosureDate ?: today,
                            underlyingMarket = if (qItem.proxySymbol == "HSTECH") "HK" else "US",
                            fxPair = if (qItem.currency == "CNY") "USD/CNY" else null,
                            fxChangeBps = null,
                            currency = qItem.currency,
                            ytdReturnBpsOverride = qItem.ytdReturnBps,
                        ),
                        nowUtc = nowUtc,
                    )
                }
            } else {
                emptyList()
            }

            // Round 4 G8: Custom Multi-Fund Overlap computation
            val effectiveSelectedOverlap = cur.selectedOverlapFundCodes
                .filter { code -> disclosures.any { it.fundCode == code } }
                .ifEmpty { disclosures.take(2).map { it.fundCode } }
                .toSet()
            val customOverlap = MarketRadarAnalytics.computeCustomFundsOverlap(
                selectedFundCodes = effectiveSelectedOverlap.toList(),
                allDisclosures = disclosures,
                isZh = isZhPrefs,
            )

            // Round 4 G6 + P0-03: Portfolio-relevant symbol set STRICTLY from direct holdings + HELD funds ONLY!
            val relevantSymbols = buildSet {
                summary.holdings.forEach { add(FundLookthroughAndOverlapEngine.normalizeSymbolKey(it.symbol, it.market)) }
                heldFundDisclosureProfiles.forEach { d ->
                    d.holdings.forEach { h -> add(FundLookthroughAndOverlapEngine.normalizeSymbolKey(h.symbol, h.market)) }
                }
            }

            val discovered = if (cur.discoveryCompanyQuery.isNotBlank()) {
                container.symbolSearchService.findFundsHoldingSymbol(cur.discoveryCompanyQuery, assets)
            } else {
                container.symbolSearchService.findFundsByTheme(cur.selectedDiscoveryTheme, assets)
            }

            // P0-03 + Round 7 Clobber Fix: Preserve already-fetched live earnings on offline recompute!
            val verifiedCalRaw = if (!allowOnline && cur.calendarEvents.any { it.event.kind == io.github.suirinx.gildstep.domain.analytics.MarketCalendarEventKind.EARNINGS }) {
                cur.calendarEvents.map { it.event }
            } else {
                runCatching {
                    container.marketRadarService.fetchRealMarketCalendarEvents(
                        referenceDate = LocalDate.now(),
                        allowOnline = allowOnline,
                    )
                }.getOrDefault(MarketHubAnalytics.defaultCuratedCalendarEvents(LocalDate.now()))
            }
            val calEvents = MarketHubAnalytics.matchCalendarToPortfolio(
                events = verifiedCalRaw,
                directHoldingSymbols = summary.holdings.map { it.symbol },
                fundDisclosures = heldFundDisclosureProfiles,
                onlyRelevant = cur.onlyRelevantCalendar,
            )

            // T24 + Round 7 Clobber Fix: Preserve already-loaded live 48h newsflashes on offline recompute!
            val translatedNews = if (!allowOnline && cur.newsflashes.isNotEmpty()) {
                cur.newsflashes
            } else {
                val rawNews = runCatching {
                    container.marketNewsflashService.fetchNewsflashes(allowOnline = allowOnline, limit = 40)
                }.getOrDefault(emptyList())
                runCatching {
                    container.realtimeTranslationService.translateNewsflashes(
                        items = rawNews,
                        targetLocale = prefs.locale,
                        realtimeTranslationEnabled = prefs.realtimeTranslationEnabled && allowOnline,
                    )
                }.getOrDefault(cur.newsflashes)
            }

            // Build quick chart targets: user active holdings first, followed by flagship global tickers/indices
            val heldChartTargets = summary.holdings
                .filter { it.market !in setOf("CASH_FI", "NON_STANDARD") && it.symbol.isNotBlank() }
                .take(6)
                .map { h ->
                    val canonicalName = if (UsStockNamePolicy.isUsMarket(h.market)) {
                        UsStockNamePolicy.resolveCanonicalUsName(h.symbol, rawName = h.name)
                    } else {
                        h.name
                    }
                    MarketChartQuickTarget(
                        symbol = h.symbol,
                        nameZh = canonicalName,
                        nameEn = canonicalName,
                        market = h.market,
                        currency = h.currency,
                        isHeld = true,
                    )
                }
            val mergedQuickTargets = buildList {
                val seen = mutableSetOf<String>()
                for (t in heldChartTargets + MarketHubUiState.DEFAULT_CHART_TARGETS) {
                    if (seen.add(t.symbol.uppercase())) add(t)
                }
            }

            cur.copy(
                isLoading = false,
                baseCurrency = prefs.baseCurrency,
                majorIndices = indices,
                marketStatuses = statuses,
                heatmapTiles = heatmapTiles,
                lookthroughResult = lookthrough,
                qdiiEstimateEnabled = prefs.qdiiEstimateEnabled,
                qdiiEstimates = estimates,
                qdiiDeviationStats = devStats,
                qdiiQuotas = quotas,
                heldFundCodes = heldFundCodes,
                quotaAlertFundCodes = prefs.watchedQuotaFundCodes.map { it.trim().uppercase() }.toSet(),
                fundDisclosures = disclosures,
                overlapMatrix = overlapMatrix,
                discoveredFunds = discovered,
                institutional13F = MarketHubAnalytics.defaultCurated13FEntries(),
                publicDisclosures = MarketHubAnalytics.defaultCuratedDisclosures(),
                calendarEvents = calEvents,
                realtimeTranslationEnabled = prefs.realtimeTranslationEnabled,
                newsflashes = translatedNews,
                quickChartTargets = mergedQuickTargets,
                usIndexFutures = usFutures,
                fearGreed = fearGreedSnap,
                usHeatmapTiles = usHeatmap,
                hotConceptThemes = conceptThemes,
                monthlyReturnsMatrixBySymbol = matrixMap,
                qdiiPortfolioSummary = qdiiPortfolioSummary,
                hotQdiiEstimates = hotQdiiEstimates,
                selectedOverlapFundCodes = effectiveSelectedOverlap,
                customOverlapResult = customOverlap,
                manualFundOverrides = manualOverrides,
                institutional13FPositions = disclosureBundle.institutional13F,
                congressTrades = disclosureBundle.congressTrades,
                insiderForm4Disclosures = disclosureBundle.insiderForm4,
                portfolioRelevantSymbols = relevantSymbols,
                persistedDeviations = persistedDeviations,
                calibratedFundCodes = prefs.calibratedFundCodes.map { it.trim().uppercase() }.toSet(),
                portfolioComposition = portfolioComposition,
            )
        }
        _uiState.update { current ->
            // Concurrent race protection: NEVER let an older offline recompute overwrite fresher live data!
            val keepLiveIndices = !allowOnline && current.majorIndices.any { it.isLive } && computed.majorIndices.none { it.isLive }
            val keepLiveFutures = !allowOnline && current.usIndexFutures.any { it.isLive } && computed.usIndexFutures.none { it.isLive }
            val keepLiveFearGreed = !allowOnline && current.fearGreed?.isLive == true && computed.fearGreed?.isLive != true
            val keepLiveHeatmap = !allowOnline && current.usHeatmapTiles.any { it.isLive } && computed.usHeatmapTiles.none { it.isLive }
            val keepLiveMatrix = !allowOnline && current.monthlyReturnsMatrixBySymbol.values.any { it.isLive } &&
                computed.monthlyReturnsMatrixBySymbol.values.none { it.isLive }
            val keepLiveNews = !allowOnline && current.newsflashes.isNotEmpty() && computed.newsflashes.isEmpty()

            current.copy(
                isLoading = false,
                baseCurrency = computed.baseCurrency,
                majorIndices = if (keepLiveIndices) current.majorIndices else computed.majorIndices,
                marketStatuses = computed.marketStatuses,
                heatmapTiles = if (keepLiveHeatmap && current.heatmapTiles.isNotEmpty()) current.heatmapTiles else computed.heatmapTiles,
                lookthroughResult = computed.lookthroughResult,
                qdiiEstimateEnabled = computed.qdiiEstimateEnabled,
                qdiiEstimates = computed.qdiiEstimates,
                qdiiDeviationStats = computed.qdiiDeviationStats,
                qdiiQuotas = computed.qdiiQuotas,
                heldFundCodes = computed.heldFundCodes,
                quotaAlertFundCodes = computed.quotaAlertFundCodes,
                fundDisclosures = computed.fundDisclosures,
                overlapMatrix = computed.overlapMatrix,
                discoveredFunds = computed.discoveredFunds,
                institutional13F = computed.institutional13F,
                publicDisclosures = computed.publicDisclosures,
                calendarEvents = computed.calendarEvents,
                realtimeTranslationEnabled = computed.realtimeTranslationEnabled,
                newsflashes = if (keepLiveNews) current.newsflashes else computed.newsflashes,
                quickChartTargets = computed.quickChartTargets,
                usIndexFutures = if (keepLiveFutures) current.usIndexFutures else computed.usIndexFutures,
                fearGreed = if (keepLiveFearGreed) current.fearGreed else computed.fearGreed,
                usHeatmapTiles = if (keepLiveHeatmap) current.usHeatmapTiles else computed.usHeatmapTiles,
                hotConceptThemes = if (keepLiveHeatmap) current.hotConceptThemes else computed.hotConceptThemes,
                monthlyReturnsMatrixBySymbol = if (keepLiveMatrix) current.monthlyReturnsMatrixBySymbol else computed.monthlyReturnsMatrixBySymbol,
                qdiiPortfolioSummary = computed.qdiiPortfolioSummary,
                hotQdiiEstimates = computed.hotQdiiEstimates,
                selectedOverlapFundCodes = computed.selectedOverlapFundCodes,
                customOverlapResult = computed.customOverlapResult,
                manualFundOverrides = computed.manualFundOverrides,
                institutional13FPositions = computed.institutional13FPositions,
                congressTrades = computed.congressTrades,
                insiderForm4Disclosures = computed.insiderForm4Disclosures,
                portfolioRelevantSymbols = computed.portfolioRelevantSymbols,
                persistedDeviations = computed.persistedDeviations,
                calibratedFundCodes = computed.calibratedFundCodes,
                portfolioComposition = computed.portfolioComposition,
            )
        }
    }
}
