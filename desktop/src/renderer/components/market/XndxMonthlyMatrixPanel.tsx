import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { BarChart3, RefreshCw } from 'lucide-react'
import type { MonthlyMatrixBenchmarkSymbol } from '@shared/engine/marketIntelligencePack'
import type {
  MonthlyMatrixWindow,
  XndxMatrixBundle,
  XndxMatrixEntry
} from '@shared/schemas/round5PreloadTypes'
import { Badge } from '../common/Badge'

export interface XndxMonthlyMatrixPanelProps {
  initialBundle?: XndxMatrixBundle | null
  initialSymbol?: MonthlyMatrixBenchmarkSymbol
  initialWindow?: MonthlyMatrixWindow
}

const MONTH_COLS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] as const
const SYMBOL_OPTIONS: readonly MonthlyMatrixBenchmarkSymbol[] = ['^NDX', 'QQQ', '^GSPC', '^XNDX'] as const

function fmtPct(bps: number | null | undefined): string {
  if (bps === null || bps === undefined || !Number.isFinite(bps)) return ''
  const pct = bps / 100
  return `${pct > 0 ? '+' : ''}${pct.toFixed(1)}%`
}

function cellBg(bps: number | null | undefined): string {
  if (bps === null || bps === undefined || !Number.isFinite(bps)) return 'transparent'
  const mag = Math.abs(bps)
  const mix = mag >= 600 ? 44 : mag >= 250 ? 30 : 18
  if (bps > 0) return `color-mix(in srgb, var(--heatmap-up-bg) ${mix}%, var(--bg-surface))`
  if (bps < 0) return `color-mix(in srgb, var(--heatmap-down-bg) ${mix}%, var(--bg-surface))`
  return 'var(--bg-subtle)'
}

