import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { LocaleService } from '../services/localeService'
import { setAppLocale, tShared } from '../../shared/i18n/core'
import {
  CURRENT_SCHEMA_VERSION,
  type AgentStreamEvent,
  type AgentTakeoverState,
  type AgentUiCommand,
  type AgentUndoActionResult,
  type AlertEventRecord,
  type AppSettings,
  type AssetClass,
  type BootstrapState,
  type BrokerPendingTradeApproval,
  type CrossAssetContextResult,
  type CurrencyCode,
  type DbHealthStatus,
  type FirstradeDropFolderEvent,
  type LanSyncDraftReceivedEvent,
  type LedgerMutatedEvent,
  type Market,
  type MarketDataSourcePreference,
  type MarketRegimeSnapshot,
  type McpPendingApprovalRecord,
  type PendingIbkrReplyChallenge,
  type ProfileId,
  type ProxyConfig,
  type QuoteRefreshResult,
  type RuntimeHealthEvent,
  type SchwabOAuthCallbackEvent,
  type SecurityStatus,
  type TrayActionType,
  type ViewScope
} from '../../shared/types/domain'
import {
  IPC_CHANNELS,
  IPC_EVENTS,
  type IpcClientContext
} from '../../shared/types/ipc'
import {
  clearAllLedgerHistorySchema,
  deleteAccountCascadeSchema,
  deleteHoldingPositionSchema,
  editHoldingPositionSchema,
  getBrokerPriceHistorySchema,
  ipcClientContextSchema,
  localePreferenceSchema,
  openPathInExplorerSchema,
  saveManualQuoteOverrideSchema,
  switchProfileSchema,
  translateIntelItemsSchema,
  updateBrokerReadOnlyLockSchema,
  updateSettingsSchema
} from '../../shared/schemas/ipc'
import { evaluateAlertRules } from '../../shared/engine/alerts'
import {
  evaluateReserveStatusFromCashMetrics,
  type MultiLensReserveStatus
} from '../../shared/engine/agentTrajectoryRuntime'
import { buildCrossAssetContextPure } from '../../shared/engine/crossAssetContext'
import { normalizeInstrumentIdentity } from '../../shared/engine/instrumentIdentity'
import { resolveFxRateMicros } from '../../shared/engine/accounting'
import { FX_SCALE } from '../../shared/engine/money'
import { LedgerEngineError } from '../../shared/engine/ledger'
import { MoneyMathError } from '../../shared/engine/money'
import {
  ObligationEngineError,
  getTodayIsoInTimezone
} from '../../shared/engine/obligations'
import {
  DbEngineError,
  getProfileAutoBackupDir,
  getProfileDbPath,
  getProfileStagingDir,
  type FolioStoragePaths,
  type SqliteEngine
} from '../db/engine'
import { META_KEYS } from '../db/schema'
import type { ProfileManager } from '../db/profiles'
import {
  PortfolioMaintenanceRepository,
  buildAgentContextPackWithScopeMeta,
  createRepositories,
  setBackupDrillReader,
  summarizeContextPack,
  type DomainRepositories,
  type RepositoryWriteGate
} from '../db/repositories'
import type { AgentPromptScopeBinding } from '../../shared/engine/agentContext'
import {
  GuardIpcError,
  LockedMidFlightError,
  type GuardedIpcContext,
  type IpcEventLike,
  type SecurityGuard
} from '../security/guard'
import { canonicalizeSymbol, getQuoteDataSources } from '../services/quotes/adapters'
import {
  QuoteFetchError,
  toElectronProxyConfig,
  type ElectronSessionLike,
  type QuoteSessionClient
} from '../services/quotes/sessionClient'
import type { QuoteService } from '../services/quotes/quoteService'
import type { IntelService } from '../services/intel/intelService'
import type { SymbolCatalystService } from '../services/intel/symbolCatalystService'
import type { OcrService } from '../services/ocr/ocrService'
import type { McpService } from '../services/mcp/mcpService'
import type { EmergencyKitService } from '../services/emergency/emergencyKitService'
import type { DesktopSyncRuntime } from './syncRuntimeBridge'
import type { BrokerSyncService } from '../services/broker/brokerSyncService'
import type { BrokerLiveHubService } from '../services/broker/brokerLiveHubService'
import { DiagnosticsService } from '../services/diagnostics/diagnosticsService'
import { HealthCenterService } from '../services/diagnostics/healthCenterService'
import { buildHealthCenterDeps } from '../services/diagnostics/healthCheckDeps'
import { DecisionWorkbenchService } from '../services/decision/decisionWorkbenchService'
import type { CustomStrategyStore } from '../services/quant/customStrategyStore'
import { QuantService } from '../services/quant/quantService'
import { ShortTermDataService } from '../services/shortTerm/shortTermDataService'
import { PaperTradingDb, resolvePaperTradingDbPath } from '../db/paperTradingDb'
import { AutoExecutionService } from '../services/execution/autoExecutionService'
import { FundamentalsMacroService } from '../services/fundamentals/fundamentalsMacroService'
import { MarketBreadthService } from '../services/market/marketBreadthService'
import { MarketCacheDb } from '../db/marketCacheDb'
import { OhlcvService } from '../services/quotes/ohlcvService'
import { registerResearchAndExecutionIpcHandlers } from './registerResearchAndExecutionIpc'
import { registerSecurityBackupIpcHandlers } from './registerSecurityBackupIpc'
import { registerPortfolioCrudIpcHandlers } from './registerPortfolioCrudIpc'
import { registerObligationsJournalIpcHandlers } from './registerObligationsJournalIpc'
import { registerQuotesMarketIpcHandlers } from './registerQuotesMarketIpc'
import { registerWealthPlannerIpcHandlers } from './registerWealthPlannerIpc'
import { registerAgentAndMcpIpcHandlers } from './registerAgentAndMcpIpc'
import { registerBrokerLiveIpcHandlers } from './registerBrokerLiveIpc'
import { registerMobileSyncIpcHandlers } from './registerMobileSyncIpc'
import { registerDiagnosticsIpcHandlers } from './registerDiagnosticsIpc'
import { registerAgentRuntimeIpcHandlers } from './registerAgentRuntimeIpc'
import { registerRound5IpcHandlers, type Round5IpcRuntimeHandle } from './registerRound5Ipc'
import { registerV14IpcHandlers } from './registerV14Ipc'
import { restoreFromBackupAtomically } from '../db/backup'
import { AgentUndoJournal } from '../services/agent/agentUndoJournal'
import { RuntimeTelemetryHub } from '../services/agent/runtimeTelemetryHub'
import { UiControlBridge } from '../services/agent/uiControlBridge'
import type { RedactedWebhookService } from '../services/agent/redactedWebhookService'
import type { SafeStorageLike } from '../services/ocr/ocrService'
import type { ProxyConfigStore } from '../services/proxyConfigStore'
import { readLastBackupDrillFromDisk } from '../services/backup/backupDrillReader'
import type { BackupDrillService } from '../services/backup/backupDrillService'
import type { UpdateCheckService } from '../services/updateCheckService'
import type { AppUpdaterService } from '../services/appUpdaterService'
import {
  createLocalAgentService,
  type AgentAnalysisRiskContext,
  type LocalAgentService
} from '../services/agent/localAgentService'
import type { PrivacyNotifier } from '../services/notifier'
import type { BackgroundScheduler } from '../services/scheduler'
import {
  isAllowedExplorerPath,
  resolveExplorerTargetPath,
  type TrayPortfolioSummary
} from '../window/desktopShell'
import { searchSymbolsUnified } from '../services/quotes/symbolSearchService'
import {
  createRealtimeTranslationService,
  createSqliteTranslationCache,
  type RealtimeTranslationService
} from '../services/intel/realtimeTranslationService'

export const GILDSTEP_MARKET_CHANNELS = {
  QUOTES_SEARCH_SYMBOLS: 'quotes:searchSymbols',
  QUOTES_SET_ADAPTIVE_POLL: 'quotes:setAdaptivePollIntervalSec',
  MARKET_FETCH_QDII_QUOTA_BOARD: 'market:fetchQdiiQuotaBoard',
  MARKET_EXPORT_CALENDAR_ICS: 'market:exportCalendarIcs',
  WINDOW_UPDATE_TRAY_SUMMARY: 'window:updateTraySummary',
  INTEL_TRANSLATE_ITEMS: 'intel:translateItems',
  BROKER_LIVE_SET_READ_ONLY_LOCK: 'brokerLive:setReadOnlyLock',
  BROKER_LIVE_GET_PRICE_HISTORY: 'brokerLive:getPriceHistory',
  MARKET_FETCH_SINGLE_QUOTE: 'gildstepMarket:fetchSingleQuote',
  MARKET_FETCH_PUBLIC_KLINE: 'gildstepMarket:fetchPublicKline',
  MARKET_GET_RADAR_SNAPSHOT: 'gildstepMarket:getMarketRadarSnapshot',
  MARKET_SAVE_MANUAL_FUND_DISCLOSURE: 'gildstepMarket:saveManualFundDisclosure',
  MARKET_FETCH_PUBLIC_CALENDAR: 'gildstepMarket:fetchPublicMarketCalendar',
  MARKET_FETCH_REAL_DCA_SERIES: 'gildstepMarket:fetchRealDcaSeries'
} as const

export interface IpcRegisterFn {
  <T>(
    channel: string,
    opts: {
      allowWhileLocked?: boolean
      mutatesDb?: boolean
      allowWhenDbUnhealthy?: boolean
      sensitive?: boolean
      allowLedgerGenerationChange?: boolean
      isLifecycleOp?: boolean
      allowStaleContext?: boolean
    },
    handler: (payload: unknown, ctx: GuardedIpcContext) => Promise<T> | T
  ): void
}

export interface IpcMainRegistrarLike {
  handle: (
    channel: string,
    listener: (event: IpcEventLike, ...args: unknown[]) => Promise<unknown>
  ) => void
  removeHandler?: (channel: string) => void
}

export interface DialogOpenOptions {
  title: string
  filters?: Array<{ name: string; extensions: string[] }>
  defaultPath?: string
}

export interface DialogSaveOptions {
  title: string
  defaultPath?: string
  filters?: Array<{ name: string; extensions: string[] }>
}

export interface DesktopDialogsLike {
  showOpenDialog: (options: DialogOpenOptions) => Promise<{ canceled: boolean; filePaths: string[] }>
  showOpenDirectoryDialog?: (options: {
    title: string
    defaultPath?: string
  }) => Promise<{ canceled: boolean; filePaths: string[] }>
  showSaveDialog: (options: DialogSaveOptions) => Promise<{ canceled: boolean; filePath?: string }>
}

export interface WindowControlsLike {
  minimize: () => void
  toggleMaximize: () => boolean
  close: () => void
  isMaximized: () => boolean
}

export interface RendererEventBroadcaster {
  sendLockStateChanged: (status: SecurityStatus) => void
  sendDbHealthChanged: (health: DbHealthStatus) => void
  sendQuotesUpdated: (result: QuoteRefreshResult) => void
  sendAlertTriggered: (event: AlertEventRecord) => void
  sendPrivacyBlurChanged: (blur: boolean) => void
  sendMcpApprovalRequested?: (approval: McpPendingApprovalRecord) => void
  sendAgentStreamEvent?: (event: AgentStreamEvent) => void
  sendBrokerDropFolderEvent?: (event: FirstradeDropFolderEvent) => void
  sendSchwabCallbackEvent?: (event: SchwabOAuthCallbackEvent) => void
  sendTrayAction?: (action: TrayActionType) => void
  sendBrokerTradeApprovalRequested?: (approval: BrokerPendingTradeApproval) => void
  sendBrokerIbkrRepliesUpdated?: (replies: PendingIbkrReplyChallenge[]) => void
  sendLanDraftReceived?: (event: LanSyncDraftReceivedEvent) => void
  sendLedgerMutated?: (event: LedgerMutatedEvent) => void
  sendAgentUiCommand?: (command: AgentUiCommand) => void
  sendAgentTakeoverState?: (state: AgentTakeoverState) => void
  sendRuntimeHealthEvent?: (event: RuntimeHealthEvent) => void
}

export interface WebContentsSenderLike {
  isDestroyed?: () => boolean
  send: (channel: string, ...args: unknown[]) => void
}

/**
 * Builds a safe push-event broadcaster bound to the main BrowserWindow's `webContents`.
 */
export function createWindowEventBroadcaster(
  getWebContents: () => WebContentsSenderLike | null
): RendererEventBroadcaster {
  const emit = (channel: string, payload: unknown): void => {
    const wc = getWebContents()
    if (!wc || wc.isDestroyed?.()) return
    wc.send(channel, payload)
  }

  return {
    sendLockStateChanged: (status) => emit(IPC_EVENTS.LOCK_STATE_CHANGED, status),
    sendDbHealthChanged: (health) => emit(IPC_EVENTS.DB_HEALTH_CHANGED, health),
    sendQuotesUpdated: (result) => emit(IPC_EVENTS.QUOTES_UPDATED, result),
    sendAlertTriggered: (event) => emit(IPC_EVENTS.ALERT_TRIGGERED, event),
    sendPrivacyBlurChanged: (blur) => emit(IPC_EVENTS.PRIVACY_BLUR_CHANGED, blur),
    sendMcpApprovalRequested: (approval) => emit(IPC_EVENTS.MCP_APPROVAL_REQUESTED, approval),
    sendAgentStreamEvent: (event) => emit(IPC_EVENTS.AGENT_STREAM_EVENT, event),
    sendBrokerDropFolderEvent: (event) => emit(IPC_EVENTS.BROKER_SYNC_DROP_FOLDER_EVENT, event),
    sendSchwabCallbackEvent: (event) => emit(IPC_EVENTS.BROKER_SYNC_SCHWAB_CALLBACK_EVENT, event),
    sendTrayAction: (action) => emit(IPC_EVENTS.TRAY_ACTION, action),
    sendBrokerTradeApprovalRequested: (approval) =>
      emit(IPC_EVENTS.BROKER_TRADE_APPROVAL_REQUESTED, approval),
    sendBrokerIbkrRepliesUpdated: (replies) =>
      emit(IPC_EVENTS.BROKER_IBKR_REPLIES_UPDATED, replies),
    sendLanDraftReceived: (event) => emit(IPC_EVENTS.SYNC_LAN_DRAFT_RECEIVED, event),
    sendLedgerMutated: (event) => emit(IPC_EVENTS.LEDGER_MUTATED, event),
    sendAgentUiCommand: (command) => emit(IPC_EVENTS.AGENT_UI_COMMAND, command),
    sendAgentTakeoverState: (state) => emit(IPC_EVENTS.AGENT_TAKEOVER_STATE, state),
    sendRuntimeHealthEvent: (event) => emit(IPC_EVENTS.RUNTIME_HEALTH_EVENT, event)
  }
}

export interface RegisterIpcDependencies {
  localeService?: LocaleService
  onLocaleChanged?: () => void
  onUpdateTraySummary?: (summary: TrayPortfolioSummary | null) => void
  ipcMain: IpcMainRegistrarLike
  appVersion: string
  storagePaths: FolioStoragePaths
  guard: SecurityGuard
  profileManager: ProfileManager
  writeGateBridge: RepositoryWriteGate
  quoteSessionClient: QuoteSessionClient
  quoteService: QuoteService
  marketCacheDb?: MarketCacheDb
  ohlcvService?: OhlcvService
  fundamentalsMacroService?: FundamentalsMacroService
  intelService?: IntelService
  getIntelService?: () => Promise<IntelService>
  symbolCatalystService?: SymbolCatalystService
  getSymbolCatalystService?: () => Promise<SymbolCatalystService>
  realtimeTranslationService?: RealtimeTranslationService
  customStrategyStore?: CustomStrategyStore
  ocrService?: OcrService
  getOcrService?: () => Promise<OcrService>
  mcpService?: McpService
  getMcpService?: () => Promise<McpService>
  emergencyKitService?: EmergencyKitService
  getEmergencyKitService?: () => Promise<EmergencyKitService>
  syncRuntime?: DesktopSyncRuntime
  getSyncRuntime?: () => Promise<DesktopSyncRuntime>
  brokerSyncService?: BrokerSyncService
  getBrokerSyncService?: () => Promise<BrokerSyncService>
  brokerLiveHubService?: BrokerLiveHubService
  getBrokerLiveHubService?: () => Promise<BrokerLiveHubService>
  backupDrillService?: BackupDrillService
  getBackupDrillService?: () => Promise<BackupDrillService>
  updateCheckService?: UpdateCheckService
  appUpdaterService?: AppUpdaterService
  getAppUpdaterService?: () => Promise<AppUpdaterService>
  localAgentService?: LocalAgentService
  redactedWebhookService?: RedactedWebhookService
  runtimeTelemetryHub?: RuntimeTelemetryHub
  agentUndoJournal?: AgentUndoJournal
  uiControlBridge?: UiControlBridge
  safeStorage?: SafeStorageLike | null
  aiProviderSession?: ElectronSessionLike | null
  proxyConfigStore?: ProxyConfigStore
  notifier: PrivacyNotifier
  scheduler?: Pick<BackgroundScheduler, 'pause' | 'resume' | 'updateQuoteInterval'> & {
    updateQuoteIntervalSeconds?: (seconds: number) => void
  }
  dialogs: DesktopDialogsLike
  windowControls: WindowControlsLike
  openPathInOsExplorer: (dirPath: string) => Promise<string>
  /** Optional safe external URL opener (defaults to no-op in tests; wired to shell.openExternal in main/index.ts). */
  openExternalUrl?: (url: string) => Promise<void>
  broadcaster: RendererEventBroadcaster
  nowProvider?: () => Date
  onSafeLog?: (event: string, code?: string) => void
}

