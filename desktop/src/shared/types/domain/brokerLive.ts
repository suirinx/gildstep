// v1.9.1 Dual-Broker Live API (IBKR Dual-Channel Flex + Client Portal Gateway & Charles Schwab Trader/Market Data),
// Live Portfolio Analytics, Cross-Broker Overlap, Options DTE Risk & Plan A Mandatory 2-Step Trade Approval types.

import type { AssetClass, CurrencyCode, Market } from './core'

export const BROKER_LIVE_PROVIDER_IDS = ['ibkr', 'schwab'] as const

export type BrokerLiveProviderId = (typeof BROKER_LIVE_PROVIDER_IDS)[number]

export const IBKR_GATEWAY_AUTH_STATES = [
  'disconnected',
  'unauthenticated',
  'authenticated',
  'error'
] as const

export type IbkrGatewayAuthState = (typeof IBKR_GATEWAY_AUTH_STATES)[number]

export const DEFAULT_IBKR_GATEWAY_BASE_URL = 'https://127.0.0.1:5000' as const
export const BROKER_TRADE_APPROVAL_TTL_SECONDS = 90 as const

export interface IbkrClientPortalConfig {
  enabled: boolean
  baseUrl: string
  allowSelfSignedLoopbackTls: boolean
  defaultAccountId: string | null
  lastConnectedAt: string | null
  lastTickleAt: string | null
  lastAuthState: IbkrGatewayAuthState
  lastError: string | null
}

export interface UpdateIbkrGatewayConfigInput {
  enabled?: boolean
  baseUrl?: string
  allowSelfSignedLoopbackTls?: boolean
  defaultAccountId?: string | null
}

export interface IbkrGatewayTestResult {
  reachable: boolean
  authenticated: boolean
  competing: boolean
  connected: boolean
  baseUrl: string
  serverName: string | null
  serverVersion: string | null
  accounts: string[]
  checkedAt: string
  latencyMs: number
  message: string
}

export interface IbkrGatewayTickleResult {
  ok: boolean
  sessionIdPresent: boolean
  authenticated: boolean
  connected: boolean
  competing: boolean
  tickledAt: string
  message: string
}

export interface BrokerLiveProviderChannelStatus {
  provider: BrokerLiveProviderId
  ibkrFlexConfigured?: boolean
  ibkrGatewayEnabled?: boolean
  ibkrGatewayBaseUrl?: string
  ibkrGatewayAuthState?: IbkrGatewayAuthState
  schwabOAuthConfigured?: boolean
  schwabTokenExpiresAt?: string | null
  schwabHasAccountHash?: boolean
  connected: boolean
  liveTradingCapable: boolean
  accountCount: number
  lastSyncedAt: string | null
  lastError: string | null
}

export interface BrokerPendingOrderCheck {
  id: string
  provider: BrokerLiveProviderId
  /** Strictly masked account suffix (e.g. `****1234`), never a full account number. */
  maskedAccountSuffix: string
  symbol: string
  side: BrokerLiveWorkingOrderSide
  action: BrokerTradeAction
  brokerOrderId: string | null
  timestamp: string
  reason: string
  /** Runtime-only flag indicating an active in-flight HTTP order mutation (never persisted to disk). */
  inFlight?: boolean
}

export interface BrokerLiveConfigSnapshot {
  mode: 'demo' | 'real'
  ibkrFlexConfigured: boolean
  ibkrFlexQueryId: string | null
  ibkrGateway: IbkrClientPortalConfig
  schwabConfigured: boolean
  schwabTokenExpiresAt: string | null
  schwabHasAccountHash: boolean
  planAEnforced: true
  /** Default Order Limit = 0 read-only lock; when true (default), all order mutations are hard-blocked. */
  readOnlyLock?: boolean
  /** Explicit opt-in Beta switch for real-money broker order placement & cancellation (default false). */
  liveTradingBetaEnabled?: boolean
  /** Minimal non-sensitive metadata for ambiguous/unconfirmed order responses awaiting broker verification. */
  pendingOrderChecks?: BrokerPendingOrderCheck[]
  approvalTtlSeconds: number
  providers: BrokerLiveProviderChannelStatus[]
}

// ---------------------------------------------------------------------------
// Live Accounts, Positions, Options, Orders, Quotes & Option Chain
// ---------------------------------------------------------------------------

export const BROKER_OPTIONS_DTE_BUCKET_IDS = ['0_7d', '8_30d', '31_90d', 'gt_90d'] as const

