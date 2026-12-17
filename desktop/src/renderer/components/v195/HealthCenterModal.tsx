import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  CheckCircle2,
  EyeOff,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Stethoscope,
  Wrench
} from 'lucide-react'
import type {
  AgentDiagnoseDataHealthResult,
  CurrencyCode,
  HealthCenterCategory,
  HealthCenterIssue,
  HealthCenterSeverity,
  Market
} from '@shared/types/domain'
import { toScaledPrice } from '@shared/engine/money'
import { formatMoney, useLedgerText } from '../../i18n'
import { useAppStore } from '../../stores/useAppStore'
import { Badge } from '../common/Badge'
import { Dialog } from '../common/Dialog'
import { EmptyState } from '../common/EmptyState'

export type HealthCenterTabId = 'all' | HealthCenterCategory | 'dismissed'

export interface HealthCenterModalProps {
  open?: boolean
  onClose?: () => void
  initialTab?: HealthCenterTabId
}

const HEALTH_ISSUE_FALLBACKS: Record<string, string> = {
  'healthCenter.issue.missingPrice.title': 'Missing quote for {{symbol}}',
  'healthCenter.issue.missingPrice.message':
    '{{name}} ({{symbol}}) has no cached price yet; refresh quotes or set a manual price.',
  'healthCenter.issue.stalePrice.title': 'Stale quote for {{symbol}}',
  'healthCenter.issue.stalePrice.message':
    '{{name}} ({{symbol}}) quote is {{days}} day(s) old; refresh quotes to update valuation.',
  'healthCenter.issue.missingFx.title': 'Missing FX rate for {{pair}}',
  'healthCenter.issue.missingFx.message':
    'No active FX rate for {{pair}}; multi-currency valuation for {{currency}} is incomplete.',
  'healthCenter.issue.staleFx.title': 'Stale FX rate for {{pair}}',
  'healthCenter.issue.staleFx.message':
    'FX rate {{pair}} is {{days}} day(s) old; refresh FX rates for accurate base conversion.',
  'healthCenter.issue.unmatchedTransfer.title':
    'Unmatched transfer: {{fromAccount}} -> {{toAccount}}',
  'healthCenter.issue.unmatchedTransfer.message':
    'Detected {{amountDisplay}} ({{dayGap}}d gap, {{confidenceScore}}% match) that may distort net external cashflow.',
  'healthCenter.issue.negativeCash.title': 'Negative cash balance in {{accountName}}',
  'healthCenter.issue.negativeCash.message':
    '{{accountName}} ({{currency}}) shows {{balanceDisplay}}; check for missing deposits or linked trades.',
  'healthCenter.issue.cashDiscrepancy.title': 'Cash checkpoint discrepancy in {{accountName}}',
  'healthCenter.issue.cashDiscrepancy.message':
    '{{accountName}} ({{currency}}) differs from latest checkpoint by {{discrepancyDisplay}}.',
  'healthCenter.issue.archivedAccountBalance.title': 'Archived account retains balance: {{accountName}}',
  'healthCenter.issue.archivedAccountBalance.message':
    'Archived account {{accountName}} still has a non-zero {{currency}} balance.',
  'healthCenter.issue.xray.single_holding_concentration.title': 'High single-holding concentration',
  'healthCenter.issue.xray.single_holding_concentration.message':
    'Largest single holding weight is {{metricDisplay}}.',
  'healthCenter.issue.xray.single_currency_concentration.title': 'High single-currency exposure',
  'healthCenter.issue.xray.single_currency_concentration.message':
    'Largest currency exposure is {{metricDisplay}}.',
  'healthCenter.issue.xray.cash_buffer_30d.title': '30-day cash buffer below target',
  'healthCenter.issue.xray.cash_buffer_30d.message':
    'Current 30-day obligation coverage is {{metricDisplay}}.',
  'healthCenter.issue.xray.missing_fx_rates.title': 'Missing FX rates in X-Ray',
  'healthCenter.issue.xray.missing_fx_rates.message':
    'Missing FX rates affecting {{metricDisplay}} currency pair(s).',
  'healthCenter.issue.xray.stale_quotes.title': 'Stale quotes detected in X-Ray',
  'healthCenter.issue.xray.stale_quotes.message':
    'Stale valuation detected on {{metricDisplay}} holding(s).',
  'healthCenter.issue.xray.high_fee_drag.title': 'Elevated fee & tax drag',
  'healthCenter.issue.xray.high_fee_drag.message':
    'Estimated friction drag is {{metricDisplay}}.',
  'healthCenter.issue.xray.wash_sale_risk.title': 'Potential wash-sale overlap',
  'healthCenter.issue.xray.wash_sale_risk.message':
    'Flagged {{metricDisplay}} potential wash-sale event(s).',
  'healthCenter.issue.xray.upcoming_obligations_pressure.title': 'Upcoming obligation cash pressure',
  'healthCenter.issue.xray.upcoming_obligations_pressure.message':
    'Upcoming obligations represent {{metricDisplay}} of liquid cash.',
  'healthCenter.issue.duplicateImport.title': 'Possible duplicate entry for {{symbol}}',
  'healthCenter.issue.duplicateImport.message':
    'Found {{count}} identical trades on {{date}} for {{symbol}}. Check ledger to remove unintended duplicates.',
  'healthCenter.issue.unconfirmedCorporateAction.title':
    'Unconfirmed split or dividend ({{exDate}})',
  'healthCenter.issue.unconfirmedCorporateAction.message':
    'A pending corporate action ({{actionType}}) on {{exDate}} awaits your confirmation.',
  'healthCenter.issue.pendingOtcFundNav.title': 'Pending OTC fund NAV for {{symbol}}',
  'healthCenter.issue.pendingOtcFundNav.message':
    '{{name}} ({{symbol}}) has {{amountDisplay}} awaiting official confirmed NAV before shares are booked.',
  'healthCenter.issue.missingCostBasis.title': 'Missing cost basis for {{symbol}}',
  'healthCenter.issue.missingCostBasis.message':
    '{{name}} ({{symbol}}) has active shares without a recorded cost basis. Add cost to see accurate gains.',
  'healthCenter.issue.syncConflicts.title': '{{count}} sync conflict(s) need your review',
  'healthCenter.issue.syncConflicts.message':
    'Changes from multiple devices conflicted on {{count}} item(s). Review and pick which version to keep.',
  'healthCenter.issue.incompleteBackup.title': 'Local backup is overdue or missing',
  'healthCenter.issue.incompleteBackup.message':
    'No recent verified local backup was found. Create an encrypted .gsbackup copy to protect your ledger.',
  'healthCenter.issue.databaseAnomaly.title': 'Ledger database integrity warning',
  'healthCenter.issue.databaseAnomaly.message':
    'Detected a storage or integrity anomaly. Writes are protected; open Recovery or Diagnostics to inspect safely.'
}

