import { useTranslation } from 'react-i18next'
import { Suspense, lazy, useEffect, useRef, useState, type ComponentType, type ReactNode } from 'react'
import {
  AlertTriangle,
  ArrowDownToLine,
  ArrowRightLeft,
  Clock,
  Download,
  ExternalLink,
  FolderOpen,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  X
} from 'lucide-react'
import type { DisplayCurrencyCode, TrayActionType, ViewScope } from '@shared/types/domain'
import { formatDate } from '@shared/i18n/runtime'
import { formatMoney } from './i18n'
import { Badge } from './components/common/Badge'
import { classifySafeUiErrorTag } from './components/common/AppErrorBoundary'
import { MaskedValue } from './components/common/MaskedValue'
import { ToastStack } from './components/common/ToastStack'
import { LockScreen } from './components/layout/LockScreen'
import { RecoveryScreen } from './components/layout/RecoveryScreen'
import { Sidebar } from './components/layout/Sidebar'
import { StatusBar } from './components/layout/StatusBar'
import { TitleBar } from './components/layout/TitleBar'
import { WorkspaceContextHeader } from './components/layout/WorkspaceContextHeader'
import { AgentTakeoverHudBanner } from './components/agent/AgentTakeoverHudBanner'
import { DemoSandboxBanner } from './components/v14/DemoSandboxBanner'
import {
  DEFAULT_UI_THEME_FALLBACK,
  UI_ZOOM_PCT_OPTIONS,
  applyDensityModeToDocument,
  applyThemePaletteToDocument,
  loadStoredSidebarCollapsed
} from './stores/slices/sharedTypes'
import { useAppStore, type NavViewId } from './stores/useAppStore'
import { OverviewView } from './views/OverviewView'

function lazyNamed<TModule extends Record<string, unknown>, TKey extends keyof TModule>(
  loader: () => Promise<TModule>,
  exportName: TKey
) {
  return lazy(() =>
    loader().then((mod) => ({
      default: mod[exportName] as ComponentType<
        TModule[TKey] extends ComponentType<infer P> ? P : Record<string, never>
      >
    }))
  )
}

// Secondary views & heavy modals code-split via React.lazy (keeping OverviewView eager for instant first paint)
const HoldingsView = lazyNamed(() => import('./views/HoldingsView'), 'HoldingsView')
const ReturnsView = lazyNamed(() => import('./views/ReturnsView'), 'ReturnsView')
const PlanView = lazyNamed(() => import('./views/PlanView'), 'PlanView')
const MarketHomeView = lazyNamed(() => import('./views/MarketHomeView'), 'MarketHomeView')
const MoreToolsHubView = lazyNamed(() => import('./views/MoreToolsHubView'), 'MoreToolsHubView')
const RebalanceView = lazyNamed(() => import('./views/RebalanceView'), 'RebalanceView')
const ObligationsView = lazyNamed(() => import('./views/ObligationsView'), 'ObligationsView')
const JournalView = lazyNamed(() => import('./views/JournalView'), 'JournalView')
const AlertsView = lazyNamed(() => import('./views/AlertsView'), 'AlertsView')
const MarketIntelView = lazyNamed(() => import('./views/MarketIntelView'), 'MarketIntelView')
const ShortTermTradingView = lazyNamed(
  () => import('./views/ShortTermTradingView'),
  'ShortTermTradingView'
)
const SettingsView = lazyNamed(() => import('./views/SettingsView'), 'SettingsView')

const CommandPaletteModal = lazyNamed(
  () => import('./components/common/CommandPaletteModal'),
  'CommandPaletteModal'
)
const AssetReviewDrawer = lazyNamed(
  () => import('./components/modals/AssetReviewDrawer'),
  'AssetReviewDrawer'
)
const BackupModal = lazyNamed(() => import('./components/modals/BackupModal'), 'BackupModal')
const CalibrationModal = lazyNamed(
  () => import('./components/modals/CalibrationModal'),
  'CalibrationModal'
)
const RecurringObligationModal = lazyNamed(
  () => import('./components/modals/RecurringObligationModal'),
  'RecurringObligationModal'
)
const CsvImportModal = lazyNamed(
  () => import('./components/modals/CsvImportModal'),
  'CsvImportModal'
)
const QuickCheckinModal = lazyNamed(
  () => import('./components/modals/QuickCheckinModal'),
  'QuickCheckinModal'
)
const RepaymentModal = lazyNamed(
  () => import('./components/modals/RepaymentModal'),
  'RepaymentModal'
)
const ShareCardModal = lazyNamed(
  () => import('./components/modals/ShareCardModal'),
  'ShareCardModal'
)
const TransactionModal = lazyNamed(
  () => import('./components/modals/TransactionModal'),
  'TransactionModal'
)
const AiCopilotDrawer = lazyNamed(
  () => import('./components/layout/AiCopilotDrawer'),
  'AiCopilotDrawer'
)
const TransferReviewModal = lazyNamed(
  () => import('./components/v195/TransferReviewModal'),
  'TransferReviewModal'
)
const HealthCenterModal = lazyNamed(
  () => import('./components/v195/HealthCenterModal'),
  'HealthCenterModal'
)
const ConflictCenterModal = lazyNamed(
  () => import('./components/settings/ConflictCenterModal'),
  'ConflictCenterModal'
)
const TailscalePairingModal = lazyNamed(
  () => import('./components/settings/TailscalePairingModal'),
  'TailscalePairingModal'
)
const GoogleDriveByoModal = lazyNamed(
  () => import('./components/settings/GoogleDriveByoModal'),
  'GoogleDriveByoModal'
)
const FindFundWizardModal = lazyNamed(
  () => import('./components/modals/FindFundWizardModal'),
  'FindFundWizardModal'
)
const NlQuickEntryModal = lazyNamed(
  () => import('./components/v14/NlQuickEntryModal'),
  'NlQuickEntryModal'
)
const BrokerTradeApprovalModal = lazyNamed(
  () => import('./components/v191/BrokerTradeApprovalModal'),
  'BrokerTradeApprovalModal'
)
const OnboardingWizard = lazyNamed(
  () => import('./components/onboarding/OnboardingWizard'),
  'OnboardingWizard'
)
const AgentEnhancementOnboardingModal = lazyNamed(
  () => import('./components/modals/AgentEnhancementOnboardingModal'),
  'AgentEnhancementOnboardingModal'
)

export const LAZY_SECONDARY_VIEW_IDS: readonly NavViewId[] = [
  'holdings',
  'returns',
  'plan',
  'market',
  'tools',
  'rebalance',
  'obligations',
  'journal',
  'alerts',
  'intel',
  'short_term',
  'settings'
] as const

function DrawerLoadingSkeleton() {
  const { t } = useTranslation('shell')
  return (
    <div
      role="status"
      aria-label={t('loadingView')}
      className="fixed inset-0 z-50 flex justify-end"
      style={{ backgroundColor: 'rgba(11, 14, 20, 0.36)' }}
    >
      <div
        className="flex h-full w-full max-w-[780px] flex-col gap-4 border-l p-5"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-hairline)',
          boxShadow: 'var(--shadow-modal)'
        }}
      >
        <div className="flex items-center justify-between gap-3">
          <div className="h-5 w-48 rounded-[4px]" style={{ backgroundColor: 'var(--bg-subtle)' }} />
          <div className="h-7 w-7 rounded-[6px]" style={{ backgroundColor: 'var(--bg-subtle)' }} />
        </div>
        <div className="fv-panel h-40 p-4">
          <div className="h-full w-full rounded-[4px]" style={{ backgroundColor: 'var(--bg-subtle)' }} />
        </div>
        <div className="fv-panel flex-1 p-4">
          <div className="h-full w-full rounded-[4px]" style={{ backgroundColor: 'var(--bg-subtle)' }} />
        </div>
      </div>
    </div>
  )
}