export type BrokerOptionsDteBucketId = (typeof BROKER_OPTIONS_DTE_BUCKET_IDS)[number]

export interface BrokerLiveAccountSummary {
  provider: BrokerLiveProviderId
  accountId: string
  accountAlias: string
  accountType: string
  currency: CurrencyCode
  netLiquidationMinor: number
  cashBalanceMinor: number
  buyingPowerMinor: number
  equityWithLoanMinor: number
  maintenanceMarginMinor: number
  initialMarginMinor: number
  excessLiquidityMinor: number
  unrealizedPnlMinor: number
  realizedPnlMinor: number
  marginUtilizationPct: number
  updatedAt: string
  /** Verified broker order-routing account hash (empty string when unverified / non-tradable). */
  accountHash?: string
  /** False when the account lacks a verified per-account routing hash. */
  tradable?: boolean
  /** Stable reason code when account is non-tradable (e.g. 'MISSING_ACCOUNT_HASH_MAPPING'). */
  reasonCode?: string | null
}

export interface BrokerLivePosition {
  id: string
  provider: BrokerLiveProviderId
  accountId: string
  symbol: string
  conid?: string | null
  name: string
  market: Market
  assetClass: AssetClass
  sector: string
  currency: CurrencyCode
  quantity: number
  quantityScaled: number
  avgCostPrice: number
  marketPrice: number
  marketValueMinor: number
  marketValueBaseMinor: number
  costBasisMinor: number
  costBasisBaseMinor: number
  unrealizedPnlMinor: number
  unrealizedPnlBaseMinor: number
  unrealizedPnlPct: number
  dayPnlMinor: number | null
  weightPct: number
  isOption: boolean
}

export interface BrokerLiveOptionPosition {
  id: string
  provider: BrokerLiveProviderId
  accountId: string
  brokerSymbol: string
  underlyingSymbol: string
  putCall: 'CALL' | 'PUT'
  side: 'LONG' | 'SHORT'
  strike: number
  strikeMinor: number
  expirationDate: string
  dteDays: number
  dteBucket: BrokerOptionsDteBucketId
  contracts: number
  currency: CurrencyCode
  marketPrice: number
  marketValueMinor: number
  marketValueBaseMinor: number
  costBasisMinor: number
  unrealizedPnlMinor: number
  unrealizedPnlBaseMinor: number
  delta: number | null
  gamma: number | null
  theta: number | null
  vega: number | null
  impliedVolatility: number | null
  strategyHint?: string
}

export const BROKER_LIVE_ORDER_SIDES = ['BUY', 'SELL'] as const
export type BrokerLiveOrderSide = (typeof BROKER_LIVE_ORDER_SIDES)[number]

export const BROKER_LIVE_ORDER_TYPES = ['MKT', 'LMT', 'STP', 'STP_LMT'] as const
export type BrokerLiveOrderType = (typeof BROKER_LIVE_ORDER_TYPES)[number]

export const BROKER_LIVE_ORDER_TIFS = ['DAY', 'GTC', 'IOC'] as const
export type BrokerLiveOrderTif = (typeof BROKER_LIVE_ORDER_TIFS)[number]

export const BROKER_LIVE_ORDER_STATUSES = [
  'WORKING',
  'PENDING_SUBMIT',
  'PENDING_CANCEL',
  'PENDING_REPLACE',
  'REPLACED',
  'PRESUBMITTED',
  'PARTIALLY_FILLED',
  'FILLED',
  'CANCELLED',
  'REJECTED',
  'UNKNOWN'
] as const
export type BrokerLiveOrderStatus = (typeof BROKER_LIVE_ORDER_STATUSES)[number]

export type BrokerLiveWorkingOrderSide = BrokerLiveOrderSide | 'UNKNOWN'

export interface BrokerLiveWorkingOrder {
  orderId: string
  provider: BrokerLiveProviderId
  accountId: string
  symbol: string
  conid?: string | null
  side: BrokerLiveWorkingOrderSide
  orderType: BrokerLiveOrderType
  tif: BrokerLiveOrderTif
  quantity: number
  filledQuantity: number
  remainingQuantity: number
  limitPrice: number | null
  stopPrice: number | null
  currency: CurrencyCode
  status: BrokerLiveOrderStatus
  submittedAt: string
  updatedAt: string
  description?: string
  /** False when the order is multi-leg, non-equity, or uses an unsupported instruction. */
  supportedForSingleLegEquity?: boolean
  /** Original broker order instruction (e.g. BUY_TO_OPEN) when present. */
  rawInstruction?: string | null
}

