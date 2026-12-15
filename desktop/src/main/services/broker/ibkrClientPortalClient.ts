// Official Interactive Brokers (IBKR) Client Portal Web API Local Gateway Client (v1.9.1).
// Strictly connects ONLY to local loopback `127.0.0.1` or `localhost` (fail-closed SSRF guard).
// Supports scoped self-signed TLS verification bypass strictly on the local loopback https.Agent
// (NEVER mutates process.env.NODE_TLS_REJECT_UNAUTHORIZED or global TLS settings!).

import http from 'node:http'
import https from 'node:https'
import { APP_USER_AGENT } from '../../appVersion'
import type {
  BrokerLiveAccountSummary,
  BrokerLiveOptionPosition,
  BrokerLiveOrderSide,
  BrokerLiveOrderStatus,
  BrokerLiveOrderTif,
  BrokerLiveOrderType,
  BrokerLivePosition,
  BrokerLiveQuote,
  BrokerLiveWorkingOrder,
  BrokerOrderIntentInput,
  BrokerOrderWhatIfPreview,
  CurrencyCode,
  IbkrGatewayTestResult,
  IbkrGatewayTickleResult,
  Market
} from '../../../shared/types/domain'
import { DEFAULT_IBKR_GATEWAY_BASE_URL } from '../../../shared/types/domain'
import {
  classifyOptionDteBucket,
  convertMinorToBaseMinor
} from '../../../shared/engine/brokerLiveAnalytics'
import {
  computeOptionDteDays,
  inferBrokerMarket,
  normalizeBrokerCurrency
} from '../../../shared/engine/brokerSyncParsers'
import { QTY_SCALE, currencyMinorFactor } from '../../../shared/engine/money'

const MAX_IBKR_GATEWAY_RESPONSE_BYTES = 10 * 1024 * 1024 // 10 MiB
const DEFAULT_IBKR_GATEWAY_TIMEOUT_MS = 12_000
const REDIRECT_STATUS_CODES = new Set([301, 302, 303, 307, 308])
const SAFE_IBKR_SEGMENT_PATTERN = /^[A-Za-z0-9._-]{1,64}$/

export type IbkrGatewayErrorCode =
  | 'SSRF_BLOCKED'
  | 'VALIDATION_ERROR'
  | 'BROKER_NOT_CONFIGURED'
  | 'BROKER_API_ERROR'

export class IbkrClientPortalError extends Error {
  public readonly code: IbkrGatewayErrorCode

  constructor(code: IbkrGatewayErrorCode, message: string, cause?: unknown) {
    super(message)
    this.name = 'IbkrClientPortalError'
    this.code = code
    if (cause !== undefined) {
      ;(this as { cause?: unknown }).cause = cause
    }
  }
}

export interface IbkrGatewayTransportRequest {
  url: string
  method: 'GET' | 'POST' | 'DELETE'
  headers: Record<string, string>
  body?: string
  allowSelfSignedLoopbackTls: boolean
  timeoutMs: number
  signal?: AbortSignal
}

export interface IbkrGatewayTransportResponse {
  status: number
  ok: boolean
  headers?: Record<string, string | undefined>
  text: string
}

export type IbkrGatewayTransportFn = (
  req: IbkrGatewayTransportRequest
) => Promise<IbkrGatewayTransportResponse>

export interface IbkrClientPortalClientOptions {
  baseUrl?: string
  allowSelfSignedLoopbackTls?: boolean
  timeoutMs?: number
  transportImpl?: IbkrGatewayTransportFn
  nowProvider?: () => Date
}

export interface IbkrOrderSubmissionReceipt {
  orderId: string
  status: string
  message: string
}

/**
 * Validates that an IBKR Client Portal Gateway URL strictly targets local loopback
 * (`127.0.0.1` or `localhost` ONLY) with zero embedded credentials, query strings, or fragments.
 */
export function validateIbkrGatewayBaseUrl(rawUrl: string): URL {
  const trimmed = rawUrl.trim()
  if (trimmed.length === 0) {
    throw new IbkrClientPortalError('SSRF_BLOCKED', 'IBKR Client Portal Gateway URL cannot be empty')
  }

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new IbkrClientPortalError('SSRF_BLOCKED', 'Invalid IBKR Client Portal Gateway URL')
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new IbkrClientPortalError(
      'SSRF_BLOCKED',
      `IBKR Client Portal Gateway URL must use https:// or http:// on loopback, got "${parsed.protocol}"`
    )
  }

  if (parsed.username !== '' || parsed.password !== '') {
    throw new IbkrClientPortalError(
      'SSRF_BLOCKED',
      'Embedded credentials in IBKR Client Portal Gateway URL are forbidden'
    )
  }

  if (parsed.search !== '' || parsed.hash !== '') {
    throw new IbkrClientPortalError(
      'SSRF_BLOCKED',
      'IBKR Client Portal Gateway base URL must not include query strings or fragments'
    )
  }

  const hostname = parsed.hostname.toLowerCase()
  if (hostname !== '127.0.0.1' && hostname !== 'localhost') {
    throw new IbkrClientPortalError(
      'SSRF_BLOCKED',
      `IBKR Client Portal Gateway host "${hostname}" blocked; strictly 127.0.0.1 or localhost loopback is permitted`
    )
  }

  if (parsed.port !== '') {
    const port = Number.parseInt(parsed.port, 10)
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new IbkrClientPortalError(
        'SSRF_BLOCKED',
        `IBKR Client Portal Gateway port "${parsed.port}" is invalid`
      )
    }
  }

  // Strip trailing slash from pathname
  parsed.pathname = parsed.pathname.replace(/\/+$/, '') || ''
  return parsed
}

function assertSafePathSegment(value: string, label: string): string {
  const trimmed = value.trim()
  if (!SAFE_IBKR_SEGMENT_PATTERN.test(trimmed)) {
    throw new IbkrClientPortalError(
      'VALIDATION_ERROR',
      `Invalid IBKR ${label}: contains forbidden characters or invalid length`
    )
  }
  return trimmed
}

function asRecord(val: unknown): Record<string, unknown> | null {
  return val && typeof val === 'object' && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : null
}

