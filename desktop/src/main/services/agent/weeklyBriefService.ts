// Scheduled Proactive Patrol & Weekly Brief Service (docs/V1_4_CONTRACT.md Section B.3).
// Combines 11-rule ledger contradiction audit + rebalance drift + upcoming 7-day earnings
// -> generates bilingual `ai_weekly_brief_v1` (<= 64 KiB), persists in SQLite `app_meta`,
// and emits `AI_WEEKLY_BRIEF_UPSERT` into E2E encrypted cross-device sync (blocked in demo mode!).

import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import type { SqliteEngine } from '../../db/engine'
import type { DomainRepositories } from '../../db/repositories'
import type { ProfileId } from '../../../shared/types/domain'
import type { SyncOutboxWriter } from '../sync/SyncContracts'
import { auditLedgerContradictions } from '../../../shared/engine/ledgerContradictionAuditor'
import {
  buildDeterministicWeeklyBrief,
  validateAndSanitizeWeeklyBriefV1,
  type AiWeeklyBriefV1
} from '../../../shared/engine/weeklyBrief'
import { getTodayIsoInTimezone } from '../../../shared/engine/obligations'

export const AI_WEEKLY_BRIEFS_META_KEY = 'ai_weekly_briefs_v1' as const
export const WEEKLY_PATROL_SCHEDULE_FILENAME = 'weekly-patrol-schedule.json' as const

export interface WeeklyPatrolScheduleConfig {
  enabled: boolean
  /** Day of week: 0 (Sunday) .. 6 (Saturday), default 0 (Sunday) */
  dayOfWeek: number
  /** Local hour 0..23, default 20 (20:00) */
  hourLocal: number
  lastRunAt: string | null
  updatedAt: string
}

export const DEFAULT_WEEKLY_PATROL_SCHEDULE: WeeklyPatrolScheduleConfig = {
  enabled: false,
  dayOfWeek: 0,
  hourLocal: 20,
  lastRunAt: null,
  updatedAt: '1970-01-01T00:00:00.000Z'
}

export interface UpcomingEarningsCatalystHint {
  symbol: string
  reportDate: string
  companyName?: string
}

export interface WeeklyBriefServiceDeps {
  securityDir: string
  getEngine: () => SqliteEngine | null
  getRepositories: () => DomainRepositories | null
  getActiveProfile: () => ProfileId
  getSyncOutboxWriter?: () => SyncOutboxWriter | null
  getUpcomingEarnings?: () => UpcomingEarningsCatalystHint[]
  getLocale?: () => 'zh-CN' | 'en'
  getDeviceLabel?: () => string
  nowProvider?: () => Date
}

export class WeeklyBriefService {
  private readonly schedulePath: string
  private readonly deps: WeeklyBriefServiceDeps
  private readonly nowProvider: () => Date

  constructor(deps: WeeklyBriefServiceDeps) {
    this.deps = deps
    this.schedulePath = path.join(deps.securityDir, WEEKLY_PATROL_SCHEDULE_FILENAME)
    this.nowProvider = deps.nowProvider ?? (() => new Date())
  }

  public getSchedule(): WeeklyPatrolScheduleConfig {
    if (!fs.existsSync(this.schedulePath)) {
      return { ...DEFAULT_WEEKLY_PATROL_SCHEDULE }
    }
    try {
      const raw = JSON.parse(fs.readFileSync(this.schedulePath, 'utf8')) as Partial<WeeklyPatrolScheduleConfig>
      return {
        enabled: typeof raw.enabled === 'boolean' ? raw.enabled : DEFAULT_WEEKLY_PATROL_SCHEDULE.enabled,
        dayOfWeek:
          typeof raw.dayOfWeek === 'number' && Number.isInteger(raw.dayOfWeek) && raw.dayOfWeek >= 0 && raw.dayOfWeek <= 6
            ? raw.dayOfWeek
            : DEFAULT_WEEKLY_PATROL_SCHEDULE.dayOfWeek,
        hourLocal:
          typeof raw.hourLocal === 'number' && Number.isInteger(raw.hourLocal) && raw.hourLocal >= 0 && raw.hourLocal <= 23
            ? raw.hourLocal
            : DEFAULT_WEEKLY_PATROL_SCHEDULE.hourLocal,
        lastRunAt: typeof raw.lastRunAt === 'string' ? raw.lastRunAt : null,
        updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : DEFAULT_WEEKLY_PATROL_SCHEDULE.updatedAt
      }
    } catch {
      return { ...DEFAULT_WEEKLY_PATROL_SCHEDULE }
    }
  }

