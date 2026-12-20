import { APP_USER_AGENT, SEC_EDGAR_USER_AGENT } from '../../appVersion'
import {
  assertSafeXmlNoDtd,
  normalizeHttpsUrl,
  parseSafeRssAtomXml,
  stripHtmlToPlainText
} from '../../../shared/engine/intel'
import {
  buildYahooSymbolFromIdentity,
  normalizeInstrumentIdentity
} from '../../../shared/engine/instrumentIdentity'
import { DEFAULT_APP_SETTINGS, type Market, type ProxyConfig } from '../../../shared/types/domain'
import { canonicalizeSymbol } from '../quotes/adapters'
import {
  toElectronProxyConfig,
  type ElectronProxyConfig,
  type ElectronSessionLike,
  type QuoteHttpResponse,
  type QuoteSessionClient
} from '../quotes/sessionClient'

export const SYMBOL_CATALYST_TTL_MS = 15 * 60 * 1000 // 15 minutes
export const MARKET_NEWSFLASH_TTL_MS = 10 * 60 * 1000 // 10 minutes
export const SEC_TICKER_DIRECTORY_TTL_MS = 24 * 60 * 60 * 1000 // 24 hours
export const DEFAULT_CATALYST_TIMEOUT_MS = 8_000
export const MAX_CATALYST_REDIRECTS = 2
export const MAX_CATALYST_RESPONSE_BYTES = 2 * 1024 * 1024 // 2 MiB
export const MAX_SEC_TICKERS_RESPONSE_BYTES = 8 * 1024 * 1024 // 8 MiB
export const DEFAULT_CATALYST_MAX_CONCURRENCY = 3
export const DEFAULT_CATALYST_LIMIT = 20
export const DEFAULT_NEWSFLASH_LIMIT = 80
export const DEFAULT_NEWSFLASH_WINDOW_HOURS = 48
const MAX_CACHE_ENTRIES = 200
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])

/**
 * Strict HTTPS host allowlist for zero-API-key symbol-targeted announcements, catalysts & public newsflash feeds.
 */
export const ALLOWED_CATALYST_HOSTS: ReadonlySet<string> = new Set([
  'zhibo.sina.com.cn',
  'np-anotice-stock.eastmoney.com',
  'np-listapi.eastmoney.com',
  'datacenter-web.eastmoney.com',
  'data.sec.gov',
  'www.sec.gov',
  'feeds.finance.yahoo.com',
  'finance.yahoo.com'
])

/**
 * Built-in well-known US ticker -> 10-digit zero-padded SEC CIK directory to avoid an extra
 * round-trip to `www.sec.gov/files/company_tickers.json` for common US holdings.
 */
export const BUILTIN_US_TICKER_TO_CIK: Readonly<Record<string, string>> = {
  AAPL: '0000320193',
  MSFT: '0000789019',
  NVDA: '0001045810',
  AMZN: '0001018724',
  GOOGL: '0001652044',
  GOOG: '0001652044',
  META: '0001326801',
  TSLA: '0001318605',
  'BRK.B': '0001067983',
  'BRK-B': '0001067983',
  'BRK.A': '0001067983',
  'BRK-A': '0001067983',
  JPM: '0000019617',
  V: '0001403161',
  MA: '0001141391',
  UNH: '0000731766',
  JNJ: '0000200406',
  WMT: '0000104169',
  PG: '0000080424',
  XOM: '0000034088',
  HD: '0000354950',
  COST: '0000909832',
  AVGO: '0001730168',
  ORCL: '0001341439',
  AMD: '0000002488',
  INTC: '0000050863',
  NFLX: '0001065280',
  CRM: '0001108524',
  ADBE: '0000796343',
  QCOM: '0000804328',
  TXN: '0000097476',
  BABA: '0001577552',
  PDD: '0001737806',
  JD: '0001549802',
  NIO: '0001736541',
  TSM: '0001046179',
  ASML: '0000937966',
  KO: '0000021344',
  PEP: '0000077476',
  MCD: '0000063908',
  DIS: '0001744489',
  PYPL: '0001633917',
  PLTR: '0001321655',
  COIN: '0001679788',
  UBER: '0001543151',
  SNOW: '0001640147'
}

const MATERIAL_SEC_FORMS: ReadonlySet<string> = new Set([
  '8-K',
  '8-K/A',
  '10-Q',
  '10-Q/A',
  '10-K',
  '10-K/A',
  '6-K',
  '6-K/A',
  '20-F',
  '20-F/A'
])

const SEC_8K_ITEM_LABELS: Readonly<Record<string, string>> = {
  '1.01': 'Material Definitive Agreement',
  '1.02': 'Termination of Material Agreement',
  '1.03': 'Bankruptcy or Receivership',
  '2.01': 'Acquisition or Disposition of Assets',
  '2.02': 'Results of Operations and Financial Condition',
  '2.05': 'Costs Associated with Exit or Disposal Activities',
  '2.06': 'Material Impairments',
  '3.01': 'Notice of Delisting or Failure to Satisfy Listing Rule',
  '4.02': 'Non-Reliance on Previously Issued Financial Statements',
  '5.02': 'Departure/Appointment of Directors or Principal Officers',
  '7.01': 'Regulation FD Disclosure',
  '8.01': 'Other Events'
}

export type SymbolCatalystStatus =
  | 'ok'
  | 'empty_confirmed'
  | 'source_failed'
  | 'offline_cache'
  | 'not_applicable'

export const EXCHANGE_CATALYST_MARKETS: ReadonlySet<Market> = new Set([
  'CN_A',
  'CN_ETF',
  'US',
  'HK',
  'JP',
  'KR'
])

export function isExchangeCatalystMarket(market: Market): boolean {
  return EXCHANGE_CATALYST_MARKETS.has(market)
}

export type SymbolCatalystCategory = 'filing' | 'earnings' | 'dividend' | 'risk_notice' | 'news'

export type SymbolCatalystSentimentHint = 'positive' | 'neutral' | 'caution'

export type CatalystOverallTone = 'positive' | 'caution' | 'mixed' | 'neutral' | 'unavailable'

export interface CatalystSentimentSummary {
  positiveCount: number
  cautionCount: number
  neutralCount: number
  overallTone: CatalystOverallTone
}

export type MarketNewsflashScope = 'all' | 'cn' | 'global'

export type MarketNewsflashSourceId = 'sina_724' | 'eastmoney_724' | 'yahoo_market_rss'

export interface MarketNewsflashItem {
  id: string
  title: string
  summary?: string
  publishedAt: string
  source: MarketNewsflashSourceId
  region: 'cn' | 'global'
  url: string
  category: SymbolCatalystCategory
  sentimentHint: SymbolCatalystSentimentHint
  important?: boolean
}

export interface GetMarketNewsflashInput {
  scope?: MarketNewsflashScope
  limit?: number
  windowHours?: number
  forceRefresh?: boolean
  signal?: AbortSignal
}

export interface MarketNewsflashResponse {
  scope: MarketNewsflashScope
  status: SymbolCatalystStatus
  items: MarketNewsflashItem[]
  sentimentSummary: CatalystSentimentSummary
  sourcesTried: string[]
  degradedReason: string | null
  fetchedAt: string
}

export interface SymbolCatalystItem {
  id: string
  title: string
  publishedAt: string
  source: string
  category: SymbolCatalystCategory
  url: string
  summary?: string
  sentimentHint?: SymbolCatalystSentimentHint
}

export interface SymbolCatalystResponse {
  symbol: string
  market: Market
  status: SymbolCatalystStatus
  items: SymbolCatalystItem[]
  sourcesTried: string[]
  degradedReason: string | null
  fetchedAt: string
  catalystSentimentSummary: CatalystSentimentSummary
  marketNewsflash?: MarketNewsflashItem[]
}

export interface GetSymbolCatalystsInput {
  symbol: string
  market: Market
  forceRefresh?: boolean
  limit?: number
  includeMarketNewsflash?: boolean
  signal?: AbortSignal
}

export type SymbolCatalystFetchImpl = (
  url: string,
  init?: { headers?: Record<string, string>; signal?: AbortSignal; timeoutMs?: number }
) => Promise<Response | QuoteHttpResponse>

export interface SymbolCatalystServiceOptions {
  /** Isolated Electron session with proxy enforcement (`persist:market-intel` or `persist:market-quotes`). */
  session?: ElectronSessionLike
  /** Optional QuoteSessionClient-compatible transport (used when caller wraps/injects a client). */
  sessionClient?: Pick<QuoteSessionClient, 'fetch'> &
    Partial<Pick<QuoteSessionClient, 'isProxyReady' | 'isPaused' | 'getProxyConfig'>>
  /** Injectable guarded fetch for deterministic unit testing (still subject to strict HTTPS host allowlist). */
  fetchImpl?: SymbolCatalystFetchImpl
  initialProxyConfig?: ProxyConfig
  cacheTtlMs?: number
  newsflashCacheTtlMs?: number
  timeoutMs?: number
  maxConcurrency?: number
  nowProvider?: () => Date
  tickerCikMap?: Readonly<Record<string, string>>
}

export type SymbolCatalystErrorCode =
  | 'INVALID_URL'
  | 'DISALLOWED_PROTOCOL'
  | 'DISALLOWED_HOST'
  | 'TOO_MANY_REDIRECTS'
  | 'RESPONSE_TOO_LARGE'
  | 'TIMEOUT'
  | 'ABORTED'
  | 'RATE_LIMITED'
  | 'PROXY_UNREACHABLE'
  | 'NETWORK_ERROR'
  | 'HTTP_ERROR'
  | 'PARSE_ERROR'
  | 'INVALID_PROXY_CONFIG'

export class SymbolCatalystError extends Error {
  public readonly code: SymbolCatalystErrorCode
  public readonly status?: number

  constructor(
    code: SymbolCatalystErrorCode,
    message: string,
    options?: { status?: number; cause?: unknown }
  ) {
    super(message)
    this.name = 'SymbolCatalystError'
    this.code = code
    this.status = options?.status
    if (options?.cause !== undefined) {
      ;(this as { cause?: unknown }).cause = options.cause
    }
  }
}

interface NormalizedHttpResult {
  status: number
  headers: Headers
  finalUrl: string
  text: () => string
  json: <T = unknown>() => T
}

interface SourceFetchOutcome {
  sourceId: string
  ok: boolean
  items: SymbolCatalystItem[]
  errorReason: string | null
}

interface CatalystCacheEntry {
  response: SymbolCatalystResponse
  cachedAtMs: number
}

interface NewsflashSourceOutcome {
  sourceId: MarketNewsflashSourceId
  ok: boolean
  items: MarketNewsflashItem[]
  errorReason: string | null
}

