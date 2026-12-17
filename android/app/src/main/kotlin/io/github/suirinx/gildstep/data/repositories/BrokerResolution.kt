package io.github.suirinx.gildstep.data.repositories

import android.database.sqlite.SQLiteDatabase
import io.github.suirinx.gildstep.model.SyncConflictRecord
import io.github.suirinx.gildstep.sync.merge.BrokerPostingGroup
import io.github.suirinx.gildstep.sync.merge.MergeEngine
import io.github.suirinx.gildstep.sync.merge.MergeEvaluationState
import io.github.suirinx.gildstep.sync.merge.brokerPostingGroups
import io.github.suirinx.gildstep.sync.merge.buildBrokerEconomicFingerprint
import io.github.suirinx.gildstep.sync.operations.OperationStore
import io.github.suirinx.gildstep.sync.operations.WireLedgerOperation
import io.github.suirinx.gildstep.sync.operations.stringField
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

internal data class BrokerResolution(
    val conflictId: String,
    val originalConflictId: String,
    val posting: BrokerPostingGroup,
    val winner: String,
    val operation: WireLedgerOperation,
) {
    val explicitDecision: JsonObject get() = JsonObject(operation.payload + mapOf(
        "action" to JsonPrimitive(operation.payload.stringField("action")
            ?: operation.payload.stringField("choice")?.lowercase() ?: "keep_specific_ops"),
        "conflictingOpIds" to (operation.payload["conflictingOpIds"] ?: JsonArray(posting.operationIds.sorted().map { JsonPrimitive(it) })),
        "winningOpIds" to JsonArray(listOf(JsonPrimitive(winner))),
    ))
}

private fun JsonObject.ids(field: String): List<String>? =
    (this[field] as? JsonArray)?.map { (it as? JsonPrimitive)?.content ?: return null }

internal data class DisputedBrokerAlias(val institution: String, val account: String, val type: String, val alias: String)

/** A quarantined peer operation may never have had a local ledger event or alias row. */
internal fun SQLiteDatabase.disputedBrokerAliases(store: OperationStore): Set<DisputedBrokerAlias> {
    val disputed = rawQuery(
        "SELECT conflicting_op_ids_json FROM sync_conflicts WHERE conflict_kind = 'broker_order_mismatch' AND status IN ('open', 'escalated')",
        null,
    ).use { rows ->
        buildSet {
            while (rows.moveToNext()) {
                for (id in Json.parseToJsonElement(rows.getString(0)) as JsonArray) add((id as JsonPrimitive).content)
            }
        }
    }
    if (disputed.isEmpty()) return emptySet()
    val ready = rawQuery(
        "SELECT operation_id FROM ledger_operations WHERE apply_status IN ('applied', 'quarantined')", null,
    ).use { rows -> buildSet { while (rows.moveToNext()) add(rows.getString(0)) } }
    val ops = store.listAllOperations().filter { it.operationId in ready }
    val byId = ops.associateBy { it.operationId }
    return buildSet {
        for (group in brokerPostingGroups(ops)) {
            if (group.operationIds.none(disputed::contains)) continue
            val first = byId.getValue(group.operationIds.first())
            val type = if (first.isStandaloneWithholding()) WITHHOLDING else first.opType.uppercase()
            for (alias in group.aliases) {
                add(DisputedBrokerAlias(group.institutionCode.lowercase(), group.externalAccountRef.lowercase(), type, alias))
            }
        }
    }
}

// Choices in older operations are relative to the actor making the decision, never the receiver.
private fun WireLedgerOperation.selectedBrokerOperation(members: List<WireLedgerOperation>): String? {
    if ("winningOpIds" in payload) {
        return payload.ids("winningOpIds")?.singleOrNull()?.takeIf { id -> members.any { it.operationId == id } }
    }
    val keepLocal = when ((payload.stringField("choice") ?: payload.stringField("action"))?.uppercase()) {
        "KEEP_LOCAL" -> true
        "KEEP_REMOTE" -> false
        else -> return null
    }
    val candidates = members.filter { (it.actorId == actorId) == keepLocal }
    if (candidates.map(::buildBrokerEconomicFingerprint).distinct().size != 1) return null
    return candidates.minBy { it.operationId }.operationId
}

internal data class BrokerDecisions(
    val resolved: List<BrokerResolution> = emptyList(),
    val disputed: Map<SyncConflictRecord, List<String>> = emptyMap(),
)

private fun WireLedgerOperation.observes(other: WireLedgerOperation): Boolean =
    if (actorId == other.actorId && actorEpoch == other.actorEpoch) actorSequence > other.actorSequence
    else (dependencies["${other.actorId}:${other.actorEpoch}"] ?: 0L) >= other.actorSequence

/** Match the original decision by membership. Only copies economically identical
 * to its winner may join later without another review. */
