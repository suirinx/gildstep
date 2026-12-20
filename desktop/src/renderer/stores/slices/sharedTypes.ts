import type { LocalePreference, LocaleState } from '@shared/i18n/types'
import type {
  DemoSandboxStatusIpc,
  DemoSandboxTransitionIpcResult
} from '@shared/types/v14Contracts'
import type { UnifiedMarketQuoteSnapshot } from '@shared/engine/marketQuoteNormalizer'
import { setRendererLocale, tRenderer } from '../../i18n/instance'
import {
  ALL_GROUP_SCOPE_KEY,
  DEFAULT_APP_SETTINGS,
  type AccountRecord,
  type AgentAutonomyMode,
  type AgentFeatureEnhancementConfig,
  type AgentProviderId,
  type AgentTakeoverState,
  type AgentUiCommand,
  type AgentUndoActionResult,
  type AgentUndoEntry,
  type ApplySafeRepairInput,
  type ApplySafeRepairResult,
  type BeginnerPortfolioBrief,
  type ContradictionAuditReport,
  type ContradictionRuleCode,
  type LedgerMutatedEvent,
  type RuntimeHealthEvent,
  type RuntimeHealthEventKind,
  type RuntimeHealthFeedResult,
  type RuntimeHealthSeverity,
  type UpdateAgentFeatureConfigInput,
  type MarketDataSourcePreference,
  createDefaultAgentFeatureConfig,
  type AgentRunTelemetry,
  type AgentStreamEvent,
  type AgentStreamEventKind,
  type AgentStreamEventPhase,
  type AgentTrajectoryEvalSuiteResult,
  type AlertEventRecord,
  type AlertRuleRecord,
  type AnnualAttributionReport,
  type AppSettings,
  type AppUpdateInstallResult,
  type AppUpdateStateSnapshot,
  type ApplyStockSplitInput,
  type AssetClass,
  type AssetRecord,
  type AssetReviewDrawerData,
  type AssetTaxonomyAssignmentRecord,
  type AutoExecutionStateSnapshot,
  type AutoOrderRuleRecord,
  type BackupFileEntry,
  type BackupSandboxDrillResult,
  type BatchOhlcvSyncInput,
  type BatchOhlcvSyncResult,
  type BenchmarkComparisonResult,
  type BenchmarkDefinitionRecord,
  type BenchmarkPulseItem,
  type BindableAgentProviderId,
  type BindClaudeCliResult,
  type BindLocalAgentCliResult,
  type BootstrapState,
  type BrokerSyncCommitInput,
  type BrokerSyncCommitResult,
  type BrokerSyncPreviewResult,
  type BrokerSyncProviderId,
  type BrokerSyncStatusSnapshot,
  type BrokerWatcherStatusSnapshot,
  type BrokerLiveAuditRecord,
  type BrokerLiveConfigSnapshot,
  type BrokerLiveExecutionReceipt,
  type BrokerLiveQuote,
  type BrokerLiveSnapshot,
  type BrokerOptionChainSnapshot,
  type BrokerOrderIntentInput,
  type BrokerOrderWhatIfPreview,
  DEFAULT_BROKER_READABLE_SCOPES,
  type BrokerLiveProviderId,
  type BrokerPendingTradeApproval,
  type BrokerReadableFeedSnapshot,
  type BrokerReadableScopesConfig,
  type FetchBrokerReadableFeedInput,
  type PendingIbkrReplyChallenge,
  type ResolveIbkrOrderReplyInput,
  type UpdateBrokerReadableScopesInput,
  type BrokerTradeSource,
  type GetBrokerLiveQuotesInput,
  type GetBrokerLiveSnapshotInput,
  type GetBrokerOptionChainInput,
  type IbkrGatewayTestResult,
  type IbkrGatewayTickleResult,
  type ListBrokerLiveAuditInput,
  type RequestLiveTradeApprovalInput,
  type RequestLiveTradeApprovalResult,
  type ResolveLiveTradeApprovalInput,
  type UpdateIbkrGatewayConfigInput,
  type BuyAndHoldComparisonResult,
  type CapitalFlowSnapshot,
  type CashAccountBalance,
  type CashMetricsSummary,
  type ChipDistributionResult,
  type ColorConvention,
  type ComputedPosition,
  type CreateBlendBenchmarkInput,
  type CreateImportRuleInput,
  type CreateIncomeAnnouncementInput,
  type CreateTaxonomyDimensionInput,
  type CreateTaxonomyNodeInput,
  type CreateWatchlistItemInput,
  type CsvCommitImportInput,
  type CurrencyCode,
  type CustomStrategyBacktestResult,
  type CustomStrategyListResult,
  type DataCapabilityOverview,
  type DbHealthChangedEvent,
  type DbHealthStatus,
  type DecisionSignalRecord,
  type DecisionSignalStatsResult,
  type DeleteCustomStrategyResult,
  type DetectedAgentProvider,
  type DisplayCurrencyCode,
  type EmergencyKitExportInput,
  type EmergencyKitExportResult,
  type EtfRotationRequest,
  type EtfRotationResult,
  type EvaluateAutoRulesInput,
  type EvaluateAutoRulesResult,
  type ExecutionOrderRecord,
  type ExportCustomStrategiesResult,
  type FirstradeDropFolderEvent,
  type FirstradeWatcherStatus,
  type FourBucketLiquidityResult,
  type FundDisclosureRecord,
  type FundamentalsSnapshotRecord,
  type FxRateRecord,
  type GetGlobalMarketTrendsInput,
  type GithubUpdateCheckResult,
  type GlobalMarketTrendsSnapshot,
  type HeatmapAndRiskResult,
  type HoldingContributionResult,
  type ImportBenchmarkPointsInput,
  type ImportCustomStrategiesResult,
  type ImportFundDisclosureInput,
  type ImportRuleRecord,
  type IncomeAnnouncementRecord,
  type IncomeCalendarResult,
  type InstrumentDataQualityCard,
  type InstrumentDossierData,
  type InstrumentDossierRequest,
  type InstrumentStrategiesAndPatternsResult,
  type IntelFeedSourceRecord,
  type IntelItemRecord,
  type KolPortfolioRecord,
  type KolSimulationInput,
  type KolSimulationResult,
  type LedgerEventType,
  type LedgerEventWithEntries,
  type LocalAgentConfigRecord,
  type LookthroughResult,
  type MacroRiskIndicatorsSnapshot,
  type Market,
  type MarketBreadthAndSectorsSnapshot,
  type MarketCacheStatus,
  type MarketRegimeSnapshot,
  type McpActionAuditRecord,
  type McpPendingApprovalRecord,
  type McpSettingsRecord,
  type McpStatusSnapshot,
  type MultiLensSynthesis,
  type ObligationInstanceRecord,
  type OcrParseResult,
  type OcrSettingsRecord,
  type OcrWatchlistBatchImportRequest,
  type OcrWatchlistBatchImportResult,
  type OhlcvWithIndicatorsResult,
  type PendingFundSubscriptionItem,
  type PickCustomAgentCliResult,
  type PickEncryptedBackupFileResult,
  type PlaceExecutionOrderInput,
  type PortfolioGroupRecord,
  type PortfolioRiskExposureResult,
  type PortfolioSummary,
  type PreTradeImpactRequest,
  type PreTradeImpactResult,
  type PrewarmFunnelUniverseInput,
  type PrewarmFunnelUniverseResult,
  type PriceUnit,
  type ProfileId,
  type QuantBacktestRequest,
  type QuantBacktestResult,
  type QuantScreenerRequest,
  type QuantScreenerResult,
  type QuickCheckinCommitInput,
  type QuickCheckinCommitResult,
  type QuickCheckinDraft,
  type QuoteCacheRecord,
  type QuoteDataSourceInfo,
  type QuoteRefreshResult,
  type ReconciliationLockRecord,
  type ReconciliationStatusResult,
  type RecordTaxAdjustmentInput,
  type RecurringObligationRecord,
  type ResearchArtifactRecord,
  type ResearchMemoryRecord,
  type ResearchSessionDetail,
  type ResearchSessionRecord,
  type ResolvedInstrumentMatch,
  type RunCustomStrategyBacktestInput,
  type SankeyAndXrayResult,
  type SchwabOAuthCallbackEvent,
  type SchwabOAuthCallbackListenerStatus,
  type ScreeningFunnelRequest,
  type ScreeningFunnelResult,
  type SecurityStatus,
  type SetAssetTaxonomyAssignmentsInput,
  type SetFirstradeWatcherInput,
  type SetReconciliationLockInput,
  type ShareCardRequestInput,
  type ShareCardWhitelistPayload,
  type ShortTermSentimentSnapshot,
  type StartSchwabOAuthCallbackListenerInput,
  type StartSchwabOAuthCallbackListenerResult,
  type StrategyCalibrationAndReassessmentResult,
  type StressAndCorrelationBundle,
  type SymbolCatalystResponse,
  type SymbolFollowUpRequest,
  type SymbolFollowUpResult,
  type SyncMirrorSettingsRecord,
  type SyncMirrorStatusResult,
  type SyncPullResult,
  type SyncPushResult,
  type SystemDoctorReport,
  type TaxonomyBreakdownResult,
  type TaxonomyDimensionRecord,
  type TaxonomyNodeRecord,
  type TaxonomyOverviewResult,
  type TaxonomyRebalanceInput,
  type TaxonomyRebalanceResult,
  type ThemeMode,
  type TradeJournalRecord,
  type TradingBehaviorReviewRequest,
  type TradingBehaviorReviewResult,
  type UpdateBrokerSyncConfigInput,
  type UpdateExecutionConfigInput,
  type UpdateImportRuleInput,
  type UpdateLocalAgentConfigInput,
  type UpdateMcpSettingsInput,
  type UpdateOcrSettingsInput,
  type UpdateSyncMirrorSettingsInput,
  type UpdateWatchlistItemInput,
  type UpsertAutoOrderRuleInput,
  type ViewScope,
  type WatchlistItemRecord,
  type WatchlistNextActionItem,
  type WaterfallAndHealthBundle,
  type AfterTaxIncomeForecastResult,
  type AppendCopilotMessageInput,
  type BatchTagActivitiesInput,
  type BatchTagActivitiesResult,
  type ContributionLimitRecord,
  type CopilotMessageRecord,
  type CopilotThreadRecord,
  type CreateCopilotThreadInput,
  type DividendTaxRuleRecord,
  type EditLedgerActivityInput,
  type EditLedgerActivityResult,
  type ExecuteSipPlanInput,
  type ExecuteSipPlanResult,
  type FeesDragSummaryResult,
  type GetReturnCalendarInput,
  type ListLedgerActivitiesInput,
  type ListLedgerActivitiesResult,
  type PortfolioXrayResult,
  type ReturnCalendarResult,
  type ReverseLedgerActivityInput,
  type SipPlanRecord,
  type UpsertContributionLimitInput,
  type UpsertDividendTaxRuleInput,
  type UpsertSipPlanInput,
  type UpsertWealthGoalInput,
  type WealthCorrelationMatrixResult,
  type WealthGoalProgress,
  type WealthGoalRecord,
  type CommitMobileDraftInboxInput,
  type CommitMobileDraftInboxResult,
  type DismissMobileDraftInboxInput,
  type DismissMobileDraftInboxResult,
  type MobileDraftInboxScanResult,
  type MobilePairingPayloadResult,
  type MobileProjectionPublishResult,
  type PublishMobileProjectionInput,
  type ScanMobileDraftInboxInput,
  type SqliteMaintenanceResult,
  type CustomCsvMappingProfile,
  type GetHoldingsAsOfDateInput,
  type HealthCenterSummary,
  type LanSyncDraftReceivedEvent,
  type LanSyncStartInput,
  type LanSyncStatus,
  type LinkTransferPairsInput,
  type LinkTransferPairsResult,
  type PortableDataBundleExportInput,
  type PortableDataBundleExportResult,
  type SaveCustomCsvMappingInput,
  type ScanUnmatchedTransfersInput,
  type ScanUnmatchedTransfersResult,
  type TimeMachineHoldingsResult
} from '@shared/types/domain'
import type {
  AddCustomIntelFeedInput,
  BenchmarkRefreshResult,
  BuildAgentContextPackInput,
  BuildAgentContextPackResult,
  BuildSchwabAuthUrlInput,
  BuildSchwabAuthUrlResult,
  CancelLocalAgentRunInput,
  CancelLocalAgentRunResult,
  CheckGithubUpdateInput,
  ComputeLookthroughRequestInput,
  DownloadAppUpdateInput,
  EvaluateDecisionSignalOutcomesInput,
  EvaluateDecisionSignalOutcomesResult,
  EvaluateInstrumentStrategiesInput,
  FetchBrokerSyncPreviewInput,
  FolioApi,
  FundDisclosureRefreshResult,
  GetAnnualAttributionInput,
  GetCapitalFlowInput,
  GetCrossAssetContextInput,
  GetCrossAssetContextResult,
  GetDecisionSignalStatsInput,
  GetFourBucketsInput,
  GetIncomeCalendarInput,
  GetMarketBreadthSectorsInput,
  GetMarketDataQualityInput,
  GetOhlcvIndicatorsInput,
  GetReconciliationStatusInput,
  GetRiskExposureInput,
  GetStressAndCorrelationInput,
  GetTaxonomyBreakdownInput,
  GetWaterfallAndHealthInput,
  ImportBenchmarkPointsResult,
  ImportCustomKolInput,
  ImportManualAgentResultInput,
  InstallAppUpdateInput,
  IpcResult,
  ListDecisionSignalsInput,
  ListFundDisclosuresInput,
  ListIntelItemsInput,
  ListMcpActionAuditInput,
  ListResearchMemoryInput,
  ListResearchReportsInput,
  ListResearchSessionsInput,
  McpGetStatusResponse,
  McpRotateTokenResult,
  OpenGithubReleaseUrlInput,
  PickAndParseOcrImageInput,
  PickBrokerDropFolderResult,
  PreviewPasteCsvInput,
  PreviewPasteCsvResponse,
  Refresh13fInput,
  Refresh13fResult,
  RefreshBenchmarksInput,
  RefreshFundDisclosureInput,
  RefreshIntelFeedsInput,
  RefreshIntelFeedsResult,
  RefreshWatchlistQuotesInput,
  ResolveInstrumentQueryInput,
  ResolveMcpApprovalInput,
  RevalidateCsvPreviewInput,
  RevalidateCsvPreviewResponse,
  RunAgentTrajectoryEvalInput,
  RunBackupSandboxDrillInput,
  RunLocalAgentAnalysisInput,
  RunLocalAgentAnalysisResult,
  SyncPullAndRestoreInput,
  SyncPushNowInput,
  SyncSymbolOhlcvInput,
  SyncSymbolOhlcvResult,
  TestSyncConnectionInput,
  TestSyncConnectionResult,
  ToggleIntelFeedInput,
  UpdateAppUpdateSettingsInput,
  UpdateDecisionSignalStatusInput,
  VerifyEmergencyKitInput,
  VerifyEmergencyKitResult,
  WatchlistRefreshResult,
  GetAfterTaxIncomeForecastInput,
  GetFeesDragSummaryInput,
  GetPortfolioXrayInput,
  GetWealthCorrelationMatrixInput,
  ListContributionLimitsInput,
  ListCopilotThreadsInput,
  ListSipPlansInput,
  ListWealthGoalsInput
} from '@shared/types/ipc'

export interface TransactionPrefill {
  assetId?: string
  symbol?: string
  name?: string
  market?: Market
  currency?: CurrencyCode
  priceUnit?: PriceUnit
  assetClass?: AssetClass
  eventType?: LedgerEventType
  unitPriceScaled?: number | null
  thesisNote?: string | null
  strategyTag?: string | null
}

export type NavViewId =
  | 'overview'
  | 'holdings'
  | 'journal'
  | 'returns'
  | 'plan'
  | 'market'
  | 'tools'
  | 'rebalance'
  | 'obligations'
  | 'alerts'
  | 'intel'
  | 'short_term'
  | 'settings'

export type NavView = NavViewId

