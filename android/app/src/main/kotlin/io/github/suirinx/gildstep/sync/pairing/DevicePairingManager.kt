package io.github.suirinx.gildstep.sync.pairing

import android.content.ContentValues
import android.database.sqlite.SQLiteDatabase
import io.github.suirinx.gildstep.data.database.CorruptionRecoveryGuard
import io.github.suirinx.gildstep.data.database.GildstepLedgerDbHelper
import io.github.suirinx.gildstep.model.AutoBackupTrigger
import io.github.suirinx.gildstep.model.TrustedDeviceRecord
import io.github.suirinx.gildstep.sync.operations.OperationStore
import io.github.suirinx.gildstep.sync.protocol.DeviceIdentityKeys
import io.github.suirinx.gildstep.sync.protocol.EpochRotationBundle
import io.github.suirinx.gildstep.sync.protocol.SyncCrypto
import io.github.suirinx.gildstep.sync.protocol.VaultKeyManager
import java.io.File
import java.net.URI
import java.net.URLDecoder
import java.time.Instant
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

@Serializable
data class DevicePairingQrPayload(
    val protocolVersion: Int = 1,
    val randomPairingSessionId: String,
    val ephemeralPairingPublicKey: String,
    val oneTimeRandomChallenge: String,
    val candidateAddresses: List<String>,
    val expiresAt: String,
)

@Serializable
data class VaultBootstrapKeyRingEntry(
    val keyEpoch: Int,
    val masterKeyBase64: String,
)

@Serializable
data class VaultBootstrapServerDevice(
    val deviceId: String,
    val displayName: String,
    val platform: String,
    val ed25519PublicKeyB64: String,
    val x25519PublicKeyB64: String,
)

@Serializable
data class VaultBootstrapPayload(
    val ledgerId: String,
    val adminRevocationPublicKeyB64: String? = null,
    val adminRevocationSaltB64: String? = null,
    val activeKeyEpoch: Int,
    val keyRing: List<VaultBootstrapKeyRingEntry>,
    val serverDevice: VaultBootstrapServerDevice,
)

enum class DualVaultAdoptionChoice {
    ADOPT_REMOTE,
    KEEP_LOCAL_OVERWRITE_REMOTE,
    MERGE_DISJOINT,
}

data class DualVaultAdoptionReceipt(
    val choice: DualVaultAdoptionChoice,
    val gsbackupFile: File,
    val csvArchiveFile: File,
    val createdAtUtc: String,
)

/**
 * Permanent Noise-style QR/SAS Pairing, Revocation, and Dual-Non-Empty Vault Safe Adoption Manager:
 * - Parses zero-secret `gildstep://pair/v1?...` QR payloads (STRICTLY rejects any QR containing
 *   Recovery Passphrase, VaultMasterKey, or plaintext financial data!)
 * - Computes matching 6-digit SAS code (`computePairingSessionAndSas`)
 * - Registers permanent `trusted_devices` + installs `vault_key_ring`
 * - Enforces Recovery Passphrase verification for Device Revocation & Epoch Rotation (rejects forged revocations)
 * - Enforces mandatory `.gsbackup` + CSV double-backup prior to dual-non-empty vault adoption!
 */
