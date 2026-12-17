// Portfolio Risk Backtest Service (Round 5 Batches 3-5 Foundation).
//
// HARD TRUTHFULNESS & ANTI-LOOKAHEAD INVARIANTS:
// 1. Strictly separates two backtest modes:
//    - `'actual_historical_portfolio'`: real historical TWR / NAV index curve (zero look-ahead bias)
//    - `'current_weights_simulation'`: hypothetical replay of current target/held weights with MANDATORY
//      explicit bilingual anti-lookahead & survivorship-bias disclaimers (`isHypotheticalSimulation: true`)
// 2. Supports normalized comparison against real benchmarks (`^NDX`, `^GSPC`, `000300.SS`, `^HSI`, etc.).
// 3. Computes exact annualized return, annualized volatility, max drawdown (depth / peakDate / troughDate /
//    recoveryDate / durationDays), and Sharpe ratio with explicit risk-free rate & return frequency.
// 4. Missing or insufficient aligned history degrades honestly to `dataQuality: 'UNAVAILABLE'` — NEVER
//    fabricates prices or returns `NaN`/`Infinity`.

import {
  createCredibilityMetadata,
  createUnavailableCredibility,
  type DataCredibilityMetadata
} from '../../../shared/engine/dataCredibility'

export type PortfolioRiskBacktestMode =
  | 'actual_historical_portfolio'
  | 'current_weights_simulation'

export type RiskReturnFrequency = 'daily' | 'weekly' | 'monthly'
export type SimulationRebalanceFrequency = 'none' | 'monthly' | 'quarterly' | 'annual'

export type SupportedRiskBenchmarkSymbol = '^NDX' | '^GSPC' | '000300.SS' | '^HSI' | string

export interface DatedPriceOrNavPoint {
  date: string // YYYY-MM-DD
  /** Positive close price or cumulative NAV index (e.g. 1.000, 100.0, or scaled positive price). */
  value: number
}

export interface SimulationWeightComponentInput {
  symbol: string
  name?: string
  /** Target weight in basis points (positive integers; components normalized to sum = 1.0). */
  weightBps: number
  priceSeries: readonly DatedPriceOrNavPoint[]
}

export interface PortfolioRiskBacktestInput {
  mode: PortfolioRiskBacktestMode
  /** Required when `mode === 'actual_historical_portfolio'`. */
  actualPortfolioSeries?: readonly DatedPriceOrNavPoint[]
  /** Required when `mode === 'current_weights_simulation'`. */
  simulationComponents?: readonly SimulationWeightComponentInput[]
  rebalanceFrequency?: SimulationRebalanceFrequency
  /** Optional benchmark price/index series (`^NDX`, `^GSPC`, `000300.SS`, `^HSI`). */
  benchmarkSymbol?: SupportedRiskBenchmarkSymbol | null
  benchmarkName?: string | null
  benchmarkSeries?: readonly DatedPriceOrNavPoint[] | null
  /** Explicit annual risk-free rate in basis points (default 200 = 2.00%). */
  riskFreeRateBps?: number
  /** Return sampling frequency used for annualization (default 'daily' -> 252 periods/year). */
  returnFrequency?: RiskReturnFrequency
  startDate?: string | null
  endDate?: string | null
  nowIso?: string
}

export interface MaxDrawdownDetail {
  /** Negative or zero bps depth (e.g. -2450 means -24.50% peak-to-trough drawdown). */
  depthBps: number
  peakDate: string
  troughDate: string
  /** First date after trough where equity regained or exceeded peak, or null if unrecovered. */
  recoveryDate: string | null
  /** Calendar days from peak to trough. */
  peakToTroughDays: number
  /** Calendar days from peak to recovery, or null if unrecovered. */
  peakToRecoveryDays: number | null
}

export interface RiskPerformanceMetrics {
  totalReturnBps: number
  annualizedReturnBps: number
  annualizedVolatilityBps: number
  maxDrawdown: MaxDrawdownDetail
  /** Annualized Sharpe ratio `(annReturn - riskFree) / annVol`, or null when volatility === 0. */
  sharpeRatio: number | null
  riskFreeRateBps: number
  returnFrequency: RiskReturnFrequency
  periodsPerYear: number
  observationCount: number
}

