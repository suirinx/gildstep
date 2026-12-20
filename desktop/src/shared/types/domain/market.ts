// Market instruments, quotes, FX, OHLCV, technical indicators, CYQ, fundamentals, catalysts & intel types.

import type {
  AssetClass,
  CurrencyCode,
  DataCapabilityStatus,
  Market,
  PriceUnit,
  ProxyMode
} from './core'

export const MARKET_DATA_SOURCE_PREFERENCES = ['auto', 'tencent', 'yahoo', 'eastmoney'] as const

export type MarketDataSourcePreference = (typeof MARKET_DATA_SOURCE_PREFERENCES)[number]

export const PRICE_OBSERVATION_TYPES = ['close', 'official_nav', 'spot', 'manual'] as const

export type PriceObservationType = (typeof PRICE_OBSERVATION_TYPES)[number]

export interface InstrumentRecord {
  id: string
  canonicalKey: string
  market: Market
  symbol: string
  name: string
  currency: CurrencyCode
  priceUnit: PriceUnit
  assetClass: AssetClass
  createdAt: string
  updatedAt: string
}

export interface PriceObservationRecord {
  id: string
  instrumentId: string
  tradeDate: string // YYYY-MM-DD
  observedAt: string
  firstAvailableAt: string
  priceScaled: number
  prevCloseScaled: number | null
  currency: CurrencyCode
  priceUnit: PriceUnit
  priceType: PriceObservationType
  source: string
  isStale: boolean
  isManual: boolean
  createdAt: string
}

export interface FxObservationRecord {
  pair: string
  rateDate: string // YYYY-MM-DD
  rateMicros: number
  source: string
  observedAt: string
  firstAvailableAt: string
  isManual: boolean
}

export interface QuoteCacheRecord {
  assetId: string
  officialPriceScaled: number
  prevCloseScaled: number | null
  changeBps: number | null
  currency: CurrencyCode
  priceUnit: PriceUnit
  quoteAt: string
  fetchedAt: string
  navDate: string | null
  source: string
  priceType?: 'close' | 'official_nav' | 'spot' | 'manual' | null
  isStale?: boolean
  manualOverridePriceScaled: number | null
  manualOverrideAt: string | null
}

export interface FxRateRecord {
  pair: string // e.g. 'USD/CNY'
  rateMicros: number
  quoteAt: string
  fetchedAt: string
  source: string
  manualOverrideMicros: number | null
}

export interface FxHistoryRecord {
  pair: string
  rateDate: string // YYYY-MM-DD
  rateMicros: number
  source: string
}

export interface QuoteDataSourceInfo {
  id: string
  name: string
  markets: string
  updateCadence: string
  attribution: string
  url: string
}

export interface QuoteRefreshResult {
  updatedCount: number
  failedCount: number
  fxUpdatedCount: number
  offlineMode: boolean
  proxyMode: ProxyMode
  errors: Array<{ target: string; reason: string; code: string }>
  refreshedAt: string
  ledgerGeneration?: number
}

export const WATCHLIST_TRIGGER_STATUSES = ['watching', 'target_hit', 'drawdown_hit'] as const

export type WatchlistTriggerStatus = (typeof WATCHLIST_TRIGGER_STATUSES)[number]

export interface WatchlistItemRecord {
  id: string
  instrumentId: string | null
  market: Market
  symbol: string
  name: string
  currency: CurrencyCode
  priceUnit: PriceUnit
  assetClass: AssetClass
  targetBuyPriceScaled: number | null
  drawdownFromHighBps: number | null
  high52wPriceScaled: number | null
  thesisNote: string | null
  strategyTag: string | null
  latestPriceScaled: number | null
  latestQuoteAt: string | null
  latestQuoteSource?: string | null
  alertRuleId: string | null
  triggerStatus: WatchlistTriggerStatus
  createdAt: string
  updatedAt: string
}

export interface CreateWatchlistItemInput {
  instrumentId?: string | null
  market: Market
  symbol: string
  name: string
  currency: CurrencyCode
  priceUnit: PriceUnit
  assetClass: AssetClass
  targetBuyPriceScaled?: number | null
  drawdownFromHighBps?: number | null
  high52wPriceScaled?: number | null
  thesisNote?: string | null
  strategyTag?: string | null
  createPriceAlert?: boolean
}

