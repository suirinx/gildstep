import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Activity, AlertTriangle, Play } from 'lucide-react'
import type { PortfolioRiskBacktestResultDto } from '@shared/schemas/round5PreloadTypes'
import { Badge } from '../common/Badge'

export interface BacktestMetricsView {
  totalReturnBps: number
  annualizedReturnBps: number
  annualizedVolatilityBps: number
  maxDrawdown: { depthBps: number; peakDate: string | null; troughDate: string | null }
  sharpeRatio: number | null
}

export interface BacktestPointView {
  date: string
  portfolioIndex: number
  benchmarkIndex: number | null
}

export interface BacktestResultView {
  mode: 'actual_historical_portfolio' | 'current_weights_simulation'
  isHypotheticalSimulation: boolean
  benchmarkSymbol?: string | null
  benchmarkName?: string | null
  antiLookaheadDisclaimerZh?: string | null
  antiLookaheadDisclaimerEn?: string | null
  series: readonly BacktestPointView[]
  portfolioMetrics: BacktestMetricsView | null
  trackingErrorBps: number | null
  informationRatio: number | null
}

export interface PortfolioRiskBacktestPanelProps {
  initialMode?: 'actual_historical_portfolio' | 'current_weights_simulation'
  initialResult?: BacktestResultView | null
}

function fmtBps(bps: number | null | undefined): string {
  if (bps === null || bps === undefined || !Number.isFinite(bps)) return '--'
  const pct = bps / 100
  return `${pct > 0 ? '+' : ''}${pct.toFixed(2)}%`
}

