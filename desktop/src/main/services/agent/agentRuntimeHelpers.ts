// Shared Main-Process Orchestration Helpers for 12-Rule Contradiction Audit,
// Beginner Portfolio Brief, and Snapshot-Backed Safe Batch Repairs.
// Used by both `registerAgentRuntimeIpc.ts` and `mcpV2ToolHandlers.ts` (zero duplication).

import {
  CURRENCIES,
  type ApplySafeRepairInput,
  type ApplySafeRepairResult,
  type BeginnerEarningsScheduleSample,
  type BeginnerPortfolioBrief,
  type ContradictionAuditReport,
  type ContradictionRuleCode,
  type Market,
  type OhlcvBarRecord,
  type PortfolioSnapshotRecord,
  type SafeRepairOperationInput,
  type SafeRepairOperationResult,
  type ViewScope
} from '../../../shared/types/domain'
import {
  auditLedgerContradictions,
  redactAuditReportForPrivacy,
  type OhlcvBarLite
} from '../../../shared/engine/ledgerContradictionAuditor'
import { buildBeginnerPortfolioBrief } from '../../../shared/engine/beginnerCoachBrief'
import { PRICE_SCALE } from '../../../shared/engine/money'
import { getTodayIsoInTimezone } from '../../../shared/engine/obligations'
import type { SqliteEngine } from '../../db/engine'
import type { PortfolioRepository } from '../../db/repositories/portfolioRepo'
import type { ObligationsRepository } from '../../db/repositories/obligationsRepo'
import type { ReconciliationRepository } from '../../db/repositories/reconciliationRepo'
import type { WealthPlannerRepository } from '../../db/repositories/wealthPlannerRepo'
import type { AgentUndoJournal } from './agentUndoJournal'

export interface AgentRuntimeReposLike {
  portfolio: PortfolioRepository
  obligations?: ObligationsRepository | null
  reconciliation?: ReconciliationRepository | null
  wealthPlanner?: Partial<
    Pick<
      WealthPlannerRepository,
      'editLedgerActivity' | 'reverseLedgerActivity' | 'linkTransferPairs' | 'getPortfolioXray' | 'listLedgerActivities'
    >
  > | null
  engine?: SqliteEngine | null
  ohlcvService?: {
    getOhlcvWithIndicators?: (input: { symbol: string; market: Market }) => {
      bars?: ReadonlyArray<
        | Pick<OhlcvBarRecord, 'barDate' | 'openScaled' | 'highScaled' | 'lowScaled' | 'closeScaled'>
        | { barDate: string; open?: number; high: number; low: number; close: number }
      >
    }
  } | null
  getUpcomingEarnings?: () => readonly BeginnerEarningsScheduleSample[]
}

interface SnapshotRow {
  id: string
  scope: ViewScope
  group_scope_key: string
  snapshot_date: string
  base_currency: PortfolioSnapshotRecord['baseCurrency']
  version: number
  valuation_as_of: string
  total_assets_minor: number
  total_liabilities_minor: number
  net_worth_minor: number
  bod_external_cashflow_minor: number
  nav_unit_micros: number | null
  recalc_dirty: number
  valuation_audit_json: string | null
}

function readRecentSnapshots(engine: SqliteEngine | null | undefined): PortfolioSnapshotRecord[] {
  if (!engine || !engine.isOpen()) return []
  try {
    const rows = engine.all<SnapshotRow>(
      `SELECT id, scope, group_scope_key, snapshot_date, base_currency, version,
              valuation_as_of, total_assets_minor, total_liabilities_minor, net_worth_minor,
              bod_external_cashflow_minor, nav_unit_micros, recalc_dirty, valuation_audit_json
       FROM portfolio_snapshots
       ORDER BY snapshot_date DESC, version DESC
       LIMIT 120`
    )
    return rows.map((r) => ({
      id: r.id,
      scope: r.scope,
      groupScopeKey: r.group_scope_key,
      snapshotDate: r.snapshot_date,
      baseCurrency: r.base_currency,
      version: r.version,
      valuationAsOf: r.valuation_as_of,
      totalAssetsMinor: r.total_assets_minor,
      totalLiabilitiesMinor: r.total_liabilities_minor,
      netWorthMinor: r.net_worth_minor,
      bodExternalCashflowMinor: r.bod_external_cashflow_minor,
      navUnitMicros: r.nav_unit_micros,
      recalcDirty: r.recalc_dirty === 1,
      valuationAuditJson: r.valuation_audit_json
    }))
  } catch {
    return []
  }
}

