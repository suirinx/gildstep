import { useTranslation } from 'react-i18next'
import { useSystemText } from '@renderer/i18n'
import { useEffect, useState } from 'react'
import {
  AlertTriangle,
  Bell,
  Bot,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Cpu,
  FileKey2,
  History,
  KeyRound,
  Lock,
  Power,
  Plus,
  RefreshCw,
  ScanText,
  Send,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  Trash2
} from 'lucide-react'
import {
  DEFAULT_MCP_DOMAIN_PERMISSIONS,
  OCR_ENGINE_MODES,
  REDACTED_WEBHOOK_PROVIDERS,
  type EmergencyKitContactItem,
  type EmergencyKitExportResult,
  type McpAccessMode,
  type McpActionAuditRecord,
  type McpDomainPermissions,
  type OcrEngineMode,
  type OllamaModelInfo,
  type RedactedWebhookConfigRecord,
  type RedactedWebhookProvider
} from '@shared/types/domain'
import type { VerifyEmergencyKitResult } from '@shared/types/ipc'
import { containsEmergencyKitSecret } from '@shared/engine/emergencyKit'
import { useAppStore } from '../../stores/useAppStore'
import { Badge, type BadgeTone } from '../common/Badge'
import { Dialog } from '../common/Dialog'
import { MaskedValue } from '../common/MaskedValue'
import { McpAutonomyParityCard } from '../agent/McpAutonomyParityCard'

const MCP_READ_ONLY_TOOL_COUNT = 38
const MCP_TOTAL_TOOL_COUNT = 64

function normalizeByokEndpointForCompare(rawUrl: string): string {
  const trimmed = rawUrl.trim()
  if (!trimmed) return ''
  try {
    const parsed = new URL(trimmed)
    const protocol = parsed.protocol.toLowerCase()
    const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase()
    const port = parsed.port || (protocol === 'https:' ? '443' : protocol === 'http:' ? '80' : '')
    const pathname = parsed.pathname.replace(/\/+$/, '') || '/'
    return `${protocol}//${host}:${port}${pathname}`
  } catch {
    return trimmed
  }
}

function auditCategoryTone(category: McpActionAuditRecord['category']): BadgeTone {
  if (category === 'destructive') return 'danger'
  if (category === 'write') return 'warn'
  return 'neutral'
}

function auditOutcomeTone(outcome: McpActionAuditRecord['outcome']): BadgeTone {
  if (outcome === 'allowed' || outcome === 'approval_approved') return 'ok'
  if (outcome === 'approval_timeout') return 'warn'
  return 'danger'
}

function formatAuditTimestamp(iso: string): string {
  if (!iso) return '--'
  return iso.replace('T', ' ').slice(0, 19)
}

export interface V5SettingsSectionsProps {
  /** Optional initial expanded state for the MCP action audit log panel (useful in SSR tests) */
  initialMcpAuditOpen?: boolean
  /** Optional initial state for the full-control confirmation dialog (useful in SSR tests) */
  initialFullControlConfirmOpen?: boolean
  /** Optional initial expanded state for the local Ollama panel (useful in SSR tests) */
  initialOllamaPanelOpen?: boolean
  /** Optional initial expanded state for the redacted webhook panel (useful in SSR tests) */
  initialWebhookPanelOpen?: boolean
  /** Optional section subset so SettingsView can compose exact visual order across groups */
  sections?: ReadonlyArray<'mcp' | 'ocr' | 'emergency_kit'>
  /** Optional initial expanded state for the collapsible Screenshot OCR panel */
  initialOcrOpen?: boolean
  /** Optional initial expanded state for the MCP developer config panel (useful in SSR tests) */
  initialMcpDevOpen?: boolean
}

