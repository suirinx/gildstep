package io.github.suirinx.gildstep.sync.transports

import android.content.Context
import android.content.SharedPreferences
import androidx.core.content.edit
import io.github.suirinx.gildstep.crypto.AndroidKeystoreSecretCipher
import io.github.suirinx.gildstep.crypto.SecretCipher
import io.github.suirinx.gildstep.sync.NetworkPolicies
import io.github.suirinx.gildstep.sync.NetworkPolicyId
import io.github.suirinx.gildstep.sync.NetworkPolicyViolationException
import io.github.suirinx.gildstep.sync.PolicyValidationOptions
import io.github.suirinx.gildstep.sync.protocol.SyncCrypto
import java.io.IOException
import java.io.StringReader
import java.net.URI
import java.security.MessageDigest
import java.time.ZoneOffset
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec
import javax.xml.parsers.DocumentBuilderFactory
import org.w3c.dom.Element
import org.w3c.dom.Node
import org.xml.sax.ErrorHandler
import org.xml.sax.InputSource
import org.xml.sax.SAXParseException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody

enum class S3AddressingStyle(val wireValue: String) {
    PATH("path"),
    VIRTUAL_HOST("virtual_host");

    companion object {
        fun fromWire(raw: String?): S3AddressingStyle = when (raw?.trim()?.lowercase()) {
            "virtual_host", "virtual-host", "virtualhost" -> VIRTUAL_HOST
            else -> PATH
        }
    }
}

@Serializable
data class S3CompatibleSyncConfig(
    val transportId: String = "s3_compatible",
    val endpointUrl: String = "",
    val region: String = "auto",
    val bucket: String = "",
    val prefix: String = "gildstep/",
    val addressingStyle: String = "path",
    val accessKeyId: String = "",
    val hasSecretAccessKey: Boolean = false,
)

enum class S3ProviderPreset(
    val id: String,
    val labelZh: String,
    val labelEn: String,
    val defaultEndpointHint: String,
    val defaultRegion: String,
    val addressingStyle: S3AddressingStyle,
) {
    CLOUDFLARE_R2("r2", "Cloudflare R2", "Cloudflare R2", "https://<account-id>.r2.cloudflarestorage.com", "auto", S3AddressingStyle.PATH),
    ALIYUN_OSS("oss", "阿里云 OSS", "Aliyun OSS", "https://oss-cn-hangzhou.aliyuncs.com", "oss-cn-hangzhou", S3AddressingStyle.VIRTUAL_HOST),
    TENCENT_COS("cos", "腾讯云 COS", "Tencent COS", "https://cos.ap-shanghai.myqcloud.com", "ap-shanghai", S3AddressingStyle.VIRTUAL_HOST),
    AWS_S3("aws", "AWS S3", "AWS S3", "https://s3.us-east-1.amazonaws.com", "us-east-1", S3AddressingStyle.VIRTUAL_HOST),
    MINIO_CUSTOM("minio", "MinIO / 自建 S3", "MinIO / Custom S3", "https://s3.example.com:9000", "us-east-1", S3AddressingStyle.PATH),
}

data class AwsSigV4SignRequest(
    val addressingStyle: S3AddressingStyle,
    val method: String,
    val endpointUrl: String,
    val bucket: String,
    val objectKey: String,
    val queryParams: List<Pair<String, String>> = emptyList(),
    val region: String,
    val service: String = "s3",
    val accessKeyId: String,
    val secretAccessKey: String,
    val amzDate: String,
    val payloadBytes: ByteArray = ByteArray(0),
    val unsignedPayload: Boolean = false,
    val extraHeaders: Map<String, String> = emptyMap(),
)

data class AwsSigV4SignedRequest(
    val requestUrl: String,
    val hostHeader: String,
    val canonicalUri: String,
    val canonicalQueryString: String,
    val canonicalHeaders: String,
    val signedHeaders: String,
    val payloadHash: String,
    val canonicalRequest: String,
    val canonicalRequestSha256: String,
    val credentialScope: String,
    val stringToSign: String,
    val signingKeyHex: String,
    val signature: String,
    val authorizationHeader: String,
    val headersToSend: Map<String, String>,
)

