package io.github.suirinx.gildstep.viewmodel

import androidx.compose.runtime.Immutable
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import io.github.suirinx.gildstep.broker.AndroidSchwabClient
import io.github.suirinx.gildstep.broker.BrokerAccountSnapshot
import io.github.suirinx.gildstep.broker.BrokerApiException
import io.github.suirinx.gildstep.broker.BrokerConnectionStatus
import io.github.suirinx.gildstep.broker.BrokerExecutionFillItem
import io.github.suirinx.gildstep.broker.BrokerExtendedQuote
import io.github.suirinx.gildstep.broker.BrokerOptionChainSnapshot
import io.github.suirinx.gildstep.broker.BrokerOrderDraft
import io.github.suirinx.gildstep.broker.BrokerOrderPreviewResult
import io.github.suirinx.gildstep.broker.BrokerOrderReceipt
import io.github.suirinx.gildstep.broker.BrokerOrderSide
import io.github.suirinx.gildstep.broker.BrokerPriceHistoryInterval
import io.github.suirinx.gildstep.broker.BrokerPriceHistoryResponse
import io.github.suirinx.gildstep.broker.BrokerProviderId
import io.github.suirinx.gildstep.broker.BrokerReadOnlyLockedException
import io.github.suirinx.gildstep.broker.BrokerReadableFeedSnapshot
import io.github.suirinx.gildstep.broker.BrokerReadableScopesConfig
import io.github.suirinx.gildstep.broker.BrokerTransactionItem
import io.github.suirinx.gildstep.broker.BrokerWorkingOrderItem
import io.github.suirinx.gildstep.broker.IbkrAuthStatus
import io.github.suirinx.gildstep.broker.IbkrLiveConfig
import io.github.suirinx.gildstep.broker.PendingBrokerOrderCheck
import io.github.suirinx.gildstep.broker.PendingIbkrReply
import io.github.suirinx.gildstep.data.repositories.LedgerRepository
import io.github.suirinx.gildstep.data.repositories.RecordEconomicEventInput
import io.github.suirinx.gildstep.domain.money.InstrumentIdentityResolver
import io.github.suirinx.gildstep.domain.money.MoneyMath
import io.github.suirinx.gildstep.domain.money.MoneyParseResult
import io.github.suirinx.gildstep.domain.money.UsStockNamePolicy
import io.github.suirinx.gildstep.market.PublicChartInterval
import io.github.suirinx.gildstep.market.PublicMarketChartSnapshot
import io.github.suirinx.gildstep.model.AccountType
import io.github.suirinx.gildstep.model.UsMarketDataSource
import java.time.Instant
import java.time.LocalDate
import java.util.UUID
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.isActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

enum class BrokerConnectTab {
    SCHWAB,
    IBKR_FLEX,
    LIVE_TRADE,
    QUOTES_AND_OPTIONS,
}

enum class BrokerTxFetchState {
    NOT_LOADED,
    LOADED,
    FAILED,
}

@Immutable
data class BrokerSnapshotDeltaItem(
    val accountId: String,
    val symbol: String,
    val market: String,
    val currency: String,
    val brokerQtyScaled: Long,
    val localQtyScaled: Long,
    val deltaQtyScaled: Long,
    val provider: BrokerProviderId,
    val priceScaled: Long,
    val fetchedAtUtc: String,
)

data class BrokerConnectUiState(
    val activeTab: BrokerConnectTab = BrokerConnectTab.SCHWAB,
    val isBusy: Boolean = false,
    val isPreviewBusy: Boolean = false,
    val isMarketDataBusy: Boolean = false,
    val brokerReadOnlyLock: Boolean = true,
    val brokerLiveTradingBetaEnabled: Boolean = false,
    val connectionSessionVersion: Long = 1L,
    val usMarketDataSource: UsMarketDataSource = UsMarketDataSource.PUBLIC,
    val schwabStatus: BrokerConnectionStatus = BrokerConnectionStatus(BrokerProviderId.SCHWAB, connected = false),
    val ibkrStatus: BrokerConnectionStatus = BrokerConnectionStatus(BrokerProviderId.IBKR_FLEX, connected = false),
    val ibkrLiveStatus: BrokerConnectionStatus = BrokerConnectionStatus(BrokerProviderId.IBKR_LIVE, connected = false),
    val ibkrLiveConfig: IbkrLiveConfig = IbkrLiveConfig(),
    val ibkrLiveConfigLoaded: Boolean = false,
    val probedGatewayCertSha256: String? = null,
    val probedGatewayUrl: String? = null,
    val probedCertNeedsManualVerify: Boolean = false,
    val ibkrLiveAuthStatus: IbkrAuthStatus? = null,
    val readableScopes: BrokerReadableScopesConfig = BrokerReadableScopesConfig.defaults(),
    val schwabReadableFeed: BrokerReadableFeedSnapshot? = null,
    val ibkrReadableFeed: BrokerReadableFeedSnapshot? = null,
    val isLoadingReadableFeed: Boolean = false,
    val schwabAccounts: List<BrokerAccountSnapshot> = emptyList(),
    val schwabWorkingOrders: List<BrokerWorkingOrderItem> = emptyList(),
    val schwabTransactions: List<BrokerTransactionItem> = emptyList(),
    val schwabTxFetchState: BrokerTxFetchState = BrokerTxFetchState.NOT_LOADED,
    val ibkrAccount: BrokerAccountSnapshot? = null,
    val ibkrFlexAccounts: List<BrokerAccountSnapshot> = emptyList(),
    val ibkrTransactions: List<BrokerTransactionItem> = emptyList(),
    val ibkrLiveAccounts: List<BrokerAccountSnapshot> = emptyList(),
    val ibkrLiveWorkingOrders: List<BrokerWorkingOrderItem> = emptyList(),
    val ibkrRecentExecutions: List<BrokerExecutionFillItem> = emptyList(),
    val partialSyncWarning: String? = null,
    val skippedReversedCount: Int = 0,
    val skippedOverlapReconcileCount: Int = 0,
    val snapshotImportPreview: List<BrokerSnapshotDeltaItem> = emptyList(),
    val orderDraft: BrokerOrderDraft = BrokerOrderDraft(),
    val orderPreview: BrokerOrderPreviewResult? = null,
    val lastOrderReceipt: BrokerOrderReceipt? = null,
    val pendingIbkrReply: PendingIbkrReply? = null,
    val quoteQuerySymbol: String = "NVDA",
    val selectedInterval: BrokerPriceHistoryInterval = BrokerPriceHistoryInterval.D1,
    val marketDataRequestedSymbol: String = "",
    val marketDataFromDraft: Boolean = false,
    val extendedQuoteFromDraft: Boolean = false,
    val priceHistoryFromDraft: Boolean = false,
    val publicChartFromDraft: Boolean = false,
    val optionChainFromDraft: Boolean = false,
    val extendedQuote: BrokerExtendedQuote? = null,
    val priceHistory: BrokerPriceHistoryResponse? = null,
    val publicFallbackChartSnapshot: PublicMarketChartSnapshot? = null,
    val optionChain: BrokerOptionChainSnapshot? = null,
    val quoteSectionStatus: String? = null,
    val klineSectionStatus: String? = null,
    val optionChainSectionStatus: String? = null,
    val statusCode: String? = null,
    val importedCount: Int = 0,
    val legacyPendingBrokerChoiceRequired: Boolean = false,
) {
    /** Never pass a Schwab account hash into the IBKR account-selection endpoint. */
    internal fun ibkrOrderAccount(accounts: List<BrokerAccountSnapshot> = ibkrLiveAccounts): String? {
        val ids = accounts.filter { it.provider == BrokerProviderId.IBKR_LIVE }
            .map { it.accountId }.filter { it.isNotBlank() }.distinct()
        return orderDraft.accountId.takeIf {
            orderDraft.provider == BrokerProviderId.IBKR_LIVE && it in ids
        } ?: ibkrLiveConfig.accountId.takeIf {
            it.isNotBlank() && (it in ids || !readableScopes.ibkrGateway.accountsAndBalances)
        } ?: ids.singleOrNull()
    }

    /** Compatibility projection for UI checks reading reply metadata. */
    val pendingIbkrReplyReceipt: BrokerOrderReceipt?
        get() = pendingIbkrReply?.let { r ->
            BrokerOrderReceipt(
                provider = BrokerProviderId.IBKR_LIVE,
                accountId = r.accountId,
                orderId = r.replyId,
                status = "CONFIRMATION_REQUIRED",
                symbol = r.frozenDraft.symbol,
                side = r.frozenDraft.side,
                orderType = r.frozenDraft.orderType,
                quantityDecimal = r.frozenDraft.quantityDecimal,
                submittedAtUtc = "",
                replyId = r.replyId,
                replyMessage = r.replyMessages.joinToString("\n").takeIf { it.isNotBlank() },
            )
        }
}

/**
 * Task-scoped ViewModel for Native Android Broker Connections & Live Trading:
 * - Monotonic `connectionSessionVersion` invalidating previews & pending replies on config/auth/lock change (P0 #5)
 * - Immutable `PendingIbkrReply` preserving `frozenDraft` + `resolvedConid` across chained replies (P1 #3)
 * - Dedicated cancellable `previewJob` & `marketDataJob` with `finally`-safe busy clearing (P1 #8, #21)
 * - Broker-verified executions and statement imports with atomic SQLite deduplication
 */
