import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Activity,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  BarChart3,
  Calendar,
  ChevronDown,
  ChevronUp,
  Flame,
  Globe,
  Grid2x2,
  Landmark,
  Plus,
  RefreshCw,
  Sparkles,
  Trash2,
  TrendingUp
} from 'lucide-react'
import { EXPANDED_QDII_FUND_CATALOG } from '@shared/engine/marketIntelligencePack'
import type {
  CategorizedIndicesBundle,
  MarketIndexDirectoryCategory,
  OvernightQuotesBundle
} from '@shared/schemas/round5PreloadTypes'
import type { CurrencyCode, Market } from '@shared/types/domain'
import type { ViewSlotProps } from '../App'
import { useAppStore } from '../stores/useAppStore'
import type { GildstepMarketRadarSnapshot } from '../types/gildstepMarket'
import { Badge } from '../components/common/Badge'
import {
  MarketCalendarRelatedPanel,
  type CalendarDataQuality,
  type MarketCalendarEventItem
} from '../components/wavec/MarketCalendarRelatedPanel'
import { SquarifiedHeatmapPanel } from '../components/market/SquarifiedHeatmapPanel'
import { XndxMonthlyMatrixPanel } from '../components/market/XndxMonthlyMatrixPanel'
import { HotConceptsPanel } from '../components/market/HotConceptsPanel'
import { DisclosuresDirectoryPanel } from '../components/market/DisclosuresDirectoryPanel'
import { PredictionMarketsPanel } from '../components/market/PredictionMarketsPanel'
import { FearGreedTrendPanel } from '../components/market/FearGreedTrendPanel'
import { SocialSentimentPanel } from '../components/market/SocialSentimentPanel'

export type MarketHomeToolId =
  | 'monthly'
  | 'heatmap'
  | 'concepts'
  | 'calendar'
  | 'disclosures'
  | 'prediction'

type WatchlistSortMode = 'custom' | 'desc' | 'asc'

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
  category: MarketIndexDirectoryCategory
  market: Market
  currency: CurrencyCode
  isReferenceFuturesOnly?: boolean
}

const TOP_CORE_INDICES: readonly CoreIndexSpec[] = [
  {
    symbol: '^NDX',
    trendMatchers: ['^NDX', 'NDX', 'QQQ'],
    nameEn: 'Nasdaq-100',
    category: 'us_broad',
    market: 'US',
    currency: 'USD'
  },
  {
    symbol: '^GSPC',
    trendMatchers: ['^GSPC', 'SPX', 'SPY'],
    nameEn: 'S&P 500',
    category: 'us_broad',
    market: 'US',
    currency: 'USD'
  },
  {
    symbol: '^DJI',
    trendMatchers: ['^DJI', 'DJI', 'DIA'],
    nameEn: 'Dow Jones Industrial Average',
    category: 'us_broad',
    market: 'US',
    currency: 'USD'
  }
] as const