export const HEALTH_CENTER_11_CHECKLIST_META = [
  { id: 'missing_price', key: 'v1:healthChecklist.missing_price' },
  { id: 'stale_fx', key: 'v1:healthChecklist.stale_fx' },
  { id: 'balance_mismatch', key: 'v1:healthChecklist.balance_mismatch' },
  { id: 'duplicate_import', key: 'v1:healthChecklist.duplicate_import' },
  { id: 'unpaired_transfer', key: 'v1:healthChecklist.unpaired_transfer' },
  { id: 'unconfirmed_corporate_action', key: 'v1:healthChecklist.unconfirmed_corporate_action' },
  { id: 'pending_otc_fund_nav', key: 'v1:healthChecklist.pending_otc_fund_nav' },
  { id: 'missing_cost_basis', key: 'v1:healthChecklist.missing_cost_basis' },
  { id: 'sync_conflicts', key: 'v1:healthChecklist.sync_conflicts' },
  { id: 'incomplete_backup', key: 'v1:healthChecklist.incomplete_backup' },
  { id: 'database_anomaly', key: 'v1:healthChecklist.database_anomaly' }
] as const

export type HealthChecklistItemId = (typeof HEALTH_CENTER_11_CHECKLIST_META)[number]['id']

/**
 * Pure P0 matcher aligning all 11 Health Center checklist pills with exact backend
 * issue ID prefixes (`prices:missing:`, `prices:stale:`, `fx:missing:`, `fx:stale:`,
 * `transfers:unmatched:`, `accounts:negative_cash:`, `accounts:discrepancy:`,
 * `accounts:archived_balance:`) plus legacy prefixes so real alerts never show green `ok`.
 */
