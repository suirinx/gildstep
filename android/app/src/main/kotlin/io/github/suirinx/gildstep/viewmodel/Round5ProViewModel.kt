package io.github.suirinx.gildstep.viewmodel

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import io.github.suirinx.gildstep.domain.PrivacyFormatters
import io.github.suirinx.gildstep.domain.analytics.DataQuality
import io.github.suirinx.gildstep.domain.analytics.PortfolioRiskBacktestEngine
import io.github.suirinx.gildstep.domain.analytics.ProAlertsAndBriefEngine
import io.github.suirinx.gildstep.domain.ledger.LedgerEngine
import io.github.suirinx.gildstep.market.CategorizedIndexItem
import io.github.suirinx.gildstep.market.DisclosureDirectoryService
import io.github.suirinx.gildstep.market.FearGreedTrendResult
import io.github.suirinx.gildstep.market.Flagship13FInstitution
import io.github.suirinx.gildstep.market.Form4ExecutiveGroup
import io.github.suirinx.gildstep.market.FundMultiQuarterEvolution
import io.github.suirinx.gildstep.market.PredictionEventSummary
import io.github.suirinx.gildstep.market.PredictionHistoryRange
import io.github.suirinx.gildstep.market.PredictionMarketsFeedResult
import io.github.suirinx.gildstep.market.PredictionOutcomeHistorySeries
import io.github.suirinx.gildstep.market.PtrPoliticianTrade
import io.github.suirinx.gildstep.market.Round5MarketFeedService
import io.github.suirinx.gildstep.market.Sec13FQuarterlyDetail
import io.github.suirinx.gildstep.market.SocialSentimentSnapshot
import io.github.suirinx.gildstep.market.UsExtendedQuoteSnapshot
import io.github.suirinx.gildstep.market.XndxMonthlyMatrixSnapshot
import io.github.suirinx.gildstep.model.AppLocale
import io.github.suirinx.gildstep.model.PortfolioScope
import io.github.suirinx.gildstep.notifications.LiveValuationNotificationManager
import java.time.Instant
import java.time.LocalDate
import java.util.UUID
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

data class Round5ProUiState(
    val isLoading: Boolean = false,
    // Batch 4: Categorized Indices & Overnight US Extended Quotes
    val categorizedIndices: List<CategorizedIndexItem> = Round5MarketFeedService.DEFAULT_INDEX_DIRECTORY,
    val extendedUsQuotes: Map<String, UsExtendedQuoteSnapshot> = emptyMap(),
    // Batch 4: XNDX Total-Return Monthly Matrix
    val selectedMatrixSymbol: String = "^XNDX",
    val isLoadingMatrix: Boolean = false,
    val monthlyMatrix: XndxMonthlyMatrixSnapshot? = null,
    // Batch 4: CNN Fear & Greed 1Y Continuous Trend
    val isLoadingFearGreedTrend: Boolean = false,
    val fearGreedTrend: FearGreedTrendResult? = null,
    // Batch 4: Polymarket Prediction Markets (Read-Only)
    val isLoadingPredictions: Boolean = false,
    val predictionFeed: PredictionMarketsFeedResult? = null,
    val bookmarkedPredictionIds: Set<String> = emptySet(),
    val selectedPredictionEvent: PredictionEventSummary? = null,
    val predictionHistoryRange: PredictionHistoryRange = PredictionHistoryRange.W1,
    val isLoadingPredictionHistory: Boolean = false,
    val predictionHistories: List<PredictionOutcomeHistorySeries> = emptyList(),
    // Batch 4: Social Sentiment & US Leaderboard
    val isLoadingSocial: Boolean = false,
    val socialSnapshot: SocialSentimentSnapshot? = null,
    // Batch 4: Disclosures (22 13F + Custom CIK, Form 4, PTR) + Subscriptions + Inbox
    val institutions13F: List<Flagship13FInstitution> = DisclosureDirectoryService.FLAGSHIP_22_13F,
    val isLoading13FDetail: Boolean = false,
    val selected13FDetail: Sec13FQuarterlyDetail? = null,
    val form4Directory: List<Form4ExecutiveGroup> = emptyList(),
    val ptrTrades: List<PtrPoliticianTrade> = emptyList(),
    val disclosureSubscriptions: Set<String> = emptySet(),
    val disclosureInbox: List<ProAlertsAndBriefEngine.DisclosureInboxItem> = emptyList(),
    // Batch 4: Custom Fund Watchlist Editor
    val customWatchlistCodes: List<String> = emptyList(),
    // Batch 5: Pro P3 & P13 Fund Full Holdings & Multi-Quarter Evolution
    val fundEvolutionByCode: Map<String, FundMultiQuarterEvolution> = emptyMap(),
    // Batch 5: Pro P9 Portfolio Risk Backtest
    val riskMethodology: PortfolioRiskBacktestEngine.BacktestMethodology =
        PortfolioRiskBacktestEngine.BacktestMethodology.ACTUAL_HISTORICAL_PORTFOLIO,
    val riskBenchmarkCode: String = "NDX",
    val isLoadingRiskBacktest: Boolean = false,
    val riskBacktestResult: PortfolioRiskBacktestEngine.PortfolioRiskResult? = null,
    // Batch 5: Pro P5/P6/P7/P8 Drawdown Hysteresis Alerts & Morning Daily Brief
    val drawdownRules: List<ProAlertsAndBriefEngine.DrawdownAlertRule> = ProAlertsAndBriefEngine.defaultDrawdownRules(),
    val dailyBriefConfig: ProAlertsAndBriefEngine.DailyBriefConfig = ProAlertsAndBriefEngine.DailyBriefConfig(),
    val dailyBriefs: List<ProAlertsAndBriefEngine.MorningDailyBrief> = emptyList(),
    val statusMessage: String? = null,
)

