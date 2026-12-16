import { Suspense, lazy, useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Activity, ArrowRight, CreditCard, Globe, LineChart, Repeat, Scale, Target } from 'lucide-react'
import { useAppStore } from '../stores/useAppStore'
import type { ViewSlotProps } from '../App'
import { GoalsAndLimitsPanel } from '../components/v19/GoalsAndLimitsPanel'
import { DcaBacktestPanel } from '../components/wavec/DcaBacktestPanel'
import {
  QdiiQuotaBoardPanel,
  type QdiiQuotaItem
} from '../components/wavec/QdiiQuotaBoardPanel'
import { RecurringSipManagerPanel } from '../components/pro/RecurringSipManagerPanel'
import { PortfolioRiskBacktestPanel } from '../components/pro/PortfolioRiskBacktestPanel'

const ObligationsView = lazy(() =>
  import('./ObligationsView').then((m) => ({ default: m.ObligationsView }))
)

const QDII_QUOTA_ALERT_STORAGE_KEY = 'gildstep.qdiiQuotaAlertCodes.v1'

function loadAlertFundCodes(): string[] {
  try {
    const raw = window.localStorage.getItem(QDII_QUOTA_ALERT_STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : []
  } catch {
    return []
  }
}

export type PlanSubTabId =
  | 'goals'
  | 'auto_sip'
  | 'obligations'
  | 'dca_backtest'
  | 'risk_backtest'
  | 'qdii_quota'

export function PlanView({
  viewScope,
  groupScopeKey,
  displayCurrency,
  initialTab = 'goals'
}: ViewSlotProps & { initialTab?: PlanSubTabId }) {
  const { t } = useTranslation('v1')
  const setActiveView = useAppStore((s) => s.setActiveView)
  const pendingViewTab = useAppStore((s) => s.pendingViewTab)
  const consumePendingViewTab = useAppStore((s) => s.consumePendingViewTab)
  const privacyBlur = useAppStore((s) => s.security.privacyBlur)
  const settings = useAppStore((s) => s.settings)
  const positions = useAppStore((s) => s.positions)
  const [activeTab, setActiveTab] = useState<PlanSubTabId>(() => {
    if (pendingViewTab?.view === 'plan') {
      const target = pendingViewTab.tab as PlanSubTabId
      if (
        target === 'goals' ||
        target === 'auto_sip' ||
        target === 'obligations' ||
        target === 'dca_backtest' ||
        target === 'risk_backtest' ||
        target === 'qdii_quota'
      ) {
        return target
      }
    }
    return initialTab
  })
  const [quotaItems, setQuotaItems] = useState<QdiiQuotaItem[]>([])
  const [loadingQuotas, setLoadingQuotas] = useState(false)
  const [alertFundCodes, setAlertFundCodes] = useState<string[]>(() => loadAlertFundCodes())

  const baseCurrency = settings?.baseCurrency ?? 'CNY'
  const heldFundCodes = useMemo(
    () => positions.map((p) => p.asset.symbol.trim().toUpperCase()),
    [positions]
  )

  const loadQuotas = useCallback(async () => {
    const bridge = window.gildstepMarket
    if (!bridge || typeof bridge.fetchQdiiQuotaBoard !== 'function') return
    setLoadingQuotas(true)
    try {
      const res = await bridge.fetchQdiiQuotaBoard()
      if (res && res.ok && Array.isArray(res.data)) {
        setQuotaItems(res.data as QdiiQuotaItem[])
      }
    } finally {
      setLoadingQuotas(false)
    }
  }, [])

  useEffect(() => {
    if (pendingViewTab?.view !== 'plan') return
    const target = pendingViewTab.tab as PlanSubTabId
    if (
      target === 'goals' ||
      target === 'auto_sip' ||
      target === 'obligations' ||
      target === 'dca_backtest' ||
      target === 'risk_backtest' ||
      target === 'qdii_quota'
    ) {
      setActiveTab(target)
    }
    consumePendingViewTab()
  }, [consumePendingViewTab, pendingViewTab])

  useEffect(() => {
    if (activeTab === 'qdii_quota' && quotaItems.length === 0 && !loadingQuotas) {
      void loadQuotas()
    }
  }, [activeTab, loadQuotas, loadingQuotas, quotaItems.length])

  const toggleQuotaAlert = (fundCode: string) => {
    setAlertFundCodes((prev) => {
      const next = prev.includes(fundCode)
        ? prev.filter((c) => c !== fundCode)
        : [...prev, fundCode]
      try {
        window.localStorage.setItem(QDII_QUOTA_ALERT_STORAGE_KEY, JSON.stringify(next))
      } catch {
        // ignore storage errors
      }
      return next
    })
  }

  return (
    <div
      data-testid="plan-view"
      className="fv-page-container flex flex-col gap-4 px-4 py-4 lg:px-6 2xl:px-8"
    >
      {/* Header + Advanced Rebalance Entry (reachable even when Pro Mode is OFF) */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1
            className="m-0 text-[20px] font-semibold tracking-[-0.02em]"
            style={{ color: 'var(--ink-primary)' }}
          >
            {t('plan.title')}
          </h1>
          <p className="mt-0.5 mb-0 text-[12.5px]" style={{ color: 'var(--ink-muted)' }}>
            {t('plan.subtitle')}
          </p>
        </div>

        <button
          type="button"
          data-testid="plan-open-rebalance-btn"
          onClick={() => setActiveView('rebalance')}
          className="fv-btn"
        >
          <Scale size={14} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
          <span>{t('plan.openRebalance')}</span>
          <ArrowRight size={13} strokeWidth={1.9} />
        </button>
      </div>

      {/* Sub-Tabs: Goals & DCA | Bills & Obligations | DCA Backtest | QDII Quotas */}
      <div className="fv-segmented flex-wrap self-start">
        <button
          type="button"
          data-testid="plan-tab-goals"
          data-active={activeTab === 'goals' ? 'true' : 'false'}
          onClick={() => setActiveTab('goals')}
          className="fv-segmented-btn !h-7 !px-3 !text-[12px]"
        >
          <Target size={13} strokeWidth={1.85} />
          <span>{t('plan.tabGoals')}</span>
        </button>
        <button
          type="button"
          data-testid="plan-tab-obligations"
          data-active={activeTab === 'obligations' ? 'true' : 'false'}
          onClick={() => setActiveTab('obligations')}
          className="fv-segmented-btn !h-7 !px-3 !text-[12px]"
        >
          <CreditCard size={13} strokeWidth={1.85} />
          <span>{t('plan.tabObligations')}</span>
        </button>
        <button
          type="button"
          data-testid="plan-tab-dca-backtest"
          data-active={activeTab === 'dca_backtest' ? 'true' : 'false'}
          onClick={() => setActiveTab('dca_backtest')}
          className="fv-segmented-btn !h-7 !px-3 !text-[12px]"
        >
          <LineChart size={13} strokeWidth={1.85} />
          <span>{t('plan.tabDcaBacktest')}</span>
        </button>
        <button
          type="button"
          data-testid="plan-tab-auto-sip"
          data-active={activeTab === 'auto_sip' ? 'true' : 'false'}
          onClick={() => setActiveTab('auto_sip')}
          className="fv-segmented-btn !h-7 !px-3 !text-[12px]"
        >
          <Repeat size={13} strokeWidth={1.85} />
          <span>{t('r5b45.sip.title')}</span>
        </button>
        <button
          type="button"
          data-testid="plan-tab-risk-backtest"
          data-active={activeTab === 'risk_backtest' ? 'true' : 'false'}
          onClick={() => setActiveTab('risk_backtest')}
          className="fv-segmented-btn !h-7 !px-3 !text-[12px]"
        >
          <Activity size={13} strokeWidth={1.85} />
          <span>{t('r5b45.riskBacktest.title')}</span>
        </button>
        <button
          type="button"
          data-testid="plan-tab-qdii-quota"
          data-active={activeTab === 'qdii_quota' ? 'true' : 'false'}
          onClick={() => setActiveTab('qdii_quota')}
          className="fv-segmented-btn !h-7 !px-3 !text-[12px]"
        >
          <Globe size={13} strokeWidth={1.85} />
          <span>{t('plan.tabQdiiQuota')}</span>
        </button>
      </div>

      {activeTab === 'goals' ? (
        <GoalsAndLimitsPanel />
      ) : activeTab === 'auto_sip' ? (
        <RecurringSipManagerPanel />
      ) : activeTab === 'risk_backtest' ? (
        <PortfolioRiskBacktestPanel />
      ) : activeTab === 'dca_backtest' ? (
        <DcaBacktestPanel privacyBlur={privacyBlur} baseCurrency={baseCurrency} />
      ) : activeTab === 'qdii_quota' ? (
        <QdiiQuotaBoardPanel
          items={quotaItems}
          heldFundCodes={heldFundCodes}
          alertFundCodes={alertFundCodes}
          loading={loadingQuotas}
          privacyBlur={privacyBlur}
          onRefresh={() => void loadQuotas()}
          onToggleQuotaAlert={toggleQuotaAlert}
        />
      ) : (
        <Suspense fallback={<div className="fv-panel h-48 p-4" />}>
          <ObligationsView
            viewScope={viewScope}
            groupScopeKey={groupScopeKey}
            displayCurrency={displayCurrency}
          />
        </Suspense>
      )}
    </div>
  )
}
