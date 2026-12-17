// Custom & Backtestable Declarative Strategy Indicator Precomputation and Evaluators.
// Extracted from strategyRegistry.ts for modular maintainability (zero behavior change).
// Zero Electron, DOM, SQLite, or Node-FS dependencies.

import { getAppLocale } from '../i18n/locale'
import type { AppLocale } from '../i18n/types'
import type {
  DeclarativeStrategyId,
  FundamentalsSnapshotRecord,
  OhlcvBarRecord
} from '../types/domain'
import {
  BUILTIN_DECLARATIVE_STRATEGIES,
  EPS,
  clamp,
  isFiniteNumber,
  normalizeConfirmedBars,
  roundTo,
  type DeclarativeStrategyCategory,
  type EvaluateDeclarativeStrategiesInput,
  type NormalizedConfirmedBar
} from './strategyRegistryBuiltins'
import {
  BUILTIN_STRATEGY_ID_SET,
  customStrategyDefinitionSchema,
  type CustomStrategyDefinition,
  type CustomStrategyMetric,
  type CustomStrategyRule
} from './strategyRegistryCustom'

// ---------------------------------------------------------------------------
// Optional Pure Zero-Eval Evaluator for Custom Declarative Strategies
// ---------------------------------------------------------------------------

export interface CustomStrategyEvaluation {
  strategyId: string
  name: string
  category: DeclarativeStrategyCategory
  source: 'custom'
  triggered: boolean
  score: number
  confidence: 'high' | 'medium' | 'low'
  evidence: string[]
  invalidation: string
  missingDataNotes: string[]
}

// ---------------------------------------------------------------------------
// v1.7.0: O(N) Zero-Lookahead Bar-by-Bar Indicator Series, Custom Bar Signals,
// and Unified Built-in + Custom Backtestable Declarative Strategy Adapter
// ---------------------------------------------------------------------------

export interface PrecomputedBarIndicatorSeries {
  dates: string[]
  opens: number[]
  highs: number[]
  lows: number[]
  closes: number[]
  volumes: Array<number | null>
  ma5: Array<number | null>
  ma10: Array<number | null>
  ma20: Array<number | null>
  ma60: Array<number | null>
  biasMa5Pct: Array<number | null>
  biasMa20Pct: Array<number | null>
  rsi14: Array<number | null>
  macdDif: Array<number | null>
  macdDea: Array<number | null>
  macdHist: Array<number | null>
  bollUpper: Array<number | null>
  bollMid: Array<number | null>
  bollLower: Array<number | null>
  bollPositionPct: Array<number | null>
  bollWidthPct: Array<number | null>
  bollWidthPercentile60d: Array<number | null>
  atr14: Array<number | null>
  atrPct: Array<number | null>
  volumeRatio5d: Array<number | null>
  volumeRatio20d: Array<number | null>
  high20d: Array<number | null>
  low10d: Array<number | null>
  low20d: Array<number | null>
  high60d: Array<number | null>
  breakout20dPct: Array<number | null>
  breakout60dPct: Array<number | null>
  drawdown60dPct: Array<number | null>
  drawdown180dPct: Array<number | null>
  annualizedVolPct: Array<number | null>
}

export type CustomStrategySimulationMode = 'historical_strict' | 'static_fundamental_scenario'

export interface PointInTimeFundamentalRecord {
  /** ISO date (YYYY-MM-DD) or ISO timestamp when this fundamental data became publicly available */
  availableAt: string
  /** Optional financial reporting period end date (YYYY-MM-DD) */
  periodEnd?: string
  peTtm?: number | null
  /** Price-to-book ratio (canonical PIT alias; also accepts pbRatio) */
  pb?: number | null
  pbRatio?: number | null
  roePct?: number | null
  dividendYieldPct?: number | null
}

export const FUNDAMENTAL_STRATEGY_METRICS = [
  'pe_ttm',
  'pb_ratio',
  'roe_pct',
  'dividend_yield_pct'
] as const

export const PORTFOLIO_STATE_STRATEGY_METRICS = ['weight_drift_bps'] as const

const FUNDAMENTAL_STRATEGY_METRIC_SET: ReadonlySet<CustomStrategyMetric> = new Set(
  FUNDAMENTAL_STRATEGY_METRICS
)
const PORTFOLIO_STATE_STRATEGY_METRIC_SET: ReadonlySet<CustomStrategyMetric> = new Set(
  PORTFOLIO_STATE_STRATEGY_METRICS
)

export interface EvaluateCustomStrategyBarSignalsOptions {
  fundamentals?: FundamentalsSnapshotRecord | null
  pointInTimeFundamentals?: readonly PointInTimeFundamentalRecord[] | null
  simulationMode?: CustomStrategySimulationMode
  currentWeightBps?: number | null
  targetWeightBps?: number | null
}

export type CustomStrategyEffectiveExitMode =
  | 'explicit_exit_rules'
  | 'derived_crossover_exit'
  | 'derived_breakout_exit'
  | 'derived_mean_reversion_exit'
  | 'derived_state_exit'

export interface CustomStrategyBarSignalsResult {
  strategyId: string
  dates: string[]
  confirmedBarCount: number
  provisionalFilteredCount: number
  entrySignals: boolean[]
  exitSignals: boolean[]
  indicators: PrecomputedBarIndicatorSeries
  missingMetrics: CustomStrategyMetric[]
  effectiveExitMode: CustomStrategyEffectiveExitMode
  simulationMode?: CustomStrategySimulationMode
  missingPointInTimeMetrics?: CustomStrategyMetric[]
  pointInTimeFundamentalsUsed?: boolean
}

function computeRollingMaxInclusive(values: readonly number[], window: number): number[] {
  const n = values.length
  const out = new Array<number>(n)
  const deque: number[] = []
  let head = 0
  for (let i = 0; i < n; i += 1) {
    const minIdx = i - window + 1
    while (head < deque.length && deque[head] < minIdx) {
      head += 1
    }
    const v = values[i]
    while (deque.length > head && values[deque[deque.length - 1]] <= v) {
      deque.pop()
    }
    deque.push(i)
    out[i] = values[deque[head]]
  }
  return out
}

function computeRollingMinInclusive(values: readonly number[], window: number): number[] {
  const n = values.length
  const out = new Array<number>(n)
  const deque: number[] = []
  let head = 0
  for (let i = 0; i < n; i += 1) {
    const minIdx = i - window + 1
    while (head < deque.length && deque[head] < minIdx) {
      head += 1
    }
    const v = values[i]
    while (deque.length > head && values[deque[deque.length - 1]] >= v) {
      deque.pop()
    }
    deque.push(i)
    out[i] = values[deque[head]]
  }
  return out
}

