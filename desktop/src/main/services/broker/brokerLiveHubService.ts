// v1.9.1 Dual-Broker Live Hub Service & Plan A Mandatory 2-Step Trade Approval Gate.
// Orchestrates:
//   - IBKR Dual-Channel: Flex (via BrokerSyncService) + Client Portal Local Gateway (127.0.0.1 ONLY)
//   - Charles Schwab Official Trader & Market Data API (api.schwabapi.com ONLY, DPAPI OAuth token reuse)
//   - Realistic Demo Preview Mode when activeProfile === 'demo' (strictly ZERO outbound network calls)
//   - Pure Deterministic Dual-Broker Portfolio Analytics + Cross-Broker Overlap + Options DTE + Local Ledger Diff
//   - Plan A Cryptographic 2-Step Trade Approval Gate (90s TTL, 32-byte nonce, SHA-256 intent digest,
//     humanConfirmedCheckbox enforcement, atomic single-use consumption before network dispatch)
//   - Immutable append-only `broker-live-audit.jsonl` logger (zero tokens/secrets/nonces persisted)

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { getAppLocale } from '../../../shared/i18n'
import type {
  BrokerLiveAccountSummary,
  BrokerLiveAuditEventType,
  BrokerLiveAuditRecord,
  BrokerLiveConfigSnapshot,
  BrokerLiveExecutionReceipt,
  BrokerLiveOptionPosition,
  BrokerLiveOrderSide,
  BrokerLiveOrderTif,
  BrokerLiveOrderType,
  BrokerLivePosition,
  BrokerLiveProviderChannelStatus,
  BrokerLiveProviderId,
  BrokerLiveQuote,
  BrokerLiveSnapshot,
  BrokerLiveWorkingOrder,
  BrokerOptionChainContract,
  BrokerOptionChainSnapshot,
  BrokerOrderIntentInput,
  BrokerOrderWhatIfPreview,
  BrokerPendingTradeApproval,
  BrokerPriceHistoryBar,
  BrokerPriceHistoryResponse,
  BrokerTradeAction,
  BrokerTradeApprovalDigestPayload,
  BrokerTradeSource,
  CurrencyCode,
  GetBrokerLiveQuotesInput,
  GetBrokerLiveSnapshotInput,
  GetBrokerOptionChainInput,
  GetBrokerPriceHistoryInput,
  IbkrClientPortalConfig,
  IbkrGatewayTestResult,
  IbkrGatewayTickleResult,
  ListBrokerLiveAuditInput,
  ProfileId,
  RequestLiveTradeApprovalResult,
  ResolveLiveTradeApprovalInput,
  UpdateBrokerReadOnlyLockInput,
  UpdateIbkrGatewayConfigInput
} from '../../../shared/types/domain'
import {
  BROKER_LIVE_ORDER_SIDES,
  BROKER_LIVE_ORDER_TIFS,
  BROKER_LIVE_ORDER_TYPES,
  BROKER_LIVE_PROVIDER_IDS,
  BROKER_TRADE_ACTIONS,
  BROKER_TRADE_APPROVAL_TTL_SECONDS,
  DEFAULT_IBKR_GATEWAY_BASE_URL
} from '../../../shared/types/domain'
import {
  classifyOptionDteBucket,
  computeBrokerLiveAnalytics,
  computePostTradeWeightImpact,
  convertMinorToBaseMinor,
  type LocalLedgerPositionForDiff
} from '../../../shared/engine/brokerLiveAnalytics'
import { QTY_SCALE, currencyMinorFactor } from '../../../shared/engine/money'
import type { ElectronSessionLike } from '../quotes/sessionClient'
import type { BrokerSyncService } from './brokerSyncService'
import {
  IbkrClientPortalClient,
  IbkrClientPortalError,
  validateIbkrGatewayBaseUrl,
  type IbkrGatewayTransportFn
} from './ibkrClientPortalClient'
import {
  SchwabFullTraderClient,
  SchwabFullTraderError,
  type SchwabFetchFn,
  type SchwabTokenProvider
} from './schwabFullTraderClient'

export const BROKER_LIVE_CONFIG_FILENAME = 'broker-live-config.json' as const
export const BROKER_LIVE_AUDIT_FILENAME = 'broker-live-audit.jsonl' as const
export const BROKER_TRADE_APPROVAL_TTL_MS = BROKER_TRADE_APPROVAL_TTL_SECONDS * 1_000 // 90,000 ms
export const MAX_PENDING_TRADE_APPROVALS = 32
const MAX_CONSUMED_APPROVAL_IDS = 512

const FORBIDDEN_OPERATION_PATTERNS = [
  /transfer/i,
  /\bach\b/i,
  /\bwire\b/i,
  /withdraw/i,
  /deposit/i,
  /journal/i,
  /bank[_-]?link/i,
  /cash[_-]?out/i,
  /payout/i,
  /disburse/i,
  /sweep/i
] as const

const FORBIDDEN_INTENT_KEYS = new Set([
  'transfertype',
  'wirerouting',
  'routingnumber',
  'achaccount',
  'bankaccount',
  'bankaccountnumber',
  'withdrawamount',
  'withdrawal',
  'destinationaccount',
  'externalaccount',
  'iban',
  'swift',
  'password',
  'passphrase',
  'clientsecret',
  'refreshtoken',
  'accesstoken',
  'flextoken',
  'apikey',
  'nonce'
])

export type BrokerWhatIfWarningCode =
  | 'demo_simulated'
  | 'cancel_requires_confirmation'
  | 'high_concentration'

export type BrokerOrderWhatIfPreviewWithCode = BrokerOrderWhatIfPreview & {
  warningCode?: BrokerWhatIfWarningCode | null
  warningCodes?: BrokerWhatIfWarningCode[]
}

export type BrokerLiveErrorCode =
  | 'ORDER_LIMIT_ZERO_LOCKED'
  | 'FORBIDDEN_OPERATION'
  | 'SSRF_BLOCKED'
  | 'VALIDATION_ERROR'
  | 'BROKER_NOT_CONFIGURED'
  | 'BROKER_API_ERROR'
  | 'APPROVAL_NOT_FOUND'
  | 'APPROVAL_EXPIRED'
  | 'APPROVAL_NONCE_MISMATCH'
  | 'APPROVAL_DIGEST_MISMATCH'
  | 'APPROVAL_ALREADY_USED'
  | 'HUMAN_CONFIRMATION_REQUIRED'
  | 'IO_ERROR'

export class BrokerLiveError extends Error {
  public readonly code: BrokerLiveErrorCode

  constructor(code: BrokerLiveErrorCode, message: string, cause?: unknown) {
    super(message)
    this.name = 'BrokerLiveError'
    this.code = code
    if (cause !== undefined) {
      ;(this as { cause?: unknown }).cause = cause
    }
  }
}

// ---------------------------------------------------------------------------
// Cryptographic Helpers & Strict Plan A Intent Validation
// ---------------------------------------------------------------------------

function constantTimeHexEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf-8')
  const bufB = Buffer.from(b, 'utf-8')
  if (bufA.length !== bufB.length) {
    crypto.timingSafeEqual(bufA, bufA)
    return false
  }
  return crypto.timingSafeEqual(bufA, bufB)
}

export function computeTradeApprovalDigest(payload: BrokerTradeApprovalDigestPayload): string {
  const canonical = JSON.stringify({
    provider: payload.provider,
    accountId: payload.accountId,
    action: payload.action,
    orderId: payload.orderId ?? null,
    symbol: payload.symbol,
    side: payload.side ?? null,
    quantity: payload.quantity ?? null,
    orderType: payload.orderType ?? null,
    limitPrice: payload.limitPrice ?? null,
    stopPrice: payload.stopPrice ?? null,
    tif: payload.tif ?? null
  })
  return crypto.createHash('sha256').update(canonical, 'utf-8').digest('hex')
}

export function buildCanonicalDigestPayload(
  intent: BrokerOrderIntentInput
): BrokerTradeApprovalDigestPayload {
  const action = intent.action
  const side: BrokerLiveOrderSide | null =
    action === 'CANCEL'
      ? (intent.side ?? null)
      : (intent.side ?? (action === 'SELL' ? 'SELL' : 'BUY'))
  const quantity =
    action === 'CANCEL' ? (intent.quantity ?? null) : (intent.quantity ?? null)
  const orderType: BrokerLiveOrderType | null =
    action === 'CANCEL' ? (intent.orderType ?? null) : (intent.orderType ?? 'LMT')
  const tif: BrokerLiveOrderTif | null =
    action === 'CANCEL' ? (intent.tif ?? null) : (intent.tif ?? 'DAY')

  return {
    provider: intent.provider,
    accountId: intent.accountId.trim(),
    action,
    orderId: intent.orderId ? intent.orderId.trim() : null,
    symbol: intent.symbol.trim().toUpperCase(),
    side,
    quantity,
    orderType,
    limitPrice:
      typeof intent.limitPrice === 'number' && Number.isFinite(intent.limitPrice)
        ? intent.limitPrice
        : null,
    stopPrice:
      typeof intent.stopPrice === 'number' && Number.isFinite(intent.stopPrice)
        ? intent.stopPrice
        : null,
    tif
  }
}

/**
 * Strictly validates an incoming order intent BEFORE any preview or approval creation.
 * Unconditionally rejects fund transfers, ACH, wires, withdrawals, unknown actions,
 * or forbidden credential/transfer fields with `FORBIDDEN_OPERATION`.
 */
export function validateTradeOrderIntentStrict(rawIntent: unknown): BrokerOrderIntentInput {
  if (!rawIntent || typeof rawIntent !== 'object' || Array.isArray(rawIntent)) {
    throw new BrokerLiveError('VALIDATION_ERROR', 'Order intent payload must be an object')
  }
  const rec = rawIntent as Record<string, unknown>

  for (const key of Object.keys(rec)) {
    const lower = key.trim().toLowerCase()
    if (FORBIDDEN_INTENT_KEYS.has(lower)) {
      throw new BrokerLiveError(
        'FORBIDDEN_OPERATION',
        `Forbidden parameter "${key}" is unconditionally blocked on live broker order intents`
      )
    }
  }

  const rawAction = typeof rec.action === 'string' ? rec.action.trim().toUpperCase() : ''
  if (
    !rawAction ||
    !(BROKER_TRADE_ACTIONS as readonly string[]).includes(rawAction)
  ) {
    throw new BrokerLiveError(
      'FORBIDDEN_OPERATION',
      `Operation "${rawAction || 'UNKNOWN'}" is forbidden; only BUY, SELL, REPLACE, and CANCEL order intents are permitted (fund transfers, ACH, wires, and withdrawals are strictly prohibited)`
    )
  }
  const action = rawAction as BrokerTradeAction

  // Guard against disguised transfer attempts in string fields
  for (const checkField of [rec.symbol, rec.orderType, rec.reason]) {
    if (typeof checkField === 'string') {
      for (const pat of FORBIDDEN_OPERATION_PATTERNS) {
        if (pat.test(checkField)) {
          throw new BrokerLiveError(
            'FORBIDDEN_OPERATION',
            'Fund transfer, ACH, wire, or withdrawal operations are unconditionally prohibited'
          )
        }
      }
    }
  }

  const provider = typeof rec.provider === 'string' ? rec.provider.trim().toLowerCase() : ''
  if (!(BROKER_LIVE_PROVIDER_IDS as readonly string[]).includes(provider)) {
    throw new BrokerLiveError(
      'VALIDATION_ERROR',
      `Unsupported live broker provider "${provider}"; expected "ibkr" or "schwab"`
    )
  }

  const accountId = typeof rec.accountId === 'string' ? rec.accountId.trim() : ''
  if (accountId.length === 0 || accountId.length > 128) {
    throw new BrokerLiveError('VALIDATION_ERROR', 'Broker accountId is required')
  }

  const symbol = typeof rec.symbol === 'string' ? rec.symbol.trim().toUpperCase() : ''
  if (symbol.length === 0 || symbol.length > 32) {
    throw new BrokerLiveError('VALIDATION_ERROR', 'Valid ticker symbol is required')
  }

  const orderId =
    typeof rec.orderId === 'string' && rec.orderId.trim().length > 0 ? rec.orderId.trim() : null

  if ((action === 'REPLACE' || action === 'CANCEL') && !orderId) {
    throw new BrokerLiveError(
      'VALIDATION_ERROR',
      `orderId is required for ${action} order intent`
    )
  }

  if (
    provider === 'ibkr' &&
    (action === 'REPLACE' || action === 'CANCEL') &&
    orderId &&
    !/^[1-9][0-9]{0,19}$/.test(orderId) &&
    !/^DEMO-IBKR-\d+$/.test(orderId)
  ) {
    throw new BrokerLiveError(
      'VALIDATION_ERROR',
      `Invalid IBKR orderId "${orderId}"; single-order operations require a positive numeric ID (cancel-all "-1" and non-numeric IDs are rejected)`
    )
  }

  let side: BrokerLiveOrderSide | undefined
  if (rec.side !== undefined && rec.side !== null && String(rec.side).trim() !== '') {
    const s = String(rec.side).trim().toUpperCase()
    if (!(BROKER_LIVE_ORDER_SIDES as readonly string[]).includes(s)) {
      throw new BrokerLiveError('VALIDATION_ERROR', `Invalid order side "${s}"`)
    }
    if ((action === 'BUY' || action === 'SELL') && s !== action) {
      throw new BrokerLiveError(
        'VALIDATION_ERROR',
        `Conflicting order action "${action}" and side "${s}"; side must match action or be omitted`
      )
    }
    side = s as BrokerLiveOrderSide
  } else if (action === 'BUY' || action === 'SELL') {
    side = action
  }

  let quantity: number | undefined
  if (rec.quantity !== undefined && rec.quantity !== null) {
    if (typeof rec.quantity !== 'number' || !Number.isFinite(rec.quantity) || rec.quantity <= 0) {
      throw new BrokerLiveError('VALIDATION_ERROR', 'Order quantity must be a finite positive number')
    }
    quantity = rec.quantity
  }
  if (action !== 'CANCEL' && (quantity === undefined || quantity <= 0)) {
    throw new BrokerLiveError('VALIDATION_ERROR', `Positive quantity is required for ${action} order`)
  }

  let orderType: BrokerLiveOrderType | undefined
  if (rec.orderType !== undefined && rec.orderType !== null) {
    const ot = String(rec.orderType).trim().toUpperCase()
    if (!(BROKER_LIVE_ORDER_TYPES as readonly string[]).includes(ot)) {
      throw new BrokerLiveError('VALIDATION_ERROR', `Invalid orderType "${ot}"`)
    }
    orderType = ot as BrokerLiveOrderType
  } else if (action !== 'CANCEL') {
    orderType = 'LMT'
  }

  let tif: BrokerLiveOrderTif | undefined
  if (rec.tif !== undefined && rec.tif !== null) {
    const t = String(rec.tif).trim().toUpperCase()
    if (!(BROKER_LIVE_ORDER_TIFS as readonly string[]).includes(t)) {
      throw new BrokerLiveError('VALIDATION_ERROR', `Invalid TIF "${t}"`)
    }
    tif = t as BrokerLiveOrderTif
  } else if (action !== 'CANCEL') {
    tif = 'DAY'
  }

  const limitPrice =
    rec.limitPrice === undefined || rec.limitPrice === null ? null : Number(rec.limitPrice)
  const stopPrice =
    rec.stopPrice === undefined || rec.stopPrice === null ? null : Number(rec.stopPrice)

  if (action !== 'CANCEL') {
    if ((orderType === 'LMT' || orderType === 'STP_LMT') && (limitPrice === null || !Number.isFinite(limitPrice) || limitPrice <= 0)) {
      throw new BrokerLiveError(
        'VALIDATION_ERROR',
        `Positive limitPrice is required for ${orderType} orders`
      )
    }
    if ((orderType === 'STP' || orderType === 'STP_LMT') && (stopPrice === null || !Number.isFinite(stopPrice) || stopPrice <= 0)) {
      throw new BrokerLiveError(
        'VALIDATION_ERROR',
        `Positive stopPrice is required for ${orderType} orders`
      )
    }
  }

  return {
    provider: provider as BrokerLiveProviderId,
    accountId,
    action,
    orderId,
    symbol,
    conid: typeof rec.conid === 'string' && rec.conid.trim() ? rec.conid.trim() : null,
    side,
    quantity,
    orderType,
    limitPrice,
    stopPrice,
    tif,
    currency: (typeof rec.currency === 'string' ? rec.currency.trim().toUpperCase() : 'USD') as CurrencyCode,
    reason: typeof rec.reason === 'string' ? rec.reason.trim().slice(0, 300) : null
  }
}