internal fun brokerResolutions(
    byId: Map<String, WireLedgerOperation>,
    evaluation: MergeEvaluationState,
): BrokerDecisions {
    val decisions = byId.values.filter {
        it.opType == "CONFLICT_RESOLVE" && it.operationId in evaluation.appliedOperationIds &&
            (it.payload.stringField("choice") ?: it.payload.stringField("action"))?.uppercase() !in
            setOf("KEEP_BOTH", "RECONCILE_SNAPSHOT")
    }
    if (decisions.isEmpty()) return BrokerDecisions()
    val byConflict = decisions.groupBy { it.payload.stringField("conflictId") ?: it.entityId }
    val byMember = decisions.flatMap { op -> op.payload.ids("conflictingOpIds").orEmpty().map { it to op } }
        .groupBy({ it.first }, { it.second })
    val disputed = mutableMapOf<SyncConflictRecord, List<String>>()
    val ordered = brokerOperationsWithPendingLinks(byId, evaluation)
    val resolved = brokerPostingGroups(ordered).mapNotNull { posting ->
        val ids = posting.operationIds
        if (ids.size < 2) return@mapNotNull null
        val members = ids.map { byId.getValue(it) }
        if (members.map(::buildBrokerEconomicFingerprint).distinct().size == 1) return@mapNotNull null
        val first = members.first()
        fun bucket(op: WireLedgerOperation) =
            listOf(posting.institutionCode, posting.externalAccountRef, op.opType, op.entityId).joinToString("|")
        val key = bucket(first)
        val cid = MergeEngine.deterministicConflictId("broker_order_mismatch", "entity:$key", ids)
        val candidates = ids.flatMap { byMember[it].orEmpty() }.distinctBy { it.operationId }.filter { op ->
            val declared = op.payload.ids("conflictingOpIds").orEmpty()
            declared.distinct().size >= 2 && ids.containsAll(declared)
        } + byConflict[cid].orEmpty().filter { "conflictingOpIds" !in it.payload }
        val matches = candidates.filter { op -> candidates.none { it.observes(op) } }
        if (matches.isEmpty()) return@mapNotNull null
        val winner = matches.map { op ->
            op.selectedBrokerOperation(op.payload.ids("conflictingOpIds")?.map(byId::getValue) ?: members)
        }.distinct().singleOrNull()
        val covered = matches.flatMap { it.payload.ids("conflictingOpIds") ?: ids }.toSet()
        if (winner == null || members.any { it.operationId !in covered &&
                buildBrokerEconomicFingerprint(it) != buildBrokerEconomicFingerprint(byId.getValue(winner)) }) {
            val conflict = SyncConflictRecord(
                conflictId = cid, conflictKind = "broker_order_mismatch", bucketType = "entity", bucketKey = key,
                accountId = first.payload.stringField("accountId"),
                conflictingOpIdsJson = JsonArray(ids.map { JsonPrimitive(it) }).toString(),
                detailsJson = """{"reason":"Broker decisions require renewed review"}""",
                status = "open", detectedAt = first.recordedAtUtc,
            )
            disputed[conflict] = ids
            return@mapNotNull null
        }
        val original = members.filter { it.operationId in covered }
        val originalCid = MergeEngine.deterministicConflictId(
            "broker_order_mismatch", "entity:${bucket(original.first())}", original.map { it.operationId },
        )
        BrokerResolution(cid, originalCid, posting, winner, matches.minBy { it.operationHash })
    }
    return BrokerDecisions(resolved, disputed)
}

internal fun SQLiteDatabase.persistBrokerResolution(resolution: BrokerResolution) {
    execSQL(
        """
        UPDATE sync_conflicts SET status = 'resolved', resolution_op_id = ?, resolved_decision_json = ?, resolved_at = ?
        WHERE conflict_id IN (?, ?) AND conflict_kind = 'broker_order_mismatch'
        """.trimIndent(),
        arrayOf(resolution.operation.operationId, resolution.explicitDecision.toString(),
            resolution.operation.recordedAtUtc, resolution.conflictId, resolution.originalConflictId),
    )
    for (id in resolution.posting.operationIds) {
        execSQL("UPDATE ledger_operations SET apply_status = 'applied', quarantine_conflict_id = NULL WHERE operation_id = ?", arrayOf(id))
    }
}

/** A suppressed execution has been consumed, not left waiting behind a sequence gap. */
internal fun SQLiteDatabase.refreshDecidedCursors(store: OperationStore, actors: Set<Pair<String, Int>>) {
    for ((actor, epoch) in actors) {
        val metrics = store.computeFiveStateCursorMetrics(actor, epoch)
        execSQL(
            """
            UPDATE sync_cursors SET applied_seq = ?, pending_count = ?
            WHERE remote_actor_id = ? AND remote_actor_epoch = ? AND validated_seq >= ?
            """.trimIndent(),
            arrayOf<Any>(metrics.appliedSeq, metrics.pendingCount, actor, epoch, metrics.appliedSeq),
        )
    }
}