export interface BrokerLiveQuote {
  provider: BrokerLiveProviderId
  symbol: string
  conid?: string | null
  currency: CurrencyCode
  lastPrice: number | null
  bidPrice: number | null
  askPrice: number | null
  change: number | null
  changePct: number | null
  volume: number | null
  high: number | null
  low: number | null
  close: number | null
  quotedAt: string
  delayed?: boolean
  preMarketPrice?: number | null
  preMarketChangePct?: number | null
  afterHoursPrice?: number | null
  afterHoursChangePct?: number | null
  peRatio?: number | null
  divYield?: number | null
  week52High?: number | null
  week52Low?: number | null
  eps?: number | null
  marketCap?: number | null
  sessionLabel?: string | null
}

export interface BrokerOptionChainContract {
  contractSymbol: string
  underlyingSymbol: string
  putCall: 'CALL' | 'PUT'
  expirationDate: string
  dteDays: number
  strike: number
  bid: number | null
  ask: number | null
  last: number | null
  mark: number | null
  volume: number | null
  openInterest: number | null
  delta: number | null
  gamma: number | null
  theta: number | null
  vega: number | null
  impliedVolatility: number | null
  inTheMoney: boolean
}

export interface BrokerOptionChainSnapshot {
  provider: BrokerLiveProviderId
  underlyingSymbol: string
  underlyingPrice: number | null
  currency: CurrencyCode
  fetchedAt: string
  expirations: string[]
  calls: BrokerOptionChainContract[]
  puts: BrokerOptionChainContract[]
  mode: 'demo' | 'real'
}

// ---------------------------------------------------------------------------
// Dual-Broker Portfolio Analytics & Local Ledger Diff
// ---------------------------------------------------------------------------

export interface BrokerComparisonBarItem {
  provider: BrokerLiveProviderId
  label: string
  accountCount: number
  positionCount: number
  netLiquidationBaseMinor: number
  cashBalanceBaseMinor: number
  buyingPowerBaseMinor: number
  unrealizedPnlBaseMinor: number
  marginUtilizationPct: number
  sharePct: number
}

export interface BrokerBreakdownSlice {
  key: string
  label: string
  valueBaseMinor: number
  weightPct: number
  count: number
}

export interface BrokerPnlContributor {
  symbol: string
  name: string
  providers: BrokerLiveProviderId[]
  marketValueBaseMinor: number
  unrealizedPnlBaseMinor: number
  unrealizedPnlPct: number
  weightPct: number
}

export interface CrossBrokerOverlapItem {
  symbol: string
  name: string
  currency: CurrencyCode
  providers: BrokerLiveProviderId[]
  perBroker: Array<{
    provider: BrokerLiveProviderId
    accountId: string
    quantity: number
    marketValueBaseMinor: number
    unrealizedPnlBaseMinor: number
  }>
  mergedQuantity: number
  mergedMarketValueBaseMinor: number
  mergedUnrealizedPnlBaseMinor: number
  combinedWeightPct: number
  concentrationRisk: 'normal' | 'elevated' | 'high'
}

export interface BrokerOptionsDteBucketSummary {
  bucket: BrokerOptionsDteBucketId
  label: string
  contractCount: number
  positionCount: number
  netMarketValueBaseMinor: number
  grossNotionalBaseMinor: number
  netDelta: number
  netTheta: number
  avgIvPct: number | null
  riskLevel: 'low' | 'medium' | 'high'
}

export type BrokerLiveLedgerDiffStatus =
  | 'matched'
  | 'qty_diff'
  | 'missing_in_local'
  | 'missing_in_broker'

export interface BrokerLiveLedgerDiffItem {
  symbol: string
  name: string
  market: Market
  currency: CurrencyCode
  providers: BrokerLiveProviderId[]
  brokerQuantity: number
  localQuantity: number
  deltaQuantity: number
  brokerMarketValueBaseMinor: number
  localMarketValueBaseMinor: number
  status: BrokerLiveLedgerDiffStatus
}

