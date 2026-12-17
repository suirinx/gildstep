// Pure Multi-Factor Screener & ETF Dual-Momentum Rotation Engine.
// Extracted from quantLab.ts for modular maintainability (zero behavior change).
// Zero Electron, DOM, SQLite, or Node-FS dependencies.

import { getAppLocale } from '../i18n/locale'
import type { AppLocale } from '../i18n/types'
import type {
  AssetClass,
  EtfRotationCandidate,
  EtfRotationRequest,
  EtfRotationResult,
  Market,
  OhlcvBarRecord,
  QuantFactorStrategyId,
  QuantScreenerItem,
  QuantScreenerResult,
  ScreeningEvidenceItem,
  TechnicalIndicatorSnapshot
} from '../types/domain'
import { detectSplitLikeDailyJumps } from './splitJumpDetector'
import { computeTechnicalIndicators } from './technicalIndicators'
import {
  BUILTIN_ETF_BY_SYMBOL,
  DEFENSIVE_GOLD_RE,
  INCOME_NAME_RE,
  MIN_SCREENER_BARS,
  clamp,
  clampInt,
  computeAnnualizedVolBps,
  computeLookbackReturnBps,
  formatBpsPct,
  normalizeCleanBars,
  normalizeZero,
  roundTo,
  type CleanBar
} from './quantLabShared'

// ---------------------------------------------------------------------------
// 1. Multi-Factor Screener (Zero Black-Box)
// ---------------------------------------------------------------------------

export interface QuantScreenerFundamentalsInput {
  peTtm?: number | null
  pb?: number | null
  /** Optional alias matching FundamentalsSnapshotRecord.pbRatio */
  pbRatio?: number | null
  roePct?: number | null
  dividendYieldPct?: number | null
  marketCapMinor?: number | null
  confidence?: 'high' | 'medium' | 'low'
}

export type QuantScreenerFactorSource = 'real_fundamentals' | 'price_heuristic_fallback'

export interface QuantScreenerEnhancedItem extends QuantScreenerItem {
  factorSource?: QuantScreenerFactorSource
  fundamentalHighlights?: string[]
  whySelectedEvidence: ScreeningEvidenceItem[]
  whyNowEvidence: ScreeningEvidenceItem[]
}

export interface QuantScreenerEnhancedResult extends Omit<QuantScreenerResult, 'items'> {
  items: QuantScreenerEnhancedItem[]
}

export interface QuantScreenerEntryInput {
  symbol: string
  market: Market
  name: string
  sourceBucket: 'holding' | 'watchlist' | 'builtin_etf'
  bars: readonly OhlcvBarRecord[]
  assetClass?: AssetClass | null
  isDividendOrBondHint?: boolean
  fundamentals?: QuantScreenerFundamentalsInput | null
  recentCatalysts?: readonly string[] | null
  recentQuoteChangeBps?: number | null
}

export interface BuildWhyNowEvidenceInput {
  cleanBars: readonly CleanBar[]
  snapshot: Pick<
    TechnicalIndicatorSnapshot,
    'asOfDate' | 'macdCross' | 'volumeRatio5d' | 'volumeRatio20d' | 'buyZoneSignal' | 'rsi14'
  >
  return20dBps: number | null
  recentCatalysts?: readonly string[] | null
  recentQuoteChangeBps?: number | null
  locale: AppLocale
}

/**
 * Pure deterministic extractor for timely `Why Now` screening triggers
 * (5-20D breakouts, verified volume thrusts, recent momentum/quote moves,
 * observed catalysts, or model-inferred technical inflections).
 * Honestly emits an `'unknown'` awaiting-evidence item when no recent trigger exists.
 */
