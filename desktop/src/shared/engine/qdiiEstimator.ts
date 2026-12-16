// Pure deterministic QDII & CN OTC Fund Multi-Session Reference Estimator (C01)
// and Estimate-vs-Official NAV Deviation Tracker (C07) for Gildstep v1.0.0.
//
// HARD ISOLATION INVARIANT:
// Every estimate produced here carries `quoteKind: 'reference_estimate'` and `isOfficialNav: false`.
// Reference estimates MUST NEVER overwrite official NAV history, ledger cost basis, TWR, or XIRR.
// Zero Electron, DOM, SQLite, or Node-FS dependencies.

import type { CurrencyCode, Market } from '../types/domain'
import {
  BPS_SCALE,
  BPS_SCALE_BIGINT,
  PRICE_SCALE_BIGINT,
  QTY_SCALE_BIGINT,
  currencyMinorFactor,
  mulDivHalfEven,
  toSafeNumber
} from './money'

export type QdiiEstimateSession =
  | 'pre_market'
  | 'intraday'
  | 'after_hours'
  | 'overnight'
  | 'close_estimate'

export interface QdiiHoldingPriceMoveInput {
  symbol: string
  name?: string
  /** Disclosed portfolio weight in basis points (10000 = 100%, e.g. 850 = 8.50%). */
  weightBps: number
  /** Observed live/session price change in basis points (e.g. +145 = +1.45%, -210 = -2.10%). */
  changeBps: number
  market?: Market
  currency?: CurrencyCode
}

export interface QdiiProxyInput {
  proxySymbol: string
  proxyName?: string
  /** Observed proxy index/ETF session change in basis points. */
  changeBps: number
}

export interface QdiiEstimateInput {
  fundCode: string
  fundName: string
  currency?: CurrencyCode
  /** Previous settled official NAV scaled by PRICE_SCALE (1e6). */
  prevOfficialNavScaled: number
  session: QdiiEstimateSession
  /** Weighted disclosed Top-10 holdings intraday/session percentage changes. */
  holdings?: readonly QdiiHoldingPriceMoveInput[]
  /** Optional benchmark index or tracking ETF proxy used for uncovered sleeve or fallback. */
  proxy?: QdiiProxyInput | null
  /** Optional FX pair label (e.g. 'USD/CNY', 'HKD/CNY'). */
  fxPair?: string | null
  /** Live FX rate change in basis points since previous official NAV valuation point. */
  fxChangeBps?: number
  /** Disclosure report date YYYY-MM-DD (e.g. '2025-12-31'). */
  disclosureDate: string
  /** Beijing time (Asia/Shanghai) display timestamp (e.g. '2026-03-15 14:32 CST'). */
  asOfBeijingTime: string
  /** Optional held fund units scaled by QTY_SCALE (1e8) to compute estimated holding P&L. */
  heldQuantityScaled?: number | null
  /** Optional cost basis in fund currency minor units to compute estimated holding return %. */
  costBasisMinor?: number | null
  /** Optional YTD start official NAV scaled by PRICE_SCALE (1e6). */
  ytdStartNavScaled?: number | null
  /** Whether today's official NAV has already been published. */
  officialNavUpdated?: boolean
}

export interface QdiiReferenceEstimate {
  readonly quoteKind: 'reference_estimate'
  readonly isOfficialNav: false
  fundCode: string
  fundName: string
  currency: CurrencyCode
  session: QdiiEstimateSession
  sessionLabel: string
  sessionLabelZh: string
  sessionLabelEn: string
  prevOfficialNavScaled: number
  estimatedNavScaled: number
  estimatedChangeBps: number
  /** Percentage value (e.g. 1.42 means +1.42%). */
  estimatedChangePct: number
  estimatedPnlMinor: number | null
  holdingReturnBps: number | null
  ytdReturnBps: number | null
  coverageBps: number
  /** Percentage of fund weight covered by disclosed holdings (0..100). */
  coveragePct: number
  usedProxyFallback: boolean
  disclosureDate: string
  fxPair: string | null
  fxChangeBps: number
  asOfBeijingTime: string
  officialNavStatus: 'pending' | 'updated'
}

