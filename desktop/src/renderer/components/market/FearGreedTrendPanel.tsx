import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertTriangle, Gauge, Pin, RefreshCw } from 'lucide-react'
import type {
  FearGreedTrendResult,
  FearGreedZoneId,
  UsMarketSentimentCockpitDto,
  UsSentimentDimensionId,
  UsSentimentTone
} from '@shared/schemas/round5PreloadTypes'
import { Badge, type BadgeTone } from '../common/Badge'

export interface FearGreedTrendPanelProps {
  initialTab?: 'current' | 'trend'
  initialTrend?: FearGreedTrendResult | null
  initialCockpit?: UsMarketSentimentCockpitDto | null
  initialDimension?: UsSentimentDimensionId
}

const SENTIMENT_DIMENSION_ORDER: readonly UsSentimentDimensionId[] = [
  'cnn_fear_greed',
  'vix',
  'vix_term',
  'skew',
  'credit_risk',
  'us10y',
  'spx_ma200',
  'crypto_fng'
]

function sentimentToneToBadge(tone: UsSentimentTone): BadgeTone {
  switch (tone) {
    case 'extreme_greed':
    case 'greed':
    case 'calm':
      return 'ok'
    case 'extreme_fear':
    case 'fear':
    case 'danger':
      return 'danger'
    case 'neutral':
    case 'warning':
      return 'warn'
    default:
      return 'neutral'
  }
}

function zoneTone(zone: FearGreedZoneId | null): BadgeTone {
  switch (zone) {
    case 'extreme_greed':
    case 'greed':
      return 'ok'
    case 'extreme_fear':
    case 'fear':
      return 'danger'
    case 'neutral':
      return 'warn'
    default:
      return 'neutral'
  }
}

function formatScore1dp(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—'
  return val.toFixed(1)
}

