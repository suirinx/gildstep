import { APP_VERSION } from '../../appVersion'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { getAppLocale, tShared, type AppLocale } from '../../../shared/i18n/core'
import type {
  AgentPrivacyMode,
  AgentProviderId,
  AgentUndoActionResult,
  AutoExecutionStateSnapshot,
  AutoOrderRuleRecord,
  BeginnerEarningsScheduleSample,
  BrokerLiveConfigSnapshot,
  BrokerLiveProviderId,
  BrokerLiveQuote,
  BrokerLiveSnapshot,
  BrokerLiveWorkingOrder,
  BrokerOptionChainSnapshot,
  BrokerOrderIntentInput,
  BrokerOrderWhatIfPreview,
  BrokerTradeSource,
  ChipDistributionResult,
  DataCapabilityOverview,
  EditLedgerActivityInput,
  EditLedgerActivityResult,
  EtfRotationRequest,
  EtfRotationResult,
  ExecutionOrderRecord,
  GetBrokerLiveQuotesInput,
  GetBrokerLiveSnapshotInput,
  GetBrokerOptionChainInput,
  HealthCenterSummary,
  InstrumentDossierData,
  InstrumentDossierRequest,
  LedgerEventWithEntries,
  LinkTransferPairsInput,
  LinkTransferPairsResult,
  ListLedgerActivitiesInput,
  ListLedgerActivitiesResult,
  Market,
  MarketCacheStatus,
  MarketDataSourcePreference,
  MarketRegimeSnapshot,
  McpAccessMode,
  McpActionAuditRecord,
  McpApprovalStatus,
  McpDomainPermissions,
  McpPendingApprovalRecord,
  McpSettingsRecord,
  McpStatusSnapshot,
  OhlcvAdjustmentMode,
  OhlcvWithIndicatorsResult,
  PlaceExecutionOrderInput,
  PortfolioXrayResult,
  PreTradeImpactRequest,
  PreTradeImpactResult,
  QuantScreenerRequest,
  QuantScreenerResult,
  RequestLiveTradeApprovalResult,
  ResearchSessionDetail,
  ResearchSessionRecord,
  ReverseLedgerActivityInput,
  ScanUnmatchedTransfersResult,
  ShortTermSentimentSnapshot,
  SipPlanRecord,
  StrategyLensId,
  SystemDoctorReport,
  TradingBehaviorReviewRequest,
  TradingBehaviorReviewResult,
  UpdateMcpSettingsInput,
  UpsertAutoOrderRuleInput,
  UpsertSipPlanInput,
  UpsertWealthGoalInput,
  ViewScope,
  WealthGoalProgress,
  WealthGoalRecord
} from '../../../shared/types/domain'
import { DEFAULT_MCP_DOMAIN_PERMISSIONS, MCP_ACCESS_MODES } from '../../../shared/types/domain'
import type {
  BuildAgentContextPackInput,
  BuildAgentContextPackResult,
  GetOhlcvIndicatorsInput,
  ListMcpActionAuditInput,
  McpGetStatusResponse,
  McpRotateTokenResult,
  ResolveMcpApprovalInput,
  SyncSymbolOhlcvInput,
  SyncSymbolOhlcvResult
} from '../../../shared/types/ipc'
import type { PortfolioRepository } from '../../db/repositories/portfolioRepo'
import type { PortfolioMaintenanceRepository } from '../../db/repositories/portfolioMaintenanceRepo'
import type { ObligationsRepository } from '../../db/repositories/obligationsRepo'
import type { ReconciliationRepository } from '../../db/repositories/reconciliationRepo'
import type { SettingsAlertsRepository } from '../../db/repositories/settingsAlertsRepo'
import type { SqliteEngine } from '../../db/engine'
import { buildAgentContextPackFromRepos } from '../../db/repositories/agentContextBuilder'
import type { SecurityGuard } from '../../security/guard'
import type { AgentUndoJournal } from '../agent/agentUndoJournal'
import type { RuntimeTelemetryHub } from '../agent/runtimeTelemetryHub'
import type { UiControlBridge } from '../agent/uiControlBridge'
import type { FundamentalsMacroService } from '../fundamentals/fundamentalsMacroService'
import type { SymbolCatalystService } from '../intel/symbolCatalystService'

import {
  MCP_ACTION_AUDIT_FILE_NAME,
  MCP_ALLOWED_EMOTION_TAGS,
  MCP_ALLOWED_STRATEGY_TAGS,
  MCP_BROKER_TRADE_TOOLS,
  MCP_DEFAULT_APPROVAL_TIMEOUT_MS,
  MCP_DEFAULT_HTTP_PORT,
  MCP_DESTRUCTIVE_TOOLS,
  MCP_HTTP_RATE_LIMIT_PER_MINUTE,
  MCP_OFFLINE_BOUNDARY_NOTE,
  MCP_PRE_WRITE_BACKUP_THROTTLE_MS,
  MCP_READ_ONLY_TOOLS,
  MCP_RESOURCES,
  MCP_SUPPORTED_TOOLS,
  MCP_TOOL_METADATA,
  MCP_V2_READ_TOOLS,
  MCP_V2_WRITE_TOOLS,
  MCP_WRITE_TOOLS,
  getMcpToolCategory,
  getMcpToolDomain,
  isMcpSupportedTool,
  type McpBrokerTradeToolName,
  type McpDestructiveToolName,
  type McpReadOnlyToolName,
  type McpResourceDescriptor,
  type McpToolCategory,
  type McpToolName,
  type McpV2ReadToolName,
  type McpV2WriteToolName,
  type McpWriteToolName
} from './mcpToolMetadata'
import { McpApprovalManager } from './mcpApprovalManager'
import {
  McpPolicyError,
  appendMcpActionAuditRecord,
  extractBackupPath,
  findForbiddenRawArgKey,
  findForbiddenSecretKey,
  readMcpActionAuditRecords,
  stripMonetaryAndAccountFields
} from './mcpPrivacyHelpers'
import { executeMcpReadTool } from './mcpReadToolHandlers'
import {
  executeMcpBrokerTradeIntent,
  executeMcpDestructiveTool,
  executeMcpWriteTool,
  findForbiddenBrokerPolicyParam,
  preValidateMcpWriteTool,
  prepareMcpDestructivePlan
} from './mcpWriteToolHandlers'
import {
  executeMcpV2ReadTool,
  executeMcpV2WriteTool,
  isMcpV2ReadTool,
  isMcpV2WriteTool,
  listMcpResources,
  preValidateMcpV2WriteTool,
  readMcpResource
} from './mcpV2ToolHandlers'

export {
  MCP_ACTION_AUDIT_FILE_NAME,
  MCP_ALLOWED_EMOTION_TAGS,
  MCP_ALLOWED_STRATEGY_TAGS,
  MCP_BROKER_TRADE_TOOLS,
  MCP_DEFAULT_APPROVAL_TIMEOUT_MS,
  MCP_DEFAULT_HTTP_PORT,
  MCP_DESTRUCTIVE_TOOLS,
  MCP_HTTP_RATE_LIMIT_PER_MINUTE,
  MCP_OFFLINE_BOUNDARY_NOTE,
  MCP_PRE_WRITE_BACKUP_THROTTLE_MS,
  MCP_READ_ONLY_TOOLS,
  MCP_RESOURCES,
  MCP_SUPPORTED_TOOLS,
  MCP_TOOL_METADATA,
  MCP_V2_READ_TOOLS,
  MCP_V2_WRITE_TOOLS,
  MCP_WRITE_TOOLS,
  McpApprovalManager,
  getMcpToolCategory,
  getMcpToolDomain,
  stripMonetaryAndAccountFields,
  type McpBrokerTradeToolName,
  type McpDestructiveToolName,
  type McpReadOnlyToolName,
  type McpResourceDescriptor,
  type McpToolCategory,
  type McpToolName,
  type McpV2ReadToolName,
  type McpV2WriteToolName,
  type McpWriteToolName
}

export interface DossierRepoReadLike {
  getInstrumentDossier(input: InstrumentDossierRequest, locale?: AppLocale): InstrumentDossierData
}

export interface OhlcvServiceReadLike {
  getOhlcvWithIndicators(input: GetOhlcvIndicatorsInput): OhlcvWithIndicatorsResult
  getMarketRegimeSnapshot(
    locale?: AppLocale,
    fallbackBenchmarkPoints?: ReadonlyMap<string, Array<{ date: string; valueScaled: number }>>
  ): MarketRegimeSnapshot
  getStatus?: () => MarketCacheStatus
  syncSymbolOhlcv?: (input: SyncSymbolOhlcvInput) => Promise<SyncSymbolOhlcvResult>
}

export interface DiagnosticsServiceReadLike {
  getDataCapabilityOverview(locale?: AppLocale): DataCapabilityOverview
  runSystemDoctor?: (options?: {
    includeNetworkProbes?: boolean
    locale?: AppLocale
  }) => Promise<SystemDoctorReport>
}

export interface HealthCenterServiceReadLike {
  getHealthCenter(): HealthCenterSummary
}

export interface DecisionWorkbenchServiceReadLike {
  simulatePreTradeImpact(
    repos: McpReposAccess,
    input: PreTradeImpactRequest,
    locale?: AppLocale
  ): PreTradeImpactResult
  getTradingBehaviorReview(
    repos: McpReposAccess,
    input?: TradingBehaviorReviewRequest,
    locale?: AppLocale
  ): TradingBehaviorReviewResult
}

export interface QuantServiceReadLike {
  screenUniverse(
    repos: McpReposAccess,
    input?: QuantScreenerRequest,
    locale?: AppLocale
  ): QuantScreenerResult
  computeEtfRotation(
    repos: McpReposAccess,
    input?: EtfRotationRequest,
    locale?: AppLocale
  ): EtfRotationResult
}

export interface ShortTermDataServiceReadLike {
  getChipDistribution(input: {
    symbol: string
    market: Market
    adjMode?: OhlcvAdjustmentMode
    bucketCount?: number
  }): ChipDistributionResult
  getCachedSentiment(): ShortTermSentimentSnapshot | null
  refreshSentiment?: (
    input?: { tradeDate?: string },
    locale?: AppLocale
  ) => Promise<ShortTermSentimentSnapshot>
}

export type FundamentalsMacroServiceReadLike = Pick<
  FundamentalsMacroService,
  'getFundamentalsSnapshot' | 'getCachedFundamentals'
> &
  Partial<
    Pick<FundamentalsMacroService, 'getMacroRiskIndicators' | 'getCachedMacroRiskIndicators'>
  >

export type SymbolCatalystServiceReadLike = Pick<
  SymbolCatalystService,
  'getSymbolCatalysts' | 'getCachedCatalysts'
> &
  Partial<Pick<SymbolCatalystService, 'getMarketNewsflash' | 'getCachedMarketNewsflash'>>

export interface AutoExecutionServiceLike {
  getState?(locale?: AppLocale): AutoExecutionStateSnapshot
  upsertRule(input: UpsertAutoOrderRuleInput): AutoOrderRuleRecord
  deleteRule(id: string): { deleted: boolean }
  placeOrder(input: PlaceExecutionOrderInput): Promise<ExecutionOrderRecord> | ExecutionOrderRecord
  confirmOrder(input: {
    orderId: string
    approve: boolean
    note?: string
  }): Promise<ExecutionOrderRecord> | ExecutionOrderRecord
  cancelOrder(orderId: string): ExecutionOrderRecord
  resetPaperAccount?(
    input?: { initialCashMinor?: number },
    locale?: AppLocale
  ): AutoExecutionStateSnapshot
}

