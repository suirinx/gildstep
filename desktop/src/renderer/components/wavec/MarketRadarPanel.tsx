import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Activity,
  Building2,
  Compass,
  Filter,
  Flame,
  Gauge,
  Grid2x2,
  Landmark,
  RefreshCw,
  ShieldAlert,
  TrendingUp,
  UserCheck
} from 'lucide-react'
import {
  BASELINE_13F_INSTITUTIONS,
  BASELINE_CONGRESS_DISCLOSURES,
  BASELINE_INSIDER_FORM4_DISCLOSURES,
  US_HEATMAP_CATALOG,
  US_HEATMAP_CATEGORY_ORDER,
  US_HOT_CONCEPT_THEMES,
  US_INDEX_FUTURES_SPECS,
  computeConceptThemePerformance,
  computeFallbackFearGreedFromMarketData,
  computeMonthlyReturnsMatrix,
  filterDisclosuresByPortfolioRelevance,
  type FearGreedZone,
  type Institutional13FAction,
  type UsHeatmapCategory
} from '@shared/engine/marketIntelligencePack'
import type { CurrencyCode, Market } from '@shared/types/domain'
import { useAppStore } from '../../stores/useAppStore'
import type { GildstepMarketRadarSnapshot } from '../../types/gildstepMarket'
import { Badge, type BadgeTone } from '../common/Badge'

export type MarketRadarSubTab = 'overview_heatmap' | 'concepts_monthly' | 'disclosures'
export type DisclosuresSubTab = '13f' | 'congress' | 'insider'

export interface MarketRadarPanelProps {
  initialSubTab?: MarketRadarSubTab
  initialDisclosuresTab?: DisclosuresSubTab
  initialSnapshot?: GildstepMarketRadarSnapshot | null
  onOpenSymbolKline?: (target: {
    symbol: string
    name: string
    market: Market
    currency: CurrencyCode
  }) => void
}

const MONTH_INDEXES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] as const

function buildOfflineBaselineSnapshot(): GildstepMarketRadarSnapshot {
  const nowIso = new Date().toISOString()
  return {
    fetchedAt: nowIso,
    sessionMode: 'current',
    usBenchmarks: [
      {
        symbol: '^NDX',
        nameZh: 'Nasdaq-100',
        nameEn: 'Nasdaq-100',
        shortLabelZh: 'Nasdaq-100',
        shortLabelEn: 'Nasdaq-100',
        market: 'US',
        currency: 'USD',
        price: null,
        prevClose: null,
        changePct: null,
        changeBps: null,
        isReferenceFuturesOnly: false,
        observedAt: null,
        source: 'offline_unavailable'
      },
      {
        symbol: '^GSPC',
        nameZh: 'S&P 500',
        nameEn: 'S&P 500',
        shortLabelZh: 'S&P 500',
        shortLabelEn: 'S&P 500',
        market: 'US',
        currency: 'USD',
        price: null,
        prevClose: null,
        changePct: null,
        changeBps: null,
        isReferenceFuturesOnly: false,
        observedAt: null,
        source: 'offline_unavailable'
      },
      {
        symbol: '^DJI',
        nameZh: 'Dow Jones',
        nameEn: 'Dow Jones',
        shortLabelZh: 'Dow',
        shortLabelEn: 'Dow',
        market: 'US',
        currency: 'USD',
        price: null,
        prevClose: null,
        changePct: null,
        changeBps: null,
        isReferenceFuturesOnly: false,
        observedAt: null,
        source: 'offline_unavailable'
      }
    ],
    usIndexFutures: US_INDEX_FUTURES_SPECS.map((spec) => ({
      symbol: spec.symbol,
      nameZh: spec.nameZh,
      nameEn: spec.nameEn,
      shortLabelZh: spec.shortLabelZh,
      shortLabelEn: spec.shortLabelEn,
      market: 'US',
      currency: 'USD',
      price: null,
      prevClose: null,
      changePct: null,
      changeBps: null,
      isReferenceFuturesOnly: true,
      observedAt: null,
      source: 'offline_unavailable'
    })),
    fearGreed: computeFallbackFearGreedFromMarketData({ asOfIso: nowIso }),
    heatmapTiles: US_HEATMAP_CATALOG.map((item) => ({
      symbol: item.symbol,
      name: item.name,
      category: item.category,
      monogram: item.monogram,
      accentColor: item.accentColor,
      isEtf: Boolean(item.isEtf),
      price: null,
      prevClose: null,
      changeBps: null,
      changePct: null,
      sessionMode: 'current',
      source: 'offline_unavailable'
    })),
    conceptThemes: computeConceptThemePerformance(US_HOT_CONCEPT_THEMES, {}),
    monthlyMatrixSymbol: '^NDX',
    monthlyMatrices: {
      '^NDX': computeMonthlyReturnsMatrix([]),
      '^GSPC': computeMonthlyReturnsMatrix([])
    },
    disclosures13f: BASELINE_13F_INSTITUTIONS,
    congressDisclosures: BASELINE_CONGRESS_DISCLOSURES,
    insiderForm4Disclosures: BASELINE_INSIDER_FORM4_DISCLOSURES,
    hotQdiiEstimates: [],
    offlineFallback: true
  }
}

function formatSignedPct(pct: number | null | undefined): string {
  if (pct === null || pct === undefined || !Number.isFinite(pct)) return '--'
  return `${pct > 0 ? '+' : ''}${pct.toFixed(2)}%`
}

function formatBpsSignedPct(bps: number | null | undefined, decimals = 2): string {
  if (bps === null || bps === undefined || !Number.isFinite(bps)) return '--'
  const pct = bps / 100
  return `${pct > 0 ? '+' : ''}${pct.toFixed(decimals)}%`
}

