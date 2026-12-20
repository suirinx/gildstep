// Pure 3-layer credit card obligations, recurring instances, cumulative account shortfalls,
// and 3-metric cash engine (Spec V2.2 §3.3 & §4.3; recurring kinds: dca | fixed_maturity | other_mandatory).
// Zero Electron / DOM / Node-FS dependencies.

import { getAppLocale, tShared } from '../i18n/core'
import type {
  AccountRecord,
  AccountShortfallItem,
  AccountShortfallLineItem,
  CardStatementRecord,
  CardStatementStatus,
  CashAccountBalance,
  CashMetricsSummary,
  CreditCardRecord,
  CurrencyCode,
  ObligationInstanceRecord,
  PaymentAllocationRecord,
  RecurringObligationRecord,
  RepaymentPaymentRecord,
  RepaymentTargetKind,
  StatementRemainingInfo
} from '../types/domain'
import { ALL_GROUP_SCOPE_KEY } from '../types/domain'
import {
  FX_SCALE,
  FX_SCALE_BIGINT,
  convertMinorCurrency,
  mulDivHalfEven,
  toSafeNumber,
  validateRepaymentConservation
} from './money'

export const OVERPAYMENT_ERROR = 'OVERPAYMENT_ERROR' as const

export type ObligationErrorCode =
  | typeof OVERPAYMENT_ERROR
  | 'INVALID_ALLOCATION'
  | 'INVALID_REPAYMENT_TARGET'
  | 'MISSING_FX_RATE'

export class ObligationEngineError extends Error {
  public readonly code: ObligationErrorCode

  constructor(code: ObligationErrorCode, message: string) {
    super(`[${code}] ${message}`)
    this.name = 'ObligationEngineError'
    this.code = code
  }
}

// ---------------------------------------------------------------------------
// Pure Calendar & Timezone Date Math (No local-TZ drift, leap-year accurate)
// ---------------------------------------------------------------------------

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/
const MS_PER_DAY = 86_400_000

export function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
}

export function daysInMonth(year: number, month: number): number {
  if (!Number.isInteger(month) || month < 1 || month > 12) {
    throw new Error(`Invalid calendar month: ${month}`)
  }
  switch (month) {
    case 2:
      return isLeapYear(year) ? 29 : 28
    case 4:
    case 6:
    case 9:
    case 11:
      return 30
    default:
      return 31
  }
}

export function formatIsoDate(year: number, month: number, day: number): string {
  const y = String(year).padStart(4, '0')
  const m = String(month).padStart(2, '0')
  const d = String(day).padStart(2, '0')
  return `${y}-${m}-${d}`
}

export function parseIsoDate(isoDate: string): { year: number; month: number; day: number } {
  const match = ISO_DATE_RE.exec(isoDate)
  if (!match) {
    throw new Error(`Invalid ISO date (expected YYYY-MM-DD): "${isoDate}"`)
  }
  const year = Number.parseInt(match[1], 10)
  const month = Number.parseInt(match[2], 10)
  const day = Number.parseInt(match[3], 10)
  if (month < 1 || month > 12) {
    throw new Error(`Invalid month in ISO date: "${isoDate}"`)
  }
  const maxDay = daysInMonth(year, month)
  if (day < 1 || day > maxDay) {
    throw new Error(`Invalid day in ISO date: "${isoDate}" (max ${maxDay})`)
  }
  return { year, month, day }
}

export function clampDayToMonth(year: number, month: number, day: number): string {
  const clamped = Math.max(1, Math.min(Math.trunc(day), daysInMonth(year, month)))
  return formatIsoDate(year, month, clamped)
}

export function addDaysIso(isoDate: string, deltaDays: number): string {
  if (!Number.isInteger(deltaDays)) {
    throw new Error(`deltaDays must be an integer, got ${deltaDays}`)
  }
  const { year, month, day } = parseIsoDate(isoDate)
  const utcMs = Date.UTC(year, month - 1, day) + deltaDays * MS_PER_DAY
  const d = new Date(utcMs)
  return formatIsoDate(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate())
}

export function diffDaysIso(fromIsoDate: string, toIsoDate: string): number {
  const a = parseIsoDate(fromIsoDate)
  const b = parseIsoDate(toIsoDate)
  const msA = Date.UTC(a.year, a.month - 1, a.day)
  const msB = Date.UTC(b.year, b.month - 1, b.day)
  return Math.round((msB - msA) / MS_PER_DAY)
}

export function getTodayIsoInTimezone(now: Date | string = new Date(), timeZone = 'Asia/Shanghai'): string {
  const dateObj = typeof now === 'string' ? new Date(now) : now
  if (Number.isNaN(dateObj.getTime())) {
    throw new Error('Invalid date provided to getTodayIsoInTimezone')
  }
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).formatToParts(dateObj)
    const year = parts.find((p) => p.type === 'year')?.value
    const month = parts.find((p) => p.type === 'month')?.value
    const day = parts.find((p) => p.type === 'day')?.value
    if (year && month && day) {
      return `${year}-${month}-${day}`
    }
  } catch {
    // Fallback to UTC if an unsupported IANA timezone string is passed
  }
  return formatIsoDate(dateObj.getUTCFullYear(), dateObj.getUTCMonth() + 1, dateObj.getUTCDate())
}

// ---------------------------------------------------------------------------
// Statement Cycle Calendar & Frozen Recurring Obligation Instances
// ---------------------------------------------------------------------------

export interface StatementCycleDates {
  cycleKey: string
  statementDate: string
  dueDate: string
}

export interface NextCardCycleDates extends StatementCycleDates {
  daysUntilDue: number
}

