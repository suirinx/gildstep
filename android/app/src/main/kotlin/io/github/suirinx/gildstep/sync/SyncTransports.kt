package io.github.suirinx.gildstep.sync

import android.content.Context
import android.net.Uri
import androidx.documentfile.provider.DocumentFile
import io.github.suirinx.gildstep.crypto.DecodedHfProj
import io.github.suirinx.gildstep.crypto.EncodedHfDraft
import io.github.suirinx.gildstep.crypto.MobileSyncCrypto
import io.github.suirinx.gildstep.model.MobileDraftPayloadV1
import io.github.suirinx.gildstep.model.MobileProjectionManifestV1
import io.github.suirinx.gildstep.model.MobileSyncConstants
import io.github.suirinx.gildstep.model.PairingConfig
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import java.net.URI
import java.net.URLEncoder
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import okhttp3.Credentials
import okhttp3.HttpUrl
import okhttp3.Interceptor
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response

enum class SyncTransportErrorCode {
    INSECURE_TRANSPORT,
    LINK_LOCAL_BLOCKED,
    REDIRECT_BLOCKED,
    UNAUTHORIZED,
    RATE_LIMITED,
    NOT_FOUND,
    HTTP_ERROR,
    INTEGRITY_MISMATCH,
    PAYLOAD_TOO_LARGE,
    PRECONDITION_RETRY_EXHAUSTED,
    DIRECTORY_UNAVAILABLE,
    IO_ERROR,
}

class SyncTransportException(
    val code: SyncTransportErrorCode,
    override val message: String,
    val httpStatus: Int? = null,
    override val cause: Throwable? = null,
) : IOException(message, cause)

sealed interface PullProjectionResult {
    data class NotModified(val etag: String?) : PullProjectionResult

    data class Updated(
        val manifest: MobileProjectionManifestV1,
        val decoded: DecodedHfProj,
        val etag: String?,
    ) : PullProjectionResult

    data class RevisionHashConflict(
        val manifest: MobileProjectionManifestV1,
        val expectedSha256: String,
        val remoteSha256: String,
    ) : PullProjectionResult
}

data class PushDraftResult(
    val encoded: EncodedHfDraft,
    val finalSeq: Int,
    val alreadyExists: Boolean = false,
)

interface SyncTransport {
    suspend fun pullProjection(
        passphrase: String,
        lastLoadedRevision: Long,
        lastLoadedSha256: String?,
        lastEtag: String?,
        allowReplaceSameRevisionConflict: Boolean = false,
    ): PullProjectionResult

    suspend fun pushDraft(
        draftPayload: MobileDraftPayloadV1,
        initialSeq: Int,
        passphrase: String,
        maxRetries: Int = 5,
    ): PushDraftResult
}

/**
 * Shared network host invariant:
 * - ALWAYS rejects link-local addresses (`169.254.0.0/16`, `fe80::/10`) to defend against SSRF.
 * - Allows ONLY RFC1918 private LAN (`10/8`, `172.16/12`, `192.168/16`) and loopback (`127.0.0.1`, `localhost`, `::1`).
 * - Rejects all public IP addresses and public domains.
 */
fun isAllowedLanHost(host: String): Boolean = MobileSyncCrypto.isAllowedLanHost(host)

fun isLinkLocalHost(host: String): Boolean {
    val lower = host.trim().removePrefix("[").removeSuffix("]").lowercase()
    return lower.startsWith("169.254.") || lower.startsWith("fe80:")
}

/**
 * Fail-closed OkHttp network interceptor enforcing the cleartext & SSRF security invariant
 * documented in `res/xml/network_security_config.xml`:
 * - Blocks link-local (`169.254.*`, `fe80:*`) on ALL schemes.
 * - Blocks embedded URL credentials (`username`/`password`).
 * - Enforces HTTPS for all public hosts; allows HTTP ONLY when [allowLocalHttp] is true AND
 *   [isAllowedLanHost] returns true.
 */
