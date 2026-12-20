package io.github.suirinx.gildstep.viewmodel

import androidx.compose.runtime.Immutable
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import io.github.suirinx.gildstep.domain.analytics.CreditCardCycleSnapshot
import io.github.suirinx.gildstep.domain.analytics.CreditCardReminderEngine
import io.github.suirinx.gildstep.domain.ledger.ComputedHolding
import io.github.suirinx.gildstep.domain.ledger.DailyValuationPoint
import io.github.suirinx.gildstep.domain.ledger.LedgerEngine
import io.github.suirinx.gildstep.domain.ledger.PortfolioValuationSummary
import io.github.suirinx.gildstep.market.MarketQuoteCoordinatorState
import io.github.suirinx.gildstep.model.AccountRecord
import io.github.suirinx.gildstep.model.AccountType
import io.github.suirinx.gildstep.model.ActivityPageItem
import io.github.suirinx.gildstep.model.ObligationRecord
import io.github.suirinx.gildstep.model.PortfolioScope
import io.github.suirinx.gildstep.model.SyncBadgeStatus
import io.github.suirinx.gildstep.model.TrackingMode
import io.github.suirinx.gildstep.model.UserPreferences
import java.time.LocalDate
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

enum class OverviewCurvePeriod {
    W1,
    M1,
    YTD,
    ALL,
}

/**
 * B09: 4 progressive home-screen states so new users see calm guidance instead of 5 empty widgets.
 */
enum class OverviewProgressiveStage {
    EMPTY,
    ACCOUNT_ONLY,
    SINGLE_HOLDING,
    MATURE_PORTFOLIO,
}

@Immutable
data class OverviewUiState(
    val isLoading: Boolean = true,
    val isRefreshingQuotes: Boolean = false,
    val scope: PortfolioScope = PortfolioScope.INVESTMENT,
    val selectedPeriod: OverviewCurvePeriod = OverviewCurvePeriod.YTD,
    val accountCount: Int = 0,
    val eventCount: Int = 0,
    val baseCurrency: String = "CNY",
    val summary: PortfolioValuationSummary? = null,
    val accounts: List<AccountRecord> = emptyList(),
    val creditCardSnapshots: List<CreditCardCycleSnapshot> = emptyList(),
    val urgentCreditCardSnapshots: List<CreditCardCycleSnapshot> = emptyList(),
    val creditCardFeatureEnabled: Boolean = true,
    val obligations: List<ObligationRecord> = emptyList(),
    val allHoldings: List<ComputedHolding> = emptyList(),
    val topHoldings: List<ComputedHolding> = emptyList(),
    val recentActivities: List<ActivityPageItem> = emptyList(),
    val curvePoints: List<DailyValuationPoint> = emptyList(),
    val syncBadge: SyncBadgeStatus = SyncBadgeStatus.OFFLINE_LOCAL,
    val pendingOutboxCount: Int = 0,
    val openConflictCount: Int = 0,
    val healthIssueCount: Int = 0,
    val quoteCoordinatorState: MarketQuoteCoordinatorState = MarketQuoteCoordinatorState(),
    val visibleSections: Set<String> = UserPreferences.DEFAULT_OVERVIEW_SECTIONS.toSet(),
    val moduleOrder: List<String> = UserPreferences.DEFAULT_OVERVIEW_SECTIONS,
    val hideTrendCharts: Boolean = false,
    val qdiiEstimateEnabled: Boolean = true,
) {
    val isEmptyPortfolio: Boolean
        get() = accountCount == 0 && eventCount == 0

    val progressiveStage: OverviewProgressiveStage
        get() {
            val activeHoldings = summary?.holdings?.size ?: 0
            return when {
                accountCount == 0 && eventCount == 0 -> OverviewProgressiveStage.EMPTY
                activeHoldings == 0 && eventCount == 0 -> OverviewProgressiveStage.ACCOUNT_ONLY
                activeHoldings <= 1 && accountCount <= 1 -> OverviewProgressiveStage.SINGLE_HOLDING
                else -> OverviewProgressiveStage.MATURE_PORTFOLIO
            }
        }
}