function precomputeSeriesFromNormalized(
  normalized: readonly NormalizedConfirmedBar[]
): PrecomputedBarIndicatorSeries {
  const n = normalized.length
  const dates = new Array<string>(n)
  const opens = new Array<number>(n)
  const highs = new Array<number>(n)
  const lows = new Array<number>(n)
  const closes = new Array<number>(n)
  const volumes = new Array<number | null>(n)

  for (let i = 0; i < n; i += 1) {
    const b = normalized[i]
    dates[i] = b.barDate
    opens[i] = roundTo(b.open, 6)
    highs[i] = roundTo(b.high, 6)
    lows[i] = roundTo(b.low, 6)
    closes[i] = roundTo(b.close, 6)
    volumes[i] = b.volume
  }

  const ma5 = new Array<number | null>(n).fill(null)
  const ma10 = new Array<number | null>(n).fill(null)
  const ma20 = new Array<number | null>(n).fill(null)
  const ma60 = new Array<number | null>(n).fill(null)
  const biasMa5Pct = new Array<number | null>(n).fill(null)
  const biasMa20Pct = new Array<number | null>(n).fill(null)
  const rsi14 = new Array<number | null>(n).fill(null)
  const macdDif = new Array<number | null>(n).fill(null)
  const macdDea = new Array<number | null>(n).fill(null)
  const macdHist = new Array<number | null>(n).fill(null)
  const bollUpper = new Array<number | null>(n).fill(null)
  const bollMid = new Array<number | null>(n).fill(null)
  const bollLower = new Array<number | null>(n).fill(null)
  const bollPositionPct = new Array<number | null>(n).fill(null)
  const bollWidthPct = new Array<number | null>(n).fill(null)
  const bollWidthPercentile60d = new Array<number | null>(n).fill(null)
  const atr14 = new Array<number | null>(n).fill(null)
  const atrPct = new Array<number | null>(n).fill(null)
  const volumeRatio5d = new Array<number | null>(n).fill(null)
  const volumeRatio20d = new Array<number | null>(n).fill(null)
  const high20d = new Array<number | null>(n).fill(null)
  const low10d = new Array<number | null>(n).fill(null)
  const low20d = new Array<number | null>(n).fill(null)
  const high60d = new Array<number | null>(n).fill(null)
  const breakout20dPct = new Array<number | null>(n).fill(null)
  const breakout60dPct = new Array<number | null>(n).fill(null)
  const drawdown60dPct = new Array<number | null>(n).fill(null)
  const drawdown180dPct = new Array<number | null>(n).fill(null)
  const annualizedVolPct = new Array<number | null>(n).fill(null)

  if (n === 0) {
    return {
      dates,
      opens,
      highs,
      lows,
      closes,
      volumes,
      ma5,
      ma10,
      ma20,
      ma60,
      biasMa5Pct,
      biasMa20Pct,
      rsi14,
      macdDif,
      macdDea,
      macdHist,
      bollUpper,
      bollMid,
      bollLower,
      bollPositionPct,
      bollWidthPct,
      bollWidthPercentile60d,
      atr14,
      atrPct,
      volumeRatio5d,
      volumeRatio20d,
      high20d,
      low10d,
      low20d,
      high60d,
      breakout20dPct,
      breakout60dPct,
      drawdown60dPct,
      drawdown180dPct,
      annualizedVolPct
    }
  }

  // 1. Prefix sums of closes -> O(1) SMA5/10/20/60 & bias
  const prefixClose = new Float64Array(n + 1)
  for (let i = 0; i < n; i += 1) {
    prefixClose[i + 1] = prefixClose[i] + closes[i]
  }

  for (let i = 0; i < n; i += 1) {
    if (i >= 4) {
      const m5 = (prefixClose[i + 1] - prefixClose[i - 4]) / 5
      ma5[i] = roundTo(m5, 6)
      if (m5 > EPS) {
        biasMa5Pct[i] = roundTo(((closes[i] - m5) / m5) * 100, 4)
      }
    }
    if (i >= 9) {
      ma10[i] = roundTo((prefixClose[i + 1] - prefixClose[i - 9]) / 10, 6)
    }
    if (i >= 19) {
      const m20 = (prefixClose[i + 1] - prefixClose[i - 19]) / 20
      ma20[i] = roundTo(m20, 6)
      if (m20 > EPS) {
        biasMa20Pct[i] = roundTo(((closes[i] - m20) / m20) * 100, 4)
      }
    }
    if (i >= 59) {
      ma60[i] = roundTo((prefixClose[i + 1] - prefixClose[i - 59]) / 60, 6)
    }
  }

  // 2. Wilder RSI14 (strictly causal <= i)
  if (n > 14) {
    let gainSum = 0
    let lossSum = 0
    for (let i = 1; i <= 14; i += 1) {
      const delta = closes[i] - closes[i - 1]
      if (delta > 0) gainSum += delta
      else if (delta < 0) lossSum += -delta
    }
    let avgGain = gainSum / 14
    let avgLoss = lossSum / 14
    const calcRsi = (g: number, l: number): number => {
      if (g === 0 && l === 0) return 50
      if (l === 0) return 100
      if (g === 0) return 0
      return 100 - 100 / (1 + g / l)
    }
    rsi14[14] = roundTo(calcRsi(avgGain, avgLoss), 4)
    for (let i = 15; i < n; i += 1) {
      const delta = closes[i] - closes[i - 1]
      const gain = delta > 0 ? delta : 0
      const loss = delta < 0 ? -delta : 0
      avgGain = (avgGain * 13 + gain) / 14
      avgLoss = (avgLoss * 13 + loss) / 14
      rsi14[i] = roundTo(calcRsi(avgGain, avgLoss), 4)
    }
  }

  // 3. MACD (12, 26, 9) (strictly causal <= i)
  {
    const kFast = 2 / 13
    const kSlow = 2 / 27
    const kSignal = 2 / 10
    let emaFast = closes[0]
    let emaSlow = closes[0]
    let currentDif = 0
    let currentDea = 0

    for (let i = 0; i < n; i += 1) {
      if (i > 0) {
        emaFast = closes[i] * kFast + emaFast * (1 - kFast)
        emaSlow = closes[i] * kSlow + emaSlow * (1 - kSlow)
        currentDif = emaFast - emaSlow
        currentDea = currentDif * kSignal + currentDea * (1 - kSignal)
      }
      if (i >= 25) {
        macdDif[i] = roundTo(currentDif, 6)
        macdDea[i] = roundTo(currentDea, 6)
        macdHist[i] = roundTo(2 * (currentDif - currentDea), 6)
      }
    }
  }

  // 4. Bollinger Bands (20, 2) + position + bandwidth + causal 60D percentile (O(N))
  {
    const validRawWidths: number[] = []
    for (let i = 19; i < n; i += 1) {
      const mid = (prefixClose[i + 1] - prefixClose[i - 19]) / 20
      let sumSq = 0
      for (let j = i - 19; j <= i; j += 1) {
        const diff = closes[j] - mid
        sumSq += diff * diff
      }
      const std = Math.sqrt(sumSq / 20)
      const upper = mid + 2 * std
      const lower = mid - 2 * std
      bollUpper[i] = roundTo(upper, 6)
      bollMid[i] = roundTo(mid, 6)
      bollLower[i] = roundTo(lower, 6)
      const bandWidth = upper - lower
      bollPositionPct[i] =
        bandWidth <= EPS ? 50 : roundTo(((closes[i] - lower) / bandWidth) * 100, 4)
      if (mid > EPS) {
        const rawBw = bandWidth / mid
        bollWidthPct[i] = roundTo(rawBw * 100, 4)
        validRawWidths.push(rawBw)
        if (validRawWidths.length >= 20) {
          const wStart = Math.max(0, validRawWidths.length - 60)
          const wLen = validRawWidths.length - wStart
          let leCount = 0
          for (let k = wStart; k < validRawWidths.length; k += 1) {
            if (validRawWidths[k] <= rawBw + EPS) {
              leCount += 1
            }
          }
          bollWidthPercentile60d[i] = roundTo((leCount / wLen) * 100, 2)
        }
      }
    }
  }

  // 5. Wilder ATR14 & atrPct (strictly causal <= i)
  if (n > 14) {
    let trSum = 0
    for (let i = 1; i <= 14; i += 1) {
      const prevClose = closes[i - 1]
      const tr = Math.max(
        highs[i] - lows[i],
        Math.abs(highs[i] - prevClose),
        Math.abs(lows[i] - prevClose)
      )
      trSum += tr
    }
    let atr = trSum / 14
    atr14[14] = roundTo(atr, 6)
    if (closes[14] > EPS) {
      atrPct[14] = roundTo((atr / closes[14]) * 100, 4)
    }
    for (let i = 15; i < n; i += 1) {
      const prevClose = closes[i - 1]
      const tr = Math.max(
        highs[i] - lows[i],
        Math.abs(highs[i] - prevClose),
        Math.abs(lows[i] - prevClose)
      )
      atr = (atr * 13 + tr) / 14
      atr14[i] = roundTo(atr, 6)
      if (closes[i] > EPS) {
        atrPct[i] = roundTo((atr / closes[i]) * 100, 4)
      }
    }
  }

  // 6. Causal positive-volume prefix sums -> O(1) volumeRatio5d & volumeRatio20d
  {
    const posVolPrefix: number[] = [0]
    for (let i = 0; i < n; i += 1) {
      const v = volumes[i]
      const priorCount = posVolPrefix.length - 1
      if (v !== null && v > 0) {
        if (priorCount >= 5) {
          const avg5 = (posVolPrefix[priorCount] - posVolPrefix[priorCount - 5]) / 5
          if (avg5 > EPS) {
            volumeRatio5d[i] = roundTo(v / avg5, 4)
          }
        }
        if (priorCount >= 20) {
          const avg20 = (posVolPrefix[priorCount] - posVolPrefix[priorCount - 20]) / 20
          if (avg20 > EPS) {
            volumeRatio20d[i] = roundTo(v / avg20, 4)
          }
        }
        posVolPrefix.push(posVolPrefix[priorCount] + v)
      }
    }
  }

  // 7. Monotonic deque rolling extrema -> O(N) 10D/20D/60D/180D channels, breakouts & drawdowns
  {
    const maxHigh20Inc = computeRollingMaxInclusive(highs, 20)
    const maxHigh60Inc = computeRollingMaxInclusive(highs, 60)
    const maxHigh180Inc = computeRollingMaxInclusive(highs, 180)
    const minLow10Inc = computeRollingMinInclusive(lows, 10)
    const minLow20Inc = computeRollingMinInclusive(lows, 20)

    for (let i = 0; i < n; i += 1) {
      if (i >= 10) {
        low10d[i] = minLow10Inc[i - 1]
      }
      if (i >= 20) {
        const h20 = maxHigh20Inc[i - 1]
        high20d[i] = h20
        low20d[i] = minLow20Inc[i - 1]
        if (h20 > EPS) {
          breakout20dPct[i] = roundTo(((closes[i] - h20) / h20) * 100, 4)
        }
      }
      if (i >= 60) {
        const h60 = maxHigh60Inc[i - 1]
        high60d[i] = h60
        if (h60 > EPS) {
          breakout60dPct[i] = roundTo(((closes[i] - h60) / h60) * 100, 4)
        }
      }
      const incH60 = maxHigh60Inc[i]
      if (incH60 > EPS) {
        drawdown60dPct[i] = roundTo(((closes[i] - incH60) / incH60) * 100, 4)
      }
      const incH180 = maxHigh180Inc[i]
      if (incH180 > EPS) {
        drawdown180dPct[i] = roundTo(((closes[i] - incH180) / incH180) * 100, 4)
      }
    }
  }

  // 8. Causal trailing annualized daily volatility (window up to 60 returns, >= 19 returns)
  if (n >= 20) {
    const dailyReturns = new Array<number | null>(n).fill(null)
    for (let i = 1; i < n; i += 1) {
      const prev = closes[i - 1]
      const curr = closes[i]
      if (prev > EPS && curr > EPS) {
        dailyReturns[i] = (curr - prev) / prev
      }
    }
    for (let i = 19; i < n; i += 1) {
      const start = Math.max(1, i - 59)
      let sum = 0
      let count = 0
      for (let j = start; j <= i; j += 1) {
        const r = dailyReturns[j]
        if (r !== null) {
          sum += r
          count += 1
        }
      }
      if (count >= 19) {
        const mean = sum / count
        let varSum = 0
        for (let j = start; j <= i; j += 1) {
          const r = dailyReturns[j]
          if (r !== null) {
            const diff = r - mean
            varSum += diff * diff
          }
        }
        const stdDev = Math.sqrt(varSum / Math.max(1, count - 1))
        annualizedVolPct[i] = roundTo(stdDev * Math.sqrt(252) * 100, 2)
      }
    }
  }

  return {
    dates,
    opens,
    highs,
    lows,
    closes,
    volumes,
    ma5,
    ma10,
    ma20,
    ma60,
    biasMa5Pct,
    biasMa20Pct,
    rsi14,
    macdDif,
    macdDea,
    macdHist,
    bollUpper,
    bollMid,
    bollLower,
    bollPositionPct,
    bollWidthPct,
    bollWidthPercentile60d,
    atr14,
    atrPct,
    volumeRatio5d,
    volumeRatio20d,
    high20d,
    low10d,
    low20d,
    high60d,
    breakout20dPct,
    breakout60dPct,
    drawdown60dPct,
    drawdown180dPct,
    annualizedVolPct
  }
}