export function computeStatementDates(
  card: Pick<CreditCardRecord, 'statementDay' | 'dueDayType' | 'dueDayValue' | 'dueMonthOffset' | 'calendarTz'>,
  cycleYear: number,
  cycleMonth: number
): StatementCycleDates {
  if (!Number.isInteger(cycleYear) || cycleYear < 1970 || cycleYear > 2200) {
    throw new Error(`Invalid cycleYear: ${cycleYear}`)
  }
  if (!Number.isInteger(cycleMonth) || cycleMonth < 1 || cycleMonth > 12) {
    throw new Error(`Invalid cycleMonth: ${cycleMonth}`)
  }
  if (!Number.isInteger(card.statementDay) || card.statementDay < 1 || card.statementDay > 31) {
    throw new Error(`Invalid statementDay: ${card.statementDay}`)
  }
  if (!Number.isInteger(card.dueDayValue) || card.dueDayValue < 1) {
    throw new Error(`Invalid dueDayValue: ${card.dueDayValue}`)
  }

  const cycleKey = `${String(cycleYear).padStart(4, '0')}-${String(cycleMonth).padStart(2, '0')}`
  const statementDate = clampDayToMonth(cycleYear, cycleMonth, card.statementDay)

  let dueDate: string
  if (card.dueDayType === 'days_after_statement') {
    dueDate = addDaysIso(statementDate, card.dueDayValue)
  } else {
    let addMonth = 0
    if (card.dueMonthOffset === 'next_month') {
      addMonth = 1
    } else if (card.dueMonthOffset === 'same_month') {
      addMonth = 0
    } else {
      // 'auto': if dueDayValue <= statementDay, due date falls in the next calendar month
      addMonth = card.dueDayValue <= card.statementDay ? 1 : 0
    }
    const targetMonthIndex = cycleMonth - 1 + addMonth
    const dueYear = cycleYear + Math.floor(targetMonthIndex / 12)
    const dueMonth = (targetMonthIndex % 12) + 1
    dueDate = clampDayToMonth(dueYear, dueMonth, card.dueDayValue)
  }

  return { cycleKey, statementDate, dueDate }
}

/**
 * Computes the active/upcoming billing cycle's statementDate & dueDate relative to `todayIso`
 * (the earliest cycle whose `dueDate >= todayIso`). Supports `fixed_day` (`same_month`,
 * `next_month`, `auto`), `days_after_statement` (up to 60 days across 2 calendar months),
 * year rollovers, and month-end clamping (e.g. day 31 in Feb -> Feb 28 / leap Feb 29).
 */
export function computeNextCardCycleDates(
  card: Pick<
    CreditCardRecord,
    'statementDay' | 'dueDayType' | 'dueDayValue' | 'dueMonthOffset'
  > & { calendarTz?: string },
  todayIso: string
): NextCardCycleDates {
  const { year, month } = parseIsoDate(todayIso)
  const normalizedCard = {
    statementDay: card.statementDay,
    dueDayType: card.dueDayType,
    dueDayValue: card.dueDayValue,
    dueMonthOffset: card.dueMonthOffset,
    calendarTz: card.calendarTz ?? 'Asia/Shanghai'
  }

  const candidates: StatementCycleDates[] = []
  for (let delta = -3; delta <= 2; delta += 1) {
    const idx = year * 12 + (month - 1) + delta
    const cYear = Math.floor(idx / 12)
    const cMonth = (idx % 12) + 1
    if (cYear < 1970 || cYear > 2200) continue
    candidates.push(computeStatementDates(normalizedCard, cYear, cMonth))
  }

  candidates.sort((a, b) => {
    if (a.dueDate !== b.dueDate) return a.dueDate.localeCompare(b.dueDate)
    return a.cycleKey.localeCompare(b.cycleKey)
  })

  const next = candidates.find((c) => c.dueDate >= todayIso) ?? candidates[candidates.length - 1]
  return {
    ...next,
    daysUntilDue: diffDaysIso(todayIso, next.dueDate)
  }
}

export function computeRecurringDueDate(
  dayOfMonth: number,
  cycleYear: number,
  cycleMonth: number
): { cycleKey: string; dueDate: string } {
  if (!Number.isInteger(cycleMonth) || cycleMonth < 1 || cycleMonth > 12) {
    throw new Error(`Invalid cycleMonth: ${cycleMonth}`)
  }
  const cycleKey = `${String(cycleYear).padStart(4, '0')}-${String(cycleMonth).padStart(2, '0')}`
  const dueDate = clampDayToMonth(cycleYear, cycleMonth, dayOfMonth)
  return { cycleKey, dueDate }
}

export function buildFrozenObligationInstance(
  template: RecurringObligationRecord,
  cycleYear: number,
  cycleMonth: number,
  instanceId: string
): ObligationInstanceRecord {
  const { cycleKey, dueDate } = computeRecurringDueDate(template.dayOfMonth, cycleYear, cycleMonth)
  return {
    id: instanceId,
    obligationId: template.id,
    cycleKey,
    dueDate,
    expectedAmountMinor: template.amountMinor,
    currency: template.currency,
    linkedCashAccountIdSnapshot: template.linkedCashAccountId,
    status: 'upcoming'
  }
}

export function computeStatementTotalMinor(
  priorBalanceCarriedMinor: number,
  newChargesMinor: number,
  adjustmentsMinor = 0
): number {
  return toSafeNumber(
    BigInt(priorBalanceCarriedMinor) + BigInt(newChargesMinor) + BigInt(adjustmentsMinor),
    'statementTotalMinor'
  )
}

// ---------------------------------------------------------------------------
// Active Payment Deduplication, FIFO Allocation & Anti-Double-Count Card Debt
// ---------------------------------------------------------------------------

