import { getAppLocale, tShared, type AppLocale } from '../../../shared/i18n/core'
import { getBuiltinBenchmarkDefinitions } from '../../../shared/engine/analytics'
import {
  buildEastMoneySecidFromIdentity,
  buildYahooSymbolFromIdentity,
  normalizeInstrumentIdentity,
  type InstrumentIdentity
} from '../../../shared/engine/instrumentIdentity'
import {
  detectSplitLikeDailyJumps,
  getLatestClosedTradeDate,
  isDailyBarConfirmed
} from '../../../shared/engine/marketCalendar'
import {
  computeMarketRegimeSnapshot,
  type MarketRegimeIndexSeriesInput
} from '../../../shared/engine/marketRegime'
import { PRICE_SCALE, toMinorUnits, toScaledPrice } from '../../../shared/engine/money'
import { computeTechnicalIndicators } from '../../../shared/engine/technicalIndicators'
import type {
  BatchOhlcvSyncItemResult,
  BatchOhlcvSyncResult,
  CurrencyCode,
  GlobalMarketIndexTrendItem,
  GlobalMarketIndexTrendPoint,
  GlobalMarketTrendsSnapshot,
  InstrumentType,
  Market,
  MarketCacheStatus,
  MarketDataQualityStatus,
  MarketDataQualitySummary,
  MarketDataSourcePreference,
  MarketRegimeSnapshot,
  OhlcvAdjustmentMode,
  OhlcvBarRecord,
  OhlcvWithIndicatorsResult
} from '../../../shared/types/domain'
import type {
  GetOhlcvIndicatorsInput,
  SyncSymbolOhlcvInput,
  SyncSymbolOhlcvResult
} from '../../../shared/types/ipc'
import type { MarketCacheDb } from '../../db/marketCacheDb'
import { canonicalizeSymbol } from './adapters'
import {
  buildTencentKlineCandidates,
  parseTencentPublicKlineResponse,
  type TencentFqklinePayload
} from './publicKlineService'
import { QuoteFetchError, type QuoteSessionClient } from './sessionClient'

export interface OhlcvProvenance {
  sourceUsed: string | null
  fallbackUsed: boolean
  fallbackChainTried: string[]
}

export type SyncSymbolOhlcvWithProvenanceResult = SyncSymbolOhlcvResult & OhlcvProvenance

export type OhlcvWithIndicatorsWithProvenanceResult = OhlcvWithIndicatorsResult &
  Partial<OhlcvProvenance> & {
    latestChangePct?: number | null
  }

