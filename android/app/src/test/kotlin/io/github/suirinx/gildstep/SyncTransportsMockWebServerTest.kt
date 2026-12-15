package io.github.suirinx.gildstep

import io.github.suirinx.gildstep.crypto.InMemorySecretCipher
import io.github.suirinx.gildstep.crypto.MobileSyncCrypto
import io.github.suirinx.gildstep.model.AppMode
import io.github.suirinx.gildstep.model.MobileDraftEntryPayload
import io.github.suirinx.gildstep.model.MobileDraftPayloadV1
import io.github.suirinx.gildstep.model.MobileSyncConstants
import io.github.suirinx.gildstep.model.PairingConfig
import io.github.suirinx.gildstep.model.SyncState
import io.github.suirinx.gildstep.storage.LocalVaultStore
import io.github.suirinx.gildstep.sync.LanSyncTransport
import io.github.suirinx.gildstep.sync.PullProjectionResult
import io.github.suirinx.gildstep.sync.SyncTransportErrorCode
import io.github.suirinx.gildstep.sync.SyncTransportException
import io.github.suirinx.gildstep.sync.WebDavSyncTransport
import io.github.suirinx.gildstep.sync.isAllowedLanHost
import io.github.suirinx.gildstep.viewmodel.CreateTransactionDraftInput
import io.github.suirinx.gildstep.viewmodel.GildstepViewModel
import io.github.suirinx.gildstep.viewmodel.SyncTransportFactory
import java.io.File
import java.nio.file.Files
import java.util.Base64
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okio.Buffer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

class SyncTransportsMockWebServerTest {

    private val json = Json { ignoreUnknownKeys = true }

    private data class GoldenFixture(
        val passphrase: String,
        val manifestJson: String,
        val frameBytes: ByteArray,
        val frameSha256: String,
        val latestFile: String,
    )

    private fun loadGoldenFixture(): GoldenFixture {
        var dir: File? = File(System.getProperty("user.dir") ?: ".").absoluteFile
        var target: File? = null
        repeat(6) {
            val candidate = File(dir, "docs/mobile-crypto-golden-vectors.json")
            if (candidate.isFile) {
                target = candidate
                return@repeat
            }
            dir = dir?.parentFile
        }
        val root = json.parseToJsonElement(target!!.readText(Charsets.UTF_8)).jsonObject
        val hfproj = root["hfproj"]!!.jsonObject
        val manifestObj = hfproj["manifest"]!!.jsonObject
        return GoldenFixture(
            passphrase = hfproj["passphrase"]!!.jsonPrimitive.content,
            manifestJson = manifestObj.toString(),
            frameBytes = Base64.getDecoder().decode(hfproj["frameBase64"]!!.jsonPrimitive.content),
            frameSha256 = hfproj["frameSha256"]!!.jsonPrimitive.content,
            latestFile = manifestObj["latestFile"]!!.jsonPrimitive.content,
        )
    }

    @Test
    fun lanHostPolicyBlocksLinkLocalAndPublicHosts() {
        assertTrue(isAllowedLanHost("127.0.0.1"))
        assertTrue(isAllowedLanHost("localhost"))
        assertTrue(isAllowedLanHost("::1"))
        assertTrue(isAllowedLanHost("10.0.0.5"))
        assertTrue(isAllowedLanHost("192.168.1.50"))
        assertTrue(isAllowedLanHost("172.16.0.1"))
        assertTrue(isAllowedLanHost("172.31.255.254"))

        // Link-local SSRF addresses MUST be rejected
        assertFalse(isAllowedLanHost("169.254.169.254"))
        assertFalse(isAllowedLanHost("169.254.0.1"))
        assertFalse(isAllowedLanHost("fe80::1"))
        assertFalse(isAllowedLanHost("[fe80::abcd]"))

        // Public hosts MUST be rejected
        assertFalse(isAllowedLanHost("172.15.0.1"))
        assertFalse(isAllowedLanHost("172.32.0.1"))
        assertFalse(isAllowedLanHost("8.8.8.8"))
        assertFalse(isAllowedLanHost("dav.example.com"))
    }

