import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Activity,
  ArrowUpRight,
  ChevronDown,
  ChevronUp,
  Globe,
  Layers,
  RefreshCw,
  TrendingDown,
  TrendingUp
} from 'lucide-react'
import {
  Bar,
  CartesianGrid,
  ComposedChart,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis
} from 'recharts'
import type {
  GlobalMarketIndexTrendPoint,
  TwrPoint,
  TwrSeriesResult
} from '@shared/types/domain'
import { formatDate, formatNumber, formatPercent, type AppLocale } from '@shared/i18n/runtime'
import { useSystemText } from '../../i18n'
import { useAppStore } from '../../stores/useAppStore'
import { Badge } from '../common/Badge'

export type GlobalTrendTimeframe = '1M' | '3M' | '6M' | 'YTD' | '1Y' | '2Y'

const TIMEFRAMES: readonly GlobalTrendTimeframe[] = ['1M', '3M', '6M', 'YTD', '1Y', '2Y'] as const

const DEFAULT_COMPARE_CODES = ['CSI300', 'HSI', 'SP500', 'NDX100'] as const

const INDEX_COLOR_BY_CODE: Record<string, string> = {
  CSI300: 'var(--status-danger)',
  SSE: 'var(--heatmap-up-border)',
  HSI: 'var(--chart-series-3)',
  HSTECH: 'var(--heatmap-down-border)',
  SP500: 'var(--status-warn)',
  NDX100: 'var(--ink-primary)',
  N225: 'var(--chart-series-2)',
  GOLD_INTL: 'var(--ink-secondary)'
}

const FALLBACK_INDEX_COLORS = [
  'var(--status-danger)',
  'var(--chart-series-3)',
  'var(--status-warn)',
  'var(--ink-primary)',
  'var(--heatmap-up-border)',
  'var(--heatmap-down-border)',
  'var(--chart-series-2)',
  'var(--ink-secondary)'
] as const

function resolveIndexColor(code: string, fallbackIndex: number): string {
  const upper = code.trim().toUpperCase()
  return (
    INDEX_COLOR_BY_CODE[upper] ??
    FALLBACK_INDEX_COLORS[fallbackIndex % FALLBACK_INDEX_COLORS.length]
  )
}

function resolveRangeDays(tf: GlobalTrendTimeframe): number {
  switch (tf) {
    case '1M':
      return 30
    case '3M':
      return 90
    case '6M':
      return 180
    case '1Y':
      return 365
    case '2Y':
      return 730
    case 'YTD': {
      const now = new Date()
      const startOfYear = Date.UTC(now.getUTCFullYear(), 0, 1)
      const diffDays = Math.ceil((now.getTime() - startOfYear) / 86_400_000)
      return Math.max(1, diffDays)
    }
  }
}

function formatIndexLevel(locale: AppLocale, value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '--'
  const abs = Math.abs(value)
  const digits = abs >= 1000 ? 2 : abs >= 10 ? 2 : 3
  return formatNumber(locale, value, {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits
  })
}

function formatSignedPct(
  locale: AppLocale,
  pct: number | null | undefined,
  showSign = true
): string {
  if (pct === null || pct === undefined || !Number.isFinite(pct)) return '--'
  const absFormatted = formatPercent(locale, Math.abs(pct) / 100, 2)
  if (pct < 0) return `-${absFormatted}`
  if (showSign && pct > 0) return `+${absFormatted}`
  return absFormatted
}

function formatCompactVolume(locale: AppLocale, value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '--'
  return formatNumber(locale, value, {
    notation: 'compact',
    maximumFractionDigits: 2
  })
}

function pnlToneColor(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value) || value === 0) {
    return 'var(--ink-muted)'
  }
  return value > 0 ? 'var(--pnl-up)' : 'var(--pnl-down)'
}

function pnlSoftBg(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value) || value === 0) {
    return 'var(--bg-subtle)'
  }
  return value > 0 ? 'var(--pnl-up-soft)' : 'var(--pnl-down-soft)'
}

function sanitizeSvgId(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '_')
}

function MiniIndexSparkline({
  code,
  series,
  rangeReturnPct,
  ariaLabel
}: {
  code: string
  series: readonly GlobalMarketIndexTrendPoint[]
  rangeReturnPct: number | null
  ariaLabel: string
}) {
  const validCloses = useMemo(
    () =>
      series
        .map((pt) => pt.close)
        .filter((v): v is number => typeof v === 'number' && Number.isFinite(v)),
    [series]
  )

  if (validCloses.length < 2) {
    return (
      <div
        className="flex h-[34px] w-full items-center justify-center rounded-[5px] border border-dashed text-[10.5px]"
        style={{ borderColor: 'var(--border-hairline)', color: 'var(--ink-muted)' }}
      >
        --
      </div>
    )
  }

  const minVal = Math.min(...validCloses)
  const maxVal = Math.max(...validCloses)
  const span = maxVal - minVal
  const delta =
    rangeReturnPct !== null && Number.isFinite(rangeReturnPct)
      ? rangeReturnPct
      : validCloses[validCloses.length - 1] - validCloses[0]
  const stroke =
    delta > 0 ? 'var(--pnl-up)' : delta < 0 ? 'var(--pnl-down)' : 'var(--ink-muted)'
  const gradId = `fv-idx-spark-${sanitizeSvgId(code)}`

  const coords = validCloses.map((val, idx) => {
    const x = 2 + (idx / (validCloses.length - 1)) * 116
    const y = span === 0 ? 17 : 30 - ((val - minVal) / span) * 24
    return { x, y }
  })

  const linePoints = coords.map((pt) => `${pt.x.toFixed(1)},${pt.y.toFixed(1)}`).join(' ')
  const areaPoints = `${coords[0].x.toFixed(1)},32 ${linePoints} ${coords[coords.length - 1].x.toFixed(1)},32`
  const lastPt = coords[coords.length - 1]

  return (
    <svg
      viewBox="0 0 120 34"
      role="img"
      aria-label={ariaLabel}
      className="block h-[34px] w-full overflow-visible"
      preserveAspectRatio="none"
    >
      <defs>
        <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" style={{ stopColor: stroke, stopOpacity: 0.2 }} />
          <stop offset="100%" style={{ stopColor: stroke, stopOpacity: 0 }} />
        </linearGradient>
      </defs>
      <polygon points={areaPoints} fill={`url(#${gradId})`} />
      <polyline
        points={linePoints}
        fill="none"
        stroke={stroke}
        strokeWidth={1.6}
        strokeLinecap="round"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
      <circle cx={lastPt.x} cy={lastPt.y} r={2} fill={stroke} />
    </svg>
  )
}