export function buildWhyNowEvidence(input: BuildWhyNowEvidenceInput): ScreeningEvidenceItem[] {
  const { cleanBars, snapshot, return20dBps, recentCatalysts, recentQuoteChangeBps, locale } = input
  const isEn = locale === 'en'
  const items: ScreeningEvidenceItem[] = []
  const closes = cleanBars.map((b) => b.close)
  const latestBar = cleanBars.length > 0 ? cleanBars[cleanBars.length - 1] : null
  const prevBar = cleanBars.length >= 2 ? cleanBars[cleanBars.length - 2] : null
  const return5dBps = computeLookbackReturnBps(closes, 5)
  const latestDayBps =
    latestBar && prevBar && prevBar.close > 0
      ? normalizeZero(Math.round(((latestBar.close - prevBar.close) / prevBar.close) * 10_000))
      : null

  // 1. Observed recent catalyst (when supplied)
  if (recentCatalysts && recentCatalysts.length > 0) {
    const firstCatalyst = recentCatalysts.find((c) => typeof c === 'string' && c.trim().length > 0)
    if (firstCatalyst) {
      items.push({
        code: 'recent_catalyst_event',
        text: firstCatalyst.trim(),
        source: 'symbol_catalyst_feed',
        evidenceKind: 'observed'
      })
    }
  }

  // 2. Observed 5-20D breakout above prior closing range
  if (cleanBars.length >= 21 && latestBar) {
    let prior20Max = -Infinity
    for (let i = closes.length - 21; i < closes.length - 1; i += 1) {
      if (closes[i] > prior20Max) prior20Max = closes[i]
    }
    if (Number.isFinite(prior20Max) && prior20Max > 0 && latestBar.close >= prior20Max * 1.005) {
      items.push({
        code: 'recent_20d_breakout',
        text: isEn
          ? `Closed above prior 20D high (${roundTo(prior20Max, 2)} -> ${roundTo(latestBar.close, 2)})`
          : `收盘突破前20日高点（${roundTo(prior20Max, 2)} -> ${roundTo(latestBar.close, 2)}）`,
        source: 'ohlcv_20d_channel',
        evidenceKind: 'observed'
      })
    }
  } else if (cleanBars.length >= 6 && latestBar) {
    let prior5Max = -Infinity
    for (let i = closes.length - 6; i < closes.length - 1; i += 1) {
      if (closes[i] > prior5Max) prior5Max = closes[i]
    }
    if (Number.isFinite(prior5Max) && prior5Max > 0 && latestBar.close >= prior5Max * 1.01) {
      items.push({
        code: 'recent_5d_breakout',
        text: isEn
          ? `Broke above prior 5D high (${roundTo(prior5Max, 2)} -> ${roundTo(latestBar.close, 2)})`
          : `收盘突破前5日高点（${roundTo(prior5Max, 2)} -> ${roundTo(latestBar.close, 2)}）`,
        source: 'ohlcv_5d_channel',
        evidenceKind: 'observed'
      })
    }
  }

  // 3. Observed verified volume thrust
  if (snapshot.volumeRatio20d !== null && snapshot.volumeRatio20d >= 1.5) {
    items.push({
      code: 'recent_volume_thrust',
      text: isEn
        ? `Volume thrust at ${snapshot.volumeRatio20d.toFixed(2)}x 20D average`
        : `近期放量至20日均量的 ${snapshot.volumeRatio20d.toFixed(2)} 倍`,
      source: 'ohlcv_volume_ratio',
      evidenceKind: 'observed'
    })
  } else if (snapshot.volumeRatio5d !== null && snapshot.volumeRatio5d >= 1.4) {
    items.push({
      code: 'recent_volume_thrust',
      text: isEn
        ? `Volume expansion at ${snapshot.volumeRatio5d.toFixed(2)}x 5D average`
        : `近5日成交量放大至均量的 ${snapshot.volumeRatio5d.toFixed(2)} 倍`,
      source: 'ohlcv_volume_ratio',
      evidenceKind: 'observed'
    })
  }

  // 4. Observed recent quote move or 5D / 20D momentum surge
  if (
    recentQuoteChangeBps !== null &&
    recentQuoteChangeBps !== undefined &&
    Number.isFinite(recentQuoteChangeBps) &&
    Math.abs(recentQuoteChangeBps) >= 200
  ) {
    items.push({
      code: 'recent_quote_move',
      text: isEn
        ? `Latest quote moved ${formatBpsPct(recentQuoteChangeBps)}`
        : `最新行情单日变动 ${formatBpsPct(recentQuoteChangeBps)}`,
      source: 'latest_quote_snapshot',
      evidenceKind: 'observed'
    })
  } else if (return5dBps !== null && return5dBps >= 250) {
    items.push({
      code: 'recent_5d_momentum_thrust',
      text: isEn
        ? `Recent 5D momentum thrust (${formatBpsPct(return5dBps)})`
        : `近5个交易日动量走强（${formatBpsPct(return5dBps)}）`,
      source: 'ohlcv_recent_5d',
      evidenceKind: 'observed'
    })
  } else if (latestDayBps !== null && Math.abs(latestDayBps) >= 250) {
    items.push({
      code: 'recent_1d_price_move',
      text: isEn
        ? `Latest confirmed session moved ${formatBpsPct(latestDayBps)}`
        : `最近已确认交易日涨跌幅 ${formatBpsPct(latestDayBps)}`,
      source: 'ohlcv_confirmed_bars',
      evidenceKind: 'observed'
    })
  } else if (return20dBps !== null && return20dBps >= 600 && items.length === 0) {
    items.push({
      code: 'recent_20d_momentum_expansion',
      text: isEn
        ? `Sustained 20D upward momentum (${formatBpsPct(return20dBps)})`
        : `近20个交易日保持较强上行动量（${formatBpsPct(return20dBps)}）`,
      source: 'ohlcv_recent_20d',
      evidenceKind: 'observed'
    })
  }

  // 5. Model-inferred timing inflection
  if (snapshot.macdCross === 'golden_cross') {
    items.push({
      code: 'recent_macd_golden_cross',
      text: isEn
        ? 'Fresh MACD golden cross signals short-term momentum inflection'
        : 'MACD 出现最新金叉，提示短期动能拐点',
      source: 'technical_indicator_model',
      evidenceKind: 'inferred'
    })
  } else if (snapshot.buyZoneSignal === 'oversold_pullback') {
    items.push({
      code: 'recent_oversold_rebound_setup',
      text: isEn
        ? `Entered oversold pullback zone${snapshot.rsi14 !== null ? ` (RSI14 ${snapshot.rsi14.toFixed(1)})` : ''}; mean-reversion watch`
        : `进入超卖回踩区${snapshot.rsi14 !== null ? `（RSI14 ${snapshot.rsi14.toFixed(1)}）` : ''}，出现均值回归观察窗口`,
      source: 'technical_buy_zone_model',
      evidenceKind: 'inferred'
    })
  } else if (snapshot.buyZoneSignal === 'breakout_watch' && return5dBps !== null && return5dBps >= 100) {
    items.push({
      code: 'recent_breakout_watch_setup',
      text: isEn
        ? `Approaching technical breakout watch band (5D ${formatBpsPct(return5dBps)})`
        : `逼近技术突破观察带（近5日 ${formatBpsPct(return5dBps)}）`,
      source: 'technical_buy_zone_model',
      evidenceKind: 'inferred'
    })
  } else if (snapshot.buyZoneSignal === 'trend_pullback' && return5dBps !== null && return5dBps <= -100) {
    items.push({
      code: 'recent_trend_pullback_window',
      text: isEn
        ? `Recent 5D pullback (${formatBpsPct(return5dBps)}) into uptrend support band`
        : `近5日回踩（${formatBpsPct(return5dBps)}）至上升趋势支撑带`,
      source: 'technical_buy_zone_model',
      evidenceKind: 'inferred'
    })
  }

  // 6. Strict zero-fabrication honesty guard when no recent trigger is present
  if (items.length === 0) {
    items.push({
      code: 'why_now_awaiting_evidence',
      text: isEn
        ? 'No recent 5-20D breakout, volume thrust, or catalyst observed; awaiting fresh trigger.'
        : '近期暂无明显 5-20 日突破、放量或催化事件，等待新触发证据。',
      source: 'honesty_guard',
      evidenceKind: 'unknown'
    })
  }

  return items.slice(0, 4)
}

export interface RunMultiFactorScreenerInput {
  strategyId?: QuantFactorStrategyId
  entries: readonly QuantScreenerEntryInput[]
  limit?: number
  locale?: AppLocale
  nowIso?: string
}

const SCREENER_STRATEGY_WEIGHTS: Readonly<
  Record<
    QuantFactorStrategyId,
    {
      trend: number
      volatility: number
      pullback: number
      liquidity: number
      income: number
    }
  >
> = {
  quality_value: {
    trend: 0.22,
    volatility: 0.23,
    pullback: 0.3,
    liquidity: 0.1,
    income: 0.15
  },
  low_vol_dividend: {
    trend: 0.1,
    volatility: 0.35,
    pullback: 0.15,
    liquidity: 0.1,
    income: 0.3
  },
  momentum_anti_chase: {
    trend: 0.42,
    volatility: 0.13,
    pullback: 0.3,
    liquidity: 0.1,
    income: 0.05
  }
}

