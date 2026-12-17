// Pure deterministic technical indicator engine for Gildstep v0.11.0.
// Zero Electron, DOM, SQLite, or Node-FS dependencies.

import { PRICE_SCALE } from './money'
import type {
  AgentTechnicalIndicatorContext,
  Market,
  OhlcvAdjustmentMode,
  OhlcvBarRecord,
  TechnicalBuyZoneSignal,
  TechnicalIndicatorSeriesPoint,
  TechnicalIndicatorSnapshot,
  TechnicalMaAlignment
} from '../types/domain'

export interface ComputeTechnicalIndicatorsInput {
  symbol: string
  market: Market
  adjMode?: OhlcvAdjustmentMode
  bars: readonly OhlcvBarRecord[]
}

export interface ComputeTechnicalIndicatorsResult {
  series: TechnicalIndicatorSeriesPoint[]
  snapshot: TechnicalIndicatorSnapshot
}

interface NormalizedBar {
  barDate: string
  open: number
  high: number
  low: number
  close: number
  volume: number | null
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

function roundPct(value: number): number {
  return roundTo(value, 4)
}

function normalizeAndSortBars(bars: readonly OhlcvBarRecord[]): NormalizedBar[] {
  const byDate = new Map<string, NormalizedBar>()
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
      bar.volume !== null && bar.volume !== undefined && Number.isFinite(bar.volume) && bar.volume >= 0
        ? bar.volume
        : null

    byDate.set(bar.barDate, {
      barDate: bar.barDate,
      open: roundPrice(open),
      high: roundPrice(high),
      low: roundPrice(low),
      close: roundPrice(close),
      volume
    })
  }

  return Array.from(byDate.values()).sort((a, b) => a.barDate.localeCompare(b.barDate))
}

function computeSma(closes: readonly number[], index: number, period: number): number | null {
  if (index < period - 1) return null
  let sum = 0
  for (let i = index - period + 1; i <= index; i += 1) {
    sum += closes[i]
  }
  return sum / period
}

function computeBollinger(
  closes: readonly number[],
  index: number,
  period = 20,
  multiplier = 2
): { upper: number; mid: number; lower: number } | null {
  if (index < period - 1) return null
  let sum = 0
  for (let i = index - period + 1; i <= index; i += 1) {
    sum += closes[i]
  }
  const mid = sum / period
  let sumSq = 0
  for (let i = index - period + 1; i <= index; i += 1) {
    const diff = closes[i] - mid
    sumSq += diff * diff
  }
  const std = Math.sqrt(sumSq / period)
  return {
    upper: mid + multiplier * std,
    mid,
    lower: mid - multiplier * std
  }
}

function computeWilderRsiSeries(closes: readonly number[], period = 14): Array<number | null> {
  const n = closes.length
  const result = new Array<number | null>(n).fill(null)
  if (n <= period) return result

  let gainSum = 0
  let lossSum = 0
  for (let i = 1; i <= period; i += 1) {
    const delta = closes[i] - closes[i - 1]
    if (delta > 0) gainSum += delta
    else if (delta < 0) lossSum += -delta
  }

  let avgGain = gainSum / period
  let avgLoss = lossSum / period

  const calcRsi = (g: number, l: number): number => {
    if (g === 0 && l === 0) return 50
    if (l === 0) return 100
    if (g === 0) return 0
    const rs = g / l
    return 100 - 100 / (1 + rs)
  }

  result[period] = calcRsi(avgGain, avgLoss)

  for (let i = period + 1; i < n; i += 1) {
    const delta = closes[i] - closes[i - 1]
    const gain = delta > 0 ? delta : 0
    const loss = delta < 0 ? -delta : 0
    avgGain = (avgGain * (period - 1) + gain) / period
    avgLoss = (avgLoss * (period - 1) + loss) / period
    result[i] = calcRsi(avgGain, avgLoss)
  }

  return result
}

function computeMacdSeries(
  closes: readonly number[],
  fastPeriod = 12,
  slowPeriod = 26,
  signalPeriod = 9
): {
  dif: Array<number | null>
  dea: Array<number | null>
  hist: Array<number | null>
} {
  const n = closes.length
  const dif = new Array<number | null>(n).fill(null)
  const dea = new Array<number | null>(n).fill(null)
  const hist = new Array<number | null>(n).fill(null)
  if (n === 0) return { dif, dea, hist }

  const kFast = 2 / (fastPeriod + 1)
  const kSlow = 2 / (slowPeriod + 1)
  const kSignal = 2 / (signalPeriod + 1)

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

    // Emit MACD once slow EMA warmup (26 bars) has accumulated
    if (i >= slowPeriod - 1) {
      dif[i] = currentDif
      dea[i] = currentDea
      hist[i] = 2 * (currentDif - currentDea)
    }
  }

  return { dif, dea, hist }
}

