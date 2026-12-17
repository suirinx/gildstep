package io.github.suirinx.gildstep.data.repositories

import android.content.ContentValues
import android.database.sqlite.SQLiteDatabase
import io.github.suirinx.gildstep.domain.ledger.IntradayOrdering
import io.github.suirinx.gildstep.sync.merge.brokerCashGross
import io.github.suirinx.gildstep.sync.merge.isBrokerCashId
import io.github.suirinx.gildstep.sync.operations.WireLedgerOperation
import io.github.suirinx.gildstep.sync.operations.stringField
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject

internal const val WITHHOLDING = "DIVIDEND_TAX_ADJUSTMENT"

internal fun RecordEconomicEventInput.canonicalBrokerCash(): RecordEconomicEventInput {
    if (institutionCode.isNullOrBlank() || eventType !in setOf("FEE", WITHHOLDING)) return this
    if (feeMinor == 0L && taxMinor > 0L && (grossAmountMinor == 0L || grossAmountMinor == taxMinor)) {
        return copy(eventType = WITHHOLDING, grossAmountMinor = 0L)
    }
    if (importChannel() == null || namespacedBrokerOrderIds.none { it.isBrokerCashId() }) return this
    return copy(grossAmountMinor = brokerCashGross(grossAmountMinor, feeMinor, taxMinor))
}

internal fun WireLedgerOperation.isStandaloneWithholding(): Boolean {
    if (opType != "FEE" || payload.stringField("institutionCode").isNullOrBlank()) return false
    val tax = payload.stringField("tax")?.toBigDecimalOrNull() ?: return false
    val gross = (payload.stringField("grossAmount") ?: "0").toBigDecimalOrNull() ?: return false
    return tax.signum() > 0 && (gross.signum() == 0 || gross.compareTo(tax) == 0) &&
        (payload.stringField("fee") ?: "0").toBigDecimalOrNull()?.signum() == 0
}

// Older fee-only payloads lost their tax classification. Reclassify only after a statement
// confirms the same broker-issued cash transaction and the complete cash effect agrees.
internal data class WithholdingMatch(val owners: Set<String>, val compatible: Boolean)

internal fun SQLiteDatabase.matchLegacyWithholding(
    input: RecordEconomicEventInput,
    aliases: List<String>,
): WithholdingMatch? {
    val other = when (input.eventType) {
        WITHHOLDING -> "FEE"
        "FEE" -> WITHHOLDING
        else -> return null
    }
    val debit = input.taxMinor + input.feeMinor + input.grossAmountMinor
    if (debit <= 0 || input.externalAccountRef.isNullOrBlank()) return null
    val ids = mutableSetOf<String>()
    var compatible = true
    for (alias in aliases.filter { it.isBrokerCashId() }) {
        rawQuery(
            """
            SELECT e.id, c.currency, c.amount_delta_minor, e.materialized_status
            FROM broker_id_aliases a
            JOIN ledger_events e ON e.id = a.event_id
            JOIN cash_entries c ON c.event_id = e.id
            WHERE a.institution_code = ? AND a.external_account_ref = ? AND a.alias_key = ?
              AND e.materialized_status != 'reversed' AND e.event_type = ?
            """.trimIndent(),
            arrayOf(input.institutionCode.orEmpty(), input.externalAccountRef, "$other|$alias", other),
        ).use { c ->
            while (c.moveToNext()) {
                ids += c.getString(0)
                if (c.getString(1) != input.currency || c.getLong(2) != -debit || c.getString(3) != "active") compatible = false
            }
        }
    }
    return if (ids.isEmpty()) null else WithholdingMatch(ids, compatible && ids.size == 1)
}

// Change the projection only. The original operation and its single debit remain immutable.
internal fun SQLiteDatabase.promoteBrokerWithholding(eventId: String, institution: String, account: String): Boolean {
    val updated = update(
        "ledger_events",
        ContentValues().apply {
            put("event_type", WITHHOLDING)
            put("op_priority_rank", IntradayOrdering.priorityRank(WITHHOLDING))
        },
        "id = ? AND institution_code = ? AND COALESCE(external_account_ref, '') = ? AND event_type = 'FEE'",
        arrayOf(eventId, institution, account),
    )
    if (updated == 0) return false
    for (table in listOf("broker_id_aliases", "broker_pending_aliases")) {
        execSQL(
            "UPDATE OR IGNORE $table SET alias_key = '$WITHHOLDING|' || substr(alias_key, 5) WHERE event_id = ? AND alias_key LIKE 'FEE|%'",
            arrayOf(eventId),
        )
    }
    return true
}

/** Resolve the link after the whole batch so either arrival order gives the same projection. */
internal fun SQLiteDatabase.linkBrokerWithholding(eventByEntity: Map<String, String> = emptyMap()) {
    data class Scope(val broker: String, val account: String, val day: String, val currency: String)
    data class CashRow(val id: String, val symbol: String, val related: String?, val explicit: String?)
    val dividends = mutableMapOf<Scope, MutableList<CashRow>>()
    val dividendById = mutableMapOf<String, Pair<Scope, CashRow>>()
    val adjustments = mutableListOf<Pair<Scope, CashRow>>()
    rawQuery(
        """
        SELECT e.id, e.event_type, e.institution_code, e.external_account_ref, e.business_date,
               c.currency, op.payload_json, e.related_event_id
        FROM ledger_events e JOIN cash_entries c ON c.event_id = e.id
        JOIN ledger_operations op ON op.operation_id = e.source_operation_id
        WHERE e.materialized_status = 'active' AND e.event_type IN ('DIVIDEND', 'DIVIDEND_TAX_ADJUSTMENT')
          AND e.institution_code != '' AND e.external_account_ref != ''
        """.trimIndent(),
        null,
    ).use { c ->
        while (c.moveToNext()) {
            val scope = Scope(c.getString(2), c.getString(3), c.getString(4), c.getString(5))
            val payload = Json.parseToJsonElement(c.getString(6)).jsonObject
            val target = payload.stringField("originalDividendEventId") ?: payload.stringField("relatedEventId")
            val row = CashRow(c.getString(0), payload.stringField("symbol").orEmpty().trim().uppercase(), c.getString(7), target)
            if (c.getString(1) == "DIVIDEND") {
                dividends.getOrPut(scope) { mutableListOf() } += row
                dividendById[row.id] = scope to row
            } else adjustments += scope to row
        }
    }
    for ((scope, adjustment) in adjustments) {
        // Explicit adjustments may arrive on another day. A matching projection already
        // linked by the user must never be replaced by a same-day heuristic.
        val dividend = if (adjustment.explicit != null) {
            val target = eventByEntity[adjustment.explicit] ?: adjustment.explicit
            val (originalScope, row) = dividendById[target] ?: continue
            if (originalScope.copy(day = scope.day) != scope) continue
            row
        } else {
            if (adjustment.related != null) continue
            dividends[scope].orEmpty().singleOrNull {
                adjustment.symbol.isEmpty() || it.symbol == adjustment.symbol
            } ?: continue
        }
        if (dividend.id != adjustment.related) {
            execSQL("UPDATE ledger_events SET related_event_id = ? WHERE id = ?", arrayOf(dividend.id, adjustment.id))
        }
    }
}
