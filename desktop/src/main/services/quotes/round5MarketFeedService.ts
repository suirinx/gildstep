// Round 5/6 Live Public Market Feed Service.
// Strictly separates outbound hosts across `MarketQuotePolicy` (Tencent US batch, Yahoo chart/quotes,
// marketCap/AUM, NDX/SPX/QQQ/XNDX monthly bars, categorized indices, overnight/extended quotes) vs
// `MarketIntelPolicy` (CNN Fear & Greed unified 1Y + 7 indicators, EastMoney F10 fund holdings).
//
// HARD TRUTHFULNESS INVARIANTS (Round 6 R6-01..R6-09):
// - Safe Yahoo prevClose: NEVER uses `meta.chartPreviousClose` on multi-day ranges (`5d`, `1y`, etc.)!
// - Real exchange session status: computed from exchange TZ + DST + calendar; network errors -> `UNKNOWN` (NEVER `CLOSED`).
// - Heatmap decoupling: daily % quotes (Tencent batch + safe Yahoo fallback) NEVER swallowed by Yahoo v7 cap/AUM failure!
// - Monthly Matrix: defaults to `^NDX`, supports `^NDX | ^GSPC | QQQ | ^XNDX`, true `5Y/10Y/20Y/ALL` (`range=max`),
//   explicit `ETF_ADJUSTED_TOTAL_RETURN` for `QQQ`, honest insufficient-data notice for `^XNDX` (< 2 bars).
// - CNN Fear & Greed: unified single fetch (current score + 7 sub-indicators + 1Y `America/New_York` dates),
//   realistic browser headers + Referer, last-known-real cache on transient failure (NEVER +/- fake offsets!).
// - Fund Full Holdings: `isFullHoldings` judged STRICTLY from semi-annual/annual report period (NEVER `count > 10`!).

import type { CurrencyCode, Market, MarketDataSourcePreference } from '../../../shared/types/domain'
import {
  combineDataQuality,
  createCredibilityMetadata,
  createUnavailableCredibility
} from '../../../shared/engine/dataCredibility'
import {
  computeMonthlyReturnsMatrix,
  type MonthlyReturnBarInput,
  type MonthlyMatrixBenchmarkSymbol
} from '../../../shared/engine/marketIntelligencePack'
import {
  computeExchangeMarketSession,
  computeSafeChangeMetrics,
  encodeYahooChartSymbolOnce,
  mapCanonicalSessionToExtended,
  resolveYahooSafePreviousClose,
  type CanonicalMarketSessionState,
  type UnifiedMarketQuoteSnapshot
} from '../../../shared/engine/marketQuoteNormalizer'
import { computeGroupedSquarifiedTreemap } from '../../../shared/engine/squarifiedTreemap'
import {
  computeFundQuarterlyHoldingsEvolution,
  type FundQuarterlyDisclosureSnapshot
} from '../../../shared/engine/fundDiscoveryEngine'
import type {
  CategorizedIndicesBundle,
  CategorizedMarketIndexRow,
  ExtendedMarketSessionState,
  FearGreedHistoryPoint,
  FearGreedSubIndicator,
  FearGreedTrendResult,
  FearGreedZoneId,
  FundHoldingsReportSnapshot,
  FundQuarterlyHistoryBundle,
  HeatmapAreaMode,
  HeatmapInstrumentEnrichment,
  HeatmapWithMarketCapResult,
  IndexMarketRegionTag,
  IndexReturnMethodology,
  MarketDataSourceProbeId,
  MarketDataSourceProbeItem,
  MarketDataSourceProbeResult,
  MarketIndexDirectoryCategory,
  MonthlyMatrixWindow,
  OvernightQuoteItem,
  OvernightQuotesBundle,
  UsMarketSentimentCockpitDto,
  UsMarketSentimentDimensionDto,
  UsMarketSentimentHistoryPoint,
  UsSentimentDimensionId,
  UsSentimentTone,
  XndxMatrixBundle,
  XndxMatrixEntry
} from '../../../shared/schemas/round5PreloadTypes'
import { APP_USER_AGENT } from '../../appVersion'
import { computeDrawdownFromPeakBps } from '../wealth/proAlertsAndBriefService'
import { createPolicyScopedFetch, type PolicyFetchFn } from '../sync/NetworkPolicies'

export interface Round5MarketFeedServiceOptions {
  /** Base fetch used behind `MarketQuotePolicy`. */
  quoteFetchFn?: PolicyFetchFn
  /** Base fetch used behind `MarketIntelPolicy`. */
  intelFetchFn?: PolicyFetchFn
  nowProvider?: () => Date
  timeoutMs?: number
  getMarketDataSourcePreference?: () => MarketDataSourcePreference
}

interface IndexDirectorySpec {
  readonly symbol: string
  readonly nameZh: string
  readonly nameEn: string
  readonly category: MarketIndexDirectoryCategory
  readonly market: IndexMarketRegionTag
  readonly currency: CurrencyCode
  readonly isReferenceFuturesOnly: boolean
  readonly tencentCode?: string
  readonly eastmoneySecid?: string
}

export const CATEGORIZED_MARKET_INDEX_DIRECTORY: readonly IndexDirectorySpec[] = [
  // US Broad
  { symbol: '^NDX', nameZh: '纳斯达克100', nameEn: 'Nasdaq-100', category: 'us_broad', market: 'US', currency: 'USD', isReferenceFuturesOnly: false, tencentCode: 'usNDX', eastmoneySecid: '100.NDX' },
  { symbol: '^GSPC', nameZh: '标普500', nameEn: 'S&P 500', category: 'us_broad', market: 'US', currency: 'USD', isReferenceFuturesOnly: false, tencentCode: 'usINX', eastmoneySecid: '100.SPX' },
  { symbol: '^DJI', nameZh: '道琼斯工业', nameEn: 'Dow Jones Industrial', category: 'us_broad', market: 'US', currency: 'USD', isReferenceFuturesOnly: false, tencentCode: 'usDJI', eastmoneySecid: '100.DJIA' },
  { symbol: '^RUT', nameZh: '罗素2000', nameEn: 'Russell 2000', category: 'us_broad', market: 'US', currency: 'USD', isReferenceFuturesOnly: false, tencentCode: 'usRUT', eastmoneySecid: '100.RUT' },

  // US Sectors
  { symbol: '^SOX', nameZh: '费城半导体', nameEn: 'PHLX Semiconductor', category: 'us_sectors', market: 'US', currency: 'USD', isReferenceFuturesOnly: false, tencentCode: 'usSOX', eastmoneySecid: '100.SOX' },
  { symbol: 'XLK', nameZh: '科技精选 ETF', nameEn: 'Technology Select Sector SPDR', category: 'us_sectors', market: 'US', currency: 'USD', isReferenceFuturesOnly: false, tencentCode: 'usXLK', eastmoneySecid: '107.XLK' },
  { symbol: 'SMH', nameZh: '半导体 ETF', nameEn: 'VanEck Semiconductor ETF', category: 'us_sectors', market: 'US', currency: 'USD', isReferenceFuturesOnly: false, tencentCode: 'usSMH', eastmoneySecid: '105.SMH' },
  { symbol: 'VGT', nameZh: '先锋信息技术 ETF', nameEn: 'Vanguard Information Tech ETF', category: 'us_sectors', market: 'US', currency: 'USD', isReferenceFuturesOnly: false, tencentCode: 'usVGT', eastmoneySecid: '107.VGT' },
  { symbol: 'XLF', nameZh: '金融精选 ETF', nameEn: 'Financial Select Sector SPDR', category: 'us_sectors', market: 'US', currency: 'USD', isReferenceFuturesOnly: false, tencentCode: 'usXLF', eastmoneySecid: '107.XLF' },
  { symbol: 'XLV', nameZh: '医疗精选 ETF', nameEn: 'Health Care Select Sector SPDR', category: 'us_sectors', market: 'US', currency: 'USD', isReferenceFuturesOnly: false, tencentCode: 'usXLV', eastmoneySecid: '107.XLV' },
  { symbol: 'XLE', nameZh: '能源精选 ETF', nameEn: 'Energy Select Sector SPDR', category: 'us_sectors', market: 'US', currency: 'USD', isReferenceFuturesOnly: false, tencentCode: 'usXLE', eastmoneySecid: '107.XLE' },

  // Index Futures Reference (STRICTLY isReferenceFuturesOnly: true)
  { symbol: 'NQ=F', nameZh: '纳指100期货（参考）', nameEn: 'Nasdaq-100 Futures (Ref)', category: 'index_futures', market: 'US', currency: 'USD', isReferenceFuturesOnly: true },
  { symbol: 'ES=F', nameZh: '标普500期货（参考）', nameEn: 'S&P 500 Futures (Ref)', category: 'index_futures', market: 'US', currency: 'USD', isReferenceFuturesOnly: true },
  { symbol: 'YM=F', nameZh: '道指期货（参考）', nameEn: 'Dow Futures (Ref)', category: 'index_futures', market: 'US', currency: 'USD', isReferenceFuturesOnly: true },

  // Global
  { symbol: '000300.SS', nameZh: '沪深300', nameEn: 'CSI 300', category: 'global', market: 'CN', currency: 'CNY', isReferenceFuturesOnly: false, tencentCode: 'sh000300', eastmoneySecid: '1.000300' },
  { symbol: '^HSI', nameZh: '恒生指数', nameEn: 'Hang Seng Index', category: 'global', market: 'HK', currency: 'HKD', isReferenceFuturesOnly: false, tencentCode: 'hkHSI', eastmoneySecid: '100.HSI' },
  { symbol: '^HSTECH', nameZh: '恒生科技指数', nameEn: 'Hang Seng Tech Index', category: 'global', market: 'HK', currency: 'HKD', isReferenceFuturesOnly: false, tencentCode: 'hkHSTECH', eastmoneySecid: '124.HSTECH' },
  { symbol: '^N225', nameZh: '日经225', nameEn: 'Nikkei 225', category: 'global', market: 'JP', currency: 'JPY', isReferenceFuturesOnly: false, eastmoneySecid: '100.N225' },
  { symbol: '^GDAXI', nameZh: '德国DAX', nameEn: 'DAX Performance Index', category: 'global', market: 'EU', currency: 'EUR', isReferenceFuturesOnly: false, eastmoneySecid: '100.GDAXI' },
  { symbol: '^FTSE', nameZh: '英国富时100', nameEn: 'FTSE 100', category: 'global', market: 'UK', currency: 'GBP', isReferenceFuturesOnly: false, eastmoneySecid: '100.FTSE' }
] as const

export const DEFAULT_HEATMAP_UNIVERSE: ReadonlyArray<{
  symbol: string
  name: string
  groupId: string
  groupLabel: string
  instrumentKind: 'equity' | 'etf'
}> = [
  // Semiconductors
  { symbol: 'NVDA', name: 'NVIDIA Corp.', groupId: 'semi', groupLabel: 'Semiconductors', instrumentKind: 'equity' },
  { symbol: 'AVGO', name: 'Broadcom Inc.', groupId: 'semi', groupLabel: 'Semiconductors', instrumentKind: 'equity' },
  { symbol: 'TSM', name: 'Taiwan Semiconductor', groupId: 'semi', groupLabel: 'Semiconductors', instrumentKind: 'equity' },
  { symbol: 'AMD', name: 'Advanced Micro Devices', groupId: 'semi', groupLabel: 'Semiconductors', instrumentKind: 'equity' },

  // Big Tech & Software
  { symbol: 'AAPL', name: 'Apple Inc.', groupId: 'mega_tech', groupLabel: 'Big Tech', instrumentKind: 'equity' },
  { symbol: 'MSFT', name: 'Microsoft Corp.', groupId: 'mega_tech', groupLabel: 'Big Tech', instrumentKind: 'equity' },
  { symbol: 'AMZN', name: 'Amazon.com Inc.', groupId: 'mega_tech', groupLabel: 'Big Tech', instrumentKind: 'equity' },
  { symbol: 'GOOGL', name: 'Alphabet Inc.', groupId: 'mega_tech', groupLabel: 'Big Tech', instrumentKind: 'equity' },
  { symbol: 'META', name: 'Meta Platforms', groupId: 'mega_tech', groupLabel: 'Big Tech', instrumentKind: 'equity' },
  { symbol: 'TSLA', name: 'Tesla Inc.', groupId: 'mega_tech', groupLabel: 'Big Tech', instrumentKind: 'equity' },
  { symbol: 'ORCL', name: 'Oracle Corp.', groupId: 'software_cloud', groupLabel: 'Cloud & Software', instrumentKind: 'equity' },
  { symbol: 'PLTR', name: 'Palantir Technologies', groupId: 'software_cloud', groupLabel: 'Cloud & Software', instrumentKind: 'equity' },
  { symbol: 'CRM', name: 'Salesforce Inc.', groupId: 'software_cloud', groupLabel: 'Cloud & Software', instrumentKind: 'equity' },
  { symbol: 'ADBE', name: 'Adobe Inc.', groupId: 'software_cloud', groupLabel: 'Cloud & Software', instrumentKind: 'equity' },
  { symbol: 'NFLX', name: 'Netflix Inc.', groupId: 'software_cloud', groupLabel: 'Cloud & Software', instrumentKind: 'equity' },

  // Financials
  { symbol: 'BRK.B', name: 'Berkshire Hathaway B', groupId: 'financials', groupLabel: 'Financials', instrumentKind: 'equity' },
  { symbol: 'JPM', name: 'JPMorgan Chase', groupId: 'financials', groupLabel: 'Financials', instrumentKind: 'equity' },
  { symbol: 'V', name: 'Visa Inc.', groupId: 'financials', groupLabel: 'Financials', instrumentKind: 'equity' },
  { symbol: 'MA', name: 'Mastercard Inc.', groupId: 'financials', groupLabel: 'Financials', instrumentKind: 'equity' },

  // Healthcare, Consumer & Energy
  { symbol: 'LLY', name: 'Eli Lilly & Co.', groupId: 'health_consumer', groupLabel: 'Healthcare & Consumer', instrumentKind: 'equity' },
  { symbol: 'UNH', name: 'UnitedHealth Group', groupId: 'health_consumer', groupLabel: 'Healthcare & Consumer', instrumentKind: 'equity' },
  { symbol: 'WMT', name: 'Walmart Inc.', groupId: 'health_consumer', groupLabel: 'Healthcare & Consumer', instrumentKind: 'equity' },
  { symbol: 'COST', name: 'Costco Wholesale', groupId: 'health_consumer', groupLabel: 'Healthcare & Consumer', instrumentKind: 'equity' },
  { symbol: 'XOM', name: 'Exxon Mobil Corp.', groupId: 'health_consumer', groupLabel: 'Healthcare & Consumer', instrumentKind: 'equity' },

  // Core ETFs
  { symbol: 'QQQ', name: 'Invesco QQQ Trust', groupId: 'us_etf', groupLabel: 'Core ETFs', instrumentKind: 'etf' },
  { symbol: 'SPY', name: 'SPDR S&P 500 ETF', groupId: 'us_etf', groupLabel: 'Core ETFs', instrumentKind: 'etf' },
  { symbol: 'VOO', name: 'Vanguard S&P 500 ETF', groupId: 'us_etf', groupLabel: 'Core ETFs', instrumentKind: 'etf' },
  { symbol: 'SMH', name: 'VanEck Semiconductor ETF', groupId: 'us_etf', groupLabel: 'Core ETFs', instrumentKind: 'etf' },
  { symbol: 'SOXX', name: 'iShares Semiconductor ETF', groupId: 'us_etf', groupLabel: 'Core ETFs', instrumentKind: 'etf' },
  { symbol: 'GLD', name: 'SPDR Gold Shares', groupId: 'us_etf', groupLabel: 'Core ETFs', instrumentKind: 'etf' }
]

