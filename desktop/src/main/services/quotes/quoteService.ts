import { getAppLocale, tShared, type AppLocale } from '../../../shared/i18n/core'
import {
  CURRENCIES,
  type AssetClass,
  type AssetRecord,
  type BenchmarkDefinitionRecord,
  type BenchmarkPointRecord,
  type BrokerLiveQuote,
  type CurrencyCode,
  type FundDisclosureHolding,
  type FxRateRecord,
  type ImportFundDisclosureInput,
  type Market,
  type MarketDataSourcePreference,
  type PriceObservationType,
  type PriceUnit,
  type QuoteCacheRecord,
  type QuoteDataSourceInfo,
  type QuoteRefreshResult,
  type UsMarketDataSource,
  type WatchlistItemRecord
} from '../../../shared/types/domain'
import type { BenchmarkRefreshResult } from '../../../shared/types/ipc'
import { FX_SCALE, PRICE_SCALE } from '../../../shared/engine/money'
import { getTodayIsoInTimezone } from '../../../shared/engine/obligations'
import {
  DEFAULT_FX_ADAPTERS,
  DEFAULT_QUOTE_ADAPTERS,
  getQuoteDataSources,
  validateQuoteCompatibility,
  type CnyFxPolicy,
  type FxAdapter,
  type QuoteAdapter,
  type QuoteCandidate,
  type TrustedBenchmarkQuoteHint
} from './adapters'
import {
  DEFAULT_QUOTE_TIMEOUT_MS,
  QuoteFetchError,
  SourceRateLimiter,
  type QuoteFetchOptions,
  type QuoteSessionClient
} from './sessionClient'
import {
  fetchPublicKline,
  isKnownIndexSymbol,
  lookupCachedFxToBaseMicros,
  resolveDefaultMarketCurrency,
  type PublicSingleQuoteResult
} from './publicKlineService'

export const DEFAULT_QUOTE_MAX_CONCURRENCY = 4
export const DEFAULT_QUOTE_BATCH_TIMEOUT_MS = 25_000
export const DEFAULT_CIRCUIT_BREAKER_THRESHOLD = 3
export const DEFAULT_CIRCUIT_BREAKER_COOLDOWN_MS = 60_000

export type UnifiedQuoteQuality =
  | 'live'
  | 'delayed'
  | 'official_nav'
  | 'cached'
  | 'manual'
  | 'degraded'

/**
 * 13-field canonical quote model (Spec §5.2).
 * `observedAt` is strictly `null` when omitted by the upstream provider (NEVER faked with `fetchedAt`).
 */
export interface UnifiedQuote {
  instrumentId: string
  source: string
  originalSymbol: string
  market: Market
  currency: CurrencyCode
  priceUnit: PriceUnit
  priceScaled: number
  priceType: PriceObservationType
  marketTradeDate: string | null
  observedAt: string | null
  firstAvailableAt: string
  fetchedAt: string
  quality: UnifiedQuoteQuality
}

export type CircuitBreakerState = 'closed' | 'open' | 'half_open'

export interface SourceCircuitBreakerOptions {
  failureThreshold?: number
  cooldownMs?: number
  nowProvider?: () => number
}

/**
 * Per-source circuit breaker suspending failing quote/FX providers temporarily
 * so fallbacks execute immediately without stalling the refresh batch.
 */
export class SourceCircuitBreaker {
  private readonly failureThreshold: number
  private readonly cooldownMs: number
  private readonly nowProvider: () => number
  private readonly failureCounts = new Map<string, number>()
  private readonly openUntilMs = new Map<string, number>()

  constructor(options: SourceCircuitBreakerOptions = {}) {
    this.failureThreshold = Math.max(1, options.failureThreshold ?? DEFAULT_CIRCUIT_BREAKER_THRESHOLD)
    this.cooldownMs = Math.max(1_000, options.cooldownMs ?? DEFAULT_CIRCUIT_BREAKER_COOLDOWN_MS)
    this.nowProvider = options.nowProvider ?? (() => Date.now())
  }

  public getState(sourceId: string): CircuitBreakerState {
    const until = this.openUntilMs.get(sourceId)
    if (until === undefined) return 'closed'
    return this.nowProvider() < until ? 'open' : 'half_open'
  }

  public canAttempt(sourceId: string): boolean {
    return this.getState(sourceId) !== 'open'
  }

  public recordSuccess(sourceId: string): void {
    this.failureCounts.delete(sourceId)
    this.openUntilMs.delete(sourceId)
  }

  public recordFailure(sourceId: string): CircuitBreakerState {
    const nextCount = (this.failureCounts.get(sourceId) ?? 0) + 1
    this.failureCounts.set(sourceId, nextCount)
    if (nextCount >= this.failureThreshold) {
      this.openUntilMs.set(sourceId, this.nowProvider() + this.cooldownMs)
      return 'open'
    }
    return 'closed'
  }

  public reset(sourceId?: string): void {
    if (sourceId) {
      this.failureCounts.delete(sourceId)
      this.openUntilMs.delete(sourceId)
      return
    }
    this.failureCounts.clear()
    this.openUntilMs.clear()
  }
}

async function runBoundedParallel<T>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<void>,
  shouldStop?: () => boolean
): Promise<void> {
  const limit = Math.max(1, Math.min(concurrency, items.length || 1))
  let nextIdx = 0
  const runners: Array<Promise<void>> = []
  for (let w = 0; w < limit; w += 1) {
    runners.push(
      (async () => {
        while (nextIdx < items.length) {
          if (shouldStop?.()) break
          const current = nextIdx
          nextIdx += 1
          await worker(items[current], current)
        }
      })()
    )
  }
  await Promise.all(runners)
}

export interface QuoteObservationPersistence {
  ensureInstrumentForAsset(asset: {
    market: Market
    symbol: string
    name: string
    currency: CurrencyCode
    priceUnit: PriceUnit
    assetClass: AssetClass
  }): { id: string }
  recordPriceObservation(input: {
    instrumentId: string
    tradeDate: string
    observedAt: string
    firstAvailableAt?: string
    priceScaled: number
    prevCloseScaled?: number | null
    currency: CurrencyCode
    priceUnit: PriceUnit
    priceType: PriceObservationType
    source: string
    isStale?: boolean
    isManual?: boolean
  }): unknown
  saveFxBatch(rates: readonly FxRateRecord[], recordHistoryDate?: string): unknown
  listBenchmarks?(input?: { includeInactive?: boolean }): BenchmarkDefinitionRecord[]
  saveBenchmarkPointsBatch?(points: readonly BenchmarkPointRecord[]): unknown
}

export type UsBrokerQuoteFetcherFn = (
  provider: 'schwab' | 'ibkr',
  symbols: string[]
) => Promise<BrokerLiveQuote[]>

export interface QuoteServiceOptions {
  sessionClient: QuoteSessionClient
  adapters?: readonly QuoteAdapter[]
  fxAdapters?: readonly FxAdapter[]
  rateLimiter?: SourceRateLimiter
  circuitBreaker?: SourceCircuitBreaker
  maxConcurrency?: number
  perRequestTimeoutMs?: number
  batchTimeoutMs?: number
  cnyFxPolicy?: CnyFxPolicy
  nowProvider?: () => number
  sleepFn?: (ms: number) => Promise<void>
  /** Optional repository hook for automatic forward price_observations & fx_history persistence. */
  repository?: QuoteObservationPersistence
  /** Optional opt-in official broker US quote fetcher (only invoked when usMarketDataSource is 'schwab' or 'ibkr'). */
  usBrokerQuoteFetcher?: UsBrokerQuoteFetcherFn | null
  /** Optional resolver returning user's selected US market data source ('public' by default). */
  getUsMarketDataSource?: () => UsMarketDataSource
  /** Optional resolver returning user's manual market data source preference ('auto' by default). */
  getMarketDataSourcePreference?: () => MarketDataSourcePreference
  /** Optional privacy-safe telemetry callback invoked when a quote provider degrades, falls back, or times out. */
  onTelemetryEvent?: (ev: {
    kind: 'quote_degraded'
    code: string
    source: string
    market?: Market
    symbol?: string
  }) => void
}

export interface RefreshQuotesOptions {
  existingQuotes?: ReadonlyMap<string, QuoteCacheRecord>
  existingFxRates?: ReadonlyMap<string, FxRateRecord>
  /** AbortSignal bound to the active session epoch & ledger generation (Hardening:). */
  signal?: AbortSignal
  /** Synchronous cancellation predicate re-checked before every sleep wake & network fetch. */
  isCancelled?: () => boolean
  /** Optional repository override for forward price_observations & fx_history persistence. */
  repository?: QuoteObservationPersistence
  maxConcurrency?: number
  perRequestTimeoutMs?: number
  batchTimeoutMs?: number
  cnyFxPolicy?: CnyFxPolicy
  /** Optional per-batch override for US market data source ('public' | 'schwab' | 'ibkr'). */
  usMarketDataSource?: UsMarketDataSource
}

export interface RefreshQuotesOutput {
  quotes: QuoteCacheRecord[]
  unifiedQuotes?: UnifiedQuote[]
  fxRates: FxRateRecord[]
  result: QuoteRefreshResult
  cancelled?: boolean
  timedOut?: boolean
  quotePriceTypes?: Record<string, PriceObservationType>
}

export interface RefreshBenchmarksOptions {
  /** AbortSignal bound to the active session epoch & ledger generation. */
  signal?: AbortSignal
  /** Synchronous cancellation predicate re-checked before every sleep wake & network fetch. */
  isCancelled?: () => boolean
  fromDate?: string
  toDate?: string
  /** Optional repository override for benchmark listing & persistence. */
  repository?: QuoteObservationPersistence
}

export interface RefreshBenchmarksOutput {
  points: BenchmarkPointRecord[]
  result: BenchmarkRefreshResult
  refreshedCount: number
  failedIds: string[]
  skippedIds: string[]
  cancelled?: boolean
}

export interface WatchlistQuoteUpdate {
  itemId: string
  instrumentId: string | null
  priceScaled: number
  quoteAt: string
  fetchedAt?: string
  source: string
}

export interface RefreshWatchlistQuotesOptions {
  signal?: AbortSignal
  isCancelled?: () => boolean
}

export interface RefreshWatchlistQuotesOutput {
  updates: WatchlistQuoteUpdate[]
  refreshedCount: number
  failedIds: string[]
  errors: Array<{ id: string; symbol: string; reason: string; code: string }>
  offlineMode: boolean
  refreshedAt: string
  cancelled: boolean
}

export interface FetchFundDisclosureOptions {
  signal?: AbortSignal
  isCancelled?: () => boolean
}

export interface FetchFundDisclosureOutput {
  disclosure: ImportFundDisclosureInput | null
  status: 'ok' | 'unsupported_format' | 'offline' | 'error'
  offlineMode: boolean
  message: string
}

export interface MarketProviderTelemetry {
  market: Market
  lastSuccessAt: string | null
  lastSourceUsed: string | null
  lastFallbackReason: string | null
  lastErrorAt: string | null
}

