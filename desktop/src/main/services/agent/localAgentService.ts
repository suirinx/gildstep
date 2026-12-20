// Local Agent CLI bridge (v0.7).
//
// Runs a locally installed agent CLI (agy / codex / main-approved custom binary)
// as a child process with `shell: false` and a strictly filtered environment,
// feeds the prompt through stdin (verified `agy 1.5.28` NDJSON stream-json protocol
// or Codex `-`), constrains output with a JSON schema file, validates the result
// with the shared strict parser, and hands it with an immutable per-run security
// context to an injected persistence callback. Per-run temp directories are always
// cleaned up AFTER child process tree termination completes.

import { randomUUID } from 'node:crypto'
import { getAppLocale, tShared, type AppLocale } from '../../../shared/i18n/core'
import { spawn as nodeSpawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import {
  DEFAULT_LOCAL_AGENT_CONFIG,
  RESEARCH_ARTIFACT_JSON_SCHEMA,
  buildDebateResearchArtifactJsonSchema,
  parseAndValidateResearchArtifact,
  resolveAgentPrivacyFlags,
  type AgentPromptScopeBinding
} from '../../../shared/engine/agentContext'
import {
  DEFAULT_OLLAMA_BASE_URL,
  OllamaLocalError,
  listLocalOllamaModels as listLocalOllamaModelsClient,
  runOllamaCompletion,
  validateLoopbackOllamaBaseUrl,
  type LoopbackHttpRequestFn
} from './ollamaLocalClient'
import {
  DEFAULT_DIRECT_API_KEY_CONFIG,
  DirectApiKeyError,
  clearEncryptedAiApiKey,
  hasEncryptedAiApiKey,
  readEncryptedAiApiKey,
  runDirectApiKeyCompletion,
  saveEncryptedAiApiKey,
  validateAiProviderBaseUrl,
  type DirectApiKeyFetchFn
} from './directApiKeyClient'
import type { SafeStorageLike } from '../ocr/ocrService'
import {
  DEFAULT_CONCENTRATION_LIMIT_PCT,
  MAX_BOUNDED_TOOL_RETRIES,
  deriveMultiLensSynthesisFromArtifact,
  enforceDegradedDataConfidenceGuardrail,
  evaluateAgentGuardrailConsistency,
  evaluateMultiLensDisagreementAndRiskOverride,
  evaluateReserveStatusFromCashMetrics,
  evaluateToolRetryGuardrail,
  redactStreamChunkForPrivacyMode,
  type AgentGuardrailAuditInput,
  type AgentGuardrailConsistency,
  type AgentGuardrailConsistencyResult,
  type AgentRunTelemetry,
  type AgentStreamEvent,
  type AgentStreamEventKind,
  type AgentStreamEventPhase,
  type AgentStreamListener,
  type GuardrailAuditableSignal,
  type MultiLensAction,
  type MultiLensArbitrationInput,
  type MultiLensDisagreementLevel,
  type MultiLensDisagreementPoint,
  type MultiLensOrigin,
  type MultiLensReserveStatus,
  type MultiLensRiskOverride,
  type MultiLensSynthesis,
  type PerSymbolArbitrationResult
} from '../../../shared/engine/agentTrajectoryRuntime'
import { normalizeInstrumentIdentity } from '../../../shared/engine/instrumentIdentity'
import {
  buildCrossAssetContextPure,
  formatCrossAssetContextForPrompt,
  type CrossAssetContextInput,
  type CrossAssetContextResult,
  type CrossAssetFactorSignal,
  type CrossAssetMacroRegime
} from '../../../shared/engine/crossAssetContext'
import {
  AGENT_API_KEY_PROTOCOLS,
  AGENT_DATA_SHARING_MODES,
  AGENT_PRIVACY_MODES,
  AGENT_PROVIDER_IDS,
  AGENT_TARGET_MODES,
  BINDABLE_AGENT_PROVIDER_IDS,
  CUSTOM_CLI_ARGS_PRESETS,
  MARKETS,
  STRATEGY_LENS_IDS,
  VIEW_SCOPES
} from '../../../shared/types/domain'
import type {
  AgentApiKeyProtocol,
  AgentDataSharingMode,
  AgentPrivacyMode,
  AgentProviderId,
  BindableAgentProviderId,
  BindClaudeCliResult,
  BindLocalAgentCliInput,
  BindLocalAgentCliResult,
  CustomCliArgsPreset,
  DetectedAgentProvider,
  LocalAgentConfigRecord,
  Market,
  OllamaModelsListResult,
  ProfileId,
  ResearchArtifactPayload,
  ResearchDebateRound,
  ResearchInvalidationTrigger,
  StrategyLensId,
  SymbolFollowUpResult,
  UpdateLocalAgentConfigInput,
  ViewScope
} from '../../../shared/types/domain'
import type {
  CancelLocalAgentRunInput,
  CancelLocalAgentRunResult,
  ImportManualAgentResultInput,
  RunLocalAgentAnalysisInput,
  RunLocalAgentAnalysisResult
} from '../../../shared/types/ipc'
import { DbEngineError } from '../../db/engine'

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

export {
  buildCrossAssetContextPure,
  deriveMultiLensSynthesisFromArtifact,
  evaluateAgentGuardrailConsistency,
  evaluateMultiLensDisagreementAndRiskOverride,
  evaluateReserveStatusFromCashMetrics,
  formatCrossAssetContextForPrompt,
  redactStreamChunkForPrivacyMode
}
export type {
  AgentGuardrailAuditInput,
  AgentGuardrailConsistency,
  AgentGuardrailConsistencyResult,
  AgentRunTelemetry,
  AgentStreamEvent,
  AgentStreamEventKind,
  AgentStreamEventPhase,
  AgentStreamListener,
  CrossAssetContextInput,
  CrossAssetContextResult,
  CrossAssetFactorSignal,
  CrossAssetMacroRegime,
  GuardrailAuditableSignal,
  MultiLensAction,
  MultiLensArbitrationInput,
  MultiLensDisagreementLevel,
  MultiLensDisagreementPoint,
  MultiLensOrigin,
  MultiLensReserveStatus,
  MultiLensRiskOverride,
  MultiLensSynthesis,
  PerSymbolArbitrationResult
}

export interface AgentAnalysisRiskContext {
  /** 3-state personal cash reserve status ('sufficient' | 'breached' | 'unknown'). */
  reserveStatus?: MultiLensReserveStatus
  reserveRedlineBreached?: boolean
  singlePositionWeightPct?: number | null
  /** Per-symbol portfolio weight map (%) keyed by normalized canonical identityKey. */
  positionWeightPctByKey?: Record<string, number>
  /** Optional per-symbol existing-holding lookup keyed by normalized canonical identityKey. */
  isExistingHoldingByKey?: Record<string, boolean>
  concentrationLimitPct?: number
  dataConfidence?: 'high' | 'medium' | 'low'
  isExistingHolding?: boolean
}

export type RunLocalAgentAnalysisExtendedInput = RunLocalAgentAnalysisInput & {
  /** Optional v1.7.0 precomputed cross-asset macro transmission context. */
  crossAssetContext?: CrossAssetContextResult | null
  /** Optional v1.7.0 raw cross-asset macro inputs (evaluated deterministically before prompt injection). */
  crossAssetInput?: CrossAssetContextInput | null
  /** When true, appends structured Multi-Lens (Bull/Bear/Risk) deliberation guidance to the prompt. */
  enableMultiLensGuidance?: boolean
  /** Optional v1.9.0 Bull vs Bear structured debate + invalidation trigger mode (gracefully optional). */
  debateMode?: boolean
  /** Optional deterministic risk constraints for Multi-Lens Risk Override arbitration. */
  riskContext?: AgentAnalysisRiskContext | null
}

export type ImportManualAgentResultExtendedInput = ImportManualAgentResultInput & {
  crossAssetContext?: CrossAssetContextResult | null
  crossAssetInput?: CrossAssetContextInput | null
  riskContext?: AgentAnalysisRiskContext | null
}

export type RunLocalAgentAnalysisResultWithTelemetry = RunLocalAgentAnalysisResult & {
  telemetry?: AgentRunTelemetry
  crossAssetContext?: CrossAssetContextResult
  multiLensSynthesis?: MultiLensSynthesis
}

export type SymbolFollowUpResultWithTelemetry = SymbolFollowUpResult & {
  telemetry?: AgentRunTelemetry
}

export type SpawnLike = typeof nodeSpawn

export interface AgentRunSecurityContext {
  readonly runId: string
  readonly expectedProfile: ProfileId
  readonly startSessionEpoch: number
  readonly startLedgerGen: number
  readonly startLedgerMutationRevision?: number
}

export interface BuildAgentPromptArgs {
  targetMode?: RunLocalAgentAnalysisInput['targetMode']
  scope: ViewScope
  groupScopeKey: string
  asOfDate?: string
  strategyLens: StrategyLensId
  includeAmounts: boolean
  privacyRatioOnly: boolean
  focusSymbols?: string[]
  target: AgentProviderId
}

export interface BuiltAgentPromptResult {
  combinedPrompt: string
  promptHash: string
  privacyMode: AgentPrivacyMode
  asOfDate: string
  scope: ViewScope
  groupScopeKey: string
  contextPackSummary: unknown
  /** Main-process-only scope binding & ratio-only reverse symbol map (never sent to Agent). */
  scopeBinding?: AgentPromptScopeBinding | null
  /** Optional list of degraded upstream data sources detected while building the context pack. */
  degradedDataSources?: string[]
  /** Optional v1.7.0 precomputed cross-asset macro transmission context. */
  crossAssetContext?: CrossAssetContextResult | null
  /** Optional v1.7.0 raw cross-asset macro inputs. */
  crossAssetInput?: CrossAssetContextInput | null
  /** Optional v1.7.0 portfolio/position risk constraints for Multi-Lens Risk Override. */
  riskContext?: AgentAnalysisRiskContext | null
}

export interface PersistAgentResultArgs {
  payload: ResearchArtifactPayload
  warnings: string[]
  provider: AgentProviderId
  modelLabel: string | null
  strategyLens: StrategyLensId
  scope: ViewScope
  groupScopeKey: string
  privacyMode: AgentPrivacyMode
  includeAmounts: boolean
  asOfDate: string
  rawResponseText: string | null
  promptHash: string
  contextPackSummary: unknown
  /** Optional focus-symbol allowlist enforced on persisted signals for watchlist_batch / single_symbol runs. */
  allowedFocusSymbols?: string[]
  /** Optional market-aware scope binding & ratio-only reverse symbol map (main-process only). */
  scopeBinding?: AgentPromptScopeBinding | null
  /** Immutable per-run security context captured when the single-flight slot was claimed (CLI runs). */
  runContext?: AgentRunSecurityContext | null
}

export interface LocalAgentServiceDeps {
  /** Config is stored at `<securityDir>/agent-config.json` (atomic tmp + rename). */
  securityDir: string
  /** Production uses the captured ledger's staging area so startup can clear interrupted runs. */
  tempRootDir?: string | ((profile: ProfileId) => string)
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  now?: () => Date
  spawnImpl?: SpawnLike
  fileExists?: (p: string) => boolean
  /** Optional hook invoked right after claiming the single-flight slot to snapshot immutable security context. */
  captureRunContext?: (runId: string) => AgentRunSecurityContext
  buildPrompt: (args: BuildAgentPromptArgs) => Promise<BuiltAgentPromptResult>
  persistResult: (args: PersistAgentResultArgs) => Omit<RunLocalAgentAnalysisResult, 'durationMs'>
  /** Optional real-time stream event hook invoked for analysis & follow-up runs. */
  onStreamEvent?: AgentStreamListener
  /** Optional throttle window (ms) for coalescing delta stream events (default 80ms; 0 disables throttling). */
  streamThrottleMs?: number
  /** Optional injectable loopback HTTP transport for Ollama tests. */
  ollamaRequestImpl?: LoopbackHttpRequestFn
  /** OS safeStorage used to encrypt/decrypt Direct API Key at rest (fail-closed if unavailable). */
  safeStorage?: SafeStorageLike | null
  /** Isolated HTTP fetch implementation (e.g. persist:ai-provider Electron session) for Direct API Key calls. */
  apiKeyFetchImpl?: DirectApiKeyFetchFn
}

export interface SaveDirectApiKeyConfigInput {
  apiKey?: string
  protocol?: AgentApiKeyProtocol
  baseUrl?: string
  model?: string
  dataSharingMode?: AgentDataSharingMode
  setAsPreferred?: boolean
}

export interface DirectApiKeyTestResult {
  ok: boolean
  protocol: AgentApiKeyProtocol
  model: string
  latencyMs: number
  errorCode?: string | null
  message: string
}

export interface RunLockedSymbolFollowUpInput {
  symbol: string
  market: Market
  question: string
  promptText: string
  privacyMode: AgentPrivacyMode
  provider?: AgentProviderId
  modelOverride?: string
  copyOnly?: boolean
  runId?: string
  degradedDataSources?: string[]
}

export interface LocalAgentService {
  getConfig(): LocalAgentConfigRecord
  updateConfig(input: UpdateLocalAgentConfigInput): LocalAgentConfigRecord
  /** Main-process-only approval of a custom CLI binary chosen via native OS dialog. */
  setApprovedCustomCli(filePath: string): LocalAgentConfigRecord
  /** Main-process-only clearing of the approved custom CLI binary. */
  clearApprovedCustomCli(): LocalAgentConfigRecord
  detectProviders(): Promise<DetectedAgentProvider[]>
  /** Queries strictly loopback-only local Ollama/LM Studio models (`127.0.0.1`/`localhost` ONLY). */
  listLocalOllamaModels(baseUrlOverride?: string): Promise<OllamaModelsListResult>
  /** Saves Direct API Key config (key sealed via OS safeStorage) and defaults dataSharingMode to 'full' unless explicitly 'redacted'. */
  saveDirectApiKeyConfig(input: SaveDirectApiKeyConfigInput): LocalAgentConfigRecord
  /** Clears encrypted Direct API Key from disk. */
  clearDirectApiKey(): LocalAgentConfigRecord
  /** Tests connectivity to the configured Direct API Key endpoint without leaking secrets. */
  testDirectApiKeyConnection(): Promise<DirectApiKeyTestResult>
  /** Executes a short JSON/text prompt via the configured Direct API Key or local Ollama provider (used for NL quick-entry assist). */
  runAuxiliaryPrompt?(args: {
    systemPrompt?: string
    userPrompt: string
    jsonMode?: boolean
    maxTokens?: number
    signal?: AbortSignal
  }): Promise<{ text: string; provider: AgentProviderId; model: string }>
  /** Safely probes a supported local CLI (claude / codex / agy) on trusted PATH and binds it when responsive. */
  bindProviderCli(input: BindLocalAgentCliInput): Promise<BindLocalAgentCliResult>
  /** Safely probes `claude` on trusted PATH and binds it as approved custom CLI when responsive. */
  bindDetectedClaudeCli(): Promise<BindClaudeCliResult>
  /** Subscribe to real-time stream events from local analysis & symbol follow-up runs. Returns unsubscribe fn. */
  subscribeStreamEvents(listener: AgentStreamListener): () => void
  runLocalAnalysis(
    input?: RunLocalAgentAnalysisExtendedInput
  ): Promise<RunLocalAgentAnalysisResultWithTelemetry>
  /** Executes strictly read-only, locked-symbol plain-text follow-up Q&A (never mutates ledger). */
  runLockedSymbolFollowUp(input: RunLockedSymbolFollowUpInput): Promise<SymbolFollowUpResultWithTelemetry>
  /** Alias for `runLockedSymbolFollowUp` matching IPC channel `agent:askSymbolFollowUp`. */
  askSymbolFollowUp(input: RunLockedSymbolFollowUpInput): Promise<SymbolFollowUpResultWithTelemetry>
  cancelRun(input?: CancelLocalAgentRunInput): CancelLocalAgentRunResult
  importManualResult(
    input: ImportManualAgentResultExtendedInput
  ): RunLocalAgentAnalysisResultWithTelemetry
  isRunning(): boolean
  isMarketCloseReminderEnabled(): boolean
  setMarketCloseReminderEnabled(enabled: boolean): LocalAgentConfigRecord
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

export const AGENT_CONFIG_FILE_NAME = 'agent-config.json'
export const AGENT_TEMP_DIR_PREFIX = 'gs-agent-'
export const AGENT_OUTPUT_BYTE_CAP = 4 * 1024 * 1024
export const AGENT_TIMEOUT_SECONDS_MIN = 15
export const AGENT_TIMEOUT_SECONDS_MAX = 600
export const AGENT_MAX_INTEL_HEADLINES_MAX = 50
export const AGENT_MAX_CONCURRENT_FOLLOWUPS = 2
export const FOLLOW_UP_ANSWER_MAX_CHARS = 16_000
export const DEFAULT_STREAM_THROTTLE_MS = 80
export const MAX_STREAM_CHUNK_CHARS = 2_048
export const MAX_STREAM_DELTA_EVENTS_PER_RUN = 200

const CLAUDE_CLI_DISPLAY_LABEL = 'Claude Code CLI'
const CLAUDE_BIN_BASENAME_PATTERN = /^claude(?:\.(?:exe|cmd|bat|ps1))?$/i

/**
 * Resolves the effective report provider for display/analytics while keeping
 * full read compatibility with historical Schema v9 rows that mapped native
 * `'claude'` runs to `'custom_cli'` with a `'Claude Code...'` modelLabel.
 */
export function resolveEffectiveReportProvider(
  provider: AgentProviderId,
  modelLabel?: string | null
): AgentProviderId {
  if (provider === 'custom_cli' && typeof modelLabel === 'string') {
    const trimmed = modelLabel.trim()
    if (/^Claude Code\b/i.test(trimmed)) return 'claude'
    if (/^Ollama\b/i.test(trimmed)) return 'ollama'
  }
  return provider
}

/**
 * Builds an optional, strictly privacy-redacted structured guidance block injecting
 * cross-asset macro transmission context and Bull / Bear / Risk deliberation instructions.
 * Under `privacy_ratio_only`, every emitted line is scrubbed through `redactStreamChunkForPrivacyMode`
 * so zero monetary amounts, account names, or secrets can ever enter the agent prompt.
 */
export function buildStructuredAnalysisGuidanceSuffix(args: {
  crossAssetContext?: CrossAssetContextResult | null
  riskContext?: AgentAnalysisRiskContext | null
  includeMultiLensGuidance?: boolean
  debateMode?: boolean
  privacyMode: AgentPrivacyMode
  locale?: AppLocale
}): string {
  const { crossAssetContext, riskContext, includeMultiLensGuidance, debateMode, privacyMode } = args
  if (!crossAssetContext && !riskContext && !includeMultiLensGuidance && !debateMode) {
    return ''
  }

  const locale = args.locale ?? getAppLocale()
  const isZh = locale === 'zh-CN'
  const sections: string[] = []

  if (crossAssetContext) {
    sections.push(formatCrossAssetContextForPrompt(crossAssetContext, locale))
  }

  if (includeMultiLensGuidance || debateMode || crossAssetContext || riskContext) {
    const limitPct =
      typeof riskContext?.concentrationLimitPct === 'number' &&
      Number.isFinite(riskContext.concentrationLimitPct) &&
      riskContext.concentrationLimitPct > 0
        ? riskContext.concentrationLimitPct
        : DEFAULT_CONCENTRATION_LIMIT_PCT

    const riskHints: string[] = []
    if (riskContext?.reserveStatus === 'breached' || riskContext?.reserveRedlineBreached === true) {
      riskHints.push(
        isZh
          ? '- 个人强制现金储备红线已触发：严禁输出买入/加仓动作，必须降级为持有/观望。'
          : '- Personal mandatory cash reserve redline is breached: veto any buy/add action and downgrade to hold/wait.'
      )
    } else if (riskContext?.reserveStatus === 'unknown') {
      riskHints.push(
        isZh
          ? '- 个人强制现金储备状态未知/无法核验（现金指标或汇率不完整）：在核验前严禁输出买入/加仓动作，须保守降级为持有/观望。'
          : '- Personal mandatory cash reserve status is unknown/unverified (incomplete cash metrics or missing FX): block any buy/add action and downgrade conservatively to hold/wait until verified.'
      )
    }
    if (
      typeof riskContext?.singlePositionWeightPct === 'number' &&
      Number.isFinite(riskContext.singlePositionWeightPct)
    ) {
      const pct = riskContext.singlePositionWeightPct.toFixed(1)
      if (riskContext.singlePositionWeightPct > limitPct) {
        riskHints.push(
          isZh
            ? `- 单一持仓集中度 ${pct}% 高于上限 ${limitPct}%：买入类动作须保守封顶为持有/观察减仓。`
            : `- Single-position concentration ${pct}% exceeds ${limitPct}% cap: cap bullish actions to hold/trim_or_watch.`
        )
      } else {
        riskHints.push(
          isZh
            ? `- 单一持仓集中度 ${pct}%（上限 ${limitPct}%）。`
            : `- Single-position concentration ${pct}% (cap ${limitPct}%).`
        )
      }
    }
    if (riskContext?.dataConfidence === 'low') {
      riskHints.push(
        isZh
          ? '- 上游数据置信度偏低：禁止 strong_buy 并将信号置信度限定为 low。'
          : '- Upstream data confidence is low: block strong_buy and cap signal confidence to low.'
      )
    }

    const multiLensBlock = isZh
      ? [
          '### 多视角博弈与风控纪律（多头 / 空头 / 风控三视角）',
          '- 多头视角（Bull Lens）：明确核心上涨逻辑、催化因素与技术/基本面共振依据。',
          '- 空头视角（Bear Lens）：主动挑战多头假设，列出估值、盈利、流动性或宏观传导反例。',
          '- 风控视角（Risk Lens）：若存在显著多空冲突，请如实保留风险提示；严守储备金红线、集中度上限与低置信度保守原则。',
          ...riskHints
        ].join('\n')
      : [
          '### Multi-Lens Deliberation & Risk Discipline (Bull / Bear / Risk)',
          '- Bull Lens: articulate the core upside catalysts, earnings quality, and trend confirmation.',
          '- Bear Lens: challenge the bull case directly with valuation, fundamental, liquidity, or macro headwinds.',
          '- Risk Lens: surface sharp disagreements transparently and strictly respect reserve redlines, concentration caps, and low-confidence conservatism.',
          ...riskHints
        ].join('\n')

    sections.push(multiLensBlock)
  }

  if (debateMode) {
    const debateBlock = isZh
      ? [
          '### 结构化多空辩论与失效触发条件（Debate Mode）',
          '- 请在 JSON 顶层填充可选字段 `debate`: `{ "bullCase": string[], "bearCase": string[], "riskOfficerVeto": string | null, "synthesisConclusion": string | null }`。',
          '- 请在 JSON 顶层及对应信号填充 `invalidationTriggers`: `[{ "symbol": string, "market": string | null, "direction": "below" | "above", "price": number | null, "currency": string | null, "conditionText": string }]`，以便用户一键转化为本地价格预警。',
          '- 若存在储备金红线/集中度/数据缺失硬约束，`riskOfficerVeto` 须明确给出风控否决理由。'
        ].join('\n')
      : [
          '### Structured Bull vs Bear Debate & Invalidation Triggers (Debate Mode)',
          '- Populate top-level JSON field `debate`: `{ "bullCase": string[], "bearCase": string[], "riskOfficerVeto": string | null, "synthesisConclusion": string | null }`.',
          '- Populate `invalidationTriggers`: `[{ "symbol": string, "market": string | null, "direction": "below" | "above", "price": number | null, "currency": string | null, "conditionText": string }]` so the user can convert concrete invalidation levels into local price alerts.',
          '- When reserve redlines, concentration caps, or degraded data constraints apply, state the explicit veto rationale in `riskOfficerVeto`.'
        ].join('\n')
    sections.push(debateBlock)
  }

  const combined = sections.join('\n\n')
  return redactStreamChunkForPrivacyMode(combined, privacyMode)
}

const STDERR_KEEP_BYTES = 64 * 1024
const STDERR_TAIL_CHARS = 400
const RAW_RESPONSE_KEEP_CHARS = 256 * 1024
const MANUAL_RAW_TEXT_MAX_CHARS = 2 * 1024 * 1024
const PROBE_TIMEOUT_MS = 5_000
const KILL_GRACE_MS = 3_000
const TASKKILL_TIMEOUT_MS = 3_000
const CLOSE_DRAIN_TIMEOUT_MS = 2_000
const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000
const MARKET_CLOSE_REMINDER_MINUTES = 15 * 60 + 15
const MODEL_OVERRIDE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,99}$/
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/
const ENVELOPE_KEYS = ['structured_output', 'result', 'response', 'text', 'output', 'content'] as const
const SHIM_EXTENSIONS = new Set(['.cmd', '.bat', '.ps1'])

const ALLOWED_CHILD_ENV_KEYS_LOWER = new Set([
  'path',
  'systemroot',
  'comspec',
  'temp',
  'tmp',
  'userprofile',
  'home',
  'appdata',
  'localappdata',
  'pathext',
  'http_proxy',
  'https_proxy',
  'no_proxy',
  'lang',
  'lc_all'
])

function agentText(key: string, params?: Record<string, unknown>): string {
  return tShared(getAppLocale(), 'agent:' + key, params)
}

const PROVIDER_DISPLAY_NAMES: Record<AgentProviderId, string> = {
  agy: 'Antigravity CLI (agy)',
  codex: 'Codex CLI',
  claude: CLAUDE_CLI_DISPLAY_LABEL,
  ollama: 'Local Ollama (127.0.0.1)',
  api_key: 'Direct API Key (HTTPS)',
  get custom_cli() { return agentText('cli_custom') },
  get manual_paste() { return agentText('cli_paste') }
}

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

function shanghaiParts(now: Date): { dateKey: string; weekday: number; minutes: number } {
  const shifted = new Date(now.getTime() + SHANGHAI_OFFSET_MS)
  const y = shifted.getUTCFullYear()
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0')
  const d = String(shifted.getUTCDate()).padStart(2, '0')
  return {
    dateKey: `${y}-${m}-${d}`,
    weekday: shifted.getUTCDay(),
    minutes: shifted.getUTCHours() * 60 + shifted.getUTCMinutes()
  }
}

/** Today's calendar date (YYYY-MM-DD) in Asia/Shanghai (fixed UTC+8, no DST). */
export function shanghaiDateKey(now: Date): string {
  return shanghaiParts(now).dateKey
}

/**
 * Pure gate for the once-per-day post-close research reminder: fires only on
 * Asia/Shanghai weekdays at or after 15:15 local time, when enabled, unlocked
 * and not already fired today.
 */
export function shouldFireMarketCloseReminder(args: {
  now: Date
  enabled: boolean
  locked: boolean
  lastFiredDate: string | null
}): { fire: boolean; todayKey: string } {
  const parts = shanghaiParts(args.now)
  const isWeekday = parts.weekday >= 1 && parts.weekday <= 5
  const fire =
    args.enabled &&
    !args.locked &&
    isWeekday &&
    parts.minutes >= MARKET_CLOSE_REMINDER_MINUTES &&
    args.lastFiredDate !== parts.dateKey
  return { fire, todayKey: parts.dateKey }
}

/**
 * Builds a minimal child-process environment keeping ONLY allowlisted OS / PATH / proxy
 * variables and stripping unrelated Electron or host secrets.
 */
export function buildMinimalChildEnv(sourceEnv: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const filtered: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(sourceEnv)) {
    if (value === undefined) continue
    if (ALLOWED_CHILD_ENV_KEYS_LOWER.has(key.toLowerCase())) {
      filtered[key] = value
    }
  }
  return filtered
}

