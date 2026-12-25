// Pure deterministic Month-End Reconciliation Lock engine (v0.7).
// Zero Electron, DOM, SQLite, or Node-FS dependencies.

import { getAppLocale, tShared } from '../i18n/core'
import type {
  LedgerEventRecord,
  LedgerEventType,
  ReconciliationDiffCategory,
  ReconciliationDiffComputation,
  ReconciliationDiffItem,
  ReconciliationLockRecord,
  ReconciliationStatusResult,
  RetroEditWarning,
  ViewScope
} from '../types/domain'
import { RECONCILIATION_DIFF_CATEGORIES } from '../types/domain'
import { toSafeNumber } from './money'

export const RECONCILIATION_DIFF_CATEGORY_LABELS: Record<ReconciliationDiffCategory, string> = {
  get in_transit_fund() { return tShared(getAppLocale(), 'ledger:reconcileTransit') },
  get frozen_cash() { return tShared(getAppLocale(), 'ledger:reconcileFrozen') },
  get fx_drift() { return tShared(getAppLocale(), 'ledger:reconcileFx') },
  get unrecorded_delta() { return tShared(getAppLocale(), 'ledger:reconcileUnrecorded') },
  get fee_or_tax() { return tShared(getAppLocale(), 'ledger:reconcileFees') },
  get other() { return tShared(getAppLocale(), 'ledger:reconcileOther') }
}

const CRITICAL_RETRO_EVENT_TYPES = new Set<LedgerEventType>([
  'BUY',
  'SELL',
  'DEPOSIT',
  'WITHDRAW',
  'CONTRIBUTION',
  'REDEMPTION',
  'REPAYMENT',
  'CALIBRATION',
  'REVERSAL',
  'TRANSFER_EXTERNAL',
  'OPENING_POSITION',
  'LEGACY_MATCHED',
  'SPLIT',
  'FUND_SUBSCRIBE_CONFIRM'
])

function toTimestampMs(iso: string): number {
  const parsed = Date.parse(iso)
  return Number.isFinite(parsed) ? parsed : Number.NaN
}

function isTimestampStrictlyAfter(candidateIso: string, baselineIso: string): boolean {
  const cMs = toTimestampMs(candidateIso)
  const bMs = toTimestampMs(baselineIso)
  if (!Number.isNaN(cMs) && !Number.isNaN(bMs)) {
    return cMs > bMs
  }
  return candidateIso > baselineIso
}

function compareLocksDesc(a: ReconciliationLockRecord, b: ReconciliationLockRecord): number {
  if (a.lockedThroughDate !== b.lockedThroughDate) {
    return b.lockedThroughDate.localeCompare(a.lockedThroughDate)
  }
  const aMs = toTimestampMs(a.lockedAt)
  const bMs = toTimestampMs(b.lockedAt)
  if (!Number.isNaN(aMs) && !Number.isNaN(bMs) && aMs !== bMs) {
    return bMs - aMs
  }
  return b.lockedAt.localeCompare(a.lockedAt)
}

/**
 * Computes exact integer reconciliation diff and category breakdown between
 * ledger-expected net worth and observed statement net worth.
 */