export interface UpdateWatchlistItemInput {
  id: string
  name?: string
  targetBuyPriceScaled?: number | null
  drawdownFromHighBps?: number | null
  high52wPriceScaled?: number | null
  thesisNote?: string | null
  strategyTag?: string | null
  latestPriceScaled?: number | null
  latestQuoteAt?: string | null
  alertRuleId?: string | null
}

export const INTEL_DISCLAIMER_TEXT =
  '仅供参考，不构成任何投资建议或买卖依据；所有外部资讯、机构披露及大V模板均存在延迟与口径局限，请独立审慎决策。' as const

export const INTEL_DISCLAIMER_TEXT_EN =
  'For informational reference only; does not constitute investment advice. External news, institutional disclosures, and curated models may be delayed or incomplete.' as const

export function getIntelDisclaimerText(locale: 'zh-CN' | 'en' = 'zh-CN'): string {
  return locale === 'en' ? INTEL_DISCLAIMER_TEXT_EN : INTEL_DISCLAIMER_TEXT
}

export const TRANSLATION_STATUSES = [
  'native',
  'l1_template',
  'cached',
  'translated',
  'untranslated'
] as const

export type TranslationStatus = (typeof TRANSLATION_STATUSES)[number]

export interface TranslatedContentFields {
  translatedTitle?: string | null
  translatedSummary?: string | null
  originalTitle?: string | null
  originalSummary?: string | null
  translationLocale?: 'zh-CN' | 'en' | null
  translationStatus?: TranslationStatus
}

export const INTEL_SOURCE_KINDS = ['official_rss', 'finance_rss', 'custom_rss'] as const

export type IntelSourceKind = (typeof INTEL_SOURCE_KINDS)[number]

export const INTEL_REGIONS = ['cn', 'global'] as const

export type IntelRegion = (typeof INTEL_REGIONS)[number]

export interface IntelFeedSourceRecord {
  id: string
  name: string
  url: string
  kind: IntelSourceKind
  region: IntelRegion
  licenseNote: string
  isBuiltin: boolean
  enabled: boolean
  etag: string | null
  lastModified: string | null
  lastSuccessAt: string | null
  pausedUntil: string | null
  lastError: string | null
  createdAt: string
}

export interface IntelItemRecord extends TranslatedContentFields {
  id: string
  feedId: string
  feedName: string
  region: IntelRegion
  title: string
  summaryText: string
  linkUrl: string
  publishedAt: string
  matchedSymbols: string[]
  fetchedAt: string
}

export interface BenchmarkPulseItem {
  id: string
  code: string
  name: string
  symbol: string | null
  market: Market | null
  currency: CurrencyCode
  priceUnit: PriceUnit
  latestDate: string | null
  latestValueScaled: number | null
  prevDate: string | null
  prevValueScaled: number | null
  changeBps: number | null
  source: string | null
  isStale: boolean
  pointCount: number
}

export interface MarketCapabilityRow {
  market: Market
  label: string
  primarySource: string
  fallbackSources: string[]
  trackedAssetCount: number
  watchlistCount: number
  freshCount: number
  staleCount: number
  missingCount: number
  lastSuccessAt: string | null
  lastSourceUsed: string | null
  lastFallbackReason: string | null
  status: DataCapabilityStatus
}

export interface FxCapabilityRow {
  pair: string
  source: string | null
  rateMicros: number | null
  quoteAt: string | null
  isManual: boolean
  isStale: boolean
  status: 'ok' | 'stale' | 'missing'
}

export const OHLCV_ADJUSTMENT_MODES = ['none', 'qfq', 'hfq'] as const

export type OhlcvAdjustmentMode = (typeof OHLCV_ADJUSTMENT_MODES)[number]