const FALLBACK_DIRECTORY_INDICES: readonly CoreIndexSpec[] = [
  ...TOP_CORE_INDICES,
  { symbol: '^RUT', trendMatchers: ['^RUT'], nameEn: 'Russell 2000', category: 'us_broad', market: 'US', currency: 'USD' },
  { symbol: '^SOX', trendMatchers: ['^SOX', 'SMH'], nameEn: 'PHLX Semiconductor', category: 'us_sectors', market: 'US', currency: 'USD' },
  { symbol: 'XLK', trendMatchers: ['XLK'], nameEn: 'Technology Select Sector SPDR', category: 'us_sectors', market: 'US', currency: 'USD' },
  { symbol: 'SMH', trendMatchers: ['SMH'], nameEn: 'VanEck Semiconductor ETF', category: 'us_sectors', market: 'US', currency: 'USD' },
  { symbol: 'VGT', trendMatchers: ['VGT'], nameEn: 'Vanguard Information Tech ETF', category: 'us_sectors', market: 'US', currency: 'USD' },
  { symbol: 'NQ=F', trendMatchers: ['NQ=F'], nameEn: 'E-mini Nasdaq-100 Futures', category: 'index_futures', market: 'US', currency: 'USD', isReferenceFuturesOnly: true },
  { symbol: 'ES=F', trendMatchers: ['ES=F'], nameEn: 'E-mini S&P 500 Futures', category: 'index_futures', market: 'US', currency: 'USD', isReferenceFuturesOnly: true },
  { symbol: 'YM=F', trendMatchers: ['YM=F'], nameEn: 'Mini Dow Futures', category: 'index_futures', market: 'US', currency: 'USD', isReferenceFuturesOnly: true },
  { symbol: '000300.SS', trendMatchers: ['000300.SS'], nameEn: 'CSI 300', category: 'global', market: 'CN_A', currency: 'CNY' },
  { symbol: '^HSI', trendMatchers: ['^HSI'], nameEn: 'Hang Seng Index', category: 'global', market: 'HK', currency: 'HKD' },
  { symbol: '^HSTECH', trendMatchers: ['^HSTECH'], nameEn: 'Hang Seng TECH', category: 'global', market: 'HK', currency: 'HKD' },
  { symbol: '^N225', trendMatchers: ['^N225'], nameEn: 'Nikkei 225', category: 'global', market: 'JP', currency: 'JPY' },
  { symbol: '^GDAXI', trendMatchers: ['^GDAXI'], nameEn: 'DAX 40', category: 'global', market: 'US', currency: 'EUR' },
  { symbol: '^FTSE', trendMatchers: ['^FTSE'], nameEn: 'FTSE 100', category: 'global', market: 'US', currency: 'GBP' }
] as const

interface FeatureCardSpec {
  id: MarketHomeToolId
  icon: typeof BarChart3
  titleKey: string
  descKey: string
}

