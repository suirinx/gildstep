// Auto-SIP Settlement Engine (Round 5 Batches 3-5 Foundation).
// Evaluates active `sip_plans` / `dca_plans` (including `DAILY_TRADING_DAY`, `weekly`, `biweekly`,
// `monthly`), defers non-trading days cleanly, gates settlement strictly on CONFIRMED official NAV
// (never settling on reference estimates), checks QDII quota limits/suspensions, and settles
// idempotently guarded by `lastSettledNavDate`!

import type { CurrencyCode } from '../../../shared/types/domain'
import {
  BPS_SCALE_BIGINT,
  PRICE_SCALE_BIGINT,
  QTY_SCALE_BIGINT,
  currencyMinorFactor,
  mulDivHalfEven,
  toSafeNumber
} from '../../../shared/engine/money'
import type { DataQualityLevel } from '../../../shared/engine/dataCredibility'
import type {
  IndependentQdiiQuotaRow,
  RecurringSipPlanRecord
} from '../../../shared/schemas/round5Contracts'
import type {
  RecurringInvestmentRepository,
  RecurringPlanFrequency,
  RecurringPlanHistoryEntry
} from '../../db/repositories/recurringInvestmentRepo'

export interface ConfirmedOfficialNavInput {
  assetId: string
  fundCode?: string
  navDate: string // YYYY-MM-DD
  navScaled: number // scaled by PRICE_SCALE (1e6)
  currency: CurrencyCode
  isOfficialNav: boolean
  dataQuality: DataQualityLevel
}

export interface SipQuotaWarning {
  severity: 'blocked_suspended' | 'exceeds_daily_limit'
  fundCode: string
  planAmountMinor: number
  dailyLimitMinor: number | null
  messageZh: string
  messageEn: string
}

export interface SipLedgerBuyProposal {
  idempotencyKey: string
  planId: string
  assetId: string
  accountId: string
  tradeDate: string
  navDate: string
  grossAmountMinor: number
  feeMinor: number
  netAmountMinor: number
  currency: CurrencyCode
  officialNavScaled: number
  quantityScaled: number
  note: string
}

export type SipPlanEvaluationStatus =
  | 'settled'
  | 'ready_to_settle'
  | 'waiting_official_nav'
  | 'not_due_yet'
  | 'already_settled'
  | 'skipped_quota_suspended'
  | 'skipped_quota_exceeded'
  | 'skipped_currency_mismatch'
  | 'failed'
  | 'inactive_or_manual'

export interface SipSettlementBatchSummary {
  settledCount: number
  skippedCount: number
  failedCount: number
  waitingNavCount: number
  readyToSettleCount: number
  items: SipPlanSettlementOutcome[]
}

export interface SipPlanSettlementOutcome {
  planId: string
  assetId: string
  accountId: string
  scheduledDate: string
  effectiveTradeDate: string
  deferredFromNonTradingDay: boolean
  status: SipPlanEvaluationStatus
  proposal: SipLedgerBuyProposal | null
  postedLedgerEventId: string | null
  nextRunDate: string
  quotaWarning: SipQuotaWarning | null
  reasonZh: string
  reasonEn: string
}