export interface ResearchSessionsRepoLike {
  listSessions(filter?: { symbol?: string; market?: Market; limit?: number }): ResearchSessionRecord[]
  getSession(sessionId: string): ResearchSessionDetail | null
  createSession?(input: {
    symbol: string
    market: Market
    title?: string
    strategyLens?: StrategyLensId
    privacyMode: AgentPrivacyMode
  }): ResearchSessionRecord
  appendTurn(input: {
    sessionId?: string | null
    symbol: string
    market: Market
    strategyLens?: StrategyLensId
    privacyMode: AgentPrivacyMode
    question: string
    answerText: string | null
    promptHash?: string | null
    provider: AgentProviderId | 'copy_only'
    warnings?: string[]
  }): ResearchSessionDetail
  deleteSession(sessionId: string): { deleted: boolean }
}

export type McpBackupCallbackResult =
  | string
  | {
      backupPath?: string | null
      fullPath?: string | null
      filePath?: string | null
      fileName?: string | null
      sizeBytes?: number
      createdAt?: string
      category?: string
    }
  | null
  | void

export interface WealthPlannerRepoLike {
  listGoals(opts?: { includeArchived?: boolean; asOfDate?: string }): WealthGoalProgress[]
  upsertGoal(input: UpsertWealthGoalInput): WealthGoalRecord
  deleteGoal(id: string): { deleted: boolean }
  listSipPlans(opts?: { activeOnly?: boolean }): SipPlanRecord[]
  upsertSipPlan(input: UpsertSipPlanInput): SipPlanRecord
  deleteSipPlan(id: string): { deleted: boolean }
  getPortfolioXray(opts?: {
    scope?: ViewScope
    groupScopeKey?: string
    asOfDate?: string
  }): PortfolioXrayResult
  scanUnmatchedTransfers?: (opts?: { maxDayGap?: number }) => ScanUnmatchedTransfersResult
  listLedgerActivities?: (input?: ListLedgerActivitiesInput) => ListLedgerActivitiesResult
  editLedgerActivity?: (input: EditLedgerActivityInput) => EditLedgerActivityResult
  reverseLedgerActivity?: (input: ReverseLedgerActivityInput) => LedgerEventWithEntries
  linkTransferPairs?: (input: LinkTransferPairsInput) => LinkTransferPairsResult
}

export interface BrokerLiveHubServiceLike {
  getBrokerLiveConfig(): BrokerLiveConfigSnapshot
  getBrokerLiveSnapshot(input?: GetBrokerLiveSnapshotInput): Promise<BrokerLiveSnapshot>
  getCachedBrokerLiveSnapshot?(): BrokerLiveSnapshot | null
  getLiveWorkingOrders?(provider?: BrokerLiveProviderId): Promise<BrokerLiveWorkingOrder[]>
  getBrokerLiveQuotes(input: GetBrokerLiveQuotesInput): Promise<BrokerLiveQuote[]>
  getBrokerOptionChain(input: GetBrokerOptionChainInput): Promise<BrokerOptionChainSnapshot>
  previewBrokerOrderWhatIf(
    intent: BrokerOrderIntentInput,
    source?: BrokerTradeSource
  ): Promise<BrokerOrderWhatIfPreview>
  requestLiveTradeApproval(
    intent: BrokerOrderIntentInput,
    source?: BrokerTradeSource
  ): Promise<RequestLiveTradeApprovalResult>
}

export interface McpReposAccess {
  portfolio: PortfolioRepository
  obligations?: ObligationsRepository
  reconciliation?: ReconciliationRepository | null
  settingsAlerts?: SettingsAlertsRepository
  wealthPlanner?: WealthPlannerRepoLike | null
  maintenanceRepo?: PortfolioMaintenanceRepository | null
  engine?: SqliteEngine | null
  dossier?: DossierRepoReadLike | null
  ohlcvService?: OhlcvServiceReadLike | null
  diagnosticsService?: DiagnosticsServiceReadLike | null
  healthCenterService?: HealthCenterServiceReadLike | null
  decisionWorkbenchService?: DecisionWorkbenchServiceReadLike | null
  quantService?: QuantServiceReadLike | null
  shortTermDataService?: ShortTermDataServiceReadLike | null
  fundamentalsMacroService?: FundamentalsMacroServiceReadLike | null
  symbolCatalystService?: SymbolCatalystServiceReadLike | null
  autoExecutionService?: AutoExecutionServiceLike | null
  brokerLiveHubService?: BrokerLiveHubServiceLike | null
  brokerSyncService?: unknown
  researchSessions?: ResearchSessionsRepoLike | null
  agentUndoJournal?: AgentUndoJournal | null
  uiControlBridge?: UiControlBridge | null
  runtimeTelemetryHub?: RuntimeTelemetryHub | null
  setMarketDataSourcePreference?: (pref: MarketDataSourcePreference) => MarketDataSourcePreference
  getUpcomingEarnings?: () => readonly BeginnerEarningsScheduleSample[]
  onLedgerMutated?: (info: {
    reason: string
    source: 'mcp' | 'undo'
    undoEntryId?: string | null
    affectedEventIds?: string[]
  }) => void
  createVerifiedBackup?: (input?: {
    label?: string
    category?: 'manual' | 'auto' | 'pre_restore'
  }) => Promise<McpBackupCallbackResult> | McpBackupCallbackResult
  createPreWriteBackup?: (reason?: string) => Promise<McpBackupCallbackResult> | McpBackupCallbackResult
  resetDemoProfile?: (input?: { reason?: string }) => Promise<Record<string, unknown>> | Record<string, unknown>
  restoreVerifiedBackup?: (input: {
    backupPath: string
    reason?: string
  }) => Promise<Record<string, unknown>> | Record<string, unknown>
  undoAgentAction?: (input?: {
    entryId?: string
  }) => Promise<AgentUndoActionResult> | AgentUndoActionResult
  refreshQuotes?: (input?: {
    scope?: 'all' | 'watchlist' | 'holdings'
    symbols?: string[]
  }) => Promise<Record<string, unknown>> | Record<string, unknown>
}

export type McpContextPackBuilder = (
  repos: McpReposAccess,
  input: BuildAgentContextPackInput
) => BuildAgentContextPackResult

export const MCP_STDIO_BRIDGE_FILE_NAME = 'mcp-stdio-bridge.js' as const

/**
 * Resolves the bundled stdio bridge (`out/main/mcp-stdio-bridge.js`).
 * Inside a packaged app the bridge must be run by an external Node runtime, which cannot read `app.asar`,
 * so only the `app.asar.unpacked` copy is accepted there.
 */
export function resolveBundledStdioBridgePath(baseDir: string = __dirname): string | null {
  const direct = path.resolve(baseDir, MCP_STDIO_BRIDGE_FILE_NAME)
  const asarSegment = /([\\/])app\.asar([\\/])/
  if (asarSegment.test(direct)) {
    const unpacked = direct.replace(asarSegment, '$1app.asar.unpacked$2')
    return fs.existsSync(unpacked) ? unpacked : null
  }
  return fs.existsSync(direct) ? direct : null
}

export interface McpServiceOptions {
  securityDir: string
  guard: Pick<SecurityGuard, 'isLocked' | 'getEpoch' | 'getLedgerGeneration' | 'getDbHealth'> &
    Partial<Pick<SecurityGuard, 'onLockStateChanged'>>
  withAuthorizedRepos: <T>(fn: (repos: McpReposAccess) => Promise<T> | T) => Promise<T> | T
  nowProvider?: () => Date
  stdioBridgeCommand?: string
  /** Directory searched for the bundled `mcp-stdio-bridge.js` (defaults to the main bundle directory). */
  stdioBridgeDir?: string
  appVersion?: string
  /** Override for the analysis context pack builder (defaults to `buildAgentContextPackFromRepos`). */
  contextPackBuilder?: McpContextPackBuilder
  /** Desktop confirmation callback invoked whenever a destructive tool requests human approval. */
  onApprovalRequested?: (approval: McpPendingApprovalRecord) => void
  /** Timeout in milliseconds for pending destructive approvals (default 60_000 ms). */
  approvalTimeoutMs?: number
  /** Throttle interval in milliseconds for automatic pre-write SQLite backups (default 5 minutes). */
  preWriteBackupThrottleMs?: number
  /** Optional privacy-safe telemetry hub wired to Loopback SSE `runtime_health`. */
  runtimeTelemetryHub?: RuntimeTelemetryHub | null
  /** Optional UI control bridge wired to Loopback SSE `ui_state_changed`, `takeover_state`, and `ledger_mutated`. */
  uiControlBridge?: UiControlBridge | null
  /** Optional snapshot rollback journal wired for MCP v2 snapshot-backed writes and `gildstep://agent/undo-journal`. */
  agentUndoJournal?: AgentUndoJournal | null
}

interface PersistedMcpConfig {
  enabled: boolean
  accessMode: McpAccessMode
  httpEnabled: boolean
  httpPort: number
  domainPermissions: McpDomainPermissions
  killSwitchActive: boolean
}

const DEFAULT_PERSISTED_MCP_CONFIG: PersistedMcpConfig = {
  enabled: false,
  accessMode: 'privacy_ratio_only',
  httpEnabled: false,
  httpPort: MCP_DEFAULT_HTTP_PORT,
  domainPermissions: { ...DEFAULT_MCP_DOMAIN_PERMISSIONS },
  killSwitchActive: false
}

function normalizeDomainPermissions(
  raw: Partial<McpDomainPermissions> | null | undefined,
  fallback: McpDomainPermissions = DEFAULT_MCP_DOMAIN_PERMISSIONS
): McpDomainPermissions {
  return {
    ledgerRead: typeof raw?.ledgerRead === 'boolean' ? raw.ledgerRead : fallback.ledgerRead,
    ledgerWrite: typeof raw?.ledgerWrite === 'boolean' ? raw.ledgerWrite : fallback.ledgerWrite,
    marketSync: typeof raw?.marketSync === 'boolean' ? raw.marketSync : fallback.marketSync,
    wealthPlanning:
      typeof raw?.wealthPlanning === 'boolean' ? raw.wealthPlanning : fallback.wealthPlanning,
    brokerReadPreview:
      typeof raw?.brokerReadPreview === 'boolean'
        ? raw.brokerReadPreview
        : fallback.brokerReadPreview,
    // Ironclad Bottom Line #3: live broker dispatch approval is permanently locked OFF via MCP
    liveTradeApproval: false
  }
}

export type McpToolCallResult =
  | { ok: true; data: Record<string, unknown> }
  | { ok: false; error: string; code: string; message: string }

function failResult(
  code: string,
  message: string
): { ok: false; error: string; code: string; message: string } {
  return { ok: false, error: code, code, message }
}

function atomicWriteJson(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const tmp = `${filePath}.tmp.${crypto.randomUUID()}`
  try {
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 })
    const fd = fs.openSync(tmp, 'r+')
    try {
      fs.fsyncSync(fd)
    } finally {
      fs.closeSync(fd)
    }
    fs.renameSync(tmp, filePath)
  } finally {
    if (fs.existsSync(tmp)) {
      try {
        fs.unlinkSync(tmp)
      } catch {
        // ignore
      }
    }
  }
}

function constantTimeTokenMatch(provided: string, expected: string): boolean {
  const h1 = crypto.createHash('sha256').update(provided, 'utf8').digest()
  const h2 = crypto.createHash('sha256').update(expected, 'utf8').digest()
  return crypto.timingSafeEqual(h1, h2)
}