/**
 * Precomputes all confirmed-bar technical indicator arrays in a single strictly causal O(N) pass.
 * Filters out provisional bars first and NEVER uses bar data > t when computing index t.
 */
export function precomputeBarIndicatorSeries(
  bars: readonly OhlcvBarRecord[]
): PrecomputedBarIndicatorSeries {
  const { normalized } = normalizeConfirmedBars(bars)
  return precomputeSeriesFromNormalized(normalized)
}

interface StaticMetricContext {
  kind: 'static'
  fundamentals: FundamentalsSnapshotRecord | null
  weightDriftBps: number | null
}

interface TemporalMetricContext {
  kind: 'temporal'
  peTtm: Array<number | null>
  pbRatio: Array<number | null>
  roePct: Array<number | null>
  dividendYieldPct: Array<number | null>
  weightDriftBps: Array<number | null>
}

type BarMetricContext = StaticMetricContext | TemporalMetricContext

const ISO_DATE_PREFIX_RE = /^(\d{4}-\d{2}-\d{2})/

function extractIsoDatePrefix(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null
  const match = ISO_DATE_PREFIX_RE.exec(raw.trim())
  return match ? match[1] : null
}

function buildTemporalMetricContext(
  dates: readonly string[],
  options: EvaluateCustomStrategyBarSignalsOptions | undefined,
  simulationMode: CustomStrategySimulationMode
): {
  ctx: TemporalMetricContext
  pitObservedMetrics: Set<CustomStrategyMetric>
} {
  const n = dates.length
  const peTtm = new Array<number | null>(n).fill(null)
  const pbRatio = new Array<number | null>(n).fill(null)
  const roePct = new Array<number | null>(n).fill(null)
  const dividendYieldPct = new Array<number | null>(n).fill(null)
  const weightDriftBps = new Array<number | null>(n).fill(null)
  const pitObservedMetrics = new Set<CustomStrategyMetric>()

  interface NormalizedPitRecord {
    availableAtDate: string
    availableAtRaw: string
    periodEnd: string
    originalIdx: number
    hasPe: boolean
    peTtm: number | null
    hasPb: boolean
    pbRatio: number | null
    hasRoe: boolean
    roePct: number | null
    hasDiv: boolean
    dividendYieldPct: number | null
  }

  const normalizedPit: NormalizedPitRecord[] = []
  const rawPit = options?.pointInTimeFundamentals
  if (Array.isArray(rawPit)) {
    for (let i = 0; i < rawPit.length; i += 1) {
      const rec = rawPit[i]
      if (!rec) continue
      const availableAtDate = extractIsoDatePrefix(rec.availableAt)
      if (!availableAtDate) continue
      const hasPb = rec.pb !== undefined || rec.pbRatio !== undefined
      const rawPb = rec.pb !== undefined ? rec.pb : rec.pbRatio
      normalizedPit.push({
        availableAtDate,
        availableAtRaw: rec.availableAt.trim(),
        periodEnd: typeof rec.periodEnd === 'string' ? rec.periodEnd.trim() : '',
        originalIdx: i,
        hasPe: rec.peTtm !== undefined,
        peTtm: isFiniteNumber(rec.peTtm) ? rec.peTtm : null,
        hasPb,
        pbRatio: isFiniteNumber(rawPb) ? rawPb : null,
        hasRoe: rec.roePct !== undefined,
        roePct: isFiniteNumber(rec.roePct) ? rec.roePct : null,
        hasDiv: rec.dividendYieldPct !== undefined,
        dividendYieldPct: isFiniteNumber(rec.dividendYieldPct) ? rec.dividendYieldPct : null
      })
    }
  }

  normalizedPit.sort((a, b) => {
    if (a.availableAtDate !== b.availableAtDate) {
      return a.availableAtDate < b.availableAtDate ? -1 : 1
    }
    if (a.availableAtRaw !== b.availableAtRaw) {
      return a.availableAtRaw < b.availableAtRaw ? -1 : 1
    }
    if (a.periodEnd !== b.periodEnd) {
      return a.periodEnd < b.periodEnd ? -1 : 1
    }
    return a.originalIdx - b.originalIdx
  })

  // Strictly causal sweep: on bar t (dates[t]), ONLY apply PIT records with availableAtDate <= dates[t].
  let pitIdx = 0
  let curPe: number | null = null
  let curPb: number | null = null
  let curRoe: number | null = null
  let curDiv: number | null = null

  for (let t = 0; t < n; t += 1) {
    const barDate = dates[t]
    while (pitIdx < normalizedPit.length && normalizedPit[pitIdx].availableAtDate <= barDate) {
      const rec = normalizedPit[pitIdx]
      if (rec.hasPe) curPe = rec.peTtm
      if (rec.hasPb) curPb = rec.pbRatio
      if (rec.hasRoe) curRoe = rec.roePct
      if (rec.hasDiv) curDiv = rec.dividendYieldPct
      pitIdx += 1
    }
    peTtm[t] = curPe
    pbRatio[t] = curPb
    roePct[t] = curRoe
    dividendYieldPct[t] = curDiv
    if (curPe !== null) pitObservedMetrics.add('pe_ttm')
    if (curPb !== null) pitObservedMetrics.add('pb_ratio')
    if (curRoe !== null) pitObservedMetrics.add('roe_pct')
    if (curDiv !== null) pitObservedMetrics.add('dividend_yield_pct')
  }

  // Static fallback is ONLY permitted when caller explicitly opts into 'static_fundamental_scenario'.
  // Under default 'historical_strict', current cached fundamentals & live portfolio weights are NEVER injected.
  if (simulationMode === 'static_fundamental_scenario') {
    const fundamentals = options?.fundamentals ?? null
    const staticPe = fundamentals && isFiniteNumber(fundamentals.peTtm) ? fundamentals.peTtm : null
    const staticPb =
      fundamentals && isFiniteNumber(fundamentals.pbRatio) ? fundamentals.pbRatio : null
    const staticRoe =
      fundamentals && isFiniteNumber(fundamentals.roePct) ? fundamentals.roePct : null
    const staticDiv =
      fundamentals && isFiniteNumber(fundamentals.dividendYieldPct)
        ? fundamentals.dividendYieldPct
        : null
    const staticWeightDrift =
      isFiniteNumber(options?.currentWeightBps) && isFiniteNumber(options?.targetWeightBps)
        ? Math.round(options!.currentWeightBps! - options!.targetWeightBps!)
        : null

    for (let t = 0; t < n; t += 1) {
      if (peTtm[t] === null) peTtm[t] = staticPe
      if (pbRatio[t] === null) pbRatio[t] = staticPb
      if (roePct[t] === null) roePct[t] = staticRoe
      if (dividendYieldPct[t] === null) dividendYieldPct[t] = staticDiv
      weightDriftBps[t] = staticWeightDrift
    }
  }

  return {
    ctx: {
      kind: 'temporal',
      peTtm,
      pbRatio,
      roePct,
      dividendYieldPct,
      weightDriftBps
    },
    pitObservedMetrics
  }
}