const SESSION_LABELS: Readonly<
  Record<QdiiEstimateSession, { zh: string; en: string }>
> = {
  pre_market: { zh: '盘前参考估值', en: 'Pre-Market Estimate' },
  intraday: { zh: '盘中参考估值', en: 'Intraday Estimate' },
  after_hours: { zh: '盘后参考估值', en: 'After-Hours Estimate' },
  overnight: { zh: '隔夜参考估值', en: 'Overnight Estimate' },
  close_estimate: { zh: '收盘参考估值', en: 'Close Reference Estimate' }
}

function roundBpsToPct(bps: number): number {
  return Math.round(bps) / 100
}

/**
 * Pure deterministic multi-session reference estimator for QDII and CN OTC funds.
 * Combines weighted disclosed Top-10 holdings changes, optional index/ETF proxy fallback
 * for the uncovered sleeve, and compounded live FX change bps using exact BigInt Half-Even math.
 *
 * Always tags `quoteKind: 'reference_estimate'` and `isOfficialNav: false`.
 */
export function computeQdiiReferenceEstimate(input: QdiiEstimateInput): QdiiReferenceEstimate {
  const currency: CurrencyCode = input.currency ?? 'CNY'
  const prevNavBig = BigInt(Math.max(0, Math.trunc(input.prevOfficialNavScaled)))
  const fxChangeBps = Math.trunc(input.fxChangeBps ?? 0)
  const holdings = input.holdings ?? []

  let weightSumBig = 0n
  let weightedMoveSumBig = 0n
  for (const h of holdings) {
    const w = Math.max(0, Math.trunc(h.weightBps))
    if (w <= 0) continue
    weightSumBig += BigInt(w)
    weightedMoveSumBig += BigInt(w) * BigInt(Math.trunc(h.changeBps))
  }

  const cappedWeightBig = weightSumBig > BPS_SCALE_BIGINT ? BPS_SCALE_BIGINT : weightSumBig
  const coverageBps = toSafeNumber(cappedWeightBig, 'qdii.coverageBps')

  let assetChangeBpsBig = 0n
  let usedProxyFallback = false
  const hasProxy = input.proxy != null && Number.isFinite(input.proxy.changeBps)
  const proxyMoveBig = hasProxy ? BigInt(Math.trunc(input.proxy!.changeBps)) : 0n

  if (weightSumBig > 0n) {
    if (hasProxy && cappedWeightBig < BPS_SCALE_BIGINT) {
      // Blend disclosed holdings on covered weight + proxy index/ETF on uncovered weight
      const uncoveredWeightBig = BPS_SCALE_BIGINT - cappedWeightBig
      const normalizedDisclosedSum =
        weightSumBig > BPS_SCALE_BIGINT
          ? mulDivHalfEven(weightedMoveSumBig, BPS_SCALE_BIGINT, weightSumBig)
          : weightedMoveSumBig
      const blendedNumerator = normalizedDisclosedSum + uncoveredWeightBig * proxyMoveBig
      assetChangeBpsBig = mulDivHalfEven(blendedNumerator, 1n, BPS_SCALE_BIGINT)
      usedProxyFallback = true
    } else {
      // Normalize over disclosed weights when no proxy is supplied (or coverage >= 100%)
      assetChangeBpsBig = mulDivHalfEven(weightedMoveSumBig, 1n, weightSumBig)
    }
  } else if (hasProxy) {
    assetChangeBpsBig = proxyMoveBig
    usedProxyFallback = true
  }

  // Compound asset return and FX return: (1 + r_asset) * (1 + r_fx) - 1
  const fxBig = BigInt(fxChangeBps)
  const totalFactorNumerator = (BPS_SCALE_BIGINT + assetChangeBpsBig) * (BPS_SCALE_BIGINT + fxBig)
  const totalChangeBpsBig =
    mulDivHalfEven(totalFactorNumerator, 1n, BPS_SCALE_BIGINT) - BPS_SCALE_BIGINT
  const estimatedChangeBps = toSafeNumber(totalChangeBpsBig, 'qdii.estimatedChangeBps')

  const estimatedNavBig =
    prevNavBig > 0n
      ? mulDivHalfEven(prevNavBig, BPS_SCALE_BIGINT + totalChangeBpsBig, BPS_SCALE_BIGINT)
      : 0n
  const clampedEstNavBig = estimatedNavBig > 0n ? estimatedNavBig : 0n
  const estimatedNavScaled = toSafeNumber(clampedEstNavBig, 'qdii.estimatedNavScaled')

  // Optional holding P&L and holding return
  let estimatedPnlMinor: number | null = null
  let holdingReturnBps: number | null = null
  if (
    input.heldQuantityScaled != null &&
    Number.isSafeInteger(input.heldQuantityScaled) &&
    input.heldQuantityScaled > 0 &&
    prevNavBig > 0n
  ) {
    const qtyBig = BigInt(input.heldQuantityScaled)
    const minorFactor = BigInt(currencyMinorFactor(currency))
    const prevValueMinorBig = mulDivHalfEven(
      qtyBig * prevNavBig,
      minorFactor,
      QTY_SCALE_BIGINT * PRICE_SCALE_BIGINT
    )
    const estValueMinorBig = mulDivHalfEven(
      qtyBig * clampedEstNavBig,
      minorFactor,
      QTY_SCALE_BIGINT * PRICE_SCALE_BIGINT
    )
    estimatedPnlMinor = toSafeNumber(estValueMinorBig - prevValueMinorBig, 'qdii.estimatedPnlMinor')

    if (
      input.costBasisMinor != null &&
      Number.isSafeInteger(input.costBasisMinor) &&
      input.costBasisMinor > 0
    ) {
      const costBig = BigInt(input.costBasisMinor)
      holdingReturnBps = toSafeNumber(
        mulDivHalfEven(estValueMinorBig - costBig, BPS_SCALE_BIGINT, costBig),
        'qdii.holdingReturnBps'
      )
    }
  }

  let ytdReturnBps: number | null = null
  if (
    input.ytdStartNavScaled != null &&
    Number.isSafeInteger(input.ytdStartNavScaled) &&
    input.ytdStartNavScaled > 0 &&
    clampedEstNavBig > 0n
  ) {
    const ytdStartBig = BigInt(input.ytdStartNavScaled)
    ytdReturnBps = toSafeNumber(
      mulDivHalfEven(clampedEstNavBig - ytdStartBig, BPS_SCALE_BIGINT, ytdStartBig),
      'qdii.ytdReturnBps'
    )
  }

  const labels = SESSION_LABELS[input.session]
  return {
    quoteKind: 'reference_estimate',
    isOfficialNav: false,
    fundCode: input.fundCode.trim(),
    fundName: input.fundName.trim(),
    currency,
    session: input.session,
    sessionLabel: labels.zh,
    sessionLabelZh: labels.zh,
    sessionLabelEn: labels.en,
    prevOfficialNavScaled: toSafeNumber(prevNavBig, 'qdii.prevOfficialNavScaled'),
    estimatedNavScaled,
    estimatedChangeBps,
    estimatedChangePct: roundBpsToPct(estimatedChangeBps),
    estimatedPnlMinor,
    holdingReturnBps,
    ytdReturnBps,
    coverageBps,
    coveragePct: Math.round((coverageBps / BPS_SCALE) * 10_000) / 100,
    usedProxyFallback,
    disclosureDate: input.disclosureDate,
    fxPair: input.fxPair ?? null,
    fxChangeBps,
    asOfBeijingTime: input.asOfBeijingTime,
    officialNavStatus: input.officialNavUpdated ? 'updated' : 'pending'
  }
}

