package io.github.suirinx.gildstep.viewmodel

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import io.github.suirinx.gildstep.broker.AndroidSchwabClient
import io.github.suirinx.gildstep.broker.BrokerAccountSnapshot
import io.github.suirinx.gildstep.broker.BrokerApiException
import io.github.suirinx.gildstep.broker.BrokerConnectionStatus
import io.github.suirinx.gildstep.broker.BrokerExtendedQuote
import io.github.suirinx.gildstep.broker.BrokerOptionChainSnapshot
import io.github.suirinx.gildstep.broker.BrokerPriceHistoryInterval
import io.github.suirinx.gildstep.broker.BrokerPriceHistoryResponse
import io.github.suirinx.gildstep.broker.BrokerProviderId
import io.github.suirinx.gildstep.broker.BrokerTransactionItem
import io.github.suirinx.gildstep.broker.BrokerWorkingOrderItem
import io.github.suirinx.gildstep.data.repositories.RecordEconomicEventInput
import io.github.suirinx.gildstep.domain.money.UsStockNamePolicy
import io.github.suirinx.gildstep.model.AccountType
import io.github.suirinx.gildstep.model.UsMarketDataSource
import java.time.LocalDate
import java.util.UUID
import kotlinx.coroutines.Dispatchers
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
    QUOTES_AND_OPTIONS,
}

data class BrokerConnectUiState(
    val activeTab: BrokerConnectTab = BrokerConnectTab.SCHWAB,
    val isBusy: Boolean = false,
    val brokerReadOnlyLock: Boolean = true,
    val usMarketDataSource: UsMarketDataSource = UsMarketDataSource.PUBLIC,
    val schwabStatus: BrokerConnectionStatus = BrokerConnectionStatus(BrokerProviderId.SCHWAB, connected = false),
    val ibkrStatus: BrokerConnectionStatus = BrokerConnectionStatus(BrokerProviderId.IBKR_FLEX, connected = false),
    val schwabAccounts: List<BrokerAccountSnapshot> = emptyList(),
    val schwabWorkingOrders: List<BrokerWorkingOrderItem> = emptyList(),
    val schwabTransactions: List<BrokerTransactionItem> = emptyList(),
    val ibkrAccount: BrokerAccountSnapshot? = null,
    val ibkrTransactions: List<BrokerTransactionItem> = emptyList(),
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

    init {
        refreshConnectionStatuses()
        viewModelScope.launch {
            container.preferencesRepo.preferences.collectLatest { prefs ->
                _uiState.update {
                    it.copy(
                        brokerReadOnlyLock = prefs.brokerReadOnlyLock,
                        usMarketDataSource = prefs.usMarketDataSource,
                    )
                }
            }
        }
    }

    fun selectTab(tab: BrokerConnectTab) {
        _uiState.update { it.copy(activeTab = tab) }
    }

    fun refreshConnectionStatuses() {
        viewModelScope.launch {
            val (schwab, ibkr) = withContext(Dispatchers.IO) {
                container.schwabClient.getConnectionStatus() to container.ibkrFlexClient.getConnectionStatus()
            }
            _uiState.update { it.copy(schwabStatus = schwab, ibkrStatus = ibkr) }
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
                    val code = container.schwabClient.extractAuthCodeFromCallback(rawCallbackOrCode)
                        ?: rawCallbackOrCode.trim().takeIf { !it.contains("://") && it.length >= 6 }
                        ?: throw BrokerApiException("INVALID_CALLBACK", "Authorization code missing")
                    container.schwabClient.exchangeAuthorizationCode(code, AndroidSchwabClient.DEFAULT_REDIRECT_URI)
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
                    val accounts = container.schwabClient.fetchAccountsWithPositions()
                    val firstHash = accounts.firstOrNull()?.accountHash.orEmpty()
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
                    val quote = container.schwabClient.fetchExtendedQuotes(listOf(norm))[norm]
                    val history = runCatching { container.schwabClient.fetchPriceHistory(norm, interval) }.getOrNull()
                    val chain = runCatching { container.schwabClient.fetchOptionChain(norm, strikeCount = 6) }.getOrNull()
                    Triple(quote, history, chain)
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
                    } ?: throw BrokerApiException("NO_DATA", "No broker snapshot loaded")

                    val txs = when (provider) {
                        BrokerProviderId.SCHWAB -> _uiState.value.schwabTransactions
                        BrokerProviderId.IBKR_FLEX -> _uiState.value.ibkrTransactions
                    }

                    val existingAccounts = container.accountRepo.listAccounts(includeArchived = false)
                    val institutionLabel = if (provider == BrokerProviderId.SCHWAB) "Charles Schwab" else "Interactive Brokers"
                    val targetAccount = existingAccounts.firstOrNull {
                        it.name.equals(snapshot.accountName, ignoreCase = true) ||
                            it.institution.equals(institutionLabel, ignoreCase = true)
                    } ?: container.accountRepo.createAccount(
                        name = snapshot.accountName.ifBlank { institutionLabel },
                        accountType = AccountType.BROKER,
                        defaultCurrency = snapshot.currency.ifBlank { "USD" },
                        institution = institutionLabel,
                    )

                    val today = LocalDate.now().toString()
                    var count = 0
                    if (txs.isNotEmpty()) {
                        for (tx in txs) {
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
                                    source = if (provider == BrokerProviderId.SCHWAB) "schwab_api" else "ibkr_flex",
                                    brokerOrderId = tx.externalId,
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
                                    source = if (provider == BrokerProviderId.SCHWAB) "schwab_api" else "ibkr_flex",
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
        is BrokerApiException -> err.errorCode
        else -> "BROKER_REQUEST_FAILED"
    }
}
