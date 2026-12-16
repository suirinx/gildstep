// Modular Recurring SIP / DCA Plan Repository (Round 5 Batch 1).
// Supports DAILY_TRADING_DAY / weekly / biweekly / monthly cadences, auto_post_on_nav,
// last_settled_nav_date, plan_history_json, and querying ALL plans (both active & paused).
// Strictly modular — ZERO lines added to portfolioRepo.ts.

import crypto from 'node:crypto'
import type { CurrencyCode } from '../../../shared/types/domain'
import type {
  RecurringSipPlanRecord
} from '../../../shared/schemas/round5Contracts'
import { SqliteEngine } from '../engine'
import { runAtomicWrite, type RepositoryWriteGate } from './settingsAlertsRepo'

export type RecurringPlanFrequency = RecurringSipPlanRecord['frequency']
export type RecurringPlanHistoryEntry = RecurringSipPlanRecord['planHistory'][number]

export interface UpsertRecurringPlanInput {
  id?: string
  assetId: string
  accountId: string
  amountMinor: number
  currency: CurrencyCode
  frequency: RecurringPlanFrequency
  dayOfPeriod?: number
  nextRunDate: string
  active?: boolean
  autoPostOnNav?: boolean
  lastSettledNavDate?: string | null
  planHistory?: RecurringPlanHistoryEntry[]
  note?: string | null
  lastExecutedAt?: string | null
}

interface RawSipPlanRow {
  id: string
  asset_id: string
  account_id: string
  amount_minor: number
  currency: CurrencyCode
  frequency: string
  day_of_period: number
  next_run_date: string
  active: number
  auto_post_on_nav?: number
  last_settled_nav_date?: string | null
  plan_history_json?: string | null
  note: string | null
  last_executed_at: string | null
  created_at: string
  updated_at: string
}

function normalizeFrequency(raw: string): RecurringPlanFrequency {
  if (raw === 'DAILY_TRADING_DAY' || raw === 'daily_trading_day') return 'DAILY_TRADING_DAY'
  if (raw === 'weekly' || raw === 'biweekly' || raw === 'monthly') return raw
  return 'monthly'
}

function parsePlanHistory(jsonStr: string | null | undefined): RecurringPlanHistoryEntry[] {
  if (!jsonStr) return []
  try {
    const parsed = JSON.parse(jsonStr)
    return Array.isArray(parsed) ? (parsed as RecurringPlanHistoryEntry[]) : []
  } catch {
    return []
  }
}

export class RecurringInvestmentRepository {
  private readonly engine: SqliteEngine
  private readonly writeGate?: RepositoryWriteGate
  private readonly nowProvider: () => Date

  constructor(
    engine: SqliteEngine,
    options?: { writeGate?: RepositoryWriteGate; nowProvider?: () => Date }
  ) {
    this.engine = engine
    this.writeGate = options?.writeGate
    this.nowProvider = options?.nowProvider ?? (() => new Date())
    this.ensureSchema()
  }

