import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Activity,
  ArrowLeft,
  BarChart3,
  Calendar,
  ChevronDown,
  ChevronUp,
  Flame,
  Gauge,
  Globe,
  Grid2x2,
  Landmark,
  MessageSquare,
  Plus,
  RefreshCw,
  Sparkles,
  Trash2,
  TrendingUp
} from 'lucide-react'
import { EXPANDED_QDII_FUND_CATALOG } from '@shared/engine/marketIntelligencePack'
import { PRICE_SCALE } from '@shared/engine/money'
import type { CurrencyCode, Market } from '@shared/types/domain'
import type { ViewSlotProps } from '../App'
import { useAppStore } from '../stores/useAppStore'
import type { GildstepMarketRadarSnapshot } from '../types/gildstepMarket'
import { Badge, type BadgeTone } from '../components/common/Badge'
import { MarketRadarPanel, type MarketRadarSubTab } from '../components/wavec/MarketRadarPanel'
import {
  MarketCalendarRelatedPanel,
  type CalendarDataQuality,
  type MarketCalendarEventItem
} from '../components/wavec/MarketCalendarRelatedPanel'

export type MarketHomeToolId =
  | 'monthly'
  | 'heatmap'
  | 'concepts'
  | 'calendar'
  | 'disclosures'
  | 'prediction'

type WatchlistSortMode = 'custom' | 'desc' | 'asc'
type FearGreedTab = 'current' | 'trend'

const WATCHLIST_STORAGE_KEY = 'gildstep.marketHome.customFundWatchlist.v1'
const DEFAULT_WATCHED_FUND_CODES = ['270042', '050025', '000055', '019449', '518880'] as const

function loadCustomWatchlistCodes(): string[] {
  if (typeof window === 'undefined') return [...DEFAULT_WATCHED_FUND_CODES]
  try {
    const raw = window.localStorage.getItem(WATCHLIST_STORAGE_KEY)
    if (!raw) return [...DEFAULT_WATCHED_FUND_CODES]
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return [...DEFAULT_WATCHED_FUND_CODES]
    const valid = parsed.filter((c): c is string => typeof c === 'string' && c.trim().length > 0)
    return valid.length > 0 ? valid : [...DEFAULT_WATCHED_FUND_CODES]
  } catch {
    return [...DEFAULT_WATCHED_FUND_CODES]
  }
}

function persistCustomWatchlistCodes(codes: readonly string[]): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(WATCHLIST_STORAGE_KEY, JSON.stringify(codes))
  } catch {
    // Ignore storage write errors
  }
}

interface CoreIndexSpec {
  symbol: string
  trendMatchers: readonly string[]
  nameEn: string
  category: 'us' | 'cn_hk' | 'global' | 'commodity'
  market: Market
  currency: CurrencyCode
}

const TOP_CORE_INDICES: readonly CoreIndexSpec[] = [
  {
    symbol: '^NDX',
    trendMatchers: ['^NDX', 'NDX', 'QQQ'],
    nameEn: 'Nasdaq-100',
    category: 'us',
    market: 'US',
    currency: 'USD'
  },
  {
    symbol: '^GSPC',
    trendMatchers: ['^GSPC', 'SPX', 'SPY'],
    nameEn: 'S&P 500',
    category: 'us',
    market: 'US',
    currency: 'USD'
  },
  {
    symbol: '^DJI',
    trendMatchers: ['^DJI', 'DJI', 'DIA'],
    nameEn: 'Dow Jones Industrial Average',
    category: 'us',
    market: 'US',
    currency: 'USD'
  }
] as const

