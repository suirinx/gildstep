package io.github.suirinx.gildstep.sync

import io.github.suirinx.gildstep.data.database.CorruptionRecoveryGuard
import io.github.suirinx.gildstep.data.repositories.SyncStateRepository
import io.github.suirinx.gildstep.model.SyncCursorRecord
import io.github.suirinx.gildstep.model.SyncTransportConfigRecord
import io.github.suirinx.gildstep.security.DeviceLockManager
import io.github.suirinx.gildstep.sync.merge.MergeEngine
import io.github.suirinx.gildstep.sync.operations.FullHistoryCheckpointPayload
import io.github.suirinx.gildstep.sync.operations.OperationStore
import io.github.suirinx.gildstep.sync.operations.WireLedgerOperation
import io.github.suirinx.gildstep.sync.protocol.DeviceIdentityKeys
import io.github.suirinx.gildstep.sync.protocol.EpochRotationBundle
import io.github.suirinx.gildstep.sync.protocol.SyncCrypto
import io.github.suirinx.gildstep.sync.protocol.VaultKeyManager
import io.github.suirinx.gildstep.sync.transports.DirectHttpTransport
import io.github.suirinx.gildstep.sync.transports.EncryptedSyncObject
import io.github.suirinx.gildstep.sync.transports.RemoteObjectKind
import io.github.suirinx.gildstep.sync.transports.RemoteObjectRef
import io.github.suirinx.gildstep.sync.transports.SyncTransport
import io.github.suirinx.gildstep.sync.transports.SyncTransportErrorCode
import io.github.suirinx.gildstep.sync.transports.SyncTransportException
import io.github.suirinx.gildstep.sync.transports.SyncTransportHelpers
import io.github.suirinx.gildstep.sync.transports.TransportCursor
import java.time.Instant
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

@Serializable
private data class WireBatchPayload(
    val operations: List<WireLedgerOperation> = emptyList(),
)

@Serializable
private data class WireCheckpointAckPayload(
    val checkpointId: String,
    val deviceId: String,
    val ledgerId: String,
    val ackedAtUtc: String,
)

data class SyncRunSummary(
    val transportId: String,
    val succeeded: Boolean,
    val uploadedBatches: Int = 0,
    val uploadedOps: Int = 0,
    val downloadedObjects: Int = 0,
    val appliedOps: Int = 0,
    val pendingOps: Int = 0,
    val quarantinedConflicts: Int = 0,
    val prunedRemoteObjects: Int = 0,
    val errorCode: String? = null,
    val errorMessage: String? = null,
    val completedAtUtc: String = Instant.now().toString(),
)

/**
 * Single process-wide Sync Coordinator eliminating P0-03 foreground/WorkManager concurrency races:
 * - Guards ALL sync executions behind a single shared [Mutex] (also used by `SyncWorker`).
 * - Strictly Fail-Closed: aborts immediately if `CorruptionRecoveryGuard.isWriteBlocked` or
 *   `DeviceLockManager.state.value.syncAndOAuthLocked`.
 * - Supports BOTH direct 7-endpoint transports (`DirectHttpTransport` / `TailscaleTransport`) and
 *   object-store transports (`GoogleDriveTransport` / `WebDavTransport` / `SafFolderTransport`).
 * - Batches outbound operations into 64–256 KiB encrypted `GSOP1` `.bin` chunks.
 * - Enforces ACK-gated remote pruning: NEVER deletes remote op chunks until EVERY active
 *   `trusted_devices` row has persisted an ACK for the covering full-history checkpoint!
 */
