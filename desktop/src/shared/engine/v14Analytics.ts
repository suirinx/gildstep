// Pure Deep Investment Analytics Engines for Gildstep v1.4.0 (docs/V1_4_CONTRACT.md Section A).
// Strict fixed-scale BigInt kernel: PRICE_SCALE=1e6, QTY_SCALE=1e8, FX_SCALE=1e6, BPS_SCALE=1e4.
// Zero Electron, DOM, SQLite, or Node-FS dependencies.

import type { CurrencyCode } from '../types/domain'
import {
  BPS_SCALE,
  BPS_SCALE_BIGINT,
  FX_SCALE_BIGINT,
  calcFeeMinor,
  calcGrossMinor,
  convertMinorCurrency,
  mulDivHalfEven,
  toSafeNumber
} from './money'
import { computeXirr, parseIsoDateToUtcDay, type XirrCashflow } from './returns'

// ---------------------------------------------------------------------------
// Shared Rounding & Allocation Primitives
// ---------------------------------------------------------------------------

export function roundHalfAwayFromZero(x: number): number {
  if (!Number.isFinite(x) || x === 0) return 0
  const res = x >= 0 ? Math.floor(x + 0.5) : -Math.floor(-x + 0.5)
  return Object.is(res, -0) ? 0 : res
}

function roundTo4(x: number): number {
  const scaled = roundHalfAwayFromZero(x * 10_000)
  return scaled === 0 ? 0 : scaled / 10_000
}

function clampShockBps(bps: number | undefined): number {
  if (typeof bps !== 'number' || !Number.isFinite(bps)) return 0
  return Math.max(-9900, Math.min(30000, Math.trunc(roundHalfAwayFromZero(bps))))
}

/**
 * Exact BigInt Largest-Remainder allocator with deterministic ascending index tie-break.
 * Guarantees exact conservation: sum(output) === totalAmount.
 */
export function allocateBigIntLargestRemainder(
  totalAmount: bigint,
  weights: readonly bigint[]
): bigint[] {
  const n = weights.length
  if (n === 0) return []
  if (totalAmount <= 0n) return new Array<bigint>(n).fill(0n)

  let weightSum = 0n
  for (let i = 0; i < n; i += 1) {
    if (weights[i] > 0n) weightSum += weights[i]
  }
  if (weightSum <= 0n) return new Array<bigint>(n).fill(0n)

  const floors = new Array<bigint>(n).fill(0n)
  const remainders: Array<{ index: number; rem: bigint }> = []
  let allocated = 0n

  for (let i = 0; i < n; i += 1) {
    const w = weights[i] > 0n ? weights[i] : 0n
    const num = totalAmount * w
    const q = num / weightSum
    const r = num % weightSum
    floors[i] = q
    allocated += q
    remainders.push({ index: i, rem: r })
  }

  let leftover = totalAmount - allocated
  if (leftover > 0n) {
    remainders.sort((a, b) => {
      if (a.rem !== b.rem) return a.rem > b.rem ? -1 : 1
      return a.index - b.index
    })
    for (let i = 0; i < remainders.length && leftover > 0n; i += 1) {
      floors[remainders[i].index] += 1n
      leftover -= 1n
    }
  }

  return floors
}

// ---------------------------------------------------------------------------
// A.1 TWRR vs MWRR (XIRR) + Timing Gap + Base-100 Benchmark Overlay
// ---------------------------------------------------------------------------

export const CANONICAL_OVERLAY_BENCHMARKS = [
  { symbol: '^GSPC', builtinId: 'bm-sp500', name: 'S&P 500', currency: 'USD' as CurrencyCode },
  { symbol: '^NDX', builtinId: 'bm-ndx100', name: 'Nasdaq-100', currency: 'USD' as CurrencyCode },
  { symbol: '000300.SH', builtinId: 'bm-csi300', name: 'CSI 300', currency: 'CNY' as CurrencyCode }
] as const

export interface TwrrOverlaySnapshotInput {
  date: string
  closingNetWorthMinor: number
  bodExternalCashflowMinor: number
  version?: number
  breakReason?: string | null
}

export interface BenchmarkSeriesPointInput {
  date: string
  closeScaled: number
  fxToBaseMicros?: number | null
}

export interface ComputeTwrrBenchmarkOverlayInput {
  baseCurrency: CurrencyCode
  benchmarkSymbol: string
  fxAdjusted: boolean
  snapshots: readonly TwrrOverlaySnapshotInput[]
  benchmarkSeries: readonly BenchmarkSeriesPointInput[]
}

export interface TwrrBenchmarkOverlayPoint {
  date: string
  portfolioBase100: number | null
  benchmarkBase100: number | null
  excessReturnBps: number | null
  gapReason: 'missing_benchmark_point' | string | null
}

export interface TwrrBenchmarkOverlayResult {
  benchmarkSymbol: string
  fxAdjusted: boolean
  commonStartDate: string | null
  cumulativeTwrBps: number | null
  benchmarkReturnBps: number | null
  excessReturnBps: number | null
  maxDrawdownBps: number | null
  hasBreaks: boolean
  degradedReason: string | null
  overlayPoints: TwrrBenchmarkOverlayPoint[]
}

interface InternalNavPoint {
  date: string
  nav: number | null
  breakReason: string | null
}

