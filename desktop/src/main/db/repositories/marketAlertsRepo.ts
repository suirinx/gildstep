// Modular Market Alerts & Hysteresis Rule Repository (Round 5 Batch 1).
// Persists `market_alerts` and evaluates trigger / hysteresis reset / cooldown / quiet-hours
// state transitions deterministically without alert flapping.
// Strictly modular — ZERO lines added to portfolioRepo.ts.

import crypto from 'node:crypto'
import type { SQLInputValue } from 'node:sqlite'
import type { Market } from '../../../shared/types/domain'
import type { AlertHysteresisRuleRecord } from '../../../shared/schemas/round5Contracts'
import { SqliteEngine } from '../engine'
import { runAtomicWrite, type RepositoryWriteGate } from './settingsAlertsRepo'

export type MarketAlertRuleType = AlertHysteresisRuleRecord['ruleType']

export interface UpsertMarketAlertInput {
  id?: string
  symbol: string
  market?: Market | null
  ruleType: MarketAlertRuleType
  triggerThreshold: number
  hysteresisBand?: number
  cooldownMinutes?: number
  quietHoursStart?: string | null
  quietHoursEnd?: string | null
  armedState?: AlertHysteresisRuleRecord['armedState']
  enabled?: boolean
  note?: string | null
}

interface RawMarketAlertRow {
  id: string
  symbol: string
  market: Market | null
  rule_type: MarketAlertRuleType
  trigger_threshold: number
  hysteresis_band: number
  cooldown_minutes: number
  quiet_hours_start: string | null
  quiet_hours_end: string | null
  armed_state: AlertHysteresisRuleRecord['armedState']
  enabled: number
  last_triggered_at: string | null
  last_evaluated_value: number | null
  note: string | null
  created_at: string
  updated_at: string
}

export interface AlertEvaluationOutcome {
  ruleId: string
  shouldFire: boolean
  suppressedReason: 'disabled' | 'paused' | 'waiting_hysteresis_reset' | 'cooldown' | 'quiet_hours' | 'not_crossed' | null
  nextArmedState: AlertHysteresisRuleRecord['armedState']
}

function parseHhMmToMinutes(hhmm: string | null | undefined): number | null {
  if (!hhmm || !/^\d{2}:\d{2}$/.test(hhmm)) return null
  const [h, m] = hhmm.split(':').map((x) => Number.parseInt(x, 10))
  if (h < 0 || h > 23 || m < 0 || m > 59) return null
  return h * 60 + m
}

function isInsideQuietHours(
  localHhMm: string | null | undefined,
  startHhMm: string | null | undefined,
  endHhMm: string | null | undefined
): boolean {
  const cur = parseHhMmToMinutes(localHhMm)
  const start = parseHhMmToMinutes(startHhMm)
  const end = parseHhMmToMinutes(endHhMm)
  if (cur === null || start === null || end === null || start === end) return false
  if (start < end) return cur >= start && cur < end
  // Overnight quiet window e.g. 23:00 -> 07:00
  return cur >= start || cur < end
}

function isUpperBoundRule(ruleType: MarketAlertRuleType): boolean {
  return (
    ruleType === 'price_above' ||
    ruleType === 'intraday_change_above_bps' ||
    ruleType === 'fear_greed_threshold'
  )
}

/**
 * Pure deterministic alert evaluator with hysteresis reset band, cooldown, and quiet-hours suppression.
 */