// ---------------------------------------------------------------------------
// C07: Estimate-vs-Official NAV Deviation Tracker
// ---------------------------------------------------------------------------

export interface EstimateDeviationInput {
  tradeDate: string // YYYY-MM-DD
  fundCode: string
  fundName?: string
  session: QdiiEstimateSession
  estimatedChangeBps: number
  officialChangeBps: number
  recordedAt?: string
}

export interface EstimateDeviationRecord {
  tradeDate: string
  fundCode: string
  fundName: string | null
  session: QdiiEstimateSession
  estimatedChangeBps: number
  officialChangeBps: number
  /** Signed error: estimatedChangeBps - officialChangeBps */
  errorBps: number
  absErrorBps: number
  within50Bps: boolean
  recordedAt: string | null
}

export interface EstimateDeviationStats {
  sampleCount: number
  meanAbsErrorBps: number
  signedBiasBps: number
  maxAbsErrorBps: number
  within50BpsCount: number
  /** 0..100 percentage of samples whose |errorBps| <= 50 bps (0.50%). */
  within50BpsHitRatePct: number
  records: EstimateDeviationRecord[]
}

export function recordEstimateVsOfficial(input: EstimateDeviationInput): EstimateDeviationRecord {
  const est = Math.trunc(input.estimatedChangeBps)
  const off = Math.trunc(input.officialChangeBps)
  const errorBps = est - off
  const absErrorBps = Math.abs(errorBps)
  return {
    tradeDate: input.tradeDate.trim().slice(0, 10),
    fundCode: input.fundCode.trim(),
    fundName: input.fundName?.trim() || null,
    session: input.session,
    estimatedChangeBps: est,
    officialChangeBps: off,
    errorBps,
    absErrorBps,
    within50Bps: absErrorBps <= 50,
    recordedAt: input.recordedAt ?? null
  }
}

