import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { BarChart3, Clock, Flame, TrendingDown } from 'lucide-react'
import type { CurrencyCode } from '@shared/types/domain'
import { formatMoney } from '../../i18n'
import { Badge, type BadgeTone } from '../common/Badge'
import { MaskedValue } from '../common/MaskedValue'

export type HeatmapSessionMode = 'current' | 'last_close'
export type HeatmapMetricMode = 'daily' | 'cumulative'
export type HeatmapScopeMode = 'direct' | 'lookthrough' | 'market_sectors'
export type MarketRegionCode = 'CN' | 'HK' | 'US' | 'JP' | 'KR'
export type MarketSessionPhase =
  | 'pre_market'
  | 'open'
  | 'lunch_break'
  | 'after_hours'
  | 'closed'
  | 'weekend'

export interface HeatmapTileItem {
  symbol: string
  name: string
  scope: HeatmapScopeMode
  marketValueMinor: number
  currency?: CurrencyCode
  weightBps: number
  dailyChangeBps: number
  lastCloseChangeBps: number
  cumulativeReturnBps: number
  viaFunds?: readonly string[]
}

export interface IndexDrawdownItem {
  symbol: string
  name: string
  priceLabel: string
  dailyChangeBps: number
  drawdownFromPeakBps: number
}

export interface MarketSessionStatusItem {
  region: MarketRegionCode
  phase: MarketSessionPhase
  localTimeLabel: string
  timezone: string
  isTradingOpen: boolean
  holidayNoteKey: string | null
}

export interface PortfolioHeatmapPanelProps {
  tiles: readonly HeatmapTileItem[]
  sectorTiles: readonly HeatmapTileItem[]
  indices: readonly IndexDrawdownItem[]
  marketSessions: readonly MarketSessionStatusItem[]
  privacyBlur: boolean
  onSelectSymbol?: (symbol: string) => void
  baseCurrency?: CurrencyCode
  initialScope?: HeatmapScopeMode
}

function formatBpsPct(bps: number): string {
  const pct = bps / 100
  return `${pct > 0 ? '+' : ''}${pct.toFixed(2)}%`
}

function tileSurfaceStyle(changeBps: number): {
  bg: string
  border: string
  accentText: string
} {
  if (changeBps === 0) {
    return {
      bg: 'var(--bg-subtle)',
      border: 'var(--border-hairline)',
      accentText: 'var(--ink-secondary)'
    }
  }
  const abs = Math.abs(changeBps)
  const isUp = changeBps > 0
  const baseColor = isUp ? 'var(--pnl-up)' : 'var(--pnl-down)'
  const mixPct = abs >= 300 ? 22 : abs >= 120 ? 15 : 9
  const borderPct = abs >= 300 ? 52 : abs >= 120 ? 38 : 26
  return {
    bg: `color-mix(in srgb, ${baseColor} ${mixPct}%, var(--bg-surface))`,
    border: `color-mix(in srgb, ${baseColor} ${borderPct}%, var(--border-hairline))`,
    accentText: baseColor
  }
}

function phaseTone(phase: MarketSessionPhase): BadgeTone {
  switch (phase) {
    case 'open':
      return 'ok'
    case 'pre_market':
    case 'after_hours':
    case 'lunch_break':
      return 'warn'
    case 'closed':
    case 'weekend':
      return 'neutral'
  }
}

