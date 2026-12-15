// Wealth Planning, Activities Explorer, After-Tax Income Forecast, Portfolio X-Ray,
// Core Holdings Correlation, Fees Drag & Persistent AI Copilot Types (Schema v11, v1.9.0).

import type { CurrencyCode, Market, ViewScope } from './core'
import type { LedgerEventRecord, LedgerEventType, LedgerEventWithEntries } from './portfolio'

// ---------------------------------------------------------------------------
// 1. Wealth Goals & FIRE Projections
// ---------------------------------------------------------------------------

export const WEALTH_GOAL_CATEGORIES = [
  'emergency',
  'home',
  'education',
  'fire',
  'custom'
] as const

export type WealthGoalCategory = (typeof WEALTH_GOAL_CATEGORIES)[number]

export const WEALTH_GOAL_STATUSES = ['on_track', 'at_risk', 'off_track'] as const

export type WealthGoalStatus = (typeof WEALTH_GOAL_STATUSES)[number]

export interface WealthGoalRecord {
  id: string
  name: string
  category: WealthGoalCategory
  targetAmountMinor: number
  currency: CurrencyCode
  targetDate: string // YYYY-MM-DD
  linkedAccountIds: string[]
  linkedGroupId: string | null
  monthlyContributionMinor: number
  expectedAnnualReturnBps: number
  notes: string | null
  archived: boolean
  createdAt: string
  updatedAt: string
}

export interface UpsertWealthGoalInput {
  id?: string
  name: string
  category: WealthGoalCategory
  targetAmountMinor: number
  currency: CurrencyCode
  targetDate: string // YYYY-MM-DD
  linkedAccountIds?: string[]
  linkedGroupId?: string | null
  monthlyContributionMinor?: number
  expectedAnnualReturnBps?: number
  notes?: string | null
  archived?: boolean
}

export interface GoalProjectionPoint {
  monthIndex: number
  date: string // YYYY-MM-DD
  yearLabel: string
  conservativeMinor: number
  baseMinor: number
  optimisticMinor: number
  targetAmountMinor: number
}

export interface WealthGoalProgress {
  goal: WealthGoalRecord
  currentFundedMinor: number
  currentFundedBaseMinor: number
  targetAmountBaseMinor: number
  progressPct: number
  remainingMinor: number
  monthsRemaining: number
  status: WealthGoalStatus
  projectedEndConservativeMinor: number
  projectedEndBaseMinor: number
  projectedEndOptimisticMinor: number
  requiredMonthlyContributionMinor: number
  monthlyGapMinor: number
  conservativeReturnBps: number
  baseReturnBps: number
  optimisticReturnBps: number
  trajectory: GoalProjectionPoint[]
}

// ---------------------------------------------------------------------------
// 2. Annual Contribution / Tax Limits
// ---------------------------------------------------------------------------

export const CONTRIBUTION_LIMIT_CATEGORIES = [
  'cn_pension',
  'us_ira',
  'us_401k',
  'hk_mpf',
  'custom'
] as const

export type ContributionLimitCategory = (typeof CONTRIBUTION_LIMIT_CATEGORIES)[number]

export interface ContributionLimitRecord {
  id: string
  name: string
  taxYear: number
  category: ContributionLimitCategory
  annualLimitMinor: number
  contributedMinor: number
  remainingMinor: number
  progressPct: number
  currency: CurrencyCode
  linkedAccountId: string | null
  notes: string | null
  updatedAt: string
}

export interface UpsertContributionLimitInput {
  id?: string
  name: string
  taxYear: number
  category: ContributionLimitCategory
  annualLimitMinor: number
  contributedMinor?: number
  currency: CurrencyCode
  linkedAccountId?: string | null
  notes?: string | null
}

// ---------------------------------------------------------------------------
// 3. Recurring SIP / DCA Plans
// ---------------------------------------------------------------------------

export const SIP_FREQUENCIES = ['weekly', 'biweekly', 'monthly'] as const

export type SipFrequency = (typeof SIP_FREQUENCIES)[number]

