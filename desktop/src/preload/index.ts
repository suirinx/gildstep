import { contextBridge, ipcRenderer, webFrame } from 'electron'
import {
  IPC_CHANNELS,
  IPC_EVENTS,
  type FolioApi,
  type IpcClientContext,
  type IpcResult
} from '../shared/types/ipc'
import {
  ROUND5_IPC_CHANNELS,
  type GildstepRound5Api
} from '../shared/schemas/round5PreloadTypes'

export const MIN_UI_ZOOM_FACTOR = 0.8
export const MAX_UI_ZOOM_FACTOR = 1.4

export function clampZoomFactor(factor: number): number {
  if (typeof factor !== 'number' || !Number.isFinite(factor)) return 1
  return Math.min(MAX_UI_ZOOM_FACTOR, Math.max(MIN_UI_ZOOM_FACTOR, Math.round(factor * 100) / 100))
}

export interface IpcRendererLike {
  invoke: (channel: string, ...args: unknown[]) => Promise<unknown>
  on: (channel: string, listener: (event: unknown, ...args: unknown[]) => void) => void
  removeListener: (channel: string, listener: (event: unknown, ...args: unknown[]) => void) => void
}

function subscribeEvent<T>(
  ipc: IpcRendererLike,
  channel: string,
  cb: (payload: T) => void
): () => void {
  const listener = (_event: unknown, payload: unknown): void => {
    cb(payload as T)
  }
  ipc.on(channel, listener)
  return () => {
    ipc.removeListener(channel, listener)
  }
}

/**
 * Creates the sandbox-safe, strictly whitelisted `window.folioApi` bridge (Spec §5.3).
 * Never exposes raw `ipcRenderer` or Electron event metadata to the renderer world.
 */
