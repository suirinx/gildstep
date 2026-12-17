import type { SqliteEngine } from '../../db/engine'

/** Called inside both statement and sync projection transactions. */
export function ensureBrokerIdAliasesTable(engine: SqliteEngine): void {
  engine.run(
    `CREATE TABLE IF NOT EXISTS broker_sync_id_aliases (
       institution_code TEXT NOT NULL,
       external_account_ref TEXT NOT NULL,
       alias_key TEXT NOT NULL,
       event_id TEXT NOT NULL,
       econ_key TEXT NOT NULL,
       PRIMARY KEY (institution_code, external_account_ref, alias_key)
     )`
  )
  // Existing fee aliases must release the unqualified key for the execution.
  engine.run(
    `UPDATE broker_sync_id_aliases SET alias_key = 'FEE|' || alias_key
     WHERE econ_key LIKE 'FEE|%' AND alias_key NOT LIKE 'FEE|%'`
  )
  engine.run(
    `CREATE TABLE IF NOT EXISTS broker_pending_aliases (
       institution_code TEXT NOT NULL,
       external_account_ref TEXT NOT NULL,
       alias_key TEXT NOT NULL,
       event_id TEXT NOT NULL REFERENCES ledger_events(id) ON DELETE CASCADE,
       PRIMARY KEY (institution_code, external_account_ref, alias_key, event_id)
     )`
  )
  engine.run(
    `CREATE TRIGGER IF NOT EXISTS cleanup_broker_aliases AFTER DELETE ON ledger_events
       BEGIN DELETE FROM broker_sync_id_aliases WHERE event_id = OLD.id; END`
  )
  // The reversal itself is a review boundary. Keep every disputed ID as
  // historical evidence, without taking a claim away from another active owner.
  engine.run(
    `CREATE TRIGGER IF NOT EXISTS release_broker_claims AFTER INSERT ON ledger_events
       WHEN NEW.event_type = 'REVERSAL' AND NEW.reverses_event_id IS NOT NULL
       BEGIN
         INSERT OR IGNORE INTO broker_sync_id_aliases (
           institution_code, external_account_ref, alias_key, event_id, econ_key
         )
         SELECT p.institution_code, p.external_account_ref, p.alias_key, p.event_id,
                COALESCE((SELECT a.econ_key FROM broker_sync_id_aliases a
                          WHERE a.event_id = p.event_id ORDER BY a.alias_key LIMIT 1), e.event_type || '|')
         FROM broker_pending_aliases p JOIN ledger_events e ON e.id = p.event_id
         WHERE p.event_id = NEW.reverses_event_id;
         DELETE FROM broker_pending_aliases WHERE event_id = NEW.reverses_event_id;
       END`
  )
  engine.run('CREATE INDEX IF NOT EXISTS idx_broker_pending_owner ON broker_pending_aliases(event_id)')
  engine.run('CREATE INDEX IF NOT EXISTS idx_broker_sync_owner ON broker_sync_id_aliases(event_id)')
}

export function reserveBrokerAliases(
  engine: SqliteEngine,
  institution: string,
  account: string,
  eventId: string,
  keys: readonly string[]
): boolean {
  let changed = false
  for (const key of keys) {
    const result = engine.run(
      `INSERT OR IGNORE INTO broker_pending_aliases
        (institution_code, external_account_ref, alias_key, event_id) VALUES (?, ?, ?, ?)`,
      institution, account, key, eventId
    )
    if (Number(result.changes)) changed = true
  }
  return changed
}

/** Link only an unambiguous dividend in the same broker account, instrument and currency. */
export function linkStandaloneWithholdings(engine: SqliteEngine): void {
  engine.run(
    `WITH candidates AS (
       SELECT tax.id, MIN(div.id) AS related
       FROM ledger_events tax
       JOIN cash_entries c ON c.event_id = tax.id
       LEFT JOIN position_entries t ON t.event_id = tax.id
       LEFT JOIN ledger_operations op ON op.operation_id = tax.source_operation_id
       JOIN position_entries p ON p.currency = c.currency
       JOIN assets a ON a.id = p.asset_id
       JOIN ledger_events div ON div.id = p.event_id AND div.event_type IN ('DIVIDEND','DRIP')
         AND div.event_date = tax.event_date AND div.institution_code = tax.institution_code
         AND div.external_account_ref = tax.external_account_ref
       WHERE tax.event_type = 'DIVIDEND_TAX_ADJUSTMENT' AND tax.related_event_id IS NULL
         AND (t.asset_id = p.asset_id OR (t.asset_id IS NULL AND
           COALESCE(NULLIF(json_extract(op.payload_json, '$.symbol'), ''), a.symbol) = a.symbol))
         AND NOT EXISTS (SELECT 1 FROM ledger_events r WHERE r.reverses_event_id IN (div.id, tax.id))
       GROUP BY tax.id HAVING COUNT(DISTINCT div.id) = 1
     )
     UPDATE ledger_events SET related_event_id = candidates.related
     FROM candidates WHERE ledger_events.id = candidates.id`
  )
}

/** An overlapping statement supplied the identity missing from an older cash-only fee. */
export function promoteBrokerWithholding(engine: SqliteEngine, eventId: string): void {
  const updated = engine.run(
    `UPDATE ledger_events SET event_type = 'DIVIDEND_TAX_ADJUSTMENT'
     WHERE id = ? AND event_type = 'FEE' AND institution_code IS NOT NULL`, eventId
  )
  if (!Number(updated.changes)) return
  engine.run(
    `UPDATE position_entries SET tax_minor = fee_minor + tax_minor, fee_minor = 0,
       base_amount_minor = -ABS(base_amount_minor) WHERE event_id = ?`, eventId
  )
  engine.run("DELETE FROM broker_sync_id_aliases WHERE event_id = ? AND alias_key LIKE 'FEE|%'", eventId)
}