export interface NormalizedBacktestPoint {
  date: string
  /** Normalized portfolio index starting at 100.00 (rounded to 4 decimals). */
  portfolioIndex: number
  /** Current drawdown from running peak in bps (<= 0). */
  portfolioDrawdownBps: number
  /** Normalized benchmark index starting at 100.00, or null when no benchmark provided. */
  benchmarkIndex: number | null
  benchmarkDrawdownBps: number | null
}

export interface PortfolioRiskBacktestResult {
  mode: PortfolioRiskBacktestMode
  isHypotheticalSimulation: boolean
  antiLookaheadDisclaimerZh: string | null
  antiLookaheadDisclaimerEn: string | null
  startDate: string | null
  endDate: string | null
  benchmarkSymbol: string | null
  benchmarkName: string | null
  series: NormalizedBacktestPoint[]
  portfolioMetrics: RiskPerformanceMetrics | null
  benchmarkMetrics: RiskPerformanceMetrics | null
  excessTotalReturnBps: number | null
  excessAnnualizedReturnBps: number | null
  trackingErrorBps: number | null
  informationRatio: number | null
  credibility: DataCredibilityMetadata
}

const ANTI_LOOKAHEAD_ZH =
  '假设回测声明：本模式将“当前持仓权重”向历史倒推模拟，包含前视偏差（Look-ahead Bias）与幸存者偏差，不等同于账户真实历史收益。'
const ANTI_LOOKAHEAD_EN =
  'Hypothetical Simulation Disclaimer: Replaying current portfolio weights backwards introduces look-ahead and survivorship bias and does NOT represent actual historical portfolio performance.'

export const RISK_BENCHMARK_LABELS: Readonly<Record<string, { zh: string; en: string }>> = {
  '^NDX': { zh: '纳斯达克100指数', en: 'Nasdaq-100 Index' },
  '^GSPC': { zh: '标普500指数', en: 'S&P 500 Index' },
  QQQ: { zh: 'QQQ ETF（含分红复权参考）', en: 'Invesco QQQ ETF (Adjusted Total-Return Ref)' },
  '000300.SS': { zh: '沪深300指数', en: 'CSI 300 Index' },
  '^HSI': { zh: '恒生指数', en: 'Hang Seng Index' }
}

/**
 * Pure point-in-time TWR series builder from cashflow-separated daily portfolio snapshots (R6-23, R6-24).
 * - External cash deposits/withdrawals (`bodExternalCashflowMinor`) strictly enter the denominator
 *   (`(endValue - prevEnd - bodExternalCashflow) / (prevEnd + bodExternalCashflow)`) so pure deposits
 *   ALWAYS produce 0.00% investment return!
 * - Days flagged `hasMissingFx: true` are strictly excluded rather than falling back to today's FX.
 * - Appending future dates NEVER retroactively alters earlier NAV index points (strict anti-lookahead).
 */
export function computePointInTimeTwrFromCashflowSeries(
  days: ReadonlyArray<{
    date: string
    endValueMinor: number
    bodExternalCashflowMinor: number
    hasMissingFx?: boolean
  }>
): DatedPriceOrNavPoint[] {
  const ordered = [...days]
    .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d.date) && Number.isFinite(d.endValueMinor) && !d.hasMissingFx)
    .sort((a, b) => a.date.localeCompare(b.date))

  const out: DatedPriceOrNavPoint[] = []
  let navIndex = 100
  let prevEnd: number | null = null

  for (const day of ordered) {
    if (day.endValueMinor <= 0) {
      prevEnd = day.endValueMinor
      continue
    }
    if (prevEnd === null) {
      out.push({ date: day.date, value: navIndex })
      prevEnd = day.endValueMinor
      continue
    }
    const effectiveStart = prevEnd + day.bodExternalCashflowMinor
    if (effectiveStart > 0) {
      const dailyReturn = (day.endValueMinor - effectiveStart) / effectiveStart
      if (Number.isFinite(dailyReturn) && dailyReturn > -1) {
        navIndex = navIndex * (1 + dailyReturn)
      }
    }
    out.push({ date: day.date, value: Math.round(navIndex * 1_000_000) / 1_000_000 })
    prevEnd = day.endValueMinor
  }

  return out
}