internal class StrictTransportSecurityInterceptor(
    private val allowLocalHttp: Boolean,
    private val requireLanHostOnly: Boolean = false,
) : Interceptor {
    override fun intercept(chain: Interceptor.Chain): Response {
        val request = chain.request()
        enforceUrlPolicy(
            url = request.url,
            allowLocalHttp = allowLocalHttp,
            requireLanHostOnly = requireLanHostOnly,
        )
        return chain.proceed(request)
    }

    companion object {
        fun enforceUrlPolicy(
            url: HttpUrl,
            allowLocalHttp: Boolean,
            requireLanHostOnly: Boolean = false,
        ) {
            if (url.username.isNotEmpty() || url.password.isNotEmpty()) {
                throw SyncTransportException(
                    SyncTransportErrorCode.INSECURE_TRANSPORT,
                    "Embedded URL credentials are strictly forbidden",
                )
            }
            val host = url.host
            if (isLinkLocalHost(host)) {
                throw SyncTransportException(
                    SyncTransportErrorCode.LINK_LOCAL_BLOCKED,
                    "Link-local host '$host' is blocked by SSRF protection",
                )
            }
            if (requireLanHostOnly && !isAllowedLanHost(host)) {
                throw SyncTransportException(
                    SyncTransportErrorCode.INSECURE_TRANSPORT,
                    "LAN sync host '$host' must be an RFC1918 or loopback address",
                )
            }
            if (!url.isHttps) {
                if (!allowLocalHttp || !isAllowedLanHost(host)) {
                    throw SyncTransportException(
                        SyncTransportErrorCode.INSECURE_TRANSPORT,
                        "Cleartext HTTP is strictly blocked for host '$host' (HTTPS required)",
                    )
                }
            }
        }
    }
}

private object TransportHelpers {
    val OCTET_STREAM = "application/octet-stream".toMediaType()
    val EMPTY_BODY = ByteArray(0).toRequestBody(null)
    val lenJson = Json { ignoreUnknownKeys = true }

    fun buildHardenedClient(
        baseClient: OkHttpClient?,
        allowLocalHttp: Boolean,
        requireLanHostOnly: Boolean = false,
    ): OkHttpClient {
        val builder = baseClient?.newBuilder() ?: OkHttpClient.Builder()
        return builder
            .followRedirects(false)
            .followSslRedirects(false)
            .connectTimeout(10, TimeUnit.SECONDS)
            .readTimeout(20, TimeUnit.SECONDS)
            .writeTimeout(20, TimeUnit.SECONDS)
            .callTimeout(30, TimeUnit.SECONDS)
            .addInterceptor(StrictTransportSecurityInterceptor(allowLocalHttp, requireLanHostOnly))
            .build()
    }

    fun sanitizeEtag(raw: String?): String? {
        val trimmed = raw?.trim() ?: return null
        if (trimmed.isEmpty() || trimmed.length > 256) return null
        if (trimmed.any { it.code < 0x20 || it.code == 0x7F }) return null
        return trimmed
    }

    fun readBoundedBytes(stream: InputStream, maxBytes: Int, label: String): ByteArray {
        val out = ByteArrayOutputStream()
        val buf = ByteArray(8192)
        var total = 0
        while (true) {
            val n = stream.read(buf)
            if (n == -1) break
            total += n
            if (total > maxBytes) {
                throw SyncTransportException(
                    SyncTransportErrorCode.PAYLOAD_TOO_LARGE,
                    "$label exceeded maximum allowed size ($maxBytes bytes)",
                )
            }
            out.write(buf, 0, n)
        }
        return out.toByteArray()
    }

    fun verifyAndDecodeProjection(
        manifest: MobileProjectionManifestV1,
        frameBytes: ByteArray,
        passphrase: String,
    ): DecodedHfProj {
        if (frameBytes.size.toLong() != manifest.sizeBytes) {
            throw SyncTransportException(
                SyncTransportErrorCode.INTEGRITY_MISMATCH,
                "Projection size mismatch: expected ${manifest.sizeBytes} bytes, got ${frameBytes.size}",
            )
        }
        val actualSha = MobileSyncCrypto.sha256Hex(frameBytes)
        if (actualSha != manifest.sha256) {
            throw SyncTransportException(
                SyncTransportErrorCode.INTEGRITY_MISMATCH,
                "Projection SHA-256 mismatch: expected ${manifest.sha256}, got $actualSha",
            )
        }
        val decoded = MobileSyncCrypto.decodeHfProj(frameBytes, passphrase)
        if (decoded.header.profile != "real" ||
            decoded.header.sourceLedgerRevision != manifest.revision ||
            decoded.header.sourceLedgerSha256 != manifest.sourceLedgerSha256
        ) {
            throw SyncTransportException(
                SyncTransportErrorCode.INTEGRITY_MISMATCH,
                "Authenticated GSPROJ header does not match projection-manifest.json metadata",
            )
        }
        return decoded
    }

