package io.github.suirinx.gildstep.viewmodel

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import io.github.suirinx.gildstep.data.repositories.AccountRepository
import io.github.suirinx.gildstep.data.repositories.RecordEconomicEventInput
import io.github.suirinx.gildstep.domain.NlBookkeepingParser
import io.github.suirinx.gildstep.domain.ledger.CandidateBackfillTrade
import io.github.suirinx.gildstep.domain.ledger.OpeningSnapshotAnchor
import io.github.suirinx.gildstep.domain.ledger.OverlapCalibrationPreview
import io.github.suirinx.gildstep.domain.ledger.OverlapDetector
import io.github.suirinx.gildstep.domain.money.InstrumentIdentityResolver
import io.github.suirinx.gildstep.domain.money.MoneyMath
import io.github.suirinx.gildstep.domain.money.MoneyParseResult
import io.github.suirinx.gildstep.market.SymbolSearchResult
import io.github.suirinx.gildstep.model.AccountRecord
import io.github.suirinx.gildstep.model.AccountType
import io.github.suirinx.gildstep.model.AppLocale
import io.github.suirinx.gildstep.model.HoldingsSnapshotRecord
import io.github.suirinx.gildstep.model.TrackingMode
import java.time.LocalDate
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.FlowPreview
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.debounce
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.withContext

data class ModeDraftSnapshot(
    val symbol: String = "",
    val market: String = "CN_A",
    val assetName: String = "",
    val quantityText: String = "",
    val unitPriceText: String = "",
    val amountText: String = "",
    val feeText: String = "",
    val taxText: String = "",
    val note: String = "",
    val cutoffWindow: String? = null,
    val pendingConfirmation: Boolean = false,
)

data class QuickRecordFormState(
    val accounts: List<AccountRecord> = emptyList(),
    val selectedAccountId: String = "",
    val transferTargetAccountId: String = "",
    val eventType: String = "BUY",
    val nlSentence: String = "",
    val nlConfidencePct: Int? = null,
    val symbol: String = "",
    val market: String = "CN_A",
    val assetName: String = "",
    val quantityText: String = "",
    val unitPriceText: String = "",
    val amountText: String = "",
    val feeText: String = "",
    val taxText: String = "",
    val currency: String = "CNY",
    val businessDate: String = LocalDate.now().toString(),
    val note: String = "",
    val cutoffWindow: String? = null, // "before_1500" | "after_1500" for CN OTC funds
    val pendingConfirmation: Boolean = false,
    val showAdvancedFields: Boolean = false,
    // A06 + C09: Live Symbol Search & Fund Discovery
    val symbolSearchQuery: String = "",
    val symbolSearchResults: List<SymbolSearchResult> = emptyList(),
    val isSearchingOnline: Boolean = false,
    val activeFundDiscoveryTheme: String? = null,
    val fundCompanyQuery: String = "",
    val fundDiscoveryResults: List<SymbolSearchResult> = emptyList(),
    val referencePriceHint: String? = null,
    // Validation & commit state
    val validationError: String? = null,
    val isSubmitting: Boolean = false,
    val lastCommittedEventId: String? = null,
    val showUndoBanner: Boolean = false,
    val pendingOverlapPreview: OverlapCalibrationPreview? = null,
    val pendingOverlapSnapshot: HoldingsSnapshotRecord? = null,
    // Inline minimal account creation (no blocking wall when 0 accounts exist)
    val inlineAccountName: String = "",
    val inlineAccountType: AccountType = AccountType.BROKER,
    val inlineAccountCurrency: String = "CNY",
)

