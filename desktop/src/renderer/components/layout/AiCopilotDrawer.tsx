import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type ReactNode
} from 'react'
import { useTranslation } from 'react-i18next'
import {
  AlertTriangle,
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  Compass,
  Cpu,
  FileSpreadsheet,
  FileText,
  Globe,
  HeartPulse,
  ImagePlus,
  MessageSquare,
  Plus,
  RefreshCw,
  Send,
  Settings,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Square,
  Trash2,
  TrendingUp,
  Wallet,
  Wrench,
  X
} from 'lucide-react'
import type {
  AgentProviderId,
  BindableAgentProviderId,
  CurrencyCode,
  ExecuteNlDraftActionsResult,
  ImportPresetId,
  Market,
  OcrCandidateRow,
  OllamaModelInfo,
  ParsedNlActionDraft
} from '@shared/types/domain'
import { FX_SCALE, convertMinorCurrency } from '@shared/engine/money'
import { formatMoney, useLedgerText } from '../../i18n'
import { useAppStore, type NavViewId } from '../../stores/useAppStore'
import { Badge } from '../common/Badge'
import { MaskedValue } from '../common/MaskedValue'
import { NlActionDraftCards } from '../v19/NlActionDraftCards'
import {
  AgentBeginnerWorkbenchPanel,
  type StewardWorkflowTabId
} from '../agent/AgentBeginnerWorkbenchPanel'
import {
  looksLikeDelimitedCsvText,
  parsePastedCsvToNlDrafts
} from '../v195/copilotCsvPaste'

interface FocusTargetOption {
  key: string
  symbol: string
  market: Market
  assetId: string | null
  label: string
}

const PORTFOLIO_TARGET_KEY = '__PORTFOLIO__'
const MAX_PASTE_IMAGE_BYTES = 10 * 1024 * 1024
const ALLOWED_IMAGE_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp'])
const REVERSIBLE_NL_ACTION_KINDS = new Set<ParsedNlActionDraft['kind']>([
  'record_trade',
  'cash_deposit',
  'cash_withdrawal',
  'holding_opening'
])

interface PastedScreenshotAttachment {
  name: string
  mimeType: string
  dataUrl: string
  width: number | null
  height: number | null
  sizeBytes: number
  filePath?: string
}

interface OcrGuideNoticeState {
  reason: 'unavailable' | 'empty' | 'error' | 'too_large'
  detail?: string
}

function parseOcrNumeric(raw: string | null | undefined): number | null {
  if (!raw) return null
  const cleaned = raw.replace(/[^0-9.\-]/g, '')
  if (!cleaned) return null
  const num = Number(cleaned)
  return Number.isFinite(num) && num > 0 ? num : null
}

function inferMarketFromOcrCandidate(candidate: OcrCandidateRow): Market | null {
  const sym = (candidate.symbol ?? '').trim().toUpperCase()
  if (/^\d{6}(\.(SH|SZ|BJ))?$/.test(sym)) return 'CN_A'
  if (/^\d{4,5}(\.HK)?$/.test(sym)) return 'HK'
  if (/^[A-Z]{1,5}(\.[A-Z])?$/.test(sym)) return 'US'
  if (candidate.currencyGuess === 'HKD') return 'HK'
  if (candidate.currencyGuess === 'USD') return 'US'
  if (candidate.currencyGuess === 'CNY') return 'CN_A'
  return null
}

function ocrCandidatesToNlDrafts(
  candidates: OcrCandidateRow[],
  todayIso: string
): ParsedNlActionDraft[] {
  const drafts: ParsedNlActionDraft[] = []
  for (let idx = 0; idx < candidates.length; idx += 1) {
    const row = candidates[idx]
    const qty = parseOcrNumeric(row.quantityText)
    let unitPrice = parseOcrNumeric(row.priceText)
    let amount = parseOcrNumeric(row.amountText)
    if (amount === null && qty !== null && unitPrice !== null) {
      amount = Number((qty * unitPrice).toFixed(2))
    } else if (unitPrice === null && qty !== null && amount !== null && qty > 0) {
      unitPrice = Number((amount / qty).toFixed(4))
    }

    const symbol = row.symbol?.trim().toUpperCase() || null
    const assetName = row.name?.trim() || null
    const eventGuess = row.eventTypeGuess

    if (eventGuess === 'DEPOSIT' || eventGuess === 'WITHDRAW') {
      if (amount === null) continue
      drafts.push({
        id: `ocr-draft-${idx + 1}-${Date.now()}`,
        kind: eventGuess === 'DEPOSIT' ? 'cash_deposit' : 'cash_withdrawal',
        sourceText: row.rawLine,
        confidence: row.confidence,
        eventDate: todayIso,
        amount,
        currency: row.currencyGuess,
        warnings: []
      })
      continue
    }

    if (!symbol && !assetName) continue
    if (qty === null && amount === null) continue

    const isTrade = eventGuess === 'BUY' || eventGuess === 'SELL'
    drafts.push({
      id: `ocr-draft-${idx + 1}-${Date.now()}`,
      kind: isTrade ? 'record_trade' : 'holding_opening',
      sourceText: row.rawLine,
      confidence: row.confidence,
      eventDate: todayIso,
      ...(isTrade ? { side: eventGuess } : {}),
      symbol: symbol ?? assetName?.slice(0, 12) ?? null,
      assetName,
      market: inferMarketFromOcrCandidate(row),
      quantity: qty,
      unitPrice,
      amount,
      currency: row.currencyGuess,
      warnings: []
    })
  }
  return drafts
}

function readBlobAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result)
      else reject(new Error('Failed to read image data URL'))
    }
    reader.onerror = () => reject(reader.error ?? new Error('FileReader error'))
    reader.readAsDataURL(file)
  })
}

function probeImageDimensions(dataUrl: string): Promise<{ width: number | null; height: number | null }> {
  return new Promise((resolve) => {
    if (typeof Image === 'undefined') {
      resolve({ width: null, height: null })
      return
    }
    const img = new Image()
    const timer = window.setTimeout(() => resolve({ width: null, height: null }), 1500)
    img.onload = () => {
      window.clearTimeout(timer)
      resolve({
        width: img.naturalWidth > 0 ? img.naturalWidth : null,
        height: img.naturalHeight > 0 ? img.naturalHeight : null
      })
    }
    img.onerror = () => {
      window.clearTimeout(timer)
      resolve({ width: null, height: null })
    }
    img.src = dataUrl
  })
}

/**
 * Pure React inline markdown renderer supporting **bold** and `code`.
 * Renders pure React elements without raw HTML injection.
 */
