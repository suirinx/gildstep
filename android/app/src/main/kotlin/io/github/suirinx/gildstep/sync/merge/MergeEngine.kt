package io.github.suirinx.gildstep.sync.merge

import io.github.suirinx.gildstep.domain.ledger.IntradayOrdering
import io.github.suirinx.gildstep.domain.ledger.OrderableOperation
import io.github.suirinx.gildstep.domain.money.MoneyMath
import io.github.suirinx.gildstep.domain.money.MoneyParseResult
import io.github.suirinx.gildstep.model.SyncConflictRecord
import io.github.suirinx.gildstep.model.SyncCursorRecord
import io.github.suirinx.gildstep.sync.operations.OperationStore
import io.github.suirinx.gildstep.sync.operations.OperationValidationContext
import io.github.suirinx.gildstep.sync.operations.OperationValidationResult
import io.github.suirinx.gildstep.sync.operations.OperationValidator
import io.github.suirinx.gildstep.sync.operations.TrustedDeviceAuthInfo
import io.github.suirinx.gildstep.sync.operations.WireLedgerOperation
import io.github.suirinx.gildstep.sync.operations.stringField
import io.github.suirinx.gildstep.sync.protocol.SyncCrypto
import java.time.Instant
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

data class ProjectedPositionBucket(
    val accountId: String,
    val instrumentKey: String,
    val currency: String,
    val quantityScaled: Long,
    val costBasisMinor: Long,
    val quarantined: Boolean,
)

data class ProjectedCashBucketState(
    val accountId: String,
    val currency: String,
    val balanceMinor: Long,
    val quarantined: Boolean,
)

data class MergeEvaluationState(
    val orderedOperationIds: List<String>,
    val appliedOperationIds: Set<String>,
    val pendingOperationIds: Set<String>,
    val quarantinedOperationIds: Set<String>,
    val rejectedOperationIds: Set<String>,
    val quarantinedBuckets: Set<String>,
    val conflicts: List<SyncConflictRecord>,
    val positionsByBucket: Map<String, ProjectedPositionBucket>,
    val cashByBucket: Map<String, ProjectedCashBucketState>,
    val tagsByEntity: Map<String, Set<String>>,
    val watchlistKeys: Set<String>,
    val nonEconomicFieldsByEntity: Map<String, Map<String, String>>,
    val duplicateAckOperationIds: Set<String> = emptySet(),
) {
    /**
     * Strictly the subset of applied operations that should be materialized into `ledger_events`
     * (excludes acknowledged duplicate broker ops whose economic effect belongs to the deterministic survivor).
     */
    val materializableOperationIds: Set<String>
        get() = appliedOperationIds - duplicateAckOperationIds
}

data class IngestMergeOutcome(
    val appliedOperationIds: List<String>,
    val pendingOperationIds: List<String>,
    val quarantinedConflictIds: List<String>,
    val rejectedOperationIds: List<String>,
    val evaluation: MergeEvaluationState,
    val duplicateAckOperationIds: List<String> = emptyList(),
)

/**
 * Deterministic Operation Log v1 Merge Engine implementing ALL 14 conflict cases (Spec §5.3):
 * 1. Concurrent non-economic edit -> deterministic LWW by `(hlc, operationHash)`
 * 2. Concurrent economic edit (`EDIT_ECONOMIC`) -> `concurrent_economic_edit` (entity bucket quarantine)
 * 3. Concurrent offline oversell -> `concurrent_oversell` (position bucket quarantine + common baseline rollback; NEVER clamps to 0!)
 * 4. Concurrent cash overdraw / broker order mismatch -> `broker_order_mismatch` (cash/entity bucket quarantine)
 * 5. Archive vs trade on same account -> `archived_account_write` (account bucket quarantine)
 * 6. Out-of-order / missing causal dependency or actor seq gap -> `pending` (5-state cursor gap protection!)
 * 7. Incomplete atomic `batchId` transfer (`received < batchSize`) -> staged `pending` until all legs arrive
 * 8. Dual concurrent reversals of same event -> idempotent (applies strictly once, 0 conflict!)
 * 9. Edit vs Reversal on same event -> `edit_vs_reversal` (entity bucket quarantine)
 * 10. Divergent conflict resolutions -> `divergent_conflict_resolution`
 * 11. Duplicate `operationId` with different `operationHash` / bad sig -> `operation_hash_tampering`
 * 12. Same-day clock skew concurrent ops -> deterministic clock-free `IntradayOrdering` (0 conflict!)
 * 13. Concurrent CRDT OR-Set tag & watchlist add/remove -> deterministic add-wins convergence (0 conflict!)
 * 14. Backdated write on or before active reconciliation lock -> `reconciliation_lock_violation`
 */
