// Pure deterministic clock-free intraday operation total order, opening holdings snapshot
// overlap calibration detector, and XIRR availability policy for Gildstep v1.0.0.
// Zero Electron, DOM, SQLite, or Node-FS dependencies.

import type { AccountTrackingMode } from '../types/domain'

export const OP_PRIORITY_RANK: Readonly<Record<string, number>> = {
  CORPORATE_ACTION: 10,
  SPLIT: 10,
  OPENING_SNAPSHOT: 20,
  OPENING_POSITION: 20,
  LEGACY_MATCHED: 20,
  TRANSFER_EXTERNAL: 20,
  DEPOSIT: 20,
  BUY: 20,
  CONTRIBUTION: 20,
  FUND_SUBSCRIBE_PENDING: 20,
  FUND_SUBSCRIBE_CONFIRM: 20,
  TRANSFER_INTERNAL: 20,
  DIVIDEND: 30,
  INTEREST: 30,
  DRIP: 30,
  DIVIDEND_TAX_ADJUSTMENT: 30,
  SELL: 40,
  WITHDRAW: 40,
  REDEMPTION: 40,
  REPAYMENT: 40,
  FEE: 50,
  ADJUSTMENT: 50,
  VALUATION: 50,
  CALIBRATION: 50,
  REVERSAL: 50
}

export interface CanonicalIntradayOperation {
  operationId: string
  actorId: string
  actorEpoch: number
  actorSequence: number
  dependencies?: Readonly<Record<string, number>>
  businessDate: string // YYYY-MM-DD
  intradaySequence?: number | null
  opType: string
  operationHash: string
  recordedAtUtc?: string
}

export function getOpPriorityRank(opType: string): number {
  return OP_PRIORITY_RANK[opType] ?? 99
}

/**
 * Clock-free strict weak ordering comparator for operations without a causal edge:
 *   1. businessDate ASC (YYYY-MM-DD)
 *   2. Explicit user intradaySequence ASC (any non-null precedes null)
 *   3. Deterministic financial opType priority rank
 *   4. Final clock-free tie-breaker: operationHash ASC (lowercase 64-char SHA-256 hex)
 *
 * Strictly independent of recordedAtUtc, HLC, UUIDv7 wall clock, and network arrival order.
 */
export function compareIntradayOperations(
  a: CanonicalIntradayOperation,
  b: CanonicalIntradayOperation
): number {
  if (a.businessDate !== b.businessDate) {
    return a.businessDate < b.businessDate ? -1 : 1
  }
  const aHasSeq = typeof a.intradaySequence === 'number' && Number.isSafeInteger(a.intradaySequence)
  const bHasSeq = typeof b.intradaySequence === 'number' && Number.isSafeInteger(b.intradaySequence)
  if (aHasSeq && bHasSeq && a.intradaySequence !== b.intradaySequence) {
    return a.intradaySequence! - b.intradaySequence!
  }
  if (aHasSeq !== bHasSeq) {
    return aHasSeq ? -1 : 1
  }
  const rankA = getOpPriorityRank(a.opType)
  const rankB = getOpPriorityRank(b.opType)
  if (rankA !== rankB) {
    return rankA - rankB
  }
  if (a.operationHash === b.operationHash) {
    if (a.operationId === b.operationId) return 0
    return a.operationId < b.operationId ? -1 : 1
  }
  return a.operationHash < b.operationHash ? -1 : 1
}

/**
 * Sorts operations deterministically across business dates:
 * - Groups by businessDate ASC;
 * - Within each businessDate, runs Kahn topological sort respecting causal dependencies
 *   (`dependencies["${actorId}:${actorEpoch}"] >= actorSequence` and same-actor sequence order),
 *   breaking all concurrent ties via `compareIntradayOperations`.
 *
 * Guarantees identical ordering on Desktop & Android regardless of arrival order or skewed clocks.
 */