    @Test
    fun webdavBlocksInsecurePublicHttpAndLinkLocalSsrf() {
        // Public HTTP rejected even when allowLocalHttpWebdav=true
        assertTransportError(SyncTransportErrorCode.INSECURE_TRANSPORT) {
            WebDavSyncTransport(
                config = PairingConfig.WebDav(
                    deviceName = "Desktop-7F3A",
                    webdavOrigin = "http://dav.example.com",
                    allowLocalHttpWebdav = true,
                ),
                password = "secret",
            )
        }
        // Local HTTP rejected when allowLocalHttpWebdav=false
        assertTransportError(SyncTransportErrorCode.INSECURE_TRANSPORT) {
            WebDavSyncTransport(
                config = PairingConfig.WebDav(
                    deviceName = "Desktop-7F3A",
                    webdavOrigin = "http://192.168.1.10:5005",
                    allowLocalHttpWebdav = false,
                ),
                password = "secret",
            )
        }
        // Link-local 169.254.169.254 rejected on BOTH http and https
        assertTransportError(SyncTransportErrorCode.LINK_LOCAL_BLOCKED) {
            WebDavSyncTransport(
                config = PairingConfig.WebDav(
                    deviceName = "Desktop-7F3A",
                    webdavOrigin = "https://169.254.169.254",
                    allowLocalHttpWebdav = true,
                ),
                password = "secret",
            )
        }
        assertTransportError(SyncTransportErrorCode.LINK_LOCAL_BLOCKED) {
            LanSyncTransport(
                config = PairingConfig.Lan(
                    deviceName = "Desktop-7F3A",
                    lanUrl = "http://169.254.169.254:19455",
                ),
                lanToken = "aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789",
            )
        }
    }