export interface OhlcvServiceOptions {
  cacheDb: MarketCacheDb
  sessionClient: QuoteSessionClient
  nowProvider?: () => Date
  getMarketDataSourcePreference?: () => MarketDataSourcePreference
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/

const SUPPORTED_OHLCV_MARKETS: ReadonlySet<Market> = new Set<Market>([
  'CN_A',
  'CN_ETF',
  'GOLD_CN',
  'HK',
  'US',
  'JP',
  'KR',
  'GOLD_INTL'
])

const YAHOO_OHLCV_MARKETS: ReadonlySet<Market> = new Set<Market>([
  'HK',
  'US',
  'JP',
  'KR',
  'GOLD_INTL'
])

export const YAHOO_HFQ_UNSUPPORTED_WARNING =
  'Yahoo Finance does not provide backward-adjusted (hfq) series'

function diffCalendarDays(earlierIso: string, laterIso: string): number {
  const a = Date.parse(`${earlierIso.slice(0, 10)}T00:00:00Z`)
  const b = Date.parse(`${laterIso.slice(0, 10)}T00:00:00Z`)
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0
  return Math.floor((b - a) / 86_400_000)
}

const BATCH_OHLCV_DEFAULT_MAX_SYMBOLS = 40
const BATCH_OHLCV_HARD_MAX_SYMBOLS = 80
const BATCH_OHLCV_CONCURRENCY = 2

const AUDITED_CN_INDEX_SECIDS: Readonly<Record<string, string>> = {
  '000300': '1.000300',
  '000001': '1.000001',
  '000922': '1.000922',
  '399006': '0.399006'
}

const AUDITED_HK_INDEX_SECIDS: Readonly<
  Record<string, { secid: string; expectedMarketNum: number; expectedCode: string }>
> = {
  '^HSI': { secid: '100.HSI', expectedMarketNum: 100, expectedCode: 'HSI' },
  '^HSTECH': { secid: '124.HSTECH', expectedMarketNum: 124, expectedCode: 'HSTECH' }
}

const AUDITED_YAHOO_INDEX_SYMBOLS: Readonly<Record<string, string>> = {
  'HK:^HSI': '^HSI',
  'HK:^HSTECH': 'HSTECH.HK',
  'US:^GSPC': '^GSPC',
  'US:^NDX': '^NDX',
  'US:^DJI': '^DJI',
  'US:^RUT': '^RUT',
  'US:^SOX': '^SOX',
  'US:^GDAXI': '^GDAXI',
  'US:^FTSE': '^FTSE',
  'JP:^N225': '^N225',
  'KR:^KS11': '^KS11'
}

export interface GlobalMarketTrendIndexDefinition {
  code: string
  benchmarkId: string
  symbol: string
  market: Market
  currency: CurrencyCode
  isIndex: boolean
  nameKey: string
  fallbackZh: string
  fallbackEn: string
}

export const GLOBAL_MARKET_TREND_INDICES: readonly GlobalMarketTrendIndexDefinition[] = [
  {
    code: 'CSI300',
    benchmarkId: 'bm-csi300',
    symbol: '000300',
    market: 'CN_A',
    currency: 'CNY',
    isIndex: true,
    nameKey: 'backend:indexCsi300',
    fallbackZh: '沪深300',
    fallbackEn: 'CSI 300'
  },
  {
    code: 'SSE',
    benchmarkId: 'bm-sse',
    symbol: '000001',
    market: 'CN_A',
    currency: 'CNY',
    isIndex: true,
    nameKey: 'backend:indexSse',
    fallbackZh: '上证指数',
    fallbackEn: 'SSE Composite'
  },
  {
    code: 'HSI',
    benchmarkId: 'bm-hsi',
    symbol: '^HSI',
    market: 'HK',
    currency: 'HKD',
    isIndex: true,
    nameKey: 'backend:indexHangSeng',
    fallbackZh: '恒生指数',
    fallbackEn: 'Hang Seng Index'
  },
  {
    code: 'HSTECH',
    benchmarkId: 'bm-hstech',
    symbol: '^HSTECH',
    market: 'HK',
    currency: 'HKD',
    isIndex: true,
    nameKey: 'backend:indexHstech',
    fallbackZh: '恒生科技',
    fallbackEn: 'Hang Seng TECH'
  },
  {
    code: 'SP500',
    benchmarkId: 'bm-sp500',
    symbol: '^GSPC',
    market: 'US',
    currency: 'USD',
    isIndex: true,
    nameKey: 'backend:indexSp500',
    fallbackZh: '标普500',
    fallbackEn: 'S&P 500'
  },
  {
    code: 'NDX100',
    benchmarkId: 'bm-ndx100',
    symbol: '^NDX',
    market: 'US',
    currency: 'USD',
    isIndex: true,
    nameKey: 'backend:indexNasdaq',
    fallbackZh: '纳斯达克100',
    fallbackEn: 'NASDAQ-100'
  },
  {
    code: 'N225',
    benchmarkId: 'bm-n225',
    symbol: '^N225',
    market: 'JP',
    currency: 'JPY',
    isIndex: true,
    nameKey: 'backend:indexNikkei225',
    fallbackZh: '日经 225',
    fallbackEn: 'Nikkei 225'
  },
  {
    code: 'GOLD_INTL',
    benchmarkId: 'bm-gold-intl',
    symbol: 'XAUUSD',
    market: 'GOLD_INTL',
    currency: 'USD',
    isIndex: false,
    nameKey: 'backend:indexWorldGold',
    fallbackZh: '国际现货金 (USD/盎司)',
    fallbackEn: 'International Spot Gold (USD/oz)'
  }
] as const

function resolveTrendIndexName(def: GlobalMarketTrendIndexDefinition, locale: AppLocale): string {
  const translated = tShared(locale, def.nameKey)
  const bareKey = def.nameKey.includes(':') ? def.nameKey.slice(def.nameKey.indexOf(':') + 1) : def.nameKey
  if (translated && translated !== def.nameKey && translated !== bareKey) {
    return translated
  }
  return locale === 'en' ? def.fallbackEn : def.fallbackZh
}

function roundToDecimals(value: number, decimals: number): number {
  const factor = 10 ** decimals
  return normalizeZero(Math.round(value * factor) / factor)
}

function shiftIsoCalendarDate(isoDate: string, deltaDays: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate)
  if (!m) return isoDate
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + deltaDays))
  const pad2 = (v: number): string => String(v).padStart(2, '0')
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`
}

function computeSimpleMovingAverage(closes: readonly number[], period: number): number | null {
  if (closes.length < period || period <= 0) return null
  let sum = 0
  for (let i = closes.length - period; i < closes.length; i += 1) {
    sum += closes[i]
  }
  const avg = sum / period
  return Number.isFinite(avg) ? roundToDecimals(avg, 4) : null
}

function computeAnnualizedVolatilityPct(closes: readonly number[], maxReturns = 60): number | null {
  if (closes.length < 21) return null
  const start = Math.max(1, closes.length - maxReturns)
  const returns: number[] = []
  for (let i = start; i < closes.length; i += 1) {
    const prev = closes[i - 1]
    const curr = closes[i]
    if (prev > 0 && curr > 0) {
      returns.push((curr - prev) / prev)
    }
  }
  if (returns.length < 20) return null
  const mean = returns.reduce((acc, r) => acc + r, 0) / returns.length
  let varianceSum = 0
  for (const r of returns) {
    const diff = r - mean
    varianceSum += diff * diff
  }
  const sampleStd = Math.sqrt(varianceSum / (returns.length - 1))
  const annualizedPct = sampleStd * Math.sqrt(252) * 100
  return Number.isFinite(annualizedPct) ? roundToDecimals(annualizedPct, 2) : null
}

const MARKET_REGIME_BENCHMARK_CODES: readonly string[] = [
  'CSI300',
  'HSI',
  'SP500',
  'NDX100',
  'N225',
  'KOSPI',
  'GOLD_CN',
  'GOLD_INTL'
]

function resolveDefaultCurrency(market: Market): CurrencyCode {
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

export function resolveCnExchange(symbol: string): 'sh' | 'sz' | 'bj' {
  const upper = symbol.trim().toUpperCase()
  if (upper.startsWith('SH') || upper.endsWith('.SH') || upper.endsWith('.SS')) return 'sh'
  if (upper.startsWith('SZ') || upper.endsWith('.SZ')) return 'sz'
  if (upper.startsWith('BJ') || upper.endsWith('.BJ')) return 'bj'
  const code = canonicalizeSymbol(symbol, 'CN_A')
  // Check BSE prefixes (920, 921, 40, 42, 43, 83, 87, 88) BEFORE Shanghai /^[569]/ so 920xxx never routes to SH
  if (/^(?:920|921|40|42|43|83|87|88|[48])/.test(code)) return 'bj'
  if (/^[569]/.test(code)) return 'sh'
  return 'sz'
}

function resolveEastMoneyFqt(adjMode: OhlcvAdjustmentMode): '0' | '1' | '2' {
  if (adjMode === 'none') return '0'
  if (adjMode === 'hfq') return '2'
  return '1'
}

function formatCompactUtcDate(date: Date): string {
  const y = date.getUTCFullYear()
  const m = String(date.getUTCMonth() + 1).padStart(2, '0')
  const d = String(date.getUTCDate()).padStart(2, '0')
  return `${y}${m}${d}`
}

function normalizeZero(value: number): number {
  return Object.is(value, -0) ? 0 : value
}

/**
 * Strictly parses a non-negative OHLCV volume / turnover-rate metric.
 * Preserves legitimate `0` while rejecting `NaN`, `Infinity`, negatives, and non-numeric values.
 */
export function parseSafeOhlcvVolume(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '' || raw === '-') return null
  if (typeof raw !== 'number' && typeof raw !== 'string') return null
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (trimmed.length === 0 || trimmed === '-' || trimmed === '--') return null
    const num = Number(trimmed)
    if (!Number.isFinite(num) || num < 0) return null
    return normalizeZero(num)
  }
  if (!Number.isFinite(raw) || raw < 0) return null
  return normalizeZero(raw)
}

/**
 * Strictly parses a signed percentage change metric (e.g. daily `changePct`).
 * Preserves legitimate `0` (flat trading session) while rejecting `NaN` / `Infinity` / invalid values.
 */
export function parseSafeOhlcvChangePct(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '' || raw === '-') return null
  if (typeof raw !== 'number' && typeof raw !== 'string') return null
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (trimmed.length === 0 || trimmed === '-' || trimmed === '--') return null
    const num = Number(trimmed)
    if (!Number.isFinite(num)) return null
    return normalizeZero(num)
  }
  if (!Number.isFinite(raw)) return null
  return normalizeZero(raw)
}

/**
 * Computes single-bar percentage change from positive finite scaled close prices.
 * Strictly preserves `0` when `closeScaled === prevCloseScaled` and returns `null` for invalid inputs.
 */
export function computeOhlcvBarChangePct(
  closeScaled: number,
  prevCloseScaled: number | null
): number | null {
  if (
    prevCloseScaled === null ||
    !Number.isFinite(closeScaled) ||
    !Number.isFinite(prevCloseScaled) ||
    closeScaled <= 0 ||
    prevCloseScaled <= 0
  ) {
    return null
  }
  const pct = ((closeScaled - prevCloseScaled) / prevCloseScaled) * 100
  if (!Number.isFinite(pct)) return null
  const rounded = Math.round(pct * 10_000) / 10_000
  return normalizeZero(rounded)
}

/**
 * Validates that an OHLCV bar has an ISO date and finite positive close/OHLC prices.
 */
export function isValidOhlcvBar(
  bar: Pick<OhlcvBarRecord, 'barDate' | 'openScaled' | 'highScaled' | 'lowScaled' | 'closeScaled'>
): boolean {
  if (!bar || typeof bar.barDate !== 'string' || !ISO_DATE_RE.test(bar.barDate)) return false
  if (
    !Number.isFinite(bar.closeScaled) ||
    bar.closeScaled <= 0 ||
    !Number.isFinite(bar.openScaled) ||
    bar.openScaled <= 0 ||
    !Number.isFinite(bar.highScaled) ||
    bar.highScaled <= 0 ||
    !Number.isFinite(bar.lowScaled) ||
    bar.lowScaled <= 0
  ) {
    return false
  }
  return true
}

function parsePositivePriceScaled(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '' || raw === '-') return null
  if (typeof raw !== 'string' && typeof raw !== 'number') return null
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw <= 0) return null
  } else {
    const trimmed = raw.trim()
    if (trimmed.length === 0 || trimmed === '-' || trimmed === '--') return null
    const parsedNum = Number(trimmed)
    if (!Number.isFinite(parsedNum) || parsedNum <= 0) return null
  }
  try {
    const scaled = toScaledPrice(raw)
    return Number.isSafeInteger(scaled) && scaled > 0 ? scaled : null
  } catch {
    return null
  }
}

function parseNonNegativeNumber(raw: unknown): number | null {
  return parseSafeOhlcvVolume(raw)
}

function parseTurnoverMinor(raw: unknown, currency: CurrencyCode): number | null {
  if (raw === null || raw === undefined || raw === '' || raw === '-') return null
  if (typeof raw !== 'string' && typeof raw !== 'number') return null
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw < 0) return null
  } else {
    const trimmed = raw.trim()
    if (trimmed.length === 0 || trimmed === '-' || trimmed === '--') return null
    const parsedNum = Number(trimmed)
    if (!Number.isFinite(parsedNum) || parsedNum < 0) return null
  }
  try {
    const minor = toMinorUnits(raw, currency)
    return Number.isSafeInteger(minor) && minor >= 0 ? normalizeZero(minor) : null
  } catch {
    return null
  }
}

function resolveYahooRange(rangeDays: number): '1y' | '2y' | '5y' {
  if (rangeDays <= 365) return '1y'
  if (rangeDays <= 730) return '2y'
  return '5y'
}

function isOfflineFetchError(err: unknown): boolean {
  if (err instanceof QuoteFetchError) {
    return (
      err.code === 'PROXY_UNREACHABLE' ||
      err.code === 'NETWORK_ERROR' ||
      err.code === 'TIMEOUT'
    )
  }
  return false
}

interface EastMoneyKlineResponse {
  data?: {
    code?: string
    market?: number
    name?: string
    klines?: string[]
  } | null
}

interface YahooChartV8Response {
  chart?: {
    result?: Array<{
      meta?: {
        symbol?: string
        currency?: string
        instrumentType?: string
        gmtoffset?: number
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
        adjclose?: Array<{
          adjclose?: Array<number | null>
        }>
      }
    }>
  }
}

interface FetchedOhlcvPayload {
  bars: OhlcvBarRecord[]
  source: string
  warnings: string[]
  errorMessage?: string
}

/**
 * Zero-API-key daily OHLCV synchronization, deterministic technical indicator query, and
 * cross-market macro regime service backed by isolated `MarketCacheDb` and proxy-enforced
 * `QuoteSessionClient`.
 */
const MAX_OHLCV_SYNC_META_CACHE_ENTRIES = 256

function setBoundedMapEntry<K, V>(map: Map<K, V>, key: K, value: V, maxEntries: number): void {
  map.delete(key)
  map.set(key, value)
  while (map.size > maxEntries) {
    const oldestKey = map.keys().next().value
    if (oldestKey === undefined) break
    map.delete(oldestKey)
  }
}

export class OhlcvService {
  private readonly cacheDb: MarketCacheDb
  private readonly sessionClient: QuoteSessionClient
  private readonly nowProvider: () => Date
  private getMarketDataSourcePreference: () => MarketDataSourcePreference
  private readonly syncWarningsByKey = new Map<string, string[]>()
  private readonly syncProvenanceByKey = new Map<string, OhlcvProvenance>()

  constructor(options: OhlcvServiceOptions) {
    this.cacheDb = options.cacheDb
    this.sessionClient = options.sessionClient
    this.nowProvider = options.nowProvider ?? (() => new Date())
    this.getMarketDataSourcePreference = options.getMarketDataSourcePreference ?? (() => 'auto')
  }

  public setMarketDataSourcePreferenceProvider(fn: () => MarketDataSourcePreference): void {
    this.getMarketDataSourcePreference = fn
  }

  private makeSyncWarningKey(
    market: Market,
    canonical: string,
    adjMode: OhlcvAdjustmentMode,
    isIndex: boolean
  ): string {
    return `${market}:${isIndex ? 'IDX:' : ''}${canonical}:${adjMode}`
  }

  public getStatus(): MarketCacheStatus {
    return this.cacheDb.getStatus()
  }

  public rebuildCache(): MarketCacheStatus {
    this.syncWarningsByKey.clear()
    this.syncProvenanceByKey.clear()
    return this.cacheDb.rebuild()
  }

  public async syncSymbolOhlcv(
    input: SyncSymbolOhlcvInput
  ): Promise<SyncSymbolOhlcvWithProvenanceResult> {
    const market = input.market
    const canonical = canonicalizeSymbol(input.symbol, market)
    const adjMode: OhlcvAdjustmentMode = input.adjMode ?? 'qfq'
    const rangeDays = Math.max(30, Math.min(3650, Math.trunc(input.rangeDays ?? 540)))
    const expectedCurrency: CurrencyCode = input.currency ?? resolveDefaultCurrency(market)
    const identity = normalizeInstrumentIdentity({
      symbol: input.symbol,
      market,
      instrumentType: input.instrumentType,
      isIndex: input.isIndex
    })
    const isIndex = identity.instrumentType === 'index'
    const effectiveInstrumentType: InstrumentType | undefined = isIndex
      ? 'index'
      : input.instrumentType
    const warningKey = this.makeSyncWarningKey(market, canonical, adjMode, isIndex)

    const existingStats = this.cacheDb.getBarStats({
      market,
      symbol: canonical,
      adjMode,
      instrumentType: effectiveInstrumentType
    })
    const existingCount = existingStats.count
    const existingLatest = existingStats.latestBarDate

    // P1-16: Yahoo Finance does not provide backward-adjusted (hfq) daily series.
    // Never silently persist unadjusted prices labeled as `hfq`.
    if (YAHOO_OHLCV_MARKETS.has(market) && adjMode === 'hfq') {
      setBoundedMapEntry(
        this.syncWarningsByKey,
        warningKey,
        [YAHOO_HFQ_UNSUPPORTED_WARNING],
        MAX_OHLCV_SYNC_META_CACHE_ENTRIES
      )
      setBoundedMapEntry(
        this.syncProvenanceByKey,
        warningKey,
        {
          sourceUsed: null,
          fallbackUsed: false,
          fallbackChainTried: []
        },
        MAX_OHLCV_SYNC_META_CACHE_ENTRIES
      )
      this.cacheDb.upsertBars([], {
        market,
        symbol: canonical,
        adjMode,
        instrumentType: effectiveInstrumentType,
        source: 'yahoo_v8',
        lastError: YAHOO_HFQ_UNSUPPORTED_WARNING
      })
      return {
        symbol: canonical,
        market,
        adjMode,
        insertedOrUpdatedBars: 0,
        totalBars: existingCount,
        latestBarDate: existingLatest,
        source: 'yahoo_v8',
        sourceUsed: null,
        fallbackUsed: false,
        fallbackChainTried: [],
        offlineMode: false,
        errorMessage: YAHOO_HFQ_UNSUPPORTED_WARNING
      }
    }

    if (!SUPPORTED_OHLCV_MARKETS.has(market)) {
      const msg = `OHLCV history sync is not supported for market ${market}`
      return {
        symbol: canonical,
        market,
        adjMode,
        insertedOrUpdatedBars: 0,
        totalBars: existingCount,
        latestBarDate: existingLatest,
        source: null,
        sourceUsed: null,
        fallbackUsed: false,
        fallbackChainTried: [],
        offlineMode: false,
        errorMessage: msg
      }
    }

    type OhlcvProviderStep = {
      sourceId: string
      run: () => Promise<FetchedOhlcvPayload | null>
    }

    const providerSteps: OhlcvProviderStep[] = []
    if (market === 'CN_A' || market === 'CN_ETF' || market === 'GOLD_CN') {
      providerSteps.push({
        sourceId: 'eastmoney_kline',
        run: () =>
          this.fetchEastMoneyKline({
            rawSymbol: input.symbol,
            canonical,
            market,
            currency: expectedCurrency,
            adjMode,
            rangeDays,
            isIndex,
            identity
          })
      })
      if (
        (market === 'CN_A' || market === 'CN_ETF') &&
        adjMode !== 'hfq' &&
        !isIndex &&
        identity.exchange !== 'BJ' &&
        /^\d{6}$/.test(canonical)
      ) {
        providerSteps.push({
          sourceId: 'yahoo_v8',
          run: () =>
            this.fetchYahooChart({
              canonical,
              market,
              currency: expectedCurrency,
              adjMode,
              rangeDays,
              isIndex,
              identity,
              yahooHost: 'query1.finance.yahoo.com'
            })
        })
        providerSteps.push({
          sourceId: 'yahoo_v8_query2',
          run: () =>
            this.fetchYahooChart({
              canonical,
              market,
              currency: expectedCurrency,
              adjMode,
              rangeDays,
              isIndex,
              identity,
              yahooHost: 'query2.finance.yahoo.com'
            })
        })
        providerSteps.push({
          sourceId: 'tencent_fqkline',
          run: () =>
            this.fetchTencentKline({
              rawSymbol: input.symbol,
              canonical,
              market,
              currency: expectedCurrency,
              adjMode,
              rangeDays,
              identity
            })
        })
      } else if (market === 'CN_A' && isIndex && adjMode !== 'hfq') {
        providerSteps.push({
          sourceId: 'tencent_fqkline',
          run: () =>
            this.fetchTencentKline({
              rawSymbol: input.symbol,
              canonical,
              market,
              currency: expectedCurrency,
              adjMode,
              rangeDays,
              identity
            })
        })
      }
    } else if (
      market === 'HK' ||
      market === 'US' ||
      market === 'JP' ||
      market === 'KR' ||
      market === 'GOLD_INTL'
    ) {
      providerSteps.push({
        sourceId: 'yahoo_v8',
        run: () =>
          this.fetchYahooChart({
            canonical,
            market,
            currency: expectedCurrency,
            adjMode,
            rangeDays,
            isIndex,
            identity,
            yahooHost: 'query1.finance.yahoo.com'
          })
      })
      providerSteps.push({
        sourceId: 'yahoo_v8_query2',
        run: () =>
          this.fetchYahooChart({
            canonical,
            market,
            currency: expectedCurrency,
            adjMode,
            rangeDays,
            isIndex,
            identity,
            yahooHost: 'query2.finance.yahoo.com'
          })
      })
      if (
        ((market === 'HK' || market === 'US') && !isIndex) ||
        (market === 'HK' && isIndex && Boolean(AUDITED_HK_INDEX_SECIDS[canonical]))
      ) {
        providerSteps.push({
          sourceId: 'eastmoney_kline',
          run: () =>
            this.fetchEastMoneyKline({
              rawSymbol: input.symbol,
              canonical,
              market,
              currency: expectedCurrency,
              adjMode,
              rangeDays,
              isIndex,
              identity
            })
        })
      }
      if ((market === 'HK' || market === 'US') && adjMode !== 'hfq') {
        providerSteps.push({
          sourceId: 'tencent_fqkline',
          run: () =>
            this.fetchTencentKline({
              rawSymbol: input.symbol,
              canonical,
              market,
              currency: expectedCurrency,
              adjMode,
              rangeDays,
              identity
            })
        })
      }
    }

    const pref = this.getMarketDataSourcePreference()
    if (pref !== 'auto' && providerSteps.length > 1) {
      const rankStep = (sourceId: string): number => {
        if (pref === 'tencent') return sourceId === 'tencent_fqkline' ? 0 : 1
        if (pref === 'yahoo') return sourceId.startsWith('yahoo_v8') ? 0 : 1
        if (pref === 'eastmoney') return sourceId === 'eastmoney_kline' ? 0 : 1
        return 1
      }
      providerSteps.sort((a, b) => rankStep(a.sourceId) - rankStep(b.sourceId))
    }

    const fallbackChainTried: string[] = []
    let fetched: FetchedOhlcvPayload | null = null
    let fallbackUsed = false
    let firstSemanticError: string | null = null
    let firstSemanticWarnings: string[] = []
    let lastErrorMessage: string | null = null
    let lastAttemptedSource: string | null = null

    try {
      for (let i = 0; i < providerSteps.length; i += 1) {
        const step = providerSteps[i]
        fallbackChainTried.push(step.sourceId)
        lastAttemptedSource = step.sourceId

        let candidate: FetchedOhlcvPayload | null = null
        try {
          candidate = await step.run()
        } catch (err) {
          // Offline transport errors (PROXY_UNREACHABLE / NETWORK_ERROR / TIMEOUT) or explicit abort
          // MUST fail closed immediately so batch sync does not hammer fallback hosts while offline.
          if (
            isOfflineFetchError(err) ||
            (err instanceof QuoteFetchError && err.code === 'ABORTED')
          ) {
            throw err
          }
          lastErrorMessage = err instanceof Error ? err.message : 'Failed to sync OHLCV history'
          continue
        }

        if (candidate && candidate.bars.length > 0) {
          fetched = candidate
          fallbackUsed = i > 0
          break
        }

        if (candidate?.errorMessage && firstSemanticError === null) {
          firstSemanticError = candidate.errorMessage
          firstSemanticWarnings = [...candidate.warnings]
        }
      }

      if (fetched && fetched.warnings.length > 0) {
        setBoundedMapEntry(
          this.syncWarningsByKey,
          warningKey,
          [...fetched.warnings],
          MAX_OHLCV_SYNC_META_CACHE_ENTRIES
        )
      } else if (!fetched && firstSemanticWarnings.length > 0) {
        setBoundedMapEntry(
          this.syncWarningsByKey,
          warningKey,
          [...firstSemanticWarnings],
          MAX_OHLCV_SYNC_META_CACHE_ENTRIES
        )
      } else {
        this.syncWarningsByKey.delete(warningKey)
      }

      if (!fetched || fetched.bars.length === 0) {
        const msg =
          firstSemanticError ??
          lastErrorMessage ??
          `No validated OHLCV bars returned for ${market}:${canonical}`
        setBoundedMapEntry(
          this.syncProvenanceByKey,
          warningKey,
          {
            sourceUsed: null,
            fallbackUsed: false,
            fallbackChainTried: [...fallbackChainTried]
          },
          MAX_OHLCV_SYNC_META_CACHE_ENTRIES
        )
        this.cacheDb.upsertBars([], {
          market,
          symbol: canonical,
          adjMode,
          instrumentType: effectiveInstrumentType,
          source: lastAttemptedSource,
          lastError: msg
        })
        return {
          symbol: canonical,
          market,
          adjMode,
          insertedOrUpdatedBars: 0,
          totalBars: existingCount,
          latestBarDate: existingLatest,
          source: lastAttemptedSource,
          sourceUsed: null,
          fallbackUsed: false,
          fallbackChainTried,
          offlineMode: false,
          errorMessage: msg
        }
      }

      const provenance: OhlcvProvenance = {
        sourceUsed: fetched.source,
        fallbackUsed,
        fallbackChainTried: [...fallbackChainTried]
      }
      setBoundedMapEntry(
        this.syncProvenanceByKey,
        warningKey,
        provenance,
        MAX_OHLCV_SYNC_META_CACHE_ENTRIES
      )

      const upserted = this.cacheDb.upsertBars(fetched.bars, {
        market,
        symbol: canonical,
        adjMode,
        instrumentType: effectiveInstrumentType,
        source: fetched.source,
        lastError: null
      })
      const updatedStats = this.cacheDb.getBarStats({
        market,
        symbol: canonical,
        adjMode,
        instrumentType: effectiveInstrumentType
      })
      const latestBarDate = updatedStats.latestBarDate

      return {
        symbol: canonical,
        market,
        adjMode,
        insertedOrUpdatedBars: upserted,
        totalBars: updatedStats.count,
        latestBarDate,
        source: fetched.source,
        sourceUsed: fetched.source,
        fallbackUsed,
        fallbackChainTried,
        offlineMode: false,
        errorMessage: null
      }
    } catch (err) {
      const offlineMode = isOfflineFetchError(err)
      const errorMessage = err instanceof Error ? err.message : 'Failed to sync OHLCV history'
      setBoundedMapEntry(
        this.syncProvenanceByKey,
        warningKey,
        {
          sourceUsed: null,
          fallbackUsed: false,
          fallbackChainTried: [...fallbackChainTried]
        },
        MAX_OHLCV_SYNC_META_CACHE_ENTRIES
      )
      this.cacheDb.upsertBars([], {
        market,
        symbol: canonical,
        adjMode,
        instrumentType: effectiveInstrumentType,
        lastError: errorMessage
      })
      return {
        symbol: canonical,
        market,
        adjMode,
        insertedOrUpdatedBars: 0,
        totalBars: existingCount,
        latestBarDate: existingLatest,
        source: null,
        sourceUsed: null,
        fallbackUsed: false,
        fallbackChainTried,
        offlineMode,
        errorMessage
      }
    }
  }

  public async syncBatchOhlcv(
    targets: Array<{
      symbol: string
      market: Market
      currency?: CurrencyCode
      isIndex?: boolean
      instrumentType?: InstrumentType
    }>,
    options?: { rangeDays?: number; adjMode?: OhlcvAdjustmentMode; maxSymbols?: number }
  ): Promise<BatchOhlcvSyncResult> {
    const rawMax = options?.maxSymbols ?? BATCH_OHLCV_DEFAULT_MAX_SYMBOLS
    const maxSymbols = Math.max(
      1,
      Math.min(
        BATCH_OHLCV_HARD_MAX_SYMBOLS,
        Number.isFinite(rawMax) ? Math.trunc(rawMax) : BATCH_OHLCV_DEFAULT_MAX_SYMBOLS
      )
    )
    const adjMode: OhlcvAdjustmentMode = options?.adjMode ?? 'qfq'
    const rangeDays = options?.rangeDays

    // Deduplicate strictly by `market:(index?)canonicalSymbol` preserving caller priority order
    const seen = new Set<string>()
    const deduped: Array<{
      rawSymbol: string
      canonical: string
      market: Market
      currency?: CurrencyCode
      isIndex?: boolean
      instrumentType?: InstrumentType
    }> = []

    for (const target of targets) {
      if (!target || typeof target.symbol !== 'string') continue
      const canonical = canonicalizeSymbol(target.symbol, target.market)
      if (canonical.length === 0) continue
      const isIndexTarget =
        target.isIndex === true || target.instrumentType === 'index' || canonical.startsWith('^')
      const key = `${target.market}:${isIndexTarget ? 'index:' : ''}${canonical}`
      if (seen.has(key)) continue
      seen.add(key)
      deduped.push({
        rawSymbol: target.symbol,
        canonical,
        market: target.market,
        currency: target.currency,
        isIndex: target.isIndex,
        instrumentType: target.instrumentType
      })
      if (deduped.length >= maxSymbols) break
    }

    const items: BatchOhlcvSyncItemResult[] = []
    let succeededCount = 0
    let failedCount = 0
    let skippedCount = 0
    let totalBarsUpserted = 0
    let offlineAborted = false
    let probedFirstSupported = false
    let consecutiveOffline = 0

    const pushSkipped = (
      entry: (typeof deduped)[number],
      errorMessage: string
    ): void => {
      const existingCount = this.cacheDb.getBarStats({
        market: entry.market,
        symbol: entry.canonical,
        adjMode,
        instrumentType: entry.isIndex ? 'index' : entry.instrumentType
      }).count
      skippedCount += 1
      items.push({
        symbol: entry.canonical,
        market: entry.market,
        status: 'skipped',
        barsUpserted: 0,
        totalBars: existingCount,
        errorMessage
      })
    }

    const recordSyncOutcome = (
      entry: (typeof deduped)[number],
      res: SyncSymbolOhlcvResult
    ): void => {
      if (res.errorMessage === null) {
        succeededCount += 1
        totalBarsUpserted += res.insertedOrUpdatedBars
        consecutiveOffline = 0
        items.push({
          symbol: entry.canonical,
          market: entry.market,
          status: 'ok',
          barsUpserted: res.insertedOrUpdatedBars,
          totalBars: res.totalBars,
          errorMessage: null
        })
      } else {
        failedCount += 1
        if (res.offlineMode) {
          consecutiveOffline += 1
        } else {
          consecutiveOffline = 0
        }
        items.push({
          symbol: entry.canonical,
          market: entry.market,
          status: 'failed',
          barsUpserted: 0,
          totalBars: res.totalBars,
          errorMessage: res.errorMessage
        })
      }
    }

    let cursor = 0
    while (cursor < deduped.length) {
      if (offlineAborted) {
        pushSkipped(deduped[cursor], 'Aborted due to offline or unreachable proxy')
        cursor += 1
        continue
      }

      const current = deduped[cursor]
      if (!SUPPORTED_OHLCV_MARKETS.has(current.market)) {
        pushSkipped(current, `OHLCV history sync is not supported for market ${current.market}`)
        cursor += 1
        continue
      }

      // Probe first supported symbol alone so offline/broken proxy fails closed immediately without wasted requests
      if (!probedFirstSupported) {
        probedFirstSupported = true
        const res = await this.syncSymbolOhlcv({
          symbol: current.rawSymbol,
          market: current.market,
          currency: current.currency,
          isIndex: current.isIndex,
          instrumentType: current.instrumentType,
          rangeDays,
          adjMode
        })
        recordSyncOutcome(current, res)
        cursor += 1
        if (res.offlineMode) {
          offlineAborted = true
        }
        continue
      }

      // Collect bounded batch of up to BATCH_OHLCV_CONCURRENCY supported targets
      const batch: Array<(typeof deduped)[number]> = []
      while (cursor < deduped.length && batch.length < BATCH_OHLCV_CONCURRENCY) {
        const candidate = deduped[cursor]
        cursor += 1
        if (!SUPPORTED_OHLCV_MARKETS.has(candidate.market)) {
          pushSkipped(
            candidate,
            `OHLCV history sync is not supported for market ${candidate.market}`
          )
          continue
        }
        batch.push(candidate)
      }

      if (batch.length === 0) continue

      const results = await Promise.all(
        batch.map((entry) =>
          this.syncSymbolOhlcv({
            symbol: entry.rawSymbol,
            market: entry.market,
            currency: entry.currency,
            isIndex: entry.isIndex,
            instrumentType: entry.instrumentType,
            rangeDays,
            adjMode
          })
        )
      )

      for (let i = 0; i < batch.length; i += 1) {
        recordSyncOutcome(batch[i], results[i])
        if (consecutiveOffline >= 2) {
          offlineAborted = true
        }
      }
    }

    return {
      requestedCount: deduped.length,
      succeededCount,
      failedCount,
      skippedCount,
      totalBarsUpserted,
      offlineAborted,
      items,
      completedAt: this.nowProvider().toISOString()
    }
  }

  public getOhlcvWithIndicators(
    input: GetOhlcvIndicatorsInput
  ): OhlcvWithIndicatorsWithProvenanceResult {
    const now = this.nowProvider()
    const nowIso = now.toISOString()
    const canonical = canonicalizeSymbol(input.symbol, input.market)
    const rawUpper = input.symbol.trim().toUpperCase()
    const identity = normalizeInstrumentIdentity({
      symbol: input.symbol,
      market: input.market,
      instrumentType: input.instrumentType
    })
    const isIndex = identity.instrumentType === 'index'
    const effectiveInstrumentType: InstrumentType | undefined = isIndex
      ? 'index'
      : input.instrumentType

    const hasLimit =
      typeof input.limitBars === 'number' &&
      Number.isFinite(input.limitBars) &&
      input.limitBars > 0
    const limitBars = hasLimit ? Math.trunc(input.limitBars!) : undefined
    // Fetch extra warmup bars (+ small buffer for intraday provisional exclusion) so MA200/MA250/MACD/Wilder RSI/ATR/KDJ converge
    const fetchLimit = limitBars !== undefined ? limitBars + 260 : undefined

    let querySymbol = canonical
    let loadedBars = this.cacheDb.getBars({
      market: input.market,
      symbol: canonical,
      adjMode: input.adjMode,
      instrumentType: effectiveInstrumentType,
      limit: fetchLimit
    })

    if (loadedBars.length === 0 && rawUpper !== canonical) {
      const fallbackBars = this.cacheDb.getBars({
        market: input.market,
        symbol: rawUpper,
        adjMode: input.adjMode,
        instrumentType: effectiveInstrumentType,
        limit: fetchLimit
      })
      if (fallbackBars.length > 0) {
        querySymbol = rawUpper
        loadedBars = fallbackBars
      }
    }

    const effectiveAdjMode: OhlcvAdjustmentMode =
      input.adjMode ?? loadedBars[0]?.adjMode ?? 'qfq'
    const isUnsupportedYahooHfq =
      YAHOO_OHLCV_MARKETS.has(input.market) && effectiveAdjMode === 'hfq'

    // P1-15: Exclude intraday provisional bars before computing technical indicators
    // Zero-metric & finite guard: drop any corrupted bar with non-finite/non-positive close while preserving volume === 0
    const rawConfirmedBars = loadedBars.filter(
      (bar) => bar.barStatus !== 'provisional' && isValidOhlcvBar(bar)
    )
    const provisionalExcludedCount = loadedBars.filter((bar) => bar.barStatus === 'provisional').length
    const provisionalBarExcluded = provisionalExcludedCount > 0

    // Never compute indicators on unsupported Yahoo `hfq` series
    const confirmedBars = isUnsupportedYahooHfq ? [] : rawConfirmedBars

    const { series: fullSeries, snapshot } = computeTechnicalIndicators({
      symbol: canonical,
      market: input.market,
      adjMode: effectiveAdjMode,
      bars: confirmedBars
    })

    const bars = limitBars !== undefined ? confirmedBars.slice(-limitBars) : confirmedBars
    const series = limitBars !== undefined ? fullSeries.slice(-limitBars) : fullSeries

    const syncMeta = this.cacheDb.getSyncMeta(
      input.market,
      querySymbol,
      effectiveAdjMode,
      effectiveInstrumentType
    )
    const latestBar = bars.length > 0 ? bars[bars.length - 1] : null

    // P1-16: Detect unadjusted split-like discontinuities on the confirmed series
    const jumpFindings = detectSplitLikeDailyJumps(fullSeries)
    const splitJumpWarnings = jumpFindings.map((finding) => {
      const pct = (finding.jumpRatio * 100).toFixed(1)
      const signedPct = finding.jumpRatio > 0 ? `+${pct}%` : `${pct}%`
      return `Possible unadjusted split jump on ${finding.barDate} (vs ${finding.prevDate}: ${signedPct})`
    })

    const warningKey = this.makeSyncWarningKey(input.market, canonical, effectiveAdjMode, isIndex)
    const syncWarnings = this.syncWarningsByKey.get(warningKey) ?? []
    const warnings: string[] = []
    const pushUniqueWarning = (msg: string): void => {
      if (msg.length > 0 && !warnings.includes(msg)) {
        warnings.push(msg)
      }
    }

    if (isUnsupportedYahooHfq) {
      pushUniqueWarning(YAHOO_HFQ_UNSUPPORTED_WARNING)
    }
    if (provisionalBarExcluded) {
      pushUniqueWarning(
        `Excluded ${provisionalExcludedCount} intraday provisional bar(s) from technical indicators`
      )
    }
    for (const w of syncWarnings) {
      pushUniqueWarning(w)
    }
    for (const w of splitJumpWarnings) {
      pushUniqueWarning(w)
    }

    let status: MarketDataQualityStatus
    if (isUnsupportedYahooHfq || !SUPPORTED_OHLCV_MARKETS.has(input.market)) {
      status = 'unsupported'
    } else if (confirmedBars.length === 0) {
      status = provisionalBarExcluded ? 'intraday' : 'unavailable'
    } else if (splitJumpWarnings.length > 0) {
      status = 'invalid'
    } else if (syncWarnings.length > 0) {
      status = 'partial'
    } else if (provisionalBarExcluded) {
      status = 'intraday'
    } else if (
      latestBar &&
      diffCalendarDays(latestBar.barDate, getLatestClosedTradeDate(input.market, now)) > 5
    ) {
      status = 'stale'
    } else {
      status = 'fresh'
    }

    const coveragePct =
      status === 'unsupported'
        ? null
        : loadedBars.length === 0
          ? 0
          : Math.round((confirmedBars.length / loadedBars.length) * 100)

    const source =
      syncMeta?.source ?? latestBar?.source ?? (isUnsupportedYahooHfq ? 'yahoo_v8' : null)
    const lastSyncedAt = syncMeta?.lastSyncedAt ?? latestBar?.fetchedAt ?? null
    const storedProvenance = this.syncProvenanceByKey.get(warningKey)
    const sourceUsed = storedProvenance ? storedProvenance.sourceUsed : source
    const fallbackUsed = storedProvenance ? storedProvenance.fallbackUsed : false
    const fallbackChainTried = storedProvenance
      ? [...storedProvenance.fallbackChainTried]
      : source
        ? [source]
        : []
    const prevConfirmedBar =
      confirmedBars.length >= 2 ? confirmedBars[confirmedBars.length - 2] : null
    const latestChangePct =
      latestBar && prevConfirmedBar
        ? computeOhlcvBarChangePct(latestBar.closeScaled, prevConfirmedBar.closeScaled)
        : null

    const dataQuality: MarketDataQualitySummary = {
      source,
      identityKey: identity.identityKey,
      asOfDate: latestBar?.barDate ?? null,
      fetchedAt: lastSyncedAt ?? nowIso,
      lastSuccessAt: latestBar?.fetchedAt ?? (confirmedBars.length > 0 ? lastSyncedAt : null),
      status,
      adjustmentMode: effectiveAdjMode,
      coveragePct,
      warnings,
      failureReason: isUnsupportedYahooHfq
        ? YAHOO_HFQ_UNSUPPORTED_WARNING
        : syncMeta?.lastError ?? null
    }

    return {
      symbol: canonical,
      market: input.market,
      currency: latestBar?.currency ?? null,
      adjMode: effectiveAdjMode,
      bars,
      series,
      snapshot,
      lastSyncedAt,
      source,
      sourceUsed,
      fallbackUsed,
      fallbackChainTried,
      latestChangePct,
      dataQuality,
      splitJumpWarnings,
      provisionalBarExcluded
    }
  }

  public getMarketRegimeSnapshot(
    locale: AppLocale = getAppLocale(),
    fallbackBenchmarkPoints?: ReadonlyMap<string, Array<{ date: string; valueScaled: number }>>
  ): MarketRegimeSnapshot {
    const nowIso = this.nowProvider().toISOString()
    const builtins = getBuiltinBenchmarkDefinitions(locale)
    const builtinByCode = new Map(builtins.map((b) => [b.code, b]))

    const seriesByCode = new Map<string, MarketRegimeIndexSeriesInput>()
    let latestAsOfDate: string | null = null

    for (const code of MARKET_REGIME_BENCHMARK_CODES) {
      const def = builtinByCode.get(code)
      if (!def || !def.market || !def.symbol) continue

      const canonical = canonicalizeSymbol(def.symbol, def.market)
      const isIndexBenchmark =
        def.kind === 'index_price' || def.kind === 'index_total_return'
      let bars = this.cacheDb.getBars({
        market: def.market,
        symbol: canonical,
        instrumentType: isIndexBenchmark ? 'index' : undefined,
        limit: 200
      })

      if (bars.length < 2 && isIndexBenchmark) {
        const legacyBars = this.cacheDb.getBars({
          market: def.market,
          symbol: canonical,
          limit: 200
        })
        if (legacyBars.length > bars.length) {
          bars = legacyBars
        }
      }

      if (bars.length < 2 && def.symbol.trim().toUpperCase() !== canonical) {
        const altBars = this.cacheDb.getBars({
          market: def.market,
          symbol: def.symbol,
          instrumentType: isIndexBenchmark ? 'index' : undefined,
          limit: 200
        })
        if (altBars.length > bars.length) {
          bars = altBars
        }
      }

      const confirmedBars = bars.filter((bar) => bar.barStatus !== 'provisional')
      if (confirmedBars.length > 0) {
        bars = confirmedBars
      }

      if (bars.length < 2 && fallbackBenchmarkPoints) {
        const fallbackPts =
          fallbackBenchmarkPoints.get(def.code) ??
          fallbackBenchmarkPoints.get(def.id) ??
          fallbackBenchmarkPoints.get(def.symbol) ??
          fallbackBenchmarkPoints.get(canonical)
        if (fallbackPts && fallbackPts.length >= 2) {
          bars = fallbackPts
            .filter(
              (pt) =>
                ISO_DATE_RE.test(pt.date) &&
                Number.isSafeInteger(pt.valueScaled) &&
                pt.valueScaled > 0
            )
            .map((pt) => ({
              market: def.market!,
              symbol: canonical,
              adjMode: 'none' as const,
              barDate: pt.date,
              openScaled: pt.valueScaled,
              highScaled: pt.valueScaled,
              lowScaled: pt.valueScaled,
              closeScaled: pt.valueScaled,
              adjCloseScaled: null,
              volume: null,
              turnoverMinor: null,
              turnoverRatePct: null,
              barStatus: 'confirmed' as const,
              currency: def.currency,
              source: 'benchmark_points',
              fetchedAt: nowIso
            }))
        }
      }

      for (const bar of bars) {
        if (latestAsOfDate === null || bar.barDate > latestAsOfDate) {
          latestAsOfDate = bar.barDate
        }
      }

      seriesByCode.set(code, {
        code: def.code,
        name: def.name,
        symbol: def.symbol,
        market: def.market,
        currency: def.currency,
        bars
      })
    }

    const asOfDate = latestAsOfDate ?? nowIso.slice(0, 10)
    return computeMarketRegimeSnapshot({ asOfDate, seriesByCode })
  }

  public async syncGlobalMarketTrendIndices(options?: {
    rangeDays?: number
  }): Promise<BatchOhlcvSyncResult> {
    const rangeDays = Math.max(90, Math.min(1825, Math.trunc(options?.rangeDays ?? 200)))
    return this.syncBatchOhlcv(
      GLOBAL_MARKET_TREND_INDICES.map((def) => ({
        symbol: def.symbol,
        market: def.market,
        currency: def.currency,
        isIndex: def.isIndex,
        instrumentType: def.isIndex ? 'index' : 'gold'
      })),
      {
        rangeDays,
        adjMode: 'qfq',
        maxSymbols: GLOBAL_MARKET_TREND_INDICES.length
      }
    )
  }

  public getGlobalMarketTrendsSnapshot(options?: {
    rangeDays?: number
    locale?: AppLocale
    fallbackBenchmarkPoints?: ReadonlyMap<string, Array<{ date: string; valueScaled: number }>>
  }): GlobalMarketTrendsSnapshot {
    const locale = options?.locale ?? getAppLocale()
    const rawRange = options?.rangeDays ?? 90
    const rangeDays = Math.max(7, Math.min(1825, Number.isFinite(rawRange) ? Math.trunc(rawRange) : 90))
    const fetchLimit = Math.min(2000, rangeDays + 120)
    const nowIso = this.nowProvider().toISOString()

    let latestAsOfDate: string | null = null
    const indices: GlobalMarketIndexTrendItem[] = []

    for (const def of GLOBAL_MARKET_TREND_INDICES) {
      const canonical = canonicalizeSymbol(def.symbol, def.market)
      let bars = this.cacheDb.getBars({
        market: def.market,
        symbol: canonical,
        instrumentType: def.isIndex ? 'index' : undefined,
        limit: fetchLimit
      })

      if (bars.length < 2 && def.isIndex) {
        const legacyBars = this.cacheDb.getBars({
          market: def.market,
          symbol: canonical,
          limit: fetchLimit
        })
        if (legacyBars.length > bars.length) {
          bars = legacyBars
        }
      }

      if (bars.length < 2 && def.symbol.trim().toUpperCase() !== canonical) {
        const altBars = this.cacheDb.getBars({
          market: def.market,
          symbol: def.symbol,
          instrumentType: def.isIndex ? 'index' : undefined,
          limit: fetchLimit
        })
        if (altBars.length > bars.length) {
          bars = altBars
        }
      }

      const confirmedBars = bars.filter((bar) => bar.barStatus !== 'provisional' && isValidOhlcvBar(bar))
      if (confirmedBars.length > 0) {
        bars = confirmedBars
      } else {
        bars = bars.filter((bar) => isValidOhlcvBar(bar))
      }

      interface NormalizedBar {
        date: string
        close: number
        open: number | null
        high: number | null
        low: number | null
        volume: number | null
      }

      let normalizedBars: NormalizedBar[] = bars.map((bar) => ({
        date: bar.barDate,
        close: bar.closeScaled / PRICE_SCALE,
        open: bar.openScaled / PRICE_SCALE,
        high: bar.highScaled / PRICE_SCALE,
        low: bar.lowScaled / PRICE_SCALE,
        volume: bar.volume ?? null
      }))

      if (normalizedBars.length < 2 && options?.fallbackBenchmarkPoints) {
        const fallbackPts =
          options.fallbackBenchmarkPoints.get(def.code) ??
          options.fallbackBenchmarkPoints.get(def.benchmarkId) ??
          options.fallbackBenchmarkPoints.get(def.symbol) ??
          options.fallbackBenchmarkPoints.get(canonical)
        if (fallbackPts && fallbackPts.length >= 2) {
          normalizedBars = fallbackPts
            .filter(
              (pt) =>
                ISO_DATE_RE.test(pt.date) &&
                Number.isSafeInteger(pt.valueScaled) &&
                pt.valueScaled > 0
            )
            .slice(-fetchLimit)
            .map((pt) => ({
              date: pt.date,
              close: pt.valueScaled / PRICE_SCALE,
              open: null,
              high: null,
              low: null,
              volume: null
            }))
        }
      }

      normalizedBars.sort((a, b) => a.date.localeCompare(b.date))
      const allCloses = normalizedBars.map((b) => b.close)
      const latestBar = normalizedBars.length > 0 ? normalizedBars[normalizedBars.length - 1] : null
      const prevBar = normalizedBars.length >= 2 ? normalizedBars[normalizedBars.length - 2] : null

      if (latestBar && (latestAsOfDate === null || latestBar.date > latestAsOfDate)) {
        latestAsOfDate = latestBar.date
      }

      const latestClose = latestBar ? roundToDecimals(latestBar.close, 4) : null
      const prevClose = prevBar ? roundToDecimals(prevBar.close, 4) : null
      const dayChangePct =
        latestBar && prevBar && prevBar.close > 0
          ? roundToDecimals(((latestBar.close - prevBar.close) / prevBar.close) * 100, 4)
          : null

      const ma20 = computeSimpleMovingAverage(allCloses, 20)
      const ma60 = computeSimpleMovingAverage(allCloses, 60)
      const aboveMa20 = latestClose !== null && ma20 !== null ? latestClose >= ma20 : null
      const aboveMa60 = latestClose !== null && ma60 !== null ? latestClose >= ma60 : null
      const volatility60dPct = computeAnnualizedVolatilityPct(allCloses, 60)

      let rangeBars: NormalizedBar[] = []
      if (latestBar) {
        const cutoffDate = shiftIsoCalendarDate(latestBar.date, -(rangeDays - 1))
        rangeBars = normalizedBars.filter((b) => b.date >= cutoffDate)
        if (rangeBars.length === 0) {
          rangeBars = normalizedBars.slice(-Math.min(normalizedBars.length, rangeDays))
        }
      }

      const firstRangeBar = rangeBars.length > 0 ? rangeBars[0] : null
      const baseClose = firstRangeBar && firstRangeBar.close > 0 ? firstRangeBar.close : null
      const rangeReturnPct =
        rangeBars.length >= 2 && baseClose !== null && latestBar
          ? roundToDecimals(((latestBar.close - baseClose) / baseClose) * 100, 4)
          : null

      const series: GlobalMarketIndexTrendPoint[] = rangeBars.map((b) => ({
        date: b.date,
        close: roundToDecimals(b.close, 4),
        normalized: baseClose !== null ? roundToDecimals((b.close / baseClose) * 100, 4) : 100,
        volume: b.volume,
        open: b.open !== null ? roundToDecimals(b.open, 4) : null,
        high: b.high !== null ? roundToDecimals(b.high, 4) : null,
        low: b.low !== null ? roundToDecimals(b.low, 4) : null
      }))

      indices.push({
        code: def.code,
        symbol: def.symbol,
        market: def.market,
        name: resolveTrendIndexName(def, locale),
        currency: def.currency,
        latestClose,
        prevClose,
        dayChangePct,
        rangeReturnPct,
        ma20,
        ma60,
        aboveMa20,
        aboveMa60,
        volatility60dPct,
        series
      })
    }

    return {
      asOfDate: latestAsOfDate ?? nowIso.slice(0, 10),
      rangeDays,
      indices
    }
  }

  private async fetchEastMoneyKline(params: {
    rawSymbol: string
    canonical: string
    market: 'CN_A' | 'CN_ETF' | 'GOLD_CN' | 'HK' | 'US'
    currency: CurrencyCode
    adjMode: OhlcvAdjustmentMode
    rangeDays: number
    isIndex: boolean
    identity: InstrumentIdentity
  }): Promise<FetchedOhlcvPayload | null> {
    const { rawSymbol, canonical, market, currency, adjMode, rangeDays, isIndex, identity } = params
    const now = this.nowProvider()
    const fetchedAt = now.toISOString()

    const secidCandidates: Array<{
      secid: string
      expectedMarketNum: number | null
      expectedCodeOverride?: string
    }> = []

    if (market === 'GOLD_CN') {
      let secid = buildEastMoneySecidFromIdentity(identity)
      if (!secid && /^AU\d{2}\.\d{2}$/.test(canonical)) {
        secid = `118.${canonical.replace('.', '')}`
      }
      if (secid) secidCandidates.push({ secid, expectedMarketNum: 118 })
    } else if (market === 'HK') {
      if (isIndex) {
        const hkIdx = AUDITED_HK_INDEX_SECIDS[canonical]
        if (!hkIdx) return null
        secidCandidates.push({
          secid: hkIdx.secid,
          expectedMarketNum: hkIdx.expectedMarketNum,
          expectedCodeOverride: hkIdx.expectedCode
        })
      } else {
        if (!/^\d{5}$/.test(canonical)) return null
        secidCandidates.push({ secid: `116.${canonical}`, expectedMarketNum: 116 })
      }
    } else if (market === 'US') {
      if (canonical.length === 0 || canonical.startsWith('^')) return null
      secidCandidates.push(
        { secid: `105.${canonical}`, expectedMarketNum: 105 },
        { secid: `106.${canonical}`, expectedMarketNum: 106 },
        { secid: `107.${canonical}`, expectedMarketNum: 107 }
      )
    } else if (isIndex) {
      if (!/^\d{6}$/.test(identity.canonicalSymbol)) return null
      const secid = AUDITED_CN_INDEX_SECIDS[canonical] ?? buildEastMoneySecidFromIdentity(identity)
      if (secid) {
        secidCandidates.push({ secid, expectedMarketNum: secid.startsWith('1.') ? 1 : 0 })
      }
    } else if (market === 'CN_A' && canonical === '000300' && !/^SZ/i.test(rawSymbol.trim())) {
      // 000300 is uniquely CSI 300 index on SH
      secidCandidates.push({ secid: '1.000300', expectedMarketNum: 1 })
    } else {
      if (!/^\d{6}$/.test(identity.canonicalSymbol)) return null
      let secid = buildEastMoneySecidFromIdentity(identity)
      if (!secid) {
        const ex = resolveCnExchange(rawSymbol)
        secid = ex === 'sh' ? `1.${canonical}` : `0.${canonical}`
      }
      secidCandidates.push({ secid, expectedMarketNum: secid.startsWith('1.') ? 1 : 0 })
    }

    if (secidCandidates.length === 0) return null

    const begDate = new Date(now.getTime() - rangeDays * 86_400_000)
    const beg = formatCompactUtcDate(begDate)
    const fqt = resolveEastMoneyFqt(adjMode)

    for (const candidateSec of secidCandidates) {
      const url =
        `https://push2his.eastmoney.com/api/qt/stock/kline/get?secid=${encodeURIComponent(candidateSec.secid)}` +
        `&klt=101&fqt=${fqt}&beg=${beg}&end=20500101` +
        `&fields1=f1,f2,f3,f4,f5,f6&fields2=f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61`

      const res = await this.sessionClient.fetch(url)
      if (res.status < 200 || res.status >= 300) continue

      const body = res.json<EastMoneyKlineResponse>()
      const data = body?.data
      if (!data || !Array.isArray(data.klines)) continue

      // Strictly verify provider-returned `data.code` (and numeric `data.market` when present)
      const returnedCode = typeof data.code === 'string' ? data.code.trim().toUpperCase() : ''
      if (returnedCode.length === 0) continue
      const codeMatches = candidateSec.expectedCodeOverride
        ? returnedCode === candidateSec.expectedCodeOverride || returnedCode === canonical
        : canonicalizeSymbol(returnedCode, market) === canonical
      if (!codeMatches) continue
      if (
        candidateSec.expectedMarketNum !== null &&
        typeof data.market === 'number' &&
        Number.isFinite(data.market) &&
        data.market !== candidateSec.expectedMarketNum
      ) {
        continue
      }

      const byDate = new Map<string, OhlcvBarRecord>()
      for (const line of data.klines) {
        if (typeof line !== 'string') continue
        const parts = line.split(',')
        if (parts.length < 5) continue

        // EastMoney kline CSV order:
        // f51=date, f52=open, f53=close, f54=high, f55=low, f56=vol, f57=turnover,
        // f58=amplitude, f59=changePct, f60=changeAmt, f61=turnoverRatePct
        const barDate = parts[0].trim()
        if (!ISO_DATE_RE.test(barDate)) continue

        const openScaled = parsePositivePriceScaled(parts[1])
        const closeScaled = parsePositivePriceScaled(parts[2])
        const rawHighScaled = parsePositivePriceScaled(parts[3])
        const rawLowScaled = parsePositivePriceScaled(parts[4])
        if (
          openScaled === null ||
          closeScaled === null ||
          rawHighScaled === null ||
          rawLowScaled === null
        ) {
          continue
        }

        const highScaled = Math.max(rawHighScaled, openScaled, closeScaled, rawLowScaled)
        const lowScaled = Math.min(rawLowScaled, openScaled, closeScaled, rawHighScaled)
        const volume = parts.length > 5 ? parseNonNegativeNumber(parts[5]) : null
        const turnoverMinor = parts.length > 6 ? parseTurnoverMinor(parts[6], currency) : null
        const turnoverRatePct = parts.length > 10 ? parseNonNegativeNumber(parts[10]) : null
        const barStatus: 'confirmed' | 'provisional' = isDailyBarConfirmed(market, barDate, now)
          ? 'confirmed'
          : 'provisional'

        byDate.set(barDate, {
          market,
          symbol: canonical,
          adjMode,
          barDate,
          openScaled,
          highScaled,
          lowScaled,
          closeScaled,
          adjCloseScaled: adjMode === 'none' ? null : closeScaled,
          volume,
          turnoverMinor,
          turnoverRatePct,
          barStatus,
          instrumentType: identity.instrumentType,
          currency,
          source: 'eastmoney_kline',
          fetchedAt
        })
      }

      const bars = Array.from(byDate.values()).sort((a, b) => a.barDate.localeCompare(b.barDate))
      if (bars.length > 0) {
        return { bars, source: 'eastmoney_kline', warnings: [] }
      }
    }

    return null
  }

  private async fetchTencentKline(params: {
    rawSymbol: string
    canonical: string
    market: Market
    currency: CurrencyCode
    adjMode: OhlcvAdjustmentMode
    rangeDays: number
    identity: InstrumentIdentity
  }): Promise<FetchedOhlcvPayload | null> {
    const { rawSymbol, canonical, market, currency, adjMode, rangeDays, identity } = params
    if (adjMode === 'hfq') return null
    const now = this.nowProvider()
    const fetchedAt = now.toISOString()
    const candidates = buildTencentKlineCandidates(rawSymbol, market)
    if (candidates.length === 0) return null
    const count = Math.max(360, Math.min(500, Math.ceil(rangeDays * 0.75)))

    for (const sym of candidates) {
      const url = `https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=${encodeURIComponent(sym)},day,,,${count},qfq`
      const res = await this.sessionClient.fetch(url)
      if (res.status < 200 || res.status >= 300) continue
      const parsed = parseTencentPublicKlineResponse(
        res.json<TencentFqklinePayload>(),
        '1d',
        count
      )
      if (parsed.bars.length === 0) continue

      const bars: OhlcvBarRecord[] = []
      for (const b of parsed.bars) {
        const barDate = b.dateLabel.slice(0, 10)
        if (!ISO_DATE_RE.test(barDate)) continue
        const openScaled = Math.round(b.open * PRICE_SCALE)
        const highScaled = Math.round(b.high * PRICE_SCALE)
        const lowScaled = Math.round(b.low * PRICE_SCALE)
        const closeScaled = Math.round(b.close * PRICE_SCALE)
        if (closeScaled <= 0 || openScaled <= 0) continue
        const barStatus: 'confirmed' | 'provisional' = isDailyBarConfirmed(market, barDate, now)
          ? 'confirmed'
          : 'provisional'
        bars.push({
          market,
          symbol: canonical,
          adjMode,
          barDate,
          openScaled,
          highScaled: Math.max(highScaled, openScaled, closeScaled, lowScaled),
          lowScaled: Math.min(lowScaled, openScaled, closeScaled, highScaled),
          closeScaled,
          adjCloseScaled: adjMode === 'none' ? null : closeScaled,
          volume: b.volume,
          turnoverMinor: null,
          turnoverRatePct: null,
          barStatus,
          instrumentType: identity.instrumentType,
          currency,
          source: 'tencent_fqkline',
          fetchedAt
        })
      }
      if (bars.length > 0) {
        return { bars, source: 'tencent_fqkline', warnings: [] }
      }
    }
    return null
  }

  private async fetchYahooChart(params: {
    canonical: string
    market: 'CN_A' | 'CN_ETF' | 'HK' | 'US' | 'JP' | 'KR' | 'GOLD_INTL'
    currency: CurrencyCode
    adjMode: OhlcvAdjustmentMode
    rangeDays: number
    isIndex: boolean
    identity: InstrumentIdentity
    yahooHost?: 'query1.finance.yahoo.com' | 'query2.finance.yahoo.com'
  }): Promise<FetchedOhlcvPayload | null> {
    const {
      canonical,
      market,
      currency,
      adjMode,
      rangeDays,
      isIndex,
      identity,
      yahooHost = 'query1.finance.yahoo.com'
    } = params
    const sourceId = yahooHost === 'query2.finance.yahoo.com' ? 'yahoo_v8_query2' : 'yahoo_v8'
    const now = this.nowProvider()
    const fetchedAt = now.toISOString()

    // P1-16: Guard against unsupported backward-adjusted (`hfq`) requests on Yahoo Finance
    if (adjMode === 'hfq') {
      return {
        bars: [],
        source: sourceId,
        warnings: [YAHOO_HFQ_UNSUPPORTED_WARNING],
        errorMessage: YAHOO_HFQ_UNSUPPORTED_WARNING
      }
    }

    let yahooSymbol: string | null = null
    if (market === 'CN_A' || market === 'CN_ETF') {
      if (isIndex || !/^\d{6}$/.test(canonical)) return null
      if (identity.exchange === 'SH') yahooSymbol = `${canonical}.SS`
      else if (identity.exchange === 'SZ') yahooSymbol = `${canonical}.SZ`
      else return null
    } else if (isIndex) {
      yahooSymbol =
        AUDITED_YAHOO_INDEX_SYMBOLS[`${market}:${canonical}`] ??
        (identity.canonicalSymbol.startsWith('^') ? buildYahooSymbolFromIdentity(identity) : null)
    } else if (market === 'GOLD_INTL') {
      yahooSymbol = identity.canonicalSymbol === 'XAU' ? buildYahooSymbolFromIdentity(identity) : null
    } else {
      yahooSymbol = buildYahooSymbolFromIdentity(identity)
    }

    if (!yahooSymbol) return null

    const range = resolveYahooRange(rangeDays)
    const url = `https://${yahooHost}/v8/finance/chart/${encodeURIComponent(yahooSymbol)}?range=${range}&interval=1d`

    const res = await this.sessionClient.fetch(url)
    if (res.status < 200 || res.status >= 300) return null

    const body = res.json<YahooChartV8Response>()
    const result = body?.chart?.result?.[0]
    const meta = result?.meta
    if (!result || !meta) return null

    // Strictly validate meta.instrumentType, meta.currency, and meta.symbol
    const instrumentType = (meta.instrumentType ?? '').trim().toUpperCase()
    if (instrumentType === 'FUTURE') return null
    if (isIndex && instrumentType !== 'INDEX') return null
    if (!isIndex && instrumentType === 'INDEX') return null

    const returnedCurrency = (meta.currency ?? '').trim().toUpperCase()
    if (returnedCurrency !== currency) return null

    const returnedSymbol = (meta.symbol ?? '').trim().toUpperCase()
    if (returnedSymbol.length === 0 || returnedSymbol !== yahooSymbol.trim().toUpperCase()) {
      return null
    }

    const timestamps = result.timestamp
    const quote = result.indicators?.quote?.[0]
    if (!Array.isArray(timestamps) || !quote || !Array.isArray(quote.close)) {
      return null
    }

    const adjCloseList = result.indicators?.adjclose?.[0]?.adjclose
    const gmtOffsetSec =
      typeof meta.gmtoffset === 'number' && Number.isFinite(meta.gmtoffset) ? meta.gmtoffset : 0

    interface ValidYahooRow {
      barDate: string
      rawOpen: number
      rawHigh: number
      rawLow: number
      rawClose: number
      rawAdjClose: number | null
      volume: number | null
    }

    const validRows: ValidYahooRow[] = []
    let validAdjCloseCount = 0
    const len = timestamps.length

    for (let i = 0; i < len; i += 1) {
      const ts = timestamps[i]
      const rawClose = quote.close[i]
      if (
        typeof ts !== 'number' ||
        !Number.isFinite(ts) ||
        typeof rawClose !== 'number' ||
        !Number.isFinite(rawClose) ||
        rawClose <= 0
      ) {
        continue
      }

      const barDate = new Date((ts + gmtOffsetSec) * 1000).toISOString().slice(0, 10)
      if (!ISO_DATE_RE.test(barDate)) continue

      const rawOpen =
        typeof quote.open?.[i] === 'number' && Number.isFinite(quote.open[i]!) && quote.open[i]! > 0
          ? quote.open[i]!
          : rawClose
      const rawHigh =
        typeof quote.high?.[i] === 'number' && Number.isFinite(quote.high[i]!) && quote.high[i]! > 0
          ? quote.high[i]!
          : rawClose
      const rawLow =
        typeof quote.low?.[i] === 'number' && Number.isFinite(quote.low[i]!) && quote.low[i]! > 0
          ? quote.low[i]!
          : rawClose
      const rawAdjClose =
        Array.isArray(adjCloseList) &&
        typeof adjCloseList[i] === 'number' &&
        Number.isFinite(adjCloseList[i]!) &&
        adjCloseList[i]! > 0
          ? adjCloseList[i]!
          : null

      if (rawAdjClose !== null) {
        validAdjCloseCount += 1
      }

      validRows.push({
        barDate,
        rawOpen,
        rawHigh,
        rawLow,
        rawClose,
        rawAdjClose,
        volume: parseNonNegativeNumber(quote.volume?.[i])
      })
    }

    const warnings: string[] = []
    const allowNoAdjCloseInQfq = isIndex || market === 'GOLD_INTL'

    // P1-16: On Yahoo `qfq`, NEVER silently mix raw `close` with adjusted `adjclose`!
    if (adjMode === 'qfq' && validRows.length > 0) {
      if (validAdjCloseCount === 0 && !allowNoAdjCloseInQfq) {
        const msg = 'Yahoo Finance response omitted adjclose series required for qfq adjustment'
        return {
          bars: [],
          source: sourceId,
          warnings: [msg],
          errorMessage: msg
        }
      }
      if (validAdjCloseCount > 0 && validAdjCloseCount < validRows.length) {
        const droppedCount = validRows.length - validAdjCloseCount
        warnings.push(
          `Dropped ${droppedCount} Yahoo bar(s) missing adjclose to prevent raw/qfq price mixing`
        )
      }
    }

    const byDate = new Map<string, OhlcvBarRecord>()
    for (const row of validRows) {
      if (adjMode === 'qfq' && row.rawAdjClose === null && (validAdjCloseCount > 0 || !allowNoAdjCloseInQfq)) {
        // Strictly drop mid-series hole rather than substituting unadjusted raw close
        continue
      }

      const factor = adjMode === 'qfq' && row.rawAdjClose !== null ? row.rawAdjClose / row.rawClose : 1
      if (!Number.isFinite(factor) || factor <= 0) {
        continue
      }
      const openScaled = parsePositivePriceScaled(row.rawOpen * factor)
      const closeScaled = parsePositivePriceScaled(
        adjMode === 'qfq' && row.rawAdjClose !== null ? row.rawAdjClose : row.rawClose
      )
      const highCand = parsePositivePriceScaled(row.rawHigh * factor)
      const lowCand = parsePositivePriceScaled(row.rawLow * factor)
      if (
        openScaled === null ||
        closeScaled === null ||
        highCand === null ||
        lowCand === null
      ) {
        continue
      }

      const highScaled = Math.max(highCand, openScaled, closeScaled, lowCand)
      const lowScaled = Math.min(lowCand, openScaled, closeScaled, highCand)
      const adjCloseScaled = row.rawAdjClose !== null ? parsePositivePriceScaled(row.rawAdjClose) : null
      const barStatus: 'confirmed' | 'provisional' = isDailyBarConfirmed(market, row.barDate, now)
        ? 'confirmed'
        : 'provisional'

      byDate.set(row.barDate, {
        market,
        symbol: canonical,
        adjMode,
        barDate: row.barDate,
        openScaled,
        highScaled,
        lowScaled,
        closeScaled,
        adjCloseScaled,
        volume: row.volume,
        turnoverMinor: null,
        turnoverRatePct: null,
        barStatus,
        instrumentType: identity.instrumentType,
        currency,
        source: sourceId,
        fetchedAt
      })
    }

    const bars = Array.from(byDate.values()).sort((a, b) => a.barDate.localeCompare(b.barDate))
    return { bars, source: sourceId, warnings }
  }
}
