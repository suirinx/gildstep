// Pure Cost-Aware Strategy Backtest Engine (ETF Dual Momentum / MA Trend / DCA Periodic + 3x3 Grid).
// Extracted from quantLab.ts for modular maintainability (zero behavior change).
// Zero Electron, DOM, SQLite, or Node-FS dependencies.

import { getAppLocale } from '../i18n/locale'
import type { AppLocale } from '../i18n/types'
import type {
  OhlcvBarRecord,
  QuantBacktestEquityPoint,
  QuantBacktestRequest,
  QuantBacktestResult,
  QuantBacktestSensitivityCell,
  WalkForwardSplitSummary
} from '../types/domain'
import { detectSplitLikeDailyJumps } from './splitJumpDetector'
import {
  MAX_EQUITY_CURVE_POINTS,
  TRADING_DAYS_PER_YEAR,
  clamp,
  clampInt,
  makeThreeDistinct,
  normalizeCleanBars,
  normalizeZero,
  roundTo,
  type CleanBar
} from './quantLabShared'

// ---------------------------------------------------------------------------
// 3. Cost-Aware Strategy Backtest + 3x3 Parameter Stability Matrix
// ---------------------------------------------------------------------------

export interface RunCostAwareBacktestInput {
  request: QuantBacktestRequest
  seriesByKey: ReadonlyMap<string, readonly OhlcvBarRecord[]>
  benchmarkBars?: readonly OhlcvBarRecord[] | null
  locale?: AppLocale
  nowIso?: string
}

interface CoreBacktestOutput {
  status: 'ok' | 'insufficient_data'
  startDate: string | null
  endDate: string | null
  tradingDays: number
  totalReturnBps: number | null
  cagrBps: number | null
  xirrBps?: number | null
  capitalWeightedReturnBps?: number | null
  benchmarkReturnBps: number | null
  excessReturnBps: number | null
  maxDrawdownBps: number | null
  annualizedVolBps: number | null
  sharpeRatio: number | null
  winRateBps: number | null
  tradeCount: number
  totalCostBps: number
  equityCurve: QuantBacktestEquityPoint[]
  fullDates: string[]
  fullNavs: number[]
}

function emptyCoreBacktest(): CoreBacktestOutput {
  return {
    status: 'insufficient_data',
    startDate: null,
    endDate: null,
    tradingDays: 0,
    totalReturnBps: null,
    cagrBps: null,
    benchmarkReturnBps: null,
    excessReturnBps: null,
    maxDrawdownBps: null,
    annualizedVolBps: null,
    sharpeRatio: null,
    winRateBps: null,
    tradeCount: 0,
    totalCostBps: 0,
    equityCurve: [],
    fullDates: [],
    fullNavs: []
  }
}

const WALK_FORWARD_MIN_BARS = 120

export function computeNavSliceSharpe(navs: readonly number[]): number | null {
  const dailyReturns: number[] = []
  for (let i = 1; i < navs.length; i += 1) {
    const prev = navs[i - 1]
    const curr = navs[i]
    if (prev > 0 && curr > 0) {
      dailyReturns.push(curr / prev - 1)
    }
  }
  if (dailyReturns.length < 2) return null
  const mean = dailyReturns.reduce((acc, r) => acc + r, 0) / dailyReturns.length
  let sumSq = 0
  for (const r of dailyReturns) {
    const diff = r - mean
    sumSq += diff * diff
  }
  const std = Math.sqrt(Math.max(0, sumSq / (dailyReturns.length - 1)))
  return std > 1e-12 ? roundTo((mean / std) * Math.sqrt(TRADING_DAYS_PER_YEAR), 2) : 0
}

export function computeNavSliceMaxDrawdownBps(navs: readonly number[]): number {
  if (navs.length === 0) return 0
  let peak = navs[0] > 0 ? navs[0] : 1
  let worstDrawdownBps = 0
  for (let i = 0; i < navs.length; i += 1) {
    const nav = Math.max(0, navs[i])
    if (nav > peak) peak = nav
    const ddBps = peak > 0 ? normalizeZero(Math.round(((nav - peak) / peak) * 10_000)) : 0
    if (ddBps < worstDrawdownBps) worstDrawdownBps = ddBps
  }
  return worstDrawdownBps
}