function renderInlineMarkdown(text: string): ReactNode[] {
  const tokens: ReactNode[] = []
  const pattern = /(\*\*[^*]+\*\*|`[^`]+`)/g
  let lastIndex = 0
  let match: RegExpExecArray | null
  let keyIdx = 0

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      tokens.push(text.slice(lastIndex, match.index))
    }
    const raw = match[0]
    if (raw.startsWith('**') && raw.endsWith('**')) {
      tokens.push(
        <strong key={`b-${keyIdx++}`} style={{ color: 'var(--ink-primary)' }}>
          {raw.slice(2, -2)}
        </strong>
      )
    } else if (raw.startsWith('`') && raw.endsWith('`')) {
      tokens.push(
        <code
          key={`c-${keyIdx++}`}
          className="rounded-[4px] border px-1 py-0.5 font-mono text-[11px]"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-hairline)',
            color: 'var(--ink-primary)'
          }}
        >
          {raw.slice(1, -1)}
        </code>
      )
    }
    lastIndex = match.index + raw.length
  }

  if (lastIndex < text.length) {
    tokens.push(text.slice(lastIndex))
  }

  return tokens.length > 0 ? tokens : [text]
}

function isMarkdownTableSeparator(line: string): boolean {
  const trimmed = line.trim()
  if (!trimmed.includes('|')) return false
  const stripped = trimmed.replace(/^\|/, '').replace(/\|$/, '')
  const cells = stripped.split('|').map((c) => c.trim())
  return cells.length >= 2 && cells.every((c) => /^:?-{3,}:?$/.test(c))
}

function parseTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cell.trim())
}

/**
 * Safe structured Markdown block renderer: headings, bullet/numbered lists,
 * bold/code spans, and matte hairline tables rendered as pure React nodes.
 */
function SafeMarkdownBlock({ content }: { content: string }) {
  const lines = content.replace(/\r\n/g, '\n').split('\n')
  const blocks: ReactNode[] = []
  let i = 0
  let keyCounter = 0

  while (i < lines.length) {
    const rawLine = lines[i]
    const trimmed = rawLine.trim()

    if (!trimmed) {
      i += 1
      continue
    }

    // Markdown table
    if (
      trimmed.includes('|') &&
      i + 1 < lines.length &&
      isMarkdownTableSeparator(lines[i + 1])
    ) {
      const headers = parseTableRow(rawLine)
      i += 2
      const rows: string[][] = []
      while (i < lines.length && lines[i].trim().includes('|')) {
        rows.push(parseTableRow(lines[i]))
        i += 1
      }
      blocks.push(
        <div
          key={`tbl-${keyCounter++}`}
          className="overflow-x-auto rounded-[6px] border"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-hairline)'
          }}
        >
          <table className="w-full border-collapse text-left text-[11px] tabular-nums">
            <thead>
              <tr
                className="border-b"
                style={{
                  backgroundColor: 'var(--bg-subtle)',
                  borderColor: 'var(--border-hairline)',
                  color: 'var(--ink-muted)'
                }}
              >
                {headers.map((h, hIdx) => (
                  <th key={hIdx} className="px-2 py-1.5 font-semibold">
                    {renderInlineMarkdown(h)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
              {rows.map((row, rIdx) => (
                <tr key={rIdx}>
                  {headers.map((_, cIdx) => (
                    <td
                      key={cIdx}
                      className="px-2 py-1.5"
                      style={{ color: 'var(--ink-secondary)' }}
                    >
                      {renderInlineMarkdown(row[cIdx] ?? '')}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )
      continue
    }

    // Headings (#, ##, ###)
    const headingMatch = trimmed.match(/^(#{1,3})\s+(.+)$/)
    if (headingMatch) {
      const level = headingMatch[1].length
      blocks.push(
        <div
          key={`h-${keyCounter++}`}
          className={
            level === 1
              ? 'pt-1 text-[13px] font-semibold'
              : 'pt-0.5 text-[12px] font-semibold'
          }
          style={{ color: 'var(--ink-primary)' }}
        >
          {renderInlineMarkdown(headingMatch[2])}
        </div>
      )
      i += 1
      continue
    }

    // Unordered bullet list
    if (/^[-*•]\s+/.test(trimmed)) {
      const items: string[] = []
      while (i < lines.length && /^[-*•]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*•]\s+/, ''))
        i += 1
      }
      blocks.push(
        <ul
          key={`ul-${keyCounter++}`}
          className="m-0 list-disc space-y-1 pl-4 text-[12px] leading-relaxed"
          style={{ color: 'var(--ink-secondary)' }}
        >
          {items.map((item, idx) => (
            <li key={idx}>{renderInlineMarkdown(item)}</li>
          ))}
        </ul>
      )
      continue
    }

    // Ordered numbered list
    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = []
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^\d+\.\s+/, ''))
        i += 1
      }
      blocks.push(
        <ol
          key={`ol-${keyCounter++}`}
          className="m-0 list-decimal space-y-1 pl-4 text-[12px] leading-relaxed"
          style={{ color: 'var(--ink-secondary)' }}
        >
          {items.map((item, idx) => (
            <li key={idx}>{renderInlineMarkdown(item)}</li>
          ))}
        </ol>
      )
      continue
    }

    // Standard paragraph
    blocks.push(
      <p
        key={`p-${keyCounter++}`}
        className="m-0 text-[12px] leading-relaxed whitespace-pre-wrap"
        style={{ color: 'var(--ink-secondary)' }}
      >
        {renderInlineMarkdown(trimmed)}
      </p>
    )
    i += 1
  }

  return <div className="space-y-1.5">{blocks}</div>
}

function parseDraftsJsonSafe(raw: string | null | undefined): ParsedNlActionDraft[] {
  if (!raw || !raw.trim()) return []
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as ParsedNlActionDraft[]) : []
  } catch {
    return []
  }
}

export interface CsvPasteBannerState {
  presetId: ImportPresetId
  presetName: string
  totalRows: number
  validCount: number
}

export interface AiCopilotDrawerProps {
  /** Optional initial CSV paste banner for deterministic SSR/unit tests */
  initialCsvPasteBanner?: CsvPasteBannerState | null
  /** Optional initial pending drafts for deterministic SSR/unit tests */
  initialPendingDrafts?: ParsedNlActionDraft[]
  /** Optional initial top-level drawer mode for deterministic SSR/unit tests */
  initialDrawerMode?: 'chat' | 'steward'
  /** Optional initial Smart Steward tab for deterministic SSR/unit tests */
  initialStewardTab?: StewardWorkflowTabId
}

export function AiCopilotDrawer({
  initialCsvPasteBanner = null,
  initialPendingDrafts = [],
  initialDrawerMode,
  initialStewardTab = 'audit'
}: AiCopilotDrawerProps) {
  const { t } = useTranslation('shell')
  const ledgerText = useLedgerText()

  const security = useAppStore((s) => s.security)
  const activeModal = useAppStore((s) => s.activeModal)
  const activeView = useAppStore((s) => s.activeView)
  const accounts = useAppStore((s) => s.accounts)
  const instrumentDossierRequest = useAppStore((s) => s.instrumentDossierRequest)
  const settings = useAppStore((s) => s.settings)
  const overview = useAppStore((s) => s.overview)
  const cashMetrics = useAppStore((s) => s.cashMetrics)
  const displayCurrency = useAppStore((s) => s.displayCurrency)
  const riskExposure = useAppStore((s) => s.riskExposure)
  const loadingRiskExposure = useAppStore((s) => s.loadingRiskExposure)
  const crossAssetContext = useAppStore((s) => s.crossAssetContext)
  const loadingCrossAssetContext = useAppStore((s) => s.loadingCrossAssetContext)
  const latestMultiLensSynthesis = useAppStore((s) => s.latestMultiLensSynthesis)
  const researchReports = useAppStore((s) => s.researchReports)
  const agentConfig = useAppStore((s) => s.agentConfig)
  const agentConfigLoaded = useAppStore((s) => s.agentConfigLoaded)
  const detectedAgentProviders = useAppStore((s) => s.detectedAgentProviders)
  const mcpStatus = useAppStore((s) => s.mcpStatus)
  const mcpSettings = useAppStore((s) => s.mcpSettings)
  const activeProfile = useAppStore((s) => s.activeProfile)
  const ledgerGeneration = useAppStore((s) => s.ledgerGeneration)
  const agentStreamState = useAppStore((s) => s.agentStreamState)
  const runningLocalAgent = useAppStore((s) => s.runningLocalAgent)
  const askingSymbolFollowUp = useAppStore((s) => s.askingSymbolFollowUp)
  const symbolFollowUpHistory = useAppStore((s) => s.symbolFollowUpHistory)
  const positions = useAppStore((s) => s.positions)
  const assets = useAppStore((s) => s.assets)
  const watchlistItems = useAppStore((s) => s.watchlistItems)

  // v1.9.0 Persistent SQLite Copilot Threads & Messages
  const copilotThreads = useAppStore((s) => s.copilotThreads)
  const activeCopilotThreadId = useAppStore((s) => s.activeCopilotThreadId)
  const copilotMessages = useAppStore((s) => s.copilotMessages)
  const loadingCopilot = useAppStore((s) => s.loadingCopilot)

  const setAiDrawerOpen = useAppStore((s) => s.setAiDrawerOpen)
  const aiDrawerInitialMode = useAppStore((s) => s.aiDrawerInitialMode)
  const setAiDrawerInitialMode = useAppStore((s) => s.setAiDrawerInitialMode)
  const openMarketIntelTab = useAppStore((s) => s.openMarketIntelTab)
  const openSettingsSection = useAppStore((s) => s.openSettingsSection)
  const openModal = useAppStore((s) => s.openModal)
  const openInstrumentDossier = useAppStore((s) => s.openInstrumentDossier)
  const loadAgentWorkbenchData = useAppStore((s) => s.loadAgentWorkbenchData)
  const updateAgentConfig = useAppStore((s) => s.updateAgentConfig)
  const detectAgentProviders = useAppStore((s) => s.detectAgentProviders)
  const bindProviderCli = useAppStore((s) => s.bindProviderCli)
  const loadMcpStatus = useAppStore((s) => s.loadMcpStatus)
  const loadCrossAssetContext = useAppStore((s) => s.loadCrossAssetContext)
  const loadRiskExposure = useAppStore((s) => s.loadRiskExposure)
  const askSymbolFollowUp = useAppStore((s) => s.askSymbolFollowUp)
  const runLocalAgentAnalysis = useAppStore((s) => s.runLocalAgentAnalysis)
  const cancelLocalAgentRun = useAppStore((s) => s.cancelLocalAgentRun)
  const clearAgentStream = useAppStore((s) => s.clearAgentStream)
  const loadCopilotThreads = useAppStore((s) => s.loadCopilotThreads)
  const createCopilotThread = useAppStore((s) => s.createCopilotThread)
  const selectCopilotThread = useAppStore((s) => s.selectCopilotThread)
  const loadCopilotMessages = useAppStore((s) => s.loadCopilotMessages)
  const appendCopilotMessage = useAppStore((s) => s.appendCopilotMessage)
  const deleteCopilotThread = useAppStore((s) => s.deleteCopilotThread)
  const reverseLedgerActivity = useAppStore((s) => s.reverseLedgerActivity)
  const loadWorkbenchData = useAppStore((s) => s.loadWorkbenchData)
  const runEpochGuarded = useAppStore((s) => s.runEpochGuarded)
  const pushToast = useAppStore((s) => s.pushToast)
  const dismissToast = useAppStore((s) => s.dismissToast)

  const [selectedTargetKey, setSelectedTargetKey] = useState<string>(PORTFOLIO_TARGET_KEY)
  const [questionDraft, setQuestionDraft] = useState('')
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [switchingProvider, setSwitchingProvider] = useState(false)
  const [detectingAndBinding, setDetectingAndBinding] = useState(false)
  const [cliWarnEmphasized, setCliWarnEmphasized] = useState(false)
  const [modelOverrideDraft, setModelOverrideDraft] = useState('')
  const [ollamaModels, setOllamaModels] = useState<OllamaModelInfo[]>([])
  const [ollamaReachable, setOllamaReachable] = useState<boolean | null>(null)
  const [loadingOllamaModels, setLoadingOllamaModels] = useState(false)
  const [pendingNlDrafts, setPendingNlDrafts] = useState<ParsedNlActionDraft[]>(
    () => initialPendingDrafts
  )
  const [pendingNlWarnings, setPendingNlWarnings] = useState<string[]>([])
  const [pendingNlUnmatchedLines, setPendingNlUnmatchedLines] = useState<string[]>([])
  const [csvPasteBanner, setCsvPasteBanner] = useState<CsvPasteBannerState | null>(
    () => initialCsvPasteBanner
  )
  const [nlMetaByMsgId, setNlMetaByMsgId] = useState<
    Record<string, { warnings: string[]; unmatchedLines: string[] }>
  >({})
  const [parsingNl, setParsingNl] = useState(false)
  const [runningOcr, setRunningOcr] = useState(false)
  const [pastedImage, setPastedImage] = useState<PastedScreenshotAttachment | null>(null)
  const [ocrGuideNotice, setOcrGuideNotice] = useState<OcrGuideNoticeState | null>(null)
  const [nlMode, setNlMode] = useState(false)
  const [modelSettingsOpen, setModelSettingsOpen] = useState(false)
  const [briefExpandedOverride, setBriefExpandedOverride] = useState<boolean | null>(null)
  const [healthExpandedOverride, setHealthExpandedOverride] = useState<boolean | null>(null)
  const [drawerMode, setDrawerMode] = useState<'chat' | 'steward'>(
    () => initialDrawerMode ?? aiDrawerInitialMode ?? 'chat'
  )
  const [stewardTab, setStewardTab] = useState<StewardWorkflowTabId>(initialStewardTab)
  const [autoRunStewardTab, setAutoRunStewardTab] = useState(false)

  useEffect(() => {
    if (aiDrawerInitialMode) {
      setDrawerMode(aiDrawerInitialMode)
      setAiDrawerInitialMode(null)
    }
  }, [aiDrawerInitialMode, setAiDrawerInitialMode])

  const openStewardWorkflow = (tab: StewardWorkflowTabId, autoRun = true) => {
    setStewardTab(tab)
    setAutoRunStewardTab(autoRun)
    setDrawerMode('steward')
  }

  const initFetchedRef = useRef(false)
  const suppressNextThreadFetchRef = useRef(false)
  const promptInputRef = useRef<HTMLTextAreaElement | null>(null)
  const imageFileInputRef = useRef<HTMLInputElement | null>(null)
  const streamBoxRef = useRef<HTMLPreElement | null>(null)
  const messageStreamEndRef = useRef<HTMLDivElement | null>(null)

  const privacyBlur = security.privacyBlur
  const isBusy = runningLocalAgent || askingSymbolFollowUp || parsingNl || runningOcr

  const activeProvider: AgentProviderId = agentConfig?.preferredProvider ?? 'codex'
  const effectivePrivacyRatioOnly = agentConfig ? agentConfig.privacyMode !== 'full_amounts' : true
  const ollamaBaseUrl = agentConfig?.ollamaBaseUrl || 'http://127.0.0.1:11434'
  const selectedOllamaModel = agentConfig?.ollamaModel || ''

  // Sync modelOverride input from persisted agentConfig
  useEffect(() => {
    setModelOverrideDraft(agentConfig?.defaultModelOverride ?? '')
  }, [agentConfig?.defaultModelOverride])

  // Clear stale drawer transient state whenever profile or ledger changes
  useEffect(() => {
    setSubmitError(null)
    setCliWarnEmphasized(false)
    setPendingNlDrafts([])
    setPendingNlWarnings([])
    setPendingNlUnmatchedLines([])
    setCsvPasteBanner(null)
    setNlMetaByMsgId({})
    setPastedImage(null)
    setOcrGuideNotice(null)
    setNlMode(false)
    setBriefExpandedOverride(null)
    setHealthExpandedOverride(null)
  }, [activeProfile, ledgerGeneration])

  // Lazy load copilot context & SQLite threads once when opened
  useEffect(() => {
    if (initFetchedRef.current) return
    initFetchedRef.current = true
    if (!agentConfigLoaded || researchReports.length === 0) {
      void loadAgentWorkbenchData()
    }
    if (detectedAgentProviders.length === 0) {
      void detectAgentProviders()
    }
    if (!mcpStatus) {
      void loadMcpStatus()
    }
    if (!crossAssetContext && !loadingCrossAssetContext) {
      void loadCrossAssetContext({ includeNewsflash: false })
    }
    if (!riskExposure && !loadingRiskExposure) {
      void loadRiskExposure()
    }
    void loadCopilotThreads({ limit: 30 })
  }, [
    agentConfigLoaded,
    crossAssetContext,
    detectAgentProviders,
    detectedAgentProviders.length,
    loadAgentWorkbenchData,
    loadCopilotThreads,
    loadCrossAssetContext,
    loadMcpStatus,
    loadRiskExposure,
    loadingCrossAssetContext,
    loadingRiskExposure,
    mcpStatus,
    researchReports.length,
    riskExposure
  ])

  // Load persisted messages whenever activeCopilotThreadId changes (skip immediately after creating a fresh thread so appended messages are never clobbered)
  useEffect(() => {
    if (!activeCopilotThreadId) return
    if (suppressNextThreadFetchRef.current) {
      suppressNextThreadFetchRef.current = false
      return
    }
    void loadCopilotMessages(activeCopilotThreadId)
  }, [activeCopilotThreadId, loadCopilotMessages])

  // Auto-discover local 127.0.0.1 Ollama models whenever provider === 'ollama'
  const refreshLocalOllamaModels = async (urlOverride?: string) => {
    if (loadingOllamaModels) return
    setLoadingOllamaModels(true)
    try {
      await runEpochGuarded(
        (api) => {
          if (typeof api.listLocalOllamaModels !== 'function') {
            return Promise.resolve({
              ok: false as const,
              error: 'INTERNAL_ERROR' as const,
              message: ''
            })
          }
          return api.listLocalOllamaModels({ baseUrl: urlOverride || ollamaBaseUrl })
        },
        (data) => {
          setOllamaModels(data.models)
          setOllamaReachable(data.reachable)
        }
      )
    } finally {
      setLoadingOllamaModels(false)
    }
  }

  useEffect(() => {
    if (activeProvider === 'ollama') {
      void refreshLocalOllamaModels(ollamaBaseUrl)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeProvider, ollamaBaseUrl])

  // Close cleanly on Escape when no foreground modal is capturing Escape
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && activeModal === null) {
        setAiDrawerOpen(false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [activeModal, setAiDrawerOpen])

  // Auto-scroll live streaming preview
  useEffect(() => {
    const el = streamBoxRef.current
    if (el && agentStreamState.liveText) {
      el.scrollTop = el.scrollHeight
    }
  }, [agentStreamState.liveText])

  // Auto-scroll chat message stream to latest turn / inline NL draft card
  useEffect(() => {
    const endEl = messageStreamEndRef.current
    if (endEl && typeof endEl.scrollIntoView === 'function') {
      endEl.scrollIntoView({ behavior: 'smooth', block: 'end' })
    }
  }, [copilotMessages.length, pendingNlDrafts.length])

  // Build focus symbol selector from active positions + watchlist
  const focusTargets = useMemo<FocusTargetOption[]>(() => {
    const seen = new Set<string>()
    const list: FocusTargetOption[] = []
    for (const pos of positions) {
      if (pos.asset.archived) continue
      const sym = pos.asset.symbol.trim().toUpperCase()
      if (!sym) continue
      const key = `${pos.asset.market}:${sym}`
      if (seen.has(key)) continue
      seen.add(key)
      list.push({
        key,
        symbol: sym,
        market: pos.asset.market,
        assetId: pos.assetId,
        label: `${sym} · ${ledgerText(pos.asset.name)}`
      })
    }
    for (const wl of watchlistItems) {
      const sym = wl.symbol.trim().toUpperCase()
      if (!sym) continue
      const key = `${wl.market}:${sym}`
      if (seen.has(key)) continue
      seen.add(key)
      list.push({
        key,
        symbol: sym,
        market: wl.market,
        assetId: null,
        label: `${sym} · ${ledgerText(wl.name)}`
      })
    }
    return list
  }, [ledgerText, positions, watchlistItems])

  const selectedTarget = useMemo(
    () => focusTargets.find((item) => item.key === selectedTargetKey) ?? null,
    [focusTargets, selectedTargetKey]
  )

  // Auto Page Context Detection
  const focusedSymbolForChip =
    selectedTarget?.symbol ?? instrumentDossierRequest?.symbol?.trim().toUpperCase() ?? null

  const contextViewLabel = useMemo(() => {
    const viewLabels: Record<NavViewId, string> = {
      overview: t('aiDrawer.contextOverview', { defaultValue: 'Overview & Investable Cash' }),
      holdings: t('aiDrawer.contextHoldings', { defaultValue: 'Holdings & Activities' }),
      returns: t('aiDrawer.contextReturns', { defaultValue: 'Returns & Attribution' }),
      plan: t('aiDrawer.contextPlan', { defaultValue: 'Plan, Goals & Bills' }),
      market: t('v1:nav.market'),
      tools: t('v1:nav.tools'),
      rebalance: t('aiDrawer.contextRebalance', { defaultValue: 'Rebalance & X-Ray' }),
      obligations: t('aiDrawer.contextGoalsBills', { defaultValue: 'Goals, Limits & Bills' }),
      intel: t('aiDrawer.contextResearch', { defaultValue: 'Local Research & Signals' }),
      journal: t('aiDrawer.contextJournal', { defaultValue: 'Trade Journal' }),
      alerts: t('aiDrawer.contextAlerts', { defaultValue: 'Price & Risk Alerts' }),
      short_term: t('aiDrawer.contextShortTerm', { defaultValue: 'Short-Term Workspace' }),
      settings: t('aiDrawer.contextSettings', { defaultValue: 'Settings & Permissions' })
    }
    return viewLabels[activeView] ?? viewLabels.overview
  }, [activeView, t])

  const contextScopeKey = focusedSymbolForChip
    ? `${activeView}:${focusedSymbolForChip}`
    : activeView

  // Auditable cash reconciliation figures
  const baseCurrency: CurrencyCode = overview?.baseCurrency ?? settings?.baseCurrency ?? 'CNY'
  const displayFxMissing = Boolean(overview?.displayFxMissing)
  const shownCurrency: CurrencyCode = displayFxMissing
    ? baseCurrency
    : (overview?.displayCurrency ?? displayCurrency)
  const displayFxMicros = displayFxMissing ? FX_SCALE : (overview?.displayFxRateMicros ?? FX_SCALE)

  const formatDisplayCash = (baseMinor: number | null | undefined): string => {
    if (baseMinor === null || baseMinor === undefined || !Number.isFinite(baseMinor)) return '--'
    const converted =
      shownCurrency === baseCurrency
        ? baseMinor
        : convertMinorCurrency(baseMinor, baseCurrency, shownCurrency, displayFxMicros)
    return formatMoney(converted, shownCurrency)
  }

  const totalCashMinor = overview?.cashTotalBaseMinor ?? null
  const frozenCashMinor = overview?.cashFrozenBaseMinor ?? null
  const obligationFxComplete = cashMetrics?.obligationFxComplete !== false
  const mandatoryReservedMinor = obligationFxComplete
    ? (cashMetrics?.mandatoryReservedBaseMinorNullable ??
      cashMetrics?.totalMandatoryReservedBaseMinor ??
      null)
    : null
  const realInvestableMinor = obligationFxComplete
    ? (cashMetrics?.personalRealInvestableBaseMinor ??
      cashMetrics?.familyRealInvestableBaseMinor ??
      overview?.cashAvailableBaseMinor ??
      null)
    : null

  // Risk guardrail & macro coverage status
  const latestReport = researchReports[0] ?? null
  const latestFollowUp = symbolFollowUpHistory[0] ?? null
  const isFullAmounts = agentConfig?.privacyMode === 'full_amounts'
  const activeSynthesis =
    latestMultiLensSynthesis &&
    (!latestMultiLensSynthesis.reportId ||
      !latestReport ||
      latestMultiLensSynthesis.reportId === latestReport.id)
      ? latestMultiLensSynthesis
      : null
  const hasOverride = Boolean(activeSynthesis?.riskOverride?.triggered)
  const isVetoOverride = activeSynthesis?.riskOverride?.severity === 'veto'
  const riskAlertCount =
    riskExposure?.flags.filter((f) => f.status === 'alert').length ?? 0
  const riskWarnCount =
    riskExposure?.flags.filter((f) => f.status === 'warning').length ?? 0
  const guardrailTone =
    isVetoOverride || riskAlertCount > 0
      ? 'danger'
      : hasOverride || riskWarnCount > 0
        ? 'warn'
        : 'ok'

  const macroAvailable = crossAssetContext?.availableCount ?? 0
  const macroTotal = crossAssetContext?.totalFactors ?? 6

  const activeDetectedProvider = useMemo(
    () => detectedAgentProviders.find((p) => p.provider === activeProvider) ?? null,
    [activeProvider, detectedAgentProviders]
  )
  const isActiveProviderNotReady = useMemo(() => {
    if (activeProvider === 'manual_paste') return false
    if (activeProvider === 'ollama') {
      return ollamaReachable === false
    }
    if (activeProvider === 'custom_cli') {
      return agentConfigLoaded && !agentConfig?.customCliConfigured
    }
    if (detectedAgentProviders.length === 0) return false
    return !activeDetectedProvider?.available
  }, [
    activeDetectedProvider?.available,
    activeProvider,
    agentConfig?.customCliConfigured,
    agentConfigLoaded,
    detectedAgentProviders.length,
    ollamaReachable
  ])

  const killSwitchActive = Boolean(mcpStatus?.killSwitchActive ?? mcpSettings?.killSwitchActive)

  const effectivePermissionMode =
    mcpStatus?.accessMode ??
    mcpSettings?.accessMode ??
    (agentConfig?.privacyMode === 'full_amounts' ? 'full_amounts' : 'privacy_ratio_only')

  const permissionBadgeMeta = killSwitchActive
    ? {
        tone: 'danger' as const,
        label: t('aiDrawer.permKillSwitch', { defaultValue: 'Paused · Kill Switch' })
      }
    : effectivePermissionMode === 'full_control'
      ? {
          tone: 'danger' as const,
          label: t('aiDrawer.permFullControl', { defaultValue: 'Full Access' })
        }
      : effectivePermissionMode === 'full_amounts'
        ? {
            tone: 'warn' as const,
            label: t('aiDrawer.permReadFull', { defaultValue: 'Read-Only Full' })
          }
        : {
            tone: 'ok' as const,
            label: t('aiDrawer.permReadMasked', { defaultValue: 'Read-Only Masked' })
          }

  const formatProviderLabel = (provider: string | null | undefined): string => {
    switch (provider) {
      case 'agy':
        return t('aiDrawer.providers.agy')
      case 'codex':
        return t('aiDrawer.providers.codex')
      case 'claude':
        return t('aiDrawer.providers.claude')
      case 'ollama':
        return t('aiDrawer.providers.ollama', { defaultValue: 'Local Ollama' })
      case 'custom_cli':
        return t('aiDrawer.providers.custom_cli')
      case 'manual_paste':
        return t('aiDrawer.providers.manual_paste')
      case 'local_nl_parser':
        return t('aiDrawer.providers.local_nl_parser', { defaultValue: 'Offline NL Parser' })
      default:
        return provider || t('aiDrawer.providers.codex')
    }
  }

  const handleOpenCitedSymbol = (rawSymbol: string) => {
    const cleaned = rawSymbol.trim().toUpperCase()
    if (!cleaned) return
    const bare = cleaned.replace(/\.(SH|SZ|HK|US|T|KS)$/i, '')
    const matchedAsset =
      assets.find(
        (a) =>
          a.symbol.toUpperCase() === cleaned || a.symbol.toUpperCase() === bare
      ) ??
      positions.find(
        (p) =>
          p.asset.symbol.toUpperCase() === cleaned ||
          p.asset.symbol.toUpperCase() === bare
      )?.asset ??
      null

    if (matchedAsset) {
      void openInstrumentDossier({
        assetId: matchedAsset.id,
        symbol: matchedAsset.symbol,
        market: matchedAsset.market,
        currency: matchedAsset.currency
      })
      return
    }
    const matchedWl = watchlistItems.find(
      (w) => w.symbol.toUpperCase() === cleaned || w.symbol.toUpperCase() === bare
    )
    void openInstrumentDossier({
      symbol: matchedWl?.symbol ?? cleaned,
      market: matchedWl?.market ?? null,
      currency: matchedWl?.currency ?? null
    })
  }

  const handleQuickSwitchProvider = async (nextProvider: AgentProviderId) => {
    if (switchingProvider || nextProvider === activeProvider) return
    setSwitchingProvider(true)
    setSubmitError(null)
    setCliWarnEmphasized(false)
    try {
      const res = await updateAgentConfig({ preferredProvider: nextProvider })
      if (res && !res.ok && res.error !== 'LOCKED') {
        setSubmitError(res.message)
      }
    } finally {
      setSwitchingProvider(false)
    }
  }

  const handleSelectOllamaModel = async (nextModel: string) => {
    await updateAgentConfig({ ollamaModel: nextModel || null })
  }

  const handleSaveModelOverride = async () => {
    const cleaned = modelOverrideDraft.trim() || null
    if (cleaned === (agentConfig?.defaultModelOverride ?? null)) return
    await updateAgentConfig({ defaultModelOverride: cleaned })
  }

  const handleDetectAndBindCli = async () => {
    if (detectingAndBinding) return
    setDetectingAndBinding(true)
    setSubmitError(null)
    setCliWarnEmphasized(false)
    try {
      if (activeProvider === 'ollama') {
        await refreshLocalOllamaModels(ollamaBaseUrl)
        return
      }
      const detectedRes = await detectAgentProviders()
      const detectedList = detectedRes && detectedRes.ok ? detectedRes.data : detectedAgentProviders
      const bindableOrder: readonly BindableAgentProviderId[] = ['agy', 'codex', 'claude']
      const preferredBindable = bindableOrder.includes(activeProvider as BindableAgentProviderId)
        ? (activeProvider as BindableAgentProviderId)
        : null
      const preferredReady = preferredBindable
        ? detectedList.find((p) => p.provider === preferredBindable && p.available)
        : null
      const fallbackReady = detectedList.find(
        (p) =>
          bindableOrder.includes(p.provider as BindableAgentProviderId) && p.available
      )
      const targetProvider = (preferredReady?.provider ??
        fallbackReady?.provider ??
        preferredBindable ??
        'codex') as BindableAgentProviderId

      const bindRes = await bindProviderCli(targetProvider, true)
      if (bindRes && bindRes.ok) {
        pushToast({
          tone: 'ok',
          title: t('aiDrawer.cliBoundSuccess', {
            provider: formatProviderLabel(targetProvider),
            defaultValue: 'Bound local CLI: {{provider}}'
          })
        })
      } else {
        pushToast({
          tone: 'warn',
          title: t('aiDrawer.cliNotFoundToast', {
            defaultValue: 'No installed local CLI detected; configure in Local Research.'
          })
        })
      }
    } finally {
      setDetectingAndBinding(false)
    }
  }

  const handleCreateNewThread = async () => {
    setPendingNlDrafts([])
    setPendingNlWarnings([])
    setPendingNlUnmatchedLines([])
    setSubmitError(null)
    setBriefExpandedOverride(null)
    setHealthExpandedOverride(null)
    suppressNextThreadFetchRef.current = true
    const created = await createCopilotThread({
      title: t('aiDrawer.newThreadTitle', { defaultValue: 'New Copilot Chat' }),
      contextScope: contextScopeKey
    })
    if (!created || !created.ok) {
      suppressNextThreadFetchRef.current = false
    }
  }

  const handleDeleteActiveThread = async () => {
    if (!activeCopilotThreadId) return
    setPendingNlDrafts([])
    setPendingNlWarnings([])
    setPendingNlUnmatchedLines([])
    setBriefExpandedOverride(null)
    setHealthExpandedOverride(null)
    await deleteCopilotThread(activeCopilotThreadId)
  }

  const ensureActiveThread = async (seedTitle?: string): Promise<string | null> => {
    if (activeCopilotThreadId) return activeCopilotThreadId
    suppressNextThreadFetchRef.current = true
    const created = await createCopilotThread({
      title: seedTitle ? seedTitle.slice(0, 48) : t('aiDrawer.newThreadTitle', { defaultValue: 'New Copilot Chat' }),
      contextScope: contextScopeKey
    })
    if (!created || !created.ok) {
      suppressNextThreadFetchRef.current = false
      return null
    }
    return created.data.id
  }

  const extractCitedSymbolsFromText = (text: string): string[] => {
    const known = new Set<string>()
    for (const item of focusTargets) {
      known.add(item.symbol.toUpperCase())
    }
    const found: string[] = []
    const upper = text.toUpperCase()
    for (const sym of known) {
      if (sym.length >= 2 && upper.includes(sym) && !found.includes(sym)) {
        found.push(sym)
      }
    }
    return found.slice(0, 8)
  }

  const formatDisplayDeduction = (baseMinor: number | null | undefined): string => {
    if (baseMinor === null || baseMinor === undefined || !Number.isFinite(baseMinor)) return '--'
    const signed = baseMinor > 0 ? -baseMinor : baseMinor
    return formatDisplayCash(signed)
  }

  const handleNlDraftsCommitted = (result: ExecuteNlDraftActionsResult) => {
    const reversibleEventIds = result.results
      .filter(
        (item) =>
          item.status === 'committed' &&
          Boolean(item.entityId) &&
          REVERSIBLE_NL_ACTION_KINDS.has(item.kind)
      )
      .map((item) => item.entityId!)

    if (reversibleEventIds.length === 0) return

    // Replace the immediate plain toast from NlActionDraftCards with a 5.5s Undo toast
    const latestToast = useAppStore.getState().toasts.at(-1)
    if (latestToast && !latestToast.onAction) {
      dismissToast(latestToast.id)
    }

    pushToast({
      tone: result.failedCount > 0 ? 'warn' : 'ok',
      durationMs: 5500,
      title:
        result.failedCount > 0
          ? t('nlActions.commitPartialToast', {
              committed: result.committedCount,
              failed: result.failedCount,
              defaultValue: 'Committed {{committed}} action(s), {{failed}} need attention'
            })
          : t('nlActions.commitSuccessToast', {
              committed: result.committedCount,
              defaultValue: 'Committed {{committed}} action(s) to ledger'
            }),
      description: t('aiDrawer.nlUndoToastHint', {
        defaultValue: 'Double-entry audit snapshot recorded. Click Undo within 5 seconds to reverse.'
      }),
      actionLabel: t('aiDrawer.undoCommitBtn', { defaultValue: 'Undo' }),
      onAction: async () => {
        let reversedCount = 0
        for (const eventId of [...reversibleEventIds].reverse()) {
          const revRes = await reverseLedgerActivity({
            eventId,
            reason: t('aiDrawer.undoCommitReason', {
              defaultValue: 'Undo AI Copilot draft commit'
            })
          })
          if (revRes && revRes.ok) {
            reversedCount += 1
          }
        }
        await loadWorkbenchData()
        if (reversedCount > 0) {
          pushToast({
            tone: 'info',
            title: t('aiDrawer.undoCommitDoneToast', {
              count: reversedCount,
              defaultValue: 'Reversed {{count}} committed entry(s)'
            })
          })
        }
      }
    })
  }

  const runScreenshotOcr = async (attachment: PastedScreenshotAttachment) => {
    if (isBusy) return
    setSubmitError(null)
    setOcrGuideNotice(null)
    setRunningOcr(true)
    try {
      const ocrRes = await runEpochGuarded(
        (api) => {
          if (typeof api.pickAndParseOcrImage !== 'function') {
            return Promise.resolve({
              ok: false as const,
              error: 'INTERNAL_ERROR' as const,
              message: ''
            })
          }
          return api.pickAndParseOcrImage({
            ...(attachment.filePath ? { filePath: attachment.filePath } : {}),
            imageDataUrl: attachment.dataUrl,
            confirmExternalUpload: false
          })
        },
        () => {}
      )

      if (!ocrRes) return
      if (!ocrRes.ok) {
        if (ocrRes.error === 'LOCKED' || ocrRes.error === 'CANCELLED') return
        setOcrGuideNotice({
          reason: 'unavailable',
          detail: ocrRes.message
        })
        return
      }

      const ocrData = ocrRes.data
      if (ocrData.status !== 'ok') {
        setOcrGuideNotice({
          reason: ocrData.status === 'unavailable' ? 'unavailable' : 'error',
          detail: ocrData.message
        })
        return
      }

      const todayIso = new Date().toISOString().slice(0, 10)
      let parsedDrafts: ParsedNlActionDraft[] = []
      let parsedWarnings: string[] = []
      let parsedUnmatchedLines: string[] = []

      if (ocrData.rawTextPreview.trim().length > 0) {
        await runEpochGuarded(
          (api) => {
            if (typeof api.parseNaturalLanguageActions !== 'function') {
              return Promise.resolve({
                ok: true as const,
                data: { drafts: [], warnings: [], unmatchedLines: [] }
              })
            }
            return api.parseNaturalLanguageActions({ rawText: ocrData.rawTextPreview })
          },
          (parsed) => {
            parsedDrafts = parsed.drafts
            parsedWarnings = parsed.warnings
            parsedUnmatchedLines = parsed.unmatchedLines
          }
        )
      }

      if (parsedDrafts.length === 0 && ocrData.candidates.length > 0) {
        parsedDrafts = ocrCandidatesToNlDrafts(ocrData.candidates, todayIso)
        parsedWarnings = []
        parsedUnmatchedLines = []
      }

      if (parsedDrafts.length === 0) {
        setOcrGuideNotice({
          reason: 'empty',
          detail: ocrData.message
        })
        return
      }

      const dimsLabel =
        attachment.width && attachment.height ? ` (${attachment.width}x${attachment.height})` : ''
      const userTurnContent = t('aiDrawer.ocrUserMessage', {
        name: attachment.name,
        dims: dimsLabel,
        defaultValue: '[Screenshot OCR] {{name}}{{dims}}'
      })

      const threadId = await ensureActiveThread(attachment.name)
      if (threadId) {
        await appendCopilotMessage({
          threadId,
          role: 'user',
          content: userTurnContent
        })
        const cited = Array.from(
          new Set(
            parsedDrafts
              .map((d) => d.symbol?.trim().toUpperCase())
              .filter((s): s is string => Boolean(s))
          )
        )
        const assistantRes = await appendCopilotMessage({
          threadId,
          role: 'assistant',
          content: t('aiDrawer.ocrDraftsReadyReply', {
            count: parsedDrafts.length,
            defaultValue:
              'Scanned screenshot locally and extracted **{{count}}** structured action draft(s). Review fields below and commit in one click.'
          }),
          provider: 'local_nl_parser',
          modelLabel: ocrData.engineUsed,
          proposedActionsJson: JSON.stringify(parsedDrafts),
          citedSymbols: cited
        })
        if (assistantRes && assistantRes.ok) {
          setPendingNlDrafts([])
          setPendingNlWarnings([])
          setPendingNlUnmatchedLines([])
          if (parsedWarnings.length > 0 || parsedUnmatchedLines.length > 0) {
            setNlMetaByMsgId((prev) => ({
              ...prev,
              [assistantRes.data.id]: {
                warnings: parsedWarnings,
                unmatchedLines: parsedUnmatchedLines
              }
            }))
          }
        } else {
          setPendingNlDrafts(parsedDrafts)
          setPendingNlWarnings(parsedWarnings)
          setPendingNlUnmatchedLines(parsedUnmatchedLines)
        }
      } else {
        setPendingNlDrafts(parsedDrafts)
        setPendingNlWarnings(parsedWarnings)
        setPendingNlUnmatchedLines(parsedUnmatchedLines)
      }

      setPastedImage(null)
    } finally {
      setRunningOcr(false)
    }
  }

  const ingestScreenshotFile = async (file: File) => {
    setSubmitError(null)
    setOcrGuideNotice(null)
    const mimeType = file.type || 'image/png'
    if (!ALLOWED_IMAGE_MIME_TYPES.has(mimeType)) {
      setOcrGuideNotice({ reason: 'error' })
      return
    }
    if (file.size <= 0 || file.size > MAX_PASTE_IMAGE_BYTES) {
      setOcrGuideNotice({ reason: 'too_large' })
      return
    }
    try {
      const dataUrl = await readBlobAsDataUrl(file)
      const dims = await probeImageDimensions(dataUrl)
      const electronFilePath = (file as File & { path?: string }).path
      const defaultName = t('aiDrawer.pastedImageDefaultName', {
        defaultValue: 'screenshot.png'
      })
      const attachment: PastedScreenshotAttachment = {
        name: file.name?.trim() || defaultName,
        mimeType,
        dataUrl,
        width: dims.width,
        height: dims.height,
        sizeBytes: file.size,
        ...(typeof electronFilePath === 'string' && electronFilePath.trim().length > 0
          ? { filePath: electronFilePath.trim() }
          : {})
      }
      setPastedImage(attachment)
      await runScreenshotOcr(attachment)
    } catch {
      setOcrGuideNotice({ reason: 'error' })
    }
  }

  const handleComposerPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    if (isBusy) return
    const items = e.clipboardData?.items
    if (items) {
      for (let i = 0; i < items.length; i += 1) {
        const item = items[i]
        if (item.kind === 'file' && item.type.startsWith('image/')) {
          const blob = item.getAsFile()
          if (blob) {
            e.preventDefault()
            void ingestScreenshotFile(blob)
            return
          }
        }
      }
    }
    const files = e.clipboardData?.files
    if (files && files.length > 0) {
      for (let i = 0; i < files.length; i += 1) {
        const file = files[i]
        if (file.type.startsWith('image/')) {
          e.preventDefault()
          void ingestScreenshotFile(file)
          return
        }
      }
    }

    // v1.9.5: Detect multi-line pasted CSV / TSV text and parse 100% offline into editable draft cards
    const pastedText =
      e.clipboardData?.getData('text/plain') || e.clipboardData?.getData('text') || ''
    if (pastedText && looksLikeDelimitedCsvText(pastedText)) {
      const primaryAcct = accounts.find((a) => !a.archived) ?? null
      const parsed = parsePastedCsvToNlDrafts(pastedText, {
        defaultAccountId: primaryAcct?.id ?? null,
        defaultAccountName: primaryAcct?.name ?? null,
        defaultCurrency: primaryAcct?.defaultCurrency ?? baseCurrency,
        baseCurrency
      })
      if (parsed.detected && (parsed.drafts.length > 0 || parsed.warnings.length > 0)) {
        e.preventDefault()
        setSubmitError(null)
        setOcrGuideNotice(null)
        setCsvPasteBanner({
          presetId: parsed.presetId,
          presetName: parsed.presetName,
          totalRows: parsed.totalRows,
          validCount: parsed.drafts.length
        })
        setPendingNlDrafts(parsed.drafts)
        setPendingNlWarnings(parsed.warnings)
        setPendingNlUnmatchedLines(parsed.unmatchedLines)
      }
    }
  }

  const handleImageFileSelected = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file || isBusy) return
    void ingestScreenshotFile(file)
  }

  const handleSubmit = async (
    promptOverride?: string,
    options?: { skipNlParse?: boolean; runFullBrief?: boolean }
  ) => {
    if (isBusy) return
    setSubmitError(null)
    const trimmed = (promptOverride ?? questionDraft).trim()

    if (trimmed.length === 0 && !options?.runFullBrief) {
      if (pastedImage) {
        await runScreenshotOcr(pastedImage)
        return
      }
      promptInputRef.current?.focus()
      return
    }

    // Step 1: Always run fast (<5ms) deterministic offline NL Bookkeeping parser first on user text
    if (trimmed.length > 0 && !options?.skipNlParse) {
      setParsingNl(true)
      let parsedDrafts: ParsedNlActionDraft[] = []
      let parsedWarnings: string[] = []
      let parsedUnmatchedLines: string[] = []
      try {
        await runEpochGuarded(
          (api) => {
            if (typeof api.parseNaturalLanguageActions !== 'function') {
              return Promise.resolve({
                ok: true as const,
                data: { drafts: [], warnings: [], unmatchedLines: [] }
              })
            }
            return api.parseNaturalLanguageActions({ rawText: trimmed })
          },
          (parsed) => {
            parsedDrafts = parsed.drafts
            parsedWarnings = parsed.warnings
            parsedUnmatchedLines = parsed.unmatchedLines
          }
        )
      } finally {
        setParsingNl(false)
      }

      if (parsedDrafts.length > 0) {
        setQuestionDraft('')
        setNlMode(false)
        const threadId = await ensureActiveThread(trimmed)
        if (threadId) {
          await appendCopilotMessage({
            threadId,
            role: 'user',
            content: trimmed
          })
          const cited = Array.from(
            new Set(
              parsedDrafts
                .map((d) => d.symbol?.trim().toUpperCase())
                .filter((s): s is string => Boolean(s))
            )
          )
          const assistantRes = await appendCopilotMessage({
            threadId,
            role: 'assistant',
            content: t('aiDrawer.nlDraftsReadyReply', {
              count: parsedDrafts.length,
              defaultValue:
                'Parsed **{{count}}** structured action draft(s) locally. Review or edit fields below and commit in one click.'
            }),
            provider: 'local_nl_parser',
            modelLabel: 'deterministic',
            proposedActionsJson: JSON.stringify(parsedDrafts),
            citedSymbols: cited
          })
          if (assistantRes && assistantRes.ok) {
            setPendingNlDrafts([])
            setPendingNlWarnings([])
            setPendingNlUnmatchedLines([])
            if (parsedWarnings.length > 0 || parsedUnmatchedLines.length > 0) {
              setNlMetaByMsgId((prev) => ({
                ...prev,
                [assistantRes.data.id]: {
                  warnings: parsedWarnings,
                  unmatchedLines: parsedUnmatchedLines
                }
              }))
            }
          } else {
            setPendingNlDrafts(parsedDrafts)
            setPendingNlWarnings(parsedWarnings)
            setPendingNlUnmatchedLines(parsedUnmatchedLines)
          }
        } else {
          setPendingNlDrafts(parsedDrafts)
          setPendingNlWarnings(parsedWarnings)
          setPendingNlUnmatchedLines(parsedUnmatchedLines)
        }
        return
      }

      if (nlMode) {
        setSubmitError(
          t('aiDrawer.nlNoDraftsHint', {
            defaultValue:
              'Could not recognize a trade, deposit, alert, SIP, or goal. Try including symbol or account, quantity/amount, and price.'
          })
        )
        return
      }
    }

    // Step 2: AI Agent follow-up or portfolio analysis
    if (isActiveProviderNotReady) {
      setCliWarnEmphasized(true)
      return
    }

    const threadId = trimmed.length > 0 ? await ensureActiveThread(trimmed) : activeCopilotThreadId
    if (threadId && trimmed.length > 0) {
      await appendCopilotMessage({
        threadId,
        role: 'user',
        content: trimmed
      })
    }

    const effectiveModelOverride =
      activeProvider === 'ollama'
        ? selectedOllamaModel || modelOverrideDraft.trim() || null
        : modelOverrideDraft.trim() || null

    if (selectedTarget) {
      if (trimmed.length > 0) {
        const res = await askSymbolFollowUp({
          symbol: selectedTarget.symbol,
          market: selectedTarget.market,
          assetId: selectedTarget.assetId,
          question: trimmed,
          privacyRatioOnly: effectivePrivacyRatioOnly,
          provider: activeProvider,
          persistSession: true
        })
        if (!res) return
        if (!res.ok) {
          if (res.error !== 'LOCKED' && res.error !== 'CANCELLED') {
            setSubmitError(res.message)
          }
          return
        }
        setQuestionDraft('')
        if (threadId && res.data.answerText) {
          const cited = Array.from(
            new Set([selectedTarget.symbol, ...extractCitedSymbolsFromText(res.data.answerText)])
          )
          await appendCopilotMessage({
            threadId,
            role: 'assistant',
            content: res.data.answerText,
            provider: res.data.provider,
            modelLabel: effectiveModelOverride,
            citedSymbols: cited
          })
        }
        return
      }

      const res = await runLocalAgentAnalysis({
        targetMode: 'single_symbol',
        focusSymbols: [selectedTarget.symbol],
        strategyLens: agentConfig?.defaultStrategyLens ?? 'rebalance_value',
        provider: activeProvider,
        modelOverride: effectiveModelOverride,
        includeAmounts: !effectivePrivacyRatioOnly,
        privacyRatioOnly: effectivePrivacyRatioOnly
      })
      if (!res) return
      if (!res.ok) {
        if (res.error !== 'LOCKED' && res.error !== 'CANCELLED') setSubmitError(res.message)
        return
      }
      if (threadId) {
        const cited = Array.from(
          new Set([selectedTarget.symbol, ...res.data.signals.map((s) => s.symbol)])
        )
        await appendCopilotMessage({
          threadId,
          role: 'assistant',
          content: `### ${res.data.report.title}\n\n${res.data.report.summary}`,
          provider: res.data.report.provider,
          modelLabel: res.data.report.modelLabel,
          citedSymbols: cited
        })
      }
      pushToast({
        tone: 'ok',
        title: t('intel:analysisSuccess', { total: res.data.signals.length })
      })
      return
    }

    // Portfolio-level analysis
    const res = await runLocalAgentAnalysis({
      targetMode: 'portfolio',
      strategyLens: agentConfig?.defaultStrategyLens ?? 'rebalance_value',
      provider: activeProvider,
      modelOverride: effectiveModelOverride,
      includeAmounts: !effectivePrivacyRatioOnly,
      privacyRatioOnly: effectivePrivacyRatioOnly
    })
    if (!res) return
    if (!res.ok) {
      if (res.error !== 'LOCKED' && res.error !== 'CANCELLED') setSubmitError(res.message)
      return
    }
    setQuestionDraft('')
    if (threadId) {
      const cited = Array.from(
        new Set([
          ...res.data.signals.map((s) => s.symbol),
          ...extractCitedSymbolsFromText(res.data.report.summary)
        ])
      )
      await appendCopilotMessage({
        threadId,
        role: 'assistant',
        content: `### ${res.data.report.title}\n\n${res.data.report.summary}`,
        provider: res.data.report.provider,
        modelLabel: res.data.report.modelLabel,
        citedSymbols: cited
      })
    }
    pushToast({
      tone: 'ok',
      title: t('intel:analysisSuccess', { total: res.data.signals.length })
    })
  }

  const handleQuickChip = (chipId: 'nl_bookkeeping' | 'risk_check' | 'cash_deploy') => {
    setSubmitError(null)
    if (chipId === 'nl_bookkeeping') {
      const sample = t('aiDrawer.chipNlBookkeepingPrompt', {
        defaultValue: 'Buy 20 AAPL at 240 USD yesterday; Deposit 50000 CNY into CMB'
      })
      setNlMode(true)
      setQuestionDraft(sample)
      window.requestAnimationFrame(() => {
        promptInputRef.current?.focus()
      })
      return
    }
    setNlMode(false)
    const prompts = {
      risk_check: t('aiDrawer.chipRiskCheckPrompt', {
        defaultValue: 'Check single-holding concentration, currency risk, and active risk guardrails.'
      }),
      cash_deploy: t('aiDrawer.chipCashDeployPrompt', {
        defaultValue: 'Suggest a staged deployment plan using my real investable cash after bills.'
      })
    }
    const promptText = prompts[chipId]
    setQuestionDraft(promptText)
    void handleSubmit(promptText, { skipNlParse: true })
  }

  const hasThreadMessages = copilotMessages.length > 0 || pendingNlDrafts.length > 0
  const briefExpanded = briefExpandedOverride ?? !hasThreadMessages
  const healthExpanded = healthExpandedOverride ?? !hasThreadMessages
  const latestFollowUpAlreadyInStream =
    Boolean(latestFollowUp) &&
    copilotMessages.some(
      (m) => m.role === 'assistant' && m.content.trim() === (latestFollowUp?.answerText ?? '').trim()
    )

  return (
    <aside
      role="complementary"
      aria-label={t('aiDrawer.title', { defaultValue: 'Local AI Copilot' })}
      data-testid="ai-copilot-drawer"
      className="fv-drawer-surface fixed right-0 z-40 flex flex-col overflow-hidden border-l"
      style={{
        top: 'var(--titlebar-height, 44px)',
        bottom: 'var(--statusbar-height, 26px)',
        width: 'clamp(380px, 30vw, 480px)',
        backgroundColor: 'var(--bg-drawer, var(--bg-surface))',
        borderColor: 'var(--border-strong)',
        boxShadow: 'var(--shadow-drawer, -12px 0 36px rgba(0, 0, 0, 0.28))'
      }}
    >
      {/* Sleek 2-Row Compact Header */}
      {/* Row 1: Title + Privacy Pill + Spacious Thread Select + Compact 26x26 Icon Actions */}
      <div
        data-testid="ai-drawer-thread-bar"
        className="flex shrink-0 items-center gap-1 border-b px-2.5 py-2"
        style={{
          borderColor: 'var(--border-hairline)',
          backgroundColor: 'var(--bg-chrome)'
        }}
      >
        <Sparkles size={13.5} strokeWidth={1.85} className="shrink-0" style={{ color: 'var(--accent)' }} />
        <h2
          className="m-0 shrink-0 text-[12px] font-semibold tracking-[-0.01em]"
          style={{ color: 'var(--ink-primary)' }}
        >
          {t('aiDrawer.title', { defaultValue: 'Local AI Copilot' })}
        </h2>
        <Badge tone={isFullAmounts ? 'warn' : 'ok'} className="shrink-0 !px-1.5 !py-0 !text-[10px]">
          {isFullAmounts ? t('intel:fullShort') : t('intel:ratioShort')}
        </Badge>

        <div className="flex min-w-[116px] flex-1 items-center gap-1 pl-0.5">
          <MessageSquare size={11} strokeWidth={1.85} className="shrink-0" style={{ color: 'var(--ink-muted)' }} />
          <select
            aria-label={t('aiDrawer.threadSelectAria', { defaultValue: 'Copilot conversation thread' })}
            data-testid="ai-drawer-thread-select"
            value={activeCopilotThreadId ?? ''}
            disabled={loadingCopilot || copilotThreads.length === 0}
            onChange={(e) => void selectCopilotThread(e.target.value || null)}
            className="fv-select !h-[26px] min-w-0 flex-1 !py-0 !pr-5 !pl-1.5 !text-[11px]"
          >
            {copilotThreads.length === 0 ? (
              <option value="">
                {t('aiDrawer.noThreadsYet', { defaultValue: 'Start your first thread' })}
              </option>
            ) : (
              copilotThreads.map((th) => (
                <option key={th.id} value={th.id}>
                  {privacyBlur ? '••••••' : th.title} ({th.messageCount})
                </option>
              ))
            )}
          </select>
        </div>

        <button
          type="button"
          data-testid="ai-drawer-new-thread-btn"
          disabled={loadingCopilot || isBusy}
          onClick={() => void handleCreateNewThread()}
          aria-label={t('aiDrawer.newThreadBtn', { defaultValue: 'New Chat' })}
          title={t('aiDrawer.newThreadBtn', { defaultValue: 'New Chat' })}
          className="fv-icon-btn !h-[26px] !w-[26px] shrink-0"
        >
          <Plus size={12.5} strokeWidth={2} />
        </button>

        {activeCopilotThreadId ? (
          <button
            type="button"
            data-testid="ai-drawer-delete-thread-btn"
            disabled={loadingCopilot || isBusy}
            onClick={() => void handleDeleteActiveThread()}
            aria-label={t('aiDrawer.deleteThreadAria', { defaultValue: 'Delete thread' })}
            title={t('aiDrawer.deleteThreadAria', { defaultValue: 'Delete thread' })}
            className="fv-icon-btn !h-[26px] !w-[26px] shrink-0"
          >
            <Trash2 size={11.5} strokeWidth={1.8} />
          </button>
        ) : null}

        <button
          type="button"
          data-testid="ai-drawer-close-btn"
          onClick={() => setAiDrawerOpen(false)}
          aria-label={t('window.close')}
          title={t('window.esc')}
          className="fv-icon-btn !h-[26px] !w-[26px] shrink-0"
        >
          <X size={13.5} strokeWidth={1.85} />
        </button>
      </div>

      {/* Top-Level Drawer Mode Switcher: Chat vs Smart Steward */}
      <div
        role="tablist"
        aria-label={t('aiDrawer.title', { defaultValue: 'Local AI Copilot' })}
        data-testid="ai-drawer-mode-tabs"
        className="grid shrink-0 grid-cols-2 gap-1 border-b px-2.5 py-1.5"
        style={{
          borderColor: 'var(--border-hairline)',
          backgroundColor: 'var(--bg-chrome)'
        }}
      >
        <button
          type="button"
          role="tab"
          aria-selected={drawerMode === 'chat'}
          data-testid="ai-drawer-mode-chat"
          onClick={() => setDrawerMode('chat')}
          className="flex items-center justify-center gap-1.5 rounded-[6px] border px-2 py-1 text-[11.5px] font-medium transition-colors"
          style={{
            backgroundColor: drawerMode === 'chat' ? 'var(--bg-surface)' : 'transparent',
            borderColor: drawerMode === 'chat' ? 'var(--border-strong)' : 'transparent',
            color: drawerMode === 'chat' ? 'var(--ink-primary)' : 'var(--ink-secondary)'
          }}
        >
          <MessageSquare size={11.5} strokeWidth={1.9} />
          <span>{t('agent:workbench.tabChat')}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={drawerMode === 'steward'}
          data-testid="ai-drawer-mode-steward"
          onClick={() => {
            setAutoRunStewardTab(false)
            setDrawerMode('steward')
          }}
          className="flex items-center justify-center gap-1.5 rounded-[6px] border px-2 py-1 text-[11.5px] font-medium transition-colors"
          style={{
            backgroundColor: drawerMode === 'steward' ? 'var(--accent-soft)' : 'transparent',
            borderColor: drawerMode === 'steward' ? 'var(--accent-border)' : 'transparent',
            color: drawerMode === 'steward' ? 'var(--accent)' : 'var(--ink-secondary)'
          }}
        >
          <ShieldCheck size={11.5} strokeWidth={1.9} />
          <span>{t('agent:workbench.tabSteward')}</span>
        </button>
      </div>

      {drawerMode === 'steward' ? (
        <AgentBeginnerWorkbenchPanel
          initialTab={stewardTab}
          autoRunActiveTab={autoRunStewardTab}
        />
      ) : (
        <>
      {/* Row 2: Compact Context Pill + Provider Select + Permission Pill + Model Settings Toggle */}
      <div
        data-testid="ai-drawer-model-perm-bar"
        className="flex shrink-0 flex-col gap-1.5 border-b px-3 py-1.5"
        style={{
          borderColor: 'var(--border-hairline)',
          backgroundColor: 'var(--bg-subtle)'
        }}
      >
        <div className="flex items-center justify-between gap-1.5">
          <span
            data-testid="ai-drawer-context-chip"
            title={`${contextViewLabel}${focusedSymbolForChip && !privacyBlur ? ` · ${focusedSymbolForChip}` : ''}`}
            className="inline-flex min-w-0 max-w-[44%] items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] font-medium"
            style={{
              backgroundColor: 'var(--accent-soft)',
              borderColor: 'var(--accent-border)',
              color: 'var(--accent)'
            }}
          >
            <Compass size={10.5} strokeWidth={1.9} className="shrink-0" />
            <span className="truncate">
              {contextViewLabel}
              {focusedSymbolForChip ? (
                <>
                  {' · '}
                  <span className="font-mono-num">
                    {privacyBlur ? '••••' : focusedSymbolForChip}
                  </span>
                </>
              ) : null}
            </span>
          </span>

          <div className="flex shrink-0 items-center gap-1.5">
            <div className="flex items-center gap-1">
              <span
                aria-hidden="true"
                className="h-1.5 w-1.5 shrink-0 rounded-full"
                style={{
                  backgroundColor: isActiveProviderNotReady
                    ? 'var(--status-warn)'
                    : 'var(--status-ok)'
                }}
              />
              <select
                aria-label={t('aiDrawer.providerSelectAria', { defaultValue: 'Active local AI engine' })}
                data-testid="ai-drawer-provider-select"
                value={activeProvider === 'manual_paste' ? 'codex' : activeProvider}
                disabled={isBusy || switchingProvider}
                onChange={(e) => void handleQuickSwitchProvider(e.target.value as AgentProviderId)}
                className="fv-select !h-6 min-w-[92px] max-w-[122px] !py-0 !pr-5 !pl-1.5 !text-[11px] font-medium"
              >
                <option value="agy">{formatProviderLabel('agy')}</option>
                <option value="codex">{formatProviderLabel('codex')}</option>
                <option value="claude">{formatProviderLabel('claude')}</option>
                <option value="ollama">{formatProviderLabel('ollama')}</option>
                <option value="custom_cli">{formatProviderLabel('custom_cli')}</option>
              </select>
            </div>

            <button
              type="button"
              data-testid="ai-drawer-perm-pill"
              onClick={() => openSettingsSection('agent')}
              title={t('aiDrawer.permPillHint', {
                defaultValue: 'Open Local AI & Permission Control Center in Settings'
              })}
              className="inline-flex shrink-0 items-center gap-0.5 rounded-full transition-opacity hover:opacity-85"
            >
              <Badge tone={permissionBadgeMeta.tone} className="!text-[10px]">
                <span>{permissionBadgeMeta.label}</span>
                <ArrowUpRight size={9.5} strokeWidth={2} />
              </Badge>
            </button>

            <button
              type="button"
              data-testid="ai-drawer-model-settings-toggle"
              aria-expanded={modelSettingsOpen}
              aria-label={t('aiDrawer.modelSettingsToggleAria', {
                defaultValue: 'Toggle model override and local Ollama settings'
              })}
              title={t('aiDrawer.modelSettingsToggleAria', {
                defaultValue: 'Toggle model override and local Ollama settings'
              })}
              onClick={() => setModelSettingsOpen((v) => !v)}
              className="fv-icon-btn !h-6 !w-6 shrink-0"
              style={
                modelSettingsOpen
                  ? {
                      backgroundColor: 'var(--accent-soft)',
                      borderColor: 'var(--accent-border)',
                      color: 'var(--accent)'
                    }
                  : undefined
              }
            >
              <SlidersHorizontal size={11.5} strokeWidth={1.85} />
            </button>
          </div>
        </div>

        {/* Optional Model Override / Local Ollama Picker (collapsed by default) */}
        {modelSettingsOpen ? (
          <div
            data-testid="ai-drawer-model-settings-panel"
            className="flex flex-wrap items-center gap-1.5 border-t pt-1.5"
            style={{ borderColor: 'var(--border-hairline)' }}
          >
            {activeProvider === 'ollama' ? (
              <>
                <Cpu size={11.5} strokeWidth={1.85} className="shrink-0" style={{ color: 'var(--accent)' }} />
                <select
                  aria-label={t('aiDrawer.ollamaModelAria', { defaultValue: 'Local Ollama model' })}
                  data-testid="ai-drawer-ollama-model-select"
                  value={selectedOllamaModel}
                  disabled={isBusy || loadingOllamaModels}
                  onChange={(e) => void handleSelectOllamaModel(e.target.value)}
                  className="fv-select !h-6 min-w-[120px] flex-1 !py-0 !text-[11px] font-mono-num"
                >
                  {ollamaModels.length === 0 ? (
                    <option value={selectedOllamaModel}>
                      {selectedOllamaModel ||
                        t('aiDrawer.ollamaNoModels', { defaultValue: 'No local models detected' })}
                    </option>
                  ) : (
                    <>
                      {!selectedOllamaModel ? (
                        <option value="">
                          {t('aiDrawer.ollamaChooseModel', { defaultValue: 'Choose local model…' })}
                        </option>
                      ) : null}
                      {ollamaModels.map((m) => (
                        <option key={m.name} value={m.name}>
                          {m.name}
                          {m.parameterSize ? ` (${m.parameterSize})` : ''}
                        </option>
                      ))}
                    </>
                  )}
                </select>
                <button
                  type="button"
                  data-testid="ai-drawer-ollama-refresh-btn"
                  disabled={loadingOllamaModels}
                  onClick={() => void refreshLocalOllamaModels(ollamaBaseUrl)}
                  aria-label={t('aiDrawer.ollamaRefreshAria', { defaultValue: 'Refresh local Ollama models' })}
                  className="fv-icon-btn !h-6 !w-6 shrink-0"
                >
                  <RefreshCw
                    size={11}
                    strokeWidth={1.9}
                    className={loadingOllamaModels ? 'fv-spin' : ''}
                  />
                </button>
              </>
            ) : (
              <input
                type="text"
                data-testid="ai-drawer-model-override-input"
                aria-label={t('aiDrawer.modelOverrideAria', { defaultValue: 'Optional model override' })}
                value={modelOverrideDraft}
                onChange={(e) => setModelOverrideDraft(e.target.value)}
                onBlur={() => void handleSaveModelOverride()}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    void handleSaveModelOverride()
                  }
                }}
                placeholder={t('aiDrawer.modelOverridePlaceholder', {
                  defaultValue: 'Model override (optional, e.g. o3 / sonnet)'
                })}
                className="fv-input !h-6 flex-1 font-mono-num !text-[11px]"
              />
            )}
          </div>
        ) : null}
      </div>

      {/* Main Scrollable Chat & Collapsible Context Area (>= 65% Drawer Height) */}
      <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto px-3 py-2.5">
        {/* Compact Collapsible Portfolio Health & Investable Cash Snapshot */}
        <section
          className="shrink-0 rounded-[8px] border"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-hairline)'
          }}
        >
          <div className="flex items-center justify-between gap-2 px-2.5 py-1.5">
            <button
              type="button"
              data-testid="ai-drawer-health-toggle"
              aria-expanded={healthExpanded}
              onClick={() => setHealthExpandedOverride((cur) => !(cur ?? !hasThreadMessages))}
              className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-[11.5px] font-semibold"
              style={{ color: 'var(--ink-secondary)' }}
            >
              {healthExpanded ? (
                <ChevronDown size={12} strokeWidth={2} className="shrink-0" style={{ color: 'var(--ink-muted)' }} />
              ) : (
                <ChevronRight size={12} strokeWidth={2} className="shrink-0" style={{ color: 'var(--ink-muted)' }} />
              )}
              <span className="truncate">
                {healthExpanded
                  ? t('aiDrawer.healthHeading', { defaultValue: 'Portfolio Health & Investable Cash' })
                  : t('aiDrawer.cashInvestable')}
              </span>
              {!healthExpanded ? (
                <span className="font-mono-num text-[11.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                  {obligationFxComplete ? (
                    <MaskedValue value={formatDisplayCash(realInvestableMinor)} />
                  ) : (
                    t('overview:ov.fxPending')
                  )}
                </span>
              ) : null}
            </button>

            <div className="flex shrink-0 items-center gap-1.5">
              {healthExpanded ? (
                <span
                  className="font-mono text-[10.5px] tabular-nums"
                  style={{ color: 'var(--ink-muted)' }}
                >
                  {shownCurrency}
                </span>
              ) : (
                <span data-testid="ai-drawer-guardrail-badge">
                  <Badge tone={guardrailTone} className="!text-[10px]">
                    {guardrailTone === 'ok' ? (
                      <ShieldCheck size={10.5} strokeWidth={1.9} />
                    ) : guardrailTone === 'warn' ? (
                      <AlertTriangle size={10.5} strokeWidth={1.9} />
                    ) : (
                      <ShieldAlert size={10.5} strokeWidth={1.9} />
                    )}
                    <span>
                      {isVetoOverride
                        ? t('intel:multiLensOverrideVetoBanner')
                        : hasOverride
                          ? t('intel:multiLensOverrideDowngradeBanner')
                          : guardrailTone === 'ok'
                            ? t('aiDrawer.guardrailPass', {
                                defaultValue: 'Per-Symbol Risk Guardrail · Pass'
                              })
                            : t('aiDrawer.guardrailWarn', {
                                defaultValue: 'Per-Symbol Risk Guardrail · Watch'
                              })}
                    </span>
                  </Badge>
                </span>
              )}
            </div>
          </div>

          {healthExpanded ? (
            <div
              className="space-y-2 border-t px-2.5 py-2 text-[11.5px]"
              style={{ borderColor: 'var(--border-hairline)' }}
            >
              <div className="grid grid-cols-2 gap-x-3 gap-y-1">
                <div className="flex items-center justify-between gap-1">
                  <span style={{ color: 'var(--ink-muted)' }}>{t('aiDrawer.cashTotal')}</span>
                  <MaskedValue
                    value={formatDisplayCash(totalCashMinor)}
                    className="font-mono-num text-[11.5px]"
                  />
                </div>
                <div className="flex items-center justify-between gap-1">
                  <span style={{ color: 'var(--ink-muted)' }}>{t('aiDrawer.cashReserved')}</span>
                  {obligationFxComplete ? (
                    <MaskedValue
                      value={formatDisplayDeduction(mandatoryReservedMinor)}
                      className="font-mono-num text-[11.5px] text-[var(--ink-secondary)]"
                    />
                  ) : (
                    <span className="text-[10.5px]" style={{ color: 'var(--status-warn)' }}>
                      {t('overview:ov.fxPending')}
                    </span>
                  )}
                </div>
                <div className="flex items-center justify-between gap-1">
                  <span style={{ color: 'var(--ink-muted)' }}>{t('aiDrawer.cashFrozen')}</span>
                  <MaskedValue
                    value={formatDisplayDeduction(frozenCashMinor)}
                    className="font-mono-num text-[11.5px] text-[var(--ink-secondary)]"
                  />
                </div>
                <div className="flex items-center justify-between gap-1">
                  <span className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                    {t('aiDrawer.cashInvestable')}
                  </span>
                  {obligationFxComplete ? (
                    <MaskedValue
                      value={formatDisplayCash(realInvestableMinor)}
                      as="strong"
                      className="font-mono-num text-[12px] font-semibold"
                    />
                  ) : (
                    <span className="text-[10.5px] font-medium" style={{ color: 'var(--status-warn)' }}>
                      {t('overview:ov.fxPending')}
                    </span>
                  )}
                </div>
              </div>

              {/* Risk Guardrail & Cross-Asset Macro Chips */}
              <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                <span data-testid="ai-drawer-guardrail-badge">
                  <Badge tone={guardrailTone}>
                    {guardrailTone === 'ok' ? (
                      <ShieldCheck size={11} strokeWidth={1.9} />
                    ) : guardrailTone === 'warn' ? (
                      <AlertTriangle size={11} strokeWidth={1.9} />
                    ) : (
                      <ShieldAlert size={11} strokeWidth={1.9} />
                    )}
                    <span>
                      {isVetoOverride
                        ? t('intel:multiLensOverrideVetoBanner')
                        : hasOverride
                          ? t('intel:multiLensOverrideDowngradeBanner')
                          : guardrailTone === 'ok'
                            ? t('aiDrawer.guardrailPass', {
                                defaultValue: 'Per-Symbol Risk Guardrail · Pass'
                              })
                            : t('aiDrawer.guardrailWarn', {
                                defaultValue: 'Per-Symbol Risk Guardrail · Watch'
                              })}
                    </span>
                  </Badge>
                </span>

                <button
                  type="button"
                  data-testid="ai-drawer-macro-chip"
                  disabled={loadingCrossAssetContext}
                  onClick={() => void loadCrossAssetContext({ includeNewsflash: false, forceRefresh: true })}
                  className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] font-medium tabular-nums transition-colors hover:bg-[var(--bg-hover)]"
                  style={{
                    backgroundColor: 'var(--bg-subtle)',
                    borderColor: 'var(--border-hairline)',
                    color: 'var(--ink-secondary)'
                  }}
                  title={t('intel:crossAssetRefreshBtn')}
                >
                  {loadingCrossAssetContext ? (
                    <RefreshCw size={10.5} strokeWidth={1.85} className="fv-spin" />
                  ) : (
                    <Globe size={10.5} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
                  )}
                  <span>
                    {t('aiDrawer.macroChip', {
                      available: crossAssetContext ? macroAvailable : '--',
                      total: macroTotal,
                      defaultValue: `Cross-Asset Macro ${crossAssetContext ? macroAvailable : '--'}/${macroTotal}`
                    })}
                  </span>
                </button>
              </div>
            </div>
          ) : null}
        </section>

        {/* 7 AI Redlines Guardrail Strip */}
        <div
          data-testid="ai-redlines-guardrail-bar"
          className="flex shrink-0 items-center gap-1.5 rounded-[7px] border px-2.5 py-1.5 text-[11px]"
          style={{
            backgroundColor: 'var(--bg-subtle)',
            borderColor: 'var(--border-hairline)',
            color: 'var(--ink-secondary)'
          }}
        >
          <ShieldCheck size={12.5} strokeWidth={1.9} className="shrink-0" style={{ color: 'var(--status-ok)' }} />
          <span className="truncate">
            {t('aiDrawer.redlinesSummary', {
              defaultValue:
                'Deterministic engine numbers only · No auto-booking without your confirmation · Instant abort on device lock'
            })}
          </span>
        </div>

        {/* Latest Local Research Brief (1-line clickable toggle when thread has messages; expanded when empty) */}
        <section
          data-testid="ai-drawer-latest-brief"
          className="shrink-0 rounded-[8px] border"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-hairline)'
          }}
        >
          <div className="flex items-center justify-between gap-2 px-2.5 py-1.5">
            <button
              type="button"
              data-testid="ai-drawer-brief-toggle"
              aria-expanded={briefExpanded}
              onClick={() => setBriefExpandedOverride((cur) => !(cur ?? !hasThreadMessages))}
              className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-[11.5px] font-semibold"
              style={{ color: 'var(--ink-secondary)' }}
            >
              {briefExpanded ? (
                <ChevronDown size={12} strokeWidth={2} className="shrink-0" style={{ color: 'var(--ink-muted)' }} />
              ) : (
                <ChevronRight size={12} strokeWidth={2} className="shrink-0" style={{ color: 'var(--ink-muted)' }} />
              )}
              <FileText size={12} strokeWidth={1.8} className="shrink-0" style={{ color: 'var(--accent)' }} />
              <span className="shrink-0">
                {t('aiDrawer.latestBriefHeading', { defaultValue: 'Latest Local Research Brief' })}
              </span>
              {!briefExpanded && latestReport ? (
                <span className="truncate font-normal" style={{ color: 'var(--ink-muted)' }}>
                  · {privacyBlur ? t('intel:hiddenTitle') : latestReport.title}
                </span>
              ) : null}
            </button>
            <button
              type="button"
              data-testid="ai-drawer-open-research-btn"
              onClick={() => openMarketIntelTab('decision')}
              className="inline-flex shrink-0 items-center gap-0.5 text-[11px] font-medium transition-colors hover:underline"
              style={{ color: 'var(--accent)' }}
            >
              <span>
                {t('aiDrawer.openFullResearch', { defaultValue: 'Open Full Local Research' })}
              </span>
              <ArrowUpRight size={11.5} strokeWidth={1.9} />
            </button>
          </div>

          {briefExpanded ? (
            <div
              className="border-t px-2.5 py-2"
              style={{ borderColor: 'var(--border-hairline)' }}
            >
              {latestReport ? (
                <div className="space-y-1.5">
                  <div
                    className="text-[12.5px] font-semibold leading-snug"
                    style={{ color: 'var(--ink-primary)' }}
                  >
                    {privacyBlur ? t('intel:hiddenTitle') : latestReport.title}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 text-[10.5px]">
                    <Badge tone="neutral">{formatProviderLabel(latestReport.provider)}</Badge>
                    <Badge tone="accent">
                      {t('intel:signalTotal', { total: latestReport.signalCount })}
                    </Badge>
                    <span className="font-mono tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                      {latestReport.createdAt.slice(0, 10)}
                    </span>
                  </div>

                  <p
                    className="m-0 line-clamp-3 text-[11.5px] leading-relaxed"
                    style={{ color: 'var(--ink-secondary)' }}
                  >
                    {privacyBlur
                      ? t('intel:hiddenSummary')
                      : latestReport.summary || latestReport.payload?.summary || ''}
                  </p>
                </div>
              ) : (
                <p className="m-0 text-[11.5px] leading-relaxed" style={{ color: 'var(--ink-muted)' }}>
                  {t('aiDrawer.noBrief', {
                    defaultValue:
                      'No local research briefs yet. Ask a quick question below or open Local Research to generate your first brief.'
                  })}
                </p>
              )}
            </div>
          ) : null}
        </section>

        {/* Primary Persistent Multi-Turn Chat Stream (Safe Markdown + Clickable Citations + Inline NL Cards) */}
        <section
          data-testid="ai-drawer-message-stream"
          className="flex min-h-[260px] flex-1 flex-col gap-2.5 rounded-[10px] border p-2.5"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-hairline)'
          }}
        >
          {copilotMessages.length === 0 && pendingNlDrafts.length === 0 && !isBusy && !agentStreamState.liveText ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 px-2 py-4">
              <div className="flex flex-col items-center gap-1 text-center">
                <Sparkles size={18} strokeWidth={1.75} style={{ color: 'var(--accent)' }} />
                <div className="text-[12.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                  {t('aiDrawer.emptyStreamTitle', {
                    defaultValue: 'Ask your Local AI Copilot or type a bookkeeping note'
                  })}
                </div>
                <p className="m-0 max-w-[320px] text-[11px] leading-relaxed" style={{ color: 'var(--ink-muted)' }}>
                  {t('aiDrawer.emptyStreamHint', {
                    defaultValue:
                      'Bookkeeping sentences and screenshots parse locally into editable action cards—no external API key required.'
                  })}
                </p>
              </div>

              {/* 3 Tappable Matte Starter Cards */}
              <div className="flex w-full flex-col gap-1.5">
                <button
                  type="button"
                  data-testid="ai-starter-card-trade"
                  disabled={isBusy}
                  onClick={() => handleQuickChip('nl_bookkeeping')}
                  className="flex w-full items-start gap-2.5 rounded-[8px] border p-2.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
                  style={{
                    backgroundColor: 'var(--bg-subtle)',
                    borderColor: 'var(--border-hairline)'
                  }}
                >
                  <div
                    className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-[6px]"
                    style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
                  >
                    <TrendingUp size={13} strokeWidth={1.9} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="text-[11.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                      {t('aiDrawer.starterTradeTitle', { defaultValue: 'Record a Trade in 1 Line' })}
                    </div>
                    <div className="mt-0.5 text-[10.5px] leading-snug" style={{ color: 'var(--ink-muted)' }}>
                      {t('aiDrawer.starterTradeDesc', {
                        defaultValue: 'Type a buy, sell, or deposit sentence to preview editable ledger cards locally.'
                      })}
                    </div>
                  </div>
                </button>

                <button
                  type="button"
                  data-testid="ai-starter-card-holdings"
                  disabled={isBusy}
                  onClick={() => handleQuickChip('risk_check')}
                  className="flex w-full items-start gap-2.5 rounded-[8px] border p-2.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
                  style={{
                    backgroundColor: 'var(--bg-subtle)',
                    borderColor: 'var(--border-hairline)'
                  }}
                >
                  <div
                    className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-[6px]"
                    style={{ backgroundColor: 'var(--status-ok-soft)', color: 'var(--status-ok)' }}
                  >
                    <ShieldCheck size={13} strokeWidth={1.9} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="text-[11.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                      {t('aiDrawer.starterHoldingsTitle', {
                        defaultValue: 'Check Holdings & Risk Guardrails'
                      })}
                    </div>
                    <div className="mt-0.5 text-[10.5px] leading-snug" style={{ color: 'var(--ink-muted)' }}>
                      {t('aiDrawer.starterHoldingsDesc', {
                        defaultValue: 'Audit single-holding concentration, FX exposure, and real investable cash.'
                      })}
                    </div>
                  </div>
                </button>

                <button
                  type="button"
                  data-testid="ai-starter-card-screenshot"
                  disabled={isBusy}
                  onClick={() => imageFileInputRef.current?.click()}
                  className="flex w-full items-start gap-2.5 rounded-[8px] border p-2.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
                  style={{
                    backgroundColor: 'var(--bg-subtle)',
                    borderColor: 'var(--border-hairline)'
                  }}
                >
                  <div
                    className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-[6px]"
                    style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
                  >
                    <ImagePlus size={13} strokeWidth={1.9} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="text-[11.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                      {t('aiDrawer.starterScreenshotTitle', {
                        defaultValue: 'Paste or Upload Broker Screenshot'
                      })}
                    </div>
                    <div className="mt-0.5 text-[10.5px] leading-snug" style={{ color: 'var(--ink-muted)' }}>
                      {t('aiDrawer.starterScreenshotDesc', {
                        defaultValue: 'Press Ctrl+V in the box below or pick an image to scan holdings via local OCR.'
                      })}
                    </div>
                  </div>
                </button>
              </div>
            </div>
          ) : null}

          {copilotMessages.map((msg) => {
            const isUser = msg.role === 'user'
            const msgDrafts = parseDraftsJsonSafe(msg.proposedActionsJson)
            const msgNlMeta = nlMetaByMsgId[msg.id]
            return (
              <div
                key={msg.id}
                data-testid={`ai-copilot-msg-${msg.id}`}
                data-role={msg.role}
                className="space-y-2 rounded-[8px] border p-2.5"
                style={{
                  backgroundColor: isUser ? 'var(--accent-soft)' : 'var(--bg-subtle)',
                  borderColor: isUser ? 'var(--accent-border)' : 'var(--border-hairline)'
                }}
              >
                <div className="flex flex-wrap items-center justify-between gap-1.5 text-[10.5px]">
                  <span
                    className="font-semibold"
                    style={{ color: isUser ? 'var(--accent)' : 'var(--ink-primary)' }}
                  >
                    {isUser
                      ? t('aiDrawer.roleUser', { defaultValue: 'You' })
                      : t('aiDrawer.roleAssistant', { defaultValue: 'Local Copilot' })}
                  </span>
                  <div className="flex items-center gap-1.5">
                    {!isUser && msg.provider ? (
                      <span style={{ color: 'var(--ink-muted)' }}>
                        {formatProviderLabel(msg.provider)}
                      </span>
                    ) : null}
                    <span className="font-mono tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                      {msg.createdAt.slice(11, 16) || msg.createdAt.slice(0, 10)}
                    </span>
                  </div>
                </div>

                {privacyBlur ? (
                  <div className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                    {t('aiDrawer.answerHidden', {
                      defaultValue: '•••••• Reply hidden in privacy mode'
                    })}
                  </div>
                ) : isUser ? (
                  <p
                    className="m-0 text-[12px] leading-relaxed whitespace-pre-wrap"
                    style={{ color: 'var(--ink-primary)' }}
                  >
                    {msg.content}
                  </p>
                ) : (
                  <SafeMarkdownBlock content={msg.content} />
                )}

                {/* Clickable Symbol Citation Chips -> Opens AssetReviewDrawer immediately */}
                {msg.citedSymbols.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-1 pt-0.5">
                    {msg.citedSymbols.map((sym) => (
                      <button
                        key={sym}
                        type="button"
                        data-testid={`ai-cited-symbol-${sym}`}
                        onClick={() => handleOpenCitedSymbol(sym)}
                        className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono-num text-[10.5px] font-medium transition-colors hover:bg-[var(--bg-hover)]"
                        style={{
                          backgroundColor: 'var(--bg-surface)',
                          borderColor: 'var(--accent-border)',
                          color: 'var(--accent)'
                        }}
                        title={t('aiDrawer.openCitationHint', {
                          symbol: privacyBlur ? '••••' : sym,
                          defaultValue: 'Inspect {{symbol}} in Asset Review Drawer'
                        })}
                      >
                        <span>{privacyBlur ? '••••' : sym}</span>
                        <ArrowUpRight size={10} strokeWidth={2} />
                      </button>
                    ))}
                  </div>
                ) : null}

                {/* Embedded NL Action Draft Cards attached to persisted assistant turn */}
                {msgDrafts.length > 0 ? (
                  <NlActionDraftCards
                    compact
                    drafts={msgDrafts}
                    warnings={msgNlMeta?.warnings}
                    unmatchedLines={msgNlMeta?.unmatchedLines}
                    onCommitted={handleNlDraftsCommitted}
                  />
                ) : null}
              </div>
            )
          })}

          {/* Offline CSV / TSV Clipboard Paste Detection Banner (v1.9.5) */}
          {csvPasteBanner ? (
            <div
              role="status"
              data-testid="ai-drawer-csv-paste-banner"
              className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-md)] border px-3 py-2 text-[11.5px]"
              style={{
                backgroundColor: 'var(--accent-soft)',
                borderColor: 'var(--accent-border)',
                color: 'var(--ink-primary)'
              }}
            >
              <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                <FileSpreadsheet
                  size={13.5}
                  strokeWidth={1.85}
                  className="shrink-0"
                  style={{ color: 'var(--accent)' }}
                />
                <span className="font-semibold">
                  {t('aiDrawer.csvPasteDetected', {
                    valid: csvPasteBanner.validCount,
                    total: csvPasteBanner.totalRows,
                    defaultValue: 'Parsed {{valid}}/{{total}} CSV row(s) offline'
                  })}
                </span>
                <Badge tone="neutral">{csvPasteBanner.presetName}</Badge>
                <Badge tone="ok">
                  {t('aiDrawer.csvPasteOfflineBadge', { defaultValue: '100% Local' })}
                </Badge>
              </div>
              <button
                type="button"
                onClick={() => {
                  setCsvPasteBanner(null)
                  setPendingNlDrafts([])
                  setPendingNlWarnings([])
                  setPendingNlUnmatchedLines([])
                }}
                aria-label={t('window.close')}
                className="fv-icon-btn !h-5 !w-5 shrink-0"
              >
                <X size={11} strokeWidth={2} />
              </button>
            </div>
          ) : null}

          {/* Live Unpersisted NL Action Drafts fallback */}
          {pendingNlDrafts.length > 0 ? (
            <NlActionDraftCards
              compact
              drafts={pendingNlDrafts}
              warnings={pendingNlWarnings}
              unmatchedLines={pendingNlUnmatchedLines}
              onDraftsChange={setPendingNlDrafts}
              onCommitted={(res) => {
                handleNlDraftsCommitted(res)
                if (res.committedCount > 0 && res.failedCount === 0) {
                  setCsvPasteBanner(null)
                  setPendingNlDrafts([])
                  setPendingNlWarnings([])
                  setPendingNlUnmatchedLines([])
                }
              }}
              onClear={() => {
                setCsvPasteBanner(null)
                setPendingNlDrafts([])
                setPendingNlWarnings([])
                setPendingNlUnmatchedLines([])
              }}
            />
          ) : null}

          {/* Live Streaming Output Preview */}
          {isBusy || agentStreamState.liveText ? (
            <div
              data-testid="ai-drawer-stream-preview"
              className="space-y-1.5 rounded-[8px] border p-2.5"
              style={{
                backgroundColor: 'var(--bg-subtle)',
                borderColor: 'var(--border-hairline)'
              }}
            >
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <span className="flex items-center gap-1.5 font-medium" style={{ color: 'var(--accent)' }}>
                  {isBusy ? <RefreshCw size={11} strokeWidth={2} className="fv-spin" /> : null}
                  <span>{isBusy ? t('intel:running') : t('intel:agentStreamPhaseCompleted')}</span>
                </span>
                <div className="flex items-center gap-2">
                  {agentStreamState.elapsedMs > 0 ? (
                    <span className="font-mono tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                      {t('intel:agentStreamElapsed', {
                        seconds: (agentStreamState.elapsedMs / 1000).toFixed(1)
                      })}
                    </span>
                  ) : null}
                  {!isBusy && agentStreamState.liveText ? (
                    <button
                      type="button"
                      onClick={clearAgentStream}
                      className="text-[10.5px] hover:underline"
                      style={{ color: 'var(--ink-muted)' }}
                    >
                      {t('intel:agentStreamClear')}
                    </button>
                  ) : null}
                </div>
              </div>
              <pre
                ref={streamBoxRef}
                className="m-0 max-h-40 overflow-y-auto font-mono text-[11px] leading-relaxed whitespace-pre-wrap"
                style={{ color: 'var(--ink-secondary)' }}
              >
                {privacyBlur
                  ? t('intel:agentStreamHidden')
                  : agentStreamState.liveText || t('intel:agentStreamWaiting')}
              </pre>
            </div>
          ) : null}

          {/* Latest Follow-Up Answer Preview (shown when not already duplicated inside chat stream) */}
          {latestFollowUp && !isBusy && !latestFollowUpAlreadyInStream ? (
            <div
              data-testid="ai-drawer-latest-reply"
              className="space-y-1.5 rounded-[8px] border p-2.5"
              style={{
                backgroundColor: 'var(--bg-subtle)',
                borderColor: 'var(--border-hairline)'
              }}
            >
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <button
                  type="button"
                  data-testid={`ai-cited-symbol-${latestFollowUp.symbol}`}
                  onClick={() => handleOpenCitedSymbol(latestFollowUp.symbol)}
                  className="inline-flex items-center gap-1 font-semibold hover:underline"
                  style={{ color: 'var(--ink-primary)' }}
                >
                  <span>
                    {t('aiDrawer.latestAnswer', { defaultValue: 'Latest Local Reply' })} ·{' '}
                    {privacyBlur ? '••••' : latestFollowUp.symbol}
                  </span>
                  <ArrowUpRight size={11} strokeWidth={2} style={{ color: 'var(--accent)' }} />
                </button>
                <span className="text-[11px] font-medium" style={{ color: 'var(--ink-muted)' }}>
                  {formatProviderLabel(latestFollowUp.provider)}
                </span>
              </div>
              {privacyBlur ? (
                <p
                  className="m-0 text-[12px] leading-relaxed"
                  style={{ color: 'var(--ink-secondary)' }}
                >
                  {t('aiDrawer.answerHidden', {
                    defaultValue: '•••••• Reply hidden in privacy mode'
                  })}
                </p>
              ) : (
                <div className="max-h-44 overflow-y-auto">
                  <SafeMarkdownBlock
                    content={latestFollowUp.answerText || latestFollowUp.warnings.join(' · ') || '--'}
                  />
                </div>
              )}
            </div>
          ) : null}

          <div ref={messageStreamEndRef} />
        </section>
      </div>

      {/* Bottom Docked Compact Composer + 3 Crisp 1-Click Quick Chips */}
      <div
        className="flex shrink-0 flex-col gap-2 border-t px-3 py-2.5"
        style={{
          borderColor: 'var(--border-hairline)',
          backgroundColor: 'var(--bg-chrome)'
        }}
      >
        {/* Smart Steward 1-Click Workflow Chips (Audit & Repair / Beginner Checkup) */}
        <div
          data-testid="ai-drawer-steward-chips"
          className="grid grid-cols-2 gap-1.5"
        >
          <button
            type="button"
            data-testid="ai-chip-audit-repair"
            onClick={() => openStewardWorkflow('audit', true)}
            className="flex items-center justify-center gap-1 rounded-[7px] border px-2 py-1 text-center text-[11px] font-medium transition-colors hover:bg-[var(--bg-hover)]"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--accent-border)',
              color: 'var(--ink-primary)'
            }}
          >
            <Wrench size={11} strokeWidth={1.9} className="shrink-0" style={{ color: 'var(--accent)' }} />
            <span className="truncate">{t('agent:workbench.chipAuditRepair')}</span>
          </button>
          <button
            type="button"
            data-testid="ai-chip-beginner-checkup"
            onClick={() => openStewardWorkflow('coach', true)}
            className="flex items-center justify-center gap-1 rounded-[7px] border px-2 py-1 text-center text-[11px] font-medium transition-colors hover:bg-[var(--bg-hover)]"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--status-ok-border)',
              color: 'var(--ink-primary)'
            }}
          >
            <HeartPulse size={11} strokeWidth={1.9} className="shrink-0" style={{ color: 'var(--status-ok)' }} />
            <span className="truncate">{t('agent:workbench.chipBeginnerCheckup')}</span>
          </button>
        </div>

        {/* 3 Crisp 1-Click Quick Prompt Chips */}
        <div
          data-testid="ai-drawer-quick-chips"
          className="grid grid-cols-3 gap-1.5"
        >
          <button
            type="button"
            data-testid="ai-chip-nl-bookkeeping"
            aria-pressed={nlMode}
            disabled={isBusy}
            onClick={() => handleQuickChip('nl_bookkeeping')}
            className="flex items-center justify-center gap-1 rounded-[7px] border px-2 py-1.5 text-center text-[11px] font-medium transition-colors hover:bg-[var(--bg-hover)]"
            style={{
              backgroundColor: nlMode ? 'var(--accent-soft)' : 'var(--bg-surface)',
              borderColor: nlMode ? 'var(--accent-border)' : 'var(--border-hairline)',
              color: nlMode ? 'var(--accent)' : 'var(--ink-primary)'
            }}
          >
            <Sparkles size={11.5} strokeWidth={1.85} className="shrink-0" style={{ color: 'var(--accent)' }} />
            <span className="truncate">
              {t('aiDrawer.chipNlBookkeeping', { defaultValue: '1-Line Bookkeeping' })}
            </span>
          </button>

          <button
            type="button"
            data-testid="ai-chip-risk-check"
            disabled={isBusy}
            onClick={() => handleQuickChip('risk_check')}
            className="flex items-center justify-center gap-1 rounded-[7px] border px-2 py-1.5 text-center text-[11px] font-medium transition-colors hover:bg-[var(--bg-hover)]"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-hairline)',
              color: 'var(--ink-primary)'
            }}
          >
            <ShieldCheck size={11.5} strokeWidth={1.85} className="shrink-0" style={{ color: 'var(--status-ok)' }} />
            <span className="truncate">
              {t('aiDrawer.chipRiskCheck', { defaultValue: 'Portfolio Risk Check' })}
            </span>
          </button>

          <button
            type="button"
            data-testid="ai-chip-cash-deploy"
            disabled={isBusy}
            onClick={() => handleQuickChip('cash_deploy')}
            className="flex items-center justify-center gap-1 rounded-[7px] border px-2 py-1.5 text-center text-[11px] font-medium transition-colors hover:bg-[var(--bg-hover)]"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-hairline)',
              color: 'var(--ink-primary)'
            }}
          >
            <Wallet size={11.5} strokeWidth={1.85} className="shrink-0" style={{ color: 'var(--accent)' }} />
            <span className="truncate">
              {t('aiDrawer.chipCashDeploy', { defaultValue: 'Invest Today' })}
            </span>
          </button>
        </div>

        {/* NL Bookkeeping Active Mode Hint */}
        {nlMode ? (
          <div
            data-testid="ai-drawer-nl-mode-badge"
            className="flex items-center justify-between gap-2 rounded-[6px] border px-2.5 py-1 text-[11px]"
            style={{
              backgroundColor: 'var(--accent-soft)',
              borderColor: 'var(--accent-border)',
              color: 'var(--accent)'
            }}
          >
            <span className="flex min-w-0 items-center gap-1.5 truncate font-medium">
              <Sparkles size={11} strokeWidth={2} className="shrink-0" />
              <span className="truncate">
                {t('aiDrawer.nlModeActiveHint', {
                  defaultValue: '1-Line Bookkeeping ready · Press Enter to parse locally into draft cards'
                })}
              </span>
            </span>
            <button
              type="button"
              onClick={() => setNlMode(false)}
              aria-label={t('window.close')}
              className="shrink-0 rounded p-0.5 hover:opacity-75"
              style={{ color: 'var(--accent)' }}
            >
              <X size={11} strokeWidth={2} />
            </button>
          </div>
        ) : null}

        {isActiveProviderNotReady && !nlMode ? (
          <div
            data-testid="ai-drawer-cli-not-ready-banner"
            className="flex flex-col gap-1.5 rounded-[7px] border px-2.5 py-2 text-[11px]"
            style={{
              backgroundColor: cliWarnEmphasized
                ? 'var(--status-warn-soft)'
                : 'var(--bg-subtle)',
              borderColor: cliWarnEmphasized
                ? 'var(--status-warn-border)'
                : 'var(--border-hairline)',
              color: 'var(--ink-primary)'
            }}
          >
            <div className="flex items-start gap-1.5">
              <AlertTriangle
                size={12.5}
                strokeWidth={1.85}
                className="mt-0.5 shrink-0"
                style={{ color: 'var(--status-warn)' }}
              />
              <span className="leading-snug" style={{ color: 'var(--ink-secondary)' }}>
                {activeProvider === 'ollama'
                  ? t('aiDrawer.ollamaNotReadyBanner', {
                      url: ollamaBaseUrl,
                      defaultValue:
                        'Local Ollama ({{url}}) is not reachable yet. Start Ollama locally or configure its URL in Settings.'
                    })
                  : t('aiDrawer.cliNotReadyBanner', {
                      provider: formatProviderLabel(activeProvider),
                      defaultValue:
                        '{{provider}} is not detected or bound yet. Detect and bind an installed local CLI first to avoid timeouts.'
                    })}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                data-testid="ai-drawer-detect-bind-cli-btn"
                disabled={detectingAndBinding || isBusy}
                onClick={() => void handleDetectAndBindCli()}
                className="fv-btn fv-btn-primary !h-6 !px-2 !text-[10.5px]"
              >
                <RefreshCw
                  size={10.5}
                  strokeWidth={1.9}
                  className={detectingAndBinding ? 'fv-spin' : ''}
                />
                <span>
                  {activeProvider === 'ollama'
                    ? t('aiDrawer.detectOllamaBtn', { defaultValue: 'Re-detect Local Ollama' })
                    : detectingAndBinding
                      ? t('aiDrawer.detectingCli', { defaultValue: 'Detecting local CLIs...' })
                      : t('aiDrawer.detectAndBindCli', {
                          defaultValue: 'One-Click Detect & Bind Local CLI'
                        })}
                </span>
              </button>
              <button
                type="button"
                onClick={() =>
                  activeProvider === 'ollama'
                    ? openSettingsSection('agent')
                    : openMarketIntelTab('decision')
                }
                className="text-[10.5px] font-medium hover:underline"
                style={{ color: 'var(--accent)' }}
              >
                {t('aiDrawer.openCliSetup', { defaultValue: 'Configure manually' })}
              </button>
            </div>
          </div>
        ) : null}

        {/* Friendly Inline OCR Setup / Fallback Guide (never raw scary errors) */}
        {ocrGuideNotice ? (
          <div
            data-testid="ai-drawer-ocr-guide-card"
            className="flex flex-col gap-1.5 rounded-[7px] border px-2.5 py-2 text-[11px]"
            style={{
              backgroundColor: 'var(--bg-subtle)',
              borderColor: 'var(--border-strong)',
              color: 'var(--ink-primary)'
            }}
          >
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-start gap-1.5">
                <ImagePlus
                  size={13}
                  strokeWidth={1.85}
                  className="mt-0.5 shrink-0"
                  style={{ color: 'var(--accent)' }}
                />
                <div className="min-w-0 leading-snug" style={{ color: 'var(--ink-secondary)' }}>
                  {ocrGuideNotice.reason === 'too_large'
                    ? t('aiDrawer.ocrGuideTooLarge', {
                        defaultValue:
                          'Screenshot exceeds the 10 MiB limit. Crop to the holdings table or import via CSV.'
                      })
                    : ocrGuideNotice.reason === 'empty'
                      ? t('aiDrawer.ocrGuideEmpty', {
                          defaultValue:
                            'No holdings or trades were detected in this screenshot. Try cropping closer, typing 1-line bookkeeping, or importing CSV.'
                        })
                      : t('aiDrawer.ocrGuideSetup', {
                          defaultValue:
                            'Local OCR engine is not ready yet (Tesseract or Ollama vision). Configure OCR in Settings or import directly via CSV.'
                        })}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setOcrGuideNotice(null)}
                aria-label={t('window.close')}
                className="fv-icon-btn !h-5 !w-5 shrink-0"
              >
                <X size={11} strokeWidth={2} />
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-2 pl-5">
              <button
                type="button"
                data-testid="ai-drawer-ocr-open-settings-btn"
                onClick={() => openSettingsSection('agent')}
                className="fv-btn !h-6 !px-2 !text-[10.5px]"
              >
                <Settings size={10.5} strokeWidth={1.85} />
                <span>
                  {t('aiDrawer.ocrOpenSettingsBtn', { defaultValue: 'OCR Setup in Settings' })}
                </span>
              </button>
              <button
                type="button"
                data-testid="ai-drawer-ocr-open-csv-btn"
                onClick={() => openModal('csv_import')}
                className="fv-btn fv-btn-ghost !h-6 !px-2 !text-[10.5px]"
              >
                <FileSpreadsheet size={10.5} strokeWidth={1.85} />
                <span>{t('aiDrawer.ocrOpenCsvBtn', { defaultValue: 'CSV / Paste Import' })}</span>
              </button>
            </div>
          </div>
        ) : null}

        {submitError ? (
          <div
            role="alert"
            className="space-y-1 rounded-[7px] border px-2.5 py-1.5 text-[11px]"
            style={{
              backgroundColor: 'var(--status-danger-soft)',
              borderColor: 'var(--status-danger-border)',
              color: 'var(--status-danger)'
            }}
          >
            <div>{submitError}</div>
            {!nlMode ? (
              <button
                type="button"
                onClick={() => openMarketIntelTab('decision')}
                className="text-[10.5px] font-medium underline"
                style={{ color: 'var(--ink-primary)' }}
              >
                {t('aiDrawer.configureCliHint', {
                  defaultValue: 'Open Local Research to detect and bind a local CLI.'
                })}
              </button>
            ) : null}
          </div>
        ) : null}

        {/* Hidden Image File Picker for Screenshot OCR */}
        <input
          ref={imageFileInputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          data-testid="ai-drawer-image-file-input"
          onChange={handleImageFileSelected}
          className="hidden"
        />

        <div
          className="flex flex-col gap-1.5 rounded-[8px] border p-2 transition-colors"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: nlMode ? 'var(--accent-border)' : 'var(--border-strong)'
          }}
        >
          {/* Sleek Inline Pasted Screenshot Preview Pill */}
          {pastedImage ? (
            <div
              data-testid="ai-drawer-pasted-image-pill"
              className="flex items-center justify-between gap-2 rounded-[6px] border px-2 py-1 text-[11px]"
              style={{
                backgroundColor: 'var(--bg-subtle)',
                borderColor: 'var(--accent-border)'
              }}
            >
              <div className="flex min-w-0 items-center gap-2">
                <img
                  src={pastedImage.dataUrl}
                  alt={t('aiDrawer.pastedImageAlt', { defaultValue: 'Pasted screenshot preview' })}
                  className={`h-7 w-7 shrink-0 rounded-[4px] border object-cover ${
                    privacyBlur ? 'blur-[6px]' : ''
                  }`}
                  style={{ borderColor: 'var(--border-hairline)' }}
                />
                <div className="min-w-0">
                  <div className="truncate font-medium" style={{ color: 'var(--ink-primary)' }}>
                    {privacyBlur ? '••••••' : pastedImage.name}
                  </div>
                  <div className="flex items-center gap-1.5 text-[10px] tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                    {pastedImage.width && pastedImage.height ? (
                      <span>
                        {pastedImage.width}×{pastedImage.height}
                      </span>
                    ) : null}
                    {runningOcr ? (
                      <span className="inline-flex items-center gap-1" style={{ color: 'var(--accent)' }}>
                        <RefreshCw size={9.5} strokeWidth={2} className="fv-spin" />
                        <span>
                          {t('aiDrawer.ocrScanning', { defaultValue: 'Scanning locally…' })}
                        </span>
                      </span>
                    ) : null}
                  </div>
                </div>
              </div>
              <button
                type="button"
                data-testid="ai-drawer-pasted-image-remove-btn"
                disabled={runningOcr}
                onClick={() => {
                  setPastedImage(null)
                  setOcrGuideNotice(null)
                }}
                aria-label={t('aiDrawer.removePastedImageAria', {
                  defaultValue: 'Remove attached screenshot'
                })}
                className="fv-icon-btn !h-5 !w-5 shrink-0"
              >
                <X size={11} strokeWidth={2} />
              </button>
            </div>
          ) : null}

          <textarea
            ref={promptInputRef}
            data-testid="ai-drawer-prompt-input"
            aria-label={t('aiDrawer.askPlaceholder', {
              defaultValue: 'Ask local Codex / Claude / AGY / Ollama or enter a bookkeeping note…'
            })}
            rows={2}
            value={questionDraft}
            onChange={(e) => setQuestionDraft(e.target.value)}
            onPaste={handleComposerPaste}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                void handleSubmit()
              }
            }}
            disabled={isBusy}
            placeholder={t('aiDrawer.askPlaceholder', {
              defaultValue: 'Ask local Codex / Claude / AGY / Ollama or enter a bookkeeping note…'
            })}
            className="w-full resize-none border-0 bg-transparent p-0 text-[12px] leading-relaxed outline-none"
            style={{ color: 'var(--ink-primary)' }}
          />

          <div className="flex items-center justify-between gap-1.5 pt-0.5">
            <div className="flex min-w-0 items-center gap-1">
              <select
                aria-label={t('aiDrawer.focusTarget', { defaultValue: 'Focus symbol or portfolio' })}
                data-testid="ai-drawer-target-select"
                value={selectedTargetKey}
                onChange={(e) => setSelectedTargetKey(e.target.value)}
                disabled={isBusy}
                className="fv-select !h-6 max-w-[155px] !py-0 !text-[11px]"
              >
                <option value={PORTFOLIO_TARGET_KEY}>{t('intel:portfolio')}</option>
                {focusTargets.map((item) => (
                  <option key={item.key} value={item.key}>
                    {privacyBlur ? '••••••' : item.label}
                  </option>
                ))}
              </select>

              <button
                type="button"
                data-testid="ai-drawer-paste-image-btn"
                disabled={isBusy}
                onClick={() => imageFileInputRef.current?.click()}
                aria-label={t('aiDrawer.pasteImageBtnAria', {
                  defaultValue: 'Upload or paste screenshot for local OCR (Ctrl+V)'
                })}
                title={t('aiDrawer.pasteImageBtnAria', {
                  defaultValue: 'Upload or paste screenshot for local OCR (Ctrl+V)'
                })}
                className="fv-icon-btn !h-6 !w-6 shrink-0"
              >
                <ImagePlus size={12.5} strokeWidth={1.85} />
              </button>
            </div>

            {isBusy ? (
              <button
                type="button"
                onClick={() => void cancelLocalAgentRun()}
                className="fv-btn fv-btn-danger !h-6 !px-2.5 !text-[11px]"
              >
                <Square size={10.5} strokeWidth={2} />
                <span>{t('intel:stop')}</span>
              </button>
            ) : (
              <div className="flex shrink-0 items-center gap-1">
                {/* Quiet Secondary Icon Button for Generating Full Research Brief */}
                <button
                  type="button"
                  data-testid="ai-drawer-run-brief-btn"
                  disabled={isBusy}
                  onClick={() => void handleSubmit('', { skipNlParse: true, runFullBrief: true })}
                  aria-label={t('aiDrawer.runBrief')}
                  title={t('aiDrawer.runBrief')}
                  className="fv-icon-btn !h-6 !w-6 shrink-0"
                >
                  <FileText size={12} strokeWidth={1.85} />
                </button>

                <button
                  type="button"
                  data-testid="ai-drawer-send-btn"
                  onClick={() => void handleSubmit()}
                  className="inline-flex h-6 items-center gap-1 rounded-full px-2.5 text-[11px] font-semibold transition-opacity hover:opacity-90"
                  style={{
                    backgroundColor: 'var(--accent)',
                    color: 'var(--ink-inverse)'
                  }}
                >
                  <Send size={11} strokeWidth={2} />
                  <span>
                    {nlMode
                      ? t('aiDrawer.parseNlBtn', { defaultValue: 'Parse & Preview' })
                      : t('aiDrawer.sendBtn', { defaultValue: 'Send' })}
                  </span>
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
        </>
      )}
    </aside>
  )
}
