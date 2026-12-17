import { APP_USER_AGENT } from '../../appVersion'
import { DEFAULT_APP_SETTINGS, type ProxyConfig } from '../../../shared/types/domain'

export const QUOTES_SESSION_PARTITION = 'persist:market-quotes' as const
export const MAX_QUOTE_REDIRECTS = 2
export const MAX_QUOTE_RESPONSE_BYTES = 2 * 1024 * 1024 // 2 MiB
export const DEFAULT_QUOTE_TIMEOUT_MS = 8_000 // 8s
export const DEFAULT_RETRY_AFTER_MS = 30_000
export const MAX_RETRY_AFTER_MS = 600_000 // 10 min

/**
 * Strict HTTPS host allowlist for MarketQuotePolicy (spot quotes, K-line & FX fetches, Spec §5.1).
 * Intraday OTC fund estimation hosts and market-intel hosts are strictly excluded.
 */
export const ALLOWED_QUOTE_HOSTS: ReadonlySet<string> = new Set([
  // EastMoney (CN A / ETF / HK / US / SGE Gold / FX / Official OTC Fund NAV / Public Limit-Up & LHB Pools)
  'push2.eastmoney.com',
  'push2his.eastmoney.com',
  'push2ex.eastmoney.com',
  'datacenter-web.eastmoney.com',
  'api.fund.eastmoney.com',
  'fund.eastmoney.com',
  // Tencent Finance (CN A / ETF / HK / US fallback + 360D K-line)
  'qt.gtimg.cn',
  'web.ifzq.gtimg.cn',
  // Yahoo Finance v8 (HK / US / Intl Spot Gold fallback)
  'query1.finance.yahoo.com',
  'query2.finance.yahoo.com',
  // Crypto 7x24 (OKX -> Binance -> CoinGecko)
  'www.okx.com',
  'api.binance.com',
  'data-api.binance.vision',
  'api.coingecko.com',
  // Multi-currency FX fallbacks
  'api.frankfurter.app',
  'open.er-api.com'
])

/**
 * Strict HTTPS host allowlist for MarketIntelPolicy (public sentiment, macro calendars,
 * statutory disclosures, fund quota rules, and public prediction markets).
 * Zero sync/broker credentials and strictly excludes blocked intraday fund estimation hosts.
 */
export const ALLOWED_INTEL_HOSTS: ReadonlySet<string> = new Set([
  // Public Market Sentiment (CNN Fear & Greed JSON + Crypto F&G)
  'production.dataviz.cnn.io',
  'api.alternative.me',
  // Public 7x24 Flash News & Catalysts (Sina / EastMoney / Yahoo RSS)
  'zhibo.sina.com.cn',
  'np-listapi.eastmoney.com',
  'np-anotice-stock.eastmoney.com',
  'feeds.finance.yahoo.com',
  'finance.yahoo.com',
  // Public Fund Subscription / Quota Rules (strictly NOT intraday fund estimation)
  'fundf10.eastmoney.com',
  // Official Macro & Earnings Calendars
  'www.federalreserve.gov',
  'www.bls.gov',
  'www.stats.gov.cn',
  'api.nasdaq.com',
  // Statutory SEC EDGAR & Congress PTR Filings (13F / Form 4 / PTR)
  'data.sec.gov',
  'www.sec.gov',
  'efts.sec.gov',
  'disclosures-clerk.house.gov',
  'efdsearch.senate.gov',
  'house-stock-watcher-data.s3-us-west-2.amazonaws.com',
  'senate-stock-watcher-data.s3-us-west-2.amazonaws.com',
  // Public Prediction Markets (read-only)
  'gamma-api.polymarket.com',
  'clob.polymarket.com',
  // Public Yahoo Finance Intel Fallback
  'query1.finance.yahoo.com',
  'query2.finance.yahoo.com'
])

export type MarketSessionPolicyId = 'MarketQuotePolicy' | 'MarketIntelPolicy'

export interface ElectronProxyConfig {
  mode?: 'direct' | 'auto_detect' | 'pac_script' | 'fixed_servers' | 'system'
  proxyRules?: string
  proxyBypassRules?: string
}

export interface ElectronSessionLike {
  fetch: (input: string, init?: RequestInit) => Promise<Response>
  setProxy: (config: ElectronProxyConfig) => Promise<void>
  closeAllConnections: () => Promise<void>
}

