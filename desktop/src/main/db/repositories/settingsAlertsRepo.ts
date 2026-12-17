import crypto from 'node:crypto'
import type {
  AlertEventRecord,
  AlertRuleRecord,
  CurrencyCode,
  LedgerEventType,
  TradeJournalEventSummary,
  TradeJournalRecord,
  TriggeredAlert
} from '../../../shared/types/domain'
import type { UpsertAlertRuleInput, UpsertJournalInput } from '../../../shared/types/ipc'
import type { ReminderDedupeStore } from '../../services/scheduler'
import { META_KEYS } from '../schema'
import { DbEngineError, type SqliteEngine, type WriteGateLike } from '../engine'

export interface CreditCardToggleSettings {
  creditCardFeatureEnabled: boolean
  creditCardRemindersEnabled: boolean
}

function readAppMetaBoolean(
  engine: SqliteEngine | null | undefined,
  key: string,
  defaultValue: boolean
): boolean {
  if (!engine || !engine.isOpen()) return defaultValue
  try {
    const row = engine.get<{ value_json: string }>(
      'SELECT value_json FROM app_meta WHERE key = ?',
      key
    )
    if (!row?.value_json) return defaultValue
    const parsed: unknown = JSON.parse(row.value_json)
    return typeof parsed === 'boolean' ? parsed : defaultValue
  } catch {
    return defaultValue
  }
}

export function readCreditCardToggleSettings(
  engine: SqliteEngine | null | undefined
): CreditCardToggleSettings {
  return {
    creditCardFeatureEnabled: readAppMetaBoolean(
      engine,
      META_KEYS.CREDIT_CARD_FEATURE_ENABLED,
      true
    ),
    creditCardRemindersEnabled: readAppMetaBoolean(
      engine,
      META_KEYS.CREDIT_CARD_REMINDERS_ENABLED,
      true
    )
  }
}