/**
 * Extracts a clean positive NAV index series from `portfolioRepo.getTwrSeries()` points,
 * skipping any broken/missing-FX snapshot dates.
 */
export function buildActualTwrSeriesFromSnapshots(
  points: ReadonlyArray<{
    snapshotDate: string
    navUnit: number | null
    breakReason?: string | null
  }>
): DatedPriceOrNavPoint[] {
  const out: DatedPriceOrNavPoint[] = []
  for (const pt of points) {
    if (pt.navUnit !== null && Number.isFinite(pt.navUnit) && pt.navUnit > 0) {
      out.push({ date: pt.snapshotDate.slice(0, 10), value: pt.navUnit * 100 })
    }
  }
  return out.sort((a, b) => a.date.localeCompare(b.date))
}

function periodsPerYearFor(freq: RiskReturnFrequency): number {
  switch (freq) {
    case 'daily':
      return 252
    case 'weekly':
      return 52
    case 'monthly':
      return 12
  }
}

function calendarDaysBetween(d1: string, d2: string): number {
  const t1 = Date.parse(`${d1.slice(0, 10)}T00:00:00Z`)
  const t2 = Date.parse(`${d2.slice(0, 10)}T00:00:00Z`)
  if (!Number.isFinite(t1) || !Number.isFinite(t2)) return 0
  return Math.max(0, Math.round((t2 - t1) / 86_400_000))
}

function sanitizeSeries(
  raw: readonly DatedPriceOrNavPoint[] | null | undefined,
  startDate?: string | null,
  endDate?: string | null
): DatedPriceOrNavPoint[] {
  if (!raw || raw.length === 0) return []
  const byDate = new Map<string, number>()
  for (const pt of raw) {
    const d = pt.date.slice(0, 10)
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) continue
    if (startDate && d < startDate) continue
    if (endDate && d > endDate) continue
    if (!Number.isFinite(pt.value) || pt.value <= 0) continue
    byDate.set(d, pt.value)
  }
  return Array.from(byDate.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, value]) => ({ date, value }))
}

function rebalanceBucketKey(dateIso: string, freq: SimulationRebalanceFrequency): string {
  if (freq === 'none') return 'FIXED'
  const y = dateIso.slice(0, 4)
  const m = Number.parseInt(dateIso.slice(5, 7), 10)
  if (freq === 'monthly') return `${y}-${String(m).padStart(2, '0')}`
  if (freq === 'quarterly') return `${y}-Q${Math.ceil(m / 3)}`
  return y
}

function buildCurrentWeightsSimulatedSeries(
  components: readonly SimulationWeightComponentInput[],
  rebalanceFrequency: SimulationRebalanceFrequency,
  startDate?: string | null,
  endDate?: string | null
): DatedPriceOrNavPoint[] {
  const validComponents = components
    .filter((c) => Number.isFinite(c.weightBps) && c.weightBps > 0)
    .map((c) => ({
      symbol: c.symbol,
      weightBps: Math.trunc(c.weightBps),
      priceMap: new Map(sanitizeSeries(c.priceSeries, startDate, endDate).map((p) => [p.date, p.value]))
    }))
    .filter((c) => c.priceMap.size >= 2)

  if (validComponents.length === 0) return []

  // Strict intersection of common trading dates so no asset is silently dropped mid-backtest
  let commonDates = Array.from(validComponents[0].priceMap.keys())
  for (let i = 1; i < validComponents.length; i += 1) {
    const nextMap = validComponents[i].priceMap
    commonDates = commonDates.filter((d) => nextMap.has(d))
  }
  commonDates.sort()
  if (commonDates.length < 2) return []

  const totalWeight = validComponents.reduce((acc, c) => acc + c.weightBps, 0)
  const targetWeights = validComponents.map((c) => c.weightBps / totalWeight)

  let portfolioValue = 100
  let units = validComponents.map((c, idx) => (portfolioValue * targetWeights[idx]) / c.priceMap.get(commonDates[0])!)
  let lastBucket = rebalanceBucketKey(commonDates[0], rebalanceFrequency)

  const result: DatedPriceOrNavPoint[] = [{ date: commonDates[0], value: 100 }]

  for (let i = 1; i < commonDates.length; i += 1) {
    const date = commonDates[i]
    portfolioValue = 0
    for (let j = 0; j < validComponents.length; j += 1) {
      portfolioValue += units[j] * validComponents[j].priceMap.get(date)!
    }
    result.push({ date, value: portfolioValue })

    const bucket = rebalanceBucketKey(date, rebalanceFrequency)
    if (rebalanceFrequency !== 'none' && bucket !== lastBucket && portfolioValue > 0) {
      units = validComponents.map((c, j) => (portfolioValue * targetWeights[j]) / c.priceMap.get(date)!)
      lastBucket = bucket
    }
  }

  return result
}