export type AccentPresetId = 'brass' | 'slate' | 'lavender' | 'stone'

export const ACCENT_PRESET_IDS: readonly AccentPresetId[] = [
  'brass',
  'slate',
  'lavender',
  'stone'
] as const

export interface AdvancedModulesConfig {
  quantLab: boolean
  shortTerm: boolean
  kol13f: boolean
  alertsJournalNav: boolean
}

export type AdvancedModuleKey = keyof AdvancedModulesConfig

export const DEFAULT_ADVANCED_MODULES: AdvancedModulesConfig = {
  quantLab: false,
  shortTerm: false,
  kol13f: false,
  alertsJournalNav: false
}

export const DEFAULT_UI_THEME_FALLBACK: 'dark' | 'light' = 'dark'

export type UiExperienceMode = 'simple' | 'pro'

export const UI_EXPERIENCE_MODES: readonly UiExperienceMode[] = ['simple', 'pro'] as const

export const UI_ZOOM_PCT_OPTIONS = [90, 100, 110, 125] as const

export type UiZoomPct = (typeof UI_ZOOM_PCT_OPTIONS)[number]

export type SettingsInitialSectionId =
  | 'doctor'
  | 'broker_sync'
  | 'agent'
  | 'updates'
  | 'appearance'
  | 'ledger'
  | 'security'
  | 'sync'
  | 'developer'
  | 'data'

export type MarketIntelTabId = 'decision' | 'quant' | 'breadth' | 'news' | 'kol' | 'share' | 'radar' | 'kline'

export type UiDensityMode = 'comfortable' | 'compact'

export type ThemePaletteId =
  | 'pine-champagne'
  | 'ivory-daylight'
  | 'mist-slate'
  | 'warm-espresso'
  | 'berry-plum'

export interface ThemePaletteDefinition {
  id: ThemePaletteId
  baseTheme: 'dark' | 'light'
  accentPreset: AccentPresetId
  swatches: readonly [string, string, string]
}

export const THEME_PALETTE_DEFINITIONS: readonly ThemePaletteDefinition[] = [
  {
    id: 'pine-champagne',
    baseTheme: 'dark',
    accentPreset: 'brass',
    swatches: ['#121718', '#D6B872', '#75B89A']
  },
  {
    id: 'ivory-daylight',
    baseTheme: 'light',
    accentPreset: 'brass',
    swatches: ['#F5F2EA', '#85681F', '#2C6B50']
  },
  {
    id: 'mist-slate',
    baseTheme: 'light',
    accentPreset: 'slate',
    swatches: ['#EDF2F5', '#2E5D7C', '#226451']
  },
  {
    id: 'warm-espresso',
    baseTheme: 'dark',
    accentPreset: 'brass',
    swatches: ['#181412', '#DFB17B', '#84BD98']
  },
  {
    id: 'berry-plum',
    baseTheme: 'dark',
    accentPreset: 'lavender',
    swatches: ['#16131C', '#CCA9E6', '#7EBDA4']
  }
] as const

export const THEME_PALETTE_IDS: readonly ThemePaletteId[] = THEME_PALETTE_DEFINITIONS.map((p) => p.id)

export const DEFAULT_OVERVIEW_MODULE_ORDER: readonly string[] = [
  'hero',
  'holdings',
  'recent_activity',
  'qdii_estimates',
  'nav_chart',
  'attribution'
] as const

export type QuoteRefreshIntervalSec = 15 | 30 | 60 | 300
export const QUOTE_REFRESH_INTERVAL_OPTIONS: readonly QuoteRefreshIntervalSec[] = [15, 30, 60, 300] as const

export const DEFAULT_LANDING_ROUTE_OPTIONS: readonly NavViewId[] = [
  'overview',
  'holdings',
  'market',
  'returns',
  'plan',
  'tools'
] as const

export const DEFAULT_PINNED_MARKET_TOOLS: readonly string[] = [
  'monthly',
  'heatmap',
  'concepts',
  'calendar',
  'disclosures',
  'prediction'
] as const

export interface LocalUiPreferences {
  allowOnlineSymbolSearch: boolean
  qdiiEstimateEnabled: boolean
  quoteRefreshIntervalSec: QuoteRefreshIntervalSec
  overviewModuleOrder: string[]
  hiddenOverviewModules: string[]
  defaultLandingRoute: NavViewId
  hideTrendCharts: boolean
  pinnedMarketTools: string[]
}

export const DEFAULT_LOCAL_UI_PREFERENCES: LocalUiPreferences = {
  allowOnlineSymbolSearch: true,
  qdiiEstimateEnabled: true,
  quoteRefreshIntervalSec: 30,
  overviewModuleOrder: [...DEFAULT_OVERVIEW_MODULE_ORDER],
  hiddenOverviewModules: [],
  defaultLandingRoute: 'overview',
  hideTrendCharts: false,
  pinnedMarketTools: [...DEFAULT_PINNED_MARKET_TOOLS]
}

const STORAGE_KEY_ACCENT_PRESET = 'gildstep.ui.accentPreset'
const STORAGE_KEY_ADVANCED_MODULES = 'gildstep.ui.advancedModules'
const STORAGE_KEY_SIDEBAR_COLLAPSED = 'gildstep.ui.sidebarCollapsed'
const STORAGE_KEY_THEME_EXPLICIT = 'gildstep.ui.themeExplicit'
const STORAGE_KEY_EXPERIENCE_MODE = 'gildstep.ui.experienceMode'
const STORAGE_KEY_UI_ZOOM_PCT = 'gildstep.ui.zoomPct'
const STORAGE_KEY_DENSITY_MODE = 'gildstep.ui.densityMode'
const STORAGE_KEY_THEME_PALETTE = 'gildstep.ui.themePalette'
const STORAGE_KEY_LOCAL_UI_PREFS = 'gildstep.ui.localPrefs'

function getSafeLocalStorage(): Storage | null {
  try {
    if (typeof window === 'undefined') return null
    const storage = window.localStorage
    if (
      !storage ||
      typeof storage.getItem !== 'function' ||
      typeof storage.setItem !== 'function'
    ) {
      return null
    }
    return storage
  } catch {
    return null
  }
}

export function loadStoredAccentPreset(): AccentPresetId {
  const storage = getSafeLocalStorage()
  if (!storage) return 'brass'
  try {
    const raw = storage.getItem(STORAGE_KEY_ACCENT_PRESET)
    if (raw && (ACCENT_PRESET_IDS as readonly string[]).includes(raw)) {
      return raw as AccentPresetId
    }
  } catch {
    // Ignore storage read errors in restricted environments
  }
  return 'brass'
}

export function persistAccentPreset(preset: AccentPresetId): void {
  const storage = getSafeLocalStorage()
  if (!storage) return
  try {
    storage.setItem(STORAGE_KEY_ACCENT_PRESET, preset)
  } catch {
    // Ignore storage write errors
  }
}

export function applyAccentPresetToDocument(preset: AccentPresetId): void {
  try {
    if (typeof document !== 'undefined' && document.documentElement) {
      document.documentElement.dataset.accentPreset = preset
    }
  } catch {
    // Ignore SSR/non-DOM environments
  }
}

export function loadStoredAdvancedModules(): AdvancedModulesConfig {
  const storage = getSafeLocalStorage()
  if (!storage) return { ...DEFAULT_ADVANCED_MODULES }
  try {
    const raw = storage.getItem(STORAGE_KEY_ADVANCED_MODULES)
    if (!raw) return { ...DEFAULT_ADVANCED_MODULES }
    const parsed = JSON.parse(raw) as Partial<Record<AdvancedModuleKey, unknown>>
    return {
      quantLab: parsed.quantLab === true,
      shortTerm: parsed.shortTerm === true,
      kol13f: parsed.kol13f === true,
      alertsJournalNav: parsed.alertsJournalNav === true
    }
  } catch {
    return { ...DEFAULT_ADVANCED_MODULES }
  }
}

export function persistAdvancedModules(modules: AdvancedModulesConfig): void {
  const storage = getSafeLocalStorage()
  if (!storage) return
  try {
    storage.setItem(STORAGE_KEY_ADVANCED_MODULES, JSON.stringify(modules))
  } catch {
    // Ignore storage write errors
  }
}

export function loadStoredSidebarCollapsed(): boolean {
  const storage = getSafeLocalStorage()
  if (!storage) return false
  try {
    const raw = storage.getItem(STORAGE_KEY_SIDEBAR_COLLAPSED)
    if (raw === 'true') return true
    if (raw === 'false') return false
  } catch {
    // Ignore storage read errors
  }
  return false
}

export function hasStoredSidebarPreference(): boolean {
  const storage = getSafeLocalStorage()
  if (!storage) return false
  try {
    const raw = storage.getItem(STORAGE_KEY_SIDEBAR_COLLAPSED)
    return raw === 'true' || raw === 'false'
  } catch {
    return false
  }
}

export function persistSidebarCollapsed(collapsed: boolean): void {
  const storage = getSafeLocalStorage()
  if (!storage) return
  try {
    storage.setItem(STORAGE_KEY_SIDEBAR_COLLAPSED, collapsed ? 'true' : 'false')
  } catch {
    // Ignore storage write errors
  }
}

export function loadStoredDensityMode(): UiDensityMode {
  const storage = getSafeLocalStorage()
  if (!storage) return 'comfortable'
  try {
    const raw = storage.getItem(STORAGE_KEY_DENSITY_MODE)
    if (raw === 'compact' || raw === 'comfortable') return raw
  } catch {
    // Ignore storage read errors
  }
  return 'comfortable'
}

export function persistDensityMode(mode: UiDensityMode): void {
  const storage = getSafeLocalStorage()
  if (!storage) return
  try {
    storage.setItem(STORAGE_KEY_DENSITY_MODE, mode)
  } catch {
    // Ignore storage write errors
  }
}

export function applyDensityModeToDocument(mode: UiDensityMode): void {
  try {
    if (typeof document !== 'undefined' && document.documentElement) {
      document.documentElement.dataset.density = mode
    }
  } catch {
    // Ignore SSR/non-DOM environments
  }
}

export function loadStoredThemePalette(): ThemePaletteId {
  const storage = getSafeLocalStorage()
  if (!storage) return 'pine-champagne'
  try {
    const raw = storage.getItem(STORAGE_KEY_THEME_PALETTE)
    if (raw && (THEME_PALETTE_IDS as readonly string[]).includes(raw)) {
      return raw as ThemePaletteId
    }
  } catch {
    // Ignore storage read errors
  }
  return 'pine-champagne'
}

export function persistThemePalette(palette: ThemePaletteId): void {
  const storage = getSafeLocalStorage()
  if (!storage) return
  try {
    storage.setItem(STORAGE_KEY_THEME_PALETTE, palette)
  } catch {
    // Ignore storage write errors
  }
}

export function applyThemePaletteToDocument(palette: ThemePaletteId): void {
  try {
    if (typeof document !== 'undefined' && document.documentElement) {
      document.documentElement.dataset.themePalette = palette
    }
  } catch {
    // Ignore SSR/non-DOM environments
  }
}

export function loadStoredLocalUiPreferences(): LocalUiPreferences {
  const storage = getSafeLocalStorage()
  if (!storage) return { ...DEFAULT_LOCAL_UI_PREFERENCES }
  try {
    const raw = storage.getItem(STORAGE_KEY_LOCAL_UI_PREFS)
    if (!raw) return { ...DEFAULT_LOCAL_UI_PREFERENCES }
    const parsed = JSON.parse(raw) as Partial<LocalUiPreferences>
    const interval = QUOTE_REFRESH_INTERVAL_OPTIONS.includes(
      parsed.quoteRefreshIntervalSec as QuoteRefreshIntervalSec
    )
      ? (parsed.quoteRefreshIntervalSec as QuoteRefreshIntervalSec)
      : 30
    const defaultLandingRoute: NavViewId =
      typeof parsed.defaultLandingRoute === 'string' &&
      (DEFAULT_LANDING_ROUTE_OPTIONS as readonly string[]).includes(parsed.defaultLandingRoute)
        ? (parsed.defaultLandingRoute as NavViewId)
        : 'overview'
    return {
      allowOnlineSymbolSearch: parsed.allowOnlineSymbolSearch !== false,
      qdiiEstimateEnabled: parsed.qdiiEstimateEnabled !== false,
      quoteRefreshIntervalSec: interval,
      overviewModuleOrder:
        Array.isArray(parsed.overviewModuleOrder) && parsed.overviewModuleOrder.length > 0
          ? parsed.overviewModuleOrder.filter((id): id is string => typeof id === 'string')
          : [...DEFAULT_OVERVIEW_MODULE_ORDER],
      hiddenOverviewModules: Array.isArray(parsed.hiddenOverviewModules)
        ? parsed.hiddenOverviewModules.filter((id): id is string => typeof id === 'string')
        : [],
      defaultLandingRoute,
      hideTrendCharts: parsed.hideTrendCharts === true,
      pinnedMarketTools:
        Array.isArray(parsed.pinnedMarketTools) && parsed.pinnedMarketTools.length > 0
          ? parsed.pinnedMarketTools.filter((id): id is string => typeof id === 'string')
          : [...DEFAULT_PINNED_MARKET_TOOLS]
    }
  } catch {
    return { ...DEFAULT_LOCAL_UI_PREFERENCES }
  }
}

export function persistLocalUiPreferences(prefs: LocalUiPreferences): void {
  const storage = getSafeLocalStorage()
  if (!storage) return
  try {
    storage.setItem(STORAGE_KEY_LOCAL_UI_PREFS, JSON.stringify(prefs))
  } catch {
    // Ignore storage write errors
  }
}

export function loadStoredExplicitThemeMode(): ThemeMode | null {
  const storage = getSafeLocalStorage()
  if (!storage) return null
  try {
    const raw = storage.getItem(STORAGE_KEY_THEME_EXPLICIT)
    if (raw === 'light' || raw === 'dark' || raw === 'system') {
      return raw
    }
  } catch {
    // Ignore storage read errors
  }
  return null
}

export function persistExplicitThemeMode(mode: ThemeMode): void {
  const storage = getSafeLocalStorage()
  if (!storage) return
  try {
    storage.setItem(STORAGE_KEY_THEME_EXPLICIT, mode)
  } catch {
    // Ignore storage write errors
  }
}

export function loadStoredUiExperienceMode(): UiExperienceMode {
  const storage = getSafeLocalStorage()
  if (!storage) return 'simple'
  try {
    const raw = storage.getItem(STORAGE_KEY_EXPERIENCE_MODE)
    if (raw === 'simple' || raw === 'pro') return raw
  } catch {
    // Ignore storage read errors
  }
  return 'simple'
}

export function persistUiExperienceMode(mode: UiExperienceMode): void {
  const storage = getSafeLocalStorage()
  if (!storage) return
  try {
    storage.setItem(STORAGE_KEY_EXPERIENCE_MODE, mode)
  } catch {
    // Ignore storage write errors
  }
}

export function loadStoredUiZoomPct(): UiZoomPct {
  const storage = getSafeLocalStorage()
  if (!storage) return 100
  try {
    const raw = Number(storage.getItem(STORAGE_KEY_UI_ZOOM_PCT))
    if ((UI_ZOOM_PCT_OPTIONS as readonly number[]).includes(raw)) {
      return raw as UiZoomPct
    }
  } catch {
    // Ignore storage read errors
  }
  return 100
}

export function persistUiZoomPct(pct: UiZoomPct): void {
  const storage = getSafeLocalStorage()
  if (!storage) return
  try {
    storage.setItem(STORAGE_KEY_UI_ZOOM_PCT, String(pct))
  } catch {
    // Ignore storage write errors
  }
}

export function applyUiZoomPct(pct: UiZoomPct): void {
  try {
    const api = getDefaultWindowApi()
    if (typeof api?.setZoomFactor === 'function') {
      api.setZoomFactor(pct / 100)
    }
  } catch {
    // Ignore SSR/non-DOM environments
  }
}

