package io.github.suirinx.gildstep.crypto

import io.github.suirinx.gildstep.model.MobileDraftEntryPayload
import io.github.suirinx.gildstep.model.MobileDraftHeaderV1
import io.github.suirinx.gildstep.model.MobileDraftPayloadV1
import io.github.suirinx.gildstep.model.MobileProjectionHeaderV1
import io.github.suirinx.gildstep.model.MobileProjectionManifestV1
import io.github.suirinx.gildstep.model.MobileProjectionPayloadV1
import io.github.suirinx.gildstep.model.MobileSyncConstants
import io.github.suirinx.gildstep.model.PairingConfig
import io.github.suirinx.gildstep.model.ParsedPairingUri
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.net.URI
import java.net.URLDecoder
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.charset.CharacterCodingException
import java.nio.charset.CodingErrorAction
import java.security.MessageDigest
import java.security.SecureRandom
import java.time.Instant
import java.time.LocalDate
import java.time.OffsetDateTime
import java.util.Base64
import java.util.zip.GZIPInputStream
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec
import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.longOrNull
import org.bouncycastle.crypto.generators.SCrypt

enum class MobileSyncCodecErrorCode {
    INVALID_PASSPHRASE,
    INVALID_MAGIC,
    INVALID_FRAME,
    INVALID_HEADER,
    INVALID_PAYLOAD,
    HEADER_PAYLOAD_MISMATCH,
    DECRYPT_FAILED,
    FILE_TOO_LARGE,
    INVALID_FILENAME,
    MANIFEST_INVALID,
    MANIFEST_EXTRA_KEY,
}

class MobileSyncCodecException(
    val code: MobileSyncCodecErrorCode,
    override val message: String,
    override val cause: Throwable? = null,
) : Exception(message, cause)

data class DecodedHfProj(
    val header: MobileProjectionHeaderV1,
    val payload: MobileProjectionPayloadV1,
    val sha256Hex: String,
    val sizeBytes: Int,
)

data class EncodedHfDraft(
    val frame: ByteArray,
    val header: MobileDraftHeaderV1,
    val headerJsonBytes: ByteArray,
    val aadBytes: ByteArray,
    val ciphertext: ByteArray,
    val authTag: ByteArray,
    val sha256Hex: String,
    val sizeBytes: Int,
    val fileName: String,
)

data class DecodedHfDraft(
    val header: MobileDraftHeaderV1,
    val payload: MobileDraftPayloadV1,
    val sha256Hex: String,
    val sizeBytes: Int,
)

object MobileSyncCrypto {
    private val GSPROJ_MAGIC_BYTES = "GSPROJ".toByteArray(Charsets.US_ASCII)
    private val GSDRAFT_MAGIC_BYTES = "GSDRAFT".toByteArray(Charsets.US_ASCII)
    private const val GSPROJ_MAX_HEADER_BYTES = 64 * 1024
    private const val GSDRAFT_MAX_HEADER_BYTES = 16 * 1024

    private val SHA256_HEX_RE = Regex("^[a-f0-9]{64}$")
    private val DRAFT_DEVICE_ID_RE = Regex("^[a-zA-Z0-9_-]{8,64}$")
    private val ISO_8601_TS_RE =
        Regex("^(\\d{4})-(\\d{2})-(\\d{2})T(\\d{2}):(\\d{2}):(\\d{2})(?:\\.\\d{1,9})?(Z|([+-])(\\d{2}):(\\d{2}))$")
    private val ISO_DATE_RE = Regex("^(\\d{4})-(\\d{2})-(\\d{2})$")
    private val FORBIDDEN_PAIRING_PARAM_RE =
        Regex("(pass|pwd|secret|token|pin|auth|key|user)", RegexOption.IGNORE_CASE)
    private val LAN_TOKEN_RE = Regex("^[A-Za-z0-9_-]{32,128}$")
    private val CONTROL_CHAR_RE = Regex("[\\u0000-\\u001F\\u007F]")
    private val RFC1918_172_RE = Regex("^172\\.(1[6-9]|2\\d|3[0-1])\\..*")
    private val FOLDER_HINT_STRIP_RE = Regex("[^a-zA-Z0-9._\\u4e00-\\u9fa5 -]")

    private val secureRandom = SecureRandom()

    @OptIn(ExperimentalSerializationApi::class)
    internal val wireEncodeJson = Json {
        encodeDefaults = true
        explicitNulls = false
        ignoreUnknownKeys = false
    }

    internal val projectionDecodeJson = Json {
        ignoreUnknownKeys = true
        isLenient = false
    }

    internal val strictDecodeJson = Json {
        ignoreUnknownKeys = false
        isLenient = false
    }

    // -----------------------------------------------------------------------
    // Byte, Base64, Hex, Hash & KDF Primitives
    // -----------------------------------------------------------------------