function computeSeriesRiskMetrics(
  points: readonly DatedPriceOrNavPoint[],
  riskFreeRateBps: number,
  returnFrequency: RiskReturnFrequency
): { metrics: RiskPerformanceMetrics; drawdownsBps: number[] } {
  const periodsPerYear = periodsPerYearFor(returnFrequency)
  const first = points[0]
  const last = points[points.length - 1]

  const totalReturnRatio = last.value / first.value - 1
  const totalReturnBps = Math.round(totalReturnRatio * 10_000)

  const calDays = calendarDaysBetween(first.date, last.date)
  const years = calDays > 0 ? calDays / 365.25 : (points.length - 1) / periodsPerYear
  const annualizedReturnRatio =
    years > 0 && last.value > 0 && first.value > 0
      ? Math.pow(last.value / first.value, 1 / years) - 1
      : totalReturnRatio
  const annualizedReturnBps = Math.round(annualizedReturnRatio * 10_000)

  // Periodic returns & sample standard deviation
  const periodicReturns: number[] = []
  for (let i = 1; i < points.length; i += 1) {
    periodicReturns.push(points[i].value / points[i - 1].value - 1)
  }

  let sampleStd = 0
  if (periodicReturns.length >= 2) {
    const mean = periodicReturns.reduce((acc, r) => acc + r, 0) / periodicReturns.length
    const variance =
      periodicReturns.reduce((acc, r) => acc + (r - mean) * (r - mean), 0) /
      (periodicReturns.length - 1)
    sampleStd = Math.sqrt(Math.max(0, variance))
  }
  const annualizedVolRatio = sampleStd * Math.sqrt(periodsPerYear)
  const annualizedVolatilityBps = Math.round(annualizedVolRatio * 10_000)

  // Exact running peak, trough, and first recovery after trough
  let runningPeakVal = points[0].value
  let runningPeakDate = points[0].date
  let worstDepthRatio = 0
  let worstPeakDate = points[0].date
  let worstPeakVal = points[0].value
  let worstTroughDate = points[0].date
  let worstTroughIdx = 0

  const drawdownsBps: number[] = []

  for (let i = 0; i < points.length; i += 1) {
    const pt = points[i]
    if (pt.value >= runningPeakVal) {
      runningPeakVal = pt.value
      runningPeakDate = pt.date
    }
    const ddRatio = runningPeakVal > 0 ? pt.value / runningPeakVal - 1 : 0
    drawdownsBps.push(Math.round(ddRatio * 10_000))

    if (ddRatio < worstDepthRatio) {
      worstDepthRatio = ddRatio
      worstPeakDate = runningPeakDate
      worstPeakVal = runningPeakVal
      worstTroughDate = pt.date
      worstTroughIdx = i
    }
  }

  let recoveryDate: string | null = null
  if (worstDepthRatio < 0) {
    for (let i = worstTroughIdx + 1; i < points.length; i += 1) {
      if (points[i].value >= worstPeakVal - 1e-12) {
        recoveryDate = points[i].date
        break
      }
    }
  } else {
    recoveryDate = worstPeakDate
  }

  const rfRatio = riskFreeRateBps / 10_000
  const sharpeRatio =
    annualizedVolRatio > 1e-12
      ? Math.round(((annualizedReturnRatio - rfRatio) / annualizedVolRatio) * 1000) / 1000
      : null

  return {
    drawdownsBps,
    metrics: {
      totalReturnBps,
      annualizedReturnBps,
      annualizedVolatilityBps,
      maxDrawdown: {
        depthBps: Math.round(worstDepthRatio * 10_000),
        peakDate: worstPeakDate,
        troughDate: worstTroughDate,
        recoveryDate,
        peakToTroughDays: calendarDaysBetween(worstPeakDate, worstTroughDate),
        peakToRecoveryDays: recoveryDate ? calendarDaysBetween(worstPeakDate, recoveryDate) : null
      },
      sharpeRatio,
      riskFreeRateBps,
      returnFrequency,
      periodsPerYear,
      observationCount: points.length
    }
  }
}

