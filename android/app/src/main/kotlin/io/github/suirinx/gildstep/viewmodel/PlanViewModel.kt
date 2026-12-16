package io.github.suirinx.gildstep.viewmodel

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import io.github.suirinx.gildstep.data.database.VaultBootState
import io.github.suirinx.gildstep.domain.analytics.DcaBacktestEngine
import io.github.suirinx.gildstep.domain.analytics.DcaBacktestFrequency
import io.github.suirinx.gildstep.domain.analytics.DcaBacktestResult
import io.github.suirinx.gildstep.domain.ledger.DataHealthEngine
import io.github.suirinx.gildstep.domain.ledger.DataHealthReport
import io.github.suirinx.gildstep.domain.ledger.HealthCheckId
import io.github.suirinx.gildstep.domain.ledger.LedgerEngine
import io.github.suirinx.gildstep.domain.money.MoneyMath
import io.github.suirinx.gildstep.domain.money.MoneyParseResult
import io.github.suirinx.gildstep.model.AutoBackupTrigger
import io.github.suirinx.gildstep.model.DcaPlanRecord
import io.github.suirinx.gildstep.model.GoalRecord
import io.github.suirinx.gildstep.model.ObligationRecord
import io.github.suirinx.gildstep.model.PortfolioScope
import io.github.suirinx.gildstep.model.RebalanceTargetRecord
import java.time.Instant
import java.time.LocalDate
import java.util.UUID
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

data class PlanUiState(
    val isLoading: Boolean = true,
    val isRepairing: Boolean = false,
    val baseCurrency: String = "CNY",
    val goals: List<GoalRecord> = emptyList(),
    val dcaPlans: List<DcaPlanRecord> = emptyList(),
    val obligations: List<ObligationRecord> = emptyList(),
    val rebalanceTargets: List<RebalanceTargetRecord> = emptyList(),
    val healthReport: DataHealthReport? = null,
    val dismissedHealthIds: Set<HealthCheckId> = emptySet(),
    // Wave C + P0-04: Real Historical DCA Backtest UI state (zero synthetic waveforms)
    val dcaPresetId: String = "nasdaq100",
    val dcaWindowYears: Int = 3,
    val dcaFrequency: DcaBacktestFrequency = DcaBacktestFrequency.MONTHLY,
    val dcaInitialLumpText: String = "0",
    val dcaPeriodicAmountText: String = "1000",
    val isRunningDcaBacktest: Boolean = false,
    val dcaBacktestResult: DcaBacktestResult? = null,
    val dcaBacktestLabelZh: String = "",
    val dcaBacktestLabelEn: String = "",
    val dcaErrorZh: String? = null,
    val dcaErrorEn: String? = null,
    val statusMessage: String? = null,
)

/**
 * Task-scoped ViewModel for Plan (Goals, DCA + Historical Backtest, Obligations, Rebalance Targets)
 * and the unified 11-item Data Health Center with real 1-tap repair actions (B18).
 */