function computeWilderAtrSeries(
  bars: readonly NormalizedBar[],
  period = 14
): Array<number | null> {
  const n = bars.length
  const result = new Array<number | null>(n).fill(null)
  if (n <= period) return result

  let trSum = 0
  for (let i = 1; i <= period; i += 1) {
    const prevClose = bars[i - 1].close
    const tr = Math.max(
      bars[i].high - bars[i].low,
      Math.abs(bars[i].high - prevClose),
      Math.abs(bars[i].low - prevClose)
    )
    trSum += tr
  }

  let atr = trSum / period
  result[period] = atr

  for (let i = period + 1; i < n; i += 1) {
    const prevClose = bars[i - 1].close
    const tr = Math.max(
      bars[i].high - bars[i].low,
      Math.abs(bars[i].high - prevClose),
      Math.abs(bars[i].low - prevClose)
    )
    atr = (atr * (period - 1) + tr) / period
    result[i] = atr
  }

  return result
}

function computeKdjSeries(
  bars: readonly NormalizedBar[],
  period = 9,
  kSmooth = 3,
  dSmooth = 3
): {
  k: Array<number | null>
  d: Array<number | null>
  j: Array<number | null>
} {
  const n = bars.length
  const k = new Array<number | null>(n).fill(null)
  const d = new Array<number | null>(n).fill(null)
  const j = new Array<number | null>(n).fill(null)
  if (n < period) return { k, d, j }

  let prevK = 50
  let prevD = 50
  const kAlpha = 1 / kSmooth
  const dAlpha = 1 / dSmooth

  for (let i = period - 1; i < n; i += 1) {
    let highest = bars[i].high
    let lowest = bars[i].low
    for (let idx = i - period + 1; idx <= i; idx += 1) {
      if (bars[idx].high > highest) highest = bars[idx].high
      if (bars[idx].low < lowest) lowest = bars[idx].low
    }
    const span = highest - lowest
    const rsv = span > 0 ? ((bars[i].close - lowest) / span) * 100 : 50
    const nextK = prevK * (1 - kAlpha) + rsv * kAlpha
    const nextD = prevD * (1 - dAlpha) + nextK * dAlpha
    const nextJ = 3 * nextK - 2 * nextD

    k[i] = nextK
    d[i] = nextD
    j[i] = nextJ
    prevK = nextK
    prevD = nextD
  }

  return { k, d, j }
}

function computeVolumeRatio(bars: readonly NormalizedBar[], windowSize: number): number | null {
  if (bars.length === 0) return null
  const latestVol = bars[bars.length - 1].volume
  if (latestVol === null || latestVol <= 0) return null

  const priorValid: number[] = []
  for (let i = bars.length - 2; i >= 0 && priorValid.length < windowSize; i -= 1) {
    const v = bars[i].volume
    if (v !== null && v > 0) {
      priorValid.push(v)
    }
  }
  if (priorValid.length < windowSize) return null

  const avgPrior = priorValid.reduce((acc, v) => acc + v, 0) / priorValid.length
  if (avgPrior <= 0) return null
  return roundPct(latestVol / avgPrior)
}

function resolveMaAlignment(
  barCount: number,
  ma5: number | null,
  ma10: number | null,
  ma20: number | null,
  ma60: number | null
): TechnicalMaAlignment {
  if (barCount < 20 || ma5 === null || ma10 === null || ma20 === null) {
    return 'insufficient'
  }
  if (barCount >= 60 && ma60 !== null) {
    if (ma5 > ma10 && ma10 > ma20 && ma20 > ma60) return 'bullish_aligned'
    if (ma5 < ma10 && ma10 < ma20 && ma20 < ma60) return 'bearish_aligned'
    return 'mixed'
  }
  if (ma5 > ma10 && ma10 > ma20) return 'bullish_aligned'
  if (ma5 < ma10 && ma10 < ma20) return 'bearish_aligned'
  return 'mixed'
}