/**
 * Pure zero-dependency AWS Signature Version 4 (`AWS4-HMAC-SHA256`) canonical signer
 * using ONLY `javax.crypto.Mac` and `java.security.MessageDigest`.
 *
 * Verified bit-for-bit against `docs/test-vectors/s3-sigv4-v1.json` and AWS reference vectors.
 */
object AwsSigV4Signer {

    const val EMPTY_BODY_SHA256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
    const val UNSIGNED_PAYLOAD_LITERAL = "UNSIGNED-PAYLOAD"

    private val BUCKET_RE = Regex("^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$")
    private val IPV4_RE = Regex("^\\d{1,3}\\.\\d{1,3}\\.\\d{1,3}\\.\\d{1,3}$")
    private val AMZ_DATE_FMT = DateTimeFormatter.ofPattern("yyyyMMdd'T'HHmmss'Z'").withZone(ZoneOffset.UTC)
    private val MULTI_SPACE_RE = Regex("[ \\t]+")

    fun currentAmzDate(): String = AMZ_DATE_FMT.format(ZonedDateTime.now(ZoneOffset.UTC))

    fun validateBucket(bucket: String, addressingStyle: S3AddressingStyle) {
        val b = bucket.trim()
        if (!BUCKET_RE.matches(b) || b.contains("..")) {
            throw SyncTransportException(
                SyncTransportErrorCode.POLICY_VIOLATION,
                "Invalid S3 bucket name '$b'",
                retryable = false,
            )
        }
        if (addressingStyle == S3AddressingStyle.VIRTUAL_HOST && IPV4_RE.matches(b)) {
            throw SyncTransportException(
                SyncTransportErrorCode.POLICY_VIOLATION,
                "S3 virtual-host bucket must not be an IP literal",
                retryable = false,
            )
        }
    }

    /**
     * Strict RFC 3986 percent-encoding: leaves ONLY `A-Z a-z 0-9 - _ . ~` unencoded;
     * encodes every other UTF-8 byte as uppercase `%XX` (never `+`).
     */
    fun rfc3986Encode(value: String, encodeSlash: Boolean = true): String {
        val bytes = value.toByteArray(Charsets.UTF_8)
        val sb = StringBuilder(bytes.size * 2)
        for (b in bytes) {
            val c = b.toInt() and 0xFF
            val unreserved = (c in 'A'.code..'Z'.code) ||
                (c in 'a'.code..'z'.code) ||
                (c in '0'.code..'9'.code) ||
                c == '-'.code || c == '_'.code || c == '.'.code || c == '~'.code ||
                (!encodeSlash && c == '/'.code)
            if (unreserved) {
                sb.append(c.toChar())
            } else {
                sb.append('%')
                sb.append(HEX_UPPER[(c ushr 4) and 0x0F])
                sb.append(HEX_UPPER[c and 0x0F])
            }
        }
        return sb.toString()
    }

    fun canonicalizeUriPath(rawPath: String): String {
        val trimmed = rawPath.trimStart('/')
        if (trimmed.isEmpty()) return "/"
        val segments = trimmed.split('/')
        return "/" + segments.joinToString("/") { seg -> rfc3986Encode(seg, encodeSlash = true) }
    }

    fun canonicalizeQuery(params: List<Pair<String, String>>): String {
        if (params.isEmpty()) return ""
        return params
            .map { (k, v) -> rfc3986Encode(k, encodeSlash = true) to rfc3986Encode(v, encodeSlash = true) }
            .sortedWith(compareBy<Pair<String, String>> { it.first }.thenBy { it.second })
            .joinToString("&") { (k, v) -> "$k=$v" }
    }