/**
 * Guarded Local MCP Server for Gildstep (33 Tools, Mode Switch, Approval Gate & Audit Trail).
 * - Default OFF, default `privacy_ratio_only` (strips ALL monetary amounts, quantities, prices, account numbers & notes).
 * - Cautious read-only modes (`privacy_ratio_only` & `full_amounts`) block all 11 write/destructive tools with `FORBIDDEN`.
 * - Opt-in `full_control` mode enables 9 standard write tools (with throttled pre-write SQLite backup)
 *   and 2 high-risk destructive tools gated by Desktop Popup Secondary Confirmation (`McpApprovalManager`).
 * - Enforces 3 Ironclad Bottom Lines:
 *   1. Zero Credential/PIN/Passphrase Leakage or Mutation.
 *   2. Vault Lock Immediately Revokes All In-Flight Calls & Cancels All Pending Destructive Approvals.
 *   3. Zero Real Live Broker Dispatch (`executionMode: 'live_bridge'` unconditionally rejected with `LIVE_DISPATCH_FORBIDDEN`).
 * - Persists an append-only sanitized audit log at `<securityDir>/mcp-action-audit.jsonl`.
 * - Optional loopback-only (`127.0.0.1`) HTTP JSON-RPC server with Host/Origin validation,
 *   constant-time Bearer token auth, and 60 req/min rate limit.
 */
export class McpService {
  private readonly securityDir: string
  private readonly configPath: string
  private readonly auditLogPath: string
  private readonly guard: McpServiceOptions['guard']
  private readonly withAuthorizedRepos: McpServiceOptions['withAuthorizedRepos']
  private readonly nowProvider: () => Date
  private readonly customStdioCommand?: string
  private readonly stdioBridgeDir?: string
  private readonly contextPackBuilder: McpContextPackBuilder
  private readonly appVersion: string
  private readonly approvalManager: McpApprovalManager
  private readonly preWriteBackupThrottleMs: number
  private readonly hasGuardLockListener: boolean
  private readonly runtimeTelemetryHub: RuntimeTelemetryHub | null
  private readonly uiControlBridge: UiControlBridge | null
  private readonly agentUndoJournal: AgentUndoJournal | null
  private unsubscribeGuardLock: (() => void) | null = null
  private readonly runtimeEventUnsubs: Array<() => void> = []

  private config: PersistedMcpConfig
  private permissionEpoch = 1
  private activeRequests = 0
  private lastRequestAt: string | null = null
  private blockedByLockCount = 0
  private httpToken: string | null = null
  private httpServer: http.Server | null = null
  private boundHttpPort: number | null = null
  private lastPreWriteBackupAtMs: number | null = null
  private lastPreWriteBackupPath: string | null = null
  private lastPreWriteBackupLedgerGen: number | null = null
  private readonly inFlightControllers = new Set<AbortController>()
  private readonly sseClients = new Set<http.ServerResponse>()
  private sseKeepaliveTimer: ReturnType<typeof setInterval> | null = null
  private readonly rateWindowTimestamps: number[] = []

  constructor(options: McpServiceOptions) {
    this.securityDir = options.securityDir
    this.configPath = path.join(this.securityDir, 'mcp-config.json')
    this.auditLogPath = path.join(this.securityDir, MCP_ACTION_AUDIT_FILE_NAME)
    this.guard = options.guard
    this.withAuthorizedRepos = options.withAuthorizedRepos
    this.nowProvider = options.nowProvider ?? (() => new Date())
    this.customStdioCommand = options.stdioBridgeCommand
    this.stdioBridgeDir = options.stdioBridgeDir
    this.contextPackBuilder = options.contextPackBuilder ?? buildAgentContextPackFromRepos
    this.appVersion = options.appVersion?.trim() || APP_VERSION
    this.preWriteBackupThrottleMs = Math.max(
      0,
      Math.trunc(options.preWriteBackupThrottleMs ?? MCP_PRE_WRITE_BACKUP_THROTTLE_MS)
    )
    this.runtimeTelemetryHub = options.runtimeTelemetryHub ?? null
    this.uiControlBridge = options.uiControlBridge ?? null
    this.agentUndoJournal = options.agentUndoJournal ?? null
    this.approvalManager = new McpApprovalManager({
      nowProvider: this.nowProvider,
      timeoutMs: options.approvalTimeoutMs,
      onApprovalRequested: options.onApprovalRequested
    })
    this.config = this.loadConfigFromDisk()

    // Subscribe to privacy-safe live runtime events for Loopback SSE streaming
    if (this.runtimeTelemetryHub) {
      this.runtimeEventUnsubs.push(
        this.runtimeTelemetryHub.subscribe((ev) => {
          this.broadcastSseEvent('runtime_health', ev)
        })
      )
    }
    if (this.uiControlBridge) {
      this.runtimeEventUnsubs.push(
        this.uiControlBridge.onUiStateChanged((st) => {
          this.broadcastSseEvent('ui_state_changed', st)
        }),
        this.uiControlBridge.onTakeoverStateChanged((st) => {
          this.broadcastSseEvent(
            'takeover_state',
            this.config.accessMode === 'privacy_ratio_only'
              ? this.uiControlBridge!.getTakeoverState({ privacyRatioOnly: true })
              : st
          )
        }),
        this.uiControlBridge.onLedgerMutated((ev) => {
          this.broadcastSseEvent('ledger_mutated', ev)
        })
      )
    }

    // Bottom Line #2: Subscribe directly to SecurityGuard lock transitions so vault lock
    // immediately aborts all in-flight calls and cancels all pending destructive approvals.
    if (typeof this.guard.onLockStateChanged === 'function') {
      this.hasGuardLockListener = true
      this.unsubscribeGuardLock = this.guard.onLockStateChanged((status) => {
        if (status.isLocked) {
          this.revokeAllInFlight('lock')
        }
      })
    } else {
      this.hasGuardLockListener = false
    }
  }

  private loadConfigFromDisk(): PersistedMcpConfig {
    if (!fs.existsSync(this.configPath)) {
      return {
        ...DEFAULT_PERSISTED_MCP_CONFIG,
        domainPermissions: { ...DEFAULT_MCP_DOMAIN_PERMISSIONS }
      }
    }
    try {
      const raw = JSON.parse(fs.readFileSync(this.configPath, 'utf8')) as Partial<PersistedMcpConfig>
      return {
        enabled: raw.enabled === true,
        accessMode:
          typeof raw.accessMode === 'string' &&
          (MCP_ACCESS_MODES as readonly string[]).includes(raw.accessMode)
            ? (raw.accessMode as McpAccessMode)
            : 'privacy_ratio_only',
        httpEnabled: raw.httpEnabled === true,
        httpPort:
          typeof raw.httpPort === 'number' &&
          Number.isInteger(raw.httpPort) &&
          raw.httpPort >= 1024 &&
          raw.httpPort <= 65535
            ? raw.httpPort
            : MCP_DEFAULT_HTTP_PORT,
        domainPermissions: normalizeDomainPermissions(raw.domainPermissions),
        killSwitchActive: raw.killSwitchActive === true
      }
    } catch {
      return {
        ...DEFAULT_PERSISTED_MCP_CONFIG,
        domainPermissions: { ...DEFAULT_MCP_DOMAIN_PERMISSIONS }
      }
    }
  }

  private saveConfigToDisk(): void {
    atomicWriteJson(this.configPath, this.config)
  }

  // -------------------------------------------------------------------------
  // Destructive Approval Gate & Append-Only Action Audit Trail (v1.2.0)
  // -------------------------------------------------------------------------

  public listPendingApprovals(): McpPendingApprovalRecord[] {
    if (this.guard.isLocked()) {
      this.approvalManager.cancelAll()
      return []
    }
    return this.approvalManager.listPending()
  }

  public resolveApproval(input: ResolveMcpApprovalInput): McpPendingApprovalRecord | null {
    if (this.guard.isLocked()) {
      const cancelled = this.approvalManager.cancelAll()
      const matched = cancelled.find((item) => item.approvalId === input.approvalId)
      return matched ?? this.approvalManager.cancelApproval(input.approvalId)
    }
    return this.approvalManager.resolve(input)
  }

  private appendActionAudit(params: {
    toolName: string
    accessMode: McpAccessMode
    category: McpToolCategory
    outcome: McpActionAuditRecord['outcome']
    summary: string
    backupPath?: string | null
  }): McpActionAuditRecord {
    return appendMcpActionAuditRecord(
      {
        securityDir: this.securityDir,
        auditLogPath: this.auditLogPath,
        nowProvider: this.nowProvider
      },
      params
    )
  }

  public listActionAudit(input?: ListMcpActionAuditInput): McpActionAuditRecord[] {
    return readMcpActionAuditRecords(this.auditLogPath, input)
  }

  private async ensurePreWriteBackup(
    repos: McpReposAccess,
    reason: string,
    force: boolean
  ): Promise<string | null> {
    if (typeof repos.createPreWriteBackup !== 'function') {
      return null
    }
    const nowMs = this.nowProvider().getTime()
    const ledgerGen = this.guard.getLedgerGeneration()
    if (
      !force &&
      this.preWriteBackupThrottleMs > 0 &&
      this.lastPreWriteBackupAtMs !== null &&
      this.lastPreWriteBackupLedgerGen === ledgerGen &&
      this.lastPreWriteBackupPath !== null &&
      nowMs - this.lastPreWriteBackupAtMs < this.preWriteBackupThrottleMs
    ) {
      return this.lastPreWriteBackupPath
    }

    const res = await repos.createPreWriteBackup(reason)
    const backupPath = extractBackupPath(res)
    this.lastPreWriteBackupAtMs = nowMs
    this.lastPreWriteBackupPath = backupPath
    this.lastPreWriteBackupLedgerGen = ledgerGen
    return backupPath
  }

  public isStdioBridgeAvailable(): boolean {
    if (this.customStdioCommand && this.customStdioCommand.trim().length > 0) {
      return true
    }
    return resolveBundledStdioBridgePath(this.stdioBridgeDir) !== null
  }

  private buildStdioBridgeCommand(): string {
    if (this.customStdioCommand) return this.customStdioCommand
    const bundledBridgePath = resolveBundledStdioBridgePath(this.stdioBridgeDir)
    if (!bundledBridgePath) {
      // Do not surface a broken Unix shell command on Windows when stdio bridge is not bundled
      return ''
    }
    const port = this.boundHttpPort ?? this.config.httpPort
    if (process.platform === 'win32') {
      return `$env:GILDSTEP_MCP_PORT='${port}'; $env:GILDSTEP_MCP_TOKEN='<rotated-token>'; node "${bundledBridgePath}"`
    }
    return `GILDSTEP_MCP_PORT=${port} GILDSTEP_MCP_TOKEN='<rotated-token>' node "${bundledBridgePath}"`
  }

  public getSettings(locale: AppLocale = getAppLocale()): McpSettingsRecord {
    const stdioBridgeAvailable = this.isStdioBridgeAvailable()
    return {
      enabled: this.config.enabled,
      accessMode: this.config.accessMode,
      httpEnabled: this.config.httpEnabled,
      httpPort: this.config.httpPort,
      hasHttpToken: this.httpToken !== null,
      permissionEpoch: this.permissionEpoch,
      stdioBridgeCommand: stdioBridgeAvailable ? this.buildStdioBridgeCommand() : '',
      stdioBridgeAvailable,
      offlineBoundaryNote: tShared(locale, 'market:mcpBoundary'),
      domainPermissions: { ...this.config.domainPermissions, liveTradeApproval: false },
      killSwitchActive: this.config.killSwitchActive
    }
  }