export function computeDeviationStats(
  records: readonly EstimateDeviationRecord[]
): EstimateDeviationStats {
  if (records.length === 0) {
    return {
      sampleCount: 0,
      meanAbsErrorBps: 0,
      signedBiasBps: 0,
      maxAbsErrorBps: 0,
      within50BpsCount: 0,
      within50BpsHitRatePct: 0,
      records: []
    }
  }

  let sumAbsBig = 0n
  let sumSignedBig = 0n
  let maxAbs = 0
  let within50 = 0
  const sorted = [...records].sort((a, b) =>
    a.tradeDate === b.tradeDate
      ? a.fundCode.localeCompare(b.fundCode)
      : b.tradeDate.localeCompare(a.tradeDate)
  )

  for (const rec of sorted) {
    const absErr = Math.abs(Math.trunc(rec.errorBps))
    sumAbsBig += BigInt(absErr)
    sumSignedBig += BigInt(Math.trunc(rec.errorBps))
    if (absErr > maxAbs) maxAbs = absErr
    if (absErr <= 50) within50 += 1
  }

  const countBig = BigInt(sorted.length)
  const meanAbsErrorBps = toSafeNumber(mulDivHalfEven(sumAbsBig, 1n, countBig), 'qdii.maeBps')
  const signedBiasBps = toSafeNumber(mulDivHalfEven(sumSignedBig, 1n, countBig), 'qdii.biasBps')
  const hitRateBps = toSafeNumber(
    mulDivHalfEven(BigInt(within50), BPS_SCALE_BIGINT, countBig),
    'qdii.hitRateBps'
  )

  return {
    sampleCount: sorted.length,
    meanAbsErrorBps,
    signedBiasBps,
    maxAbsErrorBps: maxAbs,
    within50BpsCount: within50,
    within50BpsHitRatePct: Math.round(hitRateBps) / 100,
    records: sorted
  }
}
