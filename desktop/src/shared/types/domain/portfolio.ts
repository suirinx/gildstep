// Portfolio accounts, ledger, obligations, rebalance, analytics, attribution, tax, stress & behavior types.

import type {
  AccountTrackingMode,
  AccountType,
  AppSettings,
  AssetClass,
  CurrencyCode,
  DataHealthGrade,
  DisplayCurrencyCode,
  Market,
  PortfolioGroupScope,
  PortfolioScope,
  PriceUnit,
  ProfileId,
  QuoteMode,
  TrackingMode,
  ViewScope
} from './core'
import type { BackupDrillStatus, DbHealthStatus, SecurityStatus } from './security'
import type { QuoteDataSourceInfo } from './market'

export const LEDGER_EVENT_TYPES = [
  'BUY',
  'SELL',
  'DIVIDEND',
  'INTEREST',
  'DIVIDEND_TAX_ADJUSTMENT',
  'DRIP',
  'FEE',
  'SPLIT',
  'TRANSFER_INTERNAL',
  'TRANSFER_EXTERNAL',
  'OPENING_POSITION',
  'LEGACY_MATCHED',
  'DEPOSIT',
  'WITHDRAW',
  'CONTRIBUTION',
  'REDEMPTION',
  'VALUATION',
  'FUND_SUBSCRIBE_PENDING',
  'FUND_SUBSCRIBE_CONFIRM',
  'REPAYMENT',
  'CALIBRATION',
  'REVERSAL'
] as const

export type LedgerEventType = (typeof LEDGER_EVENT_TYPES)[number]

export const UNLINKED_BACKFILL_EVENT_TYPES = [
  'OPENING_POSITION',
  'LEGACY_MATCHED',
  'TRANSFER_EXTERNAL'
] as const

export type UnlinkedBackfillEventType = (typeof UNLINKED_BACKFILL_EVENT_TYPES)[number]

export const LEDGER_EVENT_SOURCES = ['manual', 'csv', 'repayment', 'system'] as const

export type LedgerEventSource = (typeof LEDGER_EVENT_SOURCES)[number]

export const POSITION_PENDING_STATUSES = ['settled', 'pending_confirm', 'cancelled'] as const

export type PositionPendingStatus = (typeof POSITION_PENDING_STATUSES)[number]

export const CUTOFF_WINDOWS = ['BEFORE_1500', 'AFTER_1500'] as const

export type CutoffWindow = (typeof CUTOFF_WINDOWS)[number]

export const CASH_SETTLEMENT_STATUSES = ['settled', 'unsettled', 'frozen'] as const

export type CashSettlementStatus = (typeof CASH_SETTLEMENT_STATUSES)[number]

export const CASH_ENTRY_ROLES = [
  'trade_settlement',
  'dividend',
  'fee_tax',
  'deposit_withdraw',
  'contribution_redemption',
  'repayment',
  'internal_transfer',
  'reconcile_adj',
  'reversal'
] as const

export type CashEntryRole = (typeof CASH_ENTRY_ROLES)[number]

export const CALIBRATION_ENTRY_KINDS = [
  'CONTRIBUTION',
  'REDEMPTION',
  'VALUATION',
  'CALIBRATION'
] as const

export type CalibrationEntryKind = (typeof CALIBRATION_ENTRY_KINDS)[number]

export const DUE_DAY_TYPES = ['fixed_day', 'days_after_statement'] as const

export type DueDayType = (typeof DUE_DAY_TYPES)[number]

export const DUE_MONTH_OFFSETS = ['same_month', 'next_month', 'auto'] as const

export type DueMonthOffset = (typeof DUE_MONTH_OFFSETS)[number]

export const REPAY_MODES = ['manual', 'auto_debit'] as const

export type RepayMode = (typeof REPAY_MODES)[number]

export type CreditCardRepayMode = RepayMode

export const CARD_STATEMENT_STATUSES = ['open', 'billed', 'partial', 'paid', 'overdue'] as const

export type CardStatementStatus = (typeof CARD_STATEMENT_STATUSES)[number]

export type CreditCardStatementStatus = CardStatementStatus

export const RECURRING_OBLIGATION_KINDS = ['dca', 'fixed_maturity', 'other_mandatory'] as const

export type RecurringObligationKind = (typeof RECURRING_OBLIGATION_KINDS)[number]

export const OBLIGATION_INSTANCE_STATUSES = [
  'upcoming',
  'due',
  'partial',
  'paid',
  'overdue',
  'skipped'
] as const

export type ObligationInstanceStatus = (typeof OBLIGATION_INSTANCE_STATUSES)[number]

export const REPAYMENT_TARGET_KINDS = ['card_statement', 'obligation_instance'] as const

export type RepaymentTargetKind = (typeof REPAYMENT_TARGET_KINDS)[number]

export const REPAYMENT_PAYMENT_STATUSES = ['active', 'reversed'] as const

export type RepaymentPaymentStatus = (typeof REPAYMENT_PAYMENT_STATUSES)[number]

export const REBALANCE_TARGET_LEVELS = ['asset_class', 'holding'] as const

export type RebalanceTargetLevel = (typeof REBALANCE_TARGET_LEVELS)[number]

export const REBALANCE_FUNDING_SOURCES = ['portfolio_cash', 'external_cash'] as const

export type RebalanceFundingSource = (typeof REBALANCE_FUNDING_SOURCES)[number]

export type RebalanceFundingMode = RebalanceFundingSource

export const REBALANCE_STRATEGIES = ['incremental_buy_only', 'full_rebalance'] as const

export type RebalanceStrategy = (typeof REBALANCE_STRATEGIES)[number]

export const ALERT_RULE_KINDS = [
  'price_above',
  'price_below',
  'daily_change_pct',
  'drift_bps',
  'low_balance',
  'shortfall'
] as const

export type AlertRuleKind = (typeof ALERT_RULE_KINDS)[number]

export const ALERT_EVENT_STATUSES = ['unread', 'acknowledged', 'dismissed'] as const

export type AlertEventStatus = (typeof ALERT_EVENT_STATUSES)[number]

export const IMPORT_PRESET_IDS = [
  'generic',
  'futu_cn',
  'tiger_brokers',
  'ibkr_activity',
  'schwab_csv',
  'cn_broker_gb',
  'eastmoney_cn',
  'tonghuashun_cn',
  'tiantian_fund',
  'alipay_fund',
  'okx_spot',
  'binance_spot',
  'snowball_x',
  'huatai_cn',
  'cmb_sec_cn',
  'citic_cn',
  'wechat_lct',
  'danjuan_fund'
] as const

export type ImportPresetId = (typeof IMPORT_PRESET_IDS)[number]

export const IMPORT_SOURCE_ORIGINS = ['file', 'paste'] as const

export type ImportSourceOrigin = (typeof IMPORT_SOURCE_ORIGINS)[number]

export const IMPORT_RULE_MATCH_FIELDS = [
  'any',
  'note',
  'symbol',
  'raw_type',
  'counterparty',
  'institution'
] as const

export type ImportRuleMatchField = (typeof IMPORT_RULE_MATCH_FIELDS)[number]

export const IMPORT_RULE_MATCH_OPERATORS = ['contains', 'equals', 'starts_with'] as const

export type ImportRuleMatchOperator = (typeof IMPORT_RULE_MATCH_OPERATORS)[number]

export const IMPORT_FEE_HANDLINGS = ['source_included', 'rule_added_bps'] as const

export type ImportFeeHandling = (typeof IMPORT_FEE_HANDLINGS)[number]

export const CSV_ROW_FX_STATUSES = [
  'base_currency',
  'row_explicit',
  'historical_lookup',
  'missing_historical_fx',
  'unsupported_currency'
] as const

export type CsvRowFxStatus = (typeof CSV_ROW_FX_STATUSES)[number]

export const BENCHMARK_KINDS = [
  'index_price',
  'index_total_return',
  'gold_cn',
  'gold_intl',
  'cpi_monthly',
  'custom_blend'
] as const

export type BenchmarkKind = (typeof BENCHMARK_KINDS)[number]

export const BENCHMARK_REBALANCE_FREQS = ['none', 'monthly', 'quarterly', 'annual'] as const

export type BenchmarkRebalanceFreq = (typeof BENCHMARK_REBALANCE_FREQS)[number]

export const HOLDING_CONTRIBUTION_KINDS = [
  'asset',
  'cash_fx',
  'standalone_fee',
  'rounding_residual'
] as const

export type HoldingContributionKind = (typeof HOLDING_CONTRIBUTION_KINDS)[number]

export const XRAY_SEVERITIES = ['ok', 'warn', 'danger'] as const

export type XraySeverity = (typeof XRAY_SEVERITIES)[number]

export const XRAY_CATEGORIES = [
  'single_holding',
  'currency',
  'market',
  'institution',
  'stale_valuation',
  'cash_buffer'
] as const

export type XrayCategory = (typeof XRAY_CATEGORIES)[number]

export interface PortfolioGroupRecord {
  id: string
  name: string
  scope: PortfolioGroupScope
  color: string
  sortOrder: number
  isDefault: boolean
}

export interface AccountRecord {
  id: string
  name: string
  institution: string
  accountType: AccountType
  defaultCurrency: CurrencyCode
  defaultTrackingMode?: AccountTrackingMode
  isLiquidCash: boolean
  includeInInvestment: boolean
  groupId: string
  notes: string | null
  archived: boolean
}