export interface EvaluateRecurringSipOptions {
  /** Evaluation reference date YYYY-MM-DD (typically today in Asia/Shanghai). */
  asOfDate: string
  /** Optional explicit non-trading market holidays (`YYYY-MM-DD`). Weekends are always deferred. */
  holidays?: ReadonlySet<string>
  /** Confirmed official NAV map keyed by `${assetId}::${navDate}` OR by `assetId` (matching `navDate`). */
  officialNavLookup: (assetId: string, navDate: string) => ConfirmedOfficialNavInput | null
  /** Optional verified QDII quota lookup by `assetId` or `fundCode`. */
  quotaLookup?: (plan: RecurringSipPlanRecord) => IndependentQdiiQuotaRow | null
  /** Optional fee bps per plan/asset (default 0). */
  feeBpsLookup?: (plan: RecurringSipPlanRecord) => number
  /** Policy when plan amount exceeds verified QDII daily limit (default 'warn_and_post'). */
  quotaExceedPolicy?: 'warn_and_post' | 'skip_if_exceeds'
  /** Optional ledger idempotency check (returns existing eventId if this idempotencyKey was already posted). */
  findExistingLedgerEventByIdempotencyKey?: (idempotencyKey: string) => string | null
  /** Optional ledger writer callback; when provided (and not dryRun), posts the BUY entry & returns its eventId. */
  postLedgerBuy?: (proposal: SipLedgerBuyProposal) => Promise<string> | string
  /** Optional repo to persist `last_settled_nav_date`, `plan_history_json`, and advanced `next_run_date`. */
  repo?: RecurringInvestmentRepository
  /** When true, computes settlement proposals without writing to ledger or repo. */
  dryRun?: boolean
  nowIso?: string
}

function parseUtcIsoDate(iso: string): Date {
  const [y, m, d] = iso.slice(0, 10).split('-').map((x) => Number.parseInt(x, 10))
  return new Date(Date.UTC(y, m - 1, d))
}

function formatUtcIsoDate(date: Date): string {
  const y = date.getUTCFullYear()
  const m = String(date.getUTCMonth() + 1).padStart(2, '0')
  const d = String(date.getUTCDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

function addDaysIso(iso: string, days: number): string {
  const dt = parseUtcIsoDate(iso)
  dt.setUTCDate(dt.getUTCDate() + days)
  return formatUtcIsoDate(dt)
}

function addMonthsClampedIso(iso: string, months: number, preferredDayOfMonth: number): string {
  const dt = parseUtcIsoDate(iso)
  const targetYear = dt.getUTCFullYear()
  const targetMonthZero = dt.getUTCMonth() + months
  const firstOfTarget = new Date(Date.UTC(targetYear, targetMonthZero, 1))
  const lastDayOfMonth = new Date(
    Date.UTC(firstOfTarget.getUTCFullYear(), firstOfTarget.getUTCMonth() + 1, 0)
  ).getUTCDate()
  const clampedDay = Math.max(1, Math.min(lastDayOfMonth, Math.trunc(preferredDayOfMonth)))
  return formatUtcIsoDate(
    new Date(Date.UTC(firstOfTarget.getUTCFullYear(), firstOfTarget.getUTCMonth(), clampedDay))
  )
}

export function isTradingDayIso(dateIso: string, holidays?: ReadonlySet<string>): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateIso)) return false
  const dt = parseUtcIsoDate(dateIso)
  const dow = dt.getUTCDay()
  if (dow === 0 || dow === 6) return false // Sunday / Saturday
  if (holidays && holidays.has(dateIso)) return false
  return true
}

/**
 * Rolls any non-trading day (weekend or holiday) forward to the next valid trading day.
 */
export function resolveNextTradingDayIso(
  dateIso: string,
  holidays?: ReadonlySet<string>
): { effectiveDate: string; deferred: boolean } {
  let cursor = dateIso.slice(0, 10)
  let guard = 0
  while (!isTradingDayIso(cursor, holidays) && guard < 31) {
    cursor = addDaysIso(cursor, 1)
    guard += 1
  }
  return { effectiveDate: cursor, deferred: cursor !== dateIso.slice(0, 10) }
}

export function computeNextSipRunDate(
  frequency: RecurringPlanFrequency,
  fromScheduledDate: string,
  dayOfPeriod: number,
  holidays?: ReadonlySet<string>
): string {
  switch (frequency) {
    case 'DAILY_TRADING_DAY': {
      const nextRaw = addDaysIso(fromScheduledDate, 1)
      return resolveNextTradingDayIso(nextRaw, holidays).effectiveDate
    }
    case 'weekly':
      return addDaysIso(fromScheduledDate, 7)
    case 'biweekly':
      return addDaysIso(fromScheduledDate, 14)
    case 'monthly':
      return addMonthsClampedIso(fromScheduledDate, 1, dayOfPeriod || 1)
  }
}

