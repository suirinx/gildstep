// Pre-trade simulator, quant screener/backtest, screening funnel, declarative strategies & paper execution types.

import type {
  CustomStrategyBacktestBlockedReason,
  CustomStrategyBacktestComputeMode,
  CustomStrategyBacktestEquityPoint,
  CustomStrategyBacktestExecutionMode,
  CustomStrategyBacktestExitReason,
  CustomStrategyBacktestInput,
  CustomStrategyBacktestResult,
  CustomStrategyBacktestSummary,
  CustomStrategyBacktestTrade,
  CustomStrategyOverfitRisk,
  CustomStrategyWalkForwardReport,
  CustomStrategyWalkForwardRollingWindow,
  CustomStrategyWalkForwardSegment,
  CustomStrategyWalkForwardValidationKind,
  CustomStrategyWorkerExecutionInfo
} from '../../engine/quantLab'
import type {
  CustomStrategyBarSignalsResult,
  CustomStrategyDefinition,
  CustomStrategyEffectiveExitMode,
  CustomStrategyEvaluation,
  CustomStrategyMetric,
  CustomStrategyOperator,
  CustomStrategyRule,
  CustomStrategySimulationMode,
  EvaluateCustomStrategyBarSignalsOptions,
  MergedDeclarativeStrategyDefinition,
  PointInTimeFundamentalRecord,
  PrecomputedBarIndicatorSeries,
  StrategyDefinitionSource
} from '../../engine/strategyRegistry'
import type {
  AssetClass,
  CurrencyCode,
  Market,
  ViewScope
} from './core'
import type {
  CandlestickPatternEvidence,
  OhlcvAdjustmentMode,
  TechnicalBuyZoneSignal,
  TechnicalMaAlignment
} from './market'

export type {
  CustomStrategyBacktestBlockedReason,
  CustomStrategyBacktestComputeMode,
  CustomStrategyBacktestEquityPoint,
  CustomStrategyBacktestExecutionMode,
  CustomStrategyBacktestExitReason,
  CustomStrategyBacktestInput,
  CustomStrategyBacktestResult,
  CustomStrategyBacktestSummary,
  CustomStrategyBacktestTrade,
  CustomStrategyBarSignalsResult,
  CustomStrategyDefinition,
  CustomStrategyEffectiveExitMode,
  CustomStrategyEvaluation,
  CustomStrategyMetric,
  CustomStrategyOperator,
  CustomStrategyOverfitRisk,
  CustomStrategyRule,
  CustomStrategySimulationMode,
  CustomStrategyWalkForwardReport,
  CustomStrategyWalkForwardRollingWindow,
  CustomStrategyWalkForwardSegment,
  CustomStrategyWalkForwardValidationKind,
  CustomStrategyWorkerExecutionInfo,
  EvaluateCustomStrategyBarSignalsOptions,
  MergedDeclarativeStrategyDefinition,
  PointInTimeFundamentalRecord,
  PrecomputedBarIndicatorSeries,
  StrategyDefinitionSource
}

export type PreTradeActionKind = 'buy' | 'sell'

export interface PreTradeTranchePlan {
  index: number
  label: string
  amountMinor: number
  quantityScaled: number | null
  suggestedPriceScaled: number | null
  rationale: string
}

export interface PreTradeImpactRequest {
  symbol: string
  market: Market
  assetId?: string | null
  accountId?: string | null
  action: PreTradeActionKind
  plannedAmountMinor?: number | null
  plannedQuantityScaled?: number | null
  unitPriceScaled?: number | null
  currency?: CurrencyCode
  tranches?: number
  scope?: ViewScope
  groupScopeKey?: string
  asOfDate?: string
}

export interface PreTradeRiskChangeItem {
  id: string
  statusBefore: 'normal' | 'warning' | 'alert' | 'unavailable'
  statusAfter: 'normal' | 'warning' | 'alert' | 'unavailable'
  metricBefore: string
  metricAfter: string
  escalated: boolean
}

export interface PreTradeOverlapHit {
  underlyingSymbol: string
  underlyingName: string
  existingWeightBps: number
  projectedWeightBps: number
  deltaBps: number
  sharedByFunds: string[]
}

export interface PreTradeStressDelta {
  scenarioId: string
  scenarioName: string
  lossBeforeMinor: number
  lossAfterMinor: number
  lossDeltaMinor: number
  drawdownBeforeBps: number
  drawdownAfterBps: number
}