export interface AssetRecord {
  id: string
  symbol: string
  market: Market
  assetClass: AssetClass
  name: string
  currency: CurrencyCode
  priceUnit: PriceUnit
  quoteMode: QuoteMode
  trackingMode: TrackingMode
  lotSizeScaled: number
  allowFractional: boolean
  minTradeMinor: number
  defaultFeeBps: number
  includeInInvestment: boolean
  accountId: string
  groupId: string | null
  instrumentId?: string | null
  metadataJson: string | null
  archived: boolean
}

export interface ImportRuleRecord {
  id: string
  name: string
  enabled: boolean
  priority: number
  institutionFilter: string | null
  matchField: ImportRuleMatchField
  matchOperator: ImportRuleMatchOperator
  pattern: string
  actionEventType: LedgerEventType | null
  actionAccountId: string | null
  actionFeeHandling: ImportFeeHandling
  actionFeeBps: number | null
  actionNoteAppend: string | null
  version: number
  createdAt: string
  updatedAt: string
}

export interface CreateImportRuleInput {
  name: string
  enabled?: boolean
  priority?: number
  institutionFilter?: string | null
  matchField: ImportRuleMatchField
  matchOperator: ImportRuleMatchOperator
  pattern: string
  actionEventType?: LedgerEventType | null
  actionAccountId?: string | null
  actionFeeHandling?: ImportFeeHandling
  actionFeeBps?: number | null
  actionNoteAppend?: string | null
}

export interface UpdateImportRuleInput {
  id: string
  name?: string
  enabled?: boolean
  priority?: number
  institutionFilter?: string | null
  matchField?: ImportRuleMatchField
  matchOperator?: ImportRuleMatchOperator
  pattern?: string
  actionEventType?: LedgerEventType | null
  actionAccountId?: string | null
  actionFeeHandling?: ImportFeeHandling
  actionFeeBps?: number | null
  actionNoteAppend?: string | null
}

export interface LedgerEventRecord {
  id: string
  eventType: LedgerEventType
  eventDate: string // YYYY-MM-DD
  seqInDay: number
  reversesEventId: string | null
  transferPairId: string | null
  /** Optional linked event (e.g. DIVIDEND_TAX_ADJUSTMENT -> original DIVIDEND event) */
  relatedEventId?: string | null
  /** Optional flag for special/one-off distributions excluded from forward YoC estimates */
  isSpecialDistribution?: boolean
  /** Optional flag when dividend/interest withholding tax is unknown on entry */
  taxUnknown?: boolean
  source: LedgerEventSource
  institutionCode: string | null
  externalAccountRef: string | null
  externalTxId: string | null
  contentFingerprint: string
  note: string | null
  createdAt: string
}

export interface PositionEntryRecord {
  id: string
  eventId: string
  assetId: string
  accountId: string
  groupIdSnapshot: string
  includeInInvestmentSnapshot: boolean
  quantityDeltaScaled: number
  unitPriceScaled: number
  grossAmountMinor: number
  feeMinor: number
  taxMinor: number
  currency: CurrencyCode
  txFxRateMicros: number
  baseAmountMinor: number
  costBasisOverrideMinor: number | null
  pendingStatus: PositionPendingStatus
  /** Exact replayable split ratio scaled by 1e6 (e.g. 2:1 -> 2_000_000), persisted on SPLIT entries */
  splitRatioMicros?: number | null
  /** Optional distribution metadata mirrored from parent event */
  isSpecialDistribution?: boolean
  taxUnknown?: boolean
}

export interface CashEntryRecord {
  id: string
  eventId: string
  accountId: string
  groupIdSnapshot: string
  includeInInvestmentSnapshot: boolean
  currency: CurrencyCode
  amountDeltaMinor: number
  txFxRateMicros: number
  baseAmountMinor: number
  settlementStatus: CashSettlementStatus
  entryRole: CashEntryRole
}

export interface CashCheckpointRecord {
  id: string
  eventId: string
  accountId: string
  currency: CurrencyCode
  observedTotalBalanceMinor: number
  frozenBalanceMinor: number
  observedDate: string // YYYY-MM-DD
  seqInDay: number
  note: string | null
}

export interface CalibrationEntryRecord {
  id: string
  eventId: string
  assetId: string
  entryKind: CalibrationEntryKind
  observedDate: string // YYYY-MM-DD
  seqInDay: number
  observedBalanceMinor: number
  principalCostMinor: number
  linkedCashAccountId: string | null
  note: string | null
}

export interface TradeJournalEventSummary {
  eventType: LedgerEventType
  eventDate: string
  assetId: string | null
  assetSymbol: string | null
  assetName: string | null
  accountName: string | null
  currency: CurrencyCode | null
  unitPriceScaled: number | null
  grossAmountMinor: number | null
}

export interface TradeJournalRecord {
  id: string
  eventId: string
  thesis: string
  strategyTag: string | null
  emotionTag: string | null
  targetPriceScaled: number | null
  stopLossPriceScaled: number | null
  reviewNotes: string | null
  reviewedAt: string | null
  eventSummary?: TradeJournalEventSummary | null
}

export interface PortfolioSnapshotRecord {
  id: string
  scope: ViewScope
  groupScopeKey: string // 'ALL' or portfolio_groups.id
  snapshotDate: string // YYYY-MM-DD
  baseCurrency: CurrencyCode
  version: number
  valuationAsOf: string
  totalAssetsMinor: number
  totalLiabilitiesMinor: number
  netWorthMinor: number
  bodExternalCashflowMinor: number
  navUnitMicros: number | null
  recalcDirty: boolean
  valuationAuditJson: string | null
}

export interface RebalanceTargetRecord {
  id: string
  groupScopeKey: string
  targetLevel: RebalanceTargetLevel
  templateName: string | null
  targetWeightsJson: string // JSON Record<string, number> in bps summing to 10000
  driftThresholdBps: number
  minTradeMinor: number
  updatedAt: string
}

export interface CreditCardRecord {
  id: string
  accountId: string
  cardName: string
  issuer: string
  last4: string
  creditLimitMinor: number
  currency: CurrencyCode
  calendarTz: string // default 'Asia/Shanghai'
  statementDay: number // 1..31
  dueDayType: DueDayType
  dueDayValue: number
  dueMonthOffset: DueMonthOffset
  defaultCashAccountId: string
  repayMode: RepayMode
  remindDaysJson: string // JSON number[] e.g. '[3, 1, 0]'
  remindTimeHhmm: string // '09:00'
  active: boolean
  notes?: string | null
}

export interface CardStatementRecord {
  id: string
  cardId: string
  cycleKey: string // 'YYYY-MM'
  statementDate: string // YYYY-MM-DD
  dueDate: string // YYYY-MM-DD
  currency: CurrencyCode
  linkedCashAccountIdSnapshot: string
  priorBalanceCarriedMinor: number
  newChargesMinor: number
  adjustmentsMinor: number
  statementTotalMinor: number // priorBalanceCarriedMinor + newChargesMinor + adjustmentsMinor
  unbilledAmountMinor: number
  status: CardStatementStatus
}

export interface RecurringObligationRecord {
  id: string
  name: string
  kind: RecurringObligationKind
  targetAssetId: string | null
  linkedCashAccountId: string
  amountMinor: number
  currency: CurrencyCode
  dayOfMonth: number // 1..31
  repayMode: RepayMode
  remindDaysJson: string // JSON number[]
  remindTimeHhmm: string // '09:00'
  active: boolean
}

export interface ObligationInstanceRecord {
  id: string
  obligationId: string
  cycleKey: string // 'YYYY-MM'
  dueDate: string // YYYY-MM-DD
  expectedAmountMinor: number
  currency: CurrencyCode
  linkedCashAccountIdSnapshot: string
  status: ObligationInstanceStatus
  paidMinor?: number
  remainingMinor?: number
}

export type ObligationInstanceWithRemaining = ObligationInstanceRecord & {
  paidMinor: number
  remainingMinor: number
}

export interface RepaymentPaymentRecord {
  id: string
  targetKind: RepaymentTargetKind
  statementId: string | null
  obligationInstanceId: string | null
  cycleKey: string
  ledgerEventId: string
  idempotencyKey: string
  billCurrency: CurrencyCode
  billOffsetMinor: number
  cashCurrency: CurrencyCode
  cashDeductedMinor: number
  fxRateMicros: number
  paidAt: string
  status: RepaymentPaymentStatus
  reversesPaymentId: string | null
}

export interface PaymentAllocationRecord {
  paymentId: string
  statementId: string
  allocatedMinor: number
}

export interface AlertRuleRecord {
  id: string
  name: string
  kind: AlertRuleKind
  assetId: string | null
  accountId: string | null
  groupScopeKey: string | null
  thresholdValue: number // scaled price / bps / minor units depending on kind
  thresholdCurrency?: CurrencyCode | null
  cooldownMinutes: number
  enabled: boolean
  createdAt: string
}

export interface AlertEventRecord {
  id: string
  ruleId: string
  triggeredAt: string
  status: AlertEventStatus
  contextSummary: string
  metricsJson: string | null
}

export interface ReminderDispatchRecord {
  id: string
  triggerTargetKey: string
  remindTriggerKey: string
  dispatchedAt: string
  channel: 'os_notification' | 'in_app'
}

