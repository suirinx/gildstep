import type { LocalePreference, LocaleState } from '../i18n/types'
import type {
  AccountRecord,
  AccountTrackingMode,
  AgentGuardrailConsistency,
  AgentPrivacyMode,
  AgentProviderId,
  AgentRunTelemetry,
  AgentStreamEvent,
  AgentStreamEventKind,
  AgentStreamEventPhase,
  AgentTargetMode,
  AgentTrajectoryEvalSuiteResult,
  AgentTrajectoryScenarioResult,
  AlertEventRecord,
  AlertRuleRecord,
  AnalysisContextPack,
  AnnualAttributionPeriod,
  AnnualAttributionReport,
  AppSettings,
  AppUpdateDownloadState,
  AppUpdateInstallResult,
  AppUpdateSettings,
  AppUpdateStateSnapshot,
  AppUpdateStatus,
  ApplyStockSplitInput,
  ApplyStockSplitResponse,
  AssetClass,
  AssetRecord,
  AssetReviewDrawerData,
  AssetTaxonomyAssignmentRecord,
  AutoExecutionStateSnapshot,
  AutoOrderRuleRecord,
  BackupDrillSourceKind,
  BackupFileEntry,
  BackupSandboxDrillResult,
  BatchOhlcvSyncInput,
  BatchOhlcvSyncResult,
  BenchmarkComparisonResult,
  BenchmarkDefinitionRecord,
  BenchmarkKind,
  BenchmarkPulseItem,
  BindableAgentProviderId,
  BindClaudeCliResult,
  BindLocalAgentCliInput,
  BindLocalAgentCliResult,
  BootstrapState,
  BrokerNormalizedOptionPosition,
  BrokerOptionPutCall,
  BrokerOptionSide,
  BrokerOptionStrategyHint,
  BrokerParsedCashBalance,
  BrokerParsedPosition,
  BrokerParsedTransaction,
  BrokerReconciliationCashDiff,
  BrokerReconciliationPositionDiff,
  BrokerReconciliationTxItem,
  BrokerSyncCommitInput,
  BrokerSyncCommitResult,
  BrokerSyncConnectionStatus,
  BrokerSyncPreviewResult,
  BrokerSyncProviderId,
  BrokerSyncStatusSnapshot,
  BrokerWatcherStatusSnapshot,
  BrokerLiveAuditRecord,
  BrokerLiveConfigSnapshot,
  BrokerLiveExecutionReceipt,
  BrokerLiveQuote,
  BrokerLiveSnapshot,
  BrokerOptionChainSnapshot,
  BrokerOrderIntentInput,
  BrokerOrderWhatIfPreview,
  BrokerPendingTradeApproval,
  BrokerPriceHistoryBar,
  BrokerPriceHistoryInterval,
  BrokerPriceHistoryResponse,
  BrokerReadableFeedSnapshot,
  BrokerReadableScopesConfig,
  FetchBrokerReadableFeedInput,
  GetBrokerLiveQuotesInput,
  GetBrokerLiveSnapshotInput,
  GetBrokerOptionChainInput,
  GetBrokerPriceHistoryInput,
  UpdateBrokerReadOnlyLockInput,
  UpdateBrokerReadableScopesInput,
  IbkrGatewayTestResult,
  IbkrGatewayTickleResult,
  ListBrokerLiveAuditInput,
  PendingIbkrReplyChallenge,
  RequestLiveTradeApprovalInput,
  RequestLiveTradeApprovalResult,
  ResolveIbkrOrderReplyInput,
  ResolveLiveTradeApprovalInput,
  UpdateIbkrGatewayConfigInput,
  BuyAndHoldComparisonResult,
  CandlestickPatternEvidence,
  CandlestickPatternId,
  CapitalFlowSnapshot,
  CapitalFlowStatus,
  CashAccountBalance,
  CashMetricsSummary,
  CatalystOverallTone,
  CatalystSentimentSummary,
  ChipDistributionResult,
  ComputedPosition,
  CreateBlendBenchmarkInput,
  CreateImportRuleInput,
  CreateIncomeAnnouncementInput,
  CreateTaxonomyDimensionInput,
  CreateTaxonomyNodeInput,
  CreateWatchlistItemInput,
  CrossAssetContextInput,
  CrossAssetContextResult,
  CrossAssetFactorDirection,
  CrossAssetFactorId,
  CrossAssetFactorSignal,
  CrossAssetMacroRegime,
  CrossAssetMetricInput,
  CsvColumnMapping,
  CsvCommitImportInput,
  CsvImportCommitInput,
  CsvImportPreviewResult,
  CsvRowOverride,
  CurrencyCode,
  CutoffWindow,
  CustomStrategyBacktestEquityPoint,
  CustomStrategyBacktestExecutionMode,
  CustomStrategyBacktestExitReason,
  CustomStrategyBacktestInput,
  CustomStrategyBacktestResult,
  CustomStrategyBacktestSummary,
  CustomStrategyBacktestTrade,
  CustomStrategyDefinition,
  CustomStrategyEvaluation,
  CustomStrategyListResult,
  CustomStrategyMetric,
  CustomStrategyOperator,
  CustomStrategyOverfitRisk,
  CustomStrategyRule,
  CustomStrategyWalkForwardReport,
  CustomStrategyWalkForwardSegment,
  DataCapabilityOverview,
  DbHealthChangedEvent,
  DbHealthStatus,
  DeclarativeStrategyEvaluation,
  DeclarativeStrategyId,
  DecisionSignalAction,
  DecisionSignalRecord,
  DecisionSignalStatsResult,
  DecisionSignalStatus,
  DeleteCustomStrategyResult,
  DetectedAgentProvider,
  DisplayCurrencyCode,
  DividendTaxPreset,
  EmergencyKitExportInput,
  EmergencyKitExportResult,
  EtfRotationRequest,
  EtfRotationResult,
  EvaluateAutoRulesInput,
  EvaluateAutoRulesResult,
  ExecutionOrderRecord,
  ExportCustomStrategiesInput,
  ExportCustomStrategiesResult,
  FirstradeDropFolderEvent,
  FirstradeDropFolderExt,
  FirstradeWatcherStatus,
  FourBucketLiquidityResult,
  FundDisclosureRecord,
  FundamentalsSnapshotRecord,
  FxRateRecord,
  GetGlobalMarketTrendsInput,
  GetSymbolCatalystsInput,
  GithubUpdateCheckResult,
  GlobalMarketIndexTrendItem,
  GlobalMarketIndexTrendPoint,
  GlobalMarketTrendsSnapshot,
  HeatmapAndRiskResult,
  HoldingContributionResult,
  ImportBenchmarkPointsInput,
  ImportCustomStrategiesInput,
  ImportCustomStrategiesResult,
  ImportFundDisclosureInput,
  ImportPresetId,
  ImportRuleRecord,
  IncomeAnnouncementRecord,
  IncomeCalendarResult,
  InstrumentDataQualityCard,
  InstrumentDossierData,
  InstrumentDossierRequest,
  InstrumentIdentity,
  InstrumentRecord,
  InstrumentStrategiesAndPatternsResult,
  InstrumentType,
  IntelFeedSourceRecord,
  IntelItemRecord,
  IntelRegion,
  KolHoldingItem,
  KolPortfolioRecord,
  KolSimulationInput,
  KolSimulationResult,
  LedgerEventRecord,
  LedgerEventWithEntries,
  LocalAgentConfigRecord,
  LookthroughResult,
  MacroRiskIndicatorsSnapshot,
  Market,
  MarketBreadthAndSectorsSnapshot,
  MarketCacheStatus,
  MarketDataQualityStatus,
  MarketDataQualitySummary,
  MarketNewsflashItem,
  MarketNewsflashResponse,
  MarketNewsflashScope,
  MarketNewsflashSourceId,
  MarketRegimeSnapshot,
  MarketStructureBreadthStats,
  McpActionAuditRecord,
  McpApprovalStatus,
  McpPendingApprovalRecord,
  McpSettingsRecord,
  McpStatusSnapshot,
  MergedDeclarativeStrategyDefinition,
  MultiLensAction,
  MultiLensArbitrationInput,
  MultiLensBearPerspective,
  MultiLensBullPerspective,
  MultiLensDisagreementLevel,
  MultiLensDisagreementPoint,
  MultiLensRiskOverride,
  MultiLensRiskOverrideRuleId,
  MultiLensRiskOverrideSeverity,
  MultiLensRiskPerspective,
  MultiLensStance,
  MultiLensSynthesis,
  ObligationInstanceRecord,
  OcrEngineMode,
  OcrParseResult,
  OcrSettingsRecord,
  OcrWatchlistBatchImportRequest,
  OcrWatchlistBatchImportResult,
  OhlcvAdjustmentMode,
  OhlcvWithIndicatorsResult,
  PendingFundSubscriptionItem,
  PickCustomAgentCliResult,
  PickEncryptedBackupFileResult,
  PlaceExecutionOrderInput,
  PortfolioGroupRecord,
  PortfolioRiskExposureResult,
  PortfolioSnapshotRecord,
  PortfolioSummary,
  PreTradeImpactRequest,
  PreTradeImpactResult,
  PrewarmFunnelUniverseInput,
  PrewarmFunnelUniverseResult,
  PriceObservationRecord,
  ProfileId,
  ProxyConfig,
  QuantBacktestRequest,
  QuantBacktestResult,
  QuantScreenerRequest,
  QuantScreenerResult,
  QuickCheckinCommitInput,
  QuickCheckinCommitResult,
  QuickCheckinDraft,
  QuoteCacheRecord,
  QuoteRefreshResult,
  RebalanceFundingSource,
  RebalancePlanResult,
  RebalanceStrategy,
  RebalanceTargetLevel,
  RebalanceTargetRecord,
  ReconciliationLockRecord,
  ReconciliationStatusResult,
  RecordTaxAdjustmentInput,
  RecurringObligationRecord,
  RepaymentPaymentRecord,
  ResearchArtifactRecord,
  ResearchMemoryRecord,
  ResearchSessionDetail,
  ResearchSessionMessageRecord,
  ResearchSessionRecord,
  ResolvedInstrumentMatch,
  RunCustomStrategyBacktestInput,
  RunCustomStrategyBacktestRequest,
  SankeyAndXrayResult,
  SchwabOAuthCallbackEvent,
  SchwabOAuthCallbackListenerStatus,
  SchwabOAuthListenerMode,
  ScreeningFunnelCandidate,
  ScreeningFunnelRequest,
  ScreeningFunnelResult,
  ScreeningFunnelTier,
  SectorBoardRankingItem,
  SecurityStatus,
  SetAssetTaxonomyAssignmentsInput,
  SetFirstradeWatcherInput,
  SetReconciliationLockInput,
  ShareCardRequestInput,
  ShareCardWhitelistPayload,
  ShortTermSentimentSnapshot,
  SignalReassessmentItem,
  StartSchwabOAuthCallbackListenerInput,
  StartSchwabOAuthCallbackListenerResult,
  StrategyCalibrationAndReassessmentResult,
  StrategyCredibilityBucket,
  StrategyCredibilitySummary,
  StrategyDefinitionSource,
  StrategyLensId,
  StressAndCorrelationBundle,
  StressScenarioId,
  StressShockConfig,
  SymbolCatalystCategory,
  SymbolCatalystItem,
  SymbolCatalystResponse,
  SymbolCatalystSentimentHint,
  SymbolCatalystStatus,
  SymbolFollowUpRequest,
  SymbolFollowUpResult,
  SyncMirrorMode,
  SyncMirrorSettingsRecord,
  SyncMirrorStatusResult,
  SyncPullResult,
  SyncPushResult,
  SystemDoctorReport,
  TaxonomyBreakdownResult,
  TaxonomyDimensionRecord,
  TaxonomyNodeRecord,
  TaxonomyOverviewResult,
  TaxonomyRebalanceInput,
  TaxonomyRebalanceResult,
  TradeJournalRecord,
  TradingBehaviorReviewRequest,
  TradingBehaviorReviewResult,
  TrayActionType,
  TwrSeriesResult,
  UpdateBrokerSyncConfigInput,
  UpdateImportRuleInput,
  UpdateExecutionConfigInput,
  UpdateLocalAgentConfigInput,
  UpdateMcpSettingsInput,
  UpdateOcrSettingsInput,
  UpdateSyncMirrorSettingsInput,
  UpdateWatchlistItemInput,
  UpsertAutoOrderRuleInput,
  UsSectorPresetId,
  ViewScope,
  WalkForwardSplitSummary,
  WatchlistItemRecord,
  WatchlistNextActionItem,
  WaterfallAndHealthBundle,
  AfterTaxIncomeForecastResult,
  AppendCopilotMessageInput,
  BatchTagActivitiesInput,
  BatchTagActivitiesResult,
  ContributionLimitRecord,
  CopilotMessageRecord,
  CopilotThreadRecord,
  CreateCopilotThreadInput,
  DividendTaxRuleRecord,
  EditLedgerActivityInput,
  EditLedgerActivityResult,
  ExecuteNlDraftActionsInput,
  ExecuteNlDraftActionsResult,
  ExecuteSipPlanInput,
  ExecuteSipPlanResult,
  FeesDragSummaryResult,
  GetReturnCalendarInput,
  ListLedgerActivitiesInput,
  ListLedgerActivitiesResult,
  McpDomainPermissions,
  OllamaModelInfo,
  OllamaModelsListResult,
  ParseNlActionsInput,
  ParseNlActionsResult,
  ParsedNlActionDraft,
  PortfolioXrayResult,
  RedactedWebhookBriefInput,
  RedactedWebhookConfigRecord,
  RedactedWebhookProvider,
  RedactedWebhookSendResult,
  ResearchDebateRound,
  ResearchInvalidationTrigger,
  ReturnCalendarDayItem,
  ReturnCalendarExtremeDay,
  ReturnCalendarMonthItem,
  ReturnCalendarMonthSummary,
  ReturnCalendarResult,
  ReturnCalendarYearSummary,
  ReverseLedgerActivityInput,
  SanitizedRedactedWebhookPayload,
  SipPlanRecord,
  SymbolThesisDriftPoint,
  SymbolThesisDriftResult,
  UpdateRedactedWebhookConfigInput,
  UpsertContributionLimitInput,
  UpsertDividendTaxRuleInput,
  UpsertSipPlanInput,
  UpsertWealthGoalInput,
  WealthCorrelationMatrixResult,
  WealthGoalProgress,
  WealthGoalRecord,
  CommitMobileDraftInboxInput,
  CommitMobileDraftInboxResult,
  CustomCsvMappingProfile,
  DeleteCustomCsvMappingInput,
  DismissHealthIssueInput,
  DismissMobileDraftInboxInput,
  DismissMobileDraftInboxResult,
  GetHoldingsAsOfDateInput,
  HealthCenterSummary,
  LanSyncDraftReceivedEvent,
  LanSyncStartInput,
  LanSyncStatus,
  LinkTransferPairsInput,
  LinkTransferPairsResult,
  MobileDraftInboxScanResult,
  MobilePairingPayloadResult,
  MobileProjectionPublishResult,
  PortableDataBundleExportInput,
  PortableDataBundleExportResult,
  PublishMobileProjectionInput,
  RestoreHealthIssueInput,
  SaveCustomCsvMappingInput,
  ScanMobileDraftInboxInput,
  ScanUnmatchedTransfersInput,
  ScanUnmatchedTransfersResult,
  SqliteMaintenanceResult,
  TimeMachineHoldingsResult,
  AgentAnalyzeDisclosureInput,
  AgentAnalyzeDisclosureResult,
  AgentCoachRebalancePlanInput,
  AgentCoachRebalancePlanResult,
  AgentDiagnoseDataHealthInput,
  AgentDiagnoseDataHealthResult,
  AgentFeatureEnhancementConfig,
  AgentGenerateCustomStrategyDslInput,
  AgentGenerateCustomStrategyDslResult,
  AgentGenerateTop50EarningsBriefInput,
  AgentGenerateTop50EarningsBriefResult,
  AgentParseBookkeepingFallbackInput,
  AgentParseBookkeepingFallbackResult,
  AgentSummarizeFlashNews48hInput,
  AgentSummarizeFlashNews48hResult,
  PriceUnit,
  UpdateAgentFeatureConfigInput,
  AgentAutonomyMode,
  AgentTakeoverState,
  AgentUiCommand,
  AgentUndoActionResult,
  AgentUndoEntry,
  ApplySafeRepairInput,
  ApplySafeRepairResult,
  BeginnerPortfolioBrief,
  ContradictionAuditReport,
  ContradictionRuleCode,
  LedgerMutatedEvent,
  RendererUiStateSnapshot,
  RuntimeHealthEvent,
  RuntimeHealthEventKind,
  RuntimeHealthFeedResult,
  RuntimeHealthSeverity
} from './domain'

// ---------------------------------------------------------------------------
// Unified IPC Result & Error Codes
// ---------------------------------------------------------------------------

export type IpcErrorCode =
  | 'BROKER_IMPORT_CHANNEL_LOCKED'
  | 'BROKER_IMPORT_OWNER_LOCKED'
  | 'BROKER_IMPORT_FORMAT_MISMATCH'
  | 'BROKER_ACCOUNT_CONFLICT_LOCKED'
  | 'BROKER_BATCH_CONFLICT'
  | 'BROKER_CONFLICT_KEEP_BOTH_FORBIDDEN'
  | 'LOCKED'
  | 'UNAUTHORIZED_SENDER'
  | 'DB_READONLY_CORRUPTED'
  | 'DB_FILE_LOCKED'
  | 'DB_SCHEMA_TOO_NEW'
  | 'DB_ENGINE_UNAVAILABLE'
  | 'WRITE_GATE_DRAINING'
  | 'VALIDATION_ERROR'
  | 'OVERSELL_ERROR'
  | 'OVERPAYMENT_ERROR'
  | 'PROFILE_MISMATCH'
  | 'DEMO_DISABLED'
  | 'DEMO_MODE_SYNC_BLOCKED'
  | 'DEMO_MODE_BROKER_BLOCKED'
  | 'OVERWRITE_CONFIRMATION_REQUIRED'
  | 'STALE_GENERATION'
  | 'INVALID_PREVIEW_TOKEN'
  | 'INVALID_FILE_HANDLE'
  | 'DUPLICATE_IDEMPOTENCY_KEY'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'SYNC_SNAPSHOT_CHANGED'
  | 'SYNC_IN_PROGRESS'
  | 'INVALID_PIN'
  | 'PIN_RATE_LIMITED'
  | 'LOCK_CONFIG_CORRUPTED'
  | 'INVALID_PASSPHRASE'
  | 'CORRUPTED_BACKUP'
  | 'MISSING_HISTORICAL_FX'
  | 'UNSUPPORTED_ASSET'
  | 'PROXY_UNREACHABLE'
  | 'AGENT_CLI_UNAVAILABLE'
  | 'AGENT_EXECUTION_FAILED'
  | 'AGENT_OUTPUT_INVALID'
  | 'AGENT_RUN_IN_PROGRESS'
  | 'AGENT_TAKEOVER_PAUSED'
  | 'IO_ERROR'
  | 'CANCELLED'
  | 'INTERNAL_ERROR'

export type IpcResult<T> =
  | { ok: true; data: T; epoch?: number }
  | { ok: false; error: IpcErrorCode; message: string; details?: unknown }

/**
 * Caller-observed profile & ledger generation context attached as the optional 2nd IPC argument
 * so Main Process rejects stale-UI mutations BEFORE execution (Hardening:).
 */
export interface IpcClientContext {
  expectedProfile?: ProfileId
  expectedGeneration?: number
}

// ---------------------------------------------------------------------------
// Canonical IPC Channel Names (Single Source of Truth for Main & Preload)
// ---------------------------------------------------------------------------