function readMetricAtBar(
  metric: CustomStrategyMetric,
  series: PrecomputedBarIndicatorSeries,
  index: number,
  metricCtx: BarMetricContext
): number | null {
  switch (metric) {
    case 'pe_ttm':
      if (metricCtx.kind === 'temporal') {
        return index >= 0 && index < metricCtx.peTtm.length ? metricCtx.peTtm[index] : null
      }
      return metricCtx.fundamentals && isFiniteNumber(metricCtx.fundamentals.peTtm)
        ? metricCtx.fundamentals.peTtm
        : null
    case 'pb_ratio':
      if (metricCtx.kind === 'temporal') {
        return index >= 0 && index < metricCtx.pbRatio.length ? metricCtx.pbRatio[index] : null
      }
      return metricCtx.fundamentals && isFiniteNumber(metricCtx.fundamentals.pbRatio)
        ? metricCtx.fundamentals.pbRatio
        : null
    case 'roe_pct':
      if (metricCtx.kind === 'temporal') {
        return index >= 0 && index < metricCtx.roePct.length ? metricCtx.roePct[index] : null
      }
      return metricCtx.fundamentals && isFiniteNumber(metricCtx.fundamentals.roePct)
        ? metricCtx.fundamentals.roePct
        : null
    case 'dividend_yield_pct':
      if (metricCtx.kind === 'temporal') {
        return index >= 0 && index < metricCtx.dividendYieldPct.length
          ? metricCtx.dividendYieldPct[index]
          : null
      }
      return metricCtx.fundamentals && isFiniteNumber(metricCtx.fundamentals.dividendYieldPct)
        ? metricCtx.fundamentals.dividendYieldPct
        : null
    case 'weight_drift_bps':
      if (metricCtx.kind === 'temporal') {
        return index >= 0 && index < metricCtx.weightDriftBps.length
          ? metricCtx.weightDriftBps[index]
          : null
      }
      return metricCtx.weightDriftBps
    default:
      break
  }

  if (index < 0 || index >= series.closes.length) {
    return null
  }

  switch (metric) {
    case 'close':
      return series.closes[index]
    case 'ma5':
      return series.ma5[index]
    case 'ma10':
      return series.ma10[index]
    case 'ma20':
      return series.ma20[index]
    case 'ma60':
      return series.ma60[index]
    case 'bias_ma5_pct':
      return series.biasMa5Pct[index]
    case 'bias_ma20_pct':
      return series.biasMa20Pct[index]
    case 'rsi14':
      return series.rsi14[index]
    case 'macd_dif':
      return series.macdDif[index]
    case 'macd_dea':
      return series.macdDea[index]
    case 'macd_hist':
      return series.macdHist[index]
    case 'boll_position_pct':
      return series.bollPositionPct[index]
    case 'boll_width_pct':
      return series.bollWidthPct[index]
    case 'boll_width_percentile_60d':
      return series.bollWidthPercentile60d[index]
    case 'atr_pct':
      return series.atrPct[index]
    case 'volume_ratio_5d':
      return series.volumeRatio5d[index]
    case 'volume_ratio_20d':
      return series.volumeRatio20d[index]
    case 'high_20d':
      return series.high20d[index]
    case 'low_10d':
      return series.low10d[index]
    case 'low_20d':
      return series.low20d[index]
    case 'high_60d':
      return series.high60d[index]
    case 'breakout_20d_pct':
      return series.breakout20dPct[index]
    case 'breakout_60d_pct':
      return series.breakout60dPct[index]
    case 'drawdown_60d_pct':
      return series.drawdown60dPct[index]
    case 'drawdown_180d_pct':
      return series.drawdown180dPct[index]
    case 'annualized_vol_pct':
      return series.annualizedVolPct[index]
  }
}

interface RuleEvaluationOutcome {
  evaluated: boolean
  passed: boolean
  missing: boolean
}

function evaluateSingleRuleAtBar(
  rule: CustomStrategyRule,
  series: PrecomputedBarIndicatorSeries,
  index: number,
  metricCtx: BarMetricContext
): RuleEvaluationOutcome {
  const lhs = readMetricAtBar(rule.metric, series, index, metricCtx)
  const rhs =
    rule.compareMetric !== undefined
      ? readMetricAtBar(rule.compareMetric, series, index, metricCtx)
      : (rule.value ?? null)

  if (lhs === null || (rule.operator !== 'between' && rhs === null)) {
    return { evaluated: false, passed: false, missing: true }
  }

  if (rule.operator === 'cross_above' || rule.operator === 'cross_below') {
    if (index < 1) {
      return { evaluated: false, passed: false, missing: true }
    }
    const prevLhs = readMetricAtBar(rule.metric, series, index - 1, metricCtx)
    const prevRhs =
      rule.compareMetric !== undefined
        ? readMetricAtBar(rule.compareMetric, series, index - 1, metricCtx)
        : (rule.value ?? null)
    if (prevLhs === null || prevRhs === null || rhs === null) {
      return { evaluated: false, passed: false, missing: true }
    }
    const passed =
      rule.operator === 'cross_above'
        ? prevLhs <= prevRhs + EPS && lhs > rhs + EPS
        : prevLhs >= prevRhs - EPS && lhs < rhs - EPS
    return { evaluated: true, passed, missing: false }
  }

  let passed = false
  switch (rule.operator) {
    case 'gt':
      passed = lhs > rhs! + EPS
      break
    case 'gte':
      passed = lhs >= rhs! - EPS
      break
    case 'lt':
      passed = lhs < rhs! - EPS
      break
    case 'lte':
      passed = lhs <= rhs! + EPS
      break
    case 'eq':
      passed = Math.abs(lhs - rhs!) <= 1e-6
      break
    case 'between':
      passed =
        rule.valueMin !== undefined &&
        rule.valueMax !== undefined &&
        lhs >= rule.valueMin - EPS &&
        lhs <= rule.valueMax + EPS
      break
  }
  return { evaluated: true, passed, missing: false }
}

