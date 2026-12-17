package io.github.suirinx.gildstep.sync.merge

import io.github.suirinx.gildstep.sync.operations.WireLedgerOperation
import io.github.suirinx.gildstep.sync.operations.stringField
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive

/** A single posting and its duplicate copies. Only the latest lifetime owns the alias set. */
data class BrokerPostingGroup(
    val operationIds: List<String>,
    val institutionCode: String,
    val externalAccountRef: String,
    val aliases: List<String>,
    val reversed: Boolean,
    val pendingOwner: String? = null,
)

private data class BrokerScope(val institution: String, val account: String, val fee: Boolean)

internal fun WireLedgerOperation.reversalTarget(): String =
    payload.stringField("reversesEventId") ?: payload.stringField("reversesEntityId")
        ?: payload.stringField("targetEntityId") ?: entityId

internal fun String.isBrokerCashId() = (startsWith("tx:") || startsWith("act:")) && substringAfter(':').isNotBlank()

/** A statement can repeat its fee or tax as the gross cash amount. Count it only once. */
internal fun brokerCashGross(gross: Long, fee: Long, tax: Long): Long =
    if (fee == 0L && tax == 0L) kotlin.math.abs(gross) else 0L

internal fun WireLedgerOperation.hasBrokerCashId(): Boolean =
    (opType == "FEE" || opType == "DIVIDEND_TAX_ADJUSTMENT") &&
        field("institutionCode").isNotEmpty() && field("externalAccountRef").isNotEmpty() &&
        (brokerAliases().any { it.isBrokerCashId() } || field("brokerOrderId").ifEmpty { field("externalTxId") }.isBrokerCashId())

private fun WireLedgerOperation.brokerAliases(field: String = "brokerAliases"): List<String> =
    (payload[field] as? JsonArray).orEmpty().mapNotNull {
        (it as? JsonPrimitive)?.takeIf { value -> value.isString }?.content?.trim()?.takeIf(String::isNotEmpty)
    }

private fun WireLedgerOperation.field(name: String): String = payload.stringField(name).orEmpty().trim()

