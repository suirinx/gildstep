package io.github.suirinx.gildstep.storage

import io.github.suirinx.gildstep.crypto.SecretCipher
import io.github.suirinx.gildstep.crypto.SecretCipherException
import io.github.suirinx.gildstep.model.LocalPendingDraft
import io.github.suirinx.gildstep.model.MobileProjectionPayloadV1
import io.github.suirinx.gildstep.model.PairingConfig
import io.github.suirinx.gildstep.model.StorageHealthState
import io.github.suirinx.gildstep.model.UserPreferences
import java.io.File
import java.io.FileOutputStream
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.util.UUID
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

class CorruptedVaultReadOnlyException(
    val corruptedFiles: List<String>,
    override val message: String,
) : IllegalStateException(message)

@Serializable
data class VaultSecrets(
    val passphrase: String? = null,
    val webdavPassword: String? = null,
    /** Bound WebDAV identity `(origin|basePath|remoteDir|username)` so credentials never leak to another host. */
    val boundWebdavTargetIdentity: String? = null,
    val lanToken: String? = null,
)

@Serializable
data class PersistedVaultState(
    val schemaVersion: Int = 1,
    val deviceId: String,
    val pairingConfig: PairingConfig? = null,
    val preferences: UserPreferences = UserPreferences(),
    val lastLoadedRevision: Long = 0L,
    val lastLoadedSha256: String? = null,
    val lastEtag: String? = null,
    val lastSyncedAt: String? = null,
    val nextDraftSeq: Int = 1,
    val pendingDrafts: List<LocalPendingDraft> = emptyList(),
)

data class VaultLoadResult(
    val state: PersistedVaultState,
    val secrets: VaultSecrets,
    val cachedProjection: MobileProjectionPayloadV1?,
    val health: StorageHealthState,
)

/**
 * Atomic, hardware-encrypted local vault store.
 *
 * CRITICAL REDLINE (Corrupted-Storage Read-Only Recovery):
 * If ANY persisted vault file is malformed or fails authenticated decryption, this store enters
 * [StorageHealthState.CorruptedReadOnly], preserves EVERY raw corrupted file untouched on disk,
 * and rejects all mutating writes until [resetCorruptedVaultAfterUserConfirmation] is explicitly invoked.
 */