function isAbsolutePathForPlatform(target: string, platform: NodeJS.Platform): boolean {
  return platform === 'win32' ? path.win32.isAbsolute(target) : path.posix.isAbsolute(target)
}

function basenameForPlatform(target: string, platform: NodeJS.Platform): string {
  return platform === 'win32' ? path.win32.basename(target) : path.posix.basename(target)
}

/**
 * Resolves an executable strictly from trusted absolute directories in `PATH`
 * (filtering out empty entries, `.`, `..`, and any relative directory so Windows
 * CWD hijacking is impossible). NEVER invokes `where.exe`.
 */
export function resolveExecutableInTrustedPath(
  names: string[],
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  fileExists: (p: string) => boolean
): string | null {
  const isWin = platform === 'win32'
  const rawPath = env.PATH ?? env.Path ?? env.path ?? ''
  const sep = isWin ? ';' : ':'
  const pathDirs = rawPath
    .split(sep)
    .map((entry) => entry.trim().replace(/^"(.*)"$/, '$1'))
    .filter((dir) => {
      if (!dir || dir === '.' || dir === '..') return false
      return isWin ? path.win32.isAbsolute(dir) : path.posix.isAbsolute(dir)
    })

  const isAbsoluteJoin = isWin ? path.win32.join : path.posix.join
  const candidates: string[] = []
  const pushCandidate = (dir: string, fileName: string): void => {
    const joined = isAbsoluteJoin(dir, fileName)
    candidates.push(joined)
    if (isWin && process.platform !== 'win32' && dir.startsWith('/')) {
      const posixJoined = path.posix.join(dir, fileName)
      if (posixJoined !== joined) candidates.push(posixJoined)
    }
  }
  for (const dir of pathDirs) {
    for (const name of names) {
      if (isWin && path.win32.extname(name) === '') {
        pushCandidate(dir, `${name}.exe`)
        pushCandidate(dir, `${name}.cmd`)
        pushCandidate(dir, `${name}.bat`)
        pushCandidate(dir, `${name}.ps1`)
      } else {
        pushCandidate(dir, name)
      }
    }
  }

  // Prefer native `.exe` over script shims on Windows
  const ranked = isWin
    ? [
        ...candidates.filter((c) => path.win32.extname(c).toLowerCase() === '.exe'),
        ...candidates.filter((c) => SHIM_EXTENSIONS.has(path.win32.extname(c).toLowerCase()))
      ]
    : candidates

  const seen = new Set<string>()
  for (const candidate of ranked) {
    const key = isWin ? candidate.toLowerCase() : candidate
    if (seen.has(key)) continue
    seen.add(key)
    if (fileExists(candidate)) return candidate
  }
  return null
}

/**
 * Locates the JavaScript entrypoint referenced by an npm `.cmd` / `.ps1` shim,
 * e.g. `"%dp0%\node_modules\@scope\pkg\bin\cli.js"` or `"$basedir/node_modules/pkg/bin/cli.js"`.
 */
export function parseNpmShimEntrypoint(shimText: string, shimDir: string): string | null {
  const pattern = /(?:%~?dp0%?|\$basedir)[\\/]+([^"'\r\n%$*]+?\.(?:c|m)?js)\b/gi
  let match: RegExpExecArray | null
  while ((match = pattern.exec(shimText)) !== null) {
    const rel = match[1]
    if (!rel) continue
    const segments = rel.split(/[\\/]+/).filter((s) => s.length > 0)
    if (segments.length === 0 || segments.includes('..')) continue
    return path.join(shimDir, ...segments)
  }
  return null
}

/**
 * Builds the verified `agy 1.5.28` NDJSON stdin payload (pure UTF-8, NO BOM, ZERO prompt in argv).
 */
export function buildAgyStreamJsonStdin(prompt: string): string {
  return `${JSON.stringify({ event: 'user', message: { content: prompt } })}\n`
}

/**
 * Parses `agy 1.5.28` `--output-format stream-json` NDJSON output (and falls back to
 * single-object JSON envelope parsing for compatibility).
 */
export function parseAgyStreamJsonOutput(stdoutText: string): {
  text: string
  modelLabel: string | null
  isError: boolean
} {
  const lines = stdoutText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0)

  let lastResultObj: Record<string, unknown> | null = null
  let lastModelLabel: string | null = null

  for (const line of lines) {
    if (!line.startsWith('{') || !line.endsWith('}')) continue
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch {
      continue
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue
    const obj = parsed as Record<string, unknown>
    if (typeof obj.model === 'string' && obj.model.trim()) {
      lastModelLabel = obj.model.trim()
    }
    if (obj.event === 'result' || obj.type === 'result') {
      lastResultObj = obj
    }
  }

  if (lastResultObj) {
    const modelLabel =
      typeof lastResultObj.model === 'string' && lastResultObj.model.trim()
        ? lastResultObj.model.trim()
        : lastModelLabel
    const statusStr = typeof lastResultObj.status === 'string' ? lastResultObj.status.toUpperCase() : ''
    const isError =
      statusStr === 'ERROR' ||
      lastResultObj.is_error === true ||
      (lastResultObj.error !== undefined && lastResultObj.error !== null && lastResultObj.error !== false)

    if (isError) {
      const errVal = lastResultObj.error ?? lastResultObj.message ?? lastResultObj.response ?? ''
      const errText =
        typeof errVal === 'string'
          ? errVal
          : errVal && typeof errVal === 'object'
            ? JSON.stringify(errVal)
            : String(errVal)
      return { text: errText, modelLabel, isError: true }
    }

    const resp = lastResultObj.response ?? lastResultObj.result ?? lastResultObj.output ?? lastResultObj.text
    if (typeof resp === 'string' && resp.trim()) {
      return { text: resp, modelLabel, isError: false }
    }
    if (resp && typeof resp === 'object') {
      return { text: JSON.stringify(resp), modelLabel, isError: false }
    }
    return { text: JSON.stringify(lastResultObj), modelLabel, isError: false }
  }

  return unwrapAgentEnvelope(stdoutText)
}

/**
 * Unwraps an agent CLI JSON envelope (`{ result | response | text | output | content }`)
 * and returns the text that should contain the research artifact JSON.
 */
export function unwrapAgentEnvelope(stdoutText: string): {
  text: string
  modelLabel: string | null
  isError: boolean
} {
  const trimmed = stdoutText.trim()
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    return { text: trimmed, modelLabel: null, isError: false }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { text: trimmed, modelLabel: null, isError: false }
  }
  const obj = parsed as Record<string, unknown>
  const modelLabel = typeof obj.model === 'string' && obj.model.trim() ? obj.model.trim() : null
  const isError =
    obj.is_error === true ||
    (typeof obj.status === 'string' && obj.status.toUpperCase() === 'ERROR')
  if ('title' in obj && 'summary' in obj) {
    return { text: trimmed, modelLabel, isError }
  }
  for (const key of ENVELOPE_KEYS) {
    const value = obj[key]
    if (typeof value === 'string' && value.trim()) {
      return { text: value, modelLabel, isError }
    }
    if (value && typeof value === 'object') {
      return { text: JSON.stringify(value), modelLabel, isError }
    }
  }
  if (isError) {
    const errVal = obj.error ?? obj.message
    if (typeof errVal === 'string' && errVal.trim()) {
      return { text: errVal, modelLabel, isError }
    }
    if (errVal && typeof errVal === 'object') {
      return { text: JSON.stringify(errVal), modelLabel, isError }
    }
  }
  return { text: trimmed, modelLabel, isError }
}

function extractTextFromStructuredContent(value: unknown): string {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) {
    const parts: string[] = []
    for (const item of value) {
      if (typeof item === 'string') {
        parts.push(item)
      } else if (item && typeof item === 'object' && !Array.isArray(item)) {
        const block = item as Record<string, unknown>
        if (typeof block.text === 'string') {
          parts.push(block.text)
        } else if (typeof block.content === 'string') {
          parts.push(block.content)
        }
      }
    }
    return parts.join('')
  }
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>
    if (obj.delta && typeof obj.delta === 'object' && !Array.isArray(obj.delta)) {
      const deltaText = extractTextFromStructuredContent((obj.delta as Record<string, unknown>).text)
      if (deltaText) return deltaText
    }
    if (obj.content !== undefined) {
      const contentText = extractTextFromStructuredContent(obj.content)
      if (contentText) return contentText
    }
    if (typeof obj.text === 'string') return obj.text
  }
  return ''
}

/**
 * Extracts plain-text/markdown follow-up Q&A output from local CLI stdout.
 * Handles `agy` NDJSON stream-json result & assistant/delta chunks as well as
 * single JSON envelopes or raw plain-text stdout from `codex` / `custom_cli`.
 */
export function extractFollowUpAnswerText(
  provider: AgentProviderId,
  rawText: string
): { text: string | null; isError: boolean; errorText: string | null } {
  const trimmed = rawText.trim()
  if (!trimmed) return { text: null, isError: false, errorText: null }

  if (provider === 'agy') {
    const lines = trimmed
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0)

    let parsedAnyJson = false
    let lastResultObj: Record<string, unknown> | null = null
    const assistantChunks: string[] = []

    for (const line of lines) {
      if (!line.startsWith('{') || !line.endsWith('}')) continue
      let parsed: unknown
      try {
        parsed = JSON.parse(line)
      } catch {
        continue
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue
      parsedAnyJson = true
      const obj = parsed as Record<string, unknown>
      const eventOrType =
        typeof obj.event === 'string'
          ? obj.event
          : typeof obj.type === 'string'
            ? obj.type
            : ''

      if (eventOrType === 'result') {
        lastResultObj = obj
        continue
      }

      if (
        eventOrType === 'content_block_delta' ||
        eventOrType === 'delta' ||
        eventOrType === 'assistant_text'
      ) {
        const chunk = extractTextFromStructuredContent(obj.delta ?? obj.text ?? obj.content)
        if (chunk) assistantChunks.push(chunk)
        continue
      }

      const msgObj =
        obj.message && typeof obj.message === 'object' && !Array.isArray(obj.message)
          ? (obj.message as Record<string, unknown>)
          : null
      const isAssistantEvent =
        eventOrType === 'assistant' ||
        obj.role === 'assistant' ||
        (msgObj !== null && msgObj.role === 'assistant')
      if (isAssistantEvent) {
        const chunk = extractTextFromStructuredContent(
          msgObj?.content ?? obj.content ?? obj.text ?? obj.delta
        )
        if (chunk) assistantChunks.push(chunk)
      }
    }

    if (lastResultObj) {
      const statusStr =
        typeof lastResultObj.status === 'string' ? lastResultObj.status.toUpperCase() : ''
      const isError =
        statusStr === 'ERROR' ||
        lastResultObj.is_error === true ||
        (lastResultObj.error !== undefined &&
          lastResultObj.error !== null &&
          lastResultObj.error !== false)
      if (isError) {
        const errVal = lastResultObj.error ?? lastResultObj.message ?? lastResultObj.response ?? ''
        const errText =
          typeof errVal === 'string'
            ? errVal
            : errVal && typeof errVal === 'object'
              ? JSON.stringify(errVal)
              : String(errVal)
        return { text: null, isError: true, errorText: errText.trim() || 'CLI returned an error result' }
      }

      const resp =
        lastResultObj.response ??
        lastResultObj.result ??
        lastResultObj.output ??
        lastResultObj.text ??
        lastResultObj.content
      const resultText = extractTextFromStructuredContent(resp).trim()
      if (resultText) return { text: resultText, isError: false, errorText: null }
      const joined = assistantChunks.join('').trim()
      if (joined) return { text: joined, isError: false, errorText: null }
    }

    if (assistantChunks.length > 0) {
      const joined = assistantChunks.join('').trim()
      if (joined) return { text: joined, isError: false, errorText: null }
    }

    if (parsedAnyJson) {
      const env = unwrapAgentEnvelope(trimmed)
      if (env.isError) return { text: null, isError: true, errorText: env.text.trim() || null }
      return { text: env.text.trim() || null, isError: false, errorText: null }
    }
    return { text: trimmed, isError: false, errorText: null }
  }

  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    const env = unwrapAgentEnvelope(trimmed)
    if (env.isError) return { text: null, isError: true, errorText: env.text.trim() || null }
    return { text: env.text.trim() || null, isError: false, errorText: null }
  }

  return { text: trimmed, isError: false, errorText: null }
}

/** Short stderr tail with prompt-echo and token-like strings redacted. */
export function buildSafeStderrTail(stderrText: string, prompt: string): string {
  const promptLines = new Set(
    prompt
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length >= 12)
  )
  const lines = stderrText
    .split(/\r?\n/)
    .map((line) => {
      const t = line.trim()
      if (!t) return ''
      if (promptLines.has(t)) return agentText('cli_echo')
      for (const pl of promptLines) {
        if (t.length >= 24 && pl.includes(t)) return agentText('cli_echo')
      }
      return t.replace(/[A-Za-z0-9_\-+/=]{32,}/g, agentText('cli_redacted'))
    })
    .filter((l) => l.length > 0)
  const joined = lines.join('\n')
  return joined.length > STDERR_TAIL_CHARS ? `…${joined.slice(-STDERR_TAIL_CHARS)}` : joined
}

/**
 * Safely reads `output.json` through a single file descriptor: rejects symlinks,
 * hard links (`nlink > 1n`), or TOCTOU swaps (`(dev, ino)` mismatch between `lstat`
 * and `fstat`), verifies `fstatSync(fd).isFile()`, and reads at most `maxBytes + 1` bytes
 * so oversized outputs fail cleanly with `AGENT_OUTPUT_INVALID` without exhausting memory.
 */
