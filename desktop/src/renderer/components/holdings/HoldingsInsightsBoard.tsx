import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { formatMoney, useLedgerText } from '@renderer/i18n'
import { formatPercent } from '@shared/i18n/runtime'
import { getAssetClassLabels } from '@shared/engine/riskExposure'
import { resolveFxRateMicros } from '@shared/engine/accounting'
import { FX_SCALE, convertMinorCurrency } from '@shared/engine/money'
import {
  ALL_GROUP_SCOPE_KEY,
  type AccountRecord,
  type AssetClass,
  type CashAccountBalance,
  type ComputedPosition,
  type CurrencyCode,
  type DisplayCurrencyCode,
  type FxRateRecord,
  type ViewScope
} from '@shared/types/domain'
import { Badge } from '../common/Badge'
import { MaskedValue } from '../common/MaskedValue'
import { useAppStore } from '../../stores/useAppStore'

const GAUGE_SERIES_VARS = [
  'var(--chart-series-1, var(--accent))',
  'var(--chart-series-2, #9e8956)',
  'var(--chart-series-3, var(--pnl-down))',
  'var(--chart-series-4, var(--ink-muted))'
] as const

interface GaugeBucket {
  key: string
  label: string
  valueBaseMinor: number
  ratio: number
  color: string
}

interface TreemapInputItem {
  id: string
  weight: number
}

interface TreemapRect {
  left: number
  top: number
  width: number
  height: number
}

function worstAspectRatio(rowAreas: number[], sideLength: number): number {
  if (rowAreas.length === 0 || sideLength <= 0) return Number.POSITIVE_INFINITY
  let sum = 0
  let maxVal = 0
  let minVal = Number.POSITIVE_INFINITY
  for (const a of rowAreas) {
    sum += a
    if (a > maxVal) maxVal = a
    if (a < minVal) minVal = a
  }
  if (sum <= 0 || minVal <= 0) return Number.POSITIVE_INFINITY
  const sideSq = sideLength * sideLength
  const sumSq = sum * sum
  return Math.max((sideSq * maxVal) / sumSq, sumSq / (sideSq * minVal))
}

function computeSquarifiedLayout(items: TreemapInputItem[]): Map<string, TreemapRect> {
  const result = new Map<string, TreemapRect>()
  const valid = items
    .filter((item) => Number.isFinite(item.weight) && item.weight > 0)
    .sort((a, b) => b.weight - a.weight)
  if (valid.length === 0) return result

  const totalWeight = valid.reduce((acc, item) => acc + item.weight, 0)
  if (totalWeight <= 0) return result

  // Scale weights into a 100 x 100 = 10,000 percentage-area canvas
  const scaled = valid.map((item) => ({
    id: item.id,
    area: (item.weight / totalWeight) * 10_000
  }))

  let x = 0
  let y = 0
  let w = 100
  let h = 100
  let idx = 0

  while (idx < scaled.length) {
    const shortSide = Math.max(0.001, Math.min(w, h))
    const row: Array<{ id: string; area: number }> = [scaled[idx]]
    const rowAreas: number[] = [scaled[idx].area]
    let currentWorst = worstAspectRatio(rowAreas, shortSide)
    idx += 1

    while (idx < scaled.length) {
      const nextArea = scaled[idx].area
      const candidateAreas = [...rowAreas, nextArea]
      const candidateWorst = worstAspectRatio(candidateAreas, shortSide)
      if (candidateWorst <= currentWorst) {
        row.push(scaled[idx])
        rowAreas.push(nextArea)
        currentWorst = candidateWorst
        idx += 1
      } else {
        break
      }
    }

    const rowAreaSum = rowAreas.reduce((acc, a) => acc + a, 0)
    const verticalStrip = w >= h

    if (verticalStrip) {
      const stripWidth = h > 0 ? Math.min(w, rowAreaSum / h) : w
      let cursorY = y
      for (let i = 0; i < row.length; i += 1) {
        const isLast = i === row.length - 1
        const tileHeight = isLast
          ? Math.max(0, y + h - cursorY)
          : stripWidth > 0
            ? row[i].area / stripWidth
            : 0
        result.set(row[i].id, {
          left: x,
          top: cursorY,
          width: stripWidth,
          height: tileHeight
        })
        cursorY += tileHeight
      }
      x += stripWidth
      w = Math.max(0, w - stripWidth)
    } else {
      const stripHeight = w > 0 ? Math.min(h, rowAreaSum / w) : h
      let cursorX = x
      for (let i = 0; i < row.length; i += 1) {
        const isLast = i === row.length - 1
        const tileWidth = isLast
          ? Math.max(0, x + w - cursorX)
          : stripHeight > 0
            ? row[i].area / stripHeight
            : 0
        result.set(row[i].id, {
          left: cursorX,
          top: y,
          width: tileWidth,
          height: stripHeight
        })
        cursorX += tileWidth
      }
      y += stripHeight
      h = Math.max(0, h - stripHeight)
    }
  }

  return result
}