export interface PreTradeCashImpact {
  availableCashBeforeBaseMinor: number
  availableCashAfterBaseMinor: number
  realInvestableBeforeBaseMinor: number
  realInvestableAfterBaseMinor: number
  reserve30dBaseMinor: number
  breachesReserveRedline: boolean
  shortfallDeltaBaseMinor: number
  reserveWindowDays?: number
  fxComplete?: boolean
  sellCappedToHolding?: boolean
  effectivePlannedAmountBaseMinor?: number
}

export interface PreTradeImpactResult {
  symbol: string
  market: Market
  assetName: string
  currency: CurrencyCode
  baseCurrency: CurrencyCode
  action: PreTradeActionKind
  plannedAmountMinor: number
  plannedAmountBaseMinor: number
  estimatedUnitPriceScaled: number | null
  estimatedQuantityScaled: number | null
  estimatedFeeBaseMinor: number
  cashImpact: PreTradeCashImpact
  concentrationImpact: {
    symbolWeightBeforeBps: number
    symbolWeightAfterBps: number
    assetClass: AssetClass
    assetClassWeightBeforeBps: number
    assetClassWeightAfterBps: number
    marketWeightBeforeBps: number
    marketWeightAfterBps: number
    currencyWeightBeforeBps: number
    currencyWeightAfterBps: number
    maxDriftBeforeBps: number | null
    maxDriftAfterBps: number | null
  }
  riskFlagChanges: PreTradeRiskChangeItem[]
  overlapHits: PreTradeOverlapHit[]
  stressDeltas: PreTradeStressDelta[]
  technicalGuardrail: {
    available: boolean
    biasMa5Pct: number | null
    overextendedAboveMa5: boolean
    buyZoneSignal: TechnicalBuyZoneSignal | null
    maAlignment: TechnicalMaAlignment | null
    recommendedTranches: PreTradeTranchePlan[]
  }
  overallVerdict: 'clear' | 'caution' | 'blocked_recommended'
  warnings: string[]
  computedAt: string
}

export const QUANT_FACTOR_STRATEGIES = [
  'quality_value',
  'low_vol_dividend',
  'momentum_anti_chase'
] as const

export type QuantFactorStrategyId = (typeof QUANT_FACTOR_STRATEGIES)[number]

export interface QuantScreenerRequest {
  strategyId?: QuantFactorStrategyId
  includeHoldings?: boolean
  includeWatchlist?: boolean
  includeBuiltinEtfs?: boolean
  limit?: number
}

export type ScreeningEvidenceKind = 'observed' | 'inferred' | 'unknown'

export interface ScreeningEvidenceItem {
  code: string
  text: string
  source: string
  evidenceKind: ScreeningEvidenceKind
}

export interface QuantScreenerItem {
  symbol: string
  market: Market
  name: string
  sourceBucket: 'holding' | 'watchlist' | 'builtin_etf'
  score: number
  rank: number
  factorScores: {
    trendScore: number
    volatilityScore: number
    pullbackScore: number
    liquidityScore: number
    incomeOrYieldScore: number
  }
  metrics: {
    return20dBps: number | null
    return60dBps: number | null
    annualizedVolBps: number | null
    drawdown180dPct: number | null
    biasMa5Pct: number | null
    rsi14: number | null
    buyZoneSignal: TechnicalBuyZoneSignal | null
  }
  whySelected: string[]
  whySelectedEvidence?: ScreeningEvidenceItem[]
  whyNowEvidence?: ScreeningEvidenceItem[]
  whyCaution: string[]
  barCount: number
  asOfDate: string | null
  factorSource?: 'real_fundamentals' | 'price_heuristic_fallback'
  fundamentalHighlights?: string[]
}

export interface QuantScreenerResult {
  strategyId: QuantFactorStrategyId
  universeCount: number
  qualifiedCount: number
  insufficientDataCount: number
  items: QuantScreenerItem[]
  computedAt: string
}

export interface EtfRotationRequest {
  lookbackShortDays?: number
  lookbackLongDays?: number
  topN?: number
  absMomentumThresholdBps?: number
  roundTripCostBps?: number
  universeSymbols?: Array<{ symbol: string; market: Market; name?: string }>
}