export function assertStatementFloorValid(
  newChargesMinor: number,
  adjustmentsMinor: number,
  activeAllocatedMinor: number
): void {
  if (!Number.isSafeInteger(newChargesMinor) || !Number.isSafeInteger(adjustmentsMinor)) {
    throw new ObligationEngineError(
      'INVALID_ALLOCATION',
      'Statement principal components must be safe integers'
    )
  }
  if (!Number.isSafeInteger(activeAllocatedMinor) || activeAllocatedMinor < 0) {
    throw new ObligationEngineError(
      'INVALID_ALLOCATION',
      'Active allocated repayment total must be a non-negative safe integer'
    )
  }
  const ownPrincipal = BigInt(newChargesMinor) + BigInt(adjustmentsMinor)
  const positivePrincipal = ownPrincipal > 0n ? ownPrincipal : 0n
  if (positivePrincipal < BigInt(activeAllocatedMinor)) {
    throw new ObligationEngineError(
      OVERPAYMENT_ERROR,
      'Statement principal cannot be reduced below already-allocated active repayments'
    )
  }
}

export function filterActiveDeduplicatedPayments(
  payments: ReadonlyArray<RepaymentPaymentRecord>,
  asOfDate?: string
): RepaymentPaymentRecord[] {
  const reversedIds = new Set<string>()
  for (const p of payments) {
    if (p.status === 'reversed') {
      reversedIds.add(p.id)
    }
    if (p.reversesPaymentId !== null) {
      reversedIds.add(p.reversesPaymentId)
      reversedIds.add(p.id)
    }
  }

  const seenIdempotencyKeys = new Set<string>()
  const active: RepaymentPaymentRecord[] = []
  for (const p of payments) {
    if (p.status !== 'active' || reversedIds.has(p.id) || p.reversesPaymentId !== null) {
      continue
    }
    if (seenIdempotencyKeys.has(p.idempotencyKey)) {
      continue
    }
    seenIdempotencyKeys.add(p.idempotencyKey)
    if (asOfDate !== undefined && p.paidAt.slice(0, 10) > asOfDate) {
      continue
    }
    active.push(p)
  }
  return active
}

export interface FifoStatementCandidate {
  statementId: string
  cardId?: string
  dueDate: string
  cycleKey: string
  remainingMinor: number
}

export function allocatePaymentFifo(
  openStatements: ReadonlyArray<FifoStatementCandidate>,
  billOffsetMinor: number,
  paymentId = ''
): PaymentAllocationRecord[] {
  if (!Number.isSafeInteger(billOffsetMinor) || billOffsetMinor <= 0) {
    return []
  }

  const ordered = [...openStatements]
    .filter((s) => s.remainingMinor > 0)
    .sort((a, b) => {
      if (a.dueDate !== b.dueDate) return a.dueDate.localeCompare(b.dueDate)
      if (a.cycleKey !== b.cycleKey) return a.cycleKey.localeCompare(b.cycleKey)
      return a.statementId.localeCompare(b.statementId)
    })

  let budget = billOffsetMinor
  const allocations: PaymentAllocationRecord[] = []
  for (const stmt of ordered) {
    if (budget <= 0) break
    const alloc = Math.min(budget, stmt.remainingMinor)
    if (alloc > 0) {
      allocations.push({
        paymentId,
        statementId: stmt.statementId,
        allocatedMinor: alloc
      })
      budget -= alloc
    }
  }
  return allocations
}

export interface CardDebtResult {
  totalUnpaidMinor: number
  perStatementRemaining: StatementRemainingInfo[]
}

/**
 * Computes per-statement and total card unpaid debt strictly from each cycle's own
 * (newChargesMinor + adjustmentsMinor) minus active, non-reversed, deduplicated payments.
 * NEVER double-counts priorBalanceCarriedMinor (Spec §3.3 & §4.3).
 */
export function computeCardDebtAndAllocations(
  statements: ReadonlyArray<CardStatementRecord>,
  payments: ReadonlyArray<RepaymentPaymentRecord>,
  allocations: ReadonlyArray<PaymentAllocationRecord>,
  asOfDate?: string
): CardDebtResult {
  const activePayments = filterActiveDeduplicatedPayments(payments, asOfDate).filter(
    (p) => p.targetKind === 'card_statement'
  )

  const allocationsByPaymentId = new Map<string, PaymentAllocationRecord[]>()
  for (const alloc of allocations) {
    const list = allocationsByPaymentId.get(alloc.paymentId)
    if (list) {
      list.push(alloc)
    } else {
      allocationsByPaymentId.set(alloc.paymentId, [alloc])
    }
  }

  const paidByStatementId = new Map<string, bigint>()
  for (const pay of activePayments) {
    const explicit = allocationsByPaymentId.get(pay.id)
    if (explicit && explicit.length > 0) {
      for (const a of explicit) {
        const prev = paidByStatementId.get(a.statementId) ?? 0n
        paidByStatementId.set(a.statementId, prev + BigInt(a.allocatedMinor))
      }
    } else if (pay.statementId !== null) {
      const prev = paidByStatementId.get(pay.statementId) ?? 0n
      paidByStatementId.set(pay.statementId, prev + BigInt(pay.billOffsetMinor))
    }
  }

  const sortedStatements = [...statements].sort((a, b) => {
    if (a.dueDate !== b.dueDate) return a.dueDate.localeCompare(b.dueDate)
    if (a.cycleKey !== b.cycleKey) return a.cycleKey.localeCompare(b.cycleKey)
    return a.id.localeCompare(b.id)
  })

  let totalUnpaidBigInt = 0n
  const perStatementRemaining: StatementRemainingInfo[] = sortedStatements.map((s) => {
    const ownPrincipal = BigInt(s.newChargesMinor) + BigInt(s.adjustmentsMinor)
    const positivePrincipal = ownPrincipal > 0n ? ownPrincipal : 0n
    const allocatedPaidBigInt = paidByStatementId.get(s.id) ?? 0n
    const remainingBigInt = positivePrincipal > allocatedPaidBigInt ? positivePrincipal - allocatedPaidBigInt : 0n

    totalUnpaidBigInt += remainingBigInt

    const allocatedPaidMinor = toSafeNumber(allocatedPaidBigInt, 'allocatedPaidMinor')
    const remainingMinor = toSafeNumber(remainingBigInt, 'remainingMinor')
    const isOverdue =
      remainingMinor > 0 && (asOfDate !== undefined ? s.dueDate < asOfDate : s.status === 'overdue')

    let status: CardStatementStatus
    if (remainingMinor === 0 && (positivePrincipal > 0n || s.status === 'paid')) {
      status = 'paid'
    } else if (isOverdue) {
      status = 'overdue'
    } else if (allocatedPaidMinor > 0) {
      status = 'partial'
    } else if (s.status === 'open' && (!asOfDate || asOfDate < s.statementDate)) {
      status = 'open'
    } else {
      status = 'billed'
    }

    return {
      statementId: s.id,
      cardId: s.cardId,
      cycleKey: s.cycleKey,
      dueDate: s.dueDate,
      currency: s.currency,
      linkedCashAccountId: s.linkedCashAccountIdSnapshot,
      priorBalanceCarriedMinor: s.priorBalanceCarriedMinor,
      newChargesMinor: s.newChargesMinor,
      adjustmentsMinor: s.adjustmentsMinor,
      statementTotalMinor: s.statementTotalMinor,
      allocatedPaidMinor,
      remainingMinor,
      isOverdue,
      status
    }
  })

  return {
    totalUnpaidMinor: toSafeNumber(totalUnpaidBigInt, 'totalUnpaidMinor'),
    perStatementRemaining
  }
}

