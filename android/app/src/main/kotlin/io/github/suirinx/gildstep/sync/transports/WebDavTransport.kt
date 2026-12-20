package io.github.suirinx.gildstep.sync.transports

import io.github.suirinx.gildstep.sync.NetworkPolicies
import io.github.suirinx.gildstep.sync.NetworkPolicyId
import io.github.suirinx.gildstep.sync.NetworkPolicyViolationException
import io.github.suirinx.gildstep.sync.PolicyValidationOptions
import io.github.suirinx.gildstep.sync.protocol.SyncCrypto
import java.io.IOException
import java.net.URLDecoder
import java.net.URLEncoder
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody

/**
 * HTTPS WebDAV SyncTransport under isolated [NetworkPolicyId.WEBDAV_POLICY]:
 * - Enforces HTTPS (or explicit LAN HTTP opt-in), rejects URL-embedded credentials, rejects ALL 3xx redirects
 * - Enforces strict credential scope binding (`protocol|host|port|username|basePath`)
 * - Uses RFC 9110 `ETag` + `If-Match` / `If-None-Match: *` conditional writes (`412` -> `CONFLICT_412`)
 * - Zero-metadata opaque `.bin` object layout compatible with Desktop `WebDavTransport.ts`
 */
class WebDavTransport(
    rawBaseUrl: String,
    username: String,
    password: String,
    ledgerId: String,
    expectedCredentialBindingKey: String? = null,
    allowPlaintextLanHttp: Boolean = false,
    allowLoopbackForTest: Boolean = false,
    validationOptions: PolicyValidationOptions? = null,
    private val client: OkHttpClient = NetworkPolicies.buildClient(NetworkPolicyId.WEBDAV_POLICY),
    private val maxRetryAttempts: Int = 3,
    private val retryBaseDelayMs: Long = 200L,
) : SyncTransport {

    override val deliveryScope: String get() = credentialBindingKey
    override val id: String = "webdav"
    override val policy: NetworkPolicyId = NetworkPolicyId.WEBDAV_POLICY
    override val capabilities: SyncTransportCapabilities = SyncTransportCapabilities(
        supportsIncrementalChangeFeed = false,
        supportsResumableUpload = false,
        supportsDirectBidirectionalHttp = false,
        supportsConditionalWrite = true,
        maxBatchBytes = 256 * 1024,
    )

    val credentialBindingKey: String
    val opaqueVaultId: String
    private val baseUrl: String
    private val authHeader: String

    init {
        val opts = validationOptions ?: PolicyValidationOptions(
            allowLoopbackForTest = allowLoopbackForTest,
            allowPlaintextLanHttp = allowPlaintextLanHttp,
        )
        val validated = try {
            NetworkPolicies.assertOutboundUrl(policy, rawBaseUrl, opts)
        } catch (e: NetworkPolicyViolationException) {
            throw SyncTransportException(SyncTransportErrorCode.POLICY_VIOLATION, e.message, retryable = false, cause = e)
        }
        baseUrl = validated.toString().trimEnd('/')
        credentialBindingKey = NetworkPolicies.computeWebDavCredentialBindingKey(baseUrl, username)
        if (!expectedCredentialBindingKey.isNullOrBlank() && expectedCredentialBindingKey != credentialBindingKey) {
            throw SyncTransportException(
                SyncTransportErrorCode.POLICY_VIOLATION,
                "WebDAV credential scope mismatch (protocol/host/port/username/path binding violation)",
                retryable = false,
            )
        }
        opaqueVaultId = SyncTransportHelpers.computeOpaqueVaultId(ledgerId, "gildstep-webdav-vault")
        authHeader = "Basic ${SyncCrypto.b64Encode("$username:$password".toByteArray(Charsets.UTF_8))}"
    }

    fun getVaultRootUrl(): String = "$baseUrl/$opaqueVaultId"

    private fun objectUrl(kind: RemoteObjectKind, fileName: String): String =
        "${getVaultRootUrl()}/${kind.folderName}/${URLEncoder.encode(fileName, "UTF-8")}"

    override suspend fun connect() {
        ensureCollection(getVaultRootUrl())
        for (kind in RemoteObjectKind.entries) {
            ensureCollection("${getVaultRootUrl()}/${kind.folderName}")
        }
    }

    override suspend fun disconnect() = Unit

    override suspend fun discoverChanges(cursor: TransportCursor): DiscoveredChanges = withContext(Dispatchers.IO) {
        val refs = mutableListOf<RemoteObjectRef>()
        val propfindXml = """<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:getetag/><d:getcontentlength/></d:prop></d:propfind>"""
        for (kind in RemoteObjectKind.entries) {
            val url = "${getVaultRootUrl()}/${kind.folderName}/"
            val req = Request.Builder()
                .url(url)
                .method("PROPFIND", propfindXml.toRequestBody("application/xml; charset=utf-8".toMediaType()))
                .header("Authorization", authHeader)
                .header("Depth", "1")
                .build()
            executeDav(req).use { resp ->
                if (resp.code == 404) return@use
                if (resp.code != 207 && !resp.isSuccessful) {
                    throw mapDavStatus(resp.code, "PROPFIND ${kind.folderName} failed")
                }
                val xml = resp.body?.string().orEmpty()
                for (entry in parsePropfindResponses(xml)) {
                    val cleanHref = entry.href.trimEnd('/')
                    val fileName = cleanHref.substringAfterLast('/')
                    if (!fileName.endsWith(".bin")) continue
                    val objectId = "${kind.folderName}/$fileName"
                    refs += RemoteObjectRef(
                        kind = kind,
                        objectId = objectId,
                        etag = entry.etag,
                        sizeBytes = entry.sizeBytes,
                    )
                }
            }
        }
        DiscoveredChanges(refs = refs, nextChangeToken = null, fullRescanPerformed = true)
    }

    override suspend fun upload(objects: List<EncryptedSyncObject>): List<UploadReceipt> = withContext(Dispatchers.IO) {
        val receipts = mutableListOf<UploadReceipt>()
        for (obj in objects) {
            SyncTransportHelpers.assertOpaqueBinFilename(obj.objectName)
            val objectId = "${obj.kind.folderName}/${obj.objectName}"
            val reqBuilder = Request.Builder()
                .url(objectUrl(obj.kind, obj.objectName))
                .put(obj.bytes.toRequestBody("application/octet-stream".toMediaType()))
                .header("Authorization", authHeader)

            if (!obj.expectedEtag.isNullOrBlank()) {
                reqBuilder.header("If-Match", obj.expectedEtag)
            } else if (obj.kind == RemoteObjectKind.OP_BATCH || obj.kind == RemoteObjectKind.CHECKPOINT) {
                reqBuilder.header("If-None-Match", "*")
            }

            executeDav(reqBuilder.build()).use { resp ->
                if (resp.code == 412) {
                    if (obj.expectedEtag.isNullOrBlank() &&
                        (obj.kind == RemoteObjectKind.OP_BATCH || obj.kind == RemoteObjectKind.CHECKPOINT)
                    ) {
                        receipts += UploadReceipt(
                            objectId = objectId,
                            objectName = obj.objectName,
                            packetSha256 = obj.packetSha256,
                            etag = resp.header("ETag"),
                            alreadyExisted = true,
                        )
                        return@use
                    }
                    throw SyncTransportException(
                        SyncTransportErrorCode.CONFLICT_412,
                        "WebDAV conditional write failed (412 Precondition Failed) for $objectId",
                        httpStatus = 412,
                        retryable = false,
                    )
                }
                if (!resp.isSuccessful) {
                    throw mapDavStatus(resp.code, "PUT $objectId failed")
                }
                val newEtag = resp.header("ETag")
                receipts += UploadReceipt(
                    objectId = objectId,
                    objectName = obj.objectName,
                    packetSha256 = obj.packetSha256,
                    etag = newEtag,
                    alreadyExisted = false,
                )
            }
        }
        receipts
    }

    override suspend fun download(refs: List<RemoteObjectRef>): List<DownloadedSyncObject> = withContext(Dispatchers.IO) {
        val results = mutableListOf<DownloadedSyncObject>()
        for (ref in refs) {
            val req = Request.Builder()
                .url("${getVaultRootUrl()}/${ref.objectId}")
                .get()
                .header("Authorization", authHeader)
                .build()
            executeDav(req).use { resp ->
                if (resp.code == 404) return@use
                if (!resp.isSuccessful) throw mapDavStatus(resp.code, "GET ${ref.objectId} failed")
                val bytes = resp.body?.bytes() ?: ByteArray(0)
                val etag = resp.header("ETag") ?: ref.etag
                results += DownloadedSyncObject(
                    ref = ref,
                    bytes = bytes,
                    packetSha256 = SyncCrypto.sha256Hex(bytes),
                    etag = etag,
                )
            }
        }
        results
    }

    override suspend fun pruneObjects(refs: List<RemoteObjectRef>): Int = withContext(Dispatchers.IO) {
        var deleted = 0
        for (ref in refs) {
            val req = Request.Builder()
                .url("${getVaultRootUrl()}/${ref.objectId}")
                .delete()
                .header("Authorization", authHeader)
                .build()
            executeDav(req).use { resp ->
                if (resp.isSuccessful || resp.code == 404) {
                    deleted += 1
                }
            }
        }
        deleted
    }

    private suspend fun ensureCollection(url: String, depth: Int = 0): Unit = withContext(Dispatchers.IO) {
        val cleanUrl = url.trimEnd('/')
        val req = Request.Builder()
            .url(cleanUrl)
            .method("MKCOL", ByteArray(0).toRequestBody(null))
            .header("Authorization", authHeader)
            .build()
        val initialCode = executeDav(req).use { it.code }
        if (initialCode in setOf(200, 201, 204, 405)) {
            return@withContext
        }
        if (initialCode == 409 && depth < MAX_MKCOL_DEPTH) {
            // RFC 4918: HTTP 409 on MKCOL means one or more intermediate parent collections do not exist!
            val parentUrl = resolveParentCollectionUrl(cleanUrl)
            if (parentUrl != null && parentUrl != cleanUrl) {
                ensureCollection(parentUrl, depth + 1)
                val retryCode = executeDav(req).use { it.code }
                if (retryCode in setOf(200, 201, 204, 405)) {
                    return@withContext
                }
                throw mapDavStatus(retryCode, "MKCOL $cleanUrl failed after creating parent collections")
            }
        }
        throw mapDavStatus(initialCode, "MKCOL $cleanUrl failed")
    }

    private fun resolveParentCollectionUrl(url: String): String? {
        val parsed = url.toHttpUrlOrNull() ?: return null
        val nonEmptySegments = parsed.pathSegments.filter { it.isNotEmpty() }
        if (nonEmptySegments.size <= 1) return null
        val builder = parsed.newBuilder().encodedPath("/")
        for (seg in nonEmptySegments.dropLast(1)) {
            builder.addPathSegment(seg)
        }
        return builder.build().toString().trimEnd('/')
    }

    private suspend fun executeDav(req: Request): okhttp3.Response {
        val maxAttempts = maxRetryAttempts.coerceAtLeast(1)
        var attempt = 0
        while (true) {
            attempt += 1
            val resp = try {
                client.newCall(req).execute()
            } catch (e: IOException) {
                throw SyncTransportException(
                    SyncTransportErrorCode.NETWORK_ERROR,
                    "WebDAV network error: ${e.message}",
                    retryable = true,
                    cause = e,
                )
            }
            if (resp.code in 300..399) {
                val code = resp.code
                resp.close()
                throw SyncTransportException(
                    SyncTransportErrorCode.REDIRECT_BLOCKED,
                    "WebDAV 3xx redirect strictly blocked (HTTP $code)",
                    httpStatus = code,
                    retryable = false,
                )
            }
            if ((resp.code == 423 || resp.code == 503) && attempt < maxAttempts) {
                val retryAfterSec = resp.header("Retry-After")?.trim()?.toLongOrNull()
                val waitMs = if (retryAfterSec != null && retryAfterSec > 0L) {
                    (retryAfterSec * 1_000L).coerceAtMost(MAX_RETRY_BACKOFF_MS)
                } else {
                    (retryBaseDelayMs * (1L shl (attempt - 1).coerceAtMost(5))).coerceAtMost(MAX_RETRY_BACKOFF_MS)
                }
                resp.close()
                if (waitMs > 0L) delay(waitMs)
                continue
            }
            return resp
        }
    }

    private fun mapDavStatus(status: Int, msg: String): SyncTransportException {
        if (status == 423) {
            return SyncTransportException(
                code = SyncTransportErrorCode.LOCKED,
                message = "$msg (HTTP 423 Locked)",
                httpStatus = 423,
                retryable = true,
            )
        }
        val code = when {
            status == 401 || status == 403 -> SyncTransportErrorCode.AUTH_REQUIRED
            status == 404 -> SyncTransportErrorCode.NOT_FOUND
            status == 412 -> SyncTransportErrorCode.CONFLICT_412
            status == 429 -> SyncTransportErrorCode.RATE_LIMITED
            status == 507 -> SyncTransportErrorCode.QUOTA_EXCEEDED
            status >= 500 -> SyncTransportErrorCode.SERVER_ERROR
            else -> SyncTransportErrorCode.NETWORK_ERROR
        }
        return SyncTransportException(
            code = code,
            message = "$msg (HTTP $status)",
            httpStatus = status,
            retryable = status == 503 || status == 429 || status >= 500,
        )
    }

    companion object {
        private const val MAX_MKCOL_DEPTH = 12
        private const val MAX_RETRY_BACKOFF_MS = 5_000L
    }

    private data class PropfindEntry(val href: String, val etag: String?, val sizeBytes: Long?)

    private fun parsePropfindResponses(xml: String): List<PropfindEntry> {
        val respRe = Regex("<(?:[a-zA-Z0-9_-]+:)?response\\b[^>]*>([\\s\\S]*?)</(?:[a-zA-Z0-9_-]+:)?response>", RegexOption.IGNORE_CASE)
        val hrefRe = Regex("<(?:[a-zA-Z0-9_-]+:)?href\\b[^>]*>([^<]+)</(?:[a-zA-Z0-9_-]+:)?href>", RegexOption.IGNORE_CASE)
        val etagRe = Regex("<(?:[a-zA-Z0-9_-]+:)?getetag\\b[^>]*>([^<]+)</(?:[a-zA-Z0-9_-]+:)?getetag>", RegexOption.IGNORE_CASE)
        val sizeRe = Regex("<(?:[a-zA-Z0-9_-]+:)?getcontentlength\\b[^>]*>(\\d+)</(?:[a-zA-Z0-9_-]+:)?getcontentlength>", RegexOption.IGNORE_CASE)
        return respRe.findAll(xml).mapNotNull { m ->
            val block = m.groupValues[1]
            val href = hrefRe.find(block)?.groupValues?.get(1)?.trim() ?: return@mapNotNull null
            val etag = etagRe.find(block)?.groupValues?.get(1)?.trim()
            val size = sizeRe.find(block)?.groupValues?.get(1)?.toLongOrNull()
            PropfindEntry(
                href = runCatching { URLDecoder.decode(href, "UTF-8") }.getOrDefault(href),
                etag = etag,
                sizeBytes = size,
            )
        }.toList()
    }
}
