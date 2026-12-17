import { APP_USER_AGENT, SEC_EDGAR_USER_AGENT } from '../../appVersion'
import dns from 'node:dns'
import {
  DEFAULT_APP_SETTINGS,
  type IntelFeedSourceRecord,
  type IntelItemRecord,
  type KolPortfolioRecord,
  type ProxyConfig
} from '../../../shared/types/domain'
import type { Refresh13fResult, RefreshIntelFeedsResult } from '../../../shared/types/ipc'
import {
  BUILTIN_13F_FILERS,
  SEC_13F_WEIGHT_SCOPE_NOTE,
  parseSafeRssAtomXml,
  parseSec13fInfoTableXml
} from '../../../shared/engine/intel'
import {
  type ElectronProxyConfig,
  type ElectronSessionLike,
  parseRetryAfterMs,
  toElectronProxyConfig
} from '../quotes/sessionClient'

export const INTEL_SESSION_PARTITION = 'persist:market-intel' as const
export const MAX_INTEL_RSS_BYTES = 2 * 1024 * 1024 // 2 MiB
export const MAX_SEC_13F_BYTES = 10 * 1024 * 1024 // 10 MiB
export const MAX_INTEL_REDIRECTS = 2
export const DEFAULT_INTEL_TIMEOUT_MS = 10_000
export const DEFAULT_SEC_MIN_INTERVAL_MS = 1_000
export const SEC_USER_AGENT = SEC_EDGAR_USER_AGENT
export const GENERIC_INTEL_USER_AGENT = `${APP_USER_AGENT} (Local Desktop Reader)` as const
const FORBIDDEN_PAUSE_MS = 24 * 60 * 60 * 1000 // 24h pause on HTTP 403

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])

export const SEC_ALLOWED_HOSTS: ReadonlySet<string> = new Set([
  'data.sec.gov',
  'www.sec.gov'
])

/**
 * Approved public HTTPS hosts permitted even when a custom proxy resolves DNS remotely
 * (where the local process cannot inspect the final resolved IP address).
 */
export const APPROVED_PUBLIC_INTEL_HOSTS: ReadonlySet<string> = new Set([
  'www.stats.gov.cn',
  'www.chinanews.com.cn',
  'rss.eastmoney.com',
  'www.bls.gov',
  'finance.yahoo.com',
  'feeds.finance.yahoo.com',
  'www.coindesk.com',
  'cointelegraph.com',
  'data.sec.gov',
  'www.sec.gov',
  'www.federalreserve.gov',
  'www.ecb.europa.eu',
  'www.csrc.gov.cn',
  'www.pbc.gov.cn',
  'www.hkex.com.hk',
  'feeds.reuters.com',
  'feeds.a.dj.com',
  'feeds.bbci.co.uk',
  'rss.nytimes.com'
])

/**
 * Retired/404 built-in feed URLs transparently upgraded to verified live zero-key HTTPS RSS endpoints.
 */
export const RETIRED_BUILTIN_FEED_URL_MAP: Readonly<Record<string, string>> = {
  'https://www.stats.gov.cn/wzgl/rss/tjsj/zxfb/index.xml':
    'https://www.chinanews.com.cn/rss/finance.xml'
}

/**
 * Verified public HTTPS RSS fallback URLs for built-in feeds when an upstream primary URL returns
 * HTTP 404/403 or resets connections (never used for user custom feeds, and never bypasses SSRF/proxy guards).
 */
const BUILTIN_FEED_FALLBACK_URLS: Readonly<Record<string, readonly string[]>> = {
  'feed-nbs-cn': ['https://rss.eastmoney.com/rss_partener.xml'],
  'feed-bls-cpi': ['https://www.federalreserve.gov/feeds/press_all.xml'],
  'feed-yahoo-finance': [
    'https://feeds.finance.yahoo.com/rss/2.0/headline?s=%5EGSPC&region=US&lang=en-US'
  ],
  'feed-coindesk': ['https://cointelegraph.com/rss']
}

export type DnsLookupFn = (
  hostname: string
) => Promise<Array<{ address: string; family: number }>>

export type IntelServiceErrorCode =
  | 'INVALID_URL'
  | 'SSRF_BLOCKED'
  | 'CUSTOM_PROXY_UNTRUSTED_HOST'
  | 'TOO_MANY_REDIRECTS'
  | 'RESPONSE_TOO_LARGE'
  | 'TIMEOUT'
  | 'ABORTED'
  | 'RATE_LIMITED'
  | 'FORBIDDEN'
  | 'PROXY_UNREACHABLE'
  | 'NETWORK_ERROR'
  | 'HTTP_ERROR'
  | 'INVALID_PROXY_CONFIG'

export class IntelServiceError extends Error {
  public readonly code: IntelServiceErrorCode
  public readonly status?: number
  public readonly retryAfterMs?: number

  constructor(
    code: IntelServiceErrorCode,
    message: string,
    options?: { status?: number; retryAfterMs?: number; cause?: unknown }
  ) {
    super(message)
    this.name = 'IntelServiceError'
    this.code = code
    this.status = options?.status
    this.retryAfterMs = options?.retryAfterMs
    if (options?.cause !== undefined) {
      ;(this as { cause?: unknown }).cause = options.cause
    }
  }
}

