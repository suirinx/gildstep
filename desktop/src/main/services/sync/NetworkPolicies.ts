// Six Physically Isolated NetworkPolicy Silos (docs/sync-protocol-v1.md §6).
// Enforces hard scheme/host/IP/redirect/proxy/bind-address redlines and bans 0.0.0.0 wildcard binds.

import crypto from 'node:crypto'
import net from 'node:net'
import type { NetworkPolicyId } from './SyncContracts'
import { SyncTransportError } from './SyncTransport'

export const MARKET_QUOTE_SESSION_PARTITION = 'persist:quotes' as const
export const MARKET_INTEL_SESSION_PARTITION = 'persist:intel' as const
export const SYNC_GDRIVE_SESSION_PARTITION = 'persist:sync-gdrive' as const
export const SYNC_WEBDAV_SESSION_PARTITION = 'persist:sync-webdav' as const
export const SYNC_S3_SESSION_PARTITION = 'persist:sync-s3' as const
export const AI_PROVIDER_SESSION_PARTITION = 'persist:ai-provider' as const

export interface NetworkPolicySpec {
  readonly id: NetworkPolicyId
  readonly sessionPartition: string | null
  readonly bypassSystemProxy: boolean
  readonly allowRedirects: boolean
  readonly requiresMutualAppAuth: boolean
}

export const NETWORK_POLICY_SPECS: Readonly<Record<NetworkPolicyId, NetworkPolicySpec>> = {
  MarketQuotePolicy: {
    id: 'MarketQuotePolicy',
    sessionPartition: MARKET_QUOTE_SESSION_PARTITION,
    bypassSystemProxy: false,
    allowRedirects: true,
    requiresMutualAppAuth: false
  },
  MarketIntelPolicy: {
    id: 'MarketIntelPolicy',
    sessionPartition: MARKET_INTEL_SESSION_PARTITION,
    bypassSystemProxy: false,
    allowRedirects: false,
    requiresMutualAppAuth: false
  },
  GoogleDrivePolicy: {
    id: 'GoogleDrivePolicy',
    sessionPartition: SYNC_GDRIVE_SESSION_PARTITION,
    bypassSystemProxy: false,
    allowRedirects: false,
    requiresMutualAppAuth: false
  },
  WebDavPolicy: {
    id: 'WebDavPolicy',
    sessionPartition: SYNC_WEBDAV_SESSION_PARTITION,
    bypassSystemProxy: false,
    allowRedirects: false,
    requiresMutualAppAuth: false
  },
  S3CompatiblePolicy: {
    id: 'S3CompatiblePolicy',
    sessionPartition: SYNC_S3_SESSION_PARTITION,
    bypassSystemProxy: false,
    allowRedirects: false,
    requiresMutualAppAuth: false
  },
  AiProviderPolicy: {
    id: 'AiProviderPolicy',
    sessionPartition: AI_PROVIDER_SESSION_PARTITION,
    bypassSystemProxy: false,
    allowRedirects: false,
    requiresMutualAppAuth: false
  },
  LocalLanPolicy: {
    id: 'LocalLanPolicy',
    sessionPartition: null,
    bypassSystemProxy: true,
    allowRedirects: false,
    requiresMutualAppAuth: true
  },
  TailscalePolicy: {
    id: 'TailscalePolicy',
    sessionPartition: null,
    bypassSystemProxy: true,
    allowRedirects: false,
    requiresMutualAppAuth: true
  }
}

const GOOGLE_DRIVE_ALLOWED_HOSTS = new Set<string>([
  'www.googleapis.com',
  'oauth2.googleapis.com',
  'accounts.google.com'
])

/**
 * Strictly public spot/K-line/FX market data hosts permitted under `MarketQuotePolicy`.
 * Never includes CNN, Polymarket, SEC EDGAR, Federal Reserve, social sentiment, sync, or broker hosts.
 */
export const MARKET_QUOTE_ALLOWED_HOSTS: ReadonlySet<string> = new Set<string>([
  'query1.finance.yahoo.com',
  'query2.finance.yahoo.com',
  'qt.gtimg.cn',
  'web.ifzq.gtimg.cn',
  'push2.eastmoney.com',
  'push2his.eastmoney.com',
  'searchapi.eastmoney.com',
  'api.fund.eastmoney.com',
  'fundgz.1234567.com.cn',
  'hq.sinajs.cn',
  'api.frankfurter.app',
  'open.er-api.com',
  'data-api.binance.vision',
  'api.binance.com',
  'api.coingecko.com',
  'stooq.com'
])