const LOW_VOL_DIVIDEND_REAL_WEIGHTS = {
  trend: 0.08,
  volatility: 0.34,
  pullback: 0.13,
  liquidity: 0.08,
  income: 0.37
} as const

interface NormalizedScreenerFundamentals {
  peTtm: number | null
  pb: number | null
  roePct: number | null
  dividendYieldPct: number | null
  marketCapMinor: number | null
  confidence: 'high' | 'medium' | 'low'
}

function toFiniteOrNull(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function normalizeScreenerFundamentals(
  raw: QuantScreenerFundamentalsInput | null | undefined
): NormalizedScreenerFundamentals {
  if (!raw) {
    return {
      peTtm: null,
      pb: null,
      roePct: null,
      dividendYieldPct: null,
      marketCapMinor: null,
      confidence: 'high'
    }
  }
  const pbExplicit = toFiniteOrNull(raw.pb)
  const pbAlias = toFiniteOrNull(raw.pbRatio)
  const confidence: 'high' | 'medium' | 'low' =
    raw.confidence === 'low' || raw.confidence === 'medium' || raw.confidence === 'high'
      ? raw.confidence
      : 'high'

  return {
    peTtm: toFiniteOrNull(raw.peTtm),
    pb: pbExplicit !== null ? pbExplicit : pbAlias,
    roePct: toFiniteOrNull(raw.roePct),
    dividendYieldPct: toFiniteOrNull(raw.dividendYieldPct),
    marketCapMinor: toFiniteOrNull(raw.marketCapMinor),
    confidence
  }
}

function lerpClamped(x: number, x0: number, y0: number, x1: number, y1: number): number {
  if (x1 === x0) return y0
  const t = clamp((x - x0) / (x1 - x0), 0, 1)
  return y0 + (y1 - y0) * t
}

function scorePeTtmAttractiveness(peTtm: number): number {
  if (peTtm <= 0) return 12
  if (peTtm <= 10) return 94
  if (peTtm <= 20) return lerpClamped(peTtm, 10, 94, 20, 78)
  if (peTtm <= 35) return lerpClamped(peTtm, 20, 78, 35, 52)
  if (peTtm <= 60) return lerpClamped(peTtm, 35, 52, 60, 24)
  return clamp(24 - (peTtm - 60) * 0.25, 10, 24)
}

function scorePbAttractiveness(pb: number): number {
  if (pb <= 0) return 12
  if (pb <= 1.2) return 92
  if (pb <= 2.5) return lerpClamped(pb, 1.2, 92, 2.5, 78)
  if (pb <= 5.0) return lerpClamped(pb, 2.5, 78, 5.0, 56)
  if (pb <= 10.0) return lerpClamped(pb, 5.0, 56, 10.0, 28)
  return clamp(28 - (pb - 10.0) * 1.2, 10, 28)
}

function scoreRoeProfitability(roePct: number): number {
  if (roePct >= 25) return 96
  if (roePct >= 18) return lerpClamped(roePct, 18, 84, 25, 96)
  if (roePct >= 12) return lerpClamped(roePct, 12, 68, 18, 84)
  if (roePct >= 6) return lerpClamped(roePct, 6, 46, 12, 68)
  if (roePct >= 0) return lerpClamped(roePct, 0, 26, 6, 46)
  return clamp(24 + roePct * 0.8, 8, 24)
}

function scoreQualityValueFundamentals(f: NormalizedScreenerFundamentals): {
  hasMetrics: boolean
  score: number
} {
  let weightedSum = 0
  let totalWeight = 0

  if (f.roePct !== null) {
    weightedSum += scoreRoeProfitability(f.roePct) * 0.42
    totalWeight += 0.42
  }
  if (f.peTtm !== null) {
    weightedSum += scorePeTtmAttractiveness(f.peTtm) * 0.36
    totalWeight += 0.36
  }
  if (f.pb !== null) {
    weightedSum += scorePbAttractiveness(f.pb) * 0.22
    totalWeight += 0.22
  }

  if (totalWeight <= 0) {
    return { hasMetrics: false, score: 50 }
  }

  let score = weightedSum / totalWeight
  // Penalize negative earnings + negative equity combinations explicitly
  if (f.peTtm !== null && f.peTtm <= 0 && f.roePct !== null && f.roePct <= 0) {
    score = Math.min(score, 18)
  }

  return { hasMetrics: true, score: clamp(Math.round(score), 0, 100) }
}

function computeRealDividendYieldScore(params: {
  dividendYieldPct: number
  peTtm: number | null
  roePct: number | null
  confidence: 'high' | 'medium' | 'low'
  annualizedVolBps: number | null
  drawdown180dPct: number | null
  return60dBps: number | null
}): number {
  const {
    dividendYieldPct,
    peTtm,
    roePct,
    confidence,
    annualizedVolBps,
    drawdown180dPct,
    return60dBps
  } = params

  const div = Math.max(0, dividendYieldPct)
  let yieldBase: number
  if (div <= 0) yieldBase = 10
  else if (div <= 1.5) yieldBase = lerpClamped(div, 0, 10, 1.5, 26)
  else if (div <= 3.0) yieldBase = lerpClamped(div, 1.5, 26, 3.0, 48)
  else if (div <= 5.0) yieldBase = lerpClamped(div, 3.0, 48, 5.0, 66)
  else if (div <= 8.0) yieldBase = lerpClamped(div, 5.0, 66, 8.0, 74)
  else yieldBase = 74

  let score = yieldBase

  // Volatility & drawdown stability (critical for low-vol dividend discipline)
  const annVolPct = annualizedVolBps !== null ? annualizedVolBps / 100 : 22
  if (annVolPct <= 12) score += 14
  else if (annVolPct <= 18) score += 10
  else if (annVolPct <= 24) score += 5
  else if (annVolPct >= 35) score -= 12

  const ddAbs = Math.abs(drawdown180dPct ?? 0)
  if (ddAbs <= 8) score += 8
  else if (ddAbs <= 15) score += 4
  else if (ddAbs >= 28) score -= 10

  // Payout / earnings sustainability check when valuation & ROE are also available
  if (peTtm !== null && peTtm <= 0) {
    score -= 14
  } else if (roePct !== null && roePct >= 10 && (peTtm === null || peTtm <= 25)) {
    score += 5
  }

  if (return60dBps !== null) {
    if (return60dBps >= 0) score += 3
    else if (return60dBps <= -1500) score -= 6
  }

  if (confidence === 'low') {
    score = score * 0.75 + 50 * 0.25
  }

  return clamp(Math.round(score), 0, 100)
}

function buildFundamentalHighlights(
  f: NormalizedScreenerFundamentals,
  locale: AppLocale
): string[] {
  const isEn = locale === 'en'
  const highlights: string[] = []
  if (f.peTtm !== null) {
    highlights.push(
      isEn ? `PE-TTM ${roundTo(f.peTtm, 1)}x` : `PE-TTM ${roundTo(f.peTtm, 1)}倍`
    )
  }
  if (f.pb !== null) {
    highlights.push(isEn ? `PB ${roundTo(f.pb, 2)}x` : `PB ${roundTo(f.pb, 2)}倍`)
  }
  if (f.roePct !== null) {
    highlights.push(`ROE ${roundTo(f.roePct, 1)}%`)
  }
  if (f.dividendYieldPct !== null) {
    highlights.push(
      isEn
        ? `Dividend Yield ${roundTo(f.dividendYieldPct, 2)}%`
        : `股息率 ${roundTo(f.dividendYieldPct, 2)}%`
    )
  }
  if (highlights.length > 0 && f.confidence === 'low') {
    highlights.push(isEn ? 'Low fundamental confidence' : '基本面置信度偏低')
  }
  return highlights
}

function computeLiquidityScore(
  cleanBars: readonly CleanBar[],
  volumeRatio5d: number | null,
  sourceBucket: QuantScreenerEntryInput['sourceBucket']
): number {
  const recent = cleanBars.slice(-20)
  const notionals: number[] = []
  const volumes: number[] = []
  for (const bar of recent) {
    if (bar.turnoverMinor !== null && bar.turnoverMinor > 0) {
      notionals.push(bar.turnoverMinor / 100)
    } else if (bar.volume !== null && bar.volume > 0) {
      notionals.push(bar.volume * bar.close)
    }
    if (bar.volume !== null && bar.volume > 0) {
      volumes.push(bar.volume)
    }
  }

  let base = sourceBucket === 'builtin_etf' ? 60 : 50
  if (notionals.length > 0) {
    const avgNotional = notionals.reduce((acc, v) => acc + v, 0) / notionals.length
    // log10(1e5) -> 42, log10(1e6) -> 56, log10(1e7) -> 70, log10(1e8) -> 84, log10(1e9) -> 98
    base = clamp(Math.round((Math.log10(Math.max(100, avgNotional)) - 2) * 14), 22, 95)
  } else if (volumes.length > 0) {
    const avgVol = volumes.reduce((acc, v) => acc + v, 0) / volumes.length
    base = clamp(Math.round((Math.log10(Math.max(100, avgVol)) - 2) * 14), 22, 90)
  }

  let ratioAdj = 0
  if (volumeRatio5d !== null) {
    if (volumeRatio5d < 0.4) ratioAdj = -8
    else if (volumeRatio5d >= 0.8 && volumeRatio5d <= 2.2) ratioAdj = 5
    else if (volumeRatio5d > 3.5) ratioAdj = -4
  }

  return clamp(Math.round(base + ratioAdj), 0, 100)
}

function computeIncomeOrYieldScore(params: {
  symbol: string
  name: string
  assetClass?: AssetClass | null
  isDividendOrBondHint?: boolean
  annualizedVolBps: number | null
  drawdown180dPct: number | null
  return60dBps: number | null
}): number {
  const {
    symbol,
    name,
    assetClass,
    isDividendOrBondHint,
    annualizedVolBps,
    drawdown180dPct,
    return60dBps
  } = params

  const builtin = BUILTIN_ETF_BY_SYMBOL.get(symbol.trim().toUpperCase())
  const isIncomeProfile =
    isDividendOrBondHint === true ||
    builtin?.isIncomeYield === true ||
    assetClass === 'fixed_income' ||
    assetClass === 'cash' ||
    assetClass === 'bank_wealth' ||
    INCOME_NAME_RE.test(name)

  const isDefensiveGold =
    builtin?.category === 'gold' || assetClass === 'gold' || DEFENSIVE_GOLD_RE.test(name)

  let score = isIncomeProfile ? 74 : isDefensiveGold ? 64 : 42

  const annVolPct = annualizedVolBps !== null ? annualizedVolBps / 100 : 22
  if (annVolPct <= 10) score += 16
  else if (annVolPct <= 16) score += 10
  else if (annVolPct <= 22) score += 4
  else if (annVolPct >= 35) score -= 14

  const ddAbs = Math.abs(drawdown180dPct ?? 0)
  if (ddAbs <= 6) score += 10
  else if (ddAbs <= 12) score += 5
  else if (ddAbs >= 25) score -= 12

  if (return60dBps !== null) {
    if (return60dBps >= 0) score += 4
    else if (return60dBps <= -1500) score -= 8
  }

  return clamp(Math.round(score), 0, 100)
}

export function runMultiFactorScreenerPure(
  input: RunMultiFactorScreenerInput
): QuantScreenerEnhancedResult {
  const strategyId: QuantFactorStrategyId = input.strategyId ?? 'quality_value'
  const locale: AppLocale = input.locale ?? getAppLocale()
  const isEn = locale === 'en'
  const computedAt = input.nowIso ?? new Date().toISOString()
  const baseWeights = SCREENER_STRATEGY_WEIGHTS[strategyId] ?? SCREENER_STRATEGY_WEIGHTS.quality_value

  let insufficientDataCount = 0
  const scored: QuantScreenerEnhancedItem[] = []

  for (const entry of input.entries) {
    const confirmedBars = entry.bars.filter((b) => b && b.barStatus !== 'provisional')
    const cleanBars = normalizeCleanBars(confirmedBars)
    if (cleanBars.length < MIN_SCREENER_BARS) {
      insufficientDataCount += 1
      continue
    }

    const { snapshot } = computeTechnicalIndicators({
      symbol: entry.symbol,
      market: entry.market,
      bars: confirmedBars
    })

    const closes = cleanBars.map((b) => b.close)
    const return20dBps = computeLookbackReturnBps(closes, 20)
    const return60dBps = computeLookbackReturnBps(closes, 60)
    const annualizedVolBps = computeAnnualizedVolBps(closes, 60)
    const drawdown180dPct = snapshot.drawdownFrom180dHighPct
    const biasMa5Pct = snapshot.biasMa5Pct
    const rsi14 = snapshot.rsi14

    // 1. Trend score (0..100)
    let trendRaw = 50
    if (snapshot.maAlignment === 'bullish_aligned') trendRaw += 22
    else if (snapshot.maAlignment === 'bearish_aligned') trendRaw -= 22
    if (return60dBps !== null) trendRaw += clamp(return60dBps / 120, -18, 18)
    if (return20dBps !== null) trendRaw += clamp(return20dBps / 100, -12, 12)
    if (snapshot.macdCross === 'golden_cross') trendRaw += 8
    else if (snapshot.macdCross === 'death_cross') trendRaw -= 8
    else if (snapshot.macdHist !== null) {
      if (snapshot.macdHist > 0) trendRaw += 3
      else if (snapshot.macdHist < 0) trendRaw -= 3
    }
    const trendScore = clamp(Math.round(trendRaw), 0, 100)

    // 2. Volatility score (0..100, lower volatility = higher score)
    const annVolPct = annualizedVolBps !== null ? annualizedVolBps / 100 : 22
    const volComponent = clamp(105 - annVolPct * 2, 0, 100)
    const ddComponent = clamp(100 - Math.abs(drawdown180dPct ?? 0) * 2.2, 0, 100)
    const volatilityScore = clamp(Math.round(volComponent * 0.75 + ddComponent * 0.25), 0, 100)

    // 3. Pullback score (0..100, rewards healthy pullback near MA5, penalizes overextendedAboveMa5)
    let pullbackRaw = 55
    if (snapshot.overextendedAboveMa5) {
      const excessOver5 = Math.max(0, (biasMa5Pct ?? 6) - 5)
      pullbackRaw = clamp(28 - excessOver5 * 4, 4, 28)
    } else if (biasMa5Pct !== null) {
      if (biasMa5Pct >= -3 && biasMa5Pct <= 1.5) pullbackRaw += 22
      else if (biasMa5Pct > 1.5 && biasMa5Pct <= 3.5) pullbackRaw += 6
      else if (biasMa5Pct > 3.5) pullbackRaw -= 10
      else if (biasMa5Pct >= -8) pullbackRaw += 16
      else pullbackRaw += 2
    }
    if (snapshot.buyZoneSignal === 'trend_pullback') pullbackRaw += 18
    else if (snapshot.buyZoneSignal === 'oversold_pullback') pullbackRaw += 14
    else if (snapshot.buyZoneSignal === 'breakout_watch') pullbackRaw += 6
    else if (snapshot.buyZoneSignal === 'overextended_chase_risk') pullbackRaw -= 22
    else if (snapshot.buyZoneSignal === 'downtrend_caution') pullbackRaw -= 10

    if (rsi14 !== null) {
      if (rsi14 < 30) pullbackRaw += 10
      else if (rsi14 <= 52) pullbackRaw += 8
      else if (rsi14 >= 72) pullbackRaw -= 15
    }
    if (drawdown180dPct !== null && drawdown180dPct <= -5 && drawdown180dPct >= -20) {
      pullbackRaw += 6
    }
    const pullbackScore = clamp(Math.round(pullbackRaw), 0, 100)

    // 4. Liquidity score (0..100)
    const liquidityScore = computeLiquidityScore(cleanBars, snapshot.volumeRatio5d, entry.sourceBucket)

    // Real fundamentals normalization (gracefully falls back when absent)
    const normFund = normalizeScreenerFundamentals(entry.fundamentals)
    const fundamentalHighlights = buildFundamentalHighlights(normFund, locale)
    const qvFundamentals = scoreQualityValueFundamentals(normFund)
    const hasRealDividendYield = normFund.dividendYieldPct !== null

    // 5. Income / Defensive yield score (0..100)
    // Use real dividend yield + payout/volatility stability when available for dividend/value lenses;
    // gracefully fall back to heuristic profile when absent.
    const useRealDividendScore =
      hasRealDividendYield &&
      (strategyId === 'low_vol_dividend' || strategyId === 'quality_value')

    const incomeOrYieldScore = useRealDividendScore
      ? computeRealDividendYieldScore({
          dividendYieldPct: normFund.dividendYieldPct!,
          peTtm: normFund.peTtm,
          roePct: normFund.roePct,
          confidence: normFund.confidence,
          annualizedVolBps,
          drawdown180dPct,
          return60dBps
        })
      : computeIncomeOrYieldScore({
          symbol: entry.symbol,
          name: entry.name,
          assetClass: entry.assetClass,
          isDividendOrBondHint: entry.isDividendOrBondHint,
          annualizedVolBps,
          drawdown180dPct,
          return60dBps
        })

    // Determine effective factor source and strategy weights
    let factorSource: QuantScreenerFactorSource = 'price_heuristic_fallback'
    const effectiveWeights =
      strategyId === 'low_vol_dividend' && hasRealDividendYield && normFund.confidence !== 'low'
        ? LOW_VOL_DIVIDEND_REAL_WEIGHTS
        : baseWeights

    // Composite weighted score
    let composite =
      trendScore * effectiveWeights.trend +
      volatilityScore * effectiveWeights.volatility +
      pullbackScore * effectiveWeights.pullback +
      liquidityScore * effectiveWeights.liquidity +
      incomeOrYieldScore * effectiveWeights.income

    if (strategyId === 'quality_value' && qvFundamentals.hasMetrics) {
      factorSource = 'real_fundamentals'
      const fundBlendWeight =
        normFund.confidence === 'low'
          ? 0.25
          : normFund.confidence === 'medium'
            ? 0.38
            : 0.45
      composite = composite * (1 - fundBlendWeight) + qvFundamentals.score * fundBlendWeight
    } else if (strategyId === 'low_vol_dividend' && hasRealDividendYield) {
      factorSource = 'real_fundamentals'
    }

    // Anti-chase guardrail penalty when overextended above MA5
    if (snapshot.overextendedAboveMa5) {
      composite -= strategyId === 'momentum_anti_chase' ? 14 : 6
    }

    const score = clamp(Math.round(composite), 0, 100)

    // Transparent bilingual evidence (zero black-box) with Observed / Inferred provenance
    const whySelectedEvidence: ScreeningEvidenceItem[] = []
    const whyCaution: string[] = []

    if (strategyId === 'quality_value' && qvFundamentals.hasMetrics && qvFundamentals.score >= 68) {
      const parts: string[] = []
      if (normFund.peTtm !== null && normFund.peTtm > 0) {
        parts.push(isEn ? `PE-TTM ${roundTo(normFund.peTtm, 1)}x` : `PE-TTM ${roundTo(normFund.peTtm, 1)}倍`)
      }
      if (normFund.pb !== null && normFund.pb > 0) {
        parts.push(isEn ? `PB ${roundTo(normFund.pb, 2)}x` : `PB ${roundTo(normFund.pb, 2)}倍`)
      }
      if (normFund.roePct !== null) {
        parts.push(`ROE ${roundTo(normFund.roePct, 1)}%`)
      }
      if (parts.length > 0) {
        whySelectedEvidence.push({
          code: 'fundamentals_quality_value',
          text: isEn
            ? `Real fundamental quality & valuation (${parts.join(', ')})`
            : `真实基本面估值与盈利俱佳（${parts.join('，')}）`,
          source: 'fundamentals_snapshot',
          evidenceKind: 'observed'
        })
      }
    }

    if (
      strategyId === 'low_vol_dividend' &&
      hasRealDividendYield &&
      normFund.dividendYieldPct! >= 3.0 &&
      incomeOrYieldScore >= 65
    ) {
      whySelectedEvidence.push({
        code: 'fundamentals_dividend_yield',
        text: isEn
          ? `Verified dividend yield ${roundTo(normFund.dividendYieldPct!, 2)}% with stable volatility (income score ${incomeOrYieldScore})`
          : `真实股息率达 ${roundTo(normFund.dividendYieldPct!, 2)}% 且波动稳健（收益防守分 ${incomeOrYieldScore}）`,
        source: 'fundamentals_snapshot',
        evidenceKind: 'observed'
      })
    }

    if (snapshot.maAlignment === 'bullish_aligned') {
      whySelectedEvidence.push({
        code: 'ma_bullish_alignment',
        text: isEn
          ? `Bullish MA alignment${return60dBps !== null ? ` with ${formatBpsPct(return60dBps)} 60d return` : ''}`
          : `均线呈多头排列${return60dBps !== null ? `，60日收益 ${formatBpsPct(return60dBps)}` : ''}`,
        source: 'ohlcv_confirmed_bars',
        evidenceKind: 'observed'
      })
    } else if (return20dBps !== null && return20dBps >= 300) {
      whySelectedEvidence.push({
        code: 'momentum_20d_positive',
        text: isEn
          ? `Positive 20d momentum (${formatBpsPct(return20dBps)})`
          : `近20个交易日保持正向动量（${formatBpsPct(return20dBps)}）`,
        source: 'ohlcv_confirmed_bars',
        evidenceKind: 'observed'
      })
    }

    if (volatilityScore >= 70 && annualizedVolBps !== null) {
      whySelectedEvidence.push({
        code: 'low_annualized_volatility',
        text: isEn
          ? `Low annualized volatility (${(annualizedVolBps / 100).toFixed(1)}%) with contained drawdown`
          : `年化波动率较低（${(annualizedVolBps / 100).toFixed(1)}%），回撤控制稳健`,
        source: 'ohlcv_confirmed_bars',
        evidenceKind: 'observed'
      })
    }

    if (!snapshot.overextendedAboveMa5 && pullbackScore >= 68) {
      const biasTxt = biasMa5Pct !== null ? `${biasMa5Pct >= 0 ? '+' : ''}${biasMa5Pct.toFixed(1)}%` : '0.0%'
      whySelectedEvidence.push({
        code: 'pullback_anti_chase_zone',
        text: isEn
          ? `Healthy pullback near MA5 (bias ${biasTxt}), passing anti-chase discipline`
          : `健康回踩均线（MA5 偏离 ${biasTxt}），符合防追高纪律`,
        source: 'factor_model_pullback',
        evidenceKind: 'inferred'
      })
    }

    if (
      incomeOrYieldScore >= 72 &&
      !(strategyId === 'low_vol_dividend' && hasRealDividendYield && normFund.dividendYieldPct! >= 3.0)
    ) {
      whySelectedEvidence.push({
        code: 'defensive_income_profile',
        text: isEn
          ? `Defensive / dividend income profile (score ${incomeOrYieldScore})`
          : `红利或防守型收益特征突出（收益防守分 ${incomeOrYieldScore}）`,
        source: useRealDividendScore ? 'fundamentals_snapshot' : 'price_heuristic_model',
        evidenceKind: useRealDividendScore ? 'observed' : 'inferred'
      })
    }

    if (liquidityScore >= 75 && whySelectedEvidence.length < 4) {
      whySelectedEvidence.push({
        code: 'verified_liquidity',
        text: isEn
          ? `Solid trading liquidity (score ${liquidityScore})`
          : `历史成交流动性充足（流动性分 ${liquidityScore}）`,
        source: 'ohlcv_confirmed_bars',
        evidenceKind: 'observed'
      })
    }

    if (whySelectedEvidence.length === 0) {
      whySelectedEvidence.push({
        code: 'balanced_multi_factor_profile',
        text: isEn
          ? `Balanced multi-factor profile (composite score ${score}, ${cleanBars.length} cached bars)`
          : `多因子综合表现均衡（综合分 ${score}，已覆盖 ${cleanBars.length} 根日线）`,
        source: 'multi_factor_composite',
        evidenceKind: 'inferred'
      })
    }

    const cappedWhySelectedEvidence = whySelectedEvidence.slice(0, 4)
    const whySelected = cappedWhySelectedEvidence.map((ev) => ev.text)
    const whyNowEvidence = buildWhyNowEvidence({
      cleanBars,
      snapshot,
      return20dBps,
      recentCatalysts: entry.recentCatalysts,
      recentQuoteChangeBps: entry.recentQuoteChangeBps,
      locale
    })

    if (snapshot.overextendedAboveMa5) {
      const biasTxt = biasMa5Pct !== null ? `+${biasMa5Pct.toFixed(1)}%` : '>5%'
      whyCaution.push(
        isEn
          ? `Overextended ${biasTxt} above MA5; short-term chase risk`
          : `高于 MA5 偏离 ${biasTxt}，存在短期追高回撤风险`
      )
    }

    if (rsi14 !== null && rsi14 >= 70) {
      whyCaution.push(
        isEn
          ? `RSI14 at ${rsi14.toFixed(1)} (overbought zone)`
          : `RSI14 达 ${rsi14.toFixed(1)}，处于短期超买区间`
      )
    }

    if (snapshot.maAlignment === 'bearish_aligned') {
      whyCaution.push(
        isEn
          ? `Bearish MA alignment; wait for trend stabilization`
          : `均线呈空头排列，需警惕下行趋势惯性`
      )
    }

    if (annualizedVolBps !== null && annualizedVolBps >= 3200) {
      whyCaution.push(
        isEn
          ? `Elevated annualized volatility (${(annualizedVolBps / 100).toFixed(1)}%); size position conservatively`
          : `年化波动率偏高（${(annualizedVolBps / 100).toFixed(1)}%），建议控制单标的仓位`
      )
    }

    if (drawdown180dPct !== null && drawdown180dPct <= -20) {
      whyCaution.push(
        isEn
          ? `Drawdown of ${drawdown180dPct.toFixed(1)}% from 180d high`
          : `距180日高点回撤 ${drawdown180dPct.toFixed(1)}%，修复或需时间`
      )
    }

    if (factorSource === 'real_fundamentals' && normFund.peTtm !== null && normFund.peTtm <= 0) {
      whyCaution.push(
        isEn
          ? `Negative or zero PE-TTM (${roundTo(normFund.peTtm, 1)}x); earnings sustainability risk`
          : `市盈率 PE-TTM 为非正值（${roundTo(normFund.peTtm, 1)}倍），需警惕盈利可持续性风险`
      )
    } else if (
      strategyId === 'quality_value' &&
      factorSource === 'real_fundamentals' &&
      normFund.peTtm !== null &&
      normFund.peTtm >= 45
    ) {
      whyCaution.push(
        isEn
          ? `Elevated valuation multiple (PE-TTM ${roundTo(normFund.peTtm, 1)}x)`
          : `估值水平偏高（PE-TTM ${roundTo(normFund.peTtm, 1)}倍）`
      )
    }

    if (
      strategyId === 'low_vol_dividend' &&
      hasRealDividendYield &&
      normFund.dividendYieldPct! < 1.5
    ) {
      whyCaution.push(
        isEn
          ? `Low verified dividend yield (${roundTo(normFund.dividendYieldPct!, 2)}%) for income screen`
          : `真实股息率偏低（${roundTo(normFund.dividendYieldPct!, 2)}%），弱于高股息筛选要求`
      )
    }

    if (factorSource === 'real_fundamentals' && normFund.confidence === 'low' && whyCaution.length < 4) {
      whyCaution.push(
        isEn
          ? 'Fundamental snapshot has low confidence; factor weight moderated conservatively'
          : '基本面快照置信度偏低，已保守下调基本面因子权重'
      )
    }

    if (cleanBars.length < 60 && whyCaution.length < 4) {
      whyCaution.push(
        isEn
          ? `Only ${cleanBars.length} cached bars (< 60 trading days); long-horizon trend data is limited`
          : `历史日线仅 ${cleanBars.length} 根（不足 60 个交易日），长周期信号参考有限`
      )
    }

    const splitJumps = detectSplitLikeDailyJumps(cleanBars)
    if (splitJumps.length > 0 && whyCaution.length < 4) {
      whyCaution.push(
        isEn
          ? `Detected ${splitJumps.length} split-like daily price jump(s); verify QFQ adjustment before relying on factor scores`
          : `检测到 ${splitJumps.length} 处疑似未复权除权跳变，请核验前复权数据后再参考因子评分`
      )
    }

    scored.push({
      symbol: entry.symbol,
      market: entry.market,
      name: entry.name,
      sourceBucket: entry.sourceBucket,
      score,
      rank: 0,
      factorScores: {
        trendScore,
        volatilityScore,
        pullbackScore,
        liquidityScore,
        incomeOrYieldScore
      },
      metrics: {
        return20dBps,
        return60dBps,
        annualizedVolBps,
        drawdown180dPct,
        biasMa5Pct,
        rsi14,
        buyZoneSignal: snapshot.buyZoneSignal
      },
      whySelected,
      whySelectedEvidence: cappedWhySelectedEvidence,
      whyNowEvidence,
      whyCaution: whyCaution.slice(0, 4),
      barCount: cleanBars.length,
      asOfDate: snapshot.asOfDate,
      factorSource,
      fundamentalHighlights
    })
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score
    if (b.factorScores.trendScore !== a.factorScores.trendScore) {
      return b.factorScores.trendScore - a.factorScores.trendScore
    }
    if (b.factorScores.volatilityScore !== a.factorScores.volatilityScore) {
      return b.factorScores.volatilityScore - a.factorScores.volatilityScore
    }
    const symCmp = a.symbol.localeCompare(b.symbol)
    return symCmp !== 0 ? symCmp : a.market.localeCompare(b.market)
  })

  const qualifiedCount = scored.length
  const ranked = scored.map((item, idx) => ({ ...item, rank: idx + 1 }))
  const maxItems =
    typeof input.limit === 'number' && Number.isFinite(input.limit) && input.limit > 0
      ? Math.trunc(input.limit)
      : ranked.length

  return {
    strategyId,
    universeCount: input.entries.length,
    qualifiedCount,
    insufficientDataCount,
    items: ranked.slice(0, maxItems),
    computedAt
  }
}