function evaluateRuleGroupAtBar(
  rules: readonly CustomStrategyRule[],
  combinator: 'all' | 'any',
  series: PrecomputedBarIndicatorSeries,
  index: number,
  metricCtx: BarMetricContext
): { triggered: boolean; evaluable: boolean } {
  if (rules.length === 0) {
    return { triggered: false, evaluable: false }
  }
  let evaluatedCount = 0
  let missingCount = 0
  let allPassed = true
  let anyPassed = false

  for (const rule of rules) {
    const out = evaluateSingleRuleAtBar(rule, series, index, metricCtx)
    if (!out.evaluated) {
      missingCount += 1
      allPassed = false
      continue
    }
    evaluatedCount += 1
    if (out.passed) {
      anyPassed = true
    } else {
      allPassed = false
    }
  }

  if (combinator === 'all') {
    const evaluable = evaluatedCount === rules.length && missingCount === 0
    return { triggered: evaluable && allPassed, evaluable }
  }
  const evaluable = evaluatedCount > 0
  return { triggered: evaluable && anyPassed, evaluable }
}

function deriveExitRulePlan(strategy: CustomStrategyDefinition): {
  mode: CustomStrategyEffectiveExitMode
  rules: CustomStrategyRule[]
  combinator: 'all' | 'any'
} {
  if (Array.isArray(strategy.exitRules) && strategy.exitRules.length > 0) {
    return {
      mode: 'explicit_exit_rules',
      rules: strategy.exitRules,
      combinator: strategy.exitRuleCombinator ?? 'any'
    }
  }

  const entryRules = Array.isArray(strategy.rules) ? strategy.rules : []

  // 1. Crossover impulse entries -> exit on inverse crossover
  const crossRules = entryRules.filter(
    (r) => r.operator === 'cross_above' || r.operator === 'cross_below'
  )
  if (crossRules.length > 0) {
    const inverted: CustomStrategyRule[] = crossRules.map((r) => ({
      ...r,
      operator: r.operator === 'cross_above' ? 'cross_below' : 'cross_above'
    }))
    return {
      mode: 'derived_crossover_exit',
      rules: inverted,
      combinator: 'any'
    }
  }

  // 2. Breakout impulse entries -> exit on 10-day Donchian channel breakdown
  const hasBreakoutImpulse = entryRules.some(
    (r) =>
      ((r.metric === 'breakout_20d_pct' || r.metric === 'breakout_60d_pct') &&
        (r.operator === 'gt' || r.operator === 'gte') &&
        (r.value === undefined || r.value >= 0)) ||
      (r.metric === 'close' &&
        (r.operator === 'gt' || r.operator === 'gte') &&
        (r.compareMetric === 'high_20d' || r.compareMetric === 'high_60d'))
  )
  if (hasBreakoutImpulse) {
    return {
      mode: 'derived_breakout_exit',
      rules: [{ metric: 'close', operator: 'lt', compareMetric: 'low_10d', weight: 100 }],
      combinator: 'any'
    }
  }

  // 3. Mean-reversion oversold impulse entries -> exit on reversion to midline/overbought
  if (strategy.category === 'mean_reversion') {
    const meanRevExits: CustomStrategyRule[] = []
    for (const r of entryRules) {
      if (
        r.metric === 'rsi14' &&
        (r.operator === 'lt' || r.operator === 'lte') &&
        r.value !== undefined &&
        r.value <= 45
      ) {
        const exitThreshold = clamp(Math.max(55, 100 - r.value), 55, 70)
        meanRevExits.push({ metric: 'rsi14', operator: 'gte', value: exitThreshold, weight: 100 })
      } else if (
        r.metric === 'boll_position_pct' &&
        (r.operator === 'lt' || r.operator === 'lte') &&
        r.value !== undefined &&
        r.value <= 25
      ) {
        meanRevExits.push({ metric: 'boll_position_pct', operator: 'gte', value: 75, weight: 100 })
      }
    }
    if (meanRevExits.length > 0) {
      return {
        mode: 'derived_mean_reversion_exit',
        rules: meanRevExits,
        combinator: 'any'
      }
    }
  }

  // 4. General state-based rules -> exit when entry rule group evaluates false
  return {
    mode: 'derived_state_exit',
    rules: [],
    combinator: 'any'
  }
}

/**
 * Inspects a strategy's entry and derived/explicit exit rules and returns any
 * non-bar metrics (fundamentals and live portfolio-state metrics) it depends on.
 */
export function getReferencedNonBarMetrics(strategy: CustomStrategyDefinition): {
  fundamentalMetrics: CustomStrategyMetric[]
  portfolioStateMetrics: CustomStrategyMetric[]
  allNonBarMetrics: CustomStrategyMetric[]
} {
  const entryRules = Array.isArray(strategy.rules) ? strategy.rules : []
  const exitPlan = deriveExitRulePlan(strategy)
  const fundamentalMetrics: CustomStrategyMetric[] = []
  const portfolioStateMetrics: CustomStrategyMetric[] = []
  const seen = new Set<CustomStrategyMetric>()

  const checkMetric = (metric: CustomStrategyMetric | undefined): void => {
    if (!metric || seen.has(metric)) return
    seen.add(metric)
    if (FUNDAMENTAL_STRATEGY_METRIC_SET.has(metric)) {
      fundamentalMetrics.push(metric)
    } else if (PORTFOLIO_STATE_STRATEGY_METRIC_SET.has(metric)) {
      portfolioStateMetrics.push(metric)
    }
  }

  for (const r of [...entryRules, ...exitPlan.rules]) {
    checkMetric(r.metric)
    checkMetric(r.compareMetric)
  }

  return {
    fundamentalMetrics,
    portfolioStateMetrics,
    allNonBarMetrics: [...fundamentalMetrics, ...portfolioStateMetrics]
  }
}

/**
 * Pure zero-lookahead bar-by-bar custom strategy signal evaluator.
 * Precomputes all indicator series once in O(N) over confirmed bars only, and produces
 * deterministic `entrySignals[t]` / `exitSignals[t]` strictly using data `<= t`.
 *
 * Under default `simulationMode: 'historical_strict'`, fundamental metrics on bar `t`
 * ONLY read `pointInTimeFundamentals` records with `availableAt <= barDate`; current cached
 * fundamentals (`fundamentals`) and live portfolio weights are NEVER injected unless the caller
 * explicitly sets `simulationMode: 'static_fundamental_scenario'`.
 */
export function evaluateCustomStrategyBarSignals(
  strategy: CustomStrategyDefinition,
  bars: readonly OhlcvBarRecord[],
  options?: EvaluateCustomStrategyBarSignalsOptions
): CustomStrategyBarSignalsResult {
  const provisionalFilteredCount = bars.reduce(
    (acc, bar) => acc + (bar && bar.barStatus === 'provisional' ? 1 : 0),
    0
  )
  const { normalized } = normalizeConfirmedBars(bars)
  const indicators = precomputeSeriesFromNormalized(normalized)
  const n = indicators.dates.length

  const entrySignals = new Array<boolean>(n).fill(false)
  const exitSignals = new Array<boolean>(n).fill(false)

  const simulationMode: CustomStrategySimulationMode =
    options?.simulationMode === 'static_fundamental_scenario'
      ? 'static_fundamental_scenario'
      : 'historical_strict'
  const { ctx: metricCtx, pitObservedMetrics } = buildTemporalMetricContext(
    indicators.dates,
    options,
    simulationMode
  )

  const entryRules = Array.isArray(strategy.rules) ? strategy.rules : []
  const entryCombinator: 'all' | 'any' = strategy.ruleCombinator === 'any' ? 'any' : 'all'
  const minBars =
    typeof strategy.minBars === 'number' && Number.isFinite(strategy.minBars) && strategy.minBars > 0
      ? Math.trunc(strategy.minBars)
      : 0

  const exitPlan = deriveExitRulePlan(strategy)

  // Track which referenced metrics were ever observed non-null across the series
  const referencedMetrics = new Set<CustomStrategyMetric>()
  const observedMetrics = new Set<CustomStrategyMetric>()
  for (const r of [...entryRules, ...exitPlan.rules]) {
    referencedMetrics.add(r.metric)
    if (r.compareMetric !== undefined) {
      referencedMetrics.add(r.compareMetric)
    }
  }

  for (let t = 0; t < n; t += 1) {
    for (const metric of referencedMetrics) {
      if (!observedMetrics.has(metric) && readMetricAtBar(metric, indicators, t, metricCtx) !== null) {
        observedMetrics.add(metric)
      }
    }

    // Strictly causal warmup guard: bar t has observed exactly (t + 1) confirmed bars.
    if (t + 1 < minBars) {
      continue
    }

    const entryEval = evaluateRuleGroupAtBar(entryRules, entryCombinator, indicators, t, metricCtx)
    entrySignals[t] = entryEval.triggered

    if (exitPlan.mode === 'derived_state_exit') {
      exitSignals[t] = entryEval.evaluable && !entryEval.triggered
    } else {
      const exitEval = evaluateRuleGroupAtBar(
        exitPlan.rules,
        exitPlan.combinator,
        indicators,
        t,
        metricCtx
      )
      exitSignals[t] = exitEval.triggered
    }
  }

  const missingMetrics: CustomStrategyMetric[] = []
  const missingPointInTimeMetrics: CustomStrategyMetric[] = []
  let pointInTimeFundamentalsUsed = false
  for (const metric of referencedMetrics) {
    if (!observedMetrics.has(metric)) {
      missingMetrics.push(metric)
    }
    if (
      FUNDAMENTAL_STRATEGY_METRIC_SET.has(metric) ||
      PORTFOLIO_STATE_STRATEGY_METRIC_SET.has(metric)
    ) {
      if (pitObservedMetrics.has(metric)) {
        pointInTimeFundamentalsUsed = true
      }
      if (simulationMode === 'historical_strict' && !observedMetrics.has(metric)) {
        missingPointInTimeMetrics.push(metric)
      }
    }
  }

  return {
    strategyId: strategy.strategyId,
    dates: indicators.dates,
    confirmedBarCount: n,
    provisionalFilteredCount,
    entrySignals,
    exitSignals,
    indicators,
    missingMetrics,
    effectiveExitMode: exitPlan.mode,
    simulationMode,
    missingPointInTimeMetrics,
    pointInTimeFundamentalsUsed
  }
}