const FEATURE_CARDS: readonly FeatureCardSpec[] = [
  { id: 'monthly', icon: BarChart3, titleKey: 'r5b23.marketHome.featMonthly', descKey: 'r5b23.marketHome.featMonthlyDesc' },
  { id: 'heatmap', icon: Grid2x2, titleKey: 'r5b23.marketHome.featHeatmap', descKey: 'r5b23.marketHome.featHeatmapDesc' },
  { id: 'concepts', icon: Flame, titleKey: 'r5b23.marketHome.featConcepts', descKey: 'r5b23.marketHome.featConceptsDesc' },
  { id: 'calendar', icon: Calendar, titleKey: 'r5b23.marketHome.featCalendar', descKey: 'r5b23.marketHome.featCalendarDesc' },
  { id: 'disclosures', icon: Landmark, titleKey: 'r5b23.marketHome.featDisclosures', descKey: 'r5b23.marketHome.featDisclosuresDesc' },
  { id: 'prediction', icon: Sparkles, titleKey: 'r5b23.marketHome.featPrediction', descKey: 'r5b23.marketHome.featPredictionDesc' }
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
  initialTool,
  initialDirectoryExpanded = false,
  initialCategorizedIndices = null,
  initialOvernightBundle = null
}: ViewSlotProps & {
  initialTool?: MarketHomeToolId | null
  initialDirectoryExpanded?: boolean
  initialCategorizedIndices?: CategorizedIndicesBundle | null
  initialOvernightBundle?: OvernightQuotesBundle | null
}) {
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
  const [directoryExpanded, setDirectoryExpanded] = useState(initialDirectoryExpanded)
  const [categorizedIndices, setCategorizedIndices] = useState<CategorizedIndicesBundle | null>(
    initialCategorizedIndices
  )
  const [overnightBundle, setOvernightBundle] = useState<OvernightQuotesBundle | null>(
    initialOvernightBundle
  )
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

  const loadFeeds = useCallback(async () => {
    const marketBridge = typeof window !== 'undefined' ? window.gildstepMarket : undefined
    const r5 = typeof window !== 'undefined' ? window.gildstepRound5 : undefined
    setLoadingRadar(true)
    try {
      await Promise.all([
        (async () => {
          if (marketBridge?.getMarketRadarSnapshot) {
            const res = await marketBridge.getMarketRadarSnapshot({
              sessionMode: 'current',
              monthlyMatrixSymbol: '^NDX'
            })
            if (res && res.ok) setRadarSnapshot(res.data)
          }
        })(),
        (async () => {
          if (r5?.fetchCategorizedIndices) {
            const res = await r5.fetchCategorizedIndices()
            if (res && res.ok && res.data) setCategorizedIndices(res.data)
          }
        })(),
        (async () => {
          if (r5?.fetchOvernightQuotes) {
            const res = await r5.fetchOvernightQuotes({ symbols: ['QQQ', 'SPY', 'NVDA', 'AAPL'] })
            if (res && res.ok && res.data) setOvernightBundle(res.data)
          }
        })(),
        (async () => {
          if (r5?.listWatchlist) {
            const res = await r5.listWatchlist({ listKind: 'watchlist' })
            if (res && res.ok && Array.isArray(res.data) && res.data.length > 0) {
              const codes = res.data.map((row) => row.symbol.toUpperCase())
              setWatchlistCodes(codes)
              persistCustomWatchlistCodes(codes)
            }
          }
        })()
      ])
    } catch {
      // Honest degraded fallbacks
    } finally {
      setLoadingRadar(false)
    }
  }, [])

  const loadCalendar = useCallback(async () => {
    const r5 = typeof window !== 'undefined' ? window.gildstepRound5 : undefined
    const marketBridge = typeof window !== 'undefined' ? window.gildstepMarket : undefined
    setCalendarLoading(true)
    try {
      if (r5?.fetchCalendarWithRelevance) {
        const res = await r5.fetchCalendarWithRelevance({ watchlistFundCodes: watchlistCodes })
        if (res && res.ok && res.data && typeof res.data === 'object') {
          const d = res.data as {
            events?: MarketCalendarEventItem[]
            credibility?: { dataQuality?: CalendarDataQuality }
          }
          if (Array.isArray(d.events)) {
            setCalendarEvents(d.events)
            setCalendarQuality(d.credibility?.dataQuality ?? 'CONFIRMED')
            setCalendarReason(null)
            return
          }
        }
      }
      if (marketBridge?.fetchPublicMarketCalendar) {
        const res = await marketBridge.fetchPublicMarketCalendar({ daysAhead: 14 })
        if (res && res.ok) {
          setCalendarEvents(res.data.events)
          setCalendarQuality(res.data.dataQuality)
          setCalendarReason(res.data.unavailableReason)
          return
        }
      }
      setCalendarEvents([])
      setCalendarQuality('UNAVAILABLE')
      setCalendarReason('BRIDGE_UNAVAILABLE')
    } catch {
      setCalendarEvents([])
      setCalendarQuality('UNAVAILABLE')
      setCalendarReason('FETCH_FAILED')
    } finally {
      setCalendarLoading(false)
    }
  }, [watchlistCodes])

  useEffect(() => {
    void loadFeeds()
    if (!globalMarketTrends) {
      void loadGlobalMarketTrends({ rangeDays: 365 })
    }
  }, [globalMarketTrends, loadFeeds, loadGlobalMarketTrends])

  useEffect(() => {
    if (activeTool === 'calendar' && calendarEvents.length === 0 && !calendarLoading) {
      void loadCalendar()
    }
  }, [activeTool, calendarEvents.length, calendarLoading, loadCalendar])

  const heldSymbolSet = useMemo(
    () => new Set(positions.map((p) => p.asset.symbol.trim().toUpperCase())),
    [positions]
  )

  const syncWatchlistToIpc = useCallback((nextCodes: readonly string[]) => {
    persistCustomWatchlistCodes(nextCodes)
    const r5 = typeof window !== 'undefined' ? window.gildstepRound5 : undefined
    if (!r5?.saveWatchlistOrder) return
    const byCode = new Map(EXPANDED_QDII_FUND_CATALOG.map((c) => [c.fundCode.toUpperCase(), c]))
    void r5.saveWatchlistOrder({
      listKind: 'watchlist',
      items: nextCodes.map((code, idx) => {
        const cat = byCode.get(code.toUpperCase())
        return {
          symbol: code.toUpperCase(),
          market: cat ? 'CN_OTC_FUND' : 'US',
          displayName: cat ? cat.fundNameEn : code.toUpperCase(),
          currency: cat ? cat.currency : 'USD',
          sortOrder: idx
        }
      })
    })
  }, [])

  const handleToggleWatchlistSymbol = useCallback(
    (symbol: string) => {
      const upper = symbol.trim().toUpperCase()
      setWatchlistCodes((prev) => {
        const next = prev.includes(upper)
          ? prev.filter((c) => c !== upper)
          : [...prev, upper]
        syncWatchlistToIpc(next)
        return next
      })
    },
    [syncWatchlistToIpc]
  )

  const handleMoveWatchlist = (idx: number, delta: -1 | 1) => {
    const nextIdx = idx + delta
    if (nextIdx < 0 || nextIdx >= watchlistCodes.length) return
    const copy = [...watchlistCodes]
    const [moved] = copy.splice(idx, 1)
    copy.splice(nextIdx, 0, moved)
    setWatchlistCodes(copy)
    syncWatchlistToIpc(copy)
  }

  const handleRemoveWatchlist = (code: string) => {
    const next = watchlistCodes.filter((c) => c.toUpperCase() !== code.toUpperCase())
    setWatchlistCodes(next)
    syncWatchlistToIpc(next)
  }

  const resolveIndexMetrics = useCallback(
    (spec: CoreIndexSpec) => {
      const catHit = categorizedIndices?.categories[spec.category]?.find(
        (r) => r.symbol.toUpperCase() === spec.symbol.toUpperCase()
      )
      const radarHit = radarSnapshot?.usBenchmarks.find(
        (b) => b.symbol.toUpperCase() === spec.symbol.toUpperCase()
      )
      const pulseHit = benchmarkPulse.find(
        (b) =>
          b.symbol != null &&
          spec.trendMatchers.some((m) => b.symbol!.toUpperCase() === m.toUpperCase())
      )
      const trendHit = globalMarketTrends?.indices.find((s) =>
        spec.trendMatchers.some((m) => s.symbol.toUpperCase() === m.toUpperCase())
      )

      let drawdown52wPct: number | null =
        catHit?.drawdownFrom52wPeakBps !== null && catHit?.drawdownFrom52wPeakBps !== undefined
          ? catHit.drawdownFrom52wPeakBps / 100
          : null

      if (drawdown52wPct === null && trendHit && trendHit.series.length >= 2) {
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

      const price = catHit?.price ?? radarHit?.price ?? trendHit?.latestClose ?? null
      const changePct =
        catHit?.changeBps !== null && catHit?.changeBps !== undefined
          ? catHit.changeBps / 100
          : radarHit?.changePct ??
            trendHit?.dayChangePct ??
            (pulseHit?.changeBps !== null && pulseHit?.changeBps !== undefined
              ? pulseHit.changeBps / 100
              : null)

      return { price, changePct, drawdown52wPct }
    },
    [benchmarkPulse, categorizedIndices, globalMarketTrends, radarSnapshot]
  )

  const liveChangeBpsBySymbol = useMemo(() => {
    const map: Record<string, number | null> = {}
    for (const [sym, q] of Object.entries(radarSnapshot?.liveUsQuotesBySymbol ?? {})) {
      map[sym.toUpperCase()] = q.changeBps
    }
    for (const q of overnightBundle?.quotes ?? []) {
      map[q.symbol.toUpperCase()] = q.activeChangeBps
    }
    return map
  }, [overnightBundle, radarSnapshot])

  const orderedFeatureCards = useMemo(() => {
    const pinned = uiPreferences.pinnedMarketTools ?? []
    const pinnedSet = new Set(pinned)
    return [
      ...FEATURE_CARDS.filter((c) => pinnedSet.has(c.id)),
      ...FEATURE_CARDS.filter((c) => !pinnedSet.has(c.id))
    ]
  }, [uiPreferences.pinnedMarketTools])

  const watchlistItems = useMemo(() => {
    const byCode = new Map(EXPANDED_QDII_FUND_CATALOG.map((item) => [item.fundCode.toUpperCase(), item]))
    const rows = watchlistCodes.map((rawCode, idx) => {
      const code = rawCode.trim().toUpperCase()
      const cat = byCode.get(code)
      return {
        code,
        idx,
        name: cat ? (isZh ? cat.fundNameZh : cat.fundNameEn) : code,
        currency: (cat?.currency ?? 'CNY') as CurrencyCode,
        oneYearReturnBps: cat?.defaultOneYearReturnBps ?? null,
        isHeld: heldSymbolSet.has(code)
      }
    })
    if (watchlistSort === 'desc') {
      rows.sort((a, b) => (b.oneYearReturnBps ?? -999_999) - (a.oneYearReturnBps ?? -999_999))
    } else if (watchlistSort === 'asc') {
      rows.sort((a, b) => (a.oneYearReturnBps ?? 999_999) - (b.oneYearReturnBps ?? 999_999))
    }
    return rows
  }, [heldSymbolSet, isZh, watchlistCodes, watchlistSort])

  const primaryOvernightQuote = overnightBundle?.quotes[0] ?? null

  return (
    <div
      data-testid="market-home-view"
      className="fv-page-container flex flex-col gap-4 px-4 py-4 lg:px-6 2xl:px-8"
    >
      {/* Header + Overnight / Extended Session Status */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1
            className="m-0 flex flex-wrap items-center gap-2 text-[20px] font-semibold tracking-[-0.02em]"
            style={{ color: 'var(--ink-primary)' }}
          >
            <Globe size={18} strokeWidth={1.9} style={{ color: 'var(--accent)' }} />
            <span>{t('r5b23.marketHome.title')}</span>
            {primaryOvernightQuote ? (
              <Badge tone={primaryOvernightQuote.sessionState === 'OVERNIGHT' ? 'accent' : 'neutral'}>
                <span data-testid="market-overnight-session-badge">
                  {t(`r5b45.session.${primaryOvernightQuote.sessionState}`)}
                </span>
              </Badge>
            ) : null}
          </h1>
          <p className="mt-0.5 mb-0 text-[12.5px]" style={{ color: 'var(--ink-muted)' }}>
            {t('r5b23.marketHome.subtitle')}
          </p>
          {primaryOvernightQuote?.degradedFromOvernight ? (
            <div data-testid="market-overnight-degraded-note" className="mt-1 text-[11px]" style={{ color: 'var(--status-warn)' }}>
              {t('r5b45.session.degradedNote')}
            </div>
          ) : null}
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
              void loadFeeds()
              void loadGlobalMarketTrends({ rangeDays: 365 })
            }}
            className="fv-btn !h-8 !text-[12px]"
          >
            <RefreshCw size={13} strokeWidth={1.85} className={loadingRadar ? 'animate-spin' : ''} />
            <span>{t('r5b23.marketHome.refreshAll')}</span>
          </button>
        </div>
      </div>

      {/* Sub-view mode for all 6 dedicated Batch 4 panels */}
      {activeTool ? (
        <section data-testid={`market-home-tool-${activeTool}`} className="flex flex-col gap-3">
          {activeTool === 'monthly' ? (
            <XndxMonthlyMatrixPanel />
          ) : activeTool === 'heatmap' ? (
            <SquarifiedHeatmapPanel
              onSelectSymbol={(target) =>
                openInstrumentDossier({
                  symbol: target.symbol,
                  market: target.market,
                  currency: target.currency
                })
              }
            />
          ) : activeTool === 'concepts' ? (
            <HotConceptsPanel
              liveChangeBpsBySymbol={liveChangeBpsBySymbol}
              watchedSymbols={watchlistCodes}
              onToggleWatchlist={(sym) => handleToggleWatchlistSymbol(sym)}
              onSelectSymbol={(target) =>
                openInstrumentDossier({
                  symbol: target.symbol,
                  market: target.market,
                  currency: target.currency
                })
              }
            />
          ) : activeTool === 'calendar' ? (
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
          ) : activeTool === 'disclosures' ? (
            <DisclosuresDirectoryPanel />
          ) : (
            <PredictionMarketsPanel />
          )}
        </section>
      ) : (
        <>
          {/* Section 1: Top 3 US Core Index Cards + 4-Category Market Indices Directory */}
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
                {(['us_broad', 'us_sectors', 'index_futures', 'global'] as const).map((catKey) => {
                  const liveRows = categorizedIndices?.categories[catKey]
                  const rows = liveRows && liveRows.length > 0
                    ? liveRows.map((r) => ({
                        symbol: r.symbol,
                        name: isZh ? r.nameZh : r.nameEn,
                        changePct: r.changeBps !== null ? r.changeBps / 100 : null,
                        drawdownPct: r.drawdownFrom52wPeakBps !== null ? r.drawdownFrom52wPeakBps / 100 : null,
                        currency: r.currency,
                        market: (r.currency === 'CNY' ? 'CN_A' : r.currency === 'HKD' ? 'HK' : r.currency === 'JPY' ? 'JP' : 'US') as Market,
                        isFutures: r.isReferenceFuturesOnly
                      }))
                    : FALLBACK_DIRECTORY_INDICES.filter((d) => d.category === catKey).map((d) => {
                        const m = resolveIndexMetrics(d)
                        return {
                          symbol: d.symbol,
                          name: d.nameEn,
                          changePct: m.changePct,
                          drawdownPct: m.drawdown52wPct,
                          currency: d.currency,
                          market: d.market,
                          isFutures: Boolean(d.isReferenceFuturesOnly)
                        }
                      })

                  return (
                    <div key={catKey} data-testid={`market-index-dir-${catKey}`} className="flex flex-col gap-1.5">
                      <div className="text-[11px] font-semibold uppercase tracking-[0.03em]" style={{ color: 'var(--ink-muted)' }}>
                        {t(`r5b45.indices.${catKey}`)}
                      </div>
                      {catKey === 'index_futures' ? (
                        <div className="text-[10px]" style={{ color: 'var(--status-warn)' }}>
                          {t('r5b45.indices.futuresDisclaimer')}
                        </div>
                      ) : null}
                      {rows.map((idxItem) => (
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
                          <div className="min-w-0">
                            <div className="truncate font-medium" style={{ color: 'var(--ink-primary)' }}>
                              {idxItem.name}
                            </div>
                            {idxItem.drawdownPct !== null ? (
                              <div className="font-mono text-[10px]" style={{ color: 'var(--ink-muted)' }}>
                                52W: {idxItem.drawdownPct.toFixed(1)}%
                              </div>
                            ) : null}
                          </div>
                          <span
                            className="shrink-0 font-mono text-[11.5px] tabular-nums"
                            style={{
                              color:
                                idxItem.changePct === null
                                  ? 'var(--ink-muted)'
                                  : idxItem.changePct > 0
                                    ? 'var(--pnl-up)'
                                    : idxItem.changePct < 0
                                      ? 'var(--pnl-down)'
                                      : 'var(--ink-secondary)'
                            }}
                          >
                            {formatSignedPct(idxItem.changePct)}
                          </span>
                        </button>
                      ))}
                    </div>
                  )
                })}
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

          {/* Section 3: Live CNN Fear & Greed (Current | 1Y Trend) + Social Sentiment & US Leaderboard */}
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            <div data-testid="market-fear-greed-card">
              <FearGreedTrendPanel />
            </div>
            <div data-testid="market-social-sentiment-card">
              <SocialSentimentPanel />
            </div>
          </div>

          {/* Section 4: Custom Fund Watchlist (IPC + LocalStorage Synced w/ Reorder) */}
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

                      <div className="flex items-center gap-2 font-mono tabular-nums">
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
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              disabled={item.idx === 0}
                              onClick={() => handleMoveWatchlist(item.idx, -1)}
                              className="fv-icon-btn !h-6 !w-6"
                            >
                              <ArrowUp size={12} />
                            </button>
                            <button
                              type="button"
                              disabled={item.idx === watchlistCodes.length - 1}
                              onClick={() => handleMoveWatchlist(item.idx, 1)}
                              className="fv-icon-btn !h-6 !w-6"
                            >
                              <ArrowDown size={12} />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleRemoveWatchlist(item.code)}
                              aria-label={t('r5b23.marketHome.watchlistRemove')}
                              className="fv-icon-btn !h-6 !w-6"
                              style={{ color: 'var(--status-danger)' }}
                            >
                              <Trash2 size={12.5} />
                            </button>
                          </div>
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
