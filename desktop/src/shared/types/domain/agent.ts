// Local AI agent, strategy lenses, decision signals, research dossier, sessions, follow-up & eval types.

import type {
  AgentGuardrailConsistency,
  AgentRunTelemetry,
  AgentStreamEvent,
  AgentStreamEventKind,
  AgentStreamEventPhase,
  AgentTrajectoryEvalSuiteResult,
  AgentTrajectoryScenarioResult,
  MultiLensAction,
  MultiLensArbitrationInput,
  MultiLensBearPerspective,
  MultiLensBullPerspective,
  MultiLensDisagreementLevel,
  MultiLensDisagreementPoint,
  MultiLensOrigin,
  MultiLensReserveStatus,
  MultiLensRiskOverride,
  MultiLensRiskOverrideRuleId,
  MultiLensRiskOverrideSeverity,
  MultiLensRiskPerspective,
  MultiLensStance,
  MultiLensSynthesis,
  PerSymbolArbitrationResult
} from '../../engine/agentTrajectoryEval'
import type {
  CrossAssetContextInput,
  CrossAssetContextResult,
  CrossAssetFactorDirection,
  CrossAssetFactorId,
  CrossAssetFactorSignal,
  CrossAssetMacroRegime,
  CrossAssetMetricInput
} from '../../engine/crossAssetContext'
import type {
  AssetClass,
  CurrencyCode,
  DataHealthGrade,
  Market,
  PriceUnit,
  ProfileId,
  ProxyMode,
  ViewScope
} from './core'
import type { DbHealthState, McpAccessMode } from './security'
import type {
  FxCapabilityRow,
  IntelItemRecord,
  IntelRegion,
  MarketCapabilityRow,
  MarketRegimeSnapshot,
  TechnicalBuyZoneSignal,
  TechnicalMaAlignment,
  WatchlistItemRecord,
  WatchlistTriggerStatus
} from './market'
import type { CustomStrategyDefinition } from './quant'
import type { AssetReviewDrawerData, RiskFlagId, RiskFlagStatus } from './portfolio'

export type {
  AgentGuardrailConsistency,
  AgentRunTelemetry,
  AgentStreamEvent,
  AgentStreamEventKind,
  AgentStreamEventPhase,
  AgentTrajectoryEvalSuiteResult,
  AgentTrajectoryScenarioResult,
  CrossAssetContextInput,
  CrossAssetContextResult,
  CrossAssetFactorDirection,
  CrossAssetFactorId,
  CrossAssetFactorSignal,
  CrossAssetMacroRegime,
  CrossAssetMetricInput,
  MultiLensAction,
  MultiLensArbitrationInput,
  MultiLensBearPerspective,
  MultiLensBullPerspective,
  MultiLensDisagreementLevel,
  MultiLensDisagreementPoint,
  MultiLensOrigin,
  MultiLensReserveStatus,
  MultiLensRiskOverride,
  MultiLensRiskOverrideRuleId,
  MultiLensRiskOverrideSeverity,
  MultiLensRiskPerspective,
  MultiLensStance,
  MultiLensSynthesis,
  PerSymbolArbitrationResult
}

export const WATCHLIST_ACTION_SEVERITIES = [
  'info',
  'opportunity',
  'caution',
  'unavailable'
] as const

export type WatchlistActionSeverity = (typeof WATCHLIST_ACTION_SEVERITIES)[number]

export interface WatchlistNextActionItem {
  watchlistId: string
  symbol: string
  name: string
  market: Market
  currency: CurrencyCode
  changeLabel: string
  statusLabel: string
  nextActionLabel: string
  severity: WatchlistActionSeverity
  latestReportId: string | null
  activeSignalAction: DecisionSignalAction | null
  activeSignalScore: number | null
  distanceToTargetBps: number | null
  drawdownFromHighBps: number | null
}

export const STRATEGY_LENS_IDS = [
  'rebalance_value',
  'quality_growth',
  'trend_anti_chase',
  'crisis_hedge',
  'dividend_cashflow'
] as const

export type StrategyLensId = (typeof STRATEGY_LENS_IDS)[number]

export interface StrategyLensDefinition {
  id: StrategyLensId
  name: string
  englishName: string
  summary: string
  focusPoints: string[]
  guardrailPrompt: string
  defaultHorizonDays: number
}

export const AGENT_PROVIDER_IDS = ['agy', 'codex', 'claude', 'ollama', 'api_key', 'custom_cli', 'manual_paste'] as const

export type AgentProviderId = (typeof AGENT_PROVIDER_IDS)[number]

export const AGENT_API_KEY_PROTOCOLS = ['openai_compatible', 'anthropic', 'gemini'] as const

export type AgentApiKeyProtocol = (typeof AGENT_API_KEY_PROTOCOLS)[number]

export const AGENT_DATA_SHARING_MODES = ['full', 'redacted'] as const

export type AgentDataSharingMode = (typeof AGENT_DATA_SHARING_MODES)[number]

export const BINDABLE_AGENT_PROVIDER_IDS = ['claude', 'codex', 'agy'] as const

export type BindableAgentProviderId = (typeof BINDABLE_AGENT_PROVIDER_IDS)[number]

export const AGENT_TARGET_MODES = ['portfolio', 'watchlist_batch', 'single_symbol'] as const

export type AgentTargetMode = (typeof AGENT_TARGET_MODES)[number]

export const AGENT_PRIVACY_MODES = ['full_amounts', 'privacy_ratio_only'] as const

export type AgentPrivacyMode = (typeof AGENT_PRIVACY_MODES)[number]

export const DECISION_SIGNAL_RAW_STATES = [
  'strong_buy',
  'buy',
  'accumulate',
  'hold',
  'watch',
  'trim',
  'reduce',
  'sell'
] as const

export type DecisionSignalRawState = (typeof DECISION_SIGNAL_RAW_STATES)[number]

export const DECISION_SIGNAL_ACTIONS = ['strong_buy', 'buy', 'watch', 'reduce', 'sell'] as const

export type DecisionSignalAction = (typeof DECISION_SIGNAL_ACTIONS)[number]

export const DECISION_SIGNAL_STATUSES = [
  'active',
  'expired',
  'invalidated',
  'closed',
  'archived'
] as const

