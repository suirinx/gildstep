import type { SqliteEngine } from '../../db/engine'
import type { EvaluatedLedgerState } from './MergeEngine'

// Existing Desktop entries participate directly in balance queries. Suspend the
// economic fields of a disputed posting without losing IDs, references, original
// FX amounts or settlement metadata. A rolled-back resolution restores the hold.
const legs = {
  position_entries: ['quantity_delta_scaled', 'gross_amount_minor', 'fee_minor', 'tax_minor', 'base_amount_minor'],
  cash_entries: ['amount_delta_minor', 'base_amount_minor']
}

export function projectBrokerQuarantine(engine: SqliteEngine, state: EvaluatedLedgerState): string | null {
  const blocked = new Set<string>()
  for (const conflict of state.conflicts) {
    if (conflict.status !== 'resolved' && (conflict.conflictKind === 'broker_order_mismatch' ||
        conflict.details.originalConflictKind === 'broker_order_mismatch')) {
      for (const id of conflict.conflictingOpIds) blocked.add(id)
    }
  }
  if (!blocked.size && !engine.get(
    "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'held_position_entries'"
  )) return null

  let earliest: string | null = null
  for (const [table, fields] of Object.entries(legs)) {
    const held = `held_${table}`
    engine.run(
      `CREATE TABLE IF NOT EXISTS ${held} (
        id TEXT PRIMARY KEY REFERENCES ${table}(id) ON DELETE CASCADE,
        ${fields.map((f) => f + ' INTEGER NOT NULL').join(', ')}
      )`
    )
    const entries = engine.all<{ id: string; op_id: string; event_date: string; held: number }>(
      `SELECT t.id, base.source_operation_id AS op_id, e.event_date, h.id IS NOT NULL AS held
       FROM ${table} t JOIN ledger_events e ON t.event_id = e.id
       JOIN ledger_events base ON base.id = COALESCE(e.reverses_event_id, e.id)
       LEFT JOIN ${held} h ON h.id = t.id
       JOIN ledger_operations o ON o.operation_id = base.source_operation_id
       WHERE o.apply_status = 'quarantined' OR h.id IS NOT NULL`
    )
    for (const row of entries) {
      if (blocked.has(row.op_id) && !row.held) {
        engine.run(`INSERT INTO ${held} SELECT id, ${fields.join(', ')} FROM ${table} WHERE id = ?`, row.id)
        engine.run(`UPDATE ${table} SET ${fields.map((f) => f + ' = 0').join(', ')} WHERE id = ?`, row.id)
      } else if (row.held && state.effectiveOpIds.has(row.op_id)) {
        engine.run(
          `UPDATE ${table} SET ${fields.map((f) => f + ' = h.' + f).join(', ')}
           FROM ${held} h WHERE h.id = ${table}.id AND h.id = ?`, row.id
        )
        engine.run(`DELETE FROM ${held} WHERE id = ?`, row.id)
      } else continue
      if (!earliest || row.event_date < earliest) earliest = row.event_date
    }
  }
  return earliest
}
