package io.github.suirinx.gildstep.sync.transports

import io.github.suirinx.gildstep.sync.NetworkPolicies
import io.github.suirinx.gildstep.sync.NetworkPolicyId
import io.github.suirinx.gildstep.sync.NetworkPolicyViolationException
import io.github.suirinx.gildstep.sync.PolicyValidationOptions
import io.github.suirinx.gildstep.sync.merge.MergeEngine
import io.github.suirinx.gildstep.sync.operations.ActorSeqRange
import io.github.suirinx.gildstep.sync.operations.OperationStore
import io.github.suirinx.gildstep.sync.operations.WireLedgerOperation
import io.github.suirinx.gildstep.sync.pairing.DevicePairingQrPayload
import io.github.suirinx.gildstep.sync.pairing.VaultBootstrapPayload
import io.github.suirinx.gildstep.sync.protocol.DeviceIdentityKeys
import io.github.suirinx.gildstep.sync.protocol.EpochRotationBundle
import io.github.suirinx.gildstep.sync.protocol.SyncCrypto
import io.github.suirinx.gildstep.sync.protocol.VaultKeyManager
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.time.Instant
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.builtins.MapSerializer
import kotlinx.serialization.builtins.serializer
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody

data class DirectSessionState(
    val sessionId: String,
    val sessionKey: ByteArray,
    var requestSeq: Int = 0,
    val serverDeviceId: String,
    val serverKeyEpoch: Int,
) {
    fun wipe() {
        sessionKey.fill(0)
    }
}

data class PairingInitiateResult(
    val sasCode: String,
    val ephemeralPrivateKeyRaw: ByteArray,
    val ephemeralPublicKeyRaw: ByteArray,
    val serverEd25519PubRaw: ByteArray,
    val serverX25519PubRaw: ByteArray,
    val serverDeviceId: String,
    val sessionKey: ByteArray,
)

data class DirectSyncRunOutcome(
    val transportId: String,
    val uploadedOps: Int,
    val downloadedOps: Int,
    val appliedOps: Int,
    val pendingOps: Int,
    val quarantinedConflicts: Int,
    val activeKeyEpoch: Int,
    val receivedEpochBundles: List<EpochRotationBundle>,
    val completedAtUtc: String,
)

@Serializable
private data class WireOpsEnvelope(
    val operations: List<WireLedgerOperation> = emptyList(),
)

/**
 * Reusable 7-Endpoint Authenticated Bidirectional Sync HTTP Client matching Desktop `SyncHttpServer.ts`:
 * 1. `POST /v1/handshake` (`pair`, `pair_confirm`, `session`)
 * 2. `POST /v1/sync/summary`
 * 3. `POST /v1/sync/push`
 * 4. `POST /v1/sync/pull`
 * 5. `POST /v1/sync/ack`
 * 6. `POST /v1/checkpoints/get` (chunked + SHA-256 verified)
 * 7. `POST /v1/devices/revoke`
 *
 * Enforces isolated [NetworkPolicyId.LOCAL_LAN_POLICY] or [NetworkPolicyId.TAILSCALE_POLICY] with
 * zero system proxy, zero 3xx redirects, mutual Ed25519/X25519 authentication, and per-request HMAC-SHA256.
 */