export function matchesHealthChecklistItem(
  checkId: HealthChecklistItemId,
  issue: HealthCenterIssue
): boolean {
  if (issue.dismissed) return false
  if (issue.params?.checkKind === checkId || issue.id.includes(checkId)) return true
  switch (checkId) {
    case 'missing_price':
      return (
        issue.id.startsWith('prices:missing:') ||
        issue.id.startsWith('prices:stale:') ||
        issue.id.startsWith('missing_price:') ||
        issue.id.startsWith('stale_price:') ||
        issue.titleKey === 'healthCenter.issue.missingPrice.title' ||
        issue.titleKey === 'healthCenter.issue.stalePrice.title'
      )
    case 'stale_fx':
      return (
        issue.id.startsWith('fx:missing:') ||
        issue.id.startsWith('fx:stale:') ||
        issue.id.startsWith('missing_fx:') ||
        issue.id.startsWith('stale_fx:') ||
        issue.titleKey === 'healthCenter.issue.missingFx.title' ||
        issue.titleKey === 'healthCenter.issue.staleFx.title'
      )
    case 'balance_mismatch':
      return (
        issue.id.startsWith('accounts:negative_cash:') ||
        issue.id.startsWith('accounts:discrepancy:') ||
        issue.id.startsWith('accounts:archived_balance:') ||
        issue.id.startsWith('negative_cash:') ||
        issue.id.startsWith('cash_discrepancy:') ||
        issue.id.startsWith('archived_account_balance:')
      )
    case 'unpaired_transfer':
      return (
        issue.id.startsWith('transfers:unmatched:') ||
        issue.id.startsWith('unmatched_transfer:')
      )
    case 'duplicate_import':
      return (
        issue.id.startsWith('import:duplicate:') ||
        issue.titleKey === 'healthCenter.issue.duplicateImport.title'
      )
    case 'unconfirmed_corporate_action':
      return (
        issue.id.startsWith('corp:unconfirmed:') ||
        issue.titleKey === 'healthCenter.issue.unconfirmedCorporateAction.title'
      )
    case 'pending_otc_fund_nav':
      return (
        issue.id.startsWith('fund:pending_nav:') ||
        issue.titleKey === 'healthCenter.issue.pendingOtcFundNav.title'
      )
    case 'missing_cost_basis':
      return (
        issue.id.startsWith('cost:missing:') ||
        issue.titleKey === 'healthCenter.issue.missingCostBasis.title'
      )
    case 'sync_conflicts':
      return issue.id.startsWith('sync:conflicts')
    case 'incomplete_backup':
      return issue.id.startsWith('backup:')
    case 'database_anomaly':
      return issue.id.startsWith('db:anomaly')
  }
}

function severityDotColor(severity: HealthCenterSeverity): string {
  if (severity === 'critical') return 'var(--status-danger)'
  if (severity === 'warn') return 'var(--status-warn)'
  return 'var(--accent)'
}