export interface PlanRepaymentInput {
  existingPayments: ReadonlyArray<RepaymentPaymentRecord>
  openStatements?: ReadonlyArray<FifoStatementCandidate>
  /** Optional known remaining due for obligation_instance target validation (Invariant:) */
  instanceRemainingMinor?: number
  instanceStatus?: ObligationInstanceRecord['status']
  paymentId: string
  ledgerEventId: string
  targetKind: RepaymentTargetKind
  cardId?: string | null
  statementId?: string | null
  obligationInstanceId?: string | null
  cycleKey: string
  billCurrency: CurrencyCode
  billOffsetMinor: number
  cashCurrency: CurrencyCode
  cashDeductedMinor: number
  fxRateMicros: number
  paidAt: string
  idempotencyKey: string
  manualAllocations?: ReadonlyArray<{ statementId: string; allocatedMinor: number }> | null
}

export interface PlanRepaymentResult {
  isDuplicate: boolean
  existingPayment: RepaymentPaymentRecord | null
  payment: RepaymentPaymentRecord | null
  allocations: PaymentAllocationRecord[]
}

/**
 * Pure repayment planner with strict idempotency key deduplication, explicit cross-currency
 * amount preservation (billOffsetMinor / cashDeductedMinor / fxRateMicros), strict
 * anti-overpayment enforcement (Invariant:), and FIFO allocation.
 */
