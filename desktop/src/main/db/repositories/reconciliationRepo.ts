// Month-End Reconciliation Lock repository (Schema v7, v0.7).
// Persists scope/group-level reconciliation seals, filters retro-edit warnings strictly
// to legs inside the lock's `(scope, groupScopeKey)`, and resolves historical expected
// balances strictly as of the requested `asOfDate`.

import crypto from 'node:crypto'
import type {
  LedgerEventType,
  ReconciliationDiffItem,
  ReconciliationLockRecord,
  ReconciliationStatusResult,
  SetReconciliationLockInput,
  ViewScope
} from '../../../shared/types/domain'
import { RECONCILIATION_DIFF_CATEGORIES } from '../../../shared/types/domain'
import {
  buildReconciliationStatus,
  computeReconciliationDiff,
  type ReconciliationEventSample
} from '../../../shared/engine/reconciliation'
import { getTodayIsoInTimezone } from '../../../shared/engine/obligations'
import { DbEngineError, type SqliteEngine } from '../engine'
import { runAtomicWrite, type RepositoryOptions, type RepositoryWriteGate } from './settingsAlertsRepo'

const ALL_GROUP_SCOPE_KEY = 'ALL'

export interface ReconciliationRepositoryOptions extends RepositoryOptions {
  computeExpectedForDate?: (args: {
    scope: ViewScope
    groupScopeKey: string
    asOfDate: string
  }) => {
    expectedNetWorthBaseMinorForDate: number | null
    expectedByAccountForDate: Record<string, number>
  }
}

interface ReconciliationLockRow {
  id: string
  scope: ViewScope
  group_scope_key: string
  locked_through_date: string
  expected_net_worth_base_minor: number
  observed_net_worth_base_minor: number
  diff_base_minor: number
  explained_base_minor: number
  unexplained_base_minor: number
  diff_items_json: string
  note: string | null
  locked_at: string
  updated_at: string
}

function parseDiffItems(raw: string): ReconciliationDiffItem[] {
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    const out: ReconciliationDiffItem[] = []
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue
      const rec = item as Record<string, unknown>
      const category = (RECONCILIATION_DIFF_CATEGORIES as readonly string[]).includes(
        String(rec.category)
      )
        ? (rec.category as ReconciliationDiffItem['category'])
        : 'other'
      const amount = typeof rec.amountBaseMinor === 'number' ? Math.trunc(rec.amountBaseMinor) : 0
      out.push({
        category,
        label: typeof rec.label === 'string' ? rec.label : category,
        amountBaseMinor: Number.isSafeInteger(amount) ? amount : 0,
        note: typeof rec.note === 'string' ? rec.note : null
      })
    }
    return out
  } catch {
    return []
  }
}

function mapLockRow(r: ReconciliationLockRow): ReconciliationLockRecord {
  return {
    id: r.id,
    scope: r.scope,
    groupScopeKey: r.group_scope_key,
    lockedThroughDate: r.locked_through_date,
    expectedNetWorthBaseMinor: r.expected_net_worth_base_minor,
    observedNetWorthBaseMinor: r.observed_net_worth_base_minor,
    diffBaseMinor: r.diff_base_minor,
    explainedBaseMinor: r.explained_base_minor,
    unexplainedBaseMinor: r.unexplained_base_minor,
    diffItems: parseDiffItems(r.diff_items_json),
    note: r.note,
    lockedAt: r.locked_at,
    updatedAt: r.updated_at
  }
}

export class ReconciliationRepository {
  private readonly engine: SqliteEngine
  private readonly writeGate?: RepositoryWriteGate
  private readonly nowProvider: () => Date
  private readonly idGenerator: () => string
  private readonly computeExpectedForDate?: ReconciliationRepositoryOptions['computeExpectedForDate']

  constructor(engine: SqliteEngine, options: ReconciliationRepositoryOptions = {}) {
    this.engine = engine
    this.writeGate = options.writeGate
    this.nowProvider = options.nowProvider ?? (() => new Date())
    this.idGenerator = options.idGenerator ?? (() => crypto.randomUUID())
    this.computeExpectedForDate = options.computeExpectedForDate
  }

