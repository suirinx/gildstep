import { brokerImportChannel, flexTradeFormat } from '../../shared/engine/brokerSyncReconciler'
import type { BrokerParsedTransaction, BrokerSyncProviderId } from '../../shared/types/domain'
import { DbEngineError, type SqliteEngine } from './engine'

// Account import policy. The original posting survives reversals and projection rebuilds.
// Use the operation actor, never a device identifier supplied by a statement.
export function checkBrokerImport(
  engine: SqliteEngine,
  accountId: string,
  provider: BrokerSyncProviderId | 'csv',
  rows: readonly BrokerParsedTransaction[] = [],
  externalAccountRef?: string | null
): void {
  const normalizedExtRef =
    typeof externalAccountRef === 'string' ? externalAccountRef.trim().toLowerCase() : ''
  const normalizedProvider = provider.trim().toLowerCase()
  const hasExtRef =
    normalizedExtRef.length > 0 &&
    (normalizedProvider === 'ibkr' ||
      normalizedProvider === 'schwab' ||
      normalizedProvider === 'firstrade')
  const extFlag = hasExtRef ? 1 : 0

  if (engine.get(
    `SELECT 1 FROM sync_conflicts c WHERE c.status IN ('open', 'escalated')
     AND (c.conflict_kind = 'broker_order_mismatch'
       OR json_extract(c.details_json, '$.originalConflictKind') = 'broker_order_mismatch')
     AND (c.account_id = ?
       OR (? = 1
         AND LOWER(TRIM(COALESCE(json_extract(c.details_json, '$.institutionCode'), ''))) = ?
         AND LOWER(TRIM(COALESCE(json_extract(c.details_json, '$.externalAccountRef'), ''))) = ?)
       OR EXISTS (
         SELECT 1 FROM json_each(c.conflicting_op_ids_json) m
         JOIN ledger_operations o ON o.operation_id = m.value
         WHERE json_extract(o.payload_json, '$.accountId') = ?
           OR (? = 1
             AND LOWER(TRIM(COALESCE(json_extract(o.payload_json, '$.institutionCode'), ''))) = ?
             AND LOWER(TRIM(COALESCE(json_extract(o.payload_json, '$.externalAccountRef'), ''))) = ?)
       )) LIMIT 1`,
    accountId,
    extFlag,
    normalizedProvider,
    normalizedExtRef,
    accountId,
    extFlag,
    normalizedProvider,
    normalizedExtRef
  )) throw new DbEngineError('BROKER_ACCOUNT_CONFLICT_LOCKED', 'Statement import blocked')

  const firstPosting = (tradesOnly: boolean) => engine.get<{
    ownerDeviceId: string; institution: string; channel: string | null; aliases: string | null
  }>(
    `SELECT actor_id AS ownerDeviceId, json_extract(payload_json, '$.institutionCode') AS institution,
            json_extract(payload_json, '$.brokerImportChannel') AS channel,
            json_extract(payload_json, '$.brokerAliases') AS aliases
     FROM ledger_operations
     WHERE entity_type = 'ledger_event' AND apply_status != 'rejected'
       AND op_type NOT IN ('EDIT_NON_ECONOMIC', 'EDIT_ECONOMIC', 'REVERSAL')
       AND (${tradesOnly ? "op_type IN ('BUY','SELL','DRIP')" : '1'})
       AND (
         json_extract(payload_json, '$.accountId') = ?
         OR (? = 1
           AND LOWER(TRIM(COALESCE(json_extract(payload_json, '$.institutionCode'), ''))) = ?
           AND LOWER(TRIM(COALESCE(json_extract(payload_json, '$.externalAccountRef'), ''))) = ?)
       )
       AND json_extract(payload_json, '$.institutionCode') IN ('ibkr','schwab','firstrade')
     ORDER BY recorded_at_utc, operation_id LIMIT 1`,
    accountId,
    extFlag,
    normalizedProvider,
    normalizedExtRef
  )
  const first = firstPosting(false)
  // Standalone ledgers without an outbox still have durable postings and typed aliases.
  const standalone = (tradesOnly: boolean) => engine.get<{ id: string; institution: string }>(
    `SELECT e.id, e.institution_code AS institution FROM ledger_events e
     WHERE e.institution_code IN ('ibkr','schwab','firstrade') AND e.event_type != 'REVERSAL'
       AND (${tradesOnly ? "e.event_type IN ('BUY','SELL','DRIP')" : '1'})
       AND (
         EXISTS (SELECT 1 FROM position_entries p WHERE p.event_id=e.id AND p.account_id=?)
         OR EXISTS (SELECT 1 FROM cash_entries c WHERE c.event_id=e.id AND c.account_id=?)
         OR (? = 1
           AND LOWER(TRIM(COALESCE(e.institution_code, ''))) = ?
           AND LOWER(TRIM(COALESCE(e.external_account_ref, ''))) = ?)
       )
     ORDER BY e.rowid DESC LIMIT 1`,
    accountId,
    accountId,
    extFlag,
    normalizedProvider,
    normalizedExtRef
  )
  const institution = first?.institution ?? standalone(false)?.institution
  if (institution && (first?.channel ?? brokerImportChannel(institution)) !== brokerImportChannel(provider)) {
    throw new DbEngineError('BROKER_IMPORT_CHANNEL_LOCKED', 'Statement import blocked')
  }
  if (first) {
    const local = engine.get<{ id: string }>(
      "SELECT json_extract(value_json, '$') AS id FROM app_meta WHERE key = 'local_actor_id'"
    )
    if (first.ownerDeviceId !== local?.id) {
      throw new DbEngineError('BROKER_IMPORT_OWNER_LOCKED', 'Statement import blocked')
    }
  }
  if (provider !== 'ibkr') return
  const formats = new Set(rows.filter((tx) => ['BUY', 'SELL', 'DRIP'].includes(tx.eventType))
    .map((tx) => flexTradeFormat(tx.authoritativeIdKeys ?? [])))
  if (!formats.size) return
  const prior = firstPosting(true)
  if (prior) {
    formats.add(flexTradeFormat(JSON.parse(prior.aliases ?? '[]')))
  } else {
    const legacy = standalone(true)
    if (legacy && engine.get("SELECT 1 FROM sqlite_master WHERE type='table' AND name='broker_sync_id_aliases'")) {
      const keys = engine.all<{ alias_key: string }>(
        'SELECT alias_key FROM broker_sync_id_aliases WHERE event_id = ?', legacy.id
      )
      formats.add(flexTradeFormat(keys.map((k) => k.alias_key)))
    }
  }
  if (formats.size > 1) {
    throw new DbEngineError('BROKER_IMPORT_FORMAT_MISMATCH', 'Statement import blocked')
  }
}
