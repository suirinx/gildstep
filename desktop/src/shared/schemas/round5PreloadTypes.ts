// Round 5/6 Shared Preload & Strict Typed IPC Contract Types (`window.gildstepRound5`).
// Pure TypeScript types + channel constants (ZERO Electron, DOM, SQLite, or Node-FS dependencies).
// Consumed by `desktop/src/preload/index.ts`, `desktop/src/main/ipc/registerRound5Ipc.ts`,
// and `@desktop-app`'s renderer views.
//
// Round 6 Wave 1 updates:
// - Social Sentiment channels & types completely removed (-3 channels)
// - Safe allowlisted `OPEN_PUBLIC_URL` channel added (+1 channel -> 48 Round 5/6 channels, 396 total!)
// - ZERO `IpcResult<unknown>` remaining — EVERY method returns a strict concrete typed interface!

import type { CurrencyCode, Market, MarketDataSourcePreference } from '../types/domain'
import type { IpcResult } from '../types/ipc'
import type { DataCredibilityMetadata, DataQualityLevel } from '../engine/dataCredibility'
import type {
  GroupedSquarifiedTreemapResult
} from '../engine/squarifiedTreemap'
import type {
  CompanyMatchMode,
  DirectionDiscoveryRankedFund,
  FindFundsByCompaniesResult,
  FindFundsByDirectionResult,
  FundDiscoveryDirection,
  FundDiscoveryQuotaFilter,
  FundDiscoverySortBy,
  FundDiscoveryType,
  MultiQuarterFundEvolutionResult,
  TenFundOverlapComparisonResult
} from '../engine/fundDiscoveryEngine'
import type {
  MonthlyMatrixBenchmarkSymbol,
  MonthlyReturnsMatrixResult
} from '../engine/marketIntelligencePack'
import type {
  CanonicalMarketSessionState,
  UnifiedMarketQuoteSnapshot
} from '../engine/marketQuoteNormalizer'
import type {
  CalibrationEvaluationResult
} from '../engine/valuationCalibrationEngine'
import type {
  AlertHysteresisRuleRecord,
  DailyBriefRecord,
  DisclosureInboxItemRecord,
  DisclosureSubscriptionRecord,
  EstimateCalibrationPersistedRecord,
  IndependentQdiiQuotaRow,
  MarketWatchlistPersistedRecord,
  RealCalendarEventRecord,
  RecurringSipPlanRecord,
  UiCustomizationPreferences,
  ValuationSnapshotPersistedRecord
} from './round5Contracts'

export const ROUND5_IPC_CHANNELS = {
  // Prediction Markets (Polymarket read-only)
  PREDICTION_FETCH_LIST: 'round5:prediction:fetchList',
  PREDICTION_FETCH_HISTORY: 'round5:prediction:fetchHistory',
  PREDICTION_TOGGLE_BOOKMARK: 'round5:prediction:toggleBookmark',
  PREDICTION_LIST_BOOKMARKS: 'round5:prediction:listBookmarks',

  // Safe Allowlisted External Public URL Opener (Round 6)
  OPEN_PUBLIC_URL: 'round5:openPublicUrl',

  // Disclosures (13F / Form 4 / PTR / Subscriptions / Inbox)
  DISCLOSURE_FETCH_13F_DIRECTORY: 'round5:disclosure:fetch13fDirectory',
  DISCLOSURE_FETCH_13F_DETAIL: 'round5:disclosure:fetch13fDetail',
  DISCLOSURE_ADD_CUSTOM_CIK: 'round5:disclosure:addCustomCik',
  DISCLOSURE_FETCH_FORM4_DIRECTORY: 'round5:disclosure:fetchForm4Directory',
  DISCLOSURE_FETCH_FORM4_ACTIVITY: 'round5:disclosure:fetchForm4Activity',
  DISCLOSURE_FETCH_PTR_DIRECTORY: 'round5:disclosure:fetchPtrDirectory',
  DISCLOSURE_IMPORT_PTR_FILE: 'round5:disclosure:importPtrFile',
  DISCLOSURE_FETCH_CONGRESS_MEMBER_DETAIL: 'round5:fetchCongressMemberDetail',
  DISCLOSURE_TOGGLE_SUBSCRIPTION: 'round5:disclosure:toggleSubscription',
  DISCLOSURE_LIST_SUBSCRIPTIONS: 'round5:disclosure:listSubscriptions',
  DISCLOSURE_LIST_INBOX: 'round5:disclosure:listInbox',
  DISCLOSURE_MARK_INBOX_READ: 'round5:disclosure:markInboxRead',
  DISCLOSURE_CHECK_UPDATES_NOW: 'round5:disclosure:checkUpdatesNow',

  // Real Calendar
  CALENDAR_FETCH_WITH_RELEVANCE: 'round5:calendar:fetchWithRelevance',
  CALENDAR_FETCH_US_TOP50_EARNINGS: 'round5:fetchUsTop50Earnings',

  // Market Feeds (Categorized Indices, Overnight Quotes, CNN 1Y F&G, 8-Dim Sentiment Cockpit, Monthly Matrix, Heatmap, Source Switcher)
  MARKET_GET_SOURCE_PREF: 'round5:getMarketDataSourcePreference',
  MARKET_SET_SOURCE_PREF: 'round5:setMarketDataSourcePreference',
  MARKET_PROBE_SOURCES: 'round5:probeMarketDataSources',
  FEED_FETCH_CATEGORIZED_INDICES: 'round5:feed:fetchCategorizedIndices',
  FEED_FETCH_OVERNIGHT_QUOTES: 'round5:feed:fetchOvernightQuotes',
  FEED_FETCH_FEAR_GREED_TREND: 'round5:feed:fetchFearGreedTrend',
  FEED_FETCH_US_SENTIMENT_COCKPIT: 'round5:fetchUsSentimentCockpit',
  FEED_FETCH_XNDX_MATRIX: 'round5:feed:fetchXndxMatrix',
  FEED_FETCH_HEATMAP_WITH_MARKET_CAP: 'round5:feed:fetchHeatmapWithMarketCap',

  // Fund Discovery & Single-Fund Full/Multi-Quarter Holdings
  FUND_FETCH_FULL_HOLDINGS: 'round5:fund:fetchFullHoldings',
  FUND_FETCH_QUARTERLY_HISTORY: 'round5:fund:fetchQuarterlyHistory',
  FUND_FIND_BY_DIRECTION: 'round5:fund:findByDirection',
  FUND_FIND_BY_COMPANIES: 'round5:fund:findByCompanies',
  FUND_COMPARE_UP_TO_TEN: 'round5:fund:compareUpToTen',

  // Calibration & Diagnostics
  CALIBRATION_RECORD_SNAPSHOT: 'round5:calibration:recordValuationSnapshot',
  CALIBRATION_GET_DEVIATION_REVIEW: 'round5:calibration:getDeviationReview',
  CALIBRATION_TOGGLE_FUND: 'round5:calibration:toggleFundCalibration',
  CALIBRATION_GET_DIAGNOSTICS: 'round5:calibration:getDiagnostics',

  // Auto-SIP
  SIP_LIST_PLANS: 'round5:sip:listPlans',
  SIP_UPSERT_PLAN: 'round5:sip:upsertPlan',
  SIP_DELETE_PLAN: 'round5:sip:deletePlan',
  SIP_SETTLE_DUE_PLANS: 'round5:sip:settleDuePlans',

  // Portfolio Risk Backtest
  RISK_RUN_BACKTEST: 'round5:risk:runBacktest',

  // Pro Alerts, Daily Brief & Watchlist
  ALERTS_LIST_RULES: 'round5:alerts:listRules',
  ALERTS_UPSERT_RULE: 'round5:alerts:upsertRule',
  ALERTS_DELETE_RULE: 'round5:alerts:deleteRule',
  ALERTS_EVALUATE_DRAWDOWN: 'round5:alerts:evaluateDrawdownAlerts',
  ALERTS_EVALUATE_QUOTA: 'round5:alerts:evaluateQuotaAlerts',
  BRIEF_GENERATE_DAILY: 'round5:brief:generateDailyBrief',
  BRIEF_LIST_DAILY: 'round5:brief:listDailyBriefs',
  WATCHLIST_LIST: 'round5:watchlist:list',
  WATCHLIST_SAVE_ORDER: 'round5:watchlist:saveOrder',

  // UI Customization
  UI_GET_CUSTOMIZATION: 'round5:ui:getCustomization',
  UI_SAVE_CUSTOMIZATION: 'round5:ui:saveCustomization'
} as const