// ---------------------------------------------------------------------------
// Unified Adapter: Built-in 22 Declarative Strategies -> Backtestable CustomStrategyDefinition
// ---------------------------------------------------------------------------

const BUILTIN_STRATEGY_RULES_SPEC: Readonly<
  Record<
    DeclarativeStrategyId,
    {
      ruleCombinator: 'all' | 'any'
      rules: CustomStrategyRule[]
      exitRuleCombinator: 'all' | 'any'
      exitRules: CustomStrategyRule[]
      tags: string[]
    }
  >
> = {
  ma_golden_cross: {
    ruleCombinator: 'all',
    rules: [
      { metric: 'ma5', operator: 'cross_above', compareMetric: 'ma20', weight: 60 },
      { metric: 'ma20', operator: 'gte', compareMetric: 'ma60', weight: 40 }
    ],
    exitRuleCombinator: 'any',
    exitRules: [
      { metric: 'ma5', operator: 'cross_below', compareMetric: 'ma20', weight: 60 },
      { metric: 'close', operator: 'lt', compareMetric: 'ma20', weight: 40 }
    ],
    tags: ['builtin', 'trend', 'ma_cross']
  },
  rsi_mean_reversion: {
    ruleCombinator: 'all',
    rules: [{ metric: 'rsi14', operator: 'lte', value: 35, weight: 100 }],
    exitRuleCombinator: 'any',
    exitRules: [
      { metric: 'rsi14', operator: 'gte', value: 65, weight: 60 },
      { metric: 'close', operator: 'cross_below', compareMetric: 'ma20', weight: 40 }
    ],
    tags: ['builtin', 'mean_reversion', 'rsi']
  },
  volume_breakout: {
    ruleCombinator: 'all',
    rules: [
      { metric: 'breakout_20d_pct', operator: 'gt', value: 0, weight: 55 },
      { metric: 'volume_ratio_20d', operator: 'gte', value: 1.5, weight: 45 }
    ],
    exitRuleCombinator: 'any',
    exitRules: [
      { metric: 'close', operator: 'lt', compareMetric: 'low_10d', weight: 55 },
      { metric: 'close', operator: 'lt', compareMetric: 'ma20', weight: 45 }
    ],
    tags: ['builtin', 'breakout', 'volume']
  },
  shrink_pullback: {
    ruleCombinator: 'all',
    rules: [
      { metric: 'ma20', operator: 'gt', compareMetric: 'ma60', weight: 35 },
      { metric: 'bias_ma20_pct', operator: 'between', valueMin: -3, valueMax: 3, weight: 35 },
      { metric: 'volume_ratio_20d', operator: 'lte', value: 0.8, weight: 30 }
    ],
    exitRuleCombinator: 'any',
    exitRules: [
      { metric: 'ma20', operator: 'lt', compareMetric: 'ma60', weight: 50 },
      { metric: 'bias_ma20_pct', operator: 'lt', value: -3.5, weight: 50 }
    ],
    tags: ['builtin', 'trend', 'pullback']
  },
  bollinger_squeeze: {
    ruleCombinator: 'all',
    rules: [
      { metric: 'boll_width_percentile_60d', operator: 'lte', value: 25, weight: 65 },
      { metric: 'boll_position_pct', operator: 'gte', value: 50, weight: 35 }
    ],
    exitRuleCombinator: 'any',
    exitRules: [
      { metric: 'boll_position_pct', operator: 'lt', value: 0, weight: 60 },
      { metric: 'close', operator: 'cross_below', compareMetric: 'ma20', weight: 40 }
    ],
    tags: ['builtin', 'breakout', 'bollinger']
  },
  turtle_donchian: {
    ruleCombinator: 'all',
    rules: [{ metric: 'breakout_20d_pct', operator: 'gte', value: 0, weight: 100 }],
    exitRuleCombinator: 'all',
    exitRules: [{ metric: 'close', operator: 'lt', compareMetric: 'low_10d', weight: 100 }],
    tags: ['builtin', 'trend', 'donchian']
  },
  vcp_breakout: {
    ruleCombinator: 'all',
    rules: [
      { metric: 'boll_width_pct', operator: 'lte', value: 18, weight: 35 },
      { metric: 'breakout_20d_pct', operator: 'gt', value: 0, weight: 45 },
      { metric: 'ma20', operator: 'gte', compareMetric: 'ma60', weight: 20 }
    ],
    exitRuleCombinator: 'any',
    exitRules: [
      { metric: 'close', operator: 'lt', compareMetric: 'low_10d', weight: 55 },
      { metric: 'close', operator: 'lt', compareMetric: 'ma20', weight: 45 }
    ],
    tags: ['builtin', 'breakout', 'vcp']
  },
  growth_quality: {
    ruleCombinator: 'all',
    rules: [
      { metric: 'roe_pct', operator: 'gte', value: 12, weight: 45 },
      { metric: 'pe_ttm', operator: 'between', valueMin: 0.01, valueMax: 35, weight: 35 },
      { metric: 'pb_ratio', operator: 'between', valueMin: 0.01, valueMax: 8, weight: 20 }
    ],
    exitRuleCombinator: 'any',
    exitRules: [
      { metric: 'roe_pct', operator: 'lt', value: 10, weight: 50 },
      { metric: 'pe_ttm', operator: 'gt', value: 45, weight: 50 }
    ],
    tags: ['builtin', 'fundamental', 'garp']
  },
  low_vol_dividend: {
    ruleCombinator: 'all',
    rules: [
      { metric: 'dividend_yield_pct', operator: 'gte', value: 3, weight: 55 },
      { metric: 'annualized_vol_pct', operator: 'lte', value: 25, weight: 45 }
    ],
    exitRuleCombinator: 'any',
    exitRules: [
      { metric: 'dividend_yield_pct', operator: 'lt', value: 2.5, weight: 50 },
      { metric: 'annualized_vol_pct', operator: 'gt', value: 30, weight: 50 }
    ],
    tags: ['builtin', 'fundamental', 'dividend']
  },
  portfolio_rebalance: {
    ruleCombinator: 'all',
    rules: [{ metric: 'weight_drift_bps', operator: 'lte', value: -200, weight: 100 }],
    exitRuleCombinator: 'all',
    exitRules: [{ metric: 'weight_drift_bps', operator: 'gte', value: 200, weight: 100 }],
    tags: ['builtin', 'portfolio', 'rebalance']
  },
  vcp_volatility_contraction: {
    ruleCombinator: 'all',
    rules: [
      { metric: 'atr_pct', operator: 'lte', value: 3.5, weight: 35 },
      { metric: 'breakout_20d_pct', operator: 'gt', value: 0, weight: 40 },
      { metric: 'volume_ratio_20d', operator: 'gte', value: 1.15, weight: 25 }
    ],
    exitRuleCombinator: 'any',
    exitRules: [
      { metric: 'close', operator: 'lt', compareMetric: 'low_10d', weight: 60 },
      { metric: 'close', operator: 'lt', compareMetric: 'ma20', weight: 40 }
    ],
    tags: ['builtin', 'breakout', 'vcp_contraction']
  },
  bollinger_squeeze_release: {
    ruleCombinator: 'all',
    rules: [
      { metric: 'boll_width_percentile_60d', operator: 'lte', value: 50, weight: 45 },
      { metric: 'boll_position_pct', operator: 'gte', value: 100, weight: 55 }
    ],
    exitRuleCombinator: 'any',
    exitRules: [
      { metric: 'boll_position_pct', operator: 'lt', value: 50, weight: 60 },
      { metric: 'close', operator: 'lt', compareMetric: 'ma20', weight: 40 }
    ],
    tags: ['builtin', 'breakout', 'bollinger_release']
  },
  turtle_donchian_breakout: {
    ruleCombinator: 'any',
    rules: [
      { metric: 'breakout_20d_pct', operator: 'gt', value: 0, weight: 50 },
      { metric: 'breakout_60d_pct', operator: 'gt', value: 0, weight: 50 }
    ],
    exitRuleCombinator: 'all',
    exitRules: [{ metric: 'close', operator: 'lt', compareMetric: 'low_10d', weight: 100 }],
    tags: ['builtin', 'breakout', 'turtle']
  },
  shrink_volume_pullback: {
    ruleCombinator: 'all',
    rules: [
      { metric: 'ma20', operator: 'gte', compareMetric: 'ma60', weight: 35 },
      { metric: 'bias_ma20_pct', operator: 'between', valueMin: -2.5, valueMax: 2.5, weight: 35 },
      { metric: 'volume_ratio_20d', operator: 'lt', value: 0.7, weight: 30 }
    ],
    exitRuleCombinator: 'any',
    exitRules: [
      { metric: 'ma20', operator: 'lt', compareMetric: 'ma60', weight: 50 },
      { metric: 'bias_ma20_pct', operator: 'lt', value: -3.5, weight: 50 }
    ],
    tags: ['builtin', 'trend', 'shrink_pullback']
  },
  bottom_volume_accumulation: {
    ruleCombinator: 'all',
    rules: [
      { metric: 'drawdown_60d_pct', operator: 'lte', value: -12, weight: 40 },
      { metric: 'volume_ratio_20d', operator: 'gte', value: 1.8, weight: 40 },
      { metric: 'rsi14', operator: 'lte', value: 45, weight: 20 }
    ],
    exitRuleCombinator: 'any',
    exitRules: [
      { metric: 'close', operator: 'lt', compareMetric: 'low_20d', weight: 55 },
      { metric: 'rsi14', operator: 'gte', value: 70, weight: 45 }
    ],
    tags: ['builtin', 'mean_reversion', 'accumulation']
  },
  box_range_oscillation: {
    ruleCombinator: 'all',
    rules: [
      { metric: 'boll_width_pct', operator: 'lte', value: 25, weight: 40 },
      { metric: 'boll_position_pct', operator: 'lte', value: 25, weight: 60 }
    ],
    exitRuleCombinator: 'any',
    exitRules: [
      { metric: 'boll_position_pct', operator: 'gte', value: 85, weight: 55 },
      { metric: 'close', operator: 'lt', compareMetric: 'low_20d', weight: 45 }
    ],
    tags: ['builtin', 'mean_reversion', 'box_range']
  },
  one_yang_three_yin: {
    ruleCombinator: 'all',
    rules: [
      { metric: 'close', operator: 'cross_above', compareMetric: 'ma20', weight: 45 },
      { metric: 'close', operator: 'gte', compareMetric: 'ma5', weight: 25 },
      { metric: 'volume_ratio_20d', operator: 'gte', value: 1.3, weight: 30 }
    ],
    exitRuleCombinator: 'any',
    exitRules: [
      { metric: 'close', operator: 'lt', compareMetric: 'ma20', weight: 60 },
      { metric: 'close', operator: 'lt', compareMetric: 'low_10d', weight: 40 }
    ],
    tags: ['builtin', 'breakout', 'multi_ma']
  },
  chan_divergence_pivot: {
    ruleCombinator: 'all',
    rules: [
      { metric: 'macd_hist', operator: 'cross_above', value: 0, weight: 60 },
      { metric: 'rsi14', operator: 'lte', value: 48, weight: 40 }
    ],
    exitRuleCombinator: 'any',
    exitRules: [
      { metric: 'macd_hist', operator: 'cross_below', value: 0, weight: 60 },
      { metric: 'close', operator: 'lt', compareMetric: 'low_10d', weight: 40 }
    ],
    tags: ['builtin', 'mean_reversion', 'divergence']
  },
  wave_impulse_pullback: {
    ruleCombinator: 'all',
    rules: [
      { metric: 'ma20', operator: 'gt', compareMetric: 'ma60', weight: 35 },
      { metric: 'drawdown_60d_pct', operator: 'between', valueMin: -18, valueMax: -5, weight: 40 },
      { metric: 'rsi14', operator: 'between', valueMin: 35, valueMax: 58, weight: 25 }
    ],
    exitRuleCombinator: 'any',
    exitRules: [
      { metric: 'drawdown_60d_pct', operator: 'lt', value: -22, weight: 55 },
      { metric: 'ma20', operator: 'lt', compareMetric: 'ma60', weight: 45 }
    ],
    tags: ['builtin', 'trend', 'fib_pullback']
  },
  momentum_quality_rank: {
    ruleCombinator: 'all',
    rules: [
      { metric: 'close', operator: 'gt', compareMetric: 'ma60', weight: 50 },
      { metric: 'annualized_vol_pct', operator: 'lte', value: 28, weight: 50 }
    ],
    exitRuleCombinator: 'any',
    exitRules: [
      { metric: 'close', operator: 'lt', compareMetric: 'ma60', weight: 55 },
      { metric: 'annualized_vol_pct', operator: 'gt', value: 35, weight: 45 }
    ],
    tags: ['builtin', 'fundamental', 'quality_momentum']
  },
  dragon_head_leader: {
    ruleCombinator: 'all',
    rules: [
      { metric: 'drawdown_60d_pct', operator: 'gte', value: -5, weight: 45 },
      { metric: 'ma5', operator: 'gt', compareMetric: 'ma10', weight: 30 },
      { metric: 'ma10', operator: 'gt', compareMetric: 'ma20', weight: 25 }
    ],
    exitRuleCombinator: 'any',
    exitRules: [
      { metric: 'drawdown_60d_pct', operator: 'lt', value: -8, weight: 55 },
      { metric: 'ma5', operator: 'cross_below', compareMetric: 'ma10', weight: 45 }
    ],
    tags: ['builtin', 'trend', 'leader']
  },
  expectation_repricing_catalyst: {
    ruleCombinator: 'all',
    rules: [
      { metric: 'breakout_20d_pct', operator: 'gt', value: 0, weight: 40 },
      { metric: 'volume_ratio_20d', operator: 'gte', value: 2.0, weight: 35 },
      { metric: 'rsi14', operator: 'lte', value: 72, weight: 25 }
    ],
    exitRuleCombinator: 'any',
    exitRules: [
      { metric: 'close', operator: 'lt', compareMetric: 'low_10d', weight: 55 },
      { metric: 'rsi14', operator: 'gte', value: 80, weight: 45 }
    ],
    tags: ['builtin', 'breakout', 'catalyst']
  }
}