class SyncCoordinator(
    private val ledgerId: String,
    private val operationStore: OperationStore,
    private val mergeEngine: MergeEngine,
    private val syncStateRepo: SyncStateRepository,
    private val recoveryGuard: CorruptionRecoveryGuard,
    private val lockManager: DeviceLockManager? = null,
    val executionMutex: Mutex = Mutex(),
    private val minBatchTargetBytes: Int = 64 * 1024,
    private val maxBatchTargetBytes: Int = 256 * 1024,
) {
    private val json = Json {
        encodeDefaults = true
        ignoreUnknownKeys = true
    }

    /**
     * Runs a complete bidirectional sync pass over [transport] under [executionMutex].
     */
    suspend fun syncWithTransport(
        transport: SyncTransport,
        localIdentity: DeviceIdentityKeys,
        keyManager: VaultKeyManager,
        onEpochBundleReceived: (EpochRotationBundle) -> Unit = {},
        createCheckpointAndPruneIfEligible: Boolean = false,
    ): SyncRunSummary = executionMutex.withLock {
        val nowUtc = Instant.now().toString()
        if (recoveryGuard.isWriteBlocked) {
            return@withLock SyncRunSummary(
                transportId = transport.id,
                succeeded = false,
                errorCode = SyncTransportErrorCode.DB_READONLY.name,
                errorMessage = "Read-Only Recovery Mode active; sync writes disabled",
                completedAtUtc = nowUtc,
            )
        }
        if (lockManager?.state?.value?.syncAndOAuthLocked == true) {
            return@withLock SyncRunSummary(
                transportId = transport.id,
                succeeded = false,
                errorCode = SyncTransportErrorCode.LOCKED.name,
                errorMessage = "Device Keystore unavailable; sync & OAuth locked fail-closed",
                completedAtUtc = nowUtc,
            )
        }

        return@withLock try {
            val summary = if (transport is DirectHttpTransport) {
                val res = transport.runDirectBidirectionalSync(
                    ledgerId = ledgerId,
                    localIdentity = localIdentity,
                    operationStore = operationStore,
                    mergeEngine = mergeEngine,
                    keyManager = keyManager,
                    onEpochBundleReceived = onEpochBundleReceived,
                )
                SyncRunSummary(
                    transportId = transport.id,
                    succeeded = true,
                    uploadedBatches = if (res.uploadedOps > 0) 1 else 0,
                    uploadedOps = res.uploadedOps,
                    downloadedObjects = if (res.downloadedOps > 0) 1 else 0,
                    appliedOps = res.appliedOps,
                    pendingOps = res.pendingOps,
                    quarantinedConflicts = res.quarantinedConflicts,
                    completedAtUtc = res.completedAtUtc,
                )
            } else {
                runObjectStoreSync(
                    transport = transport,
                    localIdentity = localIdentity,
                    keyManager = keyManager,
                    createCheckpointAndPruneIfEligible = createCheckpointAndPruneIfEligible,
                )
            }
            recordTransportStatus(transport.id, success = true, errorCode = null, timestampUtc = summary.completedAtUtc)
            summary
        } catch (e: SyncTransportException) {
            recordTransportStatus(transport.id, success = false, errorCode = e.code.name, timestampUtc = Instant.now().toString())
            SyncRunSummary(
                transportId = transport.id,
                succeeded = false,
                errorCode = e.code.name,
                errorMessage = e.message,
                completedAtUtc = Instant.now().toString(),
            )
        } catch (e: Exception) {
            recordTransportStatus(transport.id, success = false, errorCode = "UNEXPECTED_ERROR", timestampUtc = Instant.now().toString())
            SyncRunSummary(
                transportId = transport.id,
                succeeded = false,
                errorCode = "UNEXPECTED_ERROR",
                errorMessage = e.message ?: e::class.simpleName,
                completedAtUtc = Instant.now().toString(),
            )
        }
    }

    private suspend fun runObjectStoreSync(
        transport: SyncTransport,
        localIdentity: DeviceIdentityKeys,
        keyManager: VaultKeyManager,
        createCheckpointAndPruneIfEligible: Boolean,
    ): SyncRunSummary {
        transport.connect()
        try {
            val transportCursorRow = operationStore.getCursor(transport.id, TRANSPORT_FEED_ACTOR_ID, 1)
            val discovered = transport.discoverChanges(TransportCursor(transportCursorRow?.remoteChangeToken))

            val unseenRefs = discovered.refs.filter { ref ->
                ref.kind == RemoteObjectKind.ACK || !operationStore.isInboxObjectAlreadySeen(transport.id, ref.objectId)
            }

            val downloaded = if (unseenRefs.isNotEmpty()) transport.download(unseenRefs) else emptyList()
            val incomingOps = mutableListOf<WireLedgerOperation>()
            val discoveredOpBatchRefs = mutableListOf<RemoteObjectRef>()

            for (obj in downloaded) {
                val decoded = keyManager.decodePacket(obj.bytes)
                when (decoded.header.kind) {
                    "op_batch" -> {
                        val batch = json.decodeFromString(WireBatchPayload.serializer(), String(decoded.plaintext, Charsets.UTF_8))
                        incomingOps += batch.operations
                        operationStore.recordInboxObjectSeen(transport.id, obj.ref.objectId, obj.packetSha256)
                        discoveredOpBatchRefs += obj.ref
                    }

                    "checkpoint" -> {
                        val cp = json.decodeFromString(FullHistoryCheckpointPayload.serializer(), String(decoded.plaintext, Charsets.UTF_8))
                        incomingOps += cp.operations
                        operationStore.recordInboxObjectSeen(transport.id, obj.ref.objectId, obj.packetSha256)
                        operationStore.recordCheckpointAck(cp.checkpointId, localIdentity.deviceId)
                        // Publish our encrypted ACK object so peers know this device ingested the checkpoint
                        uploadCheckpointAck(transport, keyManager, cp.checkpointId, localIdentity.deviceId)
                    }

                    "ack" -> {
                        val ack = json.decodeFromString(WireCheckpointAckPayload.serializer(), String(decoded.plaintext, Charsets.UTF_8))
                        if (ack.ledgerId == ledgerId) {
                            operationStore.recordCheckpointAck(ack.checkpointId, ack.deviceId)
                        }
                    }
                }
            }

            // Persist feed change token
            if (discovered.nextChangeToken != null) {
                operationStore.upsertCursor(
                    SyncCursorRecord(
                        transportId = transport.id,
                        remoteActorId = TRANSPORT_FEED_ACTOR_ID,
                        remoteActorEpoch = 1,
                        receivedSeq = transportCursorRow?.receivedSeq ?: 0L,
                        validatedSeq = transportCursorRow?.validatedSeq ?: 0L,
                        appliedSeq = transportCursorRow?.appliedSeq ?: 0L,
                        pendingCount = transportCursorRow?.pendingCount ?: 0,
                        acknowledgedSeq = transportCursorRow?.acknowledgedSeq ?: 0L,
                        remoteChangeToken = discovered.nextChangeToken,
                        updatedAt = Instant.now().toString(),
                    ),
                )
            }

            var appliedOps = 0
            var pendingOps = 0
            var quarantinedConflicts = 0
            if (incomingOps.isNotEmpty()) {
                val mergeOutcome = mergeEngine.ingestOperations(incomingOps, transportId = transport.id)
                appliedOps = mergeOutcome.appliedOperationIds.size
                pendingOps = mergeOutcome.pendingOperationIds.size
                quarantinedConflicts = mergeOutcome.quarantinedConflictIds.size
            }

            // Upload queued local operations in 64-256 KiB encrypted opaque .bin batches
            val queuedIds = operationStore.listQueuedOutboxOperationIds().toSet()
            val opsToUpload = if (queuedIds.isNotEmpty()) {
                operationStore.listAllOperations().filter { it.operationId in queuedIds }
            } else {
                emptyList()
            }

            val batches = chunkOperationsForUpload(opsToUpload, keyManager, transport.capabilities.maxBatchBytes)
            val uploadedReceipts = if (batches.isNotEmpty()) transport.upload(batches) else emptyList()
            if (opsToUpload.isNotEmpty() && uploadedReceipts.size == batches.size) {
                operationStore.markOutboxAcked(opsToUpload.map { it.operationId })
            }

            // ACK-Gated Remote Pruning: ONLY prune covered op_batch chunks once EVERY active device ACKed the checkpoint!
            var prunedCount = 0
            if (createCheckpointAndPruneIfEligible) {
                val allRemoteOpRefs = discovered.refs.filter { it.kind == RemoteObjectKind.OP_BATCH }
                val latestCp = operationStore.getLatestCheckpoint()
                if (latestCp != null && operationStore.isCheckpointAckedByAllActiveDevices(latestCp.checkpointId)) {
                    val refsToPrune = allRemoteOpRefs.filter { it.objectId in latestCp.coveredChunkRefs }
                    if (refsToPrune.isNotEmpty()) {
                        prunedCount = transport.pruneObjects(refsToPrune)
                    }
                } else if (allRemoteOpRefs.isNotEmpty() && latestCp == null) {
                    val (cpRec, cpPacket) = operationStore.buildFullHistoryCheckpoint(
                        ledgerId = ledgerId,
                        keyManager = keyManager,
                        coveredChunkRefs = allRemoteOpRefs.map { it.objectId },
                    )
                    val cpObj = EncryptedSyncObject(
                        kind = RemoteObjectKind.CHECKPOINT,
                        objectName = "${cpRec.packetSha256.take(32)}.bin",
                        keyEpoch = keyManager.activeKeyEpoch,
                        packetSha256 = cpRec.packetSha256,
                        bytes = cpPacket,
                    )
                    transport.upload(listOf(cpObj))
                    operationStore.recordCheckpointAck(cpRec.checkpointId, localIdentity.deviceId)
                    uploadCheckpointAck(transport, keyManager, cpRec.checkpointId, localIdentity.deviceId)
                }
            }

            return SyncRunSummary(
                transportId = transport.id,
                succeeded = true,
                uploadedBatches = uploadedReceipts.size,
                uploadedOps = opsToUpload.size,
                downloadedObjects = downloaded.size,
                appliedOps = appliedOps,
                pendingOps = pendingOps,
                quarantinedConflicts = quarantinedConflicts,
                prunedRemoteObjects = prunedCount,
                completedAtUtc = Instant.now().toString(),
            )
        } finally {
            transport.disconnect()
        }
    }

    /**
     * Explicitly attempts ACK-gated pruning for [checkpointId] on [transport].
     * Strictly refuses to prune ANY remote objects until EVERY active non-revoked trusted device
     * has recorded an ACK in `sync_checkpoint_acks`!
     */
    suspend fun pruneRemoteChunksIfAllDevicesAcked(
        transport: SyncTransport,
        checkpointId: String,
        candidateRefs: List<RemoteObjectRef>,
    ): Int = executionMutex.withLock {
        if (candidateRefs.isEmpty()) return@withLock 0
        if (!operationStore.isCheckpointAckedByAllActiveDevices(checkpointId)) {
            return@withLock 0
        }
        transport.connect()
        try {
            transport.pruneObjects(candidateRefs)
        } finally {
            transport.disconnect()
        }
    }

    private suspend fun uploadCheckpointAck(
        transport: SyncTransport,
        keyManager: VaultKeyManager,
        checkpointId: String,
        deviceId: String,
    ) {
        val ackPayload = WireCheckpointAckPayload(
            checkpointId = checkpointId,
            deviceId = deviceId,
            ledgerId = ledgerId,
            ackedAtUtc = Instant.now().toString(),
        )
        val plain = json.encodeToString(WireCheckpointAckPayload.serializer(), ackPayload).toByteArray(Charsets.UTF_8)
        val encoded = keyManager.encodePacket(kind = "ack", plaintext = plain, compression = "none")
        val opaqueDev = SyncTransportHelpers.computeOpaqueDeviceId(deviceId, ledgerId)
        transport.upload(
            listOf(
                EncryptedSyncObject(
                    kind = RemoteObjectKind.ACK,
                    objectName = "$opaqueDev.bin",
                    keyEpoch = keyManager.activeKeyEpoch,
                    packetSha256 = encoded.packetSha256,
                    bytes = encoded.packet,
                ),
            ),
        )
    }

    /**
     * Packs operations into encrypted `GSOP1` batches targeting 64–256 KiB each.
     */
    internal fun chunkOperationsForUpload(
        ops: List<WireLedgerOperation>,
        keyManager: VaultKeyManager,
        maxBatchBytes: Int,
    ): List<EncryptedSyncObject> {
        if (ops.isEmpty()) return emptyList()
        val cap = maxBatchBytes.coerceIn(minBatchTargetBytes, maxBatchTargetBytes)
        val out = mutableListOf<EncryptedSyncObject>()
        val current = mutableListOf<WireLedgerOperation>()
        var estBytes = 32

        fun flush() {
            if (current.isEmpty()) return
            val plain = json.encodeToString(WireBatchPayload.serializer(), WireBatchPayload(current.toList()))
                .toByteArray(Charsets.UTF_8)
            val encoded = keyManager.encodePacket(kind = "op_batch", plaintext = plain, compression = "gzip")
            out += EncryptedSyncObject(
                kind = RemoteObjectKind.OP_BATCH,
                objectName = "${encoded.packetSha256.take(32)}.bin",
                keyEpoch = keyManager.activeKeyEpoch,
                packetSha256 = encoded.packetSha256,
                bytes = encoded.packet,
            )
            current.clear()
            estBytes = 32
        }

        for (op in ops) {
            val opSize = json.encodeToString(WireLedgerOperation.serializer(), op).length + 4
            if (current.isNotEmpty() && estBytes + opSize > cap) {
                flush()
            }
            current += op
            estBytes += opSize
        }
        flush()
        return out
    }

    private suspend fun recordTransportStatus(
        transportId: String,
        success: Boolean,
        errorCode: String?,
        timestampUtc: String,
    ) {
        val existing = runCatching { syncStateRepo.listTransportConfigs() }.getOrDefault(emptyList())
            .firstOrNull { it.transportId == transportId }
        val updated = SyncTransportConfigRecord(
            transportId = transportId,
            enabled = existing?.enabled ?: true,
            configJson = existing?.configJson ?: "{}",
            lastSyncAt = if (success) timestampUtc else existing?.lastSyncAt,
            lastStatus = if (success) "ok" else "error",
            lastErrorCode = errorCode,
            updatedAt = timestampUtc,
        )
        runCatching { syncStateRepo.upsertTransportConfig(updated) }
    }

    companion object {
        private const val TRANSPORT_FEED_ACTOR_ID = "__transport_feed__"
    }
}