export function computeWalkForwardSplitPure(
  dates: readonly string[],
  navs: readonly number[]
): WalkForwardSplitSummary {
  const n = Math.min(dates.length, navs.length)
  if (n < WALK_FORWARD_MIN_BARS) {
    return {
      splitDate: n > 0 ? (dates[Math.floor(n * 0.7)] ?? dates[n - 1]) : '',
      inSampleReturnBps: 0,
      inSampleSharpe: null,
      outOfSampleReturnBps: 0,
      outOfSampleSharpe: null,
      outOfSampleMaxDrawdownBps: 0,
      degradationRatio: null,
      robustnessVerdict: 'insufficient'
    }
  }

  const splitIdx = clampInt(Math.floor(n * 0.7), 1, n - 1)
  const splitDate = dates[splitIdx]

  // Strictly separate IS (bars 0..splitIdx-1) from OOS (bars splitIdx..n-1 anchored at splitIdx-1 close)
  const isNavs = navs.slice(0, splitIdx)
  const oosNavs = navs.slice(splitIdx - 1)

  const inSampleReturnBps =
    isNavs[0] > 0
      ? normalizeZero(Math.round((isNavs[isNavs.length - 1] / isNavs[0] - 1) * 10_000))
      : 0
  const inSampleSharpe = computeNavSliceSharpe(isNavs)

  const outOfSampleReturnBps =
    oosNavs[0] > 0
      ? normalizeZero(Math.round((oosNavs[oosNavs.length - 1] / oosNavs[0] - 1) * 10_000))
      : 0
  const outOfSampleSharpe = computeNavSliceSharpe(oosNavs)
  const outOfSampleMaxDrawdownBps = computeNavSliceMaxDrawdownBps(oosNavs)

  const degradationRatio =
    inSampleReturnBps > 0 ? roundTo(outOfSampleReturnBps / inSampleReturnBps, 2) : null

  let robustnessVerdict: WalkForwardSplitSummary['robustnessVerdict']
  if (
    inSampleReturnBps > 500 &&
    (outOfSampleReturnBps <= -500 || (degradationRatio !== null && degradationRatio < 0.2))
  ) {
    robustnessVerdict = 'overfit_risk'
  } else if (
    outOfSampleReturnBps > 0 &&
    ((outOfSampleSharpe !== null && outOfSampleSharpe >= 0.5) ||
      (degradationRatio !== null && degradationRatio >= 0.5))
  ) {
    robustnessVerdict = 'robust'
  } else if (outOfSampleReturnBps >= -500) {
    robustnessVerdict = 'moderate'
  } else {
    robustnessVerdict = 'overfit_risk'
  }

  return {
    splitDate,
    inSampleReturnBps,
    inSampleSharpe,
    outOfSampleReturnBps,
    outOfSampleSharpe,
    outOfSampleMaxDrawdownBps,
    degradationRatio,
    robustnessVerdict
  }
}

function downsampleEquityCurve(
  points: readonly QuantBacktestEquityPoint[],
  maxPoints = MAX_EQUITY_CURVE_POINTS
): QuantBacktestEquityPoint[] {
  const n = points.length
  if (n <= maxPoints) return points.slice()
  const out: QuantBacktestEquityPoint[] = []
  const step = (n - 1) / (maxPoints - 1)
  let lastIdx = -1
  for (let i = 0; i < maxPoints; i += 1) {
    const idx = i === maxPoints - 1 ? n - 1 : Math.round(i * step)
    if (idx !== lastIdx && idx >= 0 && idx < n) {
      out.push(points[idx])
      lastIdx = idx
    }
  }
  if (out[out.length - 1] !== points[n - 1]) {
    out[out.length - 1] = points[n - 1]
  }
  return out
}

export function alignBenchmarkNavs(
  dates: readonly string[],
  benchmarkCleanBars: readonly CleanBar[] | null
): Array<number | null> {
  if (!benchmarkCleanBars || benchmarkCleanBars.length < 2 || dates.length < 2) {
    return new Array<number | null>(dates.length).fill(null)
  }

  const byDate = new Map<string, number>()
  for (const b of benchmarkCleanBars) {
    byDate.set(b.barDate, b.close)
  }

  // Forward-fill from latest benchmark close <= each simulation date
  const sortedBench = benchmarkCleanBars
  let benchIdx = 0
  let lastKnown: number | null = null
  const rawCloses: Array<number | null> = new Array(dates.length).fill(null)

  for (let i = 0; i < dates.length; i += 1) {
    const d = dates[i]
    while (benchIdx < sortedBench.length && sortedBench[benchIdx].barDate <= d) {
      lastKnown = sortedBench[benchIdx].close
      benchIdx += 1
    }
    const exact = byDate.get(d)
    rawCloses[i] = exact ?? lastKnown
  }

  const firstValid = rawCloses.find((v) => v !== null && v > 0) ?? null
  if (firstValid === null) {
    return new Array<number | null>(dates.length).fill(null)
  }

  let validCount = 0
  const navs = rawCloses.map((c) => {
    if (c === null || c <= 0) return null
    validCount += 1
    return roundTo(c / firstValid, 6)
  })
  return validCount >= 2 ? navs : new Array<number | null>(dates.length).fill(null)
}