/**
 * Task-scoped ViewModel for the Overview tab:
 * - B12: Subscribes to split `ledgerRevision`, `marketRevision`, `preferencesRevision` cleanly.
 * - P0-12: Passes canonical `instruments` into `LedgerEngine` so quotes match holdings accurately.
 * - A15/A16: Integrates `MarketQuoteCoordinator` + pull-to-refresh + freshness indicator.
 * - A19: Surfaces itemized True Investable Cash (`liquidAvailableCash`, `reservedObligations`, `unpaidCreditCard`).
 * - B09/C15: Progressive 4-stage layout + customizable overview sections.
 */
class OverviewViewModel(
    private val container: GildstepAppContainer,
) : ViewModel() {

    private val _uiState = MutableStateFlow(OverviewUiState())
    val uiState: StateFlow<OverviewUiState> = _uiState.asStateFlow()

    private val manualTrigger = MutableStateFlow(0L)

    init {
        viewModelScope.launch {
            combine(
                container.ledgerRevision,
                container.marketRevision,
                container.preferencesRevision,
                manualTrigger,
            ) { l, m, p, t -> l + m + p + t }.collectLatest {
                computeAndEmit()
            }
        }
        viewModelScope.launch {
            container.marketQuoteCoordinator.state.collectLatest { qState ->
                _uiState.value = _uiState.value.copy(
                    isRefreshingQuotes = qState.isRefreshing,
                    quoteCoordinatorState = qState,
                )
            }
        }
    }

    fun setScope(scope: PortfolioScope) {
        if (_uiState.value.scope != scope) {
            _uiState.value = _uiState.value.copy(scope = scope)
            manualTrigger.value += 1L
        }
    }

    fun setPeriod(period: OverviewCurvePeriod) {
        if (_uiState.value.selectedPeriod != period) {
            _uiState.value = _uiState.value.copy(selectedPeriod = period)
            manualTrigger.value += 1L
        }
    }

    fun refreshLiveQuotes() {
        viewModelScope.launch {
            if (container.recoveryGuard.isWriteBlocked) return@launch
            _uiState.value = _uiState.value.copy(isRefreshingQuotes = true)
            runCatching { container.marketQuoteCoordinator.refreshNowAndAwait(force = true) }
            _uiState.value = _uiState.value.copy(isRefreshingQuotes = false)
            manualTrigger.value += 1L
        }
    }

    fun createQuickAccount(
        name: String,
        institution: String = "",
        type: AccountType = AccountType.BROKER,
        currency: String = _uiState.value.baseCurrency,
        trackingMode: TrackingMode = io.github.suirinx.gildstep.data.repositories.AccountRepository.defaultTrackingModeFor(type),
        notes: String? = null,
    ) {
        viewModelScope.launch {
            if (name.isBlank() || container.recoveryGuard.isWriteBlocked) return@launch
            runCatching {
                container.accountRepo.createAccount(
                    name = name.trim(),
                    institution = institution.trim(),
                    accountType = type,
                    defaultCurrency = currency,
                    defaultTrackingMode = trackingMode,
                    notes = notes,
                )
            }
        }
    }

    fun updateCreditCardAccount(
        accountId: String,
        name: String,
        institution: String,
        currency: String,
        encodedNotes: String,
    ) {
        viewModelScope.launch {
            if (name.isBlank() || container.recoveryGuard.isWriteBlocked) return@launch
            runCatching {
                container.accountRepo.updateAccount(
                    accountId = accountId,
                    name = name.trim(),
                    institution = institution.trim(),
                    defaultCurrency = currency.trim().uppercase(),
                    notes = encodedNotes,
                )
            }
        }
    }

    fun dismissCreditCardDueBanners(snapshots: List<CreditCardCycleSnapshot>) {
        val keys = snapshots.mapNotNull { CreditCardReminderEngine.bannerDismissKey(it) }
        if (keys.isEmpty()) return
        viewModelScope.launch {
            if (container.recoveryGuard.isWriteBlocked) return@launch
            runCatching { container.preferencesRepo.dismissCreditCardBannerKeys(keys) }
        }
    }

    fun refresh() {
        manualTrigger.value += 1L
    }

    private suspend fun computeAndEmit() {
        if (container.recoveryGuard.isWriteBlocked) return
        val cur = _uiState.value
        val scope = cur.scope
        val selectedPeriod = cur.selectedPeriod

        val computed = withContext(Dispatchers.Default) {
            val prefs = container.preferencesRepo.preferences.value
            val baseCurrency = prefs.baseCurrency.uppercase()
            val accounts = container.accountRepo.listAccounts(includeArchived = false)
            val instruments = container.accountRepo.listInstruments()
            val assets = container.accountRepo.listAssets()
            val events = container.ledgerRepo.listAllEvents()
            val pos = container.ledgerRepo.listAllPositionEntries()
            val cash = container.ledgerRepo.listAllCashEntries()
            val quotes = container.ledgerRepo.listQuoteSnapshots()
            val histQuotes = container.ledgerRepo.listQuoteHistory()
            val fx = container.ledgerRepo.listFxSnapshots()
            val obligations = container.ledgerRepo.listObligations()
            val pendingOutbox = container.syncStateRepo.countPendingOutbox()
            val conflicts = container.syncStateRepo.listOpenConflicts()
            val recentActivities = container.ledgerRepo.queryActivityPage(limit = 5, offset = 0)

            val todayLocal = LocalDate.now()
            val today = todayLocal.toString()

            // Round 7 Wave 2: Compute REAL unpaid credit card debt (negative CREDIT_CARD cash balances + credit_card_bill obligations)
            // and separate non-credit-card 30d mandatory obligations so `trueInvestableCashBaseMinor` is strictly accurate!
            val activeEventById = events
                .filter { it.materializedStatus == "active" && it.eventType != "REVERSAL" }
                .associateBy { it.id }
            val creditCardAccountIds = accounts
                .filter { it.accountType == AccountType.CREDIT_CARD }
                .map { it.id }
                .toSet()
            val creditCardBalancesByKey = linkedMapOf<Pair<String, String>, Long>()
            for (ce in cash) {
                if (ce.accountId !in creditCardAccountIds) continue
                val ev = activeEventById[ce.eventId] ?: continue
                if (ev.businessDate > today) continue
                val key = ce.accountId to ce.currency
                creditCardBalancesByKey[key] = (creditCardBalancesByKey[key] ?: 0L) + ce.amountDeltaMinor
            }
            val creditCardLedgerDebtBase = creditCardBalancesByKey.entries.sumOf { (key, balNative) ->
                if (balNative < 0L) {
                    ReturnsViewModel.convertMinorToBase(kotlin.math.abs(balNative), key.second, baseCurrency, fx) ?: 0L
                } else {
                    0L
                }
            }
            val creditCardBillObligationsBase = obligations
                .filter { it.kind == "credit_card_bill" }
                .sumOf { ob ->
                    ReturnsViewModel.convertMinorToBase(ob.amountMinor, ob.currency, baseCurrency, fx) ?: 0L
                }
            val unpaidCreditCardBase = creditCardLedgerDebtBase + creditCardBillObligationsBase

            val mandatoryBase = obligations
                .filter { it.kind != "credit_card_bill" }
                .sumOf { ob ->
                    ReturnsViewModel.convertMinorToBase(ob.amountMinor, ob.currency, baseCurrency, fx) ?: 0L
                }

            val summary = LedgerEngine.computePortfolioSummary(
                scope = scope,
                asOfDate = today,
                baseCurrency = baseCurrency,
                accounts = accounts,
                assets = assets,
                events = events,
                positionEntries = pos,
                cashEntries = cash,
                quoteSnapshots = quotes,
                fxSnapshots = fx,
                unpaidCreditCardBaseMinor = unpaidCreditCardBase,
                mandatory30dObligationsBaseMinor = mandatoryBase,
                instruments = instruments,
            )

            // Period-filtered valuation curve with accurate BOD external cashflow & historical quotes
            val scopedAccountIds = when (scope) {
                PortfolioScope.INVESTMENT -> accounts.filter { it.includeInInvestment }.map { it.id }.toSet()
                PortfolioScope.NET_WORTH -> accounts.map { it.id }.toSet()
            }
            val extFlowByDate = LinkedHashMap<String, Long>()
            for (ce in cash) {
                if (ce.entryRole !in setOf("deposit_withdraw", "contribution_redemption")) continue
                if (ce.accountId !in scopedAccountIds) continue
                val ev = activeEventById[ce.eventId] ?: continue
                val conv = ReturnsViewModel.convertMinorToBase(ce.amountDeltaMinor, ce.currency, baseCurrency, fx) ?: continue
                extFlowByDate[ev.businessDate] = (extFlowByDate[ev.businessDate] ?: 0L) + conv
            }

            val startDateIso = when (selectedPeriod) {
                OverviewCurvePeriod.W1 -> todayLocal.minusDays(7).toString()
                OverviewCurvePeriod.M1 -> todayLocal.minusMonths(1).toString()
                OverviewCurvePeriod.YTD -> LocalDate.of(todayLocal.year, 1, 1).toString()
                OverviewCurvePeriod.ALL -> "1900-01-01"
            }

            val dates = (events.filter { it.materializedStatus == "active" }.map { it.businessDate } + today)
                .filter { it <= today && it >= startDateIso }
                .distinct()
                .sorted()
                .takeLast(90)

            val curve = dates.map { d ->
                val s = if (d == today) {
                    summary
                } else {
                    LedgerEngine.computePortfolioSummary(
                        scope = scope,
                        asOfDate = d,
                        baseCurrency = baseCurrency,
                        accounts = accounts,
                        assets = assets,
                        events = events,
                        positionEntries = pos,
                        cashEntries = cash,
                        quoteSnapshots = quotes,
                        fxSnapshots = fx,
                        historicalQuotesByInstrument = histQuotes,
                        asOfTimestampUtc = "${d}T23:59:59Z",
                        instruments = instruments,
                    )
                }
                DailyValuationPoint(
                    date = d,
                    closingNetWorthMinor = s.netWorthBaseMinor,
                    bodExternalCashflowMinor = extFlowByDate[d] ?: 0L,
                )
            }

            val badge = when {
                container.lockManager.state.value.syncAndOAuthLocked -> SyncBadgeStatus.KEYSTORE_LOCKED
                conflicts.isNotEmpty() -> SyncBadgeStatus.CONFLICT
                pendingOutbox > 0 -> SyncBadgeStatus.PENDING_CHANGES
                else -> SyncBadgeStatus.OFFLINE_LOCAL
            }

            val sortedHoldings = summary.holdings
                .sortedByDescending { it.marketValueBaseMinor ?: it.costBasisBaseMinor ?: 0L }
            val topHoldings = sortedHoldings.take(5)

            val usedByCard = CreditCardReminderEngine.computeCardUsedBalancesMinor(
                accounts = accounts,
                events = events,
                cashEntries = cash,
                todayIso = today,
                fxSnapshots = fx,
            )
            val creditCardSnapshots = CreditCardReminderEngine.evaluateSnapshots(
                accounts = accounts,
                usedBalanceByAccountId = usedByCard,
                today = todayLocal,
            )
            val dismissedBannerKeys = container.preferencesRepo.loadDismissedCreditCardBannerKeys()
            val urgentCreditCardSnapshots = CreditCardReminderEngine.filterUrgentBanners(
                snapshots = creditCardSnapshots,
                featureEnabled = prefs.creditCardFeatureEnabled,
                remindersEnabled = prefs.creditCardRemindersEnabled,
                dismissedBannerKeys = dismissedBannerKeys,
            )

            OverviewUiState(
                isLoading = false,
                isRefreshingQuotes = cur.isRefreshingQuotes,
                scope = scope,
                selectedPeriod = selectedPeriod,
                accountCount = accounts.size,
                eventCount = events.count { it.eventType != "REVERSAL" && it.materializedStatus == "active" },
                baseCurrency = baseCurrency,
                summary = summary,
                accounts = accounts,
                creditCardSnapshots = creditCardSnapshots,
                urgentCreditCardSnapshots = urgentCreditCardSnapshots,
                creditCardFeatureEnabled = prefs.creditCardFeatureEnabled,
                obligations = obligations,
                allHoldings = sortedHoldings,
                topHoldings = topHoldings,
                recentActivities = recentActivities,
                curvePoints = curve,
                syncBadge = badge,
                pendingOutboxCount = pendingOutbox,
                openConflictCount = conflicts.size,
                healthIssueCount = conflicts.size + summary.missingPriceSymbols.size + summary.missingFxCurrencies.size,
                quoteCoordinatorState = container.marketQuoteCoordinator.state.value,
                visibleSections = prefs.overviewVisibleSections.toSet(),
                moduleOrder = (prefs.overviewModuleOrder + UserPreferences.DEFAULT_OVERVIEW_SECTIONS).distinct(),
                hideTrendCharts = prefs.hideTrendCharts,
                qdiiEstimateEnabled = prefs.qdiiEstimateEnabled,
            )
        }
        _uiState.update { current ->
            computed.copy(
                isRefreshingQuotes = current.isRefreshingQuotes,
                quoteCoordinatorState = container.marketQuoteCoordinator.state.value,
            )
        }
    }
}
