package io.github.suirinx.gildstep.viewmodel

import android.content.Context
import android.content.SharedPreferences
import io.github.suirinx.gildstep.crypto.AndroidKeystoreSecretCipher
import io.github.suirinx.gildstep.crypto.SecretCipher
import io.github.suirinx.gildstep.data.database.CorruptionRecoveryGuard
import io.github.suirinx.gildstep.data.database.FailClosedDatabaseErrorHandler
import io.github.suirinx.gildstep.data.database.GildstepLedgerDbHelper
import io.github.suirinx.gildstep.data.database.MarketCacheDbHelper
import io.github.suirinx.gildstep.data.database.VaultBootState
import io.github.suirinx.gildstep.data.repositories.AccountRepository
import io.github.suirinx.gildstep.data.repositories.LedgerRepository
import io.github.suirinx.gildstep.data.repositories.PreferencesRepository
import io.github.suirinx.gildstep.data.repositories.SyncStateRepository
import io.github.suirinx.gildstep.domain.importer.OcrEngine
import io.github.suirinx.gildstep.model.GildstepConstants
import io.github.suirinx.gildstep.model.VaultStateMode
import io.github.suirinx.gildstep.security.DeviceLockManager
import io.github.suirinx.gildstep.security.KeystoreVaultKeyWrapper
import io.github.suirinx.gildstep.security.PinEnvelopeStorage
import io.github.suirinx.gildstep.widget.WidgetSafeStatus
import io.github.suirinx.gildstep.widget.WidgetSnapshotStore
import java.io.File
import java.time.Instant
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

private class SharedPrefsPinStorage(
    private val prefs: SharedPreferences,
) : PinEnvelopeStorage {
    override fun loadEnvelopeJson(): String? = prefs.getString(KEY_PIN, null)
    override fun saveEnvelopeJson(json: String) {
        prefs.edit().putString(KEY_PIN, json).apply()
    }

    override fun clearEnvelope() {
        prefs.edit().remove(KEY_PIN).apply()
    }

    companion object {
        private const val KEY_PIN = "gildstep_local_pin_scrypt_v1"
    }
}

/**
 * Process-scoped dependency container replacing the monolithic `GildstepViewModel`.
 * Wires SQLite WAL helpers, Fail-Closed `CorruptionRecoveryGuard`, typed repositories,
 * `DeviceLockManager`, and lazy zero-GMS `OcrEngine`.
 */
