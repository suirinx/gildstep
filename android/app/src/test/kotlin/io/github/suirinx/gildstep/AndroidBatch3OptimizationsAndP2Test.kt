package io.github.suirinx.gildstep

import android.content.Context
import android.os.Looper
import androidx.core.content.edit
import androidx.test.core.app.ApplicationProvider
import io.github.suirinx.gildstep.broker.AndroidIbkrLiveClient
import io.github.suirinx.gildstep.broker.IbkrLiveConfig
import io.github.suirinx.gildstep.broker.IbkrLiveConnectionMode
import io.github.suirinx.gildstep.crypto.InMemorySecretCipher
import io.github.suirinx.gildstep.data.database.VaultBootState
import io.github.suirinx.gildstep.data.repositories.SyncStateRepository
import io.github.suirinx.gildstep.model.AccountType
import io.github.suirinx.gildstep.model.AutoBackupTrigger
import io.github.suirinx.gildstep.model.SyncTransportConfigRecord
import io.github.suirinx.gildstep.model.TrustedDeviceRecord
import io.github.suirinx.gildstep.sync.NetworkPolicyId
import io.github.suirinx.gildstep.sync.PolicyValidationOptions
import io.github.suirinx.gildstep.sync.protocol.SyncCrypto
import io.github.suirinx.gildstep.sync.protocol.SyncCryptoErrorCode
import io.github.suirinx.gildstep.sync.protocol.SyncCryptoException
import io.github.suirinx.gildstep.sync.transports.DirectHttpTransport
import io.github.suirinx.gildstep.viewmodel.BrokerConnectTab
import io.github.suirinx.gildstep.viewmodel.BrokerConnectViewModel
import io.github.suirinx.gildstep.viewmodel.GildstepAppContainer
import io.github.suirinx.gildstep.viewmodel.SyncViewModel
import java.io.File
import java.time.Instant
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class AndroidBatch3OptimizationsAndP2Test {

    private val context: Context = ApplicationProvider.getApplicationContext()
    private val containers = mutableListOf<GildstepAppContainer>()

    @After
    fun tearDown() {
        containers.forEach { runCatching { it.close() } }
        containers.clear()
    }

    private fun newContainer(
        prefix: String,
        ibkrOverride: AndroidIbkrLiveClient? = null,
    ): GildstepAppContainer {
        val suffix = UUID.randomUUID().toString().take(8)
        return GildstepAppContainer(
            appContext = context,
            dbName = "${prefix}_$suffix.db",
            cacheDbName = "${prefix}_c_$suffix.db",
            secretCipher = InMemorySecretCipher(),
            androidIbkrLiveClientOverride = ibkrOverride,
        ).also { containers += it }
    }

    private suspend fun waitUntil(timeoutMs: Long = 5_000L, predicate: () -> Boolean) {
        val deadline = System.currentTimeMillis() + timeoutMs
        while (System.currentTimeMillis() < deadline) {
            Shadows.shadowOf(Looper.getMainLooper()).idle()
            if (predicate()) return
            delay(15)
        }
        Shadows.shadowOf(Looper.getMainLooper()).idle()
    }

    // -------------------------------------------------------------------------
    // P2-7: Streaming .gsbackup export & restore binary parity + tamper guards
    // -------------------------------------------------------------------------
    @Test
    fun streamingGsbackupMatchesDesktopBinaryFormatAndRoundTripsVault(): Unit = runBlocking {
        val tmpDir = kotlin.io.path.createTempDirectory("gs-stream-bak").toFile()
        try {
            val payload = ByteArray(192 * 1024) { i -> ((i * 31 + 17) and 0xFF).toByte() }
            val srcFile = File(tmpDir, "source.bin").apply { writeBytes(payload) }
            val salt = ByteArray(16) { (it + 3).toByte() }
            val iv = ByteArray(12) { (it + 9).toByte() }
            val createdAt = "2026-12-20T07:00:00Z"
            val pass = "StreamBackupPass-2026!"

            for (comp in listOf("gzip", "none")) {
                val destFile = File(tmpDir, "stream-$comp.gsbackup")
                val streamRes = SyncCrypto.encodeGsbackupFile(
                    sourceFile = srcFile,
                    destFile = destFile,
                    passphrase = pass,
                    saltOverride = salt,
                    ivOverride = iv,
                    compression = comp,
                    createdAt = createdAt,
                )
                val memRes = SyncCrypto.encodeGsbackupArchive(
                    plaintextBytes = payload,
                    passphrase = pass,
                    saltOverride = salt,
                    ivOverride = iv,
                    compression = comp,
                    createdAt = createdAt,
                )

                val diskBytes = destFile.readBytes()
                assertArrayEquals("Streaming .gsbackup ($comp) must match in-memory format bit-for-bit", memRes.frame, diskBytes)
                assertEquals(memRes.sha256, streamRes.sha256)
                assertEquals(memRes.frame.size.toLong(), streamRes.byteLength)

                // Decode via both byte-array streaming path and file-to-file streaming path
                val outFromBytes = File(tmpDir, "out-bytes-$comp.bin")
                val outFromFile = File(tmpDir, "out-file-$comp.bin")
                val hdr1 = SyncCrypto.decodeGsbackupToFile(diskBytes, outFromBytes, pass)
                val hdr2 = SyncCrypto.decodeGsbackupFileToFile(destFile, outFromFile, pass)
                assertEquals(comp, hdr1.compression)
                assertEquals(comp, hdr2.compression)
                assertArrayEquals(payload, outFromBytes.readBytes())
                assertArrayEquals(payload, outFromFile.readBytes())

                // Tampered ciphertext / wrong passphrase must fail closed and delete partial output
                val badOut = File(tmpDir, "bad-$comp.bin")
                try {
                    SyncCrypto.decodeGsbackupFileToFile(destFile, badOut, "WrongPassphrase!")
                    fail("Expected DECRYPT_FAILED for wrong passphrase")
                } catch (e: SyncCryptoException) {
                    assertEquals(SyncCryptoErrorCode.DECRYPT_FAILED, e.code)
                }
                assertFalse("Failed restore must not leave partial output file", badOut.exists())
            }

            // End-to-end CorruptionRecoveryGuard streaming .gsbackup + .sqlite.bak round-trip
            val container = newContainer("b3_bak")
            container.ledgerDbHelper.writableDatabase
            container.preferencesRepo.load()
            container.accountRepo.createAccount("Stream Vault Acct", AccountType.BROKER, "USD")

            val sqliteSnap = container.recoveryGuard.createAutomaticLocalBackup(
                dbHelper = container.ledgerDbHelper,
                trigger = AutoBackupTrigger.DAILY,
            )
            assertFalse(sqliteSnap.encrypted)
            assertEquals(SyncCrypto.sha256Hex(sqliteSnap.file.readBytes()), sqliteSnap.sha256Hex)
            assertEquals(sqliteSnap.file.length(), sqliteSnap.byteLength)

            val gsbReceipt = container.recoveryGuard.createPassphraseEncryptedGsbackup(
                dbHelper = container.ledgerDbHelper,
                passphrase = pass,
            )
            assertTrue(gsbReceipt.encrypted)
            assertEquals(SyncCrypto.sha256Hex(gsbReceipt.file.readBytes()), gsbReceipt.sha256Hex)

            val restoredState = container.recoveryGuard.restoreFromGsbackupFile(
                archiveFile = gsbReceipt.file,
                passphrase = pass,
                beforeReplace = { container.ledgerDbHelper.close() },
            )
            assertTrue(restoredState is VaultBootState.HealthyExisting)
            assertEquals(1, (restoredState as VaultBootState.HealthyExisting).accountCount)
        } finally {
            tmpDir.deleteRecursively()
        }
    }

    // -------------------------------------------------------------------------
    // Deferred P2 #8: focusBrokerOrders while isBusy == true queues refresh until idle
    // -------------------------------------------------------------------------
    @Test
    fun focusBrokerOrdersWhileBusyQueuesRefreshUntilIdleInsteadOfDiscarding(): Unit = runBlocking {
        val authStarted = CountDownLatch(1)
        val allowAuthFinish = CountDownLatch(1)
        val ordersHits = AtomicInteger(0)

        val server = MockWebServer()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val path = request.path.orEmpty()
                return when {
                    path == "/v1/api/iserver/auth/status" -> {
                        authStarted.countDown()
                        allowAuthFinish.await(5, TimeUnit.SECONDS)
                        MockResponse().setResponseCode(200)
                            .setBody("""{"authenticated":true,"competing":false,"connected":true}""")
                    }
                    path == "/v1/api/tickle" -> MockResponse().setResponseCode(200).setBody("""{"session":"ok"}""")
                    path == "/v1/api/portfolio/accounts" -> MockResponse().setResponseCode(200)
                        .setBody("""[{"accountId":"U1234567","currency":"USD","desc":"IBKR Main"}]""")
                    path == "/v1/api/portfolio/U1234567/summary" -> MockResponse().setResponseCode(200)
                        .setBody("""{"totalcashvalue":{"amount":1000.0,"currency":"USD"},"netliquidation":{"amount":5000.0,"currency":"USD"}}""")
                    path.startsWith("/v1/api/portfolio/U1234567/positions/") -> MockResponse().setResponseCode(200).setBody("[]")
                    path == "/v1/api/iserver/accounts" -> MockResponse().setResponseCode(200)
                        .setBody("""{"accounts":["U1234567"],"selectedAccount":"U1234567"}""")
                    path == "/v1/api/iserver/account" -> MockResponse().setResponseCode(200).setBody("""{"set":true}""")
                    path == "/v1/api/iserver/account/orders" -> {
                        ordersHits.incrementAndGet()
                        MockResponse().setResponseCode(200).setBody(
                            """{"orders":[{"orderId":"90077777","acct":"U1234567","ticker":"NVDA","conid":4815747,"secType":"STK","side":"BUY","orderType":"LMT","status":"Submitted","totalSize":2,"filledQuantity":0}]}""",
                        )
                    }
                    path.startsWith("/v1/api/iserver/account/trades") -> MockResponse().setResponseCode(200).setBody("[]")
                    else -> MockResponse().setResponseCode(200).setBody("{}")
                }
            }
        }
        server.start()
        try {
            val baseRoot = server.url("").toString().trimEnd('/')
            context.getSharedPreferences("gildstep_ibkr_live_secrets", Context.MODE_PRIVATE).edit(commit = true) { clear() }
            val cipher = InMemorySecretCipher()
            val ibkr = AndroidIbkrLiveClient(
                context = context,
                secretCipher = cipher,
                oauthBaseUrl = "$baseRoot/v1/api",
                oauthTokenUrl = "$baseRoot/oauth2/api/v1/token",
                policyOptions = PolicyValidationOptions(allowLoopbackForTest = true),
                allowUnverifiedOAuth2ForTest = true,
            )
            ibkr.saveConfig(
                IbkrLiveConfig(
                    mode = IbkrLiveConnectionMode.CLIENT_PORTAL_GATEWAY,
                    gatewayBaseUrl = baseRoot,
                    accountId = "U1234567",
                ),
            )
            val container = newContainer("b3_p2_8", ibkrOverride = ibkr)
            container.ledgerDbHelper.writableDatabase
            container.preferencesRepo.load()

            val vm = BrokerConnectViewModel(container)
            waitUntil { vm.uiState.value.ibkrLiveConfigLoaded && vm.uiState.value.ibkrLiveStatus.connected }

            // Start a busy operation and pause it deterministically mid-flight
            vm.testIbkrLiveConnection()
            assertTrue("Expected auth check to start", authStarted.await(5, TimeUnit.SECONDS))
            waitUntil { vm.uiState.value.isBusy }
            assertTrue(vm.uiState.value.isBusy)

            // User clicks legacy brokerless pending-check chooser, then picks IBKR WHILE isBusy == true
            vm.focusBrokerOrders("")
            assertTrue(vm.uiState.value.legacyPendingBrokerChoiceRequired)
            vm.focusBrokerOrders("IBKR")
            assertEquals(BrokerConnectTab.IBKR_FLEX, vm.uiState.value.activeTab)
            assertFalse(vm.uiState.value.legacyPendingBrokerChoiceRequired)
            assertEquals("Queued refresh must wait until busy clears", 0, ordersHits.get())

            // Release the in-flight busy operation; queued IBKR orders refresh MUST run automatically!
            allowAuthFinish.countDown()
            waitUntil { ordersHits.get() >= 1 && !vm.uiState.value.isBusy && vm.uiState.value.ibkrLiveWorkingOrders.isNotEmpty() }

            assertEquals(1, ordersHits.get())
            assertEquals("90077777", vm.uiState.value.ibkrLiveWorkingOrders.single().orderId)
            assertFalse(vm.uiState.value.isBusy)
        } finally {
            allowAuthFinish.countDown()
            runCatching { server.shutdown() }
        }
    }

    // -------------------------------------------------------------------------
    // Deferred P2 #11: directDeliveryScopeKey includes serverDeviceId
    // -------------------------------------------------------------------------
    @Test
    fun directDeliveryScopeKeyIsolatesDifferentHostsSharingSameEndpointIp(): Unit = runBlocking {
        val container = newContainer("b3_p2_11")
        container.ledgerDbHelper.writableDatabase
        val ledgerId = container.ledgerRepo.initializeFreshVaultIdentity()
        val localDevId = container.getOrCreateLocalDeviceIdentity().deviceId
        container.accountRepo.createAccount("LAN Scope Acct", AccountType.BROKER, "USD")

        val sharedEndpoint = "http://192.168.1.50:19455"
        val hostAId = "device-host-a-1111"
        val hostBId = "device-host-b-2222"

        val scopeA = DirectHttpTransport.directDeliveryScopeKey(ledgerId, "lan", sharedEndpoint, hostAId)
        val scopeB = DirectHttpTransport.directDeliveryScopeKey(ledgerId, "lan", sharedEndpoint, hostBId)
        assertNotEquals("Same IP with different serverDeviceId must use distinct delivery scope keys", scopeA, scopeB)

        // Trailing slash normalization remains consistent for the same serverDeviceId
        assertEquals(
            scopeA,
            DirectHttpTransport.directDeliveryScopeKey(ledgerId, "lan", "$sharedEndpoint/", hostAId),
        )

        // Mark all local ops delivered to Host A on sharedEndpoint
        val vec = container.operationStore.computeContiguousVersionVector(onlyApplied = true)
        container.operationStore.recordDirectVectorAndAckOutbox(scopeA, ledgerId, vec)
        assertTrue(container.operationStore.hasDeliveryScope(scopeA))
        assertEquals(0, container.operationStore.listUndelivered(scopeA, ledgerId, localDevId).size)

        // Host B on the EXACT same IP MUST NOT reuse Host A's delivery progress!
        assertFalse(container.operationStore.hasDeliveryScope(scopeB))
        assertTrue(container.operationStore.listUndelivered(scopeB, ledgerId, localDevId).isNotEmpty())

        // Verify SyncViewModel destinationProgress binds to Host B's serverDeviceId (reports null/unsynced, not 0!)
        val now = Instant.now().toString()
        container.syncStateRepo.upsertTrustedDevice(
            TrustedDeviceRecord(
                deviceId = hostBId,
                ledgerId = ledgerId,
                displayName = "Desktop Host B",
                platform = "windows",
                ed25519PublicKeyB64 = "pub-host-b",
                x25519PublicKeyB64 = "x-host-b",
                status = "active",
                pairedAt = now,
            ),
        )
        container.syncStateRepo.upsertTransportConfig(
            SyncTransportConfigRecord(
                transportId = "lan",
                enabled = true,
                configJson = """{"endpointUrl":"$sharedEndpoint","serverDeviceId":"$hostBId","peerEd25519PubB64":"pub-host-b"}""",
                lastSyncAt = null,
                lastStatus = "paired",
                updatedAt = now,
            ),
        )
        val syncVm = SyncViewModel(container)
        waitUntil { !syncVm.uiState.value.isLoading && syncVm.uiState.value.destinationProgress.isNotEmpty() }
        val hostBProgress = syncVm.uiState.value.destinationProgress.single { it.transportId == "lan" }
        assertNull("Host B on same IP must show unknown/null pending count instead of Host A's 0", hostBProgress.pendingUploadCount)
        assertEquals("paired", hostBProgress.status)
    }

    // -------------------------------------------------------------------------
    // Deferred P2 #12: recordTransportStatus bound to target identity
    // -------------------------------------------------------------------------
    @Test
    fun reconfiguringTransportTargetNeverShowsStaleStatusOrErrorFromPreviousTarget(): Unit = runBlocking {
        val server = MockWebServer()
        server.start()
        try {
            val container = newContainer("b3_p2_12")
            container.ledgerDbHelper.writableDatabase
            val ledgerId = container.ledgerRepo.initializeFreshVaultIdentity()
            val localIdentity = container.getOrCreateLocalDeviceIdentity()
            val keyManager = container.getOrInitializeVaultKeyManager(ledgerId)
            val now = Instant.now().toString()

            val hostAUrl = server.url("").toString().trimEnd('/')
            val hostAKeys = SyncCrypto.generateDeviceIdentityKeys()
            val hostAPub = SyncCrypto.b64Encode(hostAKeys.ed25519PublicKeyRaw)
            val hostBKeys = SyncCrypto.generateDeviceIdentityKeys()
            val hostBPub = SyncCrypto.b64Encode(hostBKeys.ed25519PublicKeyRaw)

            container.syncStateRepo.upsertTrustedDevice(
                TrustedDeviceRecord(
                    deviceId = hostAKeys.deviceId,
                    ledgerId = ledgerId,
                    displayName = "Host A",
                    platform = "windows",
                    ed25519PublicKeyB64 = hostAPub,
                    x25519PublicKeyB64 = SyncCrypto.b64Encode(hostAKeys.x25519PublicKeyRaw),
                    status = "active",
                    pairedAt = now,
                ),
            )
            container.syncStateRepo.upsertTrustedDevice(
                TrustedDeviceRecord(
                    deviceId = hostBKeys.deviceId,
                    ledgerId = ledgerId,
                    displayName = "Host B",
                    platform = "windows",
                    ed25519PublicKeyB64 = hostBPub,
                    x25519PublicKeyB64 = SyncCrypto.b64Encode(hostBKeys.x25519PublicKeyRaw),
                    status = "active",
                    pairedAt = now,
                ),
            )

            // 1. Configure LAN for Host A and queue a sync targeting Host A behind executionMutex
            val cfgA = SyncTransportConfigRecord(
                transportId = "lan",
                enabled = true,
                configJson = """{"endpointUrl":"$hostAUrl","serverDeviceId":"${hostAKeys.deviceId}","peerEd25519PubB64":"$hostAPub"}""",
                lastSyncAt = null,
                lastStatus = "paired",
                lastErrorCode = null,
                updatedAt = now,
            )
            container.syncStateRepo.upsertTransportConfig(cfgA)

            val coordinator = container.createSyncCoordinator(ledgerId)
            val transportA = DirectHttpTransport(
                id = "lan",
                policy = NetworkPolicyId.LOCAL_LAN_POLICY,
                rawBaseUrl = hostAUrl,
                peerServerEd25519PublicKeyB64 = hostAPub,
                expectedServerDeviceId = hostAKeys.deviceId,
                validationOptions = PolicyValidationOptions(allowLoopbackForTest = true),
            )

            coordinator.executionMutex.lock()
            val queuedHostA = async(Dispatchers.IO) {
                coordinator.syncWithTransport(transportA, localIdentity, keyManager)
            }
            withContext(Dispatchers.IO) { delay(50) }

            // Reconfigure LAN to Host B (even on the SAME endpoint URL, with Host B's deviceId/key!)
            val cfgB = SyncTransportConfigRecord(
                transportId = "lan",
                enabled = true,
                configJson = """{"endpointUrl":"$hostAUrl","serverDeviceId":"${hostBKeys.deviceId}","peerEd25519PubB64":"$hostBPub"}""",
                lastSyncAt = null,
                lastStatus = "paired",
                lastErrorCode = null,
                updatedAt = Instant.now().toString(),
            )
            container.syncStateRepo.upsertTransportConfig(cfgB)
            coordinator.executionMutex.unlock()

            val summaryA = queuedHostA.await()
            assertFalse(summaryA.succeeded)
            assertEquals("AUTH_REVOKED", summaryA.errorCode)
            assertEquals(0, server.requestCount)

            // Host B MUST keep its clean "paired" state — Host A's AUTH_REVOKED must NOT overwrite Host B!
            val storedB = container.syncStateRepo.listTransportConfigs().single { it.transportId == "lan" }
            assertEquals("paired", storedB.lastStatus)
            assertNull(storedB.lastErrorCode)
            assertNull(storedB.lastSyncAt)

            // 2. Late recordTransportStatus for Host A (both error & success) is discarded, while Host B's succeeds
            val scopeA = SyncStateRepository.directTargetScopeKey("lan", hostAUrl, hostAKeys.deviceId, hostAPub)
            val scopeB = SyncStateRepository.directTargetScopeKey("lan", hostAUrl, hostBKeys.deviceId, hostBPub)
            assertFalse(
                container.syncStateRepo.recordTransportStatus(
                    transportId = "lan",
                    success = false,
                    errorCode = "NETWORK_ERROR",
                    timestampUtc = "2026-12-20T07:30:00Z",
                    expectedTargetScopeKey = scopeA,
                ),
            )
            assertTrue(
                container.syncStateRepo.recordTransportStatus(
                    transportId = "lan",
                    success = true,
                    errorCode = null,
                    timestampUtc = "2026-12-20T07:31:00Z",
                    expectedTargetScopeKey = scopeB,
                ),
            )
            val afterB = container.syncStateRepo.listTransportConfigs().single { it.transportId == "lan" }
            assertEquals("ok", afterB.lastStatus)
            assertEquals("2026-12-20T07:31:00Z", afterB.lastSyncAt)

            // 3. Reconfiguring WebDAV/SAF target also clears stale status and rejects old target scope writes
            container.syncStateRepo.upsertTransportConfig(
                SyncTransportConfigRecord(
                    transportId = "webdav",
                    enabled = true,
                    configJson = """{"baseUrl":"https://nas-a.example.com/dav","username":"alice","credentialBindingKey":"https|nas-a.example.com|443|alice|/dav"}""",
                    lastSyncAt = null,
                    lastStatus = "error",
                    lastErrorCode = "AUTH_REQUIRED",
                    updatedAt = now,
                ),
            )
            val prevDav = container.syncStateRepo.listTransportConfigs().single { it.transportId == "webdav" }
            // Reconfigure to nas-b without manually wiping old status -> stale error cleared!
            container.syncStateRepo.upsertTransportConfig(
                prevDav.copy(
                    configJson = """{"baseUrl":"https://nas-b.example.com/dav","username":"bob","credentialBindingKey":"https|nas-b.example.com|443|bob|/dav"}""",
                ),
            )
            val newDav = container.syncStateRepo.listTransportConfigs().single { it.transportId == "webdav" }
            assertEquals("idle", newDav.lastStatus)
            assertNull(newDav.lastErrorCode)
            assertFalse(
                container.syncStateRepo.recordTransportStatus(
                    transportId = "webdav",
                    success = false,
                    errorCode = "SERVER_ERROR",
                    timestampUtc = "2026-12-20T07:35:00Z",
                    expectedTargetScopeKey = SyncStateRepository.webDavTargetScopeKey("https|nas-a.example.com|443|alice|/dav"),
                ),
            )
            assertEquals("idle", container.syncStateRepo.listTransportConfigs().single { it.transportId == "webdav" }.lastStatus)
        } finally {
            runCatching { server.shutdown() }
        }
    }
}