export type ActiveModalType =
  | 'command_palette'
  | 'quick_transaction'
  | 'calibration'
  | 'quick_checkin'
  | 'recurring_obligation'
  | 'repayment'
  | 'csv_import'
  | 'backup'
  | 'export_preview'
  | 'share_card'
  | 'transfer_review'
  | 'health_center'
  | 'conflict_center'
  | 'tailscale_pairing'
  | 'gdrive_byo'
  | 'find_fund'
  | 'nl_quick_entry'
  | null

export type ToastTone = 'ok' | 'info' | 'warn' | 'danger'

export interface ToastItem {
  id: string
  tone: ToastTone
  title: string
  description?: string
  actionLabel?: string
  onAction?: () => void | Promise<void>
  durationMs?: number
}

export type ToastMessage = ToastItem

export interface AgentStreamState {
  activeRunId: string | null
  kind: AgentStreamEventKind | null
  phase: AgentStreamEventPhase | null
  provider: AgentProviderId | null
  symbol: string | null
  liveText: string
  toolCalls: string[]
  degradedReasons: string[]
  elapsedMs: number
  lastTelemetry: AgentRunTelemetry | null
}

export interface FunnelPrewarmState {
  loading: boolean
  lastResult: PrewarmFunnelUniverseResult | null
  error: string | null
}

export function symbolCatalystKey(symbol: string, market: Market): string {
  return `${market}:${symbol.trim().toUpperCase()}`
}

export const MAX_AGENT_STREAM_TEXT_CHARS = 64_000

export const EMPTY_AGENT_STREAM_STATE: AgentStreamState = {
  activeRunId: null,
  kind: null,
  phase: null,
  provider: null,
  symbol: null,
  liveText: '',
  toolCalls: [],
  degradedReasons: [],
  elapsedMs: 0,
  lastTelemetry: null
}

export const EMPTY_FUNNEL_PREWARM_STATE: FunnelPrewarmState = {
  loading: false,
  lastResult: null,
  error: null
}

export const DEFAULT_SCHWAB_LISTENER_STATUS: SchwabOAuthCallbackListenerStatus = {
  active: false,
  listening: false,
  listenerMode: null,
  bindHost: null,
  port: null,
  callbackUrl: null,
  manualPasteFallbackAvailable: true,
  notice: null,
  startedAt: null,
  expiresAt: null
}

export const DEFAULT_FIRSTRADE_WATCHER_STATUS: FirstradeWatcherStatus = {
  watching: false,
  folderPath: null,
  debounceMs: 800,
  startedAt: null,
  lastEventAt: null,
  lastDetectedFileName: null,
  eventsEmittedCount: 0,
  lastError: null
}

/**
 * All sensitive renderer-memory slices, INCLUDING `settings` (which may hold proxy credentials).
 * Purged atomically whenever the app locks or ledgerGeneration changes.
 */
export interface SensitiveDataSlice {
  settings: AppSettings | null
  overview: PortfolioSummary | null
  groups: PortfolioGroupRecord[]
  accounts: AccountRecord[]
  assets: AssetRecord[]
  positions: ComputedPosition[]
  pendingFundSubscriptions: PendingFundSubscriptionItem[]
  cashBalances: CashAccountBalance[]
  cashMetrics: CashMetricsSummary | null
  recurringObligations: RecurringObligationRecord[]
  obligationInstances: ObligationInstanceRecord[]
  quotes: QuoteCacheRecord[]
  fxRates: FxRateRecord[]
  journals: TradeJournalRecord[]
  alertRules: AlertRuleRecord[]
  alertEvents: AlertEventRecord[]
  importRules: ImportRuleRecord[]
  backups: BackupFileEntry[]
  exportPreviewMarkdown: string | null
  lastQuoteRefresh: QuoteRefreshResult | null
  // v0.3.0 Analytics & Asset Review Workbench slices
  benchmarks: BenchmarkDefinitionRecord[]
  selectedBenchmarkId: string | null
  showBuyAndHold: boolean
  benchmarkComparison: BenchmarkComparisonResult | null
  buyAndHoldComparison: BuyAndHoldComparisonResult | null
  heatmapAndRisk: HeatmapAndRiskResult | null
  holdingContributions: HoldingContributionResult | null
  sankeyAndXray: SankeyAndXrayResult | null
  assetReviewAssetId: string | null
  assetReviewData: AssetReviewDrawerData | null
  // v0.4.0 Income, Taxonomy, Watchlist, Look-Through & Transaction Prefill
  incomeCalendar: IncomeCalendarResult | null
  taxonomyOverview: TaxonomyOverviewResult | null
  selectedTaxonomyDimensionId: string | null
  taxonomyBreakdown: TaxonomyBreakdownResult | null
  watchlistItems: WatchlistItemRecord[]
  fundDisclosures: FundDisclosureRecord[]
  lookthroughResult: LookthroughResult | null
  transactionPrefill: TransactionPrefill | null
  // v0.5.0 Market Intel, KOL Sandbox, Share Card, OCR & Local MCP slices
  intelFeeds: IntelFeedSourceRecord[]
  intelItems: IntelItemRecord[]
  kolPortfolios: KolPortfolioRecord[]
  kolSimulation: KolSimulationResult | null
  shareCardPayload: ShareCardWhitelistPayload | null
  ocrSettings: OcrSettingsRecord | null
  mcpSettings: McpSettingsRecord | null
  mcpStatus: McpStatusSnapshot | null
  // v0.6.0 Stress Test, Correlation Matrix & Cross-Device Encrypted Sync Mirror
  stressAndCorrelation: StressAndCorrelationBundle | null
  syncMirrorStatus: SyncMirrorStatusResult | null
  // v0.7.0 Reconciliation Lock, Waterfall/Health, Four-Buckets, Risk Exposure,
  //        Backup Drill, GitHub Update Check & Local Agent Decision Workbench
  reconciliationStatus: ReconciliationStatusResult | null
  waterfallAndHealth: WaterfallAndHealthBundle | null
  fourBuckets: FourBucketLiquidityResult | null
  riskExposure: PortfolioRiskExposureResult | null
  lastBackupDrill: BackupSandboxDrillResult | null
  githubUpdateCheck: GithubUpdateCheckResult | null
  agentConfig: LocalAgentConfigRecord | null
  agentConfigLoaded: boolean
  agentFeatureConfig: AgentFeatureEnhancementConfig
  agentFeatureConfigLoaded: boolean
  marketDataSourcePreference: MarketDataSourcePreference
  detectedAgentProviders: DetectedAgentProvider[]
  researchReports: ResearchArtifactRecord[]
  decisionSignals: DecisionSignalRecord[]
  decisionSignalStats: DecisionSignalStatsResult | null
  watchlistNextActions: WatchlistNextActionItem[]
  pendingAgentFocusSymbol: string | null
  marketIntelInitialTab: MarketIntelTabId | null
  // v0.10.0 Global Index Pulse, Single-Instrument Dossier & System Doctor
  benchmarkPulse: BenchmarkPulseItem[]
  liveIndexSnapshots: Record<string, UnifiedMarketQuoteSnapshot>
  instrumentDossierRequest: InstrumentDossierRequest | null
  instrumentDossierData: InstrumentDossierData | null
  dataCapability: DataCapabilityOverview | null
  doctorReport: SystemDoctorReport | null
  // v0.11.0 Market Cache, 180D OHLCV/Indicators, Market Regime, Research Memory & Resumable Batch
  marketCacheStatus: MarketCacheStatus | null
  marketRegime: MarketRegimeSnapshot | null
  instrumentOhlcv: OhlcvWithIndicatorsResult | null
  instrumentMemory: ResearchMemoryRecord[]
  resumableAgentBatch: {
    remainingSymbols: string[]
    completedSymbols: number
    totalSymbols: number
    provider: RunLocalAgentAnalysisInput['provider']
    strategyLens: NonNullable<RunLocalAgentAnalysisInput['strategyLens']>
    scope: ViewScope
    groupScopeKey: string
    asOfDate?: string
    includeAmounts: boolean
    privacyRatioOnly: boolean
    modelOverride?: string | null
  } | null
  // v0.12.0 Pre-Trade Impact Simulator, Zero-LLM Quant Trio, Trading Behavior Analytics & Batch OHLCV Sync
  preTradeImpact: PreTradeImpactResult | null
  quantScreener: QuantScreenerResult | null
  etfRotation: EtfRotationResult | null
  quantBacktest: QuantBacktestResult | null
  tradingBehaviorReview: TradingBehaviorReviewResult | null
  lastBatchOhlcvSync: BatchOhlcvSyncResult | null
  // v0.13.0 CYQ Chip Distribution, Short-Term Sentiment & Isolated Paper/Loopback Auto-Execution
  instrumentChipDistribution: ChipDistributionResult | null
  shortTermSentiment: ShortTermSentimentSnapshot | null
  autoExecutionState: AutoExecutionStateSnapshot | null
  // v1.0.0 Fundamentals, Macro Risk Factors & Locked-Symbol Follow-Up Q&A
  instrumentFundamentals: FundamentalsSnapshotRecord | null
  macroRiskIndicators: MacroRiskIndicatorsSnapshot | null
  symbolFollowUpHistory: SymbolFollowUpResult[]
  // v1.1.0 Trusted Market Data Quality & Capital Flow
  instrumentCapitalFlow: CapitalFlowSnapshot | null
  instrumentDataQuality: InstrumentDataQualityCard | null
  // v1.2.0 Full-Control MCP Approval/Audit, Persistent Research Sessions, Declarative Strategies & Calibration
  mcpPendingApprovals: McpPendingApprovalRecord[]
  mcpActionAudit: McpActionAuditRecord[]
  researchSessions: ResearchSessionRecord[]
  activeResearchSession: ResearchSessionDetail | null
  instrumentStrategies: InstrumentStrategiesAndPatternsResult | null
  strategyCalibration: StrategyCalibrationAndReassessmentResult | null
  // v1.3.0 Sector Board Rankings & Market Breadth, 5-Tier Controlled Screening Funnel
  marketBreadthSectors: MarketBreadthAndSectorsSnapshot | null
  screeningFunnelResult: ScreeningFunnelResult | null
  // v1.4.0 Compliant Multi-Broker Read-Only Sync & Reconciliation
  brokerSyncStatus: BrokerSyncStatusSnapshot | null
  brokerSyncPreview: BrokerSyncPreviewResult | null
  // v1.5.0 Agent Streaming/Telemetry, Trajectory Eval, Funnel Prewarm, Custom Strategies, Catalysts & Broker Watchers
  agentStreamState: AgentStreamState
  agentTrajectoryEval: AgentTrajectoryEvalSuiteResult | null
  funnelPrewarmState: FunnelPrewarmState
  customStrategies: CustomStrategyListResult | null
  symbolCatalystsByKey: Record<string, SymbolCatalystResponse>
  loadingSymbolCatalystsKey: string | null
  brokerWatcherStatus: BrokerWatcherStatusSnapshot | null
  latestDropFolderEvent: FirstradeDropFolderEvent | null
  latestSchwabCallback: SchwabOAuthCallbackEvent | null
  brokerSyncInitialProvider: BrokerSyncProviderId | null
  // v1.6.0 Annual Portfolio Attribution, Realized Tax P&L, US Wash Sale & Rebalance Execution Progress
  annualAttributionReport: AnnualAttributionReport | null
  annualAttributionError: string | null
  // v1.7.0 Custom Strategy Backtesting, Cross-Asset Macro Context & Multi-Lens Synthesis
  customStrategyBacktest: CustomStrategyBacktestResult | null
  customStrategyBacktestError: string | null
  crossAssetContext: GetCrossAssetContextResult | null
  latestMultiLensSynthesis: MultiLensSynthesis | null
  // v1.8.1 Global Market Index Trends
  globalMarketTrends: GlobalMarketTrendsSnapshot | null
  focusGlobalIndexCode: string | null
  // v1.9.0 Wealth Management Closure & Persistent AI Copilot Threads
  ledgerActivities: ListLedgerActivitiesResult | null
  returnCalendar: ReturnCalendarResult | null
  wealthGoals: WealthGoalProgress[]
  contributionLimits: ContributionLimitRecord[]
  sipPlans: SipPlanRecord[]
  dividendTaxRules: DividendTaxRuleRecord[]
  afterTaxIncomeForecast: AfterTaxIncomeForecastResult | null
  portfolioXray: PortfolioXrayResult | null
  wealthCorrelationMatrix: WealthCorrelationMatrixResult | null
  feesDragSummary: FeesDragSummaryResult | null
  copilotThreads: CopilotThreadRecord[]
  activeCopilotThreadId: string | null
  copilotMessages: CopilotMessageRecord[]
  pendingViewTab: { view: NavViewId; tab: string } | null
  // v1.9.1 Dual-Broker Live API & Plan A Mandatory 2-Step Trade Approval Gate
  brokerLiveConfig: BrokerLiveConfigSnapshot | null
  brokerLiveSnapshot: BrokerLiveSnapshot | null
  brokerLiveQuotes: Record<string, BrokerLiveQuote>
  brokerOptionChain: BrokerOptionChainSnapshot | null
  brokerOrderWhatIfPreview: BrokerOrderWhatIfPreview | null
  pendingTradeApprovals: BrokerPendingTradeApproval[]
  pendingIbkrReplies: PendingIbkrReplyChallenge[]
  brokerReadableScopes: BrokerReadableScopesConfig
  brokerReadableFeedByProvider: Partial<Record<BrokerLiveProviderId, BrokerReadableFeedSnapshot>>
  lastTradeExecutionReceipt: BrokerLiveExecutionReceipt | null
  brokerLiveAudit: BrokerLiveAuditRecord[]
  brokerLiveError: string | null
  // v1.9.2 Mobile Companion Sync (.gsproj / .gsdraft / Zero-Secret QR) & SQLite Maintenance
  mobilePairingPayload: MobilePairingPayloadResult | null
  mobileDraftInbox: MobileDraftInboxScanResult | null
  lastMobileProjectionPublish: MobileProjectionPublishResult | null
  lastSqliteMaintenance: SqliteMaintenanceResult | null
  // v1.9.5 LAN Wi-Fi Sync, Transfer Review, Custom CSV Mappings, Health Center & Time Machine
  lanSyncStatus: LanSyncStatus | null
  lanPendingDraftNotifications: LanSyncDraftReceivedEvent[]
  unmatchedTransfers: ScanUnmatchedTransfersResult | null
  customCsvMappings: CustomCsvMappingProfile[]
  healthCenter: HealthCenterSummary | null
  timeMachineHoldings: TimeMachineHoldingsResult | null
  // Unified Bi-Directional Agent Runtime state (cleared on lock)
  agentTakeoverState: AgentTakeoverState | null
  dismissedTakeoverUndoId: string | null
  runtimeHealthEvents: RuntimeHealthEvent[]
  highlightedEventIds: string[]
  agentUndoJournal: AgentUndoEntry[]
  latestContradictionAudit: ContradictionAuditReport | null
  latestBeginnerBrief: BeginnerPortfolioBrief | null
  aiDrawerInitialMode: 'chat' | 'steward' | null
}