export function createFolioApi(ipc: IpcRendererLike): FolioApi {
  let clientContext: IpcClientContext | null = null

  const invoke = <T>(channel: string, payload?: unknown): Promise<T> => {
    if (clientContext !== null) {
      return ipc.invoke(channel, payload, { ...clientContext }) as Promise<T>
    }
    if (payload === undefined) {
      return ipc.invoke(channel) as Promise<T>
    }
    return ipc.invoke(channel, payload) as Promise<T>
  }

  return {
    // Client Context Binding (Hardening:)
    setClientContext: (ctx) => {
      clientContext = ctx ? { ...ctx } : null
    },

    // App & Profiles
    ping: () => invoke(IPC_CHANNELS.APP_PING),
    getLocale: () => invoke(IPC_CHANNELS.APP_GET_LOCALE),
    setLocale: (preference) => invoke(IPC_CHANNELS.APP_SET_LOCALE, preference),
    getBootstrapState: () => invoke(IPC_CHANNELS.APP_GET_BOOTSTRAP),
    getSettings: () => invoke(IPC_CHANNELS.APP_GET_SETTINGS),
    updateSettings: (input) => invoke(IPC_CHANNELS.APP_UPDATE_SETTINGS, input),
    switchProfile: (profile) => invoke(IPC_CHANNELS.APP_SWITCH_PROFILE, profile),
    resetDemoProfile: () => invoke(IPC_CHANNELS.APP_RESET_DEMO),

    // Security & Device Lock
    getSecurityStatus: () => invoke(IPC_CHANNELS.SECURITY_GET_STATUS),
    setupPin: (input) => invoke(IPC_CHANNELS.SECURITY_SETUP_PIN, input),
    verifyPin: (input) => invoke(IPC_CHANNELS.SECURITY_VERIFY_PIN, input),
    changePin: (input) => invoke(IPC_CHANNELS.SECURITY_CHANGE_PIN, input),
    disablePin: (input) => invoke(IPC_CHANNELS.SECURITY_DISABLE_PIN, input),
    lock: () => invoke(IPC_CHANNELS.SECURITY_LOCK),
    setPrivacyBlur: (input) => invoke(IPC_CHANNELS.SECURITY_SET_PRIVACY_BLUR, input),
    resetCorruptedLockConfig: (input) => invoke(IPC_CHANNELS.SECURITY_RESET_CORRUPTED_LOCK, input),

    // Portfolio
    getOverview: (input) => invoke(IPC_CHANNELS.PORTFOLIO_GET_OVERVIEW, input),
    listGroups: () => invoke(IPC_CHANNELS.PORTFOLIO_LIST_GROUPS),
    upsertGroup: (input) => invoke(IPC_CHANNELS.PORTFOLIO_UPSERT_GROUP, input),
    deleteGroup: (input) => invoke(IPC_CHANNELS.PORTFOLIO_DELETE_GROUP, input),
    listAccounts: (input) => invoke(IPC_CHANNELS.PORTFOLIO_LIST_ACCOUNTS, input),
    upsertAccount: (input) => invoke(IPC_CHANNELS.PORTFOLIO_UPSERT_ACCOUNT, input),
    archiveAccount: (input) => invoke(IPC_CHANNELS.PORTFOLIO_ARCHIVE_ACCOUNT, input),
    listAssets: (input) => invoke(IPC_CHANNELS.PORTFOLIO_LIST_ASSETS, input),
    upsertAsset: (input) => invoke(IPC_CHANNELS.PORTFOLIO_UPSERT_ASSET, input),
    archiveAsset: (input) => invoke(IPC_CHANNELS.PORTFOLIO_ARCHIVE_ASSET, input),
    listPositions: (input) => invoke(IPC_CHANNELS.PORTFOLIO_LIST_POSITIONS, input),
    listCashBalances: (input) => invoke(IPC_CHANNELS.PORTFOLIO_LIST_CASH_BALANCES, input),
    createSnapshot: (input) => invoke(IPC_CHANNELS.PORTFOLIO_CREATE_SNAPSHOT, input),
    getTwrSeries: (input) => invoke(IPC_CHANNELS.PORTFOLIO_GET_TWR_SERIES, input),

    // Ledger
    listEvents: (filter) => invoke(IPC_CHANNELS.LEDGER_LIST_EVENTS, filter),
    listPendingFundSubscriptions: () => invoke(IPC_CHANNELS.LEDGER_LIST_PENDING_FUNDS),
    recordTrade: (input) => invoke(IPC_CHANNELS.LEDGER_RECORD_TRADE, input),
    recordCalibration: (input) => invoke(IPC_CHANNELS.LEDGER_RECORD_CALIBRATION, input),
    recordCashCheckpoint: (input) => invoke(IPC_CHANNELS.LEDGER_RECORD_CASH_CHECKPOINT, input),
    confirmPendingFund: (input) => invoke(IPC_CHANNELS.LEDGER_CONFIRM_PENDING_FUND, input),
    reverseEvent: (input) => invoke(IPC_CHANNELS.LEDGER_REVERSE_EVENT, input),

    // Recurring Obligations
    listRecurringObligations: () => invoke(IPC_CHANNELS.OBLIGATIONS_LIST_RECURRING),
    upsertRecurringObligation: (input) => invoke(IPC_CHANNELS.OBLIGATIONS_UPSERT_RECURRING, input),
    listObligationInstances: (input) => invoke(IPC_CHANNELS.OBLIGATIONS_LIST_INSTANCES, input),
    updateObligationInstance: (input) => invoke(IPC_CHANNELS.OBLIGATIONS_UPDATE_INSTANCE, input),
    listRepaymentPayments: (input) => invoke(IPC_CHANNELS.OBLIGATIONS_LIST_PAYMENTS, input),
    recordRepayment: (input) => invoke(IPC_CHANNELS.OBLIGATIONS_RECORD_REPAYMENT, input),
    reverseRepayment: (input) => invoke(IPC_CHANNELS.OBLIGATIONS_REVERSE_REPAYMENT, input),
    getCashMetrics: (input) => invoke(IPC_CHANNELS.OBLIGATIONS_GET_CASH_METRICS, input),

    // Rebalance
    getRebalanceTarget: (input) => invoke(IPC_CHANNELS.REBALANCE_GET_TARGET, input),
    saveRebalanceTarget: (input) => invoke(IPC_CHANNELS.REBALANCE_SAVE_TARGET, input),
    simulateRebalancePlan: (input) => invoke(IPC_CHANNELS.REBALANCE_SIMULATE_PLAN, input),

    // Quotes & FX
    refreshQuotesNow: () => invoke(IPC_CHANNELS.QUOTES_REFRESH_NOW),
    listQuotes: () => invoke(IPC_CHANNELS.QUOTES_LIST),
    setManualQuoteOverride: (input) => invoke(IPC_CHANNELS.QUOTES_SET_MANUAL_OVERRIDE, input),
    clearManualQuoteOverride: (input) => invoke(IPC_CHANNELS.QUOTES_CLEAR_MANUAL_OVERRIDE, input),
    listFxRates: () => invoke(IPC_CHANNELS.QUOTES_LIST_FX),
    setManualFxOverride: (input) => invoke(IPC_CHANNELS.QUOTES_SET_MANUAL_FX_OVERRIDE, input),
    testProxy: (input) => invoke(IPC_CHANNELS.QUOTES_TEST_PROXY, input),

    // Journals
    listJournals: (input) => invoke(IPC_CHANNELS.JOURNAL_LIST, input),
    upsertJournal: (input) => invoke(IPC_CHANNELS.JOURNAL_UPSERT, input),

    // Alerts
    listAlertRules: () => invoke(IPC_CHANNELS.ALERTS_LIST_RULES),
    upsertAlertRule: (input) => invoke(IPC_CHANNELS.ALERTS_UPSERT_RULE, input),
    deleteAlertRule: (input) => invoke(IPC_CHANNELS.ALERTS_DELETE_RULE, input),
    listAlertEvents: (input) => invoke(IPC_CHANNELS.ALERTS_LIST_EVENTS, input),
    acknowledgeAlertEvent: (input) => invoke(IPC_CHANNELS.ALERTS_ACK_EVENT, input),
    evaluateAlertsNow: () => invoke(IPC_CHANNELS.ALERTS_EVALUATE_NOW),

    // Backup, Recovery & Reports
    listBackups: () => invoke(IPC_CHANNELS.BACKUP_LIST),
    createAutoSnapshot: () => invoke(IPC_CHANNELS.BACKUP_CREATE_AUTO),
    exportEncryptedBackup: (input) => invoke(IPC_CHANNELS.BACKUP_EXPORT_ENCRYPTED, input),
    restoreFromBackupFile: (input) => invoke(IPC_CHANNELS.BACKUP_RESTORE_FROM_FILE, input),
    getDbHealth: () => invoke(IPC_CHANNELS.BACKUP_GET_DB_HEALTH),
    retryOpenDatabase: () => invoke(IPC_CHANNELS.BACKUP_RETRY_OPEN),
    exportMonthlyReport: (input) => invoke(IPC_CHANNELS.BACKUP_EXPORT_MONTHLY_REPORT, input),

    // CSV, Paste, Presets & Import Rules
    pickAndPreviewCsv: (input) => invoke(IPC_CHANNELS.CSV_PICK_AND_PREVIEW, input),
    previewPasteCsv: (input) => invoke(IPC_CHANNELS.CSV_PREVIEW_PASTE, input),
    revalidateCsvPreview: (input) => invoke(IPC_CHANNELS.CSV_REVALIDATE_PREVIEW, input),
    commitCsvImport: (input) => invoke(IPC_CHANNELS.CSV_COMMIT_IMPORT, input),
    exportLedgerCsv: (filter) => invoke(IPC_CHANNELS.CSV_EXPORT_LEDGER, filter),
    listImportRules: (input) => invoke(IPC_CHANNELS.IMPORT_RULES_LIST, input),
    createImportRule: (input) => invoke(IPC_CHANNELS.IMPORT_RULES_CREATE, input),
    updateImportRule: (input) => invoke(IPC_CHANNELS.IMPORT_RULES_UPDATE, input),
    deleteImportRule: (input) => invoke(IPC_CHANNELS.IMPORT_RULES_DELETE, input),

    // Quick Monthly Check-in (月底 3 分钟快速盘点)
    getQuickCheckinDraft: (input) => invoke(IPC_CHANNELS.CHECKIN_GET_DRAFT, input),
    commitQuickCheckinBatch: (input) => invoke(IPC_CHANNELS.CHECKIN_COMMIT_BATCH, input),

    // Cross-Account Shared Instruments & Forward Observations
    listInstruments: (input) => invoke(IPC_CHANNELS.INSTRUMENTS_LIST, input),
    listInstrumentObservations: (input) =>
      invoke(IPC_CHANNELS.INSTRUMENTS_LIST_OBSERVATIONS, input),

    // Benchmarks & v0.3 Analytics Workbench (Schema v4)
    listBenchmarks: (input) => invoke(IPC_CHANNELS.BENCHMARKS_LIST, input),
    createBlendBenchmark: (input) => invoke(IPC_CHANNELS.BENCHMARKS_CREATE_BLEND, input),
    deleteBenchmark: (input) => invoke(IPC_CHANNELS.BENCHMARKS_DELETE, input),
    importBenchmarkPoints: (input) => invoke(IPC_CHANNELS.BENCHMARKS_IMPORT_POINTS, input),
    refreshBenchmarks: (input) => invoke(IPC_CHANNELS.BENCHMARKS_REFRESH, input),
    getBenchmarkComparison: (input) =>
      invoke(IPC_CHANNELS.ANALYTICS_GET_BENCHMARK_COMPARISON, input),
    getBuyAndHoldComparison: (input) => invoke(IPC_CHANNELS.ANALYTICS_GET_BUY_AND_HOLD, input),
    getHeatmapAndRisk: (input) => invoke(IPC_CHANNELS.ANALYTICS_GET_HEATMAP_AND_RISK, input),
    getHoldingContributions: (input) => invoke(IPC_CHANNELS.ANALYTICS_GET_CONTRIBUTIONS, input),
    getSankeyAndXray: (input) => invoke(IPC_CHANNELS.ANALYTICS_GET_SANKEY_AND_XRAY, input),
    getAssetReview: (input) => invoke(IPC_CHANNELS.ANALYTICS_GET_ASSET_REVIEW, input),

    // v0.4 Income, Taxonomy, Watchlist & Look-Through (Schema v5)
    getIncomeCalendar: (input) => invoke(IPC_CHANNELS.INCOME_GET_CALENDAR, input),
    createIncomeAnnouncement: (input) => invoke(IPC_CHANNELS.INCOME_CREATE_ANNOUNCEMENT, input),
    deleteIncomeAnnouncement: (input) => invoke(IPC_CHANNELS.INCOME_DELETE_ANNOUNCEMENT, input),
    recordTaxAdjustment: (input) => invoke(IPC_CHANNELS.INCOME_RECORD_TAX_ADJUSTMENT, input),
    listTaxonomies: () => invoke(IPC_CHANNELS.TAXONOMY_LIST),
    createTaxonomyDimension: (input) => invoke(IPC_CHANNELS.TAXONOMY_CREATE_DIMENSION, input),
    createTaxonomyNode: (input) => invoke(IPC_CHANNELS.TAXONOMY_CREATE_NODE, input),
    setAssetTaxonomyAssignments: (input) => invoke(IPC_CHANNELS.TAXONOMY_SET_ASSIGNMENTS, input),
    getTaxonomyBreakdown: (input) => invoke(IPC_CHANNELS.TAXONOMY_GET_BREAKDOWN, input),
    simulateTaxonomyRebalance: (input) => invoke(IPC_CHANNELS.TAXONOMY_SIMULATE_REBALANCE, input),
    listWatchlist: () => invoke(IPC_CHANNELS.WATCHLIST_LIST),
    addWatchlistItem: (input) => invoke(IPC_CHANNELS.WATCHLIST_ADD, input),
    updateWatchlistItem: (input) => invoke(IPC_CHANNELS.WATCHLIST_UPDATE, input),
    removeWatchlistItem: (input) => invoke(IPC_CHANNELS.WATCHLIST_REMOVE, input),
    refreshWatchlistQuotes: (input) => invoke(IPC_CHANNELS.WATCHLIST_REFRESH_QUOTES, input),
    listFundDisclosures: (input) => invoke(IPC_CHANNELS.LOOKTHROUGH_LIST_DISCLOSURES, input),
    importFundDisclosure: (input) => invoke(IPC_CHANNELS.LOOKTHROUGH_IMPORT_DISCLOSURE, input),
    refreshFundDisclosure: (input) => invoke(IPC_CHANNELS.LOOKTHROUGH_REFRESH_FUND, input),
    computeLookthrough: (input) => invoke(IPC_CHANNELS.LOOKTHROUGH_COMPUTE, input),

    // v0.5 Market Intel, KOL Sandbox, Privacy-Safe Share Card, OCR, Local MCP & Emergency Kit (Schema v6)
    listIntelFeeds: () => invoke(IPC_CHANNELS.INTEL_LIST_FEEDS),
    addCustomIntelFeed: (input) => invoke(IPC_CHANNELS.INTEL_ADD_CUSTOM_FEED, input),
    toggleIntelFeed: (input) => invoke(IPC_CHANNELS.INTEL_TOGGLE_FEED, input),
    deleteIntelFeed: (input) => invoke(IPC_CHANNELS.INTEL_DELETE_FEED, input),
    refreshIntelFeeds: (input) => invoke(IPC_CHANNELS.INTEL_REFRESH_FEEDS, input),
    listIntelItems: (input) => invoke(IPC_CHANNELS.INTEL_LIST_ITEMS, input),
    listKolPortfolios: () => invoke(IPC_CHANNELS.KOL_LIST_PORTFOLIOS),
    importCustomKol: (input) => invoke(IPC_CHANNELS.KOL_IMPORT_CUSTOM, input),
    deleteKolPortfolio: (input) => invoke(IPC_CHANNELS.KOL_DELETE_PORTFOLIO, input),
    refreshSec13f: (input) => invoke(IPC_CHANNELS.KOL_REFRESH_13F, input),
    simulateKolPortfolio: (input) => invoke(IPC_CHANNELS.KOL_SIMULATE, input),
    getShareCardPayload: (input) => invoke(IPC_CHANNELS.SHARE_GET_CARD_PAYLOAD, input),
    getOcrSettings: () => invoke(IPC_CHANNELS.OCR_GET_SETTINGS),
    updateOcrSettings: (input) => invoke(IPC_CHANNELS.OCR_UPDATE_SETTINGS, input),
    pickAndParseOcrImage: (input) => invoke(IPC_CHANNELS.OCR_PICK_AND_PARSE_IMAGE, input),
    getMcpStatus: () => invoke(IPC_CHANNELS.MCP_GET_STATUS),
    updateMcpSettings: (input) => invoke(IPC_CHANNELS.MCP_UPDATE_SETTINGS, input),
    rotateMcpToken: () => invoke(IPC_CHANNELS.MCP_ROTATE_TOKEN),
    exportEmergencyKit: (input) => invoke(IPC_CHANNELS.EMERGENCY_EXPORT_KIT, input),
    verifyEmergencyKit: (input) => invoke(IPC_CHANNELS.EMERGENCY_VERIFY_KIT, input),

    // v0.6 Stress Testing, Asset Correlation & Cross-Device Encrypted Sync Mirror
    getStressAndCorrelation: (input) =>
      invoke(IPC_CHANNELS.ANALYTICS_GET_STRESS_AND_CORRELATION, input),
    getSyncMirrorStatus: () => invoke(IPC_CHANNELS.SYNC_GET_STATUS),
    updateSyncMirrorSettings: (input) => invoke(IPC_CHANNELS.SYNC_UPDATE_SETTINGS, input),
    pickSyncMirrorFolder: () => invoke(IPC_CHANNELS.SYNC_PICK_FOLDER),
    testSyncMirrorConnection: (input) => invoke(IPC_CHANNELS.SYNC_TEST_CONNECTION, input),
    pushSyncMirrorNow: (input) => invoke(IPC_CHANNELS.SYNC_PUSH_NOW, input),
    pullSyncMirrorAndRestore: (input) => invoke(IPC_CHANNELS.SYNC_PULL_AND_RESTORE, input),

    // v0.7 Reconciliation Lock, Waterfall/Health, Four-Buckets, Risk Exposure,
    //      Backup Sandbox Drill, GitHub Update Check & Local Agent Research Workbench
    listReconciliationLocks: (input) => invoke(IPC_CHANNELS.RECONCILIATION_LIST_LOCKS, input),
    setReconciliationLock: (input) => invoke(IPC_CHANNELS.RECONCILIATION_SET_LOCK, input),
    deleteReconciliationLock: (input) => invoke(IPC_CHANNELS.RECONCILIATION_DELETE_LOCK, input),
    getReconciliationStatus: (input) => invoke(IPC_CHANNELS.RECONCILIATION_GET_STATUS, input),
    getWaterfallAndHealth: (input) =>
      invoke(IPC_CHANNELS.ANALYTICS_GET_WATERFALL_AND_HEALTH, input),
    getFourBuckets: (input) => invoke(IPC_CHANNELS.ANALYTICS_GET_FOUR_BUCKETS, input),
    getRiskExposure: (input) => invoke(IPC_CHANNELS.ANALYTICS_GET_RISK_EXPOSURE, input),
    runBackupSandboxDrill: (input) => invoke(IPC_CHANNELS.BACKUP_RUN_SANDBOX_DRILL, input),
    getLastBackupDrill: () => invoke(IPC_CHANNELS.BACKUP_GET_LAST_DRILL),
    pickEncryptedBackupFile: () => invoke(IPC_CHANNELS.BACKUP_PICK_ENCRYPTED_FILE),
    checkGithubUpdate: (input) => invoke(IPC_CHANNELS.APP_CHECK_GITHUB_UPDATE, input),
    openGithubReleaseUrl: (input) => invoke(IPC_CHANNELS.APP_OPEN_RELEASE_URL, input),
    getAgentConfig: () => invoke(IPC_CHANNELS.AGENT_GET_CONFIG),
    updateAgentConfig: (input) => invoke(IPC_CHANNELS.AGENT_UPDATE_CONFIG, input),
    pickCustomAgentCli: () => invoke(IPC_CHANNELS.AGENT_PICK_CUSTOM_CLI),
    clearCustomAgentCli: () => invoke(IPC_CHANNELS.AGENT_CLEAR_CUSTOM_CLI),
    detectAgentProviders: () => invoke(IPC_CHANNELS.AGENT_DETECT_PROVIDERS),
    buildAgentContextPack: (input) => invoke(IPC_CHANNELS.AGENT_BUILD_CONTEXT_PACK, input),
    runLocalAgentAnalysis: (input) => invoke(IPC_CHANNELS.AGENT_RUN_LOCAL_ANALYSIS, input),
    cancelLocalAgentRun: (input) => invoke(IPC_CHANNELS.AGENT_CANCEL_RUN, input),
    importManualAgentResult: (input) => invoke(IPC_CHANNELS.AGENT_IMPORT_MANUAL_RESULT, input),
    listResearchReports: (input) => invoke(IPC_CHANNELS.AGENT_LIST_REPORTS, input),
    getResearchReport: (input) => invoke(IPC_CHANNELS.AGENT_GET_REPORT, input),
    deleteResearchReport: (input) => invoke(IPC_CHANNELS.AGENT_DELETE_REPORT, input),
    listDecisionSignals: (input) => invoke(IPC_CHANNELS.AGENT_LIST_SIGNALS, input),
    updateDecisionSignalStatus: (input) => invoke(IPC_CHANNELS.AGENT_UPDATE_SIGNAL_STATUS, input),
    evaluateDecisionSignalOutcomes: (input) => invoke(IPC_CHANNELS.AGENT_EVALUATE_OUTCOMES, input),
    getDecisionSignalStats: (input) => invoke(IPC_CHANNELS.AGENT_GET_SIGNAL_STATS, input),
    getWatchlistNextActions: () => invoke(IPC_CHANNELS.WATCHLIST_GET_NEXT_ACTIONS),

    // v0.10 Global Index Pulse, Single-Instrument Research Dossier & System Doctor
    getBenchmarkPulse: () => invoke(IPC_CHANNELS.BENCHMARKS_PULSE),
    getInstrumentDossier: (input) => invoke(IPC_CHANNELS.DOSSIER_GET, input),
    getDataCapabilityOverview: () => invoke(IPC_CHANNELS.DIAGNOSTICS_CAPABILITY),
    runSystemDoctor: (input) => invoke(IPC_CHANNELS.DIAGNOSTICS_RUN_DOCTOR, input),

    // v0.11 Independent market-cache.db, Technical Indicators, Market Regime & Research Memory
    getMarketCacheStatus: () => invoke(IPC_CHANNELS.MARKET_CACHE_STATUS),
    syncSymbolOhlcv: (input) => invoke(IPC_CHANNELS.MARKET_CACHE_SYNC_SYMBOL, input),
    getOhlcvIndicators: (input) => invoke(IPC_CHANNELS.MARKET_CACHE_GET_INDICATORS, input),
    rebuildMarketCache: () => invoke(IPC_CHANNELS.MARKET_CACHE_REBUILD),
    getMarketRegimeSnapshot: () => invoke(IPC_CHANNELS.MARKET_REGIME_GET),
    listResearchMemory: (input) => invoke(IPC_CHANNELS.RESEARCH_MEMORY_LIST, input),

    // v0.12 Pre-Trade Impact Simulator, Zero-LLM Quant Trio, Trading Behavior Analytics & Batch OHLCV Sync
    simulatePreTradeImpact: (input) => invoke(IPC_CHANNELS.PRETRADE_SIMULATE, input),
    screenQuantUniverse: (input) => invoke(IPC_CHANNELS.QUANT_SCREEN_UNIVERSE, input),
    computeEtfRotation: (input) => invoke(IPC_CHANNELS.QUANT_ETF_ROTATION, input),
    runQuantBacktest: (input) => invoke(IPC_CHANNELS.QUANT_RUN_BACKTEST, input),
    getTradingBehaviorReview: (input) => invoke(IPC_CHANNELS.BEHAVIOR_GET_REVIEW, input),
    syncBatchOhlcv: (input) => invoke(IPC_CHANNELS.MARKET_CACHE_SYNC_BATCH, input),

    // v0.13 CYQ Chip Distribution, Short-Term Sentiment/Ladder/LHB & Isolated Paper/Loopback Auto-Execution
    getChipDistribution: (input) => invoke(IPC_CHANNELS.SHORTTERM_GET_CHIP, input),
    refreshShortTermSentiment: (input) => invoke(IPC_CHANNELS.SHORTTERM_REFRESH_SENTIMENT, input),
    getShortTermSentiment: () => invoke(IPC_CHANNELS.SHORTTERM_GET_SENTIMENT),
    getAutoExecutionState: () => invoke(IPC_CHANNELS.EXECUTION_GET_STATE),
    updateExecutionConfig: (input) => invoke(IPC_CHANNELS.EXECUTION_UPDATE_CONFIG, input),
    toggleExecutionKillSwitch: (input) => invoke(IPC_CHANNELS.EXECUTION_TOGGLE_KILL_SWITCH, input),
    upsertAutoOrderRule: (input) => invoke(IPC_CHANNELS.EXECUTION_UPSERT_RULE, input),
    deleteAutoOrderRule: (input) => invoke(IPC_CHANNELS.EXECUTION_DELETE_RULE, input),
    evaluateAutoOrderRules: (input) => invoke(IPC_CHANNELS.EXECUTION_EVALUATE_RULES, input),
    placeExecutionOrder: (input) => invoke(IPC_CHANNELS.EXECUTION_PLACE_ORDER, input),
    confirmExecutionOrder: (input) => invoke(IPC_CHANNELS.EXECUTION_CONFIRM_ORDER, input),
    cancelExecutionOrder: (input) => invoke(IPC_CHANNELS.EXECUTION_CANCEL_ORDER, input),
    resetPaperAccount: (input) => invoke(IPC_CHANNELS.EXECUTION_RESET_PAPER, input),

    // v1.0.0 Fundamentals, Macro Risk Factors, Locked-Symbol Follow-Up Q&A, Native Claude CLI Bind & OCR Watchlist Batch
    getFundamentalsSnapshot: (input) => invoke(IPC_CHANNELS.FUNDAMENTALS_GET, input),
    getMacroRiskIndicators: (input) => invoke(IPC_CHANNELS.MACRO_RISK_GET, input),
    askSymbolFollowUp: (input) => invoke(IPC_CHANNELS.AGENT_ASK_SYMBOL_FOLLOWUP, input),
    bindClaudeCli: () => invoke(IPC_CHANNELS.AGENT_BIND_CLAUDE_CLI),
    importOcrWatchlistText: (input) => invoke(IPC_CHANNELS.OCR_IMPORT_WATCHLIST_TEXT, input),

    // v1.0.1 App Updater & Unified 3-CLI Bind (claude / codex / agy)
    getAppUpdateState: () => invoke(IPC_CHANNELS.APP_UPDATE_GET_STATE),
    setAppUpdateSettings: (input) => invoke(IPC_CHANNELS.APP_UPDATE_SET_SETTINGS, input),
    downloadAppUpdate: (input) => invoke(IPC_CHANNELS.APP_UPDATE_DOWNLOAD, input),
    installAppUpdate: (input) => invoke(IPC_CHANNELS.APP_UPDATE_INSTALL, input),
    bindProviderCli: (input) => invoke(IPC_CHANNELS.AGENT_BIND_PROVIDER_CLI, input),

    // v1.1.0 Trusted Market Data Quality, Capital Flow & Bilingual Name-to-Code Resolution
    getCapitalFlowSnapshot: (input) => invoke(IPC_CHANNELS.CAPITAL_FLOW_GET, input),
    resolveInstrumentQuery: (input) => invoke(IPC_CHANNELS.INSTRUMENTS_RESOLVE_QUERY, input),
    getInstrumentDataQuality: (input) => invoke(IPC_CHANNELS.MARKET_DATA_QUALITY_GET, input),

    // v1.2.0 Full-Control MCP Approval/Audit, Persistent Multi-Turn Research Sessions,
    //        Declarative Strategies, Candlestick Patterns & Bayesian Calibration
    listMcpPendingApprovals: () => invoke(IPC_CHANNELS.MCP_LIST_PENDING_APPROVALS),
    resolveMcpApproval: (input) => invoke(IPC_CHANNELS.MCP_RESOLVE_APPROVAL, input),
    listMcpActionAudit: (input) => invoke(IPC_CHANNELS.MCP_LIST_ACTION_AUDIT, input),
    listResearchSessions: (input) => invoke(IPC_CHANNELS.RESEARCH_SESSIONS_LIST, input),
    getResearchSession: (input) => invoke(IPC_CHANNELS.RESEARCH_SESSIONS_GET, input),
    deleteResearchSession: (input) => invoke(IPC_CHANNELS.RESEARCH_SESSIONS_DELETE, input),
    evaluateInstrumentStrategies: (input) =>
      invoke(IPC_CHANNELS.STRATEGIES_EVALUATE_INSTRUMENT, input),
    getStrategyCalibrationAndReassess: () =>
      invoke(IPC_CHANNELS.STRATEGIES_GET_CALIBRATION_AND_REASSESS),

    // v1.3.0 Sector Board Rankings & Market Breadth, 5-Tier Controlled Screening Funnel & Walk-Forward Backtesting
    getMarketBreadthAndSectors: (input) =>
      invoke(IPC_CHANNELS.MARKET_BREADTH_SECTORS_GET, input),
    runScreeningFunnel: (input) => invoke(IPC_CHANNELS.QUANT_RUN_SCREENING_FUNNEL, input),

    // v1.4.0 Compliant Multi-Broker Read-Only Sync & Reconciliation (IBKR / Charles Schwab / Firstrade)
    getBrokerSyncStatus: () => invoke(IPC_CHANNELS.BROKER_SYNC_GET_STATUS),
    updateBrokerSyncConfig: (input) => invoke(IPC_CHANNELS.BROKER_SYNC_UPDATE_CONFIG, input),
    pickBrokerDropFolder: () => invoke(IPC_CHANNELS.BROKER_SYNC_PICK_DROP_FOLDER),
    fetchBrokerSyncPreview: (input) => invoke(IPC_CHANNELS.BROKER_SYNC_FETCH_PREVIEW, input),
    commitBrokerSyncPreview: (input) => invoke(IPC_CHANNELS.BROKER_SYNC_COMMIT_PREVIEW, input),
    buildSchwabAuthUrl: (input) => invoke(IPC_CHANNELS.BROKER_SYNC_BUILD_SCHWAB_AUTH_URL, input),

    // v1.5.0 Agent Trajectory Eval, Funnel Prewarm, Custom Declarative Strategies,
    //        Zero-API-Key Symbol Catalysts & Broker OAuth Listener / Drop-Folder Watcher
    runAgentTrajectoryEval: (input) => invoke(IPC_CHANNELS.AGENT_RUN_TRAJECTORY_EVAL, input),
    prewarmFunnelUniverse: (input) => invoke(IPC_CHANNELS.QUANT_PREWARM_FUNNEL_UNIVERSE, input),
    listCustomStrategies: () => invoke(IPC_CHANNELS.QUANT_LIST_CUSTOM_STRATEGIES),
    importCustomStrategies: (input) => invoke(IPC_CHANNELS.QUANT_IMPORT_CUSTOM_STRATEGIES, input),
    deleteCustomStrategy: (input) => invoke(IPC_CHANNELS.QUANT_DELETE_CUSTOM_STRATEGY, input),
    exportCustomStrategies: (input) => invoke(IPC_CHANNELS.QUANT_EXPORT_CUSTOM_STRATEGIES, input),
    getSymbolCatalysts: (input) => invoke(IPC_CHANNELS.INTEL_GET_SYMBOL_CATALYSTS, input),
    startSchwabListener: (input) => invoke(IPC_CHANNELS.BROKER_SYNC_START_SCHWAB_LISTENER, input),
    stopSchwabListener: () => invoke(IPC_CHANNELS.BROKER_SYNC_STOP_SCHWAB_LISTENER),
    setFirstradeWatcher: (input) => invoke(IPC_CHANNELS.BROKER_SYNC_SET_FIRSTRADE_WATCHER, input),
    getBrokerWatcherStatus: () => invoke(IPC_CHANNELS.BROKER_SYNC_GET_WATCHER_STATUS),

    // v1.6.0 Annual Portfolio Attribution, Realized Tax P&L, US 30-Day Wash Sale & Rebalance Execution Progress
    getAnnualAttribution: (input) => invoke(IPC_CHANNELS.ANALYTICS_GET_ANNUAL_ATTRIBUTION, input),

    // v1.7.0 Custom Strategy Backtesting & Cross-Asset Macro Context
    runCustomStrategyBacktest: (input) =>
      invoke(IPC_CHANNELS.QUANT_RUN_CUSTOM_STRATEGY_BACKTEST, input),
    getCrossAssetContext: (input) =>
      invoke(IPC_CHANNELS.INTEL_GET_CROSS_ASSET_CONTEXT, input),

    // v1.8.1 Global Market Trends & Corporate Action Stock Split
    getGlobalMarketTrends: (input) => invoke(IPC_CHANNELS.MARKET_GET_GLOBAL_TRENDS, input),
    applyStockSplit: (input) => invoke(IPC_CHANNELS.PORTFOLIO_APPLY_STOCK_SPLIT, input),

    // v1.9.0 Wealth Management Closure & Persistent AI Copilot Threads
    listLedgerActivities: (input) => invoke(IPC_CHANNELS.WEALTH_LIST_ACTIVITIES, input),
    batchTagActivities: (input) => invoke(IPC_CHANNELS.WEALTH_BATCH_TAG_ACTIVITIES, input),
    reverseLedgerActivity: (input) => invoke(IPC_CHANNELS.WEALTH_REVERSE_ACTIVITY, input),
    editLedgerActivity: (input) => invoke(IPC_CHANNELS.WEALTH_EDIT_LEDGER_ACTIVITY, input),
    getReturnCalendar: (input) => invoke(IPC_CHANNELS.WEALTH_GET_RETURN_CALENDAR, input),
    listWealthGoals: (input) => invoke(IPC_CHANNELS.WEALTH_LIST_GOALS, input),
    upsertWealthGoal: (input) => invoke(IPC_CHANNELS.WEALTH_UPSERT_GOAL, input),
    deleteWealthGoal: (input) => invoke(IPC_CHANNELS.WEALTH_DELETE_GOAL, input),
    listContributionLimits: (input) => invoke(IPC_CHANNELS.WEALTH_LIST_CONTRIBUTION_LIMITS, input),
    upsertContributionLimit: (input) =>
      invoke(IPC_CHANNELS.WEALTH_UPSERT_CONTRIBUTION_LIMIT, input),
    deleteContributionLimit: (input) =>
      invoke(IPC_CHANNELS.WEALTH_DELETE_CONTRIBUTION_LIMIT, input),
    listSipPlans: (input) => invoke(IPC_CHANNELS.WEALTH_LIST_SIP_PLANS, input),
    upsertSipPlan: (input) => invoke(IPC_CHANNELS.WEALTH_UPSERT_SIP_PLAN, input),
    deleteSipPlan: (input) => invoke(IPC_CHANNELS.WEALTH_DELETE_SIP_PLAN, input),
    executeSipPlanNow: (input) => invoke(IPC_CHANNELS.WEALTH_EXECUTE_SIP_PLAN_NOW, input),
    listDividendTaxRules: () => invoke(IPC_CHANNELS.WEALTH_LIST_DIVIDEND_TAX_RULES),
    upsertDividendTaxRule: (input) => invoke(IPC_CHANNELS.WEALTH_UPSERT_DIVIDEND_TAX_RULE, input),
    deleteDividendTaxRule: (input) => invoke(IPC_CHANNELS.WEALTH_DELETE_DIVIDEND_TAX_RULE, input),
    getAfterTaxIncomeForecast: (input) =>
      invoke(IPC_CHANNELS.WEALTH_GET_AFTER_TAX_INCOME_FORECAST, input),
    getPortfolioXray: (input) => invoke(IPC_CHANNELS.WEALTH_GET_PORTFOLIO_XRAY, input),
    getWealthCorrelationMatrix: (input) =>
      invoke(IPC_CHANNELS.WEALTH_GET_CORRELATION_MATRIX, input),
    getFeesDragSummary: (input) => invoke(IPC_CHANNELS.WEALTH_GET_FEES_DRAG_SUMMARY, input),
    listCopilotThreads: (input) => invoke(IPC_CHANNELS.COPILOT_LIST_THREADS, input),
    createCopilotThread: (input) => invoke(IPC_CHANNELS.COPILOT_CREATE_THREAD, input),
    getCopilotMessages: (input) => invoke(IPC_CHANNELS.COPILOT_GET_MESSAGES, input),
    appendCopilotMessage: (input) => invoke(IPC_CHANNELS.COPILOT_APPEND_MESSAGE, input),
    deleteCopilotThread: (input) => invoke(IPC_CHANNELS.COPILOT_DELETE_THREAD, input),

    // v1.9.0 Local AI Agent Evolution (NL Bookkeeping, Local Ollama, Thesis Drift & Redacted Webhook)
    parseNaturalLanguageActions: (input) => invoke(IPC_CHANNELS.AGENT_PARSE_NL_ACTIONS, input),
    executeApprovedDraftActions: (input) => invoke(IPC_CHANNELS.AGENT_EXECUTE_NL_DRAFTS, input),
    listLocalOllamaModels: (input) => invoke(IPC_CHANNELS.AGENT_LIST_OLLAMA_MODELS, input),
    getSymbolThesisDrift: (input) => invoke(IPC_CHANNELS.AGENT_GET_SYMBOL_THESIS_DRIFT, input),
    getRedactedWebhookConfig: () => invoke(IPC_CHANNELS.WEBHOOK_GET_CONFIG),
    updateRedactedWebhookConfig: (input) => invoke(IPC_CHANNELS.WEBHOOK_UPDATE_CONFIG, input),
    testRedactedWebhook: () => invoke(IPC_CHANNELS.WEBHOOK_TEST),
    sendRedactedBriefWebhook: (input) => invoke(IPC_CHANNELS.WEBHOOK_SEND_BRIEF, input),

    // v1.9.1 Dual-Broker Live API & Plan A Mandatory 2-Step Trade Approval Gate
    getBrokerLiveConfig: () => invoke(IPC_CHANNELS.BROKER_LIVE_GET_CONFIG),
    updateIbkrGatewayConfig: (input) =>
      invoke(IPC_CHANNELS.BROKER_LIVE_UPDATE_IBKR_GATEWAY, input),
    testIbkrGatewayConnection: (input) =>
      invoke(IPC_CHANNELS.BROKER_LIVE_TEST_IBKR_GATEWAY, input),
    tickleIbkrGateway: () => invoke(IPC_CHANNELS.BROKER_LIVE_TICKLE_IBKR_GATEWAY),
    getBrokerLiveSnapshot: (input) => invoke(IPC_CHANNELS.BROKER_LIVE_GET_SNAPSHOT, input),
    getBrokerLiveQuotes: (input) => invoke(IPC_CHANNELS.BROKER_LIVE_GET_QUOTES, input),
    getBrokerOptionChain: (input) => invoke(IPC_CHANNELS.BROKER_LIVE_GET_OPTION_CHAIN, input),
    previewBrokerOrderWhatIf: (input) =>
      invoke(IPC_CHANNELS.BROKER_LIVE_PREVIEW_WHATIF, input),
    requestLiveTradeApproval: (input) =>
      invoke(IPC_CHANNELS.BROKER_LIVE_REQUEST_TRADE_APPROVAL, input),
    resolveLiveTradeApproval: (input) =>
      invoke(IPC_CHANNELS.BROKER_LIVE_RESOLVE_TRADE_APPROVAL, input),
    listPendingTradeApprovals: () => invoke(IPC_CHANNELS.BROKER_LIVE_LIST_PENDING_APPROVALS),
    listPendingIbkrReplies: () => invoke(IPC_CHANNELS.BROKER_LIVE_LIST_PENDING_REPLIES),
    resolveIbkrOrderReply: (input) => invoke(IPC_CHANNELS.BROKER_LIVE_RESOLVE_IBKR_REPLY, input),
    getBrokerReadableScopes: () => invoke(IPC_CHANNELS.BROKER_LIVE_GET_READABLE_SCOPES),
    updateBrokerReadableScopes: (input) =>
      invoke(IPC_CHANNELS.BROKER_LIVE_UPDATE_READABLE_SCOPES, input),
    fetchBrokerReadableFeed: (input) => invoke(IPC_CHANNELS.BROKER_LIVE_FETCH_READABLE_FEED, input),
    listBrokerLiveAudit: (input) => invoke(IPC_CHANNELS.BROKER_LIVE_LIST_AUDIT, input),

    // v1.9.2 Mobile Companion Sync (.gsproj / .gsdraft / Zero-Secret QR) & SQLite Maintenance
    publishMobileProjectionNow: (input) =>
      invoke(IPC_CHANNELS.SYNC_PUBLISH_MOBILE_PROJECTION, input),
    getMobilePairingPayload: () => invoke(IPC_CHANNELS.SYNC_GET_MOBILE_PAIRING_PAYLOAD),
    scanMobileDraftInbox: (input) => invoke(IPC_CHANNELS.SYNC_SCAN_MOBILE_DRAFT_INBOX, input),
    commitMobileDraftInboxItems: (input) =>
      invoke(IPC_CHANNELS.SYNC_COMMIT_MOBILE_DRAFT_INBOX, input),
    dismissMobileDraftInboxItem: (input) =>
      invoke(IPC_CHANNELS.SYNC_DISMISS_MOBILE_DRAFT_INBOX, input),
    runSqliteMaintenance: () => invoke(IPC_CHANNELS.BACKUP_RUN_SQLITE_MAINTENANCE),

    // v1.9.5 LAN Wi-Fi Sync, Transfer Review, Portable ZIP Export, Custom CSV Mappings, Health Center & Time Machine
    startLanSync: (input) => invoke(IPC_CHANNELS.SYNC_LAN_START, input),
    stopLanSync: () => invoke(IPC_CHANNELS.SYNC_LAN_STOP),
    getLanSyncStatus: () => invoke(IPC_CHANNELS.SYNC_LAN_GET_STATUS),
    scanUnmatchedTransfers: (input) => invoke(IPC_CHANNELS.WEALTH_SCAN_UNMATCHED_TRANSFERS, input),
    linkTransferPairs: (input) => invoke(IPC_CHANNELS.WEALTH_LINK_TRANSFER_PAIRS, input),
    exportPortableDataBundle: (input) =>
      invoke(IPC_CHANNELS.BACKUP_EXPORT_PORTABLE_DATA_BUNDLE, input),
    listCustomCsvMappings: () => invoke(IPC_CHANNELS.IMPORT_LIST_CUSTOM_MAPPINGS),
    saveCustomCsvMapping: (input) => invoke(IPC_CHANNELS.IMPORT_SAVE_CUSTOM_MAPPING, input),
    deleteCustomCsvMapping: (input) => invoke(IPC_CHANNELS.IMPORT_DELETE_CUSTOM_MAPPING, input),
    getHealthCenter: () => invoke(IPC_CHANNELS.DIAGNOSTICS_GET_HEALTH_CENTER),
    dismissHealthIssue: (input) => invoke(IPC_CHANNELS.DIAGNOSTICS_DISMISS_HEALTH_ISSUE, input),
    restoreHealthIssue: (input) => invoke(IPC_CHANNELS.DIAGNOSTICS_RESTORE_HEALTH_ISSUE, input),
    getHoldingsAsOfDate: (input) => invoke(IPC_CHANNELS.PORTFOLIO_GET_HOLDINGS_AS_OF_DATE, input),

    // Round 7: Safe Maintenance Repo Operations
    editHoldingPosition: (input) => invoke(IPC_CHANNELS.PORTFOLIO_EDIT_HOLDING, input),
    deleteHoldingPosition: (input) => invoke(IPC_CHANNELS.PORTFOLIO_DELETE_HOLDING, input),
    clearAllLedgerHistory: (input) => invoke(IPC_CHANNELS.PORTFOLIO_CLEAR_ALL_HISTORY, input),
    deleteAccountHard: (input) => invoke(IPC_CHANNELS.PORTFOLIO_DELETE_ACCOUNT_HARD, input),
    setManualPriceBySymbol: (input) => invoke(IPC_CHANNELS.QUOTES_SET_MANUAL_PRICE, input),

    // Round 7: EXE Agent Onboarding + 9 Granular Per-Feature Toggles & Opt-In Handlers
    getAgentFeatureConfig: () => invoke(IPC_CHANNELS.AGENT_GET_FEATURE_CONFIG),
    setAgentFeatureConfig: (input) => invoke(IPC_CHANNELS.AGENT_SET_FEATURE_CONFIG, input),
    markAgentOnboardingPrompted: () => invoke(IPC_CHANNELS.AGENT_MARK_ONBOARDING_PROMPTED),
    summarizeFlashNews48h: (input) => invoke(IPC_CHANNELS.AGENT_SUMMARIZE_FLASH_NEWS_48H, input),
    analyzeDisclosureWithAgent: (input) => invoke(IPC_CHANNELS.AGENT_ANALYZE_DISCLOSURE, input),
    generateTop50EarningsBrief: (input) => invoke(IPC_CHANNELS.AGENT_GENERATE_TOP50_EARNINGS_BRIEF, input),
    parseComplexBookkeepingFallback: (input) => invoke(IPC_CHANNELS.AGENT_PARSE_COMPLEX_BOOKKEEPING, input),
    coachRebalancePlan: (input) => invoke(IPC_CHANNELS.AGENT_COACH_REBALANCE_PLAN, input),
    generateCustomStrategyDsl: (input) => invoke(IPC_CHANNELS.AGENT_GENERATE_CUSTOM_STRATEGY_DSL, input),
    diagnoseDataHealth: (input) => invoke(IPC_CHANNELS.AGENT_DIAGNOSE_DATA_HEALTH, input),

    // Unified Bi-Directional Agent Runtime, Undo Journal, Contradiction Audit, Telemetry & UI Control Bus
    getAgentTakeoverState: () => invoke(IPC_CHANNELS.AGENT_RUNTIME_GET_TAKEOVER_STATE),
    setAgentAutonomyMode: (input) => invoke(IPC_CHANNELS.AGENT_RUNTIME_SET_AUTONOMY_MODE, input),
    pauseAgentTakeover: () => invoke(IPC_CHANNELS.AGENT_RUNTIME_PAUSE_TAKEOVER),
    resumeAgentTakeover: () => invoke(IPC_CHANNELS.AGENT_RUNTIME_RESUME_TAKEOVER),
    listAgentUndoJournal: (input) => invoke(IPC_CHANNELS.AGENT_RUNTIME_LIST_UNDO_JOURNAL, input),
    undoAgentAction: (input) => invoke(IPC_CHANNELS.AGENT_RUNTIME_UNDO_ACTION, input),
    auditLedgerContradictions: (input) =>
      invoke(IPC_CHANNELS.AGENT_RUNTIME_AUDIT_LEDGER_CONTRADICTIONS, input),
    getBeginnerPortfolioBrief: (input) =>
      invoke(IPC_CHANNELS.AGENT_RUNTIME_GET_BEGINNER_BRIEF, input),
    applySafeLedgerRepair: (input) => invoke(IPC_CHANNELS.AGENT_RUNTIME_APPLY_SAFE_REPAIR, input),
    listRuntimeHealthEvents: (input) => invoke(IPC_CHANNELS.DIAGNOSTICS_LIST_RUNTIME_EVENTS, input),
    reportRendererError: (input) => invoke(IPC_CHANNELS.DIAGNOSTICS_REPORT_RENDERER_ERROR, input),
    reportAgentUiState: (input) => invoke(IPC_CHANNELS.AGENT_UI_REPORT_STATE, input),

    // v1.4.0 Deep Analytics, Direct API Key, Weekly Patrol, NL Quick Entry, Demo Sandbox, Templates, Tags & Sync
    getTwrrBenchmarkOverlay: (input) =>
      invoke(IPC_CHANNELS.ANALYTICS_GET_TWRR_BENCHMARK_OVERLAY, input),
    getThreeFactorAttribution: (input) =>
      invoke(IPC_CHANNELS.ANALYTICS_GET_THREE_FACTOR_ATTRIBUTION, input),
    getDividendCalendarV14: (input) =>
      invoke(IPC_CHANNELS.ANALYTICS_GET_DIVIDEND_CALENDAR_V14, input),
    runWhatIfStress: (input) => invoke(IPC_CHANNELS.ANALYTICS_RUN_WHAT_IF_STRESS, input),
    simulateLumpSumVsDca: (input) =>
      invoke(IPC_CHANNELS.ANALYTICS_SIMULATE_LUMP_SUM_VS_DCA, input),

    saveDirectApiKeyConfig: (input) =>
      invoke(IPC_CHANNELS.AGENT_SAVE_DIRECT_API_KEY_CONFIG, input),
    clearDirectApiKey: () => invoke(IPC_CHANNELS.AGENT_CLEAR_DIRECT_API_KEY),
    testDirectApiKeyConnection: () => invoke(IPC_CHANNELS.AGENT_TEST_DIRECT_API_KEY),
    getPatrolSchedule: () => invoke(IPC_CHANNELS.AGENT_GET_PATROL_SCHEDULE),
    updatePatrolSchedule: (input) => invoke(IPC_CHANNELS.AGENT_UPDATE_PATROL_SCHEDULE, input),
    runWeeklyPatrolNow: (input) => invoke(IPC_CHANNELS.AGENT_RUN_WEEKLY_PATROL_NOW, input),
    listWeeklyBriefs: () => invoke(IPC_CHANNELS.AGENT_LIST_WEEKLY_BRIEFS),
    parseNlQuickEntry: (input) => invoke(IPC_CHANNELS.AGENT_PARSE_NL_QUICK_ENTRY, input),
    confirmNlQuickEntryDraft: (input) =>
      invoke(IPC_CHANNELS.AGENT_CONFIRM_NL_QUICK_ENTRY, input),

    getDemoSandboxStatus: () => invoke(IPC_CHANNELS.DEMO_GET_STATUS),
    enterDemoSandbox: (input) => invoke(IPC_CHANNELS.DEMO_ENTER, input),
    exitDemoSandbox: () => invoke(IPC_CHANNELS.DEMO_EXIT),
    resetDemoSandbox: (input) => invoke(IPC_CHANNELS.DEMO_RESET, input),

    getImportSampleCsv: (input) => invoke(IPC_CHANNELS.IMPORT_GET_SAMPLE_CSV, input),
    listStrategyTags: (input) => invoke(IPC_CHANNELS.PORTFOLIO_LIST_STRATEGY_TAGS, input),
    setAssetStrategyTags: (input) => invoke(IPC_CHANNELS.PORTFOLIO_SET_ASSET_STRATEGY_TAGS, input),
    upsertCustomStrategyTag: (input) =>
      invoke(IPC_CHANNELS.PORTFOLIO_UPSERT_CUSTOM_STRATEGY_TAG, input),
    deleteCustomStrategyTag: (input) =>
      invoke(IPC_CHANNELS.PORTFOLIO_DELETE_CUSTOM_STRATEGY_TAG, input),

    getS3SyncConfig: () => invoke(IPC_CHANNELS.SYNC_V1_GET_S3_CONFIG),
    saveS3SyncConfig: (input) => invoke(IPC_CHANNELS.SYNC_V1_SAVE_S3_CONFIG, input),
    clearS3SyncConfig: () => invoke(IPC_CHANNELS.SYNC_V1_CLEAR_S3_CONFIG),
    testS3SyncConnection: () => invoke(IPC_CHANNELS.SYNC_V1_TEST_S3_CONNECTION),
    detectCloudSyncFolders: () => invoke(IPC_CHANNELS.SYNC_DETECT_CLOUD_FOLDERS),
    getSyncOverwritePolicy: () => invoke(IPC_CHANNELS.SYNC_V1_GET_OVERWRITE_POLICY),
    previewOverwriteSync: (input) => invoke(IPC_CHANNELS.SYNC_V1_PREVIEW_OVERWRITE_SYNC, input),
    executeOverwriteSync: (input) => invoke(IPC_CHANNELS.SYNC_V1_EXECUTE_OVERWRITE_SYNC, input),

    // Window & OS Shell
    minimizeWindow: () => invoke(IPC_CHANNELS.WINDOW_MINIMIZE),
    toggleMaximizeWindow: () => invoke(IPC_CHANNELS.WINDOW_TOGGLE_MAXIMIZE),
    closeWindow: () => invoke(IPC_CHANNELS.WINDOW_CLOSE),
    isWindowMaximized: () => invoke(IPC_CHANNELS.WINDOW_IS_MAXIMIZED),
    openPathInExplorer: (input) => invoke(IPC_CHANNELS.WINDOW_OPEN_PATH, input),
    setZoomFactor: (factor) => {
      const clamped = clampZoomFactor(factor)
      if (typeof webFrame?.setZoomFactor === 'function') {
        webFrame.setZoomFactor(clamped)
      }
      return clamped
    },
    getZoomFactor: () => {
      if (typeof webFrame?.getZoomFactor === 'function') {
        return clampZoomFactor(webFrame.getZoomFactor())
      }
      return 1
    },

    // Push Event Listeners
    onLockStateChanged: (cb) => subscribeEvent(ipc, IPC_EVENTS.LOCK_STATE_CHANGED, cb),
    onDbHealthChanged: (cb) => subscribeEvent(ipc, IPC_EVENTS.DB_HEALTH_CHANGED, cb),
    onQuotesUpdated: (cb) => subscribeEvent(ipc, IPC_EVENTS.QUOTES_UPDATED, cb),
    onAlertTriggered: (cb) => subscribeEvent(ipc, IPC_EVENTS.ALERT_TRIGGERED, cb),
    onPrivacyBlurChanged: (cb) => subscribeEvent(ipc, IPC_EVENTS.PRIVACY_BLUR_CHANGED, cb),
    onMcpApprovalRequested: (cb) => subscribeEvent(ipc, IPC_EVENTS.MCP_APPROVAL_REQUESTED, cb),
    onAgentStreamEvent: (cb) => subscribeEvent(ipc, IPC_EVENTS.AGENT_STREAM_EVENT, cb),
    onBrokerDropFolderEvent: (cb) =>
      subscribeEvent(ipc, IPC_EVENTS.BROKER_SYNC_DROP_FOLDER_EVENT, cb),
    onSchwabCallbackEvent: (cb) =>
      subscribeEvent(ipc, IPC_EVENTS.BROKER_SYNC_SCHWAB_CALLBACK_EVENT, cb),
    onTrayAction: (cb) => subscribeEvent(ipc, IPC_EVENTS.TRAY_ACTION, cb),
    onBrokerTradeApprovalRequested: (cb) =>
      subscribeEvent(ipc, IPC_EVENTS.BROKER_TRADE_APPROVAL_REQUESTED, cb),
    onBrokerIbkrRepliesUpdated: (cb) =>
      subscribeEvent(ipc, IPC_EVENTS.BROKER_IBKR_REPLIES_UPDATED, cb),
    onLanDraftReceived: (cb) => subscribeEvent(ipc, IPC_EVENTS.SYNC_LAN_DRAFT_RECEIVED, cb),
    onLedgerMutated: (cb) => subscribeEvent(ipc, IPC_EVENTS.LEDGER_MUTATED, cb),
    onAgentUiCommand: (cb) => subscribeEvent(ipc, IPC_EVENTS.AGENT_UI_COMMAND, cb),
    onAgentTakeoverState: (cb) => subscribeEvent(ipc, IPC_EVENTS.AGENT_TAKEOVER_STATE, cb),
    onRuntimeHealthEvent: (cb) => subscribeEvent(ipc, IPC_EVENTS.RUNTIME_HEALTH_EVENT, cb)
  }
}