export type Round5IpcChannel = (typeof ROUND5_IPC_CHANNELS)[keyof typeof ROUND5_IPC_CHANNELS]

// ---------------------------------------------------------------------------
// Shared Market Feed DTOs
// ---------------------------------------------------------------------------

export type ExtendedMarketSessionState = 'PRE' | 'REGULAR' | 'POST' | 'OVERNIGHT' | 'CLOSED' | 'UNKNOWN'

export interface OvernightQuoteItem {
  symbol: string
  currency: CurrencyCode | string
  sessionState: ExtendedMarketSessionState
  regularMarketPrice: number | null
  previousClose: number | null
  preMarketPrice: number | null
  postMarketPrice: number | null
  overnightPrice: number | null
  activeReferencePrice: number | null
  activeChangeBps: number | null
  /** Explicit flag indicating overnight feed unavailable and honestly degraded to extended/regular close. */
  degradedFromOvernight: boolean
  degradedReasonZh: string | null
  degradedReasonEn: string | null
  observedAt: string | null
  credibility: DataCredibilityMetadata
}

export interface OvernightQuotesBundle {
  quotes: OvernightQuoteItem[]
  qdiiOvernightReferenceBps: number | null
  fetchedAt: string
  credibility: DataCredibilityMetadata
}

export type FearGreedZoneId = 'extreme_fear' | 'fear' | 'neutral' | 'greed' | 'extreme_greed'

export interface FearGreedHistoryPoint {
  date: string // YYYY-MM-DD in America/New_York market date
  score: number
  zone: FearGreedZoneId
  ratingLabel: string
}

export interface FearGreedSubIndicator {
  id: string
  nameZh: string
  nameEn: string
  score: number | null
  zone: FearGreedZoneId | null
  ratingLabel: string | null
  timestampIso: string | null
}

export interface FearGreedTrendResult {
  currentScore: number | null
  currentZone: FearGreedZoneId | null
  oneDayAgoScore: number | null
  oneWeekAgoScore: number | null
  oneMonthAgoScore: number | null
  oneYearAgoScore: number | null
  subIndicators: FearGreedSubIndicator[]
  points: FearGreedHistoryPoint[]
  sourceKind: 'cnn_historical' | 'real_market_bars_proxy' | 'cached_last_known' | 'unavailable'
  isCachedFallback?: boolean
  cachedFromFetchedAt?: string | null
  fetchedAt: string
  credibility: DataCredibilityMetadata
}

export type IndexReturnMethodology = 'TOTAL_RETURN' | 'PRICE_RETURN' | 'ETF_ADJUSTED_TOTAL_RETURN'
export type MonthlyMatrixWindow = '5Y' | '10Y' | '20Y' | 'ALL'

export interface XndxMatrixEntry {
  symbol: MonthlyMatrixBenchmarkSymbol
  methodology: IndexReturnMethodology
  matrix: MonthlyReturnsMatrixResult | null
  credibility: DataCredibilityMetadata
}