function computeNormalizedForwardNav(
  snapshots: readonly TwrrOverlaySnapshotInput[]
): {
  navPoints: InternalNavPoint[]
  cumulativeTwr: number | null
  maxDrawdown: number | null
  hasBreaks: boolean
} {
  if (snapshots.length === 0) {
    return { navPoints: [], cumulativeTwr: null, maxDrawdown: null, hasBreaks: false }
  }

  // Deduplicate by highest version per date, sort chronologically ascending
  const latestByDate = new Map<string, TwrrOverlaySnapshotInput>()
  for (const s of snapshots) {
    const existing = latestByDate.get(s.date)
    if (!existing || (s.version ?? 1) >= (existing.version ?? 1)) {
      latestByDate.set(s.date, s)
    }
  }
  const ordered = Array.from(latestByDate.values()).sort((a, b) => a.date.localeCompare(b.date))

  const navPoints: InternalNavPoint[] = []
  let hasBreaks = false
  let currentNav: number | null = null
  let prevValid = false
  let prevNetWorth = 0
  let segmentPeak: number | null = null
  let maxDrawdown: number | null = null

  const trackDrawdown = (nav: number | null): void => {
    if (nav === null || nav < 0) {
      segmentPeak = null
      return
    }
    if (segmentPeak === null || nav > segmentPeak) {
      segmentPeak = nav
    }
    if (segmentPeak > 0) {
      const dd = (segmentPeak - nav) / segmentPeak
      if (maxDrawdown === null || dd > maxDrawdown) {
        maxDrawdown = dd
      }
    }
  }

  for (let i = 0; i < ordered.length; i += 1) {
    const s = ordered[i]
    if (s.breakReason) {
      hasBreaks = true
      currentNav = null
      const valOk =
        (s.breakReason === 'unexplained_calibration' || s.breakReason === 'unperiodized_cashflow') &&
        s.closingNetWorthMinor >= 0
      prevValid = valOk
      prevNetWorth = s.closingNetWorthMinor
      trackDrawdown(null)
      navPoints.push({ date: s.date, nav: null, breakReason: s.breakReason })
      continue
    }

    if (i === 0) {
      if (s.closingNetWorthMinor < 0) {
        hasBreaks = true
        currentNav = null
        prevValid = false
        trackDrawdown(null)
        navPoints.push({ date: s.date, nav: null, breakReason: 'negative_valuation' })
      } else {
        currentNav = 1.0
        prevValid = true
        prevNetWorth = s.closingNetWorthMinor
        trackDrawdown(currentNav)
        navPoints.push({ date: s.date, nav: currentNav, breakReason: null })
      }
      continue
    }

    if (!prevValid) {
      hasBreaks = true
      currentNav = null
      prevValid = s.closingNetWorthMinor >= 0
      prevNetWorth = s.closingNetWorthMinor
      trackDrawdown(null)
      navPoints.push({ date: s.date, nav: null, breakReason: 'prior_valuation_missing' })
      continue
    }

    const denom = prevNetWorth + s.bodExternalCashflowMinor
    if (denom <= 0) {
      hasBreaks = true
      currentNav = null
      prevValid = s.closingNetWorthMinor >= 0
      prevNetWorth = s.closingNetWorthMinor
      trackDrawdown(null)
      navPoints.push({ date: s.date, nav: null, breakReason: 'non_positive_denominator' })
      continue
    }

    if (s.closingNetWorthMinor < 0) {
      hasBreaks = true
      currentNav = null
      prevValid = false
      prevNetWorth = s.closingNetWorthMinor
      trackDrawdown(null)
      navPoints.push({ date: s.date, nav: null, breakReason: 'negative_valuation' })
      continue
    }

    const r = (s.closingNetWorthMinor - denom) / denom
    const baseNav: number = currentNav ?? 1.0
    currentNav = baseNav * (1 + r)
    prevValid = true
    prevNetWorth = s.closingNetWorthMinor
    trackDrawdown(currentNav)
    navPoints.push({ date: s.date, nav: currentNav, breakReason: null })
  }

  let cumulativeTwr: number | null = null
  if (!hasBreaks && navPoints.length > 0 && navPoints[navPoints.length - 1].nav !== null) {
    cumulativeTwr = navPoints[navPoints.length - 1].nav! - 1
  }

  return { navPoints, cumulativeTwr, maxDrawdown, hasBreaks }
}

function benchmarkLevelAt(point: BenchmarkSeriesPointInput, fxAdjusted: boolean): number | null {
  if (!Number.isFinite(point.closeScaled) || point.closeScaled <= 0) return null
  const closeMajor = point.closeScaled / 1_000_000
  if (!fxAdjusted) return closeMajor
  if (
    point.fxToBaseMicros === undefined ||
    point.fxToBaseMicros === null ||
    !Number.isFinite(point.fxToBaseMicros) ||
    point.fxToBaseMicros <= 0
  ) {
    return null
  }
  return closeMajor * (point.fxToBaseMicros / 1_000_000)
}

export function computeTwrrBenchmarkOverlay(
  input: ComputeTwrrBenchmarkOverlayInput
): TwrrBenchmarkOverlayResult {
  const { navPoints, maxDrawdown, hasBreaks } = computeNormalizedForwardNav(input.snapshots)
  const bmByDate = new Map<string, BenchmarkSeriesPointInput>()
  for (const pt of input.benchmarkSeries) {
    bmByDate.set(pt.date, pt)
  }

  // Locate earliest date t0 where BOTH portfolio NAV(t0) > 0 AND benchmark B(t0) > 0
  let startIdx = -1
  let nav0 = 0
  let bm0 = 0
  for (let i = 0; i < navPoints.length; i += 1) {
    const np = navPoints[i]
    if (np.nav === null || np.nav <= 0) continue
    const bmPt = bmByDate.get(np.date)
    if (!bmPt) continue
    const bmLevel = benchmarkLevelAt(bmPt, input.fxAdjusted)
    if (bmLevel === null || bmLevel <= 0) continue
    startIdx = i
    nav0 = np.nav
    bm0 = bmLevel
    break
  }

  if (startIdx < 0) {
    return {
      benchmarkSymbol: input.benchmarkSymbol,
      fxAdjusted: input.fxAdjusted,
      commonStartDate: null,
      cumulativeTwrBps: null,
      benchmarkReturnBps: null,
      excessReturnBps: null,
      maxDrawdownBps: maxDrawdown !== null ? roundHalfAwayFromZero(maxDrawdown * BPS_SCALE) : null,
      hasBreaks,
      degradedReason: input.benchmarkSeries.length === 0 ? 'benchmark_series_unavailable' : 'no_common_start_date',
      overlayPoints: []
    }
  }

  const commonStartDate = navPoints[startIdx].date
  const overlayPoints: TwrrBenchmarkOverlayPoint[] = []
  let lastValidPortfolioRatio: number | null = null
  let lastValidBenchmarkRatio: number | null = null
  let lastValidExcessBps: number | null = null
  let segmentPeak: number | null = null
  let overlayMaxDd: number | null = null

  for (let i = startIdx; i < navPoints.length; i += 1) {
    const np = navPoints[i]
    if (np.nav === null || np.nav <= 0) {
      segmentPeak = null
      overlayPoints.push({
        date: np.date,
        portfolioBase100: null,
        benchmarkBase100: null,
        excessReturnBps: null,
        gapReason: np.breakReason ?? 'portfolio_curve_break'
      })
      continue
    }

    const pRatio = np.nav / nav0
    if (segmentPeak === null || pRatio > segmentPeak) segmentPeak = pRatio
    if (segmentPeak > 0) {
      const dd = (segmentPeak - pRatio) / segmentPeak
      if (overlayMaxDd === null || dd > overlayMaxDd) overlayMaxDd = dd
    }
    const portfolioBase100 = i === startIdx ? 100 : roundTo4(100 * pRatio)
    lastValidPortfolioRatio = pRatio

    const bmPt = bmByDate.get(np.date)
    const bmLevel = bmPt ? benchmarkLevelAt(bmPt, input.fxAdjusted) : null
    if (bmLevel === null || bmLevel <= 0) {
      overlayPoints.push({
        date: np.date,
        portfolioBase100,
        benchmarkBase100: null,
        excessReturnBps: null,
        gapReason: 'missing_benchmark_point'
      })
      continue
    }

    const bRatio = bmLevel / bm0
    const benchmarkBase100 = i === startIdx ? 100 : roundTo4(100 * bRatio)
    const excessReturnBps = roundHalfAwayFromZero(((pRatio - 1) - (bRatio - 1)) * BPS_SCALE)
    lastValidBenchmarkRatio = bRatio
    lastValidExcessBps = excessReturnBps

    overlayPoints.push({
      date: np.date,
      portfolioBase100,
      benchmarkBase100,
      excessReturnBps,
      gapReason: null
    })
  }

  const cumulativeTwrBps =
    !hasBreaks && lastValidPortfolioRatio !== null
      ? roundHalfAwayFromZero((lastValidPortfolioRatio - 1) * BPS_SCALE)
      : null
  const benchmarkReturnBps =
    lastValidBenchmarkRatio !== null
      ? roundHalfAwayFromZero((lastValidBenchmarkRatio - 1) * BPS_SCALE)
      : null
  const excessReturnBps = !hasBreaks ? lastValidExcessBps : null
  const maxDrawdownBps =
    overlayMaxDd !== null ? roundHalfAwayFromZero(overlayMaxDd * BPS_SCALE) : null

  return {
    benchmarkSymbol: input.benchmarkSymbol,
    fxAdjusted: input.fxAdjusted,
    commonStartDate,
    cumulativeTwrBps,
    benchmarkReturnBps,
    excessReturnBps,
    maxDrawdownBps,
    hasBreaks,
    degradedReason: null,
    overlayPoints
  }
}

