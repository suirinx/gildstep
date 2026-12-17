import {
  buildEastMoneySecidFromIdentity,
  buildYahooSymbolFromIdentity,
  normalizeInstrumentIdentity
} from '../../../shared/engine/instrumentIdentity'
import { FX_SCALE, FX_SCALE_BIGINT, PRICE_SCALE, mulDivHalfEven, toScaledPrice } from '../../../shared/engine/money'
import type {
  BrokerPriceHistoryInterval,
  BrokerPriceHistoryResponse,
  CurrencyCode,
  Market,
  MarketDataSourcePreference,
  UsMarketDataSource
} from '../../../shared/types/domain'
import { canonicalizeSymbol } from './adapters'
import {
  encodeYahooChartSymbolOnce,
  resolveYahooSafePreviousClose
} from '../../../shared/engine/marketQuoteNormalizer'
import type { QuoteSessionClient } from './sessionClient'

export type PublicKlineInterval = '5m' | '15m' | '30m' | '1d' | '1w' | '1mo'

export const PUBLIC_KLINE_INTERVALS: readonly PublicKlineInterval[] = [
  '5m',
  '15m',
  '30m',
  '1d',
  '1w',
  '1mo'
] as const

export interface InstrumentIdentityHints {
  instrumentType?: string
  exchange?: string
  instrumentIdentityKey?: string
}

export interface PublicSingleQuoteInput extends InstrumentIdentityHints {
  symbol: string
  market: Market
  currency?: CurrencyCode
}

export interface PublicSingleQuoteResult {
  symbol: string
  canonicalSymbol?: string
  isIndex?: boolean
  market: Market
  currency: CurrencyCode
  priceScaled: number | null
  prevCloseScaled: number | null
  changePct: number | null
  openScaled: number | null
  highScaled: number | null
  lowScaled: number | null
  volume: number | null
  week52HighScaled: number | null
  week52LowScaled: number | null
  source: string
  isOfficialBroker: boolean
  observedAt: string | null
  fxToBaseMicros: number | null
}

export interface PublicKlineBar {
  timestamp: string
  dateLabel: string
  open: number
  high: number
  low: number
  close: number
  volume: number | null
}

export interface PublicKlineQuoteSummary {
  lastPriceScaled: number | null
  prevCloseScaled: number | null
  changePct: number | null
  openScaled: number | null
  highScaled: number | null
  lowScaled: number | null
  volume: number | null
  week52HighScaled: number | null
  week52LowScaled: number | null
  observedAt: string | null
}

export interface PublicKlineInput extends InstrumentIdentityHints {
  symbol: string
  market: Market
  interval: PublicKlineInterval
  limit?: number
  currency?: CurrencyCode
}

export interface PublicKlineResponse {
  symbol: string
  canonicalSymbol?: string
  isIndex?: boolean
  market: Market
  interval: PublicKlineInterval
  currency: CurrencyCode
  source: string
  isOfficialBroker: boolean
  quoteSummary: PublicKlineQuoteSummary
  bars: PublicKlineBar[]
  fetchedAt: string
}

export interface PublicKlineDeps {
  sessionClient: QuoteSessionClient
  usMarketDataSource?: UsMarketDataSource
  marketDataSourcePreference?: MarketDataSourcePreference
  brokerPriceHistoryFetcher?: (input: {
    provider: 'schwab' | 'ibkr'
    symbol: string
    interval: BrokerPriceHistoryInterval
  }) => Promise<BrokerPriceHistoryResponse>
  nowProvider?: () => Date
  signal?: AbortSignal
}

interface IndexTargetSpec {
  canonicalSymbol: string
  market: Market
  currency: CurrencyCode
  eastmoneySecid: string | null
  yahooSymbol: string | null
  tencentSymbol?: string | null
}