    fun sha256Hex(bytes: ByteArray): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(bytes)
        return toHex(digest)
    }

    fun toHex(bytes: ByteArray): String {
        val sb = StringBuilder(bytes.size * 2)
        for (b in bytes) {
            val v = b.toInt() and 0xFF
            sb.append(HEX_CHARS[v ushr 4])
            sb.append(HEX_CHARS[v and 0x0F])
        }
        return sb.toString()
    }

    fun fromHex(hex: String): ByteArray {
        val cleaned = hex.trim().lowercase()
        if (cleaned.length % 2 != 0 || !cleaned.all { it in '0'..'9' || it in 'a'..'f' }) {
            throw MobileSyncCodecException(MobileSyncCodecErrorCode.INVALID_FRAME, "Invalid hex input")
        }
        val out = ByteArray(cleaned.length / 2)
        for (i in out.indices) {
            out[i] = cleaned.substring(i * 2, i * 2 + 2).toInt(16).toByte()
        }
        return out
    }

    fun toBase64(bytes: ByteArray): String = Base64.getEncoder().encodeToString(bytes)

    fun fromBase64Strict(input: String): ByteArray {
        if (input.isEmpty() || input.length % 4 != 0) {
            throw MobileSyncCodecException(MobileSyncCodecErrorCode.INVALID_HEADER, "Invalid Base64 length")
        }
        for (c in input) {
            val ok = (c in 'A'..'Z') || (c in 'a'..'z') || (c in '0'..'9') || c == '+' || c == '/' || c == '='
            if (!ok) {
                throw MobileSyncCodecException(MobileSyncCodecErrorCode.INVALID_HEADER, "Invalid Base64 character")
            }
        }
        return try {
            val decoded = Base64.getDecoder().decode(input)
            if (Base64.getEncoder().encodeToString(decoded) != input) {
                throw MobileSyncCodecException(MobileSyncCodecErrorCode.INVALID_HEADER, "Non-canonical Base64 encoding")
            }
            decoded
        } catch (e: MobileSyncCodecException) {
            throw e
        } catch (e: IllegalArgumentException) {
            throw MobileSyncCodecException(MobileSyncCodecErrorCode.INVALID_HEADER, "Invalid Base64 value", e)
        }
    }

    fun deriveMobileSyncKey(passphrase: String, salt: ByteArray): ByteArray {
        if (passphrase.isEmpty()) {
            throw MobileSyncCodecException(
                MobileSyncCodecErrorCode.INVALID_PASSPHRASE,
                "Sync passphrase must be non-empty",
            )
        }
        if (salt.size != MobileSyncConstants.MOBILE_SALT_BYTES) {
            throw MobileSyncCodecException(
                MobileSyncCodecErrorCode.INVALID_HEADER,
                "Salt must be exactly ${MobileSyncConstants.MOBILE_SALT_BYTES} bytes",
            )
        }
        val passBytes = passphrase.toByteArray(Charsets.UTF_8)
        return try {
            SCrypt.generate(
                passBytes,
                salt,
                MobileSyncConstants.MOBILE_SCRYPT_N,
                MobileSyncConstants.MOBILE_SCRYPT_R,
                MobileSyncConstants.MOBILE_SCRYPT_P,
                MobileSyncConstants.MOBILE_KEY_LEN,
            )
        } finally {
            passBytes.fill(0)
        }
    }

    private fun decodeUtf8Strict(bytes: ByteArray, errorCode: MobileSyncCodecErrorCode): String {
        val decoder = Charsets.UTF_8.newDecoder()
            .onMalformedInput(CodingErrorAction.REPORT)
            .onUnmappableCharacter(CodingErrorAction.REPORT)
        return try {
            decoder.decode(ByteBuffer.wrap(bytes)).toString()
        } catch (e: CharacterCodingException) {
            throw MobileSyncCodecException(errorCode, "Malformed UTF-8 bytes", e)
        }
    }

    private fun writeUint32BE(value: Int): ByteArray {
        if (value < 0) {
            throw MobileSyncCodecException(MobileSyncCodecErrorCode.INVALID_FRAME, "Negative UInt32 length: $value")
        }
        return ByteBuffer.allocate(4).order(ByteOrder.BIG_ENDIAN).putInt(value).array()
    }

    private fun readUint32BE(bytes: ByteArray, offset: Int): Long {
        if (offset < 0 || offset + 4 > bytes.size) {
            throw MobileSyncCodecException(
                MobileSyncCodecErrorCode.INVALID_FRAME,
                "Truncated UInt32 header length field",
            )
        }
        val b0 = (bytes[offset].toInt() and 0xFF).toLong() shl 24
        val b1 = (bytes[offset + 1].toInt() and 0xFF).toLong() shl 16
        val b2 = (bytes[offset + 2].toInt() and 0xFF).toLong() shl 8
        val b3 = (bytes[offset + 3].toInt() and 0xFF).toLong()
        return b0 or b1 or b2 or b3
    }

    private fun concatBytes(vararg parts: ByteArray): ByteArray {
        val total = parts.sumOf { it.size }
        val out = ByteArray(total)
        var pos = 0
        for (part in parts) {
            System.arraycopy(part, 0, out, pos, part.size)
            pos += part.size
        }
        return out
    }

    // -----------------------------------------------------------------------
    // Timestamp, Date & Filename Validation
    // -----------------------------------------------------------------------

    fun isValidIsoTimestamp(raw: String?): Boolean {
        if (raw == null || !ISO_8601_TS_RE.matches(raw)) return false
        return try {
            OffsetDateTime.parse(raw)
            true
        } catch (_: Exception) {
            false
        }
    }

    fun isValidIsoCalendarDate(raw: String?): Boolean {
        if (raw == null || !ISO_DATE_RE.matches(raw)) return false
        return try {
            val d = LocalDate.parse(raw)
            d.year in 1970..2200
        } catch (_: Exception) {
            false
        }
    }

    fun isValidDraftFileName(fileName: String): Boolean {
        if (fileName.isEmpty() ||
            fileName.contains('/') ||
            fileName.contains('\\') ||
            fileName.contains("..") ||
            CONTROL_CHAR_RE.containsMatchIn(fileName)
        ) {
            return false
        }
        return MobileSyncConstants.MOBILE_DRAFT_FILENAME_REGEX.matches(fileName)
    }

    fun isValidProjectionFileName(fileName: String): Boolean {
        if (fileName.isEmpty() ||
            fileName.contains('/') ||
            fileName.contains('\\') ||
            fileName.contains("..") ||
            CONTROL_CHAR_RE.containsMatchIn(fileName)
        ) {
            return false
        }
        return MobileSyncConstants.MOBILE_PROJECTION_FILENAME_REGEX.matches(fileName)
    }

    fun buildDraftFilename(deviceId: String, seq: Int, frameSha256: String): String {
        val trimmedDeviceId = deviceId.trim()
        if (!DRAFT_DEVICE_ID_RE.matches(trimmedDeviceId)) {
            throw MobileSyncCodecException(
                MobileSyncCodecErrorCode.INVALID_FILENAME,
                "Draft deviceId must match ^[a-zA-Z0-9_-]{8,64}$, got \"$deviceId\"",
            )
        }
        if (seq < 1 || seq > 99_999_999) {
            throw MobileSyncCodecException(
                MobileSyncCodecErrorCode.INVALID_FILENAME,
                "Draft seq must be 1..99999999, got $seq",
            )
        }
        val normalizedSha = frameSha256.trim().lowercase()
        if (!SHA256_HEX_RE.matches(normalizedSha)) {
            throw MobileSyncCodecException(
                MobileSyncCodecErrorCode.INVALID_FILENAME,
                "Draft SHA-256 must be 64 lowercase hex chars",
            )
        }
        val paddedSeq = seq.toString().padStart(8, '0')
        val fileName = "draft-$trimmedDeviceId-$paddedSeq-${normalizedSha.take(12)}.gsdraft"
        if (!isValidDraftFileName(fileName)) {
            throw MobileSyncCodecException(
                MobileSyncCodecErrorCode.INVALID_FILENAME,
                "Generated draft filename invalid: $fileName",
            )
        }
        return fileName
    }

    // -----------------------------------------------------------------------
    // §6.2A Strict 16-Key Zero-Sensitive-Data Projection Manifest Parser
    // -----------------------------------------------------------------------

    fun parseProjectionManifestStrict(jsonText: String): MobileProjectionManifestV1 {
        if (jsonText.toByteArray(Charsets.UTF_8).size > MobileSyncConstants.MOBILE_PROJECTION_MANIFEST_MAX_BYTES) {
            throw MobileSyncCodecException(
                MobileSyncCodecErrorCode.FILE_TOO_LARGE,
                "mobile/projection-manifest.json exceeds 64 KiB cap",
            )
        }
        val parsed: JsonElement = try {
            strictDecodeJson.parseToJsonElement(jsonText)
        } catch (e: Exception) {
            throw MobileSyncCodecException(
                MobileSyncCodecErrorCode.MANIFEST_INVALID,
                "Invalid projection-manifest.json JSON",
                e,
            )
        }
        val obj = parsed as? JsonObject
            ?: throw MobileSyncCodecException(
                MobileSyncCodecErrorCode.MANIFEST_INVALID,
                "Projection manifest must be a JSON object",
            )

        val extraKeys = obj.keys.filter { it !in MobileSyncConstants.MOBILE_PROJECTION_MANIFEST_ALLOWED_KEYS }
        if (extraKeys.isNotEmpty()) {
            throw MobileSyncCodecException(
                MobileSyncCodecErrorCode.MANIFEST_EXTRA_KEY,
                "Forbidden extra key(s) in mobile/projection-manifest.json: ${extraKeys.joinToString(", ")}",
            )
        }

        val formatVersion = obj.requireSafeLong("formatVersion", MobileSyncCodecErrorCode.MANIFEST_INVALID)
        val packageKind = obj.requireString("packageKind", MobileSyncCodecErrorCode.MANIFEST_INVALID)
        val app = obj.requireString("app", MobileSyncCodecErrorCode.MANIFEST_INVALID)
        val profile = obj.requireString("profile", MobileSyncCodecErrorCode.MANIFEST_INVALID)
        val projectionSchemaVersion = obj.requireSafeLong("projectionSchemaVersion", MobileSyncCodecErrorCode.MANIFEST_INVALID)
        val sourceLedgerSchemaVersion = obj.requireSafeLong("sourceLedgerSchemaVersion", MobileSyncCodecErrorCode.MANIFEST_INVALID)
        val revision = obj.requireSafeLong("revision", MobileSyncCodecErrorCode.MANIFEST_INVALID)
        val sourceLedgerSha256 = obj.requireString("sourceLedgerSha256", MobileSyncCodecErrorCode.MANIFEST_INVALID)
        val deviceId = obj.requireString("deviceId", MobileSyncCodecErrorCode.MANIFEST_INVALID)
        val deviceName = obj.requireString("deviceName", MobileSyncCodecErrorCode.MANIFEST_INVALID)
        val updatedAt = obj.requireString("updatedAt", MobileSyncCodecErrorCode.MANIFEST_INVALID)
        val latestFile = obj.requireString("latestFile", MobileSyncCodecErrorCode.MANIFEST_INVALID)
        val sha256 = obj.requireString("sha256", MobileSyncCodecErrorCode.MANIFEST_INVALID)
        val sizeBytes = obj.requireSafeLong("sizeBytes", MobileSyncCodecErrorCode.MANIFEST_INVALID)
        val kdf = obj.requireString("kdf", MobileSyncCodecErrorCode.MANIFEST_INVALID)
        val cipher = obj.requireString("cipher", MobileSyncCodecErrorCode.MANIFEST_INVALID)

        val valid = formatVersion == 1L &&
            packageKind == "mobile_readonly_projection" &&
            app == "Gildstep" &&
            profile == "real" &&
            projectionSchemaVersion == MobileSyncConstants.MOBILE_PROJECTION_SCHEMA_VERSION.toLong() &&
            sourceLedgerSchemaVersion >= 1L &&
            sourceLedgerSchemaVersion <= Int.MAX_VALUE &&
            revision >= 1L &&
            revision <= MobileSyncConstants.MAX_SAFE_JS_INTEGER &&
            SHA256_HEX_RE.matches(sourceLedgerSha256) &&
            deviceId.isNotBlank() &&
            deviceId.length <= 128 &&
            deviceName.isNotBlank() &&
            deviceName.length <= 64 &&
            isValidIsoTimestamp(updatedAt) &&
            isValidProjectionFileName(latestFile) &&
            SHA256_HEX_RE.matches(sha256) &&
            sizeBytes in 1L..MobileSyncConstants.MOBILE_PROJECTION_MAX_BYTES.toLong() &&
            kdf == "scrypt" &&
            cipher == "aes-256-gcm"

        if (!valid) {
            throw MobileSyncCodecException(
                MobileSyncCodecErrorCode.MANIFEST_INVALID,
                "mobile/projection-manifest.json failed strict schema/allowlist validation",
            )
        }

        return MobileProjectionManifestV1(
            formatVersion = 1,
            packageKind = packageKind,
            app = app,
            profile = profile,
            projectionSchemaVersion = 1,
            sourceLedgerSchemaVersion = sourceLedgerSchemaVersion.toInt(),
            revision = revision,
            sourceLedgerSha256 = sourceLedgerSha256,
            deviceId = deviceId,
            deviceName = deviceName,
            updatedAt = updatedAt,
            latestFile = latestFile,
            sha256 = sha256,
            sizeBytes = sizeBytes,
            kdf = kdf,
            cipher = cipher,
        )
    }

    // -----------------------------------------------------------------------
    // §6.2B GSPROJ v1 / v1.1 Binary Decoder
    // -----------------------------------------------------------------------

    fun decodeHfProj(frameBytes: ByteArray, passphrase: String): DecodedHfProj {
        if (passphrase.isEmpty()) {
            throw MobileSyncCodecException(
                MobileSyncCodecErrorCode.INVALID_PASSPHRASE,
                "Passphrase is required to decrypt .gsproj",
            )
        }
        if (frameBytes.size > MobileSyncConstants.MOBILE_PROJECTION_MAX_BYTES) {
            throw MobileSyncCodecException(
                MobileSyncCodecErrorCode.FILE_TOO_LARGE,
                "GSPROJ frame (${frameBytes.size} bytes) exceeds ${MobileSyncConstants.MOBILE_PROJECTION_MAX_BYTES} byte cap",
            )
        }
        val minBytes = GSPROJ_MAGIC_BYTES.size + 4 + 2 + MobileSyncConstants.MOBILE_AUTH_TAG_BYTES
        if (frameBytes.size < minBytes) {
            throw MobileSyncCodecException(MobileSyncCodecErrorCode.INVALID_FRAME, "GSPROJ frame is truncated")
        }
        if (!frameBytes.copyOfRange(0, GSPROJ_MAGIC_BYTES.size).contentEquals(GSPROJ_MAGIC_BYTES)) {
            throw MobileSyncCodecException(MobileSyncCodecErrorCode.INVALID_MAGIC, "Invalid GSPROJ magic prefix")
        }

        val headerLenLong = readUint32BE(frameBytes, GSPROJ_MAGIC_BYTES.size)
        val headerStart = GSPROJ_MAGIC_BYTES.size + 4 // 10
        if (headerLenLong < 2L ||
            headerLenLong > GSPROJ_MAX_HEADER_BYTES.toLong() ||
            headerStart.toLong() + headerLenLong + MobileSyncConstants.MOBILE_AUTH_TAG_BYTES.toLong() > frameBytes.size.toLong()
        ) {
            throw MobileSyncCodecException(MobileSyncCodecErrorCode.INVALID_FRAME, "GSPROJ header length out of bounds")
        }
        val headerEnd = headerStart + headerLenLong.toInt()
        val aadBytes = frameBytes.copyOfRange(0, headerEnd)
        val headerJsonText = decodeUtf8Strict(
            frameBytes.copyOfRange(headerStart, headerEnd),
            MobileSyncCodecErrorCode.INVALID_HEADER,
        )
        val header = parseAndValidateProjectionHeader(headerJsonText)
        val salt = fromBase64Strict(header.saltBase64)
        val iv = fromBase64Strict(header.ivBase64)

        val ciphertextWithTag = frameBytes.copyOfRange(headerEnd, frameBytes.size)
        var derivedKey: ByteArray? = null
        var plainBytes: ByteArray = try {
            derivedKey = deriveMobileSyncKey(passphrase, salt)
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(
                Cipher.DECRYPT_MODE,
                SecretKeySpec(derivedKey, "AES"),
                GCMParameterSpec(MobileSyncConstants.MOBILE_AUTH_TAG_BYTES * 8, iv),
            )
            cipher.updateAAD(aadBytes)
            cipher.doFinal(ciphertextWithTag)
        } catch (e: MobileSyncCodecException) {
            throw e
        } catch (e: Exception) {
            throw MobileSyncCodecException(
                MobileSyncCodecErrorCode.DECRYPT_FAILED,
                "GSPROJ decryption failed: wrong passphrase or tampered frame/AAD/tag",
                e,
            )
        } finally {
            derivedKey?.fill(0)
        }

        if (header.compression == "gzip") {
            plainBytes = gunzipWithCap(
                plainBytes,
                MobileSyncConstants.MOBILE_PROJECTION_MAX_DECOMPRESSED_BYTES,
            )
        }

        val payloadJsonText = decodeUtf8Strict(plainBytes, MobileSyncCodecErrorCode.INVALID_PAYLOAD)
        val payload = parseAndValidateProjectionPayload(payloadJsonText)

        return DecodedHfProj(
            header = header,
            payload = payload,
            sha256Hex = sha256Hex(frameBytes),
            sizeBytes = frameBytes.size,
        )
    }

    private fun gunzipWithCap(compressed: ByteArray, maxBytes: Int): ByteArray {
        return try {
            GZIPInputStream(ByteArrayInputStream(compressed)).use { gis ->
                val out = ByteArrayOutputStream()
                val buf = ByteArray(8192)
                var total = 0
                while (true) {
                    val read = gis.read(buf)
                    if (read == -1) break
                    total += read
                    if (total > maxBytes) {
                        throw MobileSyncCodecException(
                            MobileSyncCodecErrorCode.INVALID_PAYLOAD,
                            "GSPROJ gzip decompressed size exceeded safety cap ($maxBytes bytes)",
                        )
                    }
                    out.write(buf, 0, read)
                }
                out.toByteArray()
            }
        } catch (e: MobileSyncCodecException) {
            throw e
        } catch (e: Exception) {
            throw MobileSyncCodecException(
                MobileSyncCodecErrorCode.INVALID_PAYLOAD,
                "GSPROJ gzip decompression failed",
                e,
            )
        }
    }

    private fun parseAndValidateProjectionHeader(headerJsonText: String): MobileProjectionHeaderV1 {
        val elem = try {
            strictDecodeJson.parseToJsonElement(headerJsonText)
        } catch (e: Exception) {
            throw MobileSyncCodecException(
                MobileSyncCodecErrorCode.INVALID_HEADER,
                "Malformed JSON in GSPROJ header",
                e,
            )
        }
        val h = elem as? JsonObject
            ?: throw MobileSyncCodecException(
                MobileSyncCodecErrorCode.INVALID_HEADER,
                "GSPROJ header must be a JSON object",
            )
        val magic = h.requireString("magic", MobileSyncCodecErrorCode.INVALID_HEADER)
        val version = h.requireSafeLong("version", MobileSyncCodecErrorCode.INVALID_HEADER)
        val kdf = h.requireString("kdf", MobileSyncCodecErrorCode.INVALID_HEADER)
        val scryptN = h.requireSafeLong("scryptN", MobileSyncCodecErrorCode.INVALID_HEADER)
        val scryptR = h.requireSafeLong("scryptR", MobileSyncCodecErrorCode.INVALID_HEADER)
        val scryptP = h.requireSafeLong("scryptP", MobileSyncCodecErrorCode.INVALID_HEADER)
        val keyLen = h.requireSafeLong("keyLen", MobileSyncCodecErrorCode.INVALID_HEADER)
        val saltBase64 = h.requireString("saltBase64", MobileSyncCodecErrorCode.INVALID_HEADER)
        val ivBase64 = h.requireString("ivBase64", MobileSyncCodecErrorCode.INVALID_HEADER)
        val createdAt = h.requireString("createdAt", MobileSyncCodecErrorCode.INVALID_HEADER)
        val appId = h.requireString("appId", MobileSyncCodecErrorCode.INVALID_HEADER)
        val profile = h.requireString("profile", MobileSyncCodecErrorCode.INVALID_HEADER)
        val projectionSchemaVersion = h.requireSafeLong("projectionSchemaVersion", MobileSyncCodecErrorCode.INVALID_HEADER)
        val sourceLedgerRevision = h.requireSafeLong("sourceLedgerRevision", MobileSyncCodecErrorCode.INVALID_HEADER)
        val sourceLedgerSha256 = h.requireString("sourceLedgerSha256", MobileSyncCodecErrorCode.INVALID_HEADER)
        val compression = h.requireString("compression", MobileSyncCodecErrorCode.INVALID_HEADER)

        val valid = magic == MobileSyncConstants.GSPROJ_MAGIC &&
            version == 1L &&
            kdf == "scrypt" &&
            scryptN == MobileSyncConstants.MOBILE_SCRYPT_N.toLong() &&
            scryptR == MobileSyncConstants.MOBILE_SCRYPT_R.toLong() &&
            scryptP == MobileSyncConstants.MOBILE_SCRYPT_P.toLong() &&
            keyLen == MobileSyncConstants.MOBILE_KEY_LEN.toLong() &&
            isValidIsoTimestamp(createdAt) &&
            appId == MobileSyncConstants.MOBILE_CRYPTO_APP_ID &&
            profile == "real" &&
            projectionSchemaVersion == MobileSyncConstants.MOBILE_PROJECTION_SCHEMA_VERSION.toLong() &&
            sourceLedgerRevision in 1L..MobileSyncConstants.MAX_SAFE_JS_INTEGER &&
            SHA256_HEX_RE.matches(sourceLedgerSha256) &&
            compression in MobileSyncConstants.MOBILE_PROJECTION_COMPRESSIONS

        if (!valid) {
            throw MobileSyncCodecException(
                MobileSyncCodecErrorCode.INVALID_HEADER,
                "GSPROJ header failed strict validation",
            )
        }
        val salt = fromBase64Strict(saltBase64)
        val iv = fromBase64Strict(ivBase64)
        if (salt.size != MobileSyncConstants.MOBILE_SALT_BYTES || iv.size != MobileSyncConstants.MOBILE_IV_BYTES) {
            throw MobileSyncCodecException(
                MobileSyncCodecErrorCode.INVALID_HEADER,
                "GSPROJ header salt (16B) or iv (12B) length invalid",
            )
        }

        return MobileProjectionHeaderV1(
            magic = magic,
            version = 1,
            kdf = kdf,
            scryptN = MobileSyncConstants.MOBILE_SCRYPT_N,
            scryptR = MobileSyncConstants.MOBILE_SCRYPT_R,
            scryptP = MobileSyncConstants.MOBILE_SCRYPT_P,
            keyLen = MobileSyncConstants.MOBILE_KEY_LEN,
            saltBase64 = saltBase64,
            ivBase64 = ivBase64,
            createdAt = createdAt,
            appId = appId,
            profile = profile,
            projectionSchemaVersion = MobileSyncConstants.MOBILE_PROJECTION_SCHEMA_VERSION,
            sourceLedgerRevision = sourceLedgerRevision,
            sourceLedgerSha256 = sourceLedgerSha256,
            compression = compression,
        )
    }

    private fun parseAndValidateProjectionPayload(payloadJsonText: String): MobileProjectionPayloadV1 {
        val elem = try {
            projectionDecodeJson.parseToJsonElement(payloadJsonText)
        } catch (e: Exception) {
            throw MobileSyncCodecException(
                MobileSyncCodecErrorCode.INVALID_PAYLOAD,
                "GSPROJ decrypted payload is not valid JSON",
                e,
            )
        }
        val obj = elem as? JsonObject
            ?: throw MobileSyncCodecException(
                MobileSyncCodecErrorCode.INVALID_PAYLOAD,
                "GSPROJ payload must be a JSON object",
            )

        // Structural validation matching desktop mobileSyncCodec.ts
        val generatedAt = obj.requireString("generatedAt", MobileSyncCodecErrorCode.INVALID_PAYLOAD)
        val asOfDate = obj.requireString("asOfDate", MobileSyncCodecErrorCode.INVALID_PAYLOAD)
        val baseCurrency = obj.requireString("baseCurrency", MobileSyncCodecErrorCode.INVALID_PAYLOAD)
        val displayCurrency = obj.requireString("displayCurrency", MobileSyncCodecErrorCode.INVALID_PAYLOAD)
        val privacyDefaultMasked = (obj["privacyDefaultMasked"] as? JsonPrimitive)?.booleanOrNull
        if (!isValidIsoTimestamp(generatedAt) ||
            !isValidIsoCalendarDate(asOfDate) ||
            baseCurrency !in MobileSyncConstants.SUPPORTED_CURRENCIES ||
            displayCurrency !in MobileSyncConstants.SUPPORTED_CURRENCIES ||
            privacyDefaultMasked != true
        ) {
            throw MobileSyncCodecException(
                MobileSyncCodecErrorCode.INVALID_PAYLOAD,
                "GSPROJ payload failed core field validation",
            )
        }

        val payloadVersionElem = obj["payloadVersion"]
        if (payloadVersionElem != null) {
            val pv = (payloadVersionElem as? JsonPrimitive)?.longOrNull
            if (pv != 1L && pv != 2L) {
                throw MobileSyncCodecException(
                    MobileSyncCodecErrorCode.INVALID_PAYLOAD,
                    "GSPROJ payloadVersion must be 1 or 2",
                )
            }
        }

        val ackArr = obj["acknowledgedDraftIds"] as? JsonArray
            ?: throw MobileSyncCodecException(
                MobileSyncCodecErrorCode.INVALID_PAYLOAD,
                "GSPROJ acknowledgedDraftIds must be an array",
            )
        if (!ackArr.all { it is JsonPrimitive && it.isString && it.content.isNotEmpty() }) {
            throw MobileSyncCodecException(
                MobileSyncCodecErrorCode.INVALID_PAYLOAD,
                "GSPROJ acknowledgedDraftIds entries must be non-empty strings",
            )
        }

        return try {
            projectionDecodeJson.decodeFromJsonElement(MobileProjectionPayloadV1.serializer(), obj)
        } catch (e: Exception) {
            throw MobileSyncCodecException(
                MobileSyncCodecErrorCode.INVALID_PAYLOAD,
                "GSPROJ payload deserialization failed",
                e,
            )
        }
    }

    // -----------------------------------------------------------------------
    // §6.3B & §6.4 GSDRAFT v1 / v1.1 Binary Encoder & Decoder
    // -----------------------------------------------------------------------

    fun encodeHfDraft(
        payload: MobileDraftPayloadV1,
        seq: Int,
        passphrase: String,
        saltOverride: ByteArray? = null,
        ivOverride: ByteArray? = null,
        createdAtOverride: String? = null,
    ): EncodedHfDraft {
        if (passphrase.length < 6) {
            throw MobileSyncCodecException(
                MobileSyncCodecErrorCode.INVALID_PASSPHRASE,
                "Passphrase must be at least 6 characters for GSDRAFT encoding",
            )
        }
        val validatedPayload = validateDraftPayload(payload)
        if (seq < 1 || seq > 99_999_999) {
            throw MobileSyncCodecException(
                MobileSyncCodecErrorCode.INVALID_HEADER,
                "Draft seq must be 1..99999999, got $seq",
            )
        }

        val salt = if (saltOverride != null) {
            saltOverride.copyOf()
        } else {
            ByteArray(MobileSyncConstants.MOBILE_SALT_BYTES).also { secureRandom.nextBytes(it) }
        }
        val iv = if (ivOverride != null) {
            ivOverride.copyOf()
        } else {
            ByteArray(MobileSyncConstants.MOBILE_IV_BYTES).also { secureRandom.nextBytes(it) }
        }
        if (salt.size != MobileSyncConstants.MOBILE_SALT_BYTES || iv.size != MobileSyncConstants.MOBILE_IV_BYTES) {
            throw MobileSyncCodecException(
                MobileSyncCodecErrorCode.INVALID_HEADER,
                "Salt must be 16 bytes and IV must be 12 bytes",
            )
        }

        val createdAt = createdAtOverride ?: Instant.now().toString()
        if (!isValidIsoTimestamp(createdAt)) {
            throw MobileSyncCodecException(
                MobileSyncCodecErrorCode.INVALID_HEADER,
                "Invalid createdAt ISO timestamp: $createdAt",
            )
        }

        val header = MobileDraftHeaderV1(
            saltBase64 = toBase64(salt),
            ivBase64 = toBase64(iv),
            createdAt = createdAt,
            deviceId = validatedPayload.deviceId,
            seq = seq,
            draftId = validatedPayload.draftId,
        )

        val headerJsonBytes = wireEncodeJson
            .encodeToString(MobileDraftHeaderV1.serializer(), header)
            .toByteArray(Charsets.UTF_8)
        if (headerJsonBytes.size > GSDRAFT_MAX_HEADER_BYTES) {
            throw MobileSyncCodecException(
                MobileSyncCodecErrorCode.INVALID_HEADER,
                "GSDRAFT header exceeds maximum size",
            )
        }
        val lenBytes = writeUint32BE(headerJsonBytes.size)
        val aadBytes = concatBytes(GSDRAFT_MAGIC_BYTES, lenBytes, headerJsonBytes)
        val payloadJsonBytes = wireEncodeJson
            .encodeToString(MobileDraftPayloadV1.serializer(), validatedPayload)
            .toByteArray(Charsets.UTF_8)

        var derivedKey: ByteArray? = null
        try {
            derivedKey = deriveMobileSyncKey(passphrase, salt)
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(
                Cipher.ENCRYPT_MODE,
                SecretKeySpec(derivedKey, "AES"),
                GCMParameterSpec(MobileSyncConstants.MOBILE_AUTH_TAG_BYTES * 8, iv),
            )
            cipher.updateAAD(aadBytes)
            val encryptedWithTag = cipher.doFinal(payloadJsonBytes)
            val tagStart = encryptedWithTag.size - MobileSyncConstants.MOBILE_AUTH_TAG_BYTES
            val ciphertext = encryptedWithTag.copyOfRange(0, tagStart)
            val authTag = encryptedWithTag.copyOfRange(tagStart, encryptedWithTag.size)
            val frame = concatBytes(aadBytes, ciphertext, authTag)

            if (frame.size > MobileSyncConstants.MOBILE_DRAFT_MAX_BYTES) {
                throw MobileSyncCodecException(
                    MobileSyncCodecErrorCode.FILE_TOO_LARGE,
                    "GSDRAFT frame (${frame.size} bytes) exceeds 256 KiB cap",
                )
            }

            val sha256 = sha256Hex(frame)
            val fileName = buildDraftFilename(validatedPayload.deviceId, seq, sha256)

            return EncodedHfDraft(
                frame = frame,
                header = header,
                headerJsonBytes = headerJsonBytes,
                aadBytes = aadBytes,
                ciphertext = ciphertext,
                authTag = authTag,
                sha256Hex = sha256,
                sizeBytes = frame.size,
                fileName = fileName,
            )
        } finally {
            derivedKey?.fill(0)
        }
    }

    fun decodeHfDraft(frameBytes: ByteArray, passphrase: String): DecodedHfDraft {
        if (passphrase.isEmpty()) {
            throw MobileSyncCodecException(
                MobileSyncCodecErrorCode.INVALID_PASSPHRASE,
                "Passphrase is required to decrypt .gsdraft",
            )
        }
        if (frameBytes.size > MobileSyncConstants.MOBILE_DRAFT_MAX_BYTES) {
            throw MobileSyncCodecException(
                MobileSyncCodecErrorCode.FILE_TOO_LARGE,
                "GSDRAFT frame (${frameBytes.size} bytes) exceeds 256 KiB cap",
            )
        }
        val minBytes = GSDRAFT_MAGIC_BYTES.size + 4 + 2 + MobileSyncConstants.MOBILE_AUTH_TAG_BYTES
        if (frameBytes.size < minBytes) {
            throw MobileSyncCodecException(MobileSyncCodecErrorCode.INVALID_FRAME, "GSDRAFT frame is truncated")
        }
        if (!frameBytes.copyOfRange(0, GSDRAFT_MAGIC_BYTES.size).contentEquals(GSDRAFT_MAGIC_BYTES)) {
            throw MobileSyncCodecException(MobileSyncCodecErrorCode.INVALID_MAGIC, "Invalid GSDRAFT magic prefix")
        }

        val headerLenLong = readUint32BE(frameBytes, GSDRAFT_MAGIC_BYTES.size)
        val headerStart = GSDRAFT_MAGIC_BYTES.size + 4 // 11
        if (headerLenLong < 2L ||
            headerLenLong > GSDRAFT_MAX_HEADER_BYTES.toLong() ||
            headerStart.toLong() + headerLenLong + MobileSyncConstants.MOBILE_AUTH_TAG_BYTES.toLong() > frameBytes.size.toLong()
        ) {
            throw MobileSyncCodecException(MobileSyncCodecErrorCode.INVALID_FRAME, "GSDRAFT header length out of bounds")
        }
        val headerEnd = headerStart + headerLenLong.toInt()
        val aadBytes = frameBytes.copyOfRange(0, headerEnd)
        val headerJsonText = decodeUtf8Strict(
            frameBytes.copyOfRange(headerStart, headerEnd),
            MobileSyncCodecErrorCode.INVALID_HEADER,
        )
        val header = parseAndValidateDraftHeader(headerJsonText)
        val salt = fromBase64Strict(header.saltBase64)
        val iv = fromBase64Strict(header.ivBase64)

        val ciphertextWithTag = frameBytes.copyOfRange(headerEnd, frameBytes.size)
        var derivedKey: ByteArray? = null
        val plainBytes: ByteArray = try {
            derivedKey = deriveMobileSyncKey(passphrase, salt)
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(
                Cipher.DECRYPT_MODE,
                SecretKeySpec(derivedKey, "AES"),
                GCMParameterSpec(MobileSyncConstants.MOBILE_AUTH_TAG_BYTES * 8, iv),
            )
            cipher.updateAAD(aadBytes)
            cipher.doFinal(ciphertextWithTag)
        } catch (e: MobileSyncCodecException) {
            throw e
        } catch (e: Exception) {
            throw MobileSyncCodecException(
                MobileSyncCodecErrorCode.DECRYPT_FAILED,
                "GSDRAFT decryption failed: wrong passphrase or tampered frame/AAD/tag",
                e,
            )
        } finally {
            derivedKey?.fill(0)
        }

        val payloadJsonText = decodeUtf8Strict(plainBytes, MobileSyncCodecErrorCode.INVALID_PAYLOAD)
        val payload = try {
            validateDraftPayload(
                projectionDecodeJson.decodeFromString(MobileDraftPayloadV1.serializer(), payloadJsonText),
            )
        } catch (e: MobileSyncCodecException) {
            throw e
        } catch (e: Exception) {
            throw MobileSyncCodecException(
                MobileSyncCodecErrorCode.INVALID_PAYLOAD,
                "GSDRAFT decrypted payload is not valid JSON",
                e,
            )
        }

        if (header.draftId != payload.draftId || header.deviceId != payload.deviceId) {
            throw MobileSyncCodecException(
                MobileSyncCodecErrorCode.HEADER_PAYLOAD_MISMATCH,
                "GSDRAFT header draftId/deviceId does not match decrypted payload",
            )
        }

        return DecodedHfDraft(
            header = header,
            payload = payload,
            sha256Hex = sha256Hex(frameBytes),
            sizeBytes = frameBytes.size,
        )
    }

    private fun parseAndValidateDraftHeader(headerJsonText: String): MobileDraftHeaderV1 {
        val elem = try {
            strictDecodeJson.parseToJsonElement(headerJsonText)
        } catch (e: Exception) {
            throw MobileSyncCodecException(
                MobileSyncCodecErrorCode.INVALID_HEADER,
                "Malformed JSON in GSDRAFT header",
                e,
            )
        }
        val h = elem as? JsonObject
            ?: throw MobileSyncCodecException(
                MobileSyncCodecErrorCode.INVALID_HEADER,
                "GSDRAFT header must be a JSON object",
            )
        val magic = h.requireString("magic", MobileSyncCodecErrorCode.INVALID_HEADER)
        val version = h.requireSafeLong("version", MobileSyncCodecErrorCode.INVALID_HEADER)
        val kdf = h.requireString("kdf", MobileSyncCodecErrorCode.INVALID_HEADER)
        val scryptN = h.requireSafeLong("scryptN", MobileSyncCodecErrorCode.INVALID_HEADER)
        val scryptR = h.requireSafeLong("scryptR", MobileSyncCodecErrorCode.INVALID_HEADER)
        val scryptP = h.requireSafeLong("scryptP", MobileSyncCodecErrorCode.INVALID_HEADER)
        val keyLen = h.requireSafeLong("keyLen", MobileSyncCodecErrorCode.INVALID_HEADER)
        val saltBase64 = h.requireString("saltBase64", MobileSyncCodecErrorCode.INVALID_HEADER)
        val ivBase64 = h.requireString("ivBase64", MobileSyncCodecErrorCode.INVALID_HEADER)
        val createdAt = h.requireString("createdAt", MobileSyncCodecErrorCode.INVALID_HEADER)
        val appId = h.requireString("appId", MobileSyncCodecErrorCode.INVALID_HEADER)
        val profile = h.requireString("profile", MobileSyncCodecErrorCode.INVALID_HEADER)
        val draftSchemaVersion = h.requireSafeLong("draftSchemaVersion", MobileSyncCodecErrorCode.INVALID_HEADER)
        val deviceId = h.requireString("deviceId", MobileSyncCodecErrorCode.INVALID_HEADER)
        val seq = h.requireSafeLong("seq", MobileSyncCodecErrorCode.INVALID_HEADER)
        val draftId = h.requireString("draftId", MobileSyncCodecErrorCode.INVALID_HEADER)

        val valid = magic == MobileSyncConstants.GSDRAFT_MAGIC &&
            version == 1L &&
            kdf == "scrypt" &&
            scryptN == MobileSyncConstants.MOBILE_SCRYPT_N.toLong() &&
            scryptR == MobileSyncConstants.MOBILE_SCRYPT_R.toLong() &&
            scryptP == MobileSyncConstants.MOBILE_SCRYPT_P.toLong() &&
            keyLen == MobileSyncConstants.MOBILE_KEY_LEN.toLong() &&
            isValidIsoTimestamp(createdAt) &&
            appId == MobileSyncConstants.MOBILE_CRYPTO_APP_ID &&
            profile == "real" &&
            draftSchemaVersion == MobileSyncConstants.MOBILE_DRAFT_SCHEMA_VERSION.toLong() &&
            DRAFT_DEVICE_ID_RE.matches(deviceId) &&
            seq in 1L..99_999_999L &&
            draftId.trim().length >= 8 &&
            draftId.length <= 128

        if (!valid) {
            throw MobileSyncCodecException(
                MobileSyncCodecErrorCode.INVALID_HEADER,
                "GSDRAFT header failed strict validation",
            )
        }
        val salt = fromBase64Strict(saltBase64)
        val iv = fromBase64Strict(ivBase64)
        if (salt.size != MobileSyncConstants.MOBILE_SALT_BYTES || iv.size != MobileSyncConstants.MOBILE_IV_BYTES) {
            throw MobileSyncCodecException(
                MobileSyncCodecErrorCode.INVALID_HEADER,
                "GSDRAFT header salt (16B) or iv (12B) length invalid",
            )
        }

        return MobileDraftHeaderV1(
            magic = magic,
            version = 1,
            kdf = kdf,
            scryptN = MobileSyncConstants.MOBILE_SCRYPT_N,
            scryptR = MobileSyncConstants.MOBILE_SCRYPT_R,
            scryptP = MobileSyncConstants.MOBILE_SCRYPT_P,
            keyLen = MobileSyncConstants.MOBILE_KEY_LEN,
            saltBase64 = saltBase64,
            ivBase64 = ivBase64,
            createdAt = createdAt,
            appId = appId,
            profile = profile,
            draftSchemaVersion = MobileSyncConstants.MOBILE_DRAFT_SCHEMA_VERSION,
            deviceId = deviceId,
            seq = seq.toInt(),
            draftId = draftId,
        )
    }

    fun validateDraftPayload(payload: MobileDraftPayloadV1): MobileDraftPayloadV1 {
        if (payload.draftId.trim().length < 8 ||
            payload.draftId.length > 128 ||
            payload.idempotencyKey.isBlank() ||
            payload.idempotencyKey.length > 128 ||
            !DRAFT_DEVICE_ID_RE.matches(payload.deviceId) ||
            !isValidIsoTimestamp(payload.createdAt) ||
            payload.baseLedgerRevision < 0L ||
            payload.baseLedgerRevision > MobileSyncConstants.MAX_SAFE_JS_INTEGER ||
            payload.draftKind !in MobileSyncConstants.MOBILE_DRAFT_KINDS
        ) {
            throw MobileSyncCodecException(
                MobileSyncCodecErrorCode.INVALID_PAYLOAD,
                "GSDRAFT payload envelope failed validation",
            )
        }

        val entry: MobileDraftEntryPayload = payload.payload
        val isMutationDraft = payload.draftKind == "edit_activity_draft" ||
            payload.draftKind == "reverse_activity_draft"

        if (isMutationDraft) {
            val targetId = entry.targetEventId?.trim()
            if (targetId.isNullOrEmpty() || targetId.length > 128) {
                throw MobileSyncCodecException(
                    MobileSyncCodecErrorCode.INVALID_PAYLOAD,
                    "GSDRAFT ${payload.draftKind} requires a non-empty targetEventId",
                )
            }
            if (!isValidIsoCalendarDate(entry.eventDate)) {
                throw MobileSyncCodecException(
                    MobileSyncCodecErrorCode.INVALID_PAYLOAD,
                    "GSDRAFT entry eventDate must be a valid YYYY-MM-DD date",
                )
            }
            if (entry.currency !in MobileSyncConstants.SUPPORTED_CURRENCIES) {
                throw MobileSyncCodecException(
                    MobileSyncCodecErrorCode.INVALID_PAYLOAD,
                    "GSDRAFT entry currency is invalid: ${entry.currency}",
                )
            }
        } else {
            if (!isValidIsoCalendarDate(entry.eventDate) ||
                entry.currency !in MobileSyncConstants.SUPPORTED_CURRENCIES
            ) {
                throw MobileSyncCodecException(
                    MobileSyncCodecErrorCode.INVALID_PAYLOAD,
                    "GSDRAFT entry payload requires valid eventDate and currency",
                )
            }
        }

        if (entry.feeMinor != null && entry.feeMinor < 0L) {
            throw MobileSyncCodecException(
                MobileSyncCodecErrorCode.INVALID_PAYLOAD,
                "feeMinor must be non-negative",
            )
        }
        if (entry.taxMinor != null && entry.taxMinor < 0L) {
            throw MobileSyncCodecException(
                MobileSyncCodecErrorCode.INVALID_PAYLOAD,
                "taxMinor must be non-negative",
            )
        }
        if (entry.reason != null && entry.reason.length > 500) {
            throw MobileSyncCodecException(
                MobileSyncCodecErrorCode.INVALID_PAYLOAD,
                "reason must be at most 500 characters",
            )
        }
        return payload.copy(
            payload = entry.copy(targetEventId = entry.targetEventId?.trim()),
        )
    }

    // -----------------------------------------------------------------------
    // Zero-Secret Mobile Pairing URI Parser (Folder / WebDAV / LAN Wi-Fi)
    // Exact parity with desktop/src/shared/engine/mobileSyncCodec.ts lines 1430-1688
    // -----------------------------------------------------------------------

    fun isAllowedLanHost(host: String): Boolean {
        val lower = host.trim().removePrefix("[").removeSuffix("]").lowercase()
        if (lower.isEmpty()) return false
        // Explicitly reject link-local cloud metadata / autoconfig addresses
        if (lower.startsWith("169.254.") || lower.startsWith("fe80:")) return false
        if (lower == "127.0.0.1" || lower == "localhost" || lower == "::1") return true
        if (lower.startsWith("10.") || lower.startsWith("192.168.")) return true
        if (RFC1918_172_RE.matches(lower)) return true
        return false
    }

    fun parsePairingUri(uri: String): ParsedPairingUri {
        val parsed = try {
            URI(uri.trim())
        } catch (e: Exception) {
            throw MobileSyncCodecException(
                MobileSyncCodecErrorCode.INVALID_PAYLOAD,
                "Invalid mobile pairing URI",
                e,
            )
        }

        if (!parsed.scheme.equals("gildstep", ignoreCase = true) ||
            parsed.host != "pair" ||
            parsed.path != "/v1"
        ) {
            throw MobileSyncCodecException(
                MobileSyncCodecErrorCode.INVALID_PAYLOAD,
                "Unsupported pairing URI scheme or path",
            )
        }
        if (!parsed.rawUserInfo.isNullOrEmpty()) {
            throw MobileSyncCodecException(
                MobileSyncCodecErrorCode.INVALID_PAYLOAD,
                "Pairing URI must never contain embedded credentials",
            )
        }

        val params = parseQueryParams(parsed.rawQuery ?: "")
        val isLanChannel = params["channel"] == "lan"

        // Reject forbidden secret query params (allow ONLY `lanToken` on `channel=lan`)
        for (key in params.keys) {
            if (isLanChannel && key == "lanToken") continue
            if (FORBIDDEN_PAIRING_PARAM_RE.containsMatchIn(key)) {
                throw MobileSyncCodecException(
                    MobileSyncCodecErrorCode.INVALID_PAYLOAD,
                    "Forbidden credential parameter \"$key\" in pairing URI",
                )
            }
        }

        val version = params["v"]
        val appId = params["app"]
        val dn = params["dn"]?.trim()
        val cs = params["cs"]

        if (version != "1" ||
            appId != MobileSyncConstants.MOBILE_CRYPTO_APP_ID ||
            dn.isNullOrEmpty() ||
            cs != MobileSyncConstants.MOBILE_CRYPTO_SPEC_LABEL
        ) {
            throw MobileSyncCodecException(
                MobileSyncCodecErrorCode.INVALID_PAYLOAD,
                "Pairing URI missing required protocol parameters",
            )
        }

        if (isLanChannel) {
            val lanUrlRaw = params["lanUrl"]?.trim()
            val lanToken = params["lanToken"]?.trim()
            if (lanUrlRaw.isNullOrEmpty() || lanToken.isNullOrEmpty() || !LAN_TOKEN_RE.matches(lanToken)) {
                throw MobileSyncCodecException(
                    MobileSyncCodecErrorCode.INVALID_PAYLOAD,
                    "LAN pairing URI missing valid lanUrl or lanToken",
                )
            }
            val parsedLan = try {
                URI(lanUrlRaw)
            } catch (e: Exception) {
                throw MobileSyncCodecException(
                    MobileSyncCodecErrorCode.INVALID_PAYLOAD,
                    "Invalid lanUrl inside LAN pairing URI",
                    e,
                )
            }
            val lanHost = parsedLan.host
            if (!parsedLan.scheme.equals("http", ignoreCase = true) ||
                !parsedLan.rawUserInfo.isNullOrEmpty() ||
                !parsedLan.rawQuery.isNullOrEmpty() ||
                !parsedLan.rawFragment.isNullOrEmpty() ||
                lanHost.isNullOrEmpty() ||
                !isAllowedLanHost(lanHost)
            ) {
                throw MobileSyncCodecException(
                    MobileSyncCodecErrorCode.INVALID_PAYLOAD,
                    "lanUrl must point to a clean local RFC1918/loopback http:// host without credentials",
                )
            }
            val cleanLanOrigin = buildString {
                append("http://")
                append(lanHost.lowercase())
                if (parsedLan.port > 0) {
                    append(':')
                    append(parsedLan.port)
                }
            }
            return ParsedPairingUri(
                config = PairingConfig.Lan(
                    deviceName = dn.take(32),
                    lanUrl = cleanLanOrigin,
                    hasSessionToken = true,
                ),
                ephemeralLanToken = lanToken,
            )
        }

        val ch = params["ch"]
        return when (ch) {
            "folder" -> {
                val hint = sanitizeFolderHint(params["fh"] ?: "Gildstep-Sync")
                ParsedPairingUri(
                    config = PairingConfig.Folder(
                        deviceName = dn.take(32),
                        folderHint = hint,
                    ),
                )
            }

            "webdav" -> {
                val rawOrigin = params["wo"]?.trim()
                val cleanOrigin = sanitizeWebdavOrigin(rawOrigin)
                    ?: throw MobileSyncCodecException(
                        MobileSyncCodecErrorCode.INVALID_PAYLOAD,
                        "WebDAV pairing URI requires a valid wo origin",
                    )
                val basePath = (params["wp"] ?: "/")
                    .substringBefore('?')
                    .substringBefore('#')
                    .trimEnd('/')
                    .ifEmpty { "/" }
                val remoteDir = (params["wd"] ?: "Gildstep-Sync")
                    .replace('\\', '/')
                    .trim('/')
                    .take(64)
                    .ifEmpty { "Gildstep-Sync" }
                if (remoteDir.contains("..")) {
                    throw MobileSyncCodecException(
                        MobileSyncCodecErrorCode.INVALID_PAYLOAD,
                        "WebDAV remote directory must not contain path traversal",
                    )
                }
                val allowLocalHttp = params["lan"] == "1"
                ParsedPairingUri(
                    config = PairingConfig.WebDav(
                        deviceName = dn.take(32),
                        webdavOrigin = cleanOrigin,
                        webdavBasePath = basePath,
                        webdavRemoteDir = remoteDir,
                        allowLocalHttpWebdav = allowLocalHttp,
                    ),
                )
            }

            else -> throw MobileSyncCodecException(
                MobileSyncCodecErrorCode.INVALID_PAYLOAD,
                "Pairing URI channel must be folder, webdav, or lan",
            )
        }
    }

    private fun parseQueryParams(rawQuery: String): Map<String, String> {
        if (rawQuery.isEmpty()) return emptyMap()
        val out = LinkedHashMap<String, String>()
        for (pair in rawQuery.split('&')) {
            if (pair.isEmpty()) continue
            val eqIdx = pair.indexOf('=')
            val rawKey = if (eqIdx >= 0) pair.substring(0, eqIdx) else pair
            val rawVal = if (eqIdx >= 0) pair.substring(eqIdx + 1) else ""
            val key = URLDecoder.decode(rawKey, Charsets.UTF_8.name())
            val value = URLDecoder.decode(rawVal, Charsets.UTF_8.name())
            out[key] = value
        }
        return out
    }

    private fun sanitizeWebdavOrigin(rawUrl: String?): String? {
        if (rawUrl.isNullOrBlank()) return null
        return try {
            val parsed = URI(rawUrl.trim())
            val scheme = parsed.scheme?.lowercase() ?: return null
            if (scheme != "https" && scheme != "http") return null
            if (!parsed.rawUserInfo.isNullOrEmpty()) return null
            val host = parsed.host?.lowercase() ?: return null
            buildString {
                append(scheme)
                append("://")
                append(host)
                if (parsed.port > 0) {
                    append(':')
                    append(parsed.port)
                }
            }
        } catch (_: Exception) {
            null
        }
    }

    private fun sanitizeFolderHint(rawFolderPath: String): String {
        val trimmed = rawFolderPath.trim().trimEnd('/', '\\')
        if (trimmed.isEmpty()) return "Gildstep-Sync"
        val segments = trimmed.split('/', '\\').filter { it.isNotEmpty() }
        val last = segments.lastOrNull() ?: "Gildstep-Sync"
        val safe = FOLDER_HINT_STRIP_RE.replace(last, "").trim().take(48)
        return if (safe.isNotEmpty() && safe != "." && safe != "..") safe else "Gildstep-Sync"
    }

    // -----------------------------------------------------------------------
    // Strict JSON Object Field Helpers
    // -----------------------------------------------------------------------

    private fun JsonObject.requireString(key: String, errorCode: MobileSyncCodecErrorCode): String {
        val prim = this[key] as? JsonPrimitive
        if (prim == null || !prim.isString) {
            throw MobileSyncCodecException(errorCode, "Field \"$key\" must be a JSON string")
        }
        return prim.content
    }

    private fun JsonObject.requireSafeLong(key: String, errorCode: MobileSyncCodecErrorCode): Long {
        val prim = this[key] as? JsonPrimitive
        if (prim == null || prim.isString) {
            throw MobileSyncCodecException(errorCode, "Field \"$key\" must be an exact JSON integer")
        }
        val raw = prim.content
        if (raw.contains('.') || raw.contains('e', ignoreCase = true)) {
            throw MobileSyncCodecException(errorCode, "Field \"$key\" must be an integer without fraction")
        }
        val value = prim.longOrNull
            ?: throw MobileSyncCodecException(errorCode, "Field \"$key\" is not a valid integer")
        if (value < -MobileSyncConstants.MAX_SAFE_JS_INTEGER || value > MobileSyncConstants.MAX_SAFE_JS_INTEGER) {
            throw MobileSyncCodecException(errorCode, "Field \"$key\" out of safe integer range")
        }
        return value
    }

    private val HEX_CHARS = "0123456789abcdef".toCharArray()
}