function buildSyntheticWatchlistAsset(item: WatchlistItemRecord): AssetRecord {
  return {
    id: `wl-synth-${item.id}`,
    symbol: item.symbol,
    market: item.market,
    assetClass: item.assetClass,
    name: item.name,
    currency: item.currency,
    priceUnit: item.priceUnit,
    quoteMode: 'auto',
    trackingMode: 'ledger',
    lotSizeScaled: 100_000_000,
    allowFractional: true,
    minTradeMinor: 0,
    defaultFeeBps: 0,
    includeInInvestment: true,
    accountId: 'wl-synth-account',
    groupId: null,
    instrumentId: item.instrumentId,
    metadataJson: null,
    archived: false
  }
}

const BUILTIN_BENCHMARK_PROVIDER_OVERRIDES: Readonly<
  Record<string, { eastmoneySecid?: string; tencentCode?: string; yahooSymbol?: string }>
> = {
  'CN_A:000300': { eastmoneySecid: '1.000300', tencentCode: 'sh000300' },
  'CN_A:000001': { eastmoneySecid: '1.000001', tencentCode: 'sh000001' },
  'CN_A:000922': { eastmoneySecid: '1.000922', tencentCode: 'sh000922' },
  'CN_A:399006': { eastmoneySecid: '0.399006', tencentCode: 'sz399006' },
  'HK:^HSI': { eastmoneySecid: '100.HSI', tencentCode: 'hkHSI', yahooSymbol: '^HSI' },
  'HK:^HSTECH': { eastmoneySecid: '124.HSTECH', tencentCode: 'hkHSTECH', yahooSymbol: 'HSTECH.HK' },
  'US:^GSPC': { yahooSymbol: '^GSPC' },
  'US:^NDX': { yahooSymbol: '^NDX' },
  'US:^DJI': { yahooSymbol: '^DJI' },
  'JP:^N225': { yahooSymbol: '^N225' },
  'KR:^KS11': { yahooSymbol: '^KS11' }
}

function isBenchmarkAdapterApplicable(
  adapterId: string,
  hint: TrustedBenchmarkQuoteHint
): boolean {
  if (hint.instrumentType !== 'index') return true
  if (adapterId === 'eastmoney_push2') return Boolean(hint.eastmoneySecid)
  if (adapterId === 'tencent_qt') return Boolean(hint.tencentCode)
  if (adapterId === 'yahoo_v8') return Boolean(hint.yahooSymbol)
  return true
}

function buildSyntheticBenchmarkTarget(bm: BenchmarkDefinitionRecord): {
  asset: AssetRecord
  hint: TrustedBenchmarkQuoteHint
} {
  const market = bm.market!
  const symbol = bm.symbol!
  const isIndex = bm.kind === 'index_price' || bm.kind === 'index_total_return'
  const override = BUILTIN_BENCHMARK_PROVIDER_OVERRIDES[`${market}:${symbol.trim().toUpperCase()}`]
  const hint: TrustedBenchmarkQuoteHint = {
    instrumentType: isIndex ? 'index' : null,
    eastmoneySecid: override?.eastmoneySecid ?? null,
    tencentCode: override?.tencentCode ?? null,
    yahooSymbol: override?.yahooSymbol ?? null
  }
  const asset: AssetRecord = {
    id: `bm-synth-${bm.id}`,
    symbol,
    market,
    assetClass:
      bm.kind === 'gold_cn' || bm.kind === 'gold_intl'
        ? 'gold'
        : market === 'HK'
          ? 'equity_hk'
          : market === 'US'
            ? 'equity_us'
            : market === 'JP' || market === 'KR'
              ? 'equity_global'
              : 'equity_cn',
    name: bm.name,
    currency: bm.currency,
    priceUnit: bm.priceUnit,
    quoteMode: 'auto',
    trackingMode: 'ledger',
    lotSizeScaled: 100_000_000,
    allowFractional: true,
    minTradeMinor: 0,
    defaultFeeBps: 0,
    includeInInvestment: true,
    accountId: 'bm-synth-account',
    groupId: null,
    metadataJson: null,
    archived: false
  }
  return { asset, hint }
}

function validateBenchmarkQuoteCompatibility(
  bm: BenchmarkDefinitionRecord,
  syntheticAsset: AssetRecord,
  candidate: QuoteCandidate,
  locale: AppLocale
): { ok: true } | { ok: false; reason: string } {
  const isIndex = bm.kind === 'index_price' || bm.kind === 'index_total_return'
  const rawExpected = syntheticAsset.symbol.trim().toUpperCase()
  const rawActual = candidate.canonicalSymbol.trim().toUpperCase()

  // Enforce strict index raw symbol matching BEFORE calling generic validateQuoteCompatibility
  // (which strips `.HK` suffixes and would otherwise accept `^HSI.HK` from non-Yahoo sources!).
  if (isIndex) {
    if (candidate.source === 'yahoo_v8') {
      if (rawActual !== rawExpected) {
        return {
          ok: false,
          reason: tShared(locale, 'market:symbolMismatch', {
            expected: syntheticAsset.symbol,
            actual: candidate.canonicalSymbol
          })
        }
      }
      return validateQuoteCompatibility(syntheticAsset, candidate, locale)
    }

    if (rawExpected.startsWith('^')) {
      const stripped = rawExpected.slice(1)
      if (rawActual !== rawExpected && rawActual !== stripped) {
        return {
          ok: false,
          reason: tShared(locale, 'market:symbolMismatch', {
            expected: syntheticAsset.symbol,
            actual: candidate.canonicalSymbol
          })
        }
      }
      const targetAsset = rawActual === stripped ? { ...syntheticAsset, symbol: stripped } : syntheticAsset
      return validateQuoteCompatibility(targetAsset, candidate, locale)
    }
  }

  return validateQuoteCompatibility(syntheticAsset, candidate, locale)
}

const NON_QUOTABLE_MARKETS: ReadonlySet<Market> = new Set(['CASH_FI', 'NON_STANDARD'])
const VALID_CURRENCY_SET: ReadonlySet<string> = new Set(CURRENCIES)

function parseFxPair(pair: string): [CurrencyCode, CurrencyCode] | null {
  const parts = pair.trim().toUpperCase().split('/')
  if (parts.length !== 2) return null
  const [from, to] = parts
  if (!VALID_CURRENCY_SET.has(from) || !VALID_CURRENCY_SET.has(to)) return null
  return [from as CurrencyCode, to as CurrencyCode]
}

/**
 * Multi-source, proxy-isolated market quote & FX refresh orchestrator (Spec §5.1).
 * - Enforces per-source rate limits & HTTP 429 `Retry-After` backoff.
 * - Strictly validates `(market, canonical_symbol, currency, price_unit, price_type)` on every quote.
 * - Transitions cleanly to offline/cached mode when custom proxy is unreachable (ZERO direct fallback).
 * - Preserves `quoteAt` vs `fetchedAt` and preserves existing manual overrides.
 */
export class QuoteService {
  private usableBrokerPrice(quote: BrokerLiveQuote | undefined, provider: UsMarketDataSource,
    symbol: string, currency: CurrencyCode): number | null {
    if (!quote || quote.provider !== provider || quote.currency !== currency ||
        quote.symbol.trim().toUpperCase() !== symbol.trim().toUpperCase() ||
        !Number.isFinite(Date.parse(quote.quotedAt))) return null
    const price = quote.lastPrice ?? quote.afterHoursPrice ?? quote.preMarketPrice
    if (price == null || price <= 0) return null
    const scaled = Math.round(price * PRICE_SCALE)
    return Number.isSafeInteger(scaled) && scaled > 0 ? price : null
  }

  private readonly sessionClient: QuoteSessionClient
  private readonly adapters: readonly QuoteAdapter[]
  private readonly fxAdapters: readonly FxAdapter[]
  private readonly rateLimiter: SourceRateLimiter
  private readonly circuitBreaker: SourceCircuitBreaker
  private readonly maxConcurrency: number
  private readonly perRequestTimeoutMs: number
  private readonly batchTimeoutMs: number
  private readonly cnyFxPolicy: CnyFxPolicy
  private readonly nowProvider: () => number
  private readonly sleepFn: (ms: number) => Promise<void>
  private readonly repository?: QuoteObservationPersistence
  private usBrokerQuoteFetcher: UsBrokerQuoteFetcherFn | null
  private getUsMarketDataSource: () => UsMarketDataSource
  private getMarketDataSourcePreference: () => MarketDataSourcePreference
  private onTelemetryEvent?: QuoteServiceOptions['onTelemetryEvent']
  private readonly telemetry = new Map<Market, MarketProviderTelemetry>()
  private readonly sourceGates = new Map<string, Promise<void>>()