export const IPC_CHANNELS = {
  // App & Profiles
  APP_PING: 'app:ping',
  APP_GET_LOCALE: 'app:getLocale',
  APP_SET_LOCALE: 'app:setLocale',
  APP_GET_BOOTSTRAP: 'app:getBootstrapState',
  APP_GET_SETTINGS: 'app:getSettings',
  APP_UPDATE_SETTINGS: 'app:updateSettings',
  APP_SWITCH_PROFILE: 'app:switchProfile',
  APP_RESET_DEMO: 'app:resetDemoProfile',

  // Security & Device Lock
  SECURITY_GET_STATUS: 'security:getStatus',
  SECURITY_SETUP_PIN: 'security:setupPin',
  SECURITY_VERIFY_PIN: 'security:verifyPin',
  SECURITY_CHANGE_PIN: 'security:changePin',
  SECURITY_DISABLE_PIN: 'security:disablePin',
  SECURITY_LOCK: 'security:lock',
  SECURITY_SET_PRIVACY_BLUR: 'security:setPrivacyBlur',
  SECURITY_RESET_CORRUPTED_LOCK: 'security:resetCorruptedLockConfig',

  // Portfolio, Groups, Accounts, Assets, Snapshots
  PORTFOLIO_GET_OVERVIEW: 'portfolio:getOverview',
  PORTFOLIO_LIST_GROUPS: 'portfolio:listGroups',
  PORTFOLIO_UPSERT_GROUP: 'portfolio:upsertGroup',
  PORTFOLIO_DELETE_GROUP: 'portfolio:deleteGroup',
  PORTFOLIO_LIST_ACCOUNTS: 'portfolio:listAccounts',
  PORTFOLIO_UPSERT_ACCOUNT: 'portfolio:upsertAccount',
  PORTFOLIO_ARCHIVE_ACCOUNT: 'portfolio:archiveAccount',
  PORTFOLIO_LIST_ASSETS: 'portfolio:listAssets',
  PORTFOLIO_UPSERT_ASSET: 'portfolio:upsertAsset',
  PORTFOLIO_ARCHIVE_ASSET: 'portfolio:archiveAsset',
  PORTFOLIO_LIST_POSITIONS: 'portfolio:listPositions',
  PORTFOLIO_LIST_CASH_BALANCES: 'portfolio:listCashBalances',
  PORTFOLIO_CREATE_SNAPSHOT: 'portfolio:createSnapshot',
  PORTFOLIO_GET_TWR_SERIES: 'portfolio:getTwrSeries',

  // Unified Economic Event Ledger
  LEDGER_LIST_EVENTS: 'ledger:listEvents',
  LEDGER_LIST_PENDING_FUNDS: 'ledger:listPendingFunds',
  LEDGER_RECORD_TRADE: 'ledger:recordTrade',
  LEDGER_RECORD_CALIBRATION: 'ledger:recordCalibration',
  LEDGER_RECORD_CASH_CHECKPOINT: 'ledger:recordCashCheckpoint',
  LEDGER_CONFIRM_PENDING_FUND: 'ledger:confirmPendingFund',
  LEDGER_REVERSE_EVENT: 'ledger:reverseEvent',

  // Obligations (Recurring Cash Reserve & Repayments)
  OBLIGATIONS_LIST_RECURRING: 'obligations:listRecurring',
  OBLIGATIONS_UPSERT_RECURRING: 'obligations:upsertRecurring',
  OBLIGATIONS_LIST_INSTANCES: 'obligations:listObligationInstances',
  OBLIGATIONS_UPDATE_INSTANCE: 'obligations:updateObligationInstance',
  OBLIGATIONS_LIST_PAYMENTS: 'obligations:listPayments',
  OBLIGATIONS_RECORD_REPAYMENT: 'obligations:recordRepayment',
  OBLIGATIONS_REVERSE_REPAYMENT: 'obligations:reverseRepayment',
  OBLIGATIONS_GET_CASH_METRICS: 'obligations:getCashMetrics',

  // Rebalance Lab
  REBALANCE_GET_TARGET: 'rebalance:getTarget',
  REBALANCE_SAVE_TARGET: 'rebalance:saveTarget',
  REBALANCE_SIMULATE_PLAN: 'rebalance:simulatePlan',

  // Quotes & FX
  QUOTES_REFRESH_NOW: 'quotes:refreshNow',
  QUOTES_LIST: 'quotes:listQuotes',
  QUOTES_SET_MANUAL_OVERRIDE: 'quotes:setManualOverride',
  QUOTES_CLEAR_MANUAL_OVERRIDE: 'quotes:clearManualOverride',
  QUOTES_LIST_FX: 'quotes:listFxRates',
  QUOTES_SET_MANUAL_FX_OVERRIDE: 'quotes:setManualFxOverride',
  QUOTES_TEST_PROXY: 'quotes:testProxy',

  // Trade Journals
  JOURNAL_LIST: 'journal:listJournals',
  JOURNAL_UPSERT: 'journal:upsertJournal',

  // Alerts
  ALERTS_LIST_RULES: 'alerts:listRules',
  ALERTS_UPSERT_RULE: 'alerts:upsertRule',
  ALERTS_DELETE_RULE: 'alerts:deleteRule',
  ALERTS_LIST_EVENTS: 'alerts:listEvents',
  ALERTS_ACK_EVENT: 'alerts:acknowledgeEvent',
  ALERTS_EVALUATE_NOW: 'alerts:evaluateNow',

  // Backups, DB Health & Reports
  BACKUP_LIST: 'backup:listBackups',
  BACKUP_CREATE_AUTO: 'backup:createAutoSnapshot',
  BACKUP_EXPORT_ENCRYPTED: 'backup:exportEncrypted',
  BACKUP_RESTORE_FROM_FILE: 'backup:restoreFromFile',
  BACKUP_GET_DB_HEALTH: 'backup:getDbHealth',
  BACKUP_RETRY_OPEN: 'backup:retryOpenDatabase',
  BACKUP_EXPORT_MONTHLY_REPORT: 'backup:exportMonthlyReport',

  // CSV Import, Paste, Presets & Export
  CSV_PICK_AND_PREVIEW: 'csv:pickAndPreview',
  CSV_PREVIEW_PASTE: 'csv:previewPaste',
  CSV_REVALIDATE_PREVIEW: 'csv:revalidatePreview',
  CSV_COMMIT_IMPORT: 'csv:commitImport',
  CSV_EXPORT_LEDGER: 'csv:exportLedgerCsv',

  // Import Rules
  IMPORT_RULES_LIST: 'importRules:list',
  IMPORT_RULES_CREATE: 'importRules:create',
  IMPORT_RULES_UPDATE: 'importRules:update',
  IMPORT_RULES_DELETE: 'importRules:delete',

  // Quick Monthly Check-in (月底 3 分钟快速盘点)
  CHECKIN_GET_DRAFT: 'checkin:getDraft',
  CHECKIN_COMMIT_BATCH: 'checkin:commitBatch',

  // Cross-Account Shared Instruments & Forward Observations
  INSTRUMENTS_LIST: 'instruments:list',
  INSTRUMENTS_LIST_OBSERVATIONS: 'instruments:listObservations',

  // Benchmarks & v0.3 Analytics Workbench (Schema v4)
  BENCHMARKS_LIST: 'benchmarks:list',
  BENCHMARKS_CREATE_BLEND: 'benchmarks:createBlend',
  BENCHMARKS_DELETE: 'benchmarks:delete',
  BENCHMARKS_IMPORT_POINTS: 'benchmarks:importPoints',
  BENCHMARKS_REFRESH: 'benchmarks:refresh',
  ANALYTICS_GET_BENCHMARK_COMPARISON: 'analytics:getBenchmarkComparison',
  ANALYTICS_GET_BUY_AND_HOLD: 'analytics:getBuyAndHold',
  ANALYTICS_GET_HEATMAP_AND_RISK: 'analytics:getHeatmapAndRisk',
  ANALYTICS_GET_CONTRIBUTIONS: 'analytics:getContributions',
  ANALYTICS_GET_SANKEY_AND_XRAY: 'analytics:getSankeyAndXray',
  ANALYTICS_GET_ASSET_REVIEW: 'analytics:getAssetReview',

  // v0.4 Income, Taxonomy, Watchlist & Look-Through (Schema v5)
  INCOME_GET_CALENDAR: 'income:getCalendar',
  INCOME_CREATE_ANNOUNCEMENT: 'income:createAnnouncement',
  INCOME_DELETE_ANNOUNCEMENT: 'income:deleteAnnouncement',
  INCOME_RECORD_TAX_ADJUSTMENT: 'income:recordTaxAdjustment',
  TAXONOMY_LIST: 'taxonomy:list',
  TAXONOMY_CREATE_DIMENSION: 'taxonomy:createDimension',
  TAXONOMY_CREATE_NODE: 'taxonomy:createNode',
  TAXONOMY_SET_ASSIGNMENTS: 'taxonomy:setAssignments',
  TAXONOMY_GET_BREAKDOWN: 'taxonomy:getBreakdown',
  TAXONOMY_SIMULATE_REBALANCE: 'taxonomy:simulateRebalance',
  WATCHLIST_LIST: 'watchlist:list',
  WATCHLIST_ADD: 'watchlist:add',
  WATCHLIST_UPDATE: 'watchlist:update',
  WATCHLIST_REMOVE: 'watchlist:remove',
  WATCHLIST_REFRESH_QUOTES: 'watchlist:refreshQuotes',
  LOOKTHROUGH_LIST_DISCLOSURES: 'lookthrough:listDisclosures',
  LOOKTHROUGH_IMPORT_DISCLOSURE: 'lookthrough:importDisclosure',
  LOOKTHROUGH_REFRESH_FUND: 'lookthrough:refreshFund',
  LOOKTHROUGH_COMPUTE: 'lookthrough:compute',

  // v0.5 Market Intel, KOL Sandbox, Privacy-Safe Share Card, OCR, Local MCP & Emergency Kit (Schema v6)
  INTEL_LIST_FEEDS: 'intel:listFeeds',
  INTEL_ADD_CUSTOM_FEED: 'intel:addCustomFeed',
  INTEL_TOGGLE_FEED: 'intel:toggleFeed',
  INTEL_DELETE_FEED: 'intel:deleteFeed',
  INTEL_REFRESH_FEEDS: 'intel:refreshFeeds',
  INTEL_LIST_ITEMS: 'intel:listItems',
  KOL_LIST_PORTFOLIOS: 'kol:listPortfolios',
  KOL_IMPORT_CUSTOM: 'kol:importCustom',
  KOL_DELETE_PORTFOLIO: 'kol:deletePortfolio',
  KOL_REFRESH_13F: 'kol:refresh13f',
  KOL_SIMULATE: 'kol:simulate',
  SHARE_GET_CARD_PAYLOAD: 'share:getCardPayload',
  OCR_GET_SETTINGS: 'ocr:getSettings',
  OCR_UPDATE_SETTINGS: 'ocr:updateSettings',
  OCR_PICK_AND_PARSE_IMAGE: 'ocr:pickAndParseImage',
  MCP_GET_STATUS: 'mcp:getStatus',
  MCP_UPDATE_SETTINGS: 'mcp:updateSettings',
  MCP_ROTATE_TOKEN: 'mcp:rotateToken',
  EMERGENCY_EXPORT_KIT: 'emergency:exportKit',
  EMERGENCY_VERIFY_KIT: 'emergency:verifyKit',

  // v0.6 Stress Testing, Asset Correlation & Cross-Device Encrypted Sync Mirror
  ANALYTICS_GET_STRESS_AND_CORRELATION: 'analytics:getStressAndCorrelation',
  SYNC_GET_STATUS: 'sync:getStatus',
  SYNC_UPDATE_SETTINGS: 'sync:updateSettings',
  SYNC_PICK_FOLDER: 'sync:pickFolder',
  SYNC_TEST_CONNECTION: 'sync:testConnection',
  SYNC_PUSH_NOW: 'sync:pushNow',
  SYNC_PULL_AND_RESTORE: 'sync:pullAndRestore',

  // v0.7 Reconciliation Lock, Waterfall/Health, Four-Buckets, Risk Exposure,
  //      Backup Sandbox Drill, GitHub Update Check & Local Agent Research Workbench
  RECONCILIATION_LIST_LOCKS: 'reconciliation:listLocks',
  RECONCILIATION_SET_LOCK: 'reconciliation:setLock',
  RECONCILIATION_DELETE_LOCK: 'reconciliation:deleteLock',
  RECONCILIATION_GET_STATUS: 'reconciliation:getStatus',
  ANALYTICS_GET_WATERFALL_AND_HEALTH: 'analytics:getWaterfallAndHealth',
  ANALYTICS_GET_FOUR_BUCKETS: 'analytics:getFourBuckets',
  ANALYTICS_GET_RISK_EXPOSURE: 'analytics:getRiskExposure',
  BACKUP_RUN_SANDBOX_DRILL: 'backup:runSandboxDrill',
  BACKUP_GET_LAST_DRILL: 'backup:getLastDrill',
  BACKUP_PICK_ENCRYPTED_FILE: 'backup:pickEncryptedFile',
  APP_CHECK_GITHUB_UPDATE: 'app:checkGithubUpdate',
  APP_OPEN_RELEASE_URL: 'app:openReleaseUrl',
  AGENT_GET_CONFIG: 'agent:getConfig',
  AGENT_UPDATE_CONFIG: 'agent:updateConfig',
  AGENT_PICK_CUSTOM_CLI: 'agent:pickCustomCli',
  AGENT_CLEAR_CUSTOM_CLI: 'agent:clearCustomCli',
  AGENT_DETECT_PROVIDERS: 'agent:detectProviders',
  AGENT_BUILD_CONTEXT_PACK: 'agent:buildContextPack',
  AGENT_RUN_LOCAL_ANALYSIS: 'agent:runLocalAnalysis',
  AGENT_CANCEL_RUN: 'agent:cancelRun',
  AGENT_IMPORT_MANUAL_RESULT: 'agent:importManualResult',
  AGENT_LIST_REPORTS: 'agent:listReports',
  AGENT_GET_REPORT: 'agent:getReport',
  AGENT_DELETE_REPORT: 'agent:deleteReport',
  AGENT_LIST_SIGNALS: 'agent:listSignals',
  AGENT_UPDATE_SIGNAL_STATUS: 'agent:updateSignalStatus',
  AGENT_EVALUATE_OUTCOMES: 'agent:evaluateOutcomes',
  AGENT_GET_SIGNAL_STATS: 'agent:getSignalStats',
  WATCHLIST_GET_NEXT_ACTIONS: 'watchlist:getNextActions',

  // v0.10 Global Index Pulse, Single-Instrument Dossier & Data Capability / System Doctor
  BENCHMARKS_PULSE: 'benchmarks:pulse',
  DOSSIER_GET: 'dossier:get',
  DIAGNOSTICS_CAPABILITY: 'diagnostics:capability',
  DIAGNOSTICS_RUN_DOCTOR: 'diagnostics:runDoctor',

  // v0.11 Independent market-cache.db, Technical Indicators, Market Regime & Research Memory
  MARKET_CACHE_STATUS: 'marketCache:status',
  MARKET_CACHE_SYNC_SYMBOL: 'marketCache:syncSymbol',
  MARKET_CACHE_GET_INDICATORS: 'marketCache:getIndicators',
  MARKET_CACHE_REBUILD: 'marketCache:rebuild',
  MARKET_REGIME_GET: 'marketRegime:get',
  RESEARCH_MEMORY_LIST: 'researchMemory:list',

  // v0.12 Pre-Trade Impact Simulator, Zero-LLM Quant Trio, Trading Behavior Analytics & Batch OHLCV Sync
  PRETRADE_SIMULATE: 'pretrade:simulate',
  QUANT_SCREEN_UNIVERSE: 'quant:screenUniverse',
  QUANT_ETF_ROTATION: 'quant:etfRotation',
  QUANT_RUN_BACKTEST: 'quant:runBacktest',
  BEHAVIOR_GET_REVIEW: 'behavior:getReview',
  MARKET_CACHE_SYNC_BATCH: 'marketCache:syncBatch',

  // v0.13 CYQ Chip Distribution, Short-Term Sentiment/Ladder/LHB & Isolated Paper/Loopback Auto-Execution
  SHORTTERM_GET_CHIP: 'shortTerm:getChipDistribution',
  SHORTTERM_REFRESH_SENTIMENT: 'shortTerm:refreshSentiment',
  SHORTTERM_GET_SENTIMENT: 'shortTerm:getSentiment',
  EXECUTION_GET_STATE: 'execution:getState',
  EXECUTION_UPDATE_CONFIG: 'execution:updateConfig',
  EXECUTION_TOGGLE_KILL_SWITCH: 'execution:toggleKillSwitch',
  EXECUTION_UPSERT_RULE: 'execution:upsertRule',
  EXECUTION_DELETE_RULE: 'execution:deleteRule',
  EXECUTION_EVALUATE_RULES: 'execution:evaluateRules',
  EXECUTION_PLACE_ORDER: 'execution:placeOrder',
  EXECUTION_CONFIRM_ORDER: 'execution:confirmOrder',
  EXECUTION_CANCEL_ORDER: 'execution:cancelOrder',
  EXECUTION_RESET_PAPER: 'execution:resetPaper',

  // v1.0.0 Fundamentals, Macro Risk Factors, Locked-Symbol Follow-Up Q&A, Native Claude CLI Bind & OCR Watchlist Batch
  FUNDAMENTALS_GET: 'fundamentals:get',
  MACRO_RISK_GET: 'macroRisk:get',
  AGENT_ASK_SYMBOL_FOLLOWUP: 'agent:askSymbolFollowUp',
  AGENT_BIND_CLAUDE_CLI: 'agent:bindClaudeCli',
  OCR_IMPORT_WATCHLIST_TEXT: 'ocr:importWatchlistText',

  // v1.0.1 App Updater & Unified 3-CLI Bind (claude / codex / agy)
  APP_UPDATE_GET_STATE: 'app:updateGetState',
  APP_UPDATE_SET_SETTINGS: 'app:updateSetSettings',
  APP_UPDATE_DOWNLOAD: 'app:updateDownload',
  APP_UPDATE_INSTALL: 'app:updateInstall',
  AGENT_BIND_PROVIDER_CLI: 'agent:bindProviderCli',

  // v1.1.0 Trusted Market Data Quality, Capital Flow & Bilingual Name-to-Code Resolution
  CAPITAL_FLOW_GET: 'market:getCapitalFlow',
  INSTRUMENTS_RESOLVE_QUERY: 'instruments:resolveQuery',
  MARKET_DATA_QUALITY_GET: 'market:getDataQuality',

  // v1.2.0 Full-Control MCP Approval/Audit, Persistent Multi-Turn Research Sessions,
  //        Declarative Strategies, Candlestick Patterns & Bayesian Calibration
  MCP_LIST_PENDING_APPROVALS: 'mcp:listPendingApprovals',
  MCP_RESOLVE_APPROVAL: 'mcp:resolveApproval',
  MCP_LIST_ACTION_AUDIT: 'mcp:listActionAudit',
  RESEARCH_SESSIONS_LIST: 'researchSessions:list',
  RESEARCH_SESSIONS_GET: 'researchSessions:get',
  RESEARCH_SESSIONS_DELETE: 'researchSessions:delete',
  STRATEGIES_EVALUATE_INSTRUMENT: 'strategies:evaluateInstrument',
  STRATEGIES_GET_CALIBRATION_AND_REASSESS: 'strategies:getCalibrationAndReassess',

  // v1.3.0 Sector Board Rankings & Market Breadth, 5-Tier Controlled Screening Funnel & Walk-Forward Backtesting
  MARKET_BREADTH_SECTORS_GET: 'market:getBreadthAndSectors',
  QUANT_RUN_SCREENING_FUNNEL: 'quant:runScreeningFunnel',

  // v1.4.0 Compliant Multi-Broker Read-Only Sync & Reconciliation (IBKR / Charles Schwab / Firstrade)
  BROKER_SYNC_GET_STATUS: 'brokerSync:getStatus',
  BROKER_SYNC_UPDATE_CONFIG: 'brokerSync:updateConfig',
  BROKER_SYNC_PICK_DROP_FOLDER: 'brokerSync:pickDropFolder',
  BROKER_SYNC_FETCH_PREVIEW: 'brokerSync:fetchPreview',
  BROKER_SYNC_COMMIT_PREVIEW: 'brokerSync:commitPreview',
  BROKER_SYNC_BUILD_SCHWAB_AUTH_URL: 'brokerSync:buildSchwabAuthUrl',

  // v1.5.0 Agent Trajectory Eval, Funnel Prewarm, Custom Declarative Strategies,
  //        Zero-API-Key Symbol Catalysts & Broker OAuth Listener / Drop-Folder Watcher
  AGENT_RUN_TRAJECTORY_EVAL: 'agent:runTrajectoryEval',
  QUANT_PREWARM_FUNNEL_UNIVERSE: 'quant:prewarmFunnelUniverse',
  QUANT_LIST_CUSTOM_STRATEGIES: 'quant:listCustomStrategies',
  QUANT_IMPORT_CUSTOM_STRATEGIES: 'quant:importCustomStrategies',
  QUANT_DELETE_CUSTOM_STRATEGY: 'quant:deleteCustomStrategy',
  QUANT_EXPORT_CUSTOM_STRATEGIES: 'quant:exportCustomStrategies',
  INTEL_GET_SYMBOL_CATALYSTS: 'intel:getSymbolCatalysts',
  BROKER_SYNC_START_SCHWAB_LISTENER: 'brokerSync:startSchwabListener',
  BROKER_SYNC_STOP_SCHWAB_LISTENER: 'brokerSync:stopSchwabListener',
  BROKER_SYNC_SET_FIRSTRADE_WATCHER: 'brokerSync:setFirstradeWatcher',
  BROKER_SYNC_GET_WATCHER_STATUS: 'brokerSync:getWatcherStatus',

  // v1.6.0 Annual Portfolio Attribution, Realized Tax P&L, US Wash Sale & Rebalance Execution Progress
  ANALYTICS_GET_ANNUAL_ATTRIBUTION: 'analytics:getAnnualAttribution',

  // v1.7.0 Custom Strategy Backtesting, Cross-Asset Macro Context & Multi-Lens Risk Arbitration
  QUANT_RUN_CUSTOM_STRATEGY_BACKTEST: 'quant:runCustomStrategyBacktest',
  INTEL_GET_CROSS_ASSET_CONTEXT: 'intel:getCrossAssetContext',

  // v1.8.1 Global Market Trends & Corporate Action Stock Split
  MARKET_GET_GLOBAL_TRENDS: 'market:getGlobalMarketTrends',
  PORTFOLIO_APPLY_STOCK_SPLIT: 'portfolio:applyStockSplit',

  // v1.9.0 Wealth Management Closure (Activities, Goals, Limits, SIP, Tax Rules, X-Ray, Correlation, Fees Drag) & Copilot Threads
  WEALTH_LIST_ACTIVITIES: 'wealth:listLedgerActivities',
  WEALTH_BATCH_TAG_ACTIVITIES: 'wealth:batchTagActivities',
  WEALTH_REVERSE_ACTIVITY: 'wealth:reverseLedgerActivity',
  WEALTH_EDIT_LEDGER_ACTIVITY: 'wealth:editLedgerActivity',
  WEALTH_GET_RETURN_CALENDAR: 'wealth:getReturnCalendar',
  WEALTH_LIST_GOALS: 'wealth:listGoals',
  WEALTH_UPSERT_GOAL: 'wealth:upsertGoal',
  WEALTH_DELETE_GOAL: 'wealth:deleteGoal',
  WEALTH_LIST_CONTRIBUTION_LIMITS: 'wealth:listContributionLimits',
  WEALTH_UPSERT_CONTRIBUTION_LIMIT: 'wealth:upsertContributionLimit',
  WEALTH_DELETE_CONTRIBUTION_LIMIT: 'wealth:deleteContributionLimit',
  WEALTH_LIST_SIP_PLANS: 'wealth:listSipPlans',
  WEALTH_UPSERT_SIP_PLAN: 'wealth:upsertSipPlan',
  WEALTH_DELETE_SIP_PLAN: 'wealth:deleteSipPlan',
  WEALTH_EXECUTE_SIP_PLAN_NOW: 'wealth:executeSipPlanNow',
  WEALTH_LIST_DIVIDEND_TAX_RULES: 'wealth:listDividendTaxRules',
  WEALTH_UPSERT_DIVIDEND_TAX_RULE: 'wealth:upsertDividendTaxRule',
  WEALTH_DELETE_DIVIDEND_TAX_RULE: 'wealth:deleteDividendTaxRule',
  WEALTH_GET_AFTER_TAX_INCOME_FORECAST: 'wealth:getAfterTaxIncomeForecast',
  WEALTH_GET_PORTFOLIO_XRAY: 'wealth:getPortfolioXray',
  WEALTH_GET_CORRELATION_MATRIX: 'wealth:getCorrelationMatrix',
  WEALTH_GET_FEES_DRAG_SUMMARY: 'wealth:getFeesDragSummary',
  COPILOT_LIST_THREADS: 'copilot:listThreads',
  COPILOT_CREATE_THREAD: 'copilot:createThread',
  COPILOT_GET_MESSAGES: 'copilot:getMessages',
  COPILOT_APPEND_MESSAGE: 'copilot:appendMessage',
  COPILOT_DELETE_THREAD: 'copilot:deleteThread',

  // v1.9.0 Local AI Agent Evolution (NL Bookkeeping, Local Ollama, Thesis Drift & Zero-Amount Redacted Webhook)
  AGENT_PARSE_NL_ACTIONS: 'agent:parseNaturalLanguageActions',
  AGENT_EXECUTE_NL_DRAFTS: 'agent:executeApprovedDraftActions',
  AGENT_LIST_OLLAMA_MODELS: 'agent:listLocalOllamaModels',
  AGENT_GET_SYMBOL_THESIS_DRIFT: 'agent:getSymbolThesisDrift',
  WEBHOOK_GET_CONFIG: 'webhook:getRedactedConfig',
  WEBHOOK_UPDATE_CONFIG: 'webhook:updateRedactedConfig',
  WEBHOOK_TEST: 'webhook:testRedactedWebhook',
  WEBHOOK_SEND_BRIEF: 'webhook:sendRedactedBriefWebhook',

  // v1.9.1 Dual-Broker Live API (IBKR Client Portal Gateway + Charles Schwab Full Trader/Market Data) & Plan A Gate
  BROKER_LIVE_GET_CONFIG: 'brokerLive:getConfig',
  BROKER_LIVE_UPDATE_IBKR_GATEWAY: 'brokerLive:updateIbkrGatewayConfig',
  BROKER_LIVE_TEST_IBKR_GATEWAY: 'brokerLive:testIbkrGatewayConnection',
  BROKER_LIVE_TICKLE_IBKR_GATEWAY: 'brokerLive:tickleIbkrGateway',
  BROKER_LIVE_GET_SNAPSHOT: 'brokerLive:getSnapshot',
  BROKER_LIVE_GET_QUOTES: 'brokerLive:getQuotes',
  BROKER_LIVE_GET_OPTION_CHAIN: 'brokerLive:getOptionChain',
  BROKER_LIVE_PREVIEW_WHATIF: 'brokerLive:previewOrderWhatIf',
  BROKER_LIVE_REQUEST_TRADE_APPROVAL: 'brokerLive:requestTradeApproval',
  BROKER_LIVE_RESOLVE_TRADE_APPROVAL: 'brokerLive:resolveTradeApproval',
  BROKER_LIVE_LIST_PENDING_APPROVALS: 'brokerLive:listPendingTradeApprovals',
  BROKER_LIVE_LIST_PENDING_REPLIES: 'brokerLive:listPendingReplies',
  BROKER_LIVE_RESOLVE_IBKR_REPLY: 'brokerLive:resolveIbkrReply',
  BROKER_LIVE_GET_READABLE_SCOPES: 'brokerLive:getReadableScopes',
  BROKER_LIVE_UPDATE_READABLE_SCOPES: 'brokerLive:updateReadableScopes',
  BROKER_LIVE_FETCH_READABLE_FEED: 'brokerLive:fetchReadableFeed',
  BROKER_LIVE_LIST_AUDIT: 'brokerLive:listAudit',

  // v1.9.2 Mobile Companion Sync (.gsproj / .gsdraft / Zero-Secret QR) & SQLite Maintenance
  SYNC_PUBLISH_MOBILE_PROJECTION: 'sync:publishMobileProjection',
  SYNC_GET_MOBILE_PAIRING_PAYLOAD: 'sync:getMobilePairingPayload',
  SYNC_SCAN_MOBILE_DRAFT_INBOX: 'sync:scanMobileDraftInbox',
  SYNC_COMMIT_MOBILE_DRAFT_INBOX: 'sync:commitMobileDraftInbox',
  SYNC_DISMISS_MOBILE_DRAFT_INBOX: 'sync:dismissMobileDraftInbox',
  BACKUP_RUN_SQLITE_MAINTENANCE: 'backup:runSqliteMaintenance',

  // v1.9.5 LAN Wi-Fi Sync, Transfer Review, Portable ZIP Export, Custom CSV Mappings, Health Center & Time Machine
  SYNC_LAN_START: 'sync:startLanSync',
  SYNC_LAN_STOP: 'sync:stopLanSync',
  SYNC_LAN_GET_STATUS: 'sync:getLanSyncStatus',
  WEALTH_SCAN_UNMATCHED_TRANSFERS: 'wealth:scanUnmatchedTransfers',
  WEALTH_LINK_TRANSFER_PAIRS: 'wealth:linkTransferPairs',
  BACKUP_EXPORT_PORTABLE_DATA_BUNDLE: 'backup:exportPortableDataBundle',
  IMPORT_LIST_CUSTOM_MAPPINGS: 'import:listCustomMappings',
  IMPORT_SAVE_CUSTOM_MAPPING: 'import:saveCustomMapping',
  IMPORT_DELETE_CUSTOM_MAPPING: 'import:deleteCustomMapping',
  DIAGNOSTICS_GET_HEALTH_CENTER: 'diagnostics:getHealthCenter',
  DIAGNOSTICS_DISMISS_HEALTH_ISSUE: 'diagnostics:dismissHealthIssue',
  DIAGNOSTICS_RESTORE_HEALTH_ISSUE: 'diagnostics:restoreHealthIssue',
  PORTFOLIO_GET_HOLDINGS_AS_OF_DATE: 'portfolio:getHoldingsAsOfDate',

  // Round 7: Safe Maintenance Repo Operations (5 channels)
  PORTFOLIO_EDIT_HOLDING: 'portfolio:editHolding',
  PORTFOLIO_DELETE_HOLDING: 'portfolio:deleteHolding',
  PORTFOLIO_CLEAR_ALL_HISTORY: 'portfolio:clearAllHistory',
  PORTFOLIO_DELETE_ACCOUNT_HARD: 'portfolio:deleteAccountHard',
  QUOTES_SET_MANUAL_PRICE: 'quotes:setManualPrice',

  // Round 7: EXE Agent Onboarding + 9 Granular Per-Feature Toggles & Opt-In Handlers (10 channels)
  AGENT_GET_FEATURE_CONFIG: 'agent:getFeatureConfig',
  AGENT_SET_FEATURE_CONFIG: 'agent:setFeatureConfig',
  AGENT_MARK_ONBOARDING_PROMPTED: 'agent:markOnboardingPrompted',
  AGENT_SUMMARIZE_FLASH_NEWS_48H: 'agent:summarizeFlashNews48h',
  AGENT_ANALYZE_DISCLOSURE: 'agent:analyzeDisclosureWithAgent',
  AGENT_GENERATE_TOP50_EARNINGS_BRIEF: 'agent:generateTop50EarningsBrief',
  AGENT_PARSE_COMPLEX_BOOKKEEPING: 'agent:parseComplexBookkeepingFallback',
  AGENT_COACH_REBALANCE_PLAN: 'agent:coachRebalancePlan',
  AGENT_GENERATE_CUSTOM_STRATEGY_DSL: 'agent:generateCustomStrategyDsl',
  AGENT_DIAGNOSE_DATA_HEALTH: 'agent:diagnoseDataHealth',

  // Unified Bi-Directional Agent Runtime, Undo Journal, Contradiction Audit, Telemetry & UI Control Bus
  AGENT_RUNTIME_GET_TAKEOVER_STATE: 'agentRuntime:getTakeoverState',
  AGENT_RUNTIME_SET_AUTONOMY_MODE: 'agentRuntime:setAutonomyMode',
  AGENT_RUNTIME_PAUSE_TAKEOVER: 'agentRuntime:pauseTakeover',
  AGENT_RUNTIME_RESUME_TAKEOVER: 'agentRuntime:resumeTakeover',
  AGENT_RUNTIME_LIST_UNDO_JOURNAL: 'agentRuntime:listUndoJournal',
  AGENT_RUNTIME_UNDO_ACTION: 'agentRuntime:undoAction',
  AGENT_RUNTIME_AUDIT_LEDGER_CONTRADICTIONS: 'agentRuntime:auditLedgerContradictions',
  AGENT_RUNTIME_GET_BEGINNER_BRIEF: 'agentRuntime:getBeginnerBrief',
  AGENT_RUNTIME_APPLY_SAFE_REPAIR: 'agentRuntime:applySafeRepair',
  DIAGNOSTICS_LIST_RUNTIME_EVENTS: 'diagnostics:listRuntimeEvents',
  DIAGNOSTICS_REPORT_RENDERER_ERROR: 'diagnostics:reportRendererError',
  AGENT_UI_REPORT_STATE: 'agentUi:reportState',

  // v1.4.0 Deep Analytics, Direct API Key, Weekly Patrol Brief, NL Quick Entry, Demo Sandbox, CSV Templates, Strategy Tags & Sync Helpers
  ANALYTICS_GET_TWRR_BENCHMARK_OVERLAY: 'analytics:getTwrrBenchmarkOverlay',
  ANALYTICS_GET_THREE_FACTOR_ATTRIBUTION: 'analytics:getThreeFactorAttribution',
  ANALYTICS_GET_DIVIDEND_CALENDAR_V14: 'analytics:getDividendCalendarV14',
  ANALYTICS_RUN_WHAT_IF_STRESS: 'analytics:runWhatIfStress',
  ANALYTICS_SIMULATE_LUMP_SUM_VS_DCA: 'analytics:simulateLumpSumVsDca',

  AGENT_SAVE_DIRECT_API_KEY_CONFIG: 'agent:saveDirectApiKeyConfig',
  AGENT_CLEAR_DIRECT_API_KEY: 'agent:clearDirectApiKey',
  AGENT_TEST_DIRECT_API_KEY: 'agent:testDirectApiKeyConnection',
  AGENT_GET_PATROL_SCHEDULE: 'agent:getPatrolSchedule',
  AGENT_UPDATE_PATROL_SCHEDULE: 'agent:updatePatrolSchedule',
  AGENT_RUN_WEEKLY_PATROL_NOW: 'agent:runWeeklyPatrolNow',
  AGENT_LIST_WEEKLY_BRIEFS: 'agent:listWeeklyBriefs',
  AGENT_PARSE_NL_QUICK_ENTRY: 'agent:parseNlQuickEntry',
  AGENT_CONFIRM_NL_QUICK_ENTRY: 'agent:confirmNlQuickEntryDraft',

  DEMO_GET_STATUS: 'demo:getStatus',
  DEMO_ENTER: 'demo:enter',
  DEMO_EXIT: 'demo:exit',
  DEMO_RESET: 'demo:reset',

  IMPORT_GET_SAMPLE_CSV: 'import:getSampleCsv',
  PORTFOLIO_LIST_STRATEGY_TAGS: 'portfolio:listStrategyTags',
  PORTFOLIO_SET_ASSET_STRATEGY_TAGS: 'portfolio:setAssetStrategyTags',
  PORTFOLIO_UPSERT_CUSTOM_STRATEGY_TAG: 'portfolio:upsertCustomStrategyTag',
  PORTFOLIO_DELETE_CUSTOM_STRATEGY_TAG: 'portfolio:deleteCustomStrategyTag',

  SYNC_V1_GET_S3_CONFIG: 'syncV1:getS3Config',
  SYNC_V1_SAVE_S3_CONFIG: 'syncV1:saveS3Config',
  SYNC_V1_CLEAR_S3_CONFIG: 'syncV1:clearS3Config',
  SYNC_V1_TEST_S3_CONNECTION: 'syncV1:testS3Connection',
  SYNC_DETECT_CLOUD_FOLDERS: 'sync:detectCloudFolders',
  SYNC_V1_GET_OVERWRITE_POLICY: 'syncV1:getOverwritePolicy',
  SYNC_V1_PREVIEW_OVERWRITE_SYNC: 'syncV1:previewOverwriteSync',
  SYNC_V1_EXECUTE_OVERWRITE_SYNC: 'syncV1:executeOverwriteSync',

  // Window & OS Shell
  WINDOW_MINIMIZE: 'window:minimize',
  WINDOW_TOGGLE_MAXIMIZE: 'window:toggleMaximize',
  WINDOW_CLOSE: 'window:close',
  WINDOW_IS_MAXIMIZED: 'window:isMaximized',
  WINDOW_OPEN_PATH: 'window:openPathInExplorer'
} as const

