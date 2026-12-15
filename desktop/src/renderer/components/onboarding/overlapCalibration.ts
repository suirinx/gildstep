// Deterministic Opening Holdings Snapshot Overlap Calibration Engine (Review Focus #4).
// Detects when a backfilled historical transaction (`businessDate <= as_of_date`) overlaps with
// an opening holdings snapshot so shares and cost basis are calibrated accurately instead of double-counted.

export interface OpeningSnapshotLike {
  asOfDate: string // YYYY-MM-DD
  quantityScaled: number // QTY_SCALE = 1e8
  costBasisMinor: number | null // minor units
}

export interface BackfillTradeLike {
  eventType: 'BUY' | 'SELL' | 'OPENING_POSITION' | 'TRANSFER_EXTERNAL' | 'DRIP' | string
  businessDate: string // YYYY-MM-DD
  quantityScaled: number // positive scaled quantity
  grossAmountMinor: number // positive minor amount
}

export interface OpeningSnapshotOverlapResult {
  hasOverlap: boolean
  requiresExplicitCalibration: boolean
  overlapReason: 'on_or_before_as_of_date' | 'after_as_of_date' | 'non_position_event'
  openingAsOfDate: string
  backfillBusinessDate: string
  naiveDoubleCountedQtyScaled: number
  calibratedOpeningQtyScaled: number
  finalCombinedQtyScaled: number
  deltaQtyScaled: number
  calibratedOpeningCostMinor: number | null
  deltaCostMinor: number | null
  exceedsOpeningQuantity: boolean
}

const INCREASING_POSITION_TYPES = new Set([
  'BUY',
  'OPENING_POSITION',
  'TRANSFER_EXTERNAL',
  'DRIP'
])

export function detectOpeningSnapshotOverlap(input: {
  openingSnapshot: OpeningSnapshotLike
  backfillTrade: BackfillTradeLike
}): OpeningSnapshotOverlapResult {
  const { openingSnapshot, backfillTrade } = input
  const openingQty = Math.max(0, Math.trunc(openingSnapshot.quantityScaled))
  const tradeQty = Math.max(0, Math.trunc(backfillTrade.quantityScaled))
  const openingCost =
    openingSnapshot.costBasisMinor !== null && Number.isFinite(openingSnapshot.costBasisMinor)
      ? Math.trunc(openingSnapshot.costBasisMinor)
      : null
  const tradeCost = Math.max(0, Math.trunc(backfillTrade.grossAmountMinor))

  const isBuyLike = INCREASING_POSITION_TYPES.has(backfillTrade.eventType)
  const isSellLike = backfillTrade.eventType === 'SELL'

  if (!isBuyLike && !isSellLike) {
    return {
      hasOverlap: false,
      requiresExplicitCalibration: false,
      overlapReason: 'non_position_event',
      openingAsOfDate: openingSnapshot.asOfDate,
      backfillBusinessDate: backfillTrade.businessDate,
      naiveDoubleCountedQtyScaled: openingQty,
      calibratedOpeningQtyScaled: openingQty,
      finalCombinedQtyScaled: openingQty,
      deltaQtyScaled: 0,
      calibratedOpeningCostMinor: openingCost,
      deltaCostMinor: null,
      exceedsOpeningQuantity: false
    }
  }

  // Strictly after `as_of_date` -> post-snapshot activity, zero overlap!
  if (backfillTrade.businessDate > openingSnapshot.asOfDate) {
    const signedQty = isBuyLike ? tradeQty : -tradeQty
    return {
      hasOverlap: false,
      requiresExplicitCalibration: false,
      overlapReason: 'after_as_of_date',
      openingAsOfDate: openingSnapshot.asOfDate,
      backfillBusinessDate: backfillTrade.businessDate,
      naiveDoubleCountedQtyScaled: openingQty + signedQty,
      calibratedOpeningQtyScaled: openingQty,
      finalCombinedQtyScaled: openingQty + signedQty,
      deltaQtyScaled: 0,
      calibratedOpeningCostMinor: openingCost,
      deltaCostMinor: null,
      exceedsOpeningQuantity: false
    }
  }

  // On or before `as_of_date` -> overlaps with opening snapshot!
  // For BUY on/before as_of_date: those shares are ALREADY reflected inside `openingQty`, so naive addition
  // would double-count (`openingQty + tradeQty`). Calibrating reduces the opening baseline by `tradeQty`
  // so `calibratedOpeningQty + tradeQty === openingQty`!
  // For SELL on/before as_of_date: those shares were ALREADY sold before `as_of_date`, so opening baseline
  // must increase by `tradeQty` prior to the historical sell so post-sell quantity matches `openingQty`.
  const signedDelta = isBuyLike ? -tradeQty : tradeQty
  const naiveQty = isBuyLike ? openingQty + tradeQty : openingQty - tradeQty
  const rawCalibratedOpening = openingQty + signedDelta
  const exceedsOpeningQuantity = rawCalibratedOpening < 0
  const calibratedOpeningQty = Math.max(0, rawCalibratedOpening)
  const finalCombinedQty = isBuyLike
    ? calibratedOpeningQty + tradeQty
    : Math.max(0, calibratedOpeningQty - tradeQty)

  let calibratedOpeningCost: number | null = null
  let deltaCost: number | null = null
  if (openingCost !== null) {
    deltaCost = isBuyLike ? -tradeCost : tradeCost
    calibratedOpeningCost = Math.max(0, openingCost + deltaCost)
  }

  return {
    hasOverlap: true,
    requiresExplicitCalibration: true,
    overlapReason: 'on_or_before_as_of_date',
    openingAsOfDate: openingSnapshot.asOfDate,
    backfillBusinessDate: backfillTrade.businessDate,
    naiveDoubleCountedQtyScaled: naiveQty,
    calibratedOpeningQtyScaled: calibratedOpeningQty,
    finalCombinedQtyScaled: finalCombinedQty,
    deltaQtyScaled: signedDelta,
    calibratedOpeningCostMinor: calibratedOpeningCost,
    deltaCostMinor: deltaCost,
    exceedsOpeningQuantity
  }
}

/**
 * Plain-language XIRR eligibility guard (Spec §4.3):
 * When an account uses `holdings_snapshot` or `balance_only` tracking mode (or cash flow history is incomplete),
 * XIRR/MWR MUST be hidden with a plain-language explanation rather than displaying misleading returns.
 */
export function evaluateXirrDisplayEligibility(input: {
  trackingModes: ReadonlyArray<'balance_only' | 'holdings_snapshot' | 'transactions_full'>
  hasIncompleteCashFlows?: boolean
}): {
  showXirr: boolean
  reasonCode: 'eligible' | 'snapshot_tracking_mode' | 'incomplete_cashflows'
} {
  if (input.hasIncompleteCashFlows) {
    return { showXirr: false, reasonCode: 'incomplete_cashflows' }
  }
  if (
    input.trackingModes.length > 0 &&
    input.trackingModes.some((m) => m === 'holdings_snapshot' || m === 'balance_only')
  ) {
    return { showXirr: false, reasonCode: 'snapshot_tracking_mode' }
  }
  return { showXirr: true, reasonCode: 'eligible' }
}
