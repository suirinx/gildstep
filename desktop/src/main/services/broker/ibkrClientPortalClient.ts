// Official Interactive Brokers (IBKR) Client Portal Web API Local Gateway Client (v1.9.1).
// Strictly connects ONLY to local loopback `127.0.0.1` or `localhost` (fail-closed SSRF guard).
// Supports scoped self-signed TLS verification bypass strictly on the local loopback https.Agent
// (NEVER mutates process.env.NODE_TLS_REJECT_UNAUTHORIZED or global TLS settings!).

import http from 'node:http'
import https from 'node:https'
import { APP_USER_AGENT } from '../../appVersion'
import type {
  BrokerExecutionTradeItem,
  BrokerFyiNotificationItem,
  BrokerLiveAccountSummary,
  BrokerLiveOptionPosition,
  BrokerLiveOrderSide,
  BrokerLiveOrderStatus,
  BrokerLiveOrderTif,
  BrokerLiveOrderType,
  BrokerLivePosition,
  BrokerLiveQuote,
  BrokerLiveWorkingOrder,
  BrokerLiveWorkingOrderSide,
  BrokerOptionChainContract,
  BrokerOptionChainSnapshot,
  BrokerOrderIntentInput,
  BrokerOrderWhatIfPreview,
  BrokerPriceHistoryBar,
  BrokerPriceHistoryInterval,
  BrokerPriceHistoryResponse,
  CurrencyCode,
  GetBrokerOptionChainInput,
  GetBrokerPriceHistoryInput,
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
const STRICT_IBKR_SINGLE_ORDER_ID_PATTERN = /^[1-9][0-9]{0,19}$/

export type IbkrGatewayErrorCode =
  | 'ORDER_LIMIT_ZERO_LOCKED'
  | 'SSRF_BLOCKED'
  | 'VALIDATION_ERROR'
  | 'BROKER_NOT_CONFIGURED'
  | 'BROKER_SESSION_CHANGED'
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
  /** Optional final write-gate lock check evaluated right before any mutating HTTP request. */
  getReadOnlyLock?: () => boolean
}

export interface IbkrResolvedContract {
  conid: string
  symbol: string
  secType: string
  exchange: string | null
  currency: CurrencyCode | null
}

export interface IbkrOrderSubmissionReceipt {
  orderId: string
  status: string
  message: string
  replyId?: string | null
  replyMessage?: string | null
  replyMessages?: string[]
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
      return 'STP LMT'
  }
}

function assertValidIbkrSingleOrderId(raw: string): string {
  const trimmed = raw.trim()
  if (!STRICT_IBKR_SINGLE_ORDER_ID_PATTERN.test(trimmed)) {
    throw new IbkrClientPortalError(
      'VALIDATION_ERROR',
      `Invalid IBKR single-order ID "${trimmed}"; must be a positive numeric ID (cancel-all sentinel "-1" and non-numeric IDs are rejected)`
    )
  }
  return trimmed
}

function buildIbkrOrderPriceFields(
  orderType: BrokerLiveOrderType,
  limitPrice: number | null | undefined,
  stopPrice: number | null | undefined
): Record<string, number> {
  if (orderType === 'MKT') return {}
  if (orderType === 'LMT') {
    return typeof limitPrice === 'number' && Number.isFinite(limitPrice) && limitPrice > 0
      ? { price: limitPrice }
      : {}
  }
  if (orderType === 'STP') {
    // IBKR Client Portal Web API expects stop trigger price in `price` for STP orders
    return typeof stopPrice === 'number' && Number.isFinite(stopPrice) && stopPrice > 0
      ? { price: stopPrice }
      : {}
  }
  // STP_LMT ('STP LMT'): limit price in `price`, stop trigger price in `auxPrice`
  const fields: Record<string, number> = {}
  if (typeof limitPrice === 'number' && Number.isFinite(limitPrice) && limitPrice > 0) {
    fields.price = limitPrice
  }
  if (typeof stopPrice === 'number' && Number.isFinite(stopPrice) && stopPrice > 0) {
    fields.auxPrice = stopPrice
  }
  return fields
}

function extractIbkrBusinessError(data: unknown): string | null {
  const checkRec = (rec: Record<string, unknown> | null): string | null => {
    if (!rec) return null
    if (typeof rec.error === 'string' && rec.error.trim().length > 0) {
      return rec.error.trim()
    }
    return null
  }
  if (Array.isArray(data)) {
    for (const item of data) {
      const err = checkRec(asRecord(item))
      if (err) return err
    }
    return null
  }
  return checkRec(asRecord(data))
}

export interface ParsedIbkrMonetaryField {
  value: number
  unit: string | null
}

/**
 * Strict full-string parser for official IBKR Client Portal What-If string/number fields such as:
 * - `"1,977.60 USD"`
 * - `"1.00 USD"`
 * - `"-1.00 USD"`
 * - `"100 shares"`
 * - `"494.40"` / `494.4`
 * Strictly validates thousands grouping (rejects malformed `"1,97 USD"`), parses exact currency token,
 * and NEVER silently coerces unparseable garbage to `0`.
 */
export function parseIbkrMonetaryField(raw: unknown): ParsedIbkrMonetaryField | null {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? { value: raw, unit: null } : null
  }
  if (raw && typeof raw === 'object') {
    const rec = raw as Record<string, unknown>
    if ('amount' in rec) return parseIbkrMonetaryField(rec.amount)
    if ('value' in rec) return parseIbkrMonetaryField(rec.value)
    return null
  }
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed || /^(?:n\/?a|--|-)$/i.test(trimmed)) return null

  const match =
    /^([+-]?)\s*[$€£]?\s*(?:(\d{1,3}(?:,\d{3})+)|(\d+))(\.\d+)?(?:\s+([A-Za-z]{3}|shares?|shs|%))?$/i.exec(
      trimmed
    )
  if (!match) return null
  const sign = match[1] === '-' ? -1 : 1
  const intPart = (match[2] ?? match[3] ?? '').replace(/,/g, '')
  const fracPart = match[4] ?? ''
  const numericText = `${intPart}${fracPart}`
  const parsed = Number(numericText)
  if (!Number.isFinite(parsed)) return null
  const rawUnit = match[5] ? match[5].trim() : null
  const unit = rawUnit
    ? rawUnit.length === 3 && rawUnit.toLowerCase() !== 'shs'
      ? rawUnit.toUpperCase()
      : rawUnit.toLowerCase()
    : null
  return {
    value: sign * parsed,
    unit
  }
}

function extractIbkrReplyMessages(rawMsg: unknown): string[] {
  if (Array.isArray(rawMsg)) {
    return rawMsg
      .filter((m): m is string => typeof m === 'string' && m.trim().length > 0)
      .map((m) => m.trim())
  }
  if (typeof rawMsg === 'string' && rawMsg.trim().length > 0) {
    return [rawMsg.trim()]
  }
  return []
}

const IBKR_WORKING_STATUSES = new Set(['SUBMITTED', 'WORKING', 'OPEN', 'ACTIVE'])
const IBKR_PRESUBMITTED_STATUSES = new Set(['PRESUBMITTED', 'PRE_SUBMITTED'])
const IBKR_PENDING_SUBMIT_STATUSES = new Set(['PENDINGSUBMIT', 'PENDING_SUBMIT'])
const IBKR_PARTIAL_STATUSES = new Set(['PARTIALLYFILLED', 'PARTIALLY_FILLED'])
const IBKR_CANCELLED_STATUSES = new Set([
  'CANCELLED',
  'CANCELED',
  'PENDINGCANCEL',
  'PENDING_CANCEL'
])
const IBKR_REJECTED_STATUSES = new Set(['REJECTED', 'INACTIVE'])

function normalizeIbkrOrderStatus(raw: string | undefined): BrokerLiveOrderStatus {
  const upper = (raw ?? '').trim().toUpperCase()
  if (!upper) return 'UNKNOWN'
  if (IBKR_CANCELLED_STATUSES.has(upper)) return 'CANCELLED'
  if (IBKR_REJECTED_STATUSES.has(upper)) return 'REJECTED'
  if (upper === 'FILLED') return 'FILLED'
  if (IBKR_PARTIAL_STATUSES.has(upper)) return 'PARTIALLY_FILLED'
  if (IBKR_PRESUBMITTED_STATUSES.has(upper)) return 'PRESUBMITTED'
  if (IBKR_PENDING_SUBMIT_STATUSES.has(upper)) return 'PENDING_SUBMIT'
  if (IBKR_WORKING_STATUSES.has(upper)) return 'WORKING'
  return 'UNKNOWN'
}

