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
import io.github.suirinx.gildstep.model.AccountRecord
import io.github.suirinx.gildstep.model.AccountType
import io.github.suirinx.gildstep.model.AppLocale
import io.github.suirinx.gildstep.model.HoldingsSnapshotRecord
import io.github.suirinx.gildstep.model.TrackingMode
import java.time.LocalDate
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.launch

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
 * - Immediate commit into local SQLite WAL (Product Invariant #1)
 * - 1-sentence offline NL entry
 * - Paste sanitization + zero-digit-leak validation errors (Privacy Blur canary 8362517 safe!)
 * - Inline minimal account creation when no accounts exist
 * - Opening snapshot `as_of_date` overlap detection & calibration preview before commit
 * - 1-tap Undo (reverses just-committed event cleanly)
 */
class QuickRecordViewModel(
    private val container: GildstepAppContainer,
) : ViewModel() {

    private val _uiState = MutableStateFlow(QuickRecordFormState())
    val uiState: StateFlow<QuickRecordFormState> = _uiState.asStateFlow()

    init {
        viewModelScope.launch {
            container.ledgerRepo.revisionFlow.collectLatest {
                refreshAccounts()
            }
        }
    }

    fun refreshAccounts() {
        viewModelScope.launch {
            if (container.recoveryGuard.isWriteBlocked) return@launch
            val list = container.accountRepo.listAccounts(includeArchived = false)
            val cur = _uiState.value
            val selected = cur.selectedAccountId.takeIf { id -> list.any { it.id == id } }
                ?: list.firstOrNull()?.id.orEmpty()
            val target = cur.transferTargetAccountId.takeIf { id -> list.any { it.id == id && it.id != selected } }
                ?: list.firstOrNull { it.id != selected }?.id.orEmpty()
            _uiState.value = cur.copy(
                accounts = list,
                selectedAccountId = selected,
                transferTargetAccountId = target,
            )
        }
    }

    fun updateField(transform: (QuickRecordFormState) -> QuickRecordFormState) {
        _uiState.value = transform(_uiState.value).copy(validationError = null)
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
    ) {
        _uiState.value = _uiState.value.copy(
            eventType = eventType,
            symbol = symbol.orEmpty(),
            market = market ?: _uiState.value.market,
            assetName = name.orEmpty(),
            quantityText = quantityText.orEmpty(),
            unitPriceText = priceText.orEmpty(),
            amountText = amountText.orEmpty(),
            currency = currency,
            businessDate = businessDate,
            note = note.orEmpty(),
            validationError = null,
            pendingOverlapPreview = null,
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
        val isZh = container.preferencesRepo.preferences.value.locale == AppLocale.ZH_CN

        // Date validation
        val dateValid = runCatching { LocalDate.parse(cur.businessDate.trim()) }.isSuccess
        if (!dateValid) {
            _uiState.value = cur.copy(validationError = localizedMsg("Enter a valid date (YYYY-MM-DD).", "请输入合法日期（YYYY-MM-DD）。"))
            return
        }

        viewModelScope.launch {
            // Auto-create inline account if user filled inline fields when no accounts exist
            var accountId = cur.selectedAccountId
            if (accountId.isBlank()) {
                if (cur.inlineAccountName.trim().isNotEmpty()) {
                    val created = container.accountRepo.createAccount(
                        name = cur.inlineAccountName.trim(),
                        accountType = cur.inlineAccountType,
                        defaultCurrency = cur.inlineAccountCurrency,
                        defaultTrackingMode = AccountRepository.defaultTrackingModeFor(cur.inlineAccountType),
                    )
                    accountId = created.id
                } else {
                    _uiState.value = cur.copy(validationError = localizedMsg("Please select or create an account first.", "请先选择或快速新建一个账户。"))
                    return@launch
                }
            }

            // Parse & sanitize all numeric fields with ZERO-DIGIT-LEAK errors!
            val qtyScaled = if (cur.quantityText.isNotBlank()) {
                when (val r = MoneyMath.parseScaledQty(cur.quantityText)) {
                    is MoneyParseResult.Ok -> r.value
                    is MoneyParseResult.Err -> {
                        _uiState.value = cur.copy(validationError = if (isZh) r.messageZh else r.messageEn)
                        return@launch
                    }
                }
            } else {
                0L
            }

            val priceScaled = if (cur.unitPriceText.isNotBlank()) {
                when (val r = MoneyMath.parseScaledPrice(cur.unitPriceText)) {
                    is MoneyParseResult.Ok -> r.value
                    is MoneyParseResult.Err -> {
                        _uiState.value = cur.copy(validationError = if (isZh) r.messageZh else r.messageEn)
                        return@launch
                    }
                }
            } else {
                0L
            }

            val explicitAmountMinor = if (cur.amountText.isNotBlank()) {
                when (val r = MoneyMath.parseMinorUnits(cur.amountText, cur.currency)) {
                    is MoneyParseResult.Ok -> r.value
                    is MoneyParseResult.Err -> {
                        _uiState.value = cur.copy(validationError = if (isZh) r.messageZh else r.messageEn)
                        return@launch
                    }
                }
            } else {
                null
            }

            val feeMinor = if (cur.feeText.isNotBlank()) {
                when (val r = MoneyMath.parseMinorUnits(cur.feeText, cur.currency)) {
                    is MoneyParseResult.Ok -> r.value
                    is MoneyParseResult.Err -> {
                        _uiState.value = cur.copy(validationError = if (isZh) r.messageZh else r.messageEn)
                        return@launch
                    }
                }
            } else {
                0L
            }

            val taxMinor = if (cur.taxText.isNotBlank()) {
                when (val r = MoneyMath.parseMinorUnits(cur.taxText, cur.currency)) {
                    is MoneyParseResult.Ok -> r.value
                    is MoneyParseResult.Err -> {
                        _uiState.value = cur.copy(validationError = if (isZh) r.messageZh else r.messageEn)
                        return@launch
                    }
                }
            } else {
                0L
            }

            val grossMinor = explicitAmountMinor
                ?: if (qtyScaled > 0L && priceScaled > 0L) {
                    MoneyMath.calcGrossMinor(qtyScaled, priceScaled, cur.currency)
                } else {
                    0L
                }

            val opType = cur.eventType.uppercase()
            if (opType in setOf("BUY", "SELL", "OPENING_SNAPSHOT", "OPENING_POSITION") && cur.symbol.trim().isEmpty()) {
                _uiState.value = cur.copy(validationError = localizedMsg("Please enter a ticker symbol.", "请输入标的代码。"))
                return@launch
            }
            if (grossMinor <= 0L && qtyScaled <= 0L) {
                _uiState.value = cur.copy(validationError = localizedMsg("Enter a positive quantity or amount.", "请输入大于零的数量或金额。"))
                return@launch
            }

            // Check as_of_date overlap against any existing opening snapshot (Review Focus #4!)
            val overlapTargetSnapshot = cur.pendingOverlapSnapshot
            val overlapTargetPreview = cur.pendingOverlapPreview
            if (!confirmOverlapCalibration && opType in setOf("BUY", "SELL") && cur.symbol.isNotBlank()) {
                val resolved = InstrumentIdentityResolver.resolve(cur.symbol.trim(), cur.market)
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
                                businessDate = cur.businessDate.trim(),
                                quantityScaled = qtyScaled,
                                grossAmountMinor = grossMinor,
                                feeMinor = feeMinor,
                                taxMinor = taxMinor,
                                currency = cur.currency,
                            ),
                        )
                        if (preview.overlapDetected) {
                            _uiState.value = cur.copy(
                                pendingOverlapPreview = preview,
                                pendingOverlapSnapshot = anchor,
                            )
                            return@launch
                        }
                    }
                }
            }

            if (confirmOverlapCalibration && overlapTargetPreview?.exceedsSnapshotQty == true) {
                _uiState.value = cur.copy(
                    pendingOverlapPreview = null,
                    pendingOverlapSnapshot = null,
                    validationError = localizedMsg(
                        "Backfilled buy quantity exceeds the opening snapshot. Update the opening snapshot or add the missing sell first.",
                        "补录买入数量大于期初快照数量，请先调整期初快照或补录中间卖出记录。",
                    ),
                )
                return@launch
            }

            _uiState.value = cur.copy(
                isSubmitting = true,
                validationError = null,
                pendingOverlapPreview = null,
                pendingOverlapSnapshot = null,
            )

            runCatching {
                if (opType == "TRANSFER_INTERNAL") {
                    val toAcc = cur.transferTargetAccountId
                    require(toAcc.isNotBlank() && toAcc != accountId) {
                        localizedMsg("Select a different destination account for transfer.", "请选择不同的转入账户。")
                    }
                    container.ledgerRepo.recordAtomicTransfer(
                        fromAccountId = accountId,
                        toAccountId = toAcc,
                        businessDate = cur.businessDate.trim(),
                        fromCurrency = cur.currency,
                        fromAmountMinor = grossMinor,
                        feeMinor = feeMinor,
                        note = cur.note.takeIf { it.isNotBlank() },
                    )
                } else {
                    val eventInput = RecordEconomicEventInput(
                        accountId = accountId,
                        eventType = opType,
                        businessDate = cur.businessDate.trim(),
                        currency = cur.currency,
                        symbol = cur.symbol.trim().takeIf { it.isNotEmpty() },
                        market = cur.market,
                        assetName = cur.assetName.trim().takeIf { it.isNotEmpty() },
                        quantityScaled = qtyScaled,
                        unitPriceScaled = priceScaled,
                        grossAmountMinor = grossMinor,
                        feeMinor = feeMinor,
                        taxMinor = taxMinor,
                        source = if (cur.nlConfidencePct != null) "nl" else "manual",
                        note = cur.note.trim().takeIf { it.isNotEmpty() },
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
            }.onSuccess { committedId ->
                container.refreshSafeWidgetStatusAsync()
                _uiState.value = _uiState.value.copy(
                    isSubmitting = false,
                    nlSentence = "",
                    nlConfidencePct = null,
                    quantityText = "",
                    unitPriceText = "",
                    amountText = "",
                    feeText = "",
                    taxText = "",
                    note = "",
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