export function PortfolioRiskBacktestPanel({
  initialMode = 'actual_historical_portfolio',
  initialResult = null
}: PortfolioRiskBacktestPanelProps) {
  const { t, i18n } = useTranslation('v1')
  const isZh = i18n.language.toLowerCase().startsWith('zh')
  const [mode, setMode] = useState<'actual_historical_portfolio' | 'current_weights_simulation'>(
    initialMode
  )
  const [benchmark, setBenchmark] = useState<'^NDX' | '^GSPC' | '000300.SS' | '^HSI'>('^NDX')
  const [result, setResult] = useState<BacktestResultView | null>(initialResult)
  const [running, setRunning] = useState(false)

  const handleRun = async () => {
    const r5 = typeof window !== 'undefined' ? window.gildstepRound5 : undefined
    if (!r5?.runRiskBacktest) return
    setRunning(true)
    try {
      const res = await r5.runRiskBacktest({
        mode,
        benchmarkSymbol: benchmark,
        rebalanceFrequency: 'quarterly'
      })
      if (res && res.ok && res.data) {
        const dto: PortfolioRiskBacktestResultDto = res.data
        setResult(dto)
      }
    } finally {
      setRunning(false)
    }
  }

  const series = result?.series ?? []
  const svgW = 580
  const svgH = 180
  const allVals = series.flatMap((pt) =>
    pt.benchmarkIndex !== null ? [pt.portfolioIndex, pt.benchmarkIndex] : [pt.portfolioIndex]
  )
  const minVal = allVals.length > 0 ? Math.min(...allVals) * 0.98 : 90
  const maxVal = allVals.length > 0 ? Math.max(...allVals) * 1.02 : 110
  const span = Math.max(1, maxVal - minVal)

  const toCoords = (vals: number[]) =>
    vals
      .map((v, i) => {
        const x = vals.length > 1 ? (i / (vals.length - 1)) * svgW : 0
        const y = svgH - ((v - minVal) / span) * svgH
        return `${x.toFixed(1)},${y.toFixed(1)}`
      })
      .join(' ')

  return (
    <section data-testid="portfolio-risk-backtest-panel" className="fv-panel flex flex-col gap-3.5 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Activity size={16} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
          <h2 className="m-0 text-[14px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
            {t('r5b45.riskBacktest.title')}
          </h2>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="fv-segmented">
            <button
              type="button"
              data-testid="risk-mode-actual"
              data-active={mode === 'actual_historical_portfolio' ? 'true' : 'false'}
              onClick={() => setMode('actual_historical_portfolio')}
              className="fv-segmented-btn !h-6 !px-2.5 !text-[11px]"
            >
              {t('r5b45.riskBacktest.modeActual')}
            </button>
            <button
              type="button"
              data-testid="risk-mode-simulated"
              data-active={mode === 'current_weights_simulation' ? 'true' : 'false'}
              onClick={() => setMode('current_weights_simulation')}
              className="fv-segmented-btn !h-6 !px-2.5 !text-[11px]"
            >
              {t('r5b45.riskBacktest.modeSimulated')}
            </button>
          </div>

          <select
            data-testid="risk-benchmark-select"
            value={benchmark}
            onChange={(e) =>
              setBenchmark(e.target.value as '^NDX' | '^GSPC' | '000300.SS' | '^HSI')
            }
            className="fv-select !h-7 !w-auto !text-[11.5px]"
          >
            <option value="^NDX">^NDX</option>
            <option value="^GSPC">^GSPC</option>
            <option value="000300.SS">000300.SS</option>
            <option value="^HSI">^HSI</option>
          </select>

          <button
            type="button"
            data-testid="risk-run-btn"
            disabled={running}
            onClick={() => void handleRun()}
            className="fv-btn fv-btn-primary !h-7 !px-3 !text-[11.5px]"
          >
            <Play size={12} />
            <span>{t('r5b45.riskBacktest.runBtn')}</span>
          </button>
        </div>
      </div>

      {/* Mandatory Anti-Lookahead Disclaimer in Simulated Weights Mode */}
      {mode === 'current_weights_simulation' || result?.isHypotheticalSimulation ? (
        <div
          data-testid="risk-backtest-sim-disclaimer"
          className="flex items-start gap-2 rounded-[7px] border px-3 py-2 text-[11.5px]"
          style={{
            backgroundColor: 'var(--status-warn-soft)',
            borderColor: 'var(--status-warn-border)',
            color: 'var(--status-warn)'
          }}
        >
          <AlertTriangle size={14} className="mt-0.5 shrink-0" />
          <span>
            {(isZh ? result?.antiLookaheadDisclaimerZh : result?.antiLookaheadDisclaimerEn) ||
              t('r5b45.riskBacktest.simDisclaimer')}
          </span>
        </div>
      ) : null}

      {result?.benchmarkSymbol ? (
        <div className="flex flex-wrap items-center gap-2 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
          <Badge tone="neutral">
            <span data-testid="risk-backtest-benchmark-badge">
              {t('r6.riskBacktest.benchmarkBadge', {
                symbol: result.benchmarkSymbol,
                name: result.benchmarkName || result.benchmarkSymbol
              })}
            </span>
          </Badge>
        </div>
      ) : null}

      {result && result.portfolioMetrics ? (
        <div className="flex flex-col gap-3">
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6 font-mono tabular-nums">
            {[
              { id: 'cagr', label: t('r5b45.riskBacktest.metricCagr'), val: fmtBps(result.portfolioMetrics.annualizedReturnBps) },
              { id: 'vol', label: t('r5b45.riskBacktest.metricVol'), val: fmtBps(result.portfolioMetrics.annualizedVolatilityBps) },
              { id: 'maxdd', label: t('r5b45.riskBacktest.metricMaxDd'), val: fmtBps(result.portfolioMetrics.maxDrawdown.depthBps) },
              { id: 'sharpe', label: t('r5b45.riskBacktest.metricSharpe'), val: result.portfolioMetrics.sharpeRatio !== null ? result.portfolioMetrics.sharpeRatio.toFixed(2) : '--' },
              { id: 'te', label: t('r5b45.riskBacktest.metricTe'), val: fmtBps(result.trackingErrorBps) },
              { id: 'ir', label: t('r5b45.riskBacktest.metricIr'), val: result.informationRatio !== null ? result.informationRatio.toFixed(2) : '--' }
            ].map((m) => (
              <div
                key={m.id}
                data-testid={`risk-metric-${m.id}`}
                className="rounded-[7px] border p-2.5"
                style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
              >
                <div className="font-sans text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>{m.label}</div>
                <div className="mt-1 text-[13.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>{m.val}</div>
              </div>
            ))}
          </div>

          {series.length >= 2 ? (
            <svg
              data-testid="risk-backtest-svg"
              viewBox={`0 0 ${svgW} ${svgH}`}
              className="h-[180px] w-full rounded-[8px] border"
              style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
              role="img"
              aria-label={t('r5b45.riskBacktest.title')}
            >
              <polyline
                points={toCoords(series.map((s) => s.portfolioIndex))}
                fill="none"
                stroke="var(--accent)"
                strokeWidth={2.2}
              />
              {series.every((s) => s.benchmarkIndex !== null) ? (
                <polyline
                  points={toCoords(series.map((s) => s.benchmarkIndex!))}
                  fill="none"
                  stroke="var(--ink-muted)"
                  strokeWidth={1.6}
                  strokeDasharray="4 3"
                />
              ) : null}
            </svg>
          ) : null}
        </div>
      ) : (
        <div className="flex items-center justify-between rounded-[8px] border border-dashed px-4 py-6 text-[12px]" style={{ borderColor: 'var(--border-hairline)', color: 'var(--ink-muted)' }}>
          <span>{t('r5b45.riskBacktest.emptyHint')}</span>
          <Badge tone="neutral">{benchmark}</Badge>
        </div>
      )}
    </section>
  )
}
