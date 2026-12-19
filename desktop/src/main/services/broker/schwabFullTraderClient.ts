// Official Charles Schwab Trader & Market Data API Client (v1.9.1).
// Strictly allows ONLY `https://api.schwabapi.com` (fail-closed SSRF guard, zero redirects,
// default port 443 only, zero embedded credentials).
// Reuses DPAPI-encrypted OAuth 2.0 tokens via an internal token provider (`BrokerSyncService`).
// NEVER logs or exposes access/refresh tokens in return values or error messages.

import { APP_USER_AGENT } from '../../appVersion'
import { BrokerWriteUnknownError } from './brokerWriteError'
import type {
  BrokerFundamentalItem,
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
  BrokerMarketHoursItem,
  BrokerMoverItem,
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
  SchwabMoverIndex
} from '../../../shared/types/domain'
import {
  classifyOptionDteBucket,
  convertMinorToBaseMinor
} from '../../../shared/engine/brokerLiveAnalytics'
import {
  computeOptionDteDays,
  normalizeBrokerCurrency,
  parseOccOptionSymbol
} from '../../../shared/engine/brokerSyncParsers'
import { QTY_SCALE, currencyMinorFactor } from '../../../shared/engine/money'
import type { ElectronSessionLike } from '../quotes/sessionClient'

export const SCHWAB_OFFICIAL_API_HOST = 'api.schwabapi.com' as const
export const SCHWAB_OFFICIAL_API_ORIGIN = 'https://api.schwabapi.com' as const

const MAX_SCHWAB_RESPONSE_BYTES = 15 * 1024 * 1024 // 15 MiB
const DEFAULT_SCHWAB_TIMEOUT_MS = 20_000
const REDIRECT_STATUS_CODES = new Set([301, 302, 303, 307, 308])
const SAFE_SCHWAB_SEGMENT_PATTERN = /^[A-Za-z0-9._~-]{1,256}$/

export type SchwabTraderErrorCode =
  | 'ORDER_LIMIT_ZERO_LOCKED'
  | 'SSRF_BLOCKED'
  | 'VALIDATION_ERROR'
  | 'BROKER_NOT_CONFIGURED'
  | 'BROKER_API_ERROR'

export class SchwabFullTraderError extends Error {
  public readonly code: SchwabTraderErrorCode

  constructor(code: SchwabTraderErrorCode, message: string, cause?: unknown) {
    super(message)
    this.name = 'SchwabFullTraderError'
    this.code = code
    if (cause !== undefined) {
      ;(this as { cause?: unknown }).cause = cause
    }
  }
}

export interface SchwabTokenProvider {
  getValidSchwabAccessToken: (options?: {
    forceRefresh?: boolean
  }) => Promise<{
    accessToken: string
    expiresAt: string | null
    accountHash: string | null
  }>
  getSchwabAccountHash: () => string | null
  /** Optional monotonic credential generation counter incremented on Schwab credential clear/rotation. */
  getSchwabCredentialGeneration?: () => number
}

export interface SchwabFetchResponseLike {
  ok: boolean
  status: number
  headers?: { get: (name: string) => string | null } | Headers
  text: () => Promise<string>
}

export type SchwabFetchFn = (
  url: string,
  init: {
    method: 'GET' | 'POST' | 'PUT' | 'DELETE'
    headers?: Record<string, string>
    body?: string
    redirect: 'manual'
    signal?: AbortSignal
  }
) => Promise<SchwabFetchResponseLike>

export interface SchwabFullTraderClientOptions {
  tokenProvider: SchwabTokenProvider
  session?: ElectronSessionLike | null
  fetchImpl?: SchwabFetchFn
  timeoutMs?: number
  nowProvider?: () => Date
  /** Optional final write-gate lock check evaluated immediately before every mutating HTTP request (incl. 401 retry). */
  getReadOnlyLock?: () => boolean
  /** Optional connection session version check evaluated immediately before every mutating HTTP request (incl. 401 retry). */
  getSessionVersion?: () => number
}

export interface SchwabOrderSubmissionReceipt {
  orderId: string
  status: string
  message: string
}

/**
 * Validates that every Charles Schwab Trader / Market Data API URL strictly targets
 * `https://api.schwabapi.com` on default HTTPS port 443 with zero embedded credentials.
 */
export function validateSchwabOfficialApiUrl(rawUrl: string): URL {
  const trimmed = rawUrl.trim()
  if (trimmed.length === 0) {
    throw new SchwabFullTraderError('SSRF_BLOCKED', 'Charles Schwab API URL cannot be empty')
  }

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new SchwabFullTraderError('SSRF_BLOCKED', 'Invalid Charles Schwab API URL')
  }

  if (parsed.protocol !== 'https:') {
    throw new SchwabFullTraderError(
      'SSRF_BLOCKED',
      `Charles Schwab API requires https://, got "${parsed.protocol}"`
    )
  }

  if (parsed.username !== '' || parsed.password !== '') {
    throw new SchwabFullTraderError(
      'SSRF_BLOCKED',
      'Embedded credentials in Charles Schwab API URL are forbidden'
    )
  }

  if (parsed.port !== '') {
    throw new SchwabFullTraderError(
      'SSRF_BLOCKED',
      `Custom port "${parsed.port}" is forbidden for Charles Schwab API`
    )
  }

  const host = parsed.hostname.toLowerCase()
  if (host !== SCHWAB_OFFICIAL_API_HOST) {
    throw new SchwabFullTraderError(
      'SSRF_BLOCKED',
      `Host "${host}" rejected; strictly ${SCHWAB_OFFICIAL_API_HOST} is permitted`
    )
  }

  return parsed
}