export type DecisionSignalStatus = (typeof DECISION_SIGNAL_STATUSES)[number]

export const SIGNAL_OUTCOME_HORIZONS = ['3d', '7d', '30d', '60d'] as const

export type SignalOutcomeHorizon = (typeof SIGNAL_OUTCOME_HORIZONS)[number]

export const SIGNAL_OUTCOME_VERDICTS = ['hit', 'miss', 'neutral', 'pending'] as const

export type SignalOutcomeVerdict = (typeof SIGNAL_OUTCOME_VERDICTS)[number]

export const CUSTOM_CLI_ARGS_PRESETS = [
  'stdin_json',
  'prompt_file_arg',
  'output_file_arg',
  'claude_code_json'
] as const

export type CustomCliArgsPreset = (typeof CUSTOM_CLI_ARGS_PRESETS)[number]

export interface LocalAgentConfigRecord {
  preferredProvider: AgentProviderId
  includeAmounts: boolean
  privacyMode: AgentPrivacyMode
  defaultStrategyLens: StrategyLensId
  /** Main-process-managed display label of approved custom CLI binary (never renderer-writable raw path) */
  customCliLabel: string | null
  customCliConfigured: boolean
  customCliArgsPreset: CustomCliArgsPreset
  /** Optional weekday 15:15 Asia/Shanghai reminder persisted in main agent-config.json */
  marketCloseReminderEnabled: boolean
  /** Loopback-only Ollama base URL (default http://127.0.0.1:11434) */
  ollamaBaseUrl?: string
  /** Selected local Ollama model tag (e.g. qwen2.5:14b) */
  ollamaModel?: string | null
  /** Optional default model override flag passed to CLI / Ollama runs */
  defaultModelOverride?: string | null
  /** Optional post-market auto-review preference (OFF by default) */
  autoPostMarketReview?: boolean
  /** v1.4 data sharing policy: 'full' (default once actively configured) or 'redacted' (ratio-only). */
  dataSharingMode?: AgentDataSharingMode
  /** v1.4 Direct API Key provider protocol (non-secret metadata; secret lives exclusively in OS safeStorage). */
  apiKeyProtocol?: AgentApiKeyProtocol
  /** v1.4 Direct API Key provider HTTPS base URL (or loopback HTTP). */
  apiKeyBaseUrl?: string
  /** v1.4 Direct API Key provider model identifier. */
  apiKeyModel?: string | null
  /** Read-only indicator showing whether an encrypted API key is stored in OS safeStorage. */
  hasStoredApiKey?: boolean
  timeoutSeconds: number
  maxIntelHeadlines: number
  updatedAt: string
}

export interface UpdateLocalAgentConfigInput {
  preferredProvider?: AgentProviderId
  includeAmounts?: boolean
  privacyMode?: AgentPrivacyMode
  dataSharingMode?: AgentDataSharingMode
  apiKeyProtocol?: AgentApiKeyProtocol
  apiKeyBaseUrl?: string
  apiKeyModel?: string | null
  defaultStrategyLens?: StrategyLensId
  customCliArgsPreset?: CustomCliArgsPreset
  marketCloseReminderEnabled?: boolean
  ollamaBaseUrl?: string
  ollamaModel?: string | null
  defaultModelOverride?: string | null
  autoPostMarketReview?: boolean
  timeoutSeconds?: number
  maxIntelHeadlines?: number
}

export interface PickCustomAgentCliResult {
  selected: boolean
  customCliLabel: string | null
  customCliConfigured: boolean
  config: LocalAgentConfigRecord
}

export interface DetectedAgentProvider {
  provider: AgentProviderId
  displayName: string
  available: boolean
  executablePath: string | null
  versionText: string | null
  supportsJsonSchema: boolean
  reason: string | null
}

export interface AnalysisContextHoldingItem {
  symbol: string
  /** Omitted completely in privacy_ratio_only mode to prevent editable display-name leakage */
  name?: string
  market: Market
  assetClass: AssetClass
  currency: CurrencyCode
  weightBps: number
  returnPct: number | null
  missingPrice: boolean
  missingFx: boolean
  staleQuote: boolean
  taxonomyTags: string[]
  /** Present only when includeAmounts === true and privacyMode === 'full_amounts' */
  marketValueBaseMinor?: number | null
  costBasisBaseMinor?: number
  unrealizedPnlBaseMinor?: number
  quantityScaled?: number
  marketPriceScaled?: number | null
  avgCostUnitPriceScaled?: number
  accountLabel?: string
}

export interface AnalysisContextWatchlistItem {
  symbol: string
  /** Omitted completely in privacy_ratio_only mode to prevent editable display-name leakage */
  name?: string
  market: Market
  assetClass: AssetClass
  currency: CurrencyCode
  triggerStatus: WatchlistTriggerStatus
  /** Restricted to SAFE_STRATEGY_TAG_ALLOWLIST in privacy_ratio_only mode */
  strategyTag: string | null
  /** Omitted completely in privacy_ratio_only mode to prevent free-text leakage */
  thesisNote?: string | null
  distanceToTargetPct: number | null
  /** Present only when includeAmounts === true and privacyMode === 'full_amounts' */
  latestPriceScaled?: number | null
  targetBuyPriceScaled?: number | null
  high52wPriceScaled?: number | null
}