const CNN_CHROME_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const CNN_FEAR_GREED_REFERER = 'https://www.cnn.com/markets/fear-and-greed'

const CNN_SUB_INDICATOR_SPECS: ReadonlyArray<{
  key: string
  id: string
  nameZh: string
  nameEn: string
}> = [
  { key: 'market_momentum_sp500', id: 'market_momentum_sp500', nameZh: '标普500动量', nameEn: 'Market Momentum (S&P 500)' },
  { key: 'stock_price_strength', id: 'stock_price_strength', nameZh: '股价强度 (52周新高/低)', nameEn: 'Stock Price Strength' },
  { key: 'stock_price_breadth', id: 'stock_price_breadth', nameZh: '市场广度 (涨跌成交量)', nameEn: 'Stock Price Breadth' },
  { key: 'put_call_options', id: 'put_call_options', nameZh: '看跌/看涨期权比', nameEn: 'Put and Call Options' },
  { key: 'market_volatility_vix', id: 'market_volatility_vix', nameZh: '市场波动率 (VIX)', nameEn: 'Market Volatility (VIX)' },
  { key: 'junk_bond_demand', id: 'junk_bond_demand', nameZh: '高收益债利差需求', nameEn: 'Junk Bond Demand' },
  { key: 'safe_haven_demand', id: 'safe_haven_demand', nameZh: '股债避险需求差', nameEn: 'Safe Haven Demand' }
]

function finiteOrNull(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v
  if (typeof v === 'string' && v.trim().length > 0) {
    const n = Number.parseFloat(v)
    if (Number.isFinite(n)) return n
  }
  return null
}

function round1(v: number | null): number | null {
  if (v === null || !Number.isFinite(v)) return null
  return Math.round(v * 10) / 10
}

function classifyFearGreedZone(score: number): FearGreedZoneId {
  if (score <= 25) return 'extreme_fear'
  if (score <= 45) return 'fear'
  if (score <= 55) return 'neutral'
  if (score <= 75) return 'greed'
  return 'extreme_greed'
}

/**
 * Formats a Unix epoch (ms) into `YYYY-MM-DD` strictly in `America/New_York` market date
 * so US evening/after-hours CNN timestamps never drift onto the next UTC day.
 */
function formatEpochMsToNewYorkDate(epochMs: number): string {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/New_York',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).formatToParts(new Date(epochMs))
    const y = parts.find((p) => p.type === 'year')?.value
    const m = parts.find((p) => p.type === 'month')?.value
    const d = parts.find((p) => p.type === 'day')?.value
    if (y && m && d) return `${y}-${m}-${d}`
  } catch {
    // fallback below
  }
  return new Date(epochMs).toISOString().slice(0, 10)
}

export interface TencentParsedQuoteEntry {
  price: number
  prevClose: number
  changeBps: number
  marketCapUsd: number | null
  fiftyTwoWeekHigh: number | null
}

/**
 * Parses Tencent `qt.gtimg.cn` US batch quotes.
 * Live verified field indices on `usNVDA` / `usAAPL` / `usBRK.B`:
 * - `fields[3]` = last price
 * - `fields[4]` = previous close
 * - `fields[32]` = daily change %
 * - `fields[45]` = total market cap in 亿 USD (`1e8 USD`), fallback `fields[44]` (circulating cap in 亿 USD)
 * - `fields[48]` = 52-week high
 */
function positiveOrNull(raw: string | undefined): number | null {
  const val = finiteOrNull(raw)
  return val !== null && val > 0 ? val : null
}

export function parseTencentUsHeatmapBatch(
  rawBody: string
): Map<string, TencentParsedQuoteEntry> {
  const out = new Map<string, TencentParsedQuoteEntry>()
  if (!rawBody) return out
  const lineRe = /v_us([A-Za-z0-9._-]+)="([^"]*)";/g
  let match: RegExpExecArray | null
  while ((match = lineRe.exec(rawBody)) !== null) {
    const symKey = match[1].trim().toUpperCase().replace(/_/g, '.')
    const fields = match[2].split('~')
    if (fields.length < 6) continue
    const price = finiteOrNull(fields[3])
    const prevClose = finiteOrNull(fields[4])
    if (price === null || prevClose === null || price <= 0 || prevClose <= 0) continue
    const rawPct = finiteOrNull(fields[32])
    const changeBps =
      rawPct !== null
        ? Math.round(rawPct * 100)
        : Math.round(((price - prevClose) / prevClose) * 10_000)
    const capYi = positiveOrNull(fields[45]) ?? positiveOrNull(fields[44])
    const marketCapUsd = capYi !== null && capYi > 0 ? Math.round(capYi * 100_000_000) : null
    const high52w = finiteOrNull(fields[48])
    out.set(symKey, {
      price,
      prevClose,
      changeBps,
      marketCapUsd,
      fiftyTwoWeekHigh: high52w !== null && high52w > 0 ? high52w : null
    })
  }
  return out
}

/**
 * Parses generic Tencent `qt.gtimg.cn` responses keyed by exact query code (e.g. `sh000300`, `hkHSTECH`, `usINX`).
 */
export function parseTencentMultiMarketQuoteBatch(
  rawBody: string
): Map<string, TencentParsedQuoteEntry> {
  const out = new Map<string, TencentParsedQuoteEntry>()
  if (!rawBody) return out
  const lineRe = /v_([A-Za-z0-9._-]+)="([^"]*)";/g
  let match: RegExpExecArray | null
  while ((match = lineRe.exec(rawBody)) !== null) {
    const code = match[1].trim()
    const fields = match[2].split('~')
    if (fields.length < 6) continue
    const price = finiteOrNull(fields[3])
    const prevClose = finiteOrNull(fields[4])
    if (price === null || prevClose === null || price <= 0 || prevClose <= 0) continue
    const rawPct = finiteOrNull(fields[32])
    const changeBps =
      rawPct !== null
        ? Math.round(rawPct * 100)
        : Math.round(((price - prevClose) / prevClose) * 10_000)
    const capYi = positiveOrNull(fields[45]) ?? positiveOrNull(fields[44])
    const marketCapUsd = capYi !== null && capYi > 0 ? Math.round(capYi * 100_000_000) : null
    const high52w = finiteOrNull(fields[48])
    out.set(code.toLowerCase(), {
      price,
      prevClose,
      changeBps,
      marketCapUsd,
      fiftyTwoWeekHigh: high52w !== null && high52w > 0 ? high52w : null
    })
  }
  return out
}

function computePercentileRank(historyValues: readonly number[], current: number): number | null {
  if (historyValues.length === 0 || !Number.isFinite(current)) return null
  let lessOrEqual = 0
  for (const v of historyValues) {
    if (v <= current) lessOrEqual += 1
  }
  return Math.round((lessOrEqual / historyValues.length) * 1000) / 10
}

function round2(v: number | null): number | null {
  if (v === null || !Number.isFinite(v)) return null
  return Math.round(v * 100) / 100
}

const PROBE_SEC_EDGAR_USER_AGENT = 'GildstepPortfolio/1.0 (contact@gildstep.local)'

function detectSessionFromYahooMeta(
  symbol: string,
  meta: Record<string, unknown>,
  timestamps: readonly (number | null)[] | undefined,
  closes: readonly (number | null)[] | undefined,
  now: Date
): {
  sessionState: ExtendedMarketSessionState
  canonicalState: CanonicalMarketSessionState
  activePrice: number | null
  overnightPrice: number | null
  preMarketPrice: number | null
  postMarketPrice: number | null
  regularMarketPrice: number | null
  previousClose: number | null
  degradedFromOvernight: boolean
} {
  const regularMarketPrice = finiteOrNull(meta.regularMarketPrice)
  const previousClose = resolveYahooSafePreviousClose({
    meta,
    timestamps,
    closes,
    range: '1d',
    interval: '1m'
  })
  const preMarketPrice = finiteOrNull(meta.preMarketPrice)
  const postMarketPrice = finiteOrNull(meta.postMarketPrice)
  const overnightPrice = finiteOrNull(meta.overnightMarketPrice ?? meta.overnightPrice)
  const rawMarketState = String(meta.marketState ?? '').toUpperCase()
  const canonicalFromClock = computeExchangeMarketSession({
    symbol,
    now,
    providerMarketState: rawMarketState || null
  })

  if (overnightPrice !== null && (rawMarketState === 'OVERNIGHT' || rawMarketState === 'POSTPOST' || canonicalFromClock === 'OVERNIGHT')) {
    return {
      sessionState: 'OVERNIGHT',
      canonicalState: 'OVERNIGHT',
      activePrice: overnightPrice,
      overnightPrice,
      preMarketPrice,
      postMarketPrice,
      regularMarketPrice,
      previousClose,
      degradedFromOvernight: false
    }
  }
  if (preMarketPrice !== null && (rawMarketState === 'PRE' || rawMarketState === 'PREPRE' || canonicalFromClock === 'PRE_MARKET')) {
    return {
      sessionState: 'PRE',
      canonicalState: 'PRE_MARKET',
      activePrice: preMarketPrice,
      overnightPrice,
      preMarketPrice,
      postMarketPrice,
      regularMarketPrice,
      previousClose,
      degradedFromOvernight: overnightPrice === null
    }
  }
  if (postMarketPrice !== null && (rawMarketState === 'POST' || rawMarketState === 'POSTPOST' || canonicalFromClock === 'POST_MARKET')) {
    return {
      sessionState: 'POST',
      canonicalState: 'POST_MARKET',
      activePrice: postMarketPrice,
      overnightPrice,
      preMarketPrice,
      postMarketPrice,
      regularMarketPrice,
      previousClose,
      degradedFromOvernight: overnightPrice === null
    }
  }
  if (regularMarketPrice !== null && (rawMarketState === 'REGULAR' || canonicalFromClock === 'REGULAR')) {
    return {
      sessionState: 'REGULAR',
      canonicalState: 'REGULAR',
      activePrice: regularMarketPrice,
      overnightPrice,
      preMarketPrice,
      postMarketPrice,
      regularMarketPrice,
      previousClose,
      degradedFromOvernight: false
    }
  }

  // Fallback to latest available extended/regular price honestly tagged with real exchange clock state
  if (postMarketPrice !== null) {
    return {
      sessionState: 'POST',
      canonicalState: 'POST_MARKET',
      activePrice: postMarketPrice,
      overnightPrice,
      preMarketPrice,
      postMarketPrice,
      regularMarketPrice,
      previousClose,
      degradedFromOvernight: true
    }
  }
  if (preMarketPrice !== null) {
    return {
      sessionState: 'PRE',
      canonicalState: 'PRE_MARKET',
      activePrice: preMarketPrice,
      overnightPrice,
      preMarketPrice,
      postMarketPrice,
      regularMarketPrice,
      previousClose,
      degradedFromOvernight: true
    }
  }

  return {
    sessionState: mapCanonicalSessionToExtended(canonicalFromClock),
    canonicalState: canonicalFromClock,
    activePrice: regularMarketPrice,
    overnightPrice,
    preMarketPrice,
    postMarketPrice,
    regularMarketPrice,
    previousClose,
    degradedFromOvernight: true
  }
}

function inferMarketFromFundStockCode(code: string): Market {
  const clean = code.trim().toUpperCase()
  if (/^\d{6}$/.test(clean)) return 'CN_A'
  if (/^\d{4,5}$/.test(clean)) return 'HK'
  if (/^[A-Z]{1,5}(\.[A-Z])?$/.test(clean)) return 'US'
  return 'US'
}

/**
 * Pure parser for EastMoney F10 `FundArchivesDatas.aspx?type=jjcc` HTML tables
 * extracting multi-quarter top-10 and full semi-annual/annual stock holdings.
 * Round 6 Batch 6 Truthfulness:
 * `isFullHoldings` / `disclosureScope === 'full_portfolio'` is judged STRICTLY from the
 * actual report period type (Semi-Annual `中期`/`半年` H1 or Annual `年度` FY report — NEVER `holdings.length > 10`!).
 */