export interface RegisteredIpcRuntime {
  readonly channels: readonly string[]
  getRepositories: () => DomainRepositories | null
  rebuildRepositories: () => DomainRepositories | null
  getLocalAgentService: () => LocalAgentService
  getOhlcvService: () => OhlcvService
  getDiagnosticsService: () => DiagnosticsService
  getHealthCenterService: () => HealthCenterService
  getSyncRuntime: () => DesktopSyncRuntime | null
  getSyncRuntimeAsync: () => Promise<DesktopSyncRuntime>
  getDecisionWorkbenchService: () => DecisionWorkbenchService
  getQuantService: () => QuantService
  getShortTermDataService: () => ShortTermDataService
  getAutoExecutionService: () => AutoExecutionService
  getAppUpdaterService: () => AppUpdaterService | null
  getFundamentalsMacroService: () => FundamentalsMacroService
  getMarketBreadthService: () => MarketBreadthService
  getSymbolCatalystService: () => SymbolCatalystService | null
  getCustomStrategyStore: () => CustomStrategyStore | null
  getBrokerSyncService: () => BrokerSyncService | null
  getBrokerLiveHubService: () => BrokerLiveHubService | null
  getRedactedWebhookService: () => RedactedWebhookService | null
  getRuntimeTelemetryHub: () => RuntimeTelemetryHub
  getAgentUndoJournal: () => AgentUndoJournal
  getUiControlBridge: () => UiControlBridge
  getRound5Runtime: () => Round5IpcRuntimeHandle
  runDueWeeklyPatrol: (nowIso: string) => Promise<void>
  trimIdleMemory: () => void
  markLedgerMutated: () => void
  createMaintenanceRepo: () => PortfolioMaintenanceRepository
  restoreVerifiedBackupForMcp: (input: {
    backupPath: string
    reason?: string
  }) => Promise<Record<string, unknown>>
  undoAgentActionForMcp: (input?: { entryId?: string }) => Promise<AgentUndoActionResult>
  resetDemoProfileForMcp: (input?: { reason?: string }) => Promise<Record<string, unknown>>
  refreshQuotesAndEvaluateAlerts: () => Promise<QuoteRefreshResult>
  evaluateAlertsAndNotify: () => Promise<{ triggeredCount: number; events: AlertEventRecord[] }>
  markProxyOutageBlocked: (reason?: string) => void
  dispose: () => void
}

/**
 * Bridges `SecurityGuard`'s centralized write-gate state machine into the `RepositoryWriteGate` /
 * `WriteGateLike` contract consumed by `ProfileManager`, `backup.ts`, and repositories.
 */
export function createGuardWriteGateBridge(guard: SecurityGuard): RepositoryWriteGate {
  return {
    getState: () => guard.getWriteGate(),
    enterDraining: () => guard.beginDrain(),
    enterFrozenReadOnly: () => guard.freezeReadOnly(),
    releaseToOpen: () => guard.releaseWriteGate()
  }
}

function normalizeErrorForGuard(err: unknown): never {
  if (err instanceof LockedMidFlightError || err instanceof GuardIpcError) {
    throw err
  }
  if (err instanceof DbEngineError) {
    throw new GuardIpcError(err.code, err.message)
  }
  if (err instanceof MoneyMathError) {
    throw new GuardIpcError(
      err.code === 'OVERSELL_ERROR' ? 'OVERSELL_ERROR' : 'VALIDATION_ERROR',
      err.message
    )
  }
  if (err instanceof LedgerEngineError) {
    throw new GuardIpcError('VALIDATION_ERROR', err.message)
  }
  if (err instanceof ObligationEngineError) {
    throw new GuardIpcError(
      err.code === 'OVERPAYMENT_ERROR' ? 'OVERPAYMENT_ERROR' : 'VALIDATION_ERROR',
      err.message
    )
  }
  if (err instanceof QuoteFetchError) {
    throw new GuardIpcError(
      err.code === 'PROXY_UNREACHABLE' ? 'PROXY_UNREACHABLE' : 'INTERNAL_ERROR',
      err.message
    )
  }
  if (err instanceof Error && typeof (err as unknown as { code?: unknown }).code === 'string') {
    const code = (err as unknown as { code: string }).code
    if (
      code === 'VALIDATION_ERROR' ||
      code === 'NOT_FOUND' ||
      code === 'CONFLICT' ||
      code === 'INVALID_PREVIEW_TOKEN' ||
      code === 'SYNC_SNAPSHOT_CHANGED' ||
      code === 'SYNC_IN_PROGRESS' ||
      code === 'INVALID_PASSPHRASE' ||
      code === 'PROXY_UNREACHABLE' ||
      code === 'IO_ERROR' ||
      code === 'CANCELLED' ||
      code === 'LOCKED' ||
      code === 'AGENT_TAKEOVER_PAUSED' ||
      code === 'DEMO_MODE_SYNC_BLOCKED' ||
      code === 'DEMO_MODE_BROKER_BLOCKED'
    ) {
      throw new GuardIpcError(code, err.message)
    }
    if (
      code === 'SSRF_BLOCKED' ||
      code === 'INVALID_URL' ||
      code === 'UNTRUSTED_PROXY_HOST' ||
      code === 'BYOK_CONFIRMATION_REQUIRED' ||
      code === 'SAFE_STORAGE_UNAVAILABLE' ||
      code === 'IMAGE_TOO_LARGE' ||
      code === 'UNSUPPORTED_IMAGE' ||
      code === 'SYNC_NOT_CONFIGURED' ||
      code === 'SYNC_CONFLICT' ||
      code === 'SHA256_MISMATCH' ||
      code === 'WEBDAV_ERROR' ||
      code === 'BROKER_API_ERROR' ||
      code === 'BROKER_NOT_CONFIGURED' ||
      code === 'UNSUPPORTED_PROVIDER_API' ||
      code === 'PRIVACY_LEAK_REJECTED' ||
      code === 'WEBHOOK_NOT_CONFIGURED' ||
      code === 'WEBHOOK_DISABLED' ||
      code === 'FORBIDDEN_OPERATION' ||
      code === 'APPROVAL_NOT_FOUND' ||
      code === 'APPROVAL_EXPIRED' ||
      code === 'APPROVAL_NONCE_MISMATCH' ||
      code === 'APPROVAL_DIGEST_MISMATCH' ||
      code === 'APPROVAL_ALREADY_USED' ||
      code === 'HUMAN_CONFIRMATION_REQUIRED'
    ) {
      const mappedCode =
        code === 'SYNC_CONFLICT' || code === 'APPROVAL_EXPIRED' || code === 'APPROVAL_ALREADY_USED'
          ? 'CONFLICT'
          : code === 'APPROVAL_NOT_FOUND'
            ? 'NOT_FOUND'
            : code === 'WEBDAV_ERROR' || code === 'BROKER_API_ERROR'
              ? 'IO_ERROR'
              : 'VALIDATION_ERROR'
      const prefixedMsg =
        code === 'FORBIDDEN_OPERATION' ||
        code === 'APPROVAL_EXPIRED' ||
        code === 'APPROVAL_NONCE_MISMATCH' ||
        code === 'APPROVAL_DIGEST_MISMATCH' ||
        code === 'APPROVAL_ALREADY_USED' ||
        code === 'HUMAN_CONFIRMATION_REQUIRED'
          ? `[${code}] ${err.message}`
          : err.message
      throw new GuardIpcError(mappedCode, prefixedMsg)
    }
  }
  throw err
}

export function writeTextFileAtomically(filePath: string, content: string): void {
  const resolved = path.resolve(filePath)
  const dir = path.dirname(resolved)
  fs.mkdirSync(dir, { recursive: true })
  const tmpPath = path.join(dir, `.hf-export-${process.pid}-${crypto.randomUUID()}.tmp`)
  try {
    fs.writeFileSync(tmpPath, content, 'utf-8')
    const fd = fs.openSync(tmpPath, 'r+')
    try {
      fs.fsyncSync(fd)
    } finally {
      fs.closeSync(fd)
    }
    fs.renameSync(tmpPath, resolved)
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath)
    } catch {
      // ignore temp cleanup failure
    }
    throw err
  }
}

function defaultDbHealth(
  paths: FolioStoragePaths,
  profile: ProfileId,
  ledgerGeneration: number
): DbHealthStatus {
  return {
    state: 'engine_unavailable',
    profile,
    dbPath: getProfileDbPath(paths, profile),
    engineKind: 'node:sqlite',
    quarantineDir: null,
    writeGate: 'frozen_readonly',
    errorCode: 'DB_ENGINE_UNAVAILABLE',
    message: 'Database has not been opened yet',
    detectedSchemaVersion: null,
    expectedSchemaVersion: CURRENT_SCHEMA_VERSION,
    ledgerGeneration
  }
}

function collectRequiredFxPairs(
  assetsCurrencies: readonly CurrencyCode[],
  baseCurrency: CurrencyCode,
  displayCurrency: CurrencyCode
): string[] {
  const currencies = new Set<CurrencyCode>(['USD', 'HKD', displayCurrency, ...assetsCurrencies])
  const pairs: string[] = []
  for (const c of currencies) {
    if (c !== baseCurrency) {
      pairs.push(`${c}/${baseCurrency}`)
    }
  }
  return Array.from(new Set(pairs))
}

function parseClientContext(raw: unknown): IpcClientContext | null {
  if (raw === undefined || raw === null) return null
  const parsed = ipcClientContextSchema.safeParse(raw)
  if (!parsed.success || !parsed.data) return null
  const { expectedProfile, expectedGeneration } = parsed.data
  if (expectedProfile === undefined && expectedGeneration === undefined) return null
  return { expectedProfile, expectedGeneration }
}

/**
 * Registers EVERY channel in `IPC_CHANNELS` behind `SecurityGuard.runGuardedIpc` + Zod schemas.
 * Enforces Spec V2.2 §5.1–§5.3, Review Focus #5, and Audit hardening (#03, #04, #07, #08, #10, #12, #15, #24, #27, #29, P1 #3).
 */