export type MwrrGateStatus =
  | 'ok'
  | 'too_short'
  | 'insufficient_cashflows'
  | 'no_unique_root'
  | 'missing_valuation'
  | 'incomplete_cashflow_history'

export interface ComputeMwrrVsTwrrInput {
  asOfDate: string
  endingValueMinor: number | null
  investorCashflows: readonly XirrCashflow[]
  twrSnapshots?: readonly TwrrOverlaySnapshotInput[]
  trackingMode?: 'transactions_full' | 'holdings_snapshot' | 'balance_only'
  hasCompleteExternalCashflowHistory?: boolean
}

export interface MwrrVsTwrrResult {
  xirr: {
    status: MwrrGateStatus
    spanDays: number | null
    xirrRate: number | null
    mwrrBps: number | null
  }
  cumulativeTwrBps: number | null
  annualizedTwrrBps: number | null
  timingGapBps: number | null
}

export function computeMwrrVsTwrrTimingGap(input: ComputeMwrrVsTwrrInput): MwrrVsTwrrResult {
  const twr = input.twrSnapshots ? computeNormalizedForwardNav(input.twrSnapshots) : null
  const cumulativeTwrBps =
    twr && twr.cumulativeTwr !== null ? roundHalfAwayFromZero(twr.cumulativeTwr * BPS_SCALE) : null

  // Honest Fail-Closed Gating: incomplete cashflow history or non-full tracking mode
  if (
    (input.trackingMode && input.trackingMode !== 'transactions_full') ||
    input.hasCompleteExternalCashflowHistory === false
  ) {
    return {
      xirr: { status: 'incomplete_cashflow_history', spanDays: null, xirrRate: null, mwrrBps: null },
      cumulativeTwrBps,
      annualizedTwrrBps: null,
      timingGapBps: null
    }
  }

  // Compute spanDays from cashflows + asOfDate
  const endDay = parseIsoDateToUtcDay(input.asOfDate)
  let minDay: number | null = null
  let maxDay: number | null = endDay
  for (const cf of input.investorCashflows) {
    if (!Number.isFinite(cf.amountMinor) || cf.amountMinor === 0) continue
    const d = parseIsoDateToUtcDay(cf.date)
    if (d === null) continue
    if (minDay === null || d < minDay) minDay = d
    if (maxDay === null || d > maxDay) maxDay = d
  }
  const spanDays = minDay !== null && maxDay !== null ? maxDay - minDay : null

  const xirrRes = computeXirr(input.investorCashflows, input.asOfDate, input.endingValueMinor, {
    minSpanDays: 7
  })

  if (xirrRes.status !== 'ok' || xirrRes.rate === null) {
    return {
      xirr: {
        status: xirrRes.status,
        spanDays,
        xirrRate: null,
        mwrrBps: null
      },
      cumulativeTwrBps,
      annualizedTwrrBps: null,
      timingGapBps: null
    }
  }

  const mwrrBps = roundHalfAwayFromZero(xirrRes.rate * BPS_SCALE)
  let annualizedTwrrBps: number | null = null
  let timingGapBps: number | null = null

  if (
    twr &&
    !twr.hasBreaks &&
    twr.navPoints.length >= 2 &&
    twr.navPoints[twr.navPoints.length - 1].nav !== null &&
    twr.navPoints[twr.navPoints.length - 1].nav! > 0
  ) {
    const startSnapDay = parseIsoDateToUtcDay(twr.navPoints[0].date)
    const endSnapDay = parseIsoDateToUtcDay(twr.navPoints[twr.navPoints.length - 1].date)
    const twrSpan =
      startSnapDay !== null && endSnapDay !== null ? endSnapDay - startSnapDay : (spanDays ?? 0)
    if (twrSpan >= 30) {
      const navEnd = twr.navPoints[twr.navPoints.length - 1].nav!
      const annualizedTwrr = Math.pow(navEnd, 365 / twrSpan) - 1
      annualizedTwrrBps = roundHalfAwayFromZero(annualizedTwrr * BPS_SCALE)
      timingGapBps = mwrrBps - annualizedTwrrBps
    }
  }

  return {
    xirr: {
      status: 'ok',
      spanDays,
      xirrRate: Number(xirrRes.rate.toFixed(8)),
      mwrrBps
    },
    cumulativeTwrBps,
    annualizedTwrrBps,
    timingGapBps
  }
}

// ---------------------------------------------------------------------------
// A.2 3-Factor Return Attribution (Exact Integer Conservation)
// ---------------------------------------------------------------------------

export interface ThreeFactorHoldingInput {
  symbol: string
  currency: CurrencyCode
  qtyScaled: number
  startPriceScaled: number
  endPriceScaled: number
  startFxMicros: number
  endFxMicros: number
  dividendGrossNativeMinor: number
  dividendTaxNativeMinor: number
  dividendFxMicros: number
  feeNativeMinor: number
  feeFxMicros: number
}

export interface ThreeFactorHoldingResult {
  symbol: string
  currency: CurrencyCode
  startNativeMinor: number
  endNativeMinor: number
  startBaseMinor: number
  endBaseMinor: number
  pricePnlMinor: number
  fxPnlMinor: number
  dividendNetMinor: number
  feeMinor: number
  totalPnlMinor: number
  conservationExact: boolean
}

export interface ThreeFactorAttributionResult {
  baseCurrency: CurrencyCode
  holdings: ThreeFactorHoldingResult[]
  totals: {
    startBaseMinor: number
    endBaseMinor: number
    pricePnlMinor: number
    fxPnlMinor: number
    dividendNetMinor: number
    feeMinor: number
    totalPnlMinor: number
    conservationExact: boolean
  }
}