class LocalVaultStore(
    private val vaultDir: File,
    private val secretCipher: SecretCipher,
) {
    private val stateFile: File get() = File(vaultDir, STATE_FILE_NAME)
    private val secretsFile: File get() = File(vaultDir, SECRETS_FILE_NAME)
    private val projectionCacheFile: File get() = File(vaultDir, PROJECTION_CACHE_FILE_NAME)

    private val json = Json {
        encodeDefaults = true
        ignoreUnknownKeys = false
        isLenient = false
        prettyPrint = false
    }

    private val projectionJson = Json {
        encodeDefaults = true
        ignoreUnknownKeys = true
        isLenient = false
    }

    @Volatile
    private var healthState: StorageHealthState = StorageHealthState.Healthy

    val currentHealth: StorageHealthState
        get() = healthState

    @Synchronized
    fun load(): VaultLoadResult {
        val corrupted = mutableListOf<String>()
        val errors = mutableListOf<String>()

        val loadedState = if (stateFile.exists()) {
            try {
                val rawText = stateFile.readText(Charsets.UTF_8)
                val parsed = json.decodeFromString(PersistedVaultState.serializer(), rawText)
                if (parsed.schemaVersion != 1 || parsed.deviceId.isBlank() || parsed.nextDraftSeq < 1) {
                    throw IllegalArgumentException("Invalid vault state invariants")
                }
                parsed
            } catch (e: Exception) {
                corrupted += stateFile.name
                errors += "${stateFile.name}: ${e.message ?: e::class.simpleName}"
                null
            }
        } else {
            null
        }

        val loadedSecrets = if (secretsFile.exists()) {
            try {
                val encryptedBytes = secretsFile.readBytes()
                val decryptedText = secretCipher.decrypt(encryptedBytes).toString(Charsets.UTF_8)
                json.decodeFromString(VaultSecrets.serializer(), decryptedText)
            } catch (e: Exception) {
                corrupted += secretsFile.name
                errors += "${secretsFile.name}: ${e.message ?: e::class.simpleName}"
                null
            }
        } else {
            VaultSecrets()
        }

        val loadedProjection = if (projectionCacheFile.exists()) {
            try {
                val encryptedBytes = projectionCacheFile.readBytes()
                val decryptedText = secretCipher.decrypt(encryptedBytes).toString(Charsets.UTF_8)
                projectionJson.decodeFromString(MobileProjectionPayloadV1.serializer(), decryptedText)
            } catch (e: Exception) {
                corrupted += projectionCacheFile.name
                errors += "${projectionCacheFile.name}: ${e.message ?: e::class.simpleName}"
                null
            }
        } else {
            null
        }

        if (corrupted.isNotEmpty()) {
            val readOnlyHealth = StorageHealthState.CorruptedReadOnly(
                corruptedFiles = corrupted.toList(),
                message = "Vault integrity verification failed (${errors.joinToString("; ")}). " +
                    "Entered read-only recovery mode; raw files preserved.",
            )
            healthState = readOnlyHealth
            return VaultLoadResult(
                state = loadedState ?: createDefaultState(),
                secrets = loadedSecrets ?: VaultSecrets(),
                cachedProjection = loadedProjection,
                health = readOnlyHealth,
            )
        }

        healthState = StorageHealthState.Healthy
        val finalState = loadedState ?: createDefaultState().also { fresh ->
            // Persist initial generated deviceId atomically only when vault is healthy and empty
            writeAtomicBytes(
                stateFile,
                json.encodeToString(PersistedVaultState.serializer(), fresh).toByteArray(Charsets.UTF_8),
            )
        }
        return VaultLoadResult(
            state = finalState,
            secrets = loadedSecrets ?: VaultSecrets(),
            cachedProjection = loadedProjection,
            health = StorageHealthState.Healthy,
        )
    }

    @Synchronized
    fun saveState(state: PersistedVaultState) {
        ensureWritable()
        val encoded = json.encodeToString(PersistedVaultState.serializer(), state).toByteArray(Charsets.UTF_8)
        writeAtomicBytes(stateFile, encoded)
    }

    @Synchronized
    fun saveSecrets(secrets: VaultSecrets) {
        ensureWritable()
        val plain = json.encodeToString(VaultSecrets.serializer(), secrets).toByteArray(Charsets.UTF_8)
        val encrypted = try {
            secretCipher.encrypt(plain)
        } catch (e: SecretCipherException) {
            throw e
        } finally {
            plain.fill(0)
        }
        writeAtomicBytes(secretsFile, encrypted)
    }

    @Synchronized
    fun saveCachedProjection(projection: MobileProjectionPayloadV1?) {
        ensureWritable()
        if (projection == null) {
            if (projectionCacheFile.exists()) {
                projectionCacheFile.delete()
            }
            return
        }
        val plain = projectionJson
            .encodeToString(MobileProjectionPayloadV1.serializer(), projection)
            .toByteArray(Charsets.UTF_8)
        val encrypted = try {
            secretCipher.encrypt(plain)
        } finally {
            plain.fill(0)
        }
        writeAtomicBytes(projectionCacheFile, encrypted)
    }

    /**
     * Explicitly wipes corrupted vault files ONLY after user confirmation, resetting to a clean
     * [StorageHealthState.Healthy] store.
     */
    @Synchronized
    fun resetCorruptedVaultAfterUserConfirmation(): VaultLoadResult {
        if (vaultDir.exists()) {
            listOf(stateFile, secretsFile, projectionCacheFile).forEach { file ->
                if (file.exists()) {
                    file.delete()
                }
            }
            vaultDir.listFiles { f -> f.name.endsWith(".tmp") }?.forEach { it.delete() }
        }
        healthState = StorageHealthState.Healthy
        val fresh = createDefaultState()
        writeAtomicBytes(
            stateFile,
            json.encodeToString(PersistedVaultState.serializer(), fresh).toByteArray(Charsets.UTF_8),
        )
        return VaultLoadResult(
            state = fresh,
            secrets = VaultSecrets(),
            cachedProjection = null,
            health = StorageHealthState.Healthy,
        )
    }

    private fun ensureWritable() {
        val current = healthState
        if (current is StorageHealthState.CorruptedReadOnly) {
            throw CorruptedVaultReadOnlyException(
                corruptedFiles = current.corruptedFiles,
                message = "Write blocked: vault is in CorruptedReadOnly recovery mode (${current.corruptedFiles.joinToString()})",
            )
        }
    }

    private fun createDefaultState(): PersistedVaultState {
        val randomHex = UUID.randomUUID().toString().replace("-", "").take(12).lowercase()
        return PersistedVaultState(
            schemaVersion = 1,
            deviceId = "dev-android-$randomHex",
            preferences = UserPreferences(),
        )
    }

    private fun writeAtomicBytes(target: File, bytes: ByteArray) {
        val parent = target.parentFile ?: vaultDir
        if (!parent.exists() && !parent.mkdirs()) {
            throw IllegalStateException("Failed to create vault directory: ${parent.absolutePath}")
        }
        val tmp = File(parent, "${target.name}.${UUID.randomUUID()}.tmp")
        try {
            FileOutputStream(tmp).use { fos ->
                fos.write(bytes)
                fos.flush()
                fos.fd.sync()
            }
            try {
                Files.move(
                    tmp.toPath(),
                    target.toPath(),
                    StandardCopyOption.REPLACE_EXISTING,
                    StandardCopyOption.ATOMIC_MOVE,
                )
            } catch (_: Exception) {
                Files.move(
                    tmp.toPath(),
                    target.toPath(),
                    StandardCopyOption.REPLACE_EXISTING,
                )
            }
        } catch (e: Exception) {
            tmp.delete()
            throw e
        }
    }

    companion object {
        const val STATE_FILE_NAME = "vault-state.json"
        const val SECRETS_FILE_NAME = "vault-secrets.enc"
        const val PROJECTION_CACHE_FILE_NAME = "cached-projection.enc"

        fun buildWebdavTargetIdentity(config: PairingConfig.WebDav): String =
            listOf(
                config.webdavOrigin.lowercase(),
                config.webdavBasePath,
                config.webdavRemoteDir,
                config.username.orEmpty(),
            ).joinToString("|")
    }
}
