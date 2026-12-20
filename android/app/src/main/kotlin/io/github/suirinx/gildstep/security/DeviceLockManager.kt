package io.github.suirinx.gildstep.security

import java.security.MessageDigest
import java.security.SecureRandom
import java.text.Normalizer
import java.util.Base64
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicLong
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import org.bouncycastle.crypto.generators.SCrypt

@Serializable
data class PinScryptEnvelope(
    val version: Int = 1,
    val saltBase64: String,
    val hashBase64: String,
    val scryptN: Int = 16384,
    val scryptR: Int = 8,
    val scryptP: Int = 1,
    val keyLen: Int = 32,
)

enum class LockAccessMode {
    UNLOCKED_FULL,
    UNLOCKED_OFFLINE_KEYSTORE_DEGRADED,
    LOCKED,
}

data class DeviceLockState(
    val isLocked: Boolean = false,
    val accessMode: LockAccessMode = LockAccessMode.UNLOCKED_FULL,
    val biometricEnabled: Boolean = false,
    val pinConfigured: Boolean = false,
    val keystoreAvailable: Boolean = true,
    val syncAndOAuthLocked: Boolean = false,
    val biometricAllowedNow: Boolean = false,
    val lastErrorMessage: String? = null,
    val failedPinAttempts: Int = 0,
)

sealed interface PinUnlockResult {
    data object UnlockedFull : PinUnlockResult
    data object UnlockedOfflineKeystoreDegraded : PinUnlockResult
    data object WrongPin : PinUnlockResult
    data object PinCorruptedOrMissing : PinUnlockResult
}

interface PinEnvelopeStorage {
    fun loadEnvelopeJson(): String?
    fun saveEnvelopeJson(json: String)
    fun clearEnvelope()
}

class InMemoryPinEnvelopeStorage : PinEnvelopeStorage {
    @Volatile
    private var stored: String? = null

    override fun loadEnvelopeJson(): String? = stored
    override fun saveEnvelopeJson(json: String) {
        stored = json
    }

    override fun clearEnvelope() {
        stored = null
    }
}

/**
 * Strict Fail-Closed Device Lock Manager enforcing P0-04, Gate #21, Spec §4.2, and Review Focus #5:
 *
 * 1. Enabling biometric lock REQUIRES a configured local `scrypt(16384, 8, 1, 32)` PIN fallback.
 * 2. Biometric unavailable / error / cancellation / exception NEVER unlocks the app!
 * 3. If Android Keystore fails or is unavailable:
 *    - Biometric auth, sync credentials, and OAuth immediately lock (`syncAndOAuthLocked = true`).
 *    - Only a valid local PIN unlock grants offline local ledger access (`UNLOCKED_OFFLINE_KEYSTORE_DEGRADED`)
 *      with a banner prompting recovery passphrase / sync re-pairing.
 *    - If the PIN envelope itself is missing or corrupted, the app strictly remains LOCKED (never bypasses!).
 * 4. Locking the app IMMEDIATELY cancels all registered sensitive OCR / AI / Sync coroutines!
 */