function summarizeCurveMetrics(params: {
  dates: readonly string[]
  rawNavs: readonly number[]
  benchmarkNavs: readonly (number | null)[]
  tradeCount: number
  totalCostBps: number
  winRateBps: number | null
}): CoreBacktestOutput {
  const { dates, rawNavs, benchmarkNavs, tradeCount, totalCostBps, winRateBps } = params
  const n = dates.length
  if (n < 2) return emptyCoreBacktest()

  let peak = rawNavs[0] > 0 ? rawNavs[0] : 1
  let worstDrawdownBps = 0
  const fullCurve: QuantBacktestEquityPoint[] = new Array(n)

  for (let i = 0; i < n; i += 1) {
    const nav = Math.max(0, rawNavs[i])
    if (nav > peak) peak = nav
    const ddBps = peak > 0 ? normalizeZero(Math.round(((nav - peak) / peak) * 10_000)) : 0
    if (ddBps < worstDrawdownBps) worstDrawdownBps = ddBps
    const bench = benchmarkNavs[i]
    fullCurve[i] = {
      date: dates[i],
      strategyNav: roundTo(nav, 6),
      benchmarkNav: bench !== null ? roundTo(bench, 6) : null,
      drawdownBps: ddBps
    }
  }

  const finalNav = rawNavs[n - 1]
  const totalReturn = finalNav - 1
  const totalReturnBps = normalizeZero(Math.round(totalReturn * 10_000))

  const years = Math.max(1, n - 1) / TRADING_DAYS_PER_YEAR
  const cagr = finalNav > 0 ? Math.pow(finalNav, 1 / years) - 1 : -1
  const cagrBps = normalizeZero(Math.round(cagr * 10_000))

  const dailyReturns: number[] = []
  for (let i = 1; i < n; i += 1) {
    const prev = rawNavs[i - 1]
    const curr = rawNavs[i]
    if (prev > 0 && curr > 0) {
      dailyReturns.push(curr / prev - 1)
    }
  }

  let annualizedVolBps: number | null = null
  let sharpeRatio: number | null = null
  if (dailyReturns.length >= 2) {
    const mean = dailyReturns.reduce((acc, r) => acc + r, 0) / dailyReturns.length
    let sumSq = 0
    for (const r of dailyReturns) {
      const diff = r - mean
      sumSq += diff * diff
    }
    const std = Math.sqrt(Math.max(0, sumSq / (dailyReturns.length - 1)))
    const annVol = std * Math.sqrt(TRADING_DAYS_PER_YEAR)
    annualizedVolBps = normalizeZero(Math.round(annVol * 10_000))
    sharpeRatio =
      std > 1e-12 ? roundTo((mean / std) * Math.sqrt(TRADING_DAYS_PER_YEAR), 2) : 0
  }

  const lastBench = fullCurve[n - 1].benchmarkNav
  const firstBench = fullCurve[0].benchmarkNav
  const benchmarkReturnBps =
    lastBench !== null && firstBench !== null && firstBench > 0
      ? normalizeZero(Math.round((lastBench / firstBench - 1) * 10_000))
      : null
  const excessReturnBps =
    benchmarkReturnBps !== null ? normalizeZero(totalReturnBps - benchmarkReturnBps) : null

  return {
    status: 'ok',
    startDate: dates[0],
    endDate: dates[n - 1],
    tradingDays: n,
    totalReturnBps,
    cagrBps,
    benchmarkReturnBps,
    excessReturnBps,
    maxDrawdownBps: worstDrawdownBps,
    annualizedVolBps,
    sharpeRatio,
    winRateBps,
    tradeCount,
    totalCostBps: normalizeZero(totalCostBps),
    equityCurve: downsampleEquityCurve(fullCurve),
    fullDates: dates.slice(),
    fullNavs: rawNavs.slice()
  }
}

function resolveSingleTargetSeries(
  request: QuantBacktestRequest,
  seriesByKey: ReadonlyMap<string, readonly OhlcvBarRecord[]>
): CleanBar[] {
  const candidates: Array<readonly OhlcvBarRecord[] | undefined> = []
  if (request.symbol && request.market) {
    const sym = request.symbol.trim().toUpperCase()
    candidates.push(seriesByKey.get(`${request.market}:${sym}`))
    candidates.push(seriesByKey.get(`${request.market}:${request.symbol.trim()}`))
    if (request.market === 'HK' && /^\d+$/.test(sym)) {
      candidates.push(seriesByKey.get(`HK:${sym.padStart(5, '0')}`))
    }
  }
  if (request.symbol) {
    const sym = request.symbol.trim().toUpperCase()
    candidates.push(seriesByKey.get(sym))
    for (const [k, bars] of seriesByKey.entries()) {
      const upperKey = k.toUpperCase()
      if (upperKey === sym || upperKey.endsWith(`:${sym}`)) {
        candidates.push(bars)
      }
    }
  }
  for (const bars of candidates) {
    if (bars && bars.length > 0) {
      return normalizeCleanBars(bars)
    }
  }
  for (const bars of seriesByKey.values()) {
    const clean = normalizeCleanBars(bars)
    if (clean.length > 0) return clean
  }
  return []
}

