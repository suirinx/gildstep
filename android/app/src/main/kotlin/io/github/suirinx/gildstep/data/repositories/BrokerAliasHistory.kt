package io.github.suirinx.gildstep.data.repositories

import android.content.ContentValues
import android.database.sqlite.SQLiteDatabase
import io.github.suirinx.gildstep.sync.merge.BrokerPostingGroup
import io.github.suirinx.gildstep.sync.merge.MergeEngine
import io.github.suirinx.gildstep.sync.merge.MergeEvaluationState
import io.github.suirinx.gildstep.sync.merge.buildBrokerEconomicFingerprint
import io.github.suirinx.gildstep.sync.operations.WireLedgerOperation
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject

/** The evaluator only nominates a single, unambiguous legacy owner. */
internal fun pendingBrokerOwners(evaluation: MergeEvaluationState): Map<String, BrokerPostingGroup> =
    evaluation.brokerPostingGroups.mapNotNull { group -> group.pendingOwner?.let { it to group } }.toMap()

/** A reviewed reversal must end the whole disputed lifetime, including independent
 * copies previously booked on another peer. Otherwise a later full alias set would
 * reopen a mismatch between two already superseded operations. */
internal fun BrokerPostingGroup.reviewedCopies(
    byId: Map<String, WireLedgerOperation>,
): List<JsonObject> {
    val first = byId.getValue(operationIds.first())
    val fingerprint = buildBrokerEconomicFingerprint(first)
    if (operationIds.all { buildBrokerEconomicFingerprint(byId.getValue(it)) == fingerprint }) return emptyList()
    val bucket = listOf(institutionCode, externalAccountRef, first.opType, first.entityId).joinToString("|")
    val cid = MergeEngine.deterministicConflictId("broker_order_mismatch", "entity:$bucket", operationIds)
    return operationIds.drop(1).map { copy ->
        buildJsonObject {
            put("conflictId", JsonPrimitive(cid))
            put("action", JsonPrimitive("keep_specific_ops"))
            put("conflictingOpIds", JsonArray(operationIds.sorted().map { JsonPrimitive(it) }))
            put("winningOpIds", JsonArray(listOf(JsonPrimitive(first.operationId))))
            put("suppressedOpId", JsonPrimitive(copy))
        }
    }
}

/** Complete statement-local links before posting even the first row. The row with both
 * identifiers can come after a single-ID copy, or after another overlapping bridge. */
internal fun statementAliasComponents(
    rows: List<RecordEconomicEventInput>,
    aliasesOf: (RecordEconomicEventInput) -> List<String>,
): List<List<String>> {
    data class ScopedKey(val institution: String, val account: String, val type: String, val alias: String)
    val keys = rows.map(aliasesOf)
    if (keys.none { it.size > 1 }) return keys
    val parent = IntArray(rows.size) { it }
    fun root(index: Int): Int {
        var node = index
        while (parent[node] != node) {
            parent[node] = parent[parent[node]]
            node = parent[node]
        }
        return node
    }
    val first = hashMapOf<ScopedKey, Int>()
    for ((index, input) in rows.withIndex()) {
        for (alias in keys[index]) {
            val key = ScopedKey(
                input.institutionCode.orEmpty().trim(), input.externalAccountRef.orEmpty().trim(),
                input.eventType.trim().uppercase(), alias,
            )
            val other = first.getOrPut(key) { index }
            parent[root(index)] = root(other)
        }
    }
    val components = rows.indices.groupBy(::root).mapValues { (_, members) -> members.flatMap { keys[it] }.distinct() }
    return rows.indices.map { components.getValue(root(it)) }
}

/** Preserve the causal edge from a replacement to the cancellation it actually observed. */
internal fun SQLiteDatabase.eventDependencies(eventId: String, reversals: Boolean = false): Map<String, Long> {
    val predicate = if (reversals) {
        "e.reverses_event_id = ? AND e.materialized_status = 'active' AND op.op_type = 'REVERSAL'"
    } else {
        "e.id = ?"
    }
    return rawQuery(
        """
        SELECT op.actor_id, op.actor_epoch, MAX(op.actor_seq)
        FROM ledger_events e JOIN ledger_operations op ON op.operation_id = e.source_operation_id
        WHERE $predicate GROUP BY op.actor_id, op.actor_epoch
        """.trimIndent(),
        arrayOf(eventId),
    ).use { c ->
        buildMap {
            while (c.moveToNext()) put("${c.getString(0)}:${c.getInt(1)}", c.getLong(2))
        }
    }
}

internal fun SQLiteDatabase.brokerAliasesOf(eventId: String): List<String> = rawQuery(
    "SELECT alias_key FROM broker_id_aliases WHERE event_id = ? ORDER BY alias_key",
    arrayOf(eventId),
).use { c ->
    buildList {
        while (c.moveToNext()) add(c.getString(0).substringAfter('|'))
    }
}

/** The target determines both scope and type. A metadata edit cannot reserve a different account's IDs. */
internal fun SQLiteDatabase.reserveBrokerAliases(
    institution: String,
    account: String,
    eventId: String,
    aliases: List<String>,
): Boolean {
    val type = rawQuery(
        """
        SELECT event_type FROM ledger_events WHERE id = ? AND institution_code = ?
            AND COALESCE(external_account_ref, '') = ?
        """.trimIndent(),
        arrayOf(eventId, institution, account),
    ).use { if (it.moveToFirst()) it.getString(0) else return false }
    var changed = false
    for (alias in aliases) {
        val values = ContentValues().apply {
            put("institution_code", institution)
            put("external_account_ref", account)
            put("alias_key", "$type|$alias")
            put("event_id", eventId)
        }
        if (insertWithOnConflict("broker_pending_aliases", null, values, SQLiteDatabase.CONFLICT_IGNORE) != -1L) {
            changed = true
        }
    }
    return changed
}

/** Explicit reversal ends the dispute. Keep the identifiers together for the next lifetime,
 * without allowing a replayed edit to steal an alias from a newer posting. */
internal fun SQLiteDatabase.releaseReversedBrokerClaims() {
    execSQL(
        """
        INSERT OR IGNORE INTO broker_id_aliases(institution_code, external_account_ref, alias_key, event_id)
        SELECT p.institution_code, p.external_account_ref, p.alias_key, p.event_id
        FROM broker_pending_aliases p JOIN ledger_events e ON e.id = p.event_id
        WHERE e.materialized_status = 'reversed'
        """.trimIndent(),
    )
    execSQL(
        "DELETE FROM broker_pending_aliases WHERE EXISTS (SELECT 1 FROM ledger_events e WHERE e.id = event_id AND e.materialized_status = 'reversed')",
    )
}
