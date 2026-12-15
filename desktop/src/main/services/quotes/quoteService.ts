import { getAppLocale, tShared, type AppLocale } from '../../../shared/i18n'
import {
  CURRENCIES,
  type AssetClass,
  type AssetRecord,
  type BenchmarkDefinitionRecord,
  type BenchmarkPointRecord,
  type CurrencyCode,
  type FundDisclosureHolding,
  type FxRateRecord,
  type ImportFundDisclosureInput,
  type Market,
  type PriceObservationType,
  type PriceUnit,
  type QuoteCacheRecord,
  type QuoteDataSourceInfo,
  type QuoteRefreshResult,
  type WatchlistItemRecord
} from '../../../shared/types/domain'
import type { BenchmarkRefreshResult } from '../../../shared/types/ipc'
import { FX_SCALE } from '../../../shared/engine/money'
import { getTodayIsoInTimezone } from '../../../shared/engine/obligations'
import {
  DEFAULT_FX_ADAPTERS,
  DEFAULT_QUOTE_ADAPTERS,
  getQuoteDataSources,
  validateQuoteCompatibility,
  type FxAdapter,
  type QuoteAdapter,
  type QuoteCandidate,
  type TrustedBenchmarkQuoteHint
} from './adapters'
import {
  QuoteFetchError,
  SourceRateLimiter,
  type QuoteFetchOptions,
  type QuoteSessionClient
} from './sessionClient'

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

export interface QuoteServiceOptions {
  sessionClient: QuoteSessionClient
  adapters?: readonly QuoteAdapter[]
  fxAdapters?: readonly FxAdapter[]
  rateLimiter?: SourceRateLimiter
  nowProvider?: () => number
  sleepFn?: (ms: number) => Promise<void>
  /** Optional repository hook for automatic forward price_observations & fx_history persistence. */
  repository?: QuoteObservationPersistence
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
}

export interface RefreshQuotesOutput {
  quotes: QuoteCacheRecord[]
  fxRates: FxRateRecord[]
  result: QuoteRefreshResult
  cancelled?: boolean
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
  'HK:^HSTECH': { eastmoneySecid: '124.HSTECH', tencentCode: 'hkHSTECH', yahooSymbol: '^HSTECH' },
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
  private readonly sessionClient: QuoteSessionClient
  private readonly adapters: readonly QuoteAdapter[]
  private readonly fxAdapters: readonly FxAdapter[]
  private readonly rateLimiter: SourceRateLimiter
  private readonly nowProvider: () => number
  private readonly sleepFn: (ms: number) => Promise<void>
  private readonly repository?: QuoteObservationPersistence
  private readonly telemetry = new Map<Market, MarketProviderTelemetry>()

