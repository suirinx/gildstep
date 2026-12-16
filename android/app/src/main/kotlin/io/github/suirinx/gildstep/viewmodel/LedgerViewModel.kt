package io.github.suirinx.gildstep.viewmodel

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import io.github.suirinx.gildstep.data.repositories.RecordEconomicEventInput
import io.github.suirinx.gildstep.domain.money.MoneyMath
import io.github.suirinx.gildstep.domain.money.MoneyParseResult
import io.github.suirinx.gildstep.model.ActivityPageItem
import io.github.suirinx.gildstep.model.AppLocale
import java.time.LocalDate
import kotlinx.coroutines.FlowPreview
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.debounce
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class LedgerUiState(
    val isLoading: Boolean = true,
    val items: List<ActivityPageItem> = emptyList(),
    val searchQuery: String = "",
    val eventTypeFilter: String? = null,
    val hasMore: Boolean = false,
    val selectedItem: ActivityPageItem? = null,
    val isEditingItem: Boolean = false,
    val editDateText: String = "",
    val editAmountText: String = "",
    val editQtyText: String = "",
    val editPriceText: String = "",
    val editFeeText: String = "",
    val editNoteText: String = "",
    val editError: String? = null,
    val isMutating: Boolean = false,
    val statusBanner: String? = null,
)

/**
 * Task-scoped ViewModel for the paginated Ledger tab:
 * - B16: 250ms debounced search query.
 * - P0-10 / A13: Atomic two-leg `TRANSFER_INTERNAL` reversal & atomic Transaction Edit (reverse + replace).
 * - B12: Executes cleanly inside `collectLatest` without inner-launch race leaks.
 */