const KNOWN_INDEX_TARGETS: Readonly<Record<string, IndexTargetSpec>> = {
  CSI300: {
    canonicalSymbol: '000300',
    market: 'CN_A',
    currency: 'CNY',
    eastmoneySecid: '1.000300',
    yahooSymbol: '000300.SS',
    tencentSymbol: 'sh000300'
  },
  '000300': {
    canonicalSymbol: '000300',
    market: 'CN_A',
    currency: 'CNY',
    eastmoneySecid: '1.000300',
    yahooSymbol: '000300.SS',
    tencentSymbol: 'sh000300'
  },
  '000300.SS': {
    canonicalSymbol: '000300',
    market: 'CN_A',
    currency: 'CNY',
    eastmoneySecid: '1.000300',
    yahooSymbol: '000300.SS',
    tencentSymbol: 'sh000300'
  },
  SSE: {
    canonicalSymbol: '000001',
    market: 'CN_A',
    currency: 'CNY',
    eastmoneySecid: '1.000001',
    yahooSymbol: '000001.SS',
    tencentSymbol: 'sh000001'
  },
  '000001': {
    canonicalSymbol: '000001',
    market: 'CN_A',
    currency: 'CNY',
    eastmoneySecid: '1.000001',
    yahooSymbol: '000001.SS',
    tencentSymbol: 'sh000001'
  },
  '000001.SS': {
    canonicalSymbol: '000001.SH',
    market: 'CN_A',
    currency: 'CNY',
    eastmoneySecid: '1.000001',
    yahooSymbol: '000001.SS',
    tencentSymbol: 'sh000001'
  },
  '000001.SH': {
    canonicalSymbol: '000001.SH',
    market: 'CN_A',
    currency: 'CNY',
    eastmoneySecid: '1.000001',
    yahooSymbol: '000001.SS',
    tencentSymbol: 'sh000001'
  },
  SH000001: {
    canonicalSymbol: '000001.SH',
    market: 'CN_A',
    currency: 'CNY',
    eastmoneySecid: '1.000001',
    yahooSymbol: '000001.SS',
    tencentSymbol: 'sh000001'
  },
  '^SSEC': {
    canonicalSymbol: '000001.SH',
    market: 'CN_A',
    currency: 'CNY',
    eastmoneySecid: '1.000001',
    yahooSymbol: '000001.SS',
    tencentSymbol: 'sh000001'
  },
  '399006': {
    canonicalSymbol: '399006',
    market: 'CN_A',
    currency: 'CNY',
    eastmoneySecid: '0.399006',
    yahooSymbol: '399006.SZ',
    tencentSymbol: 'sz399006'
  },
  '000922': {
    canonicalSymbol: '000922',
    market: 'CN_A',
    currency: 'CNY',
    eastmoneySecid: '1.000922',
    yahooSymbol: null,
    tencentSymbol: 'sh000922'
  },
  SP500: {
    canonicalSymbol: '^GSPC',
    market: 'US',
    currency: 'USD',
    eastmoneySecid: '100.SPX',
    yahooSymbol: '^GSPC',
    tencentSymbol: 'usINX'
  },
  '^GSPC': {
    canonicalSymbol: '^GSPC',
    market: 'US',
    currency: 'USD',
    eastmoneySecid: '100.SPX',
    yahooSymbol: '^GSPC',
    tencentSymbol: 'usINX'
  },
  NDX100: {
    canonicalSymbol: '^NDX',
    market: 'US',
    currency: 'USD',
    eastmoneySecid: '100.NDX',
    yahooSymbol: '^NDX',
    tencentSymbol: 'usNDX'
  },
  '^NDX': {
    canonicalSymbol: '^NDX',
    market: 'US',
    currency: 'USD',
    eastmoneySecid: '100.NDX',
    yahooSymbol: '^NDX',
    tencentSymbol: 'usNDX'
  },
  '^IXIC': {
    canonicalSymbol: '^IXIC',
    market: 'US',
    currency: 'USD',
    eastmoneySecid: '100.IXIC',
    yahooSymbol: '^IXIC',
    tencentSymbol: 'usIXIC'
  },
  DJI: {
    canonicalSymbol: '^DJI',
    market: 'US',
    currency: 'USD',
    eastmoneySecid: '100.DJIA',
    yahooSymbol: '^DJI',
    tencentSymbol: 'usDJI'
  },
  '^DJI': {
    canonicalSymbol: '^DJI',
    market: 'US',
    currency: 'USD',
    eastmoneySecid: '100.DJIA',
    yahooSymbol: '^DJI',
    tencentSymbol: 'usDJI'
  },
  '^RUT': {
    canonicalSymbol: '^RUT',
    market: 'US',
    currency: 'USD',
    eastmoneySecid: null,
    yahooSymbol: '^RUT',
    tencentSymbol: null
  },
  '^SOX': {
    canonicalSymbol: '^SOX',
    market: 'US',
    currency: 'USD',
    eastmoneySecid: null,
    yahooSymbol: '^SOX',
    tencentSymbol: null
  },
  'NQ=F': {
    canonicalSymbol: 'NQ=F',
    market: 'US',
    currency: 'USD',
    eastmoneySecid: null,
    yahooSymbol: 'NQ=F',
    tencentSymbol: null
  },
  'ES=F': {
    canonicalSymbol: 'ES=F',
    market: 'US',
    currency: 'USD',
    eastmoneySecid: null,
    yahooSymbol: 'ES=F',
    tencentSymbol: null
  },
  'YM=F': {
    canonicalSymbol: 'YM=F',
    market: 'US',
    currency: 'USD',
    eastmoneySecid: null,
    yahooSymbol: 'YM=F',
    tencentSymbol: null
  },
  HSI: {
    canonicalSymbol: '^HSI',
    market: 'HK',
    currency: 'HKD',
    eastmoneySecid: '100.HSI',
    yahooSymbol: '^HSI',
    tencentSymbol: 'hkHSI'
  },
  '^HSI': {
    canonicalSymbol: '^HSI',
    market: 'HK',
    currency: 'HKD',
    eastmoneySecid: '100.HSI',
    yahooSymbol: '^HSI',
    tencentSymbol: 'hkHSI'
  },
  HSTECH: {
    canonicalSymbol: '^HSTECH',
    market: 'HK',
    currency: 'HKD',
    eastmoneySecid: '124.HSTECH',
    yahooSymbol: 'HSTECH.HK',
    tencentSymbol: 'hkHSTECH'
  },
  '^HSTECH': {
    canonicalSymbol: '^HSTECH',
    market: 'HK',
    currency: 'HKD',
    eastmoneySecid: '124.HSTECH',
    yahooSymbol: 'HSTECH.HK',
    tencentSymbol: 'hkHSTECH'
  },
  'HSTECH.HK': {
    canonicalSymbol: '^HSTECH',
    market: 'HK',
    currency: 'HKD',
    eastmoneySecid: '124.HSTECH',
    yahooSymbol: 'HSTECH.HK',
    tencentSymbol: 'hkHSTECH'
  },
  N225: {
    canonicalSymbol: '^N225',
    market: 'JP',
    currency: 'JPY',
    eastmoneySecid: '100.N225',
    yahooSymbol: '^N225',
    tencentSymbol: null
  },
  '^N225': {
    canonicalSymbol: '^N225',
    market: 'JP',
    currency: 'JPY',
    eastmoneySecid: '100.N225',
    yahooSymbol: '^N225',
    tencentSymbol: null
  },
  KOSPI: {
    canonicalSymbol: '^KS11',
    market: 'KR',
    currency: 'KRW',
    eastmoneySecid: '100.KS11',
    yahooSymbol: '^KS11',
    tencentSymbol: null
  },
  '^KS11': {
    canonicalSymbol: '^KS11',
    market: 'KR',
    currency: 'KRW',
    eastmoneySecid: '100.KS11',
    yahooSymbol: '^KS11',
    tencentSymbol: null
  },
  '^GDAXI': {
    canonicalSymbol: '^GDAXI',
    market: 'US',
    currency: 'EUR',
    eastmoneySecid: '100.GDAXI',
    yahooSymbol: '^GDAXI',
    tencentSymbol: null
  },
  '^FTSE': {
    canonicalSymbol: '^FTSE',
    market: 'US',
    currency: 'GBP',
    eastmoneySecid: '100.FTSE',
    yahooSymbol: '^FTSE',
    tencentSymbol: null
  }
}

export function resolveDefaultMarketCurrency(market: Market): CurrencyCode {
  switch (market) {
    case 'CN_A':
    case 'CN_ETF':
    case 'CN_OTC_FUND':
    case 'GOLD_CN':
      return 'CNY'
    case 'HK':
      return 'HKD'
    case 'JP':
      return 'JPY'
    case 'KR':
      return 'KRW'
    case 'US':
    case 'GOLD_INTL':
    case 'CRYPTO':
    default:
      return 'USD'
  }
}

export function isKnownIndexSymbol(
  symbol: string,
  market: Market,
  hints?: InstrumentIdentityHints
): boolean {
  const upper = symbol.trim().toUpperCase()
  if (upper.startsWith('^')) return true
  return resolveIndexTarget(symbol, market, hints) !== null
}