export const EMPTY_SENSITIVE_SLICE: SensitiveDataSlice = {
  settings: null,
  overview: null,
  groups: [],
  accounts: [],
  assets: [],
  positions: [],
  pendingFundSubscriptions: [],
  cashBalances: [],
  cashMetrics: null,
  recurringObligations: [],
  obligationInstances: [],
  quotes: [],
  fxRates: [],
  journals: [],
  alertRules: [],
  alertEvents: [],
  importRules: [],
  backups: [],
  exportPreviewMarkdown: null,
  lastQuoteRefresh: null,
  benchmarks: [],
  selectedBenchmarkId: null,
  showBuyAndHold: false,
  benchmarkComparison: null,
  buyAndHoldComparison: null,
  heatmapAndRisk: null,
  holdingContributions: null,
  sankeyAndXray: null,
  assetReviewAssetId: null,
  assetReviewData: null,
  incomeCalendar: null,
  taxonomyOverview: null,
  selectedTaxonomyDimensionId: null,
  taxonomyBreakdown: null,
  watchlistItems: [],
  fundDisclosures: [],
  lookthroughResult: null,
  transactionPrefill: null,
  intelFeeds: [],
  intelItems: [],
  kolPortfolios: [],
  kolSimulation: null,
  shareCardPayload: null,
  ocrSettings: null,
  mcpSettings: null,
  mcpStatus: null,
  stressAndCorrelation: null,
  syncMirrorStatus: null,
  reconciliationStatus: null,
  waterfallAndHealth: null,
  fourBuckets: null,
  riskExposure: null,
  lastBackupDrill: null,
  githubUpdateCheck: null,
  agentConfig: null,
  agentConfigLoaded: false,
  agentFeatureConfig: createDefaultAgentFeatureConfig(),
  agentFeatureConfigLoaded: false,
  marketDataSourcePreference: 'auto',
  detectedAgentProviders: [],
  researchReports: [],
  decisionSignals: [],
  decisionSignalStats: null,
  watchlistNextActions: [],
  pendingAgentFocusSymbol: null,
  marketIntelInitialTab: null,
  benchmarkPulse: [],
  liveIndexSnapshots: {},
  instrumentDossierRequest: null,
  instrumentDossierData: null,
  dataCapability: null,
  doctorReport: null,
  marketCacheStatus: null,
  marketRegime: null,
  instrumentOhlcv: null,
  instrumentMemory: [],
  resumableAgentBatch: null,
  preTradeImpact: null,
  quantScreener: null,
  etfRotation: null,
  quantBacktest: null,
  tradingBehaviorReview: null,
  lastBatchOhlcvSync: null,
  instrumentChipDistribution: null,
  shortTermSentiment: null,
  autoExecutionState: null,
  instrumentFundamentals: null,
  macroRiskIndicators: null,
  symbolFollowUpHistory: [],
  instrumentCapitalFlow: null,
  instrumentDataQuality: null,
  mcpPendingApprovals: [],
  mcpActionAudit: [],
  researchSessions: [],
  activeResearchSession: null,
  instrumentStrategies: null,
  strategyCalibration: null,
  marketBreadthSectors: null,
  screeningFunnelResult: null,
  brokerSyncStatus: null,
  brokerSyncPreview: null,
  agentStreamState: EMPTY_AGENT_STREAM_STATE,
  agentTrajectoryEval: null,
  funnelPrewarmState: EMPTY_FUNNEL_PREWARM_STATE,
  customStrategies: null,
  symbolCatalystsByKey: {},
  loadingSymbolCatalystsKey: null,
  brokerWatcherStatus: null,
  latestDropFolderEvent: null,
  latestSchwabCallback: null,
  brokerSyncInitialProvider: null,
  annualAttributionReport: null,
  annualAttributionError: null,
  customStrategyBacktest: null,
  customStrategyBacktestError: null,
  crossAssetContext: null,
  latestMultiLensSynthesis: null,
  globalMarketTrends: null,
  focusGlobalIndexCode: null,
  ledgerActivities: null,
  returnCalendar: null,
  wealthGoals: [],
  contributionLimits: [],
  sipPlans: [],
  dividendTaxRules: [],
  afterTaxIncomeForecast: null,
  portfolioXray: null,
  wealthCorrelationMatrix: null,
  feesDragSummary: null,
  copilotThreads: [],
  activeCopilotThreadId: null,
  copilotMessages: [],
  pendingViewTab: null,
  brokerLiveConfig: null,
  brokerLiveSnapshot: null,
  brokerLiveQuotes: {},
  brokerOptionChain: null,
  brokerOrderWhatIfPreview: null,
  pendingTradeApprovals: [],
  pendingIbkrReplies: [],
  brokerReadableScopes: DEFAULT_BROKER_READABLE_SCOPES,
  brokerReadableFeedByProvider: {},
  lastTradeExecutionReceipt: null,
  brokerLiveAudit: [],
  brokerLiveError: null,
  mobilePairingPayload: null,
  mobileDraftInbox: null,
  lastMobileProjectionPublish: null,
  lastSqliteMaintenance: null,
  lanSyncStatus: null,
  lanPendingDraftNotifications: [],
  unmatchedTransfers: null,
  customCsvMappings: [],
  healthCenter: null,
  timeMachineHoldings: null,
  agentTakeoverState: null,
  dismissedTakeoverUndoId: null,
  runtimeHealthEvents: [],
  highlightedEventIds: [],
  agentUndoJournal: [],
  latestContradictionAudit: null,
  latestBeginnerBrief: null,
  aiDrawerInitialMode: null
}

export const RESET_ASYNC_BUSY_FLAGS = {
  loadingOverview: false,
  loadingWorkbench: false,
  refreshingQuotes: false,
  loadingAnalytics: false,
  refreshingBenchmarks: false,
  loadingAssetReview: false,
  loadingIncomeCalendar: false,
  loadingTaxonomy: false,
  loadingWatchlist: false,
  refreshingWatchlist: false,
  loadingLookthrough: false,
  refreshingFundDisclosure: false,
  loadingIntel: false,
  refreshingIntel: false,
  refreshing13f: false,
  simulatingKol: false,
  loadingShareCard: false,
  loadingStressAndCorrelation: false,
  loadingSyncStatus: false,
  syncingMirror: false,
  loadingRiskExposure: false,
  loadingWaterfallAndBuckets: false,
  loadingReconciliation: false,
  runningBackupDrill: false,
  checkingGithubUpdate: false,
  loadingAgentWorkbench: false,
  runningLocalAgent: false,
  loadingBenchmarkPulse: false,
  loadingInstrumentDossier: false,
  loadingDataCapability: false,
  runningSystemDoctor: false,
  loadingOhlcv: false,
  syncingOhlcv: false,
  rebuildingMarketCache: false,
  simulatingPreTrade: false,
  runningQuantScreener: false,
  runningEtfRotation: false,
  runningQuantBacktest: false,
  loadingBehaviorReview: false,
  syncingBatchOhlcv: false,
  loadingChipDistribution: false,
  refreshingShortTermSentiment: false,
  loadingAutoExecution: false,
  evaluatingAutoRules: false,
  loadingFundamentals: false,
  loadingMacroRisk: false,
  askingSymbolFollowUp: false,
  loadingCapitalFlow: false,
  loadingDataQuality: false,
  loadingResearchSessions: false,
  loadingStrategies: false,
  loadingBreadthSectors: false,
  loadingScreeningFunnel: false,
  loadingBrokerSync: false,
  committingBrokerSync: false,
  runningTrajectoryEval: false,
  loadingAnnualAttribution: false,
  runningCustomStrategyBacktest: false,
  loadingCrossAssetContext: false,
  loadingGlobalMarketTrends: false,
  loadingActivities: false,
  loadingReturnCalendar: false,
  loadingWealthPlanner: false,
  loadingPortfolioXray: false,
  loadingCopilot: false,
  loadingBrokerLiveConfig: false,
  loadingBrokerLiveSnapshot: false,
  loadingBrokerLiveQuotes: false,
  loadingBrokerOptionChain: false,
  previewingBrokerOrder: false,
  submittingBrokerTradeApproval: false,
  resolvingBrokerTradeApproval: false,
  publishingMobileProjection: false,
  loadingMobilePairing: false,
  scanningMobileDrafts: false,
  committingMobileDrafts: false,
  runningSqliteMaintenance: false,
  loadingLanSync: false,
  scanningTransfers: false,
  linkingTransfers: false,
  exportingPortableZip: false,
  loadingHealthCenter: false,
  loadingTimeMachine: false,
  auditingLedgerContradictions: false,
  loadingBeginnerBrief: false,
  applyingSafeRepair: false,
  undoingAgentAction: false,
  loadingRuntimeHealthEvents: false,
  agentBatchProgress: null
} as const

export type AsyncBusyFlagKey = Exclude<keyof typeof RESET_ASYNC_BUSY_FLAGS, 'agentBatchProgress'>

export const INITIAL_SECURITY_STATUS: SecurityStatus = {
  lockConfigState: 'disabled',
  isLockEnabled: false,
  isLocked: false,
  privacyBlur: false,
  sessionEpoch: 0,
  failedAttempts: 0,
  lockedUntilIso: null
}

export interface AppStoreState extends SensitiveDataSlice {
  localeState: LocaleState
  // Shell navigation & presentation
  activeView: NavViewId
  viewScope: ViewScope
  groupScopeKey: string
  displayCurrency: DisplayCurrencyCode
  themeMode: ThemeMode
  resolvedTheme: 'light' | 'dark'
  colorConvention: ColorConvention
  accentPreset: AccentPresetId
  themePalette: ThemePaletteId
  densityMode: UiDensityMode
  uiPreferences: LocalUiPreferences
  uiExperienceMode: UiExperienceMode
  uiZoomPct: UiZoomPct
  aiDrawerOpen: boolean
  advancedModules: AdvancedModulesConfig
  sidebarCollapsed: boolean
  isWindowMaximized: boolean
  // Incremental revision channels (Wave A/B P0-13 deduplicated refresh)
  ledgerRevision: number
  marketRevision: number
  preferencesRevision: number

  // Bootstrap, profile, ledgerGeneration, health & security
  bootstrapped: boolean
  bootstrapping: boolean
  bootstrapError: string | null
  appVersion: string
  activeProfile: ProfileId
  ledgerGeneration: number
  snapshotRevision: number
  dbHealth: DbHealthStatus | null
  security: SecurityStatus
  dataSources: QuoteDataSourceInfo[]

  // Modals & async status
  activeModal: ActiveModalType
  modalPayload: Record<string, unknown> | null
  toasts: ToastItem[]
  loadingOverview: boolean
  loadingWorkbench: boolean
  refreshingQuotes: boolean
  loadingAnalytics: boolean
  refreshingBenchmarks: boolean
  loadingAssetReview: boolean
  loadingIncomeCalendar: boolean
  loadingTaxonomy: boolean
  loadingWatchlist: boolean
  refreshingWatchlist: boolean
  loadingLookthrough: boolean
  refreshingFundDisclosure: boolean
  loadingIntel: boolean
  refreshingIntel: boolean
  refreshing13f: boolean
  simulatingKol: boolean
  loadingShareCard: boolean
  loadingStressAndCorrelation: boolean
  loadingSyncStatus: boolean
  syncingMirror: boolean
  loadingRiskExposure: boolean
  loadingWaterfallAndBuckets: boolean
  loadingReconciliation: boolean
  runningBackupDrill: boolean
  checkingGithubUpdate: boolean
  loadingAgentWorkbench: boolean
  runningLocalAgent: boolean
  loadingBenchmarkPulse: boolean
  loadingInstrumentDossier: boolean
  loadingDataCapability: boolean
  runningSystemDoctor: boolean
  settingsInitialSection: SettingsInitialSectionId | null
  loadingOhlcv: boolean
  syncingOhlcv: boolean
  rebuildingMarketCache: boolean
  simulatingPreTrade: boolean
  runningQuantScreener: boolean
  runningEtfRotation: boolean
  runningQuantBacktest: boolean
  loadingBehaviorReview: boolean
  syncingBatchOhlcv: boolean
  loadingChipDistribution: boolean
  refreshingShortTermSentiment: boolean
  loadingAutoExecution: boolean
  evaluatingAutoRules: boolean
  loadingFundamentals: boolean
  loadingMacroRisk: boolean
  askingSymbolFollowUp: boolean
  loadingCapitalFlow: boolean
  loadingDataQuality: boolean
  loadingResearchSessions: boolean
  loadingStrategies: boolean
  loadingBreadthSectors: boolean
  loadingScreeningFunnel: boolean
  loadingBrokerSync: boolean
  committingBrokerSync: boolean
  runningTrajectoryEval: boolean
  loadingAnnualAttribution: boolean
  runningCustomStrategyBacktest: boolean
  loadingCrossAssetContext: boolean
  loadingGlobalMarketTrends: boolean
  loadingActivities: boolean
  loadingReturnCalendar: boolean
  loadingWealthPlanner: boolean
  loadingPortfolioXray: boolean
  loadingCopilot: boolean
  loadingBrokerLiveConfig: boolean
  loadingBrokerLiveSnapshot: boolean
  loadingBrokerLiveQuotes: boolean
  loadingBrokerOptionChain: boolean
  previewingBrokerOrder: boolean
  submittingBrokerTradeApproval: boolean
  resolvingBrokerTradeApproval: boolean
  publishingMobileProjection: boolean
  loadingMobilePairing: boolean
  scanningMobileDrafts: boolean
  committingMobileDrafts: boolean
  runningSqliteMaintenance: boolean
  loadingLanSync: boolean
  scanningTransfers: boolean
  linkingTransfers: boolean
  exportingPortableZip: boolean
  loadingHealthCenter: boolean
  loadingTimeMachine: boolean
  auditingLedgerContradictions: boolean
  loadingBeginnerBrief: boolean
  applyingSafeRepair: boolean
  undoingAgentAction: boolean
  loadingRuntimeHealthEvents: boolean
  agentBatchProgress: {
    currentBatch: number
    totalBatches: number
    completedSymbols: number
    totalSymbols: number
  } | null
  /** Monotonic counter bumped synchronously whenever user tightens agent privacy before IPC settles. */
  agentPrivacyTightenSeq: number
  /** Last copied promptRef preserved across tab switches (never wiped by component remount). */
  lastAgentPromptHash: string | undefined
  // v1.0.1 Non-sensitive app updater state (preserved across lock & profile switches)
  appUpdateState: AppUpdateStateSnapshot | null
  downloadingUpdate: boolean
  installingUpdate: boolean
  updateBannerDismissedVersion: string | null
  // v1.4.0 Physically isolated Demo Sandbox state
  demoSandboxStatus: DemoSandboxStatusIpc | null
  switchingDemoSandbox: boolean
}

export interface WatchlistBatchAnalysisResult {
  status: 'completed' | 'cancelled' | 'error' | 'empty' | 'busy'
  completedBatches: number
  totalBatches: number
  completedSymbols: number
  totalSymbols: number
  totalSignals: number
  lastReportId: string | null
  errorCode?: string
  errorMessage?: string
}

export interface AppStoreActions {
  loadLocale: () => Promise<void>
  setLocale: (preference: LocalePreference) => Promise<boolean>
  // Epoch + ledgerGeneration guarded IPC helper usable by all views
  runEpochGuarded: <T>(
    invoke: (api: FolioApi) => Promise<IpcResult<T>>,
    onSuccess: (data: T) => void
  ) => Promise<IpcResult<T> | null>