export interface OhlcvBarRecord {
  market: Market
  symbol: string
  adjMode: OhlcvAdjustmentMode
  barDate: string // YYYY-MM-DD
  openScaled: number
  highScaled: number
  lowScaled: number
  closeScaled: number
  adjCloseScaled: number | null
  volume: number | null
  turnoverMinor: number | null
  currency: CurrencyCode
  source: string
  fetchedAt: string
  barStatus?: 'confirmed' | 'provisional'
  turnoverRatePct?: number | null
  instrumentType?: InstrumentType
}

export interface MarketCacheSymbolMeta {
  market: Market
  symbol: string
  adjMode: OhlcvAdjustmentMode
  lastBarDate: string | null
  barCount: number
  lastSyncedAt: string | null
  source: string | null
  lastError: string | null
}

export interface MarketCacheStatus {
  healthy: boolean
  schemaVersion: number
  symbolCount: number
  totalBars: number
  calendarDaysCount: number
  cacheSizeBytes: number
  walSizeBytes: number
  latestSyncedAt: string | null
  rebuiltAt: string | null
  symbols: MarketCacheSymbolMeta[]
}

export type TechnicalMaAlignment =
  | 'bullish_aligned'
  | 'bearish_aligned'
  | 'mixed'
  | 'insufficient'

export type TechnicalBuyZoneSignal =
  | 'oversold_pullback'
  | 'trend_pullback'
  | 'breakout_watch'
  | 'overextended_chase_risk'
  | 'downtrend_caution'
  | 'neutral'

export interface TechnicalIndicatorSeriesPoint {
  barDate: string
  open: number
  high: number
  low: number
  close: number
  volume: number | null
  ma5: number | null
  ma10: number | null
  ma20: number | null
  ma30?: number | null
  ma60: number | null
  ma120?: number | null
  ma200?: number | null
  ma250?: number | null
  rsi14: number | null
  kdjK?: number | null
  kdjD?: number | null
  kdjJ?: number | null
  macdDif: number | null
  macdDea: number | null
  macdHist: number | null
  bollUpper: number | null
  bollMid: number | null
  bollLower: number | null
  atr14: number | null
}

export interface TechnicalIndicatorSnapshot {
  symbol: string
  market: Market
  adjMode: OhlcvAdjustmentMode
  barCount: number
  asOfDate: string | null
  latestClose: number | null
  ma5: number | null
  ma10: number | null
  ma20: number | null
  ma30?: number | null
  ma60: number | null
  ma120?: number | null
  ma200?: number | null
  ma250?: number | null
  maAlignment: TechnicalMaAlignment
  biasMa5Pct: number | null
  biasMa20Pct: number | null
  overextendedAboveMa5: boolean
  rsi14: number | null
  rsiZone: 'oversold' | 'overbought' | 'neutral' | 'insufficient'
  kdjK?: number | null
  kdjD?: number | null
  kdjJ?: number | null
  macdDif: number | null
  macdDea: number | null
  macdHist: number | null
  macdCross: 'golden_cross' | 'death_cross' | 'none'
  bollUpper: number | null
  bollMid: number | null
  bollLower: number | null
  bollPositionPct: number | null
  atr14: number | null
  atrPct: number | null
  volumeRatio5d: number | null
  volumeRatio20d: number | null
  support60d: number | null
  resistance60d: number | null
  high180d: number | null
  low180d: number | null
  drawdownFrom180dHighPct: number | null
  buyZoneSignal: TechnicalBuyZoneSignal
}

export interface OhlcvWithIndicatorsResult {
  symbol: string
  market: Market
  currency: CurrencyCode | null
  adjMode: OhlcvAdjustmentMode
  bars: OhlcvBarRecord[]
  series: TechnicalIndicatorSeriesPoint[]
  snapshot: TechnicalIndicatorSnapshot
  lastSyncedAt: string | null
  source: string | null
  dataQuality?: MarketDataQualitySummary
  splitJumpWarnings?: string[]
  provisionalBarExcluded?: boolean
  latestChangePct?: number | null
  sourceUsed?: string | null
  fallbackUsed?: boolean
  fallbackChainTried?: string[]
}

export type MarketRegimeLabel =
  | 'risk_on'
  | 'balanced'
  | 'cautious'
  | 'risk_off'
  | 'insufficient'