export interface LazyElectronSession extends ElectronSessionLike {
  readonly partition: string
  isMaterialized: () => boolean
  getDesiredElectronProxyConfig: () => ElectronProxyConfig | null
}

/**
 * Lazily materializes an isolated Electron Chromium Session partition (`session.fromPartition(partition)`)
 * strictly on its first actual outbound `fetch(...)` request rather than eagerly at boot (memory slimming).
 * Stores the latest `ElectronProxyConfig` whenever `setProxy()` is invoked and applies it fail-closed
 * before dispatching the very first network request on the newly materialized partition.
 */
export function createLazyElectronSession(
  partition: string,
  sessionFactory: () => ElectronSessionLike
): LazyElectronSession {
  let materialized: ElectronSessionLike | null = null
  let desiredProxy: ElectronProxyConfig | null = null
  let desiredProxyVersion = 0
  let appliedProxyVersion = 0
  let proxyApplyChain: Promise<void> = Promise.resolve()

  const ensureMaterialized = (): ElectronSessionLike => {
    if (!materialized) {
      materialized = sessionFactory()
    }
    return materialized
  }

  const syncProxyToMaterialized = (): Promise<void> => {
    const task = proxyApplyChain.then(async () => {
      if (!materialized || desiredProxy === null) return
      while (appliedProxyVersion < desiredProxyVersion) {
        const targetVersion = desiredProxyVersion
        const targetProxy = { ...desiredProxy }
        await materialized.setProxy(targetProxy)
        appliedProxyVersion = targetVersion
      }
    })
    proxyApplyChain = task.then(
      () => undefined,
      () => undefined
    )
    return task
  }

  return {
    partition,
    isMaterialized: () => materialized !== null,
    getDesiredElectronProxyConfig: () => (desiredProxy ? { ...desiredProxy } : null),
    async setProxy(config: ElectronProxyConfig): Promise<void> {
      desiredProxy = { ...config }
      desiredProxyVersion += 1
      if (!materialized) {
        return
      }
      await syncProxyToMaterialized()
    },
    async closeAllConnections(): Promise<void> {
      if (!materialized) {
        return
      }
      await materialized.closeAllConnections()
    },
    async fetch(input: string, init?: RequestInit): Promise<Response> {
      const ses = ensureMaterialized()
      if (desiredProxy !== null && appliedProxyVersion < desiredProxyVersion) {
        await syncProxyToMaterialized()
      }
      return ses.fetch(input, init)
    }
  }
}

export type QuoteFetchErrorCode =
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
  | 'INVALID_PROXY_CONFIG'

export class QuoteFetchError extends Error {
  public readonly code: QuoteFetchErrorCode
  public readonly status?: number
  public readonly retryAfterMs?: number

  constructor(
    code: QuoteFetchErrorCode,
    message: string,
    options?: { status?: number; retryAfterMs?: number; cause?: unknown }
  ) {
    super(message)
    this.name = 'QuoteFetchError'
    this.code = code
    this.status = options?.status
    this.retryAfterMs = options?.retryAfterMs
    if (options?.cause !== undefined) {
      ;(this as { cause?: unknown }).cause = options.cause
    }
  }
}

export interface QuoteHttpResponse {
  readonly status: number
  readonly headers: Headers
  readonly finalUrl: string
  readonly bytes: Uint8Array
  text: (encoding?: string) => string
  json: <T = unknown>() => T
}

export interface QuoteFetchOptions {
  headers?: Record<string, string>
  timeoutMs?: number
  maxBytes?: number
  signal?: AbortSignal
}

export interface QuoteSessionClientOptions {
  session: ElectronSessionLike
  policyId?: MarketSessionPolicyId
  allowedHosts?: ReadonlySet<string>
  initialProxyConfig?: ProxyConfig
  timeoutMs?: number
  maxResponseBytes?: number
  maxRedirects?: number
  nowProvider?: () => number
  onPause?: () => void
  onResume?: () => void
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])
const PROXY_HOST_PATTERN = /^[a-zA-Z0-9.-]+$|^\[[0-9a-fA-F:]+\]$/

function proxyConfigsEqual(a: ProxyConfig, b: ProxyConfig): boolean {
  if (a.mode !== b.mode) return false
  if (a.mode !== 'custom') return true
  return a.protocol === b.protocol && a.host.trim() === b.host.trim() && a.port === b.port
}