/** Resolve edits and transitive links before choosing any survivor, independent of arrival order. */
internal fun brokerPostingGroups(ordered: List<WireLedgerOperation>): List<BrokerPostingGroup> {
    val edits = ordered.filter {
        it.opType == "EDIT_NON_ECONOMIC" && ("brokerAliases" in it.payload || "pendingBrokerAliases" in it.payload)
    }
        .groupBy { it.payload.stringField("targetEntityId") ?: it.entityId }
    val pendingAnchors = hashSetOf<String>()
    val parent = hashMapOf<String, String>()
    fun root(id: String): String {
        var key = id
        while (parent.getValue(key) != key) {
            parent[key] = parent.getValue(parent.getValue(key))
            key = parent.getValue(key)
        }
        return key
    }
    val owner = hashMapOf<Pair<BrokerScope, String>, String>()
    val aliasesById = linkedMapOf<String, Set<String>>()
    val scopeById = hashMapOf<String, BrokerScope>()
    val brokerOps = mutableListOf<WireLedgerOperation>()
    for (op in ordered) {
        if (op.opType in setOf("EDIT_NON_ECONOMIC", "EDIT_ECONOMIC", "REVERSAL")) continue
        val updates = edits[op.entityId].orEmpty()
        val inst = op.field("institutionCode").ifEmpty { updates.firstOrNull()?.field("institutionCode").orEmpty() }
        val acct = op.field("externalAccountRef").ifEmpty { updates.firstOrNull()?.field("externalAccountRef").orEmpty() }
        val scope = BrokerScope(inst.lowercase(), acct.lowercase(), op.opType == "FEE")
        val aliases = op.brokerAliases().toMutableSet()
        for (edit in updates) {
            if (edit.field("institutionCode").ifEmpty { inst }.equals(inst, true) &&
                edit.field("externalAccountRef").ifEmpty { acct }.equals(acct, true)
            ) {
                aliases += edit.brokerAliases()
                val pending = edit.brokerAliases("pendingBrokerAliases")
                if (pending.isNotEmpty()) {
                    aliases += pending
                    pendingAnchors += op.operationId
                }
            }
        }
        if (aliases.isEmpty()) {
            val legacy = op.field("brokerOrderId").ifEmpty { op.field("externalTxId") }
            if (legacy.isBlank()) continue
            aliases += if (legacy.substringBefore(':') in setOf("exec", "trade", "act", "tx", "id") && ':' in legacy) legacy else "id:$legacy"
        }
        val id = op.operationId
        parent[id] = id
        aliasesById[id] = aliases
        scopeById[id] = BrokerScope(inst, acct, scope.fee)
        brokerOps += op
        for (alias in aliases) {
            // A fee may share an execution ID with its trade. A withholding also
            // claims the fee's cash ID so the debit is compared after grouping.
            owner.putIfAbsent(scope to alias, id)?.let { parent[root(id)] = root(it) }
            if (op.opType == "DIVIDEND_TAX_ADJUSTMENT" && inst.isNotEmpty() && acct.isNotEmpty() && alias.isBrokerCashId()) {
                owner.putIfAbsent(scope.copy(fee = true) to alias, id)?.let { parent[root(id)] = root(it) }
            }
        }
    }
    val reversals = ordered.filter { it.opType == "REVERSAL" }.groupBy { it.reversalTarget() }
    val observed by lazy { causalObservations(ordered) }
    val result = mutableListOf<BrokerPostingGroup>()
    for (component in brokerOps.groupBy { root(it.operationId) }.values) {
        val aliases = component.flatMap { aliasesById.getValue(it.operationId) }.distinct().sorted()
        val endings = component.flatMap { op -> reversals[op.entityId].orEmpty().map { op.operationId to it } }
        val generation = hashMapOf<String, Int>()
        if (component.size > 1 && endings.isNotEmpty()) {
            // Longest chain of observed reversals. Independent reversals of two concurrent
            // copies end just one lifetime, even for backdated replacements.
            for (op in component.sortedBy { observed[it.operationId]?.rank ?: Int.MAX_VALUE }) {
                val seen = observed[op.operationId]?.sequences.orEmpty()
                generation[op.operationId] = endings.maxOf { (target, reversal) ->
                    val prior = generation[target]
                    if (prior != null && (seen[reversal.actorKey()] ?: 0L) >= reversal.actorSequence) prior + 1 else 0
                }
            }
        }
        val current = generation.values.maxOrNull() ?: 0
        for ((index, members) in component.groupBy { generation[it.operationId] ?: 0 }) {
            val scope = scopeById.getValue(members.first().operationId)
            // A historical pending bridge may protect one existing owner. Multiple
            // anchors or an already shared confirmed ID require normal conflict review.
            val anchor = members.singleOrNull { it.operationId in pendingAnchors }?.takeIf { candidate ->
                val confirmed = candidate.brokerAliases()
                members.size > 1 && members.none { other ->
                    other != candidate && other.brokerAliases().any { it in confirmed }
                }
            }
            val preferred = anchor ?: members.firstOrNull { it.opType == "DIVIDEND_TAX_ADJUSTMENT" }
            val ids = members.map { it.operationId }
            result += BrokerPostingGroup(
                if (preferred == null) ids else listOf(preferred.operationId) + (ids - preferred.operationId),
                scope.institution, scope.account,
                if (index == current) aliases else emptyList(),
                members.any { it.entityId in reversals },
                anchor?.operationId,
            )
        }
    }
    return result
}

private fun WireLedgerOperation.actorKey() = "$actorId:$actorEpoch"
private data class Observation(val rank: Int, val sequences: Map<String, Long>)

// Business dates do not determine causality. Include inherited dependencies via earlier actor operations.
private fun causalObservations(operations: List<WireLedgerOperation>): Map<String, Observation> {
    val bySequence = operations.associateBy { it.actorKey() to it.actorSequence }
    val successors = hashMapOf<String, MutableList<WireLedgerOperation>>()
    val remaining = hashMapOf<String, Int>()
    val ready = ArrayDeque<WireLedgerOperation>()
    for (op in operations) {
        val before = op.dependencies.mapNotNullTo(mutableSetOf()) { (actor, seq) -> bySequence[actor to seq]?.operationId }
        bySequence[op.actorKey() to op.actorSequence - 1]?.let { before += it.operationId }
        remaining[op.operationId] = before.size
        if (before.isEmpty()) ready += op
        for (id in before) successors.getOrPut(id) { mutableListOf() } += op
    }
    val inherited = hashMapOf<String, MutableMap<String, Long>>()
    val result = hashMapOf<String, Observation>()
    while (ready.isNotEmpty()) {
        val op = ready.removeFirst()
        val seen = inherited.remove(op.operationId) ?: mutableMapOf()
        seen[op.actorKey()] = op.actorSequence
        result[op.operationId] = Observation(result.size, seen)
        for (next in successors[op.operationId].orEmpty()) {
            val vector = inherited.getOrPut(next.operationId) { mutableMapOf() }
            for ((actor, seq) in seen) vector[actor] = maxOf(vector[actor] ?: 0L, seq)
            val count = remaining.getValue(next.operationId) - 1
            remaining[next.operationId] = count
            if (count == 0) ready += next
        }
    }
    return result
}