export function computeThreeFactorAttribution(input: {
  baseCurrency: CurrencyCode
  holdings: readonly ThreeFactorHoldingInput[]
}): ThreeFactorAttributionResult {
  const { baseCurrency } = input
  const holdings: ThreeFactorHoldingResult[] = []

  let sumStart = 0n
  let sumEnd = 0n
  let sumPrice = 0n
  let sumFx = 0n
  let sumDiv = 0n
  let sumFee = 0n
  let sumTotal = 0n

  for (const h of input.holdings) {
    const startNativeMinor = calcGrossMinor(h.qtyScaled, h.startPriceScaled, h.currency)
    const endNativeMinor = calcGrossMinor(h.qtyScaled, h.endPriceScaled, h.currency)
    const startBaseMinor = convertMinorCurrency(startNativeMinor, h.currency, baseCurrency, h.startFxMicros)
    const endBaseMinor = convertMinorCurrency(endNativeMinor, h.currency, baseCurrency, h.endFxMicros)

    const deltaBase = BigInt(endBaseMinor) - BigInt(startBaseMinor)
    let pricePnlBig: bigint
    let fxPnlBig: bigint

    // Case 1: Base currency OR unchanged FX -> strictly zero phantom FX noise
    if (h.currency === baseCurrency || h.startFxMicros === h.endFxMicros) {
      fxPnlBig = 0n
      pricePnlBig = deltaBase
    } else {
      // Case 2: Cross-currency with FX movement
      const nativePriceDiff = endNativeMinor - startNativeMinor
      pricePnlBig = BigInt(convertMinorCurrency(nativePriceDiff, h.currency, baseCurrency, h.startFxMicros))
      fxPnlBig = deltaBase - pricePnlBig
    }

    const divNetNative = h.dividendGrossNativeMinor - h.dividendTaxNativeMinor
    const dividendNetMinor =
      divNetNative === 0
        ? 0
        : convertMinorCurrency(divNetNative, h.currency, baseCurrency, h.dividendFxMicros)

    const feeMinor =
      h.feeNativeMinor === 0
        ? 0
        : convertMinorCurrency(h.feeNativeMinor, h.currency, baseCurrency, h.feeFxMicros)

    const totalPnlBig = deltaBase + BigInt(dividendNetMinor) - BigInt(feeMinor)
    const pricePnlMinor = toSafeNumber(pricePnlBig, 'pricePnlMinor')
    const fxPnlMinor = toSafeNumber(fxPnlBig, 'fxPnlMinor')
    const totalPnlMinor = toSafeNumber(totalPnlBig, 'totalPnlMinor')
    const conservationExact =
      BigInt(pricePnlMinor) + BigInt(fxPnlMinor) + BigInt(dividendNetMinor) - BigInt(feeMinor) ===
      BigInt(totalPnlMinor)

    holdings.push({
      symbol: h.symbol,
      currency: h.currency,
      startNativeMinor,
      endNativeMinor,
      startBaseMinor,
      endBaseMinor,
      pricePnlMinor,
      fxPnlMinor,
      dividendNetMinor,
      feeMinor,
      totalPnlMinor,
      conservationExact
    })

    sumStart += BigInt(startBaseMinor)
    sumEnd += BigInt(endBaseMinor)
    sumPrice += pricePnlBig
    sumFx += fxPnlBig
    sumDiv += BigInt(dividendNetMinor)
    sumFee += BigInt(feeMinor)
    sumTotal += totalPnlBig
  }

  const totalConservationExact = sumPrice + sumFx + sumDiv - sumFee === sumTotal

  return {
    baseCurrency,
    holdings,
    totals: {
      startBaseMinor: toSafeNumber(sumStart, 'totals.startBaseMinor'),
      endBaseMinor: toSafeNumber(sumEnd, 'totals.endBaseMinor'),
      pricePnlMinor: toSafeNumber(sumPrice, 'totals.pricePnlMinor'),
      fxPnlMinor: toSafeNumber(sumFx, 'totals.fxPnlMinor'),
      dividendNetMinor: toSafeNumber(sumDiv, 'totals.dividendNetMinor'),
      feeMinor: toSafeNumber(sumFee, 'totals.feeMinor'),
      totalPnlMinor: toSafeNumber(sumTotal, 'totals.totalPnlMinor'),
      conservationExact: totalConservationExact
    }
  }
}

// ---------------------------------------------------------------------------
// A.3 24M Dividend Calendar + Split-Adjusted 12M Forecast + Yield on Cost
// ---------------------------------------------------------------------------

export interface V14DividendTrailingPayoutInput {
  id: string
  eventDate: string
  grossMinor: number
  taxMinor: number
  qtyAtEventScaled: number
  subsequentSplitFactorMicros: number
  isSpecial: boolean
}

export interface V14DividendAnnouncementInput {
  id: string
  payDate: string
  perUnitGrossScaled: number
  currency: CurrencyCode
  isSpecial: boolean
}

export interface V14DividendHoldingInput {
  assetId: string
  symbol: string
  currency: CurrencyCode
  currentQtyScaled: number
  costBasisMinor: number
  taxWithholdingBps: number
  trailingPayouts: readonly V14DividendTrailingPayoutInput[]
  announcements: readonly V14DividendAnnouncementInput[]
}

export interface V14DividendCalendarInput {
  asOfDate: string
  baseCurrency: CurrencyCode
  fxRatesMicros: Readonly<Record<string, number>>
  holdings: readonly V14DividendHoldingInput[]
}

export interface V14DividendMonthBucket {
  monthKey: string
  receivedNetBaseMinor: number
  announcedNetBaseMinor: number
  estimatedNetBaseMinor: number
  totalNetBaseMinor: number
}

export interface V14DividendYocSummary {
  assetId: string
  symbol: string
  currency: CurrencyCode
  ttmRegularGrossMinor: number
  ttmRegularNetMinor: number
  yocGrossBps: number | null
  yocNetBps: number | null
  forward12mEstimatedGrossMinor: number | null
  forward12mEstimatedNetMinor: number | null
  announcedOverridesCount: number
}

export interface V14DividendCalendarResult {
  asOfDate: string
  baseCurrency: CurrencyCode
  totalReceived12mBaseMinor: number
  totalForecast12mNetBaseMinor: number
  monthBuckets24m: V14DividendMonthBucket[]
  forwardActiveMonthBuckets: Array<{
    monthKey: string
    announcedNetBaseMinor: number
    estimatedNetBaseMinor: number
    totalNetBaseMinor: number
  }>
  yocSummaries: V14DividendYocSummary[]
}

function parseIsoParts(iso: string): { year: number; month: number; day: number } {
  const [y, m, d] = iso.slice(0, 10).split('-').map((v) => Number.parseInt(v, 10))
  return { year: y, month: m, day: d }
}