export interface MarketRegimeIndexItem {
  code: string
  name: string
  symbol: string
  market: Market
  currency: CurrencyCode
  asOfDate: string | null
  latestClose: number | null
  return5dPct: number | null
  return20dPct: number | null
  rsi14: number | null
  aboveMa20: boolean | null
  aboveMa60: boolean | null
  trend: 'uptrend' | 'sideways' | 'downtrend' | 'insufficient'
}

export type MarketRegimeSeriesAssetBucket = 'equity' | 'precious_metals'

export type PreciousMetalsState =
  | 'uptrend'
  | 'sideways'
  | 'downtrend'
  | 'mixed'
  | 'unavailable'

export type MarketRegimeConfidence = 'high' | 'medium' | 'low'

export interface EquityBreadthBreakdown {
  status: 'available' | 'unavailable'
  regime: MarketRegimeLabel
  breadthPct: number | null
  advancingCount: number
  decliningCount: number
  sidewaysCount: number
  validCount: number
  totalCount: number
  coverageRatio: number
  sufficientCoverage: boolean
  confidence: MarketRegimeConfidence
  abstentionReason: string | null
  indices: MarketRegimeIndexItem[]
}

export interface PreciousMetalsTrendSummary {
  state: PreciousMetalsState
  advancingCount: number
  decliningCount: number
  sidewaysCount: number
  validCount: number
  totalCount: number
  breadthPct: number | null
  indices: MarketRegimeIndexItem[]
}

export interface MarketRegimeSnapshot {
  asOfDate: string
  regime: MarketRegimeLabel
  advancingCount: number
  decliningCount: number
  totalIndices: number
  breadthPct: number | null
  indices: MarketRegimeIndexItem[]
  equityBreadth?: EquityBreadthBreakdown
  preciousMetalsTrend?: PreciousMetalsTrendSummary
  equityValidCount?: number
  equityTotalCount?: number
  equityCoverageRatio?: number
  preciousMetalsValidCount?: number
  preciousMetalsState?: PreciousMetalsState
  confidence?: MarketRegimeConfidence
  abstained?: boolean
  abstentionReason?: string | null
}

export interface BatchOhlcvSyncInput {
  includeHoldings?: boolean
  includeWatchlist?: boolean
  includeBuiltinBenchmarks?: boolean
  rangeDays?: number
  adjMode?: OhlcvAdjustmentMode
  maxSymbols?: number
}

export interface BatchOhlcvSyncItemResult {
  symbol: string
  market: Market
  status: 'ok' | 'failed' | 'skipped'
  barsUpserted: number
  totalBars: number
  errorMessage: string | null
}

export interface BatchOhlcvSyncResult {
  requestedCount: number
  succeededCount: number
  failedCount: number
  skippedCount: number
  totalBarsUpserted: number
  offlineAborted: boolean
  items: BatchOhlcvSyncItemResult[]
  completedAt: string
}

export type ChipDistributionState =
  | 'low_concentration_accumulating'
  | 'breakout_profit_locked'
  | 'high_divergence_distribution'
  | 'overhead_trapped'
  | 'insufficient'

export interface ChipDistributionBin {
  price: number
  chipPct: number
  isProfit: boolean
}

export interface ChipDistributionResult {
  symbol: string
  market: Market
  asOfDate: string | null
  currentPrice: number | null
  winnerRatioPct: number | null
  avgCostPrice: number | null
  cost90Low: number | null
  cost90High: number | null
  concentration90Pct: number | null
  cost70Low: number | null
  cost70High: number | null
  concentration70Pct: number | null
  mainPeakPrice: number | null
  supportPeakPrice: number | null
  resistancePeakPrice: number | null
  chipState: ChipDistributionState
  bins: ChipDistributionBin[]
  barCount: number
  zeroVolumeSkippedBars?: number
  turnoverSource?: 'exchange_turnover' | 'relative_volume' | 'unavailable'
  dataQuality?: MarketDataQualitySummary
}

export type ShortTermEmotionPhase =
  | 'ice_point'
  | 'repair'
  | 'fermentation'
  | 'climax'
  | 'divergence_retreat'
  | 'insufficient'