function resolveRsiZone(
  barCount: number,
  rsi14: number | null
): TechnicalIndicatorSnapshot['rsiZone'] {
  if (barCount < 15 || rsi14 === null) return 'insufficient'
  if (rsi14 <= 30) return 'oversold'
  if (rsi14 >= 70) return 'overbought'
  return 'neutral'
}

function resolveMacdCross(
  difSeries: readonly (number | null)[],
  deaSeries: readonly (number | null)[]
): TechnicalIndicatorSnapshot['macdCross'] {
  const n = difSeries.length
  if (n < 2) return 'none'
  const prevDif = difSeries[n - 2]
  const prevDea = deaSeries[n - 2]
  const currDif = difSeries[n - 1]
  const currDea = deaSeries[n - 1]
  if (prevDif === null || prevDea === null || currDif === null || currDea === null) {
    return 'none'
  }
  if (prevDif <= prevDea && currDif > currDea) return 'golden_cross'
  if (prevDif >= prevDea && currDif < currDea) return 'death_cross'
  return 'none'
}

function resolveBuyZoneSignal(params: {
  overextendedAboveMa5: boolean
  rsi14: number | null
  maAlignment: TechnicalMaAlignment
  biasMa5Pct: number | null
  biasMa20Pct: number | null
  macdCross: TechnicalIndicatorSnapshot['macdCross']
  volumeRatio5d: number | null
}): TechnicalBuyZoneSignal {
  const {
    overextendedAboveMa5,
    rsi14,
    maAlignment,
    biasMa5Pct,
    biasMa20Pct,
    macdCross,
    volumeRatio5d
  } = params

  if (overextendedAboveMa5 || (rsi14 !== null && rsi14 >= 75)) {
    return 'overextended_chase_risk'
  }
  if (rsi14 !== null && rsi14 <= 32) {
    return 'oversold_pullback'
  }
  if (maAlignment === 'bearish_aligned') {
    return 'downtrend_caution'
  }
  if (
    maAlignment === 'bullish_aligned' &&
    biasMa5Pct !== null &&
    biasMa5Pct <= 1.5 &&
    biasMa20Pct !== null &&
    biasMa20Pct >= -2
  ) {
    return 'trend_pullback'
  }
  if (macdCross === 'golden_cross' && (volumeRatio5d ?? 0) >= 1.2) {
    return 'breakout_watch'
  }
  return 'neutral'
}

/**
 * Deterministically computes technical indicator series and latest snapshot from daily OHLCV bars.
 */
