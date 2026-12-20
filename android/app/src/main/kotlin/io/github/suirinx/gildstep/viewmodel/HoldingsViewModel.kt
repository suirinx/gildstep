package io.github.suirinx.gildstep.viewmodel

import androidx.compose.runtime.Immutable
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import io.github.suirinx.gildstep.data.repositories.AccountLinkedCounts
import io.github.suirinx.gildstep.data.repositories.AccountRepository
import io.github.suirinx.gildstep.data.repositories.LedgerRepository
import io.github.suirinx.gildstep.domain.ledger.ComputedHolding
import io.github.suirinx.gildstep.domain.ledger.LedgerEngine
import io.github.suirinx.gildstep.market.MarketQuoteCoordinatorState
import io.github.suirinx.gildstep.market.PublicChartInterval
import io.github.suirinx.gildstep.market.PublicMarketChartSnapshot
import io.github.suirinx.gildstep.model.AccountRecord
import io.github.suirinx.gildstep.model.AccountType
import io.github.suirinx.gildstep.model.ActivityPageItem
import io.github.suirinx.gildstep.model.AlertRuleRecord
import io.github.suirinx.gildstep.model.AppLocale
import io.github.suirinx.gildstep.model.FundDisclosureHoldingItem
import io.github.suirinx.gildstep.model.FundDisclosureRecord
import io.github.suirinx.gildstep.model.PortfolioGroupRecord
import io.github.suirinx.gildstep.model.PortfolioScope
import io.github.suirinx.gildstep.model.TrackingMode
import io.github.suirinx.gildstep.model.WatchlistItemRecord
import java.time.Instant
import java.time.LocalDate
import java.util.UUID
import java.util.concurrent.atomic.AtomicLong
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.Json

@Immutable
data class AssetClassHoldingGroup(
    val assetClass: String,
    val holdings: List<ComputedHolding>,
    val subtotalBaseMinor: Long?,
    val expanded: Boolean = true,
)

@Immutable
data class AssetDetailState(
    val holding: ComputedHolding,
    val accountName: String = "",
    val relatedEvents: List<ActivityPageItem> = emptyList(),
    val fundDisclosure: FundDisclosureRecord? = null,
    val etfTopHoldings: List<FundDisclosureHoldingItem> = emptyList(),
    val alertRules: List<AlertRuleRecord> = emptyList(),
    // Round 3 Task 2: Public live quote & multi-timeframe K-line inside AssetDetail
    val chartInterval: PublicChartInterval = PublicChartInterval.D1,
    val chartSnapshot: PublicMarketChartSnapshot? = null,
    val isLoadingChart: Boolean = false,
    val chartError: String? = null,
)

@Immutable
data class HoldingsUiState(
    val isLoading: Boolean = true,
    val isRefreshingQuotes: Boolean = false,
    val baseCurrency: String = "CNY",
    val timeMachineDate: String? = null, // null = live today; YYYY-MM-DD = historical replay
    val earliestEventDate: String? = null,
    val accounts: List<AccountRecord> = emptyList(),
    val portfolioGroups: List<PortfolioGroupRecord> = emptyList(),
    val selectedAccountFilterId: String? = null, // null = all active accounts
    val groups: List<AssetClassHoldingGroup> = emptyList(),
    val allHoldings: List<ComputedHolding> = emptyList(),
    val watchlist: List<WatchlistItemRecord> = emptyList(),
    val selectedDetail: AssetDetailState? = null,
    val quoteCoordinatorState: MarketQuoteCoordinatorState = MarketQuoteCoordinatorState(),
    val statusMessage: String? = null,
    val strategyTags: List<LedgerRepository.StrategyTagRecord> = emptyList(),
    val assetStrategyTags: Map<String, List<LedgerRepository.StrategyTagRecord>> = emptyMap(),
    val groupByStrategyTag: Boolean = false,
)

/**
 * Task-scoped ViewModel for Holdings:
 * - P0-12: Passes canonical `instruments` into `LedgerEngine` so quotes match holdings.
 * - A05: Full multi-account filter & CRUD (`createAccount`, `renameAccount`, `archiveAccount`).
 * - A15/A16: Pull-to-refresh + live `MarketQuoteCoordinator` freshness badge.
 * - B12: Split revision channels & proper `collectLatest` cancellation.
 */