function resolveIndexTarget(
  symbol: string,
  market: Market,
  hints?: InstrumentIdentityHints
): IndexTargetSpec | null {
  const upper = symbol.trim().toUpperCase()
  const clean = upper.replace(/\.(SH|SS|SZ|HK|US)$/i, '')
  const typeUpper = hints?.instrumentType?.trim().toUpperCase() ?? ''
  const exchangeUpper = hints?.exchange?.trim().toUpperCase() ?? ''
  const identityKeyUpper = hints?.instrumentIdentityKey?.trim().toUpperCase() ?? ''

  // Explicit non-index instrument type (e.g. STOCK / ETF / FUND) must never be hijacked into an index
  if (typeUpper && typeUpper !== 'INDEX' && !upper.startsWith('^')) {
    return null
  }
  // 000001.SZ / SZ000001 / explicit SZ exchange is Ping An Bank (stock), NEVER SSE index!
  if (upper === '000001.SZ' || upper === 'SZ000001' || (clean === '000001' && (exchangeUpper === 'SZ' || exchangeUpper === 'SZSE'))) {
    return null
  }

  // Bare CN_A:000001 MUST resolve as Ping An Bank (stock) unless explicit index/SH identity is supplied!
  if (clean === '000001' && market === 'CN_A') {
    const hasExplicitSseIndexIdentity =
      typeUpper === 'INDEX' ||
      exchangeUpper === 'SH' ||
      exchangeUpper === 'SSE' ||
      identityKeyUpper.includes('INDEX') ||
      identityKeyUpper.includes(':SH:000001') ||
      identityKeyUpper.includes(':SSE:000001') ||
      upper === '000001.SH' ||
      upper === '000001.SS' ||
      upper === 'SH000001' ||
      upper === 'SSE' ||
      upper === '^SSEC'
    if (!hasExplicitSseIndexIdentity) {
      return null
    }
    return KNOWN_INDEX_TARGETS.SSE
  }

  const spec = KNOWN_INDEX_TARGETS[upper] ?? KNOWN_INDEX_TARGETS[clean] ?? null
  if (!spec) return null
  if ((clean === '000300' || clean === '000001' || clean === '399006' || clean === '000922') && market !== 'CN_A') {
    return null
  }
  return spec
}

function safePositiveNumber(raw: unknown): number | null {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw > 0 ? raw : null
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!trimmed || trimmed === '-' || trimmed === '--') return null
    const parsed = Number(trimmed)
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null
  }
  return null
}

function safeNonNegativeNumber(raw: unknown): number | null {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw >= 0 ? raw : null
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!trimmed || trimmed === '-' || trimmed === '--') return null
    const parsed = Number(trimmed)
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : null
  }
  return null
}

function numberToScaled(val: number | null): number | null {
  if (val === null || !Number.isFinite(val) || val <= 0) return null
  try {
    return toScaledPrice(val)
  } catch {
    const rounded = Math.round(val * PRICE_SCALE)
    return Number.isSafeInteger(rounded) && rounded > 0 ? rounded : null
  }
}

function computeChangePct(last: number | null, prevClose: number | null): number | null {
  if (last === null || prevClose === null || prevClose <= 0 || last <= 0) return null
  const pct = ((last - prevClose) / prevClose) * 100
  return Number.isFinite(pct) ? Math.round(pct * 100) / 100 : null
}

function buildEmptyQuoteSummary(): PublicKlineQuoteSummary {
  return {
    lastPriceScaled: null,
    prevCloseScaled: null,
    changePct: null,
    openScaled: null,
    highScaled: null,
    lowScaled: null,
    volume: null,
    week52HighScaled: null,
    week52LowScaled: null,
    observedAt: null
  }
}

function hasSufficient52WeekSpan(
  bars: readonly PublicKlineBar[],
  interval: PublicKlineInterval
): boolean {
  if (interval === '5m' || interval === '15m' || interval === '30m') return false
  if (bars.length === 0) return false
  if (interval === '1d' && bars.length >= 200) return true
  if (interval === '1w' && bars.length >= 50) return true
  if (interval === '1mo' && bars.length >= 12) return true
  const firstMs = Date.parse(bars[0].timestamp)
  const lastMs = Date.parse(bars[bars.length - 1].timestamp)
  if (Number.isFinite(firstMs) && Number.isFinite(lastMs)) {
    const spanDays = (lastMs - firstMs) / 86_400_000
    if (spanDays >= 320) return true
  }
  return false
}

function buildQuoteSummaryFromBars(
  bars: readonly PublicKlineBar[],
  overrides?: Partial<{
    lastPrice: number | null
    prevClose: number | null
    open: number | null
    high: number | null
    low: number | null
    volume: number | null
    week52High: number | null
    week52Low: number | null
    observedAt: string | null
  }>,
  options?: { isIntraday?: boolean; interval?: PublicKlineInterval }
): PublicKlineQuoteSummary {
  const interval: PublicKlineInterval =
    options?.interval ?? (options?.isIntraday ? '15m' : '1d')
  const isIntraday =
    options?.isIntraday ?? (interval === '5m' || interval === '15m' || interval === '30m')
  const isDaily = interval === '1d' && !isIntraday
  const lastBar = bars.length > 0 ? bars[bars.length - 1] : null
  const prevBar = bars.length > 1 ? bars[bars.length - 2] : null

  // Only compute 52W high/low when bar history actually covers ~52 weeks,
  // and slice strictly to the trailing 365 calendar days ending on the latest bar date!
  let computedHigh: number | null = null
  let computedLow: number | null = null
  if (hasSufficient52WeekSpan(bars, interval) && lastBar) {
    const latestMs = Date.parse(lastBar.timestamp)
    const cutoffMs = Number.isFinite(latestMs)
      ? latestMs - 365 * 86_400_000
      : Number.NEGATIVE_INFINITY
    for (const bar of bars) {
      const barMs = Date.parse(bar.timestamp)
      if (Number.isFinite(barMs) && barMs < cutoffMs) continue
      if (bar.high > 0 && (computedHigh === null || bar.high > computedHigh)) {
        computedHigh = bar.high
      }
      if (bar.low > 0 && (computedLow === null || bar.low < computedLow)) {
        computedLow = bar.low
      }
    }
  }

  const lastPrice = overrides?.lastPrice ?? lastBar?.close ?? null
  // Do NOT fabricate daily prevClose/open/high/low/volume from weekly, monthly, or intraday bars!
  const prevClose = isDaily
    ? (overrides?.prevClose ?? prevBar?.close ?? lastBar?.open ?? null)
    : (overrides?.prevClose ?? null)
  const open =
    overrides && Object.prototype.hasOwnProperty.call(overrides, 'open')
      ? (overrides.open ?? null)
      : isDaily
        ? (lastBar?.open ?? null)
        : null
  const high = isDaily ? (overrides?.high ?? lastBar?.high ?? null) : (overrides?.high ?? null)
  const low = isDaily ? (overrides?.low ?? lastBar?.low ?? null) : (overrides?.low ?? null)
  const volume =
    overrides && Object.prototype.hasOwnProperty.call(overrides, 'volume')
      ? (overrides.volume ?? null)
      : isDaily || isIntraday
        ? (lastBar?.volume ?? null)
        : null
  const week52High = overrides?.week52High ?? computedHigh
  const week52Low = overrides?.week52Low ?? computedLow
  const observedAt = overrides?.observedAt ?? lastBar?.timestamp ?? null

  return {
    lastPriceScaled: numberToScaled(lastPrice),
    prevCloseScaled: numberToScaled(prevClose),
    changePct: computeChangePct(lastPrice, prevClose),
    openScaled: numberToScaled(open),
    highScaled: numberToScaled(high),
    lowScaled: numberToScaled(low),
    volume,
    week52HighScaled: numberToScaled(week52High),
    week52LowScaled: numberToScaled(week52Low),
    observedAt
  }
}