export interface PendingFundSubscriptionItem {
  eventId: string
  positionEntryId: string
  assetId: string
  assetSymbol: string
  assetName: string
  accountId: string
  accountName: string
  eventDate: string
  seqInDay: number
  grossAmountMinor: number
  feeMinor: number
  currency: CurrencyCode
  txFxRateMicros: number
  baseAmountMinor: number
  note: string | null
}

export interface LedgerEventWithEntries {
  event: LedgerEventRecord
  positionEntries: PositionEntryRecord[]
  cashEntries: CashEntryRecord[]
  cashCheckpoints: CashCheckpointRecord[]
  calibrationEntries: CalibrationEntryRecord[]
  journal: TradeJournalRecord | null
}

export interface CashAccountBalance {
  accountId: string
  currency: CurrencyCode
  groupId: string
  includeInInvestment: boolean
  isLiquidCash: boolean
  totalMinor: number
  frozenMinor: number
  availableMinor: number
  reconciliationDiscrepancyMinor: number
  latestCheckpointDate: string | null
}

export interface ExternalCashflowItem {
  eventId: string
  eventDate: string
  seqInDay: number
  amountBaseMinor: number
  direction: 'inflow' | 'outflow'
  reason: string
}

export interface PnlAttribution {
  pricePnlBaseMinor: number
  fxPnlBaseMinor: number
  dividendBaseMinor: number
  interestBaseMinor?: number
  uncapitalizedFeeBaseMinor: number
  totalNetPnlBaseMinor: number
}

export interface ComputedPosition {
  assetId: string
  asset: AssetRecord
  accountId: string
  effectiveGroupId: string
  includeInInvestment: boolean
  quantityScaled: number
  pendingBuyAmountMinor: number
  avgCostUnitPriceScaled: number
  costBasisMinor: number
  costBasisBaseMinor: number
  marketPriceScaled: number | null
  priceSource: string | null
  priceType?: 'close' | 'official_nav' | 'spot' | 'manual' | null
  isStale?: boolean
  priceUnit: PriceUnit
  quoteAt: string | null
  navDate: string | null
  isManualOverride: boolean
  marketValueMinor: number | null
  marketValueBaseMinor: number | null
  fxRateToBaseMicros: number | null
  missingPrice: boolean
  missingFx: boolean
  pricePnlBaseMinor: number
  fxPnlBaseMinor: number
  dividendBaseMinor: number
  interestBaseMinor?: number
  uncapitalizedFeeBaseMinor: number
  realizedPnlBaseMinor: number
  unrealizedPnlBaseMinor: number
  totalNetPnlBaseMinor: number
  returnRatio: number | null
  /** Up to 30 most recent genuine daily close/NAV prices in native unit (oldest -> newest); undefined if < 2 real observations exist. */
  recentPriceSeries?: number[]
}

export interface ApplyStockSplitInput {
  assetId: string
  eventDate: string // YYYY-MM-DD
  ratioNumerator: number
  ratioDenominator: number
  note?: string | null
}

export interface ApplyStockSplitResponse {
  eventId: string
  assetId: string
  eventDate: string
  ratioNumerator: number
  ratioDenominator: number
  splitRatioMicros: number
  previousQuantityScaled: number
  newQuantityScaled: number
  costBasisMinor: number
  event: LedgerEventWithEntries
}

export type XirrStatus =
  | 'ok'
  | 'too_short'
  | 'insufficient_cashflows'
  | 'no_unique_root'
  | 'missing_valuation'
  | 'incomplete_cashflow_history'

export interface XirrResult {
  rate: number | null
  status: XirrStatus
}

export interface TwrPoint {
  snapshotDate: string
  totalAssetsBaseMinor: number
  netWorthBaseMinor: number
  bodExternalCashflowBaseMinor: number
  dailyReturn: number | null
  navUnit: number | null
  breakReason: string | null
}

export interface TwrSeriesResult {
  points: TwrPoint[]
  cumulativeTwr: number | null
  maxDrawdown: number | null
  hasBreaks: boolean
}

export interface InvestableCashBreakdown {
  totalCashBase: number
  unsettledObligationsBase: number
  reservedCashBase: number
  investableCashBase: number | null
  missingFxCurrencies: CurrencyCode[]
}

export interface PortfolioSummary {
  scope: ViewScope
  groupScopeKey: string
  baseCurrency: CurrencyCode
  displayCurrency: DisplayCurrencyCode
  displayFxRateMicros: number
  displayFxMissing?: boolean
  missingFxCurrencies?: CurrencyCode[]
  asOf: string
  totalAssetsBaseMinor: number
  totalLiabilitiesBaseMinor: number
  netWorthBaseMinor: number
  cashTotalBaseMinor: number
  cashFrozenBaseMinor: number
  cashAvailableBaseMinor: number
  creditCardDebtBaseMinor: number
  otherLiabilitiesBaseMinor: number
  dailyChangeBaseMinor: number | null
  dailyChangeRatio: number | null
  dailyChangeIsStale?: boolean
  dailyChangeFromDate?: string | null
  dailyChangeToDate?: string | null
  /** A17 / P0-14 valuation completeness counters (zero phantom loss on missing quotes/FX). */
  valuedHoldingCount?: number
  totalHoldingCount?: number
  hasMissingPrices?: boolean
  hasMissingFx?: boolean
  unvaluedCostBasisBaseMinor?: number
  endingMarketValueBase?: number | null
  totalReturnBase?: number | null
  returnPct?: number | null
  /** A19 itemized personal investable cash breakdown (zero 1:1 FX fallback). */
  investableCashBreakdown?: InvestableCashBreakdown
  attribution: PnlAttribution
  xirr: XirrResult
  twr: TwrSeriesResult
  assetClassBreakdown: Array<{
    assetClass: AssetClass
    valueBaseMinor: number
    weightBps: number
  }>
  currencyExposure: Array<{
    currency: CurrencyCode
    valueBaseMinor: number
    weightBps: number
  }>
}

export interface StatementRemainingInfo {
  statementId: string
  cardId: string
  cycleKey: string
  dueDate: string
  currency: CurrencyCode
  linkedCashAccountId: string
  priorBalanceCarriedMinor: number
  newChargesMinor: number
  adjustmentsMinor: number
  statementTotalMinor: number
  allocatedPaidMinor: number
  remainingMinor: number
  isOverdue: boolean
  status: CardStatementStatus
}

export interface AccountShortfallLineItem {
  targetKind: RepaymentTargetKind
  targetId: string
  label: string
  dueDate: string
  remainingMinor: number
  isOverdue: boolean
}

export interface AccountShortfallItem {
  accountId: string
  currency: CurrencyCode
  availableCashMinor: number
  frozenCashMinor: number
  totalDueMinor: number
  shortfallMinor: number
  /** Optional base-currency equivalent converted using dated FX; null when FX unavailable */
  shortfallBaseMinor?: number | null
  items: AccountShortfallLineItem[]
}

export interface CashMetricsSummary {
  /** 个人可投现金（全口径流动可用现金扣除窗口必付预留，保留 v0.1 属性名以向后兼容） */
  familyRealInvestableBaseMinor: number
  /** 个人可投现金（当存在必付账单缺失/过期汇率时为 null，避免展示失真金额） */
  personalRealInvestableBaseMinor?: number | null
  totalMandatoryReservedBaseMinor: number
  /** 必付预留严格覆盖版（当存在必付账单缺失/过期汇率时为 null） */
  mandatoryReservedBaseMinorNullable?: number | null
  /** 所有到期/窗口内必付账单币种是否均有有效且新鲜的折算汇率 */
  obligationFxComplete?: boolean
  missingObligationFxCurrencies?: CurrencyCode[]
  staleObligationFxCurrencies?: CurrencyCode[]
  accountShortfalls: AccountShortfallItem[]
  reservedByAccountCurrency: Record<string, number> // key: `${accountId}:${currency}`
  missingFxCurrencies?: CurrencyCode[]
}

export interface RebalanceTemplate {
  id: string
  name: string
  description: string
  weightsBps: Record<string, number>
}

export interface RebalanceOrderSuggestion {
  targetKey: string
  label: string
  assetId: string | null
  assetClass: AssetClass | null
  currentValueBaseMinor: number
  targetValueBaseMinor: number
  currentWeightBps: number
  targetWeightBps: number
  driftBps: number
  action: 'BUY' | 'SELL' | 'HOLD'
  rawDeltaBaseMinor: number
  suggestedAmountBaseMinor: number
  suggestedQtyScaled: number | null
  estimatedFeeBaseMinor: number
  unitPriceScaled: number | null
  currency: CurrencyCode
  note: string | null
}

export interface RebalancePlanResult {
  mode: RebalanceTargetLevel
  fundingSource: RebalanceFundingSource
  strategy: RebalanceStrategy
  preTotalBaseMinor: number
  postTotalBaseMinor: number
  maxDeployableCashBaseMinor: number
  usedCashBaseMinor: number
  leftoverCashBaseMinor: number
  estimatedTotalFeeBaseMinor: number
  reservedBillsBaseMinor: number
  billReserveSafe: boolean
  valuationIncomplete?: boolean
  unvaluedAssetSymbols?: string[]
  orders: RebalanceOrderSuggestion[]
  warnings: string[]
}

export interface TriggeredAlert {
  ruleId: string
  ruleName: string
  kind: AlertRuleKind
  triggeredAt: string
  contextSummary: string
  safeNotificationTitle: string
  safeNotificationBody: string
  metrics: Record<string, number | string | null>
}