export interface SipPlanRecord {
  id: string
  assetId: string
  accountId: string
  assetSymbol: string
  assetName: string
  accountName: string
  amountMinor: number
  currency: CurrencyCode
  frequency: SipFrequency
  dayOfPeriod: number
  nextRunDate: string // YYYY-MM-DD
  active: boolean
  note: string | null
  lastExecutedAt: string | null
  createdAt: string
  updatedAt: string
}

export interface UpsertSipPlanInput {
  id?: string
  assetId: string
  accountId: string
  amountMinor: number
  currency: CurrencyCode
  frequency: SipFrequency
  dayOfPeriod: number
  nextRunDate?: string
  active?: boolean
  note?: string | null
}

export interface ExecuteSipPlanInput {
  planId: string
  executionDate?: string // YYYY-MM-DD
  unitPriceScaled?: number | null
  feeMinor?: number
  linkCashAccount?: boolean
  note?: string | null
}

export interface ExecuteSipPlanResult {
  plan: SipPlanRecord
  event: LedgerEventWithEntries
  previousNextRunDate: string
  newNextRunDate: string
}

// ---------------------------------------------------------------------------
// 4. Dividend Withholding Tax Rules & After-Tax Income Forecast
// ---------------------------------------------------------------------------

export const DIVIDEND_TAX_SCOPE_KINDS = ['market', 'symbol'] as const

export type DividendTaxScopeKind = (typeof DIVIDEND_TAX_SCOPE_KINDS)[number]

export interface DividendTaxRuleRecord {
  id: string
  scopeKind: DividendTaxScopeKind
  scopeKey: string
  withholdingBps: number
  updatedAt: string
}

export interface UpsertDividendTaxRuleInput {
  id?: string
  scopeKind: DividendTaxScopeKind
  scopeKey: string
  withholdingBps: number
}

export interface AfterTaxMonthlyIncomeBucket {
  month: string // YYYY-MM
  grossMinor: number
  taxMinor: number
  netMinor: number
}

export interface AfterTaxHoldingIncomeItem {
  assetId: string
  symbol: string
  name: string
  market: Market
  currency: CurrencyCode
  trailingGrossMinor: number
  projectedGrossMinor: number
  withholdingBps: number
  taxRuleSource: 'symbol' | 'market' | 'default_zero'
  taxMinor: number
  netMinor: number
  costBasisBaseMinor: number
  netYieldOnCostPct: number | null
}

export interface AfterTaxIncomeForecastResult {
  asOfDate: string
  baseCurrency: CurrencyCode
  totalGross12mBaseMinor: number
  totalTax12mBaseMinor: number
  totalNet12mBaseMinor: number
  effectiveWithholdingBps: number
  portfolioNetYieldOnCostPct: number | null
  monthly: AfterTaxMonthlyIncomeBucket[]
  holdings: AfterTaxHoldingIncomeItem[]
  appliedRules: DividendTaxRuleRecord[]
}

// ---------------------------------------------------------------------------
// 5. Activities Explorer (Unified Ledger Search, Filter, Batch Tag, Reversal)
// ---------------------------------------------------------------------------

export interface ListLedgerActivitiesInput {
  accountId?: string
  assetId?: string
  eventTypes?: LedgerEventType[]
  dateFrom?: string // YYYY-MM-DD
  dateTo?: string // YYYY-MM-DD
  search?: string
  tag?: string
  includeReversed?: boolean
  limit?: number
  offset?: number
}

export interface LedgerActivityItem {
  eventId: string
  eventType: LedgerEventType
  eventDate: string
  seqInDay: number
  accountId: string | null
  accountName: string | null
  assetId: string | null
  symbol: string | null
  assetName: string | null
  market: Market | null
  quantityDeltaScaled: number | null
  unitPriceScaled: number | null
  grossAmountMinor: number
  feeMinor: number
  taxMinor: number
  netCashDeltaMinor: number | null
  baseAmountMinor: number
  currency: CurrencyCode
  source: LedgerEventRecord['source']
  note: string | null
  tags: string[]
  reversesEventId: string | null
  isReversed: boolean
  canReverse: boolean
  createdAt: string
}

export interface ListLedgerActivitiesResult {
  items: LedgerActivityItem[]
  totalCount: number
  allTags: string[]
  limit: number
  offset: number
}

