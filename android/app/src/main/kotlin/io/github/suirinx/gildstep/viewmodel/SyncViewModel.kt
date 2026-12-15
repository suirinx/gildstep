package io.github.suirinx.gildstep.viewmodel

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import io.github.suirinx.gildstep.model.AutoBackupTrigger
import io.github.suirinx.gildstep.model.SyncConflictRecord
import io.github.suirinx.gildstep.model.SyncCursorRecord
import io.github.suirinx.gildstep.model.SyncTransportConfigRecord
import io.github.suirinx.gildstep.model.TrustedDeviceRecord
import java.time.Instant
import java.util.UUID
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.launch

data class SyncUiState(
    val isLoading: Boolean = true,
    val ledgerIdShort: String = "",
    val pendingOutboxCount: Int = 0,
    val openConflicts: List<SyncConflictRecord> = emptyList(),
    val trustedDevices: List<TrustedDeviceRecord> = emptyList(),
    val transportConfigs: List<SyncTransportConfigRecord> = emptyList(),
    val cursors: List<SyncCursorRecord> = emptyList(),
    val syncAndOAuthLockedByKeystore: Boolean = false,
    val googleDriveClientConfigured: Boolean = false,
    val lastBackupAt: String? = null,
    val statusNotice: String? = null,
)

/**
 * Task-scoped ViewModel for Multi-Device Sync, Conflict Resolution, Trusted Devices,
 * and Local/Portable Backup (ready to connect Peer Sync Coordinator in Task 12 & GDrive/Tailscale in Tasks 14–15).
 */
class SyncViewModel(
    private val container: GildstepAppContainer,
) : ViewModel() {

    private val _uiState = MutableStateFlow(SyncUiState())
    val uiState: StateFlow<SyncUiState> = _uiState.asStateFlow()

    init {
        viewModelScope.launch {
            container.ledgerRepo.revisionFlow.collectLatest {
                refresh()
            }
        }
    }

    fun resolveConflictOneClick(conflictId: String, choice: String) {
        viewModelScope.launch {
            runCatching {
                val resOpId = "op-resolve-${UUID.randomUUID().toString().take(10)}"
                container.syncStateRepo.resolveConflict(
                    conflictId = conflictId,
                    decisionJson = """{"choice":"$choice","resolvedAt":"${Instant.now()}"}""",
                    resolutionOpId = resOpId,
                )
            }.onSuccess {
                _uiState.value = _uiState.value.copy(statusNotice = "CONFLICT_RESOLVED")
                refresh()
            }.onFailure { err ->
                _uiState.value = _uiState.value.copy(statusNotice = err.message)
            }
        }
    }

    fun triggerLocalAutoBackup() {
        viewModelScope.launch {
            runCatching {
                val receipt = container.recoveryGuard.createAutomaticLocalBackup(
                    dbHelper = container.ledgerDbHelper,
                    trigger = AutoBackupTrigger.DAILY,
                )
                container.preferencesRepo.update {
                    it.copy(lastBackupAt = receipt.createdAtUtc, lastBackupPath = receipt.file.name)
                }
                receipt
            }.onSuccess {
                _uiState.value = _uiState.value.copy(statusNotice = "BACKUP_SAVED")
                refresh()
            }.onFailure { err ->
                _uiState.value = _uiState.value.copy(statusNotice = err.message)
            }
        }
    }

    fun refresh() {
        viewModelScope.launch {
            if (container.recoveryGuard.isWriteBlocked) return@launch
            val ledgerId = container.ledgerRepo.getLedgerId().orEmpty()
            val prefs = container.preferencesRepo.preferences.value
            _uiState.value = SyncUiState(
                isLoading = false,
                ledgerIdShort = ledgerId.take(8),
                pendingOutboxCount = container.syncStateRepo.countPendingOutbox(),
                openConflicts = container.syncStateRepo.listOpenConflicts(),
                trustedDevices = container.syncStateRepo.listTrustedDevices(),
                transportConfigs = container.syncStateRepo.listTransportConfigs(),
                cursors = container.syncStateRepo.listCursors(),
                syncAndOAuthLockedByKeystore = container.lockManager.state.value.syncAndOAuthLocked,
                googleDriveClientConfigured = false, // Honest prebuilt disclosure until build-injected
                lastBackupAt = prefs.lastBackupAt,
                statusNotice = _uiState.value.statusNotice,
            )
        }
    }
}