export interface BrokerLivePortfolioAnalytics {
  baseCurrency: CurrencyCode
  combinedNetLiquidationBaseMinor: number
  combinedCashBaseMinor: number
  combinedBuyingPowerBaseMinor: number
  combinedMarginUsedBaseMinor: number
  combinedMarginUtilizationPct: number
  combinedUnrealizedPnlBaseMinor: number
  combinedRealizedPnlBaseMinor: number
  totalPositionCount: number
  totalOptionPositionCount: number
  crossBrokerOverlapCount: number
  byBroker: BrokerComparisonBarItem[]
  byCurrency: BrokerBreakdownSlice[]
  byAssetClass: BrokerBreakdownSlice[]
  bySector: BrokerBreakdownSlice[]
  topPnlContributors: BrokerPnlContributor[]
  topPnlGainers: BrokerPnlContributor[]
  topPnlLosers: BrokerPnlContributor[]
  overlaps: CrossBrokerOverlapItem[]
  optionsDteBuckets: BrokerOptionsDteBucketSummary[]
  ledgerDiff: BrokerLiveLedgerDiffItem[]
  ledgerDiffSummary: {
    matchedCount: number
    qtyDiffCount: number
    missingInLocalCount: number
    missingInBrokerCount: number
  }
  /** Currencies skipped from base-currency aggregation because no live FX rate was available (never 1:1). */
  missingFxCurrencies?: CurrencyCode[]
}

export interface BrokerLiveSnapshot {
  mode: 'demo' | 'real'
  fetchedAt: string
  baseCurrency: CurrencyCode
  fxRatesUsed: Record<string, number>
  providerStatuses: BrokerLiveProviderChannelStatus[]
  accounts: BrokerLiveAccountSummary[]
  positions: BrokerLivePosition[]
  optionPositions: BrokerLiveOptionPosition[]
  workingOrders: BrokerLiveWorkingOrder[]
  analytics: BrokerLivePortfolioAnalytics
  overlap: CrossBrokerOverlapItem[]
  optionsDte: BrokerOptionsDteBucketSummary[]
  ledgerDiff: BrokerLiveLedgerDiffItem[]
  warnings: string[]
}

// ---------------------------------------------------------------------------
// Order What-If Preview & Plan A Mandatory 2-Step Trade Approval Gate
// ---------------------------------------------------------------------------

export const BROKER_TRADE_ACTIONS = ['BUY', 'SELL', 'REPLACE', 'CANCEL'] as const

export type BrokerTradeAction = (typeof BROKER_TRADE_ACTIONS)[number]

export const BROKER_TRADE_SOURCES = ['ui', 'local_ai', 'mcp'] as const

export type BrokerTradeSource = (typeof BROKER_TRADE_SOURCES)[number]

export interface BrokerOrderIntentInput {
  provider: BrokerLiveProviderId
  accountId: string
  action: BrokerTradeAction
  orderId?: string | null
  symbol: string
  conid?: string | null
  side?: BrokerLiveOrderSide
  quantity?: number
  orderType?: BrokerLiveOrderType
  limitPrice?: number | null
  stopPrice?: number | null
  tif?: BrokerLiveOrderTif
  currency?: CurrencyCode
  reason?: string | null
}

export interface BrokerOrderWhatIfPreview {
  provider: BrokerLiveProviderId
  accountId: string
  action: BrokerTradeAction
  symbol: string
  side: BrokerLiveOrderSide
  quantity: number
  orderType: BrokerLiveOrderType
  limitPrice: number | null
  stopPrice: number | null
  tif: BrokerLiveOrderTif
  currency: CurrencyCode
  estimatedPrice: number
  estimatedAmountMinor: number
  /** Null when the broker What-If payload omits commission (never fabricated as $0 or $1). */
  estimatedCommissionMinor: number | null
  estimatedTotalCostMinor: number
  marginImpactMinor: number | null
  equityWithLoanChangeMinor: number | null
  buyingPowerAfterMinor: number | null
  currentPositionWeightPct: number | null
  postTradePositionWeightPct: number | null
  weightDeltaPct: number | null
  /** Explicit concentration assessment status so missing FX or valuation is never masked as 0%. */
  weightImpactStatus?: 'assessed' | 'unassessed'
  /** Machine-readable reason when weightImpactStatus === 'unassessed'. */
  weightImpactReasonCode?: 'MISSING_FX_RATE' | 'MISSING_PORTFOLIO_VALUATION' | null
  warnings: string[]
  /** Hard broker preview rejections that MUST block creating an approvable order ticket. */
  rejects?: string[]
  /** Frozen IBKR contract identity resolved during preview & reused on submit. */
  resolvedConid?: string | null
  resolvedExchange?: string | null
  resolvedCurrency?: CurrencyCode | null
  previewedAt: string
  mode: 'demo' | 'real'
  source: 'ibkr_whatif' | 'schwab_preview' | 'demo_simulated' | 'local_estimate'
}