open class DirectHttpTransport(
    override val id: String,
    override val policy: NetworkPolicyId,
    rawBaseUrl: String,
    private var peerServerEd25519PublicKeyB64: String? = null,
    val expectedServerDeviceId: String? = null,
    private val validationOptions: PolicyValidationOptions = PolicyValidationOptions(),
    private val client: OkHttpClient = NetworkPolicies.buildClient(policy),
    private val nowProvider: () -> Instant = { Instant.now() },
) : SyncTransport {

    override val capabilities: SyncTransportCapabilities = SyncTransportCapabilities(
        supportsIncrementalChangeFeed = false,
        supportsResumableUpload = false,
        supportsDirectBidirectionalHttp = true,
        supportsConditionalWrite = false,
        maxBatchBytes = 256 * 1024,
    )

    protected val baseUrl: String
    val endpointUrl: String
        get() = baseUrl
    val pinnedServerEd25519PublicKeyB64: String?
        get() = peerServerEd25519PublicKeyB64?.trim()?.takeIf { it.isNotBlank() }
    override val deliveryScope: String
        get() = listOf(
            baseUrl,
            expectedServerDeviceId?.trim().orEmpty(),
            pinnedServerEd25519PublicKeyB64.orEmpty(),
        ).joinToString("|")
    private var session: DirectSessionState? = null
    private val json = Json {
        encodeDefaults = true
        ignoreUnknownKeys = true
    }

    init {
        require(policy == NetworkPolicyId.LOCAL_LAN_POLICY || policy == NetworkPolicyId.TAILSCALE_POLICY) {
            "DirectHttpTransport requires LOCAL_LAN_POLICY or TAILSCALE_POLICY"
        }
        val validated = try {
            NetworkPolicies.assertOutboundUrl(policy, rawBaseUrl, validationOptions)
        } catch (e: NetworkPolicyViolationException) {
            throw SyncTransportException(SyncTransportErrorCode.POLICY_VIOLATION, e.message, retryable = false, cause = e)
        }
        baseUrl = validated.toString().trimEnd('/')
    }

    override suspend fun connect() {
        try {
            NetworkPolicies.assertOutboundUrl(policy, baseUrl, validationOptions)
        } catch (e: NetworkPolicyViolationException) {
            throw SyncTransportException(SyncTransportErrorCode.POLICY_VIOLATION, e.message, retryable = false, cause = e)
        }
    }

    override suspend fun disconnect() {
        session?.wipe()
        session = null
    }

    /**
     * Step 1 of QR/SAS Pairing: sends signed `mode="pair"` to `/v1/handshake`, verifies Desktop's
     * Ed25519 response signature, and computes the matching 6-digit SAS code.
     */
    suspend fun initiatePairing(
        qr: DevicePairingQrPayload,
        localIdentity: DeviceIdentityKeys,
        localDisplayName: String,
    ): PairingInitiateResult {
        val (ephPriv, ephPub) = SyncCrypto.generateEphemeralX25519()
        val clientNonceB64 = SyncCrypto.b64Encode(SyncCrypto.randomBytes(16))
        val timestampUtc = nowProvider().toString()
        val edPubB64 = SyncCrypto.b64Encode(localIdentity.ed25519PublicKeyRaw)
        val xPubB64 = SyncCrypto.b64Encode(localIdentity.x25519PublicKeyRaw)
        val ephPubB64 = SyncCrypto.b64Encode(ephPub)

        val transcript = buildJsonObject {
            put("protocolVersion", JsonPrimitive(1))
            put("mode", JsonPrimitive("pair"))
            put("pairingSessionId", JsonPrimitive(qr.randomPairingSessionId))
            put("deviceId", JsonPrimitive(localIdentity.deviceId))
            put("ed25519PubB64", JsonPrimitive(edPubB64))
            put("x25519PubB64", JsonPrimitive(xPubB64))
            put("ephemeralX25519PubB64", JsonPrimitive(ephPubB64))
            put("clientNonceB64", JsonPrimitive(clientNonceB64))
            put("timestampUtc", JsonPrimitive(timestampUtc))
            put("challengeB64", JsonPrimitive(qr.oneTimeRandomChallenge))
        }
        val sig = SyncCrypto.signHandshakeTranscript("gildstep-handshake-pair-v1:", transcript, localIdentity.ed25519SeedRaw)

        val body = buildJsonObject {
            put("protocolVersion", JsonPrimitive(1))
            put("mode", JsonPrimitive("pair"))
            put("pairingSessionId", JsonPrimitive(qr.randomPairingSessionId))
            put("deviceId", JsonPrimitive(localIdentity.deviceId))
            put("displayName", JsonPrimitive(localDisplayName))
            put("platform", JsonPrimitive("android"))
            put("ed25519PubB64", JsonPrimitive(edPubB64))
            put("x25519PubB64", JsonPrimitive(xPubB64))
            put("ephemeralX25519PubB64", JsonPrimitive(ephPubB64))
            put("clientNonceB64", JsonPrimitive(clientNonceB64))
            put("timestampUtc", JsonPrimitive(timestampUtc))
            put("signatureB64", JsonPrimitive(sig))
        }

        val resp = postRawJson("/v1/handshake", body)
        val serverEdPubRaw = SyncCrypto.b64Decode(resp.reqString("serverEd25519PubB64"))
        val serverXPubRaw = SyncCrypto.b64Decode(resp.reqString("serverX25519PubB64"))
        val serverEphPubRaw = SyncCrypto.b64Decode(qr.ephemeralPairingPublicKey)

        verifyServerRespSignature(resp, serverEdPubRaw)

        val pairingCrypto = SyncCrypto.computePairingSessionAndSas(
            pairingSessionId = qr.randomPairingSessionId,
            challengeB64 = qr.oneTimeRandomChallenge,
            localEphemeralX25519PrivRaw = ephPriv,
            remoteEphemeralX25519PubRaw = serverEphPubRaw,
            initiatorEd25519PubRaw = serverEdPubRaw,
            initiatorX25519EphPubRaw = serverEphPubRaw,
            responderEd25519PubRaw = localIdentity.ed25519PublicKeyRaw,
            responderX25519EphPubRaw = ephPub,
        )

        return PairingInitiateResult(
            sasCode = pairingCrypto.sasCode,
            ephemeralPrivateKeyRaw = ephPriv,
            ephemeralPublicKeyRaw = ephPub,
            serverEd25519PubRaw = serverEdPubRaw,
            serverX25519PubRaw = serverXPubRaw,
            serverDeviceId = resp.reqString("serverDeviceId"),
            sessionKey = pairingCrypto.sessionKey,
        )
    }

    /**
     * Step 2 of QR/SAS Pairing: after both screens confirm the 6-digit SAS code, retrieves and
     * decrypts Desktop's `VaultBootstrapPayload` containing `ledgerId` + `vault_key_ring`.
     */
    suspend fun completePairingAfterSasConfirm(
        qr: DevicePairingQrPayload,
        localIdentity: DeviceIdentityKeys,
        localDisplayName: String,
        initiated: PairingInitiateResult,
    ): Pair<String, VaultBootstrapPayload> {
        val clientNonceB64 = SyncCrypto.b64Encode(SyncCrypto.randomBytes(16))
        val timestampUtc = nowProvider().toString()
        val edPubB64 = SyncCrypto.b64Encode(localIdentity.ed25519PublicKeyRaw)
        val xPubB64 = SyncCrypto.b64Encode(localIdentity.x25519PublicKeyRaw)
        val ephPubB64 = SyncCrypto.b64Encode(initiated.ephemeralPublicKeyRaw)

        val transcript = buildJsonObject {
            put("protocolVersion", JsonPrimitive(1))
            put("mode", JsonPrimitive("pair_confirm"))
            put("pairingSessionId", JsonPrimitive(qr.randomPairingSessionId))
            put("deviceId", JsonPrimitive(localIdentity.deviceId))
            put("ed25519PubB64", JsonPrimitive(edPubB64))
            put("x25519PubB64", JsonPrimitive(xPubB64))
            put("ephemeralX25519PubB64", JsonPrimitive(ephPubB64))
            put("clientNonceB64", JsonPrimitive(clientNonceB64))
            put("timestampUtc", JsonPrimitive(timestampUtc))
            put("challengeB64", JsonPrimitive(qr.oneTimeRandomChallenge))
        }
        val sig = SyncCrypto.signHandshakeTranscript("gildstep-handshake-pair-v1:", transcript, localIdentity.ed25519SeedRaw)

        val body = buildJsonObject {
            put("protocolVersion", JsonPrimitive(1))
            put("mode", JsonPrimitive("pair_confirm"))
            put("pairingSessionId", JsonPrimitive(qr.randomPairingSessionId))
            put("deviceId", JsonPrimitive(localIdentity.deviceId))
            put("displayName", JsonPrimitive(localDisplayName))
            put("platform", JsonPrimitive("android"))
            put("ed25519PubB64", JsonPrimitive(edPubB64))
            put("x25519PubB64", JsonPrimitive(xPubB64))
            put("ephemeralX25519PubB64", JsonPrimitive(ephPubB64))
            put("clientNonceB64", JsonPrimitive(clientNonceB64))
            put("timestampUtc", JsonPrimitive(timestampUtc))
            put("signatureB64", JsonPrimitive(sig))
        }

        val resp = postRawJson("/v1/handshake", body)
        verifyServerRespSignature(resp, initiated.serverEd25519PubRaw)

        val encryptedBootstrap = resp["encryptedVaultBootstrapB64"]?.jsonPrimitive?.content.orEmpty()
        if (encryptedBootstrap.isBlank()) {
            throw SyncTransportException(
                SyncTransportErrorCode.AUTH_REQUIRED,
                "Pairing SAS has not been confirmed on the peer device yet",
                retryable = false,
            )
        }
        val bootstrapJson = SyncCrypto.decryptBootstrapEnvelope(
            sessionKey = initiated.sessionKey,
            pairingSessionId = qr.randomPairingSessionId,
            envelopeB64 = encryptedBootstrap,
        )
        val bootstrap = json.decodeFromString(VaultBootstrapPayload.serializer(), bootstrapJson)
        val sessionId = resp.reqString("sessionId")
        peerServerEd25519PublicKeyB64 = bootstrap.serverDevice.ed25519PublicKeyB64
        session = DirectSessionState(
            sessionId = sessionId,
            sessionKey = initiated.sessionKey.copyOf(),
            requestSeq = 0,
            serverDeviceId = bootstrap.serverDevice.deviceId,
            serverKeyEpoch = resp["keyEpoch"]?.jsonPrimitive?.intOrNull ?: bootstrap.activeKeyEpoch,
        )
        return sessionId to bootstrap
    }

    /**
     * Daily permanent-trust mutual Ed25519/X25519 session (zero QR needed after initial pairing!).
     */
    suspend fun openPermanentSession(
        ledgerId: String,
        localIdentity: DeviceIdentityKeys,
        expectedServerEd25519PubB64: String? = null,
    ): DirectSessionState {
        val (ephPriv, ephPub) = SyncCrypto.generateEphemeralX25519()
        val clientNonceB64 = SyncCrypto.b64Encode(SyncCrypto.randomBytes(16))
        val timestampUtc = nowProvider().toString()
        val ephPubB64 = SyncCrypto.b64Encode(ephPub)

        val transcript = buildJsonObject {
            put("protocolVersion", JsonPrimitive(1))
            put("mode", JsonPrimitive("session"))
            put("ledgerId", JsonPrimitive(ledgerId))
            put("deviceId", JsonPrimitive(localIdentity.deviceId))
            put("ephemeralX25519PubB64", JsonPrimitive(ephPubB64))
            put("clientNonceB64", JsonPrimitive(clientNonceB64))
            put("timestampUtc", JsonPrimitive(timestampUtc))
        }
        val sig = SyncCrypto.signHandshakeTranscript("gildstep-handshake-session-v1:", transcript, localIdentity.ed25519SeedRaw)

        val body = buildJsonObject {
            put("protocolVersion", JsonPrimitive(1))
            put("mode", JsonPrimitive("session"))
            put("ledgerId", JsonPrimitive(ledgerId))
            put("deviceId", JsonPrimitive(localIdentity.deviceId))
            put("ephemeralX25519PubB64", JsonPrimitive(ephPubB64))
            put("clientNonceB64", JsonPrimitive(clientNonceB64))
            put("timestampUtc", JsonPrimitive(timestampUtc))
            put("signatureB64", JsonPrimitive(sig))
        }

        val resp = postRawJson("/v1/handshake", body)
        val pinnedPub = expectedServerEd25519PubB64 ?: peerServerEd25519PublicKeyB64
        val serverEdPubB64 = resp.reqString("serverEd25519PubB64")
        if (!pinnedPub.isNullOrBlank() && serverEdPubB64 != pinnedPub) {
            throw SyncTransportException(
                SyncTransportErrorCode.AUTH_REQUIRED,
                "Server Ed25519 public key does not match pinned trusted device",
                retryable = false,
            )
        }
        val serverEdPubRaw = SyncCrypto.b64Decode(serverEdPubB64)
        verifyServerRespSignature(resp, serverEdPubRaw)

        val serverEphPubB64 = resp.reqString("serverEphemeralX25519PubB64")
        val serverNonceB64 = resp.reqString("serverNonceB64")
        val serverDeviceId = resp.reqString("serverDeviceId")
        val shared = SyncCrypto.x25519SharedSecret(ephPriv, SyncCrypto.b64Decode(serverEphPubB64))
        ephPriv.fill(0)

        val sessionKey = try {
            SyncCrypto.deriveDirectSessionKey(
                sharedSecret = shared,
                transcriptPayload = buildJsonObject {
                    put("ledgerId", JsonPrimitive(ledgerId))
                    put("clientDeviceId", JsonPrimitive(localIdentity.deviceId))
                    put("serverDeviceId", JsonPrimitive(serverDeviceId))
                    put("clientEphemeralX25519PubB64", JsonPrimitive(ephPubB64))
                    put("serverEphemeralX25519PubB64", JsonPrimitive(serverEphPubB64))
                    put("clientNonceB64", JsonPrimitive(clientNonceB64))
                    put("serverNonceB64", JsonPrimitive(serverNonceB64))
                },
            )
        } finally {
            shared.fill(0)
        }

        val active = DirectSessionState(
            sessionId = resp.reqString("sessionId"),
            sessionKey = sessionKey,
            requestSeq = 0,
            serverDeviceId = serverDeviceId,
            serverKeyEpoch = resp["keyEpoch"]?.jsonPrimitive?.intOrNull ?: 1,
        )
        session = active
        return active
    }

    suspend fun postAuthenticated(endpointPath: String, payload: JsonObject): JsonObject {
        val active = session ?: throw SyncTransportException(
            SyncTransportErrorCode.AUTH_REQUIRED,
            "No active sync session; run handshake first",
            retryable = false,
        )
        val rawBody = payload.toString().toByteArray(Charsets.UTF_8)
        val nonce = SyncCrypto.hexEncode(SyncCrypto.randomBytes(16))
        active.requestSeq += 1
        val mac = SyncCrypto.computeRequestMac(
            sessionKey = active.sessionKey,
            method = "POST",
            path = endpointPath,
            nonce = nonce,
            requestSeq = active.requestSeq,
            rawBody = rawBody,
        )
        return executePost(
            endpointPath = endpointPath,
            rawBody = rawBody,
            extraHeaders = mapOf(
                "X-Gildstep-Session-Id" to active.sessionId,
                "X-Gildstep-Nonce" to nonce,
                "X-Gildstep-Request-Seq" to active.requestSeq.toString(),
                "X-Gildstep-Mac" to mac,
            ),
        )
    }

    suspend fun pushRevocationBundle(
        ledgerId: String,
        bundle: EpochRotationBundle,
    ): Boolean {
        val payloadObj = json.parseToJsonElement(
            json.encodeToString(EpochRotationBundle.serializer(), bundle),
        ).jsonObject
        val resp = postAuthenticated(
            "/v1/devices/revoke",
            buildJsonObject {
                put("protocolVersion", JsonPrimitive(1))
                put("ledgerId", JsonPrimitive(ledgerId))
                put("epochBundlePayload", payloadObj.getValue("payload"))
                put("adminSignatureB64", JsonPrimitive(bundle.adminSignatureB64))
            },
        )
        return resp["accepted"]?.jsonPrimitive?.booleanOrNull == true
    }

    suspend fun pullCheckpointChunked(
        ledgerId: String,
        checkpointId: String,
        chunkBytes: Int = 256 * 1024,
    ): Pair<String, ByteArray> {
        val out = ByteArrayOutputStream()
        var byteOffset = 0
        var resolvedId = checkpointId
        var expectedSha = ""

        while (true) {
            val resp = postAuthenticated(
                "/v1/checkpoints/get",
                buildJsonObject {
                    put("protocolVersion", JsonPrimitive(1))
                    put("ledgerId", JsonPrimitive(ledgerId))
                    put("checkpointId", JsonPrimitive(resolvedId))
                    put("byteOffset", JsonPrimitive(byteOffset))
                    put("maxBytes", JsonPrimitive(chunkBytes))
                },
            )
            resolvedId = resp.reqString("checkpointId")
            expectedSha = resp.reqString("packetSha256")
            val chunk = SyncCrypto.b64Decode(resp.reqString("chunkBase64"))
            out.write(chunk)
            byteOffset += chunk.size
            val eof = resp["eof"]?.jsonPrimitive?.booleanOrNull == true
            if (eof || chunk.isEmpty()) break
        }

        val packet = out.toByteArray()
        if (SyncCrypto.sha256Hex(packet) != expectedSha) {
            throw SyncTransportException(SyncTransportErrorCode.INTEGRITY_ERROR, "Downloaded checkpoint SHA-256 mismatch", retryable = true)
        }
        return resolvedId to packet
    }

    /**
     * Full bidirectional sync round over the 7 Desktop endpoints:
     * `/v1/handshake` -> `/v1/sync/summary` -> `/v1/sync/push` -> `/v1/sync/pull` -> `/v1/sync/ack`.
     */
    suspend fun runDirectBidirectionalSync(
        ledgerId: String,
        localIdentity: DeviceIdentityKeys,
        operationStore: OperationStore,
        mergeEngine: MergeEngine,
        keyManager: VaultKeyManager,
        onEpochBundleReceived: (EpochRotationBundle) -> Unit = {},
    ): DirectSyncRunOutcome {
        connect()
        try {
            val activeSession = session ?: openPermanentSession(ledgerId, localIdentity)

            // 1. Exchange Summary
            val localVector = operationStore.computeContiguousVersionVector(onlyApplied = true)
            val summary = postAuthenticated(
                "/v1/sync/summary",
                buildJsonObject {
                    put("protocolVersion", JsonPrimitive(1))
                    put("ledgerId", JsonPrimitive(ledgerId))
                    put(
                        "clientVersionVector",
                        buildJsonObject {
                            for ((k, v) in localVector) put(k, JsonPrimitive(v))
                        },
                    )
                    put("clientKeyEpoch", JsonPrimitive(keyManager.activeKeyEpoch))
                    val cpId = operationStore.getLatestCheckpoint()?.checkpointId
                    put("knownCheckpointId", cpId?.let { JsonPrimitive(it) } ?: JsonNull)
                },
            )

            val missingForServerEl = summary["missingForServer"]
            if (missingForServerEl == null || missingForServerEl !is JsonArray) {
                throw SyncTransportException(
                    SyncTransportErrorCode.INTEGRITY_ERROR,
                    "Peer summary missing required 'missingForServer' array",
                    retryable = true,
                )
            }
            val missingForServer = json.decodeFromString(
                ListSerializer(ActorSeqRange.serializer()),
                missingForServerEl.toString(),
            )
            val availableForClient = summary["availableForClient"]?.let {
                json.decodeFromString(ListSerializer(ActorSeqRange.serializer()), it.toString())
            } ?: emptyList()
            val epochBundlesRequired = summary["epochBundlesRequired"]?.jsonArray?.mapNotNull {
                it.jsonPrimitive.intOrNull
            } ?: emptyList()

            val directScope = directDeliveryScopeKey(
                ledgerId = ledgerId,
                transportId = id,
                rawEndpointUrl = baseUrl,
                serverDeviceId = activeSession.serverDeviceId,
            )

            // 2. Push local operations missing on Desktop (strictly verify pushResp before ACKing outbox!)
            var uploadedOps = 0
            if (missingForServer.isEmpty()) {
                operationStore.recordDirectVectorAndAckOutbox(
                    scope = directScope,
                    ledgerId = ledgerId,
                    vector = localVector,
                )
            } else {
                val opsToPush = operationStore.listOperationsByRanges(missingForServer)
                if (opsToPush.isNotEmpty()) {
                    val plain = json.encodeToString(WireOpsEnvelope.serializer(), WireOpsEnvelope(opsToPush))
                        .toByteArray(Charsets.UTF_8)
                    val encoded = keyManager.encodePacket(kind = "op_batch", plaintext = plain, compression = "gzip")
                    val pushResp = postAuthenticated(
                        "/v1/sync/push",
                        buildJsonObject {
                            put("protocolVersion", JsonPrimitive(1))
                            put("ledgerId", JsonPrimitive(ledgerId))
                            put(
                                "batches",
                                buildJsonArray {
                                    add(
                                        buildJsonObject {
                                            put("packetHash", JsonPrimitive(encoded.packetSha256))
                                            put("keyEpoch", JsonPrimitive(keyManager.activeKeyEpoch))
                                            put("packetBase64", JsonPrimitive(SyncCrypto.b64Encode(encoded.packet)))
                                        },
                                    )
                                },
                            )
                        },
                    )

                    val rejectedEntries = (pushResp["rejected"] as? JsonArray).orEmpty()
                    if (rejectedEntries.isNotEmpty()) {
                        val codes = rejectedEntries.mapNotNull { el ->
                            (el as? JsonObject)?.get("code")?.jsonPrimitive?.content
                        }.ifEmpty { listOf("PUSH_REJECTED") }
                        throw SyncTransportException(
                            SyncTransportErrorCode.INTEGRITY_ERROR,
                            "Peer rejected pushed operation batch: ${codes.joinToString(",")}",
                            retryable = true,
                        )
                    }

                    val acceptedHashes = (pushResp["acceptedHashes"] as? JsonArray)
                        ?.mapNotNull { it.jsonPrimitive.content }
                        ?.toSet()
                        .orEmpty()
                    val duplicateHashes = (pushResp["duplicateHashes"] as? JsonArray)
                        ?.mapNotNull { it.jsonPrimitive.content }
                        ?.toSet()
                        .orEmpty()
                    val packetAcknowledged = encoded.packetSha256 in acceptedHashes || encoded.packetSha256 in duplicateHashes
                    if (!packetAcknowledged) {
                        throw SyncTransportException(
                            SyncTransportErrorCode.INTEGRITY_ERROR,
                            "Peer did not accept pushed batch ${encoded.packetSha256.take(12)}",
                            retryable = true,
                        )
                    }

                    val serverReceivedVector = pushResp["serverReceivedVector"] as? JsonObject
                    val confirmedOps = if (serverReceivedVector != null) {
                        opsToPush.filter { op ->
                            val key = "${op.actorId}:${op.actorEpoch}"
                            val serverSeq = serverReceivedVector[key]?.jsonPrimitive?.longOrNull ?: 0L
                            serverSeq >= op.actorSequence
                        }
                    } else {
                        emptyList()
                    }

                    val confirmedVec = buildMap {
                        serverReceivedVector?.entries?.forEach { (k, v) ->
                            v.jsonPrimitive.longOrNull?.let { put(k, it) }
                        }
                        confirmedOps.forEach { op ->
                            val k = "${op.actorId}:${op.actorEpoch}"
                            put(k, maxOf(get(k) ?: 0L, op.actorSequence))
                        }
                    }
                    if (confirmedOps.isNotEmpty() || confirmedVec.isNotEmpty()) {
                        operationStore.recordDirectVectorAndAckOutbox(
                            scope = directScope,
                            ledgerId = ledgerId,
                            vector = confirmedVec,
                            explicitAckedOpIds = confirmedOps.map { it.operationId },
                        )
                    }
                    uploadedOps = confirmedOps.size

                    if (confirmedOps.size < opsToPush.size) {
                        throw SyncTransportException(
                            SyncTransportErrorCode.INTEGRITY_ERROR,
                            "Peer confirmed only ${confirmedOps.size}/${opsToPush.size} pushed operations; retaining unconfirmed outbox entries",
                            retryable = true,
                        )
                    }
                }
            }

            // 3. Pull missing operations & epoch bundles from Desktop
            var downloadedOps = 0
            var appliedOps = 0
            var pendingOps = 0
            var quarantinedConflicts = 0
            val receivedEpochBundles = mutableListOf<EpochRotationBundle>()

            if (availableForClient.isNotEmpty() || epochBundlesRequired.isNotEmpty()) {
                val incomingOps = mutableListOf<WireLedgerOperation>()
                val remaining = availableForClient.associateBy { it.actorId to it.actorEpoch }.toMutableMap()
                var epochs = epochBundlesRequired
                do {
                    val before = incomingOps.size
                    val pullResp = postAuthenticated(
                        "/v1/sync/pull",
                        buildJsonObject {
                            put("protocolVersion", JsonPrimitive(1))
                            put("ledgerId", JsonPrimitive(ledgerId))
                            put(
                                "requestedRanges",
                                json.parseToJsonElement(
                                    json.encodeToString(ListSerializer(ActorSeqRange.serializer()), remaining.values.toList()),
                                ),
                            )
                            put(
                                "requestedEpochBundles",
                                buildJsonArray { epochs.forEach { add(JsonPrimitive(it)) } },
                            )
                            put("maxBytes", JsonPrimitive(2 * 1024 * 1024))
                        },
                    )

                    pullResp["epochBundles"]?.jsonArray?.forEach { ebEl ->
                        val bJson = ebEl.jsonObject["bundleJson"] ?: return@forEach
                        val bundle = json.decodeFromString(EpochRotationBundle.serializer(), bJson.toString())
                        receivedEpochBundles += bundle
                        onEpochBundleReceived(bundle)
                    }

                    epochs = emptyList()
                    pullResp["batches"]?.jsonArray?.forEach { bEl ->
                        val bObj = bEl.jsonObject
                        val expectedHash = bObj.reqString("packetHash")
                        val packetBytes = SyncCrypto.b64Decode(bObj.reqString("packetBase64"))
                        if (SyncCrypto.sha256Hex(packetBytes) != expectedHash) {
                            throw SyncTransportException(SyncTransportErrorCode.INTEGRITY_ERROR, "Pulled batch SHA-256 mismatch", retryable = true)
                        }
                        val decoded = keyManager.decodePacket(packetBytes)
                        val env = json.decodeFromString(WireOpsEnvelope.serializer(), String(decoded.plaintext, Charsets.UTF_8))
                        if (decoded.header.kind != "op_batch") {
                            throw SyncTransportException(SyncTransportErrorCode.INTEGRITY_ERROR, "Operation batch expected")
                        }
                        for (op in env.operations) {
                            val actor = op.actorId to op.actorEpoch
                            val range = remaining[actor]
                            if (range == null || range.fromSeq != op.actorSequence) {
                                throw SyncTransportException(SyncTransportErrorCode.INTEGRITY_ERROR, "Unexpected operation sequence")
                            }
                            if (range.fromSeq >= range.toSeq) remaining.remove(actor)
                            else remaining[actor] = range.copy(fromSeq = range.fromSeq + 1)
                            incomingOps += op
                        }
                    }
                    if (remaining.isNotEmpty() && (pullResp["hasMore"]?.jsonPrimitive?.booleanOrNull != true || before == incomingOps.size)) {
                        throw SyncTransportException(SyncTransportErrorCode.NETWORK_ERROR, "Incomplete operation range")
                    }
                } while (remaining.isNotEmpty())
                downloadedOps = incomingOps.size

                if (incomingOps.isNotEmpty()) {
                    val outcome = mergeEngine.ingestOperations(incomingOps, transportId = id)
                    if (outcome.rejectedOperationIds.isNotEmpty()) {
                        throw SyncTransportException(SyncTransportErrorCode.INTEGRITY_ERROR, "Some operations could not be applied")
                    }
                    appliedOps = outcome.appliedOperationIds.size
                    pendingOps = outcome.pendingOperationIds.size
                    quarantinedConflicts = outcome.quarantinedConflictIds.size
                }
            }

            // 4. Send ACK with updated contiguous applied version vector
            val updatedVector = operationStore.computeContiguousVersionVector(onlyApplied = true)
            // Only confirm a checkpoint actually received, never a summary alone.
            val advertised = summary["latestCheckpoint"] as? JsonObject
            val serverLatestCpId = operationStore.getLatestCheckpoint()?.takeIf {
                advertised != null &&
                    it.checkpointId == advertised["checkpointId"]?.jsonPrimitive?.content &&
                    it.packetSha256 == advertised["packetSha256"]?.jsonPrimitive?.content
            }?.checkpointId
            postAuthenticated(
                "/v1/sync/ack",
                buildJsonObject {
                    put("protocolVersion", JsonPrimitive(1))
                    put("ledgerId", JsonPrimitive(ledgerId))
                    put(
                        "appliedVector",
                        buildJsonObject {
                            for ((k, v) in updatedVector) put(k, JsonPrimitive(v))
                        },
                    )
                    put("acknowledgedCheckpointId", serverLatestCpId?.let { JsonPrimitive(it) } ?: JsonNull)
                },
            )

            return DirectSyncRunOutcome(
                transportId = id,
                uploadedOps = uploadedOps,
                downloadedOps = downloadedOps,
                appliedOps = appliedOps,
                pendingOps = pendingOps,
                quarantinedConflicts = quarantinedConflicts,
                activeKeyEpoch = keyManager.activeKeyEpoch,
                receivedEpochBundles = receivedEpochBundles,
                completedAtUtc = nowProvider().toString(),
            )
        } finally {
            disconnect()
        }
    }

    override suspend fun discoverChanges(cursor: TransportCursor): DiscoveredChanges =
        DiscoveredChanges(emptyList(), null, false)

    override suspend fun upload(objects: List<EncryptedSyncObject>): List<UploadReceipt> = emptyList()

    override suspend fun download(refs: List<RemoteObjectRef>): List<DownloadedSyncObject> = emptyList()

    private suspend fun postRawJson(endpointPath: String, payload: JsonObject): JsonObject =
        executePost(endpointPath, payload.toString().toByteArray(Charsets.UTF_8), emptyMap())

    private suspend fun executePost(
        endpointPath: String,
        rawBody: ByteArray,
        extraHeaders: Map<String, String>,
    ): JsonObject = withContext(Dispatchers.IO) {
        val url = "$baseUrl$endpointPath"
        val reqBuilder = Request.Builder()
            .url(url)
            .post(rawBody.toRequestBody("application/json; charset=utf-8".toMediaType()))
        for ((k, v) in extraHeaders) reqBuilder.header(k, v)

        val response = try {
            client.newCall(reqBuilder.build()).execute()
        } catch (e: IOException) {
            throw SyncTransportException(SyncTransportErrorCode.NETWORK_ERROR, "Peer unreachable ($id): ${e.message}", retryable = true, cause = e)
        }

        response.use { resp ->
            if (resp.code in 300..399) {
                throw SyncTransportException(SyncTransportErrorCode.REDIRECT_BLOCKED, "3xx redirect blocked on $id", httpStatus = resp.code, retryable = false)
            }
            val text = resp.body?.string().orEmpty()
            val parsed = runCatching { json.parseToJsonElement(text).jsonObject }.getOrElse { JsonObject(emptyMap()) }
            if (!resp.isSuccessful) {
                val errCode = parsed["error"]?.jsonPrimitive?.content.orEmpty()
                val msg = parsed["message"]?.jsonPrimitive?.content ?: text.ifBlank { "HTTP ${resp.code}" }
                throw mapHttpError(resp.code, errCode, msg)
            }
            parsed
        }
    }

    private fun verifyServerRespSignature(resp: JsonObject, serverEdPubRaw: ByteArray) {
        val sig = resp["signatureB64"]?.jsonPrimitive?.content.orEmpty()
        val withoutSig = JsonObject(resp.filterKeys { it != "signatureB64" })
        val ok = SyncCrypto.verifyHandshakeTranscript("gildstep-handshake-resp-v1:", withoutSig, sig, serverEdPubRaw)
        if (!ok) {
            throw SyncTransportException(SyncTransportErrorCode.AUTH_REQUIRED, "Server handshake Ed25519 signature invalid", retryable = false)
        }
    }

    private fun mapHttpError(status: Int, code: String, message: String): SyncTransportException {
        val mapped = when {
            code == "DEVICE_REVOKED" -> SyncTransportErrorCode.DEVICE_REVOKED
            code == "REPLAY_DETECTED" -> SyncTransportErrorCode.REPLAY_DETECTED
            code == "LOCKED" || status == 423 -> SyncTransportErrorCode.LOCKED
            code == "DB_READONLY" -> SyncTransportErrorCode.DB_READONLY
            status == 401 || status == 403 -> SyncTransportErrorCode.AUTH_REQUIRED
            status == 404 -> SyncTransportErrorCode.NOT_FOUND
            status == 413 -> SyncTransportErrorCode.PAYLOAD_TOO_LARGE
            status == 429 -> SyncTransportErrorCode.RATE_LIMITED
            status >= 500 -> SyncTransportErrorCode.SERVER_ERROR
            else -> SyncTransportErrorCode.NETWORK_ERROR
        }
        return SyncTransportException(mapped, message, httpStatus = status)
    }

    private fun JsonObject.reqString(key: String): String =
        this[key]?.jsonPrimitive?.content
            ?: throw SyncTransportException(SyncTransportErrorCode.SERVER_ERROR, "Missing required response field '$key'", retryable = false)

    companion object {
        fun directDeliveryScopeKey(
            ledgerId: String,
            transportId: String,
            rawEndpointUrl: String,
            serverDeviceId: String = "",
        ): String {
            val normalizedEndpoint = rawEndpointUrl.trim().trimEnd('/')
            val normalizedServerDeviceId = serverDeviceId.trim()
            return "sync.delivery.direct." + SyncCrypto.sha256Hex(
                "$ledgerId:$transportId:$normalizedEndpoint:$normalizedServerDeviceId".toByteArray(Charsets.UTF_8),
            )
        }
    }
}