// ---------------------------------------------------------------------------
// 2. ETF Dual-Momentum Rotation
// ---------------------------------------------------------------------------

export interface EtfRotationEntryInput {
  symbol: string
  market: Market
  name: string
  bars: readonly OhlcvBarRecord[]
  isHeld?: boolean
  currentWeightBps?: number
}

export interface ComputeEtfRotationInput {
  config?: Pick<
    EtfRotationRequest,
    'lookbackShortDays' | 'lookbackLongDays' | 'topN' | 'absMomentumThresholdBps' | 'roundTripCostBps'
  >
  entries: readonly EtfRotationEntryInput[]
  locale?: AppLocale
  nowIso?: string
}

export function computeEtfDualMomentumRotationPure(input: ComputeEtfRotationInput): EtfRotationResult {
  const locale: AppLocale = input.locale ?? getAppLocale()
  const isEn = locale === 'en'
  const computedAt = input.nowIso ?? new Date().toISOString()

  const lookbackShortDays = clampInt(input.config?.lookbackShortDays ?? 20, 5, 120)
  const lookbackLongDays = clampInt(
    input.config?.lookbackLongDays ?? 60,
    Math.max(10, lookbackShortDays),
    252
  )
  const topN = clampInt(input.config?.topN ?? 2, 1, 10)
  const absMomentumThresholdBps = normalizeZero(
    Math.round(clamp(input.config?.absMomentumThresholdBps ?? 0, -5000, 5000))
  )
  const roundTripCostBps = clampInt(input.config?.roundTripCostBps ?? 30, 0, 500)

  const candidates: EtfRotationCandidate[] = input.entries.map((entry) => {
    const cleanBars = normalizeCleanBars(entry.bars)
    const closes = cleanBars.map((b) => b.close)
    const shortReturnBps = computeLookbackReturnBps(closes, lookbackShortDays)
    const longReturnBps = computeLookbackReturnBps(closes, lookbackLongDays)
    const compositeScoreBps =
      shortReturnBps !== null && longReturnBps !== null
        ? normalizeZero(Math.round(shortReturnBps * 0.4 + longReturnBps * 0.6))
        : null
    const absMomentumPass =
      compositeScoreBps !== null && compositeScoreBps > absMomentumThresholdBps
    const annualizedVolBps = computeAnnualizedVolBps(closes, 60)
    const currentWeightBps = clampInt(Math.round(entry.currentWeightBps ?? 0), 0, 10_000)

    return {
      symbol: entry.symbol,
      market: entry.market,
      name: entry.name,
      isHeld: entry.isHeld === true || currentWeightBps > 0,
      shortReturnBps,
      longReturnBps,
      compositeScoreBps,
      absMomentumPass,
      annualizedVolBps,
      targetWeightBps: 0,
      currentWeightBps,
      rank: 0,
      barCount: cleanBars.length,
      asOfDate: cleanBars.length > 0 ? cleanBars[cleanBars.length - 1].barDate : null
    }
  })

  candidates.sort((a, b) => {
    const aValid = a.compositeScoreBps !== null
    const bValid = b.compositeScoreBps !== null
    if (aValid && !bValid) return -1
    if (!aValid && bValid) return 1
    if (aValid && bValid && b.compositeScoreBps! !== a.compositeScoreBps!) {
      return b.compositeScoreBps! - a.compositeScoreBps!
    }
    const aVol = a.annualizedVolBps ?? Number.MAX_SAFE_INTEGER
    const bVol = b.annualizedVolBps ?? Number.MAX_SAFE_INTEGER
    if (aVol !== bVol) return aVol - bVol
    return a.symbol.localeCompare(b.symbol)
  })

  for (let i = 0; i < candidates.length; i += 1) {
    candidates[i].rank = i + 1
  }

  const evaluated = candidates.filter((c) => c.compositeScoreBps !== null)
  const passing = evaluated.filter((c) => c.absMomentumPass)

  let regimeMode: EtfRotationResult['regimeMode']
  const recommendedSymbols: string[] = []

  if (evaluated.length === 0) {
    regimeMode = 'insufficient_data'
  } else if (passing.length === 0) {
    regimeMode = 'defensive_cash'
  } else {
    regimeMode = 'invested'
    const selected = passing.slice(0, topN)
    const count = selected.length
    const baseWeight = Math.floor(10_000 / count)
    const remainder = 10_000 - baseWeight * count
    for (let i = 0; i < selected.length; i += 1) {
      selected[i].targetWeightBps = baseWeight + (i === 0 ? remainder : 0)
      recommendedSymbols.push(selected[i].symbol)
    }
  }

  const sumAbsDelta = candidates.reduce(
    (acc, c) => acc + Math.abs(c.targetWeightBps - c.currentWeightBps),
    0
  )
  const estimatedTurnoverBps = normalizeZero(Math.round(sumAbsDelta / 2))
  const estimatedSwitchCostBps = normalizeZero(
    Math.round((estimatedTurnoverBps * roundTripCostBps) / 10_000)
  )

  let netExpectedEdgeNote: string
  if (regimeMode === 'insufficient_data') {
    netExpectedEdgeNote = isEn
      ? `Need at least ${lookbackLongDays} daily bars per ETF to compute dual-momentum signals.`
      : `单只 ETF 至少需要 ${lookbackLongDays} 个交易日历史 K 线才能计算双动量信号。`
  } else if (regimeMode === 'defensive_cash') {
    netExpectedEdgeNote = isEn
      ? `All ${evaluated.length} evaluated ETFs scored at or below ${absMomentumThresholdBps} bps threshold; shift to defensive cash/money-market (est. turnover ${(estimatedTurnoverBps / 100).toFixed(1)}%, cost ${(estimatedSwitchCostBps / 100).toFixed(2)}%).`
      : `全部 ${evaluated.length} 只达标样本综合动量均不高于 ${absMomentumThresholdBps} bps 门槛，建议切换至防守现金/货币缓冲（预计换手 ${(estimatedTurnoverBps / 100).toFixed(1)}%，成本约 ${(estimatedSwitchCostBps / 100).toFixed(2)}%）。`
  } else {
    const selected = candidates.filter((c) => c.targetWeightBps > 0)
    const avgCompBps = Math.round(
      selected.reduce((acc, c) => acc + (c.compositeScoreBps ?? 0), 0) / Math.max(1, selected.length)
    )
    if (estimatedTurnoverBps === 0) {
      netExpectedEdgeNote = isEn
        ? `Current holdings already match Top ${selected.length} momentum leaders (avg ${formatBpsPct(avgCompBps)}); 0.0% turnover and 0.00% switch cost.`
        : `当前持仓已与前 ${selected.length} 名动量领跑标的完全一致（均动量 ${formatBpsPct(avgCompBps)}），无需调仓换手，切换成本为 0.00%。`
    } else if (avgCompBps > estimatedSwitchCostBps * 2) {
      netExpectedEdgeNote = isEn
        ? `Top ${selected.length} composite momentum (${formatBpsPct(avgCompBps)}) comfortably exceeds est. switch cost (${(estimatedSwitchCostBps / 100).toFixed(2)}% at ${(estimatedTurnoverBps / 100).toFixed(1)}% turnover).`
        : `前 ${selected.length} 名优选标的综合动量（${formatBpsPct(avgCompBps)}）显著覆盖预计换仓成本（换手 ${(estimatedTurnoverBps / 100).toFixed(1)}%，双边成本约 ${(estimatedSwitchCostBps / 100).toFixed(2)}%）。`
    } else {
      netExpectedEdgeNote = isEn
        ? `Momentum edge (${formatBpsPct(avgCompBps)}) is narrow relative to est. switch cost (${(estimatedSwitchCostBps / 100).toFixed(2)}%); consider widening rebalance threshold to reduce churn.`
        : `当前动量优势（${formatBpsPct(avgCompBps)}）相对预计换仓成本（${(estimatedSwitchCostBps / 100).toFixed(2)}%）偏窄，建议谨慎换仓以控制摩擦损耗。`
    }
  }

  return {
    regimeMode,
    topN,
    lookbackShortDays,
    lookbackLongDays,
    absMomentumThresholdBps,
    roundTripCostBps,
    candidates,
    recommendedSymbols,
    estimatedTurnoverBps,
    estimatedSwitchCostBps,
    netExpectedEdgeNote,
    computedAt
  }
}
