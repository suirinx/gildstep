package io.github.suirinx.gildstep.sync.operations

import android.content.ContentValues
import androidx.core.database.sqlite.transaction
import io.github.suirinx.gildstep.data.database.CorruptionRecoveryGuard
import io.github.suirinx.gildstep.data.database.GildstepLedgerDbHelper
import io.github.suirinx.gildstep.model.SyncConflictRecord
import io.github.suirinx.gildstep.model.SyncCursorRecord
import io.github.suirinx.gildstep.model.TrustedDeviceRecord
import io.github.suirinx.gildstep.sync.protocol.SyncCrypto
import io.github.suirinx.gildstep.sync.protocol.VaultKeyManager
import java.time.Instant
import java.util.UUID
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.builtins.MapSerializer
import kotlinx.serialization.builtins.serializer
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject

@Serializable
data class ActorSeqRange(
    val actorId: String,
    val actorEpoch: Int,
    val fromSeq: Long,
    val toSeq: Long,
)

@Serializable
data class SyncCheckpointRecord(
    val checkpointId: String,
    val ledgerId: String,
    val keyEpoch: Int,
    val versionVector: Map<String, Long>,
    val operationCount: Int,
    val coveredChunkRefs: List<String>,
    val packetSha256: String,
    val byteLength: Int,
    val remoteObjectRef: String? = null,
    val createdAt: String,
)

@Serializable
data class FullHistoryCheckpointPayload(
    val checkpointId: String,
    val ledgerId: String,
    val keyEpoch: Int,
    val rulesVersion: Int = 1,
    val versionVector: Map<String, Long>,
    val appliedOperationIds: List<String>,
    val operations: List<WireLedgerOperation>,
    val protocolVersion: Int = 1,
    val coveredChunkRefs: List<String> = emptyList(),
    val createdAtUtc: String = "",
)

/**
 * Operation Log v1 persistence store backed by `gildstep_ledger.db`:
 * - Stores/reads immutable signed `ledger_operations`
 * - Computes contiguous version vectors & `ActorSeqRange` diffs
 * - Enforces 5-state cursor persistence with strict gap protection (`101+103 -> applied_seq stays 101`)
 * - Builds and restores full-history compacted `GSOP1` checkpoints
 * - Tracks `sync_checkpoint_acks` for ACK-gated remote pruning
 */
