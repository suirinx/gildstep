// Pure deterministic CYQ (Chip Distribution / 筹码分布) engine for Gildstep v0.13.0.
// Zero Electron, DOM, SQLite, or Node-FS dependencies.

import { PRICE_SCALE } from './money'
import type {
  ChipDistributionBin,
  ChipDistributionResult,
  ChipDistributionState,
  Market,
  OhlcvBarRecord
} from '../types/domain'

export const CYQ_MIN_BARS = 5
export const CYQ_MAX_LOOKBACK_BARS = 180
export const CYQ_DEFAULT_BUCKET_COUNT = 60
export const CYQ_MIN_BUCKET_COUNT = 12
export const CYQ_MAX_BUCKET_COUNT = 120
export const CYQ_DEFAULT_DECAY_FACTOR = 0.88
export const CYQ_MIN_RETENTION = 0.65
export const CYQ_MAX_RETENTION = 0.96
export const CYQ_MIN_EXCHANGE_TURNOVER = 0.002
export const CYQ_MAX_EXCHANGE_TURNOVER = 0.65

export interface ComputeChipDistributionInput {
  symbol: string
  market: Market
  bars: readonly OhlcvBarRecord[]
  bucketCount?: number
  decayFactor?: number
}

interface NormalizedCyqBar {
  barDate: string
  open: number
  high: number
  low: number
  close: number
  volume: number | null
  turnoverRatePct: number | null
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function roundTo(value: number, decimals: number): number {
  if (!Number.isFinite(value)) return 0
  const factor = 10 ** decimals
  const rounded = Math.round(value * factor) / factor
  return Object.is(rounded, -0) ? 0 : rounded
}

function roundPrice(value: number): number {
  return roundTo(value, 6)
}

function normalizeAndSortBars(bars: readonly OhlcvBarRecord[]): NormalizedCyqBar[] {
  const byDate = new Map<string, NormalizedCyqBar>()
  for (const bar of bars) {
    if (!bar || typeof bar.barDate !== 'string' || bar.barDate.trim().length === 0) continue
    if (!Number.isFinite(bar.closeScaled) || bar.closeScaled <= 0) continue
    const close = bar.closeScaled / PRICE_SCALE
    const open =
      Number.isFinite(bar.openScaled) && bar.openScaled > 0 ? bar.openScaled / PRICE_SCALE : close
    const rawHigh =
      Number.isFinite(bar.highScaled) && bar.highScaled > 0 ? bar.highScaled / PRICE_SCALE : close
    const rawLow =
      Number.isFinite(bar.lowScaled) && bar.lowScaled > 0 ? bar.lowScaled / PRICE_SCALE : close
    const high = Math.max(rawHigh, open, close, rawLow)
    const low = Math.min(rawLow, open, close, rawHigh)
    const volume =
      bar.volume !== null && bar.volume !== undefined && Number.isFinite(bar.volume) && bar.volume > 0
        ? bar.volume
        : null
    const turnoverRatePct =
      bar.turnoverRatePct !== null &&
      bar.turnoverRatePct !== undefined &&
      Number.isFinite(bar.turnoverRatePct) &&
      bar.turnoverRatePct > 0
        ? bar.turnoverRatePct
        : null

    byDate.set(bar.barDate, {
      barDate: bar.barDate,
      open,
      high,
      low,
      close,
      volume,
      turnoverRatePct
    })
  }

  return Array.from(byDate.values()).sort((a, b) => a.barDate.localeCompare(b.barDate))
}

function computeMedian(values: readonly number[]): number | null {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  if (sorted.length % 2 === 1) return sorted[mid]
  return (sorted[mid - 1] + sorted[mid]) / 2
}

function computeQuantilePrice(
  gridLow: number,
  step: number,
  probs: readonly number[],
  quantile: number
): number {
  const target = clamp(quantile, 0, 1)
  let cumulative = 0
  for (let i = 0; i < probs.length; i += 1) {
    const p = probs[i]
    const nextCum = cumulative + p
    if (nextCum >= target || i === probs.length - 1) {
      const binLow = gridLow + i * step
      if (p <= 0) {
        return binLow + 0.5 * step
      }
      const frac = clamp((target - cumulative) / p, 0, 1)
      return binLow + frac * step
    }
    cumulative = nextCum
  }
  return gridLow + probs.length * step
}

function classifyChipState(
  winnerRatioPct: number,
  concentration90Pct: number
): ChipDistributionState {
  if (winnerRatioPct < 35) {
    return 'overhead_trapped'
  }
  if (winnerRatioPct > 80) {
    return concentration90Pct <= 22 ? 'breakout_profit_locked' : 'high_divergence_distribution'
  }
  if (concentration90Pct <= 14) {
    return 'low_concentration_accumulating'
  }
  return concentration90Pct <= 18
    ? 'low_concentration_accumulating'
    : 'high_divergence_distribution'
}

/**
 * Pure deterministic CYQ (筹码分布) calculation over daily OHLCV bars.
 * Uses volume-scaled turnover decay and a triangular intraday price distribution kernel
 * peaking at `typicalPrice = (high + low + 2 * close) / 4`.
 */
export function computeChipDistributionPure(
  input: ComputeChipDistributionInput
): ChipDistributionResult {
  const symbol = input.symbol.trim().toUpperCase()
  const market = input.market
  const bucketCount = Math.trunc(
    clamp(
      Number.isFinite(input.bucketCount) ? input.bucketCount! : CYQ_DEFAULT_BUCKET_COUNT,
      CYQ_MIN_BUCKET_COUNT,
      CYQ_MAX_BUCKET_COUNT
    )
  )
  const decayFactor = clamp(
    Number.isFinite(input.decayFactor) ? input.decayFactor! : CYQ_DEFAULT_DECAY_FACTOR,
    CYQ_MIN_RETENTION,
    CYQ_MAX_RETENTION
  )

  const sorted = normalizeAndSortBars(input.bars)
  const windowBars = sorted.slice(-CYQ_MAX_LOOKBACK_BARS)
  const barCount = windowBars.length

  if (barCount < CYQ_MIN_BARS) {
    let zeroVolumeSkippedBars = 0
    for (const bar of windowBars) {
      if (bar.volume === null) zeroVolumeSkippedBars += 1
    }
    return {
      symbol,
      market,
      asOfDate: barCount > 0 ? windowBars[barCount - 1].barDate : null,
      currentPrice: barCount > 0 ? roundPrice(windowBars[barCount - 1].close) : null,
      winnerRatioPct: null,
      avgCostPrice: null,
      cost90Low: null,
      cost90High: null,
      concentration90Pct: null,
      cost70Low: null,
      cost70High: null,
      concentration70Pct: null,
      mainPeakPrice: null,
      supportPeakPrice: null,
      resistancePeakPrice: null,
      chipState: 'insufficient',
      bins: [],
      barCount,
      zeroVolumeSkippedBars,
      turnoverSource: 'unavailable'
    }
  }

  const activeBars: NormalizedCyqBar[] = []
  const positiveVolumes: number[] = []

  for (const bar of windowBars) {
    if (bar.volume !== null && bar.volume > 0) {
      activeBars.push(bar)
      positiveVolumes.push(bar.volume)
    }
  }

  const lastBar = windowBars[barCount - 1]
  const currentPrice = roundPrice(lastBar.close)

  // P1-21: When ALL bars have zero/missing volume, never fabricate chips via artificial decay.
  if (activeBars.length === 0) {
    return {
      symbol,
      market,
      asOfDate: lastBar.barDate,
      currentPrice,
      winnerRatioPct: null,
      avgCostPrice: null,
      cost90Low: null,
      cost90High: null,
      concentration90Pct: null,
      cost70Low: null,
      cost70High: null,
      concentration70Pct: null,
      mainPeakPrice: null,
      supportPeakPrice: null,
      resistancePeakPrice: null,
      chipState: 'insufficient',
      bins: [],
      barCount,
      zeroVolumeSkippedBars: barCount,
      turnoverSource: 'unavailable'
    }
  }

  let minLow = activeBars[0].low
  let maxHigh = activeBars[0].high
  for (const bar of activeBars) {
    if (bar.low < minLow) minLow = bar.low
    if (bar.high > maxHigh) maxHigh = bar.high
  }

  let gridLow = minLow
  let gridHigh = maxHigh
  if (gridHigh <= gridLow) {
    const pad = Math.max(gridLow * 0.005, 1e-4)
    gridLow = Math.max(1e-6, gridLow - pad)
    gridHigh = gridHigh + pad
  }

  const step = (gridHigh - gridLow) / bucketCount
  const binPrices = new Array<number>(bucketCount)
  for (let i = 0; i < bucketCount; i += 1) {
    binPrices[i] = gridLow + (i + 0.5) * step
  }

  const refVolume = computeMedian(positiveVolumes)
  const baseTurnover = 1 - decayFactor
  const mass = new Float64Array(bucketCount)
  const kernel = new Float64Array(bucketCount)

  let zeroVolumeSkippedBars = 0
  let exchangeTurnoverBars = 0
  let relativeVolumeBars = 0
  let initialized = false

  for (let idx = 0; idx < barCount; idx += 1) {
    const bar = windowBars[idx]

    // P1-21: Zero/missing volume bar (e.g. suspended trading) -> freeze existing chip distribution
    // completely intact without decaying or injecting artificial new chips.
    if (bar.volume === null) {
      zeroVolumeSkippedBars += 1
      continue
    }

    const typicalPrice = (bar.high + bar.low + 2 * bar.close) / 4

    // Prefer real exchange turnover rate (EastMoney f61, clamped to [0.2%, 65%]) when available;
    // otherwise fall back to volume-weighted relative turnover clamped to [1 - 0.96, 1 - 0.65].
    let retention: number
    if (
      bar.turnoverRatePct !== null &&
      Number.isFinite(bar.turnoverRatePct) &&
      bar.turnoverRatePct > 0
    ) {
      const effectiveTurnover = clamp(
        bar.turnoverRatePct / 100,
        CYQ_MIN_EXCHANGE_TURNOVER,
        CYQ_MAX_EXCHANGE_TURNOVER
      )
      retention = 1 - effectiveTurnover
      exchangeTurnoverBars += 1
    } else {
      const relVol = refVolume !== null && refVolume > 0 ? bar.volume / refVolume : 1
      const effectiveTurnover = baseTurnover * relVol
      retention = clamp(1 - effectiveTurnover, CYQ_MIN_RETENTION, CYQ_MAX_RETENTION)
      relativeVolumeBars += 1
    }

    // Build triangular kernel over [bar.low, bar.high] peaking at typicalPrice
    let kernelSum = 0
    if (bar.high > bar.low) {
      const leftSpan = typicalPrice - bar.low
      const rightSpan = bar.high - typicalPrice
      for (let i = 0; i < bucketCount; i += 1) {
        const p = binPrices[i]
        let w = 0
        if (p >= bar.low && p <= bar.high) {
          if (p <= typicalPrice) {
            w = leftSpan > 0 ? (p - bar.low) / leftSpan : 1
          } else {
            w = rightSpan > 0 ? (bar.high - p) / rightSpan : 1
          }
          if (w < 0) w = 0
        }
        kernel[i] = w
        kernelSum += w
      }
    }

    // Fallback for narrow-range or flat bars (e.g. one-word limit-up) where no bin center lies inside [low, high]
    if (kernelSum <= 0) {
      kernel.fill(0)
      const nearestIdx = Math.trunc(
        clamp(Math.floor((typicalPrice - gridLow) / step), 0, bucketCount - 1)
      )
      kernel[nearestIdx] = 1
      kernelSum = 1
    }

    if (!initialized) {
      for (let i = 0; i < bucketCount; i += 1) {
        mass[i] = kernel[i] / kernelSum
      }
      initialized = true
    } else {
      const injectMass = 1 - retention
      for (let i = 0; i < bucketCount; i += 1) {
        mass[i] = mass[i] * retention + (injectMass * kernel[i]) / kernelSum
      }
    }
  }

  let totalMass = 0
  for (let i = 0; i < bucketCount; i += 1) {
    if (mass[i] > 0) totalMass += mass[i]
  }

  const turnoverSource: 'exchange_turnover' | 'relative_volume' | 'unavailable' =
    exchangeTurnoverBars > 0
      ? 'exchange_turnover'
      : relativeVolumeBars > 0
        ? 'relative_volume'
        : 'unavailable'

  if (totalMass <= 0) {
    return {
      symbol,
      market,
      asOfDate: lastBar.barDate,
      currentPrice,
      winnerRatioPct: null,
      avgCostPrice: null,
      cost90Low: null,
      cost90High: null,
      concentration90Pct: null,
      cost70Low: null,
      cost70High: null,
      concentration70Pct: null,
      mainPeakPrice: null,
      supportPeakPrice: null,
      resistancePeakPrice: null,
      chipState: 'insufficient',
      bins: [],
      barCount,
      zeroVolumeSkippedBars,
      turnoverSource: 'unavailable'
    }
  }

  const probs = new Array<number>(bucketCount)
  const bins: ChipDistributionBin[] = new Array<ChipDistributionBin>(bucketCount)
  let winnerProb = 0
  let avgCostRaw = 0

  let mainPeakIdx = -1
  let mainPeakProb = -1
  let supportPeakIdx = -1
  let supportPeakProb = -1
  let resistancePeakIdx = -1
  let resistancePeakProb = -1

  for (let i = 0; i < bucketCount; i += 1) {
    const prob = mass[i] > 0 ? mass[i] / totalMass : 0
    probs[i] = prob
    const price = roundPrice(binPrices[i])
    const isProfit = price <= currentPrice
    const chipPct = roundTo(prob * 100, 4)

    bins[i] = {
      price,
      chipPct,
      isProfit
    }

    if (isProfit) {
      winnerProb += prob
    }
    avgCostRaw += binPrices[i] * prob

    if (prob > 0) {
      if (prob > mainPeakProb) {
        mainPeakProb = prob
        mainPeakIdx = i
      }
      if (price < currentPrice && prob > supportPeakProb) {
        supportPeakProb = prob
        supportPeakIdx = i
      }
      if (price > currentPrice && prob > resistancePeakProb) {
        resistancePeakProb = prob
        resistancePeakIdx = i
      }
    }
  }

  const winnerRatioPct = roundTo(clamp(winnerProb * 100, 0, 100), 1)
  const avgCostPrice = roundPrice(avgCostRaw)

  const rawCost90Low = computeQuantilePrice(gridLow, step, probs, 0.05)
  const rawCost90High = computeQuantilePrice(gridLow, step, probs, 0.95)
  const rawCost70Low = computeQuantilePrice(gridLow, step, probs, 0.15)
  const rawCost70High = computeQuantilePrice(gridLow, step, probs, 0.85)

  const cost90Low = roundPrice(rawCost90Low)
  const cost90High = roundPrice(Math.max(rawCost90Low, rawCost90High))
  const cost70Low = roundPrice(Math.max(rawCost90Low, rawCost70Low))
  const cost70High = roundPrice(Math.min(cost90High, Math.max(cost70Low, rawCost70High)))

  const denom90 = cost90High + cost90Low
  const concentration90Pct =
    denom90 > 0 ? roundTo(Math.max(0, ((cost90High - cost90Low) / denom90) * 100), 2) : 0

  const denom70 = cost70High + cost70Low
  const concentration70Pct =
    denom70 > 0 ? roundTo(Math.max(0, ((cost70High - cost70Low) / denom70) * 100), 2) : 0

  const mainPeakPrice = mainPeakIdx >= 0 ? bins[mainPeakIdx].price : null
  const supportPeakPrice = supportPeakIdx >= 0 ? bins[supportPeakIdx].price : null
  const resistancePeakPrice = resistancePeakIdx >= 0 ? bins[resistancePeakIdx].price : null

  const chipState = classifyChipState(winnerRatioPct, concentration90Pct)

  return {
    symbol,
    market,
    asOfDate: lastBar.barDate,
    currentPrice,
    winnerRatioPct,
    avgCostPrice,
    cost90Low,
    cost90High,
    concentration90Pct,
    cost70Low,
    cost70High,
    concentration70Pct,
    mainPeakPrice,
    supportPeakPrice,
    resistancePeakPrice,
    chipState,
    bins,
    barCount,
    zeroVolumeSkippedBars,
    turnoverSource
  }
}