function formatEpochToDateLabel(
  epochSeconds: number,
  gmtOffsetSeconds: number,
  isIntraday: boolean
): { timestamp: string; dateLabel: string } {
  const utcDate = new Date(epochSeconds * 1000)
  const localMs = (epochSeconds + gmtOffsetSeconds) * 1000
  const local = new Date(localMs)
  const y = local.getUTCFullYear()
  const m = String(local.getUTCMonth() + 1).padStart(2, '0')
  const d = String(local.getUTCDate()).padStart(2, '0')
  const hh = String(local.getUTCHours()).padStart(2, '0')
  const mm = String(local.getUTCMinutes()).padStart(2, '0')
  return {
    timestamp: utcDate.toISOString(),
    dateLabel: isIntraday ? `${m}-${d} ${hh}:${mm}` : `${y}-${m}-${d}`
  }
}

function resolveEastMoneyKlt(interval: PublicKlineInterval): number {
  switch (interval) {
    case '5m':
      return 5
    case '15m':
      return 15
    case '30m':
      return 30
    case '1d':
      return 101
    case '1w':
      return 102
    case '1mo':
      return 103
  }
}

function resolveYahooIntervalAndRange(interval: PublicKlineInterval): {
  yahooInterval: string
  yahooRange: string
} {
  switch (interval) {
    case '5m':
      return { yahooInterval: '5m', yahooRange: '5d' }
    case '15m':
      return { yahooInterval: '15m', yahooRange: '1mo' }
    case '30m':
      return { yahooInterval: '30m', yahooRange: '1mo' }
    case '1d':
      return { yahooInterval: '1d', yahooRange: '2y' }
    case '1w':
      return { yahooInterval: '1wk', yahooRange: '5y' }
    case '1mo':
      return { yahooInterval: '1mo', yahooRange: '10y' }
  }
}

export interface EastMoneyPublicKlinePayload {
  data?: {
    code?: string
    market?: number
    name?: string
    preKPrice?: number | string | null
    klines?: string[]
  } | null
}

/**
 * Pure parser for EastMoney `push2his.eastmoney.com/api/qt/stock/kline/get` responses.
 * Handles both intraday (`5m`/`15m`/`30m` -> `YYYY-MM-DD HH:mm`) and daily/weekly/monthly bars.
 */
export function parseEastMoneyPublicKlineResponse(
  payload: EastMoneyPublicKlinePayload,
  interval: PublicKlineInterval,
  limit = 120
): { bars: PublicKlineBar[]; quoteSummary: PublicKlineQuoteSummary } {
  const rawLines = payload?.data?.klines
  if (!Array.isArray(rawLines) || rawLines.length === 0) {
    return { bars: [], quoteSummary: buildEmptyQuoteSummary() }
  }
  const isIntraday = interval === '5m' || interval === '15m' || interval === '30m'
  const parsed: PublicKlineBar[] = []

  for (const line of rawLines) {
    if (typeof line !== 'string') continue
    const parts = line.split(',')
    if (parts.length < 5) continue
    const rawDate = parts[0]?.trim() ?? ''
    if (!rawDate) continue
    const open = safePositiveNumber(parts[1])
    const close = safePositiveNumber(parts[2])
    const high = safePositiveNumber(parts[3])
    const low = safePositiveNumber(parts[4])
    if (open === null || close === null || high === null || low === null) continue
    const volume = safeNonNegativeNumber(parts[5])
    const normalizedHigh = Math.max(open, close, high)
    const normalizedLow = Math.min(open, close, low)
    const dateLabel =
      isIntraday && rawDate.length >= 16
        ? rawDate.slice(5, 16)
        : rawDate.slice(0, 10)
    const timestamp =
      rawDate.includes(' ')
        ? `${rawDate.replace(' ', 'T')}:00+08:00`
        : `${rawDate.slice(0, 10)}T15:00:00+08:00`
    parsed.push({
      timestamp,
      dateLabel,
      open,
      high: normalizedHigh,
      low: normalizedLow,
      close,
      volume
    })
  }

  const trimmed = parsed.length > limit ? parsed.slice(parsed.length - limit) : parsed
  const preKPrice = safePositiveNumber(payload?.data?.preKPrice)
  const quoteSummary = buildQuoteSummaryFromBars(
    trimmed,
    {
      prevClose:
        interval === '1d'
          ? trimmed.length > 1
            ? trimmed[trimmed.length - 2].close
            : preKPrice
          : isIntraday
            ? preKPrice
            : null
    },
    { isIntraday, interval }
  )
  return { bars: trimmed, quoteSummary }
}

export interface YahooPublicChartPayload {
  chart?: {
    result?: Array<{
      meta?: {
        symbol?: string
        currency?: string
        gmtoffset?: number
        regularMarketPrice?: number | null
        chartPreviousClose?: number | null
        previousClose?: number | null
        regularMarketOpen?: number | null
        regularMarketDayHigh?: number | null
        regularMarketDayLow?: number | null
        regularMarketVolume?: number | null
        fiftyTwoWeekHigh?: number | null
        fiftyTwoWeekLow?: number | null
        regularMarketTime?: number | null
      }
      timestamp?: Array<number | null>
      indicators?: {
        quote?: Array<{
          open?: Array<number | null>
          high?: Array<number | null>
          low?: Array<number | null>
          close?: Array<number | null>
          volume?: Array<number | null>
        }>
      }
    }>
  }
}

/**
 * Pure parser for Yahoo Finance `/v8/finance/chart/{symbol}` responses.
 * Extracts OHLCV bars plus rich live quote metadata (Open/High/Low/PrevClose/Volume/52W range).
 */
