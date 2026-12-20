import { useTranslation } from 'react-i18next'
import { useLedgerText, useSystemText } from '@renderer/i18n'
import type { LocalePreference } from '@shared/i18n/runtime'
import { useEffect, useRef, useState } from 'react'
import {
  AlertTriangle,
  AppWindow,
  Archive,
  BookOpen,
  Bot,
  Check,
  CheckCircle2,
  Cloud,
  CreditCard,
  Database,
  Download,
  ExternalLink,
  EyeOff,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  Globe,
  HardDrive,
  KeyRound,
  Languages,
  Layers,
  LayoutGrid,
  Lock,
  Palette,
  Plus,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  Tag,
  Trash2,
  Wand2,
  Wifi,
  type LucideIcon
} from 'lucide-react'
import {
  COLOR_CONVENTIONS,
  DISPLAY_CURRENCIES,
  IMPORT_FEE_HANDLINGS,
  IMPORT_RULE_MATCH_FIELDS,
  IMPORT_RULE_MATCH_OPERATORS,
  LEDGER_EVENT_TYPES,
  PROXY_MODES,
  PROXY_PROTOCOLS,
  THEME_MODES,
  type AppSettings,
  type ColorConvention,
  type DisplayCurrencyCode,
  type ImportFeeHandling,
  type ImportRuleMatchField,
  type ImportRuleMatchOperator,
  type ImportRuleRecord,
  type LedgerEventType,
  type PortfolioGroupRecord,
  type PortfolioGroupScope,
  type ProxyConfig,
  type ProxyMode,
  type ProxyProtocol,
  type ThemeMode
} from '@shared/types/domain'
import { getTodayIsoInTimezone } from '@shared/engine/obligations'
import { MoneyMathError, formatMoneyErrorLocalized, fromFxMicros, toFxMicros } from '@shared/engine/money'
import type { ViewSlotProps } from '../App'
import { Badge } from '../components/common/Badge'
import { Dialog } from '../components/common/Dialog'
import { MaskedValue } from '../components/common/MaskedValue'
import { BrokerSyncSection } from '../components/settings/BrokerSyncSection'
import { DataCapabilityCenterSection } from '../components/settings/DataCapabilityCenterSection'
import { DataSourceSwitcherSection } from '../components/settings/DataSourceSwitcherSection'
import { AgentFeatureSettingsSection } from '../components/settings/AgentFeatureSettingsSection'
import { UserManualSection } from '../components/settings/UserManualSection'
import { ClearAllLedgerModal } from '../components/modals/ClearAllLedgerModal'
import { SyncCenterSection } from '../components/settings/SyncCenterSection'
import { V5SettingsSections } from '../components/settings/V5SettingsSections'
import { V7SettingsSections } from '../components/v7/V7SettingsSections'
import {
  DEFAULT_LANDING_ROUTE_OPTIONS,
  DEFAULT_PINNED_MARKET_TOOLS,
  THEME_PALETTE_DEFINITIONS,
  type AccentPresetId,
  type AdvancedModuleKey,
  type NavViewId,
  type QuoteRefreshIntervalSec,
  type ThemePaletteId,
  type UiDensityMode
} from '../stores/slices/sharedTypes'
import { UI_ZOOM_PCT_OPTIONS, useAppStore, type UiZoomPct } from '../stores/useAppStore'

const GROUP_COLOR_SWATCHES = ['#D4B66A', '#86C09C', '#8EA6CF', '#B2A3D9', '#C88A78', '#A8A59B']
const GITHUB_RELEASE_URL_PREFIX = 'https://github.com/suirinx/gildstep/releases'

type SettingsGroupId =
  | 'appearance'
  | 'ledger'
  | 'security'
  | 'sync'
  | 'agent'
  | 'data'
  | 'updates'
  | 'manual'
type SettingsWithTray = AppSettings & { minimizeToTray?: boolean }
type SettingsPatchWithTray = Parameters<Window['folioApi']['updateSettings']>[0] & {
  minimizeToTray?: boolean
}

const SETTINGS_SECTION_GROUP_MAP: Record<string, SettingsGroupId> = {
  appearance: 'appearance',
  workspace: 'appearance',
  tray: 'appearance',
  language: 'appearance',
  ledger: 'ledger',
  profile: 'ledger',
  currency: 'ledger',
  fx: 'ledger',
  groups: 'ledger',
  security: 'security',
  pin: 'security',
  privacy: 'security',
  emergency_kit: 'security',
  sync: 'sync',
  broker_sync: 'sync',
  sync_mirror: 'sync',
  agent: 'agent',
  mcp: 'agent',
  ocr: 'agent',
  updates: 'updates',
  updater: 'updates',
  data: 'data',
  data_sources: 'data',
  doctor: 'data',
  import_rules: 'data',
  proxy: 'data',
  backups: 'data',
  backup_drill: 'data',
  manual: 'manual'
}

const SETTINGS_SECTION_ANCHOR_MAP: Record<string, string> = {
  doctor: 'settings-data-doctor',
  broker_sync: 'broker-sync-section',
  agent: 'mcp-permission-section',
  mcp: 'mcp-permission-section',
  import_rules: 'import-rules-section',
  ocr: 'ocr-settings-section',
  updates: 'app-updater-section',
  updater: 'app-updater-section',
  backup_drill: 'backup-drill-section'
}

function resolveSettingsGroup(section: string | null | undefined): SettingsGroupId | null {
  if (!section) return null
  return SETTINGS_SECTION_GROUP_MAP[section] ?? null
}

function isAllowedGithubReleaseUrl(url: string | null | undefined): url is string {
  if (!url) return false
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'https:' && parsed.href.startsWith(GITHUB_RELEASE_URL_PREFIX)
  } catch {
    return false
  }
}

function formatSqliteBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes < 1024) return `${Math.round(bytes)} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`
}