    fun sign(req: AwsSigV4SignRequest): AwsSigV4SignedRequest {
        validateBucket(req.bucket, req.addressingStyle)
        val uri = URI(req.endpointUrl.trim().trimEnd('/'))
        val scheme = uri.scheme?.lowercase() ?: "https"
        val endpointHost = uri.host?.lowercase()
            ?: throw SyncTransportException(SyncTransportErrorCode.POLICY_VIOLATION, "S3 endpoint missing host", retryable = false)
        val rawPort = uri.port
        val isDefaultPort = rawPort <= 0 || (scheme == "https" && rawPort == 443) || (scheme == "http" && rawPort == 80)
        val portSuffix = if (isDefaultPort) "" else ":$rawPort"

        val basePath = (uri.path ?: "").trim('/')
        val cleanKey = req.objectKey.trimStart('/')
        val hostHeader: String
        val rawFullPath: String
        when (req.addressingStyle) {
            S3AddressingStyle.PATH -> {
                hostHeader = "$endpointHost$portSuffix"
                rawFullPath = listOf(basePath, req.bucket.trim(), cleanKey).filter { it.isNotEmpty() }.joinToString("/")
            }
            S3AddressingStyle.VIRTUAL_HOST -> {
                hostHeader = "${req.bucket.trim()}.$endpointHost$portSuffix"
                rawFullPath = listOf(basePath, cleanKey).filter { it.isNotEmpty() }.joinToString("/")
            }
        }

        val canonicalUri = canonicalizeUriPath(rawFullPath)
        val canonicalQuery = canonicalizeQuery(req.queryParams)
        val requestUrl = buildString {
            append(scheme).append("://").append(hostHeader).append(canonicalUri)
            if (canonicalQuery.isNotEmpty()) {
                append('?').append(canonicalQuery)
            }
        }

        val payloadHash = if (req.unsignedPayload) {
            UNSIGNED_PAYLOAD_LITERAL
        } else if (req.payloadBytes.isEmpty()) {
            EMPTY_BODY_SHA256
        } else {
            sha256HexLower(req.payloadBytes)
        }

        val headerMap = sortedMapOf<String, String>()
        headerMap["host"] = normalizeHeaderValue(hostHeader)
        headerMap["x-amz-content-sha256"] = payloadHash
        headerMap["x-amz-date"] = req.amzDate.trim()
        for ((k, v) in req.extraHeaders) {
            val lowerKey = k.trim().lowercase()
            if (lowerKey.isNotEmpty()) {
                headerMap[lowerKey] = normalizeHeaderValue(v)
            }
        }

        val canonicalHeaders = buildString {
            for ((k, v) in headerMap) {
                append(k).append(':').append(v).append('\n')
            }
        }
        val signedHeaders = headerMap.keys.joinToString(";")

        val method = req.method.trim().uppercase()
        val canonicalRequest = listOf(
            method,
            canonicalUri,
            canonicalQuery,
            canonicalHeaders,
            signedHeaders,
            payloadHash,
        ).joinToString("\n")
        val canonicalRequestSha256 = sha256HexLower(canonicalRequest.toByteArray(Charsets.UTF_8))

        val dateStamp = req.amzDate.trim().take(8)
        val region = req.region.trim()
        val service = req.service.trim()
        val credentialScope = "$dateStamp/$region/$service/aws4_request"
        val stringToSign = "AWS4-HMAC-SHA256\n${req.amzDate.trim()}\n$credentialScope\n$canonicalRequestSha256"

        val kDate = hmacSha256("AWS4${req.secretAccessKey}".toByteArray(Charsets.UTF_8), dateStamp)
        val kRegion = hmacSha256(kDate, region)
        val kService = hmacSha256(kRegion, service)
        val kSigning = hmacSha256(kService, "aws4_request")
        val signature = bytesToHexLower(hmacSha256(kSigning, stringToSign))
        val authHeader = "AWS4-HMAC-SHA256 Credential=${req.accessKeyId.trim()}/$credentialScope, SignedHeaders=$signedHeaders, Signature=$signature"

        val headersToSend = LinkedHashMap<String, String>()
        for ((k, v) in headerMap) {
            if (k != "host") headersToSend[k] = v
        }
        headersToSend["Authorization"] = authHeader

        return AwsSigV4SignedRequest(
            requestUrl = requestUrl,
            hostHeader = hostHeader,
            canonicalUri = canonicalUri,
            canonicalQueryString = canonicalQuery,
            canonicalHeaders = canonicalHeaders,
            signedHeaders = signedHeaders,
            payloadHash = payloadHash,
            canonicalRequest = canonicalRequest,
            canonicalRequestSha256 = canonicalRequestSha256,
            credentialScope = credentialScope,
            stringToSign = stringToSign,
            signingKeyHex = bytesToHexLower(kSigning),
            signature = signature,
            authorizationHeader = authHeader,
            headersToSend = headersToSend,
        )
    }

    private fun normalizeHeaderValue(raw: String): String =
        raw.trim().replace(MULTI_SPACE_RE, " ")

    fun sha256HexLower(bytes: ByteArray): String =
        bytesToHexLower(MessageDigest.getInstance("SHA-256").digest(bytes))

