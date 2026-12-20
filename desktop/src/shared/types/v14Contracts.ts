// Shared v1.4.0 IPC Contract Types (Deep Analytics, Direct API Key, Weekly Patrol Brief,
// NL Quick Entry Drafts, Demo Sandbox, CSV Sample Templates, Strategy Tags, S3 & Cloud Sync).

import type {
  AgentApiKeyProtocol,
  AgentDataSharingMode,
  CurrencyCode,
  ImportPresetId,
  LocalAgentConfigRecord,
  Market,
  ViewScope
} from './domain'
import type {
  LumpSumVsDcaBucketInput,
  LumpSumVsDcaResult,
  MwrrVsTwrrResult,
  ThreeFactorAttributionResult,
  TwrrBenchmarkOverlayResult,
  V14DividendCalendarResult,
  V14StressScenarioInput,
  V14StressTestResult
} from '../engine/v14Analytics'
import type { AiWeeklyBriefV1 } from '../engine/weeklyBrief'
import type { NlQuickEntryDraftV1, NlQuickEntryEventType } from '../engine/nlQuickEntry'
import type { StrategyTagDefinition, StrategyTagsOverviewResult } from '../engine/strategyTags'

export type V14BenchmarkSymbol = '^GSPC' | '^NDX' | '000300.SH'
export type V14DividendTaxPresetId =
  | 'us_nra_30'
  | 'us_treaty_10'
  | 'hk_h_share_10'
  | 'cn_a_exempt_0'
  | 'custom'

// ---------------------------------------------------------------------------
// 1. Deep Investment Analytics (Section A)
// ---------------------------------------------------------------------------

export interface GetTwrrBenchmarkOverlayInput {
  scope?: ViewScope
  groupScopeKey?: string
  benchmarkSymbol?: V14BenchmarkSymbol
  fxAdjusted?: boolean
  startDate?: string
  endDate?: string
  refreshOnline?: boolean
}

export interface TwrrBenchmarkOverlayResponse {
  overlay: TwrrBenchmarkOverlayResult
  mwrr: MwrrVsTwrrResult
  benchmarkSource: 'live_fetched' | 'cached_local' | 'degraded_offline'
  degradedReason: string | null
  benchmarkPointsCount: number
}

export interface GetThreeFactorAttributionInput {
  scope?: ViewScope
  groupScopeKey?: string
  startDate?: string
  endDate?: string
}

export interface GetDividendCalendarV14Input {
  asOfDate?: string
  defaultTaxPreset?: V14DividendTaxPresetId
  customTaxRateBps?: number
}

export interface RunWhatIfStressInput {
  scenario: V14StressScenarioInput
  scope?: ViewScope
  groupScopeKey?: string
}

export interface SimulateLumpSumVsDcaInput {
  deployAmountBaseMinor: number
  monthsN: number
  feeBps?: number
  cashMonthlyReturnBps?: number
  buckets?: LumpSumVsDcaBucketInput[]
  monthlyReturnBpsByBucket?: Record<string, number>
  scope?: ViewScope
  groupScopeKey?: string
}

// ---------------------------------------------------------------------------
// 2. AI Smart Steward (Direct API Key, Weekly Patrol Brief, NL Quick Entry)
// ---------------------------------------------------------------------------

export interface SaveDirectApiKeyConfigIpcInput {
  apiKey?: string
  protocol?: AgentApiKeyProtocol
  baseUrl?: string
  model?: string
  dataSharingMode?: AgentDataSharingMode
  setAsPreferred?: boolean
}

export interface DirectApiKeyTestIpcResult {
  ok: boolean
  protocol: AgentApiKeyProtocol
  model: string
  latencyMs: number
  errorCode?: string | null
  message: string
}

export interface WeeklyPatrolScheduleIpcConfig {
  enabled: boolean
  dayOfWeek: number
  hourLocal: number
  lastRunAt: string | null
  updatedAt: string
}

export interface UpdateWeeklyPatrolScheduleIpcInput {
  enabled?: boolean
  dayOfWeek?: number
  hourLocal?: number
}

export interface RunWeeklyPatrolNowIpcInput {
  locale?: 'zh-CN' | 'en'
  emitToSync?: boolean
}

export interface RunWeeklyPatrolNowIpcResult {
  brief: AiWeeklyBriefV1
  syncedOpId: string | null
}

export interface ParseNlQuickEntryIpcInput {
  rawText: string
  referenceDate?: string
  defaultCurrency?: CurrencyCode
  useAiAssist?: boolean
}

export interface ParseNlQuickEntryIpcResult {
  drafts: NlQuickEntryDraftV1[]
  source: 'rule_parser' | 'ai_assisted'
  warnings: string[]
  requiresConfirmation: true
}

export interface ConfirmNlQuickEntryDraftIpcInput {
  draft: NlQuickEntryDraftV1
  accountId: string
  targetAccountId?: string | null
  cashAccountId?: string | null
  linkCashAccount?: boolean
  market?: Market
  name?: string
}

export interface ConfirmNlQuickEntryDraftIpcResult {
  committed: true
  eventId: string
  eventType: NlQuickEntryEventType
}

// ---------------------------------------------------------------------------
// 3. Physically Isolated Demo Sandbox Mode (Section C)
// ---------------------------------------------------------------------------

export interface DemoSandboxStatusIpc {
  active: boolean
  profile: 'real' | 'demo'
  demoDbPath: string
  demoDbExists: boolean
  seedVersion: 'demo_seed_v1'
  syncBlocked: boolean
  brokerBlocked: boolean
  autoBackupSuspended: boolean
}

export interface EnterDemoSandboxIpcInput {
  locale?: 'zh-CN' | 'en'
  demoAnchorDate?: string
}