class DeviceLockManager(
    private val keyWrapper: KeystoreVaultKeyWrapper,
    private val pinStorage: PinEnvelopeStorage,
    private val nowMillisProvider: () -> Long = { System.currentTimeMillis() },
) {
    private val json = Json {
        encodeDefaults = true
        ignoreUnknownKeys = false
    }

    private val activeSensitiveJobs = ConcurrentHashMap<String, Job>()
    private val pauseLockSuppressUntilMs = AtomicLong(0L)
    private val pendingExternalReturnDeadlineMs = AtomicLong(0L)

    private val _state = MutableStateFlow(DeviceLockState())
    val state: StateFlow<DeviceLockState> = _state.asStateFlow()

    val isLocked: Boolean
        get() = _state.value.isLocked

    fun initialize(biometricLockEnabled: Boolean, pinLockEnabled: Boolean) {
        val ksHealthy = keyWrapper.probeHealth() is KeystoreResult.Ok
        val pinValid = readPinEnvelope() != null
        val shouldLock = biometricLockEnabled || pinLockEnabled || (!ksHealthy && pinValid)

        // If lock was enabled OR keystore failed while vault expects protection, start LOCKED!
        _state.value = DeviceLockState(
            isLocked = shouldLock,
            accessMode = if (shouldLock) LockAccessMode.LOCKED else LockAccessMode.UNLOCKED_FULL,
            biometricEnabled = biometricLockEnabled,
            pinConfigured = pinValid,
            keystoreAvailable = ksHealthy,
            syncAndOAuthLocked = !ksHealthy,
            biometricAllowedNow = biometricLockEnabled && ksHealthy,
            lastErrorMessage = if (!ksHealthy) {
                "Device hardware keystore unavailable — biometric & cloud sync locked (Fail-Closed)."
            } else {
                null
            },
        )
    }

    /**
     * Refreshes hardware Keystore availability for background workers or repeat in-process boot calls
     * WITHOUT spontaneously locking an already-unlocked foreground session (P1-10 + P1-19).
     */
    fun refreshKeystoreHealthWithoutLockingForeground(): Boolean {
        val ksHealthy = keyWrapper.probeHealth() is KeystoreResult.Ok
        val cur = _state.value
        if (!ksHealthy) {
            cancelAllSensitiveJobs("Keystore unavailable during background health check")
            _state.value = cur.copy(
                accessMode = if (cur.isLocked) LockAccessMode.LOCKED else LockAccessMode.UNLOCKED_OFFLINE_KEYSTORE_DEGRADED,
                keystoreAvailable = false,
                syncAndOAuthLocked = true,
                biometricAllowedNow = false,
                lastErrorMessage = "Device hardware keystore unavailable — biometric & cloud sync locked (Fail-Closed).",
            )
            return false
        }
        _state.value = cur.copy(
            accessMode = if (cur.isLocked) LockAccessMode.LOCKED else LockAccessMode.UNLOCKED_FULL,
            keystoreAvailable = true,
            syncAndOAuthLocked = false,
            biometricAllowedNow = cur.biometricEnabled,
            lastErrorMessage = if (cur.isLocked) cur.lastErrorMessage else null,
        )
        return true
    }

    /**
     * P1-20: Grants a one-shot short-TTL grace window so launching an external system activity
     * (SAF file/folder picker, runtime permission prompt, OAuth browser tab) does not lock the
     * app on the resulting `onPause()` and lose the returned activity result.
     */
    fun suppressNextPauseLockOnce(ttlMs: Long = DEFAULT_EXTERNAL_ACTIVITY_GRACE_MS) {
        val deadline = nowMillisProvider() + ttlMs.coerceAtLeast(0L)
        pauseLockSuppressUntilMs.set(deadline)
        pendingExternalReturnDeadlineMs.set(deadline)
    }

    /**
     * Evaluates whether `Activity.onPause()` should lock the app, consuming any active one-shot
     * external-activity grace window if still within its TTL.
     */
    fun shouldLockOnPause(biometricLockEnabled: Boolean, pinLockEnabled: Boolean): Boolean {
        if (!biometricLockEnabled && !pinLockEnabled) {
            clearPauseLockSuppression()
            return false
        }
        val until = pauseLockSuppressUntilMs.getAndSet(0L)
        if (until > 0L && nowMillisProvider() <= until) {
            return false
        }
        pendingExternalReturnDeadlineMs.set(0L)
        return true
    }

    /**
     * Clears any pending one-shot pause-lock grace window on `Activity.onResume()`.
     * If the user stayed away in an external activity longer than the grace TTL while lock is
     * enabled, fail-closed locks immediately upon return.
     */
    fun onActivityResumed(biometricLockEnabled: Boolean, pinLockEnabled: Boolean) {
        pauseLockSuppressUntilMs.set(0L)
        val returnDeadline = pendingExternalReturnDeadlineMs.getAndSet(0L)
        if (returnDeadline > 0L && (biometricLockEnabled || pinLockEnabled) && nowMillisProvider() > returnDeadline) {
            lockApp("External activity grace window expired")
        }
    }

    fun clearPauseLockSuppression() {
        pauseLockSuppressUntilMs.set(0L)
        pendingExternalReturnDeadlineMs.set(0L)
    }

    /**
     * Configures or rotates the mandatory local PIN hashed with `scrypt(16384, 8, 1, 32)`.
     */
    fun configureLocalPin(pin: String): Result<Unit> {
        val trimmed = pin.trim()
        if (trimmed.length < 4 || trimmed.length > 32) {
            return Result.failure(IllegalArgumentException("PIN length must be between 4 and 32 characters."))
        }
        val salt = ByteArray(16).also { RNG.nextBytes(it) }
        val hash = derivePinScrypt(trimmed, salt)
        val envelope = PinScryptEnvelope(
            saltBase64 = Base64.getEncoder().encodeToString(salt),
            hashBase64 = Base64.getEncoder().encodeToString(hash),
        )
        hash.fill(0)
        pinStorage.saveEnvelopeJson(json.encodeToString(PinScryptEnvelope.serializer(), envelope))

        val cur = _state.value
        _state.value = cur.copy(
            pinConfigured = true,
            lastErrorMessage = null,
        )
        return Result.success(Unit)
    }

    /**
     * Enables biometric lock ONLY if a valid local PIN is already configured (Spec §4.2).
     */
    fun setBiometricLockEnabled(enabled: Boolean): Result<Unit> {
        if (!enabled) {
            val cur = _state.value
            _state.value = cur.copy(
                biometricEnabled = false,
                biometricAllowedNow = false,
                lastErrorMessage = null,
            )
            return Result.success(Unit)
        }
        if (readPinEnvelope() == null) {
            return Result.failure(
                IllegalStateException("A local fallback PIN must be configured before enabling biometric lock."),
            )
        }
        val ksHealthy = keyWrapper.probeHealth() is KeystoreResult.Ok
        if (!ksHealthy) {
            onKeystoreFailure("Hardware Keystore unavailable when enabling biometric lock")
            return Result.failure(IllegalStateException("Hardware Keystore is unavailable."))
        }
        val cur = _state.value
        _state.value = cur.copy(
            biometricEnabled = true,
            biometricAllowedNow = true,
            keystoreAvailable = true,
            lastErrorMessage = null,
        )
        return Result.success(Unit)
    }

    /**
     * Handles biometric authentication callback in STRICT FAIL-CLOSED mode (fixes P0-04!).
     * Never unlocks on unavailable hardware, cancelled prompt, error, or exception.
     */
    fun onBiometricPromptOutcome(
        succeeded: Boolean,
        errorMessage: String? = null,
    ): Boolean {
        val cur = _state.value
        if (!succeeded) {
            // FAIL-CLOSED: ALWAYS remain locked on error, cancel, or unavailable biometrics!
            _state.value = cur.copy(
                isLocked = true,
                accessMode = LockAccessMode.LOCKED,
                lastErrorMessage = errorMessage ?: "Biometric authentication did not succeed. Use your local PIN to unlock.",
            )
            return false
        }

        // Verify hardware Keystore is still healthy before honoring biometric unlock
        val ksResult = keyWrapper.probeHealth()
        if (ksResult is KeystoreResult.Unavailable) {
            onKeystoreFailure(ksResult.reason)
            return false
        }

        _state.value = cur.copy(
            isLocked = false,
            accessMode = LockAccessMode.UNLOCKED_FULL,
            keystoreAvailable = true,
            syncAndOAuthLocked = false,
            biometricAllowedNow = cur.biometricEnabled,
            failedPinAttempts = 0,
            lastErrorMessage = null,
        )
        return true
    }

    /**
     * Explicit Fail-Closed handler when BiometricPrompt throws an exception or hardware is not enrolled.
     * NEVER calls unlock! Keeps the lock overlay active and guides user to enter their local PIN.
     */
    fun onBiometricUnavailableOrException(reason: String) {
        val cur = _state.value
        _state.value = cur.copy(
            isLocked = true,
            accessMode = LockAccessMode.LOCKED,
            biometricAllowedNow = false,
            lastErrorMessage = reason,
        )
    }

    /**
     * Explicit Fail-Closed handler when Android Keystore fails (Gate #21).
     * Immediately locks sync credentials, OAuth, and biometrics, cancels sensitive jobs,
     * and requires local PIN for offline-only viewing (or stays locked if PIN is unreadable).
     */
    fun onKeystoreFailure(reason: String) {
        cancelAllSensitiveJobs("Keystore failure: $reason")
        val pinValid = readPinEnvelope() != null
        val cur = _state.value
        _state.value = cur.copy(
            isLocked = true,
            accessMode = LockAccessMode.LOCKED,
            keystoreAvailable = false,
            syncAndOAuthLocked = true,
            biometricAllowedNow = false,
            pinConfigured = pinValid,
            lastErrorMessage = reason,
        )
    }

    /**
     * Verifies user-entered local PIN via constant-time scrypt comparison.
     * - If Keystore is healthy -> [PinUnlockResult.UnlockedFull].
     * - If Keystore failed -> [PinUnlockResult.UnlockedOfflineKeystoreDegraded] (offline read OK; sync/OAuth remain locked).
     * - If PIN envelope is missing/corrupted -> [PinUnlockResult.PinCorruptedOrMissing] (stays LOCKED!).
     */
    fun verifyPinAndUnlock(pin: String): PinUnlockResult {
        val cur = _state.value
        val envelope = readPinEnvelope()
        if (envelope == null) {
            // Gate #21: corrupted/missing PIN record -> NEVER unlock!
            _state.value = cur.copy(
                isLocked = true,
                accessMode = LockAccessMode.LOCKED,
                pinConfigured = false,
                lastErrorMessage = "Local PIN record is missing or corrupted. Enter Recovery mode.",
            )
            return PinUnlockResult.PinCorruptedOrMissing
        }

        val salt = try {
            Base64.getDecoder().decode(envelope.saltBase64)
        } catch (_: Exception) {
            return PinUnlockResult.PinCorruptedOrMissing
        }
        val expectedHash = try {
            Base64.getDecoder().decode(envelope.hashBase64)
        } catch (_: Exception) {
            return PinUnlockResult.PinCorruptedOrMissing
        }

        val candidateHash = derivePinScrypt(
            pin = pin.trim(),
            salt = salt,
            n = envelope.scryptN,
            r = envelope.scryptR,
            p = envelope.scryptP,
            keyLen = envelope.keyLen,
        )
        val matched = MessageDigest.isEqual(candidateHash, expectedHash)
        candidateHash.fill(0)

        if (!matched) {
            _state.value = cur.copy(
                isLocked = true,
                accessMode = LockAccessMode.LOCKED,
                failedPinAttempts = cur.failedPinAttempts + 1,
                lastErrorMessage = "Incorrect PIN.",
            )
            return PinUnlockResult.WrongPin
        }

        val ksHealthy = keyWrapper.probeHealth() is KeystoreResult.Ok
        return if (ksHealthy) {
            _state.value = cur.copy(
                isLocked = false,
                accessMode = LockAccessMode.UNLOCKED_FULL,
                keystoreAvailable = true,
                syncAndOAuthLocked = false,
                biometricAllowedNow = cur.biometricEnabled,
                failedPinAttempts = 0,
                lastErrorMessage = null,
            )
            PinUnlockResult.UnlockedFull
        } else {
            _state.value = cur.copy(
                isLocked = false,
                accessMode = LockAccessMode.UNLOCKED_OFFLINE_KEYSTORE_DEGRADED,
                keystoreAvailable = false,
                syncAndOAuthLocked = true,
                biometricAllowedNow = false,
                failedPinAttempts = 0,
                lastErrorMessage = "Unlocked offline ledger only. Re-enter Recovery Passphrase or re-pair sync to restore cloud access.",
            )
            PinUnlockResult.UnlockedOfflineKeystoreDegraded
        }
    }

    /**
     * Immediately locks the app AND cancels all in-flight sensitive OCR / AI / Sync jobs (Review Focus #5!).
     */
    fun lockApp(reason: String = "User locked application") {
        cancelAllSensitiveJobs(reason)
        val cur = _state.value
        _state.value = cur.copy(
            isLocked = true,
            accessMode = LockAccessMode.LOCKED,
            lastErrorMessage = null,
        )
    }

    /**
     * Registers an active OCR / AI / Sync coroutine job so it is immediately cancelled upon [lockApp].
     */
    fun registerSensitiveJob(tag: String, job: Job) {
        if (_state.value.isLocked) {
            job.cancel(CancellationException("Cannot run sensitive task '$tag' while app is locked"))
            return
        }
        activeSensitiveJobs[tag]?.cancel(CancellationException("Replaced by newer task '$tag'"))
        activeSensitiveJobs[tag] = job
        job.invokeOnCompletion {
            activeSensitiveJobs.remove(tag, job)
        }
    }

    fun activeSensitiveJobCount(): Int =
        activeSensitiveJobs.values.count { it.isActive }

    fun cancelAllSensitiveJobs(reason: String) {
        val cause = CancellationException("Sensitive tasks aborted: $reason")
        val snapshot = activeSensitiveJobs.entries.toList()
        activeSensitiveJobs.clear()
        for ((_, job) in snapshot) {
            job.cancel(cause)
        }
    }

    private fun readPinEnvelope(): PinScryptEnvelope? {
        val raw = pinStorage.loadEnvelopeJson()?.trim().orEmpty()
        if (raw.isEmpty()) return null
        return try {
            val env = json.decodeFromString(PinScryptEnvelope.serializer(), raw)
            val memBytes = 128L * env.scryptN * env.scryptR * env.scryptP
            if (env.scryptN < 1024 || memBytes > 32L * 1024L * 1024L || env.keyLen != 32) {
                null
            } else {
                env
            }
        } catch (_: Exception) {
            null
        }
    }

    private fun derivePinScrypt(
        pin: String,
        salt: ByteArray,
        n: Int = 16384,
        r: Int = 8,
        p: Int = 1,
        keyLen: Int = 32,
    ): ByteArray {
        val nfc = Normalizer.normalize(pin, Normalizer.Form.NFC)
        val bytes = nfc.toByteArray(Charsets.UTF_8)
        return try {
            SCrypt.generate(bytes, salt, n, r, p, keyLen)
        } finally {
            bytes.fill(0)
        }
    }

    companion object {
        const val DEFAULT_EXTERNAL_ACTIVITY_GRACE_MS: Long = 60_000L
        private val RNG = SecureRandom()
    }
}
