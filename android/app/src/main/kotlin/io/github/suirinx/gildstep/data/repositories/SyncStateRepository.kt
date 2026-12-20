package io.github.suirinx.gildstep.data.repositories

import android.content.ContentValues
import android.database.sqlite.SQLiteDatabase
import androidx.core.database.sqlite.transaction
import io.github.suirinx.gildstep.data.database.CorruptionRecoveryGuard
import io.github.suirinx.gildstep.data.database.GildstepLedgerDbHelper
import io.github.suirinx.gildstep.model.SyncConflictRecord
import io.github.suirinx.gildstep.model.SyncCursorRecord
import io.github.suirinx.gildstep.model.SyncTransportConfigRecord
import io.github.suirinx.gildstep.model.TrustedDeviceRecord
import io.github.suirinx.gildstep.sync.DirectPeerTargetValidator
import io.github.suirinx.gildstep.sync.NetworkPolicies
import io.github.suirinx.gildstep.sync.merge.keepsBoth
import io.github.suirinx.gildstep.sync.operations.stringField
import io.github.suirinx.gildstep.sync.protocol.SyncCrypto
import java.time.Instant
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

/**
 * Typed repository for Operation Log v1 sync tables:
 * `sync_outbox`, `sync_inbox`, 5-state `sync_cursors`, bucket-scoped `sync_conflicts`,
 * `trusted_devices`, `vault_key_ring`, and `sync_transport_configs`.
 */
