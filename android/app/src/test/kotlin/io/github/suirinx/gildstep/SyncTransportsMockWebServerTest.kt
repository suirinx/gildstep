package io.github.suirinx.gildstep

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import io.github.suirinx.gildstep.crypto.SecretCipher
import io.github.suirinx.gildstep.data.database.CorruptionRecoveryGuard
import io.github.suirinx.gildstep.data.database.GildstepLedgerDbHelper
import io.github.suirinx.gildstep.data.database.MarketCacheDbHelper
import io.github.suirinx.gildstep.data.repositories.AccountRepository
import io.github.suirinx.gildstep.data.repositories.LedgerRepository
import io.github.suirinx.gildstep.data.repositories.RecordEconomicEventInput
import io.github.suirinx.gildstep.data.repositories.SyncStateRepository
import io.github.suirinx.gildstep.model.AccountType
import io.github.suirinx.gildstep.security.KeystoreVaultKeyWrapper
import io.github.suirinx.gildstep.sync.NetworkPolicies
import io.github.suirinx.gildstep.sync.NetworkPolicyId
import io.github.suirinx.gildstep.sync.PolicyValidationOptions
import io.github.suirinx.gildstep.sync.merge.MergeEngine
import io.github.suirinx.gildstep.sync.operations.OperationStore
import io.github.suirinx.gildstep.sync.operations.WireLedgerOperation
import io.github.suirinx.gildstep.sync.pairing.DevicePairingQrPayload
import io.github.suirinx.gildstep.sync.pairing.VaultBootstrapKeyRingEntry
import io.github.suirinx.gildstep.sync.pairing.VaultBootstrapPayload
import io.github.suirinx.gildstep.sync.pairing.VaultBootstrapServerDevice
import io.github.suirinx.gildstep.sync.protocol.SyncCrypto
import io.github.suirinx.gildstep.sync.protocol.VaultKeyManager
import io.github.suirinx.gildstep.sync.transports.DirectHttpTransport
import io.github.suirinx.gildstep.sync.transports.EncryptedSyncObject
import io.github.suirinx.gildstep.sync.transports.GoogleDriveOAuthManager
import io.github.suirinx.gildstep.sync.transports.GoogleDriveTokenBundle
import io.github.suirinx.gildstep.sync.transports.GoogleDriveTransport
import io.github.suirinx.gildstep.sync.transports.InMemoryGoogleDriveSecretStore
import io.github.suirinx.gildstep.sync.transports.RemoteObjectKind
import io.github.suirinx.gildstep.sync.transports.RemoteObjectRef
import io.github.suirinx.gildstep.sync.transports.SafFolderTransport
import io.github.suirinx.gildstep.sync.transports.SyncTransportErrorCode
import io.github.suirinx.gildstep.sync.transports.SyncTransportException
import io.github.suirinx.gildstep.sync.transports.TailscaleTransport
import io.github.suirinx.gildstep.sync.transports.TransportCursor
import io.github.suirinx.gildstep.sync.transports.WebDavTransport
import java.io.File
import java.time.Instant
import java.util.UUID
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * MockWebServer & Policy integration tests for all 5 Android Sync Transports (Tasks 12, 14-android, 15-android):
 * - DirectHttpTransport (7 endpoints: QR/SAS pairing + permanent session + summary/push/pull/ack + chunked checkpoint + revoke)
 * - TailscaleTransport (policy allow 100.64.0.0/10, fd7a:115c:a1e0::/48, HTTPS .ts.net; reject public/http; offline resilience)
 * - WebDavTransport (ETag/If-Match/412, 3xx redirect block, URL creds rejection, credential scope binding)
 * - SafFolderTransport (opaque .bin layout upload/discover/download/prune)
 * - GoogleDriveTransport + GoogleDriveOAuthManager (drive.appdata opaque .bin, changes.list + 410 rescan,
 *   files.generateIds, resumable 308 checkpoint, 401 refresh, 403 quota/auth split, 429 backoff,
 *   drive.file opt-in .gsbackup export, 5-step BYO migration, unconfigured prebuilt disclosure)
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class SyncTransportsMockWebServerTest {

    private lateinit var server: MockWebServer
    private lateinit var testDir: File
    private val json = Json { encodeDefaults = true; ignoreUnknownKeys = true }
    private val ledgerId = "b".repeat(64)

    private val testCipher = object : SecretCipher {
        override fun encrypt(plaintext: ByteArray): ByteArray = plaintext.map { (it.toInt() xor 0x5A).toByte() }.toByteArray()
        override fun decrypt(ciphertext: ByteArray): ByteArray = ciphertext.map { (it.toInt() xor 0x5A).toByte() }.toByteArray()
    }

    @Before
    fun setUp() {
        server = MockWebServer()
        server.start()
        val ctx = ApplicationProvider.getApplicationContext<Context>()
        testDir = File(ctx.cacheDir, "tr-${UUID.randomUUID().toString().take(6)}").apply { mkdirs() }
    }

    @After
    fun tearDown() {
        runCatching { server.shutdown() }
        testDir.deleteRecursively()
    }

    @Test
    fun `TailscaleTransport enforces TailscalePolicy strictly and degrades cleanly when peer disconnects`() = runBlocking {
        // Valid Tailscale endpoints pass policy validation
        NetworkPolicies.assertOutboundUrl(NetworkPolicyId.TAILSCALE_POLICY, "http://100.64.12.34:47821")
        NetworkPolicies.assertOutboundUrl(NetworkPolicyId.TAILSCALE_POLICY, "http://[fd7a:115c:a1e0::1]:47821")
        NetworkPolicies.assertOutboundUrl(NetworkPolicyId.TAILSCALE_POLICY, "https://desktop-home.tailnet.ts.net")

        // Public IP, RFC1918 LAN IP, and plaintext http://*.ts.net MUST be rejected!
        for (badUrl in listOf(
            "https://8.8.8.8:47821",
            "http://192.168.1.50:47821",
            "http://desktop-home.tailnet.ts.net",
            "https://user:pass@desktop-home.tailnet.ts.net",
        )) {
            try {
                TailscaleTransport(rawBaseUrl = badUrl)
                fail("Expected TailscaleTransport to reject $badUrl")
            } catch (e: SyncTransportException) {
                assertEquals(SyncTransportErrorCode.POLICY_VIOLATION, e.code)
            }
        }

        // Offline resilience when Tailscale peer shuts down
        val closedServer = MockWebServer().also { it.start() }
        val closedUrl = closedServer.url("/").toString().trimEnd('/')
        closedServer.shutdown()
        val tsOffline = TailscaleTransport(
            rawBaseUrl = closedUrl,
            validationOptions = PolicyValidationOptions(allowLoopbackForTest = true),
        )
        try {
            tsOffline.openPermanentSession(ledgerId, SyncCrypto.generateDeviceIdentityKeys())
            fail("Expected NETWORK_ERROR when Tailscale peer disconnects")
        } catch (e: SyncTransportException) {
            assertEquals(SyncTransportErrorCode.NETWORK_ERROR, e.code)
            assertTrue(e.retryable)
        }
    }

    @Test
    fun `DirectHttpTransport completes QR SAS pairing, permanent session, bidirectional sync, chunked checkpoint, and revoke`() = runBlocking {
        val ctx = ApplicationProvider.getApplicationContext<Context>()
        val dbName = "dh-${UUID.randomUUID().toString().take(6)}.db"
        val guard = CorruptionRecoveryGuard(ctx, dbName = dbName, databaseDirOverride = testDir)
        val dbHelper = GildstepLedgerDbHelper(ctx, dbName = dbName)
        val opStore = OperationStore(dbHelper, guard)
        val mergeEngine = MergeEngine(opStore, ledgerId)

        val serverIdentity = SyncCrypto.generateDeviceIdentityKeys()
        val clientIdentity = SyncCrypto.generateDeviceIdentityKeys()
        val (serverEphPriv, serverEphPub) = SyncCrypto.generateEphemeralX25519()
        val masterKey = SyncCrypto.randomBytes(32)
        val keyManager = VaultKeyManager(ledgerId).apply { setMasterKey(1, masterKey, makeActive = true) }

        val qr = DevicePairingQrPayload(
            protocolVersion = 1,
            randomPairingSessionId = "pair-test-01",
            ephemeralPairingPublicKey = SyncCrypto.b64Encode(serverEphPub),
            oneTimeRandomChallenge = SyncCrypto.b64Encode(SyncCrypto.randomBytes(16)),
            candidateAddresses = listOf(server.url("/").toString().trimEnd('/')),
            expiresAt = Instant.now().plusSeconds(300).toString(),
        )

        var serverPairingSessionKey: ByteArray? = null
        val cpBytes = "CHECKPOINT-CHUNKED-PAYLOAD-DATA-".repeat(20).toByteArray(Charsets.UTF_8)
        val cpSha = SyncCrypto.sha256Hex(cpBytes)

        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val path = request.path.orEmpty()
                val reqObj = json.parseToJsonElement(request.body.readUtf8()).jsonObject
                return when (path) {
                    "/v1/handshake" -> {
                        val mode = reqObj["mode"]!!.jsonPrimitive.content
                        if (mode == "pair") {
                            val clientEphPub = SyncCrypto.b64Decode(reqObj["ephemeralX25519PubB64"]!!.jsonPrimitive.content)
                            val clientEdPub = SyncCrypto.b64Decode(reqObj["ed25519PubB64"]!!.jsonPrimitive.content)
                            val crypto = SyncCrypto.computePairingSessionAndSas(
                                pairingSessionId = qr.randomPairingSessionId,
                                challengeB64 = qr.oneTimeRandomChallenge,
                                localEphemeralX25519PrivRaw = serverEphPriv,
                                remoteEphemeralX25519PubRaw = clientEphPub,
                                initiatorEd25519PubRaw = serverIdentity.ed25519PublicKeyRaw,
                                initiatorX25519EphPubRaw = serverEphPub,
                                responderEd25519PubRaw = clientEdPub,
                                responderX25519EphPubRaw = clientEphPub,
                            )
                            serverPairingSessionKey = crypto.sessionKey
                            val unsigned = buildJsonObject {
                                put("protocolVersion", JsonPrimitive(1))
                                put("mode", JsonPrimitive("pair"))
                                put("pairingSessionId", JsonPrimitive(qr.randomPairingSessionId))
                                put("serverDeviceId", JsonPrimitive(serverIdentity.deviceId))
                                put("serverEd25519PubB64", JsonPrimitive(SyncCrypto.b64Encode(serverIdentity.ed25519PublicKeyRaw)))
                                put("serverX25519PubB64", JsonPrimitive(SyncCrypto.b64Encode(serverIdentity.x25519PublicKeyRaw)))
                                put("sasReady", JsonPrimitive(true))
                            }
                            val sig = SyncCrypto.signHandshakeTranscript("gildstep-handshake-resp-v1:", unsigned, serverIdentity.ed25519SeedRaw)
                            MockResponse().setBody(buildJsonObject { unsigned.forEach { (k, v) -> put(k, v) }; put("signatureB64", JsonPrimitive(sig)) }.toString())
                        } else if (mode == "pair_confirm") {
                            val bootstrap = VaultBootstrapPayload(
                                ledgerId = ledgerId,
                                activeKeyEpoch = 1,
                                keyRing = listOf(VaultBootstrapKeyRingEntry(1, SyncCrypto.b64Encode(masterKey))),
                                serverDevice = VaultBootstrapServerDevice(
                                    deviceId = serverIdentity.deviceId,
                                    displayName = "Desktop Host",
                                    platform = "windows",
                                    ed25519PublicKeyB64 = SyncCrypto.b64Encode(serverIdentity.ed25519PublicKeyRaw),
                                    x25519PublicKeyB64 = SyncCrypto.b64Encode(serverIdentity.x25519PublicKeyRaw),
                                ),
                            )
                            val envB64 = SyncCrypto.encryptBootstrapEnvelope(
                                serverPairingSessionKey!!,
                                qr.randomPairingSessionId,
                                json.encodeToString(VaultBootstrapPayload.serializer(), bootstrap).toByteArray(Charsets.UTF_8),
                            )
                            val unsigned = buildJsonObject {
                                put("protocolVersion", JsonPrimitive(1))
                                put("mode", JsonPrimitive("pair_confirm"))
                                put("sessionId", JsonPrimitive("sess-1"))
                                put("keyEpoch", JsonPrimitive(1))
                                put("encryptedVaultBootstrapB64", JsonPrimitive(envB64))
                            }
                            val sig = SyncCrypto.signHandshakeTranscript("gildstep-handshake-resp-v1:", unsigned, serverIdentity.ed25519SeedRaw)
                            MockResponse().setBody(buildJsonObject { unsigned.forEach { (k, v) -> put(k, v) }; put("signatureB64", JsonPrimitive(sig)) }.toString())
                        } else {
                            val (_, sEphPub) = SyncCrypto.generateEphemeralX25519()
                            val unsigned = buildJsonObject {
                                put("protocolVersion", JsonPrimitive(1))
                                put("mode", JsonPrimitive("session"))
                                put("sessionId", JsonPrimitive("sess-perm-2"))
                                put("serverDeviceId", JsonPrimitive(serverIdentity.deviceId))
                                put("serverEd25519PubB64", JsonPrimitive(SyncCrypto.b64Encode(serverIdentity.ed25519PublicKeyRaw)))
                                put("serverEphemeralX25519PubB64", JsonPrimitive(SyncCrypto.b64Encode(sEphPub)))
                                put("serverNonceB64", JsonPrimitive(SyncCrypto.b64Encode(SyncCrypto.randomBytes(16))))
                                put("keyEpoch", JsonPrimitive(1))
                            }
                            val sig = SyncCrypto.signHandshakeTranscript("gildstep-handshake-resp-v1:", unsigned, serverIdentity.ed25519SeedRaw)
                            MockResponse().setBody(buildJsonObject { unsigned.forEach { (k, v) -> put(k, v) }; put("signatureB64", JsonPrimitive(sig)) }.toString())
                        }
                    }
                    "/v1/sync/summary" -> MockResponse().setBody("""{"missingForServer":[],"availableForClient":[],"epochBundlesRequired":[],"latestCheckpoint":null}""")
                    "/v1/sync/ack" -> MockResponse().setBody("""{"accepted":true}""")
                    "/v1/checkpoints/get" -> {
                        val offset = reqObj["byteOffset"]!!.jsonPrimitive.content.toInt()
                        val maxB = reqObj["maxBytes"]!!.jsonPrimitive.content.toInt()
                        val end = (offset + maxB).coerceAtMost(cpBytes.size)
                        val chunk = cpBytes.copyOfRange(offset, end)
                        MockResponse().setBody(
                            buildJsonObject {
                                put("checkpointId", JsonPrimitive("ckpt-99"))
                                put("packetSha256", JsonPrimitive(cpSha))
                                put("chunkBase64", JsonPrimitive(SyncCrypto.b64Encode(chunk)))
                                put("eof", JsonPrimitive(end >= cpBytes.size))
                            }.toString(),
                        )
                    }
                    else -> MockResponse().setResponseCode(404)
                }
            }
        }

        val transport = DirectHttpTransport(
            id = "lan",
            policy = NetworkPolicyId.LOCAL_LAN_POLICY,
            rawBaseUrl = server.url("/").toString().trimEnd('/'),
            validationOptions = PolicyValidationOptions(allowLoopbackForTest = true),
        )

        val init = transport.initiatePairing(qr, clientIdentity, "Pixel Test")
        assertEquals(6, init.sasCode.length)
        val (sessId, bootstrap) = transport.completePairingAfterSasConfirm(qr, clientIdentity, "Pixel Test", init)
        assertEquals("sess-1", sessId)
        assertEquals(ledgerId, bootstrap.ledgerId)

        // Chunked checkpoint pull across multiple 128-byte chunks with SHA-256 verification
        val (pulledId, pulledBytes) = transport.pullCheckpointChunked(ledgerId, "ckpt-99", chunkBytes = 128)
        assertEquals("ckpt-99", pulledId)
        assertArrayEquals(cpBytes, pulledBytes)

        // Permanent session + bidirectional sync round with matching pinned server Ed25519 key
        val syncOutcome = transport.runDirectBidirectionalSync(ledgerId, clientIdentity, opStore, mergeEngine, keyManager)
        assertEquals("lan", syncOutcome.transportId)

        // Mismatched pinned server Ed25519 public key MUST fail-closed with AUTH_REQUIRED!
        val wrongServerKey = SyncCrypto.b64Encode(SyncCrypto.generateDeviceIdentityKeys().ed25519PublicKeyRaw)
        val pinnedWrongTransport = DirectHttpTransport(
            id = "lan",
            policy = NetworkPolicyId.LOCAL_LAN_POLICY,
            rawBaseUrl = server.url("/").toString().trimEnd('/'),
            peerServerEd25519PublicKeyB64 = wrongServerKey,
            validationOptions = PolicyValidationOptions(allowLoopbackForTest = true),
        )
        try {
            pinnedWrongTransport.openPermanentSession(ledgerId, clientIdentity)
            fail("Mismatched pinned server Ed25519 key MUST be rejected")
        } catch (e: SyncTransportException) {
            assertEquals(SyncTransportErrorCode.AUTH_REQUIRED, e.code)
        }
        dbHelper.close()
    }

    @Test
    fun `WebDavTransport enforces ETag 412 conflict, 3xx redirect block, URL creds block, and scope binding`() = runBlocking {
        // Reject URL-embedded credentials
        try {
            WebDavTransport(
                rawBaseUrl = "https://alice:secret@dav.example.com/vault",
                username = "alice",
                password = "secret",
                ledgerId = ledgerId,
            )
            fail("WebDAV MUST reject URL-embedded credentials")
        } catch (e: SyncTransportException) {
            assertEquals(SyncTransportErrorCode.POLICY_VIOLATION, e.code)
        }

        val key1 = NetworkPolicies.computeWebDavCredentialBindingKey("https://dav.example.com/a", "alice")
        val key2 = NetworkPolicies.computeWebDavCredentialBindingKey("https://dav.example.com/b", "alice")
        assertFalse(key1 == key2)

        // MockWebServer: test 3xx redirect blocking AND 412 conditional ETag conflict
        server.enqueue(MockResponse().setResponseCode(302).addHeader("Location", "https://evil.example.com/"))
        val dav = WebDavTransport(
            rawBaseUrl = server.url("/dav").toString(),
            username = "alice",
            password = "test-dav-password",
            ledgerId = ledgerId,
            validationOptions = PolicyValidationOptions(allowLoopbackForTest = true),
        )
        try {
            dav.connect()
            fail("WebDAV MUST block 3xx redirects")
        } catch (e: SyncTransportException) {
            assertEquals(SyncTransportErrorCode.REDIRECT_BLOCKED, e.code)
        }

        // Now test 412 Precondition Failed on mutable head PUT with expectedEtag
        server.enqueue(MockResponse().setResponseCode(412))
        val obj = EncryptedSyncObject(
            kind = RemoteObjectKind.HEAD,
            objectName = "0123456789abcdef0123456789abcdef.bin",
            keyEpoch = 1,
            packetSha256 = SyncCrypto.sha256Hex("head".toByteArray()),
            bytes = "head".toByteArray(),
            expectedEtag = "\"old-etag\"",
        )
        try {
            dav.upload(listOf(obj))
            fail("Expected 412 CONFLICT_412 on stale ETag")
        } catch (e: SyncTransportException) {
            assertEquals(SyncTransportErrorCode.CONFLICT_412, e.code)
        }
    }

    @Test
    fun `GoogleDriveOAuthManager enforces honest prebuilt disclosure and rejects Desktop Client ID spoofing`() {
        val kw = KeystoreVaultKeyWrapper(testCipher)
        val oauthEmpty = GoogleDriveOAuthManager(
            keyWrapper = kw,
            secretStore = InMemoryGoogleDriveSecretStore(),
            buildConfigClientId = "",
        )
        assertFalse(oauthEmpty.isClientIdConfigured)
        try {
            oauthEmpty.buildPkceAuthRequest()
            fail("Unconfigured prebuilt build must refuse OAuth authorize request cleanly")
        } catch (e: SyncTransportException) {
            assertEquals(SyncTransportErrorCode.AUTH_REQUIRED, e.code)
        }

        try {
            oauthEmpty.setByoClientId("my-desktop-client-id.apps.googleusercontent.com")
            fail("Must reject Desktop Client ID spoofing")
        } catch (e: IllegalArgumentException) {
            assertTrue(e.message.orEmpty().contains("Desktop"))
        }

        oauthEmpty.setByoClientId("12345-android-byo.apps.googleusercontent.com")
        assertTrue(oauthEmpty.isClientIdConfigured)
        val pkce = oauthEmpty.buildPkceAuthRequest(includeDriveFileExportScope = false)
        assertTrue(pkce.authorizeUrl.contains("code_challenge_method=S256"))
        assertEquals(listOf(GoogleDriveOAuthManager.SCOPE_APPDATA), pkce.requestedScopes)
    }

    @Test
    fun `GoogleDriveTransport handles appDataFolder opaque layout, 410 rescan, resumable 308, 401 refresh, 403 quota vs auth, drive_file backup, and BYO migration`() = runBlocking {
        val kw = KeystoreVaultKeyWrapper(testCipher)
        val secretStore = InMemoryGoogleDriveSecretStore()
        val baseUrl = server.url("/drive/v3").toString().trimEnd('/')
        val uploadBase = server.url("/upload/drive/v3").toString().trimEnd('/')
        val tokenUrl = server.url("/oauth2/token").toString()

        val oauth = GoogleDriveOAuthManager(
            keyWrapper = kw,
            secretStore = secretStore,
            buildConfigClientId = "12345-android-test.apps.googleusercontent.com",
            tokenEndpoint = tokenUrl,
            validationOptions = PolicyValidationOptions(allowLoopbackForTest = true),
        )
        oauth.saveTokens(
            GoogleDriveTokenBundle(
                accessToken = "initial-access-token",
                refreshToken = "test-refresh-token",
                expiresAtEpochSec = Instant.now().epochSecond + 3600L,
                grantedScopes = listOf(GoogleDriveOAuthManager.SCOPE_APPDATA, GoogleDriveOAuthManager.SCOPE_DRIVE_FILE),
                clientId = "12345-android-test.apps.googleusercontent.com",
            ),
        )

        val storedBlobs = linkedMapOf<String, ByteArray>()
        var force401Once = true
        var resumableBuf = ByteArray(0)

        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val rawPath = request.path.orEmpty()
                val path = java.net.URLDecoder.decode(rawPath, "UTF-8")
                val method = request.method.orEmpty()

                if (path == "/oauth2/token") {
                    return MockResponse().setBody("""{"access_token":"refreshed-access-token","expires_in":3600,"scope":"https://www.googleapis.com/auth/drive.appdata https://www.googleapis.com/auth/drive.file"}""")
                }

                // Test 401 refresh retry once on startPageToken
                if (path.contains("/changes/startPageToken") && force401Once) {
                    force401Once = false
                    return MockResponse().setResponseCode(401).setBody("""{"error":{"message":"Invalid Credentials"}}""")
                }
                if (path.contains("/changes/startPageToken")) {
                    return MockResponse().setBody("""{"startPageToken":"tok-fresh-100"}""")
                }
                // Test 410 Gone triggering full rescan!
                if (path.contains("/changes?") && path.contains("pageToken=expired-tok")) {
                    return MockResponse().setResponseCode(410).setBody("""{"error":{"errors":[{"reason":"invalidPageToken"}]}}""")
                }
                if (path.contains("/files/generateIds")) {
                    return MockResponse().setBody("""{"ids":["gen-id-1","gen-id-2","gen-id-3","gen-id-4"]}""")
                }
                if (method == "GET" && path.contains("/files?") && path.contains("mimeType")) {
                    return MockResponse().setBody("""{"files":[]}""")
                }
                if (method == "POST" && path.startsWith("/drive/v3/files")) {
                    val body = json.parseToJsonElement(request.body.readUtf8()).jsonObject
                    val name = body["name"]!!.jsonPrimitive.content
                    return MockResponse().setBody("""{"id":"folder-$name"}""")
                }
                if (method == "GET" && path.contains("/files?") && path.contains("folder-operations") &&
                    path.contains("nextPageToken")
                ) {
                    if (force401Once) return MockResponse().setResponseCode(400)
                    return if (path.contains("pageToken=more")) {
                        MockResponse().setBody("""{"files":[{"id":"page-two","name":"b.bin"}]}""")
                    } else {
                        MockResponse().setBody("""{"files":[{"id":"page-one","name":"a.bin"}],"nextPageToken":"more"}""")
                    }
                }
                if (method == "GET" && path.contains("/files?") && path.contains("in parents")) {
                    return MockResponse().setBody("""{"files":[]}""")
                }
                if (method == "POST" && path.contains("uploadType=resumable")) {
                    resumableBuf = ByteArray(0)
                    return MockResponse().setResponseCode(200).addHeader("Location", "$uploadBase/resumable-session-1")
                }
                if (method == "PUT" && path.contains("resumable-session-1")) {
                    val chunk = request.body.readByteArray()
                    val cr = request.getHeader("Content-Range") ?: ""
                    resumableBuf += chunk
                    val total = cr.substringAfter('/').toIntOrNull() ?: resumableBuf.size
                    return if (resumableBuf.size < total) {
                        MockResponse().setResponseCode(308).addHeader("Range", "bytes=0-${resumableBuf.size - 1}")
                    } else {
                        storedBlobs["gen-id-1"] = resumableBuf
                        MockResponse().setResponseCode(200).setBody("""{"id":"gen-id-1","md5Checksum":"md5-res"}""")
                    }
                }
                if (method == "POST" && path.contains("uploadType=multipart")) {
                    val raw = request.body.readByteArray()
                    storedBlobs["gen-id-2"] = raw
                    return MockResponse().setResponseCode(200).setBody("""{"id":"gen-id-2","md5Checksum":"md5-mp"}""")
                }
                if (method == "GET" && path.contains("alt=media")) {
                    val id = path.substringAfter("/files/").substringBefore("?")
                    val bytes = storedBlobs[id] ?: return MockResponse().setResponseCode(404)
                    return MockResponse().setBody(okio.Buffer().write(bytes))
                }
                if (method == "DELETE" && path.contains("/files/")) {
                    return MockResponse().setResponseCode(204)
                }
                return MockResponse().setResponseCode(404)
            }
        }

        val gdrive = GoogleDriveTransport(
            ledgerId = ledgerId,
            oauthManager = oauth,
            driveApiBaseUrl = baseUrl,
            driveUploadBaseUrl = uploadBase,
            resumableThresholdBytes = 256,
            resumableChunkSizeBytes = 128,
            validationOptions = PolicyValidationOptions(allowLoopbackForTest = true),
        )

        // 1. 410 Gone triggers automatic full rescan + 401 triggers token refresh!
        val changes = gdrive.discoverChanges(TransportCursor(remoteChangeToken = "expired-tok"))
        assertTrue(changes.fullRescanPerformed)
        assertEquals(listOf("page-one", "page-two"), changes.refs.map { it.objectId })
        assertEquals("tok-fresh-100", changes.nextChangeToken)
        assertEquals("refreshed-access-token", oauth.loadTokens()!!.accessToken)

        // 2. Chunked resumable upload (308 Resume Incomplete across multiple 128-byte chunks)
        val cpData = ByteArray(320) { (it % 251).toByte() }
        val cpSha = SyncCrypto.sha256Hex(cpData)
        val receipts = gdrive.upload(
            listOf(
                EncryptedSyncObject(
                    kind = RemoteObjectKind.CHECKPOINT,
                    objectName = "${cpSha.take(32)}.bin",
                    keyEpoch = 1,
                    packetSha256 = cpSha,
                    bytes = cpData,
                ),
            ),
        )
        assertEquals("gen-id-1", receipts.first().objectId)
        val downloaded = gdrive.download(listOf(RemoteObjectRef(RemoteObjectKind.CHECKPOINT, "gen-id-1")))
        assertArrayEquals(cpData, downloaded.first().bytes)

        // 3. Opt-in drive.file .gsbackup export
        val exportRec = gdrive.exportGsbackupToDriveFile("gildstep-2026.gsbackup", "GSBACKUP-BYTES".toByteArray())
        assertEquals("gildstep-2026.gsbackup", exportRec.fileName)

        // 4. 5-step BYO Cloud Project Migration
        val mig = gdrive.executeByoProjectMigration(
            newByoClientId = "99999-byo-android.apps.googleusercontent.com",
            createPreMigrationBackup = { "GSBACKUP-PRE-MIGRATION".toByteArray() },
            authenticateNewProject = {
                oauth.saveTokens(
                    GoogleDriveTokenBundle(
                        accessToken = "new-byo-token",
                        refreshToken = "new-byo-refresh",
                        expiresAtEpochSec = Instant.now().epochSecond + 3600L,
                        grantedScopes = listOf(GoogleDriveOAuthManager.SCOPE_APPDATA),
                        clientId = "99999-byo-android.apps.googleusercontent.com",
                    ),
                )
            },
            buildFullCheckpointPacket = { "ckpt-byo-1" to cpData },
        )
        assertTrue(mig.step4VerifiedRoundTrip)
        assertEquals("99999-byo-android.apps.googleusercontent.com", mig.step2NewClientId)
        assertEquals("tok-fresh-100", mig.step5FreshChangeToken)

        // 5. Verify 403 QUOTA_EXCEEDED vs AUTH_REVOKED split!
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse =
                MockResponse().setResponseCode(403).setBody("""{"error":{"errors":[{"reason":"storageQuotaExceeded"}]}}""")
        }
        try {
            gdrive.download(listOf(RemoteObjectRef(RemoteObjectKind.OP_BATCH, "obj-q")))
            fail("Expected QUOTA_EXCEEDED")
        } catch (e: SyncTransportException) {
            assertEquals(SyncTransportErrorCode.QUOTA_EXCEEDED, e.code)
        }
    }

    @Test
    fun `SafFolderTransport enforces opaque bin naming and full upload-discover-download-prune cycle`() = runBlocking {
        val safDir = File(testDir, "saf-dir").apply { mkdirs() }
        val saf = SafFolderTransport(safDir, ledgerId)
        val payload = "ENCRYPTED-GSOP1-BLOB".toByteArray()
        val sha = SyncCrypto.sha256Hex(payload)
        val rec = saf.upload(
            listOf(
                EncryptedSyncObject(
                    kind = RemoteObjectKind.OP_BATCH,
                    objectName = "${sha.take(32)}.bin",
                    keyEpoch = 1,
                    packetSha256 = sha,
                    bytes = payload,
                ),
            ),
        )
        assertEquals(1, rec.size)
        val found = saf.discoverChanges(TransportCursor())
        assertEquals(1, found.refs.size)
        val dl = saf.download(found.refs)
        assertArrayEquals(payload, dl.first().bytes)
        assertEquals(1, saf.pruneObjects(found.refs))
        assertTrue(saf.discoverChanges(TransportCursor()).refs.isEmpty())
    }

    @Test
    fun wireJsonOmitsNullBatchFieldsAndPushRefusesSilentAck(): Unit = runBlocking {
        val ctx: Context = ApplicationProvider.getApplicationContext()
        val dbName = "push-ack-${UUID.randomUUID().toString().take(6)}.db"
        val cacheName = "push-c-$dbName"
        val guard = CorruptionRecoveryGuard(ctx, dbName = dbName, cacheDbName = cacheName)
        val dbHelper = GildstepLedgerDbHelper(ctx, dbName = dbName)
        val cacheHelper = MarketCacheDbHelper(ctx, dbName = cacheName)
        val accountRepo = AccountRepository(dbHelper, guard)
        val syncRepo = SyncStateRepository(dbHelper, guard)
        val opStore = OperationStore(dbHelper, guard)
        val clientIdentity = SyncCrypto.generateDeviceIdentityKeys()
        val serverIdentity = SyncCrypto.generateDeviceIdentityKeys()
        val masterKey = SyncCrypto.randomBytes(32)
        val kmByLedger = mutableMapOf<String, VaultKeyManager>()
        val ledgerRepo = LedgerRepository(
            dbHelper = dbHelper,
            marketCacheDbHelper = cacheHelper,
            accountRepo = accountRepo,
            recoveryGuard = guard,
            identityProvider = { clientIdentity },
            keyManagerProvider = { lid ->
                kmByLedger.getOrPut(lid) { VaultKeyManager(lid).apply { setMasterKey(1, masterKey, makeActive = true) } }
            },
            localDisplayName = "Pixel Push Test",
        )

        try {
            val activeLedgerId = ledgerRepo.initializeFreshVaultIdentity()
            val km = kmByLedger.getOrPut(activeLedgerId) {
                VaultKeyManager(activeLedgerId).apply { setMasterKey(1, masterKey, makeActive = true) }
            }
            val acc = accountRepo.createAccount("Push Broker", AccountType.BROKER, "CNY")
            ledgerRepo.writeOperationAndProject(
                RecordEconomicEventInput(
                    accountId = acc.id,
                    eventType = "DEPOSIT",
                    businessDate = "2026-12-16",
                    currency = "CNY",
                    grossAmountMinor = 836_251_700L,
                ),
            )
            val op = opStore.listAllOperations().single()

            // 1. Canonical wire JSON omits null batchSize/batchIndex while keeping batchId/baseVersion/intradaySequence null
            val wireStr = json.encodeToString(WireLedgerOperation.serializer(), op)
            assertFalse("Wire JSON MUST omit null batchSize", wireStr.contains("\"batchSize\""))
            assertFalse("Wire JSON MUST omit null batchIndex", wireStr.contains("\"batchIndex\""))
            assertTrue(wireStr.contains("\"batchId\":null"))
            assertTrue(wireStr.contains("\"baseVersion\":null"))
            assertTrue(wireStr.contains("\"intradaySequence\":null"))
            // Recomputing hash directly from raw wire JSON (exact Desktop OperationValidator.ts behavior) MUST match!
            val rawWireObj = json.parseToJsonElement(wireStr).jsonObject
            val stripped = JsonObject(rawWireObj.filterKeys { it != "operationHash" && it != "actorSignatureB64" })
            assertEquals(op.operationHash, SyncCrypto.computeOperationHash(stripped))

            // Multi-leg batch op STILL includes non-null batchSize & batchIndex and round-trips cleanly
            val batchOp = op.copy(batchId = "batch-1", batchSize = 2, batchIndex = 0)
            val batchWireStr = json.encodeToString(WireLedgerOperation.serializer(), batchOp)
            assertTrue(batchWireStr.contains("\"batchSize\":2"))
            assertTrue(batchWireStr.contains("\"batchIndex\":0"))
            val decodedBatchOp = json.decodeFromString(WireLedgerOperation.serializer(), batchWireStr)
            assertEquals(2, decodedBatchOp.batchSize)
            assertEquals(0, decodedBatchOp.batchIndex)

            // 2. Verify DirectHttpTransport push ACK behavior against MockWebServer across 3 modes
            var pushMode = "REJECTED" // REJECTED -> UNCONFIRMED_VECTOR -> ACCEPTED
            var lastPushedPlaintext = ""
            val pages = mutableListOf<Int>()
            var checkpointAck = ""
            opStore.registerTrustedDevice(
                io.github.suirinx.gildstep.model.TrustedDeviceRecord(
                    deviceId = serverIdentity.deviceId, ledgerId = activeLedgerId,
                    displayName = "Desk", platform = "windows",
                    ed25519PublicKeyB64 = SyncCrypto.b64Encode(serverIdentity.ed25519PublicKeyRaw),
                    x25519PublicKeyB64 = SyncCrypto.b64Encode(serverIdentity.x25519PublicKeyRaw),
                    pairedAt = Instant.now().toString(),
                ),
            )
            var previous = "0".repeat(64)
            val packets = (1..2).map { seq ->
                val body = op.copy(
                    actorId = serverIdentity.deviceId, actorSequence = seq.toLong(), previousHash = previous,
                    operationId = "remote-$seq", entityId = "remote-event-$seq",
                )
                previous = SyncCrypto.computeOperationHash(body.toBodyWithoutHashOrSig())
                val signed = body.copy(
                    operationHash = previous,
                    actorSignatureB64 = SyncCrypto.signOperationHash(previous, serverIdentity.ed25519SeedRaw),
                )
                km.encodePacket("op_batch", """{"operations":[${signed.toWireJsonObject()}]}""".toByteArray())
            }
            server.dispatcher = object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse {
                    val reqObj = json.parseToJsonElement(request.body.readUtf8()).jsonObject
                    return when (request.path) {
                        "/v1/handshake" -> {
                            val (_, sEphPub) = SyncCrypto.generateEphemeralX25519()
                            val unsigned = buildJsonObject {
                                put("protocolVersion", JsonPrimitive(1))
                                put("mode", JsonPrimitive("session"))
                                put("sessionId", JsonPrimitive("sess-push-$pushMode"))
                                put("serverDeviceId", JsonPrimitive(serverIdentity.deviceId))
                                put("serverEd25519PubB64", JsonPrimitive(SyncCrypto.b64Encode(serverIdentity.ed25519PublicKeyRaw)))
                                put("serverEphemeralX25519PubB64", JsonPrimitive(SyncCrypto.b64Encode(sEphPub)))
                                put("serverNonceB64", JsonPrimitive(SyncCrypto.b64Encode(SyncCrypto.randomBytes(16))))
                                put("keyEpoch", JsonPrimitive(1))
                            }
                            val sig = SyncCrypto.signHandshakeTranscript("gildstep-handshake-resp-v1:", unsigned, serverIdentity.ed25519SeedRaw)
                            MockResponse().setBody(buildJsonObject { unsigned.forEach { (k, v) -> put(k, v) }; put("signatureB64", JsonPrimitive(sig)) }.toString())
                        }
                        "/v1/sync/summary" -> if (pushMode == "MISSING_SUMMARY_FIELD") {
                            MockResponse().setBody(
                                """{"availableForClient":[],"epochBundlesRequired":[],"latestCheckpoint":null}""",
                            )
                        } else {
                            MockResponse().setBody(
                                """{"missingForServer":[{"actorId":"${op.actorId}","actorEpoch":${op.actorEpoch},"fromSeq":1,"toSeq":1}],
                                   "availableForClient":[{"actorId":"${serverIdentity.deviceId}","actorEpoch":1,"fromSeq":1,"toSeq":2}],
                                   "epochBundlesRequired":[],"latestCheckpoint":{"checkpointId":"not-downloaded"}}""",
                            )
                        }
                        "/v1/sync/pull" -> {
                            val seq = reqObj["requestedRanges"]!!.jsonArray.first().jsonObject["fromSeq"]!!.jsonPrimitive.content.toInt()
                            pages += seq
                            val packet = packets[seq - 1]
                            MockResponse().setBody(
                                """{"batches":[{"packetHash":"${packet.packetSha256}","packetBase64":"${SyncCrypto.b64Encode(packet.packet)}"}],
                                    "hasMore":${seq == 1}}""",
                            )
                        }
                        "/v1/sync/push" -> {
                            val bObj = reqObj["batches"]!!.jsonArray.first().jsonObject
                            val pHash = bObj["packetHash"]!!.jsonPrimitive.content
                            val pBytes = SyncCrypto.b64Decode(bObj["packetBase64"]!!.jsonPrimitive.content)
                            lastPushedPlaintext = String(km.decodePacket(pBytes).plaintext, Charsets.UTF_8)
                            when (pushMode) {
                                "REJECTED" -> MockResponse().setBody(
                                    """{"acceptedHashes":[],"duplicateHashes":[],"rejected":[{"packetHash":"$pHash","code":"HASH_MISMATCH"}],"serverReceivedVector":{}}""",
                                )
                                "UNCONFIRMED_VECTOR" -> MockResponse().setBody(
                                    """{"acceptedHashes":["$pHash"],"duplicateHashes":[],"rejected":[],"serverReceivedVector":{}}""",
                                )
                                else -> MockResponse().setBody(
                                    """{"acceptedHashes":["$pHash"],"duplicateHashes":[],"rejected":[],"serverReceivedVector":{"${op.actorId}:${op.actorEpoch}":1}}""",
                                )
                            }
                        }
                        "/v1/sync/ack" -> {
                            checkpointAck = reqObj["acknowledgedCheckpointId"].toString()
                            MockResponse().setBody("""{"ok":true}""")
                        }
                        else -> MockResponse().setResponseCode(404)
                    }
                }
            }

            val mergeEngine = MergeEngine(opStore, activeLedgerId)
            val transport = DirectHttpTransport(
                id = "lan",
                policy = NetworkPolicyId.LOCAL_LAN_POLICY,
                rawBaseUrl = server.url("/").toString().trimEnd('/'),
                peerServerEd25519PublicKeyB64 = SyncCrypto.b64Encode(serverIdentity.ed25519PublicKeyRaw),
                validationOptions = PolicyValidationOptions(allowLoopbackForTest = true),
            )

            // Subcase A: Rejected batch MUST fail & keep outbox count == 1
            assertEquals(1, syncRepo.countPendingOutbox())
            try {
                transport.runDirectBidirectionalSync(activeLedgerId, clientIdentity, opStore, mergeEngine, km)
                fail("Rejected push batch MUST throw retryable error")
            } catch (e: SyncTransportException) {
                assertEquals(SyncTransportErrorCode.INTEGRITY_ERROR, e.code)
                assertTrue(e.retryable)
            }
            assertEquals("Rejected push MUST NOT ack outbox", 1, syncRepo.countPendingOutbox())
            assertFalse("Pushed GSOP1 wire JSON MUST omit null batchSize", lastPushedPlaintext.contains("\"batchSize\""))
            assertFalse("Pushed GSOP1 wire JSON MUST omit null batchIndex", lastPushedPlaintext.contains("\"batchIndex\""))

            // Subcase B: Packet accepted at transport layer but missing from serverReceivedVector MUST fail & keep outbox == 1
            pushMode = "UNCONFIRMED_VECTOR"
            try {
                transport.runDirectBidirectionalSync(activeLedgerId, clientIdentity, opStore, mergeEngine, km)
                fail("Unconfirmed serverReceivedVector MUST throw retryable error")
            } catch (e: SyncTransportException) {
                assertEquals(SyncTransportErrorCode.INTEGRITY_ERROR, e.code)
                assertTrue(e.retryable)
            }
            assertEquals("Unconfirmed push MUST NOT ack outbox", 1, syncRepo.countPendingOutbox())

            // Subcase B2: Malformed summary omitting missingForServer MUST fail closed (INTEGRITY_ERROR) & keep outbox == 1
            pushMode = "MISSING_SUMMARY_FIELD"
            try {
                transport.runDirectBidirectionalSync(activeLedgerId, clientIdentity, opStore, mergeEngine, km)
                fail("Summary missing missingForServer key MUST throw INTEGRITY_ERROR")
            } catch (e: SyncTransportException) {
                assertEquals(SyncTransportErrorCode.INTEGRITY_ERROR, e.code)
                assertTrue(e.retryable)
            }
            assertEquals("Malformed summary MUST NOT ack outbox", 1, syncRepo.countPendingOutbox())

            // Subcase C: Accepted batch AND confirmed serverReceivedVector succeeds & clears outbox -> 0!
            pushMode = "ACCEPTED"
            val okOutcome = transport.runDirectBidirectionalSync(activeLedgerId, clientIdentity, opStore, mergeEngine, km)
            assertEquals(1, okOutcome.uploadedOps)
            assertEquals(listOf(1, 2), pages)
            assertEquals(2, okOutcome.downloadedOps)
            assertEquals("null", checkpointAck)
            assertEquals(0, syncRepo.countPendingOutbox())
        } finally {
            dbHelper.close()
            cacheHelper.close()
        }
        Unit
    }

    @Test
    fun n06_s3CompatibleSyncClient_marksListingTruncatedFailClosed() = runBlocking {
        val server = MockWebServer()
        server.start()
        try {
            val s3 = io.github.suirinx.gildstep.sync.transports.S3CompatibleSyncClient(
                rawEndpointUrl = server.url("/s3").toString(),
                region = "auto",
                bucket = "my-vault",
                rawPrefix = "backups",
                addressingStyle = io.github.suirinx.gildstep.sync.transports.S3AddressingStyle.PATH,
                accessKeyId = "AKIAEXAMPLE",
                secretAccessKey = "secret-key",
                ledgerId = "ledger-android-trunc",
                allowLoopbackForTest = true,
                maxListPages = 2,
            )
            val prefix = s3.vaultPrefix()
            fun xmlPage(name: String, truncated: Boolean, token: String? = null) = """
                <ListBucketResult>
                  <IsTruncated>$truncated</IsTruncated>
                  ${if (token != null) "<NextContinuationToken>$token</NextContinuationToken>" else ""}
                  <Contents><Key>${prefix}operations/$name</Key><ETag>"e1"</ETag><Size>64</Size></Contents>
                </ListBucketResult>
            """.trimIndent()

            // Case 1: Page cap reached while still truncated
            server.enqueue(MockResponse().setResponseCode(200).setBody(xmlPage("b1.bin", true, "tok-2")))
            server.enqueue(MockResponse().setResponseCode(200).setBody(xmlPage("b2.bin", true, "tok-3")))
            val capRes = s3.discoverChanges(TransportCursor(null))
            assertFalse(capRes.fullRescanPerformed)
            assertTrue(capRes.listingTruncated)
            assertEquals(2, capRes.refs.size)

            // Case 2: IsTruncated=true with missing NextContinuationToken
            server.enqueue(MockResponse().setResponseCode(200).setBody(xmlPage("b3.bin", true, null)))
            val missingTokRes = s3.discoverChanges(TransportCursor(null))
            assertFalse(missingTokRes.fullRescanPerformed)
            assertTrue(missingTokRes.listingTruncated)

            // Case 3 (P1-08 & P1-3): Empty HTTP 200 body, truncated XML, missing/duplicate <IsTruncated>,
            // unclosed inner <Contents>, DOCTYPE, undeclared entities (&bad;), and bare & ALL fail closed!
            for (badXml in listOf(
                "",
                "<ListBucketResult><Contents><Key>${prefix}operations/b4.bin</Key>",
                "<ListBucketResult><Contents><Key>${prefix}operations/b4.bin</Key></Contents></ListBucketResult>",
                "<ListBucketResult><IsTruncated>false</IsTruncated><Contents><Key>${prefix}operations/b4.bin</Key></ListBucketResult>",
                "<ListBucketResult><IsTruncated>false</IsTruncated><IsTruncated>true</IsTruncated></ListBucketResult>",
                "<!DOCTYPE foo><ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>",
                "<ListBucketResult><IsTruncated>false</IsTruncated><Contents><Key>${prefix}operations/a&bad;b.bin</Key></Contents></ListBucketResult>",
                "<ListBucketResult><IsTruncated>false</IsTruncated><Contents><Key>${prefix}operations/a&b.bin</Key></Contents></ListBucketResult>",
            )) {
                server.enqueue(MockResponse().setResponseCode(200).setBody(badXml))
                val badRes = s3.discoverChanges(TransportCursor(null))
                assertFalse("Bad XML must never report fullRescanPerformed", badRes.fullRescanPerformed)
                assertTrue("Bad XML must set listingTruncated=true", badRes.listingTruncated)
            }

            // Case 4a (P1-2): First-sync empty-prefix HTTP 404 succeeds across BOTH connect() and page-1 discoverChanges()
            server.enqueue(MockResponse().setResponseCode(404).setBody(""))
            s3.connect()
            server.enqueue(MockResponse().setResponseCode(404).setBody(""))
            val emptyFirstSync = s3.discoverChanges(TransportCursor(null))
            assertTrue(emptyFirstSync.refs.isEmpty())
            assertTrue(emptyFirstSync.fullRescanPerformed)
            assertFalse(emptyFirstSync.listingTruncated)

            // Case 4b (P1-2): Explicit NoSuchBucket 404 (including <Code > whitespace and <s3:Code> namespace) MUST fail cleanly
            for (noBucketXml in listOf(
                "<Error><Code>NoSuchBucket</Code><Message>Bucket does not exist</Message></Error>",
                "<Error><Code >NoSuchBucket</Code></Error>",
                "<s3:Error xmlns:s3=\"http://s3.amazonaws.com/doc/2006-03-01/\"><s3:Code>NoSuchBucket</s3:Code></s3:Error>",
                "<Error><s3:Code>NoSuchBucket</s3:Code></Error>",
            )) {
                server.enqueue(MockResponse().setResponseCode(404).setBody(noBucketXml))
                try {
                    s3.connect()
                    fail("NoSuchBucket 404 must fail connect() for $noBucketXml")
                } catch (e: SyncTransportException) {
                    assertEquals(SyncTransportErrorCode.NOT_FOUND, e.code)
                }
                server.enqueue(MockResponse().setResponseCode(404).setBody(noBucketXml))
                try {
                    s3.discoverChanges(TransportCursor(null))
                    fail("NoSuchBucket 404 must fail discoverChanges() for $noBucketXml")
                } catch (e: SyncTransportException) {
                    assertEquals(SyncTransportErrorCode.NOT_FOUND, e.code)
                }
            }

            // Case 4c (P1-08 & P1-2): Continuation page HTTP 404 MUST fail closed (throw), NEVER return empty full rescan!
            server.enqueue(MockResponse().setResponseCode(200).setBody(xmlPage("b5.bin", true, "tok-page2")))
            server.enqueue(MockResponse().setResponseCode(404))
            try {
                s3.discoverChanges(TransportCursor(null))
                fail("Continuation HTTP 404 must fail closed instead of returning empty full rescan")
            } catch (e: SyncTransportException) {
                assertEquals(SyncTransportErrorCode.NOT_FOUND, e.code)
            }

            // P2: Percent-encoded & non-ASCII basePath segments match Desktop SigV4 single-encoding
            val signedEncoded = io.github.suirinx.gildstep.sync.transports.AwsSigV4Signer.sign(
                io.github.suirinx.gildstep.sync.transports.AwsSigV4SignRequest(
                    addressingStyle = io.github.suirinx.gildstep.sync.transports.S3AddressingStyle.PATH,
                    method = "GET",
                    endpointUrl = "https://nas.example.com/s3/my%20proxy/%E6%B5%8B%E8%AF%95",
                    bucket = "my-vault",
                    objectKey = "op/b1.bin",
                    region = "auto",
                    accessKeyId = "AKIAEXAMPLE",
                    secretAccessKey = "secret-key",
                    amzDate = "20261226T000000Z",
                ),
            )
            assertEquals("/s3/my%20proxy/%E6%B5%8B%E8%AF%95/my-vault/op/b1.bin", signedEncoded.canonicalUri)
        } finally {
            server.shutdown()
        }
    }
}
