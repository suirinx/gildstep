package io.github.suirinx.gildstep.sync.protocol

import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.DataInputStream
import java.io.EOFException
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.OutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.security.MessageDigest
import java.security.SecureRandom
import java.text.Normalizer
import java.time.Instant
import java.util.Base64
import java.util.zip.GZIPInputStream
import java.util.zip.GZIPOutputStream
import javax.crypto.Cipher
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.bouncycastle.crypto.digests.SHA256Digest
import org.bouncycastle.crypto.generators.HKDFBytesGenerator
import org.bouncycastle.crypto.generators.SCrypt
import org.bouncycastle.crypto.params.Ed25519PrivateKeyParameters
import org.bouncycastle.crypto.params.Ed25519PublicKeyParameters
import org.bouncycastle.crypto.params.HKDFParameters
import org.bouncycastle.crypto.params.X25519PrivateKeyParameters
import org.bouncycastle.crypto.params.X25519PublicKeyParameters
import org.bouncycastle.crypto.signers.Ed25519Signer

enum class SyncCryptoErrorCode {
    INVALID_PASSPHRASE,
    INVALID_KEY,
    UNKNOWN_KEY_EPOCH,
    INVALID_MAGIC,
    INVALID_FRAME,
    INVALID_HEADER,
    DECRYPT_FAILED,
    INVALID_ADMIN_SIGNATURE,
    RECIPIENT_NOT_AUTHORIZED,
    FILE_TOO_LARGE,
}

class SyncCryptoException(
    val code: SyncCryptoErrorCode,
    override val message: String,
    cause: Throwable? = null,
) : RuntimeException(message, cause)

data class DerivedVaultSubkeys(
    val opEncKey: ByteArray,
    val checkpointEncKey: ByteArray,
    val backupEncKey: ByteArray,
    val deviceMgmtSubkey: ByteArray,
) {
    fun wipe() {
        opEncKey.fill(0)
        checkpointEncKey.fill(0)
        backupEncKey.fill(0)
        deviceMgmtSubkey.fill(0)
    }
}

@Serializable
data class PassphraseMasterKeyEnvelope(
    val kdf: String = "scrypt",
    val scryptN: Int = 16384,
    val scryptR: Int = 8,
    val scryptP: Int = 1,
    val keyLen: Int = 32,
    val saltBase64: String,
    val ivBase64: String,
    val ciphertextWithTagBase64: String,
)

@Serializable
data class Gsop1Header(
    val magic: String = "GSOP1",
    val version: Int = 1,
    val kind: String, // "op_batch" | "checkpoint" | "head" | "ack"
    val ledgerId: String,
    val keyEpoch: Int,
    val cipher: String = "aes-256-gcm",
    val compression: String = "none", // "none" | "gzip"
    val ivBase64: String,
)

@Serializable
data class GsbackupHeader(
    val magic: String = "GSBACKUP",
    val version: Int = 1,
    val appId: String = "io.github.suirinx.gildstep",
    val schemaVersion: Int = 1,
    val syncProtocolVersion: Int = 1,
    val rulesVersion: Int = 1,
    val kdf: String = "scrypt",
    val scryptN: Int = 16384,
    val scryptR: Int = 8,
    val scryptP: Int = 1,
    val keyLen: Int = 32,
    val cipher: String = "aes-256-gcm",
    val compression: String = "none",
    val saltBase64: String,
    val ivBase64: String,
    val createdAt: String,
)

@Serializable
data class EpochRecipientWrap(
    val deviceId: String,
    val ivBase64: String,
    val wrappedKeyBase64: String,
)

@Serializable
data class EpochRotationBundlePayload(
    val protocolVersion: Int = 1,
    val ledgerId: String,
    val keyEpoch: Int,
    val previousKeyEpoch: Int,
    val revokedDeviceIds: List<String>,
    val ephemeralX25519PublicKeyB64: String,
    val recipients: List<EpochRecipientWrap>,
    val passphraseEnvelope: PassphraseMasterKeyEnvelope,
    val issuedAtUtc: String,
)

@Serializable
data class EpochRotationBundle(
    val payload: EpochRotationBundlePayload,
    val adminSignatureB64: String,
)

data class DeviceIdentityKeys(
    val deviceId: String,
    val ed25519SeedRaw: ByteArray,
    val ed25519PublicKeyRaw: ByteArray,
    val x25519PrivateKeyRaw: ByteArray,
    val x25519PublicKeyRaw: ByteArray,
)

data class PairingSessionCryptoResult(
    val sessionKey: ByteArray,
    val sasCode: String,
    val transcriptHashHex: String,
)

data class EncodedGsopPacket(
    val packet: ByteArray,
    val header: Gsop1Header,
    val headerJson: String,
    val packetSha256: String,
)

data class DecodedGsopPacket(
    val header: Gsop1Header,
    val plaintext: ByteArray,
    val packetSha256: String,
)

data class EncodedGsbackupArchive(
    val frame: ByteArray,
    val header: GsbackupHeader,
    val sha256: String,
)

data class StreamingGsbackupResult(
    val header: GsbackupHeader,
    val sha256: String,
    val byteLength: Long,
)

data class DecodedGsbackupArchive(
    val header: GsbackupHeader,
    val plaintext: ByteArray,
)

data class UnwrappedEpochBundle(
    val keyEpoch: Int,
    val revokedDeviceIds: List<String>,
    val masterKey: ByteArray,
)

interface KeyRingProvider {
    fun getMasterKey(keyEpoch: Int): ByteArray?
}

/**
 * Stateful multi-epoch VaultMasterKey ring retaining historical epochs for log replay.
 */
class VaultKeyManager(val ledgerId: String) : KeyRingProvider {
    private val keysByEpoch = LinkedHashMap<Int, ByteArray>()

    @Volatile
    private var _activeKeyEpoch: Int = 0

    val activeKeyEpoch: Int
        get() = _activeKeyEpoch

    init {
        SyncCrypto.assertHex64(ledgerId, "ledgerId")
    }

    @Synchronized
    fun setMasterKey(keyEpoch: Int, masterKey: ByteArray, makeActive: Boolean = true) {
        if (keyEpoch < 1) throw SyncCryptoException(SyncCryptoErrorCode.INVALID_KEY, "keyEpoch must be >= 1")
        if (masterKey.size != 32) throw SyncCryptoException(SyncCryptoErrorCode.INVALID_KEY, "VaultMasterKey must be 32 bytes")
        keysByEpoch[keyEpoch] = masterKey.copyOf()
        if (makeActive || keyEpoch > _activeKeyEpoch) {
            _activeKeyEpoch = keyEpoch
        }
    }

    @Synchronized
    override fun getMasterKey(keyEpoch: Int): ByteArray? = keysByEpoch[keyEpoch]?.copyOf()

    @Synchronized
    fun hasEpochKey(keyEpoch: Int): Boolean = keysByEpoch.containsKey(keyEpoch)

    @Synchronized
    fun listEpochs(): List<Int> = keysByEpoch.keys.sorted()

    fun encodePacket(
        kind: String,
        plaintext: ByteArray,
        keyEpoch: Int = activeKeyEpoch,
        compression: String = "none",
        ivOverride: ByteArray? = null,
    ): EncodedGsopPacket = SyncCrypto.encodeGsopPacket(
        kind = kind,
        ledgerId = ledgerId,
        keyEpoch = keyEpoch,
        plaintext = plaintext,
        keyRing = this,
        compression = compression,
        ivOverride = ivOverride,
    )

    fun decodePacket(packetBytes: ByteArray): DecodedGsopPacket =
        SyncCrypto.decodeGsopPacket(packetBytes, this)

    @Synchronized
    fun clearSensitiveMemory() {
        for (buf in keysByEpoch.values) buf.fill(0)
        keysByEpoch.clear()
        _activeKeyEpoch = 0
    }

    fun wipeAll() = clearSensitiveMemory()
}

/**
 * Operation Log v1 Cryptographic Core achieving 100% byte-for-byte parity with Desktop
 * `KeyManager.ts` and `docs/sync-crypto-golden-vectors.json` using BouncyCastle 1.79 + JCA AES-GCM.
 */
object SyncCrypto {

    const val SCRYPT_N = 16384
    const val SCRYPT_R = 8
    const val SCRYPT_P = 1
    const val SCRYPT_KEY_LEN = 32
    const val SCRYPT_SALT_BYTES = 16
    const val GCM_IV_BYTES = 12
    const val GCM_TAG_BYTES = 16
    const val SCRYPT_MAX_ESTIMATED_MEM: Long = 32L * 1024L * 1024L

