package io.github.suirinx.gildstep.data.repositories

import android.database.sqlite.SQLiteDatabase
import io.github.suirinx.gildstep.sync.merge.isBrokerCashId
import io.github.suirinx.gildstep.sync.operations.stringField
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject

internal fun SQLiteDatabase.mappedBrokerAccountId(institution: String, ref: String): String? {
    val label = if (institution == "schwab") "Charles Schwab" else "Interactive Brokers"
    val token = "externalAccountRef:$institution:$ref"
    var match: String? = null
    rawQuery("SELECT id, institution, notes FROM accounts WHERE archived = 0", null).use { c ->
        while (c.moveToNext()) {
            val legacy = c.getString(1).equals(label, true)
            if (c.getString(2).orEmpty().split('\n', ';', '|').any {
                    it.trim().equals(token, true) || (legacy && it.trim().equals("externalAccountRef:$ref", true))
                }
            ) {
                check(match == null) { "AMBIGUOUS_BROKER_ACCOUNT_MAPPING" }
                match = c.getString(0)
            }
        }
    }
    return match
}

internal fun RecordEconomicEventInput.importChannel(): String? {
    if (source == "manual" || source == "csv" || brokerChannelKind == "manual_fill") return null
    return when (institutionCode?.trim()?.lowercase()) {
        "schwab" -> if (brokerChannelKind in setOf("statement", "live_fill", "schwab_api")) "schwab_api" else null
        "ibkr" -> when (brokerChannelKind) {
            "live_fill", "ibkr_gateway" -> "ibkr_gateway"
            "statement", "ibkr_flex" -> "ibkr_flex"
            else -> null
        }
        else -> null
    }
}

private fun primaryFormat(channel: String, type: String, aliases: List<String>): String? {
    if (channel != "ibkr_flex" || type.uppercase() !in setOf("BUY", "SELL", "DRIP")) return null
    return listOf("trade:", "exec:", "tx:").firstOrNull { prefix ->
        aliases.any { it.startsWith(prefix) && it.length > prefix.length }
    } ?: "none"
}

/** The original actor and channel survive reversal, restart and sync. A preview only reads them. */
internal fun SQLiteDatabase.checkBrokerImport(
    rows: List<RecordEconomicEventInput>,
    deviceId: String,
) {
    data class Scope(val institution: String, val ref: String, val accountId: String)
    data class Binding(val channel: String, val ownerDeviceId: String, var format: String?)
    val groups = rows.filter { it.source == "csv" || it.importChannel() != null }.groupBy {
        Scope(it.institutionCode.orEmpty().trim().lowercase(), it.externalAccountRef.orEmpty().trim(), it.accountId)
    }
    if (groups.isEmpty()) return
    val byId = mutableMapOf<String, Scope>()
    val byRef = mutableMapOf<Pair<String, String>, Scope>()
    for (target in groups.keys) {
        val id = target.accountId.ifBlank { mappedBrokerAccountId(target.institution, target.ref).orEmpty() }
        val scope = if (id.isEmpty()) target else byId.getOrPut(id) { target }
        byRef[target.institution to target.ref.lowercase()] = scope
    }
    val disputedIds = mutableSetOf<String>()
    val disputedAccounts = mutableSetOf<String>()
    rawQuery(
        """SELECT account_id, conflicting_op_ids_json, bucket_key, conflict_kind, details_json
           FROM sync_conflicts WHERE status IN ('open', 'escalated')""",
        null,
    ).use { c ->
        while (c.moveToNext()) {
            if (c.getString(3) != "broker_order_mismatch" &&
                Json.parseToJsonElement(c.getString(4)).jsonObject.stringField("originalConflictKind") != "broker_order_mismatch"
            ) continue
            c.getString(0)?.let { disputedAccounts.add(it) }
            val bucket = c.getString(2).split('|', limit = 3)
            check(c.getString(0).orEmpty() !in byId &&
                (bucket.size < 2 || (bucket[0].lowercase() to bucket[1].lowercase()) !in byRef)
            ) { "BROKER_ACCOUNT_CONFLICT_LOCKED" }
            (Json.parseToJsonElement(c.getString(1)) as JsonArray).forEach { disputedIds += (it as JsonPrimitive).content }
        }
    }
    val bindings = mutableMapOf<Scope, Binding>()
    rawQuery(
        """SELECT operation_id, actor_id, op_type, payload_json FROM ledger_operations
           WHERE entity_type = 'ledger_event' AND apply_status != 'rejected'
             AND op_type NOT IN ('EDIT_NON_ECONOMIC', 'EDIT_ECONOMIC', 'REVERSAL')
             AND (instr(payload_json, '"brokerImportChannel"') OR instr(payload_json, '"ibkr"') OR instr(payload_json, '"schwab"'))
           ORDER BY recorded_at_utc, operation_id""",
        null,
    ).use { c ->
        while (c.moveToNext()) {
            val payload = Json.parseToJsonElement(c.getString(3)).jsonObject
            val broker = payload.stringField("institutionCode")?.trim()?.lowercase() ?: continue
            val ref = payload.stringField("externalAccountRef").orEmpty().trim().lowercase()
            val account = payload.stringField("accountId").orEmpty()
            val scope = byId[account] ?: byRef[broker to ref] ?: continue
            check(c.getString(0) !in disputedIds && account !in disputedAccounts) { "BROKER_ACCOUNT_CONFLICT_LOCKED" }
            val channel = payload.stringField("brokerImportChannel") ?: when {
                payload.stringField("institutionCode") != broker -> continue
                "brokerOrderId" !in payload && "externalTxId" !in payload && "brokerAliases" !in payload -> continue
                broker == "schwab" -> "schwab_api"
                broker == "ibkr" -> "ibkr_flex"
                else -> continue
            }
            val lock = bindings.getOrPut(scope) { Binding(channel, c.getString(1), null) }
            if (lock.format == null && channel == lock.channel) {
                val aliases = (payload["brokerAliases"] as? JsonArray).orEmpty().map { (it as JsonPrimitive).content }
                lock.format = primaryFormat(channel, c.getString(2), aliases)
            }
        }
    }
    for ((target, batch) in groups) {
        val scope = byRef.getValue(target.institution to target.ref.lowercase())
        for (row in batch) {
            if (row.source == "csv") {
                check(scope !in bindings) { "BROKER_IMPORT_CHANNEL_LOCKED" }
                continue
            }
            val channel = requireNotNull(row.importChannel())
            val lock = bindings.getOrPut(scope) { Binding(channel, deviceId, null) }
            check(channel == lock.channel) { "BROKER_IMPORT_CHANNEL_LOCKED" }
            check(deviceId == lock.ownerDeviceId) { "BROKER_IMPORT_OWNER_LOCKED" }
            val format = primaryFormat(channel, row.eventType, row.namespacedBrokerOrderIds) ?: continue
            if (lock.format == null) lock.format = format
            check(format == lock.format) { "BROKER_IMPORT_FORMAT_MISMATCH" }
        }
    }
}