  public getStatus(): McpStatusSnapshot {
    const runningHttp = this.httpServer !== null && this.httpServer.listening && this.boundHttpPort !== null
    return {
      enabled: this.config.enabled,
      runningHttp,
      httpUrl: runningHttp ? `http://127.0.0.1:${this.boundHttpPort}/mcp` : null,
      accessMode: this.config.accessMode,
      permissionEpoch: this.permissionEpoch,
      activeRequests: this.activeRequests,
      lastRequestAt: this.lastRequestAt,
      blockedByLockCount: this.blockedByLockCount,
      killSwitchActive: this.config.killSwitchActive
    }
  }

  public getStatusResponse(): McpGetStatusResponse {
    return {
      settings: this.getSettings(),
      status: this.getStatus()
    }
  }

  public getBoundHttpPort(): number | null {
    return this.boundHttpPort
  }

  public rotateToken(): McpRotateTokenResult {
    this.httpToken = crypto.randomBytes(32).toString('base64url')
    this.revokeAllInFlight('token_rotated')
    return {
      token: this.httpToken,
      permissionEpoch: this.permissionEpoch,
      settings: this.getSettings()
    }
  }

  public getActiveSseClientCount(): number {
    return this.sseClients.size
  }

  private closeAllSseClients(): void {
    if (this.sseKeepaliveTimer) {
      clearInterval(this.sseKeepaliveTimer)
      this.sseKeepaliveTimer = null
    }
    const clients = Array.from(this.sseClients)
    this.sseClients.clear()
    for (const client of clients) {
      try {
        if (!client.writableEnded) {
          client.end()
        }
        client.destroy()
      } catch {
        // ignore
      }
    }
  }

  public broadcastSseEvent(
    eventName: 'runtime_health' | 'ledger_mutated' | 'ui_state_changed' | 'takeover_state',
    data: unknown
  ): void {
    if (this.sseClients.size === 0) return
    if (
      !this.config.enabled ||
      this.config.killSwitchActive ||
      this.guard.isLocked() ||
      this.config.domainPermissions.ledgerRead !== true
    ) {
      this.closeAllSseClients()
      return
    }
    const safeData =
      this.config.accessMode === 'privacy_ratio_only' ? stripMonetaryAndAccountFields(data) : data
    const frame = `event: ${eventName}\ndata: ${JSON.stringify(safeData)}\n\n`
    for (const client of Array.from(this.sseClients)) {
      if (client.writableEnded || client.destroyed) {
        this.sseClients.delete(client)
        continue
      }
      try {
        client.write(frame)
      } catch {
        this.sseClients.delete(client)
      }
    }
  }

  /**
   * Immediately increments `permissionEpoch`, aborts all in-flight MCP requests,
   * closes all active SSE streams, and cancels all pending destructive approvals (`status: 'cancelled'`).
   * Works even when device PIN lock is disabled (e.g. system suspend, profile switch, revoke, quit).
   */
  public revokeAllInFlight(_reason = 'revoked'): void {
    this.permissionEpoch += 1
    this.approvalManager.cancelAll()
    this.closeAllSseClients()
    const controllers = Array.from(this.inFlightControllers)
    this.inFlightControllers.clear()
    for (const c of controllers) {
      try {
        c.abort(new Error('MCP request revoked'))
      } catch {
        // ignore
      }
    }
  }

  /**
   * Frozen Interface #2: Cancels all in-flight MCP requests and rotates the active HTTP
   * Bearer token (when HTTP is enabled or a token exists) on security context changes.
   */
  public invalidateTokensOnContextChange(
    reason: 'profile_switch' | 'access_level_change' | 'lock'
  ): void {
    this.revokeAllInFlight(reason)
    if (this.config.httpEnabled || this.httpToken !== null) {
      this.httpToken = crypto.randomBytes(32).toString('base64url')
    }
  }

  public async updateSettings(input: UpdateMcpSettingsInput): Promise<McpGetStatusResponse> {
    const prevEnabled = this.config.enabled
    const prevAccessMode = this.config.accessMode
    const prevHttpEnabled = this.config.httpEnabled
    const prevHttpPort = this.config.httpPort
    const prevKillSwitch = this.config.killSwitchActive
    const prevDomainPerms = { ...this.config.domainPermissions }

    if (input.enabled !== undefined) {
      this.config.enabled = Boolean(input.enabled)
    }
    if (input.accessMode !== undefined) {
      if (!(MCP_ACCESS_MODES as readonly string[]).includes(input.accessMode)) {
        throw new Error(`Invalid MCP accessMode: ${String(input.accessMode)}`)
      }
      this.config.accessMode = input.accessMode
    }
    if (input.httpEnabled !== undefined) {
      this.config.httpEnabled = Boolean(input.httpEnabled)
    }
    if (input.httpPort !== undefined) {
      if (!Number.isInteger(input.httpPort) || input.httpPort < 0 || input.httpPort > 65535) {
        throw new Error(`Invalid MCP HTTP port: ${input.httpPort}`)
      }
      this.config.httpPort = input.httpPort
    }
    if (input.domainPermissions !== undefined) {
      this.config.domainPermissions = normalizeDomainPermissions(
        input.domainPermissions,
        this.config.domainPermissions
      )
    }
    if (input.killSwitchActive !== undefined) {
      this.config.killSwitchActive = Boolean(input.killSwitchActive)
    }

    const domainRestricted =
      (prevDomainPerms.ledgerRead && !this.config.domainPermissions.ledgerRead) ||
      (prevDomainPerms.ledgerWrite && !this.config.domainPermissions.ledgerWrite) ||
      (prevDomainPerms.marketSync && !this.config.domainPermissions.marketSync) ||
      (prevDomainPerms.wealthPlanning && !this.config.domainPermissions.wealthPlanning) ||
      (prevDomainPerms.brokerReadPreview && !this.config.domainPermissions.brokerReadPreview)
    const killSwitchEngaged = !prevKillSwitch && this.config.killSwitchActive

    // Revoke in-flight & rotate active HTTP bearer token on accessMode change
    let rotatedThisCall = false
    if (prevAccessMode !== this.config.accessMode) {
      this.invalidateTokensOnContextChange('access_level_change')
      rotatedThisCall = this.config.httpEnabled || this.httpToken !== null
    } else if (
      (prevEnabled && !this.config.enabled) ||
      input.rotateToken ||
      killSwitchEngaged ||
      domainRestricted
    ) {
      this.revokeAllInFlight(killSwitchEngaged ? 'kill_switch' : 'settings_changed')
    }
    if (this.config.domainPermissions.ledgerRead !== true) {
      this.closeAllSseClients()
    }

    if (
      (input.rotateToken && !rotatedThisCall) ||
      (this.config.enabled && this.config.httpEnabled && !this.httpToken)
    ) {
      this.httpToken = crypto.randomBytes(32).toString('base64url')
    }

    this.saveConfigToDisk()

    const shouldRunHttp = this.config.enabled && this.config.httpEnabled
    const portChanged = prevHttpPort !== this.config.httpPort
    if (!shouldRunHttp) {
      await this.stopHttpServer()
    } else if (!this.httpServer || !this.httpServer.listening || portChanged || !prevHttpEnabled) {
      await this.stopHttpServer()
      await this.startHttpServer()
    }

    return this.getStatusResponse()
  }

  public async stop(): Promise<void> {
    if (this.unsubscribeGuardLock) {
      this.unsubscribeGuardLock()
      this.unsubscribeGuardLock = null
    }
    while (this.runtimeEventUnsubs.length > 0) {
      const unsub = this.runtimeEventUnsubs.pop()
      try {
        unsub?.()
      } catch {
        // ignore
      }
    }
    this.revokeAllInFlight('shutdown')
    await this.stopHttpServer()
  }

  public async handleResourceRead(
    uri: string,
    auth: { callerAuthOk: boolean }
  ): Promise<
    | { ok: true; uri: string; mimeType: 'application/json'; data: Record<string, unknown> }
    | { ok: false; error: string; code: string; message: string }
  > {
    if (!this.config.enabled) {
      return failResult('MCP_DISABLED', 'Local MCP server is disabled')
    }
    if (!auth.callerAuthOk) {
      return failResult('UNAUTHORIZED', 'MCP caller authentication failed')
    }
    if (this.config.killSwitchActive) {
      return failResult(
        'MCP_KILL_SWITCH_ACTIVE',
        'MCP emergency kill switch is active; resource reads are blocked'
      )
    }
    if (this.guard.isLocked()) {
      this.blockedByLockCount += 1
      return failResult('LOCKED_OR_REVOKED', 'Application is locked; MCP access blocked')
    }
    if (this.config.domainPermissions.ledgerRead !== true) {
      return failResult('DOMAIN_PERMISSION_DENIED', 'MCP domain permission "ledgerRead" is disabled')
    }
    if (this.guard.getDbHealth() !== 'healthy' && uri === 'gildstep://audit/ledger-contradictions') {
      return failResult('DB_UNHEALTHY', `Database is not healthy (${this.guard.getDbHealth()})`)
    }
    const accessModeSnapshot = this.config.accessMode
    const startEpoch = this.guard.getEpoch()
    const startPermEpoch = this.permissionEpoch
    const startToken = this.httpToken
    try {
      const resource = await this.withAuthorizedRepos((repos) =>
        readMcpResource(
          uri,
          {
            ...repos,
            runtimeTelemetryHub: repos.runtimeTelemetryHub ?? this.runtimeTelemetryHub,
            uiControlBridge: repos.uiControlBridge ?? this.uiControlBridge,
            agentUndoJournal: repos.agentUndoJournal ?? this.agentUndoJournal
          },
          accessModeSnapshot,
          { nowProvider: this.nowProvider }
        )
      )
      if (
        !this.config.enabled ||
        this.config.killSwitchActive ||
        this.guard.isLocked() ||
        this.guard.getEpoch() !== startEpoch ||
        this.permissionEpoch !== startPermEpoch ||
        this.httpToken !== startToken
      ) {
        this.blockedByLockCount += 1
        return failResult('LOCKED_OR_REVOKED', 'MCP resource response suppressed due to lock or revocation')
      }
      return { ok: true, ...resource }
    } catch (err) {
      if (err instanceof McpPolicyError) {
        return failResult(err.code, err.message)
      }
      return failResult('INTERNAL_ERROR', err instanceof Error ? err.message : 'Resource read failed')
    }
  }

  // -------------------------------------------------------------------------
  // Guarded Tool Execution (Read / Full-Control Write / Approval-Gated Destructive)
  // -------------------------------------------------------------------------

  public async handleReadOnlyToolCall(
    toolName: string,
    args: Record<string, unknown> = {},
    auth: { callerAuthOk: boolean }
  ): Promise<McpToolCallResult> {
    return this.handleToolCall(toolName, args, auth)
  }

