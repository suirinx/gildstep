import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useLedgerText, useSystemText } from '@renderer/i18n'
import {
  Activity,
  AlertTriangle,
  ArrowDown,
  Bell,
  Bot,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ClipboardCheck,
  ClipboardCopy,
  ClipboardPaste,
  Compass,
  Cpu,
  EyeOff,
  FileJson,
  FolderOpen,
  History,
  Play,
  Plus,
  Radio,
  RefreshCw,
  Scale,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Square,
  Target,
  Terminal,
  Trash2,
  TrendingDown,
  TrendingUp,
  X
} from 'lucide-react'
import {
  BINDABLE_AGENT_PROVIDER_IDS,
  CUSTOM_CLI_ARGS_PRESETS,
  DECISION_SIGNAL_ACTIONS,
  SIGNAL_OUTCOME_HORIZONS,
  STRATEGY_LENS_IDS,
  type AgentGuardrailConsistency,
  type AgentPrivacyMode,
  type AgentProviderId,
  type AgentStreamEventPhase,
  type AgentTargetMode,
  type AgentTrajectoryEvalSuiteResult,
  type BindableAgentProviderId,
  type CustomCliArgsPreset,
  type DecisionSignalAction,
  type DecisionSignalRawState,
  type DecisionSignalRecord,
  type DecisionSignalStatsBucket,
  type DecisionSignalStatsResult,
  type DecisionSignalStatus,
  type MultiLensSynthesis,
  type ParsedNlActionDraft,
  type ResearchInvalidationTrigger,
  type ResearchSignalDraft,
  type DetectedAgentProvider,
  type ResearchArtifactRecord,
  type SignalReassessmentItem,
  type StrategyCalibrationAndReassessmentResult,
  type StrategyCredibilityBucket,
  type StrategyLensId,
  type SymbolThesisDriftResult
} from '@shared/types/domain'
import {
  chunkWatchlistSymbols,
  getStrategyLenses,
  WATCHLIST_AUTO_BATCH_SIZE,
  WATCHLIST_IPC_MAX_SYMBOLS
} from '@shared/engine/agentContext'
import {
  applySignalGuardrail,
  canTransitionSignalStatus,
  getDecisionSignalLabels,
  normalizeSignalAction
} from '@shared/engine/decisionSignals'
import { formatNumber, formatPercent, normalizeLocale, tShared, type AppLocale } from '@shared/i18n/core'
import { fromScaledPrice, toScaledPrice } from '@shared/engine/money'
import type { GetCrossAssetContextResult } from '@shared/types/ipc'
import { useAppStore, type AgentStreamState } from '../../stores/useAppStore'
import { Badge, type BadgeTone } from '../common/Badge'
import { EmptyState } from '../common/EmptyState'
import { MaskedValue } from '../common/MaskedValue'
import { CrossAssetContextCard } from './CrossAssetContextCard'
import { MultiLensSynthesisCard } from './MultiLensSynthesisCard'
import { DirectApiKeyAndPatrolSection } from '../v14/DirectApiKeyAndPatrolSection'

export interface AgentDecisionWorkbenchProps {
  /** Optional explicit overrides for unit tests */
  reportsOverride?: ResearchArtifactRecord[]
  signalsOverride?: DecisionSignalRecord[]
  statsOverride?: DecisionSignalStatsResult | null
  calibrationOverride?: StrategyCalibrationAndReassessmentResult | null
  providersOverride?: DetectedAgentProvider[]
  initialManualDrawerOpen?: boolean
  initialManualJsonText?: string
  /** Optional explicit config-loaded / target / privacy overrides for unit tests */
  configLoadedOverride?: boolean
  initialTargetMode?: AgentTargetMode
  initialPrivacyMode?: AgentPrivacyMode
  /** Optional v1.5.0 streaming & golden eval overrides for unit tests */
  streamStateOverride?: AgentStreamState
  trajectoryEvalOverride?: AgentTrajectoryEvalSuiteResult | null
  /** Optional v1.7.0 cross-asset & multi-lens overrides for unit tests */
  crossAssetContextOverride?: GetCrossAssetContextResult | null
  multiLensSynthesisOverride?: MultiLensSynthesis | null
  initialNewsflashOpen?: boolean
  /** Optional initial selected report ID for unit tests */
  initialSelectedReportId?: string | null
  /** Optional initial composer expanded state (defaults to initialManualDrawerOpen) */
  initialComposerOpen?: boolean
  /** Optional initial engine config expanded state (defaults to false) */
  initialEngineConfigOpen?: boolean
  /** Omit duplicate workbench heading when rendered inside MarketIntelView's active decision tab */
  embeddedInTab?: boolean
  /** Optional v1.9.0 overrides for unit tests */
  initialDebateMode?: boolean
  thesisDriftOverride?: SymbolThesisDriftResult | null
  initialThesisDriftOpen?: boolean
}

type MultiLensSynthesisWithReport = MultiLensSynthesis & {
  reportId?: string | null
}

function tierMeta(action: DecisionSignalAction, tone: BadgeTone) {
  return {
    get label() { return getDecisionSignalLabels()[action] },
    tone
  }
}

export const ACTION_TIER_META: Record<DecisionSignalAction, { label: string; tone: BadgeTone }> = {
  strong_buy: tierMeta('strong_buy', 'ok'),
  buy: tierMeta('buy', 'accent'),
  watch: tierMeta('watch', 'neutral'),
  reduce: tierMeta('reduce', 'warn'),
  sell: tierMeta('sell', 'danger')
}

// Translate only deterministic explanations. Keep historical or custom reasoning intact.
function guardrailReason(signal: ResearchSignalDraft, locale: AppLocale): string {
  const stored = signal.guardrailReason ?? ''
  const original = applySignalGuardrail(signal, locale === 'en' ? 'zh-CN' : 'en')
  if (
    stored !== original.guardrailReason ||
    signal.finalAction !== original.finalAction ||
    signal.adjustedScore !== original.adjustedScore
  ) return stored
  return applySignalGuardrail(signal, locale).guardrailReason ?? stored
}

export { chunkWatchlistSymbols, WATCHLIST_AUTO_BATCH_SIZE, WATCHLIST_IPC_MAX_SYMBOLS }

/**
 * Preserves `'manual_paste'` strictly so `buildLocalAgentPrompt` embeds the strict
 * importable JSON Schema in the copied prompt instead of falling back to `'generic'`.
 */
export function resolveCopyPromptTarget(selectedProvider: AgentProviderId): AgentProviderId {
  return selectedProvider
}

function maskFreeText(text: string, privacyBlur: boolean, maskedLabel: string): string {
  return privacyBlur ? maskedLabel : text
}

function formatBpsNullable(locale: AppLocale, bps: number | null, showSign = false): string {
  if (bps === null || !Number.isFinite(bps)) return '--'
  return (showSign && bps > 0 ? '+' : '') + formatPercent(locale, bps / 10_000)
}

function formatIsoCompact(iso: string | null | undefined): string {
  if (!iso) return '--'
  return iso.replace('T', ' ').slice(0, 16)
}

function emptyStatsBucket(key: string): DecisionSignalStatsBucket {
  return {
    key,
    totalSignals: 0,
    evaluatedCount: 0,
    hitCount: 0,
    missCount: 0,
    neutralCount: 0,
    pendingCount: 0,
    hitRateBps: null,
    avgReturnBps: null
  }
}

function calibrationWeightTone(bucket: StrategyCredibilityBucket): BadgeTone {
  if (!bucket.isSampleSufficient) return 'neutral'
  if (bucket.suggestedWeight > 1.05) return 'ok'
  if (bucket.suggestedWeight < 0.95) return 'warn'
  return 'accent'
}