    fun encodePathSegment(segment: String): String =
        URLEncoder.encode(segment, Charsets.UTF_8.name()).replace("+", "%20")

    fun joinWebdavSubpath(
        origin: String,
        basePath: String,
        remoteDir: String,
        subSegments: List<String>,
        isDir: Boolean = false,
    ): String {
        val cleanOrigin = origin.trimEnd('/')
        val cleanBasePath = basePath.trim().trimEnd('/').takeIf { it.isNotEmpty() && it != "/" }
        val dirParts = remoteDir
            .replace('\\', '/')
            .split('/')
            .filter { it.isNotEmpty() }
            .map(::encodePathSegment)
        val subParts = subSegments.filter { it.isNotEmpty() }.map(::encodePathSegment)
        val allParts = buildList {
            if (cleanBasePath != null) {
                add(cleanBasePath.trimStart('/'))
            }
            addAll(dirParts)
            addAll(subParts)
        }
        val path = "/" + allParts.joinToString("/") + if (isDir) "/" else ""
        return cleanOrigin + path
    }
}

// ---------------------------------------------------------------------------
// 1. WebDAV Sync Transport (HTTPS enforced; opt-in local RFC1918 HTTP; RFC 9110)
// ---------------------------------------------------------------------------

class WebDavSyncTransport(
    private val config: PairingConfig.WebDav,
    private val password: String?,
    baseClient: OkHttpClient? = null,
) : SyncTransport {

    private val client: OkHttpClient = TransportHelpers.buildHardenedClient(
        baseClient = baseClient,
        allowLocalHttp = config.allowLocalHttpWebdav,
        requireLanHostOnly = false,
    )

    private val basicAuthHeader: String? =
        config.username?.takeIf { it.isNotBlank() }?.let { user ->
            Credentials.basic(user, password.orEmpty(), Charsets.UTF_8)
        }

    init {
        validateOriginConfig()
    }

    private fun validateOriginConfig() {
        val parsed = try {
            URI(config.webdavOrigin.trim())
        } catch (e: Exception) {
            throw SyncTransportException(
                SyncTransportErrorCode.INSECURE_TRANSPORT,
                "Invalid WebDAV origin URI",
                cause = e,
            )
        }
        val scheme = parsed.scheme?.lowercase()
        val host = parsed.host
        if ((scheme != "https" && scheme != "http") ||
            host.isNullOrBlank() ||
            !parsed.rawUserInfo.isNullOrEmpty() ||
            !parsed.rawQuery.isNullOrEmpty() ||
            !parsed.rawFragment.isNullOrEmpty()
        ) {
            throw SyncTransportException(
                SyncTransportErrorCode.INSECURE_TRANSPORT,
                "WebDAV origin must be a clean https:// (or opt-in local http://) origin without credentials",
            )
        }
        if (isLinkLocalHost(host)) {
            throw SyncTransportException(
                SyncTransportErrorCode.LINK_LOCAL_BLOCKED,
                "Link-local WebDAV host '$host' is strictly blocked",
            )
        }
        if (scheme == "http" && (!config.allowLocalHttpWebdav || !isAllowedLanHost(host))) {
            throw SyncTransportException(
                SyncTransportErrorCode.INSECURE_TRANSPORT,
                "WebDAV cleartext HTTP requires opt-in LAN flag and RFC1918/loopback host",
            )
        }
    }

    override suspend fun pullProjection(
        passphrase: String,
        lastLoadedRevision: Long,
        lastLoadedSha256: String?,
        lastEtag: String?,
        allowReplaceSameRevisionConflict: Boolean,
    ): PullProjectionResult = withContext(Dispatchers.IO) {
        val manifestUrl = TransportHelpers.joinWebdavSubpath(
            origin = config.webdavOrigin,
            basePath = config.webdavBasePath,
            remoteDir = config.webdavRemoteDir,
            subSegments = listOf(
                MobileSyncConstants.MOBILE_PROJECTION_DIR,
                MobileSyncConstants.MOBILE_PROJECTION_MANIFEST_FILENAME,
            ),
        )
        val manifestReq = Request.Builder()
            .url(manifestUrl)
            .get()
            .apply {
                basicAuthHeader?.let { header("Authorization", it) }
                lastEtag?.takeIf { it.isNotBlank() }?.let { header("If-None-Match", it) }
            }
            .build()

        val (manifest, manifestEtag) = client.newCall(manifestReq).execute().use { resp ->
            val code = resp.code
            val respEtag = TransportHelpers.sanitizeEtag(resp.header("ETag"))
            if (code == 304) {
                return@withContext PullProjectionResult.NotModified(respEtag ?: lastEtag)
            }
            handleHttpErrors(code, "WebDAV projection manifest")
            val bodyStream = resp.body?.byteStream()
                ?: throw SyncTransportException(SyncTransportErrorCode.IO_ERROR, "Empty WebDAV manifest body")
            val rawBytes = TransportHelpers.readBoundedBytes(
                bodyStream,
                MobileSyncConstants.MOBILE_PROJECTION_MANIFEST_MAX_BYTES,
                "projection-manifest.json",
            )
            val parsed = MobileSyncCrypto.parseProjectionManifestStrict(rawBytes.toString(Charsets.UTF_8))
            parsed to respEtag
        }

        // Same-revision hash divergence guard (§4.1 & §6.2)
        if (lastLoadedRevision > 0L && manifest.revision == lastLoadedRevision) {
            if (lastLoadedSha256.isNullOrBlank() || manifest.sha256 != lastLoadedSha256) {
                if (!allowReplaceSameRevisionConflict) {
                    return@withContext PullProjectionResult.RevisionHashConflict(
                        manifest = manifest,
                        expectedSha256 = lastLoadedSha256.orEmpty(),
                        remoteSha256 = manifest.sha256,
                    )
                }
            } else {
                return@withContext PullProjectionResult.NotModified(manifestEtag ?: lastEtag)
            }
        }

        val projUrl = TransportHelpers.joinWebdavSubpath(
            origin = config.webdavOrigin,
            basePath = config.webdavBasePath,
            remoteDir = config.webdavRemoteDir,
            subSegments = listOf(MobileSyncConstants.MOBILE_PROJECTION_DIR, manifest.latestFile),
        )
        val projReq = Request.Builder()
            .url(projUrl)
            .get()
            .apply { basicAuthHeader?.let { header("Authorization", it) } }
            .build()

        val frameBytes = client.newCall(projReq).execute().use { resp ->
            handleHttpErrors(resp.code, "WebDAV projection frame")
            val bodyStream = resp.body?.byteStream()
                ?: throw SyncTransportException(SyncTransportErrorCode.IO_ERROR, "Empty WebDAV projection body")
            TransportHelpers.readBoundedBytes(
                bodyStream,
                MobileSyncConstants.MOBILE_PROJECTION_MAX_BYTES,
                manifest.latestFile,
            )
        }

        val decoded = TransportHelpers.verifyAndDecodeProjection(manifest, frameBytes, passphrase)
        PullProjectionResult.Updated(
            manifest = manifest,
            decoded = decoded,
            etag = manifestEtag,
        )
    }

    override suspend fun pushDraft(
        draftPayload: MobileDraftPayloadV1,
        initialSeq: Int,
        passphrase: String,
        maxRetries: Int,
    ): PushDraftResult = withContext(Dispatchers.IO) {
        // Ensure inbox/ directory exists (WebDAV MKCOL returns 201 on create, 405 when already present)
        val inboxDirUrl = TransportHelpers.joinWebdavSubpath(
            origin = config.webdavOrigin,
            basePath = config.webdavBasePath,
            remoteDir = config.webdavRemoteDir,
            subSegments = listOf(MobileSyncConstants.MOBILE_DRAFT_INBOX_DIR),
            isDir = true,
        )
        val mkcolReq = Request.Builder()
            .url(inboxDirUrl)
            .method("MKCOL", TransportHelpers.EMPTY_BODY)
            .apply { basicAuthHeader?.let { header("Authorization", it) } }
            .build()
        client.newCall(mkcolReq).execute().use { resp ->
            if (resp.code in 300..399) {
                throw SyncTransportException(
                    SyncTransportErrorCode.REDIRECT_BLOCKED,
                    "WebDAV redirect (${resp.code}) blocked on MKCOL",
                    httpStatus = resp.code,
                )
            }
            if (resp.code == 401 || resp.code == 403) {
                throw SyncTransportException(
                    SyncTransportErrorCode.UNAUTHORIZED,
                    "WebDAV authentication failed (${resp.code})",
                    httpStatus = resp.code,
                )
            }
        }

        val attempts = maxRetries.coerceAtLeast(1)
        for (attempt in 0 until attempts) {
            val seq = initialSeq + attempt
            val encoded = MobileSyncCrypto.encodeHfDraft(
                payload = draftPayload,
                seq = seq,
                passphrase = passphrase,
            )
            val draftUrl = TransportHelpers.joinWebdavSubpath(
                origin = config.webdavOrigin,
                basePath = config.webdavBasePath,
                remoteDir = config.webdavRemoteDir,
                subSegments = listOf(MobileSyncConstants.MOBILE_DRAFT_INBOX_DIR, encoded.fileName),
            )
            val putReq = Request.Builder()
                .url(draftUrl)
                .put(encoded.frame.toRequestBody(TransportHelpers.OCTET_STREAM))
                .header("If-None-Match", "*")
                .apply { basicAuthHeader?.let { header("Authorization", it) } }
                .build()

            client.newCall(putReq).execute().use { resp ->
                val code = resp.code
                when {
                    code == 200 || code == 201 || code == 204 -> {
                        return@withContext PushDraftResult(encoded = encoded, finalSeq = seq)
                    }

                    code == 412 -> {
                        // Write-once collision: bump seq & re-encode with fresh salt/IV on next attempt
                    }

                    else -> handleHttpErrors(code, "WebDAV draft upload")
                }
            }
        }

        throw SyncTransportException(
            SyncTransportErrorCode.PRECONDITION_RETRY_EXHAUSTED,
            "WebDAV write-once draft upload received HTTP 412 across $attempts attempts",
            httpStatus = 412,
        )
    }

    private fun handleHttpErrors(code: Int, context: String) {
        when {
            code in 200..299 -> return
            code in 300..399 -> throw SyncTransportException(
                SyncTransportErrorCode.REDIRECT_BLOCKED,
                "$context blocked HTTP redirect ($code) to protect credentials",
                httpStatus = code,
            )

            code == 401 || code == 403 -> throw SyncTransportException(
                SyncTransportErrorCode.UNAUTHORIZED,
                "$context unauthorized ($code)",
                httpStatus = code,
            )

            code == 404 -> throw SyncTransportException(
                SyncTransportErrorCode.NOT_FOUND,
                "$context not found (404)",
                httpStatus = code,
            )

            else -> throw SyncTransportException(
                SyncTransportErrorCode.HTTP_ERROR,
                "$context failed with HTTP $code",
                httpStatus = code,
            )
        }
    }
}