function toFiniteNumber(val: unknown): number | null {
  if (typeof val === 'number' && Number.isFinite(val)) return val
  if (typeof val === 'string') {
    const cleaned = val.replace(/[$,%\s,]/g, '').trim()
    if (!cleaned) return null
    const parsed = Number(cleaned)
    return Number.isFinite(parsed) ? parsed : null
  }
  if (val && typeof val === 'object') {
    const rec = val as Record<string, unknown>
    if ('amount' in rec) return toFiniteNumber(rec.amount)
    if ('value' in rec) return toFiniteNumber(rec.value)
  }
  return null
}

function toMinor(major: number, currency: CurrencyCode): number {
  if (!Number.isFinite(major)) return 0
  return Math.round(major * currencyMinorFactor(currency))
}

function mapIbkrOrderType(orderType: BrokerLiveOrderType): string {
  switch (orderType) {
    case 'MKT':
      return 'MKT'
    case 'LMT':
      return 'LMT'
    case 'STP':
      return 'STP'
    case 'STP_LMT':
      return 'STP_LIMIT'
  }
}

function normalizeIbkrOrderStatus(raw: string | undefined): BrokerLiveOrderStatus {
  const upper = (raw ?? '').trim().toUpperCase()
  if (upper.includes('CANCEL')) return 'CANCELLED'
  if (upper.includes('REJECT') || upper.includes('INACTIVE')) return 'REJECTED'
  if (upper === 'FILLED') return 'FILLED'
  if (upper.includes('PARTIAL')) return 'PARTIALLY_FILLED'
  if (upper.includes('PRESUBMIT')) return 'PRESUBMITTED'
  if (upper.includes('PENDING')) return 'PENDING_SUBMIT'
  return 'WORKING'
}

function normalizeIbkrOrderType(raw: string | undefined): BrokerLiveOrderType {
  const upper = (raw ?? '').trim().toUpperCase()
  if (upper === 'MKT' || upper === 'MARKET') return 'MKT'
  if (upper === 'STP' || upper === 'STOP') return 'STP'
  if (upper === 'STP_LIMIT' || upper === 'STP LMT' || upper === 'STOP_LIMIT') return 'STP_LMT'
  return 'LMT'
}

function normalizeIbkrTif(raw: string | undefined): BrokerLiveOrderTif {
  const upper = (raw ?? '').trim().toUpperCase()
  if (upper === 'GTC') return 'GTC'
  if (upper === 'IOC') return 'IOC'
  return 'DAY'
}

/**
 * Default Node http/https loopback transport.
 * Uses a request-scoped `https.Agent({ rejectUnauthorized: !allowSelfSignedLoopbackTls })`
 * ONLY AFTER strict `validateIbkrGatewayBaseUrl` confirms `127.0.0.1` or `localhost`.
 * Never follows redirects (any 3xx throws `SSRF_BLOCKED`).
 */