export function collectSensitiveLabelsFromRepos(repos: AgentRuntimeReposLike): {
  sensitiveLabels: string[]
  trustedNumericTickers: Set<string>
} {
  const labels = new Set<string>()
  const tickers = new Set<string>()
  const addLabel = (raw: string | null | undefined): void => {
    const t = (raw ?? '').trim()
    if (t.length >= 2) labels.add(t)
  }

  try {
    for (const acc of repos.portfolio.listAccounts({ includeArchived: true })) {
      addLabel(acc.name)
      addLabel(acc.institution)
      addLabel(acc.notes)
    }
  } catch {
    // ignore
  }
  try {
    for (const a of repos.portfolio.listAssets({ includeArchived: true })) {
      addLabel(a.name)
      const upper = a.symbol.trim().toUpperCase()
      if (/^\d{4,6}$/.test(upper)) tickers.add(upper)
    }
  } catch {
    // ignore
  }
  try {
    for (const c of repos.obligations?.listCards({ includeInactive: true }) ?? []) {
      addLabel(c.cardName)
      addLabel(c.issuer)
    }
  } catch {
    // ignore
  }

  return {
    sensitiveLabels: Array.from(labels).sort((a, b) => b.length - a.length),
    trustedNumericTickers: tickers
  }
}

export function runContradictionAuditFromRepos(
  repos: AgentRuntimeReposLike,
  options?: {
    asOfDate?: string
    rulesFilter?: readonly ContradictionRuleCode[]
    privacyRatioOnly?: boolean
    nowProvider?: () => Date
  }
): ContradictionAuditReport {
  const now = (options?.nowProvider ?? (() => new Date()))()
  const asOfDate = options?.asOfDate ?? getTodayIsoInTimezone(now, 'Asia/Shanghai')
  const settings = repos.portfolio.getSettings()
  const accounts = repos.portfolio.listAccounts({ includeArchived: true })
  const assets = repos.portfolio.listAssets({ includeArchived: true })
  const events = repos.portfolio.listEvents({ limit: 5000 })
  const fxRates = repos.portfolio.getFxRates()
  const quotes = repos.portfolio.getQuotesCache()

  const ohlcvBySymbol = new Map<string, readonly OhlcvBarLite[]>()
  if (repos.ohlcvService?.getOhlcvWithIndicators) {
    const seenSymbols = new Set<string>()
    for (const asset of assets) {
      if (asset.archived) continue
      const key = `${asset.market}:${asset.symbol.trim().toUpperCase()}`
      if (seenSymbols.has(key)) continue
      seenSymbols.add(key)
      try {
        const ind = repos.ohlcvService.getOhlcvWithIndicators({
          symbol: asset.symbol,
          market: asset.market
        })
        if (ind?.bars && ind.bars.length > 0) {
          const normalized: OhlcvBarLite[] = []
          for (const bar of ind.bars) {
            if ('highScaled' in bar && 'lowScaled' in bar && 'closeScaled' in bar) {
              normalized.push({
                barDate: bar.barDate,
                open: bar.openScaled / PRICE_SCALE,
                high: bar.highScaled / PRICE_SCALE,
                low: bar.lowScaled / PRICE_SCALE,
                close: bar.closeScaled / PRICE_SCALE
              })
            } else {
              normalized.push({
                barDate: bar.barDate,
                open: bar.open,
                high: bar.high,
                low: bar.low,
                close: bar.close
              })
            }
          }
          ohlcvBySymbol.set(key, normalized)
        }
      } catch {
        // Non-fatal: skip uncached OHLCV symbol
      }
    }
  }

  const creditCards = repos.obligations?.listCards({ includeInactive: true }) ?? []
  const cardStatements = repos.obligations?.listStatements() ?? []
  const statementsWithRemaining =
    repos.obligations?.listStatementsWithRemaining({ asOfDate }) ?? []
  const repaymentPayments = repos.obligations?.listPayments() ?? []
  const repaymentAllocations = repos.obligations?.listPaymentAllocations() ?? []
  const reconciliationLocks = repos.reconciliation?.listLocks() ?? []
  const snapshots = readRecentSnapshots(repos.engine)

  const report = auditLedgerContradictions({
    events,
    accounts,
    assets,
    baseCurrency: settings.baseCurrency,
    asOfDate,
    fxRates,
    ohlcvBySymbol,
    creditCards,
    cardStatements,
    statementsWithRemaining,
    repaymentPayments,
    repaymentAllocations,
    snapshots,
    reconciliationLocks,
    quotes,
    rulesFilter: options?.rulesFilter,
    nowIso: now.toISOString()
  })

  if (!options?.privacyRatioOnly) return report
  const { sensitiveLabels, trustedNumericTickers } = collectSensitiveLabelsFromRepos(repos)
  return redactAuditReportForPrivacy(report, { sensitiveLabels, trustedNumericTickers })
}

