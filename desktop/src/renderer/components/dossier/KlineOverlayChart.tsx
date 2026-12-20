import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Activity,
  BarChart3,
  CandlestickChart,
  Crosshair,
  Layers,
  RefreshCw,
  Target
} from 'lucide-react'
import type {
  AssetReviewTradeMarker,
  ChipDistributionResult,
  ChipDistributionState,
  CurrencyCode,
  DecisionSignalRecord,
  OhlcvWithIndicatorsResult,
  TechnicalBuyZoneSignal,
  TechnicalIndicatorSeriesPoint,
  TechnicalMaAlignment
} from '@shared/types/domain'
import { PRICE_SCALE } from '@shared/engine/money'
import {
  formatDate,
  formatMoney,
  formatNumber,
  formatPercent,
  formatPrice,
  formatQuantity,
  type AppLocale
} from '@shared/i18n/runtime'
import { useAppStore } from '../../stores/useAppStore'
import { Badge, type BadgeTone } from '../common/Badge'
import { MaskedValue, maskAmountText } from '../common/MaskedValue'
import type { KlineSniperLevels } from './dossierHelpers'

export type { KlineSniperLevels }

export interface KlineOverlayChartProps {
  data: OhlcvWithIndicatorsResult | null
  chipData?: ChipDistributionResult | null
  loading: boolean
  syncing: boolean
  tradeMarkers?: readonly AssetReviewTradeMarker[]
  signals?: readonly DecisionSignalRecord[]
  avgCostPrice?: number | null
  avgCostLabel?: string
  pnlPct?: number | null
  sniperLevels?: KlineSniperLevels | null
  defaultShowSniperLevels?: boolean
  privacyBlur: boolean
  onSync: () => void
}

const SVG_WIDTH = 860
const SVG_HEIGHT = 320
const PAD_LEFT = 12
const PAD_RIGHT = 88
const PAD_TOP = 14
const PRICE_BOTTOM = 232
const VOL_TOP = 246
const VOL_BOTTOM = 294
const X_AXIS_Y = 312

const PLOT_WIDTH = SVG_WIDTH - PAD_LEFT - PAD_RIGHT
const PRICE_HEIGHT = PRICE_BOTTOM - PAD_TOP
const VOL_HEIGHT = VOL_BOTTOM - VOL_TOP

const MA_STYLES = [
  { key: 'ma5' as const, label: 'MA5', color: 'var(--chart-primary)' },
  { key: 'ma10' as const, label: 'MA10', color: 'var(--chart-series-2)' },
  { key: 'ma20' as const, label: 'MA20', color: 'var(--chart-series-3)' },
  { key: 'ma30' as const, label: 'MA30', color: '#A78BFA' },
  { key: 'ma60' as const, label: 'MA60', color: 'var(--chart-series-4)' },
  { key: 'ma200' as const, label: 'MA200', color: '#EC4899' },
  { key: 'ma250' as const, label: 'MA250', color: '#10B981' }
]

type KlineOverlayMaKey = (typeof MA_STYLES)[number]['key']
type KlineLookbackWindow = '30d' | '60d' | '200d' | '250d' | 'all'
type KlineSubChartMode = 'vol' | 'macd' | 'rsi' | 'kdj'

const KLINE_LOOKBACK_OPTIONS: readonly { id: KlineLookbackWindow; count: number | null; labelKey: string }[] = [
  { id: '30d', count: 30, labelKey: 'v1:r7.kline.range30d' },
  { id: '60d', count: 60, labelKey: 'v1:r7.kline.range60d' },
  { id: '200d', count: 200, labelKey: 'v1:r7.kline.range200d' },
  { id: '250d', count: 250, labelKey: 'v1:r7.kline.range250d' },
  { id: 'all', count: null, labelKey: 'v1:r7.kline.rangeAll' }
]

const KLINE_SUBCHART_OPTIONS: readonly { id: KlineSubChartMode; labelKey: string }[] = [
  { id: 'vol', labelKey: 'v1:r7.kline.subVol' },
  { id: 'macd', labelKey: 'v1:r7.kline.subMacd' },
  { id: 'rsi', labelKey: 'v1:r7.kline.subRsi' },
  { id: 'kdj', labelKey: 'v1:r7.kline.subKdj' }
]

function formatOhlcPrice(locale: AppLocale, price: number | null | undefined): string {
  if (price === null || price === undefined || !Number.isFinite(price)) return '--'
  const abs = Math.abs(price)
  return formatNumber(locale, price, {
    minimumFractionDigits: abs >= 1 ? 2 : 2,
    maximumFractionDigits: abs >= 1000 ? 2 : abs >= 1 ? 3 : 5
  })
}

function formatCompactVolume(locale: AppLocale, volume: number | null | undefined): string {
  if (volume === null || volume === undefined || !Number.isFinite(volume) || volume < 0) {
    return '--'
  }
  if (volume >= 1_000_000_000) {
    return `${formatNumber(locale, volume / 1_000_000_000, { maximumFractionDigits: 2 })}B`
  }
  if (volume >= 1_000_000) {
    return `${formatNumber(locale, volume / 1_000_000, { maximumFractionDigits: 2 })}M`
  }
  if (volume >= 1_000) {
    return `${formatNumber(locale, volume / 1_000, { maximumFractionDigits: 1 })}K`
  }
  return formatNumber(locale, volume, { maximumFractionDigits: 0 })
}

function formatSignedPct(locale: AppLocale, pctValue: number | null | undefined): string {
  if (pctValue === null || pctValue === undefined || !Number.isFinite(pctValue)) return '--'
  const formatted = formatPercent(locale, Math.abs(pctValue) / 100, 2)
  if (pctValue > 0) return `+${formatted}`
  if (pctValue < 0) return `-${formatted}`
  return formatted
}

function formatDrawdownPct(locale: AppLocale, pctValue: number | null | undefined): string {
  if (pctValue === null || pctValue === undefined || !Number.isFinite(pctValue)) return '--'
  const absVal = Math.abs(pctValue)
  if (absVal === 0) return formatPercent(locale, 0, 2)
  return `-${formatPercent(locale, absVal / 100, 2)}`
}

function formatSignedDecimal(locale: AppLocale, val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '--'
  const formatted = formatNumber(locale, Math.abs(val), {
    minimumFractionDigits: 2,
    maximumFractionDigits: 3
  })
  if (val > 0) return `+${formatted}`
  if (val < 0) return `-${formatted}`
  return formatted
}

function maAlignmentTone(alignment: TechnicalMaAlignment): BadgeTone {
  switch (alignment) {
    case 'bullish_aligned':
      return 'ok'
    case 'bearish_aligned':
      return 'danger'
    case 'mixed':
      return 'warn'
    default:
      return 'neutral'
  }
}

function buyZoneTone(zone: TechnicalBuyZoneSignal): BadgeTone {
  switch (zone) {
    case 'oversold_pullback':
    case 'trend_pullback':
      return 'ok'
    case 'breakout_watch':
      return 'accent'
    case 'overextended_chase_risk':
      return 'warn'
    case 'downtrend_caution':
      return 'danger'
    default:
      return 'neutral'
  }
}

function chipStateTone(state: ChipDistributionState): BadgeTone {
  switch (state) {
    case 'low_concentration_accumulating':
      return 'ok'
    case 'breakout_profit_locked':
      return 'accent'
    case 'high_divergence_distribution':
      return 'warn'
    case 'overhead_trapped':
      return 'danger'
    default:
      return 'neutral'
  }
}

const CYQ_SVG_WIDTH = 860
const CYQ_SVG_HEIGHT = 96
const CYQ_PAD_LEFT = 14
const CYQ_PAD_RIGHT = 14
const CYQ_PAD_TOP = 14
const CYQ_PAD_BOTTOM = 22
const CYQ_PLOT_WIDTH = CYQ_SVG_WIDTH - CYQ_PAD_LEFT - CYQ_PAD_RIGHT
const CYQ_PLOT_HEIGHT = CYQ_SVG_HEIGHT - CYQ_PAD_TOP - CYQ_PAD_BOTTOM

function pickPrimarySignal(
  signals: readonly DecisionSignalRecord[] | undefined
): DecisionSignalRecord | null {
  if (!signals || signals.length === 0) return null
  const withLevels = signals.filter(
    (s) =>
      s.entryPriceScaled !== null ||
      s.targetPriceScaled !== null ||
      s.stopLossPriceScaled !== null
  )
  if (withLevels.length === 0) return null
  const active = withLevels.find((s) => s.status === 'active')
  return active ?? withLevels[0]
}

export interface DynamicKdjScale {
  minVal: number
  maxVal: number
  toY: (v: number) => number
}

/**
 * Computes a dynamic Y-axis scale for KDJ(9,3,3) that always includes [0, 100] (so 20/80 reference lines remain visible)
 * while expanding gracefully when extreme J values exceed 100 or drop below 0 (zero clipping!).
 */
export function computeDynamicKdjYScale(
  points: ReadonlyArray<{ kdjK?: number | null; kdjD?: number | null; kdjJ?: number | null }>,
  topY: number,
  height: number
): DynamicKdjScale {
  let rawMin = 0
  let rawMax = 100
  for (const pt of points) {
    for (const v of [pt.kdjK, pt.kdjD, pt.kdjJ]) {
      if (v !== null && v !== undefined && Number.isFinite(v)) {
        if (v < rawMin) rawMin = v
        if (v > rawMax) rawMax = v
      }
    }
  }
  const span = Math.max(100, rawMax - rawMin)
  const minVal = rawMin < 0 ? rawMin - span * 0.05 : -5
  const maxVal = rawMax > 100 ? rawMax + span * 0.05 : 105
  const denom = Math.max(1, maxVal - minVal)
  return {
    minVal,
    maxVal,
    toY: (v: number) => topY + ((maxVal - v) / denom) * height
  }
}

function buildLinePath(
  points: readonly TechnicalIndicatorSeriesPoint[],
  key: KlineOverlayMaKey | 'bollUpper' | 'bollMid' | 'bollLower' | 'macdDif' | 'macdDea' | 'rsi14' | 'kdjK' | 'kdjD' | 'kdjJ',
  indexToX: (idx: number) => number,
  valueToY: (val: number) => number
): string {
  let d = ''
  let drawing = false
  for (let i = 0; i < points.length; i++) {
    const val = points[i][key]
    if (val === null || val === undefined || !Number.isFinite(val)) {
      drawing = false
      continue
    }
    const x = indexToX(i).toFixed(1)
    const y = valueToY(val).toFixed(1)
    d += drawing ? ` L ${x} ${y}` : `M ${x} ${y}`
    drawing = true
  }
  return d
}

function buildBollBandPath(
  points: readonly TechnicalIndicatorSeriesPoint[],
  indexToX: (idx: number) => number,
  priceToY: (val: number) => number
): string {
  const upperPts: string[] = []
  const lowerPts: string[] = []
  for (let i = 0; i < points.length; i++) {
    const u = points[i].bollUpper
    const l = points[i].bollLower
    if (u === null || l === null || !Number.isFinite(u) || !Number.isFinite(l)) continue
    const x = indexToX(i).toFixed(1)
    upperPts.push(`${x},${priceToY(u).toFixed(1)}`)
    lowerPts.push(`${x},${priceToY(l).toFixed(1)}`)
  }
  if (upperPts.length < 2) return ''
  return `M ${upperPts.join(' L ')} L ${lowerPts.reverse().join(' L ')} Z`
}

interface AiReferenceLevel {
  kind: 'entry' | 'target' | 'stop'
  label: string
  priceScaled: number
  price: number
  currency: CurrencyCode | null
  color: string
  bg: string
}

