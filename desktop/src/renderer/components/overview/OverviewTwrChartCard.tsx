import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertTriangle, Camera, GitCompare, Layers, RefreshCw } from 'lucide-react'
import {
  Area,
  CartesianGrid,
  ComposedChart,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis
} from 'recharts'
import { formatMoney, useSystemText } from '@renderer/i18n'
import { formatDate, formatNumber, normalizeLocale } from '@shared/i18n/runtime'
import { localizeBenchmark } from '@shared/engine/analytics'
import { convertMinorCurrency, currencyMinorFactor } from '@shared/engine/money'
import type {
  CurrencyCode,
  DisplayCurrencyCode,
  TwrPoint,
  TwrSeriesResult
} from '@shared/types/domain'
import { Badge } from '../common/Badge'
import { maskAmountText } from '../common/MaskedValue'
import { useAppStore } from '../../stores/useAppStore'

export type TwrRangeKey = '1M' | '3M' | '6M' | '1Y' | 'ALL'
export type ChartMetricMode = 'nav' | 'value'

const RANGE_DAYS: Record<TwrRangeKey, number | null> = {
  '1M': 31,
  '3M': 93,
  '6M': 185,
  '1Y': 366,
  ALL: null
}

function formatConvertedMoney(
  baseMinor: number,
  baseCurrency: CurrencyCode,
  displayCurrency: DisplayCurrencyCode,
  displayFxRateMicros: number,
  options?: { showSign?: boolean; displayFxMissing?: boolean }
): string {
  if (options?.displayFxMissing || baseCurrency === displayCurrency) {
    return formatMoney(baseMinor, baseCurrency, { showSymbol: true, showSign: options?.showSign })
  }
  const converted = convertMinorCurrency(
    baseMinor,
    baseCurrency,
    displayCurrency,
    displayFxRateMicros
  )
  return formatMoney(converted, displayCurrency, { showSymbol: true, showSign: options?.showSign })
}

function formatPct(ratio: number | null, showSign = false): string {
  if (ratio === null || !Number.isFinite(ratio)) return '--'
  const pct = ratio * 100
  const prefix = showSign && pct > 0 ? '+' : ''
  return `${prefix}${pct.toFixed(2)}%`
}

function filterTwrPoints(points: TwrPoint[], range: TwrRangeKey): TwrPoint[] {
  const days = RANGE_DAYS[range]
  if (!days || points.length === 0) return points
  const latest = points[points.length - 1]
  const latestMs = Date.parse(`${latest.snapshotDate}T00:00:00Z`)
  if (!Number.isFinite(latestMs)) return points
  const cutoffMs = latestMs - days * 86_400_000
  return points.filter((p) => {
    const ms = Date.parse(`${p.snapshotDate}T00:00:00Z`)
    return Number.isFinite(ms) && ms >= cutoffMs
  })
}

export interface OverviewTwrChartCardProps {
  effectiveTwr: TwrSeriesResult | null
  baseCurrency: CurrencyCode
  requestedDisplayCurrency: DisplayCurrencyCode
  shownCurrency: CurrencyCode
  displayFxMicros: number
  displayFxMissing: boolean
  chartMode: ChartMetricMode
  onChartModeChange: (mode: ChartMetricMode) => void
  creatingSnapshot: boolean
  onRecordTodaySnapshot: () => void
  onOpenBlendModal: () => void
  onRefreshBenchmarks: () => void
}

