package io.github.suirinx.gildstep.viewmodel

import androidx.glance.appwidget.updateAll
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import io.github.suirinx.gildstep.data.repositories.AccountLinkedCounts
import io.github.suirinx.gildstep.data.repositories.AccountRepository
import io.github.suirinx.gildstep.market.MarketSourceProbeResult
import io.github.suirinx.gildstep.model.AccountRecord
import io.github.suirinx.gildstep.model.AccountType
import io.github.suirinx.gildstep.model.AppLocale
import io.github.suirinx.gildstep.model.AppThemePreset
import io.github.suirinx.gildstep.model.ColorConvention
import io.github.suirinx.gildstep.model.MarketDataSourcePreference
import io.github.suirinx.gildstep.model.ThemeMode
import io.github.suirinx.gildstep.model.TrackingMode
import io.github.suirinx.gildstep.model.UsMarketDataSource
import io.github.suirinx.gildstep.model.UserPreferences
import io.github.suirinx.gildstep.widget.GildstepGlanceWidget
import io.github.suirinx.gildstep.worker.SyncWorkScheduler
import java.time.Instant
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

data class SettingsUiState(
    val preferences: UserPreferences = UserPreferences(),
    val accounts: List<AccountRecord> = emptyList(),
    val autoBackupCount: Int = 0,
    val activeEventCount: Int = 0,
    val isPinBusy: Boolean = false,
    val statusMessage: String? = null,
    val marketSourceProbes: List<MarketSourceProbeResult> = emptyList(),
    val isProbingSources: Boolean = false,
    val isDemoMode: Boolean = false,
    val isDemoBusy: Boolean = false,
)