export interface XndxMatrixBundle {
  primarySymbol: MonthlyMatrixBenchmarkSymbol
  window: MonthlyMatrixWindow
  primary: XndxMatrixEntry
  comparisons: XndxMatrixEntry[]
  fetchedAt: string
}

export type MarketDataSourceProbeId =
  | 'yahoo'
  | 'tencent'
  | 'eastmoney'
  | 'sec_edgar'
  | 'nasdaq'
  | 'cnn'

export interface MarketDataSourceProbeItem {
  id: MarketDataSourceProbeId
  nameZh: string
  nameEn: string
  endpointUrl: string
  ok: boolean
  httpStatus: number | null
  latencyMs: number
  errorMessage: string | null
  checkedAt: string
}

export interface MarketDataSourceProbeResult {
  preference: MarketDataSourcePreference
  sources: MarketDataSourceProbeItem[]
  checkedAt: string
}

export type UsSentimentDimensionId =
  | 'cnn_fear_greed'
  | 'vix'
  | 'vix_term'
  | 'skew'
  | 'credit_risk'
  | 'us10y'
  | 'spx_ma200'
  | 'crypto_fng'

export type UsSentimentTone =
  | 'extreme_fear'
  | 'fear'
  | 'neutral'
  | 'greed'
  | 'extreme_greed'
  | 'calm'
  | 'warning'
  | 'danger'
  | 'unavailable'

export interface UsMarketSentimentHistoryPoint {
  date: string
  value: number
}

export interface UsMarketSentimentDimensionDto {
  id: UsSentimentDimensionId
  nameZh: string
  nameEn: string
  unit: string
  currentValue: number | null
  prevClose: number | null
  changePct: number | null
  percentile1Y: number | null
  statusLabelZh: string
  statusLabelEn: string
  tone: UsSentimentTone
  source: string
  history: UsMarketSentimentHistoryPoint[]
  subIndicators?: FearGreedSubIndicator[]
  unavailableReasonZh: string | null
  unavailableReasonEn: string | null
  credibility: DataCredibilityMetadata
}

export interface UsMarketSentimentCockpitDto {
  dimensions: UsMarketSentimentDimensionDto[]
  availableCount: number
  totalCount: number
  fetchedAt: string
  credibility: DataCredibilityMetadata
}

export type MarketIndexDirectoryCategory = 'us_broad' | 'us_sectors' | 'index_futures' | 'global'
export type IndexMarketRegionTag = 'US' | 'CN' | 'HK' | 'JP' | 'EU' | 'UK'

export interface CategorizedMarketIndexRow {
  symbol: string
  nameZh: string
  nameEn: string
  category: MarketIndexDirectoryCategory
  market: IndexMarketRegionTag
  currency: CurrencyCode
  isReferenceFuturesOnly: boolean
  price: number | null
  previousClose: number | null
  changeBps: number | null
  fiftyTwoWeekHigh: number | null
  drawdownFrom52wPeakBps: number | null
  marketState: CanonicalMarketSessionState
  observedAt: string | null
  source: string
  credibility: DataCredibilityMetadata
}

export interface CategorizedIndicesBundle {
  categories: Record<MarketIndexDirectoryCategory, CategorizedMarketIndexRow[]>
  /** Single-source-of-truth unified index snapshots keyed by canonical symbol. */
  snapshotsBySymbol: Record<string, UnifiedMarketQuoteSnapshot>
  fetchedAt: string
  credibility: DataCredibilityMetadata
}

export type HeatmapAreaMode = 'change_abs' | 'market_cap' | 'my_holdings'

export interface HeatmapInstrumentEnrichment {
  symbol: string
  name: string
  groupId: string
  groupLabel: string
  instrumentKind: 'equity' | 'etf'
  marketCapUsd: number | null
  etfAumUsd: number | null
  aumAsOfDate: string | null
  changeBps: number | null
  price: number | null
  quoteSource: string
  dataQuality: DataQualityLevel
}

export interface HeatmapWithMarketCapResult {
  areaMode: HeatmapAreaMode
  items: HeatmapInstrumentEnrichment[]
  layout: GroupedSquarifiedTreemapResult<HeatmapInstrumentEnrichment>
  isEqualWeightFallback: boolean
  quotedCount: number
  weightedCount: number
  fetchedAt: string
  credibility: DataCredibilityMetadata
}

export interface FundHoldingsReportSnapshot {
  fundCode: string
  reportDate: string
  reportPeriod: string
  quarterLabel: string
  disclosureScope: 'top10' | 'full_portfolio'
  isFullHoldings: boolean
  totalDisclosedWeightBps: number
  officialNav: number | null
  previousOfficialNav: number | null
  disclosedAt: string | null
  fetchedAt: string
  holdings: Array<{
    rank: number
    underlyingSymbol: string
    underlyingName: string
    weightBps: number
    market: Market | null
  }>
  credibility: DataCredibilityMetadata
}

export interface FundQuarterlyHistoryBundle {
  fundCode: string
  reports: FundHoldingsReportSnapshot[]
  evolution: MultiQuarterFundEvolutionResult
  credibility: DataCredibilityMetadata
}

// ---------------------------------------------------------------------------
// Strict Concrete DTOs for Prediction Markets, Disclosures, Calendar, SIP, Risk, Alerts, Brief
// ---------------------------------------------------------------------------

export type PredictionMarketCategoryDto = 'hot' | 'us_economy' | 'stocks_companies' | 'tech'
export type PredictionPriceHistoryRangeDto = '1D' | '1W' | '1M' | 'ALL'

export interface PredictionMarketOutcomeDto {
  tokenId: string | null
  label: string
  labelZh?: string
  probabilityBps: number
  priceUsd: number
  change24hBps: number | null
}