/**
 * Strictly public market intelligence, macro calendar, disclosure, sentiment, prediction market,
 * and read-only translation hosts permitted under `MarketIntelPolicy`.
 * Zero user ledger/sync/broker credentials may ever be sent on this silo.
 */
export const MARKET_INTEL_ALLOWED_HOSTS: ReadonlySet<string> = new Set<string>([
  'production.dataviz.cnn.io',
  'api.alternative.me',
  'zhibo.sina.com.cn',
  'gamma-api.polymarket.com',
  'clob.polymarket.com',
  'data.sec.gov',
  'www.sec.gov',
  'efts.sec.gov',
  'www.federalreserve.gov',
  'www.bls.gov',
  'www.stats.gov.cn',
  'finance.yahoo.com',
  'feeds.finance.yahoo.com',
  'www.coindesk.com',
  'np-listapi.eastmoney.com',
  'np-anotice-stock.eastmoney.com',
  'fundf10.eastmoney.com',
  'fund.eastmoney.com',
  'api.nasdaq.com',
  'disclosures-clerk.house.gov',
  'efdsearch.senate.gov',
  'house-stock-watcher-data.s3-us-west-2.amazonaws.com',
  'senate-stock-watcher-data.s3-us-west-2.amazonaws.com',
  'api.mymemory.translated.net',
  'translate.googleapis.com'
])

/** Broker & cloud-sync credentialed hosts strictly forbidden on BOTH public Market silos. */
const CREDENTIALED_BROKER_OR_SYNC_HOSTS: ReadonlySet<string> = new Set<string>([
  'api.schwabapi.com',
  'ndcdyn.interactivebrokers.com',
  'gdcdyn.interactivebrokers.com',
  'www.googleapis.com',
  'oauth2.googleapis.com',
  'accounts.google.com'
])

export function isMarketQuoteHostAllowed(host: string): boolean {
  const clean = stripIpv6Brackets(host.trim()).toLowerCase()
  return MARKET_QUOTE_ALLOWED_HOSTS.has(clean)
}

export function isMarketIntelHostAllowed(host: string): boolean {
  const clean = stripIpv6Brackets(host.trim()).toLowerCase()
  return MARKET_INTEL_ALLOWED_HOSTS.has(clean)
}

function stripIpv6Brackets(host: string): string {
  return host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host
}

