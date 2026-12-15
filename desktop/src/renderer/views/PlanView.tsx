import { Suspense, lazy, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowRight, CreditCard, Scale, Target } from 'lucide-react'
import { useAppStore } from '../stores/useAppStore'
import type { ViewSlotProps } from '../App'
import { GoalsAndLimitsPanel } from '../components/v19/GoalsAndLimitsPanel'

const ObligationsView = lazy(() =>
  import('./ObligationsView').then((m) => ({ default: m.ObligationsView }))
)

export type PlanSubTabId = 'goals' | 'obligations'

export function PlanView({
  viewScope,
  groupScopeKey,
  displayCurrency,
  initialTab = 'goals'
}: ViewSlotProps & { initialTab?: PlanSubTabId }) {
  const { t } = useTranslation('v1')
  const setActiveView = useAppStore((s) => s.setActiveView)
  const [activeTab, setActiveTab] = useState<PlanSubTabId>(initialTab)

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

      {/* Sub-Tabs: Goals & DCA | Bills & Obligations */}
      <div className="fv-segmented self-start">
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
      </div>

      {activeTab === 'goals' ? (
        <GoalsAndLimitsPanel />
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