export interface PredictionMarketEventDto {
  id: string
  slug: string
  question: string
  questionEn: string
  questionZh: string
  category: PredictionMarketCategoryDto
  endDateIso: string | null
  deadlineBeijing: string | null
  outcomes: PredictionMarketOutcomeDto[]
  volume24hUsd: number | null
  totalVolumeUsd: number | null
  liquidityUsd: number | null
  marketUrl: string
  isBookmarked: boolean
  credibility: DataCredibilityMetadata
}

export interface PredictionMarketFeedDto {
  category: PredictionMarketCategoryDto
  events: PredictionMarketEventDto[]
  bookmarkedCount: number
  retryable: boolean
  credibility: DataCredibilityMetadata
}

export interface PredictionPricePointDto {
  timestampUnix: number
  timestampIso: string
  probabilityBps: number
  priceUsd: number
}

export interface PredictionOutcomeHistorySeriesDto {
  tokenId: string
  label: string
  points: PredictionPricePointDto[]
  latestProbabilityBps: number | null
  periodChangeBps: number | null
  credibility: DataCredibilityMetadata
}

export interface PredictionEventHistoryDto {
  eventId: string
  range: PredictionPriceHistoryRangeDto
  series: PredictionOutcomeHistorySeriesDto[]
  retryable: boolean
  credibility: DataCredibilityMetadata
}

export type InstitutionStyleGroupDto =
  | 'long_term_value'
  | 'growth'
  | 'macro_multi_strategy'
  | 'quant_other'

export interface Flagship13fInstitutionDto {
  id: string
  cik: string
  displayNameZh: string
  displayNameEn: string
  managerZh: string
  managerEn: string
  style: InstitutionStyleGroupDto
  noteZh?: string
  noteEn?: string
  isCustom?: boolean
  secSubmissionsUrl: string
}

export type Sec13fHoldingChangeKindDto =
  | 'new'
  | 'increased'
  | 'decreased'
  | 'exited'
  | 'unchanged'
  | 'no_prior_quarter'

export interface Sec13fHoldingDiffRowDto {
  symbol: string
  cusip: string
  issuerName: string
  changeKind: Sec13fHoldingChangeKindDto
  currentShares: number
  priorShares: number | null
  shareDelta: number | null
  shareChangePct: number | null
  currentWeightBps: number
  priorWeightBps: number | null
  weightChangeBps: number | null
  weightChangePpt: number | null
  currentValueThousandsUsd: number
  priorValueThousandsUsd: number | null
  valueDeltaThousandsUsd: number | null
}

export interface Sec13fQuarterlyDiffDto {
  cik: string
  filerName: string
  reportPeriod: string
  priorReportPeriod: string | null
  disclosedAt: string
  accessionNo: string
  secFilingUrl: string
  hasPriorQuarter: boolean
  comparisonStatus: 'comparable' | 'prior_unavailable' | 'unavailable'
  newCount: number
  increasedCount: number
  decreasedCount: number
  exitedCount: number
  unchangedCount: number
  totalReportedValueThousandsUsd: number
  largestAdd: Sec13fHoldingDiffRowDto | null
  largestCut: Sec13fHoldingDiffRowDto | null
  holdings: Sec13fHoldingDiffRowDto[]
  credibility: DataCredibilityMetadata
}

export interface CuratedForm4ExecutiveDto {
  id: string
  personName: string
  companyName: string
  symbol: string
  companyCik: string
  roleZh: string
  roleEn: string
  secCompanyUrl: string
}

export type Form4ActionKindDto = 'buy' | 'sell' | 'grant' | 'exercise' | 'tax_withhold' | 'gift' | 'other'

export interface ParsedForm4TradeDto {
  personName: string
  role: string
  companyName: string
  symbol: string
  tradeDate: string
  filingDate: string | null
  transactionCode: string
  actionKind: Form4ActionKindDto
  shares: number
  pricePerShareUsd: number | null
  sharesOwnedFollowing: number | null
  estimatedValueUsd: number | null
  secFilingUrl: string
  accessionNo: string
}

export interface Form4ExecutiveActivityGroupDto {
  personKey: string
  personName: string
  companyName: string
  symbol: string
  role: string
  latestTradeDate: string
  latestSharesOwnedFollowing: number | null
  estimatedHoldingValueUsd: number | null
  tradeCount: number
  trades: ParsedForm4TradeDto[]
}

export interface Form4ExecutiveActivityResponseDto {
  companyCik: string
  symbol?: string | null
  matchedPersonName?: string | null
  groups: Form4ExecutiveActivityGroupDto[]
  credibility: DataCredibilityMetadata
}

export interface CuratedPtrPoliticianDto {
  id: string
  bioguideId: string
  personName: string
  chamber: 'House' | 'Senate'
  party: 'D' | 'R' | 'I'
  stateDistrict: string
  officialDisclosureUrl: string
  complianceNoteZh: string
  complianceNoteEn: string
}

export interface PtrImportedFilingRecordDto {
  id: string
  politicianId: string
  personName: string
  chamber: 'House' | 'Senate'
  party: 'D' | 'R' | 'I'
  stateDistrict: string
  symbol: string
  assetDescription: string
  tradeType: 'purchase' | 'sale' | 'exchange'
  transactionDate: string
  disclosureDate: string
  amountRangeUsd: string
  officialFilingUrl: string
}

export interface PtrImportResponseDto {
  records: PtrImportedFilingRecordDto[]
  errors: string[]
}

export interface HousePtrExtractedTradeDto {
  docId: string
  filingDate: string
  symbol: string | null
  assetDescription: string
  tradeType: 'purchase' | 'sale' | 'exchange' | 'unknown'
  transactionDate: string | null
  amountRangeUsd: string | null
}

