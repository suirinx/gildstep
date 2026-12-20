import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Activity,
  AlertTriangle,
  ArrowRightLeft,
  ArrowUpRight,
  Building2,
  Check,
  CheckCircle2,
  Copy,
  FileSpreadsheet,
  FolderOpen,
  KeyRound,
  Link2,
  PlugZap,
  Radio,
  RefreshCw,
  ShieldCheck,
  Square,
  Upload,
  X
} from 'lucide-react'
import {
  BROKER_SYNC_PROVIDER_IDS,
  DEFAULT_IBKR_GATEWAY_BASE_URL,
  type BrokerOptionStrategyHint,
  type BrokerReconciliationCashDiff,
  type BrokerReconciliationPositionDiff,
  type BrokerSyncConnectionStatus,
  type BrokerSyncProviderId,
  type IbkrGatewayAuthState,
  type IbkrGatewayTestResult,
  type IbkrGatewayTickleResult,
  type SchwabOAuthListenerMode
} from '@shared/types/domain'
import { formatDate, formatQuantity, normalizeLocale, type AppLocale } from '@shared/i18n/runtime'
import { formatMoney, useLedgerText, useSystemText } from '../../i18n'
import { ipcErrorText } from '../../i18n/ipcErrorText'
import { useAppStore } from '../../stores/useAppStore'
import { getGildstepSyncApi } from './syncUiTypes'
import { Badge, type BadgeTone } from '../common/Badge'
import { DEFAULT_MASKED_PLACEHOLDER, MaskedValue } from '../common/MaskedValue'

type BrokerPreviewWithAliasMeta = {
  newAliasCount?: number
  conflictTransactionsCount?: number
}

type BrokerTxItemWithConflictMeta = {
  duplicate: boolean
  selectedByDefault: boolean
  skipReason: string | null
  conflict?: boolean
  reconcileRequired?: boolean
  status?: string
}

export function isBrokerPreviewTxConflict(item: BrokerTxItemWithConflictMeta): boolean {
  if (item.conflict || item.reconcileRequired) return true
  const status = typeof item.status === 'string' ? item.status.toLowerCase() : ''
  return status === 'conflict' || status === 'reconcile_required'
}

export function getBrokerPreviewNewAliasCount(
  preview: BrokerPreviewWithAliasMeta | null | undefined
): number {
  const raw = Number(preview?.newAliasCount ?? 0)
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 0
}

export function canCommitBrokerSyncPreview(params: {
  hasPreview: boolean
  blocked?: boolean
  committing: boolean
  selectedTxCount: number
  applyCashCalibration: boolean
  hasCashMismatch: boolean
  newAliasCount: number
}): boolean {
  return (
    params.hasPreview &&
    !params.blocked &&
    !params.committing &&
    (params.selectedTxCount > 0 ||
      (params.applyCashCalibration && params.hasCashMismatch) ||
      params.newAliasCount > 0)
  )
}

export function buildBrokerSyncCommitInput(params: {
  previewToken: string
  selectedTxIndices: Iterable<number>
  applyCashCalibration: boolean
}): {
  previewToken: string
  selectedTxIndices: number[]
  applyCashCalibration: boolean
} {
  return {
    previewToken: params.previewToken,
    selectedTxIndices: Array.from(params.selectedTxIndices).sort((a, b) => a - b),
    applyCashCalibration: params.applyCashCalibration
  }
}

export interface BrokerSyncSectionProps {
  /** Optional initial active broker provider tab (useful in SSR tests) */
  initialProvider?: BrokerSyncProviderId
  /** Optional initial generated Schwab OAuth2 URL (useful in SSR tests) */
  initialSchwabAuthUrl?: string | null
}

function formatSignedQuantity(locale: AppLocale, scaled: number): string {
  const formatted = formatQuantity(locale, scaled)
  return scaled > 0 ? `+${formatted}` : formatted
}

function positionDiffTone(status: BrokerReconciliationPositionDiff['status']): BadgeTone {
  switch (status) {
    case 'matched':
      return 'ok'
    case 'qty_mismatch':
      return 'warn'
    case 'missing_locally':
      return 'danger'
    case 'extra_locally':
      return 'accent'
  }
}

function cashDiffTone(status: BrokerReconciliationCashDiff['status']): BadgeTone {
  return status === 'matched' ? 'ok' : 'warn'
}

function optionStrategyTone(strategy: BrokerOptionStrategyHint): BadgeTone {
  switch (strategy) {
    case 'covered_call':
    case 'long_call':
      return 'ok'
    case 'cash_secured_put':
      return 'accent'
    case 'short_call':
      return 'danger'
    case 'long_put':
    case 'short_put':
    default:
      return 'warn'
  }
}

function optionDteTone(dteDays: number | null | undefined): BadgeTone {
  if (dteDays === null || dteDays === undefined || !Number.isFinite(dteDays)) return 'neutral'
  if (dteDays <= 7) return 'danger'
  if (dteDays <= 21) return 'warn'
  return 'neutral'
}

function optionPnlColor(minor: number | null, privacyBlur: boolean): string {
  if (privacyBlur || minor === null || minor === 0) return 'var(--ink-muted)'
  return minor > 0 ? 'var(--pnl-up)' : 'var(--pnl-down)'
}

