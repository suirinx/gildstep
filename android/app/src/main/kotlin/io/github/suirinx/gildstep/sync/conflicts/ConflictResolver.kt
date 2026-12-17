package io.github.suirinx.gildstep.sync.conflicts

import io.github.suirinx.gildstep.data.repositories.SyncStateRepository
import io.github.suirinx.gildstep.model.SyncConflictRecord
import io.github.suirinx.gildstep.sync.merge.MergeEngine
import io.github.suirinx.gildstep.sync.operations.OperationStore
import io.github.suirinx.gildstep.sync.operations.WireLedgerOperation
import io.github.suirinx.gildstep.sync.protocol.DeviceIdentityKeys
import io.github.suirinx.gildstep.sync.protocol.SyncCrypto
import java.time.Instant
import java.time.LocalDate
import java.util.UUID
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject

enum class ConflictResolutionChoice(val code: String) {
    KEEP_LOCAL("KEEP_LOCAL"),
    KEEP_REMOTE("KEEP_REMOTE"),
    KEEP_BOTH("KEEP_BOTH"),
    RECONCILE_SNAPSHOT("RECONCILE_SNAPSHOT"),
}

data class ConflictResolutionReceipt(
    val conflictId: String,
    val resolutionOperation: WireLedgerOperation,
    val choice: ConflictResolutionChoice,
)

/**
 * 1-click plain-language Conflict Resolver (Task 12 & Spec §5.3):
 * Emits a signed immutable `CONFLICT_RESOLVE` operation into Operation Log v1,
 * marks the conflict resolved, and re-runs deterministic [MergeEngine] evaluation
 * so the quarantined bucket unlocks immediately.
 */
class ConflictResolver(
    private val operationStore: OperationStore,
    private val syncStateRepo: SyncStateRepository,
    private val mergeEngine: MergeEngine,
) {
    suspend fun resolveOneClick(
        conflict: SyncConflictRecord,
        choice: ConflictResolutionChoice,
        ledgerId: String,
        keyEpoch: Int,
        localIdentity: DeviceIdentityKeys,
        suppressedOpId: String? = null,
    ): ConflictResolutionReceipt {
        if (conflict.conflictKind == "broker_order_mismatch") {
            check(choice != ConflictResolutionChoice.KEEP_BOTH) {
                "BROKER_CONFLICT_KEEP_BOTH_FORBIDDEN"
            }
            check(choice == ConflictResolutionChoice.KEEP_LOCAL || choice == ConflictResolutionChoice.KEEP_REMOTE) {
                "BROKER_CONFLICT_SINGLE_WINNER_REQUIRED"
            }
        }
        val now = Instant.now().toString()
        val existingOps = operationStore.listAllOperations()
        val myOps = existingOps.filter { it.actorId == localIdentity.deviceId && it.actorEpoch == 1 }
        val nextSeq = (myOps.maxOfOrNull { it.actorSequence } ?: 0L) + 1L
        val prevHash = myOps.maxByOrNull { it.actorSequence }?.operationHash ?: "0".repeat(64)
        val opId = "op-cfl-${UUID.randomUUID().toString().take(12)}"

        val payload = buildJsonObject {
            put("conflictId", JsonPrimitive(conflict.conflictId))
            put("choice", JsonPrimitive(choice.code))
            put("bucketType", JsonPrimitive(conflict.bucketType))
            put("bucketKey", JsonPrimitive(conflict.bucketKey))
            if (!suppressedOpId.isNullOrBlank()) {
                put("suppressedOpId", JsonPrimitive(suppressedOpId))
            }
        }

        val unsigned = WireLedgerOperation(
            operationId = opId,
            protocolVersion = 1,
            ledgerId = ledgerId,
            keyEpoch = keyEpoch,
            actorId = localIdentity.deviceId,
            actorEpoch = 1,
            actorSequence = nextSeq,
            dependencies = operationStore.computeContiguousVersionVector(onlyApplied = true),
            hlc = "$now-0000-${localIdentity.deviceId.take(8)}",
            businessDate = LocalDate.now().toString(),
            rulesVersion = 1,
            opType = "CONFLICT_RESOLVE",
            entityType = conflict.entityType ?: "sync_conflict",
            entityId = conflict.conflictId,
            payload = payload,
            recordedAtUtc = now,
            previousHash = prevHash,
            operationHash = "0".repeat(64),
            actorSignatureB64 = "",
        )
        val hash = SyncCrypto.computeOperationHash(unsigned.toBodyWithoutHashOrSig())
        val sig = SyncCrypto.signOperationHash(hash, localIdentity.ed25519SeedRaw)
        val signedOp = unsigned.copy(operationHash = hash, actorSignatureB64 = sig)

        operationStore.insertOperationIfAbsent(signedOp, applyStatus = "applied")
        syncStateRepo.resolveConflict(
            conflictId = conflict.conflictId,
            decisionJson = payload.toString(),
            resolutionOpId = signedOp.operationId,
        )
        mergeEngine.evaluateDeterministically(operationStore.listAllOperations())

        return ConflictResolutionReceipt(
            conflictId = conflict.conflictId,
            resolutionOperation = signedOp,
            choice = choice,
        )
    }
}
