package io.github.suirinx.gildstep.security

import io.github.suirinx.gildstep.crypto.AndroidKeystoreSecretCipher
import io.github.suirinx.gildstep.crypto.SecretCipher
import java.security.SecureRandom
import java.util.Base64

sealed interface KeystoreResult<out T> {
    data class Ok<T>(val value: T) : KeystoreResult<T>
    data class Unavailable(val reason: String, val cause: Throwable? = null) : KeystoreResult<Nothing>
}

/**
 * Wraps and unwraps 32-byte `VaultMasterKey(keyEpoch)` and sync/OAuth credentials via
 * hardware-backed Android Keystore (`AES/GCM/NoPadding`).
 *
 * Strictly Fail-Closed: if Android Keystore throws or is unavailable, returns
 * [KeystoreResult.Unavailable] — NEVER falls back to plaintext storage.
 */
class KeystoreVaultKeyWrapper(
    private val secretCipher: SecretCipher = AndroidKeystoreSecretCipher(),
) {
    @Volatile
    var lastFailureReason: String? = null
        private set

    val isKeystoreHealthy: Boolean
        get() = lastFailureReason == null

    fun generateRandomMasterKey(): ByteArray =
        ByteArray(32).also { RNG.nextBytes(it) }

    fun probeHealth(): KeystoreResult<Unit> {
        val probe = ByteArray(16).also { RNG.nextBytes(it) }
        return try {
            val enc = secretCipher.encrypt(probe)
            val dec = secretCipher.decrypt(enc)
            val ok = dec.contentEquals(probe)
            dec.fill(0)
            probe.fill(0)
            if (ok) {
                lastFailureReason = null
                KeystoreResult.Ok(Unit)
            } else {
                lastFailureReason = "Keystore round-trip mismatch"
                KeystoreResult.Unavailable("Keystore round-trip mismatch")
            }
        } catch (e: Exception) {
            probe.fill(0)
            val msg = e.message ?: e::class.simpleName ?: "Keystore error"
            lastFailureReason = msg
            KeystoreResult.Unavailable(msg, e)
        }
    }

    fun wrapMasterKey(masterKeyBytes: ByteArray): KeystoreResult<String> {
        require(masterKeyBytes.size == 32) { "VaultMasterKey must be 32 bytes" }
        return try {
            val wrapped = secretCipher.encrypt(masterKeyBytes)
            lastFailureReason = null
            KeystoreResult.Ok(Base64.getEncoder().encodeToString(wrapped))
        } catch (e: Exception) {
            val msg = e.message ?: e::class.simpleName ?: "Keystore wrap failed"
            lastFailureReason = msg
            KeystoreResult.Unavailable(msg, e)
        }
    }

    fun unwrapMasterKey(wrappedB64: String): KeystoreResult<ByteArray> {
        return try {
            val raw = Base64.getDecoder().decode(wrappedB64)
            val unwrapped = secretCipher.decrypt(raw)
            if (unwrapped.size != 32) {
                unwrapped.fill(0)
                return KeystoreResult.Unavailable("Unwrapped key has invalid length")
            }
            lastFailureReason = null
            KeystoreResult.Ok(unwrapped)
        } catch (e: Exception) {
            val msg = e.message ?: e::class.simpleName ?: "Keystore unwrap failed"
            lastFailureReason = msg
            KeystoreResult.Unavailable(msg, e)
        }
    }

    fun wrapSecretString(secret: String): KeystoreResult<String> {
        val bytes = secret.toByteArray(Charsets.UTF_8)
        return try {
            val wrapped = secretCipher.encrypt(bytes)
            lastFailureReason = null
            KeystoreResult.Ok(Base64.getEncoder().encodeToString(wrapped))
        } catch (e: Exception) {
            val msg = e.message ?: e::class.simpleName ?: "Keystore secret wrap failed"
            lastFailureReason = msg
            KeystoreResult.Unavailable(msg, e)
        } finally {
            bytes.fill(0)
        }
    }

    fun unwrapSecretString(wrappedB64: String): KeystoreResult<String> {
        return try {
            val raw = Base64.getDecoder().decode(wrappedB64)
            val plain = secretCipher.decrypt(raw)
            val out = plain.toString(Charsets.UTF_8)
            plain.fill(0)
            lastFailureReason = null
            KeystoreResult.Ok(out)
        } catch (e: Exception) {
            val msg = e.message ?: e::class.simpleName ?: "Keystore secret unwrap failed"
            lastFailureReason = msg
            KeystoreResult.Unavailable(msg, e)
        }
    }

    companion object {
        private val RNG = SecureRandom()
    }
}