export const IPC_EVENTS = {
  LOCK_STATE_CHANGED: 'event:lockStateChanged',
  DB_HEALTH_CHANGED: 'event:dbHealthChanged',
  QUOTES_UPDATED: 'event:quotesUpdated',
  ALERT_TRIGGERED: 'event:alertTriggered',
  PRIVACY_BLUR_CHANGED: 'event:privacyBlurChanged',
  MCP_APPROVAL_REQUESTED: 'event:mcpApprovalRequested',
  // v1.5.0 real-time agent streaming & broker OAuth / drop-folder push events
  AGENT_STREAM_EVENT: 'agent:streamEvent',
  BROKER_SYNC_DROP_FOLDER_EVENT: 'brokerSync:dropFolderEvent',
  BROKER_SYNC_SCHWAB_CALLBACK_EVENT: 'brokerSync:schwabCallbackEvent',
  // v1.8.1 Windows system tray quick actions
  TRAY_ACTION: 'tray:action',
  // v1.9.1 Plan A mandatory 2-step broker trade human confirmation push event
  BROKER_TRADE_APPROVAL_REQUESTED: 'broker:tradeApprovalRequested',
  BROKER_IBKR_REPLIES_UPDATED: 'broker:ibkrRepliesUpdated',
  // v1.9.5 LAN Wi-Fi sync draft-received push notification (lands in human review inbox!)
  SYNC_LAN_DRAFT_RECEIVED: 'sync:lanDraftReceived',
  // Unified Bi-Directional Agent Runtime push events
  LEDGER_MUTATED: 'event:ledgerMutated',
  AGENT_UI_COMMAND: 'event:agentUiCommand',
  AGENT_TAKEOVER_STATE: 'event:agentTakeoverState',
  RUNTIME_HEALTH_EVENT: 'event:runtimeHealthEvent'
} as const

// ---------------------------------------------------------------------------
// IPC Request Payload Types
// ---------------------------------------------------------------------------

export interface UpdateSettingsInput {
  displayCurrency?: DisplayCurrencyCode
  colorConvention?: AppSettings['colorConvention']
  theme?: AppSettings['theme']
  quoteRefreshIntervalMinutes?: number
  proxy?: ProxyConfig
  privacyBlurDefault?: boolean
  privacyBlurOnUnfocus?: boolean
  autoLockIdleMinutes?: number
  lockOnSystemSleep?: boolean
  obligationReserveWindowDays?: number
  minimizeToTray?: boolean
  sidebarCollapsed?: boolean
  densityMode?: AppSettings['densityMode']
  themePalette?: AppSettings['themePalette']
  qdiiEstimateEnabled?: boolean
  allowOnlineSymbolSearch?: boolean
  quoteRefreshIntervalSec?: AppSettings['quoteRefreshIntervalSec']
  overviewModules?: string[]
  valuationTimezone?: string
  realtimeTranslationEnabled?: boolean
  usMarketDataSource?: AppSettings['usMarketDataSource']
  brokerReadOnlyLock?: boolean
}

export interface UpsertGroupInput {
  id?: string
  name: string
  scope: PortfolioGroupRecord['scope']
  color: string
  sortOrder?: number
}

export interface UpsertAccountInput {
  id?: string
  name: string
  institution: string
  accountType: AccountRecord['accountType']
  defaultCurrency: CurrencyCode
  defaultTrackingMode?: AccountTrackingMode
  isLiquidCash: boolean
  includeInInvestment: boolean
  groupId: string
  notes?: string | null
}

export interface UpsertAssetInput {
  id?: string
  symbol: string
  market: AssetRecord['market']
  assetClass: AssetRecord['assetClass']
  name: string
  currency: CurrencyCode
  priceUnit: AssetRecord['priceUnit']
  quoteMode: AssetRecord['quoteMode']
  trackingMode: AssetRecord['trackingMode']
  lotSizeScaled?: number
  allowFractional?: boolean
  minTradeMinor?: number
  defaultFeeBps?: number
  includeInInvestment: boolean
  accountId: string
  groupId?: string | null
  metadataJson?: string | null
}

export interface GetOverviewInput {
  scope: ViewScope
  groupScopeKey?: string // 'ALL' or groupId
  displayCurrency?: DisplayCurrencyCode
  asOfDate?: string
}

export interface ListEventsFilter {
  accountId?: string
  assetId?: string
  eventTypes?: LedgerEventRecord['eventType'][]
  fromDate?: string
  toDate?: string
  limit?: number
  offset?: number
}

export interface RecordTradeInput {
  eventType:
    | 'BUY'
    | 'SELL'
    | 'DIVIDEND'
    | 'INTEREST'
    | 'DRIP'
    | 'FEE'
    | 'SPLIT'
    | 'TRANSFER_INTERNAL'
    | 'TRANSFER_EXTERNAL'
    | 'OPENING_POSITION'
    | 'LEGACY_MATCHED'
    | 'DEPOSIT'
    | 'WITHDRAW'
    | 'FUND_SUBSCRIBE_PENDING'
    | 'CALIBRATE_SHARES'
  eventDate: string // YYYY-MM-DD
  accountId: string
  assetId?: string | null
  targetAccountId?: string | null // for TRANSFER_INTERNAL
  targetAssetId?: string | null // optional target asset for TRANSFER_INTERNAL
  cashAccountId?: string | null
  linkCashAccount: boolean
  quantityScaled?: number
  unitPriceScaled?: number
  grossAmountMinor: number
  feeMinor?: number
  taxMinor?: number
  currency: CurrencyCode
  txFxRateMicros?: number
  costBasisOverrideMinor?: number | null
  splitRatioNumerator?: number
  splitRatioDenominator?: number
  relatedEventId?: string | null
  isSpecialDistribution?: boolean
  taxUnknown?: boolean
  /** A08: Route BUY order to pending OTC/QDII fund subscription (pending_confirm) without premature daily P&L. */
  pendingConfirmation?: boolean
  /** A08: Optional CN fund 15:00 cutoff indicator for pending orders. */
  cutoffWindow?: CutoffWindow | null
  /** A13 / P0-06: Atomically calibrate any overlapping opening snapshot/OPENING_POSITION inside ONE SQLite tx. */
  calibrateOpeningSnapshot?: boolean
  /** A08: Explicitly opt-in to short/margin selling (default false enforces strict non-negative oversell guard). */
  allowShortMargin?: boolean
  note?: string | null
  journal?: {
    thesis: string
    strategyTag?: string | null
    emotionTag?: string | null
    targetPriceScaled?: number | null
    stopLossPriceScaled?: number | null
  } | null
}

export interface RecordCalibrationInput {
  assetId: string
  entryKind: 'CONTRIBUTION' | 'REDEMPTION' | 'VALUATION' | 'CALIBRATION'
  observedDate: string // YYYY-MM-DD
  observedBalanceMinor: number
  principalCostMinor: number
  flowAmountMinor?: number
  linkedCashAccountId?: string | null
  txFxRateMicros?: number
  note?: string | null
}

export interface RecordCashCheckpointInput {
  accountId: string
  currency: CurrencyCode
  observedDate: string // YYYY-MM-DD
  observedTotalBalanceMinor: number
  frozenBalanceMinor: number
  note?: string | null
}

export interface ConfirmPendingFundInput {
  pendingEventId: string
  confirmDate: string // YYYY-MM-DD
  officialNavScaled: number
  confirmedUnitsScaled: number
  feeMinor?: number
  status: 'confirmed' | 'cancelled'
  note?: string | null
}

export interface UpsertRecurringObligationInput {
  id?: string
  name: string
  kind: RecurringObligationRecord['kind']
  targetAssetId?: string | null
  linkedCashAccountId: string
  amountMinor: number
  currency: CurrencyCode
  dayOfMonth: number
  repayMode: RecurringObligationRecord['repayMode']
  remindDays: number[]
  remindTimeHhmm: string
  active?: boolean
}

export interface UpdateObligationInstanceInput {
  instanceId: string
  dueDate?: string
  expectedAmountMinor?: number
  linkedCashAccountIdSnapshot?: string
  status?: ObligationInstanceRecord['status']
}

export interface RecordRepaymentInput {
  targetKind: 'card_statement' | 'obligation_instance'
  cardId?: string | null
  statementId?: string | null
  obligationInstanceId?: string | null
  cashAccountId: string
  billCurrency: CurrencyCode
  billOffsetMinor: number
  cashCurrency: CurrencyCode
  cashDeductedMinor: number
  fxRateMicros: number
  paidDate: string // YYYY-MM-DD
  idempotencyKey: string
  manualAllocations?: Array<{ statementId: string; allocatedMinor: number }> | null
  note?: string | null
}

export interface SaveRebalanceTargetInput {
  groupScopeKey: string
  targetLevel: RebalanceTargetLevel
  templateName?: string | null
  targetWeightsBps: Record<string, number>
  driftThresholdBps: number
  minTradeMinor: number
}

export interface SimulateRebalanceInput {
  groupScopeKey: string
  mode: RebalanceTargetLevel
  fundingSource: RebalanceFundingSource
  strategy: RebalanceStrategy
  deployableCashBaseMinor?: number
  targetWeightsBps?: Record<string, number>
  driftThresholdBps?: number
  minTradeMinor?: number
}

export interface UpsertJournalInput {
  eventId: string
  thesis: string
  strategyTag?: string | null
  emotionTag?: string | null
  targetPriceScaled?: number | null
  stopLossPriceScaled?: number | null
  reviewNotes?: string | null
}

export interface UpsertAlertRuleInput {
  id?: string
  name: string
  kind: AlertRuleRecord['kind']
  assetId?: string | null
  accountId?: string | null
  groupScopeKey?: string | null
  thresholdValue: number
  thresholdCurrency?: CurrencyCode | null
  cooldownMinutes: number
  enabled: boolean
}

export interface ExportMonthlyReportInput {
  scope: ViewScope
  groupScopeKey?: string
  periodLabel: string
  privacyBlur: boolean
}

export interface PickAndPreviewCsvInput {
  fileHandle?: string
  mapping?: Partial<CsvColumnMapping>
  targetAccountId?: string
  defaultCurrency?: CurrencyCode
  institutionCode?: string
  externalAccountRef?: string
  presetId?: ImportPresetId
  applyRules?: boolean
}

export interface PickAndPreviewCsvResponse {
  fileHandle: string
  fileName: string
  previewToken: string
  preview: CsvImportPreviewResult
}

export interface PreviewPasteCsvInput {
  rawText: string
  presetId?: ImportPresetId
  mapping?: Partial<CsvColumnMapping>
  targetAccountId?: string
  defaultCurrency?: CurrencyCode
  institutionCode?: string
  externalAccountRef?: string
  applyRules?: boolean
  rowOverrides?: CsvRowOverride[]
}

export type PreviewPasteCsvResponse = PickAndPreviewCsvResponse

export interface RevalidateCsvPreviewInput {
  previewToken: string
  fileHandle?: string
  presetId?: ImportPresetId
  mapping?: Partial<CsvColumnMapping>
  targetAccountId?: string
  defaultCurrency?: CurrencyCode
  institutionCode?: string
  externalAccountRef?: string
  applyRules?: boolean
  rowOverrides?: CsvRowOverride[]
}

export type RevalidateCsvPreviewResponse = PickAndPreviewCsvResponse

export type { CsvCommitImportInput, CsvImportCommitInput }

export interface ListImportRulesInput {
  enabledOnly?: boolean
}

export interface GetQuickCheckinDraftInput {
  asOfDate?: string
}

export interface ListInstrumentsInput {
  market?: Market
  search?: string
}

export interface ListInstrumentObservationsInput {
  instrumentId?: string
  assetId?: string
  fromDate?: string
  toDate?: string
  limit?: number
}

// Schema v4: Benchmarks & Analytics Request / Response Types
export interface ListBenchmarksInput {
  includeInactive?: boolean
  kind?: BenchmarkKind
}

export interface ImportBenchmarkPointsResult {
  benchmarkId: string
  importedCount: number
  updatedCount: number
}

export interface RefreshBenchmarksInput {
  benchmarkIds?: string[]
  fromDate?: string
  toDate?: string
}

export interface BenchmarkRefreshResult {
  updatedCount: number
  failedCount: number
  offlineMode: boolean
  errors: Array<{ benchmarkId: string; reason: string; code: string }>
  refreshedAt: string
}

export interface GetBenchmarkComparisonInput {
  benchmarkId: string
  scope?: ViewScope
  groupScopeKey?: string
  fromDate?: string
  toDate?: string
  convertToBaseCurrency?: boolean
}

export interface GetBuyAndHoldInput {
  scope?: ViewScope
  groupScopeKey?: string
  fromDate?: string
  toDate?: string
}

export interface GetHeatmapAndRiskInput {
  scope?: ViewScope
  groupScopeKey?: string
  riskFreeRateAnnualBps?: number
  targetReturnAnnualBps?: number
  asOfDate?: string
}

export interface GetHoldingContributionsInput {
  scope?: ViewScope
  groupScopeKey?: string
  fromDate?: string
  toDate?: string
}

export interface GetSankeyAndXrayInput {
  scope?: ViewScope
  groupScopeKey?: string
  asOfDate?: string
  monthlyExpenseBaseMinor?: number
}

export interface GetAssetReviewInput {
  assetId: string
  fromDate?: string
  toDate?: string
  splitAdjusted?: boolean
}

export type {
  CreateBlendBenchmarkInput,
  CreateIncomeAnnouncementInput,
  CreateTaxonomyDimensionInput,
  CreateTaxonomyNodeInput,
  CreateWatchlistItemInput,
  ImportBenchmarkPointsInput,
  ImportFundDisclosureInput,
  RecordTaxAdjustmentInput,
  SetAssetTaxonomyAssignmentsInput,
  TaxonomyRebalanceInput,
  UpdateWatchlistItemInput
}

// Schema v5: Income, Taxonomy, Watchlist & Look-Through Request / Response Types
export interface GetIncomeCalendarInput {
  asOfDate?: string
  scope?: ViewScope
  groupScopeKey?: string
  defaultTaxPreset?: DividendTaxPreset
  customTaxRateBps?: number
  forecastTaxBpsByAssetId?: Record<string, number>
}

export interface GetTaxonomyBreakdownInput {
  dimensionId: string
  scope?: ViewScope
  groupScopeKey?: string
  asOfDate?: string
}

export interface RefreshWatchlistQuotesInput {
  ids?: string[]
}

export interface WatchlistRefreshResult {
  updatedCount: number
  failedCount: number
  triggeredCount: number
  offlineMode: boolean
  errors: Array<{ id: string; symbol: string; reason: string; code: string }>
  refreshedAt: string
}

