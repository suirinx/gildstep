package io.github.suirinx.gildstep.sync.transports

import io.github.suirinx.gildstep.sync.NetworkPolicies
import io.github.suirinx.gildstep.sync.NetworkPolicyId
import io.github.suirinx.gildstep.sync.NetworkPolicyViolationException
import io.github.suirinx.gildstep.sync.PolicyValidationOptions
import io.github.suirinx.gildstep.sync.protocol.SyncCrypto
import java.io.IOException
import java.net.URLEncoder
import java.util.UUID
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody

data class DriveFileBackupReceipt(
    val fileId: String,
    val fileName: String,
    val sizeBytes: Int,
    val sha256Hex: String,
)

data class ByoMigrationReceipt(
    val step1BackupSha256: String,
    val step2NewClientId: String,
    val step3UploadedCheckpointId: String,
    val step4VerifiedRoundTrip: Boolean,
    val step5FreshChangeToken: String?,
)

/**
 * Android Google Drive REST API v3 SyncTransport (Task 14-android & Spec §5.4):
 * - Enforces `NetworkPolicyId.GOOGLE_DRIVE_POLICY` (strict HTTPS to `www.googleapis.com`, zero 3xx redirects).
 * - Stores ONLY opaque `.bin` `GSOP1` packets under `appDataFolder/<opaque-vault-id>/{bootstrap,checkpoints,operations,heads,acknowledgements}/<random>.bin`
 *   matching Desktop `GoogleDriveTransport.ts`.
 * - Supports:
 *   1. `changes.list` incremental delta feed + automatic `410 Gone` / invalid-token full-rescan recovery
 *   2. `files.generateIds` pre-allocated idempotent uploads
 *   3. Multipart upload for op batches (64–256 KiB) & Chunked Resumable (`uploadType=resumable` + `308`) for checkpoints
 *   4. Explicit `401` refresh-and-retry, `403` split (`AUTH_REVOKED` vs `QUOTA_EXCEEDED` vs `RATE_LIMITED`), `429`/`5xx` exponential backoff
 *   5. Incremental opt-in `drive.file` encrypted `.gsbackup` export
 *   6. ACK-gated remote chunk pruning (`pruneObjects`)
 *   7. 5-step BYO Cloud Project Migration workflow
 */