export function sortOperationsDeterministically<T extends CanonicalIntradayOperation>(
  ops: readonly T[]
): T[] {
  if (ops.length <= 1) return [...ops]

  const byDate = new Map<string, T[]>()
  for (const op of ops) {
    const bucket = byDate.get(op.businessDate)
    if (bucket) bucket.push(op)
    else byDate.set(op.businessDate, [op])
  }

  const sortedDates = [...byDate.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  const result: T[] = []

  for (const date of sortedDates) {
    const dayOps = byDate.get(date)!
    if (dayOps.length === 1) {
      result.push(dayOps[0])
      continue
    }

    const byId = new Map<string, T>()
    const inDegree = new Map<string, number>()
    const adj = new Map<string, string[]>()
    for (const op of dayOps) {
      byId.set(op.operationId, op)
      inDegree.set(op.operationId, 0)
      adj.set(op.operationId, [])
    }

    for (const b of dayOps) {
      const deps = b.dependencies ?? {}
      for (const a of dayOps) {
        if (a.operationId === b.operationId) continue
        const actorKey = `${a.actorId}:${a.actorEpoch}`
        const depSeq = deps[actorKey]
        const causallyBefore =
          (typeof depSeq === 'number' && depSeq >= a.actorSequence) ||
          (a.actorId === b.actorId &&
            a.actorEpoch === b.actorEpoch &&
            a.actorSequence < b.actorSequence)
        if (causallyBefore) {
          adj.get(a.operationId)!.push(b.operationId)
          inDegree.set(b.operationId, inDegree.get(b.operationId)! + 1)
        }
      }
    }

    const ready: T[] = []
    for (const [id, deg] of inDegree.entries()) {
      if (deg === 0) ready.push(byId.get(id)!)
    }

    const dayOrdered: T[] = []
    while (ready.length > 0) {
      ready.sort(compareIntradayOperations)
      const next = ready.shift()!
      dayOrdered.push(next)
      for (const childId of adj.get(next.operationId)!) {
        const nextDeg = inDegree.get(childId)! - 1
        inDegree.set(childId, nextDeg)
        if (nextDeg === 0) {
          ready.push(byId.get(childId)!)
        }
      }
    }

    // Defensive fallback if malformed cyclic dependencies ever appear: sort remaining by compareIntradayOperations
    if (dayOrdered.length < dayOps.length) {
      const seen = new Set(dayOrdered.map((o) => o.operationId))
      const remaining = dayOps.filter((o) => !seen.has(o.operationId)).sort(compareIntradayOperations)
      dayOrdered.push(...remaining)
    }

    result.push(...dayOrdered)
  }

  return result
}

// ---------------------------------------------------------------------------
// Opening Holdings Snapshot Overlap Calibration Detector (Review Focus #4)
// ---------------------------------------------------------------------------

export interface OpeningSnapshotBaseline {
  accountId: string
  instrumentKey: string
  asOfDate: string // YYYY-MM-DD
  quantityScaled: number
  costBasisMinor: number
  currency: string
}

export interface CandidateBackfillTrade {
  opType: 'BUY' | 'SELL' | 'OPENING_POSITION' | 'TRANSFER_EXTERNAL'
  businessDate: string // YYYY-MM-DD
  quantityScaled: number
  grossAmountMinor: number
  feeMinor?: number
  taxMinor?: number
  currency: string
}

export interface OpeningSnapshotOverlapPreview {
  overlapDetected: boolean
  exceedsSnapshotQty?: boolean
  snapshotQtyBeforeScaled: number
  backfilledNetQtyDeltaScaled: number
  naiveDoubleCountQtyScaled?: number
  calibratedResidualOpeningQtyScaled?: number | null
  calibratedResidualOpeningCostMinor?: number | null
  resultingAsOfQtyIfIncludedInSnapshotScaled?: number
  resultingAsOfCostIfIncludedInSnapshotMinor?: number
  excessQtyScaled?: number
  recommendedAction?: 'CALIBRATE_OPENING_SNAPSHOT' | 'RECONCILE_MISSING_SELL_OR_UPDATE_SNAPSHOT'
  resultingQtyAfterTradeScaled?: number
  resultingCostAfterTradeMinor?: number
}

/**
 * Detects whether a newly entered or backfilled trade on/before an existing opening
 * `holdings_snapshot.as_of_date` overlaps with that snapshot, computing exact calibration
 * deltas so shares are NEVER silently double-counted.
 */
export function detectOpeningSnapshotOverlap(
  snapshot: OpeningSnapshotBaseline,
  trade: CandidateBackfillTrade
): OpeningSnapshotOverlapPreview {
  const signedQtyBig =
    trade.opType === 'SELL' ? -BigInt(trade.quantityScaled) : BigInt(trade.quantityScaled)
  const tradeTotalCostBig =
    BigInt(trade.grossAmountMinor) + BigInt(trade.feeMinor ?? 0) + BigInt(trade.taxMinor ?? 0)
  const snapQtyBig = BigInt(snapshot.quantityScaled)
  const snapCostBig = BigInt(snapshot.costBasisMinor)

  // Strictly after snapshot baseline date -> normal post-opening trade, zero overlap
  if (trade.businessDate > snapshot.asOfDate) {
    return {
      overlapDetected: false,
      snapshotQtyBeforeScaled: snapshot.quantityScaled,
      backfilledNetQtyDeltaScaled: Number(signedQtyBig),
      resultingQtyAfterTradeScaled: Number(snapQtyBig + signedQtyBig),
      resultingCostAfterTradeMinor:
        trade.opType === 'SELL'
          ? snapshot.costBasisMinor
          : Number(snapCostBig + tradeTotalCostBig)
    }
  }

  // On or before as_of_date -> overlap detected!
  if (signedQtyBig > snapQtyBig) {
    return {
      overlapDetected: true,
      exceedsSnapshotQty: true,
      snapshotQtyBeforeScaled: snapshot.quantityScaled,
      backfilledNetQtyDeltaScaled: Number(signedQtyBig),
      excessQtyScaled: Number(signedQtyBig - snapQtyBig),
      calibratedResidualOpeningQtyScaled: null,
      calibratedResidualOpeningCostMinor: null,
      recommendedAction: 'RECONCILE_MISSING_SELL_OR_UPDATE_SNAPSHOT'
    }
  }

  const residualQty = snapQtyBig - signedQtyBig
  const residualCost = snapCostBig - tradeTotalCostBig
  return {
    overlapDetected: true,
    exceedsSnapshotQty: false,
    snapshotQtyBeforeScaled: snapshot.quantityScaled,
    backfilledNetQtyDeltaScaled: Number(signedQtyBig),
    naiveDoubleCountQtyScaled: Number(snapQtyBig + signedQtyBig),
    calibratedResidualOpeningQtyScaled: Number(residualQty),
    calibratedResidualOpeningCostMinor: Number(residualCost >= 0n ? residualCost : 0n),
    resultingAsOfQtyIfIncludedInSnapshotScaled: snapshot.quantityScaled,
    resultingAsOfCostIfIncludedInSnapshotMinor: snapshot.costBasisMinor,
    recommendedAction: 'CALIBRATE_OPENING_SNAPSHOT'
  }
}

// ---------------------------------------------------------------------------
// XIRR Honesty Policy under Incomplete Snapshot History (Spec §4.3)
// ---------------------------------------------------------------------------

export interface XirrAvailabilityInput {
  accountTrackingMode: AccountTrackingMode
  hasCompleteExternalCashflowHistory: boolean
}

export interface XirrAvailabilityResult {
  available: boolean
  reasonCode: 'OK' | 'INCOMPLETE_CASHFLOW_HISTORY' | 'BALANCE_ONLY_MODE'
}

export function computeXirrAvailability(input: XirrAvailabilityInput): XirrAvailabilityResult {
  if (input.accountTrackingMode === 'balance_only') {
    return { available: false, reasonCode: 'BALANCE_ONLY_MODE' }
  }
  if (!input.hasCompleteExternalCashflowHistory) {
    return { available: false, reasonCode: 'INCOMPLETE_CASHFLOW_HISTORY' }
  }
  return { available: true, reasonCode: 'OK' }
}