export function toElectronProxyConfig(config: ProxyConfig): ElectronProxyConfig {
  if (config.mode === 'system') {
    return { mode: 'system' }
  }
  if (config.mode === 'direct') {
    return { mode: 'direct' }
  }

  const host = config.host.trim()
  if (host.length === 0 || !PROXY_HOST_PATTERN.test(host)) {
    throw new QuoteFetchError('INVALID_PROXY_CONFIG', 'Invalid custom proxy host')
  }
  if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535) {
    throw new QuoteFetchError('INVALID_PROXY_CONFIG', 'Invalid custom proxy port')
  }

  const proxyRules =
    config.protocol === 'socks5'
      ? `socks5://${host}:${config.port}`
      : `http=${host}:${config.port};https=${host}:${config.port}`

  return {
    mode: 'fixed_servers',
    proxyRules,
    proxyBypassRules: ''
  }
}

function validateAllowedUrlForPolicy(
  rawUrl: string,
  allowedHosts: ReadonlySet<string>,
  policyLabel: string
): URL {
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    throw new QuoteFetchError('INVALID_URL', `Invalid ${policyLabel} URL: ${rawUrl}`)
  }

  if (parsed.protocol !== 'https:') {
    throw new QuoteFetchError(
      'DISALLOWED_PROTOCOL',
      `Only HTTPS URLs are permitted for ${policyLabel}, got "${parsed.protocol}"`
    )
  }

  if (parsed.username !== '' || parsed.password !== '') {
    throw new QuoteFetchError('DISALLOWED_HOST', `Credentials in ${policyLabel} URLs are forbidden`)
  }

  const hostname = parsed.hostname.toLowerCase()
  if (!allowedHosts.has(hostname)) {
    throw new QuoteFetchError(
      'DISALLOWED_HOST',
      `Host "${hostname}" is not in the ${policyLabel} HTTPS allowlist`
    )
  }

  return parsed
}

export function validateAllowedQuoteUrl(rawUrl: string): URL {
  return validateAllowedUrlForPolicy(rawUrl, ALLOWED_QUOTE_HOSTS, 'market-quote')
}

export function validateAllowedIntelUrl(rawUrl: string): URL {
  return validateAllowedUrlForPolicy(rawUrl, ALLOWED_INTEL_HOSTS, 'market-intel')
}

export function parseRetryAfterMs(headerValue: string | null, nowMs: number): number {
  if (!headerValue) {
    return DEFAULT_RETRY_AFTER_MS
  }
  const trimmed = headerValue.trim()
  if (/^\d+$/.test(trimmed)) {
    const seconds = Number.parseInt(trimmed, 10)
    return Math.max(1_000, Math.min(MAX_RETRY_AFTER_MS, seconds * 1_000))
  }
  const parsedDate = Date.parse(trimmed)
  if (!Number.isNaN(parsedDate)) {
    const delta = parsedDate - nowMs
    return Math.max(1_000, Math.min(MAX_RETRY_AFTER_MS, delta))
  }
  return DEFAULT_RETRY_AFTER_MS
}