  // Lifecycle & data loading
  bootstrap: () => Promise<void>
  loadWorkbenchData: () => Promise<void>
  loadOverview: () => Promise<void>
  loadHoldingsData: () => Promise<void>
  loadObligationsData: () => Promise<void>
  loadJournalsData: () => Promise<void>
  loadAlertsData: () => Promise<void>
  loadBackups: () => Promise<void>
  loadImportRules: (enabledOnly?: boolean) => Promise<IpcResult<ImportRuleRecord[]> | null>
  createImportRule: (input: CreateImportRuleInput) => Promise<IpcResult<ImportRuleRecord> | null>
  updateImportRule: (input: UpdateImportRuleInput) => Promise<IpcResult<ImportRuleRecord> | null>
  deleteImportRule: (id: string) => Promise<IpcResult<{ deleted: boolean }> | null>
  getQuickCheckinDraft: (asOfDate?: string) => Promise<IpcResult<QuickCheckinDraft> | null>
  commitQuickCheckinBatch: (
    input: QuickCheckinCommitInput
  ) => Promise<IpcResult<QuickCheckinCommitResult> | null>
  previewPasteImport: (
    input: PreviewPasteCsvInput
  ) => Promise<IpcResult<PreviewPasteCsvResponse> | null>
  revalidateCsvPreview: (
    input: RevalidateCsvPreviewInput
  ) => Promise<IpcResult<RevalidateCsvPreviewResponse> | null>
  commitCsvImport: (
    input: CsvCommitImportInput
  ) => Promise<IpcResult<{ importedCount: number; skippedCount: number }>>
  // v0.3.0 Benchmarks, Analytics Suite & Asset Review Drawer
  loadBenchmarks: () => Promise<IpcResult<BenchmarkDefinitionRecord[]> | null>
  createBlendBenchmark: (
    input: CreateBlendBenchmarkInput
  ) => Promise<IpcResult<BenchmarkDefinitionRecord> | null>
  deleteBenchmark: (id: string) => Promise<IpcResult<{ deleted: boolean }> | null>
  importBenchmarkPoints: (
    input: ImportBenchmarkPointsInput
  ) => Promise<IpcResult<ImportBenchmarkPointsResult> | null>
  refreshBenchmarks: (
    input?: RefreshBenchmarksInput
  ) => Promise<IpcResult<BenchmarkRefreshResult> | null>
  setSelectedBenchmarkId: (
    benchmarkId: string | null,
    options?: { fromDate?: string; toDate?: string }
  ) => void
  setShowBuyAndHold: (show: boolean, options?: { fromDate?: string; toDate?: string }) => void
  loadAnalyticsSuite: (options?: { fromDate?: string; toDate?: string }) => Promise<void>
  openAssetReviewDrawer: (
    assetId: string,
    options?: { splitAdjusted?: boolean }
  ) => Promise<IpcResult<AssetReviewDrawerData> | null>
  closeAssetReviewDrawer: () => void
  // v0.10.0 Global Index Pulse, Single-Instrument Research Dossier & System Doctor
  loadBenchmarkPulse: () => Promise<IpcResult<BenchmarkPulseItem[]> | null>
  setLiveIndexSnapshots: (snapshots: Record<string, UnifiedMarketQuoteSnapshot>) => void
  openInstrumentDossier: (
    request: InstrumentDossierRequest
  ) => Promise<IpcResult<InstrumentDossierData> | null>
  closeInstrumentDossier: () => void
  loadDataCapability: () => Promise<IpcResult<DataCapabilityOverview> | null>
  runSystemDoctor: (options?: {
    includeNetworkProbes?: boolean
  }) => Promise<IpcResult<SystemDoctorReport> | null>
  openDataDoctor: () => void
  openBrokerSyncSection: (provider?: BrokerSyncProviderId) => void
  consumeSettingsInitialSection: () => void
  consumeBrokerSyncInitialProvider: () => void
  // v0.11.0 Market Cache, 180D K-Line Indicators, Market Regime, Research Memory & Resumable Batch
  loadMarketCacheStatus: () => Promise<IpcResult<MarketCacheStatus> | null>
  syncSymbolOhlcv: (input: SyncSymbolOhlcvInput) => Promise<IpcResult<SyncSymbolOhlcvResult> | null>
  loadInstrumentOhlcv: (
    input: GetOhlcvIndicatorsInput
  ) => Promise<IpcResult<OhlcvWithIndicatorsResult> | null>
  rebuildMarketCache: () => Promise<IpcResult<MarketCacheStatus> | null>
  loadMarketRegime: () => Promise<IpcResult<MarketRegimeSnapshot> | null>
  loadResearchMemory: (
    input?: ListResearchMemoryInput
  ) => Promise<IpcResult<ResearchMemoryRecord[]> | null>
  resumeWatchlistBatchAnalysis: () => ReturnType<AppStoreActions['runWatchlistBatchAnalysis']>
  clearResumableAgentBatch: () => void
  // v0.12.0 Pre-Trade Impact Simulator, Zero-LLM Quant Trio, Trading Behavior Analytics & Batch OHLCV Sync
  simulatePreTradeImpact: (
    input: PreTradeImpactRequest
  ) => Promise<IpcResult<PreTradeImpactResult> | null>
  clearPreTradeImpact: () => void
  runQuantScreener: (
    input?: QuantScreenerRequest
  ) => Promise<IpcResult<QuantScreenerResult> | null>
  runEtfRotation: (input?: EtfRotationRequest) => Promise<IpcResult<EtfRotationResult> | null>
  runQuantBacktest: (input: QuantBacktestRequest) => Promise<IpcResult<QuantBacktestResult> | null>
  loadTradingBehaviorReview: (
    input?: TradingBehaviorReviewRequest
  ) => Promise<IpcResult<TradingBehaviorReviewResult> | null>
  syncBatchOhlcv: (input?: BatchOhlcvSyncInput) => Promise<IpcResult<BatchOhlcvSyncResult> | null>
  // v0.13.0 CYQ Chip Distribution, Short-Term Sentiment & Isolated Paper/Loopback Auto-Execution
  loadChipDistribution: (input: {
    symbol: string
    market: Market
    adjMode?: 'none' | 'qfq' | 'hfq'
    bucketCount?: number
  }) => Promise<IpcResult<ChipDistributionResult> | null>
  loadShortTermSentiment: () => Promise<IpcResult<ShortTermSentimentSnapshot | null> | null>
  refreshShortTermSentiment: (input?: {
    tradeDate?: string
  }) => Promise<IpcResult<ShortTermSentimentSnapshot> | null>
  loadAutoExecutionState: () => Promise<IpcResult<AutoExecutionStateSnapshot> | null>
  updateExecutionConfig: (
    input: UpdateExecutionConfigInput
  ) => Promise<IpcResult<AutoExecutionStateSnapshot> | null>
  toggleExecutionKillSwitch: (input: {
    active: boolean
    reason?: string
  }) => Promise<IpcResult<AutoExecutionStateSnapshot> | null>
  upsertAutoOrderRule: (
    input: UpsertAutoOrderRuleInput
  ) => Promise<IpcResult<AutoOrderRuleRecord> | null>
  deleteAutoOrderRule: (id: string) => Promise<IpcResult<{ deleted: boolean }> | null>
  evaluateAutoOrderRules: (
    input?: EvaluateAutoRulesInput
  ) => Promise<IpcResult<EvaluateAutoRulesResult> | null>
  placeExecutionOrder: (
    input: PlaceExecutionOrderInput
  ) => Promise<IpcResult<ExecutionOrderRecord> | null>
  confirmExecutionOrder: (input: {
    orderId: string
    approve: boolean
    note?: string
  }) => Promise<IpcResult<ExecutionOrderRecord> | null>
  cancelExecutionOrder: (orderId: string) => Promise<IpcResult<ExecutionOrderRecord> | null>
  resetPaperAccount: (input?: {
    initialCashMinor?: number
  }) => Promise<IpcResult<AutoExecutionStateSnapshot> | null>
  // v1.0.0 Fundamentals, Macro Risk Factors, Locked-Symbol Follow-Up Q&A, Native Claude CLI Bind & OCR Watchlist Batch
  loadInstrumentFundamentals: (input: {
    symbol: string
    market: Market
    forceRefresh?: boolean
  }) => Promise<IpcResult<FundamentalsSnapshotRecord> | null>
  loadMacroRiskIndicators: (input?: {
    forceRefresh?: boolean
  }) => Promise<IpcResult<MacroRiskIndicatorsSnapshot> | null>
  askSymbolFollowUp: (
    input: SymbolFollowUpRequest
  ) => Promise<IpcResult<SymbolFollowUpResult> | null>
  clearSymbolFollowUpHistory: () => void
  bindClaudeCli: () => Promise<IpcResult<BindClaudeCliResult> | null>
  bindProviderCli: (
    provider: BindableAgentProviderId,
    verifyProtocol?: boolean
  ) => Promise<IpcResult<BindLocalAgentCliResult> | null>
  importOcrWatchlistText: (
    input: OcrWatchlistBatchImportRequest
  ) => Promise<IpcResult<OcrWatchlistBatchImportResult> | null>
  // v1.0.1 Non-sensitive App Updater
  loadAppUpdateState: () => Promise<IpcResult<AppUpdateStateSnapshot> | null>
  setAppUpdateSettings: (
    input: UpdateAppUpdateSettingsInput
  ) => Promise<IpcResult<AppUpdateStateSnapshot> | null>
  downloadAppUpdate: (
    input?: DownloadAppUpdateInput
  ) => Promise<IpcResult<AppUpdateStateSnapshot> | null>
  installAppUpdate: (
    input?: InstallAppUpdateInput
  ) => Promise<IpcResult<AppUpdateInstallResult> | null>
  dismissUpdateBanner: (version?: string | null) => void
  // v1.1.0 Trusted Market Data Quality, Capital Flow & Bilingual Name-to-Code Resolution
  loadInstrumentCapitalFlow: (
    input: GetCapitalFlowInput
  ) => Promise<IpcResult<CapitalFlowSnapshot> | null>
  loadInstrumentDataQuality: (
    input: GetMarketDataQualityInput
  ) => Promise<IpcResult<InstrumentDataQualityCard> | null>
  resolveInstrumentQuery: (
    input: ResolveInstrumentQueryInput
  ) => Promise<IpcResult<ResolvedInstrumentMatch[]> | null>
  // v1.2.0 Full-Control MCP Approval/Audit, Persistent Research Sessions, Declarative Strategies & Calibration
  loadMcpPendingApprovals: () => Promise<IpcResult<McpPendingApprovalRecord[]> | null>
  resolveMcpApproval: (
    input: ResolveMcpApprovalInput
  ) => Promise<IpcResult<McpPendingApprovalRecord> | null>
  loadMcpActionAudit: (
    input?: ListMcpActionAuditInput
  ) => Promise<IpcResult<McpActionAuditRecord[]> | null>
  pushMcpApprovalRequest: (approval: McpPendingApprovalRecord) => void
  loadResearchSessions: (
    input?: ListResearchSessionsInput
  ) => Promise<IpcResult<ResearchSessionRecord[]> | null>
  openResearchSession: (
    sessionId: string
  ) => Promise<IpcResult<ResearchSessionDetail | null> | null>
  deleteResearchSession: (sessionId: string) => Promise<IpcResult<{ deleted: boolean }> | null>
  clearActiveResearchSession: () => void
  loadInstrumentStrategies: (
    input: EvaluateInstrumentStrategiesInput
  ) => Promise<IpcResult<InstrumentStrategiesAndPatternsResult> | null>
  loadStrategyCalibration: () => Promise<
    IpcResult<StrategyCalibrationAndReassessmentResult> | null
  >
  // v1.3.0 Sector Board Rankings & Market Breadth, 5-Tier Controlled Screening Funnel
  loadMarketBreadthSectors: (
    input?: GetMarketBreadthSectorsInput
  ) => Promise<IpcResult<MarketBreadthAndSectorsSnapshot> | null>
  runScreeningFunnel: (
    input?: ScreeningFunnelRequest
  ) => Promise<IpcResult<ScreeningFunnelResult> | null>
  // v1.4.0 Compliant Multi-Broker Read-Only Sync & Reconciliation
  loadBrokerSyncStatus: () => Promise<IpcResult<BrokerSyncStatusSnapshot> | null>
  updateBrokerSyncConfig: (
    input: UpdateBrokerSyncConfigInput
  ) => Promise<IpcResult<BrokerSyncStatusSnapshot> | null>
  pickBrokerDropFolder: () => Promise<IpcResult<PickBrokerDropFolderResult> | null>
  fetchBrokerSyncPreview: (
    input: FetchBrokerSyncPreviewInput
  ) => Promise<IpcResult<BrokerSyncPreviewResult> | null>
  commitBrokerSyncPreview: (
    input: BrokerSyncCommitInput
  ) => Promise<IpcResult<BrokerSyncCommitResult> | null>
  clearBrokerSyncPreview: () => void
  buildSchwabAuthUrl: (
    input?: BuildSchwabAuthUrlInput
  ) => Promise<IpcResult<BuildSchwabAuthUrlResult> | null>
  // v1.5.0 Agent Streaming/Telemetry, Trajectory Eval, Funnel Prewarm, Custom Strategies, Catalysts & Broker Watchers
  handleAgentStreamEvent: (ev: AgentStreamEvent) => void
  clearAgentStream: () => void
  runAgentTrajectoryEval: (
    input?: RunAgentTrajectoryEvalInput
  ) => Promise<IpcResult<AgentTrajectoryEvalSuiteResult> | null>
  prewarmFunnelUniverse: (
    input?: PrewarmFunnelUniverseInput
  ) => Promise<IpcResult<PrewarmFunnelUniverseResult> | null>
  loadCustomStrategies: () => Promise<IpcResult<CustomStrategyListResult> | null>
  importCustomStrategies: (
    rawText: string,
    replaceExisting?: boolean
  ) => Promise<IpcResult<ImportCustomStrategiesResult> | null>
  deleteCustomStrategy: (
    strategyId: string
  ) => Promise<IpcResult<DeleteCustomStrategyResult> | null>
  exportCustomStrategies: (
    format?: 'json' | 'yaml',
    strategyIds?: string[]
  ) => Promise<IpcResult<ExportCustomStrategiesResult> | null>
  loadSymbolCatalysts: (
    symbol: string,
    market: Market,
    forceRefresh?: boolean
  ) => Promise<IpcResult<SymbolCatalystResponse> | null>
  loadBrokerWatcherStatus: () => Promise<IpcResult<BrokerWatcherStatusSnapshot> | null>
  startSchwabListener: (
    input?: StartSchwabOAuthCallbackListenerInput
  ) => Promise<IpcResult<StartSchwabOAuthCallbackListenerResult> | null>
  stopSchwabListener: () => Promise<IpcResult<SchwabOAuthCallbackListenerStatus> | null>
  setFirstradeWatcher: (
    input: SetFirstradeWatcherInput
  ) => Promise<IpcResult<FirstradeWatcherStatus> | null>
  handleBrokerDropFolderEvent: (ev: FirstradeDropFolderEvent) => void
  handleSchwabCallbackEvent: (ev: SchwabOAuthCallbackEvent) => void
  dismissDropFolderEvent: () => void
  clearSchwabCallbackEvent: () => void
  // v1.6.0 Annual Portfolio Attribution, Realized Tax P&L, US 30-Day Wash Sale & Rebalance Execution Progress
  loadAnnualAttribution: (
    input?: GetAnnualAttributionInput
  ) => Promise<IpcResult<AnnualAttributionReport> | null>
  // v1.7.0 Custom Strategy Backtesting & Cross-Asset Macro Context
  runCustomStrategyBacktest: (
    input: RunCustomStrategyBacktestInput
  ) => Promise<IpcResult<CustomStrategyBacktestResult> | null>
  loadCrossAssetContext: (
    input?: GetCrossAssetContextInput
  ) => Promise<IpcResult<GetCrossAssetContextResult> | null>
  // v1.8.1 Global Market Index Trends & Corporate Action Stock Split
  setFocusGlobalIndexCode: (code: string | null) => void
  loadGlobalMarketTrends: (
    input?: GetGlobalMarketTrendsInput
  ) => Promise<GlobalMarketTrendsSnapshot | null>
  applyStockSplit: (
    input: ApplyStockSplitInput
  ) => Promise<{ ok: true; eventId: string; message?: string } | { ok: false; error: string; message?: string }>
  // v1.9.0 Wealth Management Closure & Persistent AI Copilot Threads
  loadLedgerActivities: (
    input?: ListLedgerActivitiesInput
  ) => Promise<IpcResult<ListLedgerActivitiesResult> | null>
  batchTagActivities: (
    input: BatchTagActivitiesInput
  ) => Promise<IpcResult<BatchTagActivitiesResult> | null>
  reverseLedgerActivity: (
    input: ReverseLedgerActivityInput
  ) => Promise<IpcResult<LedgerEventWithEntries> | null>
  editLedgerActivity: (
    input: EditLedgerActivityInput
  ) => Promise<IpcResult<EditLedgerActivityResult> | null>
  loadReturnCalendar: (
    input?: GetReturnCalendarInput
  ) => Promise<IpcResult<ReturnCalendarResult> | null>
  loadWealthGoals: (input?: ListWealthGoalsInput) => Promise<IpcResult<WealthGoalProgress[]> | null>
  upsertWealthGoal: (input: UpsertWealthGoalInput) => Promise<IpcResult<WealthGoalRecord> | null>
  deleteWealthGoal: (id: string) => Promise<IpcResult<{ deleted: boolean }> | null>
  loadContributionLimits: (
    input?: ListContributionLimitsInput
  ) => Promise<IpcResult<ContributionLimitRecord[]> | null>
  upsertContributionLimit: (
    input: UpsertContributionLimitInput
  ) => Promise<IpcResult<ContributionLimitRecord> | null>
  deleteContributionLimit: (id: string) => Promise<IpcResult<{ deleted: boolean }> | null>
  loadSipPlans: (input?: ListSipPlansInput) => Promise<IpcResult<SipPlanRecord[]> | null>
  upsertSipPlan: (input: UpsertSipPlanInput) => Promise<IpcResult<SipPlanRecord> | null>
  deleteSipPlan: (id: string) => Promise<IpcResult<{ deleted: boolean }> | null>
  executeSipPlanNow: (
    input: ExecuteSipPlanInput
  ) => Promise<IpcResult<ExecuteSipPlanResult> | null>
  loadDividendTaxRules: () => Promise<IpcResult<DividendTaxRuleRecord[]> | null>
  upsertDividendTaxRule: (
    input: UpsertDividendTaxRuleInput
  ) => Promise<IpcResult<DividendTaxRuleRecord> | null>
  deleteDividendTaxRule: (id: string) => Promise<IpcResult<{ deleted: boolean }> | null>
  loadAfterTaxIncomeForecast: (
    input?: GetAfterTaxIncomeForecastInput
  ) => Promise<IpcResult<AfterTaxIncomeForecastResult> | null>
  loadPortfolioXray: (
    input?: GetPortfolioXrayInput
  ) => Promise<IpcResult<PortfolioXrayResult> | null>
  loadWealthCorrelationMatrix: (
    input?: GetWealthCorrelationMatrixInput
  ) => Promise<IpcResult<WealthCorrelationMatrixResult> | null>
  loadFeesDragSummary: (
    input?: GetFeesDragSummaryInput
  ) => Promise<IpcResult<FeesDragSummaryResult> | null>
  loadCopilotThreads: (
    input?: ListCopilotThreadsInput
  ) => Promise<IpcResult<CopilotThreadRecord[]> | null>
  createCopilotThread: (
    input?: CreateCopilotThreadInput
  ) => Promise<IpcResult<CopilotThreadRecord> | null>
  selectCopilotThread: (
    threadId: string | null
  ) => Promise<IpcResult<CopilotMessageRecord[]> | null>
  loadCopilotMessages: (
    threadId: string
  ) => Promise<IpcResult<CopilotMessageRecord[]> | null>
  appendCopilotMessage: (
    input: AppendCopilotMessageInput
  ) => Promise<IpcResult<CopilotMessageRecord> | null>
  deleteCopilotThread: (threadId: string) => Promise<IpcResult<{ deleted: boolean }> | null>
  navigateToViewTab: (view: NavViewId, tab?: string | null) => void
  consumePendingViewTab: () => void
  // v1.9.1 Dual-Broker Live API & Plan A Mandatory 2-Step Trade Approval Gate
  getBrokerLiveConfig: () => Promise<IpcResult<BrokerLiveConfigSnapshot> | null>
  updateIbkrGatewayConfig: (
    input: UpdateIbkrGatewayConfigInput
  ) => Promise<IpcResult<BrokerLiveConfigSnapshot> | null>
  testIbkrGatewayConnection: (
    input?: { baseUrl?: string }
  ) => Promise<IpcResult<IbkrGatewayTestResult> | null>
  tickleIbkrGateway: () => Promise<IpcResult<IbkrGatewayTickleResult> | null>
  getBrokerLiveSnapshot: (
    input?: GetBrokerLiveSnapshotInput
  ) => Promise<IpcResult<BrokerLiveSnapshot> | null>
  getBrokerLiveQuotes: (
    input: GetBrokerLiveQuotesInput
  ) => Promise<IpcResult<BrokerLiveQuote[]> | null>
  getBrokerOptionChain: (
    input: GetBrokerOptionChainInput
  ) => Promise<IpcResult<BrokerOptionChainSnapshot> | null>
  previewBrokerOrderWhatIf: (
    input: BrokerOrderIntentInput
  ) => Promise<IpcResult<BrokerOrderWhatIfPreview> | null>
  requestLiveTradeApproval: (
    input: RequestLiveTradeApprovalInput | BrokerOrderIntentInput,
    source?: BrokerTradeSource
  ) => Promise<IpcResult<RequestLiveTradeApprovalResult> | null>
  resolveLiveTradeApproval: (
    input: ResolveLiveTradeApprovalInput
  ) => Promise<IpcResult<BrokerLiveExecutionReceipt> | null>
  listPendingTradeApprovals: () => Promise<IpcResult<BrokerPendingTradeApproval[]> | null>
  listPendingIbkrReplies: () => Promise<IpcResult<PendingIbkrReplyChallenge[]> | null>
  resolveIbkrOrderReply: (
    input: ResolveIbkrOrderReplyInput
  ) => Promise<IpcResult<BrokerLiveExecutionReceipt> | null>
  setPendingIbkrReplies: (replies: PendingIbkrReplyChallenge[]) => void
  getBrokerReadableScopes: () => Promise<IpcResult<BrokerReadableScopesConfig> | null>
  updateBrokerReadableScopes: (
    input: UpdateBrokerReadableScopesInput
  ) => Promise<IpcResult<BrokerReadableScopesConfig> | null>
  fetchBrokerReadableFeed: (
    input: FetchBrokerReadableFeedInput
  ) => Promise<IpcResult<BrokerReadableFeedSnapshot> | null>
  listBrokerLiveAudit: (
    input?: ListBrokerLiveAuditInput
  ) => Promise<IpcResult<BrokerLiveAuditRecord[]> | null>
  pushPendingTradeApproval: (approval: BrokerPendingTradeApproval) => void
  clearBrokerOrderWhatIfPreview: () => void
  clearBrokerOptionChain: () => void
  // v0.4.0 Income Calendar, Multi-Dimensional Taxonomy, Watchlist & Fund Look-Through
  loadIncomeCalendar: (
    input?: GetIncomeCalendarInput
  ) => Promise<IpcResult<IncomeCalendarResult> | null>
  createIncomeAnnouncement: (
    input: CreateIncomeAnnouncementInput
  ) => Promise<IpcResult<IncomeAnnouncementRecord> | null>
  deleteIncomeAnnouncement: (id: string) => Promise<IpcResult<{ deleted: boolean }> | null>
  recordTaxAdjustment: (
    input: RecordTaxAdjustmentInput
  ) => Promise<IpcResult<LedgerEventWithEntries> | null>
  loadTaxonomies: () => Promise<IpcResult<TaxonomyOverviewResult> | null>
  createTaxonomyDimension: (
    input: CreateTaxonomyDimensionInput
  ) => Promise<IpcResult<TaxonomyDimensionRecord> | null>
  createTaxonomyNode: (
    input: CreateTaxonomyNodeInput
  ) => Promise<IpcResult<TaxonomyNodeRecord> | null>
  setAssetTaxonomyAssignments: (
    input: SetAssetTaxonomyAssignmentsInput
  ) => Promise<IpcResult<AssetTaxonomyAssignmentRecord[]> | null>
  loadTaxonomyBreakdown: (
    input?: Partial<GetTaxonomyBreakdownInput>
  ) => Promise<IpcResult<TaxonomyBreakdownResult> | null>
  setSelectedTaxonomyDimensionId: (dimensionId: string | null) => void
  simulateTaxonomyRebalance: (
    input: TaxonomyRebalanceInput
  ) => Promise<IpcResult<TaxonomyRebalanceResult> | null>
  loadWatchlist: () => Promise<IpcResult<WatchlistItemRecord[]> | null>
  addWatchlistItem: (
    input: CreateWatchlistItemInput
  ) => Promise<IpcResult<WatchlistItemRecord> | null>
  updateWatchlistItem: (
    input: UpdateWatchlistItemInput
  ) => Promise<IpcResult<WatchlistItemRecord> | null>
  removeWatchlistItem: (id: string) => Promise<IpcResult<{ deleted: boolean }> | null>
  refreshWatchlistQuotes: (
    input?: RefreshWatchlistQuotesInput
  ) => Promise<IpcResult<WatchlistRefreshResult> | null>
  loadFundDisclosures: (
    input?: ListFundDisclosuresInput
  ) => Promise<IpcResult<FundDisclosureRecord[]> | null>
  importFundDisclosure: (
    input: ImportFundDisclosureInput
  ) => Promise<IpcResult<FundDisclosureRecord> | null>
  refreshFundDisclosure: (
    input: RefreshFundDisclosureInput
  ) => Promise<IpcResult<FundDisclosureRefreshResult> | null>
  computeLookthrough: (
    input?: ComputeLookthroughRequestInput
  ) => Promise<IpcResult<LookthroughResult> | null>
  setTransactionPrefill: (prefill: TransactionPrefill | null) => void
  openTransactionWithPrefill: (prefill: TransactionPrefill) => void
  // v0.5.0 Market Intel, KOL Sandbox, Privacy-Safe Share Card, OCR, Local MCP & Emergency Kit
  loadIntelFeeds: () => Promise<IpcResult<IntelFeedSourceRecord[]> | null>
  addCustomIntelFeed: (
    input: AddCustomIntelFeedInput
  ) => Promise<IpcResult<IntelFeedSourceRecord> | null>
  toggleIntelFeed: (input: ToggleIntelFeedInput) => Promise<IpcResult<IntelFeedSourceRecord> | null>
  deleteIntelFeed: (id: string) => Promise<IpcResult<{ deleted: boolean }> | null>
  refreshIntelFeeds: (
    input?: RefreshIntelFeedsInput
  ) => Promise<IpcResult<RefreshIntelFeedsResult> | null>
  loadIntelItems: (input?: ListIntelItemsInput) => Promise<IpcResult<IntelItemRecord[]> | null>
  loadKolPortfolios: () => Promise<IpcResult<KolPortfolioRecord[]> | null>
  importCustomKol: (input: ImportCustomKolInput) => Promise<IpcResult<KolPortfolioRecord> | null>
  deleteKolPortfolio: (id: string) => Promise<IpcResult<{ deleted: boolean }> | null>
  refreshSec13f: (input?: Refresh13fInput) => Promise<IpcResult<Refresh13fResult> | null>
  simulateKolPortfolio: (
    input: KolSimulationInput
  ) => Promise<IpcResult<KolSimulationResult> | null>
  loadShareCardPayload: (
    input?: ShareCardRequestInput
  ) => Promise<IpcResult<ShareCardWhitelistPayload> | null>
  loadOcrSettings: () => Promise<IpcResult<OcrSettingsRecord> | null>
  updateOcrSettings: (input: UpdateOcrSettingsInput) => Promise<IpcResult<OcrSettingsRecord> | null>
  pickAndParseOcrImage: (
    input?: PickAndParseOcrImageInput
  ) => Promise<IpcResult<OcrParseResult> | null>
  loadMcpStatus: () => Promise<IpcResult<McpGetStatusResponse> | null>
  updateMcpSettings: (
    input: UpdateMcpSettingsInput
  ) => Promise<IpcResult<McpGetStatusResponse> | null>
  rotateMcpToken: () => Promise<IpcResult<McpRotateTokenResult> | null>
  exportEmergencyKit: (
    input: EmergencyKitExportInput
  ) => Promise<IpcResult<EmergencyKitExportResult> | null>
  verifyEmergencyKit: (
    input: VerifyEmergencyKitInput
  ) => Promise<IpcResult<VerifyEmergencyKitResult> | null>
  // v0.6.0 Stress Testing, Asset Correlation & Cross-Device Sync Mirror
  loadStressAndCorrelation: (
    input?: GetStressAndCorrelationInput
  ) => Promise<IpcResult<StressAndCorrelationBundle> | null>
  loadSyncMirrorStatus: () => Promise<IpcResult<SyncMirrorStatusResult> | null>
  updateSyncMirrorSettings: (
    input: UpdateSyncMirrorSettingsInput
  ) => Promise<IpcResult<SyncMirrorSettingsRecord> | null>
  pickSyncMirrorFolder: () => Promise<
    IpcResult<{ canceled: boolean; folderPath: string | null }> | null
  >
  testSyncMirrorConnection: (
    input?: TestSyncConnectionInput
  ) => Promise<IpcResult<TestSyncConnectionResult> | null>
  pushSyncMirrorNow: (input?: SyncPushNowInput) => Promise<IpcResult<SyncPushResult> | null>
  pullSyncMirrorAndRestore: (
    input?: SyncPullAndRestoreInput
  ) => Promise<IpcResult<SyncPullResult> | null>
  // v1.9.2 Mobile Companion Sync (.gsproj / .gsdraft / Zero-Secret QR) & SQLite Maintenance
  publishMobileProjectionNow: (
    input?: PublishMobileProjectionInput
  ) => Promise<IpcResult<MobileProjectionPublishResult> | null>
  getMobilePairingPayload: () => Promise<IpcResult<MobilePairingPayloadResult> | null>
  scanMobileDraftInbox: (
    input?: ScanMobileDraftInboxInput
  ) => Promise<IpcResult<MobileDraftInboxScanResult> | null>
  commitMobileDraftInboxItems: (
    input: CommitMobileDraftInboxInput
  ) => Promise<IpcResult<CommitMobileDraftInboxResult> | null>
  dismissMobileDraftInboxItem: (
    input: DismissMobileDraftInboxInput
  ) => Promise<IpcResult<DismissMobileDraftInboxResult> | null>
  runSqliteMaintenance: () => Promise<IpcResult<SqliteMaintenanceResult> | null>
  // v1.9.5 LAN Wi-Fi Sync, Transfer Review, Portable ZIP Export, Custom CSV Mappings, Health Center & Time Machine
  startLanSync: (input?: LanSyncStartInput) => Promise<IpcResult<LanSyncStatus> | null>
  stopLanSync: () => Promise<IpcResult<LanSyncStatus> | null>
  loadLanSyncStatus: () => Promise<IpcResult<LanSyncStatus> | null>
  handleLanDraftReceived: (event: LanSyncDraftReceivedEvent) => void
  clearLanDraftNotifications: () => void
  exportPortableDataBundle: (
    input?: PortableDataBundleExportInput
  ) => Promise<IpcResult<PortableDataBundleExportResult> | null>
  loadHealthCenter: () => Promise<IpcResult<HealthCenterSummary> | null>
  dismissHealthIssue: (issueId: string) => Promise<IpcResult<HealthCenterSummary> | null>
  restoreHealthIssue: (issueId: string) => Promise<IpcResult<HealthCenterSummary> | null>
  scanUnmatchedTransfers: (
    input?: ScanUnmatchedTransfersInput
  ) => Promise<IpcResult<ScanUnmatchedTransfersResult> | null>
  linkTransferPairs: (
    input: LinkTransferPairsInput
  ) => Promise<IpcResult<LinkTransferPairsResult> | null>
  loadCustomCsvMappings: () => Promise<IpcResult<CustomCsvMappingProfile[]> | null>
  saveCustomCsvMapping: (
    input: SaveCustomCsvMappingInput
  ) => Promise<IpcResult<CustomCsvMappingProfile> | null>
  deleteCustomCsvMapping: (id: string) => Promise<IpcResult<{ deleted: boolean }> | null>
  loadHoldingsAsOfDate: (
    input: GetHoldingsAsOfDateInput
  ) => Promise<IpcResult<TimeMachineHoldingsResult> | null>
  clearTimeMachineHoldings: () => void
  // v0.7.0 Reconciliation, Waterfall/Health, Four-Buckets, Risk Exposure, Backup Drill, Update Check & Local Agent Workbench
  loadReconciliationStatus: (
    input?: GetReconciliationStatusInput
  ) => Promise<IpcResult<ReconciliationStatusResult> | null>
  setReconciliationLock: (
    input: SetReconciliationLockInput
  ) => Promise<IpcResult<ReconciliationLockRecord> | null>
  deleteReconciliationLock: (id: string) => Promise<IpcResult<{ deleted: boolean }> | null>
  loadWaterfallAndHealth: (
    input?: GetWaterfallAndHealthInput
  ) => Promise<IpcResult<WaterfallAndHealthBundle> | null>
  loadFourBuckets: (
    input?: GetFourBucketsInput
  ) => Promise<IpcResult<FourBucketLiquidityResult> | null>
  loadRiskExposure: (
    input?: GetRiskExposureInput
  ) => Promise<IpcResult<PortfolioRiskExposureResult> | null>
  loadLastBackupDrill: () => Promise<IpcResult<BackupSandboxDrillResult | null> | null>
  runBackupSandboxDrill: (
    input: RunBackupSandboxDrillInput
  ) => Promise<IpcResult<BackupSandboxDrillResult> | null>
  pickEncryptedBackupFile: () => Promise<IpcResult<PickEncryptedBackupFileResult> | null>
  checkGithubUpdate: (
    input?: CheckGithubUpdateInput
  ) => Promise<IpcResult<GithubUpdateCheckResult> | null>
  openGithubReleaseUrl: (
    input: OpenGithubReleaseUrlInput
  ) => Promise<IpcResult<{ opened: boolean }> | null>
  loadAgentWorkbenchData: () => Promise<void>
  loadAgentFeatureConfig: () => Promise<IpcResult<AgentFeatureEnhancementConfig> | null>
  setAgentFeatureConfig: (
    input: UpdateAgentFeatureConfigInput
  ) => Promise<IpcResult<AgentFeatureEnhancementConfig> | null>
  markAgentOnboardingPrompted: () => Promise<IpcResult<AgentFeatureEnhancementConfig> | null>
  setMarketDataSourcePreferenceLocal: (pref: MarketDataSourcePreference) => void
  handleLedgerMutated: (event: LedgerMutatedEvent) => Promise<void>
  handleAgentUiCommand: (command: AgentUiCommand) => void
  handleAgentTakeoverState: (state: AgentTakeoverState) => void
  handleRuntimeHealthEvent: (event: RuntimeHealthEvent) => void
  loadAgentTakeoverState: () => Promise<IpcResult<AgentTakeoverState> | null>
  setAgentAutonomyMode: (
    autonomyMode: AgentAutonomyMode
  ) => Promise<IpcResult<AgentTakeoverState> | null>
  pauseAgentTakeover: () => Promise<IpcResult<AgentTakeoverState> | null>
  resumeAgentTakeover: () => Promise<IpcResult<AgentTakeoverState> | null>
  dismissTakeoverUndoBanner: (undoEntryId: string | null) => void
  loadAgentUndoJournal: (input?: {
    limit?: number
    includeUndone?: boolean
  }) => Promise<IpcResult<AgentUndoEntry[]> | null>
  undoAgentAction: (entryId?: string) => Promise<IpcResult<AgentUndoActionResult> | null>
  runLedgerContradictionAudit: (input?: {
    asOfDate?: string
    rulesFilter?: ContradictionRuleCode[]
    privacyRatioOnly?: boolean
  }) => Promise<IpcResult<ContradictionAuditReport> | null>
  loadBeginnerPortfolioBrief: (input?: {
    scope?: ViewScope
    groupScopeKey?: string
    asOfDate?: string
    privacyRatioOnly?: boolean
  }) => Promise<IpcResult<BeginnerPortfolioBrief> | null>
  applySafeLedgerRepair: (
    input: ApplySafeRepairInput
  ) => Promise<IpcResult<ApplySafeRepairResult> | null>
  loadRuntimeHealthEvents: (input?: {
    limit?: number
    severity?: RuntimeHealthSeverity
    kind?: RuntimeHealthEventKind
    since?: string
  }) => Promise<IpcResult<RuntimeHealthFeedResult> | null>
  clearHighlightedEventIds: () => void
  setAiDrawerInitialMode: (mode: 'chat' | 'steward' | null) => void
  updateAgentConfig: (
    input: UpdateLocalAgentConfigInput
  ) => Promise<IpcResult<LocalAgentConfigRecord> | null>
  pickCustomAgentCli: () => Promise<IpcResult<PickCustomAgentCliResult> | null>
  clearCustomAgentCli: () => Promise<IpcResult<LocalAgentConfigRecord> | null>
  detectAgentProviders: () => Promise<IpcResult<DetectedAgentProvider[]> | null>
  buildAgentContextPack: (
    input?: BuildAgentContextPackInput
  ) => Promise<IpcResult<BuildAgentContextPackResult> | null>
  runLocalAgentAnalysis: (
    input?: RunLocalAgentAnalysisInput
  ) => Promise<IpcResult<RunLocalAgentAnalysisResult> | null>
  runWatchlistBatchAnalysis: (
    input: Omit<RunLocalAgentAnalysisInput, 'targetMode'> & { symbols?: readonly string[] }
  ) => Promise<WatchlistBatchAnalysisResult>
  cancelLocalAgentRun: (
    input?: CancelLocalAgentRunInput
  ) => Promise<IpcResult<CancelLocalAgentRunResult> | null>
  importManualAgentResult: (
    input: ImportManualAgentResultInput
  ) => Promise<IpcResult<RunLocalAgentAnalysisResult> | null>
  loadResearchReports: (
    input?: ListResearchReportsInput
  ) => Promise<IpcResult<ResearchArtifactRecord[]> | null>
  deleteResearchReport: (id: string) => Promise<IpcResult<{ deleted: boolean }> | null>
  loadDecisionSignals: (
    input?: ListDecisionSignalsInput
  ) => Promise<IpcResult<DecisionSignalRecord[]> | null>
  updateDecisionSignalStatus: (
    input: UpdateDecisionSignalStatusInput
  ) => Promise<IpcResult<DecisionSignalRecord> | null>
  evaluateDecisionSignalOutcomes: (
    input?: EvaluateDecisionSignalOutcomesInput
  ) => Promise<IpcResult<EvaluateDecisionSignalOutcomesResult> | null>
  loadDecisionSignalStats: (
    input?: GetDecisionSignalStatsInput
  ) => Promise<IpcResult<DecisionSignalStatsResult> | null>
  loadWatchlistNextActions: () => Promise<IpcResult<WatchlistNextActionItem[]> | null>
  openAgentWorkbenchForSymbol: (symbol: string | null) => void
  consumeMarketIntelInitialTab: () => void
  bumpSnapshotRevision: () => void