export interface CsvColumnMapping {
  eventDateCol: number
  eventTypeCol: number
  symbolCol: number
  quantityCol: number
  unitPriceCol: number
  grossAmountCol?: number | null
  feeCol?: number | null
  taxCol?: number | null
  currencyCol?: number | null
  externalTxIdCol?: number | null
  noteCol?: number | null
  txFxRateCol?: number | null
  counterpartyCol?: number | null
  institutionCode: string
  externalAccountRef: string
  targetAccountId: string
  defaultCurrency: CurrencyCode
}

export type CsvRepaymentResolution = 'auto_exact' | 'link_existing' | 'new_unmatched' | 'skip'

export interface CsvRowOverride {
  rowIndex: number
  txFxRateMicros?: number | null
  eventType?: LedgerEventType | null
  accountId?: string | null
  skip?: boolean
  repaymentResolution?: CsvRepaymentResolution | null
  linkedPaymentId?: string | null
}

export interface CsvRepaymentMatchCandidate {
  paymentId: string
  statementId: string | null
  obligationInstanceId: string | null
  cycleKey: string
  paidAt: string
  billOffsetMinor: number
  billCurrency: CurrencyCode
  cashDeductedMinor: number
  cashCurrency: CurrencyCode
}

export interface CsvImportPreviewRow {
  rowIndex: number
  eventDate: string
  eventType: LedgerEventType
  symbol: string
  accountId: string
  quantityScaled: number
  unitPriceScaled: number
  grossAmountMinor: number
  feeMinor: number
  taxMinor: number
  currency: CurrencyCode
  institutionCode: string | null
  externalAccountRef: string | null
  externalTxId: string | null
  externalKey: string | null
  contentFingerprint: string
  note: string | null
  errorCode?: string
  errorField?: string
  repaymentResolution?: CsvRepaymentResolution
  linkedPaymentId?: string | null
  repaymentCandidates?: CsvRepaymentMatchCandidate[]
  sourceOrigin?: ImportSourceOrigin
  presetId?: ImportPresetId
  txFxRateMicros?: number | null
  fxStatus?: CsvRowFxStatus
  fxDateUsed?: string | null
  fxSourceUsed?: string | null
  matchedRuleId?: string | null
  matchedRuleVersion?: number | null
  matchedRuleName?: string | null
  feeSourceMode?: ImportFeeHandling
  unsupportedReason?: string | null
  counterparty?: string | null
  rawEventType?: string | null
  /** Optional A12 / P0-07 hints used when autoCreateMissingEntities = true */
  market?: Market
  assetClass?: AssetClass
  assetName?: string | null
  accountName?: string | null
  accountType?: AccountType
}

export interface CsvInvalidRowItem {
  rowIndex: number
  rawRow: string[]
  error: string
  errorCode?: string
  errorField?: string
  fxStatus?: CsvRowFxStatus
  unsupportedReason?: string | null
}

export interface CsvImportPreviewResult {
  encoding: 'utf-8' | 'gb18030'
  headers: string[]
  sampleRows: string[][]
  totalRows: number
  validRows: CsvImportPreviewRow[]
  duplicateExactRows: Array<{ rowIndex: number; externalKey: string; reason: string }>
  suspectedDuplicateRows: Array<{ row: CsvImportPreviewRow; reason: string }>
  invalidRows: CsvInvalidRowItem[]
  fileHandle?: string
  previewToken?: string
  sourceOrigin?: ImportSourceOrigin
  presetId?: ImportPresetId
  missingFxRowIndices?: number[]
  ruleMatchCount?: number
  presetWarnings?: string[]
  ledgerGeneration?: number
}

export interface CsvCommitImportInput {
  previewToken?: string
  rows: CsvImportPreviewRow[]
  includeSuspectedRowIndices?: number[]
  linkCashAccount: boolean
  repaymentResolutions?: Record<
    number,
    { resolution: CsvRepaymentResolution; linkedPaymentId?: string | null }
  >
  rowOverrides?: CsvRowOverride[]
  /** A12 / P0-07: Atomically auto-create missing accounts & account-scoped assets inside the same SQLite transaction. */
  autoCreateMissingEntities?: boolean
}

export type CsvImportCommitInput = CsvCommitImportInput

export interface QuickCheckinCashItem {
  accountId: string
  accountName: string
  institution: string
  currency: CurrencyCode
  lastObservedDate: string | null
  lastObservedTotalMinor: number | null
  lastFrozenMinor: number
  currentComputedTotalMinor: number
  currentAvailableMinor: number
  expectedPriorTotalMinor: number
  expectedPriorFrozenMinor: number
}

export interface QuickCheckinCalibrationItem {
  assetId: string
  assetName: string
  symbol: string
  assetClass: AssetClass
  accountId: string
  accountName: string
  currency: CurrencyCode
  lastObservedDate: string | null
  lastObservedBalanceMinor: number | null
  lastPrincipalCostMinor: number | null
  expectedPriorBalanceMinor: number
  isDepositOrFixed: boolean
}

export interface QuickCheckinCardItem {
  cardId: string
  cardName: string
  issuer: string
  last4: string
  currency: CurrencyCode
  cycleKey: string
  statementId: string | null
  statementStatus: CreditCardStatementStatus | null
  statementDate: string
  dueDate: string
  priorBalanceCarriedMinor: number
  newChargesMinor: number
  statementTotalMinor: number
  currentUnbilledMinor: number
  unbilledObservedAt: string | null
  unbilledIncludesPrepayment: boolean
  hasFormalStatement: boolean
}

export interface QuickCheckinDraft {
  asOfDate: string
  baseGeneration: number
  cashItems: QuickCheckinCashItem[]
  calibrationItems: QuickCheckinCalibrationItem[]
  cardItems: QuickCheckinCardItem[]
}

export interface QuickCheckinCashUpdate {
  accountId: string
  currency: CurrencyCode
  unchanged: boolean
  observedTotalMinor: number
  frozenBalanceMinor: number
  expectedPriorTotalMinor: number
  expectedPriorFrozenMinor: number
  note?: string
}

export interface QuickCheckinCalibrationUpdate {
  assetId: string
  unchanged: boolean
  observedBalanceMinor: number
  principalDeltaMinor?: number
  maturedInterestMinor?: number
  linkedCashAccountId?: string | null
  expectedPriorBalanceMinor: number
  note?: string
}

export interface QuickCheckinCardUpdate {
  cardId: string
  cycleKey: string
  unchanged: boolean
  unbilledAmountMinor: number
  unbilledIncludesPrepayment: boolean
  expectedPriorUnbilledMinor: number
  note?: string
}

export interface QuickCheckinCommitInput {
  asOfDate: string
  expectedGeneration: number
  idempotencyKey: string
  cashUpdates: QuickCheckinCashUpdate[]
  calibrationUpdates: QuickCheckinCalibrationUpdate[]
  cardUpdates: QuickCheckinCardUpdate[]
  takeSnapshotAfter: boolean
  note?: string
}

export interface QuickCheckinCommitResult {
  batchId: string
  idempotentReplay: boolean
  cashUpdatedCount: number
  calibrationUpdatedCount: number
  cardUpdatedCount: number
  createdEventIds: string[]
  unexplainedGapAccounts: Array<{
    accountId: string
    currency: CurrencyCode
    gapMinor: number
  }>
  snapshotTaken: boolean
  ledgerGeneration: number
}

export interface BootstrapState {
  appVersion: string
  activeProfile: ProfileId
  ledgerGeneration?: number
  dbHealth: DbHealthStatus
  security: SecurityStatus
  settings: AppSettings | null
  dataSources: QuoteDataSourceInfo[]
}

export interface BenchmarkBlendComponent {
  benchmarkId: string
  weightBps: number
}

export interface BenchmarkDefinitionRecord {
  id: string
  code: string
  name: string
  kind: BenchmarkKind
  currency: CurrencyCode
  priceUnit: PriceUnit
  symbol: string | null
  market: Market | null
  providerSource: string
  licenseNote: string
  blendComponentsJson: string | null
  rebalanceFreq: BenchmarkRebalanceFreq
  isBuiltin: boolean
  active: boolean
  createdAt: string
  updatedAt: string
}

export interface BenchmarkPointRecord {
  benchmarkId: string
  pointDate: string // YYYY-MM-DD
  valueScaled: number
  currency: CurrencyCode
  source: string
  isManual: boolean
  firstAvailableAt: string
}

export interface CreateBlendBenchmarkInput {
  name: string
  currency: CurrencyCode
  components: BenchmarkBlendComponent[]
  rebalanceFreq: BenchmarkRebalanceFreq
}

export interface ImportBenchmarkPointsInput {
  benchmarkId: string
  points: Array<{ pointDate: string; valueScaled: number; source?: string }>
}

export interface BenchmarkComparisonPoint {
  date: string
  portfolioNav: number | null
  benchmarkNav: number | null
  excessBps: number | null
  gapReason?: string | null
}

export interface BenchmarkComparisonResult {
  benchmarkId: string
  benchmarkName: string
  kind: BenchmarkKind
  currency: CurrencyCode
  licenseNote: string
  commonStartDate: string | null
  missingDates: string[]
  points: BenchmarkComparisonPoint[]
  portfolioTotalReturn: number | null
  benchmarkTotalReturn: number | null
  alpha: number | null
  status: 'ok' | 'insufficient_overlap' | 'missing_data'
  statusReason: string | null
}