export interface ListFundDisclosuresInput {
  fundSymbol?: string
  instrumentId?: string
}

export interface RefreshFundDisclosureInput {
  fundSymbol?: string
  assetId?: string
  instrumentId?: string
}

export interface FundDisclosureRefreshResult {
  updated: boolean
  disclosure: FundDisclosureRecord | null
  offlineMode: boolean
  message: string
}

export interface ComputeLookthroughRequestInput {
  scope?: ViewScope
  groupScopeKey?: string
  asOfDate?: string
}

// Schema v6: Market Intel, KOL Sandbox, Share Card, OCR, MCP & Emergency Kit Request / Response Types
export interface AddCustomIntelFeedInput {
  name: string
  url: string
  region?: IntelRegion
  licenseNote?: string
}

export interface ToggleIntelFeedInput {
  id: string
  enabled: boolean
}

export interface RefreshIntelFeedsInput {
  feedIds?: string[]
  force?: boolean
}

export interface RefreshIntelFeedsResult {
  refreshedCount: number
  newItemCount: number
  failedCount: number
  offlineMode: boolean
  errors: Array<{ feedId: string; feedName: string; reason: string; code: string }>
  refreshedAt: string
}

export interface ListIntelItemsInput {
  feedId?: string
  region?: IntelRegion
  matchedOnly?: boolean
  search?: string
  limit?: number
  /** Optional YYYY-MM-DD cutoff so historical point-in-time analysis never pulls future headlines. */
  asOfDate?: string
}

export interface ImportCustomKolInput {
  name: string
  rawText?: string
  holdings?: KolHoldingItem[]
  disclosedAt?: string
  weightScopeNote?: string
  sourceUrl?: string | null
}

export interface Refresh13fInput {
  ciks?: string[]
}

export interface Refresh13fResult {
  updatedCount: number
  failedCount: number
  offlineMode: boolean
  portfolios: KolPortfolioRecord[]
  errors: Array<{ cik: string; filerName: string; reason: string; code: string }>
  refreshedAt: string
}

export interface PickAndParseOcrImageInput {
  engineMode?: OcrEngineMode
  filePath?: string
  imageDataUrl?: string
  confirmExternalUpload?: boolean
}

export interface McpGetStatusResponse {
  settings: McpSettingsRecord
  status: McpStatusSnapshot
}

export interface McpRotateTokenResult {
  token: string
  permissionEpoch: number
  settings: McpSettingsRecord
}

export interface VerifyEmergencyKitInput {
  filePath?: string
  passphrase: string
}

export interface VerifyEmergencyKitResult {
  valid: boolean
  sha256Hex: string | null
  generatedAt: string | null
  ownerDisplayName: string | null
  accountCount: number
  holdingCount: number
  cardCount: number
  message: string
}

// v0.6 Stress Testing, Asset Correlation & Cross-Device Sync Mirror Request / Response Types
export interface GetStressAndCorrelationInput {
  scope?: ViewScope
  groupScopeKey?: string
  scenarioId?: StressScenarioId
  customScenario?: StressShockConfig
  asOfDate?: string
}

export interface TestSyncConnectionInput {
  mode?: SyncMirrorMode
  folderPath?: string
  webdavUrl?: string
  webdavUsername?: string
  webdavPassword?: string
  webdavRemoteDir?: string
  allowLocalHttpWebdav?: boolean
}

export interface TestSyncConnectionResult {
  ok: boolean
  message: string
  remoteRevision: number | null
}

export type SyncPushNowInput =
  | {
      passphrase?: string
      forceOverwriteOnConflict?: false
      expectedTargetIdentity?: string
      expectedRevision?: number
      expectedSha256?: string
      publishMobileProjection?: boolean
    }
  | {
      passphrase?: string
      forceOverwriteOnConflict: true
      expectedTargetIdentity: string
      expectedRevision: number
      expectedSha256: string
      publishMobileProjection?: boolean
    }

export type SyncPullAndRestoreInput =
  | {
      passphrase?: string
      verifyOnly: true
      expectedRevision?: number
      expectedSha256?: string
    }
  | {
      passphrase?: string
      verifyOnly?: false
      expectedRevision: number
      expectedSha256: string
    }

// v0.7 Reconciliation, Analytics, Backup Drill, Update Check & Local Agent Request / Response Types
export interface ListReconciliationLocksInput {
  scope?: ViewScope
  groupScopeKey?: string
}

export interface GetReconciliationStatusInput {
  scope?: ViewScope
  groupScopeKey?: string
  asOfDate?: string
}

export interface GetWaterfallAndHealthInput {
  scope?: ViewScope
  groupScopeKey?: string
  fromDate?: string
  toDate?: string
  asOfDate?: string
}

export interface GetFourBucketsInput {
  scope?: ViewScope
  groupScopeKey?: string
  asOfDate?: string
  windowDays?: number
}

export interface GetRiskExposureInput {
  scope?: ViewScope
  groupScopeKey?: string
  asOfDate?: string
}

export interface RunBackupSandboxDrillInput {
  sourceKind: BackupDrillSourceKind
  /** Opaque main-process selection token obtained from backup:pickEncryptedFile (required when sourceKind === 'encrypted_hfbackup') */
  selectionToken?: string
  passphrase?: string
}

export interface CheckGithubUpdateInput {
  force?: boolean
}

export interface OpenGithubReleaseUrlInput {
  url: string
}

export interface UpdateAppUpdateSettingsInput {
  autoCheckOnStartup?: boolean
  autoDownloadUpdates?: boolean
}

export interface DownloadAppUpdateInput {
  force?: boolean
  targetVersion?: string
}

export interface InstallAppUpdateInput {
  silent?: boolean
  createBackupBeforeUpgrade?: boolean
}

export interface BuildAgentContextPackInput {
  targetMode?: AgentTargetMode
  scope?: ViewScope
  groupScopeKey?: string
  asOfDate?: string
  strategyLens?: StrategyLensId
  includeAmounts?: boolean
  privacyRatioOnly?: boolean
  focusSymbols?: string[]
  target?: AgentProviderId | 'generic'
}

export interface BuildAgentContextPackResult {
  pack: AnalysisContextPack
  systemPrompt: string
  userPrompt: string
  combinedPrompt: string
  promptHash: string
}

export interface RunLocalAgentAnalysisInput {
  targetMode?: AgentTargetMode
  provider?: AgentProviderId
  scope?: ViewScope
  groupScopeKey?: string
  asOfDate?: string
  strategyLens?: StrategyLensId
  includeAmounts?: boolean
  privacyRatioOnly?: boolean
  focusSymbols?: string[]
  modelOverride?: string | null
  debateMode?: boolean
  runId?: string
}

export interface ListLocalOllamaModelsInput {
  baseUrl?: string
}

export interface GetSymbolThesisDriftInput {
  symbol: string
  market?: Market | null
  limit?: number
}

export interface RunLocalAgentAnalysisResult {
  report: ResearchArtifactRecord
  signals: DecisionSignalRecord[]
  invalidatedSignalIds: string[]
  warnings: string[]
  durationMs: number
  telemetry?: AgentRunTelemetry
  multiLensSynthesis?: MultiLensSynthesis
  crossAssetContext?: CrossAssetContextResult
}

export interface CancelLocalAgentRunInput {
  runId?: string
}

export interface CancelLocalAgentRunResult {
  cancelled: boolean
  activeRunId: string | null
}

export interface ImportManualAgentResultInput {
  rawText: string
  strategyLens: StrategyLensId
  scope?: ViewScope
  groupScopeKey?: string
  asOfDate?: string
  privacyMode?: AgentPrivacyMode
  modelLabel?: string | null
  promptHash?: string
}

export interface ListResearchReportsInput {
  strategyLens?: StrategyLensId
  provider?: AgentProviderId
  limit?: number
  includeRawResponse?: boolean
}

export interface RunSystemDoctorInput {
  includeNetworkProbes?: boolean
}

export interface SyncSymbolOhlcvInput {
  symbol: string
  market: Market
  currency?: CurrencyCode
  adjMode?: OhlcvAdjustmentMode
  rangeDays?: number
  isIndex?: boolean
  instrumentType?: InstrumentType
}

export interface SyncSymbolOhlcvResult {
  symbol: string
  market: Market
  adjMode: OhlcvAdjustmentMode
  insertedOrUpdatedBars: number
  totalBars: number
  latestBarDate: string | null
  source: string | null
  offlineMode: boolean
  errorMessage: string | null
}

export interface GetOhlcvIndicatorsInput {
  symbol: string
  market: Market
  adjMode?: OhlcvAdjustmentMode
  limitBars?: number
  instrumentType?: InstrumentType
}

export interface GetCapitalFlowInput {
  symbol: string
  market: Market
  forceRefresh?: boolean
}

export interface ResolveInstrumentQueryInput {
  query: string
  market?: Market
  limit?: number
}

export interface GetMarketDataQualityInput {
  symbol: string
  market: Market
  instrumentType?: InstrumentType
}

// v1.2.0 Full-Control MCP Approval/Audit, Research Sessions & Declarative Strategies Request Types
export interface ResolveMcpApprovalInput {
  approvalId: string
  approved: boolean
}

export interface ListMcpActionAuditInput {
  limit?: number
}

export interface ListResearchSessionsInput {
  symbol?: string
  market?: Market
  limit?: number
}

export interface GetResearchSessionInput {
  sessionId: string
}

export interface DeleteResearchSessionInput {
  sessionId: string
}

export interface EvaluateInstrumentStrategiesInput {
  symbol: string
  market: Market
  assetId?: string | null
}

// v1.3.0 Sector Board Rankings & Market Breadth Request Types
export interface GetMarketBreadthSectorsInput {
  forceRefresh?: boolean
}

// v1.4.0 Compliant Multi-Broker Read-Only Sync & Reconciliation Request / Response Types
export interface PickBrokerDropFolderResult {
  canceled: boolean
  folderPath: string | null
}

export interface FetchBrokerSyncPreviewInput {
  provider: BrokerSyncProviderId
  targetAccountId: string
  rawContent?: string
  fileName?: string
  pickFile?: boolean
  scanDropFolder?: boolean
}

export interface BuildSchwabAuthUrlInput {
  redirectUri?: string
}

export interface BuildSchwabAuthUrlResult {
  authUrl: string
  redirectUri: string
  state?: string
}

// v1.5.0 Agent Trajectory Eval, Custom Declarative Strategies & Broker Listener/Watcher IPC Types
export interface RunAgentTrajectoryEvalInput {
  scenarioIds?: string[]
}

export interface DeleteCustomStrategyInput {
  strategyId: string
}

export interface ListResearchMemoryInput {
  symbol?: string
  market?: Market
  strategyLens?: StrategyLensId
  limit?: number
}

export interface ListDecisionSignalsInput {
  reportId?: string
  symbol?: string
  strategyLens?: StrategyLensId
  status?: DecisionSignalStatus
  action?: DecisionSignalAction
  limit?: number
}

export interface UpdateDecisionSignalStatusInput {
  id: string
  status: DecisionSignalStatus
  statusReason?: string | null
}

export interface EvaluateDecisionSignalOutcomesInput {
  asOfDate?: string
  signalIds?: string[]
  neutralBandBps?: number
}

export interface EvaluateDecisionSignalOutcomesResult {
  evaluatedSignalsCount: number
  updatedHorizonsCount: number
  expiredSignalsCount: number
  asOfDate: string
}

export interface GetDecisionSignalStatsInput {
  strategyLens?: StrategyLensId
  includeArchived?: boolean
}

export interface GetAnnualAttributionInput {
  period?: AnnualAttributionPeriod
  scope?: ViewScope
  groupScopeKey?: string
  asOfDate?: string
  usDividendWithholdingRateBps?: number
  rebalanceLookbackDays?: number
}

// v1.7.0 Custom Strategy Backtesting & Cross-Asset Macro Context Request / Response Types
export interface GetCrossAssetContextInput {
  market?: Market
  sector?: string
  assetClass?: AssetClass
  forceRefresh?: boolean
  includeNewsflash?: boolean
  newsflashScope?: MarketNewsflashScope
  newsflashLimit?: number
}

export type GetCrossAssetContextResult = CrossAssetContextResult & {
  marketNewsflash?: MarketNewsflashItem[]
}

export interface ListWealthGoalsInput {
  includeArchived?: boolean
  asOfDate?: string
}

export interface ListContributionLimitsInput {
  taxYear?: number
}

export interface ListSipPlansInput {
  activeOnly?: boolean
}

export interface GetAfterTaxIncomeForecastInput {
  asOfDate?: string
}

export interface GetPortfolioXrayInput {
  scope?: ViewScope
  groupScopeKey?: string
  asOfDate?: string
}

export interface GetWealthCorrelationMatrixInput {
  scope?: ViewScope
  groupScopeKey?: string
  asOfDate?: string
}

export interface GetFeesDragSummaryInput {
  scope?: ViewScope
  groupScopeKey?: string
  fromDate?: string
  toDate?: string
  asOfDate?: string
}

export interface ListCopilotThreadsInput {
  limit?: number
}

export interface GetCopilotMessagesInput {
  threadId: string
}

export interface DeleteCopilotThreadInput {
  threadId: string
}

export type {
  AgentGuardrailConsistency,
  AgentRunTelemetry,
  AgentStreamEvent,
  AgentStreamEventKind,
  AgentStreamEventPhase,
  AgentTrajectoryEvalSuiteResult,
  AgentTrajectoryScenarioResult,
  AppUpdateDownloadState,
  AppUpdateInstallResult,
  AppUpdateSettings,
  AppUpdateStateSnapshot,
  AppUpdateStatus,
  BackupDrillSourceKind,
  BackupSandboxDrillResult,
  BindableAgentProviderId,
  BindLocalAgentCliInput,
  BindLocalAgentCliResult,
  BrokerNormalizedOptionPosition,
  BrokerOptionPutCall,
  BrokerOptionSide,
  BrokerOptionStrategyHint,
  BrokerParsedCashBalance,
  BrokerParsedPosition,
  BrokerParsedTransaction,
  BrokerReconciliationCashDiff,
  BrokerReconciliationPositionDiff,
  BrokerReconciliationTxItem,
  BrokerSyncCommitInput,
  BrokerSyncCommitResult,
  BrokerSyncConnectionStatus,
  BrokerSyncPreviewResult,
  BrokerSyncProviderId,
  BrokerSyncStatusSnapshot,
  BrokerWatcherStatusSnapshot,
  BrokerLiveAuditRecord,
  BrokerLiveConfigSnapshot,
  BrokerLiveExecutionReceipt,
  BrokerLiveQuote,
  BrokerLiveSnapshot,
  BrokerOptionChainSnapshot,
  BrokerOrderIntentInput,
  BrokerOrderWhatIfPreview,
  BrokerPendingTradeApproval,
  BrokerPriceHistoryBar,
  BrokerPriceHistoryInterval,
  BrokerPriceHistoryResponse,
  BrokerReadableFeedSnapshot,
  BrokerReadableScopesConfig,
  FetchBrokerReadableFeedInput,
  GetBrokerLiveQuotesInput,
  GetBrokerLiveSnapshotInput,
  GetBrokerOptionChainInput,
  GetBrokerPriceHistoryInput,
  UpdateBrokerReadOnlyLockInput,
  UpdateBrokerReadableScopesInput,
  IbkrGatewayTestResult,
  IbkrGatewayTickleResult,
  ListBrokerLiveAuditInput,
  PendingIbkrReplyChallenge,
  RequestLiveTradeApprovalInput,
  RequestLiveTradeApprovalResult,
  ResolveIbkrOrderReplyInput,
  ResolveLiveTradeApprovalInput,
  UpdateIbkrGatewayConfigInput,
  CandlestickPatternEvidence,
  CandlestickPatternId,
  CapitalFlowSnapshot,
  CapitalFlowStatus,
  CatalystOverallTone,
  CatalystSentimentSummary,
  CrossAssetContextInput,
  CrossAssetContextResult,
  CrossAssetFactorDirection,
  CrossAssetFactorId,
  CrossAssetFactorSignal,
  CrossAssetMacroRegime,
  CrossAssetMetricInput,
  CustomStrategyBacktestEquityPoint,
  CustomStrategyBacktestExecutionMode,
  CustomStrategyBacktestExitReason,
  CustomStrategyBacktestInput,
  CustomStrategyBacktestResult,
  CustomStrategyBacktestSummary,
  CustomStrategyBacktestTrade,
  CustomStrategyDefinition,
  CustomStrategyEvaluation,
  CustomStrategyListResult,
  CustomStrategyMetric,
  CustomStrategyOperator,
  CustomStrategyOverfitRisk,
  CustomStrategyRule,
  CustomStrategyWalkForwardReport,
  CustomStrategyWalkForwardSegment,
  DeclarativeStrategyEvaluation,
  DeclarativeStrategyId,
  DecisionSignalRecord,
  DecisionSignalStatsResult,
  DeleteCustomStrategyResult,
  DetectedAgentProvider,
  EmergencyKitExportInput,
  EmergencyKitExportResult,
  EtfRotationRequest,
  EtfRotationResult,
  EvaluateAutoRulesInput,
  EvaluateAutoRulesResult,
  ExecutionOrderRecord,
  ExportCustomStrategiesInput,
  ExportCustomStrategiesResult,
  FirstradeDropFolderEvent,
  FirstradeDropFolderExt,
  FirstradeWatcherStatus,
  FourBucketLiquidityResult,
  GetGlobalMarketTrendsInput,
  GetSymbolCatalystsInput,
  GithubUpdateCheckResult,
  GlobalMarketIndexTrendItem,
  GlobalMarketIndexTrendPoint,
  GlobalMarketTrendsSnapshot,
  ApplyStockSplitInput,
  ApplyStockSplitResponse,
  TrayActionType,
  ImportCustomStrategiesInput,
  ImportCustomStrategiesResult,
  InstrumentDataQualityCard,
  InstrumentIdentity,
  InstrumentStrategiesAndPatternsResult,
  InstrumentType,
  KolSimulationInput,
  KolSimulationResult,
  LocalAgentConfigRecord,
  MarketBreadthAndSectorsSnapshot,
  MarketDataQualityStatus,
  MarketDataQualitySummary,
  MarketNewsflashItem,
  MarketNewsflashResponse,
  MarketNewsflashScope,
  MarketNewsflashSourceId,
  MarketStructureBreadthStats,
  McpActionAuditRecord,
  McpApprovalStatus,
  McpPendingApprovalRecord,
  MergedDeclarativeStrategyDefinition,
  MultiLensAction,
  MultiLensArbitrationInput,
  MultiLensBearPerspective,
  MultiLensBullPerspective,
  MultiLensDisagreementLevel,
  MultiLensDisagreementPoint,
  MultiLensRiskOverride,
  MultiLensRiskOverrideRuleId,
  MultiLensRiskOverrideSeverity,
  MultiLensRiskPerspective,
  MultiLensStance,
  MultiLensSynthesis,
  PickCustomAgentCliResult,
  PickEncryptedBackupFileResult,
  PortfolioRiskExposureResult,
  PrewarmFunnelUniverseInput,
  PrewarmFunnelUniverseResult,
  ReconciliationLockRecord,
  ReconciliationStatusResult,
  ResearchArtifactRecord,
  ResearchSessionDetail,
  ResearchSessionMessageRecord,
  ResearchSessionRecord,
  ResolvedInstrumentMatch,
  RunCustomStrategyBacktestInput,
  RunCustomStrategyBacktestRequest,
  SchwabOAuthCallbackEvent,
  SchwabOAuthCallbackListenerStatus,
  SchwabOAuthListenerMode,
  ScreeningFunnelCandidate,
  ScreeningFunnelRequest,
  ScreeningFunnelResult,
  ScreeningFunnelTier,
  SectorBoardRankingItem,
  SetFirstradeWatcherInput,
  SetReconciliationLockInput,
  ShareCardRequestInput,
  ShareCardWhitelistPayload,
  SignalReassessmentItem,
  StartSchwabOAuthCallbackListenerInput,
  StartSchwabOAuthCallbackListenerResult,
  StrategyCalibrationAndReassessmentResult,
  StrategyCredibilityBucket,
  StrategyCredibilitySummary,
  StrategyDefinitionSource,
  StressAndCorrelationBundle,
  StressScenarioId,
  StressShockConfig,
  SymbolCatalystCategory,
  SymbolCatalystItem,
  SymbolCatalystResponse,
  SymbolCatalystSentimentHint,
  SymbolCatalystStatus,
  SymbolFollowUpRequest,
  SymbolFollowUpResult,
  SyncMirrorMode,
  SyncMirrorSettingsRecord,
  SyncMirrorStatusResult,
  SyncPullResult,
  SyncPushResult,
  UpdateBrokerSyncConfigInput,
  UpdateLocalAgentConfigInput,
  UpdateMcpSettingsInput,
  UpdateOcrSettingsInput,
  UpdateRedactedWebhookConfigInput,
  UpdateSyncMirrorSettingsInput,
  ExecuteNlDraftActionsInput,
  ExecuteNlDraftActionsResult,
  McpDomainPermissions,
  OllamaModelInfo,
  OllamaModelsListResult,
  ParseNlActionsInput,
  ParseNlActionsResult,
  ParsedNlActionDraft,
  RedactedWebhookBriefInput,
  RedactedWebhookConfigRecord,
  RedactedWebhookProvider,
  RedactedWebhookSendResult,
  ResearchDebateRound,
  ResearchInvalidationTrigger,
  EditLedgerActivityInput,
  EditLedgerActivityResult,
  GetReturnCalendarInput,
  ReturnCalendarDayItem,
  ReturnCalendarExtremeDay,
  ReturnCalendarMonthItem,
  ReturnCalendarMonthSummary,
  ReturnCalendarResult,
  ReturnCalendarYearSummary,
  SanitizedRedactedWebhookPayload,
  SymbolThesisDriftPoint,
  SymbolThesisDriftResult,
  UsSectorPresetId,
  WalkForwardSplitSummary,
  WatchlistNextActionItem,
  WaterfallAndHealthBundle
}

// ---------------------------------------------------------------------------
// Channel -> Request / Response Contract Map (v0.2 Single Source of Truth)
// ---------------------------------------------------------------------------