    val GSOP1_MAGIC: ByteArray = "GSOP1".toByteArray(Charsets.US_ASCII)
    val GSBACKUP_MAGIC: ByteArray = "GSBACKUP".toByteArray(Charsets.US_ASCII)
    const val GSOP1_MAX_HEADER_BYTES = 16 * 1024
    const val GSOP1_MAX_PACKET_BYTES = 64 * 1024 * 1024
    const val GSBACKUP_MAX_HEADER_BYTES = 64 * 1024
    const val GSBACKUP_MAX_FILE_BYTES = 256 * 1024 * 1024
    const val GSOP1_MAX_DECOMPRESSED_BYTES = 128 * 1024 * 1024

    // Fixed RFC 8410 ASN.1 DER prefixes for interop reference
    const val ED25519_PKCS8_PREFIX_HEX = "302e020100300506032b657004220420"
    const val ED25519_SPKI_PREFIX_HEX = "302a300506032b6570032100"
    const val X25519_PKCS8_PREFIX_HEX = "302e020100300506032b656e04220420"
    const val X25519_SPKI_PREFIX_HEX = "302a300506032b656e032100"

    private const val HKDF_INFO_OP_ENC = "gildstep-v1-op-enc-key"
    private const val HKDF_INFO_CHECKPOINT_ENC = "gildstep-v1-checkpoint-enc-key"
    private const val HKDF_INFO_BACKUP_ENC = "gildstep-v1-backup-enc-key"
    private const val HKDF_INFO_DEVICE_MGMT = "gildstep-v1-device-mgmt-subkey"
    private const val HKDF_INFO_GSBACKUP_FILE = "gildstep-v1-gsbackup-file-key"
    private const val HKDF_INFO_ADMIN_SEED = "gildstep-v1-admin-revocation-ed25519-seed"
    private const val HKDF_INFO_PAIRING_SESSION = "gildstep-v1-pairing-session-key"
    private const val HKDF_INFO_PAIRING_SAS = "gildstep-v1-pairing-sas-6digit"

    private val HEX_64_RE = Regex("^[a-f0-9]{64}$")
    private val RNG = SecureRandom()
    private val json = Json {
        encodeDefaults = true
        ignoreUnknownKeys = true
    }

    fun randomBytes(length: Int): ByteArray = ByteArray(length).also { RNG.nextBytes(it) }

    fun sha256(bytes: ByteArray): ByteArray = MessageDigest.getInstance("SHA-256").digest(bytes)

    fun sha256Hex(bytes: ByteArray): String = hexEncode(sha256(bytes))

    fun hexEncode(bytes: ByteArray): String {
        val sb = StringBuilder(bytes.size * 2)
        for (b in bytes) {
            sb.append(HEX_CHARS[(b.toInt() ushr 4) and 0x0F])
            sb.append(HEX_CHARS[b.toInt() and 0x0F])
        }
        return sb.toString()
    }

    fun hexDecode(hex: String): ByteArray {
        val clean = hex.trim()
        if (clean.length % 2 != 0) throw SyncCryptoException(SyncCryptoErrorCode.INVALID_KEY, "Odd hex length")
        val out = ByteArray(clean.length / 2)
        for (i in out.indices) {
            val hi = Character.digit(clean[i * 2], 16)
            val lo = Character.digit(clean[i * 2 + 1], 16)
            if (hi < 0 || lo < 0) throw SyncCryptoException(SyncCryptoErrorCode.INVALID_KEY, "Invalid hex character")
            out[i] = ((hi shl 4) or lo).toByte()
        }
        return out
    }

    fun b64Encode(bytes: ByteArray): String = Base64.getEncoder().encodeToString(bytes)