export interface BuyAndHoldPoint {
  date: string
  actualNav: number | null
  shadowNav: number | null
  alphaBps: number | null
  gapReason?: string | null
}

export interface BuyAndHoldComparisonResult {
  startDate: string | null
  frozenHoldingsCount: number
  ruleSummary: string
  points: BuyAndHoldPoint[]
  actualTotalReturn: number | null
  shadowTotalReturn: number | null
  timingAlpha: number | null
  status: 'ok' | 'insufficient_data' | 'broken_chain'
  statusReason: string | null
}

export interface MonthlyReturnCell {
  year: number
  month: number
  returnRatio: number | null
  status: 'complete' | 'partial_current_month' | 'missing'
  snapshotCount: number
}

export interface MonthlyHeatmapResult {
  years: number[]
  cells: MonthlyReturnCell[]
  yearlyTotals: Record<
    number,
    { returnRatio: number | null; completeMonths: number; isCompleteYear: boolean }
  >
}

export interface UnderwaterPoint {
  date: string
  drawdownRatio: number
  peakDate: string
  peakNav: number
  daysUnderWater: number
}

export interface UnderwaterResult {
  points: UnderwaterPoint[]
  maxDrawdownRatio: number | null
  maxDrawdownPeakDate: string | null
  maxDrawdownTroughDate: string | null
  maxRecoveryDays: number | null
  currentDrawdownRatio: number | null
  currentDaysUnderWater: number
  isRecovered: boolean
}

export interface RiskMetricsResult {
  completeMonthCount: number
  riskFreeRateAnnualBps: number
  targetReturnAnnualBps: number
  monthlyWinRate: number | null
  monthlyWinRateEligible: boolean
  annualizedVolatility: number | null
  sharpeRatio: number | null
  sortinoRatio: number | null
  calmarRatio: number | null
  riskMetricsEligible: boolean
  eligibilityNote: string
  nonComputableReasons: Record<string, string>
}

export interface HeatmapAndRiskResult {
  heatmap: MonthlyHeatmapResult
  underwater: UnderwaterResult
  risk: RiskMetricsResult
}

export interface HoldingContributionItem {
  key: string
  label: string
  kind: HoldingContributionKind
  assetId?: string | null
  instrumentId?: string | null
  symbol?: string | null
  isClosed: boolean
  contributionBps: number
  pnlBaseMinor: number
}

export interface HoldingContributionResult {
  startDate: string | null
  endDate: string | null
  totalTwrBps: number | null
  sumContributionBps: number
  reconciliationDeltaBps: number
  items: HoldingContributionItem[]
  status: 'ok' | 'insufficient_data'
  statusReason: string | null
}

export interface SankeyNode {
  id: string
  label: string
  column: 0 | 1
  valueBaseMinor: number
  color?: string
}

export interface SankeyLink {
  sourceId: string
  targetId: string
  valueBaseMinor: number
}

export interface SankeyFlowResult {
  asOfDate: string
  totalAssetsBaseMinor: number
  totalLiabilitiesBaseMinor: number
  nodes: SankeyNode[]
  links: SankeyLink[]
}

export interface StaticXrayCheckItem {
  id: string
  severity: XraySeverity
  category: XrayCategory
  title: string
  detail: string
  metricText: string
}

export interface FeeDragSummary {
  totalCommissionMinor: number
  totalTaxMinor: number
  totalStandaloneFeeMinor: number
  totalCapitalizedFeeMinor: number
  totalExplicitFrictionMinor: number
  frictionToNavBps: number | null
  note: string
}

export interface SankeyAndXrayResult {
  sankey: SankeyFlowResult
  xrayChecks: StaticXrayCheckItem[]
  feeDrag: FeeDragSummary
}

export interface AssetReviewPricePoint {
  date: string
  priceScaled: number
  source: string
  isManual: boolean
}

export interface AssetReviewTradeMarker {
  eventId: string
  eventDate: string
  eventType: LedgerEventType
  quantityScaled: number
  unitPriceScaled: number | null
  amountMinor: number
  currency: CurrencyCode
  journal: {
    thesis: string | null
    strategyTag: string | null
    emotionTag: string | null
    targetPriceScaled: number | null
    stopLossPriceScaled: number | null
    reviewNotes: string | null
  } | null
}

export interface AssetReviewDrawerData {
  assetId: string
  instrumentId: string | null
  symbol: string
  name: string
  market: Market
  currency: CurrencyCode
  priceUnit: PriceUnit
  priceSeries: AssetReviewPricePoint[]
  tradeMarkers: AssetReviewTradeMarker[]
  splitAdjusted: boolean
  missingPriceDates: string[]
}

export const INCOME_CALENDAR_STATUSES = ['received', 'announced', 'estimated'] as const

export type IncomeCalendarStatus = (typeof INCOME_CALENDAR_STATUSES)[number]

export const DIVIDEND_TAX_PRESET_IDS = [
  'none',
  'us_w8ben_10',
  'us_default_30',
  'hk_connect_20',
  'cn_hold_10',
  'cn_hold_20',
  'custom'
] as const

export type DividendTaxPreset = (typeof DIVIDEND_TAX_PRESET_IDS)[number]

export const INCOME_ANNOUNCEMENT_KINDS = ['dividend', 'interest'] as const

export type IncomeAnnouncementKind = (typeof INCOME_ANNOUNCEMENT_KINDS)[number]

export interface IncomeAnnouncementRecord {
  id: string
  assetId: string
  instrumentId: string | null
  kind: IncomeAnnouncementKind
  exDate: string | null
  payDate: string
  perUnitGrossScaled: number | null
  estimatedTotalGrossMinor: number
  currency: CurrencyCode
  isSpecial: boolean
  source: string
  note: string | null
  createdAt: string
}

export interface CreateIncomeAnnouncementInput {
  assetId: string
  instrumentId?: string | null
  kind: IncomeAnnouncementKind
  exDate?: string | null
  payDate: string
  perUnitGrossScaled?: number | null
  estimatedTotalGrossMinor: number
  currency: CurrencyCode
  isSpecial?: boolean
  source?: string
  note?: string | null
}

export interface RecordTaxAdjustmentInput {
  originalDividendEventId: string
  eventDate: string
  adjustmentKind: 'refund' | 'supplement'
  amountMinor: number
  currency: CurrencyCode
  txFxRateMicros: number
  linkedCashAccountId: string
  note?: string
}

export interface IncomeCalendarEntry {
  id: string
  monthKey: string
  eventDate: string
  status: IncomeCalendarStatus
  kind: 'dividend' | 'interest' | 'tax_adjustment'
  assetId: string | null
  symbol: string | null
  assetName: string
  currency: CurrencyCode
  grossMinor: number
  taxMinor: number
  netMinor: number
  baseNetMinor: number
  isSpecial: boolean
  taxUnknown: boolean
  note: string | null
}

export interface HoldingYocSummary {
  assetId: string
  symbol: string
  assetName: string
  currency: CurrencyCode
  currentCostBasisMinor: number
  ttmRegularGrossMinor: number
  ttmRegularNetMinor: number
  yocGrossBps: number | null
  yocNetBps: number | null
  forward12mGrossMinor: number | null
  forward12mNetMinor: number | null
  confidence: 'high' | 'medium' | 'low' | 'none'
  confidenceReason: string
  coverageMonths: number
}

export interface IncomeCalendarResult {
  asOfDate: string
  months: Array<{
    monthKey: string
    receivedNetBaseMinor: number
    announcedNetBaseMinor: number
    estimatedNetBaseMinor: number
  }>
  entries: IncomeCalendarEntry[]
  yocSummaries: HoldingYocSummary[]
  totalReceived12mBaseMinor: number
  totalTax12mBaseMinor: number
  totalForecast12mNetBaseMinor: number
  forecastDisclaimer: string
}

export const TAXONOMY_KINDS = ['allocation', 'free_tag'] as const

export type TaxonomyKind = (typeof TAXONOMY_KINDS)[number]

export interface TaxonomyDimensionRecord {
  id: string
  code: string
  name: string
  kind: TaxonomyKind
  description: string | null
  isBuiltin: boolean
  sortOrder: number
  createdAt: string
  updatedAt: string
}

export interface TaxonomyNodeRecord {
  id: string
  dimensionId: string
  parentId: string | null
  code: string
  name: string
  color: string
  sortOrder: number
}

export interface AssetTaxonomyAssignmentRecord {
  id: string
  assetId: string
  dimensionId: string
  nodeId: string
  weightBps: number
  effectiveDate: string
  createdAt: string
}

export interface CreateTaxonomyDimensionInput {
  code: string
  name: string
  kind: TaxonomyKind
  description?: string | null
  sortOrder?: number
}

export interface CreateTaxonomyNodeInput {
  dimensionId: string
  parentId?: string | null
  code: string
  name: string
  color: string
  sortOrder?: number
}

export interface SetAssetTaxonomyAssignmentsInput {
  assetId: string
  dimensionId: string
  effectiveDate?: string
  assignments: Array<{ nodeId: string; weightBps: number }>
}

export interface TaxonomyOverviewResult {
  dimensions: TaxonomyDimensionRecord[]
  nodes: TaxonomyNodeRecord[]
  assignments: AssetTaxonomyAssignmentRecord[]
}

export interface TaxonomyBreakdownNode {
  nodeId: string
  parentId: string | null
  name: string
  color: string
  valueBaseMinor: number
  weightBps: number
  isUnclassified: boolean
  isLeaf: boolean
  assetCount: number
}

