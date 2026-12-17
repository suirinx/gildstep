package io.github.suirinx.gildstep.viewmodel

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import io.github.suirinx.gildstep.broker.AndroidSchwabClient
import io.github.suirinx.gildstep.broker.BrokerAccountSnapshot
import io.github.suirinx.gildstep.broker.BrokerApiException
import io.github.suirinx.gildstep.broker.BrokerConnectionStatus
import io.github.suirinx.gildstep.broker.BrokerExtendedQuote
import io.github.suirinx.gildstep.broker.BrokerOptionChainSnapshot
import io.github.suirinx.gildstep.broker.BrokerOrderDraft
import io.github.suirinx.gildstep.broker.BrokerOrderPreviewResult
import io.github.suirinx.gildstep.broker.BrokerOrderReceipt
import io.github.suirinx.gildstep.broker.BrokerOrderSide
import io.github.suirinx.gildstep.broker.BrokerOrderTif
import io.github.suirinx.gildstep.broker.BrokerOrderType
import io.github.suirinx.gildstep.broker.BrokerPriceHistoryInterval
import io.github.suirinx.gildstep.broker.BrokerPriceHistoryResponse
import io.github.suirinx.gildstep.broker.BrokerProviderId
import io.github.suirinx.gildstep.broker.BrokerReadOnlyLockedException
import io.github.suirinx.gildstep.broker.BrokerTransactionItem
import io.github.suirinx.gildstep.broker.BrokerWorkingOrderItem
import io.github.suirinx.gildstep.broker.IbkrAuthStatus
import io.github.suirinx.gildstep.broker.IbkrLiveConfig
import io.github.suirinx.gildstep.data.repositories.RecordEconomicEventInput
import io.github.suirinx.gildstep.domain.money.InstrumentIdentityResolver
import io.github.suirinx.gildstep.domain.money.MoneyMath
import io.github.suirinx.gildstep.domain.money.MoneyParseResult
import io.github.suirinx.gildstep.domain.money.UsStockNamePolicy
import io.github.suirinx.gildstep.model.AccountType
import io.github.suirinx.gildstep.model.UsMarketDataSource
import java.time.Instant
import java.time.LocalDate
import java.util.UUID
import java.util.concurrent.atomic.AtomicLong
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

enum class BrokerConnectTab {
    SCHWAB,
    IBKR_FLEX,
    LIVE_TRADE,
    QUOTES_AND_OPTIONS,
}

data class BrokerConnectUiState(
    val activeTab: BrokerConnectTab = BrokerConnectTab.SCHWAB,
    val isBusy: Boolean = false,
    val brokerReadOnlyLock: Boolean = true,
    val usMarketDataSource: UsMarketDataSource = UsMarketDataSource.PUBLIC,
    val schwabStatus: BrokerConnectionStatus = BrokerConnectionStatus(BrokerProviderId.SCHWAB, connected = false),
    val ibkrStatus: BrokerConnectionStatus = BrokerConnectionStatus(BrokerProviderId.IBKR_FLEX, connected = false),
    val ibkrLiveStatus: BrokerConnectionStatus = BrokerConnectionStatus(BrokerProviderId.IBKR_LIVE, connected = false),
    val ibkrLiveConfig: IbkrLiveConfig = IbkrLiveConfig(),
    val ibkrLiveConfigLoaded: Boolean = false,
    val probedGatewayCertSha256: String? = null,
    val ibkrLiveAuthStatus: IbkrAuthStatus? = null,
    val schwabAccounts: List<BrokerAccountSnapshot> = emptyList(),
    val schwabWorkingOrders: List<BrokerWorkingOrderItem> = emptyList(),
    val schwabTransactions: List<BrokerTransactionItem> = emptyList(),
    val ibkrAccount: BrokerAccountSnapshot? = null,
    val ibkrTransactions: List<BrokerTransactionItem> = emptyList(),
    val ibkrLiveAccounts: List<BrokerAccountSnapshot> = emptyList(),
    val ibkrLiveWorkingOrders: List<BrokerWorkingOrderItem> = emptyList(),
    val orderDraft: BrokerOrderDraft = BrokerOrderDraft(),
    val orderPreview: BrokerOrderPreviewResult? = null,
    val lastOrderReceipt: BrokerOrderReceipt? = null,
    val pendingIbkrReplyReceipt: BrokerOrderReceipt? = null,
    val quoteQuerySymbol: String = "NVDA",
    val selectedInterval: BrokerPriceHistoryInterval = BrokerPriceHistoryInterval.D1,
    val extendedQuote: BrokerExtendedQuote? = null,
    val priceHistory: BrokerPriceHistoryResponse? = null,
    val optionChain: BrokerOptionChainSnapshot? = null,
    val statusCode: String? = null,
    val importedCount: Int = 0,
)

/**
 * Task-scoped ViewModel for Native Android Broker Connections (T25 `1 + 2` Hybrid Architecture):
 * - Charles Schwab Official OAuth 2.0 Trader & Market Data API (`Order Limit = 0` read-only lock by default)
 * - Interactive Brokers Official Flex Web Service (2-step SendRequest -> GetStatement with 1019 retry)
 * - Live Extended Quotes, 1/5/15/30m & D/W/M K-Lines, Option Chain Greeks, and 1-tap Atomic Reconcile-Import.
 */