async function readBoundedBytes(response: Response, maxBytes: number): Promise<Uint8Array> {
  const contentLengthHeader = response.headers.get('content-length')
  if (contentLengthHeader !== null) {
    const declared = Number.parseInt(contentLengthHeader, 10)
    if (Number.isFinite(declared) && declared > maxBytes) {
      try {
        await response.body?.cancel()
      } catch {
        // Ignore stream cancel error
      }
      throw new QuoteFetchError(
        'RESPONSE_TOO_LARGE',
        `Quote response Content-Length (${declared}B) exceeds ${maxBytes}B cap`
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
          throw new QuoteFetchError(
            'RESPONSE_TOO_LARGE',
            `Quote response exceeded ${maxBytes}B stream cap`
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
    throw new QuoteFetchError(
      'RESPONSE_TOO_LARGE',
      `Quote response (${buffer.byteLength}B) exceeds ${maxBytes}B cap`
    )
  }
  return buffer
}

/**
 * Per-source rate limiter & HTTP 429 exponential backoff tracker.
 */
export class SourceRateLimiter {
  private readonly nowProvider: () => number
  private readonly minIntervalMs: number
  private readonly lastRequestAtMs = new Map<string, number>()
  private readonly backoffUntilMs = new Map<string, number>()
  private readonly consecutiveRateLimits = new Map<string, number>()

  constructor(options?: { nowProvider?: () => number; minIntervalMs?: number }) {
    this.nowProvider = options?.nowProvider ?? (() => Date.now())
    this.minIntervalMs = Math.max(0, options?.minIntervalMs ?? 0)
  }

  public isBackedOff(sourceId: string): boolean {
    const until = this.backoffUntilMs.get(sourceId)
    return until !== undefined && this.nowProvider() < until
  }

  public getBackoffRemainingMs(sourceId: string): number {
    const until = this.backoffUntilMs.get(sourceId)
    if (until === undefined) return 0
    return Math.max(0, until - this.nowProvider())
  }

  public recordRequest(sourceId: string): void {
    this.lastRequestAtMs.set(sourceId, this.nowProvider())
  }

  public recordSuccess(sourceId: string): void {
    this.consecutiveRateLimits.delete(sourceId)
    this.backoffUntilMs.delete(sourceId)
  }

  public recordRateLimit(sourceId: string, retryAfterMs?: number): number {
    const count = (this.consecutiveRateLimits.get(sourceId) ?? 0) + 1
    this.consecutiveRateLimits.set(sourceId, count)
    const expBackoff = Math.min(MAX_RETRY_AFTER_MS, DEFAULT_RETRY_AFTER_MS * 2 ** (count - 1))
    const delayMs = Math.max(retryAfterMs ?? 0, expBackoff)
    const until = this.nowProvider() + delayMs
    this.backoffUntilMs.set(sourceId, until)
    return until
  }

  public getNextWaitMs(sourceId: string): number {
    if (this.minIntervalMs <= 0) return 0
    const last = this.lastRequestAtMs.get(sourceId)
    if (last === undefined) return 0
    const elapsed = this.nowProvider() - last
    return Math.max(0, this.minIntervalMs - elapsed)
  }
}

/**
 * Proxy-isolated HTTP client bound exclusively to Electron's `persist:market-quotes` Session.
 * NEVER uses global `fetch` or Electron's default session (Spec §5.1).
 * Tracks `desiredProxyConfig` separately from `confirmedProxyConfig` so a failed custom proxy
 * stays strictly blocked/offline with ZERO outbound fallback to direct or system proxy (Invariant:).
 */
export class QuoteSessionClient {
  private readonly session: ElectronSessionLike
  private readonly policyId: MarketSessionPolicyId
  private readonly allowedHosts: ReadonlySet<string>
  private readonly defaultTimeoutMs: number
  private readonly maxResponseBytes: number
  private readonly maxRedirects: number
  private readonly nowProvider: () => number
  private readonly onPause?: () => void
  private readonly onResume?: () => void

  private desiredProxyConfig: ProxyConfig
  private confirmedProxyConfig: ProxyConfig | null
  private paused = false
  private pendingProxyOps = 0
  private readonly inFlightControllers = new Set<AbortController>()
  private proxySwitchChain: Promise<void> = Promise.resolve()

  constructor(options: QuoteSessionClientOptions) {
    this.session = options.session
    this.policyId = options.policyId ?? 'MarketQuotePolicy'
    this.allowedHosts =
      options.allowedHosts ??
      (this.policyId === 'MarketIntelPolicy' ? ALLOWED_INTEL_HOSTS : ALLOWED_QUOTE_HOSTS)
    this.desiredProxyConfig = options.initialProxyConfig
      ? { ...options.initialProxyConfig }
      : { ...DEFAULT_APP_SETTINGS.proxy }
    // Custom proxy MUST be explicitly confirmed via applyProxyConfig() before allowing any outbound request (Invariant:)
    this.confirmedProxyConfig =
      this.desiredProxyConfig.mode === 'custom' ? null : { ...this.desiredProxyConfig }
    this.defaultTimeoutMs = options.timeoutMs ?? DEFAULT_QUOTE_TIMEOUT_MS
    this.maxResponseBytes = options.maxResponseBytes ?? MAX_QUOTE_RESPONSE_BYTES
    this.maxRedirects =
      options.maxRedirects ?? (this.policyId === 'MarketIntelPolicy' ? 0 : MAX_QUOTE_REDIRECTS)
    this.nowProvider = options.nowProvider ?? (() => Date.now())
    this.onPause = options.onPause
    this.onResume = options.onResume
  }

  public getPolicyId(): MarketSessionPolicyId {
    return this.policyId
  }

  /**
   * Derives a dedicated MarketIntelPolicy client sharing the same underlying session transport
   * while enforcing ALLOWED_INTEL_HOSTS and zero redirects (strictly separated from MarketQuotePolicy).
   */
  public createIntelPolicyClient(intelSession?: ElectronSessionLike): QuoteSessionClient {
    return new QuoteSessionClient({
      session: intelSession ?? this.session,
      policyId: 'MarketIntelPolicy',
      allowedHosts: ALLOWED_INTEL_HOSTS,
      initialProxyConfig: this.desiredProxyConfig,
      timeoutMs: this.defaultTimeoutMs,
      maxResponseBytes: this.maxResponseBytes,
      maxRedirects: 0,
      nowProvider: this.nowProvider
    })
  }

  public getProxyConfig(): ProxyConfig {
    return { ...this.desiredProxyConfig }
  }

  public isProxyReady(): boolean {
    return (
      this.confirmedProxyConfig !== null &&
      proxyConfigsEqual(this.confirmedProxyConfig, this.desiredProxyConfig)
    )
  }

  public isPaused(): boolean {
    return this.paused
  }

  public abortAllInFlight(): void {
    const controllers = Array.from(this.inFlightControllers)
    this.inFlightControllers.clear()
    for (const controller of controllers) {
      try {
        controller.abort(new QuoteFetchError('ABORTED', 'Request aborted due to proxy reconfiguration'))
      } catch {
        // Ignore already-aborted controllers
      }
    }
  }

  private runProxyCriticalSection<T>(fn: () => Promise<T>): Promise<T> {
    const wasIdle = this.pendingProxyOps === 0
    this.pendingProxyOps += 1
    this.paused = true
    if (wasIdle) {
      this.onPause?.()
    }

    const task = this.proxySwitchChain.then(async () => {
      try {
        return await fn()
      } finally {
        this.pendingProxyOps = Math.max(0, this.pendingProxyOps - 1)
        if (this.pendingProxyOps === 0) {
          this.paused = false
          this.onResume?.()
        }
      }
    })

    this.proxySwitchChain = task.then(
      () => undefined,
      () => undefined
    )
    return task
  }

  /**
   * Strict proxy switching sequence (Spec §5.1 & Invariant:/ R2 #09):
   * pause -> abort in-flight requests -> closeAllConnections() -> setProxy() -> resume.
   * Immediately clears `confirmedProxyConfig` for ALL modes (`direct`, `system`, `custom`)
   * so if `setProxy()` fails, ALL subsequent fetches reject with `PROXY_UNREACHABLE`
   * (ZERO silent fallback to an old or test proxy!).
   */
  public applyProxyConfig(nextConfig: ProxyConfig): Promise<void> {
    this.desiredProxyConfig = { ...nextConfig }
    // R2 #09: Invalidate confirmed proxy for ALL modes until setProxy() explicitly succeeds
    this.confirmedProxyConfig = null

    let electronProxy: ElectronProxyConfig
    try {
      electronProxy = toElectronProxyConfig(nextConfig)
    } catch (err) {
      return Promise.reject(err)
    }

    return this.runProxyCriticalSection(async () => {
      this.abortAllInFlight()
      try {
        await this.session.closeAllConnections()
        await this.session.setProxy(electronProxy)
        this.confirmedProxyConfig = { ...nextConfig }
      } catch (err) {
        this.confirmedProxyConfig = null
        throw new QuoteFetchError(
          'PROXY_UNREACHABLE',
          err instanceof Error
            ? `Failed to apply ${nextConfig.mode} proxy (${err.message}); blocking outbound quote requests`
            : `Failed to apply ${nextConfig.mode} proxy; blocking outbound quote requests`,
          { cause: err }
        )
      }
    })
  }

  /**
   * Fetches an allowlisted HTTPS market endpoint exclusively through `quotesSession.fetch(...)`.
   * Rejects immediately if proxy reconfiguration or probing is currently paused/in-progress,
   * OR if a desired custom proxy has not been confirmed active (Invariant:).
   * Enforces host allowlist, redirect cap (<= 2), body cap (<= 2MB), timeout (8s),
   * HTTP 429 Retry-After propagation, and ZERO silent direct fallback in custom proxy mode.
   */
  public async fetch(url: string, options?: QuoteFetchOptions): Promise<QuoteHttpResponse> {
    if (this.paused) {
      throw new QuoteFetchError(
        'ABORTED',
        'Quote session is paused while proxy configuration is changing'
      )
    }
    if (!this.isProxyReady()) {
      throw new QuoteFetchError(
        'PROXY_UNREACHABLE',
        `Proxy configuration (${this.desiredProxyConfig.mode}) is not confirmed active; refusing outbound quote request`
      )
    }
    return this.fetchInternal(url, options, {
      allowWhilePaused: false,
      activeProxyMode: this.desiredProxyConfig.mode
    })
  }

  private async fetchInternal(
    url: string,
    options: QuoteFetchOptions | undefined,
    internalOpts: { allowWhilePaused: boolean; activeProxyMode: ProxyConfig['mode'] }
  ): Promise<QuoteHttpResponse> {
    if (!internalOpts.allowWhilePaused && this.paused) {
      throw new QuoteFetchError(
        'ABORTED',
        'Quote session is paused while proxy configuration is changing'
      )
    }

    const policyLabel = this.policyId === 'MarketIntelPolicy' ? 'market-intel' : 'market-quote'
    let currentUrl = validateAllowedUrlForPolicy(url, this.allowedHosts, policyLabel).toString()
    const timeoutMs = options?.timeoutMs ?? this.defaultTimeoutMs
    const maxBytes = options?.maxBytes ?? this.maxResponseBytes

    const controller = new AbortController()
    this.inFlightControllers.add(controller)

    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      controller.abort(new QuoteFetchError('TIMEOUT', `Quote request timed out after ${timeoutMs}ms`))
    }, timeoutMs)

    const onExternalAbort = (): void => {
      controller.abort(options?.signal?.reason)
    }
    if (options?.signal) {
      if (options.signal.aborted) {
        onExternalAbort()
      } else {
        options.signal.addEventListener('abort', onExternalAbort, { once: true })
      }
    }

    try {
      let redirects = 0

      while (true) {
        if (!internalOpts.allowWhilePaused && this.paused) {
          throw new QuoteFetchError(
            'ABORTED',
            'Quote session paused during request execution'
          )
        }

        let response: Response
        try {
          response = await this.session.fetch(currentUrl, {
            method: 'GET',
            redirect: 'manual',
            headers: {
              Accept: 'application/json, text/plain, */*',
              'User-Agent': `${APP_USER_AGENT} (Windows Desktop)`,
              ...(options?.headers ?? {})
            },
            signal: controller.signal
          })
        } catch (err) {
          if (err instanceof QuoteFetchError) {
            throw err
          }
          if (timedOut) {
            if (internalOpts.activeProxyMode === 'custom') {
              throw new QuoteFetchError(
                'PROXY_UNREACHABLE',
                `Custom proxy timed out after ${timeoutMs}ms (no silent direct fallback)`,
                { cause: err }
              )
            }
            throw new QuoteFetchError('TIMEOUT', `Quote request timed out after ${timeoutMs}ms`, {
              cause: err
            })
          }
          if (controller.signal.aborted) {
            throw new QuoteFetchError('ABORTED', 'Quote request was aborted', { cause: err })
          }
          // Spec §5.1: When custom proxy fails, NEVER fall back to direct!
          if (internalOpts.activeProxyMode === 'custom') {
            throw new QuoteFetchError(
              'PROXY_UNREACHABLE',
              'Custom proxy connection failed; entering offline/cached mode without direct fallback',
              { cause: err }
            )
          }
          throw new QuoteFetchError(
            'NETWORK_ERROR',
            err instanceof Error ? err.message : 'Quote network request failed',
            { cause: err }
          )
        }

        if (REDIRECT_STATUSES.has(response.status)) {
          const location = response.headers.get('location')
          try {
            await response.body?.cancel()
          } catch {
            // Ignore
          }
          if (!location) {
            throw new QuoteFetchError(
              'HTTP_ERROR',
              `Redirect status ${response.status} missing Location header`,
              { status: response.status }
            )
          }
          redirects += 1
          if (redirects > this.maxRedirects) {
            throw new QuoteFetchError(
              'TOO_MANY_REDIRECTS',
              `Exceeded maximum redirects (${this.maxRedirects})`,
              { status: response.status }
            )
          }
          const resolvedNext = new URL(location, currentUrl).toString()
          currentUrl = validateAllowedUrlForPolicy(resolvedNext, this.allowedHosts, policyLabel).toString()
          continue
        }

        if (internalOpts.activeProxyMode === 'custom' && response.status === 407) {
          try {
            await response.body?.cancel()
          } catch {
            // Ignore
          }
          throw new QuoteFetchError(
            'PROXY_UNREACHABLE',
            'Custom proxy requires authentication (HTTP 407); only unauthenticated local HTTP/SOCKS5 proxies are supported (no direct fallback)',
            { status: 407 }
          )
        }

        if (response.status === 429) {
          const retryAfterMs = parseRetryAfterMs(
            response.headers.get('retry-after'),
            this.nowProvider()
          )
          try {
            await response.body?.cancel()
          } catch {
            // Ignore
          }
          throw new QuoteFetchError('RATE_LIMITED', `Source rate limited (HTTP 429)`, {
            status: 429,
            retryAfterMs
          })
        }

        const bytes = await readBoundedBytes(response, maxBytes)
        return {
          status: response.status,
          headers: response.headers,
          finalUrl: currentUrl,
          bytes,
          text: (encoding = 'utf-8') => new TextDecoder(encoding).decode(bytes),
          json: <T = unknown>() => JSON.parse(new TextDecoder('utf-8').decode(bytes)) as T
        }
      }
    } finally {
      clearTimeout(timer)
      this.inFlightControllers.delete(controller)
      if (options?.signal) {
        options.signal.removeEventListener('abort', onExternalAbort)
      }
    }
  }

  /**
   * Probes proxy connectivity inside a serialized paused critical section on `proxySwitchChain`
   * so concurrent refreshes cannot leak onto the temporary candidate proxy, then restores the
   * prior desired proxy configuration cleanly. If restoring a custom proxy fails, marks
   * `confirmedProxyConfig = null` so subsequent fetches stay strictly blocked (Invariant:).
   */
  public testProxy(
    candidateConfig: ProxyConfig,
    probeUrl = 'https://api.frankfurter.app/latest?from=USD&to=CNY'
  ): Promise<{ reachable: boolean; latencyMs: number; message: string }> {
    const candidateElectronProxy = toElectronProxyConfig(candidateConfig)

    return this.runProxyCriticalSection(async () => {
      const previousDesired = { ...this.desiredProxyConfig }
      const startMs = this.nowProvider()
      try {
        this.abortAllInFlight()
        await this.session.closeAllConnections()
        await this.session.setProxy(candidateElectronProxy)

        const res = await this.fetchInternal(
          probeUrl,
          { timeoutMs: Math.min(this.defaultTimeoutMs, 6_000) },
          { allowWhilePaused: true, activeProxyMode: candidateConfig.mode }
        )
        const latencyMs = Math.max(0, this.nowProvider() - startMs)
        if (res.status >= 200 && res.status < 400) {
          return {
            reachable: true,
            latencyMs,
            message: `Proxy reachable (HTTP ${res.status}, ${latencyMs}ms)`
          }
        }
        return {
          reachable: false,
          latencyMs,
          message: `Probe returned HTTP ${res.status}`
        }
      } catch (err) {
        const latencyMs = Math.max(0, this.nowProvider() - startMs)
        return {
          reachable: false,
          latencyMs,
          message: err instanceof Error ? err.message : 'Proxy probe failed'
        }
      } finally {
        this.abortAllInFlight()
        await this.session.closeAllConnections().catch(() => undefined)
        try {
          const previousElectronProxy = toElectronProxyConfig(previousDesired)
          await this.session.setProxy(previousElectronProxy)
          this.confirmedProxyConfig = { ...previousDesired }
        } catch {
          // Hardening: NEVER pretend restore succeeded for ANY mode (direct/system/custom);
          // clearing confirmedProxyConfig blocks ALL subsequent outbound fetches until explicitly re-applied!
          this.confirmedProxyConfig = null
        }
      }
    })
  }
}