export interface BrokerOriginalOrderSnapshot {
  orderId: string
  accountId: string
  symbol: string
  conid: string | null
  side: BrokerLiveOrderSide
  quantity: number
  remainingQuantity: number
  orderType: BrokerLiveOrderType
  limitPrice: number | null
  stopPrice: number | null
  tif: BrokerLiveOrderTif
  currency: CurrencyCode
  status: BrokerLiveOrderStatus
}

export interface BrokerTradeApprovalDigestPayload {
  provider: BrokerLiveProviderId
  accountId: string
  action: BrokerTradeAction
  orderId: string | null
  symbol: string
  conid?: string | null
  resolvedExchange?: string | null
  resolvedCurrency?: CurrencyCode | null
  currency?: CurrencyCode
  side: BrokerLiveOrderSide | null
  quantity: number | null
  orderType: BrokerLiveOrderType | null
  limitPrice: number | null
  stopPrice: number | null
  tif: BrokerLiveOrderTif | null
  sessionVersion?: number
}

/**
 * Full pending approval payload delivered ONLY to the trusted desktop Electron renderer
 * via IPC push event (`broker:tradeApprovalRequested`) & `listPendingTradeApprovals`.
 * NEVER exposed to MCP or external agents.
 */
export interface BrokerPendingTradeApproval {
  approvalId: string
  nonce: string
  digest: string
  status: 'pending'
  source: BrokerTradeSource
  mode: 'demo' | 'real'
  sessionVersion?: number
  normalizedEndpoint?: string
  intent: BrokerTradeApprovalDigestPayload & {
    conid?: string | null
    resolvedExchange?: string | null
    resolvedCurrency?: CurrencyCode | null
    currency: CurrencyCode
    reason?: string | null
  }
  /** Verified snapshot of the target working order for CANCEL / REPLACE diffs. */
  originalOrder?: BrokerOriginalOrderSnapshot | null
  preview: BrokerOrderWhatIfPreview
  requestedAt: string
  expiresAt: string
  ttlSeconds: number
}

/**
 * Sanitized receipt returned by `requestLiveTradeApproval` — intentionally omits `nonce`
 * so an external AI / MCP caller can NEVER self-approve its own live trade request.
 */
export interface RequestLiveTradeApprovalResult {
  status: 'pending_human_confirmation'
  approvalId: string
  digest: string
  source: BrokerTradeSource
  mode: 'demo' | 'real'
  sessionVersion?: number
  requestedAt: string
  expiresAt: string
  ttlSeconds: number
  intent: BrokerPendingTradeApproval['intent']
  originalOrder?: BrokerOriginalOrderSnapshot | null
  preview: BrokerOrderWhatIfPreview
  message: string
}

/**
 * Stateful IBKR Client Portal `/iserver/reply/{replyId}` confirmation challenge bound
 * strictly to the originating approval's frozen canonical order, account, session, and endpoint.
 */
export interface PendingIbkrReplyChallenge {
  approvalId: string
  replyId: string
  nonce: string
  digest: string
  accountId: string
  sessionVersion: number
  normalizedEndpoint: string
  replyMessages: string[]
  intent: BrokerPendingTradeApproval['intent']
  preview: BrokerOrderWhatIfPreview
  createdAt: string
  expiresAt: string
  ttlSeconds: number
  stepNumber: number
}

export interface ResolveIbkrOrderReplyInput {
  approvalId: string
  replyId: string
  nonce: string
  decision: 'confirm' | 'decline'
  humanConfirmedCheckbox: boolean
}

export interface ResolveLiveTradeApprovalInput {
  approvalId: string
  nonce: string
  decision: 'approve' | 'reject'
  humanConfirmedCheckbox: boolean
  expectedDigest?: string
  rejectReason?: string | null
}

