// Pure deterministic confirmed candlestick pattern evidence engine for Gildstep v1.2.0.
// Strictly excludes provisional/unclosed bars (`bar.barStatus === 'provisional'`) and requires
// verified positive volume for volume-based patterns.
// Zero Electron, DOM, SQLite, or Node-FS dependencies.

import { getAppLocale } from '../i18n/locale'
import type { AppLocale } from '../i18n/types'
import { PRICE_SCALE } from './money'
import {
  CANDLESTICK_PATTERN_IDS,
  type CandlestickPatternEvidence,
  type CandlestickPatternId,
  type OhlcvBarRecord
} from '../types/domain'

export { CANDLESTICK_PATTERN_IDS }
export type { CandlestickPatternEvidence, CandlestickPatternId }

export interface DetectCandlestickPatternsOptions {
  lookbackBars?: number
  locale?: AppLocale
}

interface NormalizedConfirmedBar {
  barDate: string
  open: number
  high: number
  low: number
  close: number
  volume: number | null
}

const EPS = 1e-9

function roundTo(value: number, decimals: number): number {
  if (!Number.isFinite(value)) return 0
  const factor = 10 ** decimals
  const rounded = Math.round(value * factor) / factor
  return Object.is(rounded, -0) ? 0 : rounded
}

function normalizeConfirmedBars(bars: readonly OhlcvBarRecord[]): NormalizedConfirmedBar[] {
  const byDate = new Map<string, NormalizedConfirmedBar>()
  for (const bar of bars) {
    if (!bar || bar.barStatus === 'provisional') continue
    if (typeof bar.barDate !== 'string' || bar.barDate.trim().length === 0) continue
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

    // Strict verified positive volume (null or <= 0 is unverified)
    const volume =
      bar.volume !== null &&
      bar.volume !== undefined &&
      Number.isFinite(bar.volume) &&
      bar.volume > 0
        ? bar.volume
        : null

    byDate.set(bar.barDate, {
      barDate: bar.barDate,
      open,
      high,
      low,
      close,
      volume
    })
  }

  return Array.from(byDate.values()).sort((a, b) => a.barDate.localeCompare(b.barDate))
}

function computeSmaClose(
  bars: readonly NormalizedConfirmedBar[],
  index: number,
  period: number
): number | null {
  if (index < period - 1) return null
  let sum = 0
  for (let i = index - period + 1; i <= index; i += 1) {
    sum += bars[i].close
  }
  return sum / period
}

function computePriorAvgVolume(
  bars: readonly NormalizedConfirmedBar[],
  index: number,
  windowSize: number,
  minValidSamples: number
): number | null {
  if (index < minValidSamples) return null
  const start = Math.max(0, index - windowSize)
  let sum = 0
  let count = 0
  for (let i = start; i < index; i += 1) {
    const v = bars[i].volume
    if (v !== null && v > 0) {
      sum += v
      count += 1
    }
  }
  if (count < minValidSamples || sum <= 0) return null
  return sum / count
}

function computePriorMaxHigh(
  bars: readonly NormalizedConfirmedBar[],
  index: number,
  windowSize: number
): number | null {
  if (index < windowSize) return null
  let maxH = -Infinity
  for (let i = index - windowSize; i < index; i += 1) {
    if (bars[i].high > maxH) maxH = bars[i].high
  }
  return Number.isFinite(maxH) ? maxH : null
}

function computeWindowMinLow(
  bars: readonly NormalizedConfirmedBar[],
  startIdx: number,
  endIdx: number
): number {
  let minL = Infinity
  for (let i = startIdx; i <= endIdx; i += 1) {
    if (bars[i].low < minL) minL = bars[i].low
  }
  return minL
}

function computeWindowMaxHigh(
  bars: readonly NormalizedConfirmedBar[],
  startIdx: number,
  endIdx: number
): number {
  let maxH = -Infinity
  for (let i = startIdx; i <= endIdx; i += 1) {
    if (bars[i].high > maxH) maxH = bars[i].high
  }
  return maxH
}

function getPatternName(patternId: CandlestickPatternId, locale: AppLocale): string {
  const isEn = locale === 'en'
  switch (patternId) {
    case 'hammer':
      return isEn ? 'Hammer Reversal' : '锤子线企稳'
    case 'shooting_star':
      return isEn ? 'Shooting Star' : '射击之星滞涨'
    case 'bullish_engulfing':
      return isEn ? 'Bullish Engulfing' : '看涨吞没'
    case 'bearish_engulfing':
      return isEn ? 'Bearish Engulfing' : '看跌吞没'
    case 'morning_star':
      return isEn ? 'Morning Star' : '启明之星'
    case 'evening_star':
      return isEn ? 'Evening Star' : '黄昏之星'
    case 'doji_reversal':
      return isEn ? 'Doji Reversal' : '变盘十字星'
    case 'volume_breakout_bar':
      return isEn ? 'Volume Breakout Bar' : '放量突破阳线'
    case 'shrink_pullback_bar':
      return isEn ? 'Shrink-Volume Pullback Bar' : '缩量回踩均线'
  }
}