export function buildBeginnerBriefFromRepos(
  repos: AgentRuntimeReposLike,
  options?: {
    scope?: ViewScope
    groupScopeKey?: string
    asOfDate?: string
    privacyRatioOnly?: boolean
    nowProvider?: () => Date
  }
): BeginnerPortfolioBrief {
  const now = (options?.nowProvider ?? (() => new Date()))()
  const asOfDate = options?.asOfDate ?? getTodayIsoInTimezone(now, 'Asia/Shanghai')
  const scope: ViewScope = options?.scope ?? 'investment'
  const groupScopeKey = options?.groupScopeKey ?? 'ALL'
  const privacyRatioOnly = options?.privacyRatioOnly === true
  const settings = repos.portfolio.getSettings()
  const positions = repos.portfolio.listPositions({ scope, groupScopeKey })
  const quotes = repos.portfolio.getQuotesCache()
  const fxRates = repos.portfolio.getFxRates()

  const cashMetrics = (() => {
    try {
      return repos.obligations
        ? repos.obligations.getCashMetrics(asOfDate, settings.obligationReserveWindowDays)
        : null
    } catch {
      return null
    }
  })()

  const riskExposure = (() => {
    try {
      return repos.portfolio.getRiskExposure({ scope, groupScopeKey })
    } catch {
      return null
    }
  })()

  const lookthrough = (() => {
    try {
      return repos.portfolio.computeLookthrough({ scope, groupScopeKey })
    } catch {
      return null
    }
  })()

  const portfolioXray = (() => {
    try {
      return repos.wealthPlanner?.getPortfolioXray?.({ scope, groupScopeKey, asOfDate }) ?? null
    } catch {
      return null
    }
  })()

  const contradictionReport = runContradictionAuditFromRepos(repos, {
    asOfDate,
    privacyRatioOnly,
    nowProvider: () => now
  })

  const creditCards = repos.obligations?.listCards({ includeInactive: false }) ?? []
  const statementsWithRemaining =
    repos.obligations?.listStatementsWithRemaining({ asOfDate }) ?? []
  const upcomingEarnings = repos.getUpcomingEarnings?.() ?? []
  const { sensitiveLabels } = collectSensitiveLabelsFromRepos(repos)

  return buildBeginnerPortfolioBrief({
    asOfDate,
    baseCurrency: settings.baseCurrency,
    privacyRatioOnly,
    positions,
    quotes,
    fxRates,
    cashMetrics,
    riskExposure,
    lookthrough,
    contradictionReport,
    upcomingEarnings,
    statementsWithRemaining,
    creditCards,
    portfolioXray,
    sensitiveLabels,
    nowIso: now.toISOString()
  })
}

const VALID_CURRENCY_SET = new Set<string>(CURRENCIES)
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const FX_PAIR_RE = /^([A-Z]{3})\/([A-Z]{3})$/

function isValidIsoCalendarDate(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false
  const s = raw.trim()
  if (!ISO_DATE_RE.test(s)) return false
  const [y, m, d] = s.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d))
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d
}

function isPositiveSafeInt(raw: unknown): raw is number {
  return typeof raw === 'number' && Number.isFinite(raw) && Number.isSafeInteger(raw) && raw > 0
}