export interface AnalysisContextPack {
  packVersion: 1
  targetMode?: AgentTargetMode
  generatedAt: string
  asOfDate: string
  scope: ViewScope
  groupScopeKey: string
  baseCurrency: CurrencyCode
  privacyMode: AgentPrivacyMode
  includeAmounts: boolean
  strategyLens: StrategyLensDefinition
  focusSymbols: string[]
  dataHealthGrade: DataHealthGrade
  portfolioOverview: {
    holdingCount: number
    cashWeightBps: number | null
    liabilityToAssetBps: number | null
    cumulativeTwrPct: number | null
    maxDrawdownPct: number | null
    xirrPct: number | null
    valuationCoveragePct: number
    /** Monetary totals present only in full_amounts mode */
    totalAssetsBaseMinor?: number
    totalLiabilitiesBaseMinor?: number
    netWorthBaseMinor?: number
    cashAvailableBaseMinor?: number
    mandatoryReservedBaseMinor?: number | null
    personalRealInvestableBaseMinor?: number | null
  }
  holdings: AnalysisContextHoldingItem[]
  watchlist: AnalysisContextWatchlistItem[]
  riskExposure: {
    overallStatus: RiskFlagStatus
    flags: Array<{
      id: RiskFlagId
      title: string
      status: RiskFlagStatus
      metricText: string
      detail: string
    }>
    marketExposureBps: Array<{ market: string; weightBps: number }>
    currencyExposureBps: Array<{ currency: string; weightBps: number }>
  }
  cashflowAndObligations: {
    reserveWindowDays: number
    shortfallCount: number
    overdueCount: number
    upcomingCount: number
    hasShortfall: boolean
    /** False when any cross-currency shortfall lacked dated FX conversion to baseCurrency */
    shortfallCoverageComplete: boolean
    /** False when any mandatory obligation currency lacked FX conversion to baseCurrency */
    obligationFxComplete: boolean
    /** Monetary totals present only in full_amounts mode; null when FX incomplete */
    mandatoryReservedBaseMinor?: number | null
    totalShortfallBaseMinor?: number | null
    personalRealInvestableBaseMinor?: number | null
  }
  recentIntelHeadlines: Array<{
    title: string
    feedName: string
    region: IntelRegion
    publishedAt: string
    matchedSymbols: string[]
  }>
  /** v0.11.0 deterministic technical indicator snapshots (ratio/indicator-only in privacy_ratio_only mode) */
  technicalSnapshots?: AgentTechnicalIndicatorContext[]
  /** v0.11.0 auditable prior research memory & hit-rate feedback (sanitized in privacy_ratio_only mode) */
  researchMemory?: AgentResearchMemoryContext[]
  /** v0.11.0 deterministic cross-market regime snapshot computed from built-in index cache */
  marketRegimeSnapshot?: MarketRegimeSnapshot | null
  /** v1.9.1 optional live dual-broker portfolio summary (strictly ratio/risk-only under privacy_ratio_only) */
  brokerLiveSummary?: AgentBrokerLiveSummaryContext | null
  redactionAudit: {
    secretsStripped: true
    amountsStripped: boolean
    accountNamesStripped: boolean
    forbiddenKeysFound: string[]
  }
}

export interface AgentBrokerLiveSummaryContext {
  mode: 'demo' | 'real'
  fetchedAt: string
  connectedProviders: Array<'ibkr' | 'schwab'>
  accountCount: number
  totalPositionCount: number
  totalOptionPositionCount: number
  workingOrderCount: number
  combinedMarginUtilizationPct: number
  crossBrokerOverlapCount: number
  overlaps: Array<{
    symbol: string
    providers: Array<'ibkr' | 'schwab'>
    combinedWeightPct: number
    concentrationRisk: 'normal' | 'elevated' | 'high'
    /** Present ONLY when includeAmounts === true and privacyMode === 'full_amounts' */
    mergedQuantity?: number
    mergedMarketValueBaseMinor?: number
  }>
  optionsDteRisk: Array<{
    bucket: '0_7d' | '8_30d' | '31_90d' | 'gt_90d'
    label: string
    contractCount: number
    positionCount: number
    netDelta: number
    netTheta: number
    avgIvPct: number | null
    riskLevel: 'low' | 'medium' | 'high'
  }>
  ledgerDiffSummary: {
    matchedCount: number
    qtyDiffCount: number
    missingInLocalCount: number
    missingInBrokerCount: number
  }
  /** Monetary totals present ONLY when includeAmounts === true and privacyMode === 'full_amounts' */
  combinedNetLiquidationBaseMinor?: number
  combinedCashBaseMinor?: number
  combinedBuyingPowerBaseMinor?: number
  combinedUnrealizedPnlBaseMinor?: number
}

export interface ResearchSignalDraft {
  symbol: string
  name: string
  assetId?: string | null
  market?: Market | null
  currency?: CurrencyCode | null
  priceUnit?: PriceUnit | null
  rawScore: number
  adjustedScore: number
  rawAction: string
  finalAction: DecisionSignalAction
  guardrailApplied: boolean
  guardrailReason: string | null
  confidence: 'high' | 'medium' | 'low'
  horizonDays: number
  thesis: string
  catalysts: string[]
  risks: string[]
  invalidationCondition: string | null
  entryPriceScaled?: number | null
  targetPriceScaled?: number | null
  stopLossPriceScaled?: number | null
  /** Optional v1.9.0 Bull vs Bear Debate annotations */
  bullCase?: string[]
  bearCase?: string[]
  riskOfficerVeto?: string | null
  invalidationTriggers?: ResearchInvalidationTrigger[]
}

export interface ResearchInvalidationTrigger {
  symbol: string
  market?: Market | null
  direction: 'below' | 'above'
  price?: number | null
  currency?: CurrencyCode | null
  conditionText: string
}

export interface ResearchDebateRound {
  bullCase: string[]
  bearCase: string[]
  riskOfficerVeto: string | null
  synthesisConclusion: string | null
}

export interface ResearchArtifactPayload {
  schemaVersion: 1
  /** Optional opaque request reference echoed by external agents for manual-paste prompt binding. */
  promptRef?: string
  title: string
  summary: string
  marketRegime: string
  portfolioDiagnosis: string[]
  actionPlan: string[]
  riskWarnings: string[]
  signals: ResearchSignalDraft[]
  disclaimer: string
  /** Optional v1.9.0 Bull vs Bear structured debate output */
  debateMode?: boolean
  debate?: ResearchDebateRound | null
  invalidationTriggers?: ResearchInvalidationTrigger[]
}

export interface ResearchArtifactRecord {
  id: string
  profile: ProfileId
  provider: AgentProviderId
  modelLabel: string | null
  strategyLens: StrategyLensId
  scope: ViewScope
  groupScopeKey: string
  privacyMode: AgentPrivacyMode
  asOfDate: string
  title: string
  summary: string
  payload: ResearchArtifactPayload
  rawResponseText: string | null
  promptHash: string
  signalCount: number
  createdAt: string
}