export interface TaxonomyBreakdownResult {
  dimensionId: string
  dimensionName: string
  kind: TaxonomyKind
  asOfDate: string
  totalAssetsBaseMinor: number
  nodes: TaxonomyBreakdownNode[]
  conservationDeltaMinor: number
}

export interface TaxonomyRebalanceInput {
  dimensionId: string
  scope?: PortfolioScope
  groupScopeKey?: string
  targetWeightsBps: Record<string, number>
  fundingMode: RebalanceFundingMode
  externalCashBaseMinor?: number
  asOfDate?: string
}

export interface TaxonomyRebalanceResult {
  dimensionId: string
  dimensionName: string
  deployableCashBaseMinor: number
  diagnostics: Array<{
    nodeId: string
    nodeName: string
    currentBps: number
    targetBps: number
    driftBps: number
    gapBaseMinor: number
  }>
  suggestedTrades: Array<{
    assetId: string
    symbol: string
    name: string
    side: 'buy' | 'sell'
    quantityScaled: number
    amountBaseMinor: number
    estFeeBaseMinor: number
    targetNodeName: string
    reason: string
  }>
  residualDriftBps: Record<string, number>
  unreachableReason: string | null
}

export const FUND_WEIGHT_DENOMINATORS = ['nav', 'equity'] as const

export type FundWeightDenominator = (typeof FUND_WEIGHT_DENOMINATORS)[number]

export interface FundDisclosureHolding {
  rank: number
  underlyingSymbol: string
  underlyingName: string
  market: Market | null
  weightBps: number
}

export interface FundDisclosureRecord {
  id: string
  instrumentId: string | null
  fundSymbol: string
  fundName: string
  reportPeriod: string
  disclosedAt: string
  templateVersion: string
  weightDenominator: FundWeightDenominator
  coverageBps: number
  sourceUrl: string | null
  sourceName: string
  holdings: FundDisclosureHolding[]
  createdAt: string
}

export interface ImportFundDisclosureInput {
  instrumentId?: string | null
  fundSymbol: string
  fundName: string
  reportPeriod: string
  disclosedAt: string
  templateVersion?: string
  weightDenominator?: FundWeightDenominator
  sourceUrl?: string | null
  sourceName?: string
  holdings?: FundDisclosureHolding[]
  rawCsvText?: string
}

export interface LookthroughContributor {
  sourceLabel: string
  kind: 'direct' | 'fund_indirect'
  fundWeightInPortfolioBps?: number
  underlyingWeightInFundBps?: number
  contributionBps: number
  valueBaseMinor: number
}

export interface LookthroughExposureItem {
  underlyingKey: string
  underlyingSymbol: string
  underlyingName: string
  directWeightBps: number
  indirectWeightBps: number
  totalKnownWeightBps: number
  directValueBaseMinor: number
  indirectValueBaseMinor: number
  totalKnownValueBaseMinor: number
  contributors: LookthroughContributor[]
  /** True when representing the remaining non-Top-10 constituents of a canonical passive index (`R6-29`). */
  isIndexRemainder?: boolean
  matchedIndexKey?: string
}

export interface UnifiedPassiveIndexExposure {
  indexKey: string
  benchmarkSymbol: string
  indexNameZh: string
  indexNameEn: string
  totalValueBaseMinor: number
  weightBps: number
  weightPct: number
  contributors: Array<{
    symbol: string
    name: string
    trackingRatioBps: number
    valueBaseMinor: number
    weightBps: number
  }>
}

export interface LookthroughResult {
  asOfDate: string
  totalPortfolioBaseMinor: number
  knownDisclosedBps: number
  unknownUndisclosedBps: number
  items: LookthroughExposureItem[]
  /** Unified same-index passive ETF/feeder exposure groups (e.g. `513100 + QQQ + 270042` -> `NASDAQ_100`). */
  unifiedIndexExposures?: UnifiedPassiveIndexExposure[]
  disclosuresUsed: Array<{
    fundSymbol: string
    fundName: string
    reportPeriod: string
    disclosedAt: string
    coverageBps: number
    sourceUrl: string | null
    templateVersion: string
  }>
  staleOrMissingFunds: Array<{
    assetId: string
    symbol: string
    name: string
    reason: string
  }>
}

export const KOL_SOURCE_KINDS = ['sec_13f', 'custom_template'] as const

export type KolSourceKind = (typeof KOL_SOURCE_KINDS)[number]

export const KOL_HOLDING_CHANGE_KINDS = [
  'new',
  'increased',
  'decreased',
  'unchanged',
  'sold_out'
] as const

export type KolHoldingChangeKind = (typeof KOL_HOLDING_CHANGE_KINDS)[number]

export interface KolHoldingItem {
  symbol: string
  name: string
  market: Market | null
  cusip?: string | null
  weightBps: number
  changeKind?: KolHoldingChangeKind | null
  weightNote?: string | null
}

export interface KolPortfolioRecord {
  id: string
  name: string
  sourceKind: KolSourceKind
  cik: string | null
  reportPeriod: string | null
  accessionNo: string | null
  amendmentType: string | null
  disclosedAt: string
  weightScopeNote: string
  sourceUrl: string | null
  holdings: KolHoldingItem[]
  createdAt: string
  updatedAt: string
}

export interface KolSimulationInput {
  kolPortfolioId: string
  budgetBaseMinor: number
  asOfDate?: string
  feeBps?: number
  scope?: PortfolioScope
  groupScopeKey?: string
}

export interface KolSimulationComparisonRow {
  symbol: string
  name: string
  kolWeightBps: number
  userWeightBps: number
  diffBps: number
  simulatedAllocBaseMinor: number
  simulatedEstFeeMinor: number
}

export interface KolSimulationResult {
  kolPortfolioId: string
  kolName: string
  disclaimer: string
  simulationStartDate: string
  startDateBasis: 'post_disclosure_next_tradable' | 'local_import_time'
  frozenBudgetBaseMinor: number
  frozenFeeBps: number
  overlapWithUserBps: number
  comparisonRows: KolSimulationComparisonRow[]
  unmappedOrNonTradable: string[]
  note: string
}

export interface ShareCardRequestInput {
  title?: string
  subtitle?: string
  customNote?: string
  scope?: PortfolioScope
  groupScopeKey?: string
  benchmarkId?: string | null
  rangeDays?: number | null
}

export interface ShareCardWhitelistPayload {
  title: string
  subtitle: string
  generatedDate: string
  scopeLabel: string
  disclaimer: string
  portfolioReturnPct: number | null
  xirrPct: number | null
  maxDrawdownPct: number | null
  benchmarkName: string | null
  benchmarkReturnPct: number | null
  alphaPct: number | null
  normalizedNavCurve: Array<{ date: string; portfolioNav: number; benchmarkNav?: number | null }>
  allocationSlices: Array<{ label: string; weightPct: number; color: string }>
  customNote: string | null
}

export interface EmergencyKitContactItem {
  role: string
  name: string
  note: string
}

export interface EmergencyKitExportInput {
  passphrase: string
  ownerDisplayName: string
  contacts?: EmergencyKitContactItem[]
  handlingInstructions?: string
  includeHoldingsSummary?: boolean
  includeCreditCards?: boolean
}

export interface EmergencyKitStructure {
  schemaVersion: 1
  generatedAt: string
  ownerDisplayName: string
  disclaimer: string
  securityNotice: string
  contacts: EmergencyKitContactItem[]
  handlingInstructions: string
  accounts: Array<{
    institution: string
    accountType: AccountType
    maskedLabel: string
    currency: CurrencyCode
    groupName: string
  }>
  majorHoldings: Array<{
    symbol: string
    name: string
    market: Market
    currency: CurrencyCode
    institution: string
  }>
  creditCards: Array<{
    issuer: string
    cardName: string
    last4: string
    currency: CurrencyCode
    statementDay: number
    repayMode: CreditCardRepayMode
    linkedBankInstitution: string
  }>
  recurringObligations: Array<{
    name: string
    kind: RecurringObligationKind
    dayOfMonth: number
    linkedBankInstitution: string
  }>
}

export interface EmergencyKitExportResult {
  filePath: string
  format: 'encrypted_html'
  sha256Hex: string
  accountCount: number
  holdingCount: number
  cardCount: number
}

export type FirePresetId = 'conservative' | 'balanced' | 'growth' | 'custom'

export interface FireSimulationInput {
  initialWealthMinor: number
  monthlyContributionMinor: number
  targetAnnualExpenseMinor: number
  /** Safe withdrawal rate in bps (e.g. 350 = 3.50%, 400 = 4.00%) */
  safeWithdrawalRateBps: number
  /** Expected nominal annual return in bps (e.g. 700 = 7.00%) */
  expectedAnnualReturnBps: number
  /** Expected annual volatility (std dev) in bps (e.g. 1200 = 12.00%) */
  annualVolatilityBps: number
  /** Expected annual inflation in bps (e.g. 250 = 2.50%) */
  annualInflationBps: number
  /** Simulation horizon in years (1..50) */
  horizonYears: number
  /** Monte Carlo simulation paths (default 1000, capped 100..2000) */
  simulationPaths?: number
  /** Deterministic PRNG seed for reproducible curves */
  seed?: number
}