  public async handleToolCall(
    toolName: string,
    args: Record<string, unknown> = {},
    auth: { callerAuthOk: boolean }
  ): Promise<McpToolCallResult> {
    if (!this.config.enabled) {
      return failResult('MCP_DISABLED', 'Local MCP server is disabled')
    }
    if (!auth.callerAuthOk) {
      return failResult('UNAUTHORIZED', 'MCP caller authentication failed')
    }
    if (!isMcpSupportedTool(toolName)) {
      return failResult('UNKNOWN_TOOL', `Unsupported or forbidden MCP tool "${toolName}"`)
    }

    const typedToolName = toolName as McpToolName
    const toolMeta = MCP_TOOL_METADATA[typedToolName]
    const category = toolMeta.category
    const toolDomain = toolMeta.domain
    const isBrokerReadTool = category === 'read' && toolDomain === 'brokerReadPreview'
    const isBrokerPolicyScoped = category === 'broker_trade' || isBrokerReadTool
    const effectiveDomain = category === 'broker_trade' ? 'brokerReadPreview' : toolDomain
    const safeArgs = args && typeof args === 'object' && !Array.isArray(args) ? args : {}
    const accessModeSnapshot = this.config.accessMode

    // Emergency Kill Switch: IMMEDIATELY reject ALL MCP tool executions!
    if (this.config.killSwitchActive) {
      this.approvalManager.cancelAll()
      this.appendActionAudit({
        toolName: typedToolName,
        accessMode: accessModeSnapshot,
        category,
        outcome: 'blocked',
        summary: `Blocked ${typedToolName}: MCP emergency kill switch is active`
      })
      return failResult(
        'MCP_KILL_SWITCH_ACTIVE',
        'MCP emergency kill switch is active; all MCP tool executions are immediately blocked'
      )
    }

    // Plan A Broker Policy Guard: reject any transfer, withdrawal, credential, or confirmation-bypass
    // parameter on broker tools with MCP_POLICY_VIOLATION BEFORE any other processing.
    if (isBrokerPolicyScoped) {
      const brokerForbidden = findForbiddenBrokerPolicyParam(safeArgs)
      if (brokerForbidden) {
        this.appendActionAudit({
          toolName: typedToolName,
          accessMode: accessModeSnapshot,
          category,
          outcome: 'blocked',
          summary: `Blocked forbidden broker policy parameter "${brokerForbidden}" on ${typedToolName}`
        })
        return failResult(
          'MCP_POLICY_VIOLATION',
          `Transfer, withdrawal, credential, or confirmation-bypass parameter "${brokerForbidden}" is strictly forbidden on broker MCP tools`
        )
      }
    }

    // Reject any attempt to pass raw SQL or file path arguments
    const rawForbiddenKey = findForbiddenRawArgKey(safeArgs)
    if (rawForbiddenKey) {
      if (category !== 'read' || isBrokerReadTool) {
        this.appendActionAudit({
          toolName: typedToolName,
          accessMode: accessModeSnapshot,
          category,
          outcome: 'blocked',
          summary: `Blocked forbidden raw argument "${rawForbiddenKey}" on ${typedToolName}`
        })
      }
      return failResult(
        'FORBIDDEN_ARGUMENT',
        `Argument "${rawForbiddenKey}" is strictly forbidden on MCP tools`
      )
    }

    // Bottom Line #1: Never accept PIN, passphrase, password, secret, or credential arguments
    const secretForbiddenKey = findForbiddenSecretKey(safeArgs)
    if (secretForbiddenKey) {
      this.appendActionAudit({
        toolName: typedToolName,
        accessMode: accessModeSnapshot,
        category,
        outcome: 'blocked',
        summary: `Blocked secret/credential argument "${secretForbiddenKey}" on ${typedToolName}`
      })
      return failResult(
        'FORBIDDEN_ARGUMENT',
        `Secret or credential argument "${secretForbiddenKey}" is strictly forbidden on MCP tools`
      )
    }

    // Bottom Line #2: Vault lock immediately blocks all access
    if (this.guard.isLocked()) {
      this.blockedByLockCount += 1
      this.approvalManager.cancelAll()
      if (category !== 'read' || isBrokerReadTool) {
        this.appendActionAudit({
          toolName: typedToolName,
          accessMode: accessModeSnapshot,
          category,
          outcome: 'blocked',
          summary: `Blocked ${typedToolName}: application vault is locked`
        })
      }
      return failResult('LOCKED_OR_REVOKED', 'Application is locked; MCP access blocked')
    }

    if (this.guard.getDbHealth() !== 'healthy') {
      return failResult('DB_UNHEALTHY', `Database is not healthy (${this.guard.getDbHealth()})`)
    }

    // Permission Mode Gate: cautious read-only modes block ALL write, destructive & broker_trade tools!
    if (
      (category === 'write' || category === 'destructive' || category === 'broker_trade') &&
      accessModeSnapshot !== 'full_control'
    ) {
      this.appendActionAudit({
        toolName: typedToolName,
        accessMode: accessModeSnapshot,
        category,
        outcome: 'blocked',
        summary: `Blocked ${category} tool ${typedToolName} in ${accessModeSnapshot} mode`
      })
      return failResult(
        'FORBIDDEN',
        category === 'broker_trade'
          ? 'Broker trade intent tools require Full-Control mode (full_control) and Plan A human 2-step confirmation'
          : 'Write tools require Full-Control mode (full_control) in Settings'
      )
    }

    // Per-Domain Permission Gate (v1.9.0 / v1.9.1): enforces granular domain toggles on top of accessMode.
    // Note: `liveTradeApproval` stays permanently false (direct execution forbidden); `broker_trade`
    // tools are gated by `brokerReadPreview` and ALWAYS enforce Plan A human confirmation.
    if (this.config.domainPermissions[effectiveDomain] !== true) {
      this.appendActionAudit({
        toolName: typedToolName,
        accessMode: accessModeSnapshot,
        category,
        outcome: 'blocked',
        summary: `Blocked ${typedToolName}: domain permission "${effectiveDomain}" is disabled`
      })
      return failResult(
        'DOMAIN_PERMISSION_DENIED',
        `MCP domain permission "${effectiveDomain}" is disabled in Settings`
      )
    }

    // Server-side Takeover Pause Gate (P1-3): when agent takeover is paused, reject ALL
    // write, destructive, broker_trade, and UI-control calls while keeping pure reads & undo working!
    const isTakeoverProtectedTool =
      (category === 'write' || category === 'destructive' || category === 'broker_trade') &&
      typedToolName !== 'undo_last_agent_action'
    if (isTakeoverProtectedTool && this.uiControlBridge?.isTakeoverPaused()) {
      const pausedErr = new McpPolicyError(
        'AGENT_TAKEOVER_PAUSED',
        `Blocked ${typedToolName}: agent takeover is paused; resume takeover before executing write or UI-control actions`,
        'blocked'
      )
      this.appendActionAudit({
        toolName: typedToolName,
        accessMode: accessModeSnapshot,
        category,
        outcome: pausedErr.auditOutcome,
        summary: pausedErr.message
      })
      return failResult(pausedErr.code, pausedErr.message)
    }

    // Capture ALL security epochs + active HTTP token snapshot BEFORE executing
    const startSessionEpoch = this.guard.getEpoch()
    const startLedgerGen = this.guard.getLedgerGeneration()
    const startPermEpoch = this.permissionEpoch
    const startTokenSnapshot = this.httpToken
    const allowLedgerGenChangeForTool =
      typedToolName === 'undo_last_agent_action' ||
      typedToolName === 'batch_repair_ledger' ||
      typedToolName === 'destructive_restore_or_reset'

    const isSecurityContextIntact = (
      controller: AbortController,
      options?: { allowLedgerGenerationChange?: boolean; requireFullControl?: boolean }
    ): boolean => {
      if (!this.config.enabled) return false
      if (this.config.killSwitchActive) return false
      if (this.config.domainPermissions[effectiveDomain] !== true) return false
      if (options?.requireFullControl && this.config.accessMode !== 'full_control') return false
      if (this.guard.isLocked()) return false
      if (this.guard.getEpoch() !== startSessionEpoch) return false
      if (!options?.allowLedgerGenerationChange && this.guard.getLedgerGeneration() !== startLedgerGen) {
        return false
      }
      if (this.permissionEpoch !== startPermEpoch) return false
      if (this.httpToken !== startTokenSnapshot) return false
      if (controller.signal.aborted) return false
      return true
    }

    const controller = new AbortController()
    this.inFlightControllers.add(controller)
    this.activeRequests += 1

    try {
      // 1. Read-only tools (38 tools: 32 v1 + 6 v2 read/audit/coaching/diagnostics)
      if (category === 'read') {
        const payload = await this.withAuthorizedRepos((rawRepos) => {
          const repos: McpReposAccess = {
            ...rawRepos,
            runtimeTelemetryHub: rawRepos.runtimeTelemetryHub ?? this.runtimeTelemetryHub,
            uiControlBridge: rawRepos.uiControlBridge ?? this.uiControlBridge,
            agentUndoJournal: rawRepos.agentUndoJournal ?? this.agentUndoJournal
          }
          if (isMcpV2ReadTool(typedToolName)) {
            return executeMcpV2ReadTool(typedToolName, safeArgs, repos, accessModeSnapshot, {
              nowProvider: this.nowProvider
            })
          }
          return executeMcpReadTool(typedToolName as McpReadOnlyToolName, safeArgs, repos, accessModeSnapshot, {
            nowProvider: this.nowProvider,
            contextPackBuilder: this.contextPackBuilder,
            brokerReadPreviewAllowed: this.config.domainPermissions.brokerReadPreview === true
          })
        })

        if (!isSecurityContextIntact(controller, { allowLedgerGenerationChange: allowLedgerGenChangeForTool })) {
          this.blockedByLockCount += 1
          if (isBrokerReadTool) {
            this.appendActionAudit({
              toolName: typedToolName,
              accessMode: accessModeSnapshot,
              category: 'read',
              outcome: 'blocked',
              summary: `Suppressed ${typedToolName} due to mid-flight lock or revocation`
            })
          }
          return failResult(
            'LOCKED_OR_REVOKED',
            'MCP response suppressed due to mid-flight lock, profile switch, or revocation'
          )
        }

        this.lastRequestAt = this.nowProvider().toISOString()
        if (isBrokerReadTool) {
          this.appendActionAudit({
            toolName: typedToolName,
            accessMode: accessModeSnapshot,
            category: 'read',
            outcome: 'allowed',
            summary: `Executed read-only broker preview ${typedToolName} (${accessModeSnapshot})`
          })
        }
        return { ok: true, data: payload }
      }

      // 1b. Plan A Human-Gated Live Broker Order Book Intent Tools (2 tools — NEVER execute directly!)
      if (category === 'broker_trade') {
        let auditSummary = `Queued Plan A confirmation for ${typedToolName}`
        const payload = await this.withAuthorizedRepos(async (repos) => {
          if (!isSecurityContextIntact(controller, { requireFullControl: true })) {
            throw new McpPolicyError(
              'LOCKED_OR_REVOKED',
              'MCP broker trade intent aborted due to vault lock or security context change',
              'blocked'
            )
          }
          if ((repos.uiControlBridge ?? this.uiControlBridge)?.isTakeoverPaused()) {
            throw new McpPolicyError(
              'AGENT_TAKEOVER_PAUSED',
              `Blocked ${typedToolName}: agent takeover is paused; resume takeover before executing broker trade intents`,
              'blocked'
            )
          }

          const intentRes = await executeMcpBrokerTradeIntent(
            typedToolName as McpBrokerTradeToolName,
            safeArgs,
            repos,
            accessModeSnapshot
          )
          auditSummary = intentRes.summary
          return intentRes.data
        })

        if (!isSecurityContextIntact(controller, { requireFullControl: true })) {
          this.blockedByLockCount += 1
          this.appendActionAudit({
            toolName: typedToolName,
            accessMode: accessModeSnapshot,
            category: 'broker_trade',
            outcome: 'blocked',
            summary: `Suppressed ${typedToolName} due to mid-flight lock or revocation`
          })
          return failResult(
            'LOCKED_OR_REVOKED',
            'MCP response suppressed due to mid-flight lock, profile switch, or revocation'
          )
        }

        this.lastRequestAt = this.nowProvider().toISOString()
        this.appendActionAudit({
          toolName: typedToolName,
          accessMode: accessModeSnapshot,
          category: 'broker_trade',
          outcome: 'allowed',
          summary: auditSummary
        })
        return { ok: true, data: payload }
      }

      // 2. Standard Write Tools (22 tools: 10 v1 + 12 v2, full_control only, Undo Journal + pre-write backup + audit)
      if (category === 'write') {
        const isV2Write = isMcpV2WriteTool(typedToolName)
        // Pre-validate policy redlines BEFORE triggering pre-write backup or entering repo callback
        if (isV2Write) {
          preValidateMcpV2WriteTool(typedToolName, safeArgs, this.nowProvider)
        } else {
          preValidateMcpWriteTool(typedToolName as McpWriteToolName, safeArgs, this.nowProvider)
        }

        let capturedBackupPath: string | null = null
        let capturedUndoEntryId: string | null = null
        let auditSummary = `Executed ${typedToolName}`
        let didMutateLedger = false
        let affectedEventIds: string[] = []
        const allowLedgerGenChange =
          typedToolName === 'undo_last_agent_action' || typedToolName === 'batch_repair_ledger'

        const payload = await this.withAuthorizedRepos(async (rawRepos) => {
          const repos: McpReposAccess = {
            ...rawRepos,
            runtimeTelemetryHub: rawRepos.runtimeTelemetryHub ?? this.runtimeTelemetryHub,
            uiControlBridge: rawRepos.uiControlBridge ?? this.uiControlBridge,
            agentUndoJournal: rawRepos.agentUndoJournal ?? this.agentUndoJournal
          }
          if (!isSecurityContextIntact(controller, { requireFullControl: true })) {
            throw new McpPolicyError(
              'LOCKED_OR_REVOKED',
              'MCP write aborted due to vault lock or security context change',
              'blocked'
            )
          }
          if (
            typedToolName !== 'undo_last_agent_action' &&
            repos.uiControlBridge?.isTakeoverPaused()
          ) {
            throw new McpPolicyError(
              'AGENT_TAKEOVER_PAUSED',
              `Blocked ${typedToolName}: agent takeover is paused; resume takeover before executing write or UI-control actions`,
              'blocked'
            )
          }

          const isDryRunPreview =
            (typedToolName === 'manage_asset_or_account' ||
              typedToolName === 'batch_repair_ledger') &&
            safeArgs.dryRun === true
          const isNonSqlMutation =
            typedToolName === 'create_verified_backup' ||
            typedToolName === 'trigger_market_sync' ||
            typedToolName === 'navigate_desktop_ui' ||
            typedToolName === 'switch_quote_source' ||
            typedToolName === 'undo_last_agent_action' ||
            isDryRunPreview

          if (!isNonSqlMutation) {
            capturedBackupPath = await this.ensurePreWriteBackup(repos, typedToolName, false)
          }

          if (!isSecurityContextIntact(controller, { requireFullControl: true })) {
            throw new McpPolicyError(
              'LOCKED_OR_REVOKED',
              'MCP write aborted due to vault lock or security context change',
              'blocked'
            )
          }

          const capturesLedgerUndoSnapshot =
            !isNonSqlMutation &&
            typedToolName !== 'batch_repair_ledger' &&
            typedToolName !== 'manage_paper_execution'
          if (capturesLedgerUndoSnapshot && repos.agentUndoJournal) {
            // Note: `batch_repair_ledger` owns its own pre-validation, snapshot capture,
            // mid-batch atomic rollback, and unused-snapshot discard inside `executeSafeRepairBatch`;
            // `manage_paper_execution` writes exclusively to isolated paper-execution*.db.
            const snap = repos.agentUndoJournal.captureBeforeMutation({
              toolName: typedToolName,
              actorLabel: 'MCP Agent',
              summaryZh: `MCP 执行 ${typedToolName}`,
              summaryEn: `MCP executed ${typedToolName}`
            })
            capturedUndoEntryId = snap.entryId
          }

          const uiBridge = repos.uiControlBridge
          if (!isDryRunPreview) {
            uiBridge?.beginTask({
              actorLabel: 'MCP Agent',
              taskZh: `正在执行 ${typedToolName}`,
              taskEn: `Running ${typedToolName}`
            })
          }

          let toolSucceeded = false
          const preCapturedUndoId = capturedUndoEntryId
          try {
            if (isV2Write) {
              const v2Res = await executeMcpV2WriteTool(
                typedToolName,
                safeArgs,
                repos,
                accessModeSnapshot,
                capturedBackupPath,
                {
                  nowProvider: this.nowProvider,
                  undoEntryId: capturedUndoEntryId
                }
              )
              if (v2Res.backupPath !== undefined) {
                capturedBackupPath = v2Res.backupPath
              }
              auditSummary = v2Res.summary
              didMutateLedger = v2Res.mutatedLedger === true
              affectedEventIds = v2Res.affectedEventIds ?? []
              if (!didMutateLedger) {
                if (preCapturedUndoId && typedToolName !== 'batch_repair_ledger') {
                  try {
                    repos.agentUndoJournal?.discardEntry(preCapturedUndoId)
                  } catch {
                    // Best-effort cleanup when a v2 write tool returns without mutating the ledger
                  }
                }
                capturedUndoEntryId = null
              } else if (v2Res.undoEntryId !== undefined) {
                capturedUndoEntryId = v2Res.undoEntryId
              }
              if (didMutateLedger && typedToolName !== 'undo_last_agent_action') {
                if (!isSecurityContextIntact(controller, { requireFullControl: true })) {
                  throw new McpPolicyError(
                    'LOCKED_OR_REVOKED',
                    'MCP write aborted due to vault lock or security context change',
                    'blocked'
                  )
                }
                repos.onLedgerMutated?.({
                  reason: typedToolName,
                  source: 'mcp',
                  undoEntryId: capturedUndoEntryId,
                  affectedEventIds
                })
                if (!this.uiControlBridge) {
                  this.broadcastSseEvent('ledger_mutated', {
                    reason: typedToolName,
                    source: 'mcp',
                    ledgerGeneration: this.guard.getLedgerGeneration(),
                    undoEntryId: capturedUndoEntryId,
                    affectedEventIds,
                    mutatedAt: this.nowProvider().toISOString()
                  })
                }
              }
              toolSucceeded = true
              return v2Res.data
            }

            const writeRes = await executeMcpWriteTool(
              typedToolName as McpWriteToolName,
              safeArgs,
              repos,
              accessModeSnapshot,
              capturedBackupPath,
              {
                nowProvider: this.nowProvider,
                onBackupCreated: (createdPath) => {
                  this.lastPreWriteBackupAtMs = this.nowProvider().getTime()
                  this.lastPreWriteBackupPath = createdPath
                  this.lastPreWriteBackupLedgerGen = this.guard.getLedgerGeneration()
                }
              }
            )
            if (writeRes.backupPath !== undefined) {
              capturedBackupPath = writeRes.backupPath
            }
            auditSummary = writeRes.summary
            didMutateLedger =
              !isNonSqlMutation &&
              typedToolName !== 'manage_paper_execution' &&
              writeRes.data.available !== false
            if (!didMutateLedger && capturedUndoEntryId) {
              try {
                repos.agentUndoJournal?.discardEntry(capturedUndoEntryId)
              } catch {
                // Best-effort cleanup when a v1 write tool returns without mutating the ledger
              }
              capturedUndoEntryId = null
            }
            if (didMutateLedger) {
              if (!isSecurityContextIntact(controller, { requireFullControl: true })) {
                throw new McpPolicyError(
                  'LOCKED_OR_REVOKED',
                  'MCP write aborted due to vault lock or security context change',
                  'blocked'
                )
              }
              repos.onLedgerMutated?.({
                reason: typedToolName,
                source: 'mcp',
                undoEntryId: capturedUndoEntryId
              })
              if (!this.uiControlBridge) {
                this.broadcastSseEvent('ledger_mutated', {
                  reason: typedToolName,
                  source: 'mcp',
                  ledgerGeneration: this.guard.getLedgerGeneration(),
                  undoEntryId: capturedUndoEntryId,
                  mutatedAt: this.nowProvider().toISOString()
                })
              }
            }
            toolSucceeded = true
            return capturedUndoEntryId
              ? { ...writeRes.data, undoEntryId: capturedUndoEntryId }
              : writeRes.data
          } catch (writeErr) {
            if (capturedUndoEntryId && !didMutateLedger && typedToolName !== 'batch_repair_ledger') {
              try {
                repos.agentUndoJournal?.discardEntry(capturedUndoEntryId)
              } catch {
                // Best-effort cleanup of unused pre-mutation snapshot on failed write
              }
              capturedUndoEntryId = null
            }
            throw writeErr
          } finally {
            if (!isDryRunPreview && (typedToolName !== 'undo_last_agent_action' || !toolSucceeded)) {
              uiBridge?.completeTask(
                toolSucceeded && didMutateLedger && capturedUndoEntryId
                  ? {
                      lastUndoEntryId: capturedUndoEntryId,
                      lastUndoSummaryZh: auditSummary,
                      lastUndoSummaryEn: auditSummary
                    }
                  : undefined
              )
            }
          }
        })

        if (
          !isSecurityContextIntact(controller, {
            allowLedgerGenerationChange: allowLedgerGenChange || didMutateLedger,
            requireFullControl: true
          })
        ) {
          this.blockedByLockCount += 1
          this.appendActionAudit({
            toolName: typedToolName,
            accessMode: accessModeSnapshot,
            category: 'write',
            outcome: 'blocked',
            summary: `Suppressed ${typedToolName} due to mid-flight lock or revocation`,
            backupPath: capturedBackupPath
          })
          return failResult(
            'LOCKED_OR_REVOKED',
            'MCP response suppressed due to mid-flight lock, profile switch, or revocation'
          )
        }

        this.lastRequestAt = this.nowProvider().toISOString()
        this.appendActionAudit({
          toolName: typedToolName,
          accessMode: accessModeSnapshot,
          category: 'write',
          outcome: 'allowed',
          summary: auditSummary,
          backupPath: capturedBackupPath
        })
        return { ok: true, data: payload }
      }

      // 3. High-Risk Destructive Tools (2 tools, full_control + Desktop Popup Approval Gate!)
      const plan = prepareMcpDestructivePlan(typedToolName as McpDestructiveToolName, safeArgs)
      const { record: approvalRecord, promise: approvalPromise } =
        this.approvalManager.requestApproval({
          toolName: plan.toolName,
          actionSummary: plan.actionSummary,
          impactDetail: plan.impactDetail,
          riskLevel: plan.riskLevel
        })

      const onAbort = (): void => {
        this.approvalManager.cancelApproval(approvalRecord.approvalId)
      }
      controller.signal.addEventListener('abort', onAbort, { once: true })

      // Fallback lock monitor ONLY when guard does not expose onLockStateChanged (e.g. minimal mocks)
      let lockPollTimer: ReturnType<typeof setInterval> | null = null
      if (!this.hasGuardLockListener) {
        lockPollTimer = setInterval(() => {
          if (!isSecurityContextIntact(controller, { requireFullControl: true })) {
            this.approvalManager.cancelApproval(approvalRecord.approvalId)
          }
        }, 25)
        if (typeof (lockPollTimer as NodeJS.Timeout).unref === 'function') {
          ;(lockPollTimer as NodeJS.Timeout).unref()
        }
      }

      let decision: Exclude<McpApprovalStatus, 'pending'>
      try {
        decision = await approvalPromise
      } finally {
        controller.signal.removeEventListener('abort', onAbort)
        if (lockPollTimer) {
          clearInterval(lockPollTimer)
          lockPollTimer = null
        }
      }

      if (decision === 'rejected') {
        this.appendActionAudit({
          toolName: typedToolName,
          accessMode: accessModeSnapshot,
          category: 'destructive',
          outcome: 'approval_rejected',
          summary: `User rejected ${plan.actionSummary}`
        })
        return failResult(
          'APPROVAL_REJECTED',
          `Destructive MCP action "${typedToolName}" was rejected by user`
        )
      }

      if (decision === 'expired') {
        this.appendActionAudit({
          toolName: typedToolName,
          accessMode: accessModeSnapshot,
          category: 'destructive',
          outcome: 'approval_timeout',
          summary: `Approval timed out for ${plan.actionSummary}`
        })
        return failResult(
          'APPROVAL_TIMEOUT',
          `Destructive MCP action "${typedToolName}" timed out waiting for desktop approval`
        )
      }

      // Bottom Line #2: If cancelled OR vault locked OR epoch/token/mode changed while waiting -> ABORT!
      if (
        decision === 'cancelled' ||
        !isSecurityContextIntact(controller, { requireFullControl: true })
      ) {
        this.blockedByLockCount += 1
        this.appendActionAudit({
          toolName: typedToolName,
          accessMode: accessModeSnapshot,
          category: 'destructive',
          outcome: 'blocked',
          summary: `Cancelled ${plan.actionSummary}: vault locked or security context changed`
        })
        return failResult(
          'LOCKED',
          `Destructive MCP action "${typedToolName}" cancelled because vault locked or permissions changed`
        )
      }

      // Approved & verified intact: ALWAYS create a fresh pre-write backup FIRST, then execute!
      let destructiveBackupPath: string | null = null
      let destructiveSummary = `Approved & executed ${plan.actionSummary}`
      const allowLedgerGenChange = typedToolName === 'destructive_restore_or_reset'

      const payload = await this.withAuthorizedRepos(async (repos) => {
        if (!isSecurityContextIntact(controller, { requireFullControl: true })) {
          throw new McpPolicyError(
            'LOCKED',
            'Vault locked before destructive execution',
            'blocked'
          )
        }
        if ((repos.uiControlBridge ?? this.uiControlBridge)?.isTakeoverPaused()) {
          throw new McpPolicyError(
            'AGENT_TAKEOVER_PAUSED',
            `Blocked ${typedToolName}: agent takeover is paused; destructive execution aborted`,
            'blocked'
          )
        }

        destructiveBackupPath = await this.ensurePreWriteBackup(repos, typedToolName, true)

        if (!isSecurityContextIntact(controller, { requireFullControl: true })) {
          throw new McpPolicyError(
            'LOCKED',
            'Vault locked after pre-write backup; destructive execution aborted',
            'blocked'
          )
        }

        const execRes = await executeMcpDestructiveTool(
          plan,
          repos,
          accessModeSnapshot,
          destructiveBackupPath
        )
        destructiveSummary = execRes.summary
        if (
          !isSecurityContextIntact(controller, {
            allowLedgerGenerationChange: allowLedgerGenChange,
            requireFullControl: true
          })
        ) {
          throw new McpPolicyError(
            'LOCKED',
            'Destructive MCP response suppressed due to vault lock or permission revocation',
            'blocked'
          )
        }
        repos.onLedgerMutated?.({
          reason: typedToolName,
          source: 'mcp'
        })
        return execRes.data
      })

      if (
        !isSecurityContextIntact(controller, {
          allowLedgerGenerationChange: true,
          requireFullControl: true
        })
      ) {
        this.blockedByLockCount += 1
        this.appendActionAudit({
          toolName: typedToolName,
          accessMode: accessModeSnapshot,
          category: 'destructive',
          outcome: 'blocked',
          summary: `Suppressed ${plan.actionSummary}: vault locked or context revoked`,
          backupPath: destructiveBackupPath
        })
        return failResult(
          'LOCKED',
          'Destructive MCP response suppressed due to vault lock or permission revocation'
        )
      }

      this.lastRequestAt = this.nowProvider().toISOString()
      this.appendActionAudit({
        toolName: typedToolName,
        accessMode: accessModeSnapshot,
        category: 'destructive',
        outcome: 'approval_approved',
        summary: destructiveSummary,
        backupPath: destructiveBackupPath
      })
      return { ok: true, data: payload }
    } catch (err) {
      if (err instanceof McpPolicyError) {
        if (err.code === 'LOCKED' || err.code === 'LOCKED_OR_REVOKED') {
          this.blockedByLockCount += 1
        }
        this.appendActionAudit({
          toolName: typedToolName,
          accessMode: accessModeSnapshot,
          category,
          outcome: err.auditOutcome,
          summary: `${typedToolName}: ${err.message}`
        })
        return failResult(err.code, err.message)
      }
      const errCode =
        err && typeof err === 'object' && typeof (err as { code?: unknown }).code === 'string'
          ? (err as { code: string }).code
          : null
      if (errCode === 'AGENT_TAKEOVER_PAUSED') {
        const pausedMsg = err instanceof Error ? err.message : 'Agent takeover is paused'
        this.appendActionAudit({
          toolName: typedToolName,
          accessMode: accessModeSnapshot,
          category,
          outcome: 'blocked',
          summary: `${typedToolName}: ${pausedMsg}`
        })
        return failResult('AGENT_TAKEOVER_PAUSED', pausedMsg)
      }
      if (errCode === 'FORBIDDEN_OPERATION' || errCode === 'MCP_POLICY_VIOLATION') {
        const policyMsg = err instanceof Error ? err.message : 'Forbidden broker operation rejected by Plan A policy'
        this.appendActionAudit({
          toolName: typedToolName,
          accessMode: accessModeSnapshot,
          category,
          outcome: 'blocked',
          summary: `${typedToolName}: ${policyMsg}`
        })
        return failResult('MCP_POLICY_VIOLATION', policyMsg)
      }
      if (!isSecurityContextIntact(controller, { allowLedgerGenerationChange: allowLedgerGenChangeForTool })) {
        this.blockedByLockCount += 1
        const code = category === 'destructive' ? 'LOCKED' : 'LOCKED_OR_REVOKED'
        if (category !== 'read' || isBrokerReadTool) {
          this.appendActionAudit({
            toolName: typedToolName,
            accessMode: accessModeSnapshot,
            category,
            outcome: 'blocked',
            summary: `${typedToolName} aborted due to lock or permission revocation`
          })
        }
        return failResult(code, 'MCP request aborted due to lock or permission revocation')
      }
      const message = err instanceof Error ? err.message : 'MCP tool execution failed'
      if (category !== 'read' || isBrokerReadTool) {
        this.appendActionAudit({
          toolName: typedToolName,
          accessMode: accessModeSnapshot,
          category,
          outcome: 'error',
          summary: `${typedToolName} failed: ${message}`
        })
      }
      return failResult('INTERNAL_ERROR', message)
    } finally {
      this.activeRequests = Math.max(0, this.activeRequests - 1)
      this.inFlightControllers.delete(controller)
    }
  }