export function AgentDecisionWorkbench({
  reportsOverride,
  signalsOverride,
  statsOverride,
  calibrationOverride,
  providersOverride,
  initialManualDrawerOpen = false,
  initialManualJsonText = '',
  configLoadedOverride,
  initialTargetMode = 'portfolio',
  initialPrivacyMode = 'privacy_ratio_only',
  streamStateOverride,
  trajectoryEvalOverride,
  crossAssetContextOverride,
  multiLensSynthesisOverride,
  initialNewsflashOpen = false,
  initialSelectedReportId = null,
  initialComposerOpen,
  initialEngineConfigOpen = false,
  embeddedInTab = false,
  initialDebateMode = false,
  thesisDriftOverride,
  initialThesisDriftOpen = false
}: AgentDecisionWorkbenchProps) {
  const { t, i18n } = useTranslation('intel')
  const locale = normalizeLocale(i18n.language)
  const ledgerText = useLedgerText()
  const systemText = useSystemText()
  const lenses = useMemo(() => getStrategyLenses(locale), [locale])
  const actionLabels = useMemo(() => getDecisionSignalLabels(locale), [locale])
  const confidenceLabels = { high: t('high'), medium: t('medium'), low: t('low') }
  const rawLabels: Record<DecisionSignalRawState, string> = {
    strong_buy: actionLabels.strong_buy,
    buy: t('rawBuy'),
    accumulate: t('rawAccumulate'),
    hold: t('rawHold'),
    watch: t('rawWatch'),
    trim: t('rawTrim'),
    reduce: t('rawReduce'),
    sell: t('rawSell')
  }

  const providerLabels: Record<AgentProviderId, string> = {
    agy: 'Antigravity (agy)',
    codex: 'Codex (codex)',
    claude: t('claudeDisplayName'),
    ollama: t('providerOllama', { defaultValue: 'Local Ollama (127.0.0.1)' }),
    api_key: t('providerApiKey', { defaultValue: 'Direct API Key (HTTPS)' }),
    custom_cli: t('cliCustom'),
    manual_paste: tShared(locale, 'agent:cli_paste')
  }

  const presetLabels: Record<CustomCliArgsPreset, string> = {
    stdin_json: t('cliStdin'),
    prompt_file_arg: t('cliPromptFile'),
    output_file_arg: t('cliOutputFile'),
    claude_code_json: t('cliClaudeCodeJson')
  }

  const bindProviderMeta: Record<
    BindableAgentProviderId,
    { testId: string; buttonLabel: string }
  > = {
    claude: { testId: 'bind-claude-cli-btn', buttonLabel: t('bindClaudeCli') },
    codex: { testId: 'bind-codex-cli-btn', buttonLabel: t('bindCodexCli') },
    agy: { testId: 'bind-agy-cli-btn', buttonLabel: t('bindAgyCli') }
  }

  const signalStatusMeta: Record<DecisionSignalStatus, { label: string; tone: BadgeTone }> = {
    active: { label: t('signalActive'), tone: 'accent' },
    expired: { label: t('signalExpired'), tone: 'neutral' },
    invalidated: { label: t('signalInvalidated'), tone: 'warn' },
    closed: { label: t('signalClosed'), tone: 'ok' },
    archived: { label: t('signalArchived'), tone: 'neutral' }
  }

  const verdictMeta: Record<
    'hit' | 'miss' | 'neutral' | 'pending',
    { label: string; tone: BadgeTone }
  > = {
    hit: { label: t('verdictHit'), tone: 'ok' },
    miss: { label: t('verdictMiss'), tone: 'danger' },
    neutral: { label: t('verdictNeutral'), tone: 'neutral' },
    pending: { label: t('verdictPending'), tone: 'neutral' }
  }

  const reassessmentStatusMeta: Record<
    SignalReassessmentItem['recommendedStatus'],
    { label: string; tone: BadgeTone }
  > = {
    keep_active: { label: t('reassessKeepActive'), tone: 'ok' },
    target_reached: { label: t('reassessTargetReached'), tone: 'accent' },
    stop_breached: { label: t('reassessStopBreached'), tone: 'danger' },
    stale_review: { label: t('reassessStale'), tone: 'warn' },
    thesis_weakened: { label: t('reassessWeakened'), tone: 'warn' }
  }

  const storeAgentConfig = useAppStore((s) => s.agentConfig)
  const storeAgentConfigLoaded = useAppStore((s) => s.agentConfigLoaded)
  const storeDetectedProviders = useAppStore((s) => s.detectedAgentProviders)
  const storeReports = useAppStore((s) => s.researchReports)
  const storeSignals = useAppStore((s) => s.decisionSignals)
  const storeStats = useAppStore((s) => s.decisionSignalStats)
  const storeStrategyCalibration = useAppStore((s) => s.strategyCalibration)
  const loadingStrategies = useAppStore((s) => s.loadingStrategies)
  const positions = useAppStore((s) => s.positions)
  const assets = useAppStore((s) => s.assets)
  const watchlistItems = useAppStore((s) => s.watchlistItems)
  const pendingAgentFocusSymbol = useAppStore((s) => s.pendingAgentFocusSymbol)
  const runningLocalAgent = useAppStore((s) => s.runningLocalAgent)
  const batchProgress = useAppStore((s) => s.agentBatchProgress)
  const resumableAgentBatch = useAppStore((s) => s.resumableAgentBatch)
  const lastPromptHash = useAppStore((s) => s.lastAgentPromptHash)
  const setLastPromptHash = useAppStore((s) => s.setLastAgentPromptHash)
  const storeAgentStreamState = useAppStore((s) => s.agentStreamState)
  const storeTrajectoryEval = useAppStore((s) => s.agentTrajectoryEval)
  const runningTrajectoryEval = useAppStore((s) => s.runningTrajectoryEval)
  const storeCrossAssetContext = useAppStore((s) => s.crossAssetContext)
  const loadingCrossAssetContext = useAppStore((s) => s.loadingCrossAssetContext)
  const storeLatestMultiLensSynthesis = useAppStore((s) => s.latestMultiLensSynthesis)
  const privacyBlur = useAppStore((s) => s.security.privacyBlur)
  const isLocked = useAppStore((s) => s.security.isLocked)
  const uiExperienceMode = useAppStore((s) => s.uiExperienceMode)
  const isSimpleMode = uiExperienceMode !== 'pro'

  const actionHint = (signal: ResearchSignalDraft | DecisionSignalRecord) => {
    if (privacyBlur) return undefined
    const { recognized, canonicalRawState } = normalizeSignalAction(signal.rawAction)
    return t('actionHint', {
      raw: recognized ? rawLabels[canonicalRawState] : t('rawUnknown'),
      final: actionLabels[signal.finalAction]
    })
  }

  const loadAgentWorkbenchData = useAppStore((s) => s.loadAgentWorkbenchData)
  const loadStrategyCalibration = useAppStore((s) => s.loadStrategyCalibration)
  const loadWatchlist = useAppStore((s) => s.loadWatchlist)
  const updateAgentConfig = useAppStore((s) => s.updateAgentConfig)
  const pickCustomAgentCli = useAppStore((s) => s.pickCustomAgentCli)
  const clearCustomAgentCli = useAppStore((s) => s.clearCustomAgentCli)
  const detectAgentProviders = useAppStore((s) => s.detectAgentProviders)
  const bindProviderCli = useAppStore((s) => s.bindProviderCli)
  const buildAgentContextPack = useAppStore((s) => s.buildAgentContextPack)
  const runLocalAgentAnalysis = useAppStore((s) => s.runLocalAgentAnalysis)
  const runWatchlistBatchAnalysis = useAppStore((s) => s.runWatchlistBatchAnalysis)
  const resumeWatchlistBatchAnalysis = useAppStore((s) => s.resumeWatchlistBatchAnalysis)
  const clearResumableAgentBatch = useAppStore((s) => s.clearResumableAgentBatch)
  const cancelLocalAgentRun = useAppStore((s) => s.cancelLocalAgentRun)
  const importManualAgentResult = useAppStore((s) => s.importManualAgentResult)
  const deleteResearchReport = useAppStore((s) => s.deleteResearchReport)
  const updateDecisionSignalStatus = useAppStore((s) => s.updateDecisionSignalStatus)
  const evaluateDecisionSignalOutcomes = useAppStore((s) => s.evaluateDecisionSignalOutcomes)
  const openAgentWorkbenchForSymbol = useAppStore((s) => s.openAgentWorkbenchForSymbol)
  const runAgentTrajectoryEval = useAppStore((s) => s.runAgentTrajectoryEval)
  const loadCrossAssetContext = useAppStore((s) => s.loadCrossAssetContext)
  const loadAlertsData = useAppStore((s) => s.loadAlertsData)
  const setActiveView = useAppStore((s) => s.setActiveView)
  const openModal = useAppStore((s) => s.openModal)
  const runEpochGuarded = useAppStore((s) => s.runEpochGuarded)
  const clearAgentStream = useAppStore((s) => s.clearAgentStream)
  const pushToast = useAppStore((s) => s.pushToast)

  const agentStreamState = streamStateOverride ?? storeAgentStreamState
  const trajectoryEval =
    trajectoryEvalOverride !== undefined ? trajectoryEvalOverride : storeTrajectoryEval
  const crossAssetContext =
    crossAssetContextOverride !== undefined ? crossAssetContextOverride : storeCrossAssetContext
  const latestMultiLensSynthesis: MultiLensSynthesisWithReport | null =
    multiLensSynthesisOverride !== undefined
      ? multiLensSynthesisOverride
      : storeLatestMultiLensSynthesis

  const reports = reportsOverride ?? storeReports
  const signals = signalsOverride ?? storeSignals
  const stats = statsOverride !== undefined ? statsOverride : storeStats
  const strategyCalibration =
    calibrationOverride !== undefined ? calibrationOverride : storeStrategyCalibration
  const providers = providersOverride ?? storeDetectedProviders
  const configLoaded =
    configLoadedOverride !== undefined
      ? configLoadedOverride
      : storeAgentConfigLoaded || storeAgentConfig !== null

  // P1-init: Always initialize restrictively (privacy_ratio_only) until getAgentConfig() completes
  const [selectedProvider, setSelectedProvider] = useState<AgentProviderId>('agy')
  const [strategyLens, setStrategyLens] = useState<StrategyLensId>('rebalance_value')
  const [targetMode, setTargetMode] = useState<AgentTargetMode>(initialTargetMode)
  const [singleSymbol, setSingleSymbol] = useState('')
  const [privacyMode, setPrivacyMode] = useState<AgentPrivacyMode>(initialPrivacyMode)
  const [closeReminderEnabled, setCloseReminderEnabled] = useState<boolean>(false)
  const [savingReminder, setSavingReminder] = useState(false)
  const [customCliArgsPreset, setCustomCliArgsPreset] =
    useState<CustomCliArgsPreset>('stdin_json')
  const [pickingCustomCli, setPickingCustomCli] = useState(false)
  const [bindingProvider, setBindingProvider] = useState<BindableAgentProviderId | null>(null)
  const [savingPrivacyMode, setSavingPrivacyMode] = useState(false)

  const [composerOpen, setComposerOpen] = useState<boolean>(
    () => initialComposerOpen ?? (initialManualDrawerOpen || initialTargetMode !== 'portfolio')
  )
  const [engineConfigOpen, setEngineConfigOpen] = useState<boolean>(initialEngineConfigOpen)
  const [manualDrawerOpen, setManualDrawerOpen] = useState(initialManualDrawerOpen)
  const [copiedPrompt, setCopiedPrompt] = useState(false)
  const [manualJsonText, setManualJsonText] = useState(initialManualJsonText)
  const [importingManual, setImportingManual] = useState(false)
  const [manualError, setManualError] = useState<string | null>(null)
  const [evaluatingOutcomes, setEvaluatingOutcomes] = useState(false)
  const [selectedReportId, setSelectedReportId] = useState<string | null>(initialSelectedReportId)
  const [statsView, setStatsView] = useState<'horizon' | 'action' | 'lens'>('horizon')
  const [signalStatusFilter, setSignalStatusFilter] = useState<'all' | DecisionSignalStatus>('all')
  const [evalPanelVisible, setEvalPanelVisible] = useState(true)
  const [debateMode, setDebateMode] = useState<boolean>(initialDebateMode)
  const [creatingAlertKey, setCreatingAlertKey] = useState<string | null>(null)
  const [createdAlertKeys, setCreatedAlertKeys] = useState<Record<string, boolean>>({})
  const [thesisDriftOpen, setThesisDriftOpen] = useState<boolean>(
    initialThesisDriftOpen || Boolean(thesisDriftOverride)
  )
  const [driftSymbolOverride, setDriftSymbolOverride] = useState<string>('')
  const [loadedThesisDrift, setLoadedThesisDrift] = useState<SymbolThesisDriftResult | null>(null)
  const [loadingThesisDrift, setLoadingThesisDrift] = useState(false)
  const [showStreamJumpBottom, setShowStreamJumpBottom] = useState(false)
  const streamViewportRef = useRef<HTMLDivElement | null>(null)
  const streamPinnedBottomRef = useRef(true)
  const crossAssetAutoFetchedRef = useRef(false)

  const streamPhaseMeta: Record<AgentStreamEventPhase, { label: string; tone: BadgeTone }> = {
    starting: { label: t('agentStreamPhaseStarting'), tone: 'accent' },
    delta: { label: t('agentStreamPhaseDelta'), tone: 'accent' },
    tool_call: { label: t('agentStreamPhaseToolCall'), tone: 'accent' },
    degraded: { label: t('agentStreamPhaseDegraded'), tone: 'warn' },
    completed: { label: t('agentStreamPhaseCompleted'), tone: 'ok' },
    error: { label: t('agentStreamPhaseError'), tone: 'danger' }
  }

  const guardrailConsistencyMeta: Record<
    AgentGuardrailConsistency,
    { label: string; tone: BadgeTone }
  > = {
    aligned: { label: t('guardrailAligned'), tone: 'ok' },
    adjusted: { label: t('guardrailAdjusted'), tone: 'warn' },
    warning: { label: t('guardrailWarning'), tone: 'danger' }
  }

  useEffect(() => {
    const el = streamViewportRef.current
    if (!el || !streamPinnedBottomRef.current) return
    el.scrollTop = el.scrollHeight
  }, [agentStreamState.liveText, agentStreamState.phase])

  const handleStreamScroll = () => {
    const el = streamViewportRef.current
    if (!el) return
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight
    const atBottom = distanceFromBottom <= 24
    streamPinnedBottomRef.current = atBottom
    setShowStreamJumpBottom(!atBottom)
  }

  const handleStreamJumpToBottom = () => {
    const el = streamViewportRef.current
    if (!el) return
    el.scrollTop = el.scrollHeight
    streamPinnedBottomRef.current = true
    setShowStreamJumpBottom(false)
  }

  const handleRunTrajectoryEval = async () => {
    setEvalPanelVisible(true)
    const res = await runAgentTrajectoryEval()
    if (res && !res.ok && res.error !== 'LOCKED') {
      pushToast({ tone: 'danger', title: t('analysisError'), description: res.message })
    }
  }

  useEffect(() => {
    if (reportsOverride === undefined) {
      void loadAgentWorkbenchData()
    }
    if (calibrationOverride === undefined) {
      void loadStrategyCalibration()
    }
  }, [calibrationOverride, loadAgentWorkbenchData, loadStrategyCalibration, reportsOverride])

  // Auto-load 6/6 Cross-Asset Macro Context on mount when unlocked so the macro grid renders immediately
  useEffect(() => {
    if (crossAssetAutoFetchedRef.current) return
    if (crossAssetContextOverride !== undefined) return
    if (isLocked || crossAssetContext !== null || loadingCrossAssetContext) return
    crossAssetAutoFetchedRef.current = true
    void loadCrossAssetContext({ forceRefresh: false })
  }, [
    crossAssetContext,
    crossAssetContextOverride,
    isLocked,
    loadCrossAssetContext,
    loadingCrossAssetContext
  ])

  useEffect(() => {
    setManualError(null)
  }, [locale])

  useEffect(() => {
    if (!storeAgentConfig) return
    setSelectedProvider(storeAgentConfig.preferredProvider)
    setStrategyLens(storeAgentConfig.defaultStrategyLens)
    setPrivacyMode(storeAgentConfig.includeAmounts ? 'full_amounts' : 'privacy_ratio_only')
    setCloseReminderEnabled(Boolean(storeAgentConfig.marketCloseReminderEnabled))
    setCustomCliArgsPreset(storeAgentConfig.customCliArgsPreset ?? 'stdin_json')
  }, [storeAgentConfig])

  // Honor the symbol selected in the watchlist and open the composer cleanly.
  useEffect(() => {
    if (!pendingAgentFocusSymbol) return
    setTargetMode('single_symbol')
    setSingleSymbol(pendingAgentFocusSymbol)
    setComposerOpen(true)
    openAgentWorkbenchForSymbol(null)
  }, [openAgentWorkbenchForSymbol, pendingAgentFocusSymbol])

  useEffect(() => {
    if (reports.length === 0) {
      setSelectedReportId(null)
      return
    }
    if (!selectedReportId || !reports.some((r) => r.id === selectedReportId)) {
      setSelectedReportId(reports[0].id)
    }
  }, [reports, selectedReportId])

  const availableSymbols = useMemo(() => {
    if (privacyBlur) return [] as Array<[string, string]>
    const map = new Map<string, string>()
    for (const p of positions) {
      map.set(p.asset.symbol, `${p.asset.symbol} · ${ledgerText(p.asset.name)}`)
    }
    for (const w of watchlistItems) {
      if (!map.has(w.symbol)) {
        map.set(w.symbol, t('watchSuggestion', { symbol: w.symbol, name: ledgerText(w.name) }))
      }
    }
    return Array.from(map.entries())
  }, [ledgerText, positions, privacyBlur, t, watchlistItems])

  const selectedReport: ResearchArtifactRecord | null = useMemo(
    () => reports.find((r) => r.id === selectedReportId) ?? reports[0] ?? null,
    [reports, selectedReportId]
  )

  const thesisDriftSymbol = useMemo(() => {
    if (thesisDriftOverride?.symbol) return thesisDriftOverride.symbol
    if (driftSymbolOverride.trim()) return driftSymbolOverride.trim().toUpperCase()
    if (singleSymbol.trim()) return singleSymbol.trim().toUpperCase()
    const firstSignalSym = selectedReport?.payload.signals[0]?.symbol?.trim().toUpperCase()
    if (firstSignalSym) return firstSignalSym
    const firstTableSig = signals[0]?.symbol?.trim().toUpperCase()
    if (firstTableSig) return firstTableSig
    return availableSymbols[0]?.[0] ?? ''
  }, [
    availableSymbols,
    driftSymbolOverride,
    selectedReport?.payload.signals,
    signals,
    singleSymbol,
    thesisDriftOverride?.symbol
  ])

  const thesisDriftData =
    thesisDriftOverride !== undefined ? thesisDriftOverride : loadedThesisDrift

  const fetchThesisDrift = async (sym: string) => {
    const cleaned = sym.trim().toUpperCase()
    if (!cleaned || thesisDriftOverride !== undefined) return
    setLoadingThesisDrift(true)
    try {
      await runEpochGuarded(
        (api) => {
          if (typeof api.getSymbolThesisDrift !== 'function') {
            return Promise.resolve({
              ok: false as const,
              error: 'INTERNAL_ERROR' as const,
              message: ''
            })
          }
          return api.getSymbolThesisDrift({ symbol: cleaned, limit: 12 })
        },
        (data) => setLoadedThesisDrift(data)
      )
    } finally {
      setLoadingThesisDrift(false)
    }
  }

  useEffect(() => {
    if (!thesisDriftOpen || !thesisDriftSymbol || thesisDriftOverride !== undefined) return
    void fetchThesisDrift(thesisDriftSymbol)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [thesisDriftOpen, thesisDriftSymbol, selectedReport?.id])

  // Collect structured Bull vs Bear debate & invalidation triggers from active report
  const activeDebateData = useMemo(() => {
    if (!selectedReport) return null
    const payload = selectedReport.payload
    const reportDebate = payload.debate ?? null
    const bullSet = new Set<string>(reportDebate?.bullCase ?? [])
    const bearSet = new Set<string>(reportDebate?.bearCase ?? [])
    let veto: string | null = reportDebate?.riskOfficerVeto ?? null
    const synthesisConclusion: string | null = reportDebate?.synthesisConclusion ?? null

    const triggerMap = new Map<string, ResearchInvalidationTrigger>()
    const addTrigger = (tr: ResearchInvalidationTrigger) => {
      const key = `${tr.symbol.toUpperCase()}|${tr.direction}|${tr.price ?? ''}|${tr.conditionText}`
      if (!triggerMap.has(key)) triggerMap.set(key, tr)
    }

    for (const tr of payload.invalidationTriggers ?? []) {
      addTrigger(tr)
    }
    for (const sig of payload.signals) {
      for (const b of sig.bullCase ?? []) bullSet.add(b)
      for (const br of sig.bearCase ?? []) bearSet.add(br)
      if (!veto && sig.riskOfficerVeto) veto = sig.riskOfficerVeto
      for (const tr of sig.invalidationTriggers ?? []) {
        addTrigger(tr)
      }
    }

    const bullCase = Array.from(bullSet)
    const bearCase = Array.from(bearSet)
    const triggers = Array.from(triggerMap.values())

    if (
      !reportDebate &&
      bullCase.length === 0 &&
      bearCase.length === 0 &&
      !veto &&
      triggers.length === 0
    ) {
      return null
    }
    return {
      bullCase,
      bearCase,
      riskOfficerVeto: veto,
      synthesisConclusion,
      triggers
    }
  }, [selectedReport])

  const handleCreateAlertFromTrigger = async (
    trigger: ResearchInvalidationTrigger,
    triggerKey: string
  ) => {
    if (creatingAlertKey) return
    const sym = trigger.symbol.trim().toUpperCase()
    const bare = sym.replace(/\.(SH|SZ|HK|US|T|KS)$/i, '')
    const matchedAsset =
      assets.find(
        (a) =>
          (a.symbol.toUpperCase() === sym || a.symbol.toUpperCase() === bare) &&
          (!trigger.market || a.market === trigger.market)
      ) ??
      assets.find((a) => a.symbol.toUpperCase() === sym || a.symbol.toUpperCase() === bare) ??
      null

    const hasValidPrice =
      typeof trigger.price === 'number' && Number.isFinite(trigger.price) && trigger.price > 0

    if (!hasValidPrice) {
      pushToast({
        tone: 'info',
        title: t('debate.alertNeedsPriceToast', {
          symbol: privacyBlur ? '••••' : sym,
          defaultValue: 'Set an exact price threshold in Alerts for {{symbol}}'
        })
      })
      setActiveView('alerts')
      return
    }

    setCreatingAlertKey(triggerKey)
    try {
      if (matchedAsset) {
        const res = await runEpochGuarded(
          (api) =>
            api.upsertAlertRule({
              name: `${matchedAsset.symbol} ${
                trigger.direction === 'above' ? '>' : '<'
              } ${trigger.price} (${t('debate.alertRuleSuffix', { defaultValue: 'Invalidation' })})`,
              kind: trigger.direction === 'above' ? 'price_above' : 'price_below',
              assetId: matchedAsset.id,
              accountId: null,
              groupScopeKey: null,
              thresholdValue: toScaledPrice(trigger.price!),
              thresholdCurrency: null,
              cooldownMinutes: 60,
              enabled: true
            }),
          () => {
            setCreatedAlertKeys((prev) => ({ ...prev, [triggerKey]: true }))
            pushToast({
              tone: 'ok',
              title: t('debate.alertCreatedToast', {
                symbol: privacyBlur ? '••••' : matchedAsset.symbol,
                defaultValue: 'Created local price alert for {{symbol}}'
              })
            })
          }
        )
        if (res?.ok) {
          void loadAlertsData()
        } else if (res && !res.ok && res.error !== 'LOCKED') {
          pushToast({
            tone: 'danger',
            title: t('debate.alertFailedToast', { defaultValue: 'Could not create local alert' }),
            description: res.message
          })
        }
        return
      }

      // Fallback for watchlist / non-held symbols via executeApprovedDraftActions
      const draft: ParsedNlActionDraft = {
        id: `inv-alert-${Date.now()}`,
        kind: 'create_alert',
        sourceText: trigger.conditionText,
        confidence: 'high',
        eventDate: new Date().toISOString().slice(0, 10),
        symbol: sym,
        market: trigger.market ?? null,
        currency: trigger.currency ?? 'USD',
        alertDirection: trigger.direction,
        alertThresholdPrice: trigger.price,
        note: trigger.conditionText,
        warnings: []
      }
      const res = await runEpochGuarded(
        (api) => {
          if (typeof api.executeApprovedDraftActions !== 'function') {
            return Promise.resolve({
              ok: false as const,
              error: 'INTERNAL_ERROR' as const,
              message: t('debate.alertFailedToast', { defaultValue: 'Could not create local alert' })
            })
          }
          return api.executeApprovedDraftActions({ drafts: [draft] })
        },
        (execRes) => {
          if (execRes.committedCount > 0) {
            setCreatedAlertKeys((prev) => ({ ...prev, [triggerKey]: true }))
            pushToast({
              tone: 'ok',
              title: t('debate.alertCreatedToast', {
                symbol: privacyBlur ? '••••' : sym,
                defaultValue: 'Created local price alert for {{symbol}}'
              })
            })
          } else {
            pushToast({
              tone: 'warn',
              title: t('debate.alertFailedToast', { defaultValue: 'Could not create local alert' }),
              description: execRes.results[0]?.error ?? undefined
            })
          }
        }
      )
      if (res?.ok) {
        void loadAlertsData()
      }
    } finally {
      setCreatingAlertKey(null)
    }
  }

  // Invariant: Bind MultiLensSynthesis strictly to the currently selected report so selecting
  // an older historical report never displays a newer run's unrelated risk arbitration.
  const boundMultiLensSynthesis = useMemo(() => {
    if (!latestMultiLensSynthesis) return null
    if (
      !latestMultiLensSynthesis.reportId ||
      latestMultiLensSynthesis.reportId === selectedReport?.id
    ) {
      return latestMultiLensSynthesis
    }
    return null
  }, [latestMultiLensSynthesis, selectedReport?.id])

  const filteredSignals = useMemo(() => {
    if (signalStatusFilter === 'all') return signals
    return signals.filter((s) => s.status === signalStatusFilter)
  }, [signalStatusFilter, signals])

  const needsSymbol = targetMode === 'single_symbol' && !singleSymbol.trim()
  const resolveFocusSymbols = (): string[] | undefined => {
    if (targetMode === 'single_symbol') {
      const cleaned = singleSymbol.trim().toUpperCase()
      return cleaned ? [cleaned] : undefined
    }
    if (targetMode === 'watchlist_batch') {
      const syms = watchlistItems.map((w) => w.symbol.toUpperCase())
      return syms.length > 0 ? syms : undefined
    }
    return undefined
  }

  const handleTogglePrivacyMode = async (nextMode: AgentPrivacyMode) => {
    if (!configLoaded || savingPrivacyMode || nextMode === privacyMode) return
    const previousMode = privacyMode
    setPrivacyMode(nextMode)
    setSavingPrivacyMode(true)
    try {
      const res = await updateAgentConfig({
        includeAmounts: nextMode === 'full_amounts',
        privacyMode: nextMode
      })
      if (!res || !res.ok) {
        const persisted = useAppStore.getState().agentConfig
        const rollbackMode: AgentPrivacyMode = persisted
          ? persisted.includeAmounts && persisted.privacyMode === 'full_amounts'
            ? 'full_amounts'
            : 'privacy_ratio_only'
          : previousMode
        setPrivacyMode(rollbackMode)
        if (res && !res.ok && res.error !== 'LOCKED') {
          pushToast({ tone: 'danger', title: t('settings:saveFailed'), description: res.message })
        }
        return
      }
      setPrivacyMode(
        res.data.includeAmounts && res.data.privacyMode === 'full_amounts'
          ? 'full_amounts'
          : 'privacy_ratio_only'
      )
    } catch {
      setPrivacyMode(previousMode)
    } finally {
      setSavingPrivacyMode(false)
    }
  }

  const handleToggleCloseReminder = async (next: boolean) => {
    if (!configLoaded || savingReminder) return
    setSavingReminder(true)
    try {
      const res = await updateAgentConfig({ marketCloseReminderEnabled: next })
      if (res && res.ok) {
        setCloseReminderEnabled(Boolean(res.data.marketCloseReminderEnabled))
        pushToast({
          tone: 'info',
          title: res.data.marketCloseReminderEnabled
            ? t('reminderOn')
            : t('reminderOff')
        })
      } else if (res && !res.ok && res.error !== 'LOCKED') {
        pushToast({
          tone: 'danger',
          title: t('reminderError'),
          description: res.message
        })
      }
    } finally {
      setSavingReminder(false)
    }
  }

  const handleSelectProvider = async (provider: AgentProviderId) => {
    setSelectedProvider(provider)
    if (provider === 'manual_paste') {
      setManualDrawerOpen(true)
      setComposerOpen(true)
    }
    if (configLoaded) {
      await updateAgentConfig({ preferredProvider: provider })
    }
  }

  const handlePickCustomCli = async () => {
    setPickingCustomCli(true)
    try {
      const res = await pickCustomAgentCli()
      if (!res) return
      if (!res.ok) {
        if (res.error !== 'CANCELLED') {
          pushToast({ tone: 'danger', title: t('cliPickError'), description: res.message })
        }
        return
      }
      if (res.data.selected) {
        pushToast({
          tone: 'ok',
          title: t('cliLinked', { program: res.data.customCliLabel ?? t('customProgram') })
        })
      }
    } finally {
      setPickingCustomCli(false)
    }
  }

  const handleClearCustomCli = async () => {
    const res = await clearCustomAgentCli()
    if (res && res.ok) {
      pushToast({ tone: 'ok', title: t('cliUnlinked') })
    } else if (res && !res.ok && res.error !== 'LOCKED') {
      pushToast({ tone: 'danger', title: t('cliUnlinkError'), description: res.message })
    }
  }

  const handleBindProviderCli = async (provider: BindableAgentProviderId) => {
    if (bindingProvider !== null) return
    setBindingProvider(provider)
    const providerName = providerLabels[provider]
    try {
      const res = await bindProviderCli(provider, true)
      if (!res) return
      if (!res.ok) {
        if (res.error !== 'LOCKED') {
          pushToast({
            tone: 'danger',
            title: t('providerNotFound', { provider: providerName }),
            description: res.message
          })
        }
        return
      }
      if (res.data.detected && res.data.bound) {
        setSelectedProvider(res.data.config.preferredProvider)
        const label = res.data.label ?? res.data.versionText ?? providerName
        pushToast({
          tone: res.data.protocolVerified ? 'ok' : 'info',
          title: res.data.protocolVerified
            ? t('providerBoundVerified', { provider: providerName, label })
            : t('providerBoundBasic', { provider: providerName, label }),
          description: res.data.warning ?? undefined
        })
      } else {
        pushToast({
          tone: 'warn',
          title: t('providerNotFound', { provider: providerName }),
          description: res.data.warning ?? undefined
        })
      }
    } finally {
      setBindingProvider(null)
    }
  }

  const handleChangeCustomCliPreset = async (preset: CustomCliArgsPreset) => {
    setCustomCliArgsPreset(preset)
    if (!configLoaded) return
    const res = await updateAgentConfig({ customCliArgsPreset: preset })
    if (res && res.ok) {
      pushToast({ tone: 'ok', title: t('presetSaved') })
    } else if (res && !res.ok && res.error !== 'LOCKED') {
      pushToast({ tone: 'danger', title: t('presetError'), description: res.message })
    }
  }

  const handleCopyPrompt = async () => {
    if (!configLoaded) return
    if (needsSymbol) {
      pushToast({ tone: 'warn', title: t('chooseSymbol') })
      return
    }
    setManualError(null)
    // Freeze scope, group, profile, ledger generation, session epoch, and synchronous privacy-tighten token
    // BEFORE any async work so mid-flight group/profile changes or privacy tightening never leak full amounts.
    const startState = useAppStore.getState()
    const frozenScope = startState.viewScope
    const frozenGroupScopeKey = startState.groupScopeKey
    const startProfile = startState.activeProfile
    const startGen = startState.ledgerGeneration
    const startEpoch = startState.security.sessionEpoch
    const startPrivacy = privacyMode
    const startPrivacyTightenSeq = startState.agentPrivacyTightenSeq

    const isCopyAborted = (): boolean => {
      const latest = useAppStore.getState()
      const latestCfg = latest.agentConfig
      const privacyTightened =
        startPrivacy === 'full_amounts' &&
        (latest.agentPrivacyTightenSeq !== startPrivacyTightenSeq ||
          (latestCfg !== null &&
            (latestCfg.privacyMode === 'privacy_ratio_only' || !latestCfg.includeAmounts)))
      return (
        latest.activeProfile !== startProfile ||
        latest.ledgerGeneration !== startGen ||
        latest.security.sessionEpoch !== startEpoch ||
        latest.security.isLocked ||
        latest.security.lockConfigState === 'lock_config_corrupted' ||
        privacyTightened
      )
    }

    let focusSymbols = resolveFocusSymbols()
    let truncatedCopyFrom: number | null = null
    if (targetMode === 'watchlist_batch') {
      let rawWatchlistSymbols = watchlistItems.map((w) => w.symbol)
      if (rawWatchlistSymbols.length === 0) {
        await loadWatchlist()
        if (isCopyAborted()) return
        rawWatchlistSymbols = useAppStore.getState().watchlistItems.map((w) => w.symbol)
      }
      const dedupedChunks = chunkWatchlistSymbols(rawWatchlistSymbols, WATCHLIST_IPC_MAX_SYMBOLS)
      const uniqueTotal = dedupedChunks.reduce((sum, c) => sum + c.length, 0)
      if (uniqueTotal === 0) {
        pushToast({ tone: 'warn', title: t('watchlistEmptyForBatch') })
        return
      }
      focusSymbols = dedupedChunks[0]
      if (uniqueTotal > WATCHLIST_IPC_MAX_SYMBOLS) {
        truncatedCopyFrom = uniqueTotal
      }
    }
    if (isCopyAborted()) return
    const res = await buildAgentContextPack({
      scope: frozenScope,
      groupScopeKey: frozenGroupScopeKey,
      strategyLens,
      targetMode,
      includeAmounts: startPrivacy === 'full_amounts',
      privacyRatioOnly: startPrivacy === 'privacy_ratio_only',
      focusSymbols,
      target: resolveCopyPromptTarget(selectedProvider)
    })
    // Re-verify ALL invariants right AFTER async pack build and strictly BEFORE writing to clipboard!
    if (!res || isCopyAborted()) return
    if (!res.ok) {
      setManualError(res.message)
      return
    }
    try {
      await navigator.clipboard.writeText(res.data.combinedPrompt)
      if (isCopyAborted()) return
      // Only update lastPromptHash AFTER clipboard write succeeds so a failed copy never clobbers prior binding (R4-B)
      setLastPromptHash(res.data.promptHash)
      setCopiedPrompt(true)
      window.setTimeout(() => setCopiedPrompt(false), 2000)
      pushToast({
        tone: truncatedCopyFrom ? 'warn' : 'ok',
        title: t('promptSuccess'),
        description: truncatedCopyFrom
          ? t('batchCopyTruncated', { limit: WATCHLIST_IPC_MAX_SYMBOLS, total: truncatedCopyFrom })
          : startPrivacy === 'privacy_ratio_only'
            ? t('copiedRedacted')
            : t('copiedFull')
      })
    } catch {
      pushToast({ tone: 'warn', title: t('clipboardError') })
    }
  }

  const handleRunLocalAnalysis = async () => {
    if (!configLoaded) return
    if (selectedProvider === 'manual_paste') {
      setComposerOpen(true)
      setManualDrawerOpen(true)
      await handleCopyPrompt()
      return
    }
    if (needsSymbol) {
      pushToast({ tone: 'warn', title: t('chooseSymbol') })
      return
    }
    setManualError(null)

    if (targetMode === 'watchlist_batch') {
      const batchRes = await runWatchlistBatchAnalysis({
        provider: selectedProvider,
        strategyLens,
        includeAmounts: privacyMode === 'full_amounts',
        privacyRatioOnly: privacyMode === 'privacy_ratio_only'
      })
      if (batchRes.lastReportId) {
        setSelectedReportId(batchRes.lastReportId)
      }
      if (batchRes.status === 'empty') {
        pushToast({ tone: 'warn', title: t('watchlistEmptyForBatch') })
        return
      }
      if (batchRes.status === 'busy') {
        return
      }
      if (batchRes.status === 'completed') {
        setComposerOpen(false)
        if (batchRes.totalBatches > 1) {
          pushToast({
            tone: 'ok',
            title: t('batchAllSuccess', {
              batches: batchRes.completedBatches,
              symbols: batchRes.completedSymbols,
              signals: batchRes.totalSignals
            })
          })
        } else {
          pushToast({
            tone: 'ok',
            title: t('analysisSuccess', { total: batchRes.totalSignals })
          })
        }
        return
      }
      if (batchRes.errorCode === 'AGENT_CLI_UNAVAILABLE') {
        setComposerOpen(true)
        setManualDrawerOpen(true)
      }
      pushToast({
        tone: batchRes.status === 'cancelled' ? 'info' : 'danger',
        title: batchRes.status === 'cancelled' ? t('cancelled') : t('analysisError'),
        description:
          batchRes.completedBatches > 0
            ? batchRes.errorMessage
              ? `${t('batchPartialSaved', {
                  completed: batchRes.completedBatches,
                  total: batchRes.totalBatches,
                  symbols: batchRes.completedSymbols
                })} · ${batchRes.errorMessage}`
              : t('batchPartialSaved', {
                  completed: batchRes.completedBatches,
                  total: batchRes.totalBatches,
                  symbols: batchRes.completedSymbols
                })
            : batchRes.errorMessage
      })
      return
    }

    const focusSymbols = resolveFocusSymbols()
    const res = await runLocalAgentAnalysis({
      provider: selectedProvider,
      strategyLens,
      targetMode,
      includeAmounts: privacyMode === 'full_amounts',
      privacyRatioOnly: privacyMode === 'privacy_ratio_only',
      focusSymbols,
      debateMode
    })
    if (!res) return
    if (!res.ok) {
      if (res.error === 'AGENT_CLI_UNAVAILABLE') {
        setComposerOpen(true)
        setManualDrawerOpen(true)
      }
      pushToast({
        tone: res.error === 'CANCELLED' ? 'info' : 'danger',
        title: res.error === 'CANCELLED' ? t('cancelled') : t('analysisError'),
        description: res.message
      })
      return
    }
    setSelectedReportId(res.data.report.id)
    setComposerOpen(false)
    pushToast({
      tone: 'ok',
      title: t('analysisSuccess', { total: res.data.signals.length }),
      description: t('elapsed', { seconds: (res.data.durationMs / 1000).toFixed(1) })
    })
  }

  const handleCancelRun = async () => {
    const res = await cancelLocalAgentRun()
    if (res && res.ok) {
      pushToast({ tone: 'info', title: t('stopRequested') })
    }
  }

  const handleResumeWatchlistBatch = async () => {
    if (runningLocalAgent || batchProgress !== null) return
    const batchRes = await resumeWatchlistBatchAnalysis()
    if (batchRes.lastReportId) {
      setSelectedReportId(batchRes.lastReportId)
    }
    if (batchRes.status === 'busy' || batchRes.status === 'empty') {
      return
    }
    if (batchRes.status === 'completed') {
      if (batchRes.totalBatches > 1) {
        pushToast({
          tone: 'ok',
          title: t('batchAllSuccess', {
            batches: batchRes.completedBatches,
            symbols: batchRes.completedSymbols,
            signals: batchRes.totalSignals
          })
        })
      } else {
        pushToast({
          tone: 'ok',
          title: t('analysisSuccess', { total: batchRes.totalSignals })
        })
      }
      return
    }
    if (batchRes.errorCode === 'AGENT_CLI_UNAVAILABLE') {
      setComposerOpen(true)
      setManualDrawerOpen(true)
    }
    pushToast({
      tone: batchRes.status === 'cancelled' ? 'info' : 'danger',
      title: batchRes.status === 'cancelled' ? t('cancelled') : t('analysisError'),
      description:
        batchRes.completedBatches > 0
          ? batchRes.errorMessage
            ? `${t('batchPartialSaved', {
                completed: batchRes.completedBatches,
                total: batchRes.totalBatches,
                symbols: batchRes.completedSymbols
              })} · ${batchRes.errorMessage}`
            : t('batchPartialSaved', {
                completed: batchRes.completedBatches,
                total: batchRes.totalBatches,
                symbols: batchRes.completedSymbols
              })
          : batchRes.errorMessage
    })
  }

  const handleImportManualJson = async () => {
    setManualError(null)
    if (!manualJsonText.trim()) {
      setManualError(t('pasteFirst'))
      return
    }
    setImportingManual(true)
    try {
      const res = await importManualAgentResult({
        rawText: manualJsonText.trim(),
        strategyLens,
        privacyMode,
        promptHash: lastPromptHash
      })
      if (!res) return
      if (!res.ok) {
        setManualError(res.message)
        return
      }
      setManualJsonText('')
      setSelectedReportId(res.data.report.id)
      setComposerOpen(false)
      pushToast({
        tone: 'ok',
        title: t('jsonSuccess', { total: res.data.signals.length })
      })
    } finally {
      setImportingManual(false)
    }
  }

  const handleDeleteReport = async (report: ResearchArtifactRecord) => {
    const res = await deleteResearchReport(report.id)
    if (res && res.ok) {
      pushToast({
        tone: 'ok',
        title: privacyBlur ? t('reportDeleted') : t('reportDeletedNamed', { title: ledgerText(report.title) })
      })
    } else if (res && !res.ok && res.error !== 'LOCKED') {
      pushToast({ tone: 'danger', title: t('reportDeleteError'), description: res.message })
    }
  }

  const handleUpdateSignalStatus = async (sig: DecisionSignalRecord, status: DecisionSignalStatus) => {
    const res = await updateDecisionSignalStatus({ id: sig.id, status })
    if (res && res.ok) {
      pushToast({
        tone: 'ok',
        title: privacyBlur
          ? t('statusUpdate', { status: signalStatusMeta[status].label })
          : t('statusNamedUpdate', { symbol: sig.symbol, status: signalStatusMeta[status].label })
      })
    } else if (res && !res.ok && res.error !== 'LOCKED') {
      pushToast({ tone: 'danger', title: t('statusError'), description: res.message })
    }
  }

  const handleEvaluateOutcomes = async () => {
    setEvaluatingOutcomes(true)
    try {
      const res = await evaluateDecisionSignalOutcomes()
      if (res && res.ok) {
        void loadStrategyCalibration()
        pushToast({
          tone: 'ok',
          title: t('outcomesDone', { signals: res.data.evaluatedSignalsCount, periods: res.data.updatedHorizonsCount })
        })
      } else if (res && !res.ok && res.error !== 'LOCKED') {
        pushToast({ tone: 'danger', title: t('outcomesError'), description: res.message })
      }
    } finally {
      setEvaluatingOutcomes(false)
    }
  }

  const activeLens = lenses[strategyLens]
  const currentProviders: DetectedAgentProvider[] =
    providers.length > 0
      ? providers
      : [
          {
            provider: 'agy',
            displayName: 'Antigravity (agy)',
            available: false,
            executablePath: null,
            versionText: null,
            supportsJsonSchema: true,
            reason: t('detectHint')
          },
          {
            provider: 'codex',
            displayName: 'Codex (codex)',
            available: false,
            executablePath: null,
            versionText: null,
            supportsJsonSchema: true,
            reason: t('detectHint')
          },
          {
            provider: 'claude',
            displayName: t('claudeDisplayName'),
            available: false,
            executablePath: null,
            versionText: null,
            supportsJsonSchema: true,
            reason: t('detectHint')
          },
          {
            provider: 'ollama',
            displayName: t('providerOllama', { defaultValue: 'Local Ollama (127.0.0.1)' }),
            available: Boolean(storeAgentConfig?.ollamaModel),
            executablePath: null,
            versionText: null,
            supportsJsonSchema: true,
            reason: storeAgentConfig?.ollamaBaseUrl ?? 'http://127.0.0.1:11434'
          },
          {
            provider: 'api_key',
            displayName: t('providerApiKey', { defaultValue: 'Direct API Key (HTTPS)' }),
            available: Boolean(storeAgentConfig?.hasStoredApiKey),
            executablePath: null,
            versionText: storeAgentConfig?.apiKeyModel ?? null,
            supportsJsonSchema: true,
            reason: storeAgentConfig?.apiKeyBaseUrl ?? null
          },
          {
            provider: 'custom_cli',
            displayName: t('cliCustom'),
            available: Boolean(storeAgentConfig?.customCliConfigured),
            executablePath: null,
            versionText: null,
            supportsJsonSchema: false,
            reason: storeAgentConfig?.customCliLabel ?? null
          },
          {
            provider: 'manual_paste',
            displayName: t('cliManual'),
            available: true,
            executablePath: null,
            versionText: null,
            supportsJsonSchema: true,
            reason: t('alwaysAvailable')
          }
        ]

  const activeProviderInfo =
    currentProviders.find((p) => p.provider === selectedProvider) ?? currentProviders[0]
  const activeProviderIsManual = selectedProvider === 'manual_paste'
  const activeProviderReady = activeProviderIsManual || Boolean(activeProviderInfo?.available)
  const activeProviderLabel = activeProviderIsManual
    ? t('cliManual')
    : providerLabels[selectedProvider]
  const activeProviderStatus = activeProviderIsManual
    ? t('alwaysAvailable')
    : activeProviderReady
      ? t('ready')
      : t('notDetected')

  const showLiveStreamPanel =
    runningLocalAgent ||
    batchProgress !== null ||
    (agentStreamState.kind === 'analysis' &&
      (Boolean(agentStreamState.liveText) ||
        agentStreamState.toolCalls.length > 0 ||
        agentStreamState.degradedReasons.length > 0 ||
        agentStreamState.phase === 'error'))

  return (
    <div className="space-y-3.5">
      {/* 1. Compact Research-First Action Strip */}
      <section
        aria-label={t('agentControls')}
        className={`fv-panel flex flex-wrap items-center justify-between gap-2.5 ${
          embeddedInTab ? 'px-3.5 py-2' : 'px-4 py-3'
        }`}
      >
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {!embeddedInTab ? (
            <div className="flex items-center gap-2">
              <Bot size={16} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
              <h2
                className="m-0 text-[14px] font-semibold tracking-[-0.01em]"
                style={{ color: 'var(--ink-primary)' }}
              >
                {t('workbench')}
              </h2>
            </div>
          ) : null}

          <button
            type="button"
            data-testid="agent-active-engine-pill"
            aria-label={t('activeEngineAria', {
              defaultValue: 'Active local agent engine status; select to open engine setup'
            })}
            aria-expanded={engineConfigOpen}
            onClick={() => setEngineConfigOpen((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11.5px] font-medium transition-colors hover:bg-[var(--bg-hover)]"
            style={{
              backgroundColor: 'var(--bg-subtle)',
              borderColor: engineConfigOpen ? 'var(--accent-border)' : 'var(--border-hairline)',
              color: 'var(--ink-secondary)'
            }}
          >
            {embeddedInTab ? (
              <Bot size={13} strokeWidth={1.85} className="shrink-0" style={{ color: 'var(--accent)' }} />
            ) : null}
            <span
              aria-hidden="true"
              className="h-1.5 w-1.5 shrink-0 rounded-full"
              style={{
                backgroundColor: activeProviderReady ? 'var(--status-ok)' : 'var(--ink-muted)'
              }}
            />
            <span style={{ color: 'var(--ink-primary)' }}>{activeProviderLabel}</span>
            <span style={{ color: 'var(--ink-muted)' }}>·</span>
            <span style={{ color: activeProviderReady ? 'var(--status-ok)' : 'var(--ink-muted)' }}>
              {activeProviderStatus}
            </span>
          </button>

          <Badge tone={privacyMode === 'privacy_ratio_only' ? 'ok' : 'warn'}>
            {privacyMode === 'privacy_ratio_only' ? t('ratioShort') : t('fullShort')}
          </Badge>

          {!configLoaded ? <Badge tone="warn">{t('loadingPrivacy')}</Badge> : null}
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="agent-nl-quick-entry-btn"
            onClick={() => openModal('nl_quick_entry')}
            className="fv-btn !h-8"
          >
            <Plus size={13} strokeWidth={1.9} />
            <span>{t('v14:ai.nlOpenBtn')}</span>
          </button>

          <button
            type="button"
            data-testid="agent-engine-config-btn"
            aria-expanded={engineConfigOpen}
            onClick={() => setEngineConfigOpen((v) => !v)}
            className="fv-btn !h-8"
            style={
              engineConfigOpen
                ? {
                    backgroundColor: 'var(--accent-soft)',
                    borderColor: 'var(--accent-border)',
                    color: 'var(--accent)'
                  }
                : undefined
            }
          >
            <SlidersHorizontal size={13.5} strokeWidth={1.8} />
            <span>{t('engineConfigBtn', { defaultValue: 'Engine Setup' })}</span>
          </button>

          <button
            type="button"
            data-testid="agent-new-research-btn"
            aria-expanded={composerOpen}
            onClick={() => setComposerOpen((v) => !v)}
            className="fv-btn fv-btn-primary !h-8"
          >
            {composerOpen ? (
              <X size={13.5} strokeWidth={2} />
            ) : (
              <Plus size={14} strokeWidth={2.1} />
            )}
            <span>
              {composerOpen
                ? t('closeComposerBtn', { defaultValue: 'Close Composer' })
                : t('newResearchBtn', { defaultValue: 'New Research' })}
            </span>
          </button>
        </div>
      </section>

      {/* 1A. Collapsible New Research Composer Drawer/Panel */}
      {composerOpen ? (
        <section
          data-testid="agent-composer-panel"
          aria-label={t('composerTitle', { defaultValue: 'New Local Research' })}
          className="fv-panel overflow-hidden"
        >
          <div
            className="flex flex-wrap items-center justify-between gap-2 border-b px-5 py-3"
            style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-surface)' }}
          >
            <div className="flex flex-wrap items-center gap-2">
              <Plus size={14.5} strokeWidth={2} style={{ color: 'var(--accent)' }} />
              <h3 className="m-0 text-[13.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                {t('composerTitle', { defaultValue: 'New Local Research' })}
              </h3>
              <Badge tone="ok">{t('noKey')}</Badge>
            </div>

            <button
              type="button"
              aria-label={t('close')}
              onClick={() => setComposerOpen(false)}
              className="fv-icon-btn !h-7 !w-7"
            >
              <X size={13.5} strokeWidth={1.9} />
            </button>
          </div>

          <div className="space-y-4 p-5">
            {/* Target Mode + Strategy Lens + Privacy Granularity */}
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
              {/* Target Mode */}
              <div className="space-y-2 lg:col-span-4">
                <div className="text-[11.5px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                  {t('analysisTarget')}
                </div>
                <div className="fv-segmented flex-wrap">
                  {(
                    [
                      { id: 'portfolio', label: t('portfolio') },
                      { id: 'watchlist_batch', label: t('watchlistBatch') },
                      { id: 'single_symbol', label: t('singleSymbol') }
                    ] as const
                  ).map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setTargetMode(item.id)}
                      aria-pressed={targetMode === item.id}
                      data-active={targetMode === item.id ? 'true' : 'false'}
                      className="fv-segmented-btn"
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
                {targetMode === 'single_symbol' ? (
                  <div className="flex items-center gap-2 pt-0.5">
                    <input
                      type={privacyBlur ? 'password' : 'text'}
                      aria-label={t('symbolLabel')}
                      list={privacyBlur ? undefined : 'agent-symbol-suggestions'}
                      maxLength={40}
                      value={singleSymbol}
                      onChange={(e) => setSingleSymbol(e.target.value)}
                      placeholder={privacyBlur ? '••••••' : t('symbolExample')}
                      className="fv-input !h-8 flex-1 font-mono-num !text-[12px]"
                    />
                    {!privacyBlur ? (
                      <datalist id="agent-symbol-suggestions">
                        {availableSymbols.map(([sym, label]) => (
                          <option key={sym} value={sym}>
                            {label}
                          </option>
                        ))}
                      </datalist>
                    ) : null}
                  </div>
                ) : null}
              </div>

              {/* 5 Built-in Strategy Lenses */}
              <div className="space-y-2 lg:col-span-5">
                <div className="flex items-center justify-between text-[11.5px]">
                  <span className="font-medium" style={{ color: 'var(--ink-secondary)' }}>
                    {t('lenses')}
                  </span>
                  {locale === 'zh-CN' && (
                    <span style={{ color: 'var(--ink-muted)' }}>{activeLens.englishName}</span>
                  )}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {Object.values(lenses).map((lens) => {
                    const active = strategyLens === lens.id
                    return (
                      <button
                        key={lens.id}
                        type="button"
                        onClick={() => setStrategyLens(lens.id)}
                        aria-pressed={active}
                        className="rounded-full border px-2.5 py-1 text-[11.5px] font-medium transition-colors"
                        style={{
                          backgroundColor: active ? 'var(--accent-soft)' : 'var(--bg-subtle)',
                          borderColor: active ? 'var(--accent-border)' : 'var(--border-hairline)',
                          color: active ? 'var(--accent)' : 'var(--ink-secondary)'
                        }}
                        title={lens.summary}
                      >
                        {lens.name}
                      </button>
                    )
                  })}
                </div>
                <p className="m-0 text-[11.5px] leading-snug" style={{ color: 'var(--ink-muted)' }}>
                  {activeLens.summary}
                </p>
              </div>

              {/* Privacy Granularity Toggle */}
              <div className="space-y-2 lg:col-span-3">
                <div className="text-[11.5px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                  {t('shareScope')}
                </div>
                <div
                  className="flex flex-col gap-1.5 rounded-[8px] border p-2"
                  style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
                >
                  <button
                    type="button"
                    disabled={!configLoaded || savingPrivacyMode}
                    onClick={() => void handleTogglePrivacyMode('privacy_ratio_only')}
                    aria-pressed={privacyMode === 'privacy_ratio_only'}
                    className="flex items-center justify-between gap-1.5 rounded-[6px] border px-2.5 py-1.5 text-left text-[11.5px] font-medium transition-colors"
                    style={{
                      backgroundColor:
                        privacyMode === 'privacy_ratio_only' ? 'var(--bg-surface)' : 'transparent',
                      borderColor:
                        privacyMode === 'privacy_ratio_only' ? 'var(--status-ok-border)' : 'transparent',
                      color:
                        privacyMode === 'privacy_ratio_only' ? 'var(--status-ok)' : 'var(--ink-secondary)'
                    }}
                  >
                    <span>{t('redactedScope')}</span>
                    {privacyMode === 'privacy_ratio_only' ? (
                      <Badge tone="ok" className="shrink-0 whitespace-nowrap">
                        {t('redacted')}
                      </Badge>
                    ) : null}
                  </button>
                  <button
                    type="button"
                    disabled={!configLoaded || savingPrivacyMode}
                    onClick={() => void handleTogglePrivacyMode('full_amounts')}
                    aria-pressed={privacyMode === 'full_amounts'}
                    className="flex items-center justify-between gap-1.5 rounded-[6px] border px-2.5 py-1.5 text-left text-[11.5px] font-medium transition-colors"
                    style={{
                      backgroundColor:
                        privacyMode === 'full_amounts' ? 'var(--bg-surface)' : 'transparent',
                      borderColor:
                        privacyMode === 'full_amounts' ? 'var(--accent-border)' : 'transparent',
                      color:
                        privacyMode === 'full_amounts' ? 'var(--ink-primary)' : 'var(--ink-secondary)'
                    }}
                  >
                    <span>{targetMode === 'single_symbol' ? t('singleFullScope') : t('fullScope')}</span>
                    {privacyMode === 'full_amounts' ? (
                      <Badge tone="accent" className="shrink-0 whitespace-nowrap">
                        {t('selected')}
                      </Badge>
                    ) : null}
                  </button>
                </div>
              </div>
            </div>

            {/* Mandatory Pre-Send Context Privacy Preview RIGHT BESIDE Primary Run CTA */}
            <div className="grid grid-cols-1 items-stretch gap-3.5 lg:grid-cols-12">
              <div
                data-testid="agent-privacy-preview"
                className="flex flex-col justify-between gap-2.5 rounded-[8px] border px-4 py-3 text-[11.5px] lg:col-span-8"
                style={{
                  backgroundColor: 'var(--bg-subtle)',
                  borderColor:
                    privacyMode === 'privacy_ratio_only'
                      ? 'var(--status-ok-border)'
                      : 'var(--status-warn-border)'
                }}
              >
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 font-medium" style={{ color: 'var(--ink-primary)' }}>
                      {privacyMode === 'privacy_ratio_only' ? (
                        <ShieldCheck size={14} style={{ color: 'var(--status-ok)' }} />
                      ) : (
                        <AlertTriangle size={14} style={{ color: 'var(--status-warn)' }} />
                      )}
                      <span>{t('previewTitle')}</span>
                    </div>
                    <Badge
                      tone={privacyMode === 'privacy_ratio_only' ? 'ok' : 'warn'}
                      className="shrink-0 whitespace-nowrap"
                    >
                      {privacyMode === 'privacy_ratio_only' ? t('ratioShort') : t('fullShort')}
                    </Badge>
                  </div>

                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    <div className="space-y-1">
                      <div className="text-[11px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                        {t('previewIncluded')}
                      </div>
                      <div className="flex items-start gap-1.5" style={{ color: 'var(--ink-primary)' }}>
                        <Check size={12.5} className="mt-0.5 shrink-0" style={{ color: 'var(--status-ok)' }} />
                        <span>
                          {privacyMode === 'privacy_ratio_only'
                            ? targetMode === 'single_symbol'
                              ? t('previewSingleRatioInc1')
                              : t('previewRatioInc1')
                            : targetMode === 'single_symbol'
                              ? t('previewSingleFullInc1')
                              : t('previewFullInc1')}
                        </span>
                      </div>
                      <div className="flex items-start gap-1.5" style={{ color: 'var(--ink-primary)' }}>
                        <Check size={12.5} className="mt-0.5 shrink-0" style={{ color: 'var(--status-ok)' }} />
                        <span>
                          {privacyMode === 'privacy_ratio_only'
                            ? t('previewRatioInc2')
                            : targetMode === 'single_symbol'
                              ? t('previewSingleFullInc2')
                              : t('previewFullInc2')}
                        </span>
                      </div>
                    </div>

                    <div className="space-y-1">
                      <div className="text-[11px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                        {t('previewExcluded')}
                      </div>
                      <div className="flex items-start gap-1.5" style={{ color: 'var(--ink-muted)' }}>
                        <X size={12.5} className="mt-0.5 shrink-0" />
                        <span>
                          {privacyMode === 'privacy_ratio_only'
                            ? t('previewRatioExc1')
                            : t('previewFullExc1')}
                        </span>
                      </div>
                      <div className="flex items-start gap-1.5" style={{ color: 'var(--ink-muted)' }}>
                        <X size={12.5} className="mt-0.5 shrink-0" />
                        <span>
                          {privacyMode === 'privacy_ratio_only'
                            ? targetMode === 'single_symbol'
                              ? t('previewSingleRatioExc2')
                              : t('previewRatioExc2')
                            : targetMode === 'single_symbol'
                              ? t('previewSingleFullExc2')
                              : t('previewFullExc2')}
                        </span>
                      </div>
                    </div>
                  </div>
                </div>

                <p className="m-0 text-[11px] leading-relaxed" style={{ color: 'var(--ink-muted)' }} aria-live="polite">
                  {needsSymbol
                    ? t('chooseSymbol')
                    : targetMode === 'single_symbol'
                      ? t('singleDisclosure')
                      : t('portfolioDisclosure')}{' '}
                  {t('agentDisclosure')}
                </p>
              </div>

              {/* Execution CTA Box */}
              <div
                className="flex flex-col justify-between gap-3 rounded-[8px] border p-4 lg:col-span-4"
                style={{
                  backgroundColor: 'var(--bg-subtle)',
                  borderColor: 'var(--border-hairline)'
                }}
              >
                <div className="flex items-center justify-between gap-2 text-[11.5px]">
                  <span style={{ color: 'var(--ink-secondary)' }}>
                    {t('provider')}{' '}
                    <strong style={{ color: 'var(--ink-primary)' }}>{activeProviderLabel}</strong>
                  </span>
                  <button
                    type="button"
                    onClick={() => setEngineConfigOpen(true)}
                    className="text-[11px] font-medium underline-offset-2 hover:underline"
                    style={{ color: 'var(--accent)' }}
                  >
                    {t('switchEngineLink', { defaultValue: 'Configure engine' })}
                  </button>
                </div>

                {/* v1.9.0 Multi-Role Bull vs Bear Debate Mode Toggle */}
                <button
                  type="button"
                  data-testid="agent-debate-mode-toggle"
                  aria-pressed={debateMode}
                  data-active={debateMode ? 'true' : 'false'}
                  onClick={() => setDebateMode((v) => !v)}
                  className="flex items-start justify-between gap-2 rounded-[6px] border px-2.5 py-2 text-left transition-colors"
                  style={{
                    backgroundColor: debateMode ? 'var(--accent-soft)' : 'var(--bg-surface)',
                    borderColor: debateMode ? 'var(--accent-border)' : 'var(--border-hairline)'
                  }}
                >
                  <div className="min-w-0 space-y-0.5">
                    <div
                      className="flex items-center gap-1.5 text-[11.5px] font-semibold"
                      style={{ color: debateMode ? 'var(--accent)' : 'var(--ink-primary)' }}
                    >
                      <Scale size={12.5} strokeWidth={1.9} className="shrink-0" />
                      <span>
                        {t('debate.modeToggle', {
                          defaultValue: 'Bull vs Bear Debate Mode'
                        })}
                      </span>
                    </div>
                    <div className="text-[10.5px] leading-snug" style={{ color: 'var(--ink-muted)' }}>
                      {t('debate.modeHint', {
                        defaultValue:
                          'Structured Bull/Bear cases, Risk Officer veto & alertable invalidation triggers'
                      })}
                    </div>
                  </div>
                  <Badge tone={debateMode ? 'accent' : 'neutral'} className="shrink-0">
                    {debateMode
                      ? t('debate.modeOn', { defaultValue: 'ON' })
                      : t('debate.modeOff', { defaultValue: 'OFF' })}
                  </Badge>
                </button>

                <div className="space-y-2">
                  <button
                    type="button"
                    data-testid="agent-run-btn"
                    disabled={!configLoaded || runningLocalAgent || batchProgress !== null || needsSymbol}
                    onClick={() => void handleRunLocalAnalysis()}
                    className="fv-btn fv-btn-primary !h-9 w-full"
                  >
                    {runningLocalAgent || batchProgress !== null ? (
                      <RefreshCw size={13.5} strokeWidth={1.9} className="fv-spin" />
                    ) : (
                      <Play size={13.5} strokeWidth={1.9} />
                    )}
                    <span>
                      {!configLoaded
                        ? t('readingConfig')
                        : batchProgress !== null && batchProgress.totalBatches > 0
                          ? t('batchProgress', {
                              current: batchProgress.currentBatch,
                              total: batchProgress.totalBatches,
                              done: batchProgress.completedSymbols,
                              symbols: batchProgress.totalSymbols
                            })
                          : runningLocalAgent || batchProgress !== null
                            ? t('running')
                            : t('run')}
                    </span>
                  </button>

                  {runningLocalAgent || batchProgress !== null ? (
                    <button
                      type="button"
                      onClick={() => void handleCancelRun()}
                      className="fv-btn fv-btn-danger w-full"
                    >
                      <Square size={12.5} strokeWidth={2} />
                      <span>{t('stop')}</span>
                    </button>
                  ) : null}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    data-testid="agent-copy-prompt-btn"
                    disabled={!configLoaded || needsSymbol}
                    onClick={() => void handleCopyPrompt()}
                    className="fv-btn !h-7 flex-1 !text-[11.5px]"
                  >
                    {copiedPrompt ? (
                      <Check size={12.5} strokeWidth={2} />
                    ) : (
                      <ClipboardCopy size={12.5} strokeWidth={1.8} />
                    )}
                    <span>{copiedPrompt ? t('copied') : t('copyPrompt')}</span>
                  </button>

                  <button
                    type="button"
                    aria-expanded={manualDrawerOpen}
                    onClick={() => setManualDrawerOpen((v) => !v)}
                    className="fv-btn fv-btn-ghost !h-7 !px-2.5 !text-[11.5px]"
                  >
                    <FileJson size={12.5} strokeWidth={1.8} />
                    <span>{manualDrawerOpen ? t('collapseImport') : t('manualImport')}</span>
                  </button>
                </div>
              </div>
            </div>

            {/* Manual Fallback Drawer: Copy Prompt & Paste JSON Output */}
            {manualDrawerOpen ? (
              <div
                data-testid="manual-agent-drawer"
                className="space-y-2.5 rounded-[8px] border p-4"
                style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-[12px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                    <ClipboardPaste size={13.5} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
                    <span>{t('importHeading')}</span>
                  </div>
                  <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                    {t('importSteps')}
                  </span>
                </div>

                {manualError ? (
                  <div
                    role="alert"
                    className="rounded-[6px] border px-3 py-1.5 text-[12px]"
                    style={{
                      backgroundColor: 'var(--status-danger-soft)',
                      borderColor: 'var(--status-danger-border)',
                      color: 'var(--status-danger)'
                    }}
                  >
                    {manualError}
                  </div>
                ) : null}

                {privacyBlur ? (
                  <div
                    data-testid="agent-manual-json-privacy-mask"
                    data-privacy-masked="true"
                    onPaste={(e) => {
                      const pasted = e.clipboardData?.getData('text')
                      if (typeof pasted === 'string' && pasted.length > 0) {
                        e.preventDefault()
                        setManualJsonText(pasted)
                      }
                    }}
                    className="flex min-h-[110px] flex-col items-center justify-center gap-1.5 rounded-[6px] border p-4 text-center"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      borderColor: 'var(--border-strong)',
                      color: 'var(--ink-secondary)'
                    }}
                  >
                    <EyeOff size={16} strokeWidth={1.8} style={{ color: 'var(--accent)' }} />
                    <div className="font-mono-num text-[12px] font-medium" style={{ color: 'var(--ink-primary)' }}>
                      {t('hiddenInput')}
                    </div>
                    <div className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                      {manualJsonText.trim().length > 0
                        ? t('hiddenCharacters', { total: manualJsonText.length })
                        : t('pasteHidden')}
                    </div>
                  </div>
                ) : (
                  <textarea
                    aria-label={t('pasteResponse')}
                    rows={5}
                    spellCheck={false}
                    value={manualJsonText}
                    onChange={(e) => setManualJsonText(e.target.value)}
                    placeholder={JSON.stringify(
                      {
                        schemaVersion: 1,
                        title: t('manualExample'),
                        summary: '...',
                        signals: []
                      },
                      null,
                      2
                    )}
                    className="w-full rounded-[6px] border p-2.5 font-mono-num text-[12px] leading-[1.45] outline-none"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      borderColor: 'var(--border-strong)',
                      color: 'var(--ink-primary)'
                    }}
                  />
                )}

                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    disabled={importingManual || !manualJsonText.trim()}
                    onClick={() => void handleImportManualJson()}
                    className="fv-btn fv-btn-primary !h-7 !text-[12px]"
                  >
                    <CheckCircle2 size={12.5} strokeWidth={1.9} />
                    <span>{importingManual ? t('validating') : t('validateImport')}</span>
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        </section>
      ) : null}

      {/* 1B. Collapsible Engine Config, CLI Bind & Golden Eval Panel */}
      {engineConfigOpen ? (
        <section
          data-testid="agent-engine-config-panel"
          aria-label={t('engineConfigTitle', { defaultValue: 'Local Engine Setup & Eval' })}
          className="fv-panel overflow-hidden"
        >
          <div
            className="flex flex-wrap items-center justify-between gap-2 border-b px-5 py-3"
            style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-surface)' }}
          >
            <div className="flex flex-wrap items-center gap-2">
              <SlidersHorizontal size={14} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
              <h3 className="m-0 text-[13.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                {t('engineConfigTitle', { defaultValue: 'Local Engine Setup & Eval' })}
              </h3>
              <Badge tone="ok">{t('noKey')}</Badge>
              <Badge tone="neutral">{t('noSecrets')}</Badge>
            </div>

            <button
              type="button"
              aria-label={t('close')}
              onClick={() => setEngineConfigOpen(false)}
              className="fv-icon-btn !h-7 !w-7"
            >
              <X size={13.5} strokeWidth={1.9} />
            </button>
          </div>

          <div className="space-y-4 p-5">
            {/* Auto-Detected Local CLI Provider Pills */}
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                {t('provider')}
              </span>
              {currentProviders.map((prov) => {
                const active = selectedProvider === prov.provider
                const isManual = prov.provider === 'manual_paste'
                const badgeTone: BadgeTone = isManual || prov.available ? 'ok' : 'neutral'
                const badgeText = isManual
                  ? t('alwaysAvailable')
                  : prov.available
                    ? t('ready')
                    : t('notDetected')
                return (
                  <button
                    key={prov.provider}
                    type="button"
                    data-agent-provider={prov.provider}
                    aria-pressed={active}
                    onClick={() => void handleSelectProvider(prov.provider)}
                    className="inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[12px] font-medium transition-colors"
                    style={{
                      backgroundColor: active ? 'var(--accent-soft)' : 'var(--bg-subtle)',
                      borderColor: active ? 'var(--accent-border)' : 'var(--border-hairline)',
                      color: active ? 'var(--accent)' : 'var(--ink-primary)'
                    }}
                    title={isManual ? t('manualHint') : prov.reason ? systemText(prov.reason) : undefined}
                  >
                    <span>{isManual ? t('cliManual') : providerLabels[prov.provider]}</span>
                    <Badge tone={badgeTone}>{badgeText}</Badge>
                  </button>
                )
              })}
            </div>

            {/* Main-Owned Custom CLI Picker + Safe Args Preset Selector */}
            {selectedProvider === 'custom_cli' ? (
              <div
                data-testid="custom-cli-config-bar"
                className="flex flex-wrap items-center justify-between gap-2.5 rounded-[8px] border px-3.5 py-2.5 text-[12px]"
                style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
              >
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={pickingCustomCli}
                    onClick={() => void handlePickCustomCli()}
                    className="fv-btn !h-7"
                  >
                    <FolderOpen size={12.5} strokeWidth={1.8} />
                    <span>{pickingCustomCli ? t('choosing') : t('chooseCli')}</span>
                  </button>
                  {storeAgentConfig?.customCliConfigured ? (
                    <>
                      <Badge tone="ok">{storeAgentConfig.customCliLabel ?? t('linkedCli')}</Badge>
                      <button
                        type="button"
                        onClick={() => void handleClearCustomCli()}
                        className="fv-btn fv-btn-ghost !h-7 !px-2 !text-[11.5px]"
                      >
                        {t('clearCli')}
                      </button>
                    </>
                  ) : (
                    <Badge tone="neutral">{t('noCli')}</Badge>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  <label
                    htmlFor="custom-cli-args-preset"
                    className="text-[11.5px] font-medium"
                    style={{ color: 'var(--ink-secondary)' }}
                  >
                    {t('safePreset')}
                  </label>
                  <select
                    id="custom-cli-args-preset"
                    aria-label={t('safePresetLabel')}
                    disabled={!configLoaded}
                    value={customCliArgsPreset}
                    onChange={(e) =>
                      void handleChangeCustomCliPreset(e.target.value as CustomCliArgsPreset)
                    }
                    className="fv-select !h-7 !text-[11.5px]"
                  >
                    {CUSTOM_CLI_ARGS_PRESETS.map((preset) => (
                      <option key={preset} value={preset}>
                        {presetLabels[preset]}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            ) : null}

            {/* CLI Detection, 1-Click Bind & Trajectory Eval */}
            <div
              className="flex flex-wrap items-center justify-between gap-3 border-t pt-3.5"
              style={{ borderColor: 'var(--border-hairline)' }}
            >
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => void detectAgentProviders()}
                  className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
                >
                  <Cpu size={12} strokeWidth={1.8} />
                  <span>{t('detect')}</span>
                </button>

                <div
                  data-testid="agent-bind-cli-bar"
                  className="flex flex-wrap items-center gap-1.5"
                >
                  {BINDABLE_AGENT_PROVIDER_IDS.map((provId) => {
                    const meta = bindProviderMeta[provId]
                    const busy = bindingProvider === provId
                    return (
                      <button
                        key={provId}
                        type="button"
                        data-testid={meta.testId}
                        disabled={bindingProvider !== null}
                        onClick={() => void handleBindProviderCli(provId)}
                        className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
                      >
                        <Terminal
                          size={12}
                          strokeWidth={1.8}
                          className={busy ? 'fv-spin' : ''}
                        />
                        <span>{meta.buttonLabel}</span>
                      </button>
                    )
                  })}
                </div>

                <button
                  type="button"
                  data-testid="agent-run-eval-btn"
                  disabled={runningTrajectoryEval}
                  onClick={() => void handleRunTrajectoryEval()}
                  className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
                >
                  {runningTrajectoryEval ? (
                    <RefreshCw size={12} strokeWidth={1.85} className="fv-spin" />
                  ) : (
                    <ClipboardCheck size={12} strokeWidth={1.85} />
                  )}
                  <span>{runningTrajectoryEval ? t('evalRunning') : t('evalRunBtn')}</span>
                </button>
              </div>

              <label
                className="flex items-center gap-1.5 text-[11.5px]"
                style={{ color: 'var(--ink-secondary)' }}
              >
                <input
                  type="checkbox"
                  disabled={!configLoaded || savingReminder}
                  checked={closeReminderEnabled}
                  onChange={(e) => void handleToggleCloseReminder(e.target.checked)}
                />
                <Bell size={12} strokeWidth={1.8} />
                <span>{t('reminder')}</span>
              </label>
            </div>

            {/* v1.4.0 Direct API Key, Data Sharing Mode & Weekly Patrol Brief */}
            <DirectApiKeyAndPatrolSection compact />
          </div>
        </section>
      ) : null}

      {/* 1C. Active Transient Execution & Diagnostic Surfaces (Zero Footprint When Idle) */}
      {resumableAgentBatch && resumableAgentBatch.remainingSymbols.length > 0 ? (
        <div
          data-testid="agent-resumable-batch-banner"
          className="flex flex-wrap items-center justify-between gap-2.5 rounded-[10px] border px-4 py-3 text-[12px]"
          style={{
            backgroundColor: 'var(--status-warn-soft)',
            borderColor: 'var(--status-warn-border)',
            color: 'var(--status-warn)'
          }}
        >
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <AlertTriangle size={14} strokeWidth={1.85} className="shrink-0" />
            <span className="font-medium tabular-nums">
              {t('agent:batchResumeTitle', {
                completed: resumableAgentBatch.completedSymbols,
                total: resumableAgentBatch.totalSymbols,
                remaining: resumableAgentBatch.remainingSymbols.length
              })}
            </span>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            <button
              type="button"
              data-testid="agent-resume-batch-btn"
              disabled={runningLocalAgent || batchProgress !== null}
              onClick={() => void handleResumeWatchlistBatch()}
              className="fv-btn fv-btn-primary !h-7 !px-3 !text-[11.5px]"
            >
              <Play size={12} strokeWidth={2} />
              <span>
                {t('agent:batchResumeBtn', {
                  remaining: resumableAgentBatch.remainingSymbols.length
                })}
              </span>
            </button>
            <button
              type="button"
              data-testid="agent-discard-batch-btn"
              disabled={runningLocalAgent || batchProgress !== null}
              onClick={() => clearResumableAgentBatch()}
              className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
            >
              <X size={12} strokeWidth={2} />
              <span>{t('agent:batchDiscardBtn')}</span>
            </button>
          </div>
        </div>
      ) : null}

      {showLiveStreamPanel ? (
        <div
          data-testid="agent-live-stream-panel"
          data-stream-phase={agentStreamState.phase ?? 'starting'}
          className="fv-panel space-y-2.5 p-4"
          style={{
            borderColor:
              agentStreamState.phase === 'error'
                ? 'var(--status-danger-border)'
                : agentStreamState.degradedReasons.length > 0
                  ? 'var(--status-warn-border)'
                  : 'var(--accent-border)'
          }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <Radio
                size={13.5}
                strokeWidth={1.9}
                style={{
                  color:
                    agentStreamState.phase === 'error'
                      ? 'var(--status-danger)'
                      : 'var(--accent)'
                }}
              />
              <span className="text-[12.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                {t('agentStreamTitle')}
              </span>
              <Badge tone={streamPhaseMeta[agentStreamState.phase ?? 'starting'].tone}>
                {streamPhaseMeta[agentStreamState.phase ?? 'starting'].label}
              </Badge>
              {agentStreamState.provider ? (
                <Badge tone="neutral">{providerLabels[agentStreamState.provider]}</Badge>
              ) : null}
              {agentStreamState.symbol ? (
                <Badge tone="accent">
                  <span className="font-mono-num">
                    {privacyBlur ? '••••' : agentStreamState.symbol}
                  </span>
                </Badge>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono-num text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                {t('agentStreamElapsed', {
                  seconds: (agentStreamState.elapsedMs / 1000).toFixed(1)
                })}
              </span>
              {showStreamJumpBottom ? (
                <button
                  type="button"
                  data-testid="agent-stream-jump-bottom-btn"
                  onClick={handleStreamJumpToBottom}
                  className="fv-btn fv-btn-primary !h-6 !px-2.5 !text-[11px]"
                >
                  <ArrowDown size={11} strokeWidth={2} />
                  <span>{t('agentStreamJumpBottom')}</span>
                </button>
              ) : null}
              {!runningLocalAgent && batchProgress === null ? (
                <button
                  type="button"
                  data-testid="agent-stream-clear-btn"
                  onClick={() => clearAgentStream()}
                  className="fv-btn fv-btn-ghost !h-6 !px-2 !text-[11px]"
                >
                  <X size={11} strokeWidth={2} />
                  <span>{t('agentStreamClear')}</span>
                </button>
              ) : null}
            </div>
          </div>

          {agentStreamState.toolCalls.length > 0 ? (
            <div
              data-testid="agent-stream-tool-calls"
              className="flex flex-wrap items-center gap-1.5 text-[11px]"
            >
              <span className="font-medium" style={{ color: 'var(--ink-secondary)' }}>
                {t('agentStreamTools', { count: agentStreamState.toolCalls.length })}
              </span>
              {agentStreamState.toolCalls.map((toolName, idx) => (
                <Badge key={`${toolName}-${idx}`} tone="neutral">
                  <Terminal size={10.5} strokeWidth={1.85} />
                  <span className="font-mono">{toolName}</span>
                </Badge>
              ))}
            </div>
          ) : null}

          {agentStreamState.degradedReasons.length > 0 ? (
            <div
              data-testid="agent-stream-degraded-notices"
              className="flex items-start gap-1.5 rounded-[6px] border px-2.5 py-1.5 text-[11.5px]"
              style={{
                backgroundColor: 'var(--status-warn-soft)',
                borderColor: 'var(--status-warn-border)',
                color: 'var(--status-warn)'
              }}
            >
              <AlertTriangle size={12.5} strokeWidth={1.85} className="mt-0.5 shrink-0" />
              <div className="min-w-0 space-y-0.5">
                <div className="font-semibold">{t('agentStreamDegraded')}</div>
                <div className="flex flex-wrap gap-1.5">
                  {agentStreamState.degradedReasons.map((reason, idx) => (
                    <span key={idx} className="font-mono text-[11px]">
                      <MaskedValue value={systemText(reason)} />
                    </span>
                  ))}
                </div>
              </div>
            </div>
          ) : null}

          <div
            ref={streamViewportRef}
            onScroll={handleStreamScroll}
            data-testid="agent-stream-output"
            className="max-h-[200px] overflow-y-auto rounded-[6px] border px-3 py-2 font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap"
            style={{
              backgroundColor: 'var(--bg-subtle)',
              borderColor: 'var(--border-hairline)',
              color: agentStreamState.liveText ? 'var(--ink-primary)' : 'var(--ink-muted)'
            }}
          >
            {privacyBlur
              ? t('agentStreamHidden')
              : agentStreamState.liveText || t('agentStreamWaiting')}
          </div>
        </div>
      ) : null}

      {agentStreamState.lastTelemetry ? (
        <div
          data-testid="agent-run-telemetry-bar"
          data-guardrail-consistency={agentStreamState.lastTelemetry.guardrailConsistency}
          className="fv-panel flex flex-col gap-1.5 px-4 py-3 text-[11.5px]"
          style={{
            borderColor:
              agentStreamState.lastTelemetry.guardrailConsistency === 'warning'
                ? 'var(--status-danger-border)'
                : agentStreamState.lastTelemetry.guardrailConsistency === 'adjusted'
                  ? 'var(--status-warn-border)'
                  : 'var(--border-hairline)'
          }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <ShieldCheck
                size={13.5}
                strokeWidth={1.85}
                style={{
                  color:
                    agentStreamState.lastTelemetry.guardrailConsistency === 'warning'
                      ? 'var(--status-danger)'
                      : agentStreamState.lastTelemetry.guardrailConsistency === 'adjusted'
                        ? 'var(--status-warn)'
                        : 'var(--status-ok)'
                }}
              />
              <span className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                {t('telemetryBarTitle')}
              </span>
              <Badge tone="neutral">
                {t('telemetryProvider', {
                  provider: providerLabels[agentStreamState.lastTelemetry.provider]
                })}
              </Badge>
              <Badge tone="neutral">
                <span className="font-mono-num">
                  {t('telemetryDuration', {
                    seconds: (agentStreamState.lastTelemetry.durationMs / 1000).toFixed(1)
                  })}
                </span>
              </Badge>
              <Badge tone="neutral">
                <span className="font-mono-num">
                  {t('telemetryToolsRetries', {
                    tools: agentStreamState.lastTelemetry.toolCallsCount,
                    retries: agentStreamState.lastTelemetry.retriesCount
                  })}
                </span>
              </Badge>
              {agentStreamState.lastTelemetry.streamChunksCount > 0 ? (
                <Badge tone="neutral">
                  <span className="font-mono-num">
                    {t('telemetryChunks', {
                      count: agentStreamState.lastTelemetry.streamChunksCount
                    })}
                  </span>
                </Badge>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <span data-testid="agent-telemetry-guardrail-badge">
                <Badge
                  tone={
                    guardrailConsistencyMeta[
                      agentStreamState.lastTelemetry.guardrailConsistency
                    ].tone
                  }
                >
                  {
                    guardrailConsistencyMeta[
                      agentStreamState.lastTelemetry.guardrailConsistency
                    ].label
                  }
                </Badge>
              </span>
              {agentStreamState.lastTelemetry.degradedDataSources.length > 0 ? (
                <Badge tone="warn">
                  {t('telemetryDegradedBadge', {
                    count: agentStreamState.lastTelemetry.degradedDataSources.length
                  })}
                </Badge>
              ) : null}
            </div>
          </div>

          {agentStreamState.lastTelemetry.guardrailNote ||
          agentStreamState.lastTelemetry.degradedDataSources.length > 0 ? (
            <div className="flex flex-wrap items-center gap-2 text-[11px]">
              {agentStreamState.lastTelemetry.guardrailNote ? (
                <span style={{ color: 'var(--ink-secondary)' }}>
                  <MaskedValue
                    value={systemText(agentStreamState.lastTelemetry.guardrailNote)}
                  />
                </span>
              ) : null}
              {agentStreamState.lastTelemetry.degradedDataSources.map((src, idx) => (
                <Badge key={`${src}-${idx}`} tone="warn">
                  <span className="font-mono text-[10.5px]">{src}</span>
                </Badge>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      {trajectoryEval && evalPanelVisible ? (
        <div
          data-testid="agent-trajectory-eval-panel"
          data-all-passed={trajectoryEval.allPassed ? 'true' : 'false'}
          className="fv-panel space-y-3 p-4"
          style={{
            borderColor: trajectoryEval.allPassed
              ? 'var(--status-ok-border)'
              : 'var(--status-danger-border)'
          }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <ClipboardCheck
                size={14}
                strokeWidth={1.85}
                style={{
                  color: trajectoryEval.allPassed
                    ? 'var(--status-ok)'
                    : 'var(--status-danger)'
                }}
              />
              <span className="text-[12.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                {t('evalSuiteTitle', {
                  passed: trajectoryEval.passedScenarios,
                  total: trajectoryEval.totalScenarios,
                  rate: trajectoryEval.passRatePct.toFixed(0)
                })}
              </span>
              <Badge tone={trajectoryEval.allPassed ? 'ok' : 'danger'}>
                {trajectoryEval.allPassed ? t('evalAllPassed') : t('evalHasFailures')}
              </Badge>
              <span className="font-mono-num text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                {t('evalDuration', {
                  ms: trajectoryEval.durationMs,
                  version: trajectoryEval.suiteVersion
                })}
              </span>
            </div>
            <button
              type="button"
              data-testid="agent-eval-close-btn"
              aria-label={t('close')}
              onClick={() => setEvalPanelVisible(false)}
              className="fv-icon-btn !h-6 !w-6"
            >
              <X size={12} strokeWidth={1.9} />
            </button>
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {trajectoryEval.results.map((scenario) => {
              const passedChecks = scenario.checks.filter((c) => c.passed).length
              return (
                <div
                  key={scenario.scenarioId}
                  data-testid={`eval-scenario-${scenario.scenarioId}`}
                  data-passed={scenario.passed ? 'true' : 'false'}
                  className="flex flex-col gap-1.5 rounded-[8px] border px-3 py-2.5 text-[11.5px]"
                  style={{
                    backgroundColor: 'var(--bg-subtle)',
                    borderColor: scenario.passed
                      ? 'var(--border-hairline)'
                      : 'var(--status-danger-border)'
                  }}
                >
                  <div className="flex items-start justify-between gap-1.5">
                    <span
                      className="font-semibold leading-snug"
                      style={{ color: 'var(--ink-primary)' }}
                    >
                      {scenario.title}
                    </span>
                    <Badge tone={scenario.passed ? 'ok' : 'danger'} className="shrink-0">
                      {scenario.passed ? t('evalScenarioPass') : t('evalScenarioFail')}
                    </Badge>
                  </div>
                  <div className="flex flex-wrap items-center gap-1 text-[10.5px]">
                    <Badge tone={guardrailConsistencyMeta[scenario.guardrailConsistency].tone}>
                      {guardrailConsistencyMeta[scenario.guardrailConsistency].label}
                    </Badge>
                    <Badge tone="neutral">
                      <span className="font-mono-num">
                        {t('evalChecksProgress', {
                          passed: passedChecks,
                          total: scenario.checks.length
                        })}
                      </span>
                    </Badge>
                    {scenario.category === 'privacy' || scenario.privacyLeakCount > 0 ? (
                      <Badge tone={scenario.privacyLeakCount === 0 ? 'ok' : 'danger'}>
                        {scenario.privacyLeakCount === 0
                          ? t('evalPrivacyZeroLeaks')
                          : t('evalPrivacyLeaksCount', { count: scenario.privacyLeakCount })}
                      </Badge>
                    ) : null}
                    {scenario.retryCount > 0 || scenario.retryBudgetExceeded ? (
                      <Badge tone={scenario.retryBudgetExceeded ? 'warn' : 'neutral'}>
                        {scenario.retryBudgetExceeded
                          ? t('evalRetryExceeded', { count: scenario.retryCount })
                          : t('evalRetryWithin', { count: scenario.retryCount })}
                      </Badge>
                    ) : null}
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      ) : null}

      {/* 2. Research-First 2-Column Reader (Left 34% History | Right 66% Active Report + Multi-Lens + Cross-Asset) */}
      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-12">
        {/* Left 34%: Clean Research Report History List */}
        <section className="fv-panel flex flex-col overflow-hidden lg:col-span-4">
          <div
            className="flex items-center justify-between border-b px-4 py-3"
            style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-surface)' }}
          >
            <div className="flex items-center gap-2">
              <History size={14} strokeWidth={1.8} style={{ color: 'var(--accent)' }} />
              <span className="text-[13px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                {t('history', { total: reports.length })}
              </span>
            </div>
          </div>

          {reports.length === 0 ? (
            <div className="space-y-3 p-5 text-center text-[12px]" style={{ color: 'var(--ink-muted)' }}>
              <p className="m-0 leading-relaxed">{t('noReports')}</p>
            </div>
          ) : (
            <div className="max-h-[680px] space-y-1.5 overflow-y-auto p-2">
              {reports.map((rep) => {
                const active = selectedReport?.id === rep.id
                const lensMeta = lenses[rep.strategyLens]
                return (
                  <div
                    key={rep.id}
                    className="flex items-start justify-between gap-2 rounded-[8px] border px-3 py-2.5 transition-colors hover:bg-[var(--bg-hover)]"
                    style={{
                      backgroundColor: active ? 'var(--bg-active)' : 'transparent',
                      borderColor: active ? 'var(--accent-border)' : 'transparent'
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => setSelectedReportId(rep.id)}
                      className="min-w-0 flex-1 text-left"
                    >
                      <div className="truncate text-[13px] font-semibold leading-snug" style={{ color: 'var(--ink-primary)' }}>
                        {maskFreeText(ledgerText(rep.title), privacyBlur, t('hiddenReport'))}
                      </div>
                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px]">
                        <Badge tone="accent">{lensMeta?.name ?? rep.strategyLens}</Badge>
                        <span className="font-mono-num" style={{ color: 'var(--ink-secondary)' }}>
                          {t('signalTotal', { total: rep.signalCount })}
                        </span>
                      </div>
                      <div className="mt-1 truncate font-mono-num text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                        {formatIsoCompact(rep.createdAt)} · {providerLabels[rep.provider]} ·{' '}
                        {rep.privacyMode === 'privacy_ratio_only' ? t('ratioShort') : t('fullShort')}
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() => void handleDeleteReport(rep)}
                      className="fv-icon-btn !h-6 !w-6 shrink-0"
                      aria-label={privacyBlur ? t('deleteSelected') : t('deleteNamed', { title: ledgerText(rep.title) })}
                      title={t('deleteReport')}
                    >
                      <Trash2 size={12} strokeWidth={1.75} />
                    </button>
                  </div>
                )
              })}
            </div>
          )}
        </section>

        {/* Right 66%: Active Report Reader + Bound Multi-Lens Arbitration + Always-Mounted Cross-Asset Context */}
        <div className="space-y-4 lg:col-span-8">
          <section className="fv-panel overflow-hidden">
            {!selectedReport ? (
              <div className="p-8">
                <EmptyState
                  icon={<Compass size={20} strokeWidth={1.75} />}
                  title={t('dashboardEmpty')}
                  description={t('dashboardHint')}
                  action={
                    <button
                      type="button"
                      onClick={() => setComposerOpen(true)}
                      className="fv-btn fv-btn-primary"
                    >
                      <Plus size={14} strokeWidth={2.1} />
                      <span>{t('newResearchBtn', { defaultValue: 'New Research' })}</span>
                    </button>
                  }
                />
              </div>
            ) : (
              <div className="divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
                {/* Report Headline & Core Conclusion */}
                <div className="space-y-3 p-5" style={{ backgroundColor: 'var(--bg-surface)' }}>
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 max-w-full [overflow-wrap:anywhere]">
                      <h3
                        className="m-0 text-[16px] font-semibold tracking-[-0.015em]"
                        style={{ color: 'var(--ink-primary)' }}
                      >
                        {maskFreeText(
                          ledgerText(selectedReport.payload.title || selectedReport.title),
                          privacyBlur,
                          t('hiddenTitle')
                        )}
                      </h3>
                      <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px]">
                        <Badge tone="accent">
                          {lenses[selectedReport.strategyLens]?.name ?? selectedReport.strategyLens}
                        </Badge>
                        <Badge tone="neutral" className="max-w-full !whitespace-normal">
                          {t('regime', {
                            regime: maskFreeText(systemText(selectedReport.payload.marketRegime), privacyBlur, '••••••')
                          })}
                        </Badge>
                        <span className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                          {providerLabels[selectedReport.provider]}
                          {!privacyBlur && selectedReport.modelLabel ? ` · ${selectedReport.modelLabel}` : ''}
                        </span>
                        <span className="font-mono-num text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                          · {t('asOf', { date: selectedReport.asOfDate })}
                        </span>
                      </div>
                    </div>
                  </div>

                  <p className="m-0 text-[13.5px] leading-[1.65]" style={{ color: 'var(--ink-primary)' }}>
                    {maskFreeText(
                      ledgerText(selectedReport.payload.summary),
                      privacyBlur,
                      t('hiddenSummary')
                    )}
                  </p>
                </div>

              {/* Signals Cards with 5-Tier Action, Raw vs Adjusted Score & Guardrail Callout */}
                <div className="space-y-3 p-5">
                  <div className="flex items-center gap-1.5 text-[12.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                    <Target size={14} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
                    <span>{t('signalHeading', { total: selectedReport.payload.signals.length })}</span>
                  </div>

                {selectedReport.payload.signals.length === 0 ? (
                  <div className="text-[12px]" style={{ color: 'var(--ink-muted)' }}>
                    {t('noReportSignals')}
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {selectedReport.payload.signals.map((sig, idx) => {
                      return (
                        <article
                          key={`${selectedReport.id}-sig-${idx}`}
                          data-testid={`decision-signal-card-${selectedReport.id}-${idx}`}
                          className="space-y-2 rounded-[6px] border p-3"
                          style={{
                            backgroundColor: 'var(--bg-surface)',
                            borderColor: sig.guardrailApplied
                              ? 'var(--status-warn-border)'
                              : 'var(--border-hairline)'
                          }}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-mono-num text-[13px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                                {privacyBlur ? '••••' : sig.symbol}
                              </span>
                              <span className="text-[12.5px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                                {privacyBlur ? '••••••' : ledgerText(sig.name)}
                              </span>
                              <Badge tone={ACTION_TIER_META[sig.finalAction].tone} title={actionHint(sig)}>
                                {actionLabels[sig.finalAction]}
                              </Badge>
                              <Badge tone="neutral">
                                {t('confidence', { level: confidenceLabels[sig.confidence], days: sig.horizonDays })}
                              </Badge>
                            </div>

                            <div className="flex flex-wrap items-center gap-1.5 font-mono-num text-[12px]">
                              <span style={{ color: 'var(--ink-muted)' }}>{t('rawScore', { score: sig.rawScore })}</span>
                              {sig.guardrailApplied ? (
                                <>
                                  <span>→</span>
                                  <Badge tone="warn">{t('adjustedScore', { score: sig.adjustedScore })}</Badge>
                                </>
                              ) : (
                                <Badge tone="accent">{t('score', { score: sig.adjustedScore })}</Badge>
                              )}
                            </div>
                          </div>

                          {sig.guardrailApplied && sig.guardrailReason ? (
                            <div
                              className="flex items-start gap-1.5 rounded-[4px] border px-2.5 py-1.5 text-[11.5px]"
                              style={{
                                backgroundColor: 'var(--status-warn-soft)',
                                borderColor: 'var(--status-warn-border)',
                                color: 'var(--status-warn)'
                              }}
                            >
                              <ShieldAlert size={13} strokeWidth={1.85} className="mt-0.5 shrink-0" />
                              <span>
                                <strong>{t('guardrailReason')}</strong>{' '}
                                {maskFreeText(guardrailReason(sig, locale), privacyBlur, t('hiddenGuardrail'))}
                              </span>
                            </div>
                          ) : null}

                          <p className="m-0 text-[12px] leading-[1.5]" style={{ color: 'var(--ink-primary)' }}>
                            {maskFreeText(sig.thesis, privacyBlur, t('hiddenThesis'))}
                          </p>

                          {/* Key Price Levels (Privacy-Blur Safe) */}
                          {(sig.entryPriceScaled || sig.targetPriceScaled || sig.stopLossPriceScaled) ? (
                            <div
                              className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-[4px] px-2.5 py-1.5 font-mono-num text-[11.5px]"
                              style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--ink-secondary)' }}
                            >
                              <span>
                                {t('entryPrice')}{' '}
                                <MaskedValue
                                  value={
                                    sig.entryPriceScaled != null
                                      ? (sig.currency ? sig.currency + ' ' : '') + fromScaledPrice(sig.entryPriceScaled, 2)
                                      : '--'
                                  }
                                />
                              </span>
                              <span>
                                {t('targetPrice')}{' '}
                                <MaskedValue
                                  value={
                                    sig.targetPriceScaled != null
                                      ? (sig.currency ? sig.currency + ' ' : '') + fromScaledPrice(sig.targetPriceScaled, 2)
                                      : '--'
                                  }
                                />
                              </span>
                              <span>
                                {t('stopPrice')}{' '}
                                <MaskedValue
                                  value={
                                    sig.stopLossPriceScaled != null
                                      ? (sig.currency ? sig.currency + ' ' : '') + fromScaledPrice(sig.stopLossPriceScaled, 2)
                                      : '--'
                                  }
                                />
                              </span>
                            </div>
                          ) : null}

                          <div className="grid grid-cols-1 gap-2 text-[11.5px] sm:grid-cols-2">
                            {sig.catalysts.length > 0 ? (
                              <div>
                                <div className="font-medium" style={{ color: 'var(--status-ok)' }}>
                                  {t('catalysts')}
                                </div>
                                <ul className="mt-0.5 mb-0 list-disc pl-4" style={{ color: 'var(--ink-secondary)' }}>
                                  {privacyBlur ? (
                                    <li>{t('hiddenCatalysts', { total: sig.catalysts.length })}</li>
                                  ) : (
                                    sig.catalysts.map((c, i) => <li key={i}>{c}</li>)
                                  )}
                                </ul>
                              </div>
                            ) : null}
                            {sig.risks.length > 0 ? (
                              <div>
                                <div className="font-medium" style={{ color: 'var(--status-danger)' }}>
                                  {t('risks')}
                                </div>
                                <ul className="mt-0.5 mb-0 list-disc pl-4" style={{ color: 'var(--ink-secondary)' }}>
                                  {privacyBlur ? (
                                    <li>{t('hiddenRisks', { total: sig.risks.length })}</li>
                                  ) : (
                                    sig.risks.map((r, i) => <li key={i}>{r}</li>)
                                  )}
                                </ul>
                              </div>
                            ) : null}
                          </div>

                          {sig.invalidationCondition ? (
                            <div className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                              <strong style={{ color: 'var(--ink-secondary)' }}>{t('invalidation')}</strong>{' '}
                              {maskFreeText(sig.invalidationCondition, privacyBlur, t('hidden'))}
                            </div>
                          ) : null}
                        </article>
                      )
                    })}
                  </div>
                )}
              </div>

              {/* v1.9.0 Multi-Role Bull vs Bear Debate & 1-Click Invalidation-to-Alert Card */}
              {activeDebateData ? (
                <div data-testid="agent-debate-card" className="space-y-3 p-5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 text-[12.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                      <Scale size={14} strokeWidth={1.9} style={{ color: 'var(--accent)' }} />
                      <span>
                        {t('debate.cardTitle', {
                          defaultValue: 'Bull vs Bear Structured Debate & Invalidation Triggers'
                        })}
                      </span>
                    </div>
                    {activeDebateData.riskOfficerVeto ? (
                      <Badge tone="warn">
                        {t('debate.riskVetoBadge', { defaultValue: 'Risk Officer Guardrail' })}
                      </Badge>
                    ) : null}
                  </div>

                  <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                    <div
                      data-testid="agent-debate-bull-col"
                      className="space-y-1.5 rounded-[8px] border p-3"
                      style={{
                        backgroundColor: 'var(--bg-subtle)',
                        borderColor: 'var(--border-hairline)'
                      }}
                    >
                      <div
                        className="flex items-center gap-1.5 text-[12px] font-semibold"
                        style={{ color: 'var(--status-ok)' }}
                      >
                        <TrendingUp size={13.5} strokeWidth={1.9} />
                        <span>{t('debate.bullHeading', { defaultValue: 'Bull Case' })}</span>
                      </div>
                      <ul
                        className="m-0 list-disc space-y-1 pl-4 text-[12px] leading-snug"
                        style={{ color: 'var(--ink-secondary)' }}
                      >
                        {activeDebateData.bullCase.length === 0 ? (
                          <li>--</li>
                        ) : privacyBlur ? (
                          <li>{t('hiddenCatalysts', { total: activeDebateData.bullCase.length })}</li>
                        ) : (
                          activeDebateData.bullCase.map((item, idx) => <li key={idx}>{item}</li>)
                        )}
                      </ul>
                    </div>

                    <div
                      data-testid="agent-debate-bear-col"
                      className="space-y-1.5 rounded-[8px] border p-3"
                      style={{
                        backgroundColor: 'var(--bg-subtle)',
                        borderColor: 'var(--border-hairline)'
                      }}
                    >
                      <div
                        className="flex items-center gap-1.5 text-[12px] font-semibold"
                        style={{ color: 'var(--status-danger)' }}
                      >
                        <TrendingDown size={13.5} strokeWidth={1.9} />
                        <span>{t('debate.bearHeading', { defaultValue: 'Bear Case' })}</span>
                      </div>
                      <ul
                        className="m-0 list-disc space-y-1 pl-4 text-[12px] leading-snug"
                        style={{ color: 'var(--ink-secondary)' }}
                      >
                        {activeDebateData.bearCase.length === 0 ? (
                          <li>--</li>
                        ) : privacyBlur ? (
                          <li>{t('hiddenRisks', { total: activeDebateData.bearCase.length })}</li>
                        ) : (
                          activeDebateData.bearCase.map((item, idx) => <li key={idx}>{item}</li>)
                        )}
                      </ul>
                    </div>
                  </div>

                  {activeDebateData.riskOfficerVeto ? (
                    <div
                      className="flex items-start gap-2 rounded-[6px] border px-3 py-2 text-[12px]"
                      style={{
                        backgroundColor: 'var(--status-warn-soft)',
                        borderColor: 'var(--status-warn-border)',
                        color: 'var(--ink-primary)'
                      }}
                    >
                      <ShieldAlert
                        size={14}
                        strokeWidth={1.9}
                        className="mt-0.5 shrink-0"
                        style={{ color: 'var(--status-warn)' }}
                      />
                      <div>
                        <strong style={{ color: 'var(--status-warn)' }}>
                          {t('debate.riskVetoLabel', { defaultValue: 'Risk Officer Veto:' })}
                        </strong>{' '}
                        <span>
                          {maskFreeText(
                            activeDebateData.riskOfficerVeto,
                            privacyBlur,
                            t('hiddenGuardrail')
                          )}
                        </span>
                      </div>
                    </div>
                  ) : null}

                  {activeDebateData.synthesisConclusion ? (
                    <p
                      className="m-0 text-[12px] leading-relaxed"
                      style={{ color: 'var(--ink-secondary)' }}
                    >
                      {maskFreeText(
                        activeDebateData.synthesisConclusion,
                        privacyBlur,
                        t('hiddenSummary')
                      )}
                    </p>
                  ) : null}

                  {activeDebateData.triggers.length > 0 ? (
                    <div
                      data-testid="agent-invalidation-triggers"
                      className="space-y-2 rounded-[8px] border p-3"
                      style={{
                        backgroundColor: 'var(--bg-surface)',
                        borderColor: 'var(--border-hairline)'
                      }}
                    >
                      <div className="flex items-center gap-1.5 text-[11.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                        <Bell size={13} strokeWidth={1.9} style={{ color: 'var(--accent)' }} />
                        <span>
                          {t('debate.triggersHeading', {
                            count: activeDebateData.triggers.length,
                            defaultValue: 'Invalidation Triggers ({{count}})'
                          })}
                        </span>
                      </div>
                      <div className="space-y-1.5">
                        {activeDebateData.triggers.map((tr, idx) => {
                          const triggerKey = `${selectedReport.id}:${tr.symbol}:${tr.direction}:${tr.price ?? ''}:${idx}`
                          const isCreating = creatingAlertKey === triggerKey
                          const isCreated = Boolean(createdAlertKeys[triggerKey])
                          return (
                            <div
                              key={triggerKey}
                              className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] border px-2.5 py-2 text-[11.5px]"
                              style={{
                                backgroundColor: 'var(--bg-subtle)',
                                borderColor: 'var(--border-hairline)'
                              }}
                            >
                              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
                                <Badge tone="accent">
                                  <span className="font-mono-num">
                                    {privacyBlur ? '••••' : tr.symbol}
                                  </span>
                                </Badge>
                                <Badge tone={tr.direction === 'below' ? 'warn' : 'ok'}>
                                  {tr.direction === 'above'
                                    ? t('debate.triggerAbove', { defaultValue: 'Above' })
                                    : t('debate.triggerBelow', { defaultValue: 'Below' })}
                                  {tr.price !== null && tr.price !== undefined
                                    ? ` ${privacyBlur ? '••••••' : `${tr.currency ? `${tr.currency} ` : ''}${tr.price}`}`
                                    : ''}
                                </Badge>
                                <span
                                  className="min-w-0 flex-1 leading-snug"
                                  style={{ color: 'var(--ink-secondary)' }}
                                >
                                  {maskFreeText(tr.conditionText, privacyBlur, t('hidden'))}
                                </span>
                              </div>

                              <button
                                type="button"
                                data-testid="signal-create-alert-btn"
                                data-trigger-symbol={tr.symbol}
                                disabled={isCreating || isCreated}
                                onClick={() => void handleCreateAlertFromTrigger(tr, triggerKey)}
                                className="fv-btn !h-6 shrink-0 !px-2.5 !text-[11px]"
                              >
                                {isCreating ? (
                                  <RefreshCw size={11} strokeWidth={2} className="fv-spin" />
                                ) : isCreated ? (
                                  <Check size={11.5} strokeWidth={2.1} style={{ color: 'var(--status-ok)' }} />
                                ) : (
                                  <Bell size={11} strokeWidth={1.9} style={{ color: 'var(--accent)' }} />
                                )}
                                <span>
                                  {isCreated
                                    ? t('debate.alertCreatedBtn', { defaultValue: 'Alert Active' })
                                    : t('debate.convertToAlertBtn', {
                                        defaultValue: 'Convert to Local Alert'
                                      })}
                                </span>
                              </button>
                            </div>
                          )
                        })}
                      </div>
                    </div>
                  ) : null}
                </div>
              ) : null}

              {/* Data Perspective, Battle Plan & Risk Warnings */}
              <div className="grid grid-cols-1 gap-5 p-5 sm:grid-cols-3">
                <div className="space-y-1.5">
                  <div className="text-[12px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                    {t('diagnosis')}
                  </div>
                  <ul className="m-0 list-disc space-y-1 pl-4 text-[12px]" style={{ color: 'var(--ink-secondary)' }}>
                    {privacyBlur ? (
                      <li>{t('hiddenDiagnosis', { total: selectedReport.payload.portfolioDiagnosis.length })}</li>
                    ) : (
                      selectedReport.payload.portfolioDiagnosis.map((line, i) => <li key={i}>{ledgerText(line)}</li>)
                    )}
                  </ul>
                </div>

                <div className="space-y-1.5">
                  <div className="text-[12px] font-semibold" style={{ color: 'var(--accent)' }}>
                    {t('actionPlan')}
                  </div>
                  <ul className="m-0 list-disc space-y-1 pl-4 text-[12px]" style={{ color: 'var(--ink-secondary)' }}>
                    {privacyBlur ? (
                      <li>{t('hiddenPlan', { total: selectedReport.payload.actionPlan.length })}</li>
                    ) : (
                      selectedReport.payload.actionPlan.map((line, i) => <li key={i}>{ledgerText(line)}</li>)
                    )}
                  </ul>
                </div>

                <div className="space-y-1.5">
                  <div className="text-[12px] font-semibold" style={{ color: 'var(--status-danger)' }}>
                    {t('portfolioRisks')}
                  </div>
                  <ul className="m-0 list-disc space-y-1 pl-4 text-[12px]" style={{ color: 'var(--ink-secondary)' }}>
                    {privacyBlur ? (
                      <li>{t('hiddenWarnings', { total: selectedReport.payload.riskWarnings.length })}</li>
                    ) : (
                      selectedReport.payload.riskWarnings.map((line, i) => <li key={i}>{ledgerText(line)}</li>)
                    )}
                  </ul>
                </div>
              </div>

              {/* Non-dismissible Mandatory Disclaimer (deduplicated against standard non-advice clause) */}
              {(() => {
                const standardDisclaimer = t('reportDisclaimer').trim()
                const customDisclaimer =
                  !privacyBlur && selectedReport.payload.disclaimer
                    ? ledgerText(selectedReport.payload.disclaimer).trim()
                    : ''
                const stripEndPunct = (value: string) => value.replace(/[\u3002.!\uff01]+$/u, '')
                const standardLower = standardDisclaimer.toLowerCase()
                const customLower = customDisclaimer.toLowerCase()
                const standardClauses = standardLower
                  .split(/[\uff0c,\u3002.\uff1b;]+/u)
                  .map((part) => part.trim())
                  .filter((part) => part.length >= 4)
                const customCoversStandard =
                  Boolean(customDisclaimer) &&
                  (customLower.includes(stripEndPunct(standardLower)) ||
                    customLower.includes('investment advice') ||
                    standardClauses.some((clause) => customLower.includes(clause)))
                const standardCoversCustom =
                  Boolean(customDisclaimer) &&
                  standardLower.includes(stripEndPunct(customLower))
                const resolvedDisclaimer = !customDisclaimer
                  ? standardDisclaimer
                  : customCoversStandard
                    ? customDisclaimer
                    : standardCoversCustom
                      ? standardDisclaimer
                      : `${customDisclaimer} ${standardDisclaimer}`

                return (
                  <div
                    role="note"
                    className="flex items-center gap-2 px-5 py-3 text-[11.5px]"
                    style={{
                      backgroundColor: 'var(--bg-subtle)',
                      color: 'var(--ink-secondary)'
                    }}
                  >
                    <AlertTriangle
                      size={13.5}
                      strokeWidth={1.85}
                      className="shrink-0"
                      style={{ color: 'var(--status-warn)' }}
                    />
                    <span>{resolvedDisclaimer}</span>
                  </div>
                )
              })()}
            </div>
          )}
          </section>

          {boundMultiLensSynthesis ? (
            <MultiLensSynthesisCard
              synthesis={boundMultiLensSynthesis}
              locale={locale}
              privacyBlur={privacyBlur}
            />
          ) : null}

          {/* v1.9.0 Collapsible Symbol Thesis Drift Timeline Strip */}
          <section
            data-testid="agent-thesis-drift-panel"
            aria-label={
              isSimpleMode
                ? t('thesisDrift.simpleTitle', { defaultValue: 'Historical Stance Changes' })
                : t('thesisDrift.title', { defaultValue: 'Symbol Thesis Drift Timeline' })
            }
            className="fv-panel overflow-hidden"
          >
            <div
              className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5"
              style={{
                borderBottom: thesisDriftOpen ? '1px solid var(--border-hairline)' : 'none',
                backgroundColor: 'var(--bg-surface)'
              }}
            >
              <button
                type="button"
                data-testid="agent-thesis-drift-toggle"
                aria-expanded={thesisDriftOpen}
                onClick={() => setThesisDriftOpen((v) => !v)}
                className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-[12.5px] font-semibold"
                style={{ color: 'var(--ink-primary)' }}
              >
                {thesisDriftOpen ? (
                  <ChevronDown size={14} strokeWidth={1.9} style={{ color: 'var(--ink-muted)' }} />
                ) : (
                  <ChevronRight size={14} strokeWidth={1.9} style={{ color: 'var(--ink-muted)' }} />
                )}
                <History size={13.5} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
                <span>
                  {isSimpleMode
                    ? t('thesisDrift.simpleTitle', { defaultValue: 'Historical Stance Changes' })
                    : t('thesisDrift.title', { defaultValue: 'Thesis Drift Timeline' })}
                </span>
                {thesisDriftSymbol ? (
                  <Badge tone="accent">
                    <span className="font-mono-num">
                      {privacyBlur ? '••••' : thesisDriftSymbol}
                    </span>
                  </Badge>
                ) : null}
                {thesisDriftData && thesisDriftData.totalReports > 0 ? (
                  <>
                    <Badge tone="neutral">
                      {t('thesisDrift.reportsCount', {
                        count: thesisDriftData.totalReports,
                        defaultValue: '{{count}} reports'
                      })}
                    </Badge>
                    {thesisDriftData.netScoreChange !== null ? (
                      <Badge
                        tone={
                          thesisDriftData.netScoreChange > 0
                            ? 'ok'
                            : thesisDriftData.netScoreChange < 0
                              ? 'danger'
                              : 'neutral'
                        }
                      >
                        <span className="font-mono-num">
                          {thesisDriftData.netScoreChange > 0 ? '+' : ''}
                          {thesisDriftData.netScoreChange}
                        </span>
                      </Badge>
                    ) : null}
                  </>
                ) : null}
              </button>

              <div className="flex items-center gap-1.5">
                {availableSymbols.length > 0 && !privacyBlur ? (
                  <select
                    aria-label={t('thesisDrift.symbolSelectAria', {
                      defaultValue: 'Select symbol for Thesis Drift'
                    })}
                    data-testid="agent-thesis-drift-symbol-select"
                    value={thesisDriftSymbol}
                    onChange={(e) => {
                      setDriftSymbolOverride(e.target.value)
                      setThesisDriftOpen(true)
                    }}
                    className="fv-select !h-6 !py-0 font-mono-num !text-[11px]"
                  >
                    {availableSymbols.map(([sym]) => (
                      <option key={sym} value={sym}>
                        {sym}
                      </option>
                    ))}
                  </select>
                ) : null}
                {thesisDriftOpen && thesisDriftSymbol ? (
                  <button
                    type="button"
                    disabled={loadingThesisDrift}
                    onClick={() => void fetchThesisDrift(thesisDriftSymbol)}
                    aria-label={t('thesisDrift.refreshAria', { defaultValue: 'Refresh Thesis Drift' })}
                    className="fv-icon-btn !h-6 !w-6"
                  >
                    <RefreshCw
                      size={11.5}
                      strokeWidth={1.85}
                      className={loadingThesisDrift ? 'fv-spin' : ''}
                    />
                  </button>
                ) : null}
              </div>
            </div>

            {thesisDriftOpen ? (
              <div className="space-y-3 p-4">
                {loadingThesisDrift ? (
                  <div className="text-[12px]" style={{ color: 'var(--ink-muted)' }}>
                    {t('thesisDrift.loading', { defaultValue: 'Loading historical stance drift…' })}
                  </div>
                ) : !thesisDriftData || thesisDriftData.points.length === 0 ? (
                  <div
                    data-testid="agent-thesis-drift-empty"
                    className="text-[12px]"
                    style={{ color: 'var(--ink-muted)' }}
                  >
                    {t('thesisDrift.empty', {
                      defaultValue:
                        'Run 2 or more research reports for this symbol to track stance & score evolution over time.'
                    })}
                  </div>
                ) : (
                  <>
                    {/* Summary & Realized Accuracy Pills */}
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                      <Badge tone="neutral">
                        {t('thesisDrift.flipsCount', {
                          count: thesisDriftData.stanceFlipCount,
                          defaultValue: 'Stance shifts: {{count}}'
                        })}
                      </Badge>
                      {(['3d', '7d', '30d'] as const).map((h) => {
                        const bucket = thesisDriftData.realizedAccuracy[h]
                        if (!bucket || bucket.evaluatedCount === 0) return null
                        return (
                          <Badge key={h} tone="ok">
                            <span className="font-mono-num">
                              {h}: {bucket.hitRatePct !== null ? `${bucket.hitRatePct.toFixed(0)}%` : '--'}
                              {bucket.avgReturnBps !== null
                                ? ` (${formatBpsNullable(locale, bucket.avgReturnBps, true)})`
                                : ''}
                            </span>
                          </Badge>
                        )
                      })}
                    </div>

                    {/* Chronological Drift Nodes */}
                    <div className="space-y-2">
                      {thesisDriftData.points.map((pt) => (
                        <div
                          key={`${pt.reportId}-${pt.signalId ?? pt.asOfDate}`}
                          data-testid={`thesis-drift-point-${pt.reportId}`}
                          className="flex flex-col gap-1.5 rounded-[8px] border p-2.5 text-[11.5px]"
                          style={{
                            backgroundColor: 'var(--bg-subtle)',
                            borderColor: pt.actionChangedVsPrior
                              ? 'var(--accent-border)'
                              : 'var(--border-hairline)'
                          }}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-mono-num font-semibold" style={{ color: 'var(--ink-primary)' }}>
                                {pt.asOfDate}
                              </span>
                              <Badge tone={ACTION_TIER_META[pt.action].tone}>
                                {actionLabels[pt.action]}
                              </Badge>
                              <Badge tone="neutral">
                                <span className="font-mono-num">
                                  {t('score', { score: pt.adjustedScore })}
                                </span>
                              </Badge>
                              {pt.scoreDeltaVsPrior !== null && pt.scoreDeltaVsPrior !== 0 ? (
                                <Badge tone={pt.scoreDeltaVsPrior > 0 ? 'ok' : 'danger'}>
                                  <span className="font-mono-num">
                                    {pt.scoreDeltaVsPrior > 0 ? '+' : ''}
                                    {pt.scoreDeltaVsPrior}
                                  </span>
                                </Badge>
                              ) : null}
                              {pt.actionChangedVsPrior ? (
                                <Badge tone="accent">
                                  {t('thesisDrift.stanceShiftBadge', {
                                    defaultValue: 'Stance Shift'
                                  })}
                                </Badge>
                              ) : null}
                            </div>

                            <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                              {lenses[pt.strategyLens]?.name ?? pt.strategyLens} ·{' '}
                              {providerLabels[pt.provider]}
                            </span>
                          </div>

                          <p className="m-0 leading-snug" style={{ color: 'var(--ink-secondary)' }}>
                            {maskFreeText(pt.thesis, privacyBlur, t('hiddenThesis'))}
                          </p>
                        </div>
                      ))}
                    </div>
                  </>
                )}
              </div>
            ) : null}
          </section>

          <CrossAssetContextCard
            context={crossAssetContext}
            loading={loadingCrossAssetContext}
            locale={locale}
            privacyBlur={privacyBlur}
            initialNewsflashOpen={initialNewsflashOpen}
            titleOverride={
              isSimpleMode
                ? t('crossAssetSimpleTitle', { defaultValue: 'Global Macro Environment' })
                : undefined
            }
            onRefresh={() => {
              void loadCrossAssetContext({ includeNewsflash: true })
            }}
          />
        </div>
      </div>

      {/* 3. Signal Lifecycle & 3/7/30d Outcome Review Panel */}
      <section
        aria-label={
          isSimpleMode
            ? t('outcomesSimple', { defaultValue: 'Signal Accuracy Review' })
            : t('outcomePanel')
        }
        className="fv-panel overflow-hidden"
      >
        <div
          className="flex flex-wrap items-center justify-between gap-2 border-b px-5 py-3"
          style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-surface)' }}
        >
          <div className="flex flex-wrap items-center gap-2">
            <TrendingUp size={14.5} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
            <h3 className="m-0 text-[13.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
              {isSimpleMode
                ? t('outcomesSimple', { defaultValue: 'Signal Accuracy Review' })
                : t('outcomes')}
            </h3>
            {stats ? (
              <Badge tone="neutral">
                {t('signalSummary', { total: stats.totalSignals, active: stats.activeCount })}
              </Badge>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label={t('filterStatus')}
              value={signalStatusFilter}
              onChange={(e) => setSignalStatusFilter(e.target.value as 'all' | DecisionSignalStatus)}
              className="fv-select !h-7 !text-[12px]"
            >
              <option value="all">{t('allStatuses', { total: signals.length })}</option>
              <option value="active">{t('signalActive')}</option>
              <option value="closed">{t('signalClosed')}</option>
              <option value="invalidated">{t('signalInvalidated')}</option>
              <option value="expired">{t('signalExpired')}</option>
              <option value="archived">{t('signalArchived')}</option>
            </select>

            <button
              type="button"
              disabled={evaluatingOutcomes}
              onClick={() => void handleEvaluateOutcomes()}
              className="fv-btn !h-7 !text-[12px]"
            >
              <RefreshCw size={12} className={evaluatingOutcomes ? 'fv-spin' : ''} />
              <span>{evaluatingOutcomes ? t('evaluating') : t('refreshOutcomes')}</span>
            </button>
          </div>
        </div>

        {/* Hit-Rate Breakdown Strip by Horizon / Action / Strategy Lens */}
        {stats ? (
          <div className="border-b px-5 py-3.5" style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-subtle)' }}>
            <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
              <span className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                {t('results')}
              </span>
              <div className="fv-segmented">
                {(
                  [
                    { id: 'horizon', label: t('byHorizon') },
                    { id: 'action', label: t('byAction') },
                    { id: 'lens', label: t('byLens') }
                  ] as const
                ).map((mode) => (
                  <button
                    key={mode.id}
                    type="button"
                    data-active={statsView === mode.id ? 'true' : 'false'}
                    aria-pressed={statsView === mode.id}
                    onClick={() => setStatsView(mode.id)}
                    className="fv-segmented-btn !text-[11px]"
                  >
                    {mode.label}
                  </button>
                ))}
              </div>
            </div>

            <div
              className={
                statsView === 'horizon'
                  ? 'grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4'
                  : 'grid grid-cols-1 gap-2 sm:grid-cols-3 lg:grid-cols-5'
              }
            >
              {(statsView === 'horizon'
                ? SIGNAL_OUTCOME_HORIZONS.map((h) => ({
                    key: h,
                    label: h === '60d' ? t('agent:horizon60d') : t('horizon', { period: h }),
                    bucket: stats.byHorizon[h] ?? emptyStatsBucket(h)
                  }))
                : statsView === 'action'
                  ? DECISION_SIGNAL_ACTIONS.map((a) => ({
                      key: a,
                      label: actionLabels[a],
                      bucket: stats.byAction[a] ?? emptyStatsBucket(a)
                    }))
                  : STRATEGY_LENS_IDS.map((l) => ({
                      key: l,
                      label: lenses[l].name,
                      bucket: stats.byStrategyLens[l] ?? emptyStatsBucket(l)
                    }))
              ).map(({ key, label, bucket }) => {
                const hasExcess =
                  bucket.avgExcessReturnBps !== undefined && bucket.avgExcessReturnBps !== null
                const hasExcursion =
                  (bucket.avgMfeBps !== undefined && bucket.avgMfeBps !== null) ||
                  (bucket.avgMaeBps !== undefined && bucket.avgMaeBps !== null)
                return (
                  <div
                    key={key}
                    data-stats-bucket={key}
                    className="rounded-[5px] border px-3 py-2 text-[11.5px]"
                    style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-hairline)' }}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-1">
                      <span className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                        {label}
                      </span>
                      <span className="font-mono-num" style={{ color: 'var(--ink-muted)' }}>
                        {t('reviewed', { evaluated: bucket.evaluatedCount, total: bucket.totalSignals })}
                      </span>
                    </div>
                    <div className="mt-1 flex flex-wrap items-center justify-between gap-x-2 font-mono-num">
                      <span style={{ color: 'var(--ink-secondary)' }}>
                        {t('hitRate')} <strong>{formatBpsNullable(locale, bucket.hitRateBps)}</strong>
                      </span>
                      <span style={{ color: 'var(--ink-muted)' }}>
                        {t('average', { value: formatBpsNullable(locale, bucket.avgReturnBps, true) })}
                      </span>
                    </div>
                    {bucket.sampleSufficient === false || hasExcess || hasExcursion ? (
                      <div
                        className="mt-1.5 flex flex-wrap items-center gap-1.5 border-t pt-1.5 font-mono-num text-[10.5px]"
                        style={{ borderColor: 'var(--border-hairline)' }}
                      >
                        {bucket.sampleSufficient === false ? (
                          <Badge tone="warn">
                            {t('agent:sampleLowWarning', { count: bucket.evaluatedCount })}
                          </Badge>
                        ) : null}
                        {hasExcess ? (
                          <Badge
                            tone={
                              (bucket.avgExcessReturnBps ?? 0) > 0
                                ? 'pnl-up'
                                : (bucket.avgExcessReturnBps ?? 0) < 0
                                  ? 'pnl-down'
                                  : 'neutral'
                            }
                          >
                            {t('agent:excessReturnLabel')}{' '}
                            {formatBpsNullable(locale, bucket.avgExcessReturnBps ?? null, true)}
                          </Badge>
                        ) : null}
                        {hasExcursion ? (
                          <Badge tone="neutral">
                            {t('agent:mfeMaeLabel')}{' '}
                            {formatBpsNullable(locale, bucket.avgMfeBps ?? null, true)} /{' '}
                            {formatBpsNullable(locale, bucket.avgMaeBps ?? null, true)}
                          </Badge>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                )
              })}
            </div>
          </div>
        ) : null}

        {/* Signals Table */}
        {filteredSignals.length === 0 ? (
          <div className="px-4 py-6 text-center text-[12px]" style={{ color: 'var(--ink-muted)' }}>
            {t('noSignals')}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-[12px]">
              <thead>
                <tr
                  className="border-b text-[11.5px] font-medium"
                  style={{
                    backgroundColor: 'var(--bg-subtle)',
                    borderColor: 'var(--border-hairline)',
                    color: 'var(--ink-muted)'
                  }}
                >
                  <th className="px-4 py-2">{t('symbolLens')}</th>
                  <th className="px-3 py-2">{t('actionScore')}</th>
                  <th className="px-3 py-2">{t('status')}</th>
                  <th className="px-3 py-2">{t('outcome3')}</th>
                  <th className="px-3 py-2">{t('outcome7')}</th>
                  <th className="px-3 py-2">{t('outcome30')}</th>
                  <th className="px-3 py-2">{t('agent:horizon60d')}</th>
                  <th className="px-4 py-2 text-right">{t('actions')}</th>
                </tr>
              </thead>
              <tbody className="divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
                {filteredSignals.map((sig) => {
                  const statusMeta = signalStatusMeta[sig.status]
                  return (
                    <tr
                      key={sig.id}
                      data-testid={`decision-signal-row-${sig.id}`}
                      className="fv-table-row"
                    >
                      <td className="px-4 py-2">
                        <div className="flex items-center gap-1.5">
                          <span className="font-mono-num font-semibold" style={{ color: 'var(--ink-primary)' }}>
                            {privacyBlur ? '••••' : sig.symbol}
                          </span>
                          <span style={{ color: 'var(--ink-secondary)' }}>
                            {privacyBlur ? '••••••' : ledgerText(sig.name)}
                          </span>
                        </div>
                        <div className="mt-0.5 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                          {lenses[sig.strategyLens]?.name ?? sig.strategyLens} · {sig.entryDate}
                        </div>
                      </td>

                      <td className="px-3 py-2 whitespace-nowrap">
                        <div className="flex items-center gap-1.5">
                          <Badge tone={ACTION_TIER_META[sig.finalAction].tone} title={actionHint(sig)}>
                            {actionLabels[sig.finalAction]}
                          </Badge>
                          <span className="font-mono-num">{sig.adjustedScore}</span>
                          {sig.guardrailApplied ? <Badge tone="warn">{t('adjusted')}</Badge> : null}
                        </div>
                      </td>

                      <td className="px-3 py-2 whitespace-nowrap">
                        <Badge tone={statusMeta.tone}>{statusMeta.label}</Badge>
                      </td>

                      {SIGNAL_OUTCOME_HORIZONS.map((h) => {
                        const evalItem = sig.outcomes?.[h]
                        const vMeta = verdictMeta[evalItem?.verdict ?? 'pending']
                        return (
                          <td key={h} className="px-3 py-2 font-mono-num whitespace-nowrap">
                            <div className="flex items-center gap-1">
                              <Badge tone={vMeta.tone}>{vMeta.label}</Badge>
                              <span>{formatBpsNullable(locale, evalItem?.returnBps ?? null, true)}</span>
                            </div>
                          </td>
                        )
                      })}

                      <td className="px-4 py-2 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          {sig.status !== 'active' && canTransitionSignalStatus(sig.status, 'active') ? (
                            <button
                              type="button"
                              onClick={() => void handleUpdateSignalStatus(sig, 'active')}
                              className="fv-btn !h-6 !px-2 !text-[11px]"
                            >
                              {t('activate')}
                            </button>
                          ) : null}
                          {sig.status !== 'closed' && canTransitionSignalStatus(sig.status, 'closed') ? (
                            <button
                              type="button"
                              onClick={() => void handleUpdateSignalStatus(sig, 'closed')}
                              className="fv-btn !h-6 !px-2 !text-[11px]"
                            >
                              {t('close')}
                            </button>
                          ) : null}
                          {sig.status !== 'archived' && canTransitionSignalStatus(sig.status, 'archived') ? (
                            <button
                              type="button"
                              onClick={() => void handleUpdateSignalStatus(sig, 'archived')}
                              className="fv-btn fv-btn-ghost !h-6 !px-2 !text-[11px]"
                            >
                              {t('archive')}
                            </button>
                          ) : null}
                          {!(sig.status !== 'active' && canTransitionSignalStatus(sig.status, 'active')) &&
                          !(sig.status !== 'closed' && canTransitionSignalStatus(sig.status, 'closed')) &&
                          !(sig.status !== 'archived' && canTransitionSignalStatus(sig.status, 'archived')) ? (
                            <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                              —
                            </span>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* 4. Strategy Credibility Bayesian Calibration & Active Signal Reassessment */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* 4a. Strategy Credibility & Bayesian Suggested Weights */}
        <section
          aria-label={t('calibrationTitle')}
          data-testid="strategy-calibration-panel"
          className="fv-panel overflow-hidden lg:col-span-7"
        >
          <div
            className="flex flex-wrap items-center justify-between gap-2 border-b px-5 py-3"
            style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-surface)' }}
          >
            <div className="flex items-center gap-2">
              <SlidersHorizontal size={14} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
              <h3 className="m-0 text-[13.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                {t('calibrationTitle')}
              </h3>
            </div>
            <button
              type="button"
              data-testid="refresh-calibration-btn"
              disabled={loadingStrategies}
              aria-label={t('calibrationTitle')}
              onClick={() => void loadStrategyCalibration()}
              className="fv-icon-btn !h-6 !w-6"
            >
              <RefreshCw size={12} strokeWidth={1.85} className={loadingStrategies ? 'fv-spin' : ''} />
            </button>
          </div>

          <div
            className="border-b px-4 py-2 text-[11.5px] leading-relaxed"
            style={{
              borderColor: 'var(--border-hairline)',
              backgroundColor: 'var(--bg-subtle)',
              color: 'var(--ink-secondary)'
            }}
          >
            {t('calibrationHint')}
          </div>

          {!strategyCalibration || strategyCalibration.credibility.buckets.length === 0 ? (
            <div
              data-testid="strategy-calibration-empty"
              className="px-4 py-5 text-center text-[12px]"
              style={{ color: 'var(--ink-muted)' }}
            >
              {t('calibrationInsufficient')}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-[12px]">
                <thead>
                  <tr
                    className="border-b text-[11px] font-medium"
                    style={{
                      backgroundColor: 'var(--bg-subtle)',
                      borderColor: 'var(--border-hairline)',
                      color: 'var(--ink-muted)'
                    }}
                  >
                    <th className="px-4 py-2">{t('byLens')}</th>
                    <th className="px-3 py-2">{t('status')}</th>
                    <th className="px-3 py-2 text-right">{t('calibrationSmoothedHit')}</th>
                    <th className="px-4 py-2 text-right">{t('calibrationWeight')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
                  {strategyCalibration.credibility.buckets.map((bucket) => {
                    const effectiveWeight = bucket.isSampleSufficient
                      ? bucket.suggestedWeight
                      : 1.0
                    return (
                      <tr
                        key={bucket.strategyLens}
                        data-testid={`calibration-bucket-${bucket.strategyLens}`}
                        data-sample-sufficient={bucket.isSampleSufficient ? 'true' : 'false'}
                      >
                        <td className="px-4 py-2.5 align-top">
                          <div className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                            {lenses[bucket.strategyLens]?.name ?? bucket.strategyLens}
                          </div>
                          {bucket.rationale ? (
                            <div
                              className="mt-0.5 text-[11px] leading-snug"
                              style={{ color: 'var(--ink-muted)' }}
                            >
                              <MaskedValue value={bucket.rationale} />
                            </div>
                          ) : null}
                        </td>
                        <td className="px-3 py-2.5 align-top whitespace-nowrap">
                          <div className="flex flex-col items-start gap-1">
                            <span
                              className="font-mono-num text-[11.5px]"
                              style={{ color: 'var(--ink-secondary)' }}
                            >
                              {t('reviewed', {
                                evaluated: bucket.evaluatedSamples,
                                total: bucket.totalSamples
                              })}
                            </span>
                            {!bucket.isSampleSufficient ? (
                              <Badge tone="neutral">{t('calibrationInsufficient')}</Badge>
                            ) : null}
                          </div>
                        </td>
                        <td className="px-3 py-2.5 text-right align-top font-mono-num whitespace-nowrap">
                          <div className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                            {formatPercent(locale, bucket.smoothedHitRatePct / 100)}
                          </div>
                          {bucket.avgExcessReturnBps !== null ? (
                            <div
                              className="mt-0.5 text-[10.5px]"
                              style={{ color: 'var(--ink-muted)' }}
                            >
                              {formatBpsNullable(locale, bucket.avgExcessReturnBps, true)}
                            </div>
                          ) : null}
                        </td>
                        <td className="px-4 py-2.5 text-right align-top font-mono-num whitespace-nowrap">
                          <Badge tone={calibrationWeightTone(bucket)}>
                            {effectiveWeight.toFixed(2)}x
                          </Badge>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* 4b. Active Signal Reassessment */}
        <section
          aria-label={t('reassessmentTitle')}
          data-testid="signal-reassessment-panel"
          className="fv-panel overflow-hidden lg:col-span-5"
        >
          <div
            className="flex flex-wrap items-center justify-between gap-2 border-b px-5 py-3"
            style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-surface)' }}
          >
            <div className="flex items-center gap-2">
              <Activity size={14} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
              <h3 className="m-0 text-[13.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                {t('reassessmentTitle')}
              </h3>
            </div>
            <Badge tone="neutral">{strategyCalibration?.reassessments.length ?? 0}</Badge>
          </div>

          {!strategyCalibration || strategyCalibration.reassessments.length === 0 ? (
            <div
              data-testid="signal-reassessment-empty"
              className="px-4 py-6 text-center text-[12px]"
              style={{ color: 'var(--ink-muted)' }}
            >
              {t('reassessmentEmpty')}
            </div>
          ) : (
            <div
              className="max-h-[340px] divide-y overflow-y-auto"
              style={{ borderColor: 'var(--border-hairline)' }}
            >
              {strategyCalibration.reassessments.map((item) => {
                const statusInfo = reassessmentStatusMeta[item.recommendedStatus]
                return (
                  <div
                    key={item.signalId}
                    data-testid={`signal-reassessment-row-${item.signalId}`}
                    data-recommended-status={item.recommendedStatus}
                    className="flex flex-col gap-1.5 px-4 py-2.5 text-[12px]"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className="font-mono-num font-semibold"
                          style={{ color: 'var(--ink-primary)' }}
                        >
                          {privacyBlur ? '••••' : item.symbol}
                        </span>
                        <Badge tone="neutral">{item.market}</Badge>
                        <Badge tone={ACTION_TIER_META[item.previousAction].tone}>
                          {actionLabels[item.previousAction]}
                        </Badge>
                      </div>
                      <span data-testid={`reassessment-status-badge-${item.signalId}`}>
                        <Badge tone={statusInfo.tone}>{statusInfo.label}</Badge>
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 font-mono-num text-[11px]">
                      {item.currentPrice !== null ? (
                        <span style={{ color: 'var(--ink-secondary)' }}>
                          <MaskedValue
                            value={formatNumber(locale, item.currentPrice, {
                              minimumFractionDigits: 2,
                              maximumFractionDigits: 4
                            })}
                          />
                        </span>
                      ) : (
                        <span style={{ color: 'var(--ink-muted)' }}>--</span>
                      )}
                      <span style={{ color: 'var(--ink-muted)' }}>
                        {formatIsoCompact(item.evaluatedAt)}
                      </span>
                    </div>

                    {item.reasons.length > 0 ? (
                      <ul
                        className="m-0 list-disc space-y-0.5 pl-4 text-[11.5px] leading-snug"
                        style={{ color: 'var(--ink-secondary)' }}
                      >
                        {item.reasons.map((reason, rIdx) => (
                          <li key={rIdx}>
                            <MaskedValue value={reason} />
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </div>
                )
              })}
            </div>
          )}
        </section>
      </div>

      {/* Bottom Privacy Assurance Footnote */}
      <div
        className="flex items-center gap-2 text-[11.5px]"
        style={{ color: 'var(--ink-muted)' }}
      >
        <ShieldCheck size={13.5} strokeWidth={1.8} style={{ color: 'var(--status-ok)' }} />
        <span>
          {t('readOnly')}
        </span>
      </div>
    </div>
  )
}
