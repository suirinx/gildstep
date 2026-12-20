import { Suspense, lazy, useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Activity,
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
import { formatMoney } from '../i18n'
import { useAppStore } from '../stores/useAppStore'
import type { ViewSlotProps } from '../App'
import { Badge } from '../components/common/Badge'
import { EmptyState } from '../components/common/EmptyState'
import { MaskedValue } from '../components/common/MaskedValue'
import { evaluateXirrDisplayEligibility } from '../components/onboarding/overlapCalibration'
import {
  PortfolioHeatmapPanel,
  type HeatmapTileItem,
  type IndexDrawdownItem,
  type MarketSessionStatusItem
} from '../components/wavec/PortfolioHeatmapPanel'
import {
  MarketCalendarRelatedPanel,
  type CalendarDataQuality,
  type MarketCalendarEventItem
} from '../components/wavec/MarketCalendarRelatedPanel'
import { useInViewport } from '../hooks/useViewportAndVisibility'

const AnnualAttributionPanel = lazy(() =>
  import('../components/v16/AnnualAttributionPanel').then((m) => ({
    default: m.AnnualAttributionPanel
  }))
)
const ReturnCalendarPanel = lazy(() =>
  import('../components/v194/ReturnCalendarPanel').then((m) => ({
    default: m.ReturnCalendarPanel
  }))
)
const DeepAnalyticsPanel = lazy(() =>
  import('../components/v14/DeepAnalyticsPanel').then((m) => ({
    default: m.DeepAnalyticsPanel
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

export type ReturnsSubTabId =
  | 'waterfall'
  | 'deep_analytics'
  | 'calendar'
  | 'annual'
  | 'heatmap'
  | 'market_calendar'

const MARKET_SESSION_TIMEZONES: Readonly<Record<MarketSessionStatusItem['region'], string>> = {
  CN: 'Asia/Shanghai',
  HK: 'Asia/Hong_Kong',
  US: 'America/New_York',
  JP: 'Asia/Tokyo',
  KR: 'Asia/Seoul'
}

export function computeLiveMarketSessionPhase(
  region: MarketSessionStatusItem['region'],
  now: Date = new Date()
): MarketSessionStatusItem {
  const timezone = MARKET_SESSION_TIMEZONES[region]
  const localTimeLabel = now.toLocaleTimeString('en-GB', {
    timeZone: timezone,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  })
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).formatToParts(now)
  const weekday = parts.find((p) => p.type === 'weekday')?.value ?? 'Mon'
  const hourRaw = Number(parts.find((p) => p.type === 'hour')?.value ?? '0')
  const hour = hourRaw === 24 ? 0 : hourRaw
  const minute = Number(parts.find((p) => p.type === 'minute')?.value ?? '0')
  const mins = hour * 60 + minute

  if (weekday === 'Sat' || weekday === 'Sun') {
    return {
      region,
      phase: 'weekend',
      localTimeLabel,
      timezone,
      isTradingOpen: false,
      holidayNoteKey: null
    }
  }

  let phase: MarketSessionStatusItem['phase'] = 'closed'
  if (region === 'CN') {
    if (mins >= 9 * 60 + 15 && mins < 9 * 60 + 30) phase = 'pre_market'
    else if ((mins >= 9 * 60 + 30 && mins < 11 * 60 + 30) || (mins >= 13 * 60 && mins < 15 * 60))
      phase = 'open'
    else if (mins >= 11 * 60 + 30 && mins < 13 * 60) phase = 'lunch_break'
  } else if (region === 'HK') {
    if (mins >= 9 * 60 && mins < 9 * 60 + 30) phase = 'pre_market'
    else if ((mins >= 9 * 60 + 30 && mins < 12 * 60) || (mins >= 13 * 60 && mins < 16 * 60))
      phase = 'open'
    else if (mins >= 12 * 60 && mins < 13 * 60) phase = 'lunch_break'
  } else if (region === 'US') {
    if (mins >= 4 * 60 && mins < 9 * 60 + 30) phase = 'pre_market'
    else if (mins >= 9 * 60 + 30 && mins < 16 * 60) phase = 'open'
    else if (mins >= 16 * 60 && mins < 20 * 60) phase = 'after_hours'
  } else if (region === 'JP') {
    if ((mins >= 9 * 60 && mins < 11 * 60 + 30) || (mins >= 12 * 60 + 30 && mins < 15 * 60 + 30))
      phase = 'open'
    else if (mins >= 11 * 60 + 30 && mins < 12 * 60 + 30) phase = 'lunch_break'
  } else if (region === 'KR') {
    if (mins >= 8 * 60 + 30 && mins < 9 * 60) phase = 'pre_market'
    else if (mins >= 9 * 60 && mins < 15 * 60 + 30) phase = 'open'
    else if (mins >= 15 * 60 + 30 && mins < 16 * 60) phase = 'after_hours'
  }

  return {
    region,
    phase,
    localTimeLabel,
    timezone,
    isTradingOpen: phase === 'open',
    holidayNoteKey: null
  }
}

export function ReturnsView({
  viewScope,
  groupScopeKey,
  displayCurrency,
  initialTab = 'waterfall'
}: ViewSlotProps & { initialTab?: ReturnsSubTabId }) {
  const { t } = useTranslation('v1')
  const setActiveView = useAppStore((s) => s.setActiveView)
  const pendingViewTab = useAppStore((s) => s.pendingViewTab)
  const consumePendingViewTab = useAppStore((s) => s.consumePendingViewTab)
  const openModal = useAppStore((s) => s.openModal)
  const settings = useAppStore((s) => s.settings)
  const accounts = useAppStore((s) => s.accounts)
  const positions = useAppStore((s) => s.positions)
  const benchmarkPulse = useAppStore((s) => s.benchmarkPulse)
  const globalMarketTrends = useAppStore((s) => s.globalMarketTrends)
  const loadGlobalMarketTrends = useAppStore((s) => s.loadGlobalMarketTrends)
  const fundDisclosures = useAppStore((s) => s.fundDisclosures)
  const privacyBlur = useAppStore((s) => s.security.privacyBlur)
  const fxRates = useAppStore((s) => s.fxRates)
  const annualAttributionReport = useAppStore((s) => s.annualAttributionReport)
  const loadAnnualAttribution = useAppStore((s) => s.loadAnnualAttribution)
  const loadOverview = useAppStore((s) => s.loadOverview)
  const pushToast = useAppStore((s) => s.pushToast)

  const [activeTab, setActiveTab] = useState<ReturnsSubTabId>(() => {
    if (pendingViewTab?.view === 'returns') {
      const target = pendingViewTab.tab as ReturnsSubTabId
      if (
        target === 'waterfall' ||
        target === 'deep_analytics' ||
        target === 'calendar' ||
        target === 'annual' ||
        target === 'heatmap' ||
        target === 'market_calendar'
      ) {
        return target
      }
    }
    return initialTab
  })
  const [refreshing, setRefreshing] = useState(false)
  const [calendarEvents, setCalendarEvents] = useState<MarketCalendarEventItem[]>([])
  const [calendarLoading, setCalendarLoading] = useState(false)
  const [calendarQuality, setCalendarQuality] = useState<CalendarDataQuality | undefined>(undefined)
  const [calendarReason, setCalendarReason] = useState<string | null>(null)
  const [calendarLoadedOnce, setCalendarLoadedOnce] = useState(false)
  const { ref: chartContainerRef, inViewport: chartInViewport } = useInViewport<HTMLDivElement>()

  const baseCurrency = settings?.baseCurrency ?? 'CNY'
  const currentYear = new Date().getFullYear()

  useEffect(() => {
    if (pendingViewTab?.view !== 'returns') return
    const target = pendingViewTab.tab as ReturnsSubTabId
    if (
      target === 'waterfall' ||
      target === 'deep_analytics' ||
      target === 'calendar' ||
      target === 'annual' ||
      target === 'heatmap' ||
      target === 'market_calendar'
    ) {
      setActiveTab(target)
    }
    consumePendingViewTab()
  }, [consumePendingViewTab, pendingViewTab])

  useEffect(() => {
    void loadAnnualAttribution({
      period: currentYear,
      scope: viewScope,
      groupScopeKey
    })
  }, [currentYear, groupScopeKey, loadAnnualAttribution, viewScope])

  useEffect(() => {
    if (activeTab === 'heatmap' && !globalMarketTrends) {
      void loadGlobalMarketTrends({ rangeDays: 365 })
    }
  }, [activeTab, globalMarketTrends, loadGlobalMarketTrends])

  const locale = useAppStore((s) => s.localeState.resolvedLocale)

  const loadPublicCalendar = useCallback(async () => {
    const r5Bridge = typeof window !== 'undefined' ? window.gildstepRound5 : undefined
    const legacyBridge = typeof window !== 'undefined' ? window.gildstepMarket : undefined
    if (
      (!r5Bridge || typeof r5Bridge.fetchCalendarWithRelevance !== 'function') &&
      (!legacyBridge || typeof legacyBridge.fetchPublicMarketCalendar !== 'function')
    ) {
      setCalendarEvents([])
      setCalendarQuality('UNAVAILABLE')
      setCalendarReason('BRIDGE_UNAVAILABLE')
      setCalendarLoadedOnce(true)
      return
    }
    setCalendarLoading(true)
    try {
      const fundCodes = positions
        .filter((p) => p.asset.market === 'CN_OTC_FUND' || p.asset.assetClass === 'mutual_fund')
        .map((p) => p.asset.symbol.trim().toUpperCase())
      if (r5Bridge && typeof r5Bridge.fetchCalendarWithRelevance === 'function') {
        const res = await r5Bridge.fetchCalendarWithRelevance({
          watchlistFundCodes: fundCodes
        })
        if (res && res.ok) {
          const isZh = locale !== 'en'
          setCalendarEvents(
            res.data.events.map((ev) => ({
              id: ev.id,
              title: isZh ? ev.titleZh : ev.titleEn,
              date: ev.dateIso,
              startTimeUtc: ev.startUtcIso ?? undefined,
              endTimeUtc: ev.endUtcIso ?? undefined,
              session: ev.session ?? null,
              beijingTimeDisplay: ev.beijingTimeDisplay,
              isIcsEligible: ev.isIcsEligible,
              marketCapUsd: ev.marketCapUsd ?? null,
              importance: ev.importance,
              isHeldRelated: ev.isHeldRelated,
              matchedHeldFundNames: ev.matchedHeldFundNames,
              kind:
                ev.kind === 'EARNINGS'
                  ? 'earnings'
                  : ev.kind === 'DIVIDEND'
                    ? 'dividend'
                    : ev.kind === 'HOLIDAY'
                      ? 'holiday'
                      : 'macro',
              market: ev.market ?? undefined,
              symbol: ev.symbol ?? undefined,
              description: (isZh ? ev.descriptionZh : ev.descriptionEn) ?? undefined,
              source: ev.credibility.source,
              verified: ev.verificationState === 'confirmed' && ev.isIcsEligible,
              dataQuality: ev.credibility.dataQuality
            }))
          )
          setCalendarQuality(res.data.credibility.dataQuality)
          setCalendarReason(
            res.data.credibility.dataQuality === 'UNAVAILABLE'
              ? res.data.credibility.unavailableReasonCode ?? null
              : null
          )
          return
        }
      }
      if (legacyBridge && typeof legacyBridge.fetchPublicMarketCalendar === 'function') {
        const res = await legacyBridge.fetchPublicMarketCalendar({ daysAhead: 14 })
        if (res && res.ok) {
          setCalendarEvents(res.data.events)
          setCalendarQuality(res.data.dataQuality)
          setCalendarReason(res.data.unavailableReason)
        } else {
          setCalendarEvents([])
          setCalendarQuality('UNAVAILABLE')
          setCalendarReason(res && !res.ok ? res.message : 'FETCH_FAILED')
        }
      }
    } catch {
      setCalendarEvents([])
      setCalendarQuality('UNAVAILABLE')
      setCalendarReason('FETCH_FAILED')
    } finally {
      setCalendarLoading(false)
      setCalendarLoadedOnce(true)
    }
  }, [locale, positions])

  useEffect(() => {
    if (activeTab === 'market_calendar' && !calendarLoadedOnce && !calendarLoading) {
      void loadPublicCalendar()
    }
  }, [activeTab, calendarLoadedOnce, calendarLoading, loadPublicCalendar])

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
      let dailyChangeBps = 0
      let lastCloseChangeBps = 0
      if (Array.isArray(p.recentPriceSeries) && p.recentPriceSeries.length >= 2) {
        const series = p.recentPriceSeries
        const lastClose = series[series.length - 1]
        const prevClose = series[series.length - 2]
        if (Number.isFinite(lastClose) && Number.isFinite(prevClose) && prevClose > 0) {
          lastCloseChangeBps = Math.round(((lastClose - prevClose) / prevClose) * 10_000)
        }
        const livePrice =
          p.marketPriceScaled !== null && p.marketPriceScaled > 0
            ? p.marketPriceScaled / 1_000_000
            : lastClose
        const refBase =
          Math.abs(livePrice - lastClose) > 1e-6 && lastClose > 0 ? lastClose : prevClose
        if (Number.isFinite(livePrice) && Number.isFinite(refBase) && refBase > 0) {
          dailyChangeBps = Math.round(((livePrice - refBase) / refBase) * 10_000)
        } else {
          dailyChangeBps = lastCloseChangeBps
        }
      }
      return {
        symbol: p.asset.symbol,
        name: p.asset.name,
        scope: 'direct',
        marketValueMinor: val,
        currency: baseCurrency,
        weightBps,
        dailyChangeBps,
        lastCloseChangeBps,
        cumulativeReturnBps: cumBps
      }
    })
  }, [baseCurrency, positions])

  const indexDrawdowns = useMemo<IndexDrawdownItem[]>(() => {
    // Compute true 52-week peak drawdown strictly from historical trend series (NEVER hardcode 0!).
    const trendByCode = new Map(
      (globalMarketTrends?.indices ?? []).map((item) => [item.code.toUpperCase(), item])
    )
    const fromTrends: IndexDrawdownItem[] = []
    for (const trend of (globalMarketTrends?.indices ?? []).slice(0, 6)) {
      const closes = trend.series
        .map((pt) => pt.close)
        .filter((c) => typeof c === 'number' && Number.isFinite(c) && c > 0)
      if (trend.latestClose === null || trend.latestClose <= 0 || closes.length === 0) continue
      const peak = Math.max(trend.latestClose, ...closes)
      const ddBps =
        peak > 0 && trend.latestClose < peak
          ? Math.round(((trend.latestClose - peak) / peak) * 10_000)
          : 0
      fromTrends.push({
        symbol: trend.code,
        name: trend.name,
        priceLabel: trend.latestClose.toLocaleString('en-US', {
          minimumFractionDigits: 2,
          maximumFractionDigits: 2
        }),
        dailyChangeBps:
          typeof trend.dayChangePct === 'number' && Number.isFinite(trend.dayChangePct)
            ? Math.round(trend.dayChangePct * 100)
            : 0,
        drawdownFromPeakBps: ddBps
      })
    }
    if (fromTrends.length > 0) return fromTrends

    // If full trend history has not loaded yet, only surface pulse items with matching series peak
    return benchmarkPulse
      .slice(0, 6)
      .filter((b) => trendByCode.has(b.code.toUpperCase()))
      .map((b) => {
        const trend = trendByCode.get(b.code.toUpperCase())!
        const latest =
          b.latestValueScaled !== null && b.latestValueScaled > 0
            ? b.latestValueScaled / 1_000_000
            : trend.latestClose ?? 0
        const peak = Math.max(latest, ...trend.series.map((pt) => pt.close))
        const ddBps = peak > 0 && latest > 0 && latest < peak ? Math.round(((latest - peak) / peak) * 10_000) : 0
        return {
          symbol: b.code,
          name: b.name,
          priceLabel: latest > 0 ? latest.toFixed(2) : '--',
          dailyChangeBps: b.changeBps ?? 0,
          drawdownFromPeakBps: ddBps
        }
      })
  }, [benchmarkPulse, globalMarketTrends])

  const marketSessions = useMemo<MarketSessionStatusItem[]>(() => {
    const now = new Date()
    const regions: readonly MarketSessionStatusItem['region'][] = ['CN', 'HK', 'US', 'JP', 'KR']
    return regions.map((region) => computeLiveMarketSessionPhase(region, now))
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
          data-testid="returns-tab-deep-analytics"
          data-active={activeTab === 'deep_analytics' ? 'true' : 'false'}
          onClick={() => setActiveTab('deep_analytics')}
          className="fv-segmented-btn !h-7 !px-3 !text-[12px]"
        >
          <Activity size={13} strokeWidth={1.85} />
          <span>{t('v14:analytics.tabLabel')}</span>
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
      ) : activeTab === 'deep_analytics' ? (
        <Suspense fallback={<div className="fv-panel h-64 p-4" />}>
          <DeepAnalyticsPanel viewScope={viewScope} groupScopeKey={groupScopeKey} />
        </Suspense>
      ) : activeTab === 'calendar' ? (
        <div ref={chartContainerRef}>
          {chartInViewport ? (
            <Suspense fallback={<div className="fv-panel h-56 p-4" />}>
              <ReturnCalendarPanel
                viewScope={viewScope}
                groupScopeKey={groupScopeKey}
                displayCurrency={displayCurrency}
                baseCurrency={baseCurrency}
                displayFxRateMicros={displayFxInfo.rateMicros}
                displayFxMissing={displayFxInfo.missing}
              />
            </Suspense>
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
          events={calendarEvents}
          directSymbols={directHoldingSymbols}
          fundDisclosures={fundDisclosuresLite}
          loading={calendarLoading}
          dataQuality={calendarQuality}
          unavailableReason={calendarReason}
          onRetry={() => void loadPublicCalendar()}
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