export function planRepayment(input: PlanRepaymentInput): PlanRepaymentResult {
  const existing = input.existingPayments.find((p) => p.idempotencyKey === input.idempotencyKey) ?? null
  if (existing !== null) {
    return {
      isDuplicate: true,
      existingPayment: existing,
      payment: null,
      allocations: []
    }
  }

  if (!Number.isSafeInteger(input.billOffsetMinor) || input.billOffsetMinor <= 0) {
    throw new ObligationEngineError(
      'INVALID_ALLOCATION',
      `billOffsetMinor must be a positive safe integer, got ${input.billOffsetMinor}`
    )
  }
  if (!Number.isSafeInteger(input.cashDeductedMinor) || input.cashDeductedMinor <= 0) {
    throw new ObligationEngineError(
      'INVALID_ALLOCATION',
      `cashDeductedMinor must be a positive safe integer, got ${input.cashDeductedMinor}`
    )
  }
  if (!Number.isSafeInteger(input.fxRateMicros) || input.fxRateMicros <= 0) {
    throw new ObligationEngineError(
      'INVALID_ALLOCATION',
      'fxRateMicros must be a positive safe integer'
    )
  }

  const conservation = validateRepaymentConservation({
    billCurrency: input.billCurrency,
    billOffsetMinor: input.billOffsetMinor,
    cashCurrency: input.cashCurrency,
    cashDeductedMinor: input.cashDeductedMinor,
    fxRateMicros: input.fxRateMicros
  })
  if (!conservation.ok) {
    throw new ObligationEngineError('INVALID_ALLOCATION', conservation.reason)
  }

  let allocations: PaymentAllocationRecord[] = []
  if (input.targetKind === 'card_statement') {
    const candidateStatements = input.openStatements
    const targetStmt =
      input.statementId && candidateStatements
        ? candidateStatements.find((s) => s.statementId === input.statementId)
        : undefined
    const effectiveCardId = input.cardId ?? targetStmt?.cardId ?? null
    const scopedStatements = candidateStatements
      ? effectiveCardId
        ? candidateStatements.filter((s) => s.cardId === undefined || s.cardId === effectiveCardId)
        : candidateStatements
      : undefined

    if (input.manualAllocations && input.manualAllocations.length > 0) {
      const manualSum = input.manualAllocations.reduce((acc, a) => acc + a.allocatedMinor, 0)
      if (manualSum !== input.billOffsetMinor) {
        throw new ObligationEngineError(
          'INVALID_ALLOCATION',
          `Manual allocations sum (${manualSum}) must equal billOffsetMinor (${input.billOffsetMinor})`
        )
      }
      if (scopedStatements !== undefined) {
        const remainingByStmtId = new Map<string, number>()
        for (const st of scopedStatements) {
          remainingByStmtId.set(st.statementId, st.remainingMinor)
        }
        const cumulativeByStmtId = new Map<string, number>()
        for (const alloc of input.manualAllocations) {
          if (!Number.isSafeInteger(alloc.allocatedMinor) || alloc.allocatedMinor <= 0) {
            throw new ObligationEngineError('INVALID_ALLOCATION', 'Allocated minor amount must be positive')
          }
          const rem = remainingByStmtId.get(alloc.statementId)
          if (rem === undefined) {
            throw new ObligationEngineError(
              OVERPAYMENT_ERROR,
              `Statement ${alloc.statementId} has no remaining open balance on this card`
            )
          }
          const nextCum = (cumulativeByStmtId.get(alloc.statementId) ?? 0) + alloc.allocatedMinor
          if (nextCum > rem) {
            throw new ObligationEngineError(
              OVERPAYMENT_ERROR,
              `Allocation (${nextCum}) exceeds statement ${alloc.statementId} remaining balance (${rem})`
            )
          }
          cumulativeByStmtId.set(alloc.statementId, nextCum)
        }
      }
      allocations = input.manualAllocations.map((a) => ({
        paymentId: input.paymentId,
        statementId: a.statementId,
        allocatedMinor: a.allocatedMinor
      }))
    } else if (scopedStatements !== undefined) {
      // Invariant: NEVER blindly allocate onto an already-settled or empty open statement set!
      const totalRemaining = scopedStatements.reduce(
        (acc, s) => acc + Math.max(0, s.remainingMinor),
        0
      )
      if (totalRemaining <= 0) {
        throw new ObligationEngineError(
          OVERPAYMENT_ERROR,
          'No remaining unpaid balance available on target card statement(s)'
        )
      }
      if (input.billOffsetMinor > totalRemaining) {
        throw new ObligationEngineError(
          OVERPAYMENT_ERROR,
          `Repayment amount (${input.billOffsetMinor}) exceeds total remaining balance (${totalRemaining})`
        )
      }

      if (input.statementId) {
        if (!targetStmt || targetStmt.remainingMinor <= 0) {
          throw new ObligationEngineError(
            OVERPAYMENT_ERROR,
            `Target statement ${input.statementId} is already settled (remaining 0)`
          )
        }
        if (input.billOffsetMinor <= targetStmt.remainingMinor) {
          allocations = [
            {
              paymentId: input.paymentId,
              statementId: targetStmt.statementId,
              allocatedMinor: input.billOffsetMinor
            }
          ]
        } else {
          allocations = allocatePaymentFifo(scopedStatements, input.billOffsetMinor, input.paymentId)
        }
      } else {
        allocations = allocatePaymentFifo(scopedStatements, input.billOffsetMinor, input.paymentId)
      }
    } else {
      throw new ObligationEngineError(
        'INVALID_REPAYMENT_TARGET',
        'Card repayment planning requires openStatements to verify remaining unpaid balance'
      )
    }
  } else {
    // obligation_instance target validation (Invariant:)
    if (!input.obligationInstanceId) {
      throw new ObligationEngineError(
        'INVALID_REPAYMENT_TARGET',
        'Obligation repayment requires obligationInstanceId'
      )
    }
    if (input.instanceStatus === 'paid' || input.instanceStatus === 'skipped') {
      throw new ObligationEngineError(
        OVERPAYMENT_ERROR,
        `Obligation instance ${input.obligationInstanceId} is already ${input.instanceStatus}`
      )
    }
    if (
      input.instanceRemainingMinor !== undefined &&
      (input.instanceRemainingMinor <= 0 || input.billOffsetMinor > input.instanceRemainingMinor)
    ) {
      throw new ObligationEngineError(
        OVERPAYMENT_ERROR,
        `Repayment (${input.billOffsetMinor}) exceeds obligation instance remaining balance (${input.instanceRemainingMinor})`
      )
    }
  }

  const payment: RepaymentPaymentRecord = {
    id: input.paymentId,
    targetKind: input.targetKind,
    statementId: input.statementId ?? null,
    obligationInstanceId: input.obligationInstanceId ?? null,
    cycleKey: input.cycleKey,
    ledgerEventId: input.ledgerEventId,
    idempotencyKey: input.idempotencyKey,
    billCurrency: input.billCurrency,
    billOffsetMinor: input.billOffsetMinor,
    cashCurrency: input.cashCurrency,
    cashDeductedMinor: input.cashDeductedMinor,
    fxRateMicros: input.fxRateMicros,
    paidAt: input.paidAt,
    status: 'active',
    reversesPaymentId: null
  }

  return {
    isDuplicate: false,
    existingPayment: null,
    payment,
    allocations
  }
}

// ---------------------------------------------------------------------------
// FX Helper, Cumulative Account Shortfalls & 3-Metric Cash Summary
// ---------------------------------------------------------------------------

export function resolveFxRateMicros(
  fromCurrency: CurrencyCode,
  toCurrency: CurrencyCode,
  fxRates: Readonly<Record<string, number>>
): number | null {
  if (fromCurrency === toCurrency) {
    return FX_SCALE
  }
  const direct = fxRates[`${fromCurrency}/${toCurrency}`]
  if (direct !== undefined && Number.isSafeInteger(direct) && direct > 0) {
    return direct
  }
  const inverse = fxRates[`${toCurrency}/${fromCurrency}`]
  if (inverse !== undefined && Number.isSafeInteger(inverse) && inverse > 0) {
    return toSafeNumber(mulDivHalfEven(FX_SCALE_BIGINT, FX_SCALE_BIGINT, BigInt(inverse)), 'inverseFxMicros')
  }
  return null
}