export interface SignalHorizonEvaluation {
  horizon: SignalOutcomeHorizon
  targetDate: string
  observedDate: string | null
  observedPriceScaled: number | null
  returnBps: number | null
  verdict: SignalOutcomeVerdict
  evaluatedAt: string | null
  /** v0.11.0 auditable evaluation fields */
  calendarMode?: 'trading_day' | 'calendar_day'
  baselinePriceScaled?: number | null
  benchmarkCode?: string | null
  benchmarkReturnBps?: number | null
  excessReturnBps?: number | null
  mfeBps?: number | null
  maeBps?: number | null
}

export interface DecisionSignalRecord {
  id: string
  reportId: string
  assetId?: string | null
  symbol: string
  name: string
  market: Market | null
  currency?: CurrencyCode | null
  priceUnit?: PriceUnit | null
  strategyLens: StrategyLensId
  rawScore: number
  adjustedScore: number
  rawAction: string
  finalAction: DecisionSignalAction
  guardrailApplied: boolean
  guardrailReason: string | null
  confidence: 'high' | 'medium' | 'low'
  thesis: string
  invalidationCondition: string | null
  status: DecisionSignalStatus
  statusReason: string | null
  supersededBySignalId: string | null
  entryDate: string
  entryPriceScaled: number | null
  targetPriceScaled: number | null
  stopLossPriceScaled: number | null
  expiresAtDate: string | null
  outcomes: Record<SignalOutcomeHorizon, SignalHorizonEvaluation>
  createdAt: string
  updatedAt: string
}

export interface DecisionSignalStatsBucket {
  key: string
  totalSignals: number
  evaluatedCount: number
  hitCount: number
  missCount: number
  neutralCount: number
  pendingCount: number
  hitRateBps: number | null
  avgReturnBps: number | null
  /** v0.11.0 auditable excess return, excursion & minimum-sample sufficiency (>= 10 evaluated) */
  avgExcessReturnBps?: number | null
  avgMfeBps?: number | null
  avgMaeBps?: number | null
  sampleSufficient?: boolean
}

export interface DecisionSignalStatsResult {
  totalSignals: number
  activeCount: number
  byHorizon: Record<SignalOutcomeHorizon, DecisionSignalStatsBucket>
  byAction: Record<DecisionSignalAction, DecisionSignalStatsBucket>
  byStrategyLens: Record<StrategyLensId, DecisionSignalStatsBucket>
}

export interface InstrumentDossierRequest {
  assetId?: string | null
  symbol?: string | null
  market?: Market | null
  currency?: CurrencyCode | null
  adjusted?: boolean
}

export interface InstrumentReportDiffSummary {
  latestReportId: string
  previousReportId: string
  latestDate: string
  previousDate: string
  latestLens: StrategyLensId
  previousLens: StrategyLensId
  latestScore: number | null
  previousScore: number | null
  scoreDelta: number | null
  latestAction: DecisionSignalAction | null
  previousAction: DecisionSignalAction | null
  actionChanged: boolean
  latestTargetPriceScaled: number | null
  previousTargetPriceScaled: number | null
  targetPriceDeltaScaled: number | null
  latestStopLossPriceScaled: number | null
  previousStopLossPriceScaled: number | null
  stopLossDeltaScaled: number | null
  thesisChanged: boolean
  invalidationChanged: boolean
  latestThesis: string | null
  previousThesis: string | null
  latestInvalidation: string | null
  previousInvalidation: string | null
  addedRisks: string[]
  resolvedRisks: string[]
  addedCatalysts: string[]
}

export type MultiLensConsensusState =
  | 'unanimous_bullish'
  | 'unanimous_bearish'
  | 'unanimous_neutral'
  | 'mixed_disagreement'
  | 'single_lens'
  | 'none'

export interface MultiLensSignalEntry {
  signalId: string
  reportId: string
  strategyLens: StrategyLensId
  finalAction: DecisionSignalAction
  rawAction: string
  adjustedScore: number
  rawScore: number
  confidence: 'high' | 'medium' | 'low'
  status: DecisionSignalStatus
  entryDate: string
  thesis: string
  invalidationCondition: string | null
  targetPriceScaled: number | null
  stopLossPriceScaled: number | null
}

export interface MultiLensDisagreementSummary {
  symbol: string
  market: Market | null
  lensCount: number
  consensusState: MultiLensConsensusState
  buyCount: number
  watchCount: number
  sellCount: number
  avgScore: number | null
  minScore: number | null
  maxScore: number | null
  scoreSpread: number | null
  signals: MultiLensSignalEntry[]
}

export interface InstrumentDossierReportSummary {
  id: string
  asOfDate: string
  createdAt: string
  strategyLens: StrategyLensId
  provider: AgentProviderId
  modelLabel: string | null
  privacyMode: AgentPrivacyMode
  title: string
  summary: string
  signalAction: DecisionSignalAction | null
  signalScore: number | null
  signalConfidence: 'high' | 'medium' | 'low' | null
  thesis: string | null
  invalidationCondition: string | null
  targetPriceScaled: number | null
  stopLossPriceScaled: number | null
  catalysts: string[]
  risks: string[]
}

export interface InstrumentDossierPositionSummary {
  assetId: string
  accountId: string
  accountName: string
  quantityScaled: number
  avgCostUnitPriceScaled: number | null
  marketPriceScaled: number | null
  marketValueMinor: number | null
  marketValueBaseMinor: number | null
  costBasisMinor: number
  totalNetPnlBaseMinor: number
  returnRatio: number | null
  quoteAt: string | null
  priceSource: string | null
  isManualOverride: boolean
}

export interface InstrumentDossierData {
  symbol: string
  name: string
  market: Market | null
  currency: CurrencyCode | null
  priceUnit: PriceUnit | null
  assetClass: AssetClass | null
  assetId: string | null
  instrumentId: string | null
  watchlistItem: WatchlistItemRecord | null
  positionSummary: InstrumentDossierPositionSummary | null
  assetReview: AssetReviewDrawerData | null
  signals: DecisionSignalRecord[]
  reports: InstrumentDossierReportSummary[]
  latestReportDiff: InstrumentReportDiffSummary | null
  multiLensConsensus: MultiLensDisagreementSummary
  matchedIntelItems: IntelItemRecord[]
}