interface SniperReferenceLevel {
  kind: 'ideal-buy' | 'secondary-buy' | 'stop-loss' | 'take-profit'
  label: string
  price: number
  color: string
  tone: BadgeTone
}

export function KlineOverlayChart({
  data,
  chipData,
  loading,
  syncing,
  tradeMarkers,
  signals,
  avgCostPrice = null,
  avgCostLabel,
  pnlPct = null,
  sniperLevels = null,
  defaultShowSniperLevels = true,
  privacyBlur,
  onSync
}: KlineOverlayChartProps) {
  const { t } = useTranslation('entryDialogs')
  const locale = useAppStore((s) => s.localeState.resolvedLocale)

  const [showMa, setShowMa] = useState(true)
  const [showMa5, setShowMa5] = useState<boolean>(() => {
    if (typeof window === 'undefined') return true
    try {
      const raw = window.localStorage.getItem('gildstep.kline.maPrefs.v1')
      if (!raw) return true
      const p = JSON.parse(raw) as Partial<{ showMa5: boolean }>
      return typeof p.showMa5 === 'boolean' ? p.showMa5 : true
    } catch {
      return true
    }
  })
  const [showMa20, setShowMa20] = useState<boolean>(() => {
    if (typeof window === 'undefined') return true
    try {
      const raw = window.localStorage.getItem('gildstep.kline.maPrefs.v1')
      if (!raw) return true
      const p = JSON.parse(raw) as Partial<{ showMa20: boolean }>
      return typeof p.showMa20 === 'boolean' ? p.showMa20 : true
    } catch {
      return true
    }
  })
  const persistOverlayMaPrefs = (next5: boolean, next20: boolean) => {
    if (typeof window === 'undefined') return
    try {
      window.localStorage.setItem(
        'gildstep.kline.maPrefs.v1',
        JSON.stringify({ showMa5: next5, showMa20: next20 })
      )
    } catch {
      // ignore storage errors
    }
  }
  const [extraMaMap, setExtraMaMap] = useState<Record<Exclude<KlineOverlayMaKey, 'ma5' | 'ma20'>, boolean>>({
    ma10: true,
    ma30: false,
    ma60: true,
    ma200: false,
    ma250: false
  })
  const [showBoll, setShowBoll] = useState(false)
  const [lookback, setLookback] = useState<KlineLookbackWindow>('all')
  const [panOffset, setPanOffset] = useState(0)
  const [subChartMode, setSubChartMode] = useState<KlineSubChartMode>('vol')
  const [showSignals, setShowSignals] = useState(true)
  const [showSniperLevels, setShowSniperLevels] = useState(defaultShowSniperLevels)
  const [showTrades, setShowTrades] = useState(true)
  const [cyqToggleOverride, setCyqToggleOverride] = useState<boolean | null>(null)
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null)

  const defaultShowCyq = Boolean(chipData && chipData.barCount >= 5)
  const showCyq = cyqToggleOverride ?? defaultShowCyq

  const rawSeries = data?.series ?? []
  const lookbackCount = useMemo(() => {
    const opt = KLINE_LOOKBACK_OPTIONS.find((o) => o.id === lookback)
    return opt?.count ?? null
  }, [lookback])

  const visibleSeries = useMemo(() => {
    if (rawSeries.length === 0) return rawSeries
    if (lookbackCount === null || rawSeries.length <= lookbackCount) return rawSeries
    const maxOffset = Math.max(0, rawSeries.length - lookbackCount)
    const safeOffset = Math.max(0, Math.min(maxOffset, panOffset))
    const end = rawSeries.length - safeOffset
    const start = Math.max(0, end - lookbackCount)
    return rawSeries.slice(start, end)
  }, [rawSeries, lookbackCount, panOffset])

  const barDateToIndex = useMemo(() => {
    const map = new Map<string, number>()
    for (let i = 0; i < visibleSeries.length; i++) {
      map.set(visibleSeries[i].barDate, i)
    }
    return map
  }, [visibleSeries])

  const matchedTradeMarkers = useMemo(() => {
    if (!tradeMarkers || tradeMarkers.length === 0 || visibleSeries.length === 0) return []
    const items: Array<{ marker: AssetReviewTradeMarker; barIndex: number }> = []
    for (const marker of tradeMarkers) {
      const idx = barDateToIndex.get(marker.eventDate)
      if (idx !== undefined) {
        items.push({ marker, barIndex: idx })
      }
    }
    return items.sort((a, b) => a.barIndex - b.barIndex)
  }, [tradeMarkers, visibleSeries.length, barDateToIndex])

  const primarySignal = useMemo(() => pickPrimarySignal(signals), [signals])

  const aiLevels = useMemo<AiReferenceLevel[]>(() => {
    if (!primarySignal) return []
    const currency = primarySignal.currency ?? data?.currency ?? null
    const list: AiReferenceLevel[] = []
    if (primarySignal.entryPriceScaled !== null && primarySignal.entryPriceScaled > 0) {
      list.push({
        kind: 'entry',
        label: t('dossier.aiEntry'),
        priceScaled: primarySignal.entryPriceScaled,
        price: primarySignal.entryPriceScaled / PRICE_SCALE,
        currency,
        color: 'var(--accent)',
        bg: 'var(--accent-soft)'
      })
    }
    if (primarySignal.targetPriceScaled !== null && primarySignal.targetPriceScaled > 0) {
      list.push({
        kind: 'target',
        label: t('dossier.aiTarget'),
        priceScaled: primarySignal.targetPriceScaled,
        price: primarySignal.targetPriceScaled / PRICE_SCALE,
        currency,
        color: 'var(--status-ok)',
        bg: 'var(--status-ok-soft)'
      })
    }
    if (primarySignal.stopLossPriceScaled !== null && primarySignal.stopLossPriceScaled > 0) {
      list.push({
        kind: 'stop',
        label: t('dossier.aiStop'),
        priceScaled: primarySignal.stopLossPriceScaled,
        price: primarySignal.stopLossPriceScaled / PRICE_SCALE,
        currency,
        color: 'var(--status-danger)',
        bg: 'var(--status-danger-soft)'
      })
    }
    return list
  }, [primarySignal, data?.currency, t])

  const activeIndex =
    hoveredIndex !== null && hoveredIndex >= 0 && hoveredIndex < visibleSeries.length
      ? hoveredIndex
      : visibleSeries.length > 0
        ? visibleSeries.length - 1
        : null
  const activePoint = activeIndex !== null ? visibleSeries[activeIndex] : null
  const prevPoint =
    activeIndex !== null && activeIndex > 0 ? visibleSeries[activeIndex - 1] : null
  const activeDayChangePct =
    activePoint && prevPoint && prevPoint.close > 0
      ? ((activePoint.close - prevPoint.close) / prevPoint.close) * 100
      : activePoint && activePoint.open > 0
        ? ((activePoint.close - activePoint.open) / activePoint.open) * 100
        : null

  const showAvgCostLine =
    !privacyBlur &&
    avgCostPrice !== null &&
    avgCostPrice !== undefined &&
    Number.isFinite(avgCostPrice) &&
    avgCostPrice > 0

  const sniperReferenceLevels = useMemo<SniperReferenceLevel[]>(() => {
    if (!sniperLevels) return []
    const list: SniperReferenceLevel[] = []
    if (
      typeof sniperLevels.idealBuy === 'number' &&
      Number.isFinite(sniperLevels.idealBuy) &&
      sniperLevels.idealBuy > 0
    ) {
      list.push({
        kind: 'ideal-buy',
        label: t('dossier.sniperIdealBuy', { defaultValue: 'Ideal Buy' }),
        price: sniperLevels.idealBuy,
        color: 'var(--pnl-up)',
        tone: 'pnl-up'
      })
    }
    if (
      typeof sniperLevels.secondaryBuy === 'number' &&
      Number.isFinite(sniperLevels.secondaryBuy) &&
      sniperLevels.secondaryBuy > 0
    ) {
      list.push({
        kind: 'secondary-buy',
        label: t('dossier.sniperSecondaryBuy', { defaultValue: 'Secondary Buy' }),
        price: sniperLevels.secondaryBuy,
        color: 'var(--accent)',
        tone: 'accent'
      })
    }
    if (
      typeof sniperLevels.takeProfit === 'number' &&
      Number.isFinite(sniperLevels.takeProfit) &&
      sniperLevels.takeProfit > 0
    ) {
      list.push({
        kind: 'take-profit',
        label: t('dossier.sniperTakeProfit', { defaultValue: 'Take Profit' }),
        price: sniperLevels.takeProfit,
        color: 'var(--status-warn)',
        tone: 'warn'
      })
    }
    if (
      typeof sniperLevels.stopLoss === 'number' &&
      Number.isFinite(sniperLevels.stopLoss) &&
      sniperLevels.stopLoss > 0
    ) {
      list.push({
        kind: 'stop-loss',
        label: t('dossier.sniperStopLoss', { defaultValue: 'Stop Loss' }),
        price: sniperLevels.stopLoss,
        color: 'var(--pnl-down)',
        tone: 'pnl-down'
      })
    }
    return list
  }, [sniperLevels, t])

  const hasSniperLevels = sniperReferenceLevels.length > 0
  const showSniperLines = !privacyBlur && showSniperLevels && hasSniperLevels

  const geometry = useMemo(() => {
    if (visibleSeries.length === 0) return null

    let rawMin = Infinity
    let rawMax = -Infinity
    let maxVol = 0

    const enabledMaKeys = showMa
      ? MA_STYLES.filter((s) => {
          if (s.key === 'ma5') return showMa5
          if (s.key === 'ma20') return showMa20
          return Boolean(extraMaMap[s.key])
        })
      : []

    for (const pt of visibleSeries) {
      if (Number.isFinite(pt.low) && pt.low < rawMin) rawMin = pt.low
      if (Number.isFinite(pt.high) && pt.high > rawMax) rawMax = pt.high
      for (const st of enabledMaKeys) {
        const mv = pt[st.key]
        if (mv !== null && mv !== undefined && Number.isFinite(mv)) {
          if (mv < rawMin) rawMin = mv
          if (mv > rawMax) rawMax = mv
        }
      }
      if (showBoll) {
        if (pt.bollLower !== null && Number.isFinite(pt.bollLower) && pt.bollLower < rawMin) {
          rawMin = pt.bollLower
        }
        if (pt.bollUpper !== null && Number.isFinite(pt.bollUpper) && pt.bollUpper > rawMax) {
          rawMax = pt.bollUpper
        }
      }
      if (pt.volume !== null && Number.isFinite(pt.volume) && pt.volume > maxVol) {
        maxVol = pt.volume
      }
    }

    if (!Number.isFinite(rawMin) || !Number.isFinite(rawMax)) return null

    // Include AI levels and holding average cost in scale when reasonably near visible OHLCV range.
    const lowerBound = rawMin * 0.55
    const upperBound = rawMax * 1.65
    if (showSignals && aiLevels.length > 0) {
      for (const lvl of aiLevels) {
        if (lvl.price >= lowerBound && lvl.price <= upperBound) {
          if (lvl.price < rawMin) rawMin = lvl.price
          if (lvl.price > rawMax) rawMax = lvl.price
        }
      }
    }
    if (showAvgCostLine && avgCostPrice !== null && avgCostPrice >= lowerBound && avgCostPrice <= upperBound) {
      if (avgCostPrice < rawMin) rawMin = avgCostPrice
      if (avgCostPrice > rawMax) rawMax = avgCostPrice
    }
    if (showSniperLines && sniperReferenceLevels.length > 0) {
      for (const lvl of sniperReferenceLevels) {
        if (lvl.price >= lowerBound && lvl.price <= upperBound) {
          if (lvl.price < rawMin) rawMin = lvl.price
          if (lvl.price > rawMax) rawMax = lvl.price
        }
      }
    }

    const span = rawMax - rawMin
    const pad = span > 0 ? span * 0.06 : Math.max(Math.abs(rawMax) * 0.05, 1)
    const minPrice = Math.max(0, rawMin - pad)
    const maxPrice = rawMax + pad
    const denom = Math.max(maxPrice - minPrice, 1e-6)

    const count = visibleSeries.length
    const step = PLOT_WIDTH / Math.max(count, 1)
    const candleWidth = Math.max(1.5, Math.min(10, step * 0.66))

    const indexToX = (idx: number) => PAD_LEFT + (idx + 0.5) * step
    const priceToY = (price: number) =>
      PAD_TOP + ((maxPrice - price) / denom) * PRICE_HEIGHT
    const clampedPriceToY = (price: number) =>
      Math.max(PAD_TOP + 8, Math.min(PRICE_BOTTOM - 8, priceToY(price)))

    const gridTicks = Array.from({ length: 5 }, (_, i) => {
      const ratio = i / 4
      const price = maxPrice - ratio * (maxPrice - minPrice)
      const y = PAD_TOP + ratio * PRICE_HEIGHT
      return { price, y }
    })

    const xTickCount = Math.min(6, count)
    const xTicks: Array<{ idx: number; x: number; label: string }> = []
    if (xTickCount === 1) {
      xTicks.push({
        idx: 0,
        x: indexToX(0),
        label: formatDate(locale, visibleSeries[0].barDate, { month: 'short', day: 'numeric' })
      })
    } else {
      const used = new Set<number>()
      for (let i = 0; i < xTickCount; i++) {
        const idx = Math.round((i / (xTickCount - 1)) * (count - 1))
        if (used.has(idx)) continue
        used.add(idx)
        xTicks.push({
          idx,
          x: indexToX(idx),
          label: formatDate(locale, visibleSeries[idx].barDate, { month: 'short', day: 'numeric' })
        })
      }
    }

    const maPaths = enabledMaKeys
      .map((style) => ({
        ...style,
        d: buildLinePath(visibleSeries, style.key, indexToX, priceToY)
      }))
      .filter((p) => p.d.length > 0)

    const bollPaths = showBoll
      ? {
          band: buildBollBandPath(visibleSeries, indexToX, priceToY),
          upper: buildLinePath(visibleSeries, 'bollUpper', indexToX, priceToY),
          mid: buildLinePath(visibleSeries, 'bollMid', indexToX, priceToY),
          lower: buildLinePath(visibleSeries, 'bollLower', indexToX, priceToY)
        }
      : null

    let macdAbsMax = 0
    for (const pt of visibleSeries) {
      for (const v of [pt.macdDif, pt.macdDea, pt.macdHist]) {
        if (v !== null && Number.isFinite(v)) {
          macdAbsMax = Math.max(macdAbsMax, Math.abs(v))
        }
      }
    }
    const safeMacdMax = macdAbsMax > 0 ? macdAbsMax * 1.12 : 1
    const macdToY = (v: number) =>
      VOL_TOP + ((safeMacdMax - v) / (safeMacdMax * 2)) * VOL_HEIGHT
    const pctOscToY = (v: number) =>
      VOL_TOP + ((100 - Math.max(0, Math.min(100, v))) / 100) * VOL_HEIGHT
    const kdjScale = computeDynamicKdjYScale(visibleSeries, VOL_TOP, VOL_HEIGHT)

    const subPaths = {
      macdZeroY: macdToY(0),
      macdToY,
      macdDif: buildLinePath(visibleSeries, 'macdDif', indexToX, macdToY),
      macdDea: buildLinePath(visibleSeries, 'macdDea', indexToX, macdToY),
      rsi14: buildLinePath(visibleSeries, 'rsi14', indexToX, pctOscToY),
      kdjK: buildLinePath(visibleSeries, 'kdjK', indexToX, kdjScale.toY),
      kdjD: buildLinePath(visibleSeries, 'kdjD', indexToX, kdjScale.toY),
      kdjJ: buildLinePath(visibleSeries, 'kdjJ', indexToX, kdjScale.toY),
      pctOscToY,
      kdjToY: kdjScale.toY
    }

    const avgCostY =
      showAvgCostLine && avgCostPrice !== null ? clampedPriceToY(avgCostPrice) : null

    // De-overlap clamped AI horizontal labels vertically when extreme targets clamp to edges.
    const plottedAiLevels = showSignals
      ? aiLevels.map((lvl, idx) => {
          const baseY = clampedPriceToY(lvl.price)
          return { ...lvl, y: baseY, rawIdx: idx }
        })
      : []
    plottedAiLevels.sort((a, b) => a.y - b.y)
    for (let i = 1; i < plottedAiLevels.length; i++) {
      const prev = plottedAiLevels[i - 1]
      const curr = plottedAiLevels[i]
      if (curr.y - prev.y < 16) {
        curr.y = Math.min(PRICE_BOTTOM - 6, prev.y + 16)
      }
    }
    if (avgCostY !== null) {
      for (const lvl of plottedAiLevels) {
        if (Math.abs(lvl.y - avgCostY) < 16) {
          lvl.y =
            lvl.y >= avgCostY
              ? Math.min(PRICE_BOTTOM - 6, avgCostY + 17)
              : Math.max(PAD_TOP + 8, avgCostY - 17)
        }
      }
    }

    const plottedSniperLevels = showSniperLines
      ? sniperReferenceLevels.map((lvl, idx) => ({
          ...lvl,
          y: clampedPriceToY(lvl.price),
          rawIdx: idx
        }))
      : []
    plottedSniperLevels.sort((a, b) => a.y - b.y)
    for (let i = 1; i < plottedSniperLevels.length; i++) {
      const prev = plottedSniperLevels[i - 1]
      const curr = plottedSniperLevels[i]
      if (curr.y - prev.y < 16) {
        curr.y = Math.min(PRICE_BOTTOM - 6, prev.y + 16)
      }
    }
    if (avgCostY !== null) {
      for (const lvl of plottedSniperLevels) {
        if (Math.abs(lvl.y - avgCostY) < 16) {
          lvl.y =
            lvl.y >= avgCostY
              ? Math.min(PRICE_BOTTOM - 6, avgCostY + 17)
              : Math.max(PAD_TOP + 8, avgCostY - 17)
        }
      }
    }

    return {
      step,
      candleWidth,
      maxVol,
      indexToX,
      priceToY,
      gridTicks,
      xTicks,
      maPaths,
      bollPaths,
      subPaths,
      plottedAiLevels,
      plottedSniperLevels,
      avgCostY
    }
  }, [
    visibleSeries,
    showMa,
    showMa5,
    showMa20,
    extraMaMap,
    showBoll,
    showSignals,
    aiLevels,
    showAvgCostLine,
    avgCostPrice,
    showSniperLines,
    sniperReferenceLevels,
    locale
  ])

  const maAlignmentLabel = (alignment: TechnicalMaAlignment): string => {
    switch (alignment) {
      case 'bullish_aligned':
        return t('dossier.maBullish')
      case 'bearish_aligned':
        return t('dossier.maBearish')
      case 'mixed':
        return t('dossier.maMixed')
      default:
        return t('dossier.maInsufficient')
    }
  }

  const buyZoneLabel = (zone: TechnicalBuyZoneSignal): string => {
    switch (zone) {
      case 'oversold_pullback':
        return t('dossier.zoneOversold')
      case 'trend_pullback':
        return t('dossier.zoneTrendPullback')
      case 'breakout_watch':
        return t('dossier.zoneBreakout')
      case 'overextended_chase_risk':
        return t('dossier.zoneOverextended')
      case 'downtrend_caution':
        return t('dossier.zoneDowntrend')
      default:
        return t('dossier.zoneNeutral')
    }
  }

  const chipStateLabel = (state: ChipDistributionState): string => {
    switch (state) {
      case 'low_concentration_accumulating':
        return t('dossier.cyqStateAccum')
      case 'breakout_profit_locked':
        return t('dossier.cyqStateLocked')
      case 'high_divergence_distribution':
        return t('dossier.cyqStateDistrib')
      case 'overhead_trapped':
        return t('dossier.cyqStateTrapped')
      default:
        return t('dossier.cyqStateInsufficient')
    }
  }

  const cyqGeometry = useMemo(() => {
    if (!chipData || chipData.bins.length === 0) return null
    const sortedBins = [...chipData.bins].sort((a, b) => a.price - b.price)
    const minPrice = sortedBins[0].price
    const maxPrice = sortedBins[sortedBins.length - 1].price
    const priceSpan = Math.max(maxPrice - minPrice, 1e-6)
    let maxChipPct = 0
    for (const bin of sortedBins) {
      if (Number.isFinite(bin.chipPct) && bin.chipPct > maxChipPct) {
        maxChipPct = bin.chipPct
      }
    }
    const safeMaxPct = maxChipPct > 0 ? maxChipPct : 1
    const count = sortedBins.length
    const slotW = CYQ_PLOT_WIDTH / Math.max(count, 1)
    const barW = Math.max(1.5, Math.min(18, slotW * 0.78))
    const priceToX = (price: number) =>
      CYQ_PAD_LEFT + Math.max(0, Math.min(1, (price - minPrice) / priceSpan)) * CYQ_PLOT_WIDTH
    const bars = sortedBins.map((bin, idx) => {
      const cx =
        count === 1
          ? CYQ_PAD_LEFT + CYQ_PLOT_WIDTH / 2
          : CYQ_PAD_LEFT + (idx + 0.5) * slotW
      const height = Math.max(2, (Math.max(0, bin.chipPct) / safeMaxPct) * CYQ_PLOT_HEIGHT)
      return {
        bin,
        x: cx - barW / 2,
        y: CYQ_PAD_TOP + (CYQ_PLOT_HEIGHT - height),
        width: barW,
        height
      }
    })
    return {
      minPrice,
      maxPrice,
      bars,
      avgCostX:
        chipData.avgCostPrice !== null && Number.isFinite(chipData.avgCostPrice)
          ? priceToX(chipData.avgCostPrice)
          : null,
      currentPriceX:
        chipData.currentPrice !== null && Number.isFinite(chipData.currentPrice)
          ? priceToX(chipData.currentPrice)
          : null
    }
  }, [chipData])

  const adjLabel = (data?.adjMode ?? 'qfq').toUpperCase()
  const snapshot = data?.snapshot ?? null

  const formatLevelPrice = (lvl: AiReferenceLevel): string =>
    lvl.currency
      ? formatPrice(locale, lvl.priceScaled, lvl.currency, 2)
      : formatOhlcPrice(locale, lvl.price)

  const resolvedAvgCostLabel =
    avgCostLabel ?? t('dossier.klineAvgCostLabel', { defaultValue: 'Avg Cost' })
  const avgCostFormatted = showAvgCostLine ? formatOhlcPrice(locale, avgCostPrice) : ''
  const avgCostPnlFormatted =
    showAvgCostLine && pnlPct !== null && pnlPct !== undefined && Number.isFinite(pnlPct)
      ? formatSignedPct(locale, pnlPct)
      : null
  const avgCostLineText = showAvgCostLine
    ? `${resolvedAvgCostLabel} ${avgCostFormatted}${avgCostPnlFormatted ? ` (${avgCostPnlFormatted})` : ''}`
    : ''
  const avgCostBadgeWidth = Math.min(248, Math.max(96, avgCostLineText.length * 6.4 + 16))

  const recentMatchedTrades = useMemo(() => {
    if (matchedTradeMarkers.length === 0) return []
    if (activePoint) {
      const sameDay = matchedTradeMarkers.filter(
        (m) => m.marker.eventDate === activePoint.barDate
      )
      if (sameDay.length > 0) return sameDay
    }
    return matchedTradeMarkers.slice(-4).reverse()
  }, [matchedTradeMarkers, activePoint])

  return (
    <div className="flex flex-col gap-4" data-testid="kline-overlay-chart">
      <section className="fv-panel overflow-hidden !p-0">
        {/* Matte Hairline Header + Toggle Pills + Sync CTA */}
        <div
          className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5"
          style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-chrome)' }}
        >
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <CandlestickChart size={14.5} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
            <span
              className="text-[12.5px] font-semibold tabular-nums"
              style={{ color: 'var(--ink-primary)' }}
            >
              {t('dossier.klineHeader', { bars: visibleSeries.length, adj: adjLabel })}
            </span>
            {data?.source ? (
              <Badge tone="neutral">{t('dossier.quoteSource', { source: data.source })}</Badge>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              aria-pressed={showMa}
              data-kline-toggle="ma"
              onClick={() => setShowMa((v) => !v)}
              className="inline-flex h-7 items-center gap-1 rounded-[5px] border px-2 text-[11.5px] font-medium transition-colors"
              style={{
                backgroundColor: showMa ? 'var(--accent-soft)' : 'var(--bg-surface)',
                borderColor: showMa ? 'var(--accent-border)' : 'var(--border-hairline)',
                color: showMa ? 'var(--accent)' : 'var(--ink-secondary)'
              }}
            >
              <Layers size={12} strokeWidth={1.8} />
              <span>{t('dossier.toggleMa')}</span>
            </button>

            <button
              type="button"
              aria-pressed={showMa && showMa5}
              data-testid="kline-toggle-ma5"
              onClick={() => {
                const next5 = !showMa5
                setShowMa5(next5)
                if (next5 && !showMa) setShowMa(true)
                persistOverlayMaPrefs(next5, showMa20)
              }}
              className="inline-flex h-7 items-center gap-1 rounded-[5px] border px-2 font-mono text-[11px] font-medium transition-colors"
              style={{
                backgroundColor: showMa && showMa5 ? 'var(--accent-soft)' : 'var(--bg-surface)',
                borderColor: showMa && showMa5 ? 'var(--accent-border)' : 'var(--border-hairline)',
                color: showMa && showMa5 ? 'var(--chart-primary)' : 'var(--ink-muted)'
              }}
            >
              <span>MA5</span>
            </button>

            <button
              type="button"
              aria-pressed={showMa && showMa20}
              data-testid="kline-toggle-ma20"
              onClick={() => {
                const next20 = !showMa20
                setShowMa20(next20)
                if (next20 && !showMa) setShowMa(true)
                persistOverlayMaPrefs(showMa5, next20)
              }}
              className="inline-flex h-7 items-center gap-1 rounded-[5px] border px-2 font-mono text-[11px] font-medium transition-colors"
              style={{
                backgroundColor: showMa && showMa20 ? 'var(--accent-soft)' : 'var(--bg-surface)',
                borderColor: showMa && showMa20 ? 'var(--accent-border)' : 'var(--border-hairline)',
                color: showMa && showMa20 ? 'var(--chart-series-3)' : 'var(--ink-muted)'
              }}
            >
              <span>MA20</span>
            </button>

            {(['ma10', 'ma30', 'ma60', 'ma200', 'ma250'] as const).map((mk) => {
              const style = MA_STYLES.find((m) => m.key === mk)!
              const isOn = showMa && Boolean(extraMaMap[mk])
              return (
                <button
                  key={mk}
                  type="button"
                  aria-pressed={isOn}
                  data-testid={`kline-toggle-${mk}`}
                  onClick={() => {
                    const nextVal = !extraMaMap[mk]
                    setExtraMaMap((prev) => ({ ...prev, [mk]: nextVal }))
                    if (nextVal && !showMa) setShowMa(true)
                  }}
                  className="inline-flex h-7 items-center gap-1 rounded-[5px] border px-1.5 font-mono text-[10.5px] font-medium transition-colors"
                  style={{
                    backgroundColor: isOn ? 'var(--accent-soft)' : 'var(--bg-surface)',
                    borderColor: isOn ? 'var(--accent-border)' : 'var(--border-hairline)',
                    color: isOn ? style.color : 'var(--ink-muted)'
                  }}
                >
                  <span>{style.label}</span>
                </button>
              )
            })}

            <button
              type="button"
              aria-pressed={showBoll}
              data-testid="kline-toggle-boll"
              onClick={() => setShowBoll((v) => !v)}
              className="inline-flex h-7 items-center gap-1 rounded-[5px] border px-2 font-mono text-[11px] font-medium transition-colors"
              style={{
                backgroundColor: showBoll ? 'var(--accent-soft)' : 'var(--bg-surface)',
                borderColor: showBoll ? 'var(--accent-border)' : 'var(--border-hairline)',
                color: showBoll ? 'var(--accent)' : 'var(--ink-muted)'
              }}
            >
              <span>{t('v1:r7.kline.boll')}</span>
            </button>

            <button
              type="button"
              aria-pressed={showSignals}
              data-kline-toggle="signals"
              onClick={() => setShowSignals((v) => !v)}
              className="inline-flex h-7 items-center gap-1 rounded-[5px] border px-2 text-[11.5px] font-medium transition-colors"
              style={{
                backgroundColor: showSignals ? 'var(--accent-soft)' : 'var(--bg-surface)',
                borderColor: showSignals ? 'var(--accent-border)' : 'var(--border-hairline)',
                color: showSignals ? 'var(--accent)' : 'var(--ink-secondary)'
              }}
            >
              <Target size={12} strokeWidth={1.8} />
              <span>{t('dossier.toggleSignals')}</span>
            </button>

            {hasSniperLevels ? (
              <button
                type="button"
                aria-pressed={showSniperLines}
                disabled={privacyBlur}
                data-kline-toggle="sniper"
                data-testid="kline-sniper-levels-toggle"
                onClick={() => setShowSniperLevels((v) => !v)}
                className="inline-flex h-7 items-center gap-1 rounded-[5px] border px-2 text-[11.5px] font-medium transition-colors disabled:opacity-50"
                style={{
                  backgroundColor: showSniperLines ? 'var(--accent-soft)' : 'var(--bg-surface)',
                  borderColor: showSniperLines ? 'var(--accent-border)' : 'var(--border-hairline)',
                  color: showSniperLines ? 'var(--accent)' : 'var(--ink-secondary)'
                }}
              >
                <Crosshair size={12} strokeWidth={1.8} />
                <span>
                  {t('dossier.toggleSniperLevels', { defaultValue: 'AI Sniper Levels' })}
                </span>
              </button>
            ) : null}

            <button
              type="button"
              aria-pressed={showTrades}
              data-kline-toggle="trades"
              onClick={() => setShowTrades((v) => !v)}
              className="inline-flex h-7 items-center gap-1 rounded-[5px] border px-2 text-[11.5px] font-medium transition-colors"
              style={{
                backgroundColor: showTrades ? 'var(--accent-soft)' : 'var(--bg-surface)',
                borderColor: showTrades ? 'var(--accent-border)' : 'var(--border-hairline)',
                color: showTrades ? 'var(--accent)' : 'var(--ink-secondary)'
              }}
            >
              <Activity size={12} strokeWidth={1.8} />
              <span>{t('dossier.toggleTrades')}</span>
            </button>

            <button
              type="button"
              aria-pressed={showCyq}
              data-kline-toggle="cyq"
              data-testid="toggle-cyq-btn"
              onClick={() => setCyqToggleOverride(!showCyq)}
              className="inline-flex h-7 items-center gap-1 rounded-[5px] border px-2 text-[11.5px] font-medium transition-colors"
              style={{
                backgroundColor: showCyq ? 'var(--accent-soft)' : 'var(--bg-surface)',
                borderColor: showCyq ? 'var(--accent-border)' : 'var(--border-hairline)',
                color: showCyq ? 'var(--accent)' : 'var(--ink-secondary)'
              }}
            >
              <BarChart3 size={12} strokeWidth={1.8} />
              <span>{t('dossier.toggleCyq')}</span>
            </button>

            <button
              type="button"
              disabled={syncing}
              data-testid="kline-sync-btn"
              onClick={onSync}
              className="fv-btn fv-btn-primary !h-7 !px-2.5 !text-[11.5px]"
            >
              <RefreshCw
                size={12.5}
                strokeWidth={1.85}
                className={syncing ? 'fv-spin' : ''}
              />
              <span>{syncing ? t('dossier.syncingKline') : t('dossier.syncKline')}</span>
            </button>
          </div>
        </div>

        {/* Lookback Range (30D|60D|200D|250D|ALL), Pan Controls & Sub-Chart Switcher (VOL|MACD|RSI|KDJ) */}
        <div
          className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-1.5"
          style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-surface)' }}
        >
          <div className="flex flex-wrap items-center gap-1.5">
            <div className="fv-segmented" role="group">
              {KLINE_LOOKBACK_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  data-testid={`kline-range-${opt.id}`}
                  data-active={lookback === opt.id ? 'true' : undefined}
                  aria-pressed={lookback === opt.id}
                  onClick={() => {
                    setLookback(opt.id)
                    setPanOffset(0)
                  }}
                  className="fv-segmented-btn !h-6 !px-2 !text-[11px]"
                >
                  {t(opt.labelKey)}
                </button>
              ))}
            </div>
            {rawSeries.length > 60 ? (
              <div className="inline-flex items-center gap-1">
                <button
                  type="button"
                  data-testid="kline-pan-left"
                  title={t('v1:r7.kline.panLeft')}
                  disabled={lookbackCount === null || rawSeries.length <= lookbackCount}
                  onClick={() => {
                    if (lookbackCount === null) return
                    setPanOffset((prev) =>
                      Math.min(
                        Math.max(0, rawSeries.length - lookbackCount),
                        prev + Math.max(5, Math.floor(lookbackCount / 4))
                      )
                    )
                  }}
                  className="fv-btn !h-6 !px-2 !text-[10.5px]"
                >
                  &lt;
                </button>
                <button
                  type="button"
                  data-testid="kline-pan-right"
                  title={t('v1:r7.kline.panRight')}
                  disabled={lookbackCount === null || panOffset === 0}
                  onClick={() => {
                    if (lookbackCount === null) return
                    setPanOffset((prev) =>
                      Math.max(0, prev - Math.max(5, Math.floor(lookbackCount / 4)))
                    )
                  }}
                  className="fv-btn !h-6 !px-2 !text-[10.5px]"
                >
                  &gt;
                </button>
              </div>
            ) : null}
          </div>

          <div className="fv-segmented" role="group">
            {KLINE_SUBCHART_OPTIONS.map((sub) => (
              <button
                key={sub.id}
                type="button"
                data-testid={`kline-subchart-${sub.id}`}
                data-active={subChartMode === sub.id ? 'true' : undefined}
                aria-pressed={subChartMode === sub.id}
                onClick={() => setSubChartMode(sub.id)}
                className="fv-segmented-btn !h-6 !px-2 !text-[11px]"
              >
                {t(sub.labelKey)}
              </button>
            ))}
          </div>
        </div>

        {/* Chart Body or Empty State */}
        {loading && visibleSeries.length === 0 ? (
          <div
            className="flex h-[260px] items-center justify-center px-4 text-[12.5px]"
            style={{ color: 'var(--ink-muted)' }}
          >
            {t('review.loading')}
          </div>
        ) : visibleSeries.length === 0 || !geometry ? (
          <div
            data-testid="kline-empty-state"
            className="flex flex-col items-center justify-center gap-3 px-6 py-12 text-center"
          >
            <CandlestickChart
              size={22}
              strokeWidth={1.65}
              style={{ color: 'var(--ink-muted)' }}
            />
            <p
              className="m-0 max-w-[520px] text-[12.5px] leading-relaxed"
              style={{ color: 'var(--ink-secondary)' }}
            >
              {t('dossier.klineEmpty')}
            </p>
            <button
              type="button"
              disabled={syncing}
              onClick={onSync}
              className="fv-btn fv-btn-primary !h-8 !text-[12px]"
            >
              <RefreshCw
                size={13}
                strokeWidth={1.85}
                className={syncing ? 'fv-spin' : ''}
              />
              <span>{syncing ? t('dossier.syncingKline') : t('dossier.syncKline')}</span>
            </button>
          </div>
        ) : (
          <div>
            {/* Compact Tabular Hairline Hover Readout Bar */}
            {activePoint ? (
              <div
                data-testid="kline-readout-bar"
                className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b px-4 py-1.5 font-mono text-[11px] tabular-nums"
                style={{
                  borderColor: 'var(--border-hairline)',
                  backgroundColor: 'var(--bg-subtle)',
                  color: 'var(--ink-secondary)'
                }}
              >
                <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 whitespace-nowrap">
                  <span className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                    {formatDate(locale, activePoint.barDate)}
                  </span>
                  <span>
                    O{' '}
                    <strong style={{ color: 'var(--ink-primary)' }}>
                      {formatOhlcPrice(locale, activePoint.open)}
                    </strong>
                  </span>
                  <span>
                    H{' '}
                    <strong style={{ color: 'var(--ink-primary)' }}>
                      {formatOhlcPrice(locale, activePoint.high)}
                    </strong>
                  </span>
                  <span>
                    L{' '}
                    <strong style={{ color: 'var(--ink-primary)' }}>
                      {formatOhlcPrice(locale, activePoint.low)}
                    </strong>
                  </span>
                  <span>
                    C{' '}
                    <strong
                      style={{
                        color:
                          activePoint.close >= activePoint.open
                            ? 'var(--pnl-up)'
                            : 'var(--pnl-down)'
                      }}
                    >
                      {formatOhlcPrice(locale, activePoint.close)}
                    </strong>
                  </span>
                  {activeDayChangePct !== null ? (
                    <span
                      className="font-semibold"
                      style={{
                        color:
                          activeDayChangePct > 0
                            ? 'var(--pnl-up)'
                            : activeDayChangePct < 0
                              ? 'var(--pnl-down)'
                              : 'var(--ink-muted)'
                      }}
                    >
                      {formatSignedPct(locale, activeDayChangePct)}
                    </span>
                  ) : null}
                  <span>
                    V{' '}
                    <strong style={{ color: 'var(--ink-primary)' }}>
                      {formatCompactVolume(locale, activePoint.volume)}
                    </strong>
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 whitespace-nowrap">
                  {showMa
                    ? MA_STYLES.filter((ma) =>
                        ma.key === 'ma5'
                          ? showMa5
                          : ma.key === 'ma20'
                            ? showMa20
                            : Boolean(extraMaMap[ma.key])
                      ).map((ma) => (
                        <span key={ma.key} style={{ color: ma.color }}>
                          {ma.label} {formatOhlcPrice(locale, activePoint[ma.key])}
                        </span>
                      ))
                    : null}
                  {showBoll && activePoint.bollMid !== null ? (
                    <span data-testid="kline-boll-readout" style={{ color: 'var(--accent)' }}>
                      BOLL {formatOhlcPrice(locale, activePoint.bollUpper)} /{' '}
                      {formatOhlcPrice(locale, activePoint.bollMid)} /{' '}
                      {formatOhlcPrice(locale, activePoint.bollLower)}
                    </span>
                  ) : null}
                  {subChartMode === 'macd' ? (
                    <span data-testid="kline-macd-readout" style={{ color: 'var(--ink-secondary)' }}>
                      DIF {formatSignedDecimal(locale, activePoint.macdDif)} · DEA{' '}
                      {formatSignedDecimal(locale, activePoint.macdDea)} · HIST{' '}
                      {formatSignedDecimal(locale, activePoint.macdHist)}
                    </span>
                  ) : subChartMode === 'rsi' ? (
                    <span data-testid="kline-rsi-readout" style={{ color: 'var(--accent)' }}>
                      RSI(14) {activePoint.rsi14 !== null ? activePoint.rsi14.toFixed(1) : '--'}
                    </span>
                  ) : subChartMode === 'kdj' ? (
                    <span data-testid="kline-kdj-readout" style={{ color: 'var(--ink-secondary)' }}>
                      K {activePoint.kdjK !== null && activePoint.kdjK !== undefined ? activePoint.kdjK.toFixed(1) : '--'} · D{' '}
                      {activePoint.kdjD !== null && activePoint.kdjD !== undefined ? activePoint.kdjD.toFixed(1) : '--'} · J{' '}
                      {activePoint.kdjJ !== null && activePoint.kdjJ !== undefined ? activePoint.kdjJ.toFixed(1) : '--'}
                    </span>
                  ) : null}
                </div>
              </div>
            ) : null}

            {/* Responsive SVG Candlestick + Volume + Overlay Chart */}
            <div className="px-2 pt-2 pb-1" style={{ backgroundColor: 'var(--bg-surface)' }}>
              <svg
                viewBox={`0 0 ${SVG_WIDTH} ${SVG_HEIGHT}`}
                className="block h-auto w-full select-none"
                role="img"
                data-testid="kline-svg-chart"
                aria-label={t('dossier.klineHeader', {
                  bars: visibleSeries.length,
                  adj: adjLabel
                })}
                onMouseLeave={() => setHoveredIndex(null)}
              >
                {/* Horizontal Price Grid Lines & Right-Aligned Tabular Price Axis */}
                {geometry.gridTicks.map((tick, idx) => (
                  <g key={`grid-${idx}`}>
                    <line
                      x1={PAD_LEFT}
                      x2={SVG_WIDTH - PAD_RIGHT}
                      y1={tick.y}
                      y2={tick.y}
                      stroke="var(--border-hairline)"
                      strokeWidth={1}
                    />
                    <text
                      x={SVG_WIDTH - 6}
                      y={tick.y + 3.5}
                      textAnchor="end"
                      fill="var(--ink-muted)"
                      fontSize={10.5}
                      fontFamily="var(--font-mono)"
                    >
                      {formatOhlcPrice(locale, tick.price)}
                    </text>
                  </g>
                ))}

                {/* Volume Strip Hairline Divider */}
                <line
                  x1={PAD_LEFT}
                  x2={SVG_WIDTH - PAD_RIGHT}
                  y1={VOL_TOP - 5}
                  y2={VOL_TOP - 5}
                  stroke="var(--border-hairline)"
                  strokeWidth={1}
                />

                {/* Crosshair Line for Hovered Bar */}
                {activeIndex !== null && hoveredIndex !== null ? (
                  <line
                    x1={geometry.indexToX(activeIndex)}
                    x2={geometry.indexToX(activeIndex)}
                    y1={PAD_TOP}
                    y2={VOL_BOTTOM}
                    stroke="var(--border-strong)"
                    strokeWidth={1}
                    strokeDasharray="2 2"
                  />
                ) : null}

                {/* Sub-Chart Pane: VOL | MACD | RSI | KDJ */}
                {subChartMode === 'vol' ? (
                  <g data-kline-volume="true">
                    {geometry.maxVol > 0
                      ? visibleSeries.map((pt, idx) => {
                          if (pt.volume === null || pt.volume <= 0) return null
                          const cx = geometry.indexToX(idx)
                          const barH = Math.max(1, (pt.volume / geometry.maxVol) * VOL_HEIGHT)
                          const isUp = pt.close >= pt.open
                          return (
                            <rect
                              key={`vol-${pt.barDate}`}
                              x={cx - geometry.candleWidth / 2}
                              y={VOL_BOTTOM - barH}
                              width={geometry.candleWidth}
                              height={barH}
                              fill={isUp ? 'var(--pnl-up)' : 'var(--pnl-down)'}
                              fillOpacity={0.34}
                            />
                          )
                        })
                      : null}
                  </g>
                ) : subChartMode === 'macd' ? (
                  <g data-testid="kline-subchart-svg-macd">
                    <line
                      x1={PAD_LEFT}
                      x2={SVG_WIDTH - PAD_RIGHT}
                      y1={geometry.subPaths.macdZeroY}
                      y2={geometry.subPaths.macdZeroY}
                      stroke="var(--border-hairline)"
                      strokeDasharray="2 2"
                    />
                    {visibleSeries.map((pt, idx) => {
                      if (pt.macdHist === null || !Number.isFinite(pt.macdHist)) return null
                      const cx = geometry.indexToX(idx)
                      const yVal = geometry.subPaths.macdToY(pt.macdHist)
                      const y0 = geometry.subPaths.macdZeroY
                      return (
                        <rect
                          key={`macd-h-${pt.barDate}`}
                          x={cx - geometry.candleWidth / 2}
                          y={Math.min(yVal, y0)}
                          width={geometry.candleWidth}
                          height={Math.max(1, Math.abs(yVal - y0))}
                          fill={pt.macdHist >= 0 ? 'var(--pnl-up)' : 'var(--pnl-down)'}
                          fillOpacity={0.5}
                        />
                      )
                    })}
                    {geometry.subPaths.macdDif ? (
                      <path d={geometry.subPaths.macdDif} fill="none" stroke="#D6B872" strokeWidth={1.25} />
                    ) : null}
                    {geometry.subPaths.macdDea ? (
                      <path d={geometry.subPaths.macdDea} fill="none" stroke="#60A5FA" strokeWidth={1.25} />
                    ) : null}
                  </g>
                ) : subChartMode === 'rsi' ? (
                  <g data-testid="kline-subchart-svg-rsi">
                    {[70, 30].map((lvl) => (
                      <line
                        key={`rsi-ref-${lvl}`}
                        x1={PAD_LEFT}
                        x2={SVG_WIDTH - PAD_RIGHT}
                        y1={geometry.subPaths.pctOscToY(lvl)}
                        y2={geometry.subPaths.pctOscToY(lvl)}
                        stroke="var(--border-hairline)"
                        strokeDasharray="3 3"
                      />
                    ))}
                    {geometry.subPaths.rsi14 ? (
                      <path d={geometry.subPaths.rsi14} fill="none" stroke="var(--accent)" strokeWidth={1.4} />
                    ) : null}
                  </g>
                ) : (
                  <g data-testid="kline-subchart-svg-kdj">
                    {[80, 20].map((lvl) => (
                      <line
                        key={`kdj-ref-${lvl}`}
                        x1={PAD_LEFT}
                        x2={SVG_WIDTH - PAD_RIGHT}
                        y1={geometry.subPaths.kdjToY(lvl)}
                        y2={geometry.subPaths.kdjToY(lvl)}
                        stroke="var(--border-hairline)"
                        strokeDasharray="3 3"
                      />
                    ))}
                    {geometry.subPaths.kdjK ? (
                      <path d={geometry.subPaths.kdjK} fill="none" stroke="#D6B872" strokeWidth={1.25} />
                    ) : null}
                    {geometry.subPaths.kdjD ? (
                      <path d={geometry.subPaths.kdjD} fill="none" stroke="#60A5FA" strokeWidth={1.25} />
                    ) : null}
                    {geometry.subPaths.kdjJ ? (
                      <path d={geometry.subPaths.kdjJ} fill="none" stroke="#A78BFA" strokeWidth={1.25} />
                    ) : null}
                  </g>
                )}

                {/* Bollinger Bands Translucent Channel (BOLL 20,2) */}
                {geometry.bollPaths ? (
                  <g data-testid="kline-boll-group">
                    {geometry.bollPaths.band ? (
                      <path d={geometry.bollPaths.band} fill="var(--accent)" fillOpacity={0.08} stroke="none" />
                    ) : null}
                    {geometry.bollPaths.upper ? (
                      <path d={geometry.bollPaths.upper} fill="none" stroke="var(--accent)" strokeOpacity={0.65} strokeWidth={1} strokeDasharray="3 2" />
                    ) : null}
                    {geometry.bollPaths.mid ? (
                      <path d={geometry.bollPaths.mid} fill="none" stroke="var(--accent)" strokeWidth={1.1} />
                    ) : null}
                    {geometry.bollPaths.lower ? (
                      <path d={geometry.bollPaths.lower} fill="none" stroke="var(--accent)" strokeOpacity={0.65} strokeWidth={1} strokeDasharray="3 2" />
                    ) : null}
                  </g>
                ) : null}

                {/* Candlesticks (Wick + Body) */}
                <g data-kline-candles="true">
                  {visibleSeries.map((pt, idx) => {
                    const cx = geometry.indexToX(idx)
                    const yHigh = geometry.priceToY(pt.high)
                    const yLow = geometry.priceToY(pt.low)
                    const yOpen = geometry.priceToY(pt.open)
                    const yClose = geometry.priceToY(pt.close)
                    const bodyTop = Math.min(yOpen, yClose)
                    const bodyHeight = Math.max(1.5, Math.abs(yClose - yOpen))
                    const isUp = pt.close >= pt.open
                    const color = isUp ? 'var(--pnl-up)' : 'var(--pnl-down)'
                    return (
                      <g key={`bar-${pt.barDate}`} data-kline-bar={pt.barDate}>
                        <line
                          x1={cx}
                          x2={cx}
                          y1={yHigh}
                          y2={yLow}
                          stroke={color}
                          strokeWidth={1}
                        />
                        <rect
                          x={cx - geometry.candleWidth / 2}
                          y={bodyTop}
                          width={geometry.candleWidth}
                          height={bodyHeight}
                          rx={0.5}
                          fill={color}
                        />
                      </g>
                    )
                  })}
                </g>

                {/* Moving Average Overlays (MA5 / MA10 / MA20 / MA60) */}
                {geometry.maPaths.length > 0 ? (
                  <g data-kline-ma-group="true">
                    {geometry.maPaths.map((ma) => (
                      <path
                        key={ma.key}
                        data-kline-ma={ma.key}
                        d={ma.d}
                        fill="none"
                        stroke={ma.color}
                        strokeWidth={1.35}
                        strokeLinejoin="round"
                        strokeLinecap="round"
                      />
                    ))}
                  </g>
                ) : null}

                {/* Active AI Decision Signal Horizontal Dashed Reference Lines */}
                {geometry.plottedAiLevels.length > 0 ? (
                  <g data-kline-ai-levels="true">
                    {geometry.plottedAiLevels.map((lvl) => {
                      const rawText = formatOhlcPrice(locale, lvl.price)
                      const badgeText = maskAmountText(rawText, privacyBlur)
                      return (
                        <g key={`ai-${lvl.kind}`} data-kline-level={lvl.kind}>
                          <line
                            x1={PAD_LEFT}
                            x2={SVG_WIDTH - PAD_RIGHT}
                            y1={lvl.y}
                            y2={lvl.y}
                            stroke={lvl.color}
                            strokeWidth={1.25}
                            strokeDasharray="4 3"
                          />
                          <rect
                            x={PAD_LEFT + 2}
                            y={lvl.y - 8}
                            width={68}
                            height={15}
                            rx={3}
                            fill="var(--bg-surface)"
                            fillOpacity={0.9}
                            stroke={lvl.color}
                            strokeWidth={0.75}
                          />
                          <text
                            x={PAD_LEFT + 6}
                            y={lvl.y + 3}
                            fill={lvl.color}
                            fontSize={9.5}
                            fontWeight={600}
                            fontFamily="var(--font-sans)"
                          >
                            {lvl.label}
                          </text>
                          <rect
                            x={SVG_WIDTH - PAD_RIGHT + 4}
                            y={lvl.y - 8}
                            width={PAD_RIGHT - 8}
                            height={16}
                            rx={3}
                            fill={lvl.color}
                          />
                          <text
                            x={SVG_WIDTH - 8}
                            y={lvl.y + 3.5}
                            textAnchor="end"
                            fill="var(--ink-inverse)"
                            fontSize={10}
                            fontWeight={600}
                            fontFamily="var(--font-mono)"
                          >
                            {badgeText}
                          </text>
                        </g>
                      )
                    })}
                  </g>
                ) : null}

                {/* AI Sniper Price Levels Dashed Horizontal Reference Lines (strictly hidden under privacyBlur) */}
                {showSniperLines && geometry.plottedSniperLevels.length > 0 ? (
                  <g data-testid="kline-sniper-levels-group" data-kline-sniper-levels="true">
                    {geometry.plottedSniperLevels.map((lvl) => {
                      const priceText = formatOhlcPrice(locale, lvl.price)
                      const labelText = `${lvl.label} ${priceText}`
                      const badgeW = Math.min(220, Math.max(88, labelText.length * 6.2 + 16))
                      return (
                        <g
                          key={`sniper-${lvl.kind}`}
                          data-testid={`kline-sniper-line-${lvl.kind}`}
                          data-kline-sniper={lvl.kind}
                        >
                          <line
                            x1={PAD_LEFT}
                            x2={SVG_WIDTH - PAD_RIGHT}
                            y1={lvl.y}
                            y2={lvl.y}
                            stroke={lvl.color}
                            strokeWidth={1.35}
                            strokeDasharray="5 3"
                          />
                          <rect
                            x={PAD_LEFT + 76}
                            y={lvl.y - 8}
                            width={badgeW}
                            height={15}
                            rx={3}
                            fill="var(--bg-surface)"
                            fillOpacity={0.94}
                            stroke={lvl.color}
                            strokeWidth={0.8}
                          />
                          <text
                            x={PAD_LEFT + 81}
                            y={lvl.y + 3}
                            fill={lvl.color}
                            fontSize={9.5}
                            fontWeight={600}
                            fontFamily="var(--font-mono)"
                          >
                            {labelText}
                          </text>
                          <rect
                            x={SVG_WIDTH - PAD_RIGHT + 4}
                            y={lvl.y - 8}
                            width={PAD_RIGHT - 8}
                            height={16}
                            rx={3}
                            fill={lvl.color}
                          />
                          <text
                            x={SVG_WIDTH - 8}
                            y={lvl.y + 3.5}
                            textAnchor="end"
                            fill="var(--ink-inverse)"
                            fontSize={10}
                            fontWeight={600}
                            fontFamily="var(--font-mono)"
                          >
                            {priceText}
                          </text>
                        </g>
                      )
                    })}
                  </g>
                ) : null}

                {/* Holding Avg-Cost Dashed N1 Antique Brass Reference Line */}
                {showAvgCostLine && geometry.avgCostY !== null && avgCostPrice !== null ? (
                  <g data-testid="kline-avg-cost-line" data-kline-level="avg-cost">
                    <line
                      x1={PAD_LEFT}
                      x2={SVG_WIDTH - PAD_RIGHT}
                      y1={geometry.avgCostY}
                      y2={geometry.avgCostY}
                      stroke="var(--accent)"
                      strokeWidth={1.45}
                      strokeDasharray="6 3"
                    />
                    <rect
                      x={PAD_LEFT + 2}
                      y={geometry.avgCostY - 8.5}
                      width={avgCostBadgeWidth}
                      height={16}
                      rx={3}
                      fill="var(--bg-surface)"
                      fillOpacity={0.94}
                      stroke="var(--accent)"
                      strokeWidth={0.85}
                    />
                    <text
                      x={PAD_LEFT + 7}
                      y={geometry.avgCostY + 3}
                      fill="var(--accent)"
                      fontSize={9.5}
                      fontWeight={600}
                      fontFamily="var(--font-mono)"
                    >
                      {avgCostLineText}
                    </text>
                    <rect
                      x={SVG_WIDTH - PAD_RIGHT + 4}
                      y={geometry.avgCostY - 8}
                      width={PAD_RIGHT - 8}
                      height={16}
                      rx={3}
                      fill="var(--accent)"
                    />
                    <text
                      x={SVG_WIDTH - 8}
                      y={geometry.avgCostY + 3.5}
                      textAnchor="end"
                      fill="var(--ink-inverse)"
                      fontSize={10}
                      fontWeight={600}
                      fontFamily="var(--font-mono)"
                    >
                      {avgCostFormatted}
                    </text>
                  </g>
                ) : null}

                {/* Real Trade Markers (BUY / SELL / DIVIDEND geometric pins) */}
                {showTrades && matchedTradeMarkers.length > 0 ? (
                  <g data-kline-trades="true">
                    {matchedTradeMarkers.map(({ marker, barIndex }) => {
                      const pt = visibleSeries[barIndex]
                      const cx = geometry.indexToX(barIndex)
                      const isBuy =
                        marker.eventType === 'BUY' ||
                        marker.eventType === 'FUND_SUBSCRIBE_CONFIRM' ||
                        marker.eventType === 'OPENING_POSITION'
                      const isSell = marker.eventType === 'SELL'
                      const isDividend =
                        marker.eventType === 'DIVIDEND' || marker.eventType === 'DRIP'
                      const yBase = isSell
                        ? Math.max(PAD_TOP + 8, geometry.priceToY(pt.high) - 8)
                        : Math.min(PRICE_BOTTOM - 8, geometry.priceToY(pt.low) + 8)
                      const pinColor = isBuy
                        ? 'var(--pnl-up)'
                        : isSell
                          ? 'var(--pnl-down)'
                          : isDividend
                            ? 'var(--accent)'
                            : 'var(--status-warn)'
                      const safeAmount = maskAmountText(
                        formatMoney(locale, marker.amountMinor, marker.currency),
                        privacyBlur
                      )
                      return (
                        <g
                          key={`trade-${marker.eventId}`}
                          data-kline-trade={marker.eventType}
                          data-kline-trade-date={marker.eventDate}
                        >
                          <title>
                            {`${marker.eventDate} ${t(`holdings:event.${marker.eventType}`)} ${safeAmount}`}
                          </title>
                          {isBuy ? (
                            <polygon
                              points={`${cx},${yBase - 5} ${cx - 4.5},${yBase + 3.5} ${cx + 4.5},${yBase + 3.5}`}
                              fill={pinColor}
                              stroke="var(--bg-surface)"
                              strokeWidth={1.1}
                            />
                          ) : isSell ? (
                            <polygon
                              points={`${cx},${yBase + 5} ${cx - 4.5},${yBase - 3.5} ${cx + 4.5},${yBase - 3.5}`}
                              fill={pinColor}
                              stroke="var(--bg-surface)"
                              strokeWidth={1.1}
                            />
                          ) : (
                            <polygon
                              points={`${cx},${yBase - 4.5} ${cx + 4.5},${yBase} ${cx},${yBase + 4.5} ${cx - 4.5},${yBase}`}
                              fill={pinColor}
                              stroke="var(--bg-surface)"
                              strokeWidth={1.1}
                            />
                          )}
                        </g>
                      )
                    })}
                  </g>
                ) : null}

                {/* Bottom Date X-Axis Labels */}
                <g data-kline-xaxis="true">
                  {geometry.xTicks.map((tick) => (
                    <text
                      key={`x-${tick.idx}`}
                      x={tick.x}
                      y={X_AXIS_Y}
                      textAnchor="middle"
                      fill="var(--ink-muted)"
                      fontSize={10}
                      fontFamily="var(--font-mono)"
                    >
                      {tick.label}
                    </text>
                  ))}
                </g>

                {/* Invisible Interactive Hit Targets Per Bar */}
                {visibleSeries.map((pt, idx) => {
                  const cx = geometry.indexToX(idx)
                  return (
                    <rect
                      key={`hit-${pt.barDate}`}
                      x={cx - geometry.step / 2}
                      y={PAD_TOP}
                      width={Math.max(geometry.step, 2)}
                      height={VOL_BOTTOM - PAD_TOP}
                      fill="transparent"
                      style={{ cursor: 'crosshair' }}
                      onMouseEnter={() => setHoveredIndex(idx)}
                      onClick={() => setHoveredIndex(idx)}
                    />
                  )
                })}
              </svg>
            </div>

            {/* CYQ Chip Distribution Overlay Panel */}
            {showCyq && chipData && cyqGeometry ? (
              <div
                data-testid="cyq-chip-panel"
                data-cyq-state={chipData.chipState}
                className="border-t"
                style={{
                  borderColor: 'var(--border-hairline)',
                  backgroundColor: 'var(--bg-surface)'
                }}
              >
                <div
                  className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2"
                  style={{
                    borderColor: 'var(--border-hairline)',
                    backgroundColor: 'var(--bg-chrome)'
                  }}
                >
                  <div className="flex items-center gap-2">
                    <BarChart3 size={13.5} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
                    <span
                      className="text-[12px] font-semibold"
                      style={{ color: 'var(--ink-primary)' }}
                    >
                      {t('dossier.cyqTitle')}
                    </span>
                  </div>
                  <Badge tone={chipStateTone(chipData.chipState)}>
                    {chipStateLabel(chipData.chipState)}
                  </Badge>
                </div>

                <div
                  className="grid grid-cols-2 gap-px border-b sm:grid-cols-4"
                  style={{
                    borderColor: 'var(--border-hairline)',
                    backgroundColor: 'var(--border-hairline)'
                  }}
                >
                  <div
                    className="flex flex-col gap-0.5 px-3.5 py-2.5"
                    style={{ backgroundColor: 'var(--bg-surface)' }}
                  >
                    <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                      {t('dossier.cyqWinnerRatio')}
                    </span>
                    <span
                      className="font-mono text-[13px] font-semibold tabular-nums whitespace-nowrap"
                      style={{
                        color:
                          chipData.winnerRatioPct !== null && chipData.winnerRatioPct >= 50
                            ? 'var(--pnl-up)'
                            : chipData.winnerRatioPct !== null
                              ? 'var(--pnl-down)'
                              : 'var(--ink-muted)'
                      }}
                    >
                      {chipData.winnerRatioPct !== null
                        ? formatPercent(locale, chipData.winnerRatioPct / 100, 1)
                        : '--'}
                    </span>
                  </div>

                  <div
                    className="flex flex-col gap-0.5 px-3.5 py-2.5"
                    style={{ backgroundColor: 'var(--bg-surface)' }}
                  >
                    <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                      {t('dossier.cyqAvgCost')}
                    </span>
                    <span
                      className="font-mono text-[13px] font-semibold tabular-nums whitespace-nowrap"
                      style={{ color: 'var(--ink-primary)' }}
                    >
                      <MaskedValue
                        forceMask={privacyBlur}
                        value={formatOhlcPrice(locale, chipData.avgCostPrice)}
                      />
                    </span>
                  </div>

                  <div
                    className="flex flex-col gap-0.5 px-3.5 py-2.5"
                    style={{ backgroundColor: 'var(--bg-surface)' }}
                  >
                    <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                      {t('dossier.cyqConc90')} / {t('dossier.cyqConc70')}
                    </span>
                    <span
                      className="font-mono text-[12.5px] font-semibold tabular-nums whitespace-nowrap"
                      style={{ color: 'var(--ink-primary)' }}
                    >
                      {chipData.concentration90Pct !== null
                        ? formatPercent(locale, chipData.concentration90Pct / 100, 1)
                        : '--'}
                      {' / '}
                      {chipData.concentration70Pct !== null
                        ? formatPercent(locale, chipData.concentration70Pct / 100, 1)
                        : '--'}
                    </span>
                  </div>

                  <div
                    className="flex flex-col gap-0.5 px-3.5 py-2.5"
                    style={{ backgroundColor: 'var(--bg-surface)' }}
                  >
                    <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                      {t('dossier.cyqMainPeak')}
                    </span>
                    <span
                      className="font-mono text-[12px] font-semibold tabular-nums whitespace-nowrap"
                      style={{ color: 'var(--ink-primary)' }}
                    >
                      <MaskedValue
                        forceMask={privacyBlur}
                        value={formatOhlcPrice(locale, chipData.mainPeakPrice)}
                      />
                      {' / '}
                      <MaskedValue
                        forceMask={privacyBlur}
                        value={formatOhlcPrice(locale, chipData.supportPeakPrice)}
                      />
                      {' / '}
                      <MaskedValue
                        forceMask={privacyBlur}
                        value={formatOhlcPrice(locale, chipData.resistancePeakPrice)}
                      />
                    </span>
                  </div>
                </div>

                <div className="px-2 py-1.5" style={{ backgroundColor: 'var(--bg-canvas)' }}>
                  <svg
                    viewBox={`0 0 ${CYQ_SVG_WIDTH} ${CYQ_SVG_HEIGHT}`}
                    className="block h-auto w-full select-none"
                    role="img"
                    data-testid="cyq-histogram-svg"
                    aria-label={t('dossier.cyqTitle')}
                  >
                    <line
                      x1={CYQ_PAD_LEFT}
                      x2={CYQ_SVG_WIDTH - CYQ_PAD_RIGHT}
                      y1={CYQ_PAD_TOP + CYQ_PLOT_HEIGHT}
                      y2={CYQ_PAD_TOP + CYQ_PLOT_HEIGHT}
                      stroke="var(--border-hairline)"
                      strokeWidth={1}
                    />

                    <g data-cyq-bars="true">
                      {cyqGeometry.bars.map((bar, idx) => (
                        <rect
                          key={`cyq-bin-${idx}`}
                          data-cyq-bin={bar.bin.isProfit ? 'profit' : 'trapped'}
                          x={bar.x}
                          y={bar.y}
                          width={bar.width}
                          height={bar.height}
                          rx={1}
                          fill={bar.bin.isProfit ? 'var(--pnl-up)' : 'var(--pnl-down)'}
                          fillOpacity={bar.bin.isProfit ? 0.72 : 0.48}
                        >
                          <title>
                            {`${maskAmountText(formatOhlcPrice(locale, bar.bin.price), privacyBlur)} · ${formatPercent(locale, bar.bin.chipPct / 100, 2)}`}
                          </title>
                        </rect>
                      ))}
                    </g>

                    {cyqGeometry.avgCostX !== null ? (
                      <line
                        data-cyq-marker="avg-cost"
                        x1={cyqGeometry.avgCostX}
                        x2={cyqGeometry.avgCostX}
                        y1={CYQ_PAD_TOP}
                        y2={CYQ_PAD_TOP + CYQ_PLOT_HEIGHT}
                        stroke="var(--accent)"
                        strokeWidth={1.35}
                        strokeDasharray="3 2"
                      />
                    ) : null}

                    {cyqGeometry.currentPriceX !== null ? (
                      <line
                        data-cyq-marker="current-price"
                        x1={cyqGeometry.currentPriceX}
                        x2={cyqGeometry.currentPriceX}
                        y1={CYQ_PAD_TOP}
                        y2={CYQ_PAD_TOP + CYQ_PLOT_HEIGHT}
                        stroke="var(--ink-primary)"
                        strokeWidth={1.25}
                      />
                    ) : null}

                    <text
                      x={CYQ_PAD_LEFT}
                      y={CYQ_SVG_HEIGHT - 6}
                      textAnchor="start"
                      fill="var(--ink-muted)"
                      fontSize={10}
                      fontFamily="var(--font-mono)"
                    >
                      {maskAmountText(formatOhlcPrice(locale, cyqGeometry.minPrice), privacyBlur)}
                    </text>

                    {cyqGeometry.avgCostX !== null && chipData.avgCostPrice !== null ? (
                      <text
                        x={Math.max(
                          CYQ_PAD_LEFT + 70,
                          Math.min(CYQ_SVG_WIDTH - CYQ_PAD_RIGHT - 70, cyqGeometry.avgCostX)
                        )}
                        y={CYQ_SVG_HEIGHT - 6}
                        textAnchor="middle"
                        fill="var(--accent)"
                        fontSize={10}
                        fontWeight={600}
                        fontFamily="var(--font-mono)"
                      >
                        {maskAmountText(
                          formatOhlcPrice(locale, chipData.avgCostPrice),
                          privacyBlur
                        )}
                      </text>
                    ) : null}

                    <text
                      x={CYQ_SVG_WIDTH - CYQ_PAD_RIGHT}
                      y={CYQ_SVG_HEIGHT - 6}
                      textAnchor="end"
                      fill="var(--ink-muted)"
                      fontSize={10}
                      fontFamily="var(--font-mono)"
                    >
                      {maskAmountText(formatOhlcPrice(locale, cyqGeometry.maxPrice), privacyBlur)}
                    </text>
                  </svg>
                </div>
              </div>
            ) : null}

            {/* Privacy-Safe Overlay Readout Strip for Holding Cost, Sniper Levels, AI Levels & Matched Real Trades */}
            {showAvgCostLine ||
            showSniperLines ||
            (showSignals && aiLevels.length > 0) ||
            (showTrades && recentMatchedTrades.length > 0) ? (
              <div
                className="flex flex-wrap items-center justify-between gap-2 border-t px-4 py-2 text-[11.5px]"
                style={{
                  borderColor: 'var(--border-hairline)',
                  backgroundColor: 'var(--bg-canvas)'
                }}
              >
                {showAvgCostLine || showSniperLines || (showSignals && aiLevels.length > 0) ? (
                  <div className="flex flex-wrap items-center gap-2 font-mono tabular-nums">
                    {showAvgCostLine ? (
                      <Badge tone="accent">
                        <span>{resolvedAvgCostLabel}</span>
                        <span>{avgCostFormatted}</span>
                        {avgCostPnlFormatted ? (
                          <span
                            style={{
                              color:
                                pnlPct !== null && pnlPct > 0
                                  ? 'var(--pnl-up)'
                                  : pnlPct !== null && pnlPct < 0
                                    ? 'var(--pnl-down)'
                                    : 'var(--ink-secondary)'
                            }}
                          >
                            {avgCostPnlFormatted}
                          </span>
                        ) : null}
                      </Badge>
                    ) : null}
                    {showSniperLines
                      ? sniperReferenceLevels.map((lvl) => (
                          <Badge key={`sniper-chip-${lvl.kind}`} tone={lvl.tone}>
                            <span>{lvl.label}</span>
                            <span>{formatOhlcPrice(locale, lvl.price)}</span>
                          </Badge>
                        ))
                      : null}
                    {showSignals
                      ? aiLevels.map((lvl) => (
                          <Badge
                            key={`legend-${lvl.kind}`}
                            tone={
                              lvl.kind === 'target'
                                ? 'ok'
                                : lvl.kind === 'stop'
                                  ? 'danger'
                                  : 'accent'
                            }
                          >
                            <span>{lvl.label}</span>
                            <MaskedValue
                              forceMask={privacyBlur}
                              value={formatLevelPrice(lvl)}
                            />
                          </Badge>
                        ))
                      : null}
                  </div>
                ) : null}

                {showTrades && recentMatchedTrades.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] tabular-nums">
                    {recentMatchedTrades.map(({ marker }) => (
                      <span
                        key={`trade-chip-${marker.eventId}`}
                        className="inline-flex items-center gap-1 rounded-[4px] border px-1.5 py-0.5"
                        style={{
                          borderColor: 'var(--border-hairline)',
                          backgroundColor: 'var(--bg-surface)',
                          color: 'var(--ink-secondary)'
                        }}
                      >
                        <span>{formatDate(locale, marker.eventDate)}</span>
                        <strong
                          style={{
                            color:
                              marker.eventType === 'SELL'
                                ? 'var(--pnl-down)'
                                : marker.eventType === 'BUY'
                                  ? 'var(--pnl-up)'
                                  : 'var(--accent)'
                          }}
                        >
                          {t(`holdings:event.${marker.eventType}`)}
                        </strong>
                        <MaskedValue
                          forceMask={privacyBlur}
                          value={formatMoney(locale, marker.amountMinor, marker.currency)}
                        />
                        <span style={{ color: 'var(--ink-muted)' }}>
                          ({t('trade.quantity')}{' '}
                          <MaskedValue
                            forceMask={privacyBlur}
                            value={formatQuantity(locale, marker.quantityScaled)}
                          />
                          {marker.unitPriceScaled !== null ? (
                            <>
                              {' · '}
                              {t('review.unitPrice')}{' '}
                              <MaskedValue
                                forceMask={privacyBlur}
                                value={formatPrice(
                                  locale,
                                  marker.unitPriceScaled,
                                  marker.currency,
                                  2
                                )}
                              />
                            </>
                          ) : null}
                          )
                        </span>
                      </span>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        )}
      </section>

      {/* Deterministic Technical Indicators Hairline Grid */}
      {snapshot && visibleSeries.length > 0 ? (
        <section
          data-testid="kline-indicators-grid"
          className="fv-panel overflow-hidden !p-0"
        >
          <div
            className="grid grid-cols-2 gap-px sm:grid-cols-3"
            style={{ backgroundColor: 'var(--border-hairline)' }}
          >
            {/* 1. MA Alignment */}
            <div
              className="flex flex-col gap-1 px-3.5 py-2.5"
              style={{ backgroundColor: 'var(--bg-surface)' }}
            >
              <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                {t('dossier.indMaTrend')}
              </span>
              <div>
                <Badge tone={maAlignmentTone(snapshot.maAlignment)}>
                  {maAlignmentLabel(snapshot.maAlignment)}
                </Badge>
              </div>
            </div>

            {/* 2. Bias vs MA5 */}
            <div
              className="flex flex-col gap-1 px-3.5 py-2.5"
              style={{ backgroundColor: 'var(--bg-surface)' }}
            >
              <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                {t('dossier.indBias5')}
              </span>
              <span
                className="font-mono text-[13px] font-semibold tabular-nums whitespace-nowrap"
                style={{
                  color: snapshot.overextendedAboveMa5
                    ? 'var(--status-warn)'
                    : snapshot.biasMa5Pct !== null && snapshot.biasMa5Pct > 0
                      ? 'var(--pnl-up)'
                      : snapshot.biasMa5Pct !== null && snapshot.biasMa5Pct < 0
                        ? 'var(--pnl-down)'
                        : 'var(--ink-muted)'
                }}
              >
                {formatSignedPct(locale, snapshot.biasMa5Pct)}
              </span>
            </div>

            {/* 3. Bias vs MA20 */}
            <div
              className="flex flex-col gap-1 px-3.5 py-2.5"
              style={{ backgroundColor: 'var(--bg-surface)' }}
            >
              <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                {t('dossier.indBias20')}
              </span>
              <span
                className="font-mono text-[13px] font-semibold tabular-nums whitespace-nowrap"
                style={{
                  color:
                    snapshot.biasMa20Pct !== null && snapshot.biasMa20Pct > 0
                      ? 'var(--pnl-up)'
                      : snapshot.biasMa20Pct !== null && snapshot.biasMa20Pct < 0
                        ? 'var(--pnl-down)'
                        : 'var(--ink-muted)'
                }}
              >
                {formatSignedPct(locale, snapshot.biasMa20Pct)}
              </span>
            </div>

            {/* 4. Wilder RSI(14) */}
            <div
              className="flex flex-col gap-1 px-3.5 py-2.5"
              style={{ backgroundColor: 'var(--bg-surface)' }}
            >
              <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                {t('dossier.indRsi')}
              </span>
              <span
                className="font-mono text-[13px] font-semibold tabular-nums whitespace-nowrap"
                style={{
                  color:
                    snapshot.rsiZone === 'oversold'
                      ? 'var(--status-ok)'
                      : snapshot.rsiZone === 'overbought'
                        ? 'var(--status-warn)'
                        : snapshot.rsi14 !== null
                          ? 'var(--ink-primary)'
                          : 'var(--ink-muted)'
                }}
              >
                {snapshot.rsi14 !== null
                  ? formatNumber(locale, snapshot.rsi14, {
                      minimumFractionDigits: 1,
                      maximumFractionDigits: 1
                    })
                  : '--'}
              </span>
            </div>

            {/* 5. MACD(12,26,9) */}
            <div
              className="flex flex-col gap-1 px-3.5 py-2.5"
              style={{ backgroundColor: 'var(--bg-surface)' }}
            >
              <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                {t('dossier.indMacd')}
              </span>
              <span
                className="font-mono text-[12px] font-semibold tabular-nums whitespace-nowrap"
                style={{ color: 'var(--ink-primary)' }}
              >
                {snapshot.macdDif !== null && snapshot.macdDea !== null
                  ? `${formatSignedDecimal(locale, snapshot.macdDif)} / ${formatSignedDecimal(locale, snapshot.macdDea)}`
                  : '--'}
              </span>
            </div>

            {/* 6. KDJ(9,3,3) */}
            {(() => {
              const latestPt = data && data.series.length > 0 ? data.series[data.series.length - 1] : null
              const kVal = latestPt?.kdjK ?? null
              const dVal = latestPt?.kdjD ?? null
              const jVal = latestPt?.kdjJ ?? null
              const hasKdj = kVal !== null && dVal !== null && jVal !== null
              const kdjMeta: { tone: BadgeTone; labelKey: string } = !hasKdj
                ? { tone: 'neutral', labelKey: 'v1:r73.kline.kdjNeutral' }
                : jVal >= 80 || (kVal >= 80 && dVal >= 80)
                  ? { tone: 'warn', labelKey: 'v1:r73.kline.kdjOverbought' }
                  : jVal <= 20 || (kVal <= 20 && dVal <= 20)
                    ? { tone: 'ok', labelKey: 'v1:r73.kline.kdjOversold' }
                    : kVal > dVal
                      ? { tone: 'accent', labelKey: 'v1:r73.kline.kdjBullish' }
                      : kVal < dVal
                        ? { tone: 'neutral', labelKey: 'v1:r73.kline.kdjBearish' }
                        : { tone: 'neutral', labelKey: 'v1:r73.kline.kdjNeutral' }
              return (
                <div
                  data-testid="kline-diag-kdj-card"
                  className="flex flex-col gap-1 px-3.5 py-2.5"
                  style={{ backgroundColor: 'var(--bg-surface)' }}
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                      {t('v1:r73.kline.indKdj')}
                    </span>
                    {hasKdj ? (
                      <span data-testid="kline-diag-kdj-status">
                        <Badge tone={kdjMeta.tone}>{t(kdjMeta.labelKey)}</Badge>
                      </span>
                    ) : null}
                  </div>
                  <span
                    className="font-mono text-[12px] font-semibold tabular-nums whitespace-nowrap"
                    style={{ color: hasKdj ? 'var(--ink-primary)' : 'var(--ink-muted)' }}
                  >
                    {hasKdj
                      ? `${formatNumber(locale, kVal, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} / ${formatNumber(locale, dVal, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} / ${formatNumber(locale, jVal, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}`
                      : '--'}
                  </span>
                </div>
              )
            })()}

            {/* 6. Volume Ratio (5D) */}
            <div
              className="flex flex-col gap-1 px-3.5 py-2.5"
              style={{ backgroundColor: 'var(--bg-surface)' }}
            >
              <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                {t('dossier.indVolRatio')}
              </span>
              <span
                className="font-mono text-[13px] font-semibold tabular-nums whitespace-nowrap"
                style={{
                  color:
                    snapshot.volumeRatio5d !== null
                      ? 'var(--ink-primary)'
                      : 'var(--ink-muted)'
                }}
              >
                {snapshot.volumeRatio5d !== null
                  ? `${formatNumber(locale, snapshot.volumeRatio5d, {
                      minimumFractionDigits: 2,
                      maximumFractionDigits: 2
                    })}x`
                  : '--'}
              </span>
            </div>

            {/* 7. 60D Support / Resistance */}
            <div
              className="flex flex-col gap-1 px-3.5 py-2.5"
              style={{ backgroundColor: 'var(--bg-surface)' }}
            >
              <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                {t('dossier.indSupportRes')}
              </span>
              <span
                className="font-mono text-[12.5px] font-semibold tabular-nums whitespace-nowrap"
                style={{ color: 'var(--ink-primary)' }}
              >
                {snapshot.support60d !== null || snapshot.resistance60d !== null
                  ? `${formatOhlcPrice(locale, snapshot.support60d)} / ${formatOhlcPrice(locale, snapshot.resistance60d)}`
                  : '--'}
              </span>
            </div>

            {/* 8. 180D High Drawdown */}
            <div
              className="flex flex-col gap-1 px-3.5 py-2.5"
              style={{ backgroundColor: 'var(--bg-surface)' }}
            >
              <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                {t('dossier.indDrawdown180')}
              </span>
              <span
                className="font-mono text-[13px] font-semibold tabular-nums whitespace-nowrap"
                style={{
                  color:
                    snapshot.drawdownFrom180dHighPct !== null &&
                    Math.abs(snapshot.drawdownFrom180dHighPct) >= 20
                      ? 'var(--status-warn)'
                      : snapshot.drawdownFrom180dHighPct !== null
                        ? 'var(--ink-primary)'
                        : 'var(--ink-muted)'
                }}
              >
                {formatDrawdownPct(locale, snapshot.drawdownFrom180dHighPct)}
              </span>
            </div>

            {/* 9. Deterministic Zone */}
            <div
              className="flex flex-col gap-1 px-3.5 py-2.5"
              style={{ backgroundColor: 'var(--bg-surface)' }}
            >
              <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                {t('dossier.indZone')}
              </span>
              <div>
                <Badge tone={buyZoneTone(snapshot.buyZoneSignal)}>
                  {buyZoneLabel(snapshot.buyZoneSignal)}
                </Badge>
              </div>
            </div>
          </div>
        </section>
      ) : null}
    </div>
  )
}