  private nowIso(): string {
    return this.nowProvider().toISOString()
  }

  public listLocks(input?: { scope?: ViewScope; groupScopeKey?: string }): ReconciliationLockRecord[] {
    const where: string[] = []
    const params: string[] = []
    if (input?.scope) {
      where.push('scope = ?')
      params.push(input.scope)
    }
    if (input?.groupScopeKey) {
      where.push('group_scope_key = ?')
      params.push(input.groupScopeKey)
    }
    const sql = `SELECT * FROM reconciliation_locks
      ${where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY locked_through_date DESC, locked_at DESC, id ASC`
    return this.engine.all<ReconciliationLockRow>(sql, ...params).map(mapLockRow)
  }

  public getLockById(id: string): ReconciliationLockRecord | null {
    const row = this.engine.get<ReconciliationLockRow>(
      'SELECT * FROM reconciliation_locks WHERE id = ?',
      id
    )
    return row ? mapLockRow(row) : null
  }

  public setLock(input: SetReconciliationLockInput): ReconciliationLockRecord {
    const scope = input.scope
    const groupScopeKey = input.groupScopeKey ?? ALL_GROUP_SCOPE_KEY
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input.lockedThroughDate)) {
      throw new DbEngineError('VALIDATION_ERROR', 'lockedThroughDate must be formatted as YYYY-MM-DD')
    }
    const today = getTodayIsoInTimezone(this.nowProvider(), 'Asia/Shanghai')
    if (input.lockedThroughDate > today) {
      throw new DbEngineError('VALIDATION_ERROR', 'Cannot seal a reconciliation period in the future')
    }
    const diffItems = (input.diffItems ?? []).map((item) => ({
      category: item.category,
      label: item.label,
      amountBaseMinor: Math.trunc(item.amountBaseMinor),
      note: item.note ?? null
    }))
    const diff = computeReconciliationDiff({
      expectedNetWorthBaseMinor: input.expectedNetWorthBaseMinor,
      observedNetWorthBaseMinor: input.observedNetWorthBaseMinor,
      diffItems
    })
    const nowIso = this.nowIso()

    return runAtomicWrite(this.engine, this.writeGate, () => {
      let targetId: string | null = null
      if (input.id) {
        const existing = this.engine.get<{ id: string }>(
          'SELECT id FROM reconciliation_locks WHERE id = ?',
          input.id
        )
        if (!existing) {
          throw new DbEngineError('NOT_FOUND', `Reconciliation lock ${input.id} not found`)
        }
        targetId = existing.id
        const clash = this.engine.get<{ id: string }>(
          `SELECT id FROM reconciliation_locks
           WHERE scope = ? AND group_scope_key = ? AND locked_through_date = ? AND id != ?`,
          scope,
          groupScopeKey,
          input.lockedThroughDate,
          targetId
        )
        if (clash) {
          throw new DbEngineError(
            'CONFLICT',
            'Another reconciliation lock already seals this scope, group and date'
          )
        }
      } else {
        const existing = this.engine.get<{ id: string }>(
          `SELECT id FROM reconciliation_locks
           WHERE scope = ? AND group_scope_key = ? AND locked_through_date = ?`,
          scope,
          groupScopeKey,
          input.lockedThroughDate
        )
        targetId = existing?.id ?? null
      }

      if (targetId) {
        this.engine.run(
          `UPDATE reconciliation_locks
           SET scope = ?, group_scope_key = ?, locked_through_date = ?,
               expected_net_worth_base_minor = ?, observed_net_worth_base_minor = ?,
               diff_base_minor = ?, explained_base_minor = ?, unexplained_base_minor = ?,
               diff_items_json = ?, note = ?, locked_at = ?, updated_at = ?
           WHERE id = ?`,
          scope,
          groupScopeKey,
          input.lockedThroughDate,
          diff.expectedNetWorthBaseMinor,
          diff.observedNetWorthBaseMinor,
          diff.diffBaseMinor,
          diff.explainedBaseMinor,
          diff.unexplainedBaseMinor,
          JSON.stringify(diffItems),
          input.note ?? null,
          nowIso,
          nowIso,
          targetId
        )
      } else {
        targetId = this.idGenerator()
        this.engine.run(
          `INSERT INTO reconciliation_locks (
            id, scope, group_scope_key, locked_through_date,
            expected_net_worth_base_minor, observed_net_worth_base_minor,
            diff_base_minor, explained_base_minor, unexplained_base_minor,
            diff_items_json, note, locked_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          targetId,
          scope,
          groupScopeKey,
          input.lockedThroughDate,
          diff.expectedNetWorthBaseMinor,
          diff.observedNetWorthBaseMinor,
          diff.diffBaseMinor,
          diff.explainedBaseMinor,
          diff.unexplainedBaseMinor,
          JSON.stringify(diffItems),
          input.note ?? null,
          nowIso,
          nowIso
        )
      }
      const saved = this.getLockById(targetId)
      if (!saved) {
        throw new DbEngineError('INTERNAL_ERROR', 'Reconciliation lock vanished after write')
      }
      return saved
    })
  }

  public deleteLock(id: string): { deleted: boolean } {
    return runAtomicWrite(this.engine, this.writeGate, () => {
      const res = this.engine.run('DELETE FROM reconciliation_locks WHERE id = ?', id)
      return { deleted: Number(res.changes) > 0 }
    })
  }

  /**
   * Loads ONLY ledger events that can affect the target `(scope, groupScopeKey)` AND were
   * created after the lock timestamp for dates `<= max(lockedThroughDate)`.
   * A backdated deposit in group B never raises a retro-edit warning against group A's lock.
   */
  private loadRetroCandidateEvents(
    locks: ReconciliationLockRecord[],
    scope: ViewScope,
    groupScopeKey: string
  ): ReconciliationEventSample[] {
    if (locks.length === 0) return []
    let maxThrough = locks[0].lockedThroughDate
    let minLockedAt = locks[0].lockedAt
    for (const l of locks) {
      if (l.lockedThroughDate > maxThrough) maxThrough = l.lockedThroughDate
      if (l.lockedAt < minLockedAt) minLockedAt = l.lockedAt
    }

    const candidates = this.engine.all<{
      id: string
      event_type: LedgerEventType
      event_date: string
      created_at: string
    }>(
      `SELECT id, event_type, event_date, created_at
       FROM ledger_events
       WHERE event_date <= ? AND created_at > ?
       ORDER BY event_date ASC, seq_in_day ASC, id ASC`,
      maxThrough,
      minLockedAt
    )
    if (candidates.length === 0) return []

    // Global net_worth / ALL covers every event
    if (scope === 'net_worth' && groupScopeKey === ALL_GROUP_SCOPE_KEY) {
      return candidates.map((r) => ({
        id: r.id,
        eventType: r.event_type,
        eventDate: r.event_date,
        createdAt: r.created_at,
        updatedAt: null
      }))
    }

    const ids = candidates.map((c) => c.id)
    const inClause = ids.map(() => '?').join(', ')
    const matchedIds = new Set<string>()
    const requireInvest = scope === 'investment'
    const requireGroup = groupScopeKey !== ALL_GROUP_SCOPE_KEY

    const posRows = this.engine.all<{
      event_id: string
      eff_group: string | null
      include_inv: number
      asset_class: string
    }>(
      `SELECT pe.event_id,
              COALESCE(pe.group_id_snapshot, a.group_id, acc.group_id) AS eff_group,
              pe.include_in_investment_snapshot AS include_inv,
              a.asset_class AS asset_class
       FROM position_entries pe
       JOIN assets a ON a.id = pe.asset_id
       JOIN accounts acc ON acc.id = pe.account_id
       WHERE pe.event_id IN (${inClause})`,
      ...ids
    )
    for (const r of posRows) {
      if (requireInvest && (r.include_inv !== 1 || r.asset_class === 'real_estate' || r.asset_class === 'liability')) {
        continue
      }
      if (requireGroup && r.eff_group !== groupScopeKey) continue
      matchedIds.add(r.event_id)
    }

    const cashRows = this.engine.all<{
      event_id: string
      eff_group: string | null
      include_inv: number
    }>(
      `SELECT ce.event_id,
              COALESCE(ce.group_id_snapshot, acc.group_id) AS eff_group,
              ce.include_in_investment_snapshot AS include_inv
       FROM cash_entries ce
       JOIN accounts acc ON acc.id = ce.account_id
       WHERE ce.event_id IN (${inClause})`,
      ...ids
    )
    for (const r of cashRows) {
      if (requireInvest && r.include_inv !== 1) continue
      if (requireGroup && r.eff_group !== groupScopeKey) continue
      matchedIds.add(r.event_id)
    }

    const cpRows = this.engine.all<{
      event_id: string
      group_id: string
      include_in_investment: number
    }>(
      `SELECT cp.event_id, acc.group_id, acc.include_in_investment
       FROM cash_checkpoints cp
       JOIN accounts acc ON acc.id = cp.account_id
       WHERE cp.event_id IN (${inClause})`,
      ...ids
    )
    for (const r of cpRows) {
      if (requireInvest && r.include_in_investment !== 1) continue
      if (requireGroup && r.group_id !== groupScopeKey) continue
      matchedIds.add(r.event_id)
    }

    const calRows = this.engine.all<{
      event_id: string
      eff_group: string | null
      include_inv: number
      asset_class: string
    }>(
      `SELECT cal.event_id,
              COALESCE(a.group_id, acc.group_id) AS eff_group,
              a.include_in_investment AS include_inv,
              a.asset_class AS asset_class
       FROM calibration_entries cal
       JOIN assets a ON a.id = cal.asset_id
       JOIN accounts acc ON acc.id = a.account_id
       WHERE cal.event_id IN (${inClause})`,
      ...ids
    )
    for (const r of calRows) {
      if (requireInvest && (r.include_inv !== 1 || r.asset_class === 'real_estate' || r.asset_class === 'liability')) {
        continue
      }
      if (requireGroup && r.eff_group !== groupScopeKey) continue
      matchedIds.add(r.event_id)
    }

    return candidates
      .filter((r) => matchedIds.has(r.id))
      .map((r) => ({
        id: r.id,
        eventType: r.event_type,
        eventDate: r.event_date,
        createdAt: r.created_at,
        updatedAt: null
      }))
  }

  public getStatus(input?: {
    scope?: ViewScope
    groupScopeKey?: string
    asOfDate?: string
  }): ReconciliationStatusResult {
    const scope: ViewScope = input?.scope ?? 'net_worth'
    const groupScopeKey = input?.groupScopeKey ?? ALL_GROUP_SCOPE_KEY
    const asOfDate = input?.asOfDate ?? getTodayIsoInTimezone(this.nowProvider(), 'Asia/Shanghai')
    const locks = this.listLocks({ scope, groupScopeKey })
    const expected = this.computeExpectedForDate
      ? this.computeExpectedForDate({ scope, groupScopeKey, asOfDate })
      : { expectedNetWorthBaseMinorForDate: null, expectedByAccountForDate: {} }

    return buildReconciliationStatus({
      scope,
      groupScopeKey,
      locks,
      events: this.loadRetroCandidateEvents(locks, scope, groupScopeKey),
      asOfDate,
      expectedNetWorthBaseMinorForDate: expected.expectedNetWorthBaseMinorForDate,
      expectedByAccountForDate: expected.expectedByAccountForDate
    })
  }

  public countRetroEditWarnings(scope: ViewScope, groupScopeKey: string, asOfDate: string): number {
    return this.getStatus({ scope, groupScopeKey, asOfDate }).retroEditWarnings.length
  }
}