interface NewsflashCacheEntry {
  response: MarketNewsflashResponse
  cachedAtMs: number
}

// ---------------------------------------------------------------------------
// Strict HTTPS Host Allowlist & Helper Utilities
// ---------------------------------------------------------------------------

/**
 * Validates that a URL strictly uses HTTPS on port 443 without credentials and targets
 * an explicitly allowlisted catalyst host (`ALLOWED_CATALYST_HOSTS`).
 */
export function validateAllowedCatalystUrl(rawUrl: string): URL {
  let parsed: URL
  try {
    parsed = new URL(rawUrl.trim())
  } catch {
    throw new SymbolCatalystError('INVALID_URL', `Invalid catalyst URL: ${rawUrl}`)
  }

  if (parsed.protocol !== 'https:') {
    throw new SymbolCatalystError(
      'DISALLOWED_PROTOCOL',
      `Only HTTPS URLs are permitted for catalyst feeds, got "${parsed.protocol}"`
    )
  }

  if (parsed.username !== '' || parsed.password !== '') {
    throw new SymbolCatalystError('DISALLOWED_HOST', 'Credentials in catalyst URLs are forbidden')
  }

  if (parsed.port !== '' && parsed.port !== '443') {
    throw new SymbolCatalystError(
      'DISALLOWED_HOST',
      `Only standard HTTPS port 443 is permitted, got port "${parsed.port}"`
    )
  }

  const hostname = parsed.hostname.toLowerCase()
  if (!ALLOWED_CATALYST_HOSTS.has(hostname)) {
    throw new SymbolCatalystError(
      'DISALLOWED_HOST',
      `Host "${hostname}" is not in the symbol catalyst HTTPS allowlist`
    )
  }

  return parsed
}

function proxyConfigsEqual(a: ProxyConfig, b: ProxyConfig): boolean {
  if (a.mode !== b.mode) return false
  if (a.mode !== 'custom') return true
  return a.protocol === b.protocol && a.host.trim() === b.host.trim() && a.port === b.port
}

function stableShortHash(input: string): string {
  let h = 2166136261
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return (h >>> 0).toString(16).padStart(8, '0')
}

function isQuoteHttpResponse(value: Response | QuoteHttpResponse): value is QuoteHttpResponse {
  return (
    typeof value === 'object' &&
    value !== null &&
    'bytes' in value &&
    typeof value.text === 'function' &&
    typeof value.json === 'function' &&
    !('arrayBuffer' in value)
  )
}

async function readBoundedResponseBytes(
  response: Response,
  maxBytes: number
): Promise<Uint8Array> {
  const contentLengthHeader = response.headers.get('content-length')
  if (contentLengthHeader !== null) {
    const declared = Number.parseInt(contentLengthHeader, 10)
    if (Number.isFinite(declared) && declared > maxBytes) {
      try {
        await response.body?.cancel()
      } catch {
        // Ignore stream cancel error
      }
      throw new SymbolCatalystError(
        'RESPONSE_TOO_LARGE',
        `Catalyst response Content-Length (${declared}B) exceeds ${maxBytes}B cap`
      )
    }
  }

  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    let totalBytes = 0
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (!value || value.byteLength === 0) continue
        totalBytes += value.byteLength
        if (totalBytes > maxBytes) {
          await reader.cancel()
          throw new SymbolCatalystError(
            'RESPONSE_TOO_LARGE',
            `Catalyst response stream exceeded ${maxBytes}B cap`
          )
        }
        chunks.push(value)
      }
    } finally {
      try {
        reader.releaseLock()
      } catch {
        // Ignore
      }
    }
    const merged = new Uint8Array(totalBytes)
    let offset = 0
    for (const chunk of chunks) {
      merged.set(chunk, offset)
      offset += chunk.byteLength
    }
    return merged
  }

  const buffer = new Uint8Array(await response.arrayBuffer())
  if (buffer.byteLength > maxBytes) {
    throw new SymbolCatalystError(
      'RESPONSE_TOO_LARGE',
      `Catalyst response (${buffer.byteLength}B) exceeds ${maxBytes}B cap`
    )
  }
  return buffer
}

class BoundedConcurrencyLimiter {
  private readonly maxConcurrent: number
  private activeCount = 0
  private readonly waitQueue: Array<() => void> = []

  constructor(maxConcurrent: number) {
    this.maxConcurrent = Math.max(1, Math.min(6, Math.trunc(maxConcurrent)))
  }

  public async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.activeCount >= this.maxConcurrent) {
      await new Promise<void>((resolve) => {
        this.waitQueue.push(resolve)
      })
    }
    this.activeCount += 1
    try {
      return await task()
    } finally {
      this.activeCount -= 1
      const next = this.waitQueue.shift()
      if (next) {
        next()
      }
    }
  }
}

function normalizeCik10(raw: string | number): string | null {
  const digits = String(raw).trim().replace(/\D/g, '')
  if (digits.length === 0 || digits.length > 10) return null
  return digits.padStart(10, '0')
}

function parseShanghaiDateTimeToIso(raw: string | undefined, fallbackIso: string): string {
  if (!raw) return fallbackIso
  const trimmed = raw.trim()
  if (trimmed.length === 0) return fallbackIso

  // Match "YYYY-MM-DD HH:mm:ss" or "YYYY-MM-DD HH:mm:ss:SSS"
  const dtMatch = /^(\d{4}-\d{2}-\d{2})[T\s](\d{2}:\d{2}:\d{2})/.exec(trimmed)
  if (dtMatch) {
    const parsed = Date.parse(`${dtMatch[1]}T${dtMatch[2]}+08:00`)
    if (!Number.isNaN(parsed)) {
      return new Date(parsed).toISOString()
    }
  }

  const dateOnlyMatch = /^(\d{4}-\d{2}-\d{2})$/.exec(trimmed)
  if (dateOnlyMatch) {
    const parsed = Date.parse(`${dateOnlyMatch[1]}T00:00:00+08:00`)
    if (!Number.isNaN(parsed)) {
      return new Date(parsed).toISOString()
    }
  }

  const fallbackParsed = Date.parse(trimmed)
  if (!Number.isNaN(fallbackParsed)) {
    return new Date(fallbackParsed).toISOString()
  }
  return fallbackIso
}

function parseIsoDateToUtcIso(raw: string | undefined, fallbackIso: string): string {
  if (!raw) return fallbackIso
  const trimmed = raw.trim()
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const parsed = Date.parse(`${trimmed}T00:00:00.000Z`)
    if (!Number.isNaN(parsed)) {
      return new Date(parsed).toISOString()
    }
  }
  const parsed = Date.parse(trimmed)
  if (!Number.isNaN(parsed)) {
    return new Date(parsed).toISOString()
  }
  return fallbackIso
}