function isNonNegSafeInt(raw: unknown): raw is number {
  return typeof raw === 'number' && Number.isFinite(raw) && Number.isSafeInteger(raw) && raw >= 0
}

const REDACTED_PARAM_SENTINEL_RE = /\[(?:redacted|amount|local-path)\]/i

function containsRedactedParamSentinel(value: unknown): boolean {
  if (typeof value === 'string') return REDACTED_PARAM_SENTINEL_RE.test(value)
  if (Array.isArray(value)) return value.some((item) => containsRedactedParamSentinel(item))
  if (value && typeof value === 'object') {
    return Object.values(value as Record<string, unknown>).some((v) =>
      containsRedactedParamSentinel(v)
    )
  }
  return false
}

export function validateSafeRepairOp(
  op: SafeRepairOperationInput,
  index: number
): { ok: true; summaryZh: string; summaryEn: string } | { ok: false; error: string } {
  const p = op.params ?? {}
  if (containsRedactedParamSentinel(p)) {
    return {
      ok: false,
      error: `operations[${index}] contains privacy-redacted sentinel values and cannot be executed`
    }
  }
  switch (op.action) {
    case 'edit_ledger_event': {
      if (typeof p.eventId !== 'string' || !p.eventId.trim()) {
        return { ok: false, error: `operations[${index}].params.eventId is required` }
      }
      if (p.eventDate !== undefined && !isValidIsoCalendarDate(p.eventDate)) {
        return {
          ok: false,
          error: `operations[${index}].params.eventDate must be a valid ISO date (YYYY-MM-DD)`
        }
      }
      if (p.quantityScaled !== undefined && p.quantityScaled !== null && !isPositiveSafeInt(p.quantityScaled)) {
        return {
          ok: false,
          error: `operations[${index}].params.quantityScaled must be a positive safe integer`
        }
      }
      if (p.unitPriceScaled !== undefined && p.unitPriceScaled !== null && !isPositiveSafeInt(p.unitPriceScaled)) {
        return {
          ok: false,
          error: `operations[${index}].params.unitPriceScaled must be a positive safe integer`
        }
      }
      if (p.amountMinor !== undefined && p.amountMinor !== null && !isPositiveSafeInt(p.amountMinor)) {
        return {
          ok: false,
          error: `operations[${index}].params.amountMinor must be a positive safe integer`
        }
      }
      if (p.feeMinor !== undefined && p.feeMinor !== null && !isNonNegSafeInt(p.feeMinor)) {
        return {
          ok: false,
          error: `operations[${index}].params.feeMinor must be a non-negative safe integer`
        }
      }
      if (p.taxMinor !== undefined && p.taxMinor !== null && !isNonNegSafeInt(p.taxMinor)) {
        return {
          ok: false,
          error: `operations[${index}].params.taxMinor must be a non-negative safe integer`
        }
      }
      if (p.note !== undefined && p.note !== null && typeof p.note !== 'string') {
        return {
          ok: false,
          error: `operations[${index}].params.note must be a string or null`
        }
      }
      const hasConcreteField =
        p.eventDate !== undefined ||
        p.quantityScaled != null ||
        p.unitPriceScaled != null ||
        p.amountMinor != null ||
        p.feeMinor != null ||
        p.taxMinor != null ||
        p.note !== undefined
      if (!hasConcreteField) {
        return {
          ok: false,
          error: `operations[${index}] edit_ledger_event requires at least one valid concrete replacement field`
        }
      }
      return {
        ok: true,
        summaryZh: `修正账本记录 ${p.eventId.trim()}`,
        summaryEn: `Edit ledger event ${p.eventId.trim()}`
      }
    }
    case 'reverse_ledger_event': {
      if (typeof p.eventId !== 'string' || !p.eventId.trim()) {
        return { ok: false, error: `operations[${index}].params.eventId is required` }
      }
      return {
        ok: true,
        summaryZh: `冲正异常记录 ${p.eventId.trim()}`,
        summaryEn: `Reverse ledger event ${p.eventId.trim()}`
      }
    }
    case 'link_transfer_pairs': {
      if (!Array.isArray(p.pairs) || p.pairs.length === 0) {
        return { ok: false, error: `operations[${index}].params.pairs must be a non-empty array` }
      }
      for (let i = 0; i < p.pairs.length; i += 1) {
        const pair = p.pairs[i] as Record<string, unknown> | null | undefined
        if (
          !pair ||
          typeof pair.outflowEventId !== 'string' ||
          !pair.outflowEventId.trim() ||
          typeof pair.inflowEventId !== 'string' ||
          !pair.inflowEventId.trim()
        ) {
          return {
            ok: false,
            error: `operations[${index}].params.pairs[${i}] requires non-empty outflowEventId and inflowEventId`
          }
        }
      }
      return {
        ok: true,
        summaryZh: `配对 ${p.pairs.length} 组内部转账记录`,
        summaryEn: `Link ${p.pairs.length} internal transfer pair(s)`
      }
    }
    case 'apply_stock_split': {
      if (typeof p.assetId !== 'string' || !p.assetId.trim()) {
        return { ok: false, error: `operations[${index}].params.assetId is required` }
      }
      const splitDate = p.eventDate ?? p.splitDate
      if (!isValidIsoCalendarDate(splitDate)) {
        return {
          ok: false,
          error: `operations[${index}].params.eventDate must be a valid ISO date (YYYY-MM-DD)`
        }
      }
      const num = p.ratioNumerator ?? p.numerator
      const den = p.ratioDenominator ?? p.denominator
      if (!isPositiveSafeInt(num) || !isPositiveSafeInt(den)) {
        return {
          ok: false,
          error: `operations[${index}] apply_stock_split requires valid positive integer ratioNumerator and ratioDenominator`
        }
      }
      return {
        ok: true,
        summaryZh: `应用拆合股企业行为 (${p.assetId.trim()})`,
        summaryEn: `Apply stock split (${p.assetId.trim()})`
      }
    }
    case 'confirm_pending_fund': {
      if (typeof p.pendingEventId !== 'string' || !p.pendingEventId.trim()) {
        return { ok: false, error: `operations[${index}].params.pendingEventId is required` }
      }
      if (!isValidIsoCalendarDate(p.confirmDate)) {
        return {
          ok: false,
          error: `operations[${index}].params.confirmDate must be a valid ISO date (YYYY-MM-DD)`
        }
      }
      if (!isPositiveSafeInt(p.officialNavScaled)) {
        return {
          ok: false,
          error: `operations[${index}].params.officialNavScaled must be a finite positive integer`
        }
      }
      if (!isPositiveSafeInt(p.confirmedUnitsScaled)) {
        return {
          ok: false,
          error: `operations[${index}].params.confirmedUnitsScaled must be a finite positive integer`
        }
      }
      if (p.feeMinor !== undefined && !isNonNegSafeInt(p.feeMinor)) {
        return {
          ok: false,
          error: `operations[${index}].params.feeMinor must be a non-negative safe integer`
        }
      }
      return {
        ok: true,
        summaryZh: `确认在途基金申购 ${p.pendingEventId.trim()}`,
        summaryEn: `Confirm pending fund subscription ${p.pendingEventId.trim()}`
      }
    }
    case 'set_manual_fx': {
      if (typeof p.pair !== 'string') {
        return { ok: false, error: `operations[${index}].params.pair (e.g. USD/CNY) is required` }
      }
      const pairUpper = p.pair.trim().toUpperCase()
      const pairMatch = FX_PAIR_RE.exec(pairUpper)
      if (
        !pairMatch ||
        !VALID_CURRENCY_SET.has(pairMatch[1]) ||
        !VALID_CURRENCY_SET.has(pairMatch[2]) ||
        pairMatch[1] === pairMatch[2]
      ) {
        return {
          ok: false,
          error: `operations[${index}].params.pair "${p.pair}" must be a valid currency pair (e.g. USD/CNY)`
        }
      }
      if (!isPositiveSafeInt(p.rateMicros)) {
        return {
          ok: false,
          error: `operations[${index}].params.rateMicros must be a finite positive integer`
        }
      }
      return {
        ok: true,
        summaryZh: `更新手动汇率 ${pairUpper}`,
        summaryEn: `Set manual FX rate ${pairUpper}`
      }
    }
    default:
      return { ok: false, error: `Unsupported repair action: ${String(op.action)}` }
  }
}