    fun b64UrlEncode(bytes: ByteArray): String = Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)

    fun b64Decode(b64: String): ByteArray = try {
        Base64.getDecoder().decode(b64.trim())
    } catch (e: Exception) {
        throw SyncCryptoException(SyncCryptoErrorCode.INVALID_FRAME, "Malformed Base64 input", e)
    }

    fun assertHex64(hex: String, label: String): ByteArray {
        if (!HEX_64_RE.matches(hex)) {
            throw SyncCryptoException(SyncCryptoErrorCode.INVALID_KEY, "$label must be 64 lowercase hex characters")
        }
        return hexDecode(hex)
    }

    fun hkdfSha256(ikm: ByteArray, salt: ByteArray, infoUtf8: String, length: Int = 32): ByteArray {
        val gen = HKDFBytesGenerator(SHA256Digest())
        gen.init(HKDFParameters(ikm, salt, infoUtf8.toByteArray(Charsets.UTF_8)))
        val out = ByteArray(length)
        gen.generateBytes(out, 0, length)
        return out
    }

    fun deriveScryptKey(
        passphrase: String,
        salt: ByteArray,
        n: Int = SCRYPT_N,
        r: Int = SCRYPT_R,
        p: Int = SCRYPT_P,
        keyLen: Int = SCRYPT_KEY_LEN,
    ): ByteArray {
        if (passphrase.isEmpty()) {
            throw SyncCryptoException(SyncCryptoErrorCode.INVALID_PASSPHRASE, "Passphrase must be non-empty")
        }
        if (salt.size != SCRYPT_SALT_BYTES) {
            throw SyncCryptoException(SyncCryptoErrorCode.INVALID_HEADER, "Salt must be 16 bytes")
        }
        if (n <= 0 || (n and (n - 1)) != 0 || r <= 0 || p <= 0 || keyLen != SCRYPT_KEY_LEN) {
            throw SyncCryptoException(SyncCryptoErrorCode.INVALID_HEADER, "Invalid scrypt KDF parameters")
        }
        val estimatedMem = 128L * n.toLong() * r.toLong() * p.toLong()
        if (estimatedMem > SCRYPT_MAX_ESTIMATED_MEM) {
            throw SyncCryptoException(SyncCryptoErrorCode.INVALID_HEADER, "scrypt memory cost exceeds bounded DoS limit")
        }
        val normalized = Normalizer.normalize(passphrase, Normalizer.Form.NFC).toByteArray(Charsets.UTF_8)
        return try {
            SCrypt.generate(normalized, salt, n, r, p, keyLen)
        } finally {
            normalized.fill(0)
        }
    }

    fun deriveSubkeys(masterKey: ByteArray, ledgerIdHex: String): DerivedVaultSubkeys {
        if (masterKey.size != 32) {
            throw SyncCryptoException(SyncCryptoErrorCode.INVALID_KEY, "VaultMasterKey must be 32 bytes")
        }
        val salt = assertHex64(ledgerIdHex, "ledgerId")
        return DerivedVaultSubkeys(
            opEncKey = hkdfSha256(masterKey, salt, HKDF_INFO_OP_ENC, 32),
            checkpointEncKey = hkdfSha256(masterKey, salt, HKDF_INFO_CHECKPOINT_ENC, 32),
            backupEncKey = hkdfSha256(masterKey, salt, HKDF_INFO_BACKUP_ENC, 32),
            deviceMgmtSubkey = hkdfSha256(masterKey, salt, HKDF_INFO_DEVICE_MGMT, 32),
        )
    }

    fun aesGcmEncryptWithTag(
        key: ByteArray,
        iv: ByteArray,
        aad: ByteArray,
        plaintext: ByteArray,
    ): ByteArray {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, iv))
        cipher.updateAAD(aad)
        return cipher.doFinal(plaintext)
    }

    fun aesGcmDecryptWithTag(
        key: ByteArray,
        iv: ByteArray,
        aad: ByteArray,
        ciphertextWithTag: ByteArray,
    ): ByteArray {
        if (ciphertextWithTag.size < GCM_TAG_BYTES) {
            throw SyncCryptoException(SyncCryptoErrorCode.DECRYPT_FAILED, "Ciphertext shorter than GCM auth tag")
        }
        return try {
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, iv))
            cipher.updateAAD(aad)
            cipher.doFinal(ciphertextWithTag)
        } catch (e: Exception) {
            throw SyncCryptoException(SyncCryptoErrorCode.DECRYPT_FAILED, "AES-256-GCM authentication or decryption failed", e)
        }
    }

    fun wrapMasterKeyWithPassphrase(
        masterKey: ByteArray,
        passphrase: String,
        ledgerIdHex: String,
        keyEpoch: Int,
        saltOverride: ByteArray? = null,
        ivOverride: ByteArray? = null,
    ): PassphraseMasterKeyEnvelope {
        if (masterKey.size != 32) {
            throw SyncCryptoException(SyncCryptoErrorCode.INVALID_KEY, "VaultMasterKey must be 32 bytes")
        }
        if (keyEpoch < 1) {
            throw SyncCryptoException(SyncCryptoErrorCode.INVALID_HEADER, "keyEpoch must be >= 1")
        }
        val ledgerSalt = assertHex64(ledgerIdHex, "ledgerId")
        val salt = saltOverride?.copyOf() ?: randomBytes(SCRYPT_SALT_BYTES)
        val iv = ivOverride?.copyOf() ?: randomBytes(GCM_IV_BYTES)
        val kdfKey = deriveScryptKey(passphrase, salt)
        val wrapKey = hkdfSha256(kdfKey, ledgerSalt, "gildstep-v1-master-key-wrap:$keyEpoch", 32)
        val aad = "gildstep-v1-master-key-envelope:$ledgerIdHex:$keyEpoch".toByteArray(Charsets.UTF_8)
        return try {
            val ctAndTag = aesGcmEncryptWithTag(wrapKey, iv, aad, masterKey)
            PassphraseMasterKeyEnvelope(
                kdf = "scrypt",
                scryptN = SCRYPT_N,
                scryptR = SCRYPT_R,
                scryptP = SCRYPT_P,
                keyLen = SCRYPT_KEY_LEN,
                saltBase64 = b64Encode(salt),
                ivBase64 = b64Encode(iv),
                ciphertextWithTagBase64 = b64Encode(ctAndTag),
            )
        } finally {
            kdfKey.fill(0)
            wrapKey.fill(0)
        }
    }

    fun unwrapMasterKeyWithPassphrase(
        envelope: PassphraseMasterKeyEnvelope,
        passphrase: String,
        ledgerIdHex: String,
        keyEpoch: Int,
    ): ByteArray {
        val ledgerSalt = assertHex64(ledgerIdHex, "ledgerId")
        val salt = b64Decode(envelope.saltBase64)
        val iv = b64Decode(envelope.ivBase64)
        val ctAndTag = b64Decode(envelope.ciphertextWithTagBase64)
        if (iv.size != GCM_IV_BYTES || ctAndTag.size != 32 + GCM_TAG_BYTES) {
            throw SyncCryptoException(SyncCryptoErrorCode.INVALID_FRAME, "Invalid passphrase master-key envelope length")
        }
        val kdfKey = deriveScryptKey(
            passphrase = passphrase,
            salt = salt,
            n = envelope.scryptN,
            r = envelope.scryptR,
            p = envelope.scryptP,
            keyLen = envelope.keyLen,
        )
        val wrapKey = hkdfSha256(kdfKey, ledgerSalt, "gildstep-v1-master-key-wrap:$keyEpoch", 32)
        val aad = "gildstep-v1-master-key-envelope:$ledgerIdHex:$keyEpoch".toByteArray(Charsets.UTF_8)
        return try {
            aesGcmDecryptWithTag(wrapKey, iv, aad, ctAndTag)
        } finally {
            kdfKey.fill(0)
            wrapKey.fill(0)
        }
    }

    // -------------------------------------------------------------------------
    // Ed25519 & X25519 Device Identity & Signatures (BouncyCastle 1.79 raw 32B)
    // -------------------------------------------------------------------------

    fun ed25519PublicFromSeed(seed32: ByteArray): ByteArray {
        if (seed32.size != 32) throw SyncCryptoException(SyncCryptoErrorCode.INVALID_KEY, "Ed25519 seed must be 32 bytes")
        return Ed25519PrivateKeyParameters(seed32, 0).generatePublicKey().encoded
    }

    fun x25519PublicFromPrivate(priv32: ByteArray): ByteArray {
        if (priv32.size != 32) throw SyncCryptoException(SyncCryptoErrorCode.INVALID_KEY, "X25519 private key must be 32 bytes")
        return X25519PrivateKeyParameters(priv32, 0).generatePublicKey().encoded
    }

    fun x25519SharedSecret(priv32: ByteArray, remotePub32: ByteArray): ByteArray {
        if (priv32.size != 32 || remotePub32.size != 32) {
            throw SyncCryptoException(SyncCryptoErrorCode.INVALID_KEY, "X25519 keys must be 32 bytes")
        }
        val priv = X25519PrivateKeyParameters(priv32, 0)
        val pub = X25519PublicKeyParameters(remotePub32, 0)
        val secret = ByteArray(32)
        priv.generateSecret(pub, secret, 0)
        return secret
    }

    fun generateEphemeralX25519(): Pair<ByteArray, ByteArray> {
        val priv = randomBytes(32)
        val pub = x25519PublicFromPrivate(priv)
        return priv to pub
    }

    fun computeActorIdFromEd25519Pub(rawPub32: ByteArray): String {
        if (rawPub32.size != 32) throw SyncCryptoException(SyncCryptoErrorCode.INVALID_KEY, "Ed25519 public key must be 32 bytes")
        return sha256Hex(rawPub32)
    }

    fun deriveDeviceIdentityKeys(
        ed25519SeedRaw: ByteArray,
        x25519PrivRaw: ByteArray,
    ): DeviceIdentityKeys {
        val edPub = ed25519PublicFromSeed(ed25519SeedRaw)
        val xPub = x25519PublicFromPrivate(x25519PrivRaw)
        return DeviceIdentityKeys(
            deviceId = computeActorIdFromEd25519Pub(edPub),
            ed25519SeedRaw = ed25519SeedRaw.copyOf(),
            ed25519PublicKeyRaw = edPub,
            x25519PrivateKeyRaw = x25519PrivRaw.copyOf(),
            x25519PublicKeyRaw = xPub,
        )
    }

    fun generateDeviceIdentityKeys(): DeviceIdentityKeys {
        val edSeed = randomBytes(32)
        val edPub = ed25519PublicFromSeed(edSeed)
        val xPriv = randomBytes(32)
        val xPub = x25519PublicFromPrivate(xPriv)
        return DeviceIdentityKeys(
            deviceId = computeActorIdFromEd25519Pub(edPub),
            ed25519SeedRaw = edSeed,
            ed25519PublicKeyRaw = edPub,
            x25519PrivateKeyRaw = xPriv,
            x25519PublicKeyRaw = xPub,
        )
    }

    fun ed25519SignRaw(message: ByteArray, seed32: ByteArray): ByteArray {
        if (seed32.size != 32) throw SyncCryptoException(SyncCryptoErrorCode.INVALID_KEY, "Ed25519 seed must be 32 bytes")
        val signer = Ed25519Signer()
        signer.init(true, Ed25519PrivateKeyParameters(seed32, 0))
        signer.update(message, 0, message.size)
        return signer.generateSignature()
    }

    fun ed25519VerifyRaw(message: ByteArray, signature64: ByteArray, pub32: ByteArray): Boolean {
        if (pub32.size != 32 || signature64.size != 64) return false
        return try {
            val verifier = Ed25519Signer()
            verifier.init(false, Ed25519PublicKeyParameters(pub32, 0))
            verifier.update(message, 0, message.size)
            verifier.verifySignature(signature64)
        } catch (_: Exception) {
            false
        }
    }

    fun computeOperationHash(operationBodyWithoutHashOrSig: JsonElement): String {
        val canonical = CanonicalJson.stringify(operationBodyWithoutHashOrSig)
        return sha256Hex(canonical.toByteArray(Charsets.UTF_8))
    }

    fun signOperationHash(operationHashHex: String, ed25519Seed32: ByteArray): String {
        val hashBytes = assertHex64(operationHashHex, "operationHash")
        val msg = "gildstep-op-v1:".toByteArray(Charsets.UTF_8) + hashBytes
        return b64Encode(ed25519SignRaw(msg, ed25519Seed32))
    }

    fun verifyOperationSignature(
        operationHashHex: String,
        signatureB64: String,
        ed25519PublicKeyRaw: ByteArray,
    ): Boolean {
        if (!HEX_64_RE.matches(operationHashHex) || ed25519PublicKeyRaw.size != 32) return false
        val sig = runCatching { b64Decode(signatureB64) }.getOrNull() ?: return false
        val msg = "gildstep-op-v1:".toByteArray(Charsets.UTF_8) + hexDecode(operationHashHex)
        return ed25519VerifyRaw(msg, sig, ed25519PublicKeyRaw)
    }

    // -------------------------------------------------------------------------
    // GSOP1 Binary Packet Codec (Full Header AAD + keyEpoch)
    // -------------------------------------------------------------------------

    fun encodeGsopPacket(
        kind: String,
        ledgerId: String,
        keyEpoch: Int,
        plaintext: ByteArray,
        keyRing: KeyRingProvider,
        compression: String = "none",
        ivOverride: ByteArray? = null,
    ): EncodedGsopPacket {
        assertHex64(ledgerId, "ledgerId")
        val masterKey = keyRing.getMasterKey(keyEpoch)
            ?: throw SyncCryptoException(SyncCryptoErrorCode.UNKNOWN_KEY_EPOCH, "Missing master key for keyEpoch $keyEpoch")
        val iv = ivOverride?.copyOf() ?: randomBytes(GCM_IV_BYTES)
        if (iv.size != GCM_IV_BYTES) {
            throw SyncCryptoException(SyncCryptoErrorCode.INVALID_HEADER, "GSOP1 IV must be 12 bytes")
        }
        val header = Gsop1Header(
            magic = "GSOP1",
            version = 1,
            kind = kind,
            ledgerId = ledgerId,
            keyEpoch = keyEpoch,
            cipher = "aes-256-gcm",
            compression = compression,
            ivBase64 = b64Encode(iv),
        )
        val headerObj = buildJsonObject {
            put("cipher", JsonPrimitive(header.cipher))
            put("compression", JsonPrimitive(header.compression))
            put("ivBase64", JsonPrimitive(header.ivBase64))
            put("keyEpoch", JsonPrimitive(header.keyEpoch))
            put("kind", JsonPrimitive(header.kind))
            put("ledgerId", JsonPrimitive(header.ledgerId))
            put("magic", JsonPrimitive(header.magic))
            put("version", JsonPrimitive(header.version))
        }
        val headerJson = CanonicalJson.stringify(headerObj)
        val headerBytes = headerJson.toByteArray(Charsets.UTF_8)
        if (headerBytes.size > GSOP1_MAX_HEADER_BYTES) {
            throw SyncCryptoException(SyncCryptoErrorCode.INVALID_HEADER, "GSOP1 header exceeds max size")
        }
        val aad = concat(GSOP1_MAGIC, uint32BE(headerBytes.size), headerBytes)
        val bodyPlain = if (compression == "gzip") gzipCompress(plaintext) else plaintext
        val subkeys = deriveSubkeys(masterKey, ledgerId)
        val encKey = if (kind == "checkpoint") subkeys.checkpointEncKey else subkeys.opEncKey
        return try {
            val ctWithTag = aesGcmEncryptWithTag(encKey, iv, aad, bodyPlain)
            val packet = concat(aad, ctWithTag)
            if (packet.size > GSOP1_MAX_PACKET_BYTES) {
                throw SyncCryptoException(SyncCryptoErrorCode.FILE_TOO_LARGE, "GSOP1 packet exceeds 64 MiB limit")
            }
            EncodedGsopPacket(
                packet = packet,
                header = header,
                headerJson = headerJson,
                packetSha256 = sha256Hex(packet),
            )
        } finally {
            masterKey.fill(0)
            subkeys.wipe()
        }
    }

    fun decodeGsopPacket(
        packetBytes: ByteArray,
        keyRing: KeyRingProvider,
    ): DecodedGsopPacket {
        if (packetBytes.size < GSOP1_MAGIC.size + 4 + 2 + GCM_TAG_BYTES) {
            throw SyncCryptoException(SyncCryptoErrorCode.INVALID_FRAME, "GSOP1 frame truncated")
        }
        if (packetBytes.size > GSOP1_MAX_PACKET_BYTES) {
            throw SyncCryptoException(SyncCryptoErrorCode.FILE_TOO_LARGE, "GSOP1 frame exceeds 64 MiB limit")
        }
        if (!packetBytes.copyOfRange(0, GSOP1_MAGIC.size).contentEquals(GSOP1_MAGIC)) {
            throw SyncCryptoException(SyncCryptoErrorCode.INVALID_MAGIC, "Invalid GSOP1 magic prefix")
        }
        val headerLen = readUint32BE(packetBytes, GSOP1_MAGIC.size)
        val headerStart = GSOP1_MAGIC.size + 4
        val ctOffset = headerStart + headerLen
        if (headerLen <= 0 || headerLen > GSOP1_MAX_HEADER_BYTES || ctOffset + GCM_TAG_BYTES >= packetBytes.size) {
            throw SyncCryptoException(SyncCryptoErrorCode.INVALID_FRAME, "Invalid GSOP1 header length")
        }
        val headerStr = String(packetBytes, headerStart, headerLen, Charsets.UTF_8)
        val obj = try {
            json.parseToJsonElement(headerStr).jsonObject
        } catch (e: Exception) {
            throw SyncCryptoException(SyncCryptoErrorCode.INVALID_HEADER, "Malformed GSOP1 header JSON", e)
        }
        val magic = obj["magic"]?.jsonPrimitive?.content
        val version = obj["version"]?.jsonPrimitive?.intOrNull
        val cipher = obj["cipher"]?.jsonPrimitive?.content
        val kind = obj["kind"]?.jsonPrimitive?.content
        val compression = obj["compression"]?.jsonPrimitive?.content
        val ledgerId = obj["ledgerId"]?.jsonPrimitive?.content
        val keyEpoch = obj["keyEpoch"]?.jsonPrimitive?.intOrNull
        val ivBase64 = obj["ivBase64"]?.jsonPrimitive?.content

        if (magic != "GSOP1" ||
            version != 1 ||
            cipher != "aes-256-gcm" ||
            kind !in setOf("op_batch", "checkpoint", "head", "ack") ||
            compression !in setOf("none", "gzip") ||
            ledgerId == null || !HEX_64_RE.matches(ledgerId) ||
            keyEpoch == null || keyEpoch < 1 ||
            ivBase64 == null
        ) {
            throw SyncCryptoException(SyncCryptoErrorCode.INVALID_HEADER, "GSOP1 header failed strict validation")
        }

        val iv = b64Decode(ivBase64)
        if (iv.size != GCM_IV_BYTES) {
            throw SyncCryptoException(SyncCryptoErrorCode.INVALID_HEADER, "Invalid GSOP1 IV length")
        }
        val masterKey = keyRing.getMasterKey(keyEpoch)
            ?: throw SyncCryptoException(SyncCryptoErrorCode.UNKNOWN_KEY_EPOCH, "Missing master key for keyEpoch $keyEpoch")

        val aad = packetBytes.copyOfRange(0, ctOffset)
        val ctWithTag = packetBytes.copyOfRange(ctOffset, packetBytes.size)
        val subkeys = deriveSubkeys(masterKey, ledgerId)
        val decKey = if (kind == "checkpoint") subkeys.checkpointEncKey else subkeys.opEncKey
        return try {
            val rawPlain = aesGcmDecryptWithTag(decKey, iv, aad, ctWithTag)
            val plaintext = if (compression == "gzip") {
                gzipDecompressBounded(rawPlain, GSOP1_MAX_DECOMPRESSED_BYTES)
            } else {
                rawPlain
            }
            DecodedGsopPacket(
                header = Gsop1Header(
                    magic = magic,
                    version = version,
                    kind = kind!!,
                    ledgerId = ledgerId,
                    keyEpoch = keyEpoch,
                    cipher = cipher,
                    compression = compression!!,
                    ivBase64 = ivBase64,
                ),
                plaintext = plaintext,
                packetSha256 = sha256Hex(packetBytes),
            )
        } finally {
            masterKey.fill(0)
            subkeys.wipe()
        }
    }

    // -------------------------------------------------------------------------
    // GSBACKUP Portable Passphrase-Encrypted Archive Codec
    // -------------------------------------------------------------------------

    private fun buildGsbackupHeaderAndAad(
        salt: ByteArray,
        iv: ByteArray,
        compression: String,
        createdAt: String,
    ): Pair<GsbackupHeader, ByteArray> {
        if (compression !in setOf("none", "gzip")) {
            throw SyncCryptoException(SyncCryptoErrorCode.INVALID_HEADER, "Unsupported GSBACKUP compression: $compression")
        }
        val header = GsbackupHeader(
            magic = "GSBACKUP",
            version = 1,
            appId = "io.github.suirinx.gildstep",
            schemaVersion = 1,
            syncProtocolVersion = 1,
            rulesVersion = 1,
            kdf = "scrypt",
            scryptN = SCRYPT_N,
            scryptR = SCRYPT_R,
            scryptP = SCRYPT_P,
            keyLen = SCRYPT_KEY_LEN,
            cipher = "aes-256-gcm",
            compression = compression,
            saltBase64 = b64Encode(salt),
            ivBase64 = b64Encode(iv),
            createdAt = createdAt,
        )
        val headerObj = buildJsonObject {
            put("appId", JsonPrimitive(header.appId))
            put("cipher", JsonPrimitive(header.cipher))
            put("compression", JsonPrimitive(header.compression))
            put("createdAt", JsonPrimitive(header.createdAt))
            put("ivBase64", JsonPrimitive(header.ivBase64))
            put("kdf", JsonPrimitive(header.kdf))
            put("keyLen", JsonPrimitive(header.keyLen))
            put("magic", JsonPrimitive(header.magic))
            put("rulesVersion", JsonPrimitive(header.rulesVersion))
            put("saltBase64", JsonPrimitive(header.saltBase64))
            put("schemaVersion", JsonPrimitive(header.schemaVersion))
            put("scryptN", JsonPrimitive(header.scryptN))
            put("scryptP", JsonPrimitive(header.scryptP))
            put("scryptR", JsonPrimitive(header.scryptR))
            put("syncProtocolVersion", JsonPrimitive(header.syncProtocolVersion))
            put("version", JsonPrimitive(header.version))
        }
        val headerBytes = CanonicalJson.stringify(headerObj).toByteArray(Charsets.UTF_8)
        if (headerBytes.size > GSBACKUP_MAX_HEADER_BYTES) {
            throw SyncCryptoException(SyncCryptoErrorCode.INVALID_HEADER, "GSBACKUP header exceeds max size")
        }
        val aad = concat(GSBACKUP_MAGIC, uint32BE(headerBytes.size), headerBytes)
        return header to aad
    }

    private fun parseAndValidateGsbackupHeader(headerStr: String): Triple<GsbackupHeader, ByteArray, ByteArray> {
        val header = try {
            json.decodeFromString(GsbackupHeader.serializer(), headerStr)
        } catch (e: Exception) {
            throw SyncCryptoException(SyncCryptoErrorCode.INVALID_HEADER, "Malformed GSBACKUP header JSON", e)
        }
        if (header.magic != "GSBACKUP" || header.version != 1 || header.appId != "io.github.suirinx.gildstep" ||
            header.kdf != "scrypt" || header.cipher != "aes-256-gcm" ||
            header.compression !in setOf("none", "gzip")
        ) {
            throw SyncCryptoException(SyncCryptoErrorCode.INVALID_HEADER, "GSBACKUP header failed strict validation")
        }
        val salt = b64Decode(header.saltBase64)
        val iv = b64Decode(header.ivBase64)
        if (salt.size != SCRYPT_SALT_BYTES || iv.size != GCM_IV_BYTES) {
            throw SyncCryptoException(SyncCryptoErrorCode.INVALID_HEADER, "Invalid GSBACKUP salt or IV length")
        }
        return Triple(header, salt, iv)
    }

    /**
     * Streams [sourceFile] directly into an encrypted `.gsbackup` [destFile] using 64 KiB chunks,
     * optional streaming `GZIPOutputStream`, streaming `AES-256-GCM`, and on-the-fly `SHA-256`
     * without holding uncompressed + compressed + encrypted copies in heap simultaneously (P2-7).
     * Produces a 100% bit-for-bit identical binary format to [encodeGsbackupArchive] & Desktop `.gsbackup`.
     */
    fun encodeGsbackupFile(
        sourceFile: File,
        destFile: File,
        passphrase: String,
        saltOverride: ByteArray? = null,
        ivOverride: ByteArray? = null,
        compression: String = "gzip",
        createdAt: String = Instant.now().toString(),
    ): StreamingGsbackupResult {
        val salt = saltOverride?.copyOf() ?: randomBytes(SCRYPT_SALT_BYTES)
        val iv = ivOverride?.copyOf() ?: randomBytes(GCM_IV_BYTES)
        val (header, aad) = buildGsbackupHeaderAndAad(salt, iv, compression, createdAt)
        val kdfKey = deriveScryptKey(passphrase, salt)
        val fileKey = try {
            hkdfSha256(kdfKey, salt, HKDF_INFO_GSBACKUP_FILE, 32)
        } finally {
            kdfKey.fill(0)
        }
        val readBuf = ByteArray(64 * 1024)
        var succeeded = false
        return try {
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(fileKey, "AES"), GCMParameterSpec(128, iv))
            cipher.updateAAD(aad)
            val digest = MessageDigest.getInstance("SHA-256")
            var totalWritten = 0L

            destFile.parentFile?.let { if (!it.exists()) it.mkdirs() }
            FileOutputStream(destFile).use { fos ->
                val bufferedOut = BufferedOutputStream(fos, 64 * 1024)

                fun writeTracked(data: ByteArray, offset: Int, len: Int) {
                    if (len <= 0) return
                    totalWritten += len.toLong()
                    if (totalWritten > GSBACKUP_MAX_FILE_BYTES) {
                        throw SyncCryptoException(SyncCryptoErrorCode.FILE_TOO_LARGE, "GSBACKUP archive exceeds 256 MiB limit")
                    }
                    bufferedOut.write(data, offset, len)
                    digest.update(data, offset, len)
                }

                writeTracked(aad, 0, aad.size)

                val gcmSink = object : OutputStream() {
                    private val single = ByteArray(1)
                    override fun write(b: Int) {
                        single[0] = b.toByte()
                        write(single, 0, 1)
                    }

                    override fun write(b: ByteArray, off: Int, len: Int) {
                        if (len <= 0) return
                        val chunk = cipher.update(b, off, len)
                        if (chunk != null && chunk.isNotEmpty()) {
                            writeTracked(chunk, 0, chunk.size)
                        }
                    }
                }

                FileInputStream(sourceFile).use { fis ->
                    if (compression == "gzip") {
                        val gzipOut = GZIPOutputStream(gcmSink, 16 * 1024)
                        while (true) {
                            val n = fis.read(readBuf)
                            if (n <= 0) break
                            gzipOut.write(readBuf, 0, n)
                        }
                        gzipOut.finish()
                        gzipOut.flush()
                    } else {
                        while (true) {
                            val n = fis.read(readBuf)
                            if (n <= 0) break
                            gcmSink.write(readBuf, 0, n)
                        }
                    }
                }

                val finalBlock = cipher.doFinal()
                if (finalBlock != null && finalBlock.isNotEmpty()) {
                    writeTracked(finalBlock, 0, finalBlock.size)
                }
                bufferedOut.flush()
                fos.fd.sync()
            }
            succeeded = true
            StreamingGsbackupResult(
                header = header,
                sha256 = hexEncode(digest.digest()),
                byteLength = totalWritten,
            )
        } finally {
            fileKey.fill(0)
            readBuf.fill(0)
            if (!succeeded) {
                destFile.delete()
            }
        }
    }

    /**
     * Authenticates, decrypts, and streams a `.gsbackup` byte array directly into [destFile]
     * without copying ciphertext slices or holding the full decompressed SQLite image in RAM (P2-7).
     */
    fun decodeGsbackupToFile(
        frameBytes: ByteArray,
        destFile: File,
        passphrase: String,
    ): GsbackupHeader {
        if (frameBytes.size < GSBACKUP_MAGIC.size + 4 + 2 + GCM_TAG_BYTES) {
            throw SyncCryptoException(SyncCryptoErrorCode.INVALID_FRAME, "GSBACKUP archive truncated")
        }
        if (frameBytes.size > GSBACKUP_MAX_FILE_BYTES) {
            throw SyncCryptoException(SyncCryptoErrorCode.FILE_TOO_LARGE, "GSBACKUP archive exceeds 256 MiB limit")
        }
        for (i in GSBACKUP_MAGIC.indices) {
            if (frameBytes[i] != GSBACKUP_MAGIC[i]) {
                throw SyncCryptoException(SyncCryptoErrorCode.INVALID_MAGIC, "Invalid GSBACKUP magic prefix")
            }
        }
        val headerLen = readUint32BE(frameBytes, GSBACKUP_MAGIC.size)
        val headerStart = GSBACKUP_MAGIC.size + 4
        val ctOffset = headerStart + headerLen
        if (headerLen <= 0 || headerLen > GSBACKUP_MAX_HEADER_BYTES || ctOffset + GCM_TAG_BYTES >= frameBytes.size) {
            throw SyncCryptoException(SyncCryptoErrorCode.INVALID_FRAME, "Invalid GSBACKUP header length")
        }
        val headerStr = String(frameBytes, headerStart, headerLen, Charsets.UTF_8)
        val (header, salt, iv) = parseAndValidateGsbackupHeader(headerStr)
        val kdfKey = deriveScryptKey(
            passphrase = passphrase,
            salt = salt,
            n = header.scryptN,
            r = header.scryptR,
            p = header.scryptP,
            keyLen = header.keyLen,
        )
        val fileKey = try {
            hkdfSha256(kdfKey, salt, HKDF_INFO_GSBACKUP_FILE, 32)
        } finally {
            kdfKey.fill(0)
        }
        val rawPlain = try {
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(fileKey, "AES"), GCMParameterSpec(128, iv))
            cipher.updateAAD(frameBytes, 0, ctOffset)
            cipher.doFinal(frameBytes, ctOffset, frameBytes.size - ctOffset)
        } catch (e: SyncCryptoException) {
            throw e
        } catch (e: Exception) {
            throw SyncCryptoException(SyncCryptoErrorCode.DECRYPT_FAILED, "AES-256-GCM authentication or decryption failed", e)
        } finally {
            fileKey.fill(0)
        }
        try {
            writeDecodedPayloadToFile(rawPlain, header.compression, destFile)
            return header
        } finally {
            rawPlain.fill(0)
        }
    }

    /**
     * Streams a `.gsbackup` file from disk directly through AES-256-GCM authentication and
     * bounded streaming gzip decompression into [destFile] (P2-7).
     */
    fun decodeGsbackupFileToFile(
        archiveFile: File,
        destFile: File,
        passphrase: String,
    ): GsbackupHeader {
        if (!archiveFile.isFile) {
            throw SyncCryptoException(SyncCryptoErrorCode.INVALID_FRAME, "GSBACKUP archive file not found")
        }
        val fileLen = archiveFile.length()
        if (fileLen < GSBACKUP_MAGIC.size + 4 + 2 + GCM_TAG_BYTES) {
            throw SyncCryptoException(SyncCryptoErrorCode.INVALID_FRAME, "GSBACKUP archive truncated")
        }
        if (fileLen > GSBACKUP_MAX_FILE_BYTES) {
            throw SyncCryptoException(SyncCryptoErrorCode.FILE_TOO_LARGE, "GSBACKUP archive exceeds 256 MiB limit")
        }
        val readBuf = ByteArray(64 * 1024)
        var rawPlain: ByteArray? = null
        try {
            DataInputStream(BufferedInputStream(FileInputStream(archiveFile), 64 * 1024)).use { dis ->
                val magic = ByteArray(GSBACKUP_MAGIC.size)
                try {
                    dis.readFully(magic)
                } catch (e: EOFException) {
                    throw SyncCryptoException(SyncCryptoErrorCode.INVALID_FRAME, "GSBACKUP archive truncated", e)
                }
                if (!magic.contentEquals(GSBACKUP_MAGIC)) {
                    throw SyncCryptoException(SyncCryptoErrorCode.INVALID_MAGIC, "Invalid GSBACKUP magic prefix")
                }
                val lenBytes = ByteArray(4)
                dis.readFully(lenBytes)
                val headerLen = readUint32BE(lenBytes, 0)
                val ctOffset = GSBACKUP_MAGIC.size + 4 + headerLen
                if (headerLen <= 0 || headerLen > GSBACKUP_MAX_HEADER_BYTES || ctOffset.toLong() + GCM_TAG_BYTES >= fileLen) {
                    throw SyncCryptoException(SyncCryptoErrorCode.INVALID_FRAME, "Invalid GSBACKUP header length")
                }
                val headerBytes = ByteArray(headerLen)
                dis.readFully(headerBytes)
                val (header, salt, iv) = parseAndValidateGsbackupHeader(String(headerBytes, Charsets.UTF_8))
                val kdfKey = deriveScryptKey(
                    passphrase = passphrase,
                    salt = salt,
                    n = header.scryptN,
                    r = header.scryptR,
                    p = header.scryptP,
                    keyLen = header.keyLen,
                )
                val fileKey = try {
                    hkdfSha256(kdfKey, salt, HKDF_INFO_GSBACKUP_FILE, 32)
                } finally {
                    kdfKey.fill(0)
                }
                rawPlain = try {
                    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
                    cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(fileKey, "AES"), GCMParameterSpec(128, iv))
                    cipher.updateAAD(magic)
                    cipher.updateAAD(lenBytes)
                    cipher.updateAAD(headerBytes)
                    val preFinalOut = ByteArrayOutputStream()
                    while (true) {
                        val n = dis.read(readBuf)
                        if (n <= 0) break
                        val chunk = cipher.update(readBuf, 0, n)
                        if (chunk != null && chunk.isNotEmpty()) {
                            preFinalOut.write(chunk)
                        }
                    }
                    val tail = cipher.doFinal()
                    if (preFinalOut.size() == 0) {
                        tail
                    } else {
                        preFinalOut.write(tail)
                        preFinalOut.toByteArray()
                    }
                } catch (e: SyncCryptoException) {
                    throw e
                } catch (e: Exception) {
                    throw SyncCryptoException(SyncCryptoErrorCode.DECRYPT_FAILED, "AES-256-GCM authentication or decryption failed", e)
                } finally {
                    fileKey.fill(0)
                }
                writeDecodedPayloadToFile(rawPlain!!, header.compression, destFile)
                return header
            }
        } finally {
            readBuf.fill(0)
            rawPlain?.fill(0)
        }
    }

    private fun writeDecodedPayloadToFile(
        rawPlain: ByteArray,
        compression: String,
        destFile: File,
    ) {
        destFile.parentFile?.let { if (!it.exists()) it.mkdirs() }
        val buf = ByteArray(64 * 1024)
        var succeeded = false
        try {
            FileOutputStream(destFile).use { fos ->
                if (compression == "gzip") {
                    GZIPInputStream(ByteArrayInputStream(rawPlain), 16 * 1024).use { gis ->
                        var total = 0L
                        while (true) {
                            val n = gis.read(buf)
                            if (n <= 0) break
                            total += n.toLong()
                            if (total > GSBACKUP_MAX_FILE_BYTES) {
                                throw SyncCryptoException(SyncCryptoErrorCode.FILE_TOO_LARGE, "Decompressed payload exceeds safety cap")
                            }
                            fos.write(buf, 0, n)
                        }
                    }
                } else {
                    if (rawPlain.size > GSBACKUP_MAX_FILE_BYTES) {
                        throw SyncCryptoException(SyncCryptoErrorCode.FILE_TOO_LARGE, "GSBACKUP archive exceeds 256 MiB limit")
                    }
                    fos.write(rawPlain)
                }
                fos.flush()
                fos.fd.sync()
            }
            succeeded = true
        } finally {
            buf.fill(0)
            if (!succeeded) {
                destFile.delete()
            }
        }
    }

    fun encodeGsbackupArchive(
        plaintextBytes: ByteArray,
        passphrase: String,
        saltOverride: ByteArray? = null,
        ivOverride: ByteArray? = null,
        compression: String = "none",
        createdAt: String = Instant.now().toString(),
    ): EncodedGsbackupArchive {
        val salt = saltOverride?.copyOf() ?: randomBytes(SCRYPT_SALT_BYTES)
        val iv = ivOverride?.copyOf() ?: randomBytes(GCM_IV_BYTES)
        val (header, aad) = buildGsbackupHeaderAndAad(salt, iv, compression, createdAt)
        val kdfKey = deriveScryptKey(passphrase, salt)
        val fileKey = try {
            hkdfSha256(kdfKey, salt, HKDF_INFO_GSBACKUP_FILE, 32)
        } finally {
            kdfKey.fill(0)
        }
        val compressedBuf = if (compression == "gzip") gzipCompress(plaintextBytes) else null
        return try {
            val bodyPlain = compressedBuf ?: plaintextBytes
            val ctWithTag = aesGcmEncryptWithTag(fileKey, iv, aad, bodyPlain)
            compressedBuf?.fill(0)
            val frame = concat(aad, ctWithTag)
            ctWithTag.fill(0)
            if (frame.size > GSBACKUP_MAX_FILE_BYTES) {
                throw SyncCryptoException(SyncCryptoErrorCode.FILE_TOO_LARGE, "GSBACKUP archive exceeds 256 MiB limit")
            }
            EncodedGsbackupArchive(frame = frame, header = header, sha256 = sha256Hex(frame))
        } finally {
            fileKey.fill(0)
            compressedBuf?.fill(0)
        }
    }

    fun decodeGsbackupArchive(
        frameBytes: ByteArray,
        passphrase: String,
    ): DecodedGsbackupArchive {
        if (frameBytes.size < GSBACKUP_MAGIC.size + 4 + 2 + GCM_TAG_BYTES) {
            throw SyncCryptoException(SyncCryptoErrorCode.INVALID_FRAME, "GSBACKUP archive truncated")
        }
        if (frameBytes.size > GSBACKUP_MAX_FILE_BYTES) {
            throw SyncCryptoException(SyncCryptoErrorCode.FILE_TOO_LARGE, "GSBACKUP archive exceeds 256 MiB limit")
        }
        for (i in GSBACKUP_MAGIC.indices) {
            if (frameBytes[i] != GSBACKUP_MAGIC[i]) {
                throw SyncCryptoException(SyncCryptoErrorCode.INVALID_MAGIC, "Invalid GSBACKUP magic prefix")
            }
        }
        val headerLen = readUint32BE(frameBytes, GSBACKUP_MAGIC.size)
        val headerStart = GSBACKUP_MAGIC.size + 4
        val ctOffset = headerStart + headerLen
        if (headerLen <= 0 || headerLen > GSBACKUP_MAX_HEADER_BYTES || ctOffset + GCM_TAG_BYTES >= frameBytes.size) {
            throw SyncCryptoException(SyncCryptoErrorCode.INVALID_FRAME, "Invalid GSBACKUP header length")
        }
        val headerStr = String(frameBytes, headerStart, headerLen, Charsets.UTF_8)
        val (header, salt, iv) = parseAndValidateGsbackupHeader(headerStr)
        val kdfKey = deriveScryptKey(
            passphrase = passphrase,
            salt = salt,
            n = header.scryptN,
            r = header.scryptR,
            p = header.scryptP,
            keyLen = header.keyLen,
        )
        val fileKey = try {
            hkdfSha256(kdfKey, salt, HKDF_INFO_GSBACKUP_FILE, 32)
        } finally {
            kdfKey.fill(0)
        }
        val rawPlain = try {
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(fileKey, "AES"), GCMParameterSpec(128, iv))
            cipher.updateAAD(frameBytes, 0, ctOffset)
            cipher.doFinal(frameBytes, ctOffset, frameBytes.size - ctOffset)
        } catch (e: SyncCryptoException) {
            throw e
        } catch (e: Exception) {
            throw SyncCryptoException(SyncCryptoErrorCode.DECRYPT_FAILED, "AES-256-GCM authentication or decryption failed", e)
        } finally {
            fileKey.fill(0)
        }
        return if (header.compression == "gzip") {
            try {
                DecodedGsbackupArchive(
                    header = header,
                    plaintext = gzipDecompressBounded(rawPlain, GSBACKUP_MAX_FILE_BYTES),
                )
            } finally {
                rawPlain.fill(0)
            }
        } else {
            DecodedGsbackupArchive(header = header, plaintext = rawPlain)
        }
    }

    // -------------------------------------------------------------------------
    // Passphrase-Derived AdminRevocationKey & X25519 Key-Epoch Rotation
    // -------------------------------------------------------------------------

    fun deriveAdminRevocationKeyPair(
        passphrase: String,
        adminSalt: ByteArray,
        ledgerIdHex: String,
    ): Pair<ByteArray, ByteArray> {
        val ledgerSalt = assertHex64(ledgerIdHex, "ledgerId")
        val kdfKey = deriveScryptKey(passphrase, adminSalt)
        return try {
            val seed = hkdfSha256(kdfKey, ledgerSalt, HKDF_INFO_ADMIN_SEED, 32)
            val pub = ed25519PublicFromSeed(seed)
            seed to pub
        } finally {
            kdfKey.fill(0)
        }
    }

    fun canonicalizeEpochBundlePayload(payload: EpochRotationBundlePayload): String {
        val obj = buildJsonObject {
            put("ephemeralX25519PublicKeyB64", JsonPrimitive(payload.ephemeralX25519PublicKeyB64))
            put("issuedAtUtc", JsonPrimitive(payload.issuedAtUtc))
            put("keyEpoch", JsonPrimitive(payload.keyEpoch))
            put("ledgerId", JsonPrimitive(payload.ledgerId))
            put(
                "passphraseEnvelope",
                buildJsonObject {
                    put("ciphertextWithTagBase64", JsonPrimitive(payload.passphraseEnvelope.ciphertextWithTagBase64))
                    put("ivBase64", JsonPrimitive(payload.passphraseEnvelope.ivBase64))
                    put("kdf", JsonPrimitive(payload.passphraseEnvelope.kdf))
                    put("keyLen", JsonPrimitive(payload.passphraseEnvelope.keyLen))
                    put("saltBase64", JsonPrimitive(payload.passphraseEnvelope.saltBase64))
                    put("scryptN", JsonPrimitive(payload.passphraseEnvelope.scryptN))
                    put("scryptP", JsonPrimitive(payload.passphraseEnvelope.scryptP))
                    put("scryptR", JsonPrimitive(payload.passphraseEnvelope.scryptR))
                },
            )
            put("previousKeyEpoch", JsonPrimitive(payload.previousKeyEpoch))
            put("protocolVersion", JsonPrimitive(payload.protocolVersion))
            put(
                "recipients",
                buildJsonArray {
                    for (r in payload.recipients) {
                        add(
                            buildJsonObject {
                                put("deviceId", JsonPrimitive(r.deviceId))
                                put("ivBase64", JsonPrimitive(r.ivBase64))
                                put("wrappedKeyBase64", JsonPrimitive(r.wrappedKeyBase64))
                            },
                        )
                    }
                },
            )
            put(
                "revokedDeviceIds",
                buildJsonArray {
                    for (id in payload.revokedDeviceIds) {
                        add(JsonPrimitive(id))
                    }
                },
            )
        }
        return CanonicalJson.stringify(obj)
    }

    fun verifyEpochBundleAdminSignature(
        payload: EpochRotationBundlePayload,
        adminSignatureB64: String,
        pinnedAdminPublicKeyRaw: ByteArray,
    ): Boolean {
        if (pinnedAdminPublicKeyRaw.size != 32) return false
        val sig = runCatching { b64Decode(adminSignatureB64) }.getOrNull() ?: return false
        val canonical = canonicalizeEpochBundlePayload(payload)
        val bundleHash = sha256(canonical.toByteArray(Charsets.UTF_8))
        val sigInput = "gildstep-epoch-v1:".toByteArray(Charsets.UTF_8) + bundleHash
        return ed25519VerifyRaw(sigInput, sig, pinnedAdminPublicKeyRaw)
    }

    fun issueDeviceRevocation(
        passphrase: String,
        adminSalt: ByteArray,
        pinnedAdminPublicKeyRaw: ByteArray,
        ledgerIdHex: String,
        currentKeyEpoch: Int,
        revokedDeviceIds: Collection<String>,
        survivingDevices: List<Pair<String, ByteArray>>, // (deviceId, x25519PublicKeyRaw)
        issuedAtUtc: String = Instant.now().toString(),
    ): Pair<ByteArray, EpochRotationBundle> {
        val (adminSeed, adminPub) = deriveAdminRevocationKeyPair(passphrase, adminSalt, ledgerIdHex)
        try {
            if (!adminPub.contentEquals(pinnedAdminPublicKeyRaw)) {
                throw SyncCryptoException(
                    SyncCryptoErrorCode.INVALID_ADMIN_SIGNATURE,
                    "Recovery passphrase does not match vault AdminRevocationKey",
                )
            }
            val newKeyEpoch = currentKeyEpoch + 1
            val newMasterKey = randomBytes(32)
            val (ephPriv, ephPub) = generateEphemeralX25519()
            val revokedSet = revokedDeviceIds.toSet()

            val recipients = mutableListOf<EpochRecipientWrap>()
            for ((devId, devXPub) in survivingDevices) {
                if (devId in revokedSet) continue
                val shared = x25519SharedSecret(ephPriv, devXPub)
                val wrapSalt = concat(ephPub, devXPub)
                val wrapKey = hkdfSha256(shared, wrapSalt, "gildstep-v1-epoch-wrap:$ledgerIdHex:$newKeyEpoch", 32)
                val iv = randomBytes(GCM_IV_BYTES)
                val aad = "gildstep-v1-epoch-recipient:$ledgerIdHex:$newKeyEpoch:$devId".toByteArray(Charsets.UTF_8)
                try {
                    val ctWithTag = aesGcmEncryptWithTag(wrapKey, iv, aad, newMasterKey)
                    recipients += EpochRecipientWrap(
                        deviceId = devId,
                        ivBase64 = b64Encode(iv),
                        wrappedKeyBase64 = b64Encode(ctWithTag),
                    )
                } finally {
                    shared.fill(0)
                    wrapKey.fill(0)
                }
            }
            ephPriv.fill(0)

            val passphraseEnvelope = wrapMasterKeyWithPassphrase(newMasterKey, passphrase, ledgerIdHex, newKeyEpoch)
            val payload = EpochRotationBundlePayload(
                protocolVersion = 1,
                ledgerId = ledgerIdHex,
                keyEpoch = newKeyEpoch,
                previousKeyEpoch = currentKeyEpoch,
                revokedDeviceIds = revokedSet.sorted(),
                ephemeralX25519PublicKeyB64 = b64Encode(ephPub),
                recipients = recipients,
                passphraseEnvelope = passphraseEnvelope,
                issuedAtUtc = issuedAtUtc,
            )
            val canonical = canonicalizeEpochBundlePayload(payload)
            val bundleHash = sha256(canonical.toByteArray(Charsets.UTF_8))
            val sigInput = "gildstep-epoch-v1:".toByteArray(Charsets.UTF_8) + bundleHash
            val adminSigB64 = b64Encode(ed25519SignRaw(sigInput, adminSeed))
            return newMasterKey to EpochRotationBundle(payload = payload, adminSignatureB64 = adminSigB64)
        } finally {
            adminSeed.fill(0)
        }
    }

    fun verifyAndUnwrapEpochBundle(
        bundle: EpochRotationBundlePayload,
        adminSignatureB64: String,
        pinnedAdminPublicKeyRaw: ByteArray,
        localDeviceId: String,
        localX25519PrivRaw: ByteArray,
    ): UnwrappedEpochBundle {
        if (!verifyEpochBundleAdminSignature(bundle, adminSignatureB64, pinnedAdminPublicKeyRaw)) {
            throw SyncCryptoException(
                SyncCryptoErrorCode.INVALID_ADMIN_SIGNATURE,
                "Epoch rotation / device revocation bundle failed AdminRevocationKey signature verification",
            )
        }
        val entry = bundle.recipients.firstOrNull { it.deviceId == localDeviceId }
            ?: throw SyncCryptoException(
                SyncCryptoErrorCode.RECIPIENT_NOT_AUTHORIZED,
                "Local device is not listed as an authorized surviving recipient in this keyEpoch bundle",
            )
        val localXPub = x25519PublicFromPrivate(localX25519PrivRaw)
        val ephPubRaw = b64Decode(bundle.ephemeralX25519PublicKeyB64)
        val shared = x25519SharedSecret(localX25519PrivRaw, ephPubRaw)
        val wrapSalt = concat(ephPubRaw, localXPub)
        val wrapKey = hkdfSha256(shared, wrapSalt, "gildstep-v1-epoch-wrap:${bundle.ledgerId}:${bundle.keyEpoch}", 32)
        val iv = b64Decode(entry.ivBase64)
        val ctWithTag = b64Decode(entry.wrappedKeyBase64)
        val aad = "gildstep-v1-epoch-recipient:${bundle.ledgerId}:${bundle.keyEpoch}:$localDeviceId".toByteArray(Charsets.UTF_8)
        return try {
            val masterKey = aesGcmDecryptWithTag(wrapKey, iv, aad, ctWithTag)
            UnwrappedEpochBundle(
                keyEpoch = bundle.keyEpoch,
                revokedDeviceIds = bundle.revokedDeviceIds,
                masterKey = masterKey,
            )
        } finally {
            shared.fill(0)
            wrapKey.fill(0)
        }
    }

    // -------------------------------------------------------------------------
    // Noise-Style Ephemeral QR Pairing Session Key, 6-Digit SAS & Direct HTTP MAC
    // -------------------------------------------------------------------------

    fun computePairingSessionAndSas(
        pairingSessionId: String,
        challengeB64: String,
        localEphemeralX25519PrivRaw: ByteArray,
        remoteEphemeralX25519PubRaw: ByteArray,
        initiatorEd25519PubRaw: ByteArray,
        initiatorX25519EphPubRaw: ByteArray,
        responderEd25519PubRaw: ByteArray,
        responderX25519EphPubRaw: ByteArray,
    ): PairingSessionCryptoResult {
        val shared = x25519SharedSecret(localEphemeralX25519PrivRaw, remoteEphemeralX25519PubRaw)
        val transcriptObj = buildJsonObject {
            put("challengeB64", JsonPrimitive(challengeB64))
            put("initiatorEd25519PubB64", JsonPrimitive(b64Encode(initiatorEd25519PubRaw)))
            put("initiatorX25519EphPubB64", JsonPrimitive(b64Encode(initiatorX25519EphPubRaw)))
            put("pairingSessionId", JsonPrimitive(pairingSessionId))
            put("protocolVersion", JsonPrimitive(1))
            put("responderEd25519PubB64", JsonPrimitive(b64Encode(responderEd25519PubRaw)))
            put("responderX25519EphPubB64", JsonPrimitive(b64Encode(responderX25519EphPubRaw)))
        }
        val transcriptHash = sha256(CanonicalJson.stringify(transcriptObj).toByteArray(Charsets.UTF_8))
        return try {
            val sessionKey = hkdfSha256(shared, transcriptHash, HKDF_INFO_PAIRING_SESSION, 32)
            val sasBytes = hkdfSha256(shared, transcriptHash, HKDF_INFO_PAIRING_SAS, 4)
            val uint32 = ((sasBytes[0].toLong() and 0xFFL) shl 24) or
                ((sasBytes[1].toLong() and 0xFFL) shl 16) or
                ((sasBytes[2].toLong() and 0xFFL) shl 8) or
                (sasBytes[3].toLong() and 0xFFL)
            val sasCode = (uint32 % 1_000_000L).toString().padStart(6, '0')
            PairingSessionCryptoResult(
                sessionKey = sessionKey,
                sasCode = sasCode,
                transcriptHashHex = hexEncode(transcriptHash),
            )
        } finally {
            shared.fill(0)
        }
    }

    fun signHandshakeTranscript(
        domain: String,
        payload: JsonObject,
        ed25519Seed32: ByteArray,
    ): String {
        val hash = sha256(CanonicalJson.stringify(payload).toByteArray(Charsets.UTF_8))
        val msg = domain.toByteArray(Charsets.UTF_8) + hash
        return b64Encode(ed25519SignRaw(msg, ed25519Seed32))
    }

    fun verifyHandshakeTranscript(
        domain: String,
        payload: JsonObject,
        signatureB64: String,
        ed25519Pub32: ByteArray,
    ): Boolean {
        val sig = runCatching { b64Decode(signatureB64) }.getOrNull() ?: return false
        val hash = sha256(CanonicalJson.stringify(payload).toByteArray(Charsets.UTF_8))
        val msg = domain.toByteArray(Charsets.UTF_8) + hash
        return ed25519VerifyRaw(msg, sig, ed25519Pub32)
    }

    fun deriveDirectSessionKey(
        sharedSecret: ByteArray,
        transcriptPayload: JsonObject,
    ): ByteArray {
        val transcriptHash = sha256(CanonicalJson.stringify(transcriptPayload).toByteArray(Charsets.UTF_8))
        return hkdfSha256(sharedSecret, transcriptHash, "gildstep-v1-direct-session-key", 32)
    }

    fun computeRequestMac(
        sessionKey: ByteArray,
        method: String,
        path: String,
        nonce: String,
        requestSeq: Int,
        rawBody: ByteArray,
    ): String {
        val bodySha = sha256Hex(rawBody)
        val canonical = "${method.uppercase()}\n$path\n$nonce\n$requestSeq\n$bodySha"
        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec(sessionKey, "HmacSHA256"))
        return hexEncode(mac.doFinal(canonical.toByteArray(Charsets.UTF_8)))
    }

    fun encryptBootstrapEnvelope(
        sessionKey: ByteArray,
        pairingSessionId: String,
        bootstrapJsonUtf8: ByteArray,
    ): String {
        val iv = randomBytes(GCM_IV_BYTES)
        val aad = "gildstep-v1-pairing-bootstrap:$pairingSessionId".toByteArray(Charsets.UTF_8)
        val ctWithTag = aesGcmEncryptWithTag(sessionKey, iv, aad, bootstrapJsonUtf8)
        return b64Encode(concat(iv, ctWithTag))
    }

    fun decryptBootstrapEnvelope(
        sessionKey: ByteArray,
        pairingSessionId: String,
        envelopeB64: String,
    ): String {
        val buf = b64Decode(envelopeB64)
        if (buf.size < GCM_IV_BYTES + GCM_TAG_BYTES) {
            throw SyncCryptoException(SyncCryptoErrorCode.DECRYPT_FAILED, "Vault bootstrap envelope truncated")
        }
        val iv = buf.copyOfRange(0, GCM_IV_BYTES)
        val ctWithTag = buf.copyOfRange(GCM_IV_BYTES, buf.size)
        val aad = "gildstep-v1-pairing-bootstrap:$pairingSessionId".toByteArray(Charsets.UTF_8)
        return String(aesGcmDecryptWithTag(sessionKey, iv, aad, ctWithTag), Charsets.UTF_8)
    }

    // -------------------------------------------------------------------------
    // Helpers
    // -------------------------------------------------------------------------

    private fun uint32BE(value: Int): ByteArray =
        ByteBuffer.allocate(4).order(ByteOrder.BIG_ENDIAN).putInt(value).array()

    private fun readUint32BE(buf: ByteArray, offset: Int): Int =
        ByteBuffer.wrap(buf, offset, 4).order(ByteOrder.BIG_ENDIAN).int

    private fun concat(vararg parts: ByteArray): ByteArray {
        val total = parts.sumOf { it.size }
        val out = ByteArray(total)
        var pos = 0
        for (p in parts) {
            System.arraycopy(p, 0, out, pos, p.size)
            pos += p.size
        }
        return out
    }

    private fun gzipCompress(raw: ByteArray): ByteArray {
        val bos = ByteArrayOutputStream()
        GZIPOutputStream(bos).use { it.write(raw) }
        return bos.toByteArray()
    }

    private fun gzipDecompressBounded(compressed: ByteArray, maxBytes: Int): ByteArray {
        val bos = ByteArrayOutputStream()
        GZIPInputStream(ByteArrayInputStream(compressed)).use { gis ->
            val buf = ByteArray(8192)
            var total = 0
            while (true) {
                val read = gis.read(buf)
                if (read <= 0) break
                total += read
                if (total > maxBytes) {
                    throw SyncCryptoException(SyncCryptoErrorCode.FILE_TOO_LARGE, "Decompressed payload exceeds safety cap")
                }
                bos.write(buf, 0, read)
            }
        }
        return bos.toByteArray()
    }

    private val HEX_CHARS = "0123456789abcdef".toCharArray()
}