function assertSafeSchwabSegment(value: string, label: string): string {
  const trimmed = value.trim()
  if (!SAFE_SCHWAB_SEGMENT_PATTERN.test(trimmed)) {
    throw new SchwabFullTraderError(
      'VALIDATION_ERROR',
      `Invalid Charles Schwab ${label}: forbidden characters or invalid length`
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
    const n = Number(cleaned)
    return Number.isFinite(n) ? n : null
  }
  return null
}

function toMinor(major: number, currency: CurrencyCode): number {
  if (!Number.isFinite(major)) return 0
  return Math.round(major * currencyMinorFactor(currency))
}

function mapSchwabOrderType(orderType: BrokerLiveOrderType): string {
  switch (orderType) {
    case 'MKT':
      return 'MARKET'
    case 'LMT':
      return 'LIMIT'
    case 'STP':
      return 'STOP'
    case 'STP_LMT':
      return 'STOP_LIMIT'
  }
}

function normalizeSchwabOrderType(raw: string | undefined): BrokerLiveOrderType {
  const upper = (raw ?? '').trim().toUpperCase()
  if (upper === 'MARKET' || upper === 'MKT') return 'MKT'
  if (upper === 'STOP' || upper === 'STP') return 'STP'
  if (upper === 'STOP_LIMIT' || upper === 'STP_LMT') return 'STP_LMT'
  return 'LMT'
}

function mapSchwabDuration(tif: BrokerLiveOrderTif): string {
  switch (tif) {
    case 'GTC':
      return 'GOOD_TILL_CANCEL'
    case 'IOC':
      return 'IMMEDIATE_OR_CANCEL'
    case 'DAY':
    default:
      return 'DAY'
  }
}

function normalizeSchwabDuration(raw: string | undefined): BrokerLiveOrderTif {
  const upper = (raw ?? '').trim().toUpperCase()
  if (upper === 'GOOD_TILL_CANCEL' || upper === 'GTC') return 'GTC'
  if (upper === 'IMMEDIATE_OR_CANCEL' || upper === 'IOC' || upper === 'FILL_OR_KILL') return 'IOC'
  return 'DAY'
}

const SCHWAB_WORKING_STATUSES = new Set([
  'WORKING',
  'ACCEPTED',
  'QUEUED',
  'AWAITING_PARENT_ORDER',
  'AWAITING_CONDITION',
  'AWAITING_MANUAL_REVIEW',
  'AWAITING_UR_OUT',
  'AWAITING_RELEASE_TIME'
])
const SCHWAB_PENDING_SUBMIT_STATUSES = new Set([
  'PENDING_ACTIVATION',
  'PENDING_ACKNOWLEDGEMENT',
  'PENDING_RECALL'
])
const SCHWAB_CANCELLED_STATUSES = new Set(['CANCELED', 'CANCELLED'])
const SCHWAB_REJECTED_STATUSES = new Set(['REJECTED', 'EXPIRED'])

function normalizeSchwabOrderStatus(raw: string | undefined): BrokerLiveOrderStatus {
  const upper = (raw ?? '').trim().toUpperCase()
  if (!upper) return 'UNKNOWN'
  if (SCHWAB_CANCELLED_STATUSES.has(upper)) return 'CANCELLED'
  if (upper === 'PENDING_CANCEL' || upper === 'PENDING_REPLACE' || upper === 'REPLACED') return upper
  if (SCHWAB_REJECTED_STATUSES.has(upper)) return 'REJECTED'
  if (upper === 'FILLED') return 'FILLED'
  if (upper === 'PARTIALLY_FILLED') return 'PARTIALLY_FILLED'
  if (SCHWAB_PENDING_SUBMIT_STATUSES.has(upper)) return 'PENDING_SUBMIT'
  if (SCHWAB_WORKING_STATUSES.has(upper)) return 'WORKING'
  return 'UNKNOWN'
}

function buildSchwabEquityOrderBody(intent: BrokerOrderIntentInput): Record<string, unknown> {
  const symbol = intent.symbol.trim().toUpperCase()
  if (intent.currency && intent.currency !== 'USD') {
    throw new SchwabFullTraderError('VALIDATION_ERROR', 'Schwab equity orders require USD.')
  }
  if (intent.action === 'REPLACE' && intent.side !== 'BUY' && intent.side !== 'SELL') {
    throw new SchwabFullTraderError(
      'VALIDATION_ERROR',
      'Charles Schwab replaceOrder requires an explicit verified order side (BUY or SELL)'
    )
  }
  const side: BrokerLiveOrderSide = intent.side ?? (intent.action === 'SELL' ? 'SELL' : 'BUY')
  const orderType: BrokerLiveOrderType = intent.orderType ?? 'LMT'
  const tif: BrokerLiveOrderTif = intent.tif ?? 'DAY'
  const quantity = intent.quantity ?? 0

  return {
    orderType: mapSchwabOrderType(orderType),
    session: 'NORMAL',
    duration: mapSchwabDuration(tif),
    orderStrategyType: 'SINGLE',
    ...(intent.limitPrice !== undefined && intent.limitPrice !== null
      ? { price: Number(intent.limitPrice.toFixed(4)) }
      : {}),
    ...(intent.stopPrice !== undefined && intent.stopPrice !== null
      ? { stopPrice: Number(intent.stopPrice.toFixed(4)) }
      : {}),
    orderLegCollection: [
      {
        instruction: side === 'SELL' ? 'SELL' : 'BUY',
        quantity,
        instrument: {
          symbol,
          assetType: 'EQUITY'
        }
      }
    ]
  }
}

function extractVerifiedSchwabLocationOrderId(
  location: string | null | undefined,
  expectedAccountHash: string
): string | null {
  if (!location || !location.trim()) return null
  let pathname = location.trim()
  if (/^https?:\/\//i.test(pathname)) {
    try {
      const parsed = new URL(pathname)
      if (parsed.hostname.toLowerCase() !== SCHWAB_OFFICIAL_API_HOST) {
        return null
      }
      pathname = parsed.pathname
    } catch {
      return null
    }
  }
  const match = /^\/trader\/v1\/accounts\/([^/?#]+)\/orders\/([A-Za-z0-9._-]+)\/?$/.exec(pathname)
  if (!match) return null
  let pathHash: string
  try {
    pathHash = decodeURIComponent(match[1])
  } catch {
    pathHash = match[1]
  }
  if (pathHash !== expectedAccountHash) return null
  return match[2]
}

export class SchwabFullTraderClient {
  private readonly tokenProvider: SchwabTokenProvider
  private readonly session: ElectronSessionLike | null
  private readonly fetchImpl: SchwabFetchFn | null
  private readonly timeoutMs: number
  private readonly nowProvider: () => Date
  private readonly getReadOnlyLock?: () => boolean
  private readonly getSessionVersion?: () => number
  private readonly activeControllers = new Set<AbortController>()

  constructor(options: SchwabFullTraderClientOptions) {
    this.tokenProvider = options.tokenProvider
    this.session = options.session ?? null
    this.fetchImpl = options.fetchImpl ?? null
    this.timeoutMs = options.timeoutMs ?? DEFAULT_SCHWAB_TIMEOUT_MS
    this.nowProvider = options.nowProvider ?? (() => new Date())
    this.getReadOnlyLock = options.getReadOnlyLock
    this.getSessionVersion = options.getSessionVersion
  }

  public abortAllInFlight(): void {
    for (const ctrl of [...this.activeControllers]) {
      ctrl.abort()
    }
    this.activeControllers.clear()
  }

  private getFetchFn(): SchwabFetchFn {
    if (this.fetchImpl) return this.fetchImpl
    if (this.session) {
      return (u, opts) =>
        this.session!.fetch(u, opts as Parameters<ElectronSessionLike['fetch']>[1])
    }
    return (u, opts) => globalThis.fetch(u, opts)
  }

  private async requestAuthedJson<T = unknown>(
    urlOrPath: string,
    init: {
      method: 'GET' | 'POST' | 'PUT' | 'DELETE'
      body?: unknown
      isMutation?: boolean
    }
  ): Promise<{ status: number; ok: boolean; data: T; headers: Record<string, string | null> }> {
    const rawUrl = urlOrPath.startsWith('http')
      ? urlOrPath
      : `${SCHWAB_OFFICIAL_API_ORIGIN}${urlOrPath.startsWith('/') ? urlOrPath : `/${urlOrPath}`}`
    const validatedUrl = validateSchwabOfficialApiUrl(rawUrl)
    const startCredGen = this.tokenProvider.getSchwabCredentialGeneration?.()
    const startSessionVersion = this.getSessionVersion?.()

    const assertMutationStillAuthorized = () => {
      if (!init.isMutation) return
      if (this.getReadOnlyLock?.()) {
        throw new SchwabFullTraderError(
          'ORDER_LIMIT_ZERO_LOCKED',
          'Broker read-only lock (Order Limit = 0) blocked mutating Charles Schwab request'
        )
      }
      if (
        startCredGen !== undefined &&
        this.tokenProvider.getSchwabCredentialGeneration &&
        this.tokenProvider.getSchwabCredentialGeneration() !== startCredGen
      ) {
        throw new SchwabFullTraderError(
          'BROKER_NOT_CONFIGURED',
          'Charles Schwab credentials changed or were cleared while mutating request was in flight'
        )
      }
      if (
        startSessionVersion !== undefined &&
        this.getSessionVersion &&
        this.getSessionVersion() !== startSessionVersion
      ) {
        throw new SchwabFullTraderError(
          'BROKER_NOT_CONFIGURED',
          'Broker session version changed while mutating Charles Schwab request was in flight'
        )
      }
    }

    assertMutationStillAuthorized()
    const tokenInfo = await this.tokenProvider.getValidSchwabAccessToken()
    const bodyString = init.body !== undefined ? JSON.stringify(init.body) : undefined

    const executeOnce = async (accessToken: string) => {
      assertMutationStillAuthorized()
      const controller = new AbortController()
      this.activeControllers.add(controller)
      const timer = setTimeout(() => controller.abort(), this.timeoutMs)
      try {
        const res = await this.getFetchFn()(validatedUrl.toString(), {
          method: init.method,
          headers: {
            Authorization: `Bearer ${accessToken}`,
            Accept: 'application/json',
            'User-Agent': APP_USER_AGENT,
            ...(bodyString !== undefined ? { 'Content-Type': 'application/json' } : {})
          },
          ...(bodyString !== undefined ? { body: bodyString } : {}),
          redirect: 'manual',
          signal: controller.signal
        })

        if (REDIRECT_STATUS_CODES.has(res.status)) {
          throw new SchwabFullTraderError(
            'SSRF_BLOCKED',
            `Blocked HTTP ${res.status} redirect on Charles Schwab official API endpoint`
          )
        }
        if (init.isMutation && (res.status === 408 || res.status >= 500)) throw new BrokerWriteUnknownError()

        const text = await res.text()
        if (Buffer.byteLength(text, 'utf-8') > MAX_SCHWAB_RESPONSE_BYTES) {
          throw new SchwabFullTraderError(
            'BROKER_API_ERROR',
            `Charles Schwab API response exceeded ${MAX_SCHWAB_RESPONSE_BYTES} bytes`
          )
        }

        let parsed: unknown = null
        if (text.trim().length > 0) {
          try {
            parsed = JSON.parse(text)
          } catch {
            parsed = { raw: text.slice(0, 500) }
          }
        }

        const location =
          res.headers?.get('location') ?? res.headers?.get('Location') ?? null
        return {
          status: res.status,
          ok: res.ok,
          data: parsed as T,
          headers: { location }
        }
      } catch (err) {
        if (err instanceof SchwabFullTraderError) throw err
        if (init.isMutation) throw new BrokerWriteUnknownError()
        throw new SchwabFullTraderError(
          'BROKER_API_ERROR',
          `Charles Schwab API request failed (${validatedUrl.pathname}): ${err instanceof Error ? err.message : 'network error'}`,
          err
        )
      } finally {
        clearTimeout(timer)
        this.activeControllers.delete(controller)
      }
    }

    let first = await executeOnce(tokenInfo.accessToken)
    if (first.status === 401) {
      assertMutationStillAuthorized()
      const refreshed = await this.tokenProvider.getValidSchwabAccessToken({ forceRefresh: true })
      assertMutationStillAuthorized()
      // Refresh the session for future requests, but never replay a broker write.
      if (!init.isMutation) first = await executeOnce(refreshed.accessToken)
    }
    return first
  }

  public async getAccountsAndPositions(options?: {
    baseCurrency?: CurrencyCode
    fxRatesToBase?: Readonly<Record<string, number>>
    includePositions?: boolean
  }): Promise<{
    accounts: BrokerLiveAccountSummary[]
    positions: BrokerLivePosition[]
    optionPositions: BrokerLiveOptionPosition[]
    resolvedAccountHashes: string[]
  }> {
    const baseCurrency = options?.baseCurrency ?? 'USD'
    const fxRatesToBase = options?.fxRatesToBase ?? { USD: 1 }
    const now = this.nowProvider()
    const nowIso = now.toISOString()

    // Fetch accountNumbers mapping if available so accountHash is known cleanly
    const numberToHash = new Map<string, string>()
    try {
      const numRes = await this.requestAuthedJson<unknown>('/trader/v1/accounts/accountNumbers', {
        method: 'GET'
      })
      if (numRes.ok && Array.isArray(numRes.data)) {
        for (const item of numRes.data) {
          const rec = asRecord(item)
          if (typeof rec?.accountNumber === 'string' && typeof rec?.hashValue === 'string') {
            numberToHash.set(rec.accountNumber.trim(), rec.hashValue.trim())
          }
        }
      }
    } catch {
      // Non-fatal; fall back to accountHash from config or securitiesAccount record
    }

    const accountsPath =
      options?.includePositions === false
        ? '/trader/v1/accounts'
        : '/trader/v1/accounts?fields=positions'
    const res = await this.requestAuthedJson<unknown>(accountsPath, {
      method: 'GET'
    })
    if (!res.ok) {
      throw new SchwabFullTraderError(
        'BROKER_API_ERROR',
        `Charles Schwab accounts/positions fetch failed with HTTP ${res.status}`
      )
    }

    const rawAccounts = Array.isArray(res.data)
      ? res.data
      : res.data && typeof res.data === 'object'
        ? [res.data]
        : []

    const accounts: BrokerLiveAccountSummary[] = []
    const positions: BrokerLivePosition[] = []
    const optionPositions: BrokerLiveOptionPosition[] = []
    const resolvedAccountHashes: string[] = []

    for (const rawItem of rawAccounts) {
      const wrapper = asRecord(rawItem)
      if (!wrapper) continue
      const secAcct = asRecord(wrapper.securitiesAccount) ?? wrapper
      const accountNumber = String(secAcct.accountNumber ?? 'SCHWAB').trim()
      // Match accountNumber -> hashValue strictly per account; NEVER fall back to a global single hash or raw accountNumber
      const verifiedHash =
        (typeof wrapper.hashValue === 'string' && wrapper.hashValue.trim()) ||
        (typeof secAcct.hashValue === 'string' && secAcct.hashValue.trim()) ||
        numberToHash.get(accountNumber) ||
        ''
      const isTradable = verifiedHash.length > 0 && SAFE_SCHWAB_SEGMENT_PATTERN.test(verifiedHash)
      const accountHash = isTradable ? verifiedHash : ''
      const maskedSuffix = accountNumber.length > 4 ? accountNumber.slice(-4) : 'xxxx'
      // NEVER expose raw accountNumber as accountId when verified accountHash mapping is absent
      const accountRef = isTradable ? accountHash : `unverified:schwab_***${maskedSuffix}`

      if (isTradable) {
        resolvedAccountHashes.push(accountHash)
      }

      const balances = asRecord(secAcct.currentBalances) ?? asRecord(secAcct.initialBalances) ?? {}
      const currency: CurrencyCode =
        normalizeBrokerCurrency(String(balances.currency ?? 'USD'), 'USD') ?? 'USD'
      const netLiq =
        toFiniteNumber(balances.liquidationValue) ?? toFiniteNumber(balances.equity) ?? 0
      const cash =
        toFiniteNumber(balances.cashBalance) ??
        toFiniteNumber(balances.totalCash) ??
        toFiniteNumber(balances.availableFunds) ??
        0
      const buyingPower =
        toFiniteNumber(balances.buyingPower) ??
        toFiniteNumber(balances.buyingPowerNonMarginableTrade) ??
        cash
      const equityWithLoan = toFiniteNumber(balances.equity) ?? netLiq
      const maintMargin = toFiniteNumber(balances.maintenanceRequirement) ?? 0
      const initMargin = toFiniteNumber(balances.initialBalance) ?? maintMargin
      const excessLiq =
        toFiniteNumber(balances.availableFunds) ?? Math.max(0, equityWithLoan - maintMargin)

      let acctUnrealizedPnl = 0
      const rawPositions = Array.isArray(secAcct.positions) ? secAcct.positions : []

      for (const rawPos of rawPositions) {
        const pos = asRecord(rawPos)
        if (!pos) continue
        const inst = asRecord(pos.instrument) ?? {}
        const assetType = String(inst.assetType ?? 'EQUITY').toUpperCase()
        const longQty = toFiniteNumber(pos.longQuantity) ?? 0
        const shortQty = toFiniteNumber(pos.shortQuantity) ?? 0
        const qty = longQty - shortQty
        if (qty === 0) continue

        const symbol = String(inst.symbol ?? '').trim().toUpperCase()
        if (!symbol) continue
        const posCurrency: CurrencyCode =
          normalizeBrokerCurrency(String(inst.currency ?? currency), currency) ?? currency
        const marketValue = toFiniteNumber(pos.marketValue) ?? 0
        const avgPrice = toFiniteNumber(pos.averagePrice) ?? 0
        const unrealizedPnl =
          toFiniteNumber(pos.longOpenProfitLoss) ??
          toFiniteNumber(pos.shortOpenProfitLoss) ??
          toFiniteNumber(pos.currentDayProfitLoss) ??
          (marketValue - qty * avgPrice)
        acctUnrealizedPnl += unrealizedPnl

        const mvMinor = toMinor(marketValue, posCurrency)
        const mvBaseMinor =
          convertMinorToBaseMinor(mvMinor, posCurrency, baseCurrency, fxRatesToBase) ?? 0
        const pnlMinor = toMinor(unrealizedPnl, posCurrency)
        const pnlBaseMinor =
          convertMinorToBaseMinor(pnlMinor, posCurrency, baseCurrency, fxRatesToBase) ?? 0

        if (assetType === 'OPTION') {
          const parsedOcc = parseOccOptionSymbol(symbol)
          const putCallRaw = String(inst.putCall ?? parsedOcc?.putCall ?? 'CALL').toUpperCase()
          const putCall: 'CALL' | 'PUT' = putCallRaw === 'PUT' || putCallRaw === 'P' ? 'PUT' : 'CALL'
          const underlyingSymbol = String(
            inst.underlyingSymbol ?? parsedOcc?.underlyingSymbol ?? symbol.split(' ')[0] ?? symbol
          )
            .trim()
            .toUpperCase()
          const strike =
            toFiniteNumber(inst.strikePrice) ??
            (parsedOcc ? parsedOcc.strikeMinor / currencyMinorFactor(posCurrency) : 0)
          const expirationDate =
            (typeof inst.maturityDate === 'string' ? inst.maturityDate.slice(0, 10) : null) ??
            parsedOcc?.expirationDate ??
            now.toISOString().slice(0, 10)
          const dteDays = Math.max(0, computeOptionDteDays(expirationDate, now) ?? 0)
          const contracts = Math.abs(qty)
          const costBasisMinor = toMinor(contracts * avgPrice * 100, posCurrency)

          optionPositions.push({
            id: `schwab:${accountRef}:opt:${symbol}`,
            provider: 'schwab',
            accountId: accountRef,
            brokerSymbol: symbol,
            underlyingSymbol,
            putCall,
            side: qty < 0 ? 'SHORT' : 'LONG',
            strike,
            strikeMinor: toMinor(strike, posCurrency),
            expirationDate,
            dteDays,
            dteBucket: classifyOptionDteBucket(dteDays),
            contracts,
            currency: posCurrency,
            marketPrice: contracts > 0 ? Math.abs(marketValue) / (contracts * 100) : avgPrice,
            marketValueMinor: mvMinor,
            marketValueBaseMinor: mvBaseMinor,
            costBasisMinor,
            unrealizedPnlMinor: pnlMinor,
            unrealizedPnlBaseMinor: pnlBaseMinor,
            delta: toFiniteNumber(pos.delta),
            gamma: toFiniteNumber(pos.gamma),
            theta: toFiniteNumber(pos.theta),
            vega: toFiniteNumber(pos.vega),
            impliedVolatility: toFiniteNumber(pos.volatility)
          })
          continue
        }

        const marketPrice = qty !== 0 ? Math.abs(marketValue / qty) : avgPrice
        const costBasisMajor = Math.abs(qty) * avgPrice
        const costBasisMinor = toMinor(costBasisMajor, posCurrency)
        const costBasisBaseMinor =
          convertMinorToBaseMinor(costBasisMinor, posCurrency, baseCurrency, fxRatesToBase) ?? 0
        const unrealizedPnlPct =
          costBasisMinor > 0 ? Math.round((pnlMinor / costBasisMinor) * 10_000) / 100 : 0
        const isEtf =
          assetType === 'ETF' ||
          assetType === 'COLLECTIVE_INVESTMENT' ||
          String(inst.description ?? '').toUpperCase().includes('ETF')

        positions.push({
          id: `schwab:${accountRef}:${symbol}`,
          provider: 'schwab',
          accountId: accountRef,
          symbol,
          name: String(inst.description ?? symbol),
          market: 'US',
          assetClass: isEtf ? 'etf' : assetType === 'MUTUAL_FUND' ? 'mutual_fund' : 'equity_us',
          sector: String(inst.sector ?? (isEtf ? 'Broad Market ETF' : 'US Equity')),
          currency: posCurrency,
          quantity: qty,
          quantityScaled: Math.round(qty * QTY_SCALE),
          avgCostPrice: avgPrice,
          marketPrice,
          marketValueMinor: mvMinor,
          marketValueBaseMinor: mvBaseMinor,
          costBasisMinor,
          costBasisBaseMinor,
          unrealizedPnlMinor: pnlMinor,
          unrealizedPnlBaseMinor: pnlBaseMinor,
          unrealizedPnlPct,
          dayPnlMinor:
            toFiniteNumber(pos.currentDayProfitLoss) !== null
              ? toMinor(toFiniteNumber(pos.currentDayProfitLoss)!, posCurrency)
              : null,
          weightPct: 0,
          isOption: false
        })
      }

      const marginUtilizationPct =
        netLiq > 0 ? Math.round((maintMargin / netLiq) * 10_000) / 100 : 0
      const maskedAlias =
        accountNumber.length > 4
          ? `Schwab ***${accountNumber.slice(-4)}`
          : `Schwab ${accountNumber}`

      accounts.push({
        provider: 'schwab',
        accountId: accountRef,
        accountHash,
        tradable: isTradable,
        reasonCode: isTradable ? null : 'MISSING_ACCOUNT_HASH_MAPPING',
        accountAlias: maskedAlias,
        accountType: String(secAcct.type ?? 'INDIVIDUAL'),
        currency,
        netLiquidationMinor: toMinor(netLiq, currency),
        cashBalanceMinor: toMinor(cash, currency),
        buyingPowerMinor: toMinor(buyingPower, currency),
        equityWithLoanMinor: toMinor(equityWithLoan, currency),
        maintenanceMarginMinor: toMinor(maintMargin, currency),
        initialMarginMinor: toMinor(initMargin, currency),
        excessLiquidityMinor: toMinor(excessLiq, currency),
        unrealizedPnlMinor: toMinor(acctUnrealizedPnl, currency),
        realizedPnlMinor: 0,
        marginUtilizationPct,
        updatedAt: nowIso
      })
    }

    return { accounts, positions, optionPositions, resolvedAccountHashes }
  }

  public async getAccountTransactions(
    accountHash: string,
    options?: { startDate?: string; endDate?: string; types?: string }
  ): Promise<unknown[]> {
    const safeHash = assertSafeSchwabSegment(accountHash, 'accountHash')
    const nowMs = this.nowProvider().getTime()
    const endDate = options?.endDate ?? new Date(nowMs).toISOString()
    const startDate = options?.startDate ?? new Date(nowMs - 60 * 86_400_000).toISOString()
    const url = new URL(`${SCHWAB_OFFICIAL_API_ORIGIN}/trader/v1/accounts/${encodeURIComponent(safeHash)}/transactions`)
    url.searchParams.set('startDate', startDate)
    url.searchParams.set('endDate', endDate)
    if (options?.types) {
      url.searchParams.set('types', options.types)
    }

    const res = await this.requestAuthedJson<unknown>(url.toString(), { method: 'GET' })
    if (!res.ok) {
      throw new SchwabFullTraderError(
        'BROKER_API_ERROR',
        `Charles Schwab transactions fetch failed with HTTP ${res.status}`
      )
    }
    return Array.isArray(res.data) ? res.data : []
  }

  public async getLiveOrders(
    accountHash?: string | null,
    options?: { fromEnteredTime?: string; toEnteredTime?: string; status?: string }
  ): Promise<BrokerLiveWorkingOrder[]> {
    const nowMs = this.nowProvider().getTime()
    const fromEnteredTime =
      options?.fromEnteredTime ?? new Date(nowMs - 30 * 86_400_000).toISOString()
    const toEnteredTime = options?.toEnteredTime ?? new Date(nowMs + 86_400_000).toISOString()

    const resolvedHash = accountHash?.trim() || this.tokenProvider.getSchwabAccountHash()
    const basePath = resolvedHash
      ? `/trader/v1/accounts/${encodeURIComponent(assertSafeSchwabSegment(resolvedHash, 'accountHash'))}/orders`
      : '/trader/v1/orders'

    const url = new URL(`${SCHWAB_OFFICIAL_API_ORIGIN}${basePath}`)
    url.searchParams.set('fromEnteredTime', fromEnteredTime)
    url.searchParams.set('toEnteredTime', toEnteredTime)
    if (options?.status) {
      url.searchParams.set('status', options.status)
    }

    const res = await this.requestAuthedJson<unknown>(url.toString(), { method: 'GET' })
    if (!res.ok) {
      throw new SchwabFullTraderError(
        'BROKER_API_ERROR',
        `Charles Schwab live orders fetch failed with HTTP ${res.status}`
      )
    }

    const rows = Array.isArray(res.data) ? res.data : []
    const nowIso = this.nowProvider().toISOString()
    const orders: BrokerLiveWorkingOrder[] = []

    for (const raw of rows) {
      const row = asRecord(raw)
      if (!row) continue
      const orderId = String(row.orderId ?? '').trim()
      const legs = Array.isArray(row.orderLegCollection) ? row.orderLegCollection : []
      const firstLeg = asRecord(legs[0]) ?? {}
      const inst = asRecord(firstLeg.instrument) ?? {}
      const symbol = String(inst.symbol ?? '').trim().toUpperCase()
      if (!orderId || !symbol) continue

      const rawInstruction =
        typeof firstLeg.instruction === 'string' ? firstLeg.instruction.trim().toUpperCase() : ''
      const assetType = String(inst.assetType ?? '').trim().toUpperCase()
      const orderStrategyType = String(row.orderStrategyType ?? '').trim().toUpperCase()
      const isSingleLegEquityInstruction =
        legs.length === 1 &&
        (rawInstruction === 'BUY' || rawInstruction === 'SELL') &&
        (assetType === 'EQUITY' || assetType === 'ETF') &&
        orderStrategyType === 'SINGLE'
      // NEVER infer missing or multi-leg/option instructions as single-leg equity BUY/SELL!
      const side: BrokerLiveWorkingOrderSide = isSingleLegEquityInstruction
        ? (rawInstruction as BrokerLiveOrderSide)
        : 'UNKNOWN'
      const qty = toFiniteNumber(row.quantity) ?? toFiniteNumber(firstLeg.quantity) ?? 0
      const filled = toFiniteNumber(row.filledQuantity) ?? 0
      const remaining = toFiniteNumber(row.remainingQuantity) ?? Math.max(0, qty - filled)
      const status = normalizeSchwabOrderStatus(
        typeof row.status === 'string' ? row.status : undefined
      )

      orders.push({
        orderId,
        provider: 'schwab',
        accountId: resolvedHash ?? String(row.accountNumber ?? 'SCHWAB'),
        symbol,
        side,
        orderType: normalizeSchwabOrderType(
          typeof row.orderType === 'string' ? row.orderType : undefined
        ),
        tif: normalizeSchwabDuration(
          typeof row.duration === 'string' ? row.duration : undefined
        ),
        quantity: qty,
        filledQuantity: filled,
        remainingQuantity: remaining,
        limitPrice: toFiniteNumber(row.price),
        stopPrice: toFiniteNumber(row.stopPrice),
        currency: 'USD',
        status,
        submittedAt: typeof row.enteredTime === 'string' ? row.enteredTime : nowIso,
        updatedAt: typeof row.closeTime === 'string' ? row.closeTime : nowIso,
        description: `${side} ${qty} ${symbol} ${String(row.orderType ?? 'LIMIT')}`,
        supportedForSingleLegEquity: isSingleLegEquityInstruction,
        rawInstruction: rawInstruction || null
      })
    }

    return orders
  }

  public async getMovers(index: SchwabMoverIndex = '$SPX'): Promise<BrokerMoverItem[]> {
    const safeIndex = index === '$COMPX' || index === '$DJI' ? index : '$SPX'
    const url = `${SCHWAB_OFFICIAL_API_ORIGIN}/marketdata/v1/movers/${encodeURIComponent(safeIndex)}`
    const res = await this.requestAuthedJson<Record<string, unknown>>(url, { method: 'GET' })
    if (!res.ok) {
      throw new SchwabFullTraderError(
        'BROKER_API_ERROR',
        `Charles Schwab movers fetch failed with HTTP ${res.status}`
      )
    }
    const root = asRecord(res.data)
    const screeners = Array.isArray(root?.screeners)
      ? root!.screeners
      : Array.isArray(res.data)
        ? (res.data as unknown[])
        : []
    const out: BrokerMoverItem[] = []
    for (const item of screeners) {
      const rec = asRecord(item)
      if (!rec) continue
      const symbol = String(rec.symbol ?? '').trim().toUpperCase()
      if (!symbol) continue
      const changePct = toFiniteNumber(rec.netPercentChange ?? rec.change)
      const dirRaw = String(rec.direction ?? '').trim().toLowerCase()
      const direction: 'up' | 'down' | 'unknown' =
        dirRaw === 'up' || (changePct !== null && changePct > 0)
          ? 'up'
          : dirRaw === 'down' || (changePct !== null && changePct < 0)
            ? 'down'
            : 'unknown'
      out.push({
        symbol,
        description: String(rec.description ?? symbol).trim(),
        lastPrice: toFiniteNumber(rec.lastPrice),
        changePct,
        volume: toFiniteNumber(rec.volume ?? rec.totalVolume),
        direction
      })
    }
    return out
  }

  public async getMarketHours(markets: string = 'equity,option'): Promise<BrokerMarketHoursItem[]> {
    const url = new URL(`${SCHWAB_OFFICIAL_API_ORIGIN}/marketdata/v1/markets`)
    url.searchParams.set('markets', markets)
    const res = await this.requestAuthedJson<Record<string, unknown>>(url.toString(), {
      method: 'GET'
    })
    if (!res.ok) {
      throw new SchwabFullTraderError(
        'BROKER_API_ERROR',
        `Charles Schwab market hours fetch failed with HTTP ${res.status}`
      )
    }
    const root = asRecord(res.data) ?? {}
    const items: BrokerMarketHoursItem[] = []
    for (const [marketType, groupVal] of Object.entries(root)) {
      const groupRec = asRecord(groupVal)
      if (!groupRec) continue
      for (const [productKey, rawEntry] of Object.entries(groupRec)) {
        const entry = asRecord(rawEntry)
        if (!entry) continue
        const sessionHours = asRecord(entry.sessionHours)
        const regList = Array.isArray(sessionHours?.regularMarket)
          ? sessionHours!.regularMarket
          : []
        const firstReg = asRecord(regList[0])
        items.push({
          marketType: String(entry.marketType ?? marketType).toUpperCase(),
          product: String(entry.productName ?? entry.product ?? productKey).trim(),
          isOpen: entry.isOpen === true,
          date: typeof entry.date === 'string' ? entry.date : null,
          sessionStart: typeof firstReg?.start === 'string' ? firstReg.start : null,
          sessionEnd: typeof firstReg?.end === 'string' ? firstReg.end : null
        })
      }
    }
    return items
  }

  public async getInstrumentFundamentals(symbol: string): Promise<BrokerFundamentalItem | null> {
    const clean = symbol.trim().toUpperCase()
    if (!clean) return null
    const url = new URL(`${SCHWAB_OFFICIAL_API_ORIGIN}/marketdata/v1/instruments`)
    url.searchParams.set('symbol', clean)
    url.searchParams.set('projection', 'fundamental')
    const res = await this.requestAuthedJson<Record<string, unknown>>(url.toString(), {
      method: 'GET'
    })
    if (!res.ok) {
      throw new SchwabFullTraderError(
        'BROKER_API_ERROR',
        `Charles Schwab instrument fundamentals fetch failed with HTTP ${res.status}`
      )
    }
    const root = asRecord(res.data)
    const list = Array.isArray(root?.instruments)
      ? root!.instruments
      : Array.isArray(res.data)
        ? (res.data as unknown[])
        : []
    const matched =
      list
        .map((r) => asRecord(r))
        .find((r) => r && String(r.symbol ?? '').trim().toUpperCase() === clean) ??
      asRecord(list[0])
    if (!matched) return null
    const f = asRecord(matched.fundamental) ?? {}
    return {
      symbol: String(matched.symbol ?? clean).trim().toUpperCase(),
      description: String(matched.description ?? clean).trim(),
      assetType: String(matched.assetType ?? 'EQUITY').trim().toUpperCase(),
      peRatio: toFiniteNumber(f.peRatio),
      eps: toFiniteNumber(f.eps),
      marketCap: toFiniteNumber(f.marketCap),
      dividendYield: toFiniteNumber(f.dividendYield),
      week52High: toFiniteNumber(f.high52),
      week52Low: toFiniteNumber(f.low52),
      beta: toFiniteNumber(f.beta)
    }
  }

  public async getLiveQuotes(symbols: string[]): Promise<BrokerLiveQuote[]> {
    const cleaned = Array.from(
      new Set(symbols.map((s) => s.trim().toUpperCase()).filter(Boolean))
    )
    if (cleaned.length === 0) return []

    const url = new URL(`${SCHWAB_OFFICIAL_API_ORIGIN}/marketdata/v1/quotes`)
    url.searchParams.set('symbols', cleaned.join(','))
    url.searchParams.set('fields', 'quote,reference,extended,fundamental')

    const res = await this.requestAuthedJson<Record<string, unknown>>(url.toString(), {
      method: 'GET'
    })
    if (!res.ok) {
      throw new SchwabFullTraderError(
        'BROKER_API_ERROR',
        `Charles Schwab live quotes fetch failed with HTTP ${res.status}`
      )
    }

    const root = asRecord(res.data) ?? {}
    const quotedAt = this.nowProvider().toISOString()
    const quotes: BrokerLiveQuote[] = []

    for (const [key, value] of Object.entries(root)) {
      const entry = asRecord(value)
      if (!entry) continue
      const q = asRecord(entry.quote) ?? entry
      const ext = asRecord(entry.extended) ?? {}
      const fund = asRecord(entry.fundamental) ?? {}
      const ref = asRecord(entry.reference) ?? {}
      const regular = asRecord(entry.regular) ?? {}

      const lastPrice = toFiniteNumber(q.lastPrice) ?? toFiniteNumber(q.mark)
      const closePrice =
        toFiniteNumber(q.closePrice) ??
        toFiniteNumber(regular.regularMarketLastPrice) ??
        toFiniteNumber(q.regularMarketLastPrice)
      const extLast =
        toFiniteNumber(ext.lastPrice) ??
        toFiniteNumber(ext.mark) ??
        toFiniteNumber(ext.askPrice) ??
        toFiniteNumber(ext.bidPrice)
      const extChangePct =
        toFiniteNumber(ext.markPercentChange) ??
        toFiniteNumber(q.postMarketPercentChange) ??
        (extLast !== null && closePrice !== null && closePrice > 0
          ? Math.round(((extLast - closePrice) / closePrice) * 10_000) / 100
          : null)
      const sessionHint = String(
        q.securityStatus ?? ref.exchangeName ?? entry.assetMainType ?? ''
      ).trim()
      const explicitPrePrice = toFiniteNumber(ext.preMarketPrice) ?? toFiniteNumber(q.preMarketPrice)
      const explicitPrePct =
        toFiniteNumber(ext.preMarketChangePct) ?? toFiniteNumber(q.preMarketPercentChange)
      const explicitAfterPrice =
        toFiniteNumber(ext.afterHoursPrice) ?? toFiniteNumber(q.postMarketPrice)
      const explicitAfterPct =
        toFiniteNumber(ext.afterHoursChangePct) ?? toFiniteNumber(q.postMarketPercentChange)

      // Determine pre-market vs after-hours when Schwab returns generic `extended.lastPrice`
      const utcHour = this.nowProvider().getUTCHours()
      const isLikelyPreMarket = utcHour >= 8 && utcHour < 14
      const preMarketPrice = explicitPrePrice ?? (isLikelyPreMarket ? extLast : null)
      const preMarketChangePct = explicitPrePct ?? (isLikelyPreMarket ? extChangePct : null)
      const afterHoursPrice = explicitAfterPrice ?? (!isLikelyPreMarket ? extLast : null)
      const afterHoursChangePct = explicitAfterPct ?? (!isLikelyPreMarket ? extChangePct : null)

      quotes.push({
        provider: 'schwab',
        symbol: key.trim().toUpperCase(),
        currency: 'USD',
        lastPrice,
        bidPrice: toFiniteNumber(q.bidPrice),
        askPrice: toFiniteNumber(q.askPrice),
        change: toFiniteNumber(q.netChange),
        changePct: toFiniteNumber(q.netPercentChange),
        volume: toFiniteNumber(q.totalVolume),
        high: toFiniteNumber(q.highPrice),
        low: toFiniteNumber(q.lowPrice),
        close: closePrice,
        quotedAt,
        delayed: entry.realtime === false,
        preMarketPrice,
        preMarketChangePct,
        afterHoursPrice,
        afterHoursChangePct,
        peRatio: toFiniteNumber(fund.peRatio) ?? toFiniteNumber(q.peRatio),
        divYield: toFiniteNumber(fund.divYield) ?? toFiniteNumber(q.divYield),
        week52High: toFiniteNumber(fund.high52) ?? toFiniteNumber(q['52WeekHigh']),
        week52Low: toFiniteNumber(fund.low52) ?? toFiniteNumber(q['52WeekLow']),
        eps: toFiniteNumber(fund.eps),
        marketCap: toFiniteNumber(fund.marketCap),
        sessionLabel: sessionHint || (extLast !== null ? (isLikelyPreMarket ? 'pre_market' : 'after_hours') : 'regular')
      })
    }

    return quotes
  }

  public async getPriceHistory(
    input: GetBrokerPriceHistoryInput
  ): Promise<BrokerPriceHistoryResponse> {
    const symbol = input.symbol.trim().toUpperCase()
    if (!symbol) {
      throw new SchwabFullTraderError('VALIDATION_ERROR', 'Price history symbol is required')
    }

    const specMap: Record<
      BrokerPriceHistoryInterval,
      { periodType: string; period: string; frequencyType: string; frequency: string }
    > = {
      '1m': { periodType: 'day', period: '1', frequencyType: 'minute', frequency: '1' },
      '5m': { periodType: 'day', period: '5', frequencyType: 'minute', frequency: '5' },
      '15m': { periodType: 'day', period: '10', frequencyType: 'minute', frequency: '15' },
      '30m': { periodType: 'day', period: '10', frequencyType: 'minute', frequency: '30' },
      '1d': { periodType: 'year', period: '1', frequencyType: 'daily', frequency: '1' },
      '1w': { periodType: 'year', period: '3', frequencyType: 'weekly', frequency: '1' },
      '1mo': { periodType: 'year', period: '5', frequencyType: 'monthly', frequency: '1' }
    }
    const spec = specMap[input.interval] ?? specMap['1d']
    const url = new URL(`${SCHWAB_OFFICIAL_API_ORIGIN}/marketdata/v1/pricehistory`)
    url.searchParams.set('symbol', symbol)
    url.searchParams.set('periodType', spec.periodType)
    url.searchParams.set('period', spec.period)
    url.searchParams.set('frequencyType', spec.frequencyType)
    url.searchParams.set('frequency', spec.frequency)
    url.searchParams.set(
      'needExtendedHoursData',
      input.includeExtendedHours === false ? 'false' : 'true'
    )

    const res = await this.requestAuthedJson<Record<string, unknown>>(url.toString(), {
      method: 'GET'
    })
    if (!res.ok) {
      throw new SchwabFullTraderError(
        'BROKER_API_ERROR',
        `Charles Schwab price history fetch failed with HTTP ${res.status}`
      )
    }

    const root = asRecord(res.data) ?? {}
    const rawCandles = Array.isArray(root.candles) ? root.candles : []
    const bars: BrokerPriceHistoryBar[] = []
    for (const raw of rawCandles) {
      const c = asRecord(raw)
      if (!c) continue
      const ts = toFiniteNumber(c.datetime)
      const open = toFiniteNumber(c.open)
      const high = toFiniteNumber(c.high)
      const low = toFiniteNumber(c.low)
      const close = toFiniteNumber(c.close)
      if (ts === null || open === null || high === null || low === null || close === null) {
        continue
      }
      const volume = Math.max(0, toFiniteNumber(c.volume) ?? 0)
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
      provider: 'schwab',
      symbol,
      interval: input.interval,
      currency: 'USD',
      bars,
      fetchedAt: this.nowProvider().toISOString(),
      mode: 'real',
      sourceNote: 'Charles Schwab Market Data /pricehistory'
    }
  }

  public async getOptionChain(input: GetBrokerOptionChainInput): Promise<BrokerOptionChainSnapshot> {
    const symbol = input.symbol.trim().toUpperCase()
    if (!symbol) {
      throw new SchwabFullTraderError('VALIDATION_ERROR', 'Option chain symbol is required')
    }

    const url = new URL(`${SCHWAB_OFFICIAL_API_ORIGIN}/marketdata/v1/chains`)
    url.searchParams.set('symbol', symbol)
    url.searchParams.set('contractType', input.contractType ?? 'ALL')
    url.searchParams.set('strikeCount', String(Math.max(1, Math.min(20, input.strikeCount ?? 8))))
    url.searchParams.set('includeUnderlyingQuote', 'TRUE')
    if (input.fromDate) url.searchParams.set('fromDate', input.fromDate)
    if (input.toDate) url.searchParams.set('toDate', input.toDate)

    const res = await this.requestAuthedJson<Record<string, unknown>>(url.toString(), {
      method: 'GET'
    })
    if (!res.ok) {
      throw new SchwabFullTraderError(
        'BROKER_API_ERROR',
        `Charles Schwab option chain fetch failed with HTTP ${res.status}`
      )
    }

    const root = asRecord(res.data) ?? {}
    const now = this.nowProvider()
    const underlyingPrice = toFiniteNumber(root.underlyingPrice)
    const expirationSet = new Set<string>()

    const extractMap = (
      rawMap: unknown,
      putCall: 'CALL' | 'PUT'
    ): BrokerOptionChainContract[] => {
      const mapRec = asRecord(rawMap)
      if (!mapRec) return []
      const contracts: BrokerOptionChainContract[] = []
      for (const [expKey, strikesVal] of Object.entries(mapRec)) {
        const expDate = expKey.split(':')[0]?.trim() || now.toISOString().slice(0, 10)
        expirationSet.add(expDate)
        const strikesRec = asRecord(strikesVal)
        if (!strikesRec) continue
        for (const [strikeKey, listVal] of Object.entries(strikesRec)) {
          const list = Array.isArray(listVal) ? listVal : []
          for (const rawContract of list) {
            const c = asRecord(rawContract)
            if (!c) continue
            const strike = toFiniteNumber(c.strikePrice) ?? toFiniteNumber(strikeKey) ?? 0
            const dte =
              toFiniteNumber(c.daysToExpiration) ??
              Math.max(0, computeOptionDteDays(expDate, now) ?? 0)
            const rawIv = toFiniteNumber(c.volatility)
            const impliedVolatility =
              rawIv !== null ? (rawIv > 5 ? rawIv / 100 : rawIv) : null
            contracts.push({
              contractSymbol: String(c.symbol ?? `${symbol}_${expDate}_${putCall}_${strike}`),
              underlyingSymbol: symbol,
              putCall,
              expirationDate: expDate,
              dteDays: Math.max(0, Math.round(dte)),
              strike,
              bid: toFiniteNumber(c.bid),
              ask: toFiniteNumber(c.ask),
              last: toFiniteNumber(c.last),
              mark: toFiniteNumber(c.mark),
              volume: toFiniteNumber(c.totalVolume),
              openInterest: toFiniteNumber(c.openInterest),
              delta: toFiniteNumber(c.delta),
              gamma: toFiniteNumber(c.gamma),
              theta: toFiniteNumber(c.theta),
              vega: toFiniteNumber(c.vega),
              impliedVolatility,
              inTheMoney: c.inTheMoney === true
            })
          }
        }
      }
      return contracts
    }

    const calls = extractMap(root.callExpDateMap, 'CALL')
    const puts = extractMap(root.putExpDateMap, 'PUT')

    return {
      provider: 'schwab',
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
    accountHash: string,
    intent: BrokerOrderIntentInput
  ): Promise<BrokerOrderWhatIfPreview> {
    const safeHash = assertSafeSchwabSegment(accountHash, 'accountHash')
    const body = buildSchwabEquityOrderBody(intent)
    const res = await this.requestAuthedJson<Record<string, unknown>>(
      `/trader/v1/accounts/${encodeURIComponent(safeHash)}/previewOrder`,
      {
        method: 'POST',
        body
      }
    )
    if (!res.ok) {
      throw new SchwabFullTraderError(
        'BROKER_API_ERROR',
        `Charles Schwab previewOrder failed with HTTP ${res.status}`
      )
    }

    const root = asRecord(res.data)
    if (!root || Object.keys(root).length === 0) {
      throw new SchwabFullTraderError(
        'BROKER_API_ERROR',
        'Charles Schwab previewOrder returned an empty response payload'
      )
    }

    const orderBalance = asRecord(root.orderBalance)
    const commissionAndFee = asRecord(root.commissionAndFee) ?? {}
    const commissionRec = asRecord(commissionAndFee.commission) ?? {}
    const feeRec = asRecord(commissionAndFee.fee) ?? {}
    const orderStrategy = asRecord(root.orderStrategy)
    const orderValidation = asRecord(root.orderValidationResult) ?? {}

    const currency: CurrencyCode = intent.currency ?? 'USD'
    const quantity = intent.quantity ?? 0
    const side: BrokerLiveOrderSide = intent.side ?? (intent.action === 'SELL' ? 'SELL' : 'BUY')
    const orderType: BrokerLiveOrderType = intent.orderType ?? 'LMT'
    const tif: BrokerLiveOrderTif = intent.tif ?? 'DAY'

    const warnings: string[] = []
    const rejects: string[] = []
    for (const key of ['warns', 'alerts', 'validationDetails']) {
      const list = orderValidation[key]
      if (Array.isArray(list)) {
        for (const item of list) {
          const rec = asRecord(item)
          if (typeof rec?.message === 'string' && rec.message.trim()) {
            warnings.push(rec.message.trim())
          } else if (typeof item === 'string' && item.trim()) {
            warnings.push(item.trim())
          } else if (rec) {
            const fallbackCode = String(
              rec.code ?? rec.activityMessageId ?? rec.validationRuleName ?? ''
            ).trim()
            if (fallbackCode) warnings.push(fallbackCode)
          }
        }
      }
    }
    if (Array.isArray(orderValidation.rejects)) {
      for (const item of orderValidation.rejects) {
        const rec = asRecord(item)
        if (typeof rec?.message === 'string' && rec.message.trim()) {
          rejects.push(rec.message.trim())
        } else if (typeof item === 'string' && item.trim()) {
          rejects.push(item.trim())
        } else {
          const fallbackCode = String(
            rec?.code ?? rec?.activityMessageId ?? rec?.validationRuleName ?? 'SCHWAB_ORDER_REJECTED'
          ).trim()
          rejects.push(fallbackCode || 'SCHWAB_ORDER_REJECTED')
        }
      }
    }

    const parsedOrderValue = toFiniteNumber(orderBalance?.orderValue)
    const parsedStrategyPrice = toFiniteNumber(orderStrategy?.price)
    if (rejects.length === 0) {
      if (!orderBalance && !orderStrategy) {
        throw new SchwabFullTraderError(
          'BROKER_API_ERROR',
          'Charles Schwab previewOrder response missing both orderBalance and orderStrategy'
        )
      }
      if (parsedOrderValue === null && (parsedStrategyPrice === null || quantity <= 0)) {
        throw new SchwabFullTraderError(
          'BROKER_API_ERROR',
          'Charles Schwab previewOrder response missing valid orderValue and orderStrategy price'
        )
      }
    }

    const orderValueMajor =
      parsedOrderValue ??
      (parsedStrategyPrice !== null && quantity > 0 ? quantity * parsedStrategyPrice : 0)
    if (!rejects.length && (orderValueMajor <= 0 || !Number.isSafeInteger(Math.round(orderValueMajor * 100)))) {
      throw new SchwabFullTraderError('BROKER_API_ERROR', 'Schwab returned an invalid order amount.')
    }
    // Two representations of commission can coexist. Never add the same charge twice.
    const commission = toFiniteNumber(orderBalance?.projectedCommission) ?? toFiniteNumber(commissionRec.commissionLegs)
    const fee = toFiniteNumber(feeRec.feeLegs)
    const commissionMajor = commission === null && fee === null ? null : (commission ?? 0) + (fee ?? 0)
    const marginChangeMajor = toFiniteNumber(orderBalance?.projectedInitialMarginChange)
    const buyingPowerAfterMajor = toFiniteNumber(orderBalance?.projectedAvailableFund)
    const estimatedPrice =
      quantity > 0 && orderValueMajor > 0
        ? Math.round((orderValueMajor / quantity) * 10_000) / 10_000
        : parsedStrategyPrice ?? intent.limitPrice ?? intent.stopPrice ?? 0

    return {
      provider: 'schwab',
      accountId: safeHash,
      action: intent.action,
      symbol: intent.symbol.trim().toUpperCase(),
      side,
      quantity,
      orderType,
      limitPrice: intent.limitPrice ?? null,
      stopPrice: intent.stopPrice ?? null,
      tif,
      currency,
      estimatedPrice,
      estimatedAmountMinor: toMinor(orderValueMajor, currency),
      estimatedCommissionMinor: commissionMajor === null ? null : toMinor(commissionMajor, currency),
      estimatedTotalCostMinor: toMinor(orderValueMajor + (side === 'BUY' ? 1 : -1) * (commissionMajor ?? 0), currency),
      marginImpactMinor:
        marginChangeMajor !== null ? toMinor(marginChangeMajor, currency) : null,
      equityWithLoanChangeMinor: null,
      buyingPowerAfterMinor:
        buyingPowerAfterMajor !== null ? toMinor(buyingPowerAfterMajor, currency) : null,
      currentPositionWeightPct: null,
      postTradePositionWeightPct: null,
      weightDeltaPct: null,
      weightImpactStatus: 'unassessed',
      weightImpactReasonCode: null,
      warnings,
      rejects,
      previewedAt: this.nowProvider().toISOString(),
      mode: 'real',
      source: 'schwab_preview'
    }
  }

  public async placeOrder(
    accountHash: string,
    intent: BrokerOrderIntentInput
  ): Promise<SchwabOrderSubmissionReceipt> {
    const safeHash = assertSafeSchwabSegment(accountHash, 'accountHash')
    const body = buildSchwabEquityOrderBody(intent)
    const res = await this.requestAuthedJson<Record<string, unknown>>(
      `/trader/v1/accounts/${encodeURIComponent(safeHash)}/orders`,
      {
        method: 'POST',
        body,
        isMutation: true
      }
    )
    if (!res.ok) {
      throw new SchwabFullTraderError(
        'BROKER_API_ERROR',
        `Charles Schwab placeOrder failed with HTTP ${res.status}`
      )
    }

    const orderId = extractVerifiedSchwabLocationOrderId(res.headers.location, safeHash)
    const rec = asRecord(res.data)

    if (!orderId || !matchesSchwabSubmission(rec, orderId)) {
      return {
        orderId: '',
        status: 'UNVERIFIED_RECONCILE_REQUIRED',
        message:
          'Charles Schwab accepted the order request without a verifiable /trader/v1/accounts/{hash}/orders/{id} Location header; reconcile working orders before retrying'
      }
    }

    return {
      orderId,
      status: 'WORKING',
      message: 'Order submitted to Charles Schwab Trader API'
    }
  }

  public async replaceOrder(
    accountHash: string,
    orderId: string,
    intent: BrokerOrderIntentInput
  ): Promise<SchwabOrderSubmissionReceipt> {
    const safeHash = assertSafeSchwabSegment(accountHash, 'accountHash')
    const safeOrderId = assertSafeSchwabSegment(orderId, 'orderId')
    const body = buildSchwabEquityOrderBody(intent)
    const res = await this.requestAuthedJson<Record<string, unknown>>(
      `/trader/v1/accounts/${encodeURIComponent(safeHash)}/orders/${encodeURIComponent(safeOrderId)}`,
      {
        method: 'PUT',
        body,
        isMutation: true
      }
    )
    if (!res.ok) {
      throw new SchwabFullTraderError(
        'BROKER_API_ERROR',
        `Charles Schwab replaceOrder failed for ${safeOrderId} with HTTP ${res.status}`
      )
    }
    const newId = extractVerifiedSchwabLocationOrderId(res.headers.location, safeHash)
    if (!newId || !matchesSchwabSubmission(asRecord(res.data), newId)) {
      return {
        orderId: '',
        status: 'UNVERIFIED_RECONCILE_REQUIRED',
        message: `Charles Schwab accepted replaceOrder for ${safeOrderId} without a verifiable Location header; reconcile working orders before retrying`
      }
    }
    return {
      orderId: newId,
      status: 'PENDING_REPLACE',
      message: `Order ${safeOrderId} replacement submitted to Charles Schwab Trader API`
    }
  }

  public async cancelOrder(
    accountHash: string,
    orderId: string
  ): Promise<SchwabOrderSubmissionReceipt> {
    const safeHash = assertSafeSchwabSegment(accountHash, 'accountHash')
    const safeOrderId = assertSafeSchwabSegment(orderId, 'orderId')
    const res = await this.requestAuthedJson<Record<string, unknown>>(
      `/trader/v1/accounts/${encodeURIComponent(safeHash)}/orders/${encodeURIComponent(safeOrderId)}`,
      { method: 'DELETE', isMutation: true }
    )
    if (!res.ok) {
      throw new SchwabFullTraderError(
        'BROKER_API_ERROR',
        `Charles Schwab cancelOrder failed for ${safeOrderId} with HTTP ${res.status}`
      )
    }
    const body = asRecord(res.data)
    const status = String(body?.status ?? '').trim().toUpperCase()
    const confirmed = SCHWAB_CANCELLED_STATUSES.has(status)
    if ((body?.orderId != null && String(body.orderId).trim() !== safeOrderId) ||
        body?.error || body?.errors || body?.raw ||
        (status && !confirmed && status !== 'PENDING_CANCEL')) {
      return {
        orderId: safeOrderId,
        status: 'UNVERIFIED_RECONCILE_REQUIRED',
        message: 'Check the order in your Schwab account before retrying cancellation.'
      }
    }
    return {
      orderId: safeOrderId,
      status: confirmed ? 'CANCELLED' : 'CANCEL_REQUESTED',
      message: `Cancellation submitted for Charles Schwab order ${safeOrderId}`
    }
  }
}

function matchesSchwabSubmission(body: Record<string, unknown> | null, orderId: string): boolean {
  if (!body) return true // A successful write often has only a Location header.
  if (body.orderId != null && String(body.orderId).trim() !== orderId) return false
  if (body.error || body.errors || body.raw) return false
  if (body.status == null) return true
  const status = normalizeSchwabOrderStatus(String(body.status))
  return status === 'WORKING' || status === 'PENDING_SUBMIT' || status === 'FILLED' || status === 'PARTIALLY_FILLED'
}