function tryConvertToBaseMinor(
  amountMinor: number,
  currency: CurrencyCode,
  baseCurrency: CurrencyCode,
  fxRates: Readonly<Record<string, number>>,
  missingFxSet: Set<CurrencyCode>
): number | null {
  if (currency === baseCurrency || amountMinor === 0) {
    return amountMinor
  }
  const rate = resolveFxRateMicros(currency, baseCurrency, fxRates)
  if (rate === null) {
    missingFxSet.add(currency)
    return null
  }
  return convertMinorCurrency(amountMinor, currency, baseCurrency, rate)
}

function convertToBaseMinorStrict(
  amountMinor: number,
  currency: CurrencyCode,
  baseCurrency: CurrencyCode,
  fxRates: Readonly<Record<string, number>>
): number {
  if (currency === baseCurrency || amountMinor === 0) {
    return amountMinor
  }
  const rate = resolveFxRateMicros(currency, baseCurrency, fxRates)
  if (rate === null) {
    throw new ObligationEngineError('MISSING_FX_RATE', `Missing FX rate for ${currency}/${baseCurrency}`)
  }
  return convertMinorCurrency(amountMinor, currency, baseCurrency, rate)
}

export interface CashMetricsInput {
  cashBalances: ReadonlyArray<CashAccountBalance>
  cards?: ReadonlyArray<CreditCardRecord>
  statements: ReadonlyArray<CardStatementRecord>
  payments?: ReadonlyArray<RepaymentPaymentRecord>
  allocations?: ReadonlyArray<PaymentAllocationRecord>
  recurringObligations: ReadonlyArray<RecurringObligationRecord>
  obligationInstances: ReadonlyArray<ObligationInstanceRecord>
  asOfDate: string
  windowDays: number
  fxRates: Readonly<Record<string, number>>
  baseCurrency: CurrencyCode
}

/**
 * Computes per-(accountId, currency) chronological mandatory payment schedules,
 * including EVERY overdue unpaid bill plus upcoming mandatory bills within `windowDays`.
 * Explicitly excludes `dca` and `fixed_maturity` recurring obligations (only `other_mandatory` reserves cash).
 */
export function computeAccountCashSchedules(input: CashMetricsInput): AccountShortfallItem[] {
  const windowEndDate = addDaysIso(input.asOfDate, Math.max(0, Math.trunc(input.windowDays)))
  const payments = input.payments ?? []
  const allocations = input.allocations ?? []

  const cardById = new Map<string, CreditCardRecord>()
  for (const c of input.cards ?? []) {
    cardById.set(c.id, c)
  }

  const obligationById = new Map<string, RecurringObligationRecord>()
  for (const ob of input.recurringObligations) {
    obligationById.set(ob.id, ob)
  }

  const balanceByKey = new Map<string, CashAccountBalance>()
  for (const b of input.cashBalances) {
    balanceByKey.set(`${b.accountId}:${b.currency}`, b)
  }

  // 1. Unpaid credit card statements (anti-double-count per-cycle principal)
  const cardDebt = computeCardDebtAndAllocations(input.statements, payments, allocations, input.asOfDate)

  // 2. Active deduplicated payments targeting obligation instances (R2 #22: strictly cut off at asOfDate)
  const allActiveObPayments = filterActiveDeduplicatedPayments(payments).filter(
    (p) => p.targetKind === 'obligation_instance' && p.obligationInstanceId !== null
  )
  const instancesWithAnyActivePayment = new Set<string>()
  const paidByInstanceId = new Map<string, bigint>()
  for (const p of allActiveObPayments) {
    const id = p.obligationInstanceId!
    instancesWithAnyActivePayment.add(id)
    if (p.paidAt.slice(0, 10) <= input.asOfDate) {
      paidByInstanceId.set(id, (paidByInstanceId.get(id) ?? 0n) + BigInt(p.billOffsetMinor))
    }
  }

  const bucketItems = new Map<
    string,
    { accountId: string; currency: CurrencyCode; items: AccountShortfallLineItem[] }
  >()

  const pushBucketItem = (
    accountId: string,
    currency: CurrencyCode,
    item: AccountShortfallLineItem
  ): void => {
    const key = `${accountId}:${currency}`
    let bucket = bucketItems.get(key)
    if (!bucket) {
      bucket = { accountId, currency, items: [] }
      bucketItems.set(key, bucket)
    }
    bucket.items.push(item)
  }

  for (const stmt of cardDebt.perStatementRemaining) {
    if (stmt.remainingMinor <= 0) continue
    const isOverdue = stmt.dueDate < input.asOfDate
    if (!isOverdue && stmt.dueDate > windowEndDate) continue

    const card = cardById.get(stmt.cardId)
    const label = card
      ? `${card.cardName} (${stmt.cycleKey})`
      : tShared(getAppLocale(), 'ledger:cardStatement', { cycle: stmt.cycleKey })
    pushBucketItem(stmt.linkedCashAccountId, stmt.currency, {
      targetKind: 'card_statement',
      targetId: stmt.statementId,
      label,
      dueDate: stmt.dueDate,
      remainingMinor: stmt.remainingMinor,
      isOverdue
    })
  }

  for (const inst of input.obligationInstances) {
    if (inst.status === 'skipped') continue
    // If marked 'paid' manually without payment rows, respect status; if payment rows exist,
    // derive remaining strictly as of `input.asOfDate` so historical queries never apply future payments (R2 #22).
    if (inst.status === 'paid' && !instancesWithAnyActivePayment.has(inst.id)) continue
    const template = obligationById.get(inst.obligationId)
    // Spec §4.3: strictly exclude cancellable `dca` and inflow `fixed_maturity` from mandatory reserve
    if (!template || template.kind !== 'other_mandatory') continue

    const paidBigInt = paidByInstanceId.get(inst.id) ?? 0n
    const remainingBigInt =
      BigInt(inst.expectedAmountMinor) > paidBigInt ? BigInt(inst.expectedAmountMinor) - paidBigInt : 0n
    if (remainingBigInt <= 0n) continue

    const isOverdue = inst.dueDate < input.asOfDate
    if (!isOverdue && inst.dueDate > windowEndDate) continue

    pushBucketItem(inst.linkedCashAccountIdSnapshot, inst.currency, {
      targetKind: 'obligation_instance',
      targetId: inst.id,
      label: `${template.name} (${inst.cycleKey})`,
      dueDate: inst.dueDate,
      remainingMinor: toSafeNumber(remainingBigInt, 'obligationRemainingMinor'),
      isOverdue
    })
  }

  const schedules: AccountShortfallItem[] = []
  for (const [key, bucket] of bucketItems.entries()) {
    bucket.items.sort((a, b) => {
      if (a.dueDate !== b.dueDate) return a.dueDate.localeCompare(b.dueDate)
      return a.targetId.localeCompare(b.targetId)
    })

    const totalDueBigInt = bucket.items.reduce((acc, item) => acc + BigInt(item.remainingMinor), 0n)
    const totalDueMinor = toSafeNumber(totalDueBigInt, 'totalDueMinor')

    const bal = balanceByKey.get(key)
    const availableCashMinor = bal ? bal.availableMinor : 0
    const frozenCashMinor = bal ? bal.frozenMinor : 0
    const shortfallBigInt = totalDueBigInt - BigInt(availableCashMinor)
    const shortfallMinor = shortfallBigInt > 0n ? toSafeNumber(shortfallBigInt, 'shortfallMinor') : 0

    schedules.push({
      accountId: bucket.accountId,
      currency: bucket.currency,
      availableCashMinor,
      frozenCashMinor,
      totalDueMinor,
      shortfallMinor,
      items: bucket.items
    })
  }

  schedules.sort((a, b) => {
    if (b.shortfallMinor !== a.shortfallMinor) return b.shortfallMinor - a.shortfallMinor
    if (a.accountId !== b.accountId) return a.accountId.localeCompare(b.accountId)
    return a.currency.localeCompare(b.currency)
  })

  return schedules
}