function addMonthsYm(year: number, month: number, delta: number): { year: number; month: number } {
  const zero = year * 12 + (month - 1) + delta
  const ny = Math.floor(zero / 12)
  const nm = ((zero % 12) + 12) % 12 + 1
  return { year: ny, month: nm }
}

function formatYm(year: number, month: number): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`
}

function addMonthsIso(iso: string, delta: number): string {
  const { year, month, day } = parseIsoParts(iso)
  const target = addMonthsYm(year, month, delta)
  const maxDay = new Date(Date.UTC(target.year, target.month, 0)).getUTCDate()
  return `${formatYm(target.year, target.month)}-${String(Math.min(day, maxDay)).padStart(2, '0')}`
}

function lookupFxMicros(
  from: CurrencyCode,
  to: CurrencyCode,
  fxRatesMicros: Readonly<Record<string, number>>
): number {
  if (from === to) return 1_000_000
  const direct = fxRatesMicros[`${from}/${to}`]
  if (typeof direct === 'number' && direct > 0) return direct
  const inverse = fxRatesMicros[`${to}/${from}`]
  if (typeof inverse === 'number' && inverse > 0) {
    return toSafeNumber(mulDivHalfEven(FX_SCALE_BIGINT, FX_SCALE_BIGINT, BigInt(inverse)), 'invFx')
  }
  return 0
}

export function computeDividendCalendarAndYocV14(
  input: V14DividendCalendarInput
): V14DividendCalendarResult {
  const { asOfDate, baseCurrency, fxRatesMicros, holdings } = input
  const asOfParts = parseIsoParts(asOfDate)
  const trailingStartDate = addMonthsIso(asOfDate, -12)
  const forwardEndDate = addMonthsIso(asOfDate, 12)

  const bucketMap = new Map<string, V14DividendMonthBucket>()
  const orderedKeys: string[] = []
  for (let offset = -11; offset <= 12; offset += 1) {
    const ym = addMonthsYm(asOfParts.year, asOfParts.month, offset)
    const key = formatYm(ym.year, ym.month)
    orderedKeys.push(key)
    bucketMap.set(key, {
      monthKey: key,
      receivedNetBaseMinor: 0,
      announcedNetBaseMinor: 0,
      estimatedNetBaseMinor: 0,
      totalNetBaseMinor: 0
    })
  }
  const asOfMonthKey = formatYm(asOfParts.year, asOfParts.month)

  let totalReceived12mBase = 0n
  let totalForecast12mNetBase = 0n
  const yocSummaries: V14DividendYocSummary[] = []

  for (const h of holdings) {
    const fxMicros = lookupFxMicros(h.currency, baseCurrency, fxRatesMicros)
    const convertBase = (minor: number, cur: CurrencyCode): number => {
      if (minor === 0) return 0
      if (cur === baseCurrency) return minor
      const r = cur === h.currency ? fxMicros : lookupFxMicros(cur, baseCurrency, fxRatesMicros)
      if (r <= 0) return 0
      return convertMinorCurrency(minor, cur, baseCurrency, r)
    }

    const clampedTaxBps = Math.max(0, Math.min(10_000, Math.trunc(h.taxWithholdingBps)))
    let ttmRegularGross = 0n
    let ttmRegularNet = 0n

    // 1. Trailing 12M received payouts (special included in received, excluded from YoC & forecast)
    const regularTrailing: V14DividendTrailingPayoutInput[] = []
    for (const p of h.trailingPayouts) {
      if (p.eventDate <= trailingStartDate || p.eventDate > asOfDate) continue
      const netMinor = p.grossMinor - p.taxMinor
      const baseNetMinor = convertBase(netMinor, h.currency)
      totalReceived12mBase += BigInt(baseNetMinor)
      const mk = p.eventDate.slice(0, 7)
      const b = bucketMap.get(mk)
      if (b) b.receivedNetBaseMinor += baseNetMinor

      if (!p.isSpecial) {
        ttmRegularGross += BigInt(p.grossMinor)
        ttmRegularNet += BigInt(netMinor)
        regularTrailing.push(p)
      }
    }

    const isClosed = h.currentQtyScaled <= 0
    if (isClosed) {
      yocSummaries.push({
        assetId: h.assetId,
        symbol: h.symbol,
        currency: h.currency,
        ttmRegularGrossMinor: toSafeNumber(ttmRegularGross, 'ttmRegularGrossMinor'),
        ttmRegularNetMinor: toSafeNumber(ttmRegularNet, 'ttmRegularNetMinor'),
        yocGrossBps: null,
        yocNetBps: null,
        forward12mEstimatedGrossMinor: null,
        forward12mEstimatedNetMinor: null,
        announcedOverridesCount: 0
      })
      continue
    }

    // 2. Announced forward payouts (only for open holdings; special distributions strictly excluded per V1_4_CONTRACT A.3)
    const announcedRegularMonths = new Set<string>()
    for (const ann of h.announcements) {
      if (ann.isSpecial) continue
      if (ann.payDate <= asOfDate || ann.payDate > forwardEndDate) continue
      const grossMinor = calcGrossMinor(h.currentQtyScaled, ann.perUnitGrossScaled, ann.currency)
      if (grossMinor <= 0) continue
      const taxMinor = calcFeeMinor(grossMinor, clampedTaxBps)
      const netMinor = grossMinor - taxMinor
      const baseNetMinor = convertBase(netMinor, ann.currency)
      const mk = ann.payDate.slice(0, 7)
      announcedRegularMonths.add(mk)
      const b = bucketMap.get(mk)
      if (b) b.announcedNetBaseMinor += baseNetMinor
      totalForecast12mNetBase += BigInt(baseNetMinor)
    }

    // 3. Split-adjusted forward 12M projection from trailing regular payouts
    let forwardEstGross = 0n
    let forwardEstNet = 0n
    let announcedOverridesCount = 0
    const currentQtyBig = BigInt(h.currentQtyScaled)

    for (const s of regularTrailing) {
      if (s.qtyAtEventScaled <= 0) continue
      const splitAdjHistQty = mulDivHalfEven(
        BigInt(s.qtyAtEventScaled),
        BigInt(s.subsequentSplitFactorMicros),
        FX_SCALE_BIGINT
      )
      if (splitAdjHistQty <= 0n) continue
      const projectedGrossMinor = toSafeNumber(
        mulDivHalfEven(BigInt(s.grossMinor), currentQtyBig, splitAdjHistQty),
        'projectedGrossMinor'
      )
      if (projectedGrossMinor <= 0) continue
      const projectedTaxMinor = calcFeeMinor(projectedGrossMinor, clampedTaxBps)
      const projectedNetMinor = projectedGrossMinor - projectedTaxMinor
      forwardEstGross += BigInt(projectedGrossMinor)
      forwardEstNet += BigInt(projectedNetMinor)

      const projectedDate = addMonthsIso(s.eventDate, 12)
      if (projectedDate > asOfDate && projectedDate <= forwardEndDate) {
        const mk = projectedDate.slice(0, 7)
        if (announcedRegularMonths.has(mk)) {
          announcedOverridesCount += 1
        } else {
          const baseNetMinor = convertBase(projectedNetMinor, h.currency)
          const b = bucketMap.get(mk)
          if (b) b.estimatedNetBaseMinor += baseNetMinor
          totalForecast12mNetBase += BigInt(baseNetMinor)
        }
      }
    }

    const yocGrossBps =
      h.costBasisMinor > 0
        ? toSafeNumber(mulDivHalfEven(ttmRegularGross, BPS_SCALE_BIGINT, BigInt(h.costBasisMinor)), 'yocGrossBps')
        : null
    const yocNetBps =
      h.costBasisMinor > 0
        ? toSafeNumber(mulDivHalfEven(ttmRegularNet, BPS_SCALE_BIGINT, BigInt(h.costBasisMinor)), 'yocNetBps')
        : null

    yocSummaries.push({
      assetId: h.assetId,
      symbol: h.symbol,
      currency: h.currency,
      ttmRegularGrossMinor: toSafeNumber(ttmRegularGross, 'ttmRegularGrossMinor'),
      ttmRegularNetMinor: toSafeNumber(ttmRegularNet, 'ttmRegularNetMinor'),
      yocGrossBps,
      yocNetBps,
      forward12mEstimatedGrossMinor:
        regularTrailing.length > 0 ? toSafeNumber(forwardEstGross, 'forward12mEstimatedGrossMinor') : null,
      forward12mEstimatedNetMinor:
        regularTrailing.length > 0 ? toSafeNumber(forwardEstNet, 'forward12mEstimatedNetMinor') : null,
      announcedOverridesCount
    })
  }

  const monthBuckets24m: V14DividendMonthBucket[] = []
  const forwardActiveMonthBuckets: V14DividendCalendarResult['forwardActiveMonthBuckets'] = []

  for (const key of orderedKeys) {
    const b = bucketMap.get(key)!
    b.totalNetBaseMinor = b.receivedNetBaseMinor + b.announcedNetBaseMinor + b.estimatedNetBaseMinor
    monthBuckets24m.push(b)
    if (key >= asOfMonthKey && (b.announcedNetBaseMinor !== 0 || b.estimatedNetBaseMinor !== 0)) {
      forwardActiveMonthBuckets.push({
        monthKey: key,
        announcedNetBaseMinor: b.announcedNetBaseMinor,
        estimatedNetBaseMinor: b.estimatedNetBaseMinor,
        totalNetBaseMinor: b.announcedNetBaseMinor + b.estimatedNetBaseMinor
      })
    }
  }

  return {
    asOfDate,
    baseCurrency,
    totalReceived12mBaseMinor: toSafeNumber(totalReceived12mBase, 'totalReceived12mBaseMinor'),
    totalForecast12mNetBaseMinor: toSafeNumber(totalForecast12mNetBase, 'totalForecast12mNetBaseMinor'),
    monthBuckets24m,
    forwardActiveMonthBuckets,
    yocSummaries
  }
}

// ---------------------------------------------------------------------------
// A.4 Multi-Factor What-If Stress Test & Lump-Sum vs N-Month DCA Sandbox
// ---------------------------------------------------------------------------

export interface V14StressHoldingInput {
  symbol: string
  market: string
  assetClass: string
  currency: CurrencyCode
  currentValueBaseMinor: number
}

export interface V14StressCashBucketInput {
  currency: CurrencyCode
  availableBaseMinor: number
  frozenBaseMinor: number
}

export interface V14StressScenarioInput {
  scenarioId: string
  marketShockBps?: Readonly<Record<string, number>>
  assetClassShockBps?: Readonly<Record<string, number>>
  fxShockBpsByCurrency?: Readonly<Record<string, number>>
}

export interface V14StressTestInput {
  baseCurrency: CurrencyCode
  liabilitiesBaseMinor: number
  mandatoryReservedBaseMinor: number
  holdings: readonly V14StressHoldingInput[]
  cashBuckets: readonly V14StressCashBucketInput[]
  scenario: V14StressScenarioInput
}

export interface V14StressHoldingResult {
  symbol: string
  appliedPriceShockBps: number
  appliedFxShockBps: number
  currentValueBaseMinor: number
  shockedValueBaseMinor: number
  deltaBaseMinor: number
}

export interface V14StressTestResult {
  scenarioId: string
  currentTotalAssetsBaseMinor: number
  shockedTotalAssetsBaseMinor: number
  liabilitiesBaseMinor: number
  currentNetWorthBaseMinor: number
  shockedNetWorthBaseMinor: number
  totalDeltaMinor: number
  netWorthDeltaBps: number | null
  maxDrawdownImpactBps: number
  currentAvailableCashBaseMinor: number
  shockedAvailableCashBaseMinor: number
  currentInvestableCashMinor: number
  shockedInvestableCashMinor: number
  investableCashImpactMinor: number
  triggersCashShortfall: boolean
  holdings: V14StressHoldingResult[]
}

const STRESS_DENOM = 100_000_000n

export function applyMultiplicativeShockHalfEven(
  baseMinor: number,
  priceShockBps: number,
  fxShockBps: number
): number {
  const shocked = mulDivHalfEven(
    BigInt(Math.trunc(baseMinor)) * BigInt(10_000 + priceShockBps),
    BigInt(10_000 + fxShockBps),
    STRESS_DENOM
  )
  return toSafeNumber(shocked, 'shockedValueMinor')
}

export function runMultiFactorStressTestV14(input: V14StressTestInput): V14StressTestResult {
  const { baseCurrency, liabilitiesBaseMinor, mandatoryReservedBaseMinor, holdings, cashBuckets, scenario } =
    input

  let currentAssets = 0n
  let shockedAssets = 0n
  const holdingResults: V14StressHoldingResult[] = []

  for (const h of holdings) {
    if (h.assetClass === 'liability' || h.currentValueBaseMinor <= 0) continue
    const rawPriceBps =
      scenario.marketShockBps?.[h.market] !== undefined
        ? scenario.marketShockBps[h.market]
        : scenario.assetClassShockBps?.[h.assetClass]
    const appliedPriceShockBps = clampShockBps(rawPriceBps)
    const appliedFxShockBps =
      h.currency === baseCurrency ? 0 : clampShockBps(scenario.fxShockBpsByCurrency?.[h.currency])

    const shockedValueBaseMinor = applyMultiplicativeShockHalfEven(
      h.currentValueBaseMinor,
      appliedPriceShockBps,
      appliedFxShockBps
    )
    const deltaBaseMinor = shockedValueBaseMinor - h.currentValueBaseMinor

    currentAssets += BigInt(h.currentValueBaseMinor)
    shockedAssets += BigInt(shockedValueBaseMinor)

    holdingResults.push({
      symbol: h.symbol,
      appliedPriceShockBps,
      appliedFxShockBps,
      currentValueBaseMinor: h.currentValueBaseMinor,
      shockedValueBaseMinor,
      deltaBaseMinor
    })
  }

  const cashShockBps = clampShockBps(scenario.assetClassShockBps?.cash)
  let currentAvailCash = 0n
  let shockedAvailCash = 0n

  for (const c of cashBuckets) {
    const fxShockBps =
      c.currency === baseCurrency ? 0 : clampShockBps(scenario.fxShockBpsByCurrency?.[c.currency])
    const shockedAvail = applyMultiplicativeShockHalfEven(c.availableBaseMinor, cashShockBps, fxShockBps)
    const shockedFrozen = applyMultiplicativeShockHalfEven(c.frozenBaseMinor, cashShockBps, fxShockBps)

    currentAvailCash += BigInt(c.availableBaseMinor)
    shockedAvailCash += BigInt(shockedAvail)
    currentAssets += BigInt(c.availableBaseMinor) + BigInt(c.frozenBaseMinor)
    shockedAssets += BigInt(shockedAvail) + BigInt(shockedFrozen)
  }

  const liabilitiesBig = BigInt(liabilitiesBaseMinor)
  const reservedBig = BigInt(Math.max(0, mandatoryReservedBaseMinor))
  const currentNetWorth = currentAssets - liabilitiesBig
  const shockedNetWorth = shockedAssets - liabilitiesBig
  const totalDelta = shockedNetWorth - currentNetWorth

  const netWorthDeltaBps =
    currentNetWorth > 0n
      ? toSafeNumber(mulDivHalfEven(totalDelta, BPS_SCALE_BIGINT, currentNetWorth), 'netWorthDeltaBps')
      : null
  const maxDrawdownImpactBps =
    totalDelta < 0n && netWorthDeltaBps !== null ? Math.abs(netWorthDeltaBps) : 0

  const currentInvestableCash = currentAvailCash - reservedBig
  const shockedInvestableCash = shockedAvailCash - reservedBig
  const investableCashImpact = shockedInvestableCash - currentInvestableCash

  return {
    scenarioId: scenario.scenarioId,
    currentTotalAssetsBaseMinor: toSafeNumber(currentAssets, 'currentTotalAssetsBaseMinor'),
    shockedTotalAssetsBaseMinor: toSafeNumber(shockedAssets, 'shockedTotalAssetsBaseMinor'),
    liabilitiesBaseMinor,
    currentNetWorthBaseMinor: toSafeNumber(currentNetWorth, 'currentNetWorthBaseMinor'),
    shockedNetWorthBaseMinor: toSafeNumber(shockedNetWorth, 'shockedNetWorthBaseMinor'),
    totalDeltaMinor: toSafeNumber(totalDelta, 'totalDeltaMinor'),
    netWorthDeltaBps,
    maxDrawdownImpactBps,
    currentAvailableCashBaseMinor: toSafeNumber(currentAvailCash, 'currentAvailableCashBaseMinor'),
    shockedAvailableCashBaseMinor: toSafeNumber(shockedAvailCash, 'shockedAvailableCashBaseMinor'),
    currentInvestableCashMinor: toSafeNumber(currentInvestableCash, 'currentInvestableCashMinor'),
    shockedInvestableCashMinor: toSafeNumber(shockedInvestableCash, 'shockedInvestableCashMinor'),
    investableCashImpactMinor: toSafeNumber(investableCashImpact, 'investableCashImpactMinor'),
    triggersCashShortfall: shockedInvestableCash < 0n,
    holdings: holdingResults
  }
}

export interface LumpSumVsDcaBucketInput {
  bucketId: string
  currentValueBaseMinor: number
  targetWeightBps: number
}

export interface LumpSumVsDcaInput {
  baseCurrency: CurrencyCode
  deployAmountBaseMinor: number
  monthsN: number
  feeBps: number
  cashMonthlyReturnBps?: number
  buckets: readonly LumpSumVsDcaBucketInput[]
  monthlyReturnBpsByBucket?: Readonly<Record<string, number>>
}

export interface DcaConvergenceMonthPoint {
  month: number
  installmentMinor: number
  deployedCumulativeMinor: number
  postDeployMaxDriftBps: number
  endOfMonthMaxDriftBps: number
  investedPortfolioBaseMinor: number
  undeployedCashBaseMinor: number
}

export interface LumpSumVsDcaResult {
  lumpSum: {
    totalFeesBaseMinor: number
    postDeployMaxDriftBps: number
    endingTotalBaseMinor: number
    finalWeightsBps: Record<string, number>
    finalMaxDriftBps: number
  }
  dca: {
    monthsN: number
    monthlyInstallmentsMinor: number[]
    totalFeesBaseMinor: number
    endingTotalBaseMinor: number
    finalWeightsBps: Record<string, number>
    finalMaxDriftBps: number
    convergenceCurve: DcaConvergenceMonthPoint[]
  }
  comparison: {
    endingValueDeltaDcaMinusLumpSumMinor: number
    driftDeltaDcaMinusLumpSumBps: number
  }
}

function computeWeightsAndMaxDriftBps(
  values: readonly bigint[],
  targetWeightsBps: readonly number[]
): { weightsBps: number[]; maxDriftBps: number } {
  let total = 0n
  for (const v of values) total += v
  if (total <= 0n) {
    return {
      weightsBps: values.map(() => 0),
      maxDriftBps: targetWeightsBps.reduce((m, w) => Math.max(m, Math.abs(w)), 0)
    }
  }
  const weightsBps: number[] = []
  let maxDriftBps = 0
  for (let i = 0; i < values.length; i += 1) {
    const w = toSafeNumber(mulDivHalfEven(values[i], BPS_SCALE_BIGINT, total), 'actualWeightBps')
    weightsBps.push(w)
    const drift = Math.abs(w - targetWeightsBps[i])
    if (drift > maxDriftBps) maxDriftBps = drift
  }
  return { weightsBps, maxDriftBps }
}

function deployDeficitProportionalStep(
  values: bigint[],
  targetWeightsBps: readonly number[],
  chunk: bigint,
  feeBps: bigint
): { fees: bigint; postDeployMaxDriftBps: number } {
  if (chunk <= 0n) {
    const { maxDriftBps } = computeWeightsAndMaxDriftBps(values, targetWeightsBps)
    return { fees: 0n, postDeployMaxDriftBps: maxDriftBps }
  }
  let currentTotal = 0n
  for (const v of values) currentTotal += v
  const postTotal = currentTotal + chunk

  const deficits: bigint[] = []
  let deficitSum = 0n
  for (let i = 0; i < values.length; i += 1) {
    const targetVal = mulDivHalfEven(postTotal, BigInt(targetWeightsBps[i]), BPS_SCALE_BIGINT)
    const def = targetVal > values[i] ? targetVal - values[i] : 0n
    deficits.push(def)
    deficitSum += def
  }

  const weights =
    deficitSum > 0n ? deficits : targetWeightsBps.map((w) => BigInt(Math.max(0, w)))
  const allocations = allocateBigIntLargestRemainder(chunk, weights)

  let fees = 0n
  for (let i = 0; i < values.length; i += 1) {
    const alloc = allocations[i]
    const fee = alloc > 0n && feeBps > 0n ? mulDivHalfEven(alloc, feeBps, BPS_SCALE_BIGINT) : 0n
    fees += fee
    values[i] = values[i] + alloc - fee
  }

  const { maxDriftBps } = computeWeightsAndMaxDriftBps(values, targetWeightsBps)
  return { fees, postDeployMaxDriftBps: maxDriftBps }
}

function compoundMonthlyReturns(
  values: bigint[],
  bucketIds: readonly string[],
  monthlyReturnBpsByBucket: Readonly<Record<string, number>>
): void {
  for (let i = 0; i < values.length; i += 1) {
    const rBps = monthlyReturnBpsByBucket[bucketIds[i]] ?? 0
    if (rBps === 0) continue
    values[i] = mulDivHalfEven(values[i], BigInt(10_000 + rBps), BPS_SCALE_BIGINT)
  }
}

export function simulateLumpSumVsDcaConvergence(input: LumpSumVsDcaInput): LumpSumVsDcaResult {
  const monthsN = Math.max(1, Math.trunc(input.monthsN))
  const deployTotal = BigInt(Math.max(0, Math.trunc(input.deployAmountBaseMinor)))
  const feeBps = BigInt(Math.max(0, Math.min(10_000, Math.trunc(input.feeBps))))
  const cashMonthlyReturnBps = Math.trunc(input.cashMonthlyReturnBps ?? 0)
  const monthlyReturns = input.monthlyReturnBpsByBucket ?? {}
  const bucketIds = input.buckets.map((b) => b.bucketId)
  const targetWeights = input.buckets.map((b) => Math.trunc(b.targetWeightBps))

  // 1. Lump-Sum Path
  const lumpValues = input.buckets.map((b) => BigInt(Math.max(0, Math.trunc(b.currentValueBaseMinor))))
  const lumpStep = deployDeficitProportionalStep(lumpValues, targetWeights, deployTotal, feeBps)
  for (let m = 1; m <= monthsN; m += 1) {
    compoundMonthlyReturns(lumpValues, bucketIds, monthlyReturns)
  }
  const lumpEndTotal = lumpValues.reduce((acc, v) => acc + v, 0n)
  const lumpFinalMetrics = computeWeightsAndMaxDriftBps(lumpValues, targetWeights)
  const lumpFinalWeights: Record<string, number> = {}
  bucketIds.forEach((id, idx) => {
    lumpFinalWeights[id] = lumpFinalMetrics.weightsBps[idx]
  })

  // 2. N-Month DCA Path
  const dcaValues = input.buckets.map((b) => BigInt(Math.max(0, Math.trunc(b.currentValueBaseMinor))))
  const baseInstallment = deployTotal / BigInt(monthsN)
  const remainderInstallments = deployTotal % BigInt(monthsN)
  const installmentsBig: bigint[] = []
  for (let m = 0; m < monthsN; m += 1) {
    installmentsBig.push(baseInstallment + (BigInt(m) < remainderInstallments ? 1n : 0n))
  }

  let dcaTotalFees = 0n
  let deployedCumulative = 0n
  let undeployedCash = deployTotal
  const convergenceCurve: DcaConvergenceMonthPoint[] = []

  for (let m = 1; m <= monthsN; m += 1) {
    const inst = installmentsBig[m - 1]
    undeployedCash = undeployedCash >= inst ? undeployedCash - inst : 0n
    deployedCumulative += inst

    const step = deployDeficitProportionalStep(dcaValues, targetWeights, inst, feeBps)
    dcaTotalFees += step.fees

    compoundMonthlyReturns(dcaValues, bucketIds, monthlyReturns)
    if (cashMonthlyReturnBps !== 0 && undeployedCash > 0n) {
      undeployedCash = mulDivHalfEven(undeployedCash, BigInt(10_000 + cashMonthlyReturnBps), BPS_SCALE_BIGINT)
    }

    const eomMetrics = computeWeightsAndMaxDriftBps(dcaValues, targetWeights)
    const investedTotal = dcaValues.reduce((acc, v) => acc + v, 0n)

    convergenceCurve.push({
      month: m,
      installmentMinor: toSafeNumber(inst, 'installmentMinor'),
      deployedCumulativeMinor: toSafeNumber(deployedCumulative, 'deployedCumulativeMinor'),
      postDeployMaxDriftBps: step.postDeployMaxDriftBps,
      endOfMonthMaxDriftBps: eomMetrics.maxDriftBps,
      investedPortfolioBaseMinor: toSafeNumber(investedTotal, 'investedPortfolioBaseMinor'),
      undeployedCashBaseMinor: toSafeNumber(undeployedCash, 'undeployedCashBaseMinor')
    })
  }

  const dcaEndTotal = dcaValues.reduce((acc, v) => acc + v, 0n) + undeployedCash
  const dcaFinalMetrics = computeWeightsAndMaxDriftBps(dcaValues, targetWeights)
  const dcaFinalWeights: Record<string, number> = {}
  bucketIds.forEach((id, idx) => {
    dcaFinalWeights[id] = dcaFinalMetrics.weightsBps[idx]
  })

  const lumpEndNum = toSafeNumber(lumpEndTotal, 'lumpSum.endingTotalBaseMinor')
  const dcaEndNum = toSafeNumber(dcaEndTotal, 'dca.endingTotalBaseMinor')

  return {
    lumpSum: {
      totalFeesBaseMinor: toSafeNumber(lumpStep.fees, 'lumpSum.totalFeesBaseMinor'),
      postDeployMaxDriftBps: lumpStep.postDeployMaxDriftBps,
      endingTotalBaseMinor: lumpEndNum,
      finalWeightsBps: lumpFinalWeights,
      finalMaxDriftBps: lumpFinalMetrics.maxDriftBps
    },
    dca: {
      monthsN,
      monthlyInstallmentsMinor: installmentsBig.map((x) => toSafeNumber(x, 'installment')),
      totalFeesBaseMinor: toSafeNumber(dcaTotalFees, 'dca.totalFeesBaseMinor'),
      endingTotalBaseMinor: dcaEndNum,
      finalWeightsBps: dcaFinalWeights,
      finalMaxDriftBps: dcaFinalMetrics.maxDriftBps,
      convergenceCurve
    },
    comparison: {
      endingValueDeltaDcaMinusLumpSumMinor: dcaEndNum - lumpEndNum,
      driftDeltaDcaMinusLumpSumBps: dcaFinalMetrics.maxDriftBps - lumpFinalMetrics.maxDriftBps
    }
  }
}