export function readBoundedOutputFile(filePath: string, maxBytes = AGENT_OUTPUT_BYTE_CAP): string | null {
  let lstat: fs.BigIntStats
  try {
    lstat = fs.lstatSync(filePath, { bigint: true })
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return null
    throw err
  }
  if (lstat.isSymbolicLink() || !lstat.isFile()) {
    throw new DbEngineError('AGENT_OUTPUT_INVALID', agentText('cli_invalidFile'))
  }
  if (lstat.nlink > 1n) {
    throw new DbEngineError('AGENT_OUTPUT_INVALID', agentText('cli_hardlink'))
  }

  let fd: number | null = null
  try {
    fd = fs.openSync(filePath, 'r')
    const fstat = fs.fstatSync(fd, { bigint: true })
    if (!fstat.isFile()) {
      throw new DbEngineError('AGENT_OUTPUT_INVALID', agentText('cli_invalidHandle'))
    }
    if (fstat.dev !== lstat.dev || fstat.ino !== lstat.ino) {
      throw new DbEngineError('AGENT_OUTPUT_INVALID', agentText('cli_replaced'))
    }
    if (fstat.nlink > 1n) {
      throw new DbEngineError('AGENT_OUTPUT_INVALID', agentText('cli_hardlink'))
    }
    const maxBig = BigInt(maxBytes)
    if (fstat.size > maxBig) {
      throw new DbEngineError('AGENT_OUTPUT_INVALID', agentText('cli_limit'))
    }
    const sizeNum = Number(fstat.size)
    const buf = Buffer.allocUnsafe(Math.min(sizeNum + 1, maxBytes + 1))
    let totalRead = 0
    while (totalRead < buf.length) {
      const n = fs.readSync(fd, buf, totalRead, buf.length - totalRead, totalRead)
      if (n <= 0) break
      totalRead += n
    }
    if (totalRead > maxBytes) {
      throw new DbEngineError('AGENT_OUTPUT_INVALID', agentText('cli_limit'))
    }
    return buf.subarray(0, totalRead).toString('utf8')
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd)
      } catch {
        // ignore
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Persisted config helpers (internal path stays main-only!)
// ---------------------------------------------------------------------------

interface PersistedAgentConfigFile extends LocalAgentConfigRecord {
  /** Main-process-only canonical path approved via native file dialog (NEVER exposed to renderer). */
  approvedCustomCliPath: string | null
  /** Tracks whether user has explicitly configured an AI provider at least once (drives default-full policy). */
  providerConfiguredOnce?: boolean
}

function isOneOf<T extends string>(list: readonly T[], value: unknown): value is T {
  return typeof value === 'string' && (list as readonly string[]).includes(value)
}

function sanitizeOptionalAbsPath(
  value: unknown,
  platform: NodeJS.Platform = process.platform
): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > 1024 || trimmed.includes('\0')) return null
  if (!isAbsolutePathForPlatform(trimmed, platform)) return null
  return trimmed
}

function defaultPersistedConfig(): PersistedAgentConfigFile {
  return {
    ...DEFAULT_LOCAL_AGENT_CONFIG,
    approvedCustomCliPath: null,
    providerConfiguredOnce: false
  }
}

function toPublicConfig(
  persisted: PersistedAgentConfigFile,
  securityDir?: string
): LocalAgentConfigRecord {
  const dataSharingMode: AgentDataSharingMode =
    persisted.dataSharingMode === 'full' || persisted.dataSharingMode === 'redacted'
      ? persisted.dataSharingMode
      : persisted.privacyMode === 'full_amounts' && persisted.includeAmounts
        ? 'full'
        : 'redacted'
  return {
    preferredProvider: persisted.preferredProvider,
    includeAmounts: persisted.includeAmounts,
    privacyMode: persisted.privacyMode,
    dataSharingMode,
    defaultStrategyLens: persisted.defaultStrategyLens,
    customCliLabel: persisted.approvedCustomCliPath
      ? path.win32.basename(persisted.approvedCustomCliPath)
      : null,
    customCliConfigured: Boolean(persisted.approvedCustomCliPath),
    customCliArgsPreset: persisted.customCliArgsPreset,
    marketCloseReminderEnabled: persisted.marketCloseReminderEnabled,
    ollamaBaseUrl: persisted.ollamaBaseUrl ?? DEFAULT_OLLAMA_BASE_URL,
    ollamaModel: persisted.ollamaModel ?? null,
    apiKeyProtocol: persisted.apiKeyProtocol ?? DEFAULT_DIRECT_API_KEY_CONFIG.providerProtocol,
    apiKeyBaseUrl: persisted.apiKeyBaseUrl ?? DEFAULT_DIRECT_API_KEY_CONFIG.baseUrl,
    apiKeyModel: persisted.apiKeyModel ?? DEFAULT_DIRECT_API_KEY_CONFIG.model,
    hasStoredApiKey: securityDir ? hasEncryptedAiApiKey(securityDir) : Boolean(persisted.hasStoredApiKey),
    defaultModelOverride: persisted.defaultModelOverride ?? null,
    autoPostMarketReview: persisted.autoPostMarketReview === true,
    timeoutSeconds: persisted.timeoutSeconds,
    maxIntelHeadlines: persisted.maxIntelHeadlines,
    updatedAt: persisted.updatedAt
  }
}

function sanitizeOptionalAiProviderUrl(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) return DEFAULT_DIRECT_API_KEY_CONFIG.baseUrl
  try {
    return validateAiProviderBaseUrl(value).toString().replace(/\/+$/, '')
  } catch {
    return DEFAULT_DIRECT_API_KEY_CONFIG.baseUrl
  }
}

function sanitizeOptionalOllamaUrl(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) return DEFAULT_OLLAMA_BASE_URL
  try {
    return validateLoopbackOllamaBaseUrl(value).toString().replace(/\/+$/, '')
  } catch {
    return DEFAULT_OLLAMA_BASE_URL
  }
}

function sanitizeOptionalModelTag(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed || !MODEL_OVERRIDE_PATTERN.test(trimmed)) return null
  return trimmed
}

function sanitizeLoadedConfig(
  raw: unknown,
  platform: NodeJS.Platform = process.platform
): PersistedAgentConfigFile {
  const base = defaultPersistedConfig()
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base
  const r = raw as Record<string, unknown>
  const timeout =
    typeof r.timeoutSeconds === 'number' &&
    Number.isInteger(r.timeoutSeconds) &&
    r.timeoutSeconds >= AGENT_TIMEOUT_SECONDS_MIN &&
    r.timeoutSeconds <= AGENT_TIMEOUT_SECONDS_MAX
      ? r.timeoutSeconds
      : base.timeoutSeconds
  const headlines =
    typeof r.maxIntelHeadlines === 'number' &&
    Number.isInteger(r.maxIntelHeadlines) &&
    r.maxIntelHeadlines >= 0 &&
    r.maxIntelHeadlines <= AGENT_MAX_INTEL_HEADLINES_MAX
      ? r.maxIntelHeadlines
      : base.maxIntelHeadlines
  const approvedPath = sanitizeOptionalAbsPath(r.approvedCustomCliPath, platform)
  const includeAmounts = typeof r.includeAmounts === 'boolean' ? r.includeAmounts : base.includeAmounts
  const privacyMode: AgentPrivacyMode = isOneOf(AGENT_PRIVACY_MODES, r.privacyMode)
    ? r.privacyMode
    : includeAmounts
      ? 'full_amounts'
      : 'privacy_ratio_only'
  const customCliArgsPreset: CustomCliArgsPreset = isOneOf(
    CUSTOM_CLI_ARGS_PRESETS,
    r.customCliArgsPreset
  )
    ? r.customCliArgsPreset
    : base.customCliArgsPreset

  const dataSharingMode: AgentDataSharingMode = isOneOf(AGENT_DATA_SHARING_MODES, r.dataSharingMode)
    ? r.dataSharingMode
    : privacyMode === 'full_amounts' && includeAmounts
      ? 'full'
      : 'redacted'
  const apiKeyProtocol: AgentApiKeyProtocol = isOneOf(AGENT_API_KEY_PROTOCOLS, r.apiKeyProtocol)
    ? r.apiKeyProtocol
    : DEFAULT_DIRECT_API_KEY_CONFIG.providerProtocol

  return {
    preferredProvider: isOneOf(AGENT_PROVIDER_IDS, r.preferredProvider)
      ? r.preferredProvider
      : base.preferredProvider,
    includeAmounts: privacyMode === 'privacy_ratio_only' ? false : includeAmounts,
    privacyMode,
    dataSharingMode,
    defaultStrategyLens: isOneOf(STRATEGY_LENS_IDS, r.defaultStrategyLens)
      ? r.defaultStrategyLens
      : base.defaultStrategyLens,
    customCliLabel: approvedPath ? path.win32.basename(approvedPath) : null,
    customCliConfigured: Boolean(approvedPath),
    customCliArgsPreset,
    marketCloseReminderEnabled:
      typeof r.marketCloseReminderEnabled === 'boolean' ? r.marketCloseReminderEnabled : false,
    ollamaBaseUrl: sanitizeOptionalOllamaUrl(r.ollamaBaseUrl),
    ollamaModel: sanitizeOptionalModelTag(r.ollamaModel),
    apiKeyProtocol,
    apiKeyBaseUrl: sanitizeOptionalAiProviderUrl(r.apiKeyBaseUrl),
    apiKeyModel: sanitizeOptionalModelTag(r.apiKeyModel) ?? DEFAULT_DIRECT_API_KEY_CONFIG.model,
    hasStoredApiKey: false,
    defaultModelOverride: sanitizeOptionalModelTag(r.defaultModelOverride),
    autoPostMarketReview: typeof r.autoPostMarketReview === 'boolean' ? r.autoPostMarketReview : false,
    timeoutSeconds: timeout,
    maxIntelHeadlines: headlines,
    updatedAt: typeof r.updatedAt === 'string' && r.updatedAt ? r.updatedAt : base.updatedAt,
    approvedCustomCliPath: approvedPath,
    providerConfiguredOnce: typeof r.providerConfiguredOnce === 'boolean' ? r.providerConfiguredOnce : false
  }
}

function validationError(message: string): DbEngineError {
  return new DbEngineError('VALIDATION_ERROR', message)
}

function buildCustomPresetArgs(
  preset: CustomCliArgsPreset,
  files: { promptFile: string; schemaFile: string; outputFile: string }
): { argv: string[]; writesPromptFile: boolean; readsOutputFile: boolean } {
  switch (preset) {
    case 'claude_code_json':
      return {
        argv: [
          '--print',
          '--output-format',
          'json',
          '--json-schema',
          JSON.stringify(RESEARCH_ARTIFACT_JSON_SCHEMA)
        ],
        writesPromptFile: false,
        readsOutputFile: false
      }
    case 'prompt_file_arg':
      return {
        argv: ['--prompt-file', files.promptFile, '--schema', files.schemaFile],
        writesPromptFile: true,
        readsOutputFile: false
      }
    case 'output_file_arg':
      return {
        argv: ['--schema', files.schemaFile, '--output', files.outputFile],
        writesPromptFile: false,
        readsOutputFile: true
      }
    case 'stdin_json':
    default:
      return {
        argv: ['--schema', files.schemaFile],
        writesPromptFile: false,
        readsOutputFile: false
      }
  }
}

// ---------------------------------------------------------------------------
// Process helpers
// ---------------------------------------------------------------------------

interface LaunchSpec {
  command: string
  prefixArgs: string[]
}

interface ResolvedProvider {
  detected: DetectedAgentProvider
  launch: LaunchSpec | null
}

interface CaptureResult {
  code: number | null
  stdout: string
  stderr: string
}

interface ActiveRun {
  runId: string
  kind: 'analysis' | 'followup'
  controller: AbortController
  reason: 'cancel' | 'timeout' | 'overflow' | null
  child: ChildProcess | null
  runContext: AgentRunSecurityContext | null
  killPromise: Promise<void> | null
  closePromise: Promise<void> | null
  onTerminate?: () => void
}

function extractDegradedSourcesFromBuiltPrompt(built: BuiltAgentPromptResult): string[] {
  const found = new Set<string>()
  if (Array.isArray(built.degradedDataSources)) {
    for (const item of built.degradedDataSources) {
      if (typeof item === 'string' && item.trim()) found.add(item.trim())
    }
  }
  if (built.contextPackSummary && typeof built.contextPackSummary === 'object' && !Array.isArray(built.contextPackSummary)) {
    const summary = built.contextPackSummary as Record<string, unknown>
    if (Array.isArray(summary.degradedDataSources)) {
      for (const item of summary.degradedDataSources) {
        if (typeof item === 'string' && item.trim()) found.add(item.trim())
      }
    }
    if (summary.dataHealthGrade === 'degraded') {
      found.add('portfolio_data_health:degraded')
    }
  }
  return Array.from(found)
}

function isCrossAssetContextResultLike(value: unknown): value is CrossAssetContextResult {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const obj = value as Record<string, unknown>
  return (
    typeof obj.macroRegime === 'string' &&
    Array.isArray(obj.factors) &&
    typeof obj.coverageRatio === 'number' &&
    typeof obj.marketTransmissionSummary === 'string'
  )
}

function resolveCrossAssetContextForRun(
  explicitContext: CrossAssetContextResult | null | undefined,
  explicitInput: CrossAssetContextInput | null | undefined,
  built?: BuiltAgentPromptResult
): CrossAssetContextResult | null {
  if (explicitContext) return explicitContext
  if (explicitInput) return buildCrossAssetContextPure(explicitInput)
  if (built?.crossAssetContext) return built.crossAssetContext
  if (built?.crossAssetInput) return buildCrossAssetContextPure(built.crossAssetInput)

  if (
    built?.contextPackSummary &&
    typeof built.contextPackSummary === 'object' &&
    !Array.isArray(built.contextPackSummary)
  ) {
    const summary = built.contextPackSummary as Record<string, unknown>
    if (isCrossAssetContextResultLike(summary.crossAssetContext)) {
      return summary.crossAssetContext
    }
    if (summary.crossAssetInput && typeof summary.crossAssetInput === 'object') {
      return buildCrossAssetContextPure(summary.crossAssetInput as CrossAssetContextInput)
    }
  }
  return null
}

function resolveRiskContextForRun(
  explicitRisk: AgentAnalysisRiskContext | null | undefined,
  built?: BuiltAgentPromptResult
): AgentAnalysisRiskContext | null {
  if (explicitRisk) return explicitRisk
  if (built?.riskContext) return built.riskContext
  if (
    built?.contextPackSummary &&
    typeof built.contextPackSummary === 'object' &&
    !Array.isArray(built.contextPackSummary)
  ) {
    const summary = built.contextPackSummary as Record<string, unknown>
    const extracted: AgentAnalysisRiskContext = {}
    let hasAny = false
    if (
      summary.reserveStatus === 'sufficient' ||
      summary.reserveStatus === 'breached' ||
      summary.reserveStatus === 'unknown'
    ) {
      extracted.reserveStatus = summary.reserveStatus
      hasAny = true
    }
    if (typeof summary.reserveRedlineBreached === 'boolean') {
      extracted.reserveRedlineBreached = summary.reserveRedlineBreached
      hasAny = true
    } else if (summary.hasShortfall === true) {
      extracted.reserveRedlineBreached = true
      extracted.reserveStatus = 'breached'
      hasAny = true
    }
    if (typeof summary.singlePositionWeightPct === 'number' && Number.isFinite(summary.singlePositionWeightPct)) {
      extracted.singlePositionWeightPct = summary.singlePositionWeightPct
      hasAny = true
    }
    if (
      summary.positionWeightPctByKey &&
      typeof summary.positionWeightPctByKey === 'object' &&
      !Array.isArray(summary.positionWeightPctByKey)
    ) {
      const cleanedWeights: Record<string, number> = {}
      for (const [k, v] of Object.entries(summary.positionWeightPctByKey as Record<string, unknown>)) {
        if (typeof v === 'number' && Number.isFinite(v) && v >= 0) {
          cleanedWeights[k] = v
        }
      }
      extracted.positionWeightPctByKey = cleanedWeights
      hasAny = true
    }
    if (typeof summary.concentrationLimitPct === 'number' && Number.isFinite(summary.concentrationLimitPct)) {
      extracted.concentrationLimitPct = summary.concentrationLimitPct
      hasAny = true
    }
    if (
      summary.dataConfidence === 'high' ||
      summary.dataConfidence === 'medium' ||
      summary.dataConfidence === 'low'
    ) {
      extracted.dataConfidence = summary.dataConfidence
      hasAny = true
    }
    if (hasAny) return extracted
  }
  return null
}

function expandRiskMapsForScopeBinding(
  riskContext: AgentAnalysisRiskContext | null,
  scopeBinding: AgentPromptScopeBinding | null | undefined
): {
  positionWeightPctByKey?: Record<string, number>
  isExistingHoldingByKey?: Record<string, boolean>
} {
  const baseWeights = riskContext?.positionWeightPctByKey
  const baseHoldings = riskContext?.isExistingHoldingByKey
  const reverseMap = scopeBinding?.reverseSymbolMap
  if ((!baseWeights && !baseHoldings) || !reverseMap || Object.keys(reverseMap).length === 0) {
    return {
      positionWeightPctByKey: baseWeights,
      isExistingHoldingByKey: baseHoldings
    }
  }

  const expandedWeights = baseWeights ? { ...baseWeights } : undefined
  const expandedHoldings = baseHoldings ? { ...baseHoldings } : undefined

  for (const [opaqueToken, target] of Object.entries(reverseMap)) {
    if (!target || !target.symbol || !target.market) continue
    const realIdentity = normalizeInstrumentIdentity({
      symbol: target.symbol,
      market: target.market
    })
    const aliasIdentity = normalizeInstrumentIdentity({
      symbol: opaqueToken,
      market: target.market
    })
    if (
      expandedWeights &&
      Object.prototype.hasOwnProperty.call(expandedWeights, realIdentity.identityKey) &&
      !Object.prototype.hasOwnProperty.call(expandedWeights, aliasIdentity.identityKey)
    ) {
      expandedWeights[aliasIdentity.identityKey] = expandedWeights[realIdentity.identityKey]
    }
    if (
      expandedHoldings &&
      Object.prototype.hasOwnProperty.call(expandedHoldings, realIdentity.identityKey) &&
      !Object.prototype.hasOwnProperty.call(expandedHoldings, aliasIdentity.identityKey)
    ) {
      expandedHoldings[aliasIdentity.identityKey] = expandedHoldings[realIdentity.identityKey]
    }
  }

  return {
    positionWeightPctByKey: expandedWeights,
    isExistingHoldingByKey: expandedHoldings
  }
}

function applyMultiLensRiskOverrideToPayload(
  payload: ResearchArtifactPayload,
  synthesis: MultiLensSynthesis
): ResearchArtifactPayload {
  const override = synthesis.riskOverride
  if (!override.triggered || !override.reason) return payload

  const perSymbolList = synthesis.perSymbolArbitration
  const hasPerSymbolDecisions = Array.isArray(perSymbolList) && perSymbolList.length > 0

  const nextSignals = payload.signals.map((sig, idx) => {
    if (hasPerSymbolDecisions) {
      const sigCanonicalKey = sig.market
        ? normalizeInstrumentIdentity({
            symbol: sig.symbol,
            market: sig.market
          }).identityKey
        : sig.symbol.trim().toUpperCase()

      const positionalMatch = perSymbolList[idx]
      const decision: PerSymbolArbitrationResult | undefined =
        positionalMatch && positionalMatch.canonicalKey === sigCanonicalKey
          ? positionalMatch
          : perSymbolList.find((item) => item.canonicalKey === sigCanonicalKey)

      if (!decision || !decision.overrideTriggered) {
        return sig
      }

      const hasBullCapRule =
        decision.rulesTriggered.includes('reserve_redline_breach') ||
        decision.rulesTriggered.includes('reserve_status_unknown') ||
        decision.rulesTriggered.includes('single_position_concentration')
      const hasLowConfRule = decision.rulesTriggered.includes('low_data_confidence')

      let nextFinalAction = sig.finalAction
      let nextConfidence = sig.confidence
      let modified = false

      if (hasBullCapRule && (nextFinalAction === 'strong_buy' || nextFinalAction === 'buy')) {
        if (nextFinalAction !== decision.canonicalFinalAction) {
          nextFinalAction = decision.canonicalFinalAction
          modified = true
        }
      }
      if (hasLowConfRule) {
        if (nextFinalAction === 'strong_buy') {
          nextFinalAction = decision.canonicalFinalAction === 'watch' ? 'watch' : 'buy'
          modified = true
        }
        if (nextConfidence !== 'low') {
          nextConfidence = 'low'
          modified = true
        }
      }

      if (!modified) return sig
      const signalReason =
        decision.reasons.length > 0 ? decision.reasons.join(' ') : override.reason!
      return {
        ...sig,
        finalAction: nextFinalAction,
        confidence: nextConfidence,
        guardrailApplied: true,
        guardrailReason: sig.guardrailReason
          ? `${sig.guardrailReason}; ${signalReason}`
          : signalReason
      }
    }

    // Legacy fallback when perSymbolArbitration is absent on a synthetic synthesis object
    const hasBullCapRule =
      override.rulesTriggered.includes('reserve_redline_breach') ||
      override.rulesTriggered.includes('reserve_status_unknown') ||
      override.rulesTriggered.includes('single_position_concentration')
    const hasLowConfRule = override.rulesTriggered.includes('low_data_confidence')

    let nextFinalAction = sig.finalAction
    let nextConfidence = sig.confidence
    let modified = false

    if (hasBullCapRule && (nextFinalAction === 'strong_buy' || nextFinalAction === 'buy')) {
      nextFinalAction = override.canonicalFinalAction
      modified = true
    }
    if (hasLowConfRule) {
      if (nextFinalAction === 'strong_buy') {
        nextFinalAction = 'buy'
        modified = true
      }
      if (nextConfidence !== 'low') {
        nextConfidence = 'low'
        modified = true
      }
    }

    if (!modified) return sig
    return {
      ...sig,
      finalAction: nextFinalAction,
      confidence: nextConfidence,
      guardrailApplied: true,
      guardrailReason: sig.guardrailReason
        ? `${sig.guardrailReason}; ${override.reason}`
        : override.reason
    }
  })

  const warningText = `[Risk Override: ${override.severity}] ${override.reason}`
  const nextRiskWarnings = payload.riskWarnings.includes(warningText)
    ? payload.riskWarnings
    : [...payload.riskWarnings, warningText]

  return {
    ...payload,
    signals: nextSignals,
    riskWarnings: nextRiskWarnings
  }
}