export interface EtfRotationCandidate {
  symbol: string
  market: Market
  name: string
  isHeld: boolean
  shortReturnBps: number | null
  longReturnBps: number | null
  compositeScoreBps: number | null
  absMomentumPass: boolean
  annualizedVolBps: number | null
  targetWeightBps: number
  currentWeightBps: number
  rank: number
  barCount: number
  asOfDate: string | null
}

export interface EtfRotationResult {
  regimeMode: 'invested' | 'defensive_cash' | 'insufficient_data'
  topN: number
  lookbackShortDays: number
  lookbackLongDays: number
  absMomentumThresholdBps: number
  roundTripCostBps: number
  candidates: EtfRotationCandidate[]
  recommendedSymbols: string[]
  estimatedTurnoverBps: number
  estimatedSwitchCostBps: number
  netExpectedEdgeNote: string
  computedAt: string
}

export const QUANT_BACKTEST_STRATEGIES = [
  'etf_dual_momentum',
  'ma_trend_filter',
  'dca_periodic'
] as const

export type QuantBacktestStrategyId = (typeof QUANT_BACKTEST_STRATEGIES)[number]

export interface QuantBacktestRequest {
  strategyId: QuantBacktestStrategyId
  symbol?: string
  market?: Market
  universe?: Array<{ symbol: string; market: Market; name?: string }>
  lookbackDays?: number
  fastMa?: number
  slowMa?: number
  rebalanceIntervalDays?: number
  commissionBps?: number
  slippageBps?: number
  initialCapitalBaseMinor?: number
  benchmarkSymbol?: string
  benchmarkMarket?: Market
  enableWalkForward?: boolean
}

export interface QuantBacktestEquityPoint {
  date: string
  strategyNav: number
  benchmarkNav: number | null
  drawdownBps: number
}

export interface QuantBacktestSensitivityCell {
  paramLabel: string
  paramValueA: number
  paramValueB: number
  cagrBps: number | null
  sharpeRatio: number | null
  maxDrawdownBps: number | null
}

export interface QuantBacktestResult {
  strategyId: QuantBacktestStrategyId
  status: 'ok' | 'insufficient_data'
  startDate: string | null
  endDate: string | null
  tradingDays: number
  totalReturnBps: number | null
  cagrBps: number | null
  xirrBps?: number | null
  capitalWeightedReturnBps?: number | null
  benchmarkReturnBps: number | null
  excessReturnBps: number | null
  maxDrawdownBps: number | null
  annualizedVolBps: number | null
  sharpeRatio: number | null
  winRateBps: number | null
  tradeCount: number
  totalCostBps: number
  equityCurve: QuantBacktestEquityPoint[]
  parameterStability: QuantBacktestSensitivityCell[]
  walkForward?: WalkForwardSplitSummary | null
  disclaimer: string
  computedAt: string
}

export type ExecutionTargetMode = 'paper' | 'live_bridge'

export type ExecutionBridgeAdapterId =
  | 'paper_sim'
  | 'miniqmt_loopback'
  | 'futu_opend_loopback'
  | 'ibkr_tws_loopback'
  | 'custom_local_bridge'

export type AutoOrderRuleKind =
  | 'limit_up_breakout'
  | 'pullback_buy'
  | 'stop_profit_loss'
  | 'manual_conditional'

export type AutoOrderSide = 'buy' | 'sell'

export type AutoOrderRuleStatus = 'active' | 'paused' | 'triggered' | 'cancelled' | 'expired'

export type ExecutionOrderStatus =
  | 'pending_confirm'
  | 'queued'
  | 'filled'
  | 'partial'
  | 'rejected'
  | 'cancelled'
  | 'failed'

export interface ExecutionBridgeConfig {
  liveBridgeEnabled: boolean
  adapter: ExecutionBridgeAdapterId
  loopbackEndpointUrl: string
  requireHumanConfirmForLive: boolean
  emergencyKillSwitch: boolean
  maxSingleOrderMinor: number
  maxDailyOrderCount: number
  maxDailyLossBps: number
  enforceCnTPlus1: boolean
  paperCommissionBps: number
  paperStampDutySellBps: number
  paperSlippageBps: number
  updatedAt: string
}