  // Navigation & preferences
  setLastAgentPromptHash: (promptHash: string | undefined) => void
  setActiveView: (view: NavViewId) => void
  setViewScope: (scope: ViewScope) => void
  setGroupScopeKey: (groupScopeKey: string) => void
  setDisplayCurrency: (currency: DisplayCurrencyCode) => Promise<void>
  setThemeMode: (mode: ThemeMode) => Promise<void>
  setResolvedTheme: (theme: 'light' | 'dark') => void
  setAccentPreset: (preset: AccentPresetId) => void
  setThemePalette: (palette: ThemePaletteId) => Promise<void>
  setDensityMode: (mode: UiDensityMode) => void
  updateUiPreferences: (patch: Partial<LocalUiPreferences>) => void
  resetUiPreferences: () => void
  setUiExperienceMode: (mode: UiExperienceMode) => void
  setUiZoomPct: (pct: UiZoomPct) => void
  openSettingsSection: (section: SettingsInitialSectionId) => void
  setAiDrawerOpen: (open: boolean) => void
  toggleAiDrawer: () => void
  setAdvancedModule: (key: AdvancedModuleKey, enabled: boolean) => void
  openMarketIntelTab: (tab: MarketIntelTabId) => void
  setColorConvention: (convention: ColorConvention) => Promise<void>
  toggleColorConvention: () => Promise<void>
  toggleSidebar: () => void
  setSidebarCollapsed: (collapsed: boolean, options?: { persist?: boolean }) => void
  setIsWindowMaximized: (maximized: boolean) => void