function extractToolNamesFromContentArray(content: unknown): string[] {
  if (!Array.isArray(content)) return []
  const names: string[] = []
  for (const item of content) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const block = item as Record<string, unknown>
    const blockType = typeof block.type === 'string' ? block.type.toLowerCase() : ''
    if (blockType === 'tool_use' || blockType === 'tool_call' || blockType === 'function_call') {
      const name =
        typeof block.name === 'string'
          ? block.name.trim()
          : typeof block.toolName === 'string'
            ? block.toolName.trim()
            : typeof block.tool_name === 'string'
              ? block.tool_name.trim()
              : ''
      if (name) names.push(name)
    }
  }
  return names
}

function extractStreamTextFromObject(obj: Record<string, unknown>): string {
  const eventOrType =
    typeof obj.event === 'string'
      ? obj.event.toLowerCase()
      : typeof obj.type === 'string'
        ? obj.type.toLowerCase()
        : ''

  if (eventOrType === 'status' || eventOrType === 'thinking' || eventOrType === 'progress') {
    if (typeof obj.message === 'string' && obj.message.trim()) return obj.message
    if (typeof obj.text === 'string' && obj.text.trim()) return obj.text
    if (typeof obj.status === 'string' && obj.status.trim()) return obj.status
  }

  const msgObj =
    obj.message && typeof obj.message === 'object' && !Array.isArray(obj.message)
      ? (obj.message as Record<string, unknown>)
      : null

  return extractTextFromStructuredContent(
    obj.delta ?? msgObj?.content ?? obj.content ?? obj.text ?? obj.chunkText
  )
}

function extractResultPreviewText(obj: Record<string, unknown>): string {
  const structured = obj.structured_output
  if (structured && typeof structured === 'object' && !Array.isArray(structured)) {
    const s = structured as Record<string, unknown>
    const title = typeof s.title === 'string' ? s.title.trim() : ''
    const summary = typeof s.summary === 'string' ? s.summary.trim() : ''
    if (title || summary) return [title, summary].filter(Boolean).join(' — ')
  }
  const candidate = obj.result ?? obj.response ?? obj.output ?? obj.text ?? obj.content
  if (typeof candidate === 'string' && candidate.trim()) {
    return candidate.trim().slice(0, 512)
  }
  if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
    const c = candidate as Record<string, unknown>
    const title = typeof c.title === 'string' ? c.title.trim() : ''
    const summary = typeof c.summary === 'string' ? c.summary.trim() : ''
    if (title || summary) return [title, summary].filter(Boolean).join(' — ')
  }
  return ''
}

interface RunStreamTrackerOptions {
  runId: string
  kind: AgentStreamEventKind
  provider: AgentProviderId
  symbol?: string
  privacyMode: AgentPrivacyMode
  startedAt: number
  throttleMs: number
  now: () => Date
  emit: (event: AgentStreamEvent) => void
}

/**
 * Per-run real-time stream parser, privacy redactor, IPC-safe throttle buffer,
 * and telemetry counter for both `runLocalAnalysis` and `runLockedSymbolFollowUp`.
 */
class RunStreamTracker {
  private readonly decoder = new StringDecoder('utf8')
  private ndjsonLineBuf = ''
  private pendingDeltaText = ''
  private pendingDeltaTruncated = false
  private lastDeltaEmitMs = 0
  private flushTimer: NodeJS.Timeout | null = null
  private disposed = false
  private stdoutFinished = false
  private terminalEmitted = false
  private sawDeltaForCurrentRun = false

  streamChunksCount = 0
  toolCallsCount = 0
  toolFailuresCount = 0
  retriesCount = 0
  private readonly degradedSources = new Set<string>()

  constructor(private readonly opts: RunStreamTrackerOptions) {}

  private elapsedMs(): number {
    return Math.max(0, Date.now() - this.opts.startedAt)
  }

  private emitEvent(partial: Omit<AgentStreamEvent, 'runId' | 'kind' | 'provider' | 'elapsedMs' | 'timestampIso'>): void {
    const event: AgentStreamEvent = {
      runId: this.opts.runId,
      kind: this.opts.kind,
      provider: this.opts.provider,
      ...(this.opts.symbol ? { symbol: this.opts.symbol } : {}),
      ...partial,
      elapsedMs: this.elapsedMs(),
      timestampIso: this.opts.now().toISOString()
    }
    this.opts.emit(event)
  }

  emitStarting(): void {
    if (this.disposed) return
    this.emitEvent({ phase: 'starting' })
  }

  recordDegraded(reasons: readonly string[]): void {
    if (this.disposed) return
    const newlyAdded: string[] = []
    for (const raw of reasons) {
      const cleaned = raw.trim()
      if (!cleaned) continue
      if (!this.degradedSources.has(cleaned)) {
        this.degradedSources.add(cleaned)
        newlyAdded.push(cleaned)
      }
    }
    if (newlyAdded.length > 0) {
      this.emitEvent({
        phase: 'degraded',
        degradedReasons: newlyAdded
      })
    }
  }

  getDegradedDataSources(): string[] {
    return Array.from(this.degradedSources)
  }

  private emitToolCall(toolName: string): void {
    if (this.disposed) return
    const safeName = redactStreamChunkForPrivacyMode(toolName.trim().slice(0, 120), this.opts.privacyMode)
    this.emitEvent({
      phase: 'tool_call',
      toolName: safeName || 'unknown_tool'
    })
  }

  private pushDelta(rawText: string): void {
    if (this.disposed || !rawText) return
    if (this.streamChunksCount >= MAX_STREAM_DELTA_EVENTS_PER_RUN) return

    const safeText = redactStreamChunkForPrivacyMode(rawText, this.opts.privacyMode)
    if (!safeText) return
    if (!safeText.trim() && !this.pendingDeltaText) return

    this.sawDeltaForCurrentRun = true

    if (this.pendingDeltaText.length < MAX_STREAM_CHUNK_CHARS) {
      const remaining = MAX_STREAM_CHUNK_CHARS - this.pendingDeltaText.length
      if (safeText.length <= remaining) {
        this.pendingDeltaText += safeText
      } else {
        this.pendingDeltaText += safeText.slice(0, Math.max(0, remaining - 1)) + '…'
        this.pendingDeltaTruncated = true
      }
    } else {
      this.pendingDeltaTruncated = true
    }

    const nowMs = Date.now()
    const throttleMs = Math.max(0, this.opts.throttleMs)
    if (
      this.lastDeltaEmitMs === 0 ||
      throttleMs === 0 ||
      nowMs - this.lastDeltaEmitMs >= throttleMs
    ) {
      this.flushDelta()
    } else if (!this.flushTimer) {
      const waitMs = Math.max(1, throttleMs - (nowMs - this.lastDeltaEmitMs))
      this.flushTimer = setTimeout(() => {
        this.flushTimer = null
        this.flushDelta()
      }, waitMs)
    }
  }

  private flushDelta(): void {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer)
      this.flushTimer = null
    }
    if (this.disposed || !this.pendingDeltaText) {
      this.pendingDeltaText = ''
      this.pendingDeltaTruncated = false
      return
    }
    if (this.streamChunksCount >= MAX_STREAM_DELTA_EVENTS_PER_RUN) {
      this.pendingDeltaText = ''
      this.pendingDeltaTruncated = false
      return
    }

    const chunkText =
      this.pendingDeltaText.length > MAX_STREAM_CHUNK_CHARS
        ? `${this.pendingDeltaText.slice(0, MAX_STREAM_CHUNK_CHARS - 1)}…`
        : this.pendingDeltaText
    this.pendingDeltaText = ''
    this.pendingDeltaTruncated = false
    this.lastDeltaEmitMs = Date.now()
    this.streamChunksCount += 1

    this.emitEvent({
      phase: 'delta',
      chunkText
    })
  }

  private processNdjsonObject(obj: Record<string, unknown>): void {
    const eventOrType =
      typeof obj.event === 'string'
        ? obj.event.toLowerCase()
        : typeof obj.type === 'string'
          ? obj.type.toLowerCase()
          : ''

    // 1. Degraded upstream notices
    const degradedList: string[] = []
    if (typeof obj.degradedReason === 'string' && obj.degradedReason.trim()) {
      degradedList.push(obj.degradedReason.trim())
    }
    if (Array.isArray(obj.degradedReasons)) {
      for (const r of obj.degradedReasons) {
        if (typeof r === 'string' && r.trim()) degradedList.push(r.trim())
      }
    }
    if (Array.isArray(obj.degradedDataSources)) {
      for (const r of obj.degradedDataSources) {
        if (typeof r === 'string' && r.trim()) degradedList.push(r.trim())
      }
    }
    if (eventOrType === 'degraded' && degradedList.length === 0) {
      const msg = typeof obj.message === 'string' ? obj.message.trim() : 'upstream_degraded'
      degradedList.push(msg || 'upstream_degraded')
    }
    if (degradedList.length > 0) {
      this.recordDegraded(degradedList)
    }

    // 2. Explicit retry event
    if (eventOrType === 'retry' || eventOrType === 'tool_retry') {
      this.retriesCount += 1
      const toolName =
        typeof obj.toolName === 'string'
          ? obj.toolName
          : typeof obj.tool_name === 'string'
            ? obj.tool_name
            : typeof obj.name === 'string'
              ? obj.name
              : ''
      if (toolName) this.emitToolCall(toolName)
      return
    }

    // 3. Tool call events
    if (
      eventOrType === 'tool_call' ||
      eventOrType === 'tool_use' ||
      eventOrType === 'tool_start' ||
      eventOrType === 'function_call'
    ) {
      this.toolCallsCount += 1
      if (
        obj.retry === true ||
        obj.isRetry === true ||
        (typeof obj.attempt === 'number' && obj.attempt > 1)
      ) {
        this.retriesCount += 1
      }
      const toolObj =
        obj.tool && typeof obj.tool === 'object' && !Array.isArray(obj.tool)
          ? (obj.tool as Record<string, unknown>)
          : null
      const toolName =
        typeof obj.toolName === 'string'
          ? obj.toolName
          : typeof obj.tool_name === 'string'
            ? obj.tool_name
            : typeof obj.name === 'string'
              ? obj.name
              : typeof toolObj?.name === 'string'
                ? toolObj.name
                : 'unknown_tool'
      this.emitToolCall(toolName)
      return
    }

    // 4. Tool result / failure events
    if (
      eventOrType === 'tool_result' ||
      eventOrType === 'tool_error' ||
      eventOrType === 'tool_failure'
    ) {
      const statusStr = typeof obj.status === 'string' ? obj.status.toUpperCase() : ''
      const failed =
        eventOrType !== 'tool_result' ||
        obj.is_error === true ||
        statusStr === 'ERROR' ||
        (obj.error !== undefined && obj.error !== null && obj.error !== false)
      if (failed) {
        this.toolFailuresCount += 1
      }
      if (obj.degraded === true && degradedList.length === 0) {
        const toolName =
          typeof obj.toolName === 'string'
            ? obj.toolName
            : typeof obj.tool_name === 'string'
              ? obj.tool_name
              : typeof obj.name === 'string'
                ? obj.name
                : 'tool'
        this.recordDegraded([`${toolName}:degraded`])
      }
      return
    }

    // 5. Embedded tool_use blocks inside assistant/message content arrays
    const msgObj =
      obj.message && typeof obj.message === 'object' && !Array.isArray(obj.message)
        ? (obj.message as Record<string, unknown>)
        : null
    const embeddedTools = [
      ...extractToolNamesFromContentArray(obj.content),
      ...extractToolNamesFromContentArray(msgObj?.content)
    ]
    for (const toolName of embeddedTools) {
      this.toolCallsCount += 1
      this.emitToolCall(toolName)
    }

    // 6. Terminal result envelope inside stream
    if (eventOrType === 'result') {
      const statusStr = typeof obj.status === 'string' ? obj.status.toUpperCase() : ''
      const isError =
        statusStr === 'ERROR' ||
        obj.is_error === true ||
        (obj.error !== undefined && obj.error !== null && obj.error !== false)
      if (!isError && !this.sawDeltaForCurrentRun) {
        const preview = extractResultPreviewText(obj)
        if (preview) this.pushDelta(preview)
      }
      return
    }

    // 7. Assistant / delta / status text
    const deltaText = extractStreamTextFromObject(obj)
    if (deltaText) {
      this.pushDelta(deltaText)
    }
  }

  private processLine(line: string, preferNdjson: boolean): void {
    const trimmed = line.trim()
    if (!trimmed) return

    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      try {
        const parsed = JSON.parse(trimmed)
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          this.processNdjsonObject(parsed as Record<string, unknown>)
          return
        }
      } catch {
        // Fall through to plain text delta when not valid single-line JSON
      }
    }

    if (!preferNdjson || !trimmed.startsWith('{')) {
      this.pushDelta(line)
    } else {
      // Malformed/non-JSON brace line from agy: surface safely as bounded delta
      this.pushDelta(trimmed)
    }
  }

  ingestStdoutChunk(buf: Buffer): void {
    if (this.disposed || this.stdoutFinished) return
    const decoded = this.decoder.write(buf)
    if (!decoded) return
    this.ingestDecodedText(decoded, false)
  }

  private ingestDecodedText(text: string, isEnd: boolean): void {
    if (this.opts.provider === 'agy') {
      this.ndjsonLineBuf += text
      const lines = this.ndjsonLineBuf.split(/\r?\n/)
      this.ndjsonLineBuf = isEnd ? '' : (lines.pop() ?? '')
      for (const line of lines) {
        this.processLine(line, true)
      }
      if (isEnd && this.ndjsonLineBuf.trim()) {
        this.processLine(this.ndjsonLineBuf, true)
        this.ndjsonLineBuf = ''
      }
      return
    }

    // For claude / codex / custom_cli: support BOTH NDJSON structured lines AND raw incremental text chunks
    const combined = this.ndjsonLineBuf + text
    if (combined.includes('\n')) {
      const parts = combined.split(/\r?\n/)
      this.ndjsonLineBuf = isEnd ? '' : (parts.pop() ?? '')
      for (const part of parts) {
        if (!part) continue
        const trimmed = part.trim()
        if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
          this.processLine(trimmed, true)
        } else {
          this.pushDelta(`${part}\n`)
        }
      }
      if (isEnd && this.ndjsonLineBuf) {
        this.processLine(this.ndjsonLineBuf, false)
        this.ndjsonLineBuf = ''
      }
      return
    }

    // Single chunk without newline: buffer briefly only if it looks like an incomplete single-line JSON object
    const trimmed = combined.trimStart()
    if (!isEnd && trimmed.startsWith('{') && !trimmed.trimEnd().endsWith('}') && combined.length < 64 * 1024) {
      this.ndjsonLineBuf = combined
      return
    }

    this.ndjsonLineBuf = ''
    if (trimmed.startsWith('{') && trimmed.trimEnd().endsWith('}')) {
      this.processLine(trimmed.trimEnd(), true)
    } else if (combined) {
      this.pushDelta(combined)
    }
  }

  finishStdout(): void {
    if (this.stdoutFinished) return
    this.stdoutFinished = true
    const remaining = this.decoder.end()
    if (remaining || this.ndjsonLineBuf) {
      this.ingestDecodedText(remaining, true)
    }
    this.flushDelta()
  }

  emitCompleted(): void {
    if (this.disposed || this.terminalEmitted) return
    this.finishStdout()
    this.terminalEmitted = true
    const degradedReasons = this.getDegradedDataSources()
    this.emitEvent({
      phase: 'completed',
      ...(degradedReasons.length > 0 ? { degradedReasons } : {})
    })
    this.dispose()
  }

  emitError(safeErrorMessage: string): void {
    if (this.disposed || this.terminalEmitted) return
    this.finishStdout()
    this.terminalEmitted = true
    const safeChunk = redactStreamChunkForPrivacyMode(
      safeErrorMessage.trim().slice(0, 400),
      this.opts.privacyMode
    )
    const degradedReasons = this.getDegradedDataSources()
    this.emitEvent({
      phase: 'error',
      ...(safeChunk ? { chunkText: safeChunk } : {}),
      ...(degradedReasons.length > 0 ? { degradedReasons } : {})
    })
    this.dispose()
  }

  buildTelemetry(
    guardrail: { guardrailConsistency: AgentGuardrailConsistency; guardrailNote?: string },
    durationMs: number
  ): AgentRunTelemetry {
    const retryCheck = evaluateToolRetryGuardrail({
      retriesCount: this.retriesCount,
      toolCallsCount: this.toolCallsCount,
      toolFailuresCount: this.toolFailuresCount,
      maxAllowedRetries: MAX_BOUNDED_TOOL_RETRIES
    })

    let guardrailConsistency = guardrail.guardrailConsistency
    let guardrailNote = guardrail.guardrailNote

    if (!retryCheck.bounded && retryCheck.note) {
      guardrailConsistency = 'warning'
      guardrailNote = guardrailNote ? `${guardrailNote}; ${retryCheck.note}` : retryCheck.note
    }

    return {
      runId: this.opts.runId,
      provider: this.opts.provider,
      durationMs: Math.max(0, durationMs),
      streamChunksCount: this.streamChunksCount,
      toolCallsCount: this.toolCallsCount,
      toolFailuresCount: this.toolFailuresCount,
      retriesCount: this.retriesCount,
      degradedDataSources: this.getDegradedDataSources(),
      guardrailConsistency,
      ...(guardrailNote ? { guardrailNote } : {}),
      privacyMode: this.opts.privacyMode
    }
  }

  dispose(): void {
    this.disposed = true
    if (this.flushTimer) {
      clearTimeout(this.flushTimer)
      this.flushTimer = null
    }
    this.pendingDeltaText = ''
    this.pendingDeltaTruncated = false
  }

  /** Expose whether any pending chunk had to be capped (useful for diagnostics). */
  get wasTruncated(): boolean {
    return this.pendingDeltaTruncated
  }
}

// ---------------------------------------------------------------------------
// Service implementation
// ---------------------------------------------------------------------------

class LocalAgentServiceImpl implements LocalAgentService {
  private readonly configPath: string
  private readonly env: NodeJS.ProcessEnv
  private readonly platform: NodeJS.Platform
  private readonly now: () => Date
  private readonly spawnImpl: SpawnLike
  private readonly fileExists: (p: string) => boolean
  private readonly streamThrottleMs: number
  private readonly ollamaRequestImpl?: LoopbackHttpRequestFn
  private readonly safeStorage?: SafeStorageLike | null
  private readonly apiKeyFetchImpl?: DirectApiKeyFetchFn
  private readonly streamListeners = new Set<AgentStreamListener>()
  private cached: PersistedAgentConfigFile | null = null
  private corruptConfigPending = false
  private readonly activeRuns = new Map<string, ActiveRun>()

  constructor(private readonly deps: LocalAgentServiceDeps) {
    this.configPath = path.join(deps.securityDir, AGENT_CONFIG_FILE_NAME)
    this.env = deps.env ?? process.env
    this.platform = deps.platform ?? process.platform
    this.now = deps.now ?? (() => new Date())
    this.spawnImpl = deps.spawnImpl ?? nodeSpawn
    this.ollamaRequestImpl = deps.ollamaRequestImpl
    this.safeStorage = deps.safeStorage ?? null
    this.apiKeyFetchImpl = deps.apiKeyFetchImpl
    this.streamThrottleMs =
      typeof deps.streamThrottleMs === 'number' && Number.isFinite(deps.streamThrottleMs) && deps.streamThrottleMs >= 0
        ? deps.streamThrottleMs
        : DEFAULT_STREAM_THROTTLE_MS
    this.fileExists =
      deps.fileExists ??
      ((p: string) => {
        try {
          return fs.statSync(p).isFile()
        } catch {
          return false
        }
      })
  }

  subscribeStreamEvents(listener: AgentStreamListener): () => void {
    this.streamListeners.add(listener)
    return () => {
      this.streamListeners.delete(listener)
    }
  }

  private emitStreamEvent(event: AgentStreamEvent): void {
    if (this.deps.onStreamEvent) {
      try {
        this.deps.onStreamEvent(event)
      } catch {
        // Isolate stream listener failures so they never break agent execution
      }
    }
    for (const listener of Array.from(this.streamListeners)) {
      try {
        listener(event)
      } catch {
        // Isolate subscriber failures
      }
    }
  }

  private createStreamTracker(args: {
    runId: string
    kind: AgentStreamEventKind
    provider: AgentProviderId
    symbol?: string
    privacyMode: AgentPrivacyMode
    startedAt: number
  }): RunStreamTracker {
    return new RunStreamTracker({
      ...args,
      throttleMs: this.streamThrottleMs,
      now: this.now,
      emit: (event) => this.emitStreamEvent(event)
    })
  }

  // ----- config ------------------------------------------------------------

  private loadPersistedConfig(): PersistedAgentConfigFile {
    if (this.cached) return { ...this.cached }
    let loaded = defaultPersistedConfig()
    try {
      if (fs.existsSync(this.configPath)) {
        const text = fs.readFileSync(this.configPath, 'utf8')
        try {
          loaded = sanitizeLoadedConfig(JSON.parse(text), this.platform)
        } catch {
          this.corruptConfigPending = true
          loaded = defaultPersistedConfig()
        }
      }
    } catch {
      loaded = defaultPersistedConfig()
    }
    this.cached = loaded
    return { ...loaded }
  }

  getConfig(): LocalAgentConfigRecord {
    return toPublicConfig(this.loadPersistedConfig(), this.deps.securityDir)
  }