  public updateSchedule(
    patch: Partial<Pick<WeeklyPatrolScheduleConfig, 'enabled' | 'dayOfWeek' | 'hourLocal'>>
  ): WeeklyPatrolScheduleConfig {
    const current = this.getSchedule()
    const next: WeeklyPatrolScheduleConfig = {
      ...current,
      enabled: patch.enabled ?? current.enabled,
      dayOfWeek:
        patch.dayOfWeek !== undefined
          ? Math.max(0, Math.min(6, Math.trunc(patch.dayOfWeek)))
          : current.dayOfWeek,
      hourLocal:
        patch.hourLocal !== undefined
          ? Math.max(0, Math.min(23, Math.trunc(patch.hourLocal)))
          : current.hourLocal,
      updatedAt: this.nowProvider().toISOString()
    }
    this.persistSchedule(next)
    return next
  }

  private persistSchedule(config: WeeklyPatrolScheduleConfig): void {
    fs.mkdirSync(this.deps.securityDir, { recursive: true })
    const tmpPath = `${this.schedulePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`
    fs.writeFileSync(tmpPath, JSON.stringify(config, null, 2), 'utf8')
    fs.renameSync(tmpPath, this.schedulePath)
  }

  public listBriefs(): AiWeeklyBriefV1[] {
    const engine = this.deps.getEngine()
    if (!engine || !engine.isOpen()) return []
    const row = engine.get<{ value_json: string }>(
      'SELECT value_json FROM app_meta WHERE key = ?',
      AI_WEEKLY_BRIEFS_META_KEY
    )
    if (!row?.value_json) return []
    try {
      const parsed = JSON.parse(row.value_json) as unknown
      if (!Array.isArray(parsed)) return []
      const out: AiWeeklyBriefV1[] = []
      for (const item of parsed) {
        const res = validateAndSanitizeWeeklyBriefV1(item)
        if (res.ok && res.brief) out.push(res.brief)
      }
      out.sort((a, b) => b.generatedAt.localeCompare(a.generatedAt))
      return out
    } catch {
      return []
    }
  }

  public getLatestBrief(): AiWeeklyBriefV1 | null {
    const list = this.listBriefs()
    return list[0] ?? null
  }