export function XndxMonthlyMatrixPanel({
  initialBundle = null,
  initialSymbol = '^NDX',
  initialWindow = '10Y'
}: XndxMonthlyMatrixPanelProps) {
  const { t } = useTranslation('v1')
  const [bundle, setBundle] = useState<XndxMatrixBundle | null>(initialBundle)
  const [selectedSymbol, setSelectedSymbol] = useState<MonthlyMatrixBenchmarkSymbol>(
    initialBundle?.primarySymbol ?? initialSymbol
  )
  const [range, setRange] = useState<MonthlyMatrixWindow>(initialBundle?.window ?? initialWindow)
  const [loading, setLoading] = useState(false)

  const loadMatrix = useCallback(
    async (sym: MonthlyMatrixBenchmarkSymbol, win: MonthlyMatrixWindow) => {
      const bridge = typeof window !== 'undefined' ? window.gildstepRound5 : undefined
      if (!bridge || typeof bridge.fetchXndxMatrix !== 'function') return
      setLoading(true)
      try {
        const res = await bridge.fetchXndxMatrix({
          primarySymbol: sym,
          window: win,
          includeComparisons: true
        })
        if (res && res.ok && res.data) {
          setBundle(res.data)
        }
      } catch {
        // Honest unavailable UI below
      } finally {
        setLoading(false)
      }
    },
    []
  )

  useEffect(() => {
    if (!initialBundle) {
      void loadMatrix(selectedSymbol, range)
    }
  }, [initialBundle, loadMatrix, range, selectedSymbol])

  const activeEntry: XndxMatrixEntry | null = useMemo(() => {
    if (!bundle) return null
    if (bundle.primary.symbol === selectedSymbol) return bundle.primary
    const comp = bundle.comparisons.find((c) => c.symbol === selectedSymbol)
    return comp ?? bundle.primary
  }, [bundle, selectedSymbol])

  const visibleRows = useMemo(() => {
    const rows = activeEntry?.matrix?.years ?? []
    const sorted = [...rows].sort((a, b) => b.year - a.year)
    if (range === '5Y') return sorted.slice(0, 5)
    if (range === '10Y') return sorted.slice(0, 10)
    if (range === '20Y') return sorted.slice(0, 20)
    return sorted
  }, [activeEntry, range])

  const monthlyStats = useMemo(() => {
    return MONTH_COLS.map((m) => {
      const vals: number[] = []
      for (const r of visibleRows) {
        const v = r.months[m - 1]
        if (v !== null && v !== undefined && Number.isFinite(v)) vals.push(v)
      }
      vals.sort((a, b) => a - b)
      const count = vals.length
      if (count === 0) {
        return { month: m, count: 0, winRate: null, median: null, mean: null, best: null, worst: null }
      }
      const pos = vals.filter((v) => v > 0).length
      const mean = vals.reduce((a, b) => a + b, 0) / count
      const mid = Math.floor(count / 2)
      const median = count % 2 === 1 ? vals[mid] : (vals[mid - 1] + vals[mid]) / 2
      return {
        month: m,
        count,
        winRate: (pos / count) * 100,
        median,
        mean,
        best: vals[count - 1],
        worst: vals[0]
      }
    })
  }, [visibleRows])

  const methodologyBadgeLabel = (entry: XndxMatrixEntry): string => {
    if (entry.methodology === 'TOTAL_RETURN') return t('r5b45.xndx.totalReturnBadge')
    if (entry.methodology === 'ETF_ADJUSTED_TOTAL_RETURN') return t('r6.xndx.etfAdjustedBadge')
    return t('r5b45.xndx.priceReturnBadge')
  }

  const symbolShortLabel = (sym: MonthlyMatrixBenchmarkSymbol): string => {
    if (sym === '^NDX') return 'NDX'
    if (sym === 'QQQ') return 'QQQ'
    if (sym === '^GSPC') return 'SPX'
    return 'XNDX'
  }

  const currentYear = new Date().getUTCFullYear()
  const hasInsufficientHistory =
    !activeEntry ||
    !activeEntry.matrix ||
    visibleRows.length === 0 ||
    activeEntry.matrix.totalMonthsWithData < 2

  return (
    <section
      data-testid="xndx-monthly-matrix-panel"
      data-symbol={selectedSymbol}
      data-window={range}
      className="fv-panel flex flex-col gap-3 p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <BarChart3 size={16} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
          <h2 className="m-0 text-[14px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
            {t('r5b45.xndx.title')}
          </h2>
          {activeEntry ? (
            <Badge
              tone={
                activeEntry.methodology === 'TOTAL_RETURN' ||
                activeEntry.methodology === 'ETF_ADJUSTED_TOTAL_RETURN'
                  ? 'accent'
                  : 'neutral'
              }
            >
              <span data-testid="xndx-methodology-badge">{methodologyBadgeLabel(activeEntry)}</span>
            </Badge>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* 4-Way Index Switcher: ^NDX (default) | QQQ | ^GSPC | ^XNDX */}
          <div className="fv-segmented">
            {SYMBOL_OPTIONS.map((sym) => (
              <button
                key={sym}
                type="button"
                data-testid={`xndx-sym-${sym}`}
                data-active={selectedSymbol === sym ? 'true' : 'false'}
                onClick={() => {
                  setSelectedSymbol(sym)
                  void loadMatrix(sym, range)
                }}
                className="fv-segmented-btn !h-6 !px-2 font-mono !text-[11px]"
              >
                {symbolShortLabel(sym)}
              </button>
            ))}
          </div>

          {/* Range Window: 5Y | 10Y | 20Y | ALL */}
          <div className="fv-segmented">
            {(
              [
                { id: '5Y', key: 'r5b45.xndx.range5Y' },
                { id: '10Y', key: 'r5b45.xndx.range10Y' },
                { id: '20Y', key: 'r5b45.xndx.range20Y' },
                { id: 'ALL', key: 'r5b45.xndx.rangeAll' }
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                data-testid={`xndx-range-${opt.id}`}
                data-active={range === opt.id ? 'true' : 'false'}
                onClick={() => {
                  setRange(opt.id)
                  void loadMatrix(selectedSymbol, opt.id)
                }}
                className="fv-segmented-btn !h-6 !px-2 !text-[11px]"
              >
                {t(opt.key)}
              </button>
            ))}
          </div>

          <button
            type="button"
            disabled={loading}
            onClick={() => void loadMatrix(selectedSymbol, range)}
            className="fv-icon-btn !h-7 !w-7"
          >
            <RefreshCw size={12.5} className={loading ? 'animate-spin' : ''} />
          </button>
        </div>
      </div>

      {hasInsufficientHistory ? (
        <div
          data-testid="xndx-unavailable-notice"
          className="rounded-[8px] border border-dashed px-4 py-6 text-center text-[12px]"
          style={{ borderColor: 'var(--border-hairline)', color: 'var(--ink-muted)' }}
        >
          {t('r5b45.xndx.unavailable', { symbol: selectedSymbol })}
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          {/* Matrix Table with Sticky Frozen Year + Annual Columns */}
          <div className="overflow-x-auto rounded-[8px] border" style={{ borderColor: 'var(--border-hairline)' }}>
            <table
              data-testid="xndx-matrix-table"
              className="w-full min-w-[780px] border-collapse font-mono text-[11px] tabular-nums"
            >
              <thead>
                <tr className="border-b" style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}>
                  <th
                    data-sticky="left"
                    className="sticky left-0 z-10 w-[64px] px-2.5 py-2 text-left font-sans font-semibold"
                    style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--ink-primary)' }}
                  >
                    {t('r5b45.xndx.colYear')}
                  </th>
                  <th
                    data-sticky="left"
                    className="sticky left-[64px] z-10 w-[78px] border-r px-2.5 py-2 text-right font-sans font-semibold"
                    style={{
                      backgroundColor: 'var(--bg-subtle)',
                      borderColor: 'var(--border-strong)',
                      color: 'var(--ink-primary)'
                    }}
                  >
                    {t('r5b45.xndx.colAnnual')}
                  </th>
                  {MONTH_COLS.map((m) => (
                    <th key={m} className="px-2 py-2 text-right font-medium" style={{ color: 'var(--ink-muted)' }}>
                      M{m}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {visibleRows.map((row) => {
                  const isYtd = row.isYtdInProgress || row.year >= currentYear
                  return (
                    <tr
                      key={row.year}
                      data-testid={`xndx-row-${row.year}`}
                      data-ytd={isYtd ? 'true' : 'false'}
                      className="border-b"
                      style={{
                        borderColor: isYtd ? 'var(--accent-border)' : 'var(--border-hairline)'
                      }}
                    >
                      <td
                        className="sticky left-0 z-10 px-2.5 py-1.5 font-semibold"
                        style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--ink-primary)' }}
                      >
                        {row.year}
                        {isYtd ? (
                          <span className="ml-1 text-[9.5px]" style={{ color: 'var(--accent)' }}>
                            YTD
                          </span>
                        ) : null}
                      </td>
                      <td
                        className="sticky left-[64px] z-10 border-r px-2.5 py-1.5 text-right font-semibold"
                        style={{
                          backgroundColor: cellBg(row.annualReturnBps),
                          borderColor: 'var(--border-strong)',
                          color:
                            (row.annualReturnBps ?? 0) > 0
                              ? 'var(--pnl-up)'
                              : (row.annualReturnBps ?? 0) < 0
                                ? 'var(--pnl-down)'
                                : 'var(--ink-muted)'
                        }}
                      >
                        {fmtPct(row.annualReturnBps) || '—'}
                      </td>
                      {MONTH_COLS.map((m) => {
                        const val = row.months[m - 1]
                        const hasVal = val !== null && val !== undefined && Number.isFinite(val)
                        return (
                          <td
                            key={m}
                            data-testid={`xndx-cell-${row.year}-${m}`}
                            className="px-2 py-1.5 text-right"
                            style={{
                              backgroundColor: hasVal ? cellBg(val) : 'transparent',
                              color: !hasVal
                                ? 'var(--ink-muted)'
                                : val > 0
                                  ? 'var(--pnl-up)'
                                  : val < 0
                                    ? 'var(--pnl-down)'
                                    : 'var(--ink-secondary)'
                            }}
                          >
                            {hasVal ? fmtPct(val) : '—'}
                          </td>
                        )
                      })}
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>

          {/* 6-Row Window-Scoped Monthly Summary Statistics Table */}
          <div data-testid="xndx-stats-table" className="overflow-x-auto rounded-[8px] border" style={{ borderColor: 'var(--border-hairline)' }}>
            <table className="w-full min-w-[780px] border-collapse font-mono text-[11px] tabular-nums">
              <thead>
                <tr className="border-b" style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}>
                  <th className="w-[142px] px-2.5 py-1.5 text-left font-sans font-semibold" style={{ color: 'var(--ink-primary)' }}>
                    {t('r5b45.xndx.statsTitle')} ({range})
                  </th>
                  {MONTH_COLS.map((m) => (
                    <th key={m} className="px-2 py-1.5 text-right" style={{ color: 'var(--ink-muted)' }}>
                      M{m}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {(
                  [
                    { key: 'count', label: t('r5b45.xndx.statSamples'), fmt: (s: (typeof monthlyStats)[number]) => String(s.count) },
                    { key: 'winRate', label: t('r5b45.xndx.statWinRate'), fmt: (s: (typeof monthlyStats)[number]) => (s.winRate !== null ? `${s.winRate.toFixed(0)}%` : '—') },
                    { key: 'median', label: t('r5b45.xndx.statMedian'), fmt: (s: (typeof monthlyStats)[number]) => fmtPct(s.median) || '—' },
                    { key: 'mean', label: t('r5b45.xndx.statMean'), fmt: (s: (typeof monthlyStats)[number]) => fmtPct(s.mean) || '—' },
                    { key: 'best', label: t('r5b45.xndx.statBest'), fmt: (s: (typeof monthlyStats)[number]) => fmtPct(s.best) || '—' },
                    { key: 'worst', label: t('r5b45.xndx.statWorst'), fmt: (s: (typeof monthlyStats)[number]) => fmtPct(s.worst) || '—' }
                  ] as const
                ).map((statRow) => (
                  <tr key={statRow.key} className="border-b last:border-b-0" style={{ borderColor: 'var(--border-hairline)' }}>
                    <td className="px-2.5 py-1.5 font-sans font-medium" style={{ color: 'var(--ink-secondary)' }}>
                      {statRow.label}
                    </td>
                    {monthlyStats.map((s) => (
                      <td key={s.month} className="px-2 py-1.5 text-right" style={{ color: 'var(--ink-primary)' }}>
                        {statRow.fmt(s)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </section>
  )
}
