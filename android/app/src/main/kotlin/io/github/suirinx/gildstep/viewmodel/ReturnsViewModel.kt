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
import io.github.suirinx.gildstep.domain.money.MoneyMath
import io.github.suirinx.gildstep.model.FxSnapshotRecord
import io.github.suirinx.gildstep.model.PortfolioScope
import io.github.suirinx.gildstep.model.TrackingMode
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

enum class ReturnWindow(val labelZh: String, val labelEn: String) {
    W1("近1周", "1W"),
    M1("近1月", "1M"),
    M3("近3月", "3M"),
    YTD("今年以来", "YTD"),
    Y1("近1年", "1Y"),
    ALL("全部", "All"),
}

data class AnnualReturnSummary(
    val year: String,
    val pnlBaseMinor: Long,
    val returnBps: Int?,
    val winDays: Int,
    val lossDays: Int,
)

data class ReturnsUiState(
    val isLoading: Boolean = true,
    val scope: PortfolioScope = PortfolioScope.INVESTMENT,
    val window: ReturnWindow = ReturnWindow.YTD,
    val baseCurrency: String = "CNY",
    val waterfall: ReturnAttributionWaterfall? = null,
    val calendarMonths: List<ReturnCalendarMonth> = emptyList(),
    val annualSummaries: List<AnnualReturnSummary> = emptyList(),
    val todayPnlBaseMinor: Long? = null,
    val monthPnlBaseMinor: Long = 0L,
    val yearPnlBaseMinor: Long = 0L,
    val twrBps: Int? = null,
    val xirrResult: XirrResult? = null,
    val selectedDrilldownBucketKey: String? = null,
    val curvePoints: List<DailyValuationPoint> = emptyList(),
)

/**
 * Task-scoped ViewModel for the Returns tab:
 * - P0-15: Injects `bodExternalCashflowMinor` per day so deposits/withdrawals NEVER masquerade as investment return.
 * - P0-15: Uses historical quote series for historical dates & preserves closed-position realized P&L.
 * - C10: Linked Today / Monthly / Annual P&L breakdowns + window switcher (`1W/1M/3M/YTD/1Y/ALL`).
 * - B12: Subscribes to split revision channels and executes cleanly inside `collectLatest` (no inner-launch leak).
 */