export function writeCreditCardToggleSettings(
  engine: SqliteEngine | null | undefined,
  patch: Partial<CreditCardToggleSettings>,
  nowIso: string = new Date().toISOString()
): CreditCardToggleSettings {
  if (engine && engine.isOpen() && !engine.isFrozenReadOnly()) {
    const upsert = (key: string, value: boolean): void => {
      engine.run(
        `INSERT INTO app_meta (key, value_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
        key,
        JSON.stringify(value),
        nowIso
      )
    }
    if (patch.creditCardFeatureEnabled !== undefined) {
      upsert(META_KEYS.CREDIT_CARD_FEATURE_ENABLED, patch.creditCardFeatureEnabled)
    }
    if (patch.creditCardRemindersEnabled !== undefined) {
      upsert(META_KEYS.CREDIT_CARD_REMINDERS_ENABLED, patch.creditCardRemindersEnabled)
    }
  }
  return readCreditCardToggleSettings(engine)
}

export interface RepositoryWriteGate extends WriteGateLike {
  acquireWriteLease?: () => () => void
}

export interface RepositoryOptions {
  writeGate?: RepositoryWriteGate
  nowProvider?: () => Date
  idGenerator?: () => string
  /** Optional authoritative external ledger generation reader (e.g. SecurityGuard.getLedgerGeneration). */
  getLedgerGeneration?: () => number
}

const ALERT_RULE_CURRENCIES_META_KEY = 'alert_rule_currencies'

export function runAtomicWrite<T>(
  engine: SqliteEngine,
  writeGate: RepositoryWriteGate | undefined,
  fn: () => T
): T {
  let release: (() => void) | null = null
  if (writeGate) {
    if (typeof writeGate.acquireWriteLease === 'function') {
      release = writeGate.acquireWriteLease()
    } else {
      const state = writeGate.getState()
      if (state === 'draining') {
        throw new DbEngineError(
          'WRITE_GATE_DRAINING',
          'Write gate is draining for backup/restore; retry once complete'
        )
      }
      if (state === 'frozen_readonly') {
        throw new DbEngineError(
          'DB_READONLY_CORRUPTED',
          'Database write gate is frozen in read-only recovery mode'
        )
      }
    }
  }

  try {
    return engine.transaction(() => fn())
  } finally {
    release?.()
  }
}

interface JournalJoinedRow {
  id: string
  event_id: string
  thesis: string
  strategy_tag: string | null
  emotion_tag: string | null
  target_price_scaled: number | null
  stop_loss_price_scaled: number | null
  review_notes: string | null
  reviewed_at: string | null
  ev_event_type: LedgerEventType | null
  ev_event_date: string | null
  pe_asset_id: string | null
  pe_asset_symbol: string | null
  pe_asset_name: string | null
  pe_account_name: string | null
  pe_currency: CurrencyCode | null
  pe_unit_price_scaled: number | null
  pe_gross_amount_minor: number | null
  ce_account_name: string | null
  ce_currency: CurrencyCode | null
  ce_amount_delta_minor: number | null
}

interface AlertRuleRow {
  id: string
  name: string
  kind: AlertRuleRecord['kind']
  asset_id: string | null
  account_id: string | null
  group_scope_key: string | null
  threshold_value: number
  threshold_currency?: CurrencyCode | null
  cooldown_minutes: number
  enabled: number
  created_at: string
}

interface AlertEventRow {
  id: string
  rule_id: string
  triggered_at: string
  status: AlertEventRecord['status']
  context_summary: string
  metrics_json: string | null
}

function mapJournalJoinedRow(row: JournalJoinedRow): TradeJournalRecord {
  const eventSummary: TradeJournalEventSummary | null =
    row.ev_event_type && row.ev_event_date
      ? {
          eventType: row.ev_event_type,
          eventDate: row.ev_event_date,
          assetId: row.pe_asset_id ?? null,
          assetSymbol: row.pe_asset_symbol ?? null,
          assetName: row.pe_asset_name ?? null,
          accountName: row.pe_account_name ?? row.ce_account_name ?? null,
          currency: row.pe_currency ?? row.ce_currency ?? null,
          unitPriceScaled: row.pe_unit_price_scaled ?? null,
          grossAmountMinor:
            row.pe_gross_amount_minor ??
            (row.ce_amount_delta_minor !== null ? Math.abs(row.ce_amount_delta_minor) : null)
        }
      : null

  return {
    id: row.id,
    eventId: row.event_id,
    thesis: row.thesis,
    strategyTag: row.strategy_tag,
    emotionTag: row.emotion_tag,
    targetPriceScaled: row.target_price_scaled,
    stopLossPriceScaled: row.stop_loss_price_scaled,
    reviewNotes: row.review_notes,
    reviewedAt: row.reviewed_at,
    eventSummary
  }
}

function mapAlertRuleRow(
  row: AlertRuleRow,
  metaCurrencies: Readonly<Record<string, CurrencyCode>>
): AlertRuleRecord {
  const currency = row.threshold_currency ?? metaCurrencies[row.id] ?? null
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    assetId: row.asset_id,
    accountId: row.account_id,
    groupScopeKey: row.group_scope_key,
    thresholdValue: row.threshold_value,
    thresholdCurrency: currency,
    cooldownMinutes: row.cooldown_minutes,
    enabled: Number(row.enabled) === 1,
    createdAt: row.created_at
  }
}

function mapAlertEventRow(row: AlertEventRow): AlertEventRecord {
  return {
    id: row.id,
    ruleId: row.rule_id,
    triggeredAt: row.triggered_at,
    status: row.status,
    contextSummary: row.context_summary,
    metricsJson: row.metrics_json
  }
}

const JOURNAL_SELECT_SQL = `
  SELECT tj.*,
         le.event_type AS ev_event_type,
         le.event_date AS ev_event_date,
         (SELECT pe.asset_id FROM position_entries pe WHERE pe.event_id = tj.event_id ORDER BY pe.id ASC LIMIT 1) AS pe_asset_id,
         (SELECT a.symbol FROM position_entries pe JOIN assets a ON a.id = pe.asset_id WHERE pe.event_id = tj.event_id ORDER BY pe.id ASC LIMIT 1) AS pe_asset_symbol,
         (SELECT a.name FROM position_entries pe JOIN assets a ON a.id = pe.asset_id WHERE pe.event_id = tj.event_id ORDER BY pe.id ASC LIMIT 1) AS pe_asset_name,
         (SELECT acc.name FROM position_entries pe JOIN accounts acc ON acc.id = pe.account_id WHERE pe.event_id = tj.event_id ORDER BY pe.id ASC LIMIT 1) AS pe_account_name,
         (SELECT pe.currency FROM position_entries pe WHERE pe.event_id = tj.event_id ORDER BY pe.id ASC LIMIT 1) AS pe_currency,
         (SELECT pe.unit_price_scaled FROM position_entries pe WHERE pe.event_id = tj.event_id ORDER BY pe.id ASC LIMIT 1) AS pe_unit_price_scaled,
         (SELECT pe.gross_amount_minor FROM position_entries pe WHERE pe.event_id = tj.event_id ORDER BY pe.id ASC LIMIT 1) AS pe_gross_amount_minor,
         (SELECT acc.name FROM cash_entries ce JOIN accounts acc ON acc.id = ce.account_id WHERE ce.event_id = tj.event_id ORDER BY ce.id ASC LIMIT 1) AS ce_account_name,
         (SELECT ce.currency FROM cash_entries ce WHERE ce.event_id = tj.event_id ORDER BY ce.id ASC LIMIT 1) AS ce_currency,
         (SELECT ce.amount_delta_minor FROM cash_entries ce WHERE ce.event_id = tj.event_id ORDER BY ce.id ASC LIMIT 1) AS ce_amount_delta_minor
  FROM trade_journals tj
  LEFT JOIN ledger_events le ON le.id = tj.event_id
`

/**
 * SQLite repository for trade journals (with joined event/asset/account metadata),
 * currency-aware alert rules/events, and SQLite-backed reminder dispatch deduplication
 * (implements `ReminderDedupeStore` for `BackgroundScheduler`).
 */
export class SettingsAlertsRepository implements ReminderDedupeStore {
  private readonly engine: SqliteEngine
  private readonly writeGate?: RepositoryWriteGate
  private readonly nowProvider: () => Date
  private readonly idGenerator: () => string

  constructor(engine: SqliteEngine, options: RepositoryOptions = {}) {
    this.engine = engine
    this.writeGate = options.writeGate
    this.nowProvider = options.nowProvider ?? (() => new Date())
    this.idGenerator = options.idGenerator ?? (() => crypto.randomUUID())
  }

  private hasAlertRuleThresholdCurrencyColumn(): boolean {
    const cols = this.engine.all<{ name: string }>('PRAGMA table_info(alert_rules)')
    return cols.some((c) => c.name === 'threshold_currency')
  }

  private readRuleCurrenciesMeta(): Record<string, CurrencyCode> {
    const row = this.engine.get<{ value_json: string }>(
      'SELECT value_json FROM app_meta WHERE key = ?',
      ALERT_RULE_CURRENCIES_META_KEY
    )
    if (!row) return {}
    try {
      const parsed = JSON.parse(row.value_json)
      return parsed && typeof parsed === 'object' ? (parsed as Record<string, CurrencyCode>) : {}
    } catch {
      return {}
    }
  }

  private writeRuleCurrencyMeta(ruleId: string, currency: CurrencyCode | null | undefined): void {
    const map = this.readRuleCurrenciesMeta()
    if (currency) {
      map[ruleId] = currency
    } else {
      delete map[ruleId]
    }
    this.engine.run(
      `INSERT INTO app_meta (key, value_json, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      ALERT_RULE_CURRENCIES_META_KEY,
      JSON.stringify(map),
      this.nowProvider().toISOString()
    )
  }

  // -------------------------------------------------------------------------
  // Trade Journals (Invariant: SQL JOIN populates eventSummary for ALL rows)
  // -------------------------------------------------------------------------

  public listJournals(filter?: {
    strategyTag?: string
    emotionTag?: string
  }): TradeJournalRecord[] {
    const clauses: string[] = []
    const params: Array<string> = []
    if (filter?.strategyTag) {
      clauses.push('tj.strategy_tag = ?')
      params.push(filter.strategyTag)
    }
    if (filter?.emotionTag) {
      clauses.push('tj.emotion_tag = ?')
      params.push(filter.emotionTag)
    }
    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''
    const rows = this.engine.all<JournalJoinedRow>(
      `${JOURNAL_SELECT_SQL}
       ${whereSql}
       ORDER BY COALESCE(le.event_date, '') DESC, COALESCE(le.seq_in_day, 0) DESC, tj.id DESC`,
      ...params
    )
    return rows.map(mapJournalJoinedRow)
  }

  public upsertJournal(input: UpsertJournalInput): TradeJournalRecord {
    return runAtomicWrite(this.engine, this.writeGate, () => {
      const eventRow = this.engine.get<{ id: string }>(
        'SELECT id FROM ledger_events WHERE id = ?',
        input.eventId
      )
      if (!eventRow) {
        throw new DbEngineError('NOT_FOUND', `Ledger event not found for journal: ${input.eventId}`)
      }

      const existing = this.engine.get<{
        id: string
        review_notes: string | null
        reviewed_at: string | null
      }>('SELECT id, review_notes, reviewed_at FROM trade_journals WHERE event_id = ?', input.eventId)
      const nowIso = this.nowProvider().toISOString()
      const reviewNotes = input.reviewNotes ?? existing?.review_notes ?? null
      const reviewedAt =
        input.reviewNotes !== undefined && input.reviewNotes !== null && input.reviewNotes.trim().length > 0
          ? nowIso
          : (existing?.reviewed_at ?? null)

      let journalId: string
      if (existing) {
        journalId = existing.id
        this.engine.run(
          `UPDATE trade_journals
           SET thesis = ?,
               strategy_tag = ?,
               emotion_tag = ?,
               target_price_scaled = ?,
               stop_loss_price_scaled = ?,
               review_notes = ?,
               reviewed_at = ?
           WHERE id = ?`,
          input.thesis,
          input.strategyTag ?? null,
          input.emotionTag ?? null,
          input.targetPriceScaled ?? null,
          input.stopLossPriceScaled ?? null,
          reviewNotes,
          reviewedAt,
          existing.id
        )
      } else {
        journalId = this.idGenerator()
        this.engine.run(
          `INSERT INTO trade_journals (
            id, event_id, thesis, strategy_tag, emotion_tag,
            target_price_scaled, stop_loss_price_scaled, review_notes, reviewed_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          journalId,
          input.eventId,
          input.thesis,
          input.strategyTag ?? null,
          input.emotionTag ?? null,
          input.targetPriceScaled ?? null,
          input.stopLossPriceScaled ?? null,
          reviewNotes,
          reviewedAt
        )
      }

      const joined = this.engine.get<JournalJoinedRow>(
        `${JOURNAL_SELECT_SQL} WHERE tj.id = ?`,
        journalId
      )!
      return mapJournalJoinedRow(joined)
    })
  }

  // -------------------------------------------------------------------------
  // Alert Rules & Alert Events (Currency-Aware per Invariant:)
  // -------------------------------------------------------------------------

  public listAlertRules(options?: { enabledOnly?: boolean }): AlertRuleRecord[] {
    const whereSql = options?.enabledOnly ? 'WHERE enabled = 1' : ''
    const rows = this.engine.all<AlertRuleRow>(
      `SELECT * FROM alert_rules ${whereSql} ORDER BY created_at DESC, id DESC`
    )
    const metaCurrencies = this.readRuleCurrenciesMeta()
    return rows.map((r) => mapAlertRuleRow(r, metaCurrencies))
  }

  public upsertAlertRule(input: UpsertAlertRuleInput): AlertRuleRecord {
    return runAtomicWrite(this.engine, this.writeGate, () => {
      const nowIso = this.nowProvider().toISOString()
      const hasCol = this.hasAlertRuleThresholdCurrencyColumn()
      const existing = input.id
        ? this.engine.get<AlertRuleRow>('SELECT * FROM alert_rules WHERE id = ?', input.id)
        : undefined

      const ruleId = existing?.id ?? input.id ?? this.idGenerator()
      const thresholdCurrency = input.thresholdCurrency ?? null

      if (existing) {
        if (hasCol) {
          this.engine.run(
            `UPDATE alert_rules
             SET name = ?,
                 kind = ?,
                 asset_id = ?,
                 account_id = ?,
                 group_scope_key = ?,
                 threshold_value = ?,
                 threshold_currency = ?,
                 cooldown_minutes = ?,
                 enabled = ?
             WHERE id = ?`,
            input.name,
            input.kind,
            input.assetId ?? null,
            input.accountId ?? null,
            input.groupScopeKey ?? null,
            input.thresholdValue,
            thresholdCurrency,
            input.cooldownMinutes,
            input.enabled ? 1 : 0,
            existing.id
          )
        } else {
          this.engine.run(
            `UPDATE alert_rules
             SET name = ?,
                 kind = ?,
                 asset_id = ?,
                 account_id = ?,
                 group_scope_key = ?,
                 threshold_value = ?,
                 cooldown_minutes = ?,
                 enabled = ?
             WHERE id = ?`,
            input.name,
            input.kind,
            input.assetId ?? null,
            input.accountId ?? null,
            input.groupScopeKey ?? null,
            input.thresholdValue,
            input.cooldownMinutes,
            input.enabled ? 1 : 0,
            existing.id
          )
        }
      } else if (hasCol) {
        this.engine.run(
          `INSERT INTO alert_rules (
            id, name, kind, asset_id, account_id, group_scope_key,
            threshold_value, threshold_currency, cooldown_minutes, enabled, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          ruleId,
          input.name,
          input.kind,
          input.assetId ?? null,
          input.accountId ?? null,
          input.groupScopeKey ?? null,
          input.thresholdValue,
          thresholdCurrency,
          input.cooldownMinutes,
          input.enabled ? 1 : 0,
          nowIso
        )
      } else {
        this.engine.run(
          `INSERT INTO alert_rules (
            id, name, kind, asset_id, account_id, group_scope_key,
            threshold_value, cooldown_minutes, enabled, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          ruleId,
          input.name,
          input.kind,
          input.assetId ?? null,
          input.accountId ?? null,
          input.groupScopeKey ?? null,
          input.thresholdValue,
          input.cooldownMinutes,
          input.enabled ? 1 : 0,
          nowIso
        )
      }

      if (!hasCol) {
        this.writeRuleCurrencyMeta(ruleId, thresholdCurrency)
      }

      const metaCurrencies = this.readRuleCurrenciesMeta()
      return mapAlertRuleRow(
        this.engine.get<AlertRuleRow>('SELECT * FROM alert_rules WHERE id = ?', ruleId)!,
        metaCurrencies
      )
    })
  }

  public deleteAlertRule(id: string): { deleted: boolean } {
    return runAtomicWrite(this.engine, this.writeGate, () => {
      const res = this.engine.run('DELETE FROM alert_rules WHERE id = ?', id)
      this.writeRuleCurrencyMeta(id, null)
      return { deleted: Number(res.changes) > 0 }
    })
  }

  public listAlertEvents(options?: {
    limit?: number
    status?: AlertEventRecord['status']
  }): AlertEventRecord[] {
    const clauses: string[] = []
    const params: Array<string | number> = []
    if (options?.status) {
      clauses.push('status = ?')
      params.push(options.status)
    }
    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''
    const limitSql =
      options?.limit !== undefined && options.limit > 0
        ? `LIMIT ${Math.floor(options.limit)}`
        : 'LIMIT 200'
    const rows = this.engine.all<AlertEventRow>(
      `SELECT * FROM alert_events ${whereSql} ORDER BY triggered_at DESC, id DESC ${limitSql}`,
      ...params
    )
    return rows.map(mapAlertEventRow)
  }

  public getLastFiredMap(): Map<string, string> {
    const rows = this.engine.all<{ rule_id: string; last_triggered_at: string }>(
      `SELECT rule_id, MAX(triggered_at) AS last_triggered_at
       FROM alert_events
       GROUP BY rule_id`
    )
    const map = new Map<string, string>()
    for (const row of rows) {
      if (row.last_triggered_at) {
        map.set(row.rule_id, row.last_triggered_at)
      }
    }
    return map
  }

  public recordAlertEvents(triggered: readonly TriggeredAlert[]): AlertEventRecord[] {
    if (triggered.length === 0) return []
    return runAtomicWrite(this.engine, this.writeGate, () => {
      const inserted: AlertEventRecord[] = []
      const stmt = this.engine.prepare(
        `INSERT INTO alert_events (id, rule_id, triggered_at, status, context_summary, metrics_json)
         VALUES (?, ?, ?, 'unread', ?, ?)`
      )
      for (const item of triggered) {
        const id = this.idGenerator()
        const metricsJson = JSON.stringify(item.metrics)
        stmt.run(id, item.ruleId, item.triggeredAt, item.contextSummary, metricsJson)
        inserted.push({
          id,
          ruleId: item.ruleId,
          triggeredAt: item.triggeredAt,
          status: 'unread',
          contextSummary: item.contextSummary,
          metricsJson
        })
      }
      return inserted
    })
  }

  public acknowledgeAlertEvent(
    id: string,
    status: 'acknowledged' | 'dismissed' = 'acknowledged'
  ): AlertEventRecord {
    return runAtomicWrite(this.engine, this.writeGate, () => {
      const existing = this.engine.get<AlertEventRow>(
        'SELECT * FROM alert_events WHERE id = ?',
        id
      )
      if (!existing) {
        throw new DbEngineError('NOT_FOUND', `Alert event not found: ${id}`)
      }
      this.engine.run('UPDATE alert_events SET status = ? WHERE id = ?', status, id)
      return mapAlertEventRow(
        this.engine.get<AlertEventRow>('SELECT * FROM alert_events WHERE id = ?', id)!
      )
    })
  }

  // -------------------------------------------------------------------------
  // SQLite-Backed Reminder Dedupe Store (`reminder_dispatches`)
  // -------------------------------------------------------------------------

  public hasReminderDispatched(targetKey: string, triggerKey: string): boolean {
    const row = this.engine.get<{ cnt: number }>(
      `SELECT COUNT(*) AS cnt
       FROM reminder_dispatches
       WHERE trigger_target_key = ? AND remind_trigger_key = ?`,
      targetKey,
      triggerKey
    )
    return (row?.cnt ?? 0) > 0
  }

  public markReminderDispatched(
    targetKey: string,
    triggerKey: string,
    channel: 'os_notification' | 'in_app' = 'os_notification',
    dispatchedAtIso?: string
  ): void {
    runAtomicWrite(this.engine, this.writeGate, () => {
      const ts = dispatchedAtIso ?? this.nowProvider().toISOString()
      this.engine.run(
        `INSERT OR IGNORE INTO reminder_dispatches (
          id, trigger_target_key, remind_trigger_key, dispatched_at, channel
        ) VALUES (?, ?, ?, ?, ?)`,
        this.idGenerator(),
        targetKey,
        triggerKey,
        ts,
        channel
      )
    })
  }

  public hasDispatched(targetKey: string, triggerKey: string): boolean {
    return this.hasReminderDispatched(targetKey, triggerKey)
  }

  public recordDispatched(
    targetKey: string,
    triggerKey: string,
    channel: 'os_notification' | 'in_app',
    dispatchedAtIso: string
  ): void {
    this.markReminderDispatched(targetKey, triggerKey, channel, dispatchedAtIso)
  }

  public getCreditCardToggleSettings(): CreditCardToggleSettings {
    return readCreditCardToggleSettings(this.engine)
  }

  public setCreditCardToggleSettings(
    patch: Partial<CreditCardToggleSettings>
  ): CreditCardToggleSettings {
    return runAtomicWrite(this.engine, this.writeGate, () =>
      writeCreditCardToggleSettings(this.engine, patch, this.nowProvider().toISOString())
    )
  }
}
