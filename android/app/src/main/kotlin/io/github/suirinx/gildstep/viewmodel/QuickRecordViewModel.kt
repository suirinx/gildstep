package io.github.suirinx.gildstep.viewmodel

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import io.github.suirinx.gildstep.data.repositories.AccountRepository
import io.github.suirinx.gildstep.data.repositories.RecordEconomicEventInput
import io.github.suirinx.gildstep.domain.NlBookkeepingParser
import io.github.suirinx.gildstep.domain.analytics.CreditCardProfileCodec
import io.github.suirinx.gildstep.domain.analytics.CreditCardProfileMeta
import io.github.suirinx.gildstep.domain.ledger.CandidateBackfillTrade
import io.github.suirinx.gildstep.domain.ledger.OpeningSnapshotAnchor
import io.github.suirinx.gildstep.domain.ledger.OverlapCalibrationPreview
import io.github.suirinx.gildstep.domain.ledger.OverlapDetector
import io.github.suirinx.gildstep.domain.money.InstrumentIdentity
import io.github.suirinx.gildstep.domain.money.InstrumentIdentityResolver
import io.github.suirinx.gildstep.domain.money.MoneyMath
import io.github.suirinx.gildstep.domain.money.MoneyParseResult
import io.github.suirinx.gildstep.market.SymbolSearchResult
import io.github.suirinx.gildstep.market.models.UnifiedQuote
import io.github.suirinx.gildstep.model.AccountRecord
import io.github.suirinx.gildstep.model.AccountType
import io.github.suirinx.gildstep.model.AppLocale
import io.github.suirinx.gildstep.model.HoldingsSnapshotRecord
import io.github.suirinx.gildstep.model.TrackingMode
import java.math.BigDecimal
import java.math.BigInteger
import java.math.RoundingMode
import java.time.LocalDate
import java.util.concurrent.atomic.AtomicLong
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.FlowPreview
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.debounce
import kotlinx.coroutines.flow.update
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
    val priceManuallyEdited: Boolean = false,
    val quantityManuallyEdited: Boolean = false,
    val amountManuallyEdited: Boolean = false,
    val isAutoCalculatedAmount: Boolean = false,
    val isAutoCalculatedQuantity: Boolean = false,
    val referencePriceHint: String? = null,
    val referencePriceSourceTag: String? = null,
    val referencePriceDate: String? = null,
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
    // Round 3 + Round 6 H-01: Explicit manual vs derived state for Qty, Price, and Total Amount
    val priceManuallyEdited: Boolean = false,
    val quantityManuallyEdited: Boolean = false,
    val amountManuallyEdited: Boolean = false,
    val isAutoCalculatedAmount: Boolean = false,
    val isAutoCalculatedQuantity: Boolean = false,
    val isFetchingReferencePrice: Boolean = false,
    val referencePriceSourceTag: String? = null,
    val referencePriceDate: String? = null,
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
    val inlineCreditLimitText: String = "",
    val inlineBillingDayText: String = "",
    val inlineDueDayText: String = "",
    val inlineCardIssuer: String = "",
    val inlineCardLast4: String = "",
    val inlineCardRepayMode: String = CreditCardProfileMeta.REPAY_MODE_MANUAL,
    val inlineCardReminderEnabled: Boolean = true,
    val inlineCardRemindDaysText: String = "3, 1, 0",
    val inlineCardMemo: String = "",
    val creditCardFeatureEnabled: Boolean = true,
)

/**
 * Task-scoped ViewModel for unified Quick Record (Confirm-Once funnel):
 * - A06/A07: Offline-first <50ms `SymbolSearchService` + 200ms debounced online search respecting
 *   `allowOnlineSymbolSearch`, plus "按方向找基金" / "按公司找基金".
 * - Round 3: Auto-prefills live reference price upon symbol selection/prefill, instantly computes
 *   `Quantity × Price = Total Amount` via exact [MoneyMath] fixed-point arithmetic (plus reverse
 *   quantity inference when Total Amount is typed while Quantity is blank), and defaults unfilled
 *   numeric fields to `0` (and blank date to today) with zero mandatory nag prompts.
 * - A08: 3 clean holding modes: `OPENING_POSITION` (zero cash), `BUY`/`SELL` (with `15:00前/后` cutoff &
 *   `待确认交易`), and `CALIBRATE_SHARES` (`校准总份额`).
 * - A09/A10: Isolates draft fields per event type, honors `accountId` from AssetDetail quick actions,
 *   guards against double-tap via [submitMutex], and auto-creates a default account if 0 accounts exist.
 * - A15: Immediately fires targeted quote + FX fetch after commit so holdings show live values right away.
 */