class ReturnsViewModel(
    private val container: GildstepAppContainer,
) : ViewModel() {

    private val _uiState = MutableStateFlow(ReturnsUiState())
    val uiState: StateFlow<ReturnsUiState> = _uiState.asStateFlow()

    private val queryTrigger = MutableStateFlow(0L)

    init {
        viewModelScope.launch {
            combine(
                container.ledgerRevision,
                container.marketRevision,
                container.preferencesRevision,
                queryTrigger,
            ) { l, m, p, q -> l + m + p + q }.collectLatest {
                computeAndEmit()
            }
        }
    }

    fun setScope(scope: PortfolioScope) {
        if (_uiState.value.scope != scope) {
            _uiState.value = _uiState.value.copy(scope = scope)
            queryTrigger.value += 1L
        }
    }

    fun setWindow(window: ReturnWindow) {
        if (_uiState.value.window != window) {
            _uiState.value = _uiState.value.copy(window = window)
            queryTrigger.value += 1L
        }
    }

    fun selectDrilldownBucket(bucketKey: String?) {
        _uiState.value = _uiState.value.copy(selectedDrilldownBucketKey = bucketKey)
    }

    fun refresh() {
        queryTrigger.value += 1L
    }

    private suspend fun computeAndEmit() {
        if (container.recoveryGuard.isWriteBlocked) return
        val cur = _uiState.value
        val scope = cur.scope
        val window = cur.window

        val computed = withContext(Dispatchers.Default) {
            val prefs = container.preferencesRepo.preferences.value
            val baseCurrency = prefs.baseCurrency.uppercase()
            val accounts = container.accountRepo.listAccounts(includeArchived = false)
            val scopedAccountIds = when (scope) {
                PortfolioScope.INVESTMENT -> accounts.filter { it.includeInInvestment }.map { it.id }.toSet()
                PortfolioScope.NET_WORTH -> accounts.map { it.id }.toSet()
            }
            val instruments = container.accountRepo.listInstruments()
            val assets = container.accountRepo.listAssets()
            val events = container.ledgerRepo.listAllEvents()
            val pos = container.ledgerRepo.listAllPositionEntries()
            val cash = container.ledgerRepo.listAllCashEntries()
            val quotes = container.ledgerRepo.listQuoteSnapshots()
            val histQuotes = container.ledgerRepo.listQuoteHistory()
            val fx = container.ledgerRepo.listFxSnapshots()

            val todayLocal = LocalDate.now()
            val today = todayLocal.toString()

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
                instruments = instruments,
            )

            val waterfall = AttributionCalculator.computeWaterfall(
                summary = summary,
                events = events,
                periodLabel = window.labelEn,
            )

            // Build daily external cashflow map (BOD external cashflow in baseCurrency, strictly scoped!)
            val activeEventById = events
                .filter { it.materializedStatus == "active" && it.eventType != "REVERSAL" }
                .associateBy { it.id }

            val externalFlowByDate = LinkedHashMap<String, Long>()
            for (ce in cash) {
                if (ce.entryRole !in EXTERNAL_CASHFLOW_ROLES) continue
                if (ce.accountId !in scopedAccountIds) continue
                val ev = activeEventById[ce.eventId] ?: continue
                val converted = convertMinorToBase(ce.amountDeltaMinor, ce.currency, baseCurrency, fx) ?: continue
                externalFlowByDate[ev.businessDate] = (externalFlowByDate[ev.businessDate] ?: 0L) + converted
            }

            // Collect all relevant valuation dates (events + historical quote dates + today)
            val allQuoteDates = histQuotes.values.flatten().mapNotNull { q ->
                q.marketTradeDate.takeIf { it.length >= 10 }?.substring(0, 10)
            }
            val rawDates = (events.filter { it.materializedStatus == "active" }.map { it.businessDate } + allQuoteDates + today)
                .filter { it <= today }
                .distinct()
                .sorted()

            val windowStartIso = when (window) {
                ReturnWindow.W1 -> todayLocal.minusDays(7).toString()
                ReturnWindow.M1 -> todayLocal.minusMonths(1).toString()
                ReturnWindow.M3 -> todayLocal.minusMonths(3).toString()
                ReturnWindow.YTD -> LocalDate.of(todayLocal.year, 1, 1).toString()
                ReturnWindow.Y1 -> todayLocal.minusYears(1).toString()
                ReturnWindow.ALL -> rawDates.firstOrNull() ?: today
            }

            val allDailyPoints = rawDates.map { d ->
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
                    bodExternalCashflowMinor = externalFlowByDate[d] ?: 0L,
                )
            }

            // Include the last baseline point right before windowStartIso so TWR links cleanly over the window!
            val baselineBeforeWindow = allDailyPoints.lastOrNull { it.date < windowStartIso }
            val windowPoints = buildList {
                if (baselineBeforeWindow != null) add(baselineBeforeWindow)
                addAll(allDailyPoints.filter { it.date >= windowStartIso })
            }

            val twr = ReturnsCalculator.computeTwrBps(windowPoints)
            val calendar = ReturnsCalculator.buildReturnCalendar(allDailyPoints)

            val annualSummaries = calendar
                .groupBy { it.yearMonth.take(4) }
                .toSortedMap(compareByDescending { it })
                .map { (year, months) ->
                    val yearPoints = allDailyPoints.filter { it.date.startsWith(year) }
                    val prevYearLast = allDailyPoints.lastOrNull { it.date < "$year-01-01" }
                    val linkedYearPoints = if (prevYearLast != null) listOf(prevYearLast) + yearPoints else yearPoints
                    AnnualReturnSummary(
                        year = year,
                        pnlBaseMinor = months.sumOf { it.monthPnlMinor },
                        returnBps = ReturnsCalculator.computeTwrBps(linkedYearPoints),
                        winDays = months.sumOf { it.winDays },
                        lossDays = months.sumOf { it.lossDays },
                    )
                }

            val currentYm = today.take(7)
            val currentYear = today.take(4)
            val monthPnl = calendar.firstOrNull { it.yearMonth == currentYm }?.monthPnlMinor ?: 0L
            val yearPnl = annualSummaries.firstOrNull { it.year == currentYear }?.pnlBaseMinor ?: 0L

            val scopedAccounts = accounts.filter { it.id in scopedAccountIds }
            val hasSnapshotOnlyAccounts = scopedAccounts.any { it.defaultTrackingMode != TrackingMode.TRANSACTIONS_FULL }
            val effectiveMode = if (hasSnapshotOnlyAccounts) TrackingMode.HOLDINGS_SNAPSHOT else TrackingMode.TRANSACTIONS_FULL

            val flows = cash
                .filter { it.entryRole in EXTERNAL_CASHFLOW_ROLES && it.accountId in scopedAccountIds }
                .mapNotNull { ce ->
                    val ev = activeEventById[ce.eventId] ?: return@mapNotNull null
                    val converted = convertMinorToBase(ce.amountDeltaMinor, ce.currency, baseCurrency, fx) ?: return@mapNotNull null
                    // Investor perspective: deposit into portfolio is negative cashflow; withdrawal is positive
                    CashFlowPoint(date = ev.businessDate, amountMinor = -converted)
                } + listOf(CashFlowPoint(date = today, amountMinor = summary.netWorthBaseMinor))

            val xirr = ReturnsCalculator.computeXirr(
                trackingMode = effectiveMode,
                hasCompleteExternalCashflowHistory = !hasSnapshotOnlyAccounts && flows.size >= 2,
                cashFlows = flows,
            )

            ReturnsUiState(
                isLoading = false,
                scope = scope,
                window = window,
                baseCurrency = baseCurrency,
                waterfall = waterfall,
                calendarMonths = calendar.reversed(),
                annualSummaries = annualSummaries,
                todayPnlBaseMinor = summary.dailyPnlBaseMinor,
                monthPnlBaseMinor = monthPnl,
                yearPnlBaseMinor = yearPnl,
                twrBps = twr,
                xirrResult = xirr,
                selectedDrilldownBucketKey = cur.selectedDrilldownBucketKey,
                curvePoints = windowPoints,
            )
        }
        _uiState.update { current ->
            computed.copy(selectedDrilldownBucketKey = current.selectedDrilldownBucketKey)
        }
    }

    companion object {
        private val EXTERNAL_CASHFLOW_ROLES = setOf("deposit_withdraw", "contribution_redemption")

        fun convertMinorToBase(
            amountMinor: Long,
            currency: String,
            baseCurrency: String,
            fxSnapshots: Map<String, FxSnapshotRecord>,
        ): Long? {
            val from = currency.trim().uppercase()
            val to = baseCurrency.trim().uppercase()
            if (from == to) return amountMinor
            val direct = fxSnapshots["$from/$to"]?.rateMicros
            if (direct != null && direct > 0L) {
                return MoneyMath.convertCurrencyMinor(amountMinor, from, to, direct)
            }
            val inverse = fxSnapshots["$to/$from"]?.rateMicros
            if (inverse != null && inverse > 0L) {
                val invScaled = (MoneyMath.FX_SCALE * MoneyMath.FX_SCALE) / inverse
                return MoneyMath.convertCurrencyMinor(amountMinor, from, to, invScaled)
            }
            return null
        }
    }
}
