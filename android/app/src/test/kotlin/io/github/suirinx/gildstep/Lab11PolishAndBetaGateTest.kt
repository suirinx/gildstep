package io.github.suirinx.gildstep

import android.content.Context
import android.os.Looper
import androidx.core.content.edit
import androidx.test.core.app.ApplicationProvider
import io.github.suirinx.gildstep.broker.AndroidIbkrLiveClient
import io.github.suirinx.gildstep.broker.AndroidSchwabClient
import io.github.suirinx.gildstep.broker.BrokerApiException
import io.github.suirinx.gildstep.broker.BrokerOrderDraft
import io.github.suirinx.gildstep.broker.BrokerOrderGuard
import io.github.suirinx.gildstep.broker.BrokerOrderSide
import io.github.suirinx.gildstep.broker.BrokerOrderType
import io.github.suirinx.gildstep.broker.BrokerProviderId
import io.github.suirinx.gildstep.broker.BrokerReadOnlyLockedException
import io.github.suirinx.gildstep.broker.BrokerReadableScopesConfig
import io.github.suirinx.gildstep.broker.IbkrLiveConfig
import io.github.suirinx.gildstep.broker.IbkrLiveConnectionMode
import io.github.suirinx.gildstep.broker.PendingBrokerOrderCheck
import io.github.suirinx.gildstep.crypto.InMemorySecretCipher
import io.github.suirinx.gildstep.crypto.SecretCipher
import io.github.suirinx.gildstep.domain.ledger.LedgerEngine
import io.github.suirinx.gildstep.domain.market.QuoteFreshnessFormatter
import io.github.suirinx.gildstep.model.AccountRecord
import io.github.suirinx.gildstep.model.AccountType
import io.github.suirinx.gildstep.model.AssetRecord
import io.github.suirinx.gildstep.model.LedgerEventRecord
import io.github.suirinx.gildstep.model.PortfolioScope
import io.github.suirinx.gildstep.model.PositionEntryRecord
import io.github.suirinx.gildstep.model.QuoteHistoryRecord
import io.github.suirinx.gildstep.model.SyncTransportConfigRecord
import io.github.suirinx.gildstep.model.TrustedDeviceRecord
import io.github.suirinx.gildstep.model.UserPreferences
import io.github.suirinx.gildstep.sync.DirectPeerEligibility
import io.github.suirinx.gildstep.sync.DirectPeerTargetValidator
import io.github.suirinx.gildstep.sync.NetworkPolicyId
import io.github.suirinx.gildstep.sync.PolicyValidationOptions
import io.github.suirinx.gildstep.sync.protocol.SyncCrypto
import io.github.suirinx.gildstep.sync.transports.DirectHttpTransport
import io.github.suirinx.gildstep.ui.components.formatLocalTimestamp
import io.github.suirinx.gildstep.ui.screens.formatBrokerPositionDisplay
import io.github.suirinx.gildstep.ui.screens.formatSyncDestinationDisplayLabel
import io.github.suirinx.gildstep.ui.screens.formatTrustedDeviceDisplayLabel
import io.github.suirinx.gildstep.ui.screens.isSensitiveDraftMarketData
import io.github.suirinx.gildstep.ui.screens.localizedBrokerStatusMessage
import io.github.suirinx.gildstep.viewmodel.BrokerConnectTab
import io.github.suirinx.gildstep.viewmodel.BrokerConnectViewModel
import io.github.suirinx.gildstep.viewmodel.GildstepAppContainer
import io.github.suirinx.gildstep.viewmodel.SettingsViewModel
import io.github.suirinx.gildstep.viewmodel.SyncViewModel
import java.net.SocketTimeoutException
import java.time.Duration
import java.time.Instant
import java.time.ZoneId
import java.util.UUID
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class Lab11PolishAndBetaGateTest {

    private val context: Context
        get() = ApplicationProvider.getApplicationContext()

    private val containers = mutableListOf<GildstepAppContainer>()

    @After
    fun tearDown() {
        containers.forEach { runCatching { it.close() } }
        containers.clear()
    }

    private suspend fun waitUntil(timeoutMs: Long = 5_000L, predicate: () -> Boolean) {
        val deadline = System.currentTimeMillis() + timeoutMs
        while (System.currentTimeMillis() < deadline) {
            Shadows.shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(25))
            if (predicate()) return
            withContext(Dispatchers.IO) { delay(25) }
        }
        Shadows.shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(25))
        assertTrue("Condition timed out after ${timeoutMs}ms", predicate())
    }

    @Test
    fun brokerLiveTradingBetaGateDefaultsOffAndBlocksLiveOrderFlowsUntilEnabled(): Unit = runBlocking {
        val defaults = UserPreferences()
        assertFalse("Broker Live Trading Beta must default to OFF", defaults.brokerLiveTradingBetaEnabled)
        assertTrue("Read-only lock must default to ON", defaults.brokerReadOnlyLock)
        assertNull("lastUpdateCheckAt must default to null", defaults.lastUpdateCheckAt)

        val suffix = UUID.randomUUID().toString().take(8)
        val container = GildstepAppContainer(
            appContext = context,
            dbName = "lab11_beta_$suffix.db",
            cacheDbName = "lab11_beta_cache_$suffix.db",
            secretCipher = InMemorySecretCipher(),
        ).also { containers += it }
        container.ledgerDbHelper.writableDatabase
        container.preferencesRepo.load()

        val settingsVm = SettingsViewModel(container)
        val brokerVm = BrokerConnectViewModel(container)
        waitUntil { !brokerVm.uiState.value.isBusy }

        // Default OFF: cannot select LIVE_TRADE tab, unlock read-only, preview, submit, cancel, or replace
        brokerVm.selectTab(BrokerConnectTab.LIVE_TRADE)
        assertEquals(BrokerConnectTab.SCHWAB, brokerVm.uiState.value.activeTab)

        // Focus broker orders works even when Beta is OFF and switches to the matching broker tab
        brokerVm.focusBrokerOrders("IBKR")
        assertEquals(BrokerConnectTab.IBKR_FLEX, brokerVm.uiState.value.activeTab)
        brokerVm.focusBrokerOrders("Schwab")
        assertEquals(BrokerConnectTab.SCHWAB, brokerVm.uiState.value.activeTab)

        brokerVm.toggleReadOnlyLock(locked = false)
        assertEquals("LIVE_TRADING_BETA_DISABLED", brokerVm.uiState.value.statusCode)
        assertTrue(brokerVm.uiState.value.brokerReadOnlyLock)

        brokerVm.previewLiveOrder()
        assertEquals("LIVE_TRADING_BETA_DISABLED", brokerVm.uiState.value.statusCode)

        brokerVm.submitLiveOrder()
        assertEquals("LIVE_TRADING_BETA_DISABLED", brokerVm.uiState.value.statusCode)

        brokerVm.cancelLiveOrder(BrokerProviderId.SCHWAB, "HASH-1234", "ORD-1")
        assertEquals("LIVE_TRADING_BETA_DISABLED", brokerVm.uiState.value.statusCode)

        brokerVm.replaceSchwabOrder(
            accountHash = "HASH-1234",
            orderId = "ORD-1",
            draft = BrokerOrderDraft(symbol = "AAPL", side = BrokerOrderSide.BUY, quantityDecimal = "1"),
        )
        assertEquals("LIVE_TRADING_BETA_DISABLED", brokerVm.uiState.value.statusCode)

        // Enabling Beta opt-in unlocks tab BUT MUST KEEP brokerReadOnlyLock = true until separately unlocked
        settingsVm.setBrokerLiveTradingBetaEnabled(true)
        waitUntil { brokerVm.uiState.value.brokerLiveTradingBetaEnabled }
        assertTrue("Enabling Beta must keep brokerReadOnlyLock = true until explicitly unlocked", brokerVm.uiState.value.brokerReadOnlyLock)
        brokerVm.selectTab(BrokerConnectTab.LIVE_TRADE)
        assertEquals(BrokerConnectTab.LIVE_TRADE, brokerVm.uiState.value.activeTab)

        // Disabling Beta re-locks read-only immediately and moves off LIVE_TRADE
        settingsVm.setBrokerLiveTradingBetaEnabled(false)
        waitUntil { !brokerVm.uiState.value.brokerLiveTradingBetaEnabled }
        assertTrue(brokerVm.uiState.value.brokerReadOnlyLock)
        assertEquals(BrokerConnectTab.SCHWAB, brokerVm.uiState.value.activeTab)
    }

    @Test
    fun legacyPersistedUnlockedPrefsFailClosedAndClientsEnforceBetaFlag(): Unit = runBlocking {
        val suffix = UUID.randomUUID().toString().take(8)
        val container = GildstepAppContainer(
            appContext = context,
            dbName = "lab11_legacy_$suffix.db",
            cacheDbName = "lab11_legacy_cache_$suffix.db",
            secretCipher = InMemorySecretCipher(),
        ).also { containers += it }
        val db = container.ledgerDbHelper.writableDatabase
        // Simulate legacy v1.0 preferences JSON with brokerReadOnlyLock=false and NO brokerLiveTradingBetaEnabled field
        db.execSQL(
            "INSERT OR REPLACE INTO local_preferences(key, value_json, updated_at) VALUES (?, ?, ?)",
            arrayOf("user_preferences", """{"brokerReadOnlyLock":false,"baseCurrency":"USD"}""", "2026-12-01T00:00:00Z"),
        )

        val loaded = container.preferencesRepo.load()
        assertFalse(loaded.brokerLiveTradingBetaEnabled)
        assertTrue("Legacy unlocked prefs without Beta opt-in MUST fail closed to brokerReadOnlyLock=true", loaded.brokerReadOnlyLock)

        // Even if someone tries to placeOrder directly on Schwab or IBKR client while Beta is OFF, client rejects fail-closed
        val schwabErr = runCatching {
            container.schwabClient.placeOrder("HASH-1", BrokerOrderDraft(symbol = "AAPL", side = BrokerOrderSide.BUY, quantityDecimal = "1"))
        }.exceptionOrNull()
        assertTrue("Schwab client must throw BrokerReadOnlyLockedException when Beta is OFF", schwabErr is BrokerReadOnlyLockedException)

        val ibkrErr = runCatching {
            container.androidIbkrLiveClient.placeOrder("U123456", BrokerOrderDraft(provider = BrokerProviderId.IBKR_LIVE, symbol = "AAPL", side = BrokerOrderSide.BUY, quantityDecimal = "1"))
        }.exceptionOrNull()
        assertTrue(
            "IBKR client must fail closed with READ_ONLY_LOCKED when Beta is OFF, got $ibkrErr",
            ibkrErr is BrokerReadOnlyLockedException || (ibkrErr as? BrokerApiException)?.errorCode == "READ_ONLY_LOCKED",
        )
    }

    @Test
    fun concurrentPreferencesUpdateNeverClobbersBetaDisableLock(): Unit = runBlocking {
        val suffix = UUID.randomUUID().toString().take(8)
        val container = GildstepAppContainer(
            appContext = context,
            dbName = "lab11_mutex_$suffix.db",
            cacheDbName = "lab11_mutex_cache_$suffix.db",
            secretCipher = InMemorySecretCipher(),
        ).also { containers += it }
        container.ledgerDbHelper.writableDatabase
        container.preferencesRepo.load()

        // Opt in and unlock first
        container.preferencesRepo.update { it.copy(brokerLiveTradingBetaEnabled = true, brokerReadOnlyLock = false) }
        assertTrue(container.preferencesRepo.preferences.value.brokerLiveTradingBetaEnabled)
        assertFalse(container.preferencesRepo.preferences.value.brokerReadOnlyLock)

        // Race concurrent unrelated preference updates against disabling Beta
        val jobs = (1..12).map { idx ->
            async(Dispatchers.IO) {
                if (idx == 6) {
                    container.preferencesRepo.update { it.copy(brokerLiveTradingBetaEnabled = false, brokerReadOnlyLock = true) }
                } else {
                    container.preferencesRepo.update { it.copy(quoteRefreshIntervalSec = 15 + idx) }
                }
            }
        }
        jobs.awaitAll()

        val finalPrefs = container.preferencesRepo.load()
        assertFalse("Beta disable MUST survive concurrent preference updates", finalPrefs.brokerLiveTradingBetaEnabled)
        assertTrue("Effective read-only lock MUST remain true after Beta disable", finalPrefs.brokerReadOnlyLock)
    }

    @Test
    fun persistedDeviceIdentityUnwrapFailureFailsClosedWithoutOverwriting(): Unit = runBlocking {
        val suffix = UUID.randomUUID().toString().take(8)
        val dbName = "lab11_id_$suffix.db"
        val workingContainer = GildstepAppContainer(
            appContext = context,
            dbName = dbName,
            cacheDbName = "lab11_id_cache_$suffix.db",
            secretCipher = InMemorySecretCipher(),
        ).also { containers += it }
        val idPrefs = context.getSharedPreferences(workingContainer.deviceIdentityPrefsName, Context.MODE_PRIVATE)
        idPrefs.edit(commit = true) { clear() }
        workingContainer.ledgerDbHelper.writableDatabase
        val original = workingContainer.getOrCreateLocalDeviceIdentity()
        val originalWrapped = idPrefs.getString("identity_wrapped_b64", null)
        assertNotNull(originalWrapped)

        // Now inject a failing cipher simulating transient Keystore unwrap failure on the SAME dbName
        val failingCipher = object : SecretCipher {
            override fun encrypt(plaintext: ByteArray): ByteArray = throw IllegalStateException("Keystore transiently locked")
            override fun decrypt(ciphertext: ByteArray): ByteArray = throw IllegalStateException("Keystore transiently locked")
        }
        val lockedContainer = GildstepAppContainer(
            appContext = context,
            dbName = dbName,
            cacheDbName = "lab11_id_cache_$suffix.db",
            secretCipher = failingCipher,
        ).also { containers += it }

        // 1. Direct identity load MUST fail-closed and NEVER overwrite persisted wrapped identity
        val err = runCatching { lockedContainer.getOrCreateLocalDeviceIdentity() }.exceptionOrNull()
        assertNotNull("Persisted identity unwrap failure MUST throw fail-closed", err)
        assertEquals(originalWrapped, idPrefs.getString("identity_wrapped_b64", null))

        // 2. SyncViewModel loadState() MUST stay read-only and NEVER regenerate/overwrite identity
        val syncVm = SyncViewModel(lockedContainer)
        waitUntil { !syncVm.uiState.value.isLoading }
        assertEquals(originalWrapped, idPrefs.getString("identity_wrapped_b64", null))
        assertTrue(original.deviceId.isNotBlank())
    }

    @Test
    fun syncDestinationProgressTracksDirectDeliveryRevokedPeersAndPrivacyCanary(): Unit = runBlocking {
        val suffix = UUID.randomUUID().toString().take(8)
        val container = GildstepAppContainer(
            appContext = context,
            dbName = "lab11_sync_$suffix.db",
            cacheDbName = "lab11_sync_cache_$suffix.db",
            secretCipher = InMemorySecretCipher(),
        ).also { containers += it }
        container.ledgerDbHelper.writableDatabase
        val ledgerId = container.ledgerRepo.initializeFreshVaultIdentity()
        val localIdentity = container.getOrCreateLocalDeviceIdentity()
        val localDeviceId = localIdentity.deviceId

        // Persist local_actor_id in app_meta so readLocalDeviceIdReadOnly() resolves cleanly
        container.ledgerDbHelper.writableDatabase.execSQL(
            "INSERT OR REPLACE INTO app_meta(key, value_json, updated_at) VALUES (?, ?, ?)",
            arrayOf("local_actor_id", "\"$localDeviceId\"", "2026-12-20T01:00:00Z"),
        )

        val endpoint = "http://100.64.83.62:19455"
        val peerDevId = "desktop-peer-1"
        val revokedDevId = "desktop-revoked-2"
        container.syncStateRepo.upsertTrustedDevice(
            TrustedDeviceRecord(
                deviceId = peerDevId,
                ledgerId = ledgerId,
                displayName = "WorkPC-8362517",
                platform = "windows",
                ed25519PublicKeyB64 = "edpub1",
                x25519PublicKeyB64 = "xpub1",
                currentActorEpoch = 1,
                minKeyEpoch = 1,
                maxKeyEpoch = 1,
                status = "active",
                pairedAt = "2026-12-20T01:00:00Z",
            ),
        )
        container.syncStateRepo.upsertTrustedDevice(
            TrustedDeviceRecord(
                deviceId = revokedDevId,
                ledgerId = ledgerId,
                displayName = "OldLaptop-8362517",
                platform = "macos",
                ed25519PublicKeyB64 = "edpub2",
                x25519PublicKeyB64 = "xpub2",
                currentActorEpoch = 1,
                minKeyEpoch = 1,
                maxKeyEpoch = 1,
                status = "revoked",
                pairedAt = "2026-12-19T01:00:00Z",
            ),
        )
        // Active Tailscale config in "paired" state (never synced yet) with matching pinned key
        container.syncStateRepo.upsertTransportConfig(
            SyncTransportConfigRecord(
                transportId = "tailscale",
                enabled = true,
                configJson = """{"endpointUrl":"$endpoint","serverDeviceId":"$peerDevId","peerEd25519PubB64":"edpub1"}""",
                lastSyncAt = null,
                lastStatus = "paired",
                updatedAt = "2026-12-20T02:00:00Z",
            ),
        )
        // Revoked LAN peer config
        container.syncStateRepo.upsertTransportConfig(
            SyncTransportConfigRecord(
                transportId = "lan",
                enabled = true,
                configJson = """{"endpointUrl":"http://192.168.1.99:19455","serverDeviceId":"$revokedDevId","peerEd25519PubB64":"edpub2"}""",
                lastSyncAt = null,
                lastStatus = "paired",
                updatedAt = "2026-12-20T01:30:00Z",
            ),
        )

        // Create a real local account so production ledger_operations + sync_outbox rows are queued
        container.accountRepo.createAccount(
            name = "Main Broker",
            accountType = AccountType.BROKER,
            defaultCurrency = "USD",
        )
        val queuedOps = container.operationStore.listAllOperations()
        assertTrue("Expected at least one queued local operation", queuedOps.isNotEmpty())

        val syncVm = SyncViewModel(container)
        waitUntil { !syncVm.uiState.value.isLoading && syncVm.uiState.value.destinationProgress.size == 2 }

        val initialTs = syncVm.uiState.value.destinationProgress.first { it.transportId == "tailscale" }
        assertNull("Never-synced direct peer must report null/unknown pending count", initialTs.pendingUploadCount)
        assertNull("Pairing must NOT fabricate a lastSuccessAt timestamp", initialTs.lastSuccessAt)
        assertTrue(initialTs.canSync)

        val revokedLan = syncVm.uiState.value.destinationProgress.first { it.transportId == "lan" }
        assertEquals("revoked", revokedLan.status)
        assertFalse("Revoked peer must have retry/sync disabled", revokedLan.canSync)

        // Simulate confirmed direct sync recording delivery for this exact peer scope -> pending drops to 0!
        val directScope = DirectHttpTransport.directDeliveryScopeKey(ledgerId, "tailscale", endpoint, peerDevId)
        container.operationStore.recordDelivery(directScope, queuedOps)
        container.syncStateRepo.recordTransportStatus("tailscale", success = true, errorCode = null, timestampUtc = "2026-12-20T02:05:00Z")
        syncVm.refresh()
        waitUntil {
            syncVm.uiState.value.destinationProgress.firstOrNull { it.transportId == "tailscale" }?.pendingUploadCount == 0
        }
        val syncedTs = syncVm.uiState.value.destinationProgress.first { it.transportId == "tailscale" }
        assertEquals(0, syncedTs.pendingUploadCount)
        assertEquals("synced", syncedTs.status)
        assertEquals("2026-12-20T02:05:00Z", syncedTs.lastSuccessAt)

        // Privacy Canary 8362517 check on destination & trusted device display labels
        val maskedDestZh = formatSyncDestinationDisplayLabel(1, "WorkPC-8362517", "Tailscale", privacyMasked = true, isZh = true)
        val maskedDestEn = formatSyncDestinationDisplayLabel(1, "WorkPC-8362517", "Tailscale", privacyMasked = true, isZh = false)
        val maskedDevZh = formatTrustedDeviceDisplayLabel(1, "WorkPC-8362517", "Windows", privacyMasked = true, isZh = true)
        val maskedDevEn = formatTrustedDeviceDisplayLabel(1, "WorkPC-8362517", "Windows", privacyMasked = true, isZh = false)
        listOf(maskedDestZh, maskedDestEn, maskedDevZh, maskedDevEn).forEach { label ->
            assertFalse("Privacy canary 8362517 leaked in: $label", label.contains("8362517"))
            assertFalse("Device name leaked in: $label", label.contains("WorkPC"))
        }
    }

    @Test
    fun brokerOrderGuardPersistsMinimalMetadataAcrossRestartAndClearsOnAcknowledge(): Unit = runBlocking {
        val prefs = context.getSharedPreferences("lab11_guard_${UUID.randomUUID()}", Context.MODE_PRIVATE)
        val guard = BrokerOrderGuard(prefs)

        assertEquals("****5678", PendingBrokerOrderCheck.maskAccountSuffix("U12345678"))
        assertEquals("****99", PendingBrokerOrderCheck.maskAccountSuffix("99"))
        assertEquals("", PendingBrokerOrderCheck.maskAccountSuffix("   "))

        val meta = PendingBrokerOrderCheck(
            broker = "Schwab",
            maskedAccountSuffix = PendingBrokerOrderCheck.maskAccountSuffix("ACC-99887766"),
            timestampIso = "2026-12-20T18:30:00Z",
            side = "BUY",
            symbol = "NVDA",
            orderId = "ORD-42",
        )
        val result = runCatching {
            guard.dispatch<String>(
                confirmed = { false },
                meta = meta,
            ) {
                throw SocketTimeoutException("Simulated broker timeout")
            }
        }
        assertTrue(result.isFailure)
        assertTrue(guard.needsCheck.value)
        assertEquals(meta, guard.pendingCheck.value)

        // Simulate process restart with a fresh BrokerOrderGuard over the same SharedPreferences
        val restarted = BrokerOrderGuard(prefs)
        assertTrue(restarted.needsCheck.value)
        val restored = restarted.pendingCheck.value
        assertNotNull(restored)
        assertEquals("Schwab", restored?.broker)
        assertEquals("****7766", restored?.maskedAccountSuffix)
        assertEquals("BUY", restored?.side)
        assertEquals("NVDA", restored?.symbol)
        assertEquals("ORD-42", restored?.orderId)
        assertEquals("2026-12-20T18:30:00Z", restored?.timestampIso)

        // Timezone conversion check: UTC 18:30 -> Asia/Shanghai (UTC+8) crosses into next day 02:30
        assertEquals("2026-12-21 02:30", formatLocalTimestamp(restored?.timestampIso, ZoneId.of("Asia/Shanghai")))

        // Acknowledge clears both boolean lock and ALL persisted metadata keys cleanly
        restarted.acknowledge()
        assertFalse(restarted.needsCheck.value)
        assertNull(restarted.pendingCheck.value)
        assertTrue("All persisted metadata keys must be cleared on acknowledge", prefs.all.isEmpty())
    }

    @Test
    fun quoteFreshnessFormatterUsesObservedAtHandlesWeekendCachedStaleAndExplicitClose(): Unit {
        // Sunday noon UTC
        val sundayNow = Instant.parse("2026-12-20T12:00:00Z")

        // Recent valid observedAt
        assertEquals(
            "Yahoo · 3m ago",
            QuoteFreshnessFormatter.formatQuoteBadge("yahoo_finance", "spot", "2026-12-20T11:57:00Z", "live", isZh = false, now = sundayNow),
        )
        assertEquals(
            "Yahoo · 3 分钟前",
            QuoteFreshnessFormatter.formatQuoteBadge("yahoo_finance", "spot", "2026-12-20T11:57:00Z", "live", isZh = true, now = sundayNow),
        )

        // Weekend Yahoo refresh: observedAt is Friday close (>24h ago) -> Last available, NEVER "Just now"!
        assertEquals(
            "Yahoo · Last available",
            QuoteFreshnessFormatter.formatQuoteBadge("yahoo_finance", "spot", "2026-12-18T21:00:00Z", "live", isZh = false, now = sundayNow),
        )
        assertEquals(
            "Yahoo · 上次可用",
            QuoteFreshnessFormatter.formatQuoteBadge("yahoo_finance", "spot", "2026-12-18T21:00:00Z", "live", isZh = true, now = sundayNow),
        )

        // Missing or "unknown" observedAt -> Last available, NEVER "Just now"!
        assertEquals(
            "Yahoo · Last available",
            QuoteFreshnessFormatter.formatQuoteBadge("yahoo_finance", "spot", "unknown", "live", isZh = false, now = sundayNow),
        )
        assertEquals(
            "Yahoo · 上次可用",
            QuoteFreshnessFormatter.formatQuoteBadge("yahoo_finance", "spot", null, "live", isZh = true, now = sundayNow),
        )

        // Explicit cached_stale quality -> Last available
        assertEquals(
            "东方财富 · 上次可用",
            QuoteFreshnessFormatter.formatQuoteBadge("eastmoney", "spot", "2026-12-20T11:59:00Z", "cached_stale", isZh = true, now = sundayNow),
        )
        assertEquals(
            "EastMoney · Last available",
            QuoteFreshnessFormatter.formatQuoteBadge("eastmoney", "spot", "2026-12-20T11:59:00Z", "cached_stale", isZh = false, now = sundayNow),
        )

        // Explicit close kinds ONLY -> Prev close
        assertEquals(
            "Tencent · Prev close",
            QuoteFreshnessFormatter.formatQuoteBadge("tencent", "prev_close", "2026-12-18T08:00:00Z", "live", isZh = false, now = sundayNow),
        )
        assertEquals(
            "腾讯 · 上次收盘",
            QuoteFreshnessFormatter.formatQuoteBadge("tencent", "eod", "2026-12-18T08:00:00Z", "live", isZh = true, now = sundayNow),
        )

        // Manual
        assertEquals("手动", QuoteFreshnessFormatter.formatQuoteBadge("manual", "manual", null, "manual", isZh = true, now = sundayNow))
        assertEquals("Manual", QuoteFreshnessFormatter.formatQuoteBadge("manual", "manual", null, "manual", isZh = false, now = sundayNow))
    }

    @Test
    fun softwareUpdateLastCheckTimestampPersistsInPreferences(): Unit = runBlocking {
        val suffix = UUID.randomUUID().toString().take(8)
        val container = GildstepAppContainer(
            appContext = context,
            dbName = "lab11_upd_$suffix.db",
            cacheDbName = "lab11_upd_cache_$suffix.db",
            secretCipher = InMemorySecretCipher(),
        ).also { containers += it }
        container.ledgerDbHelper.writableDatabase
        container.preferencesRepo.load()

        val settingsVm = SettingsViewModel(container)
        val ts = "2026-12-20T10:30:00Z"
        settingsVm.recordSoftwareUpdateChecked(ts)
        waitUntil { settingsVm.uiState.value.preferences.lastUpdateCheckAt == ts }

        val reloaded = container.preferencesRepo.load()
        assertEquals(ts, reloaded.lastUpdateCheckAt)
    }

    @Test
    fun directPeerTargetValidatorBlocksDisabledRevokedMissingIdAndKeyMismatch(): Unit = runBlocking {
        val activePeer = TrustedDeviceRecord(
            deviceId = "dev-active",
            ledgerId = "ledger-1",
            displayName = "Desktop",
            platform = "windows",
            ed25519PublicKeyB64 = "valid-pub-1",
            x25519PublicKeyB64 = "x-1",
            currentActorEpoch = 1,
            minKeyEpoch = 1,
            maxKeyEpoch = 1,
            status = "active",
            pairedAt = "2026-12-20T00:00:00Z",
        )
        val revokedPeer = activePeer.copy(deviceId = "dev-revoked", status = "revoked", ed25519PublicKeyB64 = "revoked-pub")
        val devices = listOf(activePeer, revokedPeer)

        val validCfg = SyncTransportConfigRecord(
            transportId = "tailscale",
            enabled = true,
            configJson = """{"endpointUrl":"http://100.64.1.2:19455/","serverDeviceId":"dev-active","peerEd25519PubB64":"valid-pub-1"}""",
            updatedAt = "2026-12-20T01:00:00Z",
        )
        assertTrue(DirectPeerTargetValidator.evaluate(validCfg, devices) is DirectPeerEligibility.Eligible)
        assertNotNull(DirectPeerTargetValidator.resolveEligibleForEndpoint("tailscale", "http://100.64.1.2:19455", listOf(validCfg), devices))

        // Disabled config -> Ineligible
        val disabledCfg = validCfg.copy(enabled = false)
        assertTrue(DirectPeerTargetValidator.evaluate(disabledCfg, devices) is DirectPeerEligibility.Ineligible)
        assertNull(DirectPeerTargetValidator.resolveEligibleForEndpoint("tailscale", "http://100.64.1.2:19455", listOf(disabledCfg), devices))

        // Missing serverDeviceId -> MUST NOT fall back to unrelated activePeer!
        val missingIdCfg = validCfg.copy(configJson = """{"endpointUrl":"http://100.64.1.2:19455","peerEd25519PubB64":"valid-pub-1"}""")
        assertTrue(DirectPeerTargetValidator.evaluate(missingIdCfg, devices) is DirectPeerEligibility.Ineligible)
        assertNull(DirectPeerTargetValidator.resolveEligibleForEndpoint("tailscale", "http://100.64.1.2:19455", listOf(missingIdCfg), devices))

        // Revoked peer -> Ineligible
        val revokedCfg = validCfg.copy(configJson = """{"endpointUrl":"http://100.64.1.2:19455","serverDeviceId":"dev-revoked","peerEd25519PubB64":"revoked-pub"}""")
        assertTrue(DirectPeerTargetValidator.evaluate(revokedCfg, devices) is DirectPeerEligibility.Ineligible)

        // Key mismatch -> Ineligible
        val mismatchCfg = validCfg.copy(configJson = """{"endpointUrl":"http://100.64.1.2:19455","serverDeviceId":"dev-active","peerEd25519PubB64":"wrong-pub"}""")
        assertTrue(DirectPeerTargetValidator.evaluate(mismatchCfg, devices) is DirectPeerEligibility.Ineligible)

        // Manual syncDirectPeerNow on revoked/ineligible peer refuses with AUTH_REVOKED
        val suffix = UUID.randomUUID().toString().take(8)
        val container = GildstepAppContainer(
            appContext = context,
            dbName = "lab11_val_$suffix.db",
            cacheDbName = "lab11_val_cache_$suffix.db",
            secretCipher = InMemorySecretCipher(),
        ).also { containers += it }
        container.ledgerDbHelper.writableDatabase
        container.ledgerRepo.initializeFreshVaultIdentity()
        container.syncStateRepo.upsertTrustedDevice(revokedPeer)
        container.syncStateRepo.upsertTransportConfig(revokedCfg)
        val syncVm = SyncViewModel(container)
        waitUntil { !syncVm.uiState.value.isLoading }
        syncVm.syncDirectPeerNow("http://100.64.1.2:19455", isTailscale = true)
        waitUntil { !syncVm.uiState.value.isSyncing && syncVm.uiState.value.statusNotice == "AUTH_REVOKED" }
        assertEquals("AUTH_REVOKED", syncVm.uiState.value.statusNotice)
    }

    @Test
    fun legacyBlankBrokerCheckDoesNotDefaultToSchwabAndPrivacyProtectsBrokerDraftAndPositions(): Unit = runBlocking {
        val suffix = UUID.randomUUID().toString().take(8)
        val container = GildstepAppContainer(
            appContext = context,
            dbName = "lab11_br2_$suffix.db",
            cacheDbName = "lab11_br2_cache_$suffix.db",
            secretCipher = InMemorySecretCipher(),
        ).also { containers += it }
        container.ledgerDbHelper.writableDatabase
        container.preferencesRepo.load()

        // Simulate legacy boolean-only awaiting_broker_check=true (blank broker metadata)
        val prefs = context.getSharedPreferences("lab11_legacy_guard_$suffix", Context.MODE_PRIVATE)
        prefs.edit(commit = true) { putBoolean("awaiting_broker_check", true) }
        val legacyGuard = BrokerOrderGuard(prefs)
        assertTrue(legacyGuard.needsCheck.value)
        assertEquals("", legacyGuard.pendingCheck.value?.broker)

        val vm = BrokerConnectViewModel(container)
        // Start on IBKR tab, then call focusBrokerOrders("") — MUST NOT blindly switch to Schwab!
        vm.selectTab(BrokerConnectTab.IBKR_FLEX)
        vm.focusBrokerOrders("")
        assertEquals(BrokerConnectTab.IBKR_FLEX, vm.uiState.value.activeTab)
        assertTrue("Blank legacy broker must prompt explicit broker choice", vm.uiState.value.legacyPendingBrokerChoiceRequired)

        // Prefill draft symbol MUST NOT overwrite quoteQuerySymbol, and privacyMasked draft lookup is blocked
        val initialQuery = vm.uiState.value.quoteQuerySymbol
        vm.prefillOrderDraft(symbol = "CANARY8362517", side = BrokerOrderSide.BUY)
        assertEquals(initialQuery, vm.uiState.value.quoteQuerySymbol)
        vm.loadSchwabMarketData(symbol = "CANARY8362517", fromDraft = true, privacyMasked = true)
        assertEquals(initialQuery, vm.uiState.value.quoteQuerySymbol)
        assertFalse(vm.uiState.value.isMarketDataBusy)

        // clearSensitiveTransientState clears BOTH draft symbol and quoteQuerySymbol across sessions
        vm.clearSensitiveTransientState()
        assertEquals("", vm.uiState.value.orderDraft.symbol)
        assertEquals("", vm.uiState.value.quoteQuerySymbol)
        assertNull(vm.uiState.value.extendedQuote)

        // BrokerAccountSummaryCard position privacy mask never leaks canary 8362517
        val (maskedNameZh, maskedSymZh) = formatBrokerPositionDisplay(1, "Canary Corp 8362517", "C8362517", privacyMasked = true, isZh = true)
        val (maskedNameEn, maskedSymEn) = formatBrokerPositionDisplay(1, "Canary Corp 8362517", "C8362517", privacyMasked = true, isZh = false)
        listOf(maskedNameZh, maskedSymZh, maskedNameEn, maskedSymEn).forEach { s ->
            assertFalse("Privacy canary 8362517 leaked in broker position label: $s", s.contains("8362517"))
            assertFalse("Asset name leaked in broker position label: $s", s.contains("Canary"))
        }
    }

    @Test
    fun brokerOrderGuardClearsOnLocalReadOnlyRejectionAndAtomicDirectAckSyncsOutbox(): Unit = runBlocking {
        val prefs = context.getSharedPreferences("lab11_preflight_${UUID.randomUUID()}", Context.MODE_PRIVATE)
        val guard = BrokerOrderGuard(prefs)

        // Zero-HTTP-write READ_ONLY_LOCKED local pre-flight rejection MUST clear the guard
        val roErr = runCatching {
            guard.dispatch<String>(confirmed = { true }) {
                throw BrokerApiException("READ_ONLY_LOCKED", "Read-only lock active")
            }
        }.exceptionOrNull()
        assertTrue(roErr is BrokerApiException)
        assertFalse("READ_ONLY_LOCKED must NOT leave guard stuck in needsCheck", guard.needsCheck.value)
        assertTrue(prefs.all.isEmpty())

        // True network timeout MUST preserve needsCheck = true
        runCatching {
            guard.dispatch<String>(confirmed = { true }) { throw SocketTimeoutException("timeout") }
        }
        assertTrue(guard.needsCheck.value)
        guard.acknowledge()

        // Atomic recordDirectVectorAndAckOutbox marks BOTH delivery vector and covered sync_outbox rows
        val suffix = UUID.randomUUID().toString().take(8)
        val container = GildstepAppContainer(
            appContext = context,
            dbName = "lab11_ack_$suffix.db",
            cacheDbName = "lab11_ack_cache_$suffix.db",
            secretCipher = InMemorySecretCipher(),
        ).also { containers += it }
        container.ledgerDbHelper.writableDatabase
        val ledgerId = container.ledgerRepo.initializeFreshVaultIdentity()
        val devId = container.getOrCreateLocalDeviceIdentity().deviceId
        container.accountRepo.createAccount(name = "Ack Test", accountType = AccountType.BROKER, defaultCurrency = "USD")
        assertTrue(container.syncStateRepo.countPendingOutbox() > 0)

        val scope = DirectHttpTransport.directDeliveryScopeKey(ledgerId, "lan", "http://192.168.1.50:19455")
        val vec = container.operationStore.computeContiguousVersionVector(onlyApplied = true)
        container.operationStore.recordDirectVectorAndAckOutbox(scope, ledgerId, vec)
        assertEquals(0, container.syncStateRepo.countPendingOutbox())
        assertEquals(0, container.operationStore.listUndelivered(scope, ledgerId, devId).size)

        // Legacy pairing lastSyncAt cleared when paired -> error, while ok -> error preserves genuine lastSyncAt
        container.syncStateRepo.upsertTransportConfig(
            SyncTransportConfigRecord(
                transportId = "lan",
                enabled = true,
                configJson = """{"endpointUrl":"http://192.168.1.50:19455"}""",
                lastSyncAt = "2026-12-20T01:00:00Z",
                lastStatus = "paired",
                updatedAt = "2026-12-20T01:00:00Z",
            ),
        )
        container.syncStateRepo.recordTransportStatus("lan", success = false, errorCode = "NETWORK_ERROR", timestampUtc = "2026-12-20T01:05:00Z")
        val afterFirstFail = container.syncStateRepo.listTransportConfigs().first { it.transportId == "lan" }
        assertNull("Legacy pairing timestamp MUST be cleared when first sync fails", afterFirstFail.lastSyncAt)

        container.syncStateRepo.recordTransportStatus("lan", success = true, errorCode = null, timestampUtc = "2026-12-20T01:10:00Z")
        container.syncStateRepo.recordTransportStatus("lan", success = false, errorCode = "NETWORK_ERROR", timestampUtc = "2026-12-20T01:15:00Z")
        val afterSecondFail = container.syncStateRepo.listTransportConfigs().first { it.transportId == "lan" }
        assertEquals("Genuine prior sync timestamp MUST be preserved on subsequent error", "2026-12-20T01:10:00Z", afterSecondFail.lastSyncAt)
    }

    @Test
    fun coldStartFocusBrokerOrdersQueuesRefreshUntilInitCompletesEvenWithBetaOff(): Unit = runBlocking {
        val suffix = UUID.randomUUID().toString().take(8)
        val container = GildstepAppContainer(
            appContext = context,
            dbName = "lab11_cold_$suffix.db",
            cacheDbName = "lab11_cold_cache_$suffix.db",
            secretCipher = InMemorySecretCipher(),
        ).also { containers += it }
        container.ledgerDbHelper.writableDatabase
        container.preferencesRepo.load()
        // Live Trading Beta is OFF by default.
        assertFalse(container.preferencesRepo.preferences.value.brokerLiveTradingBetaEnabled)

        // Immediately invoke focusBrokerOrders("IBKR") on a brand-new ViewModel (before async init finishes).
        val vm = BrokerConnectViewModel(container)
        vm.focusBrokerOrders("IBKR")
        assertEquals(BrokerConnectTab.IBKR_FLEX, vm.uiState.value.activeTab)
        assertFalse(vm.uiState.value.legacyPendingBrokerChoiceRequired)

        // Pump main looper so both refreshConnectionStatuses() and loadBrokerReadableScopes() complete.
        waitUntil { vm.uiState.value.ibkrLiveConfigLoaded }
        assertEquals(BrokerConnectTab.IBKR_FLEX, vm.uiState.value.activeTab)

        // Switching focus to Schwab also works cleanly with Beta OFF.
        vm.focusBrokerOrders("Schwab")
        assertEquals(BrokerConnectTab.SCHWAB, vm.uiState.value.activeTab)
        assertFalse(vm.uiState.value.legacyPendingBrokerChoiceRequired)

        // Prefill + transient state are cleared cleanly on clearSensitiveTransientState (no cross-session bleed).
        vm.prefillOrderDraft(symbol = "NVDA", side = BrokerOrderSide.BUY)
        assertEquals("NVDA", vm.uiState.value.orderDraft.symbol)
        vm.clearSensitiveTransientState()
        assertEquals("", vm.uiState.value.orderDraft.symbol)
        assertEquals("", vm.uiState.value.quoteQuerySymbol)
        assertFalse(vm.uiState.value.legacyPendingBrokerChoiceRequired)
    }

    @Test
    fun ledgerEngineHistoricalLookbackDistinguishesSpotFromEodQuality(): Unit {
        val now = "2026-12-20T00:00:00Z"
        val account = AccountRecord(
            id = "acc-1",
            name = "Broker",
            accountType = AccountType.BROKER,
            defaultCurrency = "USD",
            groupId = "grp-default",
            createdAt = now,
            updatedAt = now,
        )
        val asset = AssetRecord(
            id = "asset-1",
            instrumentId = "inst-aapl",
            accountId = "acc-1",
            groupId = "grp-default",
            symbol = "AAPL",
            market = "US",
            assetClass = "equity_us",
            name = "Apple",
            currency = "USD",
            quoteUnit = "share",
            createdAt = now,
            updatedAt = now,
        )
        val evt = LedgerEventRecord(
            id = "evt-1",
            eventType = "BUY",
            businessDate = "2026-12-10",
            operationHash = "hash-evt-1",
            recordedAtUtc = now,
            contentFingerprint = "fp-evt-1",
        )
        val pos = PositionEntryRecord(
            id = "pos-1",
            eventId = "evt-1",
            accountId = "acc-1",
            assetId = "asset-1",
            instrumentId = "inst-aapl",
            groupIdSnapshot = "grp-default",
            includeInInvestmentSnapshot = true,
            quantityDeltaScaled = 100_000_000L, // 1 share
            unitPriceScaled = 200_000_000L,
            grossAmountMinor = 20_000L,
            currency = "USD",
            baseAmountMinor = 20_000L,
        )

        val spotHist = QuoteHistoryRecord(
            id = "qh-spot",
            instrumentId = "inst-aapl",
            source = "yahoo",
            marketTradeDate = "2026-12-15",
            priceType = "spot",
            priceScaled = 210_000_000L,
            currency = "USD",
            priceUnit = "share",
            observedAt = "2026-12-15T16:00:00Z",
            firstAvailableAt = "2026-12-15T16:00:00Z",
        )
        val eodHist = spotHist.copy(id = "qh-eod", priceType = "eod")

        val spotSummary = LedgerEngine.computePortfolioSummary(
            scope = PortfolioScope.INVESTMENT,
            asOfDate = "2026-12-15",
            baseCurrency = "USD",
            accounts = listOf(account),
            assets = listOf(asset),
            events = listOf(evt),
            positionEntries = listOf(pos),
            cashEntries = emptyList(),
            quoteSnapshots = emptyMap(),
            fxSnapshots = emptyMap(),
            historicalQuotesByInstrument = mapOf("inst-aapl" to listOf(spotHist)),
            asOfTimestampUtc = "2026-12-15T23:59:59Z",
        )
        val eodSummary = LedgerEngine.computePortfolioSummary(
            scope = PortfolioScope.INVESTMENT,
            asOfDate = "2026-12-15",
            baseCurrency = "USD",
            accounts = listOf(account),
            assets = listOf(asset),
            events = listOf(evt),
            positionEntries = listOf(pos),
            cashEntries = emptyList(),
            quoteSnapshots = emptyMap(),
            fxSnapshots = emptyMap(),
            historicalQuotesByInstrument = mapOf("inst-aapl" to listOf(eodHist)),
            asOfTimestampUtc = "2026-12-15T23:59:59Z",
        )

        val spotHolding = spotSummary.holdings.single()
        val eodHolding = eodSummary.holdings.single()
        assertEquals("cached_stale", spotHolding.quoteQuality)
        assertEquals("prev_close", eodHolding.quoteQuality)
        assertEquals(
            "Yahoo · Last available",
            QuoteFreshnessFormatter.formatQuoteBadge(
                spotHolding.quoteSource, spotHolding.quotePriceType, spotHolding.quoteObservedAtUtc, spotHolding.quoteQuality,
                isZh = false, now = Instant.parse("2026-12-15T17:00:00Z"),
            ),
        )
        assertEquals(
            "Yahoo · Prev close",
            QuoteFreshnessFormatter.formatQuoteBadge(
                eodHolding.quoteSource, eodHolding.quotePriceType, eodHolding.quoteObservedAtUtc, eodHolding.quoteQuality,
                isZh = false, now = Instant.parse("2026-12-15T17:00:00Z"),
            ),
        )
    }

    @Test
    fun queuedDirectPeerSyncAbortsInsideMutexWithZeroHttpWhenPeerRevokedOrDisabled(): Unit = runBlocking {
        val server = MockWebServer()
        server.start()
        try {
            val baseUrl = server.url("/").toString().trimEnd('/')
            val suffix = UUID.randomUUID().toString().take(8)
            val container = GildstepAppContainer(
                appContext = context,
                dbName = "lab11_qrev_$suffix.db",
                cacheDbName = "lab11_qrev_cache_$suffix.db",
                secretCipher = InMemorySecretCipher(),
            ).also { containers += it }
            container.ledgerDbHelper.writableDatabase
            val ledgerId = container.ledgerRepo.initializeFreshVaultIdentity()
            val localIdentity = container.getOrCreateLocalDeviceIdentity()
            val keyManager = container.getOrInitializeVaultKeyManager(ledgerId)
            val serverKeys = SyncCrypto.generateDeviceIdentityKeys()
            val peerPubB64 = SyncCrypto.b64Encode(serverKeys.ed25519PublicKeyRaw)
            val peerX25519B64 = SyncCrypto.b64Encode(serverKeys.x25519PublicKeyRaw)
            val now = "2026-12-20T02:00:00Z"

            val activePeer = TrustedDeviceRecord(
                deviceId = serverKeys.deviceId,
                ledgerId = ledgerId,
                displayName = "Desktop Host",
                platform = "windows",
                ed25519PublicKeyB64 = peerPubB64,
                x25519PublicKeyB64 = peerX25519B64,
                status = "active",
                pairedAt = now,
            )
            val enabledCfg = SyncTransportConfigRecord(
                transportId = "lan",
                enabled = true,
                configJson = """{"endpointUrl":"$baseUrl","serverDeviceId":"${serverKeys.deviceId}","peerEd25519PubB64":"$peerPubB64"}""",
                lastStatus = "paired",
                updatedAt = now,
            )
            container.syncStateRepo.upsertTrustedDevice(activePeer)
            container.syncStateRepo.upsertTransportConfig(enabledCfg)

            val coordinator = container.createSyncCoordinator(ledgerId)
            val transport = DirectHttpTransport(
                id = "lan",
                policy = NetworkPolicyId.LOCAL_LAN_POLICY,
                rawBaseUrl = baseUrl,
                peerServerEd25519PublicKeyB64 = peerPubB64,
                expectedServerDeviceId = serverKeys.deviceId,
                validationOptions = PolicyValidationOptions(allowLoopbackForTest = true),
            )

            // Hold executionMutex before queuing sync, then revoke peer while sync is queued!
            coordinator.executionMutex.lock()
            val queuedRevoked = async(Dispatchers.IO) {
                coordinator.syncWithTransport(transport, localIdentity, keyManager)
            }
            withContext(Dispatchers.IO) { delay(50) }
            container.syncStateRepo.upsertTrustedDevice(activePeer.copy(status = "revoked", revokedAt = now))
            coordinator.executionMutex.unlock()

            val revokedSummary = queuedRevoked.await()
            assertFalse("Revoked peer must fail closed inside mutex", revokedSummary.succeeded)
            assertEquals("AUTH_REVOKED", revokedSummary.errorCode)
            assertEquals("Zero HTTP requests allowed after queued peer revocation", 0, server.requestCount)

            // Restore active peer, then disable transport config while queued!
            container.syncStateRepo.upsertTrustedDevice(activePeer)
            coordinator.executionMutex.lock()
            val queuedDisabled = async(Dispatchers.IO) {
                coordinator.syncWithTransport(transport, localIdentity, keyManager)
            }
            withContext(Dispatchers.IO) { delay(50) }
            container.syncStateRepo.upsertTransportConfig(enabledCfg.copy(enabled = false))
            coordinator.executionMutex.unlock()

            val disabledSummary = queuedDisabled.await()
            assertFalse("Disabled config must fail closed inside mutex", disabledSummary.succeeded)
            assertEquals("AUTH_REVOKED", disabledSummary.errorCode)
            assertEquals("Zero HTTP requests allowed after queued config disable", 0, server.requestCount)
        } finally {
            runCatching { server.shutdown() }
        }
    }

    @Test
    fun privacyModeBlocksSchwabAndIbkrOrderPreviewWithZeroHttpAndCancelsInFlight(): Unit = runBlocking {
        val server = MockWebServer()
        server.start()
        try {
            val baseRoot = server.url("").toString().trimEnd('/')
            val suffix = UUID.randomUUID().toString().take(8)
            val cipher = InMemorySecretCipher()
            context.getSharedPreferences(AndroidSchwabClient.PREFS_NAME, Context.MODE_PRIVATE).edit(commit = true) { clear() }
            context.getSharedPreferences("gildstep_ibkr_live_secrets", Context.MODE_PRIVATE).edit(commit = true) { clear() }

            val schwab = AndroidSchwabClient(
                context = context,
                secretCipher = cipher,
                baseUrl = baseRoot,
                policyOptions = PolicyValidationOptions(allowLoopbackForTest = true),
            )
            val ibkr = AndroidIbkrLiveClient(
                context = context,
                secretCipher = cipher,
                oauthBaseUrl = "$baseRoot/v1/api",
                oauthTokenUrl = "$baseRoot/oauth2/api/v1/token",
                policyOptions = PolicyValidationOptions(allowLoopbackForTest = true),
                allowUnverifiedOAuth2ForTest = true,
            )
            ibkr.saveConfig(
                config = IbkrLiveConfig(
                    mode = IbkrLiveConnectionMode.CLIENT_PORTAL_GATEWAY,
                    gatewayBaseUrl = baseRoot,
                    accountId = "U1234567",
                ),
            )

            val container = GildstepAppContainer(
                appContext = context,
                dbName = "lab11_privprev_$suffix.db",
                cacheDbName = "lab11_privprev_cache_$suffix.db",
                secretCipher = cipher,
                schwabClientOverride = schwab,
                androidIbkrLiveClientOverride = ibkr,
            ).also { containers += it }
            container.ledgerDbHelper.writableDatabase
            container.preferencesRepo.load()
            container.preferencesRepo.update { it.copy(brokerLiveTradingBetaEnabled = true) }

            val vm = BrokerConnectViewModel(container)
            waitUntil { vm.uiState.value.brokerLiveTradingBetaEnabled && vm.uiState.value.ibkrLiveConfigLoaded }

            // 1. Schwab preview blocked under Privacy Mode with ZERO HTTP calls
            vm.updateOrderDraft {
                BrokerOrderDraft(
                    provider = BrokerProviderId.SCHWAB,
                    accountId = "HASH-1",
                    symbol = "CANARY8362517",
                    side = BrokerOrderSide.BUY,
                    orderType = BrokerOrderType.MARKET,
                    quantityDecimal = "1",
                )
            }
            vm.previewLiveOrder(privacyMasked = true)
            assertEquals("PRIVACY_MASK_BLOCKS_PREVIEW", vm.uiState.value.statusCode)
            assertNull(vm.uiState.value.orderPreview)
            assertFalse(vm.uiState.value.isPreviewBusy)
            assertEquals("Schwab preview in privacy mode MUST make 0 HTTP calls", 0, server.requestCount)

            // 2. IBKR preview blocked under Privacy Mode with ZERO HTTP calls
            vm.updateOrderDraft {
                BrokerOrderDraft(
                    provider = BrokerProviderId.IBKR_LIVE,
                    accountId = "U1234567",
                    symbol = "CANARY8362517",
                    side = BrokerOrderSide.BUY,
                    orderType = BrokerOrderType.MARKET,
                    quantityDecimal = "1",
                )
            }
            vm.previewLiveOrder(privacyMasked = true)
            assertEquals("PRIVACY_MASK_BLOCKS_PREVIEW", vm.uiState.value.statusCode)
            assertNull(vm.uiState.value.orderPreview)
            assertFalse(vm.uiState.value.isPreviewBusy)
            assertEquals("IBKR preview in privacy mode MUST make 0 HTTP calls", 0, server.requestCount)

            // 3. ViewModel-tracked onPrivacyMaskChanged(true) also blocks default-arg previewLiveOrder()
            vm.onPrivacyMaskChanged(true)
            vm.previewLiveOrder()
            assertEquals("PRIVACY_MASK_BLOCKS_PREVIEW", vm.uiState.value.statusCode)
            assertEquals(0, server.requestCount)
        } finally {
            runCatching { server.shutdown() }
        }
    }

    @Test
    fun draftLinkedMarketDataPrivacyMaskHidesChartAndOptionChainEvenWhenQuoteFails(): Unit = runBlocking {
        // Pure guard coverage: chart & option chain stay masked even when extendedQuote == null or draft cleared!
        assertTrue(
            "Draft-originated chart must stay masked under privacy even when orderDraft was later cleared",
            isSensitiveDraftMarketData(
                privacyMasked = true,
                artifactFromDraft = true,
                artifactSymbol = "CANARY8362517",
                marketDataRequestedSymbol = "CANARY8362517",
                orderDraftSymbol = "",
            ),
        )
        assertTrue(
            "Option chain whose underlyingSymbol matches orderDraft must be masked under privacy even if quote failed",
            isSensitiveDraftMarketData(
                privacyMasked = true,
                artifactFromDraft = false,
                artifactSymbol = "CANARY8362517",
                marketDataRequestedSymbol = "CANARY8362517",
                orderDraftSymbol = "CANARY8362517",
            ),
        )
        assertFalse(
            "Unrelated non-draft market data remains visible under privacy",
            isSensitiveDraftMarketData(
                privacyMasked = true,
                artifactFromDraft = false,
                artifactSymbol = "AAPL",
                marketDataRequestedSymbol = "AAPL",
                orderDraftSymbol = "CANARY8362517",
            ),
        )

        // End-to-end ViewModel test: /quotes fails (500 -> extendedQuote == null), while /pricehistory & /chains succeed!
        val server = MockWebServer()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val p = request.path.orEmpty()
                return when {
                    p.startsWith("/v1/oauth/token") -> MockResponse().setBody(
                        """{"access_token":"tok-1","refresh_token":"ref-1","expires_in":1800,"token_type":"Bearer"}""",
                    )
                    p.startsWith("/marketdata/v1/quotes") -> MockResponse().setResponseCode(500)
                    p.startsWith("/marketdata/v1/pricehistory") -> MockResponse().setBody(
                        """{"symbol":"CANARY8362517","candles":[{"datetime":1734220800000,"open":100.0,"high":105.0,"low":99.0,"close":104.0,"volume":1200}]}""",
                    )
                    p.startsWith("/marketdata/v1/chains") -> MockResponse().setBody(
                        """{"symbol":"CANARY8362517","underlyingPrice":104.0,"callExpDateMap":{"2026-12-31:11":{"105.0":[{"putCall":"CALL","strikePrice":105.0,"expirationDate":"2026-12-31T21:00:00.000+00:00","volatility":25.0,"delta":0.5,"gamma":0.02,"theta":-0.05,"vega":0.1,"openInterest":42}]}},"putExpDateMap":{}}""",
                    )
                    else -> MockResponse().setResponseCode(404)
                }
            }
        }
        server.start()
        try {
            val baseRoot = server.url("").toString().trimEnd('/')
            val suffix = UUID.randomUUID().toString().take(8)
            val cipher = InMemorySecretCipher()
            context.getSharedPreferences(AndroidSchwabClient.PREFS_NAME, Context.MODE_PRIVATE).edit(commit = true) { clear() }

            val schwab = AndroidSchwabClient(
                context = context,
                secretCipher = cipher,
                baseUrl = baseRoot,
                policyOptions = PolicyValidationOptions(allowLoopbackForTest = true),
            )
            schwab.saveClientCredentials("cid-1", "csec-1")
            schwab.exchangeAuthorizationCode("auth-code-123", AndroidSchwabClient.DEFAULT_REDIRECT_URI)

            val container = GildstepAppContainer(
                appContext = context,
                dbName = "lab11_mdpriv_$suffix.db",
                cacheDbName = "lab11_mdpriv_cache_$suffix.db",
                secretCipher = cipher,
                schwabClientOverride = schwab,
            ).also { containers += it }
            container.ledgerDbHelper.writableDatabase
            container.preferencesRepo.load()
            container.preferencesRepo.saveBrokerReadableScopes(BrokerReadableScopesConfig.allReadable())

            val vm = BrokerConnectViewModel(container)
            waitUntil { vm.uiState.value.ibkrLiveConfigLoaded && vm.uiState.value.readableScopes.schwab.priceHistory }
            vm.prefillOrderDraft(symbol = "CANARY8362517", side = BrokerOrderSide.BUY)
            vm.loadSchwabMarketData(symbol = "CANARY8362517", fromDraft = true, privacyMasked = false)
            waitUntil { !vm.uiState.value.isMarketDataBusy && vm.uiState.value.priceHistory != null }

            val st = vm.uiState.value
            assertNull("Quote endpoint failed -> extendedQuote must be null", st.extendedQuote)
            assertNotNull("Price history succeeded", st.priceHistory)
            assertNotNull("Option chain succeeded", st.optionChain)
            assertTrue("priceHistoryFromDraft must be tracked independently of extendedQuote", st.priceHistoryFromDraft)
            assertTrue("optionChainFromDraft must be tracked independently of extendedQuote", st.optionChainFromDraft)
            assertEquals("CANARY8362517", st.marketDataRequestedSymbol)
            assertTrue(
                "Chart MUST be hidden in Privacy Mode even when extendedQuote is null",
                isSensitiveDraftMarketData(true, st.priceHistoryFromDraft, st.priceHistory?.symbol, st.marketDataRequestedSymbol, st.orderDraft.symbol),
            )
            assertTrue(
                "Option chain MUST be hidden in Privacy Mode even when extendedQuote is null",
                isSensitiveDraftMarketData(true, st.optionChainFromDraft, st.optionChain?.underlyingSymbol, st.marketDataRequestedSymbol, st.orderDraft.symbol),
            )
        } finally {
            runCatching { server.shutdown() }
        }
    }

    @Test
    fun pendingOrdersFocusWithDisabledOrdersScopePromptsUserAndNeverReportsOrdersRefreshed(): Unit = runBlocking {
        val server = MockWebServer()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val p = request.path.orEmpty()
                return when {
                    p.startsWith("/v1/oauth/token") -> MockResponse().setBody(
                        """{"access_token":"tok-1","refresh_token":"ref-1","expires_in":1800,"token_type":"Bearer"}""",
                    )
                    p.startsWith("/trader/v1/accounts/accountNumbers") -> MockResponse().setBody(
                        """[{"accountNumber":"12345678","hashValue":"HASH-1"}]""",
                    )
                    p.startsWith("/trader/v1/accounts") -> MockResponse().setBody(
                        """[{"securitiesAccount":{"accountNumber":"12345678","type":"CASH","currentBalances":{"liquidationValue":10000.0,"cashBalance":10000.0,"buyingPower":10000.0},"positions":[]}}]""",
                    )
                    else -> MockResponse().setResponseCode(404)
                }
            }
        }
        server.start()
        try {
            val baseRoot = server.url("").toString().trimEnd('/')
            val suffix = UUID.randomUUID().toString().take(8)
            val cipher = InMemorySecretCipher()
            context.getSharedPreferences(AndroidSchwabClient.PREFS_NAME, Context.MODE_PRIVATE).edit(commit = true) { clear() }
            context.getSharedPreferences("gildstep_ibkr_live_secrets", Context.MODE_PRIVATE).edit(commit = true) { clear() }
            context.getSharedPreferences("gildstep_broker_status", Context.MODE_PRIVATE).edit(commit = true) {
                clear()
                putBoolean("awaiting_broker_check", true)
            }

            val schwab = AndroidSchwabClient(
                context = context,
                secretCipher = cipher,
                baseUrl = baseRoot,
                policyOptions = PolicyValidationOptions(allowLoopbackForTest = true),
            )
            schwab.saveClientCredentials("cid-1", "csec-1")
            schwab.exchangeAuthorizationCode("auth-code-123", AndroidSchwabClient.DEFAULT_REDIRECT_URI)
            val reqsAfterAuth = server.requestCount

            val ibkr = AndroidIbkrLiveClient(
                context = context,
                secretCipher = cipher,
                oauthBaseUrl = "$baseRoot/v1/api",
                oauthTokenUrl = "$baseRoot/oauth2/api/v1/token",
                policyOptions = PolicyValidationOptions(allowLoopbackForTest = true),
                allowUnverifiedOAuth2ForTest = true,
            )
            ibkr.saveConfig(
                config = IbkrLiveConfig(
                    mode = IbkrLiveConnectionMode.CLIENT_PORTAL_GATEWAY,
                    gatewayBaseUrl = baseRoot,
                    accountId = "U1234567",
                ),
            )

            val container = GildstepAppContainer(
                appContext = context,
                dbName = "lab11_scopeord_$suffix.db",
                cacheDbName = "lab11_scopeord_cache_$suffix.db",
                secretCipher = cipher,
                schwabClientOverride = schwab,
                androidIbkrLiveClientOverride = ibkr,
            ).also { containers += it }
            container.ledgerDbHelper.writableDatabase
            container.preferencesRepo.load()
            // Disable `orders` readable scope for BOTH Schwab and IBKR Gateway!
            val defaults = BrokerReadableScopesConfig.defaults()
            container.preferencesRepo.saveBrokerReadableScopes(
                defaults.copy(
                    schwab = defaults.schwab.copy(accountsAndBalances = true, orders = false),
                    ibkrGateway = defaults.ibkrGateway.copy(accountsAndBalances = true, orders = false),
                ),
            )

            val vm = BrokerConnectViewModel(container)
            assertTrue("Pending order check lock must be active", vm.orderNeedsCheck.value)

            // 1. Focus Schwab orders when schwab.orders == false -> prompt scope enable, NO SCHWAB_SYNCED, 0 extra HTTP!
            vm.focusBrokerOrders("Schwab")
            waitUntil { vm.uiState.value.statusCode == "BROKER_ORDERS_SCOPE_DISABLED" }
            assertEquals("BROKER_ORDERS_SCOPE_DISABLED", vm.uiState.value.statusCode)
            assertTrue("Pending order check lock MUST stay active", vm.orderNeedsCheck.value)
            assertEquals("Zero extra HTTP calls when Schwab orders scope is disabled", reqsAfterAuth, server.requestCount)
            val msgEn = localizedBrokerStatusMessage(vm.uiState.value.statusCode!!, 0, isZh = false)
            assertFalse("Status notice must NOT falsely claim orders were refreshed: $msgEn", msgEn.contains("orders refreshed", ignoreCase = true))

            // 2. Focus IBKR orders when ibkrGateway.orders == false -> prompt scope enable, NO IBKR_LIVE_SYNCED, 0 extra HTTP!
            vm.focusBrokerOrders("IBKR")
            waitUntil { vm.uiState.value.activeTab == BrokerConnectTab.IBKR_FLEX && vm.uiState.value.statusCode == "BROKER_ORDERS_SCOPE_DISABLED" }
            assertEquals("BROKER_ORDERS_SCOPE_DISABLED", vm.uiState.value.statusCode)
            assertTrue("Pending order check lock MUST stay active", vm.orderNeedsCheck.value)
            assertEquals("Zero extra HTTP calls when IBKR orders scope is disabled", reqsAfterAuth, server.requestCount)

            // 3. Even manual refreshSchwabAccountsAndOrders() with orders == false MUST NOT emit SCHWAB_SYNCED!
            vm.refreshSchwabAccountsAndOrders()
            waitUntil { !vm.uiState.value.isBusy && vm.uiState.value.schwabAccounts.isNotEmpty() }
            assertFalse("Manual Schwab refresh with orders=false must NEVER emit SCHWAB_SYNCED", vm.uiState.value.statusCode == "SCHWAB_SYNCED")
            assertTrue("Pending order check lock MUST stay active", vm.orderNeedsCheck.value)
        } finally {
            context.getSharedPreferences("gildstep_broker_status", Context.MODE_PRIVATE).edit(commit = true) { clear() }
            runCatching { server.shutdown() }
        }
    }
}