function classifyIbkrOrderSubmissionResponse(
  first: Record<string, unknown> | null,
  actionLabel: 'placeOrder' | 'replaceOrder' | 'confirmOrderReply',
  defaultSuccessMessage: string
): IbkrOrderSubmissionReceipt {
  if (!first || Object.keys(first).length === 0) {
    return {
      orderId: '',
      status: 'UNVERIFIED_RECONCILE_REQUIRED',
      message: `IBKR ${actionLabel} returned an empty payload; reconcile active working orders before retrying`
    }
  }

  // NEVER auto-confirm IBKR reply challenges (`{ id, message }`)! Surface explicitly for human confirmation.
  if (typeof first.id === 'string' && first.id.trim() && !first.order_id && !first.orderId) {
    const replyId = assertSafePathSegment(first.id, 'replyId')
    const replyMessages = extractIbkrReplyMessages(first.message)
    const replyMessage =
      replyMessages.join(' ') ||
      `IBKR requires explicit confirmation before accepting this ${actionLabel}`
    return {
      orderId: '',
      status: 'CONFIRMATION_REQUIRED',
      replyId,
      replyMessage,
      replyMessages: replyMessages.length > 0 ? replyMessages : [replyMessage],
      message: replyMessage
    }
  }

  const rawStatus = String(first.order_status ?? first.status ?? '').trim()
  if (rawStatus && /^(?:rejected|inactive|cancelled|canceled|error|failed)$/i.test(rawStatus)) {
    throw new IbkrClientPortalError(
      'BROKER_API_ERROR',
      `IBKR ${actionLabel} was rejected by broker (order_status=${rawStatus})`
    )
  }

  const rawOrderId = first.order_id ?? first.orderId
  const normalizedOrderId =
    rawOrderId !== undefined && rawOrderId !== null ? String(rawOrderId).trim() : ''
  if (!normalizedOrderId || !rawStatus) {
    return {
      orderId: normalizedOrderId,
      status: 'UNVERIFIED_RECONCILE_REQUIRED',
      message: `IBKR ${actionLabel} response lacked verified order_id or order_status; reconcile working orders before retrying`
    }
  }

  return {
    orderId: normalizedOrderId,
    status: rawStatus,
    message: defaultSuccessMessage
  }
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
  private readonly getReadOnlyLock?: () => boolean
  private readonly activeControllers = new Set<AbortController>()
  // Verified US tradable equity contract cache — populated ONLY by full verified resolveContract()
  private readonly verifiedUsEquityContractCache = new Map<string, IbkrResolvedContract>()
  // Informational portfolio position conid cache — NEVER read by resolveContract() or trading paths
  private readonly positionConidCache = new Map<string, string>()
  private iserverAccountsInitialized = false
  private selectedTradingAccountId: string | null = null
  private accountSelectionChain: Promise<void> = Promise.resolve()
  private gatewayGeneration = 0

  constructor(options?: IbkrClientPortalClientOptions) {
    const validated = validateIbkrGatewayBaseUrl(options?.baseUrl ?? DEFAULT_IBKR_GATEWAY_BASE_URL)
    const cleanBasePath = validated.pathname.replace(/\/+$/, '')
    this.baseUrl = `${validated.protocol}//${validated.host}${cleanBasePath}`
    this.allowSelfSignedLoopbackTls = options?.allowSelfSignedLoopbackTls ?? true
    this.timeoutMs = options?.timeoutMs ?? DEFAULT_IBKR_GATEWAY_TIMEOUT_MS
    this.transportImpl = options?.transportImpl ?? defaultIbkrLoopbackTransport
    this.nowProvider = options?.nowProvider ?? (() => new Date())
    this.getReadOnlyLock = options?.getReadOnlyLock
  }

  public configure(opts: { baseUrl?: string; allowSelfSignedLoopbackTls?: boolean }): void {
    this.gatewayGeneration += 1
    this.verifiedUsEquityContractCache.clear()
    this.positionConidCache.clear()
    this.iserverAccountsInitialized = false
    this.selectedTradingAccountId = null
    if (opts.baseUrl !== undefined) {
      const validated = validateIbkrGatewayBaseUrl(opts.baseUrl)
      const cleanBasePath = validated.pathname.replace(/\/+$/, '')
      this.baseUrl = `${validated.protocol}//${validated.host}${cleanBasePath}`
    }
    if (opts.allowSelfSignedLoopbackTls !== undefined) {
      this.allowSelfSignedLoopbackTls = Boolean(opts.allowSelfSignedLoopbackTls)
    }
  }

  public getBaseUrl(): string {
    return this.baseUrl
  }

  public getTransportSnapshot(): string {
    const normalizedBase = this.baseUrl.trim().replace(/\/+$/, '')
    return `${normalizedBase}|selfSigned=${this.allowSelfSignedLoopbackTls ? '1' : '0'}`
  }

  public getGatewayGeneration(): number {
    return this.gatewayGeneration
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
      isMutation?: boolean
      pinnedTransport?: {
        baseUrl: string
        allowSelfSignedLoopbackTls: boolean
        expectedGeneration: number
      }
    }
  ): Promise<{ status: number; ok: boolean; data: T; rawText: string }> {
    if (init.isMutation && this.getReadOnlyLock?.()) {
      throw new IbkrClientPortalError(
        'ORDER_LIMIT_ZERO_LOCKED',
        'Broker read-only lock (Order Limit = 0) blocked mutating IBKR Client Portal request'
      )
    }

    if (
      init.pinnedTransport &&
      this.gatewayGeneration !== init.pinnedTransport.expectedGeneration
    ) {
      throw new IbkrClientPortalError(
        'BROKER_SESSION_CHANGED',
        'IBKR Client Portal gateway configuration changed before request dispatch'
      )
    }

    const effectiveBaseUrl = init.pinnedTransport ? init.pinnedTransport.baseUrl : this.baseUrl
    const effectiveAllowSelfSigned = init.pinnedTransport
      ? init.pinnedTransport.allowSelfSignedLoopbackTls
      : this.allowSelfSignedLoopbackTls

    const validatedBase = validateIbkrGatewayBaseUrl(effectiveBaseUrl)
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
        allowSelfSignedLoopbackTls: effectiveAllowSelfSigned,
        timeoutMs: this.timeoutMs,
        signal: controller.signal
      })

      if (
        init.pinnedTransport &&
        this.gatewayGeneration !== init.pinnedTransport.expectedGeneration
      ) {
        throw new IbkrClientPortalError(
          'BROKER_SESSION_CHANGED',
          'IBKR Client Portal gateway configuration changed while request was in flight'
        )
      }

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

        if (conid && (assetClassRaw === 'STK' || assetClassRaw === 'ETF')) {
          // Record in informational position cache ONLY — NEVER pollute verifiedUsEquityContractCache!
          this.positionConidCache.set(`${safeAcct}:${symbol}`, conid)
        }

        const mvMinor = toMinor(mktValue, currency)
        const mvBaseMinor = convertMinorToBaseMinor(mvMinor, currency, baseCurrency, fxRatesToBase) ?? 0
        const pnlMinor = toMinor(unrealizedPnl, currency)
        const pnlBaseMinor = convertMinorToBaseMinor(pnlMinor, currency, baseCurrency, fxRatesToBase) ?? 0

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
        const costBasisBaseMinor =
          convertMinorToBaseMinor(costBasisMinor, currency, baseCurrency, fxRatesToBase) ?? 0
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

  /**
   * Per official IBKR Client Portal live-orders protocol:
   * initializes `/v1/api/iserver/accounts` and serially switches the active trading account
   * via `POST /v1/api/iserver/account` before querying account-scoped live orders.
   * Binds the entire sequence to the captured `(gatewayGeneration, immutableTransport)` and
   * revalidates before EVERY HTTP step so a mid-flight gateway switch never mutates the new gateway.
   */
  public async ensureIserverAccountSelected(
    targetAccountId?: string,
    pinnedTransport?: {
      baseUrl: string
      allowSelfSignedLoopbackTls: boolean
      expectedGeneration: number
    }
  ): Promise<void> {
    const transport = pinnedTransport ?? {
      baseUrl: this.baseUrl,
      allowSelfSignedLoopbackTls: this.allowSelfSignedLoopbackTls,
      expectedGeneration: this.gatewayGeneration
    }
    const assertSameGen = (): void => {
      if (this.gatewayGeneration !== transport.expectedGeneration) {
        throw new IbkrClientPortalError(
          'BROKER_SESSION_CHANGED',
          'IBKR Client Portal gateway configuration changed during account selection'
        )
      }
    }
    const run = async (): Promise<void> => {
      assertSameGen()
      if (!this.iserverAccountsInitialized) {
        try {
          await this.requestJson<unknown>('/v1/api/iserver/accounts', {
            method: 'GET',
            pinnedTransport: transport
          })
        } catch (err) {
          if (err instanceof IbkrClientPortalError && err.code === 'BROKER_SESSION_CHANGED') {
            throw err
          }
          assertSameGen()
          // Non-fatal in minimal mock gateways; subsequent order call will enforce authoritative errors
        }
        assertSameGen()
        this.iserverAccountsInitialized = true
      }
      if (targetAccountId && targetAccountId.trim()) {
        assertSameGen()
        const safeAcct = assertSafePathSegment(targetAccountId, 'accountId')
        if (this.selectedTradingAccountId !== safeAcct) {
          try {
            await this.requestJson<unknown>('/v1/api/iserver/account', {
              method: 'POST',
              body: { acctId: safeAcct },
              pinnedTransport: transport
            })
            assertSameGen()
            this.selectedTradingAccountId = safeAcct
          } catch (err) {
            if (err instanceof IbkrClientPortalError && err.code === 'BROKER_SESSION_CHANGED') {
              throw err
            }
            assertSameGen()
            // Leave selectedTradingAccountId unset so next call retries selection
          }
        }
      }
    }
    const next = this.accountSelectionChain.then(run, run)
    this.accountSelectionChain = next.catch(() => {})
    await next
  }

  public async getLiveOrders(targetAccountId?: string): Promise<BrokerLiveWorkingOrder[]> {
    const transport = {
      baseUrl: this.baseUrl,
      allowSelfSignedLoopbackTls: this.allowSelfSignedLoopbackTls,
      expectedGeneration: this.gatewayGeneration
    }
    await this.ensureIserverAccountSelected(targetAccountId, transport)
    if (this.gatewayGeneration !== transport.expectedGeneration) {
      throw new IbkrClientPortalError(
        'BROKER_SESSION_CHANGED',
        'IBKR Client Portal gateway configuration changed before querying live orders'
      )
    }
    const res = await this.requestJson<Record<string, unknown>>('/v1/api/iserver/account/orders', {
      method: 'GET',
      pinnedTransport: transport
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
      // NEVER default missing/unknown side to 'BUY'!
      const sideRaw = typeof row.side === 'string' ? row.side.trim().toUpperCase() : ''
      const side: BrokerLiveWorkingOrderSide =
        sideRaw === 'BUY' ? 'BUY' : sideRaw === 'SELL' ? 'SELL' : 'UNKNOWN'
      const rawConidStr =
        row.conid !== undefined && row.conid !== null ? String(row.conid).trim() : ''
      const conid = /^[1-9]\d*$/.test(rawConidStr) ? rawConidStr : null
      const rawConidex =
        row.conidex !== undefined && row.conidex !== null
          ? String(row.conidex).trim().toUpperCase()
          : ''
      const hasComboOrDerivativeConidex =
        rawConidex.length > 0 &&
        (rawConidex.includes(';;;') ||
          rawConidex.includes('@') ||
          rawConidex.includes('/') ||
          /\b(?:BAG|OPT|FOP|FUT)\b/.test(rawConidex))
      const secTypeRaw = String(row.secType ?? row.assetClass ?? '').trim().toUpperCase()
      const isSupportedEquity =
        (side === 'BUY' || side === 'SELL') &&
        secTypeRaw === 'STK' &&
        !hasComboOrDerivativeConidex
      const totalSize = toFiniteNumber(row.totalSize) ?? toFiniteNumber(row.remainingQuantity) ?? 0
      const filled = toFiniteNumber(row.filledQuantity) ?? 0
      const remaining =
        toFiniteNumber(row.remainingQuantity) ?? Math.max(0, totalSize - filled)
      const currency = normalizeBrokerCurrency(String(row.currency ?? 'USD'), 'USD') ?? 'USD'
      out.push({
        orderId,
        provider: 'ibkr',
        accountId: String(row.acct ?? row.account ?? '').trim(),
        symbol,
        conid,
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
        description: typeof row.orderDesc === 'string' ? row.orderDesc : undefined,
        supportedForSingleLegEquity: isSupportedEquity,
        rawInstruction: sideRaw || null
      })
    }
    return out
  }

  public async getRecentExecutions(days = 7): Promise<BrokerExecutionTradeItem[]> {
    const safeDays = Math.max(1, Math.min(7, Math.trunc(days)))
    await this.ensureIserverAccountSelected()
    const res = await this.requestJson<unknown>('/v1/api/iserver/account/trades', {
      method: 'GET',
      query: { days: String(safeDays) }
    })
    if (!res.ok) {
      throw new IbkrClientPortalError(
        'BROKER_API_ERROR',
        `IBKR Client Portal trades fetch failed with HTTP ${res.status}`
      )
    }
    const rows = Array.isArray(res.data) ? res.data : []
    const nowIso = this.nowProvider().toISOString()
    const out: BrokerExecutionTradeItem[] = []
    for (const item of rows) {
      const row = asRecord(item)
      if (!row) continue
      const executionId = String(row.execution_id ?? row.executionId ?? '').trim()
      const symbol = String(row.symbol ?? row.ticker ?? '').trim().toUpperCase()
      if (!executionId || !symbol) continue
      const sideRaw = String(row.side ?? '').trim().toUpperCase()
      const side: BrokerLiveWorkingOrderSide =
        sideRaw === 'B' || sideRaw === 'BUY'
          ? 'BUY'
          : sideRaw === 'S' || sideRaw === 'SELL'
            ? 'SELL'
            : 'UNKNOWN'
      const qty = Math.abs(toFiniteNumber(row.size ?? row.quantity) ?? 0)
      const price = toFiniteNumber(row.price) ?? 0
      const commission = toFiniteNumber(row.commission)
      const currency = normalizeBrokerCurrency(String(row.currency ?? 'USD'), 'USD') ?? 'USD'
      out.push({
        executionId,
        orderId:
          row.order_ref !== undefined && row.order_ref !== null && String(row.order_ref).trim()
            ? String(row.order_ref).trim()
            : row.order_id !== undefined && row.order_id !== null && String(row.order_id).trim()
              ? String(row.order_id).trim()
              : null,
        accountId: String(row.account ?? row.acctId ?? '').trim(),
        symbol,
        side,
        quantity: qty,
        price,
        commission,
        currency,
        executedAt:
          typeof row.trade_time === 'string' && row.trade_time.trim()
            ? row.trade_time.trim()
            : typeof row.trade_time_r === 'number' && Number.isFinite(row.trade_time_r)
              ? new Date(row.trade_time_r).toISOString()
              : nowIso,
        exchange: typeof row.exchange === 'string' && row.exchange.trim() ? row.exchange.trim() : null
      })
    }
    return out
  }

  public async getFyiNotifications(): Promise<{
    unreadCount: number
    items: BrokerFyiNotificationItem[]
  }> {
    const [unreadRes, listRes] = await Promise.all([
      this.requestJson<unknown>('/v1/api/fyi/unreadnumber', { method: 'GET' }),
      this.requestJson<unknown>('/v1/api/fyi/notifications', {
        method: 'GET',
        query: { max: '20' }
      })
    ])
    if (!listRes.ok && !unreadRes.ok) {
      throw new IbkrClientPortalError(
        'BROKER_API_ERROR',
        `IBKR Client Portal FYI notifications fetch failed with HTTP ${listRes.status}`
      )
    }
    const unreadRec = asRecord(unreadRes.data)
    const parsedUnread = toFiniteNumber(unreadRec?.BN ?? unreadRec?.unread ?? unreadRes.data) ?? 0
    const rawItems = Array.isArray(listRes.data) ? listRes.data : []
    const items: BrokerFyiNotificationItem[] = []
    for (const raw of rawItems) {
      const rec = asRecord(raw)
      if (!rec) continue
      const id = String(rec.ID ?? rec.id ?? '').trim()
      const title = String(rec.MS ?? rec.headline ?? rec.title ?? '').trim()
      const body = String(rec.MD ?? rec.body ?? rec.text ?? title).trim()
      if (!id && !title) continue
      items.push({
        id: id || `fyi-${items.length + 1}`,
        title: title || 'IBKR Notification',
        body,
        category:
          typeof rec.FC === 'string' && rec.FC.trim()
            ? rec.FC.trim()
            : typeof rec.category === 'string' && rec.category.trim()
              ? rec.category.trim()
              : null,
        receivedAt:
          typeof rec.D === 'string' && rec.D.trim()
            ? rec.D.trim()
            : typeof rec.date === 'string' && rec.date.trim()
              ? rec.date.trim()
              : null,
        unread: String(rec.R ?? rec.read ?? '0').trim() === '0'
      })
    }
    return {
      unreadCount: Math.max(0, Math.trunc(parsedUnread)),
      items
    }
  }

  public async resolveContract(
    symbol: string,
    assetClass: string = 'STK'
  ): Promise<IbkrResolvedContract | null> {
    const clean = symbol.trim().toUpperCase()
    const targetSecType = assetClass.trim().toUpperCase() || 'STK'
    if (!clean) return null
    const startedGen = this.gatewayGeneration
    const cacheKey = `${clean}:${targetSecType}`
    const cached = this.verifiedUsEquityContractCache.get(cacheKey)
    if (cached) return cached

    const assertSameGatewayGeneration = () => {
      if (this.gatewayGeneration !== startedGen) {
        throw new IbkrClientPortalError(
          'BROKER_SESSION_CHANGED',
          'IBKR Client Portal Gateway configuration changed while contract lookup was in flight'
        )
      }
    }

    const res = await this.requestJson<unknown>('/v1/api/iserver/secdef/search', {
      method: 'GET',
      query: { symbol: clean }
    })
    assertSameGatewayGeneration()
    if (!res.ok || !Array.isArray(res.data)) return null

    // Strict US primary listing exchanges — NEVER accept unverified SMART-only, generic `exchange`, or non-US venues (e.g. LSE)
    const US_PRIMARY_EXCHANGES = new Set([
      'NASDAQ',
      'NYSE',
      'ARCA',
      'NYSE ARCA',
      'AMEX',
      'BATS',
      'IEX',
      'ISLAND'
    ])
    const verifiedMatches: IbkrResolvedContract[] = []
    const seenConids = new Set<string>()

    const extractExplicitPrimaryExchange = (rec: Record<string, unknown>): string | null => {
      const candidates = [
        rec.listingExchange,
        rec.listing_exchange,
        rec.primaryExchange,
        rec.primary_exchange
      ]
      for (const raw of candidates) {
        if (typeof raw === 'string') {
          const trimmed = raw.trim().toUpperCase()
          if (trimmed.length > 0) return trimmed
        }
      }
      return null
    }

    const extractGenericExchange = (rec: Record<string, unknown>): string | null => {
      if (typeof rec.exchange === 'string') {
        const trimmed = rec.exchange.trim().toUpperCase()
        if (trimmed.length > 0) return trimmed
      }
      return null
    }

    const collectDistinctNonBlankUpper = (...values: unknown[]): string[] => {
      const seen = new Set<string>()
      for (const raw of values) {
        if (typeof raw === 'string') {
          const trimmed = raw.trim().toUpperCase()
          if (trimmed.length > 0) seen.add(trimmed)
        }
      }
      return Array.from(seen)
    }

    const firstNonBlankConid = (...values: unknown[]): string => {
      for (const raw of values) {
        if (raw === undefined || raw === null) continue
        const trimmed = String(raw).trim()
        if (trimmed.length > 0) return trimmed
      }
      return ''
    }

    const findMatchingContractDetailByConid = (
      payload: unknown,
      expectedConid: string
    ): Record<string, unknown> | null => {
      const candidates = Array.isArray(payload) ? payload : payload ? [payload] : []
      for (const rawEntry of candidates) {
        const rec = asRecord(rawEntry)
        if (!rec) continue
        // Resolve non-blank conid across all aliases so blank `conid: ""` NEVER masks `con_id: 777`!
        const recConid = firstNonBlankConid(rec.conid, rec.con_id, rec.conId)
        // Match strictly by conid FIRST so conflicting symbol/secType/exchange/currency on the
        // same conid are IMMEDIATELY caught and rejected (never treated as missing!)
        if (!recConid || recConid !== expectedConid) continue
        return rec
      }
      return null
    }

    for (const item of res.data) {
      const rec = asRecord(item)
      if (!rec || rec.conid === undefined || rec.conid === null) continue
      const conid = String(rec.conid).trim()
      if (!/^[1-9]\d*$/.test(conid) || seenConids.has(conid)) continue

      const rowSymbol = String(rec.symbol ?? rec.ticker ?? '').trim().toUpperCase()
      if (rowSymbol !== clean) continue

      const directSecType = String(rec.secType ?? rec.assetClass ?? '').trim().toUpperCase()
      const sections = Array.isArray(rec.sections) ? rec.sections : []
      const sectionSecTypes = sections
        .map((s) => String(asRecord(s)?.secType ?? '').trim().toUpperCase())
        .filter(Boolean)
      const secTypeMatches =
        directSecType === targetSecType || sectionSecTypes.includes(targetSecType)
      if (!secTypeMatches) continue

      seenConids.add(conid)

      // Only EXPLICIT primary-listing metadata (`listingExchange`/`primaryExchange`) qualifies!
      // Generic `exchange` is NEVER accepted as proof of primary listing.
      let primaryExchange = extractExplicitPrimaryExchange(rec)
      const genericSearchExchange = extractGenericExchange(rec)
      const currencyRaw = typeof rec.currency === 'string' ? rec.currency.trim().toUpperCase() : ''
      let currency = currencyRaw ? normalizeBrokerCurrency(currencyRaw) : null

      // Immediately reject candidates explicitly belonging to a non-US exchange or non-USD currency
      if (primaryExchange && primaryExchange !== 'SMART' && !US_PRIMARY_EXCHANGES.has(primaryExchange)) {
        continue
      }
      if (
        !primaryExchange &&
        genericSearchExchange &&
        genericSearchExchange !== 'SMART' &&
        !US_PRIMARY_EXCHANGES.has(genericSearchExchange)
      ) {
        continue
      }
      if (currency && currency !== 'USD') {
        continue
      }

      // If explicit primary listing exchange or currency was omitted (or only SMART), confirm via
      // /iserver/contract/{conid}/info first, and if still missing explicit primary listing or currency,
      // also consult /iserver/secdef/info?conid=...&sectype=STK.
      // NEVER accept generic `exchange` as proof of primary listing, and reject search/detail conflicts!
      let verifiedSecType = directSecType || (sectionSecTypes.includes(targetSecType) ? targetSecType : '')
      let hasExplicitDetailSecType = false
      let hasExplicitDetailPrimaryExchange = false
      let hasExplicitDetailCurrency = false
      const searchPrimaryExchange = primaryExchange
      const searchCurrency = currency
      let detailRejectedByConflict = false

      const applyDetailRecord = (infoRec: Record<string, unknown>, isSecondary: boolean): void => {
        // Validate ALL supplied non-blank symbol aliases on matching conid FIRST (immediately reject conflicts!)
        const infoSymbols = collectDistinctNonBlankUpper(
          infoRec.symbol,
          infoRec.ticker,
          infoRec.local_symbol,
          infoRec.localSymbol
        )
        if (infoSymbols.some((s) => s !== clean)) {
          detailRejectedByConflict = true
          return
        }

        // Validate ALL supplied non-blank security-type aliases — if `instrument_type: "STK"` AND
        // `secType: "OPT"` both appear (or ANY alias != targetSecType), IMMEDIATELY reject!
        const infoSecTypes = collectDistinctNonBlankUpper(
          infoRec.instrument_type,
          infoRec.secType,
          infoRec.sec_type,
          infoRec.asset_class,
          infoRec.assetClass
        )
        if (infoSecTypes.length > 0) {
          if (infoSecTypes.length > 1 || infoSecTypes[0] !== targetSecType) {
            detailRejectedByConflict = true
            return
          }
          const infoSecType = infoSecTypes[0]
          // Secondary detail MUST NOT overwrite an explicit primary value
          if (isSecondary && hasExplicitDetailSecType && infoSecType !== verifiedSecType) {
            detailRejectedByConflict = true
            return
          }
          if (!isSecondary) {
            hasExplicitDetailSecType = true
            verifiedSecType = infoSecType
          } else if (!hasExplicitDetailSecType) {
            verifiedSecType = infoSecType
          }
        }

        // Validate ALL supplied non-blank primary-listing exchange aliases!
        const infoPrimaryExchanges = collectDistinctNonBlankUpper(
          infoRec.listingExchange,
          infoRec.listing_exchange,
          infoRec.primaryExchange,
          infoRec.primary_exchange
        )
        const nonSmartPrimaryExchanges = infoPrimaryExchanges.filter((ex) => ex !== 'SMART')
        if (
          nonSmartPrimaryExchanges.length > 1 ||
          nonSmartPrimaryExchanges.some((ex) => !US_PRIMARY_EXCHANGES.has(ex))
        ) {
          detailRejectedByConflict = true
          return
        }
        const infoPrimaryExchange = nonSmartPrimaryExchanges[0] ?? infoPrimaryExchanges[0] ?? null
        const infoGenericExchange = extractGenericExchange(infoRec)
        if (infoPrimaryExchange) {
          if (
            searchPrimaryExchange &&
            searchPrimaryExchange !== 'SMART' &&
            infoPrimaryExchange !== searchPrimaryExchange
          ) {
            detailRejectedByConflict = true
            return
          }
          if (
            isSecondary &&
            hasExplicitDetailPrimaryExchange &&
            primaryExchange &&
            primaryExchange !== 'SMART' &&
            infoPrimaryExchange !== primaryExchange
          ) {
            detailRejectedByConflict = true
            return
          }
          if (!isSecondary) {
            if (infoPrimaryExchange !== 'SMART') {
              hasExplicitDetailPrimaryExchange = true
            }
            primaryExchange = infoPrimaryExchange
          } else if (!primaryExchange || primaryExchange === 'SMART') {
            primaryExchange = infoPrimaryExchange
          }
        } else if (
          infoGenericExchange &&
          infoGenericExchange !== 'SMART' &&
          !US_PRIMARY_EXCHANGES.has(infoGenericExchange)
        ) {
          detailRejectedByConflict = true
          return
        }

        // Validate ALL supplied non-blank currency aliases!
        const infoCurrencies = collectDistinctNonBlankUpper(
          infoRec.currency,
          infoRec.currency_code,
          infoRec.ccy
        )
        if (infoCurrencies.length > 0) {
          if (infoCurrencies.length > 1) {
            detailRejectedByConflict = true
            return
          }
          const parsedDetailCurrency = normalizeBrokerCurrency(infoCurrencies[0])
          // Immediately reject any explicit non-USD currency (e.g. GBP) — secondary MUST NEVER override!
          if (parsedDetailCurrency !== 'USD') {
            detailRejectedByConflict = true
            return
          }
          if (searchCurrency && parsedDetailCurrency !== searchCurrency) {
            detailRejectedByConflict = true
            return
          }
          if (isSecondary && hasExplicitDetailCurrency && currency && parsedDetailCurrency !== currency) {
            detailRejectedByConflict = true
            return
          }
          if (!isSecondary) {
            hasExplicitDetailCurrency = true
            currency = parsedDetailCurrency
          } else if (!currency) {
            currency = parsedDetailCurrency
          }
        }
      }

      if (!primaryExchange || primaryExchange === 'SMART' || !currency) {
        let contractInfoRec: Record<string, unknown> | null = null
        try {
          const contractInfoRes = await this.requestJson<unknown>(
            `/v1/api/iserver/contract/${conid}/info`,
            { method: 'GET' }
          )
          assertSameGatewayGeneration()
          if (contractInfoRes.ok) {
            contractInfoRec = findMatchingContractDetailByConid(contractInfoRes.data, conid)
          }
        } catch (err) {
          if (err instanceof IbkrClientPortalError && err.code === 'BROKER_SESSION_CHANGED') {
            throw err
          }
          // Fall through to secdef/info
        }
        if (contractInfoRec) {
          applyDetailRecord(contractInfoRec, false)
        }
        if (detailRejectedByConflict) continue

        // Only consult /secdef/info to fill genuinely missing/blank fields (NEVER to overwrite explicit primary conflicts!)
        if (!primaryExchange || primaryExchange === 'SMART' || !currency) {
          try {
            const infoRes = await this.requestJson<unknown>('/v1/api/iserver/secdef/info', {
              method: 'GET',
              query: { conid, sectype: targetSecType }
            })
            assertSameGatewayGeneration()
            if (infoRes.ok) {
              const secdefInfoRec = findMatchingContractDetailByConid(infoRes.data, conid)
              if (secdefInfoRec) {
                applyDetailRecord(secdefInfoRec, true)
              }
            }
          } catch (err) {
            if (err instanceof IbkrClientPortalError && err.code === 'BROKER_SESSION_CHANGED') {
              throw err
            }
            // Fail closed below if contract metadata could not be verified
          }
        }
        if (detailRejectedByConflict) continue
      }

      if (verifiedSecType !== targetSecType) continue
      if (!primaryExchange || !US_PRIMARY_EXCHANGES.has(primaryExchange)) continue
      if (currency !== 'USD') continue

      verifiedMatches.push({
        conid,
        symbol: clean,
        secType: targetSecType,
        exchange: primaryExchange,
        currency
      })
    }

    assertSameGatewayGeneration()

    // Fail closed if zero verified US primary-exchange USD contracts OR ambiguous multiple matches
    if (verifiedMatches.length !== 1) return null

    const resolved = verifiedMatches[0]
    this.verifiedUsEquityContractCache.set(cacheKey, resolved)
    return resolved
  }

  public async resolveConid(symbol: string, assetClass: string = 'STK'): Promise<string | null> {
    const resolved = await this.resolveContract(symbol, assetClass)
    return resolved?.conid ?? null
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
        fields: '31,84,86,82,83,87,70,71,7295,7290,7291,7289,7293,7294,7633'
      }
    })
    if (!res.ok) {
      throw new IbkrClientPortalError(
        'BROKER_API_ERROR',
        `IBKR Client Portal marketdata snapshot failed with HTTP ${res.status}`
      )
    }

    const parseIbkrSuffixedNumber = (raw: unknown): number | null => {
      if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null
      if (typeof raw !== 'string') return null
      const cleaned = raw.trim().replace(/^[A-Za-z]+/, '').replace(/,/g, '')
      if (!cleaned) return null
      const multMatch = /^(-?\d+(?:\.\d+)?)\s*([KMBT%])$/i.exec(cleaned)
      if (multMatch) {
        const base = Number(multMatch[1])
        if (!Number.isFinite(base)) return null
        const suffix = multMatch[2].toUpperCase()
        if (suffix === '%') return base
        if (suffix === 'K') return base * 1_000
        if (suffix === 'M') return base * 1_000_000
        if (suffix === 'B') return base * 1_000_000_000
        if (suffix === 'T') return base * 1_000_000_000_000
      }
      return toFiniteNumber(cleaned)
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
      const closeVal = parseIbkrSuffixedNumber(rec['7295'])
      const lastVal = toFiniteNumber(cleanedLast)
      const preVal = parseIbkrSuffixedNumber(rec['preMarketPrice'])
      const afterVal = parseIbkrSuffixedNumber(rec['afterHoursPrice'])
      quotes.push({
        provider: 'ibkr',
        symbol,
        conid: conid || null,
        currency: 'USD',
        lastPrice: lastVal,
        bidPrice: parseIbkrSuffixedNumber(rec['84']),
        askPrice: parseIbkrSuffixedNumber(rec['86']),
        change: parseIbkrSuffixedNumber(rec['82']),
        changePct: parseIbkrSuffixedNumber(rec['83']),
        volume: parseIbkrSuffixedNumber(rec['87']),
        high: parseIbkrSuffixedNumber(rec['70']),
        low: parseIbkrSuffixedNumber(rec['71']),
        close: closeVal,
        quotedAt,
        delayed,
        preMarketPrice: preVal,
        preMarketChangePct:
          preVal !== null && closeVal !== null && closeVal > 0
            ? Math.round(((preVal - closeVal) / closeVal) * 10_000) / 100
            : null,
        afterHoursPrice: afterVal,
        afterHoursChangePct:
          afterVal !== null && closeVal !== null && closeVal > 0
            ? Math.round(((afterVal - closeVal) / closeVal) * 10_000) / 100
            : null,
        peRatio: parseIbkrSuffixedNumber(rec['7290']),
        divYield: parseIbkrSuffixedNumber(rec['7291']),
        marketCap: parseIbkrSuffixedNumber(rec['7289']),
        week52High: parseIbkrSuffixedNumber(rec['7293']),
        week52Low: parseIbkrSuffixedNumber(rec['7294']),
        sessionLabel: delayed ? 'delayed' : 'regular'
      })
    }
    return quotes
  }

  public async getPriceHistory(
    input: GetBrokerPriceHistoryInput
  ): Promise<BrokerPriceHistoryResponse> {
    const symbol = input.symbol.trim().toUpperCase()
    if (!symbol) {
      throw new IbkrClientPortalError('VALIDATION_ERROR', 'Price history symbol is required')
    }
    const conid = /^\d+$/.test(symbol) ? symbol : await this.resolveConid(symbol)
    if (!conid) {
      throw new IbkrClientPortalError(
        'VALIDATION_ERROR',
        `Unable to resolve IBKR contract ID (conid) for symbol "${symbol}"`
      )
    }

    const specMap: Record<BrokerPriceHistoryInterval, { period: string; bar: string }> = {
      '1m': { period: '1d', bar: '1min' },
      '5m': { period: '5d', bar: '5min' },
      '15m': { period: '10d', bar: '15min' },
      '30m': { period: '1m', bar: '30min' },
      '1d': { period: '1y', bar: '1d' },
      '1w': { period: '3y', bar: '1w' },
      '1mo': { period: '5y', bar: '1m' }
    }
    const spec = specMap[input.interval] ?? specMap['1d']
    const res = await this.requestJson<Record<string, unknown>>(
      '/v1/api/iserver/marketdata/history',
      {
        method: 'GET',
        query: {
          conid,
          period: input.range?.trim() || spec.period,
          bar: spec.bar,
          outsideRth: input.includeExtendedHours === false ? 'false' : 'true'
        }
      }
    )
    if (!res.ok) {
      throw new IbkrClientPortalError(
        'BROKER_API_ERROR',
        `IBKR Client Portal price history failed with HTTP ${res.status}`
      )
    }

    const root = asRecord(res.data) ?? {}
    const rows = Array.isArray(root.data) ? root.data : []
    const bars: BrokerPriceHistoryBar[] = []
    for (const raw of rows) {
      const b = asRecord(raw)
      if (!b) continue
      const ts = toFiniteNumber(b.t)
      const open = toFiniteNumber(b.o)
      const high = toFiniteNumber(b.h)
      const low = toFiniteNumber(b.l)
      const close = toFiniteNumber(b.c)
      if (ts === null || open === null || high === null || low === null || close === null) {
        continue
      }
      const volume = Math.max(0, toFiniteNumber(b.v) ?? 0)
      const iso = new Date(ts).toISOString()
      bars.push({
        timestampMs: Math.trunc(ts),
        time:
          input.interval === '1d' || input.interval === '1w' || input.interval === '1mo'
            ? iso.slice(0, 10)
            : iso,
        open,
        high,
        low,
        close,
        volume
      })
    }
    bars.sort((a, b) => a.timestampMs - b.timestampMs)

    return {
      provider: 'ibkr',
      symbol,
      interval: input.interval,
      currency: 'USD',
      bars,
      fetchedAt: this.nowProvider().toISOString(),
      mode: 'real',
      sourceNote: 'IBKR Client Portal /iserver/marketdata/history'
    }
  }

  public async getOptionChain(input: GetBrokerOptionChainInput): Promise<BrokerOptionChainSnapshot> {
    const symbol = input.symbol.trim().toUpperCase()
    if (!symbol) {
      throw new IbkrClientPortalError('VALIDATION_ERROR', 'Option chain symbol is required')
    }

    // Step 1: /iserver/secdef/search -> resolve underlying conid & available OPT expiration months
    const searchRes = await this.requestJson<unknown>('/v1/api/iserver/secdef/search', {
      method: 'GET',
      query: { symbol }
    })
    if (!searchRes.ok || !Array.isArray(searchRes.data) || searchRes.data.length === 0) {
      throw new IbkrClientPortalError(
        'BROKER_API_ERROR',
        `IBKR option chain search failed for "${symbol}" (HTTP ${searchRes.status})`
      )
    }

    let underlyingConid: string | null = null
    let optMonths: string[] = []
    for (const item of searchRes.data) {
      const rec = asRecord(item)
      if (!rec || rec.conid === undefined || rec.conid === null) continue
      underlyingConid = String(rec.conid)
      const sections = Array.isArray(rec.sections) ? rec.sections : []
      for (const secRaw of sections) {
        const sec = asRecord(secRaw)
        if (String(sec?.secType ?? '').toUpperCase() === 'OPT' && typeof sec?.months === 'string') {
          optMonths = sec.months
            .split(';')
            .map((m) => m.trim().toUpperCase())
            .filter(Boolean)
          break
        }
      }
      if (optMonths.length > 0) break
    }
    if (!underlyingConid) {
      throw new IbkrClientPortalError(
        'VALIDATION_ERROR',
        `Unable to resolve IBKR underlying conid for "${symbol}"`
      )
    }

    const now = this.nowProvider()
    if (optMonths.length === 0) {
      const monthNames = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC']
      const yr2 = String(now.getUTCFullYear()).slice(-2)
      optMonths = [`${monthNames[now.getUTCMonth()]}${yr2}`]
    }
    const targetMonth = optMonths[0]

    // Underlying snapshot for ATM strike centering
    let underlyingPrice: number | null = null
    try {
      const uQuotes = await this.getLiveQuote([underlyingConid])
      underlyingPrice = uQuotes[0]?.lastPrice ?? null
    } catch {
      underlyingPrice = null
    }

    // Step 2: /iserver/secdef/strikes -> fetch available call & put strikes
    const strikesRes = await this.requestJson<Record<string, unknown>>(
      '/v1/api/iserver/secdef/strikes',
      {
        method: 'GET',
        query: {
          conid: underlyingConid,
          sectype: 'OPT',
          month: targetMonth
        }
      }
    )
    if (!strikesRes.ok) {
      throw new IbkrClientPortalError(
        'BROKER_API_ERROR',
        `IBKR option strikes lookup failed with HTTP ${strikesRes.status}`
      )
    }

    const strikesRoot = asRecord(strikesRes.data) ?? {}
    const strikeCount = Math.max(1, Math.min(16, input.strikeCount ?? 6))
    const contractType = input.contractType ?? 'ALL'

    const selectStrikes = (rawList: unknown): number[] => {
      const nums = (Array.isArray(rawList) ? rawList : [])
        .map((v) => toFiniteNumber(v))
        .filter((v): v is number => v !== null && v > 0)
        .sort((a, b) => a - b)
      if (nums.length <= strikeCount) return nums
      if (underlyingPrice !== null && underlyingPrice > 0) {
        return [...nums]
          .sort((a, b) => Math.abs(a - underlyingPrice!) - Math.abs(b - underlyingPrice!))
          .slice(0, strikeCount)
          .sort((a, b) => a - b)
      }
      const start = Math.max(0, Math.floor((nums.length - strikeCount) / 2))
      return nums.slice(start, start + strikeCount)
    }

    const callStrikes = contractType === 'PUT' ? [] : selectStrikes(strikesRoot.call)
    const putStrikes = contractType === 'CALL' ? [] : selectStrikes(strikesRoot.put)

    interface ResolvedOptMeta {
      conid: string
      contractSymbol: string
      putCall: 'CALL' | 'PUT'
      expirationDate: string
      strike: number
    }

    const resolvedContracts: ResolvedOptMeta[] = []
    const expirationSet = new Set<string>()

    // Step 3: /iserver/secdef/info -> resolve option contract conids
    const infoJobs: Array<{ strike: number; right: 'C' | 'P'; putCall: 'CALL' | 'PUT' }> = [
      ...callStrikes.map((strike) => ({ strike, right: 'C' as const, putCall: 'CALL' as const })),
      ...putStrikes.map((strike) => ({ strike, right: 'P' as const, putCall: 'PUT' as const }))
    ]

    for (const job of infoJobs) {
      const infoRes = await this.requestJson<unknown>('/v1/api/iserver/secdef/info', {
        method: 'GET',
        query: {
          conid: underlyingConid,
          sectype: 'OPT',
          month: targetMonth,
          strike: String(job.strike),
          right: job.right
        }
      })
      if (!infoRes.ok) continue
      const rows = Array.isArray(infoRes.data) ? infoRes.data : [infoRes.data]
      for (const rawRow of rows) {
        const rec = asRecord(rawRow)
        if (!rec || rec.conid === undefined || rec.conid === null) continue
        const rawMat = String(rec.maturityDate ?? '').replace(/[^0-9-]/g, '')
        const expDate =
          rawMat.length === 8
            ? `${rawMat.slice(0, 4)}-${rawMat.slice(4, 6)}-${rawMat.slice(6, 8)}`
            : rawMat || now.toISOString().slice(0, 10)
        expirationSet.add(expDate)
        resolvedContracts.push({
          conid: String(rec.conid),
          contractSymbol: String(
            rec.localSymbol ?? rec.desc2 ?? `${symbol}_${expDate}_${job.putCall}_${job.strike}`
          ).trim(),
          putCall: job.putCall,
          expirationDate: expDate,
          strike: toFiniteNumber(rec.strike) ?? job.strike
        })
        break
      }
    }

    // Step 4: /iserver/marketdata/snapshot -> fetch Greeks, IV, Bid/Ask/Mark/Volume/OpenInterest
    const snapshotByConid = new Map<string, Record<string, unknown>>()
    if (resolvedContracts.length > 0) {
      const snapRes = await this.requestJson<unknown>('/v1/api/iserver/marketdata/snapshot', {
        method: 'GET',
        query: {
          conids: resolvedContracts.map((c) => c.conid).join(','),
          fields: '31,84,86,87,7308,7309,7310,7311,7633,7638'
        }
      })
      if (snapRes.ok && Array.isArray(snapRes.data)) {
        for (const raw of snapRes.data) {
          const rec = asRecord(raw)
          if (rec && rec.conid !== undefined && rec.conid !== null) {
            snapshotByConid.set(String(rec.conid), rec)
          }
        }
      }
    }

    const parseOptNum = (raw: unknown): number | null => {
      if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null
      if (typeof raw !== 'string') return null
      const cleaned = raw.trim().replace(/^[A-Za-z]+/, '').replace(/%$/, '').replace(/,/g, '')
      return toFiniteNumber(cleaned)
    }

    const calls: BrokerOptionChainContract[] = []
    const puts: BrokerOptionChainContract[] = []

    for (const meta of resolvedContracts) {
      const snap = snapshotByConid.get(meta.conid) ?? {}
      const bid = parseOptNum(snap['84'])
      const ask = parseOptNum(snap['86'])
      const last = parseOptNum(snap['31'])
      const mark =
        bid !== null && ask !== null ? Math.round(((bid + ask) / 2) * 10_000) / 10_000 : last
      const rawIv = parseOptNum(snap['7633'])
      const impliedVolatility = rawIv !== null ? (rawIv > 5 ? rawIv / 100 : rawIv) : null
      const dteDays = Math.max(0, computeOptionDteDays(meta.expirationDate, now) ?? 0)
      const inTheMoney =
        underlyingPrice !== null
          ? meta.putCall === 'CALL'
            ? underlyingPrice > meta.strike
            : underlyingPrice < meta.strike
          : false

      const contract: BrokerOptionChainContract = {
        contractSymbol: meta.contractSymbol,
        underlyingSymbol: symbol,
        putCall: meta.putCall,
        expirationDate: meta.expirationDate,
        dteDays,
        strike: meta.strike,
        bid,
        ask,
        last,
        mark,
        volume: parseOptNum(snap['87']),
        openInterest: parseOptNum(snap['7638']),
        delta: parseOptNum(snap['7308']),
        gamma: parseOptNum(snap['7309']),
        theta: parseOptNum(snap['7310']),
        vega: parseOptNum(snap['7311']),
        impliedVolatility,
        inTheMoney
      }
      if (meta.putCall === 'CALL') calls.push(contract)
      else puts.push(contract)
    }

    return {
      provider: 'ibkr',
      underlyingSymbol: symbol,
      underlyingPrice,
      currency: 'USD',
      fetchedAt: now.toISOString(),
      expirations: Array.from(expirationSet).sort(),
      calls,
      puts,
      mode: 'real'
    }
  }

  public async previewOrder(
    accountId: string,
    intent: BrokerOrderIntentInput,
    options?: { skipMarketDataPrewarm?: boolean }
  ): Promise<BrokerOrderWhatIfPreview> {
    const startedGen = this.gatewayGeneration
    const startedTransport = this.getTransportSnapshot()
    const assertPreviewGatewayUnchanged = () => {
      if (this.gatewayGeneration !== startedGen || this.getTransportSnapshot() !== startedTransport) {
        throw new IbkrClientPortalError(
          'BROKER_SESSION_CHANGED',
          'IBKR Client Portal Gateway configuration changed while What-If preview was in flight'
        )
      }
    }

    const safeAcct = assertSafePathSegment(accountId, 'accountId')
    const symbol = intent.symbol.trim().toUpperCase()
    const resolvedContract =
      intent.conid
        ? null
        : await this.resolveContract(symbol, 'STK')
    assertPreviewGatewayUnchanged()
    const conid = intent.conid ?? resolvedContract?.conid ?? null
    if (!conid) {
      throw new IbkrClientPortalError(
        'VALIDATION_ERROR',
        `Unable to resolve unambiguous IBKR STK contract ID (conid) for symbol "${symbol}"`
      )
    }

    // Official IBKR Client Portal prerequisite: prime market data snapshot before What-If preview
    // (skipped cleanly when user disabled the `quotes` readable scope).
    if (options?.skipMarketDataPrewarm !== true) {
      try {
        await this.requestJson<unknown>('/v1/api/iserver/marketdata/snapshot', {
          method: 'GET',
          query: {
            conids: conid,
            fields: '31'
          }
        })
      } catch (err) {
        if (err instanceof IbkrClientPortalError && err.code === 'BROKER_SESSION_CHANGED') {
          throw err
        }
        // Non-fatal pre-warm; proceed to what-if endpoint which will report authoritative error if unavailable
      }
      assertPreviewGatewayUnchanged()
    }

    const side: BrokerLiveOrderSide =
      intent.side ?? (intent.action === 'SELL' ? 'SELL' : 'BUY')
    const orderType: BrokerLiveOrderType = intent.orderType ?? 'LMT'
    const tif: BrokerLiveOrderTif = intent.tif ?? 'DAY'
    const quantity = intent.quantity ?? 0
    if (intent.currency && resolvedContract?.currency && intent.currency !== resolvedContract.currency) {
      throw new IbkrClientPortalError(
        'VALIDATION_ERROR',
        `Order currency "${intent.currency}" conflicts with verified IBKR contract currency "${resolvedContract.currency}" for "${symbol}"`
      )
    }
    // Frozen contract currency is ALWAYS checked even when `intent.conid` was pre-resolved!
    const expectedCurrency: CurrencyCode = resolvedContract?.currency ?? intent.currency ?? 'USD'
    const currency: CurrencyCode = expectedCurrency

    const orderBody = {
      orders: [
        {
          acctId: safeAcct,
          conid: Number.parseInt(conid, 10) || conid,
          orderType: mapIbkrOrderType(orderType),
          side,
          tif,
          quantity,
          ...buildIbkrOrderPriceFields(orderType, intent.limitPrice, intent.stopPrice)
        }
      ]
    }

    assertPreviewGatewayUnchanged()
    const res = await this.requestJson<Record<string, unknown>>(
      `/v1/api/iserver/account/${safeAcct}/orders/whatif`,
      {
        method: 'POST',
        body: orderBody
      }
    )
    assertPreviewGatewayUnchanged()
    if (!res.ok) {
      throw new IbkrClientPortalError(
        'BROKER_API_ERROR',
        `IBKR What-If order preview failed with HTTP ${res.status}`
      )
    }

    const businessErr = extractIbkrBusinessError(res.data)
    if (businessErr) {
      throw new IbkrClientPortalError(
        'BROKER_API_ERROR',
        `IBKR What-If order preview rejected: ${businessErr}`
      )
    }

    const data = asRecord(res.data)
    if (!data || Object.keys(data).length === 0) {
      throw new IbkrClientPortalError(
        'BROKER_API_ERROR',
        'IBKR What-If order preview returned an empty payload'
      )
    }

    const amountRec = asRecord(data.amount) ?? {}
    const equityRec = asRecord(data.equity) ?? {}
    const initMarginRec = asRecord(data.initial) ?? {}

    const assertWhatIfFieldCurrency = (
      fieldName: string,
      parsed: ParsedIbkrMonetaryField | null
    ): void => {
      if (!parsed || !parsed.unit || parsed.unit.length !== 3) return
      const upperUnit = parsed.unit.toUpperCase()
      const normalized = normalizeBrokerCurrency(upperUnit)
      if (!normalized || normalized !== expectedCurrency) {
        throw new IbkrClientPortalError(
          'BROKER_API_ERROR',
          `IBKR What-If ${fieldName} currency "${upperUnit}" conflicts with verified contract currency "${expectedCurrency}"`
        )
      }
    }

    const parsedAmount = parseIbkrMonetaryField(amountRec.amount)
    if (!parsedAmount || !Number.isFinite(parsedAmount.value) || parsedAmount.value <= 0) {
      throw new IbkrClientPortalError(
        'BROKER_API_ERROR',
        'IBKR What-If order preview returned missing or unparseable amount field'
      )
    }
    assertWhatIfFieldCurrency('amount', parsedAmount)

    const hasCommissionRaw =
      amountRec.commission !== undefined &&
      amountRec.commission !== null &&
      String(amountRec.commission).trim().length > 0
    const parsedCommission = parseIbkrMonetaryField(amountRec.commission)
    if (hasCommissionRaw && !parsedCommission) {
      throw new IbkrClientPortalError(
        'BROKER_API_ERROR',
        'IBKR What-If order preview returned unparseable commission field'
      )
    }
    assertWhatIfFieldCurrency('commission', parsedCommission)

    const hasTotalRaw =
      amountRec.total !== undefined &&
      amountRec.total !== null &&
      String(amountRec.total).trim().length > 0
    const parsedTotal = parseIbkrMonetaryField(amountRec.total)
    if (hasTotalRaw && !parsedTotal) {
      throw new IbkrClientPortalError(
        'BROKER_API_ERROR',
        'IBKR What-If order preview returned unparseable total field'
      )
    }
    assertWhatIfFieldCurrency('total', parsedTotal)

    const parsedMarginChange = parseIbkrMonetaryField(initMarginRec.change)
    assertWhatIfFieldCurrency('initial.change', parsedMarginChange)
    const parsedEquityChange = parseIbkrMonetaryField(equityRec.change)
    assertWhatIfFieldCurrency('equity.change', parsedEquityChange)

    const estimatedAmountMajor = parsedAmount.value
    // Keep unknown commission explicitly `null` (never substitute $0 or $1!)
    const commissionMajor: number | null = parsedCommission ? parsedCommission.value : null
    const totalMajor = parsedTotal
      ? parsedTotal.value
      : estimatedAmountMajor + (commissionMajor ?? 0)
    const marginChangeMajor = parsedMarginChange?.value ?? null
    const equityChangeMajor = parsedEquityChange?.value ?? null

    const warnings: string[] = []
    const pushWarnValue = (rawWarn: unknown): void => {
      if (typeof rawWarn === 'string' && rawWarn.trim()) {
        warnings.push(rawWarn.trim())
      } else if (Array.isArray(rawWarn)) {
        for (const item of rawWarn) {
          if (typeof item === 'string' && item.trim()) {
            warnings.push(item.trim())
          }
        }
      }
    }
    pushWarnValue(data.warn)
    pushWarnValue(data.warning)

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
      estimatedCommissionMinor:
        commissionMajor !== null ? toMinor(commissionMajor, currency) : null,
      estimatedTotalCostMinor: toMinor(totalMajor, currency),
      marginImpactMinor:
        marginChangeMajor !== null ? toMinor(marginChangeMajor, currency) : null,
      equityWithLoanChangeMinor:
        equityChangeMajor !== null ? toMinor(equityChangeMajor, currency) : null,
      buyingPowerAfterMinor: null,
      currentPositionWeightPct: null,
      postTradePositionWeightPct: null,
      weightDeltaPct: null,
      weightImpactStatus: 'unassessed',
      weightImpactReasonCode: null,
      warnings,
      resolvedConid: conid,
      resolvedExchange: resolvedContract?.exchange ?? null,
      resolvedCurrency: resolvedContract?.currency ?? currency,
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
    const conid = intent.conid ?? (await this.resolveConid(symbol, 'STK'))
    if (!conid) {
      throw new IbkrClientPortalError(
        'VALIDATION_ERROR',
        `Unable to resolve unambiguous IBKR STK contract ID (conid) for symbol "${symbol}"`
      )
    }
    const side: BrokerLiveOrderSide =
      intent.side ?? (intent.action === 'SELL' ? 'SELL' : 'BUY')
    const orderType: BrokerLiveOrderType = intent.orderType ?? 'LMT'
    const tif: BrokerLiveOrderTif = intent.tif ?? 'DAY'
    const quantity = intent.quantity ?? 0

    const res = await this.requestJson<unknown>(`/v1/api/iserver/account/${safeAcct}/orders`, {
      method: 'POST',
      isMutation: true,
      body: {
        orders: [
          {
            acctId: safeAcct,
            conid: Number.parseInt(conid, 10) || conid,
            orderType: mapIbkrOrderType(orderType),
            side,
            tif,
            quantity,
            ...buildIbkrOrderPriceFields(orderType, intent.limitPrice, intent.stopPrice)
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

    const businessErr = extractIbkrBusinessError(res.data)
    if (businessErr) {
      throw new IbkrClientPortalError(
        'BROKER_API_ERROR',
        `IBKR placeOrder rejected: ${businessErr}`
      )
    }

    const first = Array.isArray(res.data) ? asRecord(res.data[0]) : asRecord(res.data)
    return classifyIbkrOrderSubmissionResponse(
      first,
      'placeOrder',
      'Order submitted to IBKR Client Portal Gateway'
    )
  }

  public async confirmOrderReply(replyId: string): Promise<IbkrOrderSubmissionReceipt> {
    const safeReplyId = assertSafePathSegment(replyId, 'replyId')
    const confirmRes = await this.requestJson<unknown>(`/v1/api/iserver/reply/${safeReplyId}`, {
      method: 'POST',
      isMutation: true,
      body: { confirmed: true }
    })
    if (!confirmRes.ok) {
      throw new IbkrClientPortalError(
        'BROKER_API_ERROR',
        `IBKR order reply confirmation failed with HTTP ${confirmRes.status}`
      )
    }
    const businessErr = extractIbkrBusinessError(confirmRes.data)
    if (businessErr) {
      throw new IbkrClientPortalError(
        'BROKER_API_ERROR',
        `IBKR order reply confirmation rejected: ${businessErr}`
      )
    }
    const first = Array.isArray(confirmRes.data)
      ? asRecord(confirmRes.data[0])
      : asRecord(confirmRes.data)
    return classifyIbkrOrderSubmissionResponse(
      first,
      'confirmOrderReply',
      'IBKR order confirmation submitted'
    )
  }

  public async replaceOrder(
    accountId: string,
    orderId: string,
    intent: BrokerOrderIntentInput
  ): Promise<IbkrOrderSubmissionReceipt> {
    const safeAcct = assertSafePathSegment(accountId, 'accountId')
    const safeOrderId = assertValidIbkrSingleOrderId(orderId)
    const symbol = intent.symbol.trim().toUpperCase()
    const rawConid = intent.conid ? intent.conid.trim() : ''
    const conid = /^[1-9]\d*$/.test(rawConid)
      ? rawConid
      : await this.resolveConid(symbol, 'STK')
    if (!conid) {
      throw new IbkrClientPortalError(
        'VALIDATION_ERROR',
        `IBKR replaceOrder requires a verified positive numeric conid for "${symbol}"`
      )
    }
    // NEVER default missing replaceOrder side to 'BUY'!
    if (intent.side !== 'BUY' && intent.side !== 'SELL') {
      throw new IbkrClientPortalError(
        'VALIDATION_ERROR',
        'IBKR replaceOrder requires an explicit verified order side (BUY or SELL)'
      )
    }
    const side: BrokerLiveOrderSide = intent.side
    const orderType: BrokerLiveOrderType = intent.orderType ?? 'LMT'
    const tif: BrokerLiveOrderTif = intent.tif ?? 'DAY'

    const res = await this.requestJson<unknown>(
      `/v1/api/iserver/account/${safeAcct}/order/${safeOrderId}`,
      {
        method: 'POST',
        isMutation: true,
        body: {
          acctId: safeAcct,
          conid: Number.parseInt(conid, 10) || conid,
          orderType: mapIbkrOrderType(orderType),
          side,
          tif,
          quantity: intent.quantity ?? 0,
          ...buildIbkrOrderPriceFields(orderType, intent.limitPrice, intent.stopPrice)
        }
      }
    )
    if (!res.ok) {
      throw new IbkrClientPortalError(
        'BROKER_API_ERROR',
        `IBKR replaceOrder failed for ${safeOrderId} with HTTP ${res.status}`
      )
    }
    const businessErr = extractIbkrBusinessError(res.data)
    if (businessErr) {
      throw new IbkrClientPortalError(
        'BROKER_API_ERROR',
        `IBKR replaceOrder rejected: ${businessErr}`
      )
    }
    const first = Array.isArray(res.data) ? asRecord(res.data[0]) : asRecord(res.data)
    return classifyIbkrOrderSubmissionResponse(
      first,
      'replaceOrder',
      `Order ${safeOrderId} replacement submitted to IBKR Client Portal Gateway`
    )
  }

  public async cancelOrder(
    accountId: string,
    orderId: string
  ): Promise<IbkrOrderSubmissionReceipt> {
    const safeAcct = assertSafePathSegment(accountId, 'accountId')
    const safeOrderId = assertValidIbkrSingleOrderId(orderId)
    const res = await this.requestJson<Record<string, unknown>>(
      `/v1/api/iserver/account/${safeAcct}/order/${safeOrderId}`,
      { method: 'DELETE', isMutation: true }
    )
    if (!res.ok) {
      throw new IbkrClientPortalError(
        'BROKER_API_ERROR',
        `IBKR cancelOrder failed for ${safeOrderId} with HTTP ${res.status}`
      )
    }
    const businessErr = extractIbkrBusinessError(res.data)
    if (businessErr) {
      throw new IbkrClientPortalError(
        'BROKER_API_ERROR',
        `IBKR cancelOrder rejected: ${businessErr}`
      )
    }
    const rec = asRecord(res.data)
    if (!rec || Object.keys(rec).length === 0) {
      return {
        orderId: safeOrderId,
        status: 'UNKNOWN',
        message: `IBKR cancelOrder returned an empty payload for order ${safeOrderId}; reconcile working orders to confirm cancellation`
      }
    }

    const returnedOrderIdRaw = rec.order_id ?? rec.orderId
    if (
      returnedOrderIdRaw !== undefined &&
      returnedOrderIdRaw !== null &&
      String(returnedOrderIdRaw).trim().length > 0 &&
      String(returnedOrderIdRaw).trim() !== safeOrderId
    ) {
      throw new IbkrClientPortalError(
        'BROKER_API_ERROR',
        `IBKR cancelOrder response order_id "${String(returnedOrderIdRaw).trim()}" does not match requested order "${safeOrderId}"`
      )
    }

    const rawMsg = typeof rec.msg === 'string' ? rec.msg.trim() : ''
    const rawStatus =
      typeof rec.order_status === 'string'
        ? rec.order_status.trim()
        : typeof rec.status === 'string'
          ? rec.status.trim()
          : ''
    const combined = `${rawStatus} ${rawMsg}`.trim()

    let honestStatus: 'CANCELLED' | 'CANCEL_REQUESTED' | 'UNKNOWN' = 'UNKNOWN'
    if (
      /^(?:cancelled|canceled)$/i.test(rawStatus) ||
      /^(?:cancelled|canceled)$/i.test(rawMsg) ||
      /(?:order\s+(?:is\s+|was\s+)?cancell?ed|cancell?ed\s+successfully)/i.test(rawMsg)
    ) {
      honestStatus = 'CANCELLED'
    } else if (
      /(?:pending\s*cancel|cancel\s*requested|request\s*(?:was\s+)?submitted|order\s+was\s+submitted|cancellation\s+request|submitted)/i.test(
        combined
      ) ||
      (rawMsg.length > 0 && /cancel/i.test(rawMsg))
    ) {
      honestStatus = 'CANCEL_REQUESTED'
    }

    return {
      orderId: safeOrderId,
      status: honestStatus,
      message:
        rawMsg ||
        (honestStatus === 'CANCELLED'
          ? `IBKR confirmed cancellation for order ${safeOrderId}`
          : honestStatus === 'CANCEL_REQUESTED'
            ? `Cancellation request submitted for IBKR order ${safeOrderId}`
            : `IBKR cancelOrder status for ${safeOrderId} is unverified; reconcile working orders`)
    }
  }
}