function formatUsdCompact(usd: number): string {
  if (!Number.isFinite(usd) || usd <= 0) return '--'
  if (usd >= 1_000_000_000) return `$${(usd / 1_000_000_000).toFixed(2)}B`
  if (usd >= 1_000_000) return `$${(usd / 1_000_000).toFixed(2)}M`
  if (usd >= 1_000) return `$${(usd / 1_000).toFixed(1)}K`
  return `$${Math.round(usd)}`
}

function actionBadgeTone(action: Institutional13FAction): BadgeTone {
  switch (action) {
    case 'new':
      return 'accent'
    case 'increased':
      return 'pnl-up'
    case 'decreased':
      return 'pnl-down'
    case 'exited':
      return 'danger'
    case 'unchanged':
      return 'neutral'
  }
}

function fearGreedZoneColor(zone: FearGreedZone): string {
  switch (zone) {
    case 'extreme_fear':
      return '#DC2626'
    case 'fear':
      return '#EA580C'
    case 'neutral':
      return '#64748B'
    case 'greed':
      return '#16A34A'
    case 'extreme_greed':
      return '#059669'
  }
}

export function MarketRadarPanel({
  initialSubTab = 'overview_heatmap',
  initialDisclosuresTab = '13f',
  initialSnapshot = null,
  onOpenSymbolKline
}: MarketRadarPanelProps) {
  const { t, i18n } = useTranslation('v1')
  const isEn = i18n.language === 'en'
  const positions = useAppStore((s) => s.positions)
  const fundDisclosures = useAppStore((s) => s.fundDisclosures)

  const [subTab, setSubTab] = useState<MarketRadarSubTab>(initialSubTab)
  const [disclosuresTab, setDisclosuresTab] = useState<DisclosuresSubTab>(initialDisclosuresTab)
  const [sessionMode, setSessionMode] = useState<'current' | 'last_close'>(
    initialSnapshot?.sessionMode ?? 'current'
  )
  const [sectorFilter, setSectorFilter] = useState<'all' | UsHeatmapCategory>('all')
  const [matrixSymbol, setMatrixSymbol] = useState<'^NDX' | '^XNDX' | '^GSPC'>(
    initialSnapshot?.monthlyMatrixSymbol ?? '^NDX'
  )
  const [selectedInstitutionId, setSelectedInstitutionId] = useState<string>(
    initialSnapshot?.disclosures13f?.[0]?.id ?? BASELINE_13F_INSTITUTIONS[0]?.id ?? ''
  )
  const [relatedOnly, setRelatedOnly] = useState(false)
  const [snapshot, setSnapshot] = useState<GildstepMarketRadarSnapshot>(
    () => initialSnapshot ?? buildOfflineBaselineSnapshot()
  )
  const [loading, setLoading] = useState(false)
  const fetchSeqRef = useRef(0)

  const loadSnapshot = useCallback(
    async (opts?: { forceRefresh?: boolean; nextSession?: 'current' | 'last_close' }) => {
      const fetchFn = window.gildstepMarket?.getMarketRadarSnapshot
      if (typeof fetchFn !== 'function') return
      const seq = ++fetchSeqRef.current
      const reqSession = opts?.nextSession ?? sessionMode
      setLoading(true)
      try {
        const res = await fetchFn({
          sessionMode: reqSession,
          monthlyMatrixSymbol: matrixSymbol,
          forceRefresh: opts?.forceRefresh ?? false,
          locale: isEn ? 'en' : 'zh-CN'
        })
        if (seq !== fetchSeqRef.current) return
        if (res && res.ok && res.data) {
          setSnapshot(res.data)
        }
      } finally {
        if (seq === fetchSeqRef.current) {
          setLoading(false)
        }
      }
    },
    [isEn, matrixSymbol, sessionMode]
  )

  useEffect(() => {
    if (initialSnapshot) return
    void loadSnapshot()
  }, [initialSnapshot, loadSnapshot])

  const directSymbols = useMemo(
    () => positions.filter((p) => p.quantityScaled > 0).map((p) => p.asset.symbol),
    [positions]
  )
  const relevanceFunds = useMemo(
    () =>
      fundDisclosures.map((d) => ({
        fundCode: d.fundSymbol,
        fundName: d.fundName,
        holdings: d.holdings.map((h) => ({
          symbol: h.underlyingSymbol,
          weightBps: h.weightBps
        }))
      })),
    [fundDisclosures]
  )

  const visibleHeatmapTiles = useMemo(() => {
    if (sectorFilter === 'all') return snapshot.heatmapTiles
    return snapshot.heatmapTiles.filter((tile) => tile.category === sectorFilter)
  }, [sectorFilter, snapshot.heatmapTiles])

  const activeInstitution = useMemo(
    () =>
      snapshot.disclosures13f.find((inst) => inst.id === selectedInstitutionId) ??
      snapshot.disclosures13f[0] ??
      null,
    [selectedInstitutionId, snapshot.disclosures13f]
  )

  const relevant13fPositions = useMemo(() => {
    if (!activeInstitution) return []
    return filterDisclosuresByPortfolioRelevance(
      activeInstitution.topPositions,
      directSymbols,
      relevanceFunds
    )
  }, [activeInstitution, directSymbols, relevanceFunds])

  const relevantCongress = useMemo(
    () =>
      filterDisclosuresByPortfolioRelevance(
        snapshot.congressDisclosures,
        directSymbols,
        relevanceFunds
      ),
    [directSymbols, relevanceFunds, snapshot.congressDisclosures]
  )

  const relevantInsiders = useMemo(
    () =>
      filterDisclosuresByPortfolioRelevance(
        snapshot.insiderForm4Disclosures,
        directSymbols,
        relevanceFunds
      ),
    [directSymbols, relevanceFunds, snapshot.insiderForm4Disclosures]
  )

  const displayed13f = useMemo(
    () => (relatedOnly ? relevant13fPositions : (activeInstitution?.topPositions ?? [])),
    [activeInstitution, relatedOnly, relevant13fPositions]
  )
  const displayedCongress = useMemo(
    () => (relatedOnly ? relevantCongress : snapshot.congressDisclosures),
    [relatedOnly, relevantCongress, snapshot.congressDisclosures]
  )
  const displayedInsiders = useMemo(
    () => (relatedOnly ? relevantInsiders : snapshot.insiderForm4Disclosures),
    [relatedOnly, relevantInsiders, snapshot.insiderForm4Disclosures]
  )

  const activeRelatedCount = useMemo(() => {
    if (disclosuresTab === '13f') return relevant13fPositions.length
    if (disclosuresTab === 'congress') return relevantCongress.length
    return relevantInsiders.length
  }, [disclosuresTab, relevant13fPositions, relevantCongress, relevantInsiders])

  const sectorLabel = (cat: 'all' | UsHeatmapCategory): string => {
    switch (cat) {
      case 'all':
        return t('marketRadar.sectorAll')
      case 'popular':
        return t('marketRadar.sectorPopular')
      case 'etf':
        return t('marketRadar.sectorEtf')
      case 'tech':
        return t('marketRadar.sectorTech')
      case 'comms':
        return t('marketRadar.sectorComms')
      case 'consumer':
        return t('marketRadar.sectorConsumer')
      case 'finance':
        return t('marketRadar.sectorFinance')
      case 'healthcare':
        return t('marketRadar.sectorHealthcare')
      case 'industrial_energy':
        return t('marketRadar.sectorIndustrialEnergy')
      case 'china_adr':
        return t('marketRadar.sectorChinaAdr')
    }
  }

  const fgZoneLabel = (zone: FearGreedZone): string => {
    switch (zone) {
      case 'extreme_fear':
        return t('marketRadar.fgZoneExtremeFear')
      case 'fear':
        return t('marketRadar.fgZoneFear')
      case 'neutral':
        return t('marketRadar.fgZoneNeutral')
      case 'greed':
        return t('marketRadar.fgZoneGreed')
      case 'extreme_greed':
        return t('marketRadar.fgZoneExtremeGreed')
    }
  }

  const actionLabel = (action: Institutional13FAction): string => {
    switch (action) {
      case 'new':
        return t('marketRadar.disclosuresActionNew')
      case 'increased':
        return t('marketRadar.disclosuresActionIncreased')
      case 'decreased':
        return t('marketRadar.disclosuresActionDecreased')
      case 'unchanged':
        return t('marketRadar.disclosuresActionUnchanged')
      case 'exited':
        return t('marketRadar.disclosuresActionExited')
    }
  }

  const spotIndexLabel = (sym: string): string => {
    if (sym === '^NDX') return t('marketRadar.idxNasdaq')
    if (sym === '^GSPC') return t('marketRadar.idxSp500')
    return t('marketRadar.idxDow')
  }

  const futuresIndexLabel = (sym: string): string => {
    if (sym === 'NQ=F') return t('marketRadar.futNasdaq')
    if (sym === 'ES=F') return t('marketRadar.futSp500')
    return t('marketRadar.futDow')
  }

  const activeMatrix = snapshot.monthlyMatrices[matrixSymbol] ?? snapshot.monthlyMatrices['^NDX']
  const fg = snapshot.fearGreed
  const fgUnavailable =
    fg.dataQuality === 'UNAVAILABLE' || fg.validScore === null || fg.score < 0
  const fgDisplayScore = fgUnavailable ? null : Math.max(0, Math.min(100, fg.score))
  const needleAngleDeg = -90 + ((fgDisplayScore ?? 50) / 100) * 180
  const fgColor = fgUnavailable ? 'var(--ink-muted)' : fearGreedZoneColor(fg.zone)

  return (
    <section
      data-testid="market-radar-panel"
      className="flex flex-col gap-3.5"
    >
      {/* Top Header & Sub-Tab Navigation */}
      <div className="fv-panel flex flex-col gap-3 p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <Compass size={16} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
              <h2 className="m-0 text-[15px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                {t('marketRadar.title')}
              </h2>
            </div>
            <p className="mt-1 mb-0 text-[12px]" style={{ color: 'var(--ink-muted)' }}>
              {t('marketRadar.subtitle')}
            </p>
          </div>

          <button
            type="button"
            data-testid="market-radar-refresh-btn"
            disabled={loading}
            onClick={() => void loadSnapshot({ forceRefresh: true })}
            className="fv-btn !h-8 !px-3 !text-[12px]"
          >
            <RefreshCw size={13} strokeWidth={1.85} className={loading ? 'fv-spin' : ''} />
            <span>{loading ? t('marketRadar.refreshing') : t('marketRadar.refreshBtn')}</span>
          </button>
        </div>

        <div className="fv-segmented flex-wrap self-start" role="tablist">
          {(
            [
              { id: 'overview_heatmap' as const, icon: Grid2x2, label: t('marketRadar.subTabOverviewHeatmap') },
              { id: 'concepts_monthly' as const, icon: Flame, label: t('marketRadar.subTabConceptsMonthly') },
              { id: 'disclosures' as const, icon: Landmark, label: t('marketRadar.subTabDisclosures') }
            ] as const
          ).map((tab) => {
            const Icon = tab.icon
            const active = subTab === tab.id
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                data-testid={`radar-subtab-${tab.id}`}
                aria-selected={active}
                data-active={active}
                onClick={() => setSubTab(tab.id)}
                className="fv-segmented-btn !h-7 !px-3 !text-[12px]"
              >
                <Icon size={13} strokeWidth={1.85} />
                <span>{tab.label}</span>
              </button>
            )
          })}
        </div>
      </div>

      {/* SUB-TAB 1: US Index & Futures Reference + Fear & Greed Gauge + 94-Stock US Heatmap */}
      {subTab === 'overview_heatmap' ? (
        <div className="flex flex-col gap-3.5">
          {/* G1: 6-Card US Indices & Index Futures Strip */}
          <div className="fv-panel flex flex-col gap-3 p-4" data-testid="radar-us-futures-strip">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <Activity size={15} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
                <h3 className="m-0 text-[13.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                  {t('marketRadar.futuresTitle')}
                </h3>
                <Badge tone="warn">
                  <span data-testid="radar-futures-ref-badge">{t('marketRadar.futuresRefBadge')}</span>
                </Badge>
              </div>
              <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                {t('marketRadar.futuresDisclaimer')}
              </span>
            </div>

            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
              {snapshot.usBenchmarks.map((card) => {
                const color =
                  card.changePct === null || card.changePct === 0
                    ? 'var(--ink-muted)'
                    : card.changePct > 0
                      ? 'var(--pnl-up)'
                      : 'var(--pnl-down)'
                return (
                  <button
                    key={card.symbol}
                    type="button"
                    data-testid={`radar-index-card-${card.symbol.replace('^', '')}`}
                    onClick={() =>
                      onOpenSymbolKline?.({
                        symbol: card.symbol,
                        name: spotIndexLabel(card.symbol),
                        market: 'US',
                        currency: 'USD'
                      })
                    }
                    className="flex flex-col gap-1 rounded-[8px] border p-2.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
                    style={{
                      backgroundColor: 'var(--bg-subtle)',
                      borderColor: 'var(--border-hairline)'
                    }}
                  >
                    <div className="flex items-center justify-between gap-1 text-[11.5px]">
                      <span className="truncate font-semibold" style={{ color: 'var(--ink-primary)' }}>
                        {spotIndexLabel(card.symbol)}
                      </span>
                      <span className="font-mono text-[10px]" style={{ color: 'var(--ink-muted)' }}>
                        {card.symbol}
                      </span>
                    </div>
                    <div className="font-mono-num text-[14px] font-bold" style={{ color: 'var(--ink-primary)' }}>
                      {card.price !== null
                        ? card.price.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
                        : '--'}
                    </div>
                    <div className="font-mono-num text-[11.5px] font-semibold" style={{ color }}>
                      {formatSignedPct(card.changePct)}
                    </div>
                  </button>
                )
              })}

              {snapshot.usIndexFutures.map((card) => {
                const color =
                  card.changePct === null || card.changePct === 0
                    ? 'var(--ink-muted)'
                    : card.changePct > 0
                      ? 'var(--pnl-up)'
                      : 'var(--pnl-down)'
                return (
                  <div
                    key={card.symbol}
                    data-testid={`radar-futures-card-${card.symbol.replace('=F', '')}`}
                    className="flex flex-col gap-1 rounded-[8px] border p-2.5"
                    style={{
                      backgroundColor: 'var(--bg-subtle)',
                      borderColor: 'var(--status-warn-border)'
                    }}
                  >
                    <div className="flex items-center justify-between gap-1 text-[11.5px]">
                      <span className="truncate font-semibold" style={{ color: 'var(--ink-primary)' }}>
                        {futuresIndexLabel(card.symbol)}
                      </span>
                      <span className="font-mono text-[10px]" style={{ color: 'var(--status-warn)' }}>
                        {card.symbol}
                      </span>
                    </div>
                    <div className="font-mono-num text-[14px] font-bold" style={{ color: 'var(--ink-primary)' }}>
                      {card.price !== null
                        ? card.price.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
                        : '--'}
                    </div>
                    <div className="font-mono-num text-[11.5px] font-semibold" style={{ color }}>
                      {formatSignedPct(card.changePct)}
                    </div>
                  </div>
                )
              })}
            </div>
          </div>

          {/* G5: Fear & Greed Semicircle Sentiment Gauge */}
          <div className="fv-panel flex flex-col gap-3 p-4" data-testid="radar-fear-greed-card">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Gauge size={15} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
                <h3 className="m-0 text-[13.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                  {t('marketRadar.fgTitle')}
                </h3>
              </div>
              <Badge tone={fgUnavailable ? 'warn' : fg.isFallback ? 'neutral' : 'ok'}>
                {fgUnavailable
                  ? t('truthP0.qdiiQualityUnavailable')
                  : fg.isFallback
                    ? t('marketRadar.fgSourceFallback')
                    : t('marketRadar.fgSourceLive')}
              </Badge>
            </div>

            <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
              {/* SVG Semicircle Gauge */}
              <div className="flex flex-col items-center justify-center rounded-[10px] border p-3" style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}>
                <svg
                  data-testid="radar-fear-greed-gauge"
                  viewBox="0 0 220 130"
                  className="h-[126px] w-[220px]"
                >
                  {/* 5 Colored Sentiment Arcs */}
                  <path d="M 20 112 A 90 90 0 0 1 48 47" fill="none" stroke="#DC2626" strokeWidth="14" strokeLinecap="round" />
                  <path d="M 52 44 A 90 90 0 0 1 94 23" fill="none" stroke="#EA580C" strokeWidth="14" />
                  <path d="M 98 22 A 90 90 0 0 1 122 22" fill="none" stroke="#64748B" strokeWidth="14" />
                  <path d="M 126 23 A 90 90 0 0 1 168 44" fill="none" stroke="#16A34A" strokeWidth="14" />
                  <path d="M 172 47 A 90 90 0 0 1 200 112" fill="none" stroke="#059669" strokeWidth="14" strokeLinecap="round" />

                  {/* Needle (hidden when score unavailable — never fake 50!) */}
                  {!fgUnavailable ? (
                    <g transform={`rotate(${needleAngleDeg} 110 112)`}>
                      <line x1="110" y1="112" x2="110" y2="34" stroke="var(--ink-primary)" strokeWidth="2.5" strokeLinecap="round" />
                      <circle cx="110" cy="112" r="5" fill={fgColor} />
                    </g>
                  ) : null}

                  <text x="110" y="96" textAnchor="middle" fontSize="24" fontWeight="700" fill={fgColor} fontFamily="var(--font-mono)">
                    {fgDisplayScore !== null ? fgDisplayScore : '--'}
                  </text>
                  <text x="110" y="126" textAnchor="middle" fontSize="11.5" fontWeight="600" fill="var(--ink-primary)">
                    {fgUnavailable ? t('truthP0.qdiiQualityUnavailable') : fgZoneLabel(fg.zone)}
                  </text>
                </svg>

                {/* Comparison Pills */}
                <div className="mt-2 grid w-full grid-cols-4 gap-1.5 text-center text-[11px]">
                  {[
                    { label: t('marketRadar.fgPrevClose'), val: fg.previousClose },
                    { label: t('marketRadar.fgOneWeek'), val: fg.oneWeekAgo },
                    { label: t('marketRadar.fgOneMonth'), val: fg.oneMonthAgo },
                    { label: t('marketRadar.fgOneYear'), val: fg.oneYearAgo }
                  ].map((item) => (
                    <div
                      key={item.label}
                      className="rounded-[6px] border px-1.5 py-1"
                      style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-hairline)' }}
                    >
                      <div className="text-[10px]" style={{ color: 'var(--ink-muted)' }}>
                        {item.label}
                      </div>
                      <div className="font-mono-num font-semibold" style={{ color: 'var(--ink-primary)' }}>
                        {item.val ?? '--'}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Sub-Factors Breakdown */}
              <div className="flex flex-col justify-center gap-2 lg:col-span-2">
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {fg.factors.map((factor) => (
                    <div
                      key={factor.id}
                      className="flex flex-col gap-1 rounded-[8px] border px-3 py-2"
                      style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
                    >
                      <div className="flex items-center justify-between gap-2 text-[11.5px]">
                        <span className="truncate font-medium" style={{ color: 'var(--ink-primary)' }}>
                          {isEn ? factor.nameEn : factor.nameZh}
                        </span>
                        <span className="font-mono-num shrink-0 font-semibold" style={{ color: fearGreedZoneColor(factor.zone) }}>
                          {factor.score} · {factor.signalValueLabel}
                        </span>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full" style={{ backgroundColor: 'var(--border-hairline)' }}>
                        <div
                          className="h-full rounded-full"
                          style={{
                            width: `${Math.max(4, Math.min(100, factor.score))}%`,
                            backgroundColor: fearGreedZoneColor(factor.zone)
                          }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>

          {/* G3: 94-Instrument US Sector Heatmap */}
          <div className="fv-panel flex flex-col gap-3 p-4" data-testid="radar-us-heatmap">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="m-0 text-[13.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                  {t('marketRadar.heatmapTitle')}
                </h3>
                <p className="mt-0.5 mb-0 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                  {t('marketRadar.heatmapHint')}
                </p>
              </div>
              <div className="fv-segmented">
                <button
                  type="button"
                  data-testid="radar-session-current"
                  data-active={sessionMode === 'current'}
                  onClick={() => {
                    setSessionMode('current')
                    void loadSnapshot({ nextSession: 'current' })
                  }}
                  className="fv-segmented-btn"
                >
                  <span>{t('marketRadar.sessionCurrent')}</span>
                </button>
                <button
                  type="button"
                  data-testid="radar-session-last-close"
                  data-active={sessionMode === 'last_close'}
                  onClick={() => {
                    setSessionMode('last_close')
                    void loadSnapshot({ nextSession: 'last_close' })
                  }}
                  className="fv-segmented-btn"
                >
                  <span>{t('marketRadar.sessionLastClose')}</span>
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {(['all', ...US_HEATMAP_CATEGORY_ORDER] as const).map((cat) => {
                const active = sectorFilter === cat
                return (
                  <button
                    key={cat}
                    type="button"
                    data-testid={`radar-sector-${cat}`}
                    aria-pressed={active}
                    onClick={() => setSectorFilter(cat)}
                    className={`fv-btn !h-6 !rounded-full px-2.5 text-[11px] ${active ? 'fv-btn-primary' : ''}`}
                  >
                    {sectorLabel(cat)}
                  </button>
                )
              })}
            </div>

            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
              {visibleHeatmapTiles.map((tile) => {
                const pct = tile.changePct
                const isUp = pct !== null && pct > 0
                const isDown = pct !== null && pct < 0
                const toneColor = isUp ? 'var(--pnl-up)' : isDown ? 'var(--pnl-down)' : 'var(--ink-muted)'
                return (
                  <button
                    key={`${tile.category}-${tile.symbol}`}
                    type="button"
                    data-testid={`radar-heatmap-tile-${tile.symbol}`}
                    onClick={() =>
                      onOpenSymbolKline?.({
                        symbol: tile.symbol,
                        name: tile.name,
                        market: 'US',
                        currency: 'USD'
                      })
                    }
                    className="flex flex-col gap-1.5 rounded-[8px] border p-2.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
                    style={{
                      backgroundColor: 'var(--bg-subtle)',
                      borderColor: 'var(--border-hairline)'
                    }}
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <span
                        className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-[5px] font-mono text-[9.5px] font-bold text-white"
                        style={{ backgroundColor: tile.accentColor }}
                      >
                        {tile.monogram}
                      </span>
                      <span className="font-mono-num text-[12px] font-bold" style={{ color: 'var(--ink-primary)' }}>
                        {tile.symbol}
                      </span>
                    </div>
                    <div className="truncate text-[11px]" style={{ color: 'var(--ink-secondary)' }}>
                      {tile.name}
                    </div>
                    <div className="flex items-baseline justify-between gap-1 font-mono-num text-[11.5px]">
                      <span style={{ color: 'var(--ink-muted)' }}>
                        {tile.price !== null ? `$${tile.price.toFixed(2)}` : '--'}
                      </span>
                      <span className="font-semibold" style={{ color: toneColor }}>
                        {formatSignedPct(pct)}
                      </span>
                    </div>
                  </button>
                )
              })}
            </div>
          </div>
        </div>
      ) : null}

      {/* SUB-TAB 2: 10 Hot Concept Themes + Nasdaq-100 / S&P 500 Monthly Returns Matrix */}
      {subTab === 'concepts_monthly' ? (
        <div className="flex flex-col gap-3.5">
          {/* G4a: 10 Hot US Concept Themes */}
          <div className="fv-panel flex flex-col gap-3 p-4" data-testid="radar-concept-themes">
            <div className="flex items-center gap-2">
              <Flame size={15} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
              <h3 className="m-0 text-[13.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                {t('marketRadar.conceptsTitle')}
              </h3>
            </div>

            <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
              {snapshot.conceptThemes.map((theme) => {
                const toneColor =
                  theme.avgChangePct === null || theme.avgChangePct === 0
                    ? 'var(--ink-muted)'
                    : theme.avgChangePct > 0
                      ? 'var(--pnl-up)'
                      : 'var(--pnl-down)'
                return (
                  <div
                    key={theme.id}
                    data-testid={`radar-concept-card-${theme.id}`}
                    className="flex flex-col gap-2 rounded-[8px] border p-3"
                    style={{
                      backgroundColor: 'var(--bg-subtle)',
                      borderColor: 'var(--border-hairline)'
                    }}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span
                            className="inline-block h-2.5 w-2.5 shrink-0 rounded-full"
                            style={{ backgroundColor: theme.accentColor }}
                          />
                          <span className="text-[13px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                            {isEn ? theme.nameEn : theme.nameZh}
                          </span>
                        </div>
                        <p className="mt-0.5 mb-0 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                          {isEn ? theme.descriptionEn : theme.descriptionZh}
                        </p>
                      </div>
                      <span className="shrink-0 font-mono-num text-[14px] font-bold" style={{ color: toneColor }}>
                        {formatSignedPct(theme.avgChangePct)}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      {theme.constituents.map((c) => (
                        <button
                          key={`${theme.id}-${c.symbol}`}
                          type="button"
                          onClick={() =>
                            onOpenSymbolKline?.({
                              symbol: c.symbol,
                              name: c.name,
                              market: 'US',
                              currency: 'USD'
                            })
                          }
                          className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] transition-colors hover:bg-[var(--bg-hover)]"
                          style={{
                            backgroundColor: 'var(--bg-surface)',
                            borderColor: 'var(--border-hairline)',
                            color: 'var(--ink-secondary)'
                          }}
                        >
                          <span className="font-mono-num font-semibold">{c.symbol}</span>
                          {c.changePct !== null ? (
                            <span
                              className="font-mono-num"
                              style={{ color: c.changePct >= 0 ? 'var(--pnl-up)' : 'var(--pnl-down)' }}
                            >
                              {formatSignedPct(c.changePct)}
                            </span>
                          ) : null}
                        </button>
                      ))}
                    </div>
                  </div>
                )
              })}
            </div>
          </div>

          {/* G4b: Monthly Returns Matrix (^NDX / ^GSPC) */}
          <div className="fv-panel flex flex-col gap-3 p-4" data-testid="radar-monthly-matrix">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <TrendingUp size={15} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
                <h3 className="m-0 text-[13.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                  {t('marketRadar.monthlyTitle')}
                </h3>
              </div>
              <div className="fv-segmented">
                <button
                  type="button"
                  data-testid="radar-matrix-ndx"
                  data-active={matrixSymbol === '^NDX'}
                  onClick={() => setMatrixSymbol('^NDX')}
                  className="fv-segmented-btn"
                >
                  <span>{t('marketRadar.monthlyNdx')}</span>
                </button>
                <button
                  type="button"
                  data-testid="radar-matrix-spx"
                  data-active={matrixSymbol === '^GSPC'}
                  onClick={() => setMatrixSymbol('^GSPC')}
                  className="fv-segmented-btn"
                >
                  <span>{t('marketRadar.monthlySpx')}</span>
                </button>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-[11.5px] tabular-nums">
                <thead>
                  <tr
                    className="border-b text-right text-[11px]"
                    style={{ borderColor: 'var(--border-hairline)', color: 'var(--ink-muted)' }}
                  >
                    <th className="py-1.5 pr-2 text-left font-medium">{t('marketRadar.monthlyYear')}</th>
                    {MONTH_INDEXES.map((m) => (
                      <th key={`m-${m}`} className="px-1.5 py-1.5 font-mono-num font-medium">
                        {t('marketRadar.monthlyCol', { month: String(m + 1) })}
                      </th>
                    ))}
                    <th className="py-1.5 pl-2 font-semibold">{t('marketRadar.monthlyAnnual')}</th>
                  </tr>
                </thead>
                <tbody>
                  {activeMatrix.years.map((row) => (
                    <tr key={row.year} data-testid={`monthly-matrix-year-${row.year}`} className="fv-table-row">
                      <td className="py-1.5 pr-2 font-mono-num font-semibold" style={{ color: 'var(--ink-primary)' }}>
                        {row.year}
                      </td>
                      {row.months.map((bps, idx) => (
                        <td
                          key={`${row.year}-${idx}`}
                          className="px-1.5 py-1.5 text-right font-mono-num"
                          style={{
                            color:
                              bps === null
                                ? 'var(--ink-muted)'
                                : bps > 0
                                  ? 'var(--pnl-up)'
                                  : bps < 0
                                    ? 'var(--pnl-down)'
                                    : 'var(--ink-secondary)'
                          }}
                        >
                          {bps === null ? '--' : formatBpsSignedPct(bps, 1)}
                        </td>
                      ))}
                      <td
                        className="py-1.5 pl-2 text-right font-mono-num font-bold"
                        style={{
                          color:
                            row.annualReturnBps === null
                              ? 'var(--ink-muted)'
                              : row.annualReturnBps >= 0
                                ? 'var(--pnl-up)'
                                : 'var(--pnl-down)'
                        }}
                      >
                        {formatBpsSignedPct(row.annualReturnBps, 1)}
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="border-t font-medium" style={{ borderColor: 'var(--border-strong)' }}>
                    <td className="py-1.5 pr-2" style={{ color: 'var(--ink-secondary)' }}>
                      {t('marketRadar.monthlyAvg')}
                    </td>
                    {activeMatrix.avgByMonthBps.map((bps, idx) => (
                      <td
                        key={`avg-${idx}`}
                        className="px-1.5 py-1.5 text-right font-mono-num"
                        style={{
                          color:
                            bps === null
                              ? 'var(--ink-muted)'
                              : bps >= 0
                                ? 'var(--pnl-up)'
                                : 'var(--pnl-down)'
                        }}
                      >
                        {formatBpsSignedPct(bps, 1)}
                      </td>
                    ))}
                    <td className="py-1.5 pl-2 text-right" style={{ color: 'var(--ink-muted)' }}>
                      --
                    </td>
                  </tr>
                  <tr>
                    <td className="py-1.5 pr-2" style={{ color: 'var(--ink-secondary)' }}>
                      {t('marketRadar.monthlyWinRate')}
                    </td>
                    {activeMatrix.winRateByMonthPct.map((pct, idx) => (
                      <td key={`win-${idx}`} className="px-1.5 py-1.5 text-right font-mono-num" style={{ color: 'var(--ink-secondary)' }}>
                        {pct === null ? '--' : `${pct.toFixed(0)}%`}
                      </td>
                    ))}
                    <td className="py-1.5 pl-2 text-right" style={{ color: 'var(--ink-muted)' }}>
                      --
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </div>
        </div>
      ) : null}

      {/* SUB-TAB 3: Unified 13F Institutions, US Congress & Insider Form 4 Disclosures */}
      {subTab === 'disclosures' ? (
        <div className="fv-panel flex flex-col gap-3.5 p-4" data-testid="radar-disclosures-section">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="fv-segmented flex-wrap" role="tablist">
              <button
                type="button"
                role="tab"
                data-testid="radar-disc-tab-13f"
                aria-selected={disclosuresTab === '13f'}
                data-active={disclosuresTab === '13f'}
                onClick={() => setDisclosuresTab('13f')}
                className="fv-segmented-btn"
              >
                <Building2 size={12.5} strokeWidth={1.85} />
                <span>{t('marketRadar.disclosuresTab13f')}</span>
              </button>
              <button
                type="button"
                role="tab"
                data-testid="radar-disc-tab-congress"
                aria-selected={disclosuresTab === 'congress'}
                data-active={disclosuresTab === 'congress'}
                onClick={() => setDisclosuresTab('congress')}
                className="fv-segmented-btn"
              >
                <Landmark size={12.5} strokeWidth={1.85} />
                <span>{t('marketRadar.disclosuresTabCongress')}</span>
              </button>
              <button
                type="button"
                role="tab"
                data-testid="radar-disc-tab-insider"
                aria-selected={disclosuresTab === 'insider'}
                data-active={disclosuresTab === 'insider'}
                onClick={() => setDisclosuresTab('insider')}
                className="fv-segmented-btn"
              >
                <UserCheck size={12.5} strokeWidth={1.85} />
                <span>{t('marketRadar.disclosuresTabInsider')}</span>
              </button>
            </div>

            <button
              type="button"
              data-testid="radar-disclosures-related-toggle"
              aria-pressed={relatedOnly}
              onClick={() => setRelatedOnly((v) => !v)}
              className={`fv-btn !h-7 px-2.5 text-[12px] ${relatedOnly ? 'fv-btn-primary' : ''}`}
            >
              <Filter size={12.5} strokeWidth={1.85} />
              <span>
                {t('marketRadar.disclosuresRelatedOnly', { count: String(activeRelatedCount) })}
              </span>
            </button>
          </div>

          {disclosuresTab === '13f' ? (
            <div data-testid="radar-13f-panel" className="flex flex-col gap-3">
              <div className="flex flex-wrap gap-1.5">
                {snapshot.disclosures13f.map((inst) => (
                  <button
                    key={inst.id}
                    type="button"
                    data-testid={`radar-13f-inst-${inst.id}`}
                    onClick={() => setSelectedInstitutionId(inst.id)}
                    className={`fv-btn !h-7 px-2.5 text-[12px] ${
                      activeInstitution?.id === inst.id ? 'fv-btn-primary' : ''
                    }`}
                  >
                    <span>{isEn ? inst.nameEn : inst.nameZh}</span>
                  </button>
                ))}
              </div>

              {activeInstitution ? (
                <div className="overflow-x-auto">
                  <table className="w-full border-collapse text-[12.5px]">
                    <thead>
                      <tr className="border-b text-left text-[11px]" style={{ borderColor: 'var(--border-hairline)', color: 'var(--ink-muted)' }}>
                        <th className="py-1.5 pr-3 font-medium">{t('marketRadar.disclosuresColTicker')}</th>
                        <th className="py-1.5 pr-3 font-medium">{t('marketRadar.disclosuresWeight')}</th>
                        <th className="py-1.5 pr-3 text-right font-medium">{t('marketRadar.disclosuresQoq')}</th>
                        <th className="py-1.5 text-right font-medium">{t('marketRadar.disclosuresColAction')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {displayed13f.map((pos) => (
                        <tr key={`${activeInstitution.id}-${pos.symbol}`} className="fv-table-row">
                          <td className="py-2 pr-3">
                            <button
                              type="button"
                              onClick={() =>
                                onOpenSymbolKline?.({
                                  symbol: pos.symbol,
                                  name: pos.companyName,
                                  market: 'US',
                                  currency: 'USD'
                                })
                              }
                              className="inline-flex items-center gap-1.5 text-left hover:underline"
                            >
                              <span className="font-mono-num font-semibold" style={{ color: 'var(--ink-primary)' }}>
                                {pos.symbol}
                              </span>
                              <span style={{ color: 'var(--ink-secondary)' }}>{pos.companyName}</span>
                            </button>
                          </td>
                          <td className="py-2 pr-3">
                            <div className="flex items-center gap-2">
                              <div className="h-1.5 w-20 overflow-hidden rounded-full" style={{ backgroundColor: 'var(--border-hairline)' }}>
                                <div
                                  className="h-full rounded-full"
                                  style={{
                                    width: `${Math.min(100, Math.max(4, Math.round((pos.weightBps / 2500) * 100)))}%`,
                                    backgroundColor: 'var(--accent)'
                                  }}
                                />
                              </div>
                              <span className="font-mono-num tabular-nums">{(pos.weightBps / 100).toFixed(2)}%</span>
                            </div>
                          </td>
                          <td
                            className="py-2 pr-3 text-right font-mono-num tabular-nums"
                            style={{
                              color:
                                pos.qoqWeightDeltaBps > 0
                                  ? 'var(--pnl-up)'
                                  : pos.qoqWeightDeltaBps < 0
                                    ? 'var(--pnl-down)'
                                    : 'var(--ink-muted)'
                            }}
                          >
                            {formatBpsSignedPct(pos.qoqWeightDeltaBps)}
                          </td>
                          <td className="py-2 text-right">
                            <Badge tone={actionBadgeTone(pos.action)}>{actionLabel(pos.action)}</Badge>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : null}
            </div>
          ) : null}

          {disclosuresTab === 'congress' ? (
            <div data-testid="radar-congress-panel" className="flex flex-col gap-2">
              {displayedCongress.length === 0 ? (
                <p className="m-0 text-[12px]" style={{ color: 'var(--ink-muted)' }}>
                  {t('marketRadar.disclosuresEmpty')}
                </p>
              ) : (
                displayedCongress.map((item) => (
                  <div
                    key={item.id}
                    data-testid={`radar-congress-row-${item.id}`}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-[8px] border px-3 py-2.5 text-[12px]"
                    style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
                  >
                    <div className="flex min-w-0 flex-col gap-0.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                          {isEn ? item.representativeNameEn : item.representativeNameZh}
                        </span>
                        <Badge tone="neutral">{isEn ? item.chamberPartyEn : item.chamberPartyZh}</Badge>
                        <Badge tone={item.tradeType === 'buy' ? 'pnl-up' : 'pnl-down'}>
                          {item.tradeType === 'buy' ? t('marketRadar.disclosuresBuy') : t('marketRadar.disclosuresSell')}
                        </Badge>
                        <Badge tone="neutral">
                          {item.ownerTag === 'spouse'
                            ? t('marketRadar.disclosuresSpouse')
                            : item.ownerTag === 'joint'
                              ? t('marketRadar.disclosuresJoint')
                              : t('marketRadar.disclosuresSelf')}
                        </Badge>
                        {item.isDerivative ? (
                          <Badge tone="warn">{t('marketRadar.disclosuresDerivative')}</Badge>
                        ) : null}
                      </div>
                      <div className="flex flex-wrap items-center gap-2 text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                        <span className="font-mono-num font-semibold" style={{ color: 'var(--ink-primary)' }}>
                          {item.symbol}
                        </span>
                        <span>{item.companyName}</span>
                        <span>· {item.amountRangeLabel}</span>
                      </div>
                    </div>
                    <div className="text-right font-mono-num text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                      <div>{t('marketRadar.disclosuresTradedAt', { date: item.tradeDate })}</div>
                      <div>{t('marketRadar.disclosuresSource', { source: item.filingSource })}</div>
                    </div>
                  </div>
                ))
              )}
            </div>
          ) : null}

          {disclosuresTab === 'insider' ? (
            <div data-testid="radar-insider-panel" className="flex flex-col gap-2">
              {displayedInsiders.length === 0 ? (
                <p className="m-0 text-[12px]" style={{ color: 'var(--ink-muted)' }}>
                  {t('marketRadar.disclosuresEmpty')}
                </p>
              ) : (
                displayedInsiders.map((item) => (
                  <div
                    key={item.id}
                    data-testid={`radar-insider-row-${item.id}`}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-[8px] border px-3 py-2.5 text-[12px]"
                    style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
                  >
                    <div className="flex min-w-0 flex-col gap-0.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                          {item.insiderName}
                        </span>
                        <Badge tone="neutral">{isEn ? item.roleEn : item.roleZh}</Badge>
                        <Badge tone={item.tradeType === 'buy' ? 'pnl-up' : 'pnl-down'}>
                          {item.tradeType === 'buy' ? t('marketRadar.disclosuresBuy') : t('marketRadar.disclosuresSell')}
                        </Badge>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                        <span className="font-mono-num font-semibold" style={{ color: 'var(--ink-primary)' }}>
                          {item.symbol}
                        </span>
                        <span>{item.companyName}</span>
                        <span className="font-mono-num">
                          · {t('marketRadar.disclosuresShares', { count: item.shares.toLocaleString('en-US') })} ({formatUsdCompact(item.valueUsd)})
                        </span>
                      </div>
                    </div>
                    <div className="text-right font-mono-num text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                      <div>{t('marketRadar.disclosuresTradedAt', { date: item.tradeDate })}</div>
                      <div>{t('marketRadar.disclosuresSource', { source: item.filingSource })}</div>
                    </div>
                  </div>
                ))
              )}
            </div>
          ) : null}

          <div
            data-testid="radar-disclosures-disclaimer"
            className="flex items-center gap-1.5 text-[11px]"
            style={{ color: 'var(--ink-muted)' }}
          >
            <ShieldAlert size={12.5} strokeWidth={1.85} />
            <span>{t('marketRadar.disclosuresDisclaimer')}</span>
          </div>
        </div>
      ) : null}
    </section>
  )
}