  private ensureSchema(): void {
    if (this.engine.isFrozenReadOnly()) return
    const existing = this.engine.get<{ sql: string }>(
      "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'sip_plans'"
    )
    if (!existing) {
      this.engine.exec(`
        CREATE TABLE IF NOT EXISTS sip_plans (
          id TEXT PRIMARY KEY,
          asset_id TEXT NOT NULL,
          account_id TEXT NOT NULL,
          amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
          currency TEXT NOT NULL,
          frequency TEXT NOT NULL CHECK (frequency IN ('DAILY_TRADING_DAY', 'daily_trading_day', 'weekly', 'biweekly', 'monthly')),
          day_of_period INTEGER NOT NULL CHECK (day_of_period BETWEEN 1 AND 31),
          next_run_date TEXT NOT NULL,
          active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
          auto_post_on_nav INTEGER NOT NULL DEFAULT 0 CHECK (auto_post_on_nav IN (0, 1)),
          last_settled_nav_date TEXT,
          plan_history_json TEXT NOT NULL DEFAULT '[]',
          note TEXT,
          last_executed_at TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
      `)
      this.engine.exec(
        'CREATE INDEX IF NOT EXISTS idx_sip_plans_active_next ON sip_plans(active, next_run_date ASC);'
      )
      return
    }

    const cols = new Set(
      this.engine.all<{ name: string }>('PRAGMA table_info(sip_plans)').map((c) => c.name)
    )
    const needsFrequencyUpgrade = !existing.sql.includes('DAILY_TRADING_DAY')
    if (needsFrequencyUpgrade) {
      this.engine.transaction(() => {
        this.engine.exec(`
          CREATE TABLE sip_plans_r5_new (
            id TEXT PRIMARY KEY,
            asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
            account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
            amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
            currency TEXT NOT NULL,
            frequency TEXT NOT NULL CHECK (frequency IN ('DAILY_TRADING_DAY', 'daily_trading_day', 'weekly', 'biweekly', 'monthly')),
            day_of_period INTEGER NOT NULL CHECK (day_of_period BETWEEN 1 AND 31),
            next_run_date TEXT NOT NULL,
            active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
            auto_post_on_nav INTEGER NOT NULL DEFAULT 0 CHECK (auto_post_on_nav IN (0, 1)),
            last_settled_nav_date TEXT,
            plan_history_json TEXT NOT NULL DEFAULT '[]',
            note TEXT,
            last_executed_at TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );
        `)
        this.engine.exec(`
          INSERT INTO sip_plans_r5_new (
            id, asset_id, account_id, amount_minor, currency, frequency, day_of_period,
            next_run_date, active, auto_post_on_nav, last_settled_nav_date, plan_history_json,
            note, last_executed_at, created_at, updated_at
          )
          SELECT
            id, asset_id, account_id, amount_minor, currency, frequency, day_of_period,
            next_run_date, active,
            ${cols.has('auto_post_on_nav') ? 'auto_post_on_nav' : '0'},
            ${cols.has('last_settled_nav_date') ? 'last_settled_nav_date' : 'NULL'},
            ${cols.has('plan_history_json') ? 'plan_history_json' : "'[]'"},
            note, last_executed_at, created_at, updated_at
          FROM sip_plans;
        `)
        this.engine.exec('DROP TABLE sip_plans;')
        this.engine.exec('ALTER TABLE sip_plans_r5_new RENAME TO sip_plans;')
        this.engine.exec(
          'CREATE INDEX IF NOT EXISTS idx_sip_plans_active_next ON sip_plans(active, next_run_date ASC);'
        )
      })
      return
    }

    if (!cols.has('auto_post_on_nav')) {
      this.engine.exec(
        'ALTER TABLE sip_plans ADD COLUMN auto_post_on_nav INTEGER NOT NULL DEFAULT 0 CHECK (auto_post_on_nav IN (0, 1));'
      )
    }
    if (!cols.has('last_settled_nav_date')) {
      this.engine.exec('ALTER TABLE sip_plans ADD COLUMN last_settled_nav_date TEXT;')
    }
    if (!cols.has('plan_history_json')) {
      this.engine.exec("ALTER TABLE sip_plans ADD COLUMN plan_history_json TEXT NOT NULL DEFAULT '[]';")
    }
  }

  private mapRow(row: RawSipPlanRow): RecurringSipPlanRecord {
    return {
      id: row.id,
      assetId: row.asset_id,
      accountId: row.account_id,
      amountMinor: row.amount_minor,
      currency: row.currency,
      frequency: normalizeFrequency(row.frequency),
      dayOfPeriod: row.day_of_period,
      nextRunDate: row.next_run_date,
      active: Number(row.active) === 1,
      autoPostOnNav: Number(row.auto_post_on_nav ?? 0) === 1,
      lastSettledNavDate: row.last_settled_nav_date ?? null,
      planHistory: parsePlanHistory(row.plan_history_json),
      note: row.note,
      lastExecutedAt: row.last_executed_at,
      createdAt: row.created_at,
      updatedAt: row.updated_at
    }
  }

  /**
   * Lists ALL recurring plans by default (both active AND paused) so paused plans never vanish.
   */
  public listPlans(options?: { activeOnly?: boolean; autoPostOnly?: boolean }): RecurringSipPlanRecord[] {
    const clauses: string[] = []
    if (options?.activeOnly) clauses.push('active = 1')
    if (options?.autoPostOnly) clauses.push('auto_post_on_nav = 1')
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''
    const rows = this.engine.all<RawSipPlanRow>(
      `SELECT * FROM sip_plans ${where} ORDER BY active DESC, next_run_date ASC, created_at ASC`
    )
    return rows.map((r) => this.mapRow(r))
  }