export function computeReconciliationDiff(input: {
  expectedNetWorthBaseMinor: number
  observedNetWorthBaseMinor: number
  diffItems?: ReconciliationDiffItem[]
}): ReconciliationDiffComputation {
  const expectedBig = BigInt(Math.trunc(input.expectedNetWorthBaseMinor))
  const observedBig = BigInt(Math.trunc(input.observedNetWorthBaseMinor))
  const diffBig = observedBig - expectedBig

  const byCategoryBig: Record<ReconciliationDiffCategory, bigint> = {
    in_transit_fund: 0n,
    frozen_cash: 0n,
    fx_drift: 0n,
    unrecorded_delta: 0n,
    fee_or_tax: 0n,
    other: 0n
  }

  let explainedBig = 0n
  for (const item of input.diffItems ?? []) {
    const amtBig = BigInt(Math.trunc(item.amountBaseMinor))
    explainedBig += amtBig
    const cat: ReconciliationDiffCategory = RECONCILIATION_DIFF_CATEGORIES.includes(item.category)
      ? item.category
      : 'other'
    byCategoryBig[cat] += amtBig
  }

  const unexplainedBig = diffBig - explainedBig

  const byCategory = {} as Record<ReconciliationDiffCategory, number>
  for (const cat of RECONCILIATION_DIFF_CATEGORIES) {
    byCategory[cat] = toSafeNumber(byCategoryBig[cat], `reconciliation.byCategory.${cat}`)
  }

  return {
    expectedNetWorthBaseMinor: toSafeNumber(expectedBig, 'reconciliation.expectedNetWorthBaseMinor'),
    observedNetWorthBaseMinor: toSafeNumber(observedBig, 'reconciliation.observedNetWorthBaseMinor'),
    diffBaseMinor: toSafeNumber(diffBig, 'reconciliation.diffBaseMinor'),
    explainedBaseMinor: toSafeNumber(explainedBig, 'reconciliation.explainedBaseMinor'),
    unexplainedBaseMinor: toSafeNumber(unexplainedBig, 'reconciliation.unexplainedBaseMinor'),
    isBalanced: unexplainedBig === 0n,
    byCategory
  }
}

export type ReconciliationEventSample = Pick<
  LedgerEventRecord,
  'id' | 'eventType' | 'eventDate' | 'createdAt'
> & {
  updatedAt?: string | null
}

/**
 * Detects ledger events created or modified AFTER a reconciliation lock was sealed
 * that retroactively target `eventDate <= lockedThroughDate`.
 *
 * If a newer lock covering that `eventDate` was sealed AFTER the event's modification timestamp,
 * the edit is considered re-reconciled and no longer raises a warning.
 */
export function detectRetroEditWarnings(input: {
  locks: ReconciliationLockRecord[]
  events: ReconciliationEventSample[]
}): RetroEditWarning[] {
  if (input.locks.length === 0 || input.events.length === 0) {
    return []
  }

  const warnings: RetroEditWarning[] = []

  for (const event of input.events) {
    const coveringLocks = input.locks.filter((lock) => event.eventDate <= lock.lockedThroughDate)
    if (coveringLocks.length === 0) continue

    // Find the most recently sealed lock that covers this event's economic date.
    let latestCoveringLock = coveringLocks[0]
    for (let i = 1; i < coveringLocks.length; i++) {
      const candidate = coveringLocks[i]
      if (isTimestampStrictlyAfter(candidate.lockedAt, latestCoveringLock.lockedAt)) {
        latestCoveringLock = candidate
      } else if (
        candidate.lockedAt === latestCoveringLock.lockedAt &&
        candidate.lockedThroughDate > latestCoveringLock.lockedThroughDate
      ) {
        latestCoveringLock = candidate
      }
    }

    const effectiveTs =
      event.updatedAt && isTimestampStrictlyAfter(event.updatedAt, event.createdAt)
        ? event.updatedAt
        : event.createdAt

    if (isTimestampStrictlyAfter(effectiveTs, latestCoveringLock.lockedAt)) {
      const severity = CRITICAL_RETRO_EVENT_TYPES.has(event.eventType) ? 'critical' : 'warning'
      const actionVerb =
        event.updatedAt && isTimestampStrictlyAfter(event.updatedAt, event.createdAt)
          ? tShared(getAppLocale(), 'ledger:reconcileUpdated')
          : tShared(getAppLocale(), 'ledger:reconcileAdded')
      warnings.push({
        lockId: latestCoveringLock.id,
        lockedThroughDate: latestCoveringLock.lockedThroughDate,
        eventId: event.id,
        eventType: event.eventType,
        eventDate: event.eventDate,
        createdAt: effectiveTs,
        severity,
        reason: tShared(getAppLocale(), 'ledger:reconcileRetro', {
          closedThrough: latestCoveringLock.lockedThroughDate,
          verb: actionVerb,
          type: event.eventType,
          date: event.eventDate
        })
      })
    }
  }

  warnings.sort((a, b) => {
    if (a.severity !== b.severity) {
      return a.severity === 'critical' ? -1 : 1
    }
    if (a.eventDate !== b.eventDate) {
      return b.eventDate.localeCompare(a.eventDate)
    }
    return b.createdAt.localeCompare(a.createdAt)
  })

  return warnings
}