function unwrapIpv4MappedIpv6(ip: string): string {
  const lower = stripIpv6Brackets(ip).toLowerCase()
  const mappedPrefix = '::ffff:'
  if (lower.startsWith(mappedPrefix)) {
    const tail = lower.slice(mappedPrefix.length)
    if (net.isIPv4(tail)) return tail
    // Hex-encoded IPv4-mapped form e.g. ::ffff:7f00:1 or ::ffff:a9fe:a9fe
    const hexParts = tail.split(':')
    if (hexParts.length === 2) {
      const hi = Number.parseInt(hexParts[0], 16)
      const lo = Number.parseInt(hexParts[1], 16)
      if (
        Number.isInteger(hi) &&
        Number.isInteger(lo) &&
        hi >= 0 &&
        hi <= 0xffff &&
        lo >= 0 &&
        lo <= 0xffff
      ) {
        return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`
      }
    }
  }
  return lower
}

function parseIpv4Octets(ip: string): [number, number, number, number] | null {
  const unwrapped = unwrapIpv4MappedIpv6(ip)
  if (!net.isIPv4(unwrapped)) return null
  const parts = unwrapped.split('.').map((p) => Number.parseInt(p, 10))
  if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) {
    return null
  }
  return [parts[0], parts[1], parts[2], parts[3]]
}

export function isWildcardBindAddress(host: string): boolean {
  const clean = stripIpv6Brackets(host.trim()).toLowerCase()
  return clean === '' || clean === '0.0.0.0' || clean === '::' || clean === '::0' || clean === '*'
}

export function isLoopbackIp(host: string): boolean {
  const clean = unwrapIpv4MappedIpv6(host.trim())
  if (clean === 'localhost') return true
  const octets = parseIpv4Octets(clean)
  if (octets) return octets[0] === 127
  if (net.isIPv6(clean)) {
    return clean === '::1' || clean === '0:0:0:0:0:0:0:1'
  }
  return false
}

export function isLinkLocalIp(host: string): boolean {
  const clean = unwrapIpv4MappedIpv6(host.trim())
  const octets = parseIpv4Octets(clean)
  if (octets) {
    return octets[0] === 169 && octets[1] === 254
  }
  if (net.isIPv6(clean)) {
    // fe80::/10 => fe80..febf
    const firstHextet = Number.parseInt(clean.split(':')[0] || '0', 16)
    return Number.isInteger(firstHextet) && firstHextet >= 0xfe80 && firstHextet <= 0xfebf
  }
  return false
}

export function isRfc1918Ipv4(host: string): boolean {
  const octets = parseIpv4Octets(host.trim())
  if (!octets) return false
  if (octets[0] === 10) return true
  if (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31) return true
  if (octets[0] === 192 && octets[1] === 168) return true
  return false
}

export function isUlaIpv6(host: string): boolean {
  const clean = stripIpv6Brackets(host.trim()).toLowerCase()
  if (!net.isIPv6(clean) || clean.startsWith('::ffff:')) return false
  // fc00::/7 => fc00..fdff, excluding Tailscale fd7a:115c:a1e0::/48 when classified separately
  const firstHextet = Number.parseInt(clean.split(':')[0] || '0', 16)
  return Number.isInteger(firstHextet) && firstHextet >= 0xfc00 && firstHextet <= 0xfdff
}

export function isTailscaleIpv4(host: string): boolean {
  const octets = parseIpv4Octets(host.trim())
  if (!octets) return false
  // 100.64.0.0/10 => 100.64.0.0 - 100.127.255.255
  return octets[0] === 100 && octets[1] >= 64 && octets[1] <= 127
}

export function isTailscaleIpv6(host: string): boolean {
  const clean = stripIpv6Brackets(host.trim()).toLowerCase()
  if (!net.isIPv6(clean)) return false
  const parts = clean.split(':')
  return (
    parts.length >= 3 &&
    parts[0] === 'fd7a' &&
    parts[1] === '115c' &&
    parts[2] === 'a1e0'
  )
}

export function isTailscaleHostname(host: string): boolean {
  const clean = host.trim().toLowerCase().replace(/\.$/, '')
  return clean.endsWith('.ts.net') && clean.length > '.ts.net'.length && !clean.includes('..')
}

export function isPrivateOrReservedIp(host: string): boolean {
  const clean = unwrapIpv4MappedIpv6(host.trim())
  if (
    isWildcardBindAddress(clean) ||
    isLoopbackIp(clean) ||
    isLinkLocalIp(clean) ||
    isRfc1918Ipv4(clean) ||
    isTailscaleIpv4(clean) ||
    isTailscaleIpv6(clean) ||
    isUlaIpv6(clean)
  ) {
    return true
  }
  const octets = parseIpv4Octets(clean)
  if (octets) {
    if (octets[0] === 0) return true
    if (octets[0] >= 224) return true
  }
  return false
}

export interface PolicyValidationOptions {
  /** Only for GoogleDrivePolicy Desktop PKCE loopback callback. */
  allowOAuthLoopback?: boolean
  /** Only for WebDavPolicy explicit opt-in LAN NAS over plaintext HTTP. */
  allowPlaintextLanHttp?: boolean
  /** Only for TailscalePolicy Mode A Serve backend (`127.0.0.1:<port>`). */
  allowServeLoopback?: boolean
  /** Only for MarketIntelPolicy when fetching a user-subscribed custom public HTTPS RSS/Atom feed. */
  allowCustomPublicRss?: boolean
  /** Default per-request AbortSignal timeout (ms) applied when caller omits `init.signal` (defaults to 60000 ms). */
  defaultTimeoutMs?: number
}

export const DEFAULT_POLICY_FETCH_TIMEOUT_MS = 60_000

export function assertPolicyOutboundUrl(
  policy: NetworkPolicyId,
  urlString: string,
  options?: PolicyValidationOptions
): URL {
  let parsed: URL
  try {
    parsed = new URL(urlString)
  } catch (err) {
    throw new SyncTransportError('POLICY_VIOLATION', `Malformed URL for ${policy}`, {
      retryable: false,
      cause: err
    })
  }

  const host = stripIpv6Brackets(parsed.hostname).toLowerCase()
  const protocol = parsed.protocol.toLowerCase()

  if (parsed.username || parsed.password) {
    throw new SyncTransportError(
      'POLICY_VIOLATION',
      `${policy} forbids URL-embedded credentials`,
      { retryable: false }
    )
  }

  if (isLinkLocalIp(host)) {
    throw new SyncTransportError(
      'POLICY_VIOLATION',
      `${policy} blocks link-local addresses (169.254.0.0/16, fe80::/10)`,
      { retryable: false }
    )
  }

  switch (policy) {
    case 'MarketQuotePolicy': {
      if (protocol !== 'https:') {
        throw new SyncTransportError('POLICY_VIOLATION', 'MarketQuotePolicy requires https://', {
          retryable: false
        })
      }
      if (isPrivateOrReservedIp(host) || host === 'localhost' || host.endsWith('.local')) {
        throw new SyncTransportError(
          'POLICY_VIOLATION',
          'MarketQuotePolicy blocks private/loopback/link-local/reserved hosts',
          { retryable: false }
        )
      }
      if (CREDENTIALED_BROKER_OR_SYNC_HOSTS.has(host) || !MARKET_QUOTE_ALLOWED_HOSTS.has(host)) {
        throw new SyncTransportError(
          'POLICY_VIOLATION',
          `MarketQuotePolicy denies host "${host}" outside public quote/K-line/FX allowlist`,
          { retryable: false }
        )
      }
      return parsed
    }

    case 'MarketIntelPolicy': {
      if (protocol !== 'https:') {
        throw new SyncTransportError('POLICY_VIOLATION', 'MarketIntelPolicy requires https://', {
          retryable: false
        })
      }
      if (isPrivateOrReservedIp(host) || host === 'localhost' || host.endsWith('.local')) {
        throw new SyncTransportError(
          'POLICY_VIOLATION',
          'MarketIntelPolicy blocks private/loopback/link-local/reserved hosts',
          { retryable: false }
        )
      }
      if (CREDENTIALED_BROKER_OR_SYNC_HOSTS.has(host)) {
        throw new SyncTransportError(
          'POLICY_VIOLATION',
          `MarketIntelPolicy forbids sync/broker credentialed host "${host}"`,
          { retryable: false }
        )
      }
      if (!options?.allowCustomPublicRss && !MARKET_INTEL_ALLOWED_HOSTS.has(host)) {
        throw new SyncTransportError(
          'POLICY_VIOLATION',
          `MarketIntelPolicy denies host "${host}" outside public intel/calendar/disclosure allowlist`,
          { retryable: false }
        )
      }
      return parsed
    }

    case 'GoogleDrivePolicy': {
      if (
        options?.allowOAuthLoopback &&
        protocol === 'http:' &&
        host === '127.0.0.1' &&
        parsed.port !== ''
      ) {
        return parsed
      }
      if (protocol !== 'https:') {
        throw new SyncTransportError('POLICY_VIOLATION', 'GoogleDrivePolicy requires https://', {
          retryable: false
        })
      }
      if (!GOOGLE_DRIVE_ALLOWED_HOSTS.has(host)) {
        throw new SyncTransportError(
          'POLICY_VIOLATION',
          `GoogleDrivePolicy denies host outside Google API/OAuth allowlist`,
          { retryable: false }
        )
      }
      return parsed
    }

    case 'WebDavPolicy': {
      if (protocol === 'https:') {
        if (isLoopbackIp(host) || isWildcardBindAddress(host)) {
          throw new SyncTransportError('POLICY_VIOLATION', 'WebDavPolicy blocks loopback/wildcard hosts', {
            retryable: false
          })
        }
        return parsed
      }
      if (protocol === 'http:' && options?.allowPlaintextLanHttp && isRfc1918Ipv4(host)) {
        return parsed
      }
      throw new SyncTransportError(
        'POLICY_VIOLATION',
        'WebDavPolicy requires https:// (or explicit opt-in http:// strictly for RFC1918 LAN NAS)',
        { retryable: false }
      )
    }

    case 'S3CompatiblePolicy': {
      if (protocol !== 'https:') {
        throw new SyncTransportError('POLICY_VIOLATION', 'S3CompatiblePolicy requires https://', {
          retryable: false
        })
      }
      if (isPrivateOrReservedIp(host) || host === 'localhost' || host.endsWith('.local')) {
        throw new SyncTransportError(
          'POLICY_VIOLATION',
          'S3CompatiblePolicy blocks private/loopback/link-local/reserved hosts',
          { retryable: false }
        )
      }
      return parsed
    }

    case 'AiProviderPolicy': {
      if (isWildcardBindAddress(host)) {
        throw new SyncTransportError('POLICY_VIOLATION', 'AiProviderPolicy forbids wildcard hosts', {
          retryable: false
        })
      }
      if (protocol === 'https:') {
        return parsed
      }
      if (protocol === 'http:' && isLoopbackIp(host)) {
        return parsed
      }
      throw new SyncTransportError(
        'POLICY_VIOLATION',
        'AiProviderPolicy requires https:// (plaintext http:// permitted only for loopback hosts)',
        { retryable: false }
      )
    }

    case 'LocalLanPolicy': {
      if (protocol !== 'http:' && protocol !== 'https:') {
        throw new SyncTransportError('POLICY_VIOLATION', 'LocalLanPolicy requires http:// or https://', {
          retryable: false
        })
      }
      const isAllowedLan = isRfc1918Ipv4(host) || (isUlaIpv6(host) && !isTailscaleIpv6(host))
      if (!isAllowedLan) {
        throw new SyncTransportError(
          'POLICY_VIOLATION',
          'LocalLanPolicy allows only RFC1918 IPv4 or non-Tailscale ULA IPv6 addresses',
          { retryable: false }
        )
      }
      return parsed
    }

    case 'TailscalePolicy': {
      if (protocol !== 'http:' && protocol !== 'https:') {
        throw new SyncTransportError('POLICY_VIOLATION', 'TailscalePolicy requires http:// or https://', {
          retryable: false
        })
      }
      if (options?.allowServeLoopback && host === '127.0.0.1') {
        return parsed
      }
      if (isTailscaleHostname(host)) {
        if (protocol !== 'https:') {
          throw new SyncTransportError(
            'POLICY_VIOLATION',
            'TailscalePolicy requires https:// for *.ts.net MagicDNS Serve endpoints',
            { retryable: false }
          )
        }
        return parsed
      }
      if (isTailscaleIpv4(host) || isTailscaleIpv6(host)) {
        return parsed
      }
      throw new SyncTransportError(
        'POLICY_VIOLATION',
        'TailscalePolicy allows only 100.64.0.0/10, fd7a:115c:a1e0::/48, or https://*.ts.net',
        { retryable: false }
      )
    }
  }
}

export interface ListenerBindValidationOptions {
  /** TailscalePolicy Mode A binds strictly to 127.0.0.1; Mode B binds strictly to a confirmed Tailscale interface IP. */
  mode?: 'serve_loopback' | 'direct_ip'
  /** Confirmed local interface IPs discovered from OS / tailscale status. */
  confirmedInterfaceIps?: readonly string[]
}

/**
 * Enforces listener bind redlines for SyncHttpServer.
 * NEVER permits `0.0.0.0`, `::`, link-local, or unconfirmed addresses.
 */
export function assertPolicyListenerBindAddress(
  policy: 'LocalLanPolicy' | 'TailscalePolicy',
  bindHost: string,
  options?: ListenerBindValidationOptions
): string {
  const clean = stripIpv6Brackets(bindHost.trim()).toLowerCase()
  if (isWildcardBindAddress(clean)) {
    throw new SyncTransportError(
      'POLICY_VIOLATION',
      `${policy} strictly forbids wildcard listener bind (${bindHost || '<empty>'})`,
      { retryable: false }
    )
  }
  if (isLinkLocalIp(clean)) {
    throw new SyncTransportError(
      'POLICY_VIOLATION',
      `${policy} forbids link-local listener bind`,
      { retryable: false }
    )
  }

  if (policy === 'LocalLanPolicy') {
    if (!isRfc1918Ipv4(clean) && !(isUlaIpv6(clean) && !isTailscaleIpv6(clean))) {
      throw new SyncTransportError(
        'POLICY_VIOLATION',
        'LocalLanPolicy listener must bind strictly to a local RFC1918/ULA interface IP',
        { retryable: false }
      )
    }
    if (options?.confirmedInterfaceIps && !options.confirmedInterfaceIps.includes(clean)) {
      throw new SyncTransportError(
        'POLICY_VIOLATION',
        'LocalLanPolicy bind IP is not present in confirmed local network interfaces',
        { retryable: false }
      )
    }
    return clean
  }

  // TailscalePolicy
  const mode = options?.mode ?? (clean === '127.0.0.1' ? 'serve_loopback' : 'direct_ip')
  if (mode === 'serve_loopback') {
    if (clean !== '127.0.0.1') {
      throw new SyncTransportError(
        'POLICY_VIOLATION',
        'TailscalePolicy Mode A (Serve) must bind strictly to 127.0.0.1',
        { retryable: false }
      )
    }
    return '127.0.0.1'
  }

  if (!isTailscaleIpv4(clean) && !isTailscaleIpv6(clean)) {
    throw new SyncTransportError(
      'POLICY_VIOLATION',
      'TailscalePolicy Mode B (Direct IP) must bind strictly to a Tailscale interface IP (100.64.0.0/10 or fd7a:115c:a1e0::/48)',
      { retryable: false }
    )
  }
  if (options?.confirmedInterfaceIps && !options.confirmedInterfaceIps.includes(clean)) {
    throw new SyncTransportError(
      'POLICY_VIOLATION',
      'TailscalePolicy Mode B bind IP is not in confirmed Tailscale interface IPs',
      { retryable: false }
    )
  }
  return clean
}

/**
 * Computes canonical WebDAV credential binding scope:
 * `(protocol, host, port, username, normalizedBasePath)` per docs/sync-protocol-v1.md §6.
 */
export function computeWebDavCredentialBindingKey(
  baseUrl: string,
  username: string
): string {
  const parsed = new URL(baseUrl)
  const protocol = parsed.protocol.toLowerCase()
  const host = stripIpv6Brackets(parsed.hostname).toLowerCase()
  const port = parsed.port || (protocol === 'https:' ? '443' : '80')
  const normalizedPath = `/${parsed.pathname.replace(/^\/+|\/+$/g, '')}`
  return `${protocol}//${host}:${port}|user=${username}|path=${normalizedPath}`
}

/**
 * Computes a deterministic fixed-length SHA-256 WebDAV deliveryScope token (`webdav:<64-hex>`)
 * so long or non-ASCII (e.g. Chinese) folder paths never exceed IPC schema limits (`max(512)`).
 */
export function computeWebDavDeliveryScope(credentialBindingKey: string): string {
  return (
    'webdav:' +
    crypto.createHash('sha256').update(credentialBindingKey, 'utf8').digest('hex')
  )
}

export type PolicyFetchFn = (input: string, init?: RequestInit) => Promise<Response>

/**
 * Wraps any Fetch function in a hard NetworkPolicy validator that blocks disallowed hosts,
 * URL-embedded credentials, and (for non-redirect policies) all 3xx redirects.
 */
export function createPolicyScopedFetch(
  policy: NetworkPolicyId,
  baseFetch: PolicyFetchFn = (input, init) => fetch(input, init),
  options?: PolicyValidationOptions
): PolicyFetchFn {
  const spec = NETWORK_POLICY_SPECS[policy]
  const timeoutMs = Math.max(
    250,
    Math.min(120_000, options?.defaultTimeoutMs ?? DEFAULT_POLICY_FETCH_TIMEOUT_MS)
  )
  return async (input: string, init?: RequestInit): Promise<Response> => {
    assertPolicyOutboundUrl(policy, input, options)
    const enforcedInit: RequestInit = {
      ...init,
      redirect: spec.allowRedirects ? (init?.redirect ?? 'follow') : 'manual',
      signal: init?.signal ?? AbortSignal.timeout(timeoutMs)
    }
    const response = await baseFetch(input, enforcedInit)
    if (!spec.allowRedirects && response.status >= 300 && response.status < 400) {
      // Google Drive Resumable Upload uses HTTP 308 Resume Incomplete (with Range, NO Location header)
      const isGdriveResumeIncomplete =
        policy === 'GoogleDrivePolicy' &&
        response.status === 308 &&
        !response.headers.get('location')
      if (!isGdriveResumeIncomplete) {
        throw new SyncTransportError(
          'REDIRECT_BLOCKED',
          `${policy} rejected HTTP ${response.status} redirect`,
          { httpStatus: response.status, retryable: false }
        )
      }
    }
    return response
  }
}