const DIRECTORY_INDICES: readonly CoreIndexSpec[] = [
  ...TOP_CORE_INDICES,
  {
    symbol: '^RUT',
    trendMatchers: ['^RUT', 'IWM'],
    nameEn: 'Russell 2000',
    category: 'us',
    market: 'US',
    currency: 'USD'
  },
  {
    symbol: '000300.SS',
    trendMatchers: ['000300.SS', 'CSI300'],
    nameEn: 'CSI 300',
    category: 'cn_hk',
    market: 'CN_A',
    currency: 'CNY'
  },
  {
    symbol: '^HSI',
    trendMatchers: ['^HSI', 'HSI'],
    nameEn: 'Hang Seng Index',
    category: 'cn_hk',
    market: 'HK',
    currency: 'HKD'
  },
  {
    symbol: '^HSTECH',
    trendMatchers: ['^HSTECH', 'HSTECH'],
    nameEn: 'Hang Seng TECH',
    category: 'cn_hk',
    market: 'HK',
    currency: 'HKD'
  },
  {
    symbol: '^N225',
    trendMatchers: ['^N225', 'N225'],
    nameEn: 'Nikkei 225',
    category: 'global',
    market: 'JP',
    currency: 'JPY'
  },
  {
    symbol: '^STOXX50E',
    trendMatchers: ['^STOXX50E', 'SX5E'],
    nameEn: 'EURO STOXX 50',
    category: 'global',
    market: 'US',
    currency: 'EUR'
  },
  {
    symbol: 'GLD',
    trendMatchers: ['GLD', 'XAUUSD'],
    nameEn: 'SPDR Gold Shares (Spot Gold ETF)',
    category: 'commodity',
    market: 'US',
    currency: 'USD'
  }
] as const

interface FeatureCardSpec {
  id: MarketHomeToolId
  icon: typeof BarChart3
  titleKey: string
  descKey: string
  radarTab?: MarketRadarSubTab
}

const FEATURE_CARDS: readonly FeatureCardSpec[] = [
  {
    id: 'monthly',
    icon: BarChart3,
    titleKey: 'r5b23.marketHome.featMonthly',
    descKey: 'r5b23.marketHome.featMonthlyDesc',
    radarTab: 'concepts_monthly'
  },
  {
    id: 'heatmap',
    icon: Grid2x2,
    titleKey: 'r5b23.marketHome.featHeatmap',
    descKey: 'r5b23.marketHome.featHeatmapDesc',
    radarTab: 'overview_heatmap'
  },
  {
    id: 'concepts',
    icon: Flame,
    titleKey: 'r5b23.marketHome.featConcepts',
    descKey: 'r5b23.marketHome.featConceptsDesc',
    radarTab: 'concepts_monthly'
  },
  {
    id: 'calendar',
    icon: Calendar,
    titleKey: 'r5b23.marketHome.featCalendar',
    descKey: 'r5b23.marketHome.featCalendarDesc'
  },
  {
    id: 'disclosures',
    icon: Landmark,
    titleKey: 'r5b23.marketHome.featDisclosures',
    descKey: 'r5b23.marketHome.featDisclosuresDesc',
    radarTab: 'disclosures'
  },
  {
    id: 'prediction',
    icon: Sparkles,
    titleKey: 'r5b23.marketHome.featPrediction',
    descKey: 'r5b23.marketHome.featPredictionDesc'
  }
] as const

function formatSignedPct(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '--'
  return `${val > 0 ? '+' : ''}${val.toFixed(2)}%`
}

