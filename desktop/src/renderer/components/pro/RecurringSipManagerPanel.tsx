import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { CheckCircle2, Plus, RefreshCw, Target, Trash2 } from 'lucide-react'
import { toMinorUnits } from '@shared/engine/money'
import type { RecurringSipPlanRecord } from '@shared/schemas/round5Contracts'
import type { SipSettlementBatchSummaryDto } from '@shared/schemas/round5PreloadTypes'
import type { CurrencyCode } from '@shared/types/domain'
import { formatMoney } from '../../i18n'
import { useAppStore } from '../../stores/useAppStore'
import { Badge } from '../common/Badge'
import { MaskedValue } from '../common/MaskedValue'

export interface RecurringSipManagerPanelProps {
  initialPlans?: readonly RecurringSipPlanRecord[]
  privacyBlurOverride?: boolean
}

export function RecurringSipManagerPanel({
  initialPlans,
  privacyBlurOverride
}: RecurringSipManagerPanelProps) {
  const { t } = useTranslation('v1')
  const positions = useAppStore((s) => s.positions)
  const accounts = useAppStore((s) => s.accounts)
  const settings = useAppStore((s) => s.settings)
  const openModal = useAppStore((s) => s.openModal)
  const storePrivacyBlur = useAppStore((s) => s.security.privacyBlur)

  const privacyBlur = privacyBlurOverride ?? storePrivacyBlur
  const baseCurrency: CurrencyCode = settings?.baseCurrency ?? 'CNY'

  const [plans, setPlans] = useState<RecurringSipPlanRecord[]>(() =>
    initialPlans ? [...initialPlans] : []
  )
  const [loading, setLoading] = useState(false)
  const [creating, setCreating] = useState(false)
  const [selectedAssetId, setSelectedAssetId] = useState<string>(() => {
    if (typeof window !== 'undefined') {
      try {
        const prefillSym = window.sessionStorage.getItem('gildstep.sipPrefillSymbol')
        if (prefillSym) {
          const hit = positions.find(
            (p) => p.asset.symbol.trim().toUpperCase() === prefillSym.trim().toUpperCase()
          )
          if (hit) return hit.assetId
        }
      } catch {
        // ignore storage errors
      }
    }
    return positions[0]?.assetId ?? ''
  })
  const [amountMajor, setAmountMajor] = useState('500')
  const [formError, setFormError] = useState<string | null>(null)
  const [frequency, setFrequency] = useState<
    'DAILY_TRADING_DAY' | 'weekly' | 'biweekly' | 'monthly'
  >('DAILY_TRADING_DAY')
  const [autoPostOnNav, setAutoPostOnNav] = useState(true)
  const [lastSettlement, setLastSettlement] = useState<SipSettlementBatchSummaryDto | null>(null)

  useEffect(() => {
    if (selectedAssetId || positions.length === 0) return
    setSelectedAssetId(positions[0].assetId)
  }, [positions, selectedAssetId])

  const loadPlans = useCallback(async () => {
    const r5 = typeof window !== 'undefined' ? window.gildstepRound5 : undefined
    if (!r5?.listSipPlans) return
    setLoading(true)
    try {
      const res = await r5.listSipPlans()
      if (res && res.ok && Array.isArray(res.data)) {
        setPlans(res.data)
      }
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!initialPlans) {
      void loadPlans()
    }
  }, [initialPlans, loadPlans])

  const kpis = useMemo(() => {
    const active = plans.filter((p) => p.active)
    const dailyPlannedMinor = active
      .filter((p) => p.frequency === 'DAILY_TRADING_DAY')
      .reduce((acc, p) => acc + p.amountMinor, 0)
    const autoPostCount = active.filter((p) => p.autoPostOnNav).length
    return {
      dailyPlannedMinor,
      activeCount: active.length,
      autoPostCount
    }
  }, [plans])

  const handleSavePlan = async () => {
    setFormError(null)
    const matchedPos = positions.find((p) => p.assetId === selectedAssetId)
    if (!matchedPos) {
      setFormError(t('r6.sip.needHoldingFirst'))
      return
    }
    const targetCurrency: CurrencyCode = matchedPos.asset.currency ?? baseCurrency
    let amountMinor = 0
    try {
      amountMinor = toMinorUnits(amountMajor.trim(), targetCurrency)
    } catch {
      setFormError(t('r6.sip.invalidAmount'))
      return
    }
    if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) {
      setFormError(t('r6.sip.invalidAmount'))
      return
    }
    const accountId = matchedPos.asset.accountId || accounts[0]?.id
    if (!accountId) {
      setFormError(t('r6.sip.needHoldingFirst'))
      return
    }
    const r5 = typeof window !== 'undefined' ? window.gildstepRound5 : undefined
    const nextRunDate = new Date().toISOString().slice(0, 10)
    if (r5?.upsertSipPlan) {
      const res = await r5.upsertSipPlan({
        assetId: matchedPos.assetId,
        accountId,
        amountMinor,
        currency: targetCurrency,
        frequency,
        nextRunDate,
        active: true,
        autoPostOnNav
      })
      if (res && res.ok && res.data) {
        setPlans((prev) => [res.data, ...prev.filter((p) => p.id !== res.data.id)])
        setCreating(false)
      } else if (res && !res.ok) {
        setFormError(res.message)
      }
    }
  }

  const handleDeletePlan = async (planId: string) => {
    setPlans((prev) => prev.filter((p) => p.id !== planId))
    const r5 = typeof window !== 'undefined' ? window.gildstepRound5 : undefined
    if (r5?.deleteSipPlan) {
      await r5.deleteSipPlan({ planId })
    }
  }

  const handleSettleDue = async () => {
    const r5 = typeof window !== 'undefined' ? window.gildstepRound5 : undefined
    if (!r5?.settleDueSipPlans) return
    const asOfDate = new Date().toISOString().slice(0, 10)
    const officialNavs = positions
      .filter((p) => p.marketPriceScaled && p.marketPriceScaled > 0 && (p.navDate || p.quoteAt))
      .map((p) => ({
        assetId: p.assetId,
        navDate: (p.navDate ?? p.quoteAt)!.slice(0, 10),
        navScaled: p.marketPriceScaled!,
        currency: p.asset.currency,
        isOfficialNav: p.asset.market === 'CN_OTC_FUND' || p.priceSource === 'eastmoney_otc_nav',
        dataQuality: 'CONFIRMED' as const
      }))
    const res = await r5.settleDueSipPlans({
      asOfDate,
      officialNavs,
      dryRun: false
    })
    if (res && res.ok && res.data) {
      setLastSettlement(res.data)
      void loadPlans()
    }
  }

  const freqLabel = (f: RecurringSipPlanRecord['frequency']): string => {
    switch (f) {
      case 'DAILY_TRADING_DAY':
        return t('r5b45.sip.freqDaily')
      case 'weekly':
        return t('r5b45.sip.freqWeekly')
      case 'biweekly':
        return t('r5b45.sip.freqBiweekly')
      default:
        return t('r5b45.sip.freqMonthly')
    }
  }

  return (
    <section data-testid="recurring-sip-manager-panel" className="fv-panel flex flex-col gap-3.5 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="m-0 flex items-center gap-2 text-[14px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
            <Target size={16} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
            <span>{t('r5b45.sip.title')}</span>
          </h2>
          <p className="mt-0.5 mb-0 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
            {t('r5b45.sip.subtitle')}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            data-testid="sip-settle-due-btn"
            onClick={() => void handleSettleDue()}
            className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
          >
            <CheckCircle2 size={12.5} />
            <span>{t('r5b45.sip.settleDueBtn')}</span>
          </button>
          <button
            type="button"
            data-testid="sip-new-plan-btn"
            onClick={() => setCreating((v) => !v)}
            className="fv-btn fv-btn-primary !h-7 !px-2.5 !text-[11.5px]"
          >
            <Plus size={12.5} />
            <span>{t('r5b45.sip.newPlanBtn')}</span>
          </button>
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadPlans()}
            className="fv-icon-btn !h-7 !w-7"
          >
            <RefreshCw size={12} className={loading ? 'animate-spin' : ''} />
          </button>
        </div>
      </div>

      {/* 3 KPIs */}
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
        <div className="rounded-[8px] border p-3" style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}>
          <div className="text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>{t('r5b45.sip.kpiDailyPlan')}</div>
          <div className="mt-1 font-mono text-[15px] font-semibold tabular-nums" style={{ color: 'var(--ink-primary)' }}>
            <MaskedValue value={formatMoney(kpis.dailyPlannedMinor, baseCurrency)} forceMask={privacyBlur} />
          </div>
        </div>
        <div className="rounded-[8px] border p-3" style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}>
          <div className="text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>{t('r5b45.sip.kpiActivePlans')}</div>
          <div className="mt-1 font-mono text-[15px] font-semibold tabular-nums" style={{ color: 'var(--accent)' }}>
            {kpis.activeCount}
          </div>
        </div>
        <div className="rounded-[8px] border p-3" style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}>
          <div className="text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>{t('r5b45.sip.kpiAutoPost')}</div>
          <div className="mt-1 font-mono text-[15px] font-semibold tabular-nums" style={{ color: 'var(--ink-primary)' }}>
            {kpis.autoPostCount}
          </div>
        </div>
      </div>

      {lastSettlement ? (
        <div data-testid="sip-settle-result" className="rounded-[6px] border px-3 py-1.5 text-[11.5px]" style={{ backgroundColor: 'var(--status-ok-soft)', borderColor: 'var(--status-ok-border)', color: 'var(--status-ok)' }}>
          {t('r6.sip.settledBatchSummary', {
            settled: String(lastSettlement.settledCount),
            waiting: String(lastSettlement.waitingNavCount),
            skipped: String(lastSettlement.skippedCount),
            failed: String(lastSettlement.failedCount)
          })}
        </div>
      ) : null}

      {creating ? (
        positions.length === 0 ? (
          <div
            data-testid="sip-no-holdings-guard"
            className="flex flex-wrap items-center justify-between gap-2 rounded-[8px] border p-3 text-[12px]"
            style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)', color: 'var(--ink-secondary)' }}
          >
            <span>{t('r6.sip.needHoldingFirst')}</span>
            <button
              type="button"
              onClick={() => openModal('find_fund', { initialTab: 'search' })}
              className="fv-btn fv-btn-primary !h-7 !px-2.5 !text-[11.5px]"
            >
              <Plus size={12} />
              <span>{t('r5b23.composition.findFundBtn')}</span>
            </button>
          </div>
        ) : (
          <div data-testid="sip-create-form" className="grid grid-cols-1 gap-2.5 rounded-[8px] border p-3 sm:grid-cols-3" style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}>
            <select
              data-testid="sip-asset-select"
              value={selectedAssetId}
              onChange={(e) => setSelectedAssetId(e.target.value)}
              className="fv-select !h-8 !text-[12px]"
            >
              {positions.map((p) => (
                <option key={p.assetId} value={p.assetId}>
                  {p.asset.symbol} · {p.asset.name}
                </option>
              ))}
            </select>

            <select
              value={frequency}
              onChange={(e) =>
                setFrequency(e.target.value as 'DAILY_TRADING_DAY' | 'weekly' | 'biweekly' | 'monthly')
              }
              className="fv-select !h-8 !text-[12px]"
            >
              <option value="DAILY_TRADING_DAY">{t('r5b45.sip.freqDaily')}</option>
              <option value="weekly">{t('r5b45.sip.freqWeekly')}</option>
              <option value="biweekly">{t('r5b45.sip.freqBiweekly')}</option>
              <option value="monthly">{t('r5b45.sip.freqMonthly')}</option>
            </select>

            <input
              type={privacyBlur ? 'password' : 'number'}
              data-testid="sip-amount-input"
              value={amountMajor}
              onChange={(e) => setAmountMajor(e.target.value)}
              className="fv-input !h-8 !text-[12px]"
            />

            <label className="flex items-center gap-2 text-[12px] sm:col-span-2" style={{ color: 'var(--ink-primary)' }}>
              <input
                type="checkbox"
                checked={autoPostOnNav}
                onChange={(e) => setAutoPostOnNav(e.target.checked)}
                className="h-3.5 w-3.5 accent-[var(--accent)]"
              />
              <span>{t('r5b45.sip.autoPostLabel')}</span>
            </label>

            <button
              type="button"
              data-testid="sip-save-plan-btn"
              onClick={() => void handleSavePlan()}
              className="fv-btn fv-btn-primary !h-8"
            >
              {t('r5b45.sip.savePlanBtn')}
            </button>

            {formError ? (
              <div className="text-[11.5px] sm:col-span-3" style={{ color: 'var(--status-danger)' }}>
                {formError}
              </div>
            ) : null}
          </div>
        )
      ) : null}

      {plans.length === 0 ? (
        <div className="rounded-[8px] border border-dashed px-4 py-6 text-center text-[12px]" style={{ borderColor: 'var(--border-hairline)', color: 'var(--ink-muted)' }}>
          {t('r5b45.sip.emptyPlans')}
        </div>
      ) : (
        <div className="divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
          {plans.map((plan) => {
            const matchedPos = positions.find((p) => p.assetId === plan.assetId)
            const sym = matchedPos?.asset.symbol.toUpperCase() ?? plan.assetId

            return (
              <div
                key={plan.id}
                data-testid={`sip-plan-row-${plan.id}`}
                className="flex flex-wrap items-center justify-between gap-2 py-2.5"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5 text-[12.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                    <span className="font-mono" style={{ color: 'var(--accent)' }}>{sym}</span>
                    <Badge tone="neutral">{freqLabel(plan.frequency)}</Badge>
                    {plan.autoPostOnNav ? (
                      <Badge tone="ok">{t('r5b45.sip.kpiAutoPost')}</Badge>
                    ) : null}
                  </div>
                  <div className="mt-0.5 text-[11px] font-mono" style={{ color: 'var(--ink-muted)' }}>
                    Next: {plan.nextRunDate}
                    {plan.lastSettledNavDate ? ` · Settled: ${plan.lastSettledNavDate}` : ''}
                  </div>
                </div>

                <div className="flex items-center gap-2 font-mono tabular-nums">
                  <span className="text-[13px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                    <MaskedValue
                      value={formatMoney(plan.amountMinor, plan.currency as CurrencyCode)}
                      forceMask={privacyBlur}
                    />
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleDeletePlan(plan.id)}
                    aria-label={t('r5b45.sip.deletePlanBtn')}
                    className="fv-icon-btn !h-6 !w-6"
                    style={{ color: 'var(--status-danger)' }}
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}