export function computeTechnicalIndicators(
  input: ComputeTechnicalIndicatorsInput
): ComputeTechnicalIndicatorsResult {
  const sorted = normalizeAndSortBars(input.bars)
  const adjMode: OhlcvAdjustmentMode = input.adjMode ?? input.bars[0]?.adjMode ?? 'qfq'
  const barCount = sorted.length

  if (barCount === 0) {
    return {
      series: [],
      snapshot: {
        symbol: input.symbol,
        market: input.market,
        adjMode,
        barCount: 0,
        asOfDate: null,
        latestClose: null,
        ma5: null,
        ma10: null,
        ma20: null,
        ma30: null,
        ma60: null,
        ma120: null,
        ma200: null,
        ma250: null,
        maAlignment: 'insufficient',
        biasMa5Pct: null,
        biasMa20Pct: null,
        overextendedAboveMa5: false,
        rsi14: null,
        rsiZone: 'insufficient',
        kdjK: null,
        kdjD: null,
        kdjJ: null,
        macdDif: null,
        macdDea: null,
        macdHist: null,
        macdCross: 'none',
        bollUpper: null,
        bollMid: null,
        bollLower: null,
        bollPositionPct: null,
        atr14: null,
        atrPct: null,
        volumeRatio5d: null,
        volumeRatio20d: null,
        support60d: null,
        resistance60d: null,
        high180d: null,
        low180d: null,
        drawdownFrom180dHighPct: null,
        buyZoneSignal: 'neutral'
      }
    }
  }

  const closes = sorted.map((b) => b.close)
  const rsiSeries = computeWilderRsiSeries(closes, 14)
  const kdjSeries = computeKdjSeries(sorted, 9, 3, 3)
  const macd = computeMacdSeries(closes, 12, 26, 9)
  const atrSeries = computeWilderAtrSeries(sorted, 14)

  const rawMa5: Array<number | null> = new Array(barCount).fill(null)
  const rawMa10: Array<number | null> = new Array(barCount).fill(null)
  const rawMa20: Array<number | null> = new Array(barCount).fill(null)
  const rawMa30: Array<number | null> = new Array(barCount).fill(null)
  const rawMa60: Array<number | null> = new Array(barCount).fill(null)
  const rawMa120: Array<number | null> = new Array(barCount).fill(null)
  const rawMa200: Array<number | null> = new Array(barCount).fill(null)
  const rawMa250: Array<number | null> = new Array(barCount).fill(null)
  const rawBoll: Array<{ upper: number; mid: number; lower: number } | null> = new Array(
    barCount
  ).fill(null)

  const series: TechnicalIndicatorSeriesPoint[] = new Array(barCount)

  for (let i = 0; i < barCount; i += 1) {
    const bar = sorted[i]
    const m5 = computeSma(closes, i, 5)
    const m10 = computeSma(closes, i, 10)
    const m20 = computeSma(closes, i, 20)
    const m30 = computeSma(closes, i, 30)
    const m60 = computeSma(closes, i, 60)
    const m120 = computeSma(closes, i, 120)
    const m200 = computeSma(closes, i, 200)
    const m250 = computeSma(closes, i, 250)
    const boll = computeBollinger(closes, i, 20, 2)

    rawMa5[i] = m5
    rawMa10[i] = m10
    rawMa20[i] = m20
    rawMa30[i] = m30
    rawMa60[i] = m60
    rawMa120[i] = m120
    rawMa200[i] = m200
    rawMa250[i] = m250
    rawBoll[i] = boll

    series[i] = {
      barDate: bar.barDate,
      open: bar.open,
      high: bar.high,
      low: bar.low,
      close: bar.close,
      volume: bar.volume,
      ma5: m5 !== null ? roundPrice(m5) : null,
      ma10: m10 !== null ? roundPrice(m10) : null,
      ma20: m20 !== null ? roundPrice(m20) : null,
      ma30: m30 !== null ? roundPrice(m30) : null,
      ma60: m60 !== null ? roundPrice(m60) : null,
      ma120: m120 !== null ? roundPrice(m120) : null,
      ma200: m200 !== null ? roundPrice(m200) : null,
      ma250: m250 !== null ? roundPrice(m250) : null,
      rsi14: rsiSeries[i] !== null ? roundPct(rsiSeries[i]!) : null,
      kdjK: kdjSeries.k[i] !== null ? roundPct(kdjSeries.k[i]!) : null,
      kdjD: kdjSeries.d[i] !== null ? roundPct(kdjSeries.d[i]!) : null,
      kdjJ: kdjSeries.j[i] !== null ? roundPct(kdjSeries.j[i]!) : null,
      macdDif: macd.dif[i] !== null ? roundPrice(macd.dif[i]!) : null,
      macdDea: macd.dea[i] !== null ? roundPrice(macd.dea[i]!) : null,
      macdHist: macd.hist[i] !== null ? roundPrice(macd.hist[i]!) : null,
      bollUpper: boll !== null ? roundPrice(boll.upper) : null,
      bollMid: boll !== null ? roundPrice(boll.mid) : null,
      bollLower: boll !== null ? roundPrice(boll.lower) : null,
      atr14: atrSeries[i] !== null ? roundPrice(atrSeries[i]!) : null
    }
  }

  const lastIdx = barCount - 1
  const lastBar = sorted[lastIdx]
  const lastPoint = series[lastIdx]
  const latestClose = lastBar.close

  const ma5Raw = rawMa5[lastIdx]
  const ma10Raw = rawMa10[lastIdx]
  const ma20Raw = rawMa20[lastIdx]
  const ma60Raw = rawMa60[lastIdx]
  const bollRaw = rawBoll[lastIdx]
  const rsiRaw = rsiSeries[lastIdx]
  const atrRaw = atrSeries[lastIdx]

  const maAlignment = resolveMaAlignment(barCount, ma5Raw, ma10Raw, ma20Raw, ma60Raw)
  const biasMa5Pct =
    ma5Raw !== null && ma5Raw > 0 ? roundPct(((latestClose - ma5Raw) / ma5Raw) * 100) : null
  const biasMa20Pct =
    ma20Raw !== null && ma20Raw > 0 ? roundPct(((latestClose - ma20Raw) / ma20Raw) * 100) : null
  const overextendedAboveMa5 = biasMa5Pct !== null && biasMa5Pct > 5

  const rsi14 = rsiRaw !== null ? roundPct(rsiRaw) : null
  const rsiZone = resolveRsiZone(barCount, rsi14)
  const macdCross = resolveMacdCross(macd.dif, macd.dea)

  let bollPositionPct: number | null = null
  if (bollRaw !== null) {
    const bandWidth = bollRaw.upper - bollRaw.lower
    if (bandWidth <= 0) {
      bollPositionPct = 50
    } else {
      bollPositionPct = roundPct(((latestClose - bollRaw.lower) / bandWidth) * 100)
    }
  }

  const atrPct =
    atrRaw !== null && latestClose > 0 ? roundPct((atrRaw / latestClose) * 100) : null

  const volumeRatio5d = computeVolumeRatio(sorted, 5)
  const volumeRatio20d = computeVolumeRatio(sorted, 20)

  const window60 = sorted.slice(-60)
  let support60d = window60[0].low
  let resistance60d = window60[0].high
  for (let i = 1; i < window60.length; i += 1) {
    if (window60[i].low < support60d) support60d = window60[i].low
    if (window60[i].high > resistance60d) resistance60d = window60[i].high
  }

  const window180 = sorted.slice(-180)
  let high180d = window180[0].high
  let low180d = window180[0].low
  for (let i = 1; i < window180.length; i += 1) {
    if (window180[i].high > high180d) high180d = window180[i].high
    if (window180[i].low < low180d) low180d = window180[i].low
  }

  const drawdownFrom180dHighPct =
    high180d > 0 ? roundPct(((latestClose - high180d) / high180d) * 100) : null

  const buyZoneSignal = resolveBuyZoneSignal({
    overextendedAboveMa5,
    rsi14,
    maAlignment,
    biasMa5Pct,
    biasMa20Pct,
    macdCross,
    volumeRatio5d
  })

  return {
    series,
    snapshot: {
      symbol: input.symbol,
      market: input.market,
      adjMode,
      barCount,
      asOfDate: lastBar.barDate,
      latestClose,
      ma5: lastPoint.ma5,
      ma10: lastPoint.ma10,
      ma20: lastPoint.ma20,
      ma30: lastPoint.ma30,
      ma60: lastPoint.ma60,
      ma120: lastPoint.ma120,
      ma200: lastPoint.ma200,
      ma250: lastPoint.ma250,
      maAlignment,
      biasMa5Pct,
      biasMa20Pct,
      overextendedAboveMa5,
      rsi14,
      rsiZone,
      kdjK: lastPoint.kdjK,
      kdjD: lastPoint.kdjD,
      kdjJ: lastPoint.kdjJ,
      macdDif: lastPoint.macdDif,
      macdDea: lastPoint.macdDea,
      macdHist: lastPoint.macdHist,
      macdCross,
      bollUpper: lastPoint.bollUpper,
      bollMid: lastPoint.bollMid,
      bollLower: lastPoint.bollLower,
      bollPositionPct,
      atr14: lastPoint.atr14,
      atrPct,
      volumeRatio5d,
      volumeRatio20d,
      support60d: roundPrice(support60d),
      resistance60d: roundPrice(resistance60d),
      high180d: roundPrice(high180d),
      low180d: roundPrice(low180d),
      drawdownFrom180dHighPct,
      buyZoneSignal
    }
  }
}

/**
 * Strips all raw prices, moving-average levels, Bollinger levels, ATR price units, and
 * support/resistance prices — returning strictly dimensionless ratios, zones, and signals
 * safe for local-agent `privacy_ratio_only` Context Packs.
 */
export function toAgentTechnicalContext(
  snapshot: TechnicalIndicatorSnapshot
): AgentTechnicalIndicatorContext {
  return {
    symbol: snapshot.symbol,
    market: snapshot.market,
    asOfDate: snapshot.asOfDate,
    maAlignment: snapshot.maAlignment,
    biasMa5Pct: snapshot.biasMa5Pct,
    biasMa20Pct: snapshot.biasMa20Pct,
    overextendedAboveMa5: snapshot.overextendedAboveMa5,
    rsi14: snapshot.rsi14,
    rsiZone: snapshot.rsiZone,
    macdCross: snapshot.macdCross,
    volumeRatio5d: snapshot.volumeRatio5d,
    drawdownFrom180dHighPct: snapshot.drawdownFrom180dHighPct,
    buyZoneSignal: snapshot.buyZoneSignal
  }
}