class GildstepAppContainer(
    val appContext: Context,
    dbName: String = GildstepConstants.LEDGER_DB_NAME,
    cacheDbName: String = GildstepConstants.MARKET_CACHE_DB_NAME,
    databaseDirOverride: File? = null,
    secretCipher: SecretCipher = AndroidKeystoreSecretCipher(),
    pinStorageOverride: PinEnvelopeStorage? = null,
) {
    private val containerScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    val recoveryGuard = CorruptionRecoveryGuard(
        context = appContext,
        dbName = dbName,
        databaseDirOverride = databaseDirOverride,
    )

    val dbErrorHandler = FailClosedDatabaseErrorHandler { path ->
        recoveryGuard.markRuntimeCorruption(
            reasonCode = "RUNTIME_SQLITE_CORRUPTION",
            detail = "SQLite reported corruption on $path. Original files preserved; writes halted.",
        )
    }

    val ledgerDbHelper: GildstepLedgerDbHelper by lazy {
        GildstepLedgerDbHelper(
            context = appContext,
            dbName = dbName,
            errorHandler = dbErrorHandler,
        )
    }

    val marketCacheDbHelper: MarketCacheDbHelper by lazy {
        MarketCacheDbHelper(
            context = appContext,
            dbName = cacheDbName,
        )
    }

    val preferencesRepo: PreferencesRepository by lazy {
        PreferencesRepository(ledgerDbHelper, recoveryGuard)
    }

    val accountRepo: AccountRepository by lazy {
        AccountRepository(ledgerDbHelper, recoveryGuard) {
            ledgerRepo.notifyChanged()
        }
    }

    val ledgerRepo: LedgerRepository by lazy {
        LedgerRepository(
            dbHelper = ledgerDbHelper,
            marketCacheDbHelper = marketCacheDbHelper,
            accountRepo = accountRepo,
            recoveryGuard = recoveryGuard,
        )
    }

    val syncStateRepo: SyncStateRepository by lazy {
        SyncStateRepository(ledgerDbHelper, recoveryGuard) {
            ledgerRepo.notifyChanged()
        }
    }

    val keyWrapper = KeystoreVaultKeyWrapper(secretCipher)

    private val pinStorage: PinEnvelopeStorage = pinStorageOverride ?: SharedPrefsPinStorage(
        appContext.getSharedPreferences("gildstep_lock_store", Context.MODE_PRIVATE),
    )

    val lockManager = DeviceLockManager(keyWrapper, pinStorage)

    /** Lazy zero-GMS OCR engine (ML Kit model is NEVER loaded during app cold start). */
    val ocrEngine: OcrEngine by lazy { OcrEngine() }

    private val _privacyMasked = MutableStateFlow(true)
    val privacyMasked: StateFlow<Boolean> = _privacyMasked.asStateFlow()

    private val _bootReady = MutableStateFlow(false)
    val bootReady: StateFlow<Boolean> = _bootReady.asStateFlow()

    fun togglePrivacyMask() {
        _privacyMasked.value = !_privacyMasked.value
    }

    fun setPrivacyMasked(masked: Boolean) {
        _privacyMasked.value = masked
    }

    /**
     * Strict startup sequence (Spec §4.2):
     * 1. Inspect disk traces via isolated copy BEFORE opening main DB.
     * 2. If healthy existing -> load preferences & configure fail-closed lock.
     * 3. Update zero-plaintext Glance widget status.
     */
    suspend fun boot(): VaultBootState {
        val bootState = recoveryGuard.inspectAtStartup()
        when (bootState) {
            is VaultBootState.HealthyExisting -> {
                val prefs = preferencesRepo.load()
                _privacyMasked.value = prefs.privacyDefaultMasked
                lockManager.initialize(
                    biometricLockEnabled = prefs.biometricLockEnabled,
                    pinLockEnabled = prefs.pinLockEnabled,
                )
                refreshSafeWidgetStatus(bootState)
            }

            is VaultBootState.CleanNeedsOnboarding -> {
                _privacyMasked.value = true
                lockManager.initialize(biometricLockEnabled = false, pinLockEnabled = false)
                refreshSafeWidgetStatus(bootState)
            }

            is VaultBootState.CorruptedReadOnly -> {
                _privacyMasked.value = true
                lockManager.initialize(biometricLockEnabled = false, pinLockEnabled = false)
                refreshSafeWidgetStatus(bootState)
            }
        }
        _bootReady.value = true
        return bootState
    }

    fun refreshSafeWidgetStatusAsync() {
        containerScope.launch {
            val state = recoveryGuard.bootState.value ?: VaultBootState.CleanNeedsOnboarding
            refreshSafeWidgetStatus(state)
        }
    }

    private suspend fun refreshSafeWidgetStatus(bootState: VaultBootState) {
        val mode = when {
            lockManager.isLocked -> VaultStateMode.LOCKED
            bootState is VaultBootState.CorruptedReadOnly -> VaultStateMode.CORRUPTED
            bootState is VaultBootState.CleanNeedsOnboarding -> VaultStateMode.EMPTY
            else -> {
                val pending = runCatching { syncStateRepo.countPendingOutbox() }.getOrDefault(0)
                if (pending > 0) VaultStateMode.UNSYNCED else VaultStateMode.READY
            }
        }
        val conflicts = if (bootState is VaultBootState.HealthyExisting) {
            runCatching { syncStateRepo.listOpenConflicts().size }.getOrDefault(0)
        } else {
            0
        }
        val pending = if (bootState is VaultBootState.HealthyExisting) {
            runCatching { syncStateRepo.countPendingOutbox() }.getOrDefault(0)
        } else {
            0
        }
        val prefs = preferencesRepo.preferences.value
        WidgetSnapshotStore.saveSafeStatus(
            appContext,
            WidgetSafeStatus(
                stateMode = mode,
                pendingOutboxCount = pending,
                openConflictCount = conflicts,
                colorConvention = prefs.colorConvention,
                isDarkTheme = prefs.themeMode != io.github.suirinx.gildstep.model.ThemeMode.LIGHT,
                updatedAt = Instant.now().toString(),
            ),
        )
    }

    fun close() {
        runCatching { ledgerDbHelper.close() }
        runCatching { marketCacheDbHelper.close() }
    }

    companion object {
        @Volatile
        private var singleton: GildstepAppContainer? = null

        fun getInstance(context: Context): GildstepAppContainer =
            singleton ?: synchronized(this) {
                singleton ?: GildstepAppContainer(context.applicationContext).also { singleton = it }
            }
    }
}