class OperationStore(
    private val dbHelper: GildstepLedgerDbHelper,
    private val recoveryGuard: CorruptionRecoveryGuard,
) {
    private val json = Json {
        encodeDefaults = true
        ignoreUnknownKeys = true
    }

    /**
     * Executes [block] inside a single atomic SQLite WAL transaction so operation status updates,
     * conflict records, 5-state cursors, and materialized ledger projections commit or roll back
     * together atomically (P0 #6).
     */
    fun <T> runInTransaction(block: () -> T): T {
        recoveryGuard.ensureWritable()
        val db = dbHelper.writableDatabase
        db.beginTransaction()
        return try {
            val result = block()
            db.setTransactionSuccessful()
            result
        } finally {
            db.endTransaction()
        }
    }

    fun getOperationHashById(operationId: String): String? =
        dbHelper.readableDatabase.rawQuery(
            "SELECT operation_hash FROM ledger_operations WHERE operation_id = ?",
            arrayOf(operationId),
        ).use { c ->
            if (c.moveToFirst()) c.getString(0) else null
        }

    fun insertOperationIfAbsent(
        op: WireLedgerOperation,
        applyStatus: String = "pending",
        quarantineConflictId: String? = null,
    ): Boolean {
        recoveryGuard.ensureWritable()
        val existingHash = getOperationHashById(op.operationId)
        if (existingHash != null) return false

        val cv = ContentValues().apply {
            put("operation_id", op.operationId)
            put("protocol_version", op.protocolVersion)
            put("ledger_id", op.ledgerId)
            put("key_epoch", op.keyEpoch)
            put("actor_id", op.actorId)
            put("actor_epoch", op.actorEpoch)
            put("actor_seq", op.actorSequence)
            put("dependencies_json", json.encodeToString(MapSerializer(String.serializer(), Long.serializer()), op.dependencies))
            put("hlc", op.hlc)
            put("batch_id", op.batchId)
            put("batch_size", op.batchSize)
            put("batch_index", op.batchIndex)
            put("base_version", op.baseVersion)
            put("business_date", op.businessDate)
            put("intraday_sequence", op.intradaySequence)
            put("rules_version", op.rulesVersion)
            put("op_type", op.opType)
            put("entity_type", op.entityType)
            put("entity_id", op.entityId)
            put("payload_json", op.payload.toString())
            put("recorded_at_utc", op.recordedAtUtc)
            put("previous_hash", op.previousHash)
            put("operation_hash", op.operationHash)
            put("actor_signature_b64", op.actorSignatureB64)
            put("apply_status", applyStatus)
            put("quarantine_conflict_id", quarantineConflictId)
        }
        return dbHelper.writableDatabase.insertOrThrow("ledger_operations", null, cv) > 0L
    }

    fun updateOperationApplyStatus(
        operationId: String,
        applyStatus: String,
        quarantineConflictId: String? = null,
    ) {
        recoveryGuard.ensureWritable()
        val cv = ContentValues().apply {
            put("apply_status", applyStatus)
            put("quarantine_conflict_id", quarantineConflictId)
        }
        dbHelper.writableDatabase.update(
            "ledger_operations",
            cv,
            "operation_id = ?",
            arrayOf(operationId),
        )
    }

    fun listAllOperations(): List<WireLedgerOperation> {
        val out = mutableListOf<WireLedgerOperation>()
        dbHelper.readableDatabase.rawQuery(
            """
            SELECT operation_id, protocol_version, ledger_id, key_epoch, actor_id, actor_epoch, actor_seq,
                   dependencies_json, hlc, batch_id, batch_size, batch_index, base_version, business_date,
                   intraday_sequence, rules_version, op_type, entity_type, entity_id, payload_json,
                   recorded_at_utc, previous_hash, operation_hash, actor_signature_b64
            FROM ledger_operations
            ORDER BY business_date ASC, actor_id ASC, actor_epoch ASC, actor_seq ASC
            """.trimIndent(),
            null,
        ).use { c ->
            while (c.moveToNext()) {
                val deps = runCatching {
                    json.decodeFromString(MapSerializer(String.serializer(), Long.serializer()), c.getString(7))
                }.getOrDefault(emptyMap())
                val payloadObj: JsonObject = runCatching {
                    json.parseToJsonElement(c.getString(19)).jsonObject
                }.getOrDefault(JsonObject(emptyMap()))
                out += WireLedgerOperation(
                    operationId = c.getString(0),
                    protocolVersion = c.getInt(1),
                    ledgerId = c.getString(2),
                    keyEpoch = c.getInt(3),
                    actorId = c.getString(4),
                    actorEpoch = c.getInt(5),
                    actorSequence = c.getLong(6),
                    dependencies = deps,
                    hlc = c.getString(8),
                    batchId = if (c.isNull(9)) null else c.getString(9),
                    batchSize = if (c.isNull(10)) null else c.getInt(10),
                    batchIndex = if (c.isNull(11)) null else c.getInt(11),
                    baseVersion = if (c.isNull(12)) null else c.getString(12),
                    businessDate = c.getString(13),
                    intradaySequence = if (c.isNull(14)) null else c.getInt(14),
                    rulesVersion = c.getInt(15),
                    opType = c.getString(16),
                    entityType = c.getString(17),
                    entityId = c.getString(18),
                    payload = payloadObj,
                    recordedAtUtc = c.getString(20),
                    previousHash = c.getString(21),
                    operationHash = c.getString(22),
                    actorSignatureB64 = c.getString(23),
                )
            }
        }
        return out
    }

    fun listOperationsByRanges(ranges: List<ActorSeqRange>): List<WireLedgerOperation> {
        if (ranges.isEmpty()) return emptyList()
        val all = listAllOperations()
        return all.filter { op ->
            ranges.any { r ->
                op.actorId == r.actorId &&
                    op.actorEpoch == r.actorEpoch &&
                    op.actorSequence in r.fromSeq..r.toSeq
            }
        }
    }

    /**
     * Computes the contiguous applied version vector `"actorId:actorEpoch" -> contiguousMaxSeq`.
     * Strict gap protection: if actor has seqs `[1, 2, 4]` (missing `3`), returns `2` so seq `3` is never skipped!
     */
    fun computeContiguousVersionVector(onlyApplied: Boolean = true): Map<String, Long> {
        val whereClause = if (onlyApplied) "WHERE apply_status IN ('applied', 'quarantined')" else ""
        val seqsByActor = linkedMapOf<String, MutableList<Long>>()
        dbHelper.readableDatabase.rawQuery(
            "SELECT actor_id, actor_epoch, actor_seq FROM ledger_operations $whereClause ORDER BY actor_seq ASC",
            null,
        ).use { c ->
            while (c.moveToNext()) {
                val key = "${c.getString(0)}:${c.getInt(1)}"
                seqsByActor.getOrPut(key) { mutableListOf() }.add(c.getLong(2))
            }
        }
        val out = linkedMapOf<String, Long>()
        for ((key, seqs) in seqsByActor) {
            var contiguous = 0L
            for (s in seqs.sorted()) {
                if (s == contiguous + 1L) {
                    contiguous = s
                } else if (s > contiguous + 1L) {
                    break
                }
            }
            if (contiguous > 0L) {
                out[key] = contiguous
            }
        }
        return out
    }

    /**
     * Computes contiguous applied seq + max received/validated seq + pending count for a specific actor.
     */
    fun computeFiveStateCursorMetrics(actorId: String, actorEpoch: Int): FiveStateActorMetrics {
        val appliedOrQuarantined = mutableListOf<Long>()
        var maxReceived = 0L
        var maxValidated = 0L
        var pendingCount = 0

        dbHelper.readableDatabase.rawQuery(
            "SELECT actor_seq, apply_status FROM ledger_operations WHERE actor_id = ? AND actor_epoch = ? ORDER BY actor_seq ASC",
            arrayOf(actorId, actorEpoch.toString()),
        ).use { c ->
            while (c.moveToNext()) {
                val seq = c.getLong(0)
                val status = c.getString(1)
                if (seq > maxReceived) maxReceived = seq
                if (status != "rejected" && seq > maxValidated) maxValidated = seq
                if (status == "applied" || status == "quarantined") {
                    appliedOrQuarantined += seq
                } else if (status == "pending") {
                    pendingCount += 1
                }
            }
        }
        var contiguousApplied = 0L
        for (s in appliedOrQuarantined) {
            if (s == contiguousApplied + 1L) {
                contiguousApplied = s
            } else if (s > contiguousApplied + 1L) {
                break
            }
        }
        return FiveStateActorMetrics(
            receivedSeq = maxReceived,
            validatedSeq = maxValidated,
            appliedSeq = contiguousApplied,
            pendingCount = pendingCount,
        )
    }

    fun upsertCursor(cursor: SyncCursorRecord) {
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
        dbHelper.writableDatabase.insertWithOnConflict(
            "sync_cursors",
            null,
            cv,
            android.database.sqlite.SQLiteDatabase.CONFLICT_REPLACE,
        )
    }

    fun getCursor(transportId: String, remoteActorId: String, remoteActorEpoch: Int = 1): SyncCursorRecord? =
        dbHelper.readableDatabase.rawQuery(
            """
            SELECT transport_id, remote_actor_id, remote_actor_epoch, received_seq, validated_seq,
                   applied_seq, pending_count, acknowledged_seq, remote_change_token,
                   last_checkpoint_id, last_checkpoint_acked_at, updated_at
            FROM sync_cursors
            WHERE transport_id = ? AND remote_actor_id = ? AND remote_actor_epoch = ?
            """.trimIndent(),
            arrayOf(transportId, remoteActorId, remoteActorEpoch.toString()),
        ).use { c ->
            if (!c.moveToFirst()) null else SyncCursorRecord(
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

    fun markOutboxAcked(operationIds: Collection<String>) {
        if (operationIds.isEmpty()) return
        recoveryGuard.ensureWritable()
        val db = dbHelper.writableDatabase
        val now = Instant.now().toString()
        db.transaction {
            for (opId in operationIds) {
                val cv = ContentValues().apply {
                    put("state", "acked")
                    put("updated_at", now)
                }
                db.update("sync_outbox", cv, "operation_id = ?", arrayOf(opId))
            }
        }
    }

    fun listQueuedOutboxOperationIds(): List<String> {
        val out = mutableListOf<String>()
        dbHelper.readableDatabase.rawQuery(
            "SELECT operation_id FROM sync_outbox WHERE state IN ('queued', 'failed') ORDER BY created_at ASC",
            null,
        ).use { c ->
            while (c.moveToNext()) out += c.getString(0)
        }
        return out
    }

    private fun deliveryVector(scope: String): Map<String, Long> =
        dbHelper.readableDatabase.rawQuery(
            "SELECT value_json FROM local_preferences WHERE key = ?", arrayOf(scope),
        ).use { c ->
            if (!c.moveToFirst()) emptyMap()
            else json.decodeFromString(MapSerializer(String.serializer(), Long.serializer()), c.getString(0))
        }

    /** The global outbox state cannot describe delivery to several distinct targets. */
    fun listUndelivered(scope: String, ledgerId: String, localDeviceId: String): List<WireLedgerOperation> {
        val delivered = deliveryVector(scope)
        val ids = mutableSetOf<String>()
        // Include locally generated v1 resolution events that did not have a matching outbox row.
        dbHelper.readableDatabase.rawQuery(
            """SELECT l.actor_id, l.actor_epoch, l.actor_seq, l.operation_id
               FROM ledger_operations l LEFT JOIN sync_outbox q ON l.operation_id = q.operation_id
               WHERE l.ledger_id = ? AND (q.operation_id IS NOT NULL OR
                     (l.actor_id = ? AND l.op_type = 'CONFLICT_RESOLVE'))""",
            arrayOf(ledgerId, localDeviceId),
        ).use { c ->
            while (c.moveToNext()) {
                val key = "${c.getString(0)}:${c.getInt(1)}"
                if (c.getLong(2) > (delivered[key] ?: 0L)) ids += c.getString(3)
            }
        }
        if (ids.isEmpty()) return emptyList()
        return listAllOperations().filter { it.operationId in ids }
            .sortedWith(compareBy({ it.actorId }, { it.actorEpoch }, { it.actorSequence }))
            .also { check(it.size == ids.size) { "Outbox operation missing" } }
    }

    fun hasDeliveryScope(scope: String): Boolean =
        dbHelper.readableDatabase.rawQuery(
            "SELECT 1 FROM local_preferences WHERE key = ?",
            arrayOf(scope),
        ).use { it.moveToFirst() }

    fun recordDeliveryVector(scope: String, vector: Map<String, Long>) = runInTransaction {
        val delivered = deliveryVector(scope).toMutableMap()
        for ((k, seq) in vector) {
            delivered[k] = maxOf(delivered[k] ?: 0L, seq)
        }
        dbHelper.writableDatabase.execSQL(
            "INSERT OR REPLACE INTO local_preferences(key, value_json, updated_at) VALUES (?, ?, ?)",
            arrayOf(scope, json.encodeToString(MapSerializer(String.serializer(), Long.serializer()), delivered), Instant.now().toString()),
        )
    }

    /**
     * Atomically updates both the per-destination delivery vector AND covered `sync_outbox` rows
     * in a single SQLite transaction so global and per-destination pending counts stay consistent.
     */
    fun recordDirectVectorAndAckOutbox(
        scope: String,
        ledgerId: String,
        vector: Map<String, Long>,
        explicitAckedOpIds: Collection<String> = emptyList(),
    ) = runInTransaction {
        val now = Instant.now().toString()
        val delivered = deliveryVector(scope).toMutableMap()
        for ((k, seq) in vector) {
            delivered[k] = maxOf(delivered[k] ?: 0L, seq)
        }
        val db = dbHelper.writableDatabase
        db.execSQL(
            "INSERT OR REPLACE INTO local_preferences(key, value_json, updated_at) VALUES (?, ?, ?)",
            arrayOf(scope, json.encodeToString(MapSerializer(String.serializer(), Long.serializer()), delivered), now),
        )
        val opIdsToAck = linkedSetOf<String>()
        opIdsToAck += explicitAckedOpIds
        db.rawQuery(
            """
            SELECT l.actor_id, l.actor_epoch, l.actor_seq, q.operation_id
            FROM sync_outbox q
            JOIN ledger_operations l ON l.operation_id = q.operation_id
            WHERE l.ledger_id = ? AND q.state IN ('queued', 'failed')
            """.trimIndent(),
            arrayOf(ledgerId),
        ).use { c ->
            while (c.moveToNext()) {
                val key = "${c.getString(0)}:${c.getInt(1)}"
                val seq = c.getLong(2)
                if (seq <= (delivered[key] ?: 0L)) {
                    opIdsToAck += c.getString(3)
                }
            }
        }
        if (opIdsToAck.isNotEmpty()) {
            markOutboxAcked(opIdsToAck)
        }
    }

    fun recordDelivery(scope: String, ops: List<WireLedgerOperation>) = runInTransaction {
        val delivered = deliveryVector(scope).toMutableMap()
        for (op in ops) {
            val key = "${op.actorId}:${op.actorEpoch}"
            delivered[key] = maxOf(delivered[key] ?: 0L, op.actorSequence)
        }
        dbHelper.writableDatabase.execSQL(
            "INSERT OR REPLACE INTO local_preferences(key, value_json, updated_at) VALUES (?, ?, ?)",
            arrayOf(scope, json.encodeToString(MapSerializer(String.serializer(), Long.serializer()), delivered), Instant.now().toString()),
        )
        markOutboxAcked(ops.map { it.operationId })
    }

    fun upsertConflict(conflict: SyncConflictRecord) {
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
        dbHelper.writableDatabase.insertWithOnConflict(
            "sync_conflicts",
            null,
            cv,
            android.database.sqlite.SQLiteDatabase.CONFLICT_REPLACE,
        )
    }

    fun listTrustedDevices(activeOnly: Boolean = false): List<TrustedDeviceRecord> {
        val sql = buildString {
            append(
                """
                SELECT device_id, ledger_id, display_name, platform, ed25519_public_key_b64,
                       x25519_public_key_b64, current_actor_epoch, min_key_epoch, max_key_epoch,
                       status, paired_at, last_seen_at, revoked_at
                FROM trusted_devices
                """.trimIndent(),
            )
            if (activeOnly) append(" WHERE status = 'active'")
            append(" ORDER BY paired_at ASC")
        }
        val out = mutableListOf<TrustedDeviceRecord>()
        dbHelper.readableDatabase.rawQuery(sql, null).use { c ->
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
        return out
    }

    fun registerTrustedDevice(record: TrustedDeviceRecord) {
        recoveryGuard.ensureWritable()
        val cv = ContentValues().apply {
            put("device_id", record.deviceId)
            put("ledger_id", record.ledgerId)
            put("display_name", record.displayName)
            put("platform", record.platform)
            put("ed25519_public_key_b64", record.ed25519PublicKeyB64)
            put("x25519_public_key_b64", record.x25519PublicKeyB64)
            put("current_actor_epoch", record.currentActorEpoch)
            put("min_key_epoch", record.minKeyEpoch)
            put("max_key_epoch", record.maxKeyEpoch)
            put("status", record.status)
            put("paired_at", record.pairedAt)
            put("last_seen_at", record.lastSeenAt)
            put("revoked_at", record.revokedAt)
        }
        dbHelper.writableDatabase.insertWithOnConflict(
            "trusted_devices",
            null,
            cv,
            android.database.sqlite.SQLiteDatabase.CONFLICT_REPLACE,
        )
    }

    fun markDevicesRevoked(
        revokedDeviceIds: Collection<String>,
        newKeyEpoch: Int,
        revocationSignatureB64: String,
    ) {
        if (revokedDeviceIds.isEmpty()) return
        recoveryGuard.ensureWritable()
        val now = Instant.now().toString()
        val db = dbHelper.writableDatabase
        db.transaction {
            for (devId in revokedDeviceIds) {
                val cv = ContentValues().apply {
                    put("status", "revoked")
                    put("max_key_epoch", newKeyEpoch)
                    put("revoked_at", now)
                    put("revocation_signature_b64", revocationSignatureB64)
                }
                db.update("trusted_devices", cv, "device_id = ?", arrayOf(devId))
            }
        }
    }

    fun saveWrappedKeyRingEntry(
        keyEpoch: Int,
        ledgerId: String,
        wrappedMasterKeyB64: String,
        wrapMechanism: String,
        masterKeyFingerprintSha256: String,
        rotatedByActorId: String? = null,
        isActive: Boolean = true,
    ) {
        recoveryGuard.ensureWritable()
        val db = dbHelper.writableDatabase
        db.transaction {
            if (isActive) {
                db.execSQL("UPDATE vault_key_ring SET is_active = 0")
            }
            val cv = ContentValues().apply {
                put("key_epoch", keyEpoch)
                put("ledger_id", ledgerId)
                put("wrapped_master_key_b64", wrappedMasterKeyB64)
                put("wrap_mechanism", wrapMechanism)
                put("key_fingerprint_sha256", masterKeyFingerprintSha256)
                put("created_at", Instant.now().toString())
                put("rotated_by_actor_id", rotatedByActorId)
                put("is_active", if (isActive) 1 else 0)
            }
            db.insertWithOnConflict("vault_key_ring", null, cv, android.database.sqlite.SQLiteDatabase.CONFLICT_REPLACE)
        }
    }

    /**
     * Builds a full-history compacted `GSOP1` checkpoint containing ALL operations (never discards
     * historical operations so full Point-in-Time replay, TWR/XIRR, and return calendar work on fresh devices!).
     */
    fun buildFullHistoryCheckpoint(
        ledgerId: String,
        keyManager: VaultKeyManager,
        coveredChunkRefs: List<String> = emptyList(),
    ): Pair<SyncCheckpointRecord, ByteArray> {
        val ops = listAllOperations()
        val vector = computeContiguousVersionVector(onlyApplied = true)
        val cpId = "ckpt-${UUID.randomUUID().toString().take(12)}"
        val payload = FullHistoryCheckpointPayload(
            checkpointId = cpId,
            ledgerId = ledgerId,
            keyEpoch = keyManager.activeKeyEpoch,
            rulesVersion = 1,
            versionVector = vector,
            appliedOperationIds = ops.map { it.operationId },
            operations = ops,
            coveredChunkRefs = coveredChunkRefs,
            createdAtUtc = Instant.now().toString(),
        )
        val plainBytes = json.encodeToString(FullHistoryCheckpointPayload.serializer(), payload).toByteArray(Charsets.UTF_8)
        val encoded = keyManager.encodePacket(kind = "checkpoint", plaintext = plainBytes, compression = "gzip")
        val rec = SyncCheckpointRecord(
            checkpointId = cpId,
            ledgerId = ledgerId,
            keyEpoch = keyManager.activeKeyEpoch,
            versionVector = vector,
            operationCount = ops.size,
            coveredChunkRefs = coveredChunkRefs,
            packetSha256 = encoded.packetSha256,
            byteLength = encoded.packet.size,
            createdAt = Instant.now().toString(),
        )
        saveCheckpointMetadata(rec)
        return rec to encoded.packet
    }

    fun saveCheckpointMetadata(rec: SyncCheckpointRecord) {
        recoveryGuard.ensureWritable()
        val cv = ContentValues().apply {
            put("checkpoint_id", rec.checkpointId)
            put("ledger_id", rec.ledgerId)
            put("key_epoch", rec.keyEpoch)
            put("version_vector_json", json.encodeToString(MapSerializer(String.serializer(), Long.serializer()), rec.versionVector))
            put("operation_count", rec.operationCount)
            put("covered_chunk_refs_json", json.encodeToString(ListSerializer(String.serializer()), rec.coveredChunkRefs))
            put("packet_sha256", rec.packetSha256)
            put("byte_length", rec.byteLength)
            put("remote_object_ref", rec.remoteObjectRef)
            put("created_at", rec.createdAt)
        }
        // REPLACE would cascade-delete prior peer acknowledgements.
        val db = dbHelper.writableDatabase
        val existing = db.rawQuery(
            "SELECT packet_sha256 FROM sync_checkpoints WHERE checkpoint_id = ?",
            arrayOf(rec.checkpointId),
        ).use { c -> if (c.moveToFirst()) c.getString(0) else null }
        check(existing == null || existing == rec.packetSha256) { "Conflicting checkpoint ID" }
        if (existing == null) {
            db.insertOrThrow("sync_checkpoints", null, cv)
        } else if (rec.remoteObjectRef != null) {
            db.update("sync_checkpoints", ContentValues().apply { put("remote_object_ref", rec.remoteObjectRef) },
                "checkpoint_id = ?", arrayOf(rec.checkpointId))
        }
    }

    fun recordCheckpointAck(checkpointId: String, deviceId: String) {
        recoveryGuard.ensureWritable()
        // An old peer may still advertise an unrelated or pruned checkpoint.
        if (!dbHelper.readableDatabase.rawQuery(
                """SELECT 1 FROM sync_checkpoints c JOIN trusted_devices d ON d.ledger_id = c.ledger_id
                   WHERE c.checkpoint_id = ? AND d.device_id = ? AND d.status = 'active'""",
                arrayOf(checkpointId, deviceId),
            ).use { it.moveToFirst() }
        ) return
        val cv = ContentValues().apply {
            put("checkpoint_id", checkpointId)
            put("device_id", deviceId)
            put("acked_at", Instant.now().toString())
        }
        dbHelper.writableDatabase.insertWithOnConflict(
            "sync_checkpoint_acks",
            null,
            cv,
            android.database.sqlite.SQLiteDatabase.CONFLICT_REPLACE,
        ).also { check(it != -1L) { "Missing checkpoint acknowledgement" } }
    }

    /**
     * ACK-Gated Remote Pruning (Spec §5.3 & Task 12):
     * A remote chunk ref covered by [checkpointId] may ONLY be pruned once EVERY active non-revoked
     * trusted device has persisted an ACK for [checkpointId].
     */
    fun isCheckpointAckedByAllActiveDevices(checkpointId: String): Boolean {
        val activeDeviceIds = listTrustedDevices(activeOnly = true).map { it.deviceId }.toSet()
        if (activeDeviceIds.isEmpty()) return false
        val acked = mutableSetOf<String>()
        dbHelper.readableDatabase.rawQuery(
            "SELECT device_id FROM sync_checkpoint_acks WHERE checkpoint_id = ?",
            arrayOf(checkpointId),
        ).use { c ->
            while (c.moveToNext()) acked += c.getString(0)
        }
        return activeDeviceIds.all { it in acked }
    }

    fun getLatestCheckpoint(): SyncCheckpointRecord? =
        dbHelper.readableDatabase.rawQuery(
            """
            SELECT checkpoint_id, ledger_id, key_epoch, version_vector_json, operation_count,
                   covered_chunk_refs_json, packet_sha256, byte_length, remote_object_ref, created_at
            FROM sync_checkpoints
            ORDER BY created_at DESC LIMIT 1
            """.trimIndent(),
            null,
        ).use { c ->
            if (!c.moveToFirst()) null else SyncCheckpointRecord(
                checkpointId = c.getString(0),
                ledgerId = c.getString(1),
                keyEpoch = c.getInt(2),
                versionVector = runCatching {
                    json.decodeFromString(MapSerializer(String.serializer(), Long.serializer()), c.getString(3))
                }.getOrDefault(emptyMap()),
                operationCount = c.getInt(4),
                coveredChunkRefs = runCatching {
                    json.decodeFromString(ListSerializer(String.serializer()), c.getString(5))
                }.getOrDefault(emptyList()),
                packetSha256 = c.getString(6),
                byteLength = c.getInt(7),
                remoteObjectRef = if (c.isNull(8)) null else c.getString(8),
                createdAt = c.getString(9),
            )
        }

    fun recordInboxObjectSeen(transportId: String, remoteObjectRef: String, packetHash: String): Boolean {
        recoveryGuard.ensureWritable()
        if (isInboxObjectAlreadySeen(transportId, remoteObjectRef)) return false
        val now = Instant.now().toString()
        val cv = ContentValues().apply {
            put("id", "inb-${UUID.randomUUID().toString().take(12)}")
            put("transport_id", transportId)
            put("remote_object_ref", remoteObjectRef)
            put("packet_hash", packetHash)
            put("processing_state", "applied")
            put("received_at", now)
            put("updated_at", now)
        }
        return dbHelper.writableDatabase.replaceOrThrow("sync_inbox", null, cv) > 0L
    }

    fun isInboxObjectAlreadySeen(transportId: String, remoteObjectRef: String): Boolean =
        dbHelper.readableDatabase.rawQuery(
            "SELECT 1 FROM sync_inbox WHERE transport_id = ? AND remote_object_ref = ? AND processing_state = 'applied'",
            arrayOf(transportId, remoteObjectRef),
        ).use { it.moveToFirst() }
}

data class FiveStateActorMetrics(
    val receivedSeq: Long,
    val validatedSeq: Long,
    val appliedSeq: Long,
    val pendingCount: Int,
)
