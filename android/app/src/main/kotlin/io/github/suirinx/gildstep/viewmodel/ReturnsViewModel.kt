package io.github.suirinx.gildstep.viewmodel

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import io.github.suirinx.gildstep.domain.ledger.AttributionCalculator
import io.github.suirinx.gildstep.domain.ledger.CashFlowPoint
import io.github.suirinx.gildstep.domain.ledger.DailyValuationPoint
import io.github.suirinx.gildstep.domain.ledger.LedgerEngine
import io.github.suirinx.gildstep.domain.ledger.ReturnAttributionWaterfall
import io.github.suirinx.gildstep.domain.ledger.ReturnCalendarMonth
import io.github.suirinx.gildstep.domain.ledger.ReturnsCalculator
import io.github.suirinx.gildstep.domain.ledger.XirrResult
import io.github.suirinx.gildstep.model.PortfolioScope
import io.github.suirinx.gildstep.model.TrackingMode
import java.time.LocalDate
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

data class ReturnsUiState(
    val isLoading: Boolean = true,
    val scope: PortfolioScope = PortfolioScope.INVESTMENT,
    val baseCurrency: String = "CNY",
    val waterfall: ReturnAttributionWaterfall? = null,
    val calendarMonths: List<ReturnCalendarMonth> = emptyList(),
    val twrBps: Int? = null,
    val xirrResult: XirrResult? = null,
    val selectedDrilldownBucketKey: String? = null,
)

/**
 * Task-scoped ViewModel for the Returns tab (dual-scope Plain-Language Attribution Waterfall,
 * full-history PnL Calendar, TWR, and cash-flow-gated XIRR).
 */
class ReturnsViewModel(
    private val container: GildstepAppContainer,
) : ViewModel() {

    private val _uiState = MutableStateFlow(ReturnsUiState())
    val uiState: StateFlow<ReturnsUiState> = _uiState.asStateFlow()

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

    fun selectDrilldownBucket(bucketKey: String?) {
        _uiState.value = _uiState.value.copy(selectedDrilldownBucketKey = bucketKey)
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

                val today = LocalDate.now().toString()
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
                )

                val waterfall = AttributionCalculator.computeWaterfall(
                    summary = summary,
                    events = events,
                    periodLabel = today.take(4),
                )

                val dates = (events.map { it.businessDate } + today).distinct().sorted()
                val dailyPoints = dates.map { d ->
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

                val twr = ReturnsCalculator.computeTwrBps(dailyPoints)
                val calendar = ReturnsCalculator.buildReturnCalendar(dailyPoints)

                val hasSnapshotOnlyAccounts = accounts.any { it.defaultTrackingMode != TrackingMode.TRANSACTIONS_FULL }
                val effectiveMode = if (hasSnapshotOnlyAccounts) TrackingMode.HOLDINGS_SNAPSHOT else TrackingMode.TRANSACTIONS_FULL
                val flows = cash
                    .filter { it.entryRole in setOf("deposit_withdraw", "contribution_redemption") }
                    .mapNotNull { ce ->
                        val ev = events.firstOrNull { it.id == ce.eventId } ?: return@mapNotNull null
                        CashFlowPoint(date = ev.businessDate, amountMinor = -ce.baseAmountMinor)
                    } + listOf(CashFlowPoint(date = today, amountMinor = summary.netWorthBaseMinor))

                val xirr = ReturnsCalculator.computeXirr(
                    trackingMode = effectiveMode,
                    hasCompleteExternalCashflowHistory = !hasSnapshotOnlyAccounts && flows.size >= 2,
                    cashFlows = flows,
                )

                ReturnsUiState(
                    isLoading = false,
                    scope = scope,
                    baseCurrency = prefs.baseCurrency,
                    waterfall = waterfall,
                    calendarMonths = calendar,
                    twrBps = twr,
                    xirrResult = xirr,
                    selectedDrilldownBucketKey = _uiState.value.selectedDrilldownBucketKey,
                )
            }
            _uiState.value = computed
        }
    }
}