  public getPlanById(id: string): RecurringSipPlanRecord | null {
    const row = this.engine.get<RawSipPlanRow>('SELECT * FROM sip_plans WHERE id = ?', id)
    return row ? this.mapRow(row) : null
  }

  public upsertPlan(input: UpsertRecurringPlanInput): RecurringSipPlanRecord {
    return runAtomicWrite(this.engine, this.writeGate, () => {
      const nowIso = this.nowProvider().toISOString()
      const id = input.id?.trim() || `sip-${crypto.randomUUID()}`
      const existing = this.getPlanById(id)
      const frequency = normalizeFrequency(input.frequency)
      const dayOfPeriod = Math.max(1, Math.min(31, Math.trunc(input.dayOfPeriod ?? existing?.dayOfPeriod ?? 1)))
      const active = input.active ?? existing?.active ?? true
      const autoPostOnNav = input.autoPostOnNav ?? existing?.autoPostOnNav ?? false
      const lastSettledNavDate =
        input.lastSettledNavDate !== undefined
          ? input.lastSettledNavDate
          : (existing?.lastSettledNavDate ?? null)
      const planHistory = input.planHistory ?? existing?.planHistory ?? []

      if (existing) {
        this.engine.run(
          `UPDATE sip_plans SET
             asset_id = ?, account_id = ?, amount_minor = ?, currency = ?, frequency = ?,
             day_of_period = ?, next_run_date = ?, active = ?, auto_post_on_nav = ?,
             last_settled_nav_date = ?, plan_history_json = ?, note = ?, last_executed_at = ?,
             updated_at = ?
           WHERE id = ?`,
          input.assetId,
          input.accountId,
          Math.trunc(input.amountMinor),
          input.currency,
          frequency,
          dayOfPeriod,
          input.nextRunDate,
          active ? 1 : 0,
          autoPostOnNav ? 1 : 0,
          lastSettledNavDate,
          JSON.stringify(planHistory),
          input.note ?? existing.note ?? null,
          input.lastExecutedAt ?? existing.lastExecutedAt ?? null,
          nowIso,
          id
        )
      } else {
        this.engine.run(
          `INSERT INTO sip_plans (
             id, asset_id, account_id, amount_minor, currency, frequency, day_of_period,
             next_run_date, active, auto_post_on_nav, last_settled_nav_date, plan_history_json,
             note, last_executed_at, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          id,
          input.assetId,
          input.accountId,
          Math.trunc(input.amountMinor),
          input.currency,
          frequency,
          dayOfPeriod,
          input.nextRunDate,
          active ? 1 : 0,
          autoPostOnNav ? 1 : 0,
          lastSettledNavDate,
          JSON.stringify(planHistory),
          input.note ?? null,
          input.lastExecutedAt ?? null,
          nowIso,
          nowIso
        )
      }
      return this.getPlanById(id)!
    })
  }

  public recordSettledExecution(
    planId: string,
    entry: RecurringPlanHistoryEntry,
    nextRunDate: string
  ): RecurringSipPlanRecord | null {
    return runAtomicWrite(this.engine, this.writeGate, () => {
      const existing = this.getPlanById(planId)
      if (!existing) return null
      const nowIso = this.nowProvider().toISOString()
      const history = [...existing.planHistory, entry].slice(-500)
      const nextSettledDate = entry.settledNavDate ?? entry.executedDate
      this.engine.run(
        `UPDATE sip_plans SET
           next_run_date = ?, last_settled_nav_date = ?, last_executed_at = ?,
           plan_history_json = ?, updated_at = ?
         WHERE id = ?`,
        nextRunDate,
        nextSettledDate,
        nowIso,
        JSON.stringify(history),
        nowIso,
        planId
      )
      return this.getPlanById(planId)
    })
  }

  public setPlanActive(planId: string, active: boolean): RecurringSipPlanRecord | null {
    return runAtomicWrite(this.engine, this.writeGate, () => {
      const nowIso = this.nowProvider().toISOString()
      this.engine.run(
        'UPDATE sip_plans SET active = ?, updated_at = ? WHERE id = ?',
        active ? 1 : 0,
        nowIso,
        planId
      )
      return this.getPlanById(planId)
    })
  }

  public deletePlan(planId: string): boolean {
    return runAtomicWrite(this.engine, this.writeGate, () => {
      const res = this.engine.run('DELETE FROM sip_plans WHERE id = ?', planId)
      return Number(res.changes) > 0
    })
  }
}