    @Test
    fun webdavPullSupports304ConflictCheckRedirectBlockAnd412DraftRetry() = runTest {
        val fixture = loadGoldenFixture()
        val server = MockWebServer()
        server.start()
        try {
            val origin = "http://127.0.0.1:${server.port}"
            val transport = WebDavSyncTransport(
                config = PairingConfig.WebDav(
                    deviceName = "Desktop-7F3A",
                    webdavOrigin = origin,
                    webdavBasePath = "/dav",
                    webdavRemoteDir = "Gildstep-Sync",
                    allowLocalHttpWebdav = true,
                    username = "alice",
                ),
                password = "dav-password",
            )

            // 1. Initial pull: manifest + .gsproj
            server.enqueue(
                MockResponse()
                    .setResponseCode(200)
                    .addHeader("ETag", "\"etag-r8\"")
                    .setBody(fixture.manifestJson),
            )
            server.enqueue(
                MockResponse()
                    .setResponseCode(200)
                    .setBody(Buffer().write(fixture.frameBytes)),
            )

            val firstPull = transport.pullProjection(
                passphrase = fixture.passphrase,
                lastLoadedRevision = 0L,
                lastLoadedSha256 = null,
                lastEtag = null,
            ) as PullProjectionResult.Updated

            assertEquals(8L, firstPull.manifest.revision)
            assertEquals("\"etag-r8\"", firstPull.etag)
            assertEquals(125_000_000L, firstPull.decoded.payload.overview.netWorthBaseMinor)

            val reqManifest = server.takeRequest()
            assertEquals("/dav/Gildstep-Sync/mobile/projection-manifest.json", reqManifest.path)
            assertTrue(reqManifest.getHeader("Authorization")!!.startsWith("Basic "))
            val reqProj = server.takeRequest()
            assertEquals("/dav/Gildstep-Sync/mobile/${fixture.latestFile}", reqProj.path)

            // 2. Conditional 304 Not Modified with If-None-Match
            server.enqueue(
                MockResponse()
                    .setResponseCode(304)
                    .addHeader("ETag", "\"etag-r8\""),
            )
            val secondPull = transport.pullProjection(
                passphrase = fixture.passphrase,
                lastLoadedRevision = 8L,
                lastLoadedSha256 = fixture.frameSha256,
                lastEtag = "\"etag-r8\"",
            )
            assertTrue(secondPull is PullProjectionResult.NotModified)
            val req304 = server.takeRequest()
            assertEquals("\"etag-r8\"", req304.getHeader("If-None-Match"))

            // 3. Same-revision hash divergence conflict guard
            server.enqueue(
                MockResponse()
                    .setResponseCode(200)
                    .addHeader("ETag", "\"etag-r8-fork\"")
                    .setBody(fixture.manifestJson),
            )
            val conflictPull = transport.pullProjection(
                passphrase = fixture.passphrase,
                lastLoadedRevision = 8L,
                lastLoadedSha256 = "f".repeat(64),
                lastEtag = null,
            )
            assertTrue(conflictPull is PullProjectionResult.RevisionHashConflict)
            server.takeRequest()

            // 4. Redirect strictly blocked (302 never followed)
            server.enqueue(
                MockResponse()
                    .setResponseCode(302)
                    .addHeader("Location", "https://evil.example.com/steal"),
            )
            try {
                transport.pullProjection(fixture.passphrase, 0L, null, null)
                fail("Expected REDIRECT_BLOCKED")
            } catch (e: SyncTransportException) {
                assertEquals(SyncTransportErrorCode.REDIRECT_BLOCKED, e.code)
            }
            server.takeRequest()

            // 5. Write-once PUT with If-None-Match: * and 412 retry bumping seq + fresh salt/IV
            server.enqueue(MockResponse().setResponseCode(405)) // MKCOL inbox already exists
            server.enqueue(MockResponse().setResponseCode(412)) // seq=7 collided
            server.enqueue(MockResponse().setResponseCode(201)) // seq=8 created!

            val draft = sampleDraftPayload()
            val pushed = transport.pushDraft(draft, initialSeq = 7, passphrase = fixture.passphrase)
            assertEquals(8, pushed.finalSeq)

            val mkcolReq = server.takeRequest()
            assertEquals("MKCOL", mkcolReq.method)
            assertEquals("/dav/Gildstep-Sync/inbox/", mkcolReq.path)

            val putAttempt1 = server.takeRequest()
            val putAttempt2 = server.takeRequest()
            assertEquals("PUT", putAttempt1.method)
            assertEquals("*", putAttempt1.getHeader("If-None-Match"))
            assertEquals("*", putAttempt2.getHeader("If-None-Match"))
            assertTrue(putAttempt1.path!!.contains("-00000007-"))
            assertTrue(putAttempt2.path!!.contains("-00000008-"))

            val body1 = putAttempt1.body.readByteArray()
            val body2 = putAttempt2.body.readByteArray()
            assertNotEquals(
                "412 retry MUST re-encrypt with fresh salt/IV",
                MobileSyncCrypto.sha256Hex(body1),
                MobileSyncCrypto.sha256Hex(body2),
            )
            val dec2 = MobileSyncCrypto.decodeHfDraft(body2, fixture.passphrase)
            assertEquals(8, dec2.header.seq)
            assertEquals(draft.draftId, dec2.payload.draftId)
        } finally {
            server.shutdown()
        }
    }