export interface DataCapabilityOverview {
  generatedAt: string
  baseCurrency: CurrencyCode
  proxyMode: ProxyMode
  markets: MarketCapabilityRow[]
  fxPairs: FxCapabilityRow[]
  intelSummary: {
    totalFeeds: number
    enabledFeeds: number
    healthyFeeds: number
    pausedFeeds: number
    failingFeeds: number
    lastSuccessAt: string | null
  }
  agentSummary: {
    defaultProvider: AgentProviderId
    privacyMode: AgentPrivacyMode
    availableCliCount: number
    detectedProviders: DetectedAgentProvider[]
  }
  mcpSummary: {
    enabled: boolean
    running: boolean
    accessMode: McpAccessMode
    toolCount: number
    bridgeAvailable: boolean
  }
  dbSummary: {
    state: DbHealthState
    profile: ProfileId
    schemaVersion: number
    tableCount: number
    dbSizeBytes: number
    walSizeBytes: number
  }
}

export type DoctorCheckCategory =
  | 'database'
  | 'proxy'
  | 'quotes'
  | 'fx'
  | 'intel'
  | 'agent'
  | 'mcp'

export interface SystemDoctorCheckItem {
  id: string
  category: DoctorCheckCategory
  title: string
  status: 'ok' | 'warn' | 'error'
  summary: string
  detail: string
  latencyMs: number | null
  actionHint: string | null
}

export interface SystemDoctorReport {
  checkedAt: string
  overallStatus: 'ok' | 'warn' | 'error'
  durationMs: number
  checks: SystemDoctorCheckItem[]
  capabilityOverview: DataCapabilityOverview
}

export interface ResearchMemoryRecord {
  id: string
  symbol: string
  market: Market | null
  strategyLens: StrategyLensId
  reportId: string | null
  signalId: string | null
  asOfDate: string
  action: DecisionSignalAction
  adjustedScore: number
  thesisSummary: string
  invalidationCondition: string | null
  keyRisks: string[]
  keyCatalysts: string[]
  technicalRegime: string | null
  outcome30dVerdict: SignalOutcomeVerdict | null
  outcome30dReturnBps: number | null
  createdAt: string
}

export interface AgentTechnicalIndicatorContext {
  symbol: string
  market: Market
  asOfDate: string | null
  maAlignment: TechnicalMaAlignment
  biasMa5Pct: number | null
  biasMa20Pct: number | null
  overextendedAboveMa5: boolean
  rsi14: number | null
  rsiZone: 'oversold' | 'overbought' | 'neutral' | 'insufficient'
  macdCross: 'golden_cross' | 'death_cross' | 'none'
  volumeRatio5d: number | null
  drawdownFrom180dHighPct: number | null
  buyZoneSignal: TechnicalBuyZoneSignal
}

export interface AgentResearchMemoryContext {
  symbol: string
  market: Market | null
  strategyLens: StrategyLensId
  asOfDate: string
  action: DecisionSignalAction
  adjustedScore: number
  /** Omitted in privacy_ratio_only mode to prevent free-text leakage */
  thesisSummary?: string
  invalidationCondition?: string | null
  outcome30dVerdict: SignalOutcomeVerdict | null
  outcome30dReturnBps: number | null
}

export interface SymbolFollowUpRequest {
  symbol: string
  market: Market
  assetId?: string | null
  question: string
  privacyRatioOnly?: boolean
  provider?: AgentProviderId
  modelOverride?: string | null
  copyOnly?: boolean
  sessionId?: string | null
  persistSession?: boolean
}

export interface SymbolFollowUpResult {
  symbol: string
  market: Market
  question: string
  promptText: string
  answerText: string | null
  provider: AgentProviderId | 'copy_only'
  privacyMode: AgentPrivacyMode
  lockedToSymbol: true
  warnings: string[]
  answeredAt: string
  sessionId?: string | null
  telemetry?: AgentRunTelemetry
}

export interface BindClaudeCliResult {
  detected: boolean
  bound: boolean
  label: string | null
  versionText: string | null
  config: LocalAgentConfigRecord
}

export interface BindLocalAgentCliInput {
  provider: BindableAgentProviderId
  verifyProtocol?: boolean
}

export interface BindLocalAgentCliResult {
  provider: BindableAgentProviderId
  detected: boolean
  bound: boolean
  protocolVerified: boolean
  label: string | null
  versionText: string | null
  warning: string | null
  config: LocalAgentConfigRecord
}

export interface ResearchSessionRecord {
  id: string
  identityKey: string
  symbol: string
  market: Market
  title: string
  strategyLens: StrategyLensId
  privacyMode: AgentPrivacyMode
  messageCount: number
  createdAt: string
  updatedAt: string
}

export interface ResearchSessionMessageRecord {
  id: string
  sessionId: string
  role: 'user' | 'assistant' | 'system'
  content: string
  promptHash: string | null
  provider: AgentProviderId | 'copy_only' | null
  warnings: string[]
  createdAt: string
}

export interface ResearchSessionDetail {
  session: ResearchSessionRecord
  messages: ResearchSessionMessageRecord[]
}

export interface StrategyCredibilityBucket {
  strategyLens: StrategyLensId
  totalSamples: number
  evaluatedSamples: number
  rawHitRatePct: number | null
  smoothedHitRatePct: number
  avgExcessReturnBps: number | null
  suggestedWeight: number
  isSampleSufficient: boolean
  rationale: string
}

export interface StrategyCredibilitySummary {
  computedAt: string
  priorHitRatePct: number
  priorWeightN: number
  buckets: StrategyCredibilityBucket[]
  resetSupported: true
}

export interface SignalReassessmentItem {
  signalId: string
  symbol: string
  market: Market
  previousAction: DecisionSignalAction
  recommendedStatus:
    | 'keep_active'
    | 'target_reached'
    | 'stop_breached'
    | 'stale_review'
    | 'thesis_weakened'
  reasons: string[]
  currentPrice: number | null
  evaluatedAt: string
}

export interface StrategyCalibrationAndReassessmentResult {
  credibility: StrategyCredibilitySummary
  reassessments: SignalReassessmentItem[]
}