export function evaluateMarketAlertHysteresis(
  rule: AlertHysteresisRuleRecord,
  observedValue: number,
  options: { nowIso: string; localHhMm?: string | null }
): AlertEvaluationOutcome {
  if (!rule.enabled) {
    return {
      ruleId: rule.id,
      shouldFire: false,
      suppressedReason: 'disabled',
      nextArmedState: rule.armedState
    }
  }
  if (rule.armedState === 'paused') {
    return {
      ruleId: rule.id,
      shouldFire: false,
      suppressedReason: 'paused',
      nextArmedState: 'paused'
    }
  }

  const upper = isUpperBoundRule(rule.ruleType)
  const band = Math.max(0, Math.trunc(rule.hysteresisBand))
  const threshold = Math.trunc(rule.triggerThreshold)
  const val = Math.trunc(observedValue)

  if (rule.armedState === 'triggered_waiting_reset') {
    const resetCrossed = upper ? val <= threshold - band : val >= threshold + band
    return {
      ruleId: rule.id,
      shouldFire: false,
      suppressedReason: 'waiting_hysteresis_reset',
      nextArmedState: resetCrossed ? 'armed' : 'triggered_waiting_reset'
    }
  }

  const crossed = upper ? val >= threshold : val <= threshold
  if (!crossed) {
    return {
      ruleId: rule.id,
      shouldFire: false,
      suppressedReason: 'not_crossed',
      nextArmedState: 'armed'
    }
  }

  if (rule.lastTriggeredAt && rule.cooldownMinutes > 0) {
    const lastMs = Date.parse(rule.lastTriggeredAt)
    const nowMs = Date.parse(options.nowIso)
    if (!Number.isNaN(lastMs) && !Number.isNaN(nowMs)) {
      const elapsedMinutes = (nowMs - lastMs) / 60_000
      if (elapsedMinutes < rule.cooldownMinutes) {
        return {
          ruleId: rule.id,
          shouldFire: false,
          suppressedReason: 'cooldown',
          nextArmedState: 'armed'
        }
      }
    }
  }

  if (isInsideQuietHours(options.localHhMm, rule.quietHoursStart, rule.quietHoursEnd)) {
    return {
      ruleId: rule.id,
      shouldFire: false,
      suppressedReason: 'quiet_hours',
      nextArmedState: 'armed'
    }
  }

  return {
    ruleId: rule.id,
    shouldFire: true,
    suppressedReason: null,
    nextArmedState: band > 0 ? 'triggered_waiting_reset' : 'armed'
  }
}

