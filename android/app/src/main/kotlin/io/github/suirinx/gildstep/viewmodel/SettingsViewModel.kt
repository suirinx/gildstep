package io.github.suirinx.gildstep.viewmodel

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import io.github.suirinx.gildstep.model.AccountRecord
import io.github.suirinx.gildstep.model.AppLocale
import io.github.suirinx.gildstep.model.AppThemePreset
import io.github.suirinx.gildstep.model.ColorConvention
import io.github.suirinx.gildstep.model.ThemeMode
import io.github.suirinx.gildstep.model.TrackingMode
import io.github.suirinx.gildstep.model.UserPreferences
import io.github.suirinx.gildstep.worker.SyncWorkScheduler
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.launch

data class SettingsUiState(
    val preferences: UserPreferences = UserPreferences(),
    val accounts: List<AccountRecord> = emptyList(),
    val autoBackupCount: Int = 0,
    val statusMessage: String? = null,
)

/**
 * Task-scoped ViewModel for Appearance, Locale, Base Currency, Valuation Timezone,
 * Fail-Closed Security (Mandatory PIN + Biometric), Account Tracking Modes, and Auto Backups.
 */
class SettingsViewModel(
    private val container: GildstepAppContainer,
) : ViewModel() {

    private val _uiState = MutableStateFlow(SettingsUiState())
    val uiState: StateFlow<SettingsUiState> = _uiState.asStateFlow()

    init {
        viewModelScope.launch {
            container.preferencesRepo.preferences.collectLatest { prefs ->
                _uiState.value = _uiState.value.copy(preferences = prefs)
            }
        }
        viewModelScope.launch {
            container.ledgerRepo.revisionFlow.collectLatest {
                refreshAccountsAndBackups()
            }
        }
    }

    fun refreshAccountsAndBackups() {
        viewModelScope.launch {
            if (container.recoveryGuard.isWriteBlocked) return@launch
            val accs = container.accountRepo.listAccounts(includeArchived = true)
            val backups = container.recoveryGuard.listAutomaticBackups().size
            _uiState.value = _uiState.value.copy(
                accounts = accs,
                autoBackupCount = backups,
            )
        }
    }

    fun setThemeMode(mode: ThemeMode) {
        viewModelScope.launch {
            container.preferencesRepo.update { it.copy(themeMode = mode) }
            container.refreshSafeWidgetStatusAsync()
        }
    }

    fun setThemePreset(preset: AppThemePreset) {
        viewModelScope.launch {
            container.preferencesRepo.update { it.copy(themePreset = preset) }
        }
    }

    fun setColorConvention(convention: ColorConvention) {
        viewModelScope.launch {
            container.preferencesRepo.update { it.copy(colorConvention = convention) }
            container.refreshSafeWidgetStatusAsync()
        }
    }

    fun setLocale(locale: AppLocale, onApplyLocale: (AppLocale) -> Unit) {
        viewModelScope.launch {
            container.preferencesRepo.update { it.copy(locale = locale) }
            onApplyLocale(locale)
        }
    }

    fun setBaseCurrency(currency: String) {
        viewModelScope.launch {
            container.preferencesRepo.update { it.copy(baseCurrency = currency) }
            container.ledgerRepo.notifyChanged()
        }
    }

    fun setValuationTimezone(tz: String) {
        viewModelScope.launch {
            container.preferencesRepo.update { it.copy(valuationTimezone = tz) }
        }
    }

    fun setPrivacyDefaultMasked(masked: Boolean) {
        viewModelScope.launch {
            container.preferencesRepo.update { it.copy(privacyDefaultMasked = masked) }
            container.setPrivacyMasked(masked)
        }
    }

    fun configureLocalPin(pin: String): Result<Unit> {
        val res = container.lockManager.configureLocalPin(pin)
        if (res.isSuccess) {
            viewModelScope.launch {
                container.preferencesRepo.update { it.copy(pinLockEnabled = true) }
            }
            _uiState.value = _uiState.value.copy(statusMessage = "PIN_CONFIGURED")
        } else {
            _uiState.value = _uiState.value.copy(statusMessage = res.exceptionOrNull()?.message)
        }
        return res
    }

    fun setBiometricLockEnabled(enabled: Boolean): Result<Unit> {
        val res = container.lockManager.setBiometricLockEnabled(enabled)
        if (res.isSuccess) {
            viewModelScope.launch {
                container.preferencesRepo.update { it.copy(biometricLockEnabled = enabled) }
            }
            _uiState.value = _uiState.value.copy(statusMessage = null)
        } else {
            _uiState.value = _uiState.value.copy(statusMessage = res.exceptionOrNull()?.message)
        }
        return res
    }

    fun setBackgroundSyncEnabled(enabled: Boolean) {
        viewModelScope.launch {
            container.preferencesRepo.update { it.copy(backgroundSyncEnabled = enabled) }
            SyncWorkScheduler.updatePeriodicSchedule(container.appContext, enabled)
        }
    }

    fun updateAccountTrackingMode(accountId: String, mode: TrackingMode) {
        viewModelScope.launch {
            container.accountRepo.updateAccount(accountId = accountId, defaultTrackingMode = mode)
        }
    }

    fun toggleAccountArchived(accountId: String, archived: Boolean) {
        viewModelScope.launch {
            container.accountRepo.updateAccount(accountId = accountId, archived = archived)
        }
    }
}