export function HealthCenterModal({
  open: openProp,
  onClose,
  initialTab = 'all'
}: HealthCenterModalProps) {
  const { t, i18n } = useTranslation('shell')
  const ledgerText = useLedgerText()
  const activeModal = useAppStore((s) => s.activeModal)
  const closeModal = useAppStore((s) => s.closeModal)
  const privacyBlur = useAppStore((s) => s.security.privacyBlur)
  const healthCenter = useAppStore((s) => s.healthCenter)
  const loadingHealthCenter = useAppStore((s) => s.loadingHealthCenter)
  const refreshingQuotes = useAppStore((s) => s.refreshingQuotes)
  const loadHealthCenter = useAppStore((s) => s.loadHealthCenter)
  const loadWorkbenchData = useAppStore((s) => s.loadWorkbenchData)
  const dismissHealthIssue = useAppStore((s) => s.dismissHealthIssue)
  const restoreHealthIssue = useAppStore((s) => s.restoreHealthIssue)
  const refreshQuotesNow = useAppStore((s) => s.refreshQuotesNow)
  const openModal = useAppStore((s) => s.openModal)
  const openDataDoctor = useAppStore((s) => s.openDataDoctor)
  const navigateToViewTab = useAppStore((s) => s.navigateToViewTab)
  const pushToast = useAppStore((s) => s.pushToast)
  const agentFeatureConfig = useAppStore((s) => s.agentFeatureConfig)

  const isOpen = openProp ?? activeModal === 'health_center'
  const handleClose = onClose ?? closeModal

  const [activeTab, setActiveTab] = useState<HealthCenterTabId>(initialTab)
  const [busyIssueId, setBusyIssueId] = useState<string | null>(null)
  const [manualPriceInputs, setManualPriceInputs] = useState<Record<string, string>>({})
  const [savingManualIssueId, setSavingManualIssueId] = useState<string | null>(null)
  const [agentDiagnosing, setAgentDiagnosing] = useState(false)
  const [agentDiagnosis, setAgentDiagnosis] = useState<AgentDiagnoseDataHealthResult | null>(null)
  const wasOpenRef = useRef(false)

  const agentDiagnoseEnabled =
    agentFeatureConfig.enhancementsEnabled && agentFeatureConfig.toggles.dataHealthRootCauseDiagnosis

  useEffect(() => {
    const wasOpen = wasOpenRef.current
    wasOpenRef.current = isOpen
    if (!isOpen || wasOpen) return
    setActiveTab(initialTab)
    void loadHealthCenter()
  }, [initialTab, isOpen, loadHealthCenter])

  const allIssues = healthCenter?.issues ?? []
  const filteredIssues = useMemo(() => {
    if (activeTab === 'dismissed') {
      return allIssues.filter((issue) => issue.dismissed)
    }
    const activeOnly = allIssues.filter((issue) => !issue.dismissed)
    if (activeTab === 'all') return activeOnly
    return activeOnly.filter((issue) => issue.category === activeTab)
  }, [activeTab, allIssues])

  const categoryLabel = (category: HealthCenterCategory): string => {
    switch (category) {
      case 'prices':
        return t('healthCenter.tabPrices', { defaultValue: 'Prices' })
      case 'fx':
        return t('healthCenter.tabFx', { defaultValue: 'FX' })
      case 'transfers':
        return t('healthCenter.tabTransfers', { defaultValue: 'Transfers' })
      case 'accounts':
        return t('healthCenter.tabAccounts', { defaultValue: 'Accounts' })
      case 'xray':
        return t('healthCenter.tabXray', { defaultValue: 'X-Ray' })
    }
  }

  const tabs: ReadonlyArray<{ id: HealthCenterTabId; label: string; count: number }> = [
    {
      id: 'all',
      label: t('healthCenter.tabAll', { defaultValue: 'All' }),
      count: healthCenter?.totalActiveCount ?? 0
    },
    {
      id: 'prices',
      label: t('healthCenter.tabPrices', { defaultValue: 'Prices' }),
      count: healthCenter?.countsByCategory.prices ?? 0
    },
    {
      id: 'fx',
      label: t('healthCenter.tabFx', { defaultValue: 'FX' }),
      count: healthCenter?.countsByCategory.fx ?? 0
    },
    {
      id: 'transfers',
      label: t('healthCenter.tabTransfers', { defaultValue: 'Transfers' }),
      count: healthCenter?.countsByCategory.transfers ?? 0
    },
    {
      id: 'accounts',
      label: t('healthCenter.tabAccounts', { defaultValue: 'Accounts' }),
      count: healthCenter?.countsByCategory.accounts ?? 0
    },
    {
      id: 'xray',
      label: t('healthCenter.tabXray', { defaultValue: 'X-Ray' }),
      count: healthCenter?.countsByCategory.xray ?? 0
    },
    {
      id: 'dismissed',
      label: t('healthCenter.tabDismissed', { defaultValue: 'Dismissed' }),
      count: healthCenter?.dismissedCount ?? 0
    }
  ]

  const formatIssueParams = (issue: HealthCenterIssue): Record<string, string | number> => {
    const raw = issue.params ?? {}
    const cur = (typeof raw.currency === 'string' ? raw.currency : 'CNY') as CurrencyCode
    const sanitized: Record<string, string | number> = { ...raw }

    if (typeof raw.accountName === 'string') {
      sanitized.accountName = privacyBlur ? '••••••' : ledgerText(raw.accountName)
    }
    if (typeof raw.fromAccount === 'string') {
      sanitized.fromAccount = privacyBlur ? '••••••' : ledgerText(raw.fromAccount)
    }
    if (typeof raw.toAccount === 'string') {
      sanitized.toAccount = privacyBlur ? '••••••' : ledgerText(raw.toAccount)
    }
    if (typeof raw.amountMinor === 'number') {
      sanitized.amountDisplay = privacyBlur ? '••••••' : formatMoney(raw.amountMinor, cur)
    }
    if (typeof raw.balanceMinor === 'number') {
      sanitized.balanceDisplay = privacyBlur ? '••••••' : formatMoney(raw.balanceMinor, cur)
    }
    if (typeof raw.discrepancyMinor === 'number') {
      sanitized.discrepancyDisplay = privacyBlur
        ? '••••••'
        : formatMoney(raw.discrepancyMinor, cur, { showSign: true })
    }
    return sanitized
  }

  const fixActionLabel = (issue: HealthCenterIssue): string => {
    switch (issue.fixAction.type) {
      case 'refresh_quotes':
        return t('healthCenter.fixRefreshQuotes', { defaultValue: 'Refresh Quotes' })
      case 'refresh_fx':
        return t('healthCenter.fixRefreshFx', { defaultValue: 'Refresh FX' })
      case 'open_transfer_review':
        return t('healthCenter.fixReviewTransfers', { defaultValue: 'Review Transfers' })
      case 'open_accounts':
        return t('healthCenter.fixOpenAccounts', { defaultValue: 'Inspect Account' })
      case 'open_xray':
        return t('healthCenter.fixOpenXray', { defaultValue: 'Open X-Ray' })
      default:
        return t('healthCenter.fixInspect', { defaultValue: 'Fix Now' })
    }
  }

  const handleRunFix = async (issue: HealthCenterIssue) => {
    const action = issue.fixAction
    if (issue.id.startsWith('cost:missing:') || issue.titleKey === 'healthCenter.issue.missingCostBasis.title') {
      openModal('calibration')
      return
    }
    if (
      issue.id.startsWith('fund:pending_nav:') ||
      issue.titleKey === 'healthCenter.issue.pendingOtcFundNav.title' ||
      issue.titleKey === 'healthCenter.issue.unconfirmedCorporateAction.title'
    ) {
      handleClose()
      navigateToViewTab('holdings', 'positions')
      return
    }
    if (
      issue.id.startsWith('import:duplicate:') ||
      issue.titleKey === 'healthCenter.issue.duplicateImport.title'
    ) {
      handleClose()
      navigateToViewTab('holdings', 'activities')
      return
    }
    switch (action.type) {
      case 'refresh_quotes':
      case 'refresh_fx':
        await refreshQuotesNow()
        await loadHealthCenter()
        break
      case 'open_transfer_review':
        openModal('transfer_review')
        break
      case 'open_xray':
        handleClose()
        navigateToViewTab(action.targetView ?? 'rebalance', action.targetTab ?? 'xray')
        break
      case 'open_accounts':
        handleClose()
        navigateToViewTab(action.targetView ?? 'holdings', action.targetTab ?? 'accounts')
        break
      case 'open_settings':
        if (issue.id === 'sync:conflicts:open') {
          openModal('conflict_center')
          break
        }
        if (issue.id === 'backup:stale_or_missing') {
          openModal('backup')
          break
        }
        handleClose()
        navigateToViewTab(action.targetView ?? 'settings', action.targetTab ?? 'doctor')
        break
      case 'navigate':
        handleClose()
        navigateToViewTab(action.targetView ?? 'settings', action.targetTab ?? 'doctor')
        break
    }
  }

  const handleDismiss = async (issueId: string) => {
    if (busyIssueId) return
    setBusyIssueId(issueId)
    try {
      await dismissHealthIssue(issueId)
    } finally {
      setBusyIssueId(null)
    }
  }

  const handleRestore = async (issueId: string) => {
    if (busyIssueId) return
    setBusyIssueId(issueId)
    try {
      await restoreHealthIssue(issueId)
    } finally {
      setBusyIssueId(null)
    }
  }

  const handleSaveManualPrice = async (issue: HealthCenterIssue) => {
    const rawStr = (manualPriceInputs[issue.id] ?? '').trim()
    const symbol = typeof issue.params?.symbol === 'string' ? issue.params.symbol.trim() : ''
    if (!symbol || !rawStr) return
    let priceScaled: number
    try {
      priceScaled = toScaledPrice(rawStr)
      if (!Number.isFinite(priceScaled) || priceScaled <= 0) throw new Error('invalid')
    } catch {
      pushToast({ tone: 'warn', title: t('v1:r7.health.manualPriceInvalid') })
      return
    }
    const currency = (
      typeof issue.params?.currency === 'string' ? issue.params.currency : 'CNY'
    ) as CurrencyCode
    const market = typeof issue.params?.market === 'string' ? (issue.params.market as Market) : undefined
    const api = typeof window !== 'undefined' ? window.folioApi : undefined
    if (!api || typeof api.setManualPriceBySymbol !== 'function') return

    setSavingManualIssueId(issue.id)
    try {
      const res = await api.setManualPriceBySymbol({
        symbol,
        market,
        priceScaled,
        currency
      })
      if (res && res.ok) {
        setManualPriceInputs((prev) => ({ ...prev, [issue.id]: '' }))
        pushToast({ tone: 'ok', title: t('v1:r7.health.manualPriceSaved', { symbol }) })
        await Promise.all([loadHealthCenter(), loadWorkbenchData()])
      } else if (res && !res.ok) {
        pushToast({ tone: 'danger', title: res.message })
      }
    } finally {
      setSavingManualIssueId(null)
    }
  }

  const handleRunAgentDiagnosis = async () => {
    const api = typeof window !== 'undefined' ? window.folioApi : undefined
    if (!api || typeof api.diagnoseDataHealth !== 'function' || agentDiagnosing) return
    const active = allIssues.filter((i) => !i.dismissed)
    if (active.length === 0) return
    setAgentDiagnosing(true)
    try {
      const res = await api.diagnoseDataHealth({
        issues: active.slice(0, 20).map((issue) => ({
          code: issue.id,
          symbol: typeof issue.params?.symbol === 'string' ? issue.params.symbol : null,
          market: typeof issue.params?.market === 'string' ? issue.params.market : null,
          severity:
            issue.severity === 'critical'
              ? 'error'
              : issue.severity === 'warn'
                ? 'warning'
                : 'info'
        })),
        locale: i18n.language === 'en' ? 'en' : 'zh-CN'
      })
      if (res && res.ok) {
        setAgentDiagnosis(res.data)
      } else if (res && !res.ok) {
        pushToast({ tone: 'warn', title: res.message })
      }
    } finally {
      setAgentDiagnosing(false)
    }
  }

  return (
    <Dialog
      open={isOpen}
      onClose={handleClose}
      title={t('healthCenter.title', { defaultValue: 'Data & Portfolio Health Center' })}
      description={t('healthCenter.description', {
        defaultValue:
          'Unified actionable checklist across market prices, FX rates, unmatched transfers, accounts, and Portfolio X-Ray.'
      })}
      widthClass="max-w-[740px]"
      footer={
        <div className="flex w-full flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            data-testid="health-center-open-doctor-btn"
            onClick={() => {
              handleClose()
              openDataDoctor()
            }}
            className="fv-btn"
          >
            <Stethoscope size={13} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
            <span>
              {t('healthCenter.openSystemDoctorBtn', {
                defaultValue: 'System Diagnostics (Data Doctor)'
              })}
            </span>
          </button>

          <button type="button" onClick={handleClose} className="fv-btn fv-btn-primary">
            {t('window.close')}
          </button>
        </div>
      }
    >
      <div data-testid="health-center-modal" className="flex flex-col gap-3.5">
        {/* Summary & Rescan Bar */}
        <div
          className="flex flex-wrap items-center justify-between gap-2.5 rounded-[var(--radius-md)] border px-3.5 py-2.5"
          style={{
            backgroundColor: 'var(--bg-subtle)',
            borderColor: 'var(--border-hairline)'
          }}
        >
          <div className="flex flex-wrap items-center gap-2 text-[12px]">
            <ShieldCheck size={14} strokeWidth={1.9} style={{ color: 'var(--accent)' }} />
            <span className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
              {t('healthCenter.activeSummary', {
                count: healthCenter?.totalActiveCount ?? 0,
                defaultValue: '{{count}} active issue(s)'
              })}
            </span>
            {(healthCenter?.criticalCount ?? 0) > 0 ? (
              <Badge tone="danger">
                {t('healthCenter.criticalBadge', {
                  count: healthCenter?.criticalCount ?? 0,
                  defaultValue: '{{count}} critical'
                })}
              </Badge>
            ) : null}
            {(healthCenter?.warnCount ?? 0) > 0 ? (
              <Badge tone="warn">
                {t('healthCenter.warnBadge', {
                  count: healthCenter?.warnCount ?? 0,
                  defaultValue: '{{count}} warning'
                })}
              </Badge>
            ) : null}
            {(healthCenter?.dismissedCount ?? 0) > 0 ? (
              <Badge tone="neutral">
                {t('healthCenter.dismissedBadge', {
                  count: healthCenter?.dismissedCount ?? 0,
                  defaultValue: '{{count}} dismissed'
                })}
              </Badge>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {agentDiagnoseEnabled && (healthCenter?.totalActiveCount ?? 0) > 0 ? (
              <button
                type="button"
                data-testid="health-center-agent-diagnose-btn"
                disabled={agentDiagnosing}
                onClick={() => void handleRunAgentDiagnosis()}
                className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
                style={{
                  borderColor: 'var(--accent-border)',
                  backgroundColor: 'var(--accent-soft)',
                  color: 'var(--accent)'
                }}
              >
                <Sparkles size={12} strokeWidth={1.85} />
                <span>
                  {agentDiagnosing
                    ? t('v1:r7.health.agentDiagnosing')
                    : t('v1:r7.health.agentDiagnoseBtn')}
                </span>
              </button>
            ) : null}
            <button
              type="button"
              data-testid="health-center-refresh-btn"
              disabled={loadingHealthCenter}
              onClick={() => void loadHealthCenter()}
              className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
            >
              <RefreshCw
                size={12}
                strokeWidth={1.85}
                className={loadingHealthCenter ? 'fv-spin' : ''}
              />
              <span>
                {loadingHealthCenter
                  ? t('healthCenter.refreshingBtn', { defaultValue: 'Checking…' })
                  : t('healthCenter.refreshBtn', { defaultValue: 'Re-check' })}
              </span>
            </button>
          </div>
        </div>

        {agentDiagnosis ? (
          <div
            data-testid="health-center-agent-diagnosis-card"
            className="flex flex-col gap-2 rounded-[var(--radius-md)] border px-3.5 py-2.5 text-[12px]"
            style={{
              backgroundColor: 'var(--accent-soft)',
              borderColor: 'var(--accent-border)',
              color: 'var(--ink-primary)'
            }}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 font-semibold" style={{ color: 'var(--accent)' }}>
                <Sparkles size={13} />
                <span>{t('v1:r7.health.agentDiagnosisTitle')}</span>
              </span>
              <Badge tone="neutral">{agentDiagnosis.providerUsed}</Badge>
            </div>
            <p className="m-0 text-[12px] leading-relaxed">
              {i18n.language === 'en' ? agentDiagnosis.summaryEn : agentDiagnosis.summaryZh}
            </p>
            {agentDiagnosis.remediationSteps.length > 0 ? (
              <ul className="m-0 list-disc space-y-0.5 pl-4 text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                {agentDiagnosis.remediationSteps.map((step, idx) => (
                  <li key={idx}>{step}</li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}

        {/* 11-Item Everyday Health Checklist Overview */}
        <section
          data-testid="health-center-11-checklist"
          className="grid grid-cols-2 gap-1.5 rounded-[var(--radius-md)] border p-2.5 sm:grid-cols-3 lg:grid-cols-4"
          style={{
            backgroundColor: 'var(--bg-subtle)',
            borderColor: 'var(--border-hairline)'
          }}
        >
          {HEALTH_CENTER_11_CHECKLIST_META.map((item) => {
            const hasActiveMatch = allIssues.some((issue) =>
              matchesHealthChecklistItem(item.id, issue)
            )
            return (
              <div
                key={item.id}
                data-testid={`health-check-pill-${item.id}`}
                data-status={hasActiveMatch ? 'warn' : 'ok'}
                className="flex items-center gap-1.5 rounded-[5px] border px-2 py-1 text-[11px]"
                style={{
                  backgroundColor: hasActiveMatch ? 'var(--status-warn-soft)' : 'var(--bg-surface)',
                  borderColor: hasActiveMatch ? 'var(--status-warn-border)' : 'var(--border-hairline)',
                  color: hasActiveMatch ? 'var(--status-warn)' : 'var(--ink-secondary)'
                }}
              >
                <span
                  aria-hidden="true"
                  className="h-1.5 w-1.5 shrink-0 rounded-full"
                  style={{
                    backgroundColor: hasActiveMatch ? 'var(--status-warn)' : 'var(--status-ok)'
                  }}
                />
                <span className="truncate">{t(item.key)}</span>
              </div>
            )
          })}
        </section>

        {/* Category Filter Tabs */}
        <div
          role="tablist"
          aria-label={t('healthCenter.tabsAria', { defaultValue: 'Health issue categories' })}
          className="fv-segmented flex flex-wrap gap-0.5"
        >
          {tabs.map((tab) => {
            const active = activeTab === tab.id
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                data-testid={`health-center-tab-${tab.id}`}
                aria-selected={active}
                data-active={active ? 'true' : undefined}
                onClick={() => setActiveTab(tab.id)}
                className="fv-segmented-btn !h-7 !px-2.5 !text-[11.5px]"
              >
                <span>{tab.label}</span>
                {tab.count > 0 ? (
                  <span
                    className="ml-1 rounded-full px-1.5 py-[1px] font-mono-num text-[10px]"
                    style={{
                      backgroundColor: active ? 'var(--accent-soft)' : 'var(--bg-surface)',
                      color: active ? 'var(--accent)' : 'var(--ink-muted)'
                    }}
                  >
                    {tab.count}
                  </span>
                ) : null}
              </button>
            )
          })}
        </div>

        {/* Issue List */}
        {filteredIssues.length === 0 ? (
          <div className="py-5">
            <EmptyState
              compact
              icon={<CheckCircle2 size={20} strokeWidth={1.75} style={{ color: 'var(--status-ok)' }} />}
              title={
                activeTab === 'dismissed'
                  ? t('healthCenter.emptyDismissedTitle', {
                      defaultValue: 'No dismissed issues'
                    })
                  : t('healthCenter.emptyAllClearTitle', {
                      defaultValue: 'Everything looks healthy'
                    })
              }
              description={
                activeTab === 'dismissed'
                  ? t('healthCenter.emptyDismissedDesc', {
                      defaultValue: 'Issues you dismiss will appear here and can be restored anytime.'
                    })
                  : t('healthCenter.emptyAllClearDesc', {
                      defaultValue:
                        'Quotes, FX rates, account balances, transfers, and X-Ray checks have no unresolved alerts in this category.'
                    })
              }
            />
          </div>
        ) : (
          <div className="space-y-2">
            {filteredIssues.map((issue) => {
              const safeParams = formatIssueParams(issue)
              const titleText = t(issue.titleKey, {
                ...safeParams,
                defaultValue: HEALTH_ISSUE_FALLBACKS[issue.titleKey] ?? issue.titleKey
              })
              const messageText = t(issue.messageKey, {
                ...safeParams,
                defaultValue: HEALTH_ISSUE_FALLBACKS[issue.messageKey] ?? issue.messageKey
              })
              const isBusy = busyIssueId === issue.id || loadingHealthCenter
              return (
                <div
                  key={issue.id}
                  data-testid={`health-issue-row-${issue.id}`}
                  data-severity={issue.severity}
                  data-category={issue.category}
                  className="flex flex-wrap items-start justify-between gap-3 rounded-[var(--radius-md)] border p-3"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--border-hairline)'
                  }}
                >
                  <div className="flex min-w-0 flex-1 items-start gap-2.5">
                    <span
                      aria-hidden="true"
                      className="mt-1.5 h-2 w-2 shrink-0 rounded-full"
                      style={{ backgroundColor: severityDotColor(issue.severity) }}
                    />
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className="text-[12.5px] font-semibold"
                          style={{ color: 'var(--ink-primary)' }}
                        >
                          {titleText}
                        </span>
                        <Badge tone="neutral">{categoryLabel(issue.category)}</Badge>
                        {issue.params.days !== undefined ? (
                          <Badge tone="warn">
                            {t('healthCenter.daysCountBadge', {
                              days: issue.params.days,
                              defaultValue: '{{days}}d'
                            })}
                          </Badge>
                        ) : null}
                      </div>
                      <p
                        className="m-0 text-[11.5px] leading-relaxed"
                        style={{ color: 'var(--ink-secondary)' }}
                      >
                        {messageText}
                      </p>
                      {!issue.dismissed &&
                      typeof issue.params?.symbol === 'string' &&
                      (issue.id.startsWith('prices:missing:') ||
                        issue.id.startsWith('prices:stale:') ||
                        issue.id.startsWith('missing_price:') ||
                        issue.titleKey === 'healthCenter.issue.missingPrice.title') ? (
                        <div
                          data-testid={`health-manual-price-row-${issue.id}`}
                          className="mt-1.5 flex flex-wrap items-center gap-1.5"
                        >
                          <input
                            type="text"
                            inputMode="decimal"
                            data-testid={`health-manual-price-input-${issue.id}`}
                            aria-label={t('v1:r7.health.manualPriceLabel')}
                            value={manualPriceInputs[issue.id] ?? ''}
                            onChange={(e) =>
                              setManualPriceInputs((prev) => ({
                                ...prev,
                                [issue.id]: e.target.value
                              }))
                            }
                            placeholder={t('v1:r7.health.manualPricePlaceholder', {
                              currency:
                                typeof issue.params?.currency === 'string'
                                  ? issue.params.currency
                                  : 'CNY'
                            })}
                            className="fv-input !h-7 !w-[148px] font-mono-num !text-[11.5px]"
                          />
                          <button
                            type="button"
                            data-testid={`health-manual-price-save-${issue.id}`}
                            disabled={
                              savingManualIssueId === issue.id ||
                              !(manualPriceInputs[issue.id] ?? '').trim()
                            }
                            onClick={() => void handleSaveManualPrice(issue)}
                            className="fv-btn !h-7 !px-2.5 !text-[11px]"
                          >
                            {savingManualIssueId === issue.id
                              ? t('v1:r7.health.manualPriceSaving')
                              : t('v1:r7.health.manualPriceSaveBtn')}
                          </button>
                        </div>
                      ) : null}
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    {!issue.dismissed ? (
                      <>
                        <button
                          type="button"
                          data-testid={`health-issue-fix-${issue.id}`}
                          disabled={
                            isBusy ||
                            (refreshingQuotes &&
                              (issue.fixAction.type === 'refresh_quotes' ||
                                issue.fixAction.type === 'refresh_fx'))
                          }
                          onClick={() => void handleRunFix(issue)}
                          className="fv-btn fv-btn-primary !h-7 !px-2.5 !text-[11.5px]"
                        >
                          <Wrench size={11.5} strokeWidth={1.85} />
                          <span>{fixActionLabel(issue)}</span>
                        </button>
                        <button
                          type="button"
                          data-testid={`health-issue-dismiss-${issue.id}`}
                          disabled={isBusy}
                          onClick={() => void handleDismiss(issue.id)}
                          className="fv-btn fv-btn-ghost !h-7 !px-2 !text-[11.5px]"
                        >
                          <EyeOff size={11.5} strokeWidth={1.8} />
                          <span>{t('healthCenter.dismissBtn', { defaultValue: 'Dismiss' })}</span>
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        data-testid={`health-issue-restore-${issue.id}`}
                        disabled={isBusy}
                        onClick={() => void handleRestore(issue.id)}
                        className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
                      >
                        <RotateCcw size={11.5} strokeWidth={1.85} />
                        <span>{t('healthCenter.restoreBtn', { defaultValue: 'Restore' })}</span>
                      </button>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>
    </Dialog>
  )
}