export class MarketAlertsRepository {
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
    this.engine.exec(`
      CREATE TABLE IF NOT EXISTS market_alerts (
        id TEXT PRIMARY KEY,
        symbol TEXT NOT NULL,
        market TEXT,
        rule_type TEXT NOT NULL CHECK (rule_type IN (
          'price_above', 'price_below', 'intraday_change_above_bps', 'intraday_change_below_bps',
          'drawdown_from_peak_bps', 'qdii_quota_status_change', 'fear_greed_threshold'
        )),
        trigger_threshold INTEGER NOT NULL,
        hysteresis_band INTEGER NOT NULL DEFAULT 0 CHECK (hysteresis_band >= 0),
        cooldown_minutes INTEGER NOT NULL DEFAULT 60 CHECK (cooldown_minutes >= 0),
        quiet_hours_start TEXT,
        quiet_hours_end TEXT,
        armed_state TEXT NOT NULL DEFAULT 'armed' CHECK (armed_state IN ('armed', 'triggered_waiting_reset', 'paused')),
        enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
        last_triggered_at TEXT,
        last_evaluated_value INTEGER,
        note TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `)
    this.engine.exec(
      'CREATE INDEX IF NOT EXISTS idx_market_alerts_enabled_symbol ON market_alerts(enabled, symbol);'
    )
  }

  private mapRow(r: RawMarketAlertRow): AlertHysteresisRuleRecord {
    return {
      id: r.id,
      symbol: r.symbol,
      market: r.market,
      ruleType: r.rule_type,
      triggerThreshold: r.trigger_threshold,
      hysteresisBand: r.hysteresis_band,
      cooldownMinutes: r.cooldown_minutes,
      quietHoursStart: r.quiet_hours_start,
      quietHoursEnd: r.quiet_hours_end,
      armedState: r.armed_state,
      enabled: Number(r.enabled) === 1,
      lastTriggeredAt: r.last_triggered_at,
      lastEvaluatedValue: r.last_evaluated_value,
      note: r.note,
      createdAt: r.created_at,
      updatedAt: r.updated_at
    }
  }

  public listAlerts(options?: { enabledOnly?: boolean; symbol?: string }): AlertHysteresisRuleRecord[] {
    const clauses: string[] = []
    const params: SQLInputValue[] = []
    if (options?.enabledOnly) clauses.push('enabled = 1')
    if (options?.symbol) {
      clauses.push('symbol = ?')
      params.push(options.symbol.trim().toUpperCase())
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''
    const rows = this.engine.all<RawMarketAlertRow>(
      `SELECT * FROM market_alerts ${where} ORDER BY enabled DESC, updated_at DESC`,
      ...params
    )
    return rows.map((r) => this.mapRow(r))
  }

  public getAlertById(id: string): AlertHysteresisRuleRecord | null {
    const row = this.engine.get<RawMarketAlertRow>('SELECT * FROM market_alerts WHERE id = ?', id)
    return row ? this.mapRow(row) : null
  }

  public upsertAlert(input: UpsertMarketAlertInput): AlertHysteresisRuleRecord {
    return runAtomicWrite(this.engine, this.writeGate, () => {
      const nowIso = this.nowProvider().toISOString()
      const id = input.id?.trim() || `malert-${crypto.randomUUID()}`
      const existing = this.getAlertById(id)
      const symbol = input.symbol.trim().toUpperCase()
      const hysteresisBand = Math.max(0, Math.trunc(input.hysteresisBand ?? existing?.hysteresisBand ?? 0))
      const cooldownMinutes = Math.max(0, Math.trunc(input.cooldownMinutes ?? existing?.cooldownMinutes ?? 60))
      const armedState = input.armedState ?? existing?.armedState ?? 'armed'
      const enabled = input.enabled ?? existing?.enabled ?? true

      this.engine.run(
        `INSERT INTO market_alerts (
           id, symbol, market, rule_type, trigger_threshold, hysteresis_band, cooldown_minutes,
           quiet_hours_start, quiet_hours_end, armed_state, enabled, last_triggered_at,
           last_evaluated_value, note, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           symbol = excluded.symbol,
           market = excluded.market,
           rule_type = excluded.rule_type,
           trigger_threshold = excluded.trigger_threshold,
           hysteresis_band = excluded.hysteresis_band,
           cooldown_minutes = excluded.cooldown_minutes,
           quiet_hours_start = excluded.quiet_hours_start,
           quiet_hours_end = excluded.quiet_hours_end,
           armed_state = excluded.armed_state,
           enabled = excluded.enabled,
           note = excluded.note,
           updated_at = excluded.updated_at`,
        id,
        symbol,
        input.market ?? existing?.market ?? null,
        input.ruleType,
        Math.trunc(input.triggerThreshold),
        hysteresisBand,
        cooldownMinutes,
        input.quietHoursStart !== undefined ? input.quietHoursStart : (existing?.quietHoursStart ?? null),
        input.quietHoursEnd !== undefined ? input.quietHoursEnd : (existing?.quietHoursEnd ?? null),
        armedState,
        enabled ? 1 : 0,
        existing?.lastTriggeredAt ?? null,
        existing?.lastEvaluatedValue ?? null,
        input.note !== undefined ? input.note : (existing?.note ?? null),
        existing?.createdAt ?? nowIso,
        nowIso
      )

      return this.getAlertById(id)!
    })
  }

  public evaluateAndPersist(
    ruleId: string,
    observedValue: number,
    options?: { nowIso?: string; localHhMm?: string | null }
  ): AlertEvaluationOutcome | null {
    return runAtomicWrite(this.engine, this.writeGate, () => {
      const rule = this.getAlertById(ruleId)
      if (!rule) return null
      const nowIso = options?.nowIso ?? this.nowProvider().toISOString()
      const outcome = evaluateMarketAlertHysteresis(rule, observedValue, {
        nowIso,
        localHhMm: options?.localHhMm ?? null
      })
      const nextTriggeredAt = outcome.shouldFire ? nowIso : (rule.lastTriggeredAt ?? null)
      this.engine.run(
        `UPDATE market_alerts
         SET armed_state = ?, last_triggered_at = ?, last_evaluated_value = ?, updated_at = ?
         WHERE id = ?`,
        outcome.nextArmedState,
        nextTriggeredAt,
        Math.trunc(observedValue),
        nowIso,
        ruleId
      )
      return outcome
    })
  }

  public deleteAlert(id: string): boolean {
    return runAtomicWrite(this.engine, this.writeGate, () => {
      const res = this.engine.run('DELETE FROM market_alerts WHERE id = ?', id)
      return Number(res.changes) > 0
    })
  }
}
