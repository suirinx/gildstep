package io.github.suirinx.gildstep.viewmodel

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import io.github.suirinx.gildstep.data.database.VaultBootState
import io.github.suirinx.gildstep.domain.ledger.DataHealthEngine
import io.github.suirinx.gildstep.domain.ledger.DataHealthReport
import io.github.suirinx.gildstep.domain.ledger.HealthCheckId
import io.github.suirinx.gildstep.domain.ledger.LedgerEngine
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
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

data class PlanUiState(
    val isLoading: Boolean = true,
    val baseCurrency: String = "CNY",
    val goals: List<GoalRecord> = emptyList(),
    val dcaPlans: List<DcaPlanRecord> = emptyList(),
    val obligations: List<ObligationRecord> = emptyList(),
    val rebalanceTargets: List<RebalanceTargetRecord> = emptyList(),
    val healthReport: DataHealthReport? = null,
    val dismissedHealthIds: Set<HealthCheckId> = emptySet(),
    val statusMessage: String? = null,
)

/**
 * Task-scoped ViewModel for Plan (Goals, DCA, Obligations, Rebalance Targets)
 * and the unified 11-item Data Health Center.
 */
class PlanViewModel(
    private val container: GildstepAppContainer,
) : ViewModel() {

    private val _uiState = MutableStateFlow(PlanUiState())
    val uiState: StateFlow<PlanUiState> = _uiState.asStateFlow()

    init {
        viewModelScope.launch {
            container.ledgerRepo.revisionFlow.collectLatest {
                refresh()
            }
        }
    }

    fun dismissHealthCheck(id: HealthCheckId) {
        if (id == HealthCheckId.DATABASE_ANOMALY) return
        val next = _uiState.value.dismissedHealthIds + id
        _uiState.value = _uiState.value.copy(dismissedHealthIds = next)
        refresh()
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

    fun runManualLocalBackupNow() {
        viewModelScope.launch {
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
                _uiState.value = _uiState.value.copy(statusMessage = "BACKUP_OK")
                refresh()
            }.onFailure { err ->
                _uiState.value = _uiState.value.copy(statusMessage = err.message)
            }
        }
    }

    fun refresh() {
        viewModelScope.launch {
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
                    return@withContext _uiState.value.copy(isLoading = false, healthReport = report)
                }

                val prefs = container.preferencesRepo.preferences.value
                val accounts = container.accountRepo.listAccounts()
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
                    dismissedIds = _uiState.value.dismissedHealthIds,
                )

                PlanUiState(
                    isLoading = false,
                    baseCurrency = prefs.baseCurrency,
                    goals = container.ledgerRepo.listGoals(),
                    dcaPlans = container.ledgerRepo.listDcaPlans(),
                    obligations = container.ledgerRepo.listObligations(),
                    rebalanceTargets = container.ledgerRepo.listRebalanceTargets(),
                    healthReport = report,
                    dismissedHealthIds = _uiState.value.dismissedHealthIds,
                    statusMessage = _uiState.value.statusMessage,
                )
            }
            _uiState.value = computed
        }
    }
}