    @Test
    fun lanSyncTransportBearerAuthPull304AndInboxDraftPost() = runTest {
        val fixture = loadGoldenFixture()
        val token = "LanSessionToken_0123456789abcdefghijklmnopqrstuvwxyz"
        val server = MockWebServer()
        server.start()
        try {
            val lanUrl = "http://127.0.0.1:${server.port}"
            val transport = LanSyncTransport(
                config = PairingConfig.Lan(
                    deviceName = "Desktop-7F3A",
                    lanUrl = lanUrl,
                ),
                lanToken = token,
            )

            // 1. Pull manifest + latest projection
            server.enqueue(
                MockResponse()
                    .setResponseCode(200)
                    .addHeader("ETag", "\"lan-r8\"")
                    .setBody(fixture.manifestJson),
            )
            server.enqueue(
                MockResponse()
                    .setResponseCode(200)
                    .addHeader("ETag", "\"lan-r8\"")
                    .addHeader("X-Gildstep-FileName", fixture.latestFile)
                    .addHeader("X-Gildstep-Sha256", fixture.frameSha256)
                    .setBody(Buffer().write(fixture.frameBytes)),
            )

            val pull = transport.pullProjection(fixture.passphrase, 0L, null, null) as PullProjectionResult.Updated
            assertEquals(8L, pull.manifest.revision)
            assertEquals("\"lan-r8\"", pull.etag)
            assertEquals(125_000_000L, pull.decoded.payload.overview.netWorthBaseMinor)

            val r1 = server.takeRequest()
            assertEquals("/api/v1/projection/manifest", r1.path)
            assertEquals("Bearer $token", r1.getHeader("Authorization"))
            val r2 = server.takeRequest()
            assertEquals("/api/v1/projection/latest", r2.path)
            assertEquals("Bearer $token", r2.getHeader("Authorization"))

            // 2. Conditional 304 Not Modified
            server.enqueue(MockResponse().setResponseCode(304).addHeader("ETag", "\"lan-r8\""))
            val notMod = transport.pullProjection(fixture.passphrase, 8L, fixture.frameSha256, "\"lan-r8\"")
            assertTrue(notMod is PullProjectionResult.NotModified)
            val r3 = server.takeRequest()
            assertEquals("\"lan-r8\"", r3.getHeader("If-None-Match"))

            // 3. Unauthorized 401
            server.enqueue(MockResponse().setResponseCode(401).setBody("""{"error":"UNAUTHORIZED"}"""))
            try {
                transport.pullProjection(fixture.passphrase, 0L, null, null)
                fail("Expected UNAUTHORIZED")
            } catch (e: SyncTransportException) {
                assertEquals(SyncTransportErrorCode.UNAUTHORIZED, e.code)
            }
            server.takeRequest()

            // 4. POST /api/v1/inbox/draft matching exact lanSyncService.ts wire contract
            val draft = sampleDraftPayload()
            server.enqueue(
                MockResponse()
                    .setResponseCode(201)
                    .setBody("""{"status":"queued_for_human_review","alreadyExists":false,"pendingReviewCount":1}"""),
            )
            val pushed = transport.pushDraft(draft, initialSeq = 3, passphrase = fixture.passphrase)
            assertEquals(3, pushed.finalSeq)
            assertFalse(pushed.alreadyExists)

            val postReq = server.takeRequest()
            assertEquals("POST", postReq.method)
            assertEquals("/api/v1/inbox/draft", postReq.path)
            assertEquals("Bearer $token", postReq.getHeader("Authorization"))
            assertEquals(pushed.encoded.fileName, postReq.getHeader("X-Gildstep-Draft-Filename"))

            val postedBytes = postReq.body.readByteArray()
            val decoded = MobileSyncCrypto.decodeHfDraft(postedBytes, fixture.passphrase)
            assertEquals(draft.draftId, decoded.payload.draftId)
            assertEquals(3, decoded.header.seq)
        } finally {
            server.shutdown()
        }
    }