export function registerIpcHandlers(deps: RegisterIpcDependencies): RegisteredIpcRuntime {
  const {
    ipcMain,
    appVersion,
    storagePaths,
    guard,
    profileManager,
    writeGateBridge,
    quoteSessionClient,
    quoteService,
    marketCacheDb: providedMarketCacheDb,
    ohlcvService: providedOhlcvService,
    fundamentalsMacroService: providedFundamentalsMacroService,
    intelService: providedIntelService,
    getIntelService: providedGetIntelService,
    symbolCatalystService: providedSymbolCatalystService,
    getSymbolCatalystService: providedGetSymbolCatalystService,
    customStrategyStore: providedCustomStrategyStore,
    ocrService: providedOcrService,
    getOcrService: providedGetOcrService,
    mcpService: providedMcpService,
    getMcpService: providedGetMcpService,
    emergencyKitService: providedEmergencyKitService,
    getEmergencyKitService: providedGetEmergencyKitService,
    syncRuntime: providedSyncRuntime,
    getSyncRuntime: providedGetSyncRuntime,
    brokerSyncService: providedBrokerSyncService,
    getBrokerSyncService: providedGetBrokerSyncService,
    brokerLiveHubService: providedBrokerLiveHubService,
    getBrokerLiveHubService: providedGetBrokerLiveHubService,
    backupDrillService: providedBackupDrillService,
    getBackupDrillService: providedGetBackupDrillService,
    updateCheckService: providedUpdateCheckService,
    appUpdaterService: providedAppUpdaterService,
    getAppUpdaterService: providedGetAppUpdaterService,
    localAgentService: providedLocalAgentService,
    redactedWebhookService: providedRedactedWebhookService,
    runtimeTelemetryHub: providedRuntimeTelemetryHub,
    agentUndoJournal: providedAgentUndoJournal,
    uiControlBridge: providedUiControlBridge,
    safeStorage: providedSafeStorage,
    aiProviderSession,
    proxyConfigStore,
    notifier,
    scheduler,
    dialogs,
    windowControls,
    openPathInOsExplorer,
    openExternalUrl,
    broadcaster,
    onUpdateTraySummary,
    onSafeLog
  } = deps
  const nowProvider = deps.nowProvider ?? (() => new Date())
  const runtimeTelemetryHub =
    providedRuntimeTelemetryHub ?? new RuntimeTelemetryHub({ nowProvider })
  const uiControlBridge =
    providedUiControlBridge ?? new UiControlBridge({ nowProvider })
  quoteService.setTelemetryEmitter?.((ev) => {
    runtimeTelemetryHub.emit({
      kind: ev.kind,
      code: ev.code,
      source: ev.source,
      market: ev.market,
      symbol: ev.symbol
    })
  })
  const resolvedSafeStorage: SafeStorageLike | null =
    providedSafeStorage !== undefined
      ? providedSafeStorage
      : (() => {
          if (!process.versions?.electron) return null
          try {
            const electronMod =
              typeof require === 'function'
                ? (require('electron') as { safeStorage?: SafeStorageLike })
                : null
            if (
              electronMod?.safeStorage &&
              typeof electronMod.safeStorage.isEncryptionAvailable === 'function'
            ) {
              return electronMod.safeStorage
            }
          } catch {
            // Outside Electron runtime (e.g., Node unit tests)
          }
          return null
        })()

  let repositories: DomainRepositories | null = null
  let unsubSchwabCallback: (() => void) | null = null
  let unsubBrokerTradeApproval: (() => void) | null = null
  let unsubBrokerIbkrReplies: (() => void) | null = null

  let materializedIntelService: IntelService | null = providedIntelService ?? null
  let pendingIntelLoad: Promise<IntelService> | null = null
  const getIntelServiceAsync = async (): Promise<IntelService> => {
    if (materializedIntelService) return materializedIntelService
    if (!providedGetIntelService) {
      throw new GuardIpcError('INTERNAL_ERROR', 'Market Intel service is not configured')
    }
    if (!pendingIntelLoad) {
      pendingIntelLoad = providedGetIntelService()
        .then((svc) => {
          materializedIntelService = svc
          return svc
        })
        .finally(() => {
          pendingIntelLoad = null
        })
    }
    return pendingIntelLoad
  }

  let materializedOcrService: OcrService | null = providedOcrService ?? null
  let pendingOcrLoad: Promise<OcrService> | null = null
  const getOcrServiceAsync = async (): Promise<OcrService> => {
    if (materializedOcrService) return materializedOcrService
    if (!providedGetOcrService) {
      throw new GuardIpcError('INTERNAL_ERROR', 'OCR service is not configured')
    }
    if (!pendingOcrLoad) {
      pendingOcrLoad = providedGetOcrService()
        .then((svc) => {
          materializedOcrService = svc
          return svc
        })
        .finally(() => {
          pendingOcrLoad = null
        })
    }
    return pendingOcrLoad
  }

  let materializedMcpService: McpService | null = providedMcpService ?? null
  let pendingMcpLoad: Promise<McpService> | null = null
  const getMcpServiceAsync = async (): Promise<McpService> => {
    if (materializedMcpService) return materializedMcpService
    if (!providedGetMcpService) {
      throw new GuardIpcError('INTERNAL_ERROR', 'Local MCP service is not configured')
    }
    if (!pendingMcpLoad) {
      pendingMcpLoad = providedGetMcpService()
        .then((svc) => {
          materializedMcpService = svc
          return svc
        })
        .finally(() => {
          pendingMcpLoad = null
        })
    }
    return pendingMcpLoad
  }

  let materializedSymbolCatalystService: SymbolCatalystService | null =
    providedSymbolCatalystService ?? null
  let pendingSymbolCatalystLoad: Promise<SymbolCatalystService> | null = null
  const getSymbolCatalystServiceAsync = async (): Promise<SymbolCatalystService> => {
    if (materializedSymbolCatalystService) return materializedSymbolCatalystService
    if (!pendingSymbolCatalystLoad) {
      pendingSymbolCatalystLoad = (
        providedGetSymbolCatalystService
          ? providedGetSymbolCatalystService()
          : import('../services/intel/symbolCatalystService').then(({ createSymbolCatalystService }) =>
              createSymbolCatalystService({
                sessionClient: quoteSessionClient,
                nowProvider
              })
            )
      )
        .then((svc) => {
          materializedSymbolCatalystService = svc
          return svc
        })
        .finally(() => {
          pendingSymbolCatalystLoad = null
        })
    }
    return pendingSymbolCatalystLoad
  }

  let materializedBrokerSyncService: BrokerSyncService | null = providedBrokerSyncService ?? null
  let pendingBrokerSyncLoad: Promise<BrokerSyncService> | null = null
  const attachBrokerSyncListeners = (svc: BrokerSyncService): void => {
    unsubSchwabCallback?.()
    unsubSchwabCallback = svc.onSchwabCallbackCaptured((ev) => {
      if (!guard.isLocked()) {
        broadcaster.sendSchwabCallbackEvent?.(ev)
      }
    })
  }
  if (materializedBrokerSyncService) {
    attachBrokerSyncListeners(materializedBrokerSyncService)
  }
  const getBrokerSyncServiceAsync = async (): Promise<BrokerSyncService> => {
    if (materializedBrokerSyncService) return materializedBrokerSyncService
    if (!pendingBrokerSyncLoad) {
      pendingBrokerSyncLoad = (
        providedGetBrokerSyncService
          ? providedGetBrokerSyncService()
          : import('../services/broker/brokerSyncService').then(
              ({ BrokerSyncService }) =>
                new BrokerSyncService({
                  securityDir: storagePaths.securityDir,
                  safeStorage: resolvedSafeStorage,
                  nowProvider
                })
            )
      )
        .then((svc) => {
          materializedBrokerSyncService = svc
          attachBrokerSyncListeners(svc)
          return svc
        })
        .finally(() => {
          pendingBrokerSyncLoad = null
        })
    }
    return pendingBrokerSyncLoad
  }

  let materializedBrokerLiveHubService: BrokerLiveHubService | null =
    providedBrokerLiveHubService ?? null
  let pendingBrokerLiveHubLoad: Promise<BrokerLiveHubService> | null = null
  const attachBrokerLiveListeners = (svc: BrokerLiveHubService): void => {
    svc.setTelemetryEmitter?.((ev) => {
      runtimeTelemetryHub.emit({
        kind: ev.kind,
        code: ev.code,
        source: ev.source,
        symbol: ev.symbol
      })
    })
    unsubBrokerTradeApproval?.()
    unsubBrokerTradeApproval = svc.onTradeApprovalRequested((approval) => {
      if (!guard.isLocked()) {
        broadcaster.sendBrokerTradeApprovalRequested?.(approval)
      }
    })
    unsubBrokerIbkrReplies?.()
    unsubBrokerIbkrReplies =
      svc.onPendingIbkrRepliesUpdated?.((replies) => {
        if (!guard.isLocked()) {
          broadcaster.sendBrokerIbkrRepliesUpdated?.(replies)
        }
      }) ?? null
  }
  if (materializedBrokerLiveHubService) {
    attachBrokerLiveListeners(materializedBrokerLiveHubService)
  }
  const getBrokerLiveHubServiceAsync = async (): Promise<BrokerLiveHubService> => {
    if (materializedBrokerLiveHubService) return materializedBrokerLiveHubService
    if (!pendingBrokerLiveHubLoad) {
      pendingBrokerLiveHubLoad = (
        providedGetBrokerLiveHubService
          ? providedGetBrokerLiveHubService()
          : Promise.all([
              getBrokerSyncServiceAsync(),
              import('../services/broker/brokerLiveHubService')
            ]).then(
              ([brokerSyncSvc, { BrokerLiveHubService }]) =>
                new BrokerLiveHubService({
                  securityDir: storagePaths.securityDir,
                  brokerSyncService: brokerSyncSvc,
                  getActiveProfile: () => profileManager.getActiveProfile(),
                  getBaseCurrency: () => {
                    try {
                      return repositories?.portfolio.getSettings().baseCurrency ?? 'USD'
                    } catch {
                      return 'USD'
                    }
                  },
                  getFxRatesToBase: () => {
                    const base = (() => {
                      try {
                        return repositories?.portfolio.getSettings().baseCurrency ?? 'USD'
                      } catch {
                        return 'USD' as CurrencyCode
                      }
                    })()
                    const out: Record<string, number> = { [base]: 1 }
                    try {
                      const liveRates = repositories?.portfolio.getFxRates() ?? []
                      const fxMap = new Map(liveRates.map((r) => [r.pair, r]))
                      for (const cur of ['USD', 'CNY', 'HKD', 'EUR', 'GBP', 'JPY', 'SGD', 'KRW'] as const) {
                        if (cur === base) {
                          out[cur] = 1
                          continue
                        }
                        const micros = resolveFxRateMicros(cur, base, fxMap)
                        if (micros !== null && micros > 0) {
                          out[cur] = micros / FX_SCALE
                        }
                      }
                    } catch {
                      // Use default base rate only
                    }
                    return out
                  },
                  getLocalPositions: () => {
                    try {
                      return (
                        repositories?.portfolio.listPositions({ scope: 'investment' }).map((p) => ({
                          symbol: p.asset.symbol,
                          name: p.asset.name,
                          market: p.asset.market,
                          currency: p.asset.currency,
                          quantityScaled: p.quantityScaled,
                          marketValueBaseMinor: p.marketValueBaseMinor
                        })) ?? []
                      )
                    } catch {
                      return []
                    }
                  },
                  nowProvider
                })
            )
      )
        .then((svc) => {
          materializedBrokerLiveHubService = svc
          attachBrokerLiveListeners(svc)
          return svc
        })
        .finally(() => {
          pendingBrokerLiveHubLoad = null
        })
    }
    return pendingBrokerLiveHubLoad
  }
  const locales = deps.localeService ?? new LocaleService({
    userDataDir: storagePaths.userDataDir,
    systemLocale: 'zh-CN'
  })
  const locale = () => locales.getLocale().resolvedLocale
  const dialogText = (key: string) => tShared(locale(), 'dialogs:' + key)
  setAppLocale(locale())

  // Invariant: ONE unified lifecycle mutex acquired BEFORE first await across restore, retryOpen, resetDemo, switchProfile!
  let dbLifecycleOpInProgress = false

  // Bound callbacks populated when `registerPortfolioCrudIpcHandlers` initializes CSV session maps
  let clearPortfolioCsvPreviewTokens: () => void = () => {}
  let clearPortfolioCsvSessions: () => void = () => {}

  const previewInvalidationCallbacks = new Set<() => void>()
  const invalidateExtraPreviews = (): void => {
    for (const cb of previewInvalidationCallbacks) {
      try {
        cb()
      } catch {
        // Ignore cleanup callback errors
      }
    }
  }

  // P1-04: Unified ledger mutation revision counter invalidated on every ledger/obligation write
  // so stale CSV preview tokens created before a manual trade/repayment/reversal can never commit.
  let ledgerMutationRevision = 1

  // Task 6a: Fail-closed outbound network latch when proxy reconfiguration fails partially across sessions.
  let proxyOutageBlocked = false

  // Task 6b: Coalesce concurrent quote refreshes for the same (epoch, profile, ledgerGeneration)
  // to avoid duplicate fetches & duplicate snapshot recomputation when scheduler + IPC fire together.
  let inFlightQuoteRefresh: { key: string; promise: Promise<QuoteRefreshResult> } | null = null

  // Hardening: Active quote refresh batch controllers aborted immediately on lock/switch/restore/reset
  const activeQuoteBatchControllers = new Set<AbortController>()

  const abortActiveQuoteBatches = (options?: { skipSyncMirrorAbort?: boolean }): void => {
    inFlightQuoteRefresh = null
    const controllers = Array.from(activeQuoteBatchControllers)
    activeQuoteBatchControllers.clear()
    for (const c of controllers) {
      try {
        c.abort()
      } catch {
        // Ignore already-aborted controllers
      }
    }
    materializedIntelService?.abortAllInFlight()
    materializedSymbolCatalystService?.abortAllInFlight()
    if (!options?.skipSyncMirrorAbort) {
      materializedSyncRuntime?.onDeviceLockedOrSleep()
    }
    materializedBrokerSyncService?.abortAllInFlight()
    materializedBrokerSyncService?.invalidatePreviews()
    materializedBrokerLiveHubService?.abortAllInFlight()
    localAgentService.cancelRun()
    materializedBackupDrillService?.clearSelectionTokens()
  }

  const readCurrentDbLedgerGeneration = (): number => {
    const engine = profileManager.getCurrentEngine()
    if (!engine || !engine.isOpen()) return 1
    try {
      const row = engine.get<{ value_json: string }>(
        'SELECT value_json FROM app_meta WHERE key = ?',
        META_KEYS.LEDGER_GENERATION
      )
      if (!row) return 1
      const parsed: unknown = JSON.parse(row.value_json)
      return typeof parsed === 'number' && Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : 1
    } catch {
      return 1
    }
  }

  const markLedgerMutated = (): void => {
    ledgerMutationRevision += 1
    clearPortfolioCsvPreviewTokens()
    materializedBrokerSyncService?.invalidatePreviews()
    invalidateExtraPreviews()
    if (!profileManager.isDemoSandboxActive()) {
      materializedSyncRuntime?.notifyLocalLedgerMutated()
    }
  }

  const assertNotFutureActualDate = (isoDate: string, fieldLabel: string): void => {
    const todayIso = getTodayIsoInTimezone(nowProvider(), 'Asia/Shanghai')
    if (isoDate > todayIso) {
      throw new GuardIpcError(
        'VALIDATION_ERROR',
        tShared(locale(), 'dialogs:future', { fieldLabel, isoDate, todayIso })
      )
    }
  }

  const assertProxyHealthyForOutbound = (contextLabel: string): void => {
    if (proxyOutageBlocked || !quoteSessionClient.isProxyReady()) {
      throw new GuardIpcError(
        'PROXY_UNREACHABLE',
        tShared(locale(), 'dialogs:proxyBlocked', { contextLabel })
      )
    }
  }

  const applyProxyAcrossAllSessions = async (
    proxy: ProxyConfig,
    opts?: { throwOnFailure?: boolean; skipSyncMirrorAbort?: boolean }
  ): Promise<void> => {
    const targets: Array<{ name: string; apply: () => Promise<void> }> = [
      { name: 'quote', apply: () => quoteSessionClient.applyProxyConfig(proxy) }
    ]
    if (aiProviderSession) {
      const ses = aiProviderSession
      targets.push({
        name: 'aiProvider',
        apply: async () => {
          await ses.closeAllConnections()
          await ses.setProxy(toElectronProxyConfig(proxy))
        }
      })
    }
    if (materializedIntelService) {
      const svc = materializedIntelService
      targets.push({ name: 'intel', apply: () => svc.updateProxyConfig(proxy) })
    }
    if (materializedSymbolCatalystService) {
      const svc = materializedSymbolCatalystService
      targets.push({ name: 'symbolCatalyst', apply: () => svc.updateProxyConfig(proxy) })
    }
    if (materializedOcrService) {
      const svc = materializedOcrService
      targets.push({ name: 'ocr', apply: () => svc.updateProxyConfig(proxy) })
    }
    if (materializedSyncRuntime) {
      const svc = materializedSyncRuntime
      targets.push({ name: 'sync', apply: () => svc.updateProxyConfig(proxy) })
    }
    if (materializedBrokerSyncService) {
      const svc = materializedBrokerSyncService
      targets.push({ name: 'brokerSync', apply: () => svc.updateProxyConfig(proxy) })
    }

    const storeResult = proxyConfigStore ? await proxyConfigStore.applyAll(proxy) : { ok: true, failedTargets: [] }
    const results = await Promise.allSettled(targets.map((t) => t.apply()))
    const failedNames: string[] = [...storeResult.failedTargets]
    for (let i = 0; i < results.length; i += 1) {
      if (results[i].status === 'rejected' && !failedNames.includes(targets[i].name)) {
        failedNames.push(targets[i].name)
      }
    }

    if (failedNames.length === 0) {
      proxyOutageBlocked = false
      proxyConfigStore?.markOutageBlocked(false)
      materializedOcrService?.setProxyOutageBlocked(false)
      materializedSyncRuntime?.setProxyOutageBlocked(false)
      return
    }

    // Fail-closed: partial proxy update across Electron sessions must NEVER leave mixed proxy state!
    // Block all outbound network traffic and invalidate session proxy readiness until a clean update succeeds.
    proxyOutageBlocked = true
    proxyConfigStore?.markOutageBlocked(true)
    materializedOcrService?.setProxyOutageBlocked(true)
    materializedSyncRuntime?.setProxyOutageBlocked(true)
    abortActiveQuoteBatches({ skipSyncMirrorAbort: opts?.skipSyncMirrorAbort })
    const invalidProxy: ProxyConfig = { mode: 'custom', protocol: 'http', host: '', port: 0 }
    await Promise.allSettled([
      quoteSessionClient.applyProxyConfig(invalidProxy),
      ...(aiProviderSession
        ? [aiProviderSession.setProxy(toElectronProxyConfig(invalidProxy))]
        : []),
      ...(materializedIntelService ? [materializedIntelService.updateProxyConfig(invalidProxy)] : []),
      ...(materializedSymbolCatalystService
        ? [materializedSymbolCatalystService.updateProxyConfig(invalidProxy)]
        : []),
      ...(materializedBrokerSyncService
        ? [materializedBrokerSyncService.updateProxyConfig(invalidProxy)]
        : [])
    ])
    onSafeLog?.('proxy_apply_partial_failure_blocked', failedNames.join(','))

    if (opts?.throwOnFailure) {
      throw new GuardIpcError(
        'PROXY_UNREACHABLE',
        tShared(locale(), 'dialogs:proxyFailed', { sessions: failedNames.join(', ') })
      )
    }
  }

  const requireIntelService = (): Promise<IntelService> => getIntelServiceAsync()
  const requireOcrService = (): Promise<OcrService> => getOcrServiceAsync()
  const requireMcpService = (): Promise<McpService> => getMcpServiceAsync()

  let materializedEmergencyKitService: EmergencyKitService | null =
    providedEmergencyKitService ?? null
  let pendingEmergencyKitLoad: Promise<EmergencyKitService> | null = null
  const getEmergencyKitService = async (): Promise<EmergencyKitService> => {
    if (materializedEmergencyKitService) return materializedEmergencyKitService
    if (!pendingEmergencyKitLoad) {
      pendingEmergencyKitLoad = (
        providedGetEmergencyKitService
          ? providedGetEmergencyKitService()
          : import('../services/emergency/emergencyKitService').then(
              ({ EmergencyKitService }) => new EmergencyKitService()
            )
      )
        .then((svc) => {
          materializedEmergencyKitService = svc
          return svc
        })
        .finally(() => {
          pendingEmergencyKitLoad = null
        })
    }
    return pendingEmergencyKitLoad
  }

  let materializedSyncRuntime: DesktopSyncRuntime | null = providedSyncRuntime ?? null
  let pendingSyncRuntimeLoad: Promise<DesktopSyncRuntime> | null = null
  const attachSyncRuntimeHooks = (rt: DesktopSyncRuntime): void => {
    rt.setTelemetryEmitter?.((ev) => {
      runtimeTelemetryHub.emit({
        kind: ev.kind,
        code: ev.code,
        source: ev.source,
        count: ev.count
      })
    })
    rt.setOnStateMaterialized(() => {
      repositories?.portfolio.invalidateReadCache()
      ledgerMutationRevision += 1
      clearPortfolioCsvPreviewTokens()
      materializedBrokerSyncService?.invalidatePreviews()
      invalidateExtraPreviews()
      broadcaster.sendQuotesUpdated({
        refreshedAt: nowProvider().toISOString(),
        updatedCount: 0,
        failedCount: 0,
        fxUpdatedCount: 0,
        offlineMode: false,
        proxyMode: 'system',
        errors: [],
        ledgerGeneration: guard.getLedgerGeneration()
      })
    })
    if (repositories && !profileManager.isDemoSandboxActive()) {
      try {
        const bundle = rt.getBundle()
        if (bundle?.outboxWriter) {
          repositories.portfolio.setSyncOutboxWriter(bundle.outboxWriter)
        }
      } catch {
        // Non-fatal
      }
    }
  }
  if (materializedSyncRuntime) {
    attachSyncRuntimeHooks(materializedSyncRuntime)
  }
  const getSyncRuntimeAsync = async (): Promise<DesktopSyncRuntime> => {
    if (materializedSyncRuntime) return materializedSyncRuntime
    if (!pendingSyncRuntimeLoad) {
      pendingSyncRuntimeLoad = (
        providedGetSyncRuntime
          ? providedGetSyncRuntime()
          : import('./syncRuntimeBridge').then(
              ({ DesktopSyncRuntime }) =>
                new DesktopSyncRuntime({
                  securityDir: storagePaths.securityDir,
                  storagePaths,
                  safeStorage: resolvedSafeStorage,
                  getEngine: () => profileManager.getCurrentEngine(),
                  isLocked: () => guard.isLocked(),
                  isDbReadOnly: () =>
                    guard.getDbHealth() !== 'healthy' || guard.getWriteGate() !== 'open',
                  isDemoMode: () => profileManager.isDemoSandboxActive(),
                  nowProvider,
                  onSafeLog,
                  openExternalUrl
                })
            )
      )
        .then((rt) => {
          materializedSyncRuntime = rt
          attachSyncRuntimeHooks(rt)
          return rt
        })
        .finally(() => {
          pendingSyncRuntimeLoad = null
        })
    }
    return pendingSyncRuntimeLoad
  }

  const revokeAllCsvSessions = (): void => {
    clearPortfolioCsvSessions()
    materializedBrokerSyncService?.invalidatePreviews()
    invalidateExtraPreviews()
    ledgerMutationRevision += 1
  }

  // v0.11 Independent rebuildable OHLCV & trading-calendar cache (<userData>/cache/market-cache.db)
  // Lazily opened on first market/OHLCV access so startup stays non-blocking.
  const ownedMarketCacheDb = providedMarketCacheDb
    ? null
    : new MarketCacheDb(
        storagePaths.marketCacheDbPath ?? path.join(storagePaths.userDataDir, 'cache', 'market-cache.db'),
        { nowProvider, lazyOpen: true }
      )
  const marketCacheDb = providedMarketCacheDb ?? ownedMarketCacheDb!
  const ohlcvService =
    providedOhlcvService ??
    new OhlcvService({
      cacheDb: marketCacheDb,
      sessionClient: quoteSessionClient,
      nowProvider
    })
  const decisionWorkbenchService = new DecisionWorkbenchService({
    ohlcvService,
    cacheDb: marketCacheDb,
    nowProvider
  })
  const fundamentalsMacroService =
    providedFundamentalsMacroService ??
    new FundamentalsMacroService({
      sessionClient: quoteSessionClient,
      nowProvider
    })
  let materializedCustomStrategyStore: CustomStrategyStore | null =
    providedCustomStrategyStore ?? null
  let pendingCustomStrategyStoreLoad: Promise<CustomStrategyStore> | null = null
  const getCustomStrategyStore = async (): Promise<CustomStrategyStore> => {
    if (materializedCustomStrategyStore) return materializedCustomStrategyStore
    if (!pendingCustomStrategyStoreLoad) {
      pendingCustomStrategyStoreLoad = import('../services/quant/customStrategyStore')
        .then(({ createCustomStrategyStore }) => {
          const store = createCustomStrategyStore({
            storageDir: storagePaths.securityDir,
            nowProvider
          })
          materializedCustomStrategyStore = store
          return store
        })
        .finally(() => {
          pendingCustomStrategyStoreLoad = null
        })
    }
    return pendingCustomStrategyStoreLoad
  }
  const quantService = new QuantService({
    cacheDb: marketCacheDb,
    ohlcvService,
    fundamentalsMacroService,
    customStrategyStore: providedCustomStrategyStore ?? null,
    getCustomStrategyStore,
    nowProvider
  })
  const shortTermDataService = new ShortTermDataService({
    cacheDb: marketCacheDb,
    sessionClient: quoteSessionClient,
    nowProvider
  })
  // P1-07 & P0-03: Lazy profile-scoped isolated PaperTradingDb cache (NEVER opened eagerly on startup
  // so corrupted paper-execution*.db cannot crash app startup or impair personal ledger/cashflow/backups).
  const executionServicesByProfile = new Map<ProfileId, AutoExecutionService>()
  const getProfileExecutionService = (
    profile: ProfileId = profileManager.getActiveProfile()
  ): AutoExecutionService => {
    const existing = executionServicesByProfile.get(profile)
    if (existing) return existing
    try {
      const dbPath = resolvePaperTradingDbPath(storagePaths.userDataDir, profile)
      const db = new PaperTradingDb(dbPath, { nowProvider, profile })
      const service = new AutoExecutionService({
        db,
        profile,
        nowProvider
      })
      executionServicesByProfile.set(profile, service)
      return service
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      throw new GuardIpcError(
        'IO_ERROR',
        `Failed to open isolated paper-execution database for profile "${profile}": ${msg}`
      )
    }
  }
  const marketBreadthService = new MarketBreadthService({
    sessionClient: quoteSessionClient,
    cacheDb: marketCacheDb,
    nowProvider
  })

  const realtimeTranslationService: RealtimeTranslationService =
    deps.realtimeTranslationService ?? createRealtimeTranslationService()
  const isRealtimeTranslationNetworkAllowed = (): boolean =>
    !proxyOutageBlocked &&
    (Boolean(deps.realtimeTranslationService) || process.env.VITEST !== 'true')

  const rebuildRepositories = (): DomainRepositories | null => {
    const engine = profileManager.getCurrentEngine()
    const health = profileManager.getCurrentHealth()
    if (!engine || !engine.isOpen() || !health || health.state !== 'healthy') {
      repositories = null
      realtimeTranslationService.setCacheStore(null)
      realtimeTranslationService.setAiTranslate(null)
      return null
    }
    repositories = createRepositories(engine, {
      writeGate: writeGateBridge,
      nowProvider,
      getLedgerGeneration: () => guard.getLedgerGeneration()
    })
    repositories.portfolio.agentResearch.setMarketCache(marketCacheDb)
    realtimeTranslationService.setCacheStore(createSqliteTranslationCache(engine))
    // Lazily wire AI translation bridge only if user has enabled agent enhancements (avoid eager module load on cold boot)
    try {
      const enhRow = engine.get<{ value_json: string }>(
        'SELECT value_json FROM local_preferences WHERE key = ?',
        'agent.feature_enhancements.v1'
      )
      if (enhRow?.value_json) {
        void import('../services/agent/agentFeatureEnhancementService')
          .then(({ AgentFeatureEnhancementService }) => {
            if (profileManager.getCurrentEngine() !== engine) return
            new AgentFeatureEnhancementService({
              engine,
              translationService: realtimeTranslationService,
              nowProvider,
              ollamaConfigProvider: {
                getOllamaSettings: () => {
                  const cfg = localAgentService.getConfig()
                  return {
                    baseUrl: cfg.ollamaBaseUrl,
                    model: cfg.ollamaModel ?? cfg.defaultModelOverride ?? null,
                    timeoutSeconds: cfg.timeoutSeconds
                  }
                }
              }
            }).syncTranslationBridge()
          })
          .catch(() => {
            realtimeTranslationService.setAiTranslate(null)
          })
      }
    } catch {
      realtimeTranslationService.setAiTranslate(null)
    }
    // P0-17 / A20: Wire normal-UI PortfolioRepository writes directly into signed sync outbox ONLY when not in demo mode!
    if (!profileManager.isDemoSandboxActive()) {
      const attachOutbox = (rt: DesktopSyncRuntime): void => {
        try {
          if (profileManager.getCurrentEngine() !== engine) return
          const syncBundle = rt.getBundle()
          if (syncBundle?.outboxWriter && repositories) {
            repositories.portfolio.setSyncOutboxWriter(syncBundle.outboxWriter)
          }
          attachSyncRuntimeHooks(rt)
        } catch {
          onSafeLog?.('sync_outbox_attach_deferred', 'WARN')
        }
      }
      if (materializedSyncRuntime) {
        attachOutbox(materializedSyncRuntime)
      } else if (fs.existsSync(path.join(storagePaths.securityDir, 'sync-v1-config.json'))) {
        void getSyncRuntimeAsync().then(attachOutbox).catch(() => undefined)
      }
    }
    return repositories
  }

  // Build initial repositories if ProfileManager already opened a healthy DB
  rebuildRepositories()

  // v0.7 cold-path services: lazily dynamically imported on first invocation to trim startup chunk & heap.
  let materializedBackupDrillService: BackupDrillService | null =
    providedBackupDrillService ?? null
  let pendingBackupDrillLoad: Promise<BackupDrillService> | null = null
  const getBackupDrillService = async (): Promise<BackupDrillService> => {
    if (materializedBackupDrillService) return materializedBackupDrillService
    if (!pendingBackupDrillLoad) {
      pendingBackupDrillLoad = (
        providedGetBackupDrillService
          ? providedGetBackupDrillService()
          : import('../services/backup/backupDrillService').then(({ createBackupDrillService }) =>
              createBackupDrillService({
                getPaths: () => storagePaths,
                getProfile: () => profileManager.getActiveProfile(),
                securityDir: storagePaths.securityDir,
                getSecuritySnapshot: () => ({
                  sessionEpoch: guard.getEpoch(),
                  ledgerGeneration: guard.getLedgerGeneration(),
                  isLocked: guard.isLocked()
                }),
                now: nowProvider
              })
            )
      )
        .then((svc) => {
          materializedBackupDrillService = svc
          return svc
        })
        .finally(() => {
          pendingBackupDrillLoad = null
        })
    }
    return pendingBackupDrillLoad
  }
  const readLastBackupDrill = () =>
    materializedBackupDrillService
      ? materializedBackupDrillService.getLastDrill()
      : readLastBackupDrillFromDisk(storagePaths.securityDir, profileManager.getActiveProfile())
  setBackupDrillReader(readLastBackupDrill)

  let materializedUpdateCheckService: UpdateCheckService | null =
    providedUpdateCheckService ?? null
  let materializedAppUpdaterService: AppUpdaterService | null =
    providedAppUpdaterService ?? null
  let pendingAppUpdaterLoad: Promise<AppUpdaterService> | null = null
  const getAppUpdaterServiceAsync = async (): Promise<AppUpdaterService> => {
    if (materializedAppUpdaterService) return materializedAppUpdaterService
    if (!pendingAppUpdaterLoad) {
      pendingAppUpdaterLoad = (
        providedGetAppUpdaterService
          ? providedGetAppUpdaterService()
          : Promise.all([
              materializedUpdateCheckService
                ? Promise.resolve(materializedUpdateCheckService)
                : import('../services/updateCheckService').then(({ createUpdateCheckService }) => {
                    materializedUpdateCheckService = createUpdateCheckService({
                      getCurrentVersion: () => appVersion,
                      now: nowProvider
                    })
                    return materializedUpdateCheckService
                  }),
              import('../services/appUpdaterService')
            ]).then(([updateCheckSvc, { createAppUpdaterService }]) =>
              createAppUpdaterService({
                securityDir: storagePaths.securityDir,
                updatesDir: path.join(storagePaths.userDataDir, 'updates'),
                isPortableRuntime: () =>
                  Boolean(process.env.PORTABLE_EXECUTABLE_FILE || process.env.PORTABLE_EXECUTABLE_DIR),
                checkForUpdate: (input) => updateCheckSvc.checkForUpdate(input),
                openFolder: openPathInOsExplorer,
                now: nowProvider
              })
            )
      )
        .then((svc) => {
          materializedAppUpdaterService = svc
          return svc
        })
        .finally(() => {
          pendingAppUpdaterLoad = null
        })
    }
    return pendingAppUpdaterLoad
  }

  // v1.7.1 Safe non-PII cross-asset macro & 3-state personal risk guardrail context assembler for Local Agent runs
  const assembleAgentCrossAssetAndRiskContext = (args?: {
    scope?: ViewScope
    groupScopeKey?: string
    focusSymbols?: string[]
  }): {
    crossAssetContext: CrossAssetContextResult
    riskContext: AgentAnalysisRiskContext
  } => {
    const currentLocale = locale()
    const now = nowProvider()
    const todayIso = getTodayIsoInTimezone(now, 'Asia/Shanghai')
    const repos = repositories

    let targetMarket: Market | null = null
    let targetAssetClass: AssetClass | null = null
    let singlePositionWeightPct: number | null = null
    let isExistingHolding: boolean | undefined
    let reserveStatus: MultiLensReserveStatus = 'unknown'
    let reserveRedlineBreached = false
    let positionWeightPctByKey: Record<string, number> | undefined
    let isExistingHoldingByKey: Record<string, boolean> | undefined

    if (repos) {
      try {
        const settings = repos.portfolio.getSettings()
        const cashMetrics = repos.obligations.getCashMetrics(
          todayIso,
          settings.obligationReserveWindowDays
        )
        reserveStatus = evaluateReserveStatusFromCashMetrics(cashMetrics)
        reserveRedlineBreached = reserveStatus === 'breached'
      } catch {
        // Fail closed: NEVER coerce a cash-metrics load failure into 'sufficient' / reserveSafe: true!
        reserveStatus = 'unknown'
        reserveRedlineBreached = false
      }

      const focusList = (args?.focusSymbols ?? [])
        .map((s) => s.trim().toUpperCase())
        .filter((s) => s.length > 0)

      try {
        const positions = repos.portfolio.listPositions({
          scope: 'investment',
          groupScopeKey: args?.groupScopeKey ?? 'ALL'
        })
        const activePositions = positions.filter(
          (p) => !p.asset.archived && (p.quantityScaled > 0 || (p.marketValueBaseMinor ?? 0) > 0)
        )
        const mvByKey = new Map<string, number>()
        const heldKeys = new Set<string>()
        let totalPositiveMv = 0

        for (const pos of activePositions) {
          const identity = normalizeInstrumentIdentity({
            symbol: pos.asset.symbol,
            market: pos.asset.market
          })
          const key = identity.identityKey
          heldKeys.add(key)
          const mv =
            pos.marketValueBaseMinor ??
            (pos.costBasisBaseMinor > 0 ? pos.costBasisBaseMinor : 0)
          if (mv > 0) {
            totalPositiveMv += mv
            mvByKey.set(key, (mvByKey.get(key) ?? 0) + mv)
          }
        }

        const weightsMap: Record<string, number> = {}
        const holdingMap: Record<string, boolean> = {}
        for (const key of heldKeys) {
          holdingMap[key] = true
          const mv = mvByKey.get(key) ?? 0
          weightsMap[key] =
            totalPositiveMv > 0 && mv > 0
              ? Number(((mv / totalPositiveMv) * 100).toFixed(2))
              : 0
        }
        positionWeightPctByKey = weightsMap
        isExistingHoldingByKey = holdingMap

        // Only populate scalar singlePositionWeightPct / targetMarket / targetAssetClass for
        // single-symbol runs; multi-symbol runs MUST arbitrate each symbol independently via
        // positionWeightPctByKey (NEVER collapse holdings with Math.max!).
        if (focusList.length === 1) {
          const focusRaw = focusList[0]
          const findMatchingPosition = (): (typeof activePositions)[number] | undefined => {
            const exact = activePositions.find((pos) => {
              const rawSym = pos.asset.symbol.trim().toUpperCase()
              const canonPos = canonicalizeSymbol(pos.asset.symbol, pos.asset.market).toUpperCase()
              return rawSym === focusRaw || canonPos === focusRaw
            })
            if (exact) return exact
            return activePositions.find((pos) => {
              const posIdentity = normalizeInstrumentIdentity({
                symbol: pos.asset.symbol,
                market: pos.asset.market
              })
              const focusIdentity = normalizeInstrumentIdentity({
                symbol: focusRaw,
                market: pos.asset.market
              })
              const canonPos = canonicalizeSymbol(pos.asset.symbol, pos.asset.market).toUpperCase()
              const canonFocus = canonicalizeSymbol(focusRaw, pos.asset.market).toUpperCase()
              return posIdentity.identityKey === focusIdentity.identityKey || canonPos === canonFocus
            })
          }

          const matchedPos = findMatchingPosition()
          if (matchedPos) {
            const matchedKey = normalizeInstrumentIdentity({
              symbol: matchedPos.asset.symbol,
              market: matchedPos.asset.market
            }).identityKey
            isExistingHolding = true
            singlePositionWeightPct = weightsMap[matchedKey] ?? 0
            targetMarket = matchedPos.asset.market
            targetAssetClass = matchedPos.asset.assetClass
          } else {
            isExistingHolding = false
            singlePositionWeightPct = null
            const watchlist = repos.portfolio.listWatchlist()
            const matchedWl =
              watchlist.find((w) => {
                const rawSym = w.symbol.trim().toUpperCase()
                const canonWl = canonicalizeSymbol(w.symbol, w.market).toUpperCase()
                return rawSym === focusRaw || canonWl === focusRaw
              }) ??
              watchlist.find((w) => {
                const wlIdentity = normalizeInstrumentIdentity({
                  symbol: w.symbol,
                  market: w.market
                })
                const focusIdentity = normalizeInstrumentIdentity({
                  symbol: focusRaw,
                  market: w.market
                })
                const canonWl = canonicalizeSymbol(w.symbol, w.market).toUpperCase()
                const canonFocus = canonicalizeSymbol(focusRaw, w.market).toUpperCase()
                return wlIdentity.identityKey === focusIdentity.identityKey || canonWl === canonFocus
              })
            if (matchedWl) {
              targetMarket = matchedWl.market
              targetAssetClass = matchedWl.assetClass
            }
          }
        }
      } catch {
        // Non-fatal: leave positionWeightPctByKey undefined and singlePositionWeightPct null
      }
    }

    const macroSnapshot = fundamentalsMacroService.getCachedMacroRiskIndicators(currentLocale, {
      allowStale: true
    })
    let marketRegimeSnapshot: MarketRegimeSnapshot | null = null
    try {
      const fallbackPts = repos?.portfolio.getBenchmarkPointsMapForRegime()
      marketRegimeSnapshot = ohlcvService.getMarketRegimeSnapshot(currentLocale, fallbackPts)
    } catch {
      marketRegimeSnapshot = null
    }

    const crossAssetContext = buildCrossAssetContextPure({
      asOfDate: now.toISOString().slice(0, 10),
      macroSnapshot,
      marketRegimeSnapshot,
      market: targetMarket,
      assetClass: targetAssetClass
    })

    const riskContext: AgentAnalysisRiskContext = {
      reserveStatus,
      reserveRedlineBreached,
      ...(singlePositionWeightPct !== null ? { singlePositionWeightPct } : {}),
      ...(positionWeightPctByKey !== undefined ? { positionWeightPctByKey } : {}),
      ...(isExistingHoldingByKey !== undefined ? { isExistingHoldingByKey } : {}),
      ...(isExistingHolding !== undefined ? { isExistingHolding } : {})
    }

    return { crossAssetContext, riskContext }
  }

  const localAgentService: LocalAgentService =
    providedLocalAgentService ??
    createLocalAgentService({
      securityDir: storagePaths.securityDir,
      tempRootDir: (profile) => getProfileStagingDir(storagePaths, profile),
      safeStorage: resolvedSafeStorage,
      apiKeyFetchImpl: async (url, init) => {
        if (proxyOutageBlocked || proxyConfigStore?.isOutageBlocked()) {
          throw new Error('PROXY_UNREACHABLE: Direct API Key blocked while proxy outage is latched')
        }
        if (aiProviderSession && typeof aiProviderSession.fetch === 'function') {
          return aiProviderSession.fetch(url, init)
        }
        return fetch(url, init)
      },
      now: nowProvider,
      captureRunContext: (runId) => ({
        runId,
        expectedProfile: profileManager.getActiveProfile(),
        startSessionEpoch: guard.getEpoch(),
        startLedgerGen: guard.getLedgerGeneration(),
        startLedgerMutationRevision: ledgerMutationRevision
      }),
      buildPrompt: async (args) => {
        const repos = requireRepos()
        const cfg = localAgentService.getConfig()
        const agentContextRepos = {
          ...repos,
          ohlcvService,
          brokerLiveHubService: materializedBrokerLiveHubService ?? undefined,
          brokerSyncService: materializedBrokerSyncService ?? undefined
        }
        const { result: built, scopeBinding } = buildAgentContextPackWithScopeMeta(
          agentContextRepos,
          {
            scope: args.scope,
            groupScopeKey: args.groupScopeKey,
            asOfDate: args.asOfDate,
            strategyLens: args.strategyLens,
            includeAmounts: args.includeAmounts,
            privacyRatioOnly: args.privacyRatioOnly,
            targetMode: args.targetMode,
            focusSymbols: args.focusSymbols,
            target: args.target
          },
          {
            now: nowProvider,
            maxIntelHeadlines: cfg.maxIntelHeadlines,
            defaultStrategyLens: cfg.defaultStrategyLens,
            defaultIncludeAmounts: cfg.includeAmounts
          }
        )
        recordPromptScopeBinding(built.promptHash, scopeBinding)
        const { crossAssetContext, riskContext } = assembleAgentCrossAssetAndRiskContext({
          scope: args.scope,
          groupScopeKey: args.groupScopeKey,
          focusSymbols: args.focusSymbols
        })
        return {
          combinedPrompt: built.combinedPrompt,
          promptHash: built.promptHash,
          privacyMode: built.pack.privacyMode,
          asOfDate: built.pack.asOfDate,
          scope: built.pack.scope,
          groupScopeKey: built.pack.groupScopeKey,
          contextPackSummary: summarizeContextPack(built),
          scopeBinding,
          crossAssetContext,
          riskContext
        }
      },
      persistResult: (args) => {
        if (args.provider !== 'manual_paste') {
          if (!args.runContext) {
            throw new GuardIpcError('CONFLICT', 'Missing immutable run security context for agent analysis')
          }
          if (guard.isLocked()) {
            throw new GuardIpcError('LOCKED', 'Application was locked during agent analysis')
          }
          if (
            guard.getEpoch() !== args.runContext.startSessionEpoch ||
            guard.getLedgerGeneration() !== args.runContext.startLedgerGen ||
            (args.runContext.startLedgerMutationRevision !== undefined &&
              ledgerMutationRevision !== args.runContext.startLedgerMutationRevision) ||
            profileManager.getActiveProfile() !== args.runContext.expectedProfile ||
            guard.getWriteGate() !== 'open'
          ) {
            throw new GuardIpcError(
              'CONFLICT',
              'Application security context or ledger state changed during agent analysis'
            )
          }
        }
        const repos = requireRepos()
        let resolvedScopeBinding = args.scopeBinding ?? null
        let effectiveArgs = args

        if (args.provider === 'manual_paste') {
          const payloadPromptRef = args.payload.promptRef?.trim() || null
          const requestedRef = payloadPromptRef ?? (args.promptHash && args.promptHash !== 'manual' ? args.promptHash : null)
          const profilePrefix = `${profileManager.getActiveProfile()}:`

          let matchedBinding: AgentPromptScopeBinding | null = null
          if (requestedRef) {
            matchedBinding = lookupPromptScopeBinding(requestedRef)
            if (!matchedBinding) {
              // Fail closed: an explicit promptHash / promptRef that expired, was evicted, or belonged
              // to a locked/different ledger session MUST NOT silently fall back to unconstrained import (#9).
              throw new GuardIpcError(
                'CONFLICT',
                'Prompt binding expired or invalidated for the current session; please copy a fresh prompt before importing'
              )
            }
          }

          // When promptRef is omitted, ANY signal referencing a token used as an opaque anonymized alias in
          // this unlocked profile session MUST prove ALL three: (1) a valid bound prompt matched, (2) THAT
          // matched prompt itself owns the reverseSymbolMap entry for that token (rejects pasting Prompt A's
          // FOCUS-1 while UI holds unrelated portfolio Prompt B!), and (3) the token maps to a unique real
          // target across copied prompts (rejects literal vs opaque & cross-prompt collisions, P1-04).
          if (!payloadPromptRef) {
            for (const sig of args.payload.signals) {
              const tok = sig.symbol.trim().toUpperCase()
              const tokKey = `${profilePrefix}${tok}`
              if (!sessionOpaqueTokens.has(tokKey)) continue
              if (!matchedBinding || !matchedBinding.reverseSymbolMap[tok]) {
                throw new GuardIpcError(
                  'CONFLICT',
                  `Signal references anonymized token "${tok}" that does not belong to the active prompt binding; include "promptRef" from the copied prompt in the JSON`
                )
              }
              const owners = sessionVisibleTokenTargets.get(tokKey)
              if (owners && owners.size > 1) {
                throw new GuardIpcError(
                  'CONFLICT',
                  `Ambiguous anonymized token "${tok}" across multiple copied prompts; include "promptRef" from the copied prompt in the JSON or lock/unlock to reset session prompt bindings`
                )
              }
            }
          }

          if (matchedBinding) {
            resolvedScopeBinding = matchedBinding
            // Bind authoritative main-process metadata captured when the prompt was copied (R4-B)
            if (matchedBinding.promptMetadata) {
              const pm = matchedBinding.promptMetadata
              effectiveArgs = {
                ...args,
                promptHash: pm.promptHash,
                scope: pm.scope,
                groupScopeKey: pm.groupScopeKey,
                asOfDate: pm.asOfDate,
                strategyLens: pm.strategyLens,
                privacyMode: pm.privacyMode,
                includeAmounts: pm.includeAmounts
              }
            }
          }
        } else if (!resolvedScopeBinding && args.promptHash && args.promptHash !== 'manual') {
          resolvedScopeBinding = lookupPromptScopeBinding(args.promptHash)
        }

        return repos.portfolio.agentResearch.saveAnalysisResult({
          ...effectiveArgs,
          scopeBinding: resolvedScopeBinding
        })
      }
    })

  const requireRepos = (): DomainRepositories => {
    if (!repositories) {
      const health = profileManager.getCurrentHealth()
      const state = health?.state ?? 'engine_unavailable'
      const code =
        state === 'file_locked'
          ? 'DB_FILE_LOCKED'
          : state === 'schema_too_new'
            ? 'DB_SCHEMA_TOO_NEW'
            : state === 'corrupted_readonly'
              ? 'DB_READONLY_CORRUPTED'
              : 'DB_ENGINE_UNAVAILABLE'
      throw new GuardIpcError(code, `Active database is unavailable (state=${state})`)
    }
    return repositories
  }

  const requireHealthyEngine = (): SqliteEngine => {
    const engine = profileManager.getCurrentEngine()
    const health = profileManager.getCurrentHealth()
    if (!engine || !engine.isOpen() || !health || health.state !== 'healthy') {
      throw new GuardIpcError('DB_READONLY_CORRUPTED', 'Active SQLite engine is not open in healthy mode')
    }
    return engine
  }

  const getDbHealthStatus = (): DbHealthStatus => {
    const health = profileManager.getCurrentHealth()
    const ledgerGeneration = guard.getLedgerGeneration()
    if (health) {
      return {
        ...health,
        writeGate: guard.getWriteGate(),
        ledgerGeneration
      }
    }
    return defaultDbHealth(storagePaths, profileManager.getActiveProfile(), ledgerGeneration)
  }

  const buildBootstrapState = (): BootstrapState => {
    const security = guard.getStatus()
    const dbHealth = getDbHealthStatus()
    const ledgerGeneration = guard.getLedgerGeneration()
    let settings: AppSettings | null = null

    // Security invariant (Spec §5.3): NEVER return settings/proxy/financial metadata while locked!
    if (!security.isLocked && dbHealth.state === 'healthy' && repositories) {
      settings = repositories.portfolio.getSettings()
    }

    return {
      appVersion,
      activeProfile: profileManager.getActiveProfile(),
      dbHealth,
      security,
      settings,
      dataSources: [...getQuoteDataSources(locale())],
      ledgerGeneration
    }
  }

  const syncRuntimeFromSettings = async (
    settings: AppSettings | null,
    opts?: { skipSyncMirrorAbort?: boolean }
  ): Promise<void> => {
    if (!settings) return
    scheduler?.updateQuoteInterval(settings.quoteRefreshIntervalMinutes)
    await applyProxyAcrossAllSessions(settings.proxy, {
      throwOnFailure: false,
      skipSyncMirrorAbort: opts?.skipSyncMirrorAbort
    })
  }

  const evaluateAlertsAndNotify = async (): Promise<{
    triggeredCount: number
    events: AlertEventRecord[]
  }> => {
    const repos = requireRepos()
    const nowDate = nowProvider()
    const nowIso = nowDate.toISOString()
    const todayIso = getTodayIsoInTimezone(nowIso, 'Asia/Shanghai')

    const rules = repos.settingsAlerts.listAlertRules({ enabledOnly: true })
    if (rules.length === 0) {
      return { triggeredCount: 0, events: [] }
    }

    const settings = repos.portfolio.getSettings()
    const quotes = repos.portfolio.getQuotesCache()
    const positions = repos.portfolio.listPositions({ scope: 'net_worth' })
    const rebalanceTargets = repos.portfolio.listRebalanceTargets()
    const cashBalances = repos.portfolio.listCashBalances({ asOfDate: todayIso })
    const cashMetrics = repos.obligations.getCashMetrics(
      todayIso,
      settings.obligationReserveWindowDays
    )
    const lastFiredMap = repos.settingsAlerts.getLastFiredMap()
    const previousAlertEvents = repos.settingsAlerts.listAlertEvents({ limit: 500 })
    const accountDefaultCurrencyById = Object.fromEntries(
      repos.portfolio.listAccounts({ includeArchived: true }).map((a) => [a.id, a.defaultCurrency])
    )
    const symbolByAssetId = Object.fromEntries(
      repos.portfolio.listAssets({ includeArchived: true }).map((a) => [a.id, a.symbol])
    )

    const triggered = evaluateAlertRules({
      rules,
      quotes,
      positions,
      rebalanceTargets,
      cashBalances,
      shortfalls: cashMetrics.accountShortfalls,
      accountDefaultCurrencyById,
      symbolByAssetId,
      lastFiredMap,
      previousAlertEvents,
      nowIso
    })

    if (triggered.length === 0) {
      return { triggeredCount: 0, events: [] }
    }

    const savedEvents = repos.settingsAlerts.recordAlertEvents(triggered)
    const hasShortfall = triggered.some((t) => t.kind === 'shortfall')

    notifier.notify({
      category: hasShortfall ? 'shortfall' : 'alert',
      itemCount: savedEvents.length
    })

    // Spec §5.3: NEVER push AlertEventRecord (may contain prices/balances/shortfalls in metricsJson) while locked!
    if (!guard.isLocked()) {
      for (const ev of savedEvents) {
        broadcaster.sendAlertTriggered(ev)
      }
    }

    return { triggeredCount: savedEvents.length, events: savedEvents }
  }

  const refreshQuotesAndEvaluateAlerts = async (): Promise<QuoteRefreshResult> => {
    assertProxyHealthyForOutbound(dialogText('quotes'))
    const startEpoch = guard.getEpoch()
    const startProfile = profileManager.getActiveProfile()
    const startEngine = profileManager.getCurrentEngine()
    const startLedgerGen = guard.getLedgerGeneration()
    const coalesceKey = `${startEpoch}:${startProfile}:${startLedgerGen}`
    if (inFlightQuoteRefresh && inFlightQuoteRefresh.key === coalesceKey) {
      return inFlightQuoteRefresh.promise
    }

    const runRefresh = async (): Promise<QuoteRefreshResult> => {
      const repos = requireRepos()
      const settings = repos.portfolio.getSettings()
      const todayIso = getTodayIsoInTimezone(nowProvider(), 'Asia/Shanghai')
      const assets = repos.portfolio.listAssets({ includeArchived: false })
      const existingQuotesMap = new Map(repos.portfolio.getQuotesCache().map((q) => [q.assetId, q]))
      const existingFxMap = new Map(repos.portfolio.getFxRates().map((f) => [f.pair, f]))

      // Hardening: Include asset currencies + non-zero cash + unpaid card statements + active recurring obligations
      const extraCurrencies: CurrencyCode[] = [...assets.map((a) => a.currency)]
      for (const bal of repos.portfolio.listCashBalances({ asOfDate: todayIso })) {
        if (bal.totalMinor !== 0) {
          extraCurrencies.push(bal.currency)
        }
      }
      for (const rec of repos.obligations.listRecurringObligations({ includeInactive: false })) {
        extraCurrencies.push(rec.currency)
      }

      const fxPairs = collectRequiredFxPairs(
        extraCurrencies,
        settings.baseCurrency,
        settings.displayCurrency
      )

      // Hardening: Bind batch to (startEpoch, startProfile, startEngine, startLedgerGen) + AbortController
      const batchController = new AbortController()
      activeQuoteBatchControllers.add(batchController)

      const isBatchInvalid = (): boolean =>
        batchController.signal.aborted ||
        guard.getEpoch() !== startEpoch ||
        profileManager.getActiveProfile() !== startProfile ||
        profileManager.getCurrentEngine() !== startEngine ||
        guard.getLedgerGeneration() !== startLedgerGen

      try {
        const { quotes, fxRates, result, cancelled } = await quoteService.refreshQuotes(
          assets,
          fxPairs,
          {
            existingQuotes: existingQuotesMap,
            existingFxRates: existingFxMap,
            signal: batchController.signal,
            isCancelled: isBatchInvalid
          }
        )

        const taggedResult: QuoteRefreshResult = {
          ...result,
          ledgerGeneration: startLedgerGen
        }

        // Invariant:& R2 #08: Abort persistence/broadcast/alerts if epoch, profile, DB, or generation changed in flight
        if (cancelled || isBatchInvalid()) {
          return taggedResult
        }

        if (quotes.length > 0 || fxRates.length > 0) {
          const writeDateIso = getTodayIsoInTimezone(nowProvider(), 'Asia/Shanghai')
          await guard.runWrite(() => {
            if (isBatchInvalid()) {
              return
            }
            const currentRepos = repositories
            const currentEngine = profileManager.getCurrentEngine()
            if (!currentRepos || !currentEngine || !currentEngine.isOpen()) return
            if (quotes.length > 0) {
              currentRepos.portfolio.saveQuotesBatch(quotes)
            }
            if (fxRates.length > 0) {
              currentRepos.portfolio.saveFxBatch(fxRates, writeDateIso)
            }
            // Hardening: Refresh today's portfolio snapshot close value whenever quotes/FX update
            const hasEvents = currentEngine.get<{ cnt: number }>(
              'SELECT COUNT(*) AS cnt FROM ledger_events'
            )
            if (hasEvents && hasEvents.cnt > 0) {
              try {
                currentRepos.portfolio.recordDailySnapshot(writeDateIso)
              } catch {
                onSafeLog?.('snapshot_refresh_after_quote_failed', writeDateIso)
              }
            }
          })
        }

        // Spec §5.3 & Hardening: NEVER push quote payloads while locked, across lock/unlock, or after generation changed
        if (!guard.isLocked() && !isBatchInvalid()) {
          broadcaster.sendQuotesUpdated(taggedResult)
        }

        if (
          !isBatchInvalid() &&
          guard.getDbHealth() === 'healthy' &&
          guard.getWriteGate() === 'open'
        ) {
          try {
            await guard.runWrite(() => {
              if (isBatchInvalid()) {
                return { triggeredCount: 0, events: [] }
              }
              return evaluateAlertsAndNotify()
            })
          } catch {
            onSafeLog?.('alert_eval_after_quote_failed', 'ALERT_EVAL_ERROR')
          }
        }

        return taggedResult
      } finally {
        activeQuoteBatchControllers.delete(batchController)
      }
    }

    const promise = runRefresh()
    const entry = { key: coalesceKey, promise }
    inFlightQuoteRefresh = entry
    try {
      return await promise
    } finally {
      if (inFlightQuoteRefresh === entry) {
        inFlightQuoteRefresh = null
      }
    }
  }

  // Bounded main-process-only promptHash / promptRef -> scope binding & reverse projection map
  // (keyed by profile+ledgerGen+id; cleared on lock; tracks per-profile visible & opaque token ambiguity for R4-B / P1-04)
  const MAX_PROMPT_SCOPE_BINDINGS = 256
  const promptScopeBindings = new Map<string, AgentPromptScopeBinding>()
  const promptRefToHash = new Map<string, string>()
  const sessionVisibleTokenTargets = new Map<string, Set<string>>()
  const sessionOpaqueTokens = new Set<string>()
  const promptScopeKey = (promptId: string): string =>
    `${profileManager.getActiveProfile()}:${guard.getLedgerGeneration()}:${promptId}`
  const recordPromptScopeBinding = (
    promptHash: string,
    binding: AgentPromptScopeBinding,
    promptRef?: string,
    visibleLiteralTokens?: ReadonlyArray<{ token: string; market?: string | null }>
  ): void => {
    if (!promptHash || promptHash === 'manual') return
    const key = promptScopeKey(promptHash)
    promptScopeBindings.delete(key)
    promptScopeBindings.set(key, binding)
    if (promptRef) {
      promptRefToHash.set(promptScopeKey(promptRef), key)
    }
    const profilePrefix = `${profileManager.getActiveProfile()}:`
    const registerVisible = (visibleToken: string, realIdentity: string, isOpaque: boolean): void => {
      const normTok = visibleToken.trim().toUpperCase()
      if (!normTok) return
      const tokKey = `${profilePrefix}${normTok}`
      const targets = sessionVisibleTokenTargets.get(tokKey) ?? new Set<string>()
      targets.add(realIdentity)
      sessionVisibleTokenTargets.set(tokKey, targets)
      if (isOpaque) {
        sessionOpaqueTokens.add(tokKey)
      }
    }
    for (const [opaqueToken, target] of Object.entries(binding.reverseSymbolMap)) {
      registerVisible(opaqueToken, `${target.market ?? ''}:${target.symbol.trim().toUpperCase()}`, true)
    }
    if (visibleLiteralTokens) {
      for (const item of visibleLiteralTokens) {
        const normTok = item.token.trim().toUpperCase()
        if (!normTok || binding.reverseSymbolMap[normTok]) continue
        registerVisible(normTok, `${item.market ?? ''}:${normTok}`, false)
      }
    }
    while (promptScopeBindings.size > MAX_PROMPT_SCOPE_BINDINGS) {
      const oldest = promptScopeBindings.keys().next().value
      if (oldest !== undefined) {
        promptScopeBindings.delete(oldest)
        for (const [refKey, targetKey] of promptRefToHash.entries()) {
          if (targetKey === oldest) promptRefToHash.delete(refKey)
        }
        // Prune orphaned visible/opaque token sets when capacity evicts old prompt bindings
        const activeOpaqueKeys = new Set<string>()
        for (const [bKey, b] of promptScopeBindings.entries()) {
          const prefix = bKey.split(':', 1)[0] + ':'
          for (const tok of Object.keys(b.reverseSymbolMap)) {
            activeOpaqueKeys.add(`${prefix}${tok.trim().toUpperCase()}`)
          }
        }
        for (const key of Array.from(sessionOpaqueTokens)) {
          if (!activeOpaqueKeys.has(key)) sessionOpaqueTokens.delete(key)
        }
        if (sessionVisibleTokenTargets.size > MAX_PROMPT_SCOPE_BINDINGS * 8) {
          for (const key of Array.from(sessionVisibleTokenTargets.keys())) {
            if (!activeOpaqueKeys.has(key)) {
              sessionVisibleTokenTargets.delete(key)
            }
          }
        }
      } else break
    }
  }
  const lookupPromptScopeBinding = (promptId: string): AgentPromptScopeBinding | null => {
    if (!promptId || promptId === 'manual') return null
    const directKey = promptScopeKey(promptId)
    const direct = promptScopeBindings.get(directKey)
    if (direct) return direct
    const aliasedKey = promptRefToHash.get(directKey)
    if (aliasedKey) return promptScopeBindings.get(aliasedKey) ?? null
    return null
  }

  // Forward SecurityGuard state push events to renderer broadcaster, abort active quote batches & revoke CSV/MCP sessions on lock!
  const unsubLock = guard.onLockStateChanged((status) => {
    if (status.isLocked) {
      abortActiveQuoteBatches()
      revokeAllCsvSessions()
      promptScopeBindings.clear()
      promptRefToHash.clear()
      sessionVisibleTokenTargets.clear()
      sessionOpaqueTokens.clear()
      materializedMcpService?.revokeAllInFlight('app_locked')
      materializedMcpService?.invalidateTokensOnContextChange?.('lock')
      materializedBrokerLiveHubService?.revokeAllPendingApprovals('app_locked')
      materializedSyncRuntime?.onDeviceLockedOrSleep()
      uiControlBridge.resetOnLock()
    }
    broadcaster.sendLockStateChanged(status)
  })
  const unsubRuntimeTelemetry = runtimeTelemetryHub.subscribe((ev) => {
    if (!guard.isLocked()) {
      broadcaster.sendRuntimeHealthEvent?.(ev)
    }
  })
  const unsubUiCommands = uiControlBridge.onUiCommand((cmd) => {
    if (!guard.isLocked()) {
      broadcaster.sendAgentUiCommand?.(cmd)
    }
  })
  const unsubTakeoverState = uiControlBridge.onTakeoverStateChanged((st) => {
    if (!guard.isLocked()) {
      broadcaster.sendAgentTakeoverState?.(st)
    }
  })
  const unsubLedgerMutated = uiControlBridge.onLedgerMutated((ev) => {
    if (!guard.isLocked()) {
      broadcaster.sendLedgerMutated?.(ev)
    }
  })
  const unsubPrivacy = guard.onPrivacyBlurChanged((blur) => {
    broadcaster.sendPrivacyBlurChanged(blur)
  })
  // v1.5.0 push event subscriptions (strictly suppressed when vault is locked!)
  const unsubAgentStream = localAgentService.subscribeStreamEvents((ev) => {
    if (!guard.isLocked()) {
      broadcaster.sendAgentStreamEvent?.(ev)
    }
  })

  const registeredChannels: string[] = []
  const register: IpcRegisterFn = <T>(
    channel: string,
    opts: {
      allowWhileLocked?: boolean
      mutatesDb?: boolean
      allowWhenDbUnhealthy?: boolean
      sensitive?: boolean
      allowLedgerGenerationChange?: boolean
      isLifecycleOp?: boolean
      allowStaleContext?: boolean
    },
    handler: (payload: unknown, ctx: GuardedIpcContext) => Promise<T> | T
  ): void => {
    registeredChannels.push(channel)
    ipcMain.handle(channel, async (event, payload, rawClientCtx) => {
      const clientCtx = opts.allowStaleContext ? null : parseClientContext(rawClientCtx)
      const ipcRes = await guard.runGuardedIpc(
        event,
        {
          channel,
          allowWhileLocked: opts.allowWhileLocked,
          mutatesDb: opts.mutatesDb,
          allowWhenDbUnhealthy: opts.allowWhenDbUnhealthy,
          sensitive: opts.sensitive,
          allowLedgerGenerationChange: opts.allowLedgerGenerationChange,
          expectedLedgerGeneration: !opts.allowStaleContext
            ? clientCtx?.expectedGeneration
            : undefined
        },
        async (ctx) => {
          try {
            // Hardening: Block business IPCs while a DB lifecycle transition is active,
            // AND reject stale caller profile/generation BEFORE touching repositories!
            if (!opts.isLifecycleOp && !opts.allowStaleContext && dbLifecycleOpInProgress) {
              throw new GuardIpcError(
                'CONFLICT',
                'Database lifecycle transition is currently in progress'
              )
            }
            if (
              !opts.allowStaleContext &&
              clientCtx?.expectedProfile !== undefined &&
              clientCtx.expectedProfile !== profileManager.getActiveProfile()
            ) {
              throw new GuardIpcError(
                'STALE_GENERATION',
                `Active profile changed (expected=${clientCtx.expectedProfile}, current=${profileManager.getActiveProfile()})`
              )
            }
            if (
              !opts.allowStaleContext &&
              clientCtx?.expectedGeneration !== undefined &&
              clientCtx.expectedGeneration !== guard.getLedgerGeneration()
            ) {
              throw new GuardIpcError(
                'STALE_GENERATION',
                `Ledger generation changed (expected=${clientCtx.expectedGeneration}, current=${guard.getLedgerGeneration()})`
              )
            }
            return await handler(payload, ctx)
          } catch (err) {
            normalizeErrorForGuard(err)
          }
        }
      )
      if (
        !ipcRes.ok &&
        (ipcRes.error === 'INTERNAL_ERROR' ||
          ipcRes.error === 'OVERSELL_ERROR' ||
          ipcRes.error === 'DB_READONLY_CORRUPTED' ||
          ipcRes.error === 'DB_FILE_LOCKED' ||
          ipcRes.error === 'DB_SCHEMA_TOO_NEW' ||
          ipcRes.error === 'DB_ENGINE_UNAVAILABLE')
      ) {
        runtimeTelemetryHub.emit({
          kind: 'ipc_error',
          code: ipcRes.error,
          source: channel
        })
      }
      return ipcRes
    })
  }

  /**
   * Acquires the single unified DB lifecycle lock synchronously BEFORE any `await` (Invariant:).
   */
  const runExclusiveDbLifecycle = async <T>(fn: () => Promise<T>): Promise<T> => {
    if (dbLifecycleOpInProgress) {
      throw new GuardIpcError(
        'CONFLICT',
        'Another database lifecycle operation (switch, restore, reset, or retry) is already in progress'
      )
    }
    dbLifecycleOpInProgress = true
    try {
      return await fn()
    } finally {
      dbLifecycleOpInProgress = false
    }
  }

  // -------------------------------------------------------------------------
  // 1. App & Profiles
  // -------------------------------------------------------------------------

  register(
    IPC_CHANNELS.APP_PING,
    { allowWhileLocked: true, allowWhenDbUnhealthy: true, sensitive: false, allowStaleContext: true },
    () => 'pong'
  )

  register(
    IPC_CHANNELS.APP_GET_BOOTSTRAP,
    { allowWhileLocked: true, allowWhenDbUnhealthy: true, sensitive: false, allowStaleContext: true },
    () => buildBootstrapState()
  )

  register(
    IPC_CHANNELS.APP_GET_LOCALE,
    { allowWhileLocked: true, allowWhenDbUnhealthy: true, sensitive: false, allowStaleContext: true },
    () => locales.getLocale()
  )

  register(IPC_CHANNELS.APP_SET_LOCALE, { allowWhenDbUnhealthy: true }, (payload) => {
    const preference = localePreferenceSchema.parse(payload)
    let state
    try {
      state = locales.setLocale(preference)
    } catch {
      throw new GuardIpcError('IO_ERROR', tShared(locale(), 'errors:languageSave'))
    }
    setAppLocale(state.resolvedLocale)
    deps.onLocaleChanged?.()
    return state
  })

  register(IPC_CHANNELS.APP_GET_SETTINGS, {}, () => {
    const repos = requireRepos()
    const settings = repos.portfolio.getSettings()
    let valuationTimezone = settings.valuationTimezone
    if (!valuationTimezone) {
      const engine = profileManager.getCurrentEngine()
      const tzRow = engine?.get<{ value_json: string }>(
        'SELECT value_json FROM app_meta WHERE key = ?',
        META_KEYS.VALUATION_TIMEZONE
      )
      if (tzRow?.value_json) {
        try {
          const parsedTz = JSON.parse(tzRow.value_json)
          if (typeof parsedTz === 'string' && parsedTz.trim()) {
            valuationTimezone = parsedTz.trim()
          }
        } catch {
          // Ignore malformed meta
        }
      }
    }
    return {
      ...settings,
      valuationTimezone: valuationTimezone || 'Asia/Shanghai'
    }
  })

  register(IPC_CHANNELS.APP_UPDATE_SETTINGS, { mutatesDb: true }, async (payload) => {
    const parsed = updateSettingsSchema.parse(payload)
    if (parsed.proxy) {
      toElectronProxyConfig(parsed.proxy)
    }
    if (parsed.valuationTimezone !== undefined) {
      try {
        new Intl.DateTimeFormat('en-US', { timeZone: parsed.valuationTimezone })
      } catch {
        throw new GuardIpcError(
          'VALIDATION_ERROR',
          `Invalid IANA valuationTimezone: "${parsed.valuationTimezone}"`
        )
      }
    }
    const effectivePatch = { ...parsed }
    if (
      parsed.quoteRefreshIntervalSec !== undefined &&
      parsed.quoteRefreshIntervalMinutes === undefined
    ) {
      effectivePatch.quoteRefreshIntervalMinutes = Math.max(
        1,
        Math.round(parsed.quoteRefreshIntervalSec / 60)
      )
    }
    if (parsed.brokerReadOnlyLock !== undefined) {
      if (parsed.brokerReadOnlyLock === false) {
        throw new GuardIpcError(
          'VALIDATION_ERROR',
          'Broker live order lock can only be unlocked through the dedicated broker lock flow.'
        )
      }
      if (materializedBrokerLiveHubService) {
        materializedBrokerLiveHubService.setReadOnlyLock({ readOnlyLock: true })
      } else {
        ;(await getBrokerLiveHubServiceAsync()).setReadOnlyLock({ readOnlyLock: true })
      }
      effectivePatch.brokerReadOnlyLock = true
    }
    const repos = requireRepos()
    const updated = repos.portfolio.updateSettings(effectivePatch)
    if (parsed.valuationTimezone !== undefined) {
      try {
        const engine = profileManager.getCurrentEngine()
        engine?.run(
          `INSERT INTO app_meta (key, value_json, updated_at) VALUES (?, ?, ?)
           ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
          META_KEYS.VALUATION_TIMEZONE,
          JSON.stringify(updated.valuationTimezone ?? parsed.valuationTimezone),
          nowProvider().toISOString()
        )
      } catch {
        // Non-fatal mirror write
      }
    }
    if (parsed.proxy) {
      await applyProxyAcrossAllSessions(updated.proxy, { throwOnFailure: true })
    }
    if (effectivePatch.quoteRefreshIntervalMinutes !== undefined) {
      scheduler?.updateQuoteInterval(updated.quoteRefreshIntervalMinutes)
    }
    return updated
  })

  register(
    IPC_CHANNELS.APP_SWITCH_PROFILE,
    {
      allowWhenDbUnhealthy: true,
      allowLedgerGenerationChange: true,
      isLifecycleOp: true,
      allowStaleContext: true
    },
    async (payload, ctx) => {
      const targetProfile = switchProfileSchema.parse(payload)
      return runExclusiveDbLifecycle(async () => {
        scheduler?.pause()
        try {
          await guard.beginDrain()
          ctx.assertStillAuthorized()

          abortActiveQuoteBatches()
          revokeAllCsvSessions()
          materializedSyncRuntime?.onDatabaseContextChanged()
          materializedBrokerLiveHubService?.revokeAllPendingApprovals('profile_switch')
          materializedMcpService?.invalidateTokensOnContextChange?.('profile_switch')
          const openRes = profileManager.switchProfile(targetProfile, { locale: locale() })
          guard.setDbHealth(openRes.health.state)

          const repos = rebuildRepositories()
          if (repos && openRes.health.state === 'healthy') {
            const todayIso = getTodayIsoInTimezone(nowProvider(), 'Asia/Shanghai')
            repos.obligations.ensureMonthlyInstances(todayIso)
            // Hardening: Keep writeGate CLOSED ('draining') across async proxy reconfiguration
            // so NO old-UI write can ever sneak into the newly opened profile!
            await guard.beginDrain()
            await syncRuntimeFromSettings(repos.portfolio.getSettings())
          } else {
            guard.freezeReadOnly()
          }

          guard.bumpLedgerGeneration()
          if (openRes.health.state === 'healthy') {
            guard.releaseWriteGate()
          } else {
            guard.freezeReadOnly()
          }

          const bootstrap = buildBootstrapState()
          broadcaster.sendDbHealthChanged(bootstrap.dbHealth)
          onSafeLog?.('profile_switched', targetProfile)
          return bootstrap
        } finally {
          if (guard.getWriteGate() === 'draining') {
            if (guard.getDbHealth() === 'healthy') {
              guard.releaseWriteGate()
            } else {
              guard.freezeReadOnly()
            }
          }
          scheduler?.resume()
        }
      })
    }
  )

  register(
    IPC_CHANNELS.APP_RESET_DEMO,
    {
      allowWhenDbUnhealthy: true,
      allowLedgerGenerationChange: true,
      isLifecycleOp: true,
      allowStaleContext: true
    },
    async (_payload, ctx) =>
      runExclusiveDbLifecycle(async () => {
        const startProfile = profileManager.getActiveProfile()
        const startEngine = profileManager.getCurrentEngine()
        scheduler?.pause()
        try {
          await guard.beginDrain()
          ctx.assertStillAuthorized()

          abortActiveQuoteBatches()
          revokeAllCsvSessions()
          materializedSyncRuntime?.onDatabaseContextChanged()
          materializedBrokerLiveHubService?.revokeAllPendingApprovals('demo_reset')
          materializedMcpService?.invalidateTokensOnContextChange?.('profile_switch')
          const todayIso = getTodayIsoInTimezone(nowProvider(), 'Asia/Shanghai')
          const openRes = profileManager.resetDemoProfile({ demoAnchorDate: todayIso, locale: locale() })
          guard.setDbHealth(openRes.health.state)

          const repos = rebuildRepositories()
          if (repos && openRes.health.state === 'healthy') {
            repos.obligations.ensureMonthlyInstances(todayIso)
            // Hardening: Keep writeGate CLOSED ('draining') across async proxy reconfiguration
            await guard.beginDrain()
            await syncRuntimeFromSettings(repos.portfolio.getSettings())
          } else {
            guard.freezeReadOnly()
          }

          guard.bumpLedgerGeneration()
          if (openRes.health.state === 'healthy') {
            guard.releaseWriteGate()
          } else {
            guard.freezeReadOnly()
          }

          const bootstrap = buildBootstrapState()
          broadcaster.sendDbHealthChanged(bootstrap.dbHealth)
          onSafeLog?.('demo_profile_reset', 'ok')
          return bootstrap
        } catch (resetErr) {
          // Hardening: If Demo was active and closed before hitting DB_FILE_LOCKED or rollback,
          // keep guard/repositories synchronized with ProfileManager (and reopen if unlocked rollback).
          const curHealth = profileManager.getCurrentHealth()
          if (curHealth?.state === 'file_locked') {
            guard.setDbHealth('file_locked')
            guard.freezeReadOnly()
            rebuildRepositories()
            broadcaster.sendDbHealthChanged(getDbHealthStatus())
          } else if (startEngine && !startEngine.isOpen()) {
            try {
              const reopened = profileManager.openProfile(startProfile, { locale: locale() })
              guard.setDbHealth(reopened.health.state)
              if (reopened.health.state === 'healthy') {
                guard.releaseWriteGate()
              } else {
                guard.freezeReadOnly()
              }
              rebuildRepositories()
              broadcaster.sendDbHealthChanged(getDbHealthStatus())
            } catch {
              guard.freezeReadOnly()
            }
          }
          throw resetErr
        } finally {
          if (guard.getWriteGate() === 'draining') {
            if (guard.getDbHealth() === 'healthy') {
              guard.releaseWriteGate()
            } else {
              guard.freezeReadOnly()
            }
          }
          scheduler?.resume()
        }
      })
  )

  // -------------------------------------------------------------------------
  // 2. Domain IPC Registrars (Security/Backup, Portfolio/CSV, Obligations/Agent, Quotes/Market)
  // -------------------------------------------------------------------------

  registerSecurityBackupIpcHandlers({
    register,
    guard,
    profileManager,
    storagePaths,
    writeGateBridge,
    requireRepos,
    requireHealthyEngine,
    rebuildRepositories,
    getDbHealthStatus,
    buildBootstrapState,
    syncRuntimeFromSettings,
    runExclusiveDbLifecycle,
    abortActiveQuoteBatches,
    revokeAllCsvSessions,
    assertProxyHealthyForOutbound,
    locale,
    dialogText,
    nowProvider,
    dialogs,
    broadcaster,
    scheduler,
    mcpService: materializedMcpService ?? undefined,
    requireMcpService,
    getMcpServiceIfLoaded: () => materializedMcpService,
    getEmergencyKitService,
    getSyncRuntime: getSyncRuntimeAsync,
    getBackupDrillService,
    readLastBackupDrill,
    getAppUpdaterService: getAppUpdaterServiceAsync,
    openExternalUrl,
    onSafeLog
  })

  const portfolioCrudHandle = registerPortfolioCrudIpcHandlers({
    register,
    guard,
    profileManager,
    requireRepos,
    requireHealthyEngine,
    getDbHealthStatus,
    getLedgerMutationRevision: () => ledgerMutationRevision,
    readCurrentDbLedgerGeneration,
    markLedgerMutated,
    revokeAllCsvSessions,
    assertNotFutureActualDate,
    locale,
    dialogText,
    nowProvider,
    dialogs,
    broadcaster
  })
  clearPortfolioCsvPreviewTokens = portfolioCrudHandle.clearCsvPreviewTokens
  clearPortfolioCsvSessions = portfolioCrudHandle.clearAllCsvSessions

  registerObligationsJournalIpcHandlers({
    register,
    guard,
    requireRepos,
    markLedgerMutated,
    assertNotFutureActualDate,
    evaluateAlertsAndNotify,
    localAgentService,
    ohlcvService,
    assembleAgentCrossAssetAndRiskContext,
    recordPromptScopeBinding,
    locale,
    dialogText,
    nowProvider,
    dialogs,
    onSafeLog
  })

  // Wire opt-in official broker US market data routing into QuoteService (defaults strictly to 'public')
  quoteService.setUsBrokerQuoteIntegration?.({
    getSource: () => {
      try {
        return repositories?.portfolio.getSettings().usMarketDataSource ?? 'public'
      } catch {
        return 'public'
      }
    },
    fetcher: async (provider, symbols) =>
      (await getBrokerLiveHubServiceAsync()).getBrokerLiveQuotes({ provider, symbols })
  })

  let getActiveMarketDataSourcePreference: () => MarketDataSourcePreference = () => 'auto'

  registerQuotesMarketIpcHandlers({
    register,
    guard,
    profileManager,
    getRepositories: () => repositories,
    requireRepos,
    quoteSessionClient,
    quoteService,
    refreshQuotesAndEvaluateAlerts,
    requireIntelService,
    requireOcrService,
    activeQuoteBatchControllers,
    assertProxyHealthyForOutbound,
    invalidateExtraPreviews,
    dialogText,
    nowProvider,
    dialogs,
    realtimeTranslationService,
    locale,
    isTranslationNetworkAllowed: isRealtimeTranslationNetworkAllowed,
    isProxyOutageBlocked: () => proxyOutageBlocked,
    brokerPriceHistoryFetcher: async (input) =>
      (await getBrokerLiveHubServiceAsync()).getPriceHistory(input),
    cacheDir: storagePaths.cacheDir,
    getMarketDataSourcePreference: () => getActiveMarketDataSourcePreference()
  })

  // -------------------------------------------------------------------------
  // 3. Diagnostics & v0.10–v1.3.0 Research, Quant, Short-Term & Execution IPC
  // -------------------------------------------------------------------------

  const diagnosticsService = new DiagnosticsService({
    getEngine: () => profileManager.getCurrentEngine(),
    getRepos: () => repositories,
    getDbHealth: () =>
      profileManager.getCurrentHealth() ?? {
        state: 'engine_unavailable',
        engineKind: 'node:sqlite',
        writeGate: guard.getWriteGate(),
        profile: profileManager.getActiveProfile(),
        ledgerGeneration: 1,
        dbPath: '',
        quarantineDir: null,
        detectedSchemaVersion: null,
        expectedSchemaVersion: CURRENT_SCHEMA_VERSION,
        errorCode: null,
        message: '',
        canRetry: true
      },
    getStoragePaths: () => storagePaths,
    getQuoteService: () => quoteService,
    getAgentService: () => localAgentService,
    getMcpService: () => materializedMcpService ?? null,
    testProxy: (cfg) => quoteSessionClient.testProxy(cfg),
    nowProvider
  })

  const healthCenterService = new HealthCenterService(
    buildHealthCenterDeps({
      getEngine: () => profileManager.getCurrentEngine(),
      getRepos: () => repositories,
      storagePaths,
      getActiveProfile: () => profileManager.getActiveProfile(),
      getDbHealth: () => profileManager.getCurrentHealth(),
      getPendingSyncConflictCount: () => materializedSyncRuntime?.getPendingConflictCount() ?? 0,
      nowProvider
    })
  )

  registerResearchAndExecutionIpcHandlers({
    register,
    guard,
    getRepositories: () => repositories,
    requireRepos,
    requireHealthyEngine,
    getProfile: () => profileManager.getActiveProfile(),
    getLedgerMutationRevision: () => ledgerMutationRevision,
    onInvalidatePreviews: (cb) => {
      previewInvalidationCallbacks.add(cb)
    },
    nowProvider,
    locale,
    dialogText,
    assertProxyHealthyForOutbound,
    markLedgerMutated,
    diagnosticsService,
    ohlcvService,
    decisionWorkbenchService,
    quantService,
    shortTermDataService,
    getAutoExecutionService: () => getProfileExecutionService(profileManager.getActiveProfile()),
    fundamentalsMacroService,
    marketBreadthService,
    getSymbolCatalystService: getSymbolCatalystServiceAsync,
    realtimeTranslationService,
    isTranslationNetworkAllowed: isRealtimeTranslationNetworkAllowed,
    getCustomStrategyStore,
    getBrokerSyncService: getBrokerSyncServiceAsync,
    isDemoSandboxActive: () => profileManager.isDemoSandboxActive(),
    broadcaster,
    dialogs,
    localAgentService,
    onBrokerSyncConfigUpdated: (provider) => {
      materializedBrokerLiveHubService?.revokeAllPendingApprovals(`broker_sync_config_updated_${provider}`)
    },
    onSafeLog
  })

  let materializedRedactedWebhookService: RedactedWebhookService | null =
    providedRedactedWebhookService ?? null
  let pendingRedactedWebhookLoad: Promise<RedactedWebhookService> | null = null
  const getRedactedWebhookServiceAsync = async (): Promise<RedactedWebhookService> => {
    if (materializedRedactedWebhookService) return materializedRedactedWebhookService
    if (!pendingRedactedWebhookLoad) {
      pendingRedactedWebhookLoad = import('../services/agent/redactedWebhookService')
        .then(({ createRedactedWebhookService }) => {
          const svc = createRedactedWebhookService({
            securityDir: storagePaths.securityDir,
            safeStorage: resolvedSafeStorage,
            nowProvider,
            getForbiddenAccountNames: () =>
              repositories
                ? repositories.portfolio
                    .listAccounts({ includeArchived: true })
                    .flatMap((a) =>
                      [a.name, a.institution].filter((s): s is string => Boolean(s && s.trim()))
                    )
                : []
          })
          materializedRedactedWebhookService = svc
          return svc
        })
        .finally(() => {
          pendingRedactedWebhookLoad = null
        })
    }
    return pendingRedactedWebhookLoad
  }

  registerWealthPlannerIpcHandlers({
    register,
    requireRepos,
    storagePaths,
    profileManager,
    markLedgerMutated,
    assertNotFutureActualDate,
    dialogText
  })

  registerDiagnosticsIpcHandlers({
    register,
    healthCenterService
  })

  registerAgentAndMcpIpcHandlers({
    register,
    storagePaths,
    getRepositories: () => repositories,
    requireRepos,
    requireHealthyEngine,
    getProfile: () => profileManager.getActiveProfile(),
    markLedgerMutated,
    assertNotFutureActualDate,
    localAgentService,
    getRedactedWebhookService: getRedactedWebhookServiceAsync,
    realtimeTranslationService,
    nowProvider,
    onSafeLog
  })

  // Round 7: Safe Maintenance Repo IPC Handlers (6 channels, ZERO edits to portfolioRepo.ts!)
  const createMaintenanceRepo = (): PortfolioMaintenanceRepository =>
    new PortfolioMaintenanceRepository(requireHealthyEngine(), {
      writeGate: writeGateBridge,
      nowProvider,
      backupDir: getProfileAutoBackupDir(storagePaths, profileManager.getActiveProfile()),
      profile: profileManager.getActiveProfile(),
      onMutated: () => {
        repositories?.portfolio.invalidateReadCache()
        markLedgerMutated()
      }
    })

  register(IPC_CHANNELS.PORTFOLIO_EDIT_HOLDING, { mutatesDb: true }, (payload) => {
    const parsed = editHoldingPositionSchema.parse(payload)
    return createMaintenanceRepo().editHoldingPosition(parsed)
  })

  register(IPC_CHANNELS.PORTFOLIO_DELETE_HOLDING, { mutatesDb: true }, (payload) => {
    const parsed = deleteHoldingPositionSchema.parse(payload)
    return createMaintenanceRepo().deleteHoldingPosition(parsed)
  })

  register(IPC_CHANNELS.PORTFOLIO_CLEAR_ALL_HISTORY, { mutatesDb: true }, (payload) => {
    const parsed = clearAllLedgerHistorySchema.parse(payload)
    return createMaintenanceRepo().clearAllLedgerHistory(parsed)
  })

  register(IPC_CHANNELS.PORTFOLIO_DELETE_ACCOUNT_HARD, { mutatesDb: true }, (payload) => {
    const parsed = deleteAccountCascadeSchema.parse(payload)
    return createMaintenanceRepo().deleteAccountCascade(parsed)
  })

  register(IPC_CHANNELS.QUOTES_SET_MANUAL_PRICE, { mutatesDb: true }, (payload) => {
    const parsed = saveManualQuoteOverrideSchema.parse(payload)
    return createMaintenanceRepo().saveManualQuoteOverride(parsed)
  })

  registerBrokerLiveIpcHandlers({
    register,
    getBrokerLiveHubService: getBrokerLiveHubServiceAsync,
    isDemoSandboxActive: () => profileManager.isDemoSandboxActive(),
    onSafeLog
  })

  registerMobileSyncIpcHandlers({
    register,
    guard,
    profileManager,
    writeGateBridge,
    requireHealthyEngine,
    getSyncRuntime: getSyncRuntimeAsync,
    markLedgerMutated,
    assertProxyHealthyForOutbound,
    dialogText,
    nowProvider,
    onSafeLog
  })

  // -------------------------------------------------------------------------
  // 4. Window & OS Shell
  // -------------------------------------------------------------------------

  register(
    IPC_CHANNELS.WINDOW_MINIMIZE,
    { allowWhileLocked: true, allowWhenDbUnhealthy: true, sensitive: false, allowStaleContext: true },
    () => {
      windowControls.minimize()
    }
  )

  register(
    IPC_CHANNELS.WINDOW_TOGGLE_MAXIMIZE,
    { allowWhileLocked: true, allowWhenDbUnhealthy: true, sensitive: false, allowStaleContext: true },
    () => ({ maximized: windowControls.toggleMaximize() })
  )

  register(
    IPC_CHANNELS.WINDOW_CLOSE,
    { allowWhileLocked: true, allowWhenDbUnhealthy: true, sensitive: false, allowStaleContext: true },
    () => {
      windowControls.close()
    }
  )

  register(
    IPC_CHANNELS.WINDOW_IS_MAXIMIZED,
    { allowWhileLocked: true, allowWhenDbUnhealthy: true, sensitive: false, allowStaleContext: true },
    () => ({ maximized: windowControls.isMaximized() })
  )

  // Invariant: Scope Explorer shortcuts strictly by requested role AND active profile!
  register(
    IPC_CHANNELS.WINDOW_OPEN_PATH,
    { allowWhenDbUnhealthy: true, sensitive: false },
    async (payload) => {
      const parsed = openPathInExplorerSchema.parse(payload)
      const activeProfile = profileManager.getActiveProfile()
      const targetDir = resolveExplorerTargetPath(parsed.target, storagePaths, activeProfile)
      if (
        !isAllowedExplorerPath(targetDir, storagePaths, {
          role: parsed.target,
          activeProfile
        })
      ) {
        throw new GuardIpcError(
          'VALIDATION_ERROR',
          'Target path is outside allowed role/profile Gildstep directories'
        )
      }
      fs.mkdirSync(targetDir, { recursive: true })
      const openErr = await openPathInOsExplorer(targetDir)
      if (openErr && openErr.length > 0) {
        throw new GuardIpcError('IO_ERROR', `Failed to open path in Explorer: ${openErr}`)
      }
    }
  )

  // -------------------------------------------------------------------------
  // 4b. Wave A/B/C Symbol Search, Market Calendar .ics, Adaptive Poll & Tray Summary
  // -------------------------------------------------------------------------

  register(GILDSTEP_MARKET_CHANNELS.QUOTES_SEARCH_SYMBOLS, { allowStaleContext: true }, async (payload) => {
    const body = (payload && typeof payload === 'object' ? payload : {}) as {
      query?: unknown
      allowOnline?: unknown
      limit?: unknown
      locale?: unknown
    }
    const query = typeof body.query === 'string' ? body.query.slice(0, 80) : ''
    const allowOnline = Boolean(body.allowOnline) && !proxyOutageBlocked
    const limit = typeof body.limit === 'number' && Number.isFinite(body.limit) ? body.limit : 16
    const reqLocale: 'zh-CN' | 'en' =
      body.locale === 'en' ? 'en' : body.locale === 'zh-CN' ? 'zh-CN' : locale()
    const localAssets = repositories ? repositories.portfolio.listAssets({ includeArchived: false }) : []
    return searchSymbolsUnified({
      query,
      localAssets,
      allowOnline,
      limit,
      locale: reqLocale
    })
  })

  register(GILDSTEP_MARKET_CHANNELS.QUOTES_SET_ADAPTIVE_POLL, { allowStaleContext: true }, (payload) => {
    const body = (payload && typeof payload === 'object' ? payload : {}) as {
      intervalSec?: unknown
    }
    const raw = typeof body.intervalSec === 'number' && Number.isFinite(body.intervalSec) ? body.intervalSec : 30
    const normalized = Math.max(15, Math.min(3600, Math.floor(raw)))
    scheduler?.updateQuoteIntervalSeconds?.(normalized)
    return { intervalSec: normalized }
  })

  register(
    GILDSTEP_MARKET_CHANNELS.MARKET_FETCH_QDII_QUOTA_BOARD,
    { allowStaleContext: true },
    async (payload) => {
      const body = (payload && typeof payload === 'object' ? payload : {}) as {
        fundCodes?: unknown
      }
      const fundCodes = Array.isArray(body.fundCodes)
        ? body.fundCodes
            .filter((c): c is string => typeof c === 'string' && c.trim().length > 0)
            .slice(0, 60)
        : undefined
      const heldCodes = (() => {
        try {
          return repositories
            ? repositories.portfolio
                .listAssets({ includeArchived: false })
                .map((a) => a.symbol.trim().toUpperCase())
            : []
        } catch {
          return []
        }
      })()
      const { fetchQdiiQuotaBoard } = await import('../services/quotes/wavecPublicMarketService')
      if (proxyOutageBlocked) {
        return fetchQdiiQuotaBoard({
          priorityFundCodes: heldCodes,
          fundCodes,
          nowProvider
        })
      }
      const intelClient =
        typeof quoteSessionClient.createIntelPolicyClient === 'function'
          ? quoteSessionClient.createIntelPolicyClient()
          : quoteSessionClient
      return fetchQdiiQuotaBoard({
        intelSessionClient: intelClient,
        priorityFundCodes: heldCodes,
        fundCodes,
        nowProvider
      })
    }
  )

  register(GILDSTEP_MARKET_CHANNELS.MARKET_EXPORT_CALENDAR_ICS, {}, async (payload) => {
    const body = (payload && typeof payload === 'object' ? payload : {}) as {
      filename?: unknown
      icsContent?: unknown
    }
    const icsContent = typeof body.icsContent === 'string' ? body.icsContent : ''
    if (!icsContent.includes('BEGIN:VCALENDAR')) {
      throw new GuardIpcError('VALIDATION_ERROR', 'Invalid RFC 5545 calendar content')
    }
    const defaultName =
      typeof body.filename === 'string' && /^[a-zA-Z0-9._-]+\.ics$/.test(body.filename)
        ? body.filename
        : 'gildstep-market-calendar.ics'
    const saveRes = await dialogs.showSaveDialog({
      title: dialogText('saveCalendar'),
      defaultPath: defaultName,
      filters: [{ name: dialogText('calendarFile'), extensions: ['ics'] }]
    })
    if (saveRes.canceled || !saveRes.filePath) {
      return { savedPath: null }
    }
    writeTextFileAtomically(saveRes.filePath, icsContent)
    return { savedPath: saveRes.filePath }
  })

  register(GILDSTEP_MARKET_CHANNELS.WINDOW_UPDATE_TRAY_SUMMARY, { allowStaleContext: true }, (payload) => {
    const body = (payload && typeof payload === 'object' ? payload : {}) as {
      totalText?: unknown
      todayPnlText?: unknown
      qdiiEstimateText?: unknown
      qdiiSessionLabel?: unknown
      privacyBlur?: unknown
    }
    onUpdateTraySummary?.({
      totalText: typeof body.totalText === 'string' ? body.totalText : '',
      todayPnlText: typeof body.todayPnlText === 'string' ? body.todayPnlText : '',
      qdiiEstimateText: typeof body.qdiiEstimateText === 'string' ? body.qdiiEstimateText : null,
      qdiiSessionLabel: typeof body.qdiiSessionLabel === 'string' ? body.qdiiSessionLabel : null,
      privacyBlur: Boolean(body.privacyBlur) || guard.isPrivacyBlurred()
    })
    return { updated: true }
  })

  register(GILDSTEP_MARKET_CHANNELS.INTEL_TRANSLATE_ITEMS, { allowStaleContext: true }, async (payload) => {
    const parsed = translateIntelItemsSchema.parse(payload)
    const enabled = repositories?.portfolio.getSettings().realtimeTranslationEnabled ?? true
    return realtimeTranslationService.translateItems(
      parsed.items.map((item) => ({
        id: item.id,
        title: item.title,
        summary: item.summary ?? null
      })),
      parsed.targetLocale,
      {
        enabled,
        allowNetwork: isRealtimeTranslationNetworkAllowed()
      }
    )
  })

  register(
    GILDSTEP_MARKET_CHANNELS.BROKER_LIVE_SET_READ_ONLY_LOCK,
    { allowWhenDbUnhealthy: true },
    async (payload) => {
      if (profileManager.isDemoSandboxActive()) {
        throw new GuardIpcError(
          'DEMO_MODE_BROKER_BLOCKED',
          'Broker live connections and lock controls are disabled while in Demo Sandbox Mode.'
        )
      }
      const parsed = updateBrokerReadOnlyLockSchema.parse(payload)
      if (typeof parsed.acknowledgePendingCheckId === 'string' && parsed.acknowledgePendingCheckId.trim()) {
        if (guard.isPrivacyBlurred()) {
          throw new GuardIpcError(
            'VALIDATION_ERROR',
            'Disable Privacy Mode before acknowledging pending broker order checks.'
          )
        }
      }
      const updated = (await getBrokerLiveHubServiceAsync()).setReadOnlyLock(parsed)
      if (repositories) {
        try {
          repositories.portfolio.updateSettings({ brokerReadOnlyLock: updated.readOnlyLock })
        } catch {
          // Non-fatal if DB read-only
        }
      }
      onSafeLog?.('broker_live_read_only_lock', updated.readOnlyLock ? 'locked' : 'unlocked')
      return updated
    }
  )

  register(
    GILDSTEP_MARKET_CHANNELS.BROKER_LIVE_GET_PRICE_HISTORY,
    {},
    async (payload) => {
      if (profileManager.isDemoSandboxActive()) {
        throw new GuardIpcError(
          'DEMO_MODE_BROKER_BLOCKED',
          'Broker live price history is disabled while in Demo Sandbox Mode.'
        )
      }
      const parsed = getBrokerPriceHistorySchema.parse(payload)
      return (await getBrokerLiveHubServiceAsync()).getPriceHistory(parsed)
    }
  )

  const round5Runtime = registerRound5IpcHandlers({
    register,
    getEngine: () => profileManager.getCurrentEngine(),
    getRepositories: () => repositories,
    writeGateBridge,
    guard,
    safeStorage: deps.safeStorage,
    openExternalUrl: deps.openExternalUrl,
    isNetworkAllowed: () => !proxyOutageBlocked,
    nowProvider
  })

  // Register v1.4.0 Deep Analytics, Direct API Key, Weekly Patrol Brief, NL Quick Entry, Demo Sandbox, CSV Templates, Strategy Tags & S3/Cloud Sync
  const v14Handle = registerV14IpcHandlers({
    register,
    storagePaths,
    guard,
    profileManager,
    requireRepos,
    getRepositories: () => repositories,
    rebuildRepositories,
    getLocalAgentService: () => localAgentService,
    getSyncRuntime: getSyncRuntimeAsync,
    getSyncRuntimeIfLoaded: () => materializedSyncRuntime,
    quoteSessionClient,
    getUpcomingEarnings: () =>
      round5Runtime
        .getCachedUsTop50Earnings()
        .map((e) => ({
          symbol: e.symbol,
          reportDate: e.earningsDate,
          companyName: e.companyName ?? undefined
        }))
        .filter((e) => Boolean(e.reportDate)),
    getLocale: locale,
    markLedgerMutated,
    revokeAllCsvSessions,
    abortActiveTasks: () => abortActiveQuoteBatches(),
    runExclusiveDbLifecycle,
    getDbHealthStatus,
    broadcaster,
    assertProxyHealthyForOutbound,
    isNetworkAllowed: () => !proxyOutageBlocked,
    nowProvider,
    onSafeLog
  })

  getActiveMarketDataSourcePreference = () => round5Runtime.getMarketDataSourcePreference()
  quoteService.setMarketDataSourcePreferenceProvider?.(getActiveMarketDataSourcePreference)
  ohlcvService.setMarketDataSourcePreferenceProvider?.(getActiveMarketDataSourcePreference)

  const agentUndoJournal =
    providedAgentUndoJournal ??
    new AgentUndoJournal({
      storagePaths,
      getActiveProfile: () => profileManager.getActiveProfile(),
      getCurrentEngine: () => profileManager.getCurrentEngine(),
      getCurrentDbHealth: () => guard.getDbHealth(),
      writeGate: writeGateBridge,
      isPrivacyBlurred: () => guard.isPrivacyBlurred(),
      nowProvider,
      onRestored: async ({ profile, engine, health, entry }) => {
        revokeAllCsvSessions()
        profileManager.adoptRestoredEngine(profile, engine, health)
        guard.setDbHealth('healthy')
        rebuildRepositories()
        const nextGen = guard.bumpLedgerGeneration()
        markLedgerMutated()
        broadcaster.sendDbHealthChanged(getDbHealthStatus())
        uiControlBridge.notifyLedgerMutated({
          reason: `undo:${entry.toolName}`,
          source: 'undo',
          ledgerGeneration: nextGen,
          undoEntryId: entry.entryId
        })
        const nextUndoable = agentUndoJournal.getLatestUndoableEntry(profile)
        uiControlBridge.completeTask({
          lastUndoEntryId: nextUndoable?.entryId ?? null,
          lastUndoSummaryZh: nextUndoable?.summaryZh ?? null,
          lastUndoSummaryEn: nextUndoable?.summaryEn ?? null
        })
        return { ledgerGeneration: nextGen }
      }
    })

  registerAgentRuntimeIpcHandlers({
    register,
    guard,
    requireRepos,
    getEngine: () => profileManager.getCurrentEngine(),
    ohlcvService,
    runtimeTelemetryHub,
    agentUndoJournal,
    uiControlBridge,
    markLedgerMutated,
    runExclusiveDbLifecycle,
    getUpcomingEarnings: () => round5Runtime.getCachedUsTop50Earnings(),
    nowProvider,
    onSafeLog
  })

  const undoAgentActionForMcp = async (input?: {
    entryId?: string
  }): Promise<AgentUndoActionResult> =>
    runExclusiveDbLifecycle(async () => {
      const res = await agentUndoJournal.undoAction(input?.entryId)
      try {
        if (repositories && guard.getDbHealth() === 'healthy' && guard.getWriteGate() === 'open') {
          const todayIso = getTodayIsoInTimezone(nowProvider(), 'Asia/Shanghai')
          repositories.obligations.ensureMonthlyInstances(todayIso)
        }
      } catch {
        // Best-effort monthly instance refresh after WriteGate reopens
      }
      onSafeLog?.('mcp_agent_undo_action_restored', res.entry.toolName)
      return res
    })

  const restoreVerifiedBackupForMcp = async (input: {
    backupPath: string
    reason?: string
  }): Promise<Record<string, unknown>> =>
    runExclusiveDbLifecycle(async () => {
      const activeProfile = profileManager.getActiveProfile()
      const currentEngine = profileManager.getCurrentEngine()
      const currentDbHealth = guard.getDbHealth()
      let nextGen = guard.getLedgerGeneration()
      await restoreFromBackupAtomically({
        sourcePath: input.backupPath,
        paths: storagePaths,
        profile: activeProfile,
        writeGate: writeGateBridge,
        currentEngine,
        currentDbHealth,
        onBeforeReleaseWriteGate: ({ engine, health }) => {
          revokeAllCsvSessions()
          profileManager.adoptRestoredEngine(activeProfile, engine, health)
          guard.setDbHealth('healthy')
          rebuildRepositories()
          nextGen = guard.bumpLedgerGeneration()
          markLedgerMutated()
          broadcaster.sendDbHealthChanged(getDbHealthStatus())
          uiControlBridge.notifyLedgerMutated({
            reason: 'mcp_restore_verified_backup',
            source: 'mcp',
            ledgerGeneration: nextGen
          })
        }
      })
      if (repositories && guard.getDbHealth() === 'healthy' && guard.getWriteGate() === 'open') {
        const todayIso = getTodayIsoInTimezone(nowProvider(), 'Asia/Shanghai')
        repositories.obligations.ensureMonthlyInstances(todayIso)
      }
      return {
        restored: true,
        profile: activeProfile,
        ledgerGeneration: nextGen
      }
    })

  const resetDemoProfileForMcp = async (): Promise<Record<string, unknown>> =>
    runExclusiveDbLifecycle(async () => {
      const todayIso = getTodayIsoInTimezone(nowProvider(), 'Asia/Shanghai')
      const openRes = profileManager.resetDemoProfile({
        demoAnchorDate: todayIso,
        locale: locale()
      })
      agentUndoJournal.clearProfile('demo')
      guard.setDbHealth(openRes.health.state)
      rebuildRepositories()
      const nextGen = guard.bumpLedgerGeneration()
      if (openRes.health.state === 'healthy') {
        guard.releaseWriteGate()
      } else {
        guard.freezeReadOnly()
      }
      markLedgerMutated()
      broadcaster.sendDbHealthChanged(getDbHealthStatus())
      return {
        reset: true,
        ledgerGeneration: nextGen
      }
    })

  return {
    channels: registeredChannels,
    getRepositories: () => repositories,
    rebuildRepositories,
    getLocalAgentService: () => localAgentService,
    getOhlcvService: () => ohlcvService,
    getDiagnosticsService: () => diagnosticsService,
    getHealthCenterService: () => healthCenterService,
    getSyncRuntime: () => materializedSyncRuntime,
    getSyncRuntimeAsync,
    getDecisionWorkbenchService: () => decisionWorkbenchService,
    getQuantService: () => quantService,
    getShortTermDataService: () => shortTermDataService,
    getAutoExecutionService: () => getProfileExecutionService(profileManager.getActiveProfile()),
    getAppUpdaterService: () => materializedAppUpdaterService,
    getFundamentalsMacroService: () => fundamentalsMacroService,
    getMarketBreadthService: () => marketBreadthService,
    getSymbolCatalystService: () => materializedSymbolCatalystService,
    getCustomStrategyStore: () => materializedCustomStrategyStore,
    getBrokerSyncService: () => materializedBrokerSyncService,
    getBrokerLiveHubService: () => materializedBrokerLiveHubService,
    getRedactedWebhookService: () => materializedRedactedWebhookService,
    getRuntimeTelemetryHub: () => runtimeTelemetryHub,
    getAgentUndoJournal: () => agentUndoJournal,
    getUiControlBridge: () => uiControlBridge,
    getRound5Runtime: () => round5Runtime,
    runDueWeeklyPatrol: async (nowIso: string) => {
      if (profileManager.isDemoSandboxActive() || guard.isLocked()) return
      const svc = await v14Handle.getWeeklyBriefService()
      const atDate = new Date(nowIso)
      if (!Number.isNaN(atDate.getTime()) && svc.isPatrolDue(atDate)) {
        svc.runPatrolNow({ locale: locale(), emitToSync: true })
        onSafeLog?.('weekly_patrol_auto_ran', nowIso.slice(0, 10))
      }
    },
    trimIdleMemory: () => {
      try {
        repositories?.portfolio.invalidateReadCache()
      } catch {
        // ignore
      }
      try {
        ;(marketCacheDb as { shrinkMemoryIfOpen?: () => void }).shrinkMemoryIfOpen?.()
      } catch {
        // ignore
      }
      try {
        ;(materializedSymbolCatalystService as { trimIdleCaches?: () => void } | null)?.trimIdleCaches?.()
      } catch {
        // ignore
      }
    },
    markLedgerMutated,
    createMaintenanceRepo,
    restoreVerifiedBackupForMcp,
    undoAgentActionForMcp,
    resetDemoProfileForMcp,
    refreshQuotesAndEvaluateAlerts,
    evaluateAlertsAndNotify,
    markProxyOutageBlocked: (reason?: string) => {
      proxyOutageBlocked = true
      proxyConfigStore?.markOutageBlocked(true)
      materializedOcrService?.setProxyOutageBlocked(true)
      materializedSyncRuntime?.setProxyOutageBlocked(true)
      if (reason) {
        onSafeLog?.('proxy_outage_latched', reason)
      }
    },
    dispose: () => {
      abortActiveQuoteBatches()
      revokeAllCsvSessions()
      materializedSymbolCatalystService?.abortAllInFlight()
      materializedBrokerSyncService?.abortAllInFlight()
      materializedBrokerSyncService?.invalidatePreviews()
      materializedBrokerLiveHubService?.dispose()
      void materializedSyncRuntime?.dispose()
      previewInvalidationCallbacks.clear()
      materializedAppUpdaterService?.cancelDownload()
      materializedMcpService?.revokeAllInFlight('ipc_disposed')
      try {
        ownedMarketCacheDb?.close()
      } catch {
        // Ignore market cache close error on shutdown
      }
      for (const svc of executionServicesByProfile.values()) {
        try {
          svc.close()
        } catch {
          // Ignore paper trading DB close error on shutdown
        }
      }
      executionServicesByProfile.clear()
      unsubLock()
      unsubPrivacy()
      unsubAgentStream()
      unsubSchwabCallback?.()
      unsubBrokerTradeApproval?.()
      unsubBrokerIbkrReplies?.()
      unsubRuntimeTelemetry()
      unsubUiCommands()
      unsubTakeoverState()
      unsubLedgerMutated()
      if (typeof ipcMain.removeHandler === 'function') {
        for (const channel of registeredChannels) {
          ipcMain.removeHandler(channel)
        }
      }
    }
  }
}