export interface HousePtrFilingSummaryDto {
  docId: string
  year: number
  filingType: string
  filingDate: string
  lastName: string
  firstName: string
  prefix: string
  suffix: string
  stateDistrict: string
  pdfUrl: string
  isScannedPdf: boolean | null
  pdfParsed: boolean
  parseNoteZh: string | null
  parseNoteEn: string | null
  extractedTrades: HousePtrExtractedTradeDto[]
}

export interface HousePtrDirectoryFilerDto {
  filerKey: string
  fullName: string
  lastName: string
  firstName: string
  stateDistrict: string
  filingCount: number
  latestFilingDate: string
}

export interface CongressMemberDetailDto {
  query: string
  year: number
  matchedMemberName: string | null
  stateDistrict: string | null
  filings: HousePtrFilingSummaryDto[]
  extractedTrades: HousePtrExtractedTradeDto[]
  activeDisclosedSymbols: string[]
  scannedFilingCount: number
  directoryMatches: HousePtrDirectoryFilerDto[]
  fetchedAt: string
  credibility: DataCredibilityMetadata
}

export type UsTop50EarningsDateStatus = 'confirmed' | 'estimated' | 'pending_announcement'

export interface UsTop50EarningsRowDto {
  symbol: string
  name: string
  marketCapRank: number
  nextEarningsDate: string | null
  dateStatus: UsTop50EarningsDateStatus
  lastReportDate: string | null
  fiscalQuarter: string | null
  epsForecast: string | null
  sourceUrl: string
}

export interface UsTop50EarningsResponseDto {
  rows: UsTop50EarningsRowDto[]
  /** America/New_York trading date (YYYY-MM-DD) used for filtering, 7-day window, and cache key. */
  marketDateNy?: string
  totalCount?: number
  coveredCount?: number
  within7DaysCount?: number
  confirmedCount: number
  estimatedCount: number
  pendingCount: number
  failedCount?: number
  timedOutCount?: number
  fetchedAt: string
  cachedUntil: string | null
  credibility: DataCredibilityMetadata
}

export interface DisclosureWatchOutcomeDto {
  checkedSubscriptions: number
  newInboxItemsWritten: number
  portfolioRelatedCount: number
  writtenIds: string[]
}

export interface EnrichedRealCalendarEventDto extends RealCalendarEventRecord {
  originalTimezone: string
  originalTimeDisplay: string
  beijingTimeDisplay: string
  isHeldRelated: boolean
  matchedDirectly: boolean
  matchedHeldFundCodes: string[]
  matchedHeldFundNames: string[]
  heldFundCount: number
  matchedWatchlistFundCodes: string[]
  matchedComparisonFundCodes: string[]
}

export interface RealCalendarSliceDto {
  events: EnrichedRealCalendarEventDto[]
  retryable: boolean
  credibility: DataCredibilityMetadata
}

export interface CalendarWithRelevanceResponseDto {
  macro: RealCalendarSliceDto
  earnings: RealCalendarSliceDto
  /** Unified priority-sorted list (held/watchlist -> major macro -> large-cap earnings descending). */
  events: EnrichedRealCalendarEventDto[]
  credibility: DataCredibilityMetadata
}

export interface SipQuotaWarningDto {
  severity: 'blocked_suspended' | 'exceeds_daily_limit'
  fundCode: string
  planAmountMinor: number
  dailyLimitMinor: number | null
  messageZh: string
  messageEn: string
}

export interface SipLedgerBuyProposalDto {
  idempotencyKey: string
  planId: string
  assetId: string
  accountId: string
  tradeDate: string
  navDate: string
  grossAmountMinor: number
  feeMinor: number
  netAmountMinor: number
  currency: CurrencyCode
  officialNavScaled: number
  quantityScaled: number
  note: string
}

export type SipPlanEvaluationStatusDto =
  | 'settled'
  | 'ready_to_settle'
  | 'waiting_official_nav'
  | 'not_due_yet'
  | 'already_settled'
  | 'skipped_quota_suspended'
  | 'skipped_quota_exceeded'
  | 'skipped_currency_mismatch'
  | 'failed'
  | 'inactive_or_manual'

export interface SipPlanSettlementOutcomeDto {
  planId: string
  assetId: string
  accountId: string
  scheduledDate: string
  effectiveTradeDate: string
  deferredFromNonTradingDay: boolean
  status: SipPlanEvaluationStatusDto
  proposal: SipLedgerBuyProposalDto | null
  postedLedgerEventId: string | null
  nextRunDate: string
  quotaWarning: SipQuotaWarningDto | null
  reasonZh: string
  reasonEn: string
}

export interface SipSettlementBatchSummaryDto {
  settledCount: number
  skippedCount: number
  failedCount: number
  waitingNavCount: number
  readyToSettleCount: number
  items: SipPlanSettlementOutcomeDto[]
}

export interface MaxDrawdownDetailDto {
  depthBps: number
  peakDate: string
  troughDate: string
  recoveryDate: string | null
  peakToTroughDays: number
  peakToRecoveryDays: number | null
}

export interface RiskPerformanceMetricsDto {
  totalReturnBps: number
  annualizedReturnBps: number
  annualizedVolatilityBps: number
  maxDrawdown: MaxDrawdownDetailDto
  sharpeRatio: number | null
  riskFreeRateBps: number
  returnFrequency: 'daily' | 'weekly' | 'monthly'
  periodsPerYear: number
  observationCount: number
}

export interface NormalizedBacktestPointDto {
  date: string
  portfolioIndex: number
  portfolioDrawdownBps: number
  benchmarkIndex: number | null
  benchmarkDrawdownBps: number | null
}