/**
 * Computes exact BigInt SIP units purchased from gross amount minor, fee bps, and confirmed official NAV.
 */
export function computeSipSettledUnits(input: {
  grossAmountMinor: number
  feeBps: number
  currency: CurrencyCode
  officialNavScaled: number
}): { feeMinor: number; netAmountMinor: number; quantityScaled: number } {
  const grossBig = BigInt(Math.max(0, Math.trunc(input.grossAmountMinor)))
  const feeBpsBig = BigInt(Math.max(0, Math.min(10_000, Math.trunc(input.feeBps))))
  const feeBig =
    feeBpsBig > 0n
      ? mulDivHalfEven(grossBig, feeBpsBig, BPS_SCALE_BIGINT + feeBpsBig)
      : 0n
  const netBig = grossBig - feeBig
  const navBig = BigInt(Math.max(1, Math.trunc(input.officialNavScaled)))
  const minorFactorBig = BigInt(currencyMinorFactor(input.currency))

  // units = (netMinor / minorFactor) / (navScaled / PRICE_SCALE)
  // unitsScaled = netMinor * QTY_SCALE * PRICE_SCALE / (navScaled * minorFactor)
  const quantityBig = mulDivHalfEven(
    netBig * QTY_SCALE_BIGINT,
    PRICE_SCALE_BIGINT,
    navBig * minorFactorBig
  )

  return {
    feeMinor: toSafeNumber(feeBig, 'sip.feeMinor'),
    netAmountMinor: toSafeNumber(netBig, 'sip.netAmountMinor'),
    quantityScaled: toSafeNumber(quantityBig, 'sip.quantityScaled')
  }
}

function evaluateQuotaWarning(
  plan: RecurringSipPlanRecord,
  quota: IndependentQdiiQuotaRow | null
): SipQuotaWarning | null {
  if (!quota) return null
  if (quota.statusField.quality === 'UNAVAILABLE' || quota.statusField.value === 'unknown') {
    return null
  }
  if (quota.statusField.value === 'suspended') {
    return {
      severity: 'blocked_suspended',
      fundCode: quota.fundCode,
      planAmountMinor: plan.amountMinor,
      dailyLimitMinor: 0,
      messageZh: `基金 ${quota.fundCode} 当前已暂停申购，自动定投已跳过本次入账`,
      messageEn: `Fund ${quota.fundCode} subscriptions are currently suspended; auto-SIP skipped`
    }
  }
  if (
    quota.statusField.value === 'limited' &&
    quota.dailyLimitMinorField.quality !== 'UNAVAILABLE' &&
    quota.dailyLimitMinorField.value !== null &&
    plan.amountMinor > quota.dailyLimitMinorField.value
  ) {
    return {
      severity: 'exceeds_daily_limit',
      fundCode: quota.fundCode,
      planAmountMinor: plan.amountMinor,
      dailyLimitMinor: quota.dailyLimitMinorField.value,
      messageZh: `定投金额超出基金 ${quota.fundCode} 当前单日限额，请核对渠道拆分或调整金额`,
      messageEn: `SIP amount exceeds verified daily purchase cap for fund ${quota.fundCode}`
    }
  }
  return null
}

/**
 * Evaluates and (optionally) idempotently settles a list of active recurring SIP plans.
 * Strictly guards duplicate settlement using `plan.lastSettledNavDate`.
 */
