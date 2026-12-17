import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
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
  Search,
  Sparkles,
  Trash2,
  TrendingDown,
  TrendingUp
} from 'lucide-react'
import { EXPANDED_QDII_FUND_CATALOG } from '@shared/engine/marketIntelligencePack'
import type { CanonicalMarketSessionState } from '@shared/engine/marketQuoteNormalizer'
import type {
  CategorizedIndicesBundle,
  EnrichedRealCalendarEventDto,
  MarketIndexDirectoryCategory,
  OvernightQuotesBundle
} from '@shared/schemas/round5PreloadTypes'
import type { CurrencyCode, Market } from '@shared/types/domain'
import type { ViewSlotProps } from '../App'
import { useAppStore } from '../stores/useAppStore'
import type {
  GildstepMarketRadarSnapshot,
  GildstepSymbolSearchItem
} from '../types/gildstepMarket'
import { Badge } from '../components/common/Badge'
import {
  MarketCalendarRelatedPanel,
  type CalendarDataQuality,
  type MarketCalendarEventItem,
  type MarketCalendarEventKind
} from '../components/wavec/MarketCalendarRelatedPanel'
import { SquarifiedHeatmapPanel } from '../components/market/SquarifiedHeatmapPanel'
import { XndxMonthlyMatrixPanel } from '../components/market/XndxMonthlyMatrixPanel'
import { HotConceptsPanel } from '../components/market/HotConceptsPanel'
import { DisclosuresDirectoryPanel } from '../components/market/DisclosuresDirectoryPanel'
import { PredictionMarketsPanel } from '../components/market/PredictionMarketsPanel'
import { FearGreedTrendPanel } from '../components/market/FearGreedTrendPanel'
import { FlashNews48hPanel } from '../components/market/FlashNews48hPanel'

export type MarketHomeToolId =
  | 'monthly'
  | 'heatmap'
  | 'concepts'
  | 'calendar'
  | 'disclosures'
  | 'prediction'

type WatchlistSortMode = 'custom' | 'desc' | 'asc'
type WatchlistMetricMode = 'day' | '1y'

interface WatchlistEntry {
  symbol: string
  market: Market
  displayName: string
  currency: CurrencyCode
}

const WATCHLIST_STORAGE_KEY = 'gildstep.marketHome.customWatchlist.v2'
const DEFAULT_WATCHED_FUND_CODES: readonly string[] = [] as const

function loadCustomWatchlistEntries(): WatchlistEntry[] {
  if (typeof window === 'undefined') return []
  try {
    const raw = window.localStorage.getItem(WATCHLIST_STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    const out: WatchlistEntry[] = []
    for (const item of parsed) {
      if (
        item &&
        typeof item === 'object' &&
        typeof (item as { symbol?: unknown }).symbol === 'string' &&
        (item as { symbol: string }).symbol.trim().length > 0
      ) {
        const row = item as Partial<WatchlistEntry>
        out.push({
          symbol: row.symbol!.trim().toUpperCase(),
          market: (row.market ?? 'US') as Market,
          displayName: row.displayName?.trim() || row.symbol!.trim().toUpperCase(),
          currency: (row.currency ?? 'USD') as CurrencyCode
        })
      }
    }
    return out
  } catch {
    return []
  }
}

function persistCustomWatchlistEntries(entries: readonly WatchlistEntry[]): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(WATCHLIST_STORAGE_KEY, JSON.stringify(entries))
  } catch {
    // Ignore storage write errors
  }
}

interface CoreIndexSpec {
  symbol: string
  nameKey: string
  nameEn: string
  category: MarketIndexDirectoryCategory
  market: Market
  currency: CurrencyCode
  isReferenceFuturesOnly?: boolean
}

const TOP_CORE_INDICES: readonly CoreIndexSpec[] = [
  {
    symbol: '^NDX',
    nameKey: 'r6.indices.ndx',
    nameEn: 'Nasdaq-100',
    category: 'us_broad',
    market: 'US',
    currency: 'USD'
  },
  {
    symbol: '^GSPC',
    nameKey: 'r6.indices.sp500',
    nameEn: 'S&P 500',
    category: 'us_broad',
    market: 'US',
    currency: 'USD'
  },
  {
    symbol: '^DJI',
    nameKey: 'r6.indices.dji',
    nameEn: 'Dow Jones Industrial Average',
    category: 'us_broad',
    market: 'US',
    currency: 'USD'
  }
] as const

