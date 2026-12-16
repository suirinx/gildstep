package io.github.suirinx.gildstep.data.repositories

import android.content.ContentValues
import io.github.suirinx.gildstep.data.database.CorruptionRecoveryGuard
import io.github.suirinx.gildstep.data.database.GildstepLedgerDbHelper
import io.github.suirinx.gildstep.model.AppLocale
import io.github.suirinx.gildstep.model.AppThemePreset
import io.github.suirinx.gildstep.model.ColorConvention
import io.github.suirinx.gildstep.model.DcaPlanHistoryEntry
import io.github.suirinx.gildstep.model.PersistedValuationDeviation
import io.github.suirinx.gildstep.model.ThemeMode
import io.github.suirinx.gildstep.model.UserPreferences
import java.time.Instant
import java.time.ZoneId
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.withContext
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.Json

/**
 * Device-local non-synced preferences persisted inside SQLite `local_preferences` table.
 * Eliminates legacy plaintext `vault-state.json` (P0-02).
 */
class PreferencesRepository(
    private val dbHelper: GildstepLedgerDbHelper,
    private val recoveryGuard: CorruptionRecoveryGuard,
) {
    private val json = Json {
        encodeDefaults = true
        ignoreUnknownKeys = true
    }

    private val _preferences = MutableStateFlow(defaultPreferences())
    val preferences: StateFlow<UserPreferences> = _preferences.asStateFlow()

    private val _preferencesRevision = MutableStateFlow(0L)
    val preferencesRevision: StateFlow<Long> = _preferencesRevision.asStateFlow()

    suspend fun load(): UserPreferences = withContext(Dispatchers.IO) {
        if (recoveryGuard.isWriteBlocked) {
            return@withContext _preferences.value
        }
        val db = dbHelper.readableDatabase
        val map = mutableMapOf<String, String>()
        db.rawQuery("SELECT key, value_json FROM local_preferences", null).use { c ->
            while (c.moveToNext()) {
                map[c.getString(0)] = c.getString(1)
            }
        }
        val loaded = map[KEY_USER_PREFERENCES]?.let { raw ->
            runCatching { json.decodeFromString(UserPreferences.serializer(), raw) }.getOrNull()
        } ?: defaultPreferences()
        val onboardingOverride = map[KEY_ONBOARDING_COMPLETED]?.let { it == "true" }
        val resolved = if (onboardingOverride != null) {
            loaded.copy(onboardingCompleted = onboardingOverride)
        } else {
            loaded
        }
        _preferences.value = resolved
        _preferencesRevision.value = _preferencesRevision.value + 1L
        resolved
    }

    fun bumpRevision() {
        _preferencesRevision.value = _preferencesRevision.value + 1L
    }

    suspend fun update(transform: (UserPreferences) -> UserPreferences): UserPreferences = withContext(Dispatchers.IO) {
        recoveryGuard.ensureWritable()
        val next = transform(_preferences.value)
        saveInternal(next)
        _preferences.value = next
        _preferencesRevision.value = _preferencesRevision.value + 1L
        next
    }

    suspend fun setKeyValue(key: String, valueJson: String) = withContext(Dispatchers.IO) {
        recoveryGuard.ensureWritable()
        val db = dbHelper.writableDatabase
        val now = Instant.now().toString()
        val cv = ContentValues().apply {
            put("key", key)
            put("value_json", valueJson)
            put("updated_at", now)
        }
        db.insertWithOnConflict("local_preferences", null, cv, android.database.sqlite.SQLiteDatabase.CONFLICT_REPLACE)
    }

    suspend fun getKeyValue(key: String): String? = withContext(Dispatchers.IO) {
        val db = dbHelper.readableDatabase
        db.rawQuery("SELECT value_json FROM local_preferences WHERE key = ?", arrayOf(key)).use { c ->
            if (c.moveToFirst()) c.getString(0) else null
        }
    }

    suspend fun listValuationDeviations(): List<PersistedValuationDeviation> = withContext(Dispatchers.IO) {
        if (recoveryGuard.isWriteBlocked) return@withContext emptyList()
        val raw = getKeyValue(KEY_VALUATION_DEVIATIONS) ?: return@withContext emptyList()
        runCatching {
            json.decodeFromString(ListSerializer(PersistedValuationDeviation.serializer()), raw)
        }.getOrDefault(emptyList())
    }

    suspend fun recordValuationDeviation(entry: PersistedValuationDeviation): List<PersistedValuationDeviation> =
        withContext(Dispatchers.IO) {
            recoveryGuard.ensureWritable()
            val existing = listValuationDeviations()
            val deduped = existing.filterNot {
                it.fundCode.equals(entry.fundCode, ignoreCase = true) && it.tradeDate == entry.tradeDate
            }
            val updated = (deduped + entry)
                .sortedByDescending { it.tradeDate }
                .take(400)
            setKeyValue(
                KEY_VALUATION_DEVIATIONS,
                json.encodeToString(ListSerializer(PersistedValuationDeviation.serializer()), updated),
            )
            bumpRevision()
            updated
        }

    suspend fun listDcaPlanHistory(): List<DcaPlanHistoryEntry> = withContext(Dispatchers.IO) {
        if (recoveryGuard.isWriteBlocked) return@withContext emptyList()
        val raw = getKeyValue(KEY_DCA_PLAN_HISTORY) ?: return@withContext emptyList()
        runCatching {
            json.decodeFromString(ListSerializer(DcaPlanHistoryEntry.serializer()), raw)
        }.getOrDefault(emptyList())
    }

    suspend fun appendDcaPlanHistory(entry: DcaPlanHistoryEntry): List<DcaPlanHistoryEntry> =
        withContext(Dispatchers.IO) {
            recoveryGuard.ensureWritable()
            val existing = listDcaPlanHistory()
            val updated = (listOf(entry) + existing).take(120)
            setKeyValue(
                KEY_DCA_PLAN_HISTORY,
                json.encodeToString(ListSerializer(DcaPlanHistoryEntry.serializer()), updated),
            )
            updated
        }

    private fun saveInternal(prefs: UserPreferences) {
        val db = dbHelper.writableDatabase
        val now = Instant.now().toString()
        db.beginTransaction()
        try {
            val cvPrefs = ContentValues().apply {
                put("key", KEY_USER_PREFERENCES)
                put("value_json", json.encodeToString(UserPreferences.serializer(), prefs))
                put("updated_at", now)
            }
            db.insertWithOnConflict("local_preferences", null, cvPrefs, android.database.sqlite.SQLiteDatabase.CONFLICT_REPLACE)

            val cvOnboard = ContentValues().apply {
                put("key", KEY_ONBOARDING_COMPLETED)
                put("value_json", prefs.onboardingCompleted.toString())
                put("updated_at", now)
            }
            db.insertWithOnConflict("local_preferences", null, cvOnboard, android.database.sqlite.SQLiteDatabase.CONFLICT_REPLACE)
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
    }

    private fun defaultPreferences(): UserPreferences {
        val isZhSystem = java.util.Locale.getDefault().language.equals("zh", ignoreCase = true)
        val tz = if (isZhSystem) {
            "Asia/Shanghai"
        } else {
            runCatching { ZoneId.systemDefault().id }.getOrDefault("Asia/Shanghai")
        }
        return UserPreferences(
            locale = if (isZhSystem) AppLocale.ZH_CN else AppLocale.EN,
            baseCurrency = if (isZhSystem) "CNY" else "USD",
            colorConvention = if (isZhSystem) ColorConvention.CN_RED_UP else ColorConvention.INTL_GREEN_UP,
            themeMode = ThemeMode.DARK,
            themePreset = AppThemePreset.K2_CHAMPAGNE,
            valuationTimezone = tz,
            privacyDefaultMasked = false,
            blockScreenshots = false,
            blurRecentsPreview = false,
            biometricLockEnabled = false,
            pinLockEnabled = false,
            backgroundSyncEnabled = false,
            onboardingCompleted = false,
        )
    }

    companion object {
        const val KEY_USER_PREFERENCES = "user_preferences_v1"
        const val KEY_ONBOARDING_COMPLETED = "onboarding_completed"
        const val KEY_PIN_HASH_ENVELOPE = "local_pin_scrypt_v1"
        const val KEY_DISMISSED_HEALTH_IDS = "dismissed_health_ids_v1"
        const val KEY_VALUATION_DEVIATIONS = "valuation_deviations_v1"
        const val KEY_DCA_PLAN_HISTORY = "dca_plan_history_v1"
    }
}