export interface IpcContractMap {
  [IPC_CHANNELS.APP_GET_LOCALE]: { request: undefined; response: LocaleState }
  [IPC_CHANNELS.APP_SET_LOCALE]: { request: LocalePreference; response: LocaleState }
  [IPC_CHANNELS.CSV_PICK_AND_PREVIEW]: {
    request: PickAndPreviewCsvInput | undefined
    response: PickAndPreviewCsvResponse
  }
  [IPC_CHANNELS.CSV_PREVIEW_PASTE]: {
    request: PreviewPasteCsvInput
    response: PreviewPasteCsvResponse
  }
  [IPC_CHANNELS.CSV_REVALIDATE_PREVIEW]: {
    request: RevalidateCsvPreviewInput
    response: RevalidateCsvPreviewResponse
  }
  [IPC_CHANNELS.CSV_COMMIT_IMPORT]: {
    request: CsvCommitImportInput
    response: { importedCount: number; skippedCount: number }
  }
  [IPC_CHANNELS.CSV_EXPORT_LEDGER]: {
    request: ListEventsFilter | undefined
    response: { filePath: string; rowCount: number }
  }
  [IPC_CHANNELS.IMPORT_RULES_LIST]: {
    request: ListImportRulesInput | undefined
    response: ImportRuleRecord[]
  }
  [IPC_CHANNELS.IMPORT_RULES_CREATE]: {
    request: CreateImportRuleInput
    response: ImportRuleRecord
  }
  [IPC_CHANNELS.IMPORT_RULES_UPDATE]: {
    request: UpdateImportRuleInput
    response: ImportRuleRecord
  }
  [IPC_CHANNELS.IMPORT_RULES_DELETE]: {
    request: { id: string }
    response: { deleted: boolean }
  }
  [IPC_CHANNELS.CHECKIN_GET_DRAFT]: {
    request: GetQuickCheckinDraftInput | undefined
    response: QuickCheckinDraft
  }
  [IPC_CHANNELS.CHECKIN_COMMIT_BATCH]: {
    request: QuickCheckinCommitInput
    response: QuickCheckinCommitResult
  }
  [IPC_CHANNELS.INSTRUMENTS_LIST]: {
    request: ListInstrumentsInput | undefined
    response: InstrumentRecord[]
  }
  [IPC_CHANNELS.INSTRUMENTS_LIST_OBSERVATIONS]: {
    request: ListInstrumentObservationsInput | undefined
    response: PriceObservationRecord[]
  }
  [IPC_CHANNELS.BENCHMARKS_LIST]: {
    request: ListBenchmarksInput | undefined
    response: BenchmarkDefinitionRecord[]
  }
  [IPC_CHANNELS.BENCHMARKS_CREATE_BLEND]: {
    request: CreateBlendBenchmarkInput
    response: BenchmarkDefinitionRecord
  }
  [IPC_CHANNELS.BENCHMARKS_DELETE]: {
    request: { id: string }
    response: { deleted: boolean }
  }
  [IPC_CHANNELS.BENCHMARKS_IMPORT_POINTS]: {
    request: ImportBenchmarkPointsInput
    response: ImportBenchmarkPointsResult
  }
  [IPC_CHANNELS.BENCHMARKS_REFRESH]: {
    request: RefreshBenchmarksInput | undefined
    response: BenchmarkRefreshResult
  }
  [IPC_CHANNELS.ANALYTICS_GET_BENCHMARK_COMPARISON]: {
    request: GetBenchmarkComparisonInput
    response: BenchmarkComparisonResult
  }
  [IPC_CHANNELS.ANALYTICS_GET_BUY_AND_HOLD]: {
    request: GetBuyAndHoldInput | undefined
    response: BuyAndHoldComparisonResult
  }
  [IPC_CHANNELS.ANALYTICS_GET_HEATMAP_AND_RISK]: {
    request: GetHeatmapAndRiskInput | undefined
    response: HeatmapAndRiskResult
  }
  [IPC_CHANNELS.ANALYTICS_GET_CONTRIBUTIONS]: {
    request: GetHoldingContributionsInput | undefined
    response: HoldingContributionResult
  }
  [IPC_CHANNELS.ANALYTICS_GET_SANKEY_AND_XRAY]: {
    request: GetSankeyAndXrayInput | undefined
    response: SankeyAndXrayResult
  }
  [IPC_CHANNELS.ANALYTICS_GET_ASSET_REVIEW]: {
    request: GetAssetReviewInput
    response: AssetReviewDrawerData
  }
  [IPC_CHANNELS.INCOME_GET_CALENDAR]: {
    request: GetIncomeCalendarInput | undefined
    response: IncomeCalendarResult
  }
  [IPC_CHANNELS.INCOME_CREATE_ANNOUNCEMENT]: {
    request: CreateIncomeAnnouncementInput
    response: IncomeAnnouncementRecord
  }
  [IPC_CHANNELS.INCOME_DELETE_ANNOUNCEMENT]: {
    request: { id: string }
    response: { deleted: boolean }
  }
  [IPC_CHANNELS.INCOME_RECORD_TAX_ADJUSTMENT]: {
    request: RecordTaxAdjustmentInput
    response: LedgerEventWithEntries
  }
  [IPC_CHANNELS.TAXONOMY_LIST]: {
    request: undefined
    response: TaxonomyOverviewResult
  }
  [IPC_CHANNELS.TAXONOMY_CREATE_DIMENSION]: {
    request: CreateTaxonomyDimensionInput
    response: TaxonomyDimensionRecord
  }
  [IPC_CHANNELS.TAXONOMY_CREATE_NODE]: {
    request: CreateTaxonomyNodeInput
    response: TaxonomyNodeRecord
  }
  [IPC_CHANNELS.TAXONOMY_SET_ASSIGNMENTS]: {
    request: SetAssetTaxonomyAssignmentsInput
    response: AssetTaxonomyAssignmentRecord[]
  }
  [IPC_CHANNELS.TAXONOMY_GET_BREAKDOWN]: {
    request: GetTaxonomyBreakdownInput
    response: TaxonomyBreakdownResult
  }
  [IPC_CHANNELS.TAXONOMY_SIMULATE_REBALANCE]: {
    request: TaxonomyRebalanceInput
    response: TaxonomyRebalanceResult
  }
  [IPC_CHANNELS.WATCHLIST_LIST]: {
    request: undefined
    response: WatchlistItemRecord[]
  }
  [IPC_CHANNELS.WATCHLIST_ADD]: {
    request: CreateWatchlistItemInput
    response: WatchlistItemRecord
  }
  [IPC_CHANNELS.WATCHLIST_UPDATE]: {
    request: UpdateWatchlistItemInput
    response: WatchlistItemRecord
  }
  [IPC_CHANNELS.WATCHLIST_REMOVE]: {
    request: { id: string }
    response: { deleted: boolean }
  }
  [IPC_CHANNELS.WATCHLIST_REFRESH_QUOTES]: {
    request: RefreshWatchlistQuotesInput | undefined
    response: WatchlistRefreshResult
  }
  [IPC_CHANNELS.LOOKTHROUGH_LIST_DISCLOSURES]: {
    request: ListFundDisclosuresInput | undefined
    response: FundDisclosureRecord[]
  }
  [IPC_CHANNELS.LOOKTHROUGH_IMPORT_DISCLOSURE]: {
    request: ImportFundDisclosureInput
    response: FundDisclosureRecord
  }
  [IPC_CHANNELS.LOOKTHROUGH_REFRESH_FUND]: {
    request: RefreshFundDisclosureInput
    response: FundDisclosureRefreshResult
  }
  [IPC_CHANNELS.LOOKTHROUGH_COMPUTE]: {
    request: ComputeLookthroughRequestInput | undefined
    response: LookthroughResult
  }
  // v0.5 (Schema v6)
  [IPC_CHANNELS.INTEL_LIST_FEEDS]: {
    request: undefined
    response: IntelFeedSourceRecord[]
  }
  [IPC_CHANNELS.INTEL_ADD_CUSTOM_FEED]: {
    request: AddCustomIntelFeedInput
    response: IntelFeedSourceRecord
  }
  [IPC_CHANNELS.INTEL_TOGGLE_FEED]: {
    request: ToggleIntelFeedInput
    response: IntelFeedSourceRecord
  }
  [IPC_CHANNELS.INTEL_DELETE_FEED]: {
    request: { id: string }
    response: { deleted: boolean }
  }
  [IPC_CHANNELS.INTEL_REFRESH_FEEDS]: {
    request: RefreshIntelFeedsInput | undefined
    response: RefreshIntelFeedsResult
  }
  [IPC_CHANNELS.INTEL_LIST_ITEMS]: {
    request: ListIntelItemsInput | undefined
    response: IntelItemRecord[]
  }
  [IPC_CHANNELS.KOL_LIST_PORTFOLIOS]: {
    request: undefined
    response: KolPortfolioRecord[]
  }
  [IPC_CHANNELS.KOL_IMPORT_CUSTOM]: {
    request: ImportCustomKolInput
    response: KolPortfolioRecord
  }
  [IPC_CHANNELS.KOL_DELETE_PORTFOLIO]: {
    request: { id: string }
    response: { deleted: boolean }
  }
  [IPC_CHANNELS.KOL_REFRESH_13F]: {
    request: Refresh13fInput | undefined
    response: Refresh13fResult
  }
  [IPC_CHANNELS.KOL_SIMULATE]: {
    request: KolSimulationInput
    response: KolSimulationResult
  }
  [IPC_CHANNELS.SHARE_GET_CARD_PAYLOAD]: {
    request: ShareCardRequestInput | undefined
    response: ShareCardWhitelistPayload
  }
  [IPC_CHANNELS.OCR_GET_SETTINGS]: {
    request: undefined
    response: OcrSettingsRecord
  }
  [IPC_CHANNELS.OCR_UPDATE_SETTINGS]: {
    request: UpdateOcrSettingsInput
    response: OcrSettingsRecord
  }
  [IPC_CHANNELS.OCR_PICK_AND_PARSE_IMAGE]: {
    request: PickAndParseOcrImageInput | undefined
    response: OcrParseResult
  }
  [IPC_CHANNELS.MCP_GET_STATUS]: {
    request: undefined
    response: McpGetStatusResponse
  }
  [IPC_CHANNELS.MCP_UPDATE_SETTINGS]: {
    request: UpdateMcpSettingsInput
    response: McpGetStatusResponse
  }
  [IPC_CHANNELS.MCP_ROTATE_TOKEN]: {
    request: undefined
    response: McpRotateTokenResult
  }
  [IPC_CHANNELS.EMERGENCY_EXPORT_KIT]: {
    request: EmergencyKitExportInput
    response: EmergencyKitExportResult
  }
  [IPC_CHANNELS.EMERGENCY_VERIFY_KIT]: {
    request: VerifyEmergencyKitInput
    response: VerifyEmergencyKitResult
  }
  // v0.7
  [IPC_CHANNELS.RECONCILIATION_LIST_LOCKS]: {
    request: ListReconciliationLocksInput | undefined
    response: ReconciliationLockRecord[]
  }
  [IPC_CHANNELS.RECONCILIATION_SET_LOCK]: {
    request: SetReconciliationLockInput
    response: ReconciliationLockRecord
  }
  [IPC_CHANNELS.RECONCILIATION_DELETE_LOCK]: {
    request: { id: string }
    response: { deleted: boolean }
  }
  [IPC_CHANNELS.RECONCILIATION_GET_STATUS]: {
    request: GetReconciliationStatusInput | undefined
    response: ReconciliationStatusResult
  }
  [IPC_CHANNELS.ANALYTICS_GET_WATERFALL_AND_HEALTH]: {
    request: GetWaterfallAndHealthInput | undefined
    response: WaterfallAndHealthBundle
  }
  [IPC_CHANNELS.ANALYTICS_GET_FOUR_BUCKETS]: {
    request: GetFourBucketsInput | undefined
    response: FourBucketLiquidityResult
  }
  [IPC_CHANNELS.ANALYTICS_GET_RISK_EXPOSURE]: {
    request: GetRiskExposureInput | undefined
    response: PortfolioRiskExposureResult
  }
  [IPC_CHANNELS.BACKUP_RUN_SANDBOX_DRILL]: {
    request: RunBackupSandboxDrillInput
    response: BackupSandboxDrillResult
  }
  [IPC_CHANNELS.BACKUP_GET_LAST_DRILL]: {
    request: undefined
    response: BackupSandboxDrillResult | null
  }
  [IPC_CHANNELS.BACKUP_PICK_ENCRYPTED_FILE]: {
    request: undefined
    response: PickEncryptedBackupFileResult
  }
  [IPC_CHANNELS.APP_CHECK_GITHUB_UPDATE]: {
    request: CheckGithubUpdateInput | undefined
    response: GithubUpdateCheckResult
  }
  [IPC_CHANNELS.APP_OPEN_RELEASE_URL]: {
    request: OpenGithubReleaseUrlInput
    response: { opened: boolean }
  }
  [IPC_CHANNELS.AGENT_GET_CONFIG]: {
    request: undefined
    response: LocalAgentConfigRecord
  }
  [IPC_CHANNELS.AGENT_UPDATE_CONFIG]: {
    request: UpdateLocalAgentConfigInput
    response: LocalAgentConfigRecord
  }
  [IPC_CHANNELS.AGENT_PICK_CUSTOM_CLI]: {
    request: undefined
    response: PickCustomAgentCliResult
  }
  [IPC_CHANNELS.AGENT_CLEAR_CUSTOM_CLI]: {
    request: undefined
    response: LocalAgentConfigRecord
  }
  [IPC_CHANNELS.AGENT_DETECT_PROVIDERS]: {
    request: undefined
    response: DetectedAgentProvider[]
  }
  [IPC_CHANNELS.AGENT_BUILD_CONTEXT_PACK]: {
    request: BuildAgentContextPackInput | undefined
    response: BuildAgentContextPackResult
  }
  [IPC_CHANNELS.AGENT_RUN_LOCAL_ANALYSIS]: {
    request: RunLocalAgentAnalysisInput | undefined
    response: RunLocalAgentAnalysisResult
  }
  [IPC_CHANNELS.AGENT_CANCEL_RUN]: {
    request: CancelLocalAgentRunInput | undefined
    response: CancelLocalAgentRunResult
  }
  [IPC_CHANNELS.AGENT_IMPORT_MANUAL_RESULT]: {
    request: ImportManualAgentResultInput
    response: RunLocalAgentAnalysisResult
  }
  [IPC_CHANNELS.AGENT_LIST_REPORTS]: {
    request: ListResearchReportsInput | undefined
    response: ResearchArtifactRecord[]
  }
  [IPC_CHANNELS.AGENT_GET_REPORT]: {
    request: { id: string }
    response: ResearchArtifactRecord | null
  }
  [IPC_CHANNELS.AGENT_DELETE_REPORT]: {
    request: { id: string }
    response: { deleted: boolean }
  }
  [IPC_CHANNELS.AGENT_LIST_SIGNALS]: {
    request: ListDecisionSignalsInput | undefined
    response: DecisionSignalRecord[]
  }
  [IPC_CHANNELS.AGENT_UPDATE_SIGNAL_STATUS]: {
    request: UpdateDecisionSignalStatusInput
    response: DecisionSignalRecord
  }
  [IPC_CHANNELS.AGENT_EVALUATE_OUTCOMES]: {
    request: EvaluateDecisionSignalOutcomesInput | undefined
    response: EvaluateDecisionSignalOutcomesResult
  }
  [IPC_CHANNELS.AGENT_GET_SIGNAL_STATS]: {
    request: GetDecisionSignalStatsInput | undefined
    response: DecisionSignalStatsResult
  }
  [IPC_CHANNELS.WATCHLIST_GET_NEXT_ACTIONS]: {
    request: undefined
    response: WatchlistNextActionItem[]
  }
  [IPC_CHANNELS.BENCHMARKS_PULSE]: {
    request: undefined
    response: BenchmarkPulseItem[]
  }
  [IPC_CHANNELS.DOSSIER_GET]: {
    request: InstrumentDossierRequest
    response: InstrumentDossierData
  }
  [IPC_CHANNELS.DIAGNOSTICS_CAPABILITY]: {
    request: undefined
    response: DataCapabilityOverview
  }
  [IPC_CHANNELS.DIAGNOSTICS_RUN_DOCTOR]: {
    request: RunSystemDoctorInput | undefined
    response: SystemDoctorReport
  }
  [IPC_CHANNELS.MARKET_CACHE_STATUS]: {
    request: undefined
    response: MarketCacheStatus
  }
  [IPC_CHANNELS.MARKET_CACHE_SYNC_SYMBOL]: {
    request: SyncSymbolOhlcvInput
    response: SyncSymbolOhlcvResult
  }
  [IPC_CHANNELS.MARKET_CACHE_GET_INDICATORS]: {
    request: GetOhlcvIndicatorsInput
    response: OhlcvWithIndicatorsResult
  }
  [IPC_CHANNELS.MARKET_CACHE_REBUILD]: {
    request: undefined
    response: MarketCacheStatus
  }
  [IPC_CHANNELS.MARKET_REGIME_GET]: {
    request: undefined
    response: MarketRegimeSnapshot
  }
  [IPC_CHANNELS.RESEARCH_MEMORY_LIST]: {
    request: ListResearchMemoryInput | undefined
    response: ResearchMemoryRecord[]
  }
  [IPC_CHANNELS.PRETRADE_SIMULATE]: {
    request: PreTradeImpactRequest
    response: PreTradeImpactResult
  }
  [IPC_CHANNELS.QUANT_SCREEN_UNIVERSE]: {
    request: QuantScreenerRequest | undefined
    response: QuantScreenerResult
  }
  [IPC_CHANNELS.QUANT_ETF_ROTATION]: {
    request: EtfRotationRequest | undefined
    response: EtfRotationResult
  }
  [IPC_CHANNELS.QUANT_RUN_BACKTEST]: {
    request: QuantBacktestRequest
    response: QuantBacktestResult
  }
  [IPC_CHANNELS.BEHAVIOR_GET_REVIEW]: {
    request: TradingBehaviorReviewRequest | undefined
    response: TradingBehaviorReviewResult
  }
  [IPC_CHANNELS.MARKET_CACHE_SYNC_BATCH]: {
    request: BatchOhlcvSyncInput | undefined
    response: BatchOhlcvSyncResult
  }
  [IPC_CHANNELS.SHORTTERM_GET_CHIP]: {
    request: { symbol: string; market: Market; adjMode?: OhlcvAdjustmentMode; bucketCount?: number }
    response: ChipDistributionResult
  }
  [IPC_CHANNELS.SHORTTERM_REFRESH_SENTIMENT]: {
    request: { tradeDate?: string } | undefined
    response: ShortTermSentimentSnapshot
  }
  [IPC_CHANNELS.SHORTTERM_GET_SENTIMENT]: {
    request: undefined
    response: ShortTermSentimentSnapshot | null
  }
  [IPC_CHANNELS.EXECUTION_GET_STATE]: {
    request: undefined
    response: AutoExecutionStateSnapshot
  }
  [IPC_CHANNELS.EXECUTION_UPDATE_CONFIG]: {
    request: UpdateExecutionConfigInput
    response: AutoExecutionStateSnapshot
  }
  [IPC_CHANNELS.EXECUTION_TOGGLE_KILL_SWITCH]: {
    request: { active: boolean; reason?: string }
    response: AutoExecutionStateSnapshot
  }
  [IPC_CHANNELS.EXECUTION_UPSERT_RULE]: {
    request: UpsertAutoOrderRuleInput
    response: AutoOrderRuleRecord
  }
  [IPC_CHANNELS.EXECUTION_DELETE_RULE]: {
    request: { id: string }
    response: { deleted: boolean }
  }
  [IPC_CHANNELS.EXECUTION_EVALUATE_RULES]: {
    request: EvaluateAutoRulesInput | undefined
    response: EvaluateAutoRulesResult
  }
  [IPC_CHANNELS.EXECUTION_PLACE_ORDER]: {
    request: PlaceExecutionOrderInput
    response: ExecutionOrderRecord
  }
  [IPC_CHANNELS.EXECUTION_CONFIRM_ORDER]: {
    request: { orderId: string; approve: boolean; note?: string }
    response: ExecutionOrderRecord
  }
  [IPC_CHANNELS.EXECUTION_CANCEL_ORDER]: {
    request: { orderId: string }
    response: ExecutionOrderRecord
  }
  [IPC_CHANNELS.EXECUTION_RESET_PAPER]: {
    request: { initialCashMinor?: number } | undefined
    response: AutoExecutionStateSnapshot
  }
  [IPC_CHANNELS.FUNDAMENTALS_GET]: {
    request: { symbol: string; market: Market; forceRefresh?: boolean }
    response: FundamentalsSnapshotRecord
  }
  [IPC_CHANNELS.MACRO_RISK_GET]: {
    request: { forceRefresh?: boolean } | undefined
    response: MacroRiskIndicatorsSnapshot
  }
  [IPC_CHANNELS.AGENT_ASK_SYMBOL_FOLLOWUP]: {
    request: SymbolFollowUpRequest
    response: SymbolFollowUpResult
  }
  [IPC_CHANNELS.AGENT_BIND_CLAUDE_CLI]: {
    request: undefined
    response: BindClaudeCliResult
  }
  [IPC_CHANNELS.OCR_IMPORT_WATCHLIST_TEXT]: {
    request: OcrWatchlistBatchImportRequest
    response: OcrWatchlistBatchImportResult
  }
  [IPC_CHANNELS.APP_UPDATE_GET_STATE]: {
    request: undefined
    response: AppUpdateStateSnapshot
  }
  [IPC_CHANNELS.APP_UPDATE_SET_SETTINGS]: {
    request: UpdateAppUpdateSettingsInput
    response: AppUpdateStateSnapshot
  }
  [IPC_CHANNELS.APP_UPDATE_DOWNLOAD]: {
    request: DownloadAppUpdateInput | undefined
    response: AppUpdateStateSnapshot
  }
  [IPC_CHANNELS.APP_UPDATE_INSTALL]: {
    request: InstallAppUpdateInput | undefined
    response: AppUpdateInstallResult
  }
  [IPC_CHANNELS.AGENT_BIND_PROVIDER_CLI]: {
    request: BindLocalAgentCliInput
    response: BindLocalAgentCliResult
  }
  [IPC_CHANNELS.CAPITAL_FLOW_GET]: {
    request: GetCapitalFlowInput
    response: CapitalFlowSnapshot
  }
  [IPC_CHANNELS.INSTRUMENTS_RESOLVE_QUERY]: {
    request: ResolveInstrumentQueryInput
    response: ResolvedInstrumentMatch[]
  }
  [IPC_CHANNELS.MARKET_DATA_QUALITY_GET]: {
    request: GetMarketDataQualityInput
    response: InstrumentDataQualityCard
  }
  [IPC_CHANNELS.MCP_LIST_PENDING_APPROVALS]: {
    request: undefined
    response: McpPendingApprovalRecord[]
  }
  [IPC_CHANNELS.MCP_RESOLVE_APPROVAL]: {
    request: ResolveMcpApprovalInput
    response: McpPendingApprovalRecord
  }
  [IPC_CHANNELS.MCP_LIST_ACTION_AUDIT]: {
    request: ListMcpActionAuditInput | undefined
    response: McpActionAuditRecord[]
  }
  [IPC_CHANNELS.RESEARCH_SESSIONS_LIST]: {
    request: ListResearchSessionsInput | undefined
    response: ResearchSessionRecord[]
  }
  [IPC_CHANNELS.RESEARCH_SESSIONS_GET]: {
    request: GetResearchSessionInput
    response: ResearchSessionDetail | null
  }
  [IPC_CHANNELS.RESEARCH_SESSIONS_DELETE]: {
    request: DeleteResearchSessionInput
    response: { deleted: boolean }
  }
  [IPC_CHANNELS.STRATEGIES_EVALUATE_INSTRUMENT]: {
    request: EvaluateInstrumentStrategiesInput
    response: InstrumentStrategiesAndPatternsResult
  }
  [IPC_CHANNELS.STRATEGIES_GET_CALIBRATION_AND_REASSESS]: {
    request: undefined
    response: StrategyCalibrationAndReassessmentResult
  }
  [IPC_CHANNELS.MARKET_BREADTH_SECTORS_GET]: {
    request: GetMarketBreadthSectorsInput | undefined
    response: MarketBreadthAndSectorsSnapshot
  }
  [IPC_CHANNELS.QUANT_RUN_SCREENING_FUNNEL]: {
    request: ScreeningFunnelRequest | undefined
    response: ScreeningFunnelResult
  }
  [IPC_CHANNELS.BROKER_SYNC_GET_STATUS]: {
    request: undefined
    response: BrokerSyncStatusSnapshot
  }
  [IPC_CHANNELS.BROKER_SYNC_UPDATE_CONFIG]: {
    request: UpdateBrokerSyncConfigInput
    response: BrokerSyncStatusSnapshot
  }
  [IPC_CHANNELS.BROKER_SYNC_PICK_DROP_FOLDER]: {
    request: undefined
    response: PickBrokerDropFolderResult
  }
  [IPC_CHANNELS.BROKER_SYNC_FETCH_PREVIEW]: {
    request: FetchBrokerSyncPreviewInput
    response: BrokerSyncPreviewResult
  }
  [IPC_CHANNELS.BROKER_SYNC_COMMIT_PREVIEW]: {
    request: BrokerSyncCommitInput
    response: BrokerSyncCommitResult
  }
  [IPC_CHANNELS.BROKER_SYNC_BUILD_SCHWAB_AUTH_URL]: {
    request: BuildSchwabAuthUrlInput | undefined
    response: BuildSchwabAuthUrlResult
  }
  [IPC_CHANNELS.AGENT_RUN_TRAJECTORY_EVAL]: {
    request: RunAgentTrajectoryEvalInput | undefined
    response: AgentTrajectoryEvalSuiteResult
  }
  [IPC_CHANNELS.QUANT_PREWARM_FUNNEL_UNIVERSE]: {
    request: PrewarmFunnelUniverseInput | undefined
    response: PrewarmFunnelUniverseResult
  }
  [IPC_CHANNELS.QUANT_LIST_CUSTOM_STRATEGIES]: {
    request: undefined
    response: CustomStrategyListResult
  }
  [IPC_CHANNELS.QUANT_IMPORT_CUSTOM_STRATEGIES]: {
    request: ImportCustomStrategiesInput
    response: ImportCustomStrategiesResult
  }
  [IPC_CHANNELS.QUANT_DELETE_CUSTOM_STRATEGY]: {
    request: DeleteCustomStrategyInput
    response: DeleteCustomStrategyResult
  }
  [IPC_CHANNELS.QUANT_EXPORT_CUSTOM_STRATEGIES]: {
    request: ExportCustomStrategiesInput | undefined
    response: ExportCustomStrategiesResult
  }
  [IPC_CHANNELS.INTEL_GET_SYMBOL_CATALYSTS]: {
    request: GetSymbolCatalystsInput
    response: SymbolCatalystResponse
  }
  [IPC_CHANNELS.BROKER_SYNC_START_SCHWAB_LISTENER]: {
    request: StartSchwabOAuthCallbackListenerInput | undefined
    response: StartSchwabOAuthCallbackListenerResult
  }
  [IPC_CHANNELS.BROKER_SYNC_STOP_SCHWAB_LISTENER]: {
    request: undefined
    response: SchwabOAuthCallbackListenerStatus
  }
  [IPC_CHANNELS.BROKER_SYNC_SET_FIRSTRADE_WATCHER]: {
    request: SetFirstradeWatcherInput
    response: FirstradeWatcherStatus
  }
  [IPC_CHANNELS.BROKER_SYNC_GET_WATCHER_STATUS]: {
    request: undefined
    response: BrokerWatcherStatusSnapshot
  }
  [IPC_CHANNELS.ANALYTICS_GET_ANNUAL_ATTRIBUTION]: {
    request: GetAnnualAttributionInput | undefined
    response: AnnualAttributionReport
  }
  [IPC_CHANNELS.QUANT_RUN_CUSTOM_STRATEGY_BACKTEST]: {
    request: RunCustomStrategyBacktestInput
    response: CustomStrategyBacktestResult
  }
  [IPC_CHANNELS.INTEL_GET_CROSS_ASSET_CONTEXT]: {
    request: GetCrossAssetContextInput | undefined
    response: GetCrossAssetContextResult
  }
  [IPC_CHANNELS.MARKET_GET_GLOBAL_TRENDS]: {
    request: GetGlobalMarketTrendsInput | undefined
    response: GlobalMarketTrendsSnapshot
  }
  [IPC_CHANNELS.PORTFOLIO_APPLY_STOCK_SPLIT]: {
    request: ApplyStockSplitInput
    response: ApplyStockSplitResponse
  }
  [IPC_CHANNELS.WEALTH_LIST_ACTIVITIES]: {
    request: ListLedgerActivitiesInput | undefined
    response: ListLedgerActivitiesResult
  }
  [IPC_CHANNELS.WEALTH_BATCH_TAG_ACTIVITIES]: {
    request: BatchTagActivitiesInput
    response: BatchTagActivitiesResult
  }
  [IPC_CHANNELS.WEALTH_REVERSE_ACTIVITY]: {
    request: ReverseLedgerActivityInput
    response: LedgerEventWithEntries
  }
  [IPC_CHANNELS.WEALTH_EDIT_LEDGER_ACTIVITY]: {
    request: EditLedgerActivityInput
    response: EditLedgerActivityResult
  }
  [IPC_CHANNELS.WEALTH_GET_RETURN_CALENDAR]: {
    request: GetReturnCalendarInput | undefined
    response: ReturnCalendarResult
  }
  [IPC_CHANNELS.WEALTH_LIST_GOALS]: {
    request: ListWealthGoalsInput | undefined
    response: WealthGoalProgress[]
  }
  [IPC_CHANNELS.WEALTH_UPSERT_GOAL]: {
    request: UpsertWealthGoalInput
    response: WealthGoalRecord
  }
  [IPC_CHANNELS.WEALTH_DELETE_GOAL]: {
    request: { id: string }
    response: { deleted: boolean }
  }
  [IPC_CHANNELS.WEALTH_LIST_CONTRIBUTION_LIMITS]: {
    request: ListContributionLimitsInput | undefined
    response: ContributionLimitRecord[]
  }
  [IPC_CHANNELS.WEALTH_UPSERT_CONTRIBUTION_LIMIT]: {
    request: UpsertContributionLimitInput
    response: ContributionLimitRecord
  }
  [IPC_CHANNELS.WEALTH_DELETE_CONTRIBUTION_LIMIT]: {
    request: { id: string }
    response: { deleted: boolean }
  }
  [IPC_CHANNELS.WEALTH_LIST_SIP_PLANS]: {
    request: ListSipPlansInput | undefined
    response: SipPlanRecord[]
  }
  [IPC_CHANNELS.WEALTH_UPSERT_SIP_PLAN]: {
    request: UpsertSipPlanInput
    response: SipPlanRecord
  }
  [IPC_CHANNELS.WEALTH_DELETE_SIP_PLAN]: {
    request: { id: string }
    response: { deleted: boolean }
  }
  [IPC_CHANNELS.WEALTH_EXECUTE_SIP_PLAN_NOW]: {
    request: ExecuteSipPlanInput
    response: ExecuteSipPlanResult
  }
  [IPC_CHANNELS.WEALTH_LIST_DIVIDEND_TAX_RULES]: {
    request: undefined
    response: DividendTaxRuleRecord[]
  }
  [IPC_CHANNELS.WEALTH_UPSERT_DIVIDEND_TAX_RULE]: {
    request: UpsertDividendTaxRuleInput
    response: DividendTaxRuleRecord
  }
  [IPC_CHANNELS.WEALTH_DELETE_DIVIDEND_TAX_RULE]: {
    request: { id: string }
    response: { deleted: boolean }
  }
  [IPC_CHANNELS.WEALTH_GET_AFTER_TAX_INCOME_FORECAST]: {
    request: GetAfterTaxIncomeForecastInput | undefined
    response: AfterTaxIncomeForecastResult
  }
  [IPC_CHANNELS.WEALTH_GET_PORTFOLIO_XRAY]: {
    request: GetPortfolioXrayInput | undefined
    response: PortfolioXrayResult
  }
  [IPC_CHANNELS.WEALTH_GET_CORRELATION_MATRIX]: {
    request: GetWealthCorrelationMatrixInput | undefined
    response: WealthCorrelationMatrixResult
  }
  [IPC_CHANNELS.WEALTH_GET_FEES_DRAG_SUMMARY]: {
    request: GetFeesDragSummaryInput | undefined
    response: FeesDragSummaryResult
  }
  [IPC_CHANNELS.COPILOT_LIST_THREADS]: {
    request: ListCopilotThreadsInput | undefined
    response: CopilotThreadRecord[]
  }
  [IPC_CHANNELS.COPILOT_CREATE_THREAD]: {
    request: CreateCopilotThreadInput | undefined
    response: CopilotThreadRecord
  }
  [IPC_CHANNELS.COPILOT_GET_MESSAGES]: {
    request: GetCopilotMessagesInput
    response: CopilotMessageRecord[]
  }
  [IPC_CHANNELS.COPILOT_APPEND_MESSAGE]: {
    request: AppendCopilotMessageInput
    response: CopilotMessageRecord
  }
  [IPC_CHANNELS.COPILOT_DELETE_THREAD]: {
    request: DeleteCopilotThreadInput
    response: { deleted: boolean }
  }
  [IPC_CHANNELS.AGENT_PARSE_NL_ACTIONS]: {
    request: ParseNlActionsInput
    response: ParseNlActionsResult
  }
  [IPC_CHANNELS.AGENT_EXECUTE_NL_DRAFTS]: {
    request: ExecuteNlDraftActionsInput
    response: ExecuteNlDraftActionsResult
  }
  [IPC_CHANNELS.AGENT_LIST_OLLAMA_MODELS]: {
    request: ListLocalOllamaModelsInput | undefined
    response: OllamaModelsListResult
  }
  [IPC_CHANNELS.AGENT_GET_SYMBOL_THESIS_DRIFT]: {
    request: GetSymbolThesisDriftInput
    response: SymbolThesisDriftResult
  }
  [IPC_CHANNELS.WEBHOOK_GET_CONFIG]: {
    request: void
    response: RedactedWebhookConfigRecord
  }
  [IPC_CHANNELS.WEBHOOK_UPDATE_CONFIG]: {
    request: UpdateRedactedWebhookConfigInput
    response: RedactedWebhookConfigRecord
  }
  [IPC_CHANNELS.WEBHOOK_TEST]: {
    request: void
    response: RedactedWebhookSendResult
  }
  [IPC_CHANNELS.WEBHOOK_SEND_BRIEF]: {
    request: RedactedWebhookBriefInput
    response: RedactedWebhookSendResult
  }