const SEVEN_DRAWDOWN_CORE_INDICES: readonly CoreIndexSpec[] = [
  ...TOP_CORE_INDICES,
  {
    symbol: '000300.SS',
    nameKey: 'r6.indices.csi300',
    nameEn: 'CSI 300',
    category: 'global',
    market: 'CN_A',
    currency: 'CNY'
  },
  {
    symbol: '^HSI',
    nameKey: 'r6.indices.hsi',
    nameEn: 'Hang Seng Index',
    category: 'global',
    market: 'HK',
    currency: 'HKD'
  },
  {
    symbol: '^HSTECH',
    nameKey: 'r6.indices.hstech',
    nameEn: 'Hang Seng TECH',
    category: 'global',
    market: 'HK',
    currency: 'HKD'
  },
  {
    symbol: '^N225',
    nameKey: 'r6.indices.n225',
    nameEn: 'Nikkei 225',
    category: 'global',
    market: 'JP',
    currency: 'JPY'
  }
] as const

const FALLBACK_DIRECTORY_INDICES: readonly CoreIndexSpec[] = [
  ...TOP_CORE_INDICES,
  { symbol: '^RUT', nameKey: 'r6.indices.rut', nameEn: 'Russell 2000', category: 'us_broad', market: 'US', currency: 'USD' },
  { symbol: '^SOX', nameKey: 'r6.indices.sox', nameEn: 'PHLX Semiconductor', category: 'us_sectors', market: 'US', currency: 'USD' },
  { symbol: 'XLK', nameKey: 'r6.indices.xlk', nameEn: 'Technology Select Sector SPDR', category: 'us_sectors', market: 'US', currency: 'USD' },
  { symbol: 'SMH', nameKey: 'r6.indices.smh', nameEn: 'VanEck Semiconductor ETF', category: 'us_sectors', market: 'US', currency: 'USD' },
  { symbol: 'VGT', nameKey: 'r6.indices.vgt', nameEn: 'Vanguard Information Tech ETF', category: 'us_sectors', market: 'US', currency: 'USD' },
  { symbol: 'NQ=F', nameKey: 'r6.indices.nqf', nameEn: 'E-mini Nasdaq-100 Futures', category: 'index_futures', market: 'US', currency: 'USD', isReferenceFuturesOnly: true },
  { symbol: 'ES=F', nameKey: 'r6.indices.esf', nameEn: 'E-mini S&P 500 Futures', category: 'index_futures', market: 'US', currency: 'USD', isReferenceFuturesOnly: true },
  { symbol: 'YM=F', nameKey: 'r6.indices.ymf', nameEn: 'Mini Dow Futures', category: 'index_futures', market: 'US', currency: 'USD', isReferenceFuturesOnly: true },
  { symbol: '000300.SS', nameKey: 'r6.indices.csi300', nameEn: 'CSI 300', category: 'global', market: 'CN_A', currency: 'CNY' },
  { symbol: '^HSI', nameKey: 'r6.indices.hsi', nameEn: 'Hang Seng Index', category: 'global', market: 'HK', currency: 'HKD' },
  { symbol: '^HSTECH', nameKey: 'r6.indices.hstech', nameEn: 'Hang Seng TECH', category: 'global', market: 'HK', currency: 'HKD' },
  { symbol: '^N225', nameKey: 'r6.indices.n225', nameEn: 'Nikkei 225', category: 'global', market: 'JP', currency: 'JPY' },
  { symbol: '^GDAXI', nameKey: 'r6.indices.gdaxi', nameEn: 'DAX 40', category: 'global', market: 'US', currency: 'EUR' },
  { symbol: '^FTSE', nameKey: 'r6.indices.ftse', nameEn: 'FTSE 100', category: 'global', market: 'US', currency: 'GBP' }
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
  if (val === null || val === undefined || !Number.isFinite(val)) return '—'
  return `${val > 0 ? '+' : ''}${val.toFixed(2)}%`
}

