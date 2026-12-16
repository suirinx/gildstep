// Round 5 Batches 3-5 Shared Preload & IPC Contract Types (`window.gildstepRound5`).
// Pure TypeScript types + channel constants (ZERO Electron, DOM, SQLite, or Node-FS dependencies).
// Consumed by `desktop/src/preload/index.ts`, `desktop/src/main/ipc/registerRound5Ipc.ts`,
// and `@desktop-app`'s renderer views.

import type { CurrencyCode, Market } from '../types/domain'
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

  // Social Sentiment
  SOCIAL_FETCH_SNAPSHOT: 'round5:social:fetchSnapshot',
  SOCIAL_SAVE_PROVIDER_KEYS: 'round5:social:saveProviderKeys',
  SOCIAL_GET_KEY_STATUS: 'round5:social:getKeyStatus',

  // Disclosures (13F / Form 4 / PTR / Subscriptions / Inbox)
  DISCLOSURE_FETCH_13F_DIRECTORY: 'round5:disclosure:fetch13fDirectory',
  DISCLOSURE_FETCH_13F_DETAIL: 'round5:disclosure:fetch13fDetail',
  DISCLOSURE_ADD_CUSTOM_CIK: 'round5:disclosure:addCustomCik',
  DISCLOSURE_FETCH_FORM4_DIRECTORY: 'round5:disclosure:fetchForm4Directory',
  DISCLOSURE_FETCH_FORM4_ACTIVITY: 'round5:disclosure:fetchForm4Activity',
  DISCLOSURE_FETCH_PTR_DIRECTORY: 'round5:disclosure:fetchPtrDirectory',
  DISCLOSURE_IMPORT_PTR_FILE: 'round5:disclosure:importPtrFile',
  DISCLOSURE_TOGGLE_SUBSCRIPTION: 'round5:disclosure:toggleSubscription',
  DISCLOSURE_LIST_SUBSCRIPTIONS: 'round5:disclosure:listSubscriptions',
  DISCLOSURE_LIST_INBOX: 'round5:disclosure:listInbox',
  DISCLOSURE_MARK_INBOX_READ: 'round5:disclosure:markInboxRead',
  DISCLOSURE_CHECK_UPDATES_NOW: 'round5:disclosure:checkUpdatesNow',

  // Real Calendar
  CALENDAR_FETCH_WITH_RELEVANCE: 'round5:calendar:fetchWithRelevance',

  // Market Feeds (Categorized Indices, Overnight Quotes, CNN 1Y F&G, XNDX Matrix, MarketCap/AUM Heatmap)
  FEED_FETCH_CATEGORIZED_INDICES: 'round5:feed:fetchCategorizedIndices',
  FEED_FETCH_OVERNIGHT_QUOTES: 'round5:feed:fetchOvernightQuotes',
  FEED_FETCH_FEAR_GREED_TREND: 'round5:feed:fetchFearGreedTrend',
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

export type ExtendedMarketSessionState = 'PRE' | 'REGULAR' | 'POST' | 'OVERNIGHT' | 'CLOSED'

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
  date: string // YYYY-MM-DD
  score: number
  zone: FearGreedZoneId
  ratingLabel: string
}

export interface FearGreedTrendResult {
  currentScore: number | null
  currentZone: FearGreedZoneId | null
  oneDayAgoScore: number | null
  oneWeekAgoScore: number | null
  oneMonthAgoScore: number | null
  oneYearAgoScore: number | null
  points: FearGreedHistoryPoint[]
  sourceKind: 'cnn_historical' | 'real_market_bars_proxy' | 'unavailable'
  fetchedAt: string
  credibility: DataCredibilityMetadata
}

export type IndexReturnMethodology = 'TOTAL_RETURN' | 'PRICE_RETURN'

export interface XndxMatrixEntry {
  symbol: MonthlyMatrixBenchmarkSymbol
  methodology: IndexReturnMethodology
  matrix: MonthlyReturnsMatrixResult | null
  credibility: DataCredibilityMetadata
}

export interface XndxMatrixBundle {
  primarySymbol: MonthlyMatrixBenchmarkSymbol
  primary: XndxMatrixEntry
  comparisons: XndxMatrixEntry[]
  fetchedAt: string
}

export type MarketIndexDirectoryCategory = 'us_broad' | 'us_sectors' | 'index_futures' | 'global'

export interface CategorizedMarketIndexRow {
  symbol: string
  nameZh: string
  nameEn: string
  category: MarketIndexDirectoryCategory
  currency: CurrencyCode
  isReferenceFuturesOnly: boolean
  price: number | null
  previousClose: number | null
  changeBps: number | null
  fiftyTwoWeekHigh: number | null
  drawdownFrom52wPeakBps: number | null
  credibility: DataCredibilityMetadata
}

export interface CategorizedIndicesBundle {
  categories: Record<MarketIndexDirectoryCategory, CategorizedMarketIndexRow[]>
  fetchedAt: string
  credibility: DataCredibilityMetadata
}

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
  dataQuality: DataQualityLevel
}

export interface HeatmapWithMarketCapResult {
  items: HeatmapInstrumentEnrichment[]
  layout: GroupedSquarifiedTreemapResult<HeatmapInstrumentEnrichment>
  fetchedAt: string
  credibility: DataCredibilityMetadata
}

