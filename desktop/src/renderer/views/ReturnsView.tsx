import { Suspense, lazy, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  ArrowRight,
  Calendar,
  CalendarDays,
  Grid2x2,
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
import {
  PortfolioHeatmapPanel,
  type HeatmapTileItem,
  type IndexDrawdownItem,
  type MarketSessionStatusItem
} from '../components/wavec/PortfolioHeatmapPanel'
import {
  MarketCalendarRelatedPanel,
  type MarketCalendarEventItem
} from '../components/wavec/MarketCalendarRelatedPanel'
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
  const { t } = useTranslation('v1')
  const setViewScope = useAppStore((s) => s.setViewScope)
  const setActiveView = useAppStore((s) => s.setActiveView)
  const openModal = useAppStore((s) => s.openModal)
  const settings = useAppStore((s) => s.settings)
  const accounts = useAppStore((s) => s.accounts)
  const positions = useAppStore((s) => s.positions)
  const benchmarkPulse = useAppStore((s) => s.benchmarkPulse)
  const fundDisclosures = useAppStore((s) => s.fundDisclosures)
  const privacyBlur = useAppStore((s) => s.security.privacyBlur)
  const fxRates = useAppStore((s) => s.fxRates)
  const annualAttributionReport = useAppStore((s) => s.annualAttributionReport)
  const loadAnnualAttribution = useAppStore((s) => s.loadAnnualAttribution)
  const loadOverview = useAppStore((s) => s.loadOverview)
  const pushToast = useAppStore((s) => s.pushToast)

  const [activeTab, setActiveTab] = useState<
    'waterfall' | 'calendar' | 'annual' | 'heatmap' | 'market_calendar'
  >('waterfall')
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
      labelKey: 'returns.stepContributions',
      minor: waterfall.netContributionsMinor,
      tone: 'var(--ink-primary)'
    },
    {
      id: 'price',
      labelKey: 'returns.stepPrice',
      minor: waterfall.priceChangeMinor,
      tone: waterfall.priceChangeMinor >= 0 ? 'var(--pnl-up)' : 'var(--pnl-down)'
    },
    {
      id: 'dividends',
      labelKey: 'returns.stepDividends',
      minor: waterfall.dividendsInterestMinor,
      tone: 'var(--pnl-up)'
    },
    {
      id: 'fx',
      labelKey: 'returns.stepFx',
      minor: waterfall.fxImpactMinor,
      tone: waterfall.fxImpactMinor >= 0 ? 'var(--pnl-up)' : 'var(--pnl-down)'
    },
    {
      id: 'fees',
      labelKey: 'returns.stepFees',
      minor: -waterfall.feesTaxesMinor,
      tone: 'var(--status-warn)'
    }
  ]

  const heatmapTiles = useMemo<HeatmapTileItem[]>(() => {
    const priced = positions.filter((p) => !p.missingPrice && p.marketValueBaseMinor !== null)
    const totalVal = priced.reduce((acc, p) => acc + Math.max(0, p.marketValueBaseMinor ?? 0), 0)
    return priced.map((p) => {
      const val = Math.max(0, p.marketValueBaseMinor ?? 0)
      const weightBps = totalVal > 0 ? Math.round((val / totalVal) * 10_000) : 0
      const cumBps =
        typeof p.returnRatio === 'number' && Number.isFinite(p.returnRatio)
          ? Math.round(p.returnRatio * 10_000)
          : 0
      return {
        symbol: p.asset.symbol,
        name: p.asset.name,
        scope: 'direct',
        marketValueMinor: val,
        currency: baseCurrency,
        weightBps,
        dailyChangeBps: 0,
        lastCloseChangeBps: 0,
        cumulativeReturnBps: cumBps
      }
    })
  }, [baseCurrency, positions])

  const indexDrawdowns = useMemo<IndexDrawdownItem[]>(
    () =>
      benchmarkPulse.slice(0, 6).map((b) => ({
        symbol: b.code,
        name: b.name,
        priceLabel:
          b.latestValueScaled !== null && b.latestValueScaled > 0
            ? (b.latestValueScaled / 1_000_000).toFixed(2)
            : '--',
        dailyChangeBps: b.changeBps ?? 0,
        drawdownFromPeakBps: 0
      })),
    [benchmarkPulse]
  )

  const marketSessions = useMemo<MarketSessionStatusItem[]>(() => {
    const now = new Date()
    const regions: Array<{ region: MarketSessionStatusItem['region']; tz: string }> = [
      { region: 'CN', tz: 'Asia/Shanghai' },
      { region: 'HK', tz: 'Asia/Hong_Kong' },
      { region: 'US', tz: 'America/New_York' },
      { region: 'JP', tz: 'Asia/Tokyo' },
      { region: 'KR', tz: 'Asia/Seoul' }
    ]
    return regions.map(({ region, tz }) => {
      const localTimeLabel = now.toLocaleTimeString('en-GB', {
        timeZone: tz,
        hour: '2-digit',
        minute: '2-digit',
        hour12: false
      })
      const day = new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short' }).format(now)
      const isWeekend = day === 'Sat' || day === 'Sun'
      return {
        region,
        phase: isWeekend ? 'weekend' : 'closed',
        localTimeLabel,
        timezone: tz,
        isTradingOpen: false,
        holidayNoteKey: null
      }
    })
  }, [])

  const marketCalendarEvents = useMemo<MarketCalendarEventItem[]>(() => {
    const today = new Date()
    const addDays = (d: number) => new Date(today.getTime() + d * 86_400_000).toISOString().slice(0, 10)
    return [
      { id: 'cal-fomc', title: 'FOMC Rate Decision', date: addDays(5), kind: 'macro', market: 'US' },
      { id: 'cal-nvda', title: 'NVDA Quarterly Earnings', date: addDays(9), kind: 'earnings', market: 'US', symbol: 'NVDA' },
      { id: 'cal-aapl', title: 'AAPL Quarterly Earnings', date: addDays(12), kind: 'earnings', market: 'US', symbol: 'AAPL' },
      { id: 'cal-00700', title: '00700 Interim Results', date: addDays(14), kind: 'earnings', market: 'HK', symbol: '00700' },
      { id: 'cal-600519', title: '600519 Annual Dividend Ex-Date', date: addDays(18), kind: 'ex_dividend', market: 'CN_A', symbol: '600519' },
      { id: 'cal-fund-q', title: 'CN / QDII Quarterly Fund Top-10 Disclosure Window', date: addDays(21), kind: 'fund_report', market: 'CN_OTC_FUND' }
    ]
  }, [])

  const directHoldingSymbols = useMemo(
    () => positions.map((p) => p.asset.symbol.trim().toUpperCase()),
    [positions]
  )

  const fundDisclosuresLite = useMemo(
    () =>
      fundDisclosures.map((fd) => ({
        fundCode: fd.fundSymbol,
        fundName: fd.fundName,
        holdings: fd.holdings.map((h) => ({
          symbol: h.underlyingSymbol,
          name: h.underlyingName,
          weightBps: h.weightBps
        }))
      })),
    [fundDisclosures]
  )

  const handleExportIcs = async (icsContent: string) => {
    const bridge = window.gildstepMarket
    if (bridge && typeof bridge.exportCalendarIcs === 'function') {
      const res = await bridge.exportCalendarIcs({
        filename: 'gildstep-market-calendar.ics',
        icsContent
      })
      if (res && res.ok && res.data.savedPath) {
        pushToast({ tone: 'ok', title: t('wavec.calendar.exportIcsBtn') })
      }
    }
  }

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
            {t('returns.title')}
          </h1>
          <p className="mt-0.5 mb-0 text-[12.5px]" style={{ color: 'var(--ink-muted)' }}>
            {t('returns.subtitle')}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            role="radiogroup"
            aria-label={t('returns.scopeAria')}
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
                    ? t('returns.scopeInvestment')
                    : t('returns.scopeNetWorth')}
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
            <span>{t('returns.refresh')}</span>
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
          <span>{t('returns.tabWaterfall')}</span>
        </button>
        <button
          type="button"
          data-testid="returns-tab-calendar"
          data-active={activeTab === 'calendar' ? 'true' : 'false'}
          onClick={() => setActiveTab('calendar')}
          className="fv-segmented-btn !h-7 !px-3 !text-[12px]"
        >
          <CalendarDays size={13} strokeWidth={1.85} />
          <span>{t('returns.tabCalendar')}</span>
        </button>
        <button
          type="button"
          data-testid="returns-tab-annual"
          data-active={activeTab === 'annual' ? 'true' : 'false'}
          onClick={() => setActiveTab('annual')}
          className="fv-segmented-btn !h-7 !px-3 !text-[12px]"
        >
          <Layers size={13} strokeWidth={1.85} />
          <span>{t('returns.tabAnnual')}</span>
        </button>
        <button
          type="button"
          data-testid="returns-tab-heatmap"
          data-active={activeTab === 'heatmap' ? 'true' : 'false'}
          onClick={() => setActiveTab('heatmap')}
          className="fv-segmented-btn !h-7 !px-3 !text-[12px]"
        >
          <Grid2x2 size={13} strokeWidth={1.85} />
          <span>{t('returns.tabHeatmap')}</span>
        </button>
        <button
          type="button"
          data-testid="returns-tab-market-calendar"
          data-active={activeTab === 'market_calendar' ? 'true' : 'false'}
          onClick={() => setActiveTab('market_calendar')}
          className="fv-segmented-btn !h-7 !px-3 !text-[12px]"
        >
          <Calendar size={13} strokeWidth={1.85} />
          <span>{t('returns.tabMarketCalendar')}</span>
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
          <span>{t('returns.xirrHiddenNotice')}</span>
        </div>
      ) : null}

      {accounts.length === 0 && positions.length === 0 ? (
        <EmptyState
          icon={<TrendingUp size={22} strokeWidth={1.75} />}
          title={t('returns.emptyTitle')}
          description={t('returns.emptyDesc')}
          action={
            <button
              type="button"
              onClick={() => openModal('quick_transaction')}
              className="fv-btn fv-btn-primary"
            >
              <span>{t('returns.recordEntry')}</span>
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
                {t('returns.waterfallTitle')}
              </h2>
              <p className="mt-0.5 mb-0 text-[12px]" style={{ color: 'var(--ink-muted)' }}>
                {t('returns.waterfallFormula')}
              </p>
            </div>
            <div className="flex items-center gap-2">
              {waterfall.hasMissingPrices ? (
                <Badge tone="warn">{t('returns.missingQuotesBadge')}</Badge>
              ) : null}
              <button
                type="button"
                data-testid="returns-drilldown-ledger-btn"
                onClick={() => setActiveView('journal')}
                className="fv-btn !h-7 !text-[11.5px]"
              >
                <span>{t('returns.drilldownLedger')}</span>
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
              {t('returns.trueProfitLabel')}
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
                  {t(step.labelKey)}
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
      ) : activeTab === 'heatmap' ? (
        <PortfolioHeatmapPanel
          tiles={heatmapTiles}
          sectorTiles={[]}
          indices={indexDrawdowns}
          marketSessions={marketSessions}
          privacyBlur={privacyBlur}
          baseCurrency={baseCurrency}
        />
      ) : activeTab === 'market_calendar' ? (
        <MarketCalendarRelatedPanel
          events={marketCalendarEvents}
          directSymbols={directHoldingSymbols}
          fundDisclosures={fundDisclosuresLite}
          onExportIcs={(ics) => void handleExportIcs(ics)}
        />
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