class BrokerConnectViewModel(
    private val container: GildstepAppContainer,
) : ViewModel() {

    private val _uiState = MutableStateFlow(BrokerConnectUiState())
    val uiState: StateFlow<BrokerConnectUiState> = _uiState.asStateFlow()

    internal val orderNeedsCheck get() = container.brokerOrderGuard.needsCheck
    internal val pendingOrderCheck get() = container.brokerOrderGuard.pendingCheck

    private fun buildOrderCheckMeta(
        provider: BrokerProviderId,
        accountId: String,
        side: String,
        symbol: String,
        orderId: String? = null,
    ): PendingBrokerOrderCheck {
        val snap = _uiState.value
        val displayAcct = when (provider) {
            BrokerProviderId.SCHWAB -> snap.schwabAccounts.firstOrNull {
                it.accountHash == accountId || it.accountId == accountId
            }?.accountId ?: accountId
            BrokerProviderId.IBKR_LIVE -> snap.ibkrLiveAccounts.firstOrNull {
                it.accountId == accountId
            }?.accountId ?: accountId
            BrokerProviderId.IBKR_FLEX -> accountId
        }
        val brokerName = when (provider) {
            BrokerProviderId.SCHWAB -> "Schwab"
            BrokerProviderId.IBKR_LIVE -> "IBKR"
            BrokerProviderId.IBKR_FLEX -> "IBKR"
        }
        return PendingBrokerOrderCheck(
            broker = brokerName,
            maskedAccountSuffix = PendingBrokerOrderCheck.maskAccountSuffix(displayAcct),
            timestampIso = Instant.now().toString(),
            side = side.trim().uppercase(),
            symbol = symbol.trim().uppercase(),
            orderId = orderId?.trim()?.takeIf { it.isNotEmpty() },
        )
    }

    fun acknowledgeOrderCheck() {
        if (container.lockManager.isLocked || _uiState.value.isBusy) return
        viewModelScope.launch {
            withContext(Dispatchers.IO) { container.brokerOrderGuard.acknowledge() }
            if (!orderNeedsCheck.value) {
                _uiState.update { it.copy(statusCode = null, orderPreview = null, pendingIbkrReply = null) }
            }
        }
    }

    private val connectionSessionVersion = AtomicLong(1L)
    private val busyOwnerToken = AtomicLong(0L)
    private val previewRequestVersion = AtomicLong(0L)
    private val marketDataRequestVersion = AtomicLong(0L)
    private val probeRequestVersion = AtomicLong(0L)
    private var previewJob: Job? = null
    private var submitJob: Job? = null
    private var cancelOrderJob: Job? = null
    private var replaceOrderJob: Job? = null
    private var ibkrRefreshJob: Job? = null
    private var flexRefreshJob: Job? = null
    private val flexRequestVersion = AtomicLong(0L)
    private val flexCredentialLock = Any()
    private var schwabRefreshJob: Job? = null
    private var readableFeedJob: Job? = null
    private var marketDataJob: Job? = null
    private var probeJob: Job? = null
    @Volatile
    private var connectionStatusesLoaded: Boolean = false
    @Volatile
    private var readableScopesLoaded: Boolean = false
    private val pendingOrdersFocusBroker = AtomicReference<String?>(null)
    @Volatile
    private var privacyMaskedActive: Boolean = false
    @Volatile
    private var inFlightMarketDataFromDraft: Boolean = false

    init {
        refreshConnectionStatuses()
        viewModelScope.launch {
            val persistedScopes = runCatching { container.preferencesRepo.loadBrokerReadableScopes() }
                .getOrDefault(BrokerReadableScopesConfig.defaults())
            readableScopesLoaded = true
            _uiState.update { it.copy(readableScopes = persistedScopes) }
            consumePendingOrdersFocusIfReady()
        }
        viewModelScope.launch {
            _uiState.map { it.isBusy }.distinctUntilChanged().collect { busy ->
                if (!busy) {
                    consumePendingOrdersFocusIfReady()
                }
            }
        }
        viewModelScope.launch {
            container.preferencesRepo.preferences.collectLatest { prefs ->
                _uiState.update { cur ->
                    val effectiveReadOnly = if (!prefs.brokerLiveTradingBetaEnabled) true else prefs.brokerReadOnlyLock
                    val lockChanged = cur.brokerReadOnlyLock != effectiveReadOnly
                    val betaChanged = cur.brokerLiveTradingBetaEnabled != prefs.brokerLiveTradingBetaEnabled
                    val safeTab = if (!prefs.brokerLiveTradingBetaEnabled && cur.activeTab == BrokerConnectTab.LIVE_TRADE) {
                        BrokerConnectTab.SCHWAB
                    } else {
                        cur.activeTab
                    }
                    if (lockChanged || betaChanged) {
                        val nextVer = connectionSessionVersion.incrementAndGet()
                        previewRequestVersion.incrementAndGet()
                        previewJob?.cancel()
                        cancelOrderJob?.cancel()
                        replaceOrderJob?.cancel()
                        cur.copy(
                            activeTab = safeTab,
                            brokerReadOnlyLock = effectiveReadOnly,
                            brokerLiveTradingBetaEnabled = prefs.brokerLiveTradingBetaEnabled,
                            usMarketDataSource = prefs.usMarketDataSource,
                            connectionSessionVersion = nextVer,
                            isPreviewBusy = false,
                            orderPreview = null,
                            pendingIbkrReply = null,
                        )
                    } else {
                        cur.copy(
                            activeTab = safeTab,
                            brokerReadOnlyLock = effectiveReadOnly,
                            brokerLiveTradingBetaEnabled = prefs.brokerLiveTradingBetaEnabled,
                            usMarketDataSource = prefs.usMarketDataSource,
                        )
                    }
                }
            }
        }
    }

    private fun advanceSessionAndRevokeTransient(
        clearProbedCert: Boolean = false,
        clearIbkrSessionData: Boolean = false,
        clearSchwabSessionData: Boolean = false,
    ): Long {
        val nextSession = connectionSessionVersion.incrementAndGet()
        previewRequestVersion.incrementAndGet()
        probeRequestVersion.incrementAndGet()
        previewJob?.cancel()
        previewJob = null
        submitJob?.cancel()
        submitJob = null
        cancelOrderJob?.cancel()
        cancelOrderJob = null
        replaceOrderJob?.cancel()
        replaceOrderJob = null
        if (clearIbkrSessionData) {
            ibkrRefreshJob?.cancel()
            ibkrRefreshJob = null
        }
        if (clearSchwabSessionData) {
            schwabRefreshJob?.cancel()
            schwabRefreshJob = null
        }
        if (clearIbkrSessionData || clearSchwabSessionData) {
            readableFeedJob?.cancel()
            readableFeedJob = null
            busyOwnerToken.incrementAndGet()
        }
        probeJob?.cancel()
        probeJob = null
        _uiState.update { cur ->
            val clearDraftAcct = (clearIbkrSessionData && cur.orderDraft.provider == BrokerProviderId.IBKR_LIVE) ||
                (clearSchwabSessionData && cur.orderDraft.provider == BrokerProviderId.SCHWAB)
            val clearReceipt = (clearIbkrSessionData && cur.lastOrderReceipt?.provider == BrokerProviderId.IBKR_LIVE) ||
                (clearSchwabSessionData && cur.lastOrderReceipt?.provider == BrokerProviderId.SCHWAB)
            cur.copy(
                connectionSessionVersion = nextSession,
                isBusy = if (clearIbkrSessionData || clearSchwabSessionData) false else cur.isBusy,
                isPreviewBusy = false,
                isLoadingReadableFeed = if (clearIbkrSessionData || clearSchwabSessionData) false else cur.isLoadingReadableFeed,
                orderPreview = null,
                pendingIbkrReply = null,
                lastOrderReceipt = if (clearReceipt) null else cur.lastOrderReceipt,
                snapshotImportPreview = emptyList(),
                probedGatewayCertSha256 = if (clearProbedCert) null else cur.probedGatewayCertSha256,
                probedGatewayUrl = if (clearProbedCert) null else cur.probedGatewayUrl,
                probedCertNeedsManualVerify = if (clearProbedCert) false else cur.probedCertNeedsManualVerify,
                ibkrLiveAccounts = if (clearIbkrSessionData) emptyList() else cur.ibkrLiveAccounts,
                ibkrLiveWorkingOrders = if (clearIbkrSessionData) emptyList() else cur.ibkrLiveWorkingOrders,
                ibkrRecentExecutions = if (clearIbkrSessionData) emptyList() else cur.ibkrRecentExecutions,
                ibkrReadableFeed = if (clearIbkrSessionData) null else cur.ibkrReadableFeed,
                schwabAccounts = if (clearSchwabSessionData) emptyList() else cur.schwabAccounts,
                schwabWorkingOrders = if (clearSchwabSessionData) emptyList() else cur.schwabWorkingOrders,
                schwabTransactions = if (clearSchwabSessionData) emptyList() else cur.schwabTransactions,
                schwabReadableFeed = if (clearSchwabSessionData) null else cur.schwabReadableFeed,
                schwabTxFetchState = if (clearSchwabSessionData) BrokerTxFetchState.NOT_LOADED else cur.schwabTxFetchState,
                orderDraft = if (clearDraftAcct) cur.orderDraft.copy(accountId = "") else cur.orderDraft,
            )
        }
        return nextSession
    }

    /**
     * Revokes live order previews, pending IBKR risk-reply challenges, cancels ALL in-flight
     * sensitive jobs (`previewJob`, `submitJob`, `cancelOrderJob`, `probeJob`, `marketDataJob`),
     * and clears cached live session snapshots on lock or exit (P0 #2, P1 #2).
     */
    fun clearSensitiveTransientState() {
        invalidateFlexRefresh()
        advanceSessionAndRevokeTransient(
            clearProbedCert = true,
            clearIbkrSessionData = true,
            clearSchwabSessionData = true,
        )
        marketDataJob?.cancel()
        marketDataJob = null
        inFlightMarketDataFromDraft = false
        pendingOrdersFocusBroker.set(null)
        _uiState.update {
            it.copy(
                isBusy = false,
                isPreviewBusy = false,
                isMarketDataBusy = false,
                isLoadingReadableFeed = false,
                quoteQuerySymbol = "",
                marketDataRequestedSymbol = "",
                marketDataFromDraft = false,
                extendedQuoteFromDraft = false,
                priceHistoryFromDraft = false,
                publicChartFromDraft = false,
                optionChainFromDraft = false,
                extendedQuote = null,
                priceHistory = null,
                publicFallbackChartSnapshot = null,
                optionChain = null,
                legacyPendingBrokerChoiceRequired = false,
                orderDraft = it.orderDraft.copy(symbol = ""),
            )
        }
    }

    /**
     * Synchronizes Privacy Mask visibility state into the ViewModel and immediately cancels/discards
     * any in-flight sensitive order preview or draft-linked market data request when Privacy Mask
     * is enabled.
     */
    fun onPrivacyMaskChanged(privacyMasked: Boolean) {
        privacyMaskedActive = privacyMasked
        if (!privacyMasked) return
        previewRequestVersion.incrementAndGet()
        previewJob?.cancel()
        previewJob = null
        val cancelDraftMarketData = inFlightMarketDataFromDraft
        if (cancelDraftMarketData) {
            marketDataRequestVersion.incrementAndGet()
            marketDataJob?.cancel()
            marketDataJob = null
            inFlightMarketDataFromDraft = false
        }
        _uiState.update { cur ->
            cur.copy(
                isPreviewBusy = false,
                orderPreview = null,
                isMarketDataBusy = if (cancelDraftMarketData) false else cur.isMarketDataBusy,
            )
        }
    }

    fun revokeSensitiveStateOnLock() = clearSensitiveTransientState()

    fun updateBrokerReadableScopes(transform: (BrokerReadableScopesConfig) -> BrokerReadableScopesConfig) {
        viewModelScope.launch {
            if (container.recoveryGuard.isWriteBlocked) return@launch
            val updated = transform(_uiState.value.readableScopes)
            val saved = runCatching { container.preferencesRepo.saveBrokerReadableScopes(updated) }
                .getOrDefault(updated)
            _uiState.update { it.copy(readableScopes = saved, statusCode = "READABLE_SCOPES_UPDATED") }
        }
    }

    fun applyBrokerReadableScopePreset(preset: String) {
        val target = when (preset.trim().lowercase()) {
            "all" -> BrokerReadableScopesConfig.allReadable()
            "reconcile_only" -> BrokerReadableScopesConfig.reconcileOnly()
            else -> BrokerReadableScopesConfig.defaults()
        }
        updateBrokerReadableScopes { target }
    }

    /**
     * Fetches real official readable broker feeds (Schwab Movers / Market Hours / Fundamentals,
     * IBKR 7D Executions / FYI Notifications) strictly honoring user-controlled [BrokerReadableScopesConfig]
     * toggles — disabled scopes execute ZERO HTTP calls and report `disabled_by_user`! (Part B)
     */
    fun loadBrokerReadableFeed(
        provider: BrokerProviderId,
        symbol: String = _uiState.value.quoteQuerySymbol,
        moverIndex: String = "\$SPX",
    ) {
        if (blockIfDemoMode()) return
        val startedSession = connectionSessionVersion.get()
        readableFeedJob?.cancel()
        val job = viewModelScope.launch {
            if (container.lockManager.isLocked) return@launch
            _uiState.update { it.copy(isLoadingReadableFeed = true) }
            try {
                val scopes = _uiState.value.readableScopes
                val nowUtc = Instant.now().toString()
                if (provider == BrokerProviderId.SCHWAB) {
                    val s = scopes.schwab
                    val snap = withContext(Dispatchers.IO) {
                        val (moversSt, movers) = if (!s.movers) {
                            "disabled_by_user" to emptyList()
                        } else {
                            runCatching { "ok" to container.schwabClient.fetchMovers(moverIndex, s) }
                                .getOrElse { mapBrokerErrorCode(it) to emptyList() }
                        }
                        val (hoursSt, hours) = if (!s.marketHours) {
                            "disabled_by_user" to emptyList()
                        } else {
                            runCatching { "ok" to container.schwabClient.fetchMarketHours("equity,option", s) }
                                .getOrElse { mapBrokerErrorCode(it) to emptyList() }
                        }
                        val (fundSt, fund) = if (!s.instrumentsAndFundamentals) {
                            "disabled_by_user" to null
                        } else {
                            runCatching { "ok" to container.schwabClient.fetchInstrumentFundamentals(symbol, s) }
                                .getOrElse { mapBrokerErrorCode(it) to null }
                        }
                        BrokerReadableFeedSnapshot(
                            provider = BrokerProviderId.SCHWAB,
                            moversStatus = moversSt,
                            movers = movers,
                            marketHoursStatus = hoursSt,
                            marketHours = hours,
                            fundamentalsStatus = fundSt,
                            fundamentals = fund,
                            unsupportedCapabilities = listOf("news"),
                            fetchedAtUtc = nowUtc,
                        )
                    }
                    // P1 #4: Discard stale readable-feed response if session was revoked or app locked!
                    if (startedSession != connectionSessionVersion.get() || container.lockManager.isLocked) return@launch
                    _uiState.update { it.copy(schwabReadableFeed = snap) }
                } else if (provider == BrokerProviderId.IBKR_LIVE) {
                    val g = scopes.ibkrGateway
                    val snap = withContext(Dispatchers.IO) {
                        val (execSt, execs) = if (!g.executionsAndTrades) {
                            "disabled_by_user" to emptyList()
                        } else {
                            runCatching { "ok" to container.androidIbkrLiveClient.fetchRecentExecutions(7, g) }
                                .getOrElse { mapBrokerErrorCode(it) to emptyList() }
                        }
                        val (fyiSt, fyiPair) = if (!g.fyiNotifications) {
                            "disabled_by_user" to (0 to emptyList())
                        } else {
                            runCatching { "ok" to container.androidIbkrLiveClient.fetchFyiNotifications(g) }
                                .getOrElse { mapBrokerErrorCode(it) to (0 to emptyList()) }
                        }
                        BrokerReadableFeedSnapshot(
                            provider = BrokerProviderId.IBKR_LIVE,
                            executionsStatus = execSt,
                            executions = execs,
                            fyiStatus = fyiSt,
                            fyiUnreadCount = fyiPair.first,
                            fyiNotifications = fyiPair.second,
                            fetchedAtUtc = nowUtc,
                        )
                    }
                    // P1 #4: Discard stale readable-feed response if session was revoked or app locked!
                    if (startedSession != connectionSessionVersion.get() || container.lockManager.isLocked) return@launch
                    _uiState.update { cur ->
                        cur.copy(
                            ibkrReadableFeed = snap,
                            ibkrRecentExecutions = if (snap.executions.isNotEmpty()) snap.executions else cur.ibkrRecentExecutions,
                        )
                    }
                }
            } catch (ce: CancellationException) {
                throw ce
            } finally {
                if (startedSession == connectionSessionVersion.get()) {
                    _uiState.update { it.copy(isLoadingReadableFeed = false) }
                }
            }
        }
        readableFeedJob = job
        container.lockManager.registerSensitiveJob("broker_readable_feed_${provider.name}", job)
    }

    /** Cancels any in-flight gateway certificate probe when user edits Gateway URL (P2 #3). */
    fun onIbkrGatewayUrlEdited() {
        probeRequestVersion.incrementAndGet()
        probeJob?.cancel()
        probeJob = null
        _uiState.update {
            it.copy(
                probedGatewayCertSha256 = null,
                probedGatewayUrl = null,
                probedCertNeedsManualVerify = false,
            )
        }
    }

    fun selectTab(tab: BrokerConnectTab) {
        if (tab == BrokerConnectTab.LIVE_TRADE && !_uiState.value.brokerLiveTradingBetaEnabled) {
            return
        }
        _uiState.update { it.copy(activeTab = tab, snapshotImportPreview = emptyList()) }
    }

    /**
     * Switches to the matching broker orders tab (`SCHWAB` or `IBKR_FLEX`) ONLY for explicit
     * broker identifiers (`SCHWAB` / `IBKR`) and triggers a read-only refresh once async
     * connection & readable-scope initialization completes (works even when Beta is OFF).
     * For legacy boolean-only pending checks with blank/unknown broker, never blindly defaults
     * to Schwab — surfaces an explicit broker selector notice instead.
     */
    fun focusBrokerOrders(broker: String) {
        val norm = broker.trim().uppercase()
        val targetBroker = when {
            norm == "SCHWAB" || norm.contains("SCHWAB") -> "SCHWAB"
            norm == "IBKR" || norm.contains("IBKR") -> "IBKR"
            else -> null
        }
        if (targetBroker == null) {
            pendingOrdersFocusBroker.set(null)
            _uiState.update { it.copy(legacyPendingBrokerChoiceRequired = true) }
            return
        }
        val targetTab = if (targetBroker == "IBKR") BrokerConnectTab.IBKR_FLEX else BrokerConnectTab.SCHWAB
        _uiState.update {
            it.copy(
                activeTab = targetTab,
                snapshotImportPreview = emptyList(),
                legacyPendingBrokerChoiceRequired = false,
            )
        }
        pendingOrdersFocusBroker.set(targetBroker)
        consumePendingOrdersFocusIfReady()
    }

    /**
     * P2 #8: Never discards `pendingOrdersFocusBroker` when `isBusy == true`; retains the queued
     * broker selection cleanly and triggers the read-only refresh as soon as busy clears and
     * initial statuses + readable scopes are ready.
     */
    private fun consumePendingOrdersFocusIfReady() {
        if (!connectionStatusesLoaded || !readableScopesLoaded) return
        if (container.lockManager.isLocked) {
            pendingOrdersFocusBroker.set(null)
            return
        }
        val snap = _uiState.value
        if (snap.isBusy) return
        val broker = pendingOrdersFocusBroker.getAndSet(null) ?: return
        if (broker == "SCHWAB" && snap.schwabStatus.connected) {
            val scopes = snap.readableScopes.schwab
            if (!scopes.accountsAndBalances || !scopes.orders) {
                _uiState.update {
                    it.copy(
                        partialSyncWarning = "BROKER_ORDERS_SCOPE_DISABLED",
                        statusCode = "BROKER_ORDERS_SCOPE_DISABLED",
                    )
                }
                return
            }
            if (!tryStartSchwabRefresh() && !container.lockManager.isLocked) {
                pendingOrdersFocusBroker.compareAndSet(null, broker)
                if (!_uiState.value.isBusy) consumePendingOrdersFocusIfReady()
            }
        } else if (broker == "IBKR" && snap.ibkrLiveStatus.connected) {
            val scopes = snap.readableScopes.ibkrGateway
            if (!scopes.orders || (!scopes.accountsAndBalances && snap.ibkrOrderAccount().isNullOrBlank())) {
                _uiState.update {
                    it.copy(
                        partialSyncWarning = "BROKER_ORDERS_SCOPE_DISABLED",
                        statusCode = "BROKER_ORDERS_SCOPE_DISABLED",
                    )
                }
                return
            }
            if (!tryStartIbkrLiveRefresh() && !container.lockManager.isLocked) {
                pendingOrdersFocusBroker.compareAndSet(null, broker)
                if (!_uiState.value.isBusy) consumePendingOrdersFocusIfReady()
            }
        }
    }

    private fun onBusyCleared() {
        if (!_uiState.value.isBusy && pendingOrdersFocusBroker.get() != null) {
            consumePendingOrdersFocusIfReady()
        }
    }

    fun refreshConnectionStatuses() {
        viewModelScope.launch {
            val triple = withContext(Dispatchers.IO) {
                val schwab = container.schwabClient.getConnectionStatus()
                val ibkrFlex = container.ibkrFlexClient.getConnectionStatus()
                val ibkrLive = container.androidIbkrLiveClient.getConnectionStatus()
                val ibkrCfg = container.androidIbkrLiveClient.loadConfig()
                listOf(schwab, ibkrFlex, ibkrLive) to ibkrCfg
            }
            val (statuses, ibkrCfg) = triple
            connectionStatusesLoaded = true
            _uiState.update {
                it.copy(
                    schwabStatus = statuses[0],
                    ibkrStatus = statuses[1],
                    ibkrLiveStatus = statuses[2],
                    ibkrLiveConfig = ibkrCfg,
                    ibkrLiveConfigLoaded = true,
                )
            }
            consumePendingOrdersFocusIfReady()
        }
    }

    fun toggleReadOnlyLock(locked: Boolean) {
        if (!locked && !_uiState.value.brokerLiveTradingBetaEnabled) {
            _uiState.update { it.copy(statusCode = "LIVE_TRADING_BETA_DISABLED") }
            return
        }
        advanceSessionAndRevokeTransient()
        viewModelScope.launch {
            if (container.recoveryGuard.isWriteBlocked) return@launch
            val effectiveLocked = if (!container.preferencesRepo.preferences.value.brokerLiveTradingBetaEnabled) true else locked
            container.preferencesRepo.update { it.copy(brokerReadOnlyLock = effectiveLocked) }
            container.notifyPreferencesChanged()
            _uiState.update {
                it.copy(
                    brokerReadOnlyLock = effectiveLocked,
                    orderPreview = null,
                    pendingIbkrReply = null,
                    statusCode = if (effectiveLocked) "READ_ONLY_LOCK_ON" else "READ_ONLY_LOCK_OFF",
                )
            }
        }
    }

    fun probeIbkrGatewayCertSha256(gatewayUrl: String) {
        if (blockIfDemoMode()) return
        val reqVersion = probeRequestVersion.incrementAndGet()
        val normalizedTarget = gatewayUrl.trim().trimEnd('/')
        probeJob?.cancel()
        probeJob = viewModelScope.launch {
            _uiState.update {
                it.copy(
                    isBusy = true,
                    probedGatewayCertSha256 = null,
                    probedGatewayUrl = null,
                    probedCertNeedsManualVerify = false,
                    statusCode = null,
                )
            }
            try {
                val sha256 = withContext(Dispatchers.IO) {
                    container.androidIbkrLiveClient.probeGatewayCertificateSha256(gatewayUrl)
                }
                // P2 #3: Drop stale probe result if user changed URL or started newer probe!
                if (probeRequestVersion.get() != reqVersion) return@launch
                _uiState.update {
                    it.copy(
                        probedGatewayCertSha256 = sha256,
                        probedGatewayUrl = normalizedTarget,
                        probedCertNeedsManualVerify = true,
                        statusCode = "IBKR_GATEWAY_CERT_PROBED",
                    )
                }
            } catch (ce: CancellationException) {
                throw ce
            } catch (err: Throwable) {
                if (probeRequestVersion.get() == reqVersion) {
                    _uiState.update { it.copy(statusCode = mapBrokerErrorCode(err)) }
                }
            } finally {
                if (probeRequestVersion.get() == reqVersion) {
                    _uiState.update { it.copy(isBusy = false) }
                    onBusyCleared()
                }
            }
        }
    }

    private fun blockIfDemoMode(): Boolean {
        if (container.isDemoMode.value) {
            _uiState.update { it.copy(orderPreview = null, statusCode = "DEMO_MODE_BROKER_BLOCKED") }
            return true
        }
        return false
    }

    fun saveIbkrLiveConfig(config: IbkrLiveConfig, privateKeyPem: String? = null) {
        if (blockIfDemoMode()) return
        // P0 #2/#5: Immediately advance session & clear stale IBKR accounts/orders/draft account/previews!
        advanceSessionAndRevokeTransient(clearProbedCert = true, clearIbkrSessionData = true)
        viewModelScope.launch {
            if (_uiState.value.isBusy) return@launch
            _uiState.update { it.copy(isBusy = true, statusCode = null) }
            try {
                val (status, savedCfg) = withContext(Dispatchers.IO) {
                    container.androidIbkrLiveClient.saveConfig(config, privateKeyPem)
                    container.androidIbkrLiveClient.getConnectionStatus() to container.androidIbkrLiveClient.loadConfig()
                }
                _uiState.update {
                    it.copy(
                        ibkrLiveStatus = status,
                        ibkrLiveConfig = savedCfg,
                        ibkrLiveAccounts = emptyList(),
                        ibkrLiveWorkingOrders = emptyList(),
                        orderPreview = null,
                        pendingIbkrReply = null,
                        statusCode = "IBKR_LIVE_CONFIG_SAVED",
                    )
                }
            } catch (ce: CancellationException) {
                throw ce
            } catch (err: Throwable) {
                _uiState.update { it.copy(statusCode = mapBrokerErrorCode(err)) }
            } finally {
                _uiState.update { it.copy(isBusy = false) }
            }
        }
    }

    fun testIbkrLiveConnection() {
        if (blockIfDemoMode()) return
        viewModelScope.launch {
            if (_uiState.value.isBusy) return@launch
            _uiState.update { it.copy(isBusy = true, statusCode = null) }
            try {
                val auth = withContext(Dispatchers.IO) {
                    val a = container.androidIbkrLiveClient.checkAuthStatus()
                    if (a.authenticated) {
                        container.androidIbkrLiveClient.tickle()
                    }
                    a
                }
                _uiState.update {
                    it.copy(
                        ibkrLiveStatus = container.androidIbkrLiveClient.getConnectionStatus(),
                        ibkrLiveAuthStatus = auth,
                        statusCode = if (auth.authenticated) "IBKR_LIVE_AUTH_OK" else "IBKR_AUTH_REQUIRED",
                    )
                }
            } catch (ce: CancellationException) {
                throw ce
            } catch (err: Throwable) {
                _uiState.update { it.copy(statusCode = mapBrokerErrorCode(err)) }
            } finally {
                _uiState.update { it.copy(isBusy = false) }
            }
        }
    }

    /**
     * Internal suspend IBKR refresh helper (P1 #6 & #17): can be invoked directly inside
     * post-submit / post-reply / post-cancel coroutines WITHOUT getting skipped by `isBusy == true`!
     * Also fetches recent 7D executions (`GET /iserver/account/trades?days=7`) when enabled to enrich
     * `lastOrderReceipt` with verified execution fills for end-to-end 1-tap booking!
     */
    private suspend fun performIbkrLiveRefreshInternal(preserveStatusCode: Boolean) {
        val startedSession = connectionSessionVersion.get()
        if (container.lockManager.isLocked) return
        val scopes = _uiState.value.readableScopes.ibkrGateway
        val quad = withContext(Dispatchers.IO) {
            val accounts = if (scopes.accountsAndBalances) {
                container.androidIbkrLiveClient.fetchAccountsAndPositions(scopes)
            } else {
                emptyList()
            }
            var ordersWarning: String? = null
            val orders = if (!scopes.orders) {
                emptyList()
            } else {
                try {
                    val targetAcct = _uiState.value.ibkrOrderAccount(accounts)
                    container.androidIbkrLiveClient.fetchLiveOrders(targetAccountId = targetAcct, scopes = scopes)
                } catch (ce: CancellationException) {
                    throw ce
                } catch (err: Throwable) {
                    ordersWarning = "IBKR_ORDERS_PARTIAL_SYNC_FAILED:${mapBrokerErrorCode(err)}"
                    emptyList()
                }
            }
            val execs = if (scopes.executionsAndTrades) {
                try {
                    container.androidIbkrLiveClient.fetchRecentExecutions(7, scopes)
                } catch (ce: CancellationException) {
                    throw ce
                } catch (_: Exception) {
                    ordersWarning = listOfNotNull(ordersWarning, "IBKR_EXECUTIONS_PARTIAL").joinToString("; ")
                    emptyList()
                }
            } else {
                emptyList()
            }
            Triple(accounts, orders, ordersWarning) to execs
        }
        // P1 #4: NEVER publish stale IBKR refresh results after disconnect / config save / app lock!
        if (startedSession != connectionSessionVersion.get() || container.lockManager.isLocked) return
        val (triple, execs) = quad
        val (accounts, orders, warning) = triple
        val truncatedWarning = if (accounts.any { it.positionsTruncated }) "IBKR_POSITIONS_TRUNCATED" else null
        val combinedWarning = listOfNotNull(warning, truncatedWarning).joinToString("; ").takeIf { it.isNotBlank() }
        _uiState.update { cur ->
            val enrichedReceipt = enrichReceiptWithIbkrExecutions(cur.lastOrderReceipt, execs)
            val validIds = accounts.map { it.accountId }.toSet()
            val cleanedDraft = if (cur.orderDraft.provider == BrokerProviderId.IBKR_LIVE &&
                cur.orderDraft.accountId.isNotBlank() &&
                validIds.isNotEmpty() &&
                cur.orderDraft.accountId !in validIds
            ) {
                cur.orderDraft.copy(accountId = "")
            } else {
                cur.orderDraft
            }
            cur.copy(
                ibkrLiveStatus = container.androidIbkrLiveClient.getConnectionStatus(),
                ibkrLiveAccounts = accounts,
                ibkrLiveWorkingOrders = orders,
                ibkrRecentExecutions = execs,
                lastOrderReceipt = enrichedReceipt,
                orderDraft = cleanedDraft,
                partialSyncWarning = combinedWarning,
                statusCode = if (preserveStatusCode) cur.statusCode else {
                    when {
                        combinedWarning != null -> "IBKR_LIVE_PARTIAL_SYNC"
                        !scopes.orders && (!scopes.accountsAndBalances || orderNeedsCheck.value) -> "BROKER_ORDERS_SCOPE_DISABLED"
                        !scopes.orders -> "IBKR_LIVE_ACCOUNTS_SYNCED_ORDERS_DISABLED"
                        else -> "IBKR_LIVE_SYNCED"
                    }
                },
            )
        }
    }

    /**
     * Strictly correlates IBKR executions against a submitted receipt (P1 #2):
     * - Requires non-blank matching `orderId`, non-blank matching `accountId`, matching `symbol`,
     *   matching `side`, and matching `conid` when `receipt.resolvedConid` is known.
     * - Aggregates ALL distinct `executionId` rows for that order, computing total filled quantity
     *   and volume-weighted average fill price (`HALF_EVEN`).
     * - Requires exact quantity. Conflicting corrections or excess fills need reconciliation.
     */
    internal fun enrichReceiptWithIbkrExecutions(
        receipt: BrokerOrderReceipt?,
        execs: List<BrokerExecutionFillItem>,
    ): BrokerOrderReceipt? {
        if (receipt == null || receipt.provider != BrokerProviderId.IBKR_LIVE || receipt.requiresReconciliation) {
            return receipt
        }
        val expectedOrderId = receipt.orderId.trim()
        val expectedAccountId = receipt.accountId.trim()
        if (expectedOrderId.isEmpty() || expectedAccountId.isEmpty()) return receipt
        val expectedConid = receipt.resolvedConid?.takeIf { it > 0L }

        fun disputed() = receipt.copy(
            status = "RECONCILE_REQUIRED",
            executionId = null,
            filledQuantityDecimal = null,
            avgFillPriceDecimal = null,
            fillDateIso = null,
            feeMinor = 0L,
            verifiedExecutions = emptyList(),
            requiresReconciliation = true,
        )

        val sameOrder = execs.filter {
            it.orderId == expectedOrderId && it.accountId.equals(expectedAccountId, ignoreCase = true)
        }
        if (sameOrder.isEmpty()) return receipt
        val candidates = sameOrder.filter {
            it.symbol.equals(receipt.symbol, ignoreCase = true) &&
                it.side.equals(receipt.side.name, ignoreCase = true) &&
                (expectedConid == null || it.conid == expectedConid)
        }
        if (candidates.isEmpty()) return receipt
        if (candidates.size != sameOrder.size) return disputed()
        val byId = linkedMapOf<String, BrokerExecutionFillItem>()
        // Rolling execution windows may contain only the latest fill. Preserve earlier fills
        // and never silently choose between contradictory versions of the same execution.
        for (ex in receipt.verifiedExecutions + candidates) {
            val id = ex.executionId.trim()
            if (!ex.authoritative || id.isBlank() || ex.feeMinor < 0L ||
                runCatching { LocalDate.parse(ex.fillDateIso) }.isFailure
            ) return disputed()
            val previous = byId.put(id, ex)
            if (previous != null && previous != ex) return disputed()
        }
        val matched = byId.values.toList()

        var totalQty = java.math.BigDecimal.ZERO
        var weightedNotional = java.math.BigDecimal.ZERO
        var totalFeeMinor = 0L
        var latestDateIso = matched.first().fillDateIso
        var latestEpochMs = matched.first().filledAtEpochMs
        for (ex in matched) {
            val q = io.github.suirinx.gildstep.broker.BrokerParsingUtils.parseStrictOrderDecimal(ex.filledQuantityDecimal) ?: return disputed()
            val p = io.github.suirinx.gildstep.broker.BrokerParsingUtils.parseStrictOrderDecimal(ex.avgFillPriceDecimal) ?: return disputed()
            totalQty = totalQty.add(q)
            weightedNotional = weightedNotional.add(q.multiply(p))
            if (ex.feeMinor > Long.MAX_VALUE - totalFeeMinor) return disputed()
            totalFeeMinor += ex.feeMinor
            if (ex.filledAtEpochMs >= latestEpochMs) {
                latestEpochMs = ex.filledAtEpochMs
                latestDateIso = ex.fillDateIso
            }
        }
        if (totalQty.signum() <= 0) return receipt

        val avgPx = weightedNotional.divide(totalQty, 4, java.math.RoundingMode.HALF_EVEN)
        val orderedQty = io.github.suirinx.gildstep.broker.BrokerParsingUtils.parseStrictOrderDecimal(receipt.quantityDecimal)
        // P1 #8: EXACT scaled BigDecimal comparison (ZERO tolerance — 0.9999 vs 1.0 stays PARTIALLY_FILLED!)
        if (orderedQty == null || totalQty > orderedQty) return disputed()
        val isFullyFilled = totalQty.compareTo(orderedQty) == 0
        // P0 #3: Preserve EVERY constituent execution with its real authoritative executionId (NEVER synthesize an orderId!)
        val singleExecId = matched.singleOrNull()?.executionId

        return receipt.copy(
            status = if (isFullyFilled) "FILLED" else "PARTIALLY_FILLED",
            executionId = singleExecId,
            filledQuantityDecimal = totalQty.stripTrailingZeros().toPlainString(),
            avgFillPriceDecimal = avgPx.stripTrailingZeros().toPlainString(),
            feeMinor = totalFeeMinor,
            fillDateIso = latestDateIso,
            verifiedExecutions = matched,
        )
    }

    fun refreshIbkrLiveAccountsAndOrders() {
        if (blockIfDemoMode()) return
        tryStartIbkrLiveRefresh()
    }

    private fun tryStartIbkrLiveRefresh(): Boolean {
        // P2 #1 + #8: Atomically acquire busy lock BEFORE advancing busyOwnerToken!
        if (container.lockManager.isLocked) return false
        while (true) {
            val cur = _uiState.value
            if (cur.isBusy) return false
            if (_uiState.compareAndSet(cur, cur.copy(isBusy = true, statusCode = null, partialSyncWarning = null))) break
        }
        val startedSession = connectionSessionVersion.get()
        val myBusyToken = busyOwnerToken.incrementAndGet()
        val job = viewModelScope.launch {
            try {
                performIbkrLiveRefreshInternal(preserveStatusCode = false)
            } catch (ce: CancellationException) {
                throw ce
            } catch (err: Throwable) {
                if (startedSession == connectionSessionVersion.get() && !container.lockManager.isLocked) {
                    _uiState.update { it.copy(statusCode = mapBrokerErrorCode(err)) }
                }
            } finally {
                if (busyOwnerToken.get() == myBusyToken) {
                    _uiState.update { it.copy(isBusy = false) }
                    onBusyCleared()
                }
            }
        }
        ibkrRefreshJob = job
        container.lockManager.registerSensitiveJob("broker_ibkr_refresh", job)
        return true
    }

    fun disconnectIbkrLive() {
        if (blockIfDemoMode()) return
        advanceSessionAndRevokeTransient(clearProbedCert = true, clearIbkrSessionData = true)
        viewModelScope.launch {
            withContext(Dispatchers.IO) { container.androidIbkrLiveClient.disconnect() }
            _uiState.update {
                it.copy(
                    ibkrLiveStatus = BrokerConnectionStatus(BrokerProviderId.IBKR_LIVE, connected = false),
                    ibkrLiveConfig = IbkrLiveConfig(),
                    ibkrLiveAuthStatus = null,
                    ibkrLiveAccounts = emptyList(),
                    ibkrLiveWorkingOrders = emptyList(),
                    orderPreview = null,
                    pendingIbkrReply = null,
                    partialSyncWarning = null,
                    statusCode = "IBKR_LIVE_DISCONNECTED",
                )
            }
        }
    }

    fun updateOrderDraft(transform: (BrokerOrderDraft) -> BrokerOrderDraft) {
        // P1 #8: Cancel any in-flight preview and release preview busy immediately on draft edit!
        previewRequestVersion.incrementAndGet()
        previewJob?.cancel()
        previewJob = null
        _uiState.update { cur ->
            val nextDraft = transform(cur.orderDraft)
            cur.copy(
                orderDraft = nextDraft,
                orderPreview = null,
                isPreviewBusy = false,
                statusCode = null,
            )
        }
    }

    fun prefillOrderDraft(
        symbol: String,
        side: BrokerOrderSide = BrokerOrderSide.BUY,
        provider: BrokerProviderId? = null,
    ) {
        previewRequestVersion.incrementAndGet()
        previewJob?.cancel()
        previewJob = null
        val cleanSym = UsStockNamePolicy.normalizeUsSymbol(symbol)
        _uiState.update { cur ->
            val targetProvider = provider ?: when {
                cur.schwabStatus.connected -> BrokerProviderId.SCHWAB
                cur.ibkrLiveStatus.connected -> BrokerProviderId.IBKR_LIVE
                else -> cur.orderDraft.provider.takeIf { it != BrokerProviderId.IBKR_FLEX } ?: BrokerProviderId.SCHWAB
            }
            val defaultAcct = when (targetProvider) {
                BrokerProviderId.SCHWAB -> cur.schwabAccounts.singleOrNull { it.accountHash.isNotBlank() }?.accountHash.orEmpty()
                BrokerProviderId.IBKR_LIVE -> cur.ibkrOrderAccount().orEmpty()
                BrokerProviderId.IBKR_FLEX -> ""
            }
            cur.copy(
                activeTab = if (cur.brokerLiveTradingBetaEnabled) BrokerConnectTab.LIVE_TRADE else BrokerConnectTab.QUOTES_AND_OPTIONS,
                orderDraft = cur.orderDraft.copy(
                    provider = targetProvider,
                    accountId = defaultAcct.ifBlank { cur.orderDraft.accountId.takeIf { cur.orderDraft.provider == targetProvider }.orEmpty() },
                    symbol = cleanSym,
                    side = side,
                ),
                orderPreview = null,
                isPreviewBusy = false,
                statusCode = null,
            )
        }
    }

    /**
     * Cancellable, version-owned order preview (P1 #8):
     * - Cancels any superseded preview job cleanly.
     * - Releases `isPreviewBusy` in `finally` whenever the owning request finishes or is superseded.
     * - Binds `sessionVersion` and `endpointFingerprint` into the returned `BrokerOrderPreviewResult`.
     */
    fun previewLiveOrder(privacyMasked: Boolean = false) {
        if (blockIfDemoMode()) return
        val snap = _uiState.value
        if (!snap.brokerLiveTradingBetaEnabled) {
            _uiState.update { it.copy(orderPreview = null, statusCode = "LIVE_TRADING_BETA_DISABLED") }
            return
        }
        if (privacyMasked || privacyMaskedActive) {
            previewRequestVersion.incrementAndGet()
            previewJob?.cancel()
            previewJob = null
            _uiState.update {
                it.copy(
                    isPreviewBusy = false,
                    orderPreview = null,
                    statusCode = "PRIVACY_MASK_BLOCKS_PREVIEW",
                )
            }
            return
        }
        if (snap.isBusy || snap.pendingIbkrReply != null) return
        val draft = snap.orderDraft
        val cleanSym = draft.symbol.trim().uppercase()
        if (cleanSym.isEmpty() || draft.quantityDecimal.trim().isEmpty()) {
            _uiState.update { it.copy(statusCode = "INVALID_ORDER") }
            return
        }
        // P1 #4: Drive preview strictly from verified current live accounts when loaded (clear & reject stale accountId!)
        val liveAccountIds: Set<String> = when (draft.provider) {
            BrokerProviderId.SCHWAB -> snap.schwabAccounts.mapNotNull { it.accountHash.takeIf { h -> h.isNotBlank() } }.toSet()
            BrokerProviderId.IBKR_LIVE -> snap.ibkrLiveAccounts.mapNotNull { it.accountId.takeIf { id -> id.isNotBlank() } }.toSet()
            BrokerProviderId.IBKR_FLEX -> emptySet()
        }
        val rawDraftAcct = draft.accountId.trim()
        if (liveAccountIds.isNotEmpty() && rawDraftAcct.isNotEmpty() && rawDraftAcct !in liveAccountIds) {
            _uiState.update {
                it.copy(
                    orderDraft = it.orderDraft.copy(accountId = ""),
                    orderPreview = null,
                    statusCode = "MISSING_BROKER_ACCOUNT",
                )
            }
            return
        }
        val effectiveAcct = rawDraftAcct.ifBlank {
            when (draft.provider) {
                BrokerProviderId.SCHWAB -> snap.schwabAccounts.firstOrNull { it.accountHash.isNotBlank() }?.accountHash.orEmpty()
                BrokerProviderId.IBKR_LIVE -> snap.ibkrLiveAccounts.firstOrNull()?.accountId
                    ?: snap.ibkrLiveConfig.accountId
                BrokerProviderId.IBKR_FLEX -> ""
            }
        }
        if (effectiveAcct.isEmpty() || (rawDraftAcct.isBlank() && liveAccountIds.size > 1)) {
            _uiState.update { it.copy(statusCode = "MISSING_BROKER_ACCOUNT") }
            return
        }
        val resolvedDraft = draft.copy(accountId = effectiveAcct, symbol = cleanSym)
        val reqVersion = previewRequestVersion.incrementAndGet()
        val reqSessionVer = connectionSessionVersion.get()
        previewJob?.cancel()
        previewJob = viewModelScope.launch {
            _uiState.update {
                it.copy(
                    isPreviewBusy = true,
                    orderDraft = resolvedDraft,
                    orderPreview = null,
                    statusCode = null,
                )
            }
            try {
                if (privacyMaskedActive || container.lockManager.isLocked) {
                    return@launch
                }
                val preview = withContext(Dispatchers.IO) {
                    when (resolvedDraft.provider) {
                        BrokerProviderId.SCHWAB -> container.schwabClient.previewOrder(effectiveAcct, resolvedDraft)
                            .copy(sessionVersion = reqSessionVer, endpointFingerprint = "SCHWAB|$effectiveAcct")
                        BrokerProviderId.IBKR_LIVE -> container.androidIbkrLiveClient.previewOrderWhatIf(
                            accountId = effectiveAcct,
                            draft = resolvedDraft,
                            sessionVersion = reqSessionVer,
                        )
                        BrokerProviderId.IBKR_FLEX -> throw BrokerApiException("READ_ONLY_PROVIDER", "Flex Web Service is read-only")
                    }
                }
                if (previewRequestVersion.get() != reqVersion ||
                    connectionSessionVersion.get() != reqSessionVer ||
                    privacyMaskedActive ||
                    container.lockManager.isLocked
                ) {
                    return@launch
                }
                val stamped = preview.copy(previewVersion = reqVersion, sessionVersion = reqSessionVer)
                _uiState.update { cur ->
                    cur.copy(
                        orderDraft = stamped.frozenDraft ?: cur.orderDraft,
                        orderPreview = stamped,
                        statusCode = if (stamped.canSubmit && !stamped.hasBlockingError) "ORDER_PREVIEW_READY" else "ORDER_PREVIEW_BLOCKED",
                    )
                }
            } catch (ce: CancellationException) {
                throw ce
            } catch (err: Throwable) {
                if (previewRequestVersion.get() == reqVersion && connectionSessionVersion.get() == reqSessionVer) {
                    _uiState.update { it.copy(statusCode = mapBrokerErrorCode(err)) }
                }
            } finally {
                if (previewRequestVersion.get() == reqVersion) {
                    _uiState.update { it.copy(isPreviewBusy = false) }
                }
            }
        }
    }

    internal fun isCurrentAccount(state: BrokerConnectUiState, draft: BrokerOrderDraft): Boolean =
        draft.accountId.isNotBlank() && when (draft.provider) {
            BrokerProviderId.SCHWAB -> state.schwabAccounts.count { it.accountHash == draft.accountId } == 1
            BrokerProviderId.IBKR_LIVE -> state.ibkrLiveAccounts.count { it.accountId == draft.accountId } == 1
            BrokerProviderId.IBKR_FLEX -> false
        }

    fun submitLiveOrder(privacyMasked: Boolean = false) {
        if (blockIfDemoMode()) return
        val snap = _uiState.value
        if (!snap.brokerLiveTradingBetaEnabled) {
            _uiState.update { it.copy(orderPreview = null, statusCode = "LIVE_TRADING_BETA_DISABLED") }
            return
        }
        if (privacyMasked || privacyMaskedActive || container.privacyMasked.value) {
            _uiState.update { it.copy(statusCode = "PRIVACY_MASK_BLOCKS_SUBMIT") }
            return
        }
        if (snap.brokerReadOnlyLock) {
            _uiState.update { it.copy(statusCode = "ORDER_LIMIT_ZERO_LOCKED") }
            return
        }
        val preview = snap.orderPreview
        if (preview == null || preview.hasBlockingError || !preview.canSubmit) {
            _uiState.update { it.copy(statusCode = "ORDER_PREVIEW_REQUIRED") }
            return
        }
        if (preview.expiresAtEpochMs > 0L && System.currentTimeMillis() > preview.expiresAtEpochMs) {
            _uiState.update { it.copy(orderPreview = null, statusCode = "ORDER_PREVIEW_EXPIRED") }
            return
        }
        val currentSess = connectionSessionVersion.get()
        if (preview.sessionVersion != currentSess) {
            _uiState.update { it.copy(orderPreview = null, statusCode = "SESSION_ENDPOINT_CHANGED") }
            return
        }
        val frozen = preview.frozenDraft
        if (frozen == null || frozen != snap.orderDraft) {
            _uiState.update { it.copy(orderPreview = null, statusCode = "ORDER_PREVIEW_STALE") }
            return
        }
        if (!isCurrentAccount(snap, frozen) || preview.previewVersion != previewRequestVersion.get()) {
            _uiState.update { it.copy(orderPreview = null, statusCode = "MISSING_BROKER_ACCOUNT") }
            return
        }
        if (frozen.provider == BrokerProviderId.IBKR_LIVE) {
            val currentFp = container.androidIbkrLiveClient.currentEndpointFingerprint()
            if (preview.endpointFingerprint.isNotBlank() && preview.endpointFingerprint != currentFp) {
                _uiState.update { it.copy(orderPreview = null, statusCode = "SESSION_ENDPOINT_CHANGED") }
                return
            }
        }

        // Atomically revoke preview before dispatch; check appLock + readOnlyLock + sessionVersion + coroutine active!
        if (container.lockManager.isLocked) {
            _uiState.update { it.copy(orderPreview = null, statusCode = "APP_LOCKED") }
            return
        }
        if (snap.isBusy || snap.pendingIbkrReply != null || orderNeedsCheck.value) return
        if (!_uiState.compareAndSet(snap, snap.copy(isBusy = true, orderPreview = null, statusCode = null))) return
        previewRequestVersion.incrementAndGet()
        val submitSessionVer = currentSess
        submitJob = viewModelScope.launch {
            try {
                if (privacyMaskedActive || container.privacyMasked.value || container.lockManager.isLocked || !_uiState.value.brokerLiveTradingBetaEnabled || _uiState.value.brokerReadOnlyLock || connectionSessionVersion.get() != submitSessionVer || !currentCoroutineContext().isActive) {
                    _uiState.update {
                        it.copy(
                            statusCode = when {
                                !_uiState.value.brokerLiveTradingBetaEnabled -> "LIVE_TRADING_BETA_DISABLED"
                                privacyMaskedActive || container.privacyMasked.value -> "PRIVACY_MASK_BLOCKS_SUBMIT"
                                container.lockManager.isLocked -> "APP_LOCKED"
                                else -> "SESSION_ENDPOINT_CHANGED"
                            },
                        )
                    }
                    return@launch
                }
                val receipt = container.brokerOrderGuard.dispatch<BrokerOrderReceipt>(
                    confirmed = { !it.requiresReconciliation && connectionSessionVersion.get() == submitSessionVer },
                    meta = buildOrderCheckMeta(
                        provider = frozen.provider,
                        accountId = frozen.accountId,
                        side = frozen.side.name,
                        symbol = frozen.symbol,
                    ),
                ) {
                    currentCoroutineContext().ensureActive()
                    when (frozen.provider) {
                        BrokerProviderId.SCHWAB -> container.schwabClient.placeOrder(frozen.accountId, frozen)
                        BrokerProviderId.IBKR_LIVE -> container.androidIbkrLiveClient.placeOrder(
                            accountId = frozen.accountId,
                            draft = frozen,
                            frozenConid = preview.resolvedConid,
                            expectedEndpointFingerprint = preview.endpointFingerprint.takeIf { it.isNotBlank() },
                        )
                        BrokerProviderId.IBKR_FLEX -> throw BrokerApiException("READ_ONLY_PROVIDER", "Flex Web Service is read-only")
                    }
                }
                // P0 #3/P1 #3: Re-verify sessionVersion, endpoint, and lock AFTER response returns!
                val sessionChangedInFlight = connectionSessionVersion.get() != submitSessionVer ||
                    container.lockManager.isLocked ||
                    _uiState.value.brokerReadOnlyLock ||
                    (frozen.provider == BrokerProviderId.IBKR_LIVE &&
                        preview.endpointFingerprint.isNotBlank() &&
                        container.androidIbkrLiveClient.currentEndpointFingerprint() != preview.endpointFingerprint)
                if (sessionChangedInFlight) {
                    _uiState.update { it.copy(pendingIbkrReply = null, statusCode = "UNVERIFIED_RECONCILE_REQUIRED") }
                    return@launch
                }
                val nextReply = receipt.replyId?.let { rid ->
                    PendingIbkrReply(
                        replyId = rid,
                        replyMessages = receipt.replyMessage?.lines()?.filter { it.isNotBlank() }.orEmpty(),
                        frozenDraft = frozen,
                        resolvedConid = preview.resolvedConid,
                        resolvedExchange = preview.resolvedExchange,
                        resolvedCurrency = preview.resolvedCurrency,
                        accountId = frozen.accountId,
                        sessionVersion = submitSessionVer,
                        endpointFingerprint = preview.endpointFingerprint,
                        expiresAtEpochMs = System.currentTimeMillis() + IBKR_REPLY_TTL_MS,
                    )
                }
                _uiState.update {
                    it.copy(
                        lastOrderReceipt = if (nextReply == null) receipt.copy(resolvedConid = preview.resolvedConid) else it.lastOrderReceipt,
                        pendingIbkrReply = nextReply,
                        orderPreview = null,
                        statusCode = when {
                            nextReply != null -> "IBKR_REPLY_REQUIRED"
                            receipt.status == "UNVERIFIED_RECONCILE_REQUIRED" -> "UNVERIFIED_RECONCILE_REQUIRED"
                            else -> "ORDER_SUBMITTED"
                        },
                    )
                }
                // P1 #6: Run internal refresh directly inside current coroutine (NEVER skipped by isBusy == true!)
                if (nextReply == null) {
                    runCatching {
                        if (frozen.provider == BrokerProviderId.SCHWAB) performSchwabRefreshInternal(preserveStatusCode = true)
                        else if (frozen.provider == BrokerProviderId.IBKR_LIVE) performIbkrLiveRefreshInternal(preserveStatusCode = true)
                    }
                }
            } catch (ce: CancellationException) {
                throw ce
            } catch (err: Throwable) {
                _uiState.update { it.copy(statusCode = mapBrokerErrorCode(err)) }
            } finally {
                _uiState.update { it.copy(isBusy = false) }
            }
        }
    }

    /**
     * Atomically consumes the current immutable [PendingIbkrReply] (P1 #3):
     * - Verifies `!privacyMasked`, `!brokerReadOnlyLock`, `!expired`, matching `replyId`,
     *   matching `connectionSessionVersion`, and matching gateway `endpointFingerprint`.
     * - Passes ONLY `reply.frozenDraft` (NEVER mutable `snap.orderDraft`!).
     * - Supports chained multi-step replies preserving the EXACT SAME `frozenDraft` & `resolvedConid`.
     */
    fun confirmIbkrOrderReply(replyId: String, privacyMasked: Boolean = false) {
        if (blockIfDemoMode()) return
        val snap = _uiState.value
        if (!snap.brokerLiveTradingBetaEnabled) {
            _uiState.update { it.copy(pendingIbkrReply = null, statusCode = "LIVE_TRADING_BETA_DISABLED") }
            return
        }
        if (privacyMasked || privacyMaskedActive || container.privacyMasked.value) {
            _uiState.update { it.copy(statusCode = "PRIVACY_MASK_BLOCKS_SUBMIT") }
            return
        }
        if (snap.brokerReadOnlyLock) {
            _uiState.update { it.copy(pendingIbkrReply = null, statusCode = "ORDER_LIMIT_ZERO_LOCKED") }
            return
        }
        val pending = snap.pendingIbkrReply
        if (pending == null || pending.replyId != replyId) {
            _uiState.update { it.copy(statusCode = "IBKR_REPLY_EXPIRED_OR_INVALID") }
            return
        }
        if (System.currentTimeMillis() > pending.expiresAtEpochMs) {
            _uiState.update { it.copy(pendingIbkrReply = null, statusCode = "IBKR_REPLY_EXPIRED_OR_INVALID") }
            return
        }
        val currentSess = connectionSessionVersion.get()
        if (pending.sessionVersion != currentSess) {
            _uiState.update { it.copy(pendingIbkrReply = null, statusCode = "SESSION_ENDPOINT_CHANGED") }
            return
        }
        val currentFp = container.androidIbkrLiveClient.currentEndpointFingerprint()
        if (pending.endpointFingerprint.isNotBlank() && pending.endpointFingerprint != currentFp) {
            _uiState.update { it.copy(pendingIbkrReply = null, statusCode = "SESSION_ENDPOINT_CHANGED") }
            return
        }

        if (container.lockManager.isLocked || !isCurrentAccount(snap, pending.frozenDraft)) {
            _uiState.update { it.copy(pendingIbkrReply = null, statusCode = "SESSION_ENDPOINT_CHANGED") }
            return
        }
        if (snap.isBusy || orderNeedsCheck.value) return
        if (!_uiState.compareAndSet(snap, snap.copy(isBusy = true, pendingIbkrReply = null, statusCode = null))) return
        submitJob = viewModelScope.launch {
            try {
                if (privacyMaskedActive || container.privacyMasked.value || container.lockManager.isLocked || !_uiState.value.brokerLiveTradingBetaEnabled || _uiState.value.brokerReadOnlyLock || connectionSessionVersion.get() != pending.sessionVersion || !currentCoroutineContext().isActive) {
                    _uiState.update {
                        it.copy(
                            pendingIbkrReply = null,
                            statusCode = when {
                                !_uiState.value.brokerLiveTradingBetaEnabled -> "LIVE_TRADING_BETA_DISABLED"
                                privacyMaskedActive || container.privacyMasked.value -> "PRIVACY_MASK_BLOCKS_SUBMIT"
                                container.lockManager.isLocked -> "APP_LOCKED"
                                else -> "SESSION_ENDPOINT_CHANGED"
                            },
                        )
                    }
                    return@launch
                }
                val receipt = container.brokerOrderGuard.dispatch<BrokerOrderReceipt>(
                    confirmed = { !it.requiresReconciliation && connectionSessionVersion.get() == pending.sessionVersion },
                    meta = buildOrderCheckMeta(
                        provider = BrokerProviderId.IBKR_LIVE,
                        accountId = pending.accountId,
                        side = pending.frozenDraft.side.name,
                        symbol = pending.frozenDraft.symbol,
                    ),
                ) {
                    container.androidIbkrLiveClient.confirmOrderReply(
                        replyId = pending.replyId,
                        accountId = pending.accountId,
                        frozenDraft = pending.frozenDraft,
                        expectedEndpointFingerprint = pending.endpointFingerprint.takeIf { it.isNotBlank() },
                    )
                }
                val sessionChangedInFlight = connectionSessionVersion.get() != pending.sessionVersion ||
                    container.lockManager.isLocked ||
                    _uiState.value.brokerReadOnlyLock ||
                    (pending.endpointFingerprint.isNotBlank() &&
                        container.androidIbkrLiveClient.currentEndpointFingerprint() != pending.endpointFingerprint)
                if (sessionChangedInFlight) {
                    _uiState.update { it.copy(pendingIbkrReply = null, statusCode = "UNVERIFIED_RECONCILE_REQUIRED") }
                    return@launch
                }
                val chainedReply = receipt.replyId?.let { nextRid ->
                    pending.copy(
                        replyId = nextRid,
                        replyMessages = receipt.replyMessage?.lines()?.filter { it.isNotBlank() }.orEmpty(),
                        expiresAtEpochMs = System.currentTimeMillis() + IBKR_REPLY_TTL_MS,
                    )
                }
                _uiState.update {
                    it.copy(
                        lastOrderReceipt = if (chainedReply == null) receipt.copy(resolvedConid = pending.resolvedConid) else it.lastOrderReceipt,
                        pendingIbkrReply = chainedReply,
                        statusCode = if (chainedReply != null) "IBKR_REPLY_REQUIRED" else "ORDER_SUBMITTED",
                    )
                }
                if (chainedReply == null) {
                    runCatching { performIbkrLiveRefreshInternal(preserveStatusCode = true) }
                }
            } catch (ce: CancellationException) {
                throw ce
            } catch (err: Throwable) {
                _uiState.update { it.copy(statusCode = mapBrokerErrorCode(err)) }
            } finally {
                _uiState.update { it.copy(isBusy = false) }
            }
        }
    }

    fun dismissPendingIbkrReply() {
        _uiState.update { it.copy(pendingIbkrReply = null) }
    }

    fun cancelLiveOrder(
        provider: BrokerProviderId,
        accountId: String,
        orderId: String,
        privacyMasked: Boolean = false,
        expectedSymbol: String? = null,
        expectedConid: Long? = null,
        expectedSide: String? = null,
        expectedSessionVersion: Long = connectionSessionVersion.get(),
        expectedEndpointFingerprint: String? = if (provider == BrokerProviderId.IBKR_LIVE) {
            container.androidIbkrLiveClient.currentEndpointFingerprint()
        } else {
            null
        },
    ) {
        if (blockIfDemoMode()) return
        if (!_uiState.value.brokerLiveTradingBetaEnabled) {
            _uiState.update { it.copy(statusCode = "LIVE_TRADING_BETA_DISABLED") }
            return
        }
        if (privacyMasked || privacyMaskedActive || container.privacyMasked.value) {
            _uiState.update { it.copy(statusCode = "PRIVACY_MASK_BLOCKS_SUBMIT") }
            return
        }
        if (container.lockManager.isLocked) {
            _uiState.update { it.copy(statusCode = "APP_LOCKED") }
            return
        }
        if (_uiState.value.brokerReadOnlyLock) {
            _uiState.update { it.copy(statusCode = "ORDER_LIMIT_ZERO_LOCKED") }
            return
        }
        if (connectionSessionVersion.get() != expectedSessionVersion) {
            _uiState.update { it.copy(statusCode = "SESSION_ENDPOINT_CHANGED") }
            return
        }
        val cleanAcct = accountId.trim()
        if (cleanAcct.isEmpty()) {
            _uiState.update { it.copy(statusCode = "INVALID_ACCOUNT_ID") }
            return
        }
        if (_uiState.value.isBusy || orderNeedsCheck.value || cancelOrderJob?.isActive == true) return
        cancelOrderJob = viewModelScope.launch {
            if (_uiState.value.isBusy) return@launch
            _uiState.update { it.copy(isBusy = true, statusCode = null) }
            try {
                if (privacyMaskedActive || container.privacyMasked.value || container.lockManager.isLocked || !_uiState.value.brokerLiveTradingBetaEnabled || _uiState.value.brokerReadOnlyLock || connectionSessionVersion.get() != expectedSessionVersion || !currentCoroutineContext().isActive) {
                    _uiState.update {
                        it.copy(
                            statusCode = when {
                                !_uiState.value.brokerLiveTradingBetaEnabled -> "LIVE_TRADING_BETA_DISABLED"
                                privacyMaskedActive || container.privacyMasked.value -> "PRIVACY_MASK_BLOCKS_SUBMIT"
                                container.lockManager.isLocked -> "APP_LOCKED"
                                else -> "SESSION_ENDPOINT_CHANGED"
                            },
                        )
                    }
                    return@launch
                }
                val cancelStatus = container.brokerOrderGuard.dispatch<String>(
                    confirmed = { it != "UNVERIFIED_RECONCILE_REQUIRED" && connectionSessionVersion.get() == expectedSessionVersion },
                    meta = buildOrderCheckMeta(
                        provider = provider,
                        accountId = cleanAcct,
                        side = expectedSide?.takeIf { it.isNotBlank() }?.let { "CANCEL $it" } ?: "CANCEL",
                        symbol = expectedSymbol.orEmpty(),
                        orderId = orderId,
                    ),
                ) {
                    currentCoroutineContext().ensureActive()
                    when (provider) {
                        BrokerProviderId.SCHWAB -> {
                            container.schwabClient.cancelOrder(cleanAcct, orderId)
                            "ORDER_CANCEL_REQUESTED"
                        }
                        BrokerProviderId.IBKR_LIVE -> {
                            val res = container.androidIbkrLiveClient.cancelOrder(
                                accountId = cleanAcct,
                                orderId = orderId,
                                expectedSymbol = expectedSymbol,
                                expectedConid = expectedConid,
                                expectedSide = expectedSide,
                                expectedEndpointFingerprint = expectedEndpointFingerprint,
                            )
                            when (res.status) {
                                "CANCELLED" -> "ORDER_CANCELLED"
                                "CANCEL_REQUESTED" -> "ORDER_CANCEL_REQUESTED"
                                else -> "UNVERIFIED_RECONCILE_REQUIRED"
                            }
                        }
                        BrokerProviderId.IBKR_FLEX -> throw BrokerApiException("READ_ONLY_PROVIDER", "Flex Web Service is read-only")
                    }
                }
                _uiState.update { it.copy(statusCode = cancelStatus) }
                // P1 #6: Run internal refresh directly so it is NEVER skipped by isBusy == true!
                runCatching {
                    if (provider == BrokerProviderId.SCHWAB) performSchwabRefreshInternal(preserveStatusCode = true)
                    else if (provider == BrokerProviderId.IBKR_LIVE) performIbkrLiveRefreshInternal(preserveStatusCode = true)
                }
            } catch (ce: CancellationException) {
                throw ce
            } catch (err: Throwable) {
                _uiState.update { it.copy(statusCode = mapBrokerErrorCode(err)) }
            } finally {
                _uiState.update { it.copy(isBusy = false) }
            }
        }
        cancelOrderJob?.let { container.lockManager.registerSensitiveJob("broker_cancel_$orderId", it) }
    }

    fun replaceSchwabOrder(
        accountHash: String,
        orderId: String,
        draft: BrokerOrderDraft,
        privacyMasked: Boolean = false,
        expectedSessionVersion: Long = connectionSessionVersion.get(),
    ) {
        if (blockIfDemoMode()) return
        val snap = _uiState.value
        if (!snap.brokerLiveTradingBetaEnabled) {
            _uiState.update { it.copy(statusCode = "LIVE_TRADING_BETA_DISABLED") }
            return
        }
        if (privacyMasked || privacyMaskedActive || container.privacyMasked.value) {
            _uiState.update { it.copy(statusCode = "PRIVACY_MASK_BLOCKS_SUBMIT") }
            return
        }
        if (container.lockManager.isLocked) {
            _uiState.update { it.copy(statusCode = "APP_LOCKED") }
            return
        }
        if (snap.brokerReadOnlyLock) {
            _uiState.update { it.copy(statusCode = "ORDER_LIMIT_ZERO_LOCKED") }
            return
        }
        if (connectionSessionVersion.get() != expectedSessionVersion) {
            _uiState.update { it.copy(statusCode = "SESSION_ENDPOINT_CHANGED") }
            return
        }
        val cleanAcct = accountHash.trim()
        if (cleanAcct.isEmpty()) {
            _uiState.update { it.copy(statusCode = "INVALID_ACCOUNT_ID") }
            return
        }
        if (snap.isBusy || orderNeedsCheck.value || replaceOrderJob?.isActive == true) return
        if (!_uiState.compareAndSet(snap, snap.copy(isBusy = true, statusCode = null))) return
        replaceOrderJob = viewModelScope.launch {
            try {
                if (privacyMaskedActive || container.privacyMasked.value || container.lockManager.isLocked || !_uiState.value.brokerLiveTradingBetaEnabled || _uiState.value.brokerReadOnlyLock || connectionSessionVersion.get() != expectedSessionVersion || !currentCoroutineContext().isActive) {
                    _uiState.update {
                        it.copy(
                            statusCode = when {
                                !_uiState.value.brokerLiveTradingBetaEnabled -> "LIVE_TRADING_BETA_DISABLED"
                                privacyMaskedActive || container.privacyMasked.value -> "PRIVACY_MASK_BLOCKS_SUBMIT"
                                container.lockManager.isLocked -> "APP_LOCKED"
                                else -> "SESSION_ENDPOINT_CHANGED"
                            },
                        )
                    }
                    return@launch
                }
                val receipt = container.brokerOrderGuard.dispatch<BrokerOrderReceipt>(
                    confirmed = { !it.requiresReconciliation && connectionSessionVersion.get() == expectedSessionVersion },
                    meta = buildOrderCheckMeta(
                        provider = BrokerProviderId.SCHWAB,
                        accountId = cleanAcct,
                        side = "REPLACE ${draft.side.name}",
                        symbol = draft.symbol,
                        orderId = orderId,
                    ),
                ) {
                    currentCoroutineContext().ensureActive()
                    container.schwabClient.replaceOrder(cleanAcct, orderId, draft)
                }
                val sessionChangedInFlight = connectionSessionVersion.get() != expectedSessionVersion ||
                    container.lockManager.isLocked ||
                    _uiState.value.brokerReadOnlyLock
                if (sessionChangedInFlight) {
                    _uiState.update { it.copy(statusCode = "UNVERIFIED_RECONCILE_REQUIRED") }
                    return@launch
                }
                _uiState.update {
                    it.copy(
                        lastOrderReceipt = receipt,
                        statusCode = if (receipt.requiresReconciliation) "UNVERIFIED_RECONCILE_REQUIRED" else "ORDER_REPLACED",
                    )
                }
                runCatching { performSchwabRefreshInternal(preserveStatusCode = true) }
            } catch (ce: CancellationException) {
                throw ce
            } catch (err: Throwable) {
                _uiState.update { it.copy(statusCode = mapBrokerErrorCode(err)) }
            } finally {
                _uiState.update { it.copy(isBusy = false) }
            }
        }
        replaceOrderJob?.let { container.lockManager.registerSensitiveJob("broker_replace_$orderId", it) }
    }

    /**
     * Resolves or creates a dedicated local broker account strictly by explicit `externalAccountRef`
     * mapping (NEVER falls back to `institution.contains(...)` or first local account!) (P1 #10).
     */
    private suspend fun resolveOrCreateMappedBrokerAccount(
        provider: BrokerProviderId,
        externalAccountRef: String,
        preferredName: String,
        currency: String,
    ): String {
        val cleanRef = externalAccountRef.trim()
        if (cleanRef.isEmpty()) {
            throw BrokerApiException("INVALID_ACCOUNT_ID", "Explicit externalAccountRef is required for ledger booking")
        }
        val instCode = if (provider == BrokerProviderId.SCHWAB) "schwab" else "ibkr"
        val instLabel = if (provider == BrokerProviderId.SCHWAB) "Charles Schwab" else "Interactive Brokers"
        val exactTag = "externalAccountRef:$instCode:$cleanRef"
        val legacyTag = "externalAccountRef:$cleanRef"
        val existing = container.accountRepo.listAccounts(includeArchived = false)
        val matched = existing.firstOrNull { acc ->
            val n = acc.notes.orEmpty()
            n.contains(exactTag, ignoreCase = true) ||
                (acc.institution.equals(instLabel, ignoreCase = true) && n.contains(legacyTag, ignoreCase = true))
        }
        if (matched != null) return matched.id
        val suffix = if (cleanRef.length > 4) cleanRef.takeLast(4) else cleanRef
        val displayName = preferredName.trim().ifBlank { "$instLabel ($suffix)" }
        return container.accountRepo.createAccount(
            name = displayName,
            accountType = AccountType.BROKER,
            defaultCurrency = currency.trim().ifBlank { "USD" },
            institution = instLabel,
            notes = exactTag,
        ).id
    }

    /**
     * Automatic 1-click ledger booking strictly for broker-verified `FILLED` executions (P1 #9/#10):
     * - REJECTS `SUBMITTED`, `WORKING`, `PENDING`, `CANCELLED`, or unverified receipts (`EXECUTION_NOT_FILLED`).
     * - Deduplicates atomically inside ONE SQLite transaction by `(institution_code, external_account_ref, broker_order_id)`.
     */
    internal suspend fun recordExecutedOrderToLedgerSync(
        receipt: BrokerOrderReceipt,
    ): Boolean = withContext(Dispatchers.IO) {
        if (receipt.requiresReconciliation) {
            throw BrokerApiException(
                errorCode = "RECONCILE_REQUIRED_AGGREGATE_FILL",
                message = "Order execution lacks authoritative per-leg activity IDs; reconcile via broker statement import",
            )
        }
        if (!receipt.isVerifiedFilledExecution) {
            val rawExecId = receipt.executionId?.trim().orEmpty()
            if (rawExecId.startsWith("ibkr-ord-") || rawExecId.startsWith("schwab-agg:")) {
                throw BrokerApiException(
                    errorCode = "RECONCILE_REQUIRED_AGGREGATE_FILL",
                    message = "Aggregate fill lacks individual authoritative execution IDs; reconcile via statement import",
                )
            }
            throw BrokerApiException(
                errorCode = "EXECUTION_NOT_FILLED",
                message = "Only broker-verified FILLED executions with verified fill qty & avg fill price can auto-book",
            )
        }
        val institutionCode = if (receipt.provider == BrokerProviderId.SCHWAB) "schwab" else "ibkr"
        val extRef = receipt.accountId.trim()
        val acctSpec = LedgerRepository.BrokerBatchAccountSpec(
            institutionCode = institutionCode,
            externalAccountRef = extRef,
            preferredName = "",
            currency = "USD",
        )
        val batchItems = if (receipt.verifiedExecutions.isNotEmpty()) {
            // P0 #3 & P0 #8: Atomically persist EVERY constituent execution using its real authoritative executionId!
            receipt.verifiedExecutions.map { ex ->
                val exId = ex.executionId.trim()
                if (!ex.authoritative || exId.isEmpty() || exId.startsWith("ibkr-ord-") || exId.startsWith("schwab-agg:")) {
                    throw BrokerApiException(
                        errorCode = "RECONCILE_REQUIRED_AGGREGATE_FILL",
                        message = "Constituent execution lacks authoritative broker executionId; reconcile via statement import",
                    )
                }
                val exQtyScaled = when (val r = MoneyMath.parseScaledQty(ex.filledQuantityDecimal)) {
                    is MoneyParseResult.Ok -> r.value
                    is MoneyParseResult.Err -> throw BrokerApiException("INVALID_ORDER", "Invalid constituent fill quantity")
                }
                val exPriceScaled = when (val r = MoneyMath.parseScaledPrice(ex.avgFillPriceDecimal)) {
                    is MoneyParseResult.Ok -> r.value
                    is MoneyParseResult.Err -> throw BrokerApiException("INVALID_ORDER", "Invalid constituent fill price")
                }
                val exDate = ex.fillDateIso
                val exGross = MoneyMath.calcGrossMinor(exQtyScaled, exPriceScaled, "USD")
                acctSpec to RecordEconomicEventInput(
                    accountId = "",
                    eventType = receipt.side.name,
                    businessDate = exDate,
                    currency = "USD",
                    symbol = ex.symbol.ifBlank { receipt.symbol },
                    market = "US",
                    assetName = UsStockNamePolicy.resolveCanonicalUsName(ex.symbol.ifBlank { receipt.symbol }, rawName = ex.symbol.ifBlank { receipt.symbol }),
                    quantityScaled = exQtyScaled,
                    unitPriceScaled = exPriceScaled,
                    grossAmountMinor = exGross,
                    feeMinor = ex.feeMinor,
                    note = "Verified broker fill #$exId",
                    source = "sync",
                    institutionCode = institutionCode,
                    externalAccountRef = extRef,
                    brokerOrderId = exId,
                    namespacedBrokerOrderIds = listOf(if (institutionCode == "schwab") "act:$exId" else "exec:$exId"),
                    brokerChannelKind = "live_fill",
                    externalIdAuthoritative = true,
                )
            }
        } else {
            val execId = receipt.executionId?.trim().orEmpty()
            if (execId.isEmpty() || execId.startsWith("ibkr-ord-") || execId.startsWith("schwab-agg:")) {
                throw BrokerApiException(
                    errorCode = "RECONCILE_REQUIRED_AGGREGATE_FILL",
                    message = "Aggregate fill lacks individual execution IDs; reconcile via Flex/statement import",
                )
            }
            val qtyScaled = when (val r = MoneyMath.parseScaledQty(receipt.filledQuantityDecimal!!)) {
                is MoneyParseResult.Ok -> r.value
                is MoneyParseResult.Err -> throw BrokerApiException("INVALID_ORDER", "Invalid verified filled quantity")
            }
            val priceScaled = when (val r = MoneyMath.parseScaledPrice(receipt.avgFillPriceDecimal!!)) {
                is MoneyParseResult.Ok -> r.value
                is MoneyParseResult.Err -> throw BrokerApiException("INVALID_ORDER", "Invalid verified average fill price")
            }
            val fillDate = requireNotNull(receipt.fillDateIso)
            val grossMinor = MoneyMath.calcGrossMinor(qtyScaled, priceScaled, "USD")
            listOf(
                acctSpec to RecordEconomicEventInput(
                    accountId = "",
                    eventType = receipt.side.name,
                    businessDate = fillDate,
                    currency = "USD",
                    symbol = receipt.symbol,
                    market = "US",
                    assetName = UsStockNamePolicy.resolveCanonicalUsName(receipt.symbol, rawName = receipt.symbol),
                    quantityScaled = qtyScaled,
                    unitPriceScaled = priceScaled,
                    grossAmountMinor = grossMinor,
                    feeMinor = receipt.feeMinor,
                    note = "Verified broker fill #$execId",
                    source = "sync",
                    institutionCode = institutionCode,
                    externalAccountRef = extRef,
                    brokerOrderId = execId,
                    namespacedBrokerOrderIds = listOf(if (institutionCode == "schwab") "act:$execId" else "exec:$execId"),
                    brokerChannelKind = "live_fill",
                    externalIdAuthoritative = true,
                ),
            )
        }
        val commitRes = commitBrokerBatch(batchItems)
        publishBrokerBatchResult(commitRes, verifiedFill = true)
        if (commitRes.skippedOverlapReconcileCount > 0) {
            throw BrokerApiException(
                "IMPORT_OVERLAP_RECONCILE_REQUIRED",
                "${commitRes.skippedOverlapReconcileCount} overlapping execution(s) require reconciliation",
            )
        }
        commitRes.committed.isNotEmpty()
    }

    private fun publishBrokerBatchResult(result: LedgerRepository.BrokerBatchCommitResult, verifiedFill: Boolean) {
        val imported = result.committed.size
        val hasOverlap = result.skippedOverlapReconcileCount > 0
        val code = when {
            hasOverlap && imported > 0 && !verifiedFill -> "IMPORT_OK_WITH_OVERLAP_RECONCILE"
            hasOverlap -> "IMPORT_OVERLAP_RECONCILE_REQUIRED"
            verifiedFill -> if (imported > 0) "ORDER_BOOKED_TO_LEDGER" else "ORDER_ALREADY_BOOKED"
            imported > 0 -> "IMPORT_OK"
            else -> "IMPORT_NO_NEW_ITEMS"
        }
        _uiState.update {
            it.copy(
                statusCode = code,
                importedCount = imported,
                skippedReversedCount = result.skippedReversedCount,
                skippedOverlapReconcileCount = result.skippedOverlapReconcileCount,
                snapshotImportPreview = if (verifiedFill) it.snapshotImportPreview else emptyList(),
            )
        }
    }

    internal fun setLastOrderReceiptForTest(receipt: BrokerOrderReceipt?) {
        _uiState.update { it.copy(lastOrderReceipt = receipt) }
    }

    // Keep both entry points closed for callers holding an old receipt.
    @Suppress("UNUSED_PARAMETER")
    internal suspend fun recordManualFillToLedgerSync(
        receipt: BrokerOrderReceipt,
        manualQtyDecimal: String,
        manualFillPriceDecimal: String,
        fillDateIso: String = LocalDate.now().toString(),
        expectedSessionVersion: Long? = null,
    ): Boolean = throw BrokerApiException(
        "MANUAL_BROKER_FILL_DISABLED",
        "Sync broker executions or record the transaction in Ledger",
    )

    @Suppress("UNUSED_PARAMETER")
    fun recordManualFillToLedger(
        receipt: BrokerOrderReceipt,
        manualQtyDecimal: String,
        manualFillPriceDecimal: String,
        fillDateIso: String = LocalDate.now().toString(),
        expectedSessionVersion: Long? = null,
    ) {
        if (blockIfDemoMode()) return
        _uiState.update { it.copy(statusCode = "MANUAL_BROKER_FILL_DISABLED") }
    }

    fun recordVerifiedFilledOrderToLedger(receipt: BrokerOrderReceipt) {
        if (blockIfDemoMode()) return
        viewModelScope.launch {
            if (_uiState.value.isBusy || container.recoveryGuard.isWriteBlocked) return@launch
            _uiState.update { it.copy(isBusy = true, statusCode = null) }
            try {
                recordExecutedOrderToLedgerSync(receipt)
            } catch (ce: CancellationException) {
                throw ce
            } catch (err: Throwable) {
                _uiState.update { it.copy(statusCode = mapBrokerErrorCode(err)) }
            } finally {
                _uiState.update { it.copy(isBusy = false) }
            }
        }
    }

    fun setUsMarketDataSource(source: UsMarketDataSource) {
        viewModelScope.launch {
            container.preferencesRepo.update { it.copy(usMarketDataSource = source) }
            container.notifyPreferencesChanged()
            _uiState.update { it.copy(statusCode = "QUOTE_SOURCE_UPDATED") }
        }
    }

    fun saveSchwabCredentialsAndBuildAuthUrl(
        clientId: String,
        clientSecret: String,
        onAuthorizeUrlReady: (String) -> Unit,
    ) {
        if (blockIfDemoMode()) return
        viewModelScope.launch {
            if (_uiState.value.isBusy || container.lockManager.isLocked) return@launch
            if (clientId.isBlank() || clientSecret.isBlank()) {
                _uiState.update { it.copy(statusCode = "MISSING_CREDENTIALS") }
                return@launch
            }
            advanceSessionAndRevokeTransient(clearSchwabSessionData = true)
            _uiState.update { it.copy(schwabStatus = BrokerConnectionStatus(BrokerProviderId.SCHWAB, connected = false)) }
            runCatching {
                withContext(Dispatchers.IO) {
                    container.schwabClient.saveClientCredentials(clientId.trim(), clientSecret.trim())
                    container.schwabClient.buildAuthorizeUrl(state = UUID.randomUUID().toString().take(12))
                }
            }.onSuccess { authUrl ->
                _uiState.update { it.copy(statusCode = "SCHWAB_AUTH_URL_READY") }
                onAuthorizeUrlReady(authUrl)
            }.onFailure { err ->
                _uiState.update { it.copy(statusCode = mapBrokerErrorCode(err)) }
            }
        }
    }

    fun handleSchwabCallbackUri(rawCallbackOrCode: String) {
        if (blockIfDemoMode()) return
        if (_uiState.value.isBusy || container.lockManager.isLocked) return
        advanceSessionAndRevokeTransient(clearSchwabSessionData = true)
        viewModelScope.launch {
            if (_uiState.value.isBusy) return@launch
            _uiState.update { it.copy(isBusy = true, statusCode = null) }
            try {
                val status = withContext(Dispatchers.IO) {
                    val trimmed = rawCallbackOrCode.trim()
                    val code = if (trimmed.contains("://")) {
                        container.schwabClient.extractAuthCodeFromCallback(trimmed, requireStateMatch = true)
                            ?: throw BrokerApiException("INVALID_CALLBACK", "Invalid Schwab callback URI or missing code")
                    } else {
                        trimmed.takeIf { it.length >= 6 }
                            ?: throw BrokerApiException("INVALID_CALLBACK", "Authorization code missing")
                    }
                    val st = container.schwabClient.exchangeAuthorizationCode(code, AndroidSchwabClient.DEFAULT_REDIRECT_URI)
                    // P1 #6: Check persisted Schwab accountsAndBalances scope BEFORE calling fetchAccountNumbers!
                    val schwabScopes = container.preferencesRepo.currentBrokerReadableScopesSync().schwab
                    if (schwabScopes.accountsAndBalances) {
                        runCatching { container.schwabClient.fetchAccountNumbers() }
                    }
                    st
                }
                _uiState.update {
                    it.copy(
                        schwabStatus = status,
                        statusCode = "SCHWAB_CONNECTED",
                    )
                }
                // P1 #6: Skip account/order refresh if accountsAndBalances scope is disabled (0 account HTTP calls)!
                val schwabScopesAfter = container.preferencesRepo.currentBrokerReadableScopesSync().schwab
                if (schwabScopesAfter.accountsAndBalances) {
                    runCatching { performSchwabRefreshInternal(preserveStatusCode = true) }
                }
            } catch (ce: CancellationException) {
                throw ce
            } catch (err: Throwable) {
                _uiState.update { it.copy(statusCode = mapBrokerErrorCode(err)) }
            } finally {
                _uiState.update { it.copy(isBusy = false) }
            }
        }
    }

    fun disconnectSchwab() {
        if (blockIfDemoMode()) return
        advanceSessionAndRevokeTransient(clearSchwabSessionData = true)
        viewModelScope.launch {
            withContext(Dispatchers.IO) { container.schwabClient.disconnect() }
            if (_uiState.value.usMarketDataSource == UsMarketDataSource.SCHWAB) {
                container.preferencesRepo.update { it.copy(usMarketDataSource = UsMarketDataSource.PUBLIC) }
                container.notifyPreferencesChanged()
            }
            _uiState.update {
                it.copy(
                    schwabStatus = BrokerConnectionStatus(BrokerProviderId.SCHWAB, connected = false),
                    schwabAccounts = emptyList(),
                    schwabWorkingOrders = emptyList(),
                    schwabTransactions = emptyList(),
                    schwabTxFetchState = BrokerTxFetchState.NOT_LOADED,
                    partialSyncWarning = null,
                    statusCode = "SCHWAB_DISCONNECTED",
                )
            }
        }
    }

    internal fun enrichReceiptWithSchwabExecutionReport(
        curReceipt: BrokerOrderReceipt,
        report: io.github.suirinx.gildstep.broker.AndroidSchwabClient.SchwabOrderExecutionReport,
    ): BrokerOrderReceipt {
        val orderedQty = io.github.suirinx.gildstep.broker.BrokerParsingUtils.parseStrictOrderDecimal(curReceipt.quantityDecimal)
        val reportedQtys = listOfNotNull(
            report.topLevelOrderedQuantityDecimal,
            report.legOrderedQuantityDecimal,
            report.orderedQuantityDecimal,
        )
        val orderedQtyDisagrees = report.hasOrderedQuantityConflict || orderedQty == null || orderedQty.signum() <= 0 ||
            reportedQtys.any {
                io.github.suirinx.gildstep.broker.BrokerParsingUtils.parseStrictOrderDecimal(it)?.compareTo(orderedQty) != 0
            }
        if (!report.brokerReportedFilled && !orderedQtyDisagrees && report.legs.isEmpty() &&
            !report.hasInvalidLeg && !report.hasDuplicateOrMissingActivityId
        ) return curReceipt
        var totalQty = java.math.BigDecimal.ZERO
        var weightedNotional = java.math.BigDecimal.ZERO
        for (l in report.legs) {
            val q = io.github.suirinx.gildstep.broker.BrokerParsingUtils.parseStrictOrderDecimal(l.filledQuantityDecimal)
            val p = io.github.suirinx.gildstep.broker.BrokerParsingUtils.parseStrictOrderDecimal(l.avgFillPriceDecimal)
            if (q == null || q.signum() <= 0 || p == null || p.signum() <= 0 ||
                l.orderId != curReceipt.orderId || l.accountId != curReceipt.accountId ||
                !l.symbol.equals(curReceipt.symbol, ignoreCase = true) || !l.side.equals(curReceipt.side.name, ignoreCase = true)
            ) {
                return curReceipt.copy(
                    status = "RECONCILE_REQUIRED",
                    executionId = "schwab-agg:${curReceipt.orderId}",
                    verifiedExecutions = emptyList(),
                    requiresReconciliation = true,
                )
            }
            totalQty = totalQty.add(q)
            weightedNotional = weightedNotional.add(q.multiply(p))
        }
        val avgPx = if (totalQty.signum() > 0) {
            weightedNotional.divide(totalQty, 4, java.math.RoundingMode.HALF_EVEN)
        } else {
            java.math.BigDecimal.ZERO
        }
        // A FILLED report must account for the entire submitted quantity, even when activities are absent.
        if (orderedQtyDisagrees || !report.isFullyAuthoritative || totalQty.compareTo(orderedQty) != 0) {
            return curReceipt.copy(
                status = "RECONCILE_REQUIRED",
                executionId = "schwab-agg:${curReceipt.orderId}",
                filledQuantityDecimal = totalQty.takeIf { it.signum() > 0 }?.stripTrailingZeros()?.toPlainString(),
                avgFillPriceDecimal = avgPx.takeIf { it.signum() > 0 }?.stripTrailingZeros()?.toPlainString(),
                feeMinor = report.legs.sumOf { it.feeMinor },
                fillDateIso = report.legs.lastOrNull()?.fillDateIso ?: curReceipt.fillDateIso,
                verifiedExecutions = emptyList(),
                requiresReconciliation = true,
            )
        }
        return curReceipt.copy(
            status = "FILLED",
            executionId = report.legs.singleOrNull()?.executionId ?: report.legs.first().executionId,
            filledQuantityDecimal = totalQty.stripTrailingZeros().toPlainString(),
            avgFillPriceDecimal = avgPx.stripTrailingZeros().toPlainString(),
            feeMinor = report.legs.sumOf { it.feeMinor },
            fillDateIso = report.legs.last().fillDateIso,
            verifiedExecutions = report.legs,
            requiresReconciliation = false,
        )
    }

    private suspend fun performSchwabRefreshInternal(preserveStatusCode: Boolean) {
        val startedSession = connectionSessionVersion.get()
        if (container.lockManager.isLocked) return
        val scopes = _uiState.value.readableScopes.schwab
        val res = withContext(Dispatchers.IO) {
            if (!scopes.accountsAndBalances) {
                return@withContext QuadSyncResult(
                    accounts = emptyList(),
                    orders = emptyList(),
                    txs = emptyList(),
                    txState = BrokerTxFetchState.NOT_LOADED,
                    warning = "DISABLED_BY_USER",
                    enrichedReceipt = _uiState.value.lastOrderReceipt,
                )
            }
            container.schwabClient.fetchAccountNumbers()
            val accounts = container.schwabClient.fetchAccountsWithPositions(scopes)
            val today = LocalDate.now()
            val startIso = "${today.minusDays(60)}T00:00:00.000Z"
            val endIso = "${today}T23:59:59.000Z"

            val allOrders = mutableListOf<BrokerWorkingOrderItem>()
            val allTxs = mutableListOf<BrokerTransactionItem>()
            var txFailedAny = false
            var ordersFailedAny = false
            val tradableAccounts = accounts.filter { it.accountHash.isNotBlank() }

            for (acct in tradableAccounts) {
                if (scopes.orders) {
                    try {
                        allOrders += container.schwabClient.fetchWorkingOrders(acct.accountHash, startIso, endIso, scopes)
                    } catch (ce: CancellationException) {
                        throw ce
                    } catch (_: Throwable) {
                        ordersFailedAny = true
                    }
                }
                if (scopes.transactions) {
                    try {
                        val fetchedTxs = container.schwabClient.fetchTransactions(acct.accountHash, startIso, endIso, scopes)
                        allTxs += fetchedTxs.map { tx -> tx.copy(accountId = acct.accountHash) }
                    } catch (ce: CancellationException) {
                        throw ce
                    } catch (_: Throwable) {
                        txFailedAny = true
                    }
                }
            }

            // P0 #8 + P1 #1: Enrich latest Schwab order receipt using full order execution report;
            // require globally unique authoritative `activityId`s across ALL activities, ZERO invalid legs,
            // and exact `BigDecimal` quantity completion against `orderedQuantity` before allowing `FILLED`!
            val curReceipt = _uiState.value.lastOrderReceipt
            val enrichedReceipt = if (scopes.orders &&
                curReceipt != null &&
                curReceipt.provider == BrokerProviderId.SCHWAB &&
                !curReceipt.isVerifiedFilledExecution &&
                curReceipt.accountId.isNotBlank() &&
                curReceipt.orderId.isNotBlank()
            ) {
                val report = runCatching {
                    container.schwabClient.fetchOrderExecutionReport(curReceipt.accountId, curReceipt.orderId, scopes)
                }.getOrNull()
                if (report != null) {
                    enrichReceiptWithSchwabExecutionReport(curReceipt, report)
                } else {
                    curReceipt
                }
            } else {
                curReceipt
            }

            val txState = when {
                !scopes.transactions || tradableAccounts.isEmpty() -> BrokerTxFetchState.NOT_LOADED
                txFailedAny -> BrokerTxFetchState.FAILED
                else -> BrokerTxFetchState.LOADED
            }
            val warning = buildList {
                if (accounts.any { it.accountHash.isBlank() }) add("SCHWAB_UNMAPPED_ACCOUNT_HASH")
                if (ordersFailedAny) add("SCHWAB_ORDERS_PARTIAL_SYNC_FAILED")
                if (txFailedAny) add("SCHWAB_TX_FETCH_FAILED")
            }.joinToString("; ").takeIf { it.isNotBlank() }

            QuadSyncResult(accounts, allOrders, allTxs, txState, warning, enrichedReceipt)
        }
        // P1 #4: NEVER publish stale Schwab refresh results after disconnect / config save / app lock!
        if (startedSession != connectionSessionVersion.get() || container.lockManager.isLocked) return
        _uiState.update { cur ->
            val validHashes = res.accounts.mapNotNull { it.accountHash.takeIf { h -> h.isNotBlank() } }.toSet()
            val cleanedDraft = if (cur.orderDraft.provider == BrokerProviderId.SCHWAB &&
                cur.orderDraft.accountId.isNotBlank() &&
                validHashes.isNotEmpty() &&
                cur.orderDraft.accountId !in validHashes
            ) {
                cur.orderDraft.copy(accountId = "")
            } else {
                cur.orderDraft
            }
            cur.copy(
                schwabStatus = container.schwabClient.getConnectionStatus(),
                schwabAccounts = res.accounts,
                snapshotImportPreview = emptyList(),
                schwabWorkingOrders = res.orders,
                schwabTransactions = res.txs,
                schwabTxFetchState = res.txState,
                lastOrderReceipt = res.enrichedReceipt,
                orderDraft = cleanedDraft,
                partialSyncWarning = res.warning,
                statusCode = if (preserveStatusCode) cur.statusCode else {
                    when {
                        res.warning != null -> if (res.warning == "DISABLED_BY_USER" && orderNeedsCheck.value) {
                            "BROKER_ORDERS_SCOPE_DISABLED"
                        } else {
                            "SCHWAB_PARTIAL_SYNC"
                        }
                        !scopes.orders && orderNeedsCheck.value -> "BROKER_ORDERS_SCOPE_DISABLED"
                        !scopes.orders -> "SCHWAB_ACCOUNTS_SYNCED_ORDERS_DISABLED"
                        else -> "SCHWAB_SYNCED"
                    }
                },
            )
        }
    }

    fun refreshSchwabAccountsAndOrders() {
        if (blockIfDemoMode()) return
        tryStartSchwabRefresh()
    }

    private fun tryStartSchwabRefresh(): Boolean {
        // P2 #1 + #8: Atomically acquire busy lock BEFORE advancing busyOwnerToken!
        if (container.lockManager.isLocked) return false
        while (true) {
            val cur = _uiState.value
            if (cur.isBusy) return false
            if (_uiState.compareAndSet(cur, cur.copy(isBusy = true, statusCode = null, partialSyncWarning = null))) break
        }
        val startedSession = connectionSessionVersion.get()
        val myBusyToken = busyOwnerToken.incrementAndGet()
        val job = viewModelScope.launch {
            try {
                performSchwabRefreshInternal(preserveStatusCode = false)
            } catch (ce: CancellationException) {
                throw ce
            } catch (err: Throwable) {
                if (startedSession == connectionSessionVersion.get() && !container.lockManager.isLocked) {
                    _uiState.update { it.copy(statusCode = mapBrokerErrorCode(err)) }
                }
            } finally {
                if (busyOwnerToken.get() == myBusyToken) {
                    _uiState.update { it.copy(isBusy = false) }
                    onBusyCleared()
                }
            }
        }
        schwabRefreshJob = job
        container.lockManager.registerSensitiveJob("broker_schwab_refresh", job)
        return true
    }

    private data class QuadSyncResult(
        val accounts: List<BrokerAccountSnapshot>,
        val orders: List<BrokerWorkingOrderItem>,
        val txs: List<BrokerTransactionItem>,
        val txState: BrokerTxFetchState,
        val warning: String?,
        val enrichedReceipt: BrokerOrderReceipt? = null,
    )

    /**
     * Cancellable, version-owned broker quote/K-line/options loader (P1 #21-Android):
     * - NEVER drops interval/symbol switches when a prior request is in-flight!
     * - Reports independent per-section status (`quoteSectionStatus`, `klineSectionStatus`, `optionChainSectionStatus`).
     * - On public-source fallback, invokes BOTH `marketQuoteService` AND `publicMarketChartService` so K-lines load!
     */
    fun loadSchwabMarketData(
        symbol: String = _uiState.value.quoteQuerySymbol,
        interval: BrokerPriceHistoryInterval = _uiState.value.selectedInterval,
        fromDraft: Boolean = false,
        privacyMasked: Boolean = false,
    ) {
        if (blockIfDemoMode()) return
        val norm = UsStockNamePolicy.normalizeUsSymbol(symbol)
        if (norm.isBlank()) return
        val draftSym = _uiState.value.orderDraft.symbol.trim()
        val linkedToDraft = fromDraft || (draftSym.isNotBlank() && norm.equals(draftSym, ignoreCase = true))
        if ((privacyMasked || privacyMaskedActive) && linkedToDraft) {
            return
        }
        val reqVersion = marketDataRequestVersion.incrementAndGet()
        marketDataJob?.cancel()
        inFlightMarketDataFromDraft = linkedToDraft
        _uiState.update {
            it.copy(
                quoteQuerySymbol = if (fromDraft) it.quoteQuerySymbol else norm,
                selectedInterval = interval,
                marketDataRequestedSymbol = norm,
                marketDataFromDraft = linkedToDraft,
                isMarketDataBusy = true,
                quoteSectionStatus = null,
                klineSectionStatus = null,
                optionChainSectionStatus = null,
                statusCode = null,
            )
        }
        marketDataJob = viewModelScope.launch {
            try {
                val schwabScopes = _uiState.value.readableScopes.schwab
                val bundle = withContext(Dispatchers.IO) {
                    if (container.schwabClient.isReadyForQuotes()) {
                        var qErr: String? = null
                        val quote = if (!schwabScopes.quotes) {
                            qErr = "DISABLED_BY_USER"
                            null
                        } else {
                            try {
                                container.schwabClient.fetchExtendedQuotes(listOf(norm), schwabScopes)[norm]
                            } catch (ce: CancellationException) {
                                throw ce
                            } catch (e: Throwable) {
                                qErr = mapBrokerErrorCode(e)
                                null
                            }
                        }
                        var kErr: String? = null
                        val history = if (!schwabScopes.priceHistory) {
                            kErr = "DISABLED_BY_USER"
                            null
                        } else {
                            try {
                                container.schwabClient.fetchPriceHistory(norm, interval, schwabScopes)
                            } catch (ce: CancellationException) {
                                throw ce
                            } catch (e: Throwable) {
                                kErr = mapBrokerErrorCode(e)
                                null
                            }
                        }
                        var oErr: String? = null
                        val chain = if (!schwabScopes.optionChains) {
                            oErr = "DISABLED_BY_USER"
                            null
                        } else {
                            try {
                                container.schwabClient.fetchOptionChain(norm, strikeCount = 6, scopes = schwabScopes)
                            } catch (ce: CancellationException) {
                                throw ce
                            } catch (e: Throwable) {
                                oErr = mapBrokerErrorCode(e)
                                null
                            }
                        }
                        if (quote != null || history != null || chain != null) {
                            val pubChart = if (history == null) {
                                val pubInt = when (interval) {
                                    BrokerPriceHistoryInterval.M1, BrokerPriceHistoryInterval.M5 -> PublicChartInterval.M5
                                    BrokerPriceHistoryInterval.M15 -> PublicChartInterval.M15
                                    BrokerPriceHistoryInterval.M30 -> PublicChartInterval.M30
                                    BrokerPriceHistoryInterval.D1 -> PublicChartInterval.D1
                                    BrokerPriceHistoryInterval.W1 -> PublicChartInterval.W1
                                    BrokerPriceHistoryInterval.MO1 -> PublicChartInterval.MO1
                                }
                                runCatching {
                                    container.publicMarketChartService.fetchChart(symbol = norm, market = "US", interval = pubInt)
                                }.getOrNull()
                            } else {
                                null
                            }
                            return@withContext MarketDataBundle(
                                quote = quote,
                                history = history,
                                publicChart = pubChart,
                                chain = chain,
                                quoteStatus = if (quote != null) "OK" else (qErr ?: "UNAVAILABLE"),
                                klineStatus = when {
                                    history != null && history.bars.isNotEmpty() -> "OK"
                                    pubChart != null && pubChart.bars.isNotEmpty() -> "PUBLIC_OK"
                                    else -> (kErr ?: "UNAVAILABLE")
                                },
                                optionStatus = if (chain != null) "OK" else (oErr ?: "UNAVAILABLE"),
                            )
                        }
                    }

                    // Public fallback: load BOTH live quote AND real PublicMarketChartService K-line bars!
                    val identity = InstrumentIdentityResolver.resolve(
                        symbol = norm,
                        market = "US",
                        currencyOverride = "USD",
                    )
                    val pubQuote = runCatching { container.marketQuoteService.fetchQuote(identity) }.getOrNull()
                    val adaptedQuote = pubQuote?.let { pq ->
                        BrokerExtendedQuote(
                            symbol = norm,
                            assetName = UsStockNamePolicy.resolveCanonicalUsName(norm, rawName = norm),
                            currency = pq.currency,
                            lastPriceScaled = pq.priceScaled,
                            prevCloseScaled = pq.prevCloseScaled,
                            marketTradeDate = pq.marketTradeDate.ifBlank { LocalDate.now().toString() },
                            fetchedAtUtc = pq.observedAt?.ifBlank { Instant.now().toString() } ?: Instant.now().toString(),
                        )
                    }
                    val pubInterval = when (interval) {
                        BrokerPriceHistoryInterval.M1, BrokerPriceHistoryInterval.M5 -> PublicChartInterval.M5
                        BrokerPriceHistoryInterval.M15 -> PublicChartInterval.M15
                        BrokerPriceHistoryInterval.M30 -> PublicChartInterval.M30
                        BrokerPriceHistoryInterval.D1 -> PublicChartInterval.D1
                        BrokerPriceHistoryInterval.W1 -> PublicChartInterval.W1
                        BrokerPriceHistoryInterval.MO1 -> PublicChartInterval.MO1
                    }
                    val pubChart = runCatching {
                        container.publicMarketChartService.fetchChart(
                            symbol = norm,
                            market = "US",
                            interval = pubInterval,
                        )
                    }.getOrNull()
                    if (adaptedQuote == null && (pubChart == null || pubChart.bars.isEmpty())) {
                        throw BrokerApiException("QUOTE_UNAVAILABLE", "No live quote or chart available for $norm")
                    }
                    MarketDataBundle(
                        quote = adaptedQuote,
                        history = null,
                        publicChart = pubChart,
                        chain = null,
                        quoteStatus = if (adaptedQuote != null) "PUBLIC_OK" else "UNAVAILABLE",
                        klineStatus = if (pubChart != null && pubChart.bars.isNotEmpty()) "PUBLIC_OK" else "UNAVAILABLE",
                        optionStatus = "SCHWAB_REQUIRED",
                    )
                }

                if (marketDataRequestVersion.get() != reqVersion || (linkedToDraft && privacyMaskedActive)) return@launch
                val overallCode = when {
                    bundle.quoteStatus.endsWith("OK") && bundle.klineStatus.endsWith("OK") -> "MARKET_DATA_LOADED"
                    else -> "MARKET_DATA_PARTIAL"
                }
                _uiState.update {
                    it.copy(
                        marketDataRequestedSymbol = norm,
                        marketDataFromDraft = linkedToDraft,
                        extendedQuoteFromDraft = linkedToDraft,
                        priceHistoryFromDraft = linkedToDraft,
                        publicChartFromDraft = linkedToDraft,
                        optionChainFromDraft = linkedToDraft,
                        extendedQuote = bundle.quote,
                        priceHistory = bundle.history,
                        publicFallbackChartSnapshot = bundle.publicChart,
                        optionChain = bundle.chain,
                        quoteSectionStatus = bundle.quoteStatus,
                        klineSectionStatus = bundle.klineStatus,
                        optionChainSectionStatus = bundle.optionStatus,
                        statusCode = overallCode,
                    )
                }
            } catch (ce: CancellationException) {
                throw ce
            } catch (err: Throwable) {
                if (marketDataRequestVersion.get() == reqVersion) {
                    _uiState.update { it.copy(statusCode = mapBrokerErrorCode(err)) }
                }
            } finally {
                if (marketDataRequestVersion.get() == reqVersion) {
                    inFlightMarketDataFromDraft = false
                    _uiState.update { it.copy(isMarketDataBusy = false) }
                }
            }
        }
    }

    private data class MarketDataBundle(
        val quote: BrokerExtendedQuote?,
        val history: BrokerPriceHistoryResponse?,
        val publicChart: PublicMarketChartSnapshot?,
        val chain: BrokerOptionChainSnapshot?,
        val quoteStatus: String,
        val klineStatus: String,
        val optionStatus: String,
    )

    private fun invalidateFlexRefresh(): Long {
        val generation = flexRequestVersion.incrementAndGet()
        flexRefreshJob?.cancel()
        flexRefreshJob = null
        _uiState.update {
            it.copy(
                ibkrAccount = null,
                ibkrFlexAccounts = emptyList(),
                ibkrTransactions = emptyList(),
                snapshotImportPreview = emptyList(),
            )
        }
        return generation
    }

    fun saveAndFetchIbkrFlex(flexToken: String, queryId: String) {
        if (blockIfDemoMode()) return
        if (flexToken.isBlank() || queryId.isBlank()) {
            _uiState.update { it.copy(statusCode = "MISSING_CREDENTIALS") }
            return
        }
        loadFlex(flexToken.trim() to queryId.trim())
    }

    fun refreshIbkrFlex() = loadFlex(null)

    private fun loadFlex(credentials: Pair<String, String>?) {
        if (blockIfDemoMode()) return
        if (_uiState.value.isBusy || container.lockManager.isLocked) return
        val generation = invalidateFlexRefresh()
        flexRefreshJob = viewModelScope.launch {
            _uiState.update { it.copy(isBusy = true, statusCode = null) }
            try {
                val flexScopes = _uiState.value.readableScopes.ibkrFlex
                val result = withContext(Dispatchers.IO) {
                    if (credentials != null) synchronized(flexCredentialLock) {
                        if (generation != flexRequestVersion.get()) throw CancellationException()
                        container.ibkrFlexClient.saveFlexCredentials(credentials.first, credentials.second)
                    }
                    container.ibkrFlexClient.fetchStatement(scopes = flexScopes)
                }
                if (generation != flexRequestVersion.get() || container.lockManager.isLocked) return@launch
                _uiState.update {
                    it.copy(
                        ibkrStatus = container.ibkrFlexClient.getConnectionStatus(),
                        ibkrAccount = result.account,
                        ibkrFlexAccounts = result.accounts,
                        ibkrTransactions = result.transactions,
                        statusCode = "IBKR_FLEX_LOADED",
                    )
                }
            } catch (ce: CancellationException) {
                throw ce
            } catch (err: Throwable) {
                if (generation == flexRequestVersion.get()) {
                    _uiState.update { it.copy(ibkrStatus = container.ibkrFlexClient.getConnectionStatus(), statusCode = mapBrokerErrorCode(err)) }
                }
            } finally {
                if (generation == flexRequestVersion.get()) _uiState.update { it.copy(isBusy = false) }
            }
        }
    }

    fun disconnectIbkrFlex() {
        if (blockIfDemoMode()) return
        if (_uiState.value.isBusy && flexRefreshJob?.isActive != true) return
        val generation = invalidateFlexRefresh()
        _uiState.update {
            it.copy(isBusy = true, ibkrStatus = BrokerConnectionStatus(BrokerProviderId.IBKR_FLEX, connected = false))
        }
        viewModelScope.launch {
            try {
                withContext(Dispatchers.IO) { synchronized(flexCredentialLock) { container.ibkrFlexClient.disconnect() } }
                if (generation == flexRequestVersion.get()) _uiState.update { it.copy(statusCode = "IBKR_DISCONNECTED") }
            } finally {
                if (generation == flexRequestVersion.get()) _uiState.update { it.copy(isBusy = false) }
            }
        }
    }

    /**
     * Computes delta preview for position-snapshot calibration before committing (P1 #12).
     */
    fun previewBrokerSnapshotCalibration(provider: BrokerProviderId) {
        if (blockIfDemoMode()) return
        viewModelScope.launch {
            _uiState.update { it.copy(snapshotImportPreview = emptyList()) }
            val blocked = brokerImportBlock(provider, snapshot = true)
            if (blocked != null) {
                _uiState.update { it.copy(snapshotImportPreview = emptyList(), statusCode = blocked) }
                return@launch
            }
            val before = _uiState.value
            val deltas = try {
                withContext(Dispatchers.IO) { computeSnapshotDeltas(provider) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _uiState.update { it.copy(snapshotImportPreview = emptyList(), statusCode = mapBrokerErrorCode(e)) }
                return@launch
            }
            if (!container.lockManager.isLocked) {
                _uiState.compareAndSet(before, before.copy(snapshotImportPreview = deltas, statusCode = null))
            }
        }
    }

    private suspend fun computeSnapshotDeltas(provider: BrokerProviderId): List<BrokerSnapshotDeltaItem> {
        val accounts: List<BrokerAccountSnapshot> = when (provider) {
            BrokerProviderId.SCHWAB -> _uiState.value.schwabAccounts.filter { it.accountHash.isNotBlank() }
            BrokerProviderId.IBKR_FLEX -> _uiState.value.ibkrFlexAccounts.ifEmpty { listOfNotNull(_uiState.value.ibkrAccount) }
            BrokerProviderId.IBKR_LIVE -> _uiState.value.ibkrLiveAccounts
        }
        val seen = hashSetOf<Pair<String, String>>()
        val allAssets = container.accountRepo.listAssets()
        val allPositions = container.ledgerRepo.listAllPositionEntries()
        val instCode = if (provider == BrokerProviderId.SCHWAB) "schwab" else "ibkr"
        val existingAccounts = container.accountRepo.listAccounts(includeArchived = false)
        val out = mutableListOf<BrokerSnapshotDeltaItem>()

        for (snap in accounts) {
            val extRef = if (provider == BrokerProviderId.SCHWAB) snap.accountHash else snap.accountId
            if (extRef.isBlank()) continue
            val exactTag = "externalAccountRef:$instCode:$extRef"
            val localAcctId = existingAccounts.firstOrNull { acc ->
                acc.notes.orEmpty().split('\n', ';', '|').map { it.trim() }.any { it.equals(exactTag, ignoreCase = true) }
            }?.id
            for (pos in snap.positions) {
                if (pos.quantityScaled == 0L) continue
                if (snap.positionsTruncated || !seen.add(extRef to pos.symbol.uppercase()) ||
                    pos.averagePriceScaled <= 0L || pos.multiplier != 1 || pos.assetType.equals("OPTION", ignoreCase = true)
                ) throw BrokerApiException("SNAPSHOT_REVIEW_REQUIRED", "Incomplete or ambiguous position snapshot")
                val localQty = if (localAcctId != null) {
                    val assetIds = allAssets
                        .filter {
                            it.accountId == localAcctId && it.symbol.equals(pos.symbol, ignoreCase = true) &&
                                it.market.equals(pos.market, ignoreCase = true) && it.currency.equals(pos.currency, ignoreCase = true)
                        }
                        .map { it.id }
                        .toSet()
                    allPositions.filter { it.assetId in assetIds }.fold(0L) { qty, entry ->
                        Math.addExact(qty, entry.quantityDeltaScaled)
                    }
                } else {
                    0L
                }
                val delta = Math.subtractExact(pos.quantityScaled, localQty)
                out += BrokerSnapshotDeltaItem(
                    accountId = extRef,
                    symbol = pos.symbol,
                    market = pos.market.ifBlank { "US" },
                    currency = pos.currency.ifBlank { "USD" },
                    brokerQtyScaled = pos.quantityScaled,
                    localQtyScaled = localQty,
                    deltaQtyScaled = delta,
                    provider = provider,
                    priceScaled = pos.averagePriceScaled,
                    fetchedAtUtc = snap.fetchedAtUtc,
                )
            }
        }
        return out
    }

    internal val ledgerRevision get() = container.ledgerRepo.revisionFlow

    internal suspend fun brokerImportBlock(provider: BrokerProviderId, snapshot: Boolean = false): String? =
        withContext(Dispatchers.IO) {
            try {
                container.ledgerRepo.previewBrokerImport(prepareBrokerBatch(provider, snapshot).map { it.second })
                null
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                mapBrokerErrorCode(e)
            }
        }

    private suspend fun commitBrokerBatch(items: List<Pair<LedgerRepository.BrokerBatchAccountSpec?, RecordEconomicEventInput>>) =
        try {
            container.ledgerRepo.writeBrokerBatchWithAccountMappingInSingleTx(items)
        } catch (e: IllegalStateException) {
            if (e is CancellationException) throw e
            val code = mapBrokerErrorCode(e)
            _uiState.update { it.copy(importedCount = 0, snapshotImportPreview = emptyList(), statusCode = code) }
            throw BrokerApiException(code, code, cause = e)
        }

    internal suspend fun importBrokerSnapshotToLedgerSync(
        provider: BrokerProviderId,
        allowPositionSnapshot: Boolean = false,
    ): Int = withContext(Dispatchers.IO) {
        val before = _uiState.value
        val revision = ledgerRevision.value
        val batch = prepareBrokerBatch(provider, allowPositionSnapshot, requirePreview = allowPositionSnapshot)
        val current = _uiState.value
        if (container.lockManager.isLocked || before.connectionSessionVersion != current.connectionSessionVersion ||
            (allowPositionSnapshot && (current.snapshotImportPreview != before.snapshotImportPreview || revision != ledgerRevision.value)) ||
            (provider == BrokerProviderId.IBKR_FLEX && before.ibkrTransactions !== current.ibkrTransactions)
        ) throw BrokerApiException("SNAPSHOT_STALE", "Broker data changed during import")
        val res = commitBrokerBatch(batch)
        publishBrokerBatchResult(res, verifiedFill = false)
        res.committed.size
    }

    private suspend fun prepareBrokerBatch(
        provider: BrokerProviderId,
        allowPositionSnapshot: Boolean,
        requirePreview: Boolean = false,
    ): List<Pair<LedgerRepository.BrokerBatchAccountSpec?, RecordEconomicEventInput>> {
        val snapState = _uiState.value
        val accounts: List<BrokerAccountSnapshot> = when (provider) {
            BrokerProviderId.SCHWAB -> snapState.schwabAccounts.filter { it.accountHash.isNotBlank() }
            BrokerProviderId.IBKR_FLEX -> snapState.ibkrFlexAccounts.ifEmpty { listOfNotNull(snapState.ibkrAccount) }
            BrokerProviderId.IBKR_LIVE -> snapState.ibkrLiveAccounts
        }
        if (accounts.isEmpty()) {
            throw BrokerApiException("NO_DATA", "No verified broker account snapshot loaded")
        }
        if (provider == BrokerProviderId.SCHWAB && snapState.schwabTxFetchState == BrokerTxFetchState.FAILED && !allowPositionSnapshot) {
            throw BrokerApiException(
                "TX_FETCH_FAILED",
                "Schwab transaction fetch failed; refusing implicit position-snapshot fallback to prevent double counting",
            )
        }

        val txs = when (provider) {
            BrokerProviderId.SCHWAB -> snapState.schwabTransactions
            BrokerProviderId.IBKR_FLEX -> snapState.ibkrTransactions
            BrokerProviderId.IBKR_LIVE -> emptyList()
        }
        val institutionCode = if (provider == BrokerProviderId.SCHWAB) "schwab" else "ibkr"
        val today = LocalDate.now().toString()
        val batchItems = mutableListOf<Pair<LedgerRepository.BrokerBatchAccountSpec?, RecordEconomicEventInput>>()

        if (txs.isNotEmpty() && !allowPositionSnapshot) {
            val acctByRef = accounts.associateBy { if (provider == BrokerProviderId.SCHWAB) it.accountHash else it.accountId }
            for (tx in txs) {
                val normalizedEventType = normalizeBrokerEventTypeForSchema(tx)
                    ?: throw BrokerApiException(
                        errorCode = "UNSUPPORTED_BROKER_EVENT_TYPE",
                        message = "Unsupported broker transaction type '${tx.eventType}' rejected before ledger commit",
                    )
                val extRef = tx.accountId.trim().ifBlank {
                    val only = accounts.singleOrNull()
                    if (only != null) (if (provider == BrokerProviderId.SCHWAB) only.accountHash else only.accountId) else ""
                }
                if (extRef.isEmpty()) throw BrokerApiException("INVALID_ACCOUNT_ID", "Missing broker account")
                if (tx.provider != provider || extRef !in acctByRef) {
                    throw BrokerApiException("BROKER_ACCOUNT_CONFLICT_LOCKED", "Account absent from statement")
                }
                val snapAcct = acctByRef[extRef]
                val resolvedName = if (tx.symbol != null && tx.assetType != "OPTION") {
                    UsStockNamePolicy.resolveCanonicalDisplayName(
                        symbol = tx.symbol,
                        market = tx.market,
                        nameZh = tx.assetName.orEmpty(),
                        nameEn = tx.assetName.orEmpty(),
                        localeIsZh = false,
                    )
                } else {
                    tx.assetName ?: tx.symbol
                }
                val acctSpec = LedgerRepository.BrokerBatchAccountSpec(
                    institutionCode = institutionCode,
                    externalAccountRef = extRef,
                    preferredName = snapAcct?.accountName.orEmpty(),
                    currency = tx.currency.ifBlank { snapAcct?.currency ?: "USD" },
                )
                batchItems += acctSpec to RecordEconomicEventInput(
                    accountId = "",
                    eventType = normalizedEventType,
                    businessDate = tx.businessDate.ifBlank { today },
                    currency = tx.currency.ifBlank { "USD" },
                    symbol = tx.symbol,
                    market = tx.market.ifBlank { "US" },
                    assetName = resolvedName,
                    assetType = if (tx.assetType.equals("OPTION", ignoreCase = true)) "option" else null,
                    quantityScaled = tx.quantityScaled ?: 0L,
                    unitPriceScaled = tx.unitPriceScaled ?: 0L,
                    grossAmountMinor = tx.grossAmountMinor,
                    feeMinor = tx.feeMinor,
                    taxMinor = tx.taxMinor,
                    note = tx.note,
                    source = "sync",
                    institutionCode = institutionCode,
                    externalAccountRef = extRef,
                    brokerOrderId = tx.externalId.trim().takeIf { it.isNotEmpty() },
                    secondaryBrokerOrderIds = tx.secondaryExternalIds,
                    namespacedBrokerOrderIds = tx.namespacedExternalIds,
                    externalIdAuthoritative = tx.externalIdAuthoritative,
                )
            }
        } else if (allowPositionSnapshot) {
            val deltas = computeSnapshotDeltas(provider)
            if (requirePreview && (deltas.isEmpty() || snapState.snapshotImportPreview != deltas)) {
                throw BrokerApiException("SNAPSHOT_STALE", "Preview expired or belongs to a different broker")
            }
            val deltaByKey = deltas.associateBy { "${it.accountId}|${it.symbol.uppercase()}" }
            for (snap in accounts) {
                val extRef = if (provider == BrokerProviderId.SCHWAB) snap.accountHash else snap.accountId
                if (extRef.isBlank()) continue
                val acctSpec = LedgerRepository.BrokerBatchAccountSpec(
                    institutionCode = institutionCode,
                    externalAccountRef = extRef,
                    preferredName = snap.accountName,
                    currency = snap.currency.ifBlank { "USD" },
                )
                for (pos in snap.positions) {
                    val deltaItem = deltaByKey["$extRef|${pos.symbol.uppercase()}"] ?: continue
                    if (deltaItem.deltaQtyScaled <= 0L) continue
                    val isOption = pos.assetType.equals("OPTION", ignoreCase = true)
                    val resolvedName = if (!isOption && UsStockNamePolicy.isUsMarket(pos.market)) {
                        UsStockNamePolicy.resolveCanonicalUsName(pos.symbol, rawName = pos.assetName)
                    } else {
                        pos.assetName.ifBlank { pos.symbol }
                    }
                    val snapKey = "snap:${provider.name}:$extRef:$today:${pos.symbol.uppercase()}"
                    val grossMinor = MoneyMath.calcGrossMinor(deltaItem.deltaQtyScaled, pos.averagePriceScaled, pos.currency.ifBlank { "USD" })
                    batchItems += acctSpec to RecordEconomicEventInput(
                        accountId = "",
                        eventType = "OPENING_POSITION",
                        businessDate = today,
                        currency = pos.currency.ifBlank { "USD" },
                        symbol = pos.symbol,
                        market = pos.market.ifBlank { "US" },
                        assetName = resolvedName,
                        assetType = if (isOption) "option" else null,
                        quantityScaled = deltaItem.deltaQtyScaled,
                        unitPriceScaled = pos.averagePriceScaled,
                        grossAmountMinor = grossMinor,
                        settleCashAutomatically = false,
                        source = "sync",
                        institutionCode = institutionCode,
                        externalAccountRef = extRef,
                        brokerOrderId = snapKey,
                        brokerChannelKind = if (provider == BrokerProviderId.IBKR_LIVE) "live_fill" else "statement",
                        note = "Snapshot calibration ($today)",
                    )
                }
            }
        }
        return batchItems
    }

    /**
     * Normalizes broker event types strictly against `schema-v1.sql` `CHECK(event_type IN (...))`
     * (P1 #11) so `TAX` -> `DIVIDEND_TAX_ADJUSTMENT`, `TRANSFER` -> `TRANSFER_EXTERNAL`, and truly
     * unsupported types return `null` for clean preflight rejection!
     */
    internal fun normalizeBrokerEventTypeForSchema(tx: BrokerTransactionItem): String? {
        val raw = tx.eventType.trim().uppercase()
        return when (raw) {
            "BUY", "SELL", "DIVIDEND", "INTEREST", "DIVIDEND_TAX_ADJUSTMENT", "DRIP", "FEE", "SPLIT",
            "TRANSFER_INTERNAL", "TRANSFER_EXTERNAL", "OPENING_POSITION", "LEGACY_MATCHED",
            "DEPOSIT", "WITHDRAW", "CONTRIBUTION", "REDEMPTION", "VALUATION",
            "CORPORATE_ACTION", "ADJUSTMENT" -> raw
            "TAX", "WITHHOLDING_TAX", "TAX_WITHHOLDING" -> "DIVIDEND_TAX_ADJUSTMENT"
            "TRANSFER" -> if (tx.symbol != null) "TRANSFER_EXTERNAL" else if (tx.grossAmountMinor < 0L) "WITHDRAW" else "DEPOSIT"
            else -> null
        }
    }

    fun importBrokerSnapshotToLedger(
        provider: BrokerProviderId,
        allowPositionSnapshot: Boolean = false,
    ) {
        if (blockIfDemoMode()) return
        viewModelScope.launch {
            if (_uiState.value.isBusy || container.recoveryGuard.isWriteBlocked) return@launch
            _uiState.update { it.copy(isBusy = true, statusCode = null) }
            try {
                importBrokerSnapshotToLedgerSync(provider, allowPositionSnapshot)
            } catch (ce: CancellationException) {
                throw ce
            } catch (err: Throwable) {
                _uiState.update { it.copy(statusCode = mapBrokerErrorCode(err)) }
            } finally {
                _uiState.update { it.copy(isBusy = false) }
            }
        }
    }

    private fun mapBrokerErrorCode(err: Throwable): String = when (err) {
        is BrokerReadOnlyLockedException -> "ORDER_LIMIT_ZERO_LOCKED"
        is BrokerApiException -> err.errorCode
        is IllegalStateException -> err.message?.takeIf {
            it in setOf("BROKER_IMPORT_CHANNEL_LOCKED", "BROKER_IMPORT_OWNER_LOCKED", "BROKER_IMPORT_FORMAT_MISMATCH",
                "BROKER_ACCOUNT_CONFLICT_LOCKED", "BROKER_BATCH_CONFLICT")
        } ?: "BROKER_REQUEST_FAILED"
        else -> "BROKER_REQUEST_FAILED"
    }

    companion object {
        private const val IBKR_REPLY_TTL_MS = 120_000L
    }
}