export interface BatchTagActivitiesInput {
  eventIds: string[]
  tags: string[]
  mode: 'add' | 'replace'
}

export interface BatchTagActivitiesResult {
  updatedCount: number
  updatedEventIds: string[]
}

export interface ReverseLedgerActivityInput {
  eventId: string
  reason?: string | null
}

export interface EditLedgerActivityInput {
  eventId: string
  eventDate?: string
  quantityScaled?: number | null
  unitPriceScaled?: number | null
  amountMinor?: number | null
  feeMinor?: number | null
  taxMinor?: number | null
  note?: string | null
  reason?: string | null
}

export interface EditLedgerActivityResult {
  reversedEventId: string
  newEventId: string
  originalEventId: string
}

// ---------------------------------------------------------------------------
// 5b. Monthly & Yearly Return Calendar (v1.9.4)
// ---------------------------------------------------------------------------

export interface GetReturnCalendarInput {
  year?: number
  month?: number
  scope?: ViewScope
  groupScopeKey?: string
}

export interface ReturnCalendarDayItem {
  date: string // YYYY-MM-DD
  day: number // 1..31
  weekday: number // 1..7 (Mon=1..Sun=7)
  hasData: boolean
  pnlBaseMinor: number | null
  returnPct: number | null
  netWorthBaseMinor: number | null
  cashFlowBaseMinor: number
}

export interface ReturnCalendarMonthItem {
  month: number // 1..12
  monthKey: string // YYYY-MM
  hasData: boolean
  pnlBaseMinor: number | null
  returnPct: number | null
  positiveDays: number
  negativeDays: number
  flatDays: number
}

export interface ReturnCalendarExtremeDay {
  date: string
  pnlBaseMinor: number
  returnPct: number | null
}

export interface ReturnCalendarMonthSummary {
  totalPnlBaseMinor: number
  returnPct: number | null
  positiveDays: number
  negativeDays: number
  flatDays: number
  winRatePct: number | null
  bestDay: ReturnCalendarExtremeDay | null
  worstDay: ReturnCalendarExtremeDay | null
}

export interface ReturnCalendarYearSummary {
  totalPnlBaseMinor: number
  returnPct: number | null
  positiveDays: number
  negativeDays: number
  winRatePct: number | null
}

export interface ReturnCalendarResult {
  year: number
  month: number // 1..12
  currency: CurrencyCode
  scope: ViewScope
  availableYears: number[]
  days: ReturnCalendarDayItem[]
  months: ReturnCalendarMonthItem[]
  monthSummary: ReturnCalendarMonthSummary
  yearSummary: ReturnCalendarYearSummary
}

// ---------------------------------------------------------------------------
// 6. Portfolio X-Ray Health Checklist, Correlation Matrix & Fees Drag
// ---------------------------------------------------------------------------

export const PORTFOLIO_XRAY_CHECK_IDS = [
  'single_holding_concentration',
  'single_currency_concentration',
  'cash_buffer_30d',
  'missing_fx_rates',
  'stale_quotes',
  'high_fee_drag',
  'wash_sale_risk',
  'upcoming_obligations_pressure'
] as const

export type PortfolioXrayCheckId = (typeof PORTFOLIO_XRAY_CHECK_IDS)[number]

export type PortfolioXrayCheckStatus = 'pass' | 'warn' | 'fail'

export type PortfolioXrayActionView =
  | 'overview'
  | 'holdings'
  | 'rebalance'
  | 'obligations'
  | 'journal'
  | 'alerts'
  | 'intel'
  | 'settings'

export interface PortfolioXrayCheck {
  id: PortfolioXrayCheckId
  status: PortfolioXrayCheckStatus
  metricValue: number | null
  metricUnit: 'pct' | 'bps' | 'count' | 'days' | 'ratio'
  metricDisplay: string
  affectedSymbols: string[]
  detailParams: Record<string, string | number>
  actionView: PortfolioXrayActionView
  actionTab: string | null
}

export interface PortfolioXrayResult {
  asOfDate: string
  scope: ViewScope
  groupScopeKey: string
  score: number
  passCount: number
  warnCount: number
  failCount: number
  checks: PortfolioXrayCheck[]
}