  constructor(options: QuoteServiceOptions) {
    this.sessionClient = options.sessionClient
    this.adapters = options.adapters ?? DEFAULT_QUOTE_ADAPTERS
    this.fxAdapters = options.fxAdapters ?? DEFAULT_FX_ADAPTERS
    this.nowProvider = options.nowProvider ?? (() => Date.now())
    this.rateLimiter =
      options.rateLimiter ?? new SourceRateLimiter({ nowProvider: this.nowProvider })
    this.sleepFn =
      options.sleepFn ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))
    this.repository = options.repository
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
    isCancelled?: () => boolean
  ): QuoteSessionClient {
    if (!signal && !isCancelled) {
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
          if (fetchOpts?.signal && signal) {
            const combined = new AbortController()
            const relay = (): void => combined.abort()
            if (signal.aborted || fetchOpts.signal.aborted) {
              combined.abort()
            } else {
              signal.addEventListener('abort', relay, { once: true })
              fetchOpts.signal.addEventListener('abort', relay, { once: true })
            }
            mergedSignal = combined.signal
          } else if (fetchOpts?.signal) {
            mergedSignal = fetchOpts.signal
          }
          return parent.fetch(url, { ...fetchOpts, signal: mergedSignal })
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
    const signal = options?.signal
    const isCancelledFn = options?.isCancelled
    const isBatchCancelled = (): boolean => Boolean(signal?.aborted || isCancelledFn?.())
    const batchClient = this.createBatchScopedClient(signal, isCancelledFn)

    const proxyMode = this.sessionClient.getProxyConfig().mode
    const quotes: QuoteCacheRecord[] = []
    const fxRates: FxRateRecord[] = []
    const quotePriceTypes: Record<string, PriceObservationType> = {}
    const resolvedQuoteMeta: Array<{
      asset: AssetRecord
      quote: QuoteCacheRecord
      priceType: PriceObservationType
    }> = []
    const errors: Array<{ target: string; reason: string; code: string }> = []
    let failedCount = 0
    let offlineMode = false
    let cancelled = false

    const quotableAssets = assets.filter(
      (asset) =>
        !asset.archived &&
        asset.quoteMode === 'auto' &&
        !NON_QUOTABLE_MARKETS.has(asset.market)
    )

    // 1. Refresh asset quotes
    for (const asset of quotableAssets) {
      if (isBatchCancelled()) {
        cancelled = true
        break
      }
      if (offlineMode) {
        failedCount += 1
        this.recordMarketFailure(
          asset.market,
          new Date(this.nowProvider()).toISOString(),
          'PROXY_UNREACHABLE'
        )
        continue
      }

      const matchingAdapters = this.adapters.filter((a) =>
        a.supportedMarkets.includes(asset.market)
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
        continue
      }

      let resolvedQuote: QuoteCacheRecord | null = null
      let resolvedPriceType: PriceObservationType = 'spot'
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
            asset,
            batchClient,
            this.nowProvider()
          )
          // Stamp actual post-response receipt time so a request spanning local midnight never backdates fetchedAt.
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

          const compat = validateQuoteCompatibility(asset, stampedCandidate, locale)
          if (!compat.ok) {
            lastErrorCode = 'UNIT_MISMATCH'
            lastErrorReason = compat.reason
            if (!firstFallbackReason) firstFallbackReason = `${adapter.id}: UNIT_MISMATCH`
            continue
          }

          this.rateLimiter.recordSuccess(adapter.id)
          const existing = options?.existingQuotes?.get(asset.id)
          resolvedPriceType = stampedCandidate.priceType
          resolvedQuote = {
            assetId: asset.id,
            officialPriceScaled: stampedCandidate.officialPriceScaled,
            prevCloseScaled: stampedCandidate.prevCloseScaled,
            changeBps: stampedCandidate.changeBps,
            currency: stampedCandidate.currency,
            priceUnit: stampedCandidate.priceUnit,
            quoteAt: stampedCandidate.quoteAt,
            fetchedAt: receivedAt,
            navDate: stampedCandidate.navDate,
            source: stampedCandidate.source,
            manualOverridePriceScaled: existing?.manualOverridePriceScaled ?? null,
            manualOverrideAt: existing?.manualOverrideAt ?? null
          }
          this.recordMarketSuccess(
            asset.market,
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

      if (resolvedQuote) {
        quotes.push(resolvedQuote)
        quotePriceTypes[asset.id] = resolvedPriceType
        resolvedQuoteMeta.push({ asset, quote: resolvedQuote, priceType: resolvedPriceType })
      } else {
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
    }

    // 2. Refresh FX pairs
    const uniquePairs = Array.from(new Set(fxPairs.map((p) => p.trim().toUpperCase())))
    for (const pair of uniquePairs) {
      if (cancelled || isBatchCancelled()) {
        cancelled = true
        break
      }
      const parsed = parseFxPair(pair)
      if (!parsed) {
        errors.push({
          target: pair,
          reason: tShared(locale, 'market:invalidPair', { pair }),
          code: 'INVALID_FX_PAIR'
        })
        continue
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
        continue
      }

      if (offlineMode) {
        errors.push({
          target: pair,
          reason: tShared(locale, 'market:offlineFx'),
          code: 'PROXY_UNREACHABLE'
        })
        continue
      }

      let resolvedFx: FxRateRecord | null = null
      let lastErrorCode = 'FX_UNAVAILABLE'
      let lastErrorReason = tShared(locale, 'market:unavailableFx', { pair })

      for (const adapter of this.fxAdapters) {
        if (isBatchCancelled()) {
          cancelled = true
          break
        }
        if (this.rateLimiter.isBackedOff(adapter.id)) {
          lastErrorCode = 'RATE_LIMITED'
          lastErrorReason = tShared(locale, 'market:fxBackoff', { source: adapter.id })
          continue
        }

        try {
          const canProceed = await this.waitSourceRateLimit(adapter.id, signal, isCancelledFn)
          if (!canProceed || isBatchCancelled()) {
            cancelled = true
            break
          }
          const candidate = await adapter.fetchFxRate(
            fromCurrency,
            toCurrency,
            batchClient,
            this.nowProvider()
          )
          const receivedAt = new Date(this.nowProvider()).toISOString()
          if (isBatchCancelled()) {
            cancelled = true
            break
          }
          if (!candidate || candidate.rateMicros <= 0) {
            continue
          }

          this.rateLimiter.recordSuccess(adapter.id)
          const existingFx = options?.existingFxRates?.get(pair)
          resolvedFx = {
            pair,
            rateMicros: candidate.rateMicros,
            quoteAt: candidate.quoteAt,
            fetchedAt: receivedAt,
            source: candidate.source,
            manualOverrideMicros: existingFx?.manualOverrideMicros ?? null
          }
          break
        } catch (err) {
          if (isBatchCancelled()) {
            cancelled = true
            break
          }
          if (err instanceof QuoteFetchError) {
            if (err.code === 'RATE_LIMITED') {
              this.rateLimiter.recordRateLimit(adapter.id, err.retryAfterMs)
              lastErrorCode = 'RATE_LIMITED'
              lastErrorReason = err.message
              continue
            }
            if (err.code === 'PROXY_UNREACHABLE') {
              offlineMode = true
              lastErrorCode = 'PROXY_UNREACHABLE'
              lastErrorReason = err.message
              break
            }
            lastErrorCode = err.code
            lastErrorReason = err.message
          } else {
            lastErrorCode = 'FX_ERROR'
            lastErrorReason = err instanceof Error ? err.message : tShared(locale, 'market:fxAdapterError')
          }
        }
      }

      if (cancelled || isBatchCancelled()) {
        cancelled = true
        break
      }

      if (resolvedFx) {
        fxRates.push(resolvedFx)
      } else {
        errors.push({
          target: pair,
          reason: lastErrorReason,
          code: lastErrorCode
        })
      }
    }

    const refreshedAt = new Date(this.nowProvider()).toISOString()

    // Schema v3: Persist forward price_observations & fx_history when a repository hook is attached
    const persistence = options?.repository ?? this.repository
    if (!cancelled && !isBatchCancelled() && persistence) {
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
        const tradeDate = item.quote.navDate ?? item.quote.quoteAt.slice(0, 10)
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
          isStale: false,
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
      fxRates,
      cancelled,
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
          const pointDate = stampedCandidate.navDate ?? stampedCandidate.quoteAt.slice(0, 10)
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
}
