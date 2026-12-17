// Shared Built-in Quant ETF Universe and Pure Numeric / Bar Helpers.
// Extracted from quantLab.ts for modular maintainability (zero behavior change).
// Zero Electron, DOM, SQLite, or Node-FS dependencies.

import { getAppLocale } from '../i18n/locale'
import type { AppLocale } from '../i18n/types'
import type {
  CurrencyCode,
  Market,
  OhlcvBarRecord
} from '../types/domain'
import { PRICE_SCALE } from './money'

// ---------------------------------------------------------------------------
// Curated Built-in Liquid ETF Universe (CN / HK / US / Gold / Bond)
// ---------------------------------------------------------------------------

export interface BuiltinQuantEtfDefinition {
  symbol: string
  market: Market
  currency: CurrencyCode
  nameZh: string
  nameEn: string
  category: 'broad_equity' | 'midcap_equity' | 'global_equity' | 'dividend' | 'bond' | 'gold'
  isDefensive: boolean
  isIncomeYield: boolean
}

export const BUILTIN_QUANT_ETF_UNIVERSE: readonly BuiltinQuantEtfDefinition[] = [
  {
    symbol: '510300',
    market: 'CN_ETF',
    currency: 'CNY',
    nameZh: '沪深300ETF',
    nameEn: 'CSI 300 ETF',
    category: 'broad_equity',
    isDefensive: false,
    isIncomeYield: false
  },
  {
    symbol: '510500',
    market: 'CN_ETF',
    currency: 'CNY',
    nameZh: '中证500ETF',
    nameEn: 'CSI 500 ETF',
    category: 'midcap_equity',
    isDefensive: false,
    isIncomeYield: false
  },
  {
    symbol: '510880',
    market: 'CN_ETF',
    currency: 'CNY',
    nameZh: '红利ETF',
    nameEn: 'SSE Dividend ETF',
    category: 'dividend',
    isDefensive: true,
    isIncomeYield: true
  },
  {
    symbol: '518880',
    market: 'CN_ETF',
    currency: 'CNY',
    nameZh: '黄金ETF',
    nameEn: 'China Gold ETF',
    category: 'gold',
    isDefensive: true,
    isIncomeYield: false
  },
  {
    symbol: '511010',
    market: 'CN_ETF',
    currency: 'CNY',
    nameZh: '国债ETF',
    nameEn: 'China Treasury Bond ETF',
    category: 'bond',
    isDefensive: true,
    isIncomeYield: true
  },
  {
    symbol: '513100',
    market: 'CN_ETF',
    currency: 'CNY',
    nameZh: '纳指ETF',
    nameEn: 'Nasdaq-100 QDII ETF',
    category: 'global_equity',
    isDefensive: false,
    isIncomeYield: false
  },
  {
    symbol: '2800',
    market: 'HK',
    currency: 'HKD',
    nameZh: '盈富基金 (2800.HK)',
    nameEn: 'Tracker Fund of Hong Kong (2800.HK)',
    category: 'broad_equity',
    isDefensive: false,
    isIncomeYield: true
  },
  {
    symbol: 'SPY',
    market: 'US',
    currency: 'USD',
    nameZh: 'SPDR S&P 500 ETF (SPY)',
    nameEn: 'SPDR S&P 500 ETF (SPY)',
    category: 'broad_equity',
    isDefensive: false,
    isIncomeYield: false
  },
  {
    symbol: 'QQQ',
    market: 'US',
    currency: 'USD',
    nameZh: 'Invesco QQQ Trust (QQQ)',
    nameEn: 'Invesco QQQ Trust (QQQ)',
    category: 'global_equity',
    isDefensive: false,
    isIncomeYield: false
  },
  {
    symbol: 'TLT',
    market: 'US',
    currency: 'USD',
    nameZh: 'iShares 20+ Year Treasury Bond ETF (TLT)',
    nameEn: 'iShares 20+ Year Treasury Bond ETF (TLT)',
    category: 'bond',
    isDefensive: true,
    isIncomeYield: true
  },
  {
    symbol: 'GLD',
    market: 'US',
    currency: 'USD',
    nameZh: 'SPDR Gold Shares (GLD)',
    nameEn: 'SPDR Gold Shares (GLD)',
    category: 'gold',
    isDefensive: true,
    isIncomeYield: false
  },
  {
    symbol: 'SCHD',
    market: 'US',
    currency: 'USD',
    nameZh: 'Schwab U.S. Dividend Equity ETF (SCHD)',
    nameEn: 'Schwab U.S. Dividend Equity ETF (SCHD)',
    category: 'dividend',
    isDefensive: true,
    isIncomeYield: true
  }
] as const

export function getLocalizedBuiltinQuantEtfName(
  def: BuiltinQuantEtfDefinition,
  locale: AppLocale = getAppLocale()
): string {
  if (def.market === 'US' || locale === 'en') return def.nameEn
  return def.nameZh
}

export const BUILTIN_ETF_BY_SYMBOL = new Map<string, BuiltinQuantEtfDefinition>(
  BUILTIN_QUANT_ETF_UNIVERSE.flatMap((def) => {
    const entries: Array<[string, BuiltinQuantEtfDefinition]> = [[def.symbol.toUpperCase(), def]]
    if (def.market === 'HK' && /^\d+$/.test(def.symbol)) {
      entries.push([def.symbol.padStart(5, '0'), def])
    }
    return entries
  })
)