export async function executeSafeRepairBatch(
  repos: AgentRuntimeReposLike,
  input: ApplySafeRepairInput,
  options?: {
    undoJournal?: AgentUndoJournal | null
    actorLabel?: string
    privacyBlur?: boolean
    /** Optional write-slot wrapper (e.g. `guard.runWrite`) applied ONLY around the mutation phase so mid-batch rollback can drain WriteGate cleanly without deadlock. */
    runMutationPhase?: <T>(fn: () => Promise<T> | T) => Promise<T>
    /** Optional exclusive rollback wrapper (e.g. `runExclusiveDbLifecycle(() => undoJournal.undoAction(id))`). */
    rollbackUndoEntry?: (entryId: string) => Promise<void>
    onMutated?: (affectedEventIds: string[], undoEntryId: string | null) => void
  }
): Promise<ApplySafeRepairResult> {
  const dryRun = input.dryRun === true
  const ops = (input.operations ?? []).slice(0, 30)
  if (ops.length === 0) {
    return {
      dryRun,
      appliedCount: 0,
      failedCount: 0,
      undoEntryId: null,
      results: []
    }
  }

  // Step 1: Pre-validate ALL operations BEFORE capturing any undo snapshot or touching SQLite!
  const validations = ops.map((op, idx) => validateSafeRepairOp(op, idx))
  if (dryRun) {
    const results: SafeRepairOperationResult[] = ops.map((op, idx) => {
      const v = validations[idx]
      if (!v.ok) {
        return {
          index: idx,
          action: op.action,
          status: 'error',
          summaryZh: `校验失败: ${v.error}`,
          summaryEn: `Validation failed: ${v.error}`,
          error: v.error
        }
      }
      return {
        index: idx,
        action: op.action,
        status: 'preview_ready',
        summaryZh: v.summaryZh,
        summaryEn: v.summaryEn
      }
    })
    return {
      dryRun: true,
      appliedCount: 0,
      failedCount: results.filter((r) => r.status === 'error').length,
      undoEntryId: null,
      results
    }
  }

  const invalidCount = validations.filter((v) => !v.ok).length
  if (invalidCount > 0) {
    // Reject the entire batch atomically BEFORE capturing a snapshot or touching SQLite (zero orphan snapshots!)
    const results: SafeRepairOperationResult[] = ops.map((op, idx) => {
      const v = validations[idx]
      if (!v.ok) {
        return {
          index: idx,
          action: op.action,
          status: 'error',
          summaryZh: `校验失败: ${v.error}`,
          summaryEn: `Validation failed: ${v.error}`,
          error: v.error
        }
      }
      return {
        index: idx,
        action: op.action,
        status: 'skipped',
        summaryZh: '批量前校验未通过，未执行写入',
        summaryEn: 'Skipped because batch pre-validation failed'
      }
    })
    return {
      dryRun: false,
      appliedCount: 0,
      failedCount: invalidCount,
      undoEntryId: null,
      results
    }
  }

  // Step 2: Capture ONE pre-batch undo snapshot & apply operations inside optional write-gate slot
  const runMutation = options?.runMutationPhase ?? (async <T>(fn: () => Promise<T> | T) => fn())
  const batchOutcome = await runMutation(() => {
    let undoEntryId: string | null = null
    if (options?.undoJournal) {
      const snap = options.undoJournal.captureBeforeMutation({
        toolName: 'batch_repair_ledger',
        actorLabel: options.actorLabel ?? 'Gildstep Agent',
        summaryZh: `批量修复账本 (${ops.length} 项操作)`,
        summaryEn: `Batch ledger repair (${ops.length} operation(s))`,
        privacyBlur: options.privacyBlur
      })
      undoEntryId = snap.entryId
    }

    const results: SafeRepairOperationResult[] = []
    const affectedEventIds: string[] = []
    let appliedCount = 0
    let failedCount = 0

    for (let idx = 0; idx < ops.length; idx += 1) {
      const op = ops[idx]
      const v = validations[idx]
      if (!v.ok) {
        failedCount += 1
        results.push({
          index: idx,
          action: op.action,
          status: 'error',
          summaryZh: `校验失败: ${v.error}`,
          summaryEn: `Validation failed: ${v.error}`,
          error: v.error
        })
        break
      }

      const p = op.params
      try {
        if (op.action === 'edit_ledger_event') {
          if (!repos.wealthPlanner?.editLedgerActivity) {
            throw new Error('WealthPlannerRepository is unavailable for edit_ledger_event')
          }
          const edited = repos.wealthPlanner.editLedgerActivity({
            eventId: String(p.eventId).trim(),
            eventDate: typeof p.eventDate === 'string' ? p.eventDate.trim() : undefined,
            quantityScaled:
              typeof p.quantityScaled === 'number' || p.quantityScaled === null
                ? p.quantityScaled
                : undefined,
            unitPriceScaled:
              typeof p.unitPriceScaled === 'number' || p.unitPriceScaled === null
                ? p.unitPriceScaled
                : undefined,
            amountMinor:
              typeof p.amountMinor === 'number' || p.amountMinor === null
                ? p.amountMinor
                : undefined,
            feeMinor:
              typeof p.feeMinor === 'number' || p.feeMinor === null ? p.feeMinor : undefined,
            taxMinor:
              typeof p.taxMinor === 'number' || p.taxMinor === null ? p.taxMinor : undefined,
            note: typeof p.note === 'string' || p.note === null ? p.note : undefined
          })
          affectedEventIds.push(edited.newEventId)
          appliedCount += 1
          results.push({
            index: idx,
            action: op.action,
            status: 'applied',
            summaryZh: v.summaryZh,
            summaryEn: v.summaryEn,
            affectedEventIds: [edited.newEventId]
          })
        } else if (op.action === 'reverse_ledger_event') {
          const rev = repos.wealthPlanner?.reverseLedgerActivity
            ? repos.wealthPlanner.reverseLedgerActivity({
                eventId: String(p.eventId).trim(),
                reason: typeof p.reason === 'string' ? p.reason : 'Agent repair reversal'
              })
            : repos.portfolio.reverseEvent(
                String(p.eventId).trim(),
                typeof p.reason === 'string' ? p.reason : 'Agent repair reversal'
              )
          affectedEventIds.push(rev.event.id)
          appliedCount += 1
          results.push({
            index: idx,
            action: op.action,
            status: 'applied',
            summaryZh: v.summaryZh,
            summaryEn: v.summaryEn,
            affectedEventIds: [rev.event.id]
          })
        } else if (op.action === 'link_transfer_pairs') {
          if (!repos.wealthPlanner?.linkTransferPairs) {
            throw new Error('WealthPlannerRepository is unavailable for link_transfer_pairs')
          }
          const pairs = (p.pairs as Array<{ outflowEventId: string; inflowEventId: string }>).map(
            (pair) => ({
              outflowEventId: String(pair.outflowEventId).trim(),
              inflowEventId: String(pair.inflowEventId).trim()
            })
          )
          const linked = repos.wealthPlanner.linkTransferPairs({ pairs })
          const transferEventIds = linked.receipts.map((r) => r.transferEventId)
          affectedEventIds.push(...transferEventIds)
          appliedCount += 1
          results.push({
            index: idx,
            action: op.action,
            status: 'applied',
            summaryZh: v.summaryZh,
            summaryEn: v.summaryEn,
            affectedEventIds: transferEventIds
          })
        } else if (op.action === 'apply_stock_split') {
          const splitDate = String(p.eventDate ?? p.splitDate).trim()
          const num = Number(p.ratioNumerator ?? p.numerator)
          const den = Number(p.ratioDenominator ?? p.denominator)
          const res = repos.portfolio.applyStockSplit({
            assetId: String(p.assetId).trim(),
            eventDate: splitDate,
            ratioNumerator: num,
            ratioDenominator: den,
            note: typeof p.note === 'string' ? p.note : 'Agent stock split adjustment'
          })
          affectedEventIds.push(res.eventId)
          appliedCount += 1
          results.push({
            index: idx,
            action: op.action,
            status: 'applied',
            summaryZh: v.summaryZh,
            summaryEn: v.summaryEn,
            affectedEventIds: [res.eventId]
          })
        } else if (op.action === 'confirm_pending_fund') {
          const confirmed = repos.portfolio.confirmPendingFund({
            pendingEventId: String(p.pendingEventId).trim(),
            confirmDate: String(p.confirmDate).trim(),
            officialNavScaled: Number(p.officialNavScaled),
            confirmedUnitsScaled: Number(p.confirmedUnitsScaled),
            feeMinor: typeof p.feeMinor === 'number' ? p.feeMinor : 0,
            status: p.status === 'cancelled' ? 'cancelled' : 'confirmed',
            note: typeof p.note === 'string' ? p.note : null
          })
          affectedEventIds.push(confirmed.event.id)
          appliedCount += 1
          results.push({
            index: idx,
            action: op.action,
            status: 'applied',
            summaryZh: v.summaryZh,
            summaryEn: v.summaryEn,
            affectedEventIds: [confirmed.event.id]
          })
        } else if (op.action === 'set_manual_fx') {
          const rateMicros = Number(p.rateMicros)
          repos.portfolio.setManualFxOverride(String(p.pair).trim().toUpperCase(), rateMicros)
          appliedCount += 1
          results.push({
            index: idx,
            action: op.action,
            status: 'applied',
            summaryZh: v.summaryZh,
            summaryEn: v.summaryEn
          })
        }
      } catch (err) {
        failedCount += 1
        const msg = err instanceof Error ? err.message : 'Repair operation failed'
        results.push({
          index: idx,
          action: op.action,
          status: 'error',
          summaryZh: `执行失败: ${msg}`,
          summaryEn: `Failed: ${msg}`,
          error: msg
        })
        // Mark any remaining unexecuted ops as skipped and stop immediately so rollback restores cleanly
        for (let rest = idx + 1; rest < ops.length; rest += 1) {
          results.push({
            index: rest,
            action: ops[rest].action,
            status: 'skipped',
            summaryZh: '前置操作失败，已取消执行',
            summaryEn: 'Skipped after earlier operation failed'
          })
        }
        break
      }
    }

    return { undoEntryId, appliedCount, failedCount, results, affectedEventIds }
  })

  // Step 3: Atomic rollback on mid-batch failure, or discard unused snapshot on zero mutations!
  if (batchOutcome.failedCount > 0) {
    if (batchOutcome.appliedCount > 0 && batchOutcome.undoEntryId) {
      if (options?.rollbackUndoEntry) {
        await options.rollbackUndoEntry(batchOutcome.undoEntryId)
      } else if (options?.undoJournal) {
        await options.undoJournal.undoAction(batchOutcome.undoEntryId)
      }
      options?.undoJournal?.discardEntry(batchOutcome.undoEntryId)
      const rolledBackResults: SafeRepairOperationResult[] = batchOutcome.results.map((r) =>
        r.status === 'applied'
          ? {
              ...r,
              status: 'skipped',
              summaryZh: '批量修复中途失败，已自动回滚该项修改',
              summaryEn: 'Automatically rolled back after mid-batch failure',
              affectedEventIds: undefined
            }
          : r
      )
      return {
        dryRun: false,
        appliedCount: 0,
        failedCount: batchOutcome.failedCount,
        undoEntryId: null,
        results: rolledBackResults
      }
    }

    if (batchOutcome.appliedCount === 0 && batchOutcome.undoEntryId) {
      options?.undoJournal?.discardEntry(batchOutcome.undoEntryId)
    }

    return {
      dryRun: false,
      appliedCount: 0,
      failedCount: batchOutcome.failedCount,
      undoEntryId: null,
      results: batchOutcome.results
    }
  }

  if (batchOutcome.appliedCount === 0 && batchOutcome.undoEntryId) {
    options?.undoJournal?.discardEntry(batchOutcome.undoEntryId)
    return {
      dryRun: false,
      appliedCount: 0,
      failedCount: 0,
      undoEntryId: null,
      results: batchOutcome.results
    }
  }

  if (batchOutcome.appliedCount > 0) {
    repos.portfolio.invalidateReadCache()
    options?.onMutated?.(batchOutcome.affectedEventIds, batchOutcome.undoEntryId)
  }

  return {
    dryRun: false,
    appliedCount: batchOutcome.appliedCount,
    failedCount: 0,
    undoEntryId: batchOutcome.undoEntryId,
    results: batchOutcome.results
  }
}
