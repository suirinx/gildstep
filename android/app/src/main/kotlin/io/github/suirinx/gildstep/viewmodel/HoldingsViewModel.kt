package io.github.suirinx.gildstep.viewmodel

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import io.github.suirinx.gildstep.domain.ledger.ComputedHolding
import io.github.suirinx.gildstep.domain.ledger.LedgerEngine
import io.github.suirinx.gildstep.model.ActivityPageItem
import io.github.suirinx.gildstep.model.AlertRuleRecord
import io.github.suirinx.gildstep.model.FundDisclosureHoldingItem
import io.github.suirinx.gildstep.model.FundDisclosureRecord
import io.github.suirinx.gildstep.model.PortfolioScope
import io.github.suirinx.gildstep.model.WatchlistItemRecord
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
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.Json

data class AssetClassHoldingGroup(
    val assetClass: String,
    val holdings: List<ComputedHolding>,
    val subtotalBaseMinor: Long?,
    val expanded: Boolean = true,
)

data class AssetDetailState(
    val holding: ComputedHolding,
    val relatedEvents: List<ActivityPageItem> = emptyList(),
    val fundDisclosure: FundDisclosureRecord? = null,
    val etfTopHoldings: List<FundDisclosureHoldingItem> = emptyList(),
    val alertRules: List<AlertRuleRecord> = emptyList(),
)

data class HoldingsUiState(
    val isLoading: Boolean = true,
    val baseCurrency: String = "CNY",
    val timeMachineDate: String? = null, // null = live today; YYYY-MM-DD = historical replay!
    val groups: List<AssetClassHoldingGroup> = emptyList(),
    val allHoldings: List<ComputedHolding> = emptyList(),
    val watchlist: List<WatchlistItemRecord> = emptyList(),
    val selectedDetail: AssetDetailState? = null,
)

/**
 * Task-scoped ViewModel for Holdings (collapsible asset-class groups, Asset Detail,
 * ETF lookthrough `fund_disclosures`, Portfolio Time Machine replay, and price alerts).
 */
class HoldingsViewModel(
    private val container: GildstepAppContainer,
) : ViewModel() {

    private val json = Json { ignoreUnknownKeys = true }
    private val collapsedClasses = mutableSetOf<String>()

    private val _uiState = MutableStateFlow(HoldingsUiState())
    val uiState: StateFlow<HoldingsUiState> = _uiState.asStateFlow()

    init {
        viewModelScope.launch {
            container.ledgerRepo.revisionFlow.collectLatest {
                refresh()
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

    fun setTimeMachineDate(dateIso: String?) {
        _uiState.value = _uiState.value.copy(timeMachineDate = dateIso)
        refresh()
    }

    fun refreshLiveQuotes() {
        viewModelScope.launch {
            if (container.recoveryGuard.isWriteBlocked) return@launch
            runCatching { container.refreshAllMarketQuotes() }
            refresh()
        }
    }

    fun openAssetDetail(holding: ComputedHolding) {
        viewModelScope.launch {
            val detail = withContext(Dispatchers.Default) {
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
                    relatedEvents = related,
                    fundDisclosure = disclosure,
                    etfTopHoldings = parsedTop,
                    alertRules = alerts,
                )
            }
            _uiState.value = _uiState.value.copy(selectedDetail = detail)
        }
    }

    fun closeAssetDetail() {
        _uiState.value = _uiState.value.copy(selectedDetail = null)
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
        viewModelScope.launch {
            if (container.recoveryGuard.isWriteBlocked) return@launch
            val replayDate = _uiState.value.timeMachineDate
            val targetDate = replayDate ?: LocalDate.now().toString()

            val next = withContext(Dispatchers.Default) {
                val prefs = container.preferencesRepo.preferences.value
                val accounts = container.accountRepo.listAccounts()
                val assets = container.accountRepo.listAssets()
                val events = container.ledgerRepo.listAllEvents()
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
                )

                val groups = summary.holdings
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

                HoldingsUiState(
                    isLoading = false,
                    baseCurrency = prefs.baseCurrency,
                    timeMachineDate = replayDate,
                    groups = groups,
                    allHoldings = summary.holdings,
                    watchlist = watchlist,
                    selectedDetail = _uiState.value.selectedDetail,
                )
            }
            _uiState.value = next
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