function simulateMaTrendCore(params: {
  bars: readonly CleanBar[]
  fastMa: number
  slowMa: number
  oneWayCostRate: number
  benchmarkCleanBars: readonly CleanBar[] | null
}): CoreBacktestOutput {
  const { bars, fastMa, slowMa, oneWayCostRate, benchmarkCleanBars } = params
  if (fastMa >= slowMa || bars.length < slowMa + 10) {
    return emptyCoreBacktest()
  }

  const closes = bars.map((b) => b.close)
  const startIdx = slowMa - 1
  const simDates: string[] = []
  const rawNavs: number[] = []

  // Precompute prefix sums for O(1) SMA lookups
  const prefix = new Float64Array(closes.length + 1)
  for (let i = 0; i < closes.length; i += 1) {
    prefix[i + 1] = prefix[i] + closes[i]
  }
  const smaAt = (idx: number, period: number): number =>
    (prefix[idx + 1] - prefix[idx + 1 - period]) / period

  let nav = 1.0
  let position: 0 | 1 = 0
  let tradeCount = 0
  let totalCostFrac = 0
  let entryNav: number | null = null
  let winTrades = 0
  let closedTrades = 0

  // Record day 0 baseline at 1.0
  simDates.push(bars[startIdx].barDate)
  rawNavs.push(1.0)

  for (let t = startIdx; t < bars.length - 1; t += 1) {
    const fast = smaAt(t, fastMa)
    const slow = smaAt(t, slowMa)
    const desired: 0 | 1 = fast > slow ? 1 : 0

    if (desired !== position) {
      const costFrac = oneWayCostRate
      nav *= Math.max(0, 1 - costFrac)
      totalCostFrac += costFrac
      tradeCount += 1
      if (desired === 1) {
        entryNav = nav
      } else if (entryNav !== null) {
        closedTrades += 1
        if (nav > entryNav) winTrades += 1
        entryNav = null
      }
      position = desired
    }

    if (position === 1) {
      nav *= closes[t + 1] / closes[t]
    }
    simDates.push(bars[t + 1].barDate)
    rawNavs.push(nav)
  }

  if (position === 1 && entryNav !== null) {
    closedTrades += 1
    if (nav > entryNav) winTrades += 1
  }

  const winRateBps =
    closedTrades > 0 ? normalizeZero(Math.round((winTrades / closedTrades) * 10_000)) : null

  const fallbackBench = bars.slice(startIdx)
  const benchNavs = alignBenchmarkNavs(
    simDates,
    benchmarkCleanBars && benchmarkCleanBars.length >= 2 ? benchmarkCleanBars : fallbackBench
  )

  return summarizeCurveMetrics({
    dates: simDates,
    rawNavs,
    benchmarkNavs: benchNavs,
    tradeCount,
    totalCostBps: Math.round(totalCostFrac * 10_000),
    winRateBps
  })
}

const DCA_MS_PER_DAY = 86_400_000
const DCA_DAYS_PER_YEAR = 365
const DCA_XIRR_U_MIN = -12
const DCA_XIRR_U_MAX = 12
const DCA_XIRR_REASONABLE_R_MIN = -0.9999
const DCA_XIRR_REASONABLE_R_MAX = 1000
const MAX_CAUSAL_STALE_GAP_DAYS = 10

function parseIsoDateToUtcDay(dateStr: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr)
  if (!match) return null
  const year = Number.parseInt(match[1], 10)
  const month = Number.parseInt(match[2], 10)
  const day = Number.parseInt(match[3], 10)
  const utcMs = Date.UTC(year, month - 1, day)
  const check = new Date(utcMs)
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() + 1 !== month ||
    check.getUTCDate() !== day
  ) {
    return null
  }
  return Math.floor(utcMs / DCA_MS_PER_DAY)
}

/**
 * Computes exact annualized XIRR (in bps) for a periodic DCA cashflow schedule
 * (all installments as negative cashflows on exact bar dates + terminal value on endDate)
 * using safeguarded Newton-Raphson with bisection fallback in u = ln(1 + r).
 */
function computeDcaXirrBps(
  installmentDates: readonly string[],
  installmentAmount: number,
  endDate: string,
  finalValue: number
): number | null {
  if (!Number.isFinite(finalValue) || finalValue <= 0 || installmentDates.length === 0) {
    return null
  }
  const endDay = parseIsoDateToUtcDay(endDate)
  if (endDay === null) return null

  const byDay = new Map<number, number>()
  for (const d of installmentDates) {
    const day = parseIsoDateToUtcDay(d)
    if (day === null) continue
    byDay.set(day, (byDay.get(day) ?? 0) + installmentAmount)
  }

  const endDayInstallment = byDay.get(endDay) ?? 0
  const terminalNet = finalValue - endDayInstallment
  if (terminalNet <= 0) return null

  const terms: Array<{ yearsToEnd: number; outflow: number }> = []
  let earliestDay = endDay
  for (const [day, outflow] of byDay.entries()) {
    if (day >= endDay || outflow <= 0) continue
    if (day < earliestDay) earliestDay = day
    terms.push({ yearsToEnd: (endDay - day) / DCA_DAYS_PER_YEAR, outflow })
  }
  if (terms.length === 0 || endDay - earliestDay < 7) {
    return null
  }

  // g(u) = terminalNet - sum_i(outflow_i * exp(u * yearsToEnd_i))
  // Strictly monotonically decreasing in u -> guaranteed unique root when bracketed.
  const evalG = (u: number): { g: number; dg: number } => {
    let sum = 0
    let dSum = 0
    for (const term of terms) {
      const exponent = u * term.yearsToEnd
      if (exponent > 700) {
        return { g: Number.NEGATIVE_INFINITY, dg: Number.NEGATIVE_INFINITY }
      }
      const expVal = Math.exp(exponent)
      const weighted = term.outflow * expVal
      sum += weighted
      dSum += weighted * term.yearsToEnd
    }
    return { g: terminalNet - sum, dg: -dSum }
  }

  let lo = DCA_XIRR_U_MIN
  let hi = DCA_XIRR_U_MAX
  const gLo = evalG(lo).g
  const gHi = evalG(hi).g
  if (!Number.isFinite(gLo) || gLo <= 0 || gHi >= 0) {
    return null
  }

  let u = 0
  const tol = 1e-11 * Math.max(1, terminalNet)
  for (let iter = 0; iter < 80; iter += 1) {
    const { g, dg } = evalG(u)
    if (Math.abs(g) <= tol) break
    if (g > 0) {
      lo = u
    } else {
      hi = u
    }
    if (hi - lo <= 1e-12) {
      u = (lo + hi) / 2
      break
    }
    const newton = Number.isFinite(dg) && dg < -1e-15 ? u - g / dg : Number.NaN
    u = Number.isFinite(newton) && newton > lo && newton < hi ? newton : (lo + hi) / 2
  }

  const r = Math.expm1(u)
  if (
    !Number.isFinite(r) ||
    r < DCA_XIRR_REASONABLE_R_MIN ||
    r > DCA_XIRR_REASONABLE_R_MAX
  ) {
    return null
  }
  return normalizeZero(Math.round(r * 10_000))
}