export function V5SettingsSections({
  initialMcpAuditOpen,
  initialFullControlConfirmOpen,
  initialOllamaPanelOpen,
  initialWebhookPanelOpen,
  sections,
  initialOcrOpen,
  initialMcpDevOpen
}: V5SettingsSectionsProps) {
  const showMcp = !sections || sections.includes('mcp')
  const showOcr = !sections || sections.includes('ocr')
  const showEmergencyKit = !sections || sections.includes('emergency_kit')
  const isServerRender = typeof document === 'undefined'
  const { t, i18n } = useTranslation('settings')
  const systemText = useSystemText()
  const OCR_MODE_OPTIONS: Array<{ mode: OcrEngineMode; label: string; hint: string }> = [
    {
      mode: 'local_tesseract',
      label: t('ocr.tesseract'),
      hint: t('ocr.local')
    },
    {
      mode: 'ollama_local',
      label: t('ocr.ollama'),
      hint: t('ocr.loopback')
    },
    {
      mode: 'byok_multimodal',
      label: t('ocr.byok'),
      hint: t('ocr.remote')
    }
  ]

  const ocrSettings = useAppStore((s) => s.ocrSettings)
  const mcpSettings = useAppStore((s) => s.mcpSettings)
  const mcpStatus = useAppStore((s) => s.mcpStatus)
  const mcpActionAudit = useAppStore((s) => s.mcpActionAudit)
  const agentConfig = useAppStore((s) => s.agentConfig)
  const privacyBlur = useAppStore((s) => s.security.privacyBlur)
  const loadOcrSettings = useAppStore((s) => s.loadOcrSettings)
  const updateOcrSettings = useAppStore((s) => s.updateOcrSettings)
  const loadMcpStatus = useAppStore((s) => s.loadMcpStatus)
  const loadMcpActionAudit = useAppStore((s) => s.loadMcpActionAudit)
  const updateMcpSettings = useAppStore((s) => s.updateMcpSettings)
  const rotateMcpToken = useAppStore((s) => s.rotateMcpToken)
  const loadAgentWorkbenchData = useAppStore((s) => s.loadAgentWorkbenchData)
  const updateAgentConfig = useAppStore((s) => s.updateAgentConfig)
  const runEpochGuarded = useAppStore((s) => s.runEpochGuarded)
  const exportEmergencyKit = useAppStore((s) => s.exportEmergencyKit)
  const verifyEmergencyKit = useAppStore((s) => s.verifyEmergencyKit)
  const pushToast = useAppStore((s) => s.pushToast)

  // 1. OCR Settings state
  const [ocrOpen, setOcrOpen] = useState<boolean>(() => initialOcrOpen ?? isServerRender)
  const [ocrMode, setOcrMode] = useState<OcrEngineMode>('local_tesseract')
  const [tesseractPath, setTesseractPath] = useState('')
  const [tesseractLang, setTesseractLang] = useState('chi_sim+eng')
  const [ollamaBaseUrl, setOllamaBaseUrl] = useState('http://127.0.0.1:11434')
  const [ollamaModel, setOllamaModel] = useState('qwen2.5vl:7b')
  const [byokEndpointUrl, setByokEndpointUrl] = useState('')
  const [byokModel, setByokModel] = useState('')
  const [byokApiKeyDraft, setByokApiKeyDraft] = useState('')
  const [savingOcr, setSavingOcr] = useState(false)

  // 2. Local MCP state (Read-Only / Full Amounts / Full Control)
  const [mcpEnabled, setMcpEnabled] = useState(() => mcpSettings?.enabled ?? false)
  const [mcpAccessMode, setMcpAccessMode] = useState<McpAccessMode>(
    () => mcpSettings?.accessMode ?? 'privacy_ratio_only'
  )
  const [confirmFullAmounts, setConfirmFullAmounts] = useState(
    () => mcpSettings?.accessMode === 'full_amounts'
  )
  const [fullControlConfirmOpen, setFullControlConfirmOpen] = useState(
    () => initialFullControlConfirmOpen ?? false
  )
  const [auditLogOpen, setAuditLogOpen] = useState(() => initialMcpAuditOpen ?? true)
  const [mcpDevOpen, setMcpDevOpen] = useState<boolean>(() => initialMcpDevOpen ?? isServerRender)
  const [mcpHttpEnabled, setMcpHttpEnabled] = useState(() => mcpSettings?.httpEnabled ?? false)
  const [mcpHttpPort, setMcpHttpPort] = useState(() => String(mcpSettings?.httpPort || 19450))
  const [domainPermissions, setDomainPermissions] = useState<McpDomainPermissions>(() => ({
    ...DEFAULT_MCP_DOMAIN_PERMISSIONS,
    ...(mcpSettings?.domainPermissions ?? {}),
    liveTradeApproval: false
  }))
  const [killSwitchActive, setKillSwitchActive] = useState<boolean>(
    () => Boolean(mcpSettings?.killSwitchActive ?? mcpStatus?.killSwitchActive ?? false)
  )
  const [togglingKillSwitch, setTogglingKillSwitch] = useState(false)
  const [savingMcp, setSavingMcp] = useState(false)
  const [rotatingToken, setRotatingToken] = useState(false)
  const [newlyRotatedToken, setNewlyRotatedToken] = useState<string | null>(null)
  const [copiedField, setCopiedField] = useState<'stdio' | 'token' | null>(null)

  // 2B. Local 127.0.0.1 Ollama Agent Connection state
  const [ollamaPanelOpen, setOllamaPanelOpen] = useState(() => initialOllamaPanelOpen ?? true)
  const [agentOllamaUrl, setAgentOllamaUrl] = useState(
    () => agentConfig?.ollamaBaseUrl || 'http://127.0.0.1:11434'
  )
  const [agentOllamaModel, setAgentOllamaModel] = useState(() => agentConfig?.ollamaModel || '')
  const [discoveredOllamaModels, setDiscoveredOllamaModels] = useState<OllamaModelInfo[]>([])
  const [ollamaReachable, setOllamaReachable] = useState<boolean | null>(null)
  const [detectingOllama, setDetectingOllama] = useState(false)
  const [savingOllama, setSavingOllama] = useState(false)

  // 2C. Post-Market Auto-Review + Zero-Amount Redacted Webhook state
  const [webhookPanelOpen, setWebhookPanelOpen] = useState(() => initialWebhookPanelOpen ?? true)
  const [webhookConfig, setWebhookConfig] = useState<RedactedWebhookConfigRecord | null>(null)
  const [webhookEnabled, setWebhookEnabled] = useState(false)
  const [webhookProvider, setWebhookProvider] = useState<RedactedWebhookProvider>('feishu')
  const [webhookUrlDraft, setWebhookUrlDraft] = useState('')
  const [autoPostMarketReview, setAutoPostMarketReview] = useState(false)
  const [savingWebhook, setSavingWebhook] = useState(false)
  const [testingWebhook, setTestingWebhook] = useState(false)

  // 3. Personal Asset Emergency Kit state
  const [ownerDisplayName, setOwnerDisplayName] = useState('')
  type ContactDraft = Omit<EmergencyKitContactItem, 'role'> & {
    role?: string
    roleKey: 'kit.emergency' | 'kit.contact'
  }
  const [contactDrafts, setContacts] = useState<ContactDraft[]>([
    { roleKey: 'kit.emergency', name: '', note: '' }
  ])
  const contacts = contactDrafts.map(({ roleKey, role, name, note }) => ({
    role: role ?? t(roleKey), name, note
  }))
  const [instructionsDraft, setHandlingInstructions] = useState<string | null>(null)
  const handlingInstructions = instructionsDraft ?? t('kit.instructions')
  const [includeHoldingsSummary, setIncludeHoldingsSummary] = useState(true)
  const [includeCreditCards, setIncludeCreditCards] = useState(true)
  const [kitPassphrase, setKitPassphrase] = useState('')
  const [kitConfirmPassphrase, setKitConfirmPassphrase] = useState('')
  const [exportingKit, setExportingKit] = useState(false)
  const [lastExportResult, setLastExportResult] = useState<EmergencyKitExportResult | null>(null)

  const [verifyPassphrase, setVerifyPassphrase] = useState('')
  const [verifyingKit, setVerifyingKit] = useState(false)
  const [verifyResult, setVerifyResult] = useState<VerifyEmergencyKitResult | null>(null)
  const [kitError, setKitError] = useState<string | null>(null)

  useEffect(() => setKitError(null), [i18n.language])

  useEffect(() => {
    if (initialOcrOpen) {
      setOcrOpen(true)
    }
  }, [initialOcrOpen])

  useEffect(() => {
    if (showOcr) {
      void loadOcrSettings()
    }
    if (!showMcp) return
    void loadMcpStatus()
    void loadMcpActionAudit({ limit: 50 })
    if (!agentConfig) {
      void loadAgentWorkbenchData()
    }
    void runEpochGuarded(
      (api) => {
        if (typeof api.getRedactedWebhookConfig !== 'function') {
          return Promise.resolve({
            ok: false as const,
            error: 'INTERNAL_ERROR' as const,
            message: ''
          })
        }
        return api.getRedactedWebhookConfig()
      },
      (cfg) => {
        setWebhookConfig(cfg)
        setWebhookEnabled(cfg.enabled)
        setWebhookProvider(cfg.provider)
        setAutoPostMarketReview(cfg.autoPostMarketReview)
      }
    )
  }, [
    agentConfig,
    loadAgentWorkbenchData,
    loadMcpActionAudit,
    loadMcpStatus,
    loadOcrSettings,
    runEpochGuarded,
    showMcp,
    showOcr
  ])

  useEffect(() => {
    if (!agentConfig) return
    setAgentOllamaUrl(agentConfig.ollamaBaseUrl || 'http://127.0.0.1:11434')
    setAgentOllamaModel(agentConfig.ollamaModel || '')
    if (agentConfig.autoPostMarketReview !== undefined && !webhookConfig) {
      setAutoPostMarketReview(Boolean(agentConfig.autoPostMarketReview))
    }
  }, [agentConfig, webhookConfig])

  useEffect(() => {
    if (!ocrSettings) return
    setOcrMode(ocrSettings.engineMode)
    setTesseractPath(ocrSettings.tesseractPath ?? '')
    setTesseractLang(ocrSettings.tesseractLang || 'chi_sim+eng')
    setOllamaBaseUrl(ocrSettings.ollamaBaseUrl || 'http://127.0.0.1:11434')
    setOllamaModel(ocrSettings.ollamaModel || 'qwen2.5vl:7b')
    setByokEndpointUrl(ocrSettings.byokEndpointUrl || '')
    setByokModel(ocrSettings.byokModel || '')
  }, [ocrSettings])

  useEffect(() => {
    if (!mcpSettings) return
    setMcpEnabled(mcpSettings.enabled)
    setMcpAccessMode(mcpSettings.accessMode)
    setConfirmFullAmounts(mcpSettings.accessMode === 'full_amounts')
    setMcpHttpEnabled(mcpSettings.httpEnabled)
    setMcpHttpPort(String(mcpSettings.httpPort || 19450))
    setDomainPermissions({
      ...DEFAULT_MCP_DOMAIN_PERMISSIONS,
      ...(mcpSettings.domainPermissions ?? {}),
      liveTradeApproval: false
    })
    setKillSwitchActive(Boolean(mcpSettings.killSwitchActive ?? mcpStatus?.killSwitchActive ?? false))
  }, [mcpSettings, mcpStatus?.killSwitchActive])

  const byokEndpointChanged =
    Boolean(ocrSettings?.hasByokApiKey) &&
    normalizeByokEndpointForCompare(byokEndpointUrl) !==
      normalizeByokEndpointForCompare(ocrSettings?.byokEndpointUrl ?? '')

  const handleCopyText = async (text: string, field: 'stdio' | 'token') => {
    try {
      await navigator.clipboard.writeText(text)
      setCopiedField(field)
      window.setTimeout(() => setCopiedField((cur) => (cur === field ? null : cur)), 1800)
    } catch {
      pushToast({ tone: 'warn', title: t('copyFailed') })
    }
  }

  const handleSaveOcr = async () => {
    setSavingOcr(true)
    try {
      const res = await updateOcrSettings({
        engineMode: ocrMode,
        tesseractPath: tesseractPath.trim() || null,
        tesseractLang: tesseractLang.trim() || 'chi_sim+eng',
        ollamaBaseUrl: ollamaBaseUrl.trim() || 'http://127.0.0.1:11434',
        ollamaModel: ollamaModel.trim() || 'qwen2.5vl:7b',
        byokEnabled: ocrMode === 'byok_multimodal',
        byokEndpointUrl: byokEndpointUrl.trim(),
        byokModel: byokModel.trim(),
        ...(byokApiKeyDraft.trim() ? { byokApiKey: byokApiKeyDraft.trim() } : {})
      })
      if (!res) return
      if (!res.ok) {
        pushToast({ tone: 'danger', title: t('ocr.failed'), description: res.message })
        return
      }
      setByokApiKeyDraft('')
      pushToast({ tone: 'ok', title: t('ocr.saved') })
    } finally {
      setSavingOcr(false)
    }
  }

  const handleClearByokKey = async () => {
    setSavingOcr(true)
    try {
      const res = await updateOcrSettings({ clearByokApiKey: true })
      if (res && res.ok) {
        setByokApiKeyDraft('')
        pushToast({ tone: 'ok', title: t('ocr.cleared') })
      } else if (res && !res.ok) {
        pushToast({ tone: 'danger', title: t('ocr.clearFailed'), description: res.message })
      }
    } finally {
      setSavingOcr(false)
    }
  }

  const commitSaveMcp = async () => {
    const portNum = Number.parseInt(mcpHttpPort, 10)
    if (mcpHttpEnabled && (!Number.isInteger(portNum) || portNum < 1024 || portNum > 65535)) {
      pushToast({ tone: 'danger', title: t('mcp.invalid'), description: t('mcp.portHint') })
      return
    }
    setSavingMcp(true)
    try {
      const res = await updateMcpSettings({
        enabled: mcpEnabled,
        accessMode: mcpAccessMode,
        httpEnabled: mcpEnabled ? mcpHttpEnabled : false,
        httpPort: Number.isInteger(portNum) ? portNum : 19450,
        domainPermissions: {
          ...domainPermissions,
          liveTradeApproval: false
        },
        killSwitchActive
      })
      if (!res) return
      if (!res.ok) {
        pushToast({ tone: 'danger', title: t('mcp.failed'), description: res.message })
        return
      }
      setFullControlConfirmOpen(false)
      void loadMcpActionAudit({ limit: 50 })
      pushToast({
        tone: 'ok',
        title: res.data.settings.enabled
          ? res.data.settings.accessMode === 'full_control'
            ? t('mcp.updatedFullControl', {
                epoch: res.data.status.permissionEpoch,
                defaultValue: 'Local MCP Agent updated (Full Control · Epoch #{{epoch}})'
              })
            : t('mcp.updated', { epoch: res.data.status.permissionEpoch })
          : t('mcp.off')
      })
    } finally {
      setSavingMcp(false)
    }
  }

  const handleSaveMcp = async () => {
    if (mcpAccessMode === 'full_amounts' && !confirmFullAmounts) {
      pushToast({
        tone: 'warn',
        title: t('mcp.confirmRequired'),
        description: t('mcp.recommend')
      })
      return
    }
    if (mcpAccessMode === 'full_control' && mcpSettings?.accessMode !== 'full_control') {
      setFullControlConfirmOpen(true)
      return
    }
    await commitSaveMcp()
  }

  const handleToggleKillSwitch = async () => {
    if (togglingKillSwitch) return
    const nextState = !killSwitchActive
    setTogglingKillSwitch(true)
    try {
      const res = await updateMcpSettings({ killSwitchActive: nextState })
      if (!res) return
      if (!res.ok) {
        pushToast({ tone: 'danger', title: t('mcp.failed'), description: res.message })
        return
      }
      const persisted = Boolean(res.data.settings.killSwitchActive)
      setKillSwitchActive(persisted)
      void loadMcpActionAudit({ limit: 50 })
      pushToast({
        tone: persisted ? 'danger' : 'ok',
        title: persisted
          ? t('mcp.killSwitchActivatedToast', {
              defaultValue: 'Emergency Kill Switch engaged: all MCP & Agent tool calls paused'
            })
          : t('mcp.killSwitchResumedToast', {
              defaultValue: 'Emergency Kill Switch released: MCP & Agent permissions restored'
            })
      })
    } finally {
      setTogglingKillSwitch(false)
    }
  }

  const handleDetectOllama = async () => {
    if (detectingOllama) return
    setDetectingOllama(true)
    try {
      const res = await runEpochGuarded(
        (api) => {
          if (typeof api.listLocalOllamaModels !== 'function') {
            return Promise.resolve({
              ok: false as const,
              error: 'INTERNAL_ERROR' as const,
              message: t('ollama.unavailable', {
                defaultValue: 'Local Ollama detection is unavailable.'
              })
            })
          }
          return api.listLocalOllamaModels({
            baseUrl: agentOllamaUrl.trim() || 'http://127.0.0.1:11434'
          })
        },
        (data) => {
          setDiscoveredOllamaModels(data.models)
          setOllamaReachable(data.reachable)
          if (data.reachable) {
            if (!agentOllamaModel && data.models[0]?.name) {
              setAgentOllamaModel(data.models[0].name)
            }
            pushToast({
              tone: 'ok',
              title: t('ollama.detectedToast', {
                count: data.models.length,
                defaultValue: 'Connected to local Ollama · {{count}} model(s) detected'
              })
            })
          } else {
            pushToast({
              tone: 'warn',
              title: t('ollama.unreachableToast', {
                defaultValue: 'Local Ollama not reachable on 127.0.0.1'
              }),
              description: data.errorMessage ?? undefined
            })
          }
        }
      )
      if (res && !res.ok && res.error !== 'LOCKED') {
        pushToast({
          tone: 'danger',
          title: t('ollama.detectFailedToast', { defaultValue: 'Ollama check blocked or failed' }),
          description: res.message
        })
      }
    } finally {
      setDetectingOllama(false)
    }
  }

  const handleSaveOllama = async () => {
    if (savingOllama) return
    setSavingOllama(true)
    try {
      const res = await updateAgentConfig({
        ollamaBaseUrl: agentOllamaUrl.trim() || 'http://127.0.0.1:11434',
        ollamaModel: agentOllamaModel.trim() || null
      })
      if (res && res.ok) {
        pushToast({
          tone: 'ok',
          title: t('ollama.savedToast', { defaultValue: 'Local Ollama connection saved' })
        })
      } else if (res && !res.ok && res.error !== 'LOCKED') {
        pushToast({
          tone: 'danger',
          title: t('saveFailed'),
          description: res.message
        })
      }
    } finally {
      setSavingOllama(false)
    }
  }

  const handleSaveWebhook = async (clearUrl = false) => {
    if (savingWebhook) return
    setSavingWebhook(true)
    try {
      const res = await runEpochGuarded(
        (api) => {
          if (typeof api.updateRedactedWebhookConfig !== 'function') {
            return Promise.resolve({
              ok: false as const,
              error: 'INTERNAL_ERROR' as const,
              message: t('saveFailed')
            })
          }
          return api.updateRedactedWebhookConfig({
            enabled: webhookEnabled,
            provider: webhookProvider,
            autoPostMarketReview,
            ...(clearUrl
              ? { clearWebhookUrl: true }
              : webhookUrlDraft.trim()
                ? { webhookUrl: webhookUrlDraft.trim() }
                : {})
          })
        },
        (cfg) => {
          setWebhookConfig(cfg)
          setWebhookEnabled(cfg.enabled)
          setWebhookProvider(cfg.provider)
          setAutoPostMarketReview(cfg.autoPostMarketReview)
          setWebhookUrlDraft('')
          pushToast({
            tone: 'ok',
            title: clearUrl
              ? t('webhook.clearedToast', { defaultValue: 'Redacted webhook URL removed' })
              : t('webhook.savedToast', { defaultValue: 'Post-market & redacted webhook settings saved' })
          })
        }
      )
      if (res && res.ok) {
        void updateAgentConfig({ autoPostMarketReview })
      } else if (res && !res.ok && res.error !== 'LOCKED') {
        pushToast({
          tone: 'danger',
          title: t('webhook.saveFailedToast', { defaultValue: 'Could not save webhook settings' }),
          description: res.message
        })
      }
    } finally {
      setSavingWebhook(false)
    }
  }

  const handleTestWebhook = async () => {
    if (testingWebhook) return
    setTestingWebhook(true)
    try {
      const res = await runEpochGuarded(
        (api) => {
          if (typeof api.testRedactedWebhook !== 'function') {
            return Promise.resolve({
              ok: false as const,
              error: 'INTERNAL_ERROR' as const,
              message: t('webhook.testFailedToast', { defaultValue: 'Redacted webhook test failed' })
            })
          }
          return api.testRedactedWebhook()
        },
        (result) => {
          pushToast({
            tone: result.sent ? 'ok' : 'warn',
            title: result.sent
              ? t('webhook.testSentToast', {
                  host: result.endpointHost ?? webhookProvider,
                  defaultValue: 'Redacted zero-amount test sent to {{host}}'
                })
              : t('webhook.testFailedToast', { defaultValue: 'Redacted webhook test failed' }),
            description: result.message
          })
        }
      )
      if (res && !res.ok && res.error !== 'LOCKED') {
        pushToast({
          tone: 'danger',
          title: t('webhook.testFailedToast', { defaultValue: 'Redacted webhook test failed' }),
          description: res.message
        })
      }
    } finally {
      setTestingWebhook(false)
    }
  }

  const handleRotateMcpToken = async () => {
    setRotatingToken(true)
    try {
      const res = await rotateMcpToken()
      if (!res) return
      if (!res.ok) {
        pushToast({ tone: 'danger', title: t('mcp.rotateFailed'), description: res.message })
        return
      }
      setNewlyRotatedToken(res.data.token)
      pushToast({
        tone: 'ok',
        title: t('mcp.rotated', { epoch: res.data.permissionEpoch }),
        description: t('mcp.tokenHint')
      })
    } finally {
      setRotatingToken(false)
    }
  }

  const handleExportKit = async (e: React.FormEvent) => {
    e.preventDefault()
    setKitError(null)
    if (!ownerDisplayName.trim()) {
      setKitError(t('kit.ownerRequired'))
      return
    }
    if (kitPassphrase.length < 8) {
      setKitError(t('kit.short'))
      return
    }
    if (kitPassphrase !== kitConfirmPassphrase) {
      setKitError(t('kit.mismatch'))
      return
    }

    // A default role is prefilled even for an untouched optional contact.
    const cleanedContacts = contacts.filter((c) => c.name.trim() || c.note.trim())
    if (containsEmergencyKitSecret({ ownerDisplayName, contacts, handlingInstructions }, kitPassphrase)) {
      setKitError(t('backend:kitSensitiveInput'))
      return
    }

    setExportingKit(true)
    try {
      const res = await exportEmergencyKit({
        passphrase: kitPassphrase,
        ownerDisplayName: ownerDisplayName.trim(),
        contacts: cleanedContacts,
        handlingInstructions: handlingInstructions.trim(),
        includeHoldingsSummary,
        includeCreditCards
      })
      if (!res) return
      if (!res.ok) {
        if (res.error !== 'CANCELLED') {
          setKitError(res.message)
        }
        return
      }
      setLastExportResult(res.data)
      setKitPassphrase('')
      setKitConfirmPassphrase('')
      pushToast({
        tone: 'ok',
        title: t('kit.exported'),
        description: res.data.filePath
      })
    } finally {
      setExportingKit(false)
    }
  }

  const handleVerifyKit = async () => {
    setKitError(null)
    setVerifyResult(null)
    if (verifyPassphrase.length < 1) {
      setKitError(t('kit.required'))
      return
    }
    setVerifyingKit(true)
    try {
      const res = await verifyEmergencyKit({ passphrase: verifyPassphrase })
      if (!res) return
      if (!res.ok) {
        if (res.error !== 'CANCELLED') {
          setKitError(res.message)
        }
        return
      }
      setVerifyResult(res.data)
      setVerifyPassphrase('')
      pushToast({
        tone: res.data.valid ? 'ok' : 'danger',
        title: res.data.valid ? t('kit.verified') : t('kit.failed'),
        description: res.data.message
      })
    } finally {
      setVerifyingKit(false)
    }
  }

  const ocrSection = showOcr ? (
    /* 6. Screenshot OCR Engine (Offline OCR / Ollama / BYOK) */
    <section
      id="ocr-settings-section"
      data-testid="settings-ocr-section"
      className="fv-panel overflow-hidden"
    >
      <div
        className="flex flex-wrap items-center justify-between gap-2 px-4 py-3"
        style={{
          borderBottom: ocrOpen ? '1px solid var(--border-hairline)' : 'none',
          backgroundColor: 'var(--bg-chrome)'
        }}
      >
        <button
          type="button"
          data-testid="settings-ocr-toggle"
          aria-expanded={ocrOpen}
          onClick={() => setOcrOpen((v) => !v)}
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
        >
          {ocrOpen ? (
            <ChevronDown size={14} strokeWidth={1.9} style={{ color: 'var(--ink-muted)' }} />
          ) : (
            <ChevronRight size={14} strokeWidth={1.9} style={{ color: 'var(--ink-muted)' }} />
          )}
          <ScanText size={15} strokeWidth={1.8} style={{ color: 'var(--accent)' }} />
          <h2 className="m-0 text-[13.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
            {t('ocr.title')}
          </h2>
        </button>
        <Badge tone={ocrMode === 'byok_multimodal' ? 'warn' : 'ok'}>
          {ocrMode === 'local_tesseract'
            ? t('ocr.localEngine')
            : ocrMode === 'ollama_local'
              ? t('ocr.ollamaEngine')
              : t('ocr.byokEngine')}
        </Badge>
      </div>

      {ocrOpen ? (
        <div className="space-y-4 p-4">
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
            {OCR_MODE_OPTIONS.filter((opt) => OCR_ENGINE_MODES.includes(opt.mode)).map((opt) => {
              const active = ocrMode === opt.mode
              return (
                <button
                  key={opt.mode}
                  type="button"
                  onClick={() => setOcrMode(opt.mode)}
                  className="flex flex-col items-start gap-1 rounded-[6px] border p-3 text-left transition-colors"
                  style={{
                    backgroundColor: active ? 'var(--accent-soft)' : 'var(--bg-surface)',
                    borderColor: active ? 'var(--accent-border)' : 'var(--border-hairline)'
                  }}
                >
                  <span className="text-[12.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                    {opt.label}
                  </span>
                  <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                    {opt.hint}
                  </span>
                </button>
              )
            })}
          </div>

          {ocrMode === 'local_tesseract' ? (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="flex flex-col gap-1 sm:col-span-2">
                <label htmlFor="ocr-tesseract-path" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                  {t('ocr.path')}
                </label>
                <input
                  id="ocr-tesseract-path"
                  value={tesseractPath}
                  onChange={(e) => setTesseractPath(e.target.value)}
                  placeholder={t('ocr.executable')}
                  className="fv-input font-mono-num"
                />
              </div>
              <div className="flex flex-col gap-1">
                <label htmlFor="ocr-tesseract-lang" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                  {t('ocr.language')}
                </label>
                <input
                  id="ocr-tesseract-lang"
                  value={tesseractLang}
                  onChange={(e) => setTesseractLang(e.target.value)}
                  placeholder="chi_sim+eng"
                  className="fv-input font-mono-num"
                />
              </div>
            </div>
          ) : null}

          {ocrMode === 'ollama_local' ? (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1">
                <label htmlFor="ocr-ollama-url" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                  {t('ocr.address')}
                </label>
                <input
                  id="ocr-ollama-url"
                  value={ollamaBaseUrl}
                  onChange={(e) => setOllamaBaseUrl(e.target.value)}
                  placeholder="http://127.0.0.1:11434"
                  className="fv-input font-mono-num"
                />
              </div>
              <div className="flex flex-col gap-1">
                <label htmlFor="ocr-ollama-model" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                  {t('ocr.model')}
                </label>
                <input
                  id="ocr-ollama-model"
                  value={ollamaModel}
                  onChange={(e) => setOllamaModel(e.target.value)}
                  placeholder="qwen2.5vl:7b"
                  className="fv-input font-mono-num"
                />
              </div>
            </div>
          ) : null}

          {ocrMode === 'byok_multimodal' ? (
            <div className="space-y-3 rounded-[6px] border p-3.5" style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}>
              {ocrSettings && !ocrSettings.safeStorageAvailable ? (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-[6px] border px-3 py-2 text-[12px]"
                  style={{
                    backgroundColor: 'var(--status-danger-soft)',
                    borderColor: 'var(--status-danger-border)',
                    color: 'var(--status-danger)'
                  }}
                >
                  <ShieldAlert size={14} strokeWidth={1.85} className="mt-0.5 shrink-0" />
                  <span>
                    {t('ocr.noStorage')}
                  </span>
                </div>
              ) : null}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="flex flex-col gap-1">
                  <label htmlFor="ocr-byok-url" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                    {t('ocr.url')}
                  </label>
                  <input
                    id="ocr-byok-url"
                    value={byokEndpointUrl}
                    onChange={(e) => setByokEndpointUrl(e.target.value)}
                    placeholder="https://api.example.com/v1/chat/completions"
                    className="fv-input font-mono-num"
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <label htmlFor="ocr-byok-model" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                    {t('ocr.modelId')}
                  </label>
                  <input
                    id="ocr-byok-model"
                    value={byokModel}
                    onChange={(e) => setByokModel(e.target.value)}
                    placeholder="gpt-4.1-mini / gemini-2.5-flash"
                    className="fv-input font-mono-num"
                  />
                </div>
              </div>

              {ocrSettings?.secretError ? (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-[6px] border px-3 py-2 text-[12px]"
                  style={{
                    backgroundColor: 'var(--status-danger-soft)',
                    borderColor: 'var(--status-danger-border)',
                    color: 'var(--status-danger)'
                  }}
                >
                  <ShieldAlert size={14} strokeWidth={1.85} className="mt-0.5 shrink-0" />
                  <span>{systemText(ocrSettings.secretError)}</span>
                </div>
              ) : null}

              <div className="flex flex-wrap items-end justify-between gap-2.5">
                <div className="min-w-[240px] flex-1 flex-col gap-1 flex">
                  <div className="flex items-center gap-2">
                    <label htmlFor="ocr-byok-key" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                      {t('ocr.key')}
                    </label>
                    {byokEndpointChanged ? (
                      <Badge tone="warn">{t('ocr.changed')}</Badge>
                    ) : ocrSettings?.byokCredentialState === 'decryption_failed' ? (
                      <Badge tone="danger">{t('decryptFailed')}</Badge>
                    ) : ocrSettings?.byokCredentialState === 'reauth_required' ? (
                      <Badge tone="warn">{t('reauthorize')}</Badge>
                    ) : ocrSettings?.hasByokApiKey ? (
                      <Badge tone="ok">{t('ocr.encrypted')}</Badge>
                    ) : (
                      <Badge tone="neutral">{t('ocr.none')}</Badge>
                    )}
                  </div>
                  <input
                    id="ocr-byok-key"
                    type="password"
                    autoComplete="off"
                    value={byokApiKeyDraft}
                    onChange={(e) => setByokApiKeyDraft(e.target.value)}
                    placeholder={
                      byokEndpointChanged
                        ? t('ocr.newKey')
                        : ocrSettings?.hasByokApiKey
                          ? t('ocr.keepKey')
                          : t('ocr.enterKey')
                    }
                    className="fv-input font-mono-num"
                  />
                  <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                    {t('ocr.binding')}
                  </span>
                </div>

                {ocrSettings?.hasByokApiKey ? (
                  <button
                    type="button"
                    disabled={savingOcr}
                    onClick={() => void handleClearByokKey()}
                    className="fv-btn fv-btn-danger !h-8"
                  >
                    <Trash2 size={13} strokeWidth={1.8} />
                    <span>{t('ocr.clear')}</span>
                  </button>
                ) : null}
              </div>
            </div>
          ) : null}

          <div className="flex items-center justify-end">
            <button
              type="button"
              disabled={savingOcr}
              onClick={() => void handleSaveOcr()}
              className="fv-btn fv-btn-primary"
            >
              <span>{savingOcr ? t('saving') : t('ocr.save')}</span>
            </button>
          </div>
        </div>
      ) : null}
    </section>
  ) : null

  const mcpSection = showMcp ? (
    /* 7. Local AI Agent & Permission Control Center (Read-Only / Full Access) */
    <section
      id="mcp-permission-section"
      data-testid="settings-mcp-permission-section"
      className="fv-panel overflow-hidden"
    >
        <div
          className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3"
          style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-chrome)' }}
        >
          <div className="flex items-center gap-2">
            <Bot size={15} strokeWidth={1.8} style={{ color: 'var(--accent)' }} />
            <h2 className="m-0 text-[13.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
              {t('mcp.title', {
                defaultValue: 'Local AI Agent & Permission Control Center (Read-Only / Full Access)'
              })}
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <Badge
              tone={
                mcpStatus?.enabled
                  ? mcpStatus.accessMode === 'full_control'
                    ? 'warn'
                    : 'ok'
                  : 'neutral'
              }
            >
              {mcpStatus?.enabled
                ? mcpStatus.accessMode === 'full_control'
                  ? t('mcp.enabledFullControl', { defaultValue: 'Enabled (Full Control)' })
                  : t('mcp.enabled')
                : t('mcp.disabled')}
            </Badge>
            {mcpStatus?.accessMode === 'full_control' ? (
              <Badge tone="danger">{t('mcp.mcpModeFullControl')}</Badge>
            ) : mcpStatus?.accessMode === 'full_amounts' ? (
              <Badge tone="warn">{t('mcp.full')}</Badge>
            ) : mcpStatus ? (
              <Badge tone="ok">{t('mcp.ratios')}</Badge>
            ) : null}
          </div>
        </div>

        <div className="space-y-4 p-4">
          {/* Offline Boundary Notice */}
          <div
            className="flex items-start gap-2 rounded-[6px] border px-3 py-2.5 text-[12px]"
            style={{
              backgroundColor: 'var(--status-warn-soft)',
              borderColor: 'var(--status-warn-border)',
              color: 'var(--ink-primary)'
            }}
          >
            <AlertTriangle size={14} strokeWidth={1.85} className="mt-0.5 shrink-0" style={{ color: 'var(--status-warn)' }} />
            <span>
              {mcpAccessMode === 'full_control'
                ? t('mcp.boundaryFullControl', {
                    defaultValue:
                      'Full Agent Control is selected. Screen lock and sleep rotate the bearer token even without a PIN. Locking, switching ledgers, or revoking access cancels pending requests; destructive actions always require in-app approval and an automatic backup.'
                  })
                : t('mcp.boundary')}{' '}
              <strong>{t('mcp.cloud')}</strong>
              {mcpAccessMode !== 'full_control' && mcpSettings?.offlineBoundaryNote
                ? ` ${systemText(mcpSettings.offlineBoundaryNote)}`
                : ''}
            </span>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <label className="flex items-center gap-2 text-[13px] font-medium" style={{ color: 'var(--ink-primary)' }}>
              <input
                type="checkbox"
                checked={mcpEnabled}
                onChange={(e) => setMcpEnabled(e.target.checked)}
              />
              <span>
                {t('mcp.enableToggle', {
                  defaultValue:
                    'Enable local MCP Agent collaboration interface (permissions strictly governed by the access mode & domain matrix below)'
                })}
              </span>
            </label>

            {/* v1.9.0 Emergency Red Kill Switch */}
            <button
              type="button"
              data-testid="mcp-kill-switch-btn"
              aria-pressed={killSwitchActive}
              disabled={togglingKillSwitch}
              onClick={() => void handleToggleKillSwitch()}
              className="fv-btn fv-btn-danger !h-8 shrink-0 font-semibold"
              style={
                killSwitchActive
                  ? {
                      backgroundColor: 'var(--status-danger)',
                      borderColor: 'var(--status-danger)',
                      color: 'var(--ink-inverse)'
                    }
                  : undefined
              }
            >
              <Power size={13} strokeWidth={2.1} />
              <span>
                {killSwitchActive
                  ? t('mcp.killSwitchResumeBtn', { defaultValue: 'Kill Switch ACTIVE · Resume MCP' })
                  : t('mcp.killSwitchPauseBtn', { defaultValue: 'Emergency Kill Switch (Pause All)' })}
              </span>
            </button>
          </div>

          {killSwitchActive ? (
            <div
              role="alert"
              data-testid="mcp-kill-switch-active-banner"
              className="flex items-start gap-2 rounded-[6px] border px-3 py-2.5 text-[12px]"
              style={{
                backgroundColor: 'var(--status-danger-soft)',
                borderColor: 'var(--status-danger-border)',
                color: 'var(--status-danger)'
              }}
            >
              <ShieldAlert size={15} strokeWidth={1.9} className="mt-0.5 shrink-0" />
              <span>
                {t('mcp.killSwitchActiveNotice', {
                  defaultValue:
                    'Emergency Kill Switch is engaged. All local MCP and Agent tool executions are immediately blocked until you resume.'
                })}
              </span>
            </div>
          ) : null}

          {/* Access Mode Radio */}
          <div className="space-y-2 rounded-[6px] border p-3.5" style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}>
            <div className="text-[12px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
              {t('mcp.access')}
            </div>
            <div className="grid grid-cols-1 gap-2.5 lg:grid-cols-3">
              <label
                data-testid="mcp-mode-privacy_ratio_only"
                className="flex cursor-pointer items-start gap-2 rounded-[6px] border p-2.5 text-[12px]"
                style={{
                  backgroundColor:
                    mcpAccessMode === 'privacy_ratio_only' ? 'var(--bg-surface)' : 'transparent',
                  borderColor:
                    mcpAccessMode === 'privacy_ratio_only'
                      ? 'var(--accent-border)'
                      : 'var(--border-hairline)'
                }}
              >
                <input
                  type="radio"
                  name="mcp-access-mode"
                  checked={mcpAccessMode === 'privacy_ratio_only'}
                  onChange={() => {
                    setMcpAccessMode('privacy_ratio_only')
                    setConfirmFullAmounts(false)
                  }}
                />
                <span>
                  <strong style={{ color: 'var(--ink-primary)' }}>{t('mcp.ratios')}</strong>
                  <span className="mt-0.5 block text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                    {t('mcp.ratiosHint')}
                  </span>
                </span>
              </label>

              <label
                data-testid="mcp-mode-full_amounts"
                className="flex cursor-pointer items-start gap-2 rounded-[6px] border p-2.5 text-[12px]"
                style={{
                  backgroundColor:
                    mcpAccessMode === 'full_amounts' ? 'var(--bg-surface)' : 'transparent',
                  borderColor:
                    mcpAccessMode === 'full_amounts'
                      ? 'var(--status-warn-border)'
                      : 'var(--border-hairline)'
                }}
              >
                <input
                  type="radio"
                  name="mcp-access-mode"
                  checked={mcpAccessMode === 'full_amounts'}
                  onChange={() => setMcpAccessMode('full_amounts')}
                />
                <span>
                  <strong style={{ color: 'var(--ink-primary)' }}>{t('mcp.full')}</strong>
                  <span className="mt-0.5 block text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                    {t('mcp.fullHint')}
                  </span>
                </span>
              </label>

              <label
                data-testid="mcp-mode-full_control"
                className="flex cursor-pointer items-start gap-2 rounded-[6px] border p-2.5 text-[12px]"
                style={{
                  backgroundColor:
                    mcpAccessMode === 'full_control' ? 'var(--bg-surface)' : 'transparent',
                  borderColor:
                    mcpAccessMode === 'full_control'
                      ? 'var(--status-warn-border)'
                      : 'var(--border-hairline)'
                }}
              >
                <input
                  type="radio"
                  name="mcp-access-mode"
                  checked={mcpAccessMode === 'full_control'}
                  onChange={() => {
                    setMcpAccessMode('full_control')
                    setConfirmFullAmounts(false)
                  }}
                />
                <span>
                  <strong style={{ color: 'var(--ink-primary)' }}>
                    {t('mcp.mcpModeFullControl')}
                  </strong>
                  <span className="mt-0.5 block text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                    {t('mcp.mcpModeFullControlDesc')}
                  </span>
                </span>
              </label>
            </div>

            {mcpAccessMode === 'full_amounts' ? (
              <label className="flex items-center gap-2 pt-1 text-[12px]" style={{ color: 'var(--status-warn)' }}>
                <input
                  type="checkbox"
                  checked={confirmFullAmounts}
                  onChange={(e) => setConfirmFullAmounts(e.target.checked)}
                />
                <span>{t('mcp.confirm')}</span>
              </label>
            ) : null}

            {mcpAccessMode === 'full_control' ? (
              <div
                role="alert"
                data-testid="mcp-full-control-guardrail-banner"
                className="mt-1 flex items-start gap-2 rounded-[6px] border px-3 py-2.5 text-[12px]"
                style={{
                  backgroundColor: 'var(--status-warn-soft)',
                  borderColor: 'var(--status-warn-border)',
                  color: 'var(--ink-primary)'
                }}
              >
                <ShieldAlert
                  size={15}
                  strokeWidth={1.85}
                  className="mt-0.5 shrink-0"
                  style={{ color: 'var(--status-warn)' }}
                />
                <div className="space-y-1">
                  <div className="font-semibold" style={{ color: 'var(--status-warn)' }}>
                    {t('mcp.mcpModeFullControlWarning')}
                  </div>
                  <div className="text-[11.5px] leading-relaxed" style={{ color: 'var(--ink-secondary)' }}>
                    {t('mcp.mcpFullControlGuardrails')}
                  </div>
                </div>
              </div>
            ) : null}
          </div>

          {/* Unified Agent Autonomy Policy, 64 Tools / Resources / SSE Status, Pause/Resume & Recent Undo Journal */}
          <McpAutonomyParityCard />

          {/* v1.9.0 Fine-Grained MCP Domain Permission Matrix + Permanently Locked Live Broker Approval */}
          <div
            data-testid="mcp-domain-permissions-panel"
            className="space-y-2.5 rounded-[6px] border p-3.5"
            style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-[12px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                {t('mcp.domainsTitle', { defaultValue: 'Fine-Grained Domain Permissions' })}
              </div>
              <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                {t('mcp.domainsHint', {
                  defaultValue: 'Enforced on top of Access Mode for every MCP tool call'
                })}
              </span>
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {(
                [
                  {
                    key: 'ledgerRead',
                    label: t('mcp.domainLedgerRead', { defaultValue: 'Ledger Read' }),
                    desc: t('mcp.domainLedgerReadHint', {
                      defaultValue: 'Portfolio ratios, holdings, cashflow & risk'
                    })
                  },
                  {
                    key: 'ledgerWrite',
                    label: t('mcp.domainLedgerWrite', { defaultValue: 'Ledger Write' }),
                    desc: t('mcp.domainLedgerWriteHint', {
                      defaultValue: 'Record trades, alerts & watchlist updates'
                    })
                  },
                  {
                    key: 'marketSync',
                    label: t('mcp.domainMarketSync', { defaultValue: 'Market Sync' }),
                    desc: t('mcp.domainMarketSyncHint', {
                      defaultValue: 'Public quotes, OHLCV & catalysts'
                    })
                  },
                  {
                    key: 'wealthPlanning',
                    label: t('mcp.domainWealthPlanning', { defaultValue: 'Wealth Planning' }),
                    desc: t('mcp.domainWealthPlanningHint', {
                      defaultValue: 'Goals, SIP plans & Portfolio X-Ray'
                    })
                  },
                  {
                    key: 'brokerReadPreview',
                    label: t('mcp.domainBrokerPreview', { defaultValue: 'Broker Read Preview' }),
                    desc: t('mcp.domainBrokerPreviewHint', {
                      defaultValue: 'Read-only broker diff previews'
                    })
                  }
                ] as const
              ).map((item) => (
                <label
                  key={item.key}
                  data-testid={`mcp-domain-${item.key}`}
                  className="flex cursor-pointer items-start gap-2 rounded-[6px] border p-2.5 text-[11.5px]"
                  style={{
                    backgroundColor: domainPermissions[item.key]
                      ? 'var(--bg-surface)'
                      : 'transparent',
                    borderColor: domainPermissions[item.key]
                      ? 'var(--border-strong)'
                      : 'var(--border-hairline)'
                  }}
                >
                  <input
                    type="checkbox"
                    checked={domainPermissions[item.key]}
                    onChange={(e) =>
                      setDomainPermissions((prev) => ({
                        ...prev,
                        [item.key]: e.target.checked,
                        liveTradeApproval: false
                      }))
                    }
                    className="mt-0.5"
                  />
                  <span className="min-w-0">
                    <strong className="block" style={{ color: 'var(--ink-primary)' }}>
                      {item.label}
                    </strong>
                    <span className="mt-0.5 block text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
                      {item.desc}
                    </span>
                  </span>
                </label>
              ))}

              {/* Permanently Locked Live Broker Trading Approval */}
              <div
                data-testid="mcp-domain-liveTradeApproval"
                className="flex items-start gap-2 rounded-[6px] border p-2.5 text-[11.5px]"
                style={{
                  backgroundColor: 'var(--status-danger-soft)',
                  borderColor: 'var(--status-danger-border)'
                }}
              >
                <Lock
                  size={13.5}
                  strokeWidth={2}
                  className="mt-0.5 shrink-0"
                  style={{ color: 'var(--status-danger)' }}
                />
                <div className="min-w-0 space-y-1">
                  <strong className="block" style={{ color: 'var(--ink-primary)' }}>
                    {t('mcp.domainLiveTrade', { defaultValue: 'Live Broker Trading Approval' })}
                  </strong>
                  <Badge tone="danger">
                    {t('mcp.domainLiveTradeLocked', {
                      defaultValue: 'Permanently Locked · Off'
                    })}
                  </Badge>
                </div>
              </div>
            </div>
          </div>

          {/* Collapsible Developer Configuration (Stdio Bridge, 127.0.0.1 HTTP, Bearer Token, Telemetry & Tool List) */}
          <div
            data-testid="mcp-dev-advanced-panel"
            className="overflow-hidden rounded-[6px] border"
            style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
          >
            <div
              className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
              style={{
                borderBottom: mcpDevOpen ? '1px solid var(--border-hairline)' : 'none',
                backgroundColor: 'var(--bg-chrome)'
              }}
            >
              <button
                type="button"
                data-testid="mcp-dev-advanced-toggle"
                aria-expanded={mcpDevOpen}
                onClick={() => setMcpDevOpen((v) => !v)}
                className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-[12px] font-semibold"
                style={{ color: 'var(--ink-primary)' }}
              >
                {mcpDevOpen ? (
                  <ChevronDown size={13.5} strokeWidth={1.9} style={{ color: 'var(--ink-muted)' }} />
                ) : (
                  <ChevronRight size={13.5} strokeWidth={1.9} style={{ color: 'var(--ink-muted)' }} />
                )}
                <Terminal size={13.5} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
                <span className="truncate">
                  {t('mcp.devAdvancedTitle', {
                    defaultValue: 'Developer Config (Stdio Bridge, Local HTTP & Token)'
                  })}
                </span>
                <Badge tone="neutral" className="shrink-0">
                  {t('mcp.devToolCountBadge', {
                    readCount: MCP_READ_ONLY_TOOL_COUNT,
                    totalCount: MCP_TOTAL_TOOL_COUNT,
                    defaultValue: '{{readCount}} Read-Only / {{totalCount}} Total Tools'
                  })}
                </Badge>
              </button>
            </div>

            {mcpDevOpen ? (
              <div className="space-y-3 p-3.5" style={{ backgroundColor: 'var(--bg-surface)' }}>
                {mcpStatus ? (
                  <div
                    data-testid="mcp-dev-telemetry-strip"
                    className="flex flex-wrap items-center gap-1.5 text-[11px]"
                  >
                    <Badge tone="accent">{t('mcp.epoch', { epoch: mcpStatus.permissionEpoch })}</Badge>
                    <Badge tone="neutral">{t('mcp.blocked', { total: mcpStatus.blockedByLockCount })}</Badge>
                  </div>
                ) : null}

                {/* Stdio Bridge Command Box (surfaces bundled mcp-stdio-bridge.js & all 32 read-only / 46 total MCP tools) */}
                {mcpSettings?.stdioBridgeAvailable && mcpSettings.stdioBridgeCommand ? (
                  <div className="space-y-2 rounded-[6px] border p-3" style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="text-[12px] font-medium" style={{ color: 'var(--ink-primary)' }}>
                        {t('mcp.bridge')}
                      </div>
                      <Badge tone="ok">
                        {mcpAccessMode === 'full_control'
                          ? t('mcp.readyFullControl', {
                              readCount: MCP_READ_ONLY_TOOL_COUNT,
                              totalCount: MCP_TOTAL_TOOL_COUNT,
                              defaultValue: '{{totalCount}} MCP tools ready ({{readCount}} read-only + approval-gated writes)'
                            })
                          : t('mcp.ready', {
                              readCount: MCP_READ_ONLY_TOOL_COUNT,
                              totalCount: MCP_TOTAL_TOOL_COUNT,
                              defaultValue: '{{readCount}} read-only tools ready ({{totalCount}} total)'
                            })}
                      </Badge>
                    </div>
                    <div className="flex items-center gap-2">
                      <code
                        className="flex-1 overflow-x-auto rounded-[6px] border px-3 py-2 font-mono-num text-[11.5px] whitespace-nowrap"
                        style={{
                          backgroundColor: 'var(--bg-surface)',
                          borderColor: 'var(--border-hairline)',
                          color: 'var(--ink-primary)'
                        }}
                      >
                        {mcpSettings.stdioBridgeCommand}
                      </code>
                      <button
                        type="button"
                        onClick={() => void handleCopyText(mcpSettings.stdioBridgeCommand, 'stdio')}
                        className="fv-btn !h-8 shrink-0"
                      >
                        {copiedField === 'stdio' ? <Check size={13} strokeWidth={2} /> : <Copy size={13} strokeWidth={1.8} />}
                        <span>{copiedField === 'stdio' ? t('copied') : t('mcp.copy')}</span>
                      </button>
                    </div>
                    <div className="text-[11px] leading-[1.45]" style={{ color: 'var(--ink-muted)' }}>
                      {t('mcp.tools', {
                        readCount: MCP_READ_ONLY_TOOL_COUNT,
                        totalCount: MCP_TOTAL_TOOL_COUNT
                      })}
                    </div>
                  </div>
                ) : (
                  <div
                    className="space-y-1 rounded-[6px] border px-3 py-2 text-[11.5px]"
                    style={{
                      backgroundColor: 'var(--bg-subtle)',
                      borderColor: 'var(--border-hairline)',
                      color: 'var(--ink-muted)'
                    }}
                  >
                    <div>
                      {mcpAccessMode === 'full_control'
                        ? t('mcp.missingFullControl', {
                            readCount: MCP_READ_ONLY_TOOL_COUNT,
                            totalCount: MCP_TOTAL_TOOL_COUNT,
                            defaultValue:
                              'The bundled mcp-stdio-bridge.js is missing. Use the local HTTP endpoint and a bearer token below to connect local MCP Agent tools.'
                          })
                        : t('mcp.missing', {
                            readCount: MCP_READ_ONLY_TOOL_COUNT,
                            totalCount: MCP_TOTAL_TOOL_COUNT
                          })}
                    </div>
                  </div>
                )}

                {/* Optional 127.0.0.1 HTTP + Bearer Token */}
                <div
                  className="space-y-3 rounded-[6px] border p-3.5"
                  style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="flex items-center gap-2 text-[12.5px] font-medium" style={{ color: 'var(--ink-primary)' }}>
                      <input
                        type="checkbox"
                        disabled={!mcpEnabled}
                        checked={mcpHttpEnabled}
                        onChange={(e) => setMcpHttpEnabled(e.target.checked)}
                      />
                      <span>{t('mcp.http')}</span>
                    </label>

                    <div className="flex items-center gap-2">
                      <label htmlFor="mcp-http-port" className="text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                        {t('mcp.port')}
                      </label>
                      <input
                        id="mcp-http-port"
                        type="number"
                        min={1024}
                        max={65535}
                        disabled={!mcpEnabled || !mcpHttpEnabled}
                        value={mcpHttpPort}
                        onChange={(e) => setMcpHttpPort(e.target.value)}
                        className="fv-input w-24 font-mono-num"
                      />
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                      <span>{mcpStatus?.runningHttp && mcpStatus.httpUrl ? t('mcp.listening', { url: mcpStatus.httpUrl }) : t('mcp.stopped')}</span>
                      {mcpSettings?.hasHttpToken ? <Badge tone="ok">{t('mcp.issued')}</Badge> : null}
                    </div>

                    <button
                      type="button"
                      disabled={rotatingToken || !mcpEnabled}
                      onClick={() => void handleRotateMcpToken()}
                      className="fv-btn !h-7"
                    >
                      <RefreshCw size={12.5} strokeWidth={1.8} className={rotatingToken ? 'fv-spin' : ''} />
                      <span>{rotatingToken ? t('mcp.rotating') : t('mcp.rotate')}</span>
                    </button>
                  </div>

                  {newlyRotatedToken ? (
                    <div
                      className="space-y-1.5 rounded-[6px] border p-2.5"
                      style={{
                        backgroundColor: 'var(--bg-surface)',
                        borderColor: 'var(--accent-border)'
                      }}
                    >
                      <div className="flex items-center justify-between text-[11.5px]">
                        <span className="font-semibold" style={{ color: 'var(--accent)' }}>
                          {t('mcp.secret')}
                        </span>
                        <button
                          type="button"
                          onClick={() => setNewlyRotatedToken(null)}
                          className="fv-btn fv-btn-ghost !h-6 !px-2 !text-[11px]"
                        >
                          {t('mcp.hide')}
                        </button>
                      </div>
                      <div className="flex items-center gap-2">
                        <code className="flex-1 overflow-x-auto font-mono-num text-[11.5px]" style={{ color: 'var(--ink-primary)' }}>
                          {newlyRotatedToken}
                        </code>
                        <button
                          type="button"
                          onClick={() => void handleCopyText(newlyRotatedToken, 'token')}
                          className="fv-btn !h-7 shrink-0"
                        >
                          {copiedField === 'token' ? <Check size={12.5} strokeWidth={2} /> : <Copy size={12.5} strokeWidth={1.8} />}
                          <span>{copiedField === 'token' ? t('copied') : t('mcp.copyToken')}</span>
                        </button>
                      </div>
                    </div>
                  ) : null}
                </div>
              </div>
            ) : null}
          </div>

          <div className="flex items-center justify-end">
            <button
              type="button"
              data-testid="mcp-save-settings-btn"
              disabled={savingMcp}
              onClick={() => void handleSaveMcp()}
              className="fv-btn fv-btn-primary"
            >
              <span>{savingMcp ? t('mcp.applying') : t('mcp.save')}</span>
            </button>
          </div>

          {/* v1.9.0 Collapsible Local 127.0.0.1 Ollama Connection Panel */}
          <div
            data-testid="settings-ollama-panel"
            className="overflow-hidden rounded-[6px] border"
            style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
          >
            <div
              className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
              style={{
                borderBottom: ollamaPanelOpen ? '1px solid var(--border-hairline)' : 'none',
                backgroundColor: 'var(--bg-chrome)'
              }}
            >
              <button
                type="button"
                data-testid="settings-ollama-toggle"
                aria-expanded={ollamaPanelOpen}
                onClick={() => setOllamaPanelOpen((v) => !v)}
                className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-[12px] font-semibold"
                style={{ color: 'var(--ink-primary)' }}
              >
                {ollamaPanelOpen ? (
                  <ChevronDown size={13.5} strokeWidth={1.9} style={{ color: 'var(--ink-muted)' }} />
                ) : (
                  <ChevronRight size={13.5} strokeWidth={1.9} style={{ color: 'var(--ink-muted)' }} />
                )}
                <Cpu size={13.5} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
                <span>
                  {t('ollama.panelTitle', { defaultValue: 'Local 127.0.0.1 Ollama / LM Studio Engine' })}
                </span>
                <Badge tone={ollamaReachable ? 'ok' : 'neutral'}>
                  {ollamaReachable
                    ? t('ollama.connectedBadge', {
                        count: discoveredOllamaModels.length,
                        defaultValue: '{{count}} model(s)'
                      })
                    : t('ollama.loopbackBadge', { defaultValue: 'Loopback Only' })}
                </Badge>
              </button>
            </div>

            {ollamaPanelOpen ? (
              <div className="space-y-3 p-3.5" style={{ backgroundColor: 'var(--bg-surface)' }}>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
                  <div className="flex flex-col gap-1 sm:col-span-6">
                    <label
                      htmlFor="agent-ollama-base-url"
                      className="text-[11.5px] font-medium"
                      style={{ color: 'var(--ink-secondary)' }}
                    >
                      {t('ollama.baseUrlLabel', { defaultValue: 'Loopback Base URL (127.0.0.1 / localhost)' })}
                    </label>
                    <input
                      id="agent-ollama-base-url"
                      data-testid="ollama-base-url-input"
                      type="text"
                      value={agentOllamaUrl}
                      onChange={(e) => setAgentOllamaUrl(e.target.value)}
                      placeholder="http://127.0.0.1:11434"
                      className="fv-input font-mono-num !text-[12px]"
                    />
                  </div>

                  <div className="flex flex-col gap-1 sm:col-span-4">
                    <label
                      htmlFor="agent-ollama-model-select"
                      className="text-[11.5px] font-medium"
                      style={{ color: 'var(--ink-secondary)' }}
                    >
                      {t('ollama.modelLabel', { defaultValue: 'Default Local Model' })}
                    </label>
                    {discoveredOllamaModels.length > 0 ? (
                      <select
                        id="agent-ollama-model-select"
                        data-testid="ollama-model-select"
                        value={agentOllamaModel}
                        onChange={(e) => setAgentOllamaModel(e.target.value)}
                        className="fv-select font-mono-num !text-[12px]"
                      >
                        <option value="">
                          {t('ollama.selectModelPlaceholder', { defaultValue: 'Choose local model…' })}
                        </option>
                        {discoveredOllamaModels.map((m) => (
                          <option key={m.name} value={m.name}>
                            {m.name}
                            {m.parameterSize ? ` (${m.parameterSize})` : ''}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <input
                        id="agent-ollama-model-select"
                        data-testid="ollama-model-select"
                        type="text"
                        value={agentOllamaModel}
                        onChange={(e) => setAgentOllamaModel(e.target.value)}
                        placeholder="qwen2.5:14b"
                        className="fv-input font-mono-num !text-[12px]"
                      />
                    )}
                  </div>

                  <div className="flex items-end gap-1.5 sm:col-span-2">
                    <button
                      type="button"
                      data-testid="ollama-detect-btn"
                      disabled={detectingOllama}
                      onClick={() => void handleDetectOllama()}
                      className="fv-btn !h-8 w-full !text-[11.5px]"
                    >
                      <RefreshCw
                        size={12}
                        strokeWidth={1.85}
                        className={detectingOllama ? 'fv-spin' : ''}
                      />
                      <span>
                        {detectingOllama
                          ? t('ollama.detecting', { defaultValue: 'Scanning…' })
                          : t('ollama.detectBtn', { defaultValue: 'Detect' })}
                      </span>
                    </button>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                    {t('ollama.loopbackGuardHint', {
                      defaultValue:
                        'Strict fail-closed loopback policy: only 127.0.0.1 / localhost endpoints are permitted.'
                    })}
                  </span>
                  <button
                    type="button"
                    data-testid="ollama-save-btn"
                    disabled={savingOllama}
                    onClick={() => void handleSaveOllama()}
                    className="fv-btn !h-7 !text-[11.5px]"
                  >
                    <span>
                      {savingOllama
                        ? t('saving')
                        : t('ollama.saveBtn', { defaultValue: 'Save Ollama Config' })}
                    </span>
                  </button>
                </div>
              </div>
            ) : null}
          </div>

          {/* v1.9.0 Collapsible Post-Market Auto-Review + Optional Zero-Amount Redacted Webhook Panel */}
          <div
            data-testid="settings-redacted-webhook-panel"
            className="overflow-hidden rounded-[6px] border"
            style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
          >
            <div
              className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
              style={{
                borderBottom: webhookPanelOpen ? '1px solid var(--border-hairline)' : 'none',
                backgroundColor: 'var(--bg-chrome)'
              }}
            >
              <button
                type="button"
                data-testid="settings-webhook-toggle"
                aria-expanded={webhookPanelOpen}
                onClick={() => setWebhookPanelOpen((v) => !v)}
                className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-[12px] font-semibold"
                style={{ color: 'var(--ink-primary)' }}
              >
                {webhookPanelOpen ? (
                  <ChevronDown size={13.5} strokeWidth={1.9} style={{ color: 'var(--ink-muted)' }} />
                ) : (
                  <ChevronRight size={13.5} strokeWidth={1.9} style={{ color: 'var(--ink-muted)' }} />
                )}
                <Bell size={13.5} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
                <span>
                  {t('webhook.panelTitle', {
                    defaultValue: 'Post-Market Auto-Review & Zero-Amount Redacted Webhook'
                  })}
                </span>
                <Badge tone={webhookEnabled ? 'warn' : 'neutral'}>
                  {webhookEnabled
                    ? t('webhook.enabledBadge', { defaultValue: 'Enabled · Zero Amounts' })
                    : t('webhook.offByDefaultBadge', { defaultValue: 'Off by Default' })}
                </Badge>
              </button>
            </div>

            {webhookPanelOpen ? (
              <div className="space-y-3 p-3.5" style={{ backgroundColor: 'var(--bg-surface)' }}>
                <div
                  className="flex items-start gap-2 rounded-[6px] border px-3 py-2 text-[11.5px]"
                  style={{
                    backgroundColor: 'var(--status-ok-soft)',
                    borderColor: 'var(--status-ok-border)',
                    color: 'var(--ink-primary)'
                  }}
                >
                  <ShieldCheck
                    size={14}
                    strokeWidth={1.9}
                    className="mt-0.5 shrink-0"
                    style={{ color: 'var(--status-ok)' }}
                  />
                  <span>
                    {t('webhook.zeroAmountNotice', {
                      defaultValue:
                        'Off by default. Official HTTPS endpoints only (Feishu, WeCom, Telegram, Discord, Slack). Hard privacy sanitizer strips all monetary figures, account names, and share quantities — zero amounts ever leave this device.'
                    })}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-4 text-[12px]" style={{ color: 'var(--ink-primary)' }}>
                  <label className="flex items-center gap-2 font-medium">
                    <input
                      type="checkbox"
                      data-testid="webhook-auto-review-toggle"
                      checked={autoPostMarketReview}
                      onChange={(e) => setAutoPostMarketReview(e.target.checked)}
                    />
                    <span>
                      {t('webhook.autoPostMarketLabel', {
                        defaultValue: 'Enable Post-Market Auto-Review digest (off by default)'
                      })}
                    </span>
                  </label>

                  <label className="flex items-center gap-2 font-medium">
                    <input
                      type="checkbox"
                      data-testid="webhook-enabled-toggle"
                      checked={webhookEnabled}
                      onChange={(e) => setWebhookEnabled(e.target.checked)}
                    />
                    <span>
                      {t('webhook.enablePushLabel', {
                        defaultValue: 'Enable zero-amount redacted webhook push'
                      })}
                    </span>
                  </label>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
                  <div className="flex flex-col gap-1 sm:col-span-4">
                    <label
                      htmlFor="webhook-provider-select"
                      className="text-[11.5px] font-medium"
                      style={{ color: 'var(--ink-secondary)' }}
                    >
                      {t('webhook.providerLabel', { defaultValue: 'Official Channel' })}
                    </label>
                    <select
                      id="webhook-provider-select"
                      data-testid="webhook-provider-select"
                      value={webhookProvider}
                      onChange={(e) => setWebhookProvider(e.target.value as RedactedWebhookProvider)}
                      className="fv-select !text-[12px]"
                    >
                      {REDACTED_WEBHOOK_PROVIDERS.map((prov) => (
                        <option key={prov} value={prov}>
                          {prov === 'feishu'
                            ? t('webhook.providers.feishu', {
                                defaultValue: 'Feishu (open.feishu.cn)'
                              })
                            : prov === 'wecom'
                              ? t('webhook.providers.wecom', {
                                  defaultValue: 'WeCom (qyapi.weixin.qq.com)'
                                })
                              : prov === 'telegram'
                                ? t('webhook.providers.telegram', {
                                    defaultValue: 'Telegram (api.telegram.org)'
                                  })
                                : prov === 'discord'
                                  ? t('webhook.providers.discord', {
                                      defaultValue: 'Discord (discord.com)'
                                    })
                                  : t('webhook.providers.slack', {
                                      defaultValue: 'Slack (hooks.slack.com)'
                                    })}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="flex flex-col gap-1 sm:col-span-8">
                    <div className="flex items-center gap-2">
                      <label
                        htmlFor="webhook-url-input"
                        className="text-[11.5px] font-medium"
                        style={{ color: 'var(--ink-secondary)' }}
                      >
                        {t('webhook.urlLabel', { defaultValue: 'HTTPS Webhook URL (write-only, encrypted)' })}
                      </label>
                      {webhookConfig?.hasWebhookUrl ? (
                        <Badge tone="ok">
                          {privacyBlur
                            ? t('ocr.encrypted')
                            : webhookConfig.maskedEndpoint || t('ocr.encrypted')}
                        </Badge>
                      ) : (
                        <Badge tone="neutral">
                          {t('webhook.notConfiguredBadge', { defaultValue: 'Not configured' })}
                        </Badge>
                      )}
                    </div>
                    <input
                      id="webhook-url-input"
                      data-testid="webhook-url-input"
                      type="password"
                      autoComplete="off"
                      value={webhookUrlDraft}
                      onChange={(e) => setWebhookUrlDraft(e.target.value)}
                      placeholder={
                        webhookConfig?.hasWebhookUrl
                          ? t('webhook.keepUrlPlaceholder', {
                              defaultValue: 'Leave blank to keep encrypted URL, or paste new HTTPS URL'
                            })
                          : t('webhook.enterUrlPlaceholder', {
                              defaultValue: 'https://open.feishu.cn/open-apis/bot/v2/hook/…'
                            })
                      }
                      className="fv-input font-mono-num !text-[12px]"
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    {webhookConfig?.hasWebhookUrl ? (
                      <button
                        type="button"
                        disabled={savingWebhook}
                        onClick={() => void handleSaveWebhook(true)}
                        className="fv-btn fv-btn-danger !h-7 !text-[11.5px]"
                      >
                        <Trash2 size={12} strokeWidth={1.85} />
                        <span>{t('webhook.clearUrlBtn', { defaultValue: 'Remove URL' })}</span>
                      </button>
                    ) : null}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      data-testid="webhook-test-btn"
                      disabled={testingWebhook || !webhookEnabled || !webhookConfig?.hasWebhookUrl}
                      onClick={() => void handleTestWebhook()}
                      className="fv-btn !h-7 !text-[11.5px]"
                    >
                      {testingWebhook ? (
                        <RefreshCw size={12} strokeWidth={1.9} className="fv-spin" />
                      ) : (
                        <Send size={12} strokeWidth={1.85} />
                      )}
                      <span>
                        {testingWebhook
                          ? t('webhook.testing', { defaultValue: 'Testing…' })
                          : t('webhook.testBtn', { defaultValue: 'Send Redacted Test' })}
                      </span>
                    </button>

                    <button
                      type="button"
                      data-testid="webhook-save-btn"
                      disabled={savingWebhook}
                      onClick={() => void handleSaveWebhook(false)}
                      className="fv-btn fv-btn-primary !h-7 !text-[11.5px]"
                    >
                      <span>
                        {savingWebhook
                          ? t('saving')
                          : t('webhook.saveBtn', { defaultValue: 'Save Webhook Settings' })}
                      </span>
                    </button>
                  </div>
                </div>
              </div>
            ) : null}
          </div>

          {/* Collapsible Agent Action Audit Log */}
          <div
            data-testid="mcp-audit-log-panel"
            className="overflow-hidden rounded-[6px] border"
            style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
          >
            <div
              className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
              style={{
                borderBottom: auditLogOpen ? '1px solid var(--border-hairline)' : 'none',
                backgroundColor: 'var(--bg-chrome)'
              }}
            >
              <button
                type="button"
                data-testid="mcp-audit-log-toggle"
                aria-expanded={auditLogOpen}
                onClick={() => setAuditLogOpen((v) => !v)}
                className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-[12px] font-semibold"
                style={{ color: 'var(--ink-primary)' }}
              >
                {auditLogOpen ? (
                  <ChevronDown size={13.5} strokeWidth={1.9} style={{ color: 'var(--ink-muted)' }} />
                ) : (
                  <ChevronRight size={13.5} strokeWidth={1.9} style={{ color: 'var(--ink-muted)' }} />
                )}
                <History size={13.5} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
                <span>{t('mcp.mcpAuditTitle')}</span>
                <Badge tone="neutral">{mcpActionAudit.length}</Badge>
              </button>

              <button
                type="button"
                data-testid="mcp-audit-log-refresh"
                aria-label={t('mcp.mcpAuditTitle')}
                onClick={() => void loadMcpActionAudit({ limit: 50 })}
                className="fv-icon-btn !h-6 !w-6 shrink-0"
              >
                <RefreshCw size={12} strokeWidth={1.8} />
              </button>
            </div>

            {auditLogOpen ? (
              mcpActionAudit.length === 0 ? (
                <div
                  data-testid="mcp-audit-log-empty"
                  className="px-3.5 py-3 text-[11.5px]"
                  style={{ color: 'var(--ink-muted)' }}
                >
                  {t('mcp.mcpAuditEmpty')}
                </div>
              ) : (
                <div
                  className="max-h-[260px] divide-y overflow-y-auto"
                  style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-surface)' }}
                >
                  {mcpActionAudit.map((entry) => (
                    <div
                      key={entry.id}
                      data-testid={`mcp-audit-row-${entry.id}`}
                      data-audit-category={entry.category}
                      data-audit-outcome={entry.outcome}
                      className="flex flex-col gap-1 px-3.5 py-2 text-[11.5px]"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <code
                            className="rounded-[4px] border px-1.5 py-0.5 font-mono text-[11px] font-semibold"
                            style={{
                              backgroundColor: 'var(--bg-subtle)',
                              borderColor: 'var(--border-hairline)',
                              color: 'var(--ink-primary)'
                            }}
                          >
                            {entry.toolName}
                          </code>
                          <Badge tone={auditCategoryTone(entry.category)}>
                            {entry.category.toUpperCase()}
                          </Badge>
                          <Badge tone={auditOutcomeTone(entry.outcome)}>
                            {entry.outcome.replace(/_/g, ' ')}
                          </Badge>
                        </div>
                        <span
                          className="font-mono text-[10.5px] tabular-nums"
                          style={{ color: 'var(--ink-muted)' }}
                        >
                          {formatAuditTimestamp(entry.createdAt)}
                        </span>
                      </div>
                      <div className="leading-relaxed" style={{ color: 'var(--ink-secondary)' }}>
                        <MaskedValue value={entry.summary} />
                      </div>
                    </div>
                  ))}
                </div>
              )
            ) : null}
          </div>

          <Dialog
            open={fullControlConfirmOpen}
            onClose={() => setFullControlConfirmOpen(false)}
            title={t('mcp.mcpModeFullControl')}
            description={t('mcp.mcpModeFullControlDesc')}
            footer={
              <>
                <button
                  type="button"
                  data-testid="mcp-full-control-cancel-btn"
                  onClick={() => setFullControlConfirmOpen(false)}
                  className="fv-btn"
                >
                  {t('cancel')}
                </button>
                <button
                  type="button"
                  data-testid="mcp-full-control-confirm-btn"
                  disabled={savingMcp}
                  onClick={() => void commitSaveMcp()}
                  className="fv-btn fv-btn-danger"
                >
                  <ShieldAlert size={13.5} strokeWidth={1.85} />
                  <span>{savingMcp ? t('mcp.applying') : t('mcp.save')}</span>
                </button>
              </>
            }
          >
            <div data-testid="mcp-full-control-confirm-dialog" className="space-y-3 text-[12.5px]">
              <div
                className="flex items-start gap-2 rounded-[6px] border px-3 py-2.5"
                style={{
                  backgroundColor: 'var(--status-warn-soft)',
                  borderColor: 'var(--status-warn-border)',
                  color: 'var(--status-warn)'
                }}
              >
                <AlertTriangle size={15} strokeWidth={1.85} className="mt-0.5 shrink-0" />
                <span className="font-medium">{t('mcp.mcpModeFullControlWarning')}</span>
              </div>
              <div
                className="rounded-[6px] border px-3 py-2.5 text-[12px] leading-relaxed"
                style={{
                  backgroundColor: 'var(--bg-subtle)',
                  borderColor: 'var(--border-hairline)',
                  color: 'var(--ink-secondary)'
                }}
              >
                {t('mcp.mcpFullControlGuardrails')}
              </div>
            </div>
          </Dialog>
        </div>
      </section>
  ) : null

  const emergencyKitSection = showEmergencyKit ? (
      /* 8. Personal Asset Emergency Kit (Offline Encrypted Manual) */
      <section id="emergency-kit-section" className="fv-panel overflow-hidden">
        <div
          className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3"
          style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-chrome)' }}
        >
          <div className="flex items-center gap-2">
            <FileKey2 size={15} strokeWidth={1.8} style={{ color: 'var(--accent)' }} />
            <h2 className="m-0 text-[13.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
              {t('kit.title')}
            </h2>
          </div>
          <Badge tone="ok">{t('kit.badge')}</Badge>
        </div>

        <div className="space-y-4 p-4">
          <div
            className="flex items-start gap-2 rounded-[6px] border px-3 py-2.5 text-[12px]"
            style={{
              backgroundColor: 'var(--bg-subtle)',
              borderColor: 'var(--border-hairline)',
              color: 'var(--ink-secondary)'
            }}
          >
            <ShieldCheck size={15} strokeWidth={1.85} className="mt-0.5 shrink-0" style={{ color: 'var(--status-ok)' }} />
            <span>
              {t('kit.hint')}{' '}<strong id="kit-sensitive-warning">{t('kit.sensitive')}</strong>
            </span>
          </div>

          {kitError ? (
            <div
              role="alert"
              className="rounded-[6px] border px-3 py-2 text-[12px]"
              style={{
                backgroundColor: 'var(--status-danger-soft)',
                borderColor: 'var(--status-danger-border)',
                color: 'var(--status-danger)'
              }}
            >
              {kitError}
            </div>
          ) : null}

          <form onSubmit={(e) => void handleExportKit(e)} className="space-y-3.5">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1">
                <label htmlFor="kit-owner-name" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                  {t('kit.owner')}
                </label>
                <input
                  id="kit-owner-name"
                  value={ownerDisplayName}
                  onChange={(e) => setOwnerDisplayName(e.target.value)}
                  placeholder={t('kit.example')}
                  className="fv-input"
                />
              </div>

              <div className="flex flex-wrap items-end gap-4 pb-1">
                <label className="flex items-center gap-1.5 text-[12px]" style={{ color: 'var(--ink-primary)' }}>
                  <input
                    type="checkbox"
                    checked={includeHoldingsSummary}
                    onChange={(e) => setIncludeHoldingsSummary(e.target.checked)}
                  />
                  <span>{t('kit.holdings')}</span>
                </label>
                <label className="flex items-center gap-1.5 text-[12px]" style={{ color: 'var(--ink-primary)' }}>
                  <input
                    type="checkbox"
                    checked={includeCreditCards}
                    onChange={(e) => setIncludeCreditCards(e.target.checked)}
                  />
                  <span>{t('kit.cards')}</span>
                </label>
              </div>
            </div>

            {/* Optional Emergency Contacts */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                  {t('kit.contacts')}
                </span>
                <button
                  type="button"
                  onClick={() =>
                    setContacts((prev) => [...prev, { roleKey: 'kit.contact', name: '', note: '' }])
                  }
                  className="fv-btn !h-6 !px-2 !text-[11px]"
                >
                  <Plus size={11.5} strokeWidth={2} />
                  <span>{t('kit.add')}</span>
                </button>
              </div>

              {contacts.map((c, idx) => (
                <div key={idx} className="grid grid-cols-1 gap-2 sm:grid-cols-12">
                  <input
                    aria-label={t('kit.role', { index: idx + 1 })}
                    value={c.role}
                    onChange={(e) =>
                      setContacts((prev) =>
                        prev.map((item, i) => (i === idx ? { ...item, role: e.target.value } : item))
                      )
                    }
                    placeholder={t('kit.roleHint')}
                    className="fv-input sm:col-span-3"
                  />
                  <input
                    aria-label={t('kit.name', { index: idx + 1 })}
                    value={c.name}
                    onChange={(e) =>
                      setContacts((prev) =>
                        prev.map((item, i) => (i === idx ? { ...item, name: e.target.value } : item))
                      )
                    }
                    placeholder={t('kit.nameHint')}
                    className="fv-input sm:col-span-3"
                  />
                  <input
                    aria-label={t('kit.notes', { index: idx + 1 })}
                    aria-describedby="kit-sensitive-warning"
                    value={c.note}
                    onChange={(e) =>
                      setContacts((prev) =>
                        prev.map((item, i) => (i === idx ? { ...item, note: e.target.value } : item))
                      )
                    }
                    placeholder={t('kit.notesHint')}
                    className="fv-input sm:col-span-5"
                  />
                  <div className="flex items-center justify-end sm:col-span-1">
                    <button
                      type="button"
                      onClick={() => setContacts((prev) => prev.filter((_, i) => i !== idx))}
                      className="fv-icon-btn !h-7 !w-7"
                      aria-label={t('kit.remove', { index: idx + 1 })}
                    >
                      <Trash2 size={12.5} strokeWidth={1.75} />
                    </button>
                  </div>
                </div>
              ))}
            </div>

            <div className="flex flex-col gap-1">
              <label htmlFor="kit-instructions" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                {t('kit.guide')}
              </label>
              <textarea
                id="kit-instructions"
                aria-describedby="kit-sensitive-warning"
                rows={2}
                value={handlingInstructions}
                onChange={(e) => setHandlingInstructions(e.target.value)}
                className="w-full rounded-[6px] border p-2 text-[12.5px] outline-none"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-strong)',
                  color: 'var(--ink-primary)'
                }}
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1">
                <label htmlFor="kit-passphrase" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                  {t('kit.passphrase')}
                </label>
                <input
                  id="kit-passphrase"
                  type="password"
                  autoComplete="new-password"
                  value={kitPassphrase}
                  onChange={(e) => setKitPassphrase(e.target.value)}
                  placeholder={t('kit.strong')}
                  className="fv-input font-mono-num"
                />
              </div>
              <div className="flex flex-col gap-1">
                <label htmlFor="kit-confirm-passphrase" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                  {t('kit.confirm')}
                </label>
                <input
                  id="kit-confirm-passphrase"
                  type="password"
                  autoComplete="new-password"
                  value={kitConfirmPassphrase}
                  onChange={(e) => setKitConfirmPassphrase(e.target.value)}
                  placeholder={t('kit.repeat')}
                  className="fv-input font-mono-num"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <button
                type="submit"
                disabled={exportingKit}
                className="fv-btn fv-btn-primary"
              >
                <FileKey2 size={13.5} strokeWidth={1.85} />
                <span>{exportingKit ? t('kit.exporting') : t('kit.export')}</span>
              </button>

              {lastExportResult ? (
                <div className="flex items-center gap-2 text-[11.5px]" style={{ color: 'var(--status-ok)' }}>
                  <CheckCircle2 size={13.5} strokeWidth={1.85} />
                  <span>
                    {t('kit.counts', { accounts: lastExportResult.accountCount, holdings: lastExportResult.holdingCount, cards: lastExportResult.cardCount })}
                    {' · SHA-256 '}
                    <code className="font-mono-num">{lastExportResult.sha256Hex.slice(0, 12)}…</code>
                  </span>
                </div>
              ) : null}
            </div>
          </form>

          {/* Verify Existing Emergency Kit */}
          <div
            className="flex flex-wrap items-end justify-between gap-3 rounded-[6px] border p-3.5"
            style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
          >
            <div className="min-w-[220px] flex-1 flex flex-col gap-1">
              <label htmlFor="kit-verify-passphrase" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                {t('kit.verifyHint')}
              </label>
              <input
                id="kit-verify-passphrase"
                type="password"
                autoComplete="off"
                value={verifyPassphrase}
                onChange={(e) => setVerifyPassphrase(e.target.value)}
                placeholder={t('kit.enter')}
                className="fv-input font-mono-num"
              />
            </div>

            <button
              type="button"
              disabled={verifyingKit}
              onClick={() => void handleVerifyKit()}
              className="fv-btn !h-8"
            >
              <KeyRound size={13} strokeWidth={1.8} />
              <span>{verifyingKit ? t('kit.verifying') : t('kit.verify')}</span>
            </button>
          </div>

          {verifyResult ? (
            <div
              className="rounded-[6px] border px-3 py-2 text-[12px]"
              style={{
                backgroundColor: verifyResult.valid
                  ? 'var(--status-ok-soft)'
                  : 'var(--status-danger-soft)',
                borderColor: verifyResult.valid
                  ? 'var(--status-ok-border)'
                  : 'var(--status-danger-border)',
                color: verifyResult.valid ? 'var(--status-ok)' : 'var(--status-danger)'
              }}
            >
              {verifyResult.valid
                ? t('kit.result', { owner: verifyResult.ownerDisplayName ?? '--', date: verifyResult.generatedAt ?? '--', accounts: verifyResult.accountCount, holdings: verifyResult.holdingCount, cards: verifyResult.cardCount })
                : t('kit.invalid', { message: systemText(verifyResult.message) })}
            </div>
          ) : null}
        </div>
      </section>
  ) : null

  return (
    <>
      {mcpSection}
      {ocrSection}
      {emergencyKitSection}
    </>
  )
}