class GoogleDriveTransport(
    private val ledgerId: String,
    private val oauthManager: GoogleDriveOAuthManager,
    private val driveApiBaseUrl: String = DEFAULT_DRIVE_API_BASE,
    private val driveUploadBaseUrl: String = DEFAULT_DRIVE_UPLOAD_BASE,
    private val resumableThresholdBytes: Int = 512 * 1024,
    private val resumableChunkSizeBytes: Int = 256 * 1024,
    private val validationOptions: PolicyValidationOptions = PolicyValidationOptions(),
    private val client: OkHttpClient = NetworkPolicies.buildClient(NetworkPolicyId.GOOGLE_DRIVE_POLICY),
) : SyncTransport {

    override val deliveryScope: String get() = vaultFolderId ?: opaqueVaultId
    override val id: String = "google_drive"
    override val policy: NetworkPolicyId = NetworkPolicyId.GOOGLE_DRIVE_POLICY
    override val capabilities: SyncTransportCapabilities = SyncTransportCapabilities(
        supportsIncrementalChangeFeed = true,
        supportsResumableUpload = true,
        supportsDirectBidirectionalHttp = false,
        supportsConditionalWrite = false,
        maxBatchBytes = 256 * 1024,
    )

    val opaqueVaultId: String = SyncTransportHelpers.computeOpaqueVaultId(ledgerId, "gildstep-gdrive-vault")

    private val apiBase = driveApiBaseUrl.trimEnd('/')
    private val uploadBase = driveUploadBaseUrl.trimEnd('/')
    private val json = Json {
        encodeDefaults = true
        ignoreUnknownKeys = true
    }

    private var vaultFolderId: String? = null
    private val subfolderIds = linkedMapOf<RemoteObjectKind, String>()
    private val preallocatedIds = ArrayDeque<String>()

    init {
        assertAllowedUrl(apiBase)
        assertAllowedUrl(uploadBase)
    }

    override suspend fun connect() {
        oauthManager.getValidAccessToken(forceRefresh = false)
        ensureVaultFolderHierarchy()
    }

    override suspend fun disconnect() {
        vaultFolderId = null
        subfolderIds.clear()
        preallocatedIds.clear()
    }

    /**
     * Discovers changes in `spaces=appDataFolder` via `changes.list`.
     * Automatically falls back to a full folder rescan on `410 Gone`, invalid pageToken, or null cursor!
     */
    override suspend fun discoverChanges(cursor: TransportCursor): DiscoveredChanges = withContext(Dispatchers.IO) {
        ensureVaultFolderHierarchy()
        val token = cursor.remoteChangeToken?.takeIf { it.isNotBlank() }
        if (token == null) {
            return@withContext performFullRescan()
        }

        val refs = mutableListOf<RemoteObjectRef>()
        var pageToken: String? = token
        var newStartToken: String? = null

        while (pageToken != null) {
            val url = "$apiBase/changes?spaces=appDataFolder&pageToken=${encode(pageToken)}&fields=nextPageToken,newStartPageToken,changes(fileId,removed,file(id,name,parents,size,md5Checksum,trashed))"
            val respObj = try {
                executeAuthorizedJson("GET", url)
            } catch (e: SyncTransportException) {
                if (e.code == SyncTransportErrorCode.TOKEN_EXPIRED || e.httpStatus == 410) {
                    return@withContext performFullRescan()
                }
                throw e
            }

            val changes = respObj["changes"]?.jsonArray ?: emptyList()
            for (el in changes) {
                val obj = el.jsonObject
                if (obj["removed"]?.jsonPrimitive?.booleanOrNull == true) continue
                val fileObj = obj["file"] as? JsonObject ?: continue
                if (fileObj["trashed"]?.jsonPrimitive?.booleanOrNull == true) continue
                val fileId = fileObj["id"]?.jsonPrimitive?.content ?: continue
                val name = fileObj["name"]?.jsonPrimitive?.content ?: continue
                if (!name.endsWith(".bin")) continue
                val parents = fileObj["parents"]?.jsonArray?.mapNotNull { it.jsonPrimitive.content } ?: emptyList()
                val kind = resolveKindFromParents(parents) ?: continue
                refs += RemoteObjectRef(
                    kind = kind,
                    objectId = fileId,
                    etag = fileObj["md5Checksum"]?.jsonPrimitive?.content,
                    sizeBytes = fileObj["size"]?.jsonPrimitive?.longOrNull,
                )
            }

            newStartToken = respObj["newStartPageToken"]?.jsonPrimitive?.content ?: newStartToken
            pageToken = respObj["nextPageToken"]?.jsonPrimitive?.content
        }

        DiscoveredChanges(
            refs = refs,
            nextChangeToken = newStartToken ?: token,
            fullRescanPerformed = false,
        )
    }

    override suspend fun upload(objects: List<EncryptedSyncObject>): List<UploadReceipt> = withContext(Dispatchers.IO) {
        ensureVaultFolderHierarchy()
        val receipts = mutableListOf<UploadReceipt>()
        for (obj in objects) {
            SyncTransportHelpers.assertOpaqueBinFilename(obj.objectName)
            val parentId = subfolderIds[obj.kind]
                ?: throw SyncTransportException(SyncTransportErrorCode.NOT_FOUND, "Drive subfolder missing for ${obj.kind}")

            // Idempotency check for immutable chunks/checkpoints
            val existing = findFileInFolder(parentId, obj.objectName)
            if (existing != null) {
                if (obj.kind == RemoteObjectKind.OP_BATCH || obj.kind == RemoteObjectKind.CHECKPOINT) {
                    receipts += UploadReceipt(
                        objectId = existing.first,
                        objectName = obj.objectName,
                        packetSha256 = obj.packetSha256,
                        etag = existing.second,
                        alreadyExisted = true,
                    )
                    continue
                } else {
                    // Mutable head/ack pointer: update existing file content
                    val updated = updateExistingMedia(existing.first, obj.bytes)
                    receipts += UploadReceipt(
                        objectId = existing.first,
                        objectName = obj.objectName,
                        packetSha256 = obj.packetSha256,
                        etag = updated,
                        alreadyExisted = false,
                    )
                    continue
                }
            }

            val preId = nextGeneratedId()
            val uploaded = if (obj.bytes.size >= resumableThresholdBytes || obj.kind == RemoteObjectKind.CHECKPOINT) {
                uploadResumable(preId, parentId, obj.objectName, obj.bytes)
            } else {
                uploadMultipart(preId, parentId, obj.objectName, obj.bytes)
            }
            receipts += UploadReceipt(
                objectId = uploaded.first,
                objectName = obj.objectName,
                packetSha256 = obj.packetSha256,
                etag = uploaded.second,
                alreadyExisted = false,
            )
        }
        receipts
    }

    override suspend fun download(refs: List<RemoteObjectRef>): List<DownloadedSyncObject> = withContext(Dispatchers.IO) {
        val out = mutableListOf<DownloadedSyncObject>()
        for (ref in refs) {
            val url = "$apiBase/files/${encode(ref.objectId)}?alt=media"
            val bytes = executeAuthorizedBytes("GET", url)
            out += DownloadedSyncObject(
                ref = ref,
                bytes = bytes,
                packetSha256 = SyncCrypto.sha256Hex(bytes),
                etag = ref.etag,
            )
        }
        out
    }

    override suspend fun pruneObjects(refs: List<RemoteObjectRef>): Int = withContext(Dispatchers.IO) {
        var deleted = 0
        for (ref in refs) {
            val url = "$apiBase/files/${encode(ref.objectId)}"
            try {
                executeAuthorizedRaw("DELETE", url, body = null)
                deleted += 1
            } catch (e: SyncTransportException) {
                if (e.code != SyncTransportErrorCode.NOT_FOUND) throw e
            }
        }
        deleted
    }

    /**
     * Incremental opt-in `drive.file` encrypted `.gsbackup` export (ONLY runs if user explicitly granted `drive.file`).
     */
    suspend fun exportGsbackupToDriveFile(
        fileName: String,
        encryptedGsbackupBytes: ByteArray,
    ): DriveFileBackupReceipt = withContext(Dispatchers.IO) {
        require(fileName.endsWith(".gsbackup")) { "Exported backup file must end with .gsbackup" }
        if (!oauthManager.hasDriveFileScope()) {
            throw SyncTransportException(
                SyncTransportErrorCode.AUTH_REQUIRED,
                "Incremental drive.file scope not granted; request opt-in permission before exporting .gsbackup",
                retryable = false,
            )
        }
        val preId = nextGeneratedId()
        val (fileId, _) = uploadMultipart(
            fileId = preId,
            parentId = null,
            fileName = fileName,
            bytes = encryptedGsbackupBytes,
            mimeType = "application/octet-stream",
        )
        DriveFileBackupReceipt(
            fileId = fileId,
            fileName = fileName,
            sizeBytes = encryptedGsbackupBytes.size,
            sha256Hex = SyncCrypto.sha256Hex(encryptedGsbackupBytes),
        )
    }

    /**
     * 5-step BYO Cloud Project Migration workflow (Spec §5.4 & Task 14-android):
     * 1. Produce encrypted `.gsbackup` local safety snapshot
     * 2. Switch to new BYO Android Client ID & clear old session tokens (caller supplies fresh auth callback)
     * 3. Upload full-history compacted checkpoint to the new project's `appDataFolder`
     * 4. Download back & verify SHA-256 round-trip integrity
     * 5. Fetch fresh `startPageToken` so incremental change feed starts cleanly
     */
    suspend fun executeByoProjectMigration(
        newByoClientId: String,
        createPreMigrationBackup: suspend () -> ByteArray,
        authenticateNewProject: suspend () -> Unit,
        buildFullCheckpointPacket: suspend () -> Pair<String, ByteArray>,
    ): ByoMigrationReceipt {
        // Step 1: Mandatory encrypted safety snapshot BEFORE disconnecting old cloud project
        val backupBytes = createPreMigrationBackup()
        val backupSha = SyncCrypto.sha256Hex(backupBytes)

        // Step 2: Switch BYO Client ID, clear cached Drive folder handles & authenticate new project
        disconnect()
        oauthManager.clearSession()
        oauthManager.setByoClientId(newByoClientId)
        authenticateNewProject()
        connect()

        // Step 3: Upload full-history checkpoint into new project's appDataFolder
        val (cpId, cpPacket) = buildFullCheckpointPacket()
        val cpSha = SyncCrypto.sha256Hex(cpPacket)
        val objName = "${cpSha.take(32)}.bin"
        val receipts = upload(
            listOf(
                EncryptedSyncObject(
                    kind = RemoteObjectKind.CHECKPOINT,
                    objectName = objName,
                    keyEpoch = 1,
                    packetSha256 = cpSha,
                    bytes = cpPacket,
                ),
            ),
        )
        val uploadedId = receipts.first().objectId

        // Step 4: Round-trip download & SHA-256 verification
        val downloaded = download(listOf(RemoteObjectRef(RemoteObjectKind.CHECKPOINT, uploadedId)))
        val verified = downloaded.firstOrNull()?.packetSha256 == cpSha
        if (!verified) {
            throw SyncTransportException(SyncTransportErrorCode.INTEGRITY_ERROR, "BYO migration checkpoint verification failed", retryable = false)
        }

        // Step 5: Obtain fresh startPageToken on new project
        val freshToken = fetchStartPageToken()

        return ByoMigrationReceipt(
            step1BackupSha256 = backupSha,
            step2NewClientId = newByoClientId,
            step3UploadedCheckpointId = cpId,
            step4VerifiedRoundTrip = true,
            step5FreshChangeToken = freshToken,
        )
    }

    private suspend fun performFullRescan(): DiscoveredChanges {
        // Capture before listing: concurrent writes are replayed by the incremental feed.
        val startToken = fetchStartPageToken()
        val refs = mutableListOf<RemoteObjectRef>()
        for (kind in RemoteObjectKind.entries) {
            val folderId = subfolderIds[kind] ?: continue
            val q = "'$folderId' in parents and trashed = false"
            val base = "$apiBase/files?spaces=appDataFolder&q=${encode(q)}&fields=nextPageToken,files(id,name,size,md5Checksum)"
            var page: String? = null
            val visited = mutableSetOf<String>()
            do {
                val resp = executeAuthorizedJson("GET", base + (page?.let { "&pageToken=${encode(it)}" } ?: ""))
                resp["files"]?.jsonArray?.forEach { el ->
                    val obj = el.jsonObject
                    val id = obj["id"]?.jsonPrimitive?.content ?: return@forEach
                    val name = obj["name"]?.jsonPrimitive?.content ?: return@forEach
                    if (!name.endsWith(".bin")) return@forEach
                    refs += RemoteObjectRef(
                        kind = kind,
                        objectId = id,
                        etag = obj["md5Checksum"]?.jsonPrimitive?.content,
                        sizeBytes = obj["size"]?.jsonPrimitive?.longOrNull,
                    )
                }
                page = resp["nextPageToken"]?.jsonPrimitive?.content?.takeIf { it.isNotBlank() }
                if (page != null && !visited.add(page)) {
                    throw SyncTransportException(SyncTransportErrorCode.SERVER_ERROR, "Repeated listing page")
                }
            } while (page != null)
        }
        return DiscoveredChanges(
            refs = refs,
            nextChangeToken = startToken,
            fullRescanPerformed = true,
        )
    }

    private suspend fun fetchStartPageToken(): String? {
        val resp = executeAuthorizedJson("GET", "$apiBase/changes/startPageToken?spaces=appDataFolder")
        return resp["startPageToken"]?.jsonPrimitive?.content
    }

    private suspend fun ensureVaultFolderHierarchy() {
        if (vaultFolderId != null && subfolderIds.size == RemoteObjectKind.entries.size) return
        val vId = findOrCreateFolder(parentId = "appDataFolder", name = opaqueVaultId)
        vaultFolderId = vId
        for (kind in RemoteObjectKind.entries) {
            subfolderIds[kind] = findOrCreateFolder(parentId = vId, name = kind.folderName)
        }
    }

    private suspend fun findOrCreateFolder(parentId: String, name: String): String {
        val q = "name = '$name' and '$parentId' in parents and mimeType = '$FOLDER_MIME' and trashed = false"
        val listUrl = "$apiBase/files?spaces=appDataFolder&q=${encode(q)}&fields=files(id,name)"
        val listed = executeAuthorizedJson("GET", listUrl)
        val existingId = listed["files"]?.jsonArray?.firstOrNull()?.jsonObject?.get("id")?.jsonPrimitive?.content
        if (existingId != null) return existingId

        val meta = buildJsonObject {
            put("name", JsonPrimitive(name))
            put("mimeType", JsonPrimitive(FOLDER_MIME))
            put("parents", buildJsonArray { add(JsonPrimitive(parentId)) })
        }
        val created = executeAuthorizedJson(
            method = "POST",
            url = "$apiBase/files?fields=id",
            jsonBody = meta.toString(),
        )
        return created["id"]?.jsonPrimitive?.content
            ?: throw SyncTransportException(SyncTransportErrorCode.SERVER_ERROR, "Drive folder creation missing id")
    }

    private suspend fun findFileInFolder(parentId: String, fileName: String): Pair<String, String?>? {
        val q = "name = '$fileName' and '$parentId' in parents and trashed = false"
        val url = "$apiBase/files?spaces=appDataFolder&q=${encode(q)}&fields=files(id,md5Checksum)"
        val resp = executeAuthorizedJson("GET", url)
        val first = resp["files"]?.jsonArray?.firstOrNull()?.jsonObject ?: return null
        val id = first["id"]?.jsonPrimitive?.content ?: return null
        return id to first["md5Checksum"]?.jsonPrimitive?.content
    }

    private suspend fun nextGeneratedId(): String {
        if (preallocatedIds.isEmpty()) {
            val url = "$apiBase/files/generateIds?count=10&space=appDataFolder"
            val resp = executeAuthorizedJson("GET", url)
            resp["ids"]?.jsonArray?.mapNotNull { it.jsonPrimitive.content }?.forEach {
                preallocatedIds.addLast(it)
            }
        }
        return preallocatedIds.removeFirstOrNull() ?: UUID.randomUUID().toString().replace("-", "")
    }

    private suspend fun uploadMultipart(
        fileId: String,
        parentId: String?,
        fileName: String,
        bytes: ByteArray,
        mimeType: String = "application/octet-stream",
    ): Pair<String, String?> {
        val boundary = "gildstep-${UUID.randomUUID().toString().replace("-", "").take(16)}"
        val metadata = buildJsonObject {
            put("id", JsonPrimitive(fileId))
            put("name", JsonPrimitive(fileName))
            if (parentId != null) {
                put("parents", buildJsonArray { add(JsonPrimitive(parentId)) })
            }
        }.toString()

        val prefix = buildString {
            append("--").append(boundary).append("\r\n")
            append("Content-Type: application/json; charset=UTF-8\r\n\r\n")
            append(metadata).append("\r\n")
            append("--").append(boundary).append("\r\n")
            append("Content-Type: ").append(mimeType).append("\r\n\r\n")
        }.toByteArray(Charsets.UTF_8)
        val suffix = "\r\n--$boundary--\r\n".toByteArray(Charsets.UTF_8)
        val bodyBytes = prefix + bytes + suffix

        val url = "$uploadBase/files?uploadType=multipart&fields=id,md5Checksum"
        val resp = executeAuthorizedRaw(
            method = "POST",
            url = url,
            body = bodyBytes,
            contentType = "multipart/related; boundary=$boundary",
        )
        val obj = runCatching { json.parseToJsonElement(String(resp.body, Charsets.UTF_8)).jsonObject }.getOrNull()
        val id = obj?.get("id")?.jsonPrimitive?.content ?: fileId
        return id to obj?.get("md5Checksum")?.jsonPrimitive?.content
    }

    private suspend fun updateExistingMedia(fileId: String, bytes: ByteArray): String? {
        val url = "$uploadBase/files/${encode(fileId)}?uploadType=media&fields=id,md5Checksum"
        val resp = executeAuthorizedRaw("PATCH", url, body = bytes, contentType = "application/octet-stream")
        val obj = runCatching { json.parseToJsonElement(String(resp.body, Charsets.UTF_8)).jsonObject }.getOrNull()
        return obj?.get("md5Checksum")?.jsonPrimitive?.content
    }

    /**
     * Chunked resumable upload (`uploadType=resumable` + `308 Resume Incomplete` continuation)
     * for large full-history compacted checkpoints.
     */
    private suspend fun uploadResumable(
        fileId: String,
        parentId: String,
        fileName: String,
        bytes: ByteArray,
    ): Pair<String, String?> {
        val metadata = buildJsonObject {
            put("id", JsonPrimitive(fileId))
            put("name", JsonPrimitive(fileName))
            put("parents", buildJsonArray { add(JsonPrimitive(parentId)) })
        }.toString()

        val initUrl = "$uploadBase/files?uploadType=resumable&fields=id,md5Checksum"
        val initResp = executeAuthorizedRaw(
            method = "POST",
            url = initUrl,
            body = metadata.toByteArray(Charsets.UTF_8),
            contentType = "application/json; charset=UTF-8",
            extraHeaders = mapOf(
                "X-Upload-Content-Type" to "application/octet-stream",
                "X-Upload-Content-Length" to bytes.size.toString(),
            ),
        )
        val sessionUri = initResp.headers["Location"] ?: initResp.headers["location"]
            ?: throw SyncTransportException(SyncTransportErrorCode.SERVER_ERROR, "Resumable upload missing Location header")
        assertAllowedUrl(sessionUri)

        var offset = 0
        val total = bytes.size
        while (offset < total) {
            val endExclusive = (offset + resumableChunkSizeBytes).coerceAtMost(total)
            val chunk = bytes.copyOfRange(offset, endExclusive)
            val contentRange = "bytes $offset-${endExclusive - 1}/$total"
            val chunkResp = executeAuthorizedRaw(
                method = "PUT",
                url = sessionUri,
                body = chunk,
                contentType = "application/octet-stream",
                extraHeaders = mapOf("Content-Range" to contentRange),
                allow308Resume = true,
            )
            if (chunkResp.statusCode == 308) {
                val rangeHeader = chunkResp.headers["Range"] ?: chunkResp.headers["range"]
                offset = parseNextOffsetFromRange(rangeHeader, endExclusive)
            } else {
                val obj = runCatching { json.parseToJsonElement(String(chunkResp.body, Charsets.UTF_8)).jsonObject }.getOrNull()
                return (obj?.get("id")?.jsonPrimitive?.content ?: fileId) to obj?.get("md5Checksum")?.jsonPrimitive?.content
            }
        }
        return fileId to null
    }

    private fun parseNextOffsetFromRange(rangeHeader: String?, fallback: Int): Int {
        if (rangeHeader.isNullOrBlank()) return fallback
        val dashIdx = rangeHeader.indexOf('-')
        if (dashIdx < 0) return fallback
        val endByte = rangeHeader.substring(dashIdx + 1).trim().toIntOrNull() ?: return fallback
        return endByte + 1
    }

    private fun resolveKindFromParents(parents: List<String>): RemoteObjectKind? {
        for ((kind, folderId) in subfolderIds) {
            if (folderId in parents) return kind
        }
        return null
    }

    private suspend fun executeAuthorizedJson(
        method: String,
        url: String,
        jsonBody: String? = null,
    ): JsonObject {
        val raw = executeAuthorizedRaw(
            method = method,
            url = url,
            body = jsonBody?.toByteArray(Charsets.UTF_8),
            contentType = if (jsonBody != null) "application/json; charset=UTF-8" else null,
        )
        val text = String(raw.body, Charsets.UTF_8)
        return runCatching { json.parseToJsonElement(text).jsonObject }
            .getOrElse { JsonObject(emptyMap()) }
    }

    private suspend fun executeAuthorizedBytes(method: String, url: String): ByteArray =
        executeAuthorizedRaw(method = method, url = url, body = null).body

    private data class RawHttpResp(
        val statusCode: Int,
        val body: ByteArray,
        val headers: Map<String, String>,
    )

    private suspend fun executeAuthorizedRaw(
        method: String,
        url: String,
        body: ByteArray?,
        contentType: String? = null,
        extraHeaders: Map<String, String> = emptyMap(),
        allow308Resume: Boolean = false,
    ): RawHttpResp {
        assertAllowedUrl(url)
        var didRefresh401 = false
        return SyncTransportHelpers.withExponentialBackoff(maxAttempts = 4, baseDelayMs = 150L) {
            val token = oauthManager.getValidAccessToken(forceRefresh = didRefresh401)
            val reqBuilder = Request.Builder()
                .url(url)
                .header("Authorization", "Bearer $token")
            for ((k, v) in extraHeaders) reqBuilder.header(k, v)

            val mediaType = contentType?.toMediaType()
            val reqBody = body?.toRequestBody(mediaType)
            when (method.uppercase()) {
                "GET" -> reqBuilder.get()
                "DELETE" -> reqBuilder.delete()
                "POST" -> reqBuilder.post(reqBody ?: ByteArray(0).toRequestBody(mediaType))
                "PUT" -> reqBuilder.put(reqBody ?: ByteArray(0).toRequestBody(mediaType))
                "PATCH" -> reqBuilder.patch(reqBody ?: ByteArray(0).toRequestBody(mediaType))
                else -> reqBuilder.method(method.uppercase(), reqBody)
            }

            val response = try {
                client.newCall(reqBuilder.build()).execute()
            } catch (e: IOException) {
                throw SyncTransportException(SyncTransportErrorCode.NETWORK_ERROR, "Google Drive network error: ${e.message}", retryable = true, cause = e)
            }

            response.use { resp ->
                val respBytes = resp.body?.bytes() ?: ByteArray(0)
                val headersMap = linkedMapOf<String, String>()
                for (i in 0 until resp.headers.size) {
                    headersMap[resp.headers.name(i)] = resp.headers.value(i)
                }

                if (allow308Resume && resp.code == 308) {
                    return@withExponentialBackoff RawHttpResp(308, respBytes, headersMap)
                }
                if (resp.code in 300..399) {
                    throw SyncTransportException(SyncTransportErrorCode.REDIRECT_BLOCKED, "3xx redirect blocked on Google Drive", httpStatus = resp.code, retryable = false)
                }
                if (resp.code == 401) {
                    if (!didRefresh401) {
                        didRefresh401 = true
                        oauthManager.refreshAccessToken()
                        throw SyncTransportException(SyncTransportErrorCode.RATE_LIMITED, "401 token expired; refreshing once", httpStatus = 401, retryAfterMs = 1L, retryable = true)
                    }
                    throw SyncTransportException(SyncTransportErrorCode.AUTH_REVOKED, "Google Drive authorization revoked (401)", httpStatus = 401, retryable = false)
                }
                if (!resp.isSuccessful) {
                    throw mapDriveError(resp.code, String(respBytes, Charsets.UTF_8), resp.header("Retry-After"))
                }
                RawHttpResp(resp.code, respBytes, headersMap)
            }
        }
    }

    private fun mapDriveError(status: Int, bodyText: String, retryAfterHeader: String?): SyncTransportException {
        val reason = extractGoogleErrorReason(bodyText)
        val retryAfterMs = retryAfterHeader?.toLongOrNull()?.times(1000L)
        return when (status) {
            403 -> when {
                reason.contains("quota", ignoreCase = true) || reason.contains("storageQuotaExceeded", ignoreCase = true) ->
                    SyncTransportException(SyncTransportErrorCode.QUOTA_EXCEEDED, "Google Drive storage quota exceeded ($reason)", httpStatus = 403, retryable = false)
                reason.contains("rateLimit", ignoreCase = true) || reason.contains("userRateLimit", ignoreCase = true) ->
                    SyncTransportException(SyncTransportErrorCode.RATE_LIMITED, "Google Drive rate limited ($reason)", httpStatus = 403, retryAfterMs = retryAfterMs, retryable = true)
                else ->
                    SyncTransportException(SyncTransportErrorCode.AUTH_REVOKED, "Google Drive permission revoked or forbidden ($reason)", httpStatus = 403, retryable = false)
            }
            404 -> SyncTransportException(SyncTransportErrorCode.NOT_FOUND, "Drive resource not found (404)", httpStatus = 404, retryable = false)
            410 -> SyncTransportException(SyncTransportErrorCode.TOKEN_EXPIRED, "Drive change token expired (410 Gone)", httpStatus = 410, retryable = false)
            429 -> SyncTransportException(SyncTransportErrorCode.RATE_LIMITED, "Google Drive throttled (429)", httpStatus = 429, retryAfterMs = retryAfterMs, retryable = true)
            in 500..599 -> SyncTransportException(SyncTransportErrorCode.SERVER_ERROR, "Google Drive server error ($status)", httpStatus = status, retryable = true)
            else -> {
                if (reason.contains("invalidPageToken", ignoreCase = true)) {
                    SyncTransportException(SyncTransportErrorCode.TOKEN_EXPIRED, "Drive change token invalid ($reason)", httpStatus = status, retryable = false)
                } else {
                    SyncTransportException(SyncTransportErrorCode.NETWORK_ERROR, "Google Drive HTTP $status ($reason)", httpStatus = status, retryable = false)
                }
            }
        }
    }

    private fun extractGoogleErrorReason(bodyText: String): String {
        val obj = runCatching { json.parseToJsonElement(bodyText).jsonObject }.getOrNull() ?: return bodyText.take(120)
        val errObj = obj["error"] as? JsonObject ?: return bodyText.take(120)
        val errorsArr = errObj["errors"]?.jsonArray
        val firstReason = errorsArr?.firstOrNull()?.jsonObject?.get("reason")?.jsonPrimitive?.content
        return firstReason ?: errObj["message"]?.jsonPrimitive?.content ?: bodyText.take(120)
    }

    private fun assertAllowedUrl(url: String) {
        try {
            NetworkPolicies.assertOutboundUrl(NetworkPolicyId.GOOGLE_DRIVE_POLICY, url, validationOptions)
        } catch (e: NetworkPolicyViolationException) {
            throw SyncTransportException(SyncTransportErrorCode.POLICY_VIOLATION, e.message, retryable = false, cause = e)
        }
    }

    private fun encode(v: String): String = URLEncoder.encode(v, "UTF-8")

    companion object {
        const val DEFAULT_DRIVE_API_BASE = "https://www.googleapis.com/drive/v3"
        const val DEFAULT_DRIVE_UPLOAD_BASE = "https://www.googleapis.com/upload/drive/v3"
        private const val FOLDER_MIME = "application/vnd.google-apps.folder"
    }
}
