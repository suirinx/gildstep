import { Suspense, lazy, useEffect, useMemo, useState } from 'react'
import {
  ArrowRight,
  CalendarDays,
  Info,
  Layers,
  RefreshCw,
  TrendingUp
} from 'lucide-react'
import { resolveFxRateMicros } from '@shared/engine/accounting'
import { FX_SCALE } from '@shared/engine/money'
import type { ViewScope } from '@shared/types/domain'
import { formatMoney } from '../i18n'
import { useAppStore } from '../stores/useAppStore'
import type { ViewSlotProps } from '../App'
import { Badge } from '../components/common/Badge'
import { EmptyState } from '../components/common/EmptyState'
import { MaskedValue } from '../components/common/MaskedValue'
import { evaluateXirrDisplayEligibility } from '../components/onboarding/overlapCalibration'
import { ReturnCalendarPanel } from '../components/v194/ReturnCalendarPanel'
import { useInViewport } from '../hooks/useViewportAndVisibility'

const AnnualAttributionPanel = lazy(() =>
  import('../components/v16/AnnualAttributionPanel').then((m) => ({
    default: m.AnnualAttributionPanel
  }))
)

export interface PlainAttributionWaterfall {
  netContributionsMinor: number
  priceChangeMinor: number
  dividendsInterestMinor: number
  fxImpactMinor: number
  feesTaxesMinor: number
  trueNetProfitMinor: number
  hasMissingPrices: boolean
}