    @Test
    fun viewModelEndToEndPairingDraftPushAndProjectionPull() = runTest {
        val fixture = loadGoldenFixture()
        val token = "LanSessionToken_EndToEnd_0123456789abcdef"
        val tempDir = Files.createTempDirectory("gildstep-vm-test").toFile()
        val server = MockWebServer()
        server.start()
        try {
            val vaultStore = LocalVaultStore(tempDir, InMemorySecretCipher())
            val factory = SyncTransportFactory { cfg, secrets ->
                when (cfg) {
                    is PairingConfig.Lan -> LanSyncTransport(cfg, secrets.lanToken!!)
                    is PairingConfig.WebDav -> WebDavSyncTransport(cfg, secrets.webdavPassword)
                    is PairingConfig.Folder -> null
                }
            }
            val vm = GildstepViewModel(vaultStore, factory)
            assertEquals(AppMode.DEMO, vm.uiState.value.mode)
            assertTrue(vm.uiState.value.privacyMasked)

            // Pair via LAN QR URI
            val lanUri = "gildstep://pair/v1?channel=lan" +
                "&lanUrl=http%3A%2F%2F127.0.0.1%3A${server.port}" +
                "&lanToken=$token&v=1&app=${MobileSyncConstants.MOBILE_CRYPTO_APP_ID}" +
                "&dn=Desktop-7F3A&cs=${MobileSyncConstants.MOBILE_CRYPTO_SPEC_LABEL}"
            assertTrue(vm.applyPairingUri(lanUri).isSuccess)
            assertEquals(AppMode.REAL, vm.uiState.value.mode)
            assertTrue(vm.uiState.value.hasLanTokenSaved)

            // Save passphrase
            assertTrue(vm.savePassphraseAndCredentials(passphrase = fixture.passphrase).isSuccess)
            assertTrue(vm.uiState.value.hasPassphraseSaved)

            // Queue a real transaction draft
            val draftRes = vm.createTransactionDraft(
                CreateTransactionDraftInput(
                    eventDate = "2026-12-15",
                    eventType = "BUY",
                    currency = "CNY",
                    amountMinor = 400_000L,
                    symbol = "510300",
                    market = "CN_ETF",
                    quantityScaled = 100_000_000_000L,
                    unitPriceScaled = 400_000_000L,
                    feeMinor = 100L,
                ),
            )
            assertTrue(draftRes.isSuccess)
            assertEquals(1, vm.uiState.value.pendingDrafts.size)

            // Mock LAN server responses: POST draft -> GET manifest -> GET latest .gsproj
            server.enqueue(
                MockResponse()
                    .setResponseCode(201)
                    .setBody("""{"status":"queued_for_human_review","alreadyExists":false,"pendingReviewCount":1}"""),
            )
            server.enqueue(
                MockResponse()
                    .setResponseCode(200)
                    .addHeader("ETag", "\"lan-vm-r8\"")
                    .setBody(fixture.manifestJson),
            )
            server.enqueue(
                MockResponse()
                    .setResponseCode(200)
                    .addHeader("ETag", "\"lan-vm-r8\"")
                    .addHeader("X-Gildstep-Sha256", fixture.frameSha256)
                    .setBody(Buffer().write(fixture.frameBytes)),
            )

            val syncResult = vm.syncNowSuspend()
            assertTrue("Expected UpToDate, got $syncResult", syncResult is SyncState.UpToDate)
            val upToDate = syncResult as SyncState.UpToDate
            assertEquals(8L, upToDate.revision)
            assertEquals(1, upToDate.uploadedDraftCount)
            assertTrue(vm.uiState.value.hasRealProjectionCached)
            assertEquals(8L, vm.uiState.value.lastLoadedRevision)
        } finally {
            server.shutdown()
            tempDir.deleteRecursively()
        }
    }

    private fun sampleDraftPayload(): MobileDraftPayloadV1 = MobileDraftPayloadV1(
        draftId = "99999999-2222-4333-8444-555555555555",
        idempotencyKey = "mob-idem-test-0001",
        deviceId = "dev-android-12345678",
        createdAt = "2026-12-15T11:00:00.000Z",
        baseLedgerRevision = 8L,
        draftKind = "transaction_draft",
        payload = MobileDraftEntryPayload(
            eventDate = "2026-12-15",
            currency = "CNY",
            amountMinor = 400_000L,
            eventType = "BUY",
            symbol = "510300",
            market = "CN_ETF",
            quantityScaled = 100_000_000_000L,
            unitPriceScaled = 400_000_000L,
            feeMinor = 120L,
            taxMinor = 0L,
            note = "MockWebServer sync test",
        ),
    )

    private fun assertTransportError(expected: SyncTransportErrorCode, block: () -> Unit) {
        try {
            block()
            fail("Expected SyncTransportException($expected)")
        } catch (e: SyncTransportException) {
            assertEquals("Unexpected transport error: ${e.message}", expected, e.code)
        }
    }
}