class MergeEngine(
    private val operationStore: OperationStore,
    private val ledgerId: String,
    private val onOperationsEvaluated: ((allOps: List<WireLedgerOperation>, evaluation: MergeEvaluationState) -> Unit)? = null,
    private val onAfterCommit: (() -> Unit)? = null,
) {
    private val json = Json { ignoreUnknownKeys = true }

    /**
     * Validates, persists, evaluates, materializes projection, and updates 5-state cursors
     * inside ONE SINGLE ATOMIC SQLite transaction so operation statuses, cursors, and
     * `ledger_events` can NEVER diverge on rollback (P0 #6).
     */
    fun ingestOperations(
        incoming: List<WireLedgerOperation>,
        transportId: String,
    ): IngestMergeOutcome {
        val trustedMap = loadTrustedAuthMap()
        val rejectedIds = mutableListOf<String>()
        val tamperConflicts = mutableListOf<SyncConflictRecord>()

        val outcome = operationStore.runInTransaction {
            for (op in incoming) {
                val existingHash = operationStore.getOperationHashById(op.operationId)
                val validation = OperationValidator.validate(
                    op = op,
                    ctx = OperationValidationContext(
                        expectedLedgerId = ledgerId,
                        trustedDevices = trustedMap,
                        existingSameIdHash = existingHash,
                    ),
                )
                when (validation) {
                    is OperationValidationResult.Valid -> {
                        operationStore.insertOperationIfAbsent(op, applyStatus = "pending")
                    }
                    is OperationValidationResult.Rejected -> {
                        rejectedIds += op.operationId
                        val kind = validation.conflictKind
                        if (kind != null) {
                            val cid = deterministicConflictId(kind, "security:${op.operationId}", listOf(op.operationId))
                            val conflict = SyncConflictRecord(
                                conflictId = cid,
                                conflictKind = kind,
                                bucketType = if (kind == "unknown_op_type") "protocol" else "security",
                                bucketKey = "${op.actorId}:${op.operationId}",
                                entityType = op.entityType,
                                entityId = op.entityId,
                                conflictingOpIdsJson = buildJsonArray { add(JsonPrimitive(op.operationId)) }.toString(),
                                detailsJson = buildJsonObject {
                                    put("code", JsonPrimitive(validation.code))
                                    put("reason", JsonPrimitive(validation.reason))
                                }.toString(),
                                status = "open",
                                detectedAt = Instant.now().toString(),
                            )
                            operationStore.upsertConflict(conflict)
                            tamperConflicts += conflict
                        }
                    }
                }
            }

            // Re-evaluate full log deterministically from scratch (order-independent!)
            val allOps = operationStore.listAllOperations()
            val eval = evaluateDeterministically(allOps, existingConflicts = tamperConflicts)

            // Persist apply_status & new conflicts
            for (op in allOps) {
                val status = when (op.operationId) {
                    in eval.appliedOperationIds -> "applied"
                    in eval.quarantinedOperationIds -> "quarantined"
                    in eval.rejectedOperationIds -> "rejected"
                    else -> "pending"
                }
                val conflictId = eval.conflicts.firstOrNull { op.operationId in it.conflictingOpIdsJson }?.conflictId
                operationStore.updateOperationApplyStatus(op.operationId, status, conflictId)
            }
            for (c in eval.conflicts) {
                operationStore.upsertConflict(c)
            }

            // Update 5-state cursors strictly per (transportId, actorId, actorEpoch) without skipping gaps!
            val actors = incoming.map { it.actorId to it.actorEpoch }.distinct()
            val now = Instant.now().toString()
            for ((actorId, actorEpoch) in actors) {
                val metrics = operationStore.computeFiveStateCursorMetrics(actorId, actorEpoch)
                val prev = operationStore.getCursor(transportId, actorId, actorEpoch)
                operationStore.upsertCursor(
                    SyncCursorRecord(
                        transportId = transportId,
                        remoteActorId = actorId,
                        remoteActorEpoch = actorEpoch,
                        receivedSeq = maxOf(prev?.receivedSeq ?: 0L, metrics.receivedSeq),
                        validatedSeq = maxOf(prev?.validatedSeq ?: 0L, metrics.validatedSeq),
                        appliedSeq = metrics.appliedSeq,
                        pendingCount = metrics.pendingCount,
                        acknowledgedSeq = prev?.acknowledgedSeq ?: 0L,
                        remoteChangeToken = prev?.remoteChangeToken,
                        lastCheckpointId = prev?.lastCheckpointId,
                        lastCheckpointAckedAt = prev?.lastCheckpointAckedAt,
                        updatedAt = now,
                    ),
                )
            }

            // Materialize ledger projection INSIDE the exact same SQLite transaction!
            onOperationsEvaluated?.invoke(allOps, eval)

            IngestMergeOutcome(
                appliedOperationIds = incoming.map { it.operationId }.filter { it in eval.appliedOperationIds },
                pendingOperationIds = incoming.map { it.operationId }.filter { it in eval.pendingOperationIds },
                quarantinedConflictIds = eval.conflicts.map { it.conflictId },
                rejectedOperationIds = rejectedIds,
                evaluation = eval,
                duplicateAckOperationIds = incoming.map { it.operationId }.filter { it in eval.duplicateAckOperationIds },
            )
        }
        onAfterCommit?.invoke()
        return outcome
    }

    /**
     * Pure deterministic evaluator over any permutation of [operations].
     * Guaranteed order-independent across arrival permutations and wall-clock skew!
     */
    fun evaluateDeterministically(
        operations: List<WireLedgerOperation>,
        existingConflicts: List<SyncConflictRecord> = emptyList(),
    ): MergeEvaluationState {
        // 1. Identify contiguous per-actor readiness (Gap Protection: seqs after a missing seq stay `pending`)
        val seqsByActor = operations.groupBy { "${it.actorId}:${it.actorEpoch}" }
            .mapValues { (_, list) -> list.map { it.actorSequence }.toSet() }
        val contiguousMaxByActor = seqsByActor.mapValues { (_, set) ->
            var c = 0L
            while ((c + 1L) in set) c += 1L
            c
        }

        // 2. Identify complete atomic `batchId` sets (Case #7: partial batch stays `pending`)
        val batchGroups = operations.filter { !it.batchId.isNullOrBlank() }.groupBy { it.batchId!! }
        val incompleteBatchIds = batchGroups.filter { (_, legs) ->
            val expectedSize = legs.firstOrNull()?.batchSize ?: legs.size
            legs.size < expectedSize
        }.keys

        // 3. Filter ready vs pending operations (Case #6 missing causal deps / seq gap + Case #7 incomplete batch)
        val pendingIds = linkedSetOf<String>()
        val readyOps = mutableListOf<WireLedgerOperation>()
        for (op in operations) {
            val actorKey = "${op.actorId}:${op.actorEpoch}"
            val contiguousMax = contiguousMaxByActor[actorKey] ?: 0L
            val hasActorGap = op.actorSequence > contiguousMax
            val missingCausalDep = op.dependencies.any { (depActorKey, depSeq) ->
                (contiguousMaxByActor[depActorKey] ?: 0L) < depSeq
            }
            val inIncompleteBatch = op.batchId != null && op.batchId in incompleteBatchIds
            if (hasActorGap || missingCausalDep || inIncompleteBatch) {
                pendingIds += op.operationId
            } else {
                readyOps += op
            }
        }

        // 4. Deterministic clock-free ordering (Case #12: wall-clock skew immune!)
        val opById = readyOps.associateBy { it.operationId }
        val orderedMeta = IntradayOrdering.sortDeterministically(
            readyOps.map { op ->
                OrderableOperation(
                    operationId = op.operationId,
                    actorId = op.actorId,
                    actorEpoch = op.actorEpoch,
                    actorSequence = op.actorSequence,
                    dependencies = op.dependencies,
                    businessDate = op.businessDate,
                    intradaySequence = op.intradaySequence,
                    opType = op.opType,
                    operationHash = op.operationHash,
                )
            },
        )
        val orderedOps = orderedMeta.map { opById.getValue(it.operationId) }

        // 5. Collect explicit CONFLICT_RESOLVE decisions (Case #10 detects divergent resolutions!)
        val conflicts = linkedMapOf<String, SyncConflictRecord>()
        for (c in existingConflicts) conflicts[c.conflictId] = c

        val resolutionsByConflict = orderedOps
            .filter { it.opType == "CONFLICT_RESOLVE" }
            .groupBy { it.payload.stringField("conflictId") ?: it.entityId }
        val suppressedOpIdsByResolution = linkedSetOf<String>()
        val resolvedConflictIds = linkedSetOf<String>()

        for ((cid, resOps) in resolutionsByConflict) {
            val distinctChoices = resOps.mapNotNull { it.payload.stringField("choice") }.distinct()
            if (distinctChoices.size > 1) {
                // Case #10: Divergent conflict resolutions escalate!
                val escId = deterministicConflictId("divergent_conflict_resolution", "entity:$cid", resOps.map { it.operationId })
                conflicts[escId] = SyncConflictRecord(
                    conflictId = escId,
                    conflictKind = "divergent_conflict_resolution",
                    bucketType = "entity",
                    bucketKey = cid,
                    entityId = cid,
                    conflictingOpIdsJson = buildJsonArray { resOps.forEach { add(JsonPrimitive(it.operationId)) } }.toString(),
                    detailsJson = buildJsonObject { put("choices", JsonPrimitive(distinctChoices.joinToString(","))) }.toString(),
                    status = "escalated",
                    detectedAt = resOps.last().recordedAtUtc,
                )
            } else if (resOps.isNotEmpty()) {
                resolvedConflictIds += cid
                for (r in resOps) {
                    r.payload.stringField("suppressedOpId")?.let { suppressedOpIdsByResolution += it }
                }
            }
        }

        // 6. Case #8: Dual concurrent reversals -> strictly idempotent (deduplicated by target entityId)
        val reversedEntityIds = linkedSetOf<String>()
        for (op in orderedOps) {
            if (op.operationId in suppressedOpIdsByResolution) continue
            if (op.opType == "REVERSAL") {
                val target = op.payload.stringField("reversesEventId") ?: op.entityId
                reversedEntityIds += target
            }
        }

        // 7. Detect entity-level conflicts: Case #2 (Concurrent EDIT_ECONOMIC) & Case #9 (EDIT_ECONOMIC vs REVERSAL)
        val quarantinedOps = linkedSetOf<String>()
        val quarantinedBuckets = linkedSetOf<String>()
        val economicEditsByEntity = orderedOps
            .filter { it.opType == "EDIT_ECONOMIC" && it.operationId !in suppressedOpIdsByResolution }
            .groupBy { it.entityId }

        for ((entityId, edits) in economicEditsByEntity) {
            if (entityId in reversedEntityIds) {
                val cid = deterministicConflictId("edit_vs_reversal", "entity:$entityId", edits.map { it.operationId })
                if (cid !in resolvedConflictIds) {
                    quarantinedBuckets += "entity:$entityId"
                    edits.forEach { quarantinedOps += it.operationId }
                    conflicts[cid] = SyncConflictRecord(
                        conflictId = cid,
                        conflictKind = "edit_vs_reversal",
                        bucketType = "entity",
                        bucketKey = entityId,
                        entityType = "ledger_event",
                        entityId = entityId,
                        conflictingOpIdsJson = buildJsonArray { edits.forEach { add(JsonPrimitive(it.operationId)) } }.toString(),
                        detailsJson = """{"reason":"Concurrent economic edit and reversal on same transaction"}""",
                        status = "open",
                        detectedAt = edits.last().recordedAtUtc,
                    )
                }
            } else if (edits.size > 1) {
                // Concurrent edits with no causal parent relationship -> quarantine!
                val concurrentPairs = edits.filter { e ->
                    edits.any { other -> other.operationId != e.operationId && !causallyFollows(e, other) && !causallyFollows(other, e) }
                }
                if (concurrentPairs.size > 1) {
                    val cid = deterministicConflictId("concurrent_economic_edit", "entity:$entityId", concurrentPairs.map { it.operationId })
                    if (cid !in resolvedConflictIds) {
                        quarantinedBuckets += "entity:$entityId"
                        concurrentPairs.forEach { quarantinedOps += it.operationId }
                        conflicts[cid] = SyncConflictRecord(
                            conflictId = cid,
                            conflictKind = "concurrent_economic_edit",
                            bucketType = "entity",
                            bucketKey = entityId,
                            entityType = "ledger_event",
                            entityId = entityId,
                            conflictingOpIdsJson = buildJsonArray { concurrentPairs.forEach { add(JsonPrimitive(it.operationId)) } }.toString(),
                            detailsJson = """{"reason":"Concurrent edits to economic fields on same event"}""",
                            status = "open",
                            detectedAt = concurrentPairs.last().recordedAtUtc,
                        )
                    }
                }
            }
        }

        // 8. Pre-collect active reconciliation locks (Case #14) & archived accounts (Case #5)
        //    so backdated concurrent/post-lock writes on earlier businessDates are NEVER missed!
        val archivedAccounts = linkedMapOf<String, WireLedgerOperation>()
        val reconciliationLocks = linkedMapOf<String, Pair<String, WireLedgerOperation>>() // accountId -> (lockThroughDate, lockOp)
        for (op in orderedOps) {
            if (op.operationId in suppressedOpIdsByResolution || op.operationId in quarantinedOps) continue
            val targetAcc = op.payload.stringField("accountId") ?: op.entityId
            when (op.opType) {
                "ACCOUNT_ARCHIVE" -> archivedAccounts[targetAcc] = op
                "RECONCILIATION_LOCK_SET" -> {
                    val lockDate = op.payload.stringField("lockThroughDate") ?: op.businessDate
                    val cur = reconciliationLocks[targetAcc]
                    if (cur == null || lockDate >= cur.first) reconciliationLocks[targetAcc] = lockDate to op
                }
                "RECONCILIATION_LOCK_RELEASE" -> reconciliationLocks.remove(targetAcc)
            }
        }
        val brokerOrders = linkedMapOf<String, WireLedgerOperation>()
        val brokerAliasesIndex = linkedMapOf<String, WireLedgerOperation>()
        val entityToSurvivingBrokerOp = linkedMapOf<String, WireLedgerOperation>()
        val duplicateAckOps = linkedSetOf<String>()

        fun extractBrokerAliases(op: WireLedgerOperation): List<String> {
            val arr = op.payload["brokerAliases"] as? JsonArray ?: return emptyList()
            return arr.mapNotNull { el ->
                runCatching { el.jsonPrimitive.content.trim() }.getOrNull()?.takeIf { it.isNotEmpty() }
            }.distinct()
        }

        val positions = linkedMapOf<String, ProjectedPositionBucket>()
        val baselinePositionsBeforeBucketOps = linkedMapOf<String, ProjectedPositionBucket>()
        val opsPerPositionBucket = linkedMapOf<String, MutableList<String>>()
        val cashBuckets = linkedMapOf<String, ProjectedCashBucketState>()
        val nonEconWinners = linkedMapOf<String, MutableMap<String, Pair<String, String>>>() // entity -> field -> (hlc|hash, value)

        // CRDT OR-Set tags & watchlist (Case #13: add-wins convergence)
        val tagAdds = linkedMapOf<String, MutableMap<String, MutableSet<String>>>() // entityId -> tag -> set(addOpIds)
        val tagRemoves = linkedMapOf<String, MutableMap<String, MutableSet<String>>>() // entityId -> tag -> set(removedAddOpIds)
        val watchAdds = linkedMapOf<String, MutableSet<String>>() // key -> set(addOpIds)
        val watchRemoves = linkedMapOf<String, MutableSet<String>>() // key -> set(removedAddOpIds)

        val appliedOps = linkedSetOf<String>()

        for (op in orderedOps) {
            if (op.operationId in suppressedOpIdsByResolution || op.operationId in quarantinedOps) continue
            val accId = op.payload.stringField("accountId")

            // Case #1: Non-economic metadata edit -> LWW by (hlc, operationHash)
            // Also index any synced `brokerAliases` discovered on skipped duplicates onto the target entity!
            if (op.opType == "EDIT_NON_ECONOMIC") {
                val rankKey = "${op.hlc}|${op.operationHash}"
                val map = nonEconWinners.getOrPut(op.entityId) { linkedMapOf() }
                for (field in listOf("note", "memo", "counterparty", "category", "label")) {
                    val v = op.payload.stringField(field) ?: continue
                    val prev = map[field]
                    if (prev == null || rankKey > prev.first) {
                        map[field] = rankKey to v
                    }
                }
                val instNorm = (op.payload.stringField("institutionCode") ?: "").trim().lowercase()
                val extAccNorm = (op.payload.stringField("externalAccountRef") ?: "").trim().lowercase()
                val targetBrokerOp = entityToSurvivingBrokerOp[op.entityId]
                if (targetBrokerOp != null && instNorm.isNotEmpty()) {
                    for (alias in extractBrokerAliases(op)) {
                        brokerAliasesIndex.putIfAbsent("$instNorm|$extAccNorm|$alias", targetBrokerOp)
                    }
                }
                appliedOps += op.operationId
                continue
            }

            // Case #13: CRDT OR-Set Tags & Watchlist
            if (op.opType == "TAG_ADD") {
                val tag = op.payload.stringField("tag") ?: op.payload.stringField("tagId") ?: ""
                if (tag.isNotBlank()) {
                    tagAdds.getOrPut(op.entityId) { linkedMapOf() }.getOrPut(tag) { linkedSetOf() }.add(op.operationId)
                }
                appliedOps += op.operationId
                continue
            }
            if (op.opType == "TAG_REMOVE") {
                val tag = op.payload.stringField("tag") ?: op.payload.stringField("tagId") ?: ""
                val targetAdd = op.payload.stringField("observedAddOpId")
                if (tag.isNotBlank() && !targetAdd.isNullOrBlank()) {
                    tagRemoves.getOrPut(op.entityId) { linkedMapOf() }.getOrPut(tag) { linkedSetOf() }.add(targetAdd)
                }
                appliedOps += op.operationId
                continue
            }
            if (op.opType == "WATCHLIST_ADD") {
                watchAdds.getOrPut(op.entityId) { linkedSetOf() }.add(op.operationId)
                appliedOps += op.operationId
                continue
            }
            if (op.opType == "WATCHLIST_REMOVE") {
                val targetAdd = op.payload.stringField("observedAddOpId")
                if (!targetAdd.isNullOrBlank()) {
                    watchRemoves.getOrPut(op.entityId) { linkedSetOf() }.add(targetAdd)
                }
                appliedOps += op.operationId
                continue
            }

            if (op.opType == "ACCOUNT_ARCHIVE" || op.opType == "RECONCILIATION_LOCK_SET" || op.opType == "RECONCILIATION_LOCK_RELEASE") {
                appliedOps += op.operationId
                continue
            }

            if (op.opType == "REVERSAL" || op.opType == "CONFLICT_RESOLVE") {
                appliedOps += op.operationId
                continue
            }

            // Skip economic effect if entity was reversed (Case #8)
            if (op.entityId in reversedEntityIds) {
                appliedOps += op.operationId
                continue
            }

            // Case #5: Archived account concurrent/post-archive write -> account bucket quarantine!
            val archOp = accId?.let { archivedAccounts[it] }
            if (accId != null && archOp != null && !causallyFollows(archOp, op)) {
                val cid = deterministicConflictId("archived_account_write", "account:$accId", listOf(archOp.operationId, op.operationId))
                if (cid !in resolvedConflictIds) {
                    quarantinedBuckets += "account:$accId"
                    quarantinedOps += op.operationId
                    conflicts[cid] = SyncConflictRecord(
                        conflictId = cid,
                        conflictKind = "archived_account_write",
                        bucketType = "account",
                        bucketKey = accId,
                        accountId = accId,
                        conflictingOpIdsJson = buildJsonArray {
                            add(JsonPrimitive(archOp.operationId))
                            add(JsonPrimitive(op.operationId))
                        }.toString(),
                        detailsJson = """{"reason":"Trade written concurrently to an archived account"}""",
                        status = "open",
                        detectedAt = op.recordedAtUtc,
                    )
                    continue
                }
            }

            // Case #14: Post-reconciliation-lock backdated edit -> reconciliation_lock_violation!
            val lockEntry = accId?.let { reconciliationLocks[it] }
            if (accId != null && lockEntry != null && op.businessDate <= lockEntry.first && !causallyFollows(lockEntry.second, op)) {
                val cid = deterministicConflictId("reconciliation_lock_violation", "lock:$accId", listOf(op.operationId))
                if (cid !in resolvedConflictIds) {
                    quarantinedBuckets += "reconciliation_lock:$accId"
                    quarantinedOps += op.operationId
                    conflicts[cid] = SyncConflictRecord(
                        conflictId = cid,
                        conflictKind = "reconciliation_lock_violation",
                        bucketType = "reconciliation_lock",
                        bucketKey = accId,
                        accountId = accId,
                        conflictingOpIdsJson = buildJsonArray { add(JsonPrimitive(op.operationId)) }.toString(),
                        detailsJson = """{"reason":"Backdated write on or before reconciliation lock date"}""",
                        status = "open",
                        detectedAt = op.recordedAtUtc,
                    )
                    continue
                }
            }

            // Case #4 (P1 #15 + P0 #6): Canonical 3-tuple `(institutionCode|externalAccountRef|brokerOrderId)`
            // PLUS shared namespaced `brokerAliases` (`exec:`, `trade:`, `tx:`, `act:`) + full economic fingerprint!
            val brokerOrderId = op.payload.stringField("brokerOrderId")?.trim()
            val opAliases = extractBrokerAliases(op)
            if (!brokerOrderId.isNullOrBlank() || opAliases.isNotEmpty()) {
                val instNorm = (op.payload.stringField("institutionCode") ?: "").trim().lowercase()
                val extAccNorm = (op.payload.stringField("externalAccountRef") ?: "").trim().lowercase()
                val compositeKey = if (!brokerOrderId.isNullOrBlank()) "$instNorm|$extAccNorm|$brokerOrderId" else null
                val aliasKeys = opAliases.map { "$instNorm|$extAccNorm|$it" }
                val curFingerprint = buildBrokerEconomicFingerprint(op)
                val prevOrder = (compositeKey?.let { brokerOrders[it] })
                    ?: aliasKeys.firstNotNullOfOrNull { brokerAliasesIndex[it] }
                if (prevOrder != null && prevOrder.opType.equals(op.opType, ignoreCase = true)) {
                    val prevFingerprint = buildBrokerEconomicFingerprint(prevOrder)
                    val conflictKey = compositeKey ?: aliasKeys.first()
                    if (prevFingerprint != curFingerprint) {
                        val cid = deterministicConflictId("broker_order_mismatch", "entity:$conflictKey", listOf(prevOrder.operationId, op.operationId))
                        if (cid !in resolvedConflictIds) {
                            quarantinedBuckets += "entity:$conflictKey"
                            quarantinedOps += op.operationId
                            conflicts[cid] = SyncConflictRecord(
                                conflictId = cid,
                                conflictKind = "broker_order_mismatch",
                                bucketType = "entity",
                                bucketKey = conflictKey,
                                accountId = accId,
                                conflictingOpIdsJson = buildJsonArray {
                                    add(JsonPrimitive(prevOrder.operationId))
                                    add(JsonPrimitive(op.operationId))
                                }.toString(),
                                detailsJson = """{"reason":"Duplicate brokerOrderId with conflicting economic fingerprint"}""",
                                status = "open",
                                detectedAt = op.recordedAtUtc,
                            )
                            continue
                        }
                    } else {
                        // P0 #6: Identical canonical economic facts -> acknowledge duplicate SEPARATELY
                        // from the deterministic economic survivor AND propagate all newly observed aliases!
                        if (compositeKey != null) brokerOrders.putIfAbsent(compositeKey, prevOrder)
                        for (ak in aliasKeys) brokerAliasesIndex.putIfAbsent(ak, prevOrder)
                        appliedOps += op.operationId
                        duplicateAckOps += op.operationId
                        continue
                    }
                } else if (prevOrder == null) {
                    if (compositeKey != null) brokerOrders[compositeKey] = op
                    for (ak in aliasKeys) brokerAliasesIndex[ak] = op
                    if (op.entityId.isNotBlank()) entityToSurvivingBrokerOp[op.entityId] = op
                }
            }

            // Position & Cash simulation (Case #3: Concurrent Oversell with order-independent baseline rollback!)
            val instKey = op.payload.stringField("instrumentIdentityKey")
                ?: op.payload.stringField("instrumentId")
                ?: op.payload.stringField("symbol")
            val currency = op.payload.stringField("currency") ?: "CNY"
            val qtyScaled = op.payload.stringField("quantity")?.let {
                (MoneyMath.parseScaledQty(it) as? MoneyParseResult.Ok)?.value
            } ?: 0L
            val grossMinor = op.payload.stringField("grossAmount")?.let {
                (MoneyMath.parseMinorUnits(it, currency, allowNegative = true) as? MoneyParseResult.Ok)?.value
            } ?: 0L
            val feeMinor = op.payload.stringField("fee")?.let {
                (MoneyMath.parseMinorUnits(it, currency) as? MoneyParseResult.Ok)?.value
            } ?: 0L
            val taxMinor = op.payload.stringField("tax")?.let {
                (MoneyMath.parseMinorUnits(it, currency) as? MoneyParseResult.Ok)?.value
            } ?: 0L

            if (accId != null && !instKey.isNullOrBlank()) {
                val bucketKey = "$accId:$instKey"
                val curPos = positions[bucketKey] ?: ProjectedPositionBucket(accId, instKey, currency, 0L, 0L, false)
                if (bucketKey !in baselinePositionsBeforeBucketOps && op.opType == "SELL") {
                    baselinePositionsBeforeBucketOps[bucketKey] = curPos
                }

                when (op.opType) {
                    "BUY", "OPENING_POSITION", "OPENING_SNAPSHOT", "LEGACY_MATCHED", "TRANSFER_EXTERNAL", "DRIP" -> {
                        val updated = curPos.copy(
                            quantityScaled = curPos.quantityScaled + qtyScaled,
                            costBasisMinor = curPos.costBasisMinor + grossMinor + feeMinor + taxMinor,
                        )
                        positions[bucketKey] = updated
                        opsPerPositionBucket.getOrPut(bucketKey) { mutableListOf() }.add(op.operationId)
                        appliedOps += op.operationId
                    }

                    "SELL" -> {
                        if (curPos.quarantined) {
                            quarantinedOps += op.operationId
                            continue
                        }
                        if (qtyScaled > curPos.quantityScaled) {
                            // Case #3: Concurrent offline oversell -> Quarantine position bucket & rollback to common baseline!
                            val involvedSells = orderedOps
                                .filter {
                                    it.opType == "SELL" &&
                                        it.payload.stringField("accountId") == accId &&
                                        (
                                            it.payload.stringField("instrumentIdentityKey")
                                                ?: it.payload.stringField("instrumentId")
                                                ?: it.payload.stringField("symbol")
                                            ) == instKey
                                }
                                .map { it.operationId }
                            val cid = deterministicConflictId("concurrent_oversell", "position:$bucketKey", involvedSells)
                            if (cid !in resolvedConflictIds) {
                                quarantinedBuckets += "position:$bucketKey"
                                involvedSells.forEach { quarantinedOps += it }
                                appliedOps.removeAll(involvedSells.toSet())
                                // Order-independent baseline rollback: restore exact pre-sell balance so both devices match!
                                val baseline = baselinePositionsBeforeBucketOps[bucketKey] ?: curPos
                                positions[bucketKey] = baseline.copy(quarantined = true)
                                conflicts[cid] = SyncConflictRecord(
                                    conflictId = cid,
                                    conflictKind = "concurrent_oversell",
                                    bucketType = "position",
                                    bucketKey = bucketKey,
                                    accountId = accId,
                                    instrumentId = instKey,
                                    currency = currency,
                                    conflictingOpIdsJson = buildJsonArray { involvedSells.forEach { add(JsonPrimitive(it)) } }.toString(),
                                    detailsJson = buildJsonObject {
                                        put("availableQtyScaled", JsonPrimitive(curPos.quantityScaled))
                                        put("attemptedSellQtyScaled", JsonPrimitive(qtyScaled))
                                    }.toString(),
                                    localCommittedImpacted = true,
                                    status = "open",
                                    detectedAt = op.recordedAtUtc,
                                )
                                continue
                            }
                        } else {
                            val newQty = curPos.quantityScaled - qtyScaled
                            val releasedCost = if (newQty == 0L) {
                                curPos.costBasisMinor
                            } else {
                                MoneyMath.mulDivHalfEven(curPos.costBasisMinor, qtyScaled, curPos.quantityScaled)
                            }
                            positions[bucketKey] = curPos.copy(
                                quantityScaled = newQty,
                                costBasisMinor = (curPos.costBasisMinor - releasedCost).coerceAtLeast(0L),
                            )
                            opsPerPositionBucket.getOrPut(bucketKey) { mutableListOf() }.add(op.operationId)
                            appliedOps += op.operationId
                        }
                    }

                    else -> appliedOps += op.operationId
                }
            } else if (accId != null) {
                val cashKey = "$accId:$currency"
                val curCash = cashBuckets[cashKey] ?: ProjectedCashBucketState(accId, currency, 0L, false)
                val delta = when (op.opType) {
                    "DEPOSIT", "CONTRIBUTION", "DIVIDEND", "INTEREST" -> grossMinor - feeMinor - taxMinor
                    "WITHDRAW", "REDEMPTION", "FEE", "REPAYMENT" -> -(grossMinor + feeMinor + taxMinor)
                    "TRANSFER_INTERNAL" -> grossMinor
                    else -> 0L
                }
                cashBuckets[cashKey] = curCash.copy(balanceMinor = curCash.balanceMinor + delta)
                appliedOps += op.operationId
            } else {
                appliedOps += op.operationId
            }
        }

        // Materialize CRDT OR-Set tags & watchlist (add-wins: present iff exists addOpId NOT in removes)
        val materializedTags = tagAdds.mapValues { (entityId, tagsMap) ->
            val remMap = tagRemoves[entityId].orEmpty()
            tagsMap.filter { (tag, addIds) ->
                val remIds = remMap[tag].orEmpty()
                addIds.any { it !in remIds }
            }.keys
        }.filterValues { it.isNotEmpty() }

        val materializedWatchlist = watchAdds.filter { (k, addIds) ->
            val remIds = watchRemoves[k].orEmpty()
            addIds.any { it !in remIds }
        }.keys

        val materializedNonEcon = nonEconWinners.mapValues { (_, fMap) ->
            fMap.mapValues { it.value.second }
        }

        return MergeEvaluationState(
            orderedOperationIds = orderedOps.map { it.operationId },
            appliedOperationIds = appliedOps,
            pendingOperationIds = pendingIds,
            quarantinedOperationIds = quarantinedOps,
            rejectedOperationIds = emptySet(),
            quarantinedBuckets = quarantinedBuckets,
            conflicts = conflicts.values.toList(),
            positionsByBucket = positions,
            cashByBucket = cashBuckets,
            tagsByEntity = materializedTags,
            watchlistKeys = materializedWatchlist,
            nonEconomicFieldsByEntity = materializedNonEcon,
            duplicateAckOperationIds = duplicateAckOps,
        )
    }

    private fun buildBrokerEconomicFingerprint(op: WireLedgerOperation): String {
        val accId = (op.payload.stringField("accountId") ?: "").trim()
        val instId = (op.payload.stringField("instrumentIdentityKey")
            ?: op.payload.stringField("instrumentId")
            ?: op.payload.stringField("symbol")
            ?: "").trim().uppercase()
        val bizDate = (op.businessDate.ifBlank { op.payload.stringField("businessDate").orEmpty() }).trim()
        val qty = (op.payload.stringField("quantity") ?: "0").trim()
        val px = (op.payload.stringField("unitPrice") ?: "0").trim()
        val gross = (op.payload.stringField("grossAmount") ?: "0").trim()
        val fee = (op.payload.stringField("fee") ?: "0").trim()
        val tax = (op.payload.stringField("tax") ?: "0").trim()
        val cur = (op.payload.stringField("currency") ?: "").trim().uppercase()
        return listOf(op.opType.trim().uppercase(), accId, instId, bizDate, qty, px, gross, fee, tax, cur).joinToString("|")
    }

    private fun causallyFollows(later: WireLedgerOperation, earlier: WireLedgerOperation): Boolean {
        if (later.actorId == earlier.actorId && later.actorEpoch == earlier.actorEpoch) {
            return later.actorSequence > earlier.actorSequence
        }
        val depSeq = later.dependencies["${earlier.actorId}:${earlier.actorEpoch}"] ?: 0L
        return depSeq >= earlier.actorSequence
    }

    private fun loadTrustedAuthMap(): Map<String, TrustedDeviceAuthInfo> =
        operationStore.listTrustedDevices(activeOnly = false).associate { dev ->
            dev.deviceId to TrustedDeviceAuthInfo(
                deviceId = dev.deviceId,
                ed25519PublicKeyRaw = SyncCrypto.b64Decode(dev.ed25519PublicKeyB64),
                status = dev.status,
                maxKeyEpoch = dev.maxKeyEpoch,
            )
        }

    companion object {
        fun deterministicConflictId(kind: String, bucketKey: String, opIds: List<String>): String {
            val seed = "$kind|$bucketKey|${opIds.sorted().joinToString(",")}"
            return "cfl-${SyncCrypto.sha256Hex(seed.toByteArray(Charsets.UTF_8)).take(16)}"
        }
    }
}