  constructor(options: QuoteServiceOptions) {
    this.sessionClient = options.sessionClient
    this.adapters = options.adapters ?? DEFAULT_QUOTE_ADAPTERS
    this.fxAdapters = options.fxAdapters ?? DEFAULT_FX_ADAPTERS
    this.nowProvider = options.nowProvider ?? (() => Date.now())
    this.rateLimiter =
      options.rateLimiter ?? new SourceRateLimiter({ nowProvider: this.nowProvider })
    this.circuitBreaker =
      options.circuitBreaker ?? new SourceCircuitBreaker({ nowProvider: this.nowProvider })
    this.maxConcurrency = Math.max(1, options.maxConcurrency ?? DEFAULT_QUOTE_MAX_CONCURRENCY)
    this.perRequestTimeoutMs = Math.max(
      500,
      options.perRequestTimeoutMs ?? DEFAULT_QUOTE_TIMEOUT_MS
    )
    this.batchTimeoutMs = Math.max(50, options.batchTimeoutMs ?? DEFAULT_QUOTE_BATCH_TIMEOUT_MS)
    this.cnyFxPolicy = options.cnyFxPolicy ?? 'cnh_preferred_with_cny_fallback'
    this.sleepFn =
      options.sleepFn ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))
    this.repository = options.repository
    this.usBrokerQuoteFetcher = options.usBrokerQuoteFetcher ?? null
    this.getUsMarketDataSource = options.getUsMarketDataSource ?? (() => 'public')
    this.getMarketDataSourcePreference = options.getMarketDataSourcePreference ?? (() => 'auto')
    this.onTelemetryEvent = options.onTelemetryEvent
  }

  public setTelemetryEmitter(fn: QuoteServiceOptions['onTelemetryEvent']): void {
    this.onTelemetryEvent = fn
  }

  public setMarketDataSourcePreferenceProvider(fn: () => MarketDataSourcePreference): void {
    this.getMarketDataSourcePreference = fn
  }

  private orderAdaptersByPreference(adapters: readonly QuoteAdapter[]): QuoteAdapter[] {
    const pref = this.getMarketDataSourcePreference()
    if (pref === 'auto' || adapters.length <= 1) return [...adapters]
    const rank = (id: string): number => {
      if (pref === 'tencent') return id.includes('tencent') ? 0 : 1
      if (pref === 'yahoo') return id.includes('yahoo') ? 0 : 1
      if (pref === 'eastmoney') return id.includes('eastmoney') ? 0 : 1
      return 1
    }
    return [...adapters].sort((a, b) => rank(a.id) - rank(b.id))
  }

  public setUsBrokerQuoteIntegration(opts: {
    fetcher?: UsBrokerQuoteFetcherFn | null
    getSource?: () => UsMarketDataSource
  }): void {
    if (opts.fetcher !== undefined) this.usBrokerQuoteFetcher = opts.fetcher
    if (opts.getSource !== undefined) this.getUsMarketDataSource = opts.getSource
  }

  public getCircuitBreaker(): SourceCircuitBreaker {
    return this.circuitBreaker
  }

  /**
   * Serializes requests targeting the SAME provider `sourceId` so HTTP 429 backoff,
   * rate-limit spacing, and circuit-breaker trips immediately protect subsequent items
   * without stalling concurrent requests to OTHER markets/providers.
   */
  private async withSourceGate<T>(sourceId: string, task: () => Promise<T>): Promise<T> {
    const prev = this.sourceGates.get(sourceId) ?? Promise.resolve()
    let release!: () => void
    const current = new Promise<void>((resolve) => {
      release = resolve
    })
    const tail = prev.then(() => current)
    this.sourceGates.set(sourceId, tail)
    await prev
    try {
      return await task()
    } finally {
      release()
      if (this.sourceGates.get(sourceId) === tail) {
        this.sourceGates.delete(sourceId)
      }
    }
  }

  public getDataSources(locale: AppLocale = getAppLocale()): readonly QuoteDataSourceInfo[] {
    return getQuoteDataSources(locale)
  }

  public getRateLimiter(): SourceRateLimiter {
    return this.rateLimiter
  }

  public getProviderTelemetry(): ReadonlyMap<Market, MarketProviderTelemetry> {
    return new Map(
      Array.from(this.telemetry.entries()).map(([market, entry]) => [market, { ...entry }])
    )
  }

  private recordMarketSuccess(
    market: Market,
    sourceUsed: string,
    successAt: string,
    fallbackReason: string | null
  ): void {
    const prev = this.telemetry.get(market)
    this.telemetry.set(market, {
      market,
      lastSuccessAt: successAt,
      lastSourceUsed: sourceUsed,
      lastFallbackReason: fallbackReason,
      lastErrorAt: prev?.lastErrorAt ?? null
    })
    if (fallbackReason) {
      this.onTelemetryEvent?.({
        kind: 'quote_degraded',
        code: 'QUOTE_PROVIDER_FALLBACK',
        source: sourceUsed,
        market
      })
    }
  }

  private recordMarketFailure(market: Market, errorAt: string, reason: string): void {
    const prev = this.telemetry.get(market)
    this.telemetry.set(market, {
      market,
      lastSuccessAt: prev?.lastSuccessAt ?? null,
      lastSourceUsed: prev?.lastSourceUsed ?? null,
      lastFallbackReason: reason,
      lastErrorAt: errorAt
    })
    this.onTelemetryEvent?.({
      kind: 'quote_degraded',
      code: 'QUOTE_PROVIDER_FAILED',
      source: 'quoteService',
      market
    })
  }

  private async waitSourceRateLimit(
    sourceId: string,
    signal?: AbortSignal,
    isCancelled?: () => boolean
  ): Promise<boolean> {
    if (signal?.aborted || isCancelled?.()) {
      return false
    }
    const waitMs = this.rateLimiter.getNextWaitMs(sourceId)
    if (waitMs > 0) {
      if (signal) {
        await new Promise<void>((resolve) => {
          if (signal.aborted || isCancelled?.()) {
            resolve()
            return
          }
          let settled = false
          const finish = (): void => {
            if (settled) return
            settled = true
            signal.removeEventListener('abort', onAbort)
            resolve()
          }
          const onAbort = (): void => finish()
          signal.addEventListener('abort', onAbort, { once: true })
          void this.sleepFn(waitMs).then(finish, finish)
        })
      } else {
        await this.sleepFn(waitMs)
      }
    }
    if (signal?.aborted || isCancelled?.()) {
      return false
    }
    this.rateLimiter.recordRequest(sourceId)
    return true
  }

  private createBatchScopedClient(
    signal?: AbortSignal,
    isCancelled?: () => boolean,
    perRequestTimeoutMs?: number
  ): QuoteSessionClient {
    if (!signal && !isCancelled && perRequestTimeoutMs === undefined) {
      return this.sessionClient
    }
    const parent = this.sessionClient
    const checkCancelled = (): boolean => Boolean(signal?.aborted || isCancelled?.())
    return Object.create(parent, {
      fetch: {
        value: (url: string, fetchOpts?: QuoteFetchOptions) => {
          if (checkCancelled()) {
            return Promise.reject(
              new QuoteFetchError('ABORTED', 'Quote refresh batch cancelled before fetch')
            )
          }
          let mergedSignal = signal
          let cleanupAbortRelay: (() => void) | null = null
          if (fetchOpts?.signal && signal) {
            const combined = new AbortController()
            const relay = (): void => combined.abort()
            if (signal.aborted || fetchOpts.signal.aborted) {
              combined.abort()
            } else {
              const reqSignal = fetchOpts.signal
              signal.addEventListener('abort', relay, { once: true })
              reqSignal.addEventListener('abort', relay, { once: true })
              cleanupAbortRelay = () => {
                signal.removeEventListener('abort', relay)
                reqSignal.removeEventListener('abort', relay)
              }
            }
            mergedSignal = combined.signal
          } else if (fetchOpts?.signal) {
            mergedSignal = fetchOpts.signal
          }
          const resolvedTimeout = fetchOpts?.timeoutMs ?? perRequestTimeoutMs
          const promise = parent.fetch(url, {
            ...fetchOpts,
            ...(resolvedTimeout !== undefined ? { timeoutMs: resolvedTimeout } : {}),
            signal: mergedSignal
          })
          return cleanupAbortRelay ? promise.finally(cleanupAbortRelay) : promise
        }
      }
    }) as QuoteSessionClient
  }

  public async refreshQuotes(
    assets: readonly AssetRecord[],
    fxPairs: readonly string[],
    options?: RefreshQuotesOptions
  ): Promise<RefreshQuotesOutput> {
    const locale = getAppLocale()
    const externalSignal = options?.signal
    const isCancelledFn = options?.isCancelled
    const maxConcurrency = Math.max(1, options?.maxConcurrency ?? this.maxConcurrency)
    const perRequestTimeoutMs = Math.max(
      500,
      options?.perRequestTimeoutMs ?? this.perRequestTimeoutMs
    )
    const batchTimeoutMs = Math.max(50, options?.batchTimeoutMs ?? this.batchTimeoutMs)
    const cnyFxPolicy = options?.cnyFxPolicy ?? this.cnyFxPolicy

    const batchAbortController = new AbortController()
    let timedOut = false
    const onExternalAbort = (): void => {
      batchAbortController.abort(externalSignal?.reason)
    }
    if (externalSignal) {
      if (externalSignal.aborted) {
        batchAbortController.abort(externalSignal.reason)
      } else {
        externalSignal.addEventListener('abort', onExternalAbort, { once: true })
      }
    }
    const batchTimer = setTimeout(() => {
      timedOut = true
      this.onTelemetryEvent?.({
        kind: 'quote_degraded',
        code: 'QUOTE_BATCH_TIMEOUT',
        source: 'quoteService'
      })
      batchAbortController.abort(
        new QuoteFetchError('TIMEOUT', `Quote refresh batch timed out after ${batchTimeoutMs}ms`)
      )
    }, batchTimeoutMs)

    const signal = batchAbortController.signal
    const isExternalCancelled = (): boolean => Boolean(externalSignal?.aborted || isCancelledFn?.())
    const isBatchCancelled = (): boolean => Boolean(signal.aborted || isCancelledFn?.())
    const batchClient = this.createBatchScopedClient(signal, isCancelledFn, perRequestTimeoutMs)

    const proxyMode = this.sessionClient.getProxyConfig().mode
    const quotes: QuoteCacheRecord[] = []
    const unifiedQuotes: UnifiedQuote[] = []
    const fxRates: FxRateRecord[] = []
    const quotePriceTypes: Record<string, PriceObservationType> = {}
    const resolvedQuoteMeta: Array<{
      asset: AssetRecord
      quote: QuoteCacheRecord
      unified: UnifiedQuote
      priceType: PriceObservationType
    }> = []
    const errors: Array<{ target: string; reason: string; code: string }> = []
    let failedCount = 0
    let offlineMode = false
    let cancelled = false

    try {
      const quotableAssets = assets.filter(
        (asset) =>
          !asset.archived &&
          asset.quoteMode === 'auto' &&
          !NON_QUOTABLE_MARKETS.has(asset.market)
      )

      // Opt-In Official Broker US Market Data Routing (default 'public' keeps ordinary holdings on public sources!)
      const activeUsSource: UsMarketDataSource =
        options?.usMarketDataSource ?? this.getUsMarketDataSource()
      const brokerUsQuoteMap = new Map<string, BrokerLiveQuote>()
      let brokerUsFallbackReason: string | null = null
      if (
        (activeUsSource === 'schwab' || activeUsSource === 'ibkr') &&
        this.usBrokerQuoteFetcher &&
        !isBatchCancelled()
      ) {
        const usSymbols = Array.from(
          new Set(
            quotableAssets
              .filter((a) => a.market === 'US')
              .map((a) => a.symbol.trim().toUpperCase())
              .filter(Boolean)
          )
        )
        if (usSymbols.length > 0) {
          try {
            const brokerQuotes = await this.usBrokerQuoteFetcher(activeUsSource, usSymbols)
            for (const bq of brokerQuotes) {
              if (bq && bq.symbol) {
                brokerUsQuoteMap.set(bq.symbol.trim().toUpperCase(), bq)
              }
            }
          } catch (err) {
            brokerUsFallbackReason =
              err instanceof Error ? err.message : `${activeUsSource}_quote_fallback`
          }
        }
      }

      // 1. Refresh asset quotes with bounded concurrency across distinct markets/sources
      await runBoundedParallel(
        quotableAssets,
        maxConcurrency,
        async (asset) => {
          if (isBatchCancelled()) {
            if (isExternalCancelled()) cancelled = true
            return
          }
          if (offlineMode) {
            failedCount += 1
            this.recordMarketFailure(
              asset.market,
              new Date(this.nowProvider()).toISOString(),
              'PROXY_UNREACHABLE'
            )
            return
          }

          // Check Opt-In Official Broker US Quote first (gracefully falls back to public adapters if absent/disconnected)
          if (
            asset.market === 'US' &&
            (activeUsSource === 'schwab' || activeUsSource === 'ibkr')
          ) {
            const bq = brokerUsQuoteMap.get(asset.symbol.trim().toUpperCase())
            const livePrice = asset.priceUnit === 'share'
              ? this.usableBrokerPrice(bq, activeUsSource, asset.symbol, asset.currency) : null
            if (bq && livePrice !== null && Number.isFinite(livePrice) && livePrice > 0) {
              const receivedAt = new Date(this.nowProvider()).toISOString()
              const existing = options?.existingQuotes?.get(asset.id)
              const officialPriceScaled = Math.round(livePrice * PRICE_SCALE)
              const prevCloseScaled =
                bq.close !== null && Number.isFinite(bq.close) && bq.close > 0
                  ? Math.round(bq.close * PRICE_SCALE)
                  : null
              const changeBps =
                bq.changePct !== null && Number.isFinite(bq.changePct)
                  ? Math.round(bq.changePct * 100)
                  : prevCloseScaled && prevCloseScaled > 0
                    ? Math.round(((officialPriceScaled - prevCloseScaled) / prevCloseScaled) * 10_000)
                    : null
              const sourceTag = activeUsSource === 'schwab' ? 'schwab_official' : 'ibkr_official'
              const observedAt = bq.quotedAt || receivedAt
              const brokerQuoteRecord: QuoteCacheRecord = {
                assetId: asset.id,
                officialPriceScaled,
                prevCloseScaled,
                changeBps,
                currency: asset.currency,
                priceUnit: asset.priceUnit,
                quoteAt: observedAt,
                fetchedAt: receivedAt,
                navDate: null,
                source: sourceTag,
                manualOverridePriceScaled: existing?.manualOverridePriceScaled ?? null,
                manualOverrideAt: existing?.manualOverrideAt ?? null
              }
              const brokerUnified: UnifiedQuote = {
                instrumentId: asset.instrumentId ?? `${asset.market}:${asset.symbol}`,
                source: sourceTag,
                originalSymbol: asset.symbol,
                market: asset.market,
                currency: asset.currency,
                priceUnit: asset.priceUnit,
                priceScaled: officialPriceScaled,
                priceType: 'spot',
                marketTradeDate: observedAt.slice(0, 10),
                observedAt,
                firstAvailableAt: receivedAt,
                fetchedAt: receivedAt,
                quality: bq.delayed ? 'delayed' : 'live'
              }
              this.recordMarketSuccess(asset.market, sourceTag, receivedAt, null)
              quotes.push(brokerQuoteRecord)
              unifiedQuotes.push(brokerUnified)
              quotePriceTypes[asset.id] = 'spot'
              resolvedQuoteMeta.push({
                asset,
                quote: brokerQuoteRecord,
                unified: brokerUnified,
                priceType: 'spot'
              })
              return
            }
          }

          const matchingAdapters = this.orderAdaptersByPreference(
            this.adapters.filter((a) => a.supportedMarkets.includes(asset.market))
          )

          if (matchingAdapters.length === 0) {
            failedCount += 1
            this.recordMarketFailure(
              asset.market,
              new Date(this.nowProvider()).toISOString(),
              'NO_ADAPTER'
            )
            errors.push({
              target: `${asset.market}:${asset.symbol}`,
              reason: tShared(locale, 'market:missingAdapter', { market: asset.market }),
              code: 'NO_ADAPTER'
            })
            return
          }

          let resolvedQuote: QuoteCacheRecord | null = null
          let resolvedUnified: UnifiedQuote | null = null
          let resolvedPriceType: PriceObservationType = 'spot'
          let lastErrorCode = 'QUOTE_UNAVAILABLE'
          let lastErrorReason = tShared(locale, 'market:unavailableQuotes')
          let firstFallbackReason: string | null =
            asset.market === 'US' ? brokerUsFallbackReason : null

          for (const adapter of matchingAdapters) {
            if (isBatchCancelled()) {
              if (isExternalCancelled()) cancelled = true
              break
            }

            const attemptOutcome = await this.withSourceGate(adapter.id, async () => {
              if (isBatchCancelled()) {
                return { status: 'cancelled' as const }
              }
              if (offlineMode) {
                return {
                  status: 'proxy_offline' as const,
                  code: 'PROXY_UNREACHABLE',
                  reason: tShared(locale, 'market:unavailableQuotes')
                }
              }
              if (!this.circuitBreaker.canAttempt(adapter.id)) {
                return {
                  status: 'circuit_open' as const,
                  code: 'CIRCUIT_OPEN',
                  reason: tShared(locale, 'market:backoff', { source: adapter.id })
                }
              }
              if (this.rateLimiter.isBackedOff(adapter.id)) {
                return {
                  status: 'rate_limited' as const,
                  code: 'RATE_LIMITED',
                  reason: tShared(locale, 'market:backoff', { source: adapter.id })
                }
              }

              try {
                const canProceed = await this.waitSourceRateLimit(adapter.id, signal, isCancelledFn)
                if (!canProceed || isBatchCancelled()) {
                  return { status: 'cancelled' as const }
                }
                const candidate = await adapter.fetchAssetQuote(
                  asset,
                  batchClient,
                  this.nowProvider()
                )
                // Stamp actual post-response receipt time so a request spanning local midnight never backdates fetchedAt.
                const receivedAt = new Date(this.nowProvider()).toISOString()
                if (isBatchCancelled()) {
                  return { status: 'cancelled' as const }
                }
                if (!candidate) {
                  return { status: 'empty' as const }
                }
                const stampedCandidate: QuoteCandidate = { ...candidate, fetchedAt: receivedAt }

                const compat = validateQuoteCompatibility(asset, stampedCandidate, locale)
                if (!compat.ok) {
                  return {
                    status: 'mismatch' as const,
                    code: 'UNIT_MISMATCH',
                    reason: compat.reason
                  }
                }

                this.rateLimiter.recordSuccess(adapter.id)
                this.circuitBreaker.recordSuccess(adapter.id)
                return { status: 'ok' as const, candidate: stampedCandidate, receivedAt }
              } catch (err) {
                if (isBatchCancelled()) {
                  return { status: 'cancelled' as const }
                }
                if (err instanceof QuoteFetchError) {
                  if (err.code === 'ABORTED' && isBatchCancelled()) {
                    return { status: 'cancelled' as const }
                  }
                  if (err.code === 'RATE_LIMITED') {
                    this.rateLimiter.recordRateLimit(adapter.id, err.retryAfterMs)
                    return {
                      status: 'rate_limited' as const,
                      code: 'RATE_LIMITED',
                      reason: err.message
                    }
                  }
                  if (err.code === 'PROXY_UNREACHABLE') {
                    offlineMode = true
                    return {
                      status: 'proxy_offline' as const,
                      code: 'PROXY_UNREACHABLE',
                      reason: err.message
                    }
                  }
                  this.circuitBreaker.recordFailure(adapter.id)
                  return { status: 'error' as const, code: err.code, reason: err.message }
                }
                this.circuitBreaker.recordFailure(adapter.id)
                return {
                  status: 'error' as const,
                  code: 'ADAPTER_ERROR',
                  reason: err instanceof Error ? err.message : tShared(locale, 'market:adapterError')
                }
              }
            })

            if (attemptOutcome.status === 'cancelled') {
              if (isExternalCancelled()) cancelled = true
              break
            }
            if (attemptOutcome.status === 'proxy_offline') {
              lastErrorCode = attemptOutcome.code
              lastErrorReason = attemptOutcome.reason
              if (!firstFallbackReason) firstFallbackReason = `${adapter.id}: PROXY_UNREACHABLE`
              break
            }
            if (attemptOutcome.status === 'circuit_open' || attemptOutcome.status === 'rate_limited') {
              lastErrorCode = attemptOutcome.code
              lastErrorReason = attemptOutcome.reason
              if (!firstFallbackReason) firstFallbackReason = `${adapter.id}: ${attemptOutcome.code}`
              continue
            }
            if (attemptOutcome.status === 'empty') {
              if (!firstFallbackReason) firstFallbackReason = `${adapter.id}: QUOTE_UNAVAILABLE`
              continue
            }
            if (attemptOutcome.status === 'mismatch' || attemptOutcome.status === 'error') {
              lastErrorCode = attemptOutcome.code
              lastErrorReason = attemptOutcome.reason
              if (!firstFallbackReason) firstFallbackReason = `${adapter.id}: ${attemptOutcome.code}`
              continue
            }

            const { candidate: stampedCandidate, receivedAt } = attemptOutcome
            const existing = options?.existingQuotes?.get(asset.id)
            const honestObservedAt: string | null =
              stampedCandidate.observedAt !== undefined
                ? stampedCandidate.observedAt
                : stampedCandidate.quoteAt && stampedCandidate.quoteAt !== 'unknown'
                  ? stampedCandidate.quoteAt
                  : null
            const honestQuoteAt = honestObservedAt ?? 'unknown'
            const marketTradeDate =
              stampedCandidate.navDate ??
              stampedCandidate.marketTradeDate ??
              (honestObservedAt && /^\d{4}-\d{2}-\d{2}/.test(honestObservedAt)
                ? honestObservedAt.slice(0, 10)
                : null)
            const quality: UnifiedQuoteQuality =
              stampedCandidate.priceType === 'official_nav'
                ? 'official_nav'
                : honestObservedAt === null
                  ? 'degraded'
                  : 'live'

            resolvedPriceType = stampedCandidate.priceType
            resolvedQuote = {
              assetId: asset.id,
              officialPriceScaled: stampedCandidate.officialPriceScaled,
              prevCloseScaled: stampedCandidate.prevCloseScaled,
              changeBps: stampedCandidate.changeBps,
              currency: stampedCandidate.currency,
              priceUnit: stampedCandidate.priceUnit,
              quoteAt: honestQuoteAt,
              fetchedAt: receivedAt,
              navDate: stampedCandidate.navDate,
              source: stampedCandidate.source,
              manualOverridePriceScaled: existing?.manualOverridePriceScaled ?? null,
              manualOverrideAt: existing?.manualOverrideAt ?? null
            }
            resolvedUnified = {
              instrumentId: asset.instrumentId ?? `${asset.market}:${asset.symbol}`,
              source: stampedCandidate.source,
              originalSymbol: stampedCandidate.originalSymbol ?? asset.symbol,
              market: stampedCandidate.market,
              currency: stampedCandidate.currency,
              priceUnit: stampedCandidate.priceUnit,
              priceScaled: stampedCandidate.officialPriceScaled,
              priceType: stampedCandidate.priceType,
              marketTradeDate,
              observedAt: honestObservedAt,
              firstAvailableAt: receivedAt,
              fetchedAt: receivedAt,
              quality
            }
            this.recordMarketSuccess(
              asset.market,
              stampedCandidate.source,
              receivedAt,
              firstFallbackReason
            )
            break
          }

          if (cancelled || isExternalCancelled()) {
            cancelled = true
            return
          }

          if (resolvedQuote && resolvedUnified) {
            quotes.push(resolvedQuote)
            unifiedQuotes.push(resolvedUnified)
            quotePriceTypes[asset.id] = resolvedPriceType
            resolvedQuoteMeta.push({
              asset,
              quote: resolvedQuote,
              unified: resolvedUnified,
              priceType: resolvedPriceType
            })
          } else if (!isBatchCancelled()) {
            failedCount += 1
            this.recordMarketFailure(
              asset.market,
              new Date(this.nowProvider()).toISOString(),
              firstFallbackReason ?? lastErrorCode
            )
            errors.push({
              target: `${asset.market}:${asset.symbol}`,
              reason: lastErrorReason,
              code: lastErrorCode
            })
          }
        },
        isBatchCancelled
      )

      // 2. Refresh FX pairs in a separate bounded parallel lane (ZERO 1:1 fallback on failure!)
      const uniquePairs = Array.from(new Set(fxPairs.map((p) => p.trim().toUpperCase())))
      if (!cancelled && !isBatchCancelled()) {
        await runBoundedParallel(
          uniquePairs,
          maxConcurrency,
          async (pair) => {
            if (cancelled || isBatchCancelled()) {
              if (isExternalCancelled()) cancelled = true
              return
            }
            const parsed = parseFxPair(pair)
            if (!parsed) {
              errors.push({
                target: pair,
                reason: tShared(locale, 'market:invalidPair', { pair }),
                code: 'INVALID_FX_PAIR'
              })
              return
            }

            const [fromCurrency, toCurrency] = parsed
            const nowIso = new Date(this.nowProvider()).toISOString()

            if (fromCurrency === toCurrency) {
              const existingFx = options?.existingFxRates?.get(pair)
              fxRates.push({
                pair,
                rateMicros: FX_SCALE,
                quoteAt: nowIso,
                fetchedAt: nowIso,
                source: 'identity',
                manualOverrideMicros: existingFx?.manualOverrideMicros ?? null
              })
              return
            }

            if (offlineMode) {
              errors.push({
                target: pair,
                reason: tShared(locale, 'market:offlineFx'),
                code: 'PROXY_UNREACHABLE'
              })
              return
            }

            let resolvedFx: FxRateRecord | null = null
            let lastErrorCode = 'FX_UNAVAILABLE'
            let lastErrorReason = tShared(locale, 'market:unavailableFx', { pair })

            for (const adapter of this.fxAdapters) {
              if (isBatchCancelled()) {
                if (isExternalCancelled()) cancelled = true
                break
              }

              const fxOutcome = await this.withSourceGate(`fx:${adapter.id}`, async () => {
                if (isBatchCancelled()) return { status: 'cancelled' as const }
                if (offlineMode) {
                  return {
                    status: 'proxy_offline' as const,
                    code: 'PROXY_UNREACHABLE',
                    reason: tShared(locale, 'market:offlineFx')
                  }
                }
                if (!this.circuitBreaker.canAttempt(`fx:${adapter.id}`)) {
                  return {
                    status: 'circuit_open' as const,
                    code: 'CIRCUIT_OPEN',
                    reason: tShared(locale, 'market:fxBackoff', { source: adapter.id })
                  }
                }
                if (this.rateLimiter.isBackedOff(adapter.id)) {
                  return {
                    status: 'rate_limited' as const,
                    code: 'RATE_LIMITED',
                    reason: tShared(locale, 'market:fxBackoff', { source: adapter.id })
                  }
                }

                try {
                  const canProceed = await this.waitSourceRateLimit(adapter.id, signal, isCancelledFn)
                  if (!canProceed || isBatchCancelled()) {
                    return { status: 'cancelled' as const }
                  }
                  const candidate = await adapter.fetchFxRate(
                    fromCurrency,
                    toCurrency,
                    batchClient,
                    this.nowProvider(),
                    { cnyFxPolicy }
                  )
                  const receivedAt = new Date(this.nowProvider()).toISOString()
                  if (isBatchCancelled()) {
                    return { status: 'cancelled' as const }
                  }
                  if (!candidate || candidate.rateMicros <= 0) {
                    return { status: 'empty' as const }
                  }

                  this.rateLimiter.recordSuccess(adapter.id)
                  this.circuitBreaker.recordSuccess(`fx:${adapter.id}`)
                  return { status: 'ok' as const, candidate, receivedAt }
                } catch (err) {
                  if (isBatchCancelled()) {
                    return { status: 'cancelled' as const }
                  }
                  if (err instanceof QuoteFetchError) {
                    if (err.code === 'RATE_LIMITED') {
                      this.rateLimiter.recordRateLimit(adapter.id, err.retryAfterMs)
                      return {
                        status: 'rate_limited' as const,
                        code: 'RATE_LIMITED',
                        reason: err.message
                      }
                    }
                    if (err.code === 'PROXY_UNREACHABLE') {
                      offlineMode = true
                      return {
                        status: 'proxy_offline' as const,
                        code: 'PROXY_UNREACHABLE',
                        reason: err.message
                      }
                    }
                    this.circuitBreaker.recordFailure(`fx:${adapter.id}`)
                    return { status: 'error' as const, code: err.code, reason: err.message }
                  }
                  this.circuitBreaker.recordFailure(`fx:${adapter.id}`)
                  return {
                    status: 'error' as const,
                    code: 'FX_ERROR',
                    reason:
                      err instanceof Error ? err.message : tShared(locale, 'market:fxAdapterError')
                  }
                }
              })

              if (fxOutcome.status === 'cancelled') {
                if (isExternalCancelled()) cancelled = true
                break
              }
              if (fxOutcome.status === 'proxy_offline') {
                lastErrorCode = fxOutcome.code
                lastErrorReason = fxOutcome.reason
                break
              }
              if (
                fxOutcome.status === 'circuit_open' ||
                fxOutcome.status === 'rate_limited' ||
                fxOutcome.status === 'error'
              ) {
                lastErrorCode = fxOutcome.code
                lastErrorReason = fxOutcome.reason
                continue
              }
              if (fxOutcome.status === 'empty') {
                continue
              }

              const existingFx = options?.existingFxRates?.get(pair)
              const honestFxQuoteAt =
                fxOutcome.candidate.observedAt !== undefined
                  ? (fxOutcome.candidate.observedAt ?? 'unknown')
                  : fxOutcome.candidate.quoteAt
              resolvedFx = {
                pair,
                rateMicros: fxOutcome.candidate.rateMicros,
                quoteAt: honestFxQuoteAt,
                fetchedAt: fxOutcome.receivedAt,
                source: fxOutcome.candidate.source,
                manualOverrideMicros: existingFx?.manualOverrideMicros ?? null
              }
              break
            }

            if (cancelled || isExternalCancelled()) {
              cancelled = true
              return
            }

            if (resolvedFx) {
              fxRates.push(resolvedFx)
            } else if (!isBatchCancelled()) {
              // Redline 5: NEVER fabricate a 1:1 fallback rate on failure!
              errors.push({
                target: pair,
                reason: lastErrorReason,
                code: lastErrorCode
              })
            }
          },
          isBatchCancelled
        )
      }

      const refreshedAt = new Date(this.nowProvider()).toISOString()

      // Persist already-fetched forward price_observations & fx_history even on batch timeout
      // (skip ONLY on explicit external cancellation, e.g. profile switch / app lock).
      const persistence = options?.repository ?? this.repository
      if (!cancelled && !isExternalCancelled() && persistence) {
        for (const item of resolvedQuoteMeta) {
          if (item.quote.officialPriceScaled <= 0) continue
          const instrumentId =
            item.asset.instrumentId ??
            persistence.ensureInstrumentForAsset({
              market: item.asset.market,
              symbol: item.asset.symbol,
              name: item.asset.name,
              currency: item.asset.currency,
              priceUnit: item.asset.priceUnit,
              assetClass: item.asset.assetClass
            }).id
          const tradeDate =
            item.quote.navDate ??
            item.unified.marketTradeDate ??
            item.quote.fetchedAt.slice(0, 10)
          persistence.recordPriceObservation({
            instrumentId,
            tradeDate,
            observedAt: item.quote.quoteAt,
            firstAvailableAt: item.quote.fetchedAt,
            priceScaled: item.quote.officialPriceScaled,
            prevCloseScaled:
              item.quote.prevCloseScaled !== null && item.quote.prevCloseScaled > 0
                ? item.quote.prevCloseScaled
                : null,
            currency: item.quote.currency,
            priceUnit: item.quote.priceUnit,
            priceType: item.priceType,
            source: item.quote.source,
            isStale: item.unified.quality === 'degraded',
            isManual: false
          })
        }
        if (fxRates.length > 0) {
          const fxHistoryDate = getTodayIsoInTimezone(new Date(this.nowProvider()), 'Asia/Shanghai')
          persistence.saveFxBatch(fxRates, fxHistoryDate)
        }
      }

      return {
        quotes,
        unifiedQuotes,
        fxRates,
        cancelled: cancelled || isExternalCancelled(),
        timedOut,
        quotePriceTypes,
        result: {
          updatedCount: quotes.length,
          failedCount,
          fxUpdatedCount: fxRates.length,
          offlineMode,
          proxyMode,
          errors,
          refreshedAt
        }
      }
    } finally {
      clearTimeout(batchTimer)
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort)
      }
    }
  }

  /**
   * Refreshes active quotable benchmark definitions strictly through existing `quotesSession` adapters
   * (respecting ALLOWED_QUOTE_HOSTS, unit matching, rate limits, proxy isolation, and AbortSignal).
   * Skips non-quotable benchmarks (`cpi_monthly`, `custom_blend`, inactive, or missing market/symbol).
   */
  public async refreshBenchmarks(
    benchmarks?: readonly BenchmarkDefinitionRecord[],
    options?: RefreshBenchmarksOptions
  ): Promise<RefreshBenchmarksOutput> {
    const locale = getAppLocale()
    const signal = options?.signal
    const isCancelledFn = options?.isCancelled
    const isBatchCancelled = (): boolean => Boolean(signal?.aborted || isCancelledFn?.())
    const batchClient = this.createBatchScopedClient(signal, isCancelledFn)
    const persistence = options?.repository ?? this.repository

    const sourceList = benchmarks ?? persistence?.listBenchmarks?.() ?? []
    const points: BenchmarkPointRecord[] = []
    const failedIds: string[] = []
    const skippedIds: string[] = []
    const errors: Array<{ benchmarkId: string; reason: string; code: string }> = []
    let offlineMode = false
    let cancelled = false

    for (const bm of sourceList) {
      if (
        !bm.active ||
        bm.kind === 'cpi_monthly' ||
        bm.kind === 'custom_blend' ||
        bm.market === null ||
        bm.symbol === null ||
        bm.symbol.trim().length === 0 ||
        NON_QUOTABLE_MARKETS.has(bm.market)
      ) {
        skippedIds.push(bm.id)
        continue
      }

      if (isBatchCancelled()) {
        cancelled = true
        break
      }

      if (offlineMode) {
        failedIds.push(bm.id)
        this.recordMarketFailure(
          bm.market,
          new Date(this.nowProvider()).toISOString(),
          'PROXY_UNREACHABLE'
        )
        errors.push({
          benchmarkId: bm.id,
          reason: tShared(locale, 'market:offlineBenchmarks'),
          code: 'PROXY_UNREACHABLE'
        })
        continue
      }

      const { asset: syntheticAsset, hint: benchmarkHint } = buildSyntheticBenchmarkTarget(bm)
      const matchingAdapters = this.adapters.filter((a) =>
        a.supportedMarkets.includes(syntheticAsset.market)
      )
      if (matchingAdapters.length === 0) {
        failedIds.push(bm.id)
        this.recordMarketFailure(
          syntheticAsset.market,
          new Date(this.nowProvider()).toISOString(),
          'NO_ADAPTER'
        )
        errors.push({
          benchmarkId: bm.id,
          reason: tShared(locale, 'market:missingBenchmarkAdapter', { market: syntheticAsset.market }),
          code: 'NO_ADAPTER'
        })
        continue
      }

      let resolvedPoint: BenchmarkPointRecord | null = null
      let lastErrorCode = 'QUOTE_UNAVAILABLE'
      let lastErrorReason = tShared(locale, 'market:unavailableBenchmarks')
      let firstFallbackReason: string | null = null

      for (const adapter of matchingAdapters) {
        if (isBatchCancelled()) {
          cancelled = true
          break
        }
        const applicable = isBenchmarkAdapterApplicable(adapter.id, benchmarkHint)
        if (this.rateLimiter.isBackedOff(adapter.id)) {
          lastErrorCode = 'RATE_LIMITED'
          lastErrorReason = tShared(locale, 'market:backoff', { source: adapter.id })
          if (applicable && !firstFallbackReason) {
            firstFallbackReason = `${adapter.id}: RATE_LIMITED`
          }
          continue
        }

        try {
          const canProceed = await this.waitSourceRateLimit(adapter.id, signal, isCancelledFn)
          if (!canProceed || isBatchCancelled()) {
            cancelled = true
            break
          }

          const candidate = await adapter.fetchAssetQuote(
            syntheticAsset,
            batchClient,
            this.nowProvider(),
            benchmarkHint
          )
          const receivedAt = new Date(this.nowProvider()).toISOString()
          if (isBatchCancelled()) {
            cancelled = true
            break
          }
          if (!candidate) {
            if (applicable && !firstFallbackReason) {
              firstFallbackReason = `${adapter.id}: QUOTE_UNAVAILABLE`
            }
            continue
          }
          const stampedCandidate: QuoteCandidate = { ...candidate, fetchedAt: receivedAt }

          const compat = validateBenchmarkQuoteCompatibility(bm, syntheticAsset, stampedCandidate, locale)
          if (!compat.ok) {
            lastErrorCode = 'UNIT_MISMATCH'
            lastErrorReason = compat.reason
            if (applicable && !firstFallbackReason) {
              firstFallbackReason = `${adapter.id}: UNIT_MISMATCH`
            }
            continue
          }

          this.rateLimiter.recordSuccess(adapter.id)
          this.circuitBreaker.recordSuccess(adapter.id)
          const pointDate =
            stampedCandidate.navDate ??
            stampedCandidate.marketTradeDate ??
            (/^\d{4}-\d{2}-\d{2}/.test(stampedCandidate.quoteAt)
              ? stampedCandidate.quoteAt.slice(0, 10)
              : receivedAt.slice(0, 10))
          resolvedPoint = {
            benchmarkId: bm.id,
            pointDate,
            valueScaled: stampedCandidate.officialPriceScaled,
            currency: stampedCandidate.currency,
            source: stampedCandidate.source,
            isManual: false,
            firstAvailableAt: receivedAt
          }
          this.recordMarketSuccess(
            syntheticAsset.market,
            stampedCandidate.source,
            receivedAt,
            firstFallbackReason
          )
          break
        } catch (err) {
          if (isBatchCancelled()) {
            cancelled = true
            break
          }
          if (err instanceof QuoteFetchError) {
            if (err.code === 'ABORTED' && isBatchCancelled()) {
              cancelled = true
              break
            }
            if (err.code === 'RATE_LIMITED') {
              this.rateLimiter.recordRateLimit(adapter.id, err.retryAfterMs)
              lastErrorCode = 'RATE_LIMITED'
              lastErrorReason = err.message
              if (applicable && !firstFallbackReason) {
                firstFallbackReason = `${adapter.id}: RATE_LIMITED`
              }
              continue
            }
            if (err.code === 'PROXY_UNREACHABLE') {
              offlineMode = true
              lastErrorCode = 'PROXY_UNREACHABLE'
              lastErrorReason = err.message
              if (applicable && !firstFallbackReason) {
                firstFallbackReason = `${adapter.id}: PROXY_UNREACHABLE`
              }
              break
            }
            lastErrorCode = err.code
            lastErrorReason = err.message
            if (applicable && !firstFallbackReason) {
              firstFallbackReason = `${adapter.id}: ${err.code}`
            }
          } else {
            lastErrorCode = 'ADAPTER_ERROR'
            lastErrorReason = err instanceof Error ? err.message : tShared(locale, 'market:adapterError')
            if (applicable && !firstFallbackReason) {
              firstFallbackReason = `${adapter.id}: ADAPTER_ERROR`
            }
          }
        }
      }

      if (cancelled || isBatchCancelled()) {
        cancelled = true
        break
      }

      if (resolvedPoint) {
        points.push(resolvedPoint)
      } else {
        failedIds.push(bm.id)
        this.recordMarketFailure(
          syntheticAsset.market,
          new Date(this.nowProvider()).toISOString(),
          firstFallbackReason ?? lastErrorCode
        )
        errors.push({
          benchmarkId: bm.id,
          reason: lastErrorReason,
          code: lastErrorCode
        })
      }
    }

    const refreshedAt = new Date(this.nowProvider()).toISOString()

    if (!cancelled && !isBatchCancelled() && points.length > 0 && persistence?.saveBenchmarkPointsBatch) {
      persistence.saveBenchmarkPointsBatch(points)
    }

    return {
      points,
      cancelled,
      refreshedCount: points.length,
      failedIds,
      skippedIds,
      result: {
        updatedCount: points.length,
        failedCount: failedIds.length,
        offlineMode,
        errors,
        refreshedAt
      }
    }
  }

  /**
   * Refreshes latest quotes for Watchlist items strictly through existing `quotesSession`
   * adapters & `ALLOWED_QUOTE_HOSTS`, without creating any `assets` or `quotes_cache` rows.
   */
  public async refreshWatchlistQuotes(
    items: readonly WatchlistItemRecord[],
    options?: RefreshWatchlistQuotesOptions
  ): Promise<RefreshWatchlistQuotesOutput> {
    const locale = getAppLocale()
    const signal = options?.signal
    const isCancelledFn = options?.isCancelled
    const isBatchCancelled = (): boolean => Boolean(signal?.aborted || isCancelledFn?.())
    const batchClient = this.createBatchScopedClient(signal, isCancelledFn)

    const updates: WatchlistQuoteUpdate[] = []
    const failedIds: string[] = []
    const errors: Array<{ id: string; symbol: string; reason: string; code: string }> = []
    let offlineMode = false
    let cancelled = false

    for (const item of items) {
      if (isBatchCancelled()) {
        cancelled = true
        break
      }
      if (NON_QUOTABLE_MARKETS.has(item.market)) {
        failedIds.push(item.id)
        errors.push({
          id: item.id,
          symbol: item.symbol,
          reason: tShared(locale, 'market:unsupportedMarket', { market: item.market }),
          code: 'NON_QUOTABLE_MARKET'
        })
        continue
      }
      if (offlineMode) {
        failedIds.push(item.id)
        this.recordMarketFailure(
          item.market,
          new Date(this.nowProvider()).toISOString(),
          'PROXY_UNREACHABLE'
        )
        errors.push({
          id: item.id,
          symbol: item.symbol,
          reason: tShared(locale, 'market:offlineWatchlist'),
          code: 'PROXY_UNREACHABLE'
        })
        continue
      }

      const syntheticAsset = buildSyntheticWatchlistAsset(item)
      const matchingAdapters = this.adapters.filter((a) =>
        a.supportedMarkets.includes(syntheticAsset.market)
      )
      if (matchingAdapters.length === 0) {
        failedIds.push(item.id)
        this.recordMarketFailure(
          item.market,
          new Date(this.nowProvider()).toISOString(),
          'NO_ADAPTER'
        )
        errors.push({
          id: item.id,
          symbol: item.symbol,
          reason: tShared(locale, 'market:missingAdapter', { market: item.market }),
          code: 'NO_ADAPTER'
        })
        continue
      }

      let resolved: WatchlistQuoteUpdate | null = null
      let lastErrorCode = 'QUOTE_UNAVAILABLE'
      let lastErrorReason = tShared(locale, 'market:unavailableQuotes')
      let firstFallbackReason: string | null = null

      for (const adapter of matchingAdapters) {
        if (isBatchCancelled()) {
          cancelled = true
          break
        }
        if (this.rateLimiter.isBackedOff(adapter.id)) {
          lastErrorCode = 'RATE_LIMITED'
          lastErrorReason = tShared(locale, 'market:backoff', { source: adapter.id })
          if (!firstFallbackReason) firstFallbackReason = `${adapter.id}: RATE_LIMITED`
          continue
        }

        try {
          const canProceed = await this.waitSourceRateLimit(adapter.id, signal, isCancelledFn)
          if (!canProceed || isBatchCancelled()) {
            cancelled = true
            break
          }

          const candidate = await adapter.fetchAssetQuote(
            syntheticAsset,
            batchClient,
            this.nowProvider()
          )
          const receivedAt = new Date(this.nowProvider()).toISOString()
          if (isBatchCancelled()) {
            cancelled = true
            break
          }
          if (!candidate) {
            if (!firstFallbackReason) firstFallbackReason = `${adapter.id}: QUOTE_UNAVAILABLE`
            continue
          }
          const stampedCandidate: QuoteCandidate = { ...candidate, fetchedAt: receivedAt }

          const compat = validateQuoteCompatibility(syntheticAsset, stampedCandidate, locale)
          if (!compat.ok) {
            lastErrorCode = 'UNIT_MISMATCH'
            lastErrorReason = compat.reason
            if (!firstFallbackReason) firstFallbackReason = `${adapter.id}: UNIT_MISMATCH`
            continue
          }

          this.rateLimiter.recordSuccess(adapter.id)
          resolved = {
            itemId: item.id,
            instrumentId: item.instrumentId,
            priceScaled: stampedCandidate.officialPriceScaled,
            quoteAt: stampedCandidate.quoteAt,
            fetchedAt: receivedAt,
            source: stampedCandidate.source
          }
          this.recordMarketSuccess(
            item.market,
            stampedCandidate.source,
            receivedAt,
            firstFallbackReason
          )
          break
        } catch (err) {
          if (isBatchCancelled()) {
            cancelled = true
            break
          }
          if (err instanceof QuoteFetchError) {
            if (err.code === 'ABORTED' && isBatchCancelled()) {
              cancelled = true
              break
            }
            if (err.code === 'RATE_LIMITED') {
              this.rateLimiter.recordRateLimit(adapter.id, err.retryAfterMs)
              lastErrorCode = 'RATE_LIMITED'
              lastErrorReason = err.message
              if (!firstFallbackReason) firstFallbackReason = `${adapter.id}: RATE_LIMITED`
              continue
            }
            if (err.code === 'PROXY_UNREACHABLE') {
              offlineMode = true
              lastErrorCode = 'PROXY_UNREACHABLE'
              lastErrorReason = err.message
              if (!firstFallbackReason) firstFallbackReason = `${adapter.id}: PROXY_UNREACHABLE`
              break
            }
            lastErrorCode = err.code
            lastErrorReason = err.message
            if (!firstFallbackReason) firstFallbackReason = `${adapter.id}: ${err.code}`
          } else {
            lastErrorCode = 'ADAPTER_ERROR'
            lastErrorReason = err instanceof Error ? err.message : tShared(locale, 'market:adapterError')
            if (!firstFallbackReason) firstFallbackReason = `${adapter.id}: ADAPTER_ERROR`
          }
        }
      }

      if (cancelled || isBatchCancelled()) {
        cancelled = true
        break
      }

      if (resolved) {
        updates.push(resolved)
      } else {
        failedIds.push(item.id)
        this.recordMarketFailure(
          item.market,
          new Date(this.nowProvider()).toISOString(),
          firstFallbackReason ?? lastErrorCode
        )
        errors.push({
          id: item.id,
          symbol: item.symbol,
          reason: lastErrorReason,
          code: lastErrorCode
        })
      }
    }

    const refreshedAt = new Date(this.nowProvider()).toISOString()
    return {
      updates,
      refreshedCount: updates.length,
      failedIds,
      errors,
      offlineMode,
      refreshedAt,
      cancelled
    }
  }

  /**
   * Attempts to fetch top-10 quarterly holdings disclosure for a 6-digit CN fund strictly through
   * already-allowlisted Eastmoney hosts (`api.fund.eastmoney.com`), falling back cleanly to
   * `unsupported_format` guiding standard CSV import for unsupported symbols or payload formats.
   */
  public async fetchFundQuarterlyDisclosure(
    params: { fundSymbol: string; fundName?: string; instrumentId?: string | null },
    options?: FetchFundDisclosureOptions,
    locale: AppLocale = getAppLocale()
  ): Promise<FetchFundDisclosureOutput> {
    const unsupportedMsg = tShared(locale, 'market:useDisclosureCsv')
    const cleanCode = params.fundSymbol
      .trim()
      .toUpperCase()
      .replace(/\.(SH|SS|SZ|OF)$/i, '')
    if (!/^\d{6}$/.test(cleanCode)) {
      return {
        disclosure: null,
        status: 'unsupported_format',
        offlineMode: false,
        message: unsupportedMsg
      }
    }

    const signal = options?.signal
    const isCancelledFn = options?.isCancelled
    if (signal?.aborted || isCancelledFn?.()) {
      return {
        disclosure: null,
        status: 'error',
        offlineMode: false,
        message: tShared(locale, 'market:disclosureCancelled')
      }
    }

    const batchClient = this.createBatchScopedClient(signal, isCancelledFn)
    const url = `https://api.fund.eastmoney.com/f10/FundHoldings?fundCode=${encodeURIComponent(cleanCode)}&type=jjcc&topline=10`

    try {
      const canProceed = await this.waitSourceRateLimit('eastmoney_fund', signal, isCancelledFn)
      if (!canProceed || signal?.aborted || isCancelledFn?.()) {
        return {
          disclosure: null,
          status: 'error',
          offlineMode: false,
          message: tShared(locale, 'market:disclosureCancelled')
        }
      }

      const res = await batchClient.fetch(url, {
        headers: {
          Referer: 'https://fund.eastmoney.com/'
        }
      })
      if (res.status < 200 || res.status >= 300) {
        return {
          disclosure: null,
          status: 'unsupported_format',
          offlineMode: false,
          message: unsupportedMsg
        }
      }

      let payload: unknown
      try {
        payload = res.json()
      } catch {
        return {
          disclosure: null,
          status: 'unsupported_format',
          offlineMode: false,
          message: unsupportedMsg
        }
      }

      const root = payload as {
        Data?: {
          ReportPeriod?: string
          DisclosedAt?: string
          FundHoldings?: Array<{
            Rank?: number
            Symbol?: string
            Name?: string
            Market?: Market | null
            WeightPct?: number | string
            WeightBps?: number
          }>
        }
        Datas?: Array<{
          GPDM?: string
          GPJC?: string
          JZBL?: number | string
          JZRQ?: string
        }>
      }

      const holdings: FundDisclosureHolding[] = []
      let reportPeriod = ''
      let disclosedAt = ''

      if (Array.isArray(root?.Data?.FundHoldings) && root.Data.FundHoldings.length > 0) {
        reportPeriod = root.Data.ReportPeriod?.trim() || ''
        disclosedAt = root.Data.DisclosedAt?.trim() || ''
        root.Data.FundHoldings.forEach((h, idx) => {
          const sym = (h.Symbol ?? '').trim()
          if (!sym) return
          const weightBps =
            typeof h.WeightBps === 'number' && Number.isFinite(h.WeightBps)
              ? Math.round(h.WeightBps)
              : typeof h.WeightPct === 'number'
                ? Math.round(h.WeightPct * 100)
                : typeof h.WeightPct === 'string'
                  ? Math.round(Number.parseFloat(h.WeightPct) * 100)
                  : 0
          if (!Number.isSafeInteger(weightBps) || weightBps <= 0) return
          holdings.push({
            rank: typeof h.Rank === 'number' && h.Rank > 0 ? h.Rank : idx + 1,
            underlyingSymbol: sym,
            underlyingName: (h.Name ?? sym).trim() || sym,
            market: h.Market ?? null,
            weightBps
          })
        })
      } else if (Array.isArray(root?.Datas) && root.Datas.length > 0) {
        root.Datas.forEach((h, idx) => {
          const sym = (h.GPDM ?? '').trim()
          if (!sym) return
          const pct =
            typeof h.JZBL === 'number'
              ? h.JZBL
              : typeof h.JZBL === 'string'
                ? Number.parseFloat(h.JZBL)
                : Number.NaN
          const weightBps = Number.isFinite(pct) ? Math.round(pct * 100) : 0
          if (!Number.isSafeInteger(weightBps) || weightBps <= 0) return
          if (!disclosedAt && typeof h.JZRQ === 'string' && /^\d{4}-\d{2}-\d{2}/.test(h.JZRQ)) {
            disclosedAt = h.JZRQ.slice(0, 10)
          }
          holdings.push({
            rank: idx + 1,
            underlyingSymbol: sym,
            underlyingName: (h.GPJC ?? sym).trim() || sym,
            market: null,
            weightBps
          })
        })
      }

      const coverageBps = holdings.reduce((acc, h) => acc + h.weightBps, 0)
      if (holdings.length === 0 || coverageBps > 10_000) {
        return {
          disclosure: null,
          status: 'unsupported_format',
          offlineMode: false,
          message: unsupportedMsg
        }
      }

      const nowDate = new Date(this.nowProvider()).toISOString().slice(0, 10)
      const resolvedDisclosedAt = disclosedAt || nowDate
      const resolvedPeriod =
        reportPeriod ||
        `${resolvedDisclosedAt.slice(0, 4)}-Q${Math.ceil(Number.parseInt(resolvedDisclosedAt.slice(5, 7), 10) / 3)}`

      this.rateLimiter.recordSuccess('eastmoney_fund')
      return {
        disclosure: {
          instrumentId: params.instrumentId ?? null,
          fundSymbol: params.fundSymbol.trim().toUpperCase(),
          fundName: params.fundName?.trim() || params.fundSymbol.trim().toUpperCase(),
          reportPeriod: resolvedPeriod,
          disclosedAt: resolvedDisclosedAt,
          templateVersion: 'eastmoney-f10-v1',
          weightDenominator: 'nav',
          sourceUrl: url,
          sourceName: 'eastmoney_fund_f10',
          holdings
        },
        status: 'ok',
        offlineMode: false,
        message: tShared(locale, 'market:disclosureResult', {
          period: resolvedPeriod,
          count: holdings.length,
          coverage: (coverageBps / 100).toFixed(2)
        })
      }
    } catch (err) {
      if (err instanceof QuoteFetchError) {
        if (err.code === 'RATE_LIMITED') {
          this.rateLimiter.recordRateLimit('eastmoney_fund', err.retryAfterMs)
          return {
            disclosure: null,
            status: 'error',
            offlineMode: false,
            message: tShared(locale, 'market:disclosureRateLimit')
          }
        }
        if (err.code === 'PROXY_UNREACHABLE') {
          return {
            disclosure: null,
            status: 'offline',
            offlineMode: true,
            message: tShared(locale, 'market:disclosureOffline')
          }
        }
      }
      return {
        disclosure: null,
        status: 'unsupported_format',
        offlineMode: false,
        message: unsupportedMsg
      }
    }
  }

  /**
   * Resolves a single live FX rate (`fromCurrency -> toCurrency`) via configured public FX adapters.
   * NEVER fabricates 1:1 when unavailable; returns `null` cleanly when offline or unsupported.
   */
  public async fetchSingleFxRate(
    fromCurrency: CurrencyCode,
    toCurrency: CurrencyCode,
    options?: {
      existingFxRates?: readonly FxRateRecord[]
      signal?: AbortSignal
      cnyFxPolicy?: CnyFxPolicy
    }
  ): Promise<number | null> {
    if (fromCurrency === toCurrency) return FX_SCALE
    if (options?.existingFxRates && options.existingFxRates.length > 0) {
      const cached = lookupCachedFxToBaseMicros(fromCurrency, toCurrency, options.existingFxRates)
      if (cached !== null) return cached
    }
    const batchClient = this.createBatchScopedClient(options?.signal)
    const cnyFxPolicy = options?.cnyFxPolicy ?? this.cnyFxPolicy
    for (const adapter of this.fxAdapters) {
      if (options?.signal?.aborted) return null
      if (!this.circuitBreaker.canAttempt(`fx:${adapter.id}`)) continue
      if (this.rateLimiter.isBackedOff(adapter.id)) continue
      try {
        const candidate = await adapter.fetchFxRate(
          fromCurrency,
          toCurrency,
          batchClient,
          this.nowProvider(),
          { cnyFxPolicy }
        )
        if (candidate && Number.isSafeInteger(candidate.rateMicros) && candidate.rateMicros > 0) {
          this.rateLimiter.recordSuccess(adapter.id)
          this.circuitBreaker.recordSuccess(`fx:${adapter.id}`)
          return candidate.rateMicros
        }
      } catch (err) {
        if (err instanceof QuoteFetchError && err.code === 'PROXY_UNREACHABLE') {
          return null
        }
      }
    }
    return null
  }

  /**
   * Fetches a single live quote + live FX-to-base rate on demand (used by TransactionModal live
   * price prefill and public quote lookups).
   * - Defaults strictly to free public sources.
   * - Uses Schwab/IBKR ONLY when `market === 'US'` AND `usMarketDataSource !== 'public'` (with
   *   automatic graceful fallback to free public sources if disconnected/unavailable).
   */
  public async fetchSingleQuote(input: {
    symbol: string
    market: Market
    currency?: CurrencyCode
    instrumentType?: string
    exchange?: string
    instrumentIdentityKey?: string
    baseCurrency?: CurrencyCode
    existingFxRates?: readonly FxRateRecord[]
    usMarketDataSource?: UsMarketDataSource
    signal?: AbortSignal
  }): Promise<PublicSingleQuoteResult> {
    const market = input.market
    const currency: CurrencyCode = input.currency ?? resolveDefaultMarketCurrency(market)
    const baseCurrency: CurrencyCode = input.baseCurrency ?? 'CNY'
    const symbolTrimmed = input.symbol.trim()
    const identityHints = {
      instrumentType: input.instrumentType,
      exchange: input.exchange,
      instrumentIdentityKey: input.instrumentIdentityKey
    }
    const resolvedIsIndex = isKnownIndexSymbol(symbolTrimmed, market, identityHints)
    const activeUsSource: UsMarketDataSource =
      input.usMarketDataSource ?? this.getUsMarketDataSource?.() ?? 'public'
    const priceUnit: PriceUnit =
      market === 'CN_OTC_FUND'
        ? 'unit_nav'
        : market === 'GOLD_CN'
          ? 'gram'
          : market === 'GOLD_INTL'
            ? 'oz'
            : market === 'CRYPTO' ? 'coin' : 'share'

    const fxPromise =
      currency === baseCurrency
        ? Promise.resolve<number | null>(FX_SCALE)
        : this.fetchSingleFxRate(currency, baseCurrency, {
            existingFxRates: input.existingFxRates,
            signal: input.signal
          })

    const quotePromise = (async (): Promise<Omit<PublicSingleQuoteResult, 'fxToBaseMicros'>> => {
      const empty: Omit<PublicSingleQuoteResult, 'fxToBaseMicros'> = {
        symbol: symbolTrimmed.toUpperCase(),
        canonicalSymbol: symbolTrimmed.toUpperCase(),
        isIndex: resolvedIsIndex,
        market,
        currency,
        priceScaled: null,
        prevCloseScaled: null,
        changePct: null,
        openScaled: null,
        highScaled: null,
        lowScaled: null,
        volume: null,
        week52HighScaled: null,
        week52LowScaled: null,
        source: 'offline_unavailable',
        isOfficialBroker: false,
        observedAt: null
      }
      if (!symbolTrimmed) return empty

      // 1. Opt-in official broker quote for US equities/ETFs ONLY (graceful fallback to public)
      if (
        market === 'US' &&
        !resolvedIsIndex &&
        (activeUsSource === 'schwab' || activeUsSource === 'ibkr') &&
        this.usBrokerQuoteFetcher
      ) {
        try {
          const brokerQuotes = await this.usBrokerQuoteFetcher(activeUsSource, [
            symbolTrimmed.toUpperCase()
          ])
          const bq = brokerQuotes.find(
            (q) => q.symbol.trim().toUpperCase() === symbolTrimmed.toUpperCase()
          )
          const livePrice = this.usableBrokerPrice(bq, activeUsSource, symbolTrimmed, currency)
          if (bq && livePrice !== null && Number.isFinite(livePrice) && livePrice > 0) {
            const toScaled = (v: number | null | undefined): number | null =>
              typeof v === 'number' && Number.isFinite(v) && v > 0
                ? Math.round(v * PRICE_SCALE)
                : null
            const priceScaled = Math.round(livePrice * PRICE_SCALE)
            const prevCloseScaled = toScaled(bq.close)
            const changePct =
              typeof bq.changePct === 'number' && Number.isFinite(bq.changePct)
                ? Math.round(bq.changePct * 100) / 100
                : prevCloseScaled && prevCloseScaled > 0
                  ? Math.round(((priceScaled - prevCloseScaled) / prevCloseScaled) * 10_000) / 100
                  : null
            return {
              symbol: symbolTrimmed.toUpperCase(),
              canonicalSymbol: symbolTrimmed.toUpperCase(),
              isIndex: false,
              market,
              currency,
              priceScaled,
              prevCloseScaled,
              changePct,
              openScaled: null,
              highScaled: toScaled(bq.high),
              lowScaled: toScaled(bq.low),
              volume: typeof bq.volume === 'number' && Number.isFinite(bq.volume) ? bq.volume : null,
              week52HighScaled: toScaled(bq.week52High),
              week52LowScaled: toScaled(bq.week52Low),
              source: activeUsSource === 'schwab' ? 'schwab_official' : 'ibkr_official',
              isOfficialBroker: true,
              observedAt: bq.quotedAt ?? null
            }
          }
        } catch {
          // Graceful fallback to free public sources
        }
      }

      // 2. Index symbols -> resolve directly via public chart/K-line metadata
      if (resolvedIsIndex) {
        const kline = await fetchPublicKline(
          {
            symbol: symbolTrimmed,
            market,
            interval: '1d',
            limit: 30,
            currency,
            instrumentType: input.instrumentType,
            exchange: input.exchange,
            instrumentIdentityKey: input.instrumentIdentityKey
          },
          {
            sessionClient: this.sessionClient,
            usMarketDataSource: 'public',
            signal: input.signal
          }
        )
        return {
          symbol: kline.symbol,
          canonicalSymbol: kline.canonicalSymbol ?? kline.symbol,
          isIndex: kline.isIndex ?? true,
          market: kline.market,
          currency: kline.currency,
          priceScaled: kline.quoteSummary.lastPriceScaled,
          prevCloseScaled: kline.quoteSummary.prevCloseScaled,
          changePct: kline.quoteSummary.changePct,
          openScaled: kline.quoteSummary.openScaled,
          highScaled: kline.quoteSummary.highScaled,
          lowScaled: kline.quoteSummary.lowScaled,
          volume: kline.quoteSummary.volume,
          week52HighScaled: kline.quoteSummary.week52HighScaled,
          week52LowScaled: kline.quoteSummary.week52LowScaled,
          source: kline.source,
          isOfficialBroker: false,
          observedAt: kline.quoteSummary.observedAt
        }
      }

      // 3. Free public QuoteAdapters (fast live quote respecting all 8 financial redlines)
      const syntheticAsset: AssetRecord = {
        id: `single:${market}:${symbolTrimmed.toUpperCase()}`,
        symbol: symbolTrimmed.toUpperCase(),
        market,
        assetClass:
          market === 'CN_OTC_FUND'
            ? 'mutual_fund'
            : market === 'CN_ETF'
              ? 'etf'
              : market === 'GOLD_CN' || market === 'GOLD_INTL'
                ? 'gold'
                : market === 'CRYPTO'
                  ? 'crypto'
                  : market === 'CN_A'
                    ? 'equity_cn'
                    : market === 'HK'
                      ? 'equity_hk'
                      : market === 'US'
                        ? 'equity_us'
                        : 'equity_global',
        name: symbolTrimmed.toUpperCase(),
        currency,
        priceUnit,
        quoteMode: 'auto',
        trackingMode: 'ledger',
        lotSizeScaled: 100_000_000,
        minTradeMinor: 0,
        allowFractional: true,
        defaultFeeBps: 0,
        includeInInvestment: true,
        accountId: 'single-quote',
        groupId: null,
        archived: false,
        metadataJson: null
      }

      const batchClient = this.createBatchScopedClient(input.signal)
      const matchingAdapters = this.orderAdaptersByPreference(
        this.adapters.filter((a) => a.supportedMarkets.includes(market))
      )
      for (const adapter of matchingAdapters) {
        if (input.signal?.aborted) break
        if (!this.circuitBreaker.canAttempt(adapter.id)) continue
        if (this.rateLimiter.isBackedOff(adapter.id)) continue
        try {
          const candidate = await adapter.fetchAssetQuote(
            syntheticAsset,
            batchClient,
            this.nowProvider()
          )
          if (!candidate) continue
          const compat = validateQuoteCompatibility(syntheticAsset, candidate)
          if (!compat.ok) continue
          this.rateLimiter.recordSuccess(adapter.id)
          this.circuitBreaker.recordSuccess(adapter.id)
          const changePct =
            candidate.changeBps !== null && Number.isFinite(candidate.changeBps)
              ? Math.round(candidate.changeBps) / 100
              : candidate.prevCloseScaled && candidate.prevCloseScaled > 0
                ? Math.round(
                    ((candidate.officialPriceScaled - candidate.prevCloseScaled) /
                      candidate.prevCloseScaled) *
                      10_000
                  ) / 100
                : null
          const honestObservedAt =
            candidate.observedAt !== undefined
              ? candidate.observedAt
              : candidate.quoteAt && candidate.quoteAt !== 'unknown'
                ? candidate.quoteAt
                : null
          return {
            symbol: candidate.canonicalSymbol || symbolTrimmed.toUpperCase(),
            canonicalSymbol: candidate.canonicalSymbol || symbolTrimmed.toUpperCase(),
            isIndex: false,
            market,
            currency: candidate.currency,
            priceScaled: candidate.officialPriceScaled,
            prevCloseScaled: candidate.prevCloseScaled,
            changePct,
            openScaled: null,
            highScaled: null,
            lowScaled: null,
            volume: null,
            week52HighScaled: null,
            week52LowScaled: null,
            source: candidate.source,
            isOfficialBroker: false,
            observedAt: honestObservedAt
          }
        } catch (err) {
          if (err instanceof QuoteFetchError && err.code === 'PROXY_UNREACHABLE') {
            break
          }
        }
      }

      // 4. Final fallback to public daily chart summary when adapters miss
      const klineFallback = await fetchPublicKline(
        {
          symbol: symbolTrimmed,
          market,
          interval: '1d',
          limit: 30,
          currency,
          instrumentType: input.instrumentType,
          exchange: input.exchange,
          instrumentIdentityKey: input.instrumentIdentityKey
        },
        {
          sessionClient: this.sessionClient,
          usMarketDataSource: 'public',
          marketDataSourcePreference: this.getMarketDataSourcePreference(),
          signal: input.signal
        }
      )
      if (klineFallback.quoteSummary.lastPriceScaled !== null) {
        return {
          symbol: klineFallback.symbol,
          canonicalSymbol: klineFallback.canonicalSymbol ?? klineFallback.symbol,
          isIndex: klineFallback.isIndex ?? false,
          market: klineFallback.market,
          currency: klineFallback.currency,
          priceScaled: klineFallback.quoteSummary.lastPriceScaled,
          prevCloseScaled: klineFallback.quoteSummary.prevCloseScaled,
          changePct: klineFallback.quoteSummary.changePct,
          openScaled: klineFallback.quoteSummary.openScaled,
          highScaled: klineFallback.quoteSummary.highScaled,
          lowScaled: klineFallback.quoteSummary.lowScaled,
          volume: klineFallback.quoteSummary.volume,
          week52HighScaled: klineFallback.quoteSummary.week52HighScaled,
          week52LowScaled: klineFallback.quoteSummary.week52LowScaled,
          source: klineFallback.source,
          isOfficialBroker: false,
          observedAt: klineFallback.quoteSummary.observedAt
        }
      }
      return empty
    })()

    const [quote, fxToBaseMicros] = await Promise.all([quotePromise, fxPromise])
    return {
      ...quote,
      fxToBaseMicros
    }
  }
}