function simulateDcaPeriodicCore(params: {
  bars: readonly CleanBar[]
  intervalDays: number
  oneWayCostRate: number
  benchmarkCleanBars: readonly CleanBar[] | null
}): CoreBacktestOutput {
  const { bars, intervalDays, oneWayCostRate, benchmarkCleanBars } = params
  if (bars.length < Math.max(20, intervalDays + 5)) {
    return {
      ...emptyCoreBacktest(),
      xirrBps: null,
      capitalWeightedReturnBps: null
    }
  }

  const simDates: string[] = []
  const rawNavs: number[] = []
  const lotPrices: number[] = []
  const installmentDates: string[] = []

  let shares = 0
  let totalInvested = 0
  let totalCostCash = 0
  let tradeCount = 0
  let nav = 1.0
  let prevEndValue = 0

  // P1-11: True Time-Weighted Return (TWR) unit NAV chaining so flat-price cash injections
  // produce 0.00% daily return and zero fake drawdown, while preserving exact cost drag.
  for (let t = 0; t < bars.length; t += 1) {
    const bar = bars[t]
    const close = bar.close
    const isInstallmentDay = t % intervalDays === 0

    if (t === 0) {
      const installment = 1.0
      const cost = installment * oneWayCostRate
      const netCash = Math.max(0, installment - cost)
      shares = netCash / close
      totalInvested = installment
      totalCostCash = cost
      tradeCount = 1
      lotPrices.push(close)
      installmentDates.push(bar.barDate)
      nav = 1.0
      // Anchor prevEndValue at day-0 gross installment (1.0) so day-0 buy fee flows into day-1 TWR
      prevEndValue = installment
      simDates.push(bar.barDate)
      rawNavs.push(nav)
      continue
    }

    // Step 1: Value existing holdings BEFORE adding any new installment on day t
    const valueBeforeFlow = shares * close
    if (prevEndValue > 0 && valueBeforeFlow >= 0) {
      nav *= valueBeforeFlow / prevEndValue
    }

    let endValue = valueBeforeFlow

    // Step 2: Add new periodic installment at current TWR NAV with proportional buy-fee drag
    if (isInstallmentDay) {
      const installment = 1.0
      const cost = installment * oneWayCostRate
      const netCash = Math.max(0, installment - cost)
      shares += netCash / close
      totalInvested += installment
      totalCostCash += cost
      tradeCount += 1
      lotPrices.push(close)
      installmentDates.push(bar.barDate)

      const valueAfterFlow = shares * close
      const preFeePostInflowValue = valueBeforeFlow + installment
      if (preFeePostInflowValue > 0 && cost > 0) {
        nav *= Math.max(0, valueAfterFlow / preFeePostInflowValue)
      }
      endValue = valueAfterFlow
    }

    prevEndValue = endValue
    simDates.push(bar.barDate)
    rawNavs.push(nav)
  }

  const finalClose = bars[bars.length - 1].close
  const finalValue = shares * finalClose
  const profitableLots = lotPrices.filter((p) => finalClose > p).length
  const winRateBps =
    lotPrices.length > 0 ? normalizeZero(Math.round((profitableLots / lotPrices.length) * 10_000)) : null

  const totalCostBps =
    totalInvested > 0 ? Math.round((totalCostCash / totalInvested) * 10_000) : 0

  const capitalWeightedReturnBps =
    totalInvested > 0
      ? normalizeZero(Math.round((finalValue / totalInvested - 1) * 10_000))
      : null
  const xirrBps = computeDcaXirrBps(
    installmentDates,
    1.0,
    bars[bars.length - 1].barDate,
    finalValue
  )

  const benchNavs = alignBenchmarkNavs(
    simDates,
    benchmarkCleanBars && benchmarkCleanBars.length >= 2 ? benchmarkCleanBars : bars
  )

  return {
    ...summarizeCurveMetrics({
      dates: simDates,
      rawNavs,
      benchmarkNavs: benchNavs,
      tradeCount,
      totalCostBps,
      winRateBps
    }),
    xirrBps,
    capitalWeightedReturnBps
  }
}