export async function defaultIbkrLoopbackTransport(
  req: IbkrGatewayTransportRequest
): Promise<IbkrGatewayTransportResponse> {
  const parsed = validateIbkrGatewayBaseUrl(req.url.split('/v1/api')[0] || req.url)
  const fullUrl = new URL(req.url)
  const hostname = fullUrl.hostname.toLowerCase()
  if (hostname !== '127.0.0.1' && hostname !== 'localhost') {
    throw new IbkrClientPortalError(
      'SSRF_BLOCKED',
      `Refused IBKR Client Portal request to non-loopback host "${hostname}"`
    )
  }
  if (fullUrl.username !== '' || fullUrl.password !== '') {
    throw new IbkrClientPortalError(
      'SSRF_BLOCKED',
      'Refused IBKR Client Portal request with embedded credentials'
    )
  }
  void parsed

  const isHttps = fullUrl.protocol === 'https:'
  const scopedAgent = isHttps
    ? new https.Agent({
        rejectUnauthorized: !req.allowSelfSignedLoopbackTls,
        keepAlive: false
      })
    : undefined

  return new Promise<IbkrGatewayTransportResponse>((resolve, reject) => {
    let settled = false
    const finish = (err: Error | null, value?: IbkrGatewayTransportResponse) => {
      if (settled) return
      settled = true
      if (scopedAgent) {
        try {
          scopedAgent.destroy()
        } catch {
          // ignore
        }
      }
      if (err) reject(err)
      else resolve(value!)
    }

    const requestOptions: https.RequestOptions = {
      protocol: fullUrl.protocol,
      hostname: fullUrl.hostname,
      port: fullUrl.port || (isHttps ? 443 : 80),
      path: `${fullUrl.pathname}${fullUrl.search}`,
      method: req.method,
      headers: {
        'User-Agent': APP_USER_AGENT,
        ...(req.body !== undefined
          ? { 'Content-Length': String(Buffer.byteLength(req.body, 'utf-8')) }
          : {}),
        ...req.headers
      },
      timeout: req.timeoutMs,
      ...(scopedAgent ? { agent: scopedAgent } : {})
    }

    const clientReq = (isHttps ? https : http).request(requestOptions, (res) => {
      const status = res.statusCode ?? 0
      if (REDIRECT_STATUS_CODES.has(status)) {
        res.resume()
        finish(
          new IbkrClientPortalError(
            'SSRF_BLOCKED',
            `Blocked HTTP ${status} redirect from IBKR Client Portal Gateway`
          )
        )
        return
      }

      const chunks: Buffer[] = []
      let totalBytes = 0
      res.on('data', (chunk: Buffer | string) => {
        const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf-8') : chunk
        totalBytes += buf.length
        if (totalBytes > MAX_IBKR_GATEWAY_RESPONSE_BYTES) {
          clientReq.destroy()
          finish(
            new IbkrClientPortalError(
              'BROKER_API_ERROR',
              `IBKR Client Portal response exceeded ${MAX_IBKR_GATEWAY_RESPONSE_BYTES} bytes`
            )
          )
          return
        }
        chunks.push(buf)
      })
      res.on('end', () => {
        const headers: Record<string, string | undefined> = {}
        for (const [k, v] of Object.entries(res.headers)) {
          headers[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : v
        }
        finish(null, {
          status,
          ok: status >= 200 && status < 300,
          headers,
          text: Buffer.concat(chunks).toString('utf-8')
        })
      })
      res.on('error', (err) => {
        finish(
          new IbkrClientPortalError(
            'BROKER_API_ERROR',
            `IBKR Client Portal response stream failed: ${err.message}`,
            err
          )
        )
      })
    })

    const onAbort = () => {
      clientReq.destroy()
      finish(new IbkrClientPortalError('BROKER_API_ERROR', 'IBKR Client Portal request aborted'))
    }
    if (req.signal) {
      if (req.signal.aborted) {
        onAbort()
        return
      }
      req.signal.addEventListener('abort', onAbort, { once: true })
    }

    clientReq.on('timeout', () => {
      clientReq.destroy()
      finish(
        new IbkrClientPortalError(
          'BROKER_API_ERROR',
          `IBKR Client Portal request timed out after ${req.timeoutMs}ms`
        )
      )
    })

    clientReq.on('error', (err) => {
      finish(
        new IbkrClientPortalError(
          'BROKER_API_ERROR',
          `IBKR Client Portal connection failed: ${err.message}`,
          err
        )
      )
    })

    if (req.body !== undefined) {
      clientReq.write(req.body)
    }
    clientReq.end()
  })
}

export class IbkrClientPortalClient {
  private baseUrl: string
  private allowSelfSignedLoopbackTls: boolean
  private readonly timeoutMs: number
  private readonly transportImpl: IbkrGatewayTransportFn
  private readonly nowProvider: () => Date
  private readonly activeControllers = new Set<AbortController>()
  private readonly conidCache = new Map<string, string>()

  constructor(options?: IbkrClientPortalClientOptions) {
    const validated = validateIbkrGatewayBaseUrl(options?.baseUrl ?? DEFAULT_IBKR_GATEWAY_BASE_URL)
    const cleanBasePath = validated.pathname.replace(/\/+$/, '')
    this.baseUrl = `${validated.protocol}//${validated.host}${cleanBasePath}`
    this.allowSelfSignedLoopbackTls = options?.allowSelfSignedLoopbackTls ?? true
    this.timeoutMs = options?.timeoutMs ?? DEFAULT_IBKR_GATEWAY_TIMEOUT_MS
    this.transportImpl = options?.transportImpl ?? defaultIbkrLoopbackTransport
    this.nowProvider = options?.nowProvider ?? (() => new Date())
  }

  public configure(opts: { baseUrl?: string; allowSelfSignedLoopbackTls?: boolean }): void {
    if (opts.baseUrl !== undefined) {
      const validated = validateIbkrGatewayBaseUrl(opts.baseUrl)
      const cleanBasePath = validated.pathname.replace(/\/+$/, '')
      this.baseUrl = `${validated.protocol}//${validated.host}${cleanBasePath}`
      this.conidCache.clear()
    }
    if (opts.allowSelfSignedLoopbackTls !== undefined) {
      this.allowSelfSignedLoopbackTls = Boolean(opts.allowSelfSignedLoopbackTls)
    }
  }

  public getBaseUrl(): string {
    return this.baseUrl
  }

  public abortAllInFlight(): void {
    for (const ctrl of [...this.activeControllers]) {
      ctrl.abort()
    }
    this.activeControllers.clear()
  }

  private async requestJson<T = unknown>(
    apiPath: string,
    init: {
      method: 'GET' | 'POST' | 'DELETE'
      body?: unknown
      query?: Record<string, string>
    }
  ): Promise<{ status: number; ok: boolean; data: T; rawText: string }> {
    const validatedBase = validateIbkrGatewayBaseUrl(this.baseUrl)
    const cleanBasePath = validatedBase.pathname.replace(/\/+$/, '')
    const normalizedPath = apiPath.startsWith('/') ? apiPath : `/${apiPath}`
    const fullUrl = new URL(
      `${validatedBase.protocol}//${validatedBase.host}${cleanBasePath}${normalizedPath}`
    )
    if (init.query) {
      for (const [k, v] of Object.entries(init.query)) {
        fullUrl.searchParams.set(k, v)
      }
    }

    // Double-check final URL host before dispatch
    const finalHost = fullUrl.hostname.toLowerCase()
    if (finalHost !== '127.0.0.1' && finalHost !== 'localhost') {
      throw new IbkrClientPortalError(
        'SSRF_BLOCKED',
        `IBKR Client Portal target host "${finalHost}" rejected; strictly loopback only`
      )
    }

    const controller = new AbortController()
    this.activeControllers.add(controller)
    const bodyString = init.body !== undefined ? JSON.stringify(init.body) : undefined

    try {
      const res = await this.transportImpl({
        url: fullUrl.toString(),
        method: init.method,
        headers: {
          Accept: 'application/json',
          ...(bodyString !== undefined ? { 'Content-Type': 'application/json' } : {})
        },
        body: bodyString,
        allowSelfSignedLoopbackTls: this.allowSelfSignedLoopbackTls,
        timeoutMs: this.timeoutMs,
        signal: controller.signal
      })

      if (REDIRECT_STATUS_CODES.has(res.status)) {
        throw new IbkrClientPortalError(
          'SSRF_BLOCKED',
          `Blocked HTTP ${res.status} redirect from IBKR Client Portal Gateway`
        )
      }

      let parsed: unknown = null
      if (res.text.trim().length > 0) {
        try {
          parsed = JSON.parse(res.text)
        } catch {
          parsed = { raw: res.text.slice(0, 500) }
        }
      }
      return { status: res.status, ok: res.ok, data: parsed as T, rawText: res.text }
    } finally {
      this.activeControllers.delete(controller)
    }
  }

  public async checkAuthStatus(): Promise<IbkrGatewayTestResult> {
    const startedMs = this.nowProvider().getTime()
    try {
      const res = await this.requestJson<Record<string, unknown>>('/v1/api/iserver/auth/status', {
        method: 'POST',
        body: {}
      })
      const checkedAt = this.nowProvider().toISOString()
      const latencyMs = Math.max(0, this.nowProvider().getTime() - startedMs)
      if (!res.ok) {
        return {
          reachable: true,
          authenticated: false,
          competing: false,
          connected: false,
          baseUrl: this.baseUrl,
          serverName: null,
          serverVersion: null,
          accounts: [],
          checkedAt,
          latencyMs,
          message: `IBKR Client Portal Gateway responded HTTP ${res.status}`
        }
      }
      const data = asRecord(res.data) ?? {}
      const authenticated = data.authenticated === true
      const competing = data.competing === true
      const connected = data.connected === true
      const serverInfo = asRecord(data.serverInfo)
      let accounts: string[] = []
      if (authenticated) {
        try {
          accounts = await this.listAccounts()
        } catch {
          accounts = []
        }
      }
      return {
        reachable: true,
        authenticated,
        competing,
        connected,
        baseUrl: this.baseUrl,
        serverName: typeof serverInfo?.serverName === 'string' ? serverInfo.serverName : null,
        serverVersion:
          typeof serverInfo?.serverVersion === 'string' ? serverInfo.serverVersion : null,
        accounts,
        checkedAt,
        latencyMs,
        message: authenticated
          ? `Connected to IBKR Client Portal Gateway (${accounts.length} account(s))`
          : 'Gateway reachable; please sign in via local Client Portal browser window'
      }
    } catch (err) {
      if (err instanceof IbkrClientPortalError && err.code === 'SSRF_BLOCKED') {
        throw err
      }
      const checkedAt = this.nowProvider().toISOString()
      const latencyMs = Math.max(0, this.nowProvider().getTime() - startedMs)
      return {
        reachable: false,
        authenticated: false,
        competing: false,
        connected: false,
        baseUrl: this.baseUrl,
        serverName: null,
        serverVersion: null,
        accounts: [],
        checkedAt,
        latencyMs,
        message: err instanceof Error ? err.message : 'Unable to reach local IBKR Gateway'
      }
    }
  }

  public async tickle(): Promise<IbkrGatewayTickleResult> {
    const res = await this.requestJson<Record<string, unknown>>('/v1/api/tickle', {
      method: 'POST',
      body: {}
    })
    const tickledAt = this.nowProvider().toISOString()
    if (!res.ok) {
      throw new IbkrClientPortalError(
        'BROKER_API_ERROR',
        `IBKR Client Portal tickle failed with HTTP ${res.status}`
      )
    }
    const data = asRecord(res.data) ?? {}
    const iserver = asRecord(data.iserver)
    const authStatus = asRecord(iserver?.authStatus)
    const authenticated = authStatus?.authenticated === true
    const connected = authStatus?.connected === true
    const competing = authStatus?.competing === true
    const sessionIdPresent = typeof data.session === 'string' && data.session.trim().length > 0
    return {
      ok: authenticated || sessionIdPresent,
      sessionIdPresent,
      authenticated,
      connected,
      competing,
      tickledAt,
      message: authenticated
        ? 'IBKR Client Portal session keep-alive succeeded'
        : 'IBKR Client Portal tickle returned unauthenticated session'
    }
  }

  public async listAccounts(): Promise<string[]> {
    const res = await this.requestJson<unknown>('/v1/api/portfolio/accounts', { method: 'GET' })
    if (!res.ok) {
      throw new IbkrClientPortalError(
        'BROKER_API_ERROR',
        `IBKR Client Portal portfolio/accounts failed with HTTP ${res.status}`
      )
    }
    const items = Array.isArray(res.data) ? res.data : []
    const accountIds: string[] = []
    for (const item of items) {
      const rec = asRecord(item)
      const id =
        (typeof rec?.accountId === 'string' && rec.accountId.trim()) ||
        (typeof rec?.id === 'string' && rec.id.trim()) ||
        ''
      if (id && SAFE_IBKR_SEGMENT_PATTERN.test(id)) {
        accountIds.push(id)
      }
    }
    if (accountIds.length > 0) return accountIds

    // Fallback to /v1/api/iserver/accounts
    const fallback = await this.requestJson<Record<string, unknown>>('/v1/api/iserver/accounts', {
      method: 'GET'
    })
    if (fallback.ok) {
      const rec = asRecord(fallback.data)
      if (Array.isArray(rec?.accounts)) {
        for (const a of rec.accounts) {
          if (typeof a === 'string' && SAFE_IBKR_SEGMENT_PATTERN.test(a.trim())) {
            accountIds.push(a.trim())
          }
        }
      }
    }
    return accountIds
  }

  public async getAccountSummary(accountId: string): Promise<BrokerLiveAccountSummary> {
    const safeAcct = assertSafePathSegment(accountId, 'accountId')
    const [summaryRes, ledgerRes] = await Promise.all([
      this.requestJson<Record<string, unknown>>(`/v1/api/portfolio/${safeAcct}/summary`, {
        method: 'GET'
      }),
      this.requestJson<Record<string, unknown>>(`/v1/api/portfolio/${safeAcct}/ledger`, {
        method: 'GET'
      }).catch(() => ({ status: 0, ok: false, data: {}, rawText: '' }))
    ])

    if (!summaryRes.ok) {
      throw new IbkrClientPortalError(
        'BROKER_API_ERROR',
        `IBKR Client Portal summary failed for ${safeAcct} with HTTP ${summaryRes.status}`
      )
    }

    const summary = asRecord(summaryRes.data) ?? {}
    const ledger = asRecord(ledgerRes.data) ?? {}
    const baseLedger = asRecord(ledger.BASE) ?? asRecord(ledger.USD) ?? {}

    const rawCurrency =
      (typeof asRecord(summary.netliquidation)?.currency === 'string'
        ? (asRecord(summary.netliquidation)!.currency as string)
        : null) ??
      (typeof baseLedger.currency === 'string' ? baseLedger.currency : null) ??
      'USD'
    const currency: CurrencyCode = normalizeBrokerCurrency(rawCurrency, 'USD') ?? 'USD'

    const netLiq = toFiniteNumber(summary.netliquidation) ?? toFiniteNumber(baseLedger.netliquidationvalue) ?? 0
    const cash =
      toFiniteNumber(summary.totalcashvalue) ?? toFiniteNumber(baseLedger.cashbalance) ?? 0
    const buyingPower = toFiniteNumber(summary.buyingpower) ?? cash
    const equityWithLoan = toFiniteNumber(summary.equitywithloanvalue) ?? netLiq
    const maintMargin = toFiniteNumber(summary.maintmarginreq) ?? 0
    const initMargin = toFiniteNumber(summary.initmarginreq) ?? maintMargin
    const excessLiq = toFiniteNumber(summary.excessliquidity) ?? Math.max(0, equityWithLoan - maintMargin)
    const unrealizedPnl = toFiniteNumber(baseLedger.unrealizedpnl) ?? 0
    const realizedPnl = toFiniteNumber(baseLedger.realizedpnl) ?? 0
    const marginUtilizationPct =
      netLiq > 0 ? Math.round((maintMargin / netLiq) * 10_000) / 100 : 0

    return {
      provider: 'ibkr',
      accountId: safeAcct,
      accountAlias: `IBKR ${safeAcct}`,
      accountType:
        typeof asRecord(summary.accounttype)?.value === 'string'
          ? String(asRecord(summary.accounttype)!.value)
          : 'MARGIN',
      currency,
      netLiquidationMinor: toMinor(netLiq, currency),
      cashBalanceMinor: toMinor(cash, currency),
      buyingPowerMinor: toMinor(buyingPower, currency),
      equityWithLoanMinor: toMinor(equityWithLoan, currency),
      maintenanceMarginMinor: toMinor(maintMargin, currency),
      initialMarginMinor: toMinor(initMargin, currency),
      excessLiquidityMinor: toMinor(excessLiq, currency),
      unrealizedPnlMinor: toMinor(unrealizedPnl, currency),
      realizedPnlMinor: toMinor(realizedPnl, currency),
      marginUtilizationPct,
      updatedAt: this.nowProvider().toISOString()
    }
  }

  public async getLivePositions(
    accountId: string,
    options?: {
      baseCurrency?: CurrencyCode
      fxRatesToBase?: Readonly<Record<string, number>>
    }
  ): Promise<{
    positions: BrokerLivePosition[]
    optionPositions: BrokerLiveOptionPosition[]
  }> {
    const safeAcct = assertSafePathSegment(accountId, 'accountId')
    const baseCurrency = options?.baseCurrency ?? 'USD'
    const fxRatesToBase = options?.fxRatesToBase ?? { USD: 1 }
    const now = this.nowProvider()

    const positions: BrokerLivePosition[] = []
    const optionPositions: BrokerLiveOptionPosition[] = []

    // Paginate up to 10 pages (IBKR uses 0-indexed pageId until empty array)
    for (let page = 0; page < 10; page += 1) {
      const res = await this.requestJson<unknown>(
        `/v1/api/portfolio/${safeAcct}/positions/${page}`,
        { method: 'GET' }
      )
      if (!res.ok) {
        if (page === 0) {
          throw new IbkrClientPortalError(
            'BROKER_API_ERROR',
            `IBKR Client Portal positions failed for ${safeAcct} with HTTP ${res.status}`
          )
        }
        break
      }
      const rows = Array.isArray(res.data) ? res.data : []
      if (rows.length === 0) break

      for (const rawRow of rows) {
        const row = asRecord(rawRow)
        if (!row) continue
        const qty = toFiniteNumber(row.position) ?? 0
        if (qty === 0) continue

        const assetClassRaw = String(row.assetClass ?? row.secType ?? 'STK').toUpperCase()
        const currency: CurrencyCode =
          normalizeBrokerCurrency(String(row.currency ?? 'USD'), 'USD') ?? 'USD'
        const mktPrice = toFiniteNumber(row.mktPrice) ?? 0
        const mktValue = toFiniteNumber(row.mktValue) ?? qty * mktPrice
        const avgCost = toFiniteNumber(row.avgCost) ?? toFiniteNumber(row.avgPrice) ?? 0
        const unrealizedPnl = toFiniteNumber(row.unrealizedPnl) ?? 0
        const conid = row.conid !== undefined && row.conid !== null ? String(row.conid) : null
        const symbol = String(row.ticker ?? row.contractDesc ?? '').trim().toUpperCase()
        if (!symbol) continue

        if (conid) {
          this.conidCache.set(symbol, conid)
        }

        const mvMinor = toMinor(mktValue, currency)
        const mvBaseMinor = convertMinorToBaseMinor(mvMinor, currency, baseCurrency, fxRatesToBase)
        const pnlMinor = toMinor(unrealizedPnl, currency)
        const pnlBaseMinor = convertMinorToBaseMinor(pnlMinor, currency, baseCurrency, fxRatesToBase)

        if (assetClassRaw === 'OPT' || assetClassRaw === 'FOP') {
          const putCallRaw = String(row.putOrCall ?? '').toUpperCase()
          const putCall: 'CALL' | 'PUT' = putCallRaw === 'P' || putCallRaw === 'PUT' ? 'PUT' : 'CALL'
          const strike = toFiniteNumber(row.strike) ?? 0
          const rawExpiry = String(row.expiry ?? '').replace(/[^0-9-]/g, '')
          const expirationDate =
            rawExpiry.length === 8
              ? `${rawExpiry.slice(0, 4)}-${rawExpiry.slice(4, 6)}-${rawExpiry.slice(6, 8)}`
              : rawExpiry || now.toISOString().slice(0, 10)
          const dteDays = Math.max(0, computeOptionDteDays(expirationDate, now) ?? 0)
          const underlyingSymbol = String(row.undSym ?? symbol.split(' ')[0] ?? symbol)
            .trim()
            .toUpperCase()
          const costBasisMinor = toMinor(Math.abs(qty) * avgCost, currency)

          optionPositions.push({
            id: `ibkr:${safeAcct}:opt:${conid ?? symbol}`,
            provider: 'ibkr',
            accountId: safeAcct,
            brokerSymbol: String(row.contractDesc ?? symbol),
            underlyingSymbol,
            putCall,
            side: qty < 0 ? 'SHORT' : 'LONG',
            strike,
            strikeMinor: toMinor(strike, currency),
            expirationDate,
            dteDays,
            dteBucket: classifyOptionDteBucket(dteDays),
            contracts: Math.abs(qty),
            currency,
            marketPrice: mktPrice,
            marketValueMinor: mvMinor,
            marketValueBaseMinor: mvBaseMinor,
            costBasisMinor,
            unrealizedPnlMinor: pnlMinor,
            unrealizedPnlBaseMinor: pnlBaseMinor,
            delta: toFiniteNumber(row.delta),
            gamma: toFiniteNumber(row.gamma),
            theta: toFiniteNumber(row.theta),
            vega: toFiniteNumber(row.vega),
            impliedVolatility: toFiniteNumber(row.impliedVol)
          })
          continue
        }

        const market: Market = inferBrokerMarket({
          symbol,
          listingExchange: typeof row.listingExchange === 'string' ? row.listingExchange : null,
          currency,
          assetCategory: assetClassRaw,
          description: typeof row.name === 'string' ? row.name : null
        })
        const costBasisMajor = Math.abs(qty) * avgCost
        const costBasisMinor = toMinor(costBasisMajor, currency)
        const costBasisBaseMinor = convertMinorToBaseMinor(
          costBasisMinor,
          currency,
          baseCurrency,
          fxRatesToBase
        )
        const unrealizedPnlPct =
          costBasisMinor > 0 ? Math.round((pnlMinor / costBasisMinor) * 10_000) / 100 : 0

        const isEtf =
          assetClassRaw === 'ETF' ||
          String(row.group ?? '').toUpperCase().includes('ETF') ||
          String(row.sector ?? '').toUpperCase().includes('ETF')
        const mappedAssetClass = isEtf
          ? 'etf'
          : market === 'HK'
            ? 'equity_hk'
            : market === 'CN_A'
              ? 'equity_cn'
              : market === 'US'
                ? 'equity_us'
                : 'equity_global'

        positions.push({
          id: `ibkr:${safeAcct}:${symbol}`,
          provider: 'ibkr',
          accountId: safeAcct,
          symbol,
          conid,
          name: String(row.name ?? row.fullName ?? row.contractDesc ?? symbol),
          market,
          assetClass: mappedAssetClass,
          sector: String(row.sector ?? row.group ?? (isEtf ? 'Broad Market ETF' : 'Equity')),
          currency,
          quantity: qty,
          quantityScaled: Math.round(qty * QTY_SCALE),
          avgCostPrice: avgCost,
          marketPrice: mktPrice,
          marketValueMinor: mvMinor,
          marketValueBaseMinor: mvBaseMinor,
          costBasisMinor,
          costBasisBaseMinor,
          unrealizedPnlMinor: pnlMinor,
          unrealizedPnlBaseMinor: pnlBaseMinor,
          unrealizedPnlPct,
          dayPnlMinor: null,
          weightPct: 0,
          isOption: false
        })
      }

      if (rows.length < 30) break
    }

    return { positions, optionPositions }
  }

  public async getLiveOrders(): Promise<BrokerLiveWorkingOrder[]> {
    const res = await this.requestJson<Record<string, unknown>>('/v1/api/iserver/account/orders', {
      method: 'GET'
    })
    if (!res.ok) {
      throw new IbkrClientPortalError(
        'BROKER_API_ERROR',
        `IBKR Client Portal orders fetch failed with HTTP ${res.status}`
      )
    }
    const root = asRecord(res.data)
    const rawOrders = Array.isArray(root?.orders)
      ? root!.orders
      : Array.isArray(res.data)
        ? (res.data as unknown[])
        : []
    const nowIso = this.nowProvider().toISOString()

    const out: BrokerLiveWorkingOrder[] = []
    for (const item of rawOrders) {
      const row = asRecord(item)
      if (!row) continue
      const orderId = String(row.orderId ?? row.id ?? '').trim()
      const symbol = String(row.ticker ?? row.symbol ?? '').trim().toUpperCase()
      if (!orderId || !symbol) continue
      const sideRaw = String(row.side ?? 'BUY').toUpperCase()
      const side: BrokerLiveOrderSide = sideRaw === 'SELL' ? 'SELL' : 'BUY'
      const totalSize = toFiniteNumber(row.totalSize) ?? toFiniteNumber(row.remainingQuantity) ?? 0
      const filled = toFiniteNumber(row.filledQuantity) ?? 0
      const remaining =
        toFiniteNumber(row.remainingQuantity) ?? Math.max(0, totalSize - filled)
      const currency = normalizeBrokerCurrency(String(row.currency ?? 'USD'), 'USD') ?? 'USD'
      out.push({
        orderId,
        provider: 'ibkr',
        accountId: String(row.acct ?? row.account ?? ''),
        symbol,
        conid: row.conid !== undefined && row.conid !== null ? String(row.conid) : null,
        side,
        orderType: normalizeIbkrOrderType(
          typeof row.orderType === 'string' ? row.orderType : undefined
        ),
        tif: normalizeIbkrTif(typeof row.timeInForce === 'string' ? row.timeInForce : undefined),
        quantity: totalSize,
        filledQuantity: filled,
        remainingQuantity: remaining,
        limitPrice: toFiniteNumber(row.price),
        stopPrice: toFiniteNumber(row.auxPrice),
        currency,
        status: normalizeIbkrOrderStatus(typeof row.status === 'string' ? row.status : undefined),
        submittedAt: typeof row.lastExecutionTime === 'string' ? row.lastExecutionTime : nowIso,
        updatedAt: nowIso,
        description: typeof row.orderDesc === 'string' ? row.orderDesc : undefined
      })
    }
    return out
  }

  public async resolveConid(symbol: string): Promise<string | null> {
    const clean = symbol.trim().toUpperCase()
    if (!clean) return null
    const cached = this.conidCache.get(clean)
    if (cached) return cached

    const res = await this.requestJson<unknown>('/v1/api/iserver/secdef/search', {
      method: 'GET',
      query: { symbol: clean }
    })
    if (!res.ok || !Array.isArray(res.data)) return null
    for (const item of res.data) {
      const rec = asRecord(item)
      if (!rec || rec.conid === undefined || rec.conid === null) continue
      const conid = String(rec.conid)
      this.conidCache.set(clean, conid)
      return conid
    }
    return null
  }

  public async getLiveQuote(symbols: string[]): Promise<BrokerLiveQuote[]> {
    const cleaned = symbols.map((s) => s.trim().toUpperCase()).filter(Boolean)
    if (cleaned.length === 0) return []

    const symbolToConid = new Map<string, string>()
    const conidToSymbol = new Map<string, string>()
    for (const sym of cleaned) {
      const conid = /^\d+$/.test(sym) ? sym : await this.resolveConid(sym)
      if (conid) {
        symbolToConid.set(sym, conid)
        conidToSymbol.set(conid, sym)
      }
    }

    const conids = Array.from(symbolToConid.values())
    if (conids.length === 0) return []

    const res = await this.requestJson<unknown>('/v1/api/iserver/marketdata/snapshot', {
      method: 'GET',
      query: {
        conids: conids.join(','),
        fields: '31,84,86,82,83,87,70,71,7295'
      }
    })
    if (!res.ok) {
      throw new IbkrClientPortalError(
        'BROKER_API_ERROR',
        `IBKR Client Portal marketdata snapshot failed with HTTP ${res.status}`
      )
    }

    const rows = Array.isArray(res.data) ? res.data : []
    const quotedAt = this.nowProvider().toISOString()
    const quotes: BrokerLiveQuote[] = []

    for (const raw of rows) {
      const rec = asRecord(raw)
      if (!rec) continue
      const conid = rec.conid !== undefined && rec.conid !== null ? String(rec.conid) : ''
      const symbol = conidToSymbol.get(conid) ?? String(rec['55'] ?? conid).toUpperCase()
      const lastRaw = typeof rec['31'] === 'string' ? rec['31'] : rec['31']
      const delayed = typeof lastRaw === 'string' && lastRaw.startsWith('C')
      const cleanedLast =
        typeof lastRaw === 'string' ? lastRaw.replace(/^[A-Za-z]+/, '') : lastRaw
      quotes.push({
        provider: 'ibkr',
        symbol,
        conid: conid || null,
        currency: 'USD',
        lastPrice: toFiniteNumber(cleanedLast),
        bidPrice: toFiniteNumber(rec['84']),
        askPrice: toFiniteNumber(rec['86']),
        change: toFiniteNumber(rec['82']),
        changePct: toFiniteNumber(rec['83']),
        volume: toFiniteNumber(rec['87']),
        high: toFiniteNumber(rec['70']),
        low: toFiniteNumber(rec['71']),
        close: toFiniteNumber(rec['7295']),
        quotedAt,
        delayed
      })
    }
    return quotes
  }

  public async previewOrder(
    accountId: string,
    intent: BrokerOrderIntentInput
  ): Promise<BrokerOrderWhatIfPreview> {
    const safeAcct = assertSafePathSegment(accountId, 'accountId')
    const symbol = intent.symbol.trim().toUpperCase()
    const conid = intent.conid ?? (await this.resolveConid(symbol))
    if (!conid) {
      throw new IbkrClientPortalError(
        'VALIDATION_ERROR',
        `Unable to resolve IBKR contract ID (conid) for symbol "${symbol}"`
      )
    }
    const side: BrokerLiveOrderSide =
      intent.side ?? (intent.action === 'SELL' ? 'SELL' : 'BUY')
    const orderType: BrokerLiveOrderType = intent.orderType ?? 'LMT'
    const tif: BrokerLiveOrderTif = intent.tif ?? 'DAY'
    const quantity = intent.quantity ?? 0
    const currency: CurrencyCode = intent.currency ?? 'USD'

    const orderBody = {
      orders: [
        {
          acctId: safeAcct,
          conid: Number.parseInt(conid, 10) || conid,
          orderType: mapIbkrOrderType(orderType),
          side,
          tif,
          quantity,
          ...(intent.limitPrice !== undefined && intent.limitPrice !== null
            ? { price: intent.limitPrice }
            : {}),
          ...(intent.stopPrice !== undefined && intent.stopPrice !== null
            ? { auxPrice: intent.stopPrice }
            : {})
        }
      ]
    }

    const res = await this.requestJson<Record<string, unknown>>(
      `/v1/api/iserver/account/${safeAcct}/orders/whatif`,
      {
        method: 'POST',
        body: orderBody
      }
    )
    if (!res.ok) {
      throw new IbkrClientPortalError(
        'BROKER_API_ERROR',
        `IBKR What-If order preview failed with HTTP ${res.status}`
      )
    }

    const data = asRecord(res.data) ?? {}
    const amountRec = asRecord(data.amount) ?? {}
    const equityRec = asRecord(data.equity) ?? {}
    const initMarginRec = asRecord(data.initial) ?? {}

    const estimatedAmountMajor =
      toFiniteNumber(amountRec.amount) ??
      quantity * (intent.limitPrice ?? intent.stopPrice ?? 0)
    const commissionMajor = toFiniteNumber(amountRec.commission) ?? 1.0
    const totalMajor =
      toFiniteNumber(amountRec.total) ?? estimatedAmountMajor + commissionMajor
    const marginChangeMajor = toFiniteNumber(initMarginRec.change)
    const equityChangeMajor = toFiniteNumber(equityRec.change)
    const warnings: string[] = []
    if (typeof data.warning === 'string' && data.warning.trim()) {
      warnings.push(data.warning.trim())
    }
    if (typeof data.error === 'string' && data.error.trim()) {
      warnings.push(data.error.trim())
    }

    const estimatedPrice =
      quantity > 0 && estimatedAmountMajor > 0
        ? Math.round((estimatedAmountMajor / quantity) * 10_000) / 10_000
        : intent.limitPrice ?? intent.stopPrice ?? 0

    return {
      provider: 'ibkr',
      accountId: safeAcct,
      action: intent.action,
      symbol,
      side,
      quantity,
      orderType,
      limitPrice: intent.limitPrice ?? null,
      stopPrice: intent.stopPrice ?? null,
      tif,
      currency,
      estimatedPrice,
      estimatedAmountMinor: toMinor(estimatedAmountMajor, currency),
      estimatedCommissionMinor: toMinor(commissionMajor, currency),
      estimatedTotalCostMinor: toMinor(totalMajor, currency),
      marginImpactMinor:
        marginChangeMajor !== null ? toMinor(marginChangeMajor, currency) : null,
      equityWithLoanChangeMinor:
        equityChangeMajor !== null ? toMinor(equityChangeMajor, currency) : null,
      buyingPowerAfterMinor: null,
      currentPositionWeightPct: 0,
      postTradePositionWeightPct: 0,
      weightDeltaPct: 0,
      warnings,
      previewedAt: this.nowProvider().toISOString(),
      mode: 'real',
      source: 'ibkr_whatif'
    }
  }

  public async placeOrder(
    accountId: string,
    intent: BrokerOrderIntentInput
  ): Promise<IbkrOrderSubmissionReceipt> {
    const safeAcct = assertSafePathSegment(accountId, 'accountId')
    const symbol = intent.symbol.trim().toUpperCase()
    const conid = intent.conid ?? (await this.resolveConid(symbol))
    if (!conid) {
      throw new IbkrClientPortalError(
        'VALIDATION_ERROR',
        `Unable to resolve IBKR contract ID (conid) for symbol "${symbol}"`
      )
    }
    const side: BrokerLiveOrderSide =
      intent.side ?? (intent.action === 'SELL' ? 'SELL' : 'BUY')
    const orderType: BrokerLiveOrderType = intent.orderType ?? 'LMT'
    const tif: BrokerLiveOrderTif = intent.tif ?? 'DAY'
    const quantity = intent.quantity ?? 0

    const res = await this.requestJson<unknown>(`/v1/api/iserver/account/${safeAcct}/orders`, {
      method: 'POST',
      body: {
        orders: [
          {
            acctId: safeAcct,
            conid: Number.parseInt(conid, 10) || conid,
            orderType: mapIbkrOrderType(orderType),
            side,
            tif,
            quantity,
            ...(intent.limitPrice !== undefined && intent.limitPrice !== null
              ? { price: intent.limitPrice }
              : {}),
            ...(intent.stopPrice !== undefined && intent.stopPrice !== null
              ? { auxPrice: intent.stopPrice }
              : {})
          }
        ]
      }
    })
    if (!res.ok) {
      throw new IbkrClientPortalError(
        'BROKER_API_ERROR',
        `IBKR placeOrder failed with HTTP ${res.status}`
      )
    }

    const first = Array.isArray(res.data) ? asRecord(res.data[0]) : asRecord(res.data)
    // IBKR Client Portal may return a reply challenge `{ id: '...', message: [...] }` after order submit
    if (first && typeof first.id === 'string' && !first.order_id && !first.orderId) {
      const replyId = assertSafePathSegment(first.id, 'replyId')
      const confirmRes = await this.requestJson<unknown>(`/v1/api/iserver/reply/${replyId}`, {
        method: 'POST',
        body: { confirmed: true }
      })
      if (!confirmRes.ok) {
        throw new IbkrClientPortalError(
          'BROKER_API_ERROR',
          `IBKR order reply confirmation failed with HTTP ${confirmRes.status}`
        )
      }
      const confirmedFirst = Array.isArray(confirmRes.data)
        ? asRecord(confirmRes.data[0])
        : asRecord(confirmRes.data)
      return {
        orderId: String(confirmedFirst?.order_id ?? confirmedFirst?.orderId ?? replyId),
        status: String(confirmedFirst?.order_status ?? confirmedFirst?.status ?? 'SUBMITTED'),
        message: 'Order submitted to IBKR Client Portal Gateway'
      }
    }

    return {
      orderId: String(first?.order_id ?? first?.orderId ?? 'IBKR-SUBMITTED'),
      status: String(first?.order_status ?? first?.status ?? 'SUBMITTED'),
      message: 'Order submitted to IBKR Client Portal Gateway'
    }
  }

  public async replaceOrder(
    accountId: string,
    orderId: string,
    intent: BrokerOrderIntentInput
  ): Promise<IbkrOrderSubmissionReceipt> {
    const safeAcct = assertSafePathSegment(accountId, 'accountId')
    const safeOrderId = assertSafePathSegment(orderId, 'orderId')
    const symbol = intent.symbol.trim().toUpperCase()
    const conid = intent.conid ?? (await this.resolveConid(symbol))
    const side: BrokerLiveOrderSide =
      intent.side ?? (intent.action === 'SELL' ? 'SELL' : 'BUY')
    const orderType: BrokerLiveOrderType = intent.orderType ?? 'LMT'
    const tif: BrokerLiveOrderTif = intent.tif ?? 'DAY'

    const res = await this.requestJson<unknown>(
      `/v1/api/iserver/account/${safeAcct}/order/${safeOrderId}`,
      {
        method: 'POST',
        body: {
          acctId: safeAcct,
          ...(conid ? { conid: Number.parseInt(conid, 10) || conid } : {}),
          orderType: mapIbkrOrderType(orderType),
          side,
          tif,
          quantity: intent.quantity ?? 0,
          ...(intent.limitPrice !== undefined && intent.limitPrice !== null
            ? { price: intent.limitPrice }
            : {}),
          ...(intent.stopPrice !== undefined && intent.stopPrice !== null
            ? { auxPrice: intent.stopPrice }
            : {})
        }
      }
    )
    if (!res.ok) {
      throw new IbkrClientPortalError(
        'BROKER_API_ERROR',
        `IBKR replaceOrder failed for ${safeOrderId} with HTTP ${res.status}`
      )
    }
    const first = Array.isArray(res.data) ? asRecord(res.data[0]) : asRecord(res.data)
    return {
      orderId: String(first?.order_id ?? first?.orderId ?? safeOrderId),
      status: String(first?.order_status ?? first?.status ?? 'REPLACED'),
      message: `Order ${safeOrderId} replacement submitted to IBKR Client Portal Gateway`
    }
  }

  public async cancelOrder(
    accountId: string,
    orderId: string
  ): Promise<IbkrOrderSubmissionReceipt> {
    const safeAcct = assertSafePathSegment(accountId, 'accountId')
    const safeOrderId = assertSafePathSegment(orderId, 'orderId')
    const res = await this.requestJson<Record<string, unknown>>(
      `/v1/api/iserver/account/${safeAcct}/order/${safeOrderId}`,
      { method: 'DELETE' }
    )
    if (!res.ok) {
      throw new IbkrClientPortalError(
        'BROKER_API_ERROR',
        `IBKR cancelOrder failed for ${safeOrderId} with HTTP ${res.status}`
      )
    }
    const rec = asRecord(res.data)
    return {
      orderId: safeOrderId,
      status: 'CANCELLED',
      message:
        typeof rec?.msg === 'string' && rec.msg.trim()
          ? rec.msg.trim()
          : `Cancellation submitted for IBKR order ${safeOrderId}`
    }
  }
}
