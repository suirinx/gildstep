package io.github.suirinx.gildstep.viewmodel

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import io.github.suirinx.gildstep.model.ActivityPageItem
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.launch

data class LedgerUiState(
    val isLoading: Boolean = true,
    val items: List<ActivityPageItem> = emptyList(),
    val searchQuery: String = "",
    val eventTypeFilter: String? = null,
    val hasMore: Boolean = false,
    val selectedItem: ActivityPageItem? = null,
    val statusBanner: String? = null,
)

/**
 * Task-scoped ViewModel for the paginated Ledger tab (compact 2-line cards;
 * reversal and edit live cleanly inside the item detail overflow menu).
 */
class LedgerViewModel(
    private val container: GildstepAppContainer,
) : ViewModel() {

    private val pageSize = 50
    private var loadedOffset = 0

    private val _uiState = MutableStateFlow(LedgerUiState())
    val uiState: StateFlow<LedgerUiState> = _uiState.asStateFlow()

    init {
        viewModelScope.launch {
            container.ledgerRepo.revisionFlow.collectLatest {
                reload()
            }
        }
    }

    fun setSearchQuery(query: String) {
        _uiState.value = _uiState.value.copy(searchQuery = query)
        reload()
    }

    fun setEventTypeFilter(type: String?) {
        _uiState.value = _uiState.value.copy(eventTypeFilter = type)
        reload()
    }

    fun selectItem(item: ActivityPageItem?) {
        _uiState.value = _uiState.value.copy(selectedItem = item)
    }

    fun reverseEvent(eventId: String, reason: String) {
        viewModelScope.launch {
            runCatching {
                container.ledgerRepo.reverseEvent(eventId, reason.ifBlank { "User reversal" })
            }.onSuccess {
                _uiState.value = _uiState.value.copy(
                    selectedItem = null,
                    statusBanner = "REVERSED",
                )
            }.onFailure { err ->
                _uiState.value = _uiState.value.copy(statusBanner = err.message)
            }
        }
    }

    fun loadNextPage() {
        if (!_uiState.value.hasMore || _uiState.value.isLoading) return
        viewModelScope.launch {
            val cur = _uiState.value
            val nextBatch = container.ledgerRepo.queryActivityPage(
                limit = pageSize,
                offset = loadedOffset,
                searchQuery = cur.searchQuery.takeIf { it.isNotBlank() },
                eventTypeFilter = cur.eventTypeFilter,
            )
            loadedOffset += nextBatch.size
            _uiState.value = cur.copy(
                items = cur.items + nextBatch,
                hasMore = nextBatch.size == pageSize,
            )
        }
    }

    fun reload() {
        viewModelScope.launch {
            if (container.recoveryGuard.isWriteBlocked) return@launch
            val cur = _uiState.value
            loadedOffset = 0
            val firstPage = container.ledgerRepo.queryActivityPage(
                limit = pageSize,
                offset = 0,
                searchQuery = cur.searchQuery.takeIf { it.isNotBlank() },
                eventTypeFilter = cur.eventTypeFilter,
            )
            loadedOffset = firstPage.size
            _uiState.value = cur.copy(
                isLoading = false,
                items = firstPage,
                hasMore = firstPage.size == pageSize,
            )
        }
    }
}