export interface FundHoldingsReportSnapshot {
  fundCode: string
  reportDate: string
  quarterLabel: string
  disclosureScope: 'top10' | 'full_portfolio'
  totalDisclosedWeightBps: number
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

export interface SocialProviderKeyStatus {
  xConfigured: boolean
  redditConfigured: boolean
  storageKind: 'os_safe_storage' | 'memory_only' | 'none'
}

export interface ExtendedUiCustomizationPreferences extends UiCustomizationPreferences {
  defaultLandingRoute?: string
  hideTrendCharts?: boolean
  pinnedMarketTools?: string[]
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
// Preload Bridge Interface (`window.gildstepRound5`)
// ---------------------------------------------------------------------------

export interface GildstepRound5Api {
  // Prediction Markets
  fetchPredictionList: (input: {
    category: 'hot' | 'us_economy' | 'stocks_companies' | 'tech'
    limit?: number
    bookmarkedOnly?: boolean
  }) => Promise<IpcResult<unknown>>
  fetchPredictionHistory: (input: {
    eventId: string
    range: '1D' | '1W' | '1M' | 'ALL'
    outcomes: Array<{ tokenId: string; label: string }>
  }) => Promise<IpcResult<unknown>>
  togglePredictionBookmark: (input: { eventId: string }) => Promise<IpcResult<{ eventId: string; bookmarked: boolean; bookmarks: string[] }>>
  listPredictionBookmarks: () => Promise<IpcResult<{ bookmarks: string[] }>>

  // Social Sentiment
  fetchSocialSentimentSnapshot: () => Promise<IpcResult<unknown>>
  saveSocialProviderKeys: (input: {
    xBearerToken?: string | null
    redditAccessToken?: string | null
    clearX?: boolean
    clearReddit?: boolean
  }) => Promise<IpcResult<SocialProviderKeyStatus>>
  getSocialProviderKeyStatus: () => Promise<IpcResult<SocialProviderKeyStatus>>

  // Disclosures
  fetch13fDirectory: () => Promise<IpcResult<unknown>>
  fetch13fDetail: (input: { cik: string; filerNameOverride?: string }) => Promise<IpcResult<unknown>>
  addCustomCik: (input: {
    cik: string
    displayNameZh: string
    displayNameEn: string
    managerZh?: string
    managerEn?: string
    style?: 'long_term_value' | 'growth' | 'macro_multi_strategy' | 'quant_other'
  }) => Promise<IpcResult<unknown>>
  fetchForm4Directory: () => Promise<IpcResult<unknown>>
  fetchForm4Activity: (input: { companyCik: string; maxFilings?: number }) => Promise<IpcResult<unknown>>
  fetchPtrDirectory: () => Promise<IpcResult<unknown>>
  importPtrFile: (input: { rawJsonText: string }) => Promise<IpcResult<unknown>>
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
  }) => Promise<IpcResult<unknown>>

  // Real Calendar
  fetchCalendarWithRelevance: (input?: {
    dateIso?: string
    fromDateIso?: string
    toDateIso?: string
    watchlistFundCodes?: string[]
    comparisonFundCodes?: string[]
  }) => Promise<IpcResult<unknown>>

  // Market Feeds
  fetchCategorizedIndices: () => Promise<IpcResult<CategorizedIndicesBundle>>
  fetchOvernightQuotes: (input: { symbols: string[] }) => Promise<IpcResult<OvernightQuotesBundle>>
  fetchFearGreedTrend: (input?: { lookbackDays?: number }) => Promise<IpcResult<FearGreedTrendResult>>
  fetchXndxMatrix: (input?: {
    primarySymbol?: MonthlyMatrixBenchmarkSymbol
    includeComparisons?: boolean
  }) => Promise<IpcResult<XndxMatrixBundle>>
  fetchHeatmapWithMarketCap: (input?: {
    width?: number
    height?: number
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
  }) => Promise<IpcResult<unknown>>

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
  }) => Promise<IpcResult<unknown>>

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
  }) => Promise<IpcResult<unknown>>
  evaluateQuotaAlerts: (input: {
    previousRows: IndependentQdiiQuotaRow[]
    currentRows: IndependentQdiiQuotaRow[]
  }) => Promise<IpcResult<unknown>>
  generateDailyBrief: (input: {
    briefDate: string
    locale: 'zh-CN' | 'en'
    baseCurrency: string
    privacyMode?: boolean
    confirmedTotalPnlBaseMinor: number | null
    confirmedPortfolioReturnBps: number | null
    confirmedFundsCount: number
    totalTrackedFundsCount: number
    fundContributions: Array<{
      fundCode: string
      fundNameZh: string
      fundNameEn: string
      confirmedPnlBaseMinor: number
      confirmedChangeBps: number
    }>
    indices: Array<{
      symbol: string
      nameZh: string
      nameEn: string
      changeBps: number | null
      drawdownFrom52wPeakBps: number | null
      dataQuality: DataQualityLevel
    }>
    todayRelatedEarnings: Array<{
      symbol: string
      companyName: string
      beijingTimeDisplay: string
      heldFundCount: number
      matchedDirectly: boolean
    }>
    quotaAlerts?: unknown[]
    upcomingSipCount: number
    settledSipCount: number
  }) => Promise<IpcResult<unknown>>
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