// ---------------------------------------------------------------------------
// Shared Pure Helpers
// ---------------------------------------------------------------------------

export const TRADING_DAYS_PER_YEAR = 252
export const MAX_EQUITY_CURVE_POINTS = 400
export const MIN_SCREENER_BARS = 20

export const INCOME_NAME_RE = /红利|股息|国债|债券|利率债|短融|货币|现金|dividend|treasury|bond|income|yield/i
export const DEFENSIVE_GOLD_RE = /黄金|金价|gold|gld/i

export interface CleanBar {
  barDate: string
  close: number
  volume: number | null
  turnoverMinor: number | null
}

export function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min
  return Math.min(max, Math.max(min, value))
}

export function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min
  return Math.min(max, Math.max(min, Math.trunc(value)))
}

export function normalizeZero(value: number): number {
  return Object.is(value, -0) ? 0 : value
}

export function roundTo(value: number, decimals: number): number {
  if (!Number.isFinite(value)) return 0
  const factor = 10 ** decimals
  return normalizeZero(Math.round(value * factor) / factor)
}

export function formatBpsPct(bps: number): string {
  const pct = bps / 100
  const sign = pct > 0 ? '+' : ''
  return `${sign}${pct.toFixed(1)}%`
}

export function normalizeCleanBars(bars: readonly OhlcvBarRecord[]): CleanBar[] {
  const byDate = new Map<string, CleanBar>()
  for (const bar of bars) {
    if (!bar || bar.barStatus === 'provisional') continue
    if (typeof bar.barDate !== 'string' || bar.barDate.trim().length === 0) continue
    if (!Number.isFinite(bar.closeScaled) || bar.closeScaled <= 0) continue
    const close = bar.closeScaled / PRICE_SCALE
    if (!Number.isFinite(close) || close <= 0) continue
    const volume =
      bar.volume !== null && bar.volume !== undefined && Number.isFinite(bar.volume) && bar.volume >= 0
        ? bar.volume
        : null
    const turnoverMinor =
      bar.turnoverMinor !== null &&
      bar.turnoverMinor !== undefined &&
      Number.isFinite(bar.turnoverMinor) &&
      bar.turnoverMinor >= 0
        ? bar.turnoverMinor
        : null
    byDate.set(bar.barDate, { barDate: bar.barDate, close, volume, turnoverMinor })
  }
  return Array.from(byDate.values()).sort((a, b) => a.barDate.localeCompare(b.barDate))
}

/**
 * Computes lookback return in basis points over `lookbackDays` trading intervals.
 * Requires at least `lookbackDays` bars; when `closes.length === lookbackDays`, compares latest
 * bar against index 0 so boundary 20-bar / 60-bar datasets remain deterministically usable.
 */
export function computeLookbackReturnBps(closes: readonly number[], lookbackDays: number): number | null {
  const n = closes.length
  if (n < lookbackDays || lookbackDays < 1) return null
  const baseIdx = n > lookbackDays ? n - 1 - lookbackDays : 0
  const prev = closes[baseIdx]
  const curr = closes[n - 1]
  if (!Number.isFinite(prev) || prev <= 0 || !Number.isFinite(curr) || curr <= 0) return null
  return normalizeZero(Math.round(((curr - prev) / prev) * 10_000))
}

export function computeAnnualizedVolBps(closes: readonly number[], windowDays = 60): number | null {
  const n = closes.length
  if (n < 5) return null
  const startIdx = Math.max(1, n - windowDays)
  const returns: number[] = []
  for (let i = startIdx; i < n; i += 1) {
    const prev = closes[i - 1]
    const curr = closes[i]
    if (prev > 0 && curr > 0) {
      returns.push((curr - prev) / prev)
    }
  }
  if (returns.length < 3) return null
  const mean = returns.reduce((acc, r) => acc + r, 0) / returns.length
  let sumSq = 0
  for (const r of returns) {
    const diff = r - mean
    sumSq += diff * diff
  }
  const variance = sumSq / (returns.length - 1)
  const dailyStd = Math.sqrt(Math.max(0, variance))
  const annVol = dailyStd * Math.sqrt(TRADING_DAYS_PER_YEAR)
  return normalizeZero(Math.round(annVol * 10_000))
}

export function makeThreeDistinct(low: number, mid: number, high: number, minVal: number, maxVal: number): [number, number, number] {
  const m = clampInt(mid, minVal, maxVal)
  let a = clampInt(low, minVal, maxVal)
  let c = clampInt(high, minVal, maxVal)
  if (a >= m) a = Math.max(minVal, m - 1)
  if (c <= m) c = Math.min(maxVal, m + 1)
  if (a === m && c < maxVal) {
    a = m
    c = Math.min(maxVal, m + 2)
    return [a, Math.min(maxVal, m + 1), c]
  }
  if (c === m && a > minVal) {
    return [Math.max(minVal, m - 2), Math.max(minVal, m - 1), m]
  }
  return [a, m, c]
}