export function FearGreedTrendPanel({
  initialTab = 'current',
  initialTrend = null,
  initialCockpit = null,
  initialDimension = 'cnn_fear_greed'
}: FearGreedTrendPanelProps) {
  const { t, i18n } = useTranslation('v1')
  const isZh = i18n.language.toLowerCase().startsWith('zh')
  const [tab, setTab] = useState<'current' | 'trend'>(initialTab)
  const [activeDimId, setActiveDimId] = useState<UsSentimentDimensionId>(initialDimension)
  const [trend, setTrend] = useState<FearGreedTrendResult | null>(initialTrend)
  const [cockpit, setCockpit] = useState<UsMarketSentimentCockpitDto | null>(initialCockpit)
  const [loading, setLoading] = useState(false)
  const [hoverIdx, setHoverIdx] = useState<number | null>(null)
  const [pinnedIdx, setPinnedIdx] = useState<number | null>(null)
  const [dimHoverIdx, setDimHoverIdx] = useState<number | null>(null)

  const loadTrend = useCallback(async () => {
    const bridge = typeof window !== 'undefined' ? window.gildstepRound5 : undefined
    if (!bridge) return
    setLoading(true)
    try {
      const [fgRes, cockpitRes] = await Promise.all([
        typeof bridge.fetchFearGreedTrend === 'function'
          ? bridge.fetchFearGreedTrend({ lookbackDays: 365 })
          : Promise.resolve(null),
        typeof bridge.fetchUsSentimentCockpit === 'function'
          ? bridge.fetchUsSentimentCockpit()
          : Promise.resolve(null)
      ])
      if (fgRes && fgRes.ok && fgRes.data) {
        setTrend(fgRes.data)
      }
      if (cockpitRes && cockpitRes.ok && cockpitRes.data) {
        setCockpit(cockpitRes.data)
      }
    } catch {
      // Honest unavailable UI
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!trend && !cockpit) {
      void loadTrend()
    }
  }, [cockpit, loadTrend, trend])

  const zoneLabel = (zone: FearGreedZoneId | null): string => {
    switch (zone) {
      case 'extreme_fear':
        return t('r5b45.fearGreed.zoneExtremeFear')
      case 'fear':
        return t('r5b45.fearGreed.zoneFear')
      case 'neutral':
        return t('r5b45.fearGreed.zoneNeutral')
      case 'greed':
        return t('r5b45.fearGreed.zoneGreed')
      case 'extreme_greed':
        return t('r5b45.fearGreed.zoneExtremeGreed')
      default:
        return '—'
    }
  }

  const score = trend?.currentScore ?? null
  const points = trend?.points ?? []
  const subIndicators = trend?.subIndicators ?? []

  // Active inspected index on 1Y curve (pinned > hovered > latest point)
  const activePointIdx =
    pinnedIdx !== null && pinnedIdx >= 0 && pinnedIdx < points.length
      ? pinnedIdx
      : hoverIdx !== null && hoverIdx >= 0 && hoverIdx < points.length
        ? hoverIdx
        : points.length > 0
          ? points.length - 1
          : null
  const activePoint = activePointIdx !== null ? points[activePointIdx] : null

  // Semi-circle arc gauge angle (-180deg..0deg)
  const needleAngleRad =
    score !== null ? Math.PI + (Math.max(0, Math.min(100, score)) / 100) * Math.PI : Math.PI * 1.5
  const needleX = 110 + Math.cos(needleAngleRad) * 68
  const needleY = 104 + Math.sin(needleAngleRad) * 68

  // 1-Year SVG polyline coordinates
  const svgW = 540
  const svgH = 160
  const xForIdx = (idx: number): number =>
    points.length <= 1 ? svgW / 2 : (idx / (points.length - 1)) * svgW
  const yForScore = (sc: number): number =>
    svgH - (Math.max(0, Math.min(100, sc)) / 100) * svgH

  const linePoints =
    points.length >= 2
      ? points.map((pt, idx) => `${xForIdx(idx).toFixed(1)},${yForScore(pt.score).toFixed(1)}`).join(' ')
      : ''

  const handleChartKeyDown = (e: React.KeyboardEvent<SVGSVGElement>) => {
    if (points.length < 2) return
    const cur = activePointIdx ?? points.length - 1
    if (e.key === 'ArrowLeft') {
      e.preventDefault()
      const next = Math.max(0, cur - 1)
      setPinnedIdx(next)
      setHoverIdx(next)
    } else if (e.key === 'ArrowRight') {
      e.preventDefault()
      const next = Math.min(points.length - 1, cur + 1)
      setPinnedIdx(next)
      setHoverIdx(next)
    } else if (e.key === 'Escape') {
      setPinnedIdx(null)
    }
  }

  const activeDim =
    cockpit?.dimensions.find((d) => d.id === activeDimId) ?? null
  const dimHistory = activeDim?.history ?? []
  const dimActiveIdx =
    dimHoverIdx !== null && dimHoverIdx >= 0 && dimHoverIdx < dimHistory.length
      ? dimHoverIdx
      : dimHistory.length > 0
        ? dimHistory.length - 1
        : null
  const dimActivePt = dimActiveIdx !== null ? dimHistory[dimActiveIdx] : null

  return (
    <section
      data-testid="fear-greed-trend-panel"
      className="fv-panel flex flex-col gap-3 p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Gauge size={16} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
          <h2 className="m-0 text-[13.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
            {t('r7.sentiment.cockpitTitle')}
          </h2>
          {cockpit ? (
            <Badge tone="neutral">
              {t('r7.sentiment.availableSummary', {
                ready: String(cockpit.availableCount),
                total: String(cockpit.totalCount)
              })}
            </Badge>
          ) : null}
          {trend?.isCachedFallback ? (
            <Badge tone="warn">{t('r6.fearGreed.cachedBadge')}</Badge>
          ) : null}
        </div>

        <div className="flex items-center gap-1.5">
          {activeDimId === 'cnn_fear_greed' ? (
            <div className="fv-segmented">
              <button
                type="button"
                data-testid="fg-toggle-current"
                data-active={tab === 'current' ? 'true' : 'false'}
                onClick={() => setTab('current')}
                className="fv-segmented-btn !h-6 !px-2.5 !text-[11px]"
              >
                {t('r5b45.fearGreed.tabCurrent')}
              </button>
              <button
                type="button"
                data-testid="fg-toggle-trend"
                data-active={tab === 'trend' ? 'true' : 'false'}
                onClick={() => setTab('trend')}
                className="fv-segmented-btn !h-6 !px-2.5 !text-[11px]"
              >
                {t('r5b45.fearGreed.tabTrend')}
              </button>
            </div>
          ) : null}
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadTrend()}
            className="fv-icon-btn !h-6 !w-6"
          >
            <RefreshCw size={12} className={loading ? 'animate-spin' : ''} />
          </button>
        </div>
      </div>

      {/* 8-Dimension Horizontal Switcher Pills */}
      <div
        data-testid="sentiment-8dim-tabs"
        className="flex flex-wrap items-center gap-1"
        role="tablist"
      >
        {SENTIMENT_DIMENSION_ORDER.map((dimId) => {
          const active = activeDimId === dimId
          const dimRow = cockpit?.dimensions.find((d) => d.id === dimId)
          return (
            <button
              key={dimId}
              type="button"
              role="tab"
              aria-selected={active}
              data-testid={`sentiment-dim-tab-${dimId}`}
              data-active={active ? 'true' : undefined}
              onClick={() => {
                setActiveDimId(dimId)
                setDimHoverIdx(null)
              }}
              className="inline-flex h-6 items-center gap-1 rounded-full border px-2 text-[11px] font-medium transition-colors"
              style={{
                backgroundColor: active ? 'var(--accent-soft)' : 'var(--bg-subtle)',
                borderColor: active ? 'var(--accent)' : 'var(--border-hairline)',
                color: active ? 'var(--accent)' : 'var(--ink-secondary)'
              }}
            >
              <span>{t(`r7.sentiment.dim_${dimId}`)}</span>
              {dimRow && dimRow.currentValue !== null ? (
                <span className="font-mono text-[10px] tabular-nums opacity-85">
                  {dimRow.currentValue.toFixed(dimRow.unit === '%' || dimRow.unit === 'x' ? 2 : 1)}
                </span>
              ) : null}
            </button>
          )
        })}
      </div>

      {activeDimId !== 'cnn_fear_greed' ? (
        activeDim && activeDim.currentValue !== null ? (() => {
          const vals = dimHistory.map((p) => p.value)
          const minV = vals.length > 0 ? Math.min(...vals) : 0
          const maxV = vals.length > 0 ? Math.max(...vals) : 1
          const span = Math.max(maxV - minV, 1e-6)
          const dx = (i: number) => (dimHistory.length <= 1 ? svgW / 2 : (i / (dimHistory.length - 1)) * svgW)
          const dy = (v: number) => svgH - 12 - ((v - minV) / span) * (svgH - 24)
          const polyPts = dimHistory.map((p, i) => `${dx(i).toFixed(1)},${dy(p.value).toFixed(1)}`).join(' ')
          const isBackwardation = activeDim.id === 'vix_term' && activeDim.currentValue > 1.0
          return (
            <div data-testid={`sentiment-dim-card-${activeDim.id}`} className="flex flex-col gap-2.5">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <div className="flex flex-wrap items-baseline gap-2">
                  <span className="font-mono text-[22px] font-bold tabular-nums" style={{ color: 'var(--ink-primary)' }}>
                    {activeDim.currentValue.toFixed(2)}
                    {activeDim.unit ? <span className="ml-0.5 text-[12px] font-normal">{activeDim.unit}</span> : null}
                  </span>
                  <Badge tone={sentimentToneToBadge(activeDim.tone)}>
                    {isZh ? activeDim.statusLabelZh : activeDim.statusLabelEn}
                  </Badge>
                </div>
                <div className="flex flex-wrap items-center gap-3 font-mono text-[11px] tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                  {activeDim.prevClose !== null ? (
                    <span>{t('r7.sentiment.prevClose')} {activeDim.prevClose.toFixed(2)}</span>
                  ) : null}
                  {activeDim.changePct !== null ? (
                    <span style={{ color: activeDim.changePct >= 0 ? 'var(--pnl-up)' : 'var(--pnl-down)' }}>
                      {activeDim.changePct >= 0 ? '+' : ''}{activeDim.changePct.toFixed(2)}%
                    </span>
                  ) : null}
                  {activeDim.percentile1Y !== null ? (
                    <span>{t('r7.sentiment.percentile1Y')} {activeDim.percentile1Y.toFixed(0)}%</span>
                  ) : null}
                </div>
              </div>

              {isBackwardation ? (
                <div
                  data-testid="sentiment-vix-backwardation-alert"
                  className="flex items-center gap-1.5 rounded-[6px] border px-2.5 py-1.5 text-[11.5px]"
                  style={{
                    backgroundColor: 'var(--status-danger-soft)',
                    borderColor: 'var(--status-danger-border)',
                    color: 'var(--status-danger)'
                  }}
                >
                  <AlertTriangle size={13} />
                  <span>{t('r7.sentiment.backwardationWarning')}</span>
                </div>
              ) : null}

              {dimHistory.length >= 2 ? (
                <div data-testid={`sentiment-dim-curve-${activeDim.id}`} className="flex flex-col gap-1.5">
                  {dimActivePt ? (
                    <div className="flex items-center justify-between rounded-[6px] border px-2.5 py-1 font-mono text-[11px] tabular-nums" style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}>
                      <span style={{ color: 'var(--ink-secondary)' }}>{dimActivePt.date}</span>
                      <span className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                        {dimActivePt.value.toFixed(2)}{activeDim.unit}
                      </span>
                      <span className="font-sans text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
                        {t('r7.sentiment.sourceLabel')}: {activeDim.source}
                      </span>
                    </div>
                  ) : null}
                  <svg
                    viewBox={`0 0 ${svgW} ${svgH}`}
                    className="h-[145px] w-full cursor-crosshair rounded-[6px] border"
                    style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-subtle)' }}
                    onMouseLeave={() => setDimHoverIdx(null)}
                    onMouseMove={(e) => {
                      const rect = e.currentTarget.getBoundingClientRect()
                      if (rect.width <= 0 || dimHistory.length < 2) return
                      const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width))
                      setDimHoverIdx(Math.round(ratio * (dimHistory.length - 1)))
                    }}
                  >
                    <polyline fill="none" stroke="var(--accent)" strokeWidth={1.75} points={polyPts} />
                    {dimActiveIdx !== null && dimActivePt ? (
                      <>
                        <line
                          x1={dx(dimActiveIdx)}
                          x2={dx(dimActiveIdx)}
                          y1={0}
                          y2={svgH}
                          stroke="var(--border-strong)"
                          strokeDasharray="2 2"
                        />
                        <circle
                          cx={dx(dimActiveIdx)}
                          cy={dy(dimActivePt.value)}
                          r={3.5}
                          fill="var(--accent)"
                        />
                      </>
                    ) : null}
                  </svg>
                </div>
              ) : null}
            </div>
          )
        })() : (
          <div data-testid={`sentiment-dim-unavailable-${activeDimId}`} className="rounded-[6px] border border-dashed px-3 py-5 text-center text-[12px]" style={{ borderColor: 'var(--border-hairline)', color: 'var(--ink-muted)' }}>
            {(isZh ? activeDim?.unavailableReasonZh : activeDim?.unavailableReasonEn) ?? t('r7.sentiment.unavailableFallback')}
          </div>
        )
      ) : tab === 'current' ? (
        score !== null && trend ? (
          <div className="flex flex-col gap-3">
            <div data-testid="fg-current-gauge" className="flex flex-col items-center gap-2 sm:flex-row sm:justify-between">
              <svg width={220} height={116} viewBox="0 0 220 116" role="img" aria-label={t('r5b45.fearGreed.title')}>
                <path d="M 24 104 A 86 86 0 0 1 196 104" fill="none" stroke="var(--bg-subtle)" strokeWidth={14} strokeLinecap="round" />
                <path d="M 24 104 A 86 86 0 0 1 68 30" fill="none" stroke="#D9534F" strokeWidth={14} strokeLinecap="round" opacity={0.75} />
                <path d="M 68 30 A 86 86 0 0 1 152 30" fill="none" stroke="#D6B872" strokeWidth={14} opacity={0.75} />
                <path d="M 152 30 A 86 86 0 0 1 196 104" fill="none" stroke="#3FA67E" strokeWidth={14} strokeLinecap="round" opacity={0.75} />
                <line x1={110} y1={104} x2={needleX} y2={needleY} stroke="var(--ink-primary)" strokeWidth={2.5} strokeLinecap="round" />
                <circle cx={110} cy={104} r={5} fill="var(--accent)" />
                <text x={110} y={88} textAnchor="middle" fill="var(--ink-primary)" fontSize={21} fontWeight={700} fontFamily="monospace">
                  {formatScore1dp(score)}
                </text>
              </svg>

              <div className="flex flex-1 flex-col gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone={zoneTone(trend.currentZone)}>{zoneLabel(trend.currentZone)}</Badge>
                  {points.length > 0 ? (
                    <span className="font-mono text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
                      {t('r6.fearGreed.nyMarketDate', { date: points[points.length - 1].date })}
                    </span>
                  ) : null}
                </div>
                <div className="grid grid-cols-2 gap-2 font-mono text-[11.5px] tabular-nums">
                  {[
                    { label: t('r5b45.fearGreed.prevClose'), val: trend.oneDayAgoScore },
                    { label: t('r5b45.fearGreed.oneWeekAgo'), val: trend.oneWeekAgoScore },
                    { label: t('r5b45.fearGreed.oneMonthAgo'), val: trend.oneMonthAgoScore },
                    { label: t('r5b45.fearGreed.oneYearAgo'), val: trend.oneYearAgoScore }
                  ].map((item) => (
                    <div
                      key={item.label}
                      className="flex items-center justify-between rounded-[6px] border px-2 py-1"
                      style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
                    >
                      <span className="font-sans text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
                        {item.label}
                      </span>
                      <span className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                        {formatScore1dp(item.val)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            {subIndicators.length > 0 ? (
              <div data-testid="fg-sub-indicators" className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                {subIndicators.map((sub) => (
                  <div
                    key={sub.id}
                    className="flex items-center justify-between gap-2 rounded-[6px] border px-2.5 py-1.5 text-[11px]"
                    style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
                  >
                    <span className="truncate" style={{ color: 'var(--ink-secondary)' }}>
                      {isZh ? sub.nameZh : sub.nameEn}
                    </span>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <span className="font-mono font-semibold tabular-nums" style={{ color: 'var(--ink-primary)' }}>
                        {formatScore1dp(sub.score)}
                      </span>
                      {sub.zone ? <Badge tone={zoneTone(sub.zone)}>{zoneLabel(sub.zone)}</Badge> : null}
                    </div>
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        ) : (
          <div data-testid="fg-unavailable-notice" className="text-[12px]" style={{ color: 'var(--ink-muted)' }}>
            {t('r5b45.fearGreed.unavailable')}
          </div>
        )
      ) : points.length >= 2 ? (
        <div data-testid="fg-1y-trend-chart" className="flex flex-col gap-2">
          {/* Interactive Hover / Keyboard / Click-to-Pin Readout */}
          {activePoint ? (
            <div
              data-testid="fg-trend-crosshair-readout"
              className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] border px-2.5 py-1.5 text-[11.5px]"
              style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
            >
              <div className="flex items-center gap-2 font-mono tabular-nums">
                <span style={{ color: 'var(--ink-secondary)' }}>{activePoint.date}</span>
                <span className="font-bold" style={{ color: 'var(--ink-primary)' }}>
                  {formatScore1dp(activePoint.score)}
                </span>
                <Badge tone={zoneTone(activePoint.zone)}>{zoneLabel(activePoint.zone)}</Badge>
              </div>
              <div className="flex items-center gap-1.5 text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
                {pinnedIdx !== null ? (
                  <button
                    type="button"
                    data-testid="fg-unpin-btn"
                    onClick={() => setPinnedIdx(null)}
                    className="inline-flex items-center gap-1 font-medium"
                    style={{ color: 'var(--accent)' }}
                  >
                    <Pin size={10.5} />
                    <span>{t('r6.fearGreed.pinnedClear')}</span>
                  </button>
                ) : (
                  <span>{t('r6.fearGreed.scrubHint')}</span>
                )}
              </div>
            </div>
          ) : null}

          <svg
            data-testid="fg-1y-trend-svg"
            tabIndex={0}
            viewBox={`0 0 ${svgW} ${svgH}`}
            className="h-[160px] w-full cursor-crosshair rounded-[6px] border focus:outline-none focus:ring-1"
            style={{ borderColor: 'var(--border-hairline)' }}
            role="img"
            aria-label={t('r5b45.fearGreed.tabTrend')}
            onKeyDown={handleChartKeyDown}
            onMouseLeave={() => setHoverIdx(null)}
            onMouseMove={(e) => {
              const rect = e.currentTarget.getBoundingClientRect()
              if (rect.width <= 0 || points.length < 2) return
              const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width))
              const idx = Math.round(ratio * (points.length - 1))
              setHoverIdx(idx)
            }}
            onClick={() => {
              if (hoverIdx !== null) {
                setPinnedIdx((prev) => (prev === hoverIdx ? null : hoverIdx))
              }
            }}
          >
            {/* 5 Shaded Sentiment Zones */}
            <rect x={0} y={0} width={svgW} height={svgH * 0.25} fill="#3FA67E" opacity={0.14} />
            <rect x={0} y={svgH * 0.25} width={svgW} height={svgH * 0.2} fill="#75B89A" opacity={0.1} />
            <rect x={0} y={svgH * 0.45} width={svgW} height={svgH * 0.1} fill="#D6B872" opacity={0.1} />
            <rect x={0} y={svgH * 0.55} width={svgW} height={svgH * 0.2} fill="#E08E5C" opacity={0.1} />
            <rect x={0} y={svgH * 0.75} width={svgW} height={svgH * 0.25} fill="#D9534F" opacity={0.14} />
            <polyline
              points={linePoints}
              fill="none"
              stroke="var(--accent)"
              strokeWidth={2}
              strokeLinejoin="round"
            />
            {activePointIdx !== null && activePoint ? (
              <g pointerEvents="none">
                <line
                  x1={xForIdx(activePointIdx)}
                  x2={xForIdx(activePointIdx)}
                  y1={0}
                  y2={svgH}
                  stroke="var(--ink-secondary)"
                  strokeDasharray="3 3"
                  strokeWidth={1}
                />
                <circle
                  cx={xForIdx(activePointIdx)}
                  cy={yForScore(activePoint.score)}
                  r={4.2}
                  fill="var(--accent)"
                  stroke="var(--bg-surface)"
                  strokeWidth={1.5}
                />
              </g>
            ) : null}
          </svg>
          <div className="flex items-center justify-between font-mono text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
            <span>{points[0].date}</span>
            <span>{points[points.length - 1].date}</span>
          </div>
        </div>
      ) : (
        <div data-testid="fg-trend-empty" className="text-[12px]" style={{ color: 'var(--ink-muted)' }}>
          {t('r5b45.fearGreed.unavailable')}
        </div>
      )}
    </section>
  )
}
