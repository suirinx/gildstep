package io.github.suirinx.gildstep.viewmodel

import android.content.ComponentCallbacks2
import android.content.Context
import android.content.SharedPreferences
import android.database.sqlite.SQLiteDatabase
import androidx.core.content.edit
import android.os.Build
import io.github.suirinx.gildstep.ai.AiApiKeyStore
import io.github.suirinx.gildstep.ai.MobileAiClient
import io.github.suirinx.gildstep.broker.AndroidIbkrFlexClient
import io.github.suirinx.gildstep.broker.AndroidIbkrLiveClient
import io.github.suirinx.gildstep.broker.AndroidSchwabClient
import io.github.suirinx.gildstep.broker.BrokerPriceHistoryInterval
import io.github.suirinx.gildstep.crypto.AndroidKeystoreSecretCipher
import io.github.suirinx.gildstep.crypto.SecretCipher
import io.github.suirinx.gildstep.data.database.CorruptionRecoveryGuard
import io.github.suirinx.gildstep.data.database.FailClosedDatabaseErrorHandler
import io.github.suirinx.gildstep.data.database.GildstepLedgerDbHelper
import io.github.suirinx.gildstep.data.database.MarketCacheDbHelper
import io.github.suirinx.gildstep.data.database.VaultBootState
import io.github.suirinx.gildstep.data.demo.DemoSandboxManager
import io.github.suirinx.gildstep.data.repositories.AccountRepository
import io.github.suirinx.gildstep.data.repositories.LedgerRepository
import io.github.suirinx.gildstep.data.repositories.PreferencesRepository
import io.github.suirinx.gildstep.data.repositories.SyncStateRepository
import io.github.suirinx.gildstep.domain.importer.OcrEngine
import io.github.suirinx.gildstep.domain.money.InstrumentIdentityResolver
import io.github.suirinx.gildstep.domain.money.MoneyMath
import io.github.suirinx.gildstep.domain.money.UsStockNamePolicy
import io.github.suirinx.gildstep.market.DisclosureDirectoryService
import io.github.suirinx.gildstep.market.MarketNewsflashService
import io.github.suirinx.gildstep.market.MarketQuoteCoordinator
import io.github.suirinx.gildstep.market.MarketQuoteService
import io.github.suirinx.gildstep.market.MarketRadarService
import io.github.suirinx.gildstep.market.MarketSourceProbeService
import io.github.suirinx.gildstep.market.PredictionMarketService
import io.github.suirinx.gildstep.market.PublicChartInterval
import io.github.suirinx.gildstep.market.PublicKlineBar
import io.github.suirinx.gildstep.market.PublicMarketChartService
import io.github.suirinx.gildstep.market.PublicMarketChartSnapshot
import io.github.suirinx.gildstep.market.QuoteBatchRefreshReport
import io.github.suirinx.gildstep.market.QdiiQuotaAndDisclosureFetcher
import io.github.suirinx.gildstep.market.RealtimeTranslationService
import io.github.suirinx.gildstep.market.Round5MarketFeedService
import io.github.suirinx.gildstep.market.SymbolSearchService
import io.github.suirinx.gildstep.market.models.UnifiedQuote
import io.github.suirinx.gildstep.model.GildstepConstants
import io.github.suirinx.gildstep.model.VaultStateMode
import io.github.suirinx.gildstep.notifications.LiveValuationNotificationManager
import io.github.suirinx.gildstep.security.DeviceLockManager
import io.github.suirinx.gildstep.security.KeystoreResult
import io.github.suirinx.gildstep.security.KeystoreVaultKeyWrapper
import io.github.suirinx.gildstep.security.PinEnvelopeStorage
import io.github.suirinx.gildstep.sync.NetworkPolicies
import io.github.suirinx.gildstep.sync.NetworkPolicyId
import io.github.suirinx.gildstep.sync.OverwriteSnapshotSyncEngine
import io.github.suirinx.gildstep.sync.SyncCoordinator
import io.github.suirinx.gildstep.sync.conflicts.ConflictResolver
import io.github.suirinx.gildstep.sync.merge.MergeEngine
import io.github.suirinx.gildstep.sync.operations.OperationStore
import io.github.suirinx.gildstep.sync.pairing.DevicePairingManager
import io.github.suirinx.gildstep.sync.protocol.DeviceIdentityKeys
import io.github.suirinx.gildstep.sync.protocol.SyncCrypto
import io.github.suirinx.gildstep.sync.protocol.VaultKeyManager
import io.github.suirinx.gildstep.sync.transports.GoogleDriveOAuthManager
import io.github.suirinx.gildstep.sync.transports.S3SecretStore
import io.github.suirinx.gildstep.sync.transports.SharedPrefsGoogleDriveSecretStore
import io.github.suirinx.gildstep.widget.WidgetSafeStatus
import io.github.suirinx.gildstep.widget.WidgetSnapshotStore
import io.github.suirinx.gildstep.worker.SyncExecutionLock
import java.io.File
import java.time.Instant
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import okhttp3.OkHttpClient

private class SharedPrefsPinStorage(
    private val prefs: SharedPreferences,
) : PinEnvelopeStorage {
    override fun loadEnvelopeJson(): String? = prefs.getString(KEY_PIN, null)
    override fun saveEnvelopeJson(json: String) {
        prefs.edit { putString(KEY_PIN, json) }
    }

    override fun clearEnvelope() {
        prefs.edit { remove(KEY_PIN) }
    }

    companion object {
        private const val KEY_PIN = "gildstep_local_pin_scrypt_v1"
    }
}

@Serializable
private data class PersistedDeviceIdentityBlob(
    val ed25519SeedB64: String,
    val x25519PrivB64: String,
)

/**
 * Process-scoped dependency container replacing the monolithic `GildstepViewModel`.
 * Wires SQLite WAL helpers, Fail-Closed `CorruptionRecoveryGuard`, typed repositories,
 * `DeviceLockManager`, lazy zero-GMS `OcrEngine`, Operation Log v1 Peer Sync Engine,
 * Google Drive OAuth PKCE manager, and Independent Real-Time Quotes & FX Engine.
 */