export function createGildstepSyncApi(ipc: IpcRendererLike) {
  const invoke = <T>(channel: string, payload?: unknown): Promise<IpcResult<T>> =>
    ipc.invoke(channel, payload) as Promise<IpcResult<T>>

  return {
    getStatus: () => invoke<unknown>('syncV1:getStatus'),
    syncNow: (input?: { transportId?: string; expectedDeliveryScope?: string }) =>
      invoke<unknown>('syncV1:syncNow', input),
    listConflicts: () => invoke<unknown>('syncV1:listConflicts'),
    resolveConflict: (decision: unknown) => invoke<unknown>('syncV1:resolveConflict', decision),
    listTrustedDevices: () => invoke<unknown>('syncV1:listTrustedDevices'),
    revokeDevice: (input: { passphrase: string; revokedDeviceId: string }) =>
      invoke<unknown>('syncV1:revokeDevice', input),
    probeTailscale: () => invoke<unknown>('syncV1:probeTailscale'),
    startTailscalePairing: (input?: {
      preferredMode?: 'serve_https' | 'direct_ip'
      optInServeConfirmed?: boolean
      port?: number
    }) => invoke<unknown>('syncV1:startTailscalePairing', input),
    getPairingSas: (input: { pairingSessionId: string }) =>
      invoke<{ sasCode: string | null }>('syncV1:getPairingSas', input),
    confirmPairingSas: (input: { pairingSessionId: string; sasCode: string }) =>
      invoke<unknown>('syncV1:confirmPairingSas', input),
    stopDirectServer: () => invoke<{ stopped: true }>('syncV1:stopDirectServer'),
    getGdriveStatus: () => invoke<unknown>('syncV1:getGdriveStatus'),
    saveGdriveByo: (input: { clientId: string; clientSecret: string }) =>
      invoke<unknown>('syncV1:saveGdriveByo', input),
    clearGdriveByo: () => invoke<unknown>('syncV1:clearGdriveByo'),
    migrateGdriveByo: (input: {
      clientId: string
      clientSecret: string
      recoveryPassphrase: string
      includeDriveFileScope?: boolean
    }) => invoke<unknown>('syncV1:migrateGdriveByo', input),
    getS3Config: () => invoke<unknown>('syncV1:getS3Config'),
    saveS3Config: (input: unknown) => invoke<unknown>('syncV1:saveS3Config', input),
    clearS3Config: () => invoke<unknown>('syncV1:clearS3Config'),
    testS3Connection: () => invoke<unknown>('syncV1:testS3Connection'),
    detectCloudFolders: () => invoke<unknown>('sync:detectCloudFolders'),
    getOverwritePolicy: () => invoke<unknown>('syncV1:getOverwritePolicy'),
    previewOverwriteSync: (input: unknown) => invoke<unknown>('syncV1:previewOverwriteSync', input),
    executeOverwriteSync: (input: unknown) => invoke<unknown>('syncV1:executeOverwriteSync', input)
  }
}