class PlanViewModel(
    private val container: GildstepAppContainer,
) : ViewModel() {

    private val _uiState = MutableStateFlow(PlanUiState())
    val uiState: StateFlow<PlanUiState> = _uiState.asStateFlow()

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
        runDcaBacktest()
    }

    fun dismissHealthCheck(id: HealthCheckId) {
        if (id == HealthCheckId.DATABASE_ANOMALY) return
        _uiState.update { it.copy(dismissedHealthIds = it.dismissedHealthIds + id) }
        manualTrigger.value += 1L
    }

    fun updateDcaBacktestParams(
        presetId: String = _uiState.value.dcaPresetId,
        windowYears: Int = _uiState.value.dcaWindowYears,
        frequency: DcaBacktestFrequency = _uiState.value.dcaFrequency,
        initialLumpText: String = _uiState.value.dcaInitialLumpText,
        periodicAmountText: String = _uiState.value.dcaPeriodicAmountText,
    ) {
        _uiState.update {
            it.copy(
                dcaPresetId = presetId,
                dcaWindowYears = windowYears.coerceIn(1, 10),
                dcaFrequency = frequency,
                dcaInitialLumpText = initialLumpText,
                dcaPeriodicAmountText = periodicAmountText,
            )
        }
        runDcaBacktest()
    }

    fun runDcaBacktest() {
        viewModelScope.launch {
            val cur = _uiState.value
            _uiState.update { it.copy(isRunningDcaBacktest = true, dcaErrorZh = null, dcaErrorEn = null) }

            data class PresetTarget(val symbol: String, val market: String, val currency: String)
            val target = when (cur.dcaPresetId.lowercase()) {
                "sp500" -> PresetTarget("SPY", "US", "USD")
                "csi300" -> PresetTarget("510300", "CN_ETF", "CNY")
                "hstech" -> PresetTarget("03033", "HK", "HKD")
                "gold" -> PresetTarget("GLD", "US", "USD")
                "dividend" -> PresetTarget("510880", "CN_ETF", "CNY")
                else -> PresetTarget("QQQ", "US", "USD")
            }

            val allowOnline = container.preferencesRepo.preferences.value.allowOnlineSymbolSearch
            val series = withContext(Dispatchers.IO) {
                container.marketRadarService.fetchDcaHistoricalSeries(
                    symbol = target.symbol,
                    market = target.market,
                    years = cur.dcaWindowYears,
                    allowOnline = allowOnline,
                    frequency = cur.dcaFrequency,
                    assetCurrency = target.currency,
                    baseCurrency = target.currency,
                )
            }

            if (!series.isAvailable || series.points.size < 2) {
                _uiState.update {
                    it.copy(
                        isRunningDcaBacktest = false,
                        dcaBacktestResult = null,
                        dcaBacktestLabelZh = series.sourceLabelZh,
                        dcaBacktestLabelEn = series.sourceLabelEn,
                        dcaErrorZh = series.errorReasonZh ?: "未能拉取真实历史行情，请联网后点击重试。",
                        dcaErrorEn = series.errorReasonEn ?: "Unable to fetch real historical series. Connect and tap Retry.",
                    )
                }
                return@launch
            }

            val res = withContext(Dispatchers.Default) {
                val lump = when (val r = MoneyMath.parseMinorUnits(cur.dcaInitialLumpText.ifBlank { "0" }, target.currency)) {
                    is MoneyParseResult.Ok -> r.value.coerceAtLeast(0L)
                    is MoneyParseResult.Err -> 0L
                }
                val periodic = when (val r = MoneyMath.parseMinorUnits(cur.dcaPeriodicAmountText.ifBlank { "1000" }, target.currency)) {
                    is MoneyParseResult.Ok -> r.value.coerceAtLeast(100L)
                    is MoneyParseResult.Err -> 100_000L
                }
                DcaBacktestEngine.runBacktest(
                    initialLumpSumMinor = lump,
                    periodicAmountMinor = periodic,
                    frequency = cur.dcaFrequency,
                    windowYears = cur.dcaWindowYears,
                    priceSeries = series.points,
                    currency = target.currency,
                    baseCurrency = target.currency,
                    isHistoricalSample = false,
                )
            }
            _uiState.update {
                it.copy(
                    isRunningDcaBacktest = false,
                    dcaBacktestResult = if (res.isUnavailable) null else res,
                    dcaBacktestLabelZh = series.sourceLabelZh,
                    dcaBacktestLabelEn = series.sourceLabelEn,
                    dcaErrorZh = if (res.isUnavailable) res.unavailableReasonZh else null,
                    dcaErrorEn = if (res.isUnavailable) res.unavailableReasonEn else null,
                )
            }
        }
    }

    fun createGoal(name: String, category: String, targetMinor: Long, currency: String, targetDate: String) {
        viewModelScope.launch {
            if (name.isBlank() || targetMinor <= 0L) return@launch
            val now = Instant.now().toString()
            container.ledgerRepo.upsertGoal(
                GoalRecord(
                    id = "goal-${UUID.randomUUID().toString().take(10)}",
                    name = name.trim(),
                    category = category,
                    targetAmountMinor = targetMinor,
                    currency = currency,
                    targetDate = targetDate,
                    createdAt = now,
                    updatedAt = now,
                ),
            )
        }
    }

    fun saveRebalanceTarget(targetWeightsJson: String, driftThresholdBps: Int = 500) {
        viewModelScope.launch {
            val now = Instant.now().toString()
            container.ledgerRepo.upsertRebalanceTarget(
                RebalanceTargetRecord(
                    id = "rebal-default-class",
                    groupScopeKey = "ALL",
                    targetLevel = "asset_class",
                    templateName = "Custom",
                    targetWeightsJson = targetWeightsJson,
                    driftThresholdBps = driftThresholdBps,
                    updatedAt = now,
                ),
            )
        }
    }

    /**
     * B18: Real 1-tap repair for Missing Market Prices & Stale/Missing FX Rates directly from Data Health Center!
     */
    fun repairQuotesAndFxNow() {
        viewModelScope.launch {
            if (_uiState.value.isRepairing || container.recoveryGuard.isWriteBlocked) return@launch
            _uiState.update { it.copy(isRepairing = true, statusMessage = null) }
            runCatching {
                container.marketQuoteCoordinator.refreshNow(force = true)
            }.onSuccess {
                _uiState.update { it.copy(isRepairing = false, statusMessage = "QUOTES_REFRESHED") }
                manualTrigger.value += 1L
            }.onFailure { err ->
                _uiState.update { it.copy(isRepairing = false, statusMessage = err.message) }
            }
        }
    }

    fun runManualLocalBackupNow() {
        viewModelScope.launch {
            if (_uiState.value.isRepairing) return@launch
            _uiState.update { it.copy(isRepairing = true, statusMessage = null) }
            runCatching {
                val receipt = container.recoveryGuard.createAutomaticLocalBackup(
                    dbHelper = container.ledgerDbHelper,
                    trigger = AutoBackupTrigger.DAILY,
                )
                container.preferencesRepo.update {
                    it.copy(lastBackupAt = receipt.createdAtUtc, lastBackupPath = receipt.file.name)
                }
                receipt
            }.onSuccess {
                _uiState.update { it.copy(isRepairing = false, statusMessage = "BACKUP_OK") }
                manualTrigger.value += 1L
            }.onFailure { err ->
                _uiState.update { it.copy(isRepairing = false, statusMessage = err.message) }
            }
        }
    }

    fun refresh() {
        manualTrigger.value += 1L
    }

    private data class PlanComputedSnapshot(
        val baseCurrency: String?,
        val goals: List<GoalRecord>?,
        val dcaPlans: List<DcaPlanRecord>?,
        val obligations: List<ObligationRecord>?,
        val rebalanceTargets: List<RebalanceTargetRecord>?,
        val healthReport: DataHealthReport,
    )

    private suspend fun computeAndEmit() {
        val dismissedSnapshot = _uiState.value.dismissedHealthIds
        val computed = withContext(Dispatchers.Default) {
            val boot = container.recoveryGuard.bootState.value
            val dbAnomaly = (boot as? VaultBootState.CorruptedReadOnly)?.detailMessage
            if (boot is VaultBootState.CorruptedReadOnly) {
                val emptySummary = LedgerEngine.computePortfolioSummary(
                    scope = PortfolioScope.NET_WORTH,
                    asOfDate = LocalDate.now().toString(),
                    baseCurrency = "CNY",
                    accounts = emptyList(),
                    assets = emptyList(),
                    events = emptyList(),
                    positionEntries = emptyList(),
                    cashEntries = emptyList(),
                    quoteSnapshots = emptyMap(),
                    fxSnapshots = emptyMap(),
                )
                val report = DataHealthEngine.evaluate(
                    summary = emptySummary,
                    events = emptyList(),
                    cashCheckpoints = emptyList(),
                    corporateActions = emptyList(),
                    fxSnapshots = emptyMap(),
                    openConflicts = emptyList(),
                    lastBackupAtUtc = null,
                    databaseCorruptedOrWarning = dbAnomaly,
                )
                return@withContext PlanComputedSnapshot(
                    baseCurrency = null,
                    goals = null,
                    dcaPlans = null,
                    obligations = null,
                    rebalanceTargets = null,
                    healthReport = report,
                )
            }

            val prefs = container.preferencesRepo.preferences.value
            val accounts = container.accountRepo.listAccounts()
            val instruments = container.accountRepo.listInstruments()
            val assets = container.accountRepo.listAssets()
            val events = container.ledgerRepo.listAllEvents()
            val pos = container.ledgerRepo.listAllPositionEntries()
            val cash = container.ledgerRepo.listAllCashEntries()
            val quotes = container.ledgerRepo.listQuoteSnapshots()
            val fx = container.ledgerRepo.listFxSnapshots()
            val checkpoints = container.ledgerRepo.listCashCheckpoints()
            val corpActions = container.ledgerRepo.listCorporateActions()
            val conflicts = container.syncStateRepo.listOpenConflicts()

            val summary = LedgerEngine.computePortfolioSummary(
                scope = PortfolioScope.NET_WORTH,
                asOfDate = LocalDate.now().toString(),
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

            val report = DataHealthEngine.evaluate(
                summary = summary,
                events = events,
                cashCheckpoints = checkpoints,
                corporateActions = corpActions,
                fxSnapshots = fx,
                openConflicts = conflicts,
                lastBackupAtUtc = prefs.lastBackupAt,
                databaseCorruptedOrWarning = dbAnomaly,
                dismissedIds = dismissedSnapshot,
            )

            PlanComputedSnapshot(
                baseCurrency = prefs.baseCurrency,
                goals = container.ledgerRepo.listGoals(),
                dcaPlans = container.ledgerRepo.listDcaPlans(),
                obligations = container.ledgerRepo.listObligations(),
                rebalanceTargets = container.ledgerRepo.listRebalanceTargets(),
                healthReport = report,
            )
        }
        _uiState.update { current ->
            current.copy(
                isLoading = false,
                baseCurrency = computed.baseCurrency ?: current.baseCurrency,
                goals = computed.goals ?: current.goals,
                dcaPlans = computed.dcaPlans ?: current.dcaPlans,
                obligations = computed.obligations ?: current.obligations,
                rebalanceTargets = computed.rebalanceTargets ?: current.rebalanceTargets,
                healthReport = computed.healthReport,
            )
        }
    }
}