export interface PortfolioRiskBacktestResultDto {
  mode: 'actual_historical_portfolio' | 'current_weights_simulation'
  isHypotheticalSimulation: boolean
  antiLookaheadDisclaimerZh: string | null
  antiLookaheadDisclaimerEn: string | null
  startDate: string | null
  endDate: string | null
  benchmarkSymbol: string | null
  benchmarkName: string | null
  series: NormalizedBacktestPointDto[]
  portfolioMetrics: RiskPerformanceMetricsDto | null
  benchmarkMetrics: RiskPerformanceMetricsDto | null
  excessTotalReturnBps: number | null
  excessAnnualizedReturnBps: number | null
  trackingErrorBps: number | null
  informationRatio: number | null
  credibility: DataCredibilityMetadata
}

export interface AlertEvaluationOutcomeDto {
  ruleId: string
  shouldFire: boolean
  suppressedReason: 'disabled' | 'paused' | 'waiting_hysteresis_reset' | 'cooldown' | 'quiet_hours' | 'not_crossed' | null
  nextArmedState: AlertHysteresisRuleRecord['armedState']
}

export interface DrawdownAlertEvaluationDto {
  ruleId: string
  symbol: string
  peakKind: '52w' | 'all_time'
  observedDrawdownBps: number | null
  evaluation: AlertEvaluationOutcomeDto | null
  unavailableReason: string | null
}

export type QdiiQuotaChangeKindDto =
  | 'quota_reopened'
  | 'quota_suspended'
  | 'quota_unlocked_unlimited'
  | 'quota_relaxed'
  | 'quota_tightened'

export interface QdiiQuotaChangeAlertDto {
  id: string
  fundCode: string
  fundNameZh: string
  fundNameEn: string
  currency: 'CNY' | 'USD'
  changeKind: QdiiQuotaChangeKindDto
  previousStatus: IndependentQdiiQuotaRow['statusField']['value']
  currentStatus: IndependentQdiiQuotaRow['statusField']['value']
  previousLimitMinor: number | null
  currentLimitMinor: number | null
  titleZh: string
  titleEn: string
  bodyZh: string
  bodyEn: string
  detectedAt: string
}

export interface DailyBriefFundContributionDto {
  fundCode: string
  fundNameZh: string
  fundNameEn: string
  confirmedPnlBaseMinor: number
  confirmedChangeBps: number
}

export interface GeneratedMorningDailyBriefDto {
  record: DailyBriefRecord
  navConfirmationRatioPct: number | null
  topContributor: DailyBriefFundContributionDto | null
  topDrag: DailyBriefFundContributionDto | null
  notificationTitleZh: string
  notificationTitleEn: string
  notificationBodyZh: string
  notificationBodyEn: string
}

export interface DailyBriefSchedulePreferencesDto {
  enabled: boolean
  pushTimeHhMm: string
  drawdownThresholdBps: number
  quotaChangeNotify: boolean
  privacySafeNotification: boolean
}

export interface ExtendedUiCustomizationPreferences extends UiCustomizationPreferences {
  defaultLandingRoute?: string
  hideTrendCharts?: boolean
  pinnedMarketTools?: string[]
  dailyBriefPrefs?: DailyBriefSchedulePreferencesDto
}

export interface CalibrationDiagnosticsResult {
  fundCode: string
  shareClass: string
  calibrationEnabledByUser: boolean
  persistedCalibration: EstimateCalibrationPersistedRecord | null
  evaluation: CalibrationEvaluationResult
  recentSnapshots: ValuationSnapshotPersistedRecord[]
}

// ---------------------------------------------------------------------------
// Preload Bridge Interface (`window.gildstepRound5`) — 100% Strictly Typed!
// ---------------------------------------------------------------------------

export interface GildstepRound5Api {
  // Prediction Markets
  fetchPredictionList: (input: {
    category: PredictionMarketCategoryDto
    limit?: number
    bookmarkedOnly?: boolean
  }) => Promise<IpcResult<PredictionMarketFeedDto>>
  fetchPredictionHistory: (input: {
    eventId: string
    range: PredictionPriceHistoryRangeDto
    outcomes: Array<{ tokenId: string; label: string }>
  }) => Promise<IpcResult<PredictionEventHistoryDto>>
  togglePredictionBookmark: (input: { eventId: string }) => Promise<IpcResult<{ eventId: string; bookmarked: boolean; bookmarks: string[] }>>
  listPredictionBookmarks: () => Promise<IpcResult<{ bookmarks: string[] }>>

  // Safe Allowlisted External Public URL Opener
  openPublicUrl: (url: string) => Promise<IpcResult<{ opened: boolean; url: string }>>