export function BrokerSyncSection({
  initialProvider = 'ibkr',
  initialSchwabAuthUrl = null
}: BrokerSyncSectionProps) {
  const { t, i18n } = useTranslation('settings')
  const locale = normalizeLocale(i18n.language)
  const ledgerText = useLedgerText()
  const systemText = useSystemText()

  const accounts = useAppStore((s) => s.accounts)
  const privacyBlur = useAppStore((s) => s.security.privacyBlur)
  const brokerSyncStatus = useAppStore((s) => s.brokerSyncStatus)
  const brokerSyncPreview = useAppStore((s) => s.brokerSyncPreview)
  const brokerWatcherStatus = useAppStore((s) => s.brokerWatcherStatus)
  const latestDropFolderEvent = useAppStore((s) => s.latestDropFolderEvent)
  const latestSchwabCallback = useAppStore((s) => s.latestSchwabCallback)
  const brokerSyncInitialProvider = useAppStore((s) => s.brokerSyncInitialProvider)
  const loadingBrokerSync = useAppStore((s) => s.loadingBrokerSync)
  const committingBrokerSync = useAppStore((s) => s.committingBrokerSync)
  const brokerLiveConfig = useAppStore((s) => s.brokerLiveConfig)
  const loadingBrokerLiveConfig = useAppStore((s) => s.loadingBrokerLiveConfig)

  const loadBrokerSyncStatus = useAppStore((s) => s.loadBrokerSyncStatus)
  const loadBrokerWatcherStatus = useAppStore((s) => s.loadBrokerWatcherStatus)
  const getBrokerLiveConfig = useAppStore((s) => s.getBrokerLiveConfig)
  const updateIbkrGatewayConfig = useAppStore((s) => s.updateIbkrGatewayConfig)
  const testIbkrGatewayConnection = useAppStore((s) => s.testIbkrGatewayConnection)
  const tickleIbkrGateway = useAppStore((s) => s.tickleIbkrGateway)
  const navigateToViewTab = useAppStore((s) => s.navigateToViewTab)
  const startSchwabListener = useAppStore((s) => s.startSchwabListener)
  const stopSchwabListener = useAppStore((s) => s.stopSchwabListener)
  const setFirstradeWatcher = useAppStore((s) => s.setFirstradeWatcher)
  const dismissDropFolderEvent = useAppStore((s) => s.dismissDropFolderEvent)
  const consumeBrokerSyncInitialProvider = useAppStore((s) => s.consumeBrokerSyncInitialProvider)
  const updateBrokerSyncConfig = useAppStore((s) => s.updateBrokerSyncConfig)
  const pickBrokerDropFolder = useAppStore((s) => s.pickBrokerDropFolder)
  const fetchBrokerSyncPreview = useAppStore((s) => s.fetchBrokerSyncPreview)
  const commitBrokerSyncPreview = useAppStore((s) => s.commitBrokerSyncPreview)
  const clearBrokerSyncPreview = useAppStore((s) => s.clearBrokerSyncPreview)
  const buildSchwabAuthUrl = useAppStore((s) => s.buildSchwabAuthUrl)
  const pushToast = useAppStore((s) => s.pushToast)

  const [activeProvider, setActiveProvider] = useState<BrokerSyncProviderId>(initialProvider)

  // Non-secret editable drafts (null means fall back cleanly to persisted status, including during SSR)
  const [targetAccountDraft, setTargetAccountDraft] = useState<string | null>(null)
  const [ibkrQueryIdDraft, setIbkrQueryIdDraft] = useState<string | null>(null)
  const [schwabAccountHashDraft, setSchwabAccountHashDraft] = useState<string | null>(null)
  const [firstradeFolderDraft, setFirstradeFolderDraft] = useState<string | null>(null)

  // Write-only secret drafts (never prefilled from persisted status)
  const [ibkrTokenDraft, setIbkrTokenDraft] = useState('')
  const [schwabClientIdDraft, setSchwabClientIdDraft] = useState('')
  const [schwabClientSecretDraft, setSchwabClientSecretDraft] = useState('')
  const [schwabRefreshTokenDraft, setSchwabRefreshTokenDraft] = useState('')

  // Schwab OAuth2 helper state
  const [schwabAuthUrl, setSchwabAuthUrl] = useState<string | null>(initialSchwabAuthUrl)
  const [schwabCallbackUrlDraft, setSchwabCallbackUrlDraft] = useState<string | null>(null)
  const [buildingSchwabAuth, setBuildingSchwabAuth] = useState(false)
  const [togglingSchwabListener, setTogglingSchwabListener] = useState(false)
  const [togglingFirstradeWatcher, setTogglingFirstradeWatcher] = useState(false)
  const [copiedSchwabUrl, setCopiedSchwabUrl] = useState(false)
  const lastSchwabCapturedAtRef = useRef<string | null>(latestSchwabCallback?.capturedAt ?? null)

  // Action busy flags
  const [savingConfig, setSavingConfig] = useState(false)
  const [clearingSecrets, setClearingSecrets] = useState(false)
  const [pickingFolder, setPickingFolder] = useState(false)

  // IBKR Dual-Channel Client Portal Gateway (127.0.0.1) draft & test state
  const [ibkrGatewayEnabledDraft, setIbkrGatewayEnabledDraft] = useState<boolean | null>(null)
  const [ibkrGatewayUrlDraft, setIbkrGatewayUrlDraft] = useState<string | null>(null)
  const [ibkrGatewayTlsDraft, setIbkrGatewayTlsDraft] = useState<boolean | null>(null)
  const [ibkrGatewayAccountDraft, setIbkrGatewayAccountDraft] = useState<string | null>(null)
  const [savingIbkrGateway, setSavingIbkrGateway] = useState(false)
  const [testingIbkrGateway, setTestingIbkrGateway] = useState(false)
  const [ticklingIbkrGateway, setTicklingIbkrGateway] = useState(false)
  const [lastGatewayTest, setLastGatewayTest] = useState<IbkrGatewayTestResult | null>(null)
  const [lastGatewayTickle, setLastGatewayTickle] = useState<IbkrGatewayTickleResult | null>(null)

  // Broker Live Trading (Beta) Opt-In Gate state (default OFF)
  const [betaConfirmOpen, setBetaConfirmOpen] = useState(false)
  const [togglingLiveBeta, setTogglingLiveBeta] = useState(false)
  const liveTradingBetaEnabled = brokerLiveConfig?.liveTradingBetaEnabled === true

  const handleSetLiveTradingBeta = async (nextEnabled: boolean) => {
    if (togglingLiveBeta) return
    const marketBridge = window.gildstepMarket
    if (typeof marketBridge?.setBrokerReadOnlyLock !== 'function') return
    setTogglingLiveBeta(true)
    try {
      const res = (await marketBridge.setBrokerReadOnlyLock({
        readOnlyLock: true,
        liveTradingBetaEnabled: nextEnabled
      })) as { ok?: boolean } | null | undefined
      if (res && res.ok) {
        setBetaConfirmOpen(false)
        await getBrokerLiveConfig()
        pushToast({
          tone: nextEnabled ? 'warn' : 'ok',
          title: nextEnabled
            ? t('v1:lab11.brokerBeta.enabledToast')
            : t('v1:lab11.brokerBeta.disabledToast')
        })
      }
    } finally {
      setTogglingLiveBeta(false)
    }
  }

  // Preview selection & cash calibration state (bound to previewToken so new previews auto-initialize cleanly)
  const [selectionOverrides, setSelectionOverrides] = useState<{
    previewToken: string
    selected: Set<number>
  } | null>(null)
  const [applyCashCalibration, setApplyCashCalibration] = useState(false)

  useEffect(() => {
    void loadBrokerSyncStatus()
    void loadBrokerWatcherStatus()
    void getBrokerLiveConfig()
  }, [getBrokerLiveConfig, loadBrokerSyncStatus, loadBrokerWatcherStatus, i18n.language])

  useEffect(() => {
    if (!brokerSyncInitialProvider) return
    setActiveProvider(brokerSyncInitialProvider)
    consumeBrokerSyncInitialProvider()
  }, [brokerSyncInitialProvider, consumeBrokerSyncInitialProvider])

  // Auto-fill Schwab callback URL whenever a fresh loopback capture arrives
  useEffect(() => {
    if (!latestSchwabCallback) return
    if (latestSchwabCallback.capturedAt !== lastSchwabCapturedAtRef.current) {
      lastSchwabCapturedAtRef.current = latestSchwabCallback.capturedAt
      setSchwabCallbackUrlDraft(null)
    }
  }, [latestSchwabCallback])

  const activeAccounts = useMemo(
    () => accounts.filter((account) => !account.archived),
    [accounts]
  )

  const providerStatusMap = useMemo(() => {
    const map = new Map<BrokerSyncProviderId, BrokerSyncConnectionStatus>()
    for (const conn of brokerSyncStatus?.providers ?? []) {
      map.set(conn.provider, conn)
    }
    return map
  }, [brokerSyncStatus])

  const activeConn = providerStatusMap.get(activeProvider) ?? null
  const safeStorageAvailable = brokerSyncStatus?.safeStorageAvailable ?? true

  const effectiveTargetAccountId = targetAccountDraft ?? activeConn?.targetAccountId ?? ''
  const effectiveIbkrQueryId = ibkrQueryIdDraft ?? activeConn?.ibkrQueryId ?? ''
  const effectiveSchwabAccountHash = schwabAccountHashDraft ?? activeConn?.schwabAccountHash ?? ''
  const effectiveFirstradeFolder =
    firstradeFolderDraft ?? activeConn?.firstradeDropFolderPath ?? ''
  const effectiveSchwabCallbackUrl =
    schwabCallbackUrlDraft ?? latestSchwabCallback?.callbackUrl ?? ''

  const ibkrGateway = brokerLiveConfig?.ibkrGateway ?? null
  const effectiveIbkrGatewayEnabled = ibkrGatewayEnabledDraft ?? ibkrGateway?.enabled ?? false
  const effectiveIbkrGatewayUrl =
    ibkrGatewayUrlDraft ?? ibkrGateway?.baseUrl ?? DEFAULT_IBKR_GATEWAY_BASE_URL
  const effectiveIbkrGatewayTls =
    ibkrGatewayTlsDraft ?? ibkrGateway?.allowSelfSignedLoopbackTls ?? true
  const effectiveIbkrGatewayAccount =
    ibkrGatewayAccountDraft ?? ibkrGateway?.defaultAccountId ?? ''

  const ibkrGatewayStateTone = (state: IbkrGatewayAuthState | undefined): BadgeTone => {
    switch (state) {
      case 'authenticated':
        return 'ok'
      case 'unauthenticated':
        return 'warn'
      case 'error':
        return 'danger'
      case 'disconnected':
      default:
        return 'neutral'
    }
  }

  const ibkrGatewayStateLabel = (state: IbkrGatewayAuthState | undefined): string => {
    switch (state) {
      case 'authenticated':
        return t('brokerSync.ibkrGatewayAuthenticated', { defaultValue: 'Authenticated' })
      case 'unauthenticated':
        return t('brokerSync.ibkrGatewayUnauthenticated', { defaultValue: 'Login Required' })
      case 'error':
        return t('brokerSync.ibkrGatewayError', { defaultValue: 'Error' })
      case 'disconnected':
      default:
        return t('brokerSync.ibkrGatewayDisconnected', { defaultValue: 'Disconnected' })
    }
  }

  const handleSaveIbkrGatewayConfig = async () => {
    if (savingIbkrGateway) return
    setSavingIbkrGateway(true)
    try {
      const res = await updateIbkrGatewayConfig({
        enabled: effectiveIbkrGatewayEnabled,
        baseUrl: effectiveIbkrGatewayUrl.trim() || DEFAULT_IBKR_GATEWAY_BASE_URL,
        allowSelfSignedLoopbackTls: effectiveIbkrGatewayTls,
        defaultAccountId: effectiveIbkrGatewayAccount.trim() || null
      })
      if (!res) return
      if (!res.ok) {
        if (res.error !== 'LOCKED') {
          pushToast({
            tone: 'danger',
            title: t('saveFailed'),
            description: formatErrorDesc(res)
          })
        }
        return
      }
      setIbkrGatewayEnabledDraft(null)
      setIbkrGatewayUrlDraft(null)
      setIbkrGatewayTlsDraft(null)
      setIbkrGatewayAccountDraft(null)
      pushToast({
        tone: 'ok',
        title: t('brokerSync.ibkrGatewaySaved', {
          defaultValue: 'IBKR Client Portal Gateway configuration saved.'
        })
      })
    } finally {
      setSavingIbkrGateway(false)
    }
  }

  const handleTestIbkrGateway = async () => {
    if (testingIbkrGateway) return
    setTestingIbkrGateway(true)
    try {
      const res = await testIbkrGatewayConnection({
        baseUrl: effectiveIbkrGatewayUrl.trim() || DEFAULT_IBKR_GATEWAY_BASE_URL
      })
      if (!res) return
      if (!res.ok) {
        if (res.error !== 'LOCKED') {
          pushToast({
            tone: 'danger',
            title: t('brokerSync.ibkrGatewayTestFailed', {
              defaultValue: 'IBKR Gateway test failed'
            }),
            description: formatErrorDesc(res)
          })
        }
        return
      }
      setLastGatewayTest(res.data)
      pushToast({
        tone: res.data.authenticated ? 'ok' : res.data.reachable ? 'warn' : 'danger',
        title: res.data.authenticated
          ? t('brokerSync.ibkrGatewayTestAuthOk', {
              defaultValue: 'IBKR Client Portal authenticated ({{latency}} ms)',
              latency: res.data.latencyMs
            })
          : res.data.reachable
            ? t('brokerSync.ibkrGatewayTestReachable', {
                defaultValue: 'Gateway reachable — sign in via browser first'
              })
            : t('brokerSync.ibkrGatewayTestUnreachable', {
                defaultValue: 'IBKR Client Portal Gateway unreachable on loopback'
              })
      })
    } finally {
      setTestingIbkrGateway(false)
    }
  }

  const handleTickleIbkrGateway = async () => {
    if (ticklingIbkrGateway) return
    setTicklingIbkrGateway(true)
    try {
      const res = await tickleIbkrGateway()
      if (!res) return
      if (!res.ok) {
        if (res.error !== 'LOCKED') {
          pushToast({
            tone: 'danger',
            title: t('brokerSync.ibkrGatewayTickleFailed', {
              defaultValue: 'IBKR Gateway tickle failed'
            }),
            description: formatErrorDesc(res)
          })
        }
        return
      }
      setLastGatewayTickle(res.data)
      pushToast({
        tone: res.data.ok && res.data.authenticated ? 'ok' : 'warn',
        title:
          res.data.ok && res.data.authenticated
            ? t('brokerSync.ibkrGatewayTickleOk', {
                defaultValue: 'IBKR Gateway session kept alive'
              })
            : t('brokerSync.ibkrGatewayTickleWarn', {
                defaultValue: 'Tickle returned unauthenticated session'
              })
      })
    } finally {
      setTicklingIbkrGateway(false)
    }
  }

  const schwabListener = brokerWatcherStatus?.schwabListener ?? null
  const firstradeWatcher = brokerWatcherStatus?.firstradeWatcher ?? null
  const isSchwabListening = Boolean(schwabListener?.listening || schwabListener?.active)
  const isFirstradeWatching = Boolean(firstradeWatcher?.watching)
  const detectedFirstradeFileName =
    latestDropFolderEvent?.fileName ?? firstradeWatcher?.lastDetectedFileName ?? null

  const schwabListenerModeLabel = (mode: SchwabOAuthListenerMode | null): string => {
    switch (mode) {
      case 'http_loopback':
        return t('brokerSync.schwabListenerModeHttp')
      case 'https_loopback_self_signed':
        return t('brokerSync.schwabListenerModeHttps')
      case 'manual_https_paste_fallback':
        return t('brokerSync.schwabListenerModeManual')
      default:
        return '--'
    }
  }

  const selectedTxIndices = useMemo(() => {
    if (!brokerSyncPreview) return new Set<number>()
    if (selectionOverrides && selectionOverrides.previewToken === brokerSyncPreview.previewToken) {
      return selectionOverrides.selected
    }
    return new Set(
      brokerSyncPreview.transactions
        .filter(
          (item) =>
            !item.duplicate &&
            !isBrokerPreviewTxConflict(item as BrokerTxItemWithConflictMeta) &&
            item.selectedByDefault
        )
        .map((item) => item.index)
    )
  }, [brokerSyncPreview, selectionOverrides])

  const selectableTxIndices = useMemo(
    () =>
      (brokerSyncPreview?.transactions ?? [])
        .filter(
          (item) =>
            !item.duplicate && !isBrokerPreviewTxConflict(item as BrokerTxItemWithConflictMeta)
        )
        .map((item) => item.index),
    [brokerSyncPreview]
  )

  const newAliasCount = getBrokerPreviewNewAliasCount(
    brokerSyncPreview as BrokerPreviewWithAliasMeta | null
  )

  const conflictTransactionsCount = useMemo(() => {
    if (!brokerSyncPreview) return 0
    const explicit = Number(
      (brokerSyncPreview as BrokerPreviewWithAliasMeta).conflictTransactionsCount ?? 0
    )
    const rows = brokerSyncPreview.transactions.filter((item) =>
      isBrokerPreviewTxConflict(item as BrokerTxItemWithConflictMeta)
    ).length
    return Math.max(Number.isFinite(explicit) ? explicit : 0, rows)
  }, [brokerSyncPreview])

  const activeModal = useAppStore((s) => s.activeModal)
  const snapshotRevision = useAppStore((s) => s.snapshotRevision)
  const [accountLocked, setAccountLocked] = useState(false)
  useEffect(() => {
    const api = getGildstepSyncApi()
    if (!api || !brokerSyncPreview) return
    let current = true
    void api.listConflicts().then((result) => {
      if (!current || !result.ok || !result.data) return
      setAccountLocked(result.data.some((c) =>
        c.accountId === brokerSyncPreview.targetAccountId && c.status !== 'resolved' &&
        (c.conflictKind === 'broker_order_mismatch' || c.details.originalConflictKind === 'broker_order_mismatch')
      ))
    })
    return () => { current = false }
  }, [activeModal, brokerSyncPreview, snapshotRevision])
  const blocked = accountLocked || conflictTransactionsCount > 0

  const allSelectableChecked =
    selectableTxIndices.length > 0 &&
    selectableTxIndices.every((index) => selectedTxIndices.has(index))

  const hasCashMismatch = useMemo(
    () => (brokerSyncPreview?.cashDiffs ?? []).some((diff) => diff.status === 'mismatch'),
    [brokerSyncPreview]
  )

  const providerName = (provider: BrokerSyncProviderId): string => {
    switch (provider) {
      case 'ibkr':
        return t('brokerSync.ibkrName')
      case 'schwab':
        return t('brokerSync.schwabName')
      case 'firstrade':
        return t('brokerSync.firstradeName')
    }
  }

  const providerDesc = (provider: BrokerSyncProviderId): string => {
    switch (provider) {
      case 'ibkr':
        return t('brokerSync.ibkrDesc')
      case 'schwab':
        return t('brokerSync.schwabDesc')
      case 'firstrade':
        return t('brokerSync.firstradeDesc')
    }
  }

  const positionStatusLabel = (status: BrokerReconciliationPositionDiff['status']): string => {
    switch (status) {
      case 'matched':
        return t('brokerSync.matchedBadge')
      case 'qty_mismatch':
        return t('brokerSync.mismatchBadge')
      case 'missing_locally':
        return t('brokerSync.missingLocallyBadge')
      case 'extra_locally':
        return t('brokerSync.extraLocallyBadge')
    }
  }

  const optionStrategyLabel = (strategy: BrokerOptionStrategyHint): string => {
    switch (strategy) {
      case 'covered_call':
        return t('brokerSync.optionsStratCoveredCall')
      case 'cash_secured_put':
        return t('brokerSync.optionsStratCashSecuredPut')
      case 'long_call':
        return t('brokerSync.optionsStratLongCall')
      case 'long_put':
        return t('brokerSync.optionsStratLongPut')
      case 'short_call':
        return t('brokerSync.optionsStratShortCall')
      case 'short_put':
        return t('brokerSync.optionsStratShortPut')
    }
  }

  const formatTimestamp = (iso: string | null): string => {
    if (!iso) return '--'
    const ms = Date.parse(iso)
    if (!Number.isFinite(ms)) return iso
    return formatDate(locale, iso, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    })
  }

  const formatErrorDesc = (
    res: { ok: false; error: Parameters<typeof ipcErrorText>[0]; message: string }
  ): string => {
    if (res.error.startsWith('BROKER_')) return ipcErrorText(res.error, locale)
    if (privacyBlur) return ipcErrorText(res.error, locale)
    return res.message ? systemText(res.message) : ipcErrorText(res.error, locale)
  }

  const handleSelectProvider = (provider: BrokerSyncProviderId) => {
    if (provider === activeProvider) return
    setActiveProvider(provider)
    setTargetAccountDraft(null)
    setIbkrQueryIdDraft(null)
    setSchwabAccountHashDraft(null)
    setFirstradeFolderDraft(null)
    setIbkrTokenDraft('')
    setSchwabClientIdDraft('')
    setSchwabClientSecretDraft('')
    setSchwabRefreshTokenDraft('')
    setSchwabAuthUrl(null)
    setCopiedSchwabUrl(false)
  }

  const handleSaveConfig = async () => {
    setSavingConfig(true)
    try {
      const payload =
        activeProvider === 'ibkr'
          ? {
              provider: 'ibkr' as const,
              targetAccountId: effectiveTargetAccountId || null,
              ibkrQueryId: effectiveIbkrQueryId.trim() || null,
              ...(ibkrTokenDraft.trim() ? { ibkrFlexToken: ibkrTokenDraft.trim() } : {})
            }
          : activeProvider === 'schwab'
            ? {
                provider: 'schwab' as const,
                targetAccountId: effectiveTargetAccountId || null,
                schwabAccountHash: effectiveSchwabAccountHash.trim() || null,
                ...(schwabClientIdDraft.trim() ? { schwabClientId: schwabClientIdDraft.trim() } : {}),
                ...(schwabClientSecretDraft.trim()
                  ? { schwabClientSecret: schwabClientSecretDraft.trim() }
                  : {}),
                ...(schwabRefreshTokenDraft.trim()
                  ? { schwabRefreshToken: schwabRefreshTokenDraft.trim() }
                  : {})
              }
            : {
                provider: 'firstrade' as const,
                targetAccountId: effectiveTargetAccountId || null,
                firstradeDropFolderPath: effectiveFirstradeFolder.trim() || null
              }

      const res = await updateBrokerSyncConfig(payload)
      if (!res) return
      if (!res.ok) {
        if (res.error !== 'LOCKED') {
          pushToast({
            tone: 'danger',
            title: t('saveFailed'),
            description: formatErrorDesc(res)
          })
        }
        return
      }

      setTargetAccountDraft(null)
      setIbkrQueryIdDraft(null)
      setSchwabAccountHashDraft(null)
      setFirstradeFolderDraft(null)
      setIbkrTokenDraft('')
      setSchwabClientIdDraft('')
      setSchwabClientSecretDraft('')
      setSchwabRefreshTokenDraft('')
      pushToast({ tone: 'ok', title: t('brokerSync.configSaved') })
    } finally {
      setSavingConfig(false)
    }
  }

  const handleClearSecrets = async () => {
    setClearingSecrets(true)
    try {
      const res = await updateBrokerSyncConfig({
        provider: activeProvider,
        clearSecrets: true
      })
      if (!res) return
      if (!res.ok) {
        if (res.error !== 'LOCKED') {
          pushToast({
            tone: 'danger',
            title: t('saveFailed'),
            description: formatErrorDesc(res)
          })
        }
        return
      }
      setIbkrTokenDraft('')
      setSchwabClientIdDraft('')
      setSchwabClientSecretDraft('')
      setSchwabRefreshTokenDraft('')
      setSchwabAuthUrl(null)
      pushToast({ tone: 'ok', title: t('brokerSync.secretsCleared') })
    } finally {
      setClearingSecrets(false)
    }
  }

  const handlePickDropFolder = async () => {
    setPickingFolder(true)
    try {
      const res = await pickBrokerDropFolder()
      if (!res) return
      if (!res.ok) {
        if (res.error !== 'CANCELLED' && res.error !== 'LOCKED') {
          pushToast({
            tone: 'danger',
            title: t('folderFailed'),
            description: formatErrorDesc(res)
          })
        }
        return
      }
      if (!res.data.canceled && res.data.folderPath) {
        setFirstradeFolderDraft(res.data.folderPath)
        const saveRes = await updateBrokerSyncConfig({
          provider: 'firstrade',
          targetAccountId: effectiveTargetAccountId || null,
          firstradeDropFolderPath: res.data.folderPath
        })
        if (saveRes?.ok) {
          setFirstradeFolderDraft(null)
          pushToast({ tone: 'ok', title: t('brokerSync.configSaved') })
        }
      }
    } finally {
      setPickingFolder(false)
    }
  }

  const handleBuildSchwabAuthUrl = async () => {
    setBuildingSchwabAuth(true)
    setCopiedSchwabUrl(false)
    try {
      const res = await buildSchwabAuthUrl()
      if (!res) return
      if (!res.ok) {
        if (res.error !== 'LOCKED') {
          pushToast({
            tone: 'danger',
            title: t('saveFailed'),
            description: formatErrorDesc(res)
          })
        }
        return
      }
      setSchwabAuthUrl(res.data.authUrl)
    } finally {
      setBuildingSchwabAuth(false)
    }
  }

  const handleCopySchwabAuthUrl = async () => {
    if (!schwabAuthUrl) return
    try {
      await navigator.clipboard.writeText(schwabAuthUrl)
      setCopiedSchwabUrl(true)
      pushToast({ tone: 'ok', title: t('copied') })
    } catch {
      pushToast({ tone: 'warn', title: t('copyFailed') })
    }
  }

  const handleToggleSchwabListener = async () => {
    if (togglingSchwabListener) return
    setTogglingSchwabListener(true)
    try {
      if (isSchwabListening) {
        const res = await stopSchwabListener()
        if (!res) return
        if (!res.ok) {
          if (res.error !== 'LOCKED') {
            pushToast({
              tone: 'danger',
              title: t('saveFailed'),
              description: formatErrorDesc(res)
            })
          }
          return
        }
        pushToast({ tone: 'info', title: t('brokerSync.schwabListenerStopped') })
        return
      }
      const res = await startSchwabListener({ autoGenerateTls: true })
      if (!res) return
      if (!res.ok) {
        if (res.error !== 'LOCKED') {
          pushToast({
            tone: 'danger',
            title: t('saveFailed'),
            description: formatErrorDesc(res)
          })
        }
        return
      }
      pushToast({ tone: 'ok', title: t('brokerSync.schwabListenerStarted') })
    } finally {
      setTogglingSchwabListener(false)
    }
  }

  const handleToggleFirstradeWatcher = async (nextEnabled: boolean) => {
    if (togglingFirstradeWatcher) return
    const trimmedFolder = effectiveFirstradeFolder.trim()
    if (nextEnabled && !trimmedFolder) {
      pushToast({ tone: 'warn', title: t('brokerSync.firstradeWatcherSetFolderFirst') })
      return
    }
    setTogglingFirstradeWatcher(true)
    try {
      const res = await setFirstradeWatcher({
        enabled: nextEnabled,
        ...(trimmedFolder ? { folderPath: trimmedFolder } : {})
      })
      if (!res) return
      if (!res.ok) {
        if (res.error !== 'LOCKED') {
          pushToast({
            tone: 'danger',
            title: t('saveFailed'),
            description: formatErrorDesc(res)
          })
        }
        return
      }
      pushToast({
        tone: nextEnabled ? 'ok' : 'info',
        title: nextEnabled
          ? t('brokerSync.firstradeWatcherStarted')
          : t('brokerSync.firstradeWatcherStopped')
      })
    } finally {
      setTogglingFirstradeWatcher(false)
    }
  }

  const handleFetchPreview = async (mode: 'api' | 'file' | 'folder') => {
    if (!effectiveTargetAccountId) {
      pushToast({ tone: 'warn', title: t('brokerSync.selectAccountFirst') })
      return
    }
    const res = await fetchBrokerSyncPreview({
      provider: activeProvider,
      targetAccountId: effectiveTargetAccountId,
      ...(mode === 'file' ? { pickFile: true } : {}),
      ...(mode === 'folder' ? { scanDropFolder: true } : {})
    })
    if (!res) return
    if (!res.ok) {
      if (res.error !== 'CANCELLED' && res.error !== 'LOCKED') {
        pushToast({
          tone: 'danger',
          title: t('saveFailed'),
          description: formatErrorDesc(res)
        })
      }
      return
    }
    setSelectionOverrides(null)
    setApplyCashCalibration(false)
  }

  const handleToggleTx = (index: number) => {
    if (!brokerSyncPreview) return
    const next = new Set(selectedTxIndices)
    if (next.has(index)) {
      next.delete(index)
    } else {
      next.add(index)
    }
    setSelectionOverrides({
      previewToken: brokerSyncPreview.previewToken,
      selected: next
    })
  }

  const handleToggleAllTx = () => {
    if (!brokerSyncPreview) return
    const next = allSelectableChecked ? new Set<number>() : new Set(selectableTxIndices)
    setSelectionOverrides({
      previewToken: brokerSyncPreview.previewToken,
      selected: next
    })
  }

  const handleCommitPreview = async () => {
    if (!brokerSyncPreview || blocked) return
    const commitAliasCount = newAliasCount
    const res = await commitBrokerSyncPreview(
      buildBrokerSyncCommitInput({
        previewToken: brokerSyncPreview.previewToken,
        selectedTxIndices,
        applyCashCalibration
      })
    )
    if (!res) return
    if (!res.ok) {
      if (res.error !== 'LOCKED') {
        pushToast({
          tone: 'danger',
          title: t('saveFailed'),
          description: formatErrorDesc(res)
        })
      }
      return
    }
    setSelectionOverrides(null)
    setApplyCashCalibration(false)
    pushToast({
      tone: 'ok',
      title:
        res.data.importedTxCount === 0 && commitAliasCount > 0
          ? t('brokerSync.commitAliasSuccess', { count: commitAliasCount })
          : t('brokerSync.commitSuccess', {
              imported: res.data.importedTxCount,
              skipped: res.data.skippedCount
            })
    })
  }

  const handleDiscardPreview = () => {
    clearBrokerSyncPreview()
    setSelectionOverrides(null)
    setApplyCashCalibration(false)
  }

  const previewTargetAccount = useMemo(() => {
    if (!brokerSyncPreview) return null
    return accounts.find((account) => account.id === brokerSyncPreview.targetAccountId) ?? null
  }, [accounts, brokerSyncPreview])

  const previewTargetAccountLabel = previewTargetAccount
    ? `${ledgerText(previewTargetAccount.name)}${
        previewTargetAccount.institution ? ` (${ledgerText(previewTargetAccount.institution)})` : ''
      }`
    : brokerSyncPreview?.targetAccountId ?? '--'

  const secretPlaceholder = activeConn?.hasTokenOrSecret
    ? `${DEFAULT_MASKED_PLACEHOLDER} · ${t('sync.secure')}`
    : DEFAULT_MASKED_PLACEHOLDER

  const canCommitPreview = canCommitBrokerSyncPreview({
    hasPreview: Boolean(brokerSyncPreview),
    blocked,
    committing: committingBrokerSync,
    selectedTxCount: selectedTxIndices.size,
    applyCashCalibration,
    hasCashMismatch,
    newAliasCount
  })

  return (
    <section
      id="broker-sync-section"
      data-testid="broker-sync-section"
      className="fv-panel overflow-hidden"
      aria-labelledby="broker-sync-heading"
    >
      {/* Swiss Hairline Header */}
      <div
        className="flex flex-wrap items-start justify-between gap-3 border-b px-4 py-3"
        style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-chrome)' }}
      >
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <ArrowRightLeft size={15} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
            <h2
              id="broker-sync-heading"
              className="m-0 text-[13.5px] font-semibold"
              style={{ color: 'var(--ink-primary)' }}
            >
              {t('brokerSync.title')}
            </h2>
          </div>
          <p className="mt-0.5 mb-0 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
            {t('brokerSync.subtitle')}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="broker-open-live-hub-btn"
            onClick={() => navigateToViewTab('holdings', 'broker_live')}
            className="fv-btn fv-btn-primary !h-7 !px-2.5 !text-[11.5px]"
          >
            <Activity size={12} strokeWidth={1.85} />
            <span>
              {t('brokerSync.openLiveHubBtn', {
                defaultValue: 'Open Dual-Broker Live Hub'
              })}
            </span>
            <ArrowUpRight size={12} strokeWidth={1.85} />
          </button>

          <button
            type="button"
            data-testid="broker-sync-refresh-btn"
            disabled={loadingBrokerSync || loadingBrokerLiveConfig}
            onClick={() => {
              void loadBrokerSyncStatus()
              void loadBrokerWatcherStatus()
              void getBrokerLiveConfig()
            }}
            className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
          >
            <RefreshCw
              size={12}
              strokeWidth={1.8}
              className={loadingBrokerSync || loadingBrokerLiveConfig ? 'fv-spin' : ''}
            />
            <span>{t('sync.refresh')}</span>
          </button>
        </div>
      </div>

      <div className="space-y-4 p-4">
        {/* Explicit Zero-Password Security Notice */}
        <div
          data-testid="broker-sync-zero-password-notice"
          className="flex items-start gap-2.5 rounded-[6px] border px-3.5 py-2.5 text-[12px]"
          style={{
            backgroundColor: 'var(--status-ok-soft)',
            borderColor: 'var(--status-ok-border)',
            color: 'var(--ink-primary)'
          }}
        >
          <ShieldCheck
            size={15}
            strokeWidth={1.85}
            className="mt-0.5 shrink-0"
            style={{ color: 'var(--status-ok)' }}
          />
          <span className="leading-relaxed">{t('brokerSync.zeroPasswordNotice')}</span>
        </div>

        {/* Broker Live Trading (Beta) Explicit Opt-In Gate — Default OFF */}
        <div
          data-testid="broker-live-beta-gate-card"
          className="space-y-2.5 rounded-[6px] border px-3.5 py-3 text-[12px]"
          style={{
            backgroundColor: liveTradingBetaEnabled
              ? 'var(--status-warn-soft, var(--bg-subtle))'
              : 'var(--bg-subtle)',
            borderColor: liveTradingBetaEnabled
              ? 'var(--status-warn-border, var(--border-strong))'
              : 'var(--border-hairline)',
            color: 'var(--ink-primary)'
          }}
        >
          <div className="flex flex-wrap items-start justify-between gap-2.5">
            <div className="min-w-0 flex-1 space-y-0.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                  {t('v1:lab11.brokerBeta.toggleTitle')}
                </span>
                <Badge tone={liveTradingBetaEnabled ? 'warn' : 'neutral'}>
                  {liveTradingBetaEnabled
                    ? t('v1:lab11.brokerBeta.badgeEnabled')
                    : t('v1:lab11.brokerBeta.badgeOff')}
                </Badge>
              </div>
              <p className="m-0 text-[11.5px] leading-relaxed" style={{ color: 'var(--ink-secondary)' }}>
                {t('v1:lab11.brokerBeta.toggleDesc')}
              </p>
            </div>

            <label className="inline-flex cursor-pointer items-center gap-2 text-[12px] font-medium whitespace-nowrap">
              <input
                type="checkbox"
                data-testid="broker-live-beta-toggle"
                disabled={togglingLiveBeta}
                checked={liveTradingBetaEnabled}
                onChange={(e) => {
                  if (e.target.checked) {
                    setBetaConfirmOpen(true)
                  } else {
                    void handleSetLiveTradingBeta(false)
                  }
                }}
                className="h-4 w-4 accent-[var(--accent)]"
              />
              <span>
                {liveTradingBetaEnabled
                  ? t('v1:lab11.brokerBeta.switchOn')
                  : t('v1:lab11.brokerBeta.switchOff')}
              </span>
            </label>
          </div>

          {betaConfirmOpen && !liveTradingBetaEnabled ? (
            <div
              role="alertdialog"
              data-testid="broker-live-beta-confirm-dialog"
              className="space-y-2.5 rounded-[6px] border p-3 text-[11.5px]"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--status-warn-border, var(--border-strong))'
              }}
            >
              <div className="flex items-start gap-2">
                <AlertTriangle
                  size={15}
                  strokeWidth={1.9}
                  className="mt-0.5 shrink-0"
                  style={{ color: 'var(--status-warn)' }}
                />
                <div className="space-y-1">
                  <div className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                    {t('v1:lab11.brokerBeta.confirmTitle')}
                  </div>
                  <p className="m-0 leading-relaxed" style={{ color: 'var(--ink-secondary)' }}>
                    {t('v1:lab11.brokerBeta.confirmBody')}
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-end gap-2">
                <button
                  type="button"
                  data-testid="broker-live-beta-cancel-btn"
                  disabled={togglingLiveBeta}
                  onClick={() => setBetaConfirmOpen(false)}
                  className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
                >
                  {t('v1:lab11.brokerBeta.confirmCancelBtn')}
                </button>
                <button
                  type="button"
                  data-testid="broker-live-beta-confirm-btn"
                  disabled={togglingLiveBeta}
                  onClick={() => void handleSetLiveTradingBeta(true)}
                  className="fv-btn fv-btn-primary !h-7 !px-2.5 !text-[11.5px]"
                >
                  {t('v1:lab11.brokerBeta.confirmEnableBtn')}
                </button>
              </div>
            </div>
          ) : null}
        </div>

        {/* Fail-closed safeStorage Warning */}
        {!safeStorageAvailable ? (
          <div
            role="alert"
            data-testid="broker-sync-no-safe-storage-notice"
            className="flex items-start gap-2.5 rounded-[6px] border px-3.5 py-2.5 text-[12px]"
            style={{
              backgroundColor: 'var(--status-warn-soft)',
              borderColor: 'var(--status-warn-border)',
              color: 'var(--ink-primary)'
            }}
          >
            <AlertTriangle
              size={15}
              strokeWidth={1.85}
              className="mt-0.5 shrink-0"
              style={{ color: 'var(--status-warn)' }}
            />
            <span className="leading-relaxed">{t('brokerSync.noSafeStorageNotice')}</span>
          </div>
        ) : null}

        {/* Provider Selector Cards */}
        <div
          role="tablist"
          aria-label={t('brokerSync.title')}
          className="grid grid-cols-1 gap-2.5 md:grid-cols-3"
        >
          {BROKER_SYNC_PROVIDER_IDS.map((provider) => {
            const conn = providerStatusMap.get(provider) ?? null
            const isSelected = activeProvider === provider
            return (
              <button
                key={provider}
                type="button"
                role="tab"
                aria-selected={isSelected}
                data-testid={`broker-provider-tab-${provider}`}
                data-broker-provider={provider}
                onClick={() => handleSelectProvider(provider)}
                className="flex flex-col gap-1.5 rounded-[6px] border p-3 text-left transition-colors"
                style={{
                  borderColor: isSelected ? 'var(--accent)' : 'var(--border-hairline)',
                  backgroundColor: isSelected ? 'var(--accent-soft)' : 'var(--bg-surface)'
                }}
              >
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <div className="flex items-center gap-1.5">
                    <Building2
                      size={14}
                      strokeWidth={1.8}
                      style={{ color: isSelected ? 'var(--accent)' : 'var(--ink-secondary)' }}
                    />
                    <span
                      className="text-[12.5px] font-semibold"
                      style={{ color: 'var(--ink-primary)' }}
                    >
                      {providerName(provider)}
                    </span>
                  </div>
                  <Badge tone={conn?.configured ? 'ok' : 'neutral'}>
                    {conn?.configured
                      ? t('brokerSync.configuredBadge')
                      : t('brokerSync.notConfiguredBadge')}
                  </Badge>
                </div>

                <p
                  className="m-0 text-[11.5px] leading-snug"
                  style={{ color: 'var(--ink-secondary)' }}
                >
                  {providerDesc(provider)}
                </p>

                {conn?.lastSyncedAt || conn?.lastSyncSummary ? (
                  <div
                    className="mt-auto space-y-0.5 border-t pt-1.5 text-[11px] tabular-nums"
                    style={{ borderColor: 'var(--border-hairline)', color: 'var(--ink-muted)' }}
                  >
                    {conn.lastSyncedAt ? (
                      <div>
                        {t('brokerSync.lastSynced', {
                          time: formatTimestamp(conn.lastSyncedAt)
                        })}
                      </div>
                    ) : null}
                    {conn.lastSyncSummary ? (
                      <div className="truncate">
                        <MaskedValue value={systemText(conn.lastSyncSummary)} />
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </button>
            )
          })}
        </div>

        {/* Active Provider Configuration Panel */}
        <div
          data-testid={`broker-provider-panel-${activeProvider}`}
          className="space-y-3.5 rounded-[6px] border p-4"
          style={{
            borderColor: 'var(--border-hairline)',
            backgroundColor: 'var(--bg-subtle)'
          }}
        >
          {/* Target Ledger Account Selector */}
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <label className="flex flex-col gap-1 text-[12px]">
              <span className="font-medium" style={{ color: 'var(--ink-secondary)' }}>
                {t('brokerSync.targetAccountLabel')}
              </span>
              <select
                data-testid="broker-sync-target-account"
                disabled={privacyBlur}
                value={privacyBlur ? '' : effectiveTargetAccountId}
                onChange={(e) => setTargetAccountDraft(e.target.value)}
                className="fv-select text-[12px]"
              >
                <option value="">{t('brokerSync.selectAccountFirst')}</option>
                {activeAccounts.map((account, idx) => (
                  <option key={privacyBlur ? `masked-${idx}` : account.id} value={privacyBlur ? String(idx) : account.id}>
                    {privacyBlur
                      ? `${DEFAULT_MASKED_PLACEHOLDER} · #${idx + 1} (${account.defaultCurrency})`
                      : `${ledgerText(account.name)}${
                          account.institution ? ` (${ledgerText(account.institution)})` : ''
                        } · ${account.defaultCurrency}`}
                  </option>
                ))}
              </select>
            </label>
          </div>

          {/* Provider-Specific Fields */}
          {activeProvider === 'ibkr' ? (
            <div className="space-y-3.5">
              {/* Dual-Channel Explanation: Flex vs Client Portal */}
              <div
                data-testid="broker-ibkr-dual-channel-guide"
                className="grid grid-cols-1 gap-2 rounded-[6px] border p-3 text-[11.5px] md:grid-cols-2"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-hairline)'
                }}
              >
                <div className="space-y-0.5">
                  <div className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                    {t('brokerSync.ibkrChannelFlexTitle', {
                      defaultValue: 'Channel 1 · IBKR Flex Web Service (Read-Only)'
                    })}
                  </div>
                  <div className="leading-relaxed" style={{ color: 'var(--ink-muted)' }}>
                    {t('brokerSync.ibkrChannelFlexDesc', {
                      defaultValue:
                        'Uses Flex Token & Query ID for historical statements, dividends, and local ledger reconciliation.'
                    })}
                  </div>
                </div>
                <div className="space-y-0.5">
                  <div className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                    {t('brokerSync.ibkrChannelPortalTitle', {
                      defaultValue: 'Channel 2 · Client Portal Local Gateway (127.0.0.1)'
                    })}
                  </div>
                  <div className="leading-relaxed" style={{ color: 'var(--ink-muted)' }}>
                    {t('brokerSync.ibkrChannelPortalDesc', {
                      defaultValue:
                        'View positions, margin and options risk with your local gateway.'
                    })}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                <label className="flex flex-col gap-1 text-[12px]">
                  <span
                    className="flex items-center justify-between gap-2 font-medium"
                    style={{ color: 'var(--ink-secondary)' }}
                  >
                    <span>{t('brokerSync.ibkrTokenLabel')}</span>
                    {activeConn?.hasTokenOrSecret ? (
                      <Badge tone="ok">{t('sync.secure')}</Badge>
                    ) : null}
                  </span>
                  <input
                    type="password"
                    autoComplete="off"
                    spellCheck={false}
                    disabled={!safeStorageAvailable || privacyBlur}
                    data-testid="broker-ibkr-token-input"
                    value={privacyBlur ? '' : ibkrTokenDraft}
                    onChange={(e) => setIbkrTokenDraft(e.target.value)}
                    placeholder={secretPlaceholder}
                    className="fv-input font-mono-num text-[12px]"
                  />
                </label>

                <label className="flex flex-col gap-1 text-[12px]">
                  <span className="font-medium" style={{ color: 'var(--ink-secondary)' }}>
                    {t('brokerSync.ibkrQueryIdLabel')}
                  </span>
                  {privacyBlur ? (
                    <div
                      data-testid="broker-ibkr-query-id-masked"
                      className="fv-input flex items-center font-mono-num text-[12px]"
                    >
                      <MaskedValue value={effectiveIbkrQueryId || '--'} />
                    </div>
                  ) : (
                    <input
                      type="text"
                      autoComplete="off"
                      spellCheck={false}
                      data-testid="broker-ibkr-query-id-input"
                      value={effectiveIbkrQueryId}
                      onChange={(e) => setIbkrQueryIdDraft(e.target.value)}
                      placeholder="123456"
                      className="fv-input font-mono-num text-[12px]"
                    />
                  )}
                </label>
              </div>

              {/* Compact IBKR Client Portal Local Gateway (127.0.0.1) Config Card */}
              <div
                data-testid="broker-ibkr-gateway-config"
                className="space-y-3 rounded-[6px] border p-3.5"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-hairline)'
                }}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <PlugZap size={14} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
                    <span
                      className="text-[12.5px] font-semibold"
                      style={{ color: 'var(--ink-primary)' }}
                    >
                      {t('brokerSync.ibkrGatewayHeading', {
                        defaultValue: 'IBKR Client Portal Local Gateway (127.0.0.1)'
                      })}
                    </span>
                    <Badge tone={ibkrGatewayStateTone(ibkrGateway?.lastAuthState)}>
                      {ibkrGatewayStateLabel(ibkrGateway?.lastAuthState)}
                    </Badge>
                    <Badge tone="neutral">
                      {t('brokerSync.ibkrGatewayLoopbackBadge', { defaultValue: 'Loopback Only' })}
                    </Badge>
                  </div>

                  <button
                    type="button"
                    data-testid="broker-ibkr-open-live-hub-btn"
                    onClick={() => navigateToViewTab('holdings', 'broker_live')}
                    className="fv-btn !h-6 !px-2 !text-[11px]"
                  >
                    <Activity size={11.5} strokeWidth={1.85} />
                    <span>
                      {t('brokerSync.openLiveHubBtn', {
                        defaultValue: 'Open Dual-Broker Live Hub'
                      })}
                    </span>
                  </button>
                </div>

                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                  <label className="flex flex-col gap-1 text-[12px]">
                    <span className="font-medium" style={{ color: 'var(--ink-secondary)' }}>
                      {t('brokerSync.ibkrGatewayUrlLabel', {
                        defaultValue: 'Loopback Gateway URL & Port'
                      })}
                    </span>
                    {privacyBlur ? (
                      <div
                        data-testid="broker-ibkr-gateway-url-masked"
                        className="fv-input flex items-center font-mono-num text-[12px]"
                      >
                        <MaskedValue value={effectiveIbkrGatewayUrl} />
                      </div>
                    ) : (
                      <input
                        type="text"
                        autoComplete="off"
                        spellCheck={false}
                        data-testid="broker-ibkr-gateway-url-input"
                        value={effectiveIbkrGatewayUrl}
                        onChange={(e) => setIbkrGatewayUrlDraft(e.target.value)}
                        placeholder={DEFAULT_IBKR_GATEWAY_BASE_URL}
                        className="fv-input font-mono-num text-[12px]"
                      />
                    )}
                  </label>

                  <label className="flex flex-col gap-1 text-[12px]">
                    <span className="font-medium" style={{ color: 'var(--ink-secondary)' }}>
                      {t('brokerSync.ibkrGatewayAccountLabel', {
                        defaultValue: 'Default Live Account ID (Optional)'
                      })}
                    </span>
                    {privacyBlur ? (
                      <div
                        data-testid="broker-ibkr-gateway-account-masked"
                        className="fv-input flex items-center font-mono-num text-[12px]"
                      >
                        <MaskedValue value={effectiveIbkrGatewayAccount || '--'} />
                      </div>
                    ) : (
                      <input
                        type="text"
                        autoComplete="off"
                        spellCheck={false}
                        data-testid="broker-ibkr-gateway-account-input"
                        value={effectiveIbkrGatewayAccount}
                        onChange={(e) => setIbkrGatewayAccountDraft(e.target.value)}
                        placeholder="U1234567"
                        className="fv-input font-mono-num text-[12px]"
                      />
                    )}
                  </label>
                </div>

                <div className="flex flex-wrap items-center gap-4 text-[12px]">
                  <label className="flex cursor-pointer items-center gap-2">
                    <input
                      type="checkbox"
                      data-testid="broker-ibkr-gateway-enabled-toggle"
                      checked={effectiveIbkrGatewayEnabled}
                      onChange={(e) => setIbkrGatewayEnabledDraft(e.target.checked)}
                      className="h-3.5 w-3.5 accent-[var(--accent)]"
                    />
                    <span style={{ color: 'var(--ink-primary)' }}>
                      {t('brokerSync.ibkrGatewayEnableLabel', {
                        defaultValue: 'Enable Client Portal live channel'
                      })}
                    </span>
                  </label>

                  <label className="flex cursor-pointer items-center gap-2">
                    <input
                      type="checkbox"
                      data-testid="broker-ibkr-gateway-tls-toggle"
                      checked={effectiveIbkrGatewayTls}
                      onChange={(e) => setIbkrGatewayTlsDraft(e.target.checked)}
                      className="h-3.5 w-3.5 accent-[var(--accent)]"
                    />
                    <span style={{ color: 'var(--ink-secondary)' }}>
                      {t('brokerSync.ibkrGatewaySelfSignedLabel', {
                        defaultValue: 'Allow self-signed loopback TLS (127.0.0.1 only)'
                      })}
                    </span>
                  </label>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      data-testid="broker-ibkr-gateway-save-btn"
                      disabled={savingIbkrGateway || loadingBrokerLiveConfig}
                      onClick={() => void handleSaveIbkrGatewayConfig()}
                      className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
                    >
                      <CheckCircle2 size={12.5} strokeWidth={1.85} />
                      <span>
                        {savingIbkrGateway
                          ? t('saving')
                          : t('brokerSync.ibkrGatewaySaveBtn', {
                              defaultValue: 'Save Gateway Config'
                            })}
                      </span>
                    </button>

                    <button
                      type="button"
                      data-testid="broker-ibkr-gateway-test-btn"
                      disabled={testingIbkrGateway || loadingBrokerLiveConfig}
                      onClick={() => void handleTestIbkrGateway()}
                      className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
                    >
                      <PlugZap size={12.5} strokeWidth={1.85} />
                      <span>
                        {testingIbkrGateway
                          ? t('brokerSync.ibkrGatewayTesting', { defaultValue: 'Testing…' })
                          : t('brokerSync.ibkrGatewayTestBtn', {
                              defaultValue: 'Test Connection'
                            })}
                      </span>
                    </button>

                    <button
                      type="button"
                      data-testid="broker-ibkr-gateway-tickle-btn"
                      disabled={ticklingIbkrGateway || loadingBrokerLiveConfig}
                      onClick={() => void handleTickleIbkrGateway()}
                      className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
                    >
                      <RefreshCw
                        size={12}
                        strokeWidth={1.85}
                        className={ticklingIbkrGateway ? 'fv-spin' : ''}
                      />
                      <span>
                        {t('brokerSync.ibkrGatewayTickleBtn', {
                          defaultValue: 'Tickle Session'
                        })}
                      </span>
                    </button>
                  </div>

                  {ibkrGateway?.lastConnectedAt || ibkrGateway?.lastTickleAt ? (
                    <span
                      className="font-mono-num text-[11px]"
                      style={{ color: 'var(--ink-muted)' }}
                    >
                      {ibkrGateway.lastTickleAt
                        ? t('brokerSync.ibkrGatewayLastTickle', {
                            time: formatTimestamp(ibkrGateway.lastTickleAt),
                            defaultValue: 'Tickled {{time}}'
                          })
                        : t('brokerSync.ibkrGatewayLastConnected', {
                            time: formatTimestamp(ibkrGateway.lastConnectedAt),
                            defaultValue: 'Connected {{time}}'
                          })}
                    </span>
                  ) : null}
                </div>

                {lastGatewayTest || lastGatewayTickle || ibkrGateway?.lastError ? (
                  <div
                    data-testid="broker-ibkr-gateway-feedback"
                    className="rounded-[5px] border px-2.5 py-1.5 text-[11.5px]"
                    style={{
                      backgroundColor: 'var(--bg-subtle)',
                      borderColor: 'var(--border-hairline)',
                      color: 'var(--ink-secondary)'
                    }}
                  >
                    {lastGatewayTest ? (
                      <div className="font-mono-num">
                        <MaskedValue
                          value={`${lastGatewayTest.message} (${lastGatewayTest.latencyMs} ms)`}
                        />
                      </div>
                    ) : lastGatewayTickle ? (
                      <div className="font-mono-num">
                        <MaskedValue value={lastGatewayTickle.message} />
                      </div>
                    ) : ibkrGateway?.lastError ? (
                      <div style={{ color: 'var(--status-danger)' }}>
                        <MaskedValue value={systemText(ibkrGateway.lastError)} />
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </div>
          ) : null}

          {activeProvider === 'schwab' ? (
            <div className="space-y-3">
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                <label className="flex flex-col gap-1 text-[12px]">
                  <span
                    className="flex items-center justify-between gap-2 font-medium"
                    style={{ color: 'var(--ink-secondary)' }}
                  >
                    <span>{t('brokerSync.schwabClientIdLabel')}</span>
                    {activeConn?.hasTokenOrSecret ? (
                      <Badge tone="ok">{t('sync.secure')}</Badge>
                    ) : null}
                  </span>
                  <input
                    type="password"
                    autoComplete="off"
                    spellCheck={false}
                    disabled={!safeStorageAvailable || privacyBlur}
                    data-testid="broker-schwab-client-id-input"
                    value={privacyBlur ? '' : schwabClientIdDraft}
                    onChange={(e) => setSchwabClientIdDraft(e.target.value)}
                    placeholder={secretPlaceholder}
                    className="fv-input font-mono-num text-[12px]"
                  />
                </label>

                <label className="flex flex-col gap-1 text-[12px]">
                  <span className="font-medium" style={{ color: 'var(--ink-secondary)' }}>
                    {t('brokerSync.schwabClientSecretLabel')}
                  </span>
                  <input
                    type="password"
                    autoComplete="off"
                    spellCheck={false}
                    disabled={!safeStorageAvailable || privacyBlur}
                    data-testid="broker-schwab-client-secret-input"
                    value={privacyBlur ? '' : schwabClientSecretDraft}
                    onChange={(e) => setSchwabClientSecretDraft(e.target.value)}
                    placeholder={secretPlaceholder}
                    className="fv-input font-mono-num text-[12px]"
                  />
                </label>

                <label className="flex flex-col gap-1 text-[12px]">
                  <span className="font-medium" style={{ color: 'var(--ink-secondary)' }}>
                    {t('brokerSync.schwabRefreshTokenLabel')}
                  </span>
                  <input
                    type="password"
                    autoComplete="off"
                    spellCheck={false}
                    disabled={!safeStorageAvailable || privacyBlur}
                    data-testid="broker-schwab-refresh-token-input"
                    value={privacyBlur ? '' : schwabRefreshTokenDraft}
                    onChange={(e) => setSchwabRefreshTokenDraft(e.target.value)}
                    placeholder={secretPlaceholder}
                    className="fv-input font-mono-num text-[12px]"
                  />
                </label>

                <label className="flex flex-col gap-1 text-[12px]">
                  <span className="font-medium" style={{ color: 'var(--ink-secondary)' }}>
                    {t('brokerSync.schwabAccountHashLabel')}
                  </span>
                  {privacyBlur ? (
                    <div
                      data-testid="broker-schwab-account-hash-masked"
                      className="fv-input flex items-center font-mono-num text-[12px]"
                    >
                      <MaskedValue value={effectiveSchwabAccountHash || '--'} />
                    </div>
                  ) : (
                    <input
                      type="text"
                      autoComplete="off"
                      spellCheck={false}
                      data-testid="broker-schwab-account-hash-input"
                      value={effectiveSchwabAccountHash}
                      onChange={(e) => setSchwabAccountHashDraft(e.target.value)}
                      placeholder={t('brokerSync.schwabAccountHashLabel')}
                      className="fv-input font-mono-num text-[12px]"
                    />
                  )}
                </label>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  data-testid="broker-schwab-build-auth-btn"
                  disabled={buildingSchwabAuth}
                  onClick={() => void handleBuildSchwabAuthUrl()}
                  className="fv-btn !h-7 !text-[11.5px]"
                >
                  <Link2 size={12.5} strokeWidth={1.8} />
                  <span>{t('brokerSync.buildSchwabAuthBtn')}</span>
                </button>

                <button
                  type="button"
                  data-testid="broker-schwab-listener-toggle-btn"
                  disabled={togglingSchwabListener}
                  onClick={() => void handleToggleSchwabListener()}
                  className={
                    isSchwabListening
                      ? 'fv-btn fv-btn-danger !h-7 !text-[11.5px]'
                      : 'fv-btn fv-btn-primary !h-7 !text-[11.5px]'
                  }
                >
                  {isSchwabListening ? (
                    <Square size={11.5} strokeWidth={2} />
                  ) : (
                    <Radio size={12.5} strokeWidth={1.9} />
                  )}
                  <span>
                    {isSchwabListening
                      ? t('brokerSync.schwabStopListenerBtn')
                      : t('brokerSync.schwabStartListenerBtn')}
                  </span>
                </button>
              </div>

              {/* Schwab Live Loopback Listener Status Strip */}
              <div
                data-testid="broker-schwab-listener-status"
                data-listening={isSchwabListening ? 'true' : 'false'}
                data-listener-mode={schwabListener?.listenerMode ?? 'none'}
                className="flex flex-col gap-1.5 rounded-[5px] border px-3 py-2 text-[11.5px]"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: isSchwabListening
                    ? 'var(--status-ok-border)'
                    : 'var(--border-hairline)'
                }}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge tone={isSchwabListening ? 'ok' : 'neutral'}>
                      {isSchwabListening
                        ? t('brokerSync.schwabListeningBadge')
                        : t('brokerSync.schwabListenerIdleBadge')}
                    </Badge>
                    {schwabListener?.listenerMode === 'https_loopback_self_signed' ? (
                      <span data-testid="broker-schwab-https-live-badge">
                        <Badge tone={isSchwabListening ? 'ok' : 'accent'}>
                          <ShieldCheck size={11} strokeWidth={1.9} />
                          <span>{t('brokerSync.schwabHttpsSelfSignedLive')}</span>
                        </Badge>
                      </span>
                    ) : schwabListener?.listenerMode ? (
                      <Badge tone="accent">
                        {schwabListenerModeLabel(schwabListener.listenerMode)}
                      </Badge>
                    ) : null}
                    {schwabListener?.manualPasteFallbackAvailable !== false &&
                    schwabListener?.listenerMode ? (
                      <span data-testid="broker-schwab-manual-fallback-badge">
                        <Badge tone="neutral">
                          {t('brokerSync.schwabManualFallbackReady')}
                        </Badge>
                      </span>
                    ) : null}
                    {schwabListener?.callbackUrl ? (
                      <span
                        className="font-mono-num text-[11px]"
                        style={{ color: 'var(--ink-secondary)' }}
                      >
                        <MaskedValue value={schwabListener.callbackUrl} />
                      </span>
                    ) : null}
                  </div>
                  {schwabListener?.expiresAt ? (
                    <span
                      className="font-mono-num text-[11px]"
                      style={{ color: 'var(--ink-muted)' }}
                    >
                      {t('brokerSync.schwabListenerExpires', {
                        time: formatTimestamp(schwabListener.expiresAt)
                      })}
                    </span>
                  ) : null}
                </div>
                {schwabListener?.notice ? (
                  <div className="text-[11px] leading-snug" style={{ color: 'var(--ink-muted)' }}>
                    <MaskedValue value={systemText(schwabListener.notice)} />
                  </div>
                ) : null}
              </div>

              {/* Schwab OAuth2 Callback URL (Auto-Filled from Loopback or Manual Paste) */}
              <div className="flex flex-col gap-1 text-[12px]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label
                    htmlFor="broker-schwab-callback-url-input"
                    className="font-medium"
                    style={{ color: 'var(--ink-secondary)' }}
                  >
                    {t('brokerSync.schwabCallbackUrlLabel')}
                  </label>
                  {latestSchwabCallback ? (
                    <span data-testid="broker-schwab-callback-captured-badge">
                      <Badge tone="ok">
                        {t('brokerSync.schwabCallbackCapturedBadge', {
                          source:
                            latestSchwabCallback.captureSource === 'loopback_listener'
                              ? t('brokerSync.schwabCallbackSourceLoopback')
                              : t('brokerSync.schwabCallbackSourceManual')
                        })}
                      </Badge>
                    </span>
                  ) : null}
                </div>
                {privacyBlur ? (
                  <div
                    data-testid="broker-schwab-callback-url-masked"
                    className="fv-input flex items-center font-mono-num text-[12px]"
                  >
                    <MaskedValue value={effectiveSchwabCallbackUrl || '--'} />
                  </div>
                ) : (
                  <input
                    id="broker-schwab-callback-url-input"
                    data-testid="broker-schwab-callback-url-input"
                    type="text"
                    autoComplete="off"
                    spellCheck={false}
                    value={effectiveSchwabCallbackUrl}
                    onChange={(e) => setSchwabCallbackUrlDraft(e.target.value)}
                    placeholder={t('brokerSync.schwabCallbackUrlPlaceholder')}
                    className="fv-input font-mono-num text-[12px]"
                  />
                )}
                {latestSchwabCallback ? (
                  <div className="text-[11px]" style={{ color: 'var(--status-ok)' }}>
                    {t('brokerSync.schwabCallbackCodePreview')}
                  </div>
                ) : null}
              </div>

              {schwabAuthUrl ? (
                <div
                  data-testid="broker-schwab-auth-url-box"
                  className="flex flex-wrap items-center justify-between gap-2 rounded-[5px] border px-3 py-2 font-mono-num text-[11.5px]"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--border-hairline)',
                    color: 'var(--ink-secondary)'
                  }}
                >
                  <span className="min-w-0 flex-1 break-all">
                    <MaskedValue value={schwabAuthUrl} />
                  </span>
                  <button
                    type="button"
                    data-testid="broker-schwab-copy-auth-btn"
                    onClick={() => void handleCopySchwabAuthUrl()}
                    className="fv-btn !h-6 !px-2 !text-[11px]"
                  >
                    {copiedSchwabUrl ? (
                      <Check size={12} strokeWidth={2} />
                    ) : (
                      <Copy size={12} strokeWidth={1.8} />
                    )}
                    <span>{copiedSchwabUrl ? t('copied') : t('mcp.copy')}</span>
                  </button>
                </div>
              ) : null}
            </div>
          ) : null}

          {activeProvider === 'firstrade' ? (
            <div className="space-y-3">
              {/* Explicit Amber Hairline Notice: No Official Retail API */}
              <div
                data-testid="broker-firstrade-no-api-notice"
                className="flex items-start gap-2 rounded-[6px] border px-3 py-2 text-[12px]"
                style={{
                  backgroundColor: 'var(--status-warn-soft)',
                  borderColor: 'var(--status-warn-border)',
                  color: 'var(--ink-primary)'
                }}
              >
                <AlertTriangle
                  size={14}
                  strokeWidth={1.85}
                  className="mt-0.5 shrink-0"
                  style={{ color: 'var(--status-warn)' }}
                />
                <span className="leading-relaxed">{t('brokerSync.firstradeNoApiNotice')}</span>
              </div>

              <div className="flex flex-col gap-1 text-[12px]">
                <label
                  htmlFor="broker-firstrade-folder-input"
                  className="font-medium"
                  style={{ color: 'var(--ink-secondary)' }}
                >
                  {t('brokerSync.firstradeFolderLabel')}
                </label>
                <div className="flex flex-wrap items-center gap-2">
                  {privacyBlur ? (
                    <div
                      data-testid="broker-firstrade-folder-masked"
                      className="fv-input flex min-w-[260px] flex-1 items-center font-mono-num text-[12px]"
                    >
                      <MaskedValue value={effectiveFirstradeFolder || '--'} />
                    </div>
                  ) : (
                    <input
                      id="broker-firstrade-folder-input"
                      data-testid="broker-firstrade-folder-input"
                      type="text"
                      value={effectiveFirstradeFolder}
                      onChange={(e) => setFirstradeFolderDraft(e.target.value)}
                      placeholder={t('brokerSync.firstradeFolderLabel')}
                      className="fv-input min-w-[260px] flex-1 font-mono-num text-[12px]"
                    />
                  )}
                  <button
                    type="button"
                    data-testid="broker-pick-folder-btn"
                    disabled={pickingFolder}
                    onClick={() => void handlePickDropFolder()}
                    className="fv-btn"
                  >
                    <FolderOpen size={13.5} strokeWidth={1.8} />
                    <span>{t('brokerSync.pickFolderBtn')}</span>
                  </button>
                </div>
              </div>

              {/* Firstrade Live Drop-Folder Auto-Watcher Toggle & Instant Reconcile Callout */}
              <div
                data-testid="broker-firstrade-watcher-bar"
                data-watching={isFirstradeWatching ? 'true' : 'false'}
                className="flex flex-col gap-2 rounded-[5px] border px-3 py-2.5 text-[12px]"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: isFirstradeWatching
                    ? 'var(--status-ok-border)'
                    : 'var(--border-hairline)'
                }}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="flex cursor-pointer items-center gap-2">
                    <input
                      type="checkbox"
                      data-testid="broker-firstrade-watcher-toggle"
                      disabled={togglingFirstradeWatcher}
                      checked={isFirstradeWatching}
                      onChange={(e) => void handleToggleFirstradeWatcher(e.target.checked)}
                      className="h-3.5 w-3.5 accent-[var(--accent)]"
                    />
                    <Radio
                      size={13}
                      strokeWidth={1.85}
                      style={{
                        color: isFirstradeWatching ? 'var(--status-ok)' : 'var(--ink-muted)'
                      }}
                    />
                    <span className="font-medium" style={{ color: 'var(--ink-primary)' }}>
                      {t('brokerSync.firstradeAutoWatchLabel')}
                    </span>
                  </label>

                  <span data-testid="broker-firstrade-watcher-status-badge">
                    <Badge tone={isFirstradeWatching ? 'ok' : 'neutral'}>
                      {isFirstradeWatching
                        ? t('brokerSync.firstradeWatchingBadge')
                        : t('brokerSync.firstradeWatcherStoppedBadge')}
                    </Badge>
                  </span>
                </div>

                {firstradeWatcher?.lastError ? (
                  <div className="text-[11px]" style={{ color: 'var(--status-danger)' }}>
                    <MaskedValue value={systemText(firstradeWatcher.lastError)} />
                  </div>
                ) : null}

                {detectedFirstradeFileName ? (
                  <div
                    data-testid="broker-firstrade-detected-event"
                    className="flex flex-wrap items-center justify-between gap-2 rounded-[5px] border px-2.5 py-2 text-[11.5px]"
                    style={{
                      backgroundColor: 'var(--accent-soft)',
                      borderColor: 'var(--accent-border)',
                      color: 'var(--ink-primary)'
                    }}
                  >
                    <span className="font-medium">
                      {t('brokerSync.firstradeNewFileDetected', {
                        fileName: privacyBlur ? '••••••' : detectedFirstradeFileName
                      })}
                    </span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        data-testid="broker-firstrade-instant-preview-btn"
                        disabled={loadingBrokerSync || committingBrokerSync}
                        onClick={() => void handleFetchPreview('folder')}
                        className="fv-btn fv-btn-primary !h-6 !px-2.5 !text-[11px]"
                      >
                        <FileSpreadsheet size={11.5} strokeWidth={1.85} />
                        <span>{t('brokerSync.firstradePreviewReconcileBtn')}</span>
                      </button>
                      {latestDropFolderEvent ? (
                        <button
                          type="button"
                          onClick={() => dismissDropFolderEvent()}
                          aria-label={t('shell:brokerWatcher.dropBannerDismiss')}
                          className="fv-icon-btn !h-6 !w-6"
                        >
                          <X size={11.5} strokeWidth={1.9} />
                        </button>
                      ) : null}
                    </div>
                  </div>
                ) : null}
              </div>
            </div>
          ) : null}

          {/* Action Row */}
          <div
            className="flex flex-wrap items-center justify-between gap-2 border-t pt-3"
            style={{ borderColor: 'var(--border-hairline)' }}
          >
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                data-testid="broker-save-config-btn"
                disabled={savingConfig || loadingBrokerSync}
                onClick={() => void handleSaveConfig()}
                className="fv-btn"
              >
                <CheckCircle2 size={13.5} strokeWidth={1.85} />
                <span>{savingConfig ? t('saving') : t('brokerSync.saveConfigBtn')}</span>
              </button>

              {activeProvider !== 'firstrade' ? (
                <button
                  type="button"
                  data-testid="broker-clear-secrets-btn"
                  disabled={
                    clearingSecrets || loadingBrokerSync || !activeConn?.hasTokenOrSecret
                  }
                  onClick={() => void handleClearSecrets()}
                  className="fv-btn"
                >
                  <KeyRound size={13.5} strokeWidth={1.8} />
                  <span>{t('brokerSync.clearSecretsBtn')}</span>
                </button>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {activeProvider !== 'firstrade' ? (
                <button
                  type="button"
                  data-testid="broker-sync-api-btn"
                  disabled={loadingBrokerSync || committingBrokerSync}
                  onClick={() => void handleFetchPreview('api')}
                  className="fv-btn fv-btn-primary"
                >
                  <RefreshCw
                    size={13}
                    strokeWidth={1.85}
                    className={loadingBrokerSync ? 'fv-spin' : ''}
                  />
                  <span>
                    {loadingBrokerSync
                      ? t('brokerSync.fetchingPreview')
                      : t('brokerSync.syncApiBtn')}
                  </span>
                </button>
              ) : (
                <button
                  type="button"
                  data-testid="broker-scan-folder-btn"
                  disabled={loadingBrokerSync || committingBrokerSync}
                  onClick={() => void handleFetchPreview('folder')}
                  className="fv-btn fv-btn-primary"
                >
                  <FolderOpen size={13.5} strokeWidth={1.85} />
                  <span>
                    {loadingBrokerSync
                      ? t('brokerSync.fetchingPreview')
                      : t('brokerSync.scanFolderBtn')}
                  </span>
                </button>
              )}

              <button
                type="button"
                data-testid="broker-import-file-btn"
                disabled={loadingBrokerSync || committingBrokerSync}
                onClick={() => void handleFetchPreview('file')}
                className="fv-btn"
              >
                <Upload size={13.5} strokeWidth={1.8} />
                <span>{t('brokerSync.importFileBtn')}</span>
              </button>
            </div>
          </div>
        </div>

        {/* Unified Reconciliation Preview Panel */}
        {brokerSyncPreview ? (
          <div
            data-testid="broker-sync-preview-panel"
            className="space-y-4 rounded-[6px] border p-4"
            style={{
              borderColor: 'var(--border-strong)',
              backgroundColor: 'var(--bg-surface)'
            }}
          >
            {/* Preview Header & Summary Badges */}
            <div
              className="flex flex-wrap items-start justify-between gap-2 border-b pb-3"
              style={{ borderColor: 'var(--border-hairline)' }}
            >
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <FileSpreadsheet
                    size={15}
                    strokeWidth={1.85}
                    style={{ color: 'var(--accent)' }}
                  />
                  <h3
                    className="m-0 text-[13px] font-semibold"
                    style={{ color: 'var(--ink-primary)' }}
                  >
                    {t('brokerSync.previewTitle')}
                  </h3>
                  <Badge tone="neutral">{providerName(brokerSyncPreview.provider)}</Badge>
                  <span data-testid="broker-preview-new-tx-badge">
                    <Badge tone="accent">
                      {t('brokerSync.newTxCount', {
                        count: brokerSyncPreview.newTransactionsCount
                      })}
                    </Badge>
                  </span>
                  <span data-testid="broker-preview-dup-tx-badge">
                    <Badge tone="neutral">
                      {t('brokerSync.dupTxCount', {
                        count: brokerSyncPreview.duplicateTransactionsCount
                      })}
                    </Badge>
                  </span>
                  {newAliasCount > 0 ? (
                    <span data-testid="broker-preview-new-alias-badge">
                      <Badge tone="accent">
                        {t('brokerSync.newAliasBadge', { count: newAliasCount })}
                      </Badge>
                    </span>
                  ) : null}
                  {conflictTransactionsCount > 0 ? (
                    <span data-testid="broker-preview-conflict-badge">
                      <Badge tone="danger">
                        {t('brokerSync.conflictCountBadge', { count: conflictTransactionsCount })}
                      </Badge>
                    </span>
                  ) : null}
                </div>

                <div
                  className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11.5px]"
                  style={{ color: 'var(--ink-muted)' }}
                >
                  <span>
                    {t('brokerSync.targetAccountLabel')}:{' '}
                    <strong style={{ color: 'var(--ink-secondary)' }}>
                      <MaskedValue value={previewTargetAccountLabel} />
                    </strong>
                  </span>
                  <span className="font-mono-num">
                    <MaskedValue value={brokerSyncPreview.sourceLabel} />
                  </span>
                </div>
              </div>

              <button
                type="button"
                data-testid="broker-clear-preview-btn"
                disabled={committingBrokerSync}
                onClick={handleDiscardPreview}
                className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
              >
                <X size={12.5} strokeWidth={1.9} />
                <span>{t('brokerSync.cancelPreviewBtn')}</span>
              </button>
            </div>

            {/* Quarantined Contradictory-Economics Conflict Banner */}
            {accountLocked ? (
              <p role="alert">{ipcErrorText('BROKER_ACCOUNT_CONFLICT_LOCKED', locale)}</p>
            ) : null}
            {conflictTransactionsCount > 0 ? (
              <div
                role="alert"
                data-testid="broker-preview-conflict-notice"
                className="flex items-start gap-2 rounded-[5px] border px-3 py-2 text-[11.5px]"
                style={{
                  backgroundColor: 'var(--status-danger-soft)',
                  borderColor: 'var(--status-danger-border)',
                  color: 'var(--ink-primary)'
                }}
              >
                <AlertTriangle
                  size={13.5}
                  strokeWidth={1.9}
                  className="mt-0.5 shrink-0"
                  style={{ color: 'var(--status-danger)' }}
                />
                <span className="leading-relaxed">
                  {t('brokerSync.conflictNotice', { count: conflictTransactionsCount })}
                </span>
              </div>
            ) : null}

            {/* Parser & Reconciliation Warnings */}
            {brokerSyncPreview.warnings.length > 0 ? (
              <div
                data-testid="broker-preview-warnings"
                className="space-y-1 rounded-[5px] border px-3 py-2 text-[11.5px]"
                style={{
                  backgroundColor: 'var(--status-warn-soft)',
                  borderColor: 'var(--status-warn-border)',
                  color: 'var(--ink-primary)'
                }}
              >
                <div
                  className="flex items-center gap-1.5 font-semibold"
                  style={{ color: 'var(--status-warn)' }}
                >
                  <AlertTriangle size={13} strokeWidth={1.85} />
                  <span>{t('brokerSync.warningsTitle')}</span>
                </div>
                <ul className="m-0 list-disc space-y-0.5 pl-4">
                  {brokerSyncPreview.warnings.map((warning, idx) => (
                    <li key={idx}>
                      <MaskedValue value={systemText(warning)} />
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            {/* Selectable Transactions Table */}
            {brokerSyncPreview.transactions.length > 0 ? (
              <div
                data-testid="broker-preview-transactions-table"
                className="overflow-x-auto rounded-[6px] border"
                style={{ borderColor: 'var(--border-hairline)' }}
              >
                <table className="w-full border-collapse text-[12px]">
                  <thead>
                    <tr
                      className="border-b text-[11px]"
                      style={{
                        borderColor: 'var(--border-hairline)',
                        backgroundColor: 'var(--bg-subtle)',
                        color: 'var(--ink-secondary)'
                      }}
                    >
                      <th className="w-8 px-2.5 py-1.5 text-center">
                        <input
                          type="checkbox"
                          aria-label={t('brokerSync.commitSelectedBtn')}
                          disabled={blocked || selectableTxIndices.length === 0 || committingBrokerSync}
                          checked={allSelectableChecked}
                          onChange={handleToggleAllTx}
                        />
                      </th>
                      <th className="px-2.5 py-1.5 text-left font-medium">
                        {t('csvImport:field.eventDate')}
                      </th>
                      <th className="px-2.5 py-1.5 text-left font-medium">
                        {t('csvImport:field.eventType')}
                      </th>
                      <th className="px-2.5 py-1.5 text-left font-medium">
                        {t('csvImport:field.symbol')}
                      </th>
                      <th className="px-2.5 py-1.5 text-right font-medium">
                        {t('csvImport:field.quantity')}
                      </th>
                      <th className="px-2.5 py-1.5 text-right font-medium">
                        {t('csvImport:field.amount')}
                      </th>
                      <th className="px-2.5 py-1.5 text-right font-medium">
                        {t('csvImport:field.status')}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
                    {brokerSyncPreview.transactions.map((item) => {
                      const isChecked = selectedTxIndices.has(item.index)
                      const isConflict = isBrokerPreviewTxConflict(
                        item as BrokerTxItemWithConflictMeta
                      )
                      return (
                        <tr
                          key={`${item.index}-${item.tx.contentFingerprint}`}
                          data-testid={`broker-preview-tx-row-${item.index}`}
                          data-duplicate={item.duplicate ? 'true' : 'false'}
                          data-conflict={isConflict ? 'true' : 'false'}
                          style={{ opacity: item.duplicate || isConflict ? 0.65 : 1 }}
                        >
                          <td className="px-2.5 py-2 text-center">
                            <input
                              type="checkbox"
                              data-testid={`broker-preview-tx-checkbox-${item.index}`}
                              aria-label={`${item.tx.eventDate} ${item.tx.symbol ?? item.tx.currency}`}
                              checked={isChecked}
                              disabled={blocked || item.duplicate || isConflict || committingBrokerSync}
                              onChange={() => handleToggleTx(item.index)}
                            />
                          </td>
                          <td className="px-2.5 py-2 font-mono-num whitespace-nowrap">
                            {item.tx.eventDate}
                          </td>
                          <td className="px-2.5 py-2 whitespace-nowrap">
                            <Badge tone="neutral">
                              {t('holdings:event.' + item.tx.eventType)}
                            </Badge>
                          </td>
                          <td className="px-2.5 py-2">
                            <div className="font-medium" style={{ color: 'var(--ink-primary)' }}>
                              {item.tx.symbol ? (
                                <>
                                  <span className="font-mono-num">{item.tx.symbol}</span>
                                  {item.tx.name ? (
                                    <span
                                      className="ml-1.5 text-[11.5px] font-normal"
                                      style={{ color: 'var(--ink-secondary)' }}
                                    >
                                      {ledgerText(item.tx.name)}
                                    </span>
                                  ) : null}
                                </>
                              ) : (
                                <span>{t('csvImport:cash')}</span>
                              )}
                            </div>
                            {item.tx.notes ? (
                              <div
                                className="mt-0.5 text-[11px]"
                                style={{ color: 'var(--ink-muted)' }}
                              >
                                <MaskedValue value={item.tx.notes} />
                              </div>
                            ) : null}
                          </td>
                          <td className="px-2.5 py-2 text-right font-mono-num whitespace-nowrap">
                            {item.tx.quantityScaled !== null ? (
                              <MaskedValue
                                value={formatQuantity(locale, item.tx.quantityScaled)}
                              />
                            ) : (
                              '--'
                            )}
                          </td>
                          <td className="px-2.5 py-2 text-right font-mono-num whitespace-nowrap">
                            <div>
                              <MaskedValue
                                value={formatMoney(item.tx.grossAmountMinor, item.tx.currency)}
                              />
                            </div>
                            {item.tx.feeMinor > 0 || item.tx.taxMinor > 0 ? (
                              <div
                                className="text-[10.5px]"
                                style={{ color: 'var(--ink-muted)' }}
                              >
                                {item.tx.feeMinor > 0 ? (
                                  <span>
                                    {t('csvImport:field.fee')}{' '}
                                    <MaskedValue
                                      value={formatMoney(item.tx.feeMinor, item.tx.currency)}
                                    />
                                  </span>
                                ) : null}
                                {item.tx.feeMinor > 0 && item.tx.taxMinor > 0 ? ' · ' : null}
                                {item.tx.taxMinor > 0 ? (
                                  <span>
                                    {t('csvImport:field.tax')}{' '}
                                    <MaskedValue
                                      value={formatMoney(item.tx.taxMinor, item.tx.currency)}
                                    />
                                  </span>
                                ) : null}
                              </div>
                            ) : null}
                          </td>
                          <td className="px-2.5 py-2 text-right whitespace-nowrap">
                            {isConflict ? (
                              <div className="flex flex-col items-end gap-0.5">
                                <Badge tone="danger">{t('brokerSync.conflictBadge')}</Badge>
                                {item.skipReason ? (
                                  <span
                                    className="text-[10.5px]"
                                    style={{ color: 'var(--ink-muted)' }}
                                  >
                                    <MaskedValue value={systemText(item.skipReason)} />
                                  </span>
                                ) : null}
                              </div>
                            ) : item.duplicate ? (
                              <div className="flex flex-col items-end gap-0.5">
                                <Badge tone="warn">{t('csvImport:tabs.duplicate')}</Badge>
                                <span
                                  className="text-[10.5px]"
                                  style={{ color: 'var(--ink-muted)' }}
                                >
                                  <MaskedValue
                                    value={systemText(
                                      item.skipReason ?? t('ledger:brokerSyncDuplicate')
                                    )}
                                  />
                                </span>
                              </div>
                            ) : (
                              <Badge tone="ok">{t('csvImport:tabs.valid')}</Badge>
                            )}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            ) : null}

            {/* Position Quantity Diffs Table */}
            <div data-testid="broker-preview-pos-diffs" className="space-y-2">
              <div
                className="text-[12.5px] font-semibold"
                style={{ color: 'var(--ink-primary)' }}
              >
                {t('brokerSync.posDiffsTitle')}
              </div>

              {brokerSyncPreview.positionDiffs.length === 0 ? (
                <div
                  className="rounded-[6px] border border-dashed px-3 py-2.5 text-[12px]"
                  style={{ borderColor: 'var(--border-strong)', color: 'var(--ink-muted)' }}
                >
                  {t('brokerSync.noDiffs')}
                </div>
              ) : (
                <div
                  className="overflow-x-auto rounded-[6px] border"
                  style={{ borderColor: 'var(--border-hairline)' }}
                >
                  <table className="w-full border-collapse text-[12px]">
                    <thead>
                      <tr
                        className="border-b text-[11px]"
                        style={{
                          borderColor: 'var(--border-hairline)',
                          backgroundColor: 'var(--bg-subtle)',
                          color: 'var(--ink-secondary)'
                        }}
                      >
                        <th className="px-3 py-1.5 text-left font-medium">
                          {t('holdings:positions.asset')}
                        </th>
                        <th className="px-3 py-1.5 text-right font-medium">
                          {t('holdings:reconciliation.actual')}
                        </th>
                        <th className="px-3 py-1.5 text-right font-medium">
                          {t('holdings:reconciliation.expected')}
                        </th>
                        <th className="px-3 py-1.5 text-right font-medium">
                          {t('holdings:reconciliation.difference')}
                        </th>
                        <th className="px-3 py-1.5 text-right font-medium">
                          {t('doctor.colStatus')}
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
                      {brokerSyncPreview.positionDiffs.map((diff) => (
                        <tr
                          key={`${diff.market}:${diff.symbol}`}
                          data-testid={`broker-pos-diff-${diff.symbol}`}
                          data-diff-status={diff.status}
                        >
                          <td className="px-3 py-2 whitespace-nowrap">
                            <span
                              className="font-mono-num font-semibold"
                              style={{ color: 'var(--ink-primary)' }}
                            >
                              {diff.symbol}
                            </span>
                            <span
                              className="ml-1.5 text-[11.5px]"
                              style={{ color: 'var(--ink-secondary)' }}
                            >
                              {ledgerText(diff.name)}
                            </span>
                            <span
                              className="ml-1.5 font-mono-num text-[10.5px]"
                              style={{ color: 'var(--ink-muted)' }}
                            >
                              {diff.market}
                            </span>
                          </td>
                          <td className="px-3 py-2 text-right font-mono-num whitespace-nowrap">
                            <MaskedValue
                              value={formatQuantity(locale, diff.brokerQuantityScaled)}
                            />
                          </td>
                          <td className="px-3 py-2 text-right font-mono-num whitespace-nowrap">
                            <MaskedValue
                              value={formatQuantity(locale, diff.localQuantityScaled)}
                            />
                          </td>
                          <td className="px-3 py-2 text-right font-mono-num whitespace-nowrap">
                            <MaskedValue
                              value={formatSignedQuantity(locale, diff.deltaQuantityScaled)}
                            />
                          </td>
                          <td className="px-3 py-2 text-right whitespace-nowrap">
                            <Badge tone={positionDiffTone(diff.status)}>
                              {positionStatusLabel(diff.status)}
                            </Badge>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {/* Cash Balance Diffs Table */}
            <div data-testid="broker-preview-cash-diffs" className="space-y-2">
              <div
                className="text-[12.5px] font-semibold"
                style={{ color: 'var(--ink-primary)' }}
              >
                {t('brokerSync.cashDiffsTitle')}
              </div>

              {brokerSyncPreview.cashDiffs.length === 0 ? (
                <div
                  className="rounded-[6px] border border-dashed px-3 py-2.5 text-[12px]"
                  style={{ borderColor: 'var(--border-strong)', color: 'var(--ink-muted)' }}
                >
                  {t('brokerSync.noDiffs')}
                </div>
              ) : (
                <div
                  className="overflow-x-auto rounded-[6px] border"
                  style={{ borderColor: 'var(--border-hairline)' }}
                >
                  <table className="w-full border-collapse text-[12px]">
                    <thead>
                      <tr
                        className="border-b text-[11px]"
                        style={{
                          borderColor: 'var(--border-hairline)',
                          backgroundColor: 'var(--bg-subtle)',
                          color: 'var(--ink-secondary)'
                        }}
                      >
                        <th className="px-3 py-1.5 text-left font-medium">
                          {t('csvImport:field.currency')}
                        </th>
                        <th className="px-3 py-1.5 text-right font-medium">
                          {t('holdings:reconciliation.actual')}
                        </th>
                        <th className="px-3 py-1.5 text-right font-medium">
                          {t('holdings:reconciliation.expected')}
                        </th>
                        <th className="px-3 py-1.5 text-right font-medium">
                          {t('holdings:reconciliation.difference')}
                        </th>
                        <th className="px-3 py-1.5 text-right font-medium">
                          {t('doctor.colStatus')}
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
                      {brokerSyncPreview.cashDiffs.map((diff) => (
                        <tr
                          key={diff.currency}
                          data-testid={`broker-cash-diff-${diff.currency}`}
                          data-diff-status={diff.status}
                        >
                          <td className="px-3 py-2 font-mono-num font-semibold whitespace-nowrap">
                            {diff.currency}
                          </td>
                          <td className="px-3 py-2 text-right font-mono-num whitespace-nowrap">
                            <MaskedValue
                              value={formatMoney(diff.brokerBalanceMinor, diff.currency)}
                            />
                          </td>
                          <td className="px-3 py-2 text-right font-mono-num whitespace-nowrap">
                            <MaskedValue
                              value={formatMoney(diff.localBalanceMinor, diff.currency)}
                            />
                          </td>
                          <td className="px-3 py-2 text-right font-mono-num whitespace-nowrap">
                            <MaskedValue
                              value={formatMoney(diff.deltaMinor, diff.currency, {
                                showSign: true
                              })}
                            />
                          </td>
                          <td className="px-3 py-2 text-right whitespace-nowrap">
                            <Badge tone={cashDiffTone(diff.status)}>
                              {diff.status === 'matched'
                                ? t('brokerSync.matchedBadge')
                                : t('brokerSync.mismatchBadge')}
                            </Badge>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {/* Read-Only US Equity Options Table */}
            {brokerSyncPreview.optionPositions && brokerSyncPreview.optionPositions.length > 0 ? (
              <div data-testid="broker-options-readonly-table" className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className="text-[12.5px] font-semibold"
                      style={{ color: 'var(--ink-primary)' }}
                    >
                      {t('brokerSync.optionsTableTitle')}
                    </span>
                    <Badge tone="neutral">
                      <span className="font-mono-num">
                        {brokerSyncPreview.optionPositions.length}
                      </span>
                    </Badge>
                  </div>
                  <span data-testid="broker-options-readonly-badge">
                    <Badge tone="warn">
                      <ShieldCheck size={11.5} strokeWidth={1.9} />
                      <span>{t('brokerSync.optionsReadOnlyBadge')}</span>
                    </Badge>
                  </span>
                </div>

                <div
                  className="overflow-x-auto rounded-[6px] border"
                  style={{ borderColor: 'var(--border-hairline)' }}
                >
                  <table className="w-full border-collapse text-[12px]">
                    <thead>
                      <tr
                        className="border-b text-[11px]"
                        style={{
                          borderColor: 'var(--border-hairline)',
                          backgroundColor: 'var(--bg-subtle)',
                          color: 'var(--ink-secondary)'
                        }}
                      >
                        <th className="px-3 py-1.5 text-left font-medium">
                          {t('brokerSync.optionsColUnderlying')}
                        </th>
                        <th className="px-3 py-1.5 text-left font-medium">
                          {t('brokerSync.optionsColType')}
                        </th>
                        <th className="px-3 py-1.5 text-right font-medium">
                          {t('brokerSync.optionsColStrike')}
                        </th>
                        <th className="px-3 py-1.5 text-left font-medium">
                          {t('brokerSync.optionsColExpiry')}
                        </th>
                        <th className="px-3 py-1.5 text-right font-medium">
                          {t('brokerSync.optionsColContracts')}
                        </th>
                        <th className="px-3 py-1.5 text-left font-medium">
                          {t('brokerSync.optionsColStrategy')}
                        </th>
                        <th className="px-3 py-1.5 text-right font-medium">
                          {t('brokerSync.optionsColMarketValue')}
                        </th>
                        <th className="px-3 py-1.5 text-right font-medium">
                          {t('brokerSync.optionsColUnrealizedPnl')}
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
                      {brokerSyncPreview.optionPositions.map((opt, idx) => (
                        <tr
                          key={`${opt.brokerSymbol}-${opt.side}-${idx}`}
                          data-testid={`broker-option-row-${opt.underlyingSymbol}-${idx}`}
                          data-option-strategy={opt.strategyHint}
                        >
                          <td className="px-3 py-2 whitespace-nowrap">
                            <div
                              className="font-mono-num font-semibold"
                              style={{ color: 'var(--ink-primary)' }}
                            >
                              {opt.underlyingSymbol}
                            </div>
                            <div
                              className="font-mono-num text-[10.5px]"
                              style={{ color: 'var(--ink-muted)' }}
                            >
                              {opt.brokerSymbol}
                            </div>
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap">
                            <Badge tone={opt.putCall === 'CALL' ? 'ok' : 'warn'}>
                              {opt.putCall === 'CALL'
                                ? t('brokerSync.optionsCall')
                                : t('brokerSync.optionsPut')}
                            </Badge>
                          </td>
                          <td className="px-3 py-2 text-right font-mono-num whitespace-nowrap">
                            {formatMoney(opt.strikeMinor, opt.currency)}
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span
                                className="font-mono-num"
                                style={{ color: 'var(--ink-primary)' }}
                              >
                                {opt.expirationDate}
                              </span>
                              {opt.dteDays !== null && opt.dteDays !== undefined ? (
                                <Badge tone={optionDteTone(opt.dteDays)}>
                                  <span className="font-mono-num">
                                    {t('brokerSync.optionsDteBadge', { days: opt.dteDays })}
                                  </span>
                                </Badge>
                              ) : null}
                            </div>
                          </td>
                          <td className="px-3 py-2 text-right whitespace-nowrap">
                            <div className="inline-flex items-center justify-end gap-1.5">
                              <span className="font-mono-num font-semibold">
                                <MaskedValue
                                  maskedText="***"
                                  value={`${opt.side === 'SHORT' ? '-' : '+'}${opt.contracts}`}
                                />
                              </span>
                              <Badge tone={opt.side === 'LONG' ? 'accent' : 'neutral'}>
                                {opt.side === 'LONG'
                                  ? t('brokerSync.optionsSideLong')
                                  : t('brokerSync.optionsSideShort')}
                              </Badge>
                            </div>
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap">
                            <Badge tone={optionStrategyTone(opt.strategyHint)}>
                              {optionStrategyLabel(opt.strategyHint)}
                            </Badge>
                          </td>
                          <td className="px-3 py-2 text-right font-mono-num whitespace-nowrap">
                            {opt.marketValueMinor !== null ? (
                              <MaskedValue
                                maskedText="***"
                                value={formatMoney(opt.marketValueMinor, opt.currency)}
                              />
                            ) : (
                              '--'
                            )}
                          </td>
                          <td
                            className="px-3 py-2 text-right font-mono-num whitespace-nowrap"
                            style={{
                              color: optionPnlColor(opt.unrealizedPnlMinor, privacyBlur)
                            }}
                          >
                            {opt.unrealizedPnlMinor !== null ? (
                              <MaskedValue
                                maskedText="***"
                                value={formatMoney(opt.unrealizedPnlMinor, opt.currency, {
                                  showSign: true
                                })}
                              />
                            ) : (
                              '--'
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : null}

            {/* Commit Footer & Cash Calibration Option */}
            <div
              className="flex flex-wrap items-center justify-between gap-3 border-t pt-3"
              style={{ borderColor: 'var(--border-hairline)' }}
            >
              <label className="flex cursor-pointer items-center gap-2 text-[12px]">
                <input
                  type="checkbox"
                  data-testid="broker-apply-cash-calibration-checkbox"
                  checked={applyCashCalibration}
                  disabled={blocked || committingBrokerSync}
                  onChange={(e) => setApplyCashCalibration(e.target.checked)}
                />
                <span style={{ color: 'var(--ink-secondary)' }}>
                  {t('brokerSync.applyCashCalibration')}
                </span>
              </label>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  data-testid="broker-discard-preview-footer-btn"
                  disabled={committingBrokerSync}
                  onClick={handleDiscardPreview}
                  className="fv-btn"
                >
                  <span>{t('brokerSync.cancelPreviewBtn')}</span>
                </button>
                <button
                  type="button"
                  data-testid="broker-commit-selected-btn"
                  disabled={!canCommitPreview}
                  onClick={() => void handleCommitPreview()}
                  className="fv-btn fv-btn-primary"
                >
                  <CheckCircle2 size={14} strokeWidth={1.9} />
                  <span>
                    {committingBrokerSync
                      ? t('brokerSync.committing')
                      : selectedTxIndices.size > 0
                        ? `${t('brokerSync.commitSelectedBtn')} (${selectedTxIndices.size})`
                        : newAliasCount > 0 && !(applyCashCalibration && hasCashMismatch)
                          ? t('brokerSync.commitAliasesBtn', { count: newAliasCount })
                          : t('brokerSync.commitSelectedBtn')}
                  </span>
                </button>
              </div>
            </div>
          </div>
        ) : null}
      </div>
    </section>
  )
}
