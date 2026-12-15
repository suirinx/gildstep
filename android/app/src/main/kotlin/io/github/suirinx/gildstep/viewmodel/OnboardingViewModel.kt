package io.github.suirinx.gildstep.viewmodel

import androidx.appcompat.app.AppCompatDelegate
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import io.github.suirinx.gildstep.model.AccountType
import io.github.suirinx.gildstep.model.AppLocale
import io.github.suirinx.gildstep.model.ColorConvention
import io.github.suirinx.gildstep.model.ThemeMode
import io.github.suirinx.gildstep.model.TrackingMode
import java.time.ZoneId
import java.util.Locale
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

private fun detectInitialAppLocale(): AppLocale {
    val appLocales = runCatching { AppCompatDelegate.getApplicationLocales() }.getOrNull()
    val effective = if (appLocales != null && !appLocales.isEmpty) appLocales[0] else Locale.getDefault()
    return if (effective?.language.equals("zh", ignoreCase = true)) AppLocale.ZH_CN else AppLocale.EN
}

data class OnboardingUiState(
    val step: Int = 1, // 1 = Start, 2 = 5 Smart-Default Preferences, 3 = First Asset (skippable)
    val locale: AppLocale = detectInitialAppLocale(),
    val baseCurrency: String = if (detectInitialAppLocale() == AppLocale.ZH_CN) "CNY" else "USD",
    val colorConvention: ColorConvention = if (detectInitialAppLocale() == AppLocale.ZH_CN) ColorConvention.CN_RED_UP else ColorConvention.INTL_GREEN_UP,
    val themeMode: ThemeMode = ThemeMode.DARK,
    val valuationTimezone: String = runCatching { ZoneId.systemDefault().id }.getOrDefault("Asia/Shanghai"),
    val isBusy: Boolean = false,
    val errorMessage: String? = null,
    val completed: Boolean = false,
)

/**
 * Task-scoped ViewModel for Zero-Demo 3-Step Self-Guided Onboarding (Spec §4.2):
 * Step 1: Create new ledger OR Open/Restore existing ledger
 * Step 2: 5 smart-default preferences (Language, Base Currency, P&L Colors, Theme, Valuation Timezone)
 * Step 3: Task-oriented first asset entry (with inline minimal account creation) or Skip
 */
class OnboardingViewModel(
    private val container: GildstepAppContainer,
) : ViewModel() {

    private val _uiState = MutableStateFlow(OnboardingUiState())
    val uiState: StateFlow<OnboardingUiState> = _uiState.asStateFlow()

    fun setLocale(locale: AppLocale) {
        _uiState.value = _uiState.value.copy(locale = locale)
    }

    fun setBaseCurrency(currency: String) {
        _uiState.value = _uiState.value.copy(baseCurrency = currency)
    }

    fun setColorConvention(convention: ColorConvention) {
        _uiState.value = _uiState.value.copy(colorConvention = convention)
    }

    fun setThemeMode(mode: ThemeMode) {
        _uiState.value = _uiState.value.copy(themeMode = mode)
    }

    fun setValuationTimezone(tz: String) {
        _uiState.value = _uiState.value.copy(valuationTimezone = tz)
    }

    fun startNewLedger() {
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(isBusy = true, errorMessage = null)
            runCatching {
                container.ledgerRepo.initializeFreshVaultIdentity()
                val cur = _uiState.value
                container.preferencesRepo.update { prefs ->
                    prefs.copy(
                        locale = cur.locale,
                        baseCurrency = cur.baseCurrency,
                        colorConvention = cur.colorConvention,
                        themeMode = cur.themeMode,
                        valuationTimezone = cur.valuationTimezone,
                        onboardingCompleted = false,
                    )
                }
            }.onSuccess {
                _uiState.value = _uiState.value.copy(step = 2, isBusy = false)
            }.onFailure { err ->
                _uiState.value = _uiState.value.copy(isBusy = false, errorMessage = err.message)
            }
        }
    }

    fun savePreferencesAndAdvance() {
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(isBusy = true, errorMessage = null)
            val cur = _uiState.value
            runCatching {
                container.ledgerRepo.initializeFreshVaultIdentity()
                container.preferencesRepo.update { prefs ->
                    prefs.copy(
                        locale = cur.locale,
                        baseCurrency = cur.baseCurrency,
                        colorConvention = cur.colorConvention,
                        themeMode = cur.themeMode,
                        valuationTimezone = cur.valuationTimezone,
                    )
                }
            }.onSuccess {
                _uiState.value = _uiState.value.copy(step = 3, isBusy = false)
            }.onFailure { err ->
                _uiState.value = _uiState.value.copy(isBusy = false, errorMessage = err.message)
            }
        }
    }

    fun createInlineAccountAndFinish(
        accountName: String,
        accountType: AccountType,
        currency: String,
        trackingMode: TrackingMode,
        onAccountCreated: (String) -> Unit = {},
    ) {
        viewModelScope.launch {
            if (accountName.trim().isEmpty()) {
                _uiState.value = _uiState.value.copy(errorMessage = "Account name is required")
                return@launch
            }
            _uiState.value = _uiState.value.copy(isBusy = true, errorMessage = null)
            runCatching {
                val acc = container.accountRepo.createAccount(
                    name = accountName.trim(),
                    accountType = accountType,
                    defaultCurrency = currency,
                    defaultTrackingMode = trackingMode,
                )
                container.preferencesRepo.update { it.copy(onboardingCompleted = true) }
                container.recoveryGuard.inspectAtStartup()
                container.refreshSafeWidgetStatusAsync()
                acc.id
            }.onSuccess { accId ->
                _uiState.value = _uiState.value.copy(isBusy = false, completed = true)
                onAccountCreated(accId)
            }.onFailure { err ->
                _uiState.value = _uiState.value.copy(isBusy = false, errorMessage = err.message)
            }
        }
    }

    fun finishOnboardingEmpty(onDone: () -> Unit = {}) {
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(isBusy = true, errorMessage = null)
            runCatching {
                container.ledgerRepo.initializeFreshVaultIdentity()
                container.preferencesRepo.update { it.copy(onboardingCompleted = true) }
                container.recoveryGuard.inspectAtStartup()
                container.refreshSafeWidgetStatusAsync()
            }.onSuccess {
                _uiState.value = _uiState.value.copy(isBusy = false, completed = true)
                onDone()
            }.onFailure { err ->
                _uiState.value = _uiState.value.copy(isBusy = false, errorMessage = err.message)
            }
        }
    }

    fun goBackStep() {
        val s = _uiState.value.step
        if (s > 1) {
            _uiState.value = _uiState.value.copy(step = s - 1, errorMessage = null)
        }
    }
}
