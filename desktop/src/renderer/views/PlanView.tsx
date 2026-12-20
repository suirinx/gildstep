import { Suspense, lazy, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Activity, ArrowRight, CalendarClock, LineChart, Repeat, Scale, Target } from 'lucide-react'
import { useAppStore } from '../stores/useAppStore'
import type { ViewSlotProps } from '../App'
import { GoalsAndLimitsPanel } from '../components/v19/GoalsAndLimitsPanel'
import { DcaBacktestPanel } from '../components/wavec/DcaBacktestPanel'
import { RecurringSipManagerPanel } from '../components/pro/RecurringSipManagerPanel'
import { PortfolioRiskBacktestPanel } from '../components/pro/PortfolioRiskBacktestPanel'

const ObligationsView = lazy(() =>
  import('./ObligationsView').then((m) => ({ default: m.ObligationsView }))
)

export type PlanSubTabId =
  | 'goals'
  | 'auto_sip'
  | 'obligations'
  | 'dca_backtest'
  | 'risk_backtest'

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
  const [activeTab, setActiveTab] = useState<PlanSubTabId>(() => {
    if (pendingViewTab?.view === 'plan') {
      const target = pendingViewTab.tab as PlanSubTabId
      if (
        target === 'goals' ||
        target === 'auto_sip' ||
        target === 'obligations' ||
        target === 'dca_backtest' ||
        target === 'risk_backtest'
      ) {
        return target
      }
    }
    return initialTab
  })

  const baseCurrency = settings?.baseCurrency ?? 'CNY'

  useEffect(() => {
    if (pendingViewTab?.view !== 'plan') return
    const target = pendingViewTab.tab as PlanSubTabId
    if (
      target === 'goals' ||
      target === 'auto_sip' ||
      target === 'obligations' ||
      target === 'dca_backtest' ||
      target === 'risk_backtest'
    ) {
      setActiveTab(target)
    }
    consumePendingViewTab()
  }, [consumePendingViewTab, pendingViewTab])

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

      {/* Sub-Tabs: Goals & DCA | Bills & Obligations | DCA Backtest | Auto-SIP | Risk Backtest */}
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
          <CalendarClock size={13} strokeWidth={1.85} />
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
      </div>

      {activeTab === 'goals' ? (
        <GoalsAndLimitsPanel />
      ) : activeTab === 'auto_sip' ? (
        <RecurringSipManagerPanel />
      ) : activeTab === 'risk_backtest' ? (
        <PortfolioRiskBacktestPanel />
      ) : activeTab === 'dca_backtest' ? (
        <DcaBacktestPanel privacyBlur={privacyBlur} baseCurrency={baseCurrency} />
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
