package io.github.suirinx.gildstep.viewmodel

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import io.github.suirinx.gildstep.data.database.VaultBootState
import io.github.suirinx.gildstep.data.repositories.AccountRepository
import io.github.suirinx.gildstep.domain.analytics.AutoSipSettlementEngine
import io.github.suirinx.gildstep.domain.analytics.CreditCardCycleSnapshot
import io.github.suirinx.gildstep.domain.analytics.CreditCardReminderEngine
import io.github.suirinx.gildstep.domain.analytics.DcaBacktestEngine
import io.github.suirinx.gildstep.domain.analytics.DcaBacktestFrequency
import io.github.suirinx.gildstep.domain.analytics.DcaBacktestResult
import io.github.suirinx.gildstep.domain.ledger.ComputedHolding
import io.github.suirinx.gildstep.domain.ledger.DataHealthEngine
import io.github.suirinx.gildstep.domain.ledger.DataHealthReport
import io.github.suirinx.gildstep.domain.ledger.HealthCheckId
import io.github.suirinx.gildstep.domain.ledger.LedgerEngine
import io.github.suirinx.gildstep.domain.money.MoneyMath
import io.github.suirinx.gildstep.domain.money.MoneyParseResult
import io.github.suirinx.gildstep.market.QdiiQuotaItem
import io.github.suirinx.gildstep.model.AccountRecord
import io.github.suirinx.gildstep.model.AccountType
import io.github.suirinx.gildstep.model.AssetRecord
import io.github.suirinx.gildstep.model.AutoBackupTrigger
import io.github.suirinx.gildstep.model.DcaPlanHistoryEntry
import io.github.suirinx.gildstep.model.DcaPlanRecord
import io.github.suirinx.gildstep.model.FxSnapshotRecord
import io.github.suirinx.gildstep.model.GoalRecord
import io.github.suirinx.gildstep.model.MarketDataSourcePreference
import io.github.suirinx.gildstep.model.ObligationRecord
import io.github.suirinx.gildstep.model.PortfolioScope
import io.github.suirinx.gildstep.model.QuoteSnapshotRecord
import io.github.suirinx.gildstep.model.RebalanceTargetRecord
import java.io.File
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
    val dcaPlanHistory: List<DcaPlanHistoryEntry> = emptyList(),
    val sipSummaryKpis: AutoSipSettlementEngine.AutoSipSummaryKpis = AutoSipSettlementEngine.AutoSipSummaryKpis(
        activePlanCount = 0,
        pausedPlanCount = 0,
        dailyPlannedMinor = 0L,
        todayActualPostedMinor = 0L,
        monthActualCount = 0,
        monthPlannedCount = 0,
        quotaWarningCount = 0,
        duePendingCount = 0,
    ),
    val dueSettlementCandidates: List<AutoSipSettlementEngine.AutoSipSettlementCandidate> = emptyList(),
    val assetsById: Map<String, AssetRecord> = emptyMap(),
    val accounts: List<AccountRecord> = emptyList(),
    val creditCardSnapshots: List<CreditCardCycleSnapshot> = emptyList(),
    val urgentCreditCardSnapshots: List<CreditCardCycleSnapshot> = emptyList(),
    val creditCardFeatureEnabled: Boolean = true,
    val quotaByFundCode: Map<String, QdiiQuotaItem> = emptyMap(),
    val obligations: List<ObligationRecord> = emptyList(),
    val rebalanceTargets: List<RebalanceTargetRecord> = emptyList(),
    val healthReport: DataHealthReport? = null,
    val dismissedHealthIds: Set<HealthCheckId> = emptySet(),
    val missingPriceHoldings: List<ComputedHolding> = emptyList(),
    val missingCostHoldings: List<ComputedHolding> = emptyList(),
    val staleFxPairs: List<String> = emptyList(),
    val localAutoBackups: List<File> = emptyList(),
    val dbIntegrityDetail: String? = null,
    val activeDataSourcePreference: MarketDataSourcePreference = MarketDataSourcePreference.AUTO,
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

    fun saveDcaPlan(
        existingId: String? = null,
        assetId: String,
        accountId: String,
        amountMinor: Long,
        currency: String,
        frequency: String,
        dayOfPeriod: Int,
        nextRunDate: String,
        autoPostOnNav: Boolean,
        note: String? = null,
    ) {
        if (assetId.isBlank() || accountId.isBlank() || amountMinor <= 0L) return
        viewModelScope.launch {
            val now = Instant.now().toString()
            val prev = existingId?.let { id -> _uiState.value.dcaPlans.firstOrNull { it.id == id } }
            val planId = prev?.id ?: "dca-${UUID.randomUUID().toString().take(10)}"
            val asset = _uiState.value.assetsById[assetId]
            val normalizedNext = runCatching {
                AutoSipSettlementEngine.adjustToTradingDay(LocalDate.parse(nextRunDate), asset?.market ?: "CN").toString()
            }.getOrDefault(nextRunDate)
            val record = DcaPlanRecord(
                id = planId,
                assetId = assetId,
                accountId = accountId,
                amountMinor = amountMinor,
                currency = currency.uppercase(),
                frequency = frequency.lowercase(),
                dayOfPeriod = dayOfPeriod.coerceIn(1, 28),
                nextRunDate = normalizedNext,
                active = prev?.active ?: true,
                autoPostOnNav = autoPostOnNav,
                lastSettledNavDate = prev?.lastSettledNavDate,
                note = note?.trim()?.takeIf { it.isNotBlank() },
                lastExecutedAt = prev?.lastExecutedAt,
                createdAt = prev?.createdAt ?: now,
                updatedAt = now,
            )
            container.ledgerRepo.upsertDcaPlan(record)
            runCatching {
                container.preferencesRepo.appendDcaPlanHistory(
                    DcaPlanHistoryEntry(
                        id = "dcah-${UUID.randomUUID().toString().take(8)}",
                        planId = planId,
                        assetSymbol = asset?.symbol ?: assetId,
                        action = if (prev == null) "CREATED" else "UPDATED",
                        summary = "${record.frequency} · ${MoneyMath.formatCanonicalMinor(amountMinor, currency)} $currency",
                        recordedAtUtc = now,
                    ),
                )
            }
            _uiState.update { it.copy(statusMessage = if (prev == null) "SIP_CREATED" else "SIP_UPDATED") }
            manualTrigger.value += 1L
        }
    }

    fun toggleDcaPlanActive(plan: DcaPlanRecord) {
        viewModelScope.launch {
            val now = Instant.now().toString()
            val nextActive = !plan.active
            container.ledgerRepo.upsertDcaPlan(plan.copy(active = nextActive, updatedAt = now))
            val sym = _uiState.value.assetsById[plan.assetId]?.symbol ?: plan.assetId
            runCatching {
                container.preferencesRepo.appendDcaPlanHistory(
                    DcaPlanHistoryEntry(
                        id = "dcah-${UUID.randomUUID().toString().take(8)}",
                        planId = plan.id,
                        assetSymbol = sym,
                        action = if (nextActive) "RESUMED" else "PAUSED",
                        summary = if (nextActive) "Resumed" else "Paused",
                        recordedAtUtc = now,
                    ),
                )
            }
            manualTrigger.value += 1L
        }
    }

    fun skipNextDcaPlanRun(plan: DcaPlanRecord) {
        viewModelScope.launch {
            val now = Instant.now().toString()
            val market = _uiState.value.assetsById[plan.assetId]?.market ?: "CN"
            val nextDate = AutoSipSettlementEngine.computeNextRunDate(
                frequency = plan.frequency,
                dayOfPeriod = plan.dayOfPeriod,
                fromDateIso = plan.nextRunDate,
                market = market,
            )
            container.ledgerRepo.upsertDcaPlan(plan.copy(nextRunDate = nextDate, updatedAt = now))
            val sym = _uiState.value.assetsById[plan.assetId]?.symbol ?: plan.assetId
            runCatching {
                container.preferencesRepo.appendDcaPlanHistory(
                    DcaPlanHistoryEntry(
                        id = "dcah-${UUID.randomUUID().toString().take(8)}",
                        planId = plan.id,
                        assetSymbol = sym,
                        action = "SKIPPED",
                        summary = "${plan.nextRunDate} -> $nextDate",
                        recordedAtUtc = now,
                    ),
                )
            }
            _uiState.update { it.copy(statusMessage = "SIP_SKIPPED") }
            manualTrigger.value += 1L
        }
    }

    fun deleteDcaPlan(plan: DcaPlanRecord) {
        viewModelScope.launch {
            val now = Instant.now().toString()
            container.ledgerRepo.deleteDcaPlan(plan.id)
            val sym = _uiState.value.assetsById[plan.assetId]?.symbol ?: plan.assetId
            runCatching {
                container.preferencesRepo.appendDcaPlanHistory(
                    DcaPlanHistoryEntry(
                        id = "dcah-${UUID.randomUUID().toString().take(8)}",
                        planId = plan.id,
                        assetSymbol = sym,
                        action = "DELETED",
                        summary = "Deleted plan",
                        recordedAtUtc = now,
                    ),
                )
            }
            manualTrigger.value += 1L
        }
    }

    fun settleDueAutoSipPlansNow() {
        viewModelScope.launch {
            if (_uiState.value.isRepairing || container.recoveryGuard.isWriteBlocked) return@launch
            _uiState.update { it.copy(isRepairing = true, statusMessage = null) }
            val due = _uiState.value.dueSettlementCandidates.filter { !it.alreadySettled && !it.quotaWarning.isPaused }
            var settledCount = 0
            for (cand in due) {
                val receipt = runCatching { container.ledgerRepo.settleAutoSipCandidate(cand) }.getOrNull()
                if (receipt != null) {
                    settledCount += 1
                    runCatching {
                        container.preferencesRepo.appendDcaPlanHistory(
                            DcaPlanHistoryEntry(
                                id = "dcah-${UUID.randomUUID().toString().take(8)}",
                                planId = receipt.planId,
                                assetSymbol = receipt.symbol,
                                action = "SETTLED",
                                summary = "${receipt.navDate} · ${MoneyMath.formatCanonicalMinor(receipt.amountMinor, receipt.currency)} ${receipt.currency}",
                                recordedAtUtc = Instant.now().toString(),
                            ),
                        )
                    }
                }
            }
            _uiState.update {
                it.copy(
                    isRepairing = false,
                    statusMessage = if (settledCount > 0) "SIP_SETTLED:$settledCount" else "SIP_NONE_DUE",
                )
            }
            manualTrigger.value += 1L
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
     * Round 7 Wave 2: Real awaiting 1-tap repair for Missing Market Prices & Stale/Missing FX Rates
     * directly from Data Health Center — genuinely awaits completion and surfaces exact counts!
     */
    fun repairQuotesAndFxNow() {
        viewModelScope.launch {
            if (_uiState.value.isRepairing || container.recoveryGuard.isWriteBlocked) return@launch
            _uiState.update { it.copy(isRepairing = true, statusMessage = null) }
            runCatching {
                container.marketQuoteCoordinator.refreshNowAndAwait(force = true)
            }.onSuccess { outcome ->
                val msg = when {
                    outcome.errorMessage != null -> "ERROR:${outcome.errorMessage}"
                    else -> "QUOTES_REFRESHED:${outcome.refreshedQuotesCount}:${outcome.failedInstrumentIds.size}:${outcome.refreshedFxCount}"
                }
                _uiState.update { it.copy(isRepairing = false, statusMessage = msg) }
                manualTrigger.value += 1L
            }.onFailure { err ->
                _uiState.update { it.copy(isRepairing = false, statusMessage = "ERROR:${err.message ?: "Refresh failed"}") }
            }
        }
    }

    fun switchDataSourceAndRetryQuotes() {
        viewModelScope.launch {
            if (_uiState.value.isRepairing || container.recoveryGuard.isWriteBlocked) return@launch
            val order = MarketDataSourcePreference.entries
            val curPref = container.preferencesRepo.preferences.value.marketDataSourcePreference
            val nextPref = order[(order.indexOf(curPref) + 1) % order.size]
            container.preferencesRepo.update { it.copy(marketDataSourcePreference = nextPref) }
            container.notifyPreferencesChanged()
            _uiState.update { it.copy(activeDataSourcePreference = nextPref) }
            repairQuotesAndFxNow()
        }
    }

    fun saveManualQuotePrice(holding: ComputedHolding, priceText: String) {
        val parsed = MoneyMath.parseScaledPrice(priceText)
        if (parsed !is MoneyParseResult.Ok || parsed.value <= 0L) {
            _uiState.update { it.copy(statusMessage = "ERROR:INVALID_PRICE") }
            return
        }
        viewModelScope.launch {
            if (container.recoveryGuard.isWriteBlocked) return@launch
            val nowIso = Instant.now().toString()
            val todayIso = LocalDate.now().toString()
            runCatching {
                container.ledgerRepo.upsertQuoteSnapshot(
                    QuoteSnapshotRecord(
                        instrumentId = holding.instrumentId,
                        source = "manual",
                        originalSymbol = holding.symbol,
                        market = holding.market,
                        currency = holding.currency,
                        priceUnit = "share",
                        priceScaled = parsed.value,
                        prevCloseScaled = holding.prevClosePriceScaled ?: parsed.value,
                        changeBps = 0,
                        priceType = "manual",
                        marketTradeDate = todayIso,
                        observedAt = nowIso,
                        firstAvailableAt = nowIso,
                        fetchedAt = nowIso,
                        quality = "manual",
                    ),
                )
            }.onSuccess {
                _uiState.update { it.copy(statusMessage = "MANUAL_PRICE_SAVED:${holding.symbol}") }
                manualTrigger.value += 1L
            }.onFailure { err ->
                _uiState.update { it.copy(statusMessage = "ERROR:${err.message ?: "Save failed"}") }
            }
        }
    }

    fun saveManualFxRate(pair: String, rateText: String) {
        val parsed = MoneyMath.parseFxMicros(rateText)
        if (parsed !is MoneyParseResult.Ok || parsed.value <= 0L) {
            _uiState.update { it.copy(statusMessage = "ERROR:INVALID_FX") }
            return
        }
        val parts = pair.uppercase().split("/")
        if (parts.size != 2) return
        viewModelScope.launch {
            if (container.recoveryGuard.isWriteBlocked) return@launch
            val nowIso = Instant.now().toString()
            runCatching {
                container.ledgerRepo.upsertFxSnapshot(
                    FxSnapshotRecord(
                        pair = "${parts[0]}/${parts[1]}",
                        fromCurrency = parts[0],
                        toCurrency = parts[1],
                        rateMicros = parsed.value,
                        source = "manual",
                        isCnhOffshore = false,
                        referenceType = "manual",
                        observedAt = nowIso,
                        firstAvailableAt = nowIso,
                        fetchedAt = nowIso,
                        quality = "manual",
                    ),
                )
            }.onSuccess {
                _uiState.update { it.copy(statusMessage = "MANUAL_FX_SAVED:$pair") }
                manualTrigger.value += 1L
            }.onFailure { err ->
                _uiState.update { it.copy(statusMessage = "ERROR:${err.message ?: "Save FX failed"}") }
            }
        }
    }

    fun repairMissingCostBasis(holding: ComputedHolding, avgCostText: String) {
        val parsed = MoneyMath.parseScaledPrice(avgCostText)
        if (parsed !is MoneyParseResult.Ok || parsed.value <= 0L) {
            _uiState.update { it.copy(statusMessage = "ERROR:INVALID_COST") }
            return
        }
        viewModelScope.launch {
            if (container.recoveryGuard.isWriteBlocked) return@launch
            runCatching {
                container.ledgerRepo.editHoldingPosition(
                    assetId = holding.assetId,
                    targetSharesScaled = holding.quantityScaled,
                    avgCostScaled = parsed.value,
                    accountId = holding.accountId,
                    customName = holding.name,
                )
            }.onSuccess {
                _uiState.update { it.copy(statusMessage = "COST_BASIS_SAVED:${holding.symbol}") }
                manualTrigger.value += 1L
            }.onFailure { err ->
                _uiState.update { it.copy(statusMessage = "ERROR:${err.message ?: "Save cost failed"}") }
            }
        }
    }

    fun runDatabaseIntegrityCheck() {
        viewModelScope.launch {
            _uiState.update { it.copy(isRepairing = true) }
            val result = runCatching { container.recoveryGuard.inspectAtStartup() }.getOrNull()
            val detail = when (result) {
                is VaultBootState.HealthyExisting -> "INTEGRITY_OK:${result.accountCount}:${result.eventCount}"
                is VaultBootState.CleanNeedsOnboarding -> "INTEGRITY_OK:0:0"
                is VaultBootState.CorruptedReadOnly -> "INTEGRITY_FAIL:${result.detailMessage}"
                null -> "INTEGRITY_FAIL:Check unavailable"
            }
            _uiState.update { it.copy(isRepairing = false, dbIntegrityDetail = detail, statusMessage = detail) }
            manualTrigger.value += 1L
        }
    }

    fun restoreFromLocalBackup(file: File) {
        viewModelScope.launch {
            if (_uiState.value.isRepairing) return@launch
            _uiState.update { it.copy(isRepairing = true) }
            runCatching {
                require(file.name.endsWith(".sqlite.bak")) { "Encrypted .gsbackup requires recovery passphrase in Recovery screen" }
                container.recoveryGuard.restoreFromVerifiedStagingFile(file)
            }.onSuccess {
                container.ledgerRepo.notifyChanged()
                _uiState.update { it.copy(isRepairing = false, statusMessage = "BACKUP_RESTORED:${file.name}") }
                manualTrigger.value += 1L
            }.onFailure { err ->
                _uiState.update { it.copy(isRepairing = false, statusMessage = "ERROR:${err.message ?: "Restore failed"}") }
            }
        }
    }

    fun saveObligation(
        existingId: String? = null,
        name: String,
        kind: String,
        linkedCashAccountId: String,
        amountMinor: Long,
        currency: String,
        dayOfMonth: Int,
        repayMode: String = "manual",
    ) {
        if (name.isBlank() || linkedCashAccountId.isBlank() || amountMinor <= 0L) return
        viewModelScope.launch {
            if (container.recoveryGuard.isWriteBlocked) return@launch
            val now = Instant.now().toString()
            val prev = existingId?.let { id -> _uiState.value.obligations.firstOrNull { it.id == id } }
            val normalizedKind = kind.takeIf { it in setOf("dca", "fixed_maturity", "credit_card_bill", "other_mandatory") } ?: "other_mandatory"
            val normalizedRepayMode = repayMode.takeIf { it in setOf("manual", "auto_debit") } ?: "manual"
            container.ledgerRepo.upsertObligation(
                ObligationRecord(
                    id = prev?.id ?: "ob-${UUID.randomUUID().toString().take(10)}",
                    name = name.trim(),
                    kind = normalizedKind,
                    targetAssetId = prev?.targetAssetId,
                    linkedCashAccountId = linkedCashAccountId,
                    amountMinor = amountMinor,
                    currency = currency.uppercase(),
                    dayOfMonth = dayOfMonth.coerceIn(1, 31),
                    repayMode = normalizedRepayMode,
                    active = prev?.active ?: true,
                    createdAt = prev?.createdAt ?: now,
                    updatedAt = now,
                ),
            )
            _uiState.update { it.copy(statusMessage = if (prev == null) "OBLIGATION_CREATED" else "OBLIGATION_UPDATED") }
            manualTrigger.value += 1L
        }
    }

    fun toggleObligationActive(obligation: ObligationRecord) {
        viewModelScope.launch {
            if (container.recoveryGuard.isWriteBlocked) return@launch
            container.ledgerRepo.setObligationActive(obligation.id, !obligation.active)
            _uiState.update {
                it.copy(statusMessage = if (obligation.active) "OBLIGATION_PAID" else "OBLIGATION_REACTIVATED")
            }
            manualTrigger.value += 1L
        }
    }

    fun deleteObligation(obligationId: String) {
        viewModelScope.launch {
            if (container.recoveryGuard.isWriteBlocked) return@launch
            container.ledgerRepo.deleteObligation(obligationId)
            _uiState.update { it.copy(statusMessage = "OBLIGATION_DELETED") }
            manualTrigger.value += 1L
        }
    }

    fun createCreditCardAccount(
        name: String,
        institution: String,
        currency: String,
        encodedNotes: String,
    ) {
        viewModelScope.launch {
            if (name.isBlank() || container.recoveryGuard.isWriteBlocked) return@launch
            runCatching {
                container.accountRepo.createAccount(
                    name = name.trim(),
                    institution = institution.trim(),
                    accountType = AccountType.CREDIT_CARD,
                    defaultCurrency = currency.trim().uppercase(),
                    defaultTrackingMode = AccountRepository.defaultTrackingModeFor(AccountType.CREDIT_CARD),
                    includeInInvestment = false,
                    notes = encodedNotes,
                )
            }.onSuccess {
                _uiState.update { it.copy(statusMessage = "CREDIT_CARD_CREATED") }
                manualTrigger.value += 1L
            }.onFailure { err ->
                _uiState.update { it.copy(statusMessage = err.message) }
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
            }.onSuccess {
                _uiState.update { it.copy(statusMessage = "CREDIT_CARD_UPDATED") }
                manualTrigger.value += 1L
            }.onFailure { err ->
                _uiState.update { it.copy(statusMessage = err.message) }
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

    fun clearStatusMessage() {
        _uiState.update { it.copy(statusMessage = null) }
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
        val dcaPlanHistory: List<DcaPlanHistoryEntry>?,
        val sipSummaryKpis: AutoSipSettlementEngine.AutoSipSummaryKpis?,
        val dueSettlementCandidates: List<AutoSipSettlementEngine.AutoSipSettlementCandidate>?,
        val assetsById: Map<String, AssetRecord>?,
        val accounts: List<AccountRecord>?,
        val creditCardSnapshots: List<CreditCardCycleSnapshot>?,
        val urgentCreditCardSnapshots: List<CreditCardCycleSnapshot>?,
        val creditCardFeatureEnabled: Boolean = true,
        val quotaByFundCode: Map<String, QdiiQuotaItem>?,
        val obligations: List<ObligationRecord>?,
        val rebalanceTargets: List<RebalanceTargetRecord>?,
        val healthReport: DataHealthReport,
        val missingPriceHoldings: List<ComputedHolding> = emptyList(),
        val missingCostHoldings: List<ComputedHolding> = emptyList(),
        val staleFxPairs: List<String> = emptyList(),
        val localAutoBackups: List<File> = emptyList(),
        val activeDataSourcePreference: MarketDataSourcePreference = MarketDataSourcePreference.AUTO,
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
                    dcaPlanHistory = null,
                    sipSummaryKpis = null,
                    dueSettlementCandidates = null,
                    assetsById = null,
                    accounts = null,
                    creditCardSnapshots = null,
                    urgentCreditCardSnapshots = null,
                    quotaByFundCode = null,
                    obligations = null,
                    rebalanceTargets = null,
                    healthReport = report,
                    localAutoBackups = container.recoveryGuard.listAutomaticBackups(),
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

            val dcaPlans = container.ledgerRepo.listDcaPlans()
            val dcaHistory = runCatching { container.preferencesRepo.listDcaPlanHistory() }.getOrDefault(emptyList())
            val assetsById = assets.associateBy { it.id }
            val quotas: List<QdiiQuotaItem> = runCatching {
                container.qdiiFetcher.fetchQdiiQuotaList(allowOnline = false)
            }.getOrDefault(emptyList())
            val quotaByFundCode = quotas.associateBy { q -> q.fundCode.trim().uppercase() }
            val todayIso = LocalDate.now().toString()
            val eventGrossById = pos.groupBy { it.eventId }.mapValues { (_, list) -> list.sumOf { it.grossAmountMinor } }
            val dueCandidates = AutoSipSettlementEngine.evaluateDueSettlements(
                plans = dcaPlans,
                assetsById = assetsById,
                officialQuotesByInstrumentId = quotes,
                quotaByFundCode = quotaByFundCode,
                todayIso = todayIso,
            )
            val sipKpis = AutoSipSettlementEngine.computeSummaryKpis(
                plans = dcaPlans,
                assetsById = assetsById,
                quotaByFundCode = quotaByFundCode,
                activeEvents = events,
                eventGrossMinorById = eventGrossById,
                todayIso = todayIso,
            )

            val missingPriceHoldings = summary.holdings.filter { it.missingPrice && it.quantityScaled > 0L }
            val missingCostHoldings = summary.holdings.filter { it.quantityScaled > 0L && it.costBasisNativeMinor <= 0L && it.assetClass != "cash" }
            val staleFxPairs = report.checks.firstOrNull { it.id == HealthCheckId.STALE_FX }?.affectedIds.orEmpty()
            val localBackups = container.recoveryGuard.listAutomaticBackups()

            val todayLocal = LocalDate.now()
            val usedByCard = CreditCardReminderEngine.computeCardUsedBalancesMinor(
                accounts = accounts,
                events = events,
                cashEntries = cash,
                todayIso = todayIso,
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

            PlanComputedSnapshot(
                baseCurrency = prefs.baseCurrency,
                goals = container.ledgerRepo.listGoals(),
                dcaPlans = dcaPlans,
                dcaPlanHistory = dcaHistory,
                sipSummaryKpis = sipKpis,
                dueSettlementCandidates = dueCandidates,
                assetsById = assetsById,
                accounts = accounts,
                creditCardSnapshots = creditCardSnapshots,
                urgentCreditCardSnapshots = urgentCreditCardSnapshots,
                creditCardFeatureEnabled = prefs.creditCardFeatureEnabled,
                quotaByFundCode = quotaByFundCode,
                obligations = container.ledgerRepo.listObligations(includeInactive = true),
                rebalanceTargets = container.ledgerRepo.listRebalanceTargets(),
                healthReport = report,
                missingPriceHoldings = missingPriceHoldings,
                missingCostHoldings = missingCostHoldings,
                staleFxPairs = staleFxPairs,
                localAutoBackups = localBackups,
                activeDataSourcePreference = prefs.marketDataSourcePreference,
            )
        }
        _uiState.update { current ->
            current.copy(
                isLoading = false,
                baseCurrency = computed.baseCurrency ?: current.baseCurrency,
                goals = computed.goals ?: current.goals,
                dcaPlans = computed.dcaPlans ?: current.dcaPlans,
                dcaPlanHistory = computed.dcaPlanHistory ?: current.dcaPlanHistory,
                sipSummaryKpis = computed.sipSummaryKpis ?: current.sipSummaryKpis,
                dueSettlementCandidates = computed.dueSettlementCandidates ?: current.dueSettlementCandidates,
                assetsById = computed.assetsById ?: current.assetsById,
                accounts = computed.accounts ?: current.accounts,
                creditCardSnapshots = computed.creditCardSnapshots ?: current.creditCardSnapshots,
                urgentCreditCardSnapshots = computed.urgentCreditCardSnapshots ?: current.urgentCreditCardSnapshots,
                creditCardFeatureEnabled = computed.creditCardFeatureEnabled,
                quotaByFundCode = computed.quotaByFundCode ?: current.quotaByFundCode,
                obligations = computed.obligations ?: current.obligations,
                rebalanceTargets = computed.rebalanceTargets ?: current.rebalanceTargets,
                healthReport = computed.healthReport,
                missingPriceHoldings = computed.missingPriceHoldings,
                missingCostHoldings = computed.missingCostHoldings,
                staleFxPairs = computed.staleFxPairs,
                localAutoBackups = computed.localAutoBackups,
                activeDataSourcePreference = computed.activeDataSourcePreference,
            )
        }
    }
}
