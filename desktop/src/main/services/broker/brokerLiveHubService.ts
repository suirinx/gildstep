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
import { getAppLocale } from '../../../shared/i18n/core'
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
  BrokerLiveWorkingOrderSide,
  BrokerOptionChainContract,
  BrokerOptionChainSnapshot,
  BrokerOrderIntentInput,
  BrokerOrderWhatIfPreview,
  BrokerOriginalOrderSnapshot,
  BrokerPendingOrderCheck,
  BrokerPendingTradeApproval,
  BrokerPriceHistoryBar,
  BrokerPriceHistoryResponse,
  BrokerReadableFeedSnapshot,
  BrokerReadableScopesConfig,
  BrokerTradeAction,
  BrokerTradeApprovalDigestPayload,
  BrokerTradeSource,
  CurrencyCode,
  FetchBrokerReadableFeedInput,
  GetBrokerLiveQuotesInput,
  GetBrokerLiveSnapshotInput,
  GetBrokerOptionChainInput,
  GetBrokerPriceHistoryInput,
  IbkrClientPortalConfig,
  IbkrGatewayTestResult,
  IbkrGatewayTickleResult,
  ListBrokerLiveAuditInput,
  PendingIbkrReplyChallenge,
  ProfileId,
  RequestLiveTradeApprovalResult,
  ResolveIbkrOrderReplyInput,
  ResolveLiveTradeApprovalInput,
  UpdateBrokerReadOnlyLockInput,
  UpdateBrokerReadableScopesInput,
  UpdateIbkrGatewayConfigInput
} from '../../../shared/types/domain'
import {
  BROKER_LIVE_ORDER_SIDES,
  BROKER_LIVE_ORDER_TIFS,
  BROKER_LIVE_ORDER_TYPES,
  BROKER_LIVE_PROVIDER_IDS,
  BROKER_TRADE_ACTIONS,
  BROKER_TRADE_APPROVAL_TTL_SECONDS,
  DEFAULT_BROKER_READABLE_SCOPES,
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
import { parseOrderDecimal } from '../../../shared/engine/brokerOrderInput'
import type { ElectronSessionLike } from '../quotes/sessionClient'
import type { BrokerSyncService } from './brokerSyncService'
import { BrokerWriteUnknownError } from './brokerWriteError'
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
  | 'weight_impact_unassessed'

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
  | 'BROKER_SESSION_CHANGED'
  | 'DISABLED_BY_USER'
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

const CANCELLABLE_ORDER_STATUSES = new Set([
  'WORKING',
  'PENDING_SUBMIT',
  'PRESUBMITTED',
  'PARTIALLY_FILLED'
])

// Changes to the same existing order must not be in flight together. For new
// orders compare the actual dispatch fields, ignoring source and free text.
function orderKey(intent: BrokerOrderIntentInput | BrokerTradeApprovalDigestPayload): string {
  const account = [intent.provider, intent.accountId]
  return JSON.stringify(intent.action === 'REPLACE' || intent.action === 'CANCEL'
    ? [...account, 'change', intent.orderId]
    : [...account, intent.action, intent.symbol, intent.quantity, intent.orderType,
       intent.limitPrice, intent.stopPrice, intent.tif, intent.currency])
}

export function computeTradeApprovalDigest(payload: BrokerTradeApprovalDigestPayload): string {
  const canonical = JSON.stringify({
    provider: payload.provider,
    accountId: payload.accountId,
    action: payload.action,
    orderId: payload.orderId ?? null,
    symbol: payload.symbol,
    conid: payload.conid ?? null,
    resolvedExchange: payload.resolvedExchange ?? null,
    resolvedCurrency: payload.resolvedCurrency ?? null,
    currency: payload.currency ?? payload.resolvedCurrency ?? 'USD',
    side: payload.side ?? null,
    quantity: payload.quantity ?? null,
    orderType: payload.orderType ?? null,
    limitPrice: payload.limitPrice ?? null,
    stopPrice: payload.stopPrice ?? null,
    tif: payload.tif ?? null,
    sessionVersion: payload.sessionVersion ?? 1
  })
  return crypto.createHash('sha256').update(canonical, 'utf-8').digest('hex')
}

export function buildCanonicalDigestPayload(
  intent: BrokerOrderIntentInput,
  extras?: {
    conid?: string | null
    resolvedExchange?: string | null
    resolvedCurrency?: CurrencyCode | null
    sessionVersion?: number
  }
): BrokerTradeApprovalDigestPayload {
  const action = intent.action
  // NEVER default missing REPLACE side to 'BUY' — REPLACE must supply verified original order side
  const side: BrokerLiveOrderSide | null =
    action === 'CANCEL' || action === 'REPLACE'
      ? (intent.side ?? null)
      : (intent.side ?? (action === 'SELL' ? 'SELL' : 'BUY'))
  const quantity = intent.quantity ?? null
  const orderType: BrokerLiveOrderType | null =
    action === 'CANCEL' ? (intent.orderType ?? null) : (intent.orderType ?? 'LMT')
  const tif: BrokerLiveOrderTif | null =
    action === 'CANCEL' ? (intent.tif ?? null) : (intent.tif ?? 'DAY')
  const resolvedCurrency = extras?.resolvedCurrency ?? null
  const currency: CurrencyCode = resolvedCurrency ?? intent.currency ?? 'USD'

  return {
    provider: intent.provider,
    accountId: intent.accountId.trim(),
    action,
    orderId: intent.orderId ? intent.orderId.trim() : null,
    symbol: intent.symbol.trim().toUpperCase(),
    conid: extras?.conid ?? intent.conid ?? null,
    resolvedExchange: extras?.resolvedExchange ?? null,
    resolvedCurrency,
    currency,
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
    tif,
    sessionVersion: extras?.sessionVersion ?? 1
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
    if (typeof rec.quantity !== 'number' || parseOrderDecimal(rec.quantity, 'quantity') === null) {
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

  function readPrice(input: unknown): number | null {
    if (input == null) return null
    if (typeof input !== 'number' || parseOrderDecimal(input, 'price') === null) {
      throw new BrokerLiveError('VALIDATION_ERROR', 'Enter a positive price with at most four decimal places.')
    }
    if (quantity && !Number.isSafeInteger(Math.round(input * quantity * 100))) {
      throw new BrokerLiveError('VALIDATION_ERROR', 'Order amount exceeds the supported range.')
    }
    return input
  }
  const limitPrice = readPrice(rec.limitPrice)
  const stopPrice = readPrice(rec.stopPrice)

  if (action !== 'CANCEL') {
    if (
      (limitPrice !== null && orderType !== 'LMT' && orderType !== 'STP_LMT') ||
      (stopPrice !== null && orderType !== 'STP' && orderType !== 'STP_LMT')
    ) {
      throw new BrokerLiveError('VALIDATION_ERROR', 'Price fields do not match the selected order type.')
    }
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
  const tmpPath = path.join(dir, `.gs-broker-live-${process.pid}-${crypto.randomUUID()}.tmp`)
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
  sessionVersion: number
  normalizedEndpoint: string
  expiresAtMs: number
}

interface InternalPendingIbkrReply {
  challenge: PendingIbkrReplyChallenge
  digestPayload: BrokerTradeApprovalDigestPayload
  frozenCanonicalOrder: BrokerOrderIntentInput
  source: BrokerTradeSource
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
      if (nowMs >= entry.expiresAtMs) {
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
    sessionVersion?: number
    normalizedEndpoint?: string
    originalOrder?: BrokerOriginalOrderSnapshot | null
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
    const sessionVersion = args.sessionVersion ?? 1
    const normalizedEndpoint = args.normalizedEndpoint ?? ''
    const resolvedConid = args.preview.resolvedConid ?? args.intent.conid ?? null
    const resolvedExchange = args.preview.resolvedExchange ?? null
    const resolvedCurrency = args.preview.resolvedCurrency ?? null
    const digestPayload = buildCanonicalDigestPayload(args.intent, {
      conid: resolvedConid,
      resolvedExchange,
      resolvedCurrency,
      sessionVersion
    })
    const digest = computeTradeApprovalDigest(digestPayload)

    const record: BrokerPendingTradeApproval = {
      approvalId,
      nonce,
      digest,
      status: 'pending',
      source: args.source,
      mode: args.mode,
      sessionVersion,
      normalizedEndpoint,
      intent: {
        ...digestPayload,
        conid: resolvedConid,
        resolvedExchange,
        resolvedCurrency: resolvedCurrency ?? digestPayload.currency ?? 'USD',
        currency: digestPayload.currency ?? 'USD',
        reason: args.intent.reason ?? null
      },
      originalOrder: args.originalOrder ?? null,
      preview: args.preview,
      requestedAt: new Date(nowMs).toISOString(),
      expiresAt: new Date(nowMs + this.ttlMs).toISOString(),
      ttlSeconds: Math.round(this.ttlMs / 1000)
    }

    this.pending.set(approvalId, {
      record,
      digestPayload,
      sessionVersion,
      normalizedEndpoint,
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
  public verifyAndConsume(
    input: ResolveLiveTradeApprovalInput,
    sessionCheck?: {
      sessionVersion: number
      normalizedEndpointForProvider: (provider: BrokerLiveProviderId) => string
    }
  ): {
    record: BrokerPendingTradeApproval
    digestPayload: BrokerTradeApprovalDigestPayload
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

    if (nowMs >= entry.expiresAtMs) {
      this.pending.delete(approvalId)
      this.rememberConsumed(approvalId)
      throw new BrokerLiveError(
        'APPROVAL_EXPIRED',
        `Trade approval "${approvalId}" expired after ${entry.record.ttlSeconds}s TTL; please re-submit What-If preview`
      )
    }

    if (sessionCheck) {
      const currentEndpoint = sessionCheck.normalizedEndpointForProvider(entry.record.intent.provider)
      if (
        entry.sessionVersion !== sessionCheck.sessionVersion ||
        (entry.normalizedEndpoint && entry.normalizedEndpoint !== currentEndpoint)
      ) {
        this.pending.delete(approvalId)
        this.rememberConsumed(approvalId)
        throw new BrokerLiveError(
          'APPROVAL_EXPIRED',
          `Trade approval "${approvalId}" was invalidated because the broker connection session or endpoint changed`
        )
      }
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

    if (input.decision !== 'approve' && input.decision !== 'reject') {
      throw new BrokerLiveError('VALIDATION_ERROR', 'An explicit approval decision is required.')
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
      digestPayload: entry.digestPayload,
      decision: input.decision
    }
  }

  public revokeUnverifiedAccounts(provider: BrokerLiveProviderId, verified: ReadonlySet<string>): void {
    for (const [id, { record, digestPayload }] of this.pending) {
      if (record.mode !== 'real' || digestPayload.provider !== provider) continue
      if (verified.has(digestPayload.accountId)) continue
      this.pending.delete(id)
      this.rememberConsumed(id)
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
  > & {
    getSchwabCredentialGeneration?: () => number
  }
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
  onTelemetryEvent?: (ev: {
    kind: 'broker_pending_check'
    code: string
    source: string
    symbol?: string
  }) => void
}

interface PersistedBrokerLiveConfig {
  version: 1
  ibkrGateway: IbkrClientPortalConfig
  readOnlyLock?: boolean
  liveTradingBetaEnabled?: boolean
  pendingOrderChecks?: BrokerPendingOrderCheck[]
  readableScopes?: BrokerReadableScopesConfig
}

function maskBrokerAccountSuffix(
  provider: BrokerLiveProviderId,
  accountId: string | null | undefined,
  verifiedDisplayLabel?: string | null
): string {
  const fromVerified = (verifiedDisplayLabel ?? '').trim()
  if (fromVerified) {
    const digitsMatch = fromVerified.match(/(\d{4})\b(?!.*\d{4})/)
    if (digitsMatch) return `****${digitsMatch[1]}`
    const maskedTailMatch = fromVerified.match(/\*{2,4}([A-Za-z0-9]{2,4})/)
    if (maskedTailMatch) return `****${maskedTailMatch[1]}`
  }
  if (provider === 'schwab') {
    // NEVER slice Schwab's opaque accountHash to impersonate an account last-4
    return '****'
  }
  const clean = (accountId ?? '').trim()
  if (clean.length <= 4 || clean.length > 20 || !/^[A-Za-z0-9_-]+$/.test(clean)) return '****'
  return `****${clean.slice(-4)}`
}

function normalizePendingOrderChecks(raw: unknown): BrokerPendingOrderCheck[] {
  if (!Array.isArray(raw)) return []
  const out: BrokerPendingOrderCheck[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Partial<BrokerPendingOrderCheck>
    if (
      typeof rec.id !== 'string' ||
      (rec.provider !== 'ibkr' && rec.provider !== 'schwab') ||
      typeof rec.symbol !== 'string' ||
      typeof rec.timestamp !== 'string'
    ) {
      continue
    }
    out.push({
      id: rec.id,
      provider: rec.provider,
      maskedAccountSuffix:
        typeof rec.maskedAccountSuffix === 'string' && rec.maskedAccountSuffix.trim()
          ? rec.maskedAccountSuffix.trim()
          : '****',
      symbol: rec.symbol.trim().toUpperCase(),
      side: rec.side === 'BUY' || rec.side === 'SELL' ? rec.side : 'UNKNOWN',
      action:
        rec.action === 'BUY' ||
        rec.action === 'SELL' ||
        rec.action === 'CANCEL' ||
        rec.action === 'REPLACE'
          ? rec.action
          : 'BUY',
      brokerOrderId:
        typeof rec.brokerOrderId === 'string' && rec.brokerOrderId.trim()
          ? rec.brokerOrderId.trim()
          : null,
      timestamp: rec.timestamp,
      reason: typeof rec.reason === 'string' ? rec.reason : 'unverified_order'
    })
  }
  return out
}

function normalizeBrokerReadableScopes(
  raw?: Partial<BrokerReadableScopesConfig> | null
): BrokerReadableScopesConfig {
  const s = raw?.schwab
  const g = raw?.ibkrGateway
  const f = raw?.ibkrFlex
  const d = DEFAULT_BROKER_READABLE_SCOPES
  return {
    schwab: {
      accountsAndBalances:
        typeof s?.accountsAndBalances === 'boolean'
          ? s.accountsAndBalances
          : d.schwab.accountsAndBalances,
      positions: typeof s?.positions === 'boolean' ? s.positions : d.schwab.positions,
      orders: typeof s?.orders === 'boolean' ? s.orders : d.schwab.orders,
      transactions: typeof s?.transactions === 'boolean' ? s.transactions : d.schwab.transactions,
      quotes: typeof s?.quotes === 'boolean' ? s.quotes : d.schwab.quotes,
      priceHistory: typeof s?.priceHistory === 'boolean' ? s.priceHistory : d.schwab.priceHistory,
      optionChains: typeof s?.optionChains === 'boolean' ? s.optionChains : d.schwab.optionChains,
      movers: typeof s?.movers === 'boolean' ? s.movers : d.schwab.movers,
      marketHours: typeof s?.marketHours === 'boolean' ? s.marketHours : d.schwab.marketHours,
      instrumentsAndFundamentals:
        typeof s?.instrumentsAndFundamentals === 'boolean'
          ? s.instrumentsAndFundamentals
          : d.schwab.instrumentsAndFundamentals
    },
    ibkrGateway: {
      accountsAndBalances:
        typeof g?.accountsAndBalances === 'boolean'
          ? g.accountsAndBalances
          : d.ibkrGateway.accountsAndBalances,
      positions: typeof g?.positions === 'boolean' ? g.positions : d.ibkrGateway.positions,
      orders: typeof g?.orders === 'boolean' ? g.orders : d.ibkrGateway.orders,
      executionsAndTrades:
        typeof g?.executionsAndTrades === 'boolean'
          ? g.executionsAndTrades
          : d.ibkrGateway.executionsAndTrades,
      quotes: typeof g?.quotes === 'boolean' ? g.quotes : d.ibkrGateway.quotes,
      priceHistory:
        typeof g?.priceHistory === 'boolean' ? g.priceHistory : d.ibkrGateway.priceHistory,
      contractInfo:
        typeof g?.contractInfo === 'boolean' ? g.contractInfo : d.ibkrGateway.contractInfo,
      fyiNotifications:
        typeof g?.fyiNotifications === 'boolean'
          ? g.fyiNotifications
          : d.ibkrGateway.fyiNotifications
    },
    ibkrFlex: {
      openPositions:
        typeof f?.openPositions === 'boolean' ? f.openPositions : d.ibkrFlex.openPositions,
      trades: typeof f?.trades === 'boolean' ? f.trades : d.ibkrFlex.trades,
      cashTransactions:
        typeof f?.cashTransactions === 'boolean'
          ? f.cashTransactions
          : d.ibkrFlex.cashTransactions,
      corporateActions:
        typeof f?.corporateActions === 'boolean'
          ? f.corporateActions
          : d.ibkrFlex.corporateActions,
      accountSummary:
        typeof f?.accountSummary === 'boolean' ? f.accountSummary : d.ibkrFlex.accountSummary
    },
    providerCapabilityNotes: {
      schwabUnsupported: ['news']
    }
  }
}

export function readPersistedBrokerReadableScopes(securityDir: string): BrokerReadableScopesConfig {
  const cfgPath = path.join(securityDir, BROKER_LIVE_CONFIG_FILENAME)
  if (!fs.existsSync(cfgPath)) return normalizeBrokerReadableScopes(null)
  try {
    const raw = JSON.parse(fs.readFileSync(cfgPath, 'utf-8')) as Partial<PersistedBrokerLiveConfig>
    return normalizeBrokerReadableScopes(raw?.readableScopes)
  } catch {
    return normalizeBrokerReadableScopes(null)
  }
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
  private readonly ibkrTransportImpl?: IbkrGatewayTransportFn
  private readonly ibkrClient: IbkrClientPortalClient
  private readonly schwabClient: SchwabFullTraderClient
  private readonly approvalGate: BrokerTradeApprovalGate
  private readonly getActiveProfile: () => ProfileId
  private readonly getBaseCurrency: () => CurrencyCode
  private onTelemetryEvent?: BrokerLiveHubServiceOptions['onTelemetryEvent']
  private readonly getFxRatesToBase: () => Record<string, number>
  private readonly getLocalPositions: () => LocalLedgerPositionForDiff[]
  private readonly nowProvider: () => Date
  private readonly idGenerator: () => string
  private readonly approvalTtlMs: number
  private readonly approvalListeners = new Set<(approval: BrokerPendingTradeApproval) => void>()
  private readonly ibkrReplyListeners = new Set<(replies: PendingIbkrReplyChallenge[]) => void>()
  private readonly pendingIbkrReplies = new Map<string, InternalPendingIbkrReply>()
  private readonly consumedIbkrReplyKeys = new Set<string>()
  private readonly writesInFlight = new Set<string>()
  private lockAfterUnknownWrite = false
  private lockMutationEpoch = 0
  private readonly activePreSendMarkerIds = new Set<string>()
  private activePreSendLockEpoch: number | null = null
  private inMemoryPendingOrderChecks: BrokerPendingOrderCheck[] = []
  private readonly verifiedTradableAccountsByProvider = new Map<BrokerLiveProviderId, Set<string>>()
  private readonly verifiedAccountDisplayLabelsByProvider = new Map<
    BrokerLiveProviderId,
    Map<string, string>
  >()
  private readonly frozenMaskedAccountByApprovalId = new Map<string, string>()
  private readonly accountRefresh = { ibkr: 0, schwab: 0 }
  private latestSnapshotRequest = 0

  private connectionSessionVersion = 1
  private lastObservedMode: 'demo' | 'real' = 'real'
  private lastObservedSchwabFingerprint = ''
  private lastCachedRealSnapshot: BrokerLiveSnapshot | null = null
  private demoCancelledOrderIds = new Set<string>()

  constructor(options: BrokerLiveHubServiceOptions) {
    fs.mkdirSync(options.securityDir, { recursive: true })
    this.configPath = path.join(options.securityDir, BROKER_LIVE_CONFIG_FILENAME)
    this.auditPath = path.join(options.securityDir, BROKER_LIVE_AUDIT_FILENAME)
    this.brokerSyncService = options.brokerSyncService
    this.ibkrTransportImpl = options.ibkrTransportImpl
    this.getActiveProfile = options.getActiveProfile ?? (() => 'real')
    this.getBaseCurrency = options.getBaseCurrency ?? (() => 'USD')
    this.getFxRatesToBase = options.getFxRatesToBase ?? (() => ({ USD: 1 }))
    this.getLocalPositions = options.getLocalPositions ?? (() => [])
    this.nowProvider = options.nowProvider ?? (() => new Date())
    this.idGenerator = options.idGenerator ?? (() => crypto.randomUUID())
    this.approvalTtlMs = options.approvalTtlMs ?? BROKER_TRADE_APPROVAL_TTL_MS
    this.onTelemetryEvent = options.onTelemetryEvent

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
      getSchwabAccountHash: () => this.brokerSyncService.getSchwabAccountHash(),
      getSchwabCredentialGeneration: () =>
        this.brokerSyncService.getSchwabCredentialGeneration?.() ?? 0
    }
    this.schwabClient = new SchwabFullTraderClient({
      tokenProvider: schwabTokenProvider,
      session: options.session ?? null,
      fetchImpl: options.schwabFetchImpl,
      nowProvider: this.nowProvider,
      getReadOnlyLock: () => this.getReadOnlyLock(),
      getSessionVersion: () => this.connectionSessionVersion
    })

    this.approvalGate = new BrokerTradeApprovalGate({
      ttlMs: this.approvalTtlMs,
      nowProvider: this.nowProvider,
      idGenerator: this.idGenerator
    })
    this.lastObservedMode = this.getActiveMode()
    this.lastObservedSchwabFingerprint = this.computeSchwabSessionFingerprint()
  }

  // -------------------------------------------------------------------------
  // Lifecycle, Subscriptions & Audit Log
  // -------------------------------------------------------------------------

  public setTelemetryEmitter(fn: BrokerLiveHubServiceOptions['onTelemetryEvent']): void {
    this.onTelemetryEvent = fn
  }

  public getConnectionSessionVersion(): number {
    return this.connectionSessionVersion
  }

  private computeSchwabSessionFingerprint(): string {
    try {
      const syncStatus = this.brokerSyncService.getStatus()
      const schwab = syncStatus.providers.find((p) => p.provider === 'schwab')
      let accountHash = ''
      try {
        accountHash = this.brokerSyncService.getSchwabAccountHash() ?? ''
      } catch {
        accountHash = ''
      }
      // Fingerprint ONLY stable auth/account identity — NEVER volatile `schwabTokenExpiresAt` —
      // so routine 30-min access-token auto-refresh does not falsely trigger `schwab_session_changed`.
      return JSON.stringify({
        configured: Boolean(schwab?.configured),
        hasHash: Boolean(schwab?.schwabAccountHash),
        accountHash,
        credentialGeneration: this.brokerSyncService.getSchwabCredentialGeneration?.() ?? 0
      })
    } catch {
      return ''
    }
  }

  private getNormalizedEndpoint(provider: BrokerLiveProviderId): string {
    if (provider === 'schwab') return 'https://api.schwabapi.com'
    const cfg = this.loadIbkrGatewayConfig()
    const baseUrl = cfg.baseUrl.trim().replace(/\/+$/, '')
    return `${baseUrl}|selfSigned=${cfg.allowSelfSignedLoopbackTls ? '1' : '0'}`
  }

  private ensureSessionIntegrity(): void {
    const currentMode = this.getActiveMode()
    const currentSchwabFp = this.computeSchwabSessionFingerprint()
    if (currentMode !== this.lastObservedMode) {
      this.lastObservedMode = currentMode
      this.lastObservedSchwabFingerprint = currentSchwabFp
      this.revokeAllPendingApprovals('mode_switched')
      return
    }
    if (currentSchwabFp !== this.lastObservedSchwabFingerprint) {
      this.lastObservedSchwabFingerprint = currentSchwabFp
      this.revokeAllPendingApprovals('schwab_session_changed')
    }
  }

  public onTradeApprovalRequested(
    listener: (approval: BrokerPendingTradeApproval) => void
  ): () => void {
    this.approvalListeners.add(listener)
    return () => {
      this.approvalListeners.delete(listener)
    }
  }

  public onPendingIbkrRepliesUpdated(
    listener: (replies: PendingIbkrReplyChallenge[]) => void
  ): () => void {
    this.ibkrReplyListeners.add(listener)
    return () => {
      this.ibkrReplyListeners.delete(listener)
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

  private emitPendingIbkrRepliesUpdated(): void {
    const snapshot = Array.from(this.pendingIbkrReplies.values())
      .map((entry) => entry.challenge)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    for (const listener of [...this.ibkrReplyListeners]) {
      try {
        listener(snapshot)
      } catch {
        // Listener errors must never disrupt reply challenge invariants
      }
    }
  }

  private rememberConsumedIbkrReply(key: string): void {
    this.consumedIbkrReplyKeys.add(key)
    while (this.consumedIbkrReplyKeys.size > MAX_CONSUMED_APPROVAL_IDS) {
      const oldest = this.consumedIbkrReplyKeys.values().next().value
      if (oldest === undefined) break
      this.consumedIbkrReplyKeys.delete(oldest)
    }
  }

  private pruneExpiredIbkrReplies(): PendingIbkrReplyChallenge[] {
    const nowMs = this.nowProvider().getTime()
    const expired: PendingIbkrReplyChallenge[] = []
    for (const [key, entry] of this.pendingIbkrReplies.entries()) {
      if (nowMs >= entry.expiresAtMs) {
        this.pendingIbkrReplies.delete(key)
        this.rememberConsumedIbkrReply(key)
        expired.push(entry.challenge)
      }
    }
    if (expired.length > 0) {
      this.emitPendingIbkrRepliesUpdated()
    }
    return expired
  }

  public abortAllInFlight(): void {
    this.ibkrClient.abortAllInFlight()
    this.schwabClient.abortAllInFlight()
  }

  private publishVerifiedAccounts(
    provider: BrokerLiveProviderId,
    verified: Set<string>,
    displayLabels?: Map<string, string>
  ): void {
    this.verifiedTradableAccountsByProvider.set(provider, verified)
    if (displayLabels) {
      this.verifiedAccountDisplayLabelsByProvider.set(provider, displayLabels)
    } else if (verified.size === 0) {
      this.verifiedAccountDisplayLabelsByProvider.delete(provider)
    }
    this.approvalGate.revokeUnverifiedAccounts(provider, verified)
    if (provider !== 'ibkr') return
    let changed = false
    for (const [key, entry] of this.pendingIbkrReplies) {
      if (verified.has(entry.frozenCanonicalOrder.accountId)) continue
      this.pendingIbkrReplies.delete(key)
      this.rememberConsumedIbkrReply(key)
      changed = true
    }
    if (changed) this.emitPendingIbkrRepliesUpdated()
  }

  private assertAccountStillVerified(intent: BrokerOrderIntentInput): void {
    if (!this.verifiedTradableAccountsByProvider.get(intent.provider)?.has(intent.accountId)) {
      throw new BrokerLiveError(
        'APPROVAL_EXPIRED',
        'Account is no longer verified for live trading. Refresh accounts and request a new preview.'
      )
    }
  }

  public revokeAllPendingApprovals(reason = 'session_changed'): void {
    this.connectionSessionVersion += 1
    const approvalCount = this.approvalGate.revokeAll()
    const replyCount = this.pendingIbkrReplies.size
    if (replyCount > 0) {
      for (const key of this.pendingIbkrReplies.keys()) {
        this.rememberConsumedIbkrReply(key)
      }
      this.pendingIbkrReplies.clear()
      this.emitPendingIbkrRepliesUpdated()
    }
    this.lastCachedRealSnapshot = null
    this.verifiedTradableAccountsByProvider.clear()
    this.verifiedAccountDisplayLabelsByProvider.clear()
    this.frozenMaskedAccountByApprovalId.clear()
    this.demoCancelledOrderIds.clear()
    this.lastObservedMode = this.getActiveMode()
    this.lastObservedSchwabFingerprint = this.computeSchwabSessionFingerprint()
    const totalRevoked = approvalCount + replyCount
    if (totalRevoked > 0) {
      const safeReason = reason.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 48) || 'session_changed'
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
        summary: `Revoked ${approvalCount} pending approval(s) and ${replyCount} IBKR reply challenge(s) (reason=${safeReason})`
      })
    }
  }

  public dispose(): void {
    this.abortAllInFlight()
    this.revokeAllPendingApprovals('dispose')
    this.approvalListeners.clear()
    this.ibkrReplyListeners.clear()
  }

  private getActiveMode(): 'demo' | 'real' {
    return this.getActiveProfile() === 'demo' ? 'demo' : 'real'
  }

  private hashAuditAccountId(accountId: string | null): string | null {
    if (!accountId) return null
    const trimmed = accountId.trim()
    if (!trimmed) return null
    const digest = crypto.createHash('sha256').update(trimmed, 'utf-8').digest('hex').slice(0, 8)
    return `acct_${digest}`
  }

  private hashAuditOrderId(orderId: string | null): string | null {
    if (!orderId) return null
    const trimmed = orderId.trim()
    if (!trimmed) return null
    const digest = crypto.createHash('sha256').update(trimmed, 'utf-8').digest('hex').slice(0, 12)
    return `ord_${digest}`
  }

  private sanitizeAuditSymbol(symbol: string | null): string | null {
    if (!symbol) return null
    const upper = symbol.trim().toUpperCase()
    if (!upper) return null
    // Allow clean short tickers without 5+ consecutive digits (blocks numeric canaries injected in symbol)
    if (!/^[A-Z][A-Z0-9._-]{0,11}$/.test(upper) || /\d{5,}/.test(upper)) {
      return '[REDACTED_SYMBOL]'
    }
    return upper
  }

  private sanitizeAuditId(rawId: string | null): string | null {
    if (!rawId) return null
    const trimmed = rawId.trim()
    if (!trimmed) return null
    if (/\d{5,}/.test(trimmed)) {
      const digest = crypto.createHash('sha256').update(trimmed, 'utf-8').digest('hex').slice(0, 12)
      return `id_${digest}`
    }
    return trimmed.slice(0, 64)
  }

  private sanitizeAuditDigest(rawDigest: string | null): string | null {
    if (!rawDigest) return null
    const trimmed = rawDigest.trim().toLowerCase()
    return /^[a-f0-9]{64}$/.test(trimmed) ? trimmed : null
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
    cleaned = cleaned.replace(/\{[^{}]{8,}\}/g, '[REDACTED_BODY]')
    // Strip raw order quantities right after BUY/SELL/REPLACE/CANCEL
    cleaned = cleaned.replace(
      /\b(BUY|SELL|REPLACE|CANCEL)\s+\d+(?:\.\d+)?\b/g,
      '$1 [QTY]'
    )
    // Strip ANY 5+ digit numeric sequence (even embedded inside identifiers, orderIds, symbols, or error codes)
    cleaned = cleaned.replace(/\d{5,}(?:\.\d+)?/g, '[REDACTED]')
    return cleaned.slice(0, 280)
  }

  /**
   * Strict allowlisted audit writer (NO `...entry` object spread!).
   * Ensures accountId, brokerOrderId, symbol, quantity, free text, and broker error bodies
   * can NEVER leak plaintext account numbers, order IDs, secrets, or Privacy Canary digits.
   */
  private appendAudit(entry: Omit<BrokerLiveAuditRecord, 'id' | 'timestamp'>): BrokerLiveAuditRecord {
    const safeAction =
      entry.action && (BROKER_TRADE_ACTIONS as readonly string[]).includes(entry.action)
        ? entry.action
        : null
    const record: BrokerLiveAuditRecord = {
      id: this.idGenerator(),
      timestamp: this.nowProvider().toISOString(),
      eventType: entry.eventType,
      source: entry.source,
      mode: entry.mode === 'demo' ? 'demo' : 'real',
      provider:
        entry.provider === 'ibkr' || entry.provider === 'schwab' ? entry.provider : 'dual',
      accountId: this.hashAuditAccountId(entry.accountId),
      symbol: this.sanitizeAuditSymbol(entry.symbol),
      action: safeAction,
      approvalId: this.sanitizeAuditId(entry.approvalId),
      digest: this.sanitizeAuditDigest(entry.digest),
      brokerOrderId: this.hashAuditOrderId(entry.brokerOrderId),
      outcome: entry.outcome,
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

  private readRawPersistedConfig(): Partial<PersistedBrokerLiveConfig> | null {
    if (!fs.existsSync(this.configPath)) return null
    try {
      return JSON.parse(fs.readFileSync(this.configPath, 'utf-8')) as Partial<PersistedBrokerLiveConfig>
    } catch {
      return null
    }
  }

  private writePersistedConfig(overrides: {
    ibkrGateway?: IbkrClientPortalConfig
    readOnlyLock?: boolean
    liveTradingBetaEnabled?: boolean
    pendingOrderChecks?: BrokerPendingOrderCheck[]
    readableScopes?: BrokerReadableScopesConfig
  }): void {
    const raw = this.readRawPersistedConfig()
    const payload: PersistedBrokerLiveConfig = {
      version: 1,
      ibkrGateway: overrides.ibkrGateway ?? this.loadIbkrGatewayConfig(),
      readOnlyLock:
        overrides.readOnlyLock !== undefined ? overrides.readOnlyLock : this.getReadOnlyLock(),
      ...(overrides.liveTradingBetaEnabled !== undefined
        ? { liveTradingBetaEnabled: overrides.liveTradingBetaEnabled }
        : typeof raw?.liveTradingBetaEnabled === 'boolean'
          ? { liveTradingBetaEnabled: raw.liveTradingBetaEnabled }
          : {}),
      pendingOrderChecks: overrides.pendingOrderChecks ?? this.getPendingOrderChecks(),
      readableScopes: overrides.readableScopes ?? this.getBrokerReadableScopes()
    }
    atomicWriteJson(this.configPath, payload)
  }

  private saveIbkrGatewayConfig(config: IbkrClientPortalConfig): void {
    this.writePersistedConfig({ ibkrGateway: config })
  }

  public getBrokerReadableScopes(): BrokerReadableScopesConfig {
    if (!fs.existsSync(this.configPath)) return normalizeBrokerReadableScopes(null)
    try {
      const raw = JSON.parse(fs.readFileSync(this.configPath, 'utf-8')) as Partial<PersistedBrokerLiveConfig>
      return normalizeBrokerReadableScopes(raw?.readableScopes)
    } catch {
      return normalizeBrokerReadableScopes(null)
    }
  }

  public updateBrokerReadableScopes(
    input: UpdateBrokerReadableScopesInput
  ): BrokerReadableScopesConfig {
    let base = this.getBrokerReadableScopes()
    if (input.preset === 'default') {
      base = normalizeBrokerReadableScopes(null)
    } else if (input.preset === 'all') {
      base = normalizeBrokerReadableScopes({
        schwab: {
          accountsAndBalances: true,
          positions: true,
          orders: true,
          transactions: true,
          quotes: true,
          priceHistory: true,
          optionChains: true,
          movers: true,
          marketHours: true,
          instrumentsAndFundamentals: true
        },
        ibkrGateway: {
          accountsAndBalances: true,
          positions: true,
          orders: true,
          executionsAndTrades: true,
          quotes: true,
          priceHistory: true,
          contractInfo: true,
          fyiNotifications: true
        },
        ibkrFlex: {
          openPositions: true,
          trades: true,
          cashTransactions: true,
          corporateActions: true,
          accountSummary: true
        }
      })
    } else if (input.preset === 'reconcile_only') {
      base = normalizeBrokerReadableScopes({
        schwab: {
          accountsAndBalances: true,
          positions: true,
          orders: true,
          transactions: true,
          quotes: false,
          priceHistory: false,
          optionChains: false,
          movers: false,
          marketHours: false,
          instrumentsAndFundamentals: false
        },
        ibkrGateway: {
          accountsAndBalances: true,
          positions: true,
          orders: true,
          executionsAndTrades: true,
          quotes: false,
          priceHistory: false,
          contractInfo: true,
          fyiNotifications: false
        },
        ibkrFlex: {
          openPositions: true,
          trades: true,
          cashTransactions: true,
          corporateActions: true,
          accountSummary: true
        }
      })
    }

    const merged = normalizeBrokerReadableScopes({
      schwab: { ...base.schwab, ...(input.schwab ?? {}) },
      ibkrGateway: { ...base.ibkrGateway, ...(input.ibkrGateway ?? {}) },
      ibkrFlex: { ...base.ibkrFlex, ...(input.ibkrFlex ?? {}) }
    })

    this.writePersistedConfig({ readableScopes: merged })
    this.revokeAllPendingApprovals('readable_scopes_changed')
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
      summary: `Updated broker readable API scope matrix (preset=${input.preset ?? 'custom'})`
    })
    return merged
  }

  public async fetchBrokerReadableFeed(
    input: FetchBrokerReadableFeedInput
  ): Promise<BrokerReadableFeedSnapshot> {
    this.ensureSessionIntegrity()
    const mode = this.getActiveMode()
    const scopes = this.getBrokerReadableScopes()
    const fetchedAt = this.nowProvider().toISOString()
    const moverIndex = input.moverIndex ?? '$SPX'
    const symbol = input.symbol?.trim().toUpperCase() || undefined

    if (input.provider === 'schwab') {
      const cfg = this.getBrokerLiveConfig()
      const snapshot: BrokerReadableFeedSnapshot = {
        provider: 'schwab',
        mode,
        fetchedAt,
        scopes,
        unsupportedCapabilities: ['news']
      }

      // 1. Movers
      if (!scopes.schwab.movers) {
        snapshot.movers = { status: 'disabled_by_user', data: [], message: 'disabled_by_user' }
      } else if (mode === 'demo') {
        snapshot.movers = {
          status: 'ok',
          data: [
            {
              symbol: 'NVDA',
              description: 'NVIDIA Corp.',
              lastPrice: 138.2,
              changePct: 3.45,
              volume: 42_500_000,
              direction: 'up'
            }
          ]
        }
      } else if (!cfg.schwabConfigured) {
        snapshot.movers = { status: 'not_configured', data: [] }
      } else {
        try {
          snapshot.movers = { status: 'ok', data: await this.schwabClient.getMovers(moverIndex) }
        } catch {
          snapshot.movers = { status: 'error', data: [], message: 'SCHWAB_MOVERS_ERROR' }
        }
      }

      // 2. Market Hours
      if (!scopes.schwab.marketHours) {
        snapshot.marketHours = { status: 'disabled_by_user', data: [], message: 'disabled_by_user' }
      } else if (mode === 'demo') {
        snapshot.marketHours = {
          status: 'ok',
          data: [
            {
              marketType: 'EQUITY',
              product: 'US Equity',
              isOpen: true,
              date: fetchedAt.slice(0, 10),
              sessionStart: '09:30',
              sessionEnd: '16:00'
            }
          ]
        }
      } else if (!cfg.schwabConfigured) {
        snapshot.marketHours = { status: 'not_configured', data: [] }
      } else {
        try {
          snapshot.marketHours = { status: 'ok', data: await this.schwabClient.getMarketHours() }
        } catch {
          snapshot.marketHours = { status: 'error', data: [], message: 'SCHWAB_MARKET_HOURS_ERROR' }
        }
      }

      // 3. Instruments & Fundamentals
      if (!scopes.schwab.instrumentsAndFundamentals) {
        snapshot.fundamentals = {
          status: 'disabled_by_user',
          data: null,
          message: 'disabled_by_user'
        }
      } else if (!symbol) {
        snapshot.fundamentals = { status: 'ok', data: null, message: 'symbol_required' }
      } else if (mode === 'demo') {
        snapshot.fundamentals = {
          status: 'ok',
          data: {
            symbol,
            description: symbol,
            assetType: 'EQUITY',
            peRatio: 28.4,
            eps: 6.42,
            marketCap: 3_100_000_000_000,
            dividendYield: 0.48,
            week52High: 237.5,
            week52Low: 164.1,
            beta: 1.18
          }
        }
      } else if (!cfg.schwabConfigured) {
        snapshot.fundamentals = { status: 'not_configured', data: null }
      } else {
        try {
          snapshot.fundamentals = {
            status: 'ok',
            data: await this.schwabClient.getInstrumentFundamentals(symbol)
          }
        } catch {
          snapshot.fundamentals = {
            status: 'error',
            data: null,
            message: 'SCHWAB_FUNDAMENTALS_ERROR'
          }
        }
      }

      return snapshot
    }

    // IBKR Gateway readable feed: executions & FYI notifications
    const cfg = this.getBrokerLiveConfig()
    const snapshot: BrokerReadableFeedSnapshot = {
      provider: 'ibkr',
      mode,
      fetchedAt,
      scopes,
      unsupportedCapabilities: []
    }

    if (!scopes.ibkrGateway.executionsAndTrades) {
      snapshot.executions = { status: 'disabled_by_user', data: [], message: 'disabled_by_user' }
    } else if (mode === 'demo') {
      snapshot.executions = {
        status: 'ok',
        data: [
          {
            executionId: 'DEMO-EXEC-1001',
            orderId: 'DEMO-IBKR-1001',
            accountId: 'U-DEMO-9001',
            symbol: 'AAPL',
            side: 'BUY',
            quantity: 10,
            price: 228.5,
            commission: 1.0,
            currency: 'USD',
            executedAt: fetchedAt,
            exchange: 'NASDAQ'
          }
        ]
      }
    } else if (!cfg.ibkrGateway.enabled) {
      snapshot.executions = { status: 'not_configured', data: [] }
    } else {
      try {
        snapshot.executions = { status: 'ok', data: await this.ibkrClient.getRecentExecutions(7) }
      } catch {
        snapshot.executions = { status: 'error', data: [], message: 'IBKR_EXECUTIONS_ERROR' }
      }
    }

    if (!scopes.ibkrGateway.fyiNotifications) {
      snapshot.fyiNotifications = {
        status: 'disabled_by_user',
        data: { unreadCount: 0, items: [] },
        message: 'disabled_by_user'
      }
    } else if (mode === 'demo') {
      snapshot.fyiNotifications = {
        status: 'ok',
        data: {
          unreadCount: 1,
          items: [
            {
              id: 'DEMO-FYI-1',
              title: 'Demo Corporate Action Bulletin',
              body: 'Local demo notification (zero network traffic).',
              category: 'CA',
              receivedAt: fetchedAt,
              unread: true
            }
          ]
        }
      }
    } else if (!cfg.ibkrGateway.enabled) {
      snapshot.fyiNotifications = {
        status: 'not_configured',
        data: { unreadCount: 0, items: [] }
      }
    } else {
      try {
        snapshot.fyiNotifications = {
          status: 'ok',
          data: await this.ibkrClient.getFyiNotifications()
        }
      } catch {
        snapshot.fyiNotifications = {
          status: 'error',
          data: { unreadCount: 0, items: [] },
          message: 'IBKR_FYI_ERROR'
        }
      }
    }

    return snapshot
  }

  /**
   * Explicit opt-in Beta switch for real-money broker order submission & cancellation.
   * Always defaults to `false` until explicitly enabled by the user.
   */
  public getLiveTradingBetaEnabled(): boolean {
    const raw = this.readRawPersistedConfig()
    return raw?.liveTradingBetaEnabled === true
  }

  public getPendingOrderChecks(): BrokerPendingOrderCheck[] {
    const persisted = normalizePendingOrderChecks(this.readRawPersistedConfig()?.pendingOrderChecks)
    const seen = new Set(persisted.map((c) => c.id))
    const merged = [...persisted]
    for (const mem of this.inMemoryPendingOrderChecks) {
      if (!seen.has(mem.id)) {
        merged.unshift(mem)
        seen.add(mem.id)
      }
    }
    return merged.map((item) => ({
      ...item,
      inFlight: this.activePreSendMarkerIds.has(item.id)
    }))
  }

  /**
   * Default read-only safety lock (`Order Limit = 0`).
   * Fail-closed: returns `true` whenever:
   * - an unknown/unverified write occurred in-memory, OR
   * - any pending order check remains unacknowledged (in-memory or persisted), OR
   * - `liveTradingBetaEnabled` is NOT explicitly `true` (including legacy configs), OR
   * - `readOnlyLock` is not explicitly `false`.
   */
  public getReadOnlyLock(): boolean {
    if (this.lockAfterUnknownWrite) return true
    const raw = this.readRawPersistedConfig()
    if (!raw) return true
    if (raw.liveTradingBetaEnabled !== true) return true
    const checks = this.getPendingOrderChecks()
    // While our own pre-send durable marker is actively in flight (and no external lock mutation occurred),
    // ignore ONLY the active pre-send marker(s) in-memory while disk already holds readOnlyLock=true + marker for crash recovery!
    if (
      this.activePreSendMarkerIds.size > 0 &&
      this.activePreSendLockEpoch === this.lockMutationEpoch
    ) {
      const nonActiveChecks = checks.filter((c) => !this.activePreSendMarkerIds.has(c.id))
      return nonActiveChecks.length > 0
    }
    if (checks.length > 0) return true
    return raw.readOnlyLock !== false
  }

  /**
   * Explicit opt-in / opt-out toggle for Broker Live Trading (Beta).
   * Turning Beta ON or OFF ALWAYS enforces `readOnlyLock: true` (requiring a separate explicit unlock afterwards).
   */
  public setLiveTradingBetaEnabled(enabled: boolean): BrokerLiveConfigSnapshot {
    const prevLocked = this.getReadOnlyLock()
    const currentChecks = this.getPendingOrderChecks()
    this.writePersistedConfig({
      readOnlyLock: true,
      liveTradingBetaEnabled: enabled,
      pendingOrderChecks: currentChecks
    })
    this.lockMutationEpoch += 1
    if (!prevLocked || !enabled) {
      this.revokeAllPendingApprovals(enabled ? 'live_trading_beta_enabled' : 'live_trading_beta_disabled')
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
      summary: enabled
        ? 'Explicitly enabled broker live trading (Beta) while keeping read-only safety lock engaged'
        : 'Disabled broker live trading (Beta) and enforced read-only safety lock'
    })
    return this.getBrokerLiveConfig()
  }

  public setReadOnlyLock(input: UpdateBrokerReadOnlyLockInput): BrokerLiveConfigSnapshot {
    const raw = this.readRawPersistedConfig()
    const prevLocked = this.getReadOnlyLock()
    const prevBeta = raw?.liveTradingBetaEnabled === true

    if (typeof input.liveTradingBetaEnabled === 'boolean') {
      return this.setLiveTradingBetaEnabled(input.liveTradingBetaEnabled)
    }

    const currentChecks = this.getPendingOrderChecks()
    if (typeof input.acknowledgePendingCheckId === 'string') {
      const ackId = input.acknowledgePendingCheckId.trim()
      if (this.activePreSendMarkerIds.has(ackId)) {
        throw new BrokerLiveError(
          'VALIDATION_ERROR',
          'Order request is currently in progress and cannot be acknowledged yet.'
        )
      }
      if (!ackId || ackId === 'all' || !currentChecks.some((item) => item.id === ackId)) {
        throw new BrokerLiveError(
          'VALIDATION_ERROR',
          'Unknown or invalid pending order check ID. Confirm each pending check individually.'
        )
      }
      const nextChecks = currentChecks
        .filter((item) => item.id !== ackId)
        .map(({ inFlight: _inFlight, ...rest }) => rest)
      // Persist FIRST before mutating in-memory state so a write failure NEVER clears memory or unlocks!
      this.writePersistedConfig({
        readOnlyLock: true,
        liveTradingBetaEnabled: prevBeta,
        pendingOrderChecks: nextChecks
      })
      this.lockMutationEpoch += 1
      this.inMemoryPendingOrderChecks = this.inMemoryPendingOrderChecks.filter(
        (item) => item.id !== ackId
      )
      if (nextChecks.length === 0) {
        this.lockAfterUnknownWrite = false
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
        summary: `Acknowledged pending broker order check (${nextChecks.length} remaining); read-only safety lock remains active`
      })
      return this.getBrokerLiveConfig()
    }

    if (input.readOnlyLock === false) {
      if (this.activePreSendMarkerIds.size > 0) {
        throw new BrokerLiveError(
          'ORDER_LIMIT_ZERO_LOCKED',
          'Cannot unlock broker live order submission while an order request is currently in progress.'
        )
      }
      if (!prevBeta) {
        throw new BrokerLiveError(
          'ORDER_LIMIT_ZERO_LOCKED',
          'Broker live trading (Beta) is disabled. Opt in under Settings -> Sync & Broker Connect before unlocking order submission.'
        )
      }
      if (currentChecks.length > 0) {
        throw new BrokerLiveError(
          'ORDER_LIMIT_ZERO_LOCKED',
          'Pending broker order checks must be verified and acknowledged before unlocking live order submission.'
        )
      }
    }

    const nextLocked = prevBeta ? input.readOnlyLock !== false : true
    this.writePersistedConfig({
      readOnlyLock: nextLocked,
      liveTradingBetaEnabled: prevBeta,
      pendingOrderChecks: currentChecks.map(({ inFlight: _inFlight, ...rest }) => rest)
    })
    this.lockMutationEpoch += 1
    if (!nextLocked) {
      this.lockAfterUnknownWrite = false
    }
    if (nextLocked || nextLocked !== prevLocked) {
      this.revokeAllPendingApprovals(
        nextLocked ? 'read_only_lock_enabled' : 'read_only_lock_changed'
      )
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
        : 'Explicitly unlocked broker live trading (Beta) order submission (Plan A 90s 2-step confirmation remains mandatory)'
    })
    return this.getBrokerLiveConfig()
  }

  private resolveMaskedAccountDisplay(
    provider: BrokerLiveProviderId,
    accountId: string,
    approvalId?: string | null
  ): string {
    const frozen = approvalId ? this.frozenMaskedAccountByApprovalId.get(approvalId) : undefined
    if (frozen) return frozen
    const verifiedLabel = this.verifiedAccountDisplayLabelsByProvider.get(provider)?.get(accountId)
    return maskBrokerAccountSuffix(provider, accountId, verifiedLabel)
  }

  private persistPreSendInFlightMarker(meta: {
    provider: BrokerLiveProviderId
    accountId: string
    symbol: string
    side?: BrokerLiveWorkingOrderSide | null
    action: BrokerTradeAction
    brokerOrderId?: string | null
    approvalId?: string | null
  }): string {
    const marker: BrokerPendingOrderCheck = {
      id: this.idGenerator(),
      provider: meta.provider,
      maskedAccountSuffix: this.resolveMaskedAccountDisplay(
        meta.provider,
        meta.accountId,
        meta.approvalId
      ),
      symbol: meta.symbol.trim().toUpperCase(),
      side: meta.side === 'BUY' || meta.side === 'SELL' ? meta.side : 'UNKNOWN',
      action: meta.action,
      brokerOrderId: meta.brokerOrderId?.trim() || null,
      timestamp: this.nowProvider().toISOString(),
      reason: 'in_flight_order_mutation'
    }
    const existing = this.getPendingOrderChecks()
    const currentBeta = this.getLiveTradingBetaEnabled()
    // Fail-closed: if durable pre-send persistence fails, refuse to dispatch HTTP mutation!
    try {
      this.writePersistedConfig({
        readOnlyLock: true,
        liveTradingBetaEnabled: currentBeta,
        pendingOrderChecks: [marker, ...existing]
      })
    } catch (err) {
      throw new BrokerLiveError(
        'BROKER_API_ERROR',
        `Unable to persist pre-send broker safety marker before sending order: ${err instanceof Error ? err.message : String(err)}`
      )
    }
    this.inMemoryPendingOrderChecks = [
      marker,
      ...this.inMemoryPendingOrderChecks.filter((c) => c.id !== marker.id)
    ]
    this.activePreSendMarkerIds.add(marker.id)
    this.activePreSendLockEpoch = this.lockMutationEpoch
    return marker.id
  }

  private clearPreSendInFlightMarker(markerId: string, lockEpochAtSend: number): void {
    const remaining = this.getPendingOrderChecks()
      .filter((c) => c.id !== markerId)
      .map(({ inFlight: _inFlight, ...rest }) => rest)
    const currentBeta = this.getLiveTradingBetaEnabled()
    const restoreUnlocked =
      currentBeta &&
      remaining.length === 0 &&
      !this.lockAfterUnknownWrite &&
      this.lockMutationEpoch === lockEpochAtSend
    // Persist FIRST before mutating in-memory state so a cleanup write failure NEVER unlocks or drops the marker!
    this.writePersistedConfig({
      readOnlyLock: !restoreUnlocked,
      liveTradingBetaEnabled: currentBeta,
      pendingOrderChecks: remaining
    })
    this.activePreSendMarkerIds.delete(markerId)
    if (this.activePreSendMarkerIds.size === 0) {
      this.activePreSendLockEpoch = null
    }
    this.inMemoryPendingOrderChecks = this.inMemoryPendingOrderChecks.filter(
      (c) => c.id !== markerId
    )
  }

  /**
   * Attempts to clear the pre-send safety marker after the broker returned an accepted/submitted response.
   * Strictly isolated from broker response handling: if local persistence fails, keeps `readOnlyLock: true`
   * and preserves the pending safety check (never re-throwing into trade-failure catch blocks).
   */
  private tryClearPreSendMarkerAfterAcceptedReceipt(
    markerId: string,
    lockEpochAtSend: number,
    meta: {
      provider: BrokerLiveProviderId
      accountId: string
      symbol: string
      side?: BrokerLiveWorkingOrderSide | null
      action: BrokerTradeAction
      brokerOrderId?: string | null
      approvalId?: string | null
    }
  ): boolean {
    try {
      this.clearPreSendInFlightMarker(markerId, lockEpochAtSend)
      return true
    } catch {
      this.pauseAfterUnknownWrite({
        ...meta,
        reason: 'marker_cleanup_persistence_failed',
        replaceCheckId: markerId
      })
      return false
    }
  }

  private pauseAfterUnknownWrite(meta?: {
    provider: BrokerLiveProviderId
    accountId: string
    symbol: string
    side?: BrokerLiveWorkingOrderSide | null
    action: BrokerTradeAction
    brokerOrderId?: string | null
    reason?: string
    approvalId?: string | null
    replaceCheckId?: string | null
  }): void {
    // The warning, pending check metadata, and in-memory lock must survive even a failed settings write.
    if (meta?.replaceCheckId) {
      this.activePreSendMarkerIds.delete(meta.replaceCheckId)
      if (this.activePreSendMarkerIds.size === 0) {
        this.activePreSendLockEpoch = null
      }
    }
    this.lockAfterUnknownWrite = true
    this.lockMutationEpoch += 1
    const checkItem: BrokerPendingOrderCheck | null = meta
      ? {
          id: meta.replaceCheckId?.trim() || this.idGenerator(),
          provider: meta.provider,
          maskedAccountSuffix: this.resolveMaskedAccountDisplay(
            meta.provider,
            meta.accountId,
            meta.approvalId
          ),
          symbol: meta.symbol.trim().toUpperCase(),
          side: meta.side === 'BUY' || meta.side === 'SELL' ? meta.side : 'UNKNOWN',
          action: meta.action,
          brokerOrderId: meta.brokerOrderId?.trim() || null,
          timestamp: this.nowProvider().toISOString(),
          reason: meta.reason ?? 'unverified_order'
        }
      : null
    if (checkItem) {
      this.inMemoryPendingOrderChecks = [
        checkItem,
        ...this.inMemoryPendingOrderChecks.filter((c) => c.id !== checkItem.id)
      ]
      this.onTelemetryEvent?.({
        kind: 'broker_pending_check',
        code: 'BROKER_UNCERTAIN_ORDER_CHECK',
        source: checkItem.provider,
        symbol: checkItem.symbol
      })
    }
    try {
      const mergedChecks = this.getPendingOrderChecks().filter(
        (c) => !checkItem || c.id !== checkItem.id
      )
      const nextChecks = checkItem ? [checkItem, ...mergedChecks] : mergedChecks
      const currentBeta = this.getLiveTradingBetaEnabled()
      this.writePersistedConfig({
        readOnlyLock: true,
        liveTradingBetaEnabled: currentBeta,
        pendingOrderChecks: nextChecks
      })
      this.revokeAllPendingApprovals('unverified_order')
    } catch {
      this.lockAfterUnknownWrite = true
      this.revokeAllPendingApprovals('unverified_order')
    }
  }

  private assertNoDuplicateOrder(intent: BrokerOrderIntentInput): void {
    this.pruneExpiredIbkrReplies()
    const key = orderKey(intent)
    if (this.writesInFlight.has(key) ||
        this.approvalGate.listPending().some((p) => orderKey(p.intent) === key) ||
        [...this.pendingIbkrReplies.values()].some((p) => orderKey(p.frozenCanonicalOrder) === key)) {
      throw new BrokerLiveError('VALIDATION_ERROR', getAppLocale() === 'zh-CN'
        ? '这笔委托正在处理，请先核对已有委托。'
        : 'This order is already in progress. Check the existing order first.')
    }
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

  private unknownWriteReceipt(
    request: Pick<BrokerPendingTradeApproval, 'approvalId' | 'digest' | 'intent'>,
    source: BrokerTradeSource,
    replaceCheckId?: string | null
  ): BrokerLiveExecutionReceipt {
    const { approvalId, digest, intent } = request
    const { action, provider, accountId, symbol } = intent
    this.pauseAfterUnknownWrite({
      provider,
      accountId,
      symbol,
      side: intent.side,
      action,
      brokerOrderId: intent.orderId,
      reason: 'unknown_order_outcome',
      approvalId,
      replaceCheckId
    })
    this.appendAudit({
      eventType: 'order_failed', source, mode: 'real', provider, accountId, symbol, action,
      approvalId, digest, brokerOrderId: intent.orderId, outcome: 'pending',
      summary: 'Order outcome unknown. Trading paused until manual reconciliation.'
    })
    return {
      approvalId, digest, mode: 'real', provider, accountId, symbol, action,
      status: 'unverified_reconcile_required', brokerStatus: 'UNKNOWN', brokerOrderId: intent.orderId,
      demoSimulated: false, resolvedAt: this.nowProvider().toISOString(),
      message: getAppLocale() === 'zh-CN'
        ? '尚未收到明确回报，已切回只读。请先在券商处核对委托和成交，避免重复下单。'
        : 'Trading paused. Check your orders and fills with the broker before submitting again.'
    }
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
      liveTradingBetaEnabled: this.getLiveTradingBetaEnabled(),
      pendingOrderChecks: this.getPendingOrderChecks(),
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
    // Immediately invalidate all pending approvals & IBKR reply challenges on gateway config change
    this.revokeAllPendingApprovals('ibkr_gateway_config_updated')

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
    let normalizedOverrideUrl: string | null = null
    if (overrideBaseUrl !== undefined) {
      try {
        const validated = validateIbkrGatewayBaseUrl(overrideBaseUrl)
        normalizedOverrideUrl = `${validated.protocol}//${validated.host}${validated.pathname.replace(/\/+$/, '')}`
      } catch (err) {
        if (err instanceof IbkrClientPortalError) {
          throw new BrokerLiveError(err.code, err.message, err)
        }
        throw err
      }
    }

    const mode = this.getActiveMode()
    const cfg = this.loadIbkrGatewayConfig()
    const savedBaseUrl = cfg.baseUrl.trim().replace(/\/+$/, '')
    const targetUrl = normalizedOverrideUrl ?? savedBaseUrl
    const isAdHocOverrideProbe =
      normalizedOverrideUrl !== null && normalizedOverrideUrl !== savedBaseUrl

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

    const startSessionVersion = this.connectionSessionVersion
    const startTransportSnapshot = this.getNormalizedEndpoint('ibkr')

    // ALWAYS use an isolated ephemeral client for connection probes — NEVER mutate shared trading `this.ibkrClient`!
    const probeClient = new IbkrClientPortalClient({
      baseUrl: targetUrl,
      allowSelfSignedLoopbackTls: cfg.allowSelfSignedLoopbackTls,
      transportImpl: this.ibkrTransportImpl,
      nowProvider: this.nowProvider
    })

    let result: IbkrGatewayTestResult
    try {
      result = await probeClient.checkAuthStatus()
    } catch (err) {
      if (err instanceof IbkrClientPortalError) {
        throw new BrokerLiveError(err.code, err.message, err)
      }
      throw err
    }

    // Reject persisting stale probe results if gateway config/session changed while probe was in flight,
    // and never overwrite persisted gateway config when probing an unsaved ad-hoc overrideBaseUrl.
    const probeIsStale =
      this.connectionSessionVersion !== startSessionVersion ||
      this.getNormalizedEndpoint('ibkr') !== startTransportSnapshot

    let auditAccountId: string | null = cfg.defaultAccountId
    if (!isAdHocOverrideProbe && !probeIsStale) {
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
      auditAccountId = updated.defaultAccountId
    }

    this.appendAudit({
      eventType: 'gateway_test',
      source: 'ui',
      mode: 'real',
      provider: 'ibkr',
      accountId: auditAccountId,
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

    const startedSessionVersion = this.connectionSessionVersion
    const startedEndpoint = this.getNormalizedEndpoint('ibkr')

    try {
      const res = await this.ibkrClient.tickle()
      // Discard stale keepalive responses completely if session or gateway config changed in-flight!
      const isStale =
        this.connectionSessionVersion !== startedSessionVersion ||
        this.getNormalizedEndpoint('ibkr') !== startedEndpoint ||
        this.ibkrClient.getTransportSnapshot() !== startedEndpoint
      if (isStale) {
        return {
          ...res,
          ok: false,
          authenticated: false,
          connected: false,
          message: 'Stale IBKR Client Portal keepalive discarded after gateway/session change'
        }
      }

      // Reload current config and update ONLY health fields — NEVER overwrite baseUrl/TLS/enabled!
      const latestCfg = this.loadIbkrGatewayConfig()
      this.saveIbkrGatewayConfig({
        ...latestCfg,
        lastTickleAt: res.tickledAt,
        lastAuthState: res.authenticated ? 'authenticated' : 'unauthenticated',
        lastError: res.authenticated ? null : res.message
      })
      this.appendAudit({
        eventType: 'gateway_tickle',
        source: 'ui',
        mode: 'real',
        provider: 'ibkr',
        accountId: latestCfg.defaultAccountId,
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
    this.ensureSessionIntegrity()
    if (this.getActiveMode() === 'demo') {
      return this.buildDemoBrokerLiveSnapshot({ includeLocalLedgerDiff: true })
    }
    return this.lastCachedRealSnapshot
  }

  public async getBrokerLiveSnapshot(
    input?: GetBrokerLiveSnapshotInput
  ): Promise<BrokerLiveSnapshot> {
    this.ensureSessionIntegrity()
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

    const snapshotStartSession = this.connectionSessionVersion
    const request = ++this.latestSnapshotRequest
    const snapshotStartIbkrEndpoint = this.getNormalizedEndpoint('ibkr')
    const snapshotStartSchwabFp = this.computeSchwabSessionFingerprint()

    const tasks: Array<Promise<void>> = []

    if (targetProviders.has('ibkr') && configSnap.ibkrGateway.enabled) {
      tasks.push(
        (async () => {
          const statusEntry = providerStatuses.find((p) => p.provider === 'ibkr')
          const ibkrStartSession = this.connectionSessionVersion
          const generation = ++this.accountRefresh.ibkr
          const ibkrStartEndpoint = this.getNormalizedEndpoint('ibkr')
          const isIbkrStale = (): boolean =>
            generation !== this.accountRefresh.ibkr ||
            this.connectionSessionVersion !== ibkrStartSession ||
            this.getNormalizedEndpoint('ibkr') !== ibkrStartEndpoint ||
            this.ibkrClient.getTransportSnapshot() !== ibkrStartEndpoint
          let ibkrAccountDiscoverySucceeded = false
          try {
            const ibkrScopes = this.getBrokerReadableScopes().ibkrGateway
            if (!ibkrScopes.accountsAndBalances && !ibkrScopes.positions && !ibkrScopes.orders) {
              warnings.push('IBKR Client Portal Gateway: disabled_by_user')
              return
            }
            if (isIbkrStale()) return
            const acctIds = await this.ibkrClient.listAccounts()
            if (isIbkrStale()) return
            const verifiedIbkrIds = [...new Set(acctIds.map((id) => id.trim()).filter(Boolean))]
            // Publish authoritative verified tradable accounts IMMEDIATELY after account discovery,
            // strictly independent of optional positions/orders fetches and NEVER promoting a saved
            // defaultAccountId into verified membership when `/accounts` returns empty!
            this.publishVerifiedAccounts('ibkr', new Set(verifiedIbkrIds))
            ibkrAccountDiscoverySucceeded = true
            const localAccounts: BrokerLiveAccountSummary[] = []
            const localPositions: BrokerLivePosition[] = []
            const localOptionPositions: BrokerLiveOptionPosition[] = []
            const localOrders: BrokerLiveWorkingOrder[] = []
            for (const acctId of verifiedIbkrIds) {
              if (isIbkrStale()) return
              const summary = ibkrScopes.accountsAndBalances
                ? await this.ibkrClient.getAccountSummary(acctId)
                : null
              if (isIbkrStale()) return
              if (summary) {
                localAccounts.push({
                  ...summary,
                  tradable: verifiedIbkrIds.includes(acctId),
                  reasonCode: null
                })
              }
              if (ibkrScopes.positions) {
                const posRes = await this.ibkrClient.getLivePositions(acctId, {
                  baseCurrency,
                  fxRatesToBase: fxRates
                })
                if (isIbkrStale()) return
                localPositions.push(...posRes.positions)
                localOptionPositions.push(...posRes.optionPositions)
              }
            }
            if (isIbkrStale()) return
            if (ibkrScopes.orders) {
              for (const acctId of verifiedIbkrIds) {
                if (isIbkrStale()) return
                try {
                  const orders = await this.ibkrClient.getLiveOrders(acctId)
                  if (isIbkrStale()) return
                  localOrders.push(...orders)
                } catch {
                  if (isIbkrStale()) return
                  warnings.push(getAppLocale() === 'zh-CN'
                    ? '部分 IBKR 委托暂时无法读取，请在券商处核对。'
                    : 'Some IBKR orders are unavailable. Check your brokerage account.')
                }
              }
            } else {
              warnings.push('IBKR orders scope disabled_by_user')
            }
            // Final atomic session/endpoint check BEFORE publishing snapshot state!
            if (isIbkrStale()) return
            accounts.push(...localAccounts)
            positions.push(...localPositions)
            optionPositions.push(...localOptionPositions)
            workingOrders.push(...localOrders)
            if (statusEntry) {
              statusEntry.connected = true
              statusEntry.liveTradingCapable = verifiedIbkrIds.length > 0
              statusEntry.accountCount = verifiedIbkrIds.length
              statusEntry.lastSyncedAt = nowIso
              statusEntry.lastError = null
            }
          } catch (err) {
            if (isIbkrStale()) return
            // If authoritative account discovery itself failed, invalidate any previously cached verified accounts!
            if (!ibkrAccountDiscoverySucceeded) {
              this.publishVerifiedAccounts('ibkr', new Set())
            }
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
          const schwabStartSession = this.connectionSessionVersion
          const generation = ++this.accountRefresh.schwab
          const schwabStartEndpoint = this.getNormalizedEndpoint('schwab')
          const schwabStartFp = this.computeSchwabSessionFingerprint()
          const isSchwabStale = (): boolean =>
            generation !== this.accountRefresh.schwab ||
            this.connectionSessionVersion !== schwabStartSession ||
            this.getNormalizedEndpoint('schwab') !== schwabStartEndpoint ||
            this.computeSchwabSessionFingerprint() !== schwabStartFp
          let schwabAccountDiscoverySucceeded = false
          try {
            const schwabScopes = this.getBrokerReadableScopes().schwab
            if (!schwabScopes.accountsAndBalances && !schwabScopes.positions && !schwabScopes.orders) {
              warnings.push('Charles Schwab API: disabled_by_user')
            } else {
              if (isSchwabStale()) return
              const res = await this.schwabClient.getAccountsAndPositions({
                baseCurrency,
                fxRatesToBase: fxRates,
                includePositions: schwabScopes.positions
              })
              if (isSchwabStale()) return
              // Publish verified Schwab hashes IMMEDIATELY after authoritative account discovery,
              // independent of optional orders fetch!
              const schwabLabels = new Map<string, string>()
              for (const acct of res.accounts) {
                if (acct.accountHash && acct.accountAlias) {
                  schwabLabels.set(acct.accountHash, acct.accountAlias)
                }
              }
              this.publishVerifiedAccounts('schwab', new Set(res.resolvedAccountHashes), schwabLabels)
              schwabAccountDiscoverySucceeded = true
              const localOrders: BrokerLiveWorkingOrder[] = []
              if (schwabScopes.orders) {
                // Fetch working orders strictly per verified account hash across ALL Schwab accounts (NEVER global fallback)
                for (const acctHash of res.resolvedAccountHashes) {
                  if (isSchwabStale()) return
                  try {
                    const orders = await this.schwabClient.getLiveOrders(acctHash)
                    if (isSchwabStale()) return
                    for (const ord of orders) {
                      localOrders.push({
                        ...ord,
                        accountId: acctHash
                      })
                    }
                  } catch (orderErr) {
                    if (isSchwabStale()) return
                    warnings.push(
                      `Schwab orders fetch warning: ${orderErr instanceof Error ? orderErr.message : String(orderErr)}`
                    )
                  }
                }
              } else {
                warnings.push('Schwab orders scope disabled_by_user')
              }
              // Final atomic session/fingerprint check BEFORE publishing snapshot data!
              if (isSchwabStale()) return
              if (schwabScopes.accountsAndBalances) {
                accounts.push(...res.accounts)
              }
              if (schwabScopes.positions) {
                positions.push(...res.positions)
                optionPositions.push(...res.optionPositions)
              }
              workingOrders.push(...localOrders)
              if (statusEntry) {
                statusEntry.connected = true
                statusEntry.liveTradingCapable = res.resolvedAccountHashes.length > 0
                statusEntry.accountCount = res.accounts.length
                statusEntry.lastSyncedAt = nowIso
                statusEntry.lastError = null
              }
            }
          } catch (err) {
            if (isSchwabStale()) return
            if (!schwabAccountDiscoverySucceeded) {
              this.publishVerifiedAccounts('schwab', new Set())
            }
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

    const snapshotIsStale =
      request !== this.latestSnapshotRequest ||
      this.connectionSessionVersion !== snapshotStartSession ||
      this.getNormalizedEndpoint('ibkr') !== snapshotStartIbkrEndpoint ||
      this.computeSchwabSessionFingerprint() !== snapshotStartSchwabFp
    if (snapshotIsStale) {
      accounts.length = positions.length = optionPositions.length = workingOrders.length = 0
      providerStatuses.length = 0
      warnings.length = 0
      warnings.push(getAppLocale() === 'zh-CN'
        ? '连接或账户已变更，请刷新后查看最新数据。'
        : 'The connection or account changed. Refresh for current data.')
    }
    const localPositions =
      snapshotIsStale || input?.includeLocalLedgerDiff === false ? [] : this.getLocalPositions()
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

    if (!snapshotIsStale) {
      this.lastCachedRealSnapshot = snapshot
    }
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

    const scopes = this.getBrokerReadableScopes()
    if (input.provider === 'ibkr') {
      if (!scopes.ibkrGateway.quotes) {
        return []
      }
      if (!scopes.ibkrGateway.contractInfo) {
        throw new BrokerLiveError(
          'DISABLED_BY_USER',
          'IBKR Gateway quotes require contractInfo readable scope (disabled_by_user)'
        )
      }
    }
    if (input.provider === 'schwab' && !scopes.schwab.quotes) {
      return []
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
      if (!this.getBrokerReadableScopes().schwab.optionChains) {
        return {
          provider: 'schwab',
          underlyingSymbol: symbol,
          underlyingPrice: null,
          currency: 'USD',
          fetchedAt: this.nowProvider().toISOString(),
          expirations: [],
          calls: [],
          puts: [],
          mode: 'real'
        }
      }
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
      const ibkrScopes = this.getBrokerReadableScopes().ibkrGateway
      if (!ibkrScopes.contractInfo || !ibkrScopes.quotes) {
        return {
          provider: 'ibkr',
          underlyingSymbol: symbol,
          underlyingPrice: null,
          currency: 'USD',
          fetchedAt: this.nowProvider().toISOString(),
          expirations: [],
          calls: [],
          puts: [],
          mode: 'real'
        }
      }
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

    const scopes = this.getBrokerReadableScopes()
    if (input.provider === 'schwab') {
      if (!scopes.schwab.priceHistory) {
        return {
          provider: 'schwab',
          symbol,
          interval: input.interval,
          currency: 'USD',
          bars: [],
          fetchedAt: this.nowProvider().toISOString(),
          mode: 'real',
          sourceNote: 'disabled_by_user'
        }
      }
      try {
        return await this.schwabClient.getPriceHistory(input)
      } catch (err) {
        if (err instanceof SchwabFullTraderError) {
          throw new BrokerLiveError(err.code, err.message, err)
        }
        throw err
      }
    }

    const isNumericConid = /^\d+$/.test(symbol)
    if (!scopes.ibkrGateway.priceHistory || (!isNumericConid && !scopes.ibkrGateway.contractInfo)) {
      return {
        provider: 'ibkr',
        symbol,
        interval: input.interval,
        currency: 'USD',
        bars: [],
        fetchedAt: this.nowProvider().toISOString(),
        mode: 'real',
        sourceNote: 'disabled_by_user'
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
  // Verified Tradable Account & Fresh Working-Order Enforcement (Items 1 & 8)
  // -------------------------------------------------------------------------

  private assertIbkrTransportMatches(expectedNormalizedEndpoint: string): void {
    const actualTransport = this.ibkrClient.getTransportSnapshot()
    const actualConfigEndpoint = this.getNormalizedEndpoint('ibkr')
    if (actualTransport !== expectedNormalizedEndpoint || actualConfigEndpoint !== expectedNormalizedEndpoint) {
      throw new BrokerLiveError(
        'APPROVAL_EXPIRED',
        'IBKR Client Portal transport endpoint or TLS mode no longer matches the frozen approval/session'
      )
    }
  }

  private assertTradeVerificationScopesEnabled(intent: BrokerOrderIntentInput): void {
    const scopes = this.getBrokerReadableScopes()
    const needsOrders = intent.action === 'CANCEL' || intent.action === 'REPLACE'
    if (intent.provider === 'ibkr') {
      if (!this.loadIbkrGatewayConfig().enabled) {
        throw new BrokerLiveError('BROKER_NOT_CONFIGURED', getAppLocale() === 'zh-CN'
          ? '请先在设置中开启 IBKR 网关。'
          : 'Enable the IBKR gateway in Settings first.')
      }
      const missing: string[] = []
      if (!scopes.ibkrGateway.accountsAndBalances) missing.push('accountsAndBalances')
      if (!scopes.ibkrGateway.contractInfo) missing.push('contractInfo')
      if (needsOrders && !scopes.ibkrGateway.orders) missing.push('orders')
      if (missing.length > 0) {
        throw new BrokerLiveError(
          'DISABLED_BY_USER',
          `IBKR Gateway order preview/approval blocked (disabled_by_user): enable required readable scope(s): ${missing.join(', ')}`
        )
      }
    } else {
      const missing: string[] = []
      if (!scopes.schwab.accountsAndBalances) missing.push('accountsAndBalances')
      if (needsOrders && !scopes.schwab.orders) missing.push('orders')
      if (missing.length > 0) {
        throw new BrokerLiveError(
          'DISABLED_BY_USER',
          `Charles Schwab order preview/approval blocked (disabled_by_user): enable required readable scope(s): ${missing.join(', ')}`
        )
      }
    }
  }

  private async assertVerifiedTradableAccount(
    provider: BrokerLiveProviderId,
    accountId: string,
    expectedSession?: { sessionVersion: number; normalizedEndpoint: string }
  ): Promise<string> {
    const trimmed = accountId.trim()
    if (!trimmed || trimmed.startsWith('unverified:')) {
      throw new BrokerLiveError(
        'VALIDATION_ERROR',
        `Account "${trimmed || '(empty)'}" is not a verified tradable ${provider.toUpperCase()} account`
      )
    }
    if (this.getActiveMode() === 'demo') {
      return trimmed
    }

    const startedSessionVersion = expectedSession?.sessionVersion ?? this.connectionSessionVersion
    const startedEndpoint = expectedSession?.normalizedEndpoint ?? this.getNormalizedEndpoint(provider)

    const assertAccountLookupSessionUnchanged = () => {
      if (
        this.connectionSessionVersion !== startedSessionVersion ||
        this.getNormalizedEndpoint(provider) !== startedEndpoint ||
        (provider === 'ibkr' && this.ibkrClient.getTransportSnapshot() !== startedEndpoint)
      ) {
        throw new BrokerLiveError(
          'BROKER_SESSION_CHANGED',
          `Broker session or endpoint changed while verifying tradable ${provider.toUpperCase()} accounts`
        )
      }
    }

    assertAccountLookupSessionUnchanged()

    let verifiedSet = this.verifiedTradableAccountsByProvider.get(provider)
    if (!verifiedSet || verifiedSet.size === 0) {
      const generation = ++this.accountRefresh[provider]
      const checkAccountResponse = () => {
        assertAccountLookupSessionUnchanged()
        if (generation !== this.accountRefresh[provider]) {
          throw new BrokerLiveError('BROKER_SESSION_CHANGED', 'Accounts refreshed. Please review your order again.')
        }
      }
      try {
        if (provider === 'ibkr') {
          const acctIds = await this.ibkrClient.listAccounts()
          checkAccountResponse()
          verifiedSet = new Set(acctIds.map((id) => id.trim()).filter(Boolean))
          this.publishVerifiedAccounts('ibkr', verifiedSet)
        } else {
          const baseCurrency = this.getBaseCurrency()
          const fxRates = this.buildEffectiveFxRatesToBase(baseCurrency, 'real')
          const res = await this.schwabClient.getAccountsAndPositions({
            baseCurrency,
            fxRatesToBase: fxRates,
            includePositions: this.getBrokerReadableScopes().schwab.positions
          })
          checkAccountResponse()
          verifiedSet = new Set(
            res.accounts
              .filter((a) => a.tradable === true && typeof a.accountHash === 'string' && a.accountHash.length > 0)
              .map((a) => a.accountHash!)
          )
          const schwabLabels = new Map<string, string>()
          for (const acct of res.accounts) {
            if (acct.accountHash && acct.accountAlias) {
              schwabLabels.set(acct.accountHash, acct.accountAlias)
            }
          }
          this.publishVerifiedAccounts('schwab', verifiedSet, schwabLabels)
        }
      } catch (err) {
        if (err instanceof BrokerLiveError) {
          throw err
        }
        if (err instanceof IbkrClientPortalError || err instanceof SchwabFullTraderError) {
          throw new BrokerLiveError(err.code, err.message, err)
        }
        throw new BrokerLiveError(
          'BROKER_API_ERROR',
          `Unable to verify tradable ${provider.toUpperCase()} accounts for current session`
        )
      }
    }

    assertAccountLookupSessionUnchanged()

    if (!verifiedSet || !verifiedSet.has(trimmed)) {
      throw new BrokerLiveError(
        'VALIDATION_ERROR',
        `Account is not in the current session's verified tradable ${provider.toUpperCase()} accounts (raw account numbers and unmapped accounts are rejected)`
      )
    }
    return trimmed
  }

  private async verifyWorkingOrderForMutation(
    intent: BrokerOrderIntentInput,
    mode: 'demo' | 'real'
  ): Promise<BrokerOriginalOrderSnapshot> {
    const orderId = intent.orderId?.trim() ?? ''
    if (!orderId) {
      throw new BrokerLiveError(
        'VALIDATION_ERROR',
        `${intent.action} requires an explicit broker orderId`
      )
    }

    let workingOrders: BrokerLiveWorkingOrder[]
    if (mode === 'demo') {
      workingOrders = this.buildDemoBrokerLiveSnapshot({
        includeLocalLedgerDiff: false
      }).workingOrders
    } else {
      try {
        if (intent.provider === 'ibkr') {
          workingOrders = await this.ibkrClient.getLiveOrders(intent.accountId)
        } else {
          const rawOrders = await this.schwabClient.getLiveOrders(intent.accountId)
          workingOrders = rawOrders.map((o) => ({
            ...o,
            accountId: intent.accountId
          }))
        }
      } catch (err) {
        if (err instanceof IbkrClientPortalError || err instanceof SchwabFullTraderError) {
          throw new BrokerLiveError(err.code, err.message, err)
        }
        throw new BrokerLiveError(
          'BROKER_API_ERROR',
          `Unable to verify active working orders before ${intent.action}`
        )
      }
    }

    if (workingOrders.length === 0) {
      throw new BrokerLiveError(
        'VALIDATION_ERROR',
        `Cannot ${intent.action} order "${orderId}": no active working orders were returned by ${intent.provider}`
      )
    }

    const matches = workingOrders.filter(
      (o) =>
        o.provider === intent.provider &&
        o.orderId === orderId &&
        o.accountId.trim() === intent.accountId.trim()
    )
    if (matches.length > 1) {
      throw new BrokerLiveError('VALIDATION_ERROR', 'Multiple orders share this ID. Check the order at your broker.')
    }
    const matched = matches[0]
    if (!matched) {
      throw new BrokerLiveError(
        'VALIDATION_ERROR',
        `Target order "${orderId}" was not found for verified ${intent.provider} account`
      )
    }

    if (matched.supportedForSingleLegEquity === false) {
      throw new BrokerLiveError(
        'VALIDATION_ERROR',
        `Target order "${orderId}" uses an unsupported multi-leg or non-equity instruction`
      )
    }

    if (!CANCELLABLE_ORDER_STATUSES.has(matched.status)) {
      throw new BrokerLiveError(
        'VALIDATION_ERROR',
        `Target order "${orderId}" has non-modifiable status "${matched.status}"`
      )
    }

    if (matched.symbol.trim().toUpperCase() !== intent.symbol.trim().toUpperCase()) {
      throw new BrokerLiveError(
        'VALIDATION_ERROR',
        `Target order symbol "${matched.symbol}" does not match requested symbol "${intent.symbol}"`
      )
    }

    // For IBKR real-mode orders, require a verified positive numeric conid on the original working order!
    if (intent.provider === 'ibkr' && mode === 'real') {
      const matchedConid = matched.conid?.trim() ?? ''
      if (!/^[1-9]\d*$/.test(matchedConid)) {
        throw new BrokerLiveError(
          'VALIDATION_ERROR',
          `Target IBKR order "${orderId}" is missing a verified positive numeric conid`
        )
      }
      if (intent.conid && matchedConid !== intent.conid.trim()) {
        throw new BrokerLiveError(
          'VALIDATION_ERROR',
          `Target order conid "${matchedConid}" does not match requested conid "${intent.conid}"`
        )
      }
    }

    if (matched.side !== 'BUY' && matched.side !== 'SELL') {
      throw new BrokerLiveError(
        'VALIDATION_ERROR',
        `Target order "${orderId}" is missing a verified order side`
      )
    }

    if (intent.action === 'REPLACE' && intent.side && intent.side !== matched.side) {
      throw new BrokerLiveError(
        'VALIDATION_ERROR',
        `REPLACE order side "${intent.side}" conflicts with existing working order side "${matched.side}"`
      )
    }

    if (mode === 'real' && (matched.remainingQuantity <= 0 || matched.remainingQuantity > matched.quantity ||
        matched.filledQuantity < 0 || matched.filledQuantity > matched.quantity ||
        Math.abs(matched.quantity - matched.remainingQuantity - matched.filledQuantity) > 1e-9)) {
      throw new BrokerLiveError('VALIDATION_ERROR', 'The working order quantities do not reconcile.')
    }
    if (mode === 'real' && intent.action === 'REPLACE' && (matched.filledQuantity > 0 || matched.status === 'PARTIALLY_FILLED')) {
      throw new BrokerLiveError('VALIDATION_ERROR', getAppLocale() === 'zh-CN'
        ? '这笔委托已有部分成交，请前往券商核对剩余数量后再改单。'
        : 'This order was partially filled. Check the remaining quantity and make changes at the broker.')
    }

    return {
      orderId: matched.orderId,
      accountId: matched.accountId,
      symbol: matched.symbol.trim().toUpperCase(),
      conid: matched.conid ?? null,
      side: matched.side,
      quantity: matched.quantity,
      remainingQuantity: matched.remainingQuantity,
      orderType: matched.orderType,
      limitPrice: matched.limitPrice,
      stopPrice: matched.stopPrice,
      tif: matched.tif,
      currency: matched.currency,
      status: matched.status
    }
  }

  // -------------------------------------------------------------------------
  // Order What-If Preview & Post-Trade Concentration Impact
  // -------------------------------------------------------------------------

  public async previewBrokerOrderWhatIf(
    rawIntent: BrokerOrderIntentInput,
    source: BrokerTradeSource = 'ui',
    preVerifiedOriginalOrder?: BrokerOriginalOrderSnapshot | null,
    expectedSession?: { sessionVersion: number; normalizedEndpoint: string }
  ): Promise<BrokerOrderWhatIfPreview> {
    this.ensureSessionIntegrity()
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
        summary: 'Blocked invalid or forbidden order intent (VALIDATION_ERROR)'
      })
      throw err
    }

    const mode = this.getActiveMode()
    const previewSessionVersion = expectedSession?.sessionVersion ?? this.connectionSessionVersion
    const previewEndpoint = expectedSession?.normalizedEndpoint ?? this.getNormalizedEndpoint(intent.provider)
    if (
      mode === 'real' &&
      (this.connectionSessionVersion !== previewSessionVersion ||
        this.getNormalizedEndpoint(intent.provider) !== previewEndpoint ||
        (intent.provider === 'ibkr' && this.ibkrClient.getTransportSnapshot() !== previewEndpoint))
    ) {
      throw new BrokerLiveError(
        'BROKER_SESSION_CHANGED',
        'Broker session or endpoint changed before What-If preview could run'
      )
    }
    if (mode === 'real') {
      this.assertTradeVerificationScopesEnabled(intent)
      await this.assertVerifiedTradableAccount(intent.provider, intent.accountId, {
        sessionVersion: previewSessionVersion,
        normalizedEndpoint: previewEndpoint
      })
    }

    const cachedSnap = this.getCachedBrokerLiveSnapshot()
    const baseCurrency = cachedSnap?.baseCurrency ?? this.getBaseCurrency()
    const fxRates = cachedSnap?.fxRatesUsed ?? this.buildEffectiveFxRatesToBase(baseCurrency, mode)
    const isZh = getAppLocale() === 'zh-CN'

    let originalOrder: BrokerOriginalOrderSnapshot | null = preVerifiedOriginalOrder ?? null
    if ((intent.action === 'CANCEL' || intent.action === 'REPLACE') && !originalOrder) {
      originalOrder = await this.verifyWorkingOrderForMutation(intent, mode)
    }
    if (intent.action === 'REPLACE' && originalOrder) {
      intent = {
        ...intent,
        side: originalOrder.side,
        conid: originalOrder.conid ?? intent.conid ?? null
      }
    }

    // Cancellation preview (verified against fresh working order; zero new capital required)
    if (intent.action === 'CANCEL') {
      const cancelSide: BrokerLiveOrderSide = originalOrder?.side ?? intent.side ?? 'BUY'
      const cancelCurrency: CurrencyCode = originalOrder?.currency ?? intent.currency ?? 'USD'
      const combinedNetLiq = cachedSnap?.analytics.combinedNetLiquidationBaseMinor ?? 0
      const hasValuation = combinedNetLiq > 0
      const weight = hasValuation
        ? computePostTradeWeightImpact({
            symbol: intent.symbol,
            action: 'CANCEL',
            side: cancelSide,
            estimatedOrderValueBaseMinor: 0,
            positions: cachedSnap?.positions ?? [],
            combinedNetLiquidationBaseMinor: combinedNetLiq
          })
        : null

      const cancelPreview: BrokerOrderWhatIfPreviewWithCode = {
        provider: intent.provider,
        accountId: intent.accountId,
        action: 'CANCEL',
        symbol: intent.symbol,
        side: cancelSide,
        quantity: originalOrder?.remainingQuantity ?? originalOrder?.quantity ?? intent.quantity ?? 0,
        orderType: originalOrder?.orderType ?? intent.orderType ?? 'LMT',
        limitPrice: originalOrder?.limitPrice ?? intent.limitPrice ?? null,
        stopPrice: originalOrder?.stopPrice ?? intent.stopPrice ?? null,
        tif: originalOrder?.tif ?? intent.tif ?? 'DAY',
        currency: cancelCurrency,
        estimatedPrice: originalOrder?.limitPrice ?? 0,
        estimatedAmountMinor: 0,
        estimatedCommissionMinor: 0,
        estimatedTotalCostMinor: 0,
        marginImpactMinor: 0,
        equityWithLoanChangeMinor: 0,
        buyingPowerAfterMinor: null,
        currentPositionWeightPct: weight ? weight.currentPositionWeightPct : null,
        postTradePositionWeightPct: weight ? weight.postTradePositionWeightPct : null,
        weightDeltaPct: weight ? 0 : null,
        weightImpactStatus: weight ? 'assessed' : 'unassessed',
        weightImpactReasonCode: weight ? null : 'MISSING_PORTFOLIO_VALUATION',
        warnings: [
          isZh
            ? '提交撤单请求后，请在券商处核对最终结果。'
            : 'Check your broker for the final cancellation status.'
        ],
        resolvedConid: originalOrder?.conid ?? intent.conid ?? null,
        resolvedCurrency: cancelCurrency,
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
        summary: `Previewed CANCEL (${cancelPreview.source})`
      })
      return cancelPreview
    }

    const side: BrokerLiveOrderSide =
      intent.action === 'REPLACE'
        ? (() => {
            if (originalOrder?.side) return originalOrder.side
            if (intent.side === 'BUY' || intent.side === 'SELL') return intent.side
            throw new BrokerLiveError(
              'VALIDATION_ERROR',
              'REPLACE order requires verified original working order side'
            )
          })()
        : (intent.side ?? (intent.action === 'SELL' ? 'SELL' : 'BUY'))
    const orderType: BrokerLiveOrderType = intent.orderType ?? 'LMT'
    const tif: BrokerLiveOrderTif = intent.tif ?? 'DAY'
    const quantity = intent.quantity ?? 0
    let currency: CurrencyCode = intent.currency ?? 'USD'

    let preview: BrokerOrderWhatIfPreviewWithCode

    if (mode === 'demo') {
      const factor = currencyMinorFactor(currency)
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
        currentPositionWeightPct: null,
        postTradePositionWeightPct: null,
        weightDeltaPct: null,
        weightImpactStatus: 'unassessed',
        weightImpactReasonCode: null,
        warnings: [
          isZh
            ? '演示预览模式：当前假设模拟测算在本地完成，未向券商发送任何真实网络请求。'
            : 'Demo Preview Mode: What-If calculation is simulated locally with zero broker API traffic.'
        ],
        resolvedCurrency: currency,
        warningCode: 'demo_simulated',
        warningCodes: ['demo_simulated'],
        previewedAt: this.nowProvider().toISOString(),
        mode: 'demo',
        source: 'demo_simulated'
      }
    } else {
      try {
        if (intent.provider === 'ibkr') {
          if (this.connectionSessionVersion !== previewSessionVersion) {
            throw new BrokerLiveError(
              'BROKER_SESSION_CHANGED',
              'Broker session changed while preparing IBKR What-If preview'
            )
          }
          this.assertIbkrTransportMatches(previewEndpoint)
          const resolvedContract = await this.ibkrClient.resolveContract(intent.symbol, 'STK')
          if (this.connectionSessionVersion !== previewSessionVersion) {
            throw new BrokerLiveError(
              'BROKER_SESSION_CHANGED',
              'Broker session changed while resolving IBKR contract'
            )
          }
          this.assertIbkrTransportMatches(previewEndpoint)
          if (!resolvedContract) {
            throw new BrokerLiveError(
              'VALIDATION_ERROR',
              `Unable to resolve verified US primary-exchange USD IBKR STK contract for symbol "${intent.symbol}"`
            )
          }
          if (intent.conid && intent.conid !== resolvedContract.conid) {
            throw new BrokerLiveError(
              'VALIDATION_ERROR',
              `Provided conid "${intent.conid}" conflicts with resolved IBKR STK contract conid "${resolvedContract.conid}" for "${intent.symbol}"`
            )
          }
          if (
            rawIntent.currency &&
            resolvedContract.currency &&
            rawIntent.currency !== resolvedContract.currency
          ) {
            throw new BrokerLiveError(
              'VALIDATION_ERROR',
              `Requested currency "${rawIntent.currency}" conflicts with verified IBKR contract currency "${resolvedContract.currency}"`
            )
          }
          // Resolved contract currency is ALWAYS authoritative (never overwritten by default 'USD')
          const resolvedCurrency: CurrencyCode = resolvedContract.currency ?? intent.currency ?? 'USD'
          currency = resolvedCurrency
          const frozenIntent: BrokerOrderIntentInput = {
            ...intent,
            side,
            conid: resolvedContract.conid,
            currency: resolvedCurrency
          }
          this.assertIbkrTransportMatches(previewEndpoint)
          const rawPreview = await this.ibkrClient.previewOrder(
            frozenIntent.accountId,
            frozenIntent,
            { skipMarketDataPrewarm: !this.getBrokerReadableScopes().ibkrGateway.quotes }
          )
          preview = {
            ...rawPreview,
            resolvedConid: resolvedContract.conid,
            resolvedExchange: resolvedContract.exchange,
            resolvedCurrency: resolvedContract.currency ?? rawPreview.currency
          }
          currency = preview.resolvedCurrency ?? preview.currency
        } else {
          preview = await this.schwabClient.previewOrder(intent.accountId, {
            ...intent,
            side
          })
          currency = preview.resolvedCurrency ?? preview.currency
        }
      } catch (err) {
        if (err instanceof IbkrClientPortalError || err instanceof SchwabFullTraderError) {
          throw new BrokerLiveError(err.code, err.message, err)
        }
        throw err
      }
    }

    if (!preview.rejects?.length && (preview.estimatedAmountMinor <= 0 ||
        [preview.estimatedAmountMinor, preview.estimatedCommissionMinor, preview.estimatedTotalCostMinor,
          preview.marginImpactMinor, preview.equityWithLoanChangeMinor, preview.buyingPowerAfterMinor]
          .some((amount) => amount !== null && !Number.isSafeInteger(amount)))) {
      throw new BrokerLiveError('VALIDATION_ERROR', 'The broker preview returned an invalid amount.')
    }
    const orderBaseMinor = convertMinorToBaseMinor(
      preview.estimatedAmountMinor,
      currency,
      baseCurrency,
      fxRates
    )
    const combinedNetLiquidationBaseMinor =
      cachedSnap?.analytics.combinedNetLiquidationBaseMinor ?? 0

    const warningCodes: BrokerWhatIfWarningCode[] = [...(preview.warningCodes ?? [])]
    const extraWarnings: string[] = []
    let currentPositionWeightPct: number | null = null
    let postTradePositionWeightPct: number | null = null
    let weightDeltaPct: number | null = null
    let weightImpactStatus: 'assessed' | 'unassessed' = 'unassessed'
    let weightImpactReasonCode: 'MISSING_FX_RATE' | 'MISSING_PORTFOLIO_VALUATION' | null = null

    if (orderBaseMinor === null) {
      weightImpactStatus = 'unassessed'
      weightImpactReasonCode = 'MISSING_FX_RATE'
      if (!warningCodes.includes('weight_impact_unassessed')) {
        warningCodes.push('weight_impact_unassessed')
      }
      extraWarnings.push(
        isZh
          ? `缺少 ${currency} -> ${baseCurrency} 实时汇率，无法评估交易后单一标的集中度权重（未以 0% 代替）`
          : `Missing live FX rate (${currency} -> ${baseCurrency}): post-trade position concentration weight is unassessed (never defaulted to 0%)`
      )
    } else if (combinedNetLiquidationBaseMinor <= 0) {
      weightImpactStatus = 'unassessed'
      weightImpactReasonCode = 'MISSING_PORTFOLIO_VALUATION'
      if (!warningCodes.includes('weight_impact_unassessed')) {
        warningCodes.push('weight_impact_unassessed')
      }
      extraWarnings.push(
        isZh
          ? '缺少组合净资产估值快照，无法评估交易后单一标的集中度权重（未以 0% 代替）'
          : 'Portfolio net liquidation valuation unavailable: post-trade position concentration weight is unassessed (never defaulted to 0%)'
      )
    } else {
      const weightImpact = computePostTradeWeightImpact({
        symbol: intent.symbol,
        action: intent.action,
        side,
        estimatedOrderValueBaseMinor: orderBaseMinor,
        positions: cachedSnap?.positions ?? [],
        combinedNetLiquidationBaseMinor
      })
      currentPositionWeightPct = weightImpact.currentPositionWeightPct
      postTradePositionWeightPct = weightImpact.postTradePositionWeightPct
      weightDeltaPct = weightImpact.weightDeltaPct
      weightImpactStatus = 'assessed'
      weightImpactReasonCode = null
    }

    const enriched: BrokerOrderWhatIfPreviewWithCode = {
      ...preview,
      currency,
      currentPositionWeightPct,
      postTradePositionWeightPct,
      weightDeltaPct,
      weightImpactStatus,
      weightImpactReasonCode,
      warnings: [...preview.warnings, ...extraWarnings],
      warningCode: preview.warningCode ?? (warningCodes[0] ?? null),
      warningCodes
    }

    if (
      enriched.postTradePositionWeightPct !== null &&
      enriched.postTradePositionWeightPct >= 20 &&
      side === 'BUY'
    ) {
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
      summary: `What-If preview ${intent.action} (${enriched.source}, weight=${enriched.weightImpactStatus})`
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
    this.ensureSessionIntegrity()
    let intent = validateTradeOrderIntentStrict(rawIntent)
    this.assertOrderSubmissionUnlocked(intent, source)
    const mode = this.getActiveMode()

    // Freeze sessionVersion & normalized broker endpoint BEFORE the very first await!
    const sessionVersion = this.connectionSessionVersion
    const normalizedEndpoint = this.getNormalizedEndpoint(intent.provider)

    if (mode === 'real') {
      this.assertTradeVerificationScopesEnabled(intent)
      await this.assertVerifiedTradableAccount(intent.provider, intent.accountId, {
        sessionVersion,
        normalizedEndpoint
      })
    }

    // Verify fresh working orders for CANCEL & REPLACE — NEVER allow empty/unverified cache!
    let originalOrder: BrokerOriginalOrderSnapshot | null = null
    if (intent.action === 'CANCEL' || intent.action === 'REPLACE') {
      originalOrder = await this.verifyWorkingOrderForMutation(intent, mode)
      if (
        mode === 'real' &&
        (this.connectionSessionVersion !== sessionVersion ||
          this.getNormalizedEndpoint(intent.provider) !== normalizedEndpoint ||
          (intent.provider === 'ibkr' && this.ibkrClient.getTransportSnapshot() !== normalizedEndpoint))
      ) {
        throw new BrokerLiveError(
          'BROKER_SESSION_CHANGED',
          'Broker session or endpoint changed while verifying active working order'
        )
      }
      if (intent.action === 'REPLACE') {
        intent = {
          ...intent,
          side: originalOrder.side,
          conid: originalOrder.conid ?? intent.conid ?? null
        }
      } else {
        intent = {
          ...intent,
          side: originalOrder.side,
          conid: originalOrder.conid ?? intent.conid ?? null,
          quantity: originalOrder.remainingQuantity || originalOrder.quantity,
          orderType: originalOrder.orderType,
          limitPrice: originalOrder.limitPrice,
          stopPrice: originalOrder.stopPrice,
          tif: originalOrder.tif,
          currency: originalOrder.currency
        }
      }
    }

    const preview = await this.previewBrokerOrderWhatIf(intent, source, originalOrder, {
      sessionVersion,
      normalizedEndpoint
    })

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

    // Re-check session version & actual transport did not change while async preview was in flight
    if (
      this.connectionSessionVersion !== sessionVersion ||
      this.getNormalizedEndpoint(intent.provider) !== normalizedEndpoint ||
      (mode === 'real' &&
        intent.provider === 'ibkr' &&
        this.ibkrClient.getTransportSnapshot() !== normalizedEndpoint)
    ) {
      throw new BrokerLiveError(
        'APPROVAL_EXPIRED',
        'Broker session or endpoint changed while preparing order preview; please retry'
      )
    }

    // Freeze canonical normalized intent (including resolved IBKR conid, exchange, currency)
    const canonicalIntent: BrokerOrderIntentInput = {
      ...intent,
      side: intent.action === 'CANCEL' ? (originalOrder?.side ?? intent.side) : preview.side,
      conid: preview.resolvedConid ?? intent.conid ?? null,
      currency: preview.resolvedCurrency ?? preview.currency ?? intent.currency ?? 'USD'
    }

    if (mode === 'real') {
      this.assertAccountStillVerified(canonicalIntent)
      this.assertNoDuplicateOrder(canonicalIntent)
    }
    const pendingRecord = this.approvalGate.createPendingApproval({
      intent: canonicalIntent,
      preview,
      source,
      mode,
      sessionVersion,
      normalizedEndpoint,
      originalOrder
    })
    this.frozenMaskedAccountByApprovalId.set(
      pendingRecord.approvalId,
      this.resolveMaskedAccountDisplay(canonicalIntent.provider, canonicalIntent.accountId)
    )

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
      summary: `Plan A approval requested (${source}) for ${intent.action} — awaiting human confirmation (90s TTL)`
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
      sessionVersion: pendingRecord.sessionVersion,
      requestedAt: pendingRecord.requestedAt,
      expiresAt: pendingRecord.expiresAt,
      ttlSeconds: pendingRecord.ttlSeconds,
      intent: pendingRecord.intent,
      originalOrder: pendingRecord.originalOrder ?? null,
      preview: pendingRecord.preview,
      message:
        'Awaiting your confirmation. Review the order in Gildstep within 90 seconds.'
    }
  }

  public listPendingTradeApprovals(): BrokerPendingTradeApproval[] {
    this.ensureSessionIntegrity()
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
        summary: `Plan A trade approval expired after ${item.ttlSeconds}s TTL`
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
    this.ensureSessionIntegrity()
    if (input.decision === 'approve') {
      this.assertOrderSubmissionUnlocked(null, 'ui')
    }
    let consumed: {
      record: BrokerPendingTradeApproval
      digestPayload: BrokerTradeApprovalDigestPayload
      decision: 'approve' | 'reject'
    }
    try {
      consumed = this.approvalGate.verifyAndConsume(input, {
        sessionVersion: this.connectionSessionVersion,
        normalizedEndpointForProvider: (provider) => this.getNormalizedEndpoint(provider)
      })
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
          summary: `Approval resolution blocked (code=${err.code})`
        })
      }
      throw err
    }

    const { record, digestPayload, decision } = consumed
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
        summary: 'Human rejected Plan A trade approval (reason=USER_REJECTED)'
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
        summary: `Demo simulated ${record.intent.action} (zero outbound broker network traffic)`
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

    // Capture frozen sessionVersion & endpoint BEFORE dispatching HTTP request!
    const dispatchedSessionVersion = record.sessionVersion ?? this.connectionSessionVersion
    const dispatchedEndpoint =
      record.normalizedEndpoint || this.getNormalizedEndpoint(dispatchIntent.provider)

    const key = orderKey(dispatchIntent)
    this.assertNoDuplicateOrder(dispatchIntent)
    this.writesInFlight.add(key)
    let inFlightMarkerId: string | null = null
    let lockEpochAtSend = this.lockMutationEpoch
    let brokerResponseReceived = false
    try {
      let receipt: {
        orderId: string
        status: string
        message: string
        replyId?: string | null
        replyMessage?: string | null
        replyMessages?: string[]
      }
      this.assertAccountStillVerified(dispatchIntent)
      this.assertTradeVerificationScopesEnabled(dispatchIntent)
      if (dispatchIntent.action === 'CANCEL' || dispatchIntent.action === 'REPLACE') {
        const latest = await this.verifyWorkingOrderForMutation(dispatchIntent, 'real')
        this.ensureSessionIntegrity()
        this.assertOrderSubmissionUnlocked(dispatchIntent, record.source)
        this.assertAccountStillVerified(dispatchIntent)
        if (dispatchedSessionVersion !== this.connectionSessionVersion ||
            this.getNormalizedEndpoint(dispatchIntent.provider) !== dispatchedEndpoint ||
            this.nowProvider().getTime() >= Date.parse(record.expiresAt)) {
          throw new BrokerLiveError('APPROVAL_EXPIRED', 'Please review the order again.')
        }
        if (!record.originalOrder || JSON.stringify(latest) !== JSON.stringify(record.originalOrder)) {
          throw new BrokerLiveError('VALIDATION_ERROR', getAppLocale() === 'zh-CN'
            ? '委托在确认期间有变化，请刷新后重新核对。'
            : 'This order changed during review. Refresh and check it again.')
        }
      }
      if (dispatchIntent.provider === 'ibkr') {
        this.assertIbkrTransportMatches(dispatchedEndpoint)
      }
      // Persist durable pre-send safety marker BEFORE sending any live HTTP mutation; refuse to send if write fails!
      lockEpochAtSend = this.lockMutationEpoch
      inFlightMarkerId = this.persistPreSendInFlightMarker({
        provider: dispatchIntent.provider,
        accountId: dispatchIntent.accountId,
        symbol: dispatchIntent.symbol,
        side: dispatchIntent.side,
        action: dispatchIntent.action,
        brokerOrderId: dispatchIntent.orderId ?? null,
        approvalId: record.approvalId
      })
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

      // Re-verify sessionVersion, normalizedEndpoint, AND external lock changes after async HTTP returns!
      // NEVER create a new PendingIbkrReplyChallenge or stamp a newer sessionVersion if state changed in-flight!
      brokerResponseReceived = true
      this.ensureSessionIntegrity()
      const sessionChangedInFlight =
        this.connectionSessionVersion !== dispatchedSessionVersion ||
        this.getNormalizedEndpoint(dispatchIntent.provider) !== dispatchedEndpoint ||
        !this.verifiedTradableAccountsByProvider.get(dispatchIntent.provider)?.has(dispatchIntent.accountId) ||
        this.lockMutationEpoch !== lockEpochAtSend
      if (sessionChangedInFlight) {
        this.pauseAfterUnknownWrite({
          provider: record.intent.provider,
          accountId: record.intent.accountId,
          symbol: record.intent.symbol,
          side: record.intent.side,
          action: record.intent.action,
          brokerOrderId: receipt.orderId || record.intent.orderId || null,
          reason: 'session_changed_in_flight',
          approvalId: record.approvalId,
          replaceCheckId: inFlightMarkerId
        })
        inFlightMarkerId = null
        this.appendAudit({
          eventType: 'policy_blocked',
          source: record.source,
          mode: 'real',
          provider: record.intent.provider,
          accountId: record.intent.accountId,
          symbol: record.intent.symbol,
          action: record.intent.action,
          approvalId: record.approvalId,
          digest: record.digest,
          brokerOrderId: receipt.orderId || null,
          outcome: 'blocked',
          summary: 'In-flight broker session/endpoint/lock changed before response arrived (reconcile required)'
        })
        return {
          approvalId: record.approvalId,
          status: 'unverified_reconcile_required',
          mode: 'real',
          provider: record.intent.provider,
          accountId: record.intent.accountId,
          action: record.intent.action,
          symbol: record.intent.symbol,
          brokerOrderId: receipt.orderId || null,
          brokerStatus: 'SESSION_CHANGED_IN_FLIGHT',
          digest: record.digest,
          resolvedAt,
          message:
            'Broker session, gateway endpoint, or read-only lock changed while the order request was in flight; reply confirmation was aborted and working orders must be reconciled.',
          demoSimulated: false
        }
      }

      if (receipt.status === 'CONFIRMATION_REQUIRED') {
        const replyId = receipt.replyId?.trim() ?? ''
        if (!replyId) {
          const mid = inFlightMarkerId
          inFlightMarkerId = null
          return this.unknownWriteReceipt(record, record.source, mid)
        }
        if (inFlightMarkerId) {
          const mid = inFlightMarkerId
          inFlightMarkerId = null
          const cleared = this.tryClearPreSendMarkerAfterAcceptedReceipt(mid, lockEpochAtSend, {
            provider: record.intent.provider,
            accountId: record.intent.accountId,
            symbol: record.intent.symbol,
            side: record.intent.side,
            action: record.intent.action,
            brokerOrderId: receipt.orderId || record.intent.orderId || null,
            approvalId: record.approvalId
          })
          if (!cleared) {
            return {
              approvalId: record.approvalId,
              status: 'unverified_reconcile_required',
              mode: 'real',
              provider: record.intent.provider,
              accountId: record.intent.accountId,
              action: record.intent.action,
              symbol: record.intent.symbol,
              brokerOrderId: receipt.orderId || null,
              brokerStatus: receipt.status,
              digest: record.digest,
              resolvedAt,
              message:
                'Broker returned a confirmation challenge, but local safety marker cleanup could not be saved; read-only protection remains active until verified.',
              demoSimulated: false
            }
          }
        }
        const replyMessages =
          receipt.replyMessages && receipt.replyMessages.length > 0
            ? receipt.replyMessages
            : [receipt.replyMessage || receipt.message]
        const challengeNowMs = this.nowProvider().getTime()
        const replyNonce = crypto.randomBytes(32).toString('hex')
        const challenge: PendingIbkrReplyChallenge = {
          approvalId: record.approvalId,
          replyId,
          nonce: replyNonce,
          digest: record.digest,
          accountId: record.intent.accountId,
          sessionVersion: dispatchedSessionVersion,
          normalizedEndpoint: dispatchedEndpoint,
          replyMessages,
          intent: record.intent,
          preview: record.preview,
          createdAt: new Date(challengeNowMs).toISOString(),
          expiresAt: new Date(challengeNowMs + this.approvalTtlMs).toISOString(),
          ttlSeconds: Math.round(this.approvalTtlMs / 1000),
          stepNumber: 1
        }
        const replyKey = `${record.approvalId}:${replyId}`
        this.pendingIbkrReplies.set(replyKey, {
          challenge,
          digestPayload,
          frozenCanonicalOrder: dispatchIntent,
          source: record.source,
          expiresAtMs: challengeNowMs + this.approvalTtlMs
        })
        this.emitPendingIbkrRepliesUpdated()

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
          summary: `IBKR requires explicit user reply confirmation for ${record.intent.action} (step=1)`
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
          replyId,
          replyMessage: receipt.replyMessage ?? receipt.message,
          replyMessages
        }
      }

      if (
        receipt.status === 'UNVERIFIED_RECONCILE_REQUIRED' ||
        receipt.status === 'UNKNOWN'
      ) {
        this.pauseAfterUnknownWrite({
          provider: record.intent.provider,
          accountId: record.intent.accountId,
          symbol: record.intent.symbol,
          side: record.intent.side,
          action: record.intent.action,
          brokerOrderId: receipt.orderId || record.intent.orderId || null,
          reason: receipt.status,
          approvalId: record.approvalId,
          replaceCheckId: inFlightMarkerId
        })
        inFlightMarkerId = null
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
          brokerOrderId: receipt.orderId || null,
          outcome: 'pending',
          summary: `Submitted ${record.intent.action} via ${record.intent.provider} (status=${receipt.status})`
        })
        return {
          approvalId: record.approvalId,
          status: 'unverified_reconcile_required',
          mode: 'real',
          provider: record.intent.provider,
          accountId: record.intent.accountId,
          action: record.intent.action,
          symbol: record.intent.symbol,
          brokerOrderId: receipt.orderId || null,
          brokerStatus: receipt.status,
          digest: record.digest,
          resolvedAt,
          message: receipt.message,
          demoSimulated: false
        }
      }

      if (
        dispatchIntent.action === 'CANCEL' &&
        (receipt.status === 'CANCEL_REQUESTED' || receipt.status === 'PENDING_CANCEL')
      ) {
        let cleanupFailed = false
        if (inFlightMarkerId) {
          const mid = inFlightMarkerId
          inFlightMarkerId = null
          cleanupFailed = !this.tryClearPreSendMarkerAfterAcceptedReceipt(mid, lockEpochAtSend, {
            provider: record.intent.provider,
            accountId: record.intent.accountId,
            symbol: record.intent.symbol,
            side: record.intent.side,
            action: record.intent.action,
            brokerOrderId: receipt.orderId || record.intent.orderId || null,
            approvalId: record.approvalId
          })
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
          outcome: 'pending',
          summary: `Cancel request submitted via ${record.intent.provider} (status=${receipt.status})`
        })
        return {
          approvalId: record.approvalId,
          status: cleanupFailed ? 'unverified_reconcile_required' : 'approved_cancel_requested',
          mode: 'real',
          provider: record.intent.provider,
          accountId: record.intent.accountId,
          action: record.intent.action,
          symbol: record.intent.symbol,
          brokerOrderId: receipt.orderId,
          brokerStatus: receipt.status,
          digest: record.digest,
          resolvedAt,
          message: cleanupFailed
            ? 'Broker accepted the cancel request, but local safety marker cleanup failed; read-only protection remains active until verified.'
            : receipt.message,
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
        summary: `Submitted ${record.intent.action} via ${record.intent.provider} (status=${receipt.status})`
      })

      let markerCleanupFailed = false
      if (inFlightMarkerId) {
        const mid = inFlightMarkerId
        inFlightMarkerId = null
        markerCleanupFailed = !this.tryClearPreSendMarkerAfterAcceptedReceipt(mid, lockEpochAtSend, {
          provider: record.intent.provider,
          accountId: record.intent.accountId,
          symbol: record.intent.symbol,
          side: record.intent.side,
          action: record.intent.action,
          brokerOrderId: receipt.orderId || record.intent.orderId || null,
          approvalId: record.approvalId
        })
      }

      return {
        approvalId: record.approvalId,
        status: markerCleanupFailed ? 'unverified_reconcile_required' : 'approved_executed',
        mode: 'real',
        provider: record.intent.provider,
        accountId: record.intent.accountId,
        action: record.intent.action,
        symbol: record.intent.symbol,
        brokerOrderId: receipt.orderId,
        brokerStatus: receipt.status,
        digest: record.digest,
        resolvedAt,
        message: markerCleanupFailed
          ? 'Broker accepted the order, but local safety marker cleanup failed; read-only protection remains active until verified.'
          : receipt.message,
        demoSimulated: false
      }
    } catch (err) {
      if (err instanceof BrokerWriteUnknownError) {
        const mid = inFlightMarkerId
        inFlightMarkerId = null
        return this.unknownWriteReceipt(record, record.source, mid)
      }
      if (
        !brokerResponseReceived &&
        inFlightMarkerId &&
        (err instanceof BrokerLiveError ||
          err instanceof IbkrClientPortalError ||
          err instanceof SchwabFullTraderError)
      ) {
        try {
          this.clearPreSendInFlightMarker(inFlightMarkerId, lockEpochAtSend)
        } catch {
          // Keep safety marker on disk if clearing fails
        }
        inFlightMarkerId = null
      }
      const errorCode =
        err instanceof BrokerLiveError ||
        err instanceof IbkrClientPortalError ||
        err instanceof SchwabFullTraderError
          ? err.code
          : 'BROKER_API_ERROR'
      // NEVER interpolate raw broker error bodies into persisted audit JSONL (prevents secret/canary leak)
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
        summary: `Live dispatch failed for ${record.intent.action} (code=${errorCode})`
      })
      if (err instanceof IbkrClientPortalError || err instanceof SchwabFullTraderError) {
        throw new BrokerLiveError(err.code, err.message, err)
      }
      if (err instanceof BrokerLiveError) throw err
      throw new BrokerLiveError('BROKER_API_ERROR', err instanceof Error ? err.message : String(err), err)
    } finally {
      if (inFlightMarkerId) {
        this.activePreSendMarkerIds.delete(inFlightMarkerId)
        if (this.activePreSendMarkerIds.size === 0) {
          this.activePreSendLockEpoch = null
        }
      }
      this.writesInFlight.delete(key)
    }
  }

  // -------------------------------------------------------------------------
  // Stateful IBKR Order Reply Challenge Lifecycle (Item 5)
  // -------------------------------------------------------------------------

  public listPendingIbkrReplies(): PendingIbkrReplyChallenge[] {
    this.ensureSessionIntegrity()
    this.pruneExpiredIbkrReplies()
    return Array.from(this.pendingIbkrReplies.values())
      .map((entry) => entry.challenge)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  }

  public async resolveIbkrOrderReply(
    input: ResolveIbkrOrderReplyInput
  ): Promise<BrokerLiveExecutionReceipt> {
    this.ensureSessionIntegrity()
    this.pruneExpiredIbkrReplies()

    const approvalId = (input.approvalId ?? '').trim()
    const replyId = (input.replyId ?? '').trim()
    const nonce = (input.nonce ?? '').trim()
    const key = `${approvalId}:${replyId}`
    const entry = this.pendingIbkrReplies.get(key)
    const nowMs = this.nowProvider().getTime()
    const resolvedAt = new Date(nowMs).toISOString()

    if (!entry) {
      if (this.consumedIbkrReplyKeys.has(key)) {
        throw new BrokerLiveError(
          'APPROVAL_ALREADY_USED',
          `IBKR reply challenge "${replyId}" has already been resolved, expired, or revoked`
        )
      }
      throw new BrokerLiveError(
        'APPROVAL_NOT_FOUND',
        `Unlinked or unknown IBKR reply challenge "${replyId}" for approval "${approvalId}"`
      )
    }

    if (nowMs >= entry.expiresAtMs) {
      this.pendingIbkrReplies.delete(key)
      this.rememberConsumedIbkrReply(key)
      this.emitPendingIbkrRepliesUpdated()
      throw new BrokerLiveError(
        'APPROVAL_EXPIRED',
        `IBKR reply challenge "${replyId}" expired after ${entry.challenge.ttlSeconds}s TTL`
      )
    }

    if (
      entry.challenge.sessionVersion !== this.connectionSessionVersion ||
      entry.challenge.normalizedEndpoint !== this.getNormalizedEndpoint('ibkr')
    ) {
      this.pendingIbkrReplies.delete(key)
      this.rememberConsumedIbkrReply(key)
      this.emitPendingIbkrRepliesUpdated()
      throw new BrokerLiveError(
        'APPROVAL_EXPIRED',
        'IBKR reply challenge was invalidated because the broker session or endpoint changed'
      )
    }

    if (!nonce || !constantTimeHexEqual(nonce, entry.challenge.nonce)) {
      throw new BrokerLiveError(
        'APPROVAL_NONCE_MISMATCH',
        'IBKR reply challenge nonce verification failed'
      )
    }

    const recomputedDigest = computeTradeApprovalDigest(entry.digestPayload)
    if (!constantTimeHexEqual(recomputedDigest, entry.challenge.digest)) {
      this.pendingIbkrReplies.delete(key)
      this.rememberConsumedIbkrReply(key)
      this.emitPendingIbkrRepliesUpdated()
      throw new BrokerLiveError(
        'APPROVAL_DIGEST_MISMATCH',
        'Bound canonical order digest integrity check failed for IBKR reply challenge'
      )
    }

    const frozen = entry.frozenCanonicalOrder

    if (input.decision === 'decline') {
      this.pendingIbkrReplies.delete(key)
      this.rememberConsumedIbkrReply(key)
      this.emitPendingIbkrRepliesUpdated()
      this.appendAudit({
        eventType: 'approval_rejected',
        source: entry.source,
        mode: 'real',
        provider: 'ibkr',
        accountId: frozen.accountId,
        symbol: frozen.symbol,
        action: frozen.action,
        approvalId: entry.challenge.approvalId,
        digest: entry.challenge.digest,
        brokerOrderId: frozen.orderId ?? null,
        outcome: 'rejected',
        summary: `Human declined IBKR reply challenge for ${frozen.action} (step=${entry.challenge.stepNumber})`
      })
      return {
        approvalId: entry.challenge.approvalId,
        status: 'declined',
        mode: 'real',
        provider: 'ibkr',
        accountId: frozen.accountId,
        action: frozen.action,
        symbol: frozen.symbol,
        brokerOrderId: null,
        brokerStatus: 'DECLINED_BY_USER',
        digest: entry.challenge.digest,
        resolvedAt,
        message: 'IBKR order confirmation challenge declined by user; no reply was sent.',
        demoSimulated: false
      }
    }

    if (input.decision !== 'confirm' || input.humanConfirmedCheckbox !== true) {
      throw new BrokerLiveError(
        'HUMAN_CONFIRMATION_REQUIRED',
        'Mandatory human confirmation checkbox must be checked before confirming an IBKR order reply warning'
      )
    }
    this.assertOrderSubmissionUnlocked(frozen, 'ui')
    this.assertTradeVerificationScopesEnabled(frozen)

    const frozenSessionVersion = entry.challenge.sessionVersion
    const frozenEndpoint = entry.challenge.normalizedEndpoint

    // Atomically consume current reply challenge BEFORE sending POST /iserver/reply/{replyId}
    this.pendingIbkrReplies.delete(key)
    this.rememberConsumedIbkrReply(key)
    const dispatchKey = orderKey(frozen)
    this.writesInFlight.add(dispatchKey)
    this.emitPendingIbkrRepliesUpdated()

    let replyInFlightMarkerId: string | null = null
    let replyLockEpochAtSend = this.lockMutationEpoch
    let replyResponseReceived = false
    try {
      this.assertIbkrTransportMatches(frozenEndpoint)
      this.assertAccountStillVerified(frozen)
      replyLockEpochAtSend = this.lockMutationEpoch
      replyInFlightMarkerId = this.persistPreSendInFlightMarker({
        provider: 'ibkr',
        accountId: frozen.accountId,
        symbol: frozen.symbol,
        side: frozen.side,
        action: frozen.action,
        brokerOrderId: frozen.orderId ?? null,
        approvalId: entry.challenge.approvalId
      })
      const receipt = await this.ibkrClient.confirmOrderReply(entry.challenge.replyId)
      replyResponseReceived = true

      // Re-verify sessionVersion, normalizedEndpoint, AND external lock changes after async HTTP returns!
      this.ensureSessionIntegrity()
      const sessionChangedInFlight =
        this.connectionSessionVersion !== frozenSessionVersion ||
        this.getNormalizedEndpoint('ibkr') !== frozenEndpoint ||
        !this.verifiedTradableAccountsByProvider.get('ibkr')?.has(frozen.accountId) ||
        this.lockMutationEpoch !== replyLockEpochAtSend
      if (sessionChangedInFlight) {
        this.pauseAfterUnknownWrite({
          provider: 'ibkr',
          accountId: frozen.accountId,
          symbol: frozen.symbol,
          side: frozen.side,
          action: frozen.action,
          brokerOrderId: receipt.orderId || frozen.orderId || null,
          reason: 'ibkr_reply_session_changed',
          approvalId: entry.challenge.approvalId,
          replaceCheckId: replyInFlightMarkerId
        })
        replyInFlightMarkerId = null
        this.appendAudit({
          eventType: 'policy_blocked',
          source: entry.source,
          mode: 'real',
          provider: 'ibkr',
          accountId: frozen.accountId,
          symbol: frozen.symbol,
          action: frozen.action,
          approvalId: entry.challenge.approvalId,
          digest: entry.challenge.digest,
          brokerOrderId: receipt.orderId || null,
          outcome: 'blocked',
          summary: 'In-flight IBKR reply session/endpoint/lock changed before response arrived (reconcile required)'
        })
        return {
          approvalId: entry.challenge.approvalId,
          status: 'unverified_reconcile_required',
          mode: 'real',
          provider: 'ibkr',
          accountId: frozen.accountId,
          action: frozen.action,
          symbol: frozen.symbol,
          brokerOrderId: receipt.orderId || null,
          brokerStatus: 'SESSION_CHANGED_IN_FLIGHT',
          digest: entry.challenge.digest,
          resolvedAt,
          message:
            'Broker session, gateway endpoint, or read-only lock changed while IBKR reply confirmation was in flight; chained confirmation aborted and working orders must be reconciled.',
          demoSimulated: false
        }
      }

      if (receipt.status === 'UNVERIFIED_RECONCILE_REQUIRED' || receipt.status === 'UNKNOWN') {
        this.pauseAfterUnknownWrite({
          provider: 'ibkr',
          accountId: frozen.accountId,
          symbol: frozen.symbol,
          side: frozen.side,
          action: frozen.action,
          brokerOrderId: receipt.orderId || frozen.orderId || null,
          reason: receipt.status,
          approvalId: entry.challenge.approvalId,
          replaceCheckId: replyInFlightMarkerId
        })
        replyInFlightMarkerId = null
        this.appendAudit({
          eventType: 'order_executed',
          source: entry.source,
          mode: 'real',
          provider: 'ibkr',
          accountId: frozen.accountId,
          symbol: frozen.symbol,
          action: frozen.action,
          approvalId: entry.challenge.approvalId,
          digest: entry.challenge.digest,
          brokerOrderId: receipt.orderId || null,
          outcome: 'pending',
          summary: `IBKR reply returned unverified status for ${frozen.action} (status=${receipt.status})`
        })
        return {
          approvalId: entry.challenge.approvalId,
          status: 'unverified_reconcile_required',
          mode: 'real',
          provider: 'ibkr',
          accountId: frozen.accountId,
          action: frozen.action,
          symbol: frozen.symbol,
          brokerOrderId: receipt.orderId || null,
          brokerStatus: receipt.status,
          digest: entry.challenge.digest,
          resolvedAt,
          message: receipt.message,
          demoSimulated: false
        }
      }

      if (receipt.status === 'CONFIRMATION_REQUIRED') {
        const nextReplyId = receipt.replyId?.trim() ?? ''
        if (!nextReplyId) {
          const mid = replyInFlightMarkerId
          replyInFlightMarkerId = null
          return this.unknownWriteReceipt(entry.challenge, entry.source, mid)
        }
        const nextMessages =
          receipt.replyMessages && receipt.replyMessages.length > 0
            ? receipt.replyMessages
            : [receipt.replyMessage || receipt.message]
        const nextNowMs = this.nowProvider().getTime()
        const nextStep = entry.challenge.stepNumber + 1
        // Chained IBKR replies MUST preserve the original frozen sessionVersion & normalizedEndpoint!
        const nextChallenge: PendingIbkrReplyChallenge = {
          approvalId: entry.challenge.approvalId,
          replyId: nextReplyId,
          nonce: crypto.randomBytes(32).toString('hex'),
          digest: entry.challenge.digest,
          accountId: frozen.accountId,
          sessionVersion: frozenSessionVersion,
          normalizedEndpoint: frozenEndpoint,
          replyMessages: nextMessages,
          intent: entry.challenge.intent,
          preview: entry.challenge.preview,
          createdAt: new Date(nextNowMs).toISOString(),
          expiresAt: new Date(nextNowMs + this.approvalTtlMs).toISOString(),
          ttlSeconds: Math.round(this.approvalTtlMs / 1000),
          stepNumber: nextStep
        }
        const nextKey = `${entry.challenge.approvalId}:${nextReplyId}`
        if (this.consumedIbkrReplyKeys.has(nextKey)) {
          const mid = replyInFlightMarkerId
          replyInFlightMarkerId = null
          return this.unknownWriteReceipt(entry.challenge, entry.source, mid)
        }
        if (replyInFlightMarkerId) {
          const mid = replyInFlightMarkerId
          replyInFlightMarkerId = null
          const cleared = this.tryClearPreSendMarkerAfterAcceptedReceipt(mid, replyLockEpochAtSend, {
            provider: 'ibkr',
            accountId: frozen.accountId,
            symbol: frozen.symbol,
            side: frozen.side,
            action: frozen.action,
            brokerOrderId: receipt.orderId || frozen.orderId || null,
            approvalId: entry.challenge.approvalId
          })
          if (!cleared) {
            return {
              approvalId: entry.challenge.approvalId,
              status: 'unverified_reconcile_required',
              mode: 'real',
              provider: 'ibkr',
              accountId: frozen.accountId,
              action: frozen.action,
              symbol: frozen.symbol,
              brokerOrderId: receipt.orderId || null,
              brokerStatus: receipt.status,
              digest: entry.challenge.digest,
              resolvedAt,
              message:
                'IBKR returned a follow-up confirmation challenge, but local safety marker cleanup failed; read-only protection remains active until verified.',
              demoSimulated: false
            }
          }
        }
        this.pendingIbkrReplies.set(nextKey, {
          challenge: nextChallenge,
          digestPayload: entry.digestPayload,
          frozenCanonicalOrder: frozen,
          source: entry.source,
          expiresAtMs: nextNowMs + this.approvalTtlMs
        })
        this.emitPendingIbkrRepliesUpdated()

        this.appendAudit({
          eventType: 'approval_requested',
          source: entry.source,
          mode: 'real',
          provider: 'ibkr',
          accountId: frozen.accountId,
          symbol: frozen.symbol,
          action: frozen.action,
          approvalId: entry.challenge.approvalId,
          digest: entry.challenge.digest,
          brokerOrderId: null,
          outcome: 'pending',
          summary: `IBKR requires additional explicit confirmation for ${frozen.action} (step=${nextStep})`
        })
        return {
          approvalId: entry.challenge.approvalId,
          status: 'confirmation_required',
          mode: 'real',
          provider: 'ibkr',
          accountId: frozen.accountId,
          action: frozen.action,
          symbol: frozen.symbol,
          brokerOrderId: null,
          brokerStatus: 'CONFIRMATION_REQUIRED',
          digest: entry.challenge.digest,
          resolvedAt,
          message: receipt.message,
          demoSimulated: false,
          replyId: nextReplyId,
          replyMessage: receipt.replyMessage ?? receipt.message,
          replyMessages: nextMessages
        }
      }

      this.appendAudit({
        eventType: 'order_executed',
        source: entry.source,
        mode: 'real',
        provider: 'ibkr',
        accountId: frozen.accountId,
        symbol: frozen.symbol,
        action: frozen.action,
        approvalId: entry.challenge.approvalId,
        digest: entry.challenge.digest,
        brokerOrderId: receipt.orderId || null,
        outcome: 'ok',
        summary: `Confirmed IBKR reply for ${frozen.action} (status=${receipt.status})`
      })
      let replyCleanupFailed = false
      if (replyInFlightMarkerId) {
        const mid = replyInFlightMarkerId
        replyInFlightMarkerId = null
        replyCleanupFailed = !this.tryClearPreSendMarkerAfterAcceptedReceipt(
          mid,
          replyLockEpochAtSend,
          {
            provider: 'ibkr',
            accountId: frozen.accountId,
            symbol: frozen.symbol,
            side: frozen.side,
            action: frozen.action,
            brokerOrderId: receipt.orderId || frozen.orderId || null,
            approvalId: entry.challenge.approvalId
          }
        )
      }
      return {
        approvalId: entry.challenge.approvalId,
        status: replyCleanupFailed ? 'unverified_reconcile_required' : 'approved_executed',
        mode: 'real',
        provider: 'ibkr',
        accountId: frozen.accountId,
        action: frozen.action,
        symbol: frozen.symbol,
        brokerOrderId: receipt.orderId || null,
        brokerStatus: receipt.status,
        digest: entry.challenge.digest,
        resolvedAt,
        message: replyCleanupFailed
          ? 'Broker accepted the confirmed IBKR reply, but local safety marker cleanup failed; read-only protection remains active until verified.'
          : receipt.message,
        demoSimulated: false
      }
    } catch (err) {
      if (err instanceof BrokerWriteUnknownError) {
        const mid = replyInFlightMarkerId
        replyInFlightMarkerId = null
        return this.unknownWriteReceipt(entry.challenge, entry.source, mid)
      }
      if (
        !replyResponseReceived &&
        replyInFlightMarkerId &&
        (err instanceof BrokerLiveError || err instanceof IbkrClientPortalError)
      ) {
        try {
          this.clearPreSendInFlightMarker(replyInFlightMarkerId, replyLockEpochAtSend)
        } catch {
          // Keep safety marker on disk if clearing fails
        }
        replyInFlightMarkerId = null
      }
      const errorCode =
        err instanceof BrokerLiveError || err instanceof IbkrClientPortalError
          ? err.code
          : 'BROKER_API_ERROR'
      this.appendAudit({
        eventType: 'order_failed',
        source: entry.source,
        mode: 'real',
        provider: 'ibkr',
        accountId: frozen.accountId,
        symbol: frozen.symbol,
        action: frozen.action,
        approvalId: entry.challenge.approvalId,
        digest: entry.challenge.digest,
        brokerOrderId: frozen.orderId ?? null,
        outcome: 'error',
        summary: `IBKR reply confirmation failed for ${frozen.action} (code=${errorCode})`
      })
      if (err instanceof IbkrClientPortalError) {
        throw new BrokerLiveError(err.code, err.message, err)
      }
      if (err instanceof BrokerLiveError) throw err
      throw new BrokerLiveError('BROKER_API_ERROR', err instanceof Error ? err.message : String(err), err)
    } finally {
      if (replyInFlightMarkerId) {
        this.activePreSendMarkerIds.delete(replyInFlightMarkerId)
        if (this.activePreSendMarkerIds.size === 0) {
          this.activePreSendLockEpoch = null
        }
      }
      this.writesInFlight.delete(dispatchKey)
    }
  }

  /**
   * Legacy helper retained strictly as a thin delegator to the stateful `resolveIbkrOrderReply`
   * lifecycle — rejects unlinked/unknown replyIds outright so no unlinked bypass exists.
   */
  public async confirmIbkrOrderReply(input: {
    approvalId?: string
    replyId: string
    nonce?: string
    accountId?: string | null
    symbol?: string | null
    humanConfirmedCheckbox: boolean
  }): Promise<BrokerLiveExecutionReceipt> {
    const replyId = (input.replyId ?? '').trim()
    const matched = Array.from(this.pendingIbkrReplies.values()).find(
      (entry) =>
        entry.challenge.replyId === replyId &&
        (!input.approvalId || entry.challenge.approvalId === input.approvalId)
    )
    if (!matched) {
      throw new BrokerLiveError(
        'APPROVAL_NOT_FOUND',
        `Unlinked or expired IBKR reply challenge "${replyId}" cannot be confirmed`
      )
    }
    return this.resolveIbkrOrderReply({
      approvalId: matched.challenge.approvalId,
      replyId: matched.challenge.replyId,
      nonce: input.nonce ?? matched.challenge.nonce,
      decision: 'confirm',
      humanConfirmedCheckbox: input.humanConfirmedCheckbox
    })
  }
}

export function createBrokerLiveHubService(
  options: BrokerLiveHubServiceOptions
): BrokerLiveHubService {
  return new BrokerLiveHubService(options)
}