export function ReturnsView({ viewScope, groupScopeKey, displayCurrency }: ViewSlotProps) {
  const locale = useAppStore((s) => s.localeState.resolvedLocale)
  const isZh = locale === 'zh-CN'
  const setViewScope = useAppStore((s) => s.setViewScope)
  const setActiveView = useAppStore((s) => s.setActiveView)
  const openModal = useAppStore((s) => s.openModal)
  const settings = useAppStore((s) => s.settings)
  const accounts = useAppStore((s) => s.accounts)
  const positions = useAppStore((s) => s.positions)
  const fxRates = useAppStore((s) => s.fxRates)
  const annualAttributionReport = useAppStore((s) => s.annualAttributionReport)
  const loadAnnualAttribution = useAppStore((s) => s.loadAnnualAttribution)
  const loadOverview = useAppStore((s) => s.loadOverview)

  const [activeTab, setActiveTab] = useState<'waterfall' | 'calendar' | 'annual'>('waterfall')
  const [refreshing, setRefreshing] = useState(false)
  const { ref: chartContainerRef, inViewport: chartInViewport } = useInViewport<HTMLDivElement>()

  const baseCurrency = settings?.baseCurrency ?? 'CNY'
  const currentYear = new Date().getFullYear()

  useEffect(() => {
    void loadAnnualAttribution({
      period: currentYear,
      scope: viewScope,
      groupScopeKey
    })
  }, [currentYear, groupScopeKey, loadAnnualAttribution, viewScope])

  const displayFxInfo = useMemo(() => {
    if (displayCurrency === baseCurrency) {
      return { rateMicros: FX_SCALE, missing: false }
    }
    const fxMap = new Map(fxRates.map((r) => [r.pair, r]))
    const micros = resolveFxRateMicros(baseCurrency, displayCurrency, fxMap)
    if (micros !== null && micros > 0) {
      return { rateMicros: micros, missing: false }
    }
    return { rateMicros: FX_SCALE, missing: true }
  }, [baseCurrency, displayCurrency, fxRates])

  const xirrEligibility = useMemo(() => {
    const modes = accounts
      .filter((a) => !a.archived)
      .map((a) => a.defaultTrackingMode ?? 'transactions_full')
    return evaluateXirrDisplayEligibility({ trackingModes: modes })
  }, [accounts])

  const waterfall = useMemo<PlainAttributionWaterfall>(() => {
    const report = annualAttributionReport
    const netContributionsMinor = report?.netExternalFlowMinor ?? 0
    const priceChangeMinor = report?.marketPriceContributionMinor ?? 0
    const dividendsInterestMinor = report?.dividendInterestMinor ?? 0
    const fxImpactMinor = report?.fxCurrencyContributionMinor ?? 0
    const feesTaxesMinor = Math.abs(report?.feesAndWithholdingTaxMinor ?? 0)
    const trueNetProfitMinor =
      priceChangeMinor + dividendsInterestMinor + fxImpactMinor - feesTaxesMinor
    const hasMissingPrices = positions.some((p) => p.missingPrice)
    return {
      netContributionsMinor,
      priceChangeMinor,
      dividendsInterestMinor,
      fxImpactMinor,
      feesTaxesMinor,
      trueNetProfitMinor,
      hasMissingPrices
    }
  }, [annualAttributionReport, positions])

  const handleRefresh = async () => {
    setRefreshing(true)
    try {
      await Promise.all([
        loadAnnualAttribution({ period: currentYear, scope: viewScope, groupScopeKey }),
        loadOverview()
      ])
    } finally {
      setRefreshing(false)
    }
  }

  const formatSigned = (minor: number): string => {
    const raw = formatMoney(Math.abs(minor), baseCurrency)
    if (minor > 0) return `+${raw}`
    if (minor < 0) return `-${raw}`
    return raw
  }

  const waterfallSteps = [
    {
      id: 'contributions',
      labelZh: '新增投入（净转入）',
      labelEn: 'Net Contributions',
      minor: waterfall.netContributionsMinor,
      tone: 'var(--ink-primary)'
    },
    {
      id: 'price',
      labelZh: '+ 价格涨跌',
      labelEn: '+ Price Change',
      minor: waterfall.priceChangeMinor,
      tone: waterfall.priceChangeMinor >= 0 ? 'var(--pnl-up)' : 'var(--pnl-down)'
    },
    {
      id: 'dividends',
      labelZh: '+ 分红与利息',
      labelEn: '+ Dividends & Interest',
      minor: waterfall.dividendsInterestMinor,
      tone: 'var(--pnl-up)'
    },
    {
      id: 'fx',
      labelZh: '+ 汇率影响',
      labelEn: '+ FX Impact',
      minor: waterfall.fxImpactMinor,
      tone: waterfall.fxImpactMinor >= 0 ? 'var(--pnl-up)' : 'var(--pnl-down)'
    },
    {
      id: 'fees',
      labelZh: '− 费用与税费',
      labelEn: '− Fees & Taxes',
      minor: -waterfall.feesTaxesMinor,
      tone: 'var(--status-warn)'
    }
  ]

  return (
    <div
      data-testid="returns-view"
      className="fv-page-container flex flex-col gap-4 px-4 py-4 lg:px-6 2xl:px-8"
    >
      {/* Header + Dual Scope Toggle (Investment Assets vs Personal Net Worth) */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1
            className="m-0 text-[20px] font-semibold tracking-[-0.02em]"
            style={{ color: 'var(--ink-primary)' }}
          >
            {isZh ? '收益与归因' : 'Returns & Attribution'}
          </h1>
          <p className="mt-0.5 mb-0 text-[12.5px]" style={{ color: 'var(--ink-muted)' }}>
            {isZh
              ? '看清新增投入、价格涨跌、分红、汇率与费用，区分你真正赚到的钱。'
              : 'Break down contributions, price gains, dividends, FX, and fees to see your true profit.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            role="radiogroup"
            aria-label={isZh ? '收益统计口径' : 'Return scope'}
            data-testid="returns-scope-toggle"
            className="fv-segmented"
          >
            {(['investment', 'net_worth'] as readonly ViewScope[]).map((scope) => {
              const active = viewScope === scope
              return (
                <button
                  key={scope}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  data-testid={`returns-scope-${scope}`}
                  data-active={active ? 'true' : 'false'}
                  onClick={() => setViewScope(scope)}
                  className="fv-segmented-btn !h-7 !px-3 !text-[12px]"
                >
                  {scope === 'investment'
                    ? isZh
                      ? '投资资产'
                      : 'Investment Assets'
                    : isZh
                      ? '个人净资产'
                      : 'Personal Net Worth'}
                </button>
              )
            })}
          </div>

          <button
            type="button"
            disabled={refreshing}
            onClick={() => void handleRefresh()}
            className="fv-btn !h-8"
          >
            <RefreshCw size={13} strokeWidth={1.85} className={refreshing ? 'fv-spin' : ''} />
            <span>{isZh ? '刷新' : 'Refresh'}</span>
          </button>
        </div>
      </div>

      {/* Sub-Tabs */}
      <div className="fv-segmented self-start">
        <button
          type="button"
          data-testid="returns-tab-waterfall"
          data-active={activeTab === 'waterfall' ? 'true' : 'false'}
          onClick={() => setActiveTab('waterfall')}
          className="fv-segmented-btn !h-7 !px-3 !text-[12px]"
        >
          <TrendingUp size={13} strokeWidth={1.85} />
          <span>{isZh ? '白话收益归因' : 'Return Waterfall'}</span>
        </button>
        <button
          type="button"
          data-testid="returns-tab-calendar"
          data-active={activeTab === 'calendar' ? 'true' : 'false'}
          onClick={() => setActiveTab('calendar')}
          className="fv-segmented-btn !h-7 !px-3 !text-[12px]"
        >
          <CalendarDays size={13} strokeWidth={1.85} />
          <span>{isZh ? '每日收益日历' : 'PnL Calendar'}</span>
        </button>
        <button
          type="button"
          data-testid="returns-tab-annual"
          data-active={activeTab === 'annual' ? 'true' : 'false'}
          onClick={() => setActiveTab('annual')}
          className="fv-segmented-btn !h-7 !px-3 !text-[12px]"
        >
          <Layers size={13} strokeWidth={1.85} />
          <span>{isZh ? '年度明细分析' : 'Annual Breakdown'}</span>
        </button>
      </div>

      {/* XIRR Eligibility Notice when Cash Flows Incomplete */}
      {!xirrEligibility.showXirr ? (
        <div
          data-testid="returns-xirr-hidden-notice"
          className="flex items-start gap-2.5 rounded-[var(--radius-md)] border px-3.5 py-2.5 text-[12px]"
          style={{
            backgroundColor: 'var(--bg-subtle)',
            borderColor: 'var(--border-hairline)',
            color: 'var(--ink-secondary)'
          }}
        >
          <Info size={14} strokeWidth={1.85} className="mt-0.5 shrink-0" style={{ color: 'var(--accent)' }} />
          <span>
            {isZh
              ? '当前包含“按持仓记录”或“按余额记录”账户，现金流历史尚不完整，已自动隐藏 XIRR 年化收益率以避免误导；待补全完整交易流水后将自动展示。'
              : 'Some accounts use Holdings Snapshot or Balance Only tracking with incomplete cash-flow history. XIRR is hidden automatically to avoid misleading figures.'}
          </span>
        </div>
      ) : null}

      {accounts.length === 0 && positions.length === 0 ? (
        <EmptyState
          icon={<TrendingUp size={22} strokeWidth={1.75} />}
          title={isZh ? '暂无收益归因数据' : 'No Return Data Yet'}
          description={
            isZh
              ? '记录第一笔持仓或交易后，这里将自动拆解价格涨跌、分红、汇率与费用影响。'
              : 'Record your first holding or transaction to see price, dividend, FX, and fee attribution.'
          }
          action={
            <button
              type="button"
              onClick={() => openModal('quick_transaction')}
              className="fv-btn fv-btn-primary"
            >
              <span>{isZh ? '记一笔' : 'Record Entry'}</span>
            </button>
          }
        />
      ) : activeTab === 'waterfall' ? (
        <section
          data-testid="returns-attribution-waterfall"
          className="fv-panel flex flex-col gap-4 p-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="m-0 text-[15px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                {isZh ? '真实赚到的钱 · 白话归因拆解' : 'Plain-Language Return Attribution'}
              </h2>
              <p className="mt-0.5 mb-0 text-[12px]" style={{ color: 'var(--ink-muted)' }}>
                {isZh
                  ? '新增投入 + 价格涨跌 + 分红利息 + 汇率影响 − 费用税费 = 真实收益'
                  : 'Contributions + Price + Dividends + FX − Fees & Taxes = True Profit'}
              </p>
            </div>
            <div className="flex items-center gap-2">
              {waterfall.hasMissingPrices ? (
                <Badge tone="warn">
                  {isZh ? '部分标的缺最新价' : 'Some quotes missing'}
                </Badge>
              ) : null}
              <button
                type="button"
                data-testid="returns-drilldown-ledger-btn"
                onClick={() => setActiveView('journal')}
                className="fv-btn !h-7 !text-[11.5px]"
              >
                <span>{isZh ? '下钻查看流水' : 'Drill Down to Ledger'}</span>
                <ArrowRight size={12} strokeWidth={1.9} />
              </button>
            </div>
          </div>

          {/* Summary True Profit Strip */}
          <div
            className="flex flex-wrap items-baseline justify-between gap-3 rounded-[var(--radius-md)] border px-4 py-3"
            style={{
              backgroundColor: 'var(--bg-subtle)',
              borderColor: 'var(--border-hairline)'
            }}
          >
            <span className="text-[12.5px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
              {isZh ? '真实赚到的钱（不含新增投入）' : 'True Investment Profit (Excl. Contributions)'}
            </span>
            <span
              data-testid="returns-true-profit-value"
              className="font-mono text-[22px] font-semibold tabular-nums"
              style={{
                color:
                  waterfall.trueNetProfitMinor >= 0 ? 'var(--pnl-up)' : 'var(--pnl-down)'
              }}
            >
              <MaskedValue value={formatSigned(waterfall.trueNetProfitMinor)} />
            </span>
          </div>

          {/* 5 Waterfall Component Rows */}
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-5">
            {waterfallSteps.map((step) => (
              <button
                key={step.id}
                type="button"
                data-testid={`waterfall-step-${step.id}`}
                onClick={() => setActiveView('journal')}
                className="flex flex-col items-start gap-1.5 rounded-[var(--radius-md)] border p-3 text-left transition-colors hover:bg-[var(--bg-hover)]"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-hairline)'
                }}
              >
                <span className="text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                  {isZh ? step.labelZh : step.labelEn}
                </span>
                <span
                  className="font-mono text-[15px] font-semibold tabular-nums"
                  style={{ color: step.tone }}
                >
                  <MaskedValue value={formatSigned(step.minor)} />
                </span>
              </button>
            ))}
          </div>
        </section>
      ) : activeTab === 'calendar' ? (
        <div ref={chartContainerRef}>
          {chartInViewport ? (
            <ReturnCalendarPanel
              viewScope={viewScope}
              groupScopeKey={groupScopeKey}
              displayCurrency={displayCurrency}
              baseCurrency={baseCurrency}
              displayFxRateMicros={displayFxInfo.rateMicros}
              displayFxMissing={displayFxInfo.missing}
            />
          ) : (
            <div className="fv-panel h-56 p-4" />
          )}
        </div>
      ) : (
        <div ref={chartContainerRef}>
          {chartInViewport ? (
            <Suspense fallback={<div className="fv-panel h-48 p-4" />}>
              <AnnualAttributionPanel
                viewScope={viewScope}
                groupScopeKey={groupScopeKey}
                onOpenRebalanceSimulator={() => setActiveView('rebalance')}
              />
            </Suspense>
          ) : (
            <div className="fv-panel h-48 p-4" />
          )}
        </div>
      )}
    </div>
  )
}