// ---------------------------------------------------------------------------
// Atomic File Persistence Helpers
// ---------------------------------------------------------------------------

function atomicWriteJson(filePath: string, payload: unknown): void {
  const dir = path.dirname(filePath)
  fs.mkdirSync(dir, { recursive: true })
  const tmpPath = path.join(dir, `.hf-broker-live-${process.pid}-${crypto.randomUUID()}.tmp`)
  try {
    fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), 'utf-8')
    const fd = fs.openSync(tmpPath, 'r+')
    try {
      fs.fsyncSync(fd)
    } finally {
      fs.closeSync(fd)
    }
    fs.renameSync(tmpPath, filePath)
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath)
    } catch {
      // ignore temp cleanup failure
    }
    throw new BrokerLiveError(
      'IO_ERROR',
      `Failed to persist broker live configuration: ${err instanceof Error ? err.message : String(err)}`,
      err
    )
  }
}

function defaultIbkrGatewayConfig(): IbkrClientPortalConfig {
  return {
    enabled: false,
    baseUrl: DEFAULT_IBKR_GATEWAY_BASE_URL,
    allowSelfSignedLoopbackTls: true,
    defaultAccountId: null,
    lastConnectedAt: null,
    lastTickleAt: null,
    lastAuthState: 'disconnected',
    lastError: null
  }
}

function toIsoDateOffset(baseDate: Date, offsetDays: number): string {
  const ms = baseDate.getTime() + offsetDays * 86_400_000
  return new Date(ms).toISOString().slice(0, 10)
}

// ---------------------------------------------------------------------------
// Plan A Mandatory 2-Step Trade Approval Gate
// ---------------------------------------------------------------------------

interface InternalPendingApproval {
  record: BrokerPendingTradeApproval
  digestPayload: BrokerTradeApprovalDigestPayload
  expiresAtMs: number
}

export class BrokerTradeApprovalGate {
  private readonly pending = new Map<string, InternalPendingApproval>()
  private readonly consumedIds = new Set<string>()
  private readonly ttlMs: number
  private readonly nowProvider: () => Date
  private readonly idGenerator: () => string
  private readonly nonceGenerator: () => string

  constructor(options?: {
    ttlMs?: number
    nowProvider?: () => Date
    idGenerator?: () => string
    nonceGenerator?: () => string
  }) {
    this.ttlMs = options?.ttlMs ?? BROKER_TRADE_APPROVAL_TTL_MS
    this.nowProvider = options?.nowProvider ?? (() => new Date())
    this.idGenerator = options?.idGenerator ?? (() => crypto.randomUUID())
    this.nonceGenerator = options?.nonceGenerator ?? (() => crypto.randomBytes(32).toString('hex'))
  }

  private rememberConsumed(approvalId: string): void {
    this.consumedIds.add(approvalId)
    while (this.consumedIds.size > MAX_CONSUMED_APPROVAL_IDS) {
      const oldest = this.consumedIds.values().next().value
      if (oldest === undefined) break
      this.consumedIds.delete(oldest)
    }
  }

  public pruneExpired(): BrokerPendingTradeApproval[] {
    const nowMs = this.nowProvider().getTime()
    const expired: BrokerPendingTradeApproval[] = []
    for (const [id, entry] of this.pending.entries()) {
      if (nowMs > entry.expiresAtMs) {
        this.pending.delete(id)
        this.rememberConsumed(id)
        expired.push(entry.record)
      }
    }
    return expired
  }

  public createPendingApproval(args: {
    intent: BrokerOrderIntentInput
    preview: BrokerOrderWhatIfPreview
    source: BrokerTradeSource
    mode: 'demo' | 'real'
  }): BrokerPendingTradeApproval {
    this.pruneExpired()
    while (this.pending.size >= MAX_PENDING_TRADE_APPROVALS) {
      const oldest = this.pending.keys().next().value
      if (!oldest) break
      this.pending.delete(oldest)
      this.rememberConsumed(oldest)
    }

    const nowMs = this.nowProvider().getTime()
    const approvalId = this.idGenerator()
    const nonce = this.nonceGenerator()
    const digestPayload = buildCanonicalDigestPayload(args.intent)
    const digest = computeTradeApprovalDigest(digestPayload)

    const record: BrokerPendingTradeApproval = {
      approvalId,
      nonce,
      digest,
      status: 'pending',
      source: args.source,
      mode: args.mode,
      intent: {
        ...digestPayload,
        conid: args.preview.resolvedConid ?? args.intent.conid ?? null,
        resolvedExchange: args.preview.resolvedExchange ?? null,
        resolvedCurrency: args.preview.resolvedCurrency ?? args.intent.currency ?? 'USD',
        currency: args.intent.currency ?? 'USD',
        reason: args.intent.reason ?? null
      },
      preview: args.preview,
      requestedAt: new Date(nowMs).toISOString(),
      expiresAt: new Date(nowMs + this.ttlMs).toISOString(),
      ttlSeconds: Math.round(this.ttlMs / 1000)
    }

    this.pending.set(approvalId, {
      record,
      digestPayload,
      expiresAtMs: nowMs + this.ttlMs
    })

    return record
  }

  public listPending(): BrokerPendingTradeApproval[] {
    this.pruneExpired()
    return Array.from(this.pending.values())
      .map((e) => e.record)
      .sort((a, b) => b.requestedAt.localeCompare(a.requestedAt))
  }

  /**
   * Validates and ATOMICALLY consumes a pending approval token BEFORE any broker dispatch.
   * Throws specific typed `BrokerLiveError` on expiry, replay, nonce mismatch, digest mismatch,
   * or missing human checkbox confirmation.
   */
  public verifyAndConsume(input: ResolveLiveTradeApprovalInput): {
    record: BrokerPendingTradeApproval
    decision: 'approve' | 'reject'
  } {
    const approvalId = (input.approvalId ?? '').trim()
    const nonce = (input.nonce ?? '').trim()
    const nowMs = this.nowProvider().getTime()

    const entry = this.pending.get(approvalId)
    if (!entry) {
      if (this.consumedIds.has(approvalId)) {
        throw new BrokerLiveError(
          'APPROVAL_ALREADY_USED',
          `Trade approval "${approvalId}" has already been consumed, expired, or revoked (replay rejected)`
        )
      }
      throw new BrokerLiveError(
        'APPROVAL_NOT_FOUND',
        `Trade approval "${approvalId}" was not found`
      )
    }

    if (nowMs > entry.expiresAtMs) {
      this.pending.delete(approvalId)
      this.rememberConsumed(approvalId)
      throw new BrokerLiveError(
        'APPROVAL_EXPIRED',
        `Trade approval "${approvalId}" expired after ${entry.record.ttlSeconds}s TTL; please re-submit What-If preview`
      )
    }

    if (!nonce || !constantTimeHexEqual(nonce, entry.record.nonce)) {
      throw new BrokerLiveError(
        'APPROVAL_NONCE_MISMATCH',
        'Cryptographic approval nonce verification failed'
      )
    }

    const recomputedDigest = computeTradeApprovalDigest(entry.digestPayload)
    if (!constantTimeHexEqual(recomputedDigest, entry.record.digest)) {
      throw new BrokerLiveError(
        'APPROVAL_DIGEST_MISMATCH',
        'Order intent digest integrity check failed'
      )
    }

    if (
      typeof input.expectedDigest === 'string' &&
      input.expectedDigest.trim().length > 0 &&
      !constantTimeHexEqual(input.expectedDigest.trim(), entry.record.digest)
    ) {
      throw new BrokerLiveError(
        'APPROVAL_DIGEST_MISMATCH',
        'Provided expectedDigest does not match the bound Plan A order intent digest'
      )
    }

    if (input.decision === 'approve' && input.humanConfirmedCheckbox !== true) {
      throw new BrokerLiveError(
        'HUMAN_CONFIRMATION_REQUIRED',
        'Mandatory human confirmation checkbox must be checked before executing a live broker order'
      )
    }

    // Atomic single-use consumption BEFORE returning (impossible to replay or race)
    this.pending.delete(approvalId)
    this.rememberConsumed(approvalId)

    return {
      record: entry.record,
      decision: input.decision
    }
  }

  public revokeAll(): number {
    const count = this.pending.size
    for (const id of this.pending.keys()) {
      this.rememberConsumed(id)
    }
    this.pending.clear()
    return count
  }
}

// ---------------------------------------------------------------------------
// BrokerLiveHubService
// ---------------------------------------------------------------------------

export interface BrokerLiveHubServiceOptions {
  securityDir: string
  brokerSyncService: Pick<
    BrokerSyncService,
    'getStatus' | 'getValidSchwabAccessToken' | 'getSchwabAccountHash'
  >
  session?: ElectronSessionLike | null
  ibkrTransportImpl?: IbkrGatewayTransportFn
  schwabFetchImpl?: SchwabFetchFn
  getActiveProfile?: () => ProfileId
  getBaseCurrency?: () => CurrencyCode
  getFxRatesToBase?: () => Record<string, number>
  getLocalPositions?: () => LocalLedgerPositionForDiff[]
  nowProvider?: () => Date
  approvalTtlMs?: number
  idGenerator?: () => string
}

interface PersistedBrokerLiveConfig {
  version: 1
  ibkrGateway: IbkrClientPortalConfig
  readOnlyLock?: boolean
}

const DEFAULT_DEMO_FX_TO_USD: Record<string, number> = {
  USD: 1,
  HKD: 0.1282,
  CNY: 0.138,
  EUR: 1.08,
  GBP: 1.27,
  JPY: 0.0066,
  SGD: 0.745,
  KRW: 0.00073
}

export class BrokerLiveHubService {
  private readonly configPath: string
  private readonly auditPath: string
  private readonly brokerSyncService: BrokerLiveHubServiceOptions['brokerSyncService']
  private readonly ibkrClient: IbkrClientPortalClient
  private readonly schwabClient: SchwabFullTraderClient
  private readonly approvalGate: BrokerTradeApprovalGate
  private readonly getActiveProfile: () => ProfileId
  private readonly getBaseCurrency: () => CurrencyCode
  private readonly getFxRatesToBase: () => Record<string, number>
  private readonly getLocalPositions: () => LocalLedgerPositionForDiff[]
  private readonly nowProvider: () => Date
  private readonly idGenerator: () => string
  private readonly approvalListeners = new Set<(approval: BrokerPendingTradeApproval) => void>()

  private lastCachedRealSnapshot: BrokerLiveSnapshot | null = null
  private demoCancelledOrderIds = new Set<string>()