// ---------------------------------------------------------------------------
// v1.9.0 Local AI Agent Evolution Types:
// NL Action Parser, Local Ollama Client, Symbol Thesis Drift & Redacted Webhook
// ---------------------------------------------------------------------------

export const NL_ACTION_DRAFT_KINDS = [
  'record_trade',
  'cash_deposit',
  'cash_withdrawal',
  'holding_opening',
  'create_alert',
  'create_sip',
  'create_goal'
] as const

export type NlActionDraftKind = (typeof NL_ACTION_DRAFT_KINDS)[number]

export interface ParsedNlActionDraft {
  id: string
  kind: NlActionDraftKind
  sourceText: string
  confidence: 'high' | 'medium' | 'low'
  /** ISO calendar date YYYY-MM-DD */
  eventDate: string
  side?: 'BUY' | 'SELL' | null
  accountId?: string | null
  accountName?: string | null
  suggestCreateAccount?: boolean
  assetId?: string | null
  symbol?: string | null
  assetName?: string | null
  market?: Market | null
  assetClass?: AssetClass | null
  priceUnit?: PriceUnit | null
  suggestCreateAsset?: boolean
  /** Human-unit quantity (shares / units / coins) */
  quantity?: number | null
  /** Human-unit execution/cost price */
  unitPrice?: number | null
  /** Human-unit total/cash/goal/SIP amount */
  amount?: number | null
  /** Human-unit fee */
  fee?: number | null
  currency: CurrencyCode
  alertDirection?: 'above' | 'below' | null
  alertThresholdPrice?: number | null
  sipFrequency?: 'weekly' | 'biweekly' | 'monthly' | null
  sipDayOfPeriod?: number | null
  goalName?: string | null
  goalCategory?: 'emergency' | 'home' | 'education' | 'fire' | 'custom' | null
  goalTargetDate?: string | null
  note?: string | null
  warnings: string[]
}

export interface ParseNlActionsInput {
  rawText: string
  referenceDate?: string
}

export interface ParseNlActionsResult {
  drafts: ParsedNlActionDraft[]
  warnings: string[]
  unmatchedLines: string[]
}

export interface ExecuteNlDraftActionsInput {
  drafts: ParsedNlActionDraft[]
}

export interface ExecutedNlDraftActionItem {
  draftId: string
  kind: NlActionDraftKind
  status: 'committed' | 'skipped' | 'failed'
  entityId: string | null
  createdAccountId?: string | null
  createdAssetId?: string | null
  summary: string
  error?: string | null
}

export interface ExecuteNlDraftActionsResult {
  committedCount: number
  failedCount: number
  backupPath: string | null
  createdAccounts: Array<{ id: string; name: string }>
  createdAssets: Array<{ id: string; symbol: string; name: string; market: Market }>
  results: ExecutedNlDraftActionItem[]
}

export interface OllamaModelInfo {
  name: string
  sizeBytes: number | null
  modifiedAt: string | null
  digest: string | null
  family: string | null
  parameterSize: string | null
}

export interface OllamaModelsListResult {
  baseUrl: string
  reachable: boolean
  models: OllamaModelInfo[]
  errorMessage: string | null
  checkedAt: string
}

export interface SymbolThesisDriftPoint {
  reportId: string
  signalId: string | null
  asOfDate: string
  createdAt: string
  strategyLens: StrategyLensId
  provider: AgentProviderId
  modelLabel: string | null
  action: DecisionSignalAction
  rawAction: string
  adjustedScore: number
  rawScore: number
  scoreDeltaVsPrior: number | null
  actionChangedVsPrior: boolean
  confidence: 'high' | 'medium' | 'low'
  thesis: string
  invalidationCondition: string | null
  targetPriceScaled: number | null
  stopLossPriceScaled: number | null
  outcome3dVerdict: SignalOutcomeVerdict | null
  outcome3dReturnBps: number | null
  outcome7dVerdict: SignalOutcomeVerdict | null
  outcome7dReturnBps: number | null
  outcome30dVerdict: SignalOutcomeVerdict | null
  outcome30dReturnBps: number | null
}

export interface SymbolThesisDriftAccuracyBucket {
  evaluatedCount: number
  hitCount: number
  missCount: number
  neutralCount: number
  pendingCount: number
  hitRatePct: number | null
  avgReturnBps: number | null
}

export interface SymbolThesisDriftResult {
  symbol: string
  market: Market | null
  totalReports: number
  latestAction: DecisionSignalAction | null
  latestScore: number | null
  netScoreChange: number | null
  stanceFlipCount: number
  points: SymbolThesisDriftPoint[]
  realizedAccuracy: {
    '3d': SymbolThesisDriftAccuracyBucket
    '7d': SymbolThesisDriftAccuracyBucket
    '30d': SymbolThesisDriftAccuracyBucket
  }
}

export const REDACTED_WEBHOOK_PROVIDERS = [
  'feishu',
  'wecom',
  'telegram',
  'discord',
  'slack'
] as const

export type RedactedWebhookProvider = (typeof REDACTED_WEBHOOK_PROVIDERS)[number]

export interface RedactedWebhookConfigRecord {
  enabled: boolean
  provider: RedactedWebhookProvider
  hasWebhookUrl: boolean
  maskedEndpoint: string | null
  autoPostMarketReview: boolean
  safeStorageAvailable: boolean
  lastSentAt: string | null
  lastStatus: 'never' | 'ok' | 'error'
  lastError: string | null
  updatedAt: string
}

export interface UpdateRedactedWebhookConfigInput {
  enabled?: boolean
  provider?: RedactedWebhookProvider
  webhookUrl?: string
  clearWebhookUrl?: boolean
  autoPostMarketReview?: boolean
}

export interface RedactedWebhookBriefInput {
  title: string
  asOfDate?: string
  marketRegime?: string
  tickers?: string[]
  marketTags?: string[]
  signalDirection?: DecisionSignalAction | 'neutral' | null
  confidence?: 'high' | 'medium' | 'low' | null
  conclusion: string
}

export interface SanitizedRedactedWebhookPayload {
  title: string
  asOfDate: string
  tickers: string[]
  marketTags: string[]
  signalDirection: string
  confidence: string
  conclusion: string
}