  // Security & Privacy
  togglePrivacyBlur: (next?: boolean) => Promise<void>
  lockApp: () => Promise<void>
  unlockWithPin: (pin: string) => Promise<IpcResult<SecurityStatus>>
  resetCorruptedLock: (confirmPhrase: string) => Promise<IpcResult<SecurityStatus>>

  // Profiles, Quotes & Recovery
  switchProfile: (profile: ProfileId) => Promise<void>
  resetDemoProfile: () => Promise<void>
  refreshQuotesNow: () => Promise<void>
  retryOpenDatabase: () => Promise<void>
  restoreFromBackup: (filePath?: string, passphrase?: string) => Promise<IpcResult<BootstrapState>>

  // Modals, Export preview & Toasts
  openModal: (
    modal: Exclude<ActiveModalType, null>,
    payload?: Record<string, unknown> | null
  ) => void
  closeModal: () => void
  setExportPreviewMarkdown: (markdown: string | null) => void
  pushToast: (toast: Omit<ToastItem, 'id'>) => string
  dismissToast: (id: string) => void

  // Main-process push event handlers
  loadDemoSandboxStatus: () => Promise<IpcResult<DemoSandboxStatusIpc> | null>
  enterDemoSandbox: () => Promise<IpcResult<DemoSandboxTransitionIpcResult> | null>
  exitDemoSandbox: () => Promise<IpcResult<DemoSandboxTransitionIpcResult> | null>
  resetDemoSandbox: () => Promise<IpcResult<DemoSandboxTransitionIpcResult> | null>
  handleLockStateChanged: (status: SecurityStatus) => void
  handleDbHealthChanged: (payload: DbHealthStatus | DbHealthChangedEvent) => void
  handleQuotesUpdated: (result: QuoteRefreshResult) => void
  handleAlertTriggered: (event: AlertEventRecord) => void
  handlePrivacyBlurChanged: (enabled: boolean) => void
}

export type AppStore = AppStoreState & AppStoreActions
export type AppState = AppStore

export function createInitialAppState(): AppStoreState {
  const storedThemeMode = loadStoredExplicitThemeMode()
  const storedUiPrefs = loadStoredLocalUiPreferences()
  return {
    ...EMPTY_SENSITIVE_SLICE,
    activeView: storedUiPrefs.defaultLandingRoute,
    viewScope: 'net_worth',
    groupScopeKey: ALL_GROUP_SCOPE_KEY,
    displayCurrency: DEFAULT_APP_SETTINGS.displayCurrency,
    themeMode: storedThemeMode ?? DEFAULT_UI_THEME_FALLBACK,
    resolvedTheme: DEFAULT_UI_THEME_FALLBACK,
    colorConvention: DEFAULT_APP_SETTINGS.colorConvention,
    accentPreset: loadStoredAccentPreset(),
    themePalette: loadStoredThemePalette(),
    densityMode: loadStoredDensityMode(),
    uiPreferences: loadStoredLocalUiPreferences(),
    uiExperienceMode: loadStoredUiExperienceMode(),
    uiZoomPct: loadStoredUiZoomPct(),
    aiDrawerOpen: false,
    advancedModules: loadStoredAdvancedModules(),
    sidebarCollapsed: loadStoredSidebarCollapsed(),
    isWindowMaximized: false,
    ledgerRevision: 0,
    marketRevision: 0,
    preferencesRevision: 0,

    localeState: { preference: 'system', resolvedLocale: 'zh-CN', systemLocale: 'zh-CN' },
    bootstrapped: false,
    bootstrapping: false,
    bootstrapError: null,
    appVersion: '1.0.0',
    activeProfile: 'real',
    ledgerGeneration: 0,
    snapshotRevision: 0,
    dbHealth: null,
    security: INITIAL_SECURITY_STATUS,
    dataSources: [],

    activeModal: null,
    modalPayload: null,
    toasts: [],
    ...RESET_ASYNC_BUSY_FLAGS,
    settingsInitialSection: null,
    agentPrivacyTightenSeq: 0,
    lastAgentPromptHash: undefined,
    appUpdateState: null,
    downloadingUpdate: false,
    installingUpdate: false,
    updateBannerDismissedVersion: null,
    demoSandboxStatus: null,
    switchingDemoSandbox: false
  }
}

export function getDefaultWindowApi(): FolioApi | undefined {
  const g = globalThis as unknown as { folioApi?: FolioApi }
  return g.folioApi
}

export function isSecurityBlocked(sec: SecurityStatus): boolean {
  return sec.isLocked || sec.lockConfigState === 'lock_config_corrupted'
}

export function isDbHealthChangedEnvelope(
  payload: DbHealthStatus | DbHealthChangedEvent
): payload is DbHealthChangedEvent {
  return 'dbHealth' in payload && typeof payload.dbHealth === 'object' && payload.dbHealth !== null
}

/**
 * Monotonic security state merger (Main Process is SOLE authority for sessionEpoch):
 * - ALWAYS rejects any incoming SecurityStatus from an older sessionEpoch (< current.sessionEpoch).
 * - At equal sessionEpoch, NEVER lets an unlocked status overwrite an already locked/corrupted state.
 */
export function acceptMonotonicSecurity(
  current: SecurityStatus,
  incoming: SecurityStatus
): SecurityStatus | null {
  if (incoming.sessionEpoch < current.sessionEpoch) {
    return null
  }
  if (
    incoming.sessionEpoch === current.sessionEpoch &&
    isSecurityBlocked(current) &&
    !isSecurityBlocked(incoming)
  ) {
    return null
  }
  return incoming
}

export function resultHasSelected(result: PickCustomAgentCliResult): boolean {
  return Boolean(result && result.selected)
}