function simulateEtfDualMomentumCore(params: {
  seriesList: ReadonlyArray<{ key: string; bars: readonly CleanBar[] }>
  lookbackDays: number
  rebalanceIntervalDays: number
  oneWayCostRate: number
  benchmarkCleanBars: readonly CleanBar[] | null
}): CoreBacktestOutput {
  const { seriesList, lookbackDays, rebalanceIntervalDays, oneWayCostRate, benchmarkCleanBars } =
    params
  // P1-12: Keep all non-empty series without filtering on future total length,
  // and build a strictly causal forward-filled date grid (zero future lastDate lookahead).
  const activeSeries = seriesList.filter((s) => s.bars.length > 0)
  if (activeSeries.length === 0) {
    return emptyCoreBacktest()
  }

  const dateSet = new Set<string>()
  const closeMaps = activeSeries.map((s) => {
    const map = new Map<string, number>()
    for (const b of s.bars) {
      dateSet.add(b.barDate)
      map.set(b.barDate, b.close)
    }
    return { map }
  })

  const allDates = Array.from(dateSet).sort((a, b) => a.localeCompare(b))
  const m = activeSeries.length
  const alignedMatrix: Array<Array<number | null>> = activeSeries.map(() => [])
  const alignedDates: string[] = []

  const lastClose: Array<number | null> = new Array(m).fill(null)
  const daysSinceExactBar: number[] = new Array(m).fill(0)
  for (const d of allDates) {
    let availableCount = 0
    const row: Array<number | null> = new Array(m).fill(null)
    for (let i = 0; i < m; i += 1) {
      const exact = closeMaps[i].map.get(d)
      if (exact !== undefined) {
        lastClose[i] = exact
        daysSinceExactBar[i] = 0
        row[i] = exact
      } else if (lastClose[i] !== null) {
        daysSinceExactBar[i] += 1
        if (daysSinceExactBar[i] <= MAX_CAUSAL_STALE_GAP_DAYS) {
          row[i] = lastClose[i]
        }
      }
      if (row[i] !== null) availableCount += 1
    }
    // Keep dates where at least 1 asset is active
    if (availableCount > 0) {
      alignedDates.push(d)
      for (let i = 0; i < m; i += 1) {
        alignedMatrix[i].push(row[i])
      }
    }
  }

  // Find earliest simulation start index where at least one asset has `lookbackDays` history
  const shortLookback = Math.max(5, Math.round(lookbackDays / 3))
  let startIdx = -1
  for (let t = lookbackDays; t < alignedDates.length - 10; t += 1) {
    let readyCount = 0
    for (let i = 0; i < m; i += 1) {
      if (
        alignedMatrix[i][t] !== null &&
        alignedMatrix[i][t - shortLookback] !== null &&
        alignedMatrix[i][t - lookbackDays] !== null
      ) {
        readyCount += 1
      }
    }
    if (readyCount > 0) {
      startIdx = t
      break
    }
  }

  if (startIdx < 0 || alignedDates.length - startIdx < 10) {
    return emptyCoreBacktest()
  }

  const simDates: string[] = [alignedDates[startIdx]]
  const rawNavs: number[] = [1.0]

  let nav = 1.0
  let weights = new Array<number>(m).fill(0)
  let tradeCount = 0
  let totalCostFrac = 0
  let periodStartNav: number | null = null
  let activePeriods = 0
  let winningPeriods = 0

  // Equal-weight buy-and-hold fallback benchmark
  const eqBenchNavs: number[] = [1.0]
  let eqBenchNav = 1.0

  for (let t = startIdx; t < alignedDates.length - 1; t += 1) {
    const isRebalanceDay = (t - startIdx) % rebalanceIntervalDays === 0
    if (isRebalanceDay) {
      if (periodStartNav !== null) {
        activePeriods += 1
        if (nav > periodStartNav) winningPeriods += 1
        periodStartNav = null
      }

      // P1-12: Strictly causal ranking using ONLY data <= t (zero t+1 lookahead!)
      let readyAtT = 0
      const ranked: Array<{ idx: number; score: number }> = []
      for (let i = 0; i < m; i += 1) {
        const curr = alignedMatrix[i][t]
        const prevShort = alignedMatrix[i][t - shortLookback]
        const prevLong = alignedMatrix[i][t - lookbackDays]
        if (curr !== null && prevShort !== null && prevLong !== null && prevShort > 0 && prevLong > 0) {
          readyAtT += 1
          const shortRet = curr / prevShort - 1
          const longRet = curr / prevLong - 1
          const comp = shortRet * 0.4 + longRet * 0.6
          if (comp > 0) {
            ranked.push({ idx: i, score: comp })
          }
        }
      }

      ranked.sort((a, b) => b.score - a.score || a.idx - b.idx)
      const dayTopN = readyAtT <= 2 ? 1 : 2
      const selected = ranked.slice(0, dayTopN)
      const targetWeights = new Array<number>(m).fill(0)
      if (selected.length > 0) {
        const w = 1 / selected.length
        for (const s of selected) {
          targetWeights[s.idx] = w
        }
      }

      let tradedFraction = 0
      for (let i = 0; i < m; i += 1) {
        tradedFraction += Math.abs(targetWeights[i] - weights[i])
      }

      if (tradedFraction > 1e-6) {
        const costFrac = tradedFraction * oneWayCostRate
        nav *= Math.max(0, 1 - costFrac)
        totalCostFrac += costFrac
        tradeCount += 1
        weights = targetWeights
      }

      const investedWeight = weights.reduce((acc, w) => acc + w, 0)
      if (investedWeight > 1e-6) {
        periodStartNav = nav
      }
    }

    // Advance one trading day (t -> t+1)
    let portRet = 0
    const nextWeights = new Array<number>(m).fill(0)
    for (let i = 0; i < m; i += 1) {
      const w = weights[i]
      if (w <= 0) continue
      const c0 = alignedMatrix[i][t]
      const c1 = alignedMatrix[i][t + 1]
      const r = c0 !== null && c1 !== null && c0 > 0 ? c1 / c0 - 1 : 0
      portRet += w * r
      nextWeights[i] = w * (1 + r)
    }

    const grossFactor = 1 + portRet
    if (grossFactor > 0) {
      nav *= grossFactor
      for (let i = 0; i < m; i += 1) {
        weights[i] = nextWeights[i] / grossFactor
      }
    } else {
      nav = 0
      weights.fill(0)
    }

    // Equal-weight fallback benchmark step
    let eqSum = 0
    let eqCount = 0
    for (let i = 0; i < m; i += 1) {
      const c0 = alignedMatrix[i][t]
      const c1 = alignedMatrix[i][t + 1]
      if (c0 !== null && c1 !== null && c0 > 0) {
        eqSum += c1 / c0 - 1
        eqCount += 1
      }
    }
    if (eqCount > 0) {
      eqBenchNav *= 1 + eqSum / eqCount
    }

    simDates.push(alignedDates[t + 1])
    rawNavs.push(nav)
    eqBenchNavs.push(eqBenchNav)
  }

  if (periodStartNav !== null) {
    activePeriods += 1
    if (nav > periodStartNav) winningPeriods += 1
  }

  const winRateBps =
    activePeriods > 0 ? normalizeZero(Math.round((winningPeriods / activePeriods) * 10_000)) : null

  const externalBenchNavs = alignBenchmarkNavs(simDates, benchmarkCleanBars)
  const hasExternalBench = externalBenchNavs.some((v) => v !== null)

  return summarizeCurveMetrics({
    dates: simDates,
    rawNavs,
    benchmarkNavs: hasExternalBench ? externalBenchNavs : eqBenchNavs,
    tradeCount,
    totalCostBps: Math.round(totalCostFrac * 10_000),
    winRateBps
  })
}