  public saveBriefLocally(brief: AiWeeklyBriefV1): AiWeeklyBriefV1 {
    const validated = validateAndSanitizeWeeklyBriefV1(brief, { rejectUnsafeMarkup: true })
    if (!validated.ok || !validated.brief) {
      throw new Error(validated.error ?? 'Invalid weekly brief payload')
    }
    const engine = this.deps.getEngine()
    if (!engine || !engine.isOpen() || engine.isFrozenReadOnly()) {
      return validated.brief
    }
    const existing = this.listBriefs()
    const map = new Map<string, AiWeeklyBriefV1>()
    for (const b of existing) map.set(b.briefId, b)
    map.set(validated.brief.briefId, validated.brief)
    const merged = Array.from(map.values())
      .sort((a, b) => b.generatedAt.localeCompare(a.generatedAt))
      .slice(0, 52)
    engine.run(
      `INSERT INTO app_meta (key, value_json, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      AI_WEEKLY_BRIEFS_META_KEY,
      JSON.stringify(merged),
      this.nowProvider().toISOString()
    )
    return validated.brief
  }

  public isPatrolDue(now: Date = this.nowProvider()): boolean {
    const sched = this.getSchedule()
    if (!sched.enabled) return false
    if (now.getDay() !== sched.dayOfWeek || now.getHours() < sched.hourLocal) {
      return false
    }
    if (!sched.lastRunAt) return true
    const lastMs = Date.parse(sched.lastRunAt)
    if (!Number.isFinite(lastMs)) return true
    // At most once per 20 hours
    return now.getTime() - lastMs >= 20 * 3600 * 1000
  }

  public runPatrolNow(options?: {
    locale?: 'zh-CN' | 'en'
    emitToSync?: boolean
  }): { brief: AiWeeklyBriefV1; syncedOpId: string | null } {
    const now = this.nowProvider()
    const nowIso = now.toISOString()
    const todayIso = getTodayIsoInTimezone(now, 'Asia/Shanghai')
    const locale = options?.locale ?? this.deps.getLocale?.() ?? 'zh-CN'
    const repos = this.deps.getRepositories()

    let auditIssues: Array<{ code: string; severity: 'critical' | 'warn' | 'info'; summary: string }> = []
    let rebalanceDriftMaxBps = 0
    let topDriftedBucketLabel: string | null = null
    let cumulativeTwrBps: number | null = null
    let hasCashShortfall = false
    const heldSymbols = new Set<string>()

    if (repos) {
      try {
        const settings = repos.portfolio.getSettings()
        const accounts = repos.portfolio.listAccounts({ includeArchived: true })
        const assets = repos.portfolio.listAssets({ includeArchived: true })
        const events = repos.portfolio.listEvents({ limit: 5000 })
        const positions = repos.portfolio.listPositions({ scope: 'investment' })
        const fxRates = repos.portfolio.getFxRates()
        const quotes = repos.portfolio.getQuotesCache()
        const locks = repos.portfolio.reconciliation.listLocks()

        for (const pos of positions) {
          if (pos.quantityScaled > 0) heldSymbols.add(pos.asset.symbol.toUpperCase())
        }

        const audit = auditLedgerContradictions({
          accounts,
          assets,
          events,
          fxRates,
          quotes,
          reconciliationLocks: locks,
          baseCurrency: settings.baseCurrency,
          asOfDate: todayIso
        })
        auditIssues = audit.findings.map((f) => ({
          code: f.ruleCode,
          severity: f.severity === 'error' ? 'critical' : f.severity === 'warn' ? 'warn' : 'info',
          summary: locale === 'en' ? f.titleEn : f.titleZh
        }))
      } catch {
        // Non-fatal fallback
      }

      try {
        const sim = repos.portfolio.simulateRebalance({
          mode: 'asset_class',
          groupScopeKey: 'ALL',
          fundingSource: 'portfolio_cash',
          strategy: 'incremental_buy_only'
        })
        for (const order of sim.orders) {
          const absDrift = Math.abs(order.driftBps)
          if (absDrift > rebalanceDriftMaxBps) {
            rebalanceDriftMaxBps = absDrift
            topDriftedBucketLabel = order.label
          }
        }
      } catch {
        // No rebalance target configured yet -> 0 drift
      }

      try {
        const settings = repos.portfolio.getSettings()
        const cashMetrics = repos.obligations.getCashMetrics(
          todayIso,
          settings.obligationReserveWindowDays
        )
        hasCashShortfall =
          cashMetrics.accountShortfalls.length > 0 || cashMetrics.familyRealInvestableBaseMinor < 0
      } catch {
        // Non-fatal
      }

      try {
        const twr = repos.portfolio.getTwrSeries({ scope: 'net_worth', groupScopeKey: 'ALL' })
        if (twr.cumulativeTwr !== null && Number.isFinite(twr.cumulativeTwr)) {
          cumulativeTwrBps = Math.round(twr.cumulativeTwr * 10_000)
        }
      } catch {
        // Non-fatal
      }
    }

    // Filter upcoming 7-day earnings catalysts (prioritize held symbols, else include upcoming top catalysts)
    const endWindowMs = now.getTime() + 7 * 86_400_000
    const endWindowIso = new Date(endWindowMs).toISOString().slice(0, 10)
    const rawEarnings = this.deps.getUpcomingEarnings?.() ?? []
    const upcomingIn7d = rawEarnings.filter(
      (e) => e.reportDate >= todayIso && e.reportDate <= endWindowIso
    )
    const matchedHeld = upcomingIn7d.filter((e) => heldSymbols.has(e.symbol.toUpperCase()))
    const relevantEarnings = matchedHeld.length > 0 ? matchedHeld : upcomingIn7d

    const brief = buildDeterministicWeeklyBrief({
      nowIso,
      locale,
      sourceDevice: this.deps.getDeviceLabel?.() ?? 'Desktop',
      auditIssues,
      rebalanceDriftMaxBps,
      topDriftedBucketLabel,
      upcomingEarnings: relevantEarnings,
      cumulativeTwrBps,
      hasCashShortfall
    })

    const saved = this.saveBriefLocally(brief)

    // Update schedule lastRunAt
    try {
      const sched = this.getSchedule()
      this.persistSchedule({
        ...sched,
        lastRunAt: nowIso,
        updatedAt: nowIso
      })
    } catch {
      // Non-fatal
    }

    // Emit AI_WEEKLY_BRIEF_UPSERT into E2E encrypted sync (STRICTLY blocked in demo mode!)
    let syncedOpId: string | null = null
    if (options?.emitToSync !== false && this.deps.getActiveProfile() !== 'demo') {
      const writer = this.deps.getSyncOutboxWriter?.()
      if (writer) {
        try {
          const emitted = writer.emitOperation({
            businessDate: todayIso,
            opType: 'AI_WEEKLY_BRIEF_UPSERT',
            entityType: 'ai_weekly_brief',
            entityId: saved.briefId,
            payload: saved as unknown as Record<string, unknown>
          })
          syncedOpId = emitted.operationId
        } catch {
          // Non-fatal if sync not initialized yet
        }
      }
    }

    return { brief: saved, syncedOpId }
  }
}