export interface FireYearPoint {
  year: number
  principalMinor: number
  deterministicNominalMinor: number
  deterministicRealMinor: number
  p10RealMinor: number
  p25RealMinor: number
  p50RealMinor: number
  p75RealMinor: number
  p90RealMinor: number
  fireTargetRealMinor: number
}

export interface FireSimulationResult {
  fireTargetRealMinor: number
  currentProgressRatio: number
  deterministicYearsToFire: number | null
  medianYearsToFire: number | null
  successRateRatio: number
  finalDeterministicRealMinor: number
  finalDeterministicNominalMinor: number
  finalP10RealMinor: number
  finalP50RealMinor: number
  finalP90RealMinor: number
  totalPrincipalMinor: number
  deterministicCompoundGainRealMinor: number
  series: FireYearPoint[]
  simulationPaths: number
  seed: number
}

export const STRESS_SCENARIO_IDS = [
  'cn_hk_selloff',
  'us_tech_drawdown',
  'fx_cny_appreciate',
  'fx_cny_depreciate',
  'stock_bond_double_kill',
  'custom'
] as const

export type StressScenarioId = (typeof STRESS_SCENARIO_IDS)[number]

export interface StressShockConfig {
  scenarioId: StressScenarioId
  name: string
  description: string
  assetClassShockBps: Partial<Record<AssetClass, number>>
  marketShockBps?: Partial<Record<Market, number>>
  fxShockBpsByCurrency?: Partial<Record<CurrencyCode, number>>
}

export interface StressHoldingImpact {
  assetId: string
  symbol: string
  name: string
  assetClass: AssetClass
  market: Market
  currency: CurrencyCode
  currentValueBaseMinor: number
  shockedValueBaseMinor: number
  deltaBaseMinor: number
  deltaRatio: number
  appliedPriceShockBps: number
  appliedFxShockBps: number
}

export interface StressAssetClassImpact {
  assetClass: AssetClass
  currentValueBaseMinor: number
  shockedValueBaseMinor: number
  deltaBaseMinor: number
  deltaRatio: number
}

export interface StressTestResult {
  scenarioId: StressScenarioId
  scenarioName: string
  scenarioDescription: string
  currentTotalAssetsBaseMinor: number
  shockedTotalAssetsBaseMinor: number
  currentLiabilitiesBaseMinor: number
  currentNetWorthBaseMinor: number
  shockedNetWorthBaseMinor: number
  netWorthDeltaBaseMinor: number
  netWorthDeltaRatio: number
  currentAvailableCashBaseMinor: number
  shockedAvailableCashBaseMinor: number
  mandatoryReservedBaseMinor: number
  cashBufferAfterShockBaseMinor: number
  triggersCashShortfall: boolean
  byAssetClass: StressAssetClassImpact[]
  topImpactedHoldings: StressHoldingImpact[]
}

export interface CorrelationAssetDescriptor {
  assetId: string
  instrumentId: string | null
  symbol: string
  name: string
  assetClass: AssetClass
  observationCount: number
}

export interface CorrelationCell {
  assetAId: string
  assetBId: string
  correlation: number | null
  overlapReturns: number
  status: 'ok' | 'insufficient_data'
}

export interface CorrelationPairAlert {
  assetAId: string
  symbolA: string
  nameA: string
  assetBId: string
  symbolB: string
  nameB: string
  correlation: number
  overlapReturns: number
}

export interface AssetCorrelationMatrixResult {
  asOfDate: string
  minOverlapRequired: number
  assets: CorrelationAssetDescriptor[]
  matrix: CorrelationCell[]
  highCorrelationPairs: CorrelationPairAlert[]
  avgPairwiseCorrelation: number | null
  diversificationNote: string
}

export interface StressAndCorrelationBundle {
  stressScenarios: StressShockConfig[]
  stressResult: StressTestResult
  correlation: AssetCorrelationMatrixResult
}

export const RECONCILIATION_DIFF_CATEGORIES = [
  'in_transit_fund',
  'frozen_cash',
  'fx_drift',
  'unrecorded_delta',
  'fee_or_tax',
  'other'
] as const

export type ReconciliationDiffCategory = (typeof RECONCILIATION_DIFF_CATEGORIES)[number]

export interface ReconciliationDiffItem {
  category: ReconciliationDiffCategory
  label: string
  amountBaseMinor: number
  note?: string | null
}

export interface ReconciliationLockRecord {
  id: string
  scope: ViewScope
  groupScopeKey: string
  lockedThroughDate: string // YYYY-MM-DD
  expectedNetWorthBaseMinor: number
  observedNetWorthBaseMinor: number
  diffBaseMinor: number
  explainedBaseMinor: number
  unexplainedBaseMinor: number
  diffItems: ReconciliationDiffItem[]
  note: string | null
  lockedAt: string
  updatedAt: string
}

export interface SetReconciliationLockInput {
  id?: string
  scope: ViewScope
  groupScopeKey?: string
  lockedThroughDate: string
  expectedNetWorthBaseMinor: number
  observedNetWorthBaseMinor: number
  diffItems?: ReconciliationDiffItem[]
  note?: string | null
}

export interface ReconciliationDiffComputation {
  expectedNetWorthBaseMinor: number
  observedNetWorthBaseMinor: number
  diffBaseMinor: number
  explainedBaseMinor: number
  unexplainedBaseMinor: number
  isBalanced: boolean
  byCategory: Record<ReconciliationDiffCategory, number>
}

export interface RetroEditWarning {
  lockId: string
  lockedThroughDate: string
  eventId: string
  eventType: LedgerEventType
  eventDate: string
  createdAt: string
  severity: 'warning' | 'critical'
  reason: string
}

export interface ReconciliationStatusResult {
  scope: ViewScope
  groupScopeKey: string
  asOfDate?: string
  latestLock: ReconciliationLockRecord | null
  allLocks: ReconciliationLockRecord[]
  retroEditWarnings: RetroEditWarning[]
  hasRetroEdits: boolean
  isLockedThroughLatest: boolean
  recommendedNextLockDate: string | null
  expectedNetWorthBaseMinorForDate: number | null
  expectedByAccountForDate: Record<string, number>
}

export const WATERFALL_STEP_KINDS = [
  'opening',
  'net_external_flow',
  'price_gain',
  'fx_gain',
  'income',
  'fee_and_tax',
  'residual',
  'closing'
] as const

export type WaterfallStepKind = (typeof WATERFALL_STEP_KINDS)[number]

export interface ReturnAttributionWaterfallItem {
  assetId: string | null
  symbol: string | null
  label: string
  amountBaseMinor: number
  shareOfStepBps: number | null
}

export interface ReturnAttributionWaterfallStep {
  kind: WaterfallStepKind
  label: string
  signedContributionMinor: number
  amountMinor: number
  runningTotalMinor: number
  expandable: boolean
  breakdown: ReturnAttributionWaterfallItem[]
}

export interface ReturnAttributionWaterfallResult {
  scope: ViewScope
  groupScopeKey: string
  fromDate: string | null
  toDate: string | null
  baseCurrency: CurrencyCode
  openingNetWorthMinor: number
  netExternalFlowMinor: number
  priceGainMinor: number
  fxGainMinor: number
  incomeMinor: number
  /** Positive magnitude of fees and taxes subtracted from net worth change */
  feeAndTaxMinor: number
  residualMinor: number
  closingNetWorthMinor: number
  conservationExact: boolean
  hasScopedHistory: boolean
  openingValuationComplete: boolean
  closingValuationComplete: boolean
  openingBaselineMode: 'established' | 'initial_checkpoint_only' | 'missing'
  calibrationAdjustmentMinor: number
  netChangeMinor: number
  investmentReturnMinor: number
  steps: ReturnAttributionWaterfallStep[]
  status: 'ok' | 'insufficient_data'
  statusReason: string | null
}

export interface DataHealthIssue {
  code:
    | 'missing_price'
    | 'stale_quote'
    | 'missing_fx'
    | 'stale_fx'
    | 'snapshot_gap'
    | 'dirty_snapshots'
    | 'backup_drill_overdue'
    | 'backup_drill_failed'
    | 'retro_edit_after_lock'
  severity: 'warning' | 'critical'
  title: string
  detail: string
  count: number
}

export interface DataHealthSummary {
  asOfDate: string
  grade: DataHealthGrade
  totalTrackedAssets: number
  valuedAssetsCount: number
  valuationCoverageBps: number
  valuationCoveragePct: number
  staleQuoteCount: number
  missingPriceCount: number
  missingFxCount: number
  staleFxCount: number
  snapshotGapCount: number
  dirtySnapshotCount: number
  lastSnapshotDate: string | null
  lastBackupDrillStatus: BackupDrillStatus
  lastBackupDrillAt: string | null
  retroEditWarningCount: number
  issues: DataHealthIssue[]
}

export interface WaterfallAndHealthBundle {
  waterfall: ReturnAttributionWaterfallResult
  dataHealth: DataHealthSummary
}

export const FOUR_BUCKET_IDS = [
  'liquid_cash',
  'stable_income',
  'long_term_growth',
  'mandatory_reserve'
] as const

export type FourBucketId = (typeof FOUR_BUCKET_IDS)[number]

export interface FourBucketHoldingItem {
  key: string
  label: string
  sourceKind: 'cash_account' | 'holding' | 'mandatory_carveout'
  assetId?: string | null
  accountId?: string | null
  assetClass?: AssetClass | null
  valueBaseMinor: number
}