    private fun hmacSha256(key: ByteArray, data: String): ByteArray {
        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec(key, "HmacSHA256"))
        return mac.doFinal(data.toByteArray(Charsets.UTF_8))
    }

    private val HEX_UPPER = "0123456789ABCDEF".toCharArray()
    private val HEX_LOWER = "0123456789abcdef".toCharArray()

    private fun bytesToHexLower(bytes: ByteArray): String {
        val out = CharArray(bytes.size * 2)
        for (i in bytes.indices) {
            val v = bytes[i].toInt() and 0xFF
            out[i * 2] = HEX_LOWER[v ushr 4]
            out[i * 2 + 1] = HEX_LOWER[v and 0x0F]
        }
        return String(out)
    }
}

/**
 * Hardware-backed Android Keystore secret store for S3 `secretAccessKey` (`alias = "gildstep_s3_secret_v1"`).
 * NEVER stores plaintext secrets in SQLite, `sync-config`, logs, `.gsbackup`, or sync ops.
 */
class S3SecretStore(
    private val prefs: SharedPreferences,
    private val cipher: SecretCipher = AndroidKeystoreSecretCipher(KEY_ALIAS),
) {
    fun saveSecretAccessKey(secretAccessKey: String) {
        val trimmed = secretAccessKey.trim()
        require(trimmed.isNotEmpty()) { "S3 secretAccessKey cannot be blank" }
        val enc = cipher.encryptString(trimmed)
        prefs.edit { putString(PREF_KEY_SECRET_ENC, enc) }
    }

    fun loadSecretAccessKey(): String? {
        val enc = prefs.getString(PREF_KEY_SECRET_ENC, null)?.takeIf { it.isNotBlank() } ?: return null
        return runCatching { cipher.decryptString(enc) }.getOrNull()
    }

    fun hasSecretAccessKey(): Boolean =
        !prefs.getString(PREF_KEY_SECRET_ENC, null).isNullOrBlank()

    fun clearSecretAccessKey() {
        prefs.edit { remove(PREF_KEY_SECRET_ENC) }
    }

    companion object {
        const val KEY_ALIAS = "gildstep_s3_secret_v1"
        const val PREFS_NAME = "gildstep_s3_secrets_v1"
        private const val PREF_KEY_SECRET_ENC = "s3_secret_access_key_enc_v1"

        fun create(context: Context, cipher: SecretCipher = AndroidKeystoreSecretCipher(KEY_ALIAS)): S3SecretStore =
            S3SecretStore(
                prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE),
                cipher = cipher,
            )
    }
}

/**
 * Lower-friction S3-Compatible Encrypted SyncTransport (`s3_compatible`) supporting
 * Cloudflare R2, Aliyun OSS, Tencent COS, AWS S3, and MinIO under isolated `S3_COMPATIBLE_POLICY`.
 *
 * Cloud object storage holds ONLY opaque ciphertext `GSOP1` blobs under:
 * `<normalizedPrefix><opaqueVaultId>/{bootstrap,checkpoints,operations,heads,acknowledgements}/<objectName>.bin`
 */