/**
 * Task-scoped ViewModel orchestrating **Round 5 Batch 4 (Complete Market Suite)**
 * and **Batch 5 (Pro Risk Backtest, Active Alerts, Disclosure Inbox, Morning Daily Brief & Multi-Quarter F10)**.
 */
class Round5ProViewModel(
    private val container: GildstepAppContainer,
) : ViewModel() {

    private val _uiState = MutableStateFlow(Round5ProUiState())
    val uiState: StateFlow<Round5ProUiState> = _uiState.asStateFlow()

    init {
        loadPersistedLocalState()
    }

    private fun allowOnline(): Boolean = container.preferencesRepo.preferences.value.allowOnlineSymbolSearch
    private fun isZh(): Boolean = container.preferencesRepo.preferences.value.locale == AppLocale.ZH_CN

    fun loadPersistedLocalState() {
        viewModelScope.launch {
            val bookmarks = container.preferencesRepo.listPredictionBookmarks()
            val watchlist = container.preferencesRepo.listCustomWatchlistCodes()
            val subs = container.preferencesRepo.listDisclosureSubscriptions()
            val custom13F = container.preferencesRepo.listCustom13FInstitutions()
            val importedPtr = container.preferencesRepo.listImportedPtrTrades()
            val inbox = container.preferencesRepo.listDisclosureInbox()
            val ddRules = container.preferencesRepo.listDrawdownAlertRules()
            val briefCfg = container.preferencesRepo.loadDailyBriefConfig()
            val briefs = container.preferencesRepo.listMorningDailyBriefs()
            val institutions = container.disclosureDirectoryService.flagship22Institutions(custom13F)
            val form4 = container.disclosureDirectoryService.defaultForm4Directory()
            val ptr = (importedPtr + container.disclosureDirectoryService.defaultPtrDirectory()).distinctBy { it.id }

            _uiState.update {
                it.copy(
                    bookmarkedPredictionIds = bookmarks,
                    customWatchlistCodes = watchlist,
                    disclosureSubscriptions = subs,
                    institutions13F = institutions,
                    form4Directory = form4,
                    ptrTrades = ptr,
                    disclosureInbox = inbox,
                    drawdownRules = ddRules,
                    dailyBriefConfig = briefCfg,
                    dailyBriefs = briefs,
                )
            }
        }
    }

    // ---- Batch 4: Categorized Market Indices & Pro P1 US Extended/Overnight Quotes ----
    fun refreshIndicesAndOvernight() {
        viewModelScope.launch {
            _uiState.update { it.copy(isLoading = true) }
            val online = allowOnline()
            val indices = container.round5MarketFeedService.fetchCategorizedIndicesDirectory(allowOnline = online)
            val extended = container.round5MarketFeedService.fetchExtendedUsQuotes(
                symbols = listOf("QQQ", "SPY", "NVDA", "AAPL", "MSFT", "AMZN", "META", "GOOGL", "TSLA", "AVGO"),
                allowOnline = online,
            )
            // Update non-sensitive public index line for Glance widget & Ongoing Notification
            val ndx = indices.firstOrNull { it.code == "NDX" }?.changeBps
            val spx = indices.firstOrNull { it.code == "SPX" }?.changeBps
            val pubLine = listOfNotNull(
                ndx?.let { "NDX ${PrivacyFormatters.formatReturnBps(it)}" },
                spx?.let { "SPX ${PrivacyFormatters.formatReturnBps(it)}" },
            ).joinToString(" · ").takeIf { it.isNotBlank() }
            if (pubLine != null) {
                container.updatePublicMarketSummaryText(pubLine)
                container.refreshSafeWidgetStatusAsync()
            }
            _uiState.update {
                it.copy(
                    isLoading = false,
                    categorizedIndices = indices,
                    extendedUsQuotes = extended,
                )
            }
        }
    }

    // ---- Batch 4: XNDX Total-Return Monthly Matrix ----
    fun loadMonthlyMatrix(symbol: String = _uiState.value.selectedMatrixSymbol) {
        viewModelScope.launch {
            _uiState.update { it.copy(selectedMatrixSymbol = symbol, isLoadingMatrix = true) }
            val snap = container.round5MarketFeedService.fetchMonthlyMatrix(symbol = symbol, allowOnline = allowOnline())
            _uiState.update { it.copy(isLoadingMatrix = false, monthlyMatrix = snap) }
        }
    }

    // ---- Batch 4: CNN Fear & Greed 1Y Continuous Trend ----
    fun loadFearGreed1YTrend() {
        viewModelScope.launch {
            _uiState.update { it.copy(isLoadingFearGreedTrend = true) }
            val trend = container.round5MarketFeedService.fetchCnnFearGreed1YTrend(allowOnline = allowOnline())
            _uiState.update { it.copy(isLoadingFearGreedTrend = false, fearGreedTrend = trend) }
        }
    }

    // ---- Batch 4: Prediction Markets (Read-Only Polymarket) ----
    fun loadPredictionMarkets() {
        viewModelScope.launch {
            _uiState.update { it.copy(isLoadingPredictions = true) }
            val feed = container.predictionMarketService.fetchEvents(allowOnline = allowOnline())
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

    // ---- Batch 4: Social Sentiment & Encrypted API Tokens ----
    fun loadSocialSentiment() {
        viewModelScope.launch {
            _uiState.update { it.copy(isLoadingSocial = true) }
            val snap = container.socialSentimentService.fetchSnapshot(allowOnline = allowOnline())
            _uiState.update { it.copy(isLoadingSocial = false, socialSnapshot = snap) }
        }
    }

    fun saveSocialProviderKeys(redditToken: String?, xBearerToken: String?) {
        viewModelScope.launch {
            withContext(Dispatchers.IO) {
                container.socialSentimentService.saveProviderTokens(redditToken, xBearerToken)
            }
            loadSocialSentiment()
        }
    }

    // ---- Batch 4: 13F / Form 4 / PTR Disclosures, Subscriptions & Inbox ----
    fun inspect13FInstitution(inst: Flagship13FInstitution) {
        viewModelScope.launch {
            _uiState.update { it.copy(isLoading13FDetail = true, selected13FDetail = null) }
            val detail = container.disclosureDirectoryService.fetch13FQuarterlyDetail(inst, allowOnline = allowOnline())
            _uiState.update { it.copy(isLoading13FDetail = false, selected13FDetail = detail) }
            // If subscribed & live confirmed, idempotently append to Disclosure Inbox!
            if (detail.dataQuality == DataQuality.CONFIRMED && inst.cik in _uiState.value.disclosureSubscriptions) {
                val period = detail.latestReportPeriod ?: LocalDate.now().toString()
                val item = ProAlertsAndBriefEngine.DisclosureInboxItem(
                    filingId = "13f-${inst.cik}-$period",
                    category = "13F",
                    entityId = inst.cik,
                    entityName = if (isZh()) inst.nameZh else inst.nameEn,
                    periodOrDate = period,
                    summaryZh = "${inst.nameZh} $period 13F-HR：新建仓 ${detail.newCount} · 增持 ${detail.increasedCount} · 减持 ${detail.decreasedCount} · 清仓 ${detail.exitedCount}",
                    summaryEn = "${inst.nameEn} $period 13F-HR: ${detail.newCount} new, ${detail.increasedCount} inc, ${detail.decreasedCount} dec, ${detail.exitedCount} exit",
                    sourceUrl = inst.secBrowseUrl,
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

    fun importPtrDisclosures(rawText: String): Int {
        val parsed = container.disclosureDirectoryService.importPtrText(rawText)
        if (parsed.isEmpty()) return 0
        viewModelScope.launch {
            val merged = (parsed + _uiState.value.ptrTrades).distinctBy { "${it.personName}|${it.ticker}|${it.txDateIso}|${it.txType}" }
            runCatching { container.preferencesRepo.saveImportedPtrTrades(merged) }
            _uiState.update { it.copy(ptrTrades = merged, statusMessage = "PTR_IMPORTED:${parsed.size}") }
        }
        return parsed.size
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
                        summaryZh = "${inst.nameZh} $period：新建仓 ${detail.newCount} · 增持 ${detail.increasedCount} · 减持 ${detail.decreasedCount} · 清仓 ${detail.exitedCount}",
                        summaryEn = "${inst.nameEn} $period: ${detail.newCount} new, ${detail.increasedCount} inc, ${detail.decreasedCount} dec, ${detail.exitedCount} exit",
                        sourceUrl = inst.secBrowseUrl,
                        createdAtUtc = Instant.now().toString(),
                    )
                }
            }
            val (merged, added) = ProAlertsAndBriefEngine.mergeDisclosureInboxItems(_uiState.value.disclosureInbox, incoming)
            runCatching { container.preferencesRepo.saveDisclosureInbox(merged) }
            _uiState.update { it.copy(isLoading = false, disclosureInbox = merged, statusMessage = "INBOX_SYNCED:${added.size}") }
        }
    }

    // ---- Batch 4: Custom Fund Watchlist Editor ----
    fun addWatchlistCode(code: String) {
        val clean = code.trim().uppercase()
        if (clean.isBlank()) return
        viewModelScope.launch {
            val next = container.preferencesRepo.saveCustomWatchlistCodes(_uiState.value.customWatchlistCodes + clean)
            _uiState.update { it.copy(customWatchlistCodes = next) }
        }
    }

    fun removeWatchlistCode(code: String) {
        val clean = code.trim().uppercase()
        viewModelScope.launch {
            val next = container.preferencesRepo.saveCustomWatchlistCodes(_uiState.value.customWatchlistCodes - clean)
            _uiState.update { it.copy(customWatchlistCodes = next) }
        }
    }

    fun moveWatchlistCode(code: String, moveUp: Boolean) {
        viewModelScope.launch {
            val list = _uiState.value.customWatchlistCodes.toMutableList()
            val idx = list.indexOfFirst { it.equals(code, ignoreCase = true) }
            val target = if (moveUp) idx - 1 else idx + 1
            if (idx >= 0 && target in list.indices) {
                val tmp = list[target]
                list[target] = list[idx]
                list[idx] = tmp
                val saved = container.preferencesRepo.saveCustomWatchlistCodes(list)
                _uiState.update { it.copy(customWatchlistCodes = saved) }
            }
        }
    }

    // ---- Batch 5: Pro P3 & P13 Fund Full Holdings & Multi-Quarter History ----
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

    // ---- Batch 5: Pro P9 Portfolio Risk Backtest ----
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
                val fx = container.ledgerRepo.listFxSnapshots()

                val dates = (events.filter { it.materializedStatus == "active" }.map { it.businessDate } +
                    histQuotes.values.flatten().map { it.marketTradeDate } +
                    LocalDate.now().toString())
                    .distinct()
                    .sorted()
                    .takeLast(90)

                val navPoints = mutableListOf<Pair<String, Double>>()
                for (d in dates) {
                    val s = LedgerEngine.computePortfolioSummary(
                        scope = PortfolioScope.INVESTMENT,
                        asOfDate = d,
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
                    if (s.totalAssetsBaseMinor > 0L) {
                        navPoints += d to (s.totalAssetsBaseMinor.toDouble() / 100.0)
                    }
                }

                val (benchSym, benchMkt, benchZh, benchEn) = when (benchmarkCode.uppercase()) {
                    "SPX" -> Quad("SPY", "US", "标普 500", "S&P 500")
                    "CSI300" -> Quad("510300", "CN_ETF", "沪深 300", "CSI 300")
                    "HSI" -> Quad("03033", "HK", "恒生科技/指数", "Hang Seng")
                    else -> Quad("QQQ", "US", "纳斯达克 100", "Nasdaq-100")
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

                PortfolioRiskBacktestEngine.evaluate(
                    methodology = methodology,
                    portfolioNavSeries = navPoints,
                    benchmarkSeries = benchSeries,
                    benchmarkCode = benchmarkCode.uppercase(),
                    benchmarkLabelZh = benchZh,
                    benchmarkLabelEn = benchEn,
                )
            }
            _uiState.update { it.copy(isLoadingRiskBacktest = false, riskBacktestResult = result) }
        }
    }

    // ---- Batch 5: Drawdown Hysteresis Alerts & Morning Daily Brief ----
    fun upsertDrawdownRule(symbol: String, nameZh: String, nameEn: String, triggerPct: Int, rearmPct: Int) {
        val cleanSym = symbol.trim().uppercase()
        if (cleanSym.isBlank() || triggerPct <= 0) return
        viewModelScope.launch {
            val newRule = ProAlertsAndBriefEngine.DrawdownAlertRule(
                id = "dd-${cleanSym.lowercase()}-${UUID.randomUUID().toString().take(6)}",
                symbol = cleanSym,
                displayNameZh = nameZh.ifBlank { cleanSym },
                displayNameEn = nameEn.ifBlank { cleanSym },
                triggerDrawdownBps = -(triggerPct * 100),
                rearmDrawdownBps = -(rearmPct.coerceIn(1, triggerPct) * 100),
            )
            val updated = _uiState.value.drawdownRules + newRule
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
            val indices = container.round5MarketFeedService.fetchCategorizedIndicesDirectory(allowOnline = allowOnline())
            val ddByCode = indices.associate { it.code.uppercase() to it.drawdown52wBps }
            val nowUtc = Instant.now().toString()
            var firedCount = 0
            val updated = _uiState.value.drawdownRules.map { rule ->
                val eval = ProAlertsAndBriefEngine.evaluateDrawdownRule(rule, ddByCode[rule.symbol.uppercase()], nowUtc)
                if (eval.didFireNow) firedCount += 1
                eval.updatedRule
            }
            runCatching { container.preferencesRepo.saveDrawdownAlertRules(updated) }
            _uiState.update {
                it.copy(
                    isLoading = false,
                    categorizedIndices = indices,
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

    private data class Quad(val a: String, val b: String, val c: String, val d: String)
}
