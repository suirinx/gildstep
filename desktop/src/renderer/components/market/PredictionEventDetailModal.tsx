import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Bookmark, ExternalLink } from 'lucide-react'
import { Dialog } from '../common/Dialog'

export interface PredictionOutcomeLite {
  tokenId: string | null
  label: string
  labelZh?: string
  probabilityBps: number
  change24hBps: number | null
}

export interface PredictionEventLite {
  id: string
  question: string
  questionEn?: string
  questionZh?: string
  category: 'hot' | 'us_economy' | 'stocks_companies' | 'tech'
  deadlineBeijing: string | null
  outcomes: readonly PredictionOutcomeLite[]
  volume24hUsd: number | null
  marketUrl: string
  isBookmarked: boolean
}

export interface PredictionSeriesItem {
  tokenId: string
  label: string
  points: Array<{ timestampUnix: number; probabilityBps: number }>
}

export interface PredictionEventDetailModalProps {
  event: PredictionEventLite | null
  showOriginalEn?: boolean
  onClose: () => void
  onToggleBookmark: (eventId: string) => void
  initialSeries?: readonly PredictionSeriesItem[]
}

const SERIES_COLORS = ['#D6B872', '#75B89A', '#6E9BC4', '#D9866C'] as const

export function PredictionEventDetailModal({
  event,
  showOriginalEn = false,
  onClose,
  onToggleBookmark,
  initialSeries = []
}: PredictionEventDetailModalProps) {
  const { t, i18n } = useTranslation('v1')
  const isZh = i18n.language.toLowerCase().startsWith('zh')
  const [range, setRange] = useState<'1D' | '1W' | '1M' | 'ALL'>('1W')
  const [selectedLabels, setSelectedLabels] = useState<string[]>([])
  const [series, setSeries] = useState<PredictionSeriesItem[]>([...initialSeries])

  useEffect(() => {
    if (!event) return
    setSelectedLabels(event.outcomes.slice(0, 4).map((o) => o.label))
  }, [event])

  const loadHistory = useCallback(async () => {
    if (!event) return
    const bridge = typeof window !== 'undefined' ? window.gildstepRound5 : undefined
    if (!bridge || typeof bridge.fetchPredictionHistory !== 'function') return
    const outcomesInput = event.outcomes
      .filter((o): o is PredictionOutcomeLite & { tokenId: string } => Boolean(o.tokenId))
      .slice(0, 4)
      .map((o) => ({ tokenId: o.tokenId, label: o.label }))
    if (outcomesInput.length === 0) return
    try {
      const res = await bridge.fetchPredictionHistory({
        eventId: event.id,
        range,
        outcomes: outcomesInput
      })
      if (res && res.ok && res.data && Array.isArray(res.data.series)) {
        setSeries(
          res.data.series.map((s) => ({
            tokenId: s.tokenId,
            label: s.label,
            points: s.points.map((p) => ({
              timestampUnix: p.timestampUnix,
              probabilityBps: p.probabilityBps
            }))
          }))
        )
      }
    } catch {
      // Honest empty state
    }
  }, [event, range])

  useEffect(() => {
    if (event && initialSeries.length === 0) {
      void loadHistory()
    }
  }, [event, initialSeries.length, loadHistory])

  if (!event) return null

  const titleText = showOriginalEn
    ? event.questionEn || event.question
    : isZh
      ? event.questionZh || event.question
      : event.questionEn || event.question

  const toggleOutcome = (label: string) => {
    setSelectedLabels((prev) => {
      if (prev.includes(label)) {
        if (prev.length <= 1) return prev
        return prev.filter((l) => l !== label)
      }
      if (prev.length >= 4) return prev
      return [...prev, label]
    })
  }

  const visibleSeries = series.filter((s) => selectedLabels.includes(s.label)).slice(0, 4)
  const svgW = 560
  const svgH = 180

  return (
    <Dialog
      open={Boolean(event)}
      onClose={onClose}
      title={titleText}
      description={event.deadlineBeijing ?? undefined}
      widthClass="max-w-[680px]"
    >
      <div data-testid="prediction-detail-modal" className="flex flex-col gap-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="fv-segmented">
            {(
              [
                { id: '1D', key: 'r5b45.prediction.range1D' },
                { id: '1W', key: 'r5b45.prediction.range1W' },
                { id: '1M', key: 'r5b45.prediction.range1M' },
                { id: 'ALL', key: 'r5b45.prediction.rangeAll' }
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                data-testid={`prediction-range-${opt.id}`}
                data-active={range === opt.id ? 'true' : 'false'}
                onClick={() => setRange(opt.id)}
                className="fv-segmented-btn !h-6 !px-2.5 !text-[11px]"
              >
                {t(opt.key)}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              data-testid="prediction-detail-bookmark-btn"
              onClick={() => onToggleBookmark(event.id)}
              className={`fv-btn !h-7 !px-2.5 !text-[11.5px] ${event.isBookmarked ? 'fv-btn-primary' : ''}`}
            >
              <Bookmark size={12} />
              <span>
                {event.isBookmarked
                  ? t('r5b45.prediction.bookmarkRemove')
                  : t('r5b45.prediction.bookmarkAdd')}
              </span>
            </button>
            <button
              type="button"
              data-testid="prediction-open-official-btn"
              onClick={() => void window.gildstepRound5?.openPublicUrl?.(event.marketUrl)}
              className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
            >
              <ExternalLink size={12} />
              <span>{t('r5b45.prediction.officialLink')}</span>
            </button>
          </div>
        </div>

        {/* 1-4 Colored Outcome Checkboxes */}
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
            {t('r5b45.prediction.compareHint')}
          </span>
          {event.outcomes.slice(0, 4).map((o, idx) => {
            const checked = selectedLabels.includes(o.label)
            const color = SERIES_COLORS[idx % SERIES_COLORS.length]
            return (
              <label
                key={o.label}
                data-testid={`prediction-outcome-check-${idx}`}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11.5px]"
                style={{
                  backgroundColor: checked ? 'var(--bg-subtle)' : 'transparent',
                  borderColor: checked ? color : 'var(--border-hairline)',
                  color: 'var(--ink-primary)'
                }}
              >
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() => toggleOutcome(o.label)}
                  className="h-3 w-3"
                />
                <span className="h-2 w-2 rounded-full" style={{ backgroundColor: color }} />
                <span>{!showOriginalEn && isZh && o.labelZh ? o.labelZh : o.label}</span>
                <span className="font-mono font-semibold">{(o.probabilityBps / 100).toFixed(1)}%</span>
              </label>
            )
          })}
        </div>

        {/* Pure SVG Multi-Series Line Chart */}
        <svg
          data-testid="prediction-detail-svg-chart"
          viewBox={`0 0 ${svgW} ${svgH}`}
          className="h-[180px] w-full rounded-[8px] border"
          style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
          role="img"
          aria-label={titleText}
        >
          {[25, 50, 75].map((pct) => (
            <line
              key={pct}
              x1={0}
              y1={(1 - pct / 100) * svgH}
              x2={svgW}
              y2={(1 - pct / 100) * svgH}
              stroke="var(--border-hairline)"
              strokeDasharray="3 3"
            />
          ))}
          {visibleSeries.map((s, sIdx) => {
            if (s.points.length < 2) return null
            const color = SERIES_COLORS[sIdx % SERIES_COLORS.length]
            const pts = s.points
              .map((pt, i) => {
                const x = (i / (s.points.length - 1)) * svgW
                const y = svgH - (Math.max(0, Math.min(10000, pt.probabilityBps)) / 10000) * svgH
                return `${x.toFixed(1)},${y.toFixed(1)}`
              })
              .join(' ')
            return (
              <polyline
                key={s.label}
                points={pts}
                fill="none"
                stroke={color}
                strokeWidth={2}
                strokeLinejoin="round"
              />
            )
          })}
        </svg>
      </div>
    </Dialog>
  )
}