@OptIn(FlowPreview::class)
class LedgerViewModel(
    private val container: GildstepAppContainer,
) : ViewModel() {

    private val pageSize = 50
    private var loadedOffset = 0

    private val _uiState = MutableStateFlow(LedgerUiState())
    val uiState: StateFlow<LedgerUiState> = _uiState.asStateFlow()

    private val searchFlow = MutableStateFlow("")
    private val filterFlow = MutableStateFlow<String?>(null)
    private val manualTrigger = MutableStateFlow(0L)

    init {
        viewModelScope.launch {
            combine(
                container.ledgerRevision,
                searchFlow.debounce(250L),
                filterFlow,
                manualTrigger,
            ) { _, query, filter, _ -> query to filter }.collectLatest { (query, filter) ->
                loadFirstPage(query, filter)
            }
        }
    }

    fun setSearchQuery(query: String) {
        _uiState.value = _uiState.value.copy(searchQuery = query)
        searchFlow.value = query
    }

    fun setEventTypeFilter(type: String?) {
        _uiState.value = _uiState.value.copy(eventTypeFilter = type)
        filterFlow.value = type
    }

    fun selectItem(item: ActivityPageItem?) {
        _uiState.value = _uiState.value.copy(
            selectedItem = item,
            isEditingItem = false,
            editError = null,
        )
    }

    fun beginEditSelectedItem() {
        val item = _uiState.value.selectedItem ?: return
        _uiState.value = _uiState.value.copy(
            isEditingItem = true,
            editDateText = item.event.businessDate,
            editAmountText = MoneyMath.formatCanonicalMinor(kotlin.math.abs(item.grossAmountMinor), item.currency),
            editQtyText = item.quantityScaled?.let { MoneyMath.formatCanonicalQty(kotlin.math.abs(it)) }.orEmpty(),
            editPriceText = item.unitPriceScaled?.let { MoneyMath.formatCanonicalPrice(it) }.orEmpty(),
            editFeeText = if (item.feeMinor > 0L) MoneyMath.formatCanonicalMinor(item.feeMinor, item.currency) else "",
            editNoteText = item.event.note.orEmpty(),
            editError = null,
        )
    }

    fun cancelEdit() {
        _uiState.value = _uiState.value.copy(isEditingItem = false, editError = null)
    }

    fun updateEditFields(transform: (LedgerUiState) -> LedgerUiState) {
        _uiState.value = transform(_uiState.value).copy(editError = null)
    }

    fun commitAtomicEdit() {
        val cur = _uiState.value
        val item = cur.selectedItem ?: return
        if (cur.isMutating) return
        val isZh = container.preferencesRepo.preferences.value.locale == AppLocale.ZH_CN

        if (runCatching { LocalDate.parse(cur.editDateText.trim()) }.isFailure) {
            _uiState.value = cur.copy(editError = if (isZh) "请输入合法日期（YYYY-MM-DD）。" else "Enter a valid date (YYYY-MM-DD).")
            return
        }

        val amountMinor = when (val r = MoneyMath.parseMinorUnits(cur.editAmountText, item.currency)) {
            is MoneyParseResult.Ok -> r.value
            is MoneyParseResult.Err -> {
                _uiState.value = cur.copy(editError = if (isZh) r.messageZh else r.messageEn)
                return
            }
        }
        val qtyScaled = if (cur.editQtyText.isNotBlank()) {
            when (val r = MoneyMath.parseScaledQty(cur.editQtyText)) {
                is MoneyParseResult.Ok -> r.value
                is MoneyParseResult.Err -> {
                    _uiState.value = cur.copy(editError = if (isZh) r.messageZh else r.messageEn)
                    return
                }
            }
        } else {
            0L
        }
        val priceScaled = if (cur.editPriceText.isNotBlank()) {
            when (val r = MoneyMath.parseScaledPrice(cur.editPriceText)) {
                is MoneyParseResult.Ok -> r.value
                is MoneyParseResult.Err -> {
                    _uiState.value = cur.copy(editError = if (isZh) r.messageZh else r.messageEn)
                    return
                }
            }
        } else {
            0L
        }
        val feeMinor = if (cur.editFeeText.isNotBlank()) {
            when (val r = MoneyMath.parseMinorUnits(cur.editFeeText, item.currency)) {
                is MoneyParseResult.Ok -> r.value
                is MoneyParseResult.Err -> {
                    _uiState.value = cur.copy(editError = if (isZh) r.messageZh else r.messageEn)
                    return
                }
            }
        } else {
            0L
        }

        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(isMutating = true, editError = null)
            runCatching {
                val asset = container.accountRepo.listAssets().firstOrNull {
                    it.accountId == item.accountId && it.symbol.equals(item.symbol, ignoreCase = true)
                }
                container.ledgerRepo.editEventAtomically(
                    targetEventId = item.event.id,
                    replacementInput = RecordEconomicEventInput(
                        accountId = item.accountId,
                        eventType = item.event.eventType,
                        businessDate = cur.editDateText.trim(),
                        currency = item.currency,
                        symbol = item.symbol,
                        market = item.market ?: asset?.market ?: "CN_A",
                        assetName = item.assetName,
                        quantityScaled = qtyScaled,
                        unitPriceScaled = priceScaled,
                        grossAmountMinor = amountMinor,
                        feeMinor = feeMinor,
                        taxMinor = item.taxMinor,
                        source = "edit",
                        note = cur.editNoteText.trim().takeIf { it.isNotEmpty() },
                    ),
                    reason = "Atomic edit",
                )
            }.onSuccess {
                _uiState.value = _uiState.value.copy(
                    isMutating = false,
                    isEditingItem = false,
                    selectedItem = null,
                    statusBanner = "EDITED",
                )
            }.onFailure { err ->
                _uiState.value = _uiState.value.copy(
                    isMutating = false,
                    editError = err.message ?: "Edit failed",
                )
            }
        }
    }

    fun reverseEvent(eventId: String, reason: String) {
        if (_uiState.value.isMutating) return
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(isMutating = true)
            runCatching {
                container.ledgerRepo.reverseEvent(eventId, reason.ifBlank { "User reversal" })
            }.onSuccess {
                _uiState.value = _uiState.value.copy(
                    isMutating = false,
                    isEditingItem = false,
                    selectedItem = null,
                    statusBanner = "REVERSED",
                )
            }.onFailure { err ->
                _uiState.value = _uiState.value.copy(
                    isMutating = false,
                    statusBanner = err.message,
                )
            }
        }
    }

    fun clearStatusBanner() {
        _uiState.value = _uiState.value.copy(statusBanner = null)
    }

    fun loadNextPage() {
        if (!_uiState.value.hasMore || _uiState.value.isLoading) return
        viewModelScope.launch {
            val query = _uiState.value.searchQuery
            val filter = _uiState.value.eventTypeFilter
            val nextBatch = container.ledgerRepo.queryActivityPage(
                limit = pageSize,
                offset = loadedOffset,
                searchQuery = query.takeIf { it.isNotBlank() },
                eventTypeFilter = filter,
            )
            loadedOffset += nextBatch.size
            _uiState.update { current ->
                if (current.searchQuery != query || current.eventTypeFilter != filter) {
                    current
                } else {
                    current.copy(
                        items = current.items + nextBatch,
                        hasMore = nextBatch.size == pageSize,
                    )
                }
            }
        }
    }

    fun reload() {
        manualTrigger.value += 1L
    }

    private suspend fun loadFirstPage(query: String, filter: String?) {
        if (container.recoveryGuard.isWriteBlocked) return
        loadedOffset = 0
        val firstPage = container.ledgerRepo.queryActivityPage(
            limit = pageSize,
            offset = 0,
            searchQuery = query.takeIf { it.isNotBlank() },
            eventTypeFilter = filter,
        )
        loadedOffset = firstPage.size
        _uiState.value = _uiState.value.copy(
            isLoading = false,
            items = firstPage,
            hasMore = firstPage.size == pageSize,
        )
    }
}