class S3CompatibleSyncClient(
    rawEndpointUrl: String,
    val region: String,
    val bucket: String,
    rawPrefix: String = "gildstep/",
    val addressingStyle: S3AddressingStyle = S3AddressingStyle.PATH,
    val accessKeyId: String,
    private val secretAccessKey: String,
    ledgerId: String,
    allowLoopbackForTest: Boolean = false,
    validationOptions: PolicyValidationOptions? = null,
    private val client: OkHttpClient = NetworkPolicies.buildClient(NetworkPolicyId.S3_COMPATIBLE_POLICY),
    private val amzDateProvider: () -> String = { AwsSigV4Signer.currentAmzDate() },
    private val maxListPages: Int = MAX_LIST_PAGES,
) : SyncTransport {

    override val id: String = "s3_compatible"
    override val policy: NetworkPolicyId = NetworkPolicyId.S3_COMPATIBLE_POLICY
    override val capabilities: SyncTransportCapabilities = SyncTransportCapabilities(
        supportsIncrementalChangeFeed = false,
        supportsResumableUpload = false,
        supportsDirectBidirectionalHttp = false,
        supportsConditionalWrite = false,
        maxBatchBytes = 256 * 1024,
    )

    val endpointUrl: String
    val normalizedPrefix: String
    val opaqueVaultId: String

    override val deliveryScope: String
        get() = "$endpointUrl|$bucket|$normalizedPrefix|$opaqueVaultId|${addressingStyle.wireValue}"

    init {
        val opts = validationOptions ?: PolicyValidationOptions(allowLoopbackForTest = allowLoopbackForTest)
        val validated = try {
            NetworkPolicies.assertOutboundUrl(policy, rawEndpointUrl, opts)
        } catch (e: NetworkPolicyViolationException) {
            throw SyncTransportException(SyncTransportErrorCode.POLICY_VIOLATION, e.message, retryable = false, cause = e)
        }
        AwsSigV4Signer.validateBucket(bucket, addressingStyle)
        if (accessKeyId.isBlank() || secretAccessKey.isBlank()) {
            throw SyncTransportException(SyncTransportErrorCode.AUTH_REQUIRED, "S3 credentials missing", retryable = false)
        }
        endpointUrl = validated.toString().trimEnd('/')
        val cleanPref = rawPrefix.trim().trim('/')
        normalizedPrefix = if (cleanPref.isEmpty()) "" else "$cleanPref/"
        opaqueVaultId = SyncTransportHelpers.computeOpaqueVaultId(ledgerId, "gildstep-s3-vault")
    }

    fun vaultPrefix(): String = "$normalizedPrefix$opaqueVaultId/"

    fun objectKeyFor(kind: RemoteObjectKind, fileName: String): String =
        "${vaultPrefix()}${kind.folderName}/$fileName"

    override suspend fun connect() = withContext(Dispatchers.IO) {
        // Lightweight ListObjectsV2 probe (max-keys=1) validates endpoint, credentials, and bucket access
        val signed = AwsSigV4Signer.sign(
            AwsSigV4SignRequest(
                addressingStyle = addressingStyle,
                method = "GET",
                endpointUrl = endpointUrl,
                bucket = bucket,
                objectKey = "",
                queryParams = listOf(
                    "list-type" to "2",
                    "prefix" to vaultPrefix(),
                    "max-keys" to "1",
                ),
                region = region,
                accessKeyId = accessKeyId,
                secretAccessKey = secretAccessKey,
                amzDate = amzDateProvider(),
            ),
        )
        executeSigned(signed, method = "GET", body = null).use { resp ->
            if (resp.code == 404) {
                val errBody = resp.body?.string().orEmpty()
                // Unified first-sync empty-prefix 404 compatibility (matches Desktop S3CompatibleTransport);
                // explicit NoSuchBucket 404 still fails cleanly as NOT_FOUND.
                if (!isNoSuchBucket404Body(errBody)) {
                    return@withContext
                }
            }
            if (!resp.isSuccessful) {
                throw mapS3Status(resp.code, "S3 bucket probe failed")
            }
        }
    }

    override suspend fun disconnect() = Unit

    override suspend fun discoverChanges(cursor: TransportCursor): DiscoveredChanges = withContext(Dispatchers.IO) {
        val refs = mutableListOf<RemoteObjectRef>()
        val prefix = vaultPrefix()
        val seenTokens = HashSet<String>()
        var continuationToken: String? = null
        var pageCount = 0
        var listingTruncated = false
        val pageLimit = maxListPages.coerceAtLeast(1)

        while (true) {
            pageCount += 1
            val query = mutableListOf(
                "list-type" to "2",
                "prefix" to prefix,
                "max-keys" to "500",
            )
            if (!continuationToken.isNullOrBlank()) {
                query += "continuation-token" to continuationToken
            }
            val signed = AwsSigV4Signer.sign(
                AwsSigV4SignRequest(
                    addressingStyle = addressingStyle,
                    method = "GET",
                    endpointUrl = endpointUrl,
                    bucket = bucket,
                    objectKey = "",
                    queryParams = query,
                    region = region,
                    accessKeyId = accessKeyId,
                    secretAccessKey = secretAccessKey,
                    amzDate = amzDateProvider(),
                ),
            )
            val xml = executeSigned(signed, method = "GET", body = null).use { resp ->
                // Unified first-sync empty-prefix 404 compatibility on page 1 (matches Desktop);
                // explicit NoSuchBucket and continuation-page (pageCount > 1) 404 always fail closed.
                if (resp.code == 404 && pageCount == 1) {
                    val errBody = resp.body?.string().orEmpty()
                    if (!isNoSuchBucket404Body(errBody)) {
                        return@withContext DiscoveredChanges(emptyList(), null, true, false)
                    }
                }
                if (!resp.isSuccessful) throw mapS3Status(resp.code, "S3 ListObjectsV2 failed")
                resp.body?.string().orEmpty()
            }
            val parsed = parseListObjectsV2Xml(xml)
            // P1-08: Empty body, malformed XML, or missing explicit <IsTruncated> MUST fail closed!
            if (!parsed.validXml || !parsed.hasIsTruncated) {
                listingTruncated = true
                break
            }
            for (item in parsed.contents) {
                if (!item.key.startsWith(prefix)) continue
                val rel = item.key.removePrefix(prefix)
                val parts = rel.split('/')
                if (parts.size != 2) continue
                val kind = RemoteObjectKind.fromFolderName(parts[0]) ?: continue
                val fileName = parts[1]
                if (!fileName.endsWith(".bin")) continue
                refs += RemoteObjectRef(
                    kind = kind,
                    objectId = rel,
                    etag = item.etag,
                    sizeBytes = item.sizeBytes,
                )
            }
            if (!parsed.isTruncated) break
            val nextTok = parsed.nextContinuationToken?.trim().orEmpty()
            if (nextTok.isEmpty() || !seenTokens.add(nextTok) || pageCount >= pageLimit) {
                // Fail-closed: remote S3 listing is incomplete; forbid pruning & full-sync claims.
                listingTruncated = true
                break
            }
            continuationToken = nextTok
        }

        DiscoveredChanges(
            refs = refs,
            nextChangeToken = null,
            fullRescanPerformed = !listingTruncated,
            listingTruncated = listingTruncated,
        )
    }

    override suspend fun upload(objects: List<EncryptedSyncObject>): List<UploadReceipt> = withContext(Dispatchers.IO) {
        val receipts = mutableListOf<UploadReceipt>()
        for (obj in objects) {
            SyncTransportHelpers.assertOpaqueBinFilename(obj.objectName)
            val objectId = "${obj.kind.folderName}/${obj.objectName}"
            val fullKey = objectKeyFor(obj.kind, obj.objectName)
            val signed = AwsSigV4Signer.sign(
                AwsSigV4SignRequest(
                    addressingStyle = addressingStyle,
                    method = "PUT",
                    endpointUrl = endpointUrl,
                    bucket = bucket,
                    objectKey = fullKey,
                    region = region,
                    accessKeyId = accessKeyId,
                    secretAccessKey = secretAccessKey,
                    amzDate = amzDateProvider(),
                    payloadBytes = obj.bytes,
                    extraHeaders = mapOf("Content-Type" to "application/octet-stream"),
                ),
            )
            executeSigned(signed, method = "PUT", body = obj.bytes).use { resp ->
                if (!resp.isSuccessful) {
                    throw mapS3Status(resp.code, "S3 PUT $objectId failed")
                }
                receipts += UploadReceipt(
                    objectId = objectId,
                    objectName = obj.objectName,
                    packetSha256 = obj.packetSha256,
                    etag = resp.header("ETag"),
                    alreadyExisted = false,
                )
            }
        }
        receipts
    }

    override suspend fun download(refs: List<RemoteObjectRef>): List<DownloadedSyncObject> = withContext(Dispatchers.IO) {
        val out = mutableListOf<DownloadedSyncObject>()
        for (ref in refs) {
            val fullKey = "${vaultPrefix()}${ref.objectId.trimStart('/')}"
            val signed = AwsSigV4Signer.sign(
                AwsSigV4SignRequest(
                    addressingStyle = addressingStyle,
                    method = "GET",
                    endpointUrl = endpointUrl,
                    bucket = bucket,
                    objectKey = fullKey,
                    region = region,
                    accessKeyId = accessKeyId,
                    secretAccessKey = secretAccessKey,
                    amzDate = amzDateProvider(),
                ),
            )
            executeSigned(signed, method = "GET", body = null).use { resp ->
                if (resp.code == 404) return@use
                if (!resp.isSuccessful) throw mapS3Status(resp.code, "S3 GET ${ref.objectId} failed")
                val bytes = resp.body?.bytes() ?: ByteArray(0)
                out += DownloadedSyncObject(
                    ref = ref,
                    bytes = bytes,
                    packetSha256 = SyncCrypto.sha256Hex(bytes),
                    etag = resp.header("ETag") ?: ref.etag,
                )
            }
        }
        out
    }

    override suspend fun pruneObjects(refs: List<RemoteObjectRef>): Int = withContext(Dispatchers.IO) {
        var deleted = 0
        for (ref in refs) {
            val fullKey = "${vaultPrefix()}${ref.objectId.trimStart('/')}"
            val signed = AwsSigV4Signer.sign(
                AwsSigV4SignRequest(
                    addressingStyle = addressingStyle,
                    method = "DELETE",
                    endpointUrl = endpointUrl,
                    bucket = bucket,
                    objectKey = fullKey,
                    region = region,
                    accessKeyId = accessKeyId,
                    secretAccessKey = secretAccessKey,
                    amzDate = amzDateProvider(),
                ),
            )
            executeSigned(signed, method = "DELETE", body = null).use { resp ->
                if (resp.isSuccessful || resp.code == 404) {
                    deleted += 1
                }
            }
        }
        deleted
    }

    private fun executeSigned(
        signed: AwsSigV4SignedRequest,
        method: String,
        body: ByteArray?,
    ): okhttp3.Response {
        val rb = Request.Builder().url(signed.requestUrl)
        for ((k, v) in signed.headersToSend) {
            rb.header(k, v)
        }
        when (method) {
            "PUT" -> rb.put((body ?: ByteArray(0)).toRequestBody("application/octet-stream".toMediaType()))
            "DELETE" -> rb.delete()
            else -> rb.get()
        }
        val resp = try {
            client.newCall(rb.build()).execute()
        } catch (e: IOException) {
            throw SyncTransportException(
                SyncTransportErrorCode.NETWORK_ERROR,
                "S3 network error",
                retryable = true,
                cause = e,
            )
        }
        if (resp.code in 300..399) {
            val code = resp.code
            resp.close()
            throw SyncTransportException(
                SyncTransportErrorCode.REDIRECT_BLOCKED,
                "S3 3xx redirect strictly blocked (HTTP $code)",
                httpStatus = code,
                retryable = false,
            )
        }
        return resp
    }

    private fun mapS3Status(status: Int, msg: String): SyncTransportException {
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
            retryable = status == 429 || status == 503 || status >= 500,
        )
    }

    internal data class S3ListItem(val key: String, val etag: String?, val sizeBytes: Long?)
    internal data class S3ListPage(
        val contents: List<S3ListItem>,
        val isTruncated: Boolean,
        val hasIsTruncated: Boolean,
        val validXml: Boolean,
        val nextContinuationToken: String?,
    )

    internal fun parseListObjectsV2Xml(xml: String): S3ListPage {
        val invalid = S3ListPage(emptyList(), isTruncated = false, hasIsTruncated = false, validXml = false, nextContinuationToken = null)
        if (xml.isBlank()) return invalid
        if (xml.contains("<!DOCTYPE", ignoreCase = true) || xml.contains("<!ENTITY", ignoreCase = true)) {
            return invalid
        }
        val doc = try {
            val dbf = DocumentBuilderFactory.newInstance().apply {
                isNamespaceAware = true
                isExpandEntityReferences = false
                isXIncludeAware = false
                runCatching { setFeature("http://apache.org/xml/features/disallow-doctype-decl", true) }
                runCatching { setFeature("http://xml.org/sax/features/external-general-entities", false) }
                runCatching { setFeature("http://xml.org/sax/features/external-parameter-entities", false) }
                runCatching { setFeature("http://apache.org/xml/features/nonvalidating/load-external-dtd", false) }
            }
            val builder = dbf.newDocumentBuilder()
            builder.setErrorHandler(object : ErrorHandler {
                override fun warning(exception: SAXParseException) { throw exception }
                override fun error(exception: SAXParseException) { throw exception }
                override fun fatalError(exception: SAXParseException) { throw exception }
            })
            builder.parse(InputSource(StringReader(xml.removePrefix("\uFEFF"))))
        } catch (_: Exception) {
            return invalid
        }

        val root = doc.documentElement ?: return invalid
        val rootLocal = root.localName ?: root.tagName.substringAfter(':')
        if (rootLocal != "ListBucketResult") return invalid

        val directChildren = buildList {
            val nodes = root.childNodes
            for (i in 0 until nodes.length) {
                val n = nodes.item(i)
                if (n.nodeType == Node.ELEMENT_NODE && n is Element) {
                    add(n)
                }
            }
        }
        fun Element.elemLocalName(): String = localName ?: tagName.substringAfter(':')

        val truncElements = directChildren.filter { it.elemLocalName() == "IsTruncated" }
        if (truncElements.size != 1) {
            return S3ListPage(emptyList(), isTruncated = false, hasIsTruncated = false, validXml = true, nextContinuationToken = null)
        }
        val truncText = truncElements[0].textContent.trim().lowercase()
        if (truncText != "true" && truncText != "false") return invalid

        val tokenElements = directChildren.filter { it.elemLocalName() == "NextContinuationToken" }
        if (tokenElements.size > 1) return invalid
        val nextToken = tokenElements.firstOrNull()?.textContent?.trim()?.takeIf { it.isNotEmpty() }

        val items = mutableListOf<S3ListItem>()
        for (child in directChildren) {
            if (child.elemLocalName() != "Contents") continue
            var key: String? = null
            var etag: String? = null
            var sizeBytes: Long? = null
            val subNodes = child.childNodes
            for (j in 0 until subNodes.length) {
                val sub = subNodes.item(j)
                if (sub.nodeType != Node.ELEMENT_NODE || sub !is Element) continue
                when (sub.elemLocalName()) {
                    "Key" -> key = sub.textContent.trim()
                    "ETag" -> etag = sub.textContent.trim()
                    "Size" -> {
                        val sizeText = sub.textContent.trim()
                        sizeBytes = sizeText.toLongOrNull() ?: return invalid
                    }
                }
            }
            if (key.isNullOrEmpty()) return invalid
            items += S3ListItem(key, etag, sizeBytes)
        }

        return S3ListPage(
            contents = items,
            isTruncated = truncText == "true",
            hasIsTruncated = true,
            validXml = true,
            nextContinuationToken = nextToken,
        )
    }

    private fun parseSecureXml(xml: String, namespaceAware: Boolean): org.w3c.dom.Document? {
        if (xml.isBlank()) return null
        if (xml.contains("<!DOCTYPE", ignoreCase = true) || xml.contains("<!ENTITY", ignoreCase = true)) {
            return null
        }
        return try {
            val dbf = DocumentBuilderFactory.newInstance().apply {
                isNamespaceAware = namespaceAware
                isExpandEntityReferences = false
                isXIncludeAware = false
                runCatching { setFeature("http://apache.org/xml/features/disallow-doctype-decl", true) }
                runCatching { setFeature("http://xml.org/sax/features/external-general-entities", false) }
                runCatching { setFeature("http://xml.org/sax/features/external-parameter-entities", false) }
                runCatching { setFeature("http://apache.org/xml/features/nonvalidating/load-external-dtd", false) }
            }
            val builder = dbf.newDocumentBuilder()
            builder.setErrorHandler(object : ErrorHandler {
                override fun warning(exception: SAXParseException) { throw exception }
                override fun error(exception: SAXParseException) { throw exception }
                override fun fatalError(exception: SAXParseException) { throw exception }
            })
            builder.parse(InputSource(StringReader(xml.removePrefix("\uFEFF"))))
        } catch (_: Exception) {
            null
        }
    }

    private fun elementHasCodeValue(element: Element, expectedCode: String): Boolean {
        val local = element.localName ?: element.tagName.substringAfter(':')
        if (local.equals("Code", ignoreCase = true) && element.textContent.trim().equals(expectedCode, ignoreCase = true)) {
            return true
        }
        val children = element.childNodes
        for (i in 0 until children.length) {
            val child = children.item(i)
            if (child.nodeType == Node.ELEMENT_NODE && child is Element) {
                if (elementHasCodeValue(child, expectedCode)) return true
            }
        }
        return false
    }

    private fun isNoSuchBucket404Body(body: String): Boolean {
        if (body.isBlank()) return false
        val doc = parseSecureXml(body, namespaceAware = true)
            ?: parseSecureXml(body, namespaceAware = false)
            ?: return false
        val root = doc.documentElement ?: return false
        return elementHasCodeValue(root, "NoSuchBucket")
    }

    companion object {
        private const val MAX_LIST_PAGES = 100
    }
}