export function createToastId(): string {
  return `toast-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
}

export const RESETTABLE_REQUEST_SEQ_KEYS = [
  'dossier',
  'income',
  'shareCard',
  'doctor',
  'capitalFlow',
  'dataQuality',
  'researchSessions',
  'researchSessionDetail',
  'strategies',
  'strategyCalibration',
  'breadthSectors',
  'screeningFunnel',
  'brokerSyncStatus',
  'brokerSyncPreview',
  'customStrategies',
  'brokerWatcherStatus',
  'annualAttribution',
  'customStrategyBacktest',
  'crossAssetContext',
  'globalMarketTrends',
  'ledgerActivities',
  'returnCalendar',
  'wealthGoals',
  'afterTaxIncome',
  'portfolioXray',
  'copilotThreads',
  'copilotMessages',
  'brokerLiveConfig',
  'brokerLiveSnapshot',
  'brokerOptionChain',
  'healthCenter',
  'timeMachine',
  'unmatchedTransfers'
] as const

export type ResettableRequestSeqKey = (typeof RESETTABLE_REQUEST_SEQ_KEYS)[number]

export type RequestSeqKey =
  | ResettableRequestSeqKey
  | 'locale'
  | 'syncStatus'
  | 'updateDownload'
  | 'updateInstall'

export interface RequestSeqTracker {
  next: (key: RequestSeqKey) => number
  current: (key: RequestSeqKey) => number
  bump: (key: RequestSeqKey) => void
  nextCatalystSeq: (key: string) => number
  currentCatalystSeq: (key: string) => number | undefined
  resetAll: () => void
}

export function createRequestSeqTracker(): RequestSeqTracker {
  const counters: Record<RequestSeqKey, number> = {
    locale: 0,
    income: 0,
    shareCard: 0,
    dossier: 0,
    doctor: 0,
    capitalFlow: 0,
    dataQuality: 0,
    researchSessions: 0,
    researchSessionDetail: 0,
    strategies: 0,
    strategyCalibration: 0,
    breadthSectors: 0,
    screeningFunnel: 0,
    brokerSyncStatus: 0,
    brokerSyncPreview: 0,
    customStrategies: 0,
    brokerWatcherStatus: 0,
    annualAttribution: 0,
    customStrategyBacktest: 0,
    crossAssetContext: 0,
    globalMarketTrends: 0,
    ledgerActivities: 0,
    returnCalendar: 0,
    wealthGoals: 0,
    afterTaxIncome: 0,
    portfolioXray: 0,
    copilotThreads: 0,
    copilotMessages: 0,
    brokerLiveConfig: 0,
    brokerLiveSnapshot: 0,
    brokerOptionChain: 0,
    healthCenter: 0,
    timeMachine: 0,
    unmatchedTransfers: 0,
    syncStatus: 0,
    updateDownload: 0,
    updateInstall: 0
  }
  const symbolCatalystsSeqByKey = new Map<string, number>()

  return {
    next: (key) => {
      counters[key] += 1
      return counters[key]
    },
    current: (key) => counters[key],
    bump: (key) => {
      counters[key] += 1
    },
    nextCatalystSeq: (key) => {
      const seq = (symbolCatalystsSeqByKey.get(key) ?? 0) + 1
      symbolCatalystsSeqByKey.set(key, seq)
      return seq
    },
    currentCatalystSeq: (key) => symbolCatalystsSeqByKey.get(key),
    resetAll: () => {
      for (const key of RESETTABLE_REQUEST_SEQ_KEYS) {
        counters[key] += 1
      }
      symbolCatalystsSeqByKey.clear()
    }
  }
}

export interface ActiveAgentBatchMeta {
  seq: number
  cancelled: boolean
  frozenIncludeAmounts: boolean
  frozenScope: ViewScope
  frozenGroupScopeKey: string
}

export type StoreSet = (
  partial:
    | AppStore
    | Partial<AppStore>
    | ((state: AppStore) => AppStore | Partial<AppStore>),
  replace?: false
) => void

export type StoreGet = () => AppStore

export interface RunApiOptions<T> {
  method: keyof FolioApi
  busyFlag?: AsyncBusyFlagKey
  seqKey?: RequestSeqKey
  returnNullOnStaleSeq?: boolean
  invoke: (api: FolioApi) => Promise<IpcResult<T>>
  onSuccess?: (data: T) => void
}

export interface StoreSliceContext {
  set: StoreSet
  get: StoreGet
  apiProvider: () => FolioApi | undefined
  seqs: RequestSeqTracker
  t: (key: string, params?: Record<string, unknown>) => string
  applyLocale: (localeState: LocaleState) => boolean
  syncClientContext: (profile: ProfileId, generation: number) => void
  resetAllBusyFlagTrackers: () => void
  beginBusyFlag: (flag: AsyncBusyFlagKey) => () => void
  purgeSensitiveForLock: (nextStatus: SecurityStatus) => void
  handleLockedIpcError: (startEpoch: number) => void
  applyBootstrapGuarded: (
    data: BootstrapState,
    startEpoch?: number,
    startPurgeSeq?: number
  ) => boolean
  runEpochGuarded: AppStoreActions['runEpochGuarded']
  runApi: <T>(options: RunApiOptions<T>) => Promise<IpcResult<T> | null>
  getLocalPurgeSeq: () => number
  bumpLocalPurgeSeq: () => number
  getLockPurgeSeq: () => number
  nextLifecycleTransitionSeq: () => number
  getLifecycleTransitionSeq: () => number
  getInFlightSyncStatusPromise: () => Promise<IpcResult<SyncMirrorStatusResult> | null> | null
  setInFlightSyncStatusPromise: (
    promise: Promise<IpcResult<SyncMirrorStatusResult> | null> | null
  ) => void
  getActiveAgentBatchMeta: () => ActiveAgentBatchMeta | null
  startActiveAgentBatch: (meta: Omit<ActiveAgentBatchMeta, 'seq'>) => ActiveAgentBatchMeta
  clearActiveAgentBatchIfSeq: (seq: number) => void
  cancelActiveAgentBatch: (invokeIpcCancel?: boolean) => void
  suppressActiveAgentStream: () => void
  isIgnoredAgentRunId: (runId: string) => boolean
}

export async function runApi<T>(
  ctx: Pick<StoreSliceContext, 'apiProvider' | 'get' | 'seqs' | 'beginBusyFlag' | 'runEpochGuarded'>,
  options: RunApiOptions<T>
): Promise<IpcResult<T> | null> {
  const api = ctx.apiProvider()
  if (!api || typeof api[options.method] !== 'function' || isSecurityBlocked(ctx.get().security)) {
    return null
  }
  const seq = options.seqKey ? ctx.seqs.next(options.seqKey) : null
  const endBusy = options.busyFlag ? ctx.beginBusyFlag(options.busyFlag) : null
  try {
    const res = await ctx.runEpochGuarded(options.invoke, (data) => {
      if (options.seqKey && seq !== null && ctx.seqs.current(options.seqKey) !== seq) {
        return
      }
      options.onSuccess?.(data)
    })
    if (
      options.seqKey &&
      options.returnNullOnStaleSeq &&
      seq !== null &&
      ctx.seqs.current(options.seqKey) !== seq
    ) {
      return null
    }
    return res
  } finally {
    endBusy?.()
  }
}

export function createStoreContext(
  set: StoreSet,
  get: StoreGet,
  apiProvider: () => FolioApi | undefined
): StoreSliceContext {
  const seqs = createRequestSeqTracker()
  let localPurgeSeq = 0
  let lockPurgeSeq = 0
  let lifecycleTransitionSeq = 0
  let inFlightSyncStatusPromise: Promise<IpcResult<SyncMirrorStatusResult> | null> | null = null
  const busySeqByFlag = new Map<AsyncBusyFlagKey, number>()
  let activeAgentBatchSeq = 0
  let activeAgentBatchMeta: ActiveAgentBatchMeta | null = null
  const ignoredAgentRunIds = new Set<string>()

  const suppressActiveAgentStream = (): void => {
    const currentRunId = get().agentStreamState.activeRunId
    if (currentRunId) {
      ignoredAgentRunIds.add(currentRunId)
      if (ignoredAgentRunIds.size > 32) {
        const oldest = ignoredAgentRunIds.values().next().value
        if (oldest !== undefined) ignoredAgentRunIds.delete(oldest)
      }
    }
    set({ agentStreamState: { ...EMPTY_AGENT_STREAM_STATE } })
  }

  const isIgnoredAgentRunId = (runId: string): boolean => ignoredAgentRunIds.has(runId)

  const cancelActiveAgentBatch = (invokeIpcCancel = false): void => {
    const state = get()
    const hasBatch = Boolean(activeAgentBatchMeta)
    if (activeAgentBatchMeta) {
      activeAgentBatchMeta.cancelled = true
    }
    const hasSingleRun =
      state.runningLocalAgent ||
      state.askingSymbolFollowUp ||
      (state.agentStreamState.phase !== null &&
        state.agentStreamState.phase !== 'completed' &&
        state.agentStreamState.phase !== 'error')
    suppressActiveAgentStream()
    if (invokeIpcCancel && (hasBatch || hasSingleRun)) {
      const api = apiProvider()
      if (api && typeof api.cancelLocalAgentRun === 'function' && !isSecurityBlocked(state.security)) {
        void api.cancelLocalAgentRun().catch(() => undefined)
      }
    }
  }

  const t = (key: string, params?: Record<string, unknown>): string => {
    const resolvedKey = key.includes(':') ? key : `shell:${key}`
    return tRenderer(get().localeState.resolvedLocale, resolvedKey, params)
  }

  const applyLocale = (localeState: LocaleState): boolean => {
    const changed = get().localeState.resolvedLocale !== localeState.resolvedLocale
    // These results contain sentences formatted in the main process. Their views
    // request fresh results on mount or language change, including after navigation.
    if (changed) {
      seqs.bump('income')
      seqs.bump('shareCard')
      seqs.bump('strategies')
      seqs.bump('strategyCalibration')
      seqs.bump('breadthSectors')
      seqs.bump('screeningFunnel')
      seqs.bump('annualAttribution')
      seqs.bump('customStrategyBacktest')
      seqs.bump('globalMarketTrends')
      set({
        localeState,
        toasts: [],
        riskExposure: null,
        waterfallAndHealth: null,
        fourBuckets: null,
        incomeCalendar: null,
        loadingIncomeCalendar: false,
        shareCardPayload: null,
        loadingShareCard: false,
        instrumentStrategies: null,
        strategyCalibration: null,
        marketBreadthSectors: null,
        globalMarketTrends: null,
        loadingGlobalMarketTrends: false,
        screeningFunnelResult: null,
        annualAttributionReport: null,
        annualAttributionError: null,
        loadingAnnualAttribution: false,
        customStrategyBacktest: null,
        customStrategyBacktestError: null,
        runningCustomStrategyBacktest: false
      })
    } else {
      set({ localeState })
    }
    void setRendererLocale(localeState.resolvedLocale)
    return changed
  }

  const syncClientContext = (profile: ProfileId, generation: number): void => {
    const api = apiProvider()
    if (api && typeof api.setClientContext === 'function') {
      api.setClientContext({ expectedProfile: profile, expectedGeneration: generation })
    }
  }

  const resetAllBusyFlagTrackers = (): void => {
    busySeqByFlag.clear()
    inFlightSyncStatusPromise = null
    seqs.resetAll()
  }

  const beginBusyFlag = (flag: AsyncBusyFlagKey): (() => void) => {
    const startPurge = localPurgeSeq
    const nextSeq = (busySeqByFlag.get(flag) ?? 0) + 1
    busySeqByFlag.set(flag, nextSeq)
    set({ [flag]: true } as Partial<AppStoreState>)
    return () => {
      if (localPurgeSeq !== startPurge || isSecurityBlocked(get().security)) {
        if (isSecurityBlocked(get().security) && get()[flag] === true) {
          set({ [flag]: false } as Partial<AppStoreState>)
        }
        return
      }
      if (busySeqByFlag.get(flag) === nextSeq) {
        set({ [flag]: false } as Partial<AppStoreState>)
      }
    }
  }

  const purgeSensitiveForLock = (nextStatus: SecurityStatus): void => {
    localPurgeSeq += 1
    lockPurgeSeq += 1
    cancelActiveAgentBatch(false)
    resetAllBusyFlagTrackers()
    set((state) => ({
      ...EMPTY_SENSITIVE_SLICE,
      ...RESET_ASYNC_BUSY_FLAGS,
      security: {
        ...nextStatus,
        isLocked: nextStatus.isLocked || nextStatus.lockConfigState === 'lock_config_corrupted',
        sessionEpoch: Math.max(state.security.sessionEpoch, nextStatus.sessionEpoch)
      },
      activeModal: null,
      modalPayload: null,
      aiDrawerOpen: false,
      toasts: []
    }))
  }

  /**
   * Idempotent handler for `{ ok: false, error: 'LOCKED' }` IPC responses.
   * - Ignores stale `LOCKED` errors from an older superseded sessionEpoch.
   * - Purges all sensitive memory (including `settings`) and marks `isLocked = true`
   *   WITHOUT fabricating a local `sessionEpoch + 1` increment.
   */
  const handleLockedIpcError = (startEpoch: number): void => {
    const latest = get().security
    if (latest.sessionEpoch > startEpoch) {
      return
    }
    purgeSensitiveForLock({
      ...latest,
      isLocked: true,
      sessionEpoch: latest.sessionEpoch
    })
  }

  const applyBootstrapGuarded = (
    data: BootstrapState,
    startEpoch?: number,
    startPurgeSeq?: number
  ): boolean => {
    const currentState = get()
    const currentSec = currentState.security

    // Reject stale response if a lock occurred mid-flight and incoming status is not strictly newer
    if (
      typeof startPurgeSeq === 'number' &&
      localPurgeSeq !== startPurgeSeq &&
      isSecurityBlocked(currentSec) &&
      data.security.sessionEpoch <= currentSec.sessionEpoch
    ) {
      return false
    }
    if (
      typeof startEpoch === 'number' &&
      currentSec.sessionEpoch !== startEpoch &&
      isSecurityBlocked(currentSec) &&
      data.security.sessionEpoch <= currentSec.sessionEpoch
    ) {
      return false
    }

    const incomingGen = data.ledgerGeneration ?? data.dbHealth.ledgerGeneration
    if (typeof incomingGen === 'number' && incomingGen < currentState.ledgerGeneration) {
      return false
    }

    const acceptedSec = acceptMonotonicSecurity(currentSec, data.security)
    if (!acceptedSec) {
      return false
    }

    const locked = isSecurityBlocked(acceptedSec)
    const nextGen = typeof incomingGen === 'number' ? incomingGen : currentState.ledgerGeneration
    const generationAdvanced = nextGen > currentState.ledgerGeneration
    if (generationAdvanced || locked) {
      localPurgeSeq += 1
      resetAllBusyFlagTrackers()
    }

    const settings = locked ? null : data.settings
    const explicitTheme = loadStoredExplicitThemeMode()
    set((state) => {
      const incomingTheme = settings?.theme
      const nextThemeMode =
        incomingTheme === 'light' || incomingTheme === 'dark'
          ? incomingTheme
          : incomingTheme === 'system'
            ? (explicitTheme ?? state.themeMode)
            : state.themeMode
      return {
        ...(locked || generationAdvanced
          ? { ...EMPTY_SENSITIVE_SLICE, ...RESET_ASYNC_BUSY_FLAGS }
          : {}),
        bootstrapped: true,
        bootstrapping: false,
        appVersion: data.appVersion,
        activeProfile: data.activeProfile,
        ledgerGeneration: nextGen,
        dbHealth: data.dbHealth,
        security: acceptedSec,
        settings,
        dataSources: data.dataSources,
        displayCurrency: settings?.displayCurrency ?? state.displayCurrency,
        themeMode: nextThemeMode,
        colorConvention: settings?.colorConvention ?? state.colorConvention,
        ...(locked || generationAdvanced
          ? {
              activeModal: null,
              modalPayload: null,
              aiDrawerOpen: false,
              groupScopeKey: ALL_GROUP_SCOPE_KEY
            }
          : {}),
        ...(locked ? { toasts: [] } : {})
      }
    })
    syncClientContext(data.activeProfile, nextGen)
    return !locked
  }

  const runEpochGuarded: AppStoreActions['runEpochGuarded'] = async (invoke, onSuccess) => {
    const api = apiProvider()
    if (!api) return null

    const startState = get()
    if (isSecurityBlocked(startState.security)) {
      return null
    }

    const startEpoch = startState.security.sessionEpoch
    const startGen = startState.ledgerGeneration
    const startPurge = localPurgeSeq
    syncClientContext(startState.activeProfile, startGen)

    let result: IpcResult<unknown>
    try {
      result = await invoke(api)
    } catch {
      return null
    }

    if (!result.ok && result.error === 'LOCKED') {
      handleLockedIpcError(startEpoch)
      return result as IpcResult<never>
    }

    // Re-verify lock, Main Process epoch, local purge seq, AND ledgerGeneration strictly before committing
    const afterState = get()
    if (
      isSecurityBlocked(afterState.security) ||
      afterState.security.sessionEpoch !== startEpoch ||
      afterState.ledgerGeneration !== startGen ||
      localPurgeSeq !== startPurge
    ) {
      return null
    }

    if (result.ok) {
      if (typeof result.epoch === 'number' && result.epoch !== startEpoch) {
        return null
      }
      onSuccess(result.data as never)
    }

    return result as IpcResult<never>
  }

  const ctx: StoreSliceContext = {
    set,
    get,
    apiProvider,
    seqs,
    t,
    applyLocale,
    syncClientContext,
    resetAllBusyFlagTrackers,
    beginBusyFlag,
    purgeSensitiveForLock,
    handleLockedIpcError,
    applyBootstrapGuarded,
    runEpochGuarded,
    runApi: <T>(options: RunApiOptions<T>) => runApi(ctx, options),
    getLocalPurgeSeq: () => localPurgeSeq,
    bumpLocalPurgeSeq: () => {
      localPurgeSeq += 1
      return localPurgeSeq
    },
    getLockPurgeSeq: () => lockPurgeSeq,
    nextLifecycleTransitionSeq: () => {
      lifecycleTransitionSeq += 1
      return lifecycleTransitionSeq
    },
    getLifecycleTransitionSeq: () => lifecycleTransitionSeq,
    getInFlightSyncStatusPromise: () => inFlightSyncStatusPromise,
    setInFlightSyncStatusPromise: (promise) => {
      inFlightSyncStatusPromise = promise
    },
    getActiveAgentBatchMeta: () => activeAgentBatchMeta,
    startActiveAgentBatch: (meta) => {
      const seq = ++activeAgentBatchSeq
      activeAgentBatchMeta = { ...meta, seq }
      return activeAgentBatchMeta
    },
    clearActiveAgentBatchIfSeq: (seq) => {
      if (activeAgentBatchMeta?.seq === seq) {
        activeAgentBatchMeta = null
      }
    },
    cancelActiveAgentBatch,
    suppressActiveAgentStream,
    isIgnoredAgentRunId
  }

  return ctx
}