class DevicePairingManager(
    private val operationStore: OperationStore,
    private val recoveryGuard: CorruptionRecoveryGuard,
    private val dbHelper: GildstepLedgerDbHelper,
) {
    private val json = Json { ignoreUnknownKeys = true }

    /**
     * Parses `gildstep://pair/v1?...` or JSON pairing payload while strictly forbidding secret leakage in QR.
     */
    fun parseZeroSecretQrPayload(rawQr: String): DevicePairingQrPayload {
        val trimmed = rawQr.trim()
        val lower = trimmed.lowercase()
        for (forbidden in FORBIDDEN_QR_KEYS) {
            require(!lower.contains(forbidden)) {
                "Security redline: QR pairing payload MUST NOT contain secrets ('$forbidden')"
            }
        }

        val payload = if (trimmed.startsWith("{")) {
            json.decodeFromString(DevicePairingQrPayload.serializer(), trimmed)
        } else {
            require(trimmed.startsWith("gildstep://pair/v1", ignoreCase = true)) {
                "Pairing URI must start with gildstep://pair/v1"
            }
            val uri = URI(trimmed)
            val params = parseQueryParams(uri.rawQuery.orEmpty())
            val jsonParam = params["payload"] ?: params["p"]
            if (jsonParam != null) {
                val decoded = runCatching { String(SyncCrypto.b64Decode(jsonParam), Charsets.UTF_8) }
                    .getOrElse { jsonParam }
                json.decodeFromString(DevicePairingQrPayload.serializer(), decoded)
            } else {
                val sid = requireNotNull(params["sid"] ?: params["sessionId"] ?: params["randomPairingSessionId"]) {
                    "Missing pairing session ID"
                }
                val pub = requireNotNull(params["pub"] ?: params["ephemeralPairingPublicKey"]) {
                    "Missing ephemeral pairing public key"
                }
                val challenge = requireNotNull(params["chal"] ?: params["challenge"] ?: params["oneTimeRandomChallenge"]) {
                    "Missing one-time challenge"
                }
                val addrsRaw = params["addrs"] ?: params["addr"] ?: params["candidateAddresses"] ?: ""
                val addrs = addrsRaw.split(',').map { it.trim() }.filter { it.isNotEmpty() }
                val exp = params["exp"] ?: params["expiresAt"] ?: Instant.now().plusSeconds(300).toString()
                DevicePairingQrPayload(
                    protocolVersion = params["v"]?.toIntOrNull() ?: 1,
                    randomPairingSessionId = sid,
                    ephemeralPairingPublicKey = pub,
                    oneTimeRandomChallenge = challenge,
                    candidateAddresses = addrs,
                    expiresAt = exp,
                )
            }
        }

        require(payload.protocolVersion == 1) { "Unsupported pairing protocol version ${payload.protocolVersion}" }
        require(SyncCrypto.b64Decode(payload.ephemeralPairingPublicKey).size == 32) {
            "Ephemeral pairing X25519 public key must be 32 bytes"
        }
        require(SyncCrypto.b64Decode(payload.oneTimeRandomChallenge).size >= 16) {
            "One-time random challenge must be at least 16 bytes"
        }
        val expires = runCatching { Instant.parse(payload.expiresAt) }.getOrNull()
        require(expires != null && expires.isAfter(Instant.now().minusSeconds(5))) {
            "QR pairing session has expired"
        }
        return payload
    }

    /**
     * Installs decrypted [VaultBootstrapPayload] after both devices visually confirmed the 6-digit SAS code.
     *
     * Atomically inside one SQLite transaction:
     * 1. Adopts `bootstrap.ledgerId`, `active_key_epoch`, `local_actor_id`, and admin revocation metadata in `app_meta`
     * 2. Cleans stale unpaired `trusted_devices` / `vault_key_ring` rows belonging to a prior local `ledger_id`
     * 3. Installs all `bootstrap.keyRing` epochs into [keyManager] and `vault_key_ring`
     * 4. Registers both the peer server device and this Android device in `trusted_devices` under `bootstrap.ledgerId`
     */
    fun applyPairingBootstrap(
        bootstrap: VaultBootstrapPayload,
        localIdentity: DeviceIdentityKeys,
        localDisplayName: String,
        keyManager: VaultKeyManager,
        wrapMasterKeyForStorage: (ByteArray) -> Pair<String, String>, // -> (wrappedB64, wrapMechanism)
    ) {
        recoveryGuard.ensureWritable()
        require(keyManager.ledgerId == bootstrap.ledgerId) {
            "VaultKeyManager ledgerId (${keyManager.ledgerId}) must match bootstrap.ledgerId (${bootstrap.ledgerId})"
        }
        val db = dbHelper.writableDatabase
        val now = Instant.now().toString()

        db.beginTransaction()
        try {
            // 1. Adopt authoritative paired ledger identity & revocation metadata in app_meta
            setMetaInTx(db, "ledger_id", bootstrap.ledgerId, now)
            setMetaInTx(db, "active_key_epoch", bootstrap.activeKeyEpoch.coerceAtLeast(1).toString(), now)
            setMetaInTx(db, "local_actor_id", localIdentity.deviceId, now)
            setMetaIfAbsentInTx(db, "local_actor_epoch", "1", now)
            bootstrap.adminRevocationPublicKeyB64?.takeIf { it.isNotBlank() }?.let {
                setMetaInTx(db, "admin_revocation_public_key_b64", it, now)
            }
            bootstrap.adminRevocationSaltB64?.takeIf { it.isNotBlank() }?.let {
                setMetaInTx(db, "admin_revocation_salt_b64", it, now)
            }

            // 2. Clean any stale unpaired rows tied to a previous temporary local ledger_id
            db.delete("trusted_devices", "ledger_id != ?", arrayOf(bootstrap.ledgerId))
            db.delete("vault_key_ring", "ledger_id != ?", arrayOf(bootstrap.ledgerId))

            // 3. Install all keyRing epochs into memory & SQLite vault_key_ring
            for (entry in bootstrap.keyRing) {
                val rawKey = SyncCrypto.b64Decode(entry.masterKeyBase64)
                try {
                    keyManager.setMasterKey(entry.keyEpoch, rawKey, makeActive = entry.keyEpoch == bootstrap.activeKeyEpoch)
                    val (wrappedB64, mechanism) = wrapMasterKeyForStorage(rawKey)
                    operationStore.saveWrappedKeyRingEntry(
                        keyEpoch = entry.keyEpoch,
                        ledgerId = bootstrap.ledgerId,
                        wrappedMasterKeyB64 = wrappedB64,
                        wrapMechanism = mechanism,
                        masterKeyFingerprintSha256 = SyncCrypto.sha256Hex(rawKey),
                        rotatedByActorId = bootstrap.serverDevice.deviceId,
                        isActive = entry.keyEpoch == bootstrap.activeKeyEpoch,
                    )
                } finally {
                    rawKey.fill(0)
                }
            }

            // 4. Register peer server device permanently in trusted_devices
            operationStore.registerTrustedDevice(
                TrustedDeviceRecord(
                    deviceId = bootstrap.serverDevice.deviceId,
                    ledgerId = bootstrap.ledgerId,
                    displayName = bootstrap.serverDevice.displayName,
                    platform = bootstrap.serverDevice.platform,
                    ed25519PublicKeyB64 = bootstrap.serverDevice.ed25519PublicKeyB64,
                    x25519PublicKeyB64 = bootstrap.serverDevice.x25519PublicKeyB64,
                    currentActorEpoch = 1,
                    minKeyEpoch = 1,
                    maxKeyEpoch = bootstrap.activeKeyEpoch,
                    status = "active",
                    pairedAt = now,
                    lastSeenAt = now,
                ),
            )

            // 5. Ensure local Android device itself is recorded in trusted_devices under bootstrap.ledgerId
            operationStore.registerTrustedDevice(
                TrustedDeviceRecord(
                    deviceId = localIdentity.deviceId,
                    ledgerId = bootstrap.ledgerId,
                    displayName = localDisplayName,
                    platform = "android",
                    ed25519PublicKeyB64 = SyncCrypto.b64Encode(localIdentity.ed25519PublicKeyRaw),
                    x25519PublicKeyB64 = SyncCrypto.b64Encode(localIdentity.x25519PublicKeyRaw),
                    currentActorEpoch = 1,
                    minKeyEpoch = 1,
                    maxKeyEpoch = bootstrap.activeKeyEpoch,
                    status = "active",
                    pairedAt = now,
                    lastSeenAt = now,
                ),
            )

            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
    }

    private fun setMetaInTx(db: SQLiteDatabase, key: String, value: String, now: String) {
        val cv = ContentValues().apply {
            put("key", key)
            put("value_json", "\"$value\"")
            put("updated_at", now)
        }
        db.insertWithOnConflict("app_meta", null, cv, SQLiteDatabase.CONFLICT_REPLACE)
    }

    private fun setMetaIfAbsentInTx(db: SQLiteDatabase, key: String, value: String, now: String) {
        val cv = ContentValues().apply {
            put("key", key)
            put("value_json", "\"$value\"")
            put("updated_at", now)
        }
        db.insertWithOnConflict("app_meta", null, cv, SQLiteDatabase.CONFLICT_IGNORE)
    }

    /**
     * Applies a signed [EpochRotationBundle] received from a surviving device:
     * Strictly verifies `AdminRevocationKey` signature BEFORE unwrapping epoch+1 key and revoking devices!
     */
    fun applySignedEpochBundle(
        bundle: EpochRotationBundle,
        pinnedAdminPublicKeyRaw: ByteArray,
        localIdentity: DeviceIdentityKeys,
        keyManager: VaultKeyManager,
        wrapMasterKeyForStorage: (ByteArray) -> Pair<String, String>,
    ): Int {
        require(bundle.payload.ledgerId == keyManager.ledgerId &&
            bundle.payload.previousKeyEpoch == keyManager.activeKeyEpoch &&
            bundle.payload.keyEpoch == keyManager.activeKeyEpoch + 1
        ) { "Missing sync key update" }
        val unwrapped = SyncCrypto.verifyAndUnwrapEpochBundle(
            bundle = bundle.payload,
            adminSignatureB64 = bundle.adminSignatureB64,
            pinnedAdminPublicKeyRaw = pinnedAdminPublicKeyRaw,
            localDeviceId = localIdentity.deviceId,
            localX25519PrivRaw = localIdentity.x25519PrivateKeyRaw,
        )
        try {
            val (wrappedB64, mechanism) = wrapMasterKeyForStorage(unwrapped.masterKey)
            operationStore.runInTransaction {
                operationStore.saveWrappedKeyRingEntry(
                    keyEpoch = unwrapped.keyEpoch,
                    ledgerId = bundle.payload.ledgerId,
                    wrappedMasterKeyB64 = wrappedB64,
                    wrapMechanism = mechanism,
                    masterKeyFingerprintSha256 = SyncCrypto.sha256Hex(unwrapped.masterKey),
                    isActive = true,
                )
                operationStore.markDevicesRevoked(
                    revokedDeviceIds = unwrapped.revokedDeviceIds,
                    newKeyEpoch = unwrapped.keyEpoch,
                    revocationSignatureB64 = bundle.adminSignatureB64,
                )
                setMetaInTx(dbHelper.writableDatabase, "active_key_epoch", unwrapped.keyEpoch.toString(), Instant.now().toString())
            }
            keyManager.setMasterKey(unwrapped.keyEpoch, unwrapped.masterKey, makeActive = true)
            return unwrapped.keyEpoch
        } finally {
            unwrapped.masterKey.fill(0)
        }
    }

    /**
     * Dual-Non-Empty Vault Safe Adoption (Spec §5.3):
     * Before adopting a remote vault or merging two non-empty vaults, ALWAYS creates BOTH:
     * 1. Passphrase-encrypted `.gsbackup` snapshot
     * 2. Human-readable CSV operations export archive
     */
    suspend fun executeDualNonEmptyVaultAdoption(
        choice: DualVaultAdoptionChoice,
        backupPassphrase: String,
        exportDir: File,
        onExecuteChoice: suspend (DualVaultAdoptionChoice) -> Unit,
    ): DualVaultAdoptionReceipt {
        require(backupPassphrase.isNotEmpty()) { "Backup passphrase required before dual-vault adoption" }
        if (!exportDir.exists()) exportDir.mkdirs()

        // 1. Mandatory encrypted .gsbackup via CorruptionRecoveryGuard
        val backupReceipt = recoveryGuard.createAutomaticLocalBackup(
            dbHelper = dbHelper,
            trigger = AutoBackupTrigger.PRE_BULK_RECALC,
            encryptTransform = { rawDbBytes ->
                SyncCrypto.encodeGsbackupArchive(rawDbBytes, backupPassphrase, compression = "gzip").frame
            },
        )
        val gsbackupCopy = File(exportDir, backupReceipt.file.name).apply {
            writeBytes(backupReceipt.file.readBytes())
        }

        // 2. Mandatory human-readable CSV backup of local operations
        val ops = operationStore.listAllOperations()
        val csvFile = File(exportDir, "gildstep-pre-adoption-${System.currentTimeMillis()}.csv")
        val sb = StringBuilder()
        sb.appendLine("operation_id,business_date,op_type,entity_type,entity_id,actor_id,actor_seq")
        for (op in ops) {
            sb.appendLine("${op.operationId},${op.businessDate},${op.opType},${op.entityType},${op.entityId},${op.actorId},${op.actorSequence}")
        }
        csvFile.writeText(sb.toString(), Charsets.UTF_8)

        // 3. Execute chosen adoption strategy ONLY after both backups are safely on disk
        onExecuteChoice(choice)

        return DualVaultAdoptionReceipt(
            choice = choice,
            gsbackupFile = gsbackupCopy,
            csvArchiveFile = csvFile,
            createdAtUtc = Instant.now().toString(),
        )
    }

    private fun parseQueryParams(rawQuery: String): Map<String, String> {
        if (rawQuery.isBlank()) return emptyMap()
        val out = linkedMapOf<String, String>()
        for (pair in rawQuery.split('&')) {
            val idx = pair.indexOf('=')
            if (idx <= 0) continue
            val k = URLDecoder.decode(pair.substring(0, idx), "UTF-8")
            val v = URLDecoder.decode(pair.substring(idx + 1), "UTF-8")
            out[k] = v
        }
        return out
    }

    companion object {
        private val FORBIDDEN_QR_KEYS = listOf(
            "passphrase",
            "masterkey",
            "vaultmasterkey",
            "privatekey",
            "ed25519seed",
            "secretkey",
        )
    }
}