  constructor(options: BrokerLiveHubServiceOptions) {
    fs.mkdirSync(options.securityDir, { recursive: true })
    this.configPath = path.join(options.securityDir, BROKER_LIVE_CONFIG_FILENAME)
    this.auditPath = path.join(options.securityDir, BROKER_LIVE_AUDIT_FILENAME)
    this.brokerSyncService = options.brokerSyncService
    this.getActiveProfile = options.getActiveProfile ?? (() => 'real')
    this.getBaseCurrency = options.getBaseCurrency ?? (() => 'USD')
    this.getFxRatesToBase = options.getFxRatesToBase ?? (() => ({ USD: 1 }))
    this.getLocalPositions = options.getLocalPositions ?? (() => [])
    this.nowProvider = options.nowProvider ?? (() => new Date())
    this.idGenerator = options.idGenerator ?? (() => crypto.randomUUID())

    const initialCfg = this.loadIbkrGatewayConfig()
    this.ibkrClient = new IbkrClientPortalClient({
      baseUrl: initialCfg.baseUrl,
      allowSelfSignedLoopbackTls: initialCfg.allowSelfSignedLoopbackTls,
      transportImpl: options.ibkrTransportImpl,
      nowProvider: this.nowProvider,
      getReadOnlyLock: () => this.getReadOnlyLock()
    })

    const schwabTokenProvider: SchwabTokenProvider = {
      getValidSchwabAccessToken: (opts) =>
        this.brokerSyncService.getValidSchwabAccessToken(opts),
      getSchwabAccountHash: () => this.brokerSyncService.getSchwabAccountHash()
    }
    this.schwabClient = new SchwabFullTraderClient({
      tokenProvider: schwabTokenProvider,
      session: options.session ?? null,
      fetchImpl: options.schwabFetchImpl,
      nowProvider: this.nowProvider,
      getReadOnlyLock: () => this.getReadOnlyLock()
    })

    this.approvalGate = new BrokerTradeApprovalGate({
      ttlMs: options.approvalTtlMs ?? BROKER_TRADE_APPROVAL_TTL_MS,
      nowProvider: this.nowProvider,
      idGenerator: this.idGenerator
    })
  }

  // -------------------------------------------------------------------------
  // Lifecycle, Subscriptions & Audit Log
  // -------------------------------------------------------------------------

  public onTradeApprovalRequested(
    listener: (approval: BrokerPendingTradeApproval) => void
  ): () => void {
    this.approvalListeners.add(listener)
    return () => {
      this.approvalListeners.delete(listener)
    }
  }

  private emitTradeApprovalRequested(approval: BrokerPendingTradeApproval): void {
    for (const listener of [...this.approvalListeners]) {
      try {
        listener(approval)
      } catch {
        // Listener errors must never disrupt approval gate invariants
      }
    }
  }

  public abortAllInFlight(): void {
    this.ibkrClient.abortAllInFlight()
    this.schwabClient.abortAllInFlight()
  }

  public revokeAllPendingApprovals(reason = 'session_changed'): void {
    const count = this.approvalGate.revokeAll()
    this.lastCachedRealSnapshot = null
    this.demoCancelledOrderIds.clear()
    if (count > 0) {
      this.appendAudit({
        eventType: 'approval_rejected',
        source: 'system',
        mode: this.getActiveMode(),
        provider: 'dual',
        accountId: null,
        symbol: null,
        action: null,
        approvalId: null,
        digest: null,
        brokerOrderId: null,
        outcome: 'rejected',
        summary: `Revoked ${count} pending trade approval(s) due to ${reason}`
      })
    }
  }

  public dispose(): void {
    this.abortAllInFlight()
    this.revokeAllPendingApprovals('dispose')
    this.approvalListeners.clear()
  }

  private getActiveMode(): 'demo' | 'real' {
    return this.getActiveProfile() === 'demo' ? 'demo' : 'real'
  }

  private maskAuditAccountId(accountId: string | null): string | null {
    if (!accountId) return null
    const trimmed = accountId.trim()
    if (!trimmed) return null
    if (trimmed.length <= 4) return '***'
    return `***${trimmed.slice(-4)}`
  }