export function createGildstepMarketApi(ipc: IpcRendererLike) {
  const invoke = <T>(channel: string, payload?: unknown): Promise<IpcResult<T>> =>
    ipc.invoke(channel, payload) as Promise<IpcResult<T>>

  return {
    searchSymbols: (input: {
      query: string
      allowOnline?: boolean
      limit?: number
      locale?: 'zh-CN' | 'en'
    }) => invoke<unknown>('quotes:searchSymbols', input),
    fetchQdiiQuotaBoard: (input?: { fundCodes?: string[] }) =>
      invoke<unknown>('market:fetchQdiiQuotaBoard', input),
    exportCalendarIcs: (input: { filename?: string; icsContent: string }) =>
      invoke<{ savedPath: string | null }>('market:exportCalendarIcs', input),
    setAdaptivePollIntervalSec: (input: { intervalSec: number }) =>
      invoke<{ intervalSec: number }>('quotes:setAdaptivePollIntervalSec', input),
    updateTraySummary: (input: {
      totalText: string
      todayPnlText: string
      qdiiEstimateText?: string | null
      qdiiSessionLabel?: string | null
      privacyBlur: boolean
    }) => invoke<{ updated: boolean }>('window:updateTraySummary', input),
    translateIntelItems: (input: {
      targetLocale: 'zh-CN' | 'en'
      items: Array<{ id: string; title: string; summary?: string }>
    }) => invoke<unknown>('intel:translateItems', input),
    setBrokerReadOnlyLock: (input: {
      readOnlyLock: boolean
      confirmPhrase?: string | null
      liveTradingBetaEnabled?: boolean
      acknowledgePendingCheckId?: string | null
    }) => invoke<unknown>('brokerLive:setReadOnlyLock', input),
    getBrokerPriceHistory: (input: {
      provider: 'ibkr' | 'schwab'
      symbol: string
      interval: '1m' | '5m' | '15m' | '30m' | '1d' | '1w' | '1mo'
      range?: string
      includeExtendedHours?: boolean
    }) => invoke<unknown>('brokerLive:getPriceHistory', input),
    fetchSingleQuote: (input: {
      symbol: string
      market: string
      currency?: string
      instrumentType?: string
      exchange?: string
      instrumentIdentityKey?: string
    }) => invoke<unknown>('gildstepMarket:fetchSingleQuote', input),
    fetchPublicKline: (input: {
      symbol: string
      market: string
      interval: '5m' | '15m' | '30m' | '1d' | '1w' | '1mo'
      limit?: number
      currency?: string
      instrumentType?: string
      exchange?: string
      instrumentIdentityKey?: string
    }) => invoke<unknown>('gildstepMarket:fetchPublicKline', input),
    getMarketRadarSnapshot: (input?: {
      sessionMode?: 'current' | 'last_close'
      monthlyMatrixSymbol?: '^NDX' | '^XNDX' | '^GSPC' | 'QQQ'
      forceRefresh?: boolean
      locale?: 'zh-CN' | 'en'
    }) => invoke<unknown>('gildstepMarket:getMarketRadarSnapshot', input),
    saveManualFundDisclosure: (input: {
      fundCode: string
      fundName?: string
      disclosureDate: string
      holdings: Array<{
        underlyingSymbol: string
        underlyingName: string
        weightBps: number
        market?: string | null
        sector?: string
        region?: string
      }>
    }) => invoke<unknown>('gildstepMarket:saveManualFundDisclosure', input),
    fetchPublicMarketCalendar: (input?: { daysAhead?: number }) =>
      invoke<unknown>('gildstepMarket:fetchPublicMarketCalendar', input),
    fetchRealDcaSeries: (input: {
      presetId: 'nasdaq100' | 'sp500' | 'csi300' | 'gold' | 'hstech'
      years: 1 | 2 | 3 | 5 | 10
      frequency: 'daily_trading_day' | 'weekly' | 'biweekly' | 'monthly'
      baseCurrency: string
    }) => invoke<unknown>('gildstepMarket:fetchRealDcaSeries', input)
  }
}