const PATTERN_ORDER: Record<CandlestickPatternId, number> = {
  volume_breakout_bar: 0,
  morning_star: 1,
  evening_star: 2,
  bullish_engulfing: 3,
  bearish_engulfing: 4,
  hammer: 5,
  shooting_star: 6,
  shrink_pullback_bar: 7,
  doji_reversal: 8
}

/**
 * Detects deterministic candlestick pattern evidence strictly across confirmed OHLCV bars.
 * Provisional/intraday unclosed bars (`barStatus === 'provisional'`) are always excluded.
 */
export function detectConfirmedCandlestickPatternsPure(
  bars: readonly OhlcvBarRecord[],
  options: DetectCandlestickPatternsOptions = {}
): CandlestickPatternEvidence[] {
  const locale: AppLocale = options.locale ?? getAppLocale()
  const isEn = locale === 'en'
  const rawLookback = options.lookbackBars ?? 15
  if (!Number.isFinite(rawLookback) || rawLookback <= 0) {
    return []
  }
  const lookbackBars = Math.max(1, Math.trunc(rawLookback))

  const confirmed = normalizeConfirmedBars(bars)
  const n = confirmed.length
  if (n === 0) return []

  const startIdx = Math.max(0, n - lookbackBars)
  const results: CandlestickPatternEvidence[] = []

  for (let i = startIdx; i < n; i += 1) {
    const b = confirmed[i]
    const range = b.high - b.low
    const body = Math.abs(b.close - b.open)
    const bodyTop = Math.max(b.open, b.close)
    const bodyBottom = Math.min(b.open, b.close)
    const upperShadow = b.high - bodyTop
    const lowerShadow = bodyBottom - b.low

    const avgVol20Strict = i >= 20 ? computePriorAvgVolume(confirmed, i, 20, 15) : null
    const avgVolFlex = computePriorAvgVolume(confirmed, i, 20, 5)
    const volRatioFlex =
      b.volume !== null && avgVolFlex !== null && avgVolFlex > 0 ? b.volume / avgVolFlex : null
    const volRatio20 =
      b.volume !== null && avgVol20Strict !== null && avgVol20Strict > 0
        ? b.volume / avgVol20Strict
        : null
    const hasExpandedVolume = volRatioFlex !== null && volRatioFlex >= 1.2

    let matchedHammerOrStar = false

    // 1. Hammer: long lower shadow >= 2x body, tiny upper shadow, after pullback
    if (range > EPS && body > EPS && i >= 3) {
      const lowerRatio = lowerShadow / body
      const isPullback =
        confirmed[i - 1].close < confirmed[Math.max(0, i - 3)].close ||
        b.low <= computeWindowMinLow(confirmed, Math.max(0, i - 5), i - 1) + EPS
      if (
        isPullback &&
        body <= range * 0.35 + EPS &&
        lowerShadow >= 2 * body - EPS &&
        lowerShadow >= range * 0.55 - EPS &&
        upperShadow <= Math.max(body * 0.5, range * 0.12) + EPS
      ) {
        matchedHammerOrStar = true
        const ratioText = roundTo(lowerRatio, 2).toFixed(2)
        results.push({
          patternId: 'hammer',
          name: getPatternName('hammer', locale),
          barDate: b.barDate,
          bias: 'bullish',
          strength: lowerRatio >= 2.5 && (hasExpandedVolume || b.close >= b.open) ? 'strong' : 'moderate',
          confirmedVolume: hasExpandedVolume,
          description: isEn
            ? `Lower shadow reached ${ratioText}x body after pullback, signaling downside rejection.`
            : `回调后下影线达到实体的 ${ratioText} 倍，下探承接信号明确。`
        })
      }
    }

    // 2. Shooting Star: long upper shadow >= 2x body, tiny lower shadow, after rally
    if (range > EPS && body > EPS && i >= 3) {
      const upperRatio = upperShadow / body
      const isRally =
        confirmed[i - 1].close > confirmed[Math.max(0, i - 3)].close ||
        b.high >= computeWindowMaxHigh(confirmed, Math.max(0, i - 5), i - 1) - EPS
      if (
        isRally &&
        body <= range * 0.35 + EPS &&
        upperShadow >= 2 * body - EPS &&
        upperShadow >= range * 0.55 - EPS &&
        lowerShadow <= Math.max(body * 0.5, range * 0.12) + EPS
      ) {
        matchedHammerOrStar = true
        const ratioText = roundTo(upperRatio, 2).toFixed(2)
        results.push({
          patternId: 'shooting_star',
          name: getPatternName('shooting_star', locale),
          barDate: b.barDate,
          bias: 'bearish',
          strength: upperRatio >= 2.5 && (hasExpandedVolume || b.close <= b.open) ? 'strong' : 'moderate',
          confirmedVolume: hasExpandedVolume,
          description: isEn
            ? `Upper shadow reached ${ratioText}x body after rally, indicating overhead supply pressure.`
            : `上涨后上影线达到实体的 ${ratioText} 倍，高位抛压显现。`
        })
      }
    }

    // 3 & 4. Bullish / Bearish Engulfing
    if (i >= 1) {
      const prev = confirmed[i - 1]
      const prevBody = Math.abs(prev.close - prev.open)
      const prevRange = prev.high - prev.low
      const prevBodyMeaningful = prevBody > EPS && (prevRange <= EPS || prevBody >= prevRange * 0.15 - EPS)

      if (
        prevBodyMeaningful &&
        prev.close < prev.open &&
        b.close > b.open &&
        b.open <= prev.close + EPS &&
        b.close >= prev.open - EPS &&
        body > prevBody + EPS
      ) {
        const engulfRatio = roundTo(body / prevBody, 2).toFixed(2)
        results.push({
          patternId: 'bullish_engulfing',
          name: getPatternName('bullish_engulfing', locale),
          barDate: b.barDate,
          bias: 'bullish',
          strength: body >= prevBody * 1.3 || hasExpandedVolume ? 'strong' : 'moderate',
          confirmedVolume: hasExpandedVolume,
          description: isEn
            ? `Bullish body (${engulfRatio}x prior) fully engulfed the preceding bearish candle.`
            : `阳线实体为前一根阴线的 ${engulfRatio} 倍，形成完整看涨吞没。`
        })
      } else if (
        prevBodyMeaningful &&
        prev.close > prev.open &&
        b.close < b.open &&
        b.open >= prev.close - EPS &&
        b.close <= prev.open + EPS &&
        body > prevBody + EPS
      ) {
        const engulfRatio = roundTo(body / prevBody, 2).toFixed(2)
        results.push({
          patternId: 'bearish_engulfing',
          name: getPatternName('bearish_engulfing', locale),
          barDate: b.barDate,
          bias: 'bearish',
          strength: body >= prevBody * 1.3 || hasExpandedVolume ? 'strong' : 'moderate',
          confirmedVolume: hasExpandedVolume,
          description: isEn
            ? `Bearish body (${engulfRatio}x prior) fully engulfed the preceding bullish candle.`
            : `阴线实体为前一根阳线的 ${engulfRatio} 倍，形成完整看跌吞没。`
        })
      }
    }

    // 5 & 6. Morning Star / Evening Star (3-bar reversals)
    if (i >= 2) {
      const b1 = confirmed[i - 2]
      const b2 = confirmed[i - 1]
      const b1Body = Math.abs(b1.close - b1.open)
      const b1Range = b1.high - b1.low
      const b2Body = Math.abs(b2.close - b2.open)
      const b2Range = b2.high - b2.low
      const b1Mid = (b1.open + b1.close) / 2

      const b1Strong = b1Body > EPS && (b1Range <= EPS || b1Body >= b1Range * 0.45 - EPS)
      const b2Small =
        b2Body <= b1Body * 0.45 + EPS && (b2Range <= EPS || b2Body <= b2Range * 0.45 + EPS)
      const b3Strong = body > EPS && (range <= EPS || body >= range * 0.45 - EPS) && body > b2Body

      // Morning Star: strong red -> small star -> strong green closing above bar-1 midpoint
      if (
        b1Strong &&
        b1.close < b1.open &&
        b2Small &&
        Math.min(b2.open, b2.close) <= b1.close * 1.005 + EPS &&
        b3Strong &&
        b.close > b.open &&
        b.close > b1Mid + EPS
      ) {
        results.push({
          patternId: 'morning_star',
          name: getPatternName('morning_star', locale),
          barDate: b.barDate,
          bias: 'bullish',
          strength: b.close >= b1.open - EPS || hasExpandedVolume ? 'strong' : 'moderate',
          confirmedVolume: hasExpandedVolume,
          description: isEn
            ? '3-bar bullish reversal: strong down bar, compact hesitation bar, and strong close above bar-1 midpoint.'
            : '三根K线底部分型：长阴下跌后缩体星线企稳，次日长阳收复首日实体中点上方。'
        })
      }

      // Evening Star: strong green -> small star -> strong red closing below bar-1 midpoint
      if (
        b1Strong &&
        b1.close > b1.open &&
        b2Small &&
        Math.max(b2.open, b2.close) >= b1.close * 0.995 - EPS &&
        b3Strong &&
        b.close < b.open &&
        b.close < b1Mid - EPS
      ) {
        results.push({
          patternId: 'evening_star',
          name: getPatternName('evening_star', locale),
          barDate: b.barDate,
          bias: 'bearish',
          strength: b.close <= b1.open + EPS || hasExpandedVolume ? 'strong' : 'moderate',
          confirmedVolume: hasExpandedVolume,
          description: isEn
            ? '3-bar bearish reversal: strong up bar, compact hesitation bar, and strong close below bar-1 midpoint.'
            : '三根K线顶部分型：长阳上涨后缩体星线滞涨，次日长阴跌破首日实体中点下方。'
        })
      }
    }

    // 7. Doji Reversal: tiny body <= 10% of range with meaningful upper and lower shadows
    if (
      !matchedHammerOrStar &&
      range > EPS &&
      range / Math.max(b.open, b.close) >= 0.005 &&
      body <= range * 0.1 + EPS &&
      upperShadow >= range * 0.2 - EPS &&
      lowerShadow >= range * 0.2 - EPS
    ) {
      const bodyPct = roundTo((body / range) * 100, 1).toFixed(1)
      results.push({
        patternId: 'doji_reversal',
        name: getPatternName('doji_reversal', locale),
        barDate: b.barDate,
        bias: 'neutral',
        strength: hasExpandedVolume || range / b.close >= 0.025 ? 'strong' : 'moderate',
        confirmedVolume: hasExpandedVolume,
        description: isEn
          ? `Indecision doji with body ${bodyPct}% of total range and balanced upper/lower shadows.`
          : `实体仅占全天振幅的 ${bodyPct}%，上下影线充分，多空博弈临近变盘。`
      })
    }

    // 8. Volume Breakout Bar: green bar closing above prior 20-day high with verified volume >= 1.5x avg20
    if (i >= 20 && b.close > b.open && b.volume !== null && volRatio20 !== null) {
      const prior20High = computePriorMaxHigh(confirmed, i, 20)
      if (prior20High !== null && b.close > prior20High + EPS && volRatio20 >= 1.5 - EPS) {
        const volText = roundTo(volRatio20, 2).toFixed(2)
        const breakPct = roundTo(((b.close - prior20High) / prior20High) * 100, 2).toFixed(2)
        results.push({
          patternId: 'volume_breakout_bar',
          name: getPatternName('volume_breakout_bar', locale),
          barDate: b.barDate,
          bias: 'bullish',
          strength: volRatio20 >= 2.0 ? 'strong' : 'moderate',
          confirmedVolume: true,
          description: isEn
            ? `Bullish bar closed +${breakPct}% above prior 20-day high on ${volText}x 20-day average volume.`
            : `放量阳线收盘突破前20日高点 +${breakPct}%，量能达20日均量的 ${volText} 倍。`
        })
      }
    }

    // 9. Shrink-Volume Pullback Bar: within +-2.5% of MA20 in uptrend with verified volume <= 0.75x avg20
    if (i >= 20 && b.volume !== null && volRatio20 !== null && volRatio20 <= 0.75 + EPS) {
      const ma20 = computeSmaClose(confirmed, i, 20)
      const ma60 = computeSmaClose(confirmed, i, 60)
      const ma20Prev5 = i >= 24 ? computeSmaClose(confirmed, i - 5, 20) : null
      const inUptrend =
        ma20 !== null &&
        ((ma60 !== null && ma20 > ma60) || (ma60 === null && ma20Prev5 !== null && ma20 > ma20Prev5))

      if (inUptrend && ma20 !== null && ma20 > EPS) {
        const distPct = Math.abs((b.close - ma20) / ma20) * 100
        if (distPct <= 2.5 + EPS) {
          const volText = roundTo(volRatio20, 2).toFixed(2)
          const distText = roundTo(distPct, 2).toFixed(2)
          results.push({
            patternId: 'shrink_pullback_bar',
            name: getPatternName('shrink_pullback_bar', locale),
            barDate: b.barDate,
            bias: 'bullish',
            strength: volRatio20 <= 0.6 && distPct <= 1.5 ? 'strong' : 'moderate',
            confirmedVolume: true,
            description: isEn
              ? `Uptrend pullback settled within ${distText}% of MA20 on contracted ${volText}x 20-day volume.`
              : `上升趋势中回踩至20日均线 ${distText}% 区间内，成交量缩至20日均量的 ${volText} 倍。`
          })
        }
      }
    }
  }

  return results.sort((a, b) => {
    const dateCmp = b.barDate.localeCompare(a.barDate)
    if (dateCmp !== 0) return dateCmp
    if (a.strength !== b.strength) return a.strength === 'strong' ? -1 : 1
    return PATTERN_ORDER[a.patternId] - PATTERN_ORDER[b.patternId]
  })
}