function ViewLoadingSkeleton() {
  const { t } = useTranslation('shell')
  return (
    <div
      role="status"
      aria-label={t('loadingView')}
      className="fv-page-container flex flex-col gap-4 px-4 py-4 lg:px-6 2xl:px-8"
    >
      <div className="flex items-center justify-between gap-3">
        <div className="space-y-1.5">
          <div
            className="h-5 w-44 rounded-[4px]"
            style={{ backgroundColor: 'var(--bg-subtle)' }}
          />
          <div
            className="h-3.5 w-72 rounded-[4px]"
            style={{ backgroundColor: 'var(--bg-subtle)' }}
          />
        </div>
        <div
          className="h-8 w-28 rounded-[6px]"
          style={{ backgroundColor: 'var(--bg-subtle)' }}
        />
      </div>
      <div className="fv-panel grid grid-cols-1 divide-y sm:grid-cols-3 sm:divide-x sm:divide-y-0">
        {[0, 1, 2].map((idx) => (
          <div key={idx} className="space-y-2 px-4 py-4">
            <div className="h-3 w-20 rounded-[3px]" style={{ backgroundColor: 'var(--bg-subtle)' }} />
            <div className="h-6 w-32 rounded-[4px]" style={{ backgroundColor: 'var(--bg-subtle)' }} />
            <div className="h-3 w-24 rounded-[3px]" style={{ backgroundColor: 'var(--bg-subtle)' }} />
          </div>
        ))}
      </div>
      <div className="fv-panel h-64 p-4">
        <div className="h-full w-full rounded-[4px]" style={{ backgroundColor: 'var(--bg-subtle)' }} />
      </div>
    </div>
  )
}

export interface ViewSlotProps {
  viewScope: ViewScope
  groupScopeKey: string
  displayCurrency: DisplayCurrencyCode
}

export type AppViewRegistry = Partial<Record<NavViewId, ComponentType<ViewSlotProps>>>

export interface AppProps {
  /** Optional test/override registry merged over the default 7 production views */
  views?: AppViewRegistry
  /** Optional additional modal renderer override for tests */
  renderModals?: () => ReactNode
}

export const DEFAULT_VIEWS: Record<NavViewId, ComponentType<ViewSlotProps>> = {
  overview: OverviewView,
  holdings: HoldingsView,
  returns: ReturnsView,
  plan: PlanView,
  market: MarketHomeView,
  tools: MoreToolsHubView,
  rebalance: RebalanceView,
  obligations: ObligationsView,
  journal: JournalView,
  alerts: AlertsView,
  intel: MarketIntelView,
  short_term: ShortTermTradingView,
  settings: SettingsView
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  const tag = target.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
  return target.isContentEditable
}

const GITHUB_RELEASE_URL_PREFIX = 'https://github.com/suirinx/gildstep/releases'

function isAllowedGithubReleaseUrl(url: string | null | undefined): url is string {
  if (!url) return false
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'https:' && parsed.href.startsWith(GITHUB_RELEASE_URL_PREFIX)
  } catch {
    return false
  }
}