interface DetailChartRow {
  date: string
  shortDate: string
  close: number
  ma5: number | null
  ma20: number | null
  ma60: number | null
  volume: number | null
}

function buildDetailChartRows(
  series: readonly GlobalMarketIndexTrendPoint[],
  locale: AppLocale
): DetailChartRow[] {
  const closes: number[] = []
  const rows: DetailChartRow[] = []
  for (let idx = 0; idx < series.length; idx += 1) {
    const pt = series[idx]
    if (!Number.isFinite(pt.close)) continue
    closes.push(pt.close)
    const count = closes.length
    const rollingAvg = (windowSize: number): number | null => {
      if (count < windowSize) return null
      let sum = 0
      for (let i = count - windowSize; i < count; i += 1) {
        sum += closes[i]
      }
      return Number((sum / windowSize).toFixed(4))
    }
    rows.push({
      date: pt.date,
      shortDate: formatDate(locale, pt.date, { month: 'short', day: 'numeric' }),
      close: pt.close,
      ma5: rollingAvg(5),
      ma20: rollingAvg(20),
      ma60: rollingAvg(60),
      volume:
        typeof pt.volume === 'number' && Number.isFinite(pt.volume) && pt.volume > 0
          ? pt.volume
          : null
    })
  }
  return rows
}

function buildNormalizedPortfolioMap(
  twrPoints: readonly TwrPoint[],
  minDate: string | null,
  maxDate: string | null
): { byDate: Map<string, number | null>; validCount: number } {
  const byDate = new Map<string, number | null>()
  if (twrPoints.length === 0) return { byDate, validCount: 0 }

  const sorted = [...twrPoints].sort((a, b) => a.snapshotDate.localeCompare(b.snapshotDate))

  let anchorNav: number | null = null
  if (minDate) {
    for (let i = sorted.length - 1; i >= 0; i -= 1) {
      const pt = sorted[i]
      if (
        pt.snapshotDate <= minDate &&
        !pt.breakReason &&
        pt.navUnit !== null &&
        Number.isFinite(pt.navUnit) &&
        pt.navUnit > 0
      ) {
        anchorNav = pt.navUnit
        break
      }
    }
  }

  let validCount = 0
  for (const pt of sorted) {
    if (minDate && pt.snapshotDate < minDate) continue
    if (maxDate && pt.snapshotDate > maxDate) continue
    if (pt.breakReason || pt.navUnit === null || !Number.isFinite(pt.navUnit) || pt.navUnit <= 0) {
      byDate.set(pt.snapshotDate, null)
      continue
    }
    if (anchorNav === null) {
      anchorNav = pt.navUnit
    }
    const base100 = Number(((pt.navUnit / anchorNav) * 100).toFixed(2))
    byDate.set(pt.snapshotDate, base100)
    validCount += 1
  }

  return { byDate, validCount }
}