function formatPrice(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—'
  return val.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

function formatShortTimestamp(iso: string | null | undefined): string {
  if (!iso) return '—'
  return iso.length >= 16 ? iso.slice(5, 16).replace('T', ' ') : iso.slice(0, 10)
}

function mapRealEventKind(kind: EnrichedRealCalendarEventDto['kind']): MarketCalendarEventKind {
  switch (kind) {
    case 'EARNINGS':
      return 'earnings'
    case 'DIVIDEND':
      return 'dividend'
    case 'HOLIDAY':
      return 'holiday'
    default:
      return 'macro'
  }
}

function mapEnrichedCalendarEvent(
  ev: EnrichedRealCalendarEventDto,
  isZh: boolean
): MarketCalendarEventItem {
  return {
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
    kind: mapRealEventKind(ev.kind),
    market: ev.market ?? undefined,
    symbol: ev.symbol ?? undefined,
    description: (isZh ? ev.descriptionZh : ev.descriptionEn) ?? undefined,
    source: ev.credibility.source,
    verified: ev.verificationState === 'confirmed' && ev.isIcsEligible,
    dataQuality: ev.credibility.dataQuality
  }
}

function canonicalSessionKey(state: CanonicalMarketSessionState | null | undefined): string {
  switch (state) {
    case 'PRE_MARKET':
      return 'r6.session.PRE_MARKET'
    case 'REGULAR':
      return 'r6.session.REGULAR'
    case 'POST_MARKET':
      return 'r6.session.POST_MARKET'
    case 'OVERNIGHT':
      return 'r6.session.OVERNIGHT'
    case 'CLOSED':
      return 'r6.session.CLOSED'
    default:
      return 'r6.session.UNKNOWN'
  }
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
  const fundDisclosures = useAppStore((s) => s.fundDisclosures)
  const uiPreferences = useAppStore((s) => s.uiPreferences)
  const openModal = useAppStore((s) => s.openModal)
  const openInstrumentDossier = useAppStore((s) => s.openInstrumentDossier)
  const pendingViewTab = useAppStore((s) => s.pendingViewTab)
  const consumePendingViewTab = useAppStore((s) => s.consumePendingViewTab)
  const setLiveIndexSnapshots = useAppStore((s) => s.setLiveIndexSnapshots)
  const marketDataSourcePreference = useAppStore((s) => s.marketDataSourcePreference)
  const openSettingsSection = useAppStore((s) => s.openSettingsSection)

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
  const [watchlistEntries, setWatchlistEntries] = useState<WatchlistEntry[]>(() =>
    loadCustomWatchlistEntries()
  )
  const [watchlistSort, setWatchlistSort] = useState<WatchlistSortMode>('custom')
  const [watchlistMetric, setWatchlistMetric] = useState<WatchlistMetricMode>('day')
  const [watchlistEditing, setWatchlistEditing] = useState(false)
  const [watchlistSearchQuery, setWatchlistSearchQuery] = useState('')
  const [watchlistSearchMatches, setWatchlistSearchMatches] = useState<GildstepSymbolSearchItem[]>([])
  const [searchingWatchlist, setSearchingWatchlist] = useState(false)
  const [radarSnapshot, setRadarSnapshot] = useState<GildstepMarketRadarSnapshot | null>(null)
  const [loadingRadar, setLoadingRadar] = useState(false)

  const [calendarEvents, setCalendarEvents] = useState<MarketCalendarEventItem[]>([])
  const [calendarLoading, setCalendarLoading] = useState(false)
  const [calendarQuality, setCalendarQuality] = useState<CalendarDataQuality | undefined>(undefined)
  const [calendarReason, setCalendarReason] = useState<string | null>(null)
  const calendarFetchedRef = useRef(false)

  const watchlistCodes = useMemo(
    () =>
      watchlistEntries.length > 0
        ? watchlistEntries.map((e) => e.symbol)
        : [...DEFAULT_WATCHED_FUND_CODES],
    [watchlistEntries]
  )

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
            if (res && res.ok && res.data) {
              setCategorizedIndices(res.data)
              if (res.data.snapshotsBySymbol) {
                setLiveIndexSnapshots(res.data.snapshotsBySymbol)
              }
            }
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
            if (res && res.ok && Array.isArray(res.data)) {
              const next: WatchlistEntry[] = res.data.map((row) => ({
                symbol: row.symbol.trim().toUpperCase(),
                market: row.market,
                displayName: row.displayName || row.symbol.trim().toUpperCase(),
                currency: row.currency
              }))
              setWatchlistEntries(next)
              persistCustomWatchlistEntries(next)
            }
          }
        })()
      ])
    } catch {
      // Honest degraded fallbacks
    } finally {
      setLoadingRadar(false)
    }
  }, [setLiveIndexSnapshots])

  const loadCalendar = useCallback(async () => {
    const r5 = typeof window !== 'undefined' ? window.gildstepRound5 : undefined
    const marketBridge = typeof window !== 'undefined' ? window.gildstepMarket : undefined
    setCalendarLoading(true)
    calendarFetchedRef.current = true
    try {
      if (r5?.fetchCalendarWithRelevance) {
        const res = await r5.fetchCalendarWithRelevance({ watchlistFundCodes: watchlistCodes })
        if (res && res.ok && res.data) {
          const mapped = res.data.events.map((ev) => mapEnrichedCalendarEvent(ev, isZh))
          setCalendarEvents(mapped)
          setCalendarQuality(res.data.credibility.dataQuality)
          setCalendarReason(
            res.data.credibility.dataQuality === 'UNAVAILABLE'
              ? res.data.credibility.unavailableReasonCode ?? null
              : null
          )
          return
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
  }, [isZh, watchlistCodes])

  useEffect(() => {
    void loadFeeds()
  }, [loadFeeds])

  useEffect(() => {
    if (activeTool === 'calendar' && !calendarFetchedRef.current && !calendarLoading) {
      void loadCalendar()
    }
  }, [activeTool, calendarLoading, loadCalendar])

  // Live type-to-match stock/ETF/fund search for Watchlist (ZERO results on empty query!)
  useEffect(() => {
    const q = watchlistSearchQuery.trim()
    if (!q) {
      setWatchlistSearchMatches([])
      setSearchingWatchlist(false)
      return
    }
    const bridge = typeof window !== 'undefined' ? window.gildstepMarket : undefined
    if (!bridge?.searchSymbols) {
      setWatchlistSearchMatches([])
      return
    }
    let cancelled = false
    setSearchingWatchlist(true)
    const timer = setTimeout(() => {
      void bridge
        .searchSymbols({
          query: q,
          allowOnline: uiPreferences.allowOnlineSymbolSearch,
          limit: 10
        })
        .then((res) => {
          if (cancelled) return
          if (res && res.ok && Array.isArray(res.data)) {
            setWatchlistSearchMatches(res.data)
          } else {
            setWatchlistSearchMatches([])
          }
        })
        .catch(() => {
          if (!cancelled) setWatchlistSearchMatches([])
        })
        .finally(() => {
          if (!cancelled) setSearchingWatchlist(false)
        })
    }, 180)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [uiPreferences.allowOnlineSymbolSearch, watchlistSearchQuery])

  const heldSymbolSet = useMemo(
    () => new Set(positions.map((p) => p.asset.symbol.trim().toUpperCase())),
    [positions]
  )

  const syncWatchlistToIpc = useCallback((nextEntries: readonly WatchlistEntry[]) => {
    persistCustomWatchlistEntries(nextEntries)
    const r5 = typeof window !== 'undefined' ? window.gildstepRound5 : undefined
    if (!r5?.saveWatchlistOrder) return
    void r5.saveWatchlistOrder({
      listKind: 'watchlist',
      items: nextEntries.map((item, idx) => ({
        symbol: item.symbol.toUpperCase(),
        market: item.market,
        displayName: item.displayName,
        currency: item.currency,
        sortOrder: idx
      }))
    })
  }, [])

  const handleAddWatchlistItem = useCallback(
    (item: WatchlistEntry) => {
      const upper = item.symbol.trim().toUpperCase()
      setWatchlistEntries((prev) => {
        if (prev.some((e) => e.symbol === upper)) return prev
        const next = [...prev, { ...item, symbol: upper }]
        syncWatchlistToIpc(next)
        return next
      })
      setWatchlistSearchQuery('')
      setWatchlistSearchMatches([])
    },
    [syncWatchlistToIpc]
  )

  const handleToggleWatchlistSymbol = useCallback(
    (symbol: string) => {
      const upper = symbol.trim().toUpperCase()
      const byCode = new Map(EXPANDED_QDII_FUND_CATALOG.map((c) => [c.fundCode.toUpperCase(), c]))
      setWatchlistEntries((prev) => {
        const exists = prev.some((c) => c.symbol === upper)
        const next = exists
          ? prev.filter((c) => c.symbol !== upper)
          : [
              ...prev,
              (() => {
                const cat = byCode.get(upper)
                return {
                  symbol: upper,
                  market: (cat ? 'CN_OTC_FUND' : 'US') as Market,
                  displayName: cat ? (isZh ? cat.fundNameZh : cat.fundNameEn) : upper,
                  currency: (cat ? cat.currency : 'USD') as CurrencyCode
                }
              })()
            ]
        syncWatchlistToIpc(next)
        return next
      })
    },
    [isZh, syncWatchlistToIpc]
  )

  const handleMoveWatchlist = (idx: number, delta: -1 | 1) => {
    const nextIdx = idx + delta
    if (nextIdx < 0 || nextIdx >= watchlistEntries.length) return
    const copy = [...watchlistEntries]
    const [moved] = copy.splice(idx, 1)
    copy.splice(nextIdx, 0, moved)
    setWatchlistEntries(copy)
    syncWatchlistToIpc(copy)
  }

  const handleRemoveWatchlist = (code: string) => {
    const next = watchlistEntries.filter((c) => c.symbol.toUpperCase() !== code.toUpperCase())
    setWatchlistEntries(next)
    syncWatchlistToIpc(next)
  }

  /**
   * Resolves exact-symbol live metrics from the single unified snapshot source
   * (`categorizedIndices.snapshotsBySymbol` & `categorizedIndices.categories`).
   * NEVER substitutes ETF proxies (`QQQ`/`SPY`/`DIA`) for official index levels (`^NDX`/`^GSPC`/`^DJI`).
   */
  const resolveIndexMetrics = useCallback(
    (spec: CoreIndexSpec) => {
      const symUpper = spec.symbol.toUpperCase()
      const unified =
        categorizedIndices?.snapshotsBySymbol?.[spec.symbol] ??
        categorizedIndices?.snapshotsBySymbol?.[symUpper]
      const catHit = categorizedIndices?.categories[spec.category]?.find(
        (r) => r.symbol.toUpperCase() === symUpper
      )
      const radarHit = radarSnapshot?.usBenchmarks.find(
        (b) => b.symbol.toUpperCase() === symUpper
      )

      const price = unified?.price ?? catHit?.price ?? radarHit?.price ?? null
      const changePct =
        unified?.changeBps !== null && unified?.changeBps !== undefined
          ? unified.changeBps / 100
          : catHit?.changeBps !== null && catHit?.changeBps !== undefined
            ? catHit.changeBps / 100
            : radarHit?.changePct ?? null
      const fiftyTwoWeekHigh = unified?.fiftyTwoWeekHigh ?? catHit?.fiftyTwoWeekHigh ?? null
      const drawdown52wPct =
        unified?.drawdownFrom52wHighBps !== null && unified?.drawdownFrom52wHighBps !== undefined
          ? unified.drawdownFrom52wHighBps / 100
          : catHit?.drawdownFrom52wPeakBps !== null && catHit?.drawdownFrom52wPeakBps !== undefined
            ? catHit.drawdownFrom52wPeakBps / 100
            : null
      const marketState: CanonicalMarketSessionState =
        unified?.marketState ?? catHit?.marketState ?? 'UNKNOWN'
      const observedAt = unified?.observedAt ?? catHit?.observedAt ?? categorizedIndices?.fetchedAt ?? null

      return { price, changePct, fiftyTwoWeekHigh, drawdown52wPct, marketState, observedAt }
    },
    [categorizedIndices, radarSnapshot]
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
    const rows = watchlistEntries.map((entry, idx) => {
      const code = entry.symbol.trim().toUpperCase()
      const cat = byCode.get(code)
      const unified = categorizedIndices?.snapshotsBySymbol?.[code]
      const usLive = radarSnapshot?.liveUsQuotesBySymbol?.[code]
      const dayChangeBps =
        unified?.changeBps ??
        (usLive ? usLive.changeBps : null) ??
        liveChangeBpsBySymbol[code] ??
        null
      const latestPrice = unified?.price ?? usLive?.price ?? null
      const observedAt = unified?.observedAt ?? null
      return {
        code,
        idx,
        market: entry.market,
        name: cat ? (isZh ? cat.fundNameZh : cat.fundNameEn) : entry.displayName || code,
        currency: entry.currency,
        latestPrice,
        dayChangeBps,
        oneYearReturnBps: null as number | null,
        observedAt,
        isHeld: heldSymbolSet.has(code)
      }
    })
    const sortValue = (r: (typeof rows)[number]): number | null =>
      watchlistMetric === 'day' ? r.dayChangeBps : r.oneYearReturnBps
    if (watchlistSort === 'desc') {
      rows.sort((a, b) => (sortValue(b) ?? -999_999) - (sortValue(a) ?? -999_999))
    } else if (watchlistSort === 'asc') {
      rows.sort((a, b) => (sortValue(a) ?? 999_999) - (sortValue(b) ?? 999_999))
    }
    return rows
  }, [
    categorizedIndices?.snapshotsBySymbol,
    heldSymbolSet,
    isZh,
    liveChangeBpsBySymbol,
    radarSnapshot?.liveUsQuotesBySymbol,
    watchlistEntries,
    watchlistMetric,
    watchlistSort
  ])

  const primaryOvernightQuote = overnightBundle?.quotes[0] ?? null
  const usPrimarySession = resolveIndexMetrics(TOP_CORE_INDICES[0]).marketState

  return (
    <div
      data-testid="market-home-view"
      className="fv-page-container flex flex-col gap-4 px-4 py-4 lg:px-6 2xl:px-8"
    >
      {/* Header + Honest Market Session Status */}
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
            ) : (
              <Badge tone={usPrimarySession === 'REGULAR' ? 'ok' : 'neutral'}>
                <span data-testid="market-us-session-badge">
                  {t(canonicalSessionKey(usPrimarySession))}
                </span>
              </Badge>
            )}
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

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="market-home-source-switcher-pill"
            onClick={() => openSettingsSection('data')}
            className="fv-btn !h-8 !px-2.5 !text-[11.5px]"
          >
            <span>
              {t('r7.indices.dataSourceBadge', {
                source: marketDataSourcePreference.toUpperCase()
              })}
            </span>
            <span style={{ color: 'var(--accent)' }}>· {t('r7.indices.switchSourceLink')}</span>
          </button>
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
            }}
            className="fv-btn !h-8 !text-[12px]"
          >
            <RefreshCw size={13} strokeWidth={1.85} className={loadingRadar ? 'animate-spin' : ''} />
            <span>{t('r5b23.marketHome.refreshAll')}</span>
          </button>
        </div>
      </div>

      {/* Sub-view mode for all 6 dedicated Market tools */}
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
                        {isZh ? t(spec.nameKey) : spec.nameEn}
                      </span>
                      <div className="flex items-center gap-1.5">
                        <Badge tone={metrics.marketState === 'REGULAR' ? 'ok' : 'neutral'}>
                          {t(canonicalSessionKey(metrics.marketState))}
                        </Badge>
                        <span className="font-mono text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                          {spec.symbol}
                        </span>
                      </div>
                    </div>
                    <div className="flex items-baseline justify-between gap-2 font-mono tabular-nums">
                      <span className="text-[20px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                        {formatPrice(metrics.price)}
                      </span>
                      <span className="text-[13px] font-semibold" style={{ color: tone }}>
                        {formatSignedPct(metrics.changePct)}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2 text-[11px] tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                      <span>
                        {metrics.drawdown52wPct !== null
                          ? t('r5b23.marketHome.drawdown52w', {
                              pct: `${metrics.drawdown52wPct.toFixed(2)}%`
                            })
                          : t('r5b23.marketHome.drawdownUnavailable')}
                      </span>
                      {metrics.observedAt ? (
                        <span className="font-mono text-[10px]">{formatShortTimestamp(metrics.observedAt)}</span>
                      ) : null}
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
                        regionTag: r.market,
                        market: (r.market === 'CN' ? 'CN_A' : r.market === 'HK' ? 'HK' : r.market === 'JP' ? 'JP' : 'US') as Market,
                        isFutures: r.isReferenceFuturesOnly
                      }))
                    : FALLBACK_DIRECTORY_INDICES.filter((d) => d.category === catKey).map((d) => {
                        const m = resolveIndexMetrics(d)
                        const regionTag =
                          d.symbol === '^GDAXI'
                            ? 'EU'
                            : d.symbol === '^FTSE'
                              ? 'UK'
                              : d.market === 'CN_A'
                                ? 'CN'
                                : d.market === 'HK'
                                  ? 'HK'
                                  : d.market === 'JP'
                                    ? 'JP'
                                    : 'US'
                        return {
                          symbol: d.symbol,
                          name: isZh ? t(d.nameKey) : d.nameEn,
                          changePct: m.changePct,
                          drawdownPct: m.drawdown52wPct,
                          currency: d.currency,
                          regionTag,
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
                            <div className="flex items-center gap-1.5">
                              <span className="truncate font-medium" style={{ color: 'var(--ink-primary)' }}>
                                {idxItem.name}
                              </span>
                              {catKey === 'global' ? (
                                <Badge tone="neutral">
                                  {t(`r7.indices.region${idxItem.regionTag}`, {
                                    defaultValue: idxItem.regionTag
                                  })}
                                </Badge>
                              ) : null}
                            </div>
                            {idxItem.drawdownPct !== null ? (
                              <div className="font-mono text-[10px]" style={{ color: 'var(--ink-muted)' }}>
                                {t('r5b23.marketHome.drawdown52w', {
                                  pct: `${idxItem.drawdownPct.toFixed(1)}%`
                                })}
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

          {/* Section 3: Live CNN Fear & Greed (Current | 1Y Trend) + Live 7-Index 52W Drawdown Card */}
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            <div data-testid="market-fear-greed-card">
              <FearGreedTrendPanel />
            </div>

            <section
              data-testid="market-index-drawdown-card"
              className="fv-panel flex flex-col gap-3 p-4"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <TrendingDown size={15} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
                  <h2 className="m-0 text-[14px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                    {t('r6.drawdownCard.title')}
                  </h2>
                </div>
                <span className="font-mono text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
                  {formatShortTimestamp(categorizedIndices?.fetchedAt)}
                </span>
              </div>
              <p className="m-0 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                {t('r6.drawdownCard.subtitle')}
              </p>

              <div className="divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
                {SEVEN_DRAWDOWN_CORE_INDICES.map((spec) => {
                  const m = resolveIndexMetrics(spec)
                  return (
                    <button
                      key={spec.symbol}
                      type="button"
                      data-testid={`market-drawdown-row-${spec.symbol}`}
                      onClick={() =>
                        openInstrumentDossier({
                          symbol: spec.symbol,
                          market: spec.market,
                          currency: spec.currency
                        })
                      }
                      className="flex w-full items-center justify-between gap-2 py-2 text-left transition-colors hover:bg-[var(--bg-hover)]"
                    >
                      <div className="min-w-0">
                        <div className="truncate text-[12.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                          {isZh ? t(spec.nameKey) : spec.nameEn}
                        </div>
                        <div className="font-mono text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
                          {spec.symbol} · {t('r6.drawdownCard.high52w')}: {formatPrice(m.fiftyTwoWeekHigh)}
                        </div>
                      </div>
                      <div className="shrink-0 text-right font-mono tabular-nums">
                        <div className="text-[12.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                          {formatPrice(m.price)}
                        </div>
                        <div
                          className="text-[11px] font-semibold"
                          style={{
                            color:
                              m.drawdown52wPct === null
                                ? 'var(--ink-muted)'
                                : m.drawdown52wPct <= -10
                                  ? 'var(--pnl-down)'
                                  : 'var(--ink-secondary)'
                          }}
                        >
                          {m.drawdown52wPct !== null
                            ? t('r5b23.marketHome.drawdown52w', {
                                pct: `${m.drawdown52wPct.toFixed(2)}%`
                              })
                            : '—'}
                        </div>
                      </div>
                    </button>
                  )
                })}
              </div>
            </section>
          </div>

          {/* Section 4: 48-Hour Real Financial Flash Wire */}
          <FlashNews48hPanel compact />

          {/* Section 5: Empty-by-Default Watchlist + Type-to-Match Stock/ETF/Fund Search */}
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
                      { id: 'day', key: 'r6.watchlist.metricDay' },
                      { id: '1y', key: 'r6.watchlist.metric1y' }
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      data-testid={`market-watchlist-metric-${opt.id}`}
                      data-active={watchlistMetric === opt.id ? 'true' : 'false'}
                      onClick={() => setWatchlistMetric(opt.id)}
                      className="fv-segmented-btn !h-6 !px-2 !text-[11px]"
                    >
                      {t(opt.key)}
                    </button>
                  ))}
                </div>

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
                  onClick={() => openModal('find_fund', { initialTab: 'search' })}
                  className="fv-btn fv-btn-primary !h-7 !px-2.5 !text-[11.5px]"
                >
                  <Plus size={13} strokeWidth={2} />
                  <span>{t('r5b23.marketHome.watchlistAddBtn')}</span>
                </button>
              </div>
            </div>

            {/* Inline Type-to-Match Stock / ETF / Fund Search (ZERO bare items before typing) */}
            <div className="relative flex flex-col gap-1.5">
              <div
                className="flex items-center gap-2 rounded-[8px] border px-2.5 py-1.5"
                style={{
                  backgroundColor: 'var(--bg-subtle)',
                  borderColor: 'var(--border-hairline)'
                }}
              >
                <Search size={13.5} style={{ color: 'var(--ink-muted)' }} />
                <input
                  type="text"
                  data-testid="market-watchlist-search-input"
                  value={watchlistSearchQuery}
                  onChange={(e) => setWatchlistSearchQuery(e.target.value)}
                  placeholder={t('r6.watchlist.searchPlaceholder')}
                  className="w-full border-0 bg-transparent text-[12px] focus:outline-none"
                  style={{ color: 'var(--ink-primary)' }}
                />
              </div>

              {watchlistSearchQuery.trim().length > 0 ? (
                <div
                  data-testid="market-watchlist-search-results"
                  className="rounded-[8px] border p-1.5"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--border-hairline)'
                  }}
                >
                  {searchingWatchlist ? (
                    <div className="px-2 py-2 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                      {t('r6.search.searching')}
                    </div>
                  ) : watchlistSearchMatches.length === 0 ? (
                    <div className="px-2 py-2 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                      {t('r6.search.noMatches')}
                    </div>
                  ) : (
                    <div className="flex flex-col gap-1">
                      {watchlistSearchMatches.map((m) => (
                        <div
                          key={`${m.market}:${m.symbol}`}
                          className="flex items-center justify-between gap-2 rounded-[6px] px-2 py-1.5 hover:bg-[var(--bg-hover)]"
                        >
                          <div className="min-w-0">
                            <span className="font-mono text-[12px] font-semibold" style={{ color: 'var(--accent)' }}>
                              {m.symbol}
                            </span>{' '}
                            <span className="text-[12px]" style={{ color: 'var(--ink-primary)' }}>
                              {m.name}
                            </span>
                            <span className="ml-2 text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
                              {m.market} · {m.currency}
                            </span>
                          </div>
                          <button
                            type="button"
                            data-testid={`watchlist-search-add-${m.symbol}`}
                            onClick={() =>
                              handleAddWatchlistItem({
                                symbol: m.symbol,
                                market: m.market,
                                displayName: m.name,
                                currency: m.currency
                              })
                            }
                            className="fv-btn fv-btn-primary !h-6 !px-2 !text-[11px]"
                          >
                            <Plus size={11} />
                            <span>{t('r6.watchlist.addAction')}</span>
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ) : null}
            </div>

            {watchlistItems.length === 0 ? (
              <div
                data-testid="market-watchlist-empty"
                className="py-5 text-center text-[12px]"
                style={{ color: 'var(--ink-muted)' }}
              >
                {t('r5b23.marketHome.watchlistEmpty')}
              </div>
            ) : (
              <div className="divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
                {watchlistItems.map((item) => {
                  const activeBps =
                    watchlistMetric === 'day' ? item.dayChangeBps : item.oneYearReturnBps
                  const activePct = activeBps !== null ? activeBps / 100 : null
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
                            market: item.market,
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
                        <span className="text-[12px]" style={{ color: 'var(--ink-secondary)' }}>
                          {formatPrice(item.latestPrice)}
                        </span>
                        <span
                          className="text-[12.5px] font-semibold"
                          style={{
                            color:
                              activePct === null
                                ? 'var(--ink-muted)'
                                : activePct > 0
                                  ? 'var(--pnl-up)'
                                  : activePct < 0
                                    ? 'var(--pnl-down)'
                                    : 'var(--ink-primary)'
                          }}
                        >
                          {formatSignedPct(activePct)}
                        </span>
                        <span className="text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
                          {formatShortTimestamp(item.observedAt)}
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
                              disabled={item.idx === watchlistEntries.length - 1}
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
                            onClick={() =>
                              openInstrumentDossier({
                                symbol: item.code,
                                market: item.market,
                                currency: item.currency
                              })
                            }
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