export interface LimitUpStockItem {
  symbol: string
  name: string
  market: Market
  changePct: number
  latestPrice: number | null
  consecutiveBoards: number
  firstSealTime: string | null
  lastSealTime: string | null
  reopenCount: number
  turnoverRatePct: number | null
  sealedAmountYuan: number | null
  industryOrTheme: string | null
  isBrokenBoard: boolean
}

export interface ConsecutiveBoardTier {
  boards: number
  count: number
  stocks: LimitUpStockItem[]
}

export interface DragonTigerEntry {
  tradeDate: string
  symbol: string
  name: string
  market: Market
  changePct: number | null
  closePrice: number | null
  netBuyYuan: number | null
  buyAmountYuan: number | null
  sellAmountYuan: number | null
  reason: string
  seatTags: string[]
}

export interface HotThemeSummary {
  theme: string
  limitUpCount: number
  maxBoards: number
  leaderSymbol: string
  leaderName: string
}

export interface ShortTermSentimentSnapshot {
  tradeDate: string
  source: string
  offlineFallback: boolean
  emotionPhase: ShortTermEmotionPhase
  emotionScore: number
  limitUpCount: number
  brokenBoardCount: number
  limitDownCount: number
  sealRatePct: number | null
  brokenBoardRatePct: number | null
  maxConsecutiveBoards: number
  spaceDragon: LimitUpStockItem | null
  boardLadder: ConsecutiveBoardTier[]
  brokenBoardList: LimitUpStockItem[]
  topThemes: HotThemeSummary[]
  dragonTigerList: DragonTigerEntry[]
  riskDisciplineNote: string
  disclaimer: string
  fetchedAt: string
  dataQuality?: MarketDataQualitySummary
  limitUpTotalCount?: number | null
  brokenBoardTotalCount?: number | null
  partialSourceFailure?: boolean
}

export type FundamentalsValuationBand =
  | 'undervalued'
  | 'fair'
  | 'elevated'
  | 'negative_earnings'
  | 'unavailable'

export interface FundamentalsSnapshotRecord {
  symbol: string
  market: Market
  name: string | null
  currency: CurrencyCode | null
  peTtm: number | null
  peDynamic?: number | null
  peStatic?: number | null
  pbRatio: number | null
  dividendYieldPct: number | null
  roePct: number | null
  totalMarketCap: number | null
  floatMarketCap: number | null
  valuationBand: FundamentalsValuationBand
  source: string | null
  offlineFallback: boolean
  fetchedAt: string
  dataQuality?: MarketDataQualitySummary
  fallbackChainTried?: string[]
  fallbackUsed?: boolean
  degradedReason?: string | null
}

export type MacroRiskIndicatorCode =
  | 'VIX'
  | 'US10Y'
  | 'DXY'
  | 'CSI500'
  | 'CHINEXT'
  | 'STAR50'

export interface MacroRiskIndicatorItem {
  code: MacroRiskIndicatorCode
  name: string
  symbol: string
  market: Market
  value: number | null
  changePct: number | null
  unit: 'index' | 'pct'
  stressLevel: 'calm' | 'elevated' | 'stress' | 'unavailable'
  asOfDate: string | null
  source: string | null
}

export type CrossAssetCommodityCode = 'GOLD' | 'OIL'

export interface CrossAssetCommodityIndicatorItem {
  code: CrossAssetCommodityCode
  name: string
  symbol: string
  market: Market
  value: number | null
  changePct: number | null
  unit: 'usd_oz' | 'cny_gram' | 'usd_bbl'
  asOfDate: string | null
  source: string | null
  fallbackUsed: boolean
}

export interface CrossAssetCommoditiesSnapshot {
  fetchedAt: string
  offlineFallback: boolean
  gold: CrossAssetCommodityIndicatorItem
  oil: CrossAssetCommodityIndicatorItem
  items: CrossAssetCommodityIndicatorItem[]
}

