package io.github.suirinx.gildstep.sync

import io.github.suirinx.gildstep.data.database.CorruptionRecoveryGuard
import io.github.suirinx.gildstep.data.repositories.SyncStateRepository
import io.github.suirinx.gildstep.model.SyncCursorRecord
import io.github.suirinx.gildstep.security.DeviceLockManager
import io.github.suirinx.gildstep.sync.merge.MergeEngine
import io.github.suirinx.gildstep.sync.operations.FullHistoryCheckpointPayload
import io.github.suirinx.gildstep.sync.operations.OperationStore
import io.github.suirinx.gildstep.sync.operations.SyncCheckpointRecord
import io.github.suirinx.gildstep.sync.transports.UploadReceipt
import io.github.suirinx.gildstep.sync.operations.WireLedgerOperation
import io.github.suirinx.gildstep.sync.protocol.DeviceIdentityKeys
import io.github.suirinx.gildstep.sync.protocol.EpochRotationBundle
import io.github.suirinx.gildstep.sync.protocol.SyncCrypto
import io.github.suirinx.gildstep.sync.protocol.VaultKeyManager
import io.github.suirinx.gildstep.sync.transports.DirectHttpTransport
import io.github.suirinx.gildstep.sync.transports.EncryptedSyncObject
import io.github.suirinx.gildstep.sync.transports.RemoteObjectKind
import io.github.suirinx.gildstep.sync.transports.RemoteObjectRef
import io.github.suirinx.gildstep.sync.transports.S3CompatibleSyncClient
import io.github.suirinx.gildstep.sync.transports.SafFolderTransport
import io.github.suirinx.gildstep.sync.transports.SyncTransport
import io.github.suirinx.gildstep.sync.transports.SyncTransportErrorCode
import io.github.suirinx.gildstep.sync.transports.SyncTransportException
import io.github.suirinx.gildstep.sync.transports.SyncTransportHelpers
import io.github.suirinx.gildstep.sync.transports.TransportCursor
import io.github.suirinx.gildstep.sync.transports.WebDavTransport
import java.time.Instant
import kotlinx.coroutines.CancellationException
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
    val checkpointId: String? = null,
    val deviceId: String,
    val ledgerId: String? = null,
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
    private val installEpoch: ((EpochRotationBundle, DeviceIdentityKeys, VaultKeyManager) -> Unit)? = null,
    private val maxRemoteDownloadChunkSize: Int = 20,
    private val isDemoModeProvider: () -> Boolean = { false },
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
        if (isDemoModeProvider()) {
            return@withLock SyncRunSummary(
                transportId = transport.id,
                succeeded = false,
                errorCode = "DEMO_MODE_SYNC_BLOCKED",
                errorMessage = "Demo Sandbox Mode active; ALL sync transports are hard-blocked (DEMO_MODE_SYNC_BLOCKED)",
                completedAtUtc = nowUtc,
            )
        }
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

        val targetScopeKey = computeTargetScopeKey(transport)
        return@withLock try {
            val receiveEpoch: (EpochRotationBundle) -> Unit = { bundle ->
                if (bundle.payload.ledgerId == ledgerId && bundle.payload.keyEpoch > keyManager.activeKeyEpoch) {
                    installEpoch?.invoke(bundle, localIdentity, keyManager)
                    onEpochBundleReceived(bundle)
                    if (keyManager.activeKeyEpoch < bundle.payload.keyEpoch) {
                        throw SyncTransportException(SyncTransportErrorCode.LOCKED, "New sync key is unavailable")
                    }
                }
            }
            val summary = if (transport is DirectHttpTransport) {
                val freshConfigs = syncStateRepo.listTransportConfigs()
                val freshTrustedDevices = syncStateRepo.listTrustedDevices()
                val verifiedTarget = DirectPeerTargetValidator.resolveEligibleForTarget(
                    transportId = transport.id,
                    endpointUrl = transport.endpointUrl,
                    expectedServerDeviceId = transport.expectedServerDeviceId,
                    expectedPeerEd25519PubB64 = transport.pinnedServerEd25519PublicKeyB64,
                    configs = freshConfigs,
                    trustedDevices = freshTrustedDevices,
                )
                if (verifiedTarget == null) {
                    throw SyncTransportException(
                        SyncTransportErrorCode.AUTH_REVOKED,
                        "Direct sync target is disabled, revoked, or changed before handshake",
                        retryable = false,
                    )
                }
                val res = transport.runDirectBidirectionalSync(
                    ledgerId = ledgerId,
                    localIdentity = localIdentity,
                    operationStore = operationStore,
                    mergeEngine = mergeEngine,
                    keyManager = keyManager,
                    onEpochBundleReceived = receiveEpoch,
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
                    receiveEpoch = receiveEpoch,
                )
            }
            recordTransportStatus(
                transportId = transport.id,
                success = true,
                errorCode = null,
                timestampUtc = summary.completedAtUtc,
                expectedTargetScopeKey = targetScopeKey,
            )
            summary
        } catch (e: CancellationException) {
            throw e
        } catch (e: SyncTransportException) {
            recordTransportStatus(
                transportId = transport.id,
                success = false,
                errorCode = e.code.name,
                timestampUtc = Instant.now().toString(),
                expectedTargetScopeKey = targetScopeKey,
            )
            SyncRunSummary(
                transportId = transport.id,
                succeeded = false,
                errorCode = e.code.name,
                errorMessage = e.message,
                completedAtUtc = Instant.now().toString(),
            )
        } catch (e: Exception) {
            recordTransportStatus(
                transportId = transport.id,
                success = false,
                errorCode = "UNEXPECTED_ERROR",
                timestampUtc = Instant.now().toString(),
                expectedTargetScopeKey = targetScopeKey,
            )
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
        receiveEpoch: (EpochRotationBundle) -> Unit,
    ): SyncRunSummary {
        transport.connect()
        try {
            val scope = "sync.delivery." + SyncCrypto.sha256Hex(
                "$ledgerId:${transport.id}:${transport.deliveryScope}".toByteArray(Charsets.UTF_8),
            )
            val feed = if (transport.capabilities.supportsIncrementalChangeFeed) TRANSPORT_FEED_ACTOR_ID + scope else TRANSPORT_FEED_ACTOR_ID
            val transportCursorRow = operationStore.getCursor(transport.id, feed, 1)
            val discovered = transport.discoverChanges(TransportCursor(transportCursorRow?.remoteChangeToken))
            if (discovered.listingTruncated) {
                throw SyncTransportException(
                    SyncTransportErrorCode.SERVER_ERROR,
                    "Remote object listing was truncated before completion; refusing to prune or claim full sync success",
                    retryable = true,
                )
            }

            val unseenRefs = discovered.refs.distinctBy { it.objectId }.filter { ref ->
                ref.kind == RemoteObjectKind.ACK || !operationStore.isInboxObjectAlreadySeen(transport.id, ref.objectId)
            }
            val chunkSize = maxRemoteDownloadChunkSize.coerceAtLeast(1)

            fun verifyDownloadedChunk(
                requested: List<RemoteObjectRef>,
                downloadedChunk: List<io.github.suirinx.gildstep.sync.transports.DownloadedSyncObject>,
            ) {
                val outstanding = requested.associate { it.objectId to it.kind }.toMutableMap()
                for (obj in downloadedChunk) {
                    if (outstanding.remove(obj.ref.objectId) != obj.ref.kind ||
                        SyncCrypto.sha256Hex(obj.bytes) != obj.packetSha256
                    ) throw SyncTransportException(SyncTransportErrorCode.INTEGRITY_ERROR, "Unexpected sync download")
                }
                if (outstanding.isNotEmpty()) {
                    throw SyncTransportException(SyncTransportErrorCode.NETWORK_ERROR, "Incomplete sync download")
                }
            }

            var totalDownloadedObjects = 0
            var appliedOps = 0
            var quarantinedConflicts = 0
            val pendingAcrossChunks = linkedSetOf<String>()

            // P1-11: Ingest remote objects in bounded chunks (default 20 objects/chunk) instead of
            // buffering all encrypted blobs & decrypted WireLedgerOperations into RAM simultaneously!
            // 1. Apply BOOTSTRAP epoch rotation bundles first so newer keyEpochs are available for data chunks.
            val bootstrapRefs = unseenRefs.filter { it.kind == RemoteObjectKind.BOOTSTRAP }
            if (bootstrapRefs.isNotEmpty()) {
                val bundles = mutableListOf<EpochRotationBundle>()
                for (refChunk in bootstrapRefs.chunked(chunkSize)) {
                    if (recoveryGuard.isWriteBlocked || lockManager?.state?.value?.syncAndOAuthLocked == true) {
                        throw SyncTransportException(SyncTransportErrorCode.LOCKED, "Sync was paused")
                    }
                    val downloadedChunk = transport.download(refChunk)
                    verifyDownloadedChunk(refChunk, downloadedChunk)
                    totalDownloadedObjects += downloadedChunk.size
                    for (obj in downloadedChunk) {
                        bundles += json.decodeFromString(
                            EpochRotationBundle.serializer(),
                            obj.bytes.toString(Charsets.UTF_8),
                        )
                    }
                }
                bundles.sortedBy { it.payload.keyEpoch }.forEach(receiveEpoch)
            }

            // 2. Download, decrypt, merge, and checkpoint OP_BATCH & CHECKPOINT objects in bounded chunks.
            val dataRefs = unseenRefs.filter {
                it.kind == RemoteObjectKind.OP_BATCH || it.kind == RemoteObjectKind.CHECKPOINT
            }
            for (refChunk in dataRefs.chunked(chunkSize)) {
                if (recoveryGuard.isWriteBlocked || lockManager?.state?.value?.syncAndOAuthLocked == true) {
                    throw SyncTransportException(SyncTransportErrorCode.LOCKED, "Sync was paused")
                }
                val downloadedChunk = transport.download(refChunk)
                verifyDownloadedChunk(refChunk, downloadedChunk)
                totalDownloadedObjects += downloadedChunk.size

                val chunkOps = mutableListOf<WireLedgerOperation>()
                val chunkCheckpoints = mutableListOf<Pair<FullHistoryCheckpointPayload, SyncCheckpointRecord>>()
                for (obj in downloadedChunk) {
                    val decoded = keyManager.decodePacket(obj.bytes)
                    val expectedKind = obj.ref.kind.name.lowercase()
                    if (decoded.header.kind != expectedKind) {
                        throw SyncTransportException(SyncTransportErrorCode.INTEGRITY_ERROR, "Sync object type mismatch")
                    }
                    when (decoded.header.kind) {
                        "op_batch" -> {
                            val batch = json.decodeFromString(WireBatchPayload.serializer(), String(decoded.plaintext, Charsets.UTF_8))
                            if (batch.operations.isEmpty()) {
                                throw SyncTransportException(SyncTransportErrorCode.INTEGRITY_ERROR, "Missing operations in batch")
                            }
                            chunkOps += batch.operations
                        }

                        "checkpoint" -> {
                            val cp = json.decodeFromString(FullHistoryCheckpointPayload.serializer(), String(decoded.plaintext, Charsets.UTF_8))
                            if (cp.ledgerId != ledgerId || cp.keyEpoch != decoded.header.keyEpoch ||
                                cp.protocolVersion != 1 || cp.rulesVersion != 1 || cp.checkpointId.isBlank()
                            ) throw SyncTransportException(SyncTransportErrorCode.INTEGRITY_ERROR, "Invalid checkpoint")
                            chunkOps += cp.operations
                            chunkCheckpoints += cp to SyncCheckpointRecord(
                                checkpointId = cp.checkpointId, ledgerId = ledgerId, keyEpoch = cp.keyEpoch,
                                versionVector = cp.versionVector, operationCount = cp.operations.size,
                                coveredChunkRefs = cp.coveredChunkRefs, packetSha256 = obj.packetSha256,
                                byteLength = obj.bytes.size, remoteObjectRef = obj.ref.objectId,
                                createdAt = cp.createdAtUtc.ifBlank { Instant.now().toString() },
                            )
                        }
                    }
                }

                if (chunkOps.isNotEmpty()) {
                    val mergeOutcome = mergeEngine.ingestOperations(chunkOps, transportId = transport.id)
                    if (mergeOutcome.rejectedOperationIds.isNotEmpty()) {
                        throw SyncTransportException(SyncTransportErrorCode.INTEGRITY_ERROR, "Some operations could not be applied")
                    }
                    val unblocked = pendingAcrossChunks.filter { it in mergeOutcome.evaluation.appliedOperationIds }
                    pendingAcrossChunks.removeAll(unblocked.toSet())
                    pendingAcrossChunks.addAll(mergeOutcome.pendingOperationIds)
                    appliedOps += mergeOutcome.appliedOperationIds.size + unblocked.size
                    quarantinedConflicts = mergeOutcome.quarantinedConflictIds.size
                }

                for ((cp, record) in chunkCheckpoints) {
                    if (cp.operations.any { operationStore.getOperationHashById(it.operationId) != it.operationHash }) {
                        throw SyncTransportException(SyncTransportErrorCode.INTEGRITY_ERROR, "Checkpoint is incomplete")
                    }
                    operationStore.saveCheckpointMetadata(record)
                    operationStore.recordCheckpointAck(cp.checkpointId, localIdentity.deviceId)
                    uploadCheckpointAck(transport, keyManager, cp.checkpointId, localIdentity.deviceId)
                }

                operationStore.runInTransaction {
                    for (obj in downloadedChunk) {
                        if (obj.ref.kind == RemoteObjectKind.OP_BATCH || obj.ref.kind == RemoteObjectKind.CHECKPOINT) {
                            operationStore.recordInboxObjectSeen(transport.id, obj.ref.objectId, obj.packetSha256)
                        }
                    }
                }
            }

            // 3. Download and apply ACK objects in bounded chunks.
            val ackRefs = unseenRefs.filter { it.kind == RemoteObjectKind.ACK }
            for (refChunk in ackRefs.chunked(chunkSize)) {
                if (recoveryGuard.isWriteBlocked || lockManager?.state?.value?.syncAndOAuthLocked == true) {
                    throw SyncTransportException(SyncTransportErrorCode.LOCKED, "Sync was paused")
                }
                val downloadedChunk = transport.download(refChunk)
                verifyDownloadedChunk(refChunk, downloadedChunk)
                totalDownloadedObjects += downloadedChunk.size
                for (obj in downloadedChunk) {
                    val decoded = keyManager.decodePacket(obj.bytes)
                    if (decoded.header.kind != "ack") {
                        throw SyncTransportException(SyncTransportErrorCode.INTEGRITY_ERROR, "Sync object type mismatch")
                    }
                    val ack = json.decodeFromString(WireCheckpointAckPayload.serializer(), String(decoded.plaintext, Charsets.UTF_8))
                    // Desktop v1.0 omits ledgerId and sends null checkpointId on ordinary progress.
                    if (decoded.header.ledgerId == ledgerId && (ack.ledgerId == null || ack.ledgerId == ledgerId)) {
                        ack.checkpointId?.let { operationStore.recordCheckpointAck(it, ack.deviceId) }
                    }
                }
            }

            val pendingOps = pendingAcrossChunks.size
            // Persist feed change token only AFTER all chunks succeeded
            if (discovered.nextChangeToken != null) {
                operationStore.runInTransaction {
                    operationStore.upsertCursor(
                        SyncCursorRecord(
                            transportId = transport.id,
                            remoteActorId = feed,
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
            }

            // Upload queued local operations in 64-256 KiB encrypted opaque .bin batches
            val opsToUpload = operationStore.listUndelivered(scope, ledgerId, localIdentity.deviceId)
            var uploadedBatches = 0
            for (ops in opsToUpload.chunked(1000)) {
                if (recoveryGuard.isWriteBlocked || lockManager?.state?.value?.syncAndOAuthLocked == true) {
                    throw SyncTransportException(SyncTransportErrorCode.LOCKED, "Sync was paused")
                }
                val batches = chunkOperationsForUpload(ops, keyManager, transport.capabilities.maxBatchBytes)
                val receipts = transport.upload(batches)
                verifyReceipts(batches, receipts)
                operationStore.recordDelivery(scope, ops)
                uploadedBatches += receipts.size
            }

            // ACK-Gated Remote Pruning: ONLY prune covered op_batch chunks once EVERY active device ACKed the checkpoint!
            var prunedCount = 0
            if (createCheckpointAndPruneIfEligible) {
                val allRemoteOpRefs = discovered.refs.filter { it.kind == RemoteObjectKind.OP_BATCH }
                val latestCp = operationStore.getLatestCheckpoint()
                if (latestCp != null && discovered.fullRescanPerformed && !discovered.listingTruncated &&
                    discovered.refs.any { it.kind == RemoteObjectKind.CHECKPOINT && it.objectId == latestCp.remoteObjectRef } &&
                    operationStore.isCheckpointAckedByAllActiveDevices(latestCp.checkpointId)
                ) {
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
                    val cpReceipts = transport.upload(listOf(cpObj))
                    verifyReceipts(listOf(cpObj), cpReceipts)
                    operationStore.saveCheckpointMetadata(cpRec.copy(remoteObjectRef = cpReceipts.single().objectId))
                    operationStore.recordCheckpointAck(cpRec.checkpointId, localIdentity.deviceId)
                    uploadCheckpointAck(transport, keyManager, cpRec.checkpointId, localIdentity.deviceId)
                }
            }

            return SyncRunSummary(
                transportId = transport.id,
                succeeded = true,
                uploadedBatches = uploadedBatches,
                uploadedOps = opsToUpload.size,
                downloadedObjects = totalDownloadedObjects,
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
        if (candidateRefs.isEmpty() || recoveryGuard.isWriteBlocked ||
            lockManager?.state?.value?.syncAndOAuthLocked == true
        ) return@withLock 0
        val checkpoint = operationStore.getLatestCheckpoint() ?: return@withLock 0
        if (checkpoint.checkpointId != checkpointId || checkpoint.ledgerId != ledgerId ||
            !operationStore.isCheckpointAckedByAllActiveDevices(checkpointId)
        ) {
            return@withLock 0
        }
        transport.connect()
        try {
            val covered = checkpoint.coveredChunkRefs.toSet()
            transport.pruneObjects(candidateRefs.filter { it.kind == RemoteObjectKind.OP_BATCH && it.objectId in covered })
        } finally {
            transport.disconnect()
        }
    }

    private fun verifyReceipts(
        objects: List<EncryptedSyncObject>,
        receipts: List<UploadReceipt>,
    ) {
        val expected = objects.associate { it.objectName to it.packetSha256 }.toMutableMap()
        val ids = mutableSetOf<String>()
        for (receipt in receipts) {
            if (receipt.objectId.isBlank() || !ids.add(receipt.objectId) ||
                expected.remove(receipt.objectName) != receipt.packetSha256
            ) throw SyncTransportException(SyncTransportErrorCode.INTEGRITY_ERROR, "Invalid upload confirmation")
        }
        if (expected.isNotEmpty()) {
            throw SyncTransportException(SyncTransportErrorCode.NETWORK_ERROR, "Missing upload confirmation")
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
        val ack = EncryptedSyncObject(
            kind = RemoteObjectKind.ACK,
            objectName = "$opaqueDev.bin",
            keyEpoch = keyManager.activeKeyEpoch,
            packetSha256 = encoded.packetSha256,
            bytes = encoded.packet,
        )
        verifyReceipts(listOf(ack), transport.upload(listOf(ack)))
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
            val opSize = json.encodeToString(WireLedgerOperation.serializer(), op).toByteArray(Charsets.UTF_8).size + 4
            if (current.isNotEmpty() && estBytes + opSize > cap) {
                flush()
            }
            current += op
            estBytes += opSize
        }
        flush()
        return out
    }

    internal fun computeTargetScopeKey(transport: SyncTransport): String = when (transport) {
        is DirectHttpTransport -> SyncStateRepository.directTargetScopeKey(
            transportId = transport.id,
            endpointUrl = transport.endpointUrl,
            serverDeviceId = transport.expectedServerDeviceId,
            peerEd25519PubB64 = transport.pinnedServerEd25519PublicKeyB64,
        )
        is WebDavTransport -> SyncStateRepository.webDavTargetScopeKey(transport.credentialBindingKey)
        is SafFolderTransport -> SyncStateRepository.safTargetScopeKey(transport.deliveryScope)
        is S3CompatibleSyncClient -> SyncStateRepository.s3TargetScopeKey(
            endpointUrl = transport.endpointUrl,
            bucket = transport.bucket,
            prefix = transport.normalizedPrefix,
            addressingStyle = transport.addressingStyle.wireValue,
        )
        else -> SyncStateRepository.genericTargetScopeKey(transport.id, transport.deliveryScope)
    }

    private suspend fun recordTransportStatus(
        transportId: String,
        success: Boolean,
        errorCode: String?,
        timestampUtc: String,
        expectedTargetScopeKey: String?,
    ) {
        try {
            syncStateRepo.recordTransportStatus(
                transportId = transportId,
                success = success,
                errorCode = errorCode,
                timestampUtc = timestampUtc,
                expectedTargetScopeKey = expectedTargetScopeKey,
            )
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            // A secondary status write must not hide the actual sync outcome.
        }
    }

    companion object {
        private const val TRANSPORT_FEED_ACTOR_ID = "__transport_feed__"
    }
}