function formatPrice(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '--'
  return val.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

export function MarketHomeView({
  initialTool
}: ViewSlotProps & { initialTool?: MarketHomeToolId | null }) {
  const { t, i18n } = useTranslation('v1')
  const isZh = i18n.language.toLowerCase().startsWith('zh')

  const positions = useAppStore((s) => s.positions)
  const benchmarkPulse = useAppStore((s) => s.benchmarkPulse)
  const globalMarketTrends = useAppStore((s) => s.globalMarketTrends)
  const loadGlobalMarketTrends = useAppStore((s) => s.loadGlobalMarketTrends)
  const fundDisclosures = useAppStore((s) => s.fundDisclosures)
  const uiPreferences = useAppStore((s) => s.uiPreferences)
  const openModal = useAppStore((s) => s.openModal)
  const openInstrumentDossier = useAppStore((s) => s.openInstrumentDossier)
  const navigateToViewTab = useAppStore((s) => s.navigateToViewTab)
  const pendingViewTab = useAppStore((s) => s.pendingViewTab)
  const consumePendingViewTab = useAppStore((s) => s.consumePendingViewTab)

  const [activeTool, setActiveTool] = useState<MarketHomeToolId | null>(() => {
    if (initialTool) return initialTool
    if (pendingViewTab?.view === 'market') {
      const candidate = pendingViewTab.tab as MarketHomeToolId
      if (FEATURE_CARDS.some((f) => f.id === candidate)) return candidate
    }
    return null
  })
  const [directoryExpanded, setDirectoryExpanded] = useState(false)
  const [fgTab, setFgTab] = useState<FearGreedTab>('current')
  const [watchlistCodes, setWatchlistCodes] = useState<string[]>(() => loadCustomWatchlistCodes())
  const [watchlistSort, setWatchlistSort] = useState<WatchlistSortMode>('custom')
  const [watchlistEditing, setWatchlistEditing] = useState(false)
  const [radarSnapshot, setRadarSnapshot] = useState<GildstepMarketRadarSnapshot | null>(null)
  const [loadingRadar, setLoadingRadar] = useState(false)

  const [calendarEvents, setCalendarEvents] = useState<MarketCalendarEventItem[]>([])
  const [calendarLoading, setCalendarLoading] = useState(false)
  const [calendarQuality, setCalendarQuality] = useState<CalendarDataQuality | undefined>(undefined)
  const [calendarReason, setCalendarReason] = useState<string | null>(null)

  useEffect(() => {
    if (pendingViewTab?.view !== 'market') return
    const candidate = pendingViewTab.tab as MarketHomeToolId
    if (FEATURE_CARDS.some((f) => f.id === candidate)) {
      setActiveTool(candidate)
    }
    consumePendingViewTab()
  }, [consumePendingViewTab, pendingViewTab])

  const loadRadar = useCallback(async () => {
    const bridge = typeof window !== 'undefined' ? window.gildstepMarket : undefined
    if (!bridge || typeof bridge.getMarketRadarSnapshot !== 'function') return
    setLoadingRadar(true)
    try {
      const res = await bridge.getMarketRadarSnapshot({
        sessionMode: 'current',
        monthlyMatrixSymbol: '^NDX'
      })
      if (res && res.ok) {
        setRadarSnapshot(res.data)
      }
    } catch {
      // Honest degraded fallback: leave snapshot as-is
    } finally {
      setLoadingRadar(false)
    }
  }, [])

  const loadCalendar = useCallback(async () => {
    const bridge = typeof window !== 'undefined' ? window.gildstepMarket : undefined
    if (!bridge || typeof bridge.fetchPublicMarketCalendar !== 'function') {
      setCalendarEvents([])
      setCalendarQuality('UNAVAILABLE')
      setCalendarReason('BRIDGE_UNAVAILABLE')
      return
    }
    setCalendarLoading(true)
    try {
      const res = await bridge.fetchPublicMarketCalendar({ daysAhead: 14 })
      if (res && res.ok) {
        setCalendarEvents(res.data.events)
        setCalendarQuality(res.data.dataQuality)
        setCalendarReason(res.data.unavailableReason)
      } else {
        setCalendarEvents([])
        setCalendarQuality('UNAVAILABLE')
        setCalendarReason(res && !res.ok ? res.message : 'FETCH_FAILED')
      }
    } catch {
      setCalendarEvents([])
      setCalendarQuality('UNAVAILABLE')
      setCalendarReason('FETCH_FAILED')
    } finally {
      setCalendarLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadRadar()
    if (!globalMarketTrends) {
      void loadGlobalMarketTrends({ rangeDays: 365 })
    }
  }, [globalMarketTrends, loadGlobalMarketTrends, loadRadar])

  useEffect(() => {
    if (activeTool === 'calendar' && calendarEvents.length === 0 && !calendarLoading) {
      void loadCalendar()
    }
  }, [activeTool, calendarEvents.length, calendarLoading, loadCalendar])

  const heldSymbolSet = useMemo(
    () => new Set(positions.map((p) => p.asset.symbol.trim().toUpperCase())),
    [positions]
  )

  const resolveIndexMetrics = useCallback(
    (spec: CoreIndexSpec) => {
      const radarHit = radarSnapshot?.usBenchmarks.find(
        (b) => b.symbol.toUpperCase() === spec.symbol.toUpperCase()
      )
      const pulseHit = benchmarkPulse.find((b) =>
        b.symbol != null &&
        spec.trendMatchers.some((m) => b.symbol!.toUpperCase() === m.toUpperCase())
      )
      const trendHit = globalMarketTrends?.indices.find((s) =>
        spec.trendMatchers.some((m) => s.symbol.toUpperCase() === m.toUpperCase())
      )

      let drawdown52wPct: number | null = null
      if (trendHit && trendHit.series.length >= 2) {
        let maxVal = -Infinity
        let latestVal = 0
        for (const pt of trendHit.series) {
          if (Number.isFinite(pt.close) && pt.close > 0) {
            if (pt.close > maxVal) maxVal = pt.close
            latestVal = pt.close
          }
        }
        if (maxVal > 0 && latestVal > 0) {
          drawdown52wPct = ((latestVal - maxVal) / maxVal) * 100
        }
      }

      const price =
        radarHit?.price ??
        trendHit?.latestClose ??
        (pulseHit?.latestValueScaled !== null && pulseHit?.latestValueScaled !== undefined
          ? pulseHit.latestValueScaled / PRICE_SCALE
          : null)
      const changePct =
        radarHit?.changePct ??
        trendHit?.dayChangePct ??
        (pulseHit?.changeBps !== null && pulseHit?.changeBps !== undefined
          ? pulseHit.changeBps / 100
          : null)

      return { price, changePct, drawdown52wPct }
    },
    [benchmarkPulse, globalMarketTrends, radarSnapshot]
  )

  const orderedFeatureCards = useMemo(() => {
    const pinned = uiPreferences.pinnedMarketTools ?? []
    const pinnedSet = new Set(pinned)
    const prioritized = FEATURE_CARDS.filter((c) => pinnedSet.has(c.id))
    const rest = FEATURE_CARDS.filter((c) => !pinnedSet.has(c.id))
    return [...prioritized, ...rest]
  }, [uiPreferences.pinnedMarketTools])

  const watchlistItems = useMemo(() => {
    const byCode = new Map(EXPANDED_QDII_FUND_CATALOG.map((item) => [item.fundCode.toUpperCase(), item]))
    const rows = watchlistCodes.map((rawCode, idx) => {
      const code = rawCode.trim().toUpperCase()
      const cat = byCode.get(code)
      const isHeld = heldSymbolSet.has(code)
      return {
        code,
        idx,
        name: cat ? (isZh ? cat.fundNameZh : cat.fundNameEn) : code,
        company: cat ? (isZh ? cat.fundCompanyZh : cat.fundCompanyEn) : '',
        currency: cat?.currency ?? 'CNY',
        oneYearReturnBps: cat?.defaultOneYearReturnBps ?? null,
        ytdReturnBps: cat?.defaultYtdReturnBps ?? null,
        isHeld
      }
    })
    if (watchlistSort === 'desc') {
      rows.sort((a, b) => (b.oneYearReturnBps ?? -999_999) - (a.oneYearReturnBps ?? -999_999))
    } else if (watchlistSort === 'asc') {
      rows.sort((a, b) => (a.oneYearReturnBps ?? 999_999) - (b.oneYearReturnBps ?? 999_999))
    }
    return rows
  }, [heldSymbolSet, isZh, watchlistCodes, watchlistSort])

  const handleRemoveWatchlist = (code: string) => {
    const next = watchlistCodes.filter((c) => c.toUpperCase() !== code.toUpperCase())
    setWatchlistCodes(next)
    persistCustomWatchlistCodes(next)
  }

  const fg = radarSnapshot?.fearGreed ?? null
  const fgRatingTone: BadgeTone = !fg
    ? 'neutral'
    : fg.score >= 60
      ? 'ok'
      : fg.score <= 40
        ? 'danger'
        : 'warn'

  const activeFeatureSpec = activeTool
    ? FEATURE_CARDS.find((c) => c.id === activeTool) ?? null
    : null

  return (
    <div
      data-testid="market-home-view"
      className="fv-page-container flex flex-col gap-4 px-4 py-4 lg:px-6 2xl:px-8"
    >
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1
            className="m-0 flex items-center gap-2 text-[20px] font-semibold tracking-[-0.02em]"
            style={{ color: 'var(--ink-primary)' }}
          >
            <Globe size={18} strokeWidth={1.9} style={{ color: 'var(--accent)' }} />
            <span>{t('r5b23.marketHome.title')}</span>
          </h1>
          <p className="mt-0.5 mb-0 text-[12.5px]" style={{ color: 'var(--ink-muted)' }}>
            {t('r5b23.marketHome.subtitle')}
          </p>
        </div>

        <div className="flex items-center gap-2">
          {activeTool ? (
            <button
              type="button"
              data-testid="market-home-back-btn"
              onClick={() => setActiveTool(null)}
              className="fv-btn !h-8 !text-[12px]"
            >
              <ArrowLeft size={13.5} strokeWidth={1.85} />
              <span>{t('r5b23.marketHome.backToGrid')}</span>
            </button>
          ) : null}
          <button
            type="button"
            data-testid="market-home-refresh-btn"
            disabled={loadingRadar}
            onClick={() => {
              void loadRadar()
              void loadGlobalMarketTrends({ rangeDays: 365 })
            }}
            className="fv-btn !h-8 !text-[12px]"
          >
            <RefreshCw size={13} strokeWidth={1.85} className={loadingRadar ? 'animate-spin' : ''} />
            <span>{t('r5b23.marketHome.refreshAll')}</span>
          </button>
        </div>
      </div>

      {/* Sub-view mode when user clicks any of the 6 Feature Grid tiles */}
      {activeTool && activeFeatureSpec ? (
        <section data-testid={`market-home-tool-${activeTool}`} className="flex flex-col gap-3">
          {activeTool === 'calendar' ? (
            <MarketCalendarRelatedPanel
              events={calendarEvents}
              directSymbols={positions.map((p) => p.asset.symbol)}
              fundDisclosures={fundDisclosures.map((fd) => ({
                fundCode: fd.fundSymbol,
                fundName: fd.fundName,
                holdings: fd.holdings.map((h) => ({
                  symbol: h.underlyingSymbol,
                  name: h.underlyingName,
                  weightBps: h.weightBps
                }))
              }))}
              loading={calendarLoading}
              dataQuality={calendarQuality}
              unavailableReason={calendarReason}
              onRetry={() => void loadCalendar()}
            />
          ) : activeTool === 'prediction' ? (
            <div
              data-testid="market-prediction-slot"
              className="fv-panel flex flex-col gap-2.5 p-5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Sparkles size={16} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
                  <h2 className="m-0 text-[15px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                    {t('r5b23.marketHome.predictionSlotTitle')}
                  </h2>
                </div>
                <Badge tone="neutral">{t('r5b23.marketHome.predictionSlotBadge')}</Badge>
              </div>
              <p className="m-0 text-[12.5px] leading-[1.6]" style={{ color: 'var(--ink-secondary)' }}>
                {t('r5b23.marketHome.predictionSlotDesc')}
              </p>
            </div>
          ) : (
            <MarketRadarPanel
              initialSubTab={activeFeatureSpec.radarTab ?? 'overview_heatmap'}
              initialSnapshot={radarSnapshot}
              onOpenSymbolKline={(target) => {
                openInstrumentDossier({
                  symbol: target.symbol,
                  market: target.market,
                  currency: target.currency
                })
              }}
            />
          )}
        </section>
      ) : (
        <>
          {/* Section 1: Top 3 US Core Index Cards + Expandable Directory */}
          <section data-testid="market-home-indices" className="flex flex-col gap-2.5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="m-0 text-[13.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                {t('r5b23.marketHome.indexSectionTitle')}
              </h2>
              <button
                type="button"
                data-testid="market-home-toggle-directory"
                onClick={() => setDirectoryExpanded((v) => !v)}
                className="fv-btn fv-btn-ghost !h-7 !px-2 !text-[11.5px]"
                style={{ color: 'var(--accent)' }}
              >
                <span>
                  {directoryExpanded
                    ? t('r5b23.marketHome.collapseDirectory')
                    : t('r5b23.marketHome.expandDirectory')}
                </span>
                {directoryExpanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
              </button>
            </div>

            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
              {TOP_CORE_INDICES.map((spec) => {
                const metrics = resolveIndexMetrics(spec)
                const tone =
                  metrics.changePct === null
                    ? 'var(--ink-secondary)'
                    : metrics.changePct > 0
                      ? 'var(--pnl-up)'
                      : metrics.changePct < 0
                        ? 'var(--pnl-down)'
                        : 'var(--ink-primary)'

                return (
                  <button
                    key={spec.symbol}
                    type="button"
                    data-testid={`market-index-card-${spec.symbol}`}
                    onClick={() =>
                      openInstrumentDossier({
                        symbol: spec.symbol,
                        market: spec.market,
                        currency: spec.currency
                      })
                    }
                    className="fv-panel flex flex-col gap-1.5 p-3.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[13px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                        {spec.nameEn}
                      </span>
                      <span className="font-mono text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                        {spec.symbol}
                      </span>
                    </div>
                    <div className="flex items-baseline justify-between gap-2 font-mono tabular-nums">
                      <span className="text-[20px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                        {formatPrice(metrics.price)}
                      </span>
                      <span className="text-[13px] font-semibold" style={{ color: tone }}>
                        {formatSignedPct(metrics.changePct)}
                      </span>
                    </div>
                    <div className="text-[11px] tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                      {metrics.drawdown52wPct !== null
                        ? t('r5b23.marketHome.drawdown52w', {
                            pct: `${metrics.drawdown52wPct.toFixed(2)}%`
                          })
                        : t('r5b23.marketHome.drawdownUnavailable')}
                    </div>
                  </button>
                )
              })}
            </div>

            {directoryExpanded ? (
              <div
                data-testid="market-index-directory"
                className="fv-panel grid grid-cols-1 gap-3 p-3.5 md:grid-cols-2 lg:grid-cols-4"
              >
                {(
                  [
                    { key: 'us', labelKey: 'r5b23.marketHome.dirUs' },
                    { key: 'cn_hk', labelKey: 'r5b23.marketHome.dirCnHk' },
                    { key: 'global', labelKey: 'r5b23.marketHome.dirGlobal' },
                    { key: 'commodity', labelKey: 'r5b23.marketHome.dirCommodity' }
                  ] as const
                ).map((group) => (
                  <div key={group.key} className="flex flex-col gap-1.5">
                    <div
                      className="text-[11px] font-semibold uppercase tracking-[0.03em]"
                      style={{ color: 'var(--ink-muted)' }}
                    >
                      {t(group.labelKey)}
                    </div>
                    {DIRECTORY_INDICES.filter((d) => d.category === group.key).map((idxItem) => {
                      const m = resolveIndexMetrics(idxItem)
                      return (
                        <button
                          key={idxItem.symbol}
                          type="button"
                          onClick={() =>
                            openInstrumentDossier({
                              symbol: idxItem.symbol,
                              market: idxItem.market,
                              currency: idxItem.currency
                            })
                          }
                          className="flex items-center justify-between gap-2 rounded-[6px] border px-2.5 py-1.5 text-left text-[12px] transition-colors hover:bg-[var(--bg-hover)]"
                          style={{
                            backgroundColor: 'var(--bg-subtle)',
                            borderColor: 'var(--border-hairline)'
                          }}
                        >
                          <span className="truncate font-medium" style={{ color: 'var(--ink-primary)' }}>
                            {idxItem.nameEn}
                          </span>
                          <span
                            className="shrink-0 font-mono text-[11.5px] tabular-nums"
                            style={{
                              color:
                                m.changePct === null
                                  ? 'var(--ink-muted)'
                                  : m.changePct > 0
                                    ? 'var(--pnl-up)'
                                    : m.changePct < 0
                                      ? 'var(--pnl-down)'
                                      : 'var(--ink-secondary)'
                            }}
                          >
                            {formatSignedPct(m.changePct)}
                          </span>
                        </button>
                      )
                    })}
                  </div>
                ))}
              </div>
            ) : null}
          </section>

          {/* Section 2: 2x3 Feature Grid */}
          <section data-testid="market-home-feature-grid" className="flex flex-col gap-2.5">
            <h2 className="m-0 text-[13.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
              {t('r5b23.marketHome.featureGridTitle')}
            </h2>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
              {orderedFeatureCards.map((card) => {
                const Icon = card.icon
                return (
                  <button
                    key={card.id}
                    type="button"
                    data-testid={`market-feature-card-${card.id}`}
                    onClick={() => setActiveTool(card.id)}
                    className="fv-panel flex items-start gap-3 p-3.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
                  >
                    <span
                      className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[8px] border"
                      style={{
                        backgroundColor: 'var(--accent-soft)',
                        borderColor: 'var(--accent-border)',
                        color: 'var(--accent)'
                      }}
                    >
                      <Icon size={16} strokeWidth={1.85} />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="text-[13px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                        {t(card.titleKey)}
                      </div>
                      <div className="mt-0.5 text-[11.5px] leading-[1.45]" style={{ color: 'var(--ink-muted)' }}>
                        {t(card.descKey)}
                      </div>
                    </div>
                  </button>
                )
              })}
            </div>
          </section>

          {/* Section 3: CNN Fear & Greed (Current | 1Y Trend) + Social Channel Sentiment */}
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            {/* Fear & Greed */}
            <section data-testid="market-fear-greed-card" className="fv-panel flex flex-col gap-3 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Gauge size={16} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
                  <h2 className="m-0 text-[13.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                    {t('r5b23.marketHome.fearGreedTitle')}
                  </h2>
                </div>
                <div className="fv-segmented">
                  <button
                    type="button"
                    data-testid="market-fg-tab-current"
                    data-active={fgTab === 'current' ? 'true' : 'false'}
                    onClick={() => setFgTab('current')}
                    className="fv-segmented-btn !h-6 !px-2.5 !text-[11px]"
                  >
                    {t('r5b23.marketHome.fgCurrent')}
                  </button>
                  <button
                    type="button"
                    data-testid="market-fg-tab-trend"
                    data-active={fgTab === 'trend' ? 'true' : 'false'}
                    onClick={() => setFgTab('trend')}
                    className="fv-segmented-btn !h-6 !px-2.5 !text-[11px]"
                  >
                    {t('r5b23.marketHome.fgTrend')}
                  </button>
                </div>
              </div>

              {fgTab === 'current' ? (
                fg && fg.isAvailable !== false && fg.score >= 0 ? (
                  <div className="flex flex-col gap-2">
                    <div className="flex items-baseline gap-3">
                      <span
                        className="font-mono text-[28px] font-semibold tabular-nums"
                        style={{ color: 'var(--ink-primary)' }}
                      >
                        {Math.round(fg.score)}
                      </span>
                      <Badge tone={fgRatingTone}>{isZh ? fg.labelZh : fg.labelEn}</Badge>
                    </div>
                    <div
                      className="h-2 w-full overflow-hidden rounded-full"
                      style={{ backgroundColor: 'var(--bg-subtle)' }}
                    >
                      <div
                        className="h-full rounded-full"
                        style={{
                          width: `${Math.max(0, Math.min(100, fg.score))}%`,
                          backgroundColor: 'var(--accent)'
                        }}
                      />
                    </div>
                  </div>
                ) : (
                  <div className="text-[12px]" style={{ color: 'var(--ink-muted)' }}>
                    {t('r5b23.marketHome.fgUnavailable')}
                  </div>
                )
              ) : (
                <div data-testid="market-fg-trend-panel" className="text-[12px]" style={{ color: 'var(--ink-muted)' }}>
                  {t('r5b23.marketHome.fgTrendEmpty')}
                </div>
              )}
            </section>

            {/* Social Channel Sentiment + US Sentiment Leaderboard */}
            <section data-testid="market-social-sentiment-card" className="fv-panel flex flex-col gap-2.5 p-4">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <MessageSquare size={15} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
                  <h2 className="m-0 text-[13.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                    {t('r5b23.marketHome.socialTitle')}
                  </h2>
                </div>
                <Badge tone="neutral">{t('r5b23.marketHome.predictionSlotBadge')}</Badge>
              </div>
              <p className="m-0 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                {t('r5b23.marketHome.socialSubtitle')}
              </p>
              <div
                className="rounded-[8px] border border-dashed px-3 py-3 text-[12px]"
                style={{
                  backgroundColor: 'var(--bg-subtle)',
                  borderColor: 'var(--border-hairline)',
                  color: 'var(--ink-secondary)'
                }}
              >
                {t('r5b23.marketHome.socialUnavailable')}
              </div>
            </section>
          </div>

          {/* Section 4: Custom Fund Watchlist */}
          <section data-testid="market-custom-watchlist" className="fv-panel flex flex-col gap-3 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <TrendingUp size={15} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
                <h2 className="m-0 text-[13.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                  {t('r5b23.marketHome.watchlistTitle')}
                </h2>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="fv-segmented">
                  {(
                    [
                      { id: 'custom', key: 'r5b23.marketHome.watchlistSortCustom' },
                      { id: 'desc', key: 'r5b23.marketHome.watchlistSortDesc' },
                      { id: 'asc', key: 'r5b23.marketHome.watchlistSortAsc' }
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      data-testid={`market-watchlist-sort-${opt.id}`}
                      data-active={watchlistSort === opt.id ? 'true' : 'false'}
                      onClick={() => setWatchlistSort(opt.id)}
                      className="fv-segmented-btn !h-6 !px-2 !text-[11px]"
                    >
                      {t(opt.key)}
                    </button>
                  ))}
                </div>

                <button
                  type="button"
                  data-testid="market-watchlist-edit-btn"
                  onClick={() => setWatchlistEditing((v) => !v)}
                  className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
                >
                  {watchlistEditing
                    ? t('r5b23.marketHome.watchlistDone')
                    : t('r5b23.marketHome.watchlistEdit')}
                </button>

                <button
                  type="button"
                  data-testid="market-watchlist-add-btn"
                  onClick={() => openModal('find_fund', { initialTab: 'direction' })}
                  className="fv-btn fv-btn-primary !h-7 !px-2.5 !text-[11.5px]"
                >
                  <Plus size={13} strokeWidth={2} />
                  <span>{t('r5b23.marketHome.watchlistAddBtn')}</span>
                </button>
              </div>
            </div>

            {watchlistItems.length === 0 ? (
              <div className="py-5 text-center text-[12px]" style={{ color: 'var(--ink-muted)' }}>
                {t('r5b23.marketHome.watchlistEmpty')}
              </div>
            ) : (
              <div className="divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
                {watchlistItems.map((item) => {
                  const retPct =
                    item.oneYearReturnBps !== null ? item.oneYearReturnBps / 100 : null
                  return (
                    <div
                      key={item.code}
                      data-testid={`market-watchlist-row-${item.code}`}
                      className="flex flex-wrap items-center justify-between gap-2 py-2.5"
                    >
                      <button
                        type="button"
                        onClick={() =>
                          openInstrumentDossier({
                            symbol: item.code,
                            market: 'CN_OTC_FUND',
                            currency: item.currency
                          })
                        }
                        className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                      >
                        <span
                          className="font-mono text-[12.5px] font-semibold tabular-nums"
                          style={{ color: 'var(--accent)' }}
                        >
                          {item.code}
                        </span>
                        <span
                          className="truncate text-[13px] font-medium"
                          style={{ color: 'var(--ink-primary)' }}
                        >
                          {item.name}
                        </span>
                        {item.isHeld ? (
                          <Badge tone="accent">{t('r5b23.marketHome.watchlistHeldBadge')}</Badge>
                        ) : null}
                      </button>

                      <div className="flex items-center gap-3 font-mono tabular-nums">
                        <span
                          className="text-[12.5px] font-semibold"
                          style={{
                            color:
                              retPct === null
                                ? 'var(--ink-muted)'
                                : retPct > 0
                                  ? 'var(--pnl-up)'
                                  : retPct < 0
                                    ? 'var(--pnl-down)'
                                    : 'var(--ink-primary)'
                          }}
                        >
                          {formatSignedPct(retPct)}
                        </span>
                        {watchlistEditing ? (
                          <button
                            type="button"
                            onClick={() => handleRemoveWatchlist(item.code)}
                            aria-label={t('r5b23.marketHome.watchlistRemove')}
                            className="fv-icon-btn !h-6 !w-6"
                            style={{ color: 'var(--status-danger)' }}
                          >
                            <Trash2 size={12.5} />
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => navigateToViewTab('holdings', 'lookthrough')}
                            className="fv-btn fv-btn-ghost !h-6 !px-2 !text-[11px]"
                          >
                            <Activity size={11.5} />
                            <span>{t('r5b23.marketHome.watchlistOpenDetail')}</span>
                          </button>
                        )}
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </section>
        </>
      )}
    </div>
  )
}