export function SettingsView({ viewScope, groupScopeKey }: ViewSlotProps) {
  const { t } = useTranslation('settings')
  const ledgerText = useLedgerText()
  const systemText = useSystemText()
  const IMPORT_RULE_FIELD_LABELS: Record<ImportRuleMatchField, string> = {
    any: t('rule.any'),
    note: t('rule.note'),
    symbol: t('rule.symbol'),
    raw_type: t('rule.rawType'),
    counterparty: t('rule.counterparty'),
    institution: t('rule.institution')
  }

  const IMPORT_RULE_OP_LABELS: Record<ImportRuleMatchOperator, string> = {
    contains: t('rule.contains'),
    equals: t('rule.equals'),
    starts_with: t('rule.startsWith')
  }

  const IMPORT_FEE_HANDLING_LABELS: Record<ImportFeeHandling, string> = {
    source_included: t('rule.sourceFees'),
    rule_added_bps: t('rule.calculate')
  }

  const FALLBACK_DATA_SOURCES = [
    {
      id: 'eastmoney_push2',
      name: t('market:eastmoneyName'),
      markets: t('market:eastmoneyMarkets'),
      updateCadence: t('market:eastmoneyCadence'),
      attribution: t('market:eastmoneyAttribution'),
      url: 'https://quote.eastmoney.com'
    },
    {
      id: 'eastmoney_otc_nav',
      name: t('market:navName'),
      markets: t('market:navMarkets'),
      updateCadence: t('market:navCadence'),
      attribution: t('market:navAttribution'),
      url: 'https://fund.eastmoney.com'
    },
    {
      id: 'open_er_api',
      name: t('source.rates'),
      markets: t('market:exchangeRateMarkets'),
      updateCadence: t('market:exchangeRateCadence'),
      attribution: 'Rates By Exchange Rate API (https://www.exchangerate-api.com)',
      url: 'https://open.er-api.com'
    }
  ]

  const settings = useAppStore((s) => s.settings)
  const security = useAppStore((s) => s.security)
  const dbHealth = useAppStore((s) => s.dbHealth)
  const lastSqliteMaintenance = useAppStore((s) => s.lastSqliteMaintenance)
  const runningSqliteMaintenance = useAppStore((s) => s.runningSqliteMaintenance)
  const runSqliteMaintenance = useAppStore((s) => s.runSqliteMaintenance)
  const displayCurrency = useAppStore((s) => s.displayCurrency)
  const themeMode = useAppStore((s) => s.themeMode)
  const themePalette = useAppStore((s) => s.themePalette)
  const densityMode = useAppStore((s) => s.densityMode)
  const uiPreferences = useAppStore((s) => s.uiPreferences)
  const accentPreset = useAppStore((s) => s.accentPreset)
  const uiExperienceMode = useAppStore((s) => s.uiExperienceMode)
  const uiZoomPct = useAppStore((s) => s.uiZoomPct)
  const advancedModules = useAppStore((s) => s.advancedModules)
  const colorConvention = useAppStore((s) => s.colorConvention)
  const groups = useAppStore((s) => s.groups)
  const accounts = useAppStore((s) => s.accounts)
  const importRules = useAppStore((s) => s.importRules)
  const fxRates = useAppStore((s) => s.fxRates)
  const dataSources = useAppStore((s) => s.dataSources)
  const exportPreviewMarkdown = useAppStore((s) => s.exportPreviewMarkdown)

  const setDisplayCurrency = useAppStore((s) => s.setDisplayCurrency)
  const setThemeMode = useAppStore((s) => s.setThemeMode)
  const setThemePalette = useAppStore((s) => s.setThemePalette)
  const setDensityMode = useAppStore((s) => s.setDensityMode)
  const updateUiPreferences = useAppStore((s) => s.updateUiPreferences)
  const resetUiPreferences = useAppStore((s) => s.resetUiPreferences)
  const setAccentPreset = useAppStore((s) => s.setAccentPreset)
  const setUiExperienceMode = useAppStore((s) => s.setUiExperienceMode)
  const setUiZoomPct = useAppStore((s) => s.setUiZoomPct)
  const setAdvancedModule = useAppStore((s) => s.setAdvancedModule)
  const setColorConvention = useAppStore((s) => s.setColorConvention)
  const exportPortableDataBundle = useAppStore((s) => s.exportPortableDataBundle)
  const exportingPortableZip = useAppStore((s) => s.exportingPortableZip)
  const lockApp = useAppStore((s) => s.lockApp)
  const openModal = useAppStore((s) => s.openModal)
  const setExportPreviewMarkdown = useAppStore((s) => s.setExportPreviewMarkdown)
  const loadHoldingsData = useAppStore((s) => s.loadHoldingsData)
  const loadObligationsData = useAppStore((s) => s.loadObligationsData)
  const loadImportRules = useAppStore((s) => s.loadImportRules)
  const createImportRule = useAppStore((s) => s.createImportRule)
  const updateImportRule = useAppStore((s) => s.updateImportRule)
  const deleteImportRule = useAppStore((s) => s.deleteImportRule)
  const bootstrap = useAppStore((s) => s.bootstrap)
  const runEpochGuarded = useAppStore((s) => s.runEpochGuarded)
  const pushToast = useAppStore((s) => s.pushToast)
  const settingsInitialSection = useAppStore((s) => s.settingsInitialSection)
  const consumeSettingsInitialSection = useAppStore((s) => s.consumeSettingsInitialSection)
  const appVersion = useAppStore((s) => s.appVersion)
  const appUpdateState = useAppStore((s) => s.appUpdateState)
  const githubUpdateCheck = useAppStore((s) => s.githubUpdateCheck)
  const checkingGithubUpdate = useAppStore((s) => s.checkingGithubUpdate)
  const downloadingUpdate = useAppStore((s) => s.downloadingUpdate)
  const installingUpdate = useAppStore((s) => s.installingUpdate)
  const loadAppUpdateState = useAppStore((s) => s.loadAppUpdateState)
  const setAppUpdateSettings = useAppStore((s) => s.setAppUpdateSettings)
  const checkGithubUpdate = useAppStore((s) => s.checkGithubUpdate)
  const downloadAppUpdate = useAppStore((s) => s.downloadAppUpdate)
  const installAppUpdate = useAppStore((s) => s.installAppUpdate)
  const openGithubReleaseUrl = useAppStore((s) => s.openGithubReleaseUrl)
  const doctorSectionRef = useRef<HTMLElement | null>(null)

  const localeState = useAppStore((s) => s.localeState)
  const setLocale = useAppStore((s) => s.setLocale)
  const [changingLanguage, setChangingLanguage] = useState(false)
  const [valuationTimezone, setValuationTimezone] = useState<string>(() => {
    try {
      return (
        window.localStorage.getItem('gildstep.valuationTimezone') ||
        Intl.DateTimeFormat().resolvedOptions().timeZone ||
        'Asia/Shanghai'
      )
    } catch {
      return 'Asia/Shanghai'
    }
  })

  const changeLanguage = async (preference: LocalePreference) => {
    if (changingLanguage || preference === localeState.preference) return
    setChangingLanguage(true)
    try {
      const saved = await setLocale(preference)
      if (!saved && !useAppStore.getState().security.isLocked) {
        pushToast({ tone: 'danger', title: t('errors:languageSave') })
      }
    } finally {
      setChangingLanguage(false)
    }
  }

  const handleValuationTimezoneChange = (tz: string) => {
    setValuationTimezone(tz)
    try {
      window.localStorage.setItem('gildstep.valuationTimezone', tz)
    } catch {
      // ignore storage errors
    }
    pushToast({
      tone: 'ok',
      title: t('v1:settings.valuationTimezoneUpdated', { tz })
    })
  }
  useEffect(() => {
    setPinError(null)
    setProxyTestMsg(null)
  }, [localeState.resolvedLocale])

  // Grouped navigation state (focused single-group by default; optional Show All toggle)
  const [activeGroup, setActiveGroup] = useState<SettingsGroupId>(
    () => resolveSettingsGroup(settingsInitialSection) ?? 'appearance'
  )
  const [showAll, setShowAll] = useState(false)
  const [ocrRequestedOpen, setOcrRequestedOpen] = useState(
    () => (settingsInitialSection as string | null) === 'ocr'
  )

  // General settings form state
  const [reserveDays, setReserveDays] = useState(String(settings?.obligationReserveWindowDays ?? 30))
  const [blurOnUnfocus, setBlurOnUnfocus] = useState(Boolean(settings?.privacyBlurOnUnfocus))
  const [clearLedgerOpen, setClearLedgerOpen] = useState(false)
  const [pendingDeleteConfirm, setPendingDeleteConfirm] = useState<
    | { kind: 'group'; group: PortfolioGroupRecord }
    | { kind: 'rule'; rule: ImportRuleRecord }
    | null
  >(null)
  const [pendingDeleteStep, setPendingDeleteStep] = useState<1 | 2>(1)
  const [executingDelete, setExecutingDelete] = useState(false)
  const [blurDefault, setBlurDefault] = useState(Boolean(settings?.privacyBlurDefault))
  const [minimizeToTray, setMinimizeToTray] = useState(
    Boolean((settings as SettingsWithTray | null)?.minimizeToTray)
  )
  const [autoLockIdle, setAutoLockIdle] = useState(String(settings?.autoLockIdleMinutes ?? 0))
  const [lockOnSleep, setLockOnSleep] = useState(settings?.lockOnSystemSleep ?? true)

  // Proxy state (R2 P1 #6: unauthenticated local HTTP / SOCKS5 proxies only)
  const [proxyMode, setProxyMode] = useState<ProxyMode>(settings?.proxy.mode ?? 'system')
  const [proxyProtocol, setProxyProtocol] = useState<ProxyProtocol>(settings?.proxy.protocol ?? 'http')
  const [proxyHost, setProxyHost] = useState(settings?.proxy.host ?? '')
  const [proxyPort, setProxyPort] = useState(String(settings?.proxy.port || 7890))
  const [testingProxy, setTestingProxy] = useState(false)
  const [proxyTestMsg, setProxyTestMsg] = useState<{ ok: boolean; text: string } | null>(null)

  // FX manual overrides state
  const [fxDrafts, setFxDrafts] = useState<Record<string, string>>({})

  // Group CRUD state
  const [editingGroupId, setEditingGroupId] = useState<string | undefined>(undefined)
  const [groupName, setGroupName] = useState('')
  const [groupScope, setGroupScope] = useState<PortfolioGroupScope>('investment')
  const [groupColor, setGroupColor] = useState(GROUP_COLOR_SWATCHES[0])

  // Import Rules CRUD state
  const [editingRuleId, setEditingRuleId] = useState<string | undefined>(undefined)
  const [ruleName, setRuleName] = useState('')
  const [rulePriority, setRulePriority] = useState('100')
  const [ruleInstitutionFilter, setRuleInstitutionFilter] = useState('')
  const [ruleMatchField, setRuleMatchField] = useState<ImportRuleMatchField>('any')
  const [ruleMatchOperator, setRuleMatchOperator] = useState<ImportRuleMatchOperator>('contains')
  const [rulePattern, setRulePattern] = useState('')
  const [ruleActionEventType, setRuleActionEventType] = useState<string>('')
  const [ruleActionAccountId, setRuleActionAccountId] = useState<string>('')
  const [ruleActionFeeHandling, setRuleActionFeeHandling] =
    useState<ImportFeeHandling>('source_included')
  const [ruleActionFeeBps, setRuleActionFeeBps] = useState('')
  const [ruleActionNoteAppend, setRuleActionNoteAppend] = useState('')
  const [ruleSaving, setRuleSaving] = useState(false)

  // PIN management state
  const [pinMode, setPinMode] = useState<'none' | 'setup' | 'change' | 'disable'>('none')
  const [currentPin, setCurrentPin] = useState('')
  const [newPin, setNewPin] = useState('')
  const [confirmPin, setConfirmPin] = useState('')
  const [pinError, setPinError] = useState<string | null>(null)
  const [pinBusy, setPinBusy] = useState(false)

  // Report export state
  const [reportPeriod, setReportPeriod] = useState(() =>
    getTodayIsoInTimezone(new Date(), 'Asia/Shanghai').slice(0, 7)
  )
  const [reportPrivacyBlur, setReportPrivacyBlur] = useState(security.privacyBlur)
  const [lastReportBlurred, setLastReportBlurred] = useState(false)
  const [exportingReport, setExportingReport] = useState(false)
  const [reportPreviewOpen, setReportPreviewOpen] = useState(false)

  // App updater local UI state
  const [savingUpdateSettings, setSavingUpdateSettings] = useState(false)
  const [openingReleaseUrl, setOpeningReleaseUrl] = useState(false)
  const [lastUpgradeBackupPath, setLastUpgradeBackupPath] = useState<string | null>(null)

  useEffect(() => {
    if (!settings) return
    setReserveDays(String(settings.obligationReserveWindowDays))
    setBlurOnUnfocus(settings.privacyBlurOnUnfocus)
    setBlurDefault(settings.privacyBlurDefault)
    setMinimizeToTray(Boolean((settings as SettingsWithTray).minimizeToTray))
    setAutoLockIdle(String(settings.autoLockIdleMinutes))
    setLockOnSleep(settings.lockOnSystemSleep)
    setProxyMode(settings.proxy.mode)
    setProxyProtocol(settings.proxy.protocol)
    setProxyHost(settings.proxy.host)
    setProxyPort(String(settings.proxy.port || 7890))
  }, [settings])

  useEffect(() => {
    setReportPrivacyBlur(security.privacyBlur)
  }, [security.privacyBlur])

  useEffect(() => {
    void loadImportRules()
    void loadAppUpdateState()
  }, [loadAppUpdateState, loadImportRules])

  useEffect(() => {
    if (!settingsInitialSection) return
    if ((settingsInitialSection as string) === 'ocr') {
      setOcrRequestedOpen(true)
    }
    const mappedGroup = resolveSettingsGroup(settingsInitialSection)
    if (mappedGroup) {
      setShowAll(false)
      setActiveGroup(mappedGroup)
    }
    const anchorId = SETTINGS_SECTION_ANCHOR_MAP[settingsInitialSection]
    const scrollToTarget = () => {
      const target =
        settingsInitialSection === 'doctor'
          ? (doctorSectionRef.current ??
            (typeof document !== 'undefined'
              ? document.getElementById('settings-data-doctor')
              : null))
          : anchorId && typeof document !== 'undefined'
            ? document.getElementById(anchorId)
            : null
      if (target && typeof target.scrollIntoView === 'function') {
        target.scrollIntoView({ behavior: 'smooth', block: 'start' })
      }
    }
    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(scrollToTarget)
    } else {
      scrollToTarget()
    }
    consumeSettingsInitialSection()
  }, [consumeSettingsInitialSection, settingsInitialSection])

  const resetRuleForm = () => {
    setEditingRuleId(undefined)
    setRuleName('')
    setRulePriority('100')
    setRuleInstitutionFilter('')
    setRuleMatchField('any')
    setRuleMatchOperator('contains')
    setRulePattern('')
    setRuleActionEventType('')
    setRuleActionAccountId('')
    setRuleActionFeeHandling('source_included')
    setRuleActionFeeBps('')
    setRuleActionNoteAppend('')
  }

  const handleSaveImportRule = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!ruleName.trim() || !rulePattern.trim()) return
    const priorityNum = Number.parseInt(rulePriority, 10)
    const feeBpsNum =
      ruleActionFeeHandling === 'rule_added_bps' && ruleActionFeeBps.trim() !== ''
        ? Number.parseInt(ruleActionFeeBps, 10)
        : null
    if (
      ruleActionFeeHandling === 'rule_added_bps' &&
      (feeBpsNum === null || !Number.isInteger(feeBpsNum) || feeBpsNum < 0 || feeBpsNum > 10000)
    ) {
      pushToast({ tone: 'danger', title: t('rule.invalidFee'), description: t('rule.range') })
      return
    }

    setRuleSaving(true)
    try {
      const payload = {
        name: ruleName.trim(),
        priority: Number.isInteger(priorityNum) ? priorityNum : 100,
        institutionFilter: ruleInstitutionFilter.trim() || null,
        matchField: ruleMatchField,
        matchOperator: ruleMatchOperator,
        pattern: rulePattern.trim(),
        actionEventType: (ruleActionEventType || null) as LedgerEventType | null,
        actionAccountId: ruleActionAccountId || null,
        actionFeeHandling: ruleActionFeeHandling,
        actionFeeBps: feeBpsNum,
        actionNoteAppend: ruleActionNoteAppend.trim() || null
      }
      const res = editingRuleId
        ? await updateImportRule({ id: editingRuleId, ...payload })
        : await createImportRule({ ...payload, enabled: true })

      if (!res) return
      if (!res.ok) {
        pushToast({ tone: 'danger', title: t('rule.saveFailed'), description: res.message })
        return
      }
      pushToast({
        tone: 'ok',
        title: editingRuleId ? t('rule.updated', { name: ledgerText(res.data.name), version: res.data.version }) : t('rule.created', { name: ledgerText(res.data.name) })
      })
      resetRuleForm()
    } finally {
      setRuleSaving(false)
    }
  }

  const handleToggleRuleEnabled = async (rule: ImportRuleRecord) => {
    const res = await updateImportRule({ id: rule.id, enabled: !rule.enabled })
    if (res && !res.ok) {
      pushToast({ tone: 'danger', title: t('rule.toggleFailed'), description: res.message })
    }
  }

  const handleDeleteRule = async (rule: ImportRuleRecord) => {
    const res = await deleteImportRule(rule.id)
    if (res && res.ok) {
      pushToast({ tone: 'ok', title: t('rule.deleted', { name: ledgerText(rule.name) }) })
      if (editingRuleId === rule.id) resetRuleForm()
    } else if (res && !res.ok) {
      pushToast({ tone: 'danger', title: t('rule.deleteFailed'), description: res.message })
    }
  }

  const savePartialSettings = async (patch: SettingsPatchWithTray, toastTitle: string) => {
    const res = await runEpochGuarded(
      (api) => api.updateSettings(patch as Parameters<Window['folioApi']['updateSettings']>[0]),
      () => {
        pushToast({ tone: 'ok', title: toastTitle })
      }
    )
    if (res && !res.ok) {
      pushToast({ tone: 'danger', title: t('saveFailed'), description: res.message })
    } else if (res?.ok) {
      await bootstrap()
      await loadObligationsData()
    }
    return res
  }

  const [creditCardFeatureOverride, setCreditCardFeatureOverride] = useState<boolean | null>(null)
  const [creditCardRemindersOverride, setCreditCardRemindersOverride] = useState<boolean | null>(null)
  const [brokerUnlockConfirmOpen, setBrokerUnlockConfirmOpen] = useState(false)
  const [updatingBrokerLock, setUpdatingBrokerLock] = useState(false)
  const brokerConfig = useAppStore((s) => s.brokerLiveConfig)
  const mcpStatus = useAppStore((s) => s.mcpStatus)
  const getBrokerLiveConfig = useAppStore((s) => s.getBrokerLiveConfig)
  const brokerLiveBetaEnabled = brokerConfig?.liveTradingBetaEnabled === true
  const brokerPendingChecksCount = brokerConfig?.pendingOrderChecks?.length ?? 0
  const brokerLocked =
    !brokerLiveBetaEnabled || brokerPendingChecksCount > 0 || brokerConfig?.readOnlyLock !== false
  const canUnlockBroker = brokerLiveBetaEnabled && brokerPendingChecksCount === 0
  useEffect(() => { void getBrokerLiveConfig() }, [getBrokerLiveConfig])
  const changeBrokerLock = async (readOnlyLock: boolean) => {
    if (updatingBrokerLock) return
    if (!readOnlyLock && !canUnlockBroker) {
      pushToast({
        tone: 'warn',
        title: !brokerLiveBetaEnabled
          ? t('v1:lab11.brokerBeta.readOnlyBlockedBetaHint')
          : t('v1:lab11.brokerBeta.readOnlyBlockedPendingHint', { count: brokerPendingChecksCount })
      })
      return
    }
    setUpdatingBrokerLock(true)
    setBrokerUnlockConfirmOpen(false)
    try {
      // Use one acknowledged settings change. The main process also mirrors
      // this setting to the portfolio, which can lag behind the broker lock.
      const result = await window.gildstepMarket?.setBrokerReadOnlyLock?.({ readOnlyLock })
      if (!result?.ok || result.data.readOnlyLock !== readOnlyLock) {
        pushToast({ tone: 'danger', title: t('saveFailed') })
        return
      }
      await getBrokerLiveConfig()
      pushToast({
        tone: readOnlyLock ? 'ok' : 'warn',
        title: readOnlyLock ? t('v1:brokerData.readOnlyLockedToast') : t('v1:brokerData.readOnlyUnlockedToast')
      })
    } catch {
      pushToast({ tone: 'danger', title: t('saveFailed') })
    } finally {
      setUpdatingBrokerLock(false)
    }
  }
  const creditCardFeatureEnabled =
    creditCardFeatureOverride ?? (settings?.creditCardFeatureEnabled ?? true)
  const creditCardRemindersEnabled =
    creditCardRemindersOverride ?? (settings?.creditCardRemindersEnabled ?? true)

  useEffect(() => {
    setCreditCardFeatureOverride(null)
  }, [settings?.creditCardFeatureEnabled])

  useEffect(() => {
    setCreditCardRemindersOverride(null)
  }, [settings?.creditCardRemindersEnabled])

  const handleToggleCreditCardFeature = async () => {
    const next = !creditCardFeatureEnabled
    setCreditCardFeatureOverride(next)
    const res = await savePartialSettings(
      { creditCardFeatureEnabled: next },
      t('v1:r72.creditCard.settingsFeatureSaved')
    )
    if (res && !res.ok) {
      setCreditCardFeatureOverride(null)
    }
  }

  const handleToggleCreditCardReminders = async () => {
    if (!creditCardFeatureEnabled) return
    const next = !creditCardRemindersEnabled
    setCreditCardRemindersOverride(next)
    const res = await savePartialSettings(
      { creditCardRemindersEnabled: next },
      t('v1:r72.creditCard.settingsRemindersSaved')
    )
    if (res && !res.ok) {
      setCreditCardRemindersOverride(null)
    }
  }

  const handleToggleMinimizeToTray = async () => {
    const next = !minimizeToTray
    setMinimizeToTray(next)
    const res = await savePartialSettings(
      { minimizeToTray: next },
      t('appearance.traySaved', { defaultValue: 'System tray preference saved' })
    )
    if (res && !res.ok) {
      setMinimizeToTray(Boolean((settings as SettingsWithTray | null)?.minimizeToTray))
    }
  }

  const buildProxyConfig = (): ProxyConfig => ({
    mode: proxyMode,
    protocol: proxyProtocol,
    host: proxyHost.trim(),
    port: proxyMode === 'custom' ? Number.parseInt(proxyPort, 10) || 0 : 0
  })

  const handleSaveProxy = async () => {
    const cfg = buildProxyConfig()
    if (cfg.mode === 'custom' && (!cfg.host || cfg.port < 1 || cfg.port > 65535)) {
      setProxyTestMsg({ ok: false, text: t('proxy.invalid') })
      return
    }
    setProxyTestMsg(null)
    await savePartialSettings({ proxy: cfg }, t('proxy.saved'))
  }

  const handleTestProxy = async () => {
    const cfg = buildProxyConfig()
    if (cfg.mode === 'custom' && (!cfg.host || cfg.port < 1 || cfg.port > 65535)) {
      setProxyTestMsg({ ok: false, text: t('proxy.required') })
      return
    }
    setTestingProxy(true)
    setProxyTestMsg(null)
    try {
      const res = await runEpochGuarded(
        (api) => api.testProxy(cfg),
        (data) => {
          setProxyTestMsg({
            ok: data.reachable,
            text: data.reachable
              ? t('proxy.success', { latency: data.latencyMs, message: data.message })
              : t('proxy.failure', { message: data.message })
          })
        }
      )
      if (res && !res.ok) {
        setProxyTestMsg({ ok: false, text: res.message })
      }
    } finally {
      setTestingProxy(false)
    }
  }

  const handleSaveFxOverride = async (pair: string, clear: boolean) => {
    try {
      const rateMicros = clear ? null : toFxMicros(fxDrafts[pair] ?? '')
      const res = await runEpochGuarded(
        (api) => api.setManualFxOverride({ pair, rateMicros }),
        () => {
          pushToast({
            tone: 'ok',
            title: clear ? t('fx.restored', { pair }) : t('fx.saved', { pair })
          })
        }
      )
      if (res && !res.ok) {
        pushToast({ tone: 'danger', title: t('fx.failed'), description: res.message })
        return
      }
      await loadHoldingsData()
    } catch (err) {
      pushToast({
        tone: 'danger',
        title: t('fx.invalid'),
        description:
          err instanceof MoneyMathError
            ? formatMoneyErrorLocalized(err.code, t('fx.manual'))
            : t('fx.positive')
      })
    }
  }

  const handleUpsertGroup = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!groupName.trim()) return
    const res = await runEpochGuarded(
      (api) =>
        api.upsertGroup({
          id: editingGroupId,
          name: groupName.trim(),
          scope: groupScope,
          color: groupColor
        }),
      () => {
        pushToast({ tone: 'ok', title: editingGroupId ? t('groups.updated') : t('groups.created') })
      }
    )
    if (res && res.ok) {
      setEditingGroupId(undefined)
      setGroupName('')
      setGroupScope('investment')
      await loadHoldingsData()
    } else if (res && !res.ok) {
      pushToast({ tone: 'danger', title: t('groups.failed'), description: res.message })
    }
  }

  const handleDeleteGroup = async (g: PortfolioGroupRecord) => {
    const res = await runEpochGuarded(
      (api) => api.deleteGroup({ id: g.id }),
      () => {
        pushToast({ tone: 'ok', title: t('groups.deleted', { name: ledgerText(g.name) }) })
      }
    )
    if (res && res.ok) {
      await loadHoldingsData()
    } else if (res && !res.ok) {
      pushToast({ tone: 'danger', title: t('groups.deleteFailed'), description: res.message })
    }
  }

  const handlePinSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setPinError(null)
    if (pinMode === 'setup' || pinMode === 'change') {
      if (newPin.length < 4) {
        setPinError(t('pin.short'))
        return
      }
      if (newPin !== confirmPin) {
        setPinError(t('pin.mismatch'))
        return
      }
    }

    setPinBusy(true)
    try {
      const res = await runEpochGuarded(
        (api) => {
          if (pinMode === 'setup') return api.setupPin({ pin: newPin })
          if (pinMode === 'change') return api.changePin({ currentPin, newPin })
          return api.disablePin({ currentPin })
        },
        () => {
          pushToast({
            tone: 'ok',
            title:
              pinMode === 'setup'
                ? t('pin.enabled')
                : pinMode === 'change'
                  ? t('pin.changed')
                  : t('pin.disabled')
          })
        }
      )
      if (!res) return
      if (!res.ok) {
        setPinError(res.message)
        return
      }
      setPinMode('none')
      setCurrentPin('')
      setNewPin('')
      setConfirmPin('')
      await bootstrap()
    } finally {
      setPinBusy(false)
    }
  }

  const handleExportMonthlyReport = async () => {
    setExportingReport(true)
    try {
      const res = await runEpochGuarded(
        (api) =>
          api.exportMonthlyReport({
            scope: viewScope,
            groupScopeKey,
            periodLabel: reportPeriod.trim() || '2026-12',
            privacyBlur: reportPrivacyBlur
          }),
        (data) => {
          setLastReportBlurred(reportPrivacyBlur)
          setExportPreviewMarkdown(data.markdown)
          setReportPreviewOpen(true)
          pushToast({
            tone: 'ok',
            title: t('report.exported'),
            description: data.filePath
          })
        }
      )
      if (res && !res.ok && res.error !== 'CANCELLED') {
        pushToast({ tone: 'danger', title: t('report.failed'), description: res.message })
      }
    } finally {
      setExportingReport(false)
    }
  }

  const handleOpenExplorer = async (target: 'backups' | 'logs' | 'corrupted') => {
    const res = await runEpochGuarded(
      (api) => api.openPathInExplorer({ target }),
      () => {}
    )
    if (res && !res.ok) {
      pushToast({ tone: 'danger', title: t('folderFailed'), description: res.message })
    }
  }

  const handleExportPortableZip = async () => {
    const res = await exportPortableDataBundle()
    if (!res) return
    if (!res.ok) {
      if (res.error !== 'LOCKED' && res.error !== 'CANCELLED') {
        pushToast({
          tone: 'danger',
          title: t('portableZip.exportFailed', {
            defaultValue: 'Could not export portable data ZIP'
          }),
          description: res.message
        })
      }
      return
    }
    pushToast({
      tone: 'ok',
      durationMs: 5500,
      title: t('portableZip.exportSuccess', {
        count: res.data.entryCount,
        defaultValue: 'Exported readable ZIP archive ({{count}} CSV/JSON files, zero secrets)'
      }),
      description: security.privacyBlur ? undefined : res.data.filePath
    })
  }

  const handleExportLedgerCsv = async () => {
    const res = await runEpochGuarded(
      (api) => api.exportLedgerCsv(),
      (data) => {
        pushToast({
          tone: 'ok',
          title: t('csv.exported', { rows: data.rowCount }),
          description: data.filePath
        })
      }
    )
    if (res && !res.ok && res.error !== 'CANCELLED') {
      pushToast({ tone: 'danger', title: t('csv.failed'), description: res.message })
    }
  }

  const handleRunSqliteMaintenance = async () => {
    const res = await runSqliteMaintenance()
    if (!res) return
    if (!res.ok) {
      if (res.error !== 'LOCKED') {
        pushToast({
          tone: 'danger',
          title: t('sqliteMaintenance.runFailedToast', {
            defaultValue: 'SQLite maintenance failed'
          }),
          description: res.message
        })
      }
      return
    }
    pushToast({
      tone: res.data.ok ? 'ok' : 'warn',
      title: res.data.ok
        ? t('sqliteMaintenance.runSuccessToast', {
            integrity: res.data.integrityCheck || 'ok',
            defaultValue: 'SQLite maintenance passed · Integrity: {{integrity}}'
          })
        : t('sqliteMaintenance.runIssueToast', {
            defaultValue: 'SQLite integrity check reported issues'
          }),
      description: t('sqliteMaintenance.durationMeta', {
        ms: res.data.durationMs,
        checkpointed: res.data.walCheckpoint.checkpointed,
        log: res.data.walCheckpoint.log,
        defaultValue: 'Completed in {{ms}} ms · WAL {{checkpointed}}/{{log}}'
      })
    })
  }

  const effectiveUpdateCheck = appUpdateState?.lastCheck ?? githubUpdateCheck
  const updateDownload = appUpdateState?.download ?? null
  const autoCheckOnStartup = appUpdateState?.settings.autoCheckOnStartup ?? false
  const autoDownloadUpdates = appUpdateState?.settings.autoDownloadUpdates ?? false
  const updateIsDownloading = downloadingUpdate || updateDownload?.status === 'downloading'
  const updateIsInstalling = installingUpdate || updateDownload?.status === 'installing'
  const updateIsVerifiedReady = Boolean(
    updateDownload?.status === 'ready_to_install' && updateDownload.sha256Verified
  )
  const updateAvailable = Boolean(
    effectiveUpdateCheck?.updateAvailable ||
      effectiveUpdateCheck?.status === 'update_available' ||
      updateDownload?.status === 'available' ||
      updateIsVerifiedReady
  )
  const updateProgressPct = Math.max(0, Math.min(100, Math.round(updateDownload?.progressPct ?? 0)))
  const updateBackupPath = updateDownload?.backupPathBeforeUpgrade ?? lastUpgradeBackupPath

  const handleToggleAppUpdateSetting = async (patch: {
    autoCheckOnStartup?: boolean
    autoDownloadUpdates?: boolean
  }) => {
    if (savingUpdateSettings) return
    setSavingUpdateSettings(true)
    try {
      const res = await setAppUpdateSettings(patch)
      if (res && !res.ok && res.error !== 'LOCKED') {
        pushToast({ tone: 'danger', title: t('saveFailed'), description: res.message })
      }
    } finally {
      setSavingUpdateSettings(false)
    }
  }

  const handleCheckForUpdates = async () => {
    const res = await checkGithubUpdate({ force: true })
    if (!res) return
    if (!res.ok) {
      if (res.error !== 'LOCKED') {
        pushToast({ tone: 'warn', title: t('update.failed'), description: res.message })
      }
      return
    }
    void loadAppUpdateState()
    if (res.data.status === 'update_available') {
      pushToast({
        tone: 'info',
        title: t('update.available', { version: res.data.latestVersion ?? '' }),
        description: t('update.details')
      })
    } else if (res.data.status === 'up_to_date') {
      pushToast({ tone: 'ok', title: t('update.current', { version: res.data.currentVersion }) })
    } else {
      pushToast({
        tone: 'warn',
        title: t('update.unavailable'),
        description: res.data.errorMessage ?? t('update.network')
      })
    }
  }

  const handleDownloadUpdate = async () => {
    const res = await downloadAppUpdate({
      targetVersion: updateDownload?.targetVersion ?? effectiveUpdateCheck?.latestVersion ?? undefined
    })
    if (!res) return
    if (!res.ok) {
      if (res.error !== 'LOCKED') {
        pushToast({
          tone: 'danger',
          title: t('update.updateErrorPrefix', { message: res.message })
        })
      }
      return
    }
    if (res.data.download.status === 'error' && res.data.download.errorMessage) {
      pushToast({
        tone: 'danger',
        title: t('update.updateErrorPrefix', { message: systemText(res.data.download.errorMessage) })
      })
    } else if (res.data.download.sha256Verified) {
      pushToast({ tone: 'ok', title: t('common:updateVerifiedReady') })
    }
  }

  const handleInstallUpdate = async (silent: boolean) => {
    const res = await installAppUpdate({ silent, createBackupBeforeUpgrade: true })
    if (!res) return
    if (!res.ok) {
      if (res.error !== 'LOCKED') {
        pushToast({
          tone: 'danger',
          title: t('update.updateErrorPrefix', { message: res.message })
        })
      }
      return
    }
    if (!res.data.launched && !res.data.folderOpened) {
      pushToast({ tone: 'danger', title: t('update.installFailed') })
      return
    }
    if (res.data.backupPath) {
      setLastUpgradeBackupPath(res.data.backupPath)
      pushToast({
        tone: 'ok',
        title: t('update.backupDone')
      })
    }
  }

  const handleOpenUpdateReleaseUrl = async (url: string) => {
    if (openingReleaseUrl) return
    setOpeningReleaseUrl(true)
    try {
      const res = await openGithubReleaseUrl({ url })
      if (res && !res.ok && res.error !== 'LOCKED') {
        pushToast({ tone: 'danger', title: t('update.openFailed'), description: res.message })
      }
    } finally {
      setOpeningReleaseUrl(false)
    }
  }

  const accentPresetOptions: ReadonlyArray<{
    id: AccentPresetId
    label: string
    caption: string
    isDefault?: boolean
  }> = [
    {
      id: 'brass',
      label: t('appearance.presetBrass', { defaultValue: 'N1 Brass & Sage' }),
      caption: t('appearance.presetBrassCaption', { defaultValue: 'Warm matte archive' }),
      isDefault: true
    },
    {
      id: 'slate',
      label: t('appearance.presetSlate', { defaultValue: 'N2 Cool Slate' }),
      caption: t('appearance.presetSlateCaption', { defaultValue: 'Crisp platinum steel' })
    },
    {
      id: 'lavender',
      label: t('appearance.presetLavender', { defaultValue: 'K1 Mist Lavender' }),
      caption: t('appearance.presetLavenderCaption', { defaultValue: 'Muted mineral ink' })
    },
    {
      id: 'stone',
      label: t('appearance.presetStone', { defaultValue: 'K2 Warm Stone' }),
      caption: t('appearance.presetStoneCaption', { defaultValue: 'Quiet editorial etch' })
    }
  ]

  const pnlColorLabel = (conv: ColorConvention): string => {
    switch (conv) {
      case 'cn_red_up':
        return t('display.pnlCn', { defaultValue: 'China Red-Up / Green-Down' })
      case 'intl_green_up':
        return t('display.pnlIntl', { defaultValue: 'Intl Green-Up / Red-Down' })
      case 'kr_red_blue':
        return t('display.pnlKr', { defaultValue: 'JP/KR Red-Up / Blue-Down' })
    }
  }

  const advancedModuleOptions: ReadonlyArray<{
    key: AdvancedModuleKey
    label: string
    hint: string
  }> = [
    {
      key: 'quantLab',
      label: t('appearance.modQuantLab', { defaultValue: 'Quant Lab' }),
      hint: t('appearance.modQuantLabHint', {
        defaultValue: 'Show Zero-LLM factor screener, ETF rotation and backtesting in Research.'
      })
    },
    {
      key: 'shortTerm',
      label: t('appearance.modShortTerm', { defaultValue: 'Short-Term & Auto-Execution' }),
      hint: t('appearance.modShortTermHint', {
        defaultValue:
          'Show short-term sentiment, CYQ chips and paper auto-execution in the left rail.'
      })
    },
    {
      key: 'kol13f',
      label: t('appearance.modKol13f', { defaultValue: '13F & KOL Sandbox' }),
      hint: t('appearance.modKol13fHint', {
        defaultValue: 'Show institutional 13F filings and KOL simulation tab in Research.'
      })
    },
    {
      key: 'alertsJournalNav',
      label: t('appearance.modAlertsJournalNav', { defaultValue: 'Alerts & Journal in Rail' }),
      hint: t('appearance.modAlertsJournalNavHint', {
        defaultValue: 'Pin Alerts and Trade Journal entries in the left navigation rail.'
      })
    }
  ]

  const effectiveSources = dataSources.length > 0 ? dataSources : FALLBACK_DATA_SOURCES

  const navGroups: ReadonlyArray<{
    id: SettingsGroupId
    label: string
    icon: LucideIcon
  }> = [
    {
      id: 'appearance',
      label: t('nav.appearance', { defaultValue: 'Appearance & Workspace' }),
      icon: Palette
    },
    {
      id: 'ledger',
      label: t('nav.ledger', { defaultValue: 'Ledger, Currency & Groups' }),
      icon: Layers
    },
    {
      id: 'security',
      label: t('nav.security', { defaultValue: 'Security & Emergency Kit' }),
      icon: ShieldCheck
    },
    {
      id: 'sync',
      label: t('nav.sync', { defaultValue: 'Sync & Broker Connect' }),
      icon: Cloud
    },
    {
      id: 'agent',
      label: t('nav.agent', { defaultValue: 'Local AI' }),
      icon: Bot
    },
    {
      id: 'data',
      label: t('nav.data', { defaultValue: 'Import, Proxy & Backups' }),
      icon: Database
    },
    {
      id: 'updates',
      label: t('nav.updates', { defaultValue: 'About & Updates' }),
      icon: Download
    },
    {
      id: 'manual',
      label: t('v1:r7.manual.navLabel'),
      icon: BookOpen
    }
  ]

  const handleSelectGroup = (id: SettingsGroupId) => {
    setShowAll(false)
    setActiveGroup(id)
  }

  const showAppearance = showAll || activeGroup === 'appearance'
  const showLedger = showAll || activeGroup === 'ledger'
  const showSecurity = showAll || activeGroup === 'security'
  const showSync = showAll || activeGroup === 'sync'
  const showAgent = showAll || activeGroup === 'agent'
  const showData = showAll || activeGroup === 'data'
  const showUpdates = showAll || activeGroup === 'updates'
  const showManual = showAll || activeGroup === 'manual'

  // Mount only the active Settings group in Electron DOM to shrink mounted nodes ~75%,
  // while keeping SSR static markup complete in headless Node unit tests.
  const isServerRender = typeof document === 'undefined'

  const showV7Wrapper = showData
  const v7WrapperClassName = showV7Wrapper ? 'order-7 flex flex-col gap-4' : 'hidden'

  return (
    <div
      data-testid="settings-view"
      className="fv-page-container flex flex-col gap-5 px-4 py-5 lg:px-6 2xl:px-8"
    >
      <div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1 className="m-0 text-[18px] font-semibold tracking-[-0.015em]" style={{ color: 'var(--ink-primary)' }}>
            {t('title')}
          </h1>
          <button type="button" className="fv-btn" data-testid="settings-updates-shortcut"
            onClick={() => {
              handleSelectGroup('updates')
              requestAnimationFrame(() => document.getElementById('app-updater-section')?.scrollIntoView({ block: 'nearest' }))
            }}>
            <Download size={14} aria-hidden />
            {t('update.title')}
            {updateAvailable ? (
              <span
                data-testid="settings-updates-shortcut-dot"
                className="ml-1 inline-block h-2 w-2 rounded-full"
                style={{ backgroundColor: 'var(--accent)' }}
              />
            ) : null}
          </button>
        </div>
        <p className="mt-0.5 mb-0 text-[12px]" style={{ color: 'var(--ink-muted)' }}>
          {t('subtitle')}
        </p>
      </div>

      {/* Compact Horizontal Segmented Category Bar (< md) */}
      <div className="flex flex-wrap items-center justify-between gap-2 md:hidden">
        <div
          className="fv-segmented flex-wrap"
          role="tablist"
          aria-label={t('nav.ariaLabel', { defaultValue: 'Settings categories' })}
        >
          {navGroups.map((group) => {
            const Icon = group.icon
            const isActive = !showAll && activeGroup === group.id
            return (
              <button
                key={group.id}
                type="button"
                role="tab"
                aria-selected={isActive}
                data-active={isActive ? 'true' : undefined}
                data-testid={`settings-nav-mobile-${group.id}`}
                onClick={() => handleSelectGroup(group.id)}
                className="fv-segmented-btn"
              >
                <Icon
                  size={13}
                  strokeWidth={1.85}
                  aria-hidden="true"
                  style={{ color: isActive ? 'var(--accent)' : 'currentColor' }}
                />
                <span>{group.label}</span>
              </button>
            )
          })}
        </div>

        <button
          type="button"
          data-testid="settings-show-all-mobile-btn"
          aria-pressed={showAll}
          onClick={() => setShowAll((prev) => !prev)}
          className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
          style={
            showAll
              ? {
                  backgroundColor: 'var(--accent-soft)',
                  borderColor: 'var(--accent-border)',
                  color: 'var(--ink-primary)'
                }
              : undefined
          }
        >
          <LayoutGrid
            size={12.5}
            strokeWidth={1.8}
            aria-hidden="true"
            style={{ color: showAll ? 'var(--accent)' : 'var(--ink-muted)' }}
          />
          <span>
            {showAll
              ? t('nav.focusedView', { defaultValue: 'Focused View' })
              : t('nav.showAll', { defaultValue: 'Show All' })}
          </span>
        </button>
      </div>

      {/* 2-Column Grouped Settings Layout */}
      <div className="flex flex-col gap-5 md:flex-row md:items-start md:gap-6">
        {/* Left Sticky Category Navigation (>= md) */}
        <nav
          aria-label={t('nav.ariaLabel', { defaultValue: 'Settings categories' })}
          className="sticky top-4 hidden w-[208px] shrink-0 flex-col gap-1 md:flex"
        >
          {navGroups.map((group) => {
            const Icon = group.icon
            const isActive = !showAll && activeGroup === group.id
            return (
              <button
                key={group.id}
                type="button"
                data-testid={`settings-nav-${group.id}`}
                aria-current={isActive ? 'page' : undefined}
                onClick={() => handleSelectGroup(group.id)}
                className={`flex w-full items-center gap-2.5 rounded-[8px] border px-3 py-2 text-left text-[12.5px] font-medium transition-colors ${
                  isActive ? '' : 'hover:bg-[var(--bg-hover)]'
                }`}
                style={{
                  backgroundColor: isActive ? 'var(--accent-soft)' : 'transparent',
                  borderColor: isActive ? 'var(--accent-border)' : 'transparent',
                  color: isActive ? 'var(--ink-primary)' : 'var(--ink-secondary)'
                }}
              >
                <Icon
                  size={15}
                  strokeWidth={1.85}
                  aria-hidden="true"
                  className="shrink-0"
                  style={{ color: isActive ? 'var(--accent)' : 'var(--ink-muted)' }}
                />
                <span className="min-w-0 flex-1 leading-snug">{group.label}</span>
              </button>
            )
          })}

          <div
            className="my-1.5 border-t"
            style={{ borderColor: 'var(--border-hairline)' }}
          />

          <button
            type="button"
            data-testid="settings-show-all-btn"
            aria-pressed={showAll}
            onClick={() => setShowAll((prev) => !prev)}
            className={`flex w-full items-center gap-2.5 rounded-[8px] border px-3 py-2 text-left text-[12px] font-medium transition-colors ${
              showAll ? '' : 'hover:bg-[var(--bg-hover)]'
            }`}
            style={{
              backgroundColor: showAll ? 'var(--accent-soft)' : 'transparent',
              borderColor: showAll ? 'var(--accent-border)' : 'transparent',
              color: showAll ? 'var(--ink-primary)' : 'var(--ink-muted)'
            }}
          >
            <LayoutGrid
              size={14}
              strokeWidth={1.8}
              aria-hidden="true"
              className="shrink-0"
              style={{ color: showAll ? 'var(--accent)' : 'var(--ink-muted)' }}
            />
            <span className="min-w-0 flex-1 leading-snug">
              {showAll
                ? t('nav.focusedView', { defaultValue: 'Focused View' })
                : t('nav.showAll', { defaultValue: 'Show All' })}
            </span>
          </button>
        </nav>

        {/* Right Focused Content Column */}
        <div className="flex min-w-0 flex-1 flex-col gap-4">
          {/* Group 1: Appearance & Workspace */}
          {showAppearance || isServerRender ? (
          <div
            data-testid="settings-group-appearance"
            hidden={!showAppearance}
            className={showAppearance ? 'order-1 flex flex-col gap-4' : 'hidden'}
          >
      <section
        className="fv-panel flex flex-wrap items-center justify-between gap-3 px-4 py-3"
        aria-labelledby="language-title"
      >
        <div className="min-w-0 flex-1 basis-64">
          <h2 id="language-title" className="m-0 flex items-center gap-2 text-[13.5px] font-semibold">
            <Languages size={15} aria-hidden="true" style={{ color: 'var(--accent)' }} />
            {t('common:language')}
          </h2>
          <p className="mt-1 mb-0 text-xs" style={{ color: 'var(--ink-secondary)' }} aria-live="polite">
            {t('language.applied', {
              language: t(localeState.resolvedLocale === 'en' ? 'common:en' : 'common:zhCN')
            })}
          </p>
        </div>
        <select
          aria-labelledby="language-title"
          className="fv-select min-w-48"
          value={localeState.preference}
          disabled={changingLanguage}
          onChange={(event) => void changeLanguage(event.target.value as LocalePreference)}
        >
          <option value="system">{t('system')}</option>
          <option value="en" lang="en">English</option>
          <option value="zh-CN" lang="zh-CN">{t('common:zhCN', { lng: 'zh-CN' })}</option>
        </select>
      </section>

      {/* Appearance, Palette & Progressive Workspace Disclosure */}
      <section data-testid="settings-appearance-section" className="fv-panel overflow-hidden">
        <div
          className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3"
          style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-chrome)' }}
        >
          <div className="flex items-center gap-2">
            <Palette size={15} strokeWidth={1.8} style={{ color: 'var(--accent)' }} />
            <h2 className="m-0 text-[13.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
              {t('appearance.title', {
                defaultValue: 'Appearance, Accent Palette & Workspace Visibility'
              })}
            </h2>
          </div>
          <span className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
            {t('appearance.subtitle', {
              defaultValue: 'Theme mode, accent swatches, and progressive module disclosure'
            })}
          </span>
        </div>

        <div className="divide-y px-4" style={{ borderColor: 'var(--border-hairline)' }}>
          {/* Everyday Mode vs Collapsible Pro Mode Master Toggle (Default OFF) */}
          <div className="space-y-3 py-3.5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2 text-[13px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                  <span>{t('v1:settings.proModeTitle')}</span>
                  <Badge tone={uiExperienceMode === 'pro' ? 'accent' : 'neutral'}>
                    {uiExperienceMode === 'pro'
                      ? t('v1:settings.proModeOn')
                      : t('v1:settings.proModeOff')}
                  </Badge>
                </div>
                <div className="mt-0.5 text-[11.5px] leading-relaxed" style={{ color: 'var(--ink-muted)' }}>
                  {t('v1:settings.proModeDesc')}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <label className="flex cursor-pointer items-center gap-2 rounded-[8px] border px-3 py-1.5 text-[12px] font-medium" style={{ borderColor: uiExperienceMode === 'pro' ? 'var(--accent-border)' : 'var(--border-hairline)', backgroundColor: uiExperienceMode === 'pro' ? 'var(--accent-soft)' : 'var(--bg-subtle)', color: 'var(--ink-primary)' }}>
                  <input
                    type="checkbox"
                    data-testid="pro-mode-master-toggle"
                    checked={uiExperienceMode === 'pro'}
                    onChange={(e) => setUiExperienceMode(e.target.checked ? 'pro' : 'simple')}
                    className="h-4 w-4 accent-[var(--accent)]"
                  />
                  <span>{t('v1:settings.enableProMode')}</span>
                </label>

                <div
                  role="group"
                  aria-label={t('appearance.experienceHeading', {
                    defaultValue: 'Interface Terminology & Experience Mode'
                  })}
                  className="fv-segmented"
                >
                  <button
                    type="button"
                    data-testid="experience-mode-simple"
                    aria-pressed={uiExperienceMode !== 'pro'}
                    data-active={uiExperienceMode !== 'pro' ? 'true' : undefined}
                    onClick={() => setUiExperienceMode('simple')}
                    className="fv-segmented-btn"
                  >
                    {t('appearance.experienceSimple', { defaultValue: 'Simple (Beginner)' })}
                  </button>
                  <button
                    type="button"
                    data-testid="experience-mode-pro"
                    aria-pressed={uiExperienceMode === 'pro'}
                    data-active={uiExperienceMode === 'pro' ? 'true' : undefined}
                    onClick={() => setUiExperienceMode('pro')}
                    className="fv-segmented-btn"
                  >
                    {t('appearance.experiencePro', { defaultValue: 'Pro (Institutional)' })}
                  </button>
                </div>
              </div>
            </div>
          </div>

          {/* In-App UI Zoom (90% / 100% / 110% / 125%) */}
          <div className="flex flex-wrap items-center justify-between gap-3 py-3.5">
            <div>
              <div className="text-[13px] font-medium" style={{ color: 'var(--ink-primary)' }}>
                {t('appearance.zoomHeading', { defaultValue: 'Interface Scale / UI Zoom' })}
              </div>
              <div className="mt-0.5 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                {t('appearance.zoomHint', {
                  defaultValue:
                    'Adapt display density for 1080p, 2K, and 4K monitors (shortcuts: Ctrl+= / Ctrl+- / Ctrl+0).'
                })}
              </div>
            </div>
            <div
              role="group"
              aria-label={t('appearance.zoomHeading', {
                defaultValue: 'Interface Scale / UI Zoom'
              })}
              className="fv-segmented"
            >
              {UI_ZOOM_PCT_OPTIONS.map((pct: UiZoomPct) => (
                <button
                  key={pct}
                  type="button"
                  data-testid={`settings-zoom-${pct}`}
                  aria-pressed={uiZoomPct === pct}
                  data-active={uiZoomPct === pct ? 'true' : undefined}
                  onClick={() => setUiZoomPct(pct)}
                  className="fv-segmented-btn font-mono-num"
                >
                  {pct}%
                </button>
              ))}
            </div>
          </div>

          {/* Light / Dark / System + 3-Way PnL Color Convention */}
          <div className="flex flex-col gap-3 py-3.5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="text-[13px] font-medium" style={{ color: 'var(--ink-primary)' }}>
                  {t('display.theme')}
                </div>
                <div className="mt-0.5 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                  {t('display.colors')}
                </div>
              </div>
              <div className="fv-segmented flex items-center gap-0.5 rounded-full border p-0.5" style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}>
                {THEME_MODES.map((m: ThemeMode) => (
                  <button
                    key={m}
                    type="button"
                    data-testid={`settings-theme-${m}`}
                    onClick={() => void setThemeMode(m)}
                    className={`rounded-full px-3 py-1 text-[12px] font-medium transition-colors ${
                      themeMode === m ? '' : 'hover:bg-[var(--bg-hover)]'
                    }`}
                    style={{
                      backgroundColor: themeMode === m ? 'var(--btn-primary-bg)' : 'transparent',
                      color: themeMode === m ? 'var(--btn-primary-ink)' : 'var(--ink-secondary)'
                    }}
                  >
                    {m === 'system' ? t('system') : m === 'light' ? t('display.light') : t('display.dark')}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <span className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                {t('display.pnlPaletteLabel', { defaultValue: 'Gain / Loss Color Palette' })}
              </span>
              <div
                data-testid="settings-pnl-color-selector"
                role="group"
                aria-label={t('display.pnlPaletteLabel', { defaultValue: 'Gain / Loss Color Palette' })}
                className="fv-segmented flex-wrap"
              >
                {COLOR_CONVENTIONS.map((conv) => {
                  const active = colorConvention === conv
                  return (
                    <button
                      key={conv}
                      type="button"
                      data-testid={`pnl-color-${conv}`}
                      aria-pressed={active}
                      data-active={active ? 'true' : undefined}
                      onClick={() => void setColorConvention(conv)}
                      className="fv-segmented-btn !h-7 !text-[11.5px]"
                    >
                      {pnlColorLabel(conv)}
                    </button>
                  )
                })}
              </div>
            </div>
          </div>

          {/* 4 Mini Visual Dashboard Theme Preview Cards */}
          <div className="space-y-2.5 py-3.5">
            <div>
              <div className="text-[13px] font-medium" style={{ color: 'var(--ink-primary)' }}>
                {t('appearance.accentHeading', { defaultValue: 'Accent Palette Presets' })}
              </div>
              <div className="mt-0.5 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                {t('appearance.accentHint', {
                  defaultValue: 'Orthogonal matte accents that never collide with gain/loss colors.'
                })}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
              {accentPresetOptions.map((preset) => {
                const selected = accentPreset === preset.id
                return (
                  <button
                    key={preset.id}
                    type="button"
                    data-testid={`theme-preview-card-${preset.id}`}
                    data-preview-preset={preset.id}
                    aria-pressed={selected}
                    onClick={() => setAccentPreset(preset.id)}
                    className="fv-theme-preview flex flex-col gap-2 rounded-[10px] border p-2.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
                    style={{
                      backgroundColor: selected ? 'var(--accent-soft)' : 'var(--bg-subtle)',
                      borderColor: selected ? 'var(--accent)' : 'var(--border-hairline)'
                    }}
                  >
                    {/* Miniature Dashboard Visual Mockup (strictly token-driven, zero hardcoded hex) */}
                    <div
                      aria-hidden="true"
                      className="overflow-hidden rounded-[6px] border"
                      style={{
                        backgroundColor: 'var(--bg-canvas)',
                        borderColor: 'var(--border-hairline)'
                      }}
                    >
                      <svg
                        viewBox="0 0 160 76"
                        className="block h-[72px] w-full"
                        role="presentation"
                      >
                        {/* Top chrome bar */}
                        <rect x="0" y="0" width="160" height="12" fill="var(--bg-chrome)" />
                        <circle cx="8" cy="6" r="2.2" fill="var(--preview-accent)" />
                        <rect x="14" y="4.5" width="24" height="3" rx="1.5" fill="var(--border-strong)" />
                        <rect x="132" y="4" width="20" height="4" rx="2" fill="var(--preview-accent-soft)" />
                        {/* Left rail */}
                        <rect x="0" y="12" width="26" height="64" fill="var(--bg-chrome)" />
                        <rect x="4" y="18" width="18" height="5" rx="2" fill="var(--preview-accent-soft)" />
                        <rect x="4" y="27" width="14" height="3" rx="1.5" fill="var(--border-strong)" />
                        <rect x="4" y="34" width="16" height="3" rx="1.5" fill="var(--border-strong)" />
                        {/* Main KPI & curve surface */}
                        <rect x="31" y="17" width="84" height="53" rx="4" fill="var(--bg-surface)" stroke="var(--border-hairline)" strokeWidth="0.8" />
                        <rect x="37" y="23" width="28" height="4" rx="1.5" fill="var(--ink-muted)" opacity="0.45" />
                        <rect x="37" y="30" width="42" height="5.5" rx="1.5" fill="var(--ink-primary)" opacity="0.82" />
                        <path
                          d="M37 61 L51 56 L64 58 L78 49 L92 51 L109 41 L109 64 L37 64 Z"
                          fill="var(--preview-accent-soft)"
                        />
                        <path
                          d="M37 61 L51 56 L64 58 L78 49 L92 51 L109 41"
                          fill="none"
                          stroke="var(--preview-accent)"
                          strokeWidth="1.8"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                        {/* Right allocation mini card */}
                        <rect x="120" y="17" width="35" height="53" rx="4" fill="var(--bg-surface)" stroke="var(--border-hairline)" strokeWidth="0.8" />
                        <rect x="125" y="24" width="25" height="4" rx="2" fill="var(--preview-accent)" />
                        <rect x="125" y="33" width="19" height="4" rx="2" fill="var(--preview-series-2)" />
                        <rect x="125" y="42" width="14" height="4" rx="2" fill="var(--border-strong)" />
                        <rect x="125" y="54" width="25" height="9" rx="3" fill="var(--preview-accent-soft)" />
                      </svg>
                    </div>

                    <div className="flex items-center justify-between gap-2 px-0.5">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span
                            className="truncate text-[12px] font-semibold"
                            style={{ color: 'var(--ink-primary)' }}
                          >
                            {preset.label}
                          </span>
                          {preset.isDefault ? (
                            <Badge tone="neutral">{t('groups.default')}</Badge>
                          ) : null}
                        </div>
                        <div
                          className="mt-0.5 truncate text-[10.5px]"
                          style={{ color: 'var(--ink-muted)' }}
                        >
                          {preset.caption}
                        </div>
                      </div>
                      {selected ? (
                        <Check
                          size={14}
                          strokeWidth={2.25}
                          className="shrink-0"
                          style={{ color: 'var(--accent)' }}
                        />
                      ) : null}
                    </div>
                  </button>
                )
              })}
            </div>
          </div>

          {/* B04: 5 Curated Wealth-Grade Theme Palettes */}
          <div className="space-y-3 py-3.5" data-testid="settings-theme-palettes">
            <div>
              <div className="text-[13px] font-medium" style={{ color: 'var(--ink-primary)' }}>
                {t('v1:appearance.paletteTitle')}
              </div>
              <div className="mt-0.5 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                {t('v1:appearance.paletteDesc')}
              </div>
            </div>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-5">
              {THEME_PALETTE_DEFINITIONS.map((pal) => {
                const selected = themePalette === pal.id
                return (
                  <button
                    key={pal.id}
                    type="button"
                    data-testid={`theme-palette-card-${pal.id}`}
                    aria-pressed={selected}
                    onClick={() => void setThemePalette(pal.id as ThemePaletteId)}
                    className="flex flex-col gap-2 rounded-[10px] border p-2.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
                    style={{
                      backgroundColor: selected ? 'var(--accent-soft)' : 'var(--bg-subtle)',
                      borderColor: selected ? 'var(--accent)' : 'var(--border-hairline)'
                    }}
                  >
                    <div className="flex items-center gap-1.5" aria-hidden="true">
                      <span
                        className="h-5 w-5 rounded-[5px] border"
                        style={{ backgroundColor: pal.swatches[0], borderColor: 'var(--border-strong)' }}
                      />
                      <span
                        className="h-5 w-5 rounded-[5px] border"
                        style={{ backgroundColor: pal.swatches[1], borderColor: 'var(--border-strong)' }}
                      />
                      <span
                        className="h-5 w-5 rounded-[5px] border"
                        style={{ backgroundColor: pal.swatches[2], borderColor: 'var(--border-strong)' }}
                      />
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center justify-between gap-1">
                        <span
                          className="truncate text-[12px] font-semibold"
                          style={{ color: 'var(--ink-primary)' }}
                        >
                          {t(`v1:appearance.palettes.${pal.id}.name`)}
                        </span>
                        {selected ? (
                          <Check size={13} strokeWidth={2.25} style={{ color: 'var(--accent)' }} />
                        ) : null}
                      </div>
                      <div
                        className="mt-0.5 line-clamp-2 text-[10.5px] leading-snug"
                        style={{ color: 'var(--ink-muted)' }}
                      >
                        {t(`v1:appearance.palettes.${pal.id}.desc`)}
                      </div>
                    </div>
                  </button>
                )
              })}
            </div>
          </div>

          {/* B03: Comfortable (Default) vs Compact (Pro) Density Mode */}
          <div
            className="flex flex-wrap items-center justify-between gap-3 py-3.5"
            data-testid="settings-density-section"
          >
            <div>
              <div className="text-[13px] font-medium" style={{ color: 'var(--ink-primary)' }}>
                {t('v1:appearance.densityTitle')}
              </div>
              <div className="mt-0.5 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                {t('v1:appearance.densityDesc')}
              </div>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {(['comfortable', 'compact'] as readonly UiDensityMode[]).map((mode) => {
                const active = densityMode === mode
                return (
                  <button
                    key={mode}
                    type="button"
                    data-testid={`density-mode-${mode}`}
                    aria-pressed={active}
                    onClick={() => setDensityMode(mode)}
                    className="flex flex-col items-start gap-0.5 rounded-[8px] border px-3 py-2 text-left transition-colors hover:bg-[var(--bg-hover)]"
                    style={{
                      backgroundColor: active ? 'var(--accent-soft)' : 'var(--bg-subtle)',
                      borderColor: active ? 'var(--accent)' : 'var(--border-hairline)'
                    }}
                  >
                    <span className="text-[12px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                      {mode === 'comfortable'
                        ? t('v1:appearance.densityComfortable')
                        : t('v1:appearance.densityCompact')}
                    </span>
                    <span className="text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
                      {mode === 'comfortable'
                        ? t('v1:appearance.densityComfortableDesc')
                        : t('v1:appearance.densityCompactDesc')}
                    </span>
                  </button>
                )
              })}
            </div>
          </div>

          {/* Market & Smart Assistance Preferences + Quote Poll Interval + C15 Overview Modules */}
          <div className="space-y-3 py-3.5" data-testid="settings-market-prefs">
            <div className="text-[13px] font-medium" style={{ color: 'var(--ink-primary)' }}>
              {t('v1:appearance.marketPrefsTitle')}
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <label
                className="flex cursor-pointer items-start justify-between gap-3 rounded-[8px] border px-3 py-2.5 transition-colors hover:bg-[var(--bg-hover)]"
                style={{
                  backgroundColor: uiPreferences.allowOnlineSymbolSearch
                    ? 'var(--accent-soft)'
                    : 'var(--bg-subtle)',
                  borderColor: uiPreferences.allowOnlineSymbolSearch
                    ? 'var(--accent-border)'
                    : 'var(--border-hairline)'
                }}
              >
                <div className="min-w-0">
                  <div className="text-[12.5px] font-medium" style={{ color: 'var(--ink-primary)' }}>
                    {t('v1:appearance.onlineSearchToggle')}
                  </div>
                  <div className="mt-0.5 text-[11px] leading-snug" style={{ color: 'var(--ink-muted)' }}>
                    {t('v1:appearance.onlineSearchDesc')}
                  </div>
                </div>
                <input
                  type="checkbox"
                  data-testid="toggle-online-symbol-search"
                  checked={uiPreferences.allowOnlineSymbolSearch}
                  onChange={(e) => updateUiPreferences({ allowOnlineSymbolSearch: e.target.checked })}
                  className="mt-1 h-4 w-4 shrink-0 accent-[var(--accent)]"
                />
              </label>

              <label
                className="flex cursor-pointer items-start justify-between gap-3 rounded-[8px] border px-3 py-2.5 transition-colors hover:bg-[var(--bg-hover)]"
                style={{
                  backgroundColor: uiPreferences.qdiiEstimateEnabled
                    ? 'var(--accent-soft)'
                    : 'var(--bg-subtle)',
                  borderColor: uiPreferences.qdiiEstimateEnabled
                    ? 'var(--accent-border)'
                    : 'var(--border-hairline)'
                }}
              >
                <div className="min-w-0">
                  <div className="text-[12.5px] font-medium" style={{ color: 'var(--ink-primary)' }}>
                    {t('v1:appearance.qdiiEstimateToggle')}
                  </div>
                  <div className="mt-0.5 text-[11px] leading-snug" style={{ color: 'var(--ink-muted)' }}>
                    {t('v1:appearance.qdiiEstimateDesc')}
                  </div>
                </div>
                <input
                  type="checkbox"
                  data-testid="toggle-qdii-reference-estimate"
                  checked={uiPreferences.qdiiEstimateEnabled}
                  onChange={(e) =>
                    updateUiPreferences({ qdiiEstimateEnabled: e.target.checked })
                  }
                  className="mt-1 h-4 w-4 shrink-0 accent-[var(--accent)]"
                />
              </label>

              {/* Real-Time Bidirectional News & Catalyst Auto-Translation Toggle */}
              <label
                className="flex cursor-pointer items-start justify-between gap-3 rounded-[8px] border px-3 py-2.5 transition-colors hover:bg-[var(--bg-hover)]"
                style={{
                  backgroundColor:
                    (settings?.realtimeTranslationEnabled ?? true)
                      ? 'var(--accent-soft)'
                      : 'var(--bg-subtle)',
                  borderColor:
                    (settings?.realtimeTranslationEnabled ?? true)
                      ? 'var(--accent-border)'
                      : 'var(--border-hairline)'
                }}
              >
                <div className="min-w-0">
                  <div className="text-[12.5px] font-medium" style={{ color: 'var(--ink-primary)' }}>
                    {t('v1:translation.settingsToggleTitle', {
                      defaultValue: 'Real-Time News Auto-Translation'
                    })}
                  </div>
                  <div className="mt-0.5 text-[11px] leading-snug" style={{ color: 'var(--ink-muted)' }}>
                    {t('v1:translation.settingsToggleDesc', {
                      defaultValue:
                        'Auto-translate public news & SEC/exchange filings into your active language while preserving official US stock names.'
                    })}
                  </div>
                </div>
                <input
                  type="checkbox"
                  data-testid="toggle-realtime-translation"
                  checked={settings?.realtimeTranslationEnabled ?? true}
                  onChange={(e) =>
                    void savePartialSettings(
                      { realtimeTranslationEnabled: e.target.checked },
                      t('v1:translation.settingsSaved', {
                        defaultValue: 'Translation preference updated'
                      })
                    )
                  }
                  className="mt-1 h-4 w-4 shrink-0 accent-[var(--accent)]"
                />
              </label>

              {/* Broker Default Order Limit = 0 Read-Only Safety Lock */}
              <label
                className="flex cursor-pointer items-start justify-between gap-3 rounded-[8px] border px-3 py-2.5 transition-colors hover:bg-[var(--bg-hover)]"
                style={{
                  backgroundColor:
                    brokerLocked
                      ? 'var(--status-ok-soft, var(--accent-soft))'
                      : 'var(--status-warn-soft, var(--bg-subtle))',
                  borderColor:
                    brokerLocked
                      ? 'var(--status-ok-border, var(--accent-border))'
                      : 'var(--status-warn-border, var(--border-hairline))'
                }}
              >
                <div className="min-w-0">
                  <div className="text-[12.5px] font-medium" style={{ color: 'var(--ink-primary)' }}>
                    {t('v1:brokerData.readOnlyLockTitle', {
                      defaultValue: 'Read-only brokerage mode'
                    })}
                  </div>
                  <div className="mt-0.5 text-[11px] leading-snug" style={{ color: 'var(--ink-muted)' }}>
                    {t('v1:brokerData.readOnlyLockDesc', {
                      defaultValue:
                        'While read-only mode is on, you can view and sync accounts but cannot place, change or cancel orders.'
                    })}
                  </div>
                  {brokerLocked && !canUnlockBroker ? (
                    <div
                      data-testid="settings-broker-readonly-blocked-hint"
                      className="mt-1 text-[11px] font-medium"
                      style={{ color: 'var(--status-warn)' }}
                    >
                      {!brokerLiveBetaEnabled
                        ? t('v1:lab11.brokerBeta.readOnlyBlockedBetaHint')
                        : t('v1:lab11.brokerBeta.readOnlyBlockedPendingHint', {
                            count: brokerPendingChecksCount
                          })}
                    </div>
                  ) : null}
                </div>
                <input
                  type="checkbox"
                  data-testid="toggle-broker-readonly-lock"
                  checked={brokerLocked}
                  disabled={updatingBrokerLock || !brokerConfig || (brokerLocked && !canUnlockBroker)}
                  onChange={(e) => {
                    const nextLocked = e.target.checked
                    if (!nextLocked) {
                      if (!canUnlockBroker) return
                      setBrokerUnlockConfirmOpen(true)
                      return
                    }
                    void changeBrokerLock(true)
                  }}
                  className="mt-1 h-4 w-4 shrink-0 accent-[var(--accent)]"
                />
              </label>

              {brokerUnlockConfirmOpen && brokerLocked ? (
                <div
                  data-testid="settings-broker-unlock-confirm-panel"
                  className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-[6px] border px-3 py-2 text-[11.5px]"
                  style={{
                    backgroundColor: 'var(--status-warn-soft, var(--bg-surface))',
                    borderColor: 'var(--status-warn-border, var(--border-strong))',
                    color: 'var(--ink-primary)'
                  }}
                >
                  <span>{t('v1:r73.broker.unlockConfirmText')}</span>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      data-testid="settings-broker-cancel-unlock-btn"
                      onClick={() => setBrokerUnlockConfirmOpen(false)}
                      className="fv-btn !h-6 !px-2 !text-[11px]"
                    >
                      {t('v1:r73.broker.unlockCancelBtn')}
                    </button>
                    <button
                      type="button"
                      data-testid="settings-broker-confirm-unlock-btn"
                      onClick={() => void changeBrokerLock(false)}
                      className="fv-btn fv-btn-primary !h-6 !px-2.5 !text-[11px]"
                    >
                      {t('v1:r73.broker.unlockConfirmBtn')}
                    </button>
                  </div>
                </div>
              ) : null}
            </div>

            {/* Opt-In US Market Data Source Selector (Defaults to Public Free Sources) */}
            <div
              className="flex flex-wrap items-center justify-between gap-3 pt-1"
              data-testid="settings-us-quote-source"
            >
              <div>
                <div className="text-[12.5px] font-medium" style={{ color: 'var(--ink-primary)' }}>
                  {t('v1:brokerData.usSourceTitle', { defaultValue: 'US Market Data Source' })}
                </div>
                <div className="mt-0.5 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                  {t('v1:brokerData.usSourceDesc', {
                    defaultValue:
                      'Ordinary holdings default to free public feeds; opt into connected Schwab or IBKR APIs for official quotes & extended hours.'
                  })}
                </div>
              </div>
              <div
                className="fv-segmented flex-wrap"
                role="group"
                aria-label={t('v1:brokerData.usSourceTitle', { defaultValue: 'US Market Data Source' })}
              >
                {(['public', 'schwab', 'ibkr'] as const).map((src) => {
                  const active = (settings?.usMarketDataSource ?? 'public') === src
                  return (
                    <button
                      key={src}
                      type="button"
                      data-testid={`us-quote-source-${src}`}
                      data-active={active ? 'true' : undefined}
                      onClick={() =>
                        void savePartialSettings(
                          { usMarketDataSource: src },
                          t('v1:brokerData.usSourceSaved', {
                            defaultValue: 'US market data source updated'
                          })
                        )
                      }
                      className="fv-segmented-btn !h-7 !text-[11.5px]"
                    >
                      {src === 'public'
                        ? t('v1:brokerData.sourcePublic', { defaultValue: 'Public Free (Default)' })
                        : src === 'schwab'
                          ? t('v1:brokerData.sourceSchwab', { defaultValue: 'Schwab Official API' })
                          : t('v1:brokerData.sourceIbkr', { defaultValue: 'IBKR Local Gateway' })}
                    </button>
                  )
                })}
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <div>
                <div className="text-[12.5px] font-medium" style={{ color: 'var(--ink-primary)' }}>
                  {t('v1:appearance.pollIntervalLabel')}
                </div>
                <div className="mt-0.5 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                  {t('v1:appearance.pollIntervalDesc')}
                </div>
              </div>
              <div className="fv-segmented" role="group" aria-label={t('v1:appearance.pollIntervalLabel')}>
                {([15, 30, 60, 300] as readonly QuoteRefreshIntervalSec[]).map((sec) => (
                  <button
                    key={sec}
                    type="button"
                    data-testid={`poll-interval-${sec}s`}
                    data-active={uiPreferences.quoteRefreshIntervalSec === sec ? 'true' : undefined}
                    onClick={() => {
                      updateUiPreferences({ quoteRefreshIntervalSec: sec })
                      const syncedMins = Math.max(1, Math.round(sec / 60))
                      void savePartialSettings({ quoteRefreshIntervalMinutes: syncedMins }, t('source.saved'))
                    }}
                    className="fv-segmented-btn font-mono-num !h-7 !text-[11.5px]"
                  >
                    {t('v1:appearance.pollSeconds', { sec })}
                  </button>
                ))}
              </div>
            </div>

            {/* C15: Customizable Overview Module Order & Visibility */}
            <div className="space-y-2 pt-2" data-testid="settings-overview-modules">
              <div>
                <div className="text-[12.5px] font-medium" style={{ color: 'var(--ink-primary)' }}>
                  {t('v1:appearance.overviewModulesTitle')}
                </div>
                <div className="mt-0.5 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                  {t('v1:appearance.overviewModulesDesc')}
                </div>
              </div>
              <div className="flex flex-col gap-1.5">
                {uiPreferences.overviewModuleOrder.map((modId, idx) => {
                  const hidden = uiPreferences.hiddenOverviewModules.includes(modId)
                  const moveModule = (delta: -1 | 1) => {
                    const nextIdx = idx + delta
                    if (nextIdx < 0 || nextIdx >= uiPreferences.overviewModuleOrder.length) return
                    const copy: string[] = [...uiPreferences.overviewModuleOrder]
                    const [moved] = copy.splice(idx, 1)
                    copy.splice(nextIdx, 0, moved)
                    updateUiPreferences({ overviewModuleOrder: copy })
                  }
                  const toggleVisible = () => {
                    const nextHidden = hidden
                      ? uiPreferences.hiddenOverviewModules.filter((id) => id !== modId)
                      : [...uiPreferences.hiddenOverviewModules, modId]
                    updateUiPreferences({ hiddenOverviewModules: nextHidden })
                  }
                  return (
                    <div
                      key={modId}
                      data-testid={`overview-module-row-${modId}`}
                      className="flex items-center justify-between gap-2 rounded-[8px] border px-3 py-1.5"
                      style={{
                        backgroundColor: 'var(--bg-subtle)',
                        borderColor: 'var(--border-hairline)',
                        opacity: hidden ? 0.6 : 1
                      }}
                    >
                      <label className="flex cursor-pointer items-center gap-2 text-[12px]">
                        <input
                          type="checkbox"
                          checked={!hidden}
                          onChange={toggleVisible}
                          className="h-3.5 w-3.5 accent-[var(--accent)]"
                        />
                        <span style={{ color: 'var(--ink-primary)' }}>
                          {t(`v1:appearance.moduleNames.${modId}`)}
                        </span>
                      </label>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          disabled={idx === 0}
                          onClick={() => moveModule(-1)}
                          className="fv-btn !h-6 !px-2 !text-[11px]"
                        >
                          {t('v1:appearance.moveUp')}
                        </button>
                        <button
                          type="button"
                          disabled={idx === uiPreferences.overviewModuleOrder.length - 1}
                          onClick={() => moveModule(1)}
                          className="fv-btn !h-6 !px-2 !text-[11px]"
                        >
                          {t('v1:appearance.moveDown')}
                        </button>
                      </div>
                    </div>
                  )
                })}
              </div>

              {/* Round 5 Batch 2: Default Landing Route, Hide Trend Charts, Pinned Market Tools & Reset Layout */}
              <div
                data-testid="settings-r5-layout-controls"
                className="mt-3 space-y-3 border-t pt-3"
                style={{ borderColor: 'var(--border-hairline)' }}
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div className="text-[12.5px] font-medium" style={{ color: 'var(--ink-primary)' }}>
                      {t('v1:r5b23.settingsR5.defaultLandingLabel')}
                    </div>
                    <div className="mt-0.5 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                      {t('v1:r5b23.settingsR5.defaultLandingDesc')}
                    </div>
                  </div>
                  <select
                    data-testid="settings-default-landing-select"
                    value={uiPreferences.defaultLandingRoute}
                    onChange={(e) =>
                      updateUiPreferences({
                        defaultLandingRoute: e.target.value as NavViewId
                      })
                    }
                    className="fv-select !h-8 !w-auto min-w-[140px] !text-[12px]"
                  >
                    {DEFAULT_LANDING_ROUTE_OPTIONS.map((routeId) => (
                      <option key={routeId} value={routeId}>
                        {t(`v1:nav.${routeId}`)}
                      </option>
                    ))}
                  </select>
                </div>

                <label className="flex cursor-pointer items-start justify-between gap-3">
                  <div>
                    <div className="text-[12.5px] font-medium" style={{ color: 'var(--ink-primary)' }}>
                      {t('v1:r5b23.settingsR5.hideTrendChartsLabel')}
                    </div>
                    <div className="mt-0.5 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                      {t('v1:r5b23.settingsR5.hideTrendChartsDesc')}
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    data-testid="settings-hide-trend-charts-toggle"
                    checked={uiPreferences.hideTrendCharts}
                    onChange={(e) => updateUiPreferences({ hideTrendCharts: e.target.checked })}
                    className="mt-1 h-4 w-4 accent-[var(--accent)]"
                  />
                </label>

                <div className="space-y-1.5">
                  <div className="text-[12.5px] font-medium" style={{ color: 'var(--ink-primary)' }}>
                    {t('v1:r5b23.settingsR5.pinnedToolsLabel')}
                  </div>
                  <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                    {t('v1:r5b23.settingsR5.pinnedToolsDesc')}
                  </div>
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {DEFAULT_PINNED_MARKET_TOOLS.map((toolId) => {
                      const pinned = uiPreferences.pinnedMarketTools.includes(toolId)
                      const labelKeyMap: Record<string, string> = {
                        monthly: 'v1:r5b23.marketHome.featMonthly',
                        heatmap: 'v1:r5b23.marketHome.featHeatmap',
                        concepts: 'v1:r5b23.marketHome.featConcepts',
                        calendar: 'v1:r5b23.marketHome.featCalendar',
                        disclosures: 'v1:r5b23.marketHome.featDisclosures',
                        prediction: 'v1:r5b23.marketHome.featPrediction'
                      }
                      return (
                        <button
                          key={toolId}
                          type="button"
                          data-testid={`settings-pinned-tool-${toolId}`}
                          aria-pressed={pinned}
                          onClick={() => {
                            const next = pinned
                              ? uiPreferences.pinnedMarketTools.filter((id) => id !== toolId)
                              : [...uiPreferences.pinnedMarketTools, toolId]
                            updateUiPreferences({
                              pinnedMarketTools:
                                next.length > 0 ? next : [...DEFAULT_PINNED_MARKET_TOOLS]
                            })
                          }}
                          className="rounded-full border px-2.5 py-1 text-[11.5px] font-medium transition-colors"
                          style={{
                            backgroundColor: pinned ? 'var(--accent-soft)' : 'var(--bg-subtle)',
                            borderColor: pinned ? 'var(--accent-border)' : 'var(--border-hairline)',
                            color: pinned ? 'var(--accent)' : 'var(--ink-secondary)'
                          }}
                        >
                          {t(labelKeyMap[toolId] ?? 'v1:r5b23.marketHome.featMonthly')}
                        </button>
                      )
                    })}
                  </div>
                </div>

                <div className="flex justify-end pt-1">
                  <button
                    type="button"
                    data-testid="settings-reset-layout-btn"
                    onClick={() => {
                      resetUiPreferences()
                      pushToast({
                        tone: 'ok',
                        title: t('v1:r5b23.settingsR5.resetLayoutDone')
                      })
                    }}
                    className="fv-btn !h-7 !px-3 !text-[11.5px]"
                  >
                    {t('v1:r5b23.settingsR5.resetLayoutBtn')}
                  </button>
                </div>
              </div>
            </div>
          </div>

          {/* 4 Progressive Disclosure Toggles */}
          <div className="space-y-2.5 py-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-[13px] font-medium" style={{ color: 'var(--ink-primary)' }}>
                  {t('appearance.modulesHeading', {
                    defaultValue: 'Advanced Workspace Modules'
                  })}
                </div>
                <div className="mt-0.5 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                  {t('appearance.ctrlKNote', {
                    defaultValue:
                      'Hidden modules remain 1-click reachable anytime via Ctrl+K Command Palette.'
                  })}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {advancedModuleOptions.map((mod) => {
                const enabled = Boolean(advancedModules?.[mod.key])
                return (
                  <label
                    key={mod.key}
                    className="flex cursor-pointer items-start justify-between gap-3 rounded-[8px] border px-3 py-2.5 transition-colors hover:bg-[var(--bg-hover)]"
                    style={{
                      backgroundColor: enabled ? 'var(--accent-soft)' : 'var(--bg-subtle)',
                      borderColor: enabled ? 'var(--accent-border)' : 'var(--border-hairline)'
                    }}
                  >
                    <div className="min-w-0">
                      <div
                        className="text-[12.5px] font-medium"
                        style={{ color: 'var(--ink-primary)' }}
                      >
                        {mod.label}
                      </div>
                      <div
                        className="mt-0.5 text-[11px] leading-snug"
                        style={{ color: 'var(--ink-muted)' }}
                      >
                        {mod.hint}
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      data-testid={`advanced-module-toggle-${mod.key}`}
                      checked={enabled}
                      onChange={(e) => setAdvancedModule(mod.key, e.target.checked)}
                      className="mt-0.5 h-4 w-4 shrink-0"
                    />
                  </label>
                )
              })}
            </div>
          </div>

          {/* Windows System Tray Close Behavior */}
          <div className="space-y-2.5 py-3.5">
            <div>
              <div className="text-[13px] font-medium" style={{ color: 'var(--ink-primary)' }}>
                {t('appearance.trayHeading', { defaultValue: 'Window Close & System Tray' })}
              </div>
              <div className="mt-0.5 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                {t('display.tray')}
              </div>
            </div>

            <label
              className="flex cursor-pointer items-start justify-between gap-3 rounded-[8px] border px-3 py-2.5 transition-colors hover:bg-[var(--bg-hover)]"
              style={{
                backgroundColor: minimizeToTray ? 'var(--accent-soft)' : 'var(--bg-subtle)',
                borderColor: minimizeToTray ? 'var(--accent-border)' : 'var(--border-hairline)'
              }}
            >
              <div className="flex min-w-0 items-start gap-2.5">
                <AppWindow
                  size={15}
                  strokeWidth={1.8}
                  aria-hidden="true"
                  className="mt-0.5 shrink-0"
                  style={{ color: minimizeToTray ? 'var(--accent)' : 'var(--ink-muted)' }}
                />
                <div className="min-w-0">
                  <div
                    className="text-[12.5px] font-medium"
                    style={{ color: 'var(--ink-primary)' }}
                  >
                    {t('appearance.minimizeToTrayLabel', {
                      defaultValue: 'Minimize to Windows system tray on close'
                    })}
                  </div>
                  <div
                    className="mt-0.5 text-[11px] leading-snug"
                    style={{ color: 'var(--ink-muted)' }}
                  >
                    {t('appearance.minimizeToTrayHint', {
                      defaultValue:
                        'Keep Gildstep running quietly in the notification area when closing the window. Disable to quit immediately on close.'
                    })}
                  </div>
                </div>
              </div>
              <input
                type="checkbox"
                data-testid="settings-minimize-tray-toggle"
                checked={minimizeToTray}
                onChange={() => void handleToggleMinimizeToTray()}
                className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--accent)]"
              />
            </label>
          </div>
        </div>
      </section>
          </div>
          ) : null}

          {/* Group 2: Ledger, Currency & Groups */}
          {showLedger || isServerRender ? (
          <div
            data-testid="settings-group-ledger"
            hidden={!showLedger}
            className={showLedger ? 'order-2 flex flex-col gap-4' : 'hidden'}
          >
      {/* Local Personal Ledger Status & Valuation Timezone (Zero-Demo Production Ledger) */}
      <section className="fv-panel overflow-hidden">
        <div
          className="flex items-center gap-2 border-b px-4 py-3"
          style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-chrome)' }}
        >
          <ShieldCheck size={15} strokeWidth={1.8} style={{ color: 'var(--accent)' }} />
          <h2 className="m-0 text-[13.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
            {t('v1:settings.ledgerHeader')}
          </h2>
        </div>

        <div className="space-y-3 p-4">
          <div
            className="flex flex-wrap items-center justify-between gap-3 rounded-[6px] border p-3"
            style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
          >
            <div>
              <div className="flex items-center gap-2 text-[13px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                <span>{t('data.active')}</span>
                <span data-testid="profile-active-badge" data-profile="real">
                  <Badge tone="ok">{t('data.real')}</Badge>
                </span>
              </div>
              <div className="mt-0.5 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                {t('v1:settings.ledgerDesc')}
              </div>
            </div>

            <div className="flex flex-col gap-1">
              <div className="flex flex-wrap items-center gap-2">
                <label
                  htmlFor="settings-valuation-timezone"
                  className="text-[12px] font-medium"
                  style={{ color: 'var(--ink-secondary)' }}
                >
                  {t('v1:r7.dataSource.displayTimezoneLabel')}
                </label>
                <select
                  id="settings-valuation-timezone"
                  data-testid="settings-valuation-timezone-select"
                  value={valuationTimezone}
                  onChange={(e) => handleValuationTimezoneChange(e.target.value)}
                  className="fv-select"
                >
                  <option value="Asia/Shanghai">Asia/Shanghai (UTC+8)</option>
                  <option value="Asia/Hong_Kong">Asia/Hong_Kong (UTC+8)</option>
                  <option value="Asia/Tokyo">Asia/Tokyo (UTC+9)</option>
                  <option value="America/New_York">America/New_York (ET)</option>
                  <option value="Europe/London">Europe/London (UK)</option>
                  <option value="UTC">UTC</option>
                </select>
              </div>
              <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                {t('v1:r7.dataSource.displayTimezoneDesc')}
              </span>
            </div>
          </div>

          {/* Round 7.2b: Granular Credit Card Feature & Due-Date Reminder Toggles */}
          <div
            data-testid="settings-credit-card-controls"
            className="mt-3 space-y-2.5 rounded-[8px] border p-3"
            style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
          >
            <div className="flex items-center gap-2 text-[12.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
              <CreditCard size={14} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
              <span>{t('v1:r72.creditCard.settingsSectionTitle')}</span>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0 flex-1">
                <div className="text-[12.5px] font-medium" style={{ color: 'var(--ink-primary)' }}>
                  {t('v1:r72.creditCard.settingsFeatureLabel')}
                </div>
                <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                  {t('v1:r72.creditCard.settingsFeatureDesc')}
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={creditCardFeatureEnabled}
                data-testid="settings-toggle-credit-card-feature"
                onClick={() => void handleToggleCreditCardFeature()}
                className="relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border transition-colors"
                style={{
                  backgroundColor: creditCardFeatureEnabled ? 'var(--accent)' : 'var(--bg-surface)',
                  borderColor: creditCardFeatureEnabled ? 'var(--accent)' : 'var(--border-strong)'
                }}
              >
                <span
                  aria-hidden="true"
                  className="inline-block h-3.5 w-3.5 rounded-full transition-transform"
                  style={{
                    backgroundColor: creditCardFeatureEnabled ? 'var(--bg-canvas)' : 'var(--ink-muted)',
                    transform: creditCardFeatureEnabled ? 'translateX(17px)' : 'translateX(2px)'
                  }}
                />
              </button>
            </div>

            <div
              className={`flex flex-wrap items-center justify-between gap-3 border-t pt-2.5 ${
                creditCardFeatureEnabled ? '' : 'opacity-50'
              }`}
              style={{ borderColor: 'var(--border-hairline)' }}
            >
              <div className="min-w-0 flex-1">
                <div className="text-[12.5px] font-medium" style={{ color: 'var(--ink-primary)' }}>
                  {t('v1:r72.creditCard.settingsRemindersLabel')}
                </div>
                <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                  {t('v1:r72.creditCard.settingsRemindersDesc')}
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={creditCardFeatureEnabled && creditCardRemindersEnabled}
                disabled={!creditCardFeatureEnabled}
                data-testid="settings-toggle-credit-card-reminders"
                onClick={() => void handleToggleCreditCardReminders()}
                className="relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors disabled:cursor-not-allowed"
                style={{
                  backgroundColor:
                    creditCardFeatureEnabled && creditCardRemindersEnabled
                      ? 'var(--accent)'
                      : 'var(--bg-surface)',
                  borderColor:
                    creditCardFeatureEnabled && creditCardRemindersEnabled
                      ? 'var(--accent)'
                      : 'var(--border-strong)'
                }}
              >
                <span
                  aria-hidden="true"
                  className="inline-block h-3.5 w-3.5 rounded-full transition-transform"
                  style={{
                    backgroundColor:
                      creditCardFeatureEnabled && creditCardRemindersEnabled
                        ? 'var(--bg-canvas)'
                        : 'var(--ink-muted)',
                    transform:
                      creditCardFeatureEnabled && creditCardRemindersEnabled
                        ? 'translateX(17px)'
                        : 'translateX(2px)'
                  }}
                />
              </button>
            </div>
          </div>

          <div
            className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t pt-3"
            style={{ borderColor: 'var(--border-hairline)' }}
          >
            <div>
              <div className="text-[12.5px] font-semibold" style={{ color: 'var(--status-danger)' }}>
                {t('v1:r7.ledger.dangerZoneTitle')}
              </div>
              <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                {t('v1:r7.ledger.dangerZoneDesc')}
              </div>
            </div>
            <button
              type="button"
              data-testid="settings-clear-ledger-btn"
              onClick={() => setClearLedgerOpen(true)}
              className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
              style={{
                borderColor: 'var(--status-danger-border)',
                color: 'var(--status-danger)'
              }}
            >
              <Trash2 size={12} strokeWidth={1.9} />
              <span>{t('v1:r7.ledger.clearAllBtn')}</span>
            </button>
          </div>
        </div>
      </section>

      {/* 1. Ledger Currency, Reserve Window & Manual FX Overrides */}
      <section className="fv-panel overflow-hidden">
        <div
          className="flex items-center gap-2 border-b px-4 py-3"
          style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-chrome)' }}
        >
          <Sliders size={15} strokeWidth={1.8} style={{ color: 'var(--accent)' }} />
          <h2 className="m-0 text-[13.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
            {t('display.title')}
          </h2>
        </div>

        <div className="divide-y px-4" style={{ borderColor: 'var(--border-hairline)' }}>
          <div className="flex flex-wrap items-center justify-between gap-3 py-3">
            <div>
              <div className="flex items-center gap-2 text-[13px] font-medium" style={{ color: 'var(--ink-primary)' }}>
                <span>{t('display.base')}</span>
                <Badge tone="accent">{t('display.fixed', { currency: settings?.baseCurrency ?? 'CNY' })}</Badge>
              </div>
              <div className="mt-0.5 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                {t('display.baseHint')}
              </div>
            </div>

            <div className="flex items-center gap-2">
              <span className="text-[12px]" style={{ color: 'var(--ink-secondary)' }}>
                {t('display.currency')}
              </span>
              {DISPLAY_CURRENCIES.map((code: DisplayCurrencyCode) => (
                <button
                  key={code}
                  type="button"
                  onClick={() => void setDisplayCurrency(code)}
                  className={displayCurrency === code ? 'fv-btn fv-btn-primary !h-7' : 'fv-btn !h-7'}
                >
                  {code}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 py-3">
            <div>
              <div className="text-[13px] font-medium" style={{ color: 'var(--ink-primary)' }}>
                {t('display.reserve')}
              </div>
              <div className="mt-0.5 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                {t('display.reserveHint')}
              </div>
            </div>
            <div className="flex items-center gap-2">
              <input
                type="number"
                aria-label={t('display.days')}
                min={1}
                max={180}
                value={reserveDays}
                onChange={(e) => setReserveDays(e.target.value)}
                className="fv-input w-20 font-mono-num"
              />
              <button
                type="button"
                onClick={() => {
                  const n = Number.parseInt(reserveDays, 10)
                  if (Number.isInteger(n) && n >= 1 && n <= 180) {
                    void savePartialSettings({ obligationReserveWindowDays: n }, t('display.updated'))
                  }
                }}
                className="fv-btn !h-8"
              >
                {t('save')}
              </button>
            </div>
          </div>

          {/* Manual FX Overrides */}
          {fxRates.length > 0 ? (
            <div className="space-y-2 py-3.5">
              <div className="text-[12.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                {t('fx.title')}
              </div>
              <div className="overflow-x-auto rounded-[6px] border" style={{ borderColor: 'var(--border-hairline)' }}>
                <table className="w-full border-collapse text-[12px]">
                  <thead>
                    <tr style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--ink-secondary)' }}>
                      <th className="px-3 py-1.5 text-left font-medium">{t('fx.pair')}</th>
                      <th className="px-3 py-1.5 text-right font-medium">{t('fx.automatic')}</th>
                      <th className="px-3 py-1.5 text-left font-medium">{t('fx.source')}</th>
                      <th className="px-3 py-1.5 text-left font-medium">{t('fx.override')}</th>
                      <th className="px-3 py-1.5 text-right font-medium">{t('fx.actions')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {fxRates.map((fx) => {
                      const draftVal =
                        fxDrafts[fx.pair] ??
                        (fx.manualOverrideMicros ? fromFxMicros(fx.manualOverrideMicros) : '')
                      return (
                        <tr
                          key={fx.pair}
                          className="border-t transition-colors hover:bg-[var(--bg-subtle)]"
                          style={{ borderColor: 'var(--border-hairline)' }}
                        >
                          <td className="px-3 py-1.5 font-mono-num font-medium">{fx.pair}</td>
                          <td className="px-3 py-1.5 text-right font-mono-num">{fromFxMicros(fx.rateMicros)}</td>
                          <td className="px-3 py-1.5" style={{ color: 'var(--ink-muted)' }}>
                            {fx.source}
                            {fx.manualOverrideMicros ? (
                              <Badge tone="warn" className="ml-1.5">
                                {t('fx.applied')}
                              </Badge>
                            ) : null}
                          </td>
                          <td className="px-3 py-1.5">
                            <input
                              aria-label={t('fx.rate', { pair: fx.pair })}
                              value={draftVal}
                              onChange={(e) =>
                                setFxDrafts((prev) => ({ ...prev, [fx.pair]: e.target.value }))
                              }
                              placeholder={fromFxMicros(fx.rateMicros)}
                              className="fv-input !h-7 w-28 font-mono-num !text-[12px]"
                            />
                          </td>
                          <td className="px-3 py-1.5 text-right">
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => void handleSaveFxOverride(fx.pair, false)}
                                className="fv-btn !h-6 !px-2 !text-[11px]"
                              >
                                {t('fx.apply')}
                              </button>
                              {fx.manualOverrideMicros ? (
                                <button
                                  type="button"
                                  onClick={() => void handleSaveFxOverride(fx.pair, true)}
                                  className="fv-btn fv-btn-ghost !h-6 !px-2 !text-[11px]"
                                >
                                  {t('fx.restore')}
                                </button>
                              ) : null}
                            </div>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}
        </div>
      </section>

      {/* 3. Portfolio Groups CRUD */}
      <section className="fv-panel overflow-hidden">
        <div
          className="flex items-center gap-2 border-b px-4 py-3"
          style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-chrome)' }}
        >
          <Layers size={15} strokeWidth={1.8} style={{ color: 'var(--accent)' }} />
          <h2 className="m-0 text-[13.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
            {t('groups.title')}
          </h2>
        </div>

        <div className="space-y-3 p-4">
          <form onSubmit={(e) => void handleUpsertGroup(e)} className="flex flex-wrap items-end gap-2.5">
            <div className="flex min-w-[180px] flex-1 flex-col gap-1">
              <label htmlFor="grp-name" className="text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                {t('groups.name')}
              </label>
              <input
                id="grp-name"
                required
                value={groupName}
                onChange={(e) => setGroupName(e.target.value)}
                placeholder={t('groups.example')}
                className="fv-input"
              />
            </div>

            <div className="flex flex-col gap-1">
              <label htmlFor="grp-scope" className="text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                {t('groups.scope')}
              </label>
              <select
                id="grp-scope"
                value={groupScope}
                onChange={(e) => setGroupScope(e.target.value as PortfolioGroupScope)}
                className="fv-select"
              >
                <option value="investment">{t('groups.investment')}</option>
                <option value="net_worth_only">{t('groups.personal')}</option>
              </select>
            </div>

            <div className="flex flex-col gap-1">
              <span className="text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                {t('groups.color')}
              </span>
              <div className="flex h-8 items-center gap-1.5">
                {GROUP_COLOR_SWATCHES.map((hex) => (
                  <button
                    key={hex}
                    type="button"
                    onClick={() => setGroupColor(hex)}
                    aria-label={t('groups.choose', { color: hex })}
                    aria-pressed={groupColor === hex}
                    className="flex h-6 w-6 items-center justify-center rounded-[4px] border"
                    style={{
                      backgroundColor: hex,
                      borderColor: groupColor === hex ? 'var(--ink-primary)' : 'rgba(18, 18, 18, 0.16)',
                      color: '#121212'
                    }}
                  >
                    {groupColor === hex ? <Check size={12} strokeWidth={2.5} /> : null}
                  </button>
                ))}
              </div>
            </div>

            <button type="submit" className="fv-btn fv-btn-primary">
              <Plus size={13} strokeWidth={2} />
              <span>{editingGroupId ? t('groups.update') : t('groups.add')}</span>
            </button>
            {editingGroupId ? (
              <button
                type="button"
                onClick={() => {
                  setEditingGroupId(undefined)
                  setGroupName('')
                }}
                className="fv-btn fv-btn-ghost"
              >
                {t('cancelEdit')}
              </button>
            ) : null}
          </form>

          <div className="divide-y rounded-[6px] border" style={{ borderColor: 'var(--border-hairline)' }}>
            {groups.map((g) => (
              <div key={g.id} className="flex items-center justify-between px-3.5 py-2.5 text-[12.5px]">
                <div className="flex items-center gap-2.5">
                  <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: g.color }} />
                  <span className="font-medium" style={{ color: 'var(--ink-primary)' }}>
                    {ledgerText(g.name)}
                  </span>
                  <Badge tone={g.scope === 'investment' ? 'accent' : 'neutral'}>
                    {g.scope === 'investment' ? t('groups.investment') : t('groups.netWorth')}
                  </Badge>
                  {g.isDefault ? <Badge tone="ok">{t('groups.default')}</Badge> : null}
                </div>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => {
                      setEditingGroupId(g.id)
                      setGroupName(g.name)
                      setGroupScope(g.scope)
                      setGroupColor(g.color)
                    }}
                    className="fv-btn !h-6 !px-2 !text-[11.5px]"
                  >
                    {t('edit')}
                  </button>
                  {!g.isDefault ? (
                    <button
                      type="button"
                      data-testid={`settings-delete-group-btn-${g.id}`}
                      onClick={() => {
                        setPendingDeleteConfirm({ kind: 'group', group: g })
                        setPendingDeleteStep(1)
                      }}
                      className="fv-icon-btn !h-6 !w-6"
                      aria-label={t('groups.remove', { name: ledgerText(g.name) })}
                      title={t('groups.delete')}
                    >
                      <Trash2 size={12.5} strokeWidth={1.75} />
                    </button>
                  ) : null}
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>
          </div>
          ) : null}

          {/* Group 3: Security, Lock & Emergency Kit */}
          {showSecurity || isServerRender ? (
          <div
            data-testid="settings-group-security"
            hidden={!showSecurity}
            className={showSecurity ? 'order-3 flex flex-col gap-4' : 'hidden'}
          >
      {/* 4. Security & Independent Device Lock */}
      <section data-testid="settings-security-section" className="fv-panel overflow-hidden">
        <div
          className="flex items-center justify-between border-b px-4 py-3"
          style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-chrome)' }}
        >
          <div className="flex items-center gap-2">
            <Lock size={15} strokeWidth={1.8} style={{ color: 'var(--accent)' }} />
            <h2 className="m-0 text-[13.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
              {t('pin.title')}
            </h2>
          </div>
          <Badge tone={security.isLockEnabled ? 'ok' : 'neutral'}>
            {security.isLockEnabled ? t('pin.on') : t('pin.off')}
          </Badge>
        </div>

        <div className="space-y-4 p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              {!security.isLockEnabled ? (
                <button
                  type="button"
                  data-testid="pin-setup-open-btn"
                  onClick={() => {
                    setPinMode('setup')
                    setPinError(null)
                  }}
                  className="fv-btn fv-btn-primary"
                >
                  <KeyRound size={13} strokeWidth={1.85} />
                  <span>{t('pin.setup')}</span>
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      setPinMode('change')
                      setPinError(null)
                    }}
                    className="fv-btn"
                  >
                    {t('pin.change')}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setPinMode('disable')
                      setPinError(null)
                    }}
                    className="fv-btn fv-btn-danger"
                  >
                    {t('pin.disable')}
                  </button>
                  <button
                    type="button"
                    data-testid="pin-lock-now-btn"
                    onClick={() => void lockApp()}
                    className="fv-btn fv-btn-primary"
                  >
                    <Lock size={13} strokeWidth={1.85} />
                    <span>{t('pin.lock')}</span>
                  </button>
                </>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-3 text-[12px]">
              <label className="flex items-center gap-1.5" style={{ color: 'var(--ink-secondary)' }}>
                <span>{t('pin.idle')}</span>
                <select
                  aria-label={t('pin.delay')}
                  value={autoLockIdle}
                  onChange={(e) => {
                    setAutoLockIdle(e.target.value)
                    void savePartialSettings(
                      { autoLockIdleMinutes: Number.parseInt(e.target.value, 10) || 0 },
                      t('pin.saved')
                    )
                  }}
                  className="fv-select !h-7"
                >
                  <option value="0">{t('pin.never')}</option>
                  <option value="5">{t('pin.minutes', { minutes: 5 })}</option>
                  <option value="15">{t('pin.minutes', { minutes: 15 })}</option>
                  <option value="30">{t('pin.minutes', { minutes: 30 })}</option>
                  <option value="60">{t('pin.minutes', { minutes: 60 })}</option>
                </select>
              </label>

              <label className="flex items-center gap-1.5" style={{ color: 'var(--ink-secondary)' }}>
                <input
                  type="checkbox"
                  checked={lockOnSleep}
                  onChange={(e) => {
                    setLockOnSleep(e.target.checked)
                    void savePartialSettings({ lockOnSystemSleep: e.target.checked }, t('pin.sleepSaved'))
                  }}
                />
                <span>{t('pin.sleep')}</span>
              </label>
            </div>
          </div>

          {pinMode !== 'none' ? (
            <form
              onSubmit={(e) => void handlePinSubmit(e)}
              className="space-y-3 rounded-[6px] border p-3.5"
              style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
            >
              <div className="text-[12.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                {pinMode === 'setup' ? t('pin.enable') : pinMode === 'change' ? t('pin.modify') : t('pin.verify')}
              </div>
              {pinError ? (
                <div className="text-[12px]" style={{ color: 'var(--status-danger)' }}>
                  {pinError}
                </div>
              ) : null}
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                {pinMode !== 'setup' ? (
                  <input
                    type="password"
                    required
                    placeholder={t('pin.current')}
                    aria-label={t('pin.current')}
                    value={currentPin}
                    onChange={(e) => setCurrentPin(e.target.value)}
                    className="fv-input"
                  />
                ) : null}
                {pinMode !== 'disable' ? (
                  <>
                    <input
                      type="password"
                      data-testid="pin-new-input"
                      required
                      minLength={4}
                      placeholder={t('pin.placeholder')}
                      aria-label={t('pin.new')}
                      value={newPin}
                      onChange={(e) => setNewPin(e.target.value)}
                      className="fv-input"
                    />
                    <input
                      type="password"
                      data-testid="pin-confirm-input"
                      required
                      minLength={4}
                      placeholder={t('pin.repeat')}
                      aria-label={t('pin.confirm')}
                      value={confirmPin}
                      onChange={(e) => setConfirmPin(e.target.value)}
                      className="fv-input"
                    />
                  </>
                ) : null}
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="submit"
                  data-testid="pin-submit-btn"
                  disabled={pinBusy}
                  className="fv-btn fv-btn-primary !h-7"
                >
                  {pinBusy ? t('processing') : t('pin.submit')}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPinMode('none')
                    setPinError(null)
                    setCurrentPin('')
                    setNewPin('')
                    setConfirmPin('')
                  }}
                  className="fv-btn fv-btn-ghost !h-7"
                >
                  {t('cancel')}
                </button>
              </div>
            </form>
          ) : null}

          {/* Privacy Masking Defaults */}
          <div
            className="space-y-2 rounded-[6px] border p-3"
            style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
          >
            <div className="flex items-center gap-1.5 text-[12.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
              <EyeOff size={14} strokeWidth={1.8} style={{ color: 'var(--accent)' }} />
              <span>{t('pin.privacyHeading', { defaultValue: 'Privacy Masking Defaults' })}</span>
            </div>
            <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
              <label className="flex cursor-pointer items-center gap-2 text-[12.5px]" style={{ color: 'var(--ink-primary)' }}>
                <input
                  type="checkbox"
                  checked={blurDefault}
                  onChange={(e) => {
                    setBlurDefault(e.target.checked)
                    void savePartialSettings({ privacyBlurDefault: e.target.checked }, t('display.privacySaved'))
                  }}
                  className="accent-[var(--accent)]"
                />
                <span>{t('display.privacy')}</span>
              </label>

              <label className="flex cursor-pointer items-center gap-2 text-[12.5px]" style={{ color: 'var(--ink-primary)' }}>
                <input
                  type="checkbox"
                  checked={blurOnUnfocus}
                  onChange={(e) => {
                    setBlurOnUnfocus(e.target.checked)
                    void savePartialSettings({ privacyBlurOnUnfocus: e.target.checked }, t('display.blurSaved'))
                  }}
                  className="accent-[var(--accent)]"
                />
                <span>{t('display.blur')}</span>
              </label>
            </div>
          </div>

          {/* Spec §5.3 Mandatory Transparent Disk Security Disclosure */}
          <div
            className="flex items-start gap-2.5 rounded-[6px] border p-3 text-[12px] leading-[1.55]"
            style={{
              backgroundColor: 'var(--status-warn-soft)',
              borderColor: 'var(--status-warn-border)',
              color: 'var(--ink-primary)'
            }}
          >
            <ShieldAlert size={16} strokeWidth={1.85} className="mt-0.5 shrink-0" style={{ color: 'var(--status-warn)' }} />
            <div>
              <strong>{t('pin.notice')}</strong>
              {t('pin.security')}{' '}<strong>{t('pin.plain')}</strong>{' '}{t('pin.encrypt')}
            </div>
          </div>
        </div>
      </section>
      <V5SettingsSections sections={['emergency_kit']} />
          </div>
          ) : null}

          {/* Group 4: Cross-Device Sync & Broker Connect */}
          {showSync || isServerRender ? (
          <div
            data-testid="settings-group-sync"
            hidden={!showSync}
            className={showSync ? 'order-4 flex flex-col gap-4' : 'hidden'}
          >
            <SyncCenterSection />
            {uiExperienceMode === 'pro' ? (
              <BrokerSyncSection />
            ) : (
              <section
                data-testid="broker-sync-pro-folded-card"
                className="fv-panel flex flex-wrap items-center justify-between gap-3 px-4 py-3"
              >
                <div>
                  <div className="text-[13px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                    {t('v1:settings.brokerFoldedTitle')}
                  </div>
                  <div className="mt-0.5 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                    {t('v1:settings.brokerFoldedDesc')}
                  </div>
                </div>
                <button
                  type="button"
                  data-testid="enable-pro-from-broker-btn"
                  onClick={() => setUiExperienceMode('pro')}
                  className="fv-btn !h-7 !text-[12px]"
                >
                  {t('v1:settings.enableProMode')}
                </button>
              </section>
            )}
          </div>
          ) : null}

          {/* Group 6: Import Rules, Proxy & Backups */}
          {showData || isServerRender ? (
          <div
            data-testid="settings-group-data"
            hidden={!showData}
            className={showData ? 'order-6 flex flex-col gap-4' : 'hidden'}
          >
      {/* 5. CSV Migration, Backups & Monthly Reports */}
      <section className="fv-panel overflow-hidden">
        <div
          className="flex items-center gap-2 border-b px-4 py-3"
          style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-chrome)' }}
        >
          <Database size={15} strokeWidth={1.8} style={{ color: 'var(--accent)' }} />
          <h2 className="m-0 text-[13.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
            {t('data.title')}
          </h2>
        </div>

        <div className="space-y-4 p-4">
          {/* Data Operations Grid */}
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <div className="flex flex-col justify-between gap-3 rounded-[6px] border p-3.5" style={{ borderColor: 'var(--border-hairline)' }}>
              <div>
                <div className="flex items-center gap-1.5 text-[13px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                  <FileSpreadsheet size={14} strokeWidth={1.8} style={{ color: 'var(--accent)' }} />
                  <span>{t('csv.title')}</span>
                </div>
                <p className="mt-1 mb-0 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                  {t('csv.hint')}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <button type="button" onClick={() => openModal('csv_import')} className="fv-btn fv-btn-primary">
                  {t('csv.import')}
                </button>
                <button type="button" onClick={() => void handleExportLedgerCsv()} className="fv-btn">
                  <Download size={12.5} strokeWidth={1.75} />
                  <span>{t('csv.export')}</span>
                </button>
              </div>
            </div>

            <div className="flex flex-col justify-between gap-3 rounded-[6px] border p-3.5" style={{ borderColor: 'var(--border-hairline)' }}>
              <div>
                <div className="flex items-center gap-1.5 text-[13px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                  <Archive size={14} strokeWidth={1.8} style={{ color: 'var(--accent)' }} />
                  <span>{t('data.backups')}</span>
                </div>
                <p className="mt-1 mb-0 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                  {t('data.backupHint')}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <button type="button" onClick={() => openModal('backup')} className="fv-btn fv-btn-primary">
                  {t('data.manage')}
                </button>
                <button
                  type="button"
                  data-testid="settings-export-portable-zip-btn"
                  disabled={exportingPortableZip}
                  onClick={() => void handleExportPortableZip()}
                  className="fv-btn"
                  title={t('portableZip.exportHint', {
                    defaultValue:
                      'Export a human-readable ZIP with CSV ledgers & JSON preferences (strictly zero secrets).'
                  })}
                >
                  {exportingPortableZip ? (
                    <RefreshCw size={12.5} strokeWidth={1.75} className="fv-spin" />
                  ) : (
                    <Download size={12.5} strokeWidth={1.75} />
                  )}
                  <span>
                    {exportingPortableZip
                      ? t('portableZip.exportingBtn', { defaultValue: 'Exporting ZIP…' })
                      : t('portableZip.exportBtn', {
                          defaultValue: 'Export All Data (Readable ZIP)'
                        })}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleOpenExplorer('backups')}
                  className="fv-btn"
                >
                  <FolderOpen size={12.5} strokeWidth={1.75} />
                  <span>{t('data.folder')}</span>
                </button>
              </div>
            </div>

            <div className="flex flex-col justify-between gap-3 rounded-[6px] border p-3.5" style={{ borderColor: 'var(--border-hairline)' }}>
              <div className="space-y-2">
                <div className="flex items-center gap-1.5 text-[13px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                  <FileText size={14} strokeWidth={1.8} style={{ color: 'var(--accent)' }} />
                  <span>{t('report.title')}</span>
                </div>
                <div className="flex items-center gap-2">
                  <input
                    aria-label={t('report.period')}
                    value={reportPeriod}
                    onChange={(e) => setReportPeriod(e.target.value)}
                    placeholder="2026-12"
                    className="fv-input !h-7 w-28 font-mono-num !text-[12px]"
                  />
                  <label className="flex items-center gap-1.5 text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                    <input
                      type="checkbox"
                      checked={reportPrivacyBlur}
                      onChange={(e) => setReportPrivacyBlur(e.target.checked)}
                    />
                    <span>{t('report.mask')}</span>
                  </label>
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={exportingReport}
                  onClick={() => void handleExportMonthlyReport()}
                  className="fv-btn fv-btn-primary"
                >
                  <CheckCircle2 size={12.5} strokeWidth={1.85} />
                  <span>{exportingReport ? t('report.generating') : t('report.export')}</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleOpenExplorer('logs')}
                  className="fv-btn"
                >
                  {t('report.logs')}
                </button>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* SQLite Storage Health & Maintenance (VACUUM / WAL Checkpoint) */}
      <section
        data-testid="sqlite-maintenance-card"
        className="fv-panel overflow-hidden"
      >
        <div
          className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3"
          style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-chrome)' }}
        >
          <div className="flex flex-wrap items-center gap-2">
            <HardDrive size={15} strokeWidth={1.8} style={{ color: 'var(--accent)' }} />
            <h2 className="m-0 text-[13.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
              {t('sqliteMaintenance.title', {
                defaultValue: 'SQLite Storage Health & Maintenance (VACUUM / WAL Checkpoint)'
              })}
            </h2>
            <Badge tone={!dbHealth || dbHealth.state === 'healthy' ? 'ok' : 'danger'}>
              {!dbHealth || dbHealth.state === 'healthy'
                ? t('sqliteMaintenance.dbHealthyBadge', { defaultValue: 'DB Healthy' })
                : t('sqliteMaintenance.dbAttentionBadge', { defaultValue: 'Check Required' })}
            </Badge>
            <Badge tone="neutral">
              {t('data.real')}
            </Badge>
          </div>
          <button
            type="button"
            data-testid="sqlite-maintenance-run-btn"
            disabled={
              runningSqliteMaintenance || Boolean(dbHealth && dbHealth.state !== 'healthy')
            }
            onClick={() => void handleRunSqliteMaintenance()}
            className="fv-btn fv-btn-primary !h-7 !text-[12px]"
          >
            {runningSqliteMaintenance ? (
              <RefreshCw size={12.5} strokeWidth={1.85} className="fv-spin" />
            ) : (
              <ShieldCheck size={12.5} strokeWidth={1.85} />
            )}
            <span>
              {runningSqliteMaintenance
                ? t('sqliteMaintenance.runningBtn', { defaultValue: 'Running Maintenance…' })
                : t('sqliteMaintenance.runBtn', {
                    defaultValue: 'Run DB Health Check & Compact (VACUUM)'
                  })}
            </span>
          </button>
        </div>

        <div className="space-y-3 p-4">
          <p className="m-0 text-[12px]" style={{ color: 'var(--ink-muted)' }}>
            {t('sqliteMaintenance.subtitle', {
              defaultValue:
                'Runs PRAGMA integrity_check, WAL checkpoint (TRUNCATE), query optimizer stats, and safe VACUUM compaction on the active local database.'
            })}
          </p>

          {lastSqliteMaintenance ? (
            <div
              className="space-y-2.5 rounded-[var(--radius-sm)] border p-3"
              style={{
                backgroundColor: 'var(--bg-subtle)',
                borderColor: 'var(--border-hairline)'
              }}
            >
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div className="space-y-1">
                  <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                    {t('sqliteMaintenance.integrityLabel', { defaultValue: 'Integrity Check' })}
                  </div>
                  <div>
                    <Badge tone={lastSqliteMaintenance.ok ? 'ok' : 'danger'}>
                      {lastSqliteMaintenance.integrityCheck || (lastSqliteMaintenance.ok ? 'ok' : 'error')}
                    </Badge>
                  </div>
                </div>
                <div className="space-y-1">
                  <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                    {t('sqliteMaintenance.beforeSizeLabel', { defaultValue: 'DB Size Before' })}
                  </div>
                  <div
                    className="font-mono-num text-[12.5px] font-semibold"
                    style={{ color: 'var(--ink-primary)' }}
                  >
                    {formatSqliteBytes(lastSqliteMaintenance.dbBytesBefore)}
                  </div>
                </div>
                <div className="space-y-1">
                  <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                    {t('sqliteMaintenance.afterSizeLabel', { defaultValue: 'DB Size After' })}
                  </div>
                  <div
                    className="font-mono-num text-[12.5px] font-semibold"
                    style={{ color: 'var(--ink-primary)' }}
                  >
                    {formatSqliteBytes(lastSqliteMaintenance.dbBytesAfter)}
                  </div>
                </div>
                <div className="space-y-1">
                  <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                    {t('sqliteMaintenance.reclaimedLabel', { defaultValue: 'Reclaimed Space' })}
                  </div>
                  <div
                    className="font-mono-num text-[12.5px] font-semibold"
                    style={{
                      color:
                        lastSqliteMaintenance.reclaimedBytes > 0
                          ? 'var(--status-ok)'
                          : 'var(--ink-primary)'
                    }}
                  >
                    {formatSqliteBytes(lastSqliteMaintenance.reclaimedBytes)}
                  </div>
                </div>
              </div>

              <div
                className="flex flex-wrap items-center justify-between gap-2 border-t pt-2 text-[11px] tabular-nums"
                style={{
                  borderColor: 'var(--border-hairline)',
                  color: 'var(--ink-muted)'
                }}
              >
                <span>
                  {t('sqliteMaintenance.durationMeta', {
                    ms: lastSqliteMaintenance.durationMs,
                    checkpointed: lastSqliteMaintenance.walCheckpoint.checkpointed,
                    log: lastSqliteMaintenance.walCheckpoint.log,
                    defaultValue: 'Completed in {{ms}} ms · WAL {{checkpointed}}/{{log}}'
                  })}
                </span>
                <span className="font-mono-num">
                  {lastSqliteMaintenance.ranAt.replace('T', ' ').slice(0, 19)} UTC
                </span>
              </div>

              {!lastSqliteMaintenance.ok && lastSqliteMaintenance.integrityMessages.length > 0 ? (
                <div
                  role="alert"
                  className="rounded-[var(--radius-xs)] border px-2.5 py-1.5 font-mono text-[11px]"
                  style={{
                    backgroundColor: 'var(--status-danger-soft)',
                    borderColor: 'var(--status-danger-border)',
                    color: 'var(--status-danger)'
                  }}
                >
                  {lastSqliteMaintenance.integrityMessages.slice(0, 3).join(' · ')}
                </div>
              ) : null}
            </div>
          ) : (
            <div
              className="rounded-[var(--radius-sm)] border border-dashed px-3 py-2.5 text-[11.5px]"
              style={{
                borderColor: 'var(--border-strong)',
                color: 'var(--ink-muted)'
              }}
            >
              {t('sqliteMaintenance.emptyHint', {
                defaultValue:
                  'No maintenance run recorded in this session. Run anytime to verify integrity and reclaim free SQLite pages.'
              })}
            </div>
          )}
        </div>
      </section>

      {/* 6. Import Automation Rules Manager (Deterministic, ReDoS-Free) */}
      <section id="import-rules-section" className="fv-panel overflow-hidden">
        <div
          className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3"
          style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-chrome)' }}
        >
          <div className="flex items-center gap-2">
            <Wand2 size={15} strokeWidth={1.8} style={{ color: 'var(--accent)' }} />
            <h2 className="m-0 text-[13.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
              {t('rule.title')}
            </h2>
            <Badge tone="neutral">{t('rule.total', { total: importRules.length })}</Badge>
          </div>
          <button
            type="button"
            onClick={() => openModal('csv_import')}
            className="fv-btn !h-7 !text-[11.5px]"
          >
            <FileSpreadsheet size={12.5} strokeWidth={1.75} />
            <span>{t('rule.test')}</span>
          </button>
        </div>

        <div className="space-y-4 p-4">
          <p className="m-0 text-[12px]" style={{ color: 'var(--ink-muted)' }}>
            {t('rule.hint')}
          </p>

          <form
            onSubmit={(e) => void handleSaveImportRule(e)}
            className="space-y-3 rounded-[6px] border p-3.5"
            style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
          >
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-4">
              <div className="flex flex-col gap-1 sm:col-span-2">
                <label htmlFor="rule-name" className="text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                  {t('rule.name')}
                </label>
                <input
                  id="rule-name"
                  required
                  value={ruleName}
                  onChange={(e) => setRuleName(e.target.value)}
                  placeholder={t('rule.nameHint')}
                  className="fv-input"
                />
              </div>
              <div className="flex flex-col gap-1">
                <label htmlFor="rule-priority" className="text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                  {t('rule.priority')}
                </label>
                <input
                  id="rule-priority"
                  type="number"
                  min={1}
                  max={9999}
                  value={rulePriority}
                  onChange={(e) => setRulePriority(e.target.value)}
                  className="fv-input font-mono-num"
                />
              </div>
              <div className="flex flex-col gap-1">
                <label htmlFor="rule-inst" className="text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                  {t('rule.code')}
                </label>
                <input
                  id="rule-inst"
                  value={ruleInstitutionFilter}
                  onChange={(e) => setRuleInstitutionFilter(e.target.value)}
                  placeholder={t('rule.all')}
                  className="fv-input font-mono-num"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-4">
              <div className="flex flex-col gap-1">
                <label htmlFor="rule-field" className="text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                  {t('rule.field')}
                </label>
                <select
                  id="rule-field"
                  value={ruleMatchField}
                  onChange={(e) => setRuleMatchField(e.target.value as ImportRuleMatchField)}
                  className="fv-select"
                >
                  {IMPORT_RULE_MATCH_FIELDS.map((f) => (
                    <option key={f} value={f}>
                      {IMPORT_RULE_FIELD_LABELS[f]}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex flex-col gap-1">
                <label htmlFor="rule-op" className="text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                  {t('rule.operator')}
                </label>
                <select
                  id="rule-op"
                  value={ruleMatchOperator}
                  onChange={(e) => setRuleMatchOperator(e.target.value as ImportRuleMatchOperator)}
                  className="fv-select"
                >
                  {IMPORT_RULE_MATCH_OPERATORS.map((op) => (
                    <option key={op} value={op}>
                      {IMPORT_RULE_OP_LABELS[op]}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex flex-col gap-1 sm:col-span-2">
                <label htmlFor="rule-pattern" className="text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                  {t('rule.keyword')}
                </label>
                <input
                  id="rule-pattern"
                  required
                  value={rulePattern}
                  onChange={(e) => setRulePattern(e.target.value)}
                  placeholder={t('rule.example')}
                  className="fv-input"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-4">
              <div className="flex flex-col gap-1">
                <label htmlFor="rule-event-type" className="text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                  {t('rule.type')}
                </label>
                <select
                  id="rule-event-type"
                  value={ruleActionEventType}
                  onChange={(e) => setRuleActionEventType(e.target.value)}
                  className="fv-select"
                >
                  <option value="">{t('rule.keepType')}</option>
                  {LEDGER_EVENT_TYPES.map((et) => (
                    <option key={et} value={et}>
                      {t('holdings:event.' + et)}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex flex-col gap-1">
                <label htmlFor="rule-account" className="text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                  {t('rule.account')}
                </label>
                <select
                  id="rule-account"
                  value={ruleActionAccountId}
                  onChange={(e) => setRuleActionAccountId(e.target.value)}
                  className="fv-select"
                >
                  <option value="">{t('rule.keepAccount')}</option>
                  {accounts
                    .filter((a) => !a.archived)
                    .map((a) => (
                      <option key={a.id} value={a.id}>
                        {ledgerText(a.name)}
                      </option>
                    ))}
                </select>
              </div>
              <div className="flex flex-col gap-1">
                <label htmlFor="rule-fee-mode" className="text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                  {t('rule.fees')}
                </label>
                <select
                  id="rule-fee-mode"
                  value={ruleActionFeeHandling}
                  onChange={(e) => setRuleActionFeeHandling(e.target.value as ImportFeeHandling)}
                  className="fv-select"
                >
                  {IMPORT_FEE_HANDLINGS.map((fh) => (
                    <option key={fh} value={fh}>
                      {IMPORT_FEE_HANDLING_LABELS[fh]}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex flex-col gap-1">
                <label htmlFor="rule-fee-bps" className="text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                  {ruleActionFeeHandling === 'rule_added_bps' ? t('rule.rate') : t('rule.append')}
                </label>
                {ruleActionFeeHandling === 'rule_added_bps' ? (
                  <input
                    id="rule-fee-bps"
                    type="number"
                    min={0}
                    max={10000}
                    required
                    value={ruleActionFeeBps}
                    onChange={(e) => setRuleActionFeeBps(e.target.value)}
                    placeholder={t('rule.rateHint')}
                    className="fv-input font-mono-num"
                  />
                ) : (
                  <input
                    id="rule-fee-bps"
                    value={ruleActionNoteAppend}
                    onChange={(e) => setRuleActionNoteAppend(e.target.value)}
                    placeholder={t('rule.tag')}
                    className="fv-input"
                  />
                )}
              </div>
            </div>

            {ruleActionFeeHandling === 'rule_added_bps' ? (
              <div className="flex flex-col gap-1">
                <label htmlFor="rule-note-extra" className="text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                  {t('rule.append')}
                </label>
                <input
                  id="rule-note-extra"
                  value={ruleActionNoteAppend}
                  onChange={(e) => setRuleActionNoteAppend(e.target.value)}
                  placeholder={t('rule.appendHint')}
                  className="fv-input"
                />
              </div>
            ) : null}

            <div className="flex items-center gap-2">
              <button type="submit" disabled={ruleSaving} className="fv-btn fv-btn-primary">
                <Plus size={13} strokeWidth={2} />
                <span>{ruleSaving ? t('saving') : editingRuleId ? t('rule.update') : t('rule.create')}</span>
              </button>
              {editingRuleId ? (
                <button type="button" onClick={resetRuleForm} className="fv-btn fv-btn-ghost">
                  {t('cancelEdit')}
                </button>
              ) : null}
            </div>
          </form>

          {importRules.length === 0 ? (
            <div
              className="rounded-[6px] border border-dashed px-4 py-6 text-center text-[12px]"
              style={{ borderColor: 'var(--border-strong)', color: 'var(--ink-muted)' }}
            >
              {t('rule.empty')}
            </div>
          ) : (
            <div className="divide-y rounded-[6px] border" style={{ borderColor: 'var(--border-hairline)' }}>
              {importRules.map((rule) => {
                const targetAcctName = rule.actionAccountId
                  ? accounts.find((a) => a.id === rule.actionAccountId)?.name ?? rule.actionAccountId
                  : null
                return (
                  <div
                    key={rule.id}
                    className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-[12px]"
                    style={{ opacity: rule.enabled ? 1 : 0.6 }}
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge tone="neutral">P{rule.priority}</Badge>
                        <span className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                          {ledgerText(rule.name)}
                        </span>
                        <Badge tone={rule.enabled ? 'ok' : 'neutral'}>
                          {rule.enabled ? t('rule.enabled') : t('rule.disabled')}
                        </Badge>
                        <Badge tone="accent">v{rule.version}</Badge>
                        {rule.institutionFilter ? (
                          <Badge tone="neutral">{t('rule.institutionBadge', { code: rule.institutionFilter })}</Badge>
                        ) : null}
                      </div>
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                        <span>
                          {t('rule.condition', { field: IMPORT_RULE_FIELD_LABELS[rule.matchField], operator: IMPORT_RULE_OP_LABELS[rule.matchOperator] })}{' '}
                          <code>{ledgerText(rule.pattern)}</code>
                        </span>
                        <span>→</span>
                        <span>
                          {[
                            rule.actionEventType ? t('rule.asType', { type: t('holdings:event.' + rule.actionEventType) }) : null,
                            targetAcctName ? t('rule.asAccount', { account: ledgerText(targetAcctName) }) : null,
                            rule.actionFeeHandling === 'rule_added_bps' && rule.actionFeeBps != null
                              ? t('rule.addFee', { bps: rule.actionFeeBps })
                              : null,
                            rule.actionNoteAppend ? t('rule.addNote', { note: ledgerText(rule.actionNoteAppend) }) : null
                          ]
                            .filter(Boolean)
                            .join(' · ') || t('rule.flag')}
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => void handleToggleRuleEnabled(rule)}
                        className="fv-btn !h-6 !px-2 !text-[11px]"
                      >
                        {rule.enabled ? t('rule.disable') : t('rule.enable')}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingRuleId(rule.id)
                          setRuleName(rule.name)
                          setRulePriority(String(rule.priority))
                          setRuleInstitutionFilter(rule.institutionFilter ?? '')
                          setRuleMatchField(rule.matchField)
                          setRuleMatchOperator(rule.matchOperator)
                          setRulePattern(rule.pattern)
                          setRuleActionEventType(rule.actionEventType ?? '')
                          setRuleActionAccountId(rule.actionAccountId ?? '')
                          setRuleActionFeeHandling(rule.actionFeeHandling)
                          setRuleActionFeeBps(
                            rule.actionFeeBps != null ? String(rule.actionFeeBps) : ''
                          )
                          setRuleActionNoteAppend(rule.actionNoteAppend ?? '')
                        }}
                        className="fv-btn !h-6 !px-2 !text-[11px]"
                      >
                        {t('edit')}
                      </button>
                      <button
                        type="button"
                        data-testid={`settings-delete-rule-btn-${rule.id}`}
                        onClick={() => {
                          setPendingDeleteConfirm({ kind: 'rule', rule })
                          setPendingDeleteStep(1)
                        }}
                        className="fv-icon-btn !h-6 !w-6"
                        aria-label={t('rule.remove', { name: ledgerText(rule.name) })}
                        title={t('rule.delete')}
                      >
                        <Trash2 size={12.5} strokeWidth={1.75} />
                      </button>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </section>

      <DataSourceSwitcherSection />

      <DataCapabilityCenterSection sectionRef={doctorSectionRef} />

      {/* 2. Quotes, Proxy & Data Sources Attribution (Quote refresh unified into Appearance poll-interval) */}
      <section className="fv-panel overflow-hidden">
        <div
          className="flex items-center gap-2 border-b px-4 py-3"
          style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-chrome)' }}
        >
          <Globe size={15} strokeWidth={1.8} style={{ color: 'var(--accent)' }} />
          <h2 className="m-0 text-[13.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
            {t('source.title')}
          </h2>
        </div>

        <div className="space-y-4 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]" style={{ color: 'var(--ink-secondary)' }}>
            <span>{t('v1:r7.dataSource.unifiedRefreshNote', { sec: uiPreferences.quoteRefreshIntervalSec })}</span>
            <button
              type="button"
              onClick={() => handleSelectGroup('appearance')}
              className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
            >
              {t('v1:r7.dataSource.jumpToRefreshBtn')}
            </button>
          </div>

          <div
            className="space-y-3 rounded-[6px] border p-3.5"
            style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Wifi size={14} strokeWidth={1.8} style={{ color: 'var(--accent)' }} />
                <span className="text-[13px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                  {t('proxy.title')}
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                {PROXY_MODES.map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setProxyMode(m)}
                    className={proxyMode === m ? 'fv-btn fv-btn-primary !h-7' : 'fv-btn !h-7'}
                  >
                    {m === 'system' ? t('proxy.system') : m === 'direct' ? t('proxy.direct') : t('proxy.custom')}
                  </button>
                ))}
              </div>
            </div>

            {proxyMode === 'custom' ? (
              <div className="space-y-2">
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-4">
                  <select
                    aria-label={t('proxy.protocol')}
                    value={proxyProtocol}
                    onChange={(e) => setProxyProtocol(e.target.value as ProxyProtocol)}
                    className="fv-select"
                  >
                    {PROXY_PROTOCOLS.map((p) => (
                      <option key={p} value={p}>
                        {p.toUpperCase()}
                      </option>
                    ))}
                  </select>
                  <input
                    aria-label={t('proxy.host')}
                    value={proxyHost}
                    onChange={(e) => setProxyHost(e.target.value)}
                    placeholder="127.0.0.1"
                    className="fv-input font-mono-num sm:col-span-2"
                  />
                  <input
                    aria-label={t('proxy.port')}
                    type="number"
                    min={1}
                    max={65535}
                    value={proxyPort}
                    onChange={(e) => setProxyPort(e.target.value)}
                    placeholder="7890"
                    className="fv-input font-mono-num"
                  />
                </div>
                <p className="m-0 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                  {t('proxy.support')}
                </p>
              </div>
            ) : null}

            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                {t('proxy.cached')}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={testingProxy}
                  onClick={() => void handleTestProxy()}
                  className="fv-btn !h-7"
                >
                  {testingProxy ? t('proxy.testing') : t('proxy.test')}
                </button>
                <button type="button" onClick={() => void handleSaveProxy()} className="fv-btn fv-btn-primary !h-7">
                  {t('proxy.save')}
                </button>
              </div>
            </div>

            {proxyTestMsg ? (
              <div
                className="rounded-[4px] border px-2.5 py-1.5 text-[12px]"
                style={{
                  backgroundColor: proxyTestMsg.ok ? 'var(--status-ok-soft)' : 'var(--status-danger-soft)',
                  borderColor: proxyTestMsg.ok ? 'var(--status-ok-border)' : 'var(--status-danger-border)',
                  color: proxyTestMsg.ok ? 'var(--status-ok)' : 'var(--status-danger)'
                }}
              >
                {proxyTestMsg.text}
              </div>
            ) : null}
          </div>

          {/* Data Source Attribution Table */}
          <div className="space-y-2">
            <div className="text-[12.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
              {t('source.attribution')}
            </div>
            <div className="overflow-x-auto rounded-[6px] border" style={{ borderColor: 'var(--border-hairline)' }}>
              <table className="w-full border-collapse text-[12px]">
                <thead>
                  <tr style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--ink-secondary)' }}>
                    <th className="px-3 py-2 text-left font-medium">{t('source.name')}</th>
                    <th className="px-3 py-2 text-left font-medium">{t('source.markets')}</th>
                    <th className="px-3 py-2 text-left font-medium">{t('source.cadence')}</th>
                    <th className="px-3 py-2 text-left font-medium">{t('source.license')}</th>
                  </tr>
                </thead>
                <tbody>
                  {effectiveSources.map((src) => (
                    <tr
                      key={src.id}
                      className="border-t transition-colors hover:bg-[var(--bg-subtle)]"
                      style={{ borderColor: 'var(--border-hairline)' }}
                    >
                      <td className="px-3 py-2 font-medium" style={{ color: 'var(--ink-primary)' }}>
                        {systemText(src.name)}
                      </td>
                      <td className="px-3 py-2" style={{ color: 'var(--ink-secondary)' }}>
                        {systemText(src.markets)}
                      </td>
                      <td className="px-3 py-2" style={{ color: 'var(--ink-secondary)' }}>
                        {systemText(src.updateCadence)}
                      </td>
                      <td className="px-3 py-2 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                        {systemText(src.attribution)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </section>
          </div>
          ) : null}

          {/* Group 6: Standalone About & Software Updates */}
          {showUpdates || isServerRender ? (
          <div
            data-testid="settings-group-updates"
            hidden={!showUpdates}
            className={showUpdates ? 'order-8 flex flex-col gap-4' : 'hidden'}
          >
      {/* Standalone About & Software Updates Page */}
      <section
        id="app-updater-section"
        data-testid="settings-app-updater-section"
        className="fv-panel overflow-hidden"
      >
        <div
          className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3"
          style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-chrome)' }}
        >
          <div className="flex flex-wrap items-center gap-2">
            <Tag size={15} strokeWidth={1.8} style={{ color: 'var(--accent)' }} />
            <h2 className="m-0 text-[13.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
              {t('update.title')}
            </h2>
            {updateDownload?.sha256Verified ? (
              <span data-testid="updater-sha256-verified-badge">
                <Badge tone="ok">
                  <ShieldCheck size={11.5} strokeWidth={1.9} />
                  <span>{t('update.sha256VerifiedBadge')}</span>
                </Badge>
              </span>
            ) : null}
          </div>
          <Badge tone="neutral">{t('update.version', { version: appVersion || '…' })}</Badge>
        </div>

        <div className="space-y-3.5 p-4">
          <div className="flex flex-col gap-2 text-[12.5px]" style={{ color: 'var(--ink-primary)' }}>
            <label className="flex cursor-pointer items-start gap-2">
              <input
                type="checkbox"
                data-testid="updater-auto-check-checkbox"
                disabled={savingUpdateSettings}
                checked={autoCheckOnStartup}
                onChange={(e) =>
                  void handleToggleAppUpdateSetting({ autoCheckOnStartup: e.target.checked })
                }
                className="mt-0.5"
              />
              <span>{t('update.autoCheckOnStartup')}</span>
            </label>

            <label className="flex cursor-pointer items-start gap-2">
              <input
                type="checkbox"
                data-testid="updater-auto-download-checkbox"
                disabled={savingUpdateSettings}
                checked={autoDownloadUpdates}
                onChange={(e) =>
                  void handleToggleAppUpdateSetting({ autoDownloadUpdates: e.target.checked })
                }
                className="mt-0.5"
              />
              <span>{t('update.autoDownloadUpdates')}</span>
            </label>
          </div>

          {effectiveUpdateCheck || updateDownload ? (
            <div
              className="space-y-2 rounded-[6px] border px-3.5 py-2.5 text-[12px]"
              style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
            >
              <div className="flex flex-wrap items-center gap-2 font-mono-num text-[11.5px]">
                {updateIsVerifiedReady ? (
                  <Badge tone="ok">
                    <ShieldCheck size={11.5} strokeWidth={1.9} />
                    <span>{t('common:updateVerifiedReady')}</span>
                  </Badge>
                ) : effectiveUpdateCheck?.status === 'update_available' ? (
                  <Badge tone="accent">
                    {t('update.release', {
                      version:
                        effectiveUpdateCheck.latestVersion ??
                        effectiveUpdateCheck.releaseName ??
                        ''
                    })}
                  </Badge>
                ) : effectiveUpdateCheck?.status === 'up_to_date' ? (
                  <Badge tone="ok">
                    <CheckCircle2 size={11.5} strokeWidth={1.9} />
                    <span>{t('update.latest', { version: effectiveUpdateCheck.currentVersion })}</span>
                  </Badge>
                ) : effectiveUpdateCheck?.status === 'offline_or_error' ? (
                  <Badge tone="warn">
                    {t('update.offline', {
                      message: effectiveUpdateCheck.errorMessage
                        ? systemText(effectiveUpdateCheck.errorMessage)
                        : t('update.retry')
                    })}
                  </Badge>
                ) : null}

                {updateDownload?.assetName ? (
                  <span style={{ color: 'var(--ink-secondary)' }}>{updateDownload.assetName}</span>
                ) : null}

                {effectiveUpdateCheck?.updateAvailable && effectiveUpdateCheck.releaseNotesSummary ? (
                  <span className="w-full whitespace-pre-line break-words font-sans text-[13px] leading-relaxed" style={{ color: 'var(--ink-secondary)' }}>
                    {effectiveUpdateCheck.releaseNotesSummary}
                  </span>
                ) : null}
              </div>

              {updateIsDownloading ? (
                <div className="space-y-1.5" data-testid="updater-progress-panel">
                  <div className="flex items-center justify-between text-[11.5px]">
                    <span style={{ color: 'var(--ink-secondary)' }}>
                      {t('common:updateDownloadingPct', { pct: updateProgressPct })}
                    </span>
                    <span className="font-mono tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                      {updateProgressPct}%
                    </span>
                  </div>
                  <div
                    role="progressbar"
                    aria-valuenow={updateProgressPct}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    className="h-1.5 w-full overflow-hidden rounded-full"
                    style={{ backgroundColor: 'var(--border-hairline)' }}
                  >
                    <div
                      className="h-full transition-[width] duration-150"
                      style={{
                        width: `${updateProgressPct}%`,
                        backgroundColor: 'var(--accent)'
                      }}
                    />
                  </div>
                </div>
              ) : null}

              {updateIsInstalling ? (
                <div
                  className="flex items-center gap-1.5 text-[11.5px]"
                  style={{ color: 'var(--accent)' }}
                >
                  <RefreshCw size={12} strokeWidth={1.9} className="fv-spin" />
                  <span>{t('common:updateBackingUp')}</span>
                </div>
              ) : null}

              {updateDownload?.status === 'error' && updateDownload.errorMessage ? (
                <div
                  role="alert"
                  data-testid="updater-error-notice"
                  className="rounded-[5px] border px-2.5 py-1.5 text-[11.5px]"
                  style={{
                    backgroundColor: 'var(--status-danger-soft)',
                    borderColor: 'var(--status-danger-border)',
                    color: 'var(--status-danger)'
                  }}
                >
                  {t('update.updateErrorPrefix', {
                    message: systemText(updateDownload.errorMessage)
                  })}
                </div>
              ) : null}

              {updateBackupPath ? (
                <div
                  data-testid="updater-backup-notice"
                  className="flex items-center gap-1.5 rounded-[5px] border px-2.5 py-1.5 text-[11.5px]"
                  style={{
                    backgroundColor: 'var(--status-ok-soft)',
                    borderColor: 'var(--status-ok-border)',
                    color: 'var(--status-ok)'
                  }}
                >
                  <CheckCircle2 size={12.5} strokeWidth={1.85} className="shrink-0" />
                  <MaskedValue
                    value={t('update.backupCreatedBeforeUpgrade', { path: updateBackupPath })}
                  />
                </div>
              ) : null}
            </div>
          ) : null}

          <div className="flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              data-testid="updater-view-release-btn"
              disabled={openingReleaseUrl}
              onClick={() =>
                void handleOpenUpdateReleaseUrl(
                  effectiveUpdateCheck && isAllowedGithubReleaseUrl(effectiveUpdateCheck.releaseUrl)
                    ? effectiveUpdateCheck.releaseUrl
                    : GITHUB_RELEASE_URL_PREFIX
                )
              }
              className="fv-btn"
            >
              <ExternalLink size={13} strokeWidth={1.8} />
              <span>{openingReleaseUrl ? t('update.opening') : t('update.open')}</span>
            </button>

            <button
              type="button"
              data-testid="updater-check-btn"
              disabled={checkingGithubUpdate || updateIsDownloading || updateIsInstalling}
              onClick={() => void handleCheckForUpdates()}
              className="fv-btn"
            >
              <RefreshCw
                size={13}
                strokeWidth={1.85}
                className={checkingGithubUpdate ? 'fv-spin' : ''}
              />
              <span>{checkingGithubUpdate ? t('update.checking') : t('update.check')}</span>
            </button>

            {effectiveUpdateCheck?.packageUnavailable ? (
              <span className="text-[12px]">{t('update.noPackage')}</span>
            ) : updateAvailable && !updateIsVerifiedReady ? (
              <button
                type="button"
                data-testid="updater-download-btn"
                disabled={updateIsDownloading || updateIsInstalling}
                onClick={() => void handleDownloadUpdate()}
                className="fv-btn fv-btn-primary"
              >
                <Download size={13} strokeWidth={1.85} />
                <span>
                  {updateIsDownloading
                    ? t('common:updateDownloadingPct', { pct: updateProgressPct })
                    : t('update.downloadUpdateBtn')}
                </span>
              </button>
            ) : null}

            {updateIsVerifiedReady ? (
              updateDownload?.isPortableRuntime ? (
                <button
                  type="button"
                  data-testid="updater-portable-guide-btn"
                  disabled={updateIsInstalling}
                  onClick={() => void handleInstallUpdate(false)}
                  className="fv-btn fv-btn-primary"
                >
                  <FolderOpen size={13} strokeWidth={1.85} />
                  <span>{t('update.portableGuideBtn')}</span>
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    data-testid="updater-install-wizard-btn"
                    disabled={updateIsInstalling}
                    onClick={() => void handleInstallUpdate(false)}
                    className="fv-btn"
                  >
                    <Download size={13} strokeWidth={1.85} />
                    <span>{t('update.installWizardBtn')}</span>
                  </button>

                </>
              )
            ) : null}
          </div>
        </div>
      </section>
          </div>
          ) : null}

          {/* Group 5: Local AI Assistant */}
          {showAgent || isServerRender ? (
          <div
            data-testid="settings-group-agent"
            hidden={!showAgent}
            className={showAgent ? 'order-5 flex flex-col gap-4' : 'hidden'}
          >
      <AgentFeatureSettingsSection />
      {uiExperienceMode === 'pro' ? (
        <div data-testid="developer-mcp-pro-panel" className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-[11.5px] font-semibold" style={{ color: 'var(--ink-muted)' }}>
            <span>{t('v1:settings.mcpProHeading')}</span>
            {mcpStatus?.enabled ? (
              <Badge
                tone={mcpStatus.accessMode === 'full_control' ? 'warn' : 'ok'}
                data-testid="developer-mcp-access-mode-badge"
              >
                {mcpStatus.accessMode === 'full_control'
                  ? t('v1:settings.mcpProModeWriteEnabled')
                  : t('v1:settings.mcpProModeReadOnly')}
              </Badge>
            ) : null}
          </div>
          <V5SettingsSections sections={['mcp']} />
        </div>
      ) : (
        <section
          data-testid="developer-mcp-folded-card"
          className="fv-panel flex flex-col gap-2.5 px-4 py-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="flex flex-wrap items-center gap-2 text-[13px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                <span>{t('v1:settings.mcpFoldedTitle')}</span>
                {mcpStatus?.enabled ? (
                  <Badge tone={mcpStatus.accessMode === 'full_control' ? 'warn' : 'neutral'}>
                    {mcpStatus.accessMode === 'full_control'
                      ? t('v1:settings.mcpProModeWriteEnabled')
                      : t('v1:settings.mcpProModeReadOnly')}
                  </Badge>
                ) : null}
              </div>
              <div className="mt-0.5 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                {t('v1:settings.mcpFoldedDesc')}
              </div>
            </div>
            <button
              type="button"
              data-testid="enable-pro-from-mcp-btn"
              onClick={() => setUiExperienceMode('pro')}
              className="fv-btn !h-7 !text-[12px]"
            >
              {t('v1:settings.enableProMode')}
            </button>
          </div>
          {mcpStatus?.enabled && mcpStatus.accessMode === 'full_control' ? (
            <div
              role="alert"
              data-testid="developer-mcp-folded-write-warning"
              className="rounded-[6px] border px-3 py-2 text-[11.5px] font-medium"
              style={{
                backgroundColor: 'var(--status-warn-soft, var(--bg-subtle))',
                borderColor: 'var(--status-warn-border, var(--border-strong))',
                color: 'var(--status-warn)'
              }}
            >
              {t('v1:settings.mcpFoldedWriteWarning')}
            </div>
          ) : null}
        </section>
      )}
      <V5SettingsSections
        sections={['ocr']}
        initialOcrOpen={ocrRequestedOpen || isServerRender}
      />
          </div>
          ) : null}

          {/* Backup Health Sandbox Drill (strictly in Data group) */}
          {showV7Wrapper || isServerRender ? (
          <div hidden={!showV7Wrapper} className={v7WrapperClassName}>
            <V7SettingsSections />
          </div>
          ) : null}

          {/* Group 7: Searchable 6-Chapter Built-In User Manual */}
          {showManual || isServerRender ? (
          <div
            data-testid="settings-group-manual"
            hidden={!showManual}
            className={showManual ? 'order-8 flex flex-col gap-4' : 'hidden'}
          >
            <UserManualSection />
          </div>
          ) : null}
        </div>
      </div>

      {/* Round 7: Clear All Ledger History 2-Step Modal */}
      <ClearAllLedgerModal
        open={clearLedgerOpen}
        onClose={() => setClearLedgerOpen(false)}
      />

      {/* Round 7: 2-Step Confirmation Modal for Deleting Portfolio Groups or Import Rules */}
      <Dialog
        open={Boolean(pendingDeleteConfirm)}
        onClose={() => {
          if (!executingDelete) {
            setPendingDeleteConfirm(null)
            setPendingDeleteStep(1)
          }
        }}
        title={
          pendingDeleteConfirm?.kind === 'group'
            ? t('v1:r7.confirm.deleteGroupTitle', {
                name: ledgerText(pendingDeleteConfirm.group.name)
              })
            : pendingDeleteConfirm?.kind === 'rule'
              ? t('v1:r7.confirm.deleteRuleTitle', {
                  name: ledgerText(pendingDeleteConfirm.rule.name)
                })
              : ''
        }
        description={t('v1:r7.confirm.destructiveTwoStepDesc')}
        widthClass="max-w-[440px]"
        footer={
          <>
            <button
              type="button"
              disabled={executingDelete}
              onClick={() => {
                if (pendingDeleteStep === 2) setPendingDeleteStep(1)
                else setPendingDeleteConfirm(null)
              }}
              className="fv-btn"
            >
              {pendingDeleteStep === 2 ? t('v1:r7.confirm.backBtn') : t('cancel')}
            </button>
            {pendingDeleteStep === 1 ? (
              <button
                type="button"
                data-testid="settings-delete-next-step-btn"
                onClick={() => setPendingDeleteStep(2)}
                className="fv-btn fv-btn-primary"
                style={{
                  backgroundColor: 'var(--status-danger)',
                  borderColor: 'var(--status-danger)',
                  color: '#ffffff'
                }}
              >
                {t('v1:r7.confirm.continueStep2')}
              </button>
            ) : (
              <button
                type="button"
                data-testid="settings-delete-confirm-btn"
                disabled={executingDelete}
                onClick={async () => {
                  if (!pendingDeleteConfirm || executingDelete) return
                  setExecutingDelete(true)
                  try {
                    if (pendingDeleteConfirm.kind === 'group') {
                      await handleDeleteGroup(pendingDeleteConfirm.group)
                    } else {
                      await handleDeleteRule(pendingDeleteConfirm.rule)
                    }
                    setPendingDeleteConfirm(null)
                    setPendingDeleteStep(1)
                  } finally {
                    setExecutingDelete(false)
                  }
                }}
                className="fv-btn fv-btn-primary"
                style={{
                  backgroundColor: 'var(--status-danger)',
                  borderColor: 'var(--status-danger)',
                  color: '#ffffff'
                }}
              >
                <Trash2 size={12.5} />
                <span>{t('v1:r7.confirm.confirmDeleteNowBtn')}</span>
              </button>
            )}
          </>
        }
      >
        <div data-testid="settings-delete-confirm-dialog" className="flex items-start gap-2 rounded-[8px] border p-3 text-[12px]"
          style={{
            backgroundColor: 'var(--status-danger-soft)',
            borderColor: 'var(--status-danger-border)',
            color: 'var(--ink-primary)'
          }}
        >
          <AlertTriangle size={14} className="mt-0.5 shrink-0" style={{ color: 'var(--status-danger)' }} />
          <span>
            {pendingDeleteStep === 1
              ? t('v1:r7.confirm.deleteStep1Notice')
              : t('v1:r7.confirm.deleteStep2Notice')}
          </span>
        </div>
      </Dialog>

      {/* Exported Markdown Report Preview Dialog (state purged automatically on lock via useAppStore) */}
      <Dialog
        open={reportPreviewOpen && Boolean(exportPreviewMarkdown)}
        onClose={() => {
          setReportPreviewOpen(false)
          setExportPreviewMarkdown(null)
        }}
        title={t('report.preview')}
        description={lastReportBlurred ? t('report.hidden') : t('report.full')}
        widthClass="max-w-[700px]"
        footer={
          <button
            type="button"
            onClick={() => {
              setReportPreviewOpen(false)
              setExportPreviewMarkdown(null)
            }}
            className="fv-btn fv-btn-primary"
          >
            {t('report.close')}
          </button>
        }
      >
        {security.privacyBlur && !lastReportBlurred ? (
          <div
            className="flex flex-col items-center justify-center gap-2 rounded-[6px] border px-6 py-10 text-center text-[12.5px]"
            style={{
              backgroundColor: 'var(--bg-subtle)',
              borderColor: 'var(--border-hairline)',
              color: 'var(--ink-secondary)'
            }}
          >
            <EyeOff size={20} strokeWidth={1.75} style={{ color: 'var(--accent)' }} />
            <div className="font-medium" style={{ color: 'var(--ink-primary)' }}>
              {t('report.private')}
            </div>
            <div>{t('report.unmask')}</div>
          </div>
        ) : (
          <pre
            className="m-0 max-h-[56vh] overflow-auto rounded-[6px] border p-3.5 text-[12px] leading-[1.6] whitespace-pre-wrap font-mono-num"
            style={{
              backgroundColor: 'var(--bg-subtle)',
              borderColor: 'var(--border-hairline)',
              color: 'var(--ink-primary)'
            }}
          >
            {exportPreviewMarkdown}
          </pre>
        )}
      </Dialog>
    </div>
  )
}