export interface RedactedWebhookSendResult {
  sent: boolean
  provider: RedactedWebhookProvider
  endpointHost: string | null
  sanitizedPayload: SanitizedRedactedWebhookPayload
  statusCode: number | null
  errorCode?: string | null
  message: string
  sentAt: string
}

// ---------------------------------------------------------------------------
// Round 7: EXE Agent 1-Time Onboarding + 9 Granular Per-Feature Toggles
// ---------------------------------------------------------------------------

export const AGENT_FEATURE_TOGGLE_KEYS = [
  'newsDigestAndTranslate',
  'disclosuresSynthesis',
  'top50EarningsBrief',
  'nlBookkeepingAndStatementFallback',
  'rebalanceAndXrayCoach',
  'customStrategyDslGenerator',
  'dataHealthRootCauseDiagnosis',
  'morningBriefSynthesis',
  'dossierAndDecisionWorkbench'
] as const

export type AgentFeatureToggleKey = (typeof AGENT_FEATURE_TOGGLE_KEYS)[number]

export type AgentFeatureToggleMap = Record<AgentFeatureToggleKey, boolean>

export interface AgentFeatureEnhancementConfig {
  enhancementsEnabled: boolean
  onboardingPrompted: boolean
  toggles: AgentFeatureToggleMap
  updatedAt: string
}

export interface UpdateAgentFeatureConfigInput {
  enhancementsEnabled?: boolean
  onboardingPrompted?: boolean
  toggles?: Partial<AgentFeatureToggleMap>
}

export const DEFAULT_AGENT_FEATURE_TOGGLES: Readonly<AgentFeatureToggleMap> = {
  newsDigestAndTranslate: false,
  disclosuresSynthesis: false,
  top50EarningsBrief: false,
  nlBookkeepingAndStatementFallback: false,
  rebalanceAndXrayCoach: false,
  customStrategyDslGenerator: false,
  dataHealthRootCauseDiagnosis: false,
  morningBriefSynthesis: false,
  dossierAndDecisionWorkbench: false
}

export function createDefaultAgentFeatureConfig(nowIso = ''): AgentFeatureEnhancementConfig {
  return {
    enhancementsEnabled: false,
    onboardingPrompted: false,
    toggles: { ...DEFAULT_AGENT_FEATURE_TOGGLES },
    updatedAt: nowIso
  }
}

export interface AgentSummarizeFlashNews48hInput {
  items: Array<{
    title: string
    summary?: string | null
    publishedAt?: string | null
    source?: string | null
    tickers?: string[]
  }>
  focusTickers?: string[]
  locale?: 'zh-CN' | 'en'
}

export interface AgentSummarizeFlashNews48hResult {
  summaryZh: string
  summaryEn: string
  keyThemes: string[]
  impactedTickers: string[]
  itemCountAnalyzed: number
  usedLocalLlm: boolean
  providerUsed: string
  generatedAt: string
}

export interface AgentAnalyzeDisclosureInput {
  filingKind: '13f' | 'form4' | 'congress_ptr' | 'other'
  entityName: string
  filingDate?: string | null
  tickers?: string[]
  publicExcerptText: string
  locale?: 'zh-CN' | 'en'
}

export interface AgentAnalyzeDisclosureResult {
  summaryZh: string
  summaryEn: string
  keySignals: string[]
  referencedTickers: string[]
  cautionNotes: string[]
  usedLocalLlm: boolean
  providerUsed: string
  generatedAt: string
}

export interface AgentGenerateTop50EarningsBriefInput {
  entries: Array<{
    symbol: string
    name: string
    marketCapRank?: number
    nextEarningsDate: string | null
    dateStatus: 'confirmed' | 'estimated' | 'pending_announcement'
    lastReportDate?: string | null
    fiscalQuarter?: string | null
    epsForecast?: string | null
  }>
  focusTickers?: string[]
  locale?: 'zh-CN' | 'en'
}

export interface AgentGenerateTop50EarningsBriefResult {
  headlineZh: string
  headlineEn: string
  upcomingHighlights: Array<{
    symbol: string
    nextEarningsDate: string
    dateStatus: 'confirmed' | 'estimated'
    note: string
  }>
  pendingWatchlist: string[]
  usedLocalLlm: boolean
  providerUsed: string
  generatedAt: string
}

export interface AgentParseBookkeepingFallbackInput {
  rawText: string
  defaultCurrency?: CurrencyCode
  defaultDate?: string
}

export interface AgentParsedBookkeepingDraftRow {
  eventType: 'BUY' | 'SELL' | 'DIVIDEND' | 'DEPOSIT' | 'WITHDRAW' | 'FEE' | 'REPAYMENT'
  symbol: string | null
  quantity: number | null
  unitPrice: number | null
  amount: number | null
  currency: CurrencyCode
  eventDate: string
  note: string
  confidence: 'high' | 'medium' | 'low'
}

export interface AgentParseBookkeepingFallbackResult {
  requiresConfirmation: true
  autoCommitted: false
  drafts: AgentParsedBookkeepingDraftRow[]
  warnings: string[]
  usedLocalLlm: boolean
  providerUsed: string
  generatedAt: string
}

export interface AgentCoachRebalancePlanInput {
  privacyMode?: 'privacy_ratio_only'
  driftThresholdBps?: number
  allocations: Array<{
    bucketKey: string
    label: string
    currentWeightBps: number
    targetWeightBps: number
    driftBps: number
  }>
  riskHighlights?: string[]
  locale?: 'zh-CN' | 'en'
}

export interface AgentCoachRebalancePlanResult {
  privacyModeApplied: 'privacy_ratio_only'
  summaryZh: string
  summaryEn: string
  suggestedSteps: Array<{
    bucketKey: string
    action: 'overweight_trim' | 'underweight_add' | 'hold_within_band'
    driftBps: number
    rationale: string
  }>
  usedLocalLlm: boolean
  providerUsed: string
  generatedAt: string
}

export interface AgentGenerateCustomStrategyDslInput {
  prompt: string
  preferredCategory?: 'trend' | 'mean_reversion' | 'breakout' | 'fundamental' | 'portfolio'
  locale?: 'zh-CN' | 'en'
}

