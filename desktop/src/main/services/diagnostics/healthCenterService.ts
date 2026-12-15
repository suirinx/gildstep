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
import type { SqliteEngine } from '../../db/engine'
import type { DomainRepositories } from '../../db/repositories'

export const HEALTH_DISMISSED_IDS_META_KEY = 'health_dismissed_ids_v1' as const
const MAX_DISMISSED_IDS = 500
const DAY_MS = 86_400_000
const DEFAULT_QUOTE_STALE_MS = 7 * DAY_MS
const OTC_FUND_QUOTE_STALE_MS = 10 * DAY_MS
const FX_STALE_MS = 7 * DAY_MS

export interface HealthCenterServiceDeps {
  getEngine: () => SqliteEngine | null
  getRepos: () => DomainRepositories | null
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
    if (!engine || !engine.isOpen() || !repos) {
      return {
        generatedAt,
        totalActiveCount: 0,
        criticalCount: 0,
        warnCount: 0,
        infoCount: 0,
        dismissedCount: 0,
        countsByCategory: { prices: 0, fx: 0, transfers: 0, accounts: 0, xray: 0 },
        issues: []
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