export function parseYahooPublicKlineResponse(
  payload: YahooPublicChartPayload,
  interval: PublicKlineInterval,
  limit = 120
): {
  bars: PublicKlineBar[]
  quoteSummary: PublicKlineQuoteSummary
  currencyRaw: string | null
} {
  const result = payload?.chart?.result?.[0]
  if (!result) {
    return { bars: [], quoteSummary: buildEmptyQuoteSummary(), currencyRaw: null }
  }
  const meta = result.meta ?? {}
  const gmtOffset = typeof meta.gmtoffset === 'number' && Number.isFinite(meta.gmtoffset) ? meta.gmtoffset : 0
  const isIntraday = interval === '5m' || interval === '15m' || interval === '30m'
  const timestamps = Array.isArray(result.timestamp) ? result.timestamp : []
  const quote = result.indicators?.quote?.[0] ?? {}
  const opens = Array.isArray(quote.open) ? quote.open : []
  const highs = Array.isArray(quote.high) ? quote.high : []
  const lows = Array.isArray(quote.low) ? quote.low : []
  const closes = Array.isArray(quote.close) ? quote.close : []
  const volumes = Array.isArray(quote.volume) ? quote.volume : []

  const parsed: PublicKlineBar[] = []
  for (let i = 0; i < timestamps.length; i += 1) {
    const ts = timestamps[i]
    if (typeof ts !== 'number' || !Number.isFinite(ts) || ts <= 0) continue
    const close = safePositiveNumber(closes[i])
    if (close === null) continue
    const open = safePositiveNumber(opens[i]) ?? close
    const high = Math.max(open, close, safePositiveNumber(highs[i]) ?? close)
    const low = Math.min(open, close, safePositiveNumber(lows[i]) ?? close)
    const volume = safeNonNegativeNumber(volumes[i])
    const formatted = formatEpochToDateLabel(ts, gmtOffset, isIntraday)
    parsed.push({
      timestamp: formatted.timestamp,
      dateLabel: formatted.dateLabel,
      open,
      high,
      low,
      close,
      volume
    })
  }

  const trimmed = parsed.length > limit ? parsed.slice(parsed.length - limit) : parsed
  const metaObservedAt =
    typeof meta.regularMarketTime === 'number' && Number.isFinite(meta.regularMarketTime) && meta.regularMarketTime > 0
      ? new Date(meta.regularMarketTime * 1000).toISOString()
      : null
  const metaMarketDate =
    typeof meta.regularMarketTime === 'number' && Number.isFinite(meta.regularMarketTime) && meta.regularMarketTime > 0
      ? formatEpochToDateLabel(meta.regularMarketTime, gmtOffset, false).dateLabel
      : null

  const lastBar = trimmed.length > 0 ? trimmed[trimmed.length - 1] : null
  const metaLastPrice = safePositiveNumber(meta.regularMarketPrice)
  const metaDayHigh = safePositiveNumber(meta.regularMarketDayHigh)
  const metaDayLow = safePositiveNumber(meta.regularMarketDayLow)
  const metaDayOpen = safePositiveNumber(meta.regularMarketOpen)
  const isMetaNewerSession = Boolean(
    !isIntraday &&
      metaMarketDate &&
      lastBar &&
      metaMarketDate > lastBar.dateLabel &&
      metaLastPrice !== null &&
      Math.abs(metaLastPrice - lastBar.close) > 1e-6
  )

  // Round 6 (R6-01..R6-03): Safe Yahoo prevClose resolution.
  // NEVER use `meta.chartPreviousClose` on multi-day ranges (`5d`, `6mo`, `1y`, `5y`, `max`)!
  const explicitPrevClose = resolveYahooSafePreviousClose({
    meta: meta as Record<string, unknown>,
    timestamps,
    closes,
    interval,
    range: isIntraday ? '5d' : interval === '1d' ? '1y' : '5y'
  })
  let derivedPrevClose: number | null = explicitPrevClose
  if (derivedPrevClose === null) {
    if (isIntraday && lastBar) {
      const lastDayPrefix = lastBar.dateLabel.slice(0, 5)
      for (let i = trimmed.length - 2; i >= 0; i -= 1) {
        if (trimmed[i].dateLabel.slice(0, 5) !== lastDayPrefix) {
          derivedPrevClose = trimmed[i].close
          break
        }
      }
    } else if (interval === '1d') {
      if (isMetaNewerSession && lastBar) {
        derivedPrevClose = lastBar.close
      } else if (trimmed.length >= 2) {
        derivedPrevClose = trimmed[trimmed.length - 2].close
      }
    }
    // NEVER derive daily prevClose from adjacent weekly (`1w`) or monthly (`1mo`) bars!
  }

  // Never mix yesterday's bar Open with today's live DayHigh/DayLow, and NEVER substitute
  // a weekly, monthly, or intraday minute bar's open for the daily session open.
  let resolvedOpen: number | null = metaDayOpen
  if (resolvedOpen === null && interval === '1d' && lastBar && !isMetaNewerSession) {
    const withinMetaRange =
      (metaDayHigh === null || lastBar.open <= metaDayHigh + 1e-6) &&
      (metaDayLow === null || lastBar.open >= metaDayLow - 1e-6)
    if (withinMetaRange) {
      resolvedOpen = lastBar.open
    }
  }

  const quoteSummary = buildQuoteSummaryFromBars(
    trimmed,
    {
      lastPrice: metaLastPrice,
      prevClose: derivedPrevClose,
      open: resolvedOpen,
      high: metaDayHigh,
      low: metaDayLow,
      volume: safeNonNegativeNumber(meta.regularMarketVolume),
      week52High: safePositiveNumber(meta.fiftyTwoWeekHigh),
      week52Low: safePositiveNumber(meta.fiftyTwoWeekLow),
      observedAt: metaObservedAt
    },
    { isIntraday, interval }
  )

  return {
    bars: trimmed,
    quoteSummary,
    currencyRaw: typeof meta.currency === 'string' ? meta.currency.trim().toUpperCase() : null
  }
}

export interface EastMoneyOtcNavPayload {
  Data?: {
    LSJZList?: Array<{
      FSRQ?: string
      DWJZ?: string | number
      LJJZ?: string | number
      JZZZL?: string | number
    }>
  } | null
}

/**
 * Pure parser for EastMoney official OTC mutual fund historical NAV (`api.fund.eastmoney.com/f10/lsjz`).
 * Returns official confirmed daily/weekly/monthly NAV bars (`open = high = low = close = nav`).
 */
export function parseEastMoneyOtcFundNavResponse(
  payload: EastMoneyOtcNavPayload,
  interval: PublicKlineInterval,
  limit = 120
): { bars: PublicKlineBar[]; quoteSummary: PublicKlineQuoteSummary } {
  if (interval === '5m' || interval === '15m' || interval === '30m') {
    throw new Error(
      `Unsupported intraday interval "${interval}" for CN_OTC_FUND; official OTC fund NAV supports 1d, 1w, or 1mo only`
    )
  }
  const rows = payload?.Data?.LSJZList
  if (!Array.isArray(rows) || rows.length === 0) {
    return { bars: [], quoteSummary: buildEmptyQuoteSummary() }
  }
  const daily: PublicKlineBar[] = []
  for (const row of rows) {
    const date = typeof row?.FSRQ === 'string' ? row.FSRQ.trim().slice(0, 10) : ''
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue
    const nav = safePositiveNumber(row?.DWJZ)
    if (nav === null) continue
    daily.push({
      timestamp: `${date}T15:00:00+08:00`,
      dateLabel: date,
      open: nav,
      high: nav,
      low: nav,
      close: nav,
      volume: null
    })
  }
  // Sort oldest -> newest
  daily.sort((a, b) => a.dateLabel.localeCompare(b.dateLabel))

  let grouped = daily
  if (interval === '1w' || interval === '1mo') {
    const buckets = new Map<string, PublicKlineBar>()
    for (const bar of daily) {
      const key =
        interval === '1mo'
          ? bar.dateLabel.slice(0, 7)
          : (() => {
              const dt = new Date(`${bar.dateLabel}T00:00:00Z`)
              const day = dt.getUTCDay() || 7
              dt.setUTCDate(dt.getUTCDate() - (day - 1))
              return dt.toISOString().slice(0, 10)
            })()
      const existing = buckets.get(key)
      if (!existing) {
        buckets.set(key, { ...bar })
      } else {
        buckets.set(key, {
          timestamp: bar.timestamp,
          dateLabel: bar.dateLabel,
          open: existing.open,
          high: Math.max(existing.high, bar.high),
          low: Math.min(existing.low, bar.low),
          close: bar.close,
          volume: null
        })
      }
    }
    grouped = Array.from(buckets.values())
  }

  const trimmed = grouped.length > limit ? grouped.slice(grouped.length - limit) : grouped
  return {
    bars: trimmed,
    quoteSummary: buildQuoteSummaryFromBars(trimmed, undefined, { interval })
  }
}

