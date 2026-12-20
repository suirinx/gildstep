package io.github.suirinx.gildstep.viewmodel

import android.graphics.Bitmap
import androidx.core.graphics.createBitmap
import android.graphics.Canvas
import android.graphics.Color as AndroidColor
import android.graphics.pdf.PdfRenderer
import android.os.ParcelFileDescriptor
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import io.github.suirinx.gildstep.data.repositories.PreferencesRepository
import io.github.suirinx.gildstep.domain.PrivacyFormatters
import io.github.suirinx.gildstep.domain.analytics.DataQuality
import io.github.suirinx.gildstep.domain.analytics.PortfolioRiskBacktestEngine
import io.github.suirinx.gildstep.domain.analytics.ProAlertsAndBriefEngine
import io.github.suirinx.gildstep.domain.ledger.LedgerEngine
import io.github.suirinx.gildstep.domain.money.InstrumentIdentityResolver
import io.github.suirinx.gildstep.market.CategorizedIndexItem
import io.github.suirinx.gildstep.market.DisclosureDirectoryService
import io.github.suirinx.gildstep.market.FearGreedHistoryPoint
import io.github.suirinx.gildstep.market.FearGreedTrendResult
import io.github.suirinx.gildstep.market.Flagship13FInstitution
import io.github.suirinx.gildstep.market.Form4ExecutiveGroup
import io.github.suirinx.gildstep.market.FundMultiQuarterEvolution
import io.github.suirinx.gildstep.market.HouseClerkFilingRef
import io.github.suirinx.gildstep.market.HouseMemberPtrDirectoryItem
import io.github.suirinx.gildstep.market.MarketSourceProbeResult
import io.github.suirinx.gildstep.market.PredictionEventSummary
import io.github.suirinx.gildstep.market.PredictionHistoryRange
import io.github.suirinx.gildstep.market.PredictionMarketsFeedResult
import io.github.suirinx.gildstep.market.PredictionOutcomeHistorySeries
import io.github.suirinx.gildstep.market.PtrImportResult
import io.github.suirinx.gildstep.market.PtrPdfParseResult
import io.github.suirinx.gildstep.market.PtrPoliticianTrade
import java.io.File
import io.github.suirinx.gildstep.market.QdiiQuotaItem
import io.github.suirinx.gildstep.market.Round5MarketFeedService
import io.github.suirinx.gildstep.market.Sec13FQuarterlyDetail
import io.github.suirinx.gildstep.market.SymbolSearchResult
import io.github.suirinx.gildstep.market.UsExtendedQuoteSnapshot
import io.github.suirinx.gildstep.market.UsSentimentDimensionId
import io.github.suirinx.gildstep.market.UsSentimentDimensionSnapshot
import io.github.suirinx.gildstep.market.XndxMonthlyMatrixSnapshot
import io.github.suirinx.gildstep.model.AppLocale
import io.github.suirinx.gildstep.model.FxSnapshotRecord
import io.github.suirinx.gildstep.model.MarketDataSourcePreference
import io.github.suirinx.gildstep.model.PortfolioScope
import io.github.suirinx.gildstep.notifications.LiveValuationNotificationManager
import java.time.Instant
import java.time.LocalDate
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicLong
import kotlin.math.roundToInt
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext

data class WatchlistLiveQuote(
    val symbol: String,
    val market: String,
    val priceScaled: Long,
    val changeBps: Int?,
    val currency: String,
    val source: String,
    val fetchedAtUtc: String,
)

data class Round5ProUiState(
    val isLoading: Boolean = false,
    // Batch 1 & 4: Categorized Indices & Overnight US Extended Quotes (progressive bounded concurrent updates!)
    val categorizedIndices: List<CategorizedIndexItem> = Round5MarketFeedService.DEFAULT_INDEX_DIRECTORY,
    val extendedUsQuotes: Map<String, UsExtendedQuoteSnapshot> = emptyMap(),
    // Batch 4: Monthly Returns Matrix (default ^NDX!)
    val selectedMatrixSymbol: String = "^NDX",
    val isLoadingMatrix: Boolean = false,
    val monthlyMatrix: XndxMonthlyMatrixSnapshot? = null,
    // Batch 4 + Round 7: Unified 8-Dimension US Market Sentiment Cockpit & CNN Trend
    val isLoadingFearGreedTrend: Boolean = false,
    val fearGreedTrend: FearGreedTrendResult? = null,
    val isLoadingSentimentCockpit: Boolean = false,
    val sentimentCockpit: Map<UsSentimentDimensionId, UsSentimentDimensionSnapshot> = emptyMap(),
    // Round 7: Data Source Switcher, Connectivity Probe & Persisted Heatmap Mode
    val marketDataSourcePreference: MarketDataSourcePreference = MarketDataSourcePreference.AUTO,
    val marketSourceProbes: List<MarketSourceProbeResult> = emptyList(),
    val isProbingSources: Boolean = false,
    val preferredHeatmapAreaMode: String = "change_abs",
    // Round 7: Real Live Quotes for ALL user-added Watchlist Symbols (CN_A / HK / US / ETF / Fund / Crypto)
    val watchlistQuotesBySymbol: Map<String, WatchlistLiveQuote> = emptyMap(),
    // Batch 5: Polymarket Prediction Markets (Read-Only)
    val isLoadingPredictions: Boolean = false,
    val predictionFeed: PredictionMarketsFeedResult? = null,
    val bookmarkedPredictionIds: Set<String> = emptySet(),
    val selectedPredictionEvent: PredictionEventSummary? = null,
    val predictionHistoryRange: PredictionHistoryRange = PredictionHistoryRange.W1,
    val isLoadingPredictionHistory: Boolean = false,
    val predictionHistories: List<PredictionOutcomeHistorySeries> = emptyList(),
    // Batch 5: Disclosures (Canonical 22 13F + Custom CIK, Form 4 Live Detail, PTR) + Subscriptions + Inbox
    val institutions13F: List<Flagship13FInstitution> = DisclosureDirectoryService.FLAGSHIP_22_13F,
    val isLoading13FDetail: Boolean = false,
    val selected13FDetail: Sec13FQuarterlyDetail? = null,
    val form4Directory: List<Form4ExecutiveGroup> = DisclosureDirectoryService.DEFAULT_FORM4_DIRECTORY,
    val isLoadingForm4Detail: Boolean = false,
    val selectedForm4Detail: Form4ExecutiveGroup? = null,
    val ptrTrades: List<PtrPoliticianTrade> = emptyList(),
    // Round 7: Live U.S. House Clerk 2026 PTR Directory + Electronic PDF Parser + Offline ML Kit OCR
    val housePtrDirectory: List<HouseMemberPtrDirectoryItem> = emptyList(),
    val isLoadingHousePtrDirectory: Boolean = false,
    val selectedHouseMember: HouseMemberPtrDirectoryItem? = null,
    val parsedPtrByDocId: Map<String, PtrPdfParseResult> = emptyMap(),
    val ocrBusyDocIds: Set<String> = emptySet(),
    val disclosureSubscriptions: Set<String> = emptySet(),
    val disclosureInbox: List<ProAlertsAndBriefEngine.DisclosureInboxItem> = emptyList(),
    // Batch 6 & Addendum A1: Empty-by-default Watchlist with Full Instrument Identity + Type-to-Match Search
    val watchlistEntries: List<PreferencesRepository.WatchlistEntry> = emptyList(),
    val customWatchlistCodes: List<String> = emptyList(),
    val watchlistSearchQuery: String = "",
    val watchlistSearchResults: List<SymbolSearchResult> = emptyList(),
    val isSearchingWatchlist: Boolean = false,
    val watchlistSearchQueryVersion: Long = 0L,
    val watchlistSearchResultsVersion: Long = 0L,
    // Batch 6: On-Demand Single-Fund Detail Multi-Quarter Evolution + Single-Fund Quota
    val fundEvolutionByCode: Map<String, FundMultiQuarterEvolution> = emptyMap(),
    val singleFundQuotaByCode: Map<String, QdiiQuotaItem> = emptyMap(),
    // Batch 2 & 5: Pro P9 Point-in-Time Cashflow-Adjusted TWR Portfolio Risk Backtest
    val riskMethodology: PortfolioRiskBacktestEngine.BacktestMethodology =
        PortfolioRiskBacktestEngine.BacktestMethodology.ACTUAL_HISTORICAL_PORTFOLIO,
    val riskBenchmarkCode: String = "NDX",
    val isLoadingRiskBacktest: Boolean = false,
    val riskBacktestResult: PortfolioRiskBacktestEngine.PortfolioRiskResult? = null,
    // Batch 4 & 5: Core 7 Index Drawdown Rules & Morning Daily Brief
    val drawdownRules: List<ProAlertsAndBriefEngine.DrawdownAlertRule> = ProAlertsAndBriefEngine.defaultDrawdownRules(),
    val dailyBriefConfig: ProAlertsAndBriefEngine.DailyBriefConfig = ProAlertsAndBriefEngine.DailyBriefConfig(),
    val dailyBriefs: List<ProAlertsAndBriefEngine.MorningDailyBrief> = emptyList(),
    val statusMessage: String? = null,
)

