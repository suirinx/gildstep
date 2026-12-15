package io.github.suirinx.gildstep.viewmodel

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import io.github.suirinx.gildstep.domain.ledger.DailyValuationPoint
import io.github.suirinx.gildstep.domain.ledger.LedgerEngine
import io.github.suirinx.gildstep.domain.ledger.PortfolioValuationSummary
import io.github.suirinx.gildstep.model.PortfolioScope
import io.github.suirinx.gildstep.model.SyncBadgeStatus
import java.time.LocalDate
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

enum class OverviewCurvePeriod {
    W1,
    M1,
    YTD,
    ALL,
}

data class OverviewUiState(
    val isLoading: Boolean = true,
    val isRefreshingQuotes: Boolean = false,
    val scope: PortfolioScope = PortfolioScope.INVESTMENT,
    val selectedPeriod: OverviewCurvePeriod = OverviewCurvePeriod.YTD,
    val accountCount: Int = 0,
    val eventCount: Int = 0,
    val baseCurrency: String = "CNY",
    val summary: PortfolioValuationSummary? = null,
    val curvePoints: List<DailyValuationPoint> = emptyList(),
    val syncBadge: SyncBadgeStatus = SyncBadgeStatus.OFFLINE_LOCAL,
    val pendingOutboxCount: Int = 0,
    val openConflictCount: Int = 0,
    val healthIssueCount: Int = 0,
) {
    val isEmptyPortfolio: Boolean
        get() = accountCount == 0 && eventCount == 0
}

/**
 * Task-scoped ViewModel for the Overview tab (`投资资产 / 个人净资产` toggle, Hero totals,
 * period curve, today's breakdown, True Investable Cash, and top sync status badge).
 */
class OverviewViewModel(
    private val container: GildstepAppContainer,
) : ViewModel() {

    private val _uiState = MutableStateFlow(OverviewUiState())
    val uiState: StateFlow<OverviewUiState> = _uiState.asStateFlow()

    init {
        viewModelScope.launch {
            container.ledgerRepo.revisionFlow.collectLatest {
                refresh()
            }
        }
    }

    fun setScope(scope: PortfolioScope) {
        if (_uiState.value.scope != scope) {
            _uiState.value = _uiState.value.copy(scope = scope)
            refresh()
        }
    }

    fun setPeriod(period: OverviewCurvePeriod) {
        _uiState.value = _uiState.value.copy(selectedPeriod = period)
    }

    fun refreshLiveQuotes() {
        viewModelScope.launch {
            if (container.recoveryGuard.isWriteBlocked) return@launch
            _uiState.value = _uiState.value.copy(isRefreshingQuotes = true)
            runCatching { container.refreshAllMarketQuotes() }
            _uiState.value = _uiState.value.copy(isRefreshingQuotes = false)
            refresh()
        }
    }

    fun refresh() {
        viewModelScope.launch {
            if (container.recoveryGuard.isWriteBlocked) return@launch
            val scope = _uiState.value.scope
            val computed = withContext(Dispatchers.Default) {
                val prefs = container.preferencesRepo.preferences.value
                val accounts = container.accountRepo.listAccounts(includeArchived = false)
                val assets = container.accountRepo.listAssets()
                val events = container.ledgerRepo.listAllEvents()
                val pos = container.ledgerRepo.listAllPositionEntries()
                val cash = container.ledgerRepo.listAllCashEntries()
                val quotes = container.ledgerRepo.listQuoteSnapshots()
                val fx = container.ledgerRepo.listFxSnapshots()
                val obligations = container.ledgerRepo.listObligations()
                val pendingOutbox = container.syncStateRepo.countPendingOutbox()
                val conflicts = container.syncStateRepo.listOpenConflicts()

                val today = LocalDate.now().toString()
                val mandatoryBase = obligations.sumOf { ob ->
                    if (ob.currency == prefs.baseCurrency) ob.amountMinor else 0L
                }

                val summary = LedgerEngine.computePortfolioSummary(
                    scope = scope,
                    asOfDate = today,
                    baseCurrency = prefs.baseCurrency,
                    accounts = accounts,
                    assets = assets,
                    events = events,
                    positionEntries = pos,
                    cashEntries = cash,
                    quoteSnapshots = quotes,
                    fxSnapshots = fx,
                    mandatory30dObligationsBaseMinor = mandatoryBase,
                )

                // Build curve points from distinct event dates + today
                val dates = (events.map { it.businessDate } + today).distinct().sorted()
                val curve = dates.takeLast(90).map { d ->
                    val s = if (d == today) {
                        summary
                    } else {
                        LedgerEngine.computePortfolioSummary(
                            scope = scope,
                            asOfDate = d,
                            baseCurrency = prefs.baseCurrency,
                            accounts = accounts,
                            assets = assets,
                            events = events,
                            positionEntries = pos,
                            cashEntries = cash,
                            quoteSnapshots = quotes,
                            fxSnapshots = fx,
                        )
                    }
                    DailyValuationPoint(date = d, closingNetWorthMinor = s.netWorthBaseMinor)
                }

                val badge = when {
                    container.lockManager.state.value.syncAndOAuthLocked -> SyncBadgeStatus.KEYSTORE_LOCKED
                    conflicts.isNotEmpty() -> SyncBadgeStatus.CONFLICT
                    pendingOutbox > 0 -> SyncBadgeStatus.PENDING_CHANGES
                    else -> SyncBadgeStatus.OFFLINE_LOCAL
                }

                OverviewUiState(
                    isLoading = false,
                    scope = scope,
                    selectedPeriod = _uiState.value.selectedPeriod,
                    accountCount = accounts.size,
                    eventCount = events.count { it.eventType != "REVERSAL" },
                    baseCurrency = prefs.baseCurrency,
                    summary = summary,
                    curvePoints = curve,
                    syncBadge = badge,
                    pendingOutboxCount = pendingOutbox,
                    openConflictCount = conflicts.size,
                    healthIssueCount = conflicts.size + summary.missingPriceSymbols.size + summary.missingFxCurrencies.size,
                )
            }
            _uiState.value = computed
        }
    }
}