export const BUILTIN_BACKTESTABLE_STRATEGIES: readonly CustomStrategyDefinition[] =
  BUILTIN_DECLARATIVE_STRATEGIES.map((def) => {
    const spec = BUILTIN_STRATEGY_RULES_SPEC[def.strategyId]
    return customStrategyDefinitionSchema.parse({
      strategyId: def.strategyId,
      nameEn: def.nameEn,
      nameZh: def.nameZh,
      category: def.category,
      minBars: def.minBars,
      requiresFundamentals: def.requiresFundamentals,
      enabled: true,
      descriptionEn: def.descriptionEn,
      descriptionZh: def.descriptionZh,
      invalidationEn: def.invalidationEn,
      invalidationZh: def.invalidationZh,
      ruleCombinator: spec.ruleCombinator,
      rules: spec.rules,
      exitRuleCombinator: spec.exitRuleCombinator,
      exitRules: spec.exitRules,
      version: 1,
      tags: spec.tags
    })
  })

const BUILTIN_BACKTESTABLE_BY_ID = new Map<string, CustomStrategyDefinition>(
  BUILTIN_BACKTESTABLE_STRATEGIES.map((s) => [s.strategyId, s])
)

/**
 * Unified adapter resolving ANY of the 22 built-in declarative strategies or user custom
 * strategies into a schema-validated `CustomStrategyDefinition` ready for bar-by-bar backtesting.
 * Built-in IDs are immutable and take priority over colliding custom entries.
 */