export interface PaperAccountRecord {
  id: string
  currency: CurrencyCode
  initialCashMinor: number
  cashMinor: number
  frozenCashMinor: number
  holdingsMarketValueMinor: number
  totalEquityMinor: number
  realizedPnlMinor: number
  unrealizedPnlMinor: number
  totalReturnBps: number
  dailyStartEquityMinor: number
  dailyPnlBps: number
  updatedAt: string
}

export interface PaperPositionRecord {
  symbol: string
  market: Market
  name: string
  currency: CurrencyCode
  quantityShares: number
  sellableShares: number
  avgCostScaled: number
  lastPriceScaled: number
  marketValueMinor: number
  unrealizedPnlMinor: number
  unrealizedPnlBps: number
  lastBuyDate: string | null
  updatedAt: string
}

export interface AutoOrderRuleRecord {
  id: string
  symbol: string
  market: Market
  name: string
  side: AutoOrderSide
  ruleKind: AutoOrderRuleKind
  triggerPriceScaled: number | null
  stopLossPriceScaled?: number | null
  triggerPctBps: number | null
  limitPriceScaled: number | null
  quantityShares: number
  maxAmountMinor: number
  executionMode: ExecutionTargetMode
  requireHumanConfirm: boolean
  status: AutoOrderRuleStatus
  note: string | null
  lastEvaluatedAt: string | null
  triggeredAt: string | null
  createdAt: string
  updatedAt: string
}

export interface ExecutionOrderRecord {
  id: string
  ruleId: string | null
  idempotencyKey: string
  symbol: string
  market: Market
  name: string
  side: AutoOrderSide
  executionMode: ExecutionTargetMode
  adapter: ExecutionBridgeAdapterId
  requestedQtyShares: number
  filledQtyShares: number
  limitPriceScaled: number
  fillPriceScaled: number | null
  grossAmountMinor: number
  feeAndTaxMinor: number
  status: ExecutionOrderStatus
  riskDecisionReason: string | null
  bridgeResponseSummary: string | null
  createdAt: string
  updatedAt: string
}

export interface ExecutionAuditLogRecord {
  id: string
  eventType:
    | 'config_updated'
    | 'kill_switch_toggled'
    | 'rule_created'
    | 'rule_deleted'
    | 'rule_triggered'
    | 'risk_blocked'
    | 'order_pending_confirm'
    | 'order_confirmed'
    | 'order_rejected'
    | 'paper_filled'
    | 'bridge_dispatched'
    | 'bridge_failed'
    | 'live_preview_blocked'
    | 'order_cancelled'
    | 'paper_reset'
  severity: 'info' | 'warn' | 'danger'
  symbol: string | null
  orderId: string | null
  ruleId: string | null
  summary: string
  createdAt: string
}

export interface ExecutionRiskStatus {
  killSwitchActive: boolean
  liveBridgeEnabled: boolean
  dailyOrderCount: number
  maxDailyOrderCount: number
  dailyLossBps: number
  dailyLossBreakerTripped: boolean
  pendingConfirmCount: number
  liveDispatchDisabledReason?: string | null
}

export interface AutoExecutionStateSnapshot {
  config: ExecutionBridgeConfig
  riskStatus: ExecutionRiskStatus
  paperAccount: PaperAccountRecord
  paperPositions: PaperPositionRecord[]
  rules: AutoOrderRuleRecord[]
  orders: ExecutionOrderRecord[]
  pendingConfirmOrders?: ExecutionOrderRecord[]
  auditLogs: ExecutionAuditLogRecord[]
  isolationNotice: string
}

export interface UpsertAutoOrderRuleInput {
  id?: string
  symbol: string
  market: Market
  name: string
  side: AutoOrderSide
  ruleKind: AutoOrderRuleKind
  triggerPriceScaled?: number | null
  stopLossPriceScaled?: number | null
  triggerPctBps?: number | null
  limitPriceScaled?: number | null
  quantityShares: number
  maxAmountMinor: number
  executionMode: ExecutionTargetMode
  requireHumanConfirm?: boolean
  status?: AutoOrderRuleStatus
  note?: string | null
}

export interface PlaceExecutionOrderInput {
  symbol: string
  market: Market
  name: string
  side: AutoOrderSide
  quantityShares: number
  limitPriceScaled: number
  executionMode: ExecutionTargetMode
  idempotencyKey?: string
  ruleId?: string | null
  bypassConfirmIfAllowed?: boolean
}