@OptIn(FlowPreview::class)
class QuickRecordViewModel(
    private val container: GildstepAppContainer,
    private val quoteFetcher: (suspend (InstrumentIdentity) -> UnifiedQuote?)? = null,
) : ViewModel() {

    private val _uiState = MutableStateFlow(QuickRecordFormState())
    val uiState: StateFlow<QuickRecordFormState> = _uiState.asStateFlow()

    private val submitMutex = Mutex()
    private val modeDrafts = mutableMapOf<String, ModeDraftSnapshot>()
    private val searchQueryFlow = MutableStateFlow("")
    private val quoteFetchSeq = AtomicLong(0L)

    init {
        viewModelScope.launch {
            container.ledgerRevision.collectLatest {
                loadAccounts()
            }
        }
        viewModelScope.launch {
            container.preferencesRepo.preferences.collectLatest { prefs ->
                _uiState.update { cur ->
                    val ccEnabled = prefs.creditCardFeatureEnabled
                    val nextEventType = if (!ccEnabled && cur.eventType in setOf("CREDIT_CARD_SPEND", "CREDIT_CARD_REPAY")) {
                        "BUY"
                    } else {
                        cur.eventType
                    }
                    val nextInlineType = if (!ccEnabled && cur.inlineAccountType == AccountType.CREDIT_CARD) {
                        AccountType.BROKER
                    } else {
                        cur.inlineAccountType
                    }
                    cur.copy(
                        creditCardFeatureEnabled = ccEnabled,
                        eventType = nextEventType,
                        inlineAccountType = nextInlineType,
                    )
                }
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
        _uiState.update { cur ->
            val selected = cur.selectedAccountId.takeIf { id -> list.any { it.id == id } }
                ?: list.firstOrNull()?.id.orEmpty()
            val target = cur.transferTargetAccountId.takeIf { id -> list.any { it.id == id && it.id != selected } }
                ?: list.firstOrNull { it.id != selected }?.id.orEmpty()
            cur.copy(
                accounts = list,
                selectedAccountId = selected,
                transferTargetAccountId = target,
                inlineAccountCurrency = cur.inlineAccountCurrency.ifBlank { defaultCur },
            )
        }
    }

    /**
     * A10: Switches event type while saving/restoring per-mode draft state so hidden fields
     * from one mode (e.g. DEPOSIT amount) NEVER bleed into another mode (e.g. BUY/OPENING_POSITION).
     */
    fun openForCreditCardAction(eventType: String, creditCardAccountId: String) {
        val normalized = eventType.trim().uppercase()
        selectEventType(normalized)
        _uiState.update { cur ->
            val card = cur.accounts.firstOrNull { it.id == creditCardAccountId }
            val otherPayingAccount = cur.accounts.firstOrNull {
                it.id != creditCardAccountId && it.accountType != AccountType.CREDIT_CARD
            } ?: cur.accounts.firstOrNull { it.id != creditCardAccountId }
            when (normalized) {
                "CREDIT_CARD_REPAY" -> cur.copy(
                    selectedAccountId = otherPayingAccount?.id ?: cur.selectedAccountId,
                    transferTargetAccountId = creditCardAccountId,
                    currency = card?.defaultCurrency ?: cur.currency,
                )
                "CREDIT_CARD_SPEND" -> cur.copy(
                    selectedAccountId = creditCardAccountId,
                    currency = card?.defaultCurrency ?: cur.currency,
                )
                else -> cur.copy(
                    selectedAccountId = creditCardAccountId,
                    currency = card?.defaultCurrency ?: cur.currency,
                )
            }
        }
    }

    fun selectEventType(newEventType: String) {
        val normalized = newEventType.trim().uppercase()
        _uiState.update { cur ->
            if (cur.eventType == normalized) return@update cur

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
                priceManuallyEdited = cur.priceManuallyEdited,
                quantityManuallyEdited = cur.quantityManuallyEdited,
                amountManuallyEdited = cur.amountManuallyEdited,
                isAutoCalculatedAmount = cur.isAutoCalculatedAmount,
                isAutoCalculatedQuantity = cur.isAutoCalculatedQuantity,
                referencePriceHint = cur.referencePriceHint,
                referencePriceSourceTag = cur.referencePriceSourceTag,
                referencePriceDate = cur.referencePriceDate,
            )

            val restored = modeDrafts[normalized] ?: ModeDraftSnapshot()
            cur.copy(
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
                priceManuallyEdited = restored.priceManuallyEdited,
                quantityManuallyEdited = restored.quantityManuallyEdited,
                amountManuallyEdited = restored.amountManuallyEdited,
                isAutoCalculatedAmount = restored.isAutoCalculatedAmount,
                isAutoCalculatedQuantity = restored.isAutoCalculatedQuantity,
                referencePriceHint = restored.referencePriceHint,
                referencePriceSourceTag = restored.referencePriceSourceTag,
                referencePriceDate = restored.referencePriceDate,
                validationError = null,
                pendingOverlapPreview = null,
                pendingOverlapSnapshot = null,
            )
        }
    }

    fun updateField(transform: (QuickRecordFormState) -> QuickRecordFormState) {
        _uiState.update { cur ->
            val next = transform(cur).copy(validationError = null)
            if (next.currency != cur.currency && next.isAutoCalculatedAmount) {
                recomputeAutoAmountIfValid(next)
            } else {
                next
            }
        }
    }

    /**
     * Round 6 H-01: Typing quantity marks `quantityManuallyEdited = newQty.isNotBlank()` and clears
     * derived-quantity state. Immediately computes `amountText = Quantity × UnitPrice` via exact
     * [MoneyMath.calcGrossMinor]. Clearing quantity clears any auto-calculated amount cleanly.
     */
    fun onQuantityChanged(newQty: String) {
        _uiState.update { cur ->
            val base = cur.copy(
                quantityText = newQty,
                quantityManuallyEdited = newQty.isNotBlank(),
                isAutoCalculatedQuantity = false,
                amountManuallyEdited = false,
                validationError = null,
            )
            if (newQty.isBlank()) {
                return@update base.copy(
                    amountText = if (cur.isAutoCalculatedAmount) "" else cur.amountText,
                    isAutoCalculatedAmount = false,
                )
            }
            val qtyRes = MoneyMath.parseScaledQty(newQty)
            if (qtyRes is MoneyParseResult.Ok && qtyRes.value <= 0L) {
                return@update base.copy(
                    amountText = if (cur.isAutoCalculatedAmount) "" else cur.amountText,
                    isAutoCalculatedAmount = false,
                )
            }
            val priceRes = if (cur.unitPriceText.isBlank()) null else MoneyMath.parseScaledPrice(cur.unitPriceText)
            if (qtyRes is MoneyParseResult.Ok && qtyRes.value > 0L && priceRes is MoneyParseResult.Ok && priceRes.value > 0L) {
                val grossMinor = MoneyMath.calcGrossMinor(qtyRes.value, priceRes.value, cur.currency)
                base.copy(
                    amountText = MoneyMath.formatCanonicalMinor(grossMinor, cur.currency),
                    isAutoCalculatedAmount = true,
                )
            } else {
                base.copy(isAutoCalculatedAmount = false)
            }
        }
    }

    /**
     * Round 6 H-01: Typing or editing unit price locks out background live-price overwrites
     * (`priceManuallyEdited = newPrice.isNotBlank()`) and recalculates whichever companion field
     * (Amount or Quantity) is currently auto-derived!
     */
    fun onUnitPriceChanged(newPrice: String) {
        _uiState.update { cur ->
            val base = cur.copy(
                unitPriceText = newPrice,
                priceManuallyEdited = newPrice.isNotBlank(),
                validationError = null,
            )
            if (newPrice.isBlank()) {
                return@update base.copy(
                    amountText = if (cur.isAutoCalculatedAmount) "" else cur.amountText,
                    isAutoCalculatedAmount = false,
                    quantityText = if (cur.isAutoCalculatedQuantity) "" else cur.quantityText,
                    isAutoCalculatedQuantity = false,
                )
            }
            val priceRes = MoneyMath.parseScaledPrice(newPrice)
            val opType = cur.eventType.uppercase()
            val isTradeMode = opType in setOf("BUY", "SELL", "OPENING_POSITION", "OPENING_SNAPSHOT")

            // If user entered Amount manually and did NOT manually override Quantity, re-derive Quantity!
            if (isTradeMode && cur.amountManuallyEdited && !cur.quantityManuallyEdited && cur.amountText.isNotBlank()) {
                val amtRes = MoneyMath.parseMinorUnits(cur.amountText, cur.currency)
                if (amtRes is MoneyParseResult.Ok && amtRes.value > 0L && priceRes is MoneyParseResult.Ok && priceRes.value > 0L) {
                    val derivedQtyScaled = deriveQtyScaledFromAmount(amtRes.value, priceRes.value, cur.currency)
                    if (derivedQtyScaled > 0L) {
                        return@update base.copy(
                            quantityText = formatDerivedQuantity(derivedQtyScaled),
                            isAutoCalculatedQuantity = true,
                        )
                    }
                }
                return@update base
            }

            val qtyRes = if (cur.quantityText.isBlank()) null else MoneyMath.parseScaledQty(cur.quantityText)
            if (qtyRes is MoneyParseResult.Ok && qtyRes.value > 0L && priceRes is MoneyParseResult.Ok && priceRes.value > 0L) {
                val grossMinor = MoneyMath.calcGrossMinor(qtyRes.value, priceRes.value, cur.currency)
                base.copy(
                    amountText = MoneyMath.formatCanonicalMinor(grossMinor, cur.currency),
                    amountManuallyEdited = false,
                    isAutoCalculatedAmount = true,
                )
            } else if (priceRes is MoneyParseResult.Ok && priceRes.value <= 0L) {
                base.copy(
                    amountText = if (cur.isAutoCalculatedAmount) "" else cur.amountText,
                    isAutoCalculatedAmount = false,
                )
            } else {
                base.copy(isAutoCalculatedAmount = false)
            }
        }
    }

    /**
     * Round 6 H-01 (R6-17): Typing Total Amount marks `amountManuallyEdited = newAmount.isNotBlank()`.
     * Continuously re-derives Quantity (`Amount / UnitPrice`) on EVERY keystroke (`1 -> 10 -> 100`
     * yields `0.1 -> 1 -> 10`) as long as `!cur.quantityManuallyEdited`!
     */
    fun onAmountChanged(newAmount: String) {
        _uiState.update { cur ->
            val base = cur.copy(
                amountText = newAmount,
                amountManuallyEdited = newAmount.isNotBlank(),
                isAutoCalculatedAmount = false,
                validationError = null,
            )
            val opType = cur.eventType.uppercase()
            val isTradeMode = opType in setOf("BUY", "SELL", "OPENING_POSITION", "OPENING_SNAPSHOT")
            if (isTradeMode && !cur.quantityManuallyEdited) {
                if (newAmount.isBlank()) {
                    return@update base.copy(
                        quantityText = if (cur.isAutoCalculatedQuantity) "" else cur.quantityText,
                        isAutoCalculatedQuantity = false,
                    )
                }
                if (cur.unitPriceText.isNotBlank()) {
                    val amtRes = MoneyMath.parseMinorUnits(newAmount, cur.currency)
                    val priceRes = MoneyMath.parseScaledPrice(cur.unitPriceText)
                    if (amtRes is MoneyParseResult.Ok && amtRes.value > 0L && priceRes is MoneyParseResult.Ok && priceRes.value > 0L) {
                        val derivedQtyScaled = deriveQtyScaledFromAmount(amtRes.value, priceRes.value, cur.currency)
                        if (derivedQtyScaled > 0L) {
                            return@update base.copy(
                                quantityText = formatDerivedQuantity(derivedQtyScaled),
                                isAutoCalculatedQuantity = true,
                            )
                        }
                    } else if (amtRes is MoneyParseResult.Ok && amtRes.value <= 0L) {
                        return@update base.copy(
                            quantityText = if (cur.isAutoCalculatedQuantity) "" else cur.quantityText,
                            isAutoCalculatedQuantity = false,
                        )
                    }
                }
            }
            base
        }
    }

    /**
     * Round 6 H-03 (R6-19): Switching to a historical trade date clears any auto-prefilled live price
     * so today's spot/NAV quote is NEVER silently saved as a historical execution price!
     */
    fun onBusinessDateChanged(newDate: String) {
        _uiState.update { cur ->
            val isPast = isHistoricalTradeDate(newDate)
            val clearAutoPrice = isPast && !cur.priceManuallyEdited && cur.referencePriceHint != null &&
                cur.unitPriceText == cur.referencePriceHint
            cur.copy(
                businessDate = newDate,
                unitPriceText = if (clearAutoPrice) "" else cur.unitPriceText,
                amountText = if (clearAutoPrice && cur.isAutoCalculatedAmount) "" else cur.amountText,
                isAutoCalculatedAmount = if (clearAutoPrice) false else cur.isAutoCalculatedAmount,
                quantityText = if (clearAutoPrice && cur.isAutoCalculatedQuantity) "" else cur.quantityText,
                isAutoCalculatedQuantity = if (clearAutoPrice) false else cur.isAutoCalculatedQuantity,
                validationError = null,
            )
        }
    }

    private fun isHistoricalTradeDate(dateStr: String): Boolean {
        val parsed = runCatching { LocalDate.parse(dateStr.trim()) }.getOrNull() ?: return false
        return parsed.isBefore(LocalDate.now())
    }

    // A06 + Round 6 H-03 + Addendum A1: Empty query shows ZERO bare catalog dumps; >=1 char runs local + live search!
    fun onSymbolSearchQueryChanged(query: String) {
        quoteFetchSeq.incrementAndGet()
        val trimmed = query.trim()
        _uiState.update { cur ->
            val changed = !cur.symbol.trim().equals(trimmed, ignoreCase = true)
            cur.copy(
                symbolSearchQuery = query,
                symbol = query,
                assetName = if (changed) "" else cur.assetName,
                unitPriceText = if (changed && !cur.priceManuallyEdited) "" else cur.unitPriceText,
                amountText = if (changed && cur.isAutoCalculatedAmount) "" else cur.amountText,
                isAutoCalculatedAmount = if (changed && cur.isAutoCalculatedAmount) false else cur.isAutoCalculatedAmount,
                quantityText = if (changed && cur.isAutoCalculatedQuantity) "" else cur.quantityText,
                isAutoCalculatedQuantity = if (changed && cur.isAutoCalculatedQuantity) false else cur.isAutoCalculatedQuantity,
                referencePriceHint = if (changed) null else cur.referencePriceHint,
                referencePriceSourceTag = if (changed) null else cur.referencePriceSourceTag,
                referencePriceDate = if (changed) null else cur.referencePriceDate,
                isFetchingReferencePrice = false,
                symbolSearchResults = if (trimmed.isEmpty()) emptyList() else cur.symbolSearchResults,
                isSearchingOnline = if (trimmed.isEmpty()) false else cur.isSearchingOnline,
                validationError = null,
            )
        }
        if (trimmed.isEmpty()) {
            searchQueryFlow.value = ""
            return
        }
        viewModelScope.launch {
            val localAssets = runCatching { container.accountRepo.listAssets() }.getOrDefault(emptyList())
            val localMatches = withContext(Dispatchers.Default) {
                container.symbolSearchService.searchLocal(trimmed, localAssets, limit = 15)
            }
            _uiState.update { cur ->
                if (cur.symbolSearchQuery.trim() == trimmed) cur.copy(symbolSearchResults = localMatches) else cur
            }
        }
        searchQueryFlow.value = trimmed
    }

    private suspend fun runOnlineSymbolSearchIfAllowed(query: String) {
        val trimmed = query.trim()
        if (trimmed.length < 2) {
            _uiState.update { it.copy(isSearchingOnline = false) }
            return
        }
        val allowOnline = container.preferencesRepo.preferences.value.allowOnlineSymbolSearch
        if (!allowOnline) {
            _uiState.update { it.copy(isSearchingOnline = false) }
            return
        }
        _uiState.update { it.copy(isSearchingOnline = true) }
        val localAssets = runCatching { container.accountRepo.listAssets() }.getOrDefault(emptyList())
        val online = runCatching {
            container.symbolSearchService.searchOnline(trimmed, allowOnline = true, limit = 15)
        }.getOrDefault(emptyList())
        val currentLocal = container.symbolSearchService.searchLocal(trimmed, localAssets, limit = 15)
        val merged = container.symbolSearchService.mergeLocalAndOnlineResults(currentLocal, online, limit = 20)
        // Guard against stale response if user already typed something else
        _uiState.update { cur ->
            if (cur.symbolSearchQuery.trim() == trimmed) {
                cur.copy(
                    symbolSearchResults = merged,
                    isSearchingOnline = false,
                )
            } else {
                cur.copy(isSearchingOnline = false)
            }
        }
    }

    // C09: "按方向找基金"
    fun discoverFundsByTheme(theme: String?) {
        _uiState.update { it.copy(activeFundDiscoveryTheme = theme) }
        if (theme.isNullOrBlank()) {
            _uiState.update { it.copy(fundDiscoveryResults = emptyList()) }
            return
        }
        viewModelScope.launch {
            val localAssets = runCatching { container.accountRepo.listAssets() }.getOrDefault(emptyList())
            val found = withContext(Dispatchers.Default) {
                container.symbolSearchService.findFundsByTheme(theme, localAssets)
            }
            _uiState.update { it.copy(fundDiscoveryResults = found) }
        }
    }

    // C09: "按公司找基金"
    fun discoverFundsByCompany(query: String) {
        _uiState.update { it.copy(fundCompanyQuery = query) }
        if (query.trim().length < 2) {
            _uiState.update { it.copy(fundDiscoveryResults = emptyList()) }
            return
        }
        viewModelScope.launch {
            val localAssets = runCatching { container.accountRepo.listAssets() }.getOrDefault(emptyList())
            val found = withContext(Dispatchers.Default) {
                container.symbolSearchService.findFundsHoldingSymbol(query, localAssets)
            }
            _uiState.update { it.copy(fundDiscoveryResults = found) }
        }
    }

    /**
     * A06 + Round 3: Picking a symbol result auto-fills symbol, name, market, currency, resets stale
     * manual-edit guards from any previous symbol, prefills cached/live reference price, and immediately
     * recalculates Total Amount if a quantity is already entered.
     */
    fun selectSearchResult(result: SymbolSearchResult) {
        val prefilledPrice = result.lastPriceScaled?.takeIf { it > 0L }?.let {
            MoneyMath.formatDisplayPrice(it)
        }
        val isOtcFund = result.market.equals("CN_OTC_FUND", ignoreCase = true)
        _uiState.update { cur ->
            val isPastDate = isHistoricalTradeDate(cur.businessDate)
            val initialPrice = if (isPastDate) "" else prefilledPrice.orEmpty()
            val updated = cur.copy(
                symbol = result.symbol,
                symbolSearchQuery = result.symbol,
                assetName = result.name,
                market = result.market,
                currency = result.currency,
                unitPriceText = initialPrice,
                priceManuallyEdited = false,
                quantityManuallyEdited = cur.quantityText.isNotBlank() && !cur.isAutoCalculatedQuantity,
                amountManuallyEdited = false,
                isAutoCalculatedAmount = false,
                isAutoCalculatedQuantity = false,
                amountText = if (cur.isAutoCalculatedAmount) "" else cur.amountText,
                cutoffWindow = if (isOtcFund && cur.cutoffWindow == null) "before_1500" else cur.cutoffWindow,
                symbolSearchResults = emptyList(),
                fundDiscoveryResults = emptyList(),
                referencePriceHint = if (isPastDate) null else prefilledPrice,
                referencePriceSourceTag = if (!isPastDate && prefilledPrice != null) "cache" else null,
                referencePriceDate = null,
                isFetchingReferencePrice = !isPastDate,
                validationError = null,
            )
            recomputeAutoAmountIfValid(updated)
        }

        if (!isHistoricalTradeDate(_uiState.value.businessDate)) {
            fetchAndApplyLiveReferencePrice(
                symbol = result.symbol,
                market = result.market,
                currency = result.currency,
                identityKey = result.identityKey,
            )
        }
    }

    private fun fetchAndApplyLiveReferencePrice(
        symbol: String,
        market: String,
        currency: String,
        identityKey: String? = null,
    ) {
        val cleanSymbol = symbol.trim()
        if (cleanSymbol.isEmpty()) return
        val reqSeq = quoteFetchSeq.incrementAndGet()

        viewModelScope.launch {
            val identity = InstrumentIdentityResolver.resolve(
                symbol = cleanSymbol,
                market = market,
                currencyOverride = currency,
            )

            // 1. Apply local SQLite cached snapshot immediately if available (0ms offline-first)
            val cached = withContext(Dispatchers.IO) {
                val quotes = runCatching { container.ledgerRepo.listQuoteSnapshots() }.getOrDefault(emptyMap())
                quotes[identityKey ?: identity.identityKey] ?: quotes[identity.identityKey]
            }
            if (cached != null && cached.priceScaled > 0L && quoteFetchSeq.get() == reqSeq) {
                applyFetchedReferencePrice(
                    expectedSymbol = cleanSymbol,
                    priceScaled = cached.priceScaled,
                    sourceTag = cached.source.ifBlank { "cache" },
                    priceDate = cached.marketTradeDate.takeIf { it.isNotBlank() },
                    stillFetching = true,
                )
            }

            // 2. Fetch fresh live quote from public market feeds (or opt-in Schwab)
            val allowOnline = quoteFetcher != null || container.preferencesRepo.preferences.value.allowOnlineSymbolSearch
            if (!allowOnline) {
                if (quoteFetchSeq.get() == reqSeq) {
                    _uiState.update { it.copy(isFetchingReferencePrice = false) }
                }
                return@launch
            }

            val fetched = withContext(Dispatchers.IO) {
                runCatching {
                    quoteFetcher?.invoke(identity) ?: container.marketQuoteService.fetchQuote(identity)
                }.getOrNull()
            }
            if (quoteFetchSeq.get() != reqSeq) return@launch

            if (fetched != null && fetched.priceScaled > 0L) {
                applyFetchedReferencePrice(
                    expectedSymbol = cleanSymbol,
                    priceScaled = fetched.priceScaled,
                    sourceTag = fetched.source.ifBlank { "public" },
                    priceDate = fetched.marketTradeDate.takeIf { it.isNotBlank() },
                    stillFetching = false,
                )
            } else {
                _uiState.update { it.copy(isFetchingReferencePrice = false) }
            }
        }
    }

    private fun applyFetchedReferencePrice(
        expectedSymbol: String,
        priceScaled: Long,
        sourceTag: String,
        priceDate: String? = null,
        stillFetching: Boolean,
    ) {
        val formatted = MoneyMath.formatDisplayPrice(priceScaled)
        _uiState.update { cur ->
            if (!cur.symbol.trim().equals(expectedSymbol, ignoreCase = true)) {
                return@update cur.copy(isFetchingReferencePrice = false)
            }
            // Round 6 H-03 (R6-19): NEVER auto-fill today's live price into a historical trade date!
            if (isHistoricalTradeDate(cur.businessDate)) {
                return@update cur.copy(isFetchingReferencePrice = false)
            }
            val withHint = cur.copy(
                referencePriceHint = formatted,
                referencePriceSourceTag = sourceTag,
                referencePriceDate = priceDate,
                isFetchingReferencePrice = stillFetching,
            )
            if (cur.priceManuallyEdited) {
                return@update withHint
            }
            val withPrice = withHint.copy(unitPriceText = formatted)
            if (cur.amountManuallyEdited && !cur.quantityManuallyEdited && cur.amountText.isNotBlank()) {
                val amtRes = MoneyMath.parseMinorUnits(cur.amountText, cur.currency)
                if (amtRes is MoneyParseResult.Ok && amtRes.value > 0L) {
                    val derivedQty = deriveQtyScaledFromAmount(amtRes.value, priceScaled, cur.currency)
                    if (derivedQty > 0L) {
                        return@update withPrice.copy(
                            quantityText = formatDerivedQuantity(derivedQty),
                            isAutoCalculatedQuantity = true,
                        )
                    }
                }
                withPrice
            } else if (cur.amountManuallyEdited) {
                withPrice
            } else {
                recomputeAutoAmountIfValid(withPrice)
            }
        }
    }

    private fun recomputeAutoAmountIfValid(state: QuickRecordFormState): QuickRecordFormState {
        if (state.quantityText.isBlank() || state.unitPriceText.isBlank()) return state
        val qtyRes = MoneyMath.parseScaledQty(state.quantityText)
        val priceRes = MoneyMath.parseScaledPrice(state.unitPriceText)
        return if (qtyRes is MoneyParseResult.Ok && qtyRes.value > 0L && priceRes is MoneyParseResult.Ok && priceRes.value > 0L) {
            val grossMinor = MoneyMath.calcGrossMinor(qtyRes.value, priceRes.value, state.currency)
            state.copy(
                amountText = MoneyMath.formatCanonicalMinor(grossMinor, state.currency),
                isAutoCalculatedAmount = true,
            )
        } else {
            state
        }
    }

    fun parseNaturalLanguageSentence() {
        val cur = _uiState.value
        if (cur.nlSentence.isBlank()) return
        val parsed = NlBookkeepingParser.parse(
            input = cur.nlSentence,
            defaultCurrency = cur.currency,
        )
        _uiState.update { state ->
            val next = state.copy(
                eventType = if (parsed.eventType == "NOTE") state.eventType else parsed.eventType,
                symbol = parsed.symbol ?: state.symbol,
                symbolSearchQuery = parsed.symbol ?: state.symbolSearchQuery,
                market = parsed.market ?: state.market,
                quantityText = parsed.quantity?.stripTrailingZeros()?.toPlainString() ?: state.quantityText,
                unitPriceText = parsed.unitPrice?.stripTrailingZeros()?.toPlainString() ?: state.unitPriceText,
                amountText = if (parsed.amountMinor > 0L) {
                    MoneyMath.formatCanonicalMinor(parsed.amountMinor, parsed.currency)
                } else {
                    state.amountText
                },
                priceManuallyEdited = parsed.unitPrice != null || state.priceManuallyEdited,
                amountManuallyEdited = parsed.amountMinor > 0L || state.amountManuallyEdited,
                isAutoCalculatedAmount = false,
                feeText = if (parsed.feeMinor > 0L) MoneyMath.formatCanonicalMinor(parsed.feeMinor, parsed.currency) else state.feeText,
                taxText = if (parsed.taxMinor > 0L) MoneyMath.formatCanonicalMinor(parsed.taxMinor, parsed.currency) else state.taxText,
                currency = parsed.currency,
                businessDate = parsed.eventDate,
                note = parsed.note,
                nlConfidencePct = (parsed.confidence * 100).toInt(),
                validationError = null,
            )
            if (parsed.amountMinor <= 0L) recomputeAutoAmountIfValid(next) else next
        }
    }

    /**
     * A09 + Round 3: Accepts optional [accountId] so quick actions from AssetDetailScreen always
     * preselect the exact holding account, and automatically fetches live price whenever [priceText]
     * is blank for a non-blank [symbol].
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
        val cleanSymbol = symbol.orEmpty().trim()
        val resolvedMarket = market?.takeIf { it.isNotBlank() } ?: _uiState.value.market
        val effectiveBizDate = businessDate.ifBlank { LocalDate.now().toString() }
        val isPastDate = isHistoricalTradeDate(effectiveBizDate)
        val effectivePriceText = if (isPastDate && priceText.isNullOrBlank()) null else priceText
        val hasExplicitPrice = !effectivePriceText.isNullOrBlank()
        val hasExplicitAmount = !amountText.isNullOrBlank()
        val hasExplicitQty = !quantityText.isNullOrBlank()
        quoteFetchSeq.incrementAndGet()

        _uiState.update { cur ->
            val resolvedAccountId = accountId?.takeIf { id -> cur.accounts.any { it.id == id } }
                ?: cur.selectedAccountId
            val updated = cur.copy(
                eventType = eventType.uppercase(),
                selectedAccountId = resolvedAccountId,
                symbol = cleanSymbol,
                symbolSearchQuery = cleanSymbol,
                market = resolvedMarket,
                assetName = name.orEmpty(),
                quantityText = quantityText.orEmpty(),
                unitPriceText = effectivePriceText.orEmpty(),
                amountText = amountText.orEmpty(),
                priceManuallyEdited = hasExplicitPrice,
                quantityManuallyEdited = hasExplicitQty,
                amountManuallyEdited = hasExplicitAmount,
                isAutoCalculatedAmount = false,
                isAutoCalculatedQuantity = false,
                referencePriceHint = effectivePriceText?.takeIf { it.isNotBlank() },
                referencePriceSourceTag = null,
                referencePriceDate = null,
                isFetchingReferencePrice = !hasExplicitPrice && !isPastDate && cleanSymbol.isNotEmpty(),
                currency = currency,
                businessDate = effectiveBizDate,
                note = note.orEmpty(),
                symbolSearchResults = emptyList(),
                validationError = null,
                pendingOverlapPreview = null,
                pendingOverlapSnapshot = null,
            )
            if (!hasExplicitAmount) recomputeAutoAmountIfValid(updated) else updated
        }

        if (!hasExplicitPrice && !isPastDate && cleanSymbol.isNotEmpty()) {
            fetchAndApplyLiveReferencePrice(
                symbol = cleanSymbol,
                market = resolvedMarket,
                currency = currency,
            )
        }
    }

    private fun buildInlineCreditCardMeta(cur: QuickRecordFormState, currency: String): CreditCardProfileMeta {
        val parsedLimit = cur.inlineCreditLimitText.trim().takeIf { it.isNotEmpty() }?.let { raw ->
            when (val r = MoneyMath.parseMinorUnits(raw, currency)) {
                is MoneyParseResult.Ok -> r.value.takeIf { it > 0L }
                is MoneyParseResult.Err -> null
            }
        }
        return CreditCardProfileCodec.normalize(
            CreditCardProfileMeta(
                issuer = cur.inlineCardIssuer.trim(),
                last4 = cur.inlineCardLast4.filter { it.isDigit() }.takeLast(4),
                creditLimitMinor = parsedLimit,
                billingDay = CreditCardProfileCodec.parseDayOfMonth(cur.inlineBillingDayText),
                dueDay = CreditCardProfileCodec.parseDayOfMonth(cur.inlineDueDayText),
                remindDaysBefore = CreditCardProfileCodec.parseRemindDaysText(cur.inlineCardRemindDaysText),
                reminderEnabled = cur.inlineCardReminderEnabled,
                repayMode = cur.inlineCardRepayMode,
                memo = cur.inlineCardMemo.trim(),
            ),
        )
    }

    fun createInlineAccountAndSelect() {
        val cur = _uiState.value
        val name = cur.inlineAccountName.trim()
        if (name.isEmpty()) {
            _uiState.update { it.copy(validationError = localizedMsg("Please enter an account name.", "请输入账户名称。")) }
            return
        }
        val cardMeta = if (cur.inlineAccountType == AccountType.CREDIT_CARD) {
            buildInlineCreditCardMeta(cur, cur.inlineAccountCurrency)
        } else {
            null
        }
        val cardMetaNote = cardMeta?.let { CreditCardProfileCodec.encode(it) }
        viewModelScope.launch {
            runCatching {
                container.accountRepo.createAccount(
                    name = name,
                    institution = cardMeta?.issuer.orEmpty(),
                    accountType = cur.inlineAccountType,
                    defaultCurrency = cur.inlineAccountCurrency,
                    defaultTrackingMode = AccountRepository.defaultTrackingModeFor(cur.inlineAccountType),
                    includeInInvestment = cur.inlineAccountType != AccountType.CREDIT_CARD,
                    notes = cardMetaNote,
                )
            }.onSuccess { acc ->
                val list = container.accountRepo.listAccounts(includeArchived = false)
                _uiState.update { state ->
                    state.copy(
                        accounts = list,
                        selectedAccountId = acc.id,
                        currency = acc.defaultCurrency,
                        inlineAccountName = "",
                        inlineCreditLimitText = "",
                        inlineBillingDayText = "",
                        inlineDueDayText = "",
                        inlineCardIssuer = "",
                        inlineCardLast4 = "",
                        inlineCardRepayMode = CreditCardProfileMeta.REPAY_MODE_MANUAL,
                        inlineCardReminderEnabled = true,
                        inlineCardRemindDaysText = "3, 1, 0",
                        inlineCardMemo = "",
                        validationError = null,
                    )
                }
            }.onFailure { err ->
                _uiState.update { it.copy(validationError = err.message) }
            }
        }
    }

    fun dismissOverlapPreview() {
        _uiState.update { it.copy(pendingOverlapPreview = null, pendingOverlapSnapshot = null) }
    }

    fun submit(confirmOverlapCalibration: Boolean = false) {
        val cur = _uiState.value
        if (cur.isSubmitting) return
        val isZh = container.preferencesRepo.preferences.value.locale == AppLocale.ZH_CN

        // Blank date defaults cleanly to today; only reject unparseable non-blank text
        val effectiveDate = cur.businessDate.trim().ifEmpty { LocalDate.now().toString() }
        val dateValid = runCatching { LocalDate.parse(effectiveDate) }.isSuccess
        if (!dateValid) {
            _uiState.update { it.copy(validationError = localizedMsg("Enter a valid date (YYYY-MM-DD).", "请输入合法日期（YYYY-MM-DD）。")) }
            return
        }

        viewModelScope.launch {
            // A10: Mutex prevents double-tap duplicate commits!
            if (!submitMutex.tryLock()) return@launch
            try {
                val snapshot = _uiState.value
                // Round 6 H-03: Validate ALL fields BEFORE auto-creating any default account so validation failure
                // NEVER leaves behind an orphan empty account!
                val opType = snapshot.eventType.uppercase()
                val isCashOnlyMode = opType in setOf(
                    "DEPOSIT", "WITHDRAW", "TRANSFER_INTERNAL", "DIVIDEND", "INTEREST", "FEE",
                    "CREDIT_CARD_SPEND", "CREDIT_CARD_REPAY",
                )

                val qtyScaled = if (!isCashOnlyMode && snapshot.quantityText.isNotBlank()) {
                    when (val r = MoneyMath.parseScaledQty(snapshot.quantityText)) {
                        is MoneyParseResult.Ok -> r.value
                        is MoneyParseResult.Err -> {
                            _uiState.update { it.copy(validationError = if (isZh) r.messageZh else r.messageEn) }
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
                            _uiState.update { it.copy(validationError = if (isZh) r.messageZh else r.messageEn) }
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
                            _uiState.update { it.copy(validationError = if (isZh) r.messageZh else r.messageEn) }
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
                            _uiState.update { it.copy(validationError = if (isZh) r.messageZh else r.messageEn) }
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
                            _uiState.update { it.copy(validationError = if (isZh) r.messageZh else r.messageEn) }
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
                    _uiState.update { it.copy(validationError = localizedMsg("Please select or enter a ticker symbol.", "请搜索或输入标的代码。")) }
                    return@launch
                }

                // Round 6 H-01: Pre-save fixed-precision consistency check between Qty × Price and explicit Total Amount!
                val isTradeConsistencyCheck = opType in setOf("BUY", "SELL", "OPENING_POSITION", "OPENING_SNAPSHOT")
                if (isTradeConsistencyCheck && qtyScaled > 0L && priceScaled > 0L && explicitAmountMinor != null && explicitAmountMinor > 0L) {
                    val expectedGross = MoneyMath.calcGrossMinor(qtyScaled, priceScaled, snapshot.currency)
                    val diff = kotlin.math.abs(explicitAmountMinor - expectedGross)
                    val tolerance = maxOf(5L, expectedGross / 100L) // <= 1% or 5 minor units rounding tolerance
                    if (diff > tolerance) {
                        _uiState.update {
                            it.copy(
                                validationError = localizedMsg(
                                    "Quantity × Unit Price does not match Total Amount. Please check and update one field.",
                                    "份额 × 单价与成交总额不一致，请核对后修改其中一项。",
                                ),
                            )
                        }
                        return@launch
                    }
                }

                if (opType == "TRANSFER_INTERNAL" || opType == "CREDIT_CARD_REPAY") {
                    val existingAccs = container.accountRepo.listAccounts(includeArchived = false)
                    val candidateFrom = snapshot.selectedAccountId.ifBlank { existingAccs.firstOrNull()?.id.orEmpty() }
                    val toAcc = snapshot.transferTargetAccountId
                    if (toAcc.isBlank() || toAcc == candidateFrom) {
                        _uiState.update {
                            it.copy(
                                validationError = if (opType == "CREDIT_CARD_REPAY") {
                                    localizedMsg("Select both a paying bank account and a credit card account.", "请选择付款银行卡与待还信用卡账户。")
                                } else {
                                    localizedMsg("Select a different destination account for transfer.", "请选择不同的转入账户。")
                                },
                            )
                        }
                        return@launch
                    }
                    if (opType == "CREDIT_CARD_REPAY" && grossMinor <= 0L) {
                        _uiState.update {
                            it.copy(validationError = localizedMsg("Enter a positive repayment amount.", "请输入大于 0 的还款金额。"))
                        }
                        return@launch
                    }
                }
                if (opType == "CREDIT_CARD_SPEND" && grossMinor <= 0L) {
                    _uiState.update {
                        it.copy(validationError = localizedMsg("Enter a positive credit card spend amount.", "请输入大于 0 的信用卡消费金额。"))
                    }
                    return@launch
                }

                // Validation passed! Now resolve or auto-create default account when 0 accounts exist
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
                        val autoCur = snapshot.currency.ifBlank { container.preferencesRepo.preferences.value.baseCurrency }
                        val inlineMeta = if (autoType == AccountType.CREDIT_CARD) {
                            buildInlineCreditCardMeta(snapshot, autoCur)
                        } else {
                            null
                        }
                        val created = container.accountRepo.createAccount(
                            name = autoName,
                            institution = inlineMeta?.issuer.orEmpty(),
                            accountType = autoType,
                            defaultCurrency = autoCur,
                            defaultTrackingMode = AccountRepository.defaultTrackingModeFor(autoType),
                            includeInInvestment = autoType != AccountType.CREDIT_CARD,
                            notes = inlineMeta?.let { CreditCardProfileCodec.encode(it) },
                        )
                        accountId = created.id
                    }
                }

                // Check as_of_date overlap against any existing opening snapshot
                val overlapTargetSnapshot = snapshot.pendingOverlapSnapshot
                val overlapTargetPreview = snapshot.pendingOverlapPreview
                if (!confirmOverlapCalibration && opType in setOf("BUY", "SELL") && snapshot.symbol.isNotBlank() && qtyScaled > 0L) {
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
                                    businessDate = effectiveDate,
                                    quantityScaled = qtyScaled,
                                    grossAmountMinor = grossMinor,
                                    feeMinor = feeMinor,
                                    taxMinor = taxMinor,
                                    currency = snapshot.currency,
                                ),
                            )
                            if (preview.overlapDetected) {
                                _uiState.update {
                                    it.copy(
                                        pendingOverlapPreview = preview,
                                        pendingOverlapSnapshot = anchor,
                                    )
                                }
                                return@launch
                            }
                        }
                    }
                }

                if (confirmOverlapCalibration && overlapTargetPreview?.exceedsSnapshotQty == true) {
                    _uiState.update {
                        it.copy(
                            pendingOverlapPreview = null,
                            pendingOverlapSnapshot = null,
                            validationError = localizedMsg(
                                "Backfilled buy quantity exceeds the opening snapshot. Update the opening snapshot or add the missing sell first.",
                                "补录买入数量大于期初快照数量，请先调整期初快照或补录中间卖出记录。",
                            ),
                        )
                    }
                    return@launch
                }

                _uiState.update {
                    it.copy(
                        isSubmitting = true,
                        businessDate = effectiveDate,
                        validationError = null,
                        pendingOverlapPreview = null,
                        pendingOverlapSnapshot = null,
                    )
                }

                val committedSymbol = snapshot.symbol.trim()
                val committedMarket = snapshot.market
                val committedCurrency = snapshot.currency

                runCatching {
                    when (opType) {
                        "CREDIT_CARD_SPEND" -> {
                            val receipt = container.ledgerRepo.recordCreditCardSpend(
                                creditCardAccountId = accountId,
                                amountMinor = grossMinor,
                                currency = committedCurrency,
                                businessDate = effectiveDate,
                                note = snapshot.note.trim().takeIf { it.isNotEmpty() },
                            )
                            receipt.eventId
                        }

                        "CREDIT_CARD_REPAY" -> {
                            val cardAccId = snapshot.transferTargetAccountId
                            require(cardAccId.isNotBlank() && cardAccId != accountId) {
                                localizedMsg("Select a different credit card account to repay.", "请选择不同的待还信用卡账户。")
                            }
                            container.ledgerRepo.recordCreditCardRepay(
                                fromAccountId = accountId,
                                creditCardAccountId = cardAccId,
                                amountMinor = grossMinor,
                                currency = committedCurrency,
                                businessDate = effectiveDate,
                                note = snapshot.note.trim().takeIf { it.isNotEmpty() },
                            )
                        }

                        "TRANSFER_INTERNAL" -> {
                            val toAcc = snapshot.transferTargetAccountId
                            require(toAcc.isNotBlank() && toAcc != accountId) {
                                localizedMsg("Select a different destination account for transfer.", "请选择不同的转入账户。")
                            }
                            container.ledgerRepo.recordAtomicTransfer(
                                fromAccountId = accountId,
                                toAccountId = toAcc,
                                businessDate = effectiveDate,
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
                                businessDate = effectiveDate,
                                note = snapshot.note.trim().takeIf { it.isNotEmpty() },
                            )
                            receipt.eventId
                        }

                        else -> {
                            val eventInput = RecordEconomicEventInput(
                                accountId = accountId,
                                eventType = opType,
                                businessDate = effectiveDate,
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
                    _uiState.update { state ->
                        state.copy(
                            isSubmitting = false,
                            selectedAccountId = accountId,
                            nlSentence = "",
                            nlConfidencePct = null,
                            quantityText = "",
                            unitPriceText = "",
                            amountText = "",
                            priceManuallyEdited = false,
                            quantityManuallyEdited = false,
                            amountManuallyEdited = false,
                            isAutoCalculatedAmount = false,
                            isAutoCalculatedQuantity = false,
                            referencePriceHint = null,
                            referencePriceSourceTag = null,
                            referencePriceDate = null,
                            feeText = "",
                            taxText = "",
                            note = "",
                            pendingConfirmation = false,
                            lastCommittedEventId = committedId,
                            showUndoBanner = opType !in setOf("TRANSFER_INTERNAL", "CREDIT_CARD_REPAY"),
                            validationError = null,
                        )
                    }
                }.onFailure { err ->
                    // Round 6 H-03 / R6-28: Never echo raw balances or holding share counts (Canary 8362517 zero-leak!)
                    val rawMsg = err.message.orEmpty()
                    val safeMsg = when {
                        rawMsg.contains("exceeds available holding", ignoreCase = true) ->
                            localizedMsg(
                                "Sell quantity exceeds available shares in this account.",
                                "卖出份额超过该账户当前可用持仓，请核对后再试。",
                            )
                        rawMsg.contains("Unknown account", ignoreCase = true) ->
                            localizedMsg("Please select a valid account.", "请选择有效账户。")
                        else -> localizedMsg("Commit failed. Please verify inputs and retry.", "记账提交失败，请核对输入后重试。")
                    }
                    _uiState.update { state ->
                        state.copy(
                            isSubmitting = false,
                            validationError = safeMsg,
                        )
                    }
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
                _uiState.update { it.copy(showUndoBanner = false, lastCommittedEventId = null) }
            }
        }
    }

    fun dismissUndoBanner() {
        _uiState.update { it.copy(showUndoBanner = false) }
    }

    private fun deriveQtyScaledFromAmount(amountMinor: Long, unitPriceScaled: Long, currency: String): Long {
        if (amountMinor <= 0L || unitPriceScaled <= 0L) return 0L
        val factor = BigInteger.valueOf(MoneyMath.currencyMinorFactor(currency))
        val num = BigInteger.valueOf(amountMinor)
            .multiply(BigInteger.valueOf(MoneyMath.QTY_SCALE))
            .multiply(BigInteger.valueOf(MoneyMath.PRICE_SCALE))
        val denom = BigInteger.valueOf(unitPriceScaled).multiply(factor)
        return runCatching {
            MoneyMath.mulDivHalfEven(num, BigInteger.ONE, denom).toLong()
        }.getOrDefault(0L)
    }

    private fun formatDerivedQuantity(qtyScaled: Long): String {
        val full = BigDecimal.valueOf(qtyScaled, MoneyMath.QTY_DECIMALS)
        val rounded4 = full.setScale(4, RoundingMode.HALF_EVEN).stripTrailingZeros()
        return if (rounded4.signum() > 0) {
            rounded4.toPlainString()
        } else {
            full.stripTrailingZeros().toPlainString()
        }
    }

    private fun localizedMsg(en: String, zh: String): String =
        if (container.preferencesRepo.preferences.value.locale == AppLocale.ZH_CN) zh else en
}