function buildYahooSymbolCandidates(
  symbol: string,
  market: Market,
  hints?: InstrumentIdentityHints
): string[] {
  const idx = resolveIndexTarget(symbol, market, hints)
  if (idx) {
    return idx.yahooSymbol ? [idx.yahooSymbol] : []
  }
  if (market === 'GOLD_INTL') {
    // Strictly spot XAU/USD — NEVER substitute COMEX futures (GC=F)!
    return ['XAUUSD=X']
  }
  if (market === 'GOLD_CN' || market === 'CN_OTC_FUND') {
    return []
  }
  const canonical = canonicalizeSymbol(symbol, market)
  if (market === 'CRYPTO') {
    return [`${canonical}-USD`]
  }
  const identity = normalizeInstrumentIdentity({ symbol, market })
  if (market === 'CN_A' && identity.exchange === 'BJ') {
    return []
  }
  const yahooSym = buildYahooSymbolFromIdentity(identity)
  if (yahooSym) return [yahooSym]
  if (market === 'US') return [canonical.replace(/\./g, '-')]
  return []
}

function buildEastMoneySecidCandidates(
  symbol: string,
  market: Market,
  hints?: InstrumentIdentityHints
): string[] {
  const idx = resolveIndexTarget(symbol, market, hints)
  if (idx) {
    return idx.eastmoneySecid ? [idx.eastmoneySecid] : []
  }
  const canonical = canonicalizeSymbol(symbol, market)
  if (market === 'GOLD_CN') {
    if (canonical === 'AU99.95') return ['118.AU9995']
    return ['118.AU9999']
  }
  if (market === 'CN_A' || market === 'CN_ETF') {
    const identity = normalizeInstrumentIdentity({ symbol, market })
    const secid = buildEastMoneySecidFromIdentity(identity)
    return secid ? [secid] : []
  }
  if (market === 'HK') {
    if (/^\d{1,5}$/.test(canonical)) {
      return [`116.${canonical.padStart(5, '0')}`]
    }
    return []
  }
  if (market === 'US') {
    // EastMoney US stocks span 105 (NASDAQ), 106 (NYSE), 107 (AMEX/ETF)
    const clean = canonical.replace(/[^A-Z0-9._-]/g, '')
    if (!clean) return []
    return [`105.${clean}`, `106.${clean}`, `107.${clean}`]
  }
  return []
}

async function fetchEastMoneyBars(
  secids: readonly string[],
  interval: PublicKlineInterval,
  limit: number,
  sessionClient: QuoteSessionClient,
  signal?: AbortSignal
): Promise<{ bars: PublicKlineBar[]; quoteSummary: PublicKlineQuoteSummary } | null> {
  const klt = resolveEastMoneyKlt(interval)
  for (const secid of secids) {
    const url =
      `https://push2his.eastmoney.com/api/qt/stock/kline/get?secid=${encodeURIComponent(secid)}` +
      `&fields1=f1,f2,f3,f4,f5,f6&fields2=f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61` +
      `&klt=${klt}&fqt=1&end=20500101&lmt=${Math.max(10, Math.min(500, limit))}`
    try {
      const res = await sessionClient.fetch(url, {
        headers: { Referer: 'https://quote.eastmoney.com/' },
        signal
      })
      if (res.status < 200 || res.status >= 300) continue
      const parsed = parseEastMoneyPublicKlineResponse(
        res.json<EastMoneyPublicKlinePayload>(),
        interval,
        limit
      )
      if (parsed.bars.length > 0) {
        return parsed
      }
    } catch {
      // Try next secid or fallback source
    }
  }
  return null
}

async function fetchYahooBars(
  yahooSymbols: readonly string[],
  interval: PublicKlineInterval,
  limit: number,
  sessionClient: QuoteSessionClient,
  signal?: AbortSignal
): Promise<{
  bars: PublicKlineBar[]
  quoteSummary: PublicKlineQuoteSummary
  source: string
} | null> {
  const { yahooInterval, yahooRange } = resolveYahooIntervalAndRange(interval)
  const hosts = ['query1.finance.yahoo.com', 'query2.finance.yahoo.com'] as const
  for (const ySym of yahooSymbols) {
    for (const host of hosts) {
      const url = `https://${host}/v8/finance/chart/${encodeYahooChartSymbolOnce(ySym)}?interval=${encodeURIComponent(yahooInterval)}&range=${encodeURIComponent(yahooRange)}`
      try {
        const res = await sessionClient.fetch(url, {
          headers: { Accept: 'application/json' },
          signal
        })
        if (res.status < 200 || res.status >= 300) continue
        const parsed = parseYahooPublicKlineResponse(
          res.json<YahooPublicChartPayload>(),
          interval,
          limit
        )
        if (parsed.bars.length > 0 || parsed.quoteSummary.lastPriceScaled !== null) {
          return {
            bars: parsed.bars,
            quoteSummary: parsed.quoteSummary,
            source: 'yahoo_v8'
          }
        }
      } catch {
        // Fall through to query2 / next fallback
      }
    }
  }
  return null
}

export interface TencentFqklinePayload {
  code?: number
  data?: Record<
    string,
    {
      qfqday?: unknown[][]
      day?: unknown[][]
      qfqweek?: unknown[][]
      week?: unknown[][]
      qfqmonth?: unknown[][]
      month?: unknown[][]
    }
  >
}

export function buildTencentKlineCandidates(
  symbol: string,
  market: Market,
  hints?: InstrumentIdentityHints
): string[] {
  const idx = resolveIndexTarget(symbol, market, hints)
  if (idx) {
    return idx.tencentSymbol ? [idx.tencentSymbol] : []
  }
  const canonical = canonicalizeSymbol(symbol, market)
  if (market === 'CN_A' || market === 'CN_ETF') {
    const identity = normalizeInstrumentIdentity({ symbol, market })
    if (/^\d{6}$/.test(canonical)) {
      if (identity.exchange === 'SH') return [`sh${canonical}`]
      if (identity.exchange === 'SZ') return [`sz${canonical}`]
      if (identity.exchange === 'BJ') return [`bj${canonical}`]
      return canonical.startsWith('6') || canonical.startsWith('5')
        ? [`sh${canonical}`]
        : [`sz${canonical}`]
    }
    return []
  }
  if (market === 'HK') {
    if (/^\d{1,5}$/.test(canonical)) return [`hk${canonical.padStart(5, '0')}`]
    return []
  }
  if (market === 'US') {
    const clean = canonical.replace(/[^A-Z0-9._-]/g, '')
    if (!clean || clean.includes('=')) return []
    return [`us${clean}.OQ`, `us${clean}.N`, `us${clean}`]
  }
  return []
}