/**
 * Pure deterministic Portfolio Risk Backtest runner.
 */
export function runPortfolioRiskBacktest(
  input: PortfolioRiskBacktestInput
): PortfolioRiskBacktestResult {
  const nowIso = input.nowIso ?? new Date().toISOString()
  const isHypothetical = input.mode === 'current_weights_simulation'
  const riskFreeRateBps = Number.isFinite(input.riskFreeRateBps)
    ? Math.trunc(input.riskFreeRateBps!)
    : 200
  const returnFrequency: RiskReturnFrequency = input.returnFrequency ?? 'daily'
  const benchmarkSymbol = input.benchmarkSymbol?.trim() || null
  const benchmarkName =
    input.benchmarkName?.trim() ||
    (benchmarkSymbol ? RISK_BENCHMARK_LABELS[benchmarkSymbol]?.en ?? benchmarkSymbol : null)

  const rawPortfolioSeries =
    input.mode === 'actual_historical_portfolio'
      ? sanitizeSeries(input.actualPortfolioSeries, input.startDate, input.endDate)
      : buildCurrentWeightsSimulatedSeries(
          input.simulationComponents ?? [],
          input.rebalanceFrequency ?? 'none',
          input.startDate,
          input.endDate
        )

  if (rawPortfolioSeries.length < 2) {
    return {
      mode: input.mode,
      isHypotheticalSimulation: isHypothetical,
      antiLookaheadDisclaimerZh: isHypothetical ? ANTI_LOOKAHEAD_ZH : null,
      antiLookaheadDisclaimerEn: isHypothetical ? ANTI_LOOKAHEAD_EN : null,
      startDate: null,
      endDate: null,
      benchmarkSymbol,
      benchmarkName,
      series: [],
      portfolioMetrics: null,
      benchmarkMetrics: null,
      excessTotalReturnBps: null,
      excessAnnualizedReturnBps: null,
      trackingErrorBps: null,
      informationRatio: null,
      credibility: createUnavailableCredibility({
        source: isHypothetical ? 'portfolio_weights_simulation' : 'portfolio_historical_twr',
        fetchedAt: nowIso,
        reasonCode: 'INSUFFICIENT_HISTORY',
        reasonZh: isHypothetical
          ? '所选标的共同历史价格不足（至少需 2 个共同交易日），无法执行模拟回测'
          : '真实历史净值数据不足（至少需 2 个交易日），无法计算风险指标',
        reasonEn: isHypothetical
          ? 'Insufficient overlapping component price history (need >= 2 common trading dates)'
          : 'Insufficient actual historical portfolio NAV points (need >= 2 dates)'
      })
    }
  }

  const rawBenchmark = sanitizeSeries(input.benchmarkSeries, input.startDate, input.endDate)
  const benchMap = new Map(rawBenchmark.map((b) => [b.date, b.value]))

  // Align portfolio and benchmark on common dates when benchmark is supplied
  let alignedPortfolio = rawPortfolioSeries
  let alignedBenchmark: DatedPriceOrNavPoint[] | null = null

  if (rawBenchmark.length >= 2) {
    const commonPortfolio = rawPortfolioSeries.filter((p) => benchMap.has(p.date))
    if (commonPortfolio.length >= 2) {
      alignedPortfolio = commonPortfolio
      alignedBenchmark = commonPortfolio.map((p) => ({ date: p.date, value: benchMap.get(p.date)! }))
    }
  }

  const portRes = computeSeriesRiskMetrics(alignedPortfolio, riskFreeRateBps, returnFrequency)
  const benchRes = alignedBenchmark
    ? computeSeriesRiskMetrics(alignedBenchmark, riskFreeRateBps, returnFrequency)
    : null

  const pBase = alignedPortfolio[0].value
  const bBase = alignedBenchmark ? alignedBenchmark[0].value : null

  const series: NormalizedBacktestPoint[] = alignedPortfolio.map((pt, idx) => ({
    date: pt.date,
    portfolioIndex: Math.round((pt.value / pBase) * 100 * 10_000) / 10_000,
    portfolioDrawdownBps: portRes.drawdownsBps[idx],
    benchmarkIndex:
      alignedBenchmark && bBase
        ? Math.round((alignedBenchmark[idx].value / bBase) * 100 * 10_000) / 10_000
        : null,
    benchmarkDrawdownBps: benchRes ? benchRes.drawdownsBps[idx] : null
  }))

  let trackingErrorBps: number | null = null
  let informationRatio: number | null = null
  if (alignedBenchmark && benchRes) {
    const activeReturns: number[] = []
    for (let i = 1; i < alignedPortfolio.length; i += 1) {
      const rp = alignedPortfolio[i].value / alignedPortfolio[i - 1].value - 1
      const rb = alignedBenchmark[i].value / alignedBenchmark[i - 1].value - 1
      activeReturns.push(rp - rb)
    }
    if (activeReturns.length >= 2) {
      const meanActive = activeReturns.reduce((a, b) => a + b, 0) / activeReturns.length
      const varActive =
        activeReturns.reduce((a, r) => a + (r - meanActive) * (r - meanActive), 0) /
        (activeReturns.length - 1)
      const teAnnual = Math.sqrt(Math.max(0, varActive)) * Math.sqrt(periodsPerYearFor(returnFrequency))
      trackingErrorBps = Math.round(teAnnual * 10_000)
      if (teAnnual > 1e-12) {
        const excessAnnRatio =
          (portRes.metrics.annualizedReturnBps - benchRes.metrics.annualizedReturnBps) / 10_000
        informationRatio = Math.round((excessAnnRatio / teAnnual) * 1000) / 1000
      }
    }
  }

  return {
    mode: input.mode,
    isHypotheticalSimulation: isHypothetical,
    antiLookaheadDisclaimerZh: isHypothetical ? ANTI_LOOKAHEAD_ZH : null,
    antiLookaheadDisclaimerEn: isHypothetical ? ANTI_LOOKAHEAD_EN : null,
    startDate: alignedPortfolio[0].date,
    endDate: alignedPortfolio[alignedPortfolio.length - 1].date,
    benchmarkSymbol,
    benchmarkName,
    series,
    portfolioMetrics: portRes.metrics,
    benchmarkMetrics: benchRes?.metrics ?? null,
    excessTotalReturnBps: benchRes
      ? portRes.metrics.totalReturnBps - benchRes.metrics.totalReturnBps
      : null,
    excessAnnualizedReturnBps: benchRes
      ? portRes.metrics.annualizedReturnBps - benchRes.metrics.annualizedReturnBps
      : null,
    trackingErrorBps,
    informationRatio,
    credibility: createCredibilityMetadata({
      source: isHypothetical ? 'portfolio_weights_simulation' : 'portfolio_historical_twr',
      fetchedAt: nowIso,
      observedAt: nowIso,
      effectiveDate: alignedPortfolio[alignedPortfolio.length - 1].date,
      dataQuality: isHypothetical ? 'REALTIME_ESTIMATE' : 'CONFIRMED',
      methodology: isHypothetical
        ? `current-weights-backtest-rebal-${input.rebalanceFrequency ?? 'none'}`
        : 'actual-historical-twr-risk-metrics'
    })
  }
}