export function PortfolioHeatmapPanel({
  tiles,
  sectorTiles,
  indices,
  marketSessions,
  privacyBlur,
  onSelectSymbol,
  baseCurrency = 'CNY',
  initialScope = 'direct'
}: PortfolioHeatmapPanelProps) {
  const { t } = useTranslation('v1')
  const [sessionMode, setSessionMode] = useState<HeatmapSessionMode>('current')
  const [metricMode, setMetricMode] = useState<HeatmapMetricMode>('daily')
  const [scopeMode, setScopeMode] = useState<HeatmapScopeMode>(initialScope)

  const visibleTiles = useMemo(() => {
    if (scopeMode === 'market_sectors') return sectorTiles
    return tiles.filter((tile) => tile.scope === scopeMode)
  }, [tiles, sectorTiles, scopeMode])

  const phaseLabel = (phase: MarketSessionPhase): string => {
    switch (phase) {
      case 'open':
        return t('v1:wavec.heatmap.phaseOpen', { defaultValue: 'Open' })
      case 'pre_market':
        return t('v1:wavec.heatmap.phasePreMarket', { defaultValue: 'Pre' })
      case 'lunch_break':
        return t('v1:wavec.heatmap.phaseLunch', { defaultValue: 'Break' })
      case 'after_hours':
        return t('v1:wavec.heatmap.phaseAfterHours', { defaultValue: 'After' })
      case 'closed':
        return t('v1:wavec.heatmap.phaseClosed', { defaultValue: 'Closed' })
      case 'weekend':
        return t('v1:wavec.heatmap.phaseWeekend', { defaultValue: 'Weekend' })
    }
  }

  return (
    <section
      data-testid="portfolio-heatmap-panel"
      className="fv-panel flex flex-col gap-3.5 p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Flame size={16} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
          <h3
            className="m-0 text-[14px] font-semibold tracking-[-0.01em]"
            style={{ color: 'var(--ink-primary)' }}
          >
            {t('v1:wavec.heatmap.title', {
              defaultValue: 'Portfolio Heatmap & Global Index Drawdown'
            })}
          </h3>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {marketSessions.map((ms) => (
            <Badge
              key={ms.region}
              tone={phaseTone(ms.phase)}
              className="font-mono-num"
            >
              <Clock size={10} strokeWidth={1.9} />
              <span>{ms.region}</span>
              <span>{phaseLabel(ms.phase)}</span>
              <span>{ms.localTimeLabel}</span>
            </Badge>
          ))}
        </div>
      </div>

      {indices.length > 0 ? (
        <div
          data-testid="index-drawdown-strip"
          className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5"
        >
          {indices.map((idx) => (
            <div
              key={idx.symbol}
              data-testid={`index-drawdown-card-${idx.symbol}`}
              className="flex flex-col gap-1 rounded-[var(--radius-sm)] border px-3 py-2"
              style={{
                backgroundColor: 'var(--bg-subtle)',
                borderColor: 'var(--border-hairline)'
              }}
            >
              <div className="flex items-center justify-between gap-1">
                <span
                  className="truncate text-[11.5px] font-semibold"
                  style={{ color: 'var(--ink-primary)' }}
                >
                  {idx.name}
                </span>
                <span
                  className="font-mono-num tabular-nums text-[11px] font-medium"
                  style={{
                    color:
                      idx.dailyChangeBps >= 0 ? 'var(--pnl-up)' : 'var(--pnl-down)'
                  }}
                >
                  {formatBpsPct(idx.dailyChangeBps)}
                </span>
              </div>
              <div className="flex items-baseline justify-between gap-1">
                <span
                  className="font-mono-num tabular-nums text-[12px]"
                  style={{ color: 'var(--ink-secondary)' }}
                >
                  {idx.priceLabel}
                </span>
                <span
                  className="inline-flex items-center gap-0.5 font-mono-num tabular-nums text-[10.5px]"
                  style={{ color: 'var(--ink-muted)' }}
                >
                  <TrendingDown size={10} strokeWidth={1.85} />
                  <span>
                    {t('v1:wavec.heatmap.fromPeak', {
                      defaultValue: 'Peak {{pct}}',
                      pct: formatBpsPct(idx.drawdownFromPeakBps)
                    })}
                  </span>
                </span>
              </div>
            </div>
          ))}
        </div>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          role="group"
          aria-label={t('v1:wavec.heatmap.scopeAria', { defaultValue: 'Heatmap scope' })}
          className="fv-segmented"
        >
          <button
            type="button"
            data-testid="heatmap-scope-direct"
            aria-pressed={scopeMode === 'direct'}
            data-active={scopeMode === 'direct'}
            onClick={() => setScopeMode('direct')}
            className="fv-segmented-btn"
          >
            {t('v1:wavec.heatmap.scopeDirect', { defaultValue: 'Direct Holdings' })}
          </button>
          <button
            type="button"
            data-testid="heatmap-scope-lookthrough"
            aria-pressed={scopeMode === 'lookthrough'}
            data-active={scopeMode === 'lookthrough'}
            onClick={() => setScopeMode('lookthrough')}
            className="fv-segmented-btn"
          >
            {t('v1:wavec.heatmap.scopeLookthrough', { defaultValue: 'Lookthrough' })}
          </button>
          <button
            type="button"
            data-testid="heatmap-scope-market_sectors"
            aria-pressed={scopeMode === 'market_sectors'}
            data-active={scopeMode === 'market_sectors'}
            onClick={() => setScopeMode('market_sectors')}
            className="fv-segmented-btn"
          >
            {t('v1:wavec.heatmap.scopeSectors', { defaultValue: 'Market Sectors' })}
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            role="group"
            aria-label={t('v1:wavec.heatmap.sessionAria', { defaultValue: 'Session mode' })}
            className="fv-segmented"
          >
            <button
              type="button"
              data-testid="heatmap-session-current"
              aria-pressed={sessionMode === 'current'}
              data-active={sessionMode === 'current'}
              onClick={() => setSessionMode('current')}
              className="fv-segmented-btn"
            >
              {t('v1:wavec.heatmap.sessionCurrent', { defaultValue: 'Current' })}
            </button>
            <button
              type="button"
              data-testid="heatmap-session-last_close"
              aria-pressed={sessionMode === 'last_close'}
              data-active={sessionMode === 'last_close'}
              onClick={() => setSessionMode('last_close')}
              className="fv-segmented-btn"
            >
              {t('v1:wavec.heatmap.sessionLastClose', { defaultValue: 'Last Close' })}
            </button>
          </div>

          <div
            role="group"
            aria-label={t('v1:wavec.heatmap.metricAria', { defaultValue: 'Metric mode' })}
            className="fv-segmented"
          >
            <button
              type="button"
              data-testid="heatmap-metric-daily"
              aria-pressed={metricMode === 'daily'}
              data-active={metricMode === 'daily'}
              onClick={() => setMetricMode('daily')}
              className="fv-segmented-btn"
            >
              {t('v1:wavec.heatmap.metricDaily', { defaultValue: 'Daily %' })}
            </button>
            <button
              type="button"
              data-testid="heatmap-metric-cumulative"
              aria-pressed={metricMode === 'cumulative'}
              data-active={metricMode === 'cumulative'}
              onClick={() => setMetricMode('cumulative')}
              className="fv-segmented-btn"
            >
              {t('v1:wavec.heatmap.metricCumulative', { defaultValue: 'Cumulative %' })}
            </button>
          </div>
        </div>
      </div>

      {visibleTiles.length === 0 ? (
        <div
          className="flex items-center justify-center gap-2 rounded-[var(--radius-sm)] border px-4 py-8 text-[12.5px]"
          style={{
            backgroundColor: 'var(--bg-subtle)',
            borderColor: 'var(--border-hairline)',
            color: 'var(--ink-muted)'
          }}
        >
          <BarChart3 size={15} strokeWidth={1.8} />
          <span>
            {t('v1:wavec.heatmap.emptyTiles', {
              defaultValue: 'No tiles available for this scope yet.'
            })}
          </span>
        </div>
      ) : (
        <div
          data-testid="heatmap-tile-grid"
          className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4"
        >
          {visibleTiles.map((tile) => {
            const activeBps =
              metricMode === 'cumulative'
                ? tile.cumulativeReturnBps
                : sessionMode === 'last_close'
                  ? tile.lastCloseChangeBps
                  : tile.dailyChangeBps
            const surface = tileSurfaceStyle(activeBps)
            const weightSpanClass = tile.weightBps >= 2200 ? 'sm:col-span-2' : ''
            const amountText = formatMoney(
              tile.marketValueMinor,
              tile.currency ?? baseCurrency
            )

            return (
              <button
                key={`${tile.scope}-${tile.symbol}`}
                type="button"
                data-testid={`heatmap-tile-${tile.symbol}`}
                onClick={() => onSelectSymbol?.(tile.symbol)}
                className={`flex min-h-[92px] flex-col justify-between rounded-[var(--radius-sm)] border p-3 text-left transition-transform hover:scale-[1.01] ${weightSpanClass}`}
                style={{
                  backgroundColor: surface.bg,
                  borderColor: surface.border
                }}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div
                      className="font-mono-num truncate text-[12.5px] font-semibold"
                      style={{ color: 'var(--ink-primary)' }}
                    >
                      {tile.symbol}
                    </div>
                    <div
                      className="truncate text-[11px]"
                      style={{ color: 'var(--ink-secondary)' }}
                    >
                      {tile.name}
                    </div>
                  </div>
                  <span
                    className="shrink-0 font-mono-num tabular-nums text-[13.5px] font-semibold"
                    style={{ color: surface.accentText }}
                  >
                    {formatBpsPct(activeBps)}
                  </span>
                </div>

                <div className="mt-2 flex items-end justify-between gap-2 text-[11px]">
                  <span
                    className="font-mono-num tabular-nums"
                    style={{ color: 'var(--ink-primary)' }}
                  >
                    <MaskedValue value={amountText} forceMask={privacyBlur} />
                  </span>
                  <span
                    className="font-mono-num tabular-nums"
                    style={{ color: 'var(--ink-muted)' }}
                  >
                    {(tile.weightBps / 100).toFixed(1)}%
                  </span>
                </div>
              </button>
            )
          })}
        </div>
      )}
    </section>
  )
}