  private redactAuditSummary(raw: string): string {
    let cleaned = raw
    // Strip bearer tokens & credential assignments
    cleaned = cleaned.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]')
    cleaned = cleaned.replace(
      /\b(?:access_token|refresh_token|client_secret|flex_token|password|passphrase)\b\s*[:=]\s*\S+/gi,
      '[REDACTED_SECRET]'
    )
    // Strip raw JSON broker error bodies
    cleaned = cleaned.replace(/\{[^{}]{16,}\}/g, '[REDACTED_BODY]')
    // Strip raw order quantities right after BUY/SELL/REPLACE/CANCEL
    cleaned = cleaned.replace(
      /\b(BUY|SELL|REPLACE|CANCEL)\s+\d+(?:\.\d+)?\b/g,
      '$1 [QTY]'
    )
    // Strip monetary/canary 5+ digit numbers (including Privacy Canary 8362517 and full account numbers)
    cleaned = cleaned.replace(/(?<!\d)\d{5,}(?:\.\d+)?(?!\d)/g, '[REDACTED]')
    return cleaned.slice(0, 280)
  }

  private appendAudit(entry: Omit<BrokerLiveAuditRecord, 'id' | 'timestamp'>): BrokerLiveAuditRecord {
    const record: BrokerLiveAuditRecord = {
      id: this.idGenerator(),
      timestamp: this.nowProvider().toISOString(),
      ...entry,
      accountId: this.maskAuditAccountId(entry.accountId),
      summary: this.redactAuditSummary(entry.summary)
    }
    try {
      fs.mkdirSync(path.dirname(this.auditPath), { recursive: true })
      fs.appendFileSync(this.auditPath, `${JSON.stringify(record)}\n`, 'utf-8')
    } catch {
      // Audit append error must not leak secrets or crash caller
    }
    return record
  }

  public listBrokerLiveAudit(input?: ListBrokerLiveAuditInput): BrokerLiveAuditRecord[] {
    if (!fs.existsSync(this.auditPath)) return []
    const limit = Math.max(1, Math.min(500, Math.trunc(input?.limit ?? 100)))
    const providerFilter = input?.provider
    try {
      const content = fs.readFileSync(this.auditPath, 'utf-8')
      const lines = content.split(/\r?\n/).filter((l) => l.trim().length > 0)
      const parsed: BrokerLiveAuditRecord[] = []
      for (let i = lines.length - 1; i >= 0 && parsed.length < limit; i -= 1) {
        try {
          const item = JSON.parse(lines[i]) as BrokerLiveAuditRecord
          if (providerFilter && item.provider !== providerFilter) continue
          parsed.push(item)
        } catch {
          // Skip malformed line without breaking audit reader
        }
      }
      return parsed
    } catch {
      return []
    }
  }

  // -------------------------------------------------------------------------
  // IBKR Client Portal Gateway Config (Non-Secret Persistence)
  // -------------------------------------------------------------------------

  private loadIbkrGatewayConfig(): IbkrClientPortalConfig {
    const fallback = defaultIbkrGatewayConfig()
    if (!fs.existsSync(this.configPath)) return fallback
    try {
      const raw = JSON.parse(fs.readFileSync(this.configPath, 'utf-8')) as Partial<PersistedBrokerLiveConfig>
      const gw = raw?.ibkrGateway
      if (!gw || typeof gw !== 'object') return fallback
      let safeBaseUrl: string = fallback.baseUrl
      if (typeof gw.baseUrl === 'string' && gw.baseUrl.trim()) {
        try {
          const validated = validateIbkrGatewayBaseUrl(gw.baseUrl)
          safeBaseUrl = `${validated.protocol}//${validated.host}${validated.pathname.replace(/\/+$/, '')}`
        } catch {
          safeBaseUrl = fallback.baseUrl
        }
      }
      return {
        enabled: gw.enabled === true,
        baseUrl: safeBaseUrl,
        allowSelfSignedLoopbackTls: gw.allowSelfSignedLoopbackTls !== false,
        defaultAccountId:
          typeof gw.defaultAccountId === 'string' && gw.defaultAccountId.trim()
            ? gw.defaultAccountId.trim().slice(0, 64)
            : null,
        lastConnectedAt: typeof gw.lastConnectedAt === 'string' ? gw.lastConnectedAt : null,
        lastTickleAt: typeof gw.lastTickleAt === 'string' ? gw.lastTickleAt : null,
        lastAuthState:
          gw.lastAuthState === 'authenticated' ||
          gw.lastAuthState === 'unauthenticated' ||
          gw.lastAuthState === 'error'
            ? gw.lastAuthState
            : 'disconnected',
        lastError: typeof gw.lastError === 'string' ? gw.lastError : null
      }
    } catch {
      return fallback
    }
  }

  private saveIbkrGatewayConfig(config: IbkrClientPortalConfig): void {
    const payload: PersistedBrokerLiveConfig = {
      version: 1,
      ibkrGateway: config,
      readOnlyLock: this.getReadOnlyLock()
    }
    atomicWriteJson(this.configPath, payload)
  }

  /**
   * Default read-only safety lock (`Order Limit = 0`).
   * Defaults to `true` (hard-blocking all order mutations until user explicitly unlocks).
   */
  public getReadOnlyLock(): boolean {
    if (!fs.existsSync(this.configPath)) return true
    try {
      const raw = JSON.parse(fs.readFileSync(this.configPath, 'utf-8')) as Partial<PersistedBrokerLiveConfig>
      return raw?.readOnlyLock !== false
    } catch {
      return true
    }
  }

  public setReadOnlyLock(input: UpdateBrokerReadOnlyLockInput): BrokerLiveConfigSnapshot {
    const nextLocked = input.readOnlyLock !== false
    const currentGateway = this.loadIbkrGatewayConfig()
    const payload: PersistedBrokerLiveConfig = {
      version: 1,
      ibkrGateway: currentGateway,
      readOnlyLock: nextLocked
    }
    atomicWriteJson(this.configPath, payload)
    if (nextLocked) {
      this.revokeAllPendingApprovals('read_only_lock_enabled')
    }
    this.appendAudit({
      eventType: 'config_updated',
      source: 'ui',
      mode: this.getActiveMode(),
      provider: 'dual',
      accountId: null,
      symbol: null,
      action: null,
      approvalId: null,
      digest: null,
      brokerOrderId: null,
      outcome: 'ok',
      summary: nextLocked
        ? 'Enabled broker Order Limit = 0 read-only safety lock'
        : 'Explicitly unlocked broker order submission (Plan A 90s 2-step confirmation remains mandatory)'
    })
    return this.getBrokerLiveConfig()
  }

  private assertOrderSubmissionUnlocked(
    intent: BrokerOrderIntentInput | null,
    source: BrokerTradeSource
  ): void {
    if (!this.getReadOnlyLock()) return
    this.appendAudit({
      eventType: 'policy_blocked',
      source,
      mode: this.getActiveMode(),
      provider: intent?.provider ?? 'dual',
      accountId: intent?.accountId ?? null,
      symbol: intent?.symbol ?? null,
      action: intent?.action ?? null,
      approvalId: null,
      digest: null,
      brokerOrderId: intent?.orderId ?? null,
      outcome: 'blocked',
      summary: '[ORDER_LIMIT_ZERO_LOCKED] Broker read-only safety lock (Order Limit = 0) blocked order mutation'
    })
    throw new BrokerLiveError(
      'ORDER_LIMIT_ZERO_LOCKED',
      'Broker order submission is locked (Order Limit = 0). Unlock in Settings or Dual-Broker Hub before placing, replacing, or cancelling orders.'
    )
  }

  /**
   * Returns sanitized dual-broker live configuration (IBKR Flex + IBKR Client Portal + Schwab).
   * NEVER exposes any OAuth tokens, client secrets, Flex tokens, or approval nonces.
   */
  public getBrokerLiveConfig(): BrokerLiveConfigSnapshot {
    const mode = this.getActiveMode()
    const syncStatus = this.brokerSyncService.getStatus()
    const ibkrSync = syncStatus.providers.find((p) => p.provider === 'ibkr')
    const schwabSync = syncStatus.providers.find((p) => p.provider === 'schwab')
    const ibkrGateway = this.loadIbkrGatewayConfig()

    const ibkrFlexConfigured = Boolean(ibkrSync?.configured)
    const schwabConfigured = Boolean(schwabSync?.configured)
    const schwabHasAccountHash = Boolean(schwabSync?.schwabAccountHash)

    const ibkrConnected =
      mode === 'demo'
        ? true
        : ibkrGateway.enabled && ibkrGateway.lastAuthState === 'authenticated'
    const schwabConnected = mode === 'demo' ? true : schwabConfigured

    const providers: BrokerLiveProviderChannelStatus[] = [
      {
        provider: 'ibkr',
        ibkrFlexConfigured: mode === 'demo' ? true : ibkrFlexConfigured,
        ibkrGatewayEnabled: mode === 'demo' ? true : ibkrGateway.enabled,
        ibkrGatewayBaseUrl: ibkrGateway.baseUrl,
        ibkrGatewayAuthState: mode === 'demo' ? 'authenticated' : ibkrGateway.lastAuthState,
        connected: ibkrConnected,
        liveTradingCapable: mode === 'demo' ? true : ibkrConnected,
        accountCount: mode === 'demo' ? 1 : ibkrConnected ? 1 : 0,
        lastSyncedAt: ibkrGateway.lastConnectedAt ?? ibkrSync?.lastSyncedAt ?? null,
        lastError: mode === 'demo' ? null : ibkrGateway.lastError
      },
      {
        provider: 'schwab',
        schwabOAuthConfigured: mode === 'demo' ? true : schwabConfigured,
        schwabTokenExpiresAt: schwabSync?.schwabTokenExpiresAt ?? null,
        schwabHasAccountHash: mode === 'demo' ? true : schwabHasAccountHash,
        connected: schwabConnected,
        liveTradingCapable: mode === 'demo' ? true : schwabConfigured,
        accountCount: mode === 'demo' ? 1 : schwabConfigured ? 1 : 0,
        lastSyncedAt: schwabSync?.lastSyncedAt ?? null,
        lastError: null
      }
    ]

    return {
      mode,
      ibkrFlexConfigured: mode === 'demo' ? true : ibkrFlexConfigured,
      ibkrFlexQueryId: ibkrSync?.ibkrQueryId ?? null,
      ibkrGateway,
      schwabConfigured: mode === 'demo' ? true : schwabConfigured,
      schwabTokenExpiresAt: schwabSync?.schwabTokenExpiresAt ?? null,
      schwabHasAccountHash: mode === 'demo' ? true : schwabHasAccountHash,
      planAEnforced: true,
      readOnlyLock: this.getReadOnlyLock(),
      approvalTtlSeconds: BROKER_TRADE_APPROVAL_TTL_SECONDS,
      providers
    }
  }

  public updateIbkrGatewayConfig(input: UpdateIbkrGatewayConfigInput): BrokerLiveConfigSnapshot {
    const current = this.loadIbkrGatewayConfig()
    let nextBaseUrl = current.baseUrl
    if (input.baseUrl !== undefined) {
      try {
        const validated = validateIbkrGatewayBaseUrl(input.baseUrl)
        nextBaseUrl = `${validated.protocol}//${validated.host}${validated.pathname.replace(/\/+$/, '')}`
      } catch (err) {
        if (err instanceof IbkrClientPortalError) {
          throw new BrokerLiveError(err.code, err.message, err)
        }
        throw err
      }
    }

    const next: IbkrClientPortalConfig = {
      ...current,
      ...(input.enabled !== undefined ? { enabled: Boolean(input.enabled) } : {}),
      baseUrl: nextBaseUrl,
      ...(input.allowSelfSignedLoopbackTls !== undefined
        ? { allowSelfSignedLoopbackTls: Boolean(input.allowSelfSignedLoopbackTls) }
        : {}),
      ...(input.defaultAccountId !== undefined
        ? {
            defaultAccountId:
              input.defaultAccountId && input.defaultAccountId.trim().length > 0
                ? input.defaultAccountId.trim().slice(0, 64)
                : null
          }
        : {}),
      lastError: null
    }

    this.saveIbkrGatewayConfig(next)
    this.ibkrClient.configure({
      baseUrl: next.baseUrl,
      allowSelfSignedLoopbackTls: next.allowSelfSignedLoopbackTls
    })

    this.appendAudit({
      eventType: 'config_updated',
      source: 'ui',
      mode: this.getActiveMode(),
      provider: 'ibkr',
      accountId: next.defaultAccountId,
      symbol: null,
      action: null,
      approvalId: null,
      digest: null,
      brokerOrderId: null,
      outcome: 'ok',
      summary: `Updated IBKR Client Portal Gateway config (enabled=${next.enabled}, url=${next.baseUrl})`
    })

    return this.getBrokerLiveConfig()
  }

  public async testIbkrGatewayConnection(overrideBaseUrl?: string): Promise<IbkrGatewayTestResult> {
    if (overrideBaseUrl !== undefined) {
      try {
        validateIbkrGatewayBaseUrl(overrideBaseUrl)
      } catch (err) {
        if (err instanceof IbkrClientPortalError) {
          throw new BrokerLiveError(err.code, err.message, err)
        }
        throw err
      }
    }

    const mode = this.getActiveMode()
    const cfg = this.loadIbkrGatewayConfig()
    const targetUrl = overrideBaseUrl?.trim() || cfg.baseUrl

    if (mode === 'demo') {
      const checkedAt = this.nowProvider().toISOString()
      const isZh = getAppLocale() === 'zh-CN'
      return {
        reachable: true,
        authenticated: true,
        competing: false,
        connected: true,
        baseUrl: targetUrl,
        serverName: 'IBKR-Client-Portal-Demo',
        serverVersion: 'demo-local-1.0',
        accounts: ['U1849201'],
        checkedAt,
        latencyMs: 4,
        message: isZh
          ? '演示预览模式：本地模拟 IBKR Client Portal 网关连接（零网络请求）'
          : 'Demo Preview Mode: simulated IBKR Client Portal Gateway connection (zero network calls)'
      }
    }

    if (overrideBaseUrl) {
      this.ibkrClient.configure({
        baseUrl: targetUrl,
        allowSelfSignedLoopbackTls: cfg.allowSelfSignedLoopbackTls
      })
    }

    let result: IbkrGatewayTestResult
    try {
      result = await this.ibkrClient.checkAuthStatus()
    } catch (err) {
      if (err instanceof IbkrClientPortalError) {
        throw new BrokerLiveError(err.code, err.message, err)
      }
      throw err
    }

    const updated: IbkrClientPortalConfig = {
      ...cfg,
      lastConnectedAt: result.authenticated ? result.checkedAt : cfg.lastConnectedAt,
      lastAuthState: result.authenticated
        ? 'authenticated'
        : result.reachable
          ? 'unauthenticated'
          : 'error',
      defaultAccountId:
        cfg.defaultAccountId ?? (result.accounts.length > 0 ? result.accounts[0] : null),
      lastError: result.authenticated ? null : result.message
    }
    this.saveIbkrGatewayConfig(updated)

    this.appendAudit({
      eventType: 'gateway_test',
      source: 'ui',
      mode: 'real',
      provider: 'ibkr',
      accountId: updated.defaultAccountId,
      symbol: null,
      action: null,
      approvalId: null,
      digest: null,
      brokerOrderId: null,
      outcome: result.authenticated ? 'ok' : 'error',
      summary: result.message
    })

    return result
  }

  public async tickleIbkrGateway(): Promise<IbkrGatewayTickleResult> {
    const mode = this.getActiveMode()
    const cfg = this.loadIbkrGatewayConfig()

    if (mode === 'demo') {
      const isZh = getAppLocale() === 'zh-CN'
      return {
        ok: true,
        sessionIdPresent: true,
        authenticated: true,
        connected: true,
        competing: false,
        tickledAt: this.nowProvider().toISOString(),
        message: isZh
          ? '演示预览模式：本地模拟 IBKR Client Portal 会话保活（零网络请求）'
          : 'Demo Preview Mode: simulated IBKR Client Portal session keep-alive'
      }
    }

    try {
      const res = await this.ibkrClient.tickle()
      this.saveIbkrGatewayConfig({
        ...cfg,
        lastTickleAt: res.tickledAt,
        lastAuthState: res.authenticated ? 'authenticated' : 'unauthenticated',
        lastError: res.authenticated ? null : res.message
      })
      this.appendAudit({
        eventType: 'gateway_tickle',
        source: 'ui',
        mode: 'real',
        provider: 'ibkr',
        accountId: cfg.defaultAccountId,
        symbol: null,
        action: null,
        approvalId: null,
        digest: null,
        brokerOrderId: null,
        outcome: res.ok ? 'ok' : 'error',
        summary: res.message
      })
      return res
    } catch (err) {
      if (err instanceof IbkrClientPortalError) {
        throw new BrokerLiveError(err.code, err.message, err)
      }
      throw err
    }
  }

  // -------------------------------------------------------------------------
  // Realistic Dual-Broker Demo Preview Builder (Zero Outbound Network)
  // -------------------------------------------------------------------------

  private buildEffectiveFxRatesToBase(
    baseCurrency: CurrencyCode,
    mode: 'demo' | 'real' = this.getActiveMode()
  ): Record<string, number> {
    const provided = this.getFxRatesToBase()
    const merged: Record<string, number> = { [baseCurrency]: 1 }
    if (mode === 'demo') {
      const baseInUsd = DEFAULT_DEMO_FX_TO_USD[baseCurrency] ?? 1
      for (const [cur, usdRate] of Object.entries(DEFAULT_DEMO_FX_TO_USD)) {
        merged[cur] =
          cur === baseCurrency ? 1 : Math.round((usdRate / baseInUsd) * 1_000_000) / 1_000_000
      }
    }
    for (const [k, v] of Object.entries(provided)) {
      if (typeof v === 'number' && Number.isFinite(v) && v > 0) {
        merged[k] = v
      }
    }
    merged[baseCurrency] = 1
    return merged
  }

  private buildDemoBrokerLiveSnapshot(
    input?: GetBrokerLiveSnapshotInput
  ): BrokerLiveSnapshot {
    const now = this.nowProvider()
    const nowIso = now.toISOString()
    const baseCurrency = this.getBaseCurrency()
    const fxRates = this.buildEffectiveFxRatesToBase(baseCurrency, 'demo')
    const allowedProviders = new Set<BrokerLiveProviderId>(
      input?.providers && input.providers.length > 0 ? input.providers : ['ibkr', 'schwab']
    )

    const demoAccountsRaw: BrokerLiveAccountSummary[] = [
      {
        provider: 'ibkr',
        accountId: 'U1849201',
        accountAlias: 'IBKR Margin (U1849201)',
        accountType: 'MARGIN',
        currency: 'USD',
        netLiquidationMinor: 14_850_000, // $148,500.00
        cashBalanceMinor: 2_420_000, // $24,200.00
        buyingPowerMinor: 19_240_000, // $192,400.00
        equityWithLoanMinor: 14_850_000,
        maintenanceMarginMinor: 3_150_000, // $31,500.00
        initialMarginMinor: 3_620_000,
        excessLiquidityMinor: 11_700_000,
        unrealizedPnlMinor: 1_842_000, // +$18,420.00
        realizedPnlMinor: 412_500,
        marginUtilizationPct: 21.21,
        updatedAt: nowIso
      },
      {
        provider: 'schwab',
        accountId: 'SCHW-8841',
        accountAlias: 'Charles Schwab (***8841)',
        accountType: 'INDIVIDUAL',
        currency: 'USD',
        netLiquidationMinor: 11_280_000, // $112,800.00
        cashBalanceMinor: 1_865_000, // $18,650.00
        buyingPowerMinor: 11_280_000, // $112,800.00
        equityWithLoanMinor: 11_280_000,
        maintenanceMarginMinor: 1_620_000, // $16,200.00
        initialMarginMinor: 1_890_000,
        excessLiquidityMinor: 9_660_000,
        unrealizedPnlMinor: 1_164_000, // +$11,640.00
        realizedPnlMinor: 286_000,
        marginUtilizationPct: 14.36,
        updatedAt: nowIso
      }
    ]
    const allAccounts: BrokerLiveAccountSummary[] = demoAccountsRaw.filter((a) =>
      allowedProviders.has(a.provider)
    )

    const makePos = (args: {
      provider: BrokerLiveProviderId
      accountId: string
      symbol: string
      conid?: string
      name: string
      market: BrokerLivePosition['market']
      assetClass: BrokerLivePosition['assetClass']
      sector: string
      currency: CurrencyCode
      quantity: number
      avgCostPrice: number
      marketPrice: number
      dayPnlMinor?: number
    }): BrokerLivePosition => {
      const factor = currencyMinorFactor(args.currency)
      const mvMinor = Math.round(args.quantity * args.marketPrice * factor)
      const costMinor = Math.round(args.quantity * args.avgCostPrice * factor)
      const pnlMinor = mvMinor - costMinor
      const mvBaseMinor = convertMinorToBaseMinor(mvMinor, args.currency, baseCurrency, fxRates) ?? 0
      const costBaseMinor = convertMinorToBaseMinor(costMinor, args.currency, baseCurrency, fxRates) ?? 0
      const pnlBaseMinor = mvBaseMinor - costBaseMinor
      const pnlPct = costMinor > 0 ? Math.round((pnlMinor / costMinor) * 10_000) / 100 : 0
      return {
        id: `${args.provider}:${args.accountId}:${args.symbol}`,
        provider: args.provider,
        accountId: args.accountId,
        symbol: args.symbol,
        conid: args.conid ?? null,
        name: args.name,
        market: args.market,
        assetClass: args.assetClass,
        sector: args.sector,
        currency: args.currency,
        quantity: args.quantity,
        quantityScaled: Math.round(args.quantity * QTY_SCALE),
        avgCostPrice: args.avgCostPrice,
        marketPrice: args.marketPrice,
        marketValueMinor: mvMinor,
        marketValueBaseMinor: mvBaseMinor,
        costBasisMinor: costMinor,
        costBasisBaseMinor: costBaseMinor,
        unrealizedPnlMinor: pnlMinor,
        unrealizedPnlBaseMinor: pnlBaseMinor,
        unrealizedPnlPct: pnlPct,
        dayPnlMinor: args.dayPnlMinor ?? null,
        weightPct: 0,
        isOption: false
      }
    }

    const allPositions: BrokerLivePosition[] = [
      // IBKR (5 positions — AAPL & VOO intentionally overlap with Schwab)
      makePos({
        provider: 'ibkr',
        accountId: 'U1849201',
        symbol: 'AAPL',
        conid: '265598',
        name: 'Apple Inc.',
        market: 'US',
        assetClass: 'equity_us',
        sector: 'Technology',
        currency: 'USD',
        quantity: 120,
        avgCostPrice: 188.0,
        marketPrice: 228.5,
        dayPnlMinor: 21_600
      }),
      makePos({
        provider: 'ibkr',
        accountId: 'U1849201',
        symbol: 'VOO',
        conid: '136155102',
        name: 'Vanguard S&P 500 ETF',
        market: 'US',
        assetClass: 'etf',
        sector: 'Broad Market ETF',
        currency: 'USD',
        quantity: 65,
        avgCostPrice: 468.5,
        marketPrice: 542.0,
        dayPnlMinor: 16_900
      }),
      makePos({
        provider: 'ibkr',
        accountId: 'U1849201',
        symbol: 'NVDA',
        conid: '4815747',
        name: 'NVIDIA Corporation',
        market: 'US',
        assetClass: 'equity_us',
        sector: 'Semiconductors',
        currency: 'USD',
        quantity: 180,
        avgCostPrice: 98.2,
        marketPrice: 138.4,
        dayPnlMinor: 48_600
      }),
      makePos({
        provider: 'ibkr',
        accountId: 'U1849201',
        symbol: '00700.HK',
        conid: '152791428',
        name: 'Tencent Holdings Ltd.',
        market: 'HK',
        assetClass: 'equity_hk',
        sector: 'Communication Services',
        currency: 'HKD',
        quantity: 300,
        avgCostPrice: 352.0,
        marketPrice: 418.0,
        dayPnlMinor: 138_000
      }),
      makePos({
        provider: 'ibkr',
        accountId: 'U1849201',
        symbol: 'TLT',
        conid: '15547841',
        name: 'iShares 20+ Year Treasury Bond ETF',
        market: 'US',
        assetClass: 'fixed_income',
        sector: 'Fixed Income',
        currency: 'USD',
        quantity: 140,
        avgCostPrice: 96.4,
        marketPrice: 91.2,
        dayPnlMinor: -9_800
      }),
      // Charles Schwab (5 positions — AAPL & VOO overlap with IBKR)
      makePos({
        provider: 'schwab',
        accountId: 'SCHW-8841',
        symbol: 'AAPL',
        name: 'Apple Inc.',
        market: 'US',
        assetClass: 'equity_us',
        sector: 'Technology',
        currency: 'USD',
        quantity: 85,
        avgCostPrice: 195.0,
        marketPrice: 228.5,
        dayPnlMinor: 15_300
      }),
      makePos({
        provider: 'schwab',
        accountId: 'SCHW-8841',
        symbol: 'VOO',
        name: 'Vanguard S&P 500 ETF',
        market: 'US',
        assetClass: 'etf',
        sector: 'Broad Market ETF',
        currency: 'USD',
        quantity: 48,
        avgCostPrice: 485.0,
        marketPrice: 542.0,
        dayPnlMinor: 12_480
      }),
      makePos({
        provider: 'schwab',
        accountId: 'SCHW-8841',
        symbol: 'MSFT',
        name: 'Microsoft Corporation',
        market: 'US',
        assetClass: 'equity_us',
        sector: 'Technology',
        currency: 'USD',
        quantity: 55,
        avgCostPrice: 378.0,
        marketPrice: 426.8,
        dayPnlMinor: 18_700
      }),
      makePos({
        provider: 'schwab',
        accountId: 'SCHW-8841',
        symbol: 'JPM',
        name: 'JPMorgan Chase & Co.',
        market: 'US',
        assetClass: 'equity_us',
        sector: 'Financials',
        currency: 'USD',
        quantity: 90,
        avgCostPrice: 198.0,
        marketPrice: 242.5,
        dayPnlMinor: 11_700
      }),
      makePos({
        provider: 'schwab',
        accountId: 'SCHW-8841',
        symbol: 'SCHD',
        name: 'Schwab U.S. Dividend Equity ETF',
        market: 'US',
        assetClass: 'etf',
        sector: 'Broad Market ETF',
        currency: 'USD',
        quantity: 240,
        avgCostPrice: 77.8,
        marketPrice: 84.6,
        dayPnlMinor: 6_480
      })
    ].filter((p) => allowedProviders.has(p.provider))

    const opt1Exp = toIsoDateOffset(now, 6)
    const opt2Exp = toIsoDateOffset(now, 24)
    const demoOptionsRaw: BrokerLiveOptionPosition[] = [
      {
        id: 'ibkr:U1849201:opt:AAPL_240C',
        provider: 'ibkr',
        accountId: 'U1849201',
        brokerSymbol: `AAPL  ${opt1Exp.replace(/-/g, '').slice(2)}C00240000`,
        underlyingSymbol: 'AAPL',
        putCall: 'CALL',
        side: 'SHORT',
        strike: 240,
        strikeMinor: 24_000,
        expirationDate: opt1Exp,
        dteDays: 6,
        dteBucket: classifyOptionDteBucket(6),
        contracts: 2,
        currency: 'USD',
        marketPrice: 1.45,
        marketValueMinor: -29_000,
        marketValueBaseMinor: convertMinorToBaseMinor(-29_000, 'USD', baseCurrency, fxRates) ?? 0,
        costBasisMinor: 42_000,
        unrealizedPnlMinor: 13_000,
        unrealizedPnlBaseMinor: convertMinorToBaseMinor(13_000, 'USD', baseCurrency, fxRates) ?? 0,
        delta: -0.28,
        gamma: -0.021,
        theta: 0.14,
        vega: -0.09,
        impliedVolatility: 0.275,
        strategyHint: 'covered_call'
      },
      {
        id: 'schwab:SCHW-8841:opt:NVDA_125P',
        provider: 'schwab',
        accountId: 'SCHW-8841',
        brokerSymbol: `NVDA  ${opt2Exp.replace(/-/g, '').slice(2)}P00125000`,
        underlyingSymbol: 'NVDA',
        putCall: 'PUT',
        side: 'SHORT',
        strike: 125,
        strikeMinor: 12_500,
        expirationDate: opt2Exp,
        dteDays: 24,
        dteBucket: classifyOptionDteBucket(24),
        contracts: 1,
        currency: 'USD',
        marketPrice: 3.1,
        marketValueMinor: -31_000,
        marketValueBaseMinor: convertMinorToBaseMinor(-31_000, 'USD', baseCurrency, fxRates) ?? 0,
        costBasisMinor: 39_500,
        unrealizedPnlMinor: 8_500,
        unrealizedPnlBaseMinor: convertMinorToBaseMinor(8_500, 'USD', baseCurrency, fxRates) ?? 0,
        delta: 0.31,
        gamma: -0.018,
        theta: 0.11,
        vega: -0.12,
        impliedVolatility: 0.442,
        strategyHint: 'cash_secured_put'
      }
    ]
    const allOptions: BrokerLiveOptionPosition[] = demoOptionsRaw.filter((o) =>
      allowedProviders.has(o.provider)
    )

    const demoOrdersRaw: BrokerLiveWorkingOrder[] = [
      {
        orderId: 'DEMO-IBKR-1001',
        provider: 'ibkr',
        accountId: 'U1849201',
        symbol: 'NVDA',
        conid: '4815747',
        side: 'BUY',
        orderType: 'LMT',
        tif: 'DAY',
        quantity: 20,
        filledQuantity: 0,
        remainingQuantity: 20,
        limitPrice: 132.0,
        stopPrice: null,
        currency: 'USD',
        status: 'WORKING',
        submittedAt: nowIso,
        updatedAt: nowIso,
        description: 'BUY 20 NVDA LMT @ 132.00 DAY'
      },
      {
        orderId: 'DEMO-SCHW-2001',
        provider: 'schwab',
        accountId: 'SCHW-8841',
        symbol: 'MSFT',
        side: 'SELL',
        orderType: 'LMT',
        tif: 'GTC',
        quantity: 15,
        filledQuantity: 0,
        remainingQuantity: 15,
        limitPrice: 445.0,
        stopPrice: null,
        currency: 'USD',
        status: 'WORKING',
        submittedAt: nowIso,
        updatedAt: nowIso,
        description: 'SELL 15 MSFT LMT @ 445.00 GTC'
      }
    ]
    const allWorkingOrders: BrokerLiveWorkingOrder[] = demoOrdersRaw.filter(
      (o) => allowedProviders.has(o.provider) && !this.demoCancelledOrderIds.has(o.orderId)
    )

    const localPositions =
      input?.includeLocalLedgerDiff === false ? [] : this.getLocalPositions()
    const analytics = computeBrokerLiveAnalytics({
      accounts: allAccounts,
      positions: allPositions,
      optionPositions: allOptions,
      localPositions,
      baseCurrency,
      fxRatesToBase: fxRates
    })

    // Populate each position's portfolio weightPct relative to combinedNetLiquidation
    const denom = analytics.combinedNetLiquidationBaseMinor
    const weightedPositions = allPositions.map((p) => ({
      ...p,
      weightPct:
        denom > 0 ? Math.round((Math.max(0, p.marketValueBaseMinor) / denom) * 10_000) / 100 : 0
    }))

    const configSnap = this.getBrokerLiveConfig()
    return {
      mode: 'demo',
      fetchedAt: nowIso,
      baseCurrency,
      fxRatesUsed: fxRates,
      providerStatuses: configSnap.providers.filter((p) => allowedProviders.has(p.provider)),
      accounts: allAccounts,
      positions: weightedPositions,
      optionPositions: allOptions,
      workingOrders: allWorkingOrders,
      analytics,
      overlap: analytics.overlaps,
      optionsDte: analytics.optionsDteBuckets,
      ledgerDiff: analytics.ledgerDiff,
      warnings: []
    }
  }

  // -------------------------------------------------------------------------
  // Live Snapshot, Working Orders, Quotes & Option Chain
  // -------------------------------------------------------------------------

  /**
   * Synchronous read of the latest cached dual-broker live snapshot.
   * In Demo mode, returns deterministic Demo preview synchronously without any network calls.
   * In Real mode, returns the last fetched snapshot (or null if not fetched yet).
   */
  public getCachedBrokerLiveSnapshot(): BrokerLiveSnapshot | null {
    if (this.getActiveMode() === 'demo') {
      return this.buildDemoBrokerLiveSnapshot({ includeLocalLedgerDiff: true })
    }
    return this.lastCachedRealSnapshot
  }

  public async getBrokerLiveSnapshot(
    input?: GetBrokerLiveSnapshotInput
  ): Promise<BrokerLiveSnapshot> {
    const mode = this.getActiveMode()
    if (mode === 'demo') {
      return this.buildDemoBrokerLiveSnapshot(input)
    }

    const nowIso = this.nowProvider().toISOString()
    const baseCurrency = this.getBaseCurrency()
    const fxRates = this.buildEffectiveFxRatesToBase(baseCurrency, 'real')
    const targetProviders = new Set<BrokerLiveProviderId>(
      input?.providers && input.providers.length > 0 ? input.providers : ['ibkr', 'schwab']
    )

    const configSnap = this.getBrokerLiveConfig()
    const accounts: BrokerLiveAccountSummary[] = []
    const positions: BrokerLivePosition[] = []
    const optionPositions: BrokerLiveOptionPosition[] = []
    const workingOrders: BrokerLiveWorkingOrder[] = []
    const warnings: string[] = []
    const providerStatuses = configSnap.providers
      .filter((p) => targetProviders.has(p.provider))
      .map((p) => ({ ...p }))

    const tasks: Array<Promise<void>> = []

    if (targetProviders.has('ibkr') && configSnap.ibkrGateway.enabled) {
      tasks.push(
        (async () => {
          const statusEntry = providerStatuses.find((p) => p.provider === 'ibkr')
          try {
            const acctIds = await this.ibkrClient.listAccounts()
            const resolvedIds =
              acctIds.length > 0
                ? acctIds
                : configSnap.ibkrGateway.defaultAccountId
                  ? [configSnap.ibkrGateway.defaultAccountId]
                  : []
            for (const acctId of resolvedIds) {
              const [summary, posRes] = await Promise.all([
                this.ibkrClient.getAccountSummary(acctId),
                this.ibkrClient.getLivePositions(acctId, {
                  baseCurrency,
                  fxRatesToBase: fxRates
                })
              ])
              accounts.push(summary)
              positions.push(...posRes.positions)
              optionPositions.push(...posRes.optionPositions)
            }
            const orders = await this.ibkrClient.getLiveOrders()
            workingOrders.push(...orders)
            if (statusEntry) {
              statusEntry.connected = true
              statusEntry.liveTradingCapable = true
              statusEntry.accountCount = resolvedIds.length
              statusEntry.lastSyncedAt = nowIso
              statusEntry.lastError = null
            }
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err)
            warnings.push(`IBKR Client Portal Gateway: ${msg}`)
            if (statusEntry) {
              statusEntry.connected = false
              statusEntry.lastError = msg
            }
          }
        })()
      )
    }

    if (targetProviders.has('schwab') && configSnap.schwabConfigured) {
      tasks.push(
        (async () => {
          const statusEntry = providerStatuses.find((p) => p.provider === 'schwab')
          try {
            const res = await this.schwabClient.getAccountsAndPositions({
              baseCurrency,
              fxRatesToBase: fxRates
            })
            accounts.push(...res.accounts)
            positions.push(...res.positions)
            optionPositions.push(...res.optionPositions)
            const primaryHash =
              res.resolvedAccountHashes[0] ?? this.brokerSyncService.getSchwabAccountHash()
            try {
              const orders = await this.schwabClient.getLiveOrders(primaryHash)
              workingOrders.push(...orders)
            } catch (orderErr) {
              warnings.push(
                `Schwab orders fetch warning: ${orderErr instanceof Error ? orderErr.message : String(orderErr)}`
              )
            }
            if (statusEntry) {
              statusEntry.connected = true
              statusEntry.liveTradingCapable = true
              statusEntry.accountCount = res.accounts.length
              statusEntry.lastSyncedAt = nowIso
              statusEntry.lastError = null
            }
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err)
            warnings.push(`Charles Schwab API: ${msg}`)
            if (statusEntry) {
              statusEntry.connected = false
              statusEntry.lastError = msg
            }
          }
        })()
      )
    }

    await Promise.all(tasks)

    const localPositions =
      input?.includeLocalLedgerDiff === false ? [] : this.getLocalPositions()
    const analytics = computeBrokerLiveAnalytics({
      accounts,
      positions,
      optionPositions,
      localPositions,
      baseCurrency,
      fxRatesToBase: fxRates
    })

    if (analytics.missingFxCurrencies && analytics.missingFxCurrencies.length > 0) {
      warnings.push(
        `Missing live FX rate to ${baseCurrency} for: ${analytics.missingFxCurrencies.join(', ')} (excluded from base totals; never defaulted to 1:1)`
      )
    }

    const denom = analytics.combinedNetLiquidationBaseMinor
    const weightedPositions = positions.map((p) => ({
      ...p,
      weightPct:
        denom > 0 ? Math.round((Math.max(0, p.marketValueBaseMinor) / denom) * 10_000) / 100 : 0
    }))

    const snapshot: BrokerLiveSnapshot = {
      mode: 'real',
      fetchedAt: nowIso,
      baseCurrency,
      fxRatesUsed: fxRates,
      providerStatuses,
      accounts,
      positions: weightedPositions,
      optionPositions,
      workingOrders,
      analytics,
      overlap: analytics.overlaps,
      optionsDte: analytics.optionsDteBuckets,
      ledgerDiff: analytics.ledgerDiff,
      warnings
    }

    this.lastCachedRealSnapshot = snapshot
    this.appendAudit({
      eventType: 'snapshot_fetched',
      source: 'system',
      mode: 'real',
      provider: 'dual',
      accountId: null,
      symbol: null,
      action: null,
      approvalId: null,
      digest: null,
      brokerOrderId: null,
      outcome: 'ok',
      summary: `Fetched live snapshot (${accounts.length} accounts, ${positions.length} positions, ${optionPositions.length} options, ${workingOrders.length} orders)`
    })

    return snapshot
  }

  public async getLiveWorkingOrders(
    provider?: BrokerLiveProviderId
  ): Promise<BrokerLiveWorkingOrder[]> {
    const snap = await this.getBrokerLiveSnapshot({
      providers: provider ? [provider] : undefined,
      includeLocalLedgerDiff: false
    })
    return snap.workingOrders
  }

  public async getBrokerLiveQuotes(input: GetBrokerLiveQuotesInput): Promise<BrokerLiveQuote[]> {
    const symbols = Array.from(
      new Set(input.symbols.map((s) => s.trim().toUpperCase()).filter(Boolean))
    )
    if (symbols.length === 0) return []

    if (this.getActiveMode() === 'demo') {
      const demoSnap = this.buildDemoBrokerLiveSnapshot({ includeLocalLedgerDiff: false })
      const nowIso = this.nowProvider().toISOString()
      const demoPriceMap = new Map<string, { price: number; currency: CurrencyCode }>()
      for (const p of demoSnap.positions) {
        demoPriceMap.set(p.symbol.toUpperCase(), { price: p.marketPrice, currency: p.currency })
      }
      return symbols.map((sym) => {
        const hit = demoPriceMap.get(sym)
        const basePrice = hit?.price ?? 100
        return {
          provider: input.provider,
          symbol: sym,
          currency: hit?.currency ?? 'USD',
          lastPrice: basePrice,
          bidPrice: Math.round((basePrice - 0.05) * 100) / 100,
          askPrice: Math.round((basePrice + 0.05) * 100) / 100,
          change: 1.25,
          changePct: 0.65,
          volume: 14_250_000,
          high: Math.round(basePrice * 1.015 * 100) / 100,
          low: Math.round(basePrice * 0.988 * 100) / 100,
          close: Math.round((basePrice - 1.25) * 100) / 100,
          quotedAt: nowIso,
          delayed: false
        }
      })
    }

    try {
      if (input.provider === 'ibkr') {
        return await this.ibkrClient.getLiveQuote(symbols)
      }
      return await this.schwabClient.getLiveQuotes(symbols)
    } catch (err) {
      if (err instanceof IbkrClientPortalError || err instanceof SchwabFullTraderError) {
        throw new BrokerLiveError(err.code, err.message, err)
      }
      throw err
    }
  }

  public async getBrokerOptionChain(
    input: GetBrokerOptionChainInput
  ): Promise<BrokerOptionChainSnapshot> {
    const symbol = input.symbol.trim().toUpperCase()
    if (!symbol) {
      throw new BrokerLiveError('VALIDATION_ERROR', 'Option chain underlying symbol is required')
    }

    if (this.getActiveMode() === 'demo') {
      const now = this.nowProvider()
      const demoSnap = this.buildDemoBrokerLiveSnapshot({ includeLocalLedgerDiff: false })
      const underlyingPrice =
        demoSnap.positions.find((p) => p.symbol.toUpperCase() === symbol)?.marketPrice ?? 228.5
      const exp1 = toIsoDateOffset(now, 7)
      const exp2 = toIsoDateOffset(now, 28)
      const baseStrike = Math.round(underlyingPrice / 5) * 5
      const strikes = [baseStrike - 10, baseStrike - 5, baseStrike, baseStrike + 5, baseStrike + 10]
      const calls: BrokerOptionChainContract[] = []
      const puts: BrokerOptionChainContract[] = []

      for (const [exp, dte] of [
        [exp1, 7],
        [exp2, 28]
      ] as const) {
        for (const strike of strikes) {
          const intrinsicCall = Math.max(0, underlyingPrice - strike)
          const intrinsicPut = Math.max(0, strike - underlyingPrice)
          const timeVal = Math.round((Math.sqrt(dte / 30) * underlyingPrice * 0.025) * 100) / 100
          const callMark = Math.round((intrinsicCall + timeVal) * 100) / 100
          const putMark = Math.round((intrinsicPut + timeVal) * 100) / 100
          const moneyness = (underlyingPrice - strike) / Math.max(1, underlyingPrice)
          const callDelta = Math.max(0.05, Math.min(0.95, Math.round((0.5 + moneyness * 4) * 100) / 100))
          calls.push({
            contractSymbol: `${symbol}_${exp}_C_${strike}`,
            underlyingSymbol: symbol,
            putCall: 'CALL',
            expirationDate: exp,
            dteDays: dte,
            strike,
            bid: Math.max(0.05, Math.round((callMark - 0.1) * 100) / 100),
            ask: Math.round((callMark + 0.1) * 100) / 100,
            last: callMark,
            mark: callMark,
            volume: 1240,
            openInterest: 8420,
            delta: callDelta,
            gamma: 0.022,
            theta: -0.13,
            vega: 0.11,
            impliedVolatility: 0.285,
            inTheMoney: strike < underlyingPrice
          })
          puts.push({
            contractSymbol: `${symbol}_${exp}_P_${strike}`,
            underlyingSymbol: symbol,
            putCall: 'PUT',
            expirationDate: exp,
            dteDays: dte,
            strike,
            bid: Math.max(0.05, Math.round((putMark - 0.1) * 100) / 100),
            ask: Math.round((putMark + 0.1) * 100) / 100,
            last: putMark,
            mark: putMark,
            volume: 980,
            openInterest: 6150,
            delta: Math.round((callDelta - 1) * 100) / 100,
            gamma: 0.022,
            theta: -0.12,
            vega: 0.11,
            impliedVolatility: 0.295,
            inTheMoney: strike > underlyingPrice
          })
        }
      }

      return {
        provider: input.provider,
        underlyingSymbol: symbol,
        underlyingPrice,
        currency: 'USD',
        fetchedAt: now.toISOString(),
        expirations: [exp1, exp2],
        calls: input.contractType === 'PUT' ? [] : calls,
        puts: input.contractType === 'CALL' ? [] : puts,
        mode: 'demo'
      }
    }

    if (input.provider === 'schwab') {
      try {
        return await this.schwabClient.getOptionChain(input)
      } catch (err) {
        if (err instanceof SchwabFullTraderError) {
          throw new BrokerLiveError(err.code, err.message, err)
        }
        throw err
      }
    }

    if (input.provider === 'ibkr') {
      try {
        return await this.ibkrClient.getOptionChain(input)
      } catch (err) {
        if (err instanceof IbkrClientPortalError) {
          throw new BrokerLiveError(err.code, err.message, err)
        }
        throw err
      }
    }

    throw new BrokerLiveError(
      'VALIDATION_ERROR',
      `Unsupported option chain provider: ${String(input.provider)}`
    )
  }

  public async getPriceHistory(
    input: GetBrokerPriceHistoryInput
  ): Promise<BrokerPriceHistoryResponse> {
    const symbol = input.symbol.trim().toUpperCase()
    if (!symbol) {
      throw new BrokerLiveError('VALIDATION_ERROR', 'Price history symbol is required')
    }
    const mode = this.getActiveMode()
    if (mode === 'demo') {
      const nowMs = this.nowProvider().getTime()
      const stepMsMap: Record<GetBrokerPriceHistoryInput['interval'], number> = {
        '1m': 60_000,
        '5m': 5 * 60_000,
        '15m': 15 * 60_000,
        '30m': 30 * 60_000,
        '1d': 86_400_000,
        '1w': 7 * 86_400_000,
        '1mo': 30 * 86_400_000
      }
      const stepMs = stepMsMap[input.interval] ?? 86_400_000
      const base = symbol === 'NVDA' ? 135 : symbol === 'AAPL' ? 228 : 100
      const bars: BrokerPriceHistoryBar[] = Array.from({ length: 24 }, (_, idx) => {
        const ts = nowMs - (23 - idx) * stepMs
        const open = Math.round((base + Math.sin(idx / 3) * 2.5) * 100) / 100
        const close = Math.round((open + Math.cos(idx / 2) * 1.4) * 100) / 100
        const high = Math.round((Math.max(open, close) + 0.9) * 100) / 100
        const low = Math.round((Math.min(open, close) - 0.8) * 100) / 100
        const iso = new Date(ts).toISOString()
        return {
          timestampMs: ts,
          time:
            input.interval === '1d' || input.interval === '1w' || input.interval === '1mo'
              ? iso.slice(0, 10)
              : iso,
          open,
          high,
          low,
          close,
          volume: 150_000 + idx * 8_500
        }
      })
      return {
        provider: input.provider,
        symbol,
        interval: input.interval,
        currency: 'USD',
        bars,
        fetchedAt: this.nowProvider().toISOString(),
        mode: 'demo',
        sourceNote: 'Demo Local Simulated Bars'
      }
    }

    if (input.provider === 'schwab') {
      try {
        return await this.schwabClient.getPriceHistory(input)
      } catch (err) {
        if (err instanceof SchwabFullTraderError) {
          throw new BrokerLiveError(err.code, err.message, err)
        }
        throw err
      }
    }

    try {
      return await this.ibkrClient.getPriceHistory(input)
    } catch (err) {
      if (err instanceof IbkrClientPortalError) {
        throw new BrokerLiveError(err.code, err.message, err)
      }
      throw err
    }
  }

  // -------------------------------------------------------------------------
  // Order What-If Preview & Post-Trade Concentration Impact
  // -------------------------------------------------------------------------

  public async previewBrokerOrderWhatIf(
    rawIntent: BrokerOrderIntentInput,
    source: BrokerTradeSource = 'ui'
  ): Promise<BrokerOrderWhatIfPreview> {
    let intent: BrokerOrderIntentInput
    try {
      intent = validateTradeOrderIntentStrict(rawIntent)
    } catch (err) {
      this.appendAudit({
        eventType: 'policy_blocked',
        source,
        mode: this.getActiveMode(),
        provider:
          rawIntent && (rawIntent.provider === 'ibkr' || rawIntent.provider === 'schwab')
            ? rawIntent.provider
            : 'dual',
        accountId: typeof rawIntent?.accountId === 'string' ? rawIntent.accountId : null,
        symbol: typeof rawIntent?.symbol === 'string' ? rawIntent.symbol : null,
        action: null,
        approvalId: null,
        digest: null,
        brokerOrderId: null,
        outcome: 'blocked',
        summary: err instanceof Error ? err.message : 'Blocked invalid or forbidden order intent'
      })
      throw err
    }

    const mode = this.getActiveMode()
    const cachedSnap = this.getCachedBrokerLiveSnapshot()
    const baseCurrency = cachedSnap?.baseCurrency ?? this.getBaseCurrency()
    const fxRates = cachedSnap?.fxRatesUsed ?? this.buildEffectiveFxRatesToBase(baseCurrency, mode)
    const currency: CurrencyCode = intent.currency ?? 'USD'
    const factor = currencyMinorFactor(currency)

    // For REPLACE, validate side against existing working order when known
    if (intent.action === 'REPLACE' && intent.orderId) {
      const existingOrder = cachedSnap?.workingOrders.find(
        (o) => o.orderId === intent.orderId && o.provider === intent.provider
      )
      if (existingOrder) {
        if (intent.side && intent.side !== existingOrder.side) {
          throw new BrokerLiveError(
            'VALIDATION_ERROR',
            `REPLACE order side "${intent.side}" conflicts with existing working order side "${existingOrder.side}"`
          )
        }
        if (!intent.side) {
          intent = { ...intent, side: existingOrder.side }
        }
      }
    }

    const side: BrokerLiveOrderSide =
      intent.side ?? (intent.action === 'SELL' ? 'SELL' : 'BUY')
    const orderType: BrokerLiveOrderType = intent.orderType ?? 'LMT'
    const tif: BrokerLiveOrderTif = intent.tif ?? 'DAY'
    const quantity = intent.quantity ?? 0

    // Cancellation preview (zero new capital or margin required)
    if (intent.action === 'CANCEL') {
      const existingOrder = cachedSnap?.workingOrders.find(
        (o) => o.orderId === intent.orderId && o.provider === intent.provider
      )
      const weight = computePostTradeWeightImpact({
        symbol: intent.symbol,
        action: 'CANCEL',
        side: existingOrder?.side ?? side,
        estimatedOrderValueBaseMinor: 0,
        positions: cachedSnap?.positions ?? [],
        combinedNetLiquidationBaseMinor: cachedSnap?.analytics.combinedNetLiquidationBaseMinor ?? 0
      })

      const isZh = getAppLocale() === 'zh-CN'
      const cancelPreview: BrokerOrderWhatIfPreviewWithCode = {
        provider: intent.provider,
        accountId: intent.accountId,
        action: 'CANCEL',
        symbol: intent.symbol,
        side: existingOrder?.side ?? side,
        quantity: existingOrder?.remainingQuantity ?? quantity,
        orderType: existingOrder?.orderType ?? orderType,
        limitPrice: existingOrder?.limitPrice ?? intent.limitPrice ?? null,
        stopPrice: existingOrder?.stopPrice ?? intent.stopPrice ?? null,
        tif: existingOrder?.tif ?? tif,
        currency,
        estimatedPrice: existingOrder?.limitPrice ?? 0,
        estimatedAmountMinor: 0,
        estimatedCommissionMinor: 0,
        estimatedTotalCostMinor: 0,
        marginImpactMinor: 0,
        equityWithLoanChangeMinor: 0,
        buyingPowerAfterMinor: null,
        currentPositionWeightPct: weight.currentPositionWeightPct,
        postTradePositionWeightPct: weight.postTradePositionWeightPct,
        weightDeltaPct: 0,
        warnings: [
          isZh
            ? `撤单委托 ${intent.orderId} 须经过方案一两步人工确认后方可执行`
            : `Plan A 2-step confirmation required to cancel working order ${intent.orderId}`
        ],
        warningCode: 'cancel_requires_confirmation',
        warningCodes: ['cancel_requires_confirmation'],
        previewedAt: this.nowProvider().toISOString(),
        mode,
        source: mode === 'demo' ? 'demo_simulated' : 'local_estimate'
      }

      this.appendAudit({
        eventType: 'whatif_preview',
        source,
        mode,
        provider: intent.provider,
        accountId: intent.accountId,
        symbol: intent.symbol,
        action: 'CANCEL',
        approvalId: null,
        digest: null,
        brokerOrderId: intent.orderId ?? null,
        outcome: 'ok',
        summary: `Previewed CANCEL for order ${intent.orderId} (${intent.symbol})`
      })
      return cancelPreview
    }

    let preview: BrokerOrderWhatIfPreviewWithCode
    const isZh = getAppLocale() === 'zh-CN'

    if (mode === 'demo') {
      const demoSnap = cachedSnap ?? this.buildDemoBrokerLiveSnapshot({ includeLocalLedgerDiff: false })
      const matchedPos = demoSnap.positions.find(
        (p) => p.symbol.toUpperCase() === intent.symbol.toUpperCase()
      )
      const matchedAcct = demoSnap.accounts.find(
        (a) => a.provider === intent.provider && a.accountId === intent.accountId
      ) ?? demoSnap.accounts.find((a) => a.provider === intent.provider)

      const estPrice =
        intent.limitPrice ?? intent.stopPrice ?? matchedPos?.marketPrice ?? 150.0
      const estAmountMinor = Math.round(quantity * estPrice * factor)
      const estCommissionMinor =
        intent.provider === 'ibkr'
          ? Math.max(100, Math.round(quantity * 0.005 * factor))
          : 0
      const estTotalMinor =
        side === 'BUY' ? estAmountMinor + estCommissionMinor : Math.max(0, estAmountMinor - estCommissionMinor)
      const marginImpactMinor =
        side === 'BUY' ? Math.round(estAmountMinor * 0.25) : -Math.round(estAmountMinor * 0.25)
      const buyingPowerAfterMinor = matchedAcct
        ? Math.max(
            0,
            matchedAcct.buyingPowerMinor + (side === 'BUY' ? -estAmountMinor : estAmountMinor)
          )
        : null

      preview = {
        provider: intent.provider,
        accountId: intent.accountId,
        action: intent.action,
        symbol: intent.symbol,
        side,
        quantity,
        orderType,
        limitPrice: intent.limitPrice ?? null,
        stopPrice: intent.stopPrice ?? null,
        tif,
        currency,
        estimatedPrice: estPrice,
        estimatedAmountMinor: estAmountMinor,
        estimatedCommissionMinor: estCommissionMinor,
        estimatedTotalCostMinor: estTotalMinor,
        marginImpactMinor,
        equityWithLoanChangeMinor: -estCommissionMinor,
        buyingPowerAfterMinor,
        currentPositionWeightPct: 0,
        postTradePositionWeightPct: 0,
        weightDeltaPct: 0,
        warnings: [
          isZh
            ? '演示预览模式：当前假设模拟测算在本地完成，未向券商发送任何真实网络请求。'
            : 'Demo Preview Mode: What-If calculation is simulated locally with zero broker API traffic.'
        ],
        warningCode: 'demo_simulated',
        warningCodes: ['demo_simulated'],
        previewedAt: this.nowProvider().toISOString(),
        mode: 'demo',
        source: 'demo_simulated'
      }
    } else {
      try {
        if (intent.provider === 'ibkr') {
          const resolvedContract = await this.ibkrClient.resolveContract(intent.symbol, 'STK')
          if (!resolvedContract) {
            throw new BrokerLiveError(
              'VALIDATION_ERROR',
              `Unable to resolve unambiguous IBKR STK contract for symbol "${intent.symbol}"`
            )
          }
          if (intent.conid && intent.conid !== resolvedContract.conid) {
            throw new BrokerLiveError(
              'VALIDATION_ERROR',
              `Provided conid "${intent.conid}" conflicts with resolved IBKR STK contract conid "${resolvedContract.conid}" for "${intent.symbol}"`
            )
          }
          const frozenIntent: BrokerOrderIntentInput = {
            ...intent,
            conid: resolvedContract.conid,
            currency: intent.currency ?? resolvedContract.currency ?? 'USD'
          }
          const rawPreview = await this.ibkrClient.previewOrder(
            frozenIntent.accountId,
            frozenIntent
          )
          preview = {
            ...rawPreview,
            resolvedConid: resolvedContract.conid,
            resolvedExchange: resolvedContract.exchange,
            resolvedCurrency: resolvedContract.currency ?? rawPreview.currency
          }
        } else {
          preview = await this.schwabClient.previewOrder(intent.accountId, intent)
        }
      } catch (err) {
        if (err instanceof IbkrClientPortalError || err instanceof SchwabFullTraderError) {
          throw new BrokerLiveError(err.code, err.message, err)
        }
        throw err
      }
    }

    const orderBaseMinor = convertMinorToBaseMinor(
      preview.estimatedAmountMinor,
      currency,
      baseCurrency,
      fxRates
    )
    const weightImpact =
      orderBaseMinor !== null
        ? computePostTradeWeightImpact({
            symbol: intent.symbol,
            action: intent.action,
            side,
            estimatedOrderValueBaseMinor: orderBaseMinor,
            positions: cachedSnap?.positions ?? [],
            combinedNetLiquidationBaseMinor:
              cachedSnap?.analytics.combinedNetLiquidationBaseMinor ?? 0
          })
        : {
            currentPositionWeightPct: 0,
            postTradePositionWeightPct: 0,
            weightDeltaPct: 0
          }

    const warningCodes: BrokerWhatIfWarningCode[] = [...(preview.warningCodes ?? [])]
    const enriched: BrokerOrderWhatIfPreviewWithCode = {
      ...preview,
      currentPositionWeightPct: weightImpact.currentPositionWeightPct,
      postTradePositionWeightPct: weightImpact.postTradePositionWeightPct,
      weightDeltaPct: weightImpact.weightDeltaPct,
      warningCode: preview.warningCode ?? null,
      warningCodes
    }

    if (enriched.postTradePositionWeightPct >= 20 && side === 'BUY') {
      if (!warningCodes.includes('high_concentration')) {
        warningCodes.push('high_concentration')
      }
      if (!enriched.warningCode) {
        enriched.warningCode = 'high_concentration'
      }
      enriched.warnings = [
        ...enriched.warnings,
        isZh
          ? `交易后 ${intent.symbol} 单一标的权重将达 ${enriched.postTradePositionWeightPct}%（已触发 ≥ 20% 集中度护栏）`
          : `Post-trade concentration in ${intent.symbol} reaches ${enriched.postTradePositionWeightPct}% (>= 20% single-name guardrail)`
      ]
    }

    this.appendAudit({
      eventType: 'whatif_preview',
      source,
      mode,
      provider: intent.provider,
      accountId: intent.accountId,
      symbol: intent.symbol,
      action: intent.action,
      approvalId: null,
      digest: null,
      brokerOrderId: intent.orderId ?? null,
      outcome: 'ok',
      summary: `What-If preview ${intent.action} ${quantity} ${intent.symbol} (${enriched.source})`
    })

    return enriched
  }

  // -------------------------------------------------------------------------
  // Plan A Step 1: Request Human Confirmation (NEVER Dispatches Order!)
  // -------------------------------------------------------------------------

  public async requestLiveTradeApproval(
    rawIntent: BrokerOrderIntentInput,
    source: BrokerTradeSource = 'ui'
  ): Promise<RequestLiveTradeApprovalResult> {
    let intent = validateTradeOrderIntentStrict(rawIntent)
    this.assertOrderSubmissionUnlocked(intent, source)
    const mode = this.getActiveMode()

    // Verify target order existence & side consistency when working orders snapshot is available
    const cachedSnap = this.getCachedBrokerLiveSnapshot()
    if (mode === 'real' && cachedSnap && (intent.action === 'CANCEL' || intent.action === 'REPLACE') && intent.orderId) {
      const providerOrders = cachedSnap.workingOrders.filter((o) => o.provider === intent.provider)
      const matchedOrder = providerOrders.find((o) => o.orderId === intent.orderId)
      if (providerOrders.length > 0 && !matchedOrder) {
        throw new BrokerLiveError(
          'VALIDATION_ERROR',
          `Target order "${intent.orderId}" was not found in active working orders for ${intent.provider}`
        )
      }
      if (intent.action === 'REPLACE' && matchedOrder) {
        if (intent.side && intent.side !== matchedOrder.side) {
          throw new BrokerLiveError(
            'VALIDATION_ERROR',
            `REPLACE order side "${intent.side}" conflicts with existing working order side "${matchedOrder.side}"`
          )
        }
        if (!intent.side) {
          intent = { ...intent, side: matchedOrder.side }
        }
      }
    }

    const preview = await this.previewBrokerOrderWhatIf(intent, source)

    // Hard broker preview rejections MUST refuse to create an approvable ticket!
    if (preview.rejects && preview.rejects.length > 0) {
      this.appendAudit({
        eventType: 'policy_blocked',
        source,
        mode,
        provider: intent.provider,
        accountId: intent.accountId,
        symbol: intent.symbol,
        action: intent.action,
        approvalId: null,
        digest: null,
        brokerOrderId: intent.orderId ?? null,
        outcome: 'blocked',
        summary: `Broker preview rejected order intent (${preview.rejects.length} hard reject(s))`
      })
      throw new BrokerLiveError(
        'VALIDATION_ERROR',
        `Broker preview rejected order intent: ${preview.rejects.join('; ')}`
      )
    }

    // Freeze canonical normalized intent (including resolved IBKR conid) shared across approval & submit
    const canonicalIntent: BrokerOrderIntentInput = {
      ...intent,
      side: intent.action === 'CANCEL' ? intent.side : preview.side,
      conid: preview.resolvedConid ?? intent.conid ?? null,
      currency: preview.resolvedCurrency ?? intent.currency ?? 'USD'
    }

    const pendingRecord = this.approvalGate.createPendingApproval({
      intent: canonicalIntent,
      preview,
      source,
      mode
    })

    this.appendAudit({
      eventType: 'approval_requested',
      source,
      mode,
      provider: intent.provider,
      accountId: intent.accountId,
      symbol: intent.symbol,
      action: intent.action,
      approvalId: pendingRecord.approvalId,
      digest: pendingRecord.digest,
      brokerOrderId: intent.orderId ?? null,
      outcome: 'pending',
      summary: `Plan A approval requested (${source}) for ${intent.action} ${intent.quantity ?? ''} ${intent.symbol} — awaiting human confirmation (90s TTL)`
    })

    // Broadcast full pending approval (with nonce) strictly to trusted Electron main window
    this.emitTradeApprovalRequested(pendingRecord)

    // Explicitly OMIT `nonce` from the returned result so MCP/AI callers can NEVER self-approve!
    return {
      status: 'pending_human_confirmation',
      approvalId: pendingRecord.approvalId,
      digest: pendingRecord.digest,
      source: pendingRecord.source,
      mode: pendingRecord.mode,
      requestedAt: pendingRecord.requestedAt,
      expiresAt: pendingRecord.expiresAt,
      ttlSeconds: pendingRecord.ttlSeconds,
      intent: pendingRecord.intent,
      preview: pendingRecord.preview,
      message:
        'Plan A safety gate active: order NOT executed. Human review and checkbox confirmation in the Gildstep desktop modal is required within 90 seconds.'
    }
  }

  public listPendingTradeApprovals(): BrokerPendingTradeApproval[] {
    const expired = this.approvalGate.pruneExpired()
    for (const item of expired) {
      this.appendAudit({
        eventType: 'approval_expired',
        source: item.source,
        mode: item.mode,
        provider: item.intent.provider,
        accountId: item.intent.accountId,
        symbol: item.intent.symbol,
        action: item.intent.action,
        approvalId: item.approvalId,
        digest: item.digest,
        brokerOrderId: item.intent.orderId,
        outcome: 'rejected',
        summary: `Plan A trade approval ${item.approvalId} expired after ${item.ttlSeconds}s TTL`
      })
    }
    return this.approvalGate.listPending()
  }

  // -------------------------------------------------------------------------
  // Plan A Step 2: Human Resolution (Verify + Single-Use Consume + Dispatch)
  // -------------------------------------------------------------------------

  public async resolveLiveTradeApproval(
    input: ResolveLiveTradeApprovalInput
  ): Promise<BrokerLiveExecutionReceipt> {
    if (input.decision === 'approve') {
      this.assertOrderSubmissionUnlocked(null, 'ui')
    }
    let consumed: { record: BrokerPendingTradeApproval; decision: 'approve' | 'reject' }
    try {
      consumed = this.approvalGate.verifyAndConsume(input)
    } catch (err) {
      if (err instanceof BrokerLiveError) {
        const auditEvent: BrokerLiveAuditEventType =
          err.code === 'APPROVAL_EXPIRED' ? 'approval_expired' : 'policy_blocked'
        this.appendAudit({
          eventType: auditEvent,
          source: 'ui',
          mode: this.getActiveMode(),
          provider: 'dual',
          accountId: null,
          symbol: null,
          action: null,
          approvalId: input.approvalId ?? null,
          digest: input.expectedDigest ?? null,
          brokerOrderId: null,
          outcome: 'blocked',
          summary: `[${err.code}] ${err.message}`
        })
      }
      throw err
    }

    const { record, decision } = consumed
    const resolvedAt = this.nowProvider().toISOString()

    if (decision === 'reject') {
      this.appendAudit({
        eventType: 'approval_rejected',
        source: record.source,
        mode: record.mode,
        provider: record.intent.provider,
        accountId: record.intent.accountId,
        symbol: record.intent.symbol,
        action: record.intent.action,
        approvalId: record.approvalId,
        digest: record.digest,
        brokerOrderId: record.intent.orderId,
        outcome: 'rejected',
        summary: `Human rejected Plan A trade approval ${record.approvalId}${input.rejectReason ? `: ${input.rejectReason}` : ''}`
      })

      return {
        approvalId: record.approvalId,
        status: 'rejected',
        mode: record.mode,
        provider: record.intent.provider,
        accountId: record.intent.accountId,
        action: record.intent.action,
        symbol: record.intent.symbol,
        brokerOrderId: null,
        brokerStatus: 'REJECTED_BY_USER',
        digest: record.digest,
        resolvedAt,
        message: 'Order request rejected by user; zero instructions were sent to any broker.',
        demoSimulated: record.mode === 'demo'
      }
    }

    // Demo Profile Strict Zero-Network Isolation: NEVER hit any broker endpoint!
    const effectiveMode =
      record.mode === 'demo' || this.getActiveMode() === 'demo' ? 'demo' : 'real'

    if (effectiveMode === 'demo') {
      const simOrderId =
        record.intent.action === 'CANCEL' && record.intent.orderId
          ? record.intent.orderId
          : `DEMO-SIM-${record.approvalId.slice(0, 8).toUpperCase()}`
      if (record.intent.action === 'CANCEL' && record.intent.orderId) {
        this.demoCancelledOrderIds.add(record.intent.orderId)
      }
      const simStatus =
        record.intent.action === 'CANCEL' ? 'DEMO_CANCELLED' : 'DEMO_SIMULATED_SUBMITTED'

      this.appendAudit({
        eventType: 'order_demo_simulated',
        source: record.source,
        mode: 'demo',
        provider: record.intent.provider,
        accountId: record.intent.accountId,
        symbol: record.intent.symbol,
        action: record.intent.action,
        approvalId: record.approvalId,
        digest: record.digest,
        brokerOrderId: simOrderId,
        outcome: 'ok',
        summary: `Demo simulated ${record.intent.action} ${record.intent.quantity ?? ''} ${record.intent.symbol} (zero outbound broker network traffic)`
      })

      return {
        approvalId: record.approvalId,
        status: 'approved_demo_simulated',
        mode: 'demo',
        provider: record.intent.provider,
        accountId: record.intent.accountId,
        action: record.intent.action,
        symbol: record.intent.symbol,
        brokerOrderId: simOrderId,
        brokerStatus: simStatus,
        digest: record.digest,
        resolvedAt,
        message: `Demo Simulated Receipt (${simOrderId}): Plan A human approval verified cleanly with zero outbound broker API calls.`,
        demoSimulated: true
      }
    }

    // Real Profile Dispatch (token already atomically consumed — replay impossible!)
    const dispatchIntent: BrokerOrderIntentInput = {
      provider: record.intent.provider,
      accountId: record.intent.accountId,
      action: record.intent.action,
      orderId: record.intent.orderId,
      symbol: record.intent.symbol,
      conid: record.intent.conid,
      side: record.intent.side ?? undefined,
      quantity: record.intent.quantity ?? undefined,
      orderType: record.intent.orderType ?? undefined,
      limitPrice: record.intent.limitPrice,
      stopPrice: record.intent.stopPrice,
      tif: record.intent.tif ?? undefined,
      currency: record.intent.currency,
      reason: record.intent.reason
    }

    try {
      let receipt: {
        orderId: string
        status: string
        message: string
        replyId?: string | null
        replyMessage?: string | null
      }
      if (dispatchIntent.provider === 'ibkr') {
        if (dispatchIntent.action === 'CANCEL') {
          receipt = await this.ibkrClient.cancelOrder(
            dispatchIntent.accountId,
            dispatchIntent.orderId!
          )
        } else if (dispatchIntent.action === 'REPLACE') {
          receipt = await this.ibkrClient.replaceOrder(
            dispatchIntent.accountId,
            dispatchIntent.orderId!,
            dispatchIntent
          )
        } else {
          receipt = await this.ibkrClient.placeOrder(dispatchIntent.accountId, dispatchIntent)
        }
      } else {
        if (dispatchIntent.action === 'CANCEL') {
          receipt = await this.schwabClient.cancelOrder(
            dispatchIntent.accountId,
            dispatchIntent.orderId!
          )
        } else if (dispatchIntent.action === 'REPLACE') {
          receipt = await this.schwabClient.replaceOrder(
            dispatchIntent.accountId,
            dispatchIntent.orderId!,
            dispatchIntent
          )
        } else {
          receipt = await this.schwabClient.placeOrder(dispatchIntent.accountId, dispatchIntent)
        }
      }

      if (receipt.status === 'CONFIRMATION_REQUIRED') {
        this.appendAudit({
          eventType: 'approval_requested',
          source: record.source,
          mode: 'real',
          provider: record.intent.provider,
          accountId: record.intent.accountId,
          symbol: record.intent.symbol,
          action: record.intent.action,
          approvalId: record.approvalId,
          digest: record.digest,
          brokerOrderId: null,
          outcome: 'pending',
          summary: `IBKR requires explicit user reply confirmation for ${record.intent.action} ${record.intent.symbol} (replyId=${receipt.replyId ?? ''})`
        })
        return {
          approvalId: record.approvalId,
          status: 'confirmation_required',
          mode: 'real',
          provider: record.intent.provider,
          accountId: record.intent.accountId,
          action: record.intent.action,
          symbol: record.intent.symbol,
          brokerOrderId: null,
          brokerStatus: 'CONFIRMATION_REQUIRED',
          digest: record.digest,
          resolvedAt,
          message: receipt.message,
          demoSimulated: false,
          replyId: receipt.replyId ?? null,
          replyMessage: receipt.replyMessage ?? receipt.message
        }
      }

      if (receipt.status === 'UNVERIFIED_RECONCILE_REQUIRED') {
        this.appendAudit({
          eventType: 'order_executed',
          source: record.source,
          mode: 'real',
          provider: record.intent.provider,
          accountId: record.intent.accountId,
          symbol: record.intent.symbol,
          action: record.intent.action,
          approvalId: record.approvalId,
          digest: record.digest,
          brokerOrderId: null,
          outcome: 'pending',
          summary: `Submitted ${record.intent.action} ${record.intent.symbol} via ${record.intent.provider} (status=UNVERIFIED_RECONCILE_REQUIRED)`
        })
        return {
          approvalId: record.approvalId,
          status: 'unverified_reconcile_required',
          mode: 'real',
          provider: record.intent.provider,
          accountId: record.intent.accountId,
          action: record.intent.action,
          symbol: record.intent.symbol,
          brokerOrderId: null,
          brokerStatus: 'UNVERIFIED_RECONCILE_REQUIRED',
          digest: record.digest,
          resolvedAt,
          message: receipt.message,
          demoSimulated: false
        }
      }

      this.appendAudit({
        eventType: 'order_executed',
        source: record.source,
        mode: 'real',
        provider: record.intent.provider,
        accountId: record.intent.accountId,
        symbol: record.intent.symbol,
        action: record.intent.action,
        approvalId: record.approvalId,
        digest: record.digest,
        brokerOrderId: receipt.orderId,
        outcome: 'ok',
        summary: `Executed ${record.intent.action} ${record.intent.symbol} via ${record.intent.provider} (orderId=${receipt.orderId}, status=${receipt.status})`
      })

      return {
        approvalId: record.approvalId,
        status: 'approved_executed',
        mode: 'real',
        provider: record.intent.provider,
        accountId: record.intent.accountId,
        action: record.intent.action,
        symbol: record.intent.symbol,
        brokerOrderId: receipt.orderId,
        brokerStatus: receipt.status,
        digest: record.digest,
        resolvedAt,
        message: receipt.message,
        demoSimulated: false
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      this.appendAudit({
        eventType: 'order_failed',
        source: record.source,
        mode: 'real',
        provider: record.intent.provider,
        accountId: record.intent.accountId,
        symbol: record.intent.symbol,
        action: record.intent.action,
        approvalId: record.approvalId,
        digest: record.digest,
        brokerOrderId: record.intent.orderId,
        outcome: 'error',
        summary: `Live dispatch failed for ${record.intent.action} ${record.intent.symbol}: ${message}`
      })
      if (err instanceof IbkrClientPortalError || err instanceof SchwabFullTraderError) {
        throw new BrokerLiveError(err.code, err.message, err)
      }
      if (err instanceof BrokerLiveError) throw err
      throw new BrokerLiveError('BROKER_API_ERROR', message, err)
    }
  }

  /**
   * Explicitly confirms a pending IBKR reply challenge (`replyId`) after human review.
   * Re-checks `humanConfirmedCheckbox` AND `readOnlyLock` before dispatching to IBKR.
   */
  public async confirmIbkrOrderReply(input: {
    replyId: string
    accountId?: string | null
    symbol?: string | null
    humanConfirmedCheckbox: boolean
  }): Promise<BrokerLiveExecutionReceipt> {
    if (input.humanConfirmedCheckbox !== true) {
      throw new BrokerLiveError(
        'HUMAN_CONFIRMATION_REQUIRED',
        'Mandatory human confirmation checkbox must be checked before confirming an IBKR order reply warning'
      )
    }
    this.assertOrderSubmissionUnlocked(null, 'ui')
    const resolvedAt = this.nowProvider().toISOString()
    try {
      const receipt = await this.ibkrClient.confirmOrderReply(input.replyId)
      const isMoreConfirm = receipt.status === 'CONFIRMATION_REQUIRED'
      this.appendAudit({
        eventType: isMoreConfirm ? 'approval_requested' : 'order_executed',
        source: 'ui',
        mode: 'real',
        provider: 'ibkr',
        accountId: input.accountId ?? null,
        symbol: input.symbol ?? null,
        action: null,
        approvalId: null,
        digest: null,
        brokerOrderId: receipt.orderId || null,
        outcome: isMoreConfirm ? 'pending' : 'ok',
        summary: isMoreConfirm
          ? `IBKR requires additional explicit confirmation (replyId=${receipt.replyId ?? ''})`
          : `Confirmed IBKR reply (orderId=${receipt.orderId}, status=${receipt.status})`
      })
      return {
        approvalId: input.replyId,
        status: isMoreConfirm ? 'confirmation_required' : 'approved_executed',
        mode: 'real',
        provider: 'ibkr',
        accountId: input.accountId ?? '',
        action: 'BUY',
        symbol: input.symbol ?? '',
        brokerOrderId: receipt.orderId || null,
        brokerStatus: receipt.status,
        digest: '',
        resolvedAt,
        message: receipt.message,
        demoSimulated: false,
        replyId: receipt.replyId ?? null,
        replyMessage: receipt.replyMessage ?? null
      }
    } catch (err) {
      if (err instanceof IbkrClientPortalError) {
        throw new BrokerLiveError(err.code, err.message, err)
      }
      if (err instanceof BrokerLiveError) throw err
      throw new BrokerLiveError('BROKER_API_ERROR', err instanceof Error ? err.message : String(err), err)
    }
  }
}

export function createBrokerLiveHubService(
  options: BrokerLiveHubServiceOptions
): BrokerLiveHubService {
  return new BrokerLiveHubService(options)
}