/**
 * Computes Spec §4.3 Cash Metrics 1 & 2:
 * - Per-account cumulative shortfall alerts (`accountShortfalls` where `shortfallMinor > 0`)
 * - `reservedByAccountCurrency` for every account with overdue/window mandatory bills
 * - `familyRealInvestableBaseMinor` / `personalRealInvestableBaseMinor`（个人可投现金：全口径流动可用现金扣除窗口必付预留，最低为 0）
 */
export function computeCashMetricsAndShortfalls(input: CashMetricsInput): CashMetricsSummary {
  const schedules = computeAccountCashSchedules(input)
  const reservedByAccountCurrency: Record<string, number> = {}
  const accountShortfalls: AccountShortfallItem[] = []
  const missingFxSet = new Set<CurrencyCode>()
  const missingObligationFxSet = new Set<CurrencyCode>()

  let totalMandatoryReservedBaseBigInt = 0n
  for (const sched of schedules) {
    const key = `${sched.accountId}:${sched.currency}`
    reservedByAccountCurrency[key] = sched.totalDueMinor
    const converted = tryConvertToBaseMinor(
      sched.totalDueMinor,
      sched.currency,
      input.baseCurrency,
      input.fxRates,
      missingFxSet
    )
    if (converted !== null) {
      totalMandatoryReservedBaseBigInt += BigInt(converted)
    } else if (sched.totalDueMinor > 0) {
      missingObligationFxSet.add(sched.currency)
    }
    if (sched.shortfallMinor > 0) {
      accountShortfalls.push(sched)
    }
  }

  let totalLiquidAvailableBaseBigInt = 0n
  for (const bal of input.cashBalances) {
    if (!bal.isLiquidCash) continue
    const converted = tryConvertToBaseMinor(
      bal.availableMinor,
      bal.currency,
      input.baseCurrency,
      input.fxRates,
      missingFxSet
    )
    if (converted !== null) {
      totalLiquidAvailableBaseBigInt += BigInt(converted)
    }
  }

  const rawInvestable = totalLiquidAvailableBaseBigInt - totalMandatoryReservedBaseBigInt
  const familyRealInvestableBaseMinor =
    rawInvestable > 0n ? toSafeNumber(rawInvestable, 'familyRealInvestableBaseMinor') : 0
  const totalMandatoryReservedBaseMinor = toSafeNumber(
    totalMandatoryReservedBaseBigInt,
    'totalMandatoryReservedBaseMinor'
  )
  const missingFxCurrencies = Array.from(missingFxSet).sort()
  const missingObligationFxCurrencies = Array.from(missingObligationFxSet).sort()
  const obligationFxComplete = missingObligationFxCurrencies.length === 0

  return {
    familyRealInvestableBaseMinor,
    personalRealInvestableBaseMinor: obligationFxComplete ? familyRealInvestableBaseMinor : null,
    totalMandatoryReservedBaseMinor,
    mandatoryReservedBaseMinorNullable: obligationFxComplete ? totalMandatoryReservedBaseMinor : null,
    obligationFxComplete,
    ...(missingObligationFxCurrencies.length > 0 ? { missingObligationFxCurrencies } : {}),
    accountShortfalls,
    reservedByAccountCurrency,
    ...(missingFxCurrencies.length > 0 ? { missingFxCurrencies } : {})
  }
}