export interface IntelServiceOptions {
  session: ElectronSessionLike
  initialProxyConfig?: ProxyConfig
  timeoutMs?: number
  nowProvider?: () => Date
  dnsLookup?: DnsLookupFn
  secMinIntervalMs?: number
}

export interface IntelFeedRefreshUpdate {
  feedId: string
  etag?: string | null
  lastModified?: string | null
  lastSuccessAt?: string | null
  pausedUntil?: string | null
  lastError?: string | null
  items?: IntelItemRecord[]
}

export interface IntelFeedsRefreshOutcome extends RefreshIntelFeedsResult {
  feedUpdates: IntelFeedRefreshUpdate[]
}

export interface Sec13fRefreshOutcome {
  updatedCount: number
  failedCount: number
  offlineMode: boolean
  fetchedPortfolios: Array<Omit<KolPortfolioRecord, 'id' | 'createdAt' | 'updatedAt'>>
  errors: Refresh13fResult['errors']
  refreshedAt: string
}

// ---------------------------------------------------------------------------
// SSRF & Private / Reserved IP Guard (IPv4 + IPv6 + IPv4-mapped IPv6)
// ---------------------------------------------------------------------------

function parseIpv4Octets(ip: string): [number, number, number, number] | null {
  const parts = ip.split('.')
  if (parts.length !== 4) return null
  const octets: number[] = []
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null
    const n = Number.parseInt(part, 10)
    if (n < 0 || n > 255) return null
    octets.push(n)
  }
  return [octets[0], octets[1], octets[2], octets[3]]
}

function isPrivateOrReservedIpv4Octets(a: number, b: number, c: number, _d: number): boolean {
  if (a === 0) return true // 0.0.0.0/8
  if (a === 10) return true // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true // 100.64.0.0/10 CGNAT
  if (a === 127) return true // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true // 169.254.0.0/16 link-local & cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true // 172.16.0.0/12
  if (a === 192 && b === 0 && c === 0) return true // 192.0.0.0/24
  if (a === 192 && b === 0 && c === 2) return true // 192.0.2.0/24 TEST-NET-1
  if (a === 192 && b === 168) return true // 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return true // 198.18.0.0/15
  if (a === 198 && b === 51 && c === 100) return true // 198.51.100.0/24
  if (a === 203 && b === 0 && c === 113) return true // 203.0.113.0/24
  if (a >= 224) return true // 224.0.0.0/4 multicast & 240.0.0.0/4 reserved
  return false
}

function expandIpv6ToGroups(raw: string): number[] | null {
  let addr = raw.trim().toLowerCase()
  if (addr.startsWith('[') && addr.endsWith(']')) {
    addr = addr.slice(1, -1)
  }
  const zoneIdx = addr.indexOf('%')
  if (zoneIdx >= 0) {
    addr = addr.slice(0, zoneIdx)
  }
  if (!addr.includes(':')) return null

  // Handle dotted IPv4 tail (e.g. ::ffff:127.0.0.1)
  const lastColon = addr.lastIndexOf(':')
  const tail = addr.slice(lastColon + 1)
  if (tail.includes('.')) {
    const octets = parseIpv4Octets(tail)
    if (!octets) return null
    const hi = ((octets[0] << 8) | octets[1]).toString(16)
    const lo = ((octets[2] << 8) | octets[3]).toString(16)
    addr = `${addr.slice(0, lastColon)}:${hi}:${lo}`
  }

  const halves = addr.split('::')
  if (halves.length > 2) return null

  const left = halves[0] ? halves[0].split(':') : []
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : []
  const missing = 8 - (left.length + right.length)
  if (halves.length === 1 && missing !== 0) return null
  if (halves.length === 2 && missing < 0) return null

  const fullStrs = [
    ...left,
    ...Array.from({ length: Math.max(0, missing) }, () => '0'),
    ...right
  ]
  if (fullStrs.length !== 8) return null

  const groups: number[] = []
  for (const g of fullStrs) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null
    groups.push(Number.parseInt(g, 16))
  }
  return groups
}

/**
 * Returns true ONLY for RFC 2544 benchmarking addresses (`198.18.0.0/15`, including IPv4-mapped IPv6),
 * which Windows TUN/Fake-IP proxy drivers (Clash/Mihomo/sing-box) assign to resolved public hostnames.
 * Never matches real loopback, RFC1918 private, link-local/metadata, CGNAT, or IPv6 ULA ranges.
 */
export function isTunFakeIpAddress(ip: string): boolean {
  const cleaned = ip.trim().replace(/^\[|\]$/g, '')
  const v4 = parseIpv4Octets(cleaned)
  if (v4) {
    return v4[0] === 198 && (v4[1] === 18 || v4[1] === 19)
  }

  const v6 = expandIpv6ToGroups(cleaned)
  if (!v6) return false

  const isV4Mapped =
    v6[0] === 0 &&
    v6[1] === 0 &&
    v6[2] === 0 &&
    v6[3] === 0 &&
    v6[4] === 0 &&
    v6[5] === 0xffff
  const isV4Compat = v6.slice(0, 6).every((g) => g === 0)
  if (isV4Mapped || isV4Compat) {
    const a = (v6[6] >> 8) & 0xff
    const b = v6[6] & 0xff
    return a === 198 && (b === 18 || b === 19)
  }
  return false
}