export interface MacroRiskIndicatorsSnapshot {
  fetchedAt: string
  offlineFallback: boolean
  items: MacroRiskIndicatorItem[]
  summaryLevel: 'calm' | 'elevated' | 'stress' | 'unavailable'
  coverageCount?: number
  totalCount?: number
  dataQuality?: MarketDataQualitySummary
  crossAssetCommodities?: CrossAssetCommoditiesSnapshot
}

export const INSTRUMENT_TYPES = [
  'stock',
  'etf',
  'index',
  'fund',
  'gold',
  'crypto',
  'cash',
  'bond',
  'other'
] as const

export type InstrumentType = (typeof INSTRUMENT_TYPES)[number]

export type ProviderSymbolMap = Readonly<Record<string, string>>

export interface InstrumentIdentity {
  market: Market
  exchange: string
  standardSymbol: string
  assetType: InstrumentType
  currency: CurrencyCode
  quoteUnit: PriceUnit
  tradingTimezone: string
  providerSymbolMap: ProviderSymbolMap
  instrumentType: InstrumentType
  canonicalSymbol: string
  displaySymbol: string
  identityKey: string
}

export const MARKET_DATA_QUALITY_STATUSES = [
  'fresh',
  'intraday',
  'stale',
  'partial',
  'unavailable',
  'unsupported',
  'invalid'
] as const

export type MarketDataQualityStatus = (typeof MARKET_DATA_QUALITY_STATUSES)[number]

export interface MarketDataQualitySummary {
  source: string | null
  identityKey: string
  asOfDate: string | null
  fetchedAt: string
  lastSuccessAt: string | null
  status: MarketDataQualityStatus
  adjustmentMode?: OhlcvAdjustmentMode
  coveragePct: number | null
  warnings: string[]
  failureReason?: string | null
}

export const CAPITAL_FLOW_STATUSES = [
  'available',
  'empty',
  'unsupported',
  'source_disabled',
  'fetch_failed'
] as const

export type CapitalFlowStatus = (typeof CAPITAL_FLOW_STATUSES)[number]

export interface CapitalFlowSnapshot {
  symbol: string
  market: Market
  asOfDate: string | null
  mainNetInflow: number | null
  superLargeNetInflow: number | null
  largeNetInflow: number | null
  mainNetInflowPct: number | null
  status: CapitalFlowStatus
  reason: string | null
  source: string | null
  fetchedAt: string
}

export interface ResolvedInstrumentMatch {
  symbol: string
  canonicalSymbol: string
  market: Market
  exchange: string
  instrumentType: InstrumentType
  name: string
  nameEn?: string
  currency: CurrencyCode
  priceUnit: PriceUnit
  assetClass: AssetClass
  confidence: 'exact' | 'high' | 'medium'
  matchedBy: 'symbol' | 'local_asset' | 'local_watchlist' | 'builtin_catalog'
}

export interface InstrumentDataQualityCard {
  symbol: string
  market: Market
  identityKey: string
  quoteStatus: MarketDataQualityStatus
  quoteAsOf: string | null
  ohlcvConfirmedCount: number
  ohlcvProvisionalExcluded: number
  ohlcvAdjMode: OhlcvAdjustmentMode
  ohlcvSplitJumpClean: boolean
  fundamentalsCoverage: string
  fundamentalsStatus: MarketDataQualityStatus
  capitalFlowStatus: CapitalFlowStatus
  overallConfidence: 'high' | 'medium' | 'low'
  warnings: string[]
  generatedAt: string
}

export const CANDLESTICK_PATTERN_IDS = [
  'hammer',
  'shooting_star',
  'bullish_engulfing',
  'bearish_engulfing',
  'morning_star',
  'evening_star',
  'doji_reversal',
  'volume_breakout_bar',
  'shrink_pullback_bar'
] as const

export type CandlestickPatternId = (typeof CANDLESTICK_PATTERN_IDS)[number]

export interface CandlestickPatternEvidence {
  patternId: CandlestickPatternId
  name: string
  barDate: string
  bias: 'bullish' | 'bearish' | 'neutral'
  strength: 'strong' | 'moderate'
  confirmedVolume: boolean
  description: string
}