class GildstepAppContainer(
    val appContext: Context,
    dbName: String = GildstepConstants.LEDGER_DB_NAME,
    cacheDbName: String = GildstepConstants.MARKET_CACHE_DB_NAME,
    databaseDirOverride: File? = null,
    val secretCipher: SecretCipher = AndroidKeystoreSecretCipher(),
    pinStorageOverride: PinEnvelopeStorage? = null,
    private val marketQuoteServiceOverride: MarketQuoteService? = null,
    private val publicMarketChartServiceOverride: PublicMarketChartService? = null,
    private val marketRadarServiceOverride: MarketRadarService? = null,
    private val schwabClientOverride: AndroidSchwabClient? = null,
    private val androidIbkrLiveClientOverride: AndroidIbkrLiveClient? = null,
) {
    private val containerScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val json = Json { ignoreUnknownKeys = true }

    val recoveryGuard = CorruptionRecoveryGuard(
        context = appContext,
        dbName = dbName,
        cacheDbName = cacheDbName,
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
        AccountRepository(
            dbHelper = ledgerDbHelper,
            recoveryGuard = recoveryGuard,
            onMutated = { ledgerRepo.notifyChanged() },
            onAccountSyncOp = { opType, account ->
                runCatching { ledgerRepo.emitAccountOperationSync(opType, account) }
            },
        )
    }

    val ledgerRepo: LedgerRepository by lazy {
        LedgerRepository(
            dbHelper = ledgerDbHelper,
            marketCacheDbHelper = marketCacheDbHelper,
            accountRepo = accountRepo,
            recoveryGuard = recoveryGuard,
            identityProvider = { getOrCreateLocalDeviceIdentity() },
            keyManagerProvider = { lid -> getOrInitializeVaultKeyManager(lid) },
            localDisplayName = localDeviceDisplayName,
        )
    }

    val syncStateRepo: SyncStateRepository by lazy {
        SyncStateRepository(ledgerDbHelper, recoveryGuard) {
            ledgerRepo.notifyChanged()
        }
    }

    val operationStore: OperationStore by lazy {
        OperationStore(ledgerDbHelper, recoveryGuard)
    }

    val pairingManager: DevicePairingManager by lazy {
        DevicePairingManager(operationStore, recoveryGuard, ledgerDbHelper)
    }

    val keyWrapper = KeystoreVaultKeyWrapper(secretCipher)

    private val pinStorage: PinEnvelopeStorage = pinStorageOverride ?: SharedPrefsPinStorage(
        appContext.getSharedPreferences("gildstep_lock_store", Context.MODE_PRIVATE),
    )

    val lockManager = DeviceLockManager(keyWrapper, pinStorage)

    val googleDriveOAuth: GoogleDriveOAuthManager by lazy {
        GoogleDriveOAuthManager(
            keyWrapper = keyWrapper,
            secretStore = SharedPrefsGoogleDriveSecretStore(
                appContext.getSharedPreferences("gildstep_gdrive_oauth_v1", Context.MODE_PRIVATE),
            ),
        )
    }

    val s3SecretStore: S3SecretStore by lazy {
        S3SecretStore.create(appContext, cipher = secretCipher)
    }

    val aiApiKeyStore: AiApiKeyStore by lazy {
        AiApiKeyStore.create(appContext, cipher = secretCipher)
    }

    val mobileAiClient: MobileAiClient by lazy {
        MobileAiClient(store = aiApiKeyStore)
    }

    val demoSandboxManager: DemoSandboxManager by lazy {
        DemoSandboxManager(
            context = appContext,
            realLedgerDbHelper = ledgerDbHelper,
            realMarketCacheDbHelper = marketCacheDbHelper,
        )
    }

    val overwriteSyncEngine: OverwriteSnapshotSyncEngine by lazy {
        OverwriteSnapshotSyncEngine(
            dbHelper = ledgerDbHelper,
            recoveryGuard = recoveryGuard,
            isDemoModeProvider = { _isDemoMode.value },
            onLedgerMutated = { ledgerRepo.notifyChanged() },
        )
    }

    private val _isDemoMode = MutableStateFlow(false)
    val isDemoMode: StateFlow<Boolean> = _isDemoMode.asStateFlow()

    suspend fun enterDemoMode(): Boolean = SyncExecutionLock.mutex.withLock {
        withContext(Dispatchers.IO) {
            val localeTag = preferencesRepo.preferences.value.locale.languageTag
            val ok = demoSandboxManager.enterDemoMode(localeTag = localeTag)
            if (ok) {
                synchronized(this@GildstepAppContainer) {
                    cachedVaultKeyManager?.wipeAll()
                    cachedVaultKeyManager = null
                }
                _isDemoMode.value = true
                runCatching { preferencesRepo.load() }
                ledgerRepo.notifyChanged()
                notifyMarketUpdated()
                notifyPreferencesChanged()
            }
            ok
        }
    }

    suspend fun exitDemoMode(): Boolean = SyncExecutionLock.mutex.withLock {
        withContext(Dispatchers.IO) {
            val ok = demoSandboxManager.exitDemoMode()
            _isDemoMode.value = false
            synchronized(this@GildstepAppContainer) {
                cachedVaultKeyManager?.wipeAll()
                cachedVaultKeyManager = null
            }
            val inspected = recoveryGuard.inspectAtStartup()
            if (inspected is VaultBootState.HealthyExisting) {
                runCatching { preferencesRepo.load() }
            }
            ledgerRepo.notifyChanged()
            notifyMarketUpdated()
            notifyPreferencesChanged()
            ok
        }
    }

    private val _marketRevision = MutableStateFlow(0L)
    val marketRevision: StateFlow<Long> = _marketRevision.asStateFlow()

    val ledgerRevision: StateFlow<Long>
        get() = ledgerRepo.revisionFlow

    val preferencesRevision: StateFlow<Long>
        get() = preferencesRepo.preferencesRevision

    fun notifyMarketUpdated() {
        _marketRevision.value = _marketRevision.value + 1L
    }

    fun notifyPreferencesChanged() {
        preferencesRepo.bumpRevision()
    }

    val marketNewsflashService: MarketNewsflashService by lazy {
        MarketNewsflashService()
    }

    val predictionMarketService: PredictionMarketService by lazy {
        PredictionMarketService()
    }

    val disclosureDirectoryService: DisclosureDirectoryService by lazy {
        DisclosureDirectoryService()
    }

    val round5MarketFeedService: Round5MarketFeedService by lazy {
        Round5MarketFeedService(
            getMarketDataSourcePreference = { preferencesRepo.preferences.value.marketDataSourcePreference },
        )
    }

    val marketSourceProbeService: MarketSourceProbeService by lazy {
        MarketSourceProbeService()
    }

    val liveValuationNotificationManager: LiveValuationNotificationManager by lazy {
        LiveValuationNotificationManager(appContext)
    }

    @Volatile
    var latestPublicMarketSummaryText: String? = null
        private set

    fun updatePublicMarketSummaryText(summary: String?) {
        latestPublicMarketSummaryText = summary?.trim()?.takeIf { it.isNotEmpty() }
    }

    val realtimeTranslationService: RealtimeTranslationService by lazy {
        RealtimeTranslationService(cacheDbHelper = marketCacheDbHelper)
    }

    internal val brokerOrderGuard by lazy {
        io.github.suirinx.gildstep.broker.BrokerOrderGuard(
            appContext.getSharedPreferences("gildstep_broker_status", Context.MODE_PRIVATE),
        )
    }

    val schwabClient: AndroidSchwabClient by lazy {
        schwabClientOverride ?: AndroidSchwabClient(
            context = appContext,
            secretCipher = secretCipher,
            isKeystoreLocked = { lockManager.state.value.syncAndOAuthLocked || _isDemoMode.value },
            isReadOnlyLocked = {
                val p = preferencesRepo.preferences.value
                _isDemoMode.value || !p.brokerLiveTradingBetaEnabled || p.brokerReadOnlyLock || lockManager.isLocked || recoveryGuard.isWriteBlocked
            },
            readableScopesProvider = { preferencesRepo.currentBrokerReadableScopesSync().schwab },
        )
    }

    val ibkrFlexClient: AndroidIbkrFlexClient by lazy {
        AndroidIbkrFlexClient(
            context = appContext,
            secretCipher = secretCipher,
            isKeystoreLocked = { lockManager.state.value.syncAndOAuthLocked || _isDemoMode.value },
        )
    }

    val androidIbkrLiveClient: AndroidIbkrLiveClient by lazy {
        androidIbkrLiveClientOverride ?: AndroidIbkrLiveClient(
            context = appContext,
            secretCipher = secretCipher,
            isKeystoreLocked = { lockManager.state.value.syncAndOAuthLocked || _isDemoMode.value },
            isReadOnlyLocked = {
                val p = preferencesRepo.preferences.value
                _isDemoMode.value || !p.brokerLiveTradingBetaEnabled || p.brokerReadOnlyLock || lockManager.isLocked || recoveryGuard.isWriteBlocked
            },
            readableScopesProvider = { preferencesRepo.currentBrokerReadableScopesSync().ibkrGateway },
        )
    }

    private val sharedMarketDataClient: OkHttpClient by lazy {
        NetworkPolicies.buildClient(NetworkPolicyId.MARKET_DATA_POLICY, 6_000L, 6_000L)
    }

    val marketQuoteService: MarketQuoteService by lazy {
        marketQuoteServiceOverride ?: MarketQuoteService(
            marketCacheDbHelper = marketCacheDbHelper,
            sharedMarketDataClient = sharedMarketDataClient,
            onCacheUpdated = { notifyMarketUpdated() },
            getUsMarketDataSource = { preferencesRepo.preferences.value.usMarketDataSource },
            getMarketDataSourcePreference = { preferencesRepo.preferences.value.marketDataSourcePreference },
            schwabQuoteProvider = { identity ->
                val schwabScopes = preferencesRepo.currentBrokerReadableScopesSync().schwab
                if (!schwabScopes.quotes || !schwabClient.isReadyForQuotes()) {
                    null
                } else {
                    val eq = runCatching {
                        schwabClient.fetchExtendedQuotes(listOf(identity.standardSymbol), schwabScopes)[identity.standardSymbol]
                    }.getOrNull()
                    eq?.let { q ->
                        UnifiedQuote(
                            instrumentId = identity.identityKey,
                            source = "schwab",
                            originalSymbol = q.symbol,
                            market = "US",
                            currency = q.currency,
                            priceUnit = "share",
                            priceScaled = q.lastPriceScaled,
                            prevCloseScaled = q.prevCloseScaled,
                            priceType = "spot",
                            marketTradeDate = q.marketTradeDate,
                            observedAt = q.fetchedAtUtc,
                            fetchedAt = q.fetchedAtUtc,
                            firstAvailableAt = q.fetchedAtUtc,
                            quality = "live",
                        )
                    }
                }
            },
        )
    }

    val publicMarketChartService: PublicMarketChartService by lazy {
        publicMarketChartServiceOverride ?: PublicMarketChartService(
            getUsMarketDataSource = { preferencesRepo.preferences.value.usMarketDataSource },
            getMarketDataSourcePreference = { preferencesRepo.preferences.value.marketDataSourcePreference },
            schwabChartProvider = { sym, displayName, interval ->
                val schwabScopes = preferencesRepo.currentBrokerReadableScopesSync().schwab
                if (!schwabScopes.priceHistory || !schwabClient.isReadyForQuotes()) {
                    null
                } else {
                    val brokerInterval = when (interval) {
                        PublicChartInterval.M5 -> BrokerPriceHistoryInterval.M5
                        PublicChartInterval.M15 -> BrokerPriceHistoryInterval.M15
                        PublicChartInterval.M30 -> BrokerPriceHistoryInterval.M30
                        PublicChartInterval.D1 -> BrokerPriceHistoryInterval.D1
                        PublicChartInterval.W1 -> BrokerPriceHistoryInterval.W1
                        PublicChartInterval.MO1 -> BrokerPriceHistoryInterval.MO1
                    }
                    val hist = runCatching { schwabClient.fetchPriceHistory(sym, brokerInterval, schwabScopes) }.getOrNull()
                        ?: return@PublicMarketChartService null
                    val ext = if (schwabScopes.quotes) {
                        runCatching { schwabClient.fetchExtendedQuotes(listOf(sym), schwabScopes)[sym] }.getOrNull()
                    } else {
                        null
                    }
                    val bars = hist.bars.map { b ->
                        PublicKlineBar(
                            timestampMs = b.timestampEpochMs,
                            dateLabel = if (interval.isIntraday) b.dateIso.take(16).replace('T', ' ') else b.dateIso.take(10),
                            open = b.openScaled,
                            high = b.highScaled,
                            low = b.lowScaled,
                            close = b.closeScaled,
                            volume = b.volume,
                        )
                    }
                    val lastScaled = ext?.lastPriceScaled?.takeIf { it > 0L }
                        ?: bars.lastOrNull()?.close
                        ?: return@PublicMarketChartService null
                    // P1 #20-Android: Never fabricate daily prevClose/OHLC/52W from intraday minute bars or short-span windows!
                    val prevScaled = ext?.prevCloseScaled
                        ?: if (interval == PublicChartInterval.D1 && bars.size >= 2) bars[bars.lastIndex - 1].close else null
                    val changeBps = if (prevScaled != null && prevScaled > 0L) {
                        MoneyMath.mulDivHalfEven(lastScaled - prevScaled, MoneyMath.BPS_SCALE, prevScaled).toInt()
                    } else {
                        null
                    }
                    val has52wCoverage = PublicMarketChartService.hasFull52WeekSpan(bars, interval)
                    PublicMarketChartSnapshot(
                        symbol = sym,
                        displayName = UsStockNamePolicy.resolveCanonicalUsName(sym, rawName = ext?.assetName ?: displayName),
                        market = "US",
                        currency = ext?.currency ?: "USD",
                        interval = interval,
                        sourceId = "schwab",
                        isOfficialBroker = true,
                        lastPriceScaled = lastScaled,
                        prevCloseScaled = prevScaled,
                        changeBps = changeBps,
                        openScaled = if (interval == PublicChartInterval.D1) bars.lastOrNull()?.open else null,
                        highScaled = if (interval == PublicChartInterval.D1) bars.lastOrNull()?.high else null,
                        lowScaled = if (interval == PublicChartInterval.D1) bars.lastOrNull()?.low else null,
                        volume = ext?.volume ?: if (interval == PublicChartInterval.D1) bars.lastOrNull()?.volume else null,
                        week52HighScaled = ext?.week52HighScaled ?: if (has52wCoverage) bars.maxOfOrNull { it.high } else null,
                        week52LowScaled = ext?.week52LowScaled ?: if (has52wCoverage) bars.minOfOrNull { it.low } else null,
                        bars = bars,
                        fetchedAtUtc = hist.fetchedAtUtc,
                    )
                }
            },
        )
    }

    val symbolSearchService: SymbolSearchService by lazy {
        SymbolSearchService()
    }

    val qdiiFetcher: QdiiQuotaAndDisclosureFetcher by lazy {
        QdiiQuotaAndDisclosureFetcher()
    }

    val marketRadarService: MarketRadarService by lazy {
        marketRadarServiceOverride ?: MarketRadarService(
            context = appContext,
            publicChartService = publicMarketChartService,
        )
    }

    val marketQuoteCoordinator: MarketQuoteCoordinator by lazy {
        MarketQuoteCoordinator(
            scope = containerScope,
            refreshAllQuotesFn = { refreshAllMarketQuotes() },
            refreshSingleInstrumentFn = { identity, baseCurrency ->
                refreshSingleInstrumentQuote(identity, baseCurrency)
            },
            getRefreshIntervalSec = { preferencesRepo.preferences.value.quoteRefreshIntervalSec },
            isBlockedOrLocked = { !_bootReady.value || recoveryGuard.isWriteBlocked || lockManager.isLocked },
            getHeldMarkets = {
                runCatching {
                    accountRepo.listAssets()
                        .filter { !it.archived && it.market !in setOf("CASH_FI", "NON_STANDARD") }
                        .map { it.market }
                        .toSet()
                }.getOrDefault(emptySet())
            },
        )
    }

    /** Lazy zero-GMS OCR engine (ML Kit model is NEVER loaded during app cold start). */
    private val ocrEngineLazy = lazy { OcrEngine() }
    val ocrEngine: OcrEngine by ocrEngineLazy

    /**
     * Releases non-essential native OCR handles, SQLite page caches, and idle OkHttp connections
     * under OS memory pressure (`onTrimMemory` per #372).
     */
    fun onTrimMemory(level: Int) {
        if (level >= ComponentCallbacks2.TRIM_MEMORY_BACKGROUND) {
            if (ocrEngineLazy.isInitialized()) {
                runCatching { ocrEngineLazy.value.release() }
            }
            runCatching { NetworkPolicies.evictIdleConnections() }
            runCatching { SQLiteDatabase.releaseMemory() }
        }
    }

    // A01: Default SHOW ALL DATA (privacyDefaultMasked = false on fresh install!)
    // P1 #10: Guard initial default privacy mask with a process-scoped AtomicBoolean so repeated
    // in-process background `boot()` calls (AlertBriefWorker / sync workers) NEVER
    // overwrite the user's active manual Privacy Eye mask!
    private val initialPrivacyMaskInitialized = java.util.concurrent.atomic.AtomicBoolean(false)
    // P1-19: Guard initial lock state initialization with the same process-scoped AtomicBoolean so
    // repeated background `boot()` calls (AlertBriefWorker / sync workers)
    // NEVER spontaneously lock an already-unlocked foreground session!
    private val initialLockStateInitialized = java.util.concurrent.atomic.AtomicBoolean(false)
    private val _privacyMasked = MutableStateFlow(false)
    val privacyMasked: StateFlow<Boolean> = _privacyMasked.asStateFlow()

    // A02: Decoupled sensitive screen guard (forces FLAG_SECURE ONLY on PIN/passphrase/vault-key dialogs!)
    private val _sensitiveScreenActive = MutableStateFlow(false)
    val sensitiveScreenActive: StateFlow<Boolean> = _sensitiveScreenActive.asStateFlow()

    private val _pendingDeepLinkPairingUri = MutableStateFlow<String?>(null)
    val pendingDeepLinkPairingUri: StateFlow<String?> = _pendingDeepLinkPairingUri.asStateFlow()

    private val _pendingSchwabCallbackUri = MutableStateFlow<String?>(null)
    val pendingSchwabCallbackUri: StateFlow<String?> = _pendingSchwabCallbackUri.asStateFlow()

    private val _bootReady = MutableStateFlow(false)
    val bootReady: StateFlow<Boolean> = _bootReady.asStateFlow()

    fun setSensitiveScreenActive(active: Boolean) {
        _sensitiveScreenActive.value = active
    }

    fun submitPendingDeepLinkPairingUri(uri: String) {
        _pendingDeepLinkPairingUri.value = uri
    }

    fun consumePendingDeepLinkPairingUri(): String? {
        val current = _pendingDeepLinkPairingUri.value
        _pendingDeepLinkPairingUri.value = null
        return current
    }

    fun submitPendingSchwabCallbackUri(uri: String) {
        _pendingSchwabCallbackUri.value = uri
    }

    fun consumePendingSchwabCallbackUri(): String? {
        val current = _pendingSchwabCallbackUri.value
        _pendingSchwabCallbackUri.value = null
        return current
    }

    @Volatile
    private var cachedDeviceIdentity: DeviceIdentityKeys? = null

    @Volatile
    private var cachedVaultKeyManager: VaultKeyManager? = null

    val localDeviceDisplayName: String
        get() = listOfNotNull(Build.MANUFACTURER, Build.MODEL)
            .joinToString(" ")
            .trim()
            .ifBlank { "Android Device" }

    fun togglePrivacyMask() {
        _privacyMasked.value = !_privacyMasked.value
        refreshSafeWidgetStatusAsync()
    }

    fun setPrivacyMasked(masked: Boolean) {
        _privacyMasked.value = masked
        refreshSafeWidgetStatusAsync()
    }

    fun createMergeEngine(ledgerId: String): MergeEngine =
        MergeEngine(
            operationStore = operationStore,
            ledgerId = ledgerId,
            onOperationsEvaluated = { allOps, eval ->
                ledgerRepo.materializeEvaluatedOperationsSync(allOps, eval)
            },
            onAfterCommit = { ledgerRepo.bumpRevisionAfterSyncCommit() },
        )

    fun createConflictResolver(ledgerId: String): ConflictResolver =
        ConflictResolver(
            operationStore = operationStore,
            syncStateRepo = syncStateRepo,
            mergeEngine = createMergeEngine(ledgerId),
        )

    fun createSyncCoordinator(ledgerId: String): SyncCoordinator =
        SyncCoordinator(
            ledgerId = ledgerId,
            operationStore = operationStore,
            mergeEngine = createMergeEngine(ledgerId),
            syncStateRepo = syncStateRepo,
            recoveryGuard = recoveryGuard,
            lockManager = lockManager,
            executionMutex = SyncExecutionLock.mutex,
            installEpoch = { bundle, identity, keyManager ->
                val pinnedKey = ledgerDbHelper.readableDatabase.rawQuery(
                    "SELECT value_json FROM app_meta WHERE key = 'admin_revocation_public_key_b64'", null,
                ).use { c -> if (c.moveToFirst()) c.getString(0).trim('"') else null }
                check(!pinnedKey.isNullOrBlank()) { "Sync setup needs to be refreshed" }
                pairingManager.applySignedEpochBundle(
                    bundle, SyncCrypto.b64Decode(pinnedKey), identity, keyManager,
                ) { raw ->
                    val wrapped = keyWrapper.wrapMasterKey(raw)
                    check(wrapped is KeystoreResult.Ok) { "Device storage is locked" }
                    wrapped.value to "android_keystore"
                }
            },
            isDemoModeProvider = { _isDemoMode.value },
        )

    /**
     * Strictly read-only lookup of the local device ID (`cachedDeviceIdentity` or `app_meta.local_actor_id`).
     * NEVER generates, caches, or overwrites any persisted device identity.
     */
    fun readLocalDeviceIdReadOnly(): String? {
        cachedDeviceIdentity?.let { return it.deviceId }
        if (recoveryGuard.isWriteBlocked) return null
        return runCatching {
            ledgerDbHelper.readableDatabase.rawQuery(
                "SELECT value_json FROM app_meta WHERE key = ?",
                arrayOf("local_actor_id"),
            ).use { c ->
                if (!c.moveToFirst()) null
                else c.getString(0)?.trim()?.removeSurrounding("\"")?.takeIf { it.isNotBlank() }
            }
        }.getOrNull()
    }

    internal val deviceIdentityPrefsName: String =
        if (dbName == GildstepConstants.LEDGER_DB_NAME) "gildstep_device_identity_v1" else "gildstep_device_identity_v1_$dbName"

    /**
     * Loads or generates the local Android device's permanent Ed25519 + X25519 identity,
     * wrapped strictly through Android Keystore (NEVER written to disk in plaintext).
     * Fail-closed: if a persisted wrapped identity exists and cannot be unwrapped/decoded,
     * throws instead of generating or overwriting it.
     */
    fun getOrCreateLocalDeviceIdentity(): DeviceIdentityKeys {
        cachedDeviceIdentity?.let { return it }
        synchronized(this) {
            cachedDeviceIdentity?.let { return it }
            val prefs = appContext.getSharedPreferences(deviceIdentityPrefsName, Context.MODE_PRIVATE)
            val existingWrapped = prefs.getString("identity_wrapped_b64", null)
            if (existingWrapped != null) {
                val unwrapped = keyWrapper.unwrapSecretString(existingWrapped)
                if (unwrapped !is KeystoreResult.Ok) {
                    throw IllegalStateException("PERSISTED_DEVICE_IDENTITY_UNAVAILABLE")
                }
                val blob = runCatching {
                    json.decodeFromString(PersistedDeviceIdentityBlob.serializer(), unwrapped.value)
                }.getOrNull() ?: throw IllegalStateException("PERSISTED_DEVICE_IDENTITY_CORRUPT")
                val loaded = SyncCrypto.deriveDeviceIdentityKeys(
                    ed25519SeedRaw = SyncCrypto.b64Decode(blob.ed25519SeedB64),
                    x25519PrivRaw = SyncCrypto.b64Decode(blob.x25519PrivB64),
                )
                cachedDeviceIdentity = loaded
                return loaded
            }
            val fresh = SyncCrypto.generateDeviceIdentityKeys()
            val blobJson = json.encodeToString(
                PersistedDeviceIdentityBlob.serializer(),
                PersistedDeviceIdentityBlob(
                    ed25519SeedB64 = SyncCrypto.b64Encode(fresh.ed25519SeedRaw),
                    x25519PrivB64 = SyncCrypto.b64Encode(fresh.x25519PrivateKeyRaw),
                ),
            )
            val wrapped = keyWrapper.wrapSecretString(blobJson)
            if (wrapped !is KeystoreResult.Ok) {
                throw IllegalStateException("DEVICE_IDENTITY_KEYSTORE_UNAVAILABLE")
            }
            prefs.edit { putString("identity_wrapped_b64", wrapped.value) }
            cachedDeviceIdentity = fresh
            return fresh
        }
    }

    /**
     * Loads or initializes an in-memory [VaultKeyManager] backed by Keystore-wrapped `vault_key_ring`.
     * Strictly re-binds whenever [ledgerId] changes (e.g. after pairing adopts Desktop's authoritative ledgerId).
     */
    fun getOrInitializeVaultKeyManager(ledgerId: String): VaultKeyManager {
        cachedVaultKeyManager?.takeIf { it.ledgerId == ledgerId }?.let { return it }
        synchronized(this) {
            cachedVaultKeyManager?.takeIf { it.ledgerId == ledgerId }?.let { return it }
            val mgr = VaultKeyManager(ledgerId = ledgerId)
            val db = ledgerDbHelper.readableDatabase
            var loadedAny = false
            db.rawQuery(
                "SELECT key_epoch, wrapped_master_key_b64, is_active FROM vault_key_ring WHERE ledger_id = ? ORDER BY key_epoch ASC",
                arrayOf(ledgerId),
            ).use { c ->
                while (c.moveToNext()) {
                    val epoch = c.getInt(0)
                    val wrappedB64 = c.getString(1)
                    val isActive = c.getInt(2) == 1
                    val unwrapped = keyWrapper.unwrapMasterKey(wrappedB64)
                    // Never replace an existing key with a new one during a temporary lock.
                    check(unwrapped is KeystoreResult.Ok) { "Device storage is locked" }
                    mgr.setMasterKey(epoch, unwrapped.value, makeActive = isActive)
                    unwrapped.value.fill(0)
                    loadedAny = true
                }
            }
            if (!loadedAny && !recoveryGuard.isWriteBlocked) {
                val freshKey = keyWrapper.generateRandomMasterKey()
                try {
                    mgr.setMasterKey(1, freshKey, makeActive = true)
                    val wrapped = keyWrapper.wrapMasterKey(freshKey)
                    check(wrapped is KeystoreResult.Ok) { "Device storage is locked" }
                    operationStore.saveWrappedKeyRingEntry(
                        keyEpoch = 1,
                        ledgerId = ledgerId,
                        wrappedMasterKeyB64 = wrapped.value,
                        wrapMechanism = "android_keystore",
                        masterKeyFingerprintSha256 = SyncCrypto.sha256Hex(freshKey),
                        isActive = true,
                    )
                } finally {
                    freshKey.fill(0)
                }
            }
            cachedVaultKeyManager = mgr
            return mgr
        }
    }

    /**
     * Creates a fresh [VaultKeyManager] bound to a newly paired authoritative [ledgerId]
     * prior to installing Desktop's bootstrap key ring (never generates a stray random key).
     */
    fun createVaultKeyManagerForBootstrap(ledgerId: String): VaultKeyManager =
        VaultKeyManager(ledgerId = ledgerId)

    /**
     * Installs an adopted [VaultKeyManager] after pairing bootstrap succeeds and clears any stale cache.
     */
    fun installAdoptedVaultKeyManager(keyManager: VaultKeyManager) {
        synchronized(this) {
            cachedVaultKeyManager = keyManager
        }
    }

    /**
     * Refreshes real-time quotes & FX rates independently on Android for all held instruments
     * and foreign currencies using [marketQuoteService], deduplicating instruments by canonical
     * `identityKey` across all accounts (P0-12).
     */
    suspend fun refreshAllMarketQuotes(): QuoteBatchRefreshReport {
        val prefs = preferencesRepo.preferences.value
        val assets = accountRepo.listAssets().filter { !it.archived }
        val instrumentById = accountRepo.listInstruments().associateBy { it.id }
        val instruments = assets
            .filter { it.market !in setOf("CASH_FI", "NON_STANDARD") && it.symbol.isNotBlank() }
            .map { asset ->
                val inst = instrumentById[asset.instrumentId]
                InstrumentIdentityResolver.resolve(
                    symbol = inst?.standardSymbol ?: asset.symbol,
                    market = inst?.market ?: asset.market,
                    assetType = inst?.assetType ?: if (asset.assetClass == "etf") "etf" else null,
                    currencyOverride = inst?.currency ?: asset.currency,
                )
            }
            .distinctBy { it.identityKey }

        val currencies = (assets.map { it.currency } + accountRepo.listAccounts().map { it.defaultCurrency })
            .map { it.uppercase() }
            .distinct()
            .filter { it != prefs.baseCurrency.uppercase() }
        val fxPairs = currencies.map { it to prefs.baseCurrency.uppercase() }

        return marketQuoteService.refreshBatch(instruments = instruments, fxPairs = fxPairs)
    }

    /**
     * Targeted immediate quote + FX fetch right after adding a holding or committing a trade.
     */
    suspend fun refreshSingleInstrumentQuote(
        identity: io.github.suirinx.gildstep.domain.money.InstrumentIdentity,
        baseCurrency: String,
    ) {
        if (identity.market in setOf("CASH_FI", "NON_STANDARD")) return
        val fxPairs = if (!identity.currency.equals(baseCurrency, ignoreCase = true)) {
            listOf(identity.currency.uppercase() to baseCurrency.uppercase())
        } else {
            emptyList()
        }
        marketQuoteService.refreshBatch(instruments = listOf(identity), fxPairs = fxPairs)
    }

    /**
     * Strict startup sequence (Spec §4.2 + Wave A A01/A15):
     * 1. Inspect disk traces via isolated copy BEFORE opening main DB.
     * 2. If healthy existing -> load preferences & configure fail-closed lock; respect `privacyDefaultMasked` (default false!).
     * 3. Update Glance widget snapshot BEFORE returning bootReady.
     * 4. Kick off non-blocking background quote refresh if vault is healthy & unlocked.
     */
    suspend fun boot(deferWidgetCompute: Boolean = false): VaultBootState {
        val bootState = withContext(Dispatchers.IO) {
            // Round 6 §16.3: One-time targeted cleanup removing ONLY deprecated social token SharedPreferences
            // (strictly NEVER touches any other settings, sync keys, or broker credentials!).
            runCatching {
                val legacySocialPrefs = appContext.getSharedPreferences("gildstep_social_tokens_enc_v1", Context.MODE_PRIVATE)
                if (legacySocialPrefs.all.isNotEmpty()) {
                    legacySocialPrefs.edit { clear() }
                }
                appContext.deleteSharedPreferences("gildstep_social_tokens_enc_v1")
            }
            val inspected = recoveryGuard.inspectAtStartup()
            when (inspected) {
                is VaultBootState.HealthyExisting -> {
                    val prefs = preferencesRepo.load()
                    if (initialPrivacyMaskInitialized.compareAndSet(false, true)) {
                        _privacyMasked.value = prefs.privacyDefaultMasked
                    }
                    if (initialLockStateInitialized.compareAndSet(false, true)) {
                        lockManager.initialize(
                            biometricLockEnabled = prefs.biometricLockEnabled,
                            pinLockEnabled = prefs.pinLockEnabled,
                        )
                    } else {
                        lockManager.refreshKeystoreHealthWithoutLockingForeground()
                    }
                    if (!deferWidgetCompute) refreshSafeWidgetStatus(inspected)
                }

                is VaultBootState.CleanNeedsOnboarding -> {
                    if (initialPrivacyMaskInitialized.compareAndSet(false, true)) {
                        _privacyMasked.value = false
                    }
                    if (initialLockStateInitialized.compareAndSet(false, true)) {
                        lockManager.initialize(biometricLockEnabled = false, pinLockEnabled = false)
                    }
                    if (!deferWidgetCompute) refreshSafeWidgetStatus(inspected)
                }

                is VaultBootState.CorruptedReadOnly -> {
                    _privacyMasked.value = true
                    if (initialLockStateInitialized.compareAndSet(false, true)) {
                        lockManager.initialize(biometricLockEnabled = false, pinLockEnabled = false)
                    }
                    if (!deferWidgetCompute) refreshSafeWidgetStatus(inspected)
                }
            }
            inspected
        }
        _bootReady.value = true
        if (deferWidgetCompute) {
            refreshSafeWidgetStatusAsync()
        }
        if (bootState is VaultBootState.HealthyExisting && !lockManager.isLocked && !_isDemoMode.value) {
            marketQuoteCoordinator.onBootCompleted()
        }
        return bootState
    }

    /**
     * P1-10: Cold-start background sync initializer (used by `SyncWorker`).
     * Loads preferences & verifies hardware Keystore health WITHOUT locking any active foreground session!
     */
    suspend fun ensureBackgroundSyncReady(boot: VaultBootState) = withContext(Dispatchers.IO) {
        if (boot is VaultBootState.HealthyExisting) {
            runCatching { preferencesRepo.load() }
            lockManager.refreshKeystoreHealthWithoutLockingForeground()
        }
    }

    /**
     * P1-9: Centralized, lock-guarded restore of a verified local `.sqlite.bak` / staging DB file.
     * Serializes against active sync + concurrent DB swaps, closes `ledgerDbHelper` cleanly before
     * replacing the DB on disk, reopens it, reloads preferences, and notifies all reactive observers!
     */
    suspend fun restoreLedgerFromStagingFile(stagedDbFile: File): VaultBootState =
        SyncExecutionLock.mutex.withLock {
            val restored = recoveryGuard.restoreFromVerifiedStagingFile(
                stagedDbFile = stagedDbFile,
                beforeReplace = ::closeLedgerHandlesBeforeSwap,
            )
            reopenAfterVerifiedRestore(restored)
            restored
        }

    /**
     * P1-9: Centralized, lock-guarded restore of a passphrase-encrypted `.gsbackup` archive.
     */
    suspend fun restoreLedgerFromGsbackupBytes(
        archiveBytes: ByteArray,
        passphrase: String,
    ): VaultBootState = SyncExecutionLock.mutex.withLock {
        val restored = recoveryGuard.restoreFromGsbackupBytes(
            archiveBytes = archiveBytes,
            passphrase = passphrase,
            beforeReplace = ::closeLedgerHandlesBeforeSwap,
        )
        reopenAfterVerifiedRestore(restored)
        restored
    }

    private fun closeLedgerHandlesBeforeSwap() {
        runCatching { ledgerDbHelper.close() }
        dbErrorHandler.resetFlagForVerifiedRestore()
        synchronized(this) {
            cachedVaultKeyManager = null
        }
    }

    private suspend fun reopenAfterVerifiedRestore(restoredState: VaultBootState) {
        if (restoredState is VaultBootState.HealthyExisting) {
            withContext(Dispatchers.IO) {
                ledgerDbHelper.readableDatabase
            }
            val prefs = preferencesRepo.load()
            setPrivacyMasked(prefs.privacyDefaultMasked)
            ledgerRepo.notifyChanged()
            refreshSafeWidgetStatusSuspending()
        }
    }

    /**
     * C06 Race Fix: Suspending snapshot writer strictly awaited BEFORE Glance `updateAll()`.
     */
    suspend fun refreshSafeWidgetStatusSuspending() {
        val state = recoveryGuard.bootState.value ?: VaultBootState.CleanNeedsOnboarding
        refreshSafeWidgetStatus(state)
    }

    fun refreshSafeWidgetStatusAsync() {
        containerScope.launch {
            refreshSafeWidgetStatusSuspending()
        }
    }

    private suspend fun refreshSafeWidgetStatus(bootState: VaultBootState) {
        val pending = if (bootState is VaultBootState.HealthyExisting) {
            runCatching { syncStateRepo.countPendingOutbox() }.getOrDefault(0)
        } else {
            0
        }
        val mode = when {
            lockManager.isLocked -> VaultStateMode.LOCKED
            bootState is VaultBootState.CorruptedReadOnly -> VaultStateMode.CORRUPTED
            bootState is VaultBootState.CleanNeedsOnboarding -> VaultStateMode.EMPTY
            pending > 0 -> VaultStateMode.UNSYNCED
            else -> VaultStateMode.READY
        }
        val conflicts = if (bootState is VaultBootState.HealthyExisting) {
            runCatching { syncStateRepo.countOpenConflicts() }.getOrDefault(0)
        } else {
            0
        }
        val prefs = preferencesRepo.preferences.value
        val allowShowAmounts = prefs.widgetShowAmounts &&
            !lockManager.isLocked &&
            !_privacyMasked.value &&
            bootState is VaultBootState.HealthyExisting
        val allowNotificationAmounts = prefs.persistentTickerNotification &&
            !lockManager.isLocked &&
            !_privacyMasked.value &&
            bootState is VaultBootState.HealthyExisting

        var holdingCount = 0
        var accountCount = 0
        var displayTotalText: String? = null
        var displayTodayPnlText: String? = null
        var displayReturnText: String? = null
        var displayTodayDirection = 0

        if (bootState is VaultBootState.HealthyExisting) {
            runCatching {
                if (allowShowAmounts || allowNotificationAmounts) {
                    val accounts = accountRepo.listAccounts(includeArchived = false)
                    val assets = accountRepo.listAssets()
                    accountCount = accounts.size
                    holdingCount = assets.count { !it.archived && it.assetClass != "cash" }
                    val instruments = accountRepo.listInstruments()
                    val summary = io.github.suirinx.gildstep.domain.ledger.LedgerEngine.computePortfolioSummary(
                        scope = io.github.suirinx.gildstep.model.PortfolioScope.INVESTMENT,
                        asOfDate = java.time.LocalDate.now().toString(),
                        baseCurrency = prefs.baseCurrency,
                        accounts = accounts,
                        assets = assets,
                        events = ledgerRepo.listAllEvents(),
                        positionEntries = ledgerRepo.listAllPositionEntries(),
                        cashEntries = ledgerRepo.listAllCashEntries(),
                        quoteSnapshots = ledgerRepo.listQuoteSnapshots(),
                        fxSnapshots = ledgerRepo.listFxSnapshots(),
                        instruments = instruments,
                    )
                    holdingCount = summary.holdings.size
                    displayTotalText = io.github.suirinx.gildstep.domain.PrivacyFormatters.formatMinorCurrency(
                        amountMinor = summary.netWorthBaseMinor,
                        currency = prefs.baseCurrency,
                        privacyMasked = false,
                        signed = false,
                    )
                    val todayPnl = summary.dailyPnlBaseMinor
                    if (todayPnl != null) {
                        displayTodayPnlText = io.github.suirinx.gildstep.domain.PrivacyFormatters.formatMinorCurrency(
                            amountMinor = todayPnl,
                            currency = prefs.baseCurrency,
                            privacyMasked = false,
                            signed = true,
                        )
                        displayTodayDirection = todayPnl.compareTo(0L)
                    }
                    displayReturnText = summary.dailyReturnBps?.let {
                        io.github.suirinx.gildstep.domain.PrivacyFormatters.formatReturnBps(it)
                    }
                } else {
                    accountCount = accountRepo.countActiveAccounts()
                    holdingCount = accountRepo.countActiveNonCashAssets()
                }
            }
        }

        val isZh = prefs.locale == io.github.suirinx.gildstep.model.AppLocale.ZH_CN
        val publicMarketLine = latestPublicMarketSummaryText

        WidgetSnapshotStore.saveSafeStatus(
            appContext,
            WidgetSafeStatus(
                stateMode = mode,
                pendingOutboxCount = pending,
                openConflictCount = conflicts,
                colorConvention = prefs.colorConvention,
                isDarkTheme = prefs.themeMode != io.github.suirinx.gildstep.model.ThemeMode.LIGHT,
                updatedAt = Instant.now().toString(),
                showAmounts = allowShowAmounts,
                positionCount = holdingCount,
                accountCount = accountCount,
                displayTotalText = if (allowShowAmounts) displayTotalText else null,
                displayTodayPnlText = if (allowShowAmounts) displayTodayPnlText else null,
                displayReturnText = if (allowShowAmounts) displayReturnText else null,
                displayTodayDirection = if (allowShowAmounts) displayTodayDirection else 0,
                localeTag = prefs.locale.languageTag,
                marketSummaryText = publicMarketLine,
            ),
        )

        // Pro P11: Synchronize Ongoing Live Valuation Notification (scrubs IMMEDIATELY on privacyMasked / lock!)
        liveValuationNotificationManager.syncOngoingNotification(
            enabled = prefs.persistentTickerNotification && bootState is VaultBootState.HealthyExisting,
            isZh = isZh,
            isLocked = lockManager.isLocked,
            privacyMasked = _privacyMasked.value,
            displayTotalText = if (allowNotificationAmounts) displayTotalText else null,
            displayTodayPnlText = if (allowNotificationAmounts) displayTodayPnlText else null,
            displayReturnText = if (allowNotificationAmounts) displayReturnText else null,
            marketSummaryText = publicMarketLine,
        )
    }

    fun close() {
        cachedVaultKeyManager?.wipeAll()
        cachedVaultKeyManager = null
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
