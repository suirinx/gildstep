package io.github.suirinx.gildstep

import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.net.Uri
import androidx.test.core.app.ApplicationProvider
import io.github.suirinx.gildstep.broker.AndroidIbkrLiveClient
import io.github.suirinx.gildstep.broker.AndroidSchwabClient
import io.github.suirinx.gildstep.broker.BrokerApiException
import io.github.suirinx.gildstep.broker.BrokerOrderDraft
import io.github.suirinx.gildstep.broker.BrokerOrderGuard
import io.github.suirinx.gildstep.broker.BrokerOrderSide
import io.github.suirinx.gildstep.broker.BrokerProviderId
import io.github.suirinx.gildstep.broker.BrokerWorkingOrderItem
import io.github.suirinx.gildstep.broker.IbkrLiveConfig
import io.github.suirinx.gildstep.broker.IbkrLiveConnectionMode
import io.github.suirinx.gildstep.crypto.InMemorySecretCipher
import io.github.suirinx.gildstep.data.database.VaultBootState
import io.github.suirinx.gildstep.data.repositories.RecordEconomicEventInput
import io.github.suirinx.gildstep.model.AccountType
import io.github.suirinx.gildstep.model.AutoBackupTrigger
import io.github.suirinx.gildstep.model.SyncTransportConfigRecord
import io.github.suirinx.gildstep.model.TrustedDeviceRecord
import io.github.suirinx.gildstep.security.DeviceLockManager
import io.github.suirinx.gildstep.security.InMemoryPinEnvelopeStorage
import io.github.suirinx.gildstep.security.KeystoreVaultKeyWrapper
import io.github.suirinx.gildstep.security.PinUnlockResult
import io.github.suirinx.gildstep.sync.PolicyValidationOptions
import io.github.suirinx.gildstep.sync.SyncCoordinator
import io.github.suirinx.gildstep.sync.merge.MergeEngine
import io.github.suirinx.gildstep.sync.operations.OperationStore
import io.github.suirinx.gildstep.sync.operations.WireLedgerOperation
import io.github.suirinx.gildstep.sync.protocol.DeviceIdentityKeys
import io.github.suirinx.gildstep.sync.protocol.SyncCrypto
import io.github.suirinx.gildstep.sync.transports.DownloadedSyncObject
import io.github.suirinx.gildstep.sync.transports.EncryptedSyncObject
import io.github.suirinx.gildstep.sync.transports.RemoteObjectKind
import io.github.suirinx.gildstep.sync.transports.RemoteObjectRef
import io.github.suirinx.gildstep.sync.transports.SafFolderTransport
import io.github.suirinx.gildstep.sync.transports.SyncTransport
import io.github.suirinx.gildstep.sync.transports.SyncTransportErrorCode
import io.github.suirinx.gildstep.sync.transports.SyncTransportException
import io.github.suirinx.gildstep.sync.transports.TransportCursor
import io.github.suirinx.gildstep.sync.transports.WebDavTransport
import io.github.suirinx.gildstep.viewmodel.BrokerConnectViewModel
import io.github.suirinx.gildstep.viewmodel.GildstepAppContainer
import io.github.suirinx.gildstep.worker.SyncWorker
import java.io.File
import java.lang.reflect.Proxy
import java.math.BigInteger
import java.security.KeyPairGenerator
import java.security.MessageDigest
import java.security.Principal
import java.security.PublicKey
import java.security.cert.X509Certificate
import java.time.Instant
import java.util.Base64
import java.util.Date
import java.util.UUID
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import javax.net.ssl.SSLSession
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * Batch 0 Regression Tests covering:
 * - [P1-9 + P1-10 + P1-11 + P1-12 + P1-13 + P1-14] Centralized DB-swap restore, WAL-consistent auto backup,
 *   `SyncWorker` WebDAV transport + non-locking background boot, `SyncCoordinator` chunked remote downloads,
 *   `WebDavTransport` recursive 409 MKCOL + 423/503 retries, `SafFolderTransport` auth-required & non-destructive write
 * - [P1-15 + P1-17 + P1-18 + P2-5] Single-flight Schwab & IBKR OAuth refresh, IBKR self-signed pinned LAN
 *   hostname verifier, `PARTIALLY_FILLED` status mapping & cancellability, `BrokerConnectViewModel` privacy mask &
 *   `replaceSchwabOrder` guards, and `BrokerOrderGuard` 7 pre-flight cancel rejection codes
 * - [P1-19 + P1-20] `initialLockStateInitialized` foreground non-relock guard & `DeviceLockManager` one-shot
 *   external-activity pause-lock suppression
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class Batch0SyncBrokerLockRegressionTest {

    private val context: Context = ApplicationProvider.getApplicationContext()
    private val cipher = InMemorySecretCipher()

    private fun newContainer(prefix: String): GildstepAppContainer {
        val suffix = UUID.randomUUID().toString().take(8)
        return GildstepAppContainer(
            appContext = context,
            dbName = "${prefix}_$suffix.db",
            cacheDbName = "${prefix}_c_$suffix.db",
            secretCipher = cipher,
        )
    }

    private fun signedDepositOp(
        ledgerId: String,
        actor: DeviceIdentityKeys,
        seq: Long,
        prevHash: String,
    ): WireLedgerOperation {
        val day = seq.toString().padStart(2, '0')
        val unsigned = WireLedgerOperation(
            operationId = "op-${actor.deviceId.take(6)}-$seq",
            protocolVersion = 1,
            ledgerId = ledgerId,
            keyEpoch = 1,
            actorId = actor.deviceId,
            actorEpoch = 1,
            actorSequence = seq,
            dependencies = emptyMap(),
            hlc = "2026-01-${day}T04:00:00.000Z-${seq.toString().padStart(4, '0')}-${actor.deviceId.take(6)}",
            businessDate = "2026-01-$day",
            rulesVersion = 1,
            opType = "DEPOSIT",
            entityType = "ledger_event",
            entityId = "evt-remote-$seq",
            payload = buildJsonObject {
                put("accountId", JsonPrimitive("acc-remote-1"))
                put("currency", JsonPrimitive("USD"))
                put("grossAmount", JsonPrimitive("${seq * 10}.00"))
            },
            recordedAtUtc = "2026-01-${day}T04:00:00.000Z",
            previousHash = prevHash,
            operationHash = "0".repeat(64),
            actorSignatureB64 = "",
        )
        val hash = SyncCrypto.computeOperationHash(unsigned.toBodyWithoutHashOrSig())
        val sig = SyncCrypto.signOperationHash(hash, actor.ed25519SeedRaw)
        return unsigned.copy(operationHash = hash, actorSignatureB64 = sig)
    }

    // ── [P1-9 + P1-13] Centralized DB-Swap Restore & WAL-Consistent Auto Backup ─────────────

    @Test
    fun p1_9_centralizedRestore(): Unit = runBlocking {
        val container = newContainer("p1_9_restore")
        container.ledgerDbHelper.writableDatabase
        container.ledgerRepo.initializeFreshVaultIdentity()
        val acc = container.accountRepo.createAccount("Broker", AccountType.BROKER, "USD")

        container.ledgerRepo.writeOperationAndProject(
            RecordEconomicEventInput(
                accountId = acc.id,
                eventType = "DEPOSIT",
                businessDate = "2026-01-01",
                currency = "USD",
                grossAmountMinor = 100_000L,
            ),
        )
        val backup = container.recoveryGuard.createAutomaticLocalBackup(
            dbHelper = container.ledgerDbHelper,
            trigger = AutoBackupTrigger.PRE_BULK_RECALC,
        )

        container.ledgerRepo.writeOperationAndProject(
            RecordEconomicEventInput(
                accountId = acc.id,
                eventType = "DEPOSIT",
                businessDate = "2026-01-02",
                currency = "USD",
                grossAmountMinor = 50_000L,
            ),
        )
        assertEquals(2, container.ledgerRepo.listAllCashEntries().size)

        val revBefore = container.ledgerRevision.value
        val state = container.restoreLedgerFromStagingFile(backup.file)
        assertTrue("Restored vault must be HealthyExisting", state is VaultBootState.HealthyExisting)
        assertTrue("ledgerRevision must advance after centralized restore", container.ledgerRevision.value > revBefore)
        assertEquals("Restored DB must contain only the 1 pre-backup deposit", 1, container.ledgerRepo.listAllCashEntries().size)
    }

    @Test
    fun p1_13_walBackupWithConcurrentReader(): Unit = runBlocking {
        val container = newContainer("p1_13_wal_bak")
        container.ledgerDbHelper.writableDatabase
        container.ledgerRepo.initializeFreshVaultIdentity()
        val acc = container.accountRepo.createAccount("Broker", AccountType.BROKER, "USD")

        val readerCursor = container.ledgerDbHelper.readableDatabase.rawQuery("SELECT COUNT(*) FROM accounts", null)
        try {
            readerCursor.moveToFirst()
            container.ledgerRepo.writeOperationAndProject(
                RecordEconomicEventInput(
                    accountId = acc.id,
                    eventType = "DEPOSIT",
                    businessDate = "2026-01-15",
                    currency = "USD",
                    grossAmountMinor = 77_700L,
                ),
            )
            val backup = container.recoveryGuard.createAutomaticLocalBackup(
                dbHelper = container.ledgerDbHelper,
                trigger = AutoBackupTrigger.PRE_BULK_RECALC,
            )
            val backedUpAmount = SQLiteDatabase.openDatabase(
                backup.file.absolutePath,
                null,
                SQLiteDatabase.OPEN_READONLY,
            ).use { bakDb ->
                bakDb.rawQuery("SELECT amount_delta_minor FROM cash_entries", null).use { c ->
                    assertTrue("Backup MUST contain newly committed WAL cash_entry!", c.moveToFirst())
                    c.getLong(0)
                }
            }
            assertEquals(77_700L, backedUpAmount)
        } finally {
            readerCursor.close()
        }
    }

    // ── [P1-10] SyncWorker WebDAV Transport & Non-Locking Background Boot ───────────────────

    @Test
    fun syncWorkerBuildsWebDavTransportAndBackgroundReadyNeverLocksUnlockedForeground(): Unit = runBlocking {
        val container = newContainer("p1_10_worker")
        container.ledgerDbHelper.writableDatabase
        val ledgerId = container.ledgerRepo.initializeFreshVaultIdentity()
        assertTrue(container.lockManager.configureLocalPin("2468").isSuccess)
        container.preferencesRepo.update { it.copy(pinLockEnabled = true) }
        container.boot()
        assertTrue(container.lockManager.isLocked)
        assertEquals(PinUnlockResult.UnlockedFull, container.lockManager.verifyPinAndUnlock("2468"))
        assertFalse(container.lockManager.isLocked)

        val boot = container.recoveryGuard.inspectAtStartup() as VaultBootState.HealthyExisting
        container.ensureBackgroundSyncReady(boot)
        assertFalse(
            "ensureBackgroundSyncReady MUST NOT re-lock an unlocked foreground session!",
            container.lockManager.isLocked,
        )

        val webdavCfg = SyncTransportConfigRecord(
            transportId = "webdav",
            enabled = true,
            configJson = """{"baseUrl":"https://dav.example.com/gildstep","username":"alice","password":"secret"}""",
            updatedAt = Instant.now().toString(),
        )
        val built = SyncWorker.buildTransportForConfig(
            context = context,
            container = container,
            ledgerId = ledgerId,
            cfg = webdavCfg,
            trustedDevices = emptyList(),
        )
        assertTrue("SyncWorker must construct WebDavTransport for 'webdav'", built is WebDavTransport)
    }

    // ── [P1-11] SyncCoordinator Bounded Chunked Remote Download ─────────────────────────────

    @Test
    fun syncCoordinatorChunksRemoteObjectDownloadsToConfiguredBound(): Unit = runBlocking {
        val container = newContainer("p1_11_chunk")
        container.ledgerDbHelper.writableDatabase
        val ledgerId = container.ledgerRepo.initializeFreshVaultIdentity()
        val localIdentity = container.getOrCreateLocalDeviceIdentity()
        val keyManager = container.getOrInitializeVaultKeyManager(ledgerId)
        val remoteIdentity = SyncCrypto.generateDeviceIdentityKeys()

        val opStore = OperationStore(container.ledgerDbHelper, container.recoveryGuard)
        opStore.registerTrustedDevice(
            TrustedDeviceRecord(
                deviceId = remoteIdentity.deviceId,
                ledgerId = ledgerId,
                displayName = "Remote Desktop",
                platform = "windows",
                ed25519PublicKeyB64 = SyncCrypto.b64Encode(remoteIdentity.ed25519PublicKeyRaw),
                x25519PublicKeyB64 = SyncCrypto.b64Encode(remoteIdentity.x25519PublicKeyRaw),
                pairedAt = Instant.now().toString(),
            ),
        )

        val tempDir = File(context.cacheDir, "chunk_sync_${UUID.randomUUID()}").apply { mkdirs() }
        try {
            val folder = SafFolderTransport(tempDir, ledgerId)
            val coordinator = SyncCoordinator(
                ledgerId = ledgerId,
                operationStore = opStore,
                mergeEngine = MergeEngine(opStore, ledgerId),
                syncStateRepo = container.syncStateRepo,
                recoveryGuard = container.recoveryGuard,
                lockManager = container.lockManager,
                maxRemoteDownloadChunkSize = 20,
            )

            // Upload 25 separate encrypted op batch objects into the backing folder transport
            var prevHash = "0".repeat(64)
            for (seq in 1..25) {
                val op = signedDepositOp(ledgerId, remoteIdentity, seq.toLong(), prevHash)
                prevHash = op.operationHash
                val batchObjs = coordinator.chunkOperationsForUpload(listOf(op), keyManager, 65_536)
                folder.upload(batchObjs)
            }

            val downloadChunkSizes = CopyOnWriteArrayList<Int>()
            val instrumentedTransport = object : SyncTransport by folder {
                override suspend fun download(refs: List<RemoteObjectRef>): List<DownloadedSyncObject> {
                    downloadChunkSizes += refs.size
                    return folder.download(refs)
                }
            }

            val summary = coordinator.syncWithTransport(instrumentedTransport, localIdentity, keyManager)
            assertTrue("Chunked sync must succeed: ${summary.errorMessage}", summary.succeeded)
            assertEquals(25, summary.downloadedObjects)
            assertEquals(25, summary.appliedOps)
            assertEquals(
                "25 objects must be downloaded in bounded chunks [20, 5]",
                listOf(20, 5),
                downloadChunkSizes.toList(),
            )
        } finally {
            tempDir.deleteRecursively()
        }
    }

    // ── [P1-12] WebDavTransport 409 Parent MKCOL & 423/503 Retry ────────────────────────────

    @Test
    fun p1_12_webDav409MkcolAnd423Retry(): Unit = runBlocking {
        val server = MockWebServer()
        val createdDirs = mutableSetOf("/dav")
        val putAttempts = AtomicInteger(0)
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val path = (request.path ?: "/").trimEnd('/')
                return when (request.method) {
                    "MKCOL" -> {
                        val parent = path.substringBeforeLast('/', "")
                        if (parent.isNotEmpty() && parent !in createdDirs) {
                            MockResponse().setResponseCode(409)
                        } else {
                            createdDirs += path
                            MockResponse().setResponseCode(201)
                        }
                    }
                    "PUT" -> {
                        when (putAttempts.incrementAndGet()) {
                            1 -> MockResponse().setResponseCode(423)
                            2 -> MockResponse().setResponseCode(503)
                            else -> MockResponse().setResponseCode(201).setHeader("ETag", "\"ok-3\"")
                        }
                    }
                    else -> MockResponse().setResponseCode(200)
                }
            }
        }
        server.start()
        try {
            val baseUrl = server.url("/dav/nested/root").toString().trimEnd('/')
            val ledgerId = "a".repeat(64)
            val transport = WebDavTransport(
                rawBaseUrl = baseUrl,
                username = "user",
                password = "pw",
                ledgerId = ledgerId,
                allowLoopbackForTest = true,
                maxRetryAttempts = 3,
                retryBaseDelayMs = 1L,
            )
            transport.connect()
            val payload = byteArrayOf(1, 2, 3)
            val sha = SyncCrypto.sha256Hex(payload)
            val receipts = transport.upload(
                listOf(
                    EncryptedSyncObject(
                        kind = RemoteObjectKind.OP_BATCH,
                        objectName = "1111111111111111.bin",
                        keyEpoch = 1,
                        packetSha256 = sha,
                        bytes = payload,
                    ),
                ),
            )
            assertEquals(1, receipts.size)
            assertEquals(3, putAttempts.get())
            assertTrue("Missing parent /dav/nested must be created on 409", "/dav/nested" in createdDirs)
            assertTrue("Root /dav/nested/root must be created on 409", "/dav/nested/root" in createdDirs)

            val lockedServer = MockWebServer()
            lockedServer.dispatcher = object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse =
                    if (request.method == "MKCOL") MockResponse().setResponseCode(201)
                    else MockResponse().setResponseCode(423)
            }
            lockedServer.start()
            try {
                val lockedTransport = WebDavTransport(
                    rawBaseUrl = lockedServer.url("/dav").toString().trimEnd('/'),
                    username = "user",
                    password = "pw",
                    ledgerId = ledgerId,
                    allowLoopbackForTest = true,
                    maxRetryAttempts = 2,
                    retryBaseDelayMs = 1L,
                )
                try {
                    val p2 = byteArrayOf(9)
                    lockedTransport.upload(
                        listOf(EncryptedSyncObject(RemoteObjectKind.OP_BATCH, "2222222222222222.bin", 1, SyncCrypto.sha256Hex(p2), p2)),
                    )
                    fail("Expected SyncTransportException on persistent HTTP 423")
                } catch (e: SyncTransportException) {
                    assertTrue("HTTP 423 Locked MUST be classified as retryable", e.retryable)
                }
            } finally {
                lockedServer.shutdown()
            }
        } finally {
            server.shutdown()
        }
    }

    // ── [P1-14] SafFolderTransport Auth Mapping & Non-Destructive File Round-Trip ───────────

    @Test
    fun p1_14_safAuthAndNonDestructiveWrite(): Unit = runBlocking {
        val ledgerId = "b".repeat(64)

        val missingDir = File(context.cacheDir, "saf_missing_${UUID.randomUUID()}")
        val unreadable = SafFolderTransport(context, Uri.fromFile(missingDir), ledgerId)
        try {
            unreadable.discoverChanges(TransportCursor())
            fail("Expected AUTH_REQUIRED when SAF root does not exist / is unreadable")
        } catch (e: SyncTransportException) {
            assertEquals(SyncTransportErrorCode.AUTH_REQUIRED, e.code)
        }

        val rootDir = File(context.cacheDir, "saf_ok_${UUID.randomUUID()}").apply { mkdirs() }
        try {
            val transport = SafFolderTransport(rootDir, ledgerId)
            transport.connect()
            val firstBytes = "payload-v1".toByteArray()
            val secondBytes = "payload-v2-updated".toByteArray()
            transport.upload(
                listOf(EncryptedSyncObject(RemoteObjectKind.HEAD, "3333333333333333.bin", 1, SyncCrypto.sha256Hex(firstBytes), firstBytes)),
            )
            transport.upload(
                listOf(EncryptedSyncObject(RemoteObjectKind.HEAD, "3333333333333333.bin", 1, SyncCrypto.sha256Hex(secondBytes), secondBytes)),
            )
            val changes = transport.discoverChanges(TransportCursor())
            assertEquals(1, changes.refs.size)
            assertFalse("Must never create double .bin.bin", changes.refs.single().objectId.endsWith(".bin.bin"))
            val downloaded = transport.download(changes.refs)
            assertEquals(1, downloaded.size)
            assertTrue(downloaded.single().bytes.contentEquals(secondBytes))
        } finally {
            rootDir.deleteRecursively()
        }
    }

    // ── [P1-15] Single-Flight OAuth Refresh (Schwab & IBKR) ─────────────────────────────────

    @Test
    fun schwabClientSingleFlightTokenRefreshDeduplicatesConcurrentRequests(): Unit = runBlocking {
        val tokenCalls = AtomicInteger(0)
        val server = MockWebServer()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                return if (request.path == "/v1/oauth/token") {
                    val callNum = tokenCalls.incrementAndGet()
                    MockResponse()
                        .setBodyDelay(150L, TimeUnit.MILLISECONDS)
                        .setResponseCode(200)
                        .setBody("""{"access_token":"fresh-access-$callNum","refresh_token":"rotated-refresh-$callNum","expires_in":1800}""")
                } else {
                    MockResponse().setResponseCode(404)
                }
            }
        }
        server.start()
        try {
            val client = AndroidSchwabClient(
                context = context,
                secretCipher = cipher,
                baseUrl = server.url("").toString().trimEnd('/'),
                policyOptions = PolicyValidationOptions(allowLoopbackForTest = true),
                okHttpClient = OkHttpClient(),
            )
            client.saveClientCredentials("cid-test", "csec-test")
            client.exchangeAuthorizationCode("initial-auth-code")
            assertEquals(1, tokenCalls.get())

            val tokens = coroutineScope {
                (1..5).map {
                    async(Dispatchers.IO) {
                        client.refreshAccessTokenIfNeeded(force = true)
                    }
                }.awaitAll()
            }
            assertEquals(
                "Concurrent Schwab refreshes must deduplicate to 1 HTTP call (total 2 incl. initial exchange)",
                2,
                tokenCalls.get(),
            )
            assertEquals(setOf("fresh-access-2"), tokens.toSet())
        } finally {
            server.shutdown()
        }
    }

    @Test
    fun ibkrLiveClientSingleFlightOAuthRefreshDeduplicatesConcurrentRequests(): Unit = runBlocking {
        val tokenCalls = AtomicInteger(0)
        val server = MockWebServer()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                return when {
                    request.path == "/oauth2/api/v1/token" -> {
                        val n = tokenCalls.incrementAndGet()
                        MockResponse()
                            .setBodyDelay(150L, TimeUnit.MILLISECONDS)
                            .setResponseCode(200)
                            .setBody("""{"access_token":"ibkr-tok-$n","expires_in":600}""")
                    }
                    request.path?.contains("/iserver/auth/status") == true -> {
                        MockResponse()
                            .setResponseCode(200)
                            .setBody("""{"authenticated":true,"connected":true,"competing":false}""")
                    }
                    else -> MockResponse().setResponseCode(200).setBody("{}")
                }
            }
        }
        server.start()
        try {
            val kpg = KeyPairGenerator.getInstance("RSA").apply { initialize(2048) }
            val kp = kpg.generateKeyPair()
            val pem = "-----BEGIN PRIVATE KEY-----\n" +
                Base64.getEncoder().encodeToString(kp.private.encoded) +
                "\n-----END PRIVATE KEY-----"

            val client = AndroidIbkrLiveClient(
                context = context,
                secretCipher = cipher,
                oauthBaseUrl = server.url("/v1/api").toString().trimEnd('/'),
                oauthTokenUrl = server.url("/oauth2/api/v1/token").toString(),
                policyOptions = PolicyValidationOptions(allowLoopbackForTest = true),
                baseOkHttpClient = OkHttpClient(),
                allowUnverifiedOAuth2ForTest = true,
            )
            client.saveConfig(
                config = IbkrLiveConfig(
                    mode = IbkrLiveConnectionMode.OAUTH2_DIRECT,
                    oauthClientId = "ibkr-cid",
                    oauthKeyId = "ibkr-kid",
                    accountId = "U1234567",
                ),
                privateKeyPem = pem,
            )

            val results = coroutineScope {
                (1..4).map {
                    async(Dispatchers.IO) { client.checkAuthStatus() }
                }.awaitAll()
            }
            assertTrue(results.all { it.authenticated })
            assertEquals("Concurrent IBKR OAuth requests must share a single /token exchange", 1, tokenCalls.get())
        } finally {
            server.shutdown()
        }
    }

    // ── [P1-17 + P1-18 + P2-5] IBKR Pinned LAN Hostname, PARTIALLY_FILLED, VM & OrderGuard ──

    @Test
    fun ibkrPinnedSelfSignedHostnameVerifierAcceptsMatchingLeafOnLanIpAndRejectsMismatches() {
        val certBytesA = "mock-ibkr-self-signed-cn-localhost-cert-A".toByteArray()
        val certBytesB = "mock-ibkr-rogue-cert-B".toByteArray()
        val expectedDigest = MessageDigest.getInstance("SHA-256").digest(certBytesA)

        val certA = fakeX509Certificate(certBytesA)
        val certB = fakeX509Certificate(certBytesB)
        val sessionA = fakeSslSession(arrayOf(certA))
        val sessionB = fakeSslSession(arrayOf(certB))

        assertTrue(
            "Pinned leaf cert matching expected LAN host MUST pass hostname verification even with CN=localhost",
            AndroidIbkrLiveClient.verifyPinnedGatewayHostname("192.168.1.50", "192.168.1.50", sessionA, expectedDigest),
        )
        assertFalse(
            "Wrong hostname MUST fail even if leaf cert matches pin",
            AndroidIbkrLiveClient.verifyPinnedGatewayHostname("192.168.1.99", "192.168.1.50", sessionA, expectedDigest),
        )
        assertFalse(
            "Mismatched leaf cert digest MUST fail",
            AndroidIbkrLiveClient.verifyPinnedGatewayHostname("192.168.1.50", "192.168.1.50", sessionB, expectedDigest),
        )
    }

    @Test
    fun ibkrNormalizeOrderStatusMapsPartiallyFilledAndMarksCancellable() {
        assertEquals("PARTIALLY_FILLED", AndroidIbkrLiveClient.normalizeIbkrOrderStatus("PartiallyFilled"))
        assertEquals("PARTIALLY_FILLED", AndroidIbkrLiveClient.normalizeIbkrOrderStatus("PARTIALLY_FILLED"))
        assertEquals("PARTIALLY_FILLED", AndroidIbkrLiveClient.normalizeIbkrOrderStatus("Partial_Fill"))

        val working = BrokerWorkingOrderItem(
            orderId = "9001",
            symbol = "AAPL",
            side = "BUY",
            orderType = "LIMIT",
            status = "PARTIALLY_FILLED",
            quantityScaled = 10_000_000L,
            filledQuantityScaled = 4_000_000L,
            accountId = "U1234567",
            conid = 265598L,
            secType = "STK",
            isSupportedSingleLegEquity = true,
        )
        assertTrue("PARTIALLY_FILLED single-leg equity order must remain cancellable", working.isCancellable)
    }

    @Test
    fun brokerConnectViewModelEnforcesPrivacyMaskAndHardensReplaceSchwabOrder(): Unit = runBlocking {
        val container = newContainer("p1_18_vm")
        container.ledgerDbHelper.writableDatabase
        container.preferencesRepo.load()
        container.preferencesRepo.update {
            it.copy(brokerLiveTradingBetaEnabled = true, brokerReadOnlyLock = false)
        }

        val vm = BrokerConnectViewModel(container)
        val deadline = System.currentTimeMillis() + 3_000L
        while (System.currentTimeMillis() < deadline &&
            (!vm.uiState.value.brokerLiveTradingBetaEnabled || vm.uiState.value.brokerReadOnlyLock)
        ) {
            delay(20L)
        }
        assertTrue(vm.uiState.value.brokerLiveTradingBetaEnabled)
        assertFalse(vm.uiState.value.brokerReadOnlyLock)

        val draft = BrokerOrderDraft(symbol = "AAPL", side = BrokerOrderSide.BUY, quantityDecimal = "1")

        container.setPrivacyMasked(true)
        vm.onPrivacyMaskChanged(true)

        vm.submitLiveOrder()
        assertEquals("PRIVACY_MASK_BLOCKS_SUBMIT", vm.uiState.value.statusCode)

        vm.confirmIbkrOrderReply("reply-1")
        assertEquals("PRIVACY_MASK_BLOCKS_SUBMIT", vm.uiState.value.statusCode)

        vm.cancelLiveOrder(BrokerProviderId.SCHWAB, "HASH-1", "ORD-1")
        assertEquals("PRIVACY_MASK_BLOCKS_SUBMIT", vm.uiState.value.statusCode)

        vm.replaceSchwabOrder("HASH-1", "ORD-1", draft)
        assertEquals("PRIVACY_MASK_BLOCKS_SUBMIT", vm.uiState.value.statusCode)

        container.setPrivacyMasked(false)
        vm.onPrivacyMaskChanged(false)

        vm.replaceSchwabOrder("   ", "ORD-1", draft)
        assertEquals("INVALID_ACCOUNT_ID", vm.uiState.value.statusCode)

        vm.replaceSchwabOrder("HASH-1", "ORD-1", draft, expectedSessionVersion = -999L)
        assertEquals("SESSION_ENDPOINT_CHANGED", vm.uiState.value.statusCode)

        assertTrue(container.lockManager.configureLocalPin("1357").isSuccess)
        container.lockManager.lockApp("test lock")
        vm.replaceSchwabOrder("HASH-1", "ORD-1", draft)
        assertEquals("APP_LOCKED", vm.uiState.value.statusCode)
    }

    @Test
    fun brokerOrderGuardAcknowledgesAllSevenPreflightCancelRejectionCodes(): Unit = runBlocking {
        val prefs = context.getSharedPreferences("test_guard_${UUID.randomUUID()}", Context.MODE_PRIVATE)
        val guard = BrokerOrderGuard(prefs)
        val preflightCodes = listOf(
            "ORDER_CONID_MISMATCH",
            "ORDER_AMBIGUOUS",
            "ORDER_ACCOUNT_MISMATCH",
            "ORDER_NOT_SUPPORTED_EQUITY",
            "ORDER_SYMBOL_MISMATCH",
            "ORDER_SIDE_MISMATCH",
            "INVALID_ACCOUNT_ID",
        )
        for (code in preflightCodes) {
            try {
                guard.dispatch<Unit>(confirmed = { true }) {
                    throw BrokerApiException(code, "Local preflight stop: $code")
                }
                fail("Expected BrokerApiException($code)")
            } catch (e: BrokerApiException) {
                assertEquals(code, e.errorCode)
            }
            assertFalse(
                "Pre-flight cancel rejection $code MUST be acknowledged (must NOT lock orderNeedsCheck)",
                guard.needsCheck.value,
            )
        }
    }

    // ── [P1-19 + P1-20] Lock State Init Guard & Pause-Lock Suppression ──────────────────────

    @Test
    fun containerBootDoesNotRelockUnlockedForegroundSession(): Unit = runBlocking {
        val container = newContainer("p1_19_boot")
        container.ledgerDbHelper.writableDatabase
        container.ledgerRepo.initializeFreshVaultIdentity()
        assertTrue(container.lockManager.configureLocalPin("5678").isSuccess)
        container.preferencesRepo.update { it.copy(pinLockEnabled = true) }

        container.boot()
        assertTrue("First boot with PIN enabled must lock initially", container.lockManager.isLocked)

        assertEquals(PinUnlockResult.UnlockedFull, container.lockManager.verifyPinAndUnlock("5678"))
        assertFalse(container.lockManager.isLocked)

        // Subsequent boot() triggered by background workers must NEVER re-lock foreground!
        container.boot()
        assertFalse("Subsequent container.boot() MUST NOT re-lock unlocked foreground session", container.lockManager.isLocked)
    }

    @Test
    fun deviceLockManagerSuppressNextPauseLockOnceHonorsTtlAndClearsOnResume() {
        var nowMs = 1_000_000L
        val mgr = DeviceLockManager(
            keyWrapper = KeystoreVaultKeyWrapper(InMemorySecretCipher()),
            pinStorage = InMemoryPinEnvelopeStorage(),
            nowMillisProvider = { nowMs },
        )
        assertTrue(mgr.configureLocalPin("1234").isSuccess)
        mgr.initialize(biometricLockEnabled = false, pinLockEnabled = true)
        assertEquals(PinUnlockResult.UnlockedFull, mgr.verifyPinAndUnlock("1234"))
        assertFalse(mgr.isLocked)

        assertTrue(mgr.shouldLockOnPause(biometricLockEnabled = false, pinLockEnabled = true))

        mgr.suppressNextPauseLockOnce(ttlMs = 60_000L)
        nowMs += 10_000L
        assertFalse("First onPause within TTL must be suppressed", mgr.shouldLockOnPause(false, true))
        assertTrue("Suppression is strictly one-shot; immediate second onPause must lock", mgr.shouldLockOnPause(false, true))

        mgr.onActivityResumed(biometricLockEnabled = false, pinLockEnabled = true)
        assertFalse(mgr.isLocked)

        mgr.suppressNextPauseLockOnce(ttlMs = 60_000L)
        nowMs += 5_000L
        assertFalse(mgr.shouldLockOnPause(false, true))
        nowMs += 65_000L
        mgr.onActivityResumed(biometricLockEnabled = false, pinLockEnabled = true)
        assertTrue("Exceeding external activity TTL must fail-closed lock on resume", mgr.isLocked)
    }

    // ── Test Helpers ────────────────────────────────────────────────────────────────────────

    private fun fakeX509Certificate(encodedBytes: ByteArray): X509Certificate = object : X509Certificate() {
        override fun getEncoded(): ByteArray = encodedBytes.copyOf()
        override fun verify(key: PublicKey?) = Unit
        override fun verify(key: PublicKey?, sigProvider: String?) = Unit
        override fun toString(): String = "FakeX509Cert"
        override fun getPublicKey(): PublicKey = throw UnsupportedOperationException()
        override fun hasUnsupportedCriticalExtension(): Boolean = false
        override fun getCriticalExtensionOIDs(): MutableSet<String> = mutableSetOf()
        override fun getNonCriticalExtensionOIDs(): MutableSet<String> = mutableSetOf()
        override fun getExtensionValue(oid: String?): ByteArray? = null
        override fun checkValidity() = Unit
        override fun checkValidity(date: Date?) = Unit
        override fun getVersion(): Int = 3
        override fun getSerialNumber(): BigInteger = BigInteger.ONE
        override fun getIssuerDN(): Principal = Principal { "CN=localhost" }
        override fun getSubjectDN(): Principal = Principal { "CN=localhost" }
        override fun getNotBefore(): Date = Date(0L)
        override fun getNotAfter(): Date = Date(Long.MAX_VALUE)
        override fun getTBSCertificate(): ByteArray = encodedBytes.copyOf()
        override fun getSignature(): ByteArray = ByteArray(0)
        override fun getSigAlgName(): String = "SHA256withRSA"
        override fun getSigAlgOID(): String = "1.2.840.113549.1.1.11"
        override fun getSigAlgParams(): ByteArray? = null
        override fun getIssuerUniqueID(): BooleanArray? = null
        override fun getSubjectUniqueID(): BooleanArray? = null
        override fun getKeyUsage(): BooleanArray? = null
        override fun getBasicConstraints(): Int = -1
    }

    private fun fakeSslSession(certs: Array<X509Certificate>): SSLSession = Proxy.newProxyInstance(
        SSLSession::class.java.classLoader,
        arrayOf(SSLSession::class.java),
    ) { _, method, _ ->
        when (method.name) {
            "getPeerCertificates" -> certs
            else -> null
        }
    } as SSLSession
}