/**
 * Task-scoped ViewModel for unified Quick Record (Confirm-Once funnel):
 * - A06/A07: Offline-first <50ms `SymbolSearchService` + 200ms debounced online search respecting
 *   `allowOnlineSymbolSearch`, plus "按方向找基金" / "按公司找基金".
 * - A08: 3 clean holding modes: `OPENING_POSITION` (zero cash), `BUY`/`SELL` (with `15:00前/后` cutoff &
 *   `待确认交易`), and `CALIBRATE_SHARES` (`校准总份额`).
 * - A09/A10: Isolates draft fields per event type, honors `accountId` from AssetDetail quick actions,
 *   guards against double-tap via [submitMutex], and auto-creates a default account if 0 accounts exist.
 * - A15: Immediately fires targeted quote + FX fetch after commit so holdings show live values right away.
 */
@OptIn(FlowPreview::class)
class QuickRecordViewModel(
    private val container: GildstepAppContainer,
) : ViewModel() {

    private val _uiState = MutableStateFlow(QuickRecordFormState())
    val uiState: StateFlow<QuickRecordFormState> = _uiState.asStateFlow()

    private val submitMutex = Mutex()
    private val modeDrafts = mutableMapOf<String, ModeDraftSnapshot>()
    private val searchQueryFlow = MutableStateFlow("")

    init {
        viewModelScope.launch {
            container.ledgerRevision.collectLatest {
                loadAccounts()
            }
        }
        viewModelScope.launch {
            searchQueryFlow
                .debounce(200L)
                .collectLatest { query ->
                    runOnlineSymbolSearchIfAllowed(query)
                }
        }
    }

    fun refreshAccounts() {
        viewModelScope.launch { loadAccounts() }
    }

    private suspend fun loadAccounts() {
        if (container.recoveryGuard.isWriteBlocked) return
        val list = container.accountRepo.listAccounts(includeArchived = false)
        val defaultCur = container.preferencesRepo.preferences.value.baseCurrency
        val cur = _uiState.value
        val selected = cur.selectedAccountId.takeIf { id -> list.any { it.id == id } }
            ?: list.firstOrNull()?.id.orEmpty()
        val target = cur.transferTargetAccountId.takeIf { id -> list.any { it.id == id && it.id != selected } }
            ?: list.firstOrNull { it.id != selected }?.id.orEmpty()
        _uiState.value = cur.copy(
            accounts = list,
            selectedAccountId = selected,
            transferTargetAccountId = target,
            inlineAccountCurrency = cur.inlineAccountCurrency.ifBlank { defaultCur },
        )
    }

    /**
     * A10: Switches event type while saving/restoring per-mode draft state so hidden fields
     * from one mode (e.g. DEPOSIT amount) NEVER bleed into another mode (e.g. BUY/OPENING_POSITION).
     */
    fun selectEventType(newEventType: String) {
        val normalized = newEventType.trim().uppercase()
        val cur = _uiState.value
        if (cur.eventType == normalized) return

        // Save current mode's draft
        modeDrafts[cur.eventType] = ModeDraftSnapshot(
            symbol = cur.symbol,
            market = cur.market,
            assetName = cur.assetName,
            quantityText = cur.quantityText,
            unitPriceText = cur.unitPriceText,
            amountText = cur.amountText,
            feeText = cur.feeText,
            taxText = cur.taxText,
            note = cur.note,
            cutoffWindow = cur.cutoffWindow,
            pendingConfirmation = cur.pendingConfirmation,
        )

        val restored = modeDrafts[normalized] ?: ModeDraftSnapshot()
        _uiState.value = cur.copy(
            eventType = normalized,
            symbol = restored.symbol,
            market = restored.market,
            assetName = restored.assetName,
            quantityText = restored.quantityText,
            unitPriceText = restored.unitPriceText,
            amountText = restored.amountText,
            feeText = restored.feeText,
            taxText = restored.taxText,
            note = restored.note,
            cutoffWindow = restored.cutoffWindow,
            pendingConfirmation = restored.pendingConfirmation,
            validationError = null,
            pendingOverlapPreview = null,
            pendingOverlapSnapshot = null,
        )
    }

    fun updateField(transform: (QuickRecordFormState) -> QuickRecordFormState) {
        val next = transform(_uiState.value)
        _uiState.value = next.copy(validationError = null)
    }

    // A06: Instant (<50ms) local search + debounced online search
    fun onSymbolSearchQueryChanged(query: String) {
        _uiState.value = _uiState.value.copy(
            symbolSearchQuery = query,
            symbol = query,
            validationError = null,
        )
        viewModelScope.launch {
            val localAssets = runCatching { container.accountRepo.listAssets() }.getOrDefault(emptyList())
            val localMatches = withContext(Dispatchers.Default) {
                container.symbolSearchService.searchLocal(query, localAssets, limit = 15)
            }
            _uiState.value = _uiState.value.copy(symbolSearchResults = localMatches)
        }
        searchQueryFlow.value = query
    }

    private suspend fun runOnlineSymbolSearchIfAllowed(query: String) {
        val trimmed = query.trim()
        if (trimmed.length < 2) {
            _uiState.value = _uiState.value.copy(isSearchingOnline = false)
            return
        }
        val allowOnline = container.preferencesRepo.preferences.value.allowOnlineSymbolSearch
        if (!allowOnline) {
            _uiState.value = _uiState.value.copy(isSearchingOnline = false)
            return
        }
        _uiState.value = _uiState.value.copy(isSearchingOnline = true)
        val localAssets = runCatching { container.accountRepo.listAssets() }.getOrDefault(emptyList())
        val online = runCatching {
            container.symbolSearchService.searchOnline(trimmed, allowOnline = true, limit = 15)
        }.getOrDefault(emptyList())
        val currentLocal = container.symbolSearchService.searchLocal(trimmed, localAssets, limit = 15)
        val merged = container.symbolSearchService.mergeLocalAndOnlineResults(currentLocal, online, limit = 20)
        // Guard against stale response if user already typed something else
        if (_uiState.value.symbolSearchQuery.trim() == trimmed) {
            _uiState.value = _uiState.value.copy(
                symbolSearchResults = merged,
                isSearchingOnline = false,
            )
        } else {
            _uiState.value = _uiState.value.copy(isSearchingOnline = false)
        }
    }

    // C09: "按方向找基金"
    fun discoverFundsByTheme(theme: String?) {
        _uiState.value = _uiState.value.copy(activeFundDiscoveryTheme = theme)
        if (theme.isNullOrBlank()) {
            _uiState.value = _uiState.value.copy(fundDiscoveryResults = emptyList())
            return
        }
        viewModelScope.launch {
            val localAssets = runCatching { container.accountRepo.listAssets() }.getOrDefault(emptyList())
            val found = withContext(Dispatchers.Default) {
                container.symbolSearchService.findFundsByTheme(theme, localAssets)
            }
            _uiState.value = _uiState.value.copy(fundDiscoveryResults = found)
        }
    }

    // C09: "按公司找基金"
    fun discoverFundsByCompany(query: String) {
        _uiState.value = _uiState.value.copy(fundCompanyQuery = query)
        if (query.trim().length < 2) {
            _uiState.value = _uiState.value.copy(fundDiscoveryResults = emptyList())
            return
        }
        viewModelScope.launch {
            val localAssets = runCatching { container.accountRepo.listAssets() }.getOrDefault(emptyList())
            val found = withContext(Dispatchers.Default) {
                container.symbolSearchService.findFundsHoldingSymbol(query, localAssets)
            }
            _uiState.value = _uiState.value.copy(fundDiscoveryResults = found)
        }
    }

    /**
     * A06: Picking a symbol result auto-fills symbol, name, market, currency, and cached/live reference price.
     */
    fun selectSearchResult(result: SymbolSearchResult) {
        val prefilledPrice = result.lastPriceScaled?.takeIf { it > 0L }?.let {
            MoneyMath.formatCanonicalPrice(it)
        }
        val isOtcFund = result.market.equals("CN_OTC_FUND", ignoreCase = true)
        _uiState.value = _uiState.value.copy(
            symbol = result.symbol,
            symbolSearchQuery = result.symbol,
            assetName = result.name,
            market = result.market,
            currency = result.currency,
            unitPriceText = if (_uiState.value.unitPriceText.isBlank() && prefilledPrice != null) {
                prefilledPrice
            } else {
                _uiState.value.unitPriceText
            },
            cutoffWindow = if (isOtcFund && _uiState.value.cutoffWindow == null) "before_1500" else _uiState.value.cutoffWindow,
            symbolSearchResults = emptyList(),
            fundDiscoveryResults = emptyList(),
            referencePriceHint = prefilledPrice,
            validationError = null,
        )

        // Check local quote cache or fetch a live reference price in background (never blocks UI)
        viewModelScope.launch {
            val quotes = runCatching { container.ledgerRepo.listQuoteSnapshots() }.getOrDefault(emptyMap())
            val cached = quotes[result.identityKey]
            if (cached != null && cached.priceScaled > 0L) {
                val formatted = MoneyMath.formatCanonicalPrice(cached.priceScaled)
                _uiState.value = _uiState.value.copy(
                    referencePriceHint = formatted,
                    unitPriceText = _uiState.value.unitPriceText.ifBlank { formatted },
                )
            } else if (container.preferencesRepo.preferences.value.allowOnlineSymbolSearch) {
                val identity = InstrumentIdentityResolver.resolve(
                    symbol = result.symbol,
                    market = result.market,
                    currencyOverride = result.currency,
                )
                val fetched = runCatching { container.marketQuoteService.fetchQuote(identity) }.getOrNull()
                if (fetched != null && fetched.priceScaled > 0L && _uiState.value.symbol == result.symbol) {
                    val formatted = MoneyMath.formatCanonicalPrice(fetched.priceScaled)
                    _uiState.value = _uiState.value.copy(
                        referencePriceHint = formatted,
                        unitPriceText = _uiState.value.unitPriceText.ifBlank { formatted },
                    )
                }
            }
        }
    }

    fun parseNaturalLanguageSentence() {
        val cur = _uiState.value
        if (cur.nlSentence.isBlank()) return
        val parsed = NlBookkeepingParser.parse(
            input = cur.nlSentence,
            defaultCurrency = cur.currency,
        )
        _uiState.value = cur.copy(
            eventType = if (parsed.eventType == "NOTE") cur.eventType else parsed.eventType,
            symbol = parsed.symbol ?: cur.symbol,
            symbolSearchQuery = parsed.symbol ?: cur.symbolSearchQuery,
            market = parsed.market ?: cur.market,
            quantityText = parsed.quantity?.stripTrailingZeros()?.toPlainString() ?: cur.quantityText,
            unitPriceText = parsed.unitPrice?.stripTrailingZeros()?.toPlainString() ?: cur.unitPriceText,
            amountText = if (parsed.amountMinor > 0L) {
                MoneyMath.formatCanonicalMinor(parsed.amountMinor, parsed.currency)
            } else {
                cur.amountText
            },
            feeText = if (parsed.feeMinor > 0L) MoneyMath.formatCanonicalMinor(parsed.feeMinor, parsed.currency) else cur.feeText,
            taxText = if (parsed.taxMinor > 0L) MoneyMath.formatCanonicalMinor(parsed.taxMinor, parsed.currency) else cur.taxText,
            currency = parsed.currency,
            businessDate = parsed.eventDate,
            note = parsed.note,
            nlConfidencePct = (parsed.confidence * 100).toInt(),
            validationError = null,
        )
    }

    /**
     * A09: Accepts optional [accountId] so quick actions from AssetDetailScreen always preselect
     * the exact holding account!
     */
    fun prefillFromCandidate(
        eventType: String,
        symbol: String?,
        market: String?,
        name: String?,
        quantityText: String?,
        priceText: String?,
        amountText: String?,
        currency: String,
        businessDate: String,
        note: String?,
        accountId: String? = null,
    ) {
        val cur = _uiState.value
        val resolvedAccountId = accountId?.takeIf { id -> cur.accounts.any { it.id == id } }
            ?: cur.selectedAccountId
        _uiState.value = cur.copy(
            eventType = eventType.uppercase(),
            selectedAccountId = resolvedAccountId,
            symbol = symbol.orEmpty(),
            symbolSearchQuery = symbol.orEmpty(),
            market = market ?: cur.market,
            assetName = name.orEmpty(),
            quantityText = quantityText.orEmpty(),
            unitPriceText = priceText.orEmpty(),
            amountText = amountText.orEmpty(),
            currency = currency,
            businessDate = businessDate,
            note = note.orEmpty(),
            symbolSearchResults = emptyList(),
            validationError = null,
            pendingOverlapPreview = null,
            pendingOverlapSnapshot = null,
        )
    }

    fun createInlineAccountAndSelect() {
        val cur = _uiState.value
        val name = cur.inlineAccountName.trim()
        if (name.isEmpty()) {
            _uiState.value = cur.copy(validationError = localizedMsg("Please enter an account name.", "请输入账户名称。"))
            return
        }
        viewModelScope.launch {
            runCatching {
                container.accountRepo.createAccount(
                    name = name,
                    accountType = cur.inlineAccountType,
                    defaultCurrency = cur.inlineAccountCurrency,
                    defaultTrackingMode = AccountRepository.defaultTrackingModeFor(cur.inlineAccountType),
                )
            }.onSuccess { acc ->
                val list = container.accountRepo.listAccounts(includeArchived = false)
                _uiState.value = _uiState.value.copy(
                    accounts = list,
                    selectedAccountId = acc.id,
                    currency = acc.defaultCurrency,
                    inlineAccountName = "",
                    validationError = null,
                )
            }.onFailure { err ->
                _uiState.value = _uiState.value.copy(validationError = err.message)
            }
        }
    }

    fun dismissOverlapPreview() {
        _uiState.value = _uiState.value.copy(pendingOverlapPreview = null, pendingOverlapSnapshot = null)
    }

    fun submit(confirmOverlapCalibration: Boolean = false) {
        val cur = _uiState.value
        if (cur.isSubmitting) return
        val isZh = container.preferencesRepo.preferences.value.locale == AppLocale.ZH_CN

        // Date validation
        val dateValid = runCatching { LocalDate.parse(cur.businessDate.trim()) }.isSuccess
        if (!dateValid) {
            _uiState.value = cur.copy(validationError = localizedMsg("Enter a valid date (YYYY-MM-DD).", "请输入合法日期（YYYY-MM-DD）。"))
            return
        }

        viewModelScope.launch {
            // A10: Mutex prevents double-tap duplicate commits!
            if (!submitMutex.tryLock()) return@launch
            try {
                val snapshot = _uiState.value
                // Auto-create inline or sensible default account when 0 accounts exist
                var accountId = snapshot.selectedAccountId
                if (accountId.isBlank()) {
                    val existing = container.accountRepo.listAccounts(includeArchived = false)
                    if (existing.isNotEmpty()) {
                        accountId = existing.first().id
                    } else {
                        val isFund = snapshot.market.equals("CN_OTC_FUND", ignoreCase = true)
                        val autoName = snapshot.inlineAccountName.trim().ifEmpty {
                            when {
                                isFund && isZh -> "默认基金账户"
                                isFund -> "Default Fund Account"
                                isZh -> "默认投资账户"
                                else -> "Default Investment Account"
                            }
                        }
                        val autoType = if (snapshot.inlineAccountName.isNotBlank()) {
                            snapshot.inlineAccountType
                        } else if (isFund) {
                            AccountType.FUND_PLATFORM
                        } else {
                            AccountType.BROKER
                        }
                        val created = container.accountRepo.createAccount(
                            name = autoName,
                            accountType = autoType,
                            defaultCurrency = snapshot.currency.ifBlank { container.preferencesRepo.preferences.value.baseCurrency },
                            defaultTrackingMode = AccountRepository.defaultTrackingModeFor(autoType),
                        )
                        accountId = created.id
                    }
                }

                // Parse & sanitize all numeric fields with ZERO-DIGIT-LEAK errors
                val opType = snapshot.eventType.uppercase()
                val isCashOnlyMode = opType in setOf("DEPOSIT", "WITHDRAW", "TRANSFER_INTERNAL", "DIVIDEND", "INTEREST", "FEE")

                val qtyScaled = if (!isCashOnlyMode && snapshot.quantityText.isNotBlank()) {
                    when (val r = MoneyMath.parseScaledQty(snapshot.quantityText)) {
                        is MoneyParseResult.Ok -> r.value
                        is MoneyParseResult.Err -> {
                            _uiState.value = snapshot.copy(validationError = if (isZh) r.messageZh else r.messageEn)
                            return@launch
                        }
                    }
                } else {
                    0L
                }

                val priceScaled = if (!isCashOnlyMode && snapshot.unitPriceText.isNotBlank()) {
                    when (val r = MoneyMath.parseScaledPrice(snapshot.unitPriceText)) {
                        is MoneyParseResult.Ok -> r.value
                        is MoneyParseResult.Err -> {
                            _uiState.value = snapshot.copy(validationError = if (isZh) r.messageZh else r.messageEn)
                            return@launch
                        }
                    }
                } else {
                    0L
                }

                val explicitAmountMinor = if (snapshot.amountText.isNotBlank()) {
                    when (val r = MoneyMath.parseMinorUnits(snapshot.amountText, snapshot.currency)) {
                        is MoneyParseResult.Ok -> r.value
                        is MoneyParseResult.Err -> {
                            _uiState.value = snapshot.copy(validationError = if (isZh) r.messageZh else r.messageEn)
                            return@launch
                        }
                    }
                } else {
                    null
                }

                val feeMinor = if (snapshot.feeText.isNotBlank()) {
                    when (val r = MoneyMath.parseMinorUnits(snapshot.feeText, snapshot.currency)) {
                        is MoneyParseResult.Ok -> r.value
                        is MoneyParseResult.Err -> {
                            _uiState.value = snapshot.copy(validationError = if (isZh) r.messageZh else r.messageEn)
                            return@launch
                        }
                    }
                } else {
                    0L
                }

                val taxMinor = if (snapshot.taxText.isNotBlank()) {
                    when (val r = MoneyMath.parseMinorUnits(snapshot.taxText, snapshot.currency)) {
                        is MoneyParseResult.Ok -> r.value
                        is MoneyParseResult.Err -> {
                            _uiState.value = snapshot.copy(validationError = if (isZh) r.messageZh else r.messageEn)
                            return@launch
                        }
                    }
                } else {
                    0L
                }

                val grossMinor = explicitAmountMinor
                    ?: if (qtyScaled > 0L && priceScaled > 0L) {
                        MoneyMath.calcGrossMinor(qtyScaled, priceScaled, snapshot.currency)
                    } else {
                        0L
                    }

                val requiresSymbol = opType in setOf("BUY", "SELL", "OPENING_SNAPSHOT", "OPENING_POSITION", "CALIBRATE_SHARES")
                if (requiresSymbol && snapshot.symbol.trim().isEmpty()) {
                    _uiState.value = snapshot.copy(validationError = localizedMsg("Please select or enter a ticker symbol.", "请搜索或输入标的代码。"))
                    return@launch
                }
                if (opType == "CALIBRATE_SHARES" && qtyScaled <= 0L) {
                    _uiState.value = snapshot.copy(validationError = localizedMsg("Enter the calibrated total shares (> 0).", "请输入校准后的总份额（大于 0）。"))
                    return@launch
                }
                if (grossMinor <= 0L && qtyScaled <= 0L) {
                    _uiState.value = snapshot.copy(validationError = localizedMsg("Enter a positive quantity or amount.", "请输入大于零的数量或金额。"))
                    return@launch
                }

                // Check as_of_date overlap against any existing opening snapshot
                val overlapTargetSnapshot = snapshot.pendingOverlapSnapshot
                val overlapTargetPreview = snapshot.pendingOverlapPreview
                if (!confirmOverlapCalibration && opType in setOf("BUY", "SELL") && snapshot.symbol.isNotBlank()) {
                    val resolved = InstrumentIdentityResolver.resolve(snapshot.symbol.trim(), snapshot.market)
                    val instruments = container.accountRepo.listInstruments()
                    val existingInst = instruments.firstOrNull { it.identityKey == resolved.identityKey }
                    if (existingInst != null) {
                        val snapshots = container.ledgerRepo.listOpeningSnapshots(accountId, existingInst.id)
                        val anchor = snapshots.firstOrNull { it.quantityScaled > 0L }
                        if (anchor != null) {
                            val preview = OverlapDetector.previewBackfill(
                                snapshot = OpeningSnapshotAnchor(
                                    accountId = anchor.accountId,
                                    instrumentKey = existingInst.identityKey,
                                    asOfDate = anchor.asOfDate,
                                    quantityScaled = anchor.quantityScaled,
                                    costBasisMinor = anchor.costBasisMinor,
                                    currency = anchor.currency,
                                ),
                                trade = CandidateBackfillTrade(
                                    opType = opType,
                                    businessDate = snapshot.businessDate.trim(),
                                    quantityScaled = qtyScaled,
                                    grossAmountMinor = grossMinor,
                                    feeMinor = feeMinor,
                                    taxMinor = taxMinor,
                                    currency = snapshot.currency,
                                ),
                            )
                            if (preview.overlapDetected) {
                                _uiState.value = snapshot.copy(
                                    pendingOverlapPreview = preview,
                                    pendingOverlapSnapshot = anchor,
                                )
                                return@launch
                            }
                        }
                    }
                }

                if (confirmOverlapCalibration && overlapTargetPreview?.exceedsSnapshotQty == true) {
                    _uiState.value = snapshot.copy(
                        pendingOverlapPreview = null,
                        pendingOverlapSnapshot = null,
                        validationError = localizedMsg(
                            "Backfilled buy quantity exceeds the opening snapshot. Update the opening snapshot or add the missing sell first.",
                            "补录买入数量大于期初快照数量，请先调整期初快照或补录中间卖出记录。",
                        ),
                    )
                    return@launch
                }

                _uiState.value = snapshot.copy(
                    isSubmitting = true,
                    validationError = null,
                    pendingOverlapPreview = null,
                    pendingOverlapSnapshot = null,
                )

                val committedSymbol = snapshot.symbol.trim()
                val committedMarket = snapshot.market
                val committedCurrency = snapshot.currency

                runCatching {
                    when (opType) {
                        "TRANSFER_INTERNAL" -> {
                            val toAcc = snapshot.transferTargetAccountId
                            require(toAcc.isNotBlank() && toAcc != accountId) {
                                localizedMsg("Select a different destination account for transfer.", "请选择不同的转入账户。")
                            }
                            container.ledgerRepo.recordAtomicTransfer(
                                fromAccountId = accountId,
                                toAccountId = toAcc,
                                businessDate = snapshot.businessDate.trim(),
                                fromCurrency = snapshot.currency,
                                fromAmountMinor = grossMinor,
                                feeMinor = feeMinor,
                                note = snapshot.note.takeIf { it.isNotBlank() },
                            )
                        }

                        "CALIBRATE_SHARES" -> {
                            val receipt = container.ledgerRepo.calibrateSharesAtomically(
                                accountId = accountId,
                                symbol = committedSymbol,
                                market = committedMarket,
                                assetName = snapshot.assetName.trim().takeIf { it.isNotEmpty() },
                                targetQuantityScaled = qtyScaled,
                                unitPriceScaled = priceScaled,
                                currency = committedCurrency,
                                businessDate = snapshot.businessDate.trim(),
                                note = snapshot.note.trim().takeIf { it.isNotEmpty() },
                            )
                            receipt.eventId
                        }

                        else -> {
                            val eventInput = RecordEconomicEventInput(
                                accountId = accountId,
                                eventType = opType,
                                businessDate = snapshot.businessDate.trim(),
                                currency = committedCurrency,
                                symbol = committedSymbol.takeIf { it.isNotEmpty() },
                                market = committedMarket,
                                assetName = snapshot.assetName.trim().takeIf { it.isNotEmpty() },
                                quantityScaled = qtyScaled,
                                unitPriceScaled = priceScaled,
                                grossAmountMinor = grossMinor,
                                feeMinor = feeMinor,
                                taxMinor = taxMinor,
                                source = if (snapshot.nlConfidencePct != null) "nl" else "manual",
                                note = snapshot.note.trim().takeIf { it.isNotEmpty() },
                                pendingConfirmation = snapshot.pendingConfirmation,
                                cutoffWindow = snapshot.cutoffWindow,
                            )
                            val receipt = if (confirmOverlapCalibration &&
                                overlapTargetSnapshot != null &&
                                overlapTargetPreview?.calibratedResidualOpeningQtyScaled != null
                            ) {
                                container.ledgerRepo.writeBackfillWithOverlapCalibration(
                                    input = eventInput,
                                    overlappingSnapshot = overlapTargetSnapshot,
                                    calibratedResidualQtyScaled = overlapTargetPreview.calibratedResidualOpeningQtyScaled,
                                    calibratedResidualCostMinor = overlapTargetPreview.calibratedResidualOpeningCostMinor,
                                )
                            } else {
                                container.ledgerRepo.writeOperationAndProject(eventInput)
                            }
                            receipt.eventId
                        }
                    }
                }.onSuccess { committedId ->
                    // Clear saved draft for this mode
                    modeDrafts.remove(opType)
                    container.refreshSafeWidgetStatusAsync()
                    // A15: Trigger immediate targeted quote + FX refresh for the recorded instrument!
                    if (committedSymbol.isNotEmpty()) {
                        val identity = InstrumentIdentityResolver.resolve(
                            symbol = committedSymbol,
                            market = committedMarket,
                            currencyOverride = committedCurrency,
                        )
                        container.marketQuoteCoordinator.triggerTargetedRefresh(
                            identity = identity,
                            baseCurrency = container.preferencesRepo.preferences.value.baseCurrency,
                        )
                    }
                    _uiState.value = _uiState.value.copy(
                        isSubmitting = false,
                        selectedAccountId = accountId,
                        nlSentence = "",
                        nlConfidencePct = null,
                        quantityText = "",
                        unitPriceText = "",
                        amountText = "",
                        feeText = "",
                        taxText = "",
                        note = "",
                        pendingConfirmation = false,
                        lastCommittedEventId = committedId,
                        showUndoBanner = opType != "TRANSFER_INTERNAL",
                        validationError = null,
                    )
                }.onFailure { err ->
                    _uiState.value = _uiState.value.copy(
                        isSubmitting = false,
                        validationError = err.message ?: "Commit failed",
                    )
                }
            } finally {
                submitMutex.unlock()
            }
        }
    }

    fun undoLastCommit() {
        val lastId = _uiState.value.lastCommittedEventId ?: return
        viewModelScope.launch {
            runCatching {
                container.ledgerRepo.reverseEvent(lastId, "Quick undo")
            }.onSuccess {
                _uiState.value = _uiState.value.copy(showUndoBanner = false, lastCommittedEventId = null)
            }
        }
    }

    fun dismissUndoBanner() {
        _uiState.value = _uiState.value.copy(showUndoBanner = false)
    }

    private fun localizedMsg(en: String, zh: String): String =
        if (container.preferencesRepo.preferences.value.locale == AppLocale.ZH_CN) zh else en
}