  // Round 7 Maintenance Operations
  [IPC_CHANNELS.PORTFOLIO_EDIT_HOLDING]: {
    request: EditHoldingPositionIpcInput
    response: EditHoldingPositionIpcResult
  }
  [IPC_CHANNELS.PORTFOLIO_DELETE_HOLDING]: {
    request: DeleteHoldingPositionIpcInput
    response: DeleteHoldingPositionIpcResult
  }
  [IPC_CHANNELS.PORTFOLIO_CLEAR_ALL_HISTORY]: {
    request: ClearAllLedgerHistoryIpcInput
    response: ClearAllLedgerHistoryIpcResult
  }
  [IPC_CHANNELS.PORTFOLIO_DELETE_ACCOUNT_HARD]: {
    request: DeleteAccountCascadeIpcInput
    response: DeleteAccountCascadeIpcResult
  }
  [IPC_CHANNELS.QUOTES_SET_MANUAL_PRICE]: {
    request: SaveManualQuoteOverrideIpcInput
    response: SaveManualQuoteOverrideIpcResult
  }

  // Round 7 Opt-In Agent Feature Config & Handlers
  [IPC_CHANNELS.AGENT_GET_FEATURE_CONFIG]: {
    request: void
    response: AgentFeatureEnhancementConfig
  }
  [IPC_CHANNELS.AGENT_SET_FEATURE_CONFIG]: {
    request: UpdateAgentFeatureConfigInput
    response: AgentFeatureEnhancementConfig
  }
  [IPC_CHANNELS.AGENT_MARK_ONBOARDING_PROMPTED]: {
    request: void
    response: AgentFeatureEnhancementConfig
  }
  [IPC_CHANNELS.AGENT_SUMMARIZE_FLASH_NEWS_48H]: {
    request: AgentSummarizeFlashNews48hInput
    response: AgentSummarizeFlashNews48hResult
  }
  [IPC_CHANNELS.AGENT_ANALYZE_DISCLOSURE]: {
    request: AgentAnalyzeDisclosureInput
    response: AgentAnalyzeDisclosureResult
  }
  [IPC_CHANNELS.AGENT_GENERATE_TOP50_EARNINGS_BRIEF]: {
    request: AgentGenerateTop50EarningsBriefInput
    response: AgentGenerateTop50EarningsBriefResult
  }
  [IPC_CHANNELS.AGENT_PARSE_COMPLEX_BOOKKEEPING]: {
    request: AgentParseBookkeepingFallbackInput
    response: AgentParseBookkeepingFallbackResult
  }
  [IPC_CHANNELS.AGENT_COACH_REBALANCE_PLAN]: {
    request: AgentCoachRebalancePlanInput
    response: AgentCoachRebalancePlanResult
  }
  [IPC_CHANNELS.AGENT_GENERATE_CUSTOM_STRATEGY_DSL]: {
    request: AgentGenerateCustomStrategyDslInput
    response: AgentGenerateCustomStrategyDslResult
  }
  [IPC_CHANNELS.AGENT_DIAGNOSE_DATA_HEALTH]: {
    request: AgentDiagnoseDataHealthInput
    response: AgentDiagnoseDataHealthResult
  }
}

export interface EditHoldingPositionIpcInput {
  assetId: string
  accountId?: string
  targetSharesScaled?: number
  avgCostScaled?: number
  name?: string
  moveAccountId?: string
  note?: string
  asOfDate?: string
}

export interface EditHoldingPositionIpcResult {
  assetId: string
  accountId: string
  name: string
  previousSharesScaled: number
  targetSharesScaled: number
  costBasisOverrideMinor: number | null
  calibrationEventId: string | null
  updatedAt: string
}

export interface DeleteHoldingPositionIpcInput {
  assetId: string
  mode: 'close_out' | 'purge_all'
  closePriceScaled?: number
  date?: string
  note?: string
}

export interface DeleteHoldingPositionIpcResult {
  assetId: string
  mode: 'close_out' | 'purge_all'
  closedEventId: string | null
  deletedPositionEntries: number
  deletedLedgerEvents: number
  backupPath: string | null
  completedAt: string
}

export interface ClearAllLedgerHistoryIpcInput {
  keepAccounts: boolean
  reason?: string
}

export interface ClearAllLedgerHistoryIpcResult {
  keepAccounts: boolean
  backupPath: string | null
  deletedLedgerEvents: number
  deletedPositionEntries: number
  deletedCashEntries: number
  deletedSnapshots: number
  deletedAssets: number
  deletedAccounts: number
  clearedAt: string
}

export interface DeleteAccountCascadeIpcInput {
  accountId: string
  mode: 'archive' | 'hard_delete'
}

export interface DeleteAccountCascadeIpcResult {
  accountId: string
  mode: 'archive' | 'hard_delete'
  backupPath: string | null
  deletedAssets: number
  deletedLedgerEvents: number
  completedAt: string
}

export interface SaveManualQuoteOverrideIpcInput {
  symbol: string
  market?: Market
  priceScaled: number
  currency: CurrencyCode
  asOfDate?: string
  priceUnit?: PriceUnit
}

export interface SaveManualQuoteOverrideIpcResult {
  symbol: string
  market: Market
  priceScaled: number
  currency: CurrencyCode
  asOfDate: string
  updatedAssetIds: string[]
  instrumentId: string
  updatedAt: string
}

export type IpcChannelMap = IpcContractMap

// ---------------------------------------------------------------------------
// Preload Window Bridge Contract (`window.folioApi`)
// ---------------------------------------------------------------------------

export interface FolioApi {
  // Client Context Binding (attached as 2nd IPC arg on invoke)
  setClientContext?: (ctx: IpcClientContext | null) => void

  // App & Profiles
  ping: () => Promise<IpcResult<string>>
  getLocale: () => Promise<IpcResult<LocaleState>>
  setLocale: (preference: LocalePreference) => Promise<IpcResult<LocaleState>>
  getBootstrapState: () => Promise<IpcResult<BootstrapState>>
  getSettings: () => Promise<IpcResult<AppSettings>>
  updateSettings: (input: UpdateSettingsInput) => Promise<IpcResult<AppSettings>>
  switchProfile: (profile: ProfileId) => Promise<IpcResult<BootstrapState>>
  resetDemoProfile: () => Promise<IpcResult<BootstrapState>>

  // Security & Device Lock
  getSecurityStatus: () => Promise<IpcResult<SecurityStatus>>
  setupPin: (input: { pin: string }) => Promise<IpcResult<SecurityStatus>>
  verifyPin: (input: { pin: string }) => Promise<IpcResult<SecurityStatus>>
  changePin: (input: { currentPin: string; newPin: string }) => Promise<IpcResult<SecurityStatus>>
  disablePin: (input: { currentPin: string }) => Promise<IpcResult<SecurityStatus>>
  lock: () => Promise<IpcResult<SecurityStatus>>
  setPrivacyBlur: (input: { enabled: boolean }) => Promise<IpcResult<SecurityStatus>>
  resetCorruptedLockConfig: (input: { confirmPhrase: string }) => Promise<IpcResult<SecurityStatus>>

  // Portfolio
  getOverview: (input: GetOverviewInput) => Promise<IpcResult<PortfolioSummary>>
  listGroups: () => Promise<IpcResult<PortfolioGroupRecord[]>>
  upsertGroup: (input: UpsertGroupInput) => Promise<IpcResult<PortfolioGroupRecord>>
  deleteGroup: (input: { id: string }) => Promise<IpcResult<{ deleted: boolean }>>
  listAccounts: (input?: { includeArchived?: boolean }) => Promise<IpcResult<AccountRecord[]>>
  upsertAccount: (input: UpsertAccountInput) => Promise<IpcResult<AccountRecord>>
  archiveAccount: (input: { id: string; archived: boolean }) => Promise<IpcResult<AccountRecord>>
  listAssets: (input?: { includeArchived?: boolean }) => Promise<IpcResult<AssetRecord[]>>
  upsertAsset: (input: UpsertAssetInput) => Promise<IpcResult<AssetRecord>>
  archiveAsset: (input: { id: string; archived: boolean }) => Promise<IpcResult<AssetRecord>>
  listPositions: (input?: { scope?: ViewScope; groupScopeKey?: string }) => Promise<IpcResult<ComputedPosition[]>>
  listCashBalances: (input?: { asOfDate?: string }) => Promise<IpcResult<CashAccountBalance[]>>
  createSnapshot: (input?: { snapshotDate?: string }) => Promise<IpcResult<PortfolioSnapshotRecord[]>>
  getTwrSeries: (input: { scope: ViewScope; groupScopeKey?: string }) => Promise<IpcResult<TwrSeriesResult>>

  // Ledger
  listEvents: (filter?: ListEventsFilter) => Promise<IpcResult<LedgerEventWithEntries[]>>
  listPendingFundSubscriptions: () => Promise<IpcResult<PendingFundSubscriptionItem[]>>
  recordTrade: (input: RecordTradeInput) => Promise<IpcResult<LedgerEventWithEntries>>
  recordCalibration: (input: RecordCalibrationInput) => Promise<IpcResult<LedgerEventWithEntries>>
  recordCashCheckpoint: (input: RecordCashCheckpointInput) => Promise<IpcResult<LedgerEventWithEntries>>
  confirmPendingFund: (input: ConfirmPendingFundInput) => Promise<IpcResult<LedgerEventWithEntries>>
  reverseEvent: (input: { eventId: string; note?: string | null }) => Promise<IpcResult<LedgerEventWithEntries>>

  // Recurring Obligations
  listRecurringObligations: () => Promise<IpcResult<RecurringObligationRecord[]>>
  upsertRecurringObligation: (
    input: UpsertRecurringObligationInput
  ) => Promise<IpcResult<RecurringObligationRecord>>
  listObligationInstances: (input?: {
    obligationId?: string
    cycleKey?: string
  }) => Promise<IpcResult<ObligationInstanceRecord[]>>
  updateObligationInstance: (
    input: UpdateObligationInstanceInput
  ) => Promise<IpcResult<ObligationInstanceRecord>>
  listRepaymentPayments: (input?: {
    statementId?: string
    obligationInstanceId?: string
  }) => Promise<IpcResult<RepaymentPaymentRecord[]>>
  recordRepayment: (input: RecordRepaymentInput) => Promise<IpcResult<RepaymentPaymentRecord>>
  reverseRepayment: (input: { paymentId: string; note?: string | null }) => Promise<IpcResult<RepaymentPaymentRecord>>
  getCashMetrics: (input?: { asOfDate?: string; windowDays?: number }) => Promise<IpcResult<CashMetricsSummary>>

  // Rebalance
  getRebalanceTarget: (input: {
    groupScopeKey: string
    targetLevel: RebalanceTargetLevel
  }) => Promise<IpcResult<RebalanceTargetRecord | null>>
  saveRebalanceTarget: (input: SaveRebalanceTargetInput) => Promise<IpcResult<RebalanceTargetRecord>>
  simulateRebalancePlan: (input: SimulateRebalanceInput) => Promise<IpcResult<RebalancePlanResult>>

  // Quotes & FX
  refreshQuotesNow: () => Promise<IpcResult<QuoteRefreshResult>>
  listQuotes: () => Promise<IpcResult<QuoteCacheRecord[]>>
  setManualQuoteOverride: (input: {
    assetId: string
    priceScaled: number
  }) => Promise<IpcResult<QuoteCacheRecord>>
  clearManualQuoteOverride: (input: { assetId: string }) => Promise<IpcResult<QuoteCacheRecord>>
  listFxRates: () => Promise<IpcResult<FxRateRecord[]>>
  setManualFxOverride: (input: {
    pair: string
    rateMicros: number | null
  }) => Promise<IpcResult<FxRateRecord>>
  testProxy: (input: ProxyConfig) => Promise<IpcResult<{ reachable: boolean; latencyMs: number; message: string }>>

  // Journals
  listJournals: (input?: { strategyTag?: string; emotionTag?: string }) => Promise<IpcResult<TradeJournalRecord[]>>
  upsertJournal: (input: UpsertJournalInput) => Promise<IpcResult<TradeJournalRecord>>

  // Alerts
  listAlertRules: () => Promise<IpcResult<AlertRuleRecord[]>>
  upsertAlertRule: (input: UpsertAlertRuleInput) => Promise<IpcResult<AlertRuleRecord>>
  deleteAlertRule: (input: { id: string }) => Promise<IpcResult<{ deleted: boolean }>>
  listAlertEvents: (input?: { limit?: number }) => Promise<IpcResult<AlertEventRecord[]>>
  acknowledgeAlertEvent: (input: {
    id: string
    status: 'acknowledged' | 'dismissed'
  }) => Promise<IpcResult<AlertEventRecord>>
  evaluateAlertsNow: () => Promise<IpcResult<{ triggeredCount: number }>>

  // Backup, Recovery & Reports
  listBackups: () => Promise<IpcResult<BackupFileEntry[]>>
  createAutoSnapshot: () => Promise<IpcResult<BackupFileEntry>>
  exportEncryptedBackup: (input: { passphrase: string }) => Promise<IpcResult<{ filePath: string; sizeBytes: number }>>
  restoreFromBackupFile: (input: {
    filePath?: string
    passphrase?: string
  }) => Promise<IpcResult<BootstrapState>>
  getDbHealth: () => Promise<IpcResult<DbHealthStatus>>
  retryOpenDatabase: () => Promise<IpcResult<BootstrapState>>
  exportMonthlyReport: (
    input: ExportMonthlyReportInput
  ) => Promise<IpcResult<{ filePath: string; markdown: string }>>

  // CSV, Paste, Presets & Import Rules
  pickAndPreviewCsv: (input?: PickAndPreviewCsvInput) => Promise<IpcResult<PickAndPreviewCsvResponse>>
  previewPasteCsv: (input: PreviewPasteCsvInput) => Promise<IpcResult<PreviewPasteCsvResponse>>
  revalidateCsvPreview: (input: RevalidateCsvPreviewInput) => Promise<IpcResult<RevalidateCsvPreviewResponse>>
  commitCsvImport: (
    input: CsvCommitImportInput
  ) => Promise<
    IpcResult<{
      importedCount: number
      skippedCount: number
      createdAccountIds?: string[]
      createdAssetIds?: string[]
    }>
  >
  exportLedgerCsv: (filter?: ListEventsFilter) => Promise<IpcResult<{ filePath: string; rowCount: number }>>
  listImportRules: (input?: ListImportRulesInput) => Promise<IpcResult<ImportRuleRecord[]>>
  createImportRule: (input: CreateImportRuleInput) => Promise<IpcResult<ImportRuleRecord>>
  updateImportRule: (input: UpdateImportRuleInput) => Promise<IpcResult<ImportRuleRecord>>
  deleteImportRule: (input: { id: string }) => Promise<IpcResult<{ deleted: boolean }>>