export function parseTencentPublicKlineResponse(
  payload: TencentFqklinePayload | null | undefined,
  interval: PublicKlineInterval,
  limit = 360
): { bars: PublicKlineBar[]; quoteSummary: PublicKlineQuoteSummary } {
  const dataObj = payload?.data
  if (!dataObj || typeof dataObj !== 'object') {
    return { bars: [], quoteSummary: buildEmptyQuoteSummary() }
  }
  const firstKey = Object.keys(dataObj)[0]
  if (!firstKey) {
    return { bars: [], quoteSummary: buildEmptyQuoteSummary() }
  }
  const node = dataObj[firstKey]
  const rawRows =
    interval === '1w'
      ? (node?.qfqweek ?? node?.week)
      : interval === '1mo'
        ? (node?.qfqmonth ?? node?.month)
        : (node?.qfqday ?? node?.day)
  if (!Array.isArray(rawRows) || rawRows.length === 0) {
    return { bars: [], quoteSummary: buildEmptyQuoteSummary() }
  }

  // Tencent fqkline row order (live-verified): [date, open, close, high, low, volume]
  const byDate = new Map<string, PublicKlineBar>()
  for (const row of rawRows) {
    if (!Array.isArray(row) || row.length < 5) continue
    const dateStr = typeof row[0] === 'string' ? row[0].trim().slice(0, 10) : ''
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) continue
    const open = safePositiveNumber(row[1])
    const close = safePositiveNumber(row[2])
    const rawHigh = safePositiveNumber(row[3])
    const rawLow = safePositiveNumber(row[4])
    if (open === null || close === null || rawHigh === null || rawLow === null) continue
    const high = Math.max(rawHigh, open, close, rawLow)
    const low = Math.min(rawLow, open, close, rawHigh)
    const volume = row.length > 5 ? safeNonNegativeNumber(row[5]) : null
    byDate.set(dateStr, {
      timestamp: `${dateStr}T00:00:00.000Z`,
      dateLabel: dateStr,
      open,
      high,
      low,
      close,
      volume
    })
  }

  const bars = Array.from(byDate.values())
    .sort((a, b) => a.timestamp.localeCompare(b.timestamp))
    .slice(-Math.max(1, limit))

  return {
    bars,
    quoteSummary: buildQuoteSummaryFromBars(bars, undefined, { interval })
  }
}

async function fetchTencentKlineBars(
  tencentSymbols: readonly string[],
  interval: PublicKlineInterval,
  limit: number,
  sessionClient: QuoteSessionClient,
  signal?: AbortSignal
): Promise<{ bars: PublicKlineBar[]; quoteSummary: PublicKlineQuoteSummary } | null> {
  if (interval === '5m' || interval === '15m' || interval === '30m') return null
  const period = interval === '1w' ? 'week' : interval === '1mo' ? 'month' : 'day'
  const count = Math.max(30, Math.min(500, limit))
  for (const sym of tencentSymbols) {
    const url = `https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=${encodeURIComponent(sym)},${period},,,${count},qfq`
    try {
      const res = await sessionClient.fetch(url, {
        headers: { Accept: 'application/json' },
        signal
      })
      if (res.status < 200 || res.status >= 300) continue
      const parsed = parseTencentPublicKlineResponse(
        res.json<TencentFqklinePayload>(),
        interval,
        limit
      )
      if (parsed.bars.length > 0) {
        return parsed
      }
    } catch {
      // Try next Tencent candidate or fallback provider
    }
  }
  return null
}

async function fetchOtcFundNavBars(
  symbol: string,
  interval: PublicKlineInterval,
  limit: number,
  sessionClient: QuoteSessionClient,
  signal?: AbortSignal
): Promise<{ bars: PublicKlineBar[]; quoteSummary: PublicKlineQuoteSummary } | null> {
  const code = canonicalizeSymbol(symbol, 'CN_OTC_FUND')
  if (!/^\d{6}$/.test(code)) return null
  const pageSize = interval === '1mo' ? 360 : interval === '1w' ? 360 : Math.max(60, Math.min(360, limit))
  const url = `https://api.fund.eastmoney.com/f10/lsjz?fundCode=${encodeURIComponent(code)}&pageIndex=1&pageSize=${pageSize}`
  try {
    const res = await sessionClient.fetch(url, {
      headers: { Referer: 'https://fund.eastmoney.com/' },
      signal
    })
    if (res.status < 200 || res.status >= 300) return null
    const parsed = parseEastMoneyOtcFundNavResponse(
      res.json<EastMoneyOtcNavPayload>(),
      interval,
      limit
    )
    return parsed.bars.length > 0 ? parsed : null
  } catch {
    return null
  }
}

/**
 * Fetches multi-timeframe OHLCV K-lines + live quote summary strictly through FREE public sources
 * by default (EastMoney / Yahoo / EastMoney Official OTC Fund NAV), with optional opt-in Schwab/IBKR
 * override ONLY when `market === 'US'` AND `usMarketDataSource !== 'public'` (always falling back
 * cleanly to Yahoo Finance if the broker is disconnected or returns no bars).
 */