export async function evaluateAndSettleRecurringSipPlans(
  plans: readonly RecurringSipPlanRecord[],
  options: EvaluateRecurringSipOptions
): Promise<SipPlanSettlementOutcome[]> {
  const outcomes: SipPlanSettlementOutcome[] = []
  const quotaPolicy = options.quotaExceedPolicy ?? 'warn_and_post'

  for (const plan of plans) {
    const scheduledDate = plan.nextRunDate.slice(0, 10)
    const { effectiveDate: effectiveTradeDate, deferred } = resolveNextTradingDayIso(
      scheduledDate,
      options.holidays
    )

    if (!plan.active || !plan.autoPostOnNav) {
      outcomes.push({
        planId: plan.id,
        assetId: plan.assetId,
        accountId: plan.accountId,
        scheduledDate,
        effectiveTradeDate,
        deferredFromNonTradingDay: deferred,
        status: 'inactive_or_manual',
        proposal: null,
        postedLedgerEventId: null,
        nextRunDate: plan.nextRunDate,
        quotaWarning: null,
        reasonZh: plan.active ? '该定投计划未开启净值确认自动入账' : '该定投计划已暂停',
        reasonEn: plan.active ? 'Auto-post on official NAV is disabled for this plan' : 'Recurring SIP plan is paused'
      })
      continue
    }

    // Strict idempotency guard against duplicate settlement for the same or earlier NAV date
    if (plan.lastSettledNavDate && plan.lastSettledNavDate >= effectiveTradeDate) {
      const nextRunDate = computeNextSipRunDate(
        plan.frequency,
        effectiveTradeDate,
        plan.dayOfPeriod,
        options.holidays
      )
      outcomes.push({
        planId: plan.id,
        assetId: plan.assetId,
        accountId: plan.accountId,
        scheduledDate,
        effectiveTradeDate,
        deferredFromNonTradingDay: deferred,
        status: 'already_settled',
        proposal: null,
        postedLedgerEventId: null,
        nextRunDate,
        quotaWarning: null,
        reasonZh: `净值日 ${effectiveTradeDate} 已完成定投入账，跳过重复执行`,
        reasonEn: `NAV date ${effectiveTradeDate} already settled; duplicate posting prevented`
      })
      continue
    }

    if (effectiveTradeDate > options.asOfDate) {
      outcomes.push({
        planId: plan.id,
        assetId: plan.assetId,
        accountId: plan.accountId,
        scheduledDate,
        effectiveTradeDate,
        deferredFromNonTradingDay: deferred,
        status: 'not_due_yet',
        proposal: null,
        postedLedgerEventId: null,
        nextRunDate: plan.nextRunDate,
        quotaWarning: null,
        reasonZh: deferred
          ? `原定日 ${scheduledDate} 非交易日，顺延至 ${effectiveTradeDate} 执行`
          : `尚未到达执行交易日 ${effectiveTradeDate}`,
        reasonEn: deferred
          ? `Scheduled date ${scheduledDate} is a non-trading day; deferred to ${effectiveTradeDate}`
          : `Not due until trading day ${effectiveTradeDate}`
      })
      continue
    }

    const quotaRow = options.quotaLookup ? options.quotaLookup(plan) : null
    const quotaWarning = evaluateQuotaWarning(plan, quotaRow)
    const nextRunDate = computeNextSipRunDate(
      plan.frequency,
      effectiveTradeDate,
      plan.dayOfPeriod,
      options.holidays
    )

    if (quotaWarning?.severity === 'blocked_suspended') {
      if (options.repo && !options.dryRun) {
        const entry: RecurringPlanHistoryEntry = {
          executedDate: options.asOfDate,
          settledNavDate: effectiveTradeDate,
          amountMinor: plan.amountMinor,
          status: 'skipped',
          ledgerEventId: null,
          note: quotaWarning.messageEn
        }
        options.repo.recordSettledExecution(plan.id, entry, nextRunDate)
      }
      outcomes.push({
        planId: plan.id,
        assetId: plan.assetId,
        accountId: plan.accountId,
        scheduledDate,
        effectiveTradeDate,
        deferredFromNonTradingDay: deferred,
        status: 'skipped_quota_suspended',
        proposal: null,
        postedLedgerEventId: null,
        nextRunDate,
        quotaWarning,
        reasonZh: quotaWarning.messageZh,
        reasonEn: quotaWarning.messageEn
      })
      continue
    }

    if (quotaWarning?.severity === 'exceeds_daily_limit' && quotaPolicy === 'skip_if_exceeds') {
      if (options.repo && !options.dryRun) {
        const entry: RecurringPlanHistoryEntry = {
          executedDate: options.asOfDate,
          settledNavDate: effectiveTradeDate,
          amountMinor: plan.amountMinor,
          status: 'skipped',
          ledgerEventId: null,
          note: quotaWarning.messageEn
        }
        options.repo.recordSettledExecution(plan.id, entry, nextRunDate)
      }
      outcomes.push({
        planId: plan.id,
        assetId: plan.assetId,
        accountId: plan.accountId,
        scheduledDate,
        effectiveTradeDate,
        deferredFromNonTradingDay: deferred,
        status: 'skipped_quota_exceeded',
        proposal: null,
        postedLedgerEventId: null,
        nextRunDate,
        quotaWarning,
        reasonZh: quotaWarning.messageZh,
        reasonEn: quotaWarning.messageEn
      })
      continue
    }

    // Strict Official NAV gate — NEVER settle on unconfirmed/reference estimates!
    const nav = options.officialNavLookup(plan.assetId, effectiveTradeDate)
    if (nav && nav.currency !== plan.currency) {
      outcomes.push({
        planId: plan.id,
        assetId: plan.assetId,
        accountId: plan.accountId,
        scheduledDate,
        effectiveTradeDate,
        deferredFromNonTradingDay: deferred,
        status: 'skipped_currency_mismatch',
        proposal: null,
        postedLedgerEventId: null,
        nextRunDate: plan.nextRunDate,
        quotaWarning,
        reasonZh: `定投币种 (${plan.currency}) 与官方净值币种 (${nav.currency}) 不一致，已阻止入账`,
        reasonEn: `Plan currency (${plan.currency}) does not match official NAV currency (${nav.currency}); posting blocked`
      })
      continue
    }

    const navConfirmed =
      nav !== null &&
      nav.isOfficialNav === true &&
      nav.dataQuality === 'CONFIRMED' &&
      nav.navDate.slice(0, 10) === effectiveTradeDate &&
      Number.isSafeInteger(nav.navScaled) &&
      nav.navScaled > 0

    if (!navConfirmed || !nav) {
      outcomes.push({
        planId: plan.id,
        assetId: plan.assetId,
        accountId: plan.accountId,
        scheduledDate,
        effectiveTradeDate,
        deferredFromNonTradingDay: deferred,
        status: 'waiting_official_nav',
        proposal: null,
        postedLedgerEventId: null,
        nextRunDate: plan.nextRunDate,
        quotaWarning,
        reasonZh: `等待 ${effectiveTradeDate} 官方正式净值公布后自动入账（绝不使用参考估值结算）`,
        reasonEn: `Waiting for confirmed official NAV on ${effectiveTradeDate} (never settles on reference estimates)`
      })
      continue
    }

    const idempotencyKey = `sip-settle::${plan.id}::${effectiveTradeDate}`
    const existingEventId = options.findExistingLedgerEventByIdempotencyKey
      ? options.findExistingLedgerEventByIdempotencyKey(idempotencyKey)
      : null
    if (existingEventId) {
      outcomes.push({
        planId: plan.id,
        assetId: plan.assetId,
        accountId: plan.accountId,
        scheduledDate,
        effectiveTradeDate,
        deferredFromNonTradingDay: deferred,
        status: 'already_settled',
        proposal: null,
        postedLedgerEventId: existingEventId,
        nextRunDate,
        quotaWarning,
        reasonZh: `幂等键 ${idempotencyKey} 已存在账本记录，跳过重复入账`,
        reasonEn: `Ledger event already exists for idempotency key ${idempotencyKey}; duplicate prevented`
      })
      continue
    }

    const feeBps = options.feeBpsLookup ? Math.max(0, Math.trunc(options.feeBpsLookup(plan))) : 0
    const settledMath = computeSipSettledUnits({
      grossAmountMinor: plan.amountMinor,
      feeBps,
      currency: plan.currency,
      officialNavScaled: nav.navScaled
    })

    const proposal: SipLedgerBuyProposal = {
      idempotencyKey,
      planId: plan.id,
      assetId: plan.assetId,
      accountId: plan.accountId,
      tradeDate: effectiveTradeDate,
      navDate: effectiveTradeDate,
      grossAmountMinor: plan.amountMinor,
      feeMinor: settledMath.feeMinor,
      netAmountMinor: settledMath.netAmountMinor,
      currency: plan.currency,
      officialNavScaled: nav.navScaled,
      quantityScaled: settledMath.quantityScaled,
      note: plan.note
        ? `Auto-SIP (${effectiveTradeDate}): ${plan.note}`
        : `Auto-SIP settled on official NAV (${effectiveTradeDate})`
    }

    let postedLedgerEventId: string | null = null
    if (!options.dryRun && options.postLedgerBuy) {
      try {
        postedLedgerEventId = await options.postLedgerBuy(proposal)
        if (options.repo) {
          const entry: RecurringPlanHistoryEntry = {
            executedDate: options.asOfDate,
            settledNavDate: effectiveTradeDate,
            amountMinor: plan.amountMinor,
            status: 'posted',
            ledgerEventId: postedLedgerEventId,
            note: quotaWarning ? quotaWarning.messageEn : null
          }
          options.repo.recordSettledExecution(plan.id, entry, nextRunDate)
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        outcomes.push({
          planId: plan.id,
          assetId: plan.assetId,
          accountId: plan.accountId,
          scheduledDate,
          effectiveTradeDate,
          deferredFromNonTradingDay: deferred,
          status: 'failed',
          proposal,
          postedLedgerEventId: null,
          nextRunDate: plan.nextRunDate,
          quotaWarning,
          reasonZh: `自动定投入账失败（${msg}）`,
          reasonEn: `Auto-SIP ledger posting failed (${msg})`
        })
        continue
      }
    }

    outcomes.push({
      planId: plan.id,
      assetId: plan.assetId,
      accountId: plan.accountId,
      scheduledDate,
      effectiveTradeDate,
      deferredFromNonTradingDay: deferred,
      status: postedLedgerEventId ? 'settled' : 'ready_to_settle',
      proposal,
      postedLedgerEventId,
      nextRunDate,
      quotaWarning,
      reasonZh: postedLedgerEventId
        ? `已按 ${effectiveTradeDate} 官方净值完成自动定投入账`
        : `${effectiveTradeDate} 官方净值已确认，可生成自动定投入账单`,
      reasonEn: postedLedgerEventId
        ? `Auto-SIP settled on confirmed official NAV (${effectiveTradeDate})`
        : `Confirmed official NAV available for ${effectiveTradeDate}; ready to post`
    })
  }

  return outcomes
}

export function summarizeSipSettlementOutcomes(
  items: readonly SipPlanSettlementOutcome[]
): SipSettlementBatchSummary {
  let settledCount = 0
  let skippedCount = 0
  let failedCount = 0
  let waitingNavCount = 0
  let readyToSettleCount = 0

  for (const item of items) {
    if (item.status === 'settled') {
      settledCount += 1
    } else if (item.status === 'failed') {
      failedCount += 1
    } else if (item.status === 'waiting_official_nav') {
      waitingNavCount += 1
      skippedCount += 1
    } else if (item.status === 'ready_to_settle') {
      readyToSettleCount += 1
    } else {
      skippedCount += 1
    }
  }

  return {
    settledCount,
    skippedCount,
    failedCount,
    waitingNavCount,
    readyToSettleCount,
    items: [...items]
  }
}
