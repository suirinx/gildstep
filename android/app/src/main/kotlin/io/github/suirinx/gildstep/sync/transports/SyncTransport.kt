package io.github.suirinx.gildstep.sync.transports

import io.github.suirinx.gildstep.sync.NetworkPolicyId
import io.github.suirinx.gildstep.sync.protocol.SyncCrypto
import kotlinx.coroutines.delay

enum class SyncTransportErrorCode {
    AUTH_REQUIRED,
    AUTH_REVOKED,
    DEVICE_REVOKED,
    QUOTA_EXCEEDED,
    RATE_LIMITED,
    CONFLICT_412,
    TOKEN_EXPIRED,
    POLICY_VIOLATION,
    REDIRECT_BLOCKED,
    NETWORK_ERROR,
    SERVER_ERROR,
    NOT_FOUND,
    PAYLOAD_TOO_LARGE,
    INTEGRITY_ERROR,
    UPGRADE_REQUIRED,
    REPLAY_DETECTED,
    INVALID_ADMIN_SIGNATURE,
    LOCKED,
    DB_READONLY,
}

class SyncTransportException(
    val code: SyncTransportErrorCode,
    override val message: String,
    val httpStatus: Int? = null,
    val retryAfterMs: Long? = null,
    val retryable: Boolean = code in setOf(
        SyncTransportErrorCode.RATE_LIMITED,
        SyncTransportErrorCode.NETWORK_ERROR,
        SyncTransportErrorCode.SERVER_ERROR,
    ),
    cause: Throwable? = null,
) : RuntimeException(message, cause)

enum class RemoteObjectKind(val folderName: String) {
    BOOTSTRAP("bootstrap"),
    CHECKPOINT("checkpoints"),
    OP_BATCH("operations"),
    HEAD("heads"),
    ACK("acknowledgements");

    companion object {
        fun fromFolderName(folder: String): RemoteObjectKind? =
            entries.firstOrNull { it.folderName == folder }
    }
}

data class RemoteObjectRef(
    val kind: RemoteObjectKind,
    val objectId: String,
    val etag: String? = null,
    val sizeBytes: Long? = null,
)

data class TransportCursor(
    val remoteChangeToken: String? = null,
)

data class DiscoveredChanges(
    val refs: List<RemoteObjectRef>,
    val nextChangeToken: String?,
    val fullRescanPerformed: Boolean,
    val listingTruncated: Boolean = false,
)

data class EncryptedSyncObject(
    val kind: RemoteObjectKind,
    val objectName: String,
    val keyEpoch: Int,
    val packetSha256: String,
    val bytes: ByteArray,
    val expectedEtag: String? = null,
)

data class UploadReceipt(
    val objectId: String,
    val objectName: String,
    val packetSha256: String,
    val etag: String? = null,
    val alreadyExisted: Boolean = false,
)

data class DownloadedSyncObject(
    val ref: RemoteObjectRef,
    val bytes: ByteArray,
    val packetSha256: String,
    val etag: String? = null,
)

data class SyncTransportCapabilities(
    val supportsIncrementalChangeFeed: Boolean,
    val supportsResumableUpload: Boolean,
    val supportsDirectBidirectionalHttp: Boolean,
    val supportsConditionalWrite: Boolean,
    val maxBatchBytes: Int = 256 * 1024,
)

interface SyncTransport {
    /** Local-only target identity, hashed after connection before persisting progress. */
    val deliveryScope: String get() = id
    val id: String // "google_drive" | "tailscale" | "lan" | "webdav" | "folder_saf"
    val policy: NetworkPolicyId
    val capabilities: SyncTransportCapabilities

    suspend fun connect()
    suspend fun disconnect()
    suspend fun discoverChanges(cursor: TransportCursor): DiscoveredChanges
    suspend fun upload(objects: List<EncryptedSyncObject>): List<UploadReceipt>
    suspend fun download(refs: List<RemoteObjectRef>): List<DownloadedSyncObject>
    suspend fun pruneObjects(refs: List<RemoteObjectRef>): Int = 0
}

object SyncTransportHelpers {

    private val OPAQUE_BIN_NAME_RE = Regex("^[a-f0-9-]{8,64}\\.bin$")

    /**
     * Computes a zero-metadata opaque vault folder name (32 hex chars) matching Desktop `computeOpaqueVaultId`.
     */
    fun computeOpaqueVaultId(
        ledgerId: String,
        domain: String = "gildstep-gdrive-vault",
    ): String = SyncCrypto.sha256Hex("$domain:$ledgerId".toByteArray(Charsets.UTF_8)).take(32)

    /**
     * Computes a zero-metadata opaque per-device filename stem (32 hex chars) matching Desktop `computeOpaqueDeviceId`.
     */
    fun computeOpaqueDeviceId(deviceId: String, ledgerId: String): String =
        SyncCrypto.sha256Hex("gildstep-opaque-device:$ledgerId:$deviceId".toByteArray(Charsets.UTF_8)).take(32)

    fun assertOpaqueBinFilename(name: String) {
        if (!OPAQUE_BIN_NAME_RE.matches(name)) {
            throw SyncTransportException(
                code = SyncTransportErrorCode.POLICY_VIOLATION,
                message = "Remote filename '$name' violates zero-metadata opaque .bin naming rule",
                retryable = false,
            )
        }
    }

    suspend fun <T> withExponentialBackoff(
        maxAttempts: Int = 4,
        baseDelayMs: Long = 200L,
        sleepFn: suspend (Long) -> Unit = { delay(it) },
        block: suspend () -> T,
    ): T {
        var attempt = 0
        while (true) {
            attempt += 1
            try {
                return block()
            } catch (e: SyncTransportException) {
                if (!e.retryable || attempt >= maxAttempts) throw e
                val waitMs = e.retryAfterMs ?: (baseDelayMs * (1L shl (attempt - 1).coerceAtMost(5)))
                sleepFn(waitMs)
            }
        }
    }
}