export async function fetchPublicKline(
  input: PublicKlineInput,
  deps: PublicKlineDeps
): Promise<PublicKlineResponse> {
  const now = deps.nowProvider ? deps.nowProvider() : new Date()
  const fetchedAt = now.toISOString()
  const hints: InstrumentIdentityHints = {
    instrumentType: input.instrumentType,
    exchange: input.exchange,
    instrumentIdentityKey: input.instrumentIdentityKey
  }
  const idxSpec = resolveIndexTarget(input.symbol, input.market, hints)
  const isIndex = idxSpec !== null
  const resolvedMarket = idxSpec?.market ?? input.market
  const resolvedCurrency = input.currency ?? idxSpec?.currency ?? resolveDefaultMarketCurrency(resolvedMarket)
  const canonical = idxSpec?.canonicalSymbol ?? canonicalizeSymbol(input.symbol, resolvedMarket)
  const interval: PublicKlineInterval = PUBLIC_KLINE_INTERVALS.includes(input.interval)
    ? input.interval
    : '1d'
  const limit = Math.max(15, Math.min(500, Math.trunc(input.limit ?? 360)))
  const sourcePref: MarketDataSourcePreference = deps.marketDataSourcePreference ?? 'auto'

  // 1. Opt-in official broker US price history (ONLY when explicitly configured & non-index)
  const activeUsSource: UsMarketDataSource = deps.usMarketDataSource ?? 'public'
  if (
    resolvedMarket === 'US' &&
    !idxSpec &&
    (activeUsSource === 'schwab' || activeUsSource === 'ibkr') &&
    deps.brokerPriceHistoryFetcher
  ) {
    try {
      const brokerRes = await deps.brokerPriceHistoryFetcher({
        provider: activeUsSource,
        symbol: canonical,
        interval
      })
      if (brokerRes && Array.isArray(brokerRes.bars) && brokerRes.bars.length > 0) {
        const isIntraday = interval === '5m' || interval === '15m' || interval === '30m'
        const bars: PublicKlineBar[] = brokerRes.bars
          .slice(-limit)
          .map((b) => {
            const iso = b.time || new Date(b.timestampMs).toISOString()
            return {
              timestamp: iso,
              dateLabel: isIntraday ? iso.slice(5, 16).replace('T', ' ') : iso.slice(0, 10),
              open: b.open,
              high: b.high,
              low: b.low,
              close: b.close,
              volume: b.volume
            }
          })
        return {
          symbol: canonical,
          canonicalSymbol: canonical,
          isIndex: false,
          market: resolvedMarket,
          interval,
          currency: resolvedCurrency,
          source: activeUsSource === 'schwab' ? 'schwab_official' : 'ibkr_official',
          isOfficialBroker: true,
          quoteSummary: buildQuoteSummaryFromBars(bars, undefined, { isIntraday, interval }),
          bars,
          fetchedAt
        }
      }
    } catch {
      // Fall back gracefully to free Yahoo public source
    }
  }

  // 2. CN OTC Mutual Funds -> official historical NAV trend (daily/weekly/monthly ONLY)
  if (resolvedMarket === 'CN_OTC_FUND') {
    if (interval === '5m' || interval === '15m' || interval === '30m') {
      throw new Error(
        `Unsupported intraday interval "${interval}" for CN_OTC_FUND; official OTC fund NAV supports 1d, 1w, or 1mo only`
      )
    }
    const otc = await fetchOtcFundNavBars(canonical, interval, limit, deps.sessionClient, deps.signal)
    if (otc) {
      return {
        symbol: canonical,
        canonicalSymbol: canonical,
        isIndex: false,
        market: resolvedMarket,
        interval,
        currency: 'CNY',
        source: 'eastmoney_otc_nav',
        isOfficialBroker: false,
        quoteSummary: otc.quoteSummary,
        bars: otc.bars,
        fetchedAt
      }
    }
    return {
      symbol: canonical,
      canonicalSymbol: canonical,
      isIndex: false,
      market: resolvedMarket,
      interval,
      currency: 'CNY',
      source: 'offline_unavailable',
      isOfficialBroker: false,
      quoteSummary: buildEmptyQuoteSummary(),
      bars: [],
      fetchedAt
    }
  }

  // 3. Multi-source ordered provider routing honoring `marketDataSourcePreference` ('auto' | 'tencent' | 'yahoo' | 'eastmoney')
  const isCnMarket =
    resolvedMarket === 'CN_A' || resolvedMarket === 'CN_ETF' || resolvedMarket === 'GOLD_CN'
  const providerOrder: ReadonlyArray<'eastmoney' | 'tencent' | 'yahoo'> =
    sourcePref === 'tencent'
      ? isCnMarket
        ? ['tencent', 'eastmoney', 'yahoo']
        : ['tencent', 'yahoo', 'eastmoney']
      : sourcePref === 'yahoo'
        ? isCnMarket
          ? ['yahoo', 'eastmoney', 'tencent']
          : ['yahoo', 'tencent', 'eastmoney']
        : sourcePref === 'eastmoney'
          ? ['eastmoney', 'tencent', 'yahoo']
          : isCnMarket
            ? ['eastmoney', 'tencent', 'yahoo']
            : ['yahoo', 'tencent', 'eastmoney']

  const emSecids = buildEastMoneySecidCandidates(input.symbol, resolvedMarket, hints)
  const tcSyms = buildTencentKlineCandidates(input.symbol, resolvedMarket, hints)
  const ySyms = buildYahooSymbolCandidates(input.symbol, resolvedMarket, hints)

  for (const provider of providerOrder) {
    if (provider === 'eastmoney' && emSecids.length > 0) {
      const em = await fetchEastMoneyBars(emSecids, interval, limit, deps.sessionClient, deps.signal)
      if (em && em.bars.length > 0) {
        return {
          symbol: canonical,
          canonicalSymbol: canonical,
          isIndex,
          market: resolvedMarket,
          interval,
          currency: resolvedCurrency,
          source: 'eastmoney_push2',
          isOfficialBroker: false,
          quoteSummary: em.quoteSummary,
          bars: em.bars,
          fetchedAt
        }
      }
    } else if (provider === 'tencent' && tcSyms.length > 0) {
      const tc = await fetchTencentKlineBars(tcSyms, interval, limit, deps.sessionClient, deps.signal)
      if (tc && tc.bars.length > 0) {
        return {
          symbol: canonical,
          canonicalSymbol: canonical,
          isIndex,
          market: resolvedMarket,
          interval,
          currency: resolvedCurrency,
          source: 'tencent_fqkline',
          isOfficialBroker: false,
          quoteSummary: tc.quoteSummary,
          bars: tc.bars,
          fetchedAt
        }
      }
    } else if (provider === 'yahoo' && ySyms.length > 0) {
      const yahoo = await fetchYahooBars(ySyms, interval, limit, deps.sessionClient, deps.signal)
      if (yahoo && yahoo.bars.length > 0) {
        return {
          symbol: canonical,
          canonicalSymbol: canonical,
          isIndex,
          market: resolvedMarket,
          interval,
          currency: resolvedCurrency,
          source: yahoo.source,
          isOfficialBroker: false,
          quoteSummary: yahoo.quoteSummary,
          bars: yahoo.bars,
          fetchedAt
        }
      }
    }
  }

  return {
    symbol: canonical,
    canonicalSymbol: canonical,
    isIndex,
    market: resolvedMarket,
    interval,
    currency: resolvedCurrency,
    source: 'offline_unavailable',
    isOfficialBroker: false,
    quoteSummary: buildEmptyQuoteSummary(),
    bars: [],
    fetchedAt
  }
}

/**
 * Helper to look up or invert an FX rate from a cached rate list without ever fabricating 1:1.
 */
export function lookupCachedFxToBaseMicros(
  currency: CurrencyCode,
  baseCurrency: CurrencyCode,
  fxRates: ReadonlyArray<{ pair: string; rateMicros: number; manualOverrideMicros?: number | null }>
): number | null {
  if (currency === baseCurrency) return FX_SCALE
  const direct = fxRates.find((r) => r.pair === `${currency}/${baseCurrency}`)
  if (direct) {
    const micros = direct.manualOverrideMicros ?? direct.rateMicros
    if (Number.isSafeInteger(micros) && micros > 0) return micros
  }
  const inverse = fxRates.find((r) => r.pair === `${baseCurrency}/${currency}`)
  if (inverse) {
    const invMicros = inverse.manualOverrideMicros ?? inverse.rateMicros
    if (Number.isSafeInteger(invMicros) && invMicros > 0) {
      const inverted = Number(mulDivHalfEven(FX_SCALE_BIGINT, FX_SCALE_BIGINT, BigInt(invMicros)))
      if (Number.isSafeInteger(inverted) && inverted > 0) return inverted
    }
  }
  return null
}
