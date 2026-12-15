package io.github.suirinx.gildstep.crypto

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.security.KeyStore
import java.security.SecureRandom
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

class SecretCipherException(
    override val message: String,
    override val cause: Throwable? = null,
) : Exception(message, cause)

interface SecretCipher {
    fun encrypt(plaintext: ByteArray): ByteArray
    fun decrypt(ciphertext: ByteArray): ByteArray

    fun encryptString(plaintext: String): String =
        Base64.getEncoder().encodeToString(encrypt(plaintext.toByteArray(Charsets.UTF_8)))

    fun decryptString(encodedCiphertext: String): String {
        val raw = try {
            Base64.getDecoder().decode(encodedCiphertext)
        } catch (e: IllegalArgumentException) {
            throw SecretCipherException("Corrupted Base64 secret envelope", e)
        }
        return decrypt(raw).toString(Charsets.UTF_8)
    }
}

/**
 * Hardware-backed AndroidKeyStore AES-256-GCM cipher for encrypting local vault secrets
 * (sync passphrase, WebDAV password, ephemeral LAN token) at rest on-device.
 * Wire envelope: [1B version=1][1B ivLen][ivBytes][ciphertext + 16B GCM auth tag]
 */
class AndroidKeystoreSecretCipher(
    private val keyAlias: String = DEFAULT_KEY_ALIAS,
) : SecretCipher {

    override fun encrypt(plaintext: ByteArray): ByteArray {
        return try {
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.ENCRYPT_MODE, getOrCreateSecretKey())
            val iv = cipher.iv
            val encrypted = cipher.doFinal(plaintext)
            packEnvelope(iv, encrypted)
        } catch (e: Exception) {
            throw SecretCipherException("AndroidKeyStore encryption failed", e)
        }
    }

    override fun decrypt(ciphertext: ByteArray): ByteArray {
        return try {
            val (iv, body) = unpackEnvelope(ciphertext)
            val key = getExistingSecretKey()
                ?: throw SecretCipherException("AndroidKeyStore key alias '$keyAlias' is missing")
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(GCM_TAG_BITS, iv))
            cipher.doFinal(body)
        } catch (e: SecretCipherException) {
            throw e
        } catch (e: Exception) {
            throw SecretCipherException("AndroidKeyStore decryption failed or envelope tampered", e)
        }
    }

    private fun getExistingSecretKey(): SecretKey? {
        val ks = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
        return ks.getKey(keyAlias, null) as? SecretKey
    }

    private fun getOrCreateSecretKey(): SecretKey {
        getExistingSecretKey()?.let { return it }
        val keyGenerator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE)
        val spec = KeyGenParameterSpec.Builder(
            keyAlias,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .setRandomizedEncryptionRequired(true)
            .build()
        keyGenerator.init(spec)
        return keyGenerator.generateKey()
    }

    companion object {
        const val DEFAULT_KEY_ALIAS = "gildstep_local_vault_key_v1"
        private const val ANDROID_KEYSTORE = "AndroidKeyStore"
        private const val TRANSFORMATION = "AES/GCM/NoPadding"
        private const val GCM_TAG_BITS = 128
        internal const val ENVELOPE_VERSION: Byte = 1

        internal fun packEnvelope(iv: ByteArray, encryptedWithTag: ByteArray): ByteArray {
            require(iv.size in 12..32) { "Unexpected GCM IV length: ${iv.size}" }
            val out = ByteArray(2 + iv.size + encryptedWithTag.size)
            out[0] = ENVELOPE_VERSION
            out[1] = iv.size.toByte()
            System.arraycopy(iv, 0, out, 2, iv.size)
            System.arraycopy(encryptedWithTag, 0, out, 2 + iv.size, encryptedWithTag.size)
            return out
        }

        internal fun unpackEnvelope(envelope: ByteArray): Pair<ByteArray, ByteArray> {
            if (envelope.size < 2 + 12 + 16) {
                throw SecretCipherException("Encrypted secret envelope is truncated")
            }
            if (envelope[0] != ENVELOPE_VERSION) {
                throw SecretCipherException("Unsupported secret envelope version: ${envelope[0]}")
            }
            val ivLen = envelope[1].toInt() and 0xFF
            if (ivLen !in 12..32 || 2 + ivLen + 16 > envelope.size) {
                throw SecretCipherException("Invalid IV length in secret envelope: $ivLen")
            }
            val iv = envelope.copyOfRange(2, 2 + ivLen)
            val body = envelope.copyOfRange(2 + ivLen, envelope.size)
            return iv to body
        }
    }
}

/**
 * Pure JVM AES-256-GCM implementation of [SecretCipher] for deterministic unit tests
 * without requiring an Android Keystore runtime.
 */
class InMemorySecretCipher(
    keyBytes: ByteArray? = null,
) : SecretCipher {
    private val keySpec: SecretKeySpec
    private val random = SecureRandom()

    init {
        val resolvedKey = if (keyBytes != null) {
            require(keyBytes.size == 32) { "AES-256 key must be 32 bytes" }
            keyBytes.copyOf()
        } else {
            ByteArray(32).also { random.nextBytes(it) }
        }
        keySpec = SecretKeySpec(resolvedKey, "AES")
    }

    override fun encrypt(plaintext: ByteArray): ByteArray {
        val iv = ByteArray(12).also { random.nextBytes(it) }
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, keySpec, GCMParameterSpec(128, iv))
        val encrypted = cipher.doFinal(plaintext)
        return AndroidKeystoreSecretCipher.packEnvelope(iv, encrypted)
    }

    override fun decrypt(ciphertext: ByteArray): ByteArray {
        return try {
            val (iv, body) = AndroidKeystoreSecretCipher.unpackEnvelope(ciphertext)
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, keySpec, GCMParameterSpec(128, iv))
            cipher.doFinal(body)
        } catch (e: SecretCipherException) {
            throw e
        } catch (e: Exception) {
            throw SecretCipherException("In-memory secret decryption failed", e)
        }
    }
}
