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
}