/** Rebuild missing typed aliases for this statement from surviving projections and immutable edits. */
internal fun SQLiteDatabase.restoreBrokerAliases(rows: List<RecordEconomicEventInput>) {
    val scopes = rows.map { it.institutionCode.orEmpty().trim() to it.externalAccountRef.orEmpty().trim() }.toSet()
    val insert = compileStatement(
        "INSERT OR IGNORE INTO broker_id_aliases(institution_code, external_account_ref, alias_key, event_id) VALUES(?,?,?,?)",
    )
    insert.use {
        rawQuery(
            """SELECT e.id, e.institution_code, e.external_account_ref, e.event_type, o.payload_json
               FROM ledger_operations o JOIN ledger_events e ON e.id = o.entity_id
               WHERE (e.source_operation_id = o.operation_id OR o.op_type = 'EDIT_NON_ECONOMIC')
                 AND o.apply_status = 'applied' AND instr(o.payload_json, '"brokerAliases"') > 0
               ORDER BY e.materialized_status = 'reversed', e.recorded_at_utc DESC""",
            null,
        ).use { c ->
            while (c.moveToNext()) {
                val institution = c.getString(1) ?: continue
                val ref = c.getString(2) ?: continue
                if (institution to ref !in scopes) continue
                val op = Json.parseToJsonElement(c.getString(4)).jsonObject
                if (op.stringField("institutionCode") != institution || op.stringField("externalAccountRef") != ref) continue
                val aliases = op["brokerAliases"] as? JsonArray ?: continue
                insert.bindString(1, institution)
                insert.bindString(2, ref)
                insert.bindString(4, c.getString(0))
                for (alias in aliases) {
                    insert.bindString(3, "${c.getString(3)}|${(alias as JsonPrimitive).content}")
                    insert.executeInsert()
                }
            }
        }
    }
}

/** Only a separate fee can reuse an execution reference. Keep the explicit tax copy for a cash ID. */
internal fun SQLiteDatabase.checkBrokerTypesAndFindRedundantFees(
    rows: List<RecordEconomicEventInput>,
    aliases: List<List<String>>,
): Set<Int> {
    data class Key(val institution: String?, val account: String?, val alias: String)
    val postings = mutableMapOf<Key, RecordEconomicEventInput>()
    for ((i, row) in rows.withIndex()) {
        if (row.eventType == "FEE") continue
        for (alias in aliases[i]) {
            val key = Key(row.institutionCode, row.externalAccountRef, alias)
            check(postings.getOrPut(key) { row }.eventType == row.eventType) { "BROKER_BATCH_CONFLICT" }
        }
    }
    if (postings.isEmpty()) return emptySet()
    rawQuery(
        """SELECT a.institution_code, a.external_account_ref, a.alias_key, e.event_type
           FROM broker_id_aliases a JOIN ledger_events e ON a.event_id = e.id
           WHERE e.materialized_status != 'reversed' AND e.event_type != 'FEE'""",
        null,
    ).use { c ->
        while (c.moveToNext()) {
            val row = postings[Key(c.getString(0), c.getString(1), c.getString(2).substringAfter('|'))] ?: continue
            check(c.getString(3) == row.eventType) { "BROKER_BATCH_CONFLICT" }
        }
    }
    return buildSet {
        for ((i, row) in rows.withIndex()) {
            if (row.eventType != "FEE") continue
            for (alias in aliases[i]) {
                if (!alias.isBrokerCashId()) continue
                val tax = postings[Key(row.institutionCode, row.externalAccountRef, alias)] ?: continue
                if (tax.eventType != WITHHOLDING) continue
                check(row.currency.equals(tax.currency, true) &&
                    row.grossAmountMinor + row.feeMinor + row.taxMinor == tax.grossAmountMinor + tax.feeMinor + tax.taxMinor
                ) { "BROKER_BATCH_CONFLICT" }
                add(i)
            }
        }
    }
}