export function createGildstepRound5Api(ipc: IpcRendererLike): GildstepRound5Api {
  const invoke = <T>(channel: string, payload?: unknown): Promise<IpcResult<T>> =>
    payload === undefined
      ? (ipc.invoke(channel) as Promise<IpcResult<T>>)
      : (ipc.invoke(channel, payload) as Promise<IpcResult<T>>)

  return {
    // Prediction Markets
    fetchPredictionList: (input) => invoke(ROUND5_IPC_CHANNELS.PREDICTION_FETCH_LIST, input),
    fetchPredictionHistory: (input) => invoke(ROUND5_IPC_CHANNELS.PREDICTION_FETCH_HISTORY, input),
    togglePredictionBookmark: (input) => invoke(ROUND5_IPC_CHANNELS.PREDICTION_TOGGLE_BOOKMARK, input),
    listPredictionBookmarks: () => invoke(ROUND5_IPC_CHANNELS.PREDICTION_LIST_BOOKMARKS),

    // Safe Allowlisted Public URL Opener (Round 6)
    openPublicUrl: (url) => invoke(ROUND5_IPC_CHANNELS.OPEN_PUBLIC_URL, url),

    // Disclosures
    fetch13fDirectory: () => invoke(ROUND5_IPC_CHANNELS.DISCLOSURE_FETCH_13F_DIRECTORY),
    fetch13fDetail: (input) => invoke(ROUND5_IPC_CHANNELS.DISCLOSURE_FETCH_13F_DETAIL, input),
    addCustomCik: (input) => invoke(ROUND5_IPC_CHANNELS.DISCLOSURE_ADD_CUSTOM_CIK, input),
    fetchForm4Directory: () => invoke(ROUND5_IPC_CHANNELS.DISCLOSURE_FETCH_FORM4_DIRECTORY),
    fetchForm4Activity: (input) => invoke(ROUND5_IPC_CHANNELS.DISCLOSURE_FETCH_FORM4_ACTIVITY, input),
    fetchPtrDirectory: () => invoke(ROUND5_IPC_CHANNELS.DISCLOSURE_FETCH_PTR_DIRECTORY),
    importPtrFile: (input) => invoke(ROUND5_IPC_CHANNELS.DISCLOSURE_IMPORT_PTR_FILE, input),
    fetchCongressMemberDetail: (input) =>
      invoke(ROUND5_IPC_CHANNELS.DISCLOSURE_FETCH_CONGRESS_MEMBER_DETAIL, input),
    toggleDisclosureSubscription: (input) =>
      invoke(ROUND5_IPC_CHANNELS.DISCLOSURE_TOGGLE_SUBSCRIPTION, input),
    listDisclosureSubscriptions: (input) =>
      invoke(ROUND5_IPC_CHANNELS.DISCLOSURE_LIST_SUBSCRIPTIONS, input),
    listDisclosureInbox: (input) => invoke(ROUND5_IPC_CHANNELS.DISCLOSURE_LIST_INBOX, input),
    markDisclosureInboxRead: (input) =>
      invoke(ROUND5_IPC_CHANNELS.DISCLOSURE_MARK_INBOX_READ, input),
    checkDisclosureUpdatesNow: (input) =>
      invoke(ROUND5_IPC_CHANNELS.DISCLOSURE_CHECK_UPDATES_NOW, input),

    // Real Calendar
    fetchCalendarWithRelevance: (input) =>
      invoke(ROUND5_IPC_CHANNELS.CALENDAR_FETCH_WITH_RELEVANCE, input),
    fetchUsTop50Earnings: (input) =>
      invoke(ROUND5_IPC_CHANNELS.CALENDAR_FETCH_US_TOP50_EARNINGS, input),

    // Market Feeds & Source Switcher
    getMarketDataSourcePreference: () => invoke(ROUND5_IPC_CHANNELS.MARKET_GET_SOURCE_PREF),
    setMarketDataSourcePreference: (input) =>
      invoke(ROUND5_IPC_CHANNELS.MARKET_SET_SOURCE_PREF, input),
    probeMarketDataSources: () => invoke(ROUND5_IPC_CHANNELS.MARKET_PROBE_SOURCES),
    fetchCategorizedIndices: () => invoke(ROUND5_IPC_CHANNELS.FEED_FETCH_CATEGORIZED_INDICES),
    fetchOvernightQuotes: (input) => invoke(ROUND5_IPC_CHANNELS.FEED_FETCH_OVERNIGHT_QUOTES, input),
    fetchFearGreedTrend: (input) => invoke(ROUND5_IPC_CHANNELS.FEED_FETCH_FEAR_GREED_TREND, input),
    fetchUsSentimentCockpit: () => invoke(ROUND5_IPC_CHANNELS.FEED_FETCH_US_SENTIMENT_COCKPIT),
    fetchXndxMatrix: (input) => invoke(ROUND5_IPC_CHANNELS.FEED_FETCH_XNDX_MATRIX, input),
    fetchHeatmapWithMarketCap: (input) =>
      invoke(ROUND5_IPC_CHANNELS.FEED_FETCH_HEATMAP_WITH_MARKET_CAP, input),

    // Fund Discovery & Details
    fetchFundFullHoldings: (input) => invoke(ROUND5_IPC_CHANNELS.FUND_FETCH_FULL_HOLDINGS, input),
    fetchFundQuarterlyHistory: (input) =>
      invoke(ROUND5_IPC_CHANNELS.FUND_FETCH_QUARTERLY_HISTORY, input),
    findFundsByDirection: (input) => invoke(ROUND5_IPC_CHANNELS.FUND_FIND_BY_DIRECTION, input),
    findFundsByCompanies: (input) => invoke(ROUND5_IPC_CHANNELS.FUND_FIND_BY_COMPANIES, input),
    compareUpToTenFunds: (input) => invoke(ROUND5_IPC_CHANNELS.FUND_COMPARE_UP_TO_TEN, input),

    // Calibration & Diagnostics
    recordValuationSnapshot: (input) =>
      invoke(ROUND5_IPC_CHANNELS.CALIBRATION_RECORD_SNAPSHOT, input),
    getDeviationReview: (input) =>
      invoke(ROUND5_IPC_CHANNELS.CALIBRATION_GET_DEVIATION_REVIEW, input),
    toggleFundCalibration: (input) => invoke(ROUND5_IPC_CHANNELS.CALIBRATION_TOGGLE_FUND, input),
    getCalibrationDiagnostics: (input) =>
      invoke(ROUND5_IPC_CHANNELS.CALIBRATION_GET_DIAGNOSTICS, input),

    // Auto-SIP
    listSipPlans: (input) => invoke(ROUND5_IPC_CHANNELS.SIP_LIST_PLANS, input),
    upsertSipPlan: (input) => invoke(ROUND5_IPC_CHANNELS.SIP_UPSERT_PLAN, input),
    deleteSipPlan: (input) => invoke(ROUND5_IPC_CHANNELS.SIP_DELETE_PLAN, input),
    settleDueSipPlans: (input) => invoke(ROUND5_IPC_CHANNELS.SIP_SETTLE_DUE_PLANS, input),

    // Portfolio Risk Backtest
    runRiskBacktest: (input) => invoke(ROUND5_IPC_CHANNELS.RISK_RUN_BACKTEST, input),

    // Pro Alerts, Daily Brief & Watchlist
    listAlertRules: (input) => invoke(ROUND5_IPC_CHANNELS.ALERTS_LIST_RULES, input),
    upsertAlertRule: (input) => invoke(ROUND5_IPC_CHANNELS.ALERTS_UPSERT_RULE, input),
    deleteAlertRule: (input) => invoke(ROUND5_IPC_CHANNELS.ALERTS_DELETE_RULE, input),
    evaluateDrawdownAlerts: (input) => invoke(ROUND5_IPC_CHANNELS.ALERTS_EVALUATE_DRAWDOWN, input),
    evaluateQuotaAlerts: (input) => invoke(ROUND5_IPC_CHANNELS.ALERTS_EVALUATE_QUOTA, input),
    generateDailyBrief: (input) => invoke(ROUND5_IPC_CHANNELS.BRIEF_GENERATE_DAILY, input),
    listDailyBriefs: (input) => invoke(ROUND5_IPC_CHANNELS.BRIEF_LIST_DAILY, input),
    listWatchlist: (input) => invoke(ROUND5_IPC_CHANNELS.WATCHLIST_LIST, input),
    saveWatchlistOrder: (input) => invoke(ROUND5_IPC_CHANNELS.WATCHLIST_SAVE_ORDER, input),

    // UI Customization
    getUiCustomization: () => invoke(ROUND5_IPC_CHANNELS.UI_GET_CUSTOMIZATION),
    saveUiCustomization: (input) => invoke(ROUND5_IPC_CHANNELS.UI_SAVE_CUSTOMIZATION, input)
  }
}

if (typeof contextBridge?.exposeInMainWorld === 'function') {
  contextBridge.exposeInMainWorld('folioApi', createFolioApi(ipcRenderer))
  contextBridge.exposeInMainWorld('gildstepSync', createGildstepSyncApi(ipcRenderer))
  contextBridge.exposeInMainWorld('gildstepMarket', createGildstepMarketApi(ipcRenderer))
  contextBridge.exposeInMainWorld('gildstepRound5', createGildstepRound5Api(ipcRenderer))
}