export function GlobalMarketTrendsBoard() {
  const { t } = useTranslation('intel')
  const locale = useAppStore((s) => s.localeState.resolvedLocale)
  const systemText = useSystemText()

  const globalMarketTrends = useAppStore((s) => s.globalMarketTrends)
  const loadingGlobalMarketTrends = useAppStore((s) => s.loadingGlobalMarketTrends)
  const focusGlobalIndexCode = useAppStore((s) => s.focusGlobalIndexCode)
  const setFocusGlobalIndexCode = useAppStore((s) => s.setFocusGlobalIndexCode)
  const loadGlobalMarketTrends = useAppStore((s) => s.loadGlobalMarketTrends)

  const overview = useAppStore((s) => s.overview)
  const viewScope = useAppStore((s) => s.viewScope)
  const groupScopeKey = useAppStore((s) => s.groupScopeKey)
  const runEpochGuarded = useAppStore((s) => s.runEpochGuarded)
  const openInstrumentDossier = useAppStore((s) => s.openInstrumentDossier)

  const [timeframe, setTimeframe] = useState<GlobalTrendTimeframe>('3M')
  const [selectedCode, setSelectedCode] = useState<string | null>(() =>
    focusGlobalIndexCode ? focusGlobalIndexCode.trim().toUpperCase() : null
  )
  const [comparedCodes, setComparedCodes] = useState<string[]>([...DEFAULT_COMPARE_CODES])
  const [compareTouched, setCompareTouched] = useState(false)
  const [overlayPortfolio, setOverlayPortfolio] = useState(false)
  const [detailExpanded, setDetailExpanded] = useState(true)
  const [fetchedTwrSeries, setFetchedTwrSeries] = useState<TwrSeriesResult | null>(null)

  const rangeDays = useMemo(() => resolveRangeDays(timeframe), [timeframe])

  useEffect(() => {
    if (typeof loadGlobalMarketTrends !== 'function') return
    void loadGlobalMarketTrends({ rangeDays })
  }, [loadGlobalMarketTrends, rangeDays])

  const indices = globalMarketTrends?.indices ?? []

  // Sync external focusGlobalIndexCode (e.g. from TitleBar ticker drill-down)
  useEffect(() => {
    if (!focusGlobalIndexCode) return
    const normalized = focusGlobalIndexCode.trim().toUpperCase()
    setSelectedCode(normalized)
    setDetailExpanded(true)
    setComparedCodes((prev) =>
      prev.includes(normalized) ? prev : [...prev, normalized]
    )
  }, [focusGlobalIndexCode])

  // Initialize default selection & comparison chips when indices load
  useEffect(() => {
    if (indices.length === 0) return
    const availableCodes = indices.map((item) => item.code.trim().toUpperCase())
    setSelectedCode((prev) => {
      if (prev && availableCodes.includes(prev)) return prev
      if (focusGlobalIndexCode) {
        const focused = focusGlobalIndexCode.trim().toUpperCase()
        if (availableCodes.includes(focused)) return focused
      }
      return availableCodes[0]
    })
    if (!compareTouched) {
      const defaultsPresent = DEFAULT_COMPARE_CODES.filter((c) => availableCodes.includes(c))
      const initial = defaultsPresent.length > 0 ? [...defaultsPresent] : availableCodes.slice(0, 4)
      if (focusGlobalIndexCode) {
        const focused = focusGlobalIndexCode.trim().toUpperCase()
        if (availableCodes.includes(focused) && !initial.includes(focused)) {
          initial.push(focused)
        }
      }
      setComparedCodes(initial)
    }
  }, [compareTouched, focusGlobalIndexCode, indices])

  // Lazily fetch TWR series when portfolio overlay is requested and overview.twr has insufficient points
  const overviewTwrPoints = overview?.twr?.points ?? []
  useEffect(() => {
    if (!overlayPortfolio) return
    const validOverviewPoints = overviewTwrPoints.filter(
      (p) => !p.breakReason && p.navUnit !== null && Number.isFinite(p.navUnit) && p.navUnit > 0
    )
    if (validOverviewPoints.length >= 2) return
    let active = true
    void runEpochGuarded(
      (api) => api.getTwrSeries({ scope: viewScope, groupScopeKey }),
      (series) => {
        if (active) setFetchedTwrSeries(series)
      }
    )
    return () => {
      active = false
    }
  }, [groupScopeKey, overlayPortfolio, overviewTwrPoints, runEpochGuarded, viewScope])

  const effectiveTwrSeries = useMemo(() => {
    if (overviewTwrPoints.length >= 2) return overview?.twr ?? null
    return fetchedTwrSeries ?? overview?.twr ?? null
  }, [fetchedTwrSeries, overview?.twr, overviewTwrPoints.length])

  const activeSelectedCode = useMemo(() => {
    if (indices.length === 0) return null
    if (selectedCode) {
      const found = indices.find(
        (item) => item.code.trim().toUpperCase() === selectedCode.trim().toUpperCase()
      )
      if (found) return found.code.trim().toUpperCase()
    }
    return indices[0].code.trim().toUpperCase()
  }, [indices, selectedCode])

  const selectedIndex = useMemo(() => {
    if (!activeSelectedCode) return null
    return (
      indices.find((item) => item.code.trim().toUpperCase() === activeSelectedCode) ??
      indices[0] ??
      null
    )
  }, [activeSelectedCode, indices])

  const activeCompareItems = useMemo(() => {
    if (indices.length === 0) return []
    const set = new Set(comparedCodes.map((c) => c.trim().toUpperCase()))
    const matched = indices.filter((item) => set.has(item.code.trim().toUpperCase()))
    if (matched.length > 0) return matched
    if (!compareTouched) {
      const defaults = indices.filter((item) =>
        (DEFAULT_COMPARE_CODES as readonly string[]).includes(item.code.trim().toUpperCase())
      )
      return defaults.length > 0 ? defaults : indices.slice(0, 4)
    }
    return []
  }, [compareTouched, comparedCodes, indices])

  const { compareChartRows, portfolioValidPointsCount } = useMemo(() => {
    const dateSet = new Set<string>()
    const indexMaps = new Map<string, Map<string, number>>()

    for (const item of activeCompareItems) {
      const upper = item.code.trim().toUpperCase()
      const map = new Map<string, number>()
      const validPts = item.series.filter(
        (pt) => Number.isFinite(pt.close) && pt.close > 0 && Boolean(pt.date)
      )
      const firstClose = validPts[0]?.close ?? null
      for (const pt of validPts) {
        const base100 =
          Number.isFinite(pt.normalized) && pt.normalized > 0
            ? Number(pt.normalized.toFixed(2))
            : firstClose && firstClose > 0
              ? Number(((pt.close / firstClose) * 100).toFixed(2))
              : null
        if (base100 !== null) {
          map.set(pt.date, base100)
          dateSet.add(pt.date)
        }
      }
      indexMaps.set(upper, map)
    }

    const indexDatesSorted = Array.from(dateSet).sort((a, b) => a.localeCompare(b))
    const minIndexDate = indexDatesSorted[0] ?? null
    const maxIndexDate = indexDatesSorted[indexDatesSorted.length - 1] ?? null

    let portfolioMap = new Map<string, number | null>()
    let portfolioValid = 0

    if (overlayPortfolio && effectiveTwrSeries?.points?.length) {
      const built = buildNormalizedPortfolioMap(
        effectiveTwrSeries.points,
        minIndexDate,
        maxIndexDate
      )
      portfolioMap = built.byDate
      portfolioValid = built.validCount
      if (portfolioValid >= 2) {
        for (const d of portfolioMap.keys()) {
          dateSet.add(d)
        }
      }
    }

    const allDates = Array.from(dateSet).sort((a, b) => a.localeCompare(b))
    const rows = allDates.map((date) => {
      const row: Record<string, string | number | null> = {
        date,
        shortDate: formatDate(locale, date, { month: 'short', day: 'numeric' })
      }
      for (const item of activeCompareItems) {
        const upper = item.code.trim().toUpperCase()
        row[upper] = indexMaps.get(upper)?.get(date) ?? null
      }
      if (overlayPortfolio && portfolioValid >= 2) {
        row.__PORTFOLIO__ = portfolioMap.has(date) ? (portfolioMap.get(date) ?? null) : null
      }
      return row
    })

    return {
      compareChartRows: rows,
      portfolioValidPointsCount: portfolioValid
    }
  }, [activeCompareItems, effectiveTwrSeries?.points, locale, overlayPortfolio])

  const detailChartRows = useMemo(
    () => (selectedIndex ? buildDetailChartRows(selectedIndex.series, locale) : []),
    [locale, selectedIndex]
  )

  const detailHasVolume = useMemo(
    () => detailChartRows.some((r) => r.volume !== null && r.volume > 0),
    [detailChartRows]
  )

  const detailMaxVolume = useMemo(() => {
    let maxVol = 0
    for (const r of detailChartRows) {
      if (r.volume !== null && r.volume > maxVol) maxVol = r.volume
    }
    return maxVol > 0 ? maxVol : 1
  }, [detailChartRows])

  const handleSelectCard = (code: string) => {
    const upper = code.trim().toUpperCase()
    setSelectedCode(upper)
    setDetailExpanded(true)
    setFocusGlobalIndexCode?.(upper)
  }

  const handleToggleCompareChip = (code: string) => {
    const upper = code.trim().toUpperCase()
    setCompareTouched(true)
    setComparedCodes((prev) =>
      prev.includes(upper) ? prev.filter((item) => item !== upper) : [...prev, upper]
    )
  }

  const handleRefresh = () => {
    if (typeof loadGlobalMarketTrends !== 'function') return
    void loadGlobalMarketTrends({ rangeDays, forceRefresh: true })
  }

  const indexColorMap = useMemo(() => {
    const map = new Map<string, string>()
    indices.forEach((item, idx) => {
      const upper = item.code.trim().toUpperCase()
      map.set(upper, resolveIndexColor(upper, idx))
    })
    return map
  }, [indices])

  const indexLabelMap = useMemo(() => {
    const map = new Map<string, string>()
    for (const item of indices) {
      map.set(item.code.trim().toUpperCase(), systemText(item.name))
    }
    return map
  }, [indices, systemText])

  return (
    <section
      data-testid="global-market-trends-board"
      className="flex flex-col gap-3.5"
    >
      {/* Header Bar */}
      <div className="fv-panel flex flex-wrap items-center justify-between gap-3 px-4 py-3">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Globe size={15} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
          <h2
            className="m-0 text-[14px] font-semibold tracking-[-0.01em]"
            style={{ color: 'var(--ink-primary)' }}
          >
            {t('trends.title', { defaultValue: 'Global Market Indices Trends' })}
          </h2>
          {globalMarketTrends?.asOfDate ? (
            <Badge tone="neutral">
              <span className="font-mono-num">
                {t('asOf', { date: globalMarketTrends.asOfDate })}
              </span>
            </Badge>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            role="group"
            aria-label={t('trends.timeframeAria', { defaultValue: 'Index trend timeframe' })}
            className="fv-segmented"
          >
            {TIMEFRAMES.map((tf) => {
              const active = timeframe === tf
              return (
                <button
                  key={tf}
                  type="button"
                  data-testid={`global-trends-range-${tf}`}
                  data-active={active ? 'true' : 'false'}
                  aria-pressed={active}
                  onClick={() => setTimeframe(tf)}
                  className="fv-segmented-btn font-mono-num !px-2.5 !text-[11.5px]"
                >
                  {t(`trends.range${tf}`, { defaultValue: tf })}
                </button>
              )
            })}
          </div>

          <button
            type="button"
            data-testid="global-trends-refresh-btn"
            disabled={loadingGlobalMarketTrends}
            onClick={handleRefresh}
            className="fv-btn fv-btn-ghost !h-7 !px-2.5 !text-[12px]"
          >
            <RefreshCw
              size={13}
              strokeWidth={1.85}
              className={loadingGlobalMarketTrends ? 'fv-spin' : ''}
            />
            <span>
              {loadingGlobalMarketTrends
                ? t('refreshing')
                : t('trends.refresh', { defaultValue: 'Refresh' })}
            </span>
          </button>
        </div>
      </div>

      {indices.length === 0 ? (
        <div
          data-testid="global-market-trends-empty"
          className="rounded-[10px] border border-dashed px-6 py-8 text-center text-[12.5px]"
          style={{ borderColor: 'var(--border-strong)', color: 'var(--ink-muted)' }}
        >
          {loadingGlobalMarketTrends
            ? t('trends.loading', { defaultValue: 'Loading global market trends…' })
            : t('trends.empty', {
                defaultValue:
                  'No global index trend history yet. Click Refresh to load from local cache or market sources.'
              })}
        </div>
      ) : (
        <>
          {/* 8 Global Index Trend Mini-Cards (4x2 on xl desktop, 2x4 on sm) */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {indices.map((item) => {
              const upperCode = item.code.trim().toUpperCase()
              const isSelected = activeSelectedCode === upperCode
              const localizedName = systemText(item.name)
              const dayColor = pnlToneColor(item.dayChangePct)
              const dayBg = pnlSoftBg(item.dayChangePct)
              const rangeColor = pnlToneColor(item.rangeReturnPct)

              return (
                <button
                  key={upperCode}
                  type="button"
                  data-testid={`global-index-card-${item.code}`}
                  data-selected={isSelected ? 'true' : 'false'}
                  aria-pressed={isSelected}
                  onClick={() => handleSelectCard(item.code)}
                  className="fv-panel flex flex-col gap-2.5 px-3.5 py-3 text-left transition-colors hover:bg-[var(--bg-hover)]"
                  style={
                    isSelected
                      ? {
                          backgroundColor: 'var(--accent-soft)',
                          borderColor: 'var(--accent-border)'
                        }
                      : undefined
                  }
                >
                  {/* Top Row: Name + Code | Day Change Pill */}
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div
                        className="truncate text-[12.5px] font-semibold leading-snug"
                        style={{ color: 'var(--ink-primary)' }}
                        title={localizedName}
                      >
                        {localizedName}
                      </div>
                      <div
                        className="mt-0.5 font-mono-num text-[10.5px]"
                        style={{ color: 'var(--ink-muted)' }}
                      >
                        {item.code} · {item.currency}
                      </div>
                    </div>

                    <span
                      className="inline-flex shrink-0 items-center gap-0.5 rounded-full px-2 py-0.5 font-mono-num text-[11px] font-medium"
                      style={{ backgroundColor: dayBg, color: dayColor }}
                    >
                      {item.dayChangePct !== null && item.dayChangePct > 0 ? (
                        <TrendingUp size={10.5} strokeWidth={2} />
                      ) : item.dayChangePct !== null && item.dayChangePct < 0 ? (
                        <TrendingDown size={10.5} strokeWidth={2} />
                      ) : null}
                      <span>{formatSignedPct(locale, item.dayChangePct, true)}</span>
                    </span>
                  </div>

                  {/* Level & Range Return */}
                  <div className="flex items-baseline justify-between gap-2">
                    <span
                      className="font-mono-num text-[17px] font-semibold tracking-[-0.015em]"
                      style={{ color: 'var(--ink-primary)' }}
                    >
                      {formatIndexLevel(locale, item.latestClose)}
                    </span>
                    <span className="inline-flex items-baseline gap-1 text-[11px]">
                      <span style={{ color: 'var(--ink-muted)' }}>
                        {t('trends.rangeReturn', { defaultValue: 'Range' })}
                      </span>
                      <span
                        className="font-mono-num font-medium"
                        style={{ color: rangeColor }}
                      >
                        {formatSignedPct(locale, item.rangeReturnPct, true)}
                      </span>
                    </span>
                  </div>

                  {/* Genuine Pure-SVG Mini Area Sparkline */}
                  <MiniIndexSparkline
                    code={item.code}
                    series={item.series}
                    rangeReturnPct={item.rangeReturnPct}
                    ariaLabel={t('trends.sparklineAria', {
                      name: localizedName,
                      defaultValue: `${localizedName} trend sparkline`
                    })}
                  />

                  {/* Quiet Technical Footer Strip: MA20 / MA60 / Vol60d */}
                  <div
                    className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 border-t pt-2 font-mono-num text-[10.5px]"
                    style={{ borderColor: 'var(--border-hairline)', color: 'var(--ink-muted)' }}
                  >
                    <span className="inline-flex items-center gap-1">
                      <span>{t('trends.ma20', { defaultValue: 'MA20' })}</span>
                      <span
                        className="font-medium"
                        style={{
                          color:
                            item.aboveMa20 === true
                              ? 'var(--pnl-up)'
                              : item.aboveMa20 === false
                                ? 'var(--pnl-down)'
                                : 'var(--ink-muted)'
                        }}
                      >
                        {item.ma20 !== null ? formatIndexLevel(locale, item.ma20) : '--'}
                      </span>
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <span>{t('trends.ma60', { defaultValue: 'MA60' })}</span>
                      <span
                        className="font-medium"
                        style={{
                          color:
                            item.aboveMa60 === true
                              ? 'var(--pnl-up)'
                              : item.aboveMa60 === false
                                ? 'var(--pnl-down)'
                                : 'var(--ink-muted)'
                        }}
                      >
                        {item.ma60 !== null ? formatIndexLevel(locale, item.ma60) : '--'}
                      </span>
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <span>{t('trends.vol60d', { defaultValue: 'Vol60d' })}</span>
                      <span style={{ color: 'var(--ink-secondary)' }}>
                        {item.volatility60dPct !== null
                          ? formatSignedPct(locale, item.volatility60dPct, false)
                          : '--'}
                      </span>
                    </span>
                  </div>
                </button>
              )
            })}
          </div>

          {/* Multi-Index Normalized Base-100 Comparison Chart */}
          <section
            data-testid="global-index-compare-chart"
            className="fv-panel flex flex-col gap-3 px-4 py-3.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <Layers size={14} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
                  <h3
                    className="m-0 text-[13.5px] font-semibold tracking-[-0.01em]"
                    style={{ color: 'var(--ink-primary)' }}
                  >
                    {t('trends.compareTitle', {
                      defaultValue: 'Multi-Index Normalized Comparison (Base = 100)'
                    })}
                  </h3>
                </div>
                <p
                  className="mt-0.5 mb-0 text-[11.5px]"
                  style={{ color: 'var(--ink-muted)' }}
                >
                  {t('trends.compareSubtitle', {
                    defaultValue: 'Toggle index chips to compare normalized cumulative performance'
                  })}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {overlayPortfolio && portfolioValidPointsCount < 2 ? (
                  <span className="text-[11px]" style={{ color: 'var(--status-warn)' }}>
                    {t('trends.portfolioNoData', {
                      defaultValue: 'Insufficient portfolio TWR snapshots for overlay'
                    })}
                  </span>
                ) : null}

                <button
                  type="button"
                  data-testid="compare-overlay-portfolio-btn"
                  aria-pressed={overlayPortfolio}
                  onClick={() => setOverlayPortfolio((prev) => !prev)}
                  className="fv-btn !h-7 !rounded-full !px-3 !text-[11.5px]"
                  style={
                    overlayPortfolio
                      ? {
                          backgroundColor: 'var(--accent-soft)',
                          borderColor: 'var(--accent-border)',
                          color: 'var(--accent)'
                        }
                      : undefined
                  }
                >
                  <span
                    aria-hidden="true"
                    className="inline-block h-2 w-2 rounded-full"
                    style={{
                      backgroundColor: overlayPortfolio
                        ? 'var(--chart-primary)'
                        : 'var(--border-strong)'
                    }}
                  />
                  <span>
                    {t('trends.overlayPortfolio', {
                      defaultValue: 'Overlay My Portfolio (TWR)'
                    })}
                  </span>
                </button>
              </div>
            </div>

            {/* Interactive Index Chip Row */}
            <div className="flex flex-wrap items-center gap-1.5">
              {indices.map((item, idx) => {
                const upper = item.code.trim().toUpperCase()
                const active = activeCompareItems.some(
                  (c) => c.code.trim().toUpperCase() === upper
                )
                const color = resolveIndexColor(upper, idx)
                const localizedName = systemText(item.name)

                return (
                  <button
                    key={upper}
                    type="button"
                    data-testid={`compare-chip-${item.code}`}
                    aria-pressed={active}
                    onClick={() => handleToggleCompareChip(item.code)}
                    className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11.5px] font-medium transition-colors hover:bg-[var(--bg-hover)]"
                    style={{
                      backgroundColor: active ? 'var(--bg-subtle)' : 'transparent',
                      borderColor: active ? 'var(--border-strong)' : 'var(--border-hairline)',
                      color: active ? 'var(--ink-primary)' : 'var(--ink-muted)'
                    }}
                  >
                    <span
                      aria-hidden="true"
                      className="inline-block h-2 w-2 shrink-0 rounded-full"
                      style={{
                        backgroundColor: color,
                        opacity: active ? 1 : 0.35
                      }}
                    />
                    <span>{localizedName}</span>
                    <span
                      className="font-mono-num text-[10.5px]"
                      style={{ color: 'var(--ink-muted)' }}
                    >
                      {item.code}
                    </span>
                  </button>
                )
              })}
            </div>

            {/* Base-100 Recharts LineChart */}
            <div className="h-[240px] w-full">
              {compareChartRows.length >= 2 ? (
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart
                    data={compareChartRows}
                    margin={{ top: 8, right: 12, left: 2, bottom: 2 }}
                  >
                    <CartesianGrid
                      stroke="var(--border-hairline)"
                      strokeDasharray="3 3"
                      vertical={false}
                    />
                    <XAxis
                      dataKey="shortDate"
                      minTickGap={34}
                      interval="preserveStartEnd"
                      tick={{ fontSize: 11, fill: 'var(--ink-muted)' }}
                      axisLine={{ stroke: 'var(--border-hairline)' }}
                      tickLine={false}
                    />
                    <YAxis
                      width={52}
                      domain={['auto', 'auto']}
                      tick={{ fontSize: 11, fill: 'var(--ink-muted)' }}
                      axisLine={false}
                      tickLine={false}
                      tickFormatter={(val: number) => val.toFixed(0)}
                    />
                    <ReferenceLine
                      y={100}
                      stroke="var(--border-strong)"
                      strokeDasharray="4 4"
                    />
                    <Tooltip
                      content={({ active, payload }) => {
                        if (!active || !payload || payload.length === 0) return null
                        const row = payload[0]?.payload as
                          | Record<string, string | number | null>
                          | undefined
                        const dateStr = typeof row?.date === 'string' ? row.date : ''
                        const entries = payload
                          .filter(
                            (entry) =>
                              typeof entry.value === 'number' && Number.isFinite(entry.value)
                          )
                          .sort((a, b) => Number(b.value) - Number(a.value))
                        if (entries.length === 0) return null

                        return (
                          <div
                            className="rounded-[8px] border px-3 py-2 text-[11.5px] tabular-nums"
                            style={{
                              backgroundColor: 'var(--bg-surface)',
                              borderColor: 'var(--border-strong)',
                              boxShadow: 'var(--shadow-popover)'
                            }}
                          >
                            <div
                              className="mb-1.5 font-semibold"
                              style={{ color: 'var(--ink-primary)' }}
                            >
                              {dateStr ? formatDate(locale, dateStr) : '--'}
                            </div>
                            <div className="flex flex-col gap-1">
                              {entries.map((entry) => {
                                const key = String(entry.dataKey ?? '')
                                const val = Number(entry.value)
                                const cumPct = val - 100
                                const label =
                                  key === '__PORTFOLIO__'
                                    ? t('trends.portfolioSeriesLabel', {
                                        defaultValue: 'My Portfolio (TWR)'
                                      })
                                    : (indexLabelMap.get(key) ?? key)
                                const swatch =
                                  key === '__PORTFOLIO__'
                                    ? 'var(--chart-primary)'
                                    : (indexColorMap.get(key) ?? 'var(--ink-secondary)')

                                return (
                                  <div
                                    key={key}
                                    className="flex items-center justify-between gap-4"
                                  >
                                    <span className="inline-flex items-center gap-1.5">
                                      <span
                                        className="inline-block h-2 w-2 rounded-full"
                                        style={{ backgroundColor: swatch }}
                                      />
                                      <span style={{ color: 'var(--ink-secondary)' }}>
                                        {label}
                                      </span>
                                    </span>
                                    <span className="inline-flex items-baseline gap-2 font-mono-num">
                                      <span style={{ color: 'var(--ink-primary)' }}>
                                        {val.toFixed(2)}
                                      </span>
                                      <span
                                        className="font-medium"
                                        style={{ color: pnlToneColor(cumPct) }}
                                      >
                                        {formatSignedPct(locale, cumPct, true)}
                                      </span>
                                    </span>
                                  </div>
                                )
                              })}
                            </div>
                          </div>
                        )
                      }}
                    />

                    {activeCompareItems.map((item) => {
                      const upper = item.code.trim().toUpperCase()
                      const stroke = indexColorMap.get(upper) ?? 'var(--ink-secondary)'
                      const isFocused = upper === activeSelectedCode
                      return (
                        <Line
                          key={upper}
                          type="monotone"
                          dataKey={upper}
                          name={systemText(item.name)}
                          stroke={stroke}
                          strokeWidth={isFocused ? 2 : 1.5}
                          dot={false}
                          connectNulls
                          isAnimationActive={false}
                        />
                      )
                    })}

                    {overlayPortfolio && portfolioValidPointsCount >= 2 ? (
                      <Line
                        type="monotone"
                        dataKey="__PORTFOLIO__"
                        name={t('trends.portfolioSeriesLabel', {
                          defaultValue: 'My Portfolio (TWR)'
                        })}
                        stroke="var(--chart-primary)"
                        strokeWidth={2.2}
                        dot={false}
                        connectNulls={!effectiveTwrSeries?.hasBreaks}
                        isAnimationActive={false}
                      />
                    ) : null}
                  </LineChart>
                </ResponsiveContainer>
              ) : (
                <div
                  className="flex h-full items-center justify-center rounded-[8px] border border-dashed px-4 text-center text-[12px]"
                  style={{ borderColor: 'var(--border-strong)', color: 'var(--ink-muted)' }}
                >
                  {t('trends.compareEmpty', {
                    defaultValue: 'Select at least one index with historical points to compare.'
                  })}
                </div>
              )}
            </div>
          </section>

          {/* Selected Index Detail Panel (Close + MA5/MA20/MA60 + Optional Volume Bars) */}
          {selectedIndex ? (
            <section
              data-testid="global-index-detail-panel"
              data-index-code={selectedIndex.code}
              className="fv-panel overflow-hidden"
            >
              <div
                className="flex flex-wrap items-center justify-between gap-2.5 border-b px-4 py-3"
                style={{
                  borderColor: 'var(--border-hairline)',
                  backgroundColor: 'var(--bg-chrome)'
                }}
              >
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <Activity size={14} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
                  <h3
                    className="m-0 text-[13.5px] font-semibold tracking-[-0.01em]"
                    style={{ color: 'var(--ink-primary)' }}
                  >
                    {systemText(selectedIndex.name)}
                  </h3>
                  <Badge tone="neutral">
                    <span className="font-mono-num">{selectedIndex.code}</span>
                  </Badge>
                  <Badge tone="neutral">{selectedIndex.currency}</Badge>
                  <span
                    className="font-mono-num text-[13px] font-semibold"
                    style={{ color: 'var(--ink-primary)' }}
                  >
                    {formatIndexLevel(locale, selectedIndex.latestClose)}
                  </span>
                  <span
                    className="font-mono-num text-[12px] font-medium"
                    style={{ color: pnlToneColor(selectedIndex.dayChangePct) }}
                  >
                    {formatSignedPct(locale, selectedIndex.dayChangePct, true)}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    data-testid="global-index-open-dossier-btn"
                    onClick={() =>
                      void openInstrumentDossier({
                        assetId: null,
                        symbol: (selectedIndex.symbol || selectedIndex.code).trim().toUpperCase(),
                        market: selectedIndex.market,
                        currency: selectedIndex.currency
                      })
                    }
                    className="fv-btn fv-btn-ghost !h-7 !px-2 !text-[11.5px]"
                  >
                    <span>{t('trends.openDossier', { defaultValue: 'Open Dossier' })}</span>
                    <ArrowUpRight size={12} strokeWidth={1.85} />
                  </button>

                  <button
                    type="button"
                    data-testid="global-index-detail-toggle"
                    aria-expanded={detailExpanded}
                    onClick={() => setDetailExpanded((v) => !v)}
                    className="fv-btn fv-btn-ghost !h-7 !px-2 !text-[11.5px]"
                  >
                    <span>
                      {detailExpanded
                        ? t('trends.detailCollapse', { defaultValue: 'Collapse' })
                        : t('trends.detailExpand', { defaultValue: 'Expand' })}
                    </span>
                    {detailExpanded ? (
                      <ChevronUp size={13} strokeWidth={1.85} />
                    ) : (
                      <ChevronDown size={13} strokeWidth={1.85} />
                    )}
                  </button>
                </div>
              </div>

              {detailExpanded ? (
                <div className="flex flex-col gap-3 px-4 py-3.5">
                  {/* Legend & Key Stats Strip */}
                  <div
                    className="flex flex-wrap items-center justify-between gap-2 text-[11.5px] tabular-nums"
                    style={{ color: 'var(--ink-muted)' }}
                  >
                    <div className="flex flex-wrap items-center gap-3.5">
                      <span className="inline-flex items-center gap-1.5">
                        <span
                          className="inline-block h-0.5 w-3.5"
                          style={{ backgroundColor: 'var(--chart-primary)' }}
                        />
                        <span style={{ color: 'var(--ink-secondary)' }}>
                          {t('trends.closePrice', { defaultValue: 'Close' })}
                        </span>
                      </span>
                      <span className="inline-flex items-center gap-1.5">
                        <span
                          className="inline-block h-0.5 w-3.5"
                          style={{ backgroundColor: 'var(--status-warn)' }}
                        />
                        <span>{t('trends.ma5', { defaultValue: 'MA5' })}</span>
                      </span>
                      <span className="inline-flex items-center gap-1.5">
                        <span
                          className="inline-block h-0.5 w-3.5"
                          style={{ backgroundColor: 'var(--chart-series-3)' }}
                        />
                        <span>{t('trends.ma20', { defaultValue: 'MA20' })}</span>
                      </span>
                      <span className="inline-flex items-center gap-1.5">
                        <span
                          className="inline-block h-0.5 w-3.5 border-t border-dashed"
                          style={{ borderColor: 'var(--ink-secondary)' }}
                        />
                        <span>{t('trends.ma60', { defaultValue: 'MA60' })}</span>
                      </span>
                      {detailHasVolume ? (
                        <span className="inline-flex items-center gap-1.5">
                          <span
                            className="inline-block h-2 w-2.5 rounded-[2px]"
                            style={{ backgroundColor: 'var(--border-strong)' }}
                          />
                          <span>{t('trends.volume', { defaultValue: 'Volume' })}</span>
                        </span>
                      ) : null}
                    </div>

                    <div className="flex flex-wrap items-center gap-3 font-mono-num">
                      <span>
                        {t('trends.rangeReturn', { defaultValue: 'Range' })}{' '}
                        <strong style={{ color: pnlToneColor(selectedIndex.rangeReturnPct) }}>
                          {formatSignedPct(locale, selectedIndex.rangeReturnPct, true)}
                        </strong>
                      </span>
                      <span>
                        {t('trends.vol60d', { defaultValue: 'Vol60d' })}{' '}
                        <strong style={{ color: 'var(--ink-secondary)' }}>
                          {selectedIndex.volatility60dPct !== null
                            ? formatSignedPct(locale, selectedIndex.volatility60dPct, false)
                            : '--'}
                        </strong>
                      </span>
                    </div>
                  </div>

                  {/* Detail ComposedChart */}
                  <div className="h-[230px] w-full">
                    {detailChartRows.length >= 2 ? (
                      <ResponsiveContainer width="100%" height="100%">
                        <ComposedChart
                          data={detailChartRows}
                          margin={{ top: 8, right: 12, left: 4, bottom: 2 }}
                        >
                          <CartesianGrid
                            stroke="var(--border-hairline)"
                            strokeDasharray="3 3"
                            vertical={false}
                          />
                          <XAxis
                            dataKey="shortDate"
                            minTickGap={34}
                            interval="preserveStartEnd"
                            tick={{ fontSize: 11, fill: 'var(--ink-muted)' }}
                            axisLine={{ stroke: 'var(--border-hairline)' }}
                            tickLine={false}
                          />
                          <YAxis
                            yAxisId="price"
                            width={62}
                            domain={['auto', 'auto']}
                            tick={{ fontSize: 11, fill: 'var(--ink-muted)' }}
                            axisLine={false}
                            tickLine={false}
                            tickFormatter={(val: number) =>
                              formatNumber(locale, val, { maximumFractionDigits: 1 })
                            }
                          />
                          {detailHasVolume ? (
                            <YAxis
                              yAxisId="vol"
                              orientation="right"
                              hide
                              domain={[0, detailMaxVolume * 4.5]}
                            />
                          ) : null}
                          <Tooltip
                            content={({ active, payload }) => {
                              if (!active || !payload || payload.length === 0) return null
                              const row = payload[0]?.payload as DetailChartRow | undefined
                              if (!row) return null
                              return (
                                <div
                                  className="rounded-[8px] border px-3 py-2 text-[11.5px] tabular-nums"
                                  style={{
                                    backgroundColor: 'var(--bg-surface)',
                                    borderColor: 'var(--border-strong)',
                                    boxShadow: 'var(--shadow-popover)'
                                  }}
                                >
                                  <div
                                    className="mb-1 font-semibold"
                                    style={{ color: 'var(--ink-primary)' }}
                                  >
                                    {formatDate(locale, row.date)}
                                  </div>
                                  <div className="flex flex-col gap-0.5 font-mono-num">
                                    <div className="flex justify-between gap-4">
                                      <span style={{ color: 'var(--ink-muted)' }}>
                                        {t('trends.closePrice', { defaultValue: 'Close' })}
                                      </span>
                                      <span
                                        className="font-semibold"
                                        style={{ color: 'var(--ink-primary)' }}
                                      >
                                        {formatIndexLevel(locale, row.close)}
                                      </span>
                                    </div>
                                    {row.ma5 !== null ? (
                                      <div className="flex justify-between gap-4">
                                        <span style={{ color: 'var(--status-warn)' }}>
                                          {t('trends.ma5', { defaultValue: 'MA5' })}
                                        </span>
                                        <span style={{ color: 'var(--ink-secondary)' }}>
                                          {formatIndexLevel(locale, row.ma5)}
                                        </span>
                                      </div>
                                    ) : null}
                                    {row.ma20 !== null ? (
                                      <div className="flex justify-between gap-4">
                                        <span style={{ color: 'var(--chart-series-3)' }}>
                                          {t('trends.ma20', { defaultValue: 'MA20' })}
                                        </span>
                                        <span style={{ color: 'var(--ink-secondary)' }}>
                                          {formatIndexLevel(locale, row.ma20)}
                                        </span>
                                      </div>
                                    ) : null}
                                    {row.ma60 !== null ? (
                                      <div className="flex justify-between gap-4">
                                        <span style={{ color: 'var(--ink-secondary)' }}>
                                          {t('trends.ma60', { defaultValue: 'MA60' })}
                                        </span>
                                        <span style={{ color: 'var(--ink-secondary)' }}>
                                          {formatIndexLevel(locale, row.ma60)}
                                        </span>
                                      </div>
                                    ) : null}
                                    {row.volume !== null ? (
                                      <div className="flex justify-between gap-4">
                                        <span style={{ color: 'var(--ink-muted)' }}>
                                          {t('trends.volume', { defaultValue: 'Volume' })}
                                        </span>
                                        <span style={{ color: 'var(--ink-secondary)' }}>
                                          {formatCompactVolume(locale, row.volume)}
                                        </span>
                                      </div>
                                    ) : null}
                                  </div>
                                </div>
                              )
                            }}
                          />

                          {detailHasVolume ? (
                            <Bar
                              yAxisId="vol"
                              dataKey="volume"
                              fill="var(--border-strong)"
                              fillOpacity={0.42}
                              barSize={5}
                              isAnimationActive={false}
                            />
                          ) : null}

                          <Line
                            yAxisId="price"
                            type="monotone"
                            dataKey="close"
                            stroke="var(--chart-primary)"
                            strokeWidth={2}
                            dot={false}
                            isAnimationActive={false}
                          />
                          <Line
                            yAxisId="price"
                            type="monotone"
                            dataKey="ma5"
                            stroke="var(--status-warn)"
                            strokeWidth={1.25}
                            dot={false}
                            connectNulls={false}
                            isAnimationActive={false}
                          />
                          <Line
                            yAxisId="price"
                            type="monotone"
                            dataKey="ma20"
                            stroke="var(--chart-series-3)"
                            strokeWidth={1.4}
                            dot={false}
                            connectNulls={false}
                            isAnimationActive={false}
                          />
                          <Line
                            yAxisId="price"
                            type="monotone"
                            dataKey="ma60"
                            stroke="var(--ink-secondary)"
                            strokeWidth={1.4}
                            strokeDasharray="4 3"
                            dot={false}
                            connectNulls={false}
                            isAnimationActive={false}
                          />
                        </ComposedChart>
                      </ResponsiveContainer>
                    ) : (
                      <div
                        className="flex h-full items-center justify-center rounded-[8px] border border-dashed px-4 text-center text-[12px]"
                        style={{ borderColor: 'var(--border-strong)', color: 'var(--ink-muted)' }}
                      >
                        {t('trends.insufficientSeries', {
                          defaultValue:
                            'Insufficient historical points in this range (fewer than 2 real points)'
                        })}
                      </div>
                    )}
                  </div>
                </div>
              ) : null}
            </section>
          ) : null}
        </>
      )}
    </section>
  )
}
