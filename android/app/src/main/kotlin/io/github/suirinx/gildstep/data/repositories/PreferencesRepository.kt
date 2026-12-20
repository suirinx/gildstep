package io.github.suirinx.gildstep.data.repositories

import android.content.ContentValues
import androidx.core.database.sqlite.transaction
import io.github.suirinx.gildstep.data.database.CorruptionRecoveryGuard
import io.github.suirinx.gildstep.data.database.GildstepLedgerDbHelper
import io.github.suirinx.gildstep.domain.analytics.ProAlertsAndBriefEngine
import io.github.suirinx.gildstep.domain.analytics.SavedRebalanceStrategy
import io.github.suirinx.gildstep.market.Flagship13FInstitution
import io.github.suirinx.gildstep.market.PtrPoliticianTrade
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
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.builtins.MapSerializer
import kotlinx.serialization.builtins.serializer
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

    // Serializes load() and update() RMW cycles so concurrent updates never clobber security locks.
    private val prefsMutex = Mutex()

    private fun enforceTradingLockInvariant(prefs: UserPreferences): UserPreferences =
        if (!prefs.brokerLiveTradingBetaEnabled && !prefs.brokerReadOnlyLock) {
            prefs.copy(brokerReadOnlyLock = true)
        } else {
            prefs
        }

    suspend fun load(): UserPreferences = withContext(Dispatchers.IO) {
        prefsMutex.withLock {
            if (recoveryGuard.isWriteBlocked) {
                return@withLock _preferences.value
            }
            val db = dbHelper.readableDatabase
            val map = mutableMapOf<String, String>()
            db.rawQuery(
                "SELECT key, value_json FROM local_preferences WHERE key IN (?, ?)",
                arrayOf(KEY_USER_PREFERENCES, KEY_ONBOARDING_COMPLETED),
            ).use { c ->
                while (c.moveToNext()) {
                    map[c.getString(0)] = c.getString(1)
                }
            }
            val rawPrefs = map[KEY_USER_PREFERENCES]
            val loaded = rawPrefs?.let { raw ->
                runCatching { json.decodeFromString(UserPreferences.serializer(), raw) }.getOrNull()
            } ?: defaultPreferences()
            val onboardingOverride = map[KEY_ONBOARDING_COMPLETED]?.let { it == "true" }
            val withOnboarding = if (onboardingOverride != null) {
                loaded.copy(onboardingCompleted = onboardingOverride)
            } else {
                loaded
            }
            // Legacy upgrade fail-closed: if brokerLiveTradingBetaEnabled is OFF (or absent from legacy JSON),
            // brokerReadOnlyLock MUST be enforced as true even if legacy prefs had brokerReadOnlyLock = false.
            val resolved = enforceTradingLockInvariant(withOnboarding)
            _preferences.value = resolved
            _preferencesRevision.value = _preferencesRevision.value + 1L
            resolved
        }
    }

    fun bumpRevision() {
        _preferencesRevision.value = _preferencesRevision.value + 1L
    }

    suspend fun update(transform: (UserPreferences) -> UserPreferences): UserPreferences = withContext(Dispatchers.IO) {
        prefsMutex.withLock {
            recoveryGuard.ensureWritable()
            val next = enforceTradingLockInvariant(transform(_preferences.value))
            saveInternal(next)
            _preferences.value = next
            _preferencesRevision.value = _preferencesRevision.value + 1L
            next
        }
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

    // ---- Batch 4 & 5 Local Persistence Helpers (Prediction Bookmarks, Watchlist, Disclosures, Alerts, Briefs) ----

    suspend fun listPredictionBookmarks(): Set<String> = withContext(Dispatchers.IO) {
        if (recoveryGuard.isWriteBlocked) return@withContext emptySet()
        val raw = getKeyValue(KEY_PREDICTION_BOOKMARKS) ?: return@withContext emptySet()
        runCatching { json.decodeFromString(ListSerializer(String.serializer()), raw).toSet() }.getOrDefault(emptySet())
    }

    suspend fun togglePredictionBookmark(eventId: String): Set<String> = withContext(Dispatchers.IO) {
        recoveryGuard.ensureWritable()
        val cur = listPredictionBookmarks()
        val next = if (eventId in cur) cur - eventId else cur + eventId
        setKeyValue(KEY_PREDICTION_BOOKMARKS, json.encodeToString(ListSerializer(String.serializer()), next.toList()))
        next
    }

    @kotlinx.serialization.Serializable
    data class WatchlistEntry(
        val symbol: String,
        val name: String = "",
        val market: String = "US",
        val assetClass: String = "equity",
        val currency: String = "USD",
    )

    suspend fun listCustomWatchlistEntries(): List<WatchlistEntry> = withContext(Dispatchers.IO) {
        if (recoveryGuard.isWriteBlocked) return@withContext emptyList()
        val raw = getKeyValue(KEY_CUSTOM_WATCHLIST_V2)
        if (raw != null) {
            return@withContext runCatching {
                json.decodeFromString(ListSerializer(WatchlistEntry.serializer()), raw)
            }.getOrDefault(emptyList())
        }
        // Migrate any user-saved legacy string codes ONLY if explicitly saved by user (never seed defaults!)
        val legacyRaw = getKeyValue(KEY_CUSTOM_WATCHLIST) ?: return@withContext emptyList()
        val legacyCodes = runCatching { json.decodeFromString(ListSerializer(String.serializer()), legacyRaw) }.getOrDefault(emptyList())
        legacyCodes.map { code ->
            val isFund6 = code.length == 6 && code.all { it.isDigit() }
            WatchlistEntry(
                symbol = code,
                name = code,
                market = if (isFund6) "CN_OTC_FUND" else "US",
                assetClass = if (isFund6) "mutual_fund" else "equity",
                currency = if (isFund6) "CNY" else "USD",
            )
        }
    }

    suspend fun saveCustomWatchlistEntries(entries: List<WatchlistEntry>): List<WatchlistEntry> = withContext(Dispatchers.IO) {
        recoveryGuard.ensureWritable()
        val clean = entries
            .map { it.copy(symbol = it.symbol.trim().uppercase()) }
            .filter { it.symbol.isNotBlank() }
            .distinctBy { "${it.market}:${it.symbol}" }
        // Persist explicitly even when empty (`"[]"`) so emptying watchlist stays empty across restarts (R6-25)!
        setKeyValue(KEY_CUSTOM_WATCHLIST_V2, json.encodeToString(ListSerializer(WatchlistEntry.serializer()), clean))
        setKeyValue(KEY_CUSTOM_WATCHLIST, json.encodeToString(ListSerializer(String.serializer()), clean.map { it.symbol }))
        bumpRevision()
        clean
    }

    suspend fun listCustomWatchlistCodes(): List<String> = withContext(Dispatchers.IO) {
        if (recoveryGuard.isWriteBlocked) return@withContext emptyList()
        val raw = getKeyValue(KEY_CUSTOM_WATCHLIST) ?: return@withContext emptyList()
        runCatching { json.decodeFromString(ListSerializer(String.serializer()), raw) }.getOrDefault(emptyList())
    }

    suspend fun saveCustomWatchlistCodes(codes: List<String>): List<String> = withContext(Dispatchers.IO) {
        recoveryGuard.ensureWritable()
        val clean = codes.map { it.trim().uppercase() }.filter { it.isNotBlank() }.distinct()
        setKeyValue(KEY_CUSTOM_WATCHLIST, json.encodeToString(ListSerializer(String.serializer()), clean))
        val entries = clean.map { code ->
            val isFund6 = code.length == 6 && code.all { it.isDigit() }
            WatchlistEntry(
                symbol = code,
                name = code,
                market = if (isFund6) "CN_OTC_FUND" else "US",
                assetClass = if (isFund6) "mutual_fund" else "equity",
                currency = if (isFund6) "CNY" else "USD",
            )
        }
        setKeyValue(KEY_CUSTOM_WATCHLIST_V2, json.encodeToString(ListSerializer(WatchlistEntry.serializer()), entries))
        bumpRevision()
        clean
    }

    suspend fun listDisclosureSubscriptions(): Set<String> = withContext(Dispatchers.IO) {
        if (recoveryGuard.isWriteBlocked) return@withContext emptySet()
        val raw = getKeyValue(KEY_DISCLOSURE_SUBS) ?: return@withContext emptySet()
        runCatching { json.decodeFromString(ListSerializer(String.serializer()), raw).toSet() }.getOrDefault(emptySet())
    }

    suspend fun toggleDisclosureSubscription(entityId: String): Set<String> = withContext(Dispatchers.IO) {
        recoveryGuard.ensureWritable()
        val cur = listDisclosureSubscriptions()
        val next = if (entityId in cur) cur - entityId else cur + entityId
        setKeyValue(KEY_DISCLOSURE_SUBS, json.encodeToString(ListSerializer(String.serializer()), next.toList()))
        bumpRevision()
        next
    }

    suspend fun listCustom13FInstitutions(): List<Flagship13FInstitution> = withContext(Dispatchers.IO) {
        if (recoveryGuard.isWriteBlocked) return@withContext emptyList()
        val raw = getKeyValue(KEY_CUSTOM_13F_INSTS) ?: return@withContext emptyList()
        runCatching { json.decodeFromString(ListSerializer(Flagship13FInstitution.serializer()), raw) }.getOrDefault(emptyList())
    }

    suspend fun addCustom13FInstitution(inst: Flagship13FInstitution): List<Flagship13FInstitution> = withContext(Dispatchers.IO) {
        recoveryGuard.ensureWritable()
        val existing = listCustom13FInstitutions().filterNot { it.cik == inst.cik }
        val updated = existing + inst.copy(isCustom = true)
        setKeyValue(KEY_CUSTOM_13F_INSTS, json.encodeToString(ListSerializer(Flagship13FInstitution.serializer()), updated))
        bumpRevision()
        updated
    }

    suspend fun listImportedPtrTrades(): List<PtrPoliticianTrade> = withContext(Dispatchers.IO) {
        if (recoveryGuard.isWriteBlocked) return@withContext emptyList()
        val raw = getKeyValue(KEY_IMPORTED_PTR_TRADES) ?: return@withContext emptyList()
        runCatching { json.decodeFromString(ListSerializer(PtrPoliticianTrade.serializer()), raw) }.getOrDefault(emptyList())
    }

    /**
     * Persists ALL deduplicated PTR trades with NO silent 300-row cap (P1 #25) using a unified
     * dedupe key including `amountRangeRaw`, returning the exact persisted count and letting
     * write errors propagate honestly.
     */
    suspend fun saveImportedPtrTrades(trades: List<PtrPoliticianTrade>): Int = withContext(Dispatchers.IO) {
        recoveryGuard.ensureWritable()
        val deduped = trades.distinctBy {
            "${it.personName}|${it.ticker}|${it.txDateIso}|${it.txType}|${it.amountRangeRaw}"
        }
        setKeyValue(KEY_IMPORTED_PTR_TRADES, json.encodeToString(ListSerializer(PtrPoliticianTrade.serializer()), deduped))
        bumpRevision()
        deduped.size
    }

    suspend fun listDisclosureInbox(): List<ProAlertsAndBriefEngine.DisclosureInboxItem> = withContext(Dispatchers.IO) {
        if (recoveryGuard.isWriteBlocked) return@withContext emptyList()
        val raw = getKeyValue(KEY_DISCLOSURE_INBOX) ?: return@withContext emptyList()
        runCatching {
            json.decodeFromString(ListSerializer(ProAlertsAndBriefEngine.DisclosureInboxItem.serializer()), raw)
        }.getOrDefault(emptyList())
    }

    suspend fun saveDisclosureInbox(items: List<ProAlertsAndBriefEngine.DisclosureInboxItem>) = withContext(Dispatchers.IO) {
        recoveryGuard.ensureWritable()
        setKeyValue(
            KEY_DISCLOSURE_INBOX,
            json.encodeToString(ListSerializer(ProAlertsAndBriefEngine.DisclosureInboxItem.serializer()), items.take(150)),
        )
        bumpRevision()
    }

    suspend fun listDrawdownAlertRules(): List<ProAlertsAndBriefEngine.DrawdownAlertRule> = withContext(Dispatchers.IO) {
        if (recoveryGuard.isWriteBlocked) return@withContext ProAlertsAndBriefEngine.defaultDrawdownRules()
        val raw = getKeyValue(KEY_DRAWDOWN_RULES) ?: return@withContext ProAlertsAndBriefEngine.defaultDrawdownRules()
        runCatching {
            json.decodeFromString(ListSerializer(ProAlertsAndBriefEngine.DrawdownAlertRule.serializer()), raw)
        }.getOrDefault(ProAlertsAndBriefEngine.defaultDrawdownRules())
    }

    suspend fun saveDrawdownAlertRules(rules: List<ProAlertsAndBriefEngine.DrawdownAlertRule>) = withContext(Dispatchers.IO) {
        recoveryGuard.ensureWritable()
        setKeyValue(
            KEY_DRAWDOWN_RULES,
            json.encodeToString(ListSerializer(ProAlertsAndBriefEngine.DrawdownAlertRule.serializer()), rules),
        )
        bumpRevision()
    }

    suspend fun loadQuotaSnapshotMemory(): Map<String, ProAlertsAndBriefEngine.QuotaSnapshotMemory> = withContext(Dispatchers.IO) {
        if (recoveryGuard.isWriteBlocked) return@withContext emptyMap()
        val raw = getKeyValue(KEY_QUOTA_MEMORY) ?: return@withContext emptyMap()
        runCatching {
            json.decodeFromString(
                MapSerializer(String.serializer(), ProAlertsAndBriefEngine.QuotaSnapshotMemory.serializer()),
                raw,
            )
        }.getOrDefault(emptyMap())
    }

    suspend fun saveQuotaSnapshotMemory(memory: Map<String, ProAlertsAndBriefEngine.QuotaSnapshotMemory>) = withContext(Dispatchers.IO) {
        recoveryGuard.ensureWritable()
        setKeyValue(
            KEY_QUOTA_MEMORY,
            json.encodeToString(
                MapSerializer(String.serializer(), ProAlertsAndBriefEngine.QuotaSnapshotMemory.serializer()),
                memory,
            ),
        )
    }

    suspend fun loadDailyBriefConfig(): ProAlertsAndBriefEngine.DailyBriefConfig = withContext(Dispatchers.IO) {
        if (recoveryGuard.isWriteBlocked) return@withContext ProAlertsAndBriefEngine.DailyBriefConfig()
        val raw = getKeyValue(KEY_DAILY_BRIEF_CONFIG) ?: return@withContext ProAlertsAndBriefEngine.DailyBriefConfig()
        runCatching { json.decodeFromString(ProAlertsAndBriefEngine.DailyBriefConfig.serializer(), raw) }
            .getOrDefault(ProAlertsAndBriefEngine.DailyBriefConfig())
    }

    suspend fun saveDailyBriefConfig(cfg: ProAlertsAndBriefEngine.DailyBriefConfig) = withContext(Dispatchers.IO) {
        recoveryGuard.ensureWritable()
        setKeyValue(KEY_DAILY_BRIEF_CONFIG, json.encodeToString(ProAlertsAndBriefEngine.DailyBriefConfig.serializer(), cfg))
        bumpRevision()
    }

    suspend fun listMorningDailyBriefs(): List<ProAlertsAndBriefEngine.MorningDailyBrief> = withContext(Dispatchers.IO) {
        if (recoveryGuard.isWriteBlocked) return@withContext emptyList()
        val raw = getKeyValue(KEY_MORNING_BRIEFS) ?: return@withContext emptyList()
        runCatching {
            json.decodeFromString(ListSerializer(ProAlertsAndBriefEngine.MorningDailyBrief.serializer()), raw)
        }.getOrDefault(emptyList())
    }

    suspend fun saveMorningDailyBrief(brief: ProAlertsAndBriefEngine.MorningDailyBrief): List<ProAlertsAndBriefEngine.MorningDailyBrief> =
        withContext(Dispatchers.IO) {
            recoveryGuard.ensureWritable()
            val dedup = listMorningDailyBriefs().filterNot { it.dateIso == brief.dateIso }
            val updated = (listOf(brief) + dedup).take(30)
            setKeyValue(
                KEY_MORNING_BRIEFS,
                json.encodeToString(ListSerializer(ProAlertsAndBriefEngine.MorningDailyBrief.serializer()), updated),
            )
            bumpRevision()
            updated
        }

    suspend fun listSavedRebalanceStrategies(): List<SavedRebalanceStrategy> = withContext(Dispatchers.IO) {
        if (recoveryGuard.isWriteBlocked) return@withContext emptyList()
        val raw = getKeyValue(KEY_SAVED_REBALANCE_STRATEGIES) ?: return@withContext emptyList()
        runCatching {
            json.decodeFromString(ListSerializer(SavedRebalanceStrategy.serializer()), raw)
        }.getOrDefault(emptyList())
    }

    suspend fun saveRebalanceStrategy(strategy: SavedRebalanceStrategy): List<SavedRebalanceStrategy> =
        withContext(Dispatchers.IO) {
            recoveryGuard.ensureWritable()
            val existing = listSavedRebalanceStrategies().filterNot { it.id == strategy.id }
            val updated = (listOf(strategy) + existing).take(30)
            setKeyValue(
                KEY_SAVED_REBALANCE_STRATEGIES,
                json.encodeToString(ListSerializer(SavedRebalanceStrategy.serializer()), updated),
            )
            bumpRevision()
            updated
        }

    suspend fun deleteRebalanceStrategy(strategyId: String): List<SavedRebalanceStrategy> =
        withContext(Dispatchers.IO) {
            recoveryGuard.ensureWritable()
            val updated = listSavedRebalanceStrategies().filterNot { it.id == strategyId }
            setKeyValue(
                KEY_SAVED_REBALANCE_STRATEGIES,
                json.encodeToString(ListSerializer(SavedRebalanceStrategy.serializer()), updated),
            )
            bumpRevision()
            updated
        }

    suspend fun loadFiredCreditCardReminderKeys(): List<String> = withContext(Dispatchers.IO) {
        if (recoveryGuard.isWriteBlocked) return@withContext emptyList()
        val raw = getKeyValue(KEY_FIRED_CREDIT_CARD_REMINDERS) ?: return@withContext emptyList()
        runCatching {
            json.decodeFromString(ListSerializer(String.serializer()), raw)
        }.getOrDefault(emptyList())
    }

    suspend fun saveFiredCreditCardReminderKeys(keys: List<String>): List<String> = withContext(Dispatchers.IO) {
        recoveryGuard.ensureWritable()
        val clean = keys
            .map { it.trim() }
            .filter { it.isNotEmpty() }
            .distinct()
            .takeLast(90)
        setKeyValue(
            KEY_FIRED_CREDIT_CARD_REMINDERS,
            json.encodeToString(ListSerializer(String.serializer()), clean),
        )
        clean
    }

    suspend fun loadDismissedCreditCardBannerKeys(): Set<String> = withContext(Dispatchers.IO) {
        if (recoveryGuard.isWriteBlocked) return@withContext emptySet()
        val raw = getKeyValue(KEY_DISMISSED_CREDIT_CARD_BANNERS) ?: return@withContext emptySet()
        runCatching {
            json.decodeFromString(ListSerializer(String.serializer()), raw).toSet()
        }.getOrDefault(emptySet())
    }

    suspend fun dismissCreditCardBannerKeys(keys: Collection<String>): Set<String> = withContext(Dispatchers.IO) {
        recoveryGuard.ensureWritable()
        val existing = loadDismissedCreditCardBannerKeys().toList()
        val merged = (existing + keys.map { it.trim() }.filter { it.isNotEmpty() })
            .distinct()
            .takeLast(90)
        setKeyValue(
            KEY_DISMISSED_CREDIT_CARD_BANNERS,
            json.encodeToString(ListSerializer(String.serializer()), merged),
        )
        bumpRevision()
        merged.toSet()
    }

    @Volatile
    private var cachedBrokerReadableScopes: io.github.suirinx.gildstep.broker.BrokerReadableScopesConfig? = null

    /**
     * Synchronous accessor for live persisted [BrokerReadableScopesConfig] used by broker client
     * boundaries (`AndroidSchwabClient`, `marketQuoteService`, `publicMarketChartService`) so
     * disabled readable scopes ALWAYS make zero HTTP calls even outside coroutine callers (P1 #6).
     */
    fun currentBrokerReadableScopesSync(): io.github.suirinx.gildstep.broker.BrokerReadableScopesConfig {
        cachedBrokerReadableScopes?.let { return it }
        if (recoveryGuard.isWriteBlocked) return io.github.suirinx.gildstep.broker.BrokerReadableScopesConfig.defaults()
        val loaded = runCatching {
            val raw = dbHelper.readableDatabase.rawQuery(
                "SELECT value_json FROM local_preferences WHERE key = ?",
                arrayOf(KEY_BROKER_READABLE_SCOPES),
            ).use { c -> if (c.moveToFirst()) c.getString(0) else null }
            if (raw.isNullOrBlank()) {
                io.github.suirinx.gildstep.broker.BrokerReadableScopesConfig.defaults()
            } else {
                json.decodeFromString(io.github.suirinx.gildstep.broker.BrokerReadableScopesConfig.serializer(), raw)
            }
        }.getOrDefault(io.github.suirinx.gildstep.broker.BrokerReadableScopesConfig.defaults())
        cachedBrokerReadableScopes = loaded
        return loaded
    }

    suspend fun loadBrokerReadableScopes(): io.github.suirinx.gildstep.broker.BrokerReadableScopesConfig =
        withContext(Dispatchers.IO) {
            if (recoveryGuard.isWriteBlocked) return@withContext io.github.suirinx.gildstep.broker.BrokerReadableScopesConfig.defaults()
            val raw = getKeyValue(KEY_BROKER_READABLE_SCOPES)
                ?: return@withContext io.github.suirinx.gildstep.broker.BrokerReadableScopesConfig.defaults().also {
                    cachedBrokerReadableScopes = it
                }
            val parsed = runCatching {
                json.decodeFromString(io.github.suirinx.gildstep.broker.BrokerReadableScopesConfig.serializer(), raw)
            }.getOrDefault(io.github.suirinx.gildstep.broker.BrokerReadableScopesConfig.defaults())
            cachedBrokerReadableScopes = parsed
            parsed
        }

    suspend fun saveBrokerReadableScopes(
        config: io.github.suirinx.gildstep.broker.BrokerReadableScopesConfig,
    ): io.github.suirinx.gildstep.broker.BrokerReadableScopesConfig = withContext(Dispatchers.IO) {
        recoveryGuard.ensureWritable()
        setKeyValue(
            KEY_BROKER_READABLE_SCOPES,
            json.encodeToString(io.github.suirinx.gildstep.broker.BrokerReadableScopesConfig.serializer(), config),
        )
        cachedBrokerReadableScopes = config
        bumpRevision()
        config
    }

    private fun saveInternal(prefs: UserPreferences) {
        val db = dbHelper.writableDatabase
        val now = Instant.now().toString()
        db.transaction {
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
        const val KEY_PREDICTION_BOOKMARKS = "prediction_bookmarks_v1"
        const val KEY_CUSTOM_WATCHLIST = "custom_watchlist_codes_v1"
        const val KEY_CUSTOM_WATCHLIST_V2 = "custom_watchlist_entries_v2"
        const val KEY_DISCLOSURE_SUBS = "disclosure_subscriptions_v1"
        const val KEY_CUSTOM_13F_INSTS = "custom_13f_institutions_v1"
        const val KEY_IMPORTED_PTR_TRADES = "imported_ptr_trades_v1"
        const val KEY_DISCLOSURE_INBOX = "disclosure_inbox_v1"
        const val KEY_DRAWDOWN_RULES = "drawdown_alert_rules_v1"
        const val KEY_QUOTA_MEMORY = "qdii_quota_memory_v1"
        const val KEY_DAILY_BRIEF_CONFIG = "daily_brief_config_v1"
        const val KEY_MORNING_BRIEFS = "morning_daily_briefs_v1"
        const val KEY_SAVED_REBALANCE_STRATEGIES = "saved_rebalance_strategies_v1"
        const val KEY_FIRED_CREDIT_CARD_REMINDERS = "fired_credit_card_reminder_keys_v1"
        const val KEY_DISMISSED_CREDIT_CARD_BANNERS = "dismissed_credit_card_banner_keys_v1"
        const val KEY_BROKER_READABLE_SCOPES = "broker_readable_scopes_v1"
        // Addendum A1: Default watchlist MUST start EMPTY — zero pre-seeded bare recommended funds!
        val DEFAULT_WATCHLIST_CODES: List<String> = emptyList()
    }
}