  // Disclosures
  fetch13fDirectory: () => Promise<IpcResult<{ institutions: Flagship13fInstitutionDto[] }>>
  fetch13fDetail: (input: { cik: string; filerNameOverride?: string }) => Promise<IpcResult<Sec13fQuarterlyDiffDto>>
  addCustomCik: (input: {
    cik: string
    displayNameZh: string
    displayNameEn: string
    managerZh?: string
    managerEn?: string
    style?: InstitutionStyleGroupDto
  }) => Promise<IpcResult<{ institutions: Flagship13fInstitutionDto[] }>>
  fetchForm4Directory: () => Promise<IpcResult<{ executives: CuratedForm4ExecutiveDto[] }>>
  fetchForm4Activity: (input: {
    companyCik?: string
    symbol?: string
    personName?: string
    maxFilings?: number
    includeAllInsiders?: boolean
  }) => Promise<IpcResult<Form4ExecutiveActivityResponseDto>>
  fetchPtrDirectory: () => Promise<IpcResult<{ politicians: CuratedPtrPoliticianDto[] }>>
  importPtrFile: (input: { rawJsonText: string }) => Promise<IpcResult<PtrImportResponseDto>>
  fetchCongressMemberDetail: (input: {
    query?: string
    lastName?: string
    firstName?: string
    bioguideId?: string
    year?: number
    maxPdfs?: number
  }) => Promise<IpcResult<CongressMemberDetailDto>>
  toggleDisclosureSubscription: (input: {
    entityKind: 'institution_13f' | 'congress_ptr' | 'insider_form4'
    entityId: string
    displayName: string
    externalIdentifier?: string | null
    notifyOnNewFiling?: boolean
  }) => Promise<IpcResult<{ subscribed: boolean; subscription: DisclosureSubscriptionRecord | null }>>
  listDisclosureSubscriptions: (input?: {
    entityKind?: 'institution_13f' | 'congress_ptr' | 'insider_form4'
  }) => Promise<IpcResult<DisclosureSubscriptionRecord[]>>
  listDisclosureInbox: (input?: {
    unreadOnly?: boolean
    portfolioRelatedOnly?: boolean
    entityKind?: 'institution_13f' | 'congress_ptr' | 'insider_form4'
    limit?: number
  }) => Promise<IpcResult<DisclosureInboxItemRecord[]>>
  markDisclosureInboxRead: (input: { id: string; isRead?: boolean }) => Promise<IpcResult<{ updated: boolean }>>
  checkDisclosureUpdatesNow: (input?: {
    observedFilings?: Array<{
      entityKind: 'institution_13f' | 'congress_ptr' | 'insider_form4'
      entityId: string
      filingKey: string
      symbol?: string | null
      referencedSymbols?: string[]
      titleZh: string
      titleEn: string
      summaryZh?: string | null
      summaryEn?: string | null
      filingDate: string
      disclosedAt: string
      sourceUrl?: string | null
    }>
  }) => Promise<IpcResult<DisclosureWatchOutcomeDto>>

  // Real Calendar
  fetchCalendarWithRelevance: (input?: {
    dateIso?: string
    fromDateIso?: string
    toDateIso?: string
    watchlistFundCodes?: string[]
    comparisonFundCodes?: string[]
  }) => Promise<IpcResult<CalendarWithRelevanceResponseDto>>
  fetchUsTop50Earnings: (input?: {
    forceRefresh?: boolean
  }) => Promise<IpcResult<UsTop50EarningsResponseDto>>

  // Market Feeds & Source Switcher
  getMarketDataSourcePreference: () => Promise<IpcResult<{ preference: MarketDataSourcePreference }>>
  setMarketDataSourcePreference: (input: {
    preference: MarketDataSourcePreference
  }) => Promise<IpcResult<{ preference: MarketDataSourcePreference }>>
  probeMarketDataSources: () => Promise<IpcResult<MarketDataSourceProbeResult>>
  fetchCategorizedIndices: () => Promise<IpcResult<CategorizedIndicesBundle>>
  fetchOvernightQuotes: (input: { symbols: string[] }) => Promise<IpcResult<OvernightQuotesBundle>>
  fetchFearGreedTrend: (input?: { lookbackDays?: number }) => Promise<IpcResult<FearGreedTrendResult>>
  fetchUsSentimentCockpit: () => Promise<IpcResult<UsMarketSentimentCockpitDto>>
  fetchXndxMatrix: (input?: {
    primarySymbol?: MonthlyMatrixBenchmarkSymbol
    window?: MonthlyMatrixWindow
    includeComparisons?: boolean
  }) => Promise<IpcResult<XndxMatrixBundle>>
  fetchHeatmapWithMarketCap: (input?: {
    width?: number
    height?: number
    areaMode?: HeatmapAreaMode
    holdingWeightsBySymbol?: Record<string, number>
    symbols?: Array<{ symbol: string; name: string; groupId: string; groupLabel: string; instrumentKind: 'equity' | 'etf' }>
  }) => Promise<IpcResult<HeatmapWithMarketCapResult>>

  // Fund Discovery & Details
  fetchFundFullHoldings: (input: { fundCode: string; year?: number }) => Promise<IpcResult<FundHoldingsReportSnapshot>>
  fetchFundQuarterlyHistory: (input: { fundCode: string; years?: number[] }) => Promise<IpcResult<FundQuarterlyHistoryBundle>>
  findFundsByDirection: (input: {
    direction: FundDiscoveryDirection
    markets?: Market[]
    fundTypes?: FundDiscoveryType[]
    currencies?: CurrencyCode[]
    quotaFilter?: FundDiscoveryQuotaFilter
    searchText?: string
    sortBy?: FundDiscoverySortBy
  }) => Promise<IpcResult<FindFundsByDirectionResult>>
  findFundsByCompanies: (input: {
    companySymbols: string[]
    matchMode: CompanyMatchMode
    markets?: Market[]
    fundTypes?: FundDiscoveryType[]
    currencies?: CurrencyCode[]
    quotaFilter?: FundDiscoveryQuotaFilter
    searchText?: string
  }) => Promise<IpcResult<FindFundsByCompaniesResult>>
  compareUpToTenFunds: (input: { fundCodes: string[] }) => Promise<IpcResult<TenFundOverlapComparisonResult>>

  // Calibration & Diagnostics
  recordValuationSnapshot: (input: {
    fundCode: string
    shareClass?: string
    tradeDate: string
    session: 'pre_market' | 'intraday' | 'after_hours' | 'overnight' | 'close_estimate'
    observedAt: string
    estimatedNavScaled: number | null
    estimatedChangeBps: number | null
    officialNavScaled?: number | null
    officialChangeBps?: number | null
    officialPublishedAt?: string | null
    fxToBaseMicros?: number | null
    fxChangeBps?: number | null
    coverageBps: number
    dataQuality: DataQualityLevel
    modelVersion: string
    credibilityJson?: string
  }) => Promise<IpcResult<ValuationSnapshotPersistedRecord>>
  getDeviationReview: (input: {
    fundCode: string
    shareClass?: string
    limit?: number
  }) => Promise<IpcResult<CalibrationDiagnosticsResult>>
  toggleFundCalibration: (input: {
    fundCode: string
    shareClass?: string
    enabled: boolean
  }) => Promise<IpcResult<{ fundCode: string; shareClass: string; enabled: boolean; eligible: boolean; sampleCount: number }>>
  getCalibrationDiagnostics: (input?: {
    fundCodes?: string[]
  }) => Promise<IpcResult<CalibrationDiagnosticsResult[]>>