/**
 * Round 6 Task-Scoped ViewModel orchestrating Market Research Tools, Progressive Index Refresh,
 * Unified CNN Sentiment, Disclosures (22 13F / Form 4 / PTR), Polymarket Events, Empty-Default Watchlist,
 * Point-in-Time Portfolio Risk Backtest, Core 7 Index Drawdown, On-Demand Single-Fund Quota & Daily Brief.
 * (Social Sentiment cleanly removed per Round 6 §16.3.)
 */
class Round5ProViewModel(
    private val container: GildstepAppContainer,
) : ViewModel() {

    private val _uiState = MutableStateFlow(Round5ProUiState())
    val uiState: StateFlow<Round5ProUiState> = _uiState.asStateFlow()

    private var watchlistSearchJob: Job? = null
    private val watchlistSearchVersion = AtomicLong(0L)
    private val manualOcrDocVersions = ConcurrentHashMap<String, Long>()
    private val ptrOcrTaskSeq = AtomicLong(0L)
    private val ptrImportMutex = Mutex()

    init {
        loadPersistedLocalState()
        viewModelScope.launch {
            container.preferencesRepo.preferences.collectLatest { prefs ->
                _uiState.update {
                    it.copy(
                        marketDataSourcePreference = prefs.marketDataSourcePreference,
                        preferredHeatmapAreaMode = prefs.preferredHeatmapAreaMode,
                    )
                }
            }
        }
    }

    fun setMarketDataSourcePreference(pref: MarketDataSourcePreference) {
        viewModelScope.launch {
            container.preferencesRepo.update { it.copy(marketDataSourcePreference = pref) }
            container.notifyPreferencesChanged()
            refreshIndicesAndOvernight()
        }
    }

    fun runMarketSourceProbes() {
        if (_uiState.value.isProbingSources) return
        viewModelScope.launch {
            _uiState.update { it.copy(isProbingSources = true) }
            val probes = runCatching { container.marketSourceProbeService.probeAll() }.getOrDefault(emptyList())
            _uiState.update { it.copy(isProbingSources = false, marketSourceProbes = probes) }
        }
    }

    fun setPreferredHeatmapAreaMode(mode: String) {
        viewModelScope.launch {
            container.preferencesRepo.update { it.copy(preferredHeatmapAreaMode = mode) }
        }
    }

    private fun allowOnline(): Boolean = container.preferencesRepo.preferences.value.allowOnlineSymbolSearch
    private fun isZh(): Boolean = container.preferencesRepo.preferences.value.locale == AppLocale.ZH_CN

    fun loadPersistedLocalState() {
        viewModelScope.launch {
            val bookmarks = container.preferencesRepo.listPredictionBookmarks()
            val watchlistEntries = container.preferencesRepo.listCustomWatchlistEntries()
            val subs = container.preferencesRepo.listDisclosureSubscriptions()
            val custom13F = container.preferencesRepo.listCustom13FInstitutions()
            val importedPtr = container.preferencesRepo.listImportedPtrTrades()
            val inbox = container.preferencesRepo.listDisclosureInbox()
            val ddRules = container.preferencesRepo.listDrawdownAlertRules()
            val briefCfg = container.preferencesRepo.loadDailyBriefConfig()
            val briefs = container.preferencesRepo.listMorningDailyBriefs()
            val institutions = container.disclosureDirectoryService.flagship22Institutions(custom13F)
            val heldUsSymbols = runCatching {
                container.accountRepo.listAssets()
                    .filter { !it.archived && it.market.equals("US", ignoreCase = true) }
                    .map { it.symbol.trim().uppercase() }
                    .toSet()
            }.getOrDefault(emptySet())
            val dynamicForm4 = container.disclosureDirectoryService.buildForm4Directory(heldUsSymbols)

            _uiState.update {
                it.copy(
                    bookmarkedPredictionIds = bookmarks,
                    watchlistEntries = watchlistEntries,
                    customWatchlistCodes = watchlistEntries.map { e -> e.symbol },
                    disclosureSubscriptions = subs,
                    institutions13F = institutions,
                    form4Directory = dynamicForm4,
                    ptrTrades = importedPtr,
                    disclosureInbox = inbox,
                    drawdownRules = ddRules,
                    dailyBriefConfig = briefCfg,
                    dailyBriefs = briefs,
                )
            }
            if (watchlistEntries.isNotEmpty()) {
                refreshWatchlistQuotes(watchlistEntries)
            }
        }
    }

    fun refreshWatchlistQuotes(
        entriesOverride: List<PreferencesRepository.WatchlistEntry>? = null,
    ) {
        val entries = entriesOverride ?: _uiState.value.watchlistEntries
        if (entries.isEmpty() || !allowOnline()) return
        viewModelScope.launch {
            val sem = Semaphore(4)
            val fetched = withContext(Dispatchers.IO) {
                val out = linkedMapOf<String, WatchlistLiveQuote>()
                coroutineScope {
                    entries.map { entry ->
                        async {
                            sem.withPermit {
                                val identity = InstrumentIdentityResolver.resolve(
                                    symbol = entry.symbol,
                                    market = entry.market,
                                    assetType = if (entry.assetClass == "mutual_fund") "mutual_fund" else null,
                                    currencyOverride = entry.currency,
                                )
                                val quote = runCatching { container.marketQuoteService.fetchQuote(identity) }.getOrNull()
                                if (quote != null && quote.priceScaled > 0L) {
                                    val wlItem = WatchlistLiveQuote(
                                        symbol = entry.symbol.uppercase(),
                                        market = entry.market,
                                        priceScaled = quote.priceScaled,
                                        changeBps = quote.changeBps,
                                        currency = quote.currency,
                                        source = quote.source,
                                        fetchedAtUtc = quote.fetchedAt,
                                    )
                                    val canonicalKey = watchlistKey(entry.market, entry.symbol)
                                    synchronized(out) {
                                        out[canonicalKey] = wlItem
                                    }
                                }
                            }
                        }
                    }.awaitAll()
                }
                out
            }
            if (fetched.isNotEmpty()) {
                _uiState.update { cur -> cur.copy(watchlistQuotesBySymbol = cur.watchlistQuotesBySymbol + fetched) }
            }
        }
    }

    // ---- Batch 1 & 4: Progressive Bounded Concurrent Index & Extended Quotes Refresh ----
    fun refreshIndicesAndOvernight() {
        viewModelScope.launch {
            _uiState.update { it.copy(isLoading = true) }
            val online = allowOnline()

            // Stage 1 (Highest Priority): Top 3 US indices paint immediately!
            val top3 = container.round5MarketFeedService.fetchPriorityIndices(setOf("NDX", "SPX", "DJI"), allowOnline = online)
            mergeCategorizedIndicesPreservingValid(top3)

            // Stage 2: Top 30 Flagship US quotes (real price + % change + real marketCapUsd for 3-mode Heatmap!)
            val extended = container.round5MarketFeedService.fetchExtendedUsQuotes(
                symbols = Round5MarketFeedService.TOP_30_US_HEATMAP_SYMBOLS,
                allowOnline = online,
            )
            if (extended.isNotEmpty()) {
                _uiState.update { cur -> cur.copy(extendedUsQuotes = cur.extendedUsQuotes + extended) }
            }

            val fullDirectory = container.round5MarketFeedService.fetchCategorizedIndicesDirectory(allowOnline = online)
            mergeCategorizedIndicesPreservingValid(fullDirectory)

            // Update non-sensitive public index summary for Glance widget & Ongoing Notification
            val curIndices = _uiState.value.categorizedIndices
            val ndx = curIndices.firstOrNull { it.code == "NDX" }?.changeBps
            val spx = curIndices.firstOrNull { it.code == "SPX" }?.changeBps
            val pubLine = listOfNotNull(
                ndx?.let { "NDX ${PrivacyFormatters.formatReturnBps(it)}" },
                spx?.let { "SPX ${PrivacyFormatters.formatReturnBps(it)}" },
            ).joinToString(" · ").takeIf { it.isNotBlank() }
            if (pubLine != null) {
                container.updatePublicMarketSummaryText(pubLine)
                container.refreshSafeWidgetStatusAsync()
            }
            _uiState.update { it.copy(isLoading = false) }
        }
    }

    private fun mergeCategorizedIndicesPreservingValid(incoming: List<CategorizedIndexItem>) {
        if (incoming.isEmpty()) return
        val incomingByCode = incoming.associateBy { it.code.uppercase() }
        _uiState.update { cur ->
            val merged = cur.categorizedIndices.map { existing ->
                val fresh = incomingByCode[existing.code.uppercase()] ?: return@map existing
                // Retain last valid live snapshot with its timestamp on transient error!
                if (fresh.dataQuality == DataQuality.CONFIRMED && fresh.lastPrice != null) {
                    fresh
                } else if (existing.dataQuality == DataQuality.CONFIRMED && existing.lastPrice != null) {
                    existing
                } else {
                    fresh
                }
            }
            cur.copy(categorizedIndices = merged)
        }
    }

    // ---- Batch 4: Monthly Matrix (^NDX default, ^GSPC, QQQ adjclose, ^XNDX) ----
    fun loadMonthlyMatrix(symbol: String = _uiState.value.selectedMatrixSymbol) {
        viewModelScope.launch {
            _uiState.update { it.copy(selectedMatrixSymbol = symbol, isLoadingMatrix = true) }
            val snap = container.round5MarketFeedService.fetchMonthlyMatrix(symbol = symbol, allowOnline = allowOnline())
            _uiState.update { it.copy(isLoadingMatrix = false, monthlyMatrix = snap) }
        }
    }

    // ---- Batch 4 + Round 7: 8-Dimension US Market Sentiment Cockpit & Unified CNN Trend ----
    fun loadSentimentCockpit() {
        viewModelScope.launch {
            _uiState.update { it.copy(isLoadingSentimentCockpit = true, isLoadingFearGreedTrend = true) }
            val cockpit = container.round5MarketFeedService.fetchUsSentimentCockpit(allowOnline = allowOnline())
            val cnnDim = cockpit[UsSentimentDimensionId.CNN_FEAR_GREED]
            val cnnTrend = if (cnnDim != null && cnnDim.dataQuality == DataQuality.CONFIRMED) {
                FearGreedTrendResult(
                    points = cnnDim.points.map { pt ->
                        FearGreedHistoryPoint(
                            dateIso = pt.dateIso,
                            score = pt.value.roundToInt().coerceIn(0, 100),
                            rating = pt.rating,
                            scoreExact = pt.value,
                        )
                    },
                    dataQuality = DataQuality.CONFIRMED,
                    currentSnapshot = cnnDim.cnnSnapshot,
                    fetchedAtUtc = cnnDim.fetchedAtUtc,
                )
            } else {
                null
            }
            _uiState.update { cur ->
                val mergedCockpit = cur.sentimentCockpit.toMutableMap()
                cockpit.forEach { (id, snap) ->
                    val prev = mergedCockpit[id]
                    // Graceful per-card degradation: preserve last valid confirmed snapshot on transient failure
                    mergedCockpit[id] = if (snap.dataQuality == DataQuality.CONFIRMED || prev?.dataQuality != DataQuality.CONFIRMED) {
                        snap
                    } else {
                        prev
                    }
                }
                val effectiveTrend = cnnTrend ?: cur.fearGreedTrend
                cur.copy(
                    isLoadingSentimentCockpit = false,
                    isLoadingFearGreedTrend = false,
                    sentimentCockpit = mergedCockpit,
                    fearGreedTrend = effectiveTrend,
                )
            }
        }
    }

    fun loadFearGreed1YTrend() {
        loadSentimentCockpit()
    }

    // ---- Batch 5: Prediction Markets (Read-Only Polymarket + Independent Bookmarks) ----
    fun loadPredictionMarkets() {
        viewModelScope.launch {
            _uiState.update { it.copy(isLoadingPredictions = true) }
            val feed = container.predictionMarketService.fetchEvents(
                allowOnline = allowOnline(),
                bookmarkedIds = _uiState.value.bookmarkedPredictionIds,
            )
            _uiState.update { it.copy(isLoadingPredictions = false, predictionFeed = feed) }
        }
    }

    fun togglePredictionBookmark(eventId: String) {
        viewModelScope.launch {
            val next = runCatching { container.preferencesRepo.togglePredictionBookmark(eventId) }
                .getOrElse { _uiState.value.bookmarkedPredictionIds }
            _uiState.update { it.copy(bookmarkedPredictionIds = next) }
        }
    }

    fun selectPredictionEvent(event: PredictionEventSummary?) {
        _uiState.update { it.copy(selectedPredictionEvent = event, predictionHistories = emptyList()) }
        if (event != null) {
            loadPredictionEventHistory(event, _uiState.value.predictionHistoryRange)
        }
    }

    fun selectPredictionHistoryRange(range: PredictionHistoryRange) {
        _uiState.update { it.copy(predictionHistoryRange = range) }
        _uiState.value.selectedPredictionEvent?.let { ev ->
            loadPredictionEventHistory(ev, range)
        }
    }

    private fun loadPredictionEventHistory(event: PredictionEventSummary, range: PredictionHistoryRange) {
        viewModelScope.launch {
            _uiState.update { it.copy(isLoadingPredictionHistory = true) }
            val series = container.predictionMarketService.fetchOutcomeHistories(
                outcomes = event.outcomes,
                range = range,
                allowOnline = allowOnline(),
            )
            _uiState.update { it.copy(isLoadingPredictionHistory = false, predictionHistories = series) }
        }
    }

    // ---- Batch 5: 13F / Form 4 / PTR Disclosures, Subscriptions & Inbox ----
    fun inspect13FInstitution(inst: Flagship13FInstitution) {
        viewModelScope.launch {
            _uiState.update { it.copy(isLoading13FDetail = true, selected13FDetail = null) }
            val detail = container.disclosureDirectoryService.fetch13FQuarterlyDetail(inst, allowOnline = allowOnline())
            _uiState.update { it.copy(isLoading13FDetail = false, selected13FDetail = detail) }
            if (detail.dataQuality == DataQuality.CONFIRMED && inst.cik in _uiState.value.disclosureSubscriptions) {
                val period = detail.latestReportPeriod ?: LocalDate.now().toString()
                val item = ProAlertsAndBriefEngine.DisclosureInboxItem(
                    filingId = "13f-${inst.cik}-$period",
                    category = "13F",
                    entityId = inst.cik,
                    entityName = if (isZh()) inst.nameZh else inst.nameEn,
                    periodOrDate = period,
                    summaryZh = if (detail.comparisonAvailable) {
                        "${inst.nameZh} $period：新建仓 ${detail.newCount} · 增持 ${detail.increasedCount} · 减持 ${detail.decreasedCount} · 清仓 ${detail.exitedCount}"
                    } else {
                        "${inst.nameZh} $period 季报已公布（共 ${detail.holdings.size} 项持仓）"
                    },
                    summaryEn = if (detail.comparisonAvailable) {
                        "${inst.nameEn} $period: ${detail.newCount} new, ${detail.increasedCount} inc, ${detail.decreasedCount} dec, ${detail.exitedCount} exit"
                    } else {
                        "${inst.nameEn} $period 13F-HR filed (${detail.holdings.size} holdings)"
                    },
                    sourceUrl = detail.filingUrl ?: inst.secBrowseUrl,
                    createdAtUtc = Instant.now().toString(),
                )
                val (merged, _) = ProAlertsAndBriefEngine.mergeDisclosureInboxItems(_uiState.value.disclosureInbox, listOf(item))
                runCatching { container.preferencesRepo.saveDisclosureInbox(merged) }
                _uiState.update { it.copy(disclosureInbox = merged) }
            }
        }
    }

    fun clearSelected13FDetail() {
        _uiState.update { it.copy(selected13FDetail = null) }
    }

    fun inspectForm4Executive(grp: Form4ExecutiveGroup) {
        viewModelScope.launch {
            _uiState.update { it.copy(isLoadingForm4Detail = true, selectedForm4Detail = grp) }
            val trades = container.disclosureDirectoryService.fetchForm4FilingsForCik(
                cik = grp.cik,
                fallbackGroup = grp,
                allowOnline = allowOnline(),
            )
            val latestPostShares = trades.firstOrNull { it.postTradeShares != null }?.postTradeShares
            val latestCode = trades.firstOrNull()?.actionCode ?: grp.latestActionCode
            val latestDate = trades.firstOrNull()?.txDateIso ?: grp.latestDateIso
            _uiState.update {
                it.copy(
                    isLoadingForm4Detail = false,
                    selectedForm4Detail = grp.copy(
                        trades = trades,
                        tradeCount = trades.size,
                        latestActionCode = latestCode,
                        latestDateIso = latestDate,
                        latestPostTradeShares = latestPostShares,
                    ),
                )
            }
        }
    }

    fun clearSelectedForm4Detail() {
        _uiState.update { it.copy(selectedForm4Detail = null) }
    }

    // ---- Round 7 Wave 1: Live House Clerk 2026 PTR ZIP Directory + PDF Parser + Offline ML Kit OCR ----
    fun loadHouseClerkPtrDirectory() {
        if (_uiState.value.isLoadingHousePtrDirectory) return
        viewModelScope.launch {
            _uiState.update { it.copy(isLoadingHousePtrDirectory = true) }
            val members = runCatching {
                container.disclosureDirectoryService.fetchHouseClerk2026PtrDirectory(allowOnline = allowOnline(), year = 2026)
            }.getOrDefault(emptyList())
            _uiState.update { cur ->
                cur.copy(
                    isLoadingHousePtrDirectory = false,
                    housePtrDirectory = if (members.isNotEmpty()) members else cur.housePtrDirectory,
                )
            }
        }
    }

    fun inspectHouseMember(member: HouseMemberPtrDirectoryItem) {
        _uiState.update { it.copy(selectedHouseMember = member) }
        if (!allowOnline()) return
        val toParse = member.filings.filter { it.filingType == "P" }.take(3)
        if (toParse.isEmpty()) return
        viewModelScope.launch {
            val parsedMap = withContext(Dispatchers.IO) {
                val out = linkedMapOf<String, PtrPdfParseResult>()
                val sem = Semaphore(2)
                coroutineScope {
                    toParse.map { f ->
                        async {
                            sem.withPermit {
                                val res = runCatching {
                                    container.disclosureDirectoryService.fetchAndParsePtrPdf(f, allowOnline = true)
                                }.getOrNull()
                                if (res != null) {
                                    synchronized(out) { out[f.docId] = res }
                                }
                            }
                        }
                    }.awaitAll()
                }
                out
            }
            if (parsedMap.isNotEmpty()) {
                _uiState.update { cur ->
                    // P1 #24: Never overwrite ANY manual offline OCR attempt (including download/render error or partial result)
                    val filteredMap = parsedMap.filterKeys { docId ->
                        docId !in cur.ocrBusyDocIds &&
                            !manualOcrDocVersions.containsKey(docId) &&
                            cur.parsedPtrByDocId[docId]?.ocrAttempted != true
                    }
                    val extractedTrades = filteredMap.values.flatMap { it.trades }
                    val mergedPtr = (extractedTrades + cur.ptrTrades)
                        .distinctBy { "${it.personName}|${it.ticker}|${it.txDateIso}|${it.txType}|${it.amountRangeRaw}" }
                    cur.copy(
                        parsedPtrByDocId = cur.parsedPtrByDocId + filteredMap,
                        ptrTrades = mergedPtr,
                    )
                }
            }
        }
    }

    fun clearSelectedHouseMember() {
        _uiState.update { it.copy(selectedHouseMember = null) }
    }

    /**
     * 1-tap Offline ML Kit OCR extraction for scanned House Clerk PTR image PDFs (zero GMS, strictly on-device!):
     * Downloads PDF to cache dir -> renders up to 5 pages via `PdfRenderer` -> runs lazy `OcrEngine.recognizeRawText`
     * (combining with any embedded electronic PDF text) -> NEVER swallows exceptions silently -> persists extracted trades!
     */
    fun runOfflineOcrOnScannedPtrPdf(filing: HouseClerkFilingRef) {
        if (filing.docId in _uiState.value.ocrBusyDocIds) return
        if (container.lockManager.isLocked) return
        val taskVersion = ptrOcrTaskSeq.incrementAndGet()
        if (manualOcrDocVersions.size >= 32 && !manualOcrDocVersions.containsKey(filing.docId)) {
            val oldestKey = manualOcrDocVersions.minByOrNull { it.value }?.key
            if (oldestKey != null) manualOcrDocVersions.remove(oldestKey)
        }
        manualOcrDocVersions[filing.docId] = taskVersion
        val job = viewModelScope.launch {
            _uiState.update { it.copy(ocrBusyDocIds = it.ocrBusyDocIds + filing.docId) }
            try {
                val result: PtrPdfParseResult = withContext(Dispatchers.IO) {
                    currentCoroutineContext().ensureActive()
                    val pdfBytes = try {
                        container.disclosureDirectoryService.downloadPtrPdfBytes(filing.pdfUrl)
                    } catch (ce: CancellationException) {
                        throw ce
                    } catch (_: Throwable) {
                        null
                    }
                    if (pdfBytes == null || pdfBytes.isEmpty()) {
                        return@withContext PtrPdfParseResult(
                            docId = filing.docId,
                            pdfUrl = filing.pdfUrl,
                            trades = emptyList(),
                            activeDisclosedTickers = emptyList(),
                            isScannedPdf = true,
                            rawExtractedPreview = "",
                            ocrAttempted = true,
                            ocrEngineUsed = false,
                            ocrErrorDetail = "DOWNLOAD_FAILED",
                            pagesScanned = 0,
                            totalPages = 0,
                            succeededPages = 0,
                            failedPages = 0,
                            truncated = false,
                            ocrStatus = "FAILED",
                        )
                    }

                    val electronicText = runCatching {
                        container.disclosureDirectoryService.extractElectronicPdfText(pdfBytes)
                    }.getOrDefault("")

                    val tmpFile = File(container.appContext.cacheDir, "ptr_${filing.docId}.pdf")
                    val ocrCombined = StringBuilder()
                    var pagesScanned = 0
                    var totalPages = 0
                    var succeededPages = 0
                    var failedPages = 0
                    var truncated = false
                    var ocrEngineUsed = false
                    var errorDetail: String? = null

                    try {
                        tmpFile.writeBytes(pdfBytes)
                        ParcelFileDescriptor.open(tmpFile, ParcelFileDescriptor.MODE_READ_ONLY).use { pfd ->
                            PdfRenderer(pfd).use { renderer ->
                                totalPages = renderer.pageCount
                                val maxPages = minOf(totalPages, 5)
                                truncated = totalPages > maxPages
                                for (pageIdx in 0 until maxPages) {
                                    currentCoroutineContext().ensureActive()
                                    try {
                                        renderer.openPage(pageIdx).use { page ->
                                            val w = (page.width * 2).coerceIn(600, 1800)
                                            val h = (page.height * 2).coerceIn(800, 2400)
                                            val bmp = createBitmap(w, h)
                                            var handedToOcr = false
                                            try {
                                                val canvas = Canvas(bmp)
                                                canvas.drawColor(AndroidColor.WHITE)
                                                page.render(bmp, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
                                                pagesScanned += 1
                                                currentCoroutineContext().ensureActive()
                                                ocrEngineUsed = true
                                                handedToOcr = true
                                                // Bitmap recycled strictly AFTER ML Kit task settles (even on cancellation!)
                                                val rec = container.ocrEngine.recognizeRawTextAndRecycle(bmp)
                                                succeededPages += 1
                                                if (rec.fullText.isNotBlank()) {
                                                    ocrCombined.append(rec.fullText).append('\n')
                                                }
                                            } finally {
                                                if (!handedToOcr && !bmp.isRecycled) {
                                                    runCatching { bmp.recycle() }
                                                }
                                            }
                                        }
                                    } catch (ce: CancellationException) {
                                        throw ce
                                    } catch (pageErr: Throwable) {
                                        // P1 #23: Count open/render/OCR failures per page cleanly!
                                        failedPages += 1
                                        if (errorDetail == null) {
                                            errorDetail = "OCR_PAGE_ERROR: ${pageErr.message ?: pageErr.javaClass.simpleName}"
                                        }
                                    }
                                }
                            }
                        }
                    } catch (ce: CancellationException) {
                        throw ce
                    } catch (renderErr: Throwable) {
                        val remainingFailed = (minOf(totalPages.coerceAtLeast(1), 5) - succeededPages - failedPages).coerceAtLeast(1)
                        failedPages += remainingFailed
                        if (errorDetail == null) {
                            errorDetail = "PDF_RENDER_FAILED: ${renderErr.message ?: renderErr.javaClass.simpleName}"
                        }
                    } finally {
                        runCatching { tmpFile.delete() }
                    }

                    val combinedText = buildString {
                        if (ocrCombined.isNotBlank()) append(ocrCombined.toString().trim())
                        if (electronicText.isNotBlank()) {
                            if (isNotEmpty()) append("\n\n")
                            append(electronicText.trim())
                        }
                    }

                    val parsed = container.disclosureDirectoryService.parsePtrExtractedText(
                        extractedText = combinedText,
                        docId = filing.docId,
                        pdfUrl = filing.pdfUrl,
                        memberName = filing.memberName,
                        stateDst = filing.stateDst,
                        fallbackDateIso = filing.filingDateIso,
                    )
                    // P1 #23/#24: ONLY emit SUCCESS when ALL target pages succeeded (`failedPages == 0 && !truncated && errorDetail == null`)!
                    val computedStatus = when {
                        succeededPages > 0 && (failedPages > 0 || truncated || errorDetail != null) -> "PARTIAL_SUCCESS"
                        succeededPages > 0 && failedPages == 0 && !truncated && errorDetail == null -> "SUCCESS"
                        failedPages > 0 || errorDetail != null -> "FAILED"
                        combinedText.isNotBlank() -> "SUCCESS"
                        else -> "EMPTY"
                    }
                    val finalError = when {
                        failedPages > 0 -> errorDetail ?: "PARTIAL_PAGE_OCR_ERROR:$failedPages/$totalPages"
                        truncated -> "PDF_TRUNCATED:$pagesScanned/$totalPages"
                        errorDetail != null -> errorDetail
                        else -> null
                    }
                    parsed.copy(
                        isScannedPdf = parsed.trades.isEmpty() && combinedText.isBlank(),
                        rawExtractedPreview = combinedText.take(1200),
                        ocrAttempted = true,
                        ocrEngineUsed = ocrEngineUsed,
                        ocrErrorDetail = finalError,
                        pagesScanned = pagesScanned,
                        totalPages = totalPages,
                        succeededPages = succeededPages,
                        failedPages = failedPages,
                        truncated = truncated,
                        ocrStatus = computedStatus,
                    )
                }

                if (manualOcrDocVersions[filing.docId] != taskVersion) return@launch

                var mergedForPersist: List<PtrPoliticianTrade>? = null
                _uiState.update { cur ->
                    val mergedPtr = (result.trades + cur.ptrTrades)
                        .distinctBy { "${it.personName}|${it.ticker}|${it.txDateIso}|${it.txType}|${it.amountRangeRaw}" }
                    if (result.trades.isNotEmpty()) {
                        mergedForPersist = mergedPtr
                    }
                    val statusTag = when {
                        result.isPartialOcr -> "PTR_OCR_PARTIAL:${result.succeededPages}/${result.totalPages}"
                        result.trades.isNotEmpty() -> "PTR_OCR_OK:${result.trades.size}"
                        result.ocrErrorDetail != null -> "PTR_OCR_FAILED:${result.ocrErrorDetail}"
                        result.rawExtractedPreview.isNotBlank() -> "PTR_OCR_TEXT_ONLY"
                        else -> "PTR_OCR_EMPTY"
                    }
                    cur.copy(
                        parsedPtrByDocId = cur.parsedPtrByDocId + (filing.docId to result),
                        ptrTrades = mergedPtr,
                        statusMessage = statusTag,
                    )
                }
                mergedForPersist?.let { toSave ->
                    try {
                        container.preferencesRepo.saveImportedPtrTrades(toSave)
                    } catch (ce: CancellationException) {
                        throw ce
                    } catch (_: Throwable) {
                        _uiState.update { it.copy(statusMessage = "PTR_PERSIST_FAILED") }
                    }
                }
            } finally {
                // Outermost finally guarantees ocrBusyDocIds is ALWAYS cleared even on CancellationException!
                _uiState.update { cur -> cur.copy(ocrBusyDocIds = cur.ocrBusyDocIds - filing.docId) }
            }
        }
        container.lockManager.registerSensitiveJob("ptr_ocr_${filing.docId}", job)
    }

    fun addCustom13FCik(cikRaw: String, nameRaw: String) {
        val digits = cikRaw.filter { it.isDigit() }
        if (digits.isEmpty()) return
        val cik10 = digits.padStart(10, '0')
        val name = nameRaw.trim().ifBlank { "CIK $cik10" }
        viewModelScope.launch {
            val inst = Flagship13FInstitution(
                cik = cik10,
                nameZh = name,
                nameEn = name,
                managerZh = "自定义机构",
                managerEn = "Custom Filer",
                style = "quant_other",
                bioZh = "用户自定义添加的 SEC EDGAR 13F 追踪机构。",
                bioEn = "User-added custom SEC EDGAR 13F filer.",
                isCustom = true,
            )
            val custom = container.preferencesRepo.addCustom13FInstitution(inst)
            val all = container.disclosureDirectoryService.flagship22Institutions(custom)
            _uiState.update { it.copy(institutions13F = all) }
        }
    }

    fun toggleDisclosureSubscription(entityId: String) {
        viewModelScope.launch {
            val next = runCatching { container.preferencesRepo.toggleDisclosureSubscription(entityId) }
                .getOrElse { _uiState.value.disclosureSubscriptions }
            _uiState.update { it.copy(disclosureSubscriptions = next) }
        }
    }

    data class PtrManualImportOutcome(
        val parsedCount: Int,
        val newlySavedCount: Int,
        val duplicateSkippedCount: Int,
        val rejectedRowCount: Int,
        val persisted: Boolean,
        val errorMessage: String? = null,
    )

    /**
     * P2 #7: Serialized suspend manual PTR importer that awaits real persistence BEFORE reporting
     * success, returns true newly-saved count (excluding pre-existing duplicates), and propagates
     * persistence failures cleanly so UI keeps draft + Retry!
     */
    suspend fun importPtrDisclosuresStrictAwait(rawText: String): PtrManualImportOutcome {
        val res = container.disclosureDirectoryService.importPtrTextStrict(rawText)
        if (res.imported.isEmpty()) {
            return PtrManualImportOutcome(
                parsedCount = 0,
                newlySavedCount = 0,
                duplicateSkippedCount = 0,
                rejectedRowCount = res.rejectedRowCount,
                persisted = true,
            )
        }
        return ptrImportMutex.withLock {
            val existing = _uiState.value.ptrTrades
            fun keyOf(t: PtrPoliticianTrade): String =
                "${t.personName}|${t.ticker}|${t.txDateIso}|${t.txType}|${t.amountRangeRaw}"
            val existingKeys = existing.map { keyOf(it) }.toSet()
            val uniqueIncoming = res.imported.distinctBy { keyOf(it) }
            val newlyAdded = uniqueIncoming.filter { keyOf(it) !in existingKeys }
            val merged = (uniqueIncoming + existing).distinctBy { keyOf(it) }
            try {
                container.preferencesRepo.saveImportedPtrTrades(merged)
                _uiState.update {
                    it.copy(
                        ptrTrades = merged,
                        statusMessage = "PTR_IMPORTED:${newlyAdded.size}",
                    )
                }
                PtrManualImportOutcome(
                    parsedCount = res.imported.size,
                    newlySavedCount = newlyAdded.size,
                    duplicateSkippedCount = res.imported.size - newlyAdded.size,
                    rejectedRowCount = res.rejectedRowCount,
                    persisted = true,
                )
            } catch (ce: CancellationException) {
                throw ce
            } catch (err: Throwable) {
                _uiState.update { it.copy(statusMessage = "PTR_PERSIST_FAILED") }
                PtrManualImportOutcome(
                    parsedCount = res.imported.size,
                    newlySavedCount = 0,
                    duplicateSkippedCount = 0,
                    rejectedRowCount = res.rejectedRowCount,
                    persisted = false,
                    errorMessage = err.message ?: "PERSIST_FAILED",
                )
            }
        }
    }

    fun importPtrDisclosuresStrict(rawText: String): PtrImportResult {
        val res = container.disclosureDirectoryService.importPtrTextStrict(rawText)
        if (res.imported.isNotEmpty()) {
            viewModelScope.launch {
                importPtrDisclosuresStrictAwait(rawText)
            }
        }
        return res
    }

    fun markDisclosureInboxItemRead(filingId: String) {
        viewModelScope.launch {
            val next = _uiState.value.disclosureInbox.map { item ->
                if (item.filingId == filingId) item.copy(read = true) else item
            }
            runCatching { container.preferencesRepo.saveDisclosureInbox(next) }
            _uiState.update { it.copy(disclosureInbox = next) }
        }
    }

    fun checkSubscribedDisclosuresNow() {
        viewModelScope.launch {
            val subs = _uiState.value.disclosureSubscriptions
            val insts = _uiState.value.institutions13F.filter { it.cik in subs }.take(4)
            if (insts.isEmpty()) {
                _uiState.update { it.copy(statusMessage = "NO_SUBSCRIPTIONS") }
                return@launch
            }
            _uiState.update { it.copy(isLoading = true) }
            val incoming = mutableListOf<ProAlertsAndBriefEngine.DisclosureInboxItem>()
            for (inst in insts) {
                val detail = container.disclosureDirectoryService.fetch13FQuarterlyDetail(inst, allowOnline = allowOnline())
                if (detail.dataQuality == DataQuality.CONFIRMED) {
                    val period = detail.latestReportPeriod ?: LocalDate.now().toString()
                    incoming += ProAlertsAndBriefEngine.DisclosureInboxItem(
                        filingId = "13f-${inst.cik}-$period",
                        category = "13F",
                        entityId = inst.cik,
                        entityName = if (isZh()) inst.nameZh else inst.nameEn,
                        periodOrDate = period,
                        summaryZh = if (detail.comparisonAvailable) {
                            "${inst.nameZh} $period：新建仓 ${detail.newCount} · 增持 ${detail.increasedCount} · 减持 ${detail.decreasedCount} · 清仓 ${detail.exitedCount}"
                        } else {
                            "${inst.nameZh} $period 季报已公布（${detail.holdings.size} 项持仓）"
                        },
                        summaryEn = if (detail.comparisonAvailable) {
                            "${inst.nameEn} $period: ${detail.newCount} new, ${detail.increasedCount} inc, ${detail.decreasedCount} dec, ${detail.exitedCount} exit"
                        } else {
                            "${inst.nameEn} $period 13F-HR filed (${detail.holdings.size} holdings)"
                        },
                        sourceUrl = detail.filingUrl ?: inst.secBrowseUrl,
                        createdAtUtc = Instant.now().toString(),
                    )
                }
            }
            val (merged, added) = ProAlertsAndBriefEngine.mergeDisclosureInboxItems(_uiState.value.disclosureInbox, incoming)
            runCatching { container.preferencesRepo.saveDisclosureInbox(merged) }
            _uiState.update { it.copy(isLoading = false, disclosureInbox = merged, statusMessage = "INBOX_SYNCED:${added.size}") }
        }
    }

    // ---- Batch 6 & Addendum A1: Empty-Default Watchlist + Type-to-Match Live Stock & Fund Search (P2 #6) ----
    fun onWatchlistSearchQueryChanged(query: String) {
        watchlistSearchJob?.cancel()
        val trimmed = query.trim()
        val reqVersion = watchlistSearchVersion.incrementAndGet()
        // P2 #6: Always immediately clear stale candidates on new query start and stamp query version!
        _uiState.update {
            it.copy(
                watchlistSearchQuery = query,
                watchlistSearchResults = emptyList(),
                isSearchingWatchlist = trimmed.isNotEmpty(),
                watchlistSearchQueryVersion = reqVersion,
                watchlistSearchResultsVersion = if (trimmed.isEmpty()) reqVersion else 0L,
            )
        }
        if (trimmed.isEmpty()) return
        watchlistSearchJob = viewModelScope.launch {
            val localAssets = try {
                container.accountRepo.listAssets()
            } catch (ce: CancellationException) {
                throw ce
            } catch (_: Throwable) {
                emptyList()
            }
            val local = withContext(Dispatchers.Default) {
                container.symbolSearchService.searchLocal(trimmed, localAssets, limit = 15)
            }
            if (watchlistSearchVersion.get() != reqVersion) return@launch
            _uiState.update { cur ->
                if (watchlistSearchVersion.get() == reqVersion && cur.watchlistSearchQuery.trim() == trimmed) {
                    cur.copy(
                        watchlistSearchResults = local,
                        watchlistSearchResultsVersion = reqVersion,
                    )
                } else {
                    cur
                }
            }
            if (allowOnline() && trimmed.length >= 1) {
                delay(200L)
                currentCoroutineContext().ensureActive()
                val online = try {
                    container.symbolSearchService.searchOnline(trimmed, allowOnline = true, limit = 15)
                } catch (ce: CancellationException) {
                    throw ce
                } catch (_: Throwable) {
                    emptyList()
                }
                if (watchlistSearchVersion.get() != reqVersion) return@launch
                val merged = container.symbolSearchService.mergeLocalAndOnlineResults(local, online, limit = 20)
                _uiState.update { cur ->
                    if (watchlistSearchVersion.get() == reqVersion && cur.watchlistSearchQuery.trim() == trimmed) {
                        cur.copy(
                            watchlistSearchResults = merged,
                            isSearchingWatchlist = false,
                            watchlistSearchResultsVersion = reqVersion,
                        )
                    } else {
                        cur
                    }
                }
            } else {
                if (watchlistSearchVersion.get() == reqVersion) {
                    _uiState.update { it.copy(isSearchingWatchlist = false, watchlistSearchResultsVersion = reqVersion) }
                }
            }
        }
    }

    fun addWatchlistItem(result: SymbolSearchResult) {
        viewModelScope.launch {
            val entry = PreferencesRepository.WatchlistEntry(
                symbol = result.symbol.trim().uppercase(),
                name = result.name,
                market = result.market,
                assetClass = if (result.market == "CN_OTC_FUND") "mutual_fund" else "equity",
                currency = result.currency,
            )
            val targetKey = watchlistKey(entry.market, entry.symbol)
            val deduped = _uiState.value.watchlistEntries.filterNot {
                watchlistKey(it.market, it.symbol) == targetKey
            } + entry
            val saved = container.preferencesRepo.saveCustomWatchlistEntries(deduped)
            _uiState.update {
                it.copy(
                    watchlistEntries = saved,
                    customWatchlistCodes = saved.map { e -> e.symbol },
                    watchlistSearchQuery = "",
                    watchlistSearchResults = emptyList(),
                )
            }
            refreshWatchlistQuotes(listOf(entry))
        }
    }

    fun removeWatchlistCode(code: String, market: String? = null) {
        val clean = code.trim().uppercase()
        val cleanMarket = market?.trim()?.uppercase()
        viewModelScope.launch {
            val next = _uiState.value.watchlistEntries.filterNot { entry ->
                entry.symbol.equals(clean, ignoreCase = true) &&
                    (cleanMarket.isNullOrEmpty() || entry.market.equals(cleanMarket, ignoreCase = true))
            }
            val saved = container.preferencesRepo.saveCustomWatchlistEntries(next)
            _uiState.update { cur ->
                val nextQuotes = if (!cleanMarket.isNullOrEmpty()) {
                    cur.watchlistQuotesBySymbol - watchlistKey(cleanMarket, clean)
                } else {
                    cur.watchlistQuotesBySymbol
                }
                cur.copy(
                    watchlistEntries = saved,
                    customWatchlistCodes = saved.map { e -> e.symbol },
                    watchlistQuotesBySymbol = nextQuotes,
                )
            }
        }
    }

    fun moveWatchlistCode(code: String, moveUp: Boolean, market: String? = null) {
        val clean = code.trim().uppercase()
        val cleanMarket = market?.trim()?.uppercase()
        viewModelScope.launch {
            val list = _uiState.value.watchlistEntries.toMutableList()
            val idx = list.indexOfFirst { entry ->
                entry.symbol.equals(clean, ignoreCase = true) &&
                    (cleanMarket.isNullOrEmpty() || entry.market.equals(cleanMarket, ignoreCase = true))
            }
            val target = if (moveUp) idx - 1 else idx + 1
            if (idx >= 0 && target in list.indices) {
                val tmp = list[target]
                list[target] = list[idx]
                list[idx] = tmp
                val saved = container.preferencesRepo.saveCustomWatchlistEntries(list)
                _uiState.update { it.copy(watchlistEntries = saved, customWatchlistCodes = saved.map { e -> e.symbol }) }
            }
        }
    }

    companion object {
        fun watchlistKey(market: String, symbol: String): String =
            "${market.trim().uppercase()}:${symbol.trim().uppercase()}"
    }

    // ---- Batch 6 & Addendum A1: On-Demand Single-Fund Multi-Quarter Evolution + Single-Fund Quota ----
    fun loadFundEvolution(fundCode: String) {
        val clean = fundCode.trim().uppercase().removeSuffix(".OF")
        if (clean.length != 6) return
        viewModelScope.launch {
            val evo = container.round5MarketFeedService.fetchFundMultiQuarterAndFullHoldings(clean, allowOnline = allowOnline())
            _uiState.update { cur ->
                cur.copy(fundEvolutionByCode = cur.fundEvolutionByCode + (clean to evo))
            }
        }
    }

    fun loadSingleFundQuota(fundCode: String) {
        val clean = fundCode.trim().uppercase().removeSuffix(".OF")
        if (clean.length != 6) return
        viewModelScope.launch {
            val item = runCatching {
                container.qdiiFetcher.fetchSingleFundQuota(clean, allowOnline = allowOnline())
            }.getOrNull() ?: return@launch
            _uiState.update { cur ->
                cur.copy(singleFundQuotaByCode = cur.singleFundQuotaByCode + (clean to item))
            }
        }
    }

    // ---- Batch 2 H-07 (R6-23, R6-24): Point-in-Time Cashflow-Adjusted TWR Portfolio Risk Backtest ----
    fun runPortfolioRiskBacktest(
        methodology: PortfolioRiskBacktestEngine.BacktestMethodology = _uiState.value.riskMethodology,
        benchmarkCode: String = _uiState.value.riskBenchmarkCode,
    ) {
        viewModelScope.launch {
            _uiState.update {
                it.copy(
                    riskMethodology = methodology,
                    riskBenchmarkCode = benchmarkCode,
                    isLoadingRiskBacktest = true,
                )
            }
            val result = withContext(Dispatchers.Default) {
                val prefs = container.preferencesRepo.preferences.value
                val accounts = container.accountRepo.listAccounts(includeArchived = false)
                val instruments = container.accountRepo.listInstruments()
                val assets = container.accountRepo.listAssets()
                val events = container.ledgerRepo.listAllEvents()
                val pos = container.ledgerRepo.listAllPositionEntries()
                val cash = container.ledgerRepo.listAllCashEntries()
                val quotes = container.ledgerRepo.listQuoteSnapshots()
                val histQuotes = container.ledgerRepo.listQuoteHistory()
                val fxHistory = container.ledgerRepo.listFxHistory()
                val today = LocalDate.now().toString()

                val activeEvents = events.filter { it.materializedStatus == "active" && it.eventType != "REVERSAL" }
                val dates = (activeEvents.map { it.businessDate } +
                    histQuotes.values.flatten().map { it.marketTradeDate } +
                    today)
                    .distinct()
                    .sorted()
                    .takeLast(90)

                val (benchSym, benchMkt, benchZh, benchEn) = when (benchmarkCode.uppercase()) {
                    "SPX" -> Quad("SPY", "US", "标普 500 (SPY 参考)", "S&P 500 (SPY Ref)")
                    "CSI300" -> Quad("510300", "CN_ETF", "沪深 300 (510300 参考)", "CSI 300 (510300 Ref)")
                    "HSI" -> Quad("03033", "HK", "恒生科技 (03033 参考)", "Hang Seng Tech (03033 Ref)")
                    else -> Quad("QQQ", "US", "纳斯达克 100 (QQQ 参考)", "Nasdaq-100 (QQQ Ref)")
                }

                val benchSeries: List<Pair<String, Double>> = if (allowOnline()) {
                    val hist = container.marketRadarService.fetchDcaHistoricalSeries(
                        symbol = benchSym,
                        market = benchMkt,
                        years = 1,
                        allowOnline = true,
                        assetCurrency = "USD",
                        baseCurrency = "USD",
                    )
                    hist.points.map { it.date to (it.priceScaled.toDouble() / 1_000_000.0) }
                } else {
                    emptyList()
                }

                // Point-in-time historical FX map for a given date `d` (strictly rateDate <= d; NEVER today's live FX!)
                fun historicalFxForDate(dateIso: String): Map<String, FxSnapshotRecord> {
                    val out = linkedMapOf<String, FxSnapshotRecord>()
                    fxHistory.forEach { (pair, rows) ->
                        val latest = rows.lastOrNull { it.rateDate <= dateIso && it.rateMicros > 0L } ?: return@forEach
                        val parts = pair.split("/")
                        val fromC = parts.getOrNull(0) ?: return@forEach
                        val toC = parts.getOrNull(1) ?: return@forEach
                        out[pair] = FxSnapshotRecord(
                            pair = pair,
                            fromCurrency = fromC,
                            toCurrency = toC,
                            rateMicros = latest.rateMicros,
                            source = latest.source,
                            isCnhOffshore = latest.isCnhOffshore,
                            referenceType = "historical",
                            observedAt = latest.observedAt,
                            firstAvailableAt = latest.firstAvailableAt,
                            fetchedAt = latest.observedAt,
                            quality = "confirmed",
                        )
                    }
                    return out
                }

                if (methodology == PortfolioRiskBacktestEngine.BacktestMethodology.CURRENT_WEIGHTS_SIMULATION) {
                    // Simulate holding TODAY'S weights over historical prices in `histQuotes`
                    val todaySummary = LedgerEngine.computePortfolioSummary(
                        scope = PortfolioScope.INVESTMENT,
                        asOfDate = today,
                        baseCurrency = prefs.baseCurrency,
                        accounts = accounts,
                        assets = assets,
                        events = events,
                        positionEntries = pos,
                        cashEntries = cash,
                        quoteSnapshots = quotes,
                        fxSnapshots = container.ledgerRepo.listFxSnapshots(),
                        instruments = instruments,
                    )
                    val valuedHoldings = todaySummary.holdings.filter { (it.marketValueBaseMinor ?: 0L) > 0L }
                    val totalVal = valuedHoldings.sumOf { it.marketValueBaseMinor ?: 0L }.toDouble()
                    val simSeries = mutableListOf<Pair<String, Double>>()
                    if (totalVal > 0.0) {
                        val instById = instruments.associateBy { it.id }
                        val priceMaps = valuedHoldings.map { h ->
                            val weight = (h.marketValueBaseMinor ?: 0L).toDouble() / totalVal
                            val key = instById[h.instrumentId]?.identityKey ?: h.instrumentId
                            val series = (histQuotes[h.instrumentId] ?: histQuotes[key]).orEmpty()
                                .associate { it.marketTradeDate to (it.priceScaled.toDouble() / 1_000_000.0) }
                            weight to series
                        }
                        val firstPriceByHolding = priceMaps.map { (_, m) -> m.entries.minByOrNull { it.key }?.value }
                        for (d in dates) {
                            var acc = 0.0
                            var coveredWeight = 0.0
                            priceMaps.forEachIndexed { idx, (w, m) ->
                                val baseP = firstPriceByHolding[idx] ?: return@forEachIndexed
                                val curP = m.entries.filter { it.key <= d }.maxByOrNull { it.key }?.value ?: return@forEachIndexed
                                if (baseP > 0.0) {
                                    acc += w * (curP / baseP) * 100.0
                                    coveredWeight += w
                                }
                            }
                            if (coveredWeight >= 0.50) {
                                simSeries += d to (acc / coveredWeight)
                            }
                        }
                    }
                    PortfolioRiskBacktestEngine.evaluate(
                        methodology = methodology,
                        portfolioNavSeries = simSeries,
                        benchmarkSeries = benchSeries,
                        benchmarkCode = benchmarkCode.uppercase(),
                        benchmarkLabelZh = benchZh,
                        benchmarkLabelEn = benchEn,
                    )
                } else {
                    // ACTUAL_HISTORICAL_PORTFOLIO: Genuine point-in-time historical valuation + Cashflow-Adjusted TWR!
                    val eventById = activeEvents.associateBy { it.id }
                    val externalCashFlowByDate = mutableMapOf<String, Long>()
                    cash.forEach { ce ->
                        val evt = eventById[ce.eventId] ?: return@forEach
                        if (evt.eventType in setOf("DEPOSIT", "WITHDRAW", "CONTRIBUTION", "OPENING_BALANCE")) {
                            val amtBase = if (ce.currency.equals(prefs.baseCurrency, ignoreCase = true)) {
                                ce.amountDeltaMinor
                            } else {
                                ce.baseAmountMinor
                            }
                            externalCashFlowByDate[evt.businessDate] = (externalCashFlowByDate[evt.businessDate] ?: 0L) + amtBase
                        }
                    }
                    pos.filter { it.pendingStatus == "settled" }.forEach { pe ->
                        val evt = eventById[pe.eventId] ?: return@forEach
                        if (evt.eventType in setOf("OPENING_POSITION", "OPENING_SNAPSHOT", "HOLDINGS_SNAPSHOT")) {
                            val amtBase = if (pe.currency.equals(prefs.baseCurrency, ignoreCase = true)) {
                                pe.grossAmountMinor
                            } else {
                                pe.baseAmountMinor
                            }
                            externalCashFlowByDate[evt.businessDate] = (externalCashFlowByDate[evt.businessDate] ?: 0L) + amtBase
                        }
                    }

                    val datedSnapshots = mutableListOf<PortfolioRiskBacktestEngine.DatedPortfolioValue>()
                    for (d in dates) {
                        val isPast = d < today
                        val fxForDate = if (isPast) historicalFxForDate(d) else container.ledgerRepo.listFxSnapshots()
                        val s = LedgerEngine.computePortfolioSummary(
                            scope = PortfolioScope.INVESTMENT,
                            asOfDate = d,
                            baseCurrency = prefs.baseCurrency,
                            accounts = accounts,
                            assets = assets,
                            events = events,
                            positionEntries = pos,
                            cashEntries = cash,
                            // Strictly NEVER pass today's live quotes for past historical dates (R6-24)!
                            quoteSnapshots = if (isPast) emptyMap() else quotes,
                            fxSnapshots = fxForDate,
                            historicalQuotesByInstrument = histQuotes,
                            asOfTimestampUtc = "${d}T23:59:59Z",
                            instruments = instruments,
                        )
                        if (s.totalAssetsBaseMinor > 0L) {
                            datedSnapshots += PortfolioRiskBacktestEngine.DatedPortfolioValue(
                                dateIso = d,
                                totalValueBase = s.totalAssetsBaseMinor.toDouble() / 100.0,
                                netExternalCashFlowBase = (externalCashFlowByDate[d] ?: 0L).toDouble() / 100.0,
                            )
                        }
                    }

                    PortfolioRiskBacktestEngine.evaluateWithCashFlows(
                        methodology = methodology,
                        snapshots = datedSnapshots,
                        benchmarkSeries = benchSeries,
                        benchmarkCode = benchmarkCode.uppercase(),
                        benchmarkLabelZh = benchZh,
                        benchmarkLabelEn = benchEn,
                    )
                }
            }
            _uiState.update { it.copy(isLoadingRiskBacktest = false, riskBacktestResult = result) }
        }
    }

    // ---- Batch 4 & 5: Core 7 Index Drawdown Rules & Morning Daily Brief ----
    fun toggleOrCreateDrawdownRule(symbol: String, nameZh: String, nameEn: String, enabled: Boolean) {
        val cleanSym = symbol.trim().uppercase()
        viewModelScope.launch {
            val cur = _uiState.value.drawdownRules
            val existing = cur.firstOrNull { it.symbol.equals(cleanSym, ignoreCase = true) }
            val updated = if (existing != null) {
                cur.map { if (it.id == existing.id) it.copy(enabled = enabled) else it }
            } else {
                cur + ProAlertsAndBriefEngine.DrawdownAlertRule(
                    id = "dd-${cleanSym.lowercase()}-${UUID.randomUUID().toString().take(6)}",
                    symbol = cleanSym,
                    displayNameZh = nameZh.ifBlank { cleanSym },
                    displayNameEn = nameEn.ifBlank { cleanSym },
                    triggerDrawdownBps = -1000,
                    rearmDrawdownBps = -500,
                    enabled = enabled,
                )
            }
            runCatching { container.preferencesRepo.saveDrawdownAlertRules(updated) }
            _uiState.update { it.copy(drawdownRules = updated) }
        }
    }

    fun upsertDrawdownRule(symbol: String, nameZh: String, nameEn: String, triggerPct: Int, rearmPct: Int) {
        val cleanSym = symbol.trim().uppercase()
        if (cleanSym.isBlank() || triggerPct <= 0) return
        viewModelScope.launch {
            val cur = _uiState.value.drawdownRules
            val existing = cur.firstOrNull { it.symbol.equals(cleanSym, ignoreCase = true) }
            val updated = if (existing != null) {
                cur.map {
                    if (it.id == existing.id) {
                        it.copy(
                            triggerDrawdownBps = -(triggerPct * 100),
                            rearmDrawdownBps = -(rearmPct.coerceIn(1, triggerPct) * 100),
                            enabled = true,
                        )
                    } else it
                }
            } else {
                cur + ProAlertsAndBriefEngine.DrawdownAlertRule(
                    id = "dd-${cleanSym.lowercase()}-${UUID.randomUUID().toString().take(6)}",
                    symbol = cleanSym,
                    displayNameZh = nameZh.ifBlank { cleanSym },
                    displayNameEn = nameEn.ifBlank { cleanSym },
                    triggerDrawdownBps = -(triggerPct * 100),
                    rearmDrawdownBps = -(rearmPct.coerceIn(1, triggerPct) * 100),
                    enabled = true,
                )
            }
            runCatching { container.preferencesRepo.saveDrawdownAlertRules(updated) }
            _uiState.update { it.copy(drawdownRules = updated) }
        }
    }

    fun deleteDrawdownRule(ruleId: String) {
        viewModelScope.launch {
            val updated = _uiState.value.drawdownRules.filterNot { it.id == ruleId }
            runCatching { container.preferencesRepo.saveDrawdownAlertRules(updated) }
            _uiState.update { it.copy(drawdownRules = updated) }
        }
    }

    fun evaluateDrawdownAlertsNow() {
        viewModelScope.launch {
            _uiState.update { it.copy(isLoading = true) }
            val core7 = container.round5MarketFeedService.fetchPriorityIndices(
                codes = Round5MarketFeedService.CORE_7_DRAWDOWN_CODES.toSet(),
                allowOnline = allowOnline(),
            )
            mergeCategorizedIndicesPreservingValid(core7)
            val ddByCode = _uiState.value.categorizedIndices
                .filter { it.dataQuality == DataQuality.CONFIRMED && it.peak52wVerified }
                .associate { it.code.uppercase() to it.drawdown52wBps }
            val nowUtc = Instant.now().toString()
            var firedCount = 0
            // R6-16: Missing/unverified market data NEVER fires, resets, or mutates rule state!
            val updated = _uiState.value.drawdownRules.map { rule ->
                val obs = ddByCode[rule.symbol.uppercase()]
                val eval = ProAlertsAndBriefEngine.evaluateDrawdownRule(rule, obs, nowUtc)
                if (eval.didFireNow) firedCount += 1
                eval.updatedRule
            }
            runCatching { container.preferencesRepo.saveDrawdownAlertRules(updated) }
            _uiState.update {
                it.copy(
                    isLoading = false,
                    drawdownRules = updated,
                    statusMessage = "DRAWDOWN_EVAL:$firedCount",
                )
            }
        }
    }

    fun updateDailyBriefConfig(enabled: Boolean, pushHour: Int, pushMinute: Int, nasdaqThresholdBps: Int) {
        val cfg = ProAlertsAndBriefEngine.DailyBriefConfig(
            enabled = enabled,
            pushHour = pushHour.coerceIn(0, 23),
            pushMinute = pushMinute.coerceIn(0, 59),
            nasdaqMoveThresholdBps = nasdaqThresholdBps.coerceIn(50, 1000),
        )
        viewModelScope.launch {
            runCatching { container.preferencesRepo.saveDailyBriefConfig(cfg) }
            _uiState.update { it.copy(dailyBriefConfig = cfg) }
        }
    }

    fun generateDailyBriefNow() {
        viewModelScope.launch {
            _uiState.update { it.copy(isLoading = true) }
            val brief = withContext(Dispatchers.Default) {
                val prefs = container.preferencesRepo.preferences.value
                val today = LocalDate.now().toString()
                val summary = LedgerEngine.computePortfolioSummary(
                    scope = PortfolioScope.INVESTMENT,
                    asOfDate = today,
                    baseCurrency = prefs.baseCurrency,
                    accounts = container.accountRepo.listAccounts(includeArchived = false),
                    assets = container.accountRepo.listAssets(),
                    events = container.ledgerRepo.listAllEvents(),
                    positionEntries = container.ledgerRepo.listAllPositionEntries(),
                    cashEntries = container.ledgerRepo.listAllCashEntries(),
                    quoteSnapshots = container.ledgerRepo.listQuoteSnapshots(),
                    fxSnapshots = container.ledgerRepo.listFxSnapshots(),
                    instruments = container.accountRepo.listInstruments(),
                )
                val indices = container.qdiiFetcher.fetchMajorIndexSnapshots(allowOnline = allowOnline())
                ProAlertsAndBriefEngine.generateMorningDailyBrief(
                    dateIso = today,
                    baseCurrency = prefs.baseCurrency,
                    portfolioDailyPnlBaseMinor = summary.dailyPnlBaseMinor,
                    portfolioDailyReturnBps = summary.dailyReturnBps,
                    holdings = summary.holdings,
                    majorIndices = indices,
                    config = _uiState.value.dailyBriefConfig,
                )
            }
            val saved = runCatching { container.preferencesRepo.saveMorningDailyBrief(brief) }.getOrDefault(listOf(brief))
            val (nTitle, nBody) = ProAlertsAndBriefEngine.formatPrivacySafeDailyBriefNotification(brief, isZh())
            container.liveValuationNotificationManager.postPrivacySafeAlert(
                notificationId = LiveValuationNotificationManager.NOTIFICATION_ID_DAILY_BRIEF,
                title = nTitle,
                body = nBody,
                isZh = isZh(),
            )
            _uiState.update { it.copy(isLoading = false, dailyBriefs = saved, statusMessage = "BRIEF_GENERATED") }
        }
    }

    private data class Quad<A, B, C, D>(val first: A, val second: B, val third: C, val fourth: D)
}