export interface BrokerLiveExecutionReceipt {
  approvalId: string
  status:
    | 'approved_executed'
    | 'approved_cancel_requested'
    | 'approved_demo_simulated'
    | 'confirmation_required'
    | 'unverified_reconcile_required'
    | 'declined'
    | 'rejected'
    | 'failed'
  mode: 'demo' | 'real'
  provider: BrokerLiveProviderId
  accountId: string
  action: BrokerTradeAction
  symbol: string
  brokerOrderId: string | null
  brokerStatus: string | null
  digest: string
  resolvedAt: string
  message: string
  demoSimulated: boolean
  /** Explicit IBKR reply challenge ID requiring user confirmation via `resolveIbkrOrderReply`. */
  replyId?: string | null
  /** Explicit IBKR risk warning text associated with `replyId`. */
  replyMessage?: string | null
  /** Full list of IBKR risk warning messages associated with `replyId`. */
  replyMessages?: string[]
}

export type BrokerLiveAuditEventType =
  | 'config_updated'
  | 'gateway_test'
  | 'gateway_tickle'
  | 'snapshot_fetched'
  | 'whatif_preview'
  | 'approval_requested'
  | 'approval_rejected'
  | 'approval_expired'
  | 'order_executed'
  | 'order_demo_simulated'
  | 'order_failed'
  | 'policy_blocked'

export interface BrokerLiveAuditRecord {
  id: string
  timestamp: string
  eventType: BrokerLiveAuditEventType
  source: BrokerTradeSource | 'system'
  mode: 'demo' | 'real'
  provider: BrokerLiveProviderId | 'dual'
  accountId: string | null
  symbol: string | null
  action: BrokerTradeAction | null
  approvalId: string | null
  digest: string | null
  brokerOrderId: string | null
  outcome: 'ok' | 'pending' | 'rejected' | 'blocked' | 'error'
  summary: string
}

// ---------------------------------------------------------------------------
// Request / Query Input Contracts
// ---------------------------------------------------------------------------

export interface GetBrokerLiveSnapshotInput {
  providers?: BrokerLiveProviderId[]
  includeLocalLedgerDiff?: boolean
  forceRefresh?: boolean
}

export interface GetBrokerLiveQuotesInput {
  provider: BrokerLiveProviderId
  symbols: string[]
}

export interface GetBrokerOptionChainInput {
  provider: BrokerLiveProviderId
  symbol: string
  contractType?: 'ALL' | 'CALL' | 'PUT'
  strikeCount?: number
  fromDate?: string
  toDate?: string
}

export interface RequestLiveTradeApprovalInput {
  intent: BrokerOrderIntentInput
  source?: BrokerTradeSource
}

export interface ListBrokerLiveAuditInput {
  limit?: number
  provider?: BrokerLiveProviderId
}

export const BROKER_PRICE_HISTORY_INTERVALS = [
  '1m',
  '5m',
  '15m',
  '30m',
  '1d',
  '1w',
  '1mo'
] as const

export type BrokerPriceHistoryInterval = (typeof BROKER_PRICE_HISTORY_INTERVALS)[number]

export interface BrokerPriceHistoryBar {
  /** Unix epoch milliseconds for intraday or daily bar timestamp */
  timestampMs: number
  /** ISO date or ISO datetime label */
  time: string
  open: number
  high: number
  low: number
  close: number
  volume: number
}

export interface GetBrokerPriceHistoryInput {
  provider: BrokerLiveProviderId
  symbol: string
  interval: BrokerPriceHistoryInterval
  /** Optional lookback range hint (e.g. '1d', '5d', '1m', '3m', '1y', '5y') */
  range?: string
  includeExtendedHours?: boolean
}

export interface BrokerPriceHistoryResponse {
  provider: BrokerLiveProviderId
  symbol: string
  interval: BrokerPriceHistoryInterval
  currency: CurrencyCode
  bars: BrokerPriceHistoryBar[]
  fetchedAt: string
  mode: 'demo' | 'real'
  sourceNote?: string | null
}

export interface UpdateBrokerReadOnlyLockInput {
  readOnlyLock: boolean
  confirmPhrase?: string | null
  /** Explicit opt-in toggle for Beta broker live order submission & cancellation. */
  liveTradingBetaEnabled?: boolean
  /** Clears a single specific pending order check ID after the user confirms that order at their broker. */
  acknowledgePendingCheckId?: string | null
}

// ---------------------------------------------------------------------------
// User-Controllable Broker Readable API Data Scope Matrix (Schwab + IBKR)
// ---------------------------------------------------------------------------