export function AppUpdateBanner() {
  const { t } = useTranslation('shell')
  const appUpdateState = useAppStore((s) => s.appUpdateState)
  const githubUpdateCheck = useAppStore((s) => s.githubUpdateCheck)
  const downloadingUpdate = useAppStore((s) => s.downloadingUpdate)
  const installingUpdate = useAppStore((s) => s.installingUpdate)
  const updateBannerDismissedVersion = useAppStore((s) => s.updateBannerDismissedVersion)
  const downloadAppUpdate = useAppStore((s) => s.downloadAppUpdate)
  const installAppUpdate = useAppStore((s) => s.installAppUpdate)
  const openGithubReleaseUrl = useAppStore((s) => s.openGithubReleaseUrl)
  const dismissUpdateBanner = useAppStore((s) => s.dismissUpdateBanner)
  const pushToast = useAppStore((s) => s.pushToast)
  const [openingRelease, setOpeningRelease] = useState(false)

  const download = appUpdateState?.download ?? null
  const lastCheck = appUpdateState?.lastCheck ?? githubUpdateCheck
  const targetVersion = download?.targetVersion ?? lastCheck?.latestVersion ?? null

  const isDownloading = downloadingUpdate || download?.status === 'downloading'
  const isInstalling = installingUpdate || download?.status === 'installing'
  const isReady = Boolean(download?.status === 'ready_to_install' && download.sha256Verified)
  const isAvailable = Boolean(
    lastCheck?.updateAvailable ||
      lastCheck?.status === 'update_available' ||
      download?.status === 'available'
  )

  if (!targetVersion) return null
  if (!isAvailable && !isDownloading && !isReady && !isInstalling) return null
  if (updateBannerDismissedVersion && updateBannerDismissedVersion === targetVersion) return null

  const displayVersion = targetVersion.replace(/^v/i, '')
  const pct = Math.max(0, Math.min(100, Math.round(download?.progressPct ?? 0)))
  const isPortable = Boolean(download?.isPortableRuntime)
  const releaseUrl = lastCheck?.releaseUrl ?? null
  const effectiveStatus = isInstalling
    ? 'installing'
    : isReady
      ? 'ready_to_install'
      : isDownloading
        ? 'downloading'
        : 'available'

  const handleDownload = async () => {
    const res = await downloadAppUpdate({ targetVersion })
    if (!res) return
    if (!res.ok) {
      if (res.error !== 'LOCKED') {
        pushToast({
          tone: 'danger',
          title: t('settings:update.updateErrorPrefix', { message: res.message })
        })
      }
      return
    }
    if (res.data.download.status === 'error' && res.data.download.errorMessage) {
      pushToast({
        tone: 'danger',
        title: t('settings:update.updateErrorPrefix', { message: res.data.download.errorMessage })
      })
    }
  }

  const handleInstall = async (silent: boolean) => {
    const res = await installAppUpdate({ silent, createBackupBeforeUpgrade: true })
    if (!res) return
    if (!res.ok) {
      if (res.error !== 'LOCKED') {
        pushToast({
          tone: 'danger',
          title: t('settings:update.updateErrorPrefix', { message: res.message })
        })
      }
      return
    }
    if (!res.data.launched && !res.data.folderOpened) {
      pushToast({ tone: 'danger', title: t('settings:update.installFailed') })
      return
    }
    if (res.data.backupPath) {
      pushToast({
        tone: 'ok',
        title: t('settings:update.backupDone')
      })
    }
  }

  const handleOpenRelease = async () => {
    if (!isAllowedGithubReleaseUrl(releaseUrl) || openingRelease) return
    setOpeningRelease(true)
    try {
      const res = await openGithubReleaseUrl({ url: releaseUrl })
      if (res && !res.ok && res.error !== 'LOCKED') {
        pushToast({ tone: 'danger', title: t('settings:update.openFailed'), description: res.message })
      }
    } finally {
      setOpeningRelease(false)
    }
  }

  return (
    <div
      role="region"
      aria-label={t('common:updateBannerTitle', { version: displayVersion })}
      data-testid="app-update-banner"
      data-update-status={effectiveStatus}
      className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b px-4 py-1.5 text-[12px]"
      style={{
        backgroundColor: isReady ? 'var(--status-ok-soft)' : 'var(--accent-soft)',
        borderColor: isReady ? 'var(--status-ok-border)' : 'var(--accent-border)',
        color: 'var(--ink-primary)'
      }}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        {isReady ? (
          <ShieldCheck size={14} strokeWidth={1.85} style={{ color: 'var(--status-ok)' }} />
        ) : (
          <ArrowDownToLine size={14} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
        )}
        <span className="font-medium">
          {t('common:updateBannerTitle', { version: displayVersion })}
        </span>

        {isInstalling ? (
          <Badge tone="accent">
            <RefreshCw size={11} strokeWidth={1.9} className="fv-spin" />
            <span>{t('common:updateBackingUp')}</span>
          </Badge>
        ) : isReady ? (
          <span data-testid="app-update-verified-badge">
            <Badge tone="ok">
              <ShieldCheck size={11} strokeWidth={1.9} />
              <span>{t('common:updateVerifiedReady')}</span>
            </Badge>
          </span>
        ) : isDownloading ? (
          <div className="flex items-center gap-2">
            <span className="font-mono text-[11.5px] tabular-nums" style={{ color: 'var(--ink-secondary)' }}>
              {t('common:updateDownloadingPct', { pct })}
            </span>
            <div
              role="progressbar"
              aria-valuenow={pct}
              aria-valuemin={0}
              aria-valuemax={100}
              data-testid="app-update-progress-bar"
              className="h-1.5 w-24 overflow-hidden rounded-full"
              style={{ backgroundColor: 'var(--border-hairline)' }}
            >
              <div
                className="h-full transition-[width] duration-150"
                style={{ width: `${pct}%`, backgroundColor: 'var(--accent)' }}
              />
            </div>
          </div>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        {!lastCheck?.packageUnavailable && !isReady && !isDownloading && !isInstalling ? (
          <button
            type="button"
            data-testid="app-update-download-btn"
            onClick={() => void handleDownload()}
            className="fv-btn fv-btn-primary !h-6 !px-2.5 !text-[11.5px]"
          >
            <Download size={12} strokeWidth={1.85} />
            <span>{t('common:updateBannerDownload')}</span>
          </button>
        ) : null}

        {isReady && !isInstalling ? (
          isPortable ? (
            <button
              type="button"
              data-testid="app-update-portable-btn"
              onClick={() => void handleInstall(false)}
              className="fv-btn fv-btn-primary !h-6 !px-2.5 !text-[11.5px]"
            >
              <FolderOpen size={12} strokeWidth={1.85} />
              <span>{t('common:updateBannerPortable')}</span>
            </button>
          ) : (
            <button
              type="button"
              data-testid="app-update-install-btn"
              onClick={() => void handleInstall(false)}
              className="fv-btn fv-btn-primary !h-6 !px-2.5 !text-[11.5px]"
            >
              <ShieldCheck size={12} strokeWidth={1.85} />
              <span>{t('common:updateBannerInstall')}</span>
            </button>
          )
        ) : null}

        {isAllowedGithubReleaseUrl(releaseUrl) ? (
          <button
            type="button"
            data-testid="app-update-release-btn"
            disabled={openingRelease}
            onClick={() => void handleOpenRelease()}
            className="fv-btn !h-6 !px-2 !text-[11.5px]"
          >
            <ExternalLink size={12} strokeWidth={1.75} />
            <span>{t('common:updateBannerViewRelease')}</span>
          </button>
        ) : null}

        <button
          type="button"
          data-testid="app-update-dismiss-btn"
          aria-label={t('common:updateBannerDismiss')}
          title={t('common:updateBannerDismiss')}
          onClick={() => dismissUpdateBanner(targetVersion)}
          className="fv-btn fv-btn-ghost !h-6 !px-1.5 !text-[11.5px]"
        >
          <X size={12} strokeWidth={1.85} />
          <span>{t('common:updateBannerDismiss')}</span>
        </button>
      </div>
    </div>
  )
}

export interface McpApprovalModalProps {
  /** Optional deterministic timestamp override for unit/SSR tests */
  nowMs?: number
}

export function McpApprovalModal({ nowMs }: McpApprovalModalProps) {
  const { t } = useTranslation('shell')
  const mcpPendingApprovals = useAppStore((s) => s.mcpPendingApprovals)
  const resolveMcpApproval = useAppStore((s) => s.resolveMcpApproval)
  const pushToast = useAppStore((s) => s.pushToast)
  const [tickNowMs, setTickNowMs] = useState(() => nowMs ?? Date.now())
  const [resolvingId, setResolvingId] = useState<string | null>(null)

  const pending = mcpPendingApprovals.find((item) => item.status === 'pending') ?? null

  useEffect(() => {
    if (nowMs !== undefined || !pending) return
    setTickNowMs(Date.now())
    const onVisibility = () => {
      if (typeof document !== 'undefined' && !document.hidden) {
        setTickNowMs(Date.now())
      }
    }
    const timer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return
      setTickNowMs(Date.now())
    }, 1000)
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibility)
    }
    return () => {
      window.clearInterval(timer)
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibility)
      }
    }
  }, [nowMs, pending])

  if (!pending) return null

  const effectiveNow = nowMs ?? tickNowMs
  const expiresAtMs = Date.parse(pending.expiresAt)
  const remainingSeconds = Number.isFinite(expiresAtMs)
    ? Math.max(0, Math.ceil((expiresAtMs - effectiveNow) / 1000))
    : 0
  const isCritical = pending.riskLevel === 'critical'
  const isResolving = resolvingId === pending.approvalId

  const handleResolve = async (approved: boolean) => {
    if (isResolving) return
    setResolvingId(pending.approvalId)
    try {
      const res = await resolveMcpApproval({ approvalId: pending.approvalId, approved })
      if (res && !res.ok && res.error !== 'LOCKED') {
        pushToast({
          tone: 'danger',
          title: t('settings:mcp.failed'),
          description: res.message
        })
      }
    } finally {
      setResolvingId(null)
    }
  }

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center p-4"
      style={{ backgroundColor: 'rgba(11, 14, 20, 0.62)' }}
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-label={t('settings:mcp.mcpApprovalModalTitle')}
        data-testid="mcp-approval-modal"
        data-approval-id={pending.approvalId}
        data-risk-level={pending.riskLevel}
        className="flex w-full max-w-[520px] flex-col overflow-hidden rounded-[10px] border"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: isCritical ? 'var(--status-danger-border)' : 'var(--status-warn-border)',
          boxShadow: 'var(--shadow-modal)'
        }}
      >
        <div
          className="h-[3px] w-full"
          style={{
            backgroundColor: isCritical ? 'var(--status-danger)' : 'var(--status-warn)'
          }}
        />

        <div
          className="flex items-start justify-between gap-3 border-b px-5 py-3.5"
          style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-chrome)' }}
        >
          <div className="flex min-w-0 items-start gap-2.5">
            <div
              className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-[6px] border"
              style={{
                backgroundColor: isCritical
                  ? 'var(--status-danger-soft)'
                  : 'var(--status-warn-soft)',
                borderColor: isCritical
                  ? 'var(--status-danger-border)'
                  : 'var(--status-warn-border)',
                color: isCritical ? 'var(--status-danger)' : 'var(--status-warn)'
              }}
            >
              <ShieldAlert size={16} strokeWidth={1.9} />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2
                  className="m-0 text-[14.5px] font-semibold tracking-[-0.01em]"
                  style={{ color: 'var(--ink-primary)' }}
                >
                  {t('settings:mcp.mcpApprovalModalTitle')}
                </h2>
                <span data-testid="mcp-approval-risk-badge">
                  <Badge tone={isCritical ? 'danger' : 'warn'}>
                    {isCritical
                      ? t('settings:mcp.mcpApprovalRiskCritical')
                      : t('settings:mcp.mcpApprovalRiskHigh')}
                  </Badge>
                </span>
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-2 text-[11.5px]">
                <code
                  data-testid="mcp-approval-tool-name"
                  className="rounded-[4px] border px-1.5 py-0.5 font-mono text-[11px] font-semibold tabular-nums"
                  style={{
                    backgroundColor: 'var(--bg-subtle)',
                    borderColor: 'var(--border-hairline)',
                    color: 'var(--ink-primary)'
                  }}
                >
                  {pending.toolName}
                </code>
                <span
                  data-testid="mcp-approval-expires"
                  className="inline-flex items-center gap-1 font-mono tabular-nums"
                  style={{ color: 'var(--ink-muted)' }}
                >
                  <Clock size={11.5} strokeWidth={1.85} />
                  <span>
                    {t('settings:mcp.mcpApprovalExpiresIn', { seconds: remainingSeconds })}
                  </span>
                </span>
              </div>
            </div>
          </div>
        </div>

        <div className="space-y-3 px-5 py-4">
          <div
            data-testid="mcp-approval-summary"
            className="text-[13px] font-medium leading-snug"
            style={{ color: 'var(--ink-primary)' }}
          >
            <MaskedValue value={pending.actionSummary} as="div" />
          </div>

          <div
            data-testid="mcp-approval-impact"
            className="rounded-[6px] border px-3.5 py-2.5 text-[12px] leading-relaxed"
            style={{
              backgroundColor: 'var(--bg-subtle)',
              borderColor: 'var(--border-hairline)',
              color: 'var(--ink-secondary)'
            }}
          >
            <MaskedValue value={pending.impactDetail} as="div" className="whitespace-pre-wrap" />
          </div>

          <div
            className="flex items-start gap-2 rounded-[6px] border px-3 py-2 text-[11.5px] leading-relaxed"
            style={{
              backgroundColor: 'var(--status-warn-soft)',
              borderColor: 'var(--status-warn-border)',
              color: 'var(--ink-secondary)'
            }}
          >
            <AlertTriangle
              size={13.5}
              strokeWidth={1.85}
              className="mt-0.5 shrink-0"
              style={{ color: 'var(--status-warn)' }}
            />
            <span>{t('settings:mcp.mcpFullControlGuardrails')}</span>
          </div>
        </div>

        <div
          className="flex flex-wrap items-center justify-end gap-2 border-t px-5 py-3"
          style={{
            borderColor: 'var(--border-hairline)',
            backgroundColor: 'var(--bg-chrome)'
          }}
        >
          <button
            type="button"
            data-testid="mcp-approval-reject-btn"
            disabled={isResolving}
            onClick={() => void handleResolve(false)}
            className="fv-btn"
          >
            <X size={13.5} strokeWidth={1.85} />
            <span>{t('settings:mcp.mcpApprovalReject')}</span>
          </button>
          <button
            type="button"
            data-testid="mcp-approval-approve-btn"
            disabled={isResolving}
            onClick={() => void handleResolve(true)}
            className="fv-btn fv-btn-danger"
          >
            <ShieldCheck size={13.5} strokeWidth={1.85} />
            <span>{t('settings:mcp.mcpApprovalApprove')}</span>
          </button>
        </div>
      </div>
    </div>
  )
}

function formatDropFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B'
  if (bytes < 1024) return `${Math.round(bytes)} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

export function BrokerDropFolderBanner() {
  const { t } = useTranslation('shell')
  const locale = useAppStore((s) => s.localeState.resolvedLocale)
  const privacyBlur = useAppStore((s) => s.security.privacyBlur)
  const latestDropFolderEvent = useAppStore((s) => s.latestDropFolderEvent)
  const openBrokerSyncSection = useAppStore((s) => s.openBrokerSyncSection)
  const dismissDropFolderEvent = useAppStore((s) => s.dismissDropFolderEvent)

  if (!latestDropFolderEvent) return null

  const detectedTime = Number.isFinite(Date.parse(latestDropFolderEvent.detectedAt))
    ? formatDate(locale, latestDropFolderEvent.detectedAt, {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit'
      })
    : latestDropFolderEvent.detectedAt
  const safeFileLabel = privacyBlur ? '••••••' : latestDropFolderEvent.fileName

  return (
    <div
      role="status"
      aria-label={t('brokerWatcher.dropBannerAria')}
      data-testid="broker-drop-folder-banner"
      className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b px-4 py-1.5 text-[12px]"
      style={{
        backgroundColor: 'var(--accent-soft)',
        borderColor: 'var(--accent-border)',
        color: 'var(--ink-primary)'
      }}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <FolderOpen size={14} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
        <span className="font-medium">
          {t('brokerWatcher.dropBannerTitle', { fileName: safeFileLabel })}
        </span>
        <span
          className="font-mono text-[11px] tabular-nums"
          style={{ color: 'var(--ink-secondary)' }}
        >
          {t('brokerWatcher.dropBannerMeta', {
            size: formatDropFileSize(latestDropFolderEvent.fileSizeBytes),
            time: detectedTime
          })}
        </span>
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
        <button
          type="button"
          data-testid="broker-drop-banner-jump-btn"
          onClick={() => openBrokerSyncSection('firstrade')}
          className="fv-btn fv-btn-primary !h-6 !px-2.5 !text-[11.5px]"
        >
          <ArrowRightLeft size={12} strokeWidth={1.85} />
          <span>{t('brokerWatcher.dropBannerJump')}</span>
        </button>
        <button
          type="button"
          data-testid="broker-drop-banner-dismiss-btn"
          aria-label={t('brokerWatcher.dropBannerDismiss')}
          onClick={() => dismissDropFolderEvent()}
          className="fv-btn fv-btn-ghost !h-6 !px-2 !text-[11.5px]"
        >
          <X size={12} strokeWidth={1.85} />
          <span>{t('brokerWatcher.dropBannerDismiss')}</span>
        </button>
      </div>
    </div>
  )
}

function BootstrapErrorScreen({
  errorCode,
  retrying,
  onRetry
}: {
  errorCode: string
  retrying: boolean
  onRetry: () => void
}) {
  const { t } = useTranslation('shell')
  const isPreloadMissing = errorCode === 'PRELOAD_UNAVAILABLE'
  return (
    <div
      className="flex h-full w-full flex-col overflow-hidden"
      style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--ink-primary)' }}
    >
      <TitleBar minimal />
      <main className="flex flex-1 items-center justify-center p-6">
        <section
          role="alert"
          className="w-full max-w-[460px] rounded-[var(--radius-lg)] border p-6"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-hairline)',
            boxShadow: 'var(--shadow-sm)'
          }}
        >
          <div className="mb-4 flex items-center gap-3">
            <div
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[var(--radius-md)] border"
              style={{
                backgroundColor: 'var(--status-warn-soft)',
                borderColor: 'var(--status-warn-border)',
                color: 'var(--status-warn)'
              }}
            >
              <AlertTriangle size={18} strokeWidth={1.85} />
            </div>
            <div>
              <h1 className="text-[15px] font-semibold">
                {isPreloadMissing ? t('startup.desktop') : t('startup.failed')}
              </h1>
              <p className="text-[12px]" style={{ color: 'var(--ink-muted)' }}>
                {t('startup.safe')}
              </p>
            </div>
          </div>

          <p className="mb-4 text-[13px] leading-relaxed" style={{ color: 'var(--ink-secondary)' }}>
            {isPreloadMissing
              ? t('startup.noBridge')
              : t('startup.interrupted')}
          </p>

          <div
            className="mb-5 flex items-center justify-between rounded-[var(--radius-sm)] border px-3 py-2 text-[12px]"
            style={{
              backgroundColor: 'var(--bg-subtle)',
              borderColor: 'var(--border-hairline)',
              color: 'var(--ink-secondary)'
            }}
          >
            <span>{t('diagnostic')}</span>
            <code className="font-mono text-[12px]" style={{ color: 'var(--ink-primary)' }}>
              {errorCode}
            </code>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="fv-btn"
            >
              <RotateCcw size={14} strokeWidth={1.75} />
              <span>{t('startup.reload')}</span>
            </button>
            <button
              type="button"
              disabled={retrying}
              onClick={onRetry}
              className="fv-btn fv-btn-primary"
            >
              <RefreshCw size={14} strokeWidth={1.85} className={retrying ? 'animate-spin' : ''} />
              <span>{retrying ? t('startup.retrying') : t('startup.retry')}</span>
            </button>
          </div>
        </section>
      </main>
    </div>
  )
}

export default function App({ views, renderModals }: AppProps) {
  const { t } = useTranslation('shell')
  const activeView = useAppStore((s) => s.activeView)
  const activeModal = useAppStore((s) => s.activeModal)
  const assetReviewAssetId = useAppStore((s) => s.assetReviewAssetId)
  const instrumentDossierRequest = useAppStore((s) => s.instrumentDossierRequest)
  const viewScope = useAppStore((s) => s.viewScope)
  const groupScopeKey = useAppStore((s) => s.groupScopeKey)
  const displayCurrency = useAppStore((s) => s.displayCurrency)
  const themeMode = useAppStore((s) => s.themeMode)
  const themePalette = useAppStore((s) => s.themePalette)
  const densityMode = useAppStore((s) => s.densityMode)
  const uiPreferences = useAppStore((s) => s.uiPreferences)
  const overview = useAppStore((s) => s.overview)
  const accentPreset = useAppStore((s) => s.accentPreset)
  const uiZoomPct = useAppStore((s) => s.uiZoomPct)
  const setSidebarCollapsed = useAppStore((s) => s.setSidebarCollapsed)
  const aiDrawerOpen = useAppStore((s) => s.aiDrawerOpen)
  const colorConvention = useAppStore((s) => s.colorConvention)
  const ledgerGeneration = useAppStore((s) => s.ledgerGeneration)
  const bootstrapped = useAppStore((s) => s.bootstrapped)
  const bootstrapping = useAppStore((s) => s.bootstrapping)
  const bootstrapError = useAppStore((s) => s.bootstrapError)
  const dbHealth = useAppStore((s) => s.dbHealth)
  const security = useAppStore((s) => s.security)
  const settings = useAppStore((s) => s.settings)

  const bootstrap = useAppStore((s) => s.bootstrap)
  const loadOverview = useAppStore((s) => s.loadOverview)
  const loadHoldingsData = useAppStore((s) => s.loadHoldingsData)
  const loadObligationsData = useAppStore((s) => s.loadObligationsData)
  const loadJournalsData = useAppStore((s) => s.loadJournalsData)
  const loadAlertsData = useAppStore((s) => s.loadAlertsData)
  const loadBackups = useAppStore((s) => s.loadBackups)
  const loadImportRules = useAppStore((s) => s.loadImportRules)
  const loadOcrSettings = useAppStore((s) => s.loadOcrSettings)
  const loadMcpStatus = useAppStore((s) => s.loadMcpStatus)
  const loadMcpPendingApprovals = useAppStore((s) => s.loadMcpPendingApprovals)
  const pushMcpApprovalRequest = useAppStore((s) => s.pushMcpApprovalRequest)
  const listPendingTradeApprovals = useAppStore((s) => s.listPendingTradeApprovals)
  const loadAppUpdateState = useAppStore((s) => s.loadAppUpdateState)
  const checkGithubUpdate = useAppStore((s) => s.checkGithubUpdate)
  const downloadAppUpdate = useAppStore((s) => s.downloadAppUpdate)
  const setResolvedTheme = useAppStore((s) => s.setResolvedTheme)
  const setIsWindowMaximized = useAppStore((s) => s.setIsWindowMaximized)
  const handleLockStateChanged = useAppStore((s) => s.handleLockStateChanged)
  const handleDbHealthChanged = useAppStore((s) => s.handleDbHealthChanged)
  const handleQuotesUpdated = useAppStore((s) => s.handleQuotesUpdated)
  const handleAlertTriggered = useAppStore((s) => s.handleAlertTriggered)
  const handlePrivacyBlurChanged = useAppStore((s) => s.handlePrivacyBlurChanged)
  const handleAgentStreamEvent = useAppStore((s) => s.handleAgentStreamEvent)
  const handleBrokerDropFolderEvent = useAppStore((s) => s.handleBrokerDropFolderEvent)
  const handleSchwabCallbackEvent = useAppStore((s) => s.handleSchwabCallbackEvent)
  const handleLanDraftReceived = useAppStore((s) => s.handleLanDraftReceived)
  const handleLedgerMutated = useAppStore((s) => s.handleLedgerMutated)
  const handleAgentUiCommand = useAppStore((s) => s.handleAgentUiCommand)
  const handleAgentTakeoverState = useAppStore((s) => s.handleAgentTakeoverState)
  const handleRuntimeHealthEvent = useAppStore((s) => s.handleRuntimeHealthEvent)
  const loadAgentTakeoverState = useAppStore((s) => s.loadAgentTakeoverState)
  const loadAgentUndoJournal = useAppStore((s) => s.loadAgentUndoJournal)
  const toasts = useAppStore((s) => s.toasts)
  const openSettingsSection = useAppStore((s) => s.openSettingsSection)
  const pushToast = useAppStore((s) => s.pushToast)

  // Initial bootstrap & maximize query
  useEffect(() => {
    void bootstrap()
    void window.folioApi?.isWindowMaximized?.().then((res) => {
      if (res && res.ok) setIsWindowMaximized(res.data.maximized)
    })
  }, [bootstrap, setIsWindowMaximized])

  // Track whether the initial overview load after bootstrap/unlock was already served by
  // `bootstrap() -> loadWorkbenchData()` so cold start does not issue duplicate overview IPC calls.
  const initialOverviewSatisfiedRef = useRef(false)
  const startupUpdateCheckedRef = useRef(false)
  const prevActiveViewRef = useRef(activeView)
  const [viewTransitionReady, setViewTransitionReady] = useState(true)
  const dbHealthState = dbHealth?.state ?? null

  useEffect(() => {
    if (prevActiveViewRef.current === activeView) return
    prevActiveViewRef.current = activeView
    setViewTransitionReady(false)
    const rafId = window.requestAnimationFrame(() => {
      setViewTransitionReady(true)
    })
    return () => window.cancelAnimationFrame(rafId)
  }, [activeView])

  // Once per unlocked session: load updater settings/state and optionally run a quiet check/download
  useEffect(() => {
    const isLocked =
      security.isLocked || security.lockConfigState === 'lock_config_corrupted'
    if (isLocked || !bootstrapped) return
    if (dbHealthState && dbHealthState !== 'healthy') return
    if (startupUpdateCheckedRef.current) return
    startupUpdateCheckedRef.current = true

    let cancelled = false
    const timer = window.setTimeout(() => {
      void (async () => {
        const stateRes = await loadAppUpdateState()
        if (cancelled || !stateRes || !stateRes.ok) return
        const updSettings = stateRes.data.settings
        if (!updSettings.autoCheckOnStartup) return
        const checkRes = await checkGithubUpdate({ force: false })
        if (cancelled || !checkRes || !checkRes.ok) return
        if (checkRes.data.updateAvailable && !checkRes.data.packageUnavailable && updSettings.autoDownloadUpdates) {
          const latest = useAppStore.getState()
          if (
            latest.security.isLocked ||
            latest.security.lockConfigState === 'lock_config_corrupted'
          ) {
            return
          }
          const dlStatus = latest.appUpdateState?.download.status
          if (
            dlStatus !== 'downloading' &&
            dlStatus !== 'ready_to_install' &&
            dlStatus !== 'installing'
          ) {
            await downloadAppUpdate({
              targetVersion: checkRes.data.latestVersion ?? undefined
            })
          }
        }
      })()
    }, 2500)

    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [
    bootstrapped,
    checkGithubUpdate,
    dbHealthState,
    downloadAppUpdate,
    loadAppUpdateState,
    security.isLocked,
    security.lockConfigState
  ])

  // Refresh relevant epoch-guarded domain slices cleanly when navigating between views
  useEffect(() => {
    const isLocked =
      security.isLocked || security.lockConfigState === 'lock_config_corrupted'
    if (isLocked) {
      initialOverviewSatisfiedRef.current = false
      return
    }
    if (!bootstrapped) return
    if (dbHealthState && dbHealthState !== 'healthy') return

    if (!initialOverviewSatisfiedRef.current) {
      initialOverviewSatisfiedRef.current = true
      if (activeView === 'overview') {
        return
      }
    }

    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      return
    }

    switch (activeView) {
      case 'overview':
        void loadOverview()
        void loadObligationsData()
        void loadAlertsData()
        break
      case 'holdings':
        void loadHoldingsData()
        break
      case 'returns':
        void loadOverview()
        void loadHoldingsData()
        break
      case 'plan':
        void loadObligationsData()
        void loadHoldingsData()
        break
      case 'rebalance':
        void loadHoldingsData()
        void loadObligationsData()
        break
      case 'obligations':
        void loadObligationsData()
        void loadHoldingsData()
        break
      case 'journal':
        void loadJournalsData()
        void loadHoldingsData()
        break
      case 'alerts':
        void loadAlertsData()
        void loadHoldingsData()
        break
      case 'intel':
        // MarketIntelView lazily fetches RSS news & 13F/KOL feeds only when those sub-tabs are opened.
        break
      case 'short_term':
        // ShortTermTradingView owns its mount-time sentiment & auto-execution state fetches.
        break
      case 'settings':
        void loadBackups()
        void loadHoldingsData()
        void loadImportRules()
        void loadOcrSettings()
        void loadMcpStatus()
        void loadAppUpdateState()
        // SyncMirrorSection owns its mount-time `loadSyncMirrorStatus()` fetch to prevent duplicate IPC calls.
        break
    }
  }, [
    activeView,
    bootstrapped,
    dbHealthState,
    loadAlertsData,
    loadAppUpdateState,
    loadBackups,
    loadHoldingsData,
    loadImportRules,
    loadJournalsData,
    loadMcpStatus,
    loadObligationsData,
    loadOcrSettings,
    loadOverview,
    security.isLocked,
    security.lockConfigState
  ])

  // Load any pending high-risk MCP & Plan A broker trade approvals whenever unlocked and healthy
  useEffect(() => {
    const isLocked =
      security.isLocked || security.lockConfigState === 'lock_config_corrupted'
    if (isLocked || !bootstrapped) return
    if (dbHealthState && dbHealthState !== 'healthy') return
    const timer = window.setTimeout(() => {
      void loadMcpPendingApprovals()
      void listPendingTradeApprovals()
      void loadAgentTakeoverState()
      void loadAgentUndoJournal({ limit: 15, includeUndone: true })
    }, 1200)
    return () => window.clearTimeout(timer)
  }, [
    bootstrapped,
    dbHealthState,
    listPendingTradeApprovals,
    loadAgentTakeoverState,
    loadAgentUndoJournal,
    loadMcpPendingApprovals,
    security.isLocked,
    security.lockConfigState,
    security.sessionEpoch
  ])

  // Subscribe to Main-Process push events
  useEffect(() => {
    const api = window.folioApi
    const gildstepBridge = (
      window as Window & {
        gildstep?: {
          onTrayAction?: (cb: (action: TrayActionType) => void) => () => void
        }
      }
    ).gildstep
    const unsubs: Array<() => void> = []
    if (api) {
      if (typeof api.onLockStateChanged === 'function') {
        unsubs.push(api.onLockStateChanged(handleLockStateChanged))
      }
      if (typeof api.onDbHealthChanged === 'function') {
        unsubs.push(api.onDbHealthChanged(handleDbHealthChanged))
      }
      if (typeof api.onQuotesUpdated === 'function') {
        unsubs.push(api.onQuotesUpdated(handleQuotesUpdated))
      }
      if (typeof api.onAlertTriggered === 'function') {
        unsubs.push(api.onAlertTriggered(handleAlertTriggered))
      }
      if (typeof api.onPrivacyBlurChanged === 'function') {
        unsubs.push(api.onPrivacyBlurChanged(handlePrivacyBlurChanged))
      }
      if (typeof api.onMcpApprovalRequested === 'function') {
        unsubs.push(api.onMcpApprovalRequested((approval) => pushMcpApprovalRequest(approval)))
      }
    }

    const onTrayAction = api?.onTrayAction ?? gildstepBridge?.onTrayAction
    if (typeof onTrayAction === 'function') {
      const unsubTray = onTrayAction((action) => {
        const state = useAppStore.getState()
        const locked =
          state.security.isLocked || state.security.lockConfigState === 'lock_config_corrupted'
        const dbHealthy = !state.dbHealth || state.dbHealth.state === 'healthy'
        switch (action) {
          case 'toggle_privacy':
            if (!locked) void state.togglePrivacyBlur()
            break
          case 'refresh_quotes':
            if (!locked && dbHealthy) void state.refreshQuotesNow()
            break
          case 'quick_record':
            if (!locked && dbHealthy) state.openModal('quick_transaction')
            break
          case 'lock_app':
            if (!locked && state.security.isLockEnabled) void state.lockApp()
            break
          case 'open_settings' as TrayActionType:
            if (!locked) state.setActiveView('settings')
            break
        }
      })
      if (typeof unsubTray === 'function') {
        unsubs.push(unsubTray)
      }
    }

    return () => {
      unsubs.forEach((fn) => fn())
    }
  }, [
    handleAlertTriggered,
    handleDbHealthChanged,
    handleLockStateChanged,
    handlePrivacyBlurChanged,
    handleQuotesUpdated,
    pushMcpApprovalRequest
  ])

  // Subscribe once per unlocked session to v1.5.0 real-time agent streaming & broker watcher events.
  // Automatically unsubscribes on unmount or immediately when the vault locks.
  useEffect(() => {
    const isLocked =
      security.isLocked || security.lockConfigState === 'lock_config_corrupted'
    if (isLocked || !bootstrapped) return
    const api = window.folioApi
    if (!api) return
    const unsubs: Array<() => void> = []
    if (typeof api.onAgentStreamEvent === 'function') {
      unsubs.push(api.onAgentStreamEvent(handleAgentStreamEvent))
    }
    if (typeof api.onLedgerMutated === 'function') {
      unsubs.push(api.onLedgerMutated((ev) => void handleLedgerMutated(ev)))
    }
    if (typeof api.onAgentUiCommand === 'function') {
      unsubs.push(api.onAgentUiCommand(handleAgentUiCommand))
    }
    if (typeof api.onAgentTakeoverState === 'function') {
      unsubs.push(api.onAgentTakeoverState(handleAgentTakeoverState))
    }
    if (typeof api.onRuntimeHealthEvent === 'function') {
      unsubs.push(api.onRuntimeHealthEvent(handleRuntimeHealthEvent))
    }
    if (typeof api.onBrokerDropFolderEvent === 'function') {
      unsubs.push(api.onBrokerDropFolderEvent(handleBrokerDropFolderEvent))
    }
    if (typeof api.onSchwabCallbackEvent === 'function') {
      unsubs.push(api.onSchwabCallbackEvent(handleSchwabCallbackEvent))
    }
    if (typeof api.onLanDraftReceived === 'function') {
      unsubs.push(
        api.onLanDraftReceived((event) => {
          handleLanDraftReceived(event)
          pushToast({
            tone: 'info',
            durationMs: 5500,
            title: t('mobileLan.draftReceivedToast', {
              count: Math.max(1, event.pendingReviewCount),
              defaultValue: 'Received {{count}} new mobile edit(s) awaiting review'
            }),
            description: t('mobileLan.draftReceivedHint', {
              defaultValue:
                'Review and explicitly confirm in Settings -> Sync before committing to your ledger.'
            }),
            actionLabel: t('mobileLan.reviewDraftsAction', { defaultValue: 'Review Drafts' }),
            onAction: () => openSettingsSection('sync')
          })
        })
      )
    }
    return () => {
      unsubs.forEach((fn) => fn())
    }
  }, [
    bootstrapped,
    handleAgentStreamEvent,
    handleAgentTakeoverState,
    handleAgentUiCommand,
    handleBrokerDropFolderEvent,
    handleLanDraftReceived,
    handleLedgerMutated,
    handleRuntimeHealthEvent,
    handleSchwabCallbackEvent,
    openSettingsSection,
    pushToast,
    security.isLocked,
    security.lockConfigState,
    t
  ])

  // Global privacy-safe renderer error telemetry (allowlisted error class tag + activeView ONLY)
  useEffect(() => {
    const onWindowError = (event: ErrorEvent) => {
      const activeView = useAppStore.getState().activeView
      void window.folioApi?.reportRendererError?.({
        code: classifySafeUiErrorTag(event.error),
        kind: 'renderer_ui_error',
        activeView
      })
    }
    const onUnhandledRejection = (event: PromiseRejectionEvent) => {
      const activeView = useAppStore.getState().activeView
      void window.folioApi?.reportRendererError?.({
        code: classifySafeUiErrorTag(event.reason),
        kind: 'renderer_ui_error',
        activeView
      })
    }
    window.addEventListener('error', onWindowError)
    window.addEventListener('unhandledrejection', onUnhandledRejection)
    return () => {
      window.removeEventListener('error', onWindowError)
      window.removeEventListener('unhandledrejection', onUnhandledRejection)
    }
  }, [])

  // Report throttled, sanitized UI runtime snapshot to main process UiControlBridge
  useEffect(() => {
    const isLocked =
      security.isLocked || security.lockConfigState === 'lock_config_corrupted'
    if (isLocked || !bootstrapped) return
    const timer = window.setTimeout(() => {
      const safeToastCodes = toasts.slice(-6).map((item) => `toast_${item.tone}`)
      void window.folioApi?.reportAgentUiState?.({
        activeView,
        activeModal: activeModal ?? null,
        aiDrawerOpen,
        selectedSymbol: instrumentDossierRequest?.symbol ?? null,
        viewScope,
        displayCurrency,
        hasBootstrapError: Boolean(bootstrapError),
        recentToastCodes: safeToastCodes
      })
    }, 150)
    return () => window.clearTimeout(timer)
  }, [
    activeModal,
    activeView,
    aiDrawerOpen,
    bootstrapError,
    bootstrapped,
    displayCurrency,
    instrumentDossierRequest?.symbol,
    security.isLocked,
    security.lockConfigState,
    toasts,
    viewScope
  ])

  // Sync Theme (follow-system with dark default fallback, or explicit light/dark), Accent Preset & Color Convention tokens on <html>
  useEffect(() => {
    const mqlDark = window.matchMedia('(prefers-color-scheme: dark)')
    const mqlLight = window.matchMedia('(prefers-color-scheme: light)')
    const applyTheme = () => {
      const effective: 'light' | 'dark' =
        themeMode === 'system'
          ? mqlDark.matches
            ? 'dark'
            : mqlLight.matches
              ? 'light'
              : DEFAULT_UI_THEME_FALLBACK
          : themeMode
      document.documentElement.dataset.theme = effective
      setResolvedTheme(effective)
    }
    applyTheme()
    mqlDark.addEventListener('change', applyTheme)
    mqlLight.addEventListener('change', applyTheme)
    return () => {
      mqlDark.removeEventListener('change', applyTheme)
      mqlLight.removeEventListener('change', applyTheme)
    }
  }, [themeMode, setResolvedTheme])

  useEffect(() => {
    applyThemePaletteToDocument(themePalette)
  }, [themePalette])

  useEffect(() => {
    applyDensityModeToDocument(densityMode)
  }, [densityMode])

  // A16: Sync adaptive market-hours polling interval preference with main process scheduler
  useEffect(() => {
    if (!bootstrapped || security.isLocked) return
    void window.gildstepMarket?.setAdaptivePollIntervalSec?.({
      intervalSec: uiPreferences.quoteRefreshIntervalSec
    })
  }, [bootstrapped, security.isLocked, uiPreferences.quoteRefreshIntervalSec])

  // C13 + Round 5 Batch 5: Push privacy-safe portfolio + live QDII summary to Windows System Tray
  useEffect(() => {
    if (!bootstrapped) return
    if (security.isLocked || security.privacyBlur) {
      void window.gildstepMarket?.updateTraySummary?.({
        totalText: '',
        todayPnlText: '',
        privacyBlur: true,
        qdiiEstimateText: null,
        qdiiSessionLabel: null
      })
      return
    }
    const summary = overview
    if (!summary) return
    const ccy = summary.baseCurrency
    const totalText = formatMoney(summary.totalAssetsBaseMinor, ccy, { showSymbol: true })
    const todayPnlText =
      summary.dailyChangeBaseMinor !== null && summary.dailyChangeBaseMinor !== undefined
        ? formatMoney(summary.dailyChangeBaseMinor, ccy, { showSymbol: true, showSign: true })
        : '—'
    const pushSummary = (qdiiEstimateText: string | null, qdiiSessionLabel: string | null) => {
      void window.gildstepMarket?.updateTraySummary?.({
        totalText,
        todayPnlText,
        privacyBlur: false,
        qdiiEstimateText,
        qdiiSessionLabel
      })
    }
    pushSummary(null, null)
    const r5 = window.gildstepRound5
    if (r5?.fetchOvernightQuotes) {
      const cacheKey = 'gildstep.trayOvernightTs'
      const nowMs = Date.now()
      const lastTs = Number(window.sessionStorage?.getItem(cacheKey) ?? '0')
      if (!Number.isFinite(lastTs) || nowMs - lastTs >= 300_000) {
        try {
          window.sessionStorage?.setItem(cacheKey, String(nowMs))
        } catch {
          // ignore storage quota errors
        }
        const timer = window.setTimeout(() => {
          void r5
            .fetchOvernightQuotes({ symbols: ['QQQ', 'SPY'] })
            .then((res) => {
              if (res && res.ok && res.data && res.data.qdiiOvernightReferenceBps !== null) {
                const bps = res.data.qdiiOvernightReferenceBps
                const estText = `${bps > 0 ? '+' : ''}${(bps / 100).toFixed(2)}%`
                const sess = res.data.quotes[0]?.sessionState ?? null
                pushSummary(estText, sess)
              }
            })
            .catch(() => {
              // keep immediate tray summary
            })
        }, 1800)
        return () => window.clearTimeout(timer)
      }
    }
  }, [bootstrapped, overview, security.isLocked, security.privacyBlur])

  // Round 5 Batch 5: Hydrate UI Customization Preferences from IPC on bootstrap
  useEffect(() => {
    if (!bootstrapped || security.isLocked) return
    const r5 = window.gildstepRound5
    if (!r5?.getUiCustomization) return
    void r5
      .getUiCustomization()
      .then((res) => {
        if (!res || !res.ok || !res.data) return
        const prefs = res.data
        const patch: Record<string, unknown> = {}
        if (Array.isArray(prefs.homeCardOrder) && prefs.homeCardOrder.length > 0) {
          patch.overviewModuleOrder = prefs.homeCardOrder
        }
        if (Array.isArray(prefs.hiddenHomeCards)) {
          patch.hiddenOverviewModules = prefs.hiddenHomeCards
        }
        if (typeof prefs.hideTrendCharts === 'boolean') {
          patch.hideTrendCharts = prefs.hideTrendCharts
        }
        const pinned = prefs.pinnedMarketTools ?? prefs.pinnedMarketModules
        if (Array.isArray(pinned) && pinned.length > 0) {
          patch.pinnedMarketTools = pinned
        }
        if (Object.keys(patch).length > 0) {
          useAppStore.getState().updateUiPreferences(patch)
        }
      })
      .catch(() => {
        // Keep localStorage UI preferences cleanly
      })
    void useAppStore.getState().loadAgentFeatureConfig()
  }, [bootstrapped, security.isLocked])

  useEffect(() => {
    document.documentElement.dataset.accentPreset = accentPreset
  }, [accentPreset])

  // B01 / Round 6 (#150): Auto-compact sidebar on narrow/150%-DPI/zoomed windows (< 1140px) without clobbering user preference
  useEffect(() => {
    const syncResponsiveSidebar = () => {
      if (typeof window === 'undefined') return
      if (window.innerWidth < 1140) {
        setSidebarCollapsed(true, { persist: false })
      } else {
        setSidebarCollapsed(loadStoredSidebarCollapsed(), { persist: false })
      }
    }
    syncResponsiveSidebar()
    window.addEventListener('resize', syncResponsiveSidebar)
    return () => window.removeEventListener('resize', syncResponsiveSidebar)
  }, [setSidebarCollapsed])

  useEffect(() => {
    window.folioApi?.setZoomFactor?.(uiZoomPct / 100)
  }, [uiZoomPct])

  useEffect(() => {
    document.documentElement.dataset.colorConvention = colorConvention
    document.documentElement.dataset.pnlColor = colorConvention
  }, [colorConvention])

  // Optional automatic privacy blur when desktop window loses focus
  useEffect(() => {
    if (!settings?.privacyBlurOnUnfocus) return
    const onBlur = () => {
      const state = useAppStore.getState()
      if (!state.security.privacyBlur && !state.security.isLocked) {
        void state.togglePrivacyBlur(true)
      }
    }
    window.addEventListener('blur', onBlur)
    return () => window.removeEventListener('blur', onBlur)
  }, [settings?.privacyBlurOnUnfocus])

  // Global desktop keyboard shortcuts: Ctrl+K, Ctrl+I, Ctrl+L, P, R, N
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const state = useAppStore.getState()
      const locked =
        state.security.isLocked || state.security.lockConfigState === 'lock_config_corrupted'
      if (locked) return

      const dbHealthy = !state.dbHealth || state.dbHealth.state === 'healthy'
      const key = e.key.toLowerCase()

      if ((e.ctrlKey || e.metaKey) && !e.altKey) {
        if (e.key === '=' || e.key === '+') {
          e.preventDefault()
          const idx = UI_ZOOM_PCT_OPTIONS.indexOf(state.uiZoomPct)
          const nextIdx = Math.min(UI_ZOOM_PCT_OPTIONS.length - 1, (idx === -1 ? 1 : idx) + 1)
          state.setUiZoomPct(UI_ZOOM_PCT_OPTIONS[nextIdx])
          return
        }
        if (e.key === '-' || e.key === '_') {
          e.preventDefault()
          const idx = UI_ZOOM_PCT_OPTIONS.indexOf(state.uiZoomPct)
          const nextIdx = Math.max(0, (idx === -1 ? 1 : idx) - 1)
          state.setUiZoomPct(UI_ZOOM_PCT_OPTIONS[nextIdx])
          return
        }
        if (e.key === '0' && !e.shiftKey) {
          e.preventDefault()
          state.setUiZoomPct(100)
          return
        }
      }

      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey) {
        if (key === 'k' && dbHealthy) {
          // Never clobber an open form/confirmation modal with Ctrl+K (B09)
          if (state.activeModal !== null && state.activeModal !== 'command_palette') {
            return
          }
          e.preventDefault()
          if (state.activeModal === 'command_palette') {
            state.closeModal()
          } else {
            state.openModal('command_palette')
          }
          return
        }
        if (key === 'i' && dbHealthy) {
          e.preventDefault()
          state.toggleAiDrawer()
          return
        }
        if (key === 'l' && state.security.isLockEnabled) {
          e.preventDefault()
          void state.lockApp()
          return
        }
        if (key === ',' && dbHealthy) {
          e.preventDefault()
          state.setActiveView('settings')
          return
        }
      }

      if (e.ctrlKey || e.metaKey || e.altKey) return
      if (isEditableElement(e.target)) return

      if (key === 'p') {
        e.preventDefault()
        void state.togglePrivacyBlur()
      } else if (key === 'r' && dbHealthy && state.activeModal === null) {
        e.preventDefault()
        void state.refreshQuotesNow()
      } else if (key === 'n' && dbHealthy && state.activeModal === null) {
        e.preventDefault()
        state.openModal('quick_transaction')
      }
    }

    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  // Gate 1: Device App Lock ALWAYS takes precedence over Recovery, Views & Modals (Spec §5.3).
  // Unmounts all views & modals completely on lock so zero draft form state can leak.
  if (security.isLocked || security.lockConfigState === 'lock_config_corrupted') {
    return <LockScreen />
  }

  // Gate 2: Read-Only DB Recovery Workbench whenever DB is not healthy (Spec §5.2)
  if (dbHealth && dbHealth.state !== 'healthy') {
    return (
      <>
        <RecoveryScreen />
        <ToastStack />
      </>
    )
  }

  // Gate 3: Startup IPC / Preload failure recovery screen (never leave an unexplained white screen)
  if (bootstrapError) {
    return (
      <BootstrapErrorScreen
        errorCode={bootstrapError}
        retrying={bootstrapping}
        onRetry={() => void bootstrap()}
      />
    )
  }

  // Wait for the saved locale and profile before showing any ledger content.
  if (!bootstrapped) return <ViewLoadingSkeleton />

  const ActiveViewComponent = views?.[activeView] ?? DEFAULT_VIEWS[activeView]

  return (
    <div
      key={`session-${security.sessionEpoch}-gen-${ledgerGeneration}`}
      className="flex h-full w-full flex-col overflow-hidden"
      style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--ink-primary)' }}
    >
      <TitleBar />
      <DemoSandboxBanner />
      <AppUpdateBanner />
      <BrokerDropFolderBanner />
      <AgentTakeoverHudBanner />

      <div className="flex min-h-0 flex-1 overflow-hidden">
        <Sidebar />
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          <WorkspaceContextHeader />
          <main className="min-w-0 flex-1 overflow-x-auto overflow-y-auto">
            <div
              key={activeView}
              className={`fv-view-enter min-h-full transition-opacity duration-150 ${
                viewTransitionReady ? 'opacity-100' : 'opacity-85'
              }`}
            >
              <Suspense fallback={<ViewLoadingSkeleton />}>
                <ActiveViewComponent
                  viewScope={viewScope}
                  groupScopeKey={groupScopeKey}
                  displayCurrency={displayCurrency}
                />
              </Suspense>
            </div>
          </main>
        </div>
      </div>

      <StatusBar />

      {/* Slide-out Local AI Copilot Drawer (mounted strictly while unlocked and toggled open) */}
      <Suspense fallback={null}>
        {aiDrawerOpen ? <AiCopilotDrawer /> : null}
      </Suspense>

      {/* Conditionally mount active modals strictly while unlocked so drafts unmount on close/lock */}
      <Suspense fallback={null}>
        {activeModal === 'command_palette' ? <CommandPaletteModal /> : null}
        {activeModal === 'quick_transaction' ? <TransactionModal /> : null}
        {activeModal === 'calibration' ? <CalibrationModal /> : null}
        {activeModal === 'quick_checkin' ? <QuickCheckinModal /> : null}
        {activeModal === 'recurring_obligation' ? <RecurringObligationModal /> : null}
        {activeModal === 'repayment' ? <RepaymentModal /> : null}
        {activeModal === 'csv_import' ? <CsvImportModal /> : null}
        {activeModal === 'backup' ? <BackupModal /> : null}
        {activeModal === 'share_card' ? <ShareCardModal /> : null}
        {activeModal === 'transfer_review' ? <TransferReviewModal /> : null}
        {activeModal === 'health_center' ? <HealthCenterModal /> : null}
        {activeModal === 'conflict_center' ? <ConflictCenterModal /> : null}
        {activeModal === 'tailscale_pairing' ? <TailscalePairingModal /> : null}
        {activeModal === 'gdrive_byo' ? <GoogleDriveByoModal /> : null}
        {activeModal === 'find_fund' ? <FindFundWizardModal /> : null}
        {activeModal === 'nl_quick_entry' ? <NlQuickEntryModal /> : null}
      </Suspense>
      {/* Keep AssetReviewDrawer in its own Suspense boundary so opening a lazy modal never suspends an open drawer */}
      <Suspense fallback={<DrawerLoadingSkeleton />}>
        {assetReviewAssetId || instrumentDossierRequest ? <AssetReviewDrawer /> : null}
      </Suspense>
      {renderModals ? renderModals() : null}

      <McpApprovalModal />
      <Suspense fallback={null}>
        <BrokerTradeApprovalModal />
        <OnboardingWizard />
        <AgentEnhancementOnboardingModal />
      </Suspense>

      <ToastStack />
    </div>
  )
}
