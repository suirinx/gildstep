// Unified Data & Portfolio Health Center Service (v1.9.5).
// Aggregates actionable issues across 5 categories (`prices`, `fx`, `transfers`, `accounts`, `xray`)
// with persistent dismissed issue IDs stored in `app_meta` (`health_dismissed_ids_v1`).

import {
  ALL_GROUP_SCOPE_KEY,
  type HealthCenterCategoryCounts,
  type HealthCenterIssue,
  type HealthCenterSeverity,
  type HealthCenterSummary,
  type Market,
  type QuoteCacheRecord
} from '../../../shared/types/domain'
import type { DbHealthStatus, FolioStoragePathsLike } from './healthCheckDeps'
import type { SqliteEngine } from '../../db/engine'
import type { DomainRepositories } from '../../db/repositories'

export const ALL_HEALTH_CHECK_KINDS = [
  'missing_price',
  'stale_fx',
  'balance_mismatch',
  'duplicate_import',
  'unpaired_transfer',
  'unconfirmed_corporate_action',
  'pending_otc_fund_nav',
  'missing_cost_basis',
  'sync_conflicts',
  'incomplete_backup',
  'database_anomaly'
] as const

export type HealthCheckKind = (typeof ALL_HEALTH_CHECK_KINDS)[number]

export const HEALTH_DISMISSED_IDS_META_KEY = 'health_dismissed_ids_v1' as const
const MAX_DISMISSED_IDS = 500
const DAY_MS = 86_400_000
const DEFAULT_QUOTE_STALE_MS = 7 * DAY_MS
const OTC_FUND_QUOTE_STALE_MS = 10 * DAY_MS
const FX_STALE_MS = 7 * DAY_MS
const BACKUP_STALE_MS = 7 * DAY_MS

export interface HealthCenterServiceDeps {
  getEngine: () => SqliteEngine | null
  getRepos: () => DomainRepositories | null
  getDbHealth?: () => DbHealthStatus | null
  getStoragePaths?: () => FolioStoragePathsLike | null
  getLatestBackupCreatedAt?: () => string | null
  getPendingSyncConflictCount?: () => number
  nowProvider?: () => Date
}