function isValidRssOrAtomDocument(xmlText: string): boolean {
  assertSafeXmlNoDtd(xmlText)
  // Strip XML declarations and comments to verify genuine RSS/Atom root or container
  const stripped = xmlText
    .replace(/<\?[\s\S]*?\?>/g, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .trim()
  return /<(?:[\w-]+:)?(rss|feed|rdf|channel)\b/i.test(stripped)
}

// ---------------------------------------------------------------------------
// Deterministic Bilingual Catalyst Category & Sentiment Classifiers
// ---------------------------------------------------------------------------

const RISK_NOTICE_RE =
  /风险提示|立案调查|行政处罚|退市|警示函|监管函|问询函|违规|诉讼|仲裁|业绩预亏|预减|商誉减值|股份冻结|终止上市|停牌核查|减持计划|异常波动|\b(restatement|non-reliance|investigation|lawsuit|litigation|delisting|bankruptcy|going concern|default|downgrade|recall|impairment|subpoena|layoff|warning)\b/i

const DIVIDEND_RE =
  /分红|派息|权益分派|利润分配|股息|派发现金|送转|\b(dividend|ex-dividend|cash distribution|special distribution|payout)\b/i

const EARNINGS_RE =
  /业绩预告|业绩快报|年度报告|半年度报告|季度报告|一季报|中报|三季报|年报|财报|净利润|营业收入|\b(10-K|10-Q|20-F|earnings|quarterly results|annual report|financial results|eps|revenue|guidance|fiscal\s+q[1-4]|q[1-4]\s+results)\b/i

const CAUTION_SENTIMENT_RE =
  /风险|预亏|预减|亏损|下滑|下降|减持|诉讼|仲裁|处罚|立案|调查|违约|退市|警示|问询|下调|冻结|终止|质押|异常波动|\b(risk|miss|misses|missed|loss|decline|drop|downgrade|cut|cuts|dividend cut|suspends dividend|warning|lawsuit|probe|investigation|recall|weak|restatement|impairment|delisting|bankruptcy|layoff)\b/i

const POSITIVE_SENTIMENT_RE =
  /预增|扭亏|增长|回购|增持|分红|派息|权益分派|利润分配|中标|获批|突破|创新高|签约|\b(beat|beats|surge|raises guidance|raised guidance|raises dividend|raised dividend|boosts dividend|higher dividend|higher payout|special dividend|dividend increase|buyback|repurchase|upgrade|upgraded|record revenue|approval|approved|contract win|outperform|strong demand)\b/i

export function classifyCatalystCategory(params: {
  title: string
  summary?: string
  columnNames?: readonly string[]
  secForm?: string
  secItems?: readonly string[]
  sourceKind: 'eastmoney_ann' | 'sec_edgar' | 'yahoo_rss'
}): SymbolCatalystCategory {
  const combined = `${params.title} ${params.summary ?? ''} ${(params.columnNames ?? []).join(' ')}`
  const formUpper = (params.secForm ?? '').trim().toUpperCase()
  const secItems = params.secItems ?? []

  if (
    secItems.includes('4.02') ||
    secItems.includes('3.01') ||
    secItems.includes('1.03') ||
    secItems.includes('2.06') ||
    RISK_NOTICE_RE.test(combined)
  ) {
    return 'risk_notice'
  }

  if (DIVIDEND_RE.test(combined)) {
    return 'dividend'
  }

  if (
    formUpper === '10-K' ||
    formUpper === '10-K/A' ||
    formUpper === '10-Q' ||
    formUpper === '10-Q/A' ||
    formUpper === '20-F' ||
    formUpper === '20-F/A' ||
    secItems.includes('2.02') ||
    EARNINGS_RE.test(combined)
  ) {
    return 'earnings'
  }

  if (params.sourceKind === 'eastmoney_ann' || params.sourceKind === 'sec_edgar') {
    return 'filing'
  }

  return 'news'
}

export function classifyCatalystSentiment(params: {
  title: string
  summary?: string
  category: SymbolCatalystCategory
}): SymbolCatalystSentimentHint {
  if (params.category === 'risk_notice') {
    return 'caution'
  }
  const combined = `${params.title} ${params.summary ?? ''}`
  if (CAUTION_SENTIMENT_RE.test(combined)) {
    return 'caution'
  }
  if (POSITIVE_SENTIMENT_RE.test(combined)) {
    return 'positive'
  }
  return 'neutral'
}

/**
 * Computes a deterministic aggregate sentiment summary across catalyst or newsflash items.
 * Returns `overallTone: 'unavailable'` when no items are present, `'mixed'` when both positive
 * and caution signals co-exist, and `'positive' | 'caution' | 'neutral'` otherwise.
 */
export function summarizeCatalystSentiment(
  items: ReadonlyArray<{ sentimentHint?: SymbolCatalystSentimentHint }>
): CatalystSentimentSummary {
  if (items.length === 0) {
    return {
      positiveCount: 0,
      cautionCount: 0,
      neutralCount: 0,
      overallTone: 'unavailable'
    }
  }

  let positiveCount = 0
  let cautionCount = 0
  let neutralCount = 0

  for (const item of items) {
    if (item.sentimentHint === 'positive') {
      positiveCount += 1
    } else if (item.sentimentHint === 'caution') {
      cautionCount += 1
    } else {
      neutralCount += 1
    }
  }

  let overallTone: CatalystOverallTone
  if (positiveCount > 0 && cautionCount > 0) {
    overallTone = 'mixed'
  } else if (positiveCount > 0) {
    overallTone = 'positive'
  } else if (cautionCount > 0) {
    overallTone = 'caution'
  } else {
    overallTone = 'neutral'
  }

  return {
    positiveCount,
    cautionCount,
    neutralCount,
    overallTone
  }
}

function resolveYahooRssSymbol(rawSymbol: string, canonical: string, market: Market): string | null {
  if (canonical.length === 0) return null
  const identity = normalizeInstrumentIdentity({ symbol: rawSymbol, market })
  switch (market) {
    case 'CN_A':
    case 'CN_ETF': {
      if (!/^\d{6}$/.test(canonical)) return null
      if (identity.exchange === 'SH') return `${canonical}.SS`
      if (identity.exchange === 'SZ') return `${canonical}.SZ`
      return null
    }
    case 'HK':
    case 'US':
    case 'JP':
    case 'KR':
      return buildYahooSymbolFromIdentity(identity)
    default:
      return null
  }
}

function cloneCatalystResponse(response: SymbolCatalystResponse): SymbolCatalystResponse {
  return {
    ...response,
    items: response.items.map((item) => ({ ...item })),
    sourcesTried: [...response.sourcesTried],
    catalystSentimentSummary: { ...response.catalystSentimentSummary },
    ...(response.marketNewsflash
      ? { marketNewsflash: response.marketNewsflash.map((item) => ({ ...item })) }
      : {})
  }
}

function cloneNewsflashResponse(response: MarketNewsflashResponse): MarketNewsflashResponse {
  return {
    ...response,
    items: response.items.map((item) => ({ ...item })),
    sentimentSummary: { ...response.sentimentSummary },
    sourcesTried: [...response.sourcesTried]
  }
}

interface EastMoney724NewsItem {
  code?: string
  title?: string
  summary?: string
  showTime?: string
  url?: string
  titleColor?: string
  level?: number | string
  isImportant?: boolean | number
}

interface EastMoney724Response {
  code?: string | number
  success?: number | boolean
  message?: string
  error?: string
  data?: {
    fastNewsList?: EastMoney724NewsItem[]
    list?: EastMoney724NewsItem[]
  } | null
}

// ---------------------------------------------------------------------------
// SymbolCatalystService
// ---------------------------------------------------------------------------

interface EastMoneyAnnouncementItem {
  art_code?: string
  title?: string
  title_ch?: string
  notice_date?: string
  display_time?: string
  columns?: Array<{ column_code?: string; column_name?: string }>
  codes?: Array<{ stock_code?: string; short_name?: string }>
}

interface EastMoneyAnnouncementResponse {
  success?: number | boolean
  error?: string
  data?: {
    list?: EastMoneyAnnouncementItem[]
    total_hits?: number
  } | null
}

interface SecSubmissionsResponse {
  cik?: string
  name?: string
  filings?: {
    recent?: {
      form?: string[]
      accessionNumber?: string[]
      filingDate?: string[]
      reportDate?: string[]
      primaryDocument?: string[]
      primaryDocDescription?: string[]
      items?: Array<string[] | string>
    }
  }
}

interface SecCompanyTickerEntry {
  cik_str?: number | string
  ticker?: string
  title?: string
}

export class SymbolCatalystService {
  private readonly session?: ElectronSessionLike
  private readonly sessionClient?: SymbolCatalystServiceOptions['sessionClient']
  private readonly fetchImpl?: SymbolCatalystFetchImpl
  private readonly cacheTtlMs: number
  private readonly newsflashCacheTtlMs: number
  private readonly timeoutMs: number
  private readonly nowProvider: () => Date
  private readonly limiter: BoundedConcurrencyLimiter
  private readonly customTickerCikMap: Map<string, string>

  private desiredProxyConfig: ProxyConfig
  private confirmedProxyConfig: ProxyConfig | null
  private paused = false
  private pendingProxyOps = 0
  private readonly inFlightControllers = new Set<AbortController>()
  private proxySwitchChain: Promise<void> = Promise.resolve()

  private readonly cache = new Map<string, CatalystCacheEntry>()
  private readonly newsflashCache = new Map<MarketNewsflashScope, NewsflashCacheEntry>()
  private secTickerDirectory: { map: Map<string, string>; fetchedAtMs: number } | null = null

  constructor(options: SymbolCatalystServiceOptions) {
    if (!options.fetchImpl && !options.session && !options.sessionClient) {
      throw new Error('SymbolCatalystService requires session, sessionClient, or fetchImpl')
    }
    this.session = options.session
    this.sessionClient = options.sessionClient
    this.fetchImpl = options.fetchImpl
    this.cacheTtlMs = Math.max(0, options.cacheTtlMs ?? SYMBOL_CATALYST_TTL_MS)
    this.newsflashCacheTtlMs = Math.max(0, options.newsflashCacheTtlMs ?? MARKET_NEWSFLASH_TTL_MS)
    this.timeoutMs = Math.max(500, options.timeoutMs ?? DEFAULT_CATALYST_TIMEOUT_MS)
    this.nowProvider = options.nowProvider ?? (() => new Date())
    this.limiter = new BoundedConcurrencyLimiter(
      options.maxConcurrency ?? DEFAULT_CATALYST_MAX_CONCURRENCY
    )

    this.desiredProxyConfig = options.initialProxyConfig
      ? { ...options.initialProxyConfig }
      : { ...DEFAULT_APP_SETTINGS.proxy }
    this.confirmedProxyConfig =
      this.desiredProxyConfig.mode === 'custom' ? null : { ...this.desiredProxyConfig }

    this.customTickerCikMap = new Map<string, string>()
    if (options.tickerCikMap) {
      for (const [ticker, rawCik] of Object.entries(options.tickerCikMap)) {
        const normalized = normalizeCik10(rawCik)
        if (normalized) {
          this.customTickerCikMap.set(ticker.trim().toUpperCase(), normalized)
        }
      }
    }
  }

  public isProxyReady(): boolean {
    if (this.session) {
      return (
        this.confirmedProxyConfig !== null &&
        proxyConfigsEqual(this.confirmedProxyConfig, this.desiredProxyConfig)
      )
    }
    if (this.sessionClient?.isProxyReady) {
      return this.sessionClient.isProxyReady()
    }
    return true
  }

  public abortAllInFlight(): void {
    const controllers = Array.from(this.inFlightControllers)
    this.inFlightControllers.clear()
    for (const controller of controllers) {
      try {
        controller.abort(
          new SymbolCatalystError('ABORTED', 'Catalyst request aborted due to proxy update')
        )
      } catch {
        // Ignore already aborted
      }
    }
  }

  public updateProxyConfig(nextConfig: ProxyConfig): Promise<void> {
    if (!this.session) {
      this.desiredProxyConfig = { ...nextConfig }
      this.confirmedProxyConfig = { ...nextConfig }
      return Promise.resolve()
    }

    this.desiredProxyConfig = { ...nextConfig }
    this.confirmedProxyConfig = null

    let electronProxy: ElectronProxyConfig
    try {
      electronProxy = toElectronProxyConfig(nextConfig)
    } catch (err) {
      return Promise.reject(
        new SymbolCatalystError(
          'INVALID_PROXY_CONFIG',
          err instanceof Error ? err.message : 'Invalid proxy configuration',
          { cause: err }
        )
      )
    }

    const session = this.session
    this.pendingProxyOps += 1
    this.paused = true

    const task = this.proxySwitchChain.then(async () => {
      try {
        this.abortAllInFlight()
        await session.closeAllConnections()
        await session.setProxy(electronProxy)
        this.confirmedProxyConfig = { ...nextConfig }
      } catch (err) {
        this.confirmedProxyConfig = null
        throw new SymbolCatalystError(
          'PROXY_UNREACHABLE',
          err instanceof Error
            ? `Failed to apply ${nextConfig.mode} proxy (${err.message})`
            : `Failed to apply ${nextConfig.mode} proxy`,
          { cause: err }
        )
      } finally {
        this.pendingProxyOps = Math.max(0, this.pendingProxyOps - 1)
        if (this.pendingProxyOps === 0) {
          this.paused = false
        }
      }
    })

    this.proxySwitchChain = task.then(
      () => undefined,
      () => undefined
    )
    return task
  }

  public clearCache(): void {
    this.cache.clear()
    this.newsflashCache.clear()
    this.secTickerDirectory = null
  }

  public trimIdleCaches(): void {
    this.secTickerDirectory = null
  }

  public getCachedCatalysts(symbol: string, market: Market): SymbolCatalystResponse | null {
    const canonical = canonicalizeSymbol(symbol, market)
    const entry = this.cache.get(`${market}:${canonical}`)
    if (!entry) return null
    if (this.nowProvider().getTime() - entry.cachedAtMs >= this.cacheTtlMs) {
      return null
    }
    return cloneCatalystResponse(entry.response)
  }

  public getCachedMarketNewsflash(
    scope: MarketNewsflashScope = 'all',
    windowHours: number = DEFAULT_NEWSFLASH_WINDOW_HOURS
  ): MarketNewsflashResponse | null {
    const cacheKey = `${scope}:${Math.max(1, Math.min(168, Math.trunc(windowHours)))}` as MarketNewsflashScope
    const entry = this.newsflashCache.get(cacheKey) ?? this.newsflashCache.get(scope)
    if (!entry) return null
    if (this.nowProvider().getTime() - entry.cachedAtMs >= this.newsflashCacheTtlMs) {
      return null
    }
    return cloneNewsflashResponse(entry.response)
  }

  private async maybeAttachFailOpenNewsflash(
    response: SymbolCatalystResponse,
    input: GetSymbolCatalystsInput
  ): Promise<SymbolCatalystResponse> {
    if (input.includeMarketNewsflash !== true) {
      return response
    }
    try {
      const scope: MarketNewsflashScope =
        input.market === 'CN_A' || input.market === 'CN_ETF' ? 'cn' : 'global'
      const nf = await this.getMarketNewsflash({
        scope,
        limit: 5,
        signal: input.signal
      })
      if (nf.items.length > 0) {
        return {
          ...response,
          marketNewsflash: nf.items
        }
      }
    } catch {
      // Strictly fail-open: market newsflash failures must NEVER degrade symbol catalysts
    }
    return response
  }

  public async getSymbolCatalysts(
    input: GetSymbolCatalystsInput
  ): Promise<SymbolCatalystResponse> {
    const now = this.nowProvider()
    const nowMs = now.getTime()
    const fetchedAt = now.toISOString()
    const canonical = canonicalizeSymbol(input.symbol, input.market)
    const limit = Math.max(1, Math.min(50, Math.trunc(input.limit ?? DEFAULT_CATALYST_LIMIT)))
    const cacheKey = `${input.market}:${canonical}`
    const cached = this.cache.get(cacheKey)

    if (!input.forceRefresh && cached && nowMs - cached.cachedAtMs < this.cacheTtlMs) {
      const cloned = cloneCatalystResponse(cached.response)
      cloned.items = cloned.items.slice(0, limit)
      cloned.catalystSentimentSummary = summarizeCatalystSentiment(cloned.items)
      return this.maybeAttachFailOpenNewsflash(cloned, input)
    }

    const sourcesTried: string[] = []
    const outcomes: SourceFetchOutcome[] = []

    if (input.market === 'CN_A' || input.market === 'CN_ETF') {
      sourcesTried.push('eastmoney_ann')
      const annOutcome = await this.fetchEastMoneyAnnouncements(
        canonical,
        fetchedAt,
        input.signal
      )
      outcomes.push(annOutcome)

      // Safe fallback to Yahoo Finance symbol RSS ONLY when EastMoney official endpoint fails
      if (!annOutcome.ok) {
        const yahooTicker = resolveYahooRssSymbol(input.symbol, canonical, input.market)
        if (yahooTicker) {
          sourcesTried.push('yahoo_rss')
          const rssOutcome = await this.fetchYahooSymbolRss(
            yahooTicker,
            fetchedAt,
            input.signal
          )
          outcomes.push(rssOutcome)
        }
      }
    } else if (input.market === 'US') {
      const yahooTicker = resolveYahooRssSymbol(input.symbol, canonical, input.market)
      const tasks: Array<Promise<SourceFetchOutcome>> = []

      sourcesTried.push('sec_edgar')
      tasks.push(this.fetchSecEdgarFilings(canonical, fetchedAt, input.signal))

      if (yahooTicker) {
        sourcesTried.push('yahoo_rss')
        tasks.push(this.fetchYahooSymbolRss(yahooTicker, fetchedAt, input.signal))
      }

      const settled = await Promise.all(tasks)
      outcomes.push(...settled)
    } else if (input.market === 'HK' || input.market === 'JP' || input.market === 'KR') {
      const yahooTicker = resolveYahooRssSymbol(input.symbol, canonical, input.market)
      if (yahooTicker) {
        sourcesTried.push('yahoo_rss')
        outcomes.push(await this.fetchYahooSymbolRss(yahooTicker, fetchedAt, input.signal))
      } else {
        outcomes.push({
          sourceId: 'yahoo_rss',
          ok: false,
          items: [],
          errorReason: `Cannot derive Yahoo ticker for ${input.market}:${canonical}`
        })
      }
    } else {
      return this.maybeAttachFailOpenNewsflash(
        {
          symbol: canonical,
          market: input.market,
          status: 'not_applicable',
          items: [],
          sourcesTried: [],
          degradedReason: null,
          fetchedAt,
          catalystSentimentSummary: summarizeCatalystSentiment([])
        },
        input
      )
    }

    // Merge & deduplicate items across sources, newest first
    const dedupMap = new Map<string, SymbolCatalystItem>()
    for (const outcome of outcomes) {
      if (!outcome.ok) continue
      for (const item of outcome.items) {
        const dedupKey = `${item.url.toLowerCase()}::${item.title.toLowerCase()}`
        if (!dedupMap.has(dedupKey)) {
          dedupMap.set(dedupKey, item)
        }
      }
    }

    const mergedItems = Array.from(dedupMap.values()).sort((a, b) =>
      b.publishedAt.localeCompare(a.publishedAt)
    )

    const failedOutcomes = outcomes.filter((o) => !o.ok)
    const succeededOutcomes = outcomes.filter((o) => o.ok)
    const failureSummary =
      failedOutcomes.length > 0
        ? failedOutcomes
            .map((o) => `${o.sourceId}: ${o.errorReason ?? 'request failed'}`)
            .join('; ')
        : null

    if (mergedItems.length > 0) {
      const response: SymbolCatalystResponse = {
        symbol: canonical,
        market: input.market,
        status: 'ok',
        items: mergedItems,
        sourcesTried,
        degradedReason: failureSummary ? `Partial source failure (${failureSummary})` : null,
        fetchedAt,
        catalystSentimentSummary: summarizeCatalystSentiment(mergedItems)
      }
      this.storeInCache(cacheKey, response, nowMs)
      const cloned = cloneCatalystResponse(response)
      cloned.items = cloned.items.slice(0, limit)
      cloned.catalystSentimentSummary = summarizeCatalystSentiment(cloned.items)
      return this.maybeAttachFailOpenNewsflash(cloned, input)
    }

    // CRITICAL: Only report `empty_confirmed` when ZERO upstream sources failed and at least one succeeded!
    if (failedOutcomes.length === 0 && succeededOutcomes.length > 0) {
      const response: SymbolCatalystResponse = {
        symbol: canonical,
        market: input.market,
        status: 'empty_confirmed',
        items: [],
        sourcesTried,
        degradedReason: null,
        fetchedAt,
        catalystSentimentSummary: summarizeCatalystSentiment([])
      }
      this.storeInCache(cacheKey, response, nowMs)
      return this.maybeAttachFailOpenNewsflash(cloneCatalystResponse(response), input)
    }

    // Upstream failure with 0 live items: serve offline cache if available, otherwise report `source_failed`
    if (cached && (cached.response.status === 'ok' || cached.response.status === 'empty_confirmed')) {
      const offlineItems = cached.response.items.slice(0, limit).map((item) => ({ ...item }))
      const offlineResponse: SymbolCatalystResponse = {
        symbol: canonical,
        market: input.market,
        status: 'offline_cache',
        items: offlineItems,
        sourcesTried,
        degradedReason: failureSummary
          ? `Live catalyst refresh failed (${failureSummary}); serving cached snapshot`
          : 'Live catalyst refresh failed; serving cached snapshot',
        fetchedAt: cached.response.fetchedAt,
        catalystSentimentSummary: summarizeCatalystSentiment(offlineItems)
      }
      return this.maybeAttachFailOpenNewsflash(offlineResponse, input)
    }

    return this.maybeAttachFailOpenNewsflash(
      {
        symbol: canonical,
        market: input.market,
        status: 'source_failed',
        items: [],
        sourcesTried,
        degradedReason: failureSummary ?? 'All upstream catalyst sources failed',
        fetchedAt,
        catalystSentimentSummary: summarizeCatalystSentiment([])
      },
      input
    )
  }

  /**
   * Zero-API-key 48h real public financial newsflash aggregator:
   * pulls Sina 7x24 (`zhibo.sina.com.cn`, paginated up to 4 pages) + EastMoney 7x24 + Yahoo Finance RSS,
   * strictly deduplicates across sources, and filters strictly to the requested rolling window (`windowHours: 48`,
   * default `limit: 80`). Zero fake static timestamped fallback items!
   */
  public async getMarketNewsflash(
    input?: GetMarketNewsflashInput
  ): Promise<MarketNewsflashResponse> {
    const now = this.nowProvider()
    const nowMs = now.getTime()
    const fetchedAt = now.toISOString()
    const scope: MarketNewsflashScope = input?.scope ?? 'all'
    const limit = Math.max(1, Math.min(150, Math.trunc(input?.limit ?? DEFAULT_NEWSFLASH_LIMIT)))
    const windowHours = Math.max(
      1,
      Math.min(168, Math.trunc(input?.windowHours ?? DEFAULT_NEWSFLASH_WINDOW_HOURS))
    )
    const minPublishedMs = nowMs - windowHours * 3600_000
    const maxPublishedMs = nowMs + 15 * 60_000
    const cacheKey = `${scope}:${windowHours}` as MarketNewsflashScope
    const cached = this.newsflashCache.get(cacheKey)

    if (!input?.forceRefresh && cached && nowMs - cached.cachedAtMs < this.newsflashCacheTtlMs) {
      const cloned = cloneNewsflashResponse(cached.response)
      cloned.items = cloned.items.slice(0, limit)
      cloned.sentimentSummary = summarizeCatalystSentiment(cloned.items)
      return cloned
    }

    const sourcesTried: MarketNewsflashSourceId[] = []
    const tasks: Array<Promise<NewsflashSourceOutcome>> = []

    if (scope === 'all' || scope === 'cn') {
      sourcesTried.push('sina_724')
      tasks.push(this.fetchSina724Newsflash(fetchedAt, minPublishedMs, input?.signal))
      sourcesTried.push('eastmoney_724')
      tasks.push(this.fetchEastMoney724Newsflash(fetchedAt, nowMs, input?.signal))
    }
    if (scope === 'all' || scope === 'global') {
      sourcesTried.push('yahoo_market_rss')
      tasks.push(this.fetchYahooMarketRssNewsflash(fetchedAt, input?.signal))
    }

    const outcomes = await Promise.all(tasks)

    const dedupMap = new Map<string, MarketNewsflashItem>()
    const seenNormalizedTitles = new Set<string>()
    for (const outcome of outcomes) {
      if (!outcome.ok) continue
      for (const item of outcome.items) {
        const pubMs = Date.parse(item.publishedAt)
        if (!Number.isFinite(pubMs) || pubMs < minPublishedMs || pubMs > maxPublishedMs) {
          continue
        }
        const normTitle = item.title
          .toLowerCase()
          .replace(/[\s\p{P}\p{S}]+/gu, '')
          .slice(0, 72)
        if (normTitle.length >= 10 && seenNormalizedTitles.has(normTitle)) {
          continue
        }
        const key = `${item.source}::${item.url.toLowerCase()}::${item.title.toLowerCase()}`
        if (!dedupMap.has(key)) {
          dedupMap.set(key, item)
          if (normTitle.length >= 10) seenNormalizedTitles.add(normTitle)
        }
      }
    }

    const mergedItems = Array.from(dedupMap.values()).sort((a, b) =>
      b.publishedAt.localeCompare(a.publishedAt)
    )

    const failedOutcomes = outcomes.filter((o) => !o.ok)
    const succeededOutcomes = outcomes.filter((o) => o.ok)
    const failureSummary =
      failedOutcomes.length > 0
        ? failedOutcomes
            .map((o) => `${o.sourceId}: ${o.errorReason ?? 'request failed'}`)
            .join('; ')
        : null

    if (mergedItems.length > 0) {
      const response: MarketNewsflashResponse = {
        scope,
        status: 'ok',
        items: mergedItems,
        sentimentSummary: summarizeCatalystSentiment(mergedItems),
        sourcesTried,
        degradedReason: failureSummary ? `Partial newsflash source failure (${failureSummary})` : null,
        fetchedAt
      }
      this.newsflashCache.set(cacheKey, { response: cloneNewsflashResponse(response), cachedAtMs: nowMs })
      const cloned = cloneNewsflashResponse(response)
      cloned.items = cloned.items.slice(0, limit)
      cloned.sentimentSummary = summarizeCatalystSentiment(cloned.items)
      return cloned
    }

    if (failedOutcomes.length === 0 && succeededOutcomes.length > 0) {
      const response: MarketNewsflashResponse = {
        scope,
        status: 'empty_confirmed',
        items: [],
        sentimentSummary: summarizeCatalystSentiment([]),
        sourcesTried,
        degradedReason: null,
        fetchedAt
      }
      this.newsflashCache.set(cacheKey, { response: cloneNewsflashResponse(response), cachedAtMs: nowMs })
      return cloneNewsflashResponse(response)
    }

    if (cached && (cached.response.status === 'ok' || cached.response.status === 'empty_confirmed')) {
      const offlineItems = cached.response.items.slice(0, limit).map((item) => ({ ...item }))
      return {
        scope,
        status: 'offline_cache',
        items: offlineItems,
        sentimentSummary: summarizeCatalystSentiment(offlineItems),
        sourcesTried,
        degradedReason: failureSummary
          ? `Live newsflash refresh failed (${failureSummary}); serving cached snapshot`
          : 'Live newsflash refresh failed; serving cached snapshot',
        fetchedAt: cached.response.fetchedAt
      }
    }

    return {
      scope,
      status: 'source_failed',
      items: [],
      sentimentSummary: summarizeCatalystSentiment([]),
      sourcesTried,
      degradedReason: failureSummary ?? 'All upstream market newsflash sources failed',
      fetchedAt
    }
  }

  private storeInCache(key: string, response: SymbolCatalystResponse, cachedAtMs: number): void {
    if (this.cache.has(key)) {
      this.cache.delete(key)
    } else if (this.cache.size >= MAX_CACHE_ENTRIES) {
      const oldestKey = this.cache.keys().next().value
      if (oldestKey !== undefined) {
        this.cache.delete(oldestKey)
      }
    }
    this.cache.set(key, {
      response: cloneCatalystResponse(response),
      cachedAtMs
    })
  }

  // -------------------------------------------------------------------------
  // Guarded HTTPS Transport (Strict Allowlist + Proxy Guard + Concurrency Cap)
  // -------------------------------------------------------------------------

  private async fetchGuarded(
    rawUrl: string,
    opts?: {
      headers?: Record<string, string>
      maxBytes?: number
      signal?: AbortSignal
    }
  ): Promise<NormalizedHttpResult> {
    const initialValidated = validateAllowedCatalystUrl(rawUrl).toString()

    return this.limiter.run(async () => {
      const maxBytes = opts?.maxBytes ?? MAX_CATALYST_RESPONSE_BYTES
      const timeoutMs = this.timeoutMs

      if (this.session) {
        if (this.paused) {
          throw new SymbolCatalystError(
            'ABORTED',
            'Catalyst session is paused while proxy configuration is changing'
          )
        }
        if (!this.isProxyReady()) {
          throw new SymbolCatalystError(
            'PROXY_UNREACHABLE',
            `Proxy configuration (${this.desiredProxyConfig.mode}) is not confirmed active; refusing outbound request`
          )
        }
      } else if (this.sessionClient) {
        if (this.sessionClient.isPaused?.()) {
          throw new SymbolCatalystError(
            'ABORTED',
            'Quote session is paused while proxy configuration is changing'
          )
        }
        if (this.sessionClient.isProxyReady && !this.sessionClient.isProxyReady()) {
          throw new SymbolCatalystError(
            'PROXY_UNREACHABLE',
            'Proxy configuration is not confirmed active; refusing outbound catalyst request'
          )
        }
      }

      const controller = new AbortController()
      this.inFlightControllers.add(controller)

      let timedOut = false
      const timer = setTimeout(() => {
        timedOut = true
        controller.abort(
          new SymbolCatalystError('TIMEOUT', `Catalyst request timed out after ${timeoutMs}ms`)
        )
      }, timeoutMs)

      const onExternalAbort = (): void => {
        controller.abort(opts?.signal?.reason)
      }
      if (opts?.signal) {
        if (opts.signal.aborted) {
          onExternalAbort()
        } else {
          opts.signal.addEventListener('abort', onExternalAbort, { once: true })
        }
      }

      try {
        let currentUrl = initialValidated
        let redirects = 0

        while (true) {
          const requestHeaders: Record<string, string> = {
            Accept: 'application/json, application/rss+xml, application/xml, text/xml, */*',
            'User-Agent': `${APP_USER_AGENT} (Windows Desktop)`,
            ...(opts?.headers ?? {})
          }

          if (this.fetchImpl) {
            let rawRes: Response | QuoteHttpResponse
            try {
              rawRes = await this.fetchImpl(currentUrl, {
                headers: requestHeaders,
                signal: controller.signal,
                timeoutMs
              })
            } catch (err) {
              throw this.wrapTransportError(err, timedOut, controller.signal.aborted)
            }

            if (REDIRECT_STATUSES.has(rawRes.status)) {
              const location = rawRes.headers.get('location')
              if (!isQuoteHttpResponse(rawRes)) {
                await rawRes.body?.cancel().catch(() => undefined)
              }
              if (!location) {
                throw new SymbolCatalystError(
                  'HTTP_ERROR',
                  `Redirect status ${rawRes.status} missing Location header`,
                  { status: rawRes.status }
                )
              }
              redirects += 1
              if (redirects > MAX_CATALYST_REDIRECTS) {
                throw new SymbolCatalystError(
                  'TOO_MANY_REDIRECTS',
                  `Exceeded maximum redirects (${MAX_CATALYST_REDIRECTS})`,
                  { status: rawRes.status }
                )
              }
              const nextUrl = new URL(location, currentUrl).toString()
              currentUrl = validateAllowedCatalystUrl(nextUrl).toString()
              continue
            }

            if (rawRes.status === 429) {
              if (!isQuoteHttpResponse(rawRes)) {
                await rawRes.body?.cancel().catch(() => undefined)
              }
              throw new SymbolCatalystError('RATE_LIMITED', 'Upstream catalyst source rate limited (HTTP 429)', {
                status: 429
              })
            }

            if (isQuoteHttpResponse(rawRes)) {
              if (rawRes.bytes.byteLength > maxBytes) {
                throw new SymbolCatalystError(
                  'RESPONSE_TOO_LARGE',
                  `Catalyst response (${rawRes.bytes.byteLength}B) exceeds ${maxBytes}B cap`
                )
              }
              return {
                status: rawRes.status,
                headers: rawRes.headers,
                finalUrl: rawRes.finalUrl || currentUrl,
                text: () => rawRes.text('utf-8'),
                json: <T = unknown>() => rawRes.json<T>()
              }
            }

            const bytes = await readBoundedResponseBytes(rawRes, maxBytes)
            return {
              status: rawRes.status,
              headers: rawRes.headers,
              finalUrl: currentUrl,
              text: () => new TextDecoder('utf-8').decode(bytes),
              json: <T = unknown>() => JSON.parse(new TextDecoder('utf-8').decode(bytes)) as T
            }
          }

          if (this.session) {
            const activeProxyMode = this.desiredProxyConfig.mode
            let response: Response
            try {
              response = await this.session.fetch(currentUrl, {
                method: 'GET',
                redirect: 'manual',
                headers: requestHeaders,
                signal: controller.signal
              })
            } catch (err) {
              throw this.wrapTransportError(
                err,
                timedOut,
                controller.signal.aborted,
                activeProxyMode === 'custom'
              )
            }

            if (REDIRECT_STATUSES.has(response.status)) {
              const location = response.headers.get('location')
              await response.body?.cancel().catch(() => undefined)
              if (!location) {
                throw new SymbolCatalystError(
                  'HTTP_ERROR',
                  `Redirect status ${response.status} missing Location header`,
                  { status: response.status }
                )
              }
              redirects += 1
              if (redirects > MAX_CATALYST_REDIRECTS) {
                throw new SymbolCatalystError(
                  'TOO_MANY_REDIRECTS',
                  `Exceeded maximum redirects (${MAX_CATALYST_REDIRECTS})`,
                  { status: response.status }
                )
              }
              const nextUrl = new URL(location, currentUrl).toString()
              currentUrl = validateAllowedCatalystUrl(nextUrl).toString()
              continue
            }

            if (activeProxyMode === 'custom' && response.status === 407) {
              await response.body?.cancel().catch(() => undefined)
              throw new SymbolCatalystError(
                'PROXY_UNREACHABLE',
                'Custom proxy requires authentication (HTTP 407); no direct fallback',
                { status: 407 }
              )
            }

            if (response.status === 429) {
              await response.body?.cancel().catch(() => undefined)
              throw new SymbolCatalystError('RATE_LIMITED', 'Upstream catalyst source rate limited (HTTP 429)', {
                status: 429
              })
            }

            const bytes = await readBoundedResponseBytes(response, maxBytes)
            return {
              status: response.status,
              headers: response.headers,
              finalUrl: currentUrl,
              text: () => new TextDecoder('utf-8').decode(bytes),
              json: <T = unknown>() => JSON.parse(new TextDecoder('utf-8').decode(bytes)) as T
            }
          }

          // Fallback branch: injected QuoteSessionClient-compatible transport
          let quoteRes: QuoteHttpResponse
          try {
            quoteRes = await this.sessionClient!.fetch(currentUrl, {
              headers: requestHeaders,
              timeoutMs,
              maxBytes,
              signal: controller.signal
            })
          } catch (err) {
            throw this.wrapTransportError(err, timedOut, controller.signal.aborted)
          }

          return {
            status: quoteRes.status,
            headers: quoteRes.headers,
            finalUrl: quoteRes.finalUrl || currentUrl,
            text: () => quoteRes.text('utf-8'),
            json: <T = unknown>() => quoteRes.json<T>()
          }
        }
      } finally {
        clearTimeout(timer)
        this.inFlightControllers.delete(controller)
        if (opts?.signal) {
          opts.signal.removeEventListener('abort', onExternalAbort)
        }
      }
    })
  }

  private wrapTransportError(
    err: unknown,
    timedOut: boolean,
    aborted: boolean,
    isCustomProxy = false
  ): SymbolCatalystError {
    if (err instanceof SymbolCatalystError) return err
    if (timedOut) {
      if (isCustomProxy) {
        return new SymbolCatalystError(
          'PROXY_UNREACHABLE',
          `Custom proxy timed out after ${this.timeoutMs}ms (no silent direct fallback)`,
          { cause: err }
        )
      }
      return new SymbolCatalystError('TIMEOUT', `Catalyst request timed out after ${this.timeoutMs}ms`, {
        cause: err
      })
    }
    if (aborted) {
      return new SymbolCatalystError('ABORTED', 'Catalyst request aborted', { cause: err })
    }
    if (isCustomProxy) {
      return new SymbolCatalystError(
        'PROXY_UNREACHABLE',
        'Custom proxy connection failed; refusing silent direct fallback',
        { cause: err }
      )
    }
    return new SymbolCatalystError(
      'NETWORK_ERROR',
      err instanceof Error ? err.message : 'Catalyst network request failed',
      { cause: err }
    )
  }

  // -------------------------------------------------------------------------
  // 1. CN_A / CN_ETF: EastMoney Official Announcements (`np-anotice-stock`)
  // -------------------------------------------------------------------------

  private async fetchEastMoneyAnnouncements(
    canonical: string,
    fetchedAt: string,
    signal?: AbortSignal
  ): Promise<SourceFetchOutcome> {
    if (!/^\d{6}$/.test(canonical)) {
      return {
        sourceId: 'eastmoney_ann',
        ok: false,
        items: [],
        errorReason: `Invalid CN 6-digit stock code "${canonical}"`
      }
    }

    const url =
      `https://np-anotice-stock.eastmoney.com/api/security/ann?sr=-1&page_size=20&page_index=1` +
      `&ann_type=A&client_source=web&stock_list=${encodeURIComponent(canonical)}&f_node=0&s_node=0`

    let res: NormalizedHttpResult
    try {
      res = await this.fetchGuarded(url, {
        headers: {
          Accept: 'application/json',
          Referer: 'https://data.eastmoney.com/'
        },
        signal
      })
    } catch (err) {
      return {
        sourceId: 'eastmoney_ann',
        ok: false,
        items: [],
        errorReason: err instanceof Error ? err.message : 'EastMoney announcement fetch failed'
      }
    }

    if (res.status < 200 || res.status >= 300) {
      return {
        sourceId: 'eastmoney_ann',
        ok: false,
        items: [],
        errorReason: `HTTP ${res.status}`
      }
    }

    let body: EastMoneyAnnouncementResponse
    try {
      body = res.json<EastMoneyAnnouncementResponse>()
    } catch {
      return {
        sourceId: 'eastmoney_ann',
        ok: false,
        items: [],
        errorReason: 'Invalid JSON response from EastMoney announcements endpoint'
      }
    }

    if (body?.success === 0 || body?.success === false) {
      return {
        sourceId: 'eastmoney_ann',
        ok: false,
        items: [],
        errorReason: body.error?.trim() || 'EastMoney announcements endpoint returned success=0'
      }
    }

    if (typeof body?.error === 'string' && body.error.trim().length > 0) {
      return {
        sourceId: 'eastmoney_ann',
        ok: false,
        items: [],
        errorReason: body.error.trim()
      }
    }

    const list = body?.data?.list
    if (!Array.isArray(list)) {
      return {
        sourceId: 'eastmoney_ann',
        ok: false,
        items: [],
        errorReason: 'EastMoney announcements payload missing data.list array'
      }
    }

    const items: SymbolCatalystItem[] = []
    for (const row of list) {
      if (!row || typeof row !== 'object') continue
      const rawTitle = row.title_ch || row.title || ''
      const title = stripHtmlToPlainText(rawTitle, 240)
      if (!title) continue

      // Verify announcement targets the requested symbol when codes array is present
      if (Array.isArray(row.codes) && row.codes.length > 0) {
        const matchesStock = row.codes.some(
          (c) => typeof c?.stock_code === 'string' && c.stock_code.trim() === canonical
        )
        if (!matchesStock) continue
      }

      const artCode = typeof row.art_code === 'string' ? row.art_code.trim() : ''
      const detailUrl =
        artCode.length > 0
          ? `https://data.eastmoney.com/notices/detail/${encodeURIComponent(canonical)}/${encodeURIComponent(artCode)}.html`
          : `https://data.eastmoney.com/notices/stock/${encodeURIComponent(canonical)}.html`
      const safeUrl = normalizeHttpsUrl(detailUrl)
      if (!safeUrl) continue

      const columnNames = Array.isArray(row.columns)
        ? row.columns
            .map((c) => (typeof c?.column_name === 'string' ? stripHtmlToPlainText(c.column_name, 80) : ''))
            .filter((name) => name.length > 0)
        : []

      const summary = columnNames.length > 0 ? columnNames.join(' · ') : undefined
      const publishedAt = parseShanghaiDateTimeToIso(
        row.display_time || row.notice_date,
        fetchedAt
      )
      const category = classifyCatalystCategory({
        title,
        summary,
        columnNames,
        sourceKind: 'eastmoney_ann'
      })
      const sentimentHint = classifyCatalystSentiment({ title, summary, category })

      items.push({
        id: artCode
          ? `em-ann-${artCode}`
          : `em-ann-${stableShortHash(`${canonical}::${publishedAt}::${title}`)}`,
        title,
        publishedAt,
        source: 'eastmoney_ann',
        category,
        url: safeUrl,
        summary,
        sentimentHint
      })
    }

    return {
      sourceId: 'eastmoney_ann',
      ok: true,
      items,
      errorReason: null
    }
  }

  // -------------------------------------------------------------------------
  // 2. US: SEC EDGAR Submissions (`data.sec.gov/submissions`)
  // -------------------------------------------------------------------------

  private async resolveUsTickerToCik(
    canonicalUsTicker: string,
    signal?: AbortSignal
  ): Promise<{ cik: string | null; lookupFailed: boolean; errorReason: string | null }> {
    const upper = canonicalUsTicker.trim().toUpperCase()
    const hyphenVariant = upper.replace(/\./g, '-')
    const dotVariant = upper.replace(/-/g, '.')

    const customHit =
      this.customTickerCikMap.get(upper) ??
      this.customTickerCikMap.get(hyphenVariant) ??
      this.customTickerCikMap.get(dotVariant)
    if (customHit) {
      return { cik: customHit, lookupFailed: false, errorReason: null }
    }

    const builtinHit =
      BUILTIN_US_TICKER_TO_CIK[upper] ??
      BUILTIN_US_TICKER_TO_CIK[hyphenVariant] ??
      BUILTIN_US_TICKER_TO_CIK[dotVariant]
    if (builtinHit) {
      return { cik: builtinHit, lookupFailed: false, errorReason: null }
    }

    const nowMs = this.nowProvider().getTime()
    if (
      !this.secTickerDirectory ||
      nowMs - this.secTickerDirectory.fetchedAtMs >= SEC_TICKER_DIRECTORY_TTL_MS
    ) {
      try {
        const res = await this.fetchGuarded('https://www.sec.gov/files/company_tickers.json', {
          headers: {
            Accept: 'application/json',
            'User-Agent': SEC_EDGAR_USER_AGENT
          },
          maxBytes: MAX_SEC_TICKERS_RESPONSE_BYTES,
          signal
        })
        if (res.status < 200 || res.status >= 300) {
          return {
            cik: null,
            lookupFailed: true,
            errorReason: `SEC company_tickers lookup returned HTTP ${res.status}`
          }
        }
        const rawMap = res.json<Record<string, SecCompanyTickerEntry>>()
        const index = new Map<string, string>()
        if (rawMap && typeof rawMap === 'object') {
          for (const entry of Object.values(rawMap)) {
            if (!entry || typeof entry !== 'object') continue
            const ticker =
              typeof entry.ticker === 'string' ? entry.ticker.trim().toUpperCase() : ''
            const cik = entry.cik_str !== undefined ? normalizeCik10(entry.cik_str) : null
            if (ticker && cik) {
              index.set(ticker, cik)
            }
          }
        }
        this.secTickerDirectory = { map: index, fetchedAtMs: nowMs }
      } catch (err) {
        return {
          cik: null,
          lookupFailed: true,
          errorReason: err instanceof Error ? err.message : 'SEC company_tickers lookup failed'
        }
      }
    }

    const dynamicHit =
      this.secTickerDirectory.map.get(upper) ??
      this.secTickerDirectory.map.get(hyphenVariant) ??
      this.secTickerDirectory.map.get(dotVariant) ??
      null

    return { cik: dynamicHit, lookupFailed: false, errorReason: null }
  }

  private async fetchSecEdgarFilings(
    canonicalUsTicker: string,
    fetchedAt: string,
    signal?: AbortSignal
  ): Promise<SourceFetchOutcome> {
    if (!canonicalUsTicker || canonicalUsTicker.startsWith('^')) {
      return {
        sourceId: 'sec_edgar',
        ok: true,
        items: [],
        errorReason: null
      }
    }

    const cikLookup = await this.resolveUsTickerToCik(canonicalUsTicker, signal)
    if (cikLookup.lookupFailed) {
      return {
        sourceId: 'sec_edgar',
        ok: false,
        items: [],
        errorReason: cikLookup.errorReason
      }
    }
    if (!cikLookup.cik) {
      // Confirmed ticker has no SEC corporate CIK (e.g. non-corporate ETF or unlisted ticker)
      return {
        sourceId: 'sec_edgar',
        ok: true,
        items: [],
        errorReason: null
      }
    }

    const cik10 = cikLookup.cik
    const cikNumeric = String(Number.parseInt(cik10, 10))
    const url = `https://data.sec.gov/submissions/CIK${cik10}.json`

    let res: NormalizedHttpResult
    try {
      res = await this.fetchGuarded(url, {
        headers: {
          Accept: 'application/json',
          'User-Agent': SEC_EDGAR_USER_AGENT
        },
        signal
      })
    } catch (err) {
      return {
        sourceId: 'sec_edgar',
        ok: false,
        items: [],
        errorReason: err instanceof Error ? err.message : 'SEC EDGAR submissions fetch failed'
      }
    }

    if (res.status < 200 || res.status >= 300) {
      return {
        sourceId: 'sec_edgar',
        ok: false,
        items: [],
        errorReason: `HTTP ${res.status}`
      }
    }

    let subJson: SecSubmissionsResponse
    try {
      subJson = res.json<SecSubmissionsResponse>()
    } catch {
      return {
        sourceId: 'sec_edgar',
        ok: false,
        items: [],
        errorReason: 'Invalid JSON response from SEC EDGAR submissions endpoint'
      }
    }

    const recent = subJson?.filings?.recent
    if (!recent || !Array.isArray(recent.form)) {
      return {
        sourceId: 'sec_edgar',
        ok: false,
        items: [],
        errorReason: 'SEC EDGAR response missing filings.recent.form array'
      }
    }

    const entityName =
      typeof subJson.name === 'string' && subJson.name.trim().length > 0
        ? stripHtmlToPlainText(subJson.name, 100)
        : canonicalUsTicker

    const forms = recent.form
    const accessions = Array.isArray(recent.accessionNumber) ? recent.accessionNumber : []
    const filingDates = Array.isArray(recent.filingDate) ? recent.filingDate : []
    const reportDates = Array.isArray(recent.reportDate) ? recent.reportDate : []
    const primaryDocs = Array.isArray(recent.primaryDocument) ? recent.primaryDocument : []
    const primaryDescs = Array.isArray(recent.primaryDocDescription)
      ? recent.primaryDocDescription
      : []
    const itemsList = Array.isArray(recent.items) ? recent.items : []

    const items: SymbolCatalystItem[] = []
    const maxSecItems = 15

    for (let i = 0; i < forms.length && items.length < maxSecItems; i += 1) {
      const form = typeof forms[i] === 'string' ? forms[i].trim().toUpperCase() : ''
      if (!MATERIAL_SEC_FORMS.has(form)) continue

      const accession = typeof accessions[i] === 'string' ? accessions[i].trim() : ''
      if (!accession) continue
      const accClean = accession.replace(/-/g, '')
      const primaryDoc = typeof primaryDocs[i] === 'string' ? primaryDocs[i].trim() : ''
      const rawUrl = primaryDoc
        ? `https://www.sec.gov/Archives/edgar/data/${cikNumeric}/${accClean}/${encodeURIComponent(primaryDoc)}`
        : `https://www.sec.gov/Archives/edgar/data/${cikNumeric}/${accClean}/`
      const safeUrl = normalizeHttpsUrl(rawUrl)
      if (!safeUrl) continue

      const rawSecItems = itemsList[i]
      const secItemCodes: string[] = Array.isArray(rawSecItems)
        ? rawSecItems.map((x) => String(x).trim()).filter((x) => x.length > 0)
        : typeof rawSecItems === 'string'
          ? rawSecItems
              .split(/[,;\s]+/)
              .map((x) => x.trim())
              .filter((x) => x.length > 0)
          : []

      const secItemLabels = secItemCodes
        .map((code) => SEC_8K_ITEM_LABELS[code] ?? `Item ${code}`)
        .slice(0, 3)

      const docDesc =
        typeof primaryDescs[i] === 'string' ? stripHtmlToPlainText(primaryDescs[i], 140) : ''
      const reportDate = typeof reportDates[i] === 'string' ? reportDates[i].trim() : ''
      const filingDate = typeof filingDates[i] === 'string' ? filingDates[i].trim() : ''

      let detailLabel = docDesc
      if (!detailLabel && secItemLabels.length > 0) {
        detailLabel = secItemLabels.join('; ')
      } else if (!detailLabel) {
        if (form.startsWith('10-K') || form.startsWith('20-F')) detailLabel = 'Annual Report'
        else if (form.startsWith('10-Q')) detailLabel = 'Quarterly Report'
        else if (form.startsWith('8-K') || form.startsWith('6-K')) detailLabel = 'Current Report'
      }

      const title = detailLabel
        ? `${entityName} Form ${form}: ${detailLabel}`
        : `${entityName} Form ${form}`
      const summaryParts: string[] = [`SEC ${form}`]
      if (reportDate) summaryParts.push(`Period ${reportDate}`)
      if (secItemCodes.length > 0) summaryParts.push(`Items ${secItemCodes.join(', ')}`)
      const summary = summaryParts.join(' · ')

      const publishedAt = parseIsoDateToUtcIso(filingDate, fetchedAt)
      const category = classifyCatalystCategory({
        title,
        summary,
        secForm: form,
        secItems: secItemCodes,
        sourceKind: 'sec_edgar'
      })
      const sentimentHint = classifyCatalystSentiment({ title, summary, category })

      items.push({
        id: `sec-${cik10}-${accClean}`,
        title,
        publishedAt,
        source: 'sec_edgar',
        category,
        url: safeUrl,
        summary,
        sentimentHint
      })
    }

    return {
      sourceId: 'sec_edgar',
      ok: true,
      items,
      errorReason: null
    }
  }

  // -------------------------------------------------------------------------
  // 3. US / HK / JP / KR (& CN_A fallback): Yahoo Finance Public Symbol RSS
  // -------------------------------------------------------------------------

  private async fetchYahooSymbolRss(
    yahooTicker: string,
    fetchedAt: string,
    signal?: AbortSignal
  ): Promise<SourceFetchOutcome> {
    const url =
      `https://feeds.finance.yahoo.com/rss/2.0/headline?s=${encodeURIComponent(yahooTicker)}` +
      '&region=US&lang=en-US'

    let res: NormalizedHttpResult
    try {
      res = await this.fetchGuarded(url, {
        headers: {
          Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*'
        },
        signal
      })
    } catch (err) {
      return {
        sourceId: 'yahoo_rss',
        ok: false,
        items: [],
        errorReason: err instanceof Error ? err.message : 'Yahoo RSS fetch failed'
      }
    }

    if (res.status < 200 || res.status >= 300) {
      return {
        sourceId: 'yahoo_rss',
        ok: false,
        items: [],
        errorReason: `HTTP ${res.status}`
      }
    }

    const xmlText = res.text()
    try {
      if (!isValidRssOrAtomDocument(xmlText)) {
        return {
          sourceId: 'yahoo_rss',
          ok: false,
          items: [],
          errorReason: 'Response is not a valid RSS/Atom XML document'
        }
      }
    } catch (err) {
      return {
        sourceId: 'yahoo_rss',
        ok: false,
        items: [],
        errorReason: err instanceof Error ? err.message : 'Unsafe XML rejected'
      }
    }

    let parsedRss
    try {
      parsedRss = parseSafeRssAtomXml(xmlText, {
        feedId: `yahoo-rss-${yahooTicker}`,
        feedName: `Yahoo Finance (${yahooTicker})`,
        region: 'global',
        fetchedAt,
        maxItems: 25
      })
    } catch (err) {
      return {
        sourceId: 'yahoo_rss',
        ok: false,
        items: [],
        errorReason: err instanceof Error ? err.message : 'RSS XML parsing failed'
      }
    }

    const items: SymbolCatalystItem[] = parsedRss.map((entry) => {
      const summary = entry.summaryText.length > 0 ? entry.summaryText : undefined
      const category = classifyCatalystCategory({
        title: entry.title,
        summary,
        sourceKind: 'yahoo_rss'
      })
      const sentimentHint = classifyCatalystSentiment({
        title: entry.title,
        summary,
        category
      })
      return {
        id: `yahoo-rss-${stableShortHash(`${yahooTicker}::${entry.linkUrl}::${entry.title}`)}`,
        title: entry.title,
        publishedAt: entry.publishedAt,
        source: 'yahoo_rss',
        category,
        url: entry.linkUrl,
        summary,
        sentimentHint
      }
    })

    return {
      sourceId: 'yahoo_rss',
      ok: true,
      items,
      errorReason: null
    }
  }

  // -------------------------------------------------------------------------
  // 4. Optional Zero-Key Public Market Newsflash (EastMoney 7x24 & Yahoo RSS)
  // -------------------------------------------------------------------------

  private async fetchEastMoney724Newsflash(
    fetchedAt: string,
    nowMs: number,
    signal?: AbortSignal
  ): Promise<NewsflashSourceOutcome> {
    const url =
      'https://np-listapi.eastmoney.com/comm/web/getFastNewsList' +
      `?client=web&biz=web_724&fastColumn=102&sortEnd=&pageSize=20&req_trace=${nowMs}`

    let res: NormalizedHttpResult
    try {
      res = await this.fetchGuarded(url, {
        headers: {
          Accept: 'application/json',
          Referer: 'https://kuaixun.eastmoney.com/'
        },
        signal
      })
    } catch (err) {
      return {
        sourceId: 'eastmoney_724',
        ok: false,
        items: [],
        errorReason: err instanceof Error ? err.message : 'EastMoney 7x24 fetch failed'
      }
    }

    if (res.status < 200 || res.status >= 300) {
      return {
        sourceId: 'eastmoney_724',
        ok: false,
        items: [],
        errorReason: `HTTP ${res.status}`
      }
    }

    let body: EastMoney724Response
    try {
      body = res.json<EastMoney724Response>()
    } catch {
      return {
        sourceId: 'eastmoney_724',
        ok: false,
        items: [],
        errorReason: 'Invalid JSON response from EastMoney 7x24 endpoint'
      }
    }

    if (
      body?.success === 0 ||
      body?.success === false ||
      (body?.code !== undefined && String(body.code) !== '1' && String(body.code) !== '0')
    ) {
      return {
        sourceId: 'eastmoney_724',
        ok: false,
        items: [],
        errorReason:
          body?.error?.trim() ||
          body?.message?.trim() ||
          `EastMoney 7x24 returned code ${String(body?.code ?? 'error')}`
      }
    }

    const rawList = body?.data?.fastNewsList ?? body?.data?.list
    if (!Array.isArray(rawList)) {
      return {
        sourceId: 'eastmoney_724',
        ok: false,
        items: [],
        errorReason: 'EastMoney 7x24 payload missing fastNewsList array'
      }
    }

    const items: MarketNewsflashItem[] = []
    for (const row of rawList) {
      if (!row || typeof row !== 'object') continue
      const title = stripHtmlToPlainText(row.title ?? '', 240)
      const summaryText = stripHtmlToPlainText(row.summary ?? '', 360)
      const effectiveTitle = title || summaryText.slice(0, 120)
      if (!effectiveTitle) continue

      const code = typeof row.code === 'string' ? row.code.trim() : ''
      const rawUrl =
        typeof row.url === 'string' && row.url.trim().length > 0
          ? row.url.trim().replace(/^http:\/\//i, 'https://')
          : code.length > 0
            ? `https://finance.eastmoney.com/a/${encodeURIComponent(code)}.html`
            : 'https://kuaixun.eastmoney.com/'
      const safeUrl = normalizeHttpsUrl(rawUrl) ?? 'https://kuaixun.eastmoney.com/'

      const summary =
        summaryText.length > 0 && summaryText !== effectiveTitle ? summaryText : undefined
      const publishedAt = parseShanghaiDateTimeToIso(row.showTime, fetchedAt)
      const category = classifyCatalystCategory({
        title: effectiveTitle,
        summary,
        sourceKind: 'yahoo_rss'
      })
      const sentimentHint = classifyCatalystSentiment({
        title: effectiveTitle,
        summary,
        category
      })
      const important =
        row.isImportant === true ||
        row.isImportant === 1 ||
        String(row.titleColor ?? '').toLowerCase() === 'red' ||
        Number(row.level ?? 0) >= 2

      items.push({
        id: code
          ? `em-724-${code}`
          : `em-724-${stableShortHash(`${publishedAt}::${effectiveTitle}`)}`,
        title: effectiveTitle,
        summary,
        publishedAt,
        source: 'eastmoney_724',
        region: 'cn',
        url: safeUrl,
        category,
        sentimentHint,
        ...(important ? { important: true } : {})
      })
    }

    return {
      sourceId: 'eastmoney_724',
      ok: true,
      items,
      errorReason: null
    }
  }

  private async fetchSina724Newsflash(
    fetchedAt: string,
    minPublishedMs: number,
    signal?: AbortSignal
  ): Promise<NewsflashSourceOutcome> {
    const items: MarketNewsflashItem[] = []
    let anyPageSucceeded = false
    let firstError: string | null = null
    const maxPages = 4
    const pageSize = 25

    for (let page = 1; page <= maxPages; page += 1) {
      const url = `https://zhibo.sina.com.cn/api/zhibo/feed?zhibo_id=152&type=0&page=${page}&page_size=${pageSize}`
      let res: NormalizedHttpResult
      try {
        res = await this.fetchGuarded(url, {
          headers: {
            Accept: 'application/json, text/plain, */*',
            Referer: 'https://finance.sina.com.cn/7x24/'
          },
          signal
        })
      } catch (err) {
        if (firstError === null) {
          firstError = err instanceof Error ? err.message : 'Sina 7x24 fetch failed'
        }
        break
      }

      if (res.status < 200 || res.status >= 300) {
        if (firstError === null) firstError = `HTTP ${res.status}`
        break
      }

      let body: {
        result?: {
          status?: { code?: number; msg?: string }
          data?: {
            feed?: {
              list?: Array<{
                id?: number | string
                create_time?: string
                rich_text?: string
                docurl?: string
                is_focus?: number | boolean
                tag?: Array<{ name?: string }>
              }>
            }
          }
        }
      }
      try {
        body = res.json()
      } catch {
        if (firstError === null) firstError = 'Invalid JSON response from Sina 7x24 endpoint'
        break
      }

      const rawList = body?.result?.data?.feed?.list
      if (!Array.isArray(rawList)) {
        if (firstError === null) firstError = 'Sina 7x24 payload missing feed.list array'
        break
      }

      anyPageSucceeded = true
      let hitOlderThanWindow = false

      for (const row of rawList) {
        if (!row || typeof row !== 'object') continue
        const cleanText = stripHtmlToPlainText(row.rich_text ?? '', 420)
        if (!cleanText) continue

        // Extract bracketed headline `【...】` when present, otherwise use first 120 chars
        const bracketMatch = cleanText.match(/^【([^】]{4,140})】(.*)$/)
        const effectiveTitle = bracketMatch ? bracketMatch[1].trim() : cleanText.slice(0, 120)
        const summaryCandidate = bracketMatch ? bracketMatch[2].trim() : cleanText
        const summary =
          summaryCandidate.length > 0 && summaryCandidate !== effectiveTitle
            ? summaryCandidate.slice(0, 360)
            : undefined

        const publishedAt = parseShanghaiDateTimeToIso(row.create_time, fetchedAt)
        const pubMs = Date.parse(publishedAt)
        if (Number.isFinite(pubMs) && pubMs < minPublishedMs) {
          hitOlderThanWindow = true
          continue
        }

        const rawUrl =
          typeof row.docurl === 'string' && row.docurl.trim().length > 0
            ? row.docurl.trim().replace(/^http:\/\//i, 'https://')
            : 'https://finance.sina.com.cn/7x24/'
        const safeUrl = normalizeHttpsUrl(rawUrl) ?? 'https://finance.sina.com.cn/7x24/'
        const category = classifyCatalystCategory({
          title: effectiveTitle,
          summary,
          sourceKind: 'yahoo_rss'
        })
        const sentimentHint = classifyCatalystSentiment({
          title: effectiveTitle,
          summary,
          category
        })
        const tags = Array.isArray(row.tag) ? row.tag.map((t) => String(t?.name ?? '')) : []
        const important =
          row.is_focus === 1 ||
          row.is_focus === true ||
          tags.some((t) => /焦点|重要|宏观|央行|美联储/i.test(t))

        const idRaw = row.id !== undefined && row.id !== null ? String(row.id).trim() : ''
        items.push({
          id: idRaw
            ? `sina-724-${idRaw}`
            : `sina-724-${stableShortHash(`${publishedAt}::${effectiveTitle}`)}`,
          title: effectiveTitle,
          summary,
          publishedAt,
          source: 'sina_724',
          region: 'cn',
          url: safeUrl,
          category,
          sentimentHint,
          ...(important ? { important: true } : {})
        })
      }

      if (hitOlderThanWindow || rawList.length < pageSize) {
        break
      }
    }

    if (!anyPageSucceeded) {
      return {
        sourceId: 'sina_724',
        ok: false,
        items: [],
        errorReason: firstError ?? 'Sina 7x24 request failed'
      }
    }

    return {
      sourceId: 'sina_724',
      ok: true,
      items,
      errorReason: null
    }
  }

  private async fetchYahooMarketRssNewsflash(
    fetchedAt: string,
    signal?: AbortSignal
  ): Promise<NewsflashSourceOutcome> {
    const candidateUrls = [
      'https://finance.yahoo.com/news/rssindex',
      'https://feeds.finance.yahoo.com/rss/2.0/headline?s=%5EGSPC&region=US&lang=en-US'
    ] as const

    let res: NormalizedHttpResult | null = null
    let primaryErrorReason: string | null = null

    for (let idx = 0; idx < candidateUrls.length; idx += 1) {
      const url = candidateUrls[idx]
      try {
        const attempt = await this.fetchGuarded(url, {
          headers: {
            Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*'
          },
          signal
        })
        if (attempt.status >= 200 && attempt.status < 300) {
          res = attempt
          break
        }
        const statusReason = `HTTP ${attempt.status}`
        if (primaryErrorReason === null) primaryErrorReason = statusReason
        // Only fall back from legacy `/news/rssindex` when it returns HTTP 404 (discontinued endpoint).
        if (attempt.status !== 404) {
          return {
            sourceId: 'yahoo_market_rss',
            ok: false,
            items: [],
            errorReason: statusReason
          }
        }
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : 'Yahoo market RSS fetch failed'
        if (primaryErrorReason === null) primaryErrorReason = errMsg
        return {
          sourceId: 'yahoo_market_rss',
          ok: false,
          items: [],
          errorReason: errMsg
        }
      }
    }

    if (!res) {
      return {
        sourceId: 'yahoo_market_rss',
        ok: false,
        items: [],
        errorReason: primaryErrorReason ?? 'Yahoo market RSS fetch failed'
      }
    }

    const xmlText = res.text()
    try {
      if (!isValidRssOrAtomDocument(xmlText)) {
        return {
          sourceId: 'yahoo_market_rss',
          ok: false,
          items: [],
          errorReason: 'Response is not a valid RSS/Atom XML document'
        }
      }
    } catch (err) {
      return {
        sourceId: 'yahoo_market_rss',
        ok: false,
        items: [],
        errorReason: err instanceof Error ? err.message : 'Unsafe XML rejected'
      }
    }

    let parsedRss
    try {
      parsedRss = parseSafeRssAtomXml(xmlText, {
        feedId: 'yahoo-market-rss',
        feedName: 'Yahoo Finance Top News',
        region: 'global',
        fetchedAt,
        maxItems: 25
      })
    } catch (err) {
      return {
        sourceId: 'yahoo_market_rss',
        ok: false,
        items: [],
        errorReason: err instanceof Error ? err.message : 'RSS XML parsing failed'
      }
    }

    const items: MarketNewsflashItem[] = parsedRss.map((entry) => {
      const summary = entry.summaryText.length > 0 ? entry.summaryText : undefined
      const category = classifyCatalystCategory({
        title: entry.title,
        summary,
        sourceKind: 'yahoo_rss'
      })
      const sentimentHint = classifyCatalystSentiment({
        title: entry.title,
        summary,
        category
      })
      return {
        id: `yahoo-nf-${stableShortHash(`${entry.linkUrl}::${entry.title}`)}`,
        title: entry.title,
        summary,
        publishedAt: entry.publishedAt,
        source: 'yahoo_market_rss',
        region: 'global',
        url: entry.linkUrl,
        category,
        sentimentHint
      }
    })

    return {
      sourceId: 'yahoo_market_rss',
      ok: true,
      items,
      errorReason: null
    }
  }
}

/**
 * Factory creating a guarded, zero-API-key symbol-targeted announcements & catalysts aggregator.
 */
export function createSymbolCatalystService(
  options: SymbolCatalystServiceOptions
): SymbolCatalystService {
  return new SymbolCatalystService(options)
}