export interface SchwabReadableScopes {
  accountsAndBalances: boolean
  positions: boolean
  orders: boolean
  transactions: boolean
  quotes: boolean
  priceHistory: boolean
  optionChains: boolean
  movers: boolean
  marketHours: boolean
  instrumentsAndFundamentals: boolean
}

export interface IbkrGatewayReadableScopes {
  accountsAndBalances: boolean
  positions: boolean
  orders: boolean
  executionsAndTrades: boolean
  quotes: boolean
  priceHistory: boolean
  contractInfo: boolean
  fyiNotifications: boolean
}

export interface IbkrFlexReadableScopes {
  openPositions: boolean
  trades: boolean
  cashTransactions: boolean
  corporateActions: boolean
  accountSummary: boolean
}

export interface BrokerReadableScopesConfig {
  schwab: SchwabReadableScopes
  ibkrGateway: IbkrGatewayReadableScopes
  ibkrFlex: IbkrFlexReadableScopes
  providerCapabilityNotes?: {
    schwabUnsupported: readonly string[]
  }
}

export const DEFAULT_BROKER_READABLE_SCOPES: BrokerReadableScopesConfig = {
  schwab: {
    accountsAndBalances: true,
    positions: true,
    orders: true,
    transactions: true,
    quotes: false,
    priceHistory: false,
    optionChains: true,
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
  },
  providerCapabilityNotes: {
    schwabUnsupported: ['news']
  }
}

export const BROKER_READABLE_SCOPES_PRESETS = ['all', 'reconcile_only', 'default'] as const
export type BrokerReadableScopesPreset = (typeof BROKER_READABLE_SCOPES_PRESETS)[number]

export interface UpdateBrokerReadableScopesInput {
  preset?: BrokerReadableScopesPreset
  schwab?: Partial<SchwabReadableScopes>
  ibkrGateway?: Partial<IbkrGatewayReadableScopes>
  ibkrFlex?: Partial<IbkrFlexReadableScopes>
}

export type BrokerReadableCapabilityStatus =
  | 'ok'
  | 'disabled_by_user'
  | 'not_configured'
  | 'unsupported'
  | 'error'

export const SCHWAB_MOVER_INDICES = ['$SPX', '$COMPX', '$DJI'] as const
export type SchwabMoverIndex = (typeof SCHWAB_MOVER_INDICES)[number]

export interface BrokerMoverItem {
  symbol: string
  description: string
  lastPrice: number | null
  changePct: number | null
  volume: number | null
  direction: 'up' | 'down' | 'unknown'
}

export interface BrokerMarketHoursItem {
  marketType: string
  product: string
  isOpen: boolean
  date: string | null
  sessionStart: string | null
  sessionEnd: string | null
}

export interface BrokerFundamentalItem {
  symbol: string
  description: string
  assetType: string
  peRatio: number | null
  eps: number | null
  marketCap: number | null
  dividendYield: number | null
  week52High: number | null
  week52Low: number | null
  beta: number | null
}

export interface BrokerExecutionTradeItem {
  executionId: string
  orderId: string | null
  accountId: string
  symbol: string
  side: BrokerLiveWorkingOrderSide
  quantity: number
  price: number
  commission: number | null
  currency: CurrencyCode
  executedAt: string
  exchange: string | null
}

export interface BrokerFyiNotificationItem {
  id: string
  title: string
  body: string
  category: string | null
  receivedAt: string | null
  unread: boolean
}

export interface BrokerReadableCapabilityResult<T> {
  status: BrokerReadableCapabilityStatus
  data: T
  message?: string | null
}

export interface FetchBrokerReadableFeedInput {
  provider: BrokerLiveProviderId
  symbol?: string
  moverIndex?: SchwabMoverIndex
}

export interface BrokerReadableFeedSnapshot {
  provider: BrokerLiveProviderId
  mode: 'demo' | 'real'
  fetchedAt: string
  scopes: BrokerReadableScopesConfig
  unsupportedCapabilities: string[]
  movers?: BrokerReadableCapabilityResult<BrokerMoverItem[]>
  marketHours?: BrokerReadableCapabilityResult<BrokerMarketHoursItem[]>
  fundamentals?: BrokerReadableCapabilityResult<BrokerFundamentalItem | null>
  executions?: BrokerReadableCapabilityResult<BrokerExecutionTradeItem[]>
  fyiNotifications?: BrokerReadableCapabilityResult<{
    unreadCount: number
    items: BrokerFyiNotificationItem[]
  }>
}