function parseTimestampMs(raw: string | null | undefined): number | null {
  if (!raw || typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  const normalized = /^\d{4}-\d{2}-\d{2}$/.test(trimmed) ? `${trimmed}T16:00:00Z` : trimmed
  const ms = Date.parse(normalized)
  return Number.isFinite(ms) ? ms : null
}

function resolveQuoteAgeMs(quote: QuoteCacheRecord, market: Market, nowMs: number): number | null {
  let ts: number | null = null
  if (quote.manualOverridePriceScaled != null && quote.manualOverridePriceScaled > 0) {
    ts =
      parseTimestampMs(quote.manualOverrideAt) ??
      parseTimestampMs(quote.fetchedAt) ??
      parseTimestampMs(quote.quoteAt)
  } else if (market === 'CN_OTC_FUND' && quote.navDate) {
    ts =
      parseTimestampMs(quote.navDate) ??
      parseTimestampMs(quote.quoteAt) ??
      parseTimestampMs(quote.fetchedAt)
  } else {
    ts = parseTimestampMs(quote.quoteAt) ?? parseTimestampMs(quote.fetchedAt)
  }
  return ts === null ? null : Math.max(0, nowMs - ts)
}

const SEVERITY_RANK: Record<HealthCenterSeverity, number> = {
  critical: 0,
  warn: 1,
  info: 2
}

export class HealthCenterService {
  private readonly deps: HealthCenterServiceDeps
  private readonly nowProvider: () => Date

  constructor(deps: HealthCenterServiceDeps) {
    this.deps = deps
    this.nowProvider = deps.nowProvider ?? (() => new Date())
  }

  private loadDismissedIds(engine: SqliteEngine | null): Set<string> {
    if (!engine || !engine.isOpen()) return new Set()
    try {
      const row = engine.get<{ value_json: string }>(
        'SELECT value_json FROM app_meta WHERE key = ?',
        HEALTH_DISMISSED_IDS_META_KEY
      )
      if (!row?.value_json) return new Set()
      const parsed = JSON.parse(row.value_json) as unknown
      if (!Array.isArray(parsed)) return new Set()
      return new Set(
        parsed
          .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
          .map((item) => item.trim())
      )
    } catch {
      return new Set()
    }
  }

  private saveDismissedIds(engine: SqliteEngine, ids: ReadonlySet<string>): void {
    const clean = Array.from(ids).slice(-MAX_DISMISSED_IDS)
    engine.run(
      'INSERT OR REPLACE INTO app_meta (key, value_json, updated_at) VALUES (?, ?, ?)',
      HEALTH_DISMISSED_IDS_META_KEY,
      JSON.stringify(clean),
      this.nowProvider().toISOString()
    )
  }

  public dismissHealthIssue(issueId: string): HealthCenterSummary {
    const cleanId = issueId.trim()
    const engine = this.deps.getEngine()
    if (cleanId && engine && engine.isOpen()) {
      const current = this.loadDismissedIds(engine)
      current.add(cleanId)
      this.saveDismissedIds(engine, current)
    }
    return this.getHealthCenter()
  }

  public restoreHealthIssue(issueId: string): HealthCenterSummary {
    const cleanId = issueId.trim()
    const engine = this.deps.getEngine()
    if (cleanId && engine && engine.isOpen()) {
      const current = this.loadDismissedIds(engine)
      if (current.delete(cleanId)) {
        this.saveDismissedIds(engine, current)
      }
    }
    return this.getHealthCenter()
  }

  public getHealthCenter(): HealthCenterSummary {
    const now = this.nowProvider()
    const nowMs = now.getTime()
    const generatedAt = now.toISOString()
    const engine = this.deps.getEngine()
    const repos = this.deps.getRepos()
    const dismissedSet = this.loadDismissedIds(engine)

    const issues: HealthCenterIssue[] = []

    // Check 11: Database anomaly (checked even if engine is closed or in Read-Only Recovery!)
    const dbHealth = this.deps.getDbHealth?.() ?? null
    if (dbHealth && dbHealth.state !== 'healthy') {
      const id = 'db:anomaly:unhealthy'
      issues.push({
        id,
        category: 'xray',
        severity: 'critical',
        titleKey: 'healthCenter.issue.databaseAnomaly.title',
        messageKey: 'healthCenter.issue.databaseAnomaly.message',
        params: {
          checkKind: 'database_anomaly',
          state: dbHealth.state
        },
        fixAction: {
          type: 'open_settings',
          targetView: 'settings',
          targetTab: 'doctor'
        },
        dismissed: dismissedSet.has(id)
      })
    }

    if (!engine || !engine.isOpen() || !repos) {
      const activeOnly = issues.filter((i) => !i.dismissed)
      return {
        generatedAt,
        totalActiveCount: activeOnly.length,
        criticalCount: activeOnly.filter((i) => i.severity === 'critical').length,
        warnCount: activeOnly.filter((i) => i.severity === 'warn').length,
        infoCount: activeOnly.filter((i) => i.severity === 'info').length,
        dismissedCount: issues.filter((i) => i.dismissed).length,
        countsByCategory: {
          prices: 0,
          fx: 0,
          transfers: 0,
          accounts: 0,
          xray: activeOnly.length
        },
        issues
      }
    }

    const settings = repos.portfolio.getSettings()
    const baseCurrency = settings.baseCurrency
    const positions = repos.portfolio.listPositions({
      scope: 'net_worth',
      groupScopeKey: ALL_GROUP_SCOPE_KEY
    })
    const quotes = repos.portfolio.getQuotesCache()
    const quoteByAssetId = new Map(quotes.map((q) => [q.assetId, q]))
    const fxRates = repos.portfolio.getFxRates()
    const fxByPair = new Map(fxRates.map((f) => [f.pair.toUpperCase(), f]))
    const accounts = repos.portfolio.listAccounts({ includeArchived: true })
    const accountById = new Map(accounts.map((a) => [a.id, a]))
    const cashBalances = repos.portfolio.listCashBalances()

    // 1. Prices: missing or stale quotes on held non-calibration positions
    for (const pos of positions) {
      const asset = pos.asset
      if (asset.trackingMode === 'calibration' || asset.assetClass === 'cash') continue
      if (pos.quantityScaled <= 0 && pos.pendingBuyAmountMinor <= 0) continue

      const quote = quoteByAssetId.get(pos.assetId)
      if (pos.missingPrice || !quote || ((quote.manualOverridePriceScaled ?? quote.officialPriceScaled) <= 0)) {
        const id = `prices:missing:${pos.assetId}`
        issues.push({
          id,
          category: 'prices',
          severity: 'critical',
          titleKey: 'healthCenter.issue.missingPrice.title',
          messageKey: 'healthCenter.issue.missingPrice.message',
          params: { symbol: asset.symbol, name: asset.name, market: asset.market },
          fixAction: {
            type: 'refresh_quotes',
            targetView: 'holdings',
            targetId: pos.assetId
          },
          dismissed: dismissedSet.has(id)
        })
        continue
      }

      const maxAgeMs =
        asset.market === 'CN_OTC_FUND' ? OTC_FUND_QUOTE_STALE_MS : DEFAULT_QUOTE_STALE_MS
      const ageMs = resolveQuoteAgeMs(quote, asset.market, nowMs)
      if (ageMs === null || ageMs > maxAgeMs) {
        const ageDays = ageMs === null ? 999 : Math.floor(ageMs / DAY_MS)
        const id = `prices:stale:${pos.assetId}`
        issues.push({
          id,
          category: 'prices',
          severity: 'warn',
          titleKey: 'healthCenter.issue.stalePrice.title',
          messageKey: 'healthCenter.issue.stalePrice.message',
          params: { symbol: asset.symbol, name: asset.name, days: ageDays },
          fixAction: {
            type: 'refresh_quotes',
            targetView: 'holdings',
            targetId: pos.assetId
          },
          dismissed: dismissedSet.has(id)
        })
      }
    }

    // 2. FX: missing or stale rates for non-base currencies used by active holdings/cash
    const usedCurrencies = new Set<string>()
    for (const pos of positions) {
      if (pos.quantityScaled > 0 && pos.asset.currency !== baseCurrency) {
        usedCurrencies.add(pos.asset.currency)
      }
    }
    for (const bal of cashBalances) {
      if (bal.totalMinor !== 0 && bal.currency !== baseCurrency) {
        usedCurrencies.add(bal.currency)
      }
    }
    for (const cur of Array.from(usedCurrencies).sort()) {
      const directPair = `${cur}/${baseCurrency}`
      const inversePair = `${baseCurrency}/${cur}`
      const fx = fxByPair.get(directPair) ?? fxByPair.get(inversePair)
      const effRate = fx ? (fx.manualOverrideMicros ?? fx.rateMicros) : 0
      if (!fx || effRate <= 0) {
        const id = `fx:missing:${directPair}`
        issues.push({
          id,
          category: 'fx',
          severity: 'critical',
          titleKey: 'healthCenter.issue.missingFx.title',
          messageKey: 'healthCenter.issue.missingFx.message',
          params: { pair: directPair, currency: cur, baseCurrency },
          fixAction: {
            type: 'refresh_fx',
            targetView: 'settings',
            targetTab: 'doctor'
          },
          dismissed: dismissedSet.has(id)
        })
      } else {
        const tsMs = parseTimestampMs(fx.quoteAt) ?? parseTimestampMs(fx.fetchedAt)
        const ageMs = tsMs === null ? null : Math.max(0, nowMs - tsMs)
        if (ageMs === null || ageMs > FX_STALE_MS) {
          const days = ageMs === null ? 999 : Math.floor(ageMs / DAY_MS)
          const id = `fx:stale:${directPair}`
          issues.push({
            id,
            category: 'fx',
            severity: 'warn',
            titleKey: 'healthCenter.issue.staleFx.title',
            messageKey: 'healthCenter.issue.staleFx.message',
            params: { pair: directPair, days },
            fixAction: {
              type: 'refresh_fx',
              targetView: 'settings',
              targetTab: 'doctor'
            },
            dismissed: dismissedSet.has(id)
          })
        }
      }
    }

    // 3. Transfers: unmatched cross-account transfer candidates
    try {
      const transferScan = repos.wealthPlanner.scanUnmatchedTransfers({ maxDayGap: 3 })
      for (const pair of transferScan.pairs) {
        const id = `transfers:unmatched:${pair.pairId}`
        issues.push({
          id,
          category: 'transfers',
          severity: 'warn',
          titleKey: 'healthCenter.issue.unmatchedTransfer.title',
          messageKey: 'healthCenter.issue.unmatchedTransfer.message',
          params: {
            fromAccount: pair.outflowLeg.accountName ?? pair.outflowLeg.accountId,
            toAccount: pair.inflowLeg.accountName ?? pair.inflowLeg.accountId,
            currency: pair.currency,
            amountMinor: pair.amountMinor,
            confidenceScore: pair.confidenceScore,
            dayGap: pair.dayGap
          },
          fixAction: {
            type: 'open_transfer_review',
            targetView: 'holdings',
            targetTab: 'activities',
            targetId: pair.pairId
          },
          dismissed: dismissedSet.has(id)
        })
      }
    } catch {
      // Non-fatal if transfer scan unavailable
    }

    // 4. Accounts: negative cash balances, cash checkpoint discrepancies, or archived account balances
    for (const bal of cashBalances) {
      const account = accountById.get(bal.accountId)
      const accountName = account?.name ?? bal.accountId
      if (bal.totalMinor < 0 && account?.accountType !== 'credit_card') {
        const id = `accounts:negative_cash:${bal.accountId}:${bal.currency}`
        issues.push({
          id,
          category: 'accounts',
          severity: 'warn',
          titleKey: 'healthCenter.issue.negativeCash.title',
          messageKey: 'healthCenter.issue.negativeCash.message',
          params: {
            accountName,
            currency: bal.currency,
            balanceMinor: bal.totalMinor
          },
          fixAction: {
            type: 'open_accounts',
            targetView: 'holdings',
            targetId: bal.accountId
          },
          dismissed: dismissedSet.has(id)
        })
      }
      if (bal.reconciliationDiscrepancyMinor !== 0) {
        const id = `accounts:discrepancy:${bal.accountId}:${bal.currency}`
        issues.push({
          id,
          category: 'accounts',
          severity: 'warn',
          titleKey: 'healthCenter.issue.cashDiscrepancy.title',
          messageKey: 'healthCenter.issue.cashDiscrepancy.message',
          params: {
            accountName,
            currency: bal.currency,
            discrepancyMinor: bal.reconciliationDiscrepancyMinor
          },
          fixAction: {
            type: 'open_accounts',
            targetView: 'holdings',
            targetId: bal.accountId
          },
          dismissed: dismissedSet.has(id)
        })
      }
      if (account?.archived && bal.totalMinor !== 0) {
        const id = `accounts:archived_balance:${bal.accountId}:${bal.currency}`
        issues.push({
          id,
          category: 'accounts',
          severity: 'info',
          titleKey: 'healthCenter.issue.archivedAccountBalance.title',
          messageKey: 'healthCenter.issue.archivedAccountBalance.message',
          params: { accountName, currency: bal.currency },
          fixAction: {
            type: 'open_accounts',
            targetView: 'settings',
            targetTab: 'ledger',
            targetId: bal.accountId
          },
          dismissed: dismissedSet.has(id)
        })
      }
    }

    // 5. X-Ray: failing or warning portfolio health checks
    try {
      const xray = repos.wealthPlanner.getPortfolioXray({
        scope: 'net_worth',
        groupScopeKey: ALL_GROUP_SCOPE_KEY
      })
      for (const check of xray.checks) {
        if (check.status === 'pass') continue
        const id = `xray:${check.id}`
        issues.push({
          id,
          category: 'xray',
          severity: check.status === 'fail' ? 'critical' : 'warn',
          titleKey: `healthCenter.issue.xray.${check.id}.title`,
          messageKey: `healthCenter.issue.xray.${check.id}.message`,
          params: {
            metricDisplay: check.metricDisplay,
            ...check.detailParams
          },
          fixAction: {
            type: 'open_xray',
            targetView: check.actionView,
            targetTab: check.actionTab ?? undefined,
            targetId: check.id
          },
          dismissed: dismissedSet.has(id)
        })
      }
    } catch {
      // Non-fatal if X-Ray cannot compute
    }

    // 6. Check 4: Suspected duplicate imported / recorded trades (same date, asset, qty, price)
    try {
      const dupRows = engine.all<{
        asset_id: string
        event_date: string
        cnt: number
      }>(
        `SELECT pe.asset_id AS asset_id,
                COALESCE(le.event_date, '') AS event_date,
                COUNT(*) AS cnt
         FROM position_entries pe
         JOIN ledger_events le ON le.id = pe.event_id
         WHERE le.event_type IN ('BUY', 'SELL')
           AND NOT EXISTS (SELECT 1 FROM ledger_events r WHERE r.reverses_event_id = le.id)
         GROUP BY pe.asset_id, le.event_date, le.event_type, pe.quantity_delta_scaled, pe.unit_price_scaled
         HAVING COUNT(*) > 1
         LIMIT 20`
      )
      for (const dup of dupRows) {
        const matchedPos = positions.find((p) => p.assetId === dup.asset_id)
        const id = `accounts:duplicate_import:${dup.asset_id}:${dup.event_date}`
        issues.push({
          id,
          category: 'accounts',
          severity: 'warn',
          titleKey: 'healthCenter.issue.duplicateImport.title',
          messageKey: 'healthCenter.issue.duplicateImport.message',
          params: {
            checkKind: 'duplicate_import',
            symbol: matchedPos?.asset.symbol ?? dup.asset_id,
            date: dup.event_date,
            count: dup.cnt
          },
          fixAction: {
            type: 'navigate',
            targetView: 'journal',
            targetTab: 'activities',
            targetId: dup.asset_id
          },
          dismissed: dismissedSet.has(id)
        })
      }
    } catch {
      // Safe fallback on alternate schema layouts
    }

    // 7. Check 6: Unconfirmed corporate actions (pending splits / dividends)
    try {
      const pendingCorp = engine.all<{ id: string; action_type: string; ex_date: string }>(
        `SELECT id, action_type, ex_date FROM corporate_actions WHERE status = 'pending_confirm' LIMIT 20`
      )
      for (const ca of pendingCorp) {
        const id = `accounts:unconfirmed_corp_action:${ca.id}`
        issues.push({
          id,
          category: 'accounts',
          severity: 'warn',
          titleKey: 'healthCenter.issue.unconfirmedCorporateAction.title',
          messageKey: 'healthCenter.issue.unconfirmedCorporateAction.message',
          params: {
            checkKind: 'unconfirmed_corporate_action',
            actionType: ca.action_type,
            exDate: ca.ex_date
          },
          fixAction: {
            type: 'navigate',
            targetView: 'holdings',
            targetId: ca.id
          },
          dismissed: dismissedSet.has(id)
        })
      }
    } catch {
      // Table may not exist in older schemas
    }

    // 8. Check 7: Pending China OTC mutual fund subscriptions awaiting official NAV confirmation
    for (const pos of positions) {
      if (pos.pendingBuyAmountMinor > 0 && pos.asset.market === 'CN_OTC_FUND') {
        const id = `prices:pending_otc_nav:${pos.assetId}`
        issues.push({
          id,
          category: 'prices',
          severity: 'info',
          titleKey: 'healthCenter.issue.pendingOtcFundNav.title',
          messageKey: 'healthCenter.issue.pendingOtcFundNav.message',
          params: {
            checkKind: 'pending_otc_fund_nav',
            symbol: pos.asset.symbol,
            name: pos.asset.name,
            currency: pos.asset.currency,
            amountMinor: pos.pendingBuyAmountMinor
          },
          fixAction: {
            type: 'refresh_quotes',
            targetView: 'holdings',
            targetId: pos.assetId
          },
          dismissed: dismissedSet.has(id)
        })
      }
    }

    // 9. Check 8: Missing cost basis on active non-cash holdings
    for (const pos of positions) {
      if (pos.asset.assetClass === 'cash' || pos.asset.trackingMode === 'calibration') continue
      if (pos.quantityScaled > 0 && (pos.costBasisMinor === null || pos.costBasisMinor <= 0)) {
        const id = `accounts:missing_cost_basis:${pos.assetId}`
        issues.push({
          id,
          category: 'accounts',
          severity: 'warn',
          titleKey: 'healthCenter.issue.missingCostBasis.title',
          messageKey: 'healthCenter.issue.missingCostBasis.message',
          params: {
            checkKind: 'missing_cost_basis',
            symbol: pos.asset.symbol,
            name: pos.asset.name
          },
          fixAction: {
            type: 'navigate',
            targetView: 'holdings',
            targetId: pos.assetId
          },
          dismissed: dismissedSet.has(id)
        })
      }
    }

    // 10. Check 9: Unresolved sync conflicts requiring user review
    try {
      let conflictCount = this.deps.getPendingSyncConflictCount?.() ?? 0
      if (conflictCount === 0) {
        const row = engine.get<{ cnt: number }>(
          `SELECT COUNT(*) AS cnt FROM sync_conflicts WHERE status IN ('open', 'escalated')`
        )
        conflictCount = row?.cnt ?? 0
      }
      if (conflictCount > 0) {
        const id = 'sync:conflicts:open'
        issues.push({
          id,
          category: 'xray',
          severity: 'critical',
          titleKey: 'healthCenter.issue.syncConflicts.title',
          messageKey: 'healthCenter.issue.syncConflicts.message',
          params: {
            checkKind: 'sync_conflicts',
            count: conflictCount
          },
          fixAction: {
            type: 'open_settings',
            targetView: 'settings',
            targetTab: 'sync'
          },
          dismissed: dismissedSet.has(id)
        })
      }
    } catch {
      // sync_conflicts table optional on older schemas
    }

    // 11. Check 10: Incomplete or stale local backup (> 7 days or missing when ledger has events)
    try {
      const eventCountRow = engine.get<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM ledger_events')
      const hasLedgerActivity = (eventCountRow?.cnt ?? 0) > 0
      if (hasLedgerActivity && this.deps.getLatestBackupCreatedAt) {
        const latestBackupIso = this.deps.getLatestBackupCreatedAt()
        const backupMs = parseTimestampMs(latestBackupIso)
        if (backupMs === null || nowMs - backupMs > BACKUP_STALE_MS) {
          const days = backupMs === null ? 0 : Math.floor((nowMs - backupMs) / DAY_MS)
          const id = 'backup:stale_or_missing'
          issues.push({
            id,
            category: 'xray',
            severity: 'warn',
            titleKey: 'healthCenter.issue.incompleteBackup.title',
            messageKey: 'healthCenter.issue.incompleteBackup.message',
            params: {
              checkKind: 'incomplete_backup',
              days
            },
            fixAction: {
              type: 'open_settings',
              targetView: 'settings',
              targetTab: 'data'
            },
            dismissed: dismissedSet.has(id)
          })
        }
      }
    } catch {
      // Non-fatal
    }

    // 12. Check 11 (in-DB foreign key check when engine is open)
    try {
      const fkViolations = engine.all('PRAGMA foreign_key_check')
      if (fkViolations.length > 0 && !issues.some((i) => i.id === 'db:anomaly:unhealthy')) {
        const id = 'db:anomaly:fk'
        issues.push({
          id,
          category: 'xray',
          severity: 'critical',
          titleKey: 'healthCenter.issue.databaseAnomaly.title',
          messageKey: 'healthCenter.issue.databaseAnomaly.message',
          params: {
            checkKind: 'database_anomaly',
            count: fkViolations.length
          },
          fixAction: {
            type: 'open_settings',
            targetView: 'settings',
            targetTab: 'doctor'
          },
          dismissed: dismissedSet.has(id)
        })
      }
    } catch {
      // Non-fatal
    }

    // Sort deterministically: active before dismissed, critical > warn > info, then id
    issues.sort(
      (a, b) =>
        Number(a.dismissed) - Number(b.dismissed) ||
        SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] ||
        a.category.localeCompare(b.category) ||
        a.id.localeCompare(b.id)
    )

    const countsByCategory: HealthCenterCategoryCounts = {
      prices: 0,
      fx: 0,
      transfers: 0,
      accounts: 0,
      xray: 0
    }
    let totalActiveCount = 0
    let criticalCount = 0
    let warnCount = 0
    let infoCount = 0
    let dismissedCount = 0

    for (const issue of issues) {
      if (issue.dismissed) {
        dismissedCount += 1
        continue
      }
      totalActiveCount += 1
      countsByCategory[issue.category] += 1
      if (issue.severity === 'critical') criticalCount += 1
      else if (issue.severity === 'warn') warnCount += 1
      else infoCount += 1
    }

    return {
      generatedAt,
      totalActiveCount,
      criticalCount,
      warnCount,
      infoCount,
      dismissedCount,
      countsByCategory,
      issues
    }
  }
}