export function resolveBacktestableDeclarativeStrategy(
  id: string,
  customStrategies: readonly CustomStrategyDefinition[] = []
): CustomStrategyDefinition | null {
  if (typeof id !== 'string') return null
  const trimmed = id.trim()
  if (trimmed.length === 0) return null

  const builtin = BUILTIN_BACKTESTABLE_BY_ID.get(trimmed)
  if (builtin) {
    return {
      ...builtin,
      rules: builtin.rules.map((r) => ({ ...r })),
      ...(builtin.exitRules ? { exitRules: builtin.exitRules.map((r) => ({ ...r })) } : {}),
      ...(builtin.tags ? { tags: [...builtin.tags] } : {})
    }
  }

  for (const candidate of customStrategies) {
    if (!candidate || candidate.strategyId !== trimmed) continue
    const parsed = customStrategyDefinitionSchema.safeParse(candidate)
    if (!parsed.success) continue
    const def = parsed.data
    if (BUILTIN_STRATEGY_ID_SET.has(def.strategyId)) continue
    return def
  }

  return null
}

/**
 * Pure deterministic zero-eval evaluator for enabled custom declarative strategies
 * over confirmed OHLCV bars (`barStatus !== 'provisional'`) and verified fundamentals.
 */
export function evaluateCustomStrategiesPure(
  customStrategies: readonly CustomStrategyDefinition[],
  input: EvaluateDeclarativeStrategiesInput
): CustomStrategyEvaluation[] {
  const locale: AppLocale = input.locale ?? getAppLocale()
  const isEn = locale === 'en'
  const { normalized } = normalizeConfirmedBars(input.bars)
  const confirmedBarCount = normalized.length
  const precomputed = precomputeSeriesFromNormalized(normalized)
  const lastIdx = confirmedBarCount - 1
  const prevIdx = confirmedBarCount >= 2 ? confirmedBarCount - 2 : -1

  const fundamentals = input.fundamentals ?? null
  const weightDriftBps =
    isFiniteNumber(input.currentWeightBps) && isFiniteNumber(input.targetWeightBps)
      ? Math.round(input.currentWeightBps - input.targetWeightBps)
      : null

  const staticCtx: StaticMetricContext = { kind: 'static', fundamentals, weightDriftBps }
  const results: CustomStrategyEvaluation[] = []
  const seenIds = new Set<string>()

  for (const candidate of customStrategies) {
    const parsed = customStrategyDefinitionSchema.safeParse(candidate)
    if (!parsed.success) continue
    const def = parsed.data
    if (!def.enabled) continue
    if (BUILTIN_STRATEGY_ID_SET.has(def.strategyId)) continue
    if (seenIds.has(def.strategyId)) continue
    seenIds.add(def.strategyId)

    const name = isEn ? def.nameEn : def.nameZh
    const invalidation = isEn ? def.invalidationEn : def.invalidationZh
    const evidence: string[] = []
    const missingDataNotes: string[] = []

    if (confirmedBarCount < def.minBars) {
      missingDataNotes.push(
        isEn
          ? `Requires at least ${def.minBars} confirmed bars (currently ${confirmedBarCount}).`
          : `至少需要 ${def.minBars} 根已确认K线（当前仅 ${confirmedBarCount} 根）。`
      )
      results.push({
        strategyId: def.strategyId,
        name,
        category: def.category,
        source: 'custom',
        triggered: false,
        score: 0,
        confidence: 'low',
        evidence,
        invalidation,
        missingDataNotes
      })
      continue
    }

    let totalWeight = 0
    let passedWeight = 0
    let evaluatedCount = 0
    let missingCount = 0
    let allPassed = true
    let anyPassed = false

    for (const rule of def.rules) {
      totalWeight += rule.weight
      const lhs = readMetricAtBar(rule.metric, precomputed, lastIdx, staticCtx)
      const rhs =
        rule.compareMetric !== undefined
          ? readMetricAtBar(rule.compareMetric, precomputed, lastIdx, staticCtx)
          : (rule.value ?? null)

      if (lhs === null || (rule.operator !== 'between' && rhs === null)) {
        missingCount += 1
        allPassed = false
        missingDataNotes.push(
          isEn
            ? `Missing verified metric "${rule.metric}"${rule.compareMetric ? ` or "${rule.compareMetric}"` : ''}.`
            : `缺少已验证指标 ${rule.metric}${rule.compareMetric ? ` 或 ${rule.compareMetric}` : ''}。`
        )
        continue
      }

      let passed = false
      if (rule.operator === 'cross_above' || rule.operator === 'cross_below') {
        const prevLhs = readMetricAtBar(rule.metric, precomputed, prevIdx, staticCtx)
        const prevRhs =
          rule.compareMetric !== undefined
            ? readMetricAtBar(rule.compareMetric, precomputed, prevIdx, staticCtx)
            : (rule.value ?? null)
        if (prevLhs === null || prevRhs === null || rhs === null) {
          missingCount += 1
          allPassed = false
          missingDataNotes.push(
            isEn
              ? `Insufficient prior confirmed bar for "${rule.operator}" on "${rule.metric}".`
              : `缺少前一交易日确认指标，无法判定 ${rule.metric} 的交叉信号。`
          )
          continue
        }
        passed =
          rule.operator === 'cross_above'
            ? prevLhs <= prevRhs + EPS && lhs > rhs + EPS
            : prevLhs >= prevRhs - EPS && lhs < rhs - EPS
      } else {
        switch (rule.operator) {
          case 'gt':
            passed = lhs > rhs! + EPS
            break
          case 'gte':
            passed = lhs >= rhs! - EPS
            break
          case 'lt':
            passed = lhs < rhs! - EPS
            break
          case 'lte':
            passed = lhs <= rhs! + EPS
            break
          case 'eq':
            passed = Math.abs(lhs - rhs!) <= 1e-6
            break
          case 'between':
            passed = lhs >= rule.valueMin! - EPS && lhs <= rule.valueMax! + EPS
            break
        }
      }

      evaluatedCount += 1
      if (passed) {
        passedWeight += rule.weight
        anyPassed = true
      } else {
        allPassed = false
      }

      const targetDesc =
        rule.operator === 'between'
          ? `[${rule.valueMin}, ${rule.valueMax}]`
          : rule.compareMetric
            ? `${rule.compareMetric} (${roundTo(rhs!, 2)})`
            : String(rule.value)
      evidence.push(
        isEn
          ? `${rule.metric}=${roundTo(lhs, 2)} ${rule.operator} ${targetDesc} -> ${passed ? 'PASS' : 'MISS'}`
          : `${rule.metric}=${roundTo(lhs, 2)} ${rule.operator} ${targetDesc} -> ${passed ? '满足' : '未满足'}`
      )
    }

    const triggered =
      evaluatedCount > 0 &&
      (def.ruleCombinator === 'all' ? allPassed && missingCount === 0 : anyPassed)
    const rawScore =
      evaluatedCount === 0 || totalWeight === 0
        ? 0
        : Math.round((passedWeight / totalWeight) * 100)
    const confidence: 'high' | 'medium' | 'low' =
      missingCount > 0 || (def.requiresFundamentals && fundamentals?.offlineFallback === true)
        ? 'low'
        : confirmedBarCount >= Math.max(def.minBars, 60)
          ? 'high'
          : 'medium'

    results.push({
      strategyId: def.strategyId,
      name,
      category: def.category,
      source: 'custom',
      triggered,
      score: clamp(rawScore, 0, 100),
      confidence,
      evidence,
      invalidation,
      missingDataNotes
    })
  }

  return results
}