function collapseBuckets(
  entries: Array<{ key: string; label: string; valueBaseMinor: number }>,
  otherLabel: string
): GaugeBucket[] {
  const positive = entries
    .filter((e) => e.valueBaseMinor > 0)
    .sort((a, b) => b.valueBaseMinor - a.valueBaseMinor)
  const total = positive.reduce((acc, item) => acc + item.valueBaseMinor, 0)
  if (total <= 0) return []

  const top = positive.slice(0, 3)
  const rest = positive.slice(3)
  const merged: Array<{ key: string; label: string; valueBaseMinor: number }> = [...top]
  if (rest.length === 1) {
    merged.push(rest[0])
  } else if (rest.length > 1) {
    merged.push({
      key: '__other__',
      label: otherLabel,
      valueBaseMinor: rest.reduce((acc, item) => acc + item.valueBaseMinor, 0)
    })
  }

  return merged.map((item, idx) => ({
    ...item,
    ratio: item.valueBaseMinor / total,
    color: GAUGE_SERIES_VARS[idx % GAUGE_SERIES_VARS.length]
  }))
}

function buildSemiCircleArcPath(
  cx: number,
  cy: number,
  r: number,
  startAngle: number,
  endAngle: number
): string {
  const x0 = cx + r * Math.cos(startAngle)
  const y0 = cy + r * Math.sin(startAngle)
  const x1 = cx + r * Math.cos(endAngle)
  const y1 = cy + r * Math.sin(endAngle)
  return `M ${x0.toFixed(2)} ${y0.toFixed(2)} A ${r} ${r} 0 0 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`
}