export interface UpdateExecutionConfigInput {
  liveBridgeEnabled?: boolean
  adapter?: ExecutionBridgeAdapterId
  loopbackEndpointUrl?: string
  requireHumanConfirmForLive?: boolean
  emergencyKillSwitch?: boolean
  maxSingleOrderMinor?: number
  maxDailyOrderCount?: number
  maxDailyLossBps?: number
  enforceCnTPlus1?: boolean
  paperCommissionBps?: number
  paperStampDutySellBps?: number
  paperSlippageBps?: number
}

export interface EvaluateAutoRulesInput {
  quotesBySymbol?: Record<
    string,
    {
      priceScaled: number
      changePctBps?: number
      isLimitUp?: boolean
      isOffline?: boolean
      quoteDate?: string
    }
  >
  tradeDate?: string
}

export interface EvaluateAutoRulesResult {
  evaluatedCount: number
  triggeredCount: number
  blockedCount: number
  ordersCreated: ExecutionOrderRecord[]
  state: AutoExecutionStateSnapshot
}

export const DECLARATIVE_STRATEGY_IDS = [
  'ma_golden_cross',
  'rsi_mean_reversion',
  'volume_breakout',
  'shrink_pullback',
  'bollinger_squeeze',
  'turtle_donchian',
  'vcp_breakout',
  'growth_quality',
  'low_vol_dividend',
  'portfolio_rebalance',
  'vcp_volatility_contraction',
  'bollinger_squeeze_release',
  'turtle_donchian_breakout',
  'shrink_volume_pullback',
  'bottom_volume_accumulation',
  'box_range_oscillation',
  'one_yang_three_yin',
  'chan_divergence_pivot',
  'wave_impulse_pullback',
  'momentum_quality_rank',
  'dragon_head_leader',
  'expectation_repricing_catalyst'
] as const

export type DeclarativeStrategyId = (typeof DECLARATIVE_STRATEGY_IDS)[number]

export type StrategyConsensusStance = 'bullish' | 'neutral' | 'bearish' | 'insufficient'

export type StrategyEvaluationBias = 'bullish' | 'neutral' | 'bearish' | 'unavailable'

export interface StrategyPosteriorWeightEntry {
  weight: number
  evaluatedSamples: number
  smoothedHitRatePct?: number | null
}

export type StrategyPosteriorWeightsMap = Readonly<Record<string, StrategyPosteriorWeightEntry>>

export interface ComputeStrategyConsensusOptions {
  weightsByStrategyId?: StrategyPosteriorWeightsMap | null
  minSampleSufficient?: number
}

export interface StrategyConsensusSummary {
  total: number
  evaluated: number
  bullishCount: number
  neutralCount: number
  bearishCount: number
  unavailableCount: number
  overallStance: StrategyConsensusStance
  scorePct: number
  weightedScorePct: number
  weightedBullishShare: number
  weightedBearishShare: number
  weightedStance: StrategyConsensusStance
  calibratedStrategyCount: number
  appliedWeightsById: Record<string, number>
}

export interface DeclarativeStrategyEvaluation {
  strategyId: DeclarativeStrategyId
  name: string
  category: 'trend' | 'mean_reversion' | 'breakout' | 'fundamental' | 'portfolio'
  triggered: boolean
  score: number
  confidence: 'high' | 'medium' | 'low'
  evidence: string[]
  invalidation: string
  missingDataNotes: string[]
  status?: 'evaluated' | 'unavailable'
  bias?: StrategyEvaluationBias
}

export interface InstrumentStrategiesAndPatternsResult {
  symbol: string
  market: Market
  asOfDate: string | null
  confirmedBarCount: number
  strategies: DeclarativeStrategyEvaluation[]
  customStrategies?: CustomStrategyEvaluation[]
  patterns: CandlestickPatternEvidence[]
  fundamentalsUsed: boolean
  generatedAt: string
}

export const SCREENING_FUNNEL_TIERS = [
  'L1_holdings',
  'L2_watchlist',
  'L3_core_etfs',
  'L4_cn_us_sectors'
] as const

export type ScreeningFunnelTier = (typeof SCREENING_FUNNEL_TIERS)[number]

export const US_SECTOR_PRESETS = [
  'all',
  'tech_semi',
  'healthcare',
  'financials',
  'consumer',
  'energy_industrial',
  'dividend_defensive'
] as const

export type UsSectorPresetId = (typeof US_SECTOR_PRESETS)[number]