export interface FourBucketItem {
  bucketId: FourBucketId
  name: string
  description: string
  valueBaseMinor: number
  weightBps: number
  itemCount: number
  items: FourBucketHoldingItem[]
}

export interface FourBucketLiquidityResult {
  scope: ViewScope
  groupScopeKey: string
  asOfDate: string
  baseCurrency: CurrencyCode
  totalPositiveAssetsBaseMinor: number
  /** Frozen/restricted cash preserved outside spendable liquid_cash to prevent double counting */
  frozenCashBaseMinor: number
  frozenCashWeightBps: number
  totalLiabilitiesBaseMinor: number
  liabilityHoldingsBaseMinor: number
  netWorthBaseMinor: number
  totalMandatoryObligationsBaseMinor: number
  mandatoryCoveredByCashBaseMinor: number
  mandatoryShortfallBaseMinor: number
  obligationFxComplete: boolean
  mandatoryReserveCoverageComplete: boolean
  /** Null when obligationFxComplete === false to avoid fabricating mixed-FX reserve/investable amounts */
  mandatoryReserveBaseMinor: number | null
  realInvestableCashBaseMinor: number | null
  /** A19 itemized personal investable cash breakdown matching totalCashBase - unsettledObligationsBase - reservedCashBase. */
  investableCashBreakdown?: InvestableCashBreakdown
  conservationExact: boolean
  buckets: FourBucketItem[]
}

export const RISK_FLAG_IDS = [
  'single_concentration',
  'category_concentration',
  'drawdown',
  'stop_loss_or_target',
  'defensive_ai_signal',
  'price_fx_quality'
] as const

export type RiskFlagId = (typeof RISK_FLAG_IDS)[number]

export const RISK_FLAG_STATUSES = ['normal', 'warning', 'alert', 'unavailable'] as const

export type RiskFlagStatus = (typeof RISK_FLAG_STATUSES)[number]

export interface PortfolioRiskFlag {
  id: RiskFlagId
  title: string
  status: RiskFlagStatus
  metricText: string
  thresholdText: string
  detail: string
  affectedSymbols: string[]
}

export interface ExposureBucketItem {
  key: string
  label: string
  valueBaseMinor: number
  weightBps: number
  holdingCount: number
}

export interface PortfolioRiskExposureResult {
  scope: ViewScope
  groupScopeKey: string
  asOfDate: string
  baseCurrency: CurrencyCode
  overallStatus: RiskFlagStatus
  valuationComplete: boolean
  fxQualityComplete: boolean
  totalValuedAssetsBaseMinor: number
  flags: PortfolioRiskFlag[]
  marketExposure: ExposureBucketItem[]
  currencyExposure: ExposureBucketItem[]
  assetClassExposure: ExposureBucketItem[]
}

export const BEHAVIOR_HORIZONS = ['5d', '20d', '60d'] as const

export type BehaviorHorizonKey = (typeof BEHAVIOR_HORIZONS)[number]

export interface BehaviorTradeOutcomeSummary {
  horizon: BehaviorHorizonKey
  sampleCount: number
  evaluatedCount: number
  avgReturnBps: number | null
  winRateBps: number | null
  chaseEntryCount: number
  chaseAvgReturnBps: number | null
}

export interface BehaviorTagMatrixCell {
  emotionTag: string
  strategyTag: string
  tradeCount: number
  buyCount: number
  sellCount: number
  evaluated20dCount: number
  avg20dReturnBps: number | null
  winRate20dBps: number | null
}

export interface BehaviorFrictionAudit {
  totalTrades: number
  buyCount: number
  sellCount: number
  journalCoveragePct: number
  totalFeeAndTaxBaseMinor: number
  feeDragBps: number | null
  chaseBuyRatioPct: number | null
  soldEarlyRatioPct: number | null
  avgHoldingDaysEstimate: number | null
  adjustmentMismatchCount?: number
}

export interface TradingBehaviorReviewRequest {
  scope?: ViewScope
  groupScopeKey?: string
  asOfDate?: string
  fromDate?: string
  toDate?: string
}

export interface TradingBehaviorReviewResult {
  asOfDate: string
  scope: ViewScope
  baseCurrency: CurrencyCode
  buyOutcomes: Record<BehaviorHorizonKey, BehaviorTradeOutcomeSummary>
  sellRegretOutcomes: Record<BehaviorHorizonKey, BehaviorTradeOutcomeSummary>
  tagMatrix: BehaviorTagMatrixCell[]
  frictionAudit: BehaviorFrictionAudit
  topInsights: string[]
  adjustmentMismatchCount?: number
  computedAt: string
}

export type {
  AnnualAttributionExternalCashflowInput,
  AnnualAttributionFormatOptions,
  AnnualAttributionHoldingInput,
  AnnualAttributionPeriod,
  AnnualAttributionReport,
  AnnualAttributionSnapshotInput,
  AnnualAttributionTransactionInput,
  AnnualAttributionTxType,
  AnnualReportMarketGroup,
  ClosedFifoLotDetail,
  ComputeAnnualAttributionInput,
  ComputeRebalanceExecutionProgressInput,
  FxCurrencyAttributionItem,
  MarketRealizedPnlSummary,
  RealizedPnlAndTaxSummary,
  RebalanceBucketHoldingInput,
  RebalanceBucketProgress,
  RebalanceBucketStatus,
  RebalanceBucketTargetInput,
  RebalanceExecutionProgressReport,
  RebalanceRecentTradeInput,
  WashSaleFlag
} from '../../engine/annualAttribution'

// ---------------------------------------------------------------------------
// v1.9.5 Saved Custom CSV Mapping Profiles, Portable Readable ZIP Export,
// Unified Health Center & Portfolio Time Machine
// ---------------------------------------------------------------------------

export interface CustomCsvMappingProfile {
  id: string
  name: string
  mapping: Partial<CsvColumnMapping>
  feeHandling: ImportFeeHandling
  defaultCurrency: CurrencyCode
  updatedAt: string
}

export interface SaveCustomCsvMappingInput {
  id?: string
  name: string
  mapping: Partial<CsvColumnMapping>
  feeHandling?: ImportFeeHandling
  defaultCurrency?: CurrencyCode
}

export interface DeleteCustomCsvMappingInput {
  id: string
}

export interface PortableDataBundleExportInput {
  outputPath?: string
}

export interface PortableDataBundleExportResult {
  filePath: string
  sizeBytes: number
  entryCount: number
  entries: string[]
  exportedAt: string
}

export const HEALTH_CENTER_CATEGORIES = [
  'prices',
  'fx',
  'transfers',
  'accounts',
  'xray'
] as const

export type HealthCenterCategory = (typeof HEALTH_CENTER_CATEGORIES)[number]

export const HEALTH_CENTER_SEVERITIES = ['critical', 'warn', 'info'] as const

export type HealthCenterSeverity = (typeof HEALTH_CENTER_SEVERITIES)[number]

export type HealthCenterFixActionType =
  | 'refresh_quotes'
  | 'refresh_fx'
  | 'open_transfer_review'
  | 'open_accounts'
  | 'open_xray'
  | 'open_settings'
  | 'navigate'

export interface HealthCenterFixAction {
  type: HealthCenterFixActionType
  targetView?:
    | 'overview'
    | 'holdings'
    | 'rebalance'
    | 'obligations'
    | 'journal'
    | 'alerts'
    | 'intel'
    | 'settings'
  targetTab?: string
  targetId?: string
}

export interface HealthCenterIssue {
  id: string
  category: HealthCenterCategory
  severity: HealthCenterSeverity
  titleKey: string
  messageKey: string
  params: Record<string, string | number>
  fixAction: HealthCenterFixAction
  dismissed: boolean
}

export interface HealthCenterCategoryCounts {
  prices: number
  fx: number
  transfers: number
  accounts: number
  xray: number
}

export interface HealthCenterSummary {
  generatedAt: string
  totalActiveCount: number
  criticalCount: number
  warnCount: number
  infoCount: number
  dismissedCount: number
  countsByCategory: HealthCenterCategoryCounts
  issues: HealthCenterIssue[]
}

export interface DismissHealthIssueInput {
  issueId: string
}

export interface RestoreHealthIssueInput {
  issueId: string
}

export interface GetHoldingsAsOfDateInput {
  asOfDate: string // YYYY-MM-DD
  scope?: ViewScope
  groupScopeKey?: string
}

export interface TimeMachineHoldingItem {
  assetId: string
  accountId: string
  accountName: string
  symbol: string
  name: string
  market: Market
  assetClass: AssetClass
  currency: CurrencyCode
  quantityScaled: number
  avgCostUnitPriceScaled: number
  costBasisMinor: number
  costBasisBaseMinor: number
  marketPriceScaled: number | null
  priceSource: string | null
  priceDate: string | null
  marketValueMinor: number | null
  marketValueBaseMinor: number | null
  unrealizedPnlBaseMinor: number | null
  returnRatioBps: number | null
  weightBps: number | null
  missingPrice: boolean
  missingFx: boolean
}

export interface TimeMachineHoldingsResult {
  asOfDate: string
  scope: ViewScope
  groupScopeKey: string
  baseCurrency: CurrencyCode
  totalMarketValueBaseMinor: number
  totalCostBasisBaseMinor: number
  totalCashBaseMinor: number
  totalNetWorthBaseMinor: number
  missingPriceCount: number
  missingFxCurrencies: CurrencyCode[]
  holdings: TimeMachineHoldingItem[]
}