export interface PortfolioDeployableCashMetrics {
  totalPortfolioCashBaseMinor: number
  availablePortfolioCashBaseMinor: number
  reservedPortfolioBillsBaseMinor: number
  shortfallPortfolioBillsBaseMinor: number
  deployableCashBaseMinor: number
}

/**
 * Computes Spec §4.3 Cash Metric 3: Rebalance Deployable Cash strictly for investment-scoped
 * accounts in the selected group, built from the UNION of cash-balance accounts AND reserved
 * obligation accounts so a zero-cash account with a due bill is NEVER dropped (Invariant:).
 */
export function computePortfolioDeployableCashBaseMinor(
  cashBalances: ReadonlyArray<CashAccountBalance>,
  reservedByAccountCurrency: Readonly<Record<string, number>>,
  groupScopeKey: string,
  fxRates: Readonly<Record<string, number>>,
  baseCurrency: CurrencyCode,
  accounts?: ReadonlyArray<Pick<AccountRecord, 'id' | 'groupId' | 'includeInInvestment'>>
): PortfolioDeployableCashMetrics {
  const accountById = new Map<string, Pick<AccountRecord, 'id' | 'groupId' | 'includeInInvestment'>>()
  for (const a of accounts ?? []) {
    accountById.set(a.id, a)
  }

  const balanceByKey = new Map<string, CashAccountBalance>()
  for (const bal of cashBalances) {
    balanceByKey.set(`${bal.accountId}:${bal.currency}`, bal)
  }

  // Union of all (accountId:currency) keys present in either cashBalances OR reservedByAccountCurrency
  const allKeys = new Set<string>([
    ...balanceByKey.keys(),
    ...Object.keys(reservedByAccountCurrency)
  ])

  let totalCash = 0n
  let availableCash = 0n
  let reservedBills = 0n
  let shortfallBills = 0n
  let deployable = 0n

  for (const key of allKeys) {
    const bal = balanceByKey.get(key)
    const sepIdx = key.lastIndexOf(':')
    if (sepIdx <= 0) continue
    const accountId = key.slice(0, sepIdx)
    const currency = key.slice(sepIdx + 1) as CurrencyCode

    if (bal) {
      if (!bal.includeInInvestment) continue
      if (groupScopeKey !== ALL_GROUP_SCOPE_KEY && bal.groupId !== groupScopeKey) continue
    } else {
      const acct = accountById.get(accountId)
      if (acct) {
        if (!acct.includeInInvestment) continue
        if (groupScopeKey !== ALL_GROUP_SCOPE_KEY && acct.groupId !== groupScopeKey) continue
      } else if (accounts !== undefined || groupScopeKey !== ALL_GROUP_SCOPE_KEY) {
        // When accounts catalog was explicitly provided and does not list this account, or scoped to a specific group
        continue
      }
    }

    // R2 #23: Preserve signed account balances (NEVER clamp negative cash balances to 0!)
    const acctTotal = bal ? bal.totalMinor : 0
    const acctAvailable = bal ? bal.availableMinor : 0
    const acctReserved = Math.max(0, reservedByAccountCurrency[key] ?? 0)
    const acctDeployable = acctAvailable > acctReserved ? acctAvailable - acctReserved : 0
    const acctShortfall =
      acctReserved > 0 && acctReserved > acctAvailable ? acctReserved - acctAvailable : 0

    totalCash += BigInt(convertToBaseMinorStrict(acctTotal, currency, baseCurrency, fxRates))
    availableCash += BigInt(convertToBaseMinorStrict(acctAvailable, currency, baseCurrency, fxRates))
    reservedBills += BigInt(convertToBaseMinorStrict(acctReserved, currency, baseCurrency, fxRates))
    shortfallBills += BigInt(convertToBaseMinorStrict(acctShortfall, currency, baseCurrency, fxRates))
    deployable += BigInt(convertToBaseMinorStrict(acctDeployable, currency, baseCurrency, fxRates))
  }

  // Net portfolio deployable cash cannot exceed either per-account deployable sum OR signed net available cash minus reserves
  const netAvailableAfterReserves = availableCash - reservedBills
  const cappedDeployable =
    netAvailableAfterReserves <= 0n
      ? 0n
      : deployable < netAvailableAfterReserves
        ? deployable
        : netAvailableAfterReserves

  return {
    totalPortfolioCashBaseMinor: toSafeNumber(totalCash, 'totalPortfolioCashBaseMinor'),
    availablePortfolioCashBaseMinor: toSafeNumber(availableCash, 'availablePortfolioCashBaseMinor'),
    reservedPortfolioBillsBaseMinor: toSafeNumber(reservedBills, 'reservedPortfolioBillsBaseMinor'),
    shortfallPortfolioBillsBaseMinor: toSafeNumber(shortfallBills, 'shortfallPortfolioBillsBaseMinor'),
    deployableCashBaseMinor: toSafeNumber(cappedDeployable, 'deployableCashBaseMinor')
  }
}

export type AutoDebitCheckStatus =
  | 'projected_covered'
  | 'projected_shortfall'
  | 'pending_verification'
  | 'overdue_unverified'

/**
 * Spec §4.3 auto-debit reality boundary: never silently writes off; before due date reports
 * projected coverage/shortfall, on due date enters pending_verification for 1-click user confirmation.
 */
export function computeAutoDebitCheckStatus(
  dueDate: string,
  asOfDate: string,
  accountShortfallMinor: number
): AutoDebitCheckStatus {
  if (dueDate < asOfDate) return 'overdue_unverified'
  if (dueDate === asOfDate) return 'pending_verification'
  return accountShortfallMinor > 0 ? 'projected_shortfall' : 'projected_covered'
}