export interface ScreeningFunnelRequest {
  tiers?: ScreeningFunnelTier[]
  usSector?: UsSectorPresetId
  strategyFilter?: DeclarativeStrategyId | 'all'
  maxResults?: number
  plannedAmountBaseMinor?: number
}

export interface ScreeningFunnelCandidate {
  symbol: string
  market: Market
  name: string
  sectorTag: string
  tier: ScreeningFunnelTier
  strategyScore: number
  matchedStrategies: DeclarativeStrategyId[]
  buyZoneSignal: TechnicalBuyZoneSignal
  latestClose: number | null
  rsi14: number | null
  userAlreadyHeld: boolean
  userWeightBps: number
  lookThroughOverlapBps: number
  reserveSafetyStatus: 'safe' | 'caution' | 'shortfall' | 'unknown'
  dataDate: string | null
  reasons: string[]
  whySelectedEvidence?: ScreeningEvidenceItem[]
  whyNowEvidence?: ScreeningEvidenceItem[]
  cautions: string[]
}

export interface ScreeningFunnelResult {
  executedAt: string
  tiersIncluded: ScreeningFunnelTier[]
  usSector: UsSectorPresetId
  strategyFilter: DeclarativeStrategyId | 'all'
  totalUniverseCount: number
  coveredWithBarsCount: number
  coveragePct: number
  skippedInsufficientCount: number
  candidates: ScreeningFunnelCandidate[]
  reserveWindowDays: number
  personalRealInvestableBaseMinor: number | null
  degradedNotes: string[]
}

export interface WalkForwardSplitSummary {
  splitDate: string
  inSampleReturnBps: number
  inSampleSharpe: number | null
  outOfSampleReturnBps: number
  outOfSampleSharpe: number | null
  outOfSampleMaxDrawdownBps: number
  degradationRatio: number | null
  robustnessVerdict: 'robust' | 'moderate' | 'overfit_risk' | 'insufficient'
}

export interface PrewarmFunnelUniverseInput {
  tiers?: ScreeningFunnelTier[]
  markets?: Market[]
  usSector?: UsSectorPresetId
  includeHoldings?: boolean
  includeWatchlist?: boolean
  includeBuiltinEtfs?: boolean
  includeL4Universe?: boolean
  limit?: number
  rangeDays?: number
  adjMode?: OhlcvAdjustmentMode
  minCachedBars?: number
  forceRefresh?: boolean
}

export interface PrewarmFunnelUniverseResult {
  totalTargets: number
  alreadyCachedCount: number
  syncedCount: number
  failedCount: number
  skippedCount: number
  durationMs: number
  offlineAborted?: boolean
}

export interface CustomStrategyListResult {
  builtinCount: number
  customCount: number
  customStrategies: CustomStrategyDefinition[]
  mergedStrategies: MergedDeclarativeStrategyDefinition[]
}

export interface ImportCustomStrategiesInput {
  rawText: string
  replaceExisting?: boolean
}

export interface ImportCustomStrategiesResult {
  importedCount: number
  updatedCount: number
  skippedBuiltinCollisionIds: string[]
  importedIds: string[]
  totalCustomCount: number
  customStrategies: CustomStrategyDefinition[]
  mergedStrategies: MergedDeclarativeStrategyDefinition[]
}

export interface DeleteCustomStrategyResult {
  deleted: boolean
  strategyId: string
  remainingCustomCount: number
}

export interface ExportCustomStrategiesInput {
  format?: 'json' | 'yaml'
  strategyIds?: string[]
}

export interface ExportCustomStrategiesResult {
  format: 'json' | 'yaml'
  content: string
  count: number
  exportedAt: string
}

export interface RunCustomStrategyBacktestInput {
  strategyId: string
  symbol: string
  market: Market
  benchmarkSymbol?: string
  benchmarkMarket?: Market
  initialCapitalMinor?: number
  commissionBps?: number
  slippageBps?: number
  stopLossPct?: number | null
  takeProfitPct?: number | null
  positionSizePct?: number
  executionMode?: CustomStrategyBacktestExecutionMode
  simulationMode?: CustomStrategySimulationMode
  pointInTimeFundamentals?: readonly PointInTimeFundamentalRecord[] | null
}

export type RunCustomStrategyBacktestRequest = RunCustomStrategyBacktestInput