class HoldingsViewModel(
    private val container: GildstepAppContainer,
) : ViewModel() {

    private val json = Json { ignoreUnknownKeys = true }
    private val collapsedClasses = mutableSetOf<String>()

    private val _uiState = MutableStateFlow(HoldingsUiState())
    val uiState: StateFlow<HoldingsUiState> = _uiState.asStateFlow()

    internal val orderNeedsCheck get() = container.brokerOrderGuard.needsCheck
    internal val pendingOrderCheck get() = container.brokerOrderGuard.pendingCheck

    fun acknowledgeOrderCheck() {
        if (container.lockManager.isLocked) return
        viewModelScope.launch {
            withContext(Dispatchers.IO) { container.brokerOrderGuard.acknowledge() }
        }
    }

    fun setGroupByStrategyTag(enabled: Boolean) {
        _uiState.update { it.copy(groupByStrategyTag = enabled) }
    }

    fun createStrategyTag(name: String, color: String = "#1D7A5F") {
        viewModelScope.launch {
            runCatching { container.ledgerRepo.createStrategyTag(name, color) }
                .onSuccess { triggerFlow.value += 1L }
                .onFailure { _uiState.update { it.copy(statusMessage = "TAG_CREATE_FAILED") } }
        }
    }

    fun deleteStrategyTag(tagId: String) {
        viewModelScope.launch {
            runCatching { container.ledgerRepo.deleteStrategyTag(tagId) }
                .onSuccess { triggerFlow.value += 1L }
        }
    }

    fun toggleAssetStrategyTag(assetId: String, tagId: String) {
        viewModelScope.launch {
            val currentTags = _uiState.value.assetStrategyTags[assetId].orEmpty()
            val hasTag = currentTags.any { it.id == tagId }
            runCatching {
                if (hasTag) {
                    container.ledgerRepo.removeStrategyTagFromAsset(assetId, tagId)
                } else {
                    container.ledgerRepo.assignStrategyTagToAsset(assetId, tagId)
                }
            }.onSuccess {
                triggerFlow.value += 1L
            }
        }
    }

    private val triggerFlow = MutableStateFlow(0L)
    private val detailChartLoadSeq = AtomicLong(0L)

    init {
        viewModelScope.launch {
            combine(
                container.ledgerRevision,
                container.marketRevision,
                container.preferencesRevision,
                triggerFlow,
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

    fun toggleGroupExpanded(assetClass: String) {
        if (!collapsedClasses.add(assetClass)) {
            collapsedClasses.remove(assetClass)
        }
        val updatedGroups = _uiState.value.groups.map { g ->
            if (g.assetClass == assetClass) g.copy(expanded = assetClass !in collapsedClasses) else g
        }
        _uiState.value = _uiState.value.copy(groups = updatedGroups)
    }

    fun setAccountFilter(accountId: String?) {
        if (_uiState.value.selectedAccountFilterId != accountId) {
            _uiState.value = _uiState.value.copy(selectedAccountFilterId = accountId)
            triggerFlow.value += 1L
        }
    }

    fun setTimeMachineDate(dateIso: String?) {
        _uiState.value = _uiState.value.copy(timeMachineDate = dateIso)
        triggerFlow.value += 1L
    }

    fun refreshLiveQuotes() {
        viewModelScope.launch {
            if (container.recoveryGuard.isWriteBlocked) return@launch
            _uiState.update { it.copy(isRefreshingQuotes = true) }
            runCatching { container.marketQuoteCoordinator.refreshNowAndAwait(force = true) }
            _uiState.update { it.copy(isRefreshingQuotes = false) }
            triggerFlow.value += 1L
        }
    }

    fun clearStatusMessage() {
        _uiState.update { it.copy(statusMessage = null) }
    }

    fun editHoldingPosition(
        assetId: String,
        targetSharesScaled: Long,
        avgCostScaled: Long,
        accountId: String? = null,
        customName: String? = null,
    ) {
        viewModelScope.launch {
            if (container.recoveryGuard.isWriteBlocked) return@launch
            runCatching {
                container.ledgerRepo.editHoldingPosition(
                    assetId = assetId,
                    targetSharesScaled = targetSharesScaled,
                    avgCostScaled = avgCostScaled,
                    accountId = accountId,
                    customName = customName,
                )
            }.onSuccess {
                _uiState.update { it.copy(statusMessage = "HOLDING_EDITED") }
                triggerFlow.value += 1L
            }.onFailure { err ->
                _uiState.update { it.copy(statusMessage = "ERROR:${err.message ?: "Edit failed"}") }
            }
        }
    }

    fun deleteHoldingPosition(
        assetId: String,
        purgeAll: Boolean,
        closePriceScaled: Long? = null,
        onCompleted: () -> Unit = {},
    ) {
        viewModelScope.launch {
            if (container.recoveryGuard.isWriteBlocked) return@launch
            runCatching {
                container.ledgerRepo.deleteHoldingPosition(
                    assetId = assetId,
                    purgeAll = purgeAll,
                    closePriceScaled = closePriceScaled,
                )
            }.onSuccess { backupName ->
                val tag = if (purgeAll) {
                    if (backupName != null) "HOLDING_PURGED:$backupName" else "HOLDING_PURGED"
                } else {
                    "HOLDING_CLOSED"
                }
                _uiState.update { it.copy(selectedDetail = null, statusMessage = tag) }
                triggerFlow.value += 1L
                onCompleted()
            }.onFailure { err ->
                _uiState.update { it.copy(statusMessage = "ERROR:${err.message ?: "Delete failed"}") }
            }
        }
    }

    suspend fun countLinkedRecordsForAccount(accountId: String): AccountLinkedCounts =
        container.accountRepo.countLinkedRecordsForAccount(accountId)

    fun deleteAccountCascade(accountId: String, hardDelete: Boolean) {
        viewModelScope.launch {
            if (container.recoveryGuard.isWriteBlocked) return@launch
            runCatching {
                container.accountRepo.deleteAccountCascade(accountId = accountId, hardDelete = hardDelete)
            }.onSuccess {
                _uiState.update { cur ->
                    cur.copy(
                        selectedAccountFilterId = if (cur.selectedAccountFilterId == accountId) null else cur.selectedAccountFilterId,
                        statusMessage = if (hardDelete) "ACCOUNT_DELETED" else "ACCOUNT_ARCHIVED",
                    )
                }
                triggerFlow.value += 1L
            }.onFailure { err ->
                _uiState.update { it.copy(statusMessage = "ERROR:${err.message ?: "Delete failed"}") }
            }
        }
    }

    fun deletePortfolioGroup(groupId: String) {
        viewModelScope.launch {
            if (container.recoveryGuard.isWriteBlocked) return@launch
            runCatching {
                container.accountRepo.deletePortfolioGroup(groupId)
            }.onSuccess {
                _uiState.update { it.copy(statusMessage = "GROUP_DELETED") }
                triggerFlow.value += 1L
            }.onFailure { err ->
                _uiState.update { it.copy(statusMessage = "ERROR:${err.message ?: "Delete group failed"}") }
            }
        }
    }

    fun createAccount(
        name: String,
        institution: String = "",
        accountType: AccountType = AccountType.BROKER,
        currency: String = _uiState.value.baseCurrency,
        trackingMode: TrackingMode = AccountRepository.defaultTrackingModeFor(accountType),
        includeInInvestment: Boolean = true,
        notes: String? = null,
    ) {
        viewModelScope.launch {
            if (name.isBlank() || container.recoveryGuard.isWriteBlocked) return@launch
            runCatching {
                container.accountRepo.createAccount(
                    name = name.trim(),
                    institution = institution.trim(),
                    accountType = accountType,
                    defaultCurrency = currency,
                    defaultTrackingMode = trackingMode,
                    includeInInvestment = includeInInvestment,
                    notes = notes,
                )
            }
        }
    }

    fun renameOrUpdateAccount(
        accountId: String,
        name: String,
        institution: String? = null,
        currency: String? = null,
        trackingMode: TrackingMode? = null,
        includeInInvestment: Boolean? = null,
        notes: String? = null,
    ) {
        viewModelScope.launch {
            if (container.recoveryGuard.isWriteBlocked) return@launch
            runCatching {
                container.accountRepo.updateAccount(
                    accountId = accountId,
                    name = name.trim().takeIf { it.isNotEmpty() },
                    institution = institution,
                    defaultCurrency = currency,
                    defaultTrackingMode = trackingMode,
                    includeInInvestment = includeInInvestment,
                    notes = notes,
                )
            }
        }
    }

    fun archiveAccount(accountId: String, archived: Boolean) {
        viewModelScope.launch {
            if (container.recoveryGuard.isWriteBlocked) return@launch
            runCatching {
                container.accountRepo.updateAccount(accountId = accountId, archived = archived)
                if (archived && _uiState.value.selectedAccountFilterId == accountId) {
                    _uiState.value = _uiState.value.copy(selectedAccountFilterId = null)
                }
            }
        }
    }

    fun openAssetDetail(holding: ComputedHolding) {
        val supportsChart = holding.market !in setOf("CASH_FI", "NON_STANDARD") && holding.symbol.isNotBlank()
        viewModelScope.launch {
            val detail = withContext(Dispatchers.Default) {
                val accountName = container.accountRepo.getAccountById(holding.accountId)?.name.orEmpty()
                val related = container.ledgerRepo.queryActivityPage(
                    limit = 50,
                    offset = 0,
                    searchQuery = holding.symbol,
                )
                val disclosure = container.ledgerRepo.getLatestFundDisclosure(holding.symbol)
                val parsedTop = disclosure?.let {
                    runCatching {
                        json.decodeFromString(ListSerializer(FundDisclosureHoldingItem.serializer()), it.holdingsJson)
                    }.getOrDefault(emptyList())
                } ?: emptyList()
                val alerts = container.ledgerRepo.listAlertRules(holding.instrumentId)
                AssetDetailState(
                    holding = holding,
                    accountName = accountName,
                    relatedEvents = related,
                    fundDisclosure = disclosure,
                    etfTopHoldings = parsedTop,
                    alertRules = alerts,
                    chartInterval = PublicChartInterval.D1,
                    isLoadingChart = supportsChart,
                )
            }
            _uiState.update { it.copy(selectedDetail = detail) }
            if (supportsChart) {
                loadAssetDetailChart(holding, PublicChartInterval.D1)
            }
        }
    }

    fun selectAssetDetailChartInterval(interval: PublicChartInterval) {
        val currentDetail = _uiState.value.selectedDetail ?: return
        _uiState.update { state ->
            val d = state.selectedDetail ?: return@update state
            state.copy(selectedDetail = d.copy(chartInterval = interval, isLoadingChart = true, chartError = null))
        }
        loadAssetDetailChart(currentDetail.holding, interval)
    }

    fun refreshAssetDetailChart() {
        val currentDetail = _uiState.value.selectedDetail ?: return
        loadAssetDetailChart(currentDetail.holding, currentDetail.chartInterval)
    }

    private fun loadAssetDetailChart(holding: ComputedHolding, interval: PublicChartInterval) {
        if (holding.market in setOf("CASH_FI", "NON_STANDARD") || holding.symbol.isBlank()) return
        val reqSeq = detailChartLoadSeq.incrementAndGet()
        val isZh = container.preferencesRepo.preferences.value.locale == AppLocale.ZH_CN

        _uiState.update { state ->
            val d = state.selectedDetail?.takeIf { it.holding.assetId == holding.assetId } ?: return@update state
            state.copy(selectedDetail = d.copy(isLoadingChart = true, chartError = null))
        }

        viewModelScope.launch {
            val snapshot = runCatching {
                container.publicMarketChartService.fetchChart(
                    symbol = holding.symbol,
                    market = holding.market,
                    interval = interval,
                    displayName = holding.name,
                    currencyOverride = holding.currency,
                )
            }.getOrNull()

            if (detailChartLoadSeq.get() != reqSeq) return@launch
            _uiState.update { state ->
                val d = state.selectedDetail?.takeIf { it.holding.assetId == holding.assetId } ?: return@update state
                state.copy(
                    selectedDetail = d.copy(
                        isLoadingChart = false,
                        chartSnapshot = snapshot,
                        chartError = if (snapshot == null) {
                            if (isZh) "暂无实时行情或 K 线数据，请检查网络后重试。" else "Unable to fetch live quote or K-line. Check network and retry."
                        } else {
                            null
                        },
                    ),
                )
            }
        }
    }

    fun closeAssetDetail() {
        detailChartLoadSeq.incrementAndGet()
        _uiState.update { it.copy(selectedDetail = null) }
    }

    fun addPriceAlert(holding: ComputedHolding, kind: String, thresholdPriceScaled: Long) {
        viewModelScope.launch {
            val now = Instant.now().toString()
            container.ledgerRepo.upsertAlertRule(
                AlertRuleRecord(
                    id = "alert-${UUID.randomUUID().toString().take(10)}",
                    name = "${holding.symbol} $kind",
                    kind = kind,
                    assetId = holding.assetId,
                    instrumentId = holding.instrumentId,
                    accountId = holding.accountId,
                    thresholdValue = thresholdPriceScaled,
                    createdAt = now,
                    updatedAt = now,
                ),
            )
            openAssetDetail(holding)
        }
    }

    fun refresh() {
        triggerFlow.value += 1L
    }

    private suspend fun computeAndEmit() {
        if (container.recoveryGuard.isWriteBlocked) return
        val cur = _uiState.value
        val replayDate = cur.timeMachineDate
        val targetDate = replayDate ?: LocalDate.now().toString()
        val filterAccId = cur.selectedAccountFilterId

        val next = withContext(Dispatchers.Default) {
            val prefs = container.preferencesRepo.preferences.value
            val accounts = container.accountRepo.listAccounts(includeArchived = false)
            val portfolioGroups = container.accountRepo.listGroups()
            val instruments = container.accountRepo.listInstruments()
            val assets = container.accountRepo.listAssets()
            val events = container.ledgerRepo.listAllEvents()
            val earliestEventDate = events
                .filter { it.materializedStatus == "active" && it.eventType != "REVERSAL" }
                .minOfOrNull { it.businessDate }
            val pos = container.ledgerRepo.listAllPositionEntries()
            val cash = container.ledgerRepo.listAllCashEntries()
            val quotes = container.ledgerRepo.listQuoteSnapshots()
            val fx = container.ledgerRepo.listFxSnapshots()
            val histQuotes = if (replayDate != null) container.ledgerRepo.listQuoteHistory() else null
            val watchlist = container.ledgerRepo.listWatchlist()

            val summary = LedgerEngine.computePortfolioSummary(
                scope = PortfolioScope.NET_WORTH,
                asOfDate = targetDate,
                baseCurrency = prefs.baseCurrency,
                accounts = accounts,
                assets = assets,
                events = events,
                positionEntries = pos,
                cashEntries = cash,
                quoteSnapshots = quotes,
                fxSnapshots = fx,
                historicalQuotesByInstrument = histQuotes,
                asOfTimestampUtc = if (replayDate != null) "${replayDate}T23:59:59Z" else null,
                instruments = instruments,
            )

            val filteredHoldings = if (filterAccId != null) {
                summary.holdings.filter { it.accountId == filterAccId }
            } else {
                summary.holdings
            }

            val groups = filteredHoldings
                .groupBy { it.assetClass }
                .map { (cls, list) ->
                    AssetClassHoldingGroup(
                        assetClass = cls,
                        holdings = list,
                        subtotalBaseMinor = computeGroupSubtotalBaseMinor(list),
                        expanded = cls !in collapsedClasses,
                    )
                }
                .sortedByDescending { it.subtotalBaseMinor ?: Long.MIN_VALUE }

            // Keep selectedDetail fresh if an asset detail screen is currently open
            val refreshedDetail = cur.selectedDetail?.let { existing ->
                val latestHolding = summary.holdings.firstOrNull { it.assetId == existing.holding.assetId }
                if (latestHolding != null) existing.copy(holding = latestHolding) else existing
            }
            val strategyTags = container.ledgerRepo.listStrategyTags()
            val assetStrategyTags = container.ledgerRepo.listAssetStrategyTagAssignments()

            HoldingsUiState(
                isLoading = false,
                isRefreshingQuotes = cur.isRefreshingQuotes,
                baseCurrency = prefs.baseCurrency,
                timeMachineDate = replayDate,
                earliestEventDate = earliestEventDate,
                accounts = accounts,
                portfolioGroups = portfolioGroups,
                selectedAccountFilterId = filterAccId?.takeIf { id -> accounts.any { it.id == id } },
                groups = groups,
                allHoldings = summary.holdings,
                watchlist = watchlist,
                selectedDetail = refreshedDetail,
                quoteCoordinatorState = container.marketQuoteCoordinator.state.value,
                statusMessage = cur.statusMessage,
                strategyTags = strategyTags,
                assetStrategyTags = assetStrategyTags,
                groupByStrategyTag = cur.groupByStrategyTag,
            )
        }
        _uiState.update { current ->
            val liveDetail = current.selectedDetail?.let { existing ->
                val latestHolding = next.allHoldings.firstOrNull { it.assetId == existing.holding.assetId }
                if (latestHolding != null) existing.copy(holding = latestHolding) else existing
            }
            next.copy(
                isRefreshingQuotes = current.isRefreshingQuotes,
                selectedDetail = liveDetail,
                quoteCoordinatorState = container.marketQuoteCoordinator.state.value,
            )
        }
    }

    companion object {
        /**
         * Gate #12 (Zero 1:1 FX Fallback):
         * Computes base-currency group subtotal strictly from valid `marketValueBaseMinor` figures.
         * Returns `null` when ANY holding in the group has `missingFx` OR when no holding has a
         * valid market valuation in `baseCurrency` (NEVER falls back to raw `costBasisBaseMinor`).
         */
        fun computeGroupSubtotalBaseMinor(holdings: List<ComputedHolding>): Long? {
            if (holdings.isEmpty()) return null
            if (holdings.any { it.missingFx }) return null
            val valued = holdings.mapNotNull { it.marketValueBaseMinor }
            return if (valued.isEmpty()) null else valued.sum()
        }
    }
}