// ---------------------------------------------------------------------------
// 2. LAN Wi-Fi Two-Way Sync Transport (exact parity with desktop lanSyncService.ts)
// ---------------------------------------------------------------------------

class LanSyncTransport(
    private val config: PairingConfig.Lan,
    private val lanToken: String,
    baseClient: OkHttpClient? = null,
) : SyncTransport {

    private val cleanOrigin: String
    private val client: OkHttpClient = TransportHelpers.buildHardenedClient(
        baseClient = baseClient,
        allowLocalHttp = true,
        requireLanHostOnly = true,
    )

    init {
        if (lanToken.isBlank()) {
            throw SyncTransportException(
                SyncTransportErrorCode.UNAUTHORIZED,
                "LAN sync requires a non-empty ephemeral Bearer lanToken",
            )
        }
        val parsed = try {
            URI(config.lanUrl.trim())
        } catch (e: Exception) {
            throw SyncTransportException(
                SyncTransportErrorCode.INSECURE_TRANSPORT,
                "Invalid LAN sync URL",
                cause = e,
            )
        }
        val host = parsed.host
        if (!parsed.scheme.equals("http", ignoreCase = true) ||
            host.isNullOrBlank() ||
            !parsed.rawUserInfo.isNullOrEmpty() ||
            !parsed.rawQuery.isNullOrEmpty() ||
            !parsed.rawFragment.isNullOrEmpty()
        ) {
            throw SyncTransportException(
                SyncTransportErrorCode.INSECURE_TRANSPORT,
                "LAN sync URL must be a clean http:// local origin",
            )
        }
        if (isLinkLocalHost(host)) {
            throw SyncTransportException(
                SyncTransportErrorCode.LINK_LOCAL_BLOCKED,
                "Link-local LAN host '$host' is strictly blocked",
            )
        }
        if (!isAllowedLanHost(host)) {
            throw SyncTransportException(
                SyncTransportErrorCode.INSECURE_TRANSPORT,
                "LAN sync host '$host' must be an RFC1918 or loopback address",
            )
        }
        cleanOrigin = buildString {
            append("http://")
            append(host.lowercase())
            if (parsed.port > 0) {
                append(':')
                append(parsed.port)
            }
        }
    }

    override suspend fun pullProjection(
        passphrase: String,
        lastLoadedRevision: Long,
        lastLoadedSha256: String?,
        lastEtag: String?,
        allowReplaceSameRevisionConflict: Boolean,
    ): PullProjectionResult = withContext(Dispatchers.IO) {
        val manifestReq = Request.Builder()
            .url("$cleanOrigin/api/v1/projection/manifest")
            .get()
            .header("Authorization", "Bearer $lanToken")
            .apply {
                lastEtag?.takeIf { it.isNotBlank() }?.let { header("If-None-Match", it) }
            }
            .build()

        val (manifest, manifestEtag) = client.newCall(manifestReq).execute().use { resp ->
            val code = resp.code
            val respEtag = TransportHelpers.sanitizeEtag(resp.header("ETag"))
            if (code == 304) {
                return@withContext PullProjectionResult.NotModified(respEtag ?: lastEtag)
            }
            handleLanHttpErrors(code, "LAN projection manifest")
            val bodyStream = resp.body?.byteStream()
                ?: throw SyncTransportException(SyncTransportErrorCode.IO_ERROR, "Empty LAN manifest body")
            val rawBytes = TransportHelpers.readBoundedBytes(
                bodyStream,
                MobileSyncConstants.MOBILE_PROJECTION_MANIFEST_MAX_BYTES,
                "LAN projection-manifest.json",
            )
            MobileSyncCrypto.parseProjectionManifestStrict(rawBytes.toString(Charsets.UTF_8)) to respEtag
        }

        if (lastLoadedRevision > 0L && manifest.revision == lastLoadedRevision) {
            if (lastLoadedSha256.isNullOrBlank() || manifest.sha256 != lastLoadedSha256) {
                if (!allowReplaceSameRevisionConflict) {
                    return@withContext PullProjectionResult.RevisionHashConflict(
                        manifest = manifest,
                        expectedSha256 = lastLoadedSha256.orEmpty(),
                        remoteSha256 = manifest.sha256,
                    )
                }
            } else {
                return@withContext PullProjectionResult.NotModified(manifestEtag ?: lastEtag)
            }
        }

        val projReq = Request.Builder()
            .url("$cleanOrigin/api/v1/projection/latest")
            .get()
            .header("Authorization", "Bearer $lanToken")
            .build()

        val (frameBytes, latestEtag) = client.newCall(projReq).execute().use { resp ->
            handleLanHttpErrors(resp.code, "LAN latest projection")
            val headerSha = resp.header("X-Gildstep-Sha256")?.trim()?.lowercase()
            if (!headerSha.isNullOrEmpty() && headerSha != manifest.sha256) {
                throw SyncTransportException(
                    SyncTransportErrorCode.INTEGRITY_MISMATCH,
                    "LAN X-Gildstep-Sha256 header mismatch with manifest",
                )
            }
            val bodyStream = resp.body?.byteStream()
                ?: throw SyncTransportException(SyncTransportErrorCode.IO_ERROR, "Empty LAN projection body")
            val bytes = TransportHelpers.readBoundedBytes(
                bodyStream,
                MobileSyncConstants.MOBILE_PROJECTION_MAX_BYTES,
                manifest.latestFile,
            )
            bytes to (TransportHelpers.sanitizeEtag(resp.header("ETag")) ?: manifestEtag)
        }

        val decoded = TransportHelpers.verifyAndDecodeProjection(manifest, frameBytes, passphrase)
        PullProjectionResult.Updated(
            manifest = manifest,
            decoded = decoded,
            etag = latestEtag,
        )
    }

    override suspend fun pushDraft(
        draftPayload: MobileDraftPayloadV1,
        initialSeq: Int,
        passphrase: String,
        maxRetries: Int,
    ): PushDraftResult = withContext(Dispatchers.IO) {
        val encoded = MobileSyncCrypto.encodeHfDraft(
            payload = draftPayload,
            seq = initialSeq,
            passphrase = passphrase,
        )
        val req = Request.Builder()
            .url("$cleanOrigin/api/v1/inbox/draft")
            .post(encoded.frame.toRequestBody(TransportHelpers.OCTET_STREAM))
            .header("Authorization", "Bearer $lanToken")
            .header("X-Gildstep-Draft-Filename", encoded.fileName)
            .build()

        client.newCall(req).execute().use { resp ->
            val code = resp.code
            if (code != 200 && code != 201) {
                handleLanHttpErrors(code, "LAN draft upload")
            }
            val bodyText = resp.body?.string().orEmpty()
            var alreadyExists = code == 200
            if (bodyText.isNotBlank()) {
                val obj = try {
                    TransportHelpers.lenJson.parseToJsonElement(bodyText) as? JsonObject
                } catch (_: Exception) {
                    null
                }
                if (obj != null) {
                    (obj["alreadyExists"] as? JsonPrimitive)?.booleanOrNull?.let {
                        alreadyExists = it
                    }
                    val remoteSha = (obj["sha256"] as? JsonPrimitive)?.content?.lowercase()
                    if (!remoteSha.isNullOrEmpty() && remoteSha != encoded.sha256Hex) {
                        throw SyncTransportException(
                            SyncTransportErrorCode.INTEGRITY_MISMATCH,
                            "LAN inbox acknowledged unexpected SHA-256 ($remoteSha != ${encoded.sha256Hex})",
                        )
                    }
                }
            }
            PushDraftResult(
                encoded = encoded,
                finalSeq = initialSeq,
                alreadyExists = alreadyExists,
            )
        }
    }

    private fun handleLanHttpErrors(code: Int, context: String) {
        when {
            code in 200..299 -> return
            code in 300..399 -> throw SyncTransportException(
                SyncTransportErrorCode.REDIRECT_BLOCKED,
                "$context blocked HTTP redirect ($code)",
                httpStatus = code,
            )

            code == 401 || code == 403 -> throw SyncTransportException(
                SyncTransportErrorCode.UNAUTHORIZED,
                "$context unauthorized or desktop session locked ($code)",
                httpStatus = code,
            )

            code == 429 -> throw SyncTransportException(
                SyncTransportErrorCode.RATE_LIMITED,
                "$context rate limited (429)",
                httpStatus = code,
            )

            code == 404 -> throw SyncTransportException(
                SyncTransportErrorCode.NOT_FOUND,
                "$context not found (404)",
                httpStatus = code,
            )

            else -> throw SyncTransportException(
                SyncTransportErrorCode.HTTP_ERROR,
                "$context failed with HTTP $code",
                httpStatus = code,
            )
        }
    }
}