export interface WealthCorrelationHolding {
  assetId: string
  instrumentId: string | null
  symbol: string
  name: string
  market: Market
  weightBps: number
  observationCount: number
}

export interface WealthCorrelationCell {
  rowAssetId: string
  colAssetId: string
  correlation: number | null
  overlapDays: number
  sufficientData: boolean
}

export interface WealthCorrelationMatrixResult {
  asOfDate: string
  minOverlapDays: number
  holdings: WealthCorrelationHolding[]
  cells: WealthCorrelationCell[]
  matrix: Array<Array<number | null>>
  highCorrelationPairs: Array<{
    symbolA: string
    symbolB: string
    correlation: number
    overlapDays: number
  }>
  averageOffDiagonalCorrelation: number | null
}

export interface FeesDragBreakdownItem {
  key: string
  label: string
  secondaryLabel: string | null
  feesBaseMinor: number
  taxesBaseMinor: number
  totalFrictionBaseMinor: number
  eventCount: number
}

export interface FeesDragSummaryResult {
  asOfDate: string
  baseCurrency: CurrencyCode
  fromDate: string | null
  toDate: string | null
  totalFeesBaseMinor: number
  totalTaxesBaseMinor: number
  totalFrictionBaseMinor: number
  grossGainBaseMinor: number
  netGainBaseMinor: number
  dragPctOfGrossGain: number | null
  dragBpsOfPortfolioValue: number | null
  byAccount: FeesDragBreakdownItem[]
  byAsset: FeesDragBreakdownItem[]
}

// ---------------------------------------------------------------------------
// 7. Persistent AI Copilot Threads & Messages
// ---------------------------------------------------------------------------

export const COPILOT_MESSAGE_ROLES = ['user', 'assistant'] as const

export type CopilotMessageRole = (typeof COPILOT_MESSAGE_ROLES)[number]

export interface CopilotThreadRecord {
  id: string
  title: string
  contextScope: string
  messageCount: number
  createdAt: string
  updatedAt: string
}

export interface CopilotMessageRecord {
  id: string
  threadId: string
  role: CopilotMessageRole
  content: string
  provider: string | null
  modelLabel: string | null
  proposedActionsJson: string | null
  citedSymbols: string[]
  createdAt: string
}

export interface CreateCopilotThreadInput {
  title?: string
  contextScope?: string
}

export interface AppendCopilotMessageInput {
  threadId: string
  role: CopilotMessageRole
  content: string
  provider?: string | null
  modelLabel?: string | null
  proposedActionsJson?: string | null
  citedSymbols?: string[]
}

// ---------------------------------------------------------------------------
// 8. Cross-Account Transfer Matching & Atomic Linking (v1.9.5)
// ---------------------------------------------------------------------------

export interface UnmatchedTransferCandidateLeg {
  eventId: string
  eventType: string
  eventDate: string
  accountId: string
  accountName: string | null
  currency: CurrencyCode
  amountMinor: number
  note: string | null
}

export interface UnmatchedTransferPair {
  pairId: string
  outflowLeg: UnmatchedTransferCandidateLeg
  inflowLeg: UnmatchedTransferCandidateLeg
  currency: CurrencyCode
  amountMinor: number
  dayGap: number
  confidenceScore: number // 0..100
  warnings: string[]
}

export interface ScanUnmatchedTransfersInput {
  maxDayGap?: number
}

export interface ScanUnmatchedTransfersResult {
  scannedAt: string
  pairs: UnmatchedTransferPair[]
  totalCandidateEvents: number
}

export interface LinkTransferPairInput {
  outflowEventId: string
  inflowEventId: string
  note?: string | null
}

export interface LinkTransferPairsInput {
  pairs: LinkTransferPairInput[]
}

export interface LinkedTransferPairReceipt {
  transferPairId: string
  outflowEventId: string
  inflowEventId: string
  reversedOutflowEventId: string
  reversedInflowEventId: string
  transferEventId: string
  amountMinor: number
  currency: CurrencyCode
  eventDate: string
}

export interface LinkTransferPairsResult {
  linkedCount: number
  preWriteBackupPath: string | null
  receipts: LinkedTransferPairReceipt[]
}