export interface AgentGenerateCustomStrategyDslResult {
  strategy: CustomStrategyDefinition
  explanationZh: string
  explanationEn: string
  usedLocalLlm: boolean
  providerUsed: string
  generatedAt: string
}

export interface AgentDiagnoseDataHealthInput {
  issues: Array<{
    code: string
    symbol?: string | null
    market?: string | null
    severity: 'error' | 'warning' | 'info'
  }>
  locale?: 'zh-CN' | 'en'
}

export interface AgentDiagnoseDataHealthResult {
  summaryZh: string
  summaryEn: string
  rootCauses: Array<{
    code: string
    affectedSymbols: string[]
    causeZh: string
    causeEn: string
  }>
  remediationSteps: string[]
  usedLocalLlm: boolean
  providerUsed: string
  generatedAt: string
}

// ---------------------------------------------------------------------------
// Unified Bi-Directional Agent Runtime, Telemetry, Undo Journal & UI Control Bus
// ---------------------------------------------------------------------------

export type {
  ContradictionAuditInput,
  ContradictionAuditReport,
  ContradictionAuditSummary,
  ContradictionFinding,
  ContradictionRepairAction,
  ContradictionRepairSuggestion,
  ContradictionRuleCode,
  ContradictionSeverity
} from '../../engine/ledgerContradictionAuditor'
export { CONTRADICTION_RULE_CODES } from '../../engine/ledgerContradictionAuditor'

export type {
  BeginnerBriefInput,
  BeginnerEarningsScheduleSample,
  BeginnerHealthGrade,
  BeginnerMoverItem,
  BeginnerPortfolioBrief,
  BeginnerQuoteWarningItem,
  BeginnerRecommendedAction,
  BeginnerRiskItem,
  BeginnerUpcomingEarningsItem
} from '../../engine/beginnerCoachBrief'

export const AGENT_AUTONOMY_MODES = ['full_delegation_with_undo', 'confirm_each_batch'] as const
export type AgentAutonomyMode = (typeof AGENT_AUTONOMY_MODES)[number]

export const RUNTIME_HEALTH_EVENT_KINDS = [
  'uncaught_exception',
  'unhandled_rejection',
  'child_process_gone',
  'renderer_process_gone',
  'renderer_console_error',
  'renderer_ui_error',
  'ipc_error',
  'quote_degraded',
  'sync_error',
  'broker_pending_check',
  'db_health_changed',
  'self_heal_action'
] as const
export type RuntimeHealthEventKind = (typeof RUNTIME_HEALTH_EVENT_KINDS)[number]

export const RUNTIME_HEALTH_SEVERITIES = ['info', 'warn', 'error', 'critical'] as const
export type RuntimeHealthSeverity = (typeof RUNTIME_HEALTH_SEVERITIES)[number]

export interface RuntimeHealthEvent {
  id: string
  timestamp: string
  kind: RuntimeHealthEventKind
  severity: RuntimeHealthSeverity
  code: string
  source: string
  view?: string
  symbol?: string
  market?: Market
  message: string
  count?: number
}

export interface RuntimeHealthFeedResult {
  events: RuntimeHealthEvent[]
  summary: {
    totalBuffered: number
    errorCount: number
    warnCount: number
    criticalCount: number
    latestTimestamp: string | null
    countsByKind: Record<string, number>
  }
}

export interface AgentUndoEntry {
  entryId: string
  toolName: string
  actorLabel: string
  summaryZh: string
  summaryEn: string
  profile: ProfileId
  createdAt: string
  snapshotFileName: string
  sizeBytes: number
  undone: boolean
  undoneAt: string | null
  privacyRedacted: boolean
}

export interface AgentUndoActionResult {
  undone: boolean
  entry: AgentUndoEntry
  ledgerGeneration: number
}

export const AGENT_UI_COMMAND_ACTIONS = [
  'navigate',
  'open_modal',
  'focus_symbol',
  'highlight_events',
  'refresh_data'
] as const
export type AgentUiCommandAction = (typeof AGENT_UI_COMMAND_ACTIONS)[number]

export interface AgentUiCommand {
  commandId: string
  action: AgentUiCommandAction
  view?: string
  modal?: string
  symbol?: string
  market?: Market
  eventIds?: string[]
  reasonZh?: string
  reasonEn?: string
  issuedAt: string
}

export interface RendererUiStateSnapshot {
  activeView: string
  activeModal: string | null
  aiDrawerOpen: boolean
  selectedSymbol: string | null
  viewScope: ViewScope
  displayCurrency: string
  hasBootstrapError: boolean
  recentToastCodes: string[]
  updatedAt: string
}

export interface AgentTakeoverState {
  active: boolean
  actorLabel: string
  autonomyMode: AgentAutonomyMode
  currentTaskZh: string | null
  currentTaskEn: string | null
  lastUndoEntryId: string | null
  lastUndoSummaryZh: string | null
  lastUndoSummaryEn: string | null
  paused: boolean
  updatedAt: string
}

export interface LedgerMutatedEvent {
  reason: string
  source: 'mcp' | 'copilot' | 'undo' | 'ipc'
  ledgerGeneration: number
  undoEntryId?: string | null
  affectedEventIds?: string[]
  mutatedAt: string
}

export interface SafeRepairOperationInput {
  action:
    | 'edit_ledger_event'
    | 'reverse_ledger_event'
    | 'link_transfer_pairs'
    | 'apply_stock_split'
    | 'confirm_pending_fund'
    | 'set_manual_fx'
  params: Record<string, unknown>
}

export interface ApplySafeRepairInput {
  dryRun?: boolean
  operations: SafeRepairOperationInput[]
}

export interface SafeRepairOperationResult {
  index: number
  action: SafeRepairOperationInput['action']
  status: 'preview_ready' | 'applied' | 'skipped' | 'error'
  summaryZh: string
  summaryEn: string
  affectedEventIds?: string[]
  error?: string
}

export interface ApplySafeRepairResult {
  dryRun: boolean
  appliedCount: number
  failedCount: number
  undoEntryId: string | null
  results: SafeRepairOperationResult[]
}