// ---------------------------------------------------------------------------
// 3. Android SAF DocumentFile Folder Sync Transport (Syncthing / Cloud Folder)
// ---------------------------------------------------------------------------

class SafDirectorySyncTransport(
    private val context: Context,
    private val treeUri: Uri,
) : SyncTransport {

    override suspend fun pullProjection(
        passphrase: String,
        lastLoadedRevision: Long,
        lastLoadedSha256: String?,
        lastEtag: String?,
        allowReplaceSameRevisionConflict: Boolean,
    ): PullProjectionResult = withContext(Dispatchers.IO) {
        val root = DocumentFile.fromTreeUri(context, treeUri)
            ?: throw SyncTransportException(
                SyncTransportErrorCode.DIRECTORY_UNAVAILABLE,
                "Unable to access granted SAF sync directory",
            )
        val mobileDir = root.findFile(MobileSyncConstants.MOBILE_PROJECTION_DIR)
            ?.takeIf { it.isDirectory }
            ?: throw SyncTransportException(
                SyncTransportErrorCode.NOT_FOUND,
                "Subdirectory 'mobile/' not found in sync folder",
            )
        val manifestDoc = mobileDir.findFile(MobileSyncConstants.MOBILE_PROJECTION_MANIFEST_FILENAME)
            ?.takeIf { it.isFile }
            ?: throw SyncTransportException(
                SyncTransportErrorCode.NOT_FOUND,
                "'mobile/projection-manifest.json' not found in sync folder",
            )

        val manifestBytes = readDocumentBounded(
            manifestDoc.uri,
            MobileSyncConstants.MOBILE_PROJECTION_MANIFEST_MAX_BYTES,
            "projection-manifest.json",
        )
        val manifest = MobileSyncCrypto.parseProjectionManifestStrict(manifestBytes.toString(Charsets.UTF_8))

        if (lastLoadedRevision > 0L && manifest.revision == lastLoadedRevision) {
            if (lastLoadedSha256.isNullOrBlank() || manifest.sha256 != lastLoadedSha256) {
                if (!allowReplaceSameRevisionConflict) {
                    return@withContext PullProjectionResult.RevisionHashConflict(
                        manifest = manifest,
                        expectedSha256 = lastLoadedSha256.orEmpty(),
                        remoteSha256 = manifest.sha256,
                    )
                }
            } else {
                return@withContext PullProjectionResult.NotModified(null)
            }
        }

        val projDoc = mobileDir.findFile(manifest.latestFile)
            ?.takeIf { it.isFile }
            ?: throw SyncTransportException(
                SyncTransportErrorCode.NOT_FOUND,
                "Projection file 'mobile/${manifest.latestFile}' not found",
            )
        val frameBytes = readDocumentBounded(
            projDoc.uri,
            MobileSyncConstants.MOBILE_PROJECTION_MAX_BYTES,
            manifest.latestFile,
        )
        val decoded = TransportHelpers.verifyAndDecodeProjection(manifest, frameBytes, passphrase)
        PullProjectionResult.Updated(manifest = manifest, decoded = decoded, etag = null)
    }

    override suspend fun pushDraft(
        draftPayload: MobileDraftPayloadV1,
        initialSeq: Int,
        passphrase: String,
        maxRetries: Int,
    ): PushDraftResult = withContext(Dispatchers.IO) {
        val root = DocumentFile.fromTreeUri(context, treeUri)
            ?: throw SyncTransportException(
                SyncTransportErrorCode.DIRECTORY_UNAVAILABLE,
                "Unable to access granted SAF sync directory",
            )
        val inboxDir = root.findFile(MobileSyncConstants.MOBILE_DRAFT_INBOX_DIR)
            ?.takeIf { it.isDirectory }
            ?: root.createDirectory(MobileSyncConstants.MOBILE_DRAFT_INBOX_DIR)
            ?: throw SyncTransportException(
                SyncTransportErrorCode.DIRECTORY_UNAVAILABLE,
                "Unable to create 'inbox/' directory in sync folder",
            )

        val attempts = maxRetries.coerceAtLeast(1)
        for (attempt in 0 until attempts) {
            val seq = initialSeq + attempt
            val encoded = MobileSyncCrypto.encodeHfDraft(
                payload = draftPayload,
                seq = seq,
                passphrase = passphrase,
            )
            // Write-once invariant: NEVER overwrite an existing draft file!
            if (inboxDir.findFile(encoded.fileName) != null) {
                continue
            }
            // Use a custom MIME type so Android ExternalStorageProvider preserves the exact
            // `.gsdraft` filename verbatim instead of appending `.bin`.
            val created = inboxDir.createFile("application/x-gildstep-draft", encoded.fileName)
                ?: throw SyncTransportException(
                    SyncTransportErrorCode.IO_ERROR,
                    "Failed to create draft file '${encoded.fileName}' in SAF inbox/",
                )
            context.contentResolver.openOutputStream(created.uri, "wt")?.use { out ->
                out.write(encoded.frame)
                out.flush()
            } ?: throw SyncTransportException(
                SyncTransportErrorCode.IO_ERROR,
                "Failed to open output stream for '${encoded.fileName}'",
            )
            return@withContext PushDraftResult(encoded = encoded, finalSeq = seq)
        }

        throw SyncTransportException(
            SyncTransportErrorCode.PRECONDITION_RETRY_EXHAUSTED,
            "Failed to allocate non-colliding write-once draft filename after $attempts attempts",
        )
    }

    private fun readDocumentBounded(uri: Uri, maxBytes: Int, label: String): ByteArray {
        val stream = context.contentResolver.openInputStream(uri)
            ?: throw SyncTransportException(
                SyncTransportErrorCode.IO_ERROR,
                "Unable to open input stream for $label",
            )
        return stream.use { TransportHelpers.readBoundedBytes(it, maxBytes, label) }
    }
}