  updateConfig(input: UpdateLocalAgentConfigInput): LocalAgentConfigRecord {
    if (!input || typeof input !== 'object') throw validationError(agentText('cli_invalidConfig'))
    const next = this.loadPersistedConfig()
    const explicitSharingPreference =
      input.dataSharingMode !== undefined ||
      input.privacyMode !== undefined ||
      input.includeAmounts !== undefined
    let configuringProvider = false

    if (input.preferredProvider !== undefined) {
      if (!isOneOf(AGENT_PROVIDER_IDS, input.preferredProvider)) {
        throw validationError(agentText('cli_preferred'))
      }
      next.preferredProvider = input.preferredProvider
      if (input.preferredProvider !== 'manual_paste') {
        configuringProvider = true
      }
    }
    if (input.includeAmounts !== undefined) {
      if (typeof input.includeAmounts !== 'boolean') throw validationError(agentText('cli_includeAmounts'))
      next.includeAmounts = input.includeAmounts
      if (input.privacyMode === undefined) {
        next.privacyMode = input.includeAmounts ? 'full_amounts' : 'privacy_ratio_only'
      }
      if (input.dataSharingMode === undefined) {
        next.dataSharingMode = input.includeAmounts ? 'full' : 'redacted'
      }
    }
    if (input.privacyMode !== undefined) {
      if (!isOneOf(AGENT_PRIVACY_MODES, input.privacyMode)) throw validationError(agentText('cli_privacy'))
      next.privacyMode = input.privacyMode
      next.includeAmounts = input.privacyMode === 'full_amounts'
      if (input.dataSharingMode === undefined) {
        next.dataSharingMode = input.privacyMode === 'full_amounts' ? 'full' : 'redacted'
      }
    }
    if (input.dataSharingMode !== undefined) {
      if (!isOneOf(AGENT_DATA_SHARING_MODES, input.dataSharingMode)) {
        throw validationError(agentText('cli_privacy'))
      }
      next.dataSharingMode = input.dataSharingMode
      next.privacyMode = input.dataSharingMode === 'full' ? 'full_amounts' : 'privacy_ratio_only'
      next.includeAmounts = input.dataSharingMode === 'full'
    }
    if (input.apiKeyProtocol !== undefined) {
      if (!isOneOf(AGENT_API_KEY_PROTOCOLS, input.apiKeyProtocol)) {
        throw validationError('Unsupported Direct API Key protocol')
      }
      next.apiKeyProtocol = input.apiKeyProtocol
      configuringProvider = true
    }
    if (input.apiKeyBaseUrl !== undefined) {
      const validated = validateAiProviderBaseUrl(input.apiKeyBaseUrl)
      next.apiKeyBaseUrl = validated.toString().replace(/\/+$/, '')
      configuringProvider = true
    }
    if (input.apiKeyModel !== undefined) {
      if (typeof input.apiKeyModel !== 'string' || !MODEL_OVERRIDE_PATTERN.test(input.apiKeyModel.trim())) {
        throw validationError(agentText('cli_model'))
      }
      next.apiKeyModel = input.apiKeyModel.trim()
      configuringProvider = true
    }
    if (input.defaultStrategyLens !== undefined) {
      if (!isOneOf(STRATEGY_LENS_IDS, input.defaultStrategyLens)) {
        throw validationError(agentText('cli_defaultLens'))
      }
      next.defaultStrategyLens = input.defaultStrategyLens
    }
    if (input.customCliArgsPreset !== undefined) {
      if (!isOneOf(CUSTOM_CLI_ARGS_PRESETS, input.customCliArgsPreset)) {
        throw validationError(agentText('cli_preset'))
      }
      next.customCliArgsPreset = input.customCliArgsPreset
    }
    if (input.timeoutSeconds !== undefined) {
      const v = input.timeoutSeconds
      if (
        typeof v !== 'number' ||
        !Number.isInteger(v) ||
        v < AGENT_TIMEOUT_SECONDS_MIN ||
        v > AGENT_TIMEOUT_SECONDS_MAX
      ) {
        throw validationError(
          agentText('cli_timeoutRange', { min: AGENT_TIMEOUT_SECONDS_MIN, max: AGENT_TIMEOUT_SECONDS_MAX })
        )
      }
      next.timeoutSeconds = v
    }
    if (input.maxIntelHeadlines !== undefined) {
      const v = input.maxIntelHeadlines
      if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > AGENT_MAX_INTEL_HEADLINES_MAX) {
        throw validationError(agentText('cli_headlines', { max: AGENT_MAX_INTEL_HEADLINES_MAX }))
      }
      next.maxIntelHeadlines = v
    }
    if (input.marketCloseReminderEnabled !== undefined) {
      if (typeof input.marketCloseReminderEnabled !== 'boolean') {
        throw validationError(agentText('cli_reminder'))
      }
      next.marketCloseReminderEnabled = input.marketCloseReminderEnabled
    }
    if (input.ollamaBaseUrl !== undefined) {
      // Strictly validates loopback-only (127.0.0.1 / localhost); throws SSRF_BLOCKED otherwise!
      const validated = validateLoopbackOllamaBaseUrl(input.ollamaBaseUrl)
      next.ollamaBaseUrl = validated.toString().replace(/\/+$/, '')
    }
    if (input.ollamaModel !== undefined) {
      if (input.ollamaModel === null || input.ollamaModel === '') {
        next.ollamaModel = null
      } else if (typeof input.ollamaModel === 'string' && MODEL_OVERRIDE_PATTERN.test(input.ollamaModel.trim())) {
        next.ollamaModel = input.ollamaModel.trim()
        configuringProvider = true
      } else {
        throw validationError(agentText('cli_model'))
      }
    }
    if (input.defaultModelOverride !== undefined) {
      if (input.defaultModelOverride === null || input.defaultModelOverride === '') {
        next.defaultModelOverride = null
      } else if (
        typeof input.defaultModelOverride === 'string' &&
        MODEL_OVERRIDE_PATTERN.test(input.defaultModelOverride.trim())
      ) {
        next.defaultModelOverride = input.defaultModelOverride.trim()
      } else {
        throw validationError(agentText('cli_model'))
      }
    }
    if (input.autoPostMarketReview !== undefined) {
      if (typeof input.autoPostMarketReview !== 'boolean') {
        throw validationError(agentText('cli_reminder'))
      }
      next.autoPostMarketReview = input.autoPostMarketReview
    }

    // Section B.2: Once user actively configures an AI provider (without explicitly choosing 'redacted'),
    // default dataSharingMode to 'full' so deep audit/coaching sees full holdings & amounts.
    if (configuringProvider && !next.providerConfiguredOnce) {
      next.providerConfiguredOnce = true
      if (!explicitSharingPreference && next.dataSharingMode !== 'full') {
        next.dataSharingMode = 'full'
        next.privacyMode = 'full_amounts'
        next.includeAmounts = true
      }
    }