export interface SectorBoardRankingItem {
  code: string
  name: string
  kind: 'industry' | 'concept'
  changePct: number
  mainNetInflow: number | null
  leadingStockName: string | null
  leadingStockSymbol: string | null
  risingCount: number | null
  fallingCount: number | null
  userExposureBps: number
  userDirectSymbols: string[]
  userLookThroughOverlap: boolean
}

export interface MarketStructureBreadthStats {
  market: 'CN_A' | 'US'
  risingCount: number | null
  fallingCount: number | null
  flatCount: number | null
  aboveMa20Pct: number | null
  aboveMa60Pct: number | null
  newHigh60dCount: number | null
  newLow60dCount: number | null
  breadthScore: number | null
  regimeNote: string
}

export interface MarketBreadthAndSectorsSnapshot {
  fetchedAt: string
  offlineFallback: boolean
  sectors: SectorBoardRankingItem[]
  concepts: SectorBoardRankingItem[]
  breadth: MarketStructureBreadthStats[]
  dataQuality: MarketDataQualitySummary
}

export type SymbolCatalystStatus =
  | 'ok'
  | 'empty_confirmed'
  | 'source_failed'
  | 'offline_cache'
  | 'not_applicable'

export type SymbolCatalystCategory = 'filing' | 'earnings' | 'dividend' | 'risk_notice' | 'news'

export type SymbolCatalystSentimentHint = 'positive' | 'neutral' | 'caution'

export type CatalystOverallTone = 'positive' | 'caution' | 'mixed' | 'neutral' | 'unavailable'

export interface CatalystSentimentSummary {
  positiveCount: number
  cautionCount: number
  neutralCount: number
  overallTone: CatalystOverallTone
}

export type MarketNewsflashScope = 'all' | 'cn' | 'global'

export type MarketNewsflashSourceId = 'sina_724' | 'eastmoney_724' | 'yahoo_market_rss'

export interface MarketNewsflashItem extends TranslatedContentFields {
  id: string
  title: string
  summary?: string
  publishedAt: string
  source: MarketNewsflashSourceId
  region: 'cn' | 'global'
  url: string
  category: SymbolCatalystCategory
  sentimentHint: SymbolCatalystSentimentHint
  important?: boolean
}

export interface MarketNewsflashResponse {
  scope: MarketNewsflashScope
  status: SymbolCatalystStatus
  items: MarketNewsflashItem[]
  sentimentSummary: CatalystSentimentSummary
  sourcesTried: string[]
  degradedReason: string | null
  fetchedAt: string
}

export interface SymbolCatalystItem extends TranslatedContentFields {
  id: string
  title: string
  publishedAt: string
  source: string
  category: SymbolCatalystCategory
  url: string
  summary?: string
  sentimentHint?: SymbolCatalystSentimentHint
}

export interface SymbolCatalystResponse {
  symbol: string
  market: Market
  status: SymbolCatalystStatus
  items: SymbolCatalystItem[]
  sourcesTried: string[]
  degradedReason: string | null
  fetchedAt: string
  catalystSentimentSummary?: CatalystSentimentSummary
  marketNewsflash?: MarketNewsflashItem[]
}

export interface GetSymbolCatalystsInput {
  symbol: string
  market: Market
  forceRefresh?: boolean
  limit?: number
  includeMarketNewsflash?: boolean
}

export interface GlobalMarketIndexTrendPoint {
  date: string
  close: number
  normalized: number
  volume?: number | null
  open?: number | null
  high?: number | null
  low?: number | null
}

export interface GlobalMarketIndexTrendItem {
  code: string
  symbol: string
  market: Market
  name: string
  currency: CurrencyCode
  latestClose: number | null
  prevClose: number | null
  dayChangePct: number | null
  rangeReturnPct: number | null
  ma20: number | null
  ma60: number | null
  aboveMa20: boolean | null
  aboveMa60: boolean | null
  volatility60dPct: number | null
  series: GlobalMarketIndexTrendPoint[]
}

export interface GlobalMarketTrendsSnapshot {
  asOfDate: string
  rangeDays: number
  indices: GlobalMarketIndexTrendItem[]
}

export interface GetGlobalMarketTrendsInput {
  rangeDays?: number
  forceRefresh?: boolean
}