  // Quick Monthly Check-in (月底 3 分钟快速盘点)
  getQuickCheckinDraft: (input?: GetQuickCheckinDraftInput) => Promise<IpcResult<QuickCheckinDraft>>
  commitQuickCheckinBatch: (input: QuickCheckinCommitInput) => Promise<IpcResult<QuickCheckinCommitResult>>

  // Cross-Account Shared Instruments & Forward Observations
  listInstruments: (input?: ListInstrumentsInput) => Promise<IpcResult<InstrumentRecord[]>>
  listInstrumentObservations: (
    input?: ListInstrumentObservationsInput
  ) => Promise<IpcResult<PriceObservationRecord[]>>

  // Benchmarks & v0.3 Analytics Workbench (Schema v4)
  listBenchmarks: (input?: ListBenchmarksInput) => Promise<IpcResult<BenchmarkDefinitionRecord[]>>
  createBlendBenchmark: (
    input: CreateBlendBenchmarkInput
  ) => Promise<IpcResult<BenchmarkDefinitionRecord>>
  deleteBenchmark: (input: { id: string }) => Promise<IpcResult<{ deleted: boolean }>>
  importBenchmarkPoints: (
    input: ImportBenchmarkPointsInput
  ) => Promise<IpcResult<ImportBenchmarkPointsResult>>
  refreshBenchmarks: (input?: RefreshBenchmarksInput) => Promise<IpcResult<BenchmarkRefreshResult>>
  getBenchmarkComparison: (
    input: GetBenchmarkComparisonInput
  ) => Promise<IpcResult<BenchmarkComparisonResult>>
  getBuyAndHoldComparison: (
    input?: GetBuyAndHoldInput
  ) => Promise<IpcResult<BuyAndHoldComparisonResult>>
  getHeatmapAndRisk: (
    input?: GetHeatmapAndRiskInput
  ) => Promise<IpcResult<HeatmapAndRiskResult>>
  getHoldingContributions: (
    input?: GetHoldingContributionsInput
  ) => Promise<IpcResult<HoldingContributionResult>>
  getSankeyAndXray: (
    input?: GetSankeyAndXrayInput
  ) => Promise<IpcResult<SankeyAndXrayResult>>
  getAssetReview: (input: GetAssetReviewInput) => Promise<IpcResult<AssetReviewDrawerData>>

  // v0.4 Income, Taxonomy, Watchlist & Look-Through (Schema v5)
  getIncomeCalendar: (input?: GetIncomeCalendarInput) => Promise<IpcResult<IncomeCalendarResult>>
  createIncomeAnnouncement: (
    input: CreateIncomeAnnouncementInput
  ) => Promise<IpcResult<IncomeAnnouncementRecord>>
  deleteIncomeAnnouncement: (input: { id: string }) => Promise<IpcResult<{ deleted: boolean }>>
  recordTaxAdjustment: (
    input: RecordTaxAdjustmentInput
  ) => Promise<IpcResult<LedgerEventWithEntries>>
  listTaxonomies: () => Promise<IpcResult<TaxonomyOverviewResult>>
  createTaxonomyDimension: (
    input: CreateTaxonomyDimensionInput
  ) => Promise<IpcResult<TaxonomyDimensionRecord>>
  createTaxonomyNode: (input: CreateTaxonomyNodeInput) => Promise<IpcResult<TaxonomyNodeRecord>>
  setAssetTaxonomyAssignments: (
    input: SetAssetTaxonomyAssignmentsInput
  ) => Promise<IpcResult<AssetTaxonomyAssignmentRecord[]>>
  getTaxonomyBreakdown: (
    input: GetTaxonomyBreakdownInput
  ) => Promise<IpcResult<TaxonomyBreakdownResult>>
  simulateTaxonomyRebalance: (
    input: TaxonomyRebalanceInput
  ) => Promise<IpcResult<TaxonomyRebalanceResult>>
  listWatchlist: () => Promise<IpcResult<WatchlistItemRecord[]>>
  addWatchlistItem: (input: CreateWatchlistItemInput) => Promise<IpcResult<WatchlistItemRecord>>
  updateWatchlistItem: (input: UpdateWatchlistItemInput) => Promise<IpcResult<WatchlistItemRecord>>
  removeWatchlistItem: (input: { id: string }) => Promise<IpcResult<{ deleted: boolean }>>
  refreshWatchlistQuotes: (
    input?: RefreshWatchlistQuotesInput
  ) => Promise<IpcResult<WatchlistRefreshResult>>
  listFundDisclosures: (
    input?: ListFundDisclosuresInput
  ) => Promise<IpcResult<FundDisclosureRecord[]>>
  importFundDisclosure: (
    input: ImportFundDisclosureInput
  ) => Promise<IpcResult<FundDisclosureRecord>>
  refreshFundDisclosure: (
    input: RefreshFundDisclosureInput
  ) => Promise<IpcResult<FundDisclosureRefreshResult>>
  computeLookthrough: (
    input?: ComputeLookthroughRequestInput
  ) => Promise<IpcResult<LookthroughResult>>

  // v0.5 Market Intel, KOL Sandbox, Privacy-Safe Share Card, OCR, Local MCP & Emergency Kit (Schema v6)
  listIntelFeeds: () => Promise<IpcResult<IntelFeedSourceRecord[]>>
  addCustomIntelFeed: (input: AddCustomIntelFeedInput) => Promise<IpcResult<IntelFeedSourceRecord>>
  toggleIntelFeed: (input: ToggleIntelFeedInput) => Promise<IpcResult<IntelFeedSourceRecord>>
  deleteIntelFeed: (input: { id: string }) => Promise<IpcResult<{ deleted: boolean }>>
  refreshIntelFeeds: (input?: RefreshIntelFeedsInput) => Promise<IpcResult<RefreshIntelFeedsResult>>
  listIntelItems: (input?: ListIntelItemsInput) => Promise<IpcResult<IntelItemRecord[]>>
  listKolPortfolios: () => Promise<IpcResult<KolPortfolioRecord[]>>
  importCustomKol: (input: ImportCustomKolInput) => Promise<IpcResult<KolPortfolioRecord>>
  deleteKolPortfolio: (input: { id: string }) => Promise<IpcResult<{ deleted: boolean }>>
  refreshSec13f: (input?: Refresh13fInput) => Promise<IpcResult<Refresh13fResult>>
  simulateKolPortfolio: (input: KolSimulationInput) => Promise<IpcResult<KolSimulationResult>>
  getShareCardPayload: (
    input?: ShareCardRequestInput
  ) => Promise<IpcResult<ShareCardWhitelistPayload>>
  getOcrSettings: () => Promise<IpcResult<OcrSettingsRecord>>
  updateOcrSettings: (input: UpdateOcrSettingsInput) => Promise<IpcResult<OcrSettingsRecord>>
  pickAndParseOcrImage: (
    input?: PickAndParseOcrImageInput
  ) => Promise<IpcResult<OcrParseResult>>
  getMcpStatus: () => Promise<IpcResult<McpGetStatusResponse>>
  updateMcpSettings: (input: UpdateMcpSettingsInput) => Promise<IpcResult<McpGetStatusResponse>>
  rotateMcpToken: () => Promise<IpcResult<McpRotateTokenResult>>
  exportEmergencyKit: (
    input: EmergencyKitExportInput
  ) => Promise<IpcResult<EmergencyKitExportResult>>
  verifyEmergencyKit: (
    input: VerifyEmergencyKitInput
  ) => Promise<IpcResult<VerifyEmergencyKitResult>>

  // v0.6 Stress Testing, Asset Correlation & Cross-Device Encrypted Sync Mirror
  getStressAndCorrelation: (
    input?: GetStressAndCorrelationInput
  ) => Promise<IpcResult<StressAndCorrelationBundle>>
  getSyncMirrorStatus: () => Promise<IpcResult<SyncMirrorStatusResult>>
  updateSyncMirrorSettings: (
    input: UpdateSyncMirrorSettingsInput
  ) => Promise<IpcResult<SyncMirrorSettingsRecord>>
  pickSyncMirrorFolder: () => Promise<IpcResult<{ canceled: boolean; folderPath: string | null }>>
  testSyncMirrorConnection: (
    input?: TestSyncConnectionInput
  ) => Promise<IpcResult<TestSyncConnectionResult>>
  pushSyncMirrorNow: (input?: SyncPushNowInput) => Promise<IpcResult<SyncPushResult>>
  pullSyncMirrorAndRestore: (
    input?: SyncPullAndRestoreInput
  ) => Promise<IpcResult<SyncPullResult>>

  // v0.7 Reconciliation Lock, Waterfall/Health, Four-Buckets, Risk Exposure,
  //      Backup Sandbox Drill, GitHub Update Check & Local Agent Research Workbench
  listReconciliationLocks: (
    input?: ListReconciliationLocksInput
  ) => Promise<IpcResult<ReconciliationLockRecord[]>>
  setReconciliationLock: (
    input: SetReconciliationLockInput
  ) => Promise<IpcResult<ReconciliationLockRecord>>
  deleteReconciliationLock: (input: { id: string }) => Promise<IpcResult<{ deleted: boolean }>>
  getReconciliationStatus: (
    input?: GetReconciliationStatusInput
  ) => Promise<IpcResult<ReconciliationStatusResult>>
  getWaterfallAndHealth: (
    input?: GetWaterfallAndHealthInput
  ) => Promise<IpcResult<WaterfallAndHealthBundle>>
  getFourBuckets: (input?: GetFourBucketsInput) => Promise<IpcResult<FourBucketLiquidityResult>>
  getRiskExposure: (
    input?: GetRiskExposureInput
  ) => Promise<IpcResult<PortfolioRiskExposureResult>>
  runBackupSandboxDrill: (
    input: RunBackupSandboxDrillInput
  ) => Promise<IpcResult<BackupSandboxDrillResult>>
  getLastBackupDrill: () => Promise<IpcResult<BackupSandboxDrillResult | null>>
  pickEncryptedBackupFile: () => Promise<IpcResult<PickEncryptedBackupFileResult>>
  checkGithubUpdate: (
    input?: CheckGithubUpdateInput
  ) => Promise<IpcResult<GithubUpdateCheckResult>>
  openGithubReleaseUrl: (
    input: OpenGithubReleaseUrlInput
  ) => Promise<IpcResult<{ opened: boolean }>>
  getAgentConfig: () => Promise<IpcResult<LocalAgentConfigRecord>>
  updateAgentConfig: (
    input: UpdateLocalAgentConfigInput
  ) => Promise<IpcResult<LocalAgentConfigRecord>>
  pickCustomAgentCli: () => Promise<IpcResult<PickCustomAgentCliResult>>
  clearCustomAgentCli: () => Promise<IpcResult<LocalAgentConfigRecord>>
  detectAgentProviders: () => Promise<IpcResult<DetectedAgentProvider[]>>
  buildAgentContextPack: (
    input?: BuildAgentContextPackInput
  ) => Promise<IpcResult<BuildAgentContextPackResult>>
  runLocalAgentAnalysis: (
    input?: RunLocalAgentAnalysisInput
  ) => Promise<IpcResult<RunLocalAgentAnalysisResult>>
  cancelLocalAgentRun: (
    input?: CancelLocalAgentRunInput
  ) => Promise<IpcResult<CancelLocalAgentRunResult>>
  importManualAgentResult: (
    input: ImportManualAgentResultInput
  ) => Promise<IpcResult<RunLocalAgentAnalysisResult>>
  listResearchReports: (
    input?: ListResearchReportsInput
  ) => Promise<IpcResult<ResearchArtifactRecord[]>>
  getResearchReport: (input: { id: string }) => Promise<IpcResult<ResearchArtifactRecord | null>>
  deleteResearchReport: (input: { id: string }) => Promise<IpcResult<{ deleted: boolean }>>
  listDecisionSignals: (
    input?: ListDecisionSignalsInput
  ) => Promise<IpcResult<DecisionSignalRecord[]>>
  updateDecisionSignalStatus: (
    input: UpdateDecisionSignalStatusInput
  ) => Promise<IpcResult<DecisionSignalRecord>>
  evaluateDecisionSignalOutcomes: (
    input?: EvaluateDecisionSignalOutcomesInput
  ) => Promise<IpcResult<EvaluateDecisionSignalOutcomesResult>>
  getDecisionSignalStats: (
    input?: GetDecisionSignalStatsInput
  ) => Promise<IpcResult<DecisionSignalStatsResult>>
  getWatchlistNextActions: () => Promise<IpcResult<WatchlistNextActionItem[]>>

  // v0.10 Global Index Pulse, Single-Instrument Research Dossier & System Doctor
  getBenchmarkPulse: () => Promise<IpcResult<BenchmarkPulseItem[]>>
  getInstrumentDossier: (
    input: InstrumentDossierRequest
  ) => Promise<IpcResult<InstrumentDossierData>>
  getDataCapabilityOverview: () => Promise<IpcResult<DataCapabilityOverview>>
  runSystemDoctor: (input?: RunSystemDoctorInput) => Promise<IpcResult<SystemDoctorReport>>

  // v0.11 Independent market-cache.db, Technical Indicators, Market Regime & Research Memory
  getMarketCacheStatus: () => Promise<IpcResult<MarketCacheStatus>>
  syncSymbolOhlcv: (input: SyncSymbolOhlcvInput) => Promise<IpcResult<SyncSymbolOhlcvResult>>
  getOhlcvIndicators: (
    input: GetOhlcvIndicatorsInput
  ) => Promise<IpcResult<OhlcvWithIndicatorsResult>>
  rebuildMarketCache: () => Promise<IpcResult<MarketCacheStatus>>
  getMarketRegimeSnapshot: () => Promise<IpcResult<MarketRegimeSnapshot>>
  listResearchMemory: (
    input?: ListResearchMemoryInput
  ) => Promise<IpcResult<ResearchMemoryRecord[]>>

  // v0.12 Pre-Trade Impact Simulator, Zero-LLM Quant Trio, Trading Behavior Analytics & Batch OHLCV Sync
  simulatePreTradeImpact: (
    input: PreTradeImpactRequest
  ) => Promise<IpcResult<PreTradeImpactResult>>
  screenQuantUniverse: (
    input?: QuantScreenerRequest
  ) => Promise<IpcResult<QuantScreenerResult>>
  computeEtfRotation: (input?: EtfRotationRequest) => Promise<IpcResult<EtfRotationResult>>
  runQuantBacktest: (input: QuantBacktestRequest) => Promise<IpcResult<QuantBacktestResult>>
  getTradingBehaviorReview: (
    input?: TradingBehaviorReviewRequest
  ) => Promise<IpcResult<TradingBehaviorReviewResult>>
  syncBatchOhlcv: (input?: BatchOhlcvSyncInput) => Promise<IpcResult<BatchOhlcvSyncResult>>

  // v0.13 CYQ Chip Distribution, Short-Term Sentiment/Ladder/LHB & Isolated Paper/Loopback Auto-Execution
  getChipDistribution: (input: {
    symbol: string
    market: Market
    adjMode?: OhlcvAdjustmentMode
    bucketCount?: number
  }) => Promise<IpcResult<ChipDistributionResult>>
  refreshShortTermSentiment: (
    input?: { tradeDate?: string }
  ) => Promise<IpcResult<ShortTermSentimentSnapshot>>
  getShortTermSentiment: () => Promise<IpcResult<ShortTermSentimentSnapshot | null>>
  getAutoExecutionState: () => Promise<IpcResult<AutoExecutionStateSnapshot>>
  updateExecutionConfig: (
    input: UpdateExecutionConfigInput
  ) => Promise<IpcResult<AutoExecutionStateSnapshot>>
  toggleExecutionKillSwitch: (input: {
    active: boolean
    reason?: string
  }) => Promise<IpcResult<AutoExecutionStateSnapshot>>
  upsertAutoOrderRule: (input: UpsertAutoOrderRuleInput) => Promise<IpcResult<AutoOrderRuleRecord>>
  deleteAutoOrderRule: (input: { id: string }) => Promise<IpcResult<{ deleted: boolean }>>
  evaluateAutoOrderRules: (
    input?: EvaluateAutoRulesInput
  ) => Promise<IpcResult<EvaluateAutoRulesResult>>
  placeExecutionOrder: (input: PlaceExecutionOrderInput) => Promise<IpcResult<ExecutionOrderRecord>>
  confirmExecutionOrder: (input: {
    orderId: string
    approve: boolean
    note?: string
  }) => Promise<IpcResult<ExecutionOrderRecord>>
  cancelExecutionOrder: (input: { orderId: string }) => Promise<IpcResult<ExecutionOrderRecord>>
  resetPaperAccount: (
    input?: { initialCashMinor?: number }
  ) => Promise<IpcResult<AutoExecutionStateSnapshot>>

  // v1.0.0 Fundamentals, Macro Risk Factors, Locked-Symbol Follow-Up Q&A, Native Claude CLI Bind & OCR Watchlist Batch
  getFundamentalsSnapshot: (input: {
    symbol: string
    market: Market
    forceRefresh?: boolean
  }) => Promise<IpcResult<FundamentalsSnapshotRecord>>
  getMacroRiskIndicators: (
    input?: { forceRefresh?: boolean }
  ) => Promise<IpcResult<MacroRiskIndicatorsSnapshot>>
  askSymbolFollowUp: (input: SymbolFollowUpRequest) => Promise<IpcResult<SymbolFollowUpResult>>
  bindClaudeCli: () => Promise<IpcResult<BindClaudeCliResult>>
  importOcrWatchlistText: (
    input: OcrWatchlistBatchImportRequest
  ) => Promise<IpcResult<OcrWatchlistBatchImportResult>>

  // v1.0.1 App Updater & Unified 3-CLI Bind (claude / codex / agy)
  getAppUpdateState: () => Promise<IpcResult<AppUpdateStateSnapshot>>
  setAppUpdateSettings: (
    input: UpdateAppUpdateSettingsInput
  ) => Promise<IpcResult<AppUpdateStateSnapshot>>
  downloadAppUpdate: (
    input?: DownloadAppUpdateInput
  ) => Promise<IpcResult<AppUpdateStateSnapshot>>
  installAppUpdate: (
    input?: InstallAppUpdateInput
  ) => Promise<IpcResult<AppUpdateInstallResult>>
  bindProviderCli: (
    input: BindLocalAgentCliInput
  ) => Promise<IpcResult<BindLocalAgentCliResult>>

  // v1.1.0 Trusted Market Data Quality, Capital Flow & Bilingual Name-to-Code Resolution
  getCapitalFlowSnapshot: (input: GetCapitalFlowInput) => Promise<IpcResult<CapitalFlowSnapshot>>
  resolveInstrumentQuery: (
    input: ResolveInstrumentQueryInput
  ) => Promise<IpcResult<ResolvedInstrumentMatch[]>>
  getInstrumentDataQuality: (
    input: GetMarketDataQualityInput
  ) => Promise<IpcResult<InstrumentDataQualityCard>>

  // v1.2.0 Full-Control MCP Approval/Audit, Persistent Multi-Turn Research Sessions,
  //        Declarative Strategies, Candlestick Patterns & Bayesian Calibration
  listMcpPendingApprovals: () => Promise<IpcResult<McpPendingApprovalRecord[]>>
  resolveMcpApproval: (
    input: ResolveMcpApprovalInput
  ) => Promise<IpcResult<McpPendingApprovalRecord>>
  listMcpActionAudit: (
    input?: ListMcpActionAuditInput
  ) => Promise<IpcResult<McpActionAuditRecord[]>>
  listResearchSessions: (
    input?: ListResearchSessionsInput
  ) => Promise<IpcResult<ResearchSessionRecord[]>>
  getResearchSession: (
    input: GetResearchSessionInput
  ) => Promise<IpcResult<ResearchSessionDetail | null>>
  deleteResearchSession: (
    input: DeleteResearchSessionInput
  ) => Promise<IpcResult<{ deleted: boolean }>>
  evaluateInstrumentStrategies: (
    input: EvaluateInstrumentStrategiesInput
  ) => Promise<IpcResult<InstrumentStrategiesAndPatternsResult>>
  getStrategyCalibrationAndReassess: () => Promise<
    IpcResult<StrategyCalibrationAndReassessmentResult>
  >

  // v1.3.0 Sector Board Rankings & Market Breadth, 5-Tier Controlled Screening Funnel & Walk-Forward Backtesting
  getMarketBreadthAndSectors: (
    input?: GetMarketBreadthSectorsInput
  ) => Promise<IpcResult<MarketBreadthAndSectorsSnapshot>>
  runScreeningFunnel: (
    input?: ScreeningFunnelRequest
  ) => Promise<IpcResult<ScreeningFunnelResult>>

  // v1.4.0 Compliant Multi-Broker Read-Only Sync & Reconciliation (IBKR / Charles Schwab / Firstrade)
  getBrokerSyncStatus: () => Promise<IpcResult<BrokerSyncStatusSnapshot>>
  updateBrokerSyncConfig: (
    input: UpdateBrokerSyncConfigInput
  ) => Promise<IpcResult<BrokerSyncStatusSnapshot>>
  pickBrokerDropFolder: () => Promise<IpcResult<PickBrokerDropFolderResult>>
  fetchBrokerSyncPreview: (
    input: FetchBrokerSyncPreviewInput
  ) => Promise<IpcResult<BrokerSyncPreviewResult>>
  commitBrokerSyncPreview: (
    input: BrokerSyncCommitInput
  ) => Promise<IpcResult<BrokerSyncCommitResult>>
  buildSchwabAuthUrl: (
    input?: BuildSchwabAuthUrlInput
  ) => Promise<IpcResult<BuildSchwabAuthUrlResult>>

  // v1.5.0 Agent Trajectory Eval, Funnel Prewarm, Custom Declarative Strategies,
  //        Zero-API-Key Symbol Catalysts & Broker OAuth Listener / Drop-Folder Watcher
  runAgentTrajectoryEval: (
    input?: RunAgentTrajectoryEvalInput
  ) => Promise<IpcResult<AgentTrajectoryEvalSuiteResult>>
  prewarmFunnelUniverse: (
    input?: PrewarmFunnelUniverseInput
  ) => Promise<IpcResult<PrewarmFunnelUniverseResult>>
  listCustomStrategies: () => Promise<IpcResult<CustomStrategyListResult>>
  importCustomStrategies: (
    input: ImportCustomStrategiesInput
  ) => Promise<IpcResult<ImportCustomStrategiesResult>>
  deleteCustomStrategy: (
    input: DeleteCustomStrategyInput
  ) => Promise<IpcResult<DeleteCustomStrategyResult>>
  exportCustomStrategies: (
    input?: ExportCustomStrategiesInput
  ) => Promise<IpcResult<ExportCustomStrategiesResult>>
  getSymbolCatalysts: (
    input: GetSymbolCatalystsInput
  ) => Promise<IpcResult<SymbolCatalystResponse>>
  startSchwabListener: (
    input?: StartSchwabOAuthCallbackListenerInput
  ) => Promise<IpcResult<StartSchwabOAuthCallbackListenerResult>>
  stopSchwabListener: () => Promise<IpcResult<SchwabOAuthCallbackListenerStatus>>
  setFirstradeWatcher: (
    input: SetFirstradeWatcherInput
  ) => Promise<IpcResult<FirstradeWatcherStatus>>
  getBrokerWatcherStatus: () => Promise<IpcResult<BrokerWatcherStatusSnapshot>>

  // v1.6.0 Annual Portfolio Attribution, Realized Tax P&L, US 30-Day Wash Sale & Rebalance Execution Progress
  getAnnualAttribution: (
    input?: GetAnnualAttributionInput
  ) => Promise<IpcResult<AnnualAttributionReport>>