/**
 * Formats a `Date` as a local calendar `YYYY-MM-DD` string (or in an explicit IANA `timeZone`).
 * Avoids the UTC `.toISOString().slice(0, 10)` shift on early-morning month boundaries in UTC+ zones.
 */
export function formatLocalCalendarDate(date: Date = new Date(), timeZone?: string): string {
  if (timeZone) {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).formatToParts(date)
    const year = parts.find((p) => p.type === 'year')?.value
    const month = parts.find((p) => p.type === 'month')?.value
    const day = parts.find((p) => p.type === 'day')?.value
    if (year && month && day) {
      return `${year}-${month}-${day}`
    }
  }
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

/**
 * Resolves the default reconciliation lock-through date (last day of previous calendar month)
 * using the user's local calendar date rather than UTC.
 */
export function resolveDefaultReconciliationLockDate(
  now: Date = new Date(),
  timeZone?: string
): string {
  const localToday = formatLocalCalendarDate(now, timeZone)
  return getPreviousMonthEndDate(localToday) ?? localToday
}

/**
 * Computes the last calendar day of the previous month relative to `asOfDate` (YYYY-MM-DD).
 */
export function getPreviousMonthEndDate(asOfDate: string): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(asOfDate)
  if (!match) return null
  const year = Number.parseInt(match[1], 10)
  const month = Number.parseInt(match[2], 10)
  // Day 0 of current month (1-indexed) in UTC is the last day of previous month
  const prevEnd = new Date(Date.UTC(year, month - 1, 0))
  const y = prevEnd.getUTCFullYear()
  const m = String(prevEnd.getUTCMonth() + 1).padStart(2, '0')
  const d = String(prevEnd.getUTCDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

/**
 * Builds the aggregated reconciliation status for a scope/group.
 */
export function buildReconciliationStatus(input: {
  scope: ViewScope
  groupScopeKey: string
  locks: ReconciliationLockRecord[]
  events: ReconciliationEventSample[]
  asOfDate: string
  expectedNetWorthBaseMinorForDate?: number | null
  expectedByAccountForDate?: Record<string, number>
}): ReconciliationStatusResult {
  const scopedLocks = input.locks
    .filter((l) => l.scope === input.scope && l.groupScopeKey === input.groupScopeKey)
    .slice()
    .sort(compareLocksDesc)

  const latestLock = scopedLocks[0] ?? null
  const retroEditWarnings = detectRetroEditWarnings({
    locks: scopedLocks,
    events: input.events
  })

  const prevMonthEnd = getPreviousMonthEndDate(input.asOfDate)
  const isLockedThroughLatest = Boolean(
    latestLock && prevMonthEnd && latestLock.lockedThroughDate >= prevMonthEnd
  )
  const recommendedNextLockDate = isLockedThroughLatest ? null : prevMonthEnd

  return {
    scope: input.scope,
    groupScopeKey: input.groupScopeKey,
    asOfDate: input.asOfDate,
    latestLock,
    allLocks: scopedLocks,
    retroEditWarnings,
    hasRetroEdits: retroEditWarnings.length > 0,
    isLockedThroughLatest,
    recommendedNextLockDate,
    expectedNetWorthBaseMinorForDate: input.expectedNetWorthBaseMinorForDate ?? null,
    expectedByAccountForDate: input.expectedByAccountForDate ?? {}
  }
}