export interface DemoSandboxTransitionIpcResult {
  status: DemoSandboxStatusIpc
  ledgerGeneration: number
}

// ---------------------------------------------------------------------------
// 4. CSV Sample Templates & Custom Strategy Tags / Goal Buckets (Section D)
// ---------------------------------------------------------------------------

export interface GetImportSampleCsvIpcInput {
  presetId: ImportPresetId
}

export interface GetImportSampleCsvIpcResult {
  presetId: ImportPresetId
  fileName: string
  csvContent: string
  description: string
}

export interface ListStrategyTagsIpcInput {
  scope?: ViewScope
  groupScopeKey?: string
}

export interface SetAssetStrategyTagsIpcInput {
  assetId: string
  strategyTags: string[]
  goalBucket?: string | null
}

export interface SetAssetStrategyTagsIpcResult {
  assetId: string
  strategyTags: string[]
  goalBucket: string | null
}

export interface UpsertCustomStrategyTagIpcInput {
  id?: string
  nameZh: string
  nameEn: string
  kind?: 'strategy' | 'goal_bucket'
  color?: string
}

export interface DeleteCustomStrategyTagIpcInput {
  tagId: string
}

// ---------------------------------------------------------------------------
// 5. Lower-Friction Encrypted Sync (S3-Compatible + Cloud Drive Auto-Detect)
// ---------------------------------------------------------------------------

export interface DesktopS3ConfigIpcRecord {
  enabled: boolean
  endpointUrl: string
  region: string
  bucket: string
  prefix: string
  addressingStyle: 'path' | 'virtual_host'
  accessKeyId: string
  hasSecretAccessKey: boolean
  safeStorageAvailable: boolean
}

export interface SaveDesktopS3ConfigIpcInput {
  enabled?: boolean
  endpointUrl?: string
  region?: string
  bucket?: string
  prefix?: string
  addressingStyle?: 'path' | 'virtual_host'
  accessKeyId?: string
  secretAccessKey?: string
  clearSecretAccessKey?: boolean
}

export interface DetectedCloudFolderIpcItem {
  provider: 'google_drive' | 'onedrive' | 'icloud' | 'dropbox'
  label: string
  rootPath: string
  suggestedSyncPath: string
  suggestedSnapshotFilePath: string
  syncFolderExists: boolean
  snapshotFileExists: boolean
}

export type SyncOverwriteDirectionIpc = 'push_overwrite_remote' | 'pull_overwrite_local'

export interface BrokerPartitionedAccountIpcInfo {
  id: string
  name: string
  institution: string
  accountType: string
  defaultCurrency: string
  isBrokerApiAccount: boolean
  brokerProviderHint: string | null
}

export interface SyncOverwritePolicySummaryIpc {
  syncMode: 'overwrite_snapshot'
  locked: true
  defaultSnapshotFileName: 'gildstep-sync-snapshot.gsenc'
  brokerApiAccountCount: number
  brokerApiAccounts: BrokerPartitionedAccountIpcInfo[]
  manualAccountCount: number
  manualAccounts: BrokerPartitionedAccountIpcInfo[]
  localTransactionCount: number
  isDemoMode: boolean
}

export interface SyncOverwritePreviewIpcInput {
  direction: SyncOverwriteDirectionIpc
  targetFolderPath?: string
  targetFilePath?: string
  passphrase: string
  locale?: 'zh-CN' | 'en'
}

export interface SyncOverwritePreviewIpcResult {
  syncMode: 'overwrite_snapshot'
  direction: SyncOverwriteDirectionIpc
  requiresConfirmation: true
  previewToken: string
  expiresAt: string
  targetFilePath: string
  remoteFileExists: boolean
  remoteReadableWithPassphrase: boolean
  remoteSnapshotId: string | null
  remoteSnapshotSha256: string | null
  remoteExportedAt: string | null
  remoteSourceDevice: string | null
  remoteAccountCount: number | null
  remoteAssetCount: number | null
  remoteTransactionCount: number | null
  localTimestamp: string
  localManualAccountCount: number
  localManualAssetCount: number
  localManualTransactionCount: number
  protectedBrokerApiAccountCount: number
  protectedBrokerApiAccounts: BrokerPartitionedAccountIpcInfo[]
  warningTitle: string
  warningMessage: string
}

export interface SyncOverwriteExecuteIpcInput {
  direction: SyncOverwriteDirectionIpc
  targetFolderPath?: string
  targetFilePath?: string
  passphrase: string
  confirmedOverwrite: boolean
  previewToken?: string
  locale?: 'zh-CN' | 'en'
}

export interface SyncOverwriteExecutionIpcResult {
  syncMode: 'overwrite_snapshot'
  direction: SyncOverwriteDirectionIpc
  targetFilePath: string
  snapshotId: string
  snapshotSha256: string
  completedAt: string
  writtenAccountCount: number
  writtenAssetCount: number
  writtenTransactionCount: number
  preservedBrokerApiAccountCount: number
  preOverwriteBackupPath: string | null
}

export type DividendCalendarV14Result = V14DividendCalendarResult
export type WhatIfStressResult = V14StressTestResult
export type LumpSumVsDcaSimulationResult = LumpSumVsDcaResult

export type {
  AiWeeklyBriefV1,
  LocalAgentConfigRecord,
  NlQuickEntryDraftV1,
  StrategyTagDefinition,
  StrategyTagsOverviewResult,
  ThreeFactorAttributionResult,
  TwrrBenchmarkOverlayResult,
  V14DividendCalendarResult,
  V14StressScenarioInput,
  V14StressTestResult,
  LumpSumVsDcaBucketInput,
  LumpSumVsDcaResult
}