  // v1.7.0 Custom Strategy Backtesting & Cross-Asset Macro Context
  runCustomStrategyBacktest: (
    input: RunCustomStrategyBacktestInput
  ) => Promise<IpcResult<CustomStrategyBacktestResult>>
  getCrossAssetContext: (
    input?: GetCrossAssetContextInput
  ) => Promise<IpcResult<GetCrossAssetContextResult>>

  // v1.8.1 Global Market Trends & Corporate Action Stock Split
  getGlobalMarketTrends: (
    input?: GetGlobalMarketTrendsInput
  ) => Promise<IpcResult<GlobalMarketTrendsSnapshot>>
  applyStockSplit: (input: ApplyStockSplitInput) => Promise<IpcResult<ApplyStockSplitResponse>>

  // v1.9.0 Wealth Management Closure & Persistent AI Copilot Threads
  listLedgerActivities: (
    input?: ListLedgerActivitiesInput
  ) => Promise<IpcResult<ListLedgerActivitiesResult>>
  batchTagActivities: (
    input: BatchTagActivitiesInput
  ) => Promise<IpcResult<BatchTagActivitiesResult>>
  reverseLedgerActivity: (
    input: ReverseLedgerActivityInput
  ) => Promise<IpcResult<LedgerEventWithEntries>>
  editLedgerActivity: (
    input: EditLedgerActivityInput
  ) => Promise<IpcResult<EditLedgerActivityResult>>
  getReturnCalendar: (
    input?: GetReturnCalendarInput
  ) => Promise<IpcResult<ReturnCalendarResult>>
  listWealthGoals: (input?: ListWealthGoalsInput) => Promise<IpcResult<WealthGoalProgress[]>>
  upsertWealthGoal: (input: UpsertWealthGoalInput) => Promise<IpcResult<WealthGoalRecord>>
  deleteWealthGoal: (input: { id: string }) => Promise<IpcResult<{ deleted: boolean }>>
  listContributionLimits: (
    input?: ListContributionLimitsInput
  ) => Promise<IpcResult<ContributionLimitRecord[]>>
  upsertContributionLimit: (
    input: UpsertContributionLimitInput
  ) => Promise<IpcResult<ContributionLimitRecord>>
  deleteContributionLimit: (input: { id: string }) => Promise<IpcResult<{ deleted: boolean }>>
  listSipPlans: (input?: ListSipPlansInput) => Promise<IpcResult<SipPlanRecord[]>>
  upsertSipPlan: (input: UpsertSipPlanInput) => Promise<IpcResult<SipPlanRecord>>
  deleteSipPlan: (input: { id: string }) => Promise<IpcResult<{ deleted: boolean }>>
  executeSipPlanNow: (input: ExecuteSipPlanInput) => Promise<IpcResult<ExecuteSipPlanResult>>
  listDividendTaxRules: () => Promise<IpcResult<DividendTaxRuleRecord[]>>
  upsertDividendTaxRule: (
    input: UpsertDividendTaxRuleInput
  ) => Promise<IpcResult<DividendTaxRuleRecord>>
  deleteDividendTaxRule: (input: { id: string }) => Promise<IpcResult<{ deleted: boolean }>>
  getAfterTaxIncomeForecast: (
    input?: GetAfterTaxIncomeForecastInput
  ) => Promise<IpcResult<AfterTaxIncomeForecastResult>>
  getPortfolioXray: (input?: GetPortfolioXrayInput) => Promise<IpcResult<PortfolioXrayResult>>
  getWealthCorrelationMatrix: (
    input?: GetWealthCorrelationMatrixInput
  ) => Promise<IpcResult<WealthCorrelationMatrixResult>>
  getFeesDragSummary: (
    input?: GetFeesDragSummaryInput
  ) => Promise<IpcResult<FeesDragSummaryResult>>
  listCopilotThreads: (
    input?: ListCopilotThreadsInput
  ) => Promise<IpcResult<CopilotThreadRecord[]>>
  createCopilotThread: (
    input?: CreateCopilotThreadInput
  ) => Promise<IpcResult<CopilotThreadRecord>>
  getCopilotMessages: (
    input: GetCopilotMessagesInput
  ) => Promise<IpcResult<CopilotMessageRecord[]>>
  appendCopilotMessage: (
    input: AppendCopilotMessageInput
  ) => Promise<IpcResult<CopilotMessageRecord>>
  deleteCopilotThread: (
    input: DeleteCopilotThreadInput
  ) => Promise<IpcResult<{ deleted: boolean }>>

  // v1.9.0 Local AI Agent Evolution (NL Bookkeeping, Local Ollama, Thesis Drift & Zero-Amount Redacted Webhook)
  parseNaturalLanguageActions: (
    input: ParseNlActionsInput
  ) => Promise<IpcResult<ParseNlActionsResult>>
  executeApprovedDraftActions: (
    input: ExecuteNlDraftActionsInput
  ) => Promise<IpcResult<ExecuteNlDraftActionsResult>>
  listLocalOllamaModels: (
    input?: ListLocalOllamaModelsInput
  ) => Promise<IpcResult<OllamaModelsListResult>>
  getSymbolThesisDrift: (
    input: GetSymbolThesisDriftInput
  ) => Promise<IpcResult<SymbolThesisDriftResult>>
  getRedactedWebhookConfig: () => Promise<IpcResult<RedactedWebhookConfigRecord>>
  updateRedactedWebhookConfig: (
    input: UpdateRedactedWebhookConfigInput
  ) => Promise<IpcResult<RedactedWebhookConfigRecord>>
  testRedactedWebhook: () => Promise<IpcResult<RedactedWebhookSendResult>>
  sendRedactedBriefWebhook: (
    input: RedactedWebhookBriefInput
  ) => Promise<IpcResult<RedactedWebhookSendResult>>

  // v1.9.1 Dual-Broker Live API (IBKR Dual-Channel + Schwab Full Trader/Market Data) & Plan A Trade Approval Gate
  getBrokerLiveConfig: () => Promise<IpcResult<BrokerLiveConfigSnapshot>>
  updateIbkrGatewayConfig: (
    input: UpdateIbkrGatewayConfigInput
  ) => Promise<IpcResult<BrokerLiveConfigSnapshot>>
  testIbkrGatewayConnection: (
    input?: { baseUrl?: string }
  ) => Promise<IpcResult<IbkrGatewayTestResult>>
  tickleIbkrGateway: () => Promise<IpcResult<IbkrGatewayTickleResult>>
  getBrokerLiveSnapshot: (
    input?: GetBrokerLiveSnapshotInput
  ) => Promise<IpcResult<BrokerLiveSnapshot>>
  getBrokerLiveQuotes: (
    input: GetBrokerLiveQuotesInput
  ) => Promise<IpcResult<BrokerLiveQuote[]>>
  getBrokerOptionChain: (
    input: GetBrokerOptionChainInput
  ) => Promise<IpcResult<BrokerOptionChainSnapshot>>
  previewBrokerOrderWhatIf: (
    input: BrokerOrderIntentInput
  ) => Promise<IpcResult<BrokerOrderWhatIfPreview>>
  requestLiveTradeApproval: (
    input: RequestLiveTradeApprovalInput
  ) => Promise<IpcResult<RequestLiveTradeApprovalResult>>
  resolveLiveTradeApproval: (
    input: ResolveLiveTradeApprovalInput
  ) => Promise<IpcResult<BrokerLiveExecutionReceipt>>
  listPendingTradeApprovals: () => Promise<IpcResult<BrokerPendingTradeApproval[]>>
  listPendingIbkrReplies: () => Promise<IpcResult<PendingIbkrReplyChallenge[]>>
  resolveIbkrOrderReply: (
    input: ResolveIbkrOrderReplyInput
  ) => Promise<IpcResult<BrokerLiveExecutionReceipt>>
  getBrokerReadableScopes: () => Promise<IpcResult<BrokerReadableScopesConfig>>
  updateBrokerReadableScopes: (
    input: UpdateBrokerReadableScopesInput
  ) => Promise<IpcResult<BrokerReadableScopesConfig>>
  fetchBrokerReadableFeed: (
    input: FetchBrokerReadableFeedInput
  ) => Promise<IpcResult<BrokerReadableFeedSnapshot>>
  listBrokerLiveAudit: (
    input?: ListBrokerLiveAuditInput
  ) => Promise<IpcResult<BrokerLiveAuditRecord[]>>

  // v1.9.2 Mobile Companion Sync (.gsproj / .gsdraft / Zero-Secret QR) & SQLite Maintenance
  publishMobileProjectionNow: (
    input?: PublishMobileProjectionInput
  ) => Promise<IpcResult<MobileProjectionPublishResult>>
  getMobilePairingPayload: () => Promise<IpcResult<MobilePairingPayloadResult>>
  scanMobileDraftInbox: (
    input?: ScanMobileDraftInboxInput
  ) => Promise<IpcResult<MobileDraftInboxScanResult>>
  commitMobileDraftInboxItems: (
    input: CommitMobileDraftInboxInput
  ) => Promise<IpcResult<CommitMobileDraftInboxResult>>
  dismissMobileDraftInboxItem: (
    input: DismissMobileDraftInboxInput
  ) => Promise<IpcResult<DismissMobileDraftInboxResult>>
  runSqliteMaintenance: () => Promise<IpcResult<SqliteMaintenanceResult>>

  // v1.9.5 LAN Wi-Fi Sync, Transfer Review, Portable ZIP Export, Custom CSV Mappings, Health Center & Time Machine
  startLanSync: (input?: LanSyncStartInput) => Promise<IpcResult<LanSyncStatus>>
  stopLanSync: () => Promise<IpcResult<LanSyncStatus>>
  getLanSyncStatus: () => Promise<IpcResult<LanSyncStatus>>
  scanUnmatchedTransfers: (
    input?: ScanUnmatchedTransfersInput
  ) => Promise<IpcResult<ScanUnmatchedTransfersResult>>
  linkTransferPairs: (input: LinkTransferPairsInput) => Promise<IpcResult<LinkTransferPairsResult>>
  exportPortableDataBundle: (
    input?: PortableDataBundleExportInput
  ) => Promise<IpcResult<PortableDataBundleExportResult>>
  listCustomCsvMappings: () => Promise<IpcResult<CustomCsvMappingProfile[]>>
  saveCustomCsvMapping: (
    input: SaveCustomCsvMappingInput
  ) => Promise<IpcResult<CustomCsvMappingProfile>>
  deleteCustomCsvMapping: (
    input: DeleteCustomCsvMappingInput
  ) => Promise<IpcResult<{ deleted: boolean }>>
  getHealthCenter: () => Promise<IpcResult<HealthCenterSummary>>
  dismissHealthIssue: (input: DismissHealthIssueInput) => Promise<IpcResult<HealthCenterSummary>>
  restoreHealthIssue: (input: RestoreHealthIssueInput) => Promise<IpcResult<HealthCenterSummary>>
  getHoldingsAsOfDate: (
    input: GetHoldingsAsOfDateInput
  ) => Promise<IpcResult<TimeMachineHoldingsResult>>

  // Round 7: Safe Maintenance Repo Operations
  editHoldingPosition: (
    input: EditHoldingPositionIpcInput
  ) => Promise<IpcResult<EditHoldingPositionIpcResult>>
  deleteHoldingPosition: (
    input: DeleteHoldingPositionIpcInput
  ) => Promise<IpcResult<DeleteHoldingPositionIpcResult>>
  clearAllLedgerHistory: (
    input: ClearAllLedgerHistoryIpcInput
  ) => Promise<IpcResult<ClearAllLedgerHistoryIpcResult>>
  deleteAccountHard: (
    input: DeleteAccountCascadeIpcInput
  ) => Promise<IpcResult<DeleteAccountCascadeIpcResult>>
  setManualPriceBySymbol: (
    input: SaveManualQuoteOverrideIpcInput
  ) => Promise<IpcResult<SaveManualQuoteOverrideIpcResult>>

  // Round 7: EXE Agent Onboarding + 9 Granular Per-Feature Toggles & Opt-In Handlers
  getAgentFeatureConfig: () => Promise<IpcResult<AgentFeatureEnhancementConfig>>
  setAgentFeatureConfig: (
    input: UpdateAgentFeatureConfigInput
  ) => Promise<IpcResult<AgentFeatureEnhancementConfig>>
  markAgentOnboardingPrompted: () => Promise<IpcResult<AgentFeatureEnhancementConfig>>
  summarizeFlashNews48h: (
    input: AgentSummarizeFlashNews48hInput
  ) => Promise<IpcResult<AgentSummarizeFlashNews48hResult>>
  analyzeDisclosureWithAgent: (
    input: AgentAnalyzeDisclosureInput
  ) => Promise<IpcResult<AgentAnalyzeDisclosureResult>>
  generateTop50EarningsBrief: (
    input: AgentGenerateTop50EarningsBriefInput
  ) => Promise<IpcResult<AgentGenerateTop50EarningsBriefResult>>
  parseComplexBookkeepingFallback: (
    input: AgentParseBookkeepingFallbackInput
  ) => Promise<IpcResult<AgentParseBookkeepingFallbackResult>>
  coachRebalancePlan: (
    input: AgentCoachRebalancePlanInput
  ) => Promise<IpcResult<AgentCoachRebalancePlanResult>>
  generateCustomStrategyDsl: (
    input: AgentGenerateCustomStrategyDslInput
  ) => Promise<IpcResult<AgentGenerateCustomStrategyDslResult>>
  diagnoseDataHealth: (
    input: AgentDiagnoseDataHealthInput
  ) => Promise<IpcResult<AgentDiagnoseDataHealthResult>>

  // Unified Bi-Directional Agent Runtime, Undo Journal, Contradiction Audit, Telemetry & UI Control Bus
  getAgentTakeoverState: () => Promise<IpcResult<AgentTakeoverState>>
  setAgentAutonomyMode: (input: {
    autonomyMode: AgentAutonomyMode
  }) => Promise<IpcResult<AgentTakeoverState>>
  pauseAgentTakeover: () => Promise<IpcResult<AgentTakeoverState>>
  resumeAgentTakeover: () => Promise<IpcResult<AgentTakeoverState>>
  listAgentUndoJournal: (input?: {
    limit?: number
    includeUndone?: boolean
  }) => Promise<IpcResult<AgentUndoEntry[]>>
  undoAgentAction: (input?: { entryId?: string }) => Promise<IpcResult<AgentUndoActionResult>>
  auditLedgerContradictions: (input?: {
    asOfDate?: string
    rulesFilter?: ContradictionRuleCode[]
    privacyRatioOnly?: boolean
  }) => Promise<IpcResult<ContradictionAuditReport>>
  getBeginnerPortfolioBrief: (input?: {
    scope?: ViewScope
    groupScopeKey?: string
    asOfDate?: string
    privacyRatioOnly?: boolean
  }) => Promise<IpcResult<BeginnerPortfolioBrief>>
  applySafeLedgerRepair: (
    input: ApplySafeRepairInput
  ) => Promise<IpcResult<ApplySafeRepairResult>>
  listRuntimeHealthEvents: (input?: {
    limit?: number
    severity?: RuntimeHealthSeverity
    kind?: RuntimeHealthEventKind
    since?: string
  }) => Promise<IpcResult<RuntimeHealthFeedResult>>
  reportRendererError: (input: {
    code: string
    kind?: 'renderer_ui_error' | 'renderer_console_error'
    activeView?: string
  }) => Promise<IpcResult<{ recorded: boolean }>>
  reportAgentUiState: (input: {
    activeView?: string
    activeModal?: string | null
    aiDrawerOpen?: boolean
    selectedSymbol?: string | null
    viewScope?: ViewScope
    displayCurrency?: string
    hasBootstrapError?: boolean
    recentToastCodes?: string[]
  }) => Promise<IpcResult<RendererUiStateSnapshot>>

  // v1.4.0 Deep Analytics, Direct API Key, Weekly Patrol, NL Quick Entry, Demo Sandbox, Templates, Tags & Sync
  getTwrrBenchmarkOverlay: (
    input?: import('./v14Contracts').GetTwrrBenchmarkOverlayInput
  ) => Promise<IpcResult<import('./v14Contracts').TwrrBenchmarkOverlayResponse>>
  getThreeFactorAttribution: (
    input?: import('./v14Contracts').GetThreeFactorAttributionInput
  ) => Promise<IpcResult<import('./v14Contracts').ThreeFactorAttributionResult>>
  getDividendCalendarV14: (
    input?: import('./v14Contracts').GetDividendCalendarV14Input
  ) => Promise<IpcResult<import('./v14Contracts').DividendCalendarV14Result>>
  runWhatIfStress: (
    input: import('./v14Contracts').RunWhatIfStressInput
  ) => Promise<IpcResult<import('./v14Contracts').WhatIfStressResult>>
  simulateLumpSumVsDca: (
    input: import('./v14Contracts').SimulateLumpSumVsDcaInput
  ) => Promise<IpcResult<import('./v14Contracts').LumpSumVsDcaSimulationResult>>

  saveDirectApiKeyConfig: (
    input: import('./v14Contracts').SaveDirectApiKeyConfigIpcInput
  ) => Promise<IpcResult<LocalAgentConfigRecord>>
  clearDirectApiKey: () => Promise<IpcResult<LocalAgentConfigRecord>>
  testDirectApiKeyConnection: () => Promise<
    IpcResult<import('./v14Contracts').DirectApiKeyTestIpcResult>
  >
  getPatrolSchedule: () => Promise<
    IpcResult<import('./v14Contracts').WeeklyPatrolScheduleIpcConfig>
  >
  updatePatrolSchedule: (
    input: import('./v14Contracts').UpdateWeeklyPatrolScheduleIpcInput
  ) => Promise<IpcResult<import('./v14Contracts').WeeklyPatrolScheduleIpcConfig>>
  runWeeklyPatrolNow: (
    input?: import('./v14Contracts').RunWeeklyPatrolNowIpcInput
  ) => Promise<IpcResult<import('./v14Contracts').RunWeeklyPatrolNowIpcResult>>
  listWeeklyBriefs: () => Promise<IpcResult<import('./v14Contracts').AiWeeklyBriefV1[]>>
  parseNlQuickEntry: (
    input: import('./v14Contracts').ParseNlQuickEntryIpcInput
  ) => Promise<IpcResult<import('./v14Contracts').ParseNlQuickEntryIpcResult>>
  confirmNlQuickEntryDraft: (
    input: import('./v14Contracts').ConfirmNlQuickEntryDraftIpcInput
  ) => Promise<IpcResult<import('./v14Contracts').ConfirmNlQuickEntryDraftIpcResult>>

  getDemoSandboxStatus: () => Promise<IpcResult<import('./v14Contracts').DemoSandboxStatusIpc>>
  enterDemoSandbox: (
    input?: import('./v14Contracts').EnterDemoSandboxIpcInput
  ) => Promise<IpcResult<import('./v14Contracts').DemoSandboxTransitionIpcResult>>
  exitDemoSandbox: () => Promise<
    IpcResult<import('./v14Contracts').DemoSandboxTransitionIpcResult>
  >
  resetDemoSandbox: (
    input?: import('./v14Contracts').EnterDemoSandboxIpcInput
  ) => Promise<IpcResult<import('./v14Contracts').DemoSandboxTransitionIpcResult>>

  getImportSampleCsv: (
    input: import('./v14Contracts').GetImportSampleCsvIpcInput
  ) => Promise<IpcResult<import('./v14Contracts').GetImportSampleCsvIpcResult>>
  listStrategyTags: (
    input?: import('./v14Contracts').ListStrategyTagsIpcInput
  ) => Promise<IpcResult<import('./v14Contracts').StrategyTagsOverviewResult>>
  setAssetStrategyTags: (
    input: import('./v14Contracts').SetAssetStrategyTagsIpcInput
  ) => Promise<IpcResult<import('./v14Contracts').SetAssetStrategyTagsIpcResult>>
  upsertCustomStrategyTag: (
    input: import('./v14Contracts').UpsertCustomStrategyTagIpcInput
  ) => Promise<IpcResult<import('./v14Contracts').StrategyTagDefinition[]>>
  deleteCustomStrategyTag: (
    input: import('./v14Contracts').DeleteCustomStrategyTagIpcInput
  ) => Promise<IpcResult<import('./v14Contracts').StrategyTagDefinition[]>>

  getS3SyncConfig: () => Promise<IpcResult<import('./v14Contracts').DesktopS3ConfigIpcRecord>>
  saveS3SyncConfig: (
    input: import('./v14Contracts').SaveDesktopS3ConfigIpcInput
  ) => Promise<IpcResult<import('./v14Contracts').DesktopS3ConfigIpcRecord>>
  clearS3SyncConfig: () => Promise<IpcResult<import('./v14Contracts').DesktopS3ConfigIpcRecord>>
  testS3SyncConnection: () => Promise<IpcResult<TestSyncConnectionResult>>
  detectCloudSyncFolders: () => Promise<
    IpcResult<import('./v14Contracts').DetectedCloudFolderIpcItem[]>
  >
  getSyncOverwritePolicy: () => Promise<
    IpcResult<import('./v14Contracts').SyncOverwritePolicySummaryIpc>
  >
  previewOverwriteSync: (
    input: import('./v14Contracts').SyncOverwritePreviewIpcInput
  ) => Promise<IpcResult<import('./v14Contracts').SyncOverwritePreviewIpcResult>>
  executeOverwriteSync: (
    input: import('./v14Contracts').SyncOverwriteExecuteIpcInput
  ) => Promise<IpcResult<import('./v14Contracts').SyncOverwriteExecutionIpcResult>>

  // Window & OS Shell
  minimizeWindow: () => Promise<IpcResult<void>>
  toggleMaximizeWindow: () => Promise<IpcResult<{ maximized: boolean }>>
  closeWindow: () => Promise<IpcResult<void>>
  isWindowMaximized: () => Promise<IpcResult<{ maximized: boolean }>>
  openPathInExplorer: (input: { target: 'backups' | 'logs' | 'corrupted' }) => Promise<IpcResult<void>>
  setZoomFactor?: (factor: number) => number
  getZoomFactor?: () => number

  // Push event listeners
  onLockStateChanged: (cb: (status: SecurityStatus) => void) => () => void
  onDbHealthChanged: (cb: (payload: DbHealthStatus | DbHealthChangedEvent) => void) => () => void
  onQuotesUpdated: (cb: (result: QuoteRefreshResult) => void) => () => void
  onAlertTriggered: (cb: (event: AlertEventRecord) => void) => () => void
  onPrivacyBlurChanged: (cb: (blur: boolean) => void) => () => void
  onMcpApprovalRequested: (cb: (approval: McpPendingApprovalRecord) => void) => () => void
  onAgentStreamEvent: (cb: (event: AgentStreamEvent) => void) => () => void
  onBrokerDropFolderEvent: (cb: (event: FirstradeDropFolderEvent) => void) => () => void
  onSchwabCallbackEvent: (cb: (event: SchwabOAuthCallbackEvent) => void) => () => void
  onTrayAction: (cb: (action: TrayActionType) => void) => () => void
  onBrokerTradeApprovalRequested: (cb: (approval: BrokerPendingTradeApproval) => void) => () => void
  onBrokerIbkrRepliesUpdated: (cb: (replies: PendingIbkrReplyChallenge[]) => void) => () => void
  onLanDraftReceived: (cb: (event: LanSyncDraftReceivedEvent) => void) => () => void
  onLedgerMutated: (cb: (event: LedgerMutatedEvent) => void) => () => void
  onAgentUiCommand: (cb: (command: AgentUiCommand) => void) => () => void
  onAgentTakeoverState: (cb: (state: AgentTakeoverState) => void) => () => void
  onRuntimeHealthEvent: (cb: (event: RuntimeHealthEvent) => void) => () => void
}

export type FolioBridgeApi = FolioApi
export type GildstepApi = FolioApi
export * from './v14Contracts'

declare global {
  interface Window {
    folioApi: FolioApi
  }
}