function SemiCircleGaugeCard({
  title,
  testId,
  buckets,
  formatDisplayValue,
  emptyText,
  locale
}: {
  title: string
  testId: string
  buckets: GaugeBucket[]
  formatDisplayValue: (baseMinor: number) => string
  emptyText: string
  locale: 'zh-CN' | 'en'
}) {
  const cx = 110
  const cy = 104
  const radius = 80
  const strokeWidth = 17
  const gapRad = buckets.length > 1 ? 0.03 : 0

  const segments = useMemo(() => {
    if (buckets.length === 0) return []
    if (buckets.length === 1) {
      return [
        {
          bucket: buckets[0],
          path: `M ${cx - radius} ${cy} A ${radius} ${radius} 0 0 1 ${cx + radius} ${cy}`
        }
      ]
    }
    let cursor = 0
    return buckets.map((bucket, idx) => {
      const startFrac = cursor
      const endFrac = idx === buckets.length - 1 ? 1 : Math.min(1, cursor + bucket.ratio)
      cursor = endFrac
      const rawStart = Math.PI + startFrac * Math.PI + (idx > 0 ? gapRad / 2 : 0)
      const rawEnd = Math.PI + endFrac * Math.PI - (idx < buckets.length - 1 ? gapRad / 2 : 0)
      const safeEnd = Math.min(2 * Math.PI, Math.max(rawStart + 0.012, rawEnd))
      return {
        bucket,
        path: buildSemiCircleArcPath(cx, cy, radius, rawStart, safeEnd)
      }
    })
  }, [buckets, gapRad])

  const lead = buckets[0] ?? null

  return (
    <section
      data-testid={testId}
      className="fv-panel flex flex-col justify-between gap-3 px-4 py-4"
    >
      <div className="flex items-center justify-between gap-2">
        <h3
          className="m-0 text-[13px] font-semibold tracking-[-0.01em]"
          style={{ color: 'var(--ink-primary)' }}
        >
          {title}
        </h3>
        {lead ? (
          <span
            className="text-[11px] font-medium tabular-nums"
            style={{ color: 'var(--ink-muted)' }}
          >
            {formatPercent(locale, lead.ratio, 1)}
          </span>
        ) : null}
      </div>

      {buckets.length === 0 ? (
        <div
          className="flex h-[132px] items-center justify-center rounded-[6px] text-[12px]"
          style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--ink-muted)' }}
        >
          {emptyText}
        </div>
      ) : (
        <>
          <div className="relative mx-auto flex w-full max-w-[228px] flex-col items-center">
            <svg
              viewBox="0 0 220 116"
              className="h-[112px] w-full overflow-visible"
              role="img"
              aria-label={title}
            >
              <path
                d={`M ${cx - radius} ${cy} A ${radius} ${radius} 0 0 1 ${cx + radius} ${cy}`}
                fill="none"
                stroke="var(--bg-subtle)"
                strokeWidth={strokeWidth}
                strokeLinecap="butt"
              />
              {segments.map(({ bucket, path }) => (
                <path
                  key={bucket.key}
                  d={path}
                  fill="none"
                  stroke={bucket.color}
                  strokeWidth={strokeWidth}
                  strokeLinecap="butt"
                />
              ))}
            </svg>
            {lead ? (
              <div className="pointer-events-none -mt-11 flex flex-col items-center text-center">
                <span
                  className="text-[20px] font-semibold leading-none tracking-[-0.02em] tabular-nums"
                  style={{ color: 'var(--ink-primary)' }}
                >
                  {formatPercent(locale, lead.ratio, 1)}
                </span>
                <span
                  className="mt-1 max-w-[132px] truncate text-[11px]"
                  style={{ color: 'var(--ink-muted)' }}
                >
                  {lead.label}
                </span>
              </div>
            ) : null}
          </div>

          <div
            className="mt-1 flex flex-col gap-1.5 border-t pt-3"
            style={{ borderColor: 'var(--border-hairline)' }}
          >
            {buckets.map((bucket) => (
              <div
                key={bucket.key}
                className="flex items-center justify-between gap-2 text-[12px] tabular-nums"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span
                    className="inline-block h-2 w-2 shrink-0 rounded-full"
                    style={{ backgroundColor: bucket.color }}
                  />
                  <span className="truncate" style={{ color: 'var(--ink-secondary)' }}>
                    {bucket.label}
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-2 whitespace-nowrap">
                  <MaskedValue
                    value={formatDisplayValue(bucket.valueBaseMinor)}
                    className="text-[11px] text-[var(--ink-muted)]"
                  />
                  <span
                    className="min-w-[42px] text-right font-medium"
                    style={{ color: 'var(--ink-primary)' }}
                  >
                    {formatPercent(locale, bucket.ratio, 1)}
                  </span>
                </div>
              </div>
            ))}
          </div>
        </>
      )}
    </section>
  )
}

export interface HoldingsInsightsBoardProps {
  positions: ComputedPosition[]
  cashBalances: CashAccountBalance[]
  accounts: AccountRecord[]
  fxRates: FxRateRecord[]
  viewScope: ViewScope
  groupScopeKey: string
  baseCurrency: CurrencyCode
  requestedDisplayCurrency: DisplayCurrencyCode
  shownCurrency: CurrencyCode
  displayFxRateMicros: number
  displayFxMissing: boolean
  privacyBlur: boolean
  onSelectAsset: (assetId: string) => void
}