  // Auto-SIP
  listSipPlans: (input?: { activeOnly?: boolean }) => Promise<IpcResult<RecurringSipPlanRecord[]>>
  upsertSipPlan: (input: {
    id?: string
    assetId: string
    accountId: string
    amountMinor: number
    currency: CurrencyCode
    frequency: 'DAILY_TRADING_DAY' | 'weekly' | 'biweekly' | 'monthly'
    dayOfPeriod?: number
    nextRunDate: string
    active?: boolean
    autoPostOnNav?: boolean
    note?: string | null
  }) => Promise<IpcResult<RecurringSipPlanRecord>>
  deleteSipPlan: (input: { planId: string }) => Promise<IpcResult<{ deleted: boolean }>>
  settleDueSipPlans: (input: {
    asOfDate: string
    officialNavs: Array<{
      assetId: string
      navDate: string
      navScaled: number
      currency: CurrencyCode
      isOfficialNav: boolean
      dataQuality: DataQualityLevel
    }>
    holidays?: string[]
    dryRun?: boolean
  }) => Promise<IpcResult<SipSettlementBatchSummaryDto>>

  // Portfolio Risk Backtest
  runRiskBacktest: (input: {
    mode: 'actual_historical_portfolio' | 'current_weights_simulation'
    actualPortfolioSeries?: Array<{ date: string; value: number }>
    simulationComponents?: Array<{
      symbol: string
      name?: string
      weightBps: number
      priceSeries: Array<{ date: string; value: number }>
    }>
    rebalanceFrequency?: 'none' | 'monthly' | 'quarterly' | 'annual'
    benchmarkSymbol?: string | null
    benchmarkName?: string | null
    benchmarkSeries?: Array<{ date: string; value: number }> | null
    riskFreeRateBps?: number
    returnFrequency?: 'daily' | 'weekly' | 'monthly'
    startDate?: string | null
    endDate?: string | null
  }) => Promise<IpcResult<PortfolioRiskBacktestResultDto>>

  // Pro Alerts, Daily Brief & Watchlist
  listAlertRules: (input?: { enabledOnly?: boolean; symbol?: string }) => Promise<IpcResult<AlertHysteresisRuleRecord[]>>
  upsertAlertRule: (input: {
    id?: string
    symbol: string
    market?: Market | null
    ruleType: AlertHysteresisRuleRecord['ruleType']
    triggerThreshold: number
    hysteresisBand?: number
    cooldownMinutes?: number
    quietHoursStart?: string | null
    quietHoursEnd?: string | null
    enabled?: boolean
    note?: string | null
  }) => Promise<IpcResult<AlertHysteresisRuleRecord>>
  deleteAlertRule: (input: { id: string }) => Promise<IpcResult<{ deleted: boolean }>>
  evaluateDrawdownAlerts: (input: {
    observations: Array<{
      symbol: string
      currentPrice: number | null
      peak52wOrAllTimePrice: number | null
      peakKind: '52w' | 'all_time'
      dataQuality: DataQualityLevel
    }>
    localHhMm?: string | null
  }) => Promise<IpcResult<DrawdownAlertEvaluationDto[]>>
  evaluateQuotaAlerts: (input: {
    previousRows: IndependentQdiiQuotaRow[]
    currentRows: IndependentQdiiQuotaRow[]
  }) => Promise<IpcResult<QdiiQuotaChangeAlertDto[]>>
  generateDailyBrief: (input?: {
    briefDate?: string
    locale?: 'zh-CN' | 'en'
    baseCurrency?: string
    privacyMode?: boolean
    confirmedTotalPnlBaseMinor?: number | null
    confirmedPortfolioReturnBps?: number | null
    confirmedFundsCount?: number
    totalTrackedFundsCount?: number
    fundContributions?: Array<DailyBriefFundContributionDto>
    indices?: Array<{
      symbol: string
      nameZh: string
      nameEn: string
      changeBps: number | null
      drawdownFrom52wPeakBps: number | null
      dataQuality: DataQualityLevel
    }>
    todayRelatedEarnings?: Array<{
      symbol: string
      companyName: string
      beijingTimeDisplay: string
      heldFundCount: number
      matchedDirectly: boolean
    }>
    quotaAlerts?: QdiiQuotaChangeAlertDto[]
    upcomingSipCount?: number
    settledSipCount?: number
  }) => Promise<IpcResult<GeneratedMorningDailyBriefDto>>
  listDailyBriefs: (input?: { limit?: number }) => Promise<IpcResult<DailyBriefRecord[]>>
  listWatchlist: (input?: { listKind?: 'watchlist' | 'comparison' | 'radar_pin' }) => Promise<IpcResult<MarketWatchlistPersistedRecord[]>>
  saveWatchlistOrder: (input: {
    listKind?: 'watchlist' | 'comparison' | 'radar_pin'
    items: Array<{
      id?: string
      symbol: string
      market: Market
      displayName: string
      currency: CurrencyCode
      sortOrder?: number
      tags?: string[]
      note?: string | null
    }>
  }) => Promise<IpcResult<MarketWatchlistPersistedRecord[]>>

  // UI Customization
  getUiCustomization: () => Promise<IpcResult<ExtendedUiCustomizationPreferences>>
  saveUiCustomization: (
    input: Partial<ExtendedUiCustomizationPreferences>
  ) => Promise<IpcResult<ExtendedUiCustomizationPreferences>>
}

export type { DirectionDiscoveryRankedFund }