    next.updatedAt = this.now().toISOString()
    this.writeConfig(next)
    this.cached = next
    return toPublicConfig(next, this.deps.securityDir)
  }

  saveDirectApiKeyConfig(input: SaveDirectApiKeyConfigInput): LocalAgentConfigRecord {
    if (!input || typeof input !== 'object') {
      throw validationError('Direct API Key configuration payload is required')
    }
    const next = this.loadPersistedConfig()
    if (input.protocol !== undefined) {
      if (!isOneOf(AGENT_API_KEY_PROTOCOLS, input.protocol)) {
        throw validationError('Unsupported Direct API Key protocol')
      }
      next.apiKeyProtocol = input.protocol
    }
    if (input.baseUrl !== undefined) {
      const validated = validateAiProviderBaseUrl(input.baseUrl)
      next.apiKeyBaseUrl = validated.toString().replace(/\/+$/, '')
    } else if (!next.apiKeyBaseUrl) {
      next.apiKeyBaseUrl = DEFAULT_DIRECT_API_KEY_CONFIG.baseUrl
    }
    if (input.model !== undefined) {
      const trimmed = input.model.trim()
      if (!trimmed || !MODEL_OVERRIDE_PATTERN.test(trimmed)) {
        throw validationError(agentText('cli_model'))
      }
      next.apiKeyModel = trimmed
    } else if (!next.apiKeyModel) {
      next.apiKeyModel = DEFAULT_DIRECT_API_KEY_CONFIG.model
    }

    if (typeof input.apiKey === 'string' && input.apiKey.trim().length > 0) {
      saveEncryptedAiApiKey(this.deps.securityDir, this.safeStorage, input.apiKey.trim())
    }

    if (input.setAsPreferred !== false) {
      next.preferredProvider = 'api_key'
    }

    if (input.dataSharingMode !== undefined) {
      if (!isOneOf(AGENT_DATA_SHARING_MODES, input.dataSharingMode)) {
        throw validationError(agentText('cli_privacy'))
      }
      next.dataSharingMode = input.dataSharingMode
      next.privacyMode = input.dataSharingMode === 'full' ? 'full_amounts' : 'privacy_ratio_only'
      next.includeAmounts = input.dataSharingMode === 'full'
    } else if (!next.providerConfiguredOnce) {
      next.dataSharingMode = 'full'
      next.privacyMode = 'full_amounts'
      next.includeAmounts = true
    }
    next.providerConfiguredOnce = true
    next.updatedAt = this.now().toISOString()
    this.writeConfig(next)
    this.cached = next
    return toPublicConfig(next, this.deps.securityDir)
  }

  clearDirectApiKey(): LocalAgentConfigRecord {
    clearEncryptedAiApiKey(this.deps.securityDir)
    const next = this.loadPersistedConfig()
    next.hasStoredApiKey = false
    next.updatedAt = this.now().toISOString()
    this.writeConfig(next)
    this.cached = next
    return toPublicConfig(next, this.deps.securityDir)
  }

  async testDirectApiKeyConnection(): Promise<DirectApiKeyTestResult> {
    const config = this.loadPersistedConfig()
    const protocol = config.apiKeyProtocol ?? DEFAULT_DIRECT_API_KEY_CONFIG.providerProtocol
    const baseUrl = config.apiKeyBaseUrl ?? DEFAULT_DIRECT_API_KEY_CONFIG.baseUrl
    const model = config.apiKeyModel ?? DEFAULT_DIRECT_API_KEY_CONFIG.model
    const started = Date.now()
    const apiKey = readEncryptedAiApiKey(this.deps.securityDir, this.safeStorage)
    if (!apiKey) {
      return {
        ok: false,
        protocol,
        model,
        latencyMs: 0,
        errorCode: 'API_KEY_MISSING',
        message: 'Direct API Key is not stored or OS safeStorage is unavailable.'
      }
    }
    try {
      await runDirectApiKeyCompletion({
        protocol,
        baseUrl,
        model,
        apiKey,
        systemPrompt: 'Reply strictly with OK.',
        userPrompt: 'Ping',
        timeoutSeconds: Math.min(20, config.timeoutSeconds),
        maxTokens: 16,
        jsonMode: false,
        fetchFn: this.apiKeyFetchImpl
      })
      return {
        ok: true,
        protocol,
        model,
        latencyMs: Math.max(0, Date.now() - started),
        errorCode: null,
        message: 'Direct API Key provider connection verified.'
      }
    } catch (err) {
      const code = err instanceof DirectApiKeyError ? err.code : 'NETWORK_ERROR'
      const safeMessage = err instanceof DirectApiKeyError ? err.message : 'Direct API Key connection test failed.'
      return {
        ok: false,
        protocol,
        model,
        latencyMs: Math.max(0, Date.now() - started),
        errorCode: code,
        message: safeMessage
      }
    }
  }

  async runAuxiliaryPrompt(args: {
    systemPrompt?: string
    userPrompt: string
    jsonMode?: boolean
    maxTokens?: number
    signal?: AbortSignal
  }): Promise<{ text: string; provider: AgentProviderId; model: string }> {
    const config = this.loadPersistedConfig()
    if (config.preferredProvider === 'api_key' || hasEncryptedAiApiKey(this.deps.securityDir)) {
      const apiKey = readEncryptedAiApiKey(this.deps.securityDir, this.safeStorage)
      if (apiKey) {
        const protocol = config.apiKeyProtocol ?? DEFAULT_DIRECT_API_KEY_CONFIG.providerProtocol
        const baseUrl = config.apiKeyBaseUrl ?? DEFAULT_DIRECT_API_KEY_CONFIG.baseUrl
        const model = config.apiKeyModel ?? DEFAULT_DIRECT_API_KEY_CONFIG.model
        const completion = await runDirectApiKeyCompletion({
          protocol,
          baseUrl,
          model,
          apiKey,
          systemPrompt: args.systemPrompt,
          userPrompt: args.userPrompt,
          timeoutSeconds: Math.min(45, config.timeoutSeconds),
          maxTokens: args.maxTokens ?? 1024,
          jsonMode: args.jsonMode ?? true,
          signal: args.signal,
          fetchFn: this.apiKeyFetchImpl
        })
        return { text: completion.text, provider: 'api_key', model: completion.model }
      }
    }
    if (config.preferredProvider === 'ollama' && config.ollamaModel) {
      const completion = await runOllamaCompletion({
        baseUrl: config.ollamaBaseUrl ?? DEFAULT_OLLAMA_BASE_URL,
        model: config.ollamaModel,
        systemPrompt: args.systemPrompt,
        userPrompt: args.userPrompt,
        timeoutMs: Math.min(45_000, config.timeoutSeconds * 1000),
        jsonFormat: args.jsonMode ?? true,
        signal: args.signal,
        requestImpl: this.ollamaRequestImpl
      })
      return { text: completion.text, provider: 'ollama', model: completion.model }
    }
    throw new DbEngineError('AGENT_CLI_UNAVAILABLE', 'No Direct API Key or local Ollama model configured for auxiliary prompt.')
  }

  setApprovedCustomCli(filePath: string): LocalAgentConfigRecord {
    const trimmed = typeof filePath === 'string' ? filePath.trim() : ''
    if (!trimmed || trimmed.includes('\0') || !isAbsolutePathForPlatform(trimmed, this.platform)) {
      throw validationError(agentText('cli_invalidExecutable'))
    }
    let canonical = trimmed
    try {
      canonical = fs.realpathSync.native(trimmed)
    } catch {
      // allow mock fileExists in unit tests
    }
    if (!this.fileExists(canonical)) {
      throw validationError(agentText('cli_missingFile'))
    }
    const next = this.loadPersistedConfig()
    next.approvedCustomCliPath = canonical
    next.customCliLabel = basenameForPlatform(canonical, this.platform)
    next.customCliConfigured = true
    if (!next.providerConfiguredOnce) {
      next.providerConfiguredOnce = true
    }
    next.updatedAt = this.now().toISOString()
    this.writeConfig(next)
    this.cached = next
    return toPublicConfig(next, this.deps.securityDir)
  }

  clearApprovedCustomCli(): LocalAgentConfigRecord {
    const next = this.loadPersistedConfig()
    next.approvedCustomCliPath = null
    next.customCliLabel = null
    next.customCliConfigured = false
    next.updatedAt = this.now().toISOString()
    this.writeConfig(next)
    this.cached = next
    return toPublicConfig(next, this.deps.securityDir)
  }

  isMarketCloseReminderEnabled(): boolean {
    return this.loadPersistedConfig().marketCloseReminderEnabled
  }

  setMarketCloseReminderEnabled(enabled: boolean): LocalAgentConfigRecord {
    return this.updateConfig({ marketCloseReminderEnabled: enabled })
  }

  private writeConfig(config: PersistedAgentConfigFile): void {
    fs.mkdirSync(path.dirname(this.configPath), { recursive: true })
    if (this.corruptConfigPending && fs.existsSync(this.configPath)) {
      const stamp = this.now().toISOString().replace(/[:.]/g, '-')
      try {
        fs.copyFileSync(this.configPath, `${this.configPath}.corrupt-${stamp}.bak`)
      } catch {
        // best effort
      }
    }
    const tmp = `${this.configPath}.${process.pid}.${Date.now()}.tmp`
    try {
      fs.writeFileSync(tmp, `${JSON.stringify(config, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
      fs.renameSync(tmp, this.configPath)
      this.corruptConfigPending = false
    } finally {
      try {
        if (fs.existsSync(tmp)) fs.rmSync(tmp, { force: true })
      } catch {
        // ignore
      }
    }
  }

  // ----- detection (zero CWD hijacking) ------------------------------------

  async listLocalOllamaModels(baseUrlOverride?: string): Promise<OllamaModelsListResult> {
    const config = this.loadPersistedConfig()
    return listLocalOllamaModelsClient(baseUrlOverride ?? config.ollamaBaseUrl ?? DEFAULT_OLLAMA_BASE_URL, {
      requestImpl: this.ollamaRequestImpl,
      nowProvider: this.now
    })
  }

  async detectProviders(): Promise<DetectedAgentProvider[]> {
    const config = this.loadPersistedConfig()
    const results: DetectedAgentProvider[] = []
    for (const provider of AGENT_PROVIDER_IDS) {
      if (provider === 'ollama') {
        const baseUrl = config.ollamaBaseUrl ?? DEFAULT_OLLAMA_BASE_URL
        try {
          const probe = await listLocalOllamaModelsClient(baseUrl, {
            timeoutMs: 1_500,
            requestImpl: this.ollamaRequestImpl,
            nowProvider: this.now
          })
          const hasModels = probe.reachable && probe.models.length > 0
          results.push({
            provider: 'ollama',
            displayName: PROVIDER_DISPLAY_NAMES.ollama,
            available: hasModels,
            executablePath: new URL(probe.baseUrl).host,
            versionText: hasModels
              ? `${probe.models.length} local model(s): ${probe.models
                  .slice(0, 3)
                  .map((m) => m.name)
                  .join(', ')}`
              : probe.reachable
                ? 'Ollama running (0 models pulled)'
                : null,
            supportsJsonSchema: true,
            reason: hasModels
              ? null
              : probe.reachable
                ? 'Local Ollama is reachable but no models are installed yet'
                : (probe.errorMessage ?? 'Local Ollama (127.0.0.1) is not running')
          })
        } catch (err) {
          results.push({
            provider: 'ollama',
            displayName: PROVIDER_DISPLAY_NAMES.ollama,
            available: false,
            executablePath: null,
            versionText: null,
            supportsJsonSchema: true,
            reason: err instanceof Error ? err.message : 'Local Ollama unavailable'
          })
        }
        continue
      }
      const resolved = this.resolveProvider(provider, config)
      if (resolved.launch && resolved.detected.available) {
        resolved.detected.versionText = await this.probeVersion(resolved.launch)
      }
      results.push(resolved.detected)
    }
    return results
  }

  private resolveBindableExecutablePath(provider: BindableAgentProviderId): string | null {
    if (provider === 'agy') {
      let executablePath = resolveExecutableInTrustedPath(['agy'], this.env, this.platform, this.fileExists)
      if (!executablePath && this.platform === 'win32') {
        const localAppData = this.env.LOCALAPPDATA ?? this.env.LocalAppData
        if (localAppData && path.win32.isAbsolute(localAppData)) {
          const fallback = path.win32.join(localAppData, 'agy', 'bin', 'agy.exe')
          if (this.fileExists(fallback)) executablePath = fallback
        }
      }
      return executablePath
    }
    if (provider === 'codex') {
      return resolveExecutableInTrustedPath(
        this.platform === 'win32' ? ['codex.exe', 'codex.cmd', 'codex'] : ['codex'],
        this.env,
        this.platform,
        this.fileExists
      )
    }
    return resolveExecutableInTrustedPath(
      this.platform === 'win32' ? ['claude.exe', 'claude.cmd', 'claude'] : ['claude'],
      this.env,
      this.platform,
      this.fileExists
    )
  }

  private verifyProviderHelpCapabilities(
    provider: BindableAgentProviderId,
    helpProbe: CaptureResult | null
  ): { protocolVerified: boolean; warning: string | null } {
    if (!helpProbe || helpProbe.code !== 0) {
      return {
        protocolVerified: false,
        warning: `${PROVIDER_DISPLAY_NAMES[provider]} responded to --version, but --help protocol verification did not complete cleanly.`
      }
    }
    const text = `${helpProbe.stdout}\n${helpProbe.stderr}`
    if (provider === 'claude') {
      const ok = text.includes('--print') && text.includes('--json-schema')
      return ok
        ? { protocolVerified: true, warning: null }
        : {
            protocolVerified: false,
            warning: 'Claude Code CLI --help did not advertise both --print and --json-schema; please upgrade Claude Code CLI if structured analysis fails.'
          }
    }
    if (provider === 'codex') {
      const ok = /\bexec\b/i.test(text)
      return ok
        ? { protocolVerified: true, warning: null }
        : {
            protocolVerified: false,
            warning: 'Codex CLI --help did not advertise the exec subcommand; please verify your Codex CLI installation.'
          }
    }
    const ok = text.includes('stream-json')
    return ok
      ? { protocolVerified: true, warning: null }
      : {
          protocolVerified: false,
          warning: 'Antigravity CLI --help did not advertise stream-json; please upgrade agy if structured analysis fails.'
        }
  }

  private async bindProviderCliInternal(
    input: BindLocalAgentCliInput,
    options: { legacyClaudeCustomCli?: boolean } = {}
  ): Promise<BindLocalAgentCliResult> {
    const provider = input.provider
    try {
      const resolvedPath = this.resolveBindableExecutablePath(provider)
      if (!resolvedPath) {
        return {
          provider,
          detected: false,
          bound: false,
          protocolVerified: false,
          label: null,
          versionText: null,
          warning: agentText('cli_noPath'),
          config: this.getConfig()
        }
      }

      const launch = this.buildLaunchSpec(resolvedPath)
      if ('error' in launch) {
        return {
          provider,
          detected: false,
          bound: false,
          protocolVerified: false,
          label: null,
          versionText: null,
          warning: launch.error,
          config: this.getConfig()
        }
      }

      const probe = await this.captureProcess(
        launch.command,
        [...launch.prefixArgs, '--version'],
        PROBE_TIMEOUT_MS
      )
      if (!probe || probe.code !== 0) {
        return {
          provider,
          detected: false,
          bound: false,
          protocolVerified: false,
          label: null,
          versionText: null,
          warning: `${PROVIDER_DISPLAY_NAMES[provider]} failed --version probe.`,
          config: this.getConfig()
        }
      }

      const versionLine = `${probe.stdout}\n${probe.stderr}`
        .split(/\r?\n/)
        .map((l) => l.trim())
        .find((l) => l.length > 0)
      const versionText = versionLine ? versionLine.slice(0, 120) : null

      let protocolVerified = false
      let warning: string | null = null
      if (input.verifyProtocol !== false) {
        const helpProbe = await this.captureProcess(
          launch.command,
          [...launch.prefixArgs, '--help'],
          PROBE_TIMEOUT_MS
        )
        const check = this.verifyProviderHelpCapabilities(provider, helpProbe)
        protocolVerified = check.protocolVerified
        warning = check.warning
      }

      let config: LocalAgentConfigRecord
      if (provider === 'claude') {
        this.setApprovedCustomCli(resolvedPath)
        config = this.updateConfig(
          options.legacyClaudeCustomCli
            ? {
                customCliArgsPreset: 'stdin_json',
                preferredProvider: 'custom_cli'
              }
            : {
                customCliArgsPreset: 'claude_code_json',
                preferredProvider: 'claude'
              }
        )
      } else {
        config = this.updateConfig({
          preferredProvider: provider
        })
      }

      return {
        provider,
        detected: true,
        bound: true,
        protocolVerified,
        label: PROVIDER_DISPLAY_NAMES[provider],
        versionText,
        warning,
        config
      }
    } catch {
      return {
        provider,
        detected: false,
        bound: false,
        protocolVerified: false,
        label: null,
        versionText: null,
        warning: `${PROVIDER_DISPLAY_NAMES[provider]} probe failed unexpectedly.`,
        config: this.getConfig()
      }
    }
  }

  async bindProviderCli(input: BindLocalAgentCliInput): Promise<BindLocalAgentCliResult> {
    if (!input || typeof input !== 'object' || !isOneOf(BINDABLE_AGENT_PROVIDER_IDS, input.provider)) {
      throw validationError(agentText('cli_unknownProvider'))
    }
    return this.bindProviderCliInternal(input)
  }

  async bindDetectedClaudeCli(): Promise<BindClaudeCliResult> {
    const res = await this.bindProviderCliInternal(
      { provider: 'claude', verifyProtocol: false },
      { legacyClaudeCustomCli: true }
    )
    return {
      detected: res.detected,
      bound: res.bound,
      label: res.label,
      versionText: res.versionText,
      config: res.config
    }
  }

  private resolveProvider(
    provider: AgentProviderId,
    config: PersistedAgentConfigFile
  ): ResolvedProvider {
    const base: DetectedAgentProvider = {
      provider,
      displayName: PROVIDER_DISPLAY_NAMES[provider],
      available: false,
      executablePath: null,
      versionText: null,
      supportsJsonSchema:
        provider === 'agy' ||
        provider === 'codex' ||
        provider === 'claude' ||
        provider === 'ollama' ||
        provider === 'custom_cli',
      reason: null
    }

    if (provider === 'api_key') {
      const hasKey = hasEncryptedAiApiKey(this.deps.securityDir)
      const protocol = config.apiKeyProtocol ?? DEFAULT_DIRECT_API_KEY_CONFIG.providerProtocol
      const model = config.apiKeyModel ?? DEFAULT_DIRECT_API_KEY_CONFIG.model
      let safeHost: string | null = null
      try {
        safeHost = validateAiProviderBaseUrl(
          config.apiKeyBaseUrl ?? DEFAULT_DIRECT_API_KEY_CONFIG.baseUrl
        ).host
      } catch {
        safeHost = null
      }
      return {
        detected: {
          ...base,
          available: hasKey && Boolean(safeHost),
          executablePath: safeHost,
          versionText: hasKey ? `${protocol} / ${model}` : null,
          supportsJsonSchema: true,
          reason: hasKey ? (safeHost ? null : 'Invalid Direct API Key base URL') : 'No encrypted Direct API Key stored yet'
        },
        launch: null
      }
    }

    if (provider === 'ollama') {
      const validated = validateLoopbackOllamaBaseUrl(config.ollamaBaseUrl ?? DEFAULT_OLLAMA_BASE_URL)
      return {
        detected: {
          ...base,
          executablePath: validated.host,
          available: true
        },
        launch: null
      }
    }

    if (provider === 'manual_paste') {
      return {
        detected: {
          ...base,
          available: true,
          supportsJsonSchema: false,
          reason: agentText('cli_manualAvailable')
        },
        launch: null
      }
    }

    let executablePath: string | null = null
    if (provider === 'agy' || provider === 'codex' || provider === 'claude') {
      executablePath = this.resolveBindableExecutablePath(provider)
      if (
        !executablePath &&
        provider === 'claude' &&
        config.approvedCustomCliPath &&
        CLAUDE_BIN_BASENAME_PATTERN.test(basenameForPlatform(config.approvedCustomCliPath, this.platform)) &&
        this.fileExists(config.approvedCustomCliPath)
      ) {
        executablePath = config.approvedCustomCliPath
      }
    } else {
      if (!config.approvedCustomCliPath) {
        return { detected: { ...base, reason: agentText('cli_chooseExecutable') }, launch: null }
      }
      executablePath = this.fileExists(config.approvedCustomCliPath)
        ? config.approvedCustomCliPath
        : null
      if (!executablePath) {
        return { detected: { ...base, reason: agentText('cli_chooseAgain') }, launch: null }
      }
    }

    if (!executablePath) {
      return {
        detected: { ...base, reason: agentText('cli_noPath') },
        launch: null
      }
    }

    const launch = this.buildLaunchSpec(executablePath)
    if ('error' in launch) {
      return {
        detected: {
          ...base,
          executablePath: basenameForPlatform(executablePath, this.platform),
          reason: launch.error
        },
        launch: null
      }
    }
    return {
      detected: {
        ...base,
        // Never leak full user home directory path to renderer; display basename only.
        executablePath: basenameForPlatform(executablePath, this.platform),
        available: true
      },
      launch
    }
  }

  private buildLaunchSpec(executablePath: string): LaunchSpec | { error: string } {
    const ext = path.extname(executablePath).toLowerCase()
    if (this.platform !== 'win32' || !SHIM_EXTENSIONS.has(ext)) {
      return { command: executablePath, prefixArgs: [] }
    }
    let shimText: string
    try {
      shimText = fs.readFileSync(executablePath, 'utf8')
    } catch {
      return { error: agentText('cli_wrapper') }
    }
    const entry = parseNpmShimEntrypoint(shimText, path.dirname(executablePath))
    if (!entry || !isAbsolutePathForPlatform(entry, this.platform) || !this.fileExists(entry)) {
      return { error: agentText('cli_wrapperEntry') }
    }
    const sibling = path.join(path.dirname(executablePath), 'node.exe')
    const nodePath = this.fileExists(sibling)
      ? sibling
      : resolveExecutableInTrustedPath(['node.exe'], this.env, this.platform, this.fileExists)
    if (!nodePath || !isAbsolutePathForPlatform(nodePath, this.platform) || !this.fileExists(nodePath)) {
      return { error: agentText('cli_nodeMissing') }
    }
    return { command: nodePath, prefixArgs: [entry] }
  }

  private async probeVersion(launch: LaunchSpec): Promise<string | null> {
    const result = await this.captureProcess(
      launch.command,
      [...launch.prefixArgs, '--version'],
      PROBE_TIMEOUT_MS
    )
    if (!result || result.code !== 0) return null
    const line = `${result.stdout}\n${result.stderr}`
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l.length > 0)
    return line ? line.slice(0, 120) : null
  }

  private captureProcess(command: string, args: string[], timeoutMs: number): Promise<CaptureResult | null> {
    return new Promise((resolve) => {
      let settled = false
      let stdout = ''
      let stderr = ''
      const controller = new AbortController()
      const finish = (value: CaptureResult | null): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(value)
      }
      const timer = setTimeout(() => {
        controller.abort()
        finish(null)
      }, timeoutMs)
      let child: ChildProcess
      try {
        child = this.spawnImpl(command, args, {
          shell: false,
          windowsHide: true,
          signal: controller.signal,
          env: buildMinimalChildEnv(this.env),
          stdio: ['ignore', 'pipe', 'pipe']
        })
      } catch {
        finish(null)
        return
      }
      child.stdout?.on('data', (chunk: Buffer | string) => {
        if (stdout.length < 64 * 1024) stdout += chunk.toString()
      })
      child.stderr?.on('data', (chunk: Buffer | string) => {
        if (stderr.length < 64 * 1024) stderr += chunk.toString()
      })
      child.on('error', () => finish(null))
      child.on('close', (code: number | null) => finish({ code, stdout, stderr }))
    })
  }

  // ----- run -----------------------------------------------------------------

  private getActiveAnalysisRun(): ActiveRun | null {
    for (const run of this.activeRuns.values()) {
      if (run.kind === 'analysis') return run
    }
    return null
  }

  private getPrimaryActiveRunId(): string | null {
    const analysis = this.getActiveAnalysisRun()
    if (analysis) return analysis.runId
    const first = this.activeRuns.values().next()
    return first.done ? null : first.value.runId
  }

  private countActiveFollowUps(): number {
    let count = 0
    for (const run of this.activeRuns.values()) {
      if (run.kind === 'followup') count += 1
    }
    return count
  }

  isRunning(): boolean {
    return this.activeRuns.size > 0
  }

  cancelRun(input?: CancelLocalAgentRunInput): CancelLocalAgentRunResult {
    if (this.activeRuns.size === 0) return { cancelled: false, activeRunId: null }

    if (input?.runId) {
      const target = this.activeRuns.get(input.runId)
      if (!target) {
        return { cancelled: false, activeRunId: this.getPrimaryActiveRunId() }
      }
      if (!target.reason) target.reason = 'cancel'
      // Terminate process tree FIRST (awaiting taskkill /T /F on Windows before SIGKILL),
      // and never race AbortSignal against Windows tree kill!
      this.triggerKillTree(target)
      target.controller.abort()
      return { cancelled: true, activeRunId: target.runId }
    }

    // Cancel ALL active runs (both structured analysis and follow-up Q&A) on lock / profile switch / global cancel.
    const primaryRunId = this.getPrimaryActiveRunId()
    for (const run of this.activeRuns.values()) {
      if (!run.reason) run.reason = 'cancel'
      this.triggerKillTree(run)
      run.controller.abort()
    }
    return { cancelled: true, activeRunId: primaryRunId }
  }

  private triggerKillTree(active: ActiveRun): void {
    active.onTerminate?.()
    if (!active.child || active.killPromise) return
    active.killPromise = this.killTreeAsync(active.child)
  }

  async runLocalAnalysis(
    input: RunLocalAgentAnalysisExtendedInput = {}
  ): Promise<RunLocalAgentAnalysisResultWithTelemetry> {
    // Claim the single-flight analysis slot synchronously BEFORE capturing per-run context or awaiting!
    if (this.getActiveAnalysisRun()) {
      throw new DbEngineError('AGENT_RUN_IN_PROGRESS', agentText('cli_busy'))
    }
    const runId =
      typeof input.runId === 'string' && input.runId.trim() ? input.runId.trim().slice(0, 100) : randomUUID()
    if (this.activeRuns.has(runId)) {
      throw new DbEngineError('AGENT_RUN_IN_PROGRESS', agentText('cli_busy'))
    }
    const runContext = this.deps.captureRunContext ? this.deps.captureRunContext(runId) : null
    const active: ActiveRun = {
      runId,
      kind: 'analysis',
      controller: new AbortController(),
      reason: null,
      child: null,
      runContext,
      killPromise: null,
      closePromise: null
    }
    this.activeRuns.set(runId, active)
    const startedAt = Date.now()
    let tmpDir: string | null = null
    let timer: NodeJS.Timeout | null = null
    let streamTracker: RunStreamTracker | null = null

    try {
      const config = this.loadPersistedConfig()
      const provider = input.provider ?? config.preferredProvider
      if (!isOneOf(AGENT_PROVIDER_IDS, provider)) throw validationError(agentText('cli_unknownProvider'))
      if (provider === 'manual_paste') {
        throw validationError(agentText('cli_useImport'))
      }
      const strategyLens = input.strategyLens ?? config.defaultStrategyLens
      if (!isOneOf(STRATEGY_LENS_IDS, strategyLens)) throw validationError(agentText('cli_unsupportedLens'))
      const scope = input.scope ?? 'net_worth'
      if (!isOneOf(VIEW_SCOPES, scope)) throw validationError(agentText('cli_unsupportedScope'))
      const groupScopeKey = input.groupScopeKey ?? 'ALL'
      if (typeof groupScopeKey !== 'string' || !groupScopeKey.trim() || groupScopeKey.length > 200) {
        throw validationError(agentText('cli_invalidGroup'))
      }
      if (input.asOfDate !== undefined && !ISO_DATE_PATTERN.test(String(input.asOfDate))) {
        throw validationError(agentText('cli_date'))
      }
      if (
        (input.targetMode !== undefined && !isOneOf(AGENT_TARGET_MODES, input.targetMode)) ||
        (input.targetMode === 'single_symbol' && input.focusSymbols?.length !== 1) ||
        (input.targetMode === 'watchlist_batch' && (input.focusSymbols?.length ?? 0) < 1)
      ) {
        throw validationError(agentText('cli_invalidFocus'))
      }
      let focusSymbols: string[] | undefined
      if (input.focusSymbols !== undefined) {
        if (
          !Array.isArray(input.focusSymbols) ||
          input.focusSymbols.length > 30 ||
          !input.focusSymbols.every((s) => typeof s === 'string' && s.trim().length > 0 && s.length <= 40)
        ) {
          throw validationError(agentText('cli_invalidFocus'))
        }
        focusSymbols = input.focusSymbols.map((s) => s.trim())
      }
      const explicitModelOverride =
        typeof input.modelOverride === 'string' && input.modelOverride.trim()
          ? input.modelOverride.trim()
          : null
      if (explicitModelOverride && !MODEL_OVERRIDE_PATTERN.test(explicitModelOverride)) {
        throw validationError(agentText('cli_model'))
      }
      const modelOverride = explicitModelOverride ?? config.defaultModelOverride ?? null
      const debateMode = input.debateMode === true
      // Always honor saved privacy config when caller omits explicit includeAmounts / privacyRatioOnly
      const { includeAmounts, privacyRatioOnly } = resolveAgentPrivacyFlags(
        input,
        config.privacyMode === 'full_amounts' && config.includeAmounts
      )

      const resolved = provider === 'ollama' || provider === 'api_key' ? null : this.resolveProvider(provider, config)
      if (provider !== 'ollama' && provider !== 'api_key' && (!resolved || !resolved.launch || !resolved.detected.available)) {
        throw new DbEngineError(
          'AGENT_CLI_UNAVAILABLE',
          agentText('cli_unavailable', {
            provider: resolved?.detected.displayName ?? PROVIDER_DISPLAY_NAMES[provider],
            reason: resolved?.detected.reason ?? agentText('cli_unknown')
          })
        )
      }
      if (provider === 'api_key' && !hasEncryptedAiApiKey(this.deps.securityDir)) {
        throw new DbEngineError(
          'AGENT_CLI_UNAVAILABLE',
          agentText('cli_unavailable', {
            provider: PROVIDER_DISPLAY_NAMES.api_key,
            reason: 'No encrypted Direct API Key stored yet'
          })
        )
      }
      this.throwIfCancelled(active)

      const built = await this.deps.buildPrompt({
        scope,
        groupScopeKey,
        asOfDate: input.asOfDate,
        strategyLens,
        includeAmounts,
        privacyRatioOnly,
        targetMode: input.targetMode,
        focusSymbols,
        target: provider
      })
      this.throwIfCancelled(active)

      streamTracker = this.createStreamTracker({
        runId,
        kind: 'analysis',
        provider,
        symbol: focusSymbols?.length === 1 ? focusSymbols[0] : undefined,
        privacyMode: built.privacyMode,
        startedAt
      })
      streamTracker.emitStarting()
      const initialDegraded = extractDegradedSourcesFromBuiltPrompt(built)
      if (initialDegraded.length > 0) {
        streamTracker.recordDegraded(initialDegraded)
      }

      const effectiveCrossAssetContext = resolveCrossAssetContextForRun(
        input.crossAssetContext,
        input.crossAssetInput,
        built
      )
      const effectiveRiskContext = resolveRiskContextForRun(input.riskContext, built)
      const guidanceSuffix = buildStructuredAnalysisGuidanceSuffix({
        crossAssetContext: effectiveCrossAssetContext,
        riskContext: effectiveRiskContext,
        includeMultiLensGuidance: input.enableMultiLensGuidance === true || debateMode,
        debateMode,
        privacyMode: built.privacyMode
      })
      const effectiveCombinedPrompt = guidanceSuffix
        ? `${built.combinedPrompt}\n\n${guidanceSuffix}`
        : built.combinedPrompt

      const activeOutputSchema = debateMode
        ? buildDebateResearchArtifactJsonSchema()
        : RESEARCH_ARTIFACT_JSON_SCHEMA

      let envelope: { text: string; modelLabel: string | null; isError: boolean }

      if (provider === 'api_key') {
        const apiKey = readEncryptedAiApiKey(this.deps.securityDir, this.safeStorage)
        if (!apiKey) {
          throw new DbEngineError(
            'AGENT_CLI_UNAVAILABLE',
            agentText('cli_unavailable', {
              provider: PROVIDER_DISPLAY_NAMES.api_key,
              reason: 'OS safeStorage unavailable or Direct API Key not stored'
            })
          )
        }
        const protocol = config.apiKeyProtocol ?? DEFAULT_DIRECT_API_KEY_CONFIG.providerProtocol
        const baseUrl = config.apiKeyBaseUrl ?? DEFAULT_DIRECT_API_KEY_CONFIG.baseUrl
        const targetModel = modelOverride ?? config.apiKeyModel ?? DEFAULT_DIRECT_API_KEY_CONFIG.model
        const apiPromptWithSchema = `${effectiveCombinedPrompt}\n\n### Required JSON Schema\n\`\`\`json\n${JSON.stringify(activeOutputSchema, null, 2)}\n\`\`\``
        this.throwIfCancelled(active)
        try {
          const completion = await runDirectApiKeyCompletion({
            protocol,
            baseUrl,
            model: targetModel,
            apiKey,
            userPrompt: apiPromptWithSchema,
            timeoutSeconds: config.timeoutSeconds,
            jsonMode: true,
            signal: active.controller.signal,
            fetchFn: this.apiKeyFetchImpl
          })
          streamTracker.ingestStdoutChunk(Buffer.from(completion.text, 'utf8'))
          streamTracker.finishStdout()
          envelope = {
            text: completion.text,
            modelLabel: `${protocol}:${completion.model}`,
            isError: false
          }
        } catch (err) {
          if (err instanceof DirectApiKeyError) {
            if (active.reason === 'cancel') {
              throw new DbEngineError('CANCELLED', agentText('cli_cancelled'), err)
            }
            if (err.code === 'API_KEY_MISSING' || err.code === 'SAFE_STORAGE_UNAVAILABLE') {
              throw new DbEngineError('AGENT_CLI_UNAVAILABLE', err.message, err)
            }
            throw new DbEngineError('AGENT_EXECUTION_FAILED', err.message, err)
          }
          throw err
        }
      } else if (provider === 'ollama') {
        const ollamaBaseUrl = config.ollamaBaseUrl ?? DEFAULT_OLLAMA_BASE_URL
        validateLoopbackOllamaBaseUrl(ollamaBaseUrl)
        let targetOllamaModel = modelOverride ?? config.ollamaModel ?? null
        if (!targetOllamaModel) {
          const detected = await listLocalOllamaModelsClient(ollamaBaseUrl, {
            timeoutMs: 3_000,
            signal: active.controller.signal,
            requestImpl: this.ollamaRequestImpl,
            nowProvider: this.now
          })
          targetOllamaModel = detected.models[0]?.name ?? null
        }
        if (!targetOllamaModel) {
          throw new DbEngineError(
            'AGENT_CLI_UNAVAILABLE',
            agentText('cli_unavailable', {
              provider: PROVIDER_DISPLAY_NAMES.ollama,
              reason: 'No local Ollama model selected or installed on 127.0.0.1'
            })
          )
        }
        const ollamaPromptWithSchema = debateMode
          ? `${effectiveCombinedPrompt}\n\n### Debate JSON Schema\n\`\`\`json\n${JSON.stringify(activeOutputSchema, null, 2)}\n\`\`\``
          : effectiveCombinedPrompt
        this.throwIfCancelled(active)
        try {
          const completion = await runOllamaCompletion({
            baseUrl: ollamaBaseUrl,
            model: targetOllamaModel,
            userPrompt: ollamaPromptWithSchema,
            timeoutMs: config.timeoutSeconds * 1000,
            jsonFormat: true,
            signal: active.controller.signal,
            requestImpl: this.ollamaRequestImpl
          })
          streamTracker.ingestStdoutChunk(Buffer.from(completion.text, 'utf8'))
          streamTracker.finishStdout()
          envelope = {
            text: completion.text,
            modelLabel: completion.model,
            isError: false
          }
        } catch (err) {
          if (err instanceof OllamaLocalError) {
            if (err.code === 'SSRF_BLOCKED') throw err
            if (err.code === 'CANCELLED' || active.reason === 'cancel') {
              throw new DbEngineError('CANCELLED', agentText('cli_cancelled'), err)
            }
            if (err.code === 'UNREACHABLE') {
              throw new DbEngineError('AGENT_CLI_UNAVAILABLE', err.message, err)
            }
            throw new DbEngineError('AGENT_EXECUTION_FAILED', err.message, err)
          }
          throw err
        }
      } else {
        let tempRoot = this.deps.tempRootDir ?? os.tmpdir()
        if (typeof tempRoot === 'function') {
          if (!runContext) throw new DbEngineError('CONFLICT', agentText('cli_cancelled'))
          tempRoot = tempRoot(runContext.expectedProfile)
        }
        fs.mkdirSync(tempRoot, { recursive: true, mode: 0o700 })
        tmpDir = fs.mkdtempSync(path.join(tempRoot, AGENT_TEMP_DIR_PREFIX))
        const schemaFile = path.join(tmpDir, 'schema.json')
        const promptFile = path.join(tmpDir, 'prompt.txt')
        const outputFile = path.join(tmpDir, 'output.json')
        fs.writeFileSync(schemaFile, JSON.stringify(activeOutputSchema, null, 2), {
          encoding: 'utf8',
          mode: 0o600
        })

        let argv: string[]
        let stdinPayload: string | null = effectiveCombinedPrompt
        let readsOutputFile = false

        const isClaudeRun =
          provider === 'claude' ||
          (provider === 'custom_cli' &&
            (config.customCliArgsPreset === 'claude_code_json' ||
              Boolean(
                config.approvedCustomCliPath &&
                  CLAUDE_BIN_BASENAME_PATTERN.test(
                    basenameForPlatform(config.approvedCustomCliPath, this.platform)
                  )
              )))

        if (provider === 'agy') {
          // Verified agy 1.5.28 stdin NDJSON stream-json protocol (ZERO prompt in argv, unit-suffixed timeout)
          argv = [
            '--input-format',
            'stream-json',
            '--output-format',
            'stream-json',
            '--json-schema',
            schemaFile,
            '--disable-slash-commands',
            '--sandbox',
            '--print-timeout',
            `${config.timeoutSeconds}s`
          ]
          if (modelOverride) argv.push('--model', modelOverride)
          stdinPayload = buildAgyStreamJsonStdin(effectiveCombinedPrompt)
        } else if (provider === 'codex') {
          argv = ['exec', '--sandbox', 'read-only', '--skip-git-repo-check', '--output-schema', schemaFile, '-o', outputFile]
          if (modelOverride) argv.push('-m', modelOverride)
          argv.push('-')
          readsOutputFile = true
        } else if (isClaudeRun) {
          // Official Claude Code CLI non-interactive structured JSON output flags (stdin prompt, NEVER invalid --schema)
          argv = [
            '--print',
            '--output-format',
            'json',
            '--json-schema',
            JSON.stringify(activeOutputSchema)
          ]
          if (modelOverride) argv.push('--model', modelOverride)
          stdinPayload = effectiveCombinedPrompt
          readsOutputFile = false
        } else {
          const presetSpec = buildCustomPresetArgs(config.customCliArgsPreset, {
            promptFile,
            schemaFile,
            outputFile
          })
          argv = [...presetSpec.argv]
          if (modelOverride) argv.push('--model', modelOverride)
          readsOutputFile = presetSpec.readsOutputFile
          if (presetSpec.writesPromptFile) {
            fs.writeFileSync(promptFile, effectiveCombinedPrompt, { encoding: 'utf8', mode: 0o600 })
            stdinPayload = null
          }
        }

        this.throwIfCancelled(active)
        timer = setTimeout(() => {
          if (!active.reason) active.reason = 'timeout'
          this.triggerKillTree(active)
          active.controller.abort()
        }, config.timeoutSeconds * 1000 + (provider === 'agy' ? KILL_GRACE_MS : 0))

        const exec = await this.executeAgent(
          active,
          resolved!.launch!.command,
          [...resolved!.launch!.prefixArgs, ...argv],
          tmpDir,
          stdinPayload,
          streamTracker
        )
        streamTracker.finishStdout()
        if (timer) clearTimeout(timer)
        timer = null

        if (active.reason === 'cancel') throw new DbEngineError('CANCELLED', agentText('cli_cancelled'))
        if (active.reason === 'timeout') {
          throw new DbEngineError(
            'AGENT_EXECUTION_FAILED',
            agentText('cli_timeout', { seconds: config.timeoutSeconds })
          )
        }
        if (active.reason === 'overflow') {
          throw new DbEngineError('AGENT_OUTPUT_INVALID', agentText('cli_tooLarge'))
        }
        if (exec.spawnError) {
          throw new DbEngineError('AGENT_EXECUTION_FAILED', agentText('cli_spawn', { error: exec.spawnError }))
        }
        if (exec.code !== 0) {
          const tail = buildSafeStderrTail(exec.stderr, effectiveCombinedPrompt)
          throw new DbEngineError(
            'AGENT_EXECUTION_FAILED',
            agentText('cli_exit', { code: exec.code ?? 'null', tail: tail ? ' ' + tail : '' })
          )
        }

        let rawText = ''
        if (readsOutputFile) {
          const fileText = readBoundedOutputFile(outputFile, AGENT_OUTPUT_BYTE_CAP)
          if (fileText !== null) rawText = fileText
        }
        if (!rawText.trim()) rawText = exec.stdout

        envelope =
          provider === 'agy' ? parseAgyStreamJsonOutput(rawText) : unwrapAgentEnvelope(rawText)
        if (envelope.isError) {
          const tail = buildSafeStderrTail(envelope.text, effectiveCombinedPrompt)
          throw new DbEngineError('AGENT_EXECUTION_FAILED', agentText('cli_failure', { tail: tail ? ' ' + tail : '' }))
        }
      }
      const parsed = parseAndValidateResearchArtifact(envelope.text)
      if (!parsed.ok) {
        throw new DbEngineError(
          'AGENT_OUTPUT_INVALID',
          formatParseError(parsed.error, parsed.details)
        )
      }

      const degradedDataSources = streamTracker.getDegradedDataSources()
      const degradedEnforcement =
        degradedDataSources.length > 0
          ? enforceDegradedDataConfidenceGuardrail(parsed.payload, degradedDataSources)
          : null
      let effectivePayload = degradedEnforcement ? degradedEnforcement.payload : parsed.payload
      const effectiveWarnings =
        degradedEnforcement && degradedEnforcement.confidenceCapped
          ? [
              ...parsed.warnings,
              `Degraded data sources (${degradedDataSources.join(', ')}): conservative confidence applied to ${degradedEnforcement.downgradedSymbols.join(', ')}`
            ]
          : [...parsed.warnings]

      const expandedRiskMaps = expandRiskMapsForScopeBinding(effectiveRiskContext, built.scopeBinding)
      const multiLensSynthesis = deriveMultiLensSynthesisFromArtifact(effectivePayload, {
        reserveStatus: effectiveRiskContext?.reserveStatus,
        reserveRedlineBreached: effectiveRiskContext?.reserveRedlineBreached,
        singlePositionWeightPct: effectiveRiskContext?.singlePositionWeightPct,
        positionWeightPctByKey: expandedRiskMaps.positionWeightPctByKey,
        isExistingHoldingByKey: expandedRiskMaps.isExistingHoldingByKey,
        concentrationLimitPct: effectiveRiskContext?.concentrationLimitPct,
        dataConfidence: effectiveRiskContext?.dataConfidence,
        isExistingHolding: effectiveRiskContext?.isExistingHolding,
        degradedDataSources,
        crossAssetContext: effectiveCrossAssetContext
      })

      if (effectiveRiskContext && multiLensSynthesis.riskOverride.triggered && multiLensSynthesis.riskOverride.reason) {
        effectivePayload = applyMultiLensRiskOverrideToPayload(effectivePayload, multiLensSynthesis)
        const overrideWarn = `[Risk Override: ${multiLensSynthesis.riskOverride.severity}] ${multiLensSynthesis.riskOverride.reason}`
        if (!effectiveWarnings.includes(overrideWarn)) {
          effectiveWarnings.push(overrideWarn)
        }
      }

      if (debateMode) {
        const fallbackDebate: ResearchDebateRound = effectivePayload.debate ?? {
          bullCase:
            multiLensSynthesis.bullLens.keyArguments.length > 0
              ? multiLensSynthesis.bullLens.keyArguments.slice(0, 6)
              : effectivePayload.signals.flatMap((s) => s.catalysts).slice(0, 4),
          bearCase:
            multiLensSynthesis.bearLens.keyRisks.length > 0
              ? multiLensSynthesis.bearLens.keyRisks.slice(0, 6)
              : effectivePayload.signals.flatMap((s) => s.risks).slice(0, 4),
          riskOfficerVeto: multiLensSynthesis.riskOverride.triggered
            ? multiLensSynthesis.riskOverride.reason
            : null,
          synthesisConclusion: multiLensSynthesis.arbitrationSummary || effectivePayload.summary
        }

        const collectedTriggers: ResearchInvalidationTrigger[] = [
          ...(effectivePayload.invalidationTriggers ?? []),
          ...effectivePayload.signals.flatMap((s) => s.invalidationTriggers ?? [])
        ]
        if (collectedTriggers.length === 0) {
          for (const sig of effectivePayload.signals) {
            if (sig.stopLossPriceScaled && sig.stopLossPriceScaled > 0) {
              collectedTriggers.push({
                symbol: sig.symbol,
                market: sig.market ?? null,
                direction: 'below',
                price: Number((sig.stopLossPriceScaled / 1_000_000).toFixed(4)),
                currency: sig.currency ?? null,
                conditionText:
                  sig.invalidationCondition ||
                  `${sig.symbol} breaches stop-loss invalidation level`
              })
            } else if (sig.invalidationCondition && sig.invalidationCondition.trim()) {
              const dir: 'above' | 'below' =
                /(?:above|over|breakout|涨破|突破|高于)/i.test(sig.invalidationCondition)
                  ? 'above'
                  : 'below'
              collectedTriggers.push({
                symbol: sig.symbol,
                market: sig.market ?? null,
                direction: dir,
                price: null,
                currency: sig.currency ?? null,
                conditionText: sig.invalidationCondition.trim()
              })
            }
          }
        }
        const seenTriggerKeys = new Set<string>()
        const dedupedTriggers = collectedTriggers.filter((tr) => {
          const key = `${tr.symbol}:${tr.direction}:${tr.price ?? 'none'}:${tr.conditionText}`
          if (seenTriggerKeys.has(key)) return false
          seenTriggerKeys.add(key)
          return true
        })

        effectivePayload = {
          ...effectivePayload,
          debateMode: true,
          debate: fallbackDebate,
          invalidationTriggers: dedupedTriggers
        }
      }

      const guardrailAudit = evaluateAgentGuardrailConsistency(effectivePayload, {
        degradedDataSources,
        retriesCount: streamTracker.retriesCount
      })

      const allowedFocusSymbols =
        (input?.targetMode === 'watchlist_batch' || input?.targetMode === 'single_symbol') &&
        focusSymbols &&
        focusSymbols.length > 0
          ? focusSymbols
          : undefined

      // Schema v11 supports native 'claude' & 'ollama' in `agent_analysis_reports.provider` CHECK constraint.
      const persistedProvider: AgentProviderId = provider
      const persistedModelLabel =
        provider === 'claude'
          ? modelOverride
            ? `Claude Code (${modelOverride})`
            : envelope.modelLabel
              ? /^Claude Code\b/i.test(envelope.modelLabel)
                ? envelope.modelLabel
                : `Claude Code (${envelope.modelLabel})`
              : CLAUDE_CLI_DISPLAY_LABEL
          : provider === 'ollama'
            ? envelope.modelLabel
              ? /^Ollama\b/i.test(envelope.modelLabel)
                ? envelope.modelLabel
                : `Ollama (${envelope.modelLabel})`
              : modelOverride
                ? `Ollama (${modelOverride})`
                : 'Ollama'
            : (modelOverride ?? envelope.modelLabel)

      const persisted = this.deps.persistResult({
        payload: effectivePayload,
        warnings: effectiveWarnings,
        provider: persistedProvider,
        modelLabel: persistedModelLabel,
        strategyLens,
        scope: built.scope,
        groupScopeKey: built.groupScopeKey,
        privacyMode: built.privacyMode,
        includeAmounts,
        asOfDate: built.asOfDate,
        rawResponseText: envelope.text.slice(0, RAW_RESPONSE_KEEP_CHARS),
        promptHash: built.promptHash,
        contextPackSummary: built.contextPackSummary,
        allowedFocusSymbols,
        scopeBinding: built.scopeBinding ?? null,
        runContext: active.runContext
      })
      const boundMultiLensSynthesis: MultiLensSynthesis = {
        ...multiLensSynthesis,
        ...(persisted.report?.id ? { reportId: persisted.report.id } : {})
      }
      const durationMs = Math.max(0, Date.now() - startedAt)
      const telemetry = streamTracker.buildTelemetry(guardrailAudit, durationMs)
      streamTracker.emitCompleted()
      return {
        ...persisted,
        durationMs,
        telemetry,
        ...(effectiveCrossAssetContext ? { crossAssetContext: effectiveCrossAssetContext } : {}),
        multiLensSynthesis: boundMultiLensSynthesis
      }
    } catch (err) {
      if (active.reason === 'cancel' && !(err instanceof DbEngineError && err.code === 'CANCELLED')) {
        const cancelErr = new DbEngineError('CANCELLED', agentText('cli_cancelled'), err)
        streamTracker?.emitError(cancelErr.message)
        throw cancelErr
      }
      streamTracker?.emitError(err instanceof Error ? err.message : String(err))
      throw err
    } finally {
      streamTracker?.dispose()
      if (timer) clearTimeout(timer)
      // Wait for process tree termination and child close (bounded) BEFORE removing temp dir!
      if (active.killPromise) {
        await Promise.race([
          active.killPromise.catch(() => undefined),
          new Promise<void>((r) => setTimeout(r, TASKKILL_TIMEOUT_MS))
        ])
      }
      if (active.closePromise) {
        await Promise.race([
          active.closePromise.catch(() => undefined),
          new Promise<void>((r) => setTimeout(r, CLOSE_DRAIN_TIMEOUT_MS))
        ])
      }
      if (tmpDir) {
        try {
          fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
        } catch {
          // best effort: directory is private and inside the OS temp root
        }
      }
      this.activeRuns.delete(active.runId)
    }
  }

  async askSymbolFollowUp(
    input: RunLockedSymbolFollowUpInput
  ): Promise<SymbolFollowUpResultWithTelemetry> {
    return this.runLockedSymbolFollowUp(input)
  }

  async runLockedSymbolFollowUp(
    input: RunLockedSymbolFollowUpInput
  ): Promise<SymbolFollowUpResultWithTelemetry> {
    if (!input || typeof input !== 'object') {
      throw validationError('Follow-up request payload is required')
    }
    const symbol = typeof input.symbol === 'string' ? input.symbol.trim() : ''
    if (!symbol || symbol.length > 40) {
      throw validationError('Follow-up symbol must be a non-empty string')
    }
    if (!isOneOf(MARKETS, input.market)) {
      throw validationError('Follow-up market is unsupported')
    }
    const question = typeof input.question === 'string' ? input.question.trim() : ''
    if (!question || question.length > 4000) {
      throw validationError('Follow-up question must be a non-empty string')
    }
    if (!isOneOf(AGENT_PRIVACY_MODES, input.privacyMode)) {
      throw validationError(agentText('cli_privacy'))
    }
    if (typeof input.promptText !== 'string') {
      throw validationError('Follow-up promptText must be a string')
    }

    const config = this.loadPersistedConfig()
    const resolvedProvider: AgentProviderId = input.provider ?? config.preferredProvider
    if (!isOneOf(AGENT_PROVIDER_IDS, resolvedProvider)) {
      throw validationError(agentText('cli_unknownProvider'))
    }

    const effectivePrompt =
      input.promptText.trim().length > 0
        ? input.promptText
        : `Locked symbol: ${symbol} (${input.market})\nQuestion: ${question}`

    if (input.copyOnly === true || resolvedProvider === 'manual_paste') {
      return {
        symbol,
        market: input.market,
        question,
        promptText: effectivePrompt,
        answerText: null,
        provider: 'copy_only',
        privacyMode: input.privacyMode,
        lockedToSymbol: true,
        warnings: [],
        answeredAt: this.now().toISOString()
      }
    }

    const resolved =
      resolvedProvider === 'ollama' || resolvedProvider === 'api_key'
        ? null
        : this.resolveProvider(resolvedProvider, config)
    if (
      resolvedProvider !== 'ollama' &&
      resolvedProvider !== 'api_key' &&
      (!resolved || !resolved.launch || !resolved.detected.available)
    ) {
      return {
        symbol,
        market: input.market,
        question,
        promptText: effectivePrompt,
        answerText: null,
        provider: resolvedProvider,
        privacyMode: input.privacyMode,
        lockedToSymbol: true,
        warnings: [
          `Local CLI (${resolved?.detected.displayName ?? PROVIDER_DISPLAY_NAMES[resolvedProvider]}) is unavailable: ${resolved?.detected.reason ?? 'not detected on PATH'}`
        ],
        answeredAt: this.now().toISOString()
      }
    }

    const explicitFollowUpModel =
      typeof input.modelOverride === 'string' && input.modelOverride.trim()
        ? input.modelOverride.trim()
        : null
    if (explicitFollowUpModel && !MODEL_OVERRIDE_PATTERN.test(explicitFollowUpModel)) {
      throw validationError(agentText('cli_model'))
    }
    const followUpModelOverride = explicitFollowUpModel ?? config.defaultModelOverride ?? null

    if (this.countActiveFollowUps() >= AGENT_MAX_CONCURRENT_FOLLOWUPS) {
      throw new DbEngineError('AGENT_RUN_IN_PROGRESS', agentText('cli_busy'))
    }

    const followUpRunId =
      typeof input.runId === 'string' && input.runId.trim()
        ? input.runId.trim().slice(0, 100)
        : `followup-${randomUUID()}`
    if (this.activeRuns.has(followUpRunId)) {
      throw new DbEngineError('AGENT_RUN_IN_PROGRESS', agentText('cli_busy'))
    }
    const runContext = this.deps.captureRunContext ? this.deps.captureRunContext(followUpRunId) : null
    const followUpRun: ActiveRun = {
      runId: followUpRunId,
      kind: 'followup',
      controller: new AbortController(),
      reason: null,
      child: null,
      runContext,
      killPromise: null,
      closePromise: null
    }
    this.activeRuns.set(followUpRunId, followUpRun)
    const startedAt = Date.now()
    const streamTracker = this.createStreamTracker({
      runId: followUpRunId,
      kind: 'follow_up',
      provider: resolvedProvider,
      symbol,
      privacyMode: input.privacyMode,
      startedAt
    })
    let tmpDir: string | null = null
    let timer: NodeJS.Timeout | null = null

    const finalizeFollowUpError = (warning: string): SymbolFollowUpResultWithTelemetry => {
      streamTracker.emitError(warning)
      const guardrail = evaluateAgentGuardrailConsistency(null, {
        degradedDataSources: streamTracker.getDegradedDataSources(),
        retriesCount: streamTracker.retriesCount
      })
      return {
        symbol,
        market: input.market,
        question,
        promptText: effectivePrompt,
        answerText: null,
        provider: resolvedProvider,
        privacyMode: input.privacyMode,
        lockedToSymbol: true,
        warnings: [warning],
        answeredAt: this.now().toISOString(),
        telemetry: streamTracker.buildTelemetry(guardrail, Math.max(0, Date.now() - startedAt))
      }
    }

    try {
      streamTracker.emitStarting()
      if (Array.isArray(input.degradedDataSources) && input.degradedDataSources.length > 0) {
        streamTracker.recordDegraded(input.degradedDataSources)
      }

      let extracted: { text: string | null; isError: boolean; errorText: string | null }

      if (resolvedProvider === 'api_key') {
        const apiKey = readEncryptedAiApiKey(this.deps.securityDir, this.safeStorage)
        if (!apiKey) {
          return finalizeFollowUpError('Direct API Key is not configured or OS safeStorage is unavailable')
        }
        const protocol = config.apiKeyProtocol ?? DEFAULT_DIRECT_API_KEY_CONFIG.providerProtocol
        const baseUrl = config.apiKeyBaseUrl ?? DEFAULT_DIRECT_API_KEY_CONFIG.baseUrl
        const targetModel = followUpModelOverride ?? config.apiKeyModel ?? DEFAULT_DIRECT_API_KEY_CONFIG.model
        this.throwIfCancelled(followUpRun)
        const completion = await runDirectApiKeyCompletion({
          protocol,
          baseUrl,
          model: targetModel,
          apiKey,
          userPrompt: effectivePrompt,
          timeoutSeconds: config.timeoutSeconds,
          jsonMode: false,
          signal: followUpRun.controller.signal,
          fetchFn: this.apiKeyFetchImpl
        })
        streamTracker.ingestStdoutChunk(Buffer.from(completion.text, 'utf8'))
        streamTracker.finishStdout()
        extracted = { text: completion.text, isError: false, errorText: null }
      } else if (resolvedProvider === 'ollama') {
        const ollamaBaseUrl = config.ollamaBaseUrl ?? DEFAULT_OLLAMA_BASE_URL
        validateLoopbackOllamaBaseUrl(ollamaBaseUrl)
        let targetOllamaModel = followUpModelOverride ?? config.ollamaModel ?? null
        if (!targetOllamaModel) {
          const detected = await listLocalOllamaModelsClient(ollamaBaseUrl, {
            timeoutMs: 3_000,
            signal: followUpRun.controller.signal,
            requestImpl: this.ollamaRequestImpl,
            nowProvider: this.now
          })
          targetOllamaModel = detected.models[0]?.name ?? null
        }
        if (!targetOllamaModel) {
          return finalizeFollowUpError('Local Ollama (127.0.0.1) has no selected or installed model')
        }
        this.throwIfCancelled(followUpRun)
        const completion = await runOllamaCompletion({
          baseUrl: ollamaBaseUrl,
          model: targetOllamaModel,
          userPrompt: effectivePrompt,
          timeoutMs: config.timeoutSeconds * 1000,
          jsonFormat: false,
          signal: followUpRun.controller.signal,
          requestImpl: this.ollamaRequestImpl
        })
        streamTracker.ingestStdoutChunk(Buffer.from(completion.text, 'utf8'))
        streamTracker.finishStdout()
        extracted = { text: completion.text, isError: false, errorText: null }
      } else {
        const tempRoot =
          typeof this.deps.tempRootDir === 'function'
            ? this.deps.tempRootDir(runContext?.expectedProfile ?? 'real')
            : (this.deps.tempRootDir ?? os.tmpdir())
        fs.mkdirSync(tempRoot, { recursive: true, mode: 0o700 })
        tmpDir = fs.mkdtempSync(path.join(tempRoot, AGENT_TEMP_DIR_PREFIX))
        const promptFile = path.join(tmpDir, 'followup-prompt.txt')
        const outputFile = path.join(tmpDir, 'followup-output.txt')

        let argv: string[]
        let stdinPayload: string | null = effectivePrompt
        let readsOutputFile = false

        if (resolvedProvider === 'agy') {
          argv = [
            '--input-format',
            'stream-json',
            '--output-format',
            'stream-json',
            '--disable-slash-commands',
            '--sandbox',
            '--print-timeout',
            `${config.timeoutSeconds}s`
          ]
          if (followUpModelOverride) argv.push('--model', followUpModelOverride)
          stdinPayload = buildAgyStreamJsonStdin(effectivePrompt)
        } else if (resolvedProvider === 'codex') {
          argv = [
            'exec',
            '--sandbox',
            'read-only',
            '--skip-git-repo-check',
            '-o',
            outputFile
          ]
          if (followUpModelOverride) argv.push('-m', followUpModelOverride)
          argv.push('-')
          readsOutputFile = true
        } else if (resolvedProvider === 'claude' || config.customCliArgsPreset === 'claude_code_json') {
          argv = ['--print']
          if (followUpModelOverride) argv.push('--model', followUpModelOverride)
        } else if (config.customCliArgsPreset === 'prompt_file_arg') {
          fs.writeFileSync(promptFile, effectivePrompt, { encoding: 'utf8', mode: 0o600 })
          argv = ['--prompt-file', promptFile]
          if (followUpModelOverride) argv.push('--model', followUpModelOverride)
          stdinPayload = null
        } else if (config.customCliArgsPreset === 'output_file_arg') {
          argv = ['--output', outputFile]
          if (followUpModelOverride) argv.push('--model', followUpModelOverride)
          readsOutputFile = true
        } else {
          const isClaudeBinary = Boolean(
            config.approvedCustomCliPath &&
              CLAUDE_BIN_BASENAME_PATTERN.test(
                basenameForPlatform(config.approvedCustomCliPath, this.platform)
              )
          )
          argv = isClaudeBinary ? ['--print'] : []
          if (followUpModelOverride) argv.push('--model', followUpModelOverride)
        }

        this.throwIfCancelled(followUpRun)
        timer = setTimeout(() => {
          if (!followUpRun.reason) followUpRun.reason = 'timeout'
          this.triggerKillTree(followUpRun)
          followUpRun.controller.abort()
        }, config.timeoutSeconds * 1000 + (resolvedProvider === 'agy' ? KILL_GRACE_MS : 0))

        const exec = await this.executeAgent(
          followUpRun,
          resolved!.launch!.command,
          [...resolved!.launch!.prefixArgs, ...argv],
          tmpDir,
          stdinPayload,
          streamTracker
        )
        streamTracker.finishStdout()
        if (timer) clearTimeout(timer)
        timer = null

        if (followUpRun.reason === 'cancel') {
          throw new DbEngineError('CANCELLED', agentText('cli_cancelled'))
        }
        if (followUpRun.reason === 'timeout') {
          return finalizeFollowUpError(`Local CLI follow-up timed out after ${config.timeoutSeconds}s`)
        }
        if (followUpRun.reason === 'overflow') {
          return finalizeFollowUpError('Local CLI follow-up output exceeded safety cap')
        }
        if (exec.spawnError) {
          return finalizeFollowUpError(`Local CLI failed to launch: ${exec.spawnError}`)
        }
        if (exec.code !== 0) {
          const tail = buildSafeStderrTail(exec.stderr, effectivePrompt)
          return finalizeFollowUpError(
            `Local CLI exited with code ${exec.code ?? 'null'}${tail ? `: ${tail}` : ''}`
          )
        }

        let rawText = ''
        if (readsOutputFile) {
          try {
            const fileText = readBoundedOutputFile(outputFile, AGENT_OUTPUT_BYTE_CAP)
            if (fileText !== null) rawText = fileText
          } catch {
            // Fall back to stdout if output file was rejected or missing
          }
        }
        if (!rawText.trim()) rawText = exec.stdout

        extracted = extractFollowUpAnswerText(resolvedProvider, rawText)
      }
      if (extracted.isError) {
        const tail = buildSafeStderrTail(extracted.errorText ?? '', effectivePrompt)
        return finalizeFollowUpError(`Local CLI returned an error${tail ? `: ${tail}` : ''}`)
      }

      if (!extracted.text) {
        return finalizeFollowUpError('Local CLI exited cleanly but returned an empty answer')
      }

      const warnings: string[] = []
      let answerText = extracted.text
      if (answerText.length > FOLLOW_UP_ANSWER_MAX_CHARS) {
        answerText = answerText.slice(0, FOLLOW_UP_ANSWER_MAX_CHARS)
        warnings.push(`Answer truncated to ${FOLLOW_UP_ANSWER_MAX_CHARS} characters`)
      }

      const guardrailAudit = evaluateAgentGuardrailConsistency(null, {
        degradedDataSources: streamTracker.getDegradedDataSources(),
        retriesCount: streamTracker.retriesCount
      })
      const durationMs = Math.max(0, Date.now() - startedAt)
      const telemetry = streamTracker.buildTelemetry(guardrailAudit, durationMs)
      streamTracker.emitCompleted()

      return {
        symbol,
        market: input.market,
        question,
        promptText: effectivePrompt,
        answerText,
        provider: resolvedProvider,
        privacyMode: input.privacyMode,
        lockedToSymbol: true,
        warnings,
        answeredAt: this.now().toISOString(),
        telemetry
      }
    } catch (err) {
      if (followUpRun.reason === 'cancel' || (err instanceof DbEngineError && err.code === 'CANCELLED')) {
        const cancelErr =
          err instanceof DbEngineError
            ? err
            : new DbEngineError('CANCELLED', agentText('cli_cancelled'), err)
        streamTracker.emitError(cancelErr.message)
        throw cancelErr
      }
      const message = err instanceof Error ? err.message : String(err)
      return finalizeFollowUpError(`Local CLI follow-up failed: ${message}`)
    } finally {
      streamTracker.dispose()
      if (timer) clearTimeout(timer)
      if (followUpRun.killPromise) {
        await Promise.race([
          followUpRun.killPromise.catch(() => undefined),
          new Promise<void>((r) => setTimeout(r, TASKKILL_TIMEOUT_MS))
        ])
      }
      if (followUpRun.closePromise) {
        await Promise.race([
          followUpRun.closePromise.catch(() => undefined),
          new Promise<void>((r) => setTimeout(r, CLOSE_DRAIN_TIMEOUT_MS))
        ])
      }
      if (tmpDir) {
        try {
          fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
        } catch {
          // best effort
        }
      }
      this.activeRuns.delete(followUpRun.runId)
    }
  }

  private throwIfCancelled(active: ActiveRun): void {
    if (active.reason === 'cancel' || active.controller.signal.aborted) {
      throw new DbEngineError('CANCELLED', agentText('cli_cancelled'))
    }
  }

  private executeAgent(
    active: ActiveRun,
    command: string,
    argv: string[],
    cwd: string,
    stdinPayload: string | null,
    streamTracker?: RunStreamTracker
  ): Promise<{ code: number | null; stdout: string; stderr: string; spawnError: string | null }> {
    return new Promise((resolve) => {
      let settled = false
      const stdoutChunks: Buffer[] = []
      let stdoutBytes = 0
      let stderrBuf = Buffer.alloc(0)
      let resolveClose!: () => void
      active.closePromise = new Promise<void>((r) => {
        resolveClose = r
      })

      let cleanupTimer: NodeJS.Timeout | null = null
      const clearCleanupTimer = (): void => {
        if (cleanupTimer) {
          clearTimeout(cleanupTimer)
          cleanupTimer = null
        }
      }

      let child: ChildProcess | null = null
      let onStdoutData: ((chunk: Buffer | string) => void) | null = null
      let onStderrData: ((chunk: Buffer | string) => void) | null = null

      const detachAndDestroyStreams = (): void => {
        if (!child) return
        if (onStdoutData) {
          child.stdout?.off('data', onStdoutData)
          onStdoutData = null
        }
        if (onStderrData) {
          child.stderr?.off('data', onStderrData)
          onStderrData = null
        }
        try {
          child.stdout?.destroy()
        } catch {
          // ignore
        }
        try {
          child.stderr?.destroy()
        } catch {
          // ignore
        }
        try {
          child.stdin?.destroy()
        } catch {
          // ignore
        }
      }

      const finish = (code: number | null, spawnError: string | null): void => {
        if (settled) return
        settled = true
        clearCleanupTimer()
        active.onTerminate = undefined
        detachAndDestroyStreams()
        resolve({
          code,
          stdout: Buffer.concat(stdoutChunks).toString('utf8'),
          stderr: stderrBuf.toString('utf8'),
          spawnError
        })
      }

      // Bounded hard completion timer once termination starts so inherited descendant stdio
      // handles can NEVER hang runLocalAnalysis past bounds or continue feeding listeners!
      active.onTerminate = () => {
        if (cleanupTimer || settled) return
        cleanupTimer = setTimeout(() => {
          stderrBuf = Buffer.concat([
            stderrBuf,
            Buffer.from('\n[termination_unconfirmed: forced pipe cleanup after bounded timeout]')
          ]).subarray(-STDERR_KEEP_BYTES)
          detachAndDestroyStreams()
          resolveClose()
          finish(null, null)
        }, TASKKILL_TIMEOUT_MS + CLOSE_DRAIN_TIMEOUT_MS)
      }

      try {
        // On Windows, NEVER pass AbortSignal directly to spawn() so the parent isn't killed
        // before `taskkill /PID <pid> /T /F` reaps its entire descendant process tree.
        const spawnOpts: Parameters<SpawnLike>[2] = {
          shell: false,
          windowsHide: true,
          cwd,
          env: buildMinimalChildEnv(this.env),
          stdio: [stdinPayload !== null ? 'pipe' : 'ignore', 'pipe', 'pipe']
        }
        if (this.platform !== 'win32') {
          spawnOpts.signal = active.controller.signal
        }
        child = this.spawnImpl(command, argv, spawnOpts)
      } catch (err) {
        resolveClose()
        finish(null, err instanceof Error ? err.message : String(err))
        return
      }
      active.child = child

      onStdoutData = (chunk: Buffer | string) => {
        if (settled) return
        const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
        stdoutBytes += buf.length
        if (stdoutBytes > AGENT_OUTPUT_BYTE_CAP) {
          if (!active.reason) active.reason = 'overflow'
          this.triggerKillTree(active)
          active.controller.abort()
          return
        }
        stdoutChunks.push(buf)
        streamTracker?.ingestStdoutChunk(buf)
      }
      onStderrData = (chunk: Buffer | string) => {
        if (settled) return
        const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
        stderrBuf = Buffer.concat([stderrBuf, buf])
        if (stderrBuf.length > STDERR_KEEP_BYTES) stderrBuf = stderrBuf.subarray(-STDERR_KEEP_BYTES)
      }
      child.stdout?.on('data', onStdoutData)
      child.stderr?.on('data', onStderrData)
      child.on('error', (err: Error) => {
        if (active.reason) {
          finish(null, null)
          return
        }
        resolveClose()
        finish(null, err.message)
      })
      child.on('close', (code: number | null) => {
        resolveClose()
        finish(code, null)
      })

      if (stdinPayload !== null && child.stdin) {
        child.stdin.on('error', () => {
          // EPIPE when the child exits early; exit code carries the real outcome.
        })
        child.stdin.end(Buffer.from(stdinPayload, 'utf8'))
      }
    })
  }

  /** On Windows, runs & awaits `taskkill /PID <pid> /T /F` (bounded 3s) FIRST, then falls back to `SIGKILL`. */
  private async killTreeAsync(child: ChildProcess | null): Promise<void> {
    if (!child) return
    let taskkillSucceeded = false
    if (this.platform === 'win32' && typeof child.pid === 'number') {
      const systemRoot = this.env.SystemRoot ?? this.env.SYSTEMROOT
      const taskkill = systemRoot ? path.join(systemRoot, 'System32', 'taskkill.exe') : 'taskkill.exe'
      taskkillSucceeded = await new Promise<boolean>((resolve) => {
        let done = false
        const finish = (ok: boolean): void => {
          if (done) return
          done = true
          clearTimeout(t)
          resolve(ok)
        }
        const t = setTimeout(() => finish(false), TASKKILL_TIMEOUT_MS)
        try {
          const killer = this.spawnImpl(taskkill, ['/PID', String(child.pid), '/T', '/F'], {
            shell: false,
            windowsHide: true,
            env: buildMinimalChildEnv(this.env),
            stdio: 'ignore'
          })
          killer.on('error', () => finish(false))
          killer.on('close', (code) => finish(code === 0))
        } catch {
          finish(false)
        }
      })
    }
    // Always fall back to child.kill('SIGKILL') if non-Windows, taskkill failed/timed out, or process still alive
    if (!taskkillSucceeded || child.exitCode === null) {
      try {
        child.kill('SIGKILL')
      } catch {
        // already exited
      }
    }
  }

  // ----- manual import ------------------------------------------------------

  importManualResult(
    input: ImportManualAgentResultExtendedInput
  ): RunLocalAgentAnalysisResultWithTelemetry {
    const startedAt = Date.now()
    if (!input || typeof input !== 'object') throw validationError(agentText('cli_invalidImport'))
    if (typeof input.rawText !== 'string' || !input.rawText.trim()) {
      throw validationError(agentText('cli_pasteJson'))
    }
    if (input.rawText.length > MANUAL_RAW_TEXT_MAX_CHARS) throw validationError(agentText('cli_pasteLimit'))
    if (!isOneOf(STRATEGY_LENS_IDS, input.strategyLens)) throw validationError(agentText('cli_unsupportedLens'))
    const scope = input.scope ?? 'net_worth'
    if (!isOneOf(VIEW_SCOPES, scope)) throw validationError(agentText('cli_unsupportedScope'))
    const groupScopeKey = input.groupScopeKey ?? 'ALL'
    if (typeof groupScopeKey !== 'string' || !groupScopeKey.trim() || groupScopeKey.length > 200) {
      throw validationError(agentText('cli_invalidGroup'))
    }
    const asOfDate = input.asOfDate ?? shanghaiDateKey(this.now())
    if (!ISO_DATE_PATTERN.test(asOfDate)) throw validationError(agentText('cli_date'))
    const config = this.loadPersistedConfig()
    const privacyMode = input.privacyMode ?? config.privacyMode
    if (!isOneOf(AGENT_PRIVACY_MODES, privacyMode)) throw validationError(agentText('cli_privacy'))
    const modelLabel =
      typeof input.modelLabel === 'string' && input.modelLabel.trim()
        ? input.modelLabel.trim().slice(0, 100)
        : null
    const promptHash =
      typeof input.promptHash === 'string' && input.promptHash.trim()
        ? input.promptHash.trim().slice(0, 128)
        : 'manual'

    const parsed = parseAndValidateResearchArtifact(input.rawText)
    if (!parsed.ok) {
      throw new DbEngineError('AGENT_OUTPUT_INVALID', formatParseError(parsed.error, parsed.details))
    }

    const effectiveCrossAssetContext = resolveCrossAssetContextForRun(
      input.crossAssetContext,
      input.crossAssetInput
    )
    const effectiveRiskContext = input.riskContext ?? null
    let effectivePayload = parsed.payload
    const effectiveWarnings = [...parsed.warnings]

    const multiLensSynthesis = deriveMultiLensSynthesisFromArtifact(effectivePayload, {
      reserveStatus: effectiveRiskContext?.reserveStatus,
      reserveRedlineBreached: effectiveRiskContext?.reserveRedlineBreached,
      singlePositionWeightPct: effectiveRiskContext?.singlePositionWeightPct,
      positionWeightPctByKey: effectiveRiskContext?.positionWeightPctByKey,
      isExistingHoldingByKey: effectiveRiskContext?.isExistingHoldingByKey,
      concentrationLimitPct: effectiveRiskContext?.concentrationLimitPct,
      dataConfidence: effectiveRiskContext?.dataConfidence,
      isExistingHolding: effectiveRiskContext?.isExistingHolding,
      crossAssetContext: effectiveCrossAssetContext
    })

    if (effectiveRiskContext && multiLensSynthesis.riskOverride.triggered && multiLensSynthesis.riskOverride.reason) {
      effectivePayload = applyMultiLensRiskOverrideToPayload(effectivePayload, multiLensSynthesis)
      const overrideWarn = `[Risk Override: ${multiLensSynthesis.riskOverride.severity}] ${multiLensSynthesis.riskOverride.reason}`
      if (!effectiveWarnings.includes(overrideWarn)) {
        effectiveWarnings.push(overrideWarn)
      }
    }

    const guardrailAudit = evaluateAgentGuardrailConsistency(effectivePayload)

    const persisted = this.deps.persistResult({
      payload: effectivePayload,
      warnings: effectiveWarnings,
      provider: 'manual_paste',
      modelLabel,
      strategyLens: input.strategyLens,
      scope,
      groupScopeKey,
      privacyMode,
      includeAmounts: privacyMode === 'full_amounts' ? config.includeAmounts : false,
      asOfDate,
      rawResponseText: input.rawText.slice(0, RAW_RESPONSE_KEEP_CHARS),
      promptHash,
      contextPackSummary: null,
      runContext: null
    })
    const boundMultiLensSynthesis: MultiLensSynthesis = {
      ...multiLensSynthesis,
      ...(persisted.report?.id ? { reportId: persisted.report.id } : {})
    }
    const durationMs = Math.max(0, Date.now() - startedAt)
    const telemetry: AgentRunTelemetry = {
      runId: `manual-${randomUUID()}`,
      provider: 'manual_paste',
      durationMs,
      streamChunksCount: 0,
      toolCallsCount: 0,
      toolFailuresCount: 0,
      retriesCount: 0,
      degradedDataSources: [],
      guardrailConsistency: guardrailAudit.guardrailConsistency,
      ...(guardrailAudit.guardrailNote ? { guardrailNote: guardrailAudit.guardrailNote } : {}),
      privacyMode
    }
    return {
      ...persisted,
      durationMs,
      telemetry,
      ...(effectiveCrossAssetContext ? { crossAssetContext: effectiveCrossAssetContext } : {}),
      multiLensSynthesis: boundMultiLensSynthesis
    }
  }
}

function formatParseError(error: string, details?: string[]): string {
  const shown = (details ?? []).slice(0, 5).map((d) => d.slice(0, 200))
  return shown.length > 0 ? `${error}（${shown.join('；')}）` : error
}

export function createLocalAgentService(deps: LocalAgentServiceDeps): LocalAgentService {
  return new LocalAgentServiceImpl(deps)
}