export function isPrivateOrReservedIp(ip: string): boolean {
  const cleaned = ip.trim().replace(/^\[|\]$/g, '')
  const v4 = parseIpv4Octets(cleaned)
  if (v4) {
    return isPrivateOrReservedIpv4Octets(v4[0], v4[1], v4[2], v4[3])
  }

  const v6 = expandIpv6ToGroups(cleaned)
  if (!v6) return true // Unparseable IP -> fail closed

  const allZero = v6.every((g) => g === 0)
  if (allZero) return true // :: unspecified

  const isLoopback = v6.slice(0, 7).every((g) => g === 0) && v6[7] === 1
  if (isLoopback) return true // ::1 loopback

  // IPv4-mapped IPv6 ::ffff:0:0/96
  const isV4Mapped =
    v6[0] === 0 &&
    v6[1] === 0 &&
    v6[2] === 0 &&
    v6[3] === 0 &&
    v6[4] === 0 &&
    v6[5] === 0xffff
  if (isV4Mapped) {
    const a = (v6[6] >> 8) & 0xff
    const b = v6[6] & 0xff
    const c = (v6[7] >> 8) & 0xff
    const d = v6[7] & 0xff
    return isPrivateOrReservedIpv4Octets(a, b, c, d)
  }

  // IPv4-compatible legacy ::a.b.c.d
  const isV4Compat = v6.slice(0, 6).every((g) => g === 0)
  if (isV4Compat) {
    const a = (v6[6] >> 8) & 0xff
    const b = v6[6] & 0xff
    const c = (v6[7] >> 8) & 0xff
    const d = v6[7] & 0xff
    return isPrivateOrReservedIpv4Octets(a, b, c, d)
  }

  if ((v6[0] & 0xfe00) === 0xfc00) return true // fc00::/7 ULA
  if ((v6[0] & 0xffc0) === 0xfe80) return true // fe80::/10 link-local
  if ((v6[0] & 0xff00) === 0xff00) return true // ff00::/8 multicast
  if (v6[0] === 0x2001 && v6[1] === 0x0db8) return true // 2001:db8::/32 documentation

  return false
}

function looksLikeIpLiteral(hostname: string): boolean {
  const cleaned = hostname.trim().replace(/^\[|\]$/g, '')
  if (parseIpv4Octets(cleaned) !== null) return true
  if (cleaned.includes(':')) return true
  // Reject integer/hex/octal obfuscated IPv4 literals like 2130706433 or 0x7f000001
  if (/^(0x[0-9a-f]+|0[0-7]+|\d+)$/i.test(cleaned)) return true
  return false
}

export async function defaultDnsLookup(
  hostname: string
): Promise<Array<{ address: string; family: number }>> {
  const results = await dns.promises.lookup(hostname, { all: true, verbatim: true })
  return results.map((r) => ({ address: r.address, family: r.family }))
}

export interface ValidateSafeUrlOptions {
  proxyMode?: ProxyConfig['mode']
  dnsLookup?: DnsLookupFn
  approvedCustomProxyHosts?: ReadonlySet<string>
}

/**
 * SSRF-hardened HTTPS URL validator for custom RSS feeds, redirect hops, and BYOK endpoints.
 * - Strictly HTTPS, port 443 only, ZERO credentials in URL.
 * - Rejects localhost / internal hostnames, IP literals in private/reserved/metadata ranges,
 *   and ANY DNS resolution returning private/loopback/link-local/CGNAT/ULA/IPv4-mapped IPv6 addresses.
 * - Under custom proxy mode (where proxy resolves DNS remotely), restricts hosts to approved public domains.
 */