class SyncStateRepository(
    private val dbHelper: GildstepLedgerDbHelper,
    private val recoveryGuard: CorruptionRecoveryGuard,
    private val onMutated: () -> Unit = {},
) {
    suspend fun countPendingOutbox(): Int = withContext(Dispatchers.IO) {
        dbHelper.readableDatabase.rawQuery(
            "SELECT COUNT(*) FROM sync_outbox WHERE state IN ('queued', 'failed')",
            null,
        ).use { c -> if (c.moveToFirst()) c.getInt(0) else 0 }
    }

    suspend fun upsertCursor(cursor: SyncCursorRecord) = withContext(Dispatchers.IO) {
        recoveryGuard.ensureWritable()
        val cv = ContentValues().apply {
            put("transport_id", cursor.transportId)
            put("remote_actor_id", cursor.remoteActorId)
            put("remote_actor_epoch", cursor.remoteActorEpoch)
            put("received_seq", cursor.receivedSeq)
            put("validated_seq", cursor.validatedSeq)
            put("applied_seq", cursor.appliedSeq)
            put("pending_count", cursor.pendingCount)
            put("acknowledged_seq", cursor.acknowledgedSeq)
            put("remote_change_token", cursor.remoteChangeToken)
            put("last_checkpoint_id", cursor.lastCheckpointId)
            put("last_checkpoint_acked_at", cursor.lastCheckpointAckedAt)
            put("updated_at", cursor.updatedAt)
        }
        dbHelper.writableDatabase.insertWithOnConflict("sync_cursors", null, cv, SQLiteDatabase.CONFLICT_REPLACE)
        onMutated()
    }

    suspend fun listCursors(): List<SyncCursorRecord> = withContext(Dispatchers.IO) {
        val out = mutableListOf<SyncCursorRecord>()
        dbHelper.readableDatabase.rawQuery(
            "SELECT transport_id, remote_actor_id, remote_actor_epoch, received_seq, validated_seq, applied_seq, pending_count, acknowledged_seq, remote_change_token, last_checkpoint_id, last_checkpoint_acked_at, updated_at FROM sync_cursors",
            null,
        ).use { c ->
            while (c.moveToNext()) {
                out += SyncCursorRecord(
                    transportId = c.getString(0),
                    remoteActorId = c.getString(1),
                    remoteActorEpoch = c.getInt(2),
                    receivedSeq = c.getLong(3),
                    validatedSeq = c.getLong(4),
                    appliedSeq = c.getLong(5),
                    pendingCount = c.getInt(6),
                    acknowledgedSeq = c.getLong(7),
                    remoteChangeToken = if (c.isNull(8)) null else c.getString(8),
                    lastCheckpointId = if (c.isNull(9)) null else c.getString(9),
                    lastCheckpointAckedAt = if (c.isNull(10)) null else c.getString(10),
                    updatedAt = c.getString(11),
                )
            }
        }
        out
    }

    suspend fun upsertConflict(conflict: SyncConflictRecord) = withContext(Dispatchers.IO) {
        recoveryGuard.ensureWritable()
        val cv = ContentValues().apply {
            put("conflict_id", conflict.conflictId)
            put("conflict_kind", conflict.conflictKind)
            put("bucket_type", conflict.bucketType)
            put("bucket_key", conflict.bucketKey)
            put("entity_type", conflict.entityType)
            put("entity_id", conflict.entityId)
            put("account_id", conflict.accountId)
            put("instrument_id", conflict.instrumentId)
            put("currency", conflict.currency)
            put("baseline_op_id", conflict.baselineOpId)
            put("conflicting_op_ids_json", conflict.conflictingOpIdsJson)
            put("details_json", conflict.detailsJson)
            put("local_committed_impacted", if (conflict.localCommittedImpacted) 1 else 0)
            put("status", conflict.status)
            put("resolution_op_id", conflict.resolutionOpId)
            put("resolved_decision_json", conflict.resolvedDecisionJson)
            put("detected_at", conflict.detectedAt)
            put("resolved_at", conflict.resolvedAt)
        }
        dbHelper.writableDatabase.insertWithOnConflict("sync_conflicts", null, cv, SQLiteDatabase.CONFLICT_REPLACE)
        onMutated()
    }

    suspend fun countOpenConflicts(): Int = withContext(Dispatchers.IO) {
        dbHelper.readableDatabase.rawQuery(
            "SELECT COUNT(*) FROM sync_conflicts WHERE status IN ('open', 'escalated')",
            null,
        ).use { c -> if (c.moveToFirst()) c.getInt(0) else 0 }
    }

    suspend fun listOpenConflicts(): List<SyncConflictRecord> = withContext(Dispatchers.IO) {
        val out = mutableListOf<SyncConflictRecord>()
        dbHelper.readableDatabase.rawQuery(
            """
            SELECT conflict_id, conflict_kind, bucket_type, bucket_key, entity_type, entity_id,
                   account_id, instrument_id, currency, baseline_op_id, conflicting_op_ids_json,
                   details_json, local_committed_impacted, status, resolution_op_id,
                   resolved_decision_json, detected_at, resolved_at
            FROM sync_conflicts
            WHERE status IN ('open', 'escalated')
            ORDER BY detected_at DESC
            """.trimIndent(),
            null,
        ).use { c ->
            while (c.moveToNext()) {
                out += SyncConflictRecord(
                    conflictId = c.getString(0),
                    conflictKind = c.getString(1),
                    bucketType = c.getString(2),
                    bucketKey = c.getString(3),
                    entityType = if (c.isNull(4)) null else c.getString(4),
                    entityId = if (c.isNull(5)) null else c.getString(5),
                    accountId = if (c.isNull(6)) null else c.getString(6),
                    instrumentId = if (c.isNull(7)) null else c.getString(7),
                    currency = if (c.isNull(8)) null else c.getString(8),
                    baselineOpId = if (c.isNull(9)) null else c.getString(9),
                    conflictingOpIdsJson = c.getString(10),
                    detailsJson = c.getString(11),
                    localCommittedImpacted = c.getInt(12) == 1,
                    status = c.getString(13),
                    resolutionOpId = if (c.isNull(14)) null else c.getString(14),
                    resolvedDecisionJson = if (c.isNull(15)) null else c.getString(15),
                    detectedAt = c.getString(16),
                    resolvedAt = if (c.isNull(17)) null else c.getString(17),
                )
            }
        }
        out
    }

    suspend fun resolveConflict(conflictId: String, decisionJson: String, resolutionOpId: String) = withContext(Dispatchers.IO) {
        recoveryGuard.ensureWritable()
        val db = dbHelper.writableDatabase
        val broker = db.rawQuery(
            "SELECT 1 FROM sync_conflicts WHERE conflict_id = ? AND conflict_kind = 'broker_order_mismatch'",
            arrayOf(conflictId),
        ).use { it.moveToFirst() }
        val parsedObj = runCatching { Json.parseToJsonElement(decisionJson) as? JsonObject }.getOrNull()
        val rawChoice = (parsedObj?.stringField("choice") ?: parsedObj?.stringField("action"))?.trim()?.uppercase()
        if (broker) {
            val payload = parsedObj ?: throw IllegalArgumentException("BROKER_CONFLICT_INVALID_DECISION")
            check(!payload.keepsBoth()) { "BROKER_CONFLICT_KEEP_BOTH_FORBIDDEN" }
            if (rawChoice != "KEEP_LOCAL" && rawChoice != "KEEP_REMOTE") {
                throw IllegalArgumentException("BROKER_CONFLICT_SINGLE_WINNER_REQUIRED")
            }
        } else if (!rawChoice.isNullOrEmpty() && rawChoice !in VALID_CONFLICT_CHOICES) {
            throw IllegalArgumentException("INVALID_CONFLICT_CHOICE:$rawChoice")
        }
        val choice = if (broker) rawChoice else null
        if (choice == "KEEP_LOCAL" || choice == "KEEP_REMOTE") {
            // The application constructs its ledger repository lazily on the first ledger notification.
            if (dbHelper.projectBrokerResolutionInTx == null) onMutated()
            val project = checkNotNull(dbHelper.projectBrokerResolutionInTx)
            db.transaction {
                db.execSQL(
                    "UPDATE staged_broker_decisions SET apply_status = 'pending' WHERE operation_id = ? AND entity_id = ?",
                    arrayOf(resolutionOpId, conflictId),
                )
                db.execSQL(
                    "INSERT INTO ledger_operations SELECT * FROM staged_broker_decisions WHERE operation_id = ? AND entity_id = ?",
                    arrayOf(resolutionOpId, conflictId),
                )
                project(conflictId, resolutionOpId)
                db.delete("staged_broker_decisions", "operation_id = ?", arrayOf(resolutionOpId))
            }
            onMutated()
            return@withContext
        }
        val now = Instant.now().toString()
        val cv = ContentValues().apply {
            put("status", "resolved")
            put("resolution_op_id", resolutionOpId)
            put("resolved_decision_json", decisionJson)
            put("resolved_at", now)
        }
        dbHelper.writableDatabase.update("sync_conflicts", cv, "conflict_id = ?", arrayOf(conflictId))
        onMutated()
    }

    companion object {
        private val VALID_CONFLICT_CHOICES = setOf("KEEP_LOCAL", "KEEP_REMOTE", "KEEP_BOTH", "RECONCILE_SNAPSHOT")
        private val configJsonParser = Json { ignoreUnknownKeys = true }

        private fun normalizeHttpEndpoint(raw: String): String {
            val trimmed = DirectPeerTargetValidator.normalizeEndpoint(raw)
            if (trimmed.isBlank()) return ""
            return trimmed.toHttpUrlOrNull()?.toString()?.trimEnd('/') ?: trimmed
        }

        fun directTargetScopeKey(
            transportId: String,
            endpointUrl: String,
            serverDeviceId: String?,
            peerEd25519PubB64: String?,
        ): String {
            val ep = normalizeHttpEndpoint(endpointUrl)
            val devId = serverDeviceId?.trim().orEmpty()
            val pub = peerEd25519PubB64?.trim().orEmpty()
            return "target.$transportId." + SyncCrypto.sha256Hex(
                "$transportId|$ep|$devId|$pub".toByteArray(Charsets.UTF_8),
            )
        }

        fun webDavTargetScopeKey(credentialBindingKey: String): String =
            "target.webdav." + SyncCrypto.sha256Hex(
                "webdav|${credentialBindingKey.trim()}".toByteArray(Charsets.UTF_8),
            )

        fun safTargetScopeKey(treeUriOrPath: String): String =
            "target.folder_saf." + SyncCrypto.sha256Hex(
                "folder_saf|${treeUriOrPath.trim()}".toByteArray(Charsets.UTF_8),
            )

        fun s3TargetScopeKey(endpointUrl: String, bucket: String, prefix: String, addressingStyle: String): String =
            "target.s3_compatible." + SyncCrypto.sha256Hex(
                "s3_compatible|${endpointUrl.trim().trimEnd('/')}|${bucket.trim()}|${prefix.trim().trim('/')}|${addressingStyle.trim().lowercase()}"
                    .toByteArray(Charsets.UTF_8),
            )

        fun genericTargetScopeKey(transportId: String, scope: String): String =
            "target.$transportId." + SyncCrypto.sha256Hex(
                "$transportId|${scope.trim()}".toByteArray(Charsets.UTF_8),
            )

        fun computeConfigTargetScopeKey(transportId: String, rawConfigJson: String): String? {
            val obj = runCatching { configJsonParser.parseToJsonElement(rawConfigJson) as? JsonObject }.getOrNull()
                ?: return null
            when (transportId) {
                "lan", "tailscale" -> {
                    val ep = obj["endpointUrl"]?.jsonPrimitive?.content?.trim().orEmpty()
                    val devId = obj["serverDeviceId"]?.jsonPrimitive?.content?.trim().orEmpty()
                    val pub = obj["peerEd25519PubB64"]?.jsonPrimitive?.content?.trim().orEmpty()
                    if (ep.isNotBlank() || devId.isNotBlank() || pub.isNotBlank()) {
                        return directTargetScopeKey(transportId, ep, devId, pub)
                    }
                }
                "webdav" -> {
                    val explicitBinding = obj["credentialBindingKey"]?.jsonPrimitive?.content?.trim().orEmpty()
                    if (explicitBinding.isNotBlank()) {
                        return webDavTargetScopeKey(explicitBinding)
                    }
                    val baseUrl = (obj["baseUrl"] ?: obj["url"])?.jsonPrimitive?.content?.trim().orEmpty()
                    val username = obj["username"]?.jsonPrimitive?.content?.trim().orEmpty()
                    if (baseUrl.isNotBlank() && username.isNotBlank()) {
                        val computed = runCatching {
                            NetworkPolicies.computeWebDavCredentialBindingKey(baseUrl, username)
                        }.getOrNull()
                        if (!computed.isNullOrBlank()) return webDavTargetScopeKey(computed)
                    }
                }
                "folder_saf" -> {
                    val tree = (obj["treeUri"] ?: obj["localPath"])?.jsonPrimitive?.content?.trim().orEmpty()
                    if (tree.isNotBlank()) return safTargetScopeKey(tree)
                }
                "s3_compatible" -> {
                    val ep = obj["endpointUrl"]?.jsonPrimitive?.content?.trim().orEmpty()
                    val bucket = obj["bucket"]?.jsonPrimitive?.content?.trim().orEmpty()
                    val prefix = obj["prefix"]?.jsonPrimitive?.content?.trim().orEmpty()
                    val style = obj["addressingStyle"]?.jsonPrimitive?.content?.trim().orEmpty().ifEmpty { "path" }
                    if (ep.isNotBlank() && bucket.isNotBlank()) {
                        return s3TargetScopeKey(ep, bucket, prefix, style)
                    }
                }
            }
            val explicitScope = obj["targetScopeKey"]?.jsonPrimitive?.content?.trim().orEmpty()
            if (explicitScope.isNotBlank()) return explicitScope
            if (transportId == "google_drive") {
                val driveScope = (obj["vaultFolderId"] ?: obj["opaqueVaultId"] ?: obj["clientId"])
                    ?.jsonPrimitive?.content?.trim().orEmpty()
                if (driveScope.isNotBlank()) return genericTargetScopeKey(transportId, driveScope)
            }
            return null
        }
    }

    suspend fun upsertTrustedDevice(device: TrustedDeviceRecord) = withContext(Dispatchers.IO) {
        recoveryGuard.ensureWritable()
        val cv = ContentValues().apply {
            put("device_id", device.deviceId)
            put("ledger_id", device.ledgerId)
            put("display_name", device.displayName)
            put("platform", device.platform)
            put("ed25519_public_key_b64", device.ed25519PublicKeyB64)
            put("x25519_public_key_b64", device.x25519PublicKeyB64)
            put("current_actor_epoch", device.currentActorEpoch)
            put("min_key_epoch", device.minKeyEpoch)
            put("max_key_epoch", device.maxKeyEpoch)
            put("status", device.status)
            put("paired_at", device.pairedAt)
            put("last_seen_at", device.lastSeenAt)
            put("revoked_at", device.revokedAt)
        }
        dbHelper.writableDatabase.insertWithOnConflict("trusted_devices", null, cv, SQLiteDatabase.CONFLICT_REPLACE)
        onMutated()
    }

    suspend fun listTrustedDevices(): List<TrustedDeviceRecord> = withContext(Dispatchers.IO) {
        val out = mutableListOf<TrustedDeviceRecord>()
        dbHelper.readableDatabase.rawQuery(
            "SELECT device_id, ledger_id, display_name, platform, ed25519_public_key_b64, x25519_public_key_b64, current_actor_epoch, min_key_epoch, max_key_epoch, status, paired_at, last_seen_at, revoked_at FROM trusted_devices ORDER BY paired_at DESC",
            null,
        ).use { c ->
            while (c.moveToNext()) {
                out += TrustedDeviceRecord(
                    deviceId = c.getString(0),
                    ledgerId = c.getString(1),
                    displayName = c.getString(2),
                    platform = c.getString(3),
                    ed25519PublicKeyB64 = c.getString(4),
                    x25519PublicKeyB64 = c.getString(5),
                    currentActorEpoch = c.getInt(6),
                    minKeyEpoch = c.getInt(7),
                    maxKeyEpoch = c.getInt(8),
                    status = c.getString(9),
                    pairedAt = c.getString(10),
                    lastSeenAt = if (c.isNull(11)) null else c.getString(11),
                    revokedAt = if (c.isNull(12)) null else c.getString(12),
                )
            }
        }
        out
    }

    suspend fun upsertTransportConfig(config: SyncTransportConfigRecord) = withContext(Dispatchers.IO) {
        recoveryGuard.ensureWritable()
        val db = dbHelper.writableDatabase
        db.transaction {
            var effectiveLastSyncAt = config.lastSyncAt
            var effectiveLastStatus = config.lastStatus
            var effectiveLastErrorCode = config.lastErrorCode

            val newTargetScope = computeConfigTargetScopeKey(config.transportId, config.configJson)
            if (newTargetScope != null) {
                db.rawQuery(
                    "SELECT config_json, last_sync_at, last_status, last_error_code FROM sync_transport_configs WHERE transport_id = ?",
                    arrayOf(config.transportId),
                ).use { c ->
                    if (c.moveToFirst()) {
                        val oldConfigJson = if (c.isNull(0)) "" else c.getString(0)
                        val oldLastSyncAt = if (c.isNull(1)) null else c.getString(1)
                        val oldLastStatus = if (c.isNull(2)) null else c.getString(2)
                        val oldLastErrorCode = if (c.isNull(3)) null else c.getString(3)
                        val oldTargetScope = computeConfigTargetScopeKey(config.transportId, oldConfigJson)
                        // P2 #12: When reconfiguring to a different target, never silently carry over
                        // the previous target's stale status/error/sync timestamp.
                        if (oldTargetScope != null && oldTargetScope != newTargetScope &&
                            config.lastSyncAt == oldLastSyncAt &&
                            config.lastStatus == oldLastStatus &&
                            config.lastErrorCode == oldLastErrorCode &&
                            (oldLastStatus == "error" || oldLastStatus == "ok" || oldLastErrorCode != null || oldLastSyncAt != null)
                        ) {
                            effectiveLastSyncAt = null
                            effectiveLastStatus = "idle"
                            effectiveLastErrorCode = null
                        }
                    }
                }
            }

            val cv = ContentValues().apply {
                put("transport_id", config.transportId)
                put("enabled", if (config.enabled) 1 else 0)
                put("config_json", config.configJson)
                put("last_sync_at", effectiveLastSyncAt)
                put("last_status", effectiveLastStatus)
                put("last_error_code", effectiveLastErrorCode)
                put("updated_at", config.updatedAt)
            }
            db.insertWithOnConflict("sync_transport_configs", null, cv, SQLiteDatabase.CONFLICT_REPLACE)
        }
        onMutated()
    }

    /**
     * P2 #12: A late sync completion or queued failure must NEVER overwrite a newly changed endpoint/target
     * or enable auto-sync. When [expectedTargetScopeKey] is supplied and the stored row's target fingerprint
     * differs, the stale status update is safely discarded.
     */
    suspend fun recordTransportStatus(
        transportId: String,
        success: Boolean,
        errorCode: String?,
        timestampUtc: String,
        expectedTargetScopeKey: String? = null,
    ): Boolean = withContext(Dispatchers.IO) {
        recoveryGuard.ensureWritable()
        val db = dbHelper.writableDatabase
        var updated = false
        db.transaction {
            var rowExists = false
            var existingStatus: String? = null
            var existingConfigJson: String? = null
            db.rawQuery(
                "SELECT last_status, config_json FROM sync_transport_configs WHERE transport_id = ?",
                arrayOf(transportId),
            ).use { c ->
                if (c.moveToFirst()) {
                    rowExists = true
                    existingStatus = if (c.isNull(0)) null else c.getString(0)
                    existingConfigJson = if (c.isNull(1)) null else c.getString(1)
                }
            }

            if (rowExists && expectedTargetScopeKey != null) {
                val currentTargetScopeKey = computeConfigTargetScopeKey(transportId, existingConfigJson.orEmpty())
                if (currentTargetScopeKey != null && currentTargetScopeKey != expectedTargetScopeKey) {
                    return@transaction
                }
            }

            val values = ContentValues().apply {
                if (success) {
                    put("last_sync_at", timestampUtc)
                } else if (existingStatus == "paired") {
                    // Atomically clear legacy pairing-only timestamp when first sync fails,
                    // while preserving genuine prior-sync timestamps if a subsequent sync fails.
                    putNull("last_sync_at")
                }
                put("last_status", if (success) "ok" else "error")
                put("last_error_code", errorCode)
                put("updated_at", timestampUtc)
            }
            if (rowExists) {
                updated = db.update("sync_transport_configs", values, "transport_id = ?", arrayOf(transportId)) > 0
            } else {
                values.put("transport_id", transportId)
                if (expectedTargetScopeKey != null) {
                    values.put(
                        "config_json",
                        buildJsonObject { put("targetScopeKey", JsonPrimitive(expectedTargetScopeKey)) }.toString(),
                    )
                }
                updated = db.insertWithOnConflict("sync_transport_configs", null, values, SQLiteDatabase.CONFLICT_IGNORE) != -1L
            }
        }
        if (updated) {
            onMutated()
        }
        updated
    }

    suspend fun listTransportConfigs(): List<SyncTransportConfigRecord> = withContext(Dispatchers.IO) {
        val out = mutableListOf<SyncTransportConfigRecord>()
        dbHelper.readableDatabase.rawQuery(
            "SELECT transport_id, enabled, config_json, last_sync_at, last_status, last_error_code, updated_at FROM sync_transport_configs",
            null,
        ).use { c ->
            while (c.moveToNext()) {
                out += SyncTransportConfigRecord(
                    transportId = c.getString(0),
                    enabled = c.getInt(1) == 1,
                    configJson = c.getString(2),
                    lastSyncAt = if (c.isNull(3)) null else c.getString(3),
                    lastStatus = c.getString(4),
                    lastErrorCode = if (c.isNull(5)) null else c.getString(5),
                    updatedAt = c.getString(6),
                )
            }
        }
        out
    }
}