export function runCostAwareBacktestPure(input: RunCostAwareBacktestInput): QuantBacktestResult {
  const { request, seriesByKey } = input
  const locale: AppLocale = input.locale ?? getAppLocale()
  const isEn = locale === 'en'
  const computedAt = input.nowIso ?? new Date().toISOString()

  const commissionBps = clamp(request.commissionBps ?? 5, 0, 500)
  const slippageBps = clamp(request.slippageBps ?? 10, 0, 500)
  const totalOneWayCostBps = commissionBps + slippageBps
  const oneWayCostRate = totalOneWayCostBps / 10_000

  const benchmarkCleanBars =
    input.benchmarkBars && input.benchmarkBars.length > 0
      ? normalizeCleanBars(input.benchmarkBars)
      : null

  let disclaimer = isEn
    ? 'Historical backtest is for deterministic rule and cost-sensitivity research only; past performance does not guarantee future results and is not investment advice.'
    : '历史回测仅用于确定性规则纪律检验与成本敏感性研究，不代表未来表现，亦不构成任何投资建议。'

  let core: CoreBacktestOutput
  const parameterStability: QuantBacktestSensitivityCell[] = []
  let splitJumpCount = 0

  if (request.strategyId === 'ma_trend_filter') {
    const targetBars = resolveSingleTargetSeries(request, seriesByKey)
    splitJumpCount = detectSplitLikeDailyJumps(targetBars).length
    const fastMa = clampInt(request.fastMa ?? 20, 3, 120)
    const slowMa = clampInt(request.slowMa ?? 60, fastMa + 2, 250)

    core = simulateMaTrendCore({
      bars: targetBars,
      fastMa,
      slowMa,
      oneWayCostRate,
      benchmarkCleanBars
    })

    const fastGrid = makeThreeDistinct(fastMa - 5, fastMa, fastMa + 5, 3, 100)
    const minSlow = Math.max(fastGrid[2] + 5, 15)
    const slowGrid = makeThreeDistinct(slowMa - 15, slowMa, slowMa + 15, minSlow, 250)

    for (const a of fastGrid) {
      for (const b of slowGrid) {
        const res = simulateMaTrendCore({
          bars: targetBars,
          fastMa: a,
          slowMa: b,
          oneWayCostRate,
          benchmarkCleanBars
        })
        parameterStability.push({
          paramLabel: `MA${a}/${b}`,
          paramValueA: a,
          paramValueB: b,
          cagrBps: res.cagrBps,
          sharpeRatio: res.sharpeRatio,
          maxDrawdownBps: res.maxDrawdownBps
        })
      }
    }
  } else if (request.strategyId === 'dca_periodic') {
    const targetBars = resolveSingleTargetSeries(request, seriesByKey)
    splitJumpCount = detectSplitLikeDailyJumps(targetBars).length
    const intervalDays = clampInt(request.rebalanceIntervalDays ?? 20, 5, 120)

    core = simulateDcaPeriodicCore({
      bars: targetBars,
      intervalDays,
      oneWayCostRate,
      benchmarkCleanBars
    })

    const intervalGrid = makeThreeDistinct(
      Math.round(intervalDays * 0.5),
      intervalDays,
      Math.round(intervalDays * 1.5),
      5,
      120
    )
    const baseCostInt = Math.round(totalOneWayCostBps)
    const costGrid = makeThreeDistinct(
      Math.max(0, baseCostInt - 10),
      baseCostInt,
      baseCostInt + 15,
      0,
      500
    )

    for (const a of intervalGrid) {
      for (const b of costGrid) {
        const res = simulateDcaPeriodicCore({
          bars: targetBars,
          intervalDays: a,
          oneWayCostRate: b / 10_000,
          benchmarkCleanBars
        })
        parameterStability.push({
          paramLabel: `${a}d / ${b}bps`,
          paramValueA: a,
          paramValueB: b,
          cagrBps: res.cagrBps,
          sharpeRatio: res.sharpeRatio,
          maxDrawdownBps: res.maxDrawdownBps
        })
      }
    }
  } else {
    // etf_dual_momentum
    const seriesList: Array<{ key: string; bars: CleanBar[] }> = []
    if (request.universe && request.universe.length > 0) {
      const seen = new Set<string>()
      for (const item of request.universe) {
        const symUpper = item.symbol.trim().toUpperCase()
        const exactKey = `${item.market}:${symUpper}`
        const hkPaddedKey =
          item.market === 'HK' && /^\d+$/.test(symUpper)
            ? `HK:${symUpper.padStart(5, '0')}`
            : exactKey
        const foundBars =
          seriesByKey.get(exactKey) ??
          seriesByKey.get(hkPaddedKey) ??
          seriesByKey.get(symUpper)
        if (foundBars && foundBars.length > 0 && !seen.has(hkPaddedKey)) {
          seen.add(hkPaddedKey)
          seriesList.push({ key: hkPaddedKey, bars: normalizeCleanBars(foundBars) })
        }
      }
    }
    if (seriesList.length === 0) {
      for (const [key, bars] of seriesByKey.entries()) {
        const clean = normalizeCleanBars(bars)
        if (clean.length > 0) {
          seriesList.push({ key, bars: clean })
        }
      }
    }

    const lookbackDays = clampInt(request.lookbackDays ?? 60, 10, 200)
    const rebalanceIntervalDays = clampInt(request.rebalanceIntervalDays ?? 20, 5, 120)
    for (const s of seriesList) {
      splitJumpCount += detectSplitLikeDailyJumps(s.bars).length
    }

    core = simulateEtfDualMomentumCore({
      seriesList,
      lookbackDays,
      rebalanceIntervalDays,
      oneWayCostRate,
      benchmarkCleanBars
    })

    const lbGrid = makeThreeDistinct(
      Math.round(lookbackDays * 0.7),
      lookbackDays,
      Math.round(lookbackDays * 1.3),
      15,
      180
    )
    const rbGrid = makeThreeDistinct(
      Math.round(rebalanceIntervalDays * 0.5),
      rebalanceIntervalDays,
      Math.round(rebalanceIntervalDays * 1.5),
      5,
      90
    )

    for (const a of lbGrid) {
      for (const b of rbGrid) {
        const res = simulateEtfDualMomentumCore({
          seriesList,
          lookbackDays: a,
          rebalanceIntervalDays: b,
          oneWayCostRate,
          benchmarkCleanBars
        })
        parameterStability.push({
          paramLabel: `LB${a}d / R${b}d`,
          paramValueA: a,
          paramValueB: b,
          cagrBps: res.cagrBps,
          sharpeRatio: res.sharpeRatio,
          maxDrawdownBps: res.maxDrawdownBps
        })
      }
    }
  }

  if (splitJumpCount > 0) {
    disclaimer = isEn
      ? `${disclaimer} Warning: detected ${splitJumpCount} split-like daily price jump(s) in input bars; verify QFQ adjustment.`
      : `${disclaimer} 提示：输入日线中检测到 ${splitJumpCount} 处疑似未复权除权跳变，请核验前复权数据。`
  }

  const walkForward: WalkForwardSplitSummary | undefined =
    request.enableWalkForward === true
      ? core.status === 'ok'
        ? computeWalkForwardSplitPure(core.fullDates, core.fullNavs)
        : computeWalkForwardSplitPure([], [])
      : undefined

  return {
    strategyId: request.strategyId,
    status: core.status,
    startDate: core.startDate,
    endDate: core.endDate,
    tradingDays: core.tradingDays,
    totalReturnBps: core.totalReturnBps,
    cagrBps: core.cagrBps,
    ...(core.xirrBps !== undefined ? { xirrBps: core.xirrBps } : {}),
    ...(core.capitalWeightedReturnBps !== undefined
      ? { capitalWeightedReturnBps: core.capitalWeightedReturnBps }
      : {}),
    benchmarkReturnBps: core.benchmarkReturnBps,
    excessReturnBps: core.excessReturnBps,
    maxDrawdownBps: core.maxDrawdownBps,
    annualizedVolBps: core.annualizedVolBps,
    sharpeRatio: core.sharpeRatio,
    winRateBps: core.winRateBps,
    tradeCount: core.tradeCount,
    totalCostBps: core.totalCostBps,
    equityCurve: core.equityCurve,
    parameterStability,
    ...(walkForward !== undefined ? { walkForward } : {}),
    disclaimer,
    computedAt
  }
}