export async function validateSafeCustomFeedUrl(
  rawUrl: string,
  options?: ValidateSafeUrlOptions
): Promise<{ url: URL; resolvedAddresses: string[] }> {
  let parsed: URL
  try {
    parsed = new URL(rawUrl.trim())
  } catch {
    throw new IntelServiceError('INVALID_URL', `Invalid URL: ${rawUrl}`)
  }

  if (parsed.protocol !== 'https:') {
    throw new IntelServiceError(
      'SSRF_BLOCKED',
      `Only HTTPS URLs are permitted (got "${parsed.protocol}")`
    )
  }

  if (parsed.username !== '' || parsed.password !== '') {
    throw new IntelServiceError('SSRF_BLOCKED', 'Credentials in URLs are strictly forbidden')
  }

  if (parsed.port !== '' && parsed.port !== '443') {
    throw new IntelServiceError(
      'SSRF_BLOCKED',
      `Only standard HTTPS port 443 is permitted (got port "${parsed.port}")`
    )
  }

  const hostname = parsed.hostname.toLowerCase()
  const bareHost = hostname.replace(/^\[|\]$/g, '')

  if (
    !bareHost ||
    bareHost === 'localhost' ||
    bareHost.endsWith('.localhost') ||
    bareHost.endsWith('.local') ||
    bareHost.endsWith('.internal') ||
    bareHost.endsWith('.lan') ||
    bareHost.endsWith('.home.arpa')
  ) {
    throw new IntelServiceError('SSRF_BLOCKED', `Local/internal host "${hostname}" is forbidden`)
  }

  if (looksLikeIpLiteral(bareHost)) {
    if (isPrivateOrReservedIp(bareHost)) {
      throw new IntelServiceError(
        'SSRF_BLOCKED',
        `Private, loopback, link-local, or reserved IP "${bareHost}" is forbidden`
      )
    }
    if (options?.proxyMode === 'custom') {
      throw new IntelServiceError(
        'CUSTOM_PROXY_UNTRUSTED_HOST',
        'Direct IP literal URLs are blocked under custom proxy mode; use an approved public domain or switch to direct/system mode'
      )
    }
    return { url: parsed, resolvedAddresses: [bareHost] }
  }

  if (options?.proxyMode === 'custom') {
    const allowlist = options.approvedCustomProxyHosts ?? APPROVED_PUBLIC_INTEL_HOSTS
    if (!allowlist.has(bareHost)) {
      throw new IntelServiceError(
        'CUSTOM_PROXY_UNTRUSTED_HOST',
        `Custom proxy mode cannot verify remote DNS resolution for "${bareHost}". Use an approved public domain or disable custom proxy for untrusted custom feeds.`
      )
    }
    return { url: parsed, resolvedAddresses: [] }
  }

  const lookup = options?.dnsLookup ?? defaultDnsLookup
  let records: Array<{ address: string; family: number }>
  try {
    records = await lookup(bareHost)
  } catch (err) {
    throw new IntelServiceError(
      'NETWORK_ERROR',
      `DNS lookup failed for "${bareHost}": ${err instanceof Error ? err.message : String(err)}`,
      { cause: err }
    )
  }

  if (!records || records.length === 0) {
    throw new IntelServiceError('SSRF_BLOCKED', `DNS lookup returned no addresses for "${bareHost}"`)
  }

  // Under non-direct proxy modes (e.g. Windows system proxy with TUN Fake-IP drivers like Clash/Mihomo/sing-box),
  // public FQDNs may resolve locally to 198.18.0.0/15 Fake-IPs before Electron's proxy session routes the hostname.
  // Raw IP literals, local/internal domains, and ALL real private/loopback/link-local/metadata/CGNAT/ULA IPs remain unconditionally blocked.
  const allowTunFakeIp =
    options?.proxyMode !== undefined &&
    options.proxyMode !== 'direct' &&
    bareHost.includes('.')

  const resolvedAddresses: string[] = []
  for (const rec of records) {
    if (isPrivateOrReservedIp(rec.address)) {
      if (allowTunFakeIp && isTunFakeIpAddress(rec.address)) {
        resolvedAddresses.push(rec.address)
        continue
      }
      throw new IntelServiceError(
        'SSRF_BLOCKED',
        `Host "${bareHost}" resolved to forbidden private/reserved IP "${rec.address}" (DNS rebinding / SSRF protection)`
      )
    }
    resolvedAddresses.push(rec.address)
  }

  return { url: parsed, resolvedAddresses }
}

// ---------------------------------------------------------------------------
// Bounded Stream Reader & Proxy Helpers
// ---------------------------------------------------------------------------

function proxyConfigsEqual(a: ProxyConfig, b: ProxyConfig): boolean {
  if (a.mode !== b.mode) return false
  if (a.mode !== 'custom') return true
  return a.protocol === b.protocol && a.host.trim() === b.host.trim() && a.port === b.port
}