  // -------------------------------------------------------------------------
  // Optional Loopback-Only HTTP Server (`127.0.0.1` strictly)
  // -------------------------------------------------------------------------

  private isRateLimited(): boolean {
    const nowMs = this.nowProvider().getTime()
    const cutoff = nowMs - 60_000
    while (this.rateWindowTimestamps.length > 0 && this.rateWindowTimestamps[0] < cutoff) {
      this.rateWindowTimestamps.shift()
    }
    if (this.rateWindowTimestamps.length >= MCP_HTTP_RATE_LIMIT_PER_MINUTE) {
      return true
    }
    this.rateWindowTimestamps.push(nowMs)
    return false
  }

  private async startHttpServer(): Promise<void> {
    if (!this.httpToken) {
      this.httpToken = crypto.randomBytes(32).toString('base64url')
    }

    const server = http.createServer((req, res) => {
      void this.handleHttpRequest(req, res)
    })

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(this.config.httpPort, '127.0.0.1', () => {
        server.removeListener('error', reject)
        const addr = server.address()
        this.boundHttpPort =
          addr && typeof addr === 'object' ? addr.port : this.config.httpPort
        resolve()
      })
    })
    this.httpServer = server
  }

  private async stopHttpServer(): Promise<void> {
    this.closeAllSseClients()
    const srv = this.httpServer
    this.httpServer = null
    this.boundHttpPort = null
    if (!srv) return
    await new Promise<void>((resolve) => {
      srv.close(() => resolve())
    })
  }

  private async handleHttpRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse
  ): Promise<void> {
    const sendJson = (status: number, body: unknown): void => {
      const payload = JSON.stringify(body)
      res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff'
      })
      res.end(payload)
    }

    // 1. Reject cross-origin browser requests unconditionally
    if (req.headers.origin !== undefined) {
      sendJson(403, { error: 'FORBIDDEN_ORIGIN', message: 'Cross-origin requests are rejected' })
      return
    }

    // 2. Strict Host header check (prevents DNS rebinding)
    const hostHeader = (req.headers.host ?? '').toLowerCase()
    const expectedPort = this.boundHttpPort ?? this.config.httpPort
    const validHosts = new Set([`127.0.0.1:${expectedPort}`, `localhost:${expectedPort}`])
    if (!validHosts.has(hostHeader)) {
      sendJson(403, { error: 'FORBIDDEN_HOST', message: `Invalid Host header "${hostHeader}"` })
      return
    }

    // 3. Constant-time Bearer token auth
    const authHeader = req.headers.authorization ?? ''
    const bearerMatch = /^Bearer\s+(.+)$/i.exec(authHeader)
    const providedToken = bearerMatch?.[1]?.trim() ?? ''
    if (!this.httpToken || !providedToken || !constantTimeTokenMatch(providedToken, this.httpToken)) {
      sendJson(401, { error: 'UNAUTHORIZED', message: 'Valid Bearer token is required' })
      return
    }

    // 4. Per-minute rate limit (60 req/min)
    if (this.isRateLimited()) {
      sendJson(429, { error: 'RATE_LIMITED', message: 'MCP HTTP rate limit exceeded (60 req/min)' })
      return
    }

    // 4a. Loopback SSE stream (`GET /mcp/events`) — identical Origin/Host/Bearer/lock/killSwitch/ledgerRead enforcement
    if (req.method === 'GET' && req.url === '/mcp/events') {
      if (!this.config.enabled || this.config.killSwitchActive || this.guard.isLocked()) {
        this.blockedByLockCount += 1
        sendJson(423, {
          error: 'LOCKED_OR_REVOKED',
          message: 'MCP event stream is unavailable while disabled, kill-switched, or locked'
        })
        return
      }
      if (this.config.domainPermissions.ledgerRead !== true) {
        sendJson(403, {
          error: 'MCP_DOMAIN_DISABLED',
          message: 'MCP domain permission "ledgerRead" is disabled; event stream access denied'
        })
        return
      }
      if (this.sseClients.size >= 16) {
        sendJson(429, { error: 'TOO_MANY_STREAMS', message: 'Maximum concurrent SSE streams reached' })
        return
      }
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-store',
        Connection: 'keep-alive',
        'X-Content-Type-Options': 'nosniff'
      })
      res.flushHeaders?.()
      res.write(`: connected\n\n`)
      this.sseClients.add(res)
      if (!this.sseKeepaliveTimer) {
        this.sseKeepaliveTimer = setInterval(() => {
          if (
            !this.config.enabled ||
            this.config.killSwitchActive ||
            this.guard.isLocked() ||
            this.config.domainPermissions.ledgerRead !== true
          ) {
            this.closeAllSseClients()
            return
          }
          for (const client of Array.from(this.sseClients)) {
            if (client.writableEnded || client.destroyed) {
              this.sseClients.delete(client)
            } else {
              try {
                client.write(`: keepalive\n\n`)
              } catch {
                this.sseClients.delete(client)
              }
            }
          }
        }, 25_000)
        if (typeof (this.sseKeepaliveTimer as NodeJS.Timeout).unref === 'function') {
          ;(this.sseKeepaliveTimer as NodeJS.Timeout).unref()
        }
      }
      req.on('close', () => {
        this.sseClients.delete(res)
      })
      return
    }

    if (req.method !== 'POST' || (req.url !== '/mcp' && req.url !== '/')) {
      sendJson(404, { error: 'NOT_FOUND', message: 'Use POST /mcp or GET /mcp/events' })
      return
    }

    // 4b. Capture auth snapshot + ALL THREE epochs + register AbortController BEFORE awaiting body!
    if (!this.config.enabled || this.guard.isLocked()) {
      this.blockedByLockCount += 1
      sendJson(423, { error: 'LOCKED_OR_REVOKED', message: 'MCP bridge is disabled or application is locked' })
      return
    }
    const tokenSnapshot = this.httpToken
    const startSessionEpoch = this.guard.getEpoch()
    const startLedgerGen = this.guard.getLedgerGeneration()
    const startPermEpoch = this.permissionEpoch
    const accessModeSnapshot = this.config.accessMode
    const bodyController = new AbortController()
    this.inFlightControllers.add(bodyController)

    const isRequestStillAuthorized = (options?: {
      allowLedgerGenerationChange?: boolean
    }): { ok: true } | { ok: false; status: number; code: string; message: string } => {
      if (this.httpToken !== tokenSnapshot) {
        return { ok: false, status: 401, code: 'UNAUTHORIZED', message: 'Bearer token was rotated or revoked mid-request' }
      }
      if (
        bodyController.signal.aborted ||
        !this.config.enabled ||
        this.guard.isLocked() ||
        this.guard.getEpoch() !== startSessionEpoch ||
        (!options?.allowLedgerGenerationChange && this.guard.getLedgerGeneration() !== startLedgerGen) ||
        this.permissionEpoch !== startPermEpoch
      ) {
        return { ok: false, status: 423, code: 'LOCKED_OR_REVOKED', message: 'Session, ledger, or permission epoch changed mid-request' }
      }
      return { ok: true }
    }

    // 5. Read bounded JSON body (<= 64 KiB), aborting immediately on lock/revoke/rotation
    let rawBody = ''
    try {
      rawBody = await new Promise<string>((resolve, reject) => {
        const chunks: Buffer[] = []
        let total = 0
        let settled = false
        const fail = (err: Error): void => {
          if (settled) return
          settled = true
          cleanup()
          reject(err)
        }
        const onData = (chunk: Buffer): void => {
          total += chunk.length
          if (total > 64 * 1024) {
            fail(new Error('PAYLOAD_TOO_LARGE'))
            return
          }
          chunks.push(chunk)
        }
        const onEnd = (): void => {
          if (settled) return
          settled = true
          cleanup()
          resolve(Buffer.concat(chunks).toString('utf8'))
        }
        const onError = (err: Error): void => fail(err)
        const onAbort = (): void => {
          fail(new Error('REVOKED_MID_BODY'))
          try {
            req.destroy()
          } catch {
            // ignore
          }
        }
        const cleanup = (): void => {
          req.removeListener('data', onData)
          req.removeListener('end', onEnd)
          req.removeListener('error', onError)
          bodyController.signal.removeEventListener('abort', onAbort)
        }
        if (bodyController.signal.aborted) {
          onAbort()
          return
        }
        req.on('data', onData)
        req.on('end', onEnd)
        req.on('error', onError)
        bodyController.signal.addEventListener('abort', onAbort, { once: true })
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : ''
      if (msg === 'REVOKED_MID_BODY') {
        const authCheck = isRequestStillAuthorized()
        this.blockedByLockCount += 1
        if (!res.writableEnded) {
          sendJson(authCheck.ok ? 423 : authCheck.status, {
            error: authCheck.ok ? 'LOCKED_OR_REVOKED' : authCheck.code,
            message: authCheck.ok ? 'MCP request revoked while reading body' : authCheck.message
          })
        }
        return
      }
      if (!res.writableEnded) {
        sendJson(413, { error: 'PAYLOAD_TOO_LARGE', message: msg || 'Too large' })
      }
      return
    } finally {
      this.inFlightControllers.delete(bodyController)
    }

    // Re-validate auth & all three epochs immediately after body read (before ANY JSON-RPC dispatch)
    const postBodyAuth = isRequestStillAuthorized()
    if (!postBodyAuth.ok) {
      this.blockedByLockCount += 1
      sendJson(postBodyAuth.status, { error: postBodyAuth.code, message: postBodyAuth.message })
      return
    }

    let parsed: Record<string, unknown>
    try {
      parsed = JSON.parse(rawBody) as Record<string, unknown>
    } catch {
      sendJson(400, { error: 'INVALID_JSON', message: 'Malformed JSON body' })
      return
    }

    // JSON-RPC 2.0 protocol support
    if (parsed.jsonrpc === '2.0' && typeof parsed.method === 'string') {
      const id = parsed.id ?? null
      if (parsed.method === 'initialize') {
        sendJson(200, {
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: '2024-11-05',
            serverInfo: { name: 'gildstep-local-mcp', version: this.appVersion },
            capabilities: {
              tools: {},
              resources: { subscribe: true, listChanged: true }
            }
          }
        })
        return
      }
      if (parsed.method === 'ping') {
        sendJson(200, { jsonrpc: '2.0', id, result: {} })
        return
      }
      if (parsed.method === 'resources/list') {
        const resAuth = isRequestStillAuthorized()
        if (!resAuth.ok) {
          this.blockedByLockCount += 1
          sendJson(resAuth.status, { error: resAuth.code, message: resAuth.message })
          return
        }
        if (this.config.killSwitchActive) {
          sendJson(200, {
            jsonrpc: '2.0',
            id,
            error: { code: -32001, message: 'MCP_KILL_SWITCH_ACTIVE: MCP kill switch is active' }
          })
          return
        }
        sendJson(200, {
          jsonrpc: '2.0',
          id,
          result: {
            resources: listMcpResources()
          }
        })
        return
      }
      if (parsed.method === 'resources/read') {
        const resAuth = isRequestStillAuthorized()
        if (!resAuth.ok) {
          this.blockedByLockCount += 1
          sendJson(resAuth.status, { error: resAuth.code, message: resAuth.message })
          return
        }
        const params = (parsed.params ?? {}) as { uri?: string }
        const uri = typeof params.uri === 'string' ? params.uri.trim() : ''
        const readRes = await this.handleResourceRead(uri, { callerAuthOk: true })
        const postResAuth = isRequestStillAuthorized()
        if (!postResAuth.ok) {
          this.blockedByLockCount += 1
          sendJson(postResAuth.status, { error: postResAuth.code, message: postResAuth.message })
          return
        }
        if (!readRes.ok) {
          sendJson(200, {
            jsonrpc: '2.0',
            id,
            error: { code: -32001, message: `${readRes.error}: ${readRes.message}` }
          })
          return
        }
        sendJson(200, {
          jsonrpc: '2.0',
          id,
          result: {
            contents: [
              {
                uri: readRes.uri,
                mimeType: readRes.mimeType,
                text: JSON.stringify(readRes.data)
              }
            ]
          }
        })
        return
      }
      if (parsed.method === 'tools/list') {
        const listAuth = isRequestStillAuthorized()
        if (!listAuth.ok) {
          this.blockedByLockCount += 1
          sendJson(listAuth.status, { error: listAuth.code, message: listAuth.message })
          return
        }
        sendJson(200, {
          jsonrpc: '2.0',
          id,
          result: {
            tools: MCP_SUPPORTED_TOOLS.map((name) => ({
              name,
              description: `${MCP_TOOL_METADATA[name].description} (${accessModeSnapshot})`,
              inputSchema: MCP_TOOL_METADATA[name].inputSchema
            }))
          }
        })
        return
      }
      if (parsed.method === 'tools/call') {
        const callAuth = isRequestStillAuthorized()
        if (!callAuth.ok) {
          this.blockedByLockCount += 1
          sendJson(callAuth.status, { error: callAuth.code, message: callAuth.message })
          return
        }
        const params = (parsed.params ?? {}) as { name?: string; arguments?: Record<string, unknown> }
        const requestedToolName = String(params.name ?? '')
        const callRes = await this.handleToolCall(
          requestedToolName,
          params.arguments ?? {},
          { callerAuthOk: true }
        )
        const postCallAuth = isRequestStillAuthorized({
          allowLedgerGenerationChange:
            callRes.ok &&
            (requestedToolName === 'destructive_restore_or_reset' ||
              requestedToolName === 'undo_last_agent_action' ||
              requestedToolName === 'batch_repair_ledger')
        })
        if (!postCallAuth.ok) {
          this.blockedByLockCount += 1
          sendJson(postCallAuth.status, { error: postCallAuth.code, message: postCallAuth.message })
          return
        }
        if (!callRes.ok) {
          sendJson(200, {
            jsonrpc: '2.0',
            id,
            error: { code: -32001, message: `${callRes.error}: ${callRes.message}` }
          })
          return
        }
        sendJson(200, {
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: JSON.stringify(callRes.data) }],
            structuredContent: callRes.data
          }
        })
        return
      }
      sendJson(200, {
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: `Method not found: ${parsed.method}` }
      })
      return
    }

    // Direct tool invocation `{ tool, args }`
    const directAuth = isRequestStillAuthorized()
    if (!directAuth.ok) {
      this.blockedByLockCount += 1
      sendJson(directAuth.status, { error: directAuth.code, message: directAuth.message })
      return
    }
    const toolName = typeof parsed.tool === 'string' ? parsed.tool : ''
    const toolArgs =
      parsed.args && typeof parsed.args === 'object' && !Array.isArray(parsed.args)
        ? (parsed.args as Record<string, unknown>)
        : {}
    const result = await this.handleToolCall(toolName, toolArgs, { callerAuthOk: true })
    const postDirectAuth = isRequestStillAuthorized({
      allowLedgerGenerationChange:
        result.ok &&
        (toolName === 'destructive_restore_or_reset' ||
          toolName === 'undo_last_agent_action' ||
          toolName === 'batch_repair_ledger')
    })
    if (!postDirectAuth.ok) {
      this.blockedByLockCount += 1
      sendJson(postDirectAuth.status, { error: postDirectAuth.code, message: postDirectAuth.message })
      return
    }
    const errorStatus = result.ok
      ? 200
      : result.error === 'LOCKED_OR_REVOKED' ||
          result.error === 'LOCKED' ||
          result.error === 'MCP_KILL_SWITCH_ACTIVE' ||
          result.error === 'AGENT_TAKEOVER_PAUSED'
        ? 423
        : result.error === 'FORBIDDEN' ||
            result.error === 'DOMAIN_PERMISSION_DENIED' ||
            result.error === 'LIVE_DISPATCH_FORBIDDEN'
          ? 403
          : 400
    sendJson(errorStatus, result)
  }
}