export function HoldingsInsightsBoard({
  positions,
  cashBalances,
  accounts,
  fxRates,
  viewScope,
  groupScopeKey,
  baseCurrency,
  requestedDisplayCurrency,
  shownCurrency,
  displayFxRateMicros,
  displayFxMissing,
  privacyBlur,
  onSelectAsset
}: HoldingsInsightsBoardProps) {
  const { t } = useTranslation('holdings')
  const locale = useAppStore((s) => s.localeState.resolvedLocale)
  const ledgerText = useLedgerText()
  const classLabels = useMemo(() => getAssetClassLabels(locale), [locale])
  const treemapContainerRef = useRef<HTMLDivElement | null>(null)
  const [treemapSize, setTreemapSize] = useState<{ width: number; height: number }>({
    width: 1260,
    height: 340
  })

  useEffect(() => {
    const el = treemapContainerRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const updateSize = () => {
      const rect = el.getBoundingClientRect()
      if (rect.width > 0 && rect.height > 0) {
        setTreemapSize({ width: rect.width, height: rect.height })
      }
    }
    updateSize()
    const observer = new ResizeObserver(updateSize)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const formatDisplayFromBase = (baseMinor: number): string => {
    if (displayFxMissing || baseCurrency === requestedDisplayCurrency) {
      return formatMoney(baseMinor, baseCurrency, { showSymbol: true })
    }
    const converted = convertMinorCurrency(
      baseMinor,
      baseCurrency,
      requestedDisplayCurrency,
      displayFxRateMicros
    )
    return formatMoney(converted, requestedDisplayCurrency, { showSymbol: true })
  }

  const fxRateMap = useMemo(() => {
    const map = new Map<string, FxRateRecord>()
    for (const rate of fxRates) {
      map.set(rate.pair, rate)
    }
    return map
  }, [fxRates])

  const scopedCashItems = useMemo(() => {
    const items: Array<{ accountId: string; currency: CurrencyCode; valueBaseMinor: number }> = []
    for (const cb of cashBalances) {
      if (viewScope === 'investment' && !cb.includeInInvestment) continue
      if (groupScopeKey !== ALL_GROUP_SCOPE_KEY && cb.groupId !== groupScopeKey) continue
      if (cb.totalMinor <= 0) continue
      const rate = resolveFxRateMicros(cb.currency, baseCurrency, fxRateMap)
      if (cb.currency !== baseCurrency && rate === null) continue
      const valueBaseMinor = convertMinorCurrency(
        cb.totalMinor,
        cb.currency,
        baseCurrency,
        rate ?? FX_SCALE
      )
      if (valueBaseMinor > 0) {
        items.push({ accountId: cb.accountId, currency: cb.currency, valueBaseMinor })
      }
    }
    return items
  }, [baseCurrency, cashBalances, fxRateMap, groupScopeKey, viewScope])

  const accountLabelMap = useMemo(() => {
    const map = new Map<string, string>()
    accounts.forEach((acc, idx) => {
      map.set(acc.id, privacyBlur ? `•••••• #${idx + 1}` : ledgerText(acc.name))
    })
    return map
  }, [accounts, ledgerText, privacyBlur])

  const otherBucketLabel = t('insights.otherBucket', { defaultValue: 'Other' })

  const currencyBuckets = useMemo(() => {
    const totals = new Map<string, number>()
    for (const pos of positions) {
      if (pos.marketValueBaseMinor !== null && pos.marketValueBaseMinor > 0) {
        totals.set(
          pos.asset.currency,
          (totals.get(pos.asset.currency) ?? 0) + pos.marketValueBaseMinor
        )
      }
    }
    for (const cash of scopedCashItems) {
      totals.set(cash.currency, (totals.get(cash.currency) ?? 0) + cash.valueBaseMinor)
    }
    return collapseBuckets(
      Array.from(totals.entries()).map(([currency, valueBaseMinor]) => ({
        key: currency,
        label: currency,
        valueBaseMinor
      })),
      otherBucketLabel
    )
  }, [otherBucketLabel, positions, scopedCashItems])

  const accountBuckets = useMemo(() => {
    const totals = new Map<string, number>()
    for (const pos of positions) {
      if (pos.marketValueBaseMinor !== null && pos.marketValueBaseMinor > 0) {
        totals.set(pos.accountId, (totals.get(pos.accountId) ?? 0) + pos.marketValueBaseMinor)
      }
    }
    for (const cash of scopedCashItems) {
      totals.set(cash.accountId, (totals.get(cash.accountId) ?? 0) + cash.valueBaseMinor)
    }
    return collapseBuckets(
      Array.from(totals.entries()).map(([accountId, valueBaseMinor], idx) => ({
        key: accountId,
        label: accountLabelMap.get(accountId) ?? (privacyBlur ? `•••••• #${idx + 1}` : accountId),
        valueBaseMinor
      })),
      otherBucketLabel
    )
  }, [accountLabelMap, otherBucketLabel, positions, privacyBlur, scopedCashItems])

  const classBuckets = useMemo(() => {
    const totals = new Map<AssetClass, number>()
    for (const pos of positions) {
      if (pos.marketValueBaseMinor !== null && pos.marketValueBaseMinor > 0) {
        totals.set(
          pos.asset.assetClass,
          (totals.get(pos.asset.assetClass) ?? 0) + pos.marketValueBaseMinor
        )
      }
    }
    for (const cash of scopedCashItems) {
      totals.set('cash', (totals.get('cash') ?? 0) + cash.valueBaseMinor)
    }
    return collapseBuckets(
      Array.from(totals.entries()).map(([cls, valueBaseMinor]) => ({
        key: cls,
        label: classLabels[cls] ?? cls,
        valueBaseMinor
      })),
      otherBucketLabel
    )
  }, [classLabels, otherBucketLabel, positions, scopedCashItems])

  const valuedPositions = useMemo(() => {
    return positions
      .filter((p) => p.marketValueBaseMinor !== null && p.marketValueBaseMinor > 0)
      .sort((a, b) => (b.marketValueBaseMinor ?? 0) - (a.marketValueBaseMinor ?? 0))
  }, [positions])

  const totalHeatmapBaseMinor = useMemo(
    () => valuedPositions.reduce((acc, p) => acc + (p.marketValueBaseMinor ?? 0), 0),
    [valuedPositions]
  )

  const treemapTiles = useMemo(() => {
    const topPositions = valuedPositions.slice(0, 20)
    const layout = computeSquarifiedLayout(
      topPositions.map((p) => ({
        id: p.assetId,
        weight: p.marketValueBaseMinor ?? 0
      }))
    )
    return topPositions
      .map((pos) => {
        const rect = layout.get(pos.assetId)
        if (!rect) return null
        const weightRatio =
          totalHeatmapBaseMinor > 0 ? (pos.marketValueBaseMinor ?? 0) / totalHeatmapBaseMinor : 0
        const pnlDirection =
          pos.returnRatio !== null
            ? pos.returnRatio > 0
              ? 'up'
              : pos.returnRatio < 0
                ? 'down'
                : 'flat'
            : pos.totalNetPnlBaseMinor > 0
              ? 'up'
              : pos.totalNetPnlBaseMinor < 0
                ? 'down'
                : 'flat'
        return {
          pos,
          rect,
          weightRatio,
          pnlDirection
        }
      })
      .filter((item): item is NonNullable<typeof item> => item !== null)
  }, [totalHeatmapBaseMinor, valuedPositions])

  const emptyText = t('insights.noData', { defaultValue: 'No valued data yet' })

  return (
    <div data-testid="holdings-insights-board" className="flex flex-col gap-4">
      {/* Row 1: 3 Semi-Circle Arc Gauges */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <SemiCircleGaugeCard
          title={t('insights.currencyTitle', { defaultValue: 'Currency Exposure' })}
          testId="insights-gauge-currency"
          buckets={currencyBuckets}
          formatDisplayValue={formatDisplayFromBase}
          emptyText={emptyText}
          locale={locale}
        />
        <SemiCircleGaugeCard
          title={t('insights.accountTitle', { defaultValue: 'Account Allocation' })}
          testId="insights-gauge-account"
          buckets={accountBuckets}
          formatDisplayValue={formatDisplayFromBase}
          emptyText={emptyText}
          locale={locale}
        />
        <SemiCircleGaugeCard
          title={t('insights.classTitle', { defaultValue: 'Asset Class Allocation' })}
          testId="insights-gauge-class"
          buckets={classBuckets}
          formatDisplayValue={formatDisplayFromBase}
          emptyText={emptyText}
          locale={locale}
        />
      </div>

      {/* Row 2: Proportional Portfolio Heatmap Treemap */}
      <section data-testid="holdings-heatmap-treemap" className="fv-panel px-5 py-4">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3
                className="m-0 text-[13.5px] font-semibold tracking-[-0.01em]"
                style={{ color: 'var(--ink-primary)' }}
              >
                {t('insights.heatmapTitle', { defaultValue: 'Portfolio Heatmap' })}
              </h3>
              <Badge tone="neutral">
                {t('insights.valuedCount', {
                  count: valuedPositions.length,
                  defaultValue: '{{count}} holdings'
                })}
              </Badge>
              <Badge tone="neutral">{shownCurrency}</Badge>
            </div>
            <p className="mt-1 mb-0 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
              {t('insights.heatmapHint', {
                defaultValue:
                  'Tile area reflects portfolio weight and color reflects return. Click any tile to open its review drawer.'
              })}
            </p>
          </div>

          <div className="flex items-center gap-3 text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
            <span className="inline-flex items-center gap-1.5">
              <span
                className="inline-block h-2.5 w-2.5 rounded-[3px] border"
                style={{
                  backgroundColor: 'var(--heatmap-up-bg, var(--pnl-up-soft))',
                  borderColor: 'var(--heatmap-up-border, var(--pnl-up))'
                }}
              />
              <span>{t('insights.heatmapGain', { defaultValue: 'Gain' })}</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span
                className="inline-block h-2.5 w-2.5 rounded-[3px] border"
                style={{
                  backgroundColor: 'var(--heatmap-down-bg, var(--pnl-down-soft))',
                  borderColor: 'var(--heatmap-down-border, var(--pnl-down))'
                }}
              />
              <span>{t('insights.heatmapLoss', { defaultValue: 'Loss' })}</span>
            </span>
          </div>
        </div>

        {treemapTiles.length === 0 ? (
          <div
            className="mt-3 flex h-[220px] items-center justify-center rounded-[8px] border border-dashed text-[12.5px]"
            style={{
              borderColor: 'var(--border-strong)',
              backgroundColor: 'var(--bg-subtle)',
              color: 'var(--ink-muted)'
            }}
          >
            {t('insights.heatmapEmpty', {
              defaultValue: 'No valued holdings available for the heatmap yet.'
            })}
          </div>
        ) : (
          <div
            ref={treemapContainerRef}
            className="relative mt-3.5 h-[340px] w-full overflow-hidden rounded-[8px]"
            style={{ backgroundColor: 'var(--bg-canvas)' }}
          >
            {treemapTiles.map(({ pos, rect, weightRatio, pnlDirection }) => {
              const tileWidthPx = Math.max(0, (rect.width / 100) * treemapSize.width - 4)
              const tileHeightPx = Math.max(0, (rect.height / 100) * treemapSize.height - 4)
              const isShort = rect.height < 18 || tileHeightPx < 58
              const isLarge =
                !isShort &&
                rect.height >= 32 &&
                rect.width >= 28 &&
                tileHeightPx >= 104 &&
                tileWidthPx >= 240
              const isMedium = !isShort && !isLarge
              const showShortReturn =
                (rect.width >= 12 || tileWidthPx >= 112) && pos.returnRatio !== null
              const isWideMedium = isMedium && tileWidthPx >= 156
              const displayName = ledgerText(pos.asset.name)
              const returnLabel =
                pos.returnRatio !== null
                  ? `${pos.returnRatio > 0 ? '+' : ''}${formatPercent(locale, pos.returnRatio, 2)}`
                  : '--'
              const weightLabel = formatPercent(locale, weightRatio, 1)

              const tileBg =
                pnlDirection === 'up'
                  ? 'var(--heatmap-up-bg, var(--pnl-up-soft))'
                  : pnlDirection === 'down'
                    ? 'var(--heatmap-down-bg, var(--pnl-down-soft))'
                    : 'var(--bg-subtle)'
              const tileBorder =
                pnlDirection === 'up'
                  ? 'var(--heatmap-up-border, var(--pnl-up))'
                  : pnlDirection === 'down'
                    ? 'var(--heatmap-down-border, var(--pnl-down))'
                    : 'var(--border-hairline)'

              const safeTitle = `${pos.asset.symbol} · ${displayName} (${weightLabel}, ${returnLabel})`

              return (
                <div
                  key={pos.assetId}
                  className="absolute p-[2px]"
                  style={{
                    left: `${rect.left.toFixed(3)}%`,
                    top: `${rect.top.toFixed(3)}%`,
                    width: `${rect.width.toFixed(3)}%`,
                    height: `${rect.height.toFixed(3)}%`
                  }}
                >
                  <button
                    type="button"
                    data-testid={`heatmap-tile-${pos.asset.symbol}`}
                    data-direction={pnlDirection}
                    onClick={() => onSelectAsset(pos.assetId)}
                    title={safeTitle}
                    className={`h-full w-full overflow-hidden rounded-[6px] border text-left transition-opacity hover:opacity-90 focus-visible:outline-2 ${
                      isShort
                        ? 'flex items-center justify-between gap-1.5 px-2 py-1'
                        : isLarge
                          ? 'flex flex-col justify-between px-3 py-2.5'
                          : 'flex flex-col justify-between px-2 py-1.5'
                    }`}
                    style={{
                      backgroundColor: tileBg,
                      borderColor: tileBorder,
                      color: 'var(--ink-primary)'
                    }}
                  >
                    {isShort ? (
                      <>
                        <span className="min-w-0 truncate font-mono text-[11px] leading-none font-semibold tracking-[-0.01em]">
                          {pos.asset.symbol}
                        </span>
                        {showShortReturn ? (
                          <span className="shrink-0 text-[10.5px] leading-none font-semibold tabular-nums opacity-95">
                            {returnLabel}
                          </span>
                        ) : null}
                      </>
                    ) : isLarge ? (
                      <>
                        <div className="min-w-0">
                          <div className="flex items-baseline justify-between gap-1.5">
                            <span className="truncate font-mono text-[12px] leading-tight font-semibold tracking-[-0.01em]">
                              {pos.asset.symbol}
                            </span>
                            <span className="shrink-0 text-[11.5px] leading-tight font-semibold tabular-nums">
                              {returnLabel}
                            </span>
                          </div>
                          <div className="mt-0.5 truncate text-[11px] leading-tight opacity-85">
                            {displayName}
                          </div>
                        </div>

                        <div className="mt-auto flex flex-wrap items-baseline justify-between gap-1 pt-2 text-[11px] leading-tight tabular-nums opacity-90">
                          <span>
                            {t('insights.weightLabel', { defaultValue: 'Weight' })} {weightLabel}
                          </span>
                          <span className="font-mono font-medium">
                            <MaskedValue
                              value={formatDisplayFromBase(pos.marketValueBaseMinor ?? 0)}
                            />
                          </span>
                        </div>
                      </>
                    ) : isWideMedium ? (
                      <>
                        <div className="flex min-w-0 items-baseline justify-between gap-1.5">
                          <span className="truncate font-mono text-[11.5px] leading-tight font-semibold tracking-[-0.01em]">
                            {pos.asset.symbol}
                          </span>
                          <span className="shrink-0 text-[11px] leading-tight font-semibold tabular-nums">
                            {returnLabel}
                          </span>
                        </div>
                        <div className="flex min-w-0 items-baseline justify-between gap-1.5 text-[10.5px] leading-tight opacity-85">
                          <span className="min-w-0 truncate">{displayName}</span>
                          <span className="shrink-0 tabular-nums">{weightLabel}</span>
                        </div>
                      </>
                    ) : (
                      <>
                        <span className="block truncate font-mono text-[11.5px] leading-tight font-semibold tracking-[-0.01em]">
                          {pos.asset.symbol}
                        </span>
                        <div className="flex min-w-0 items-baseline justify-between gap-1 text-[10.5px] leading-tight tabular-nums opacity-90">
                          <span className="truncate font-medium">
                            {returnLabel !== '--' ? returnLabel : weightLabel}
                          </span>
                          {tileWidthPx >= 106 && returnLabel !== '--' ? (
                            <span className="shrink-0 text-[10px] opacity-80">{weightLabel}</span>
                          ) : null}
                        </div>
                      </>
                    )}
                  </button>
                </div>
              )
            })}
          </div>
        )}
      </section>
    </div>
  )
}