async function readBoundedBytes(response: Response, maxBytes: number): Promise<Uint8Array> {
  const contentLengthHeader = response.headers.get('content-length')
  if (contentLengthHeader !== null) {
    const declared = Number.parseInt(contentLengthHeader, 10)
    if (Number.isFinite(declared) && declared > maxBytes) {
      try {
        await response.body?.cancel()
      } catch {
        // Ignore cancel failure
      }
      throw new IntelServiceError(
        'RESPONSE_TOO_LARGE',
        `Response Content-Length (${declared}B) exceeds ${maxBytes}B cap`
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
          throw new IntelServiceError(
            'RESPONSE_TOO_LARGE',
            `Response stream exceeded ${maxBytes}B cap`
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
    throw new IntelServiceError(
      'RESPONSE_TOO_LARGE',
      `Response (${buffer.byteLength}B) exceeds ${maxBytes}B cap`
    )
  }
  return buffer
}

// ---------------------------------------------------------------------------
// Isolated Market Intel & SEC 13F Service (`persist:market-intel`)
// ---------------------------------------------------------------------------

export class IntelService {
  private readonly session: ElectronSessionLike
  private readonly defaultTimeoutMs: number
  private readonly nowProvider: () => Date
  private readonly dnsLookup: DnsLookupFn
  private readonly secMinIntervalMs: number

  private desiredProxyConfig: ProxyConfig
  private confirmedProxyConfig: ProxyConfig | null
  private paused = false
  private pendingProxyOps = 0
  private readonly inFlightControllers = new Set<AbortController>()
  private proxySwitchChain: Promise<void> = Promise.resolve()
  private lastSecRequestAtMs = 0

  constructor(options: IntelServiceOptions) {
    this.session = options.session
    this.desiredProxyConfig = options.initialProxyConfig
      ? { ...options.initialProxyConfig }
      : { ...DEFAULT_APP_SETTINGS.proxy }
    this.confirmedProxyConfig =
      this.desiredProxyConfig.mode === 'custom' ? null : { ...this.desiredProxyConfig }
    this.defaultTimeoutMs = options.timeoutMs ?? DEFAULT_INTEL_TIMEOUT_MS
    this.nowProvider = options.nowProvider ?? (() => new Date())
    this.dnsLookup = options.dnsLookup ?? defaultDnsLookup
    this.secMinIntervalMs = Math.max(0, options.secMinIntervalMs ?? DEFAULT_SEC_MIN_INTERVAL_MS)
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

  public abortAllInFlight(): void {
    const controllers = Array.from(this.inFlightControllers)
    this.inFlightControllers.clear()
    for (const controller of controllers) {
      try {
        controller.abort(new IntelServiceError('ABORTED', 'Intel request aborted'))
      } catch {
        // Ignore already aborted
      }
    }
  }

  /**
   * Strict proxy switching contract matching QuoteSessionClient:
   * pause -> abort in-flight -> closeAllConnections -> setProxy -> resume.
   * ZERO silent direct fallback on custom proxy error.
   */
  public updateProxyConfig(nextConfig: ProxyConfig): Promise<void> {
    this.desiredProxyConfig = { ...nextConfig }
    this.confirmedProxyConfig = null

    let electronProxy: ElectronProxyConfig
    try {
      electronProxy = toElectronProxyConfig(nextConfig)
    } catch (err) {
      return Promise.reject(
        new IntelServiceError(
          'INVALID_PROXY_CONFIG',
          err instanceof Error ? err.message : 'Invalid proxy configuration',
          { cause: err }
        )
      )
    }

    this.pendingProxyOps += 1
    this.paused = true

    const task = this.proxySwitchChain.then(async () => {
      try {
        this.abortAllInFlight()
        await this.session.closeAllConnections()
        await this.session.setProxy(electronProxy)
        this.confirmedProxyConfig = { ...nextConfig }
      } catch (err) {
        this.confirmedProxyConfig = null
        throw new IntelServiceError(
          'PROXY_UNREACHABLE',
          err instanceof Error
            ? `Failed to apply ${nextConfig.mode} proxy on market-intel session (${err.message})`
            : `Failed to apply ${nextConfig.mode} proxy on market-intel session`,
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

  public async validateSafeCustomFeedUrl(
    rawUrl: string
  ): Promise<{ url: URL; resolvedAddresses: string[] }> {
    return validateSafeCustomFeedUrl(rawUrl, {
      proxyMode: this.desiredProxyConfig.mode,
      dnsLookup: this.dnsLookup
    })
  }

  private async fetchGuarded(
    rawUrl: string,
    opts: {
      headers?: Record<string, string>
      maxBytes: number
      timeoutMs?: number
      signal?: AbortSignal
      secHostsOnly?: boolean
    }
  ): Promise<{ status: number; headers: Headers; finalUrl: string; bytes: Uint8Array }> {
    if (this.paused) {
      throw new IntelServiceError('ABORTED', 'Market intel session is paused for proxy update')
    }
    if (!this.isProxyReady()) {
      throw new IntelServiceError(
        'PROXY_UNREACHABLE',
        `Proxy configuration (${this.desiredProxyConfig.mode}) is not confirmed active; refusing outbound request`
      )
    }

    const validateHop = async (hopUrl: string): Promise<string> => {
      const validated = await validateSafeCustomFeedUrl(hopUrl, {
        proxyMode: this.desiredProxyConfig.mode,
        dnsLookup: this.dnsLookup,
        approvedCustomProxyHosts: opts.secHostsOnly
          ? SEC_ALLOWED_HOSTS
          : APPROVED_PUBLIC_INTEL_HOSTS
      })
      if (opts.secHostsOnly && !SEC_ALLOWED_HOSTS.has(validated.url.hostname.toLowerCase())) {
        throw new IntelServiceError(
          'SSRF_BLOCKED',
          `SEC 13F fetch rejected disallowed host "${validated.url.hostname}"`
        )
      }
      return validated.url.toString()
    }

    let currentUrl = await validateHop(rawUrl)
    const timeoutMs = opts.timeoutMs ?? this.defaultTimeoutMs
    const activeProxyMode = this.desiredProxyConfig.mode

    const controller = new AbortController()
    this.inFlightControllers.add(controller)

    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      controller.abort(new IntelServiceError('TIMEOUT', `Request timed out after ${timeoutMs}ms`))
    }, timeoutMs)

    const onExternalAbort = (): void => {
      controller.abort(opts.signal?.reason)
    }
    if (opts.signal) {
      if (opts.signal.aborted) {
        onExternalAbort()
      } else {
        opts.signal.addEventListener('abort', onExternalAbort, { once: true })
      }
    }

    try {
      let redirects = 0
      while (true) {
        if (this.paused) {
          throw new IntelServiceError('ABORTED', 'Market intel session paused mid-request')
        }

        let response: Response
        try {
          response = await this.session.fetch(currentUrl, {
            method: 'GET',
            redirect: 'manual',
            headers: {
              Accept: 'application/rss+xml, application/atom+xml, application/xml, application/json, text/xml, */*',
              'User-Agent': opts.secHostsOnly ? SEC_USER_AGENT : GENERIC_INTEL_USER_AGENT,
              ...(opts.headers ?? {})
            },
            signal: controller.signal
          })
        } catch (err) {
          if (err instanceof IntelServiceError) throw err
          if (timedOut) {
            if (activeProxyMode === 'custom') {
              throw new IntelServiceError(
                'PROXY_UNREACHABLE',
                `Custom proxy timed out after ${timeoutMs}ms (no silent direct fallback)`,
                { cause: err }
              )
            }
            throw new IntelServiceError('TIMEOUT', `Request timed out after ${timeoutMs}ms`, {
              cause: err
            })
          }
          if (controller.signal.aborted) {
            throw new IntelServiceError('ABORTED', 'Intel request aborted', { cause: err })
          }
          if (activeProxyMode === 'custom') {
            throw new IntelServiceError(
              'PROXY_UNREACHABLE',
              'Custom proxy connection failed; entering offline mode without direct fallback',
              { cause: err }
            )
          }
          throw new IntelServiceError(
            'NETWORK_ERROR',
            err instanceof Error ? err.message : 'Network request failed',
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
            throw new IntelServiceError(
              'HTTP_ERROR',
              `Redirect status ${response.status} missing Location header`,
              { status: response.status }
            )
          }
          redirects += 1
          if (redirects > MAX_INTEL_REDIRECTS) {
            throw new IntelServiceError(
              'TOO_MANY_REDIRECTS',
              `Exceeded maximum redirects (${MAX_INTEL_REDIRECTS})`,
              { status: response.status }
            )
          }
          const resolvedNext = new URL(location, currentUrl).toString()
          currentUrl = await validateHop(resolvedNext)
          continue
        }

        if (activeProxyMode === 'custom' && response.status === 407) {
          try {
            await response.body?.cancel()
          } catch {
            // Ignore
          }
          throw new IntelServiceError(
            'PROXY_UNREACHABLE',
            'Custom proxy requires authentication (HTTP 407); no direct fallback',
            { status: 407 }
          )
        }

        if (response.status === 403) {
          try {
            await response.body?.cancel()
          } catch {
            // Ignore
          }
          throw new IntelServiceError('FORBIDDEN', 'Feed source returned HTTP 403 Forbidden', {
            status: 403
          })
        }

        if (response.status === 429) {
          const retryAfterMs = parseRetryAfterMs(
            response.headers.get('retry-after'),
            this.nowProvider().getTime()
          )
          try {
            await response.body?.cancel()
          } catch {
            // Ignore
          }
          throw new IntelServiceError('RATE_LIMITED', 'Feed source rate limited (HTTP 429)', {
            status: 429,
            retryAfterMs
          })
        }

        if (response.status === 304) {
          try {
            await response.body?.cancel()
          } catch {
            // Ignore
          }
          return {
            status: 304,
            headers: response.headers,
            finalUrl: currentUrl,
            bytes: new Uint8Array(0)
          }
        }

        if (response.status < 200 || response.status >= 300) {
          try {
            await response.body?.cancel()
          } catch {
            // Ignore
          }
          throw new IntelServiceError('HTTP_ERROR', `Source returned HTTP ${response.status}`, {
            status: response.status
          })
        }

        const bytes = await readBoundedBytes(response, opts.maxBytes)
        return {
          status: response.status,
          headers: response.headers,
          finalUrl: currentUrl,
          bytes
        }
      }
    } finally {
      clearTimeout(timer)
      this.inFlightControllers.delete(controller)
      if (opts.signal) {
        opts.signal.removeEventListener('abort', onExternalAbort)
      }
    }
  }

  public async refreshFeeds(
    feeds: readonly IntelFeedSourceRecord[],
    options?: { force?: boolean; signal?: AbortSignal }
  ): Promise<IntelFeedsRefreshOutcome> {
    const now = this.nowProvider()
    const nowMs = now.getTime()
    const refreshedAt = now.toISOString()

    let refreshedCount = 0
    let newItemCount = 0
    let failedCount = 0
    let offlineMode = false
    const errors: RefreshIntelFeedsResult['errors'] = []
    const feedUpdates: IntelFeedRefreshUpdate[] = []

    for (const feed of feeds) {
      if (!feed.enabled) continue
      if (options?.signal?.aborted) break

      if (!options?.force && feed.pausedUntil) {
        const pauseUntilMs = Date.parse(feed.pausedUntil)
        if (!Number.isNaN(pauseUntilMs) && pauseUntilMs > nowMs) {
          continue
        }
      }

      const headers: Record<string, string> = {}
      if (!options?.force) {
        if (feed.etag) headers['If-None-Match'] = feed.etag
        if (feed.lastModified) headers['If-Modified-Since'] = feed.lastModified
      }

      const primaryUrl = feed.isBuiltin
        ? (RETIRED_BUILTIN_FEED_URL_MAP[feed.url] ?? feed.url)
        : feed.url
      const candidateUrls = feed.isBuiltin
        ? Array.from(new Set([primaryUrl, ...(BUILTIN_FEED_FALLBACK_URLS[feed.id] ?? [])]))
        : [primaryUrl]

      try {
        let fetchedResult: {
          res: { status: number; headers: Headers; finalUrl: string; bytes: Uint8Array }
          parsedItems: IntelItemRecord[]
          itemFetchedAt: string
        } | null = null
        let firstError: unknown = null

        for (let idx = 0; idx < candidateUrls.length; idx += 1) {
          const targetUrl = candidateUrls[idx]
          const isFallbackHop = idx > 0
          const hasMoreFallbacks = idx + 1 < candidateUrls.length
          try {
            const res = await this.fetchGuarded(targetUrl, {
              headers: isFallbackHop ? {} : headers,
              maxBytes: MAX_INTEL_RSS_BYTES,
              timeoutMs:
                hasMoreFallbacks ? Math.min(this.defaultTimeoutMs, 6_000) : this.defaultTimeoutMs,
              signal: options?.signal
            })
            // Stamp receipt time AFTER network response completes so a request spanning local midnight
            // never back-stamps a dateless item into the prior Asia/Shanghai calendar day.
            const itemFetchedAt = this.nowProvider().toISOString()

            if (res.status === 304) {
              fetchedResult = { res, parsedItems: [], itemFetchedAt }
              break
            }

            const xmlText = new TextDecoder('utf-8').decode(res.bytes)
            const parsedItems = parseSafeRssAtomXml(xmlText, {
              feedId: feed.id,
              feedName: feed.name,
              region: feed.region,
              fetchedAt: itemFetchedAt
            })
            fetchedResult = { res, parsedItems, itemFetchedAt }
            break
          } catch (attemptErr) {
            if (firstError === null) {
              firstError = attemptErr
            }
            const attemptCode =
              attemptErr instanceof IntelServiceError ? attemptErr.code : 'NETWORK_ERROR'
            const canTryNextBuiltinFallback =
              hasMoreFallbacks &&
              (attemptCode === 'HTTP_ERROR' ||
                attemptCode === 'FORBIDDEN' ||
                attemptCode === 'NETWORK_ERROR' ||
                attemptCode === 'TIMEOUT')
            if (!canTryNextBuiltinFallback) {
              throw firstError
            }
          }
        }

        if (!fetchedResult) {
          throw firstError ?? new IntelServiceError('NETWORK_ERROR', 'Feed fetch failed')
        }

        const { res, parsedItems, itemFetchedAt } = fetchedResult
        const etag = res.headers.get('etag') ?? feed.etag ?? null
        const lastModified = res.headers.get('last-modified') ?? feed.lastModified ?? null

        if (res.status === 304) {
          refreshedCount += 1
          feedUpdates.push({
            feedId: feed.id,
            etag,
            lastModified,
            lastSuccessAt: itemFetchedAt,
            pausedUntil: null,
            lastError: null
          })
          continue
        }

        refreshedCount += 1
        newItemCount += parsedItems.length
        feedUpdates.push({
          feedId: feed.id,
          etag,
          lastModified,
          lastSuccessAt: itemFetchedAt,
          pausedUntil: null,
          lastError: null,
          items: parsedItems
        })
      } catch (err) {
        failedCount += 1
        const code = err instanceof IntelServiceError ? err.code : 'NETWORK_ERROR'
        const reason = err instanceof Error ? err.message : String(err)
        if (code === 'PROXY_UNREACHABLE' || code === 'NETWORK_ERROR' || code === 'TIMEOUT') {
          offlineMode = true
        }

        let pausedUntil: string | null | undefined = undefined
        if (err instanceof IntelServiceError && err.code === 'FORBIDDEN') {
          pausedUntil = new Date(nowMs + FORBIDDEN_PAUSE_MS).toISOString()
        } else if (err instanceof IntelServiceError && err.code === 'RATE_LIMITED') {
          pausedUntil = new Date(nowMs + (err.retryAfterMs ?? 60_000)).toISOString()
        }

        errors.push({ feedId: feed.id, feedName: feed.name, reason, code })
        feedUpdates.push({
          feedId: feed.id,
          pausedUntil,
          lastError: reason
        })
      }
    }

    return {
      refreshedCount,
      newItemCount,
      failedCount,
      offlineMode: offlineMode && refreshedCount === 0,
      errors,
      refreshedAt,
      feedUpdates
    }
  }

  private async paceSecRequest(signal?: AbortSignal): Promise<void> {
    if (this.secMinIntervalMs <= 0) return
    const nowMs = this.nowProvider().getTime()
    const elapsed = nowMs - this.lastSecRequestAtMs
    const waitMs = this.lastSecRequestAtMs > 0 ? Math.max(0, this.secMinIntervalMs - elapsed) : 0
    if (waitMs > 0) {
      await new Promise<void>((resolve, reject) => {
        if (signal?.aborted) {
          reject(new IntelServiceError('ABORTED', 'SEC 13F pacing aborted'))
          return
        }
        const t = setTimeout(() => {
          signal?.removeEventListener('abort', onAbort)
          resolve()
        }, waitMs)
        const onAbort = (): void => {
          clearTimeout(t)
          reject(new IntelServiceError('ABORTED', 'SEC 13F pacing aborted'))
        }
        signal?.addEventListener('abort', onAbort, { once: true })
      })
    }
    this.lastSecRequestAtMs = this.nowProvider().getTime()
  }

  public async refreshSec13f(options?: {
    ciks?: string[]
    signal?: AbortSignal
  }): Promise<Sec13fRefreshOutcome> {
    const refreshedAt = this.nowProvider().toISOString()
    const targetFilers =
      options?.ciks && options.ciks.length > 0
        ? options.ciks.map((rawCik) => {
            const padded = rawCik.trim().replace(/^0+/, '').padStart(10, '0')
            const builtin = BUILTIN_13F_FILERS.find((f) => f.cik === padded)
            return {
              cik: padded,
              name: builtin?.name ?? `SEC Filer CIK ${padded}`
            }
          })
        : BUILTIN_13F_FILERS.map((f) => ({ cik: f.cik, name: f.name }))

    let updatedCount = 0
    let failedCount = 0
    let offlineMode = false
    const fetchedPortfolios: Array<Omit<KolPortfolioRecord, 'id' | 'createdAt' | 'updatedAt'>> = []
    const errors: Refresh13fResult['errors'] = []

    for (const filer of targetFilers) {
      if (options?.signal?.aborted) break

      try {
        await this.paceSecRequest(options?.signal)
        const submissionsUrl = `https://data.sec.gov/submissions/CIK${filer.cik}.json`
        const subRes = await this.fetchGuarded(submissionsUrl, {
          maxBytes: MAX_SEC_13F_BYTES,
          signal: options?.signal,
          secHostsOnly: true,
          headers: { Accept: 'application/json', 'User-Agent': SEC_USER_AGENT }
        })
        const subJson = JSON.parse(new TextDecoder('utf-8').decode(subRes.bytes)) as {
          name?: string
          filings?: {
            recent?: {
              form?: string[]
              accessionNumber?: string[]
              filingDate?: string[]
              reportDate?: string[]
              primaryDocument?: string[]
            }
          }
        }

        const recent = subJson.filings?.recent
        const forms = recent?.form ?? []
        const accessions = recent?.accessionNumber ?? []
        const filingDates = recent?.filingDate ?? []
        const reportDates = recent?.reportDate ?? []

        // Locate latest 13F-HR or 13F-HR/A (explicitly skipping 13F-NT notice-only filings!)
        let idx = -1
        for (let i = 0; i < forms.length; i += 1) {
          const f = (forms[i] ?? '').toUpperCase().trim()
          if (f === '13F-HR' || f === '13F-HR/A') {
            idx = i
            break
          }
        }
        if (idx < 0 || !accessions[idx]) {
          continue
        }

        const formType = forms[idx]
        const accessionNo = accessions[idx]
        const disclosedAt = filingDates[idx] || refreshedAt.slice(0, 10)
        const reportPeriod = reportDates[idx] || disclosedAt
        const cikNumeric = String(Number.parseInt(filer.cik, 10))
        const accNoClean = accessionNo.replace(/-/g, '')

        await this.paceSecRequest(options?.signal)
        const indexUrl = `https://www.sec.gov/Archives/edgar/data/${cikNumeric}/${accNoClean}/index.json`
        const idxRes = await this.fetchGuarded(indexUrl, {
          maxBytes: MAX_INTEL_RSS_BYTES,
          signal: options?.signal,
          secHostsOnly: true,
          headers: { Accept: 'application/json', 'User-Agent': SEC_USER_AGENT }
        })
        const idxJson = JSON.parse(new TextDecoder('utf-8').decode(idxRes.bytes)) as {
          directory?: { item?: Array<{ name?: string }> }
        }
        const dirItems = idxJson.directory?.item ?? []
        const xmlCandidate =
          dirItems.find((it) => {
            const n = (it.name ?? '').toLowerCase()
            return n.endsWith('.xml') && n.includes('infotable')
          }) ??
          dirItems.find((it) => {
            const n = (it.name ?? '').toLowerCase()
            return n.endsWith('.xml') && !n.includes('primary_doc') && !n.includes('xsl')
          })

        if (!xmlCandidate?.name) {
          throw new IntelServiceError(
            'HTTP_ERROR',
            `Could not locate 13F InfoTable XML in SEC filing ${accessionNo}`
          )
        }

        const xmlUrl = `https://www.sec.gov/Archives/edgar/data/${cikNumeric}/${accNoClean}/${xmlCandidate.name}`
        await this.paceSecRequest(options?.signal)
        const xmlRes = await this.fetchGuarded(xmlUrl, {
          maxBytes: MAX_SEC_13F_BYTES,
          signal: options?.signal,
          secHostsOnly: true,
          headers: { Accept: 'application/xml, text/xml', 'User-Agent': SEC_USER_AGENT }
        })

        const xmlText = new TextDecoder('utf-8').decode(xmlRes.bytes)
        const parsed = parseSec13fInfoTableXml(xmlText, {
          cik: filer.cik,
          filerName: filer.name || subJson.name || `CIK ${filer.cik}`,
          reportPeriod,
          accessionNo,
          amendmentType: formType,
          disclosedAt,
          sourceUrl: xmlUrl
        })

        if (parsed.isNoticeOnly || parsed.holdings.length === 0) {
          continue
        }

        fetchedPortfolios.push({
          name: filer.name || subJson.name || `SEC Filer ${filer.cik}`,
          sourceKind: 'sec_13f',
          cik: filer.cik,
          reportPeriod,
          accessionNo,
          amendmentType: formType,
          disclosedAt,
          weightScopeNote: parsed.weightScopeNote || SEC_13F_WEIGHT_SCOPE_NOTE,
          sourceUrl: xmlUrl,
          holdings: parsed.holdings
        })
        updatedCount += 1
      } catch (err) {
        failedCount += 1
        const code = err instanceof IntelServiceError ? err.code : 'NETWORK_ERROR'
        const reason = err instanceof Error ? err.message : String(err)
        if (code === 'PROXY_UNREACHABLE' || code === 'NETWORK_ERROR' || code === 'TIMEOUT') {
          offlineMode = true
        }
        errors.push({ cik: filer.cik, filerName: filer.name, reason, code })
      }
    }

    return {
      updatedCount,
      failedCount,
      offlineMode: offlineMode && updatedCount === 0,
      fetchedPortfolios,
      errors,
      refreshedAt
    }
  }
}