export function OverviewTwrChartCard({
  effectiveTwr,
  baseCurrency,
  requestedDisplayCurrency,
  shownCurrency,
  displayFxMicros,
  displayFxMissing,
  chartMode,
  onChartModeChange,
  creatingSnapshot,
  onRecordTodaySnapshot,
  onOpenBlendModal,
  onRefreshBenchmarks
}: OverviewTwrChartCardProps) {
  const { t, i18n } = useTranslation('overview')
  const locale = normalizeLocale(i18n.language)
  const systemText = useSystemText()

  const privacyBlur = useAppStore((s) => s.security.privacyBlur)
  const benchmarks = useAppStore((s) => s.benchmarks)
  const selectedBenchmarkId = useAppStore((s) => s.selectedBenchmarkId)
  const showBuyAndHold = useAppStore((s) => s.showBuyAndHold)
  const benchmarkComparison = useAppStore((s) => s.benchmarkComparison)
  const buyAndHoldComparison = useAppStore((s) => s.buyAndHoldComparison)
  const refreshingBenchmarks = useAppStore((s) => s.refreshingBenchmarks)
  const setSelectedBenchmarkId = useAppStore((s) => s.setSelectedBenchmarkId)
  const setShowBuyAndHold = useAppStore((s) => s.setShowBuyAndHold)

  const [range, setRange] = useState<TwrRangeKey>('3M')

  const chartData = useMemo(() => {
    const rawPoints = effectiveTwr?.points ?? []
    const sliced = filterTwrPoints(rawPoints, range)

    const bmPointMap = new Map(
      (selectedBenchmarkId && benchmarkComparison?.benchmarkId === selectedBenchmarkId
        ? benchmarkComparison.points
        : []
      ).map((pt) => [pt.date, pt])
    )
    const bhPointMap = new Map(
      (showBuyAndHold && buyAndHoldComparison ? buyAndHoldComparison.points : []).map((pt) => [
        pt.date,
        pt
      ])
    )

    const bmStartAnchor =
      benchmarkComparison?.commonStartDate != null
        ? rawPoints.find(
            (p) => p.snapshotDate === benchmarkComparison.commonStartDate && p.navUnit !== null
          )?.navUnit ?? 1
        : 1
    const bhStartAnchor =
      buyAndHoldComparison?.startDate != null
        ? rawPoints.find(
            (p) => p.snapshotDate === buyAndHoldComparison.startDate && p.navUnit !== null
          )?.navUnit ?? 1
        : 1

    return sliced.map((pt) => {
      const displayValMinor =
        displayFxMissing || baseCurrency === requestedDisplayCurrency
          ? pt.netWorthBaseMinor
          : convertMinorCurrency(
              pt.netWorthBaseMinor,
              baseCurrency,
              requestedDisplayCurrency,
              displayFxMicros
            )
      const factor = currencyMinorFactor(shownCurrency)
      const bmPt = bmPointMap.get(pt.snapshotDate)
      const bhPt = bhPointMap.get(pt.snapshotDate)

      return {
        date: pt.snapshotDate,
        shortDate: formatDate(locale, pt.snapshotDate, { month: 'short', day: 'numeric' }),
        nav: pt.navUnit !== null ? Number(pt.navUnit.toFixed(4)) : null,
        benchmarkNav:
          bmPt && bmPt.benchmarkNav !== null
            ? Number((bmPt.benchmarkNav * bmStartAnchor).toFixed(4))
            : null,
        benchmarkRelNav: bmPt?.benchmarkNav ?? null,
        benchmarkExcessBps: bmPt?.excessBps ?? null,
        shadowNav:
          bhPt && bhPt.shadowNav !== null
            ? Number((bhPt.shadowNav * bhStartAnchor).toFixed(4))
            : null,
        shadowRelNav: bhPt?.shadowNav ?? null,
        shadowAlphaBps: bhPt?.alphaBps ?? null,
        dailyReturn: pt.dailyReturn,
        valueMajor: pt.breakReason ? null : displayValMinor / factor,
        netWorthDisplay: formatMoney(displayValMinor, shownCurrency),
        bodCashflowDisplay: formatConvertedMoney(
          pt.bodExternalCashflowBaseMinor,
          baseCurrency,
          requestedDisplayCurrency,
          displayFxMicros,
          { showSign: true, displayFxMissing }
        ),
        breakReason: pt.breakReason
      }
    })
  }, [
    baseCurrency,
    benchmarkComparison,
    buyAndHoldComparison,
    displayFxMicros,
    displayFxMissing,
    effectiveTwr?.points,
    locale,
    range,
    requestedDisplayCurrency,
    selectedBenchmarkId,
    showBuyAndHold,
    shownCurrency
  ])

  const builtinBenchmarks = useMemo(
    () => benchmarks.filter((b) => b.isBuiltin && b.active).map((b) => localizeBenchmark(b, locale)),
    [benchmarks, locale]
  )
  const customBenchmarks = useMemo(
    () => benchmarks.filter((b) => !b.isBuiltin && b.active),
    [benchmarks]
  )
  const selectedBenchmark = builtinBenchmarks.find((b) => b.id === selectedBenchmarkId)
  const benchmarkName = selectedBenchmark?.name ?? benchmarkComparison?.benchmarkName ?? ''

  return (
    <section className="fv-panel px-4 py-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="m-0 text-[13.5px] font-semibold">{t('ov.performance')}</h2>
          <p className="mt-0.5 mb-0 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
            {t('ov.performanceNote')}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="fv-segmented">
            {(['nav', 'value'] as const).map((m) => (
              <button
                key={m}
                type="button"
                aria-pressed={chartMode === m}
                onClick={() => onChartModeChange(m)}
                className="fv-segmented-btn"
              >
                {m === 'nav' ? t('ov.nav') : t('ov.value', { currency: shownCurrency })}
              </button>
            ))}
          </div>

          <div className="fv-segmented">
            {(['1M', '3M', '6M', '1Y', 'ALL'] as const).map((r) => (
              <button
                key={r}
                type="button"
                aria-pressed={range === r}
                onClick={() => setRange(r)}
                className="fv-segmented-btn tabular-nums"
              >
                {t(`ov.range${r}`)}
              </button>
            ))}
          </div>

          <button
            type="button"
            disabled={creatingSnapshot}
            onClick={onRecordTodaySnapshot}
            className="fv-btn !h-7 !text-[12px]"
          >
            <Camera size={13} strokeWidth={1.75} />
            <span>{creatingSnapshot ? t('ov.saving') : t('ov.snapshot')}</span>
          </button>
        </div>
      </div>

      {/* Benchmark Overlay & Buy-and-Hold Controls Strip */}
      <div
        className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t pt-2.5"
        style={{ borderColor: 'var(--border-hairline)' }}
      >
        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
          <select
            aria-label={t('ov.benchmarkSelect')}
            value={selectedBenchmarkId ?? ''}
            onChange={(e) => {
              const nextId = e.target.value || null
              if (nextId && chartMode !== 'nav') onChartModeChange('nav')
              setSelectedBenchmarkId(nextId)
            }}
            className="fv-select !h-7 min-w-[180px] max-w-full !text-[12px]"
          >
            <option value="">{t('ov.benchmarkNone')}</option>
            {builtinBenchmarks.length > 0 ? (
              <optgroup label={t('ov.benchmarkBuiltins')}>
                {builtinBenchmarks.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name} ({b.currency})
                  </option>
                ))}
              </optgroup>
            ) : null}
            {customBenchmarks.length > 0 ? (
              <optgroup label={t('ov.benchmarkCustom')}>
                {customBenchmarks.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name} ({b.currency})
                  </option>
                ))}
              </optgroup>
            ) : null}
          </select>

          <button
            type="button"
            onClick={onOpenBlendModal}
            className="fv-btn !h-7 !px-2.5 !text-[12px]"
          >
            <Layers size={12.5} strokeWidth={1.75} />
            <span>{t('ov.benchmarkAdd')}</span>
          </button>

          <button
            type="button"
            disabled={refreshingBenchmarks}
            onClick={onRefreshBenchmarks}
            className="fv-btn !h-7 !px-2.5 !text-[12px]"
            title={t('ov.benchmarkHint')}
          >
            <RefreshCw
              size={12.5}
              strokeWidth={1.75}
              className={refreshingBenchmarks ? 'fv-spin' : ''}
            />
            <span>{refreshingBenchmarks ? t('ov.benchmarkUpdating') : t('ov.benchmarkSync')}</span>
          </button>

          <button
            type="button"
            aria-pressed={showBuyAndHold}
            onClick={() => {
              const next = !showBuyAndHold
              if (next && chartMode !== 'nav') onChartModeChange('nav')
              setShowBuyAndHold(next)
            }}
            className="inline-flex h-7 items-center gap-1.5 rounded-[6px] border px-2.5 text-[12px] font-medium transition-colors"
            style={{
              backgroundColor: showBuyAndHold ? 'var(--accent-soft)' : 'var(--bg-surface)',
              borderColor: showBuyAndHold ? 'var(--accent-border)' : 'var(--border-strong)',
              color: showBuyAndHold ? 'var(--accent)' : 'var(--ink-secondary)'
            }}
          >
            <GitCompare size={12.5} strokeWidth={1.85} />
            <span>{t('ov.hold')}</span>
          </button>
        </div>

        {/* Active Overlay Alpha Badges */}
        <div className="flex flex-wrap items-center gap-1.5 text-[11.5px] tabular-nums">
          {selectedBenchmarkId && benchmarkComparison ? (
            benchmarkComparison.status === 'ok' && benchmarkComparison.alpha !== null ? (
              <Badge
                tone={
                  benchmarkComparison.alpha > 0
                    ? 'pnl-up'
                    : benchmarkComparison.alpha < 0
                      ? 'pnl-down'
                      : 'neutral'
                }
              >
                {t('ov.alpha', { name: benchmarkName })}{' '}
                {formatPct(benchmarkComparison.alpha, true)}
              </Badge>
            ) : (
              <Badge tone="warn">
                {benchmarkName} ·{' '}
                {benchmarkComparison.statusReason
                  ? systemText(benchmarkComparison.statusReason)
                  : t('ov.benchmarkInsufficient')}
              </Badge>
            )
          ) : null}

          {showBuyAndHold && buyAndHoldComparison ? (
            buyAndHoldComparison.status === 'ok' && buyAndHoldComparison.timingAlpha !== null ? (
              <Badge
                tone={
                  buyAndHoldComparison.timingAlpha > 0
                    ? 'pnl-up'
                    : buyAndHoldComparison.timingAlpha < 0
                      ? 'pnl-down'
                      : 'neutral'
                }
              >
                {t('ov.timing', { alpha: formatPct(buyAndHoldComparison.timingAlpha, true) })}
              </Badge>
            ) : (
              <Badge tone="warn">
                {t('ov.holdReason')}
                {buyAndHoldComparison.statusReason
                  ? systemText(buyAndHoldComparison.statusReason)
                  : t('ov.holdInsufficient')}
              </Badge>
            )
          ) : null}
        </div>
      </div>

      {/* Common Start Date, Gap & License Disclosure Strip */}
      {(selectedBenchmarkId && benchmarkComparison) || (showBuyAndHold && buyAndHoldComparison) ? (
        <div
          className="mt-2 flex flex-col gap-1 rounded-[6px] border px-3 py-2 text-[11.5px]"
          style={{
            backgroundColor: 'var(--bg-subtle)',
            borderColor: 'var(--border-hairline)',
            color: 'var(--ink-secondary)'
          }}
        >
          {selectedBenchmarkId && benchmarkComparison ? (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1.5 font-medium">
                  <span
                    className="inline-block h-0.5 w-3.5 border-t-2 border-dashed"
                    style={{ borderColor: 'var(--chart-benchmark)' }}
                  />
                  {benchmarkName}
                </span>
                <span className="tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                  {t('ov.comparisonStart', { date: benchmarkComparison.commonStartDate ?? '--' })}
                </span>
                {benchmarkComparison.missingDates.length > 0 ? (
                  <Badge tone="warn">
                    {t('ov.comparisonGaps', { days: benchmarkComparison.missingDates.length })}
                  </Badge>
                ) : null}
              </div>
              <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                {selectedBenchmark?.licenseNote ?? benchmarkComparison.licenseNote}
              </span>
            </div>
          ) : null}

          {showBuyAndHold && buyAndHoldComparison ? (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1.5 font-medium">
                  <span
                    className="inline-block h-0.5 w-3.5 border-t-2 border-dotted"
                    style={{ borderColor: 'var(--chart-series-3)' }}
                  />
                  {t('ov.holdFrozen', { total: buyAndHoldComparison.frozenHoldingsCount })}
                </span>
                <span className="tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                  {t('ov.start', { date: buyAndHoldComparison.startDate ?? '--' })}
                </span>
              </div>
              <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                {systemText(buyAndHoldComparison.ruleSummary)}
              </span>
            </div>
          ) : null}
        </div>
      ) : null}

      {effectiveTwr?.hasBreaks ? (
        <div
          className="mt-2.5 flex items-center gap-2 rounded-[6px] border px-3 py-1.5 text-[11.5px]"
          style={{
            backgroundColor: 'var(--status-warn-soft)',
            borderColor: 'var(--status-warn-border)',
            color: 'var(--status-warn)'
          }}
        >
          <AlertTriangle size={13} strokeWidth={1.85} />
          <span>{t('ov.chartGaps')}</span>
        </div>
      ) : null}

      <div className="mt-3 h-[248px] w-full">
        {chartData.length > 0 ? (
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart data={chartData} margin={{ top: 8, right: 12, left: 4, bottom: 2 }}>
              <defs>
                <linearGradient id="fvTwrFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="var(--chart-fill-top)" stopOpacity={1} />
                  <stop offset="100%" stopColor="var(--chart-primary)" stopOpacity={0.01} />
                </linearGradient>
              </defs>
              <CartesianGrid stroke="var(--border-hairline)" strokeDasharray="3 3" vertical={false} />
              <XAxis
                dataKey="shortDate"
                minTickGap={36}
                interval="preserveStartEnd"
                tick={{ fontSize: 11, fill: 'var(--ink-muted)' }}
                axisLine={{ stroke: 'var(--border-hairline)' }}
                tickLine={false}
              />
              <YAxis
                width={68}
                tick={{ fontSize: 11, fill: 'var(--ink-muted)' }}
                axisLine={false}
                tickLine={false}
                domain={['auto', 'auto']}
                tickFormatter={(val: number) =>
                  chartMode === 'nav'
                    ? val.toFixed(3)
                    : maskAmountText(
                        formatNumber(locale, val, { notation: 'compact', maximumFractionDigits: 1 }),
                        privacyBlur
                      )
                }
              />
              <Tooltip
                filterNull={false}
                content={({ active, payload }) => {
                  if (!active || !payload || payload.length === 0) return null
                  const row = payload[0]?.payload as (typeof chartData)[number] | undefined
                  if (!row) return null
                  return (
                    <div
                      className="rounded-[6px] border px-3 py-2 text-[12px] tabular-nums"
                      style={{
                        backgroundColor: 'var(--bg-surface)',
                        borderColor: 'var(--border-strong)',
                        boxShadow: 'var(--shadow-popover)'
                      }}
                    >
                      <div className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                        {formatDate(locale, row.date)}
                      </div>
                      {row.breakReason ? (
                        <div className="mt-1" style={{ color: 'var(--status-warn)' }}>
                          {t('ov.break', {
                            reason: t(`ov.breaks.${row.breakReason}`, {
                              defaultValue: t('ov.breaks.unknown')
                            })
                          })}
                        </div>
                      ) : (
                        <div className="mt-1 flex flex-col gap-0.5">
                          <div>
                            <span style={{ color: 'var(--ink-muted)' }}>{t('ov.navLabel')}</span>
                            <span>{row.nav !== null ? row.nav.toFixed(4) : '--'}</span>
                          </div>
                          <div>
                            <span style={{ color: 'var(--ink-muted)' }}>{t('ov.returnLabel')}</span>
                            <span>{formatPct(row.dailyReturn, true)}</span>
                          </div>
                          {selectedBenchmarkId && row.benchmarkRelNav !== null ? (
                            <div>
                              <span style={{ color: 'var(--ink-muted)' }}>{t('ov.benchmarkNav')}</span>
                              <span>
                                {row.benchmarkRelNav.toFixed(4)}
                                {row.benchmarkExcessBps !== null
                                  ? t('ov.excess', {
                                      sign: row.benchmarkExcessBps >= 0 ? '+' : '',
                                      value: (row.benchmarkExcessBps / 100).toFixed(2)
                                    })
                                  : ''}
                              </span>
                            </div>
                          ) : null}
                          {showBuyAndHold && row.shadowRelNav !== null ? (
                            <div>
                              <span style={{ color: 'var(--ink-muted)' }}>{t('ov.holdNav')}</span>
                              <span>
                                {row.shadowRelNav.toFixed(4)}
                                {row.shadowAlphaBps !== null
                                  ? t('ov.timingReturn', {
                                      sign: row.shadowAlphaBps >= 0 ? '+' : '',
                                      value: (row.shadowAlphaBps / 100).toFixed(2)
                                    })
                                  : ''}
                              </span>
                            </div>
                          ) : null}
                          <div>
                            <span style={{ color: 'var(--ink-muted)' }}>{t('ov.valueLabel')}</span>
                            <span>{maskAmountText(row.netWorthDisplay, privacyBlur)}</span>
                          </div>
                          <div>
                            <span style={{ color: 'var(--ink-muted)' }}>{t('ov.bod')}</span>
                            <span>{maskAmountText(row.bodCashflowDisplay, privacyBlur)}</span>
                          </div>
                        </div>
                      )}
                    </div>
                  )
                }}
              />
              <Area
                type="monotone"
                dataKey={chartMode === 'nav' ? 'nav' : 'valueMajor'}
                stroke="var(--chart-primary)"
                strokeWidth={2}
                fill="url(#fvTwrFill)"
                connectNulls={false}
                isAnimationActive={false}
              />
              {chartMode === 'nav' && selectedBenchmarkId ? (
                <Line
                  type="monotone"
                  dataKey="benchmarkNav"
                  stroke="var(--chart-benchmark)"
                  strokeWidth={1.75}
                  strokeDasharray="5 4"
                  dot={false}
                  connectNulls={false}
                  isAnimationActive={false}
                />
              ) : null}
              {chartMode === 'nav' && showBuyAndHold ? (
                <Line
                  type="monotone"
                  dataKey="shadowNav"
                  stroke="var(--chart-series-3)"
                  strokeWidth={1.75}
                  strokeDasharray="2 3"
                  dot={false}
                  connectNulls={false}
                  isAnimationActive={false}
                />
              ) : null}
            </ComposedChart>
          </ResponsiveContainer>
        ) : (
          <div
            className="flex h-full flex-col items-center justify-center rounded-[6px] border border-dashed text-[12.5px]"
            style={{ borderColor: 'var(--border-strong)', color: 'var(--ink-muted)' }}
          >
            <span>{t('ov.startTracking')}</span>
          </div>
        )}
      </div>
    </section>
  )
}
