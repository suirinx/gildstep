import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Gauge, RefreshCw } from 'lucide-react'
import type {
  FearGreedTrendResult,
  FearGreedZoneId
} from '@shared/schemas/round5PreloadTypes'
import { Badge, type BadgeTone } from '../common/Badge'

export interface FearGreedTrendPanelProps {
  initialTab?: 'current' | 'trend'
  initialTrend?: FearGreedTrendResult | null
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

export function FearGreedTrendPanel({
  initialTab = 'current',
  initialTrend = null
}: FearGreedTrendPanelProps) {
  const { t } = useTranslation('v1')
  const [tab, setTab] = useState<'current' | 'trend'>(initialTab)
  const [trend, setTrend] = useState<FearGreedTrendResult | null>(initialTrend)
  const [loading, setLoading] = useState(false)

  const loadTrend = useCallback(async () => {
    const bridge = typeof window !== 'undefined' ? window.gildstepRound5 : undefined
    if (!bridge || typeof bridge.fetchFearGreedTrend !== 'function') return
    setLoading(true)
    try {
      const res = await bridge.fetchFearGreedTrend({ lookbackDays: 365 })
      if (res && res.ok && res.data) {
        setTrend(res.data)
      }
    } catch {
      // Honest unavailable UI
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!trend) {
      void loadTrend()
    }
  }, [loadTrend, trend])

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
        return '--'
    }
  }

  const score = trend?.currentScore ?? null
  const points = trend?.points ?? []

  // Semi-circle arc gauge angle (-180deg..0deg)
  const needleAngleRad =
    score !== null ? Math.PI + (Math.max(0, Math.min(100, score)) / 100) * Math.PI : Math.PI * 1.5
  const needleX = 110 + Math.cos(needleAngleRad) * 68
  const needleY = 104 + Math.sin(needleAngleRad) * 68

  // 1-Year SVG polyline coordinates
  const svgW = 540
  const svgH = 160
  const linePoints =
    points.length >= 2
      ? points
          .map((pt, idx) => {
            const x = (idx / (points.length - 1)) * svgW
            const y = svgH - (Math.max(0, Math.min(100, pt.score)) / 100) * svgH
            return `${x.toFixed(1)},${y.toFixed(1)}`
          })
          .join(' ')
      : ''

  return (
    <section
      data-testid="fear-greed-trend-panel"
      className="fv-panel flex flex-col gap-3 p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Gauge size={16} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
          <h2 className="m-0 text-[13.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
            {t('r5b45.fearGreed.title')}
          </h2>
        </div>

        <div className="flex items-center gap-1.5">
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

      {tab === 'current' ? (
        score !== null && trend ? (
          <div data-testid="fg-current-gauge" className="flex flex-col items-center gap-2 sm:flex-row sm:justify-between">
            <svg width={220} height={116} viewBox="0 0 220 116" role="img" aria-label={t('r5b45.fearGreed.title')}>
              <path d="M 24 104 A 86 86 0 0 1 196 104" fill="none" stroke="var(--bg-subtle)" strokeWidth={14} strokeLinecap="round" />
              <path d="M 24 104 A 86 86 0 0 1 68 30" fill="none" stroke="#D9534F" strokeWidth={14} strokeLinecap="round" opacity={0.75} />
              <path d="M 68 30 A 86 86 0 0 1 152 30" fill="none" stroke="#D6B872" strokeWidth={14} opacity={0.75} />
              <path d="M 152 30 A 86 86 0 0 1 196 104" fill="none" stroke="#3FA67E" strokeWidth={14} strokeLinecap="round" opacity={0.75} />
              <line x1={110} y1={104} x2={needleX} y2={needleY} stroke="var(--ink-primary)" strokeWidth={2.5} strokeLinecap="round" />
              <circle cx={110} cy={104} r={5} fill="var(--accent)" />
              <text x={110} y={88} textAnchor="middle" fill="var(--ink-primary)" fontSize={22} fontWeight={700} fontFamily="monospace">
                {Math.round(score)}
              </text>
            </svg>

            <div className="flex flex-1 flex-col gap-2">
              <div className="flex items-center gap-2">
                <Badge tone={zoneTone(trend.currentZone)}>{zoneLabel(trend.currentZone)}</Badge>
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
                      {item.val !== null ? Math.round(item.val) : '--'}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        ) : (
          <div data-testid="fg-unavailable-notice" className="text-[12px]" style={{ color: 'var(--ink-muted)' }}>
            {t('r5b45.fearGreed.unavailable')}
          </div>
        )
      ) : points.length >= 2 ? (
        <div data-testid="fg-1y-trend-chart" className="flex flex-col gap-1.5">
          <svg
            viewBox={`0 0 ${svgW} ${svgH}`}
            className="h-[156px] w-full rounded-[6px] border"
            style={{ borderColor: 'var(--border-hairline)' }}
            role="img"
            aria-label={t('r5b45.fearGreed.tabTrend')}
          >
            {/* 5 Shaded Sentiment Zones (0..25 Extreme Fear, 25..45 Fear, 45..55 Neutral, 55..75 Greed, 75..100 Extreme Greed) */}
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