/**
 * Task-scoped ViewModel for Appearance (5 curated themes), Locale, Base Currency, Valuation Timezone,
 * Privacy & Screenshot Controls (A01/A02), Fail-Closed Security (B17 background scrypt PIN + Biometric),
 * Live Quote & QDII Preferences, Overview Section Customization (C15), Multi-Account CRUD (A05), and Auto Backups.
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
            container.ledgerRevision.collectLatest {
                loadAccountsAndBackups()
            }
        }
        viewModelScope.launch {
            container.isDemoMode.collectLatest { demo ->
                _uiState.update { it.copy(isDemoMode = demo) }
            }
        }
    }

    fun toggleDemoMode(enable: Boolean) {
        viewModelScope.launch {
            if (_uiState.value.isDemoBusy) return@launch
            _uiState.update { it.copy(isDemoBusy = true, statusMessage = null) }
            val ok = runCatching {
                if (enable) container.enterDemoMode() else container.exitDemoMode()
            }.getOrDefault(false)
            _uiState.update {
                it.copy(
                    isDemoBusy = false,
                    isDemoMode = container.isDemoMode.value,
                    statusMessage = if (ok) {
                        if (enable) "DEMO_MODE_ENTERED" else "DEMO_MODE_EXITED"
                    } else {
                        "DEMO_MODE_SWITCH_FAILED"
                    },
                )
            }
        }
    }

    fun refreshAccountsAndBackups() {
        viewModelScope.launch {
            loadAccountsAndBackups()
        }
    }

    private suspend fun loadAccountsAndBackups() {
        if (container.recoveryGuard.isWriteBlocked) return
        val (accs, backups, activeEvents) = withContext(Dispatchers.IO) {
            Triple(
                container.accountRepo.listAccounts(includeArchived = true),
                container.recoveryGuard.listAutomaticBackups().size,
                container.ledgerRepo.listAllEvents().count { it.materializedStatus == "active" && it.eventType != "REVERSAL" },
            )
        }
        _uiState.value = _uiState.value.copy(
            accounts = accs,
            autoBackupCount = backups,
            activeEventCount = activeEvents,
        )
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
            container.notifyPreferencesChanged()
            withContext(Dispatchers.IO) {
                container.refreshSafeWidgetStatusSuspending()
                runCatching { GildstepGlanceWidget().updateAll(container.appContext) }
            }
            onApplyLocale(locale)
        }
    }

    fun setRealtimeTranslationEnabled(enabled: Boolean) {
        viewModelScope.launch {
            container.preferencesRepo.update { it.copy(realtimeTranslationEnabled = enabled) }
            container.notifyPreferencesChanged()
        }
    }

    fun setUsMarketDataSource(source: UsMarketDataSource) {
        viewModelScope.launch {
            container.preferencesRepo.update { it.copy(usMarketDataSource = source) }
            container.notifyPreferencesChanged()
        }
    }

    fun setMarketDataSourcePreference(pref: MarketDataSourcePreference) {
        viewModelScope.launch {
            container.preferencesRepo.update { it.copy(marketDataSourcePreference = pref) }
            container.notifyPreferencesChanged()
        }
    }

    fun runMarketSourceProbes() {
        if (_uiState.value.isProbingSources) return
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(isProbingSources = true)
            val results = runCatching { container.marketSourceProbeService.probeAll() }.getOrDefault(emptyList())
            _uiState.value = _uiState.value.copy(
                isProbingSources = false,
                marketSourceProbes = results,
            )
        }
    }

    fun setBrokerReadOnlyLock(locked: Boolean) {
        viewModelScope.launch {
            container.preferencesRepo.update { prefs ->
                val effectiveLocked = if (!prefs.brokerLiveTradingBetaEnabled) true else locked
                prefs.copy(brokerReadOnlyLock = effectiveLocked)
            }
            container.notifyPreferencesChanged()
        }
    }

    fun setBrokerLiveTradingBetaEnabled(enabled: Boolean) {
        viewModelScope.launch {
            container.preferencesRepo.update { prefs ->
                // Always enforce brokerReadOnlyLock = true when toggling Beta (ON or OFF),
                // so enabling Beta still requires a separate explicit unlock afterwards.
                prefs.copy(
                    brokerLiveTradingBetaEnabled = enabled,
                    brokerReadOnlyLock = true,
                )
            }
            container.notifyPreferencesChanged()
        }
    }

    fun recordSoftwareUpdateChecked(timestampIso: String = Instant.now().toString()) {
        viewModelScope.launch {
            container.preferencesRepo.update { it.copy(lastUpdateCheckAt = timestampIso) }
            container.notifyPreferencesChanged()
        }
    }

    fun setBaseCurrency(currency: String) {
        viewModelScope.launch {
            container.preferencesRepo.update { it.copy(baseCurrency = currency.trim().uppercase()) }
        }
    }

    fun setValuationTimezone(tz: String) {
        viewModelScope.launch {
            container.preferencesRepo.update { it.copy(valuationTimezone = tz.trim()) }
        }
    }

    fun setPrivacyDefaultMasked(masked: Boolean) {
        viewModelScope.launch {
            container.preferencesRepo.update { it.copy(privacyDefaultMasked = masked) }
            container.setPrivacyMasked(masked)
        }
    }

    fun setBlockScreenshots(enabled: Boolean) {
        viewModelScope.launch {
            container.preferencesRepo.update { it.copy(blockScreenshots = enabled) }
        }
    }

    fun setBlurRecentsPreview(enabled: Boolean) {
        viewModelScope.launch {
            container.preferencesRepo.update { it.copy(blurRecentsPreview = enabled) }
        }
    }

    fun setAllowOnlineSymbolSearch(enabled: Boolean) {
        viewModelScope.launch {
            container.preferencesRepo.update { it.copy(allowOnlineSymbolSearch = enabled) }
        }
    }

    fun setQdiiEstimateEnabled(enabled: Boolean) {
        viewModelScope.launch {
            container.preferencesRepo.update { it.copy(qdiiEstimateEnabled = enabled) }
        }
    }

    fun setQuoteRefreshIntervalSec(seconds: Int) {
        val clamped = seconds.coerceIn(15, 300)
        viewModelScope.launch {
            container.preferencesRepo.update { it.copy(quoteRefreshIntervalSec = clamped) }
        }
    }

    fun setWidgetShowAmounts(show: Boolean) {
        viewModelScope.launch {
            container.preferencesRepo.update { it.copy(widgetShowAmounts = show) }
            container.refreshSafeWidgetStatusSuspending()
        }
    }

    fun setPersistentTickerNotification(enabled: Boolean) {
        viewModelScope.launch {
            container.preferencesRepo.update { it.copy(persistentTickerNotification = enabled) }
            container.refreshSafeWidgetStatusSuspending()
        }
    }

    fun toggleOverviewSection(sectionKey: String) {
        viewModelScope.launch {
            container.preferencesRepo.update { prefs ->
                val cur = prefs.overviewVisibleSections
                val next = if (sectionKey in cur) cur - sectionKey else cur + sectionKey
                prefs.copy(overviewVisibleSections = next)
            }
        }
    }

    fun moveOverviewModule(sectionKey: String, moveUp: Boolean) {
        viewModelScope.launch {
            container.preferencesRepo.update { prefs ->
                val baseOrder = (prefs.overviewModuleOrder + UserPreferences.DEFAULT_OVERVIEW_SECTIONS).distinct().toMutableList()
                val idx = baseOrder.indexOf(sectionKey)
                if (idx < 0) return@update prefs
                val target = if (moveUp) idx - 1 else idx + 1
                if (target !in baseOrder.indices) return@update prefs
                val tmp = baseOrder[target]
                baseOrder[target] = baseOrder[idx]
                baseOrder[idx] = tmp
                prefs.copy(overviewModuleOrder = baseOrder)
            }
        }
    }

    fun setDefaultLandingTab(tabRoute: String) {
        val allowed = setOf("valuation", "market", "book", "more")
        val normalized = tabRoute.trim().lowercase().takeIf { it in allowed } ?: "valuation"
        viewModelScope.launch {
            container.preferencesRepo.update { it.copy(defaultLandingTab = normalized) }
        }
    }

    fun setHideTrendCharts(hide: Boolean) {
        viewModelScope.launch {
            container.preferencesRepo.update { it.copy(hideTrendCharts = hide) }
        }
    }

    fun toggleBottomTabHidden(tabRoute: String) {
        // Valuation and More remain permanently accessible so the user can never lock themselves out!
        val norm = tabRoute.trim().lowercase()
        if (norm == "valuation" || norm == "more" || norm == "record") return
        viewModelScope.launch {
            container.preferencesRepo.update { prefs ->
                val next = if (norm in prefs.hiddenBottomTabs) {
                    prefs.hiddenBottomTabs - norm
                } else {
                    prefs.hiddenBottomTabs + norm
                }
                val safeLanding = if (prefs.defaultLandingTab in next) "valuation" else prefs.defaultLandingTab
                prefs.copy(hiddenBottomTabs = next, defaultLandingTab = safeLanding)
            }
        }
    }

    fun toggleWatchedQuotaFund(fundCode: String) {
        val norm = fundCode.trim().uppercase()
        if (norm.isBlank()) return
        viewModelScope.launch {
            container.preferencesRepo.update { prefs ->
                val next = if (norm in prefs.watchedQuotaFundCodes) {
                    prefs.watchedQuotaFundCodes - norm
                } else {
                    prefs.watchedQuotaFundCodes + norm
                }
                prefs.copy(watchedQuotaFundCodes = next)
            }
        }
    }

    fun toggleCalibratedFund(fundCode: String, enabled: Boolean) {
        val norm = fundCode.trim().uppercase()
        if (norm.isBlank()) return
        viewModelScope.launch {
            container.preferencesRepo.update { prefs ->
                val next = if (enabled) {
                    (prefs.calibratedFundCodes + norm).distinct()
                } else {
                    prefs.calibratedFundCodes - norm
                }
                prefs.copy(calibratedFundCodes = next)
            }
        }
    }

    fun resetOverviewSections() {
        viewModelScope.launch {
            container.preferencesRepo.update {
                it.copy(
                    overviewVisibleSections = UserPreferences.DEFAULT_OVERVIEW_SECTIONS,
                    overviewModuleOrder = UserPreferences.DEFAULT_OVERVIEW_SECTIONS,
                )
            }
        }
    }

    fun resetUiCustomization() {
        viewModelScope.launch {
            container.preferencesRepo.update {
                it.copy(
                    defaultLandingTab = "valuation",
                    hideTrendCharts = false,
                    overviewVisibleSections = UserPreferences.DEFAULT_OVERVIEW_SECTIONS,
                    overviewModuleOrder = UserPreferences.DEFAULT_OVERVIEW_SECTIONS,
                    hiddenBottomTabs = emptyList(),
                    pinnedMoreTools = emptyList(),
                )
            }
        }
    }

    /**
     * B17: Runs heavy `scrypt(16384, 8, 1, 32)` PIN hashing off the UI thread (`Dispatchers.Default`)
     * with an explicit `isPinBusy` indicator so Android never drops frames.
     */
    fun configureLocalPinAsync(pin: String, onDone: (Result<Unit>) -> Unit = {}) {
        if (_uiState.value.isPinBusy) return
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(isPinBusy = true, statusMessage = null)
            val res = withContext(Dispatchers.Default) {
                container.lockManager.configureLocalPin(pin)
            }
            if (res.isSuccess) {
                container.preferencesRepo.update { it.copy(pinLockEnabled = true) }
                _uiState.value = _uiState.value.copy(isPinBusy = false, statusMessage = "PIN_CONFIGURED")
            } else {
                _uiState.value = _uiState.value.copy(
                    isPinBusy = false,
                    statusMessage = res.exceptionOrNull()?.message,
                )
            }
            onDone(res)
        }
    }

    /** Synchronous wrapper retained for unit tests. */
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

    // A05: Full Multi-Account CRUD
    fun createAccount(
        name: String,
        institution: String = "",
        accountType: AccountType = AccountType.BROKER,
        defaultCurrency: String = _uiState.value.preferences.baseCurrency,
        defaultTrackingMode: TrackingMode = AccountRepository.defaultTrackingModeFor(accountType),
        includeInInvestment: Boolean = true,
        notes: String? = null,
    ) {
        viewModelScope.launch {
            if (name.isBlank() || container.recoveryGuard.isWriteBlocked) return@launch
            runCatching {
                container.accountRepo.createAccount(
                    name = name.trim(),
                    institution = institution.trim(),
                    accountType = accountType,
                    defaultCurrency = defaultCurrency.trim().uppercase(),
                    defaultTrackingMode = defaultTrackingMode,
                    includeInInvestment = includeInInvestment,
                    notes = notes,
                )
            }.onSuccess {
                _uiState.update { it.copy(statusMessage = "ACCOUNT_CREATED") }
            }.onFailure { err ->
                _uiState.update { it.copy(statusMessage = err.message) }
            }
        }
    }

    fun updateAccountDetails(
        accountId: String,
        name: String,
        institution: String,
        defaultCurrency: String,
        defaultTrackingMode: TrackingMode,
        includeInInvestment: Boolean,
        notes: String? = null,
    ) {
        viewModelScope.launch {
            if (container.recoveryGuard.isWriteBlocked) return@launch
            runCatching {
                container.accountRepo.updateAccount(
                    accountId = accountId,
                    name = name.trim().takeIf { it.isNotEmpty() },
                    institution = institution.trim(),
                    defaultCurrency = defaultCurrency.trim().uppercase(),
                    defaultTrackingMode = defaultTrackingMode,
                    includeInInvestment = includeInInvestment,
                    notes = notes,
                )
            }.onSuccess {
                _uiState.update { it.copy(statusMessage = "ACCOUNT_UPDATED") }
            }.onFailure { err ->
                _uiState.update { it.copy(statusMessage = err.message) }
            }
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

    suspend fun countLinkedRecordsForAccount(accountId: String): AccountLinkedCounts =
        container.accountRepo.countLinkedRecordsForAccount(accountId)

    fun deleteAccountCascade(accountId: String, hardDelete: Boolean) {
        viewModelScope.launch {
            if (container.recoveryGuard.isWriteBlocked) return@launch
            runCatching {
                container.accountRepo.deleteAccountCascade(accountId = accountId, hardDelete = hardDelete)
            }.onSuccess {
                _uiState.value = _uiState.value.copy(
                    statusMessage = if (hardDelete) "ACCOUNT_DELETED" else "ACCOUNT_UPDATED",
                )
                loadAccountsAndBackups()
            }.onFailure { err ->
                _uiState.value = _uiState.value.copy(statusMessage = err.message)
            }
        }
    }

    fun clearAllLedgerHistory(keepAccounts: Boolean) {
        viewModelScope.launch {
            if (container.recoveryGuard.isWriteBlocked) return@launch
            runCatching {
                container.ledgerRepo.clearAllLedgerHistory(keepAccounts = keepAccounts)
            }.onSuccess { report ->
                _uiState.value = _uiState.value.copy(
                    statusMessage = "CLEARED:${report.deletedEventsCount}:${report.backupFileName.orEmpty()}",
                )
                loadAccountsAndBackups()
            }.onFailure { err ->
                _uiState.value = _uiState.value.copy(statusMessage = err.message)
            }
        }
    }

    fun replayOnboardingGuide() {
        viewModelScope.launch {
            container.preferencesRepo.update { it.copy(onboardingCompleted = false) }
            container.notifyPreferencesChanged()
        }
    }

    fun clearStatusMessage() {
        _uiState.value = _uiState.value.copy(statusMessage = null)
    }
}
