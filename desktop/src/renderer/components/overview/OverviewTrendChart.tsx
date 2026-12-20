import { useTranslation } from 'react-i18next'
import {
  Area,
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis
} from 'recharts'
import { formatDate, formatNumber, type AppLocale } from '@shared/i18n/runtime'
import { maskAmountText } from '../common/MaskedValue'

export interface OverviewChartDatum {
  date: string
  shortDate: string
  nav: number | null
  navReturnPct: number | null
  dailyReturn: number | null
  valueMajor: number | null
  netWorthDisplay: string
  breakReason: string | null
  benchmarkNav: number | null
  benchmarkRelNav: number | null
  benchmarkReturnPct: number | null
  benchmarkExcessBps: number | null
}

export interface OverviewTrendChartProps {
  chartData: OverviewChartDatum[]
  chartMode: 'nav' | 'value'
  useSimplePctAxis: boolean
  isSimpleMode: boolean
  selectedBenchmarkId: string | null
  locale: AppLocale
  privacyBlur: boolean
}

function formatPct(ratio: number | null, showSign = false): string {
  if (ratio === null || !Number.isFinite(ratio)) return '--'
  const pct = ratio * 100
  const prefix = showSign && pct > 0 ? '+' : ''
  return `${prefix}${pct.toFixed(2)}%`
}

export function OverviewTrendChart({
  chartData,
  chartMode,
  useSimplePctAxis,
  isSimpleMode,
  selectedBenchmarkId,
  locale,
  privacyBlur
}: OverviewTrendChartProps) {
  const { t } = useTranslation('overview')

  return (
    <ResponsiveContainer width="100%" height="100%">
      <ComposedChart data={chartData} margin={{ top: 8, right: 8, left: 2, bottom: 2 }}>
        <defs>
          <linearGradient id="fvN1NavAreaFill" x1="0" y1="0" x2="0" y2="1">
            <stop
              offset="0%"
              style={{
                stopColor: 'var(--chart-fill-top, var(--accent-soft))',
                stopOpacity: 1
              }}
            />
            <stop
              offset="100%"
              style={{
                stopColor: 'var(--chart-primary, var(--accent))',
                stopOpacity: 0
              }}
            />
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
          width={64}
          tick={{ fontSize: 11, fill: 'var(--ink-muted)' }}
          axisLine={false}
          tickLine={false}
          domain={['auto', 'auto']}
          tickFormatter={(val: number) => {
            if (chartMode === 'nav') {
              if (useSimplePctAxis) {
                if (!Number.isFinite(val)) return '--'
                const normalized = Math.abs(val) < 0.005 ? 0 : val
                const prefix = normalized > 0 ? '+' : ''
                return `${prefix}${normalized.toFixed(1)}%`
              }
              return val.toFixed(3)
            }
            return maskAmountText(
              formatNumber(locale, val, {
                notation: 'compact',
                maximumFractionDigits: 1
              }),
              privacyBlur
            )
          }}
        />
        {useSimplePctAxis ? (
          <ReferenceLine y={0} stroke="var(--border-strong)" strokeDasharray="3 3" />
        ) : null}
        <Tooltip
          filterNull={false}
          content={({ active, payload }) => {
            if (!active || !payload || payload.length === 0) return null
            const row = payload[0]?.payload as OverviewChartDatum | undefined
            if (!row) return null
            return (
              <div
                className="rounded-[8px] border px-3 py-2 text-[12px] tabular-nums"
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
                      <span style={{ color: 'var(--ink-muted)' }}>
                        {useSimplePctAxis
                          ? t('ov.simple.cumReturnLabel', {
                              defaultValue: 'Cumulative return '
                            })
                          : isSimpleMode
                            ? t('ov.simple.navLabel', {
                                defaultValue: 'Return index '
                              })
                            : t('ov.navLabel')}
                      </span>
                      <span>
                        {useSimplePctAxis
                          ? row.navReturnPct !== null
                            ? `${row.navReturnPct > 0 ? '+' : ''}${row.navReturnPct.toFixed(2)}%`
                            : '--'
                          : row.nav !== null
                            ? row.nav.toFixed(4)
                            : '--'}
                      </span>
                    </div>
                    <div>
                      <span style={{ color: 'var(--ink-muted)' }}>{t('ov.returnLabel')}</span>
                      <span>{formatPct(row.dailyReturn, true)}</span>
                    </div>
                    {selectedBenchmarkId && row.benchmarkRelNav !== null ? (
                      <div>
                        <span style={{ color: 'var(--ink-muted)' }}>
                          {useSimplePctAxis
                            ? t('ov.simple.benchmarkReturnLabel', {
                                defaultValue: 'Benchmark return '
                              })
                            : t('ov.benchmarkNav')}
                        </span>
                        <span>
                          {useSimplePctAxis && row.benchmarkReturnPct !== null
                            ? `${row.benchmarkReturnPct > 0 ? '+' : ''}${row.benchmarkReturnPct.toFixed(2)}%`
                            : row.benchmarkRelNav.toFixed(4)}
                          {row.benchmarkExcessBps !== null
                            ? t('ov.excess', {
                                sign: row.benchmarkExcessBps >= 0 ? '+' : '',
                                value: (row.benchmarkExcessBps / 100).toFixed(2)
                              })
                            : ''}
                        </span>
                      </div>
                    ) : null}
                    <div>
                      <span style={{ color: 'var(--ink-muted)' }}>
                        {isSimpleMode
                          ? t('ov.simple.valueLabel', {
                              defaultValue: 'Total assets '
                            })
                          : t('ov.valueLabel')}
                      </span>
                      <span>{maskAmountText(row.netWorthDisplay, privacyBlur)}</span>
                    </div>
                  </div>
                )}
              </div>
            )
          }}
        />
        <Area
          type="monotone"
          dataKey={
            chartMode === 'nav'
              ? useSimplePctAxis
                ? 'navReturnPct'
                : 'nav'
              : 'valueMajor'
          }
          stroke="var(--chart-primary, var(--accent))"
          strokeWidth={2}
          fill="url(#fvN1NavAreaFill)"
          connectNulls={false}
          isAnimationActive={false}
        />
        {chartMode === 'nav' && selectedBenchmarkId ? (
          <Line
            type="monotone"
            dataKey={useSimplePctAxis ? 'benchmarkReturnPct' : 'benchmarkNav'}
            stroke="var(--chart-benchmark, var(--ink-muted))"
            strokeWidth={1.6}
            strokeDasharray="5 4"
            dot={false}
            connectNulls={false}
            isAnimationActive={false}
          />
        ) : null}
      </ComposedChart>
    </ResponsiveContainer>
  )
}