export function parseEastMoneyF10HoldingsHtml(
  fundCode: string,
  rawHtml: string,
  fetchedAt: string
): FundHoldingsReportSnapshot[] {
  let html = rawHtml
  const contentMatch = rawHtml.match(/content\s*:\s*"([\s\S]*?)"\s*,\s*arryear/i)
  if (contentMatch && contentMatch[1]) {
    html = contentMatch[1].replace(/\\"/g, '"').replace(/\\\//g, '/')
  }

  const reports: FundHoldingsReportSnapshot[] = []
  const boxBlocks = html.split(/(?=<div[^>]*class=["'][^"']*box[^"']*["'])/i)

  for (const box of boxBlocks) {
    const titleMatch = box.match(/(20\d{2})\s*年\s*(?:([1-4])\s*季度|(中期|半年|年度))/i)
    if (!titleMatch) continue

    const year = titleMatch[1]
    const quarterDigit = titleMatch[2]
    const periodKind = titleMatch[3]

    // Extract optional explicit disclosure date if embedded (e.g., "截止至：2026-06-30")
    const disclosedMatch = box.match(/截止至[：:]\s*(20\d{2}-\d{2}-\d{2})/)

    let reportDate: string
    let quarterLabel: string
    let reportPeriod: string
    let isFullPeriodHeading = false

    if (quarterDigit) {
      const q = Number.parseInt(quarterDigit, 10)
      const mmdd = q === 1 ? '03-31' : q === 2 ? '06-30' : q === 3 ? '09-30' : '12-31'
      reportDate = `${year}-${mmdd}`
      quarterLabel = `${year}Q${q}`
      reportPeriod = `${year}Q${q}`
      // Check explicit full-report keyword inside the same heading line (e.g. "2025年4季度(年度报告全部持仓)")
      const headerSnippet = box.slice(0, 260)
      isFullPeriodHeading = /中期报告|半年报|年度报告|年报|全部持仓/.test(headerSnippet)
    } else if (periodKind === '中期' || periodKind === '半年') {
      reportDate = `${year}-06-30`
      quarterLabel = `${year}H1`
      reportPeriod = `${year}H1`
      isFullPeriodHeading = true
    } else {
      reportDate = `${year}-12-31`
      quarterLabel = `${year}FY`
      reportPeriod = `${year}FY`
      isFullPeriodHeading = true
    }

    const rowMatches = box.match(/<tr\b[^>]*>[\s\S]*?<\/tr>/gi) ?? []
    const holdings: FundHoldingsReportSnapshot['holdings'] = []
    const seenSymbols = new Set<string>()

    for (const tr of rowMatches) {
      if (/<th\b/i.test(tr)) continue
      const tdMatches = tr.match(/<td\b[^>]*>([\s\S]*?)<\/td>/gi) ?? []
      if (tdMatches.length < 4) continue
      const cells = tdMatches.map((td) =>
        td
          .replace(/<[^>]+>/g, ' ')
          .replace(/&nbsp;/gi, ' ')
          .replace(/\s+/g, ' ')
          .trim()
      )

      const rank = Number.parseInt(cells[0], 10)
      const symbol = cells[1]?.trim().toUpperCase()
      const name = cells[2]?.trim()
      const pctCell = cells.find((c) => /^\d+(?:\.\d+)?%$/.test(c))
      if (!Number.isFinite(rank) || !symbol || !pctCell) continue

      const pct = Number.parseFloat(pctCell.replace('%', ''))
      if (!Number.isFinite(pct) || pct <= 0) continue
      const weightBps = Math.round(pct * 100)
      if (seenSymbols.has(symbol)) continue
      seenSymbols.add(symbol)

      holdings.push({
        rank,
        underlyingSymbol: symbol,
        underlyingName: name || symbol,
        weightBps,
        market: inferMarketFromFundStockCode(symbol)
      })
    }

    if (holdings.length === 0) continue

    // Strictly determine `isFullHoldings` from report period type (NEVER `holdings.length > 10`!)
    const isFullHoldings = isFullPeriodHeading
    const disclosureScope: 'top10' | 'full_portfolio' = isFullHoldings ? 'full_portfolio' : 'top10'
    const totalDisclosedWeightBps = Math.min(
      10_000,
      holdings.reduce((acc, h) => acc + h.weightBps, 0)
    )

    reports.push({
      fundCode: fundCode.trim().toUpperCase(),
      reportDate,
      reportPeriod,
      quarterLabel,
      disclosureScope,
      isFullHoldings,
      totalDisclosedWeightBps,
      officialNav: null,
      previousOfficialNav: null,
      disclosedAt: disclosedMatch?.[1] ?? reportDate,
      fetchedAt,
      holdings: holdings.sort((a, b) => a.rank - b.rank),
      credibility: createCredibilityMetadata({
        source: 'eastmoney_f10_disclosure',
        sourceUrl: `https://fundf10.eastmoney.com/ccmx_${encodeURIComponent(fundCode.trim())}.html`,
        fetchedAt,
        observedAt: fetchedAt,
        effectiveDate: reportDate,
        dataQuality: 'CONFIRMED',
        coverageBps: totalDisclosedWeightBps,
        methodology: isFullHoldings ? 'f10-full-portfolio-report' : 'f10-quarterly-top10'
      })
    })
  }

  return reports.sort((a, b) => b.reportDate.localeCompare(a.reportDate))
}

function resolveMatrixWindowYears(window: MonthlyMatrixWindow): number | null {
  switch (window) {
    case '5Y':
      return 5
    case '10Y':
      return 10
    case '20Y':
      return 20
    case 'ALL':
    default:
      return null
  }
}

export class Round5MarketFeedService {
  private readonly quoteFetch: PolicyFetchFn
  private readonly intelFetch: PolicyFetchFn
  private readonly nowProvider: () => Date
  private readonly timeoutMs: number
  private getMarketDataSourcePreference: () => MarketDataSourcePreference
  private lastKnownFearGreed: FearGreedTrendResult | null = null

  constructor(options: Round5MarketFeedServiceOptions = {}) {
    this.quoteFetch = createPolicyScopedFetch('MarketQuotePolicy', options.quoteFetchFn)
    this.intelFetch = createPolicyScopedFetch('MarketIntelPolicy', options.intelFetchFn)
    this.nowProvider = options.nowProvider ?? (() => new Date())
    this.timeoutMs = Math.max(1_000, Math.min(30_000, options.timeoutMs ?? 10_000))
    this.getMarketDataSourcePreference = options.getMarketDataSourcePreference ?? (() => 'auto')
  }

  public setMarketDataSourcePreferenceProvider(getter: () => MarketDataSourcePreference): void {
    this.getMarketDataSourcePreference = getter
  }

  public getActiveMarketDataSourcePreference(): MarketDataSourcePreference {
    try {
      return this.getMarketDataSourcePreference()
    } catch {
      return 'auto'
    }
  }

  private async fetchWithPolicy(
    policy: 'quote' | 'intel',
    url: string,
    accept: string,
    signal?: AbortSignal,
    extraHeaders?: Record<string, string>
  ): Promise<Response> {
    const controller = new AbortController()
    const onAbort = (): void => controller.abort()
    signal?.addEventListener('abort', onAbort, { once: true })
    const timer = setTimeout(() => controller.abort(), this.timeoutMs)
    try {
      const fn = policy === 'quote' ? this.quoteFetch : this.intelFetch
      return await fn(url, {
        method: 'GET',
        headers: {
          Accept: accept,
          'User-Agent': APP_USER_AGENT,
          ...extraHeaders
        },
        signal: controller.signal
      })
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
  }

  /**
   * 1. Pro P1 US Overnight & Extended-Hours Quotes (`MarketQuotePolicy`).
   * Degrades honestly to extended/regular session with real exchange clock state;
   * network failures ALWAYS return `sessionState: 'UNKNOWN'` (NEVER `'CLOSED'`!).
   */
  public async fetchOvernightQuotes(
    symbols: readonly string[],
    options?: { signal?: AbortSignal }
  ): Promise<OvernightQuotesBundle> {
    const now = this.nowProvider()
    const fetchedAt = now.toISOString()
    const cleanSyms = Array.from(
      new Set(symbols.map((s) => s.trim().toUpperCase()).filter(Boolean))
    ).slice(0, 30)

    const quotes: OvernightQuoteItem[] = new Array(cleanSyms.length)
    let cursor = 0
    const workerCount = Math.min(6, Math.max(1, cleanSyms.length))

    const workers = Array.from({ length: workerCount }, async () => {
      while (cursor < cleanSyms.length) {
        const idx = cursor
        cursor += 1
        const sym = cleanSyms[idx]
        const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeYahooChartSymbolOnce(sym)}?interval=1m&range=1d&includePrePost=true`
        try {
          const res = await this.fetchWithPolicy('quote', url, 'application/json', options?.signal)
          if (!res.ok) throw new Error(`Yahoo chart HTTP ${res.status}`)
          const json = (await res.json()) as {
            chart?: {
              result?: Array<{
                meta?: Record<string, unknown>
                timestamp?: Array<number | null>
                indicators?: { quote?: Array<{ close?: Array<number | null> }> }
              }>
            }
          }
          const result = json.chart?.result?.[0]
          const meta = result?.meta
          if (!meta) throw new Error('Empty chart metadata')

          const parsed = detectSessionFromYahooMeta(
            sym,
            meta,
            result?.timestamp,
            result?.indicators?.quote?.[0]?.close,
            now
          )
          const { changeBps } = computeSafeChangeMetrics(parsed.activePrice, parsed.previousClose)

          const marketTimeSec = finiteOrNull(meta.regularMarketTime)
          const observedAt = marketTimeSec ? new Date(marketTimeSec * 1000).toISOString() : fetchedAt

          quotes[idx] = {
            symbol: sym,
            currency: String(meta.currency ?? 'USD'),
            sessionState: parsed.sessionState,
            regularMarketPrice: parsed.regularMarketPrice,
            previousClose: parsed.previousClose,
            preMarketPrice: parsed.preMarketPrice,
            postMarketPrice: parsed.postMarketPrice,
            overnightPrice: parsed.overnightPrice,
            activeReferencePrice: parsed.activePrice,
            activeChangeBps: changeBps,
            degradedFromOvernight: parsed.degradedFromOvernight,
            degradedReasonZh: parsed.degradedFromOvernight
              ? `夜盘实时源暂不可用，已诚实降级为 ${parsed.sessionState} 时段参考价`
              : null,
            degradedReasonEn: parsed.degradedFromOvernight
              ? `Overnight feed unavailable; honestly degraded to ${parsed.sessionState} session quote`
              : null,
            observedAt,
            credibility:
              parsed.activePrice !== null
                ? createCredibilityMetadata({
                    source: 'yahoo_v8_extended',
                    sourceUrl: url,
                    fetchedAt,
                    observedAt,
                    dataQuality: parsed.sessionState === 'CLOSED' ? 'DELAYED' : 'REALTIME_ESTIMATE',
                    methodology: `yahoo-session-${parsed.sessionState.toLowerCase()}`
                  })
                : createUnavailableCredibility({
                    source: 'yahoo_v8_extended',
                    sourceUrl: url,
                    fetchedAt,
                    reasonCode: 'MISSING_PRICE',
                    reasonZh: `未获取到 ${sym} 有效行情报价`,
                    reasonEn: `No valid quote price returned for ${sym}`
                  })
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          quotes[idx] = {
            symbol: sym,
            currency: 'USD',
            sessionState: 'UNKNOWN',
            regularMarketPrice: null,
            previousClose: null,
            preMarketPrice: null,
            postMarketPrice: null,
            overnightPrice: null,
            activeReferencePrice: null,
            activeChangeBps: null,
            degradedFromOvernight: true,
            degradedReasonZh: `扩展与夜盘行情接口暂不可用（${msg}）`,
            degradedReasonEn: `Extended/overnight quote endpoint unavailable (${msg})`,
            observedAt: null,
            credibility: createUnavailableCredibility({
              source: 'yahoo_v8_extended',
              sourceUrl: url,
              fetchedAt,
              reasonCode: 'QUOTE_UNAVAILABLE',
              reasonZh: `行情请求失败（${msg}）`,
              reasonEn: `Quote fetch failed (${msg})`
            })
          }
        }
      }
    })
    await Promise.all(workers)

    let validChangeSum = 0
    let validChangeCount = 0
    for (const q of quotes) {
      if (q.activeChangeBps !== null) {
        validChangeSum += q.activeChangeBps
        validChangeCount += 1
      }
    }

    const available = quotes.filter((q) => q.credibility.dataQuality !== 'UNAVAILABLE')
    return {
      quotes,
      qdiiOvernightReferenceBps: validChangeCount > 0 ? Math.round(validChangeSum / validChangeCount) : null,
      fetchedAt,
      credibility:
        available.length === 0
          ? createUnavailableCredibility({
              source: 'yahoo_v8_extended',
              fetchedAt,
              reasonCode: 'ALL_OVERNIGHT_QUOTES_UNAVAILABLE',
              reasonZh: '所有扩展时段与夜盘行情请求均失败',
              reasonEn: 'All extended-hours and overnight quote requests failed'
            })
          : createCredibilityMetadata({
              source: 'yahoo_v8_extended',
              fetchedAt,
              observedAt: fetchedAt,
              dataQuality: available.length === quotes.length ? 'REALTIME_ESTIMATE' : 'PARTIAL',
              methodology: 'us-extended-overnight-v1'
            })
    }
  }

  /**
   * 2. Unified CNN Fear & Greed (Current Score + 7 Sub-Indicators + 1Y Continuous History) (`MarketIntelPolicy`).
   * Uses realistic browser UA + Referer, standardizes dates to `America/New_York`, 1-decimal precision,
   * caches last-known-real snapshot in memory for transient outages, and NEVER fabricates +/- offsets!
   */
  public async fetchFearGreedTrend(options?: {
    lookbackDays?: number
    realMarketBarsFallback?: ReadonlyArray<{ date: string; spxClose: number; vixClose?: number | null }>
    signal?: AbortSignal
  }): Promise<FearGreedTrendResult> {
    const now = this.nowProvider()
    const fetchedAt = now.toISOString()
    const lookbackDays = Math.max(30, Math.min(400, Math.trunc(options?.lookbackDays ?? 365)))
    const startMs = now.getTime() - lookbackDays * 86_400_000
    const startDate = formatEpochMsToNewYorkDate(startMs)
    const cnnUrl = `https://production.dataviz.cnn.io/index/fearandgreed/graphdata/${startDate}`

    try {
      const res = await this.fetchWithPolicy(
        'intel',
        cnnUrl,
        'application/json',
        options?.signal,
        {
          'User-Agent': CNN_CHROME_USER_AGENT,
          Referer: CNN_FEAR_GREED_REFERER
        }
      )
      if (!res.ok) throw new Error(`CNN F&G HTTP ${res.status}`)
      const json = (await res.json()) as Record<string, unknown> & {
        fear_and_greed?: {
          score?: number
          previous_close?: number
          previous_1_week?: number
          previous_1_month?: number
          previous_1_year?: number
          timestamp?: string | number
        }
        fear_and_greed_historical?: {
          data?: Array<{ x?: number; y?: number; rating?: string }>
        }
      }

      const byDate = new Map<string, FearGreedHistoryPoint>()
      for (const row of json.fear_and_greed_historical?.data ?? []) {
        const ts = finiteOrNull(row.x)
        const y = finiteOrNull(row.y)
        if (ts === null || y === null || y < 0 || y > 100) continue
        const ms = ts > 1e11 ? ts : ts * 1000
        const date = formatEpochMsToNewYorkDate(ms)
        const score = Math.round(y * 10) / 10
        byDate.set(date, {
          date,
          score,
          zone: classifyFearGreedZone(score),
          ratingLabel: String(row.rating ?? classifyFearGreedZone(score))
        })
      }

      const points = Array.from(byDate.values()).sort((a, b) => a.date.localeCompare(b.date))
      const latestPt = points[points.length - 1] ?? null
      const currentScore =
        finiteOrNull(json.fear_and_greed?.score) !== null
          ? round1(finiteOrNull(json.fear_and_greed?.score))
          : latestPt?.score ?? null

      if (currentScore === null && points.length === 0) {
        throw new Error('CNN response contained zero historical points')
      }

      // Extract all 7 CNN sub-indicators when present in the unified payload
      const subIndicators: FearGreedSubIndicator[] = []
      for (const spec of CNN_SUB_INDICATOR_SPECS) {
        const rawSub = json[spec.key] as
          | { score?: number; rating?: string; timestamp?: number | string }
          | undefined
        if (!rawSub || typeof rawSub !== 'object') continue
        const subScore = round1(finiteOrNull(rawSub.score))
        let tsIso: string | null = null
        if (typeof rawSub.timestamp === 'number' && Number.isFinite(rawSub.timestamp)) {
          const ms = rawSub.timestamp > 1e11 ? rawSub.timestamp : rawSub.timestamp * 1000
          tsIso = new Date(ms).toISOString()
        } else if (typeof rawSub.timestamp === 'string' && rawSub.timestamp.trim().length > 0) {
          tsIso = rawSub.timestamp.trim()
        }
        subIndicators.push({
          id: spec.id,
          nameZh: spec.nameZh,
          nameEn: spec.nameEn,
          score: subScore,
          zone: subScore !== null ? classifyFearGreedZone(subScore) : null,
          ratingLabel: typeof rawSub.rating === 'string' ? rawSub.rating : subScore !== null ? classifyFearGreedZone(subScore) : null,
          timestampIso: tsIso
        })
      }

      const findOnOrBefore = (daysAgo: number): number | null => {
        if (points.length === 0) return null
        const targetIso = formatEpochMsToNewYorkDate(now.getTime() - daysAgo * 86_400_000)
        for (let i = points.length - 1; i >= 0; i -= 1) {
          if (points[i].date <= targetIso) return points[i].score
        }
        return null
      }

      const liveResult: FearGreedTrendResult = {
        currentScore,
        currentZone: currentScore !== null ? classifyFearGreedZone(currentScore) : null,
        oneDayAgoScore: round1(finiteOrNull(json.fear_and_greed?.previous_close)) ?? findOnOrBefore(1),
        oneWeekAgoScore: round1(finiteOrNull(json.fear_and_greed?.previous_1_week)) ?? findOnOrBefore(7),
        oneMonthAgoScore: round1(finiteOrNull(json.fear_and_greed?.previous_1_month)) ?? findOnOrBefore(30),
        oneYearAgoScore: round1(finiteOrNull(json.fear_and_greed?.previous_1_year)) ?? findOnOrBefore(365),
        subIndicators,
        points,
        sourceKind: 'cnn_historical',
        isCachedFallback: false,
        cachedFromFetchedAt: null,
        fetchedAt,
        credibility: createCredibilityMetadata({
          source: 'cnn_fear_and_greed',
          sourceUrl: cnnUrl,
          fetchedAt,
          observedAt: latestPt ? `${latestPt.date}T21:00:00Z` : fetchedAt,
          dataQuality: 'CONFIRMED',
          methodology: 'cnn-fear-greed-unified-1y'
        })
      }
      this.lastKnownFearGreed = liveResult
      return liveResult
    } catch {
      // Return last-known-real CNN snapshot with explicit CACHED marker on transient outage
      if (this.lastKnownFearGreed) {
        const cached = this.lastKnownFearGreed
        return {
          ...cached,
          sourceKind: 'cached_last_known',
          isCachedFallback: true,
          cachedFromFetchedAt: cached.fetchedAt,
          fetchedAt,
          credibility: createCredibilityMetadata({
            source: 'cnn_fear_and_greed',
            sourceUrl: cnnUrl,
            fetchedAt,
            observedAt: cached.credibility.observedAt ?? cached.fetchedAt,
            dataQuality: 'CACHED',
            methodology: 'cnn-fear-greed-cached-last-known'
          })
        }
      }

      // Optional honest real-bars proxy ONLY when caller provides real historical market bars (never +/- fake offsets!)
      const bars = (options?.realMarketBarsFallback ?? [])
        .filter((b) => Number.isFinite(b.spxClose) && b.spxClose > 0)
        .sort((a, b) => a.date.localeCompare(b.date))

      if (bars.length >= 21) {
        const proxyPoints: FearGreedHistoryPoint[] = []
        for (let i = 20; i < bars.length; i += 1) {
          const slice = bars.slice(i - 20, i + 1)
          const ma20 = slice.reduce((acc, b) => acc + b.spxClose, 0) / slice.length
          const momPct = ((bars[i].spxClose - ma20) / ma20) * 100
          let score = Math.max(0, Math.min(100, 50 + momPct * 8))
          const vix = bars[i].vixClose
          if (typeof vix === 'number' && Number.isFinite(vix) && vix > 0) {
            const vixScore = Math.max(0, Math.min(100, 100 - (vix - 10) * 2.5))
            score = score * 0.5 + vixScore * 0.5
          }
          const rounded = Math.round(score * 10) / 10
          const zone = classifyFearGreedZone(rounded)
          proxyPoints.push({ date: bars[i].date, score: rounded, zone, ratingLabel: zone })
        }

        const last = proxyPoints[proxyPoints.length - 1]
        return {
          currentScore: last.score,
          currentZone: last.zone,
          oneDayAgoScore: proxyPoints.length >= 2 ? proxyPoints[proxyPoints.length - 2].score : null,
          oneWeekAgoScore: proxyPoints.length >= 6 ? proxyPoints[proxyPoints.length - 6].score : null,
          oneMonthAgoScore: proxyPoints.length >= 22 ? proxyPoints[proxyPoints.length - 22].score : null,
          oneYearAgoScore: proxyPoints.length >= 240 ? proxyPoints[0].score : null,
          subIndicators: [],
          points: proxyPoints,
          sourceKind: 'real_market_bars_proxy',
          isCachedFallback: false,
          cachedFromFetchedAt: null,
          fetchedAt,
          credibility: createCredibilityMetadata({
            source: 'real_market_bars_sentiment_proxy',
            fetchedAt,
            observedAt: `${last.date}T21:00:00Z`,
            dataQuality: 'REALTIME_ESTIMATE',
            methodology: 'real-bars-20d-momentum-and-vix-proxy'
          })
        }
      }

      return {
        currentScore: null,
        currentZone: null,
        oneDayAgoScore: null,
        oneWeekAgoScore: null,
        oneMonthAgoScore: null,
        oneYearAgoScore: null,
        subIndicators: [],
        points: [],
        sourceKind: 'unavailable',
        isCachedFallback: false,
        cachedFromFetchedAt: null,
        fetchedAt,
        credibility: createUnavailableCredibility({
          source: 'cnn_fear_and_greed',
          sourceUrl: cnnUrl,
          fetchedAt,
          reasonCode: 'CNN_FEAR_GREED_UNAVAILABLE',
          reasonZh: 'CNN 恐惧与贪婪历史曲线暂不可达，且无真实历史行情可计算代理值（不生成虚假偏移曲线）',
          reasonEn: 'CNN Fear & Greed 1Y history unavailable and no real bars provided (zero synthetic offset history)'
        })
      }
    }
  }

  /**
   * 3. Monthly Returns Matrix (`^NDX`, `^GSPC`, `QQQ`, `^XNDX`) with true `5Y | 10Y | 20Y | ALL` window slicing.
   * - Defaults to `^NDX` (complete multi-decade history on Yahoo Finance).
   * - Supports `QQQ` via Yahoo `adjclose` explicitly tagged `ETF_ADJUSTED_TOTAL_RETURN` (NEVER relabeled as `^XNDX`!).
   * - Returns honest insufficient-data notice for `^XNDX` when < 2 valid bars exist (R6-05).
   * - Uses explicit `range=5y|10y|20y` or `period1=473385600&period2=<nowSec>` on `ALL` (NEVER `range=max` which Yahoo silently downgrades to 3-month quarterly bars!), preserves blank gaps (R6-06), and recomputes all stats on selected window (R6-07).
   */
  public async fetchXndxMatrix(options?: {
    primarySymbol?: MonthlyMatrixBenchmarkSymbol
    window?: MonthlyMatrixWindow
    includeComparisons?: boolean
    signal?: AbortSignal
  }): Promise<XndxMatrixBundle> {
    const now = this.nowProvider()
    const fetchedAt = now.toISOString()
    const currentYm = fetchedAt.slice(0, 7)
    const primarySymbol: MonthlyMatrixBenchmarkSymbol = options?.primarySymbol ?? '^NDX'
    const window: MonthlyMatrixWindow = options?.window ?? 'ALL'
    const windowYears = resolveMatrixWindowYears(window)
    const nowEpochSec = Math.floor(now.getTime() / 1000)
    const rangeQueryParam =
      window === '5Y'
        ? 'range=5y'
        : window === '10Y'
          ? 'range=10y'
          : window === '20Y'
            ? 'range=20y'
            : `period1=473385600&period2=${nowEpochSec}`

    const fetchSingleMatrix = async (sym: MonthlyMatrixBenchmarkSymbol): Promise<XndxMatrixEntry> => {
      const methodology: IndexReturnMethodology =
        sym === '^XNDX'
          ? 'TOTAL_RETURN'
          : sym === 'QQQ'
            ? 'ETF_ADJUSTED_TOTAL_RETURN'
            : 'PRICE_RETURN'
      const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeYahooChartSymbolOnce(sym)}?interval=1mo&${rangeQueryParam}&includeAdjustedClose=true`
      try {
        const res = await this.fetchWithPolicy('quote', url, 'application/json', options?.signal)
        if (!res.ok) throw new Error(`Yahoo monthly chart HTTP ${res.status}`)
        const json = (await res.json()) as {
          chart?: {
            result?: Array<{
              timestamp?: number[]
              indicators?: {
                quote?: Array<{ close?: Array<number | null> }>
                adjclose?: Array<{ adjclose?: Array<number | null> }>
              }
            }>
          }
        }
        const result = json.chart?.result?.[0]
        const timestamps = result?.timestamp ?? []
        const rawCloses = result?.indicators?.quote?.[0]?.close ?? []
        const rawAdjCloses = result?.indicators?.adjclose?.[0]?.adjclose ?? []
        const preferAdj = sym === 'QQQ' && rawAdjCloses.length > 0

        const bars: MonthlyReturnBarInput[] = []
        for (let i = 0; i < timestamps.length; i += 1) {
          const c = preferAdj ? (rawAdjCloses[i] ?? rawCloses[i]) : rawCloses[i]
          if (typeof c !== 'number' || !Number.isFinite(c) || c <= 0) continue
          const barDate = new Date(timestamps[i] * 1000).toISOString().slice(0, 10)
          bars.push({ barDate, close: c })
        }

        if (bars.length < 2) {
          throw new Error(`Insufficient monthly bars for ${sym} (${bars.length} bar)`)
        }

        const matrix = computeMonthlyReturnsMatrix(bars, {
          currentYearMonth: currentYm,
          windowYears
        })

        if (matrix.totalMonthsWithData === 0) {
          throw new Error(`No consecutive monthly return pairs for ${sym}`)
        }

        return {
          symbol: sym,
          methodology,
          matrix,
          credibility: createCredibilityMetadata({
            source: 'yahoo_v8_monthly_chart',
            sourceUrl: url,
            fetchedAt,
            observedAt: fetchedAt,
            dataQuality: 'CONFIRMED',
            methodology:
              methodology === 'TOTAL_RETURN'
                ? 'xndx-total-return-monthly'
                : methodology === 'ETF_ADJUSTED_TOTAL_RETURN'
                  ? 'etf-adjclose-total-return-ref'
                  : 'index-price-return-monthly'
          })
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        return {
          symbol: sym,
          methodology,
          matrix: null,
          credibility: createUnavailableCredibility({
            source: 'yahoo_v8_monthly_chart',
            sourceUrl: url,
            fetchedAt,
            reasonCode: 'MATRIX_SERIES_UNAVAILABLE',
            reasonZh:
              sym === '^XNDX'
                ? `纳斯达克100全收益指数 (^XNDX) 历史样本不足或暂不可达，已拒绝用 ^NDX 或 QQQ 冒充（${msg}）`
                : `${sym} 月度历史序列暂不可达或样本不足（${msg}）`,
            reasonEn:
              sym === '^XNDX'
                ? `Nasdaq-100 Total Return (^XNDX) has insufficient history or is unavailable; refusing to substitute ^NDX/QQQ (${msg})`
                : `Monthly history unavailable or insufficient for ${sym} (${msg})`
          })
        }
      }
    }

    const compSymbols: MonthlyMatrixBenchmarkSymbol[] =
      options?.includeComparisons !== false
        ? (['^NDX', '^GSPC', 'QQQ', '^XNDX'] as const).filter((s) => s !== primarySymbol)
        : []

    const [primary, ...comparisons] = await Promise.all([
      fetchSingleMatrix(primarySymbol),
      ...compSymbols.map((cs) => fetchSingleMatrix(cs))
    ])

    return {
      primarySymbol,
      window,
      primary,
      comparisons,
      fetchedAt
    }
  }

  /**
   * 4. 3-Mode US Market Heatmap (`MarketQuotePolicy`, Round 6 + Round 7):
   * - Expands default universe to 30 flagship US equities & ETFs.
   * - Fetches real-time price, `% change`, AND real `marketCapUsd` from Tencent `qt.gtimg.cn` US batch quotes
   *   (`fields[45]` / `fields[44]` in 亿 USD * `1e8`) + Yahoo v7/v8 fallback (honoring `marketDataSourcePreference`).
   * - Supports 3 area weighting modes: `'change_abs' | 'market_cap' | 'my_holdings'`.
   *   - `'change_abs'`: weights tile area by `Math.max(0.35, Math.abs(changePct))`
   *   - `'market_cap'`: weights tile area by USD market cap (equities) or ETF AUM (ETFs)
   *   - `'my_holdings'`: weights tile area by `holdingWeightsBySymbol[symbol]`
   * - Cap/AUM failure NEVER wipes out daily `%` quotes!
   */
  public async fetchHeatmapWithMarketCap(options?: {
    width?: number
    height?: number
    areaMode?: HeatmapAreaMode
    holdingWeightsBySymbol?: Record<string, number>
    symbols?: ReadonlyArray<{
      symbol: string
      name: string
      groupId: string
      groupLabel: string
      instrumentKind: 'equity' | 'etf'
    }>
    signal?: AbortSignal
  }): Promise<HeatmapWithMarketCapResult> {
    const fetchedAt = this.nowProvider().toISOString()
    const areaMode: HeatmapAreaMode = options?.areaMode ?? 'market_cap'
    const universe = options?.symbols && options.symbols.length > 0 ? options.symbols : DEFAULT_HEATMAP_UNIVERSE
    const width = Math.max(200, Math.trunc(options?.width ?? 1000))
    const height = Math.max(150, Math.trunc(options?.height ?? 600))
    const cleanSymbols = Array.from(new Set(universe.map((u) => u.symbol.trim().toUpperCase())))
    const pref = this.getActiveMarketDataSourcePreference()

    const dailyQuoteMap = new Map<
      string,
      { price: number | null; changeBps: number; marketCapUsd: number | null; source: string }
    >()
    const weightQuoteMap = new Map<string, Record<string, unknown>>()

    const fetchTencentBatch = async (targetSymbols: readonly string[]): Promise<void> => {
      const chunkSize = 35
      for (let i = 0; i < targetSymbols.length; i += chunkSize) {
        const chunk = targetSymbols.slice(i, i + chunkSize)
        // Live verified: Tencent accepts dotted US tickers directly (`usBRK.B`)!
        const qList = chunk.map((sym) => `us${sym}`).join(',')
        const url = `https://qt.gtimg.cn/q=${encodeURIComponent(qList)}`
        try {
          const res = await this.fetchWithPolicy('quote', url, 'text/plain', options?.signal, {
            Referer: 'https://gu.qq.com/'
          })
          if (!res.ok) continue
          const parsed = parseTencentUsHeatmapBatch(await res.text())
          for (const [sym, q] of parsed.entries()) {
            if (!dailyQuoteMap.has(sym)) {
              dailyQuoteMap.set(sym, {
                price: q.price,
                changeBps: q.changeBps,
                marketCapUsd: q.marketCapUsd,
                source: 'tencent_qt'
              })
            } else {
              const existing = dailyQuoteMap.get(sym)!
              if (
                (existing.marketCapUsd === null || existing.marketCapUsd <= 0) &&
                q.marketCapUsd !== null &&
                q.marketCapUsd > 0
              ) {
                existing.marketCapUsd = q.marketCapUsd
              }
            }
          }
        } catch {
          // Safe fallback below
        }
      }
    }

    const symList = cleanSymbols.join(',')
    const yahooCapUrl = `https://query1.finance.yahoo.com/v7/finance/quote?symbols=${encodeURIComponent(symList)}`
    const fetchYahooV7 = async (): Promise<void> => {
      try {
        const res = await this.fetchWithPolicy('quote', yahooCapUrl, 'application/json', options?.signal)
        if (res.ok) {
          const json = (await res.json()) as { quoteResponse?: { result?: Array<Record<string, unknown>> } }
          for (const row of json.quoteResponse?.result ?? []) {
            const s = String(row.symbol ?? '').trim().toUpperCase()
            if (s) weightQuoteMap.set(s, row)
          }
        }
      } catch {
        // Cap failure MUST NEVER wipe out daily % quotes!
      }
    }

    if (pref === 'yahoo') {
      await fetchYahooV7()
      for (const [sym, row] of weightQuoteMap.entries()) {
        const pct = finiteOrNull(row.regularMarketChangePercent)
        const price = finiteOrNull(row.regularMarketPrice)
        const cap = finiteOrNull(row.marketCap)
        if (pct !== null) {
          dailyQuoteMap.set(sym, {
            price,
            changeBps: Math.round(pct * 100),
            marketCapUsd: cap !== null && cap > 0 ? cap : null,
            source: 'yahoo_v7_quote'
          })
        }
      }
      // Independently backfill missing/invalid marketCapUsd from Tencent even when Yahoo returned % change,
      // while preserving Yahoo's original price, changeBps, and `yahoo_v7_quote` source attribution!
      const missingForTencent = cleanSymbols.filter((s) => {
        const existing = dailyQuoteMap.get(s)
        return !existing || existing.marketCapUsd === null || existing.marketCapUsd <= 0
      })
      if (missingForTencent.length > 0) {
        await fetchTencentBatch(missingForTencent)
      }
    } else {
      await Promise.all([fetchTencentBatch(cleanSymbols), fetchYahooV7()])
      for (const [sym, row] of weightQuoteMap.entries()) {
        if (dailyQuoteMap.has(sym)) continue
        const pct = finiteOrNull(row.regularMarketChangePercent)
        const price = finiteOrNull(row.regularMarketPrice)
        const cap = finiteOrNull(row.marketCap)
        if (pct !== null) {
          dailyQuoteMap.set(sym, {
            price,
            changeBps: Math.round(pct * 100),
            marketCapUsd: cap !== null && cap > 0 ? cap : null,
            source: 'yahoo_v7_quote'
          })
        }
      }
    }

    // Selective safe Yahoo v8 chart fallback for symbols still missing daily % (bounded <= 12, concurrency 4)
    const missingDaily = cleanSymbols.filter((s) => !dailyQuoteMap.has(s)).slice(0, 12)
    if (missingDaily.length > 0) {
      let cur = 0
      const fbWorkers = Array.from({ length: Math.min(4, missingDaily.length) }, async () => {
        while (cur < missingDaily.length) {
          const sym = missingDaily[cur]
          cur += 1
          const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeYahooChartSymbolOnce(sym.replace(/\./g, '-'))}?interval=1d&range=5d`
          try {
            const res = await this.fetchWithPolicy('quote', url, 'application/json', options?.signal)
            if (!res.ok) continue
            const json = (await res.json()) as {
              chart?: {
                result?: Array<{
                  meta?: Record<string, unknown>
                  timestamp?: Array<number | null>
                  indicators?: { quote?: Array<{ close?: Array<number | null> }> }
                }>
              }
            }
            const r0 = json.chart?.result?.[0]
            if (!r0?.meta) continue
            const price = finiteOrNull(r0.meta.regularMarketPrice)
            const prevClose = resolveYahooSafePreviousClose({
              meta: r0.meta,
              timestamps: r0.timestamp,
              closes: r0.indicators?.quote?.[0]?.close,
              range: '5d',
              interval: '1d'
            })
            const { changeBps } = computeSafeChangeMetrics(price, prevClose)
            if (changeBps !== null) {
              dailyQuoteMap.set(sym, { price, changeBps, marketCapUsd: null, source: 'yahoo_v8_chart' })
            }
          } catch {
            // Continue with remaining symbols
          }
        }
      })
      await Promise.all(fbWorkers)
    }

    const normalizedHoldingsMap = new Map<string, number>()
    if (options?.holdingWeightsBySymbol) {
      for (const [k, v] of Object.entries(options.holdingWeightsBySymbol)) {
        if (typeof v === 'number' && Number.isFinite(v) && v > 0) {
          normalizedHoldingsMap.set(k.trim().toUpperCase(), v)
        }
      }
    }

    const items: HeatmapInstrumentEnrichment[] = []
    let quotedCount = 0
    let weightedCount = 0

    for (const u of universe) {
      const sym = u.symbol.trim().toUpperCase()
      const capRow = weightQuoteMap.get(sym)
      const daily = dailyQuoteMap.get(sym)

      // Strictly keep USD area weights separate from daily change bps (R6-09!)
      // Equity marketCap: prefer Yahoo v7 -> Tencent live `fields[45]` (`marketCapUsd`)
      const yahooMarketCap = u.instrumentKind === 'equity' ? finiteOrNull(capRow?.marketCap) : null
      const tencentMarketCap = u.instrumentKind === 'equity' ? (daily?.marketCapUsd ?? null) : null
      const rawMarketCap = yahooMarketCap !== null && yahooMarketCap > 0 ? yahooMarketCap : tencentMarketCap
      const marketCap = rawMarketCap !== null && rawMarketCap > 0 ? rawMarketCap : null
      const rawEtfAum =
        u.instrumentKind === 'etf'
          ? finiteOrNull(capRow?.totalAssets ?? capRow?.netAssets ?? capRow?.marketCap)
          : null
      const etfAum = rawEtfAum !== null && rawEtfAum > 0 ? rawEtfAum : null
      const changeBps = daily?.changeBps ?? null
      const price = daily?.price ?? finiteOrNull(capRow?.regularMarketPrice) ?? null
      const aumAsOfDate = etfAum !== null ? fetchedAt.slice(0, 10) : null

      if (changeBps !== null) quotedCount += 1

      items.push({
        symbol: sym,
        name: u.name,
        groupId: u.groupId,
        groupLabel: u.groupLabel,
        instrumentKind: u.instrumentKind,
        marketCapUsd: marketCap,
        etfAumUsd: etfAum,
        aumAsOfDate,
        changeBps,
        price,
        quoteSource: daily?.source ?? (capRow ? 'yahoo_v7_quote' : 'unavailable'),
        dataQuality:
          (marketCap !== null || etfAum !== null) && changeBps !== null
            ? 'CONFIRMED'
            : changeBps !== null || marketCap !== null || etfAum !== null
              ? 'PARTIAL'
              : 'UNAVAILABLE'
      })
    }

    const resolveTileWeight = (it: HeatmapInstrumentEnrichment): number | null => {
      if (areaMode === 'change_abs') {
        if (it.changeBps === null) return null
        return Math.max(0.35, Math.abs(it.changeBps) / 100)
      }
      if (areaMode === 'my_holdings') {
        const w = normalizedHoldingsMap.get(it.symbol)
        return typeof w === 'number' && w > 0 ? w : null
      }
      return it.instrumentKind === 'etf' ? it.etfAumUsd : it.marketCapUsd
    }

    const treemapInputs = items.map((it) => {
      const weight = resolveTileWeight(it)
      if (weight !== null && weight > 0) weightedCount += 1
      return {
        id: it.symbol,
        label: it.symbol,
        secondaryLabel: it.name,
        groupId: it.groupId,
        groupLabel: it.groupLabel,
        weight,
        changeBps: it.changeBps,
        meta: it
      }
    })

    const layout = computeGroupedSquarifiedTreemap(
      treemapInputs,
      { x: 0, y: 0, width, height },
      { groupHeaderHeight: 20, tilePadding: 1, missingWeightBehavior: 'equal_floor' }
    )

    const isEqualWeightFallback = layout.usedFallbackWeights || weightedCount === 0
    const anyRealData = quotedCount > 0 || weightedCount > 0

    return {
      areaMode,
      items,
      layout,
      isEqualWeightFallback,
      quotedCount,
      weightedCount,
      fetchedAt,
      credibility: anyRealData
        ? createCredibilityMetadata({
            source:
              weightedCount > 0 && quotedCount > 0
                ? 'tencent_qt+yahoo_v7_marketcap_aum'
                : quotedCount > 0
                  ? 'tencent_qt_daily_equal_weight'
                  : 'yahoo_v7_marketcap_aum',
            sourceUrl: yahooCapUrl,
            fetchedAt,
            observedAt: fetchedAt,
            dataQuality: isEqualWeightFallback || quotedCount < items.length ? 'PARTIAL' : 'CONFIRMED',
            currency: 'USD',
            methodology:
              areaMode === 'change_abs'
                ? 'treemap-abs-change-weight'
                : areaMode === 'my_holdings'
                  ? 'treemap-user-holdings-weight'
                  : isEqualWeightFallback
                    ? 'treemap-daily-quotes-equal-weight-fallback'
                    : 'treemap-marketcap-and-etf-aum'
          })
        : createUnavailableCredibility({
            source: 'tencent_qt+yahoo_v7_marketcap_aum',
            sourceUrl: yahooCapUrl,
            fetchedAt,
            reasonCode: 'HEATMAP_QUOTES_AND_CAP_UNAVAILABLE',
            reasonZh: '实时涨跌行情与市值接口均暂不可达，已降级为空态等权布局',
            reasonEn: 'Both daily quote and market-cap/AUM feeds unavailable; degraded to empty equal-weight layout'
          })
    }
  }

  /**
   * 5. Categorized Market Indices Directory + Shared Live Index Snapshot Map (`MarketQuotePolicy`).
   * - Honors `marketDataSourcePreference` (`auto | tencent | yahoo | eastmoney`) with seamless fallback
   *   between Yahoo ↔ Tencent (`qt.gtimg.cn`) ↔ EastMoney (`push2his`) so `000300.SS`, `^HSTECH`, `^HSI`,
   *   US/EU/UK/JP indices stay resilient even when one upstream is slow or blocked!
   * - Carries accurate `market` region tag (`^GDAXI` -> `'EU'`, `^FTSE` -> `'UK'`, NEVER `'US'`).
   */
  public async fetchCategorizedIndices(options?: {
    signal?: AbortSignal
  }): Promise<CategorizedIndicesBundle> {
    const now = this.nowProvider()
    const fetchedAt = now.toISOString()
    const pref = this.getActiveMarketDataSourcePreference()
    const categories: Record<MarketIndexDirectoryCategory, CategorizedMarketIndexRow[]> = {
      us_broad: [],
      us_sectors: [],
      index_futures: [],
      global: []
    }
    const snapshotsBySymbol: Record<string, UnifiedMarketQuoteSnapshot> = {}

    const rowsByIndex: Array<CategorizedMarketIndexRow | null> = new Array(
      CATEGORIZED_MARKET_INDEX_DIRECTORY.length
    ).fill(null)

    const buildRowFromNumbers = (
      spec: IndexDirectorySpec,
      params: {
        price: number
        previousClose: number | null
        fiftyTwoWeekHigh: number | null
        providerMarketState: string | null
        observedAt: string
        source: string
        sourceUrl: string
      }
    ): CategorizedMarketIndexRow => {
      const { changeBps } = computeSafeChangeMetrics(params.price, params.previousClose)
      const drawdownFrom52wPeakBps = computeDrawdownFromPeakBps(params.price, params.fiftyTwoWeekHigh)
      const marketState = computeExchangeMarketSession({
        symbol: spec.symbol,
        now,
        providerMarketState: params.providerMarketState
      })
      return {
        symbol: spec.symbol,
        nameZh: spec.nameZh,
        nameEn: spec.nameEn,
        category: spec.category,
        market: spec.market,
        currency: spec.currency,
        isReferenceFuturesOnly: spec.isReferenceFuturesOnly,
        price: params.price,
        previousClose: params.previousClose,
        changeBps,
        fiftyTwoWeekHigh: params.fiftyTwoWeekHigh,
        drawdownFrom52wPeakBps,
        marketState,
        observedAt: params.observedAt,
        source: params.source,
        credibility: createCredibilityMetadata({
          source: params.source,
          sourceUrl: params.sourceUrl,
          fetchedAt,
          observedAt: params.observedAt,
          dataQuality: 'DELAYED',
          currency: spec.currency,
          methodology: spec.isReferenceFuturesOnly
            ? 'index-futures-reference-only'
            : 'spot-index-52w-drawdown'
        })
      }
    }

    const needsMoreData = (row: CategorizedMarketIndexRow | null): boolean =>
      row === null || row.price === null || row.changeBps === null

    const mergeIndexRow = (
      existing: CategorizedMarketIndexRow | null,
      incoming: CategorizedMarketIndexRow
    ): CategorizedMarketIndexRow => {
      if (!existing || existing.price === null) return incoming
      const mergedPrice = existing.price ?? incoming.price
      const mergedPrevClose = existing.previousClose ?? incoming.previousClose
      const mergedChangeBps = existing.changeBps ?? incoming.changeBps
      const merged52wHigh = existing.fiftyTwoWeekHigh ?? incoming.fiftyTwoWeekHigh
      const mergedDrawdown =
        existing.drawdownFrom52wPeakBps ?? computeDrawdownFromPeakBps(mergedPrice, merged52wHigh)
      const mergedSource =
        existing.changeBps === null && incoming.changeBps !== null && existing.source !== incoming.source
          ? `${existing.source}+${incoming.source}`
          : existing.source
      return {
        ...existing,
        price: mergedPrice,
        previousClose: mergedPrevClose,
        changeBps: mergedChangeBps,
        fiftyTwoWeekHigh: merged52wHigh,
        drawdownFrom52wPeakBps: mergedDrawdown,
        source: mergedSource
      }
    }

    const fetchTencentIndicesForMissing = async (): Promise<void> => {
      const targets: Array<{ idx: number; spec: IndexDirectorySpec; code: string }> = []
      for (let i = 0; i < CATEGORIZED_MARKET_INDEX_DIRECTORY.length; i += 1) {
        if (!needsMoreData(rowsByIndex[i])) continue
        const spec = CATEGORIZED_MARKET_INDEX_DIRECTORY[i]
        if (spec.tencentCode) {
          targets.push({ idx: i, spec, code: spec.tencentCode })
        }
      }
      if (targets.length === 0) return
      const qList = targets.map((t) => t.code).join(',')
      const url = `https://qt.gtimg.cn/q=${encodeURIComponent(qList)}`
      try {
        const res = await this.fetchWithPolicy('quote', url, 'text/plain', options?.signal, {
          Referer: 'https://gu.qq.com/'
        })
        if (!res.ok) return
        const parsed = parseTencentMultiMarketQuoteBatch(await res.text())
        for (const t of targets) {
          const entry = parsed.get(t.code.toLowerCase())
          if (!entry) continue
          const incoming = buildRowFromNumbers(t.spec, {
            price: entry.price,
            previousClose: entry.prevClose,
            fiftyTwoWeekHigh: entry.fiftyTwoWeekHigh,
            providerMarketState: null,
            observedAt: fetchedAt,
            source: 'tencent_qt_index',
            sourceUrl: url
          })
          rowsByIndex[t.idx] = mergeIndexRow(rowsByIndex[t.idx], incoming)
        }
      } catch {
        // Fallback to remaining sources
      }
    }

    const fetchYahooIndicesForMissing = async (): Promise<void> => {
      const missingIndices: number[] = []
      for (let i = 0; i < CATEGORIZED_MARKET_INDEX_DIRECTORY.length; i += 1) {
        if (!needsMoreData(rowsByIndex[i])) continue
        missingIndices.push(i)
      }
      if (missingIndices.length === 0) return

      let cursor = 0
      const workerCount = Math.min(6, missingIndices.length)
      const workers = Array.from({ length: workerCount }, async () => {
        while (cursor < missingIndices.length) {
          const idx = missingIndices[cursor]
          cursor += 1
          const spec = CATEGORIZED_MARKET_INDEX_DIRECTORY[idx]
          // Round 6.1 live fix: Yahoo Finance 404s on `^HSTECH` while `HSTECH.HK` serves live Hang Seng Tech quotes
          const yahooQuerySymbol = spec.symbol === '^HSTECH' ? 'HSTECH.HK' : spec.symbol
          const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeYahooChartSymbolOnce(yahooQuerySymbol)}?interval=1d&range=5d`
          try {
            const res = await this.fetchWithPolicy('quote', url, 'application/json', options?.signal)
            if (!res.ok) continue
            const json = (await res.json()) as {
              chart?: {
                result?: Array<{
                  meta?: Record<string, unknown>
                  timestamp?: Array<number | null>
                  indicators?: { quote?: Array<{ close?: Array<number | null> }> }
                }>
              }
            }
            const result = json.chart?.result?.[0]
            const meta = result?.meta
            if (!meta) continue

            const price = finiteOrNull(meta.regularMarketPrice)
            if (price === null || price <= 0) continue
            const previousClose = resolveYahooSafePreviousClose({
              meta,
              timestamps: result?.timestamp,
              closes: result?.indicators?.quote?.[0]?.close,
              range: '5d',
              interval: '1d'
            })
            const fiftyTwoWeekHigh = finiteOrNull(meta.fiftyTwoWeekHigh)
            const marketTimeSec = finiteOrNull(meta.regularMarketTime)
            const observedAt = marketTimeSec ? new Date(marketTimeSec * 1000).toISOString() : fetchedAt

            const incoming = buildRowFromNumbers(spec, {
              price,
              previousClose,
              fiftyTwoWeekHigh,
              providerMarketState: typeof meta.marketState === 'string' ? meta.marketState : null,
              observedAt,
              source: 'yahoo_v8_index_chart',
              sourceUrl: url
            })
            rowsByIndex[idx] = mergeIndexRow(rowsByIndex[idx], incoming)
          } catch {
            // Continue to fallback source
          }
        }
      })
      await Promise.all(workers)
    }

    const fetchEastMoneyIndicesForMissing = async (): Promise<void> => {
      const missingIndices: number[] = []
      for (let i = 0; i < CATEGORIZED_MARKET_INDEX_DIRECTORY.length; i += 1) {
        if (!needsMoreData(rowsByIndex[i])) continue
        if (CATEGORIZED_MARKET_INDEX_DIRECTORY[i].eastmoneySecid) {
          missingIndices.push(i)
        }
      }
      if (missingIndices.length === 0) return

      let cursor = 0
      const workerCount = Math.min(4, missingIndices.length)
      const workers = Array.from({ length: workerCount }, async () => {
        while (cursor < missingIndices.length) {
          const idx = missingIndices[cursor]
          cursor += 1
          const spec = CATEGORIZED_MARKET_INDEX_DIRECTORY[idx]
          const secid = spec.eastmoneySecid
          if (!secid) continue
          const url = `https://push2his.eastmoney.com/api/qt/stock/kline/get?secid=${encodeURIComponent(secid)}&fields1=f1,f2,f3,f4,f5,f6&fields2=f51,f52,f53,f54,f55,f56&klt=101&fqt=1&end=20500101&lmt=260`
          try {
            const res = await this.fetchWithPolicy('quote', url, 'application/json', options?.signal, {
              Referer: 'https://quote.eastmoney.com/'
            })
            if (!res.ok) continue
            const json = (await res.json()) as { data?: { klines?: string[] } }
            const klines = json.data?.klines ?? []
            if (klines.length === 0) continue
            const closes: number[] = []
            let maxHigh = 0
            for (const rowStr of klines) {
              const parts = rowStr.split(',')
              const c = finiteOrNull(parts[2])
              const h = finiteOrNull(parts[3])
              if (c !== null && c > 0) closes.push(c)
              if (h !== null && h > maxHigh) maxHigh = h
            }
            if (closes.length === 0) continue
            const price = closes[closes.length - 1]
            const previousClose = closes.length >= 2 ? closes[closes.length - 2] : null
            const incoming = buildRowFromNumbers(spec, {
              price,
              previousClose,
              fiftyTwoWeekHigh: maxHigh > 0 ? maxHigh : null,
              providerMarketState: null,
              observedAt: fetchedAt,
              source: 'eastmoney_push2his_index',
              sourceUrl: url
            })
            rowsByIndex[idx] = mergeIndexRow(rowsByIndex[idx], incoming)
          } catch {
            // Continue
          }
        }
      })
      await Promise.all(workers)
    }

    const stages: Array<() => Promise<void>> =
      pref === 'tencent'
        ? [fetchTencentIndicesForMissing, fetchYahooIndicesForMissing, fetchEastMoneyIndicesForMissing]
        : pref === 'eastmoney'
          ? [fetchEastMoneyIndicesForMissing, fetchTencentIndicesForMissing, fetchYahooIndicesForMissing]
          : [fetchYahooIndicesForMissing, fetchTencentIndicesForMissing, fetchEastMoneyIndicesForMissing]

    for (const stage of stages) {
      await stage()
    }

    let okCount = 0
    for (let i = 0; i < CATEGORIZED_MARKET_INDEX_DIRECTORY.length; i += 1) {
      const spec = CATEGORIZED_MARKET_INDEX_DIRECTORY[i]
      const row: CategorizedMarketIndexRow =
        rowsByIndex[i] ?? {
          symbol: spec.symbol,
          nameZh: spec.nameZh,
          nameEn: spec.nameEn,
          category: spec.category,
          market: spec.market,
          currency: spec.currency,
          isReferenceFuturesOnly: spec.isReferenceFuturesOnly,
          price: null,
          previousClose: null,
          changeBps: null,
          fiftyTwoWeekHigh: null,
          drawdownFrom52wPeakBps: null,
          marketState: 'UNKNOWN',
          observedAt: null,
          source: 'unavailable',
          credibility: createUnavailableCredibility({
            source: 'multi_source_index_feed',
            fetchedAt,
            reasonCode: 'INDEX_FETCH_FAILED',
            reasonZh: `${spec.nameZh} 多源行情均暂不可用`,
            reasonEn: `${spec.nameEn} quote unavailable across all sources`
          })
        }

      if (row.price !== null) okCount += 1
      categories[row.category].push(row)
      const { changePct } = computeSafeChangeMetrics(row.price, row.previousClose)
      snapshotsBySymbol[row.symbol] = {
        symbol: row.symbol,
        nameZh: row.nameZh,
        nameEn: row.nameEn,
        currency: row.currency,
        price: row.price,
        prevClose: row.previousClose,
        changePct,
        changeBps: row.changeBps,
        fiftyTwoWeekHigh: row.fiftyTwoWeekHigh,
        drawdownFrom52wHighBps: row.drawdownFrom52wPeakBps,
        marketState: row.marketState,
        isReferenceFuturesOnly: row.isReferenceFuturesOnly,
        observedAt: row.observedAt,
        fetchedAt,
        source: row.source,
        dataQuality: row.credibility.dataQuality
      }
    }

    const total = CATEGORIZED_MARKET_INDEX_DIRECTORY.length
    return {
      categories,
      snapshotsBySymbol,
      fetchedAt,
      credibility:
        okCount === 0
          ? createUnavailableCredibility({
              source: 'multi_source_index_feed',
              fetchedAt,
              reasonCode: 'ALL_INDICES_UNAVAILABLE',
              reasonZh: '市场指数目录行情暂不可用，请稍后重试',
              reasonEn: 'Market index directory quotes currently unavailable'
            })
          : createCredibilityMetadata({
              source: pref === 'auto' ? 'yahoo+tencent+eastmoney' : `${pref}_preferred_multi_source`,
              fetchedAt,
              observedAt: fetchedAt,
              dataQuality: okCount === total ? 'DELAYED' : 'PARTIAL',
              methodology: 'categorized-market-indices-52w'
            })
    }
  }

  /**
   * 5b. Live Connectivity Probe across all 6 public market & disclosure upstreams.
   * Returns exact latency (ms), HTTP status, and ok/fail without ever throwing.
   */
  public async probeMarketDataSources(options?: {
    signal?: AbortSignal
  }): Promise<MarketDataSourceProbeResult> {
    const checkedAt = this.nowProvider().toISOString()
    const targets: ReadonlyArray<{
      id: MarketDataSourceProbeId
      nameZh: string
      nameEn: string
      policy: 'quote' | 'intel'
      url: string
      accept: string
      headers?: Record<string, string>
    }> = [
      {
        id: 'yahoo',
        nameZh: 'Yahoo Finance（美股/全球指数）',
        nameEn: 'Yahoo Finance (US & Global)',
        policy: 'quote',
        url: 'https://query1.finance.yahoo.com/v8/finance/chart/SPY?interval=1d&range=1d',
        accept: 'application/json'
      },
      {
        id: 'tencent',
        nameZh: '腾讯行情（A股/港股/美股）',
        nameEn: 'Tencent Finance (CN/HK/US)',
        policy: 'quote',
        url: 'https://qt.gtimg.cn/q=usNVDA',
        accept: 'text/plain',
        headers: { Referer: 'https://gu.qq.com/' }
      },
      {
        id: 'eastmoney',
        nameZh: '东方财富（A股/基金/指数）',
        nameEn: 'EastMoney (CN/Funds/Indices)',
        policy: 'quote',
        url: 'https://push2his.eastmoney.com/api/qt/stock/kline/get?secid=1.000300&fields1=f1&fields2=f51,f53&klt=101&fqt=1&end=20500101&lmt=2',
        accept: 'application/json',
        headers: { Referer: 'https://quote.eastmoney.com/' }
      },
      {
        id: 'sec_edgar',
        nameZh: 'SEC EDGAR（13F / Form 4 公告）',
        nameEn: 'SEC EDGAR (13F / Form 4)',
        policy: 'intel',
        url: 'https://data.sec.gov/submissions/CIK0000320193.json',
        accept: 'application/json',
        headers: { 'User-Agent': PROBE_SEC_EDGAR_USER_AGENT }
      },
      {
        id: 'nasdaq',
        nameZh: 'Nasdaq（财报日历 / Top 50）',
        nameEn: 'Nasdaq (Earnings Calendar)',
        policy: 'intel',
        url: 'https://api.nasdaq.com/api/analyst/AAPL/earnings-date',
        accept: 'application/json',
        headers: { 'User-Agent': CNN_CHROME_USER_AGENT, Referer: 'https://www.nasdaq.com/' }
      },
      {
        id: 'cnn',
        nameZh: 'CNN 恐惧与贪婪指数',
        nameEn: 'CNN Fear & Greed Index',
        policy: 'intel',
        url: 'https://production.dataviz.cnn.io/index/fearandgreed/graphdata',
        accept: 'application/json',
        headers: { 'User-Agent': CNN_CHROME_USER_AGENT, Referer: CNN_FEAR_GREED_REFERER }
      }
    ]

    const sources: MarketDataSourceProbeItem[] = await Promise.all(
      targets.map(async (t): Promise<MarketDataSourceProbeItem> => {
        const startedAt = Date.now()
        try {
          const res = await this.fetchWithPolicy(t.policy, t.url, t.accept, options?.signal, t.headers)
          const latencyMs = Math.max(0, Date.now() - startedAt)
          return {
            id: t.id,
            nameZh: t.nameZh,
            nameEn: t.nameEn,
            endpointUrl: t.url,
            ok: res.ok,
            httpStatus: res.status,
            latencyMs,
            errorMessage: res.ok ? null : `HTTP ${res.status}`,
            checkedAt: this.nowProvider().toISOString()
          }
        } catch (err) {
          const latencyMs = Math.max(0, Date.now() - startedAt)
          return {
            id: t.id,
            nameZh: t.nameZh,
            nameEn: t.nameEn,
            endpointUrl: t.url,
            ok: false,
            httpStatus: null,
            latencyMs,
            errorMessage: err instanceof Error ? err.message : String(err),
            checkedAt: this.nowProvider().toISOString()
          }
        }
      })
    )

    return {
      preference: this.getActiveMarketDataSourcePreference(),
      sources,
      checkedAt
    }
  }

  private async fetchYahooDailyCloseSeries(
    symbol: string,
    range: '1y' | '2y',
    signal?: AbortSignal
  ): Promise<{ series: UsMarketSentimentHistoryPoint[]; sourceUrl: string }> {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeYahooChartSymbolOnce(symbol)}?interval=1d&range=${range}`
    const res = await this.fetchWithPolicy('quote', url, 'application/json', signal)
    if (!res.ok) throw new Error(`Yahoo ${symbol} HTTP ${res.status}`)
    const json = (await res.json()) as {
      chart?: {
        result?: Array<{
          timestamp?: Array<number | null>
          indicators?: { quote?: Array<{ close?: Array<number | null> }> }
        }>
      }
    }
    const r0 = json.chart?.result?.[0]
    const ts = r0?.timestamp ?? []
    const closes = r0?.indicators?.quote?.[0]?.close ?? []
    const byDate = new Map<string, number>()
    const len = Math.min(ts.length, closes.length)
    for (let i = 0; i < len; i += 1) {
      const t = ts[i]
      const c = finiteOrNull(closes[i])
      if (typeof t !== 'number' || !Number.isFinite(t) || c === null || c <= 0) continue
      const date = formatEpochMsToNewYorkDate(t * 1000)
      byDate.set(date, c)
    }
    const series = Array.from(byDate.entries())
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([date, value]) => ({ date, value }))
    return { series, sourceUrl: url }
  }

  /**
   * 5c. 8-Dimension US Market Sentiment Cockpit (`MarketQuotePolicy` + `MarketIntelPolicy`):
   * Concurrently aggregates:
   * 1. `cnn_fear_greed` (CNN F&G + 7 sub-indicators)
   * 2. `vix` (`^VIX` 1Y)
   * 3. `vix_term` (`^VIX / ^VIX3M`, >1.0 = Backwardation / extreme near-term fear)
   * 4. `skew` (`^SKEW` 1Y CBOE tail-risk)
   * 5. `credit_risk` (`HYG / TLT` 1Y credit vs safe-haven ratio)
   * 6. `us10y` (`^TNX` 1Y 10Y Treasury yield)
   * 7. `spx_ma200` (`^GSPC` 2Y bars -> % deviation from 200-day SMA)
   * 8. `crypto_fng` (`https://api.alternative.me/fng/?limit=365`)
   * Graceful per-card degradation: failure of any single dimension NEVER breaks the other 7!
   */
  public async fetchUsSentimentCockpit(options?: {
    signal?: AbortSignal
  }): Promise<UsMarketSentimentCockpitDto> {
    const fetchedAt = this.nowProvider().toISOString()

    const makeUnavailableDim = (
      id: UsSentimentDimensionId,
      nameZh: string,
      nameEn: string,
      unit: string,
      source: string,
      reasonZh: string,
      reasonEn: string
    ): UsMarketSentimentDimensionDto => ({
      id,
      nameZh,
      nameEn,
      unit,
      currentValue: null,
      prevClose: null,
      changePct: null,
      percentile1Y: null,
      statusLabelZh: '暂不可用',
      statusLabelEn: 'Unavailable',
      tone: 'unavailable',
      source,
      history: [],
      unavailableReasonZh: reasonZh,
      unavailableReasonEn: reasonEn,
      credibility: createUnavailableCredibility({
        source,
        fetchedAt,
        reasonCode: `SENTIMENT_${id.toUpperCase()}_UNAVAILABLE`,
        reasonZh,
        reasonEn
      })
    })

    const safeSeries = async (
      symbol: string,
      range: '1y' | '2y'
    ): Promise<{ series: UsMarketSentimentHistoryPoint[]; sourceUrl: string } | { error: string }> => {
      try {
        const res = await this.fetchYahooDailyCloseSeries(symbol, range, options?.signal)
        if (res.series.length === 0) return { error: `Empty series for ${symbol}` }
        return res
      } catch (err) {
        return { error: err instanceof Error ? err.message : String(err) }
      }
    }

    const fetchCryptoFng = async (): Promise<UsMarketSentimentDimensionDto> => {
      const url = 'https://api.alternative.me/fng/?limit=365'
      try {
        const res = await this.fetchWithPolicy('intel', url, 'application/json', options?.signal)
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const json = (await res.json()) as {
          data?: Array<{ value?: string; value_classification?: string; timestamp?: string }>
        }
        const byDate = new Map<string, number>()
        for (const item of json.data ?? []) {
          const val = finiteOrNull(item.value)
          const tsSec = finiteOrNull(item.timestamp)
          if (val === null || tsSec === null) continue
          const date = new Date(tsSec * 1000).toISOString().slice(0, 10)
          byDate.set(date, Math.round(val * 10) / 10)
        }
        const history = Array.from(byDate.entries())
          .sort((a, b) => a[0].localeCompare(b[0]))
          .map(([date, value]) => ({ date, value }))
        if (history.length === 0) throw new Error('Empty crypto F&G data')
        const cur = history[history.length - 1].value
        const prev = history.length >= 2 ? history[history.length - 2].value : null
        const changePct = prev !== null && prev > 0 ? round2(((cur - prev) / prev) * 100) : null
        const zone = classifyFearGreedZone(cur)
        const labels: Record<FearGreedZoneId, [string, string]> = {
          extreme_fear: ['极度恐惧', 'Extreme Fear'],
          fear: ['恐惧', 'Fear'],
          neutral: ['中性', 'Neutral'],
          greed: ['贪婪', 'Greed'],
          extreme_greed: ['极度贪婪', 'Extreme Greed']
        }
        return {
          id: 'crypto_fng',
          nameZh: '加密市场恐贪指数',
          nameEn: 'Crypto Fear & Greed',
          unit: 'score',
          currentValue: cur,
          prevClose: prev,
          changePct,
          percentile1Y: computePercentileRank(history.map((p) => p.value), cur),
          statusLabelZh: labels[zone][0],
          statusLabelEn: labels[zone][1],
          tone: zone,
          source: 'alternative_me_fng',
          history,
          unavailableReasonZh: null,
          unavailableReasonEn: null,
          credibility: createCredibilityMetadata({
            source: 'alternative_me_fng',
            sourceUrl: url,
            fetchedAt,
            observedAt: fetchedAt,
            dataQuality: 'CONFIRMED',
            methodology: 'crypto-fng-365d'
          })
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        return makeUnavailableDim(
          'crypto_fng',
          '加密市场恐贪指数',
          'Crypto Fear & Greed',
          'score',
          'alternative_me_fng',
          `加密恐贪接口暂不可用（${msg}）`,
          `Crypto F&G feed unavailable (${msg})`
        )
      }
    }

    const [
      cnnResult,
      vixRes,
      vix3mRes,
      skewRes,
      hygRes,
      tltRes,
      tnxRes,
      spxRes,
      cryptoDim
    ] = await Promise.all([
      this.fetchFearGreedTrend({ lookbackDays: 365, signal: options?.signal }),
      safeSeries('^VIX', '1y'),
      safeSeries('^VIX3M', '1y'),
      safeSeries('^SKEW', '1y'),
      safeSeries('HYG', '1y'),
      safeSeries('TLT', '1y'),
      safeSeries('^TNX', '1y'),
      safeSeries('^GSPC', '2y'),
      fetchCryptoFng()
    ])

    // 1. CNN Fear & Greed
    const cnnHistory = cnnResult.points.map((p) => ({ date: p.date, value: p.score }))
    const cnnDim: UsMarketSentimentDimensionDto =
      cnnResult.currentScore !== null
        ? (() => {
            const cur = cnnResult.currentScore
            const prev = cnnResult.oneDayAgoScore
            const changePct = prev !== null && prev > 0 ? round2(((cur - prev) / prev) * 100) : null
            const zone = cnnResult.currentZone ?? classifyFearGreedZone(cur)
            const labels: Record<FearGreedZoneId, [string, string]> = {
              extreme_fear: ['极度恐惧', 'Extreme Fear'],
              fear: ['恐惧', 'Fear'],
              neutral: ['中性', 'Neutral'],
              greed: ['贪婪', 'Greed'],
              extreme_greed: ['极度贪婪', 'Extreme Greed']
            }
            return {
              id: 'cnn_fear_greed',
              nameZh: 'CNN 恐惧与贪婪',
              nameEn: 'CNN Fear & Greed',
              unit: 'score',
              currentValue: cur,
              prevClose: prev,
              changePct,
              percentile1Y: computePercentileRank(cnnHistory.map((p) => p.value), cur),
              statusLabelZh: labels[zone][0],
              statusLabelEn: labels[zone][1],
              tone: zone,
              source: cnnResult.credibility.source,
              history: cnnHistory,
              subIndicators: cnnResult.subIndicators,
              unavailableReasonZh: null,
              unavailableReasonEn: null,
              credibility: cnnResult.credibility
            }
          })()
        : makeUnavailableDim(
            'cnn_fear_greed',
            'CNN 恐惧与贪婪',
            'CNN Fear & Greed',
            'score',
            'cnn_fear_and_greed',
            cnnResult.credibility.unavailableReasonZh ?? 'CNN 恐惧与贪婪数据暂不可用',
            cnnResult.credibility.unavailableReasonEn ?? 'CNN Fear & Greed unavailable'
          )

    // 2. VIX
    const vixDim: UsMarketSentimentDimensionDto =
      'series' in vixRes
        ? (() => {
            const hist = vixRes.series.map((p) => ({ date: p.date, value: round2(p.value) ?? p.value }))
            const cur = hist[hist.length - 1].value
            const prev = hist.length >= 2 ? hist[hist.length - 2].value : null
            const changePct = prev !== null && prev > 0 ? round2(((cur - prev) / prev) * 100) : null
            const [zh, en, tone]: [string, string, UsSentimentTone] =
              cur >= 28
                ? ['极度恐慌波动', 'High Fear / Stress', 'danger']
                : cur >= 20
                  ? ['波动抬升警戒', 'Elevated Volatility', 'warning']
                  : cur < 14
                    ? ['低波平静区间', 'Calm / Low Vol', 'calm']
                    : ['常规波动区间', 'Normal Volatility', 'neutral']
            return {
              id: 'vix',
              nameZh: 'VIX 恐慌指数',
              nameEn: 'CBOE VIX',
              unit: 'pts',
              currentValue: cur,
              prevClose: prev,
              changePct,
              percentile1Y: computePercentileRank(hist.map((p) => p.value), cur),
              statusLabelZh: zh,
              statusLabelEn: en,
              tone,
              source: 'yahoo_v8_chart',
              history: hist,
              unavailableReasonZh: null,
              unavailableReasonEn: null,
              credibility: createCredibilityMetadata({
                source: 'yahoo_v8_chart',
                sourceUrl: vixRes.sourceUrl,
                fetchedAt,
                observedAt: fetchedAt,
                dataQuality: 'DELAYED',
                methodology: 'cboe-vix-1y'
              })
            }
          })()
        : makeUnavailableDim(
            'vix',
            'VIX 恐慌指数',
            'CBOE VIX',
            'pts',
            'yahoo_v8_chart',
            `VIX 序列暂不可用（${vixRes.error}）`,
            `VIX series unavailable (${vixRes.error})`
          )

    // 3. VIX Term Structure (^VIX / ^VIX3M)
    const vixTermDim: UsMarketSentimentDimensionDto =
      'series' in vixRes && 'series' in vix3mRes
        ? (() => {
            const map3m = new Map(vix3mRes.series.map((p) => [p.date, p.value]))
            const hist: UsMarketSentimentHistoryPoint[] = []
            for (const p of vixRes.series) {
              const v3m = map3m.get(p.date)
              if (typeof v3m === 'number' && v3m > 0) {
                hist.push({ date: p.date, value: Math.round((p.value / v3m) * 1000) / 1000 })
              }
            }
            if (hist.length === 0) {
              return makeUnavailableDim(
                'vix_term',
                'VIX 期限结构 (VIX/VIX3M)',
                'VIX Term Structure (VIX/VIX3M)',
                'ratio',
                'yahoo_v8_chart',
                'VIX 与 VIX3M 无重叠交易日数据',
                'No overlapping dates between ^VIX and ^VIX3M'
              )
            }
            const cur = hist[hist.length - 1].value
            const prev = hist.length >= 2 ? hist[hist.length - 2].value : null
            const changePct = prev !== null && prev > 0 ? round2(((cur - prev) / prev) * 100) : null
            const [zh, en, tone]: [string, string, UsSentimentTone] =
              cur > 1.0
                ? ['期限倒挂 · 近端恐慌', 'Backwardation · Near-Term Fear', 'danger']
                : cur >= 0.95
                  ? ['期限趋平警戒', 'Flattening Curve', 'warning']
                  : cur < 0.85
                    ? ['深度升水 · 情绪安稳', 'Deep Contango · Calm', 'calm']
                    : ['正常升水结构', 'Normal Contango', 'neutral']
            return {
              id: 'vix_term',
              nameZh: 'VIX 期限结构 (VIX/VIX3M)',
              nameEn: 'VIX Term Structure (VIX/VIX3M)',
              unit: 'ratio',
              currentValue: cur,
              prevClose: prev,
              changePct,
              percentile1Y: computePercentileRank(hist.map((p) => p.value), cur),
              statusLabelZh: zh,
              statusLabelEn: en,
              tone,
              source: 'yahoo_v8_chart',
              history: hist,
              unavailableReasonZh: null,
              unavailableReasonEn: null,
              credibility: createCredibilityMetadata({
                source: 'yahoo_v8_chart',
                sourceUrl: vix3mRes.sourceUrl,
                fetchedAt,
                observedAt: fetchedAt,
                dataQuality: 'DELAYED',
                methodology: 'vix-div-vix3m-1y'
              })
            }
          })()
        : makeUnavailableDim(
            'vix_term',
            'VIX 期限结构 (VIX/VIX3M)',
            'VIX Term Structure (VIX/VIX3M)',
            'ratio',
            'yahoo_v8_chart',
            'VIX 或 VIX3M 序列暂不可用',
            '^VIX or ^VIX3M series unavailable'
          )

    // 4. CBOE SKEW
    const skewDim: UsMarketSentimentDimensionDto =
      'series' in skewRes
        ? (() => {
            const hist = skewRes.series.map((p) => ({ date: p.date, value: round2(p.value) ?? p.value }))
            const cur = hist[hist.length - 1].value
            const prev = hist.length >= 2 ? hist[hist.length - 2].value : null
            const changePct = prev !== null && prev > 0 ? round2(((cur - prev) / prev) * 100) : null
            const [zh, en, tone]: [string, string, UsSentimentTone] =
              cur >= 145
                ? ['尾部对冲极高', 'Elevated Tail-Risk Hedging', 'danger']
                : cur >= 135
                  ? ['尾部避险升温', 'Rising Tail-Risk Demand', 'warning']
                  : cur < 120
                    ? ['尾部担忧较低', 'Low Tail-Risk Pricing', 'calm']
                    : ['常规偏度水平', 'Normal Skew', 'neutral']
            return {
              id: 'skew',
              nameZh: 'CBOE SKEW 尾部风险',
              nameEn: 'CBOE SKEW Tail Risk',
              unit: 'pts',
              currentValue: cur,
              prevClose: prev,
              changePct,
              percentile1Y: computePercentileRank(hist.map((p) => p.value), cur),
              statusLabelZh: zh,
              statusLabelEn: en,
              tone,
              source: 'yahoo_v8_chart',
              history: hist,
              unavailableReasonZh: null,
              unavailableReasonEn: null,
              credibility: createCredibilityMetadata({
                source: 'yahoo_v8_chart',
                sourceUrl: skewRes.sourceUrl,
                fetchedAt,
                observedAt: fetchedAt,
                dataQuality: 'DELAYED',
                methodology: 'cboe-skew-1y'
              })
            }
          })()
        : makeUnavailableDim(
            'skew',
            'CBOE SKEW 尾部风险',
            'CBOE SKEW Tail Risk',
            'pts',
            'yahoo_v8_chart',
            `SKEW 序列暂不可用（${skewRes.error}）`,
            `SKEW series unavailable (${skewRes.error})`
          )

    // 5. Credit vs Safe-Haven Ratio (HYG / TLT)
    const creditDim: UsMarketSentimentDimensionDto =
      'series' in hygRes && 'series' in tltRes
        ? (() => {
            const tltMap = new Map(tltRes.series.map((p) => [p.date, p.value]))
            const hist: UsMarketSentimentHistoryPoint[] = []
            for (const p of hygRes.series) {
              const tlt = tltMap.get(p.date)
              if (typeof tlt === 'number' && tlt > 0) {
                hist.push({ date: p.date, value: Math.round((p.value / tlt) * 1000) / 1000 })
              }
            }
            if (hist.length === 0) {
              return makeUnavailableDim(
                'credit_risk',
                '信用风险偏好 (HYG/TLT)',
                'Credit Risk Appetite (HYG/TLT)',
                'ratio',
                'yahoo_v8_chart',
                'HYG 与 TLT 无重叠交易日数据',
                'No overlapping dates between HYG and TLT'
              )
            }
            const cur = hist[hist.length - 1].value
            const prev = hist.length >= 2 ? hist[hist.length - 2].value : null
            const changePct = prev !== null && prev > 0 ? round2(((cur - prev) / prev) * 100) : null
            const pct1Y = computePercentileRank(hist.map((p) => p.value), cur)
            const [zh, en, tone]: [string, string, UsSentimentTone] =
              (pct1Y ?? 50) >= 75
                ? ['信用风险偏好强劲', 'Risk-On Credit Appetite', 'greed']
                : (pct1Y ?? 50) <= 25
                  ? ['资金转向国债避险', 'Flight to Treasuries', 'warning']
                  : ['信用利差均衡', 'Balanced Credit Spread', 'neutral']
            return {
              id: 'credit_risk',
              nameZh: '信用风险偏好 (HYG/TLT)',
              nameEn: 'Credit Risk Appetite (HYG/TLT)',
              unit: 'ratio',
              currentValue: cur,
              prevClose: prev,
              changePct,
              percentile1Y: pct1Y,
              statusLabelZh: zh,
              statusLabelEn: en,
              tone,
              source: 'yahoo_v8_chart',
              history: hist,
              unavailableReasonZh: null,
              unavailableReasonEn: null,
              credibility: createCredibilityMetadata({
                source: 'yahoo_v8_chart',
                sourceUrl: hygRes.sourceUrl,
                fetchedAt,
                observedAt: fetchedAt,
                dataQuality: 'DELAYED',
                methodology: 'hyg-div-tlt-1y'
              })
            }
          })()
        : makeUnavailableDim(
            'credit_risk',
            '信用风险偏好 (HYG/TLT)',
            'Credit Risk Appetite (HYG/TLT)',
            'ratio',
            'yahoo_v8_chart',
            'HYG 或 TLT 序列暂不可用',
            'HYG or TLT series unavailable'
          )

    // 6. US 10Y Treasury Yield (^TNX)
    const us10yDim: UsMarketSentimentDimensionDto =
      'series' in tnxRes
        ? (() => {
            // Yahoo `^TNX` quotes yield * 10 (e.g., 42.5 => 4.25%) on some feeds; normalize > 20 -> /10
            const hist = tnxRes.series.map((p) => {
              const normalized = p.value > 20 ? p.value / 10 : p.value
              return { date: p.date, value: Math.round(normalized * 1000) / 1000 }
            })
            const cur = hist[hist.length - 1].value
            const prev = hist.length >= 2 ? hist[hist.length - 2].value : null
            const changePct = prev !== null && prev > 0 ? round2(((cur - prev) / prev) * 100) : null
            const [zh, en, tone]: [string, string, UsSentimentTone] =
              cur >= 4.75
                ? ['高利率估值压制', 'High Yield Pressure', 'danger']
                : cur >= 4.25
                  ? ['利率偏紧区间', 'Restrictive Yield Zone', 'warning']
                  : cur <= 3.5
                    ? ['利率宽松友好', 'Accommodative Yield', 'calm']
                    : ['中性利率区间', 'Neutral Rate Zone', 'neutral']
            return {
              id: 'us10y',
              nameZh: '美债10年期收益率',
              nameEn: 'US 10Y Treasury Yield',
              unit: '%',
              currentValue: cur,
              prevClose: prev,
              changePct,
              percentile1Y: computePercentileRank(hist.map((p) => p.value), cur),
              statusLabelZh: zh,
              statusLabelEn: en,
              tone,
              source: 'yahoo_v8_chart',
              history: hist,
              unavailableReasonZh: null,
              unavailableReasonEn: null,
              credibility: createCredibilityMetadata({
                source: 'yahoo_v8_chart',
                sourceUrl: tnxRes.sourceUrl,
                fetchedAt,
                observedAt: fetchedAt,
                dataQuality: 'DELAYED',
                methodology: 'us10y-tnx-1y'
              })
            }
          })()
        : makeUnavailableDim(
            'us10y',
            '美债10年期收益率',
            'US 10Y Treasury Yield',
            '%',
            'yahoo_v8_chart',
            `10年期美债收益率暂不可用（${tnxRes.error}）`,
            `US 10Y Treasury yield unavailable (${tnxRes.error})`
          )

    // 7. S&P 500 Deviation from 200-Day Moving Average (^GSPC 2Y bars)
    const spxMa200Dim: UsMarketSentimentDimensionDto =
      'series' in spxRes && spxRes.series.length >= 200
        ? (() => {
            const bars = spxRes.series
            const devPoints: UsMarketSentimentHistoryPoint[] = []
            let rollingSum = 0
            for (let i = 0; i < bars.length; i += 1) {
              rollingSum += bars[i].value
              if (i >= 200) {
                rollingSum -= bars[i - 200].value
              }
              if (i >= 199) {
                const ma200 = rollingSum / 200
                const devPct = ((bars[i].value - ma200) / ma200) * 100
                devPoints.push({ date: bars[i].date, value: Math.round(devPct * 100) / 100 })
              }
            }
            const hist = devPoints.slice(-252)
            const cur = hist[hist.length - 1].value
            const prev = hist.length >= 2 ? hist[hist.length - 2].value : null
            const changePct = prev !== null ? round2(cur - prev) : null
            const [zh, en, tone]: [string, string, UsSentimentTone] =
              cur >= 12
                ? ['显著高于200日线 · 偏热', 'Extended Above 200DMA', 'greed']
                : cur >= 3
                  ? ['稳健多头趋势', 'Healthy Uptrend', 'calm']
                  : cur > -3
                    ? ['200日均线附近拉锯', 'Near 200DMA Pivot', 'neutral']
                    : cur > -10
                      ? ['跌破200日线警戒', 'Below 200DMA Caution', 'warning']
                      : ['深度跌破200日线', 'Deep Below 200DMA', 'danger']
            return {
              id: 'spx_ma200',
              nameZh: '标普500 200日均线偏离度',
              nameEn: 'S&P 500 vs 200D MA',
              unit: '%',
              currentValue: cur,
              prevClose: prev,
              changePct,
              percentile1Y: computePercentileRank(hist.map((p) => p.value), cur),
              statusLabelZh: zh,
              statusLabelEn: en,
              tone,
              source: 'yahoo_v8_chart',
              history: hist,
              unavailableReasonZh: null,
              unavailableReasonEn: null,
              credibility: createCredibilityMetadata({
                source: 'yahoo_v8_chart',
                sourceUrl: spxRes.sourceUrl,
                fetchedAt,
                observedAt: fetchedAt,
                dataQuality: 'DELAYED',
                methodology: 'spx-200dma-deviation-pct'
              })
            }
          })()
        : makeUnavailableDim(
            'spx_ma200',
            '标普500 200日均线偏离度',
            'S&P 500 vs 200D MA',
            '%',
            'yahoo_v8_chart',
            '标普500历史K线不足200个交易日或暂不可用',
            'Insufficient ^GSPC bars (<200) to compute 200D MA deviation'
          )

    const dimensions: UsMarketSentimentDimensionDto[] = [
      cnnDim,
      vixDim,
      vixTermDim,
      skewDim,
      creditDim,
      us10yDim,
      spxMa200Dim,
      cryptoDim
    ]
    const availableCount = dimensions.filter((d) => d.currentValue !== null).length

    return {
      dimensions,
      availableCount,
      totalCount: dimensions.length,
      fetchedAt,
      credibility:
        availableCount === 0
          ? createUnavailableCredibility({
              source: 'us_sentiment_cockpit_8dim',
              fetchedAt,
              reasonCode: 'ALL_SENTIMENT_DIMENSIONS_UNAVAILABLE',
              reasonZh: '8 维美股情绪指标均暂不可用，请检查网络连接',
              reasonEn: 'All 8 US market sentiment dimensions unavailable'
            })
          : createCredibilityMetadata({
              source: 'us_sentiment_cockpit_8dim',
              fetchedAt,
              observedAt: fetchedAt,
              dataQuality: availableCount === dimensions.length ? 'CONFIRMED' : 'PARTIAL',
              methodology: 'us-8dim-sentiment-cockpit-v1'
            })
    }
  }

  /**
   * 6a. Pro P3 Single-Fund Full Holdings (Semi-Annual / Annual) via EastMoney F10 (`MarketIntelPolicy`).
   * Round 6 Batch 6 Truthfulness:
   * - `isFullHoldings === true` ONLY for actual Semi-Annual (`H1`) or Annual (`FY`) full portfolio reports!
   * - NEVER silently mislabels a Q1/Q3 top-10 disclosure as `full_portfolio`!
   */
  public async fetchFundFullHoldings(
    fundCode: string,
    options?: { year?: number; signal?: AbortSignal }
  ): Promise<FundHoldingsReportSnapshot> {
    const cleanCode = fundCode.trim().toUpperCase()
    const fetchedAt = this.nowProvider().toISOString()
    const year = options?.year ?? this.nowProvider().getUTCFullYear()
    const url = `https://fundf10.eastmoney.com/FundArchivesDatas.aspx?type=jjcc&code=${encodeURIComponent(cleanCode)}&topline=200&year=${year}`

    try {
      const res = await this.fetchWithPolicy('intel', url, 'text/html', options?.signal)
      if (!res.ok) throw new Error(`F10 HTTP ${res.status}`)
      const html = await res.text()
      const reports = parseEastMoneyF10HoldingsHtml(cleanCode, html, fetchedAt)
      const fullReport = reports.find((r) => r.isFullHoldings && r.disclosureScope === 'full_portfolio')
      if (fullReport) {
        return fullReport
      }

      // If only quarterly top-10 exists, do NOT silently disguise it as full_portfolio!
      const latestTop10 = reports[0] ?? null
      if (latestTop10) {
        return {
          ...latestTop10,
          disclosureScope: 'top10',
          isFullHoldings: false,
          credibility: createCredibilityMetadata({
            source: 'eastmoney_f10_disclosure',
            sourceUrl: url,
            fetchedAt,
            observedAt: fetchedAt,
            effectiveDate: latestTop10.reportDate,
            dataQuality: 'PARTIAL',
            coverageBps: latestTop10.totalDisclosedWeightBps,
            methodology: 'f10-quarterly-top10-only',
            unavailableReasonCode: 'NO_FULL_PORTFOLIO_REPORT',
            unavailableReasonZh: `${year} 年尚未披露半年报/年报全部持仓，仅展示最新季报前十大重仓股（${latestTop10.quarterLabel}）`,
            unavailableReasonEn: `No semi-annual/annual full portfolio disclosure for ${year}; showing latest quarterly top-10 (${latestTop10.quarterLabel}) honestly`
          })
        }
      }

      throw new Error('No disclosed holdings rows found in F10 page')
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      return {
        fundCode: cleanCode,
        reportDate: '',
        reportPeriod: '',
        quarterLabel: '',
        disclosureScope: 'top10',
        isFullHoldings: false,
        totalDisclosedWeightBps: 0,
        officialNav: null,
        previousOfficialNav: null,
        disclosedAt: null,
        fetchedAt,
        holdings: [],
        credibility: createUnavailableCredibility({
          source: 'eastmoney_f10_disclosure',
          sourceUrl: url,
          fetchedAt,
          reasonCode: 'F10_HOLDINGS_UNAVAILABLE',
          reasonZh: `未能获取基金 ${cleanCode} 公开持仓明细（${msg}）`,
          reasonEn: `Failed to fetch public holdings disclosure for fund ${cleanCode} (${msg})`
        })
      }
    }
  }

  /**
   * 6b. Pro P13 Multi-Quarter Holdings History & Region Evolution (`MarketIntelPolicy`).
   */
  public async fetchFundQuarterlyHistory(
    fundCode: string,
    options?: { years?: readonly number[]; signal?: AbortSignal }
  ): Promise<FundQuarterlyHistoryBundle> {
    const cleanCode = fundCode.trim().toUpperCase()
    const fetchedAt = this.nowProvider().toISOString()
    const curYear = this.nowProvider().getUTCFullYear()
    const years =
      options?.years && options.years.length > 0 ? [...options.years] : [curYear, curYear - 1]

    const byDate = new Map<string, FundHoldingsReportSnapshot>()
    for (const yr of years) {
      const url = `https://fundf10.eastmoney.com/FundArchivesDatas.aspx?type=jjcc&code=${encodeURIComponent(cleanCode)}&topline=20&year=${yr}`
      try {
        const res = await this.fetchWithPolicy('intel', url, 'text/html', options?.signal)
        if (!res.ok) continue
        const html = await res.text()
        const parsed = parseEastMoneyF10HoldingsHtml(cleanCode, html, fetchedAt)
        for (const r of parsed) {
          if (!byDate.has(r.reportDate)) {
            byDate.set(r.reportDate, r)
          }
        }
      } catch {
        // Continue trying other years
      }
    }

    const reports = Array.from(byDate.values()).sort((a, b) => a.reportDate.localeCompare(b.reportDate))
    const evolutionInputs: FundQuarterlyDisclosureSnapshot[] = reports.map((r) => ({
      fundCode: r.fundCode,
      reportDate: r.reportDate,
      quarterLabel: r.quarterLabel,
      disclosureScope: r.disclosureScope,
      holdings: r.holdings.map((h) => ({
        underlyingSymbol: h.underlyingSymbol,
        underlyingName: h.underlyingName,
        weightBps: h.weightBps,
        market: h.market
      }))
    }))

    const evolution = computeFundQuarterlyHoldingsEvolution(evolutionInputs)

    return {
      fundCode: cleanCode,
      reports,
      evolution,
      credibility:
        reports.length > 0
          ? createCredibilityMetadata({
              source: 'eastmoney_f10_disclosure',
              fetchedAt,
              observedAt: fetchedAt,
              effectiveDate: reports[reports.length - 1].reportDate,
              dataQuality: combineDataQuality(reports.map((r) => r.credibility.dataQuality)),
              methodology: 'f10-multi-quarter-evolution'
            })
          : createUnavailableCredibility({
              source: 'eastmoney_f10_disclosure',
              fetchedAt,
              reasonCode: 'NO_QUARTERLY_HISTORY',
              reasonZh: `未能获取到基金 ${cleanCode} 历史季度持仓披露`,
              reasonEn: `No multi-quarter holdings disclosures available for fund ${cleanCode}`
            })
    }
  }
}