class BrokerConnectViewModel(
    private val container: GildstepAppContainer,
) : ViewModel() {

    private val _uiState = MutableStateFlow(BrokerConnectUiState())
    val uiState: StateFlow<BrokerConnectUiState> = _uiState.asStateFlow()
    private val previewRequestVersion = AtomicLong(0L)
    private var activeSensitiveJob: Job? = null

    init {
        refreshConnectionStatuses()
        viewModelScope.launch {
            container.preferencesRepo.preferences.collectLatest { prefs ->
                _uiState.update { cur ->
                    val lockChanged = cur.brokerReadOnlyLock != prefs.brokerReadOnlyLock
                    cur.copy(
                        brokerReadOnlyLock = prefs.brokerReadOnlyLock,
                        usMarketDataSource = prefs.usMarketDataSource,
                        orderPreview = if (lockChanged) null else cur.orderPreview,
                        pendingIbkrReplyReceipt = if (lockChanged) null else cur.pendingIbkrReplyReceipt,
                    )
                }
            }
        }
    }

    /**
     * Called when the app transitions to locked state: revokes live order previews,
     * pending IBKR risk-reply dialogs, and cancels in-flight sensitive jobs (P1-7).
     */
    fun revokeSensitiveStateOnLock() {
        previewRequestVersion.incrementAndGet()
        activeSensitiveJob?.cancel()
        activeSensitiveJob = null
        _uiState.update {
            it.copy(
                isBusy = false,
                orderPreview = null,
                pendingIbkrReplyReceipt = null,
                probedGatewayCertSha256 = null,
            )
        }
    }

    fun selectTab(tab: BrokerConnectTab) {
        _uiState.update { it.copy(activeTab = tab) }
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
            _uiState.update {
                it.copy(
                    schwabStatus = statuses[0],
                    ibkrStatus = statuses[1],
                    ibkrLiveStatus = statuses[2],
                    ibkrLiveConfig = ibkrCfg,
                    ibkrLiveConfigLoaded = true,
                )
            }
        }
    }

    fun toggleReadOnlyLock(locked: Boolean) {
        previewRequestVersion.incrementAndGet()
        viewModelScope.launch {
            if (container.recoveryGuard.isWriteBlocked) return@launch
            container.preferencesRepo.update { it.copy(brokerReadOnlyLock = locked) }
            container.notifyPreferencesChanged()
            // P0-9: Immediately revoke any prior order preview & pending IBKR reply on ANY lock state transition
            _uiState.update {
                it.copy(
                    brokerReadOnlyLock = locked,
                    orderPreview = null,
                    pendingIbkrReplyReceipt = null,
                    statusCode = if (locked) "READ_ONLY_LOCK_ON" else "READ_ONLY_LOCK_OFF",
                )
            }
        }
    }

    fun probeIbkrGatewayCertSha256(gatewayUrl: String) {
        activeSensitiveJob?.cancel()
        activeSensitiveJob = viewModelScope.launch {
            if (_uiState.value.isBusy) return@launch
            _uiState.update { it.copy(isBusy = true, probedGatewayCertSha256 = null, statusCode = null) }
            runCatching {
                withContext(Dispatchers.IO) {
                    container.androidIbkrLiveClient.probeGatewayCertificateSha256(gatewayUrl)
                }
            }.onSuccess { sha256 ->
                _uiState.update {
                    it.copy(
                        isBusy = false,
                        probedGatewayCertSha256 = sha256,
                        statusCode = "IBKR_GATEWAY_CERT_PROBED",
                    )
                }
            }.onFailure { err ->
                _uiState.update { it.copy(isBusy = false, statusCode = mapBrokerErrorCode(err)) }
            }
        }
    }

    fun saveIbkrLiveConfig(config: IbkrLiveConfig, privateKeyPem: String? = null) {
        viewModelScope.launch {
            if (_uiState.value.isBusy) return@launch
            _uiState.update { it.copy(isBusy = true, statusCode = null) }
            runCatching {
                withContext(Dispatchers.IO) {
                    container.androidIbkrLiveClient.saveConfig(config, privateKeyPem)
                    container.androidIbkrLiveClient.getConnectionStatus() to container.androidIbkrLiveClient.loadConfig()
                }
            }.onSuccess { (status, savedCfg) ->
                _uiState.update {
                    it.copy(
                        isBusy = false,
                        ibkrLiveStatus = status,
                        ibkrLiveConfig = savedCfg,
                        statusCode = "IBKR_LIVE_CONFIG_SAVED",
                    )
                }
            }.onFailure { err ->
                _uiState.update { it.copy(isBusy = false, statusCode = mapBrokerErrorCode(err)) }
            }
        }
    }

    fun testIbkrLiveConnection() {
        viewModelScope.launch {
            if (_uiState.value.isBusy) return@launch
            _uiState.update { it.copy(isBusy = true, statusCode = null) }
            runCatching {
                withContext(Dispatchers.IO) {
                    val auth = container.androidIbkrLiveClient.checkAuthStatus()
                    if (auth.authenticated) {
                        container.androidIbkrLiveClient.tickle()
                    }
                    auth
                }
            }.onSuccess { auth ->
                _uiState.update {
                    it.copy(
                        isBusy = false,
                        ibkrLiveAuthStatus = auth,
                        ibkrLiveStatus = container.androidIbkrLiveClient.getConnectionStatus(),
                        statusCode = if (auth.authenticated) "IBKR_LIVE_AUTH_OK" else "IBKR_AUTH_REQUIRED",
                    )
                }
            }.onFailure { err ->
                _uiState.update { it.copy(isBusy = false, statusCode = mapBrokerErrorCode(err)) }
            }
        }
    }

    fun refreshIbkrLiveAccountsAndOrders() {
        viewModelScope.launch {
            if (_uiState.value.isBusy) return@launch
            _uiState.update { it.copy(isBusy = true, statusCode = null) }
            runCatching {
                withContext(Dispatchers.IO) {
                    val accounts = container.androidIbkrLiveClient.fetchAccountsAndPositions()
                    val orders = runCatching { container.androidIbkrLiveClient.fetchLiveOrders() }.getOrDefault(emptyList())
                    accounts to orders
                }
            }.onSuccess { (accounts, orders) ->
                _uiState.update { cur ->
                    val defaultAcct = cur.orderDraft.accountId.ifBlank { accounts.firstOrNull()?.accountId.orEmpty() }
                    cur.copy(
                        isBusy = false,
                        ibkrLiveStatus = container.androidIbkrLiveClient.getConnectionStatus(),
                        ibkrLiveAccounts = accounts,
                        ibkrLiveWorkingOrders = orders,
                        orderDraft = if (cur.orderDraft.provider == BrokerProviderId.IBKR_LIVE) {
                            cur.orderDraft.copy(accountId = defaultAcct)
                        } else {
                            cur.orderDraft
                        },
                        statusCode = "IBKR_LIVE_SYNCED",
                    )
                }
            }.onFailure { err ->
                _uiState.update { it.copy(isBusy = false, statusCode = mapBrokerErrorCode(err)) }
            }
        }
    }

    fun disconnectIbkrLive() {
        viewModelScope.launch {
            withContext(Dispatchers.IO) { container.androidIbkrLiveClient.disconnect() }
            _uiState.update {
                it.copy(
                    ibkrLiveStatus = BrokerConnectionStatus(BrokerProviderId.IBKR_LIVE, connected = false),
                    ibkrLiveConfig = IbkrLiveConfig(),
                    ibkrLiveAuthStatus = null,
                    ibkrLiveAccounts = emptyList(),
                    ibkrLiveWorkingOrders = emptyList(),
                    pendingIbkrReplyReceipt = null,
                    statusCode = "IBKR_LIVE_DISCONNECTED",
                )
            }
        }
    }

    fun updateOrderDraft(transform: (BrokerOrderDraft) -> BrokerOrderDraft) {
        previewRequestVersion.incrementAndGet()
        _uiState.update { cur ->
            val nextDraft = transform(cur.orderDraft)
            cur.copy(
                orderDraft = nextDraft,
                orderPreview = null,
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
        val cleanSym = UsStockNamePolicy.normalizeUsSymbol(symbol)
        _uiState.update { cur ->
            val targetProvider = provider ?: when {
                cur.schwabStatus.connected -> BrokerProviderId.SCHWAB
                cur.ibkrLiveStatus.connected -> BrokerProviderId.IBKR_LIVE
                else -> cur.orderDraft.provider.takeIf { it != BrokerProviderId.IBKR_FLEX } ?: BrokerProviderId.SCHWAB
            }
            val defaultAcct = when (targetProvider) {
                BrokerProviderId.SCHWAB -> cur.schwabAccounts.firstOrNull { it.accountHash.isNotBlank() }?.accountHash.orEmpty()
                BrokerProviderId.IBKR_LIVE -> cur.ibkrLiveAccounts.firstOrNull()?.accountId
                    ?: cur.ibkrLiveConfig.accountId
                BrokerProviderId.IBKR_FLEX -> ""
            }
            cur.copy(
                activeTab = BrokerConnectTab.LIVE_TRADE,
                quoteQuerySymbol = cleanSym.ifBlank { cur.quoteQuerySymbol },
                orderDraft = cur.orderDraft.copy(
                    provider = targetProvider,
                    accountId = defaultAcct.ifBlank { cur.orderDraft.accountId },
                    symbol = cleanSym,
                    side = side,
                ),
                orderPreview = null,
                statusCode = null,
            )
        }
    }

    fun previewLiveOrder() {
        val snap = _uiState.value
        val draft = snap.orderDraft
        val cleanSym = draft.symbol.trim().uppercase()
        if (cleanSym.isEmpty() || draft.quantityDecimal.trim().isEmpty()) {
            _uiState.update { it.copy(statusCode = "INVALID_ORDER") }
            return
        }
        val effectiveAcct = draft.accountId.trim().ifBlank {
            when (draft.provider) {
                BrokerProviderId.SCHWAB -> snap.schwabAccounts.firstOrNull { it.accountHash.isNotBlank() }?.accountHash.orEmpty()
                BrokerProviderId.IBKR_LIVE -> snap.ibkrLiveAccounts.firstOrNull()?.accountId
                    ?: snap.ibkrLiveConfig.accountId
                BrokerProviderId.IBKR_FLEX -> ""
            }
        }
        if (effectiveAcct.isEmpty()) {
            _uiState.update { it.copy(statusCode = "MISSING_BROKER_ACCOUNT") }
            return
        }
        val resolvedDraft = draft.copy(accountId = effectiveAcct, symbol = cleanSym)
        val reqVersion = previewRequestVersion.incrementAndGet()
        activeSensitiveJob?.cancel()
        activeSensitiveJob = viewModelScope.launch {
            _uiState.update { it.copy(isBusy = true, orderDraft = resolvedDraft, orderPreview = null, statusCode = null) }
            runCatching {
                withContext(Dispatchers.IO) {
                    when (resolvedDraft.provider) {
                        BrokerProviderId.SCHWAB -> container.schwabClient.previewOrder(effectiveAcct, resolvedDraft)
                        BrokerProviderId.IBKR_LIVE -> container.androidIbkrLiveClient.previewOrderWhatIf(effectiveAcct, resolvedDraft)
                        BrokerProviderId.IBKR_FLEX -> throw BrokerApiException("READ_ONLY_PROVIDER", "Flex Web Service is read-only")
                    }
                }
            }.onSuccess { preview ->
                // P0-8: Ignore stale async preview responses superseded by newer edits/requests
                if (previewRequestVersion.get() != reqVersion) return@onSuccess
                val stamped = preview.copy(previewVersion = reqVersion)
                _uiState.update { cur ->
                    cur.copy(
                        isBusy = false,
                        orderDraft = stamped.frozenDraft ?: cur.orderDraft,
                        orderPreview = stamped,
                        statusCode = if (stamped.canSubmit && !stamped.hasBlockingError) "ORDER_PREVIEW_READY" else "ORDER_PREVIEW_BLOCKED",
                    )
                }
            }.onFailure { err ->
                if (previewRequestVersion.get() != reqVersion) return@onFailure
                _uiState.update { it.copy(isBusy = false, statusCode = mapBrokerErrorCode(err)) }
            }
        }
    }

    fun submitLiveOrder() {
        val snap = _uiState.value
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
        val frozen = preview.frozenDraft
        if (frozen == null || frozen != snap.orderDraft) {
            _uiState.update { it.copy(orderPreview = null, statusCode = "ORDER_PREVIEW_STALE") }
            return
        }
        // P0-8: Atomically revoke preview before submitting strictly with frozenDraft + frozen resolvedConid
        previewRequestVersion.incrementAndGet()
        activeSensitiveJob = viewModelScope.launch {
            if (_uiState.value.isBusy) return@launch
            _uiState.update { it.copy(isBusy = true, orderPreview = null, statusCode = null) }
            runCatching {
                withContext(Dispatchers.IO) {
                    when (frozen.provider) {
                        BrokerProviderId.SCHWAB -> container.schwabClient.placeOrder(frozen.accountId, frozen)
                        BrokerProviderId.IBKR_LIVE -> container.androidIbkrLiveClient.placeOrder(
                            accountId = frozen.accountId,
                            draft = frozen,
                            frozenConid = preview.resolvedConid,
                        )
                        BrokerProviderId.IBKR_FLEX -> throw BrokerApiException("READ_ONLY_PROVIDER", "Flex Web Service is read-only")
                    }
                }
            }.onSuccess { receipt ->
                _uiState.update {
                    it.copy(
                        isBusy = false,
                        lastOrderReceipt = if (receipt.replyId == null) receipt else it.lastOrderReceipt,
                        pendingIbkrReplyReceipt = if (receipt.replyId != null) receipt else null,
                        orderPreview = null,
                        statusCode = when {
                            receipt.replyId != null -> "IBKR_REPLY_REQUIRED"
                            receipt.status == "UNVERIFIED_RECONCILE_REQUIRED" -> "UNVERIFIED_RECONCILE_REQUIRED"
                            else -> "ORDER_SUBMITTED"
                        },
                    )
                }
                if (receipt.replyId == null) {
                    if (frozen.provider == BrokerProviderId.SCHWAB) refreshSchwabAccountsAndOrders()
                    else if (frozen.provider == BrokerProviderId.IBKR_LIVE) refreshIbkrLiveAccountsAndOrders()
                }
            }.onFailure { err ->
                _uiState.update { it.copy(isBusy = false, statusCode = mapBrokerErrorCode(err)) }
            }
        }
    }

    fun confirmIbkrOrderReply(replyId: String) {
        val snap = _uiState.value
        if (snap.brokerReadOnlyLock) {
            _uiState.update { it.copy(statusCode = "ORDER_LIMIT_ZERO_LOCKED") }
            return
        }
        viewModelScope.launch {
            if (_uiState.value.isBusy) return@launch
            _uiState.update { it.copy(isBusy = true, statusCode = null) }
            runCatching {
                withContext(Dispatchers.IO) {
                    container.androidIbkrLiveClient.confirmOrderReply(
                        replyId = replyId,
                        accountId = snap.orderDraft.accountId,
                        draft = snap.orderDraft,
                    )
                }
            }.onSuccess { receipt ->
                _uiState.update {
                    it.copy(
                        isBusy = false,
                        lastOrderReceipt = if (receipt.replyId == null) receipt else it.lastOrderReceipt,
                        pendingIbkrReplyReceipt = if (receipt.replyId != null) receipt else null,
                        statusCode = if (receipt.replyId != null) "IBKR_REPLY_REQUIRED" else "ORDER_SUBMITTED",
                    )
                }
                if (receipt.replyId == null) {
                    refreshIbkrLiveAccountsAndOrders()
                }
            }.onFailure { err ->
                _uiState.update { it.copy(isBusy = false, statusCode = mapBrokerErrorCode(err)) }
            }
        }
    }

    fun dismissPendingIbkrReply() {
        _uiState.update { it.copy(pendingIbkrReplyReceipt = null) }
    }

    fun cancelLiveOrder(provider: BrokerProviderId, accountId: String, orderId: String) {
        if (_uiState.value.brokerReadOnlyLock) {
            _uiState.update { it.copy(statusCode = "ORDER_LIMIT_ZERO_LOCKED") }
            return
        }
        viewModelScope.launch {
            if (_uiState.value.isBusy) return@launch
            _uiState.update { it.copy(isBusy = true, statusCode = null) }
            runCatching {
                withContext(Dispatchers.IO) {
                    when (provider) {
                        BrokerProviderId.SCHWAB -> container.schwabClient.cancelOrder(accountId, orderId)
                        BrokerProviderId.IBKR_LIVE -> container.androidIbkrLiveClient.cancelOrder(accountId, orderId)
                        BrokerProviderId.IBKR_FLEX -> throw BrokerApiException("READ_ONLY_PROVIDER", "Flex Web Service is read-only")
                    }
                }
            }.onSuccess {
                _uiState.update { it.copy(isBusy = false, statusCode = "ORDER_CANCELLED") }
                if (provider == BrokerProviderId.SCHWAB) refreshSchwabAccountsAndOrders()
                else if (provider == BrokerProviderId.IBKR_LIVE) refreshIbkrLiveAccountsAndOrders()
            }.onFailure { err ->
                _uiState.update { it.copy(isBusy = false, statusCode = mapBrokerErrorCode(err)) }
            }
        }
    }

    fun replaceSchwabOrder(accountHash: String, orderId: String, draft: BrokerOrderDraft) {
        if (_uiState.value.brokerReadOnlyLock) {
            _uiState.update { it.copy(statusCode = "ORDER_LIMIT_ZERO_LOCKED") }
            return
        }
        viewModelScope.launch {
            if (_uiState.value.isBusy) return@launch
            _uiState.update { it.copy(isBusy = true, statusCode = null) }
            runCatching {
                withContext(Dispatchers.IO) {
                    container.schwabClient.replaceOrder(accountHash, orderId, draft)
                }
            }.onSuccess { receipt ->
                _uiState.update {
                    it.copy(
                        isBusy = false,
                        lastOrderReceipt = receipt,
                        statusCode = "ORDER_REPLACED",
                    )
                }
                refreshSchwabAccountsAndOrders()
            }.onFailure { err ->
                _uiState.update { it.copy(isBusy = false, statusCode = mapBrokerErrorCode(err)) }
            }
        }
    }

    private fun hasActiveBrokerOrderInDb(institutionCode: String, brokerOrderId: String): Boolean {
        val cleanId = brokerOrderId.trim()
        if (cleanId.isEmpty()) return false
        val db = container.ledgerDbHelper.readableDatabase
        return db.rawQuery(
            "SELECT 1 FROM ledger_events WHERE institution_code = ? AND broker_order_id = ? AND materialized_status = 'active' LIMIT 1",
            arrayOf(institutionCode, cleanId),
        ).use { c -> c.moveToFirst() }
    }

    internal suspend fun recordExecutedOrderToLedgerSync(
        receipt: BrokerOrderReceipt,
        fillPriceDecimal: String,
    ): Boolean = withContext(Dispatchers.IO) {
        val qtyScaled = when (val r = MoneyMath.parseScaledQty(receipt.quantityDecimal)) {
            is MoneyParseResult.Ok -> r.value
            is MoneyParseResult.Err -> throw BrokerApiException("INVALID_ORDER", "Invalid quantity")
        }
        val priceScaled = when (val r = MoneyMath.parseScaledPrice(fillPriceDecimal)) {
            is MoneyParseResult.Ok -> r.value
            is MoneyParseResult.Err -> throw BrokerApiException("INVALID_ORDER", "Invalid fill price")
        }
        val institutionCode = if (receipt.provider == BrokerProviderId.SCHWAB) "schwab" else "ibkr"
        val cleanOrderId = receipt.orderId.trim()
        if (cleanOrderId.isNotEmpty() && hasActiveBrokerOrderInDb(institutionCode, cleanOrderId)) {
            return@withContext false
        }
        val grossMinor = MoneyMath.calcGrossMinor(qtyScaled, priceScaled, "USD")
        val institutionLabel = if (receipt.provider == BrokerProviderId.SCHWAB) "Charles Schwab" else "Interactive Brokers"
        val extRef = receipt.accountId.trim()
        val extRefTag = if (extRef.isNotEmpty()) "externalAccountRef:$extRef" else ""
        val existingAccounts = container.accountRepo.listAccounts(includeArchived = false)
        // Match local account by externalAccountRef first, then by institution label
        val targetAccount = (if (extRefTag.isNotEmpty()) {
            existingAccounts.firstOrNull {
                it.notes?.contains(extRefTag, ignoreCase = true) == true ||
                    it.name.contains(extRef, ignoreCase = true)
            }
        } else null) ?: existingAccounts.firstOrNull {
            it.institution.equals(institutionLabel, ignoreCase = true) ||
                it.name.contains(institutionLabel, ignoreCase = true)
        } ?: container.accountRepo.createAccount(
            name = institutionLabel,
            accountType = AccountType.BROKER,
            defaultCurrency = "USD",
            institution = institutionLabel,
            notes = extRefTag.ifBlank { null },
        )
        // CRITICAL SQLITE FIX: schema-v1.sql CHECK(source IN ('manual','csv','ocr','nl','repayment','sync','system'))
        container.ledgerRepo.writeOperationAndProject(
            RecordEconomicEventInput(
                accountId = targetAccount.id,
                eventType = receipt.side.name,
                businessDate = LocalDate.now().toString(),
                currency = "USD",
                symbol = receipt.symbol,
                market = "US",
                assetName = UsStockNamePolicy.resolveCanonicalUsName(receipt.symbol, rawName = receipt.symbol),
                quantityScaled = qtyScaled,
                unitPriceScaled = priceScaled,
                grossAmountMinor = grossMinor,
                note = "Live order #${cleanOrderId.ifBlank { "unverified" }}",
                source = "sync",
                institutionCode = institutionCode,
                externalAccountRef = extRef.ifBlank { null },
                brokerOrderId = cleanOrderId.ifBlank { null },
            ),
        )
        true
    }

    fun recordExecutedOrderToLedger(receipt: BrokerOrderReceipt, fillPriceDecimal: String) {
        viewModelScope.launch {
            if (_uiState.value.isBusy || container.recoveryGuard.isWriteBlocked) return@launch
            _uiState.update { it.copy(isBusy = true, statusCode = null) }
            runCatching {
                recordExecutedOrderToLedgerSync(receipt, fillPriceDecimal)
            }.onSuccess { inserted ->
                _uiState.update {
                    it.copy(
                        isBusy = false,
                        importedCount = if (inserted) 1 else 0,
                        statusCode = if (inserted) "ORDER_BOOKED_TO_LEDGER" else "ORDER_ALREADY_BOOKED",
                    )
                }
            }.onFailure { err ->
                _uiState.update { it.copy(isBusy = false, statusCode = mapBrokerErrorCode(err)) }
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
        viewModelScope.launch {
            if (clientId.isBlank() || clientSecret.isBlank()) {
                _uiState.update { it.copy(statusCode = "MISSING_CREDENTIALS") }
                return@launch
            }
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
        viewModelScope.launch {
            if (_uiState.value.isBusy) return@launch
            _uiState.update { it.copy(isBusy = true, statusCode = null) }
            runCatching {
                withContext(Dispatchers.IO) {
                    val trimmed = rawCallbackOrCode.trim()
                    val code = if (trimmed.contains("://")) {
                        container.schwabClient.extractAuthCodeFromCallback(trimmed, requireStateMatch = true)
                            ?: throw BrokerApiException("INVALID_CALLBACK", "Invalid Schwab callback URI or missing code")
                    } else {
                        trimmed.takeIf { it.length >= 6 }
                            ?: throw BrokerApiException("INVALID_CALLBACK", "Authorization code missing")
                    }
                    val status = container.schwabClient.exchangeAuthorizationCode(code, AndroidSchwabClient.DEFAULT_REDIRECT_URI)
                    // P0-6: Immediately map accountNumber -> hashValue after OAuth completion
                    runCatching { container.schwabClient.fetchAccountNumbers() }
                    status
                }
            }.onSuccess { status ->
                _uiState.update {
                    it.copy(
                        isBusy = false,
                        schwabStatus = status,
                        statusCode = "SCHWAB_CONNECTED",
                    )
                }
                refreshSchwabAccountsAndOrders()
            }.onFailure { err ->
                _uiState.update {
                    it.copy(
                        isBusy = false,
                        statusCode = mapBrokerErrorCode(err),
                    )
                }
            }
        }
    }

    fun disconnectSchwab() {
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
                    statusCode = "SCHWAB_DISCONNECTED",
                )
            }
        }
    }

    fun refreshSchwabAccountsAndOrders() {
        viewModelScope.launch {
            if (_uiState.value.isBusy) return@launch
            _uiState.update { it.copy(isBusy = true, statusCode = null) }
            runCatching {
                withContext(Dispatchers.IO) {
                    // P0-6: Always fetch accountNumbers BEFORE accounts+positions for per-account hash isolation
                    container.schwabClient.fetchAccountNumbers()
                    val accounts = container.schwabClient.fetchAccountsWithPositions()
                    val firstHash = accounts.firstOrNull { it.accountHash.isNotBlank() }?.accountHash.orEmpty()
                    val today = LocalDate.now()
                    val startDate = today.minusDays(60).toString()
                    val endDate = today.toString()
                    val orders = if (firstHash.isNotBlank()) {
                        runCatching {
                            container.schwabClient.fetchWorkingOrders(firstHash, "${startDate}T00:00:00.000Z", "${endDate}T23:59:59.000Z")
                        }.getOrDefault(emptyList())
                    } else emptyList()
                    val txs = if (firstHash.isNotBlank()) {
                        runCatching {
                            container.schwabClient.fetchTransactions(firstHash, "${startDate}T00:00:00.000Z", "${endDate}T23:59:59.000Z")
                        }.getOrDefault(emptyList())
                    } else emptyList()
                    Triple(accounts, orders, txs)
                }
            }.onSuccess { (accounts, orders, txs) ->
                _uiState.update {
                    it.copy(
                        isBusy = false,
                        schwabStatus = container.schwabClient.getConnectionStatus(),
                        schwabAccounts = accounts,
                        schwabWorkingOrders = orders,
                        schwabTransactions = txs,
                        statusCode = "SCHWAB_SYNCED",
                    )
                }
            }.onFailure { err ->
                _uiState.update {
                    it.copy(
                        isBusy = false,
                        statusCode = mapBrokerErrorCode(err),
                    )
                }
            }
        }
    }

    fun loadSchwabMarketData(
        symbol: String = _uiState.value.quoteQuerySymbol,
        interval: BrokerPriceHistoryInterval = _uiState.value.selectedInterval,
    ) {
        val norm = UsStockNamePolicy.normalizeUsSymbol(symbol)
        if (norm.isBlank()) return
        _uiState.update { it.copy(quoteQuerySymbol = norm, selectedInterval = interval) }
        viewModelScope.launch {
            if (_uiState.value.isBusy) return@launch
            _uiState.update { it.copy(isBusy = true, statusCode = null) }
            runCatching {
                withContext(Dispatchers.IO) {
                    if (container.schwabClient.isReadyForQuotes()) {
                        val quote = runCatching { container.schwabClient.fetchExtendedQuotes(listOf(norm))[norm] }.getOrNull()
                        val history = runCatching { container.schwabClient.fetchPriceHistory(norm, interval) }.getOrNull()
                        val chain = runCatching { container.schwabClient.fetchOptionChain(norm, strikeCount = 6) }.getOrNull()
                        if (quote != null) {
                            return@withContext Triple(quote, history, chain)
                        }
                    }
                    // P1-7: Fallback to public MarketQuoteService when Schwab is not connected
                    val identity = InstrumentIdentityResolver.resolve(
                        symbol = norm,
                        market = "US",
                        currencyOverride = "USD",
                    )
                    val pubQuote = container.marketQuoteService.fetchQuote(identity)
                        ?: throw BrokerApiException("QUOTE_UNAVAILABLE", "No live quote available for $norm")
                    val adapted = BrokerExtendedQuote(
                        symbol = norm,
                        assetName = UsStockNamePolicy.resolveCanonicalUsName(norm, rawName = norm),
                        currency = pubQuote.currency,
                        lastPriceScaled = pubQuote.priceScaled,
                        prevCloseScaled = pubQuote.prevCloseScaled,
                        marketTradeDate = pubQuote.marketTradeDate.ifBlank { LocalDate.now().toString() },
                        fetchedAtUtc = pubQuote.observedAt?.ifBlank { Instant.now().toString() } ?: Instant.now().toString(),
                    )
                    Triple(adapted, null, null)
                }
            }.onSuccess { (quote, history, chain) ->
                _uiState.update {
                    it.copy(
                        isBusy = false,
                        extendedQuote = quote,
                        priceHistory = history,
                        optionChain = chain,
                        statusCode = "MARKET_DATA_LOADED",
                    )
                }
            }.onFailure { err ->
                _uiState.update {
                    it.copy(
                        isBusy = false,
                        statusCode = mapBrokerErrorCode(err),
                    )
                }
            }
        }
    }

    fun saveAndFetchIbkrFlex(flexToken: String, queryId: String) {
        viewModelScope.launch {
            if (_uiState.value.isBusy) return@launch
            if (flexToken.isBlank() || queryId.isBlank()) {
                _uiState.update { it.copy(statusCode = "MISSING_CREDENTIALS") }
                return@launch
            }
            _uiState.update { it.copy(isBusy = true, statusCode = null) }
            runCatching {
                withContext(Dispatchers.IO) {
                    container.ibkrFlexClient.saveFlexCredentials(flexToken.trim(), queryId.trim())
                    container.ibkrFlexClient.fetchStatement()
                }
            }.onSuccess { result ->
                _uiState.update {
                    it.copy(
                        isBusy = false,
                        ibkrStatus = container.ibkrFlexClient.getConnectionStatus(),
                        ibkrAccount = result.account,
                        ibkrTransactions = result.transactions,
                        statusCode = "IBKR_FLEX_LOADED",
                    )
                }
            }.onFailure { err ->
                _uiState.update {
                    it.copy(
                        isBusy = false,
                        statusCode = mapBrokerErrorCode(err),
                    )
                }
            }
        }
    }

    fun refreshIbkrFlex() {
        viewModelScope.launch {
            if (_uiState.value.isBusy) return@launch
            _uiState.update { it.copy(isBusy = true, statusCode = null) }
            runCatching {
                withContext(Dispatchers.IO) { container.ibkrFlexClient.fetchStatement() }
            }.onSuccess { result ->
                _uiState.update {
                    it.copy(
                        isBusy = false,
                        ibkrStatus = container.ibkrFlexClient.getConnectionStatus(),
                        ibkrAccount = result.account,
                        ibkrTransactions = result.transactions,
                        statusCode = "IBKR_FLEX_LOADED",
                    )
                }
            }.onFailure { err ->
                _uiState.update {
                    it.copy(
                        isBusy = false,
                        statusCode = mapBrokerErrorCode(err),
                    )
                }
            }
        }
    }

    fun disconnectIbkrFlex() {
        viewModelScope.launch {
            withContext(Dispatchers.IO) { container.ibkrFlexClient.disconnect() }
            _uiState.update {
                it.copy(
                    ibkrStatus = BrokerConnectionStatus(BrokerProviderId.IBKR_FLEX, connected = false),
                    ibkrAccount = null,
                    ibkrTransactions = emptyList(),
                    statusCode = "IBKR_DISCONNECTED",
                )
            }
        }
    }

    /**
     * 1-tap atomic reconcile-import of fetched Schwab or IBKR Flex positions & transactions
     * directly into the local SQLite ledger (creating the broker account if absent).
     */
    fun importBrokerSnapshotToLedger(provider: BrokerProviderId) {
        viewModelScope.launch {
            if (_uiState.value.isBusy || container.recoveryGuard.isWriteBlocked) return@launch
            _uiState.update { it.copy(isBusy = true, statusCode = null) }
            runCatching {
                withContext(Dispatchers.IO) {
                    val snapshot = when (provider) {
                        BrokerProviderId.SCHWAB -> _uiState.value.schwabAccounts.firstOrNull()
                        BrokerProviderId.IBKR_FLEX -> _uiState.value.ibkrAccount
                        BrokerProviderId.IBKR_LIVE -> _uiState.value.ibkrLiveAccounts.firstOrNull()
                    } ?: throw BrokerApiException("NO_DATA", "No broker snapshot loaded")

                    val txs = when (provider) {
                        BrokerProviderId.SCHWAB -> _uiState.value.schwabTransactions
                        BrokerProviderId.IBKR_FLEX -> _uiState.value.ibkrTransactions
                        BrokerProviderId.IBKR_LIVE -> emptyList()
                    }

                    val existingAccounts = container.accountRepo.listAccounts(includeArchived = false)
                    val institutionLabel = if (provider == BrokerProviderId.SCHWAB) "Charles Schwab" else "Interactive Brokers"
                    val institutionCode = if (provider == BrokerProviderId.SCHWAB) "schwab" else "ibkr"
                    val extRef = snapshot.accountId.trim()
                    val extRefTag = if (extRef.isNotEmpty()) "externalAccountRef:$extRef" else ""
                    val targetAccount = (if (extRefTag.isNotEmpty()) {
                        existingAccounts.firstOrNull {
                            it.notes?.contains(extRefTag, ignoreCase = true) == true ||
                                it.name.equals(snapshot.accountName, ignoreCase = true)
                        }
                    } else null) ?: existingAccounts.firstOrNull {
                        it.name.equals(snapshot.accountName, ignoreCase = true) ||
                            it.institution.equals(institutionLabel, ignoreCase = true)
                    } ?: container.accountRepo.createAccount(
                        name = snapshot.accountName.ifBlank { institutionLabel },
                        accountType = AccountType.BROKER,
                        defaultCurrency = snapshot.currency.ifBlank { "USD" },
                        institution = institutionLabel,
                        notes = extRefTag.ifBlank { null },
                    )

                    val today = LocalDate.now().toString()
                    var count = 0
                    if (txs.isNotEmpty()) {
                        for (tx in txs) {
                            val extId = tx.externalId.trim()
                            if (extId.isNotEmpty() && hasActiveBrokerOrderInDb(institutionCode, extId)) {
                                continue
                            }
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
                            container.ledgerRepo.writeOperationAndProject(
                                RecordEconomicEventInput(
                                    accountId = targetAccount.id,
                                    eventType = tx.eventType,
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
                                    externalAccountRef = extRef.ifBlank { null },
                                    brokerOrderId = extId.ifBlank { null },
                                ),
                            )
                            count += 1
                        }
                    } else {
                        for (pos in snapshot.positions) {
                            if (pos.quantityScaled == 0L) continue
                            val isOption = pos.assetType.equals("OPTION", ignoreCase = true)
                            val resolvedName = if (!isOption && UsStockNamePolicy.isUsMarket(pos.market)) {
                                UsStockNamePolicy.resolveCanonicalUsName(pos.symbol, rawName = pos.assetName)
                            } else {
                                pos.assetName.ifBlank { pos.symbol }
                            }
                            container.ledgerRepo.writeOperationAndProject(
                                RecordEconomicEventInput(
                                    accountId = targetAccount.id,
                                    eventType = "OPENING_POSITION",
                                    businessDate = today,
                                    currency = pos.currency.ifBlank { "USD" },
                                    symbol = pos.symbol,
                                    market = pos.market.ifBlank { "US" },
                                    assetName = resolvedName,
                                    assetType = if (isOption) "option" else null,
                                    quantityScaled = pos.quantityScaled,
                                    unitPriceScaled = pos.averagePriceScaled,
                                    grossAmountMinor = pos.marketValueMinor ?: 0L,
                                    settleCashAutomatically = false,
                                    source = "sync",
                                    institutionCode = institutionCode,
                                    externalAccountRef = extRef.ifBlank { null },
                                ),
                            )
                            count += 1
                        }
                    }
                    count
                }
            }.onSuccess { imported ->
                _uiState.update {
                    it.copy(
                        isBusy = false,
                        importedCount = imported,
                        statusCode = "IMPORT_OK",
                    )
                }
            }.onFailure { err ->
                _uiState.update {
                    it.copy(
                        isBusy = false,
                        statusCode = mapBrokerErrorCode(err),
                    )
                }
            }
        }
    }

    private fun mapBrokerErrorCode(err: Throwable): String = when (err) {
        is BrokerReadOnlyLockedException -> "ORDER_LIMIT_ZERO_LOCKED"
        is BrokerApiException -> err.errorCode
        else -> "BROKER_REQUEST_FAILED"
    }
}
