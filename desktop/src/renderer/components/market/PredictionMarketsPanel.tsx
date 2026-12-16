import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Bookmark, RefreshCw, Sparkles } from 'lucide-react'
import { Badge } from '../common/Badge'
import {
  PredictionEventDetailModal,
  type PredictionEventLite,
  type PredictionSeriesItem
} from './PredictionEventDetailModal'

type PredictionCategoryFilter = 'hot' | 'us_economy' | 'stocks_companies' | 'tech' | 'bookmarked'

export interface PredictionMarketsPanelProps {
  initialEvents?: readonly PredictionEventLite[]
  initialDetailEvent?: PredictionEventLite | null
  initialDetailSeries?: readonly PredictionSeriesItem[]
}

function fmtUsdVol(vol: number | null): string {
  if (vol === null || !Number.isFinite(vol) || vol <= 0) return '--'
  if (vol >= 1e6) return `$${(vol / 1e6).toFixed(1)}M`
  if (vol >= 1e3) return `$${(vol / 1e3).toFixed(0)}K`
  return `$${vol.toFixed(0)}`
}

export function PredictionMarketsPanel({
  initialEvents,
  initialDetailEvent = null,
  initialDetailSeries = []
}: PredictionMarketsPanelProps) {
  const { t } = useTranslation('v1')
  const [category, setCategory] = useState<PredictionCategoryFilter>('hot')
  const [events, setEvents] = useState<PredictionEventLite[]>(() =>
    initialEvents ? [...initialEvents] : []
  )
  const [loading, setLoading] = useState(false)
  const [unavailable, setUnavailable] = useState(false)
  const [detailEvent, setDetailEvent] = useState<PredictionEventLite | null>(initialDetailEvent)

  const loadList = useCallback(async (cat: PredictionCategoryFilter) => {
    const bridge = typeof window !== 'undefined' ? window.gildstepRound5 : undefined
    if (!bridge || typeof bridge.fetchPredictionList !== 'function') {
      setUnavailable(true)
      return
    }
    setLoading(true)
    try {
      const res = await bridge.fetchPredictionList({
        category: cat === 'bookmarked' ? 'hot' : cat,
        bookmarkedOnly: cat === 'bookmarked',
        limit: 16
      })
      if (res && res.ok && res.data && typeof res.data === 'object') {
        const d = res.data as { events?: PredictionEventLite[]; credibility?: { dataQuality?: string } }
        const list = Array.isArray(d.events) ? d.events : []
        setEvents(list)
        setUnavailable(list.length === 0 && d.credibility?.dataQuality === 'UNAVAILABLE')
      } else {
        setUnavailable(true)
      }
    } catch {
      setUnavailable(true)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!initialEvents) {
      void loadList(category)
    }
  }, [category, initialEvents, loadList])

  const handleToggleBookmark = async (eventId: string) => {
    setEvents((prev) =>
      prev.map((ev) => (ev.id === eventId ? { ...ev, isBookmarked: !ev.isBookmarked } : ev))
    )
    setDetailEvent((prev) =>
      prev && prev.id === eventId ? { ...prev, isBookmarked: !prev.isBookmarked } : prev
    )
    const bridge = typeof window !== 'undefined' ? window.gildstepRound5 : undefined
    if (bridge?.togglePredictionBookmark) {
      await bridge.togglePredictionBookmark({ eventId })
    }
  }

  const displayedEvents =
    category === 'bookmarked' ? events.filter((e) => e.isBookmarked) : events

  return (
    <section data-testid="prediction-markets-panel" className="fv-panel flex flex-col gap-3.5 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="m-0 flex items-center gap-2 text-[14px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
            <Sparkles size={16} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
            <span>{t('r5b45.prediction.title')}</span>
          </h2>
          <p className="mt-0.5 mb-0 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
            {t('r5b45.prediction.subtitle')}
          </p>
        </div>

        <button
          type="button"
          data-testid="prediction-retry-btn"
          disabled={loading}
          onClick={() => void loadList(category)}
          className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
        >
          <RefreshCw size={12} className={loading ? 'animate-spin' : ''} />
          <span>{t('r5b45.prediction.retryBtn')}</span>
        </button>
      </div>

      {/* Category Pills + Bookmarked */}
      <div className="fv-segmented flex-wrap self-start">
        {(
          [
            { id: 'hot', key: 'r5b45.prediction.catHot' },
            { id: 'us_economy', key: 'r5b45.prediction.catUsEconomy' },
            { id: 'stocks_companies', key: 'r5b45.prediction.catStocks' },
            { id: 'tech', key: 'r5b45.prediction.catTech' },
            { id: 'bookmarked', key: 'r5b45.prediction.catBookmarked' }
          ] as const
        ).map((cat) => (
          <button
            key={cat.id}
            type="button"
            data-testid={`prediction-cat-${cat.id}`}
            data-active={category === cat.id ? 'true' : 'false'}
            onClick={() => setCategory(cat.id)}
            className="fv-segmented-btn !h-6 !px-2.5 !text-[11.5px]"
          >
            {t(cat.key)}
          </button>
        ))}
      </div>

      {unavailable && displayedEvents.length === 0 ? (
        <div
          data-testid="prediction-unavailable-notice"
          className="rounded-[8px] border border-dashed px-4 py-6 text-center text-[12px]"
          style={{ borderColor: 'var(--border-hairline)', color: 'var(--ink-muted)' }}
        >
          {t('r5b45.prediction.unavailable')}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {displayedEvents.map((ev) => (
            <div
              key={ev.id}
              data-testid={`prediction-card-${ev.id}`}
              className="flex flex-col justify-between gap-2.5 rounded-[8px] border p-3.5"
              style={{
                backgroundColor: 'var(--bg-subtle)',
                borderColor: 'var(--border-hairline)'
              }}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="text-[13px] font-semibold leading-snug" style={{ color: 'var(--ink-primary)' }}>
                  {ev.question}
                </div>
                <button
                  type="button"
                  data-testid={`prediction-bookmark-${ev.id}`}
                  onClick={() => void handleToggleBookmark(ev.id)}
                  className="fv-icon-btn !h-6 !w-6 shrink-0"
                  aria-pressed={ev.isBookmarked}
                >
                  <Bookmark size={12.5} style={{ color: ev.isBookmarked ? 'var(--accent)' : 'var(--ink-muted)' }} />
                </button>
              </div>

              {/* Top 3 Outcomes w/ Implied % + 24h Shift */}
              <div className="flex flex-col gap-1.5">
                {ev.outcomes.slice(0, 3).map((out) => (
                  <div key={out.label} className="flex items-center justify-between gap-2 text-[12px] tabular-nums">
                    <span className="truncate" style={{ color: 'var(--ink-secondary)' }}>
                      {out.label}
                    </span>
                    <div className="flex shrink-0 items-center gap-2 font-mono">
                      <span className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                        {(out.probabilityBps / 100).toFixed(1)}%
                      </span>
                      {out.change24hBps !== null ? (
                        <span
                          className="text-[10.5px]"
                          style={{
                            color: out.change24hBps >= 0 ? 'var(--pnl-up)' : 'var(--pnl-down)'
                          }}
                        >
                          {out.change24hBps > 0 ? '+' : ''}
                          {(out.change24hBps / 100).toFixed(1)}%
                        </span>
                      ) : null}
                    </div>
                  </div>
                ))}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-2 text-[11px]" style={{ borderColor: 'var(--border-hairline)', color: 'var(--ink-muted)' }}>
                <div className="flex items-center gap-2">
                  {ev.deadlineBeijing ? <span>{ev.deadlineBeijing}</span> : null}
                  <Badge tone="neutral">
                    {t('r5b45.prediction.vol24h')} {fmtUsdVol(ev.volume24hUsd)}
                  </Badge>
                </div>
                <button
                  type="button"
                  data-testid={`prediction-open-detail-${ev.id}`}
                  onClick={() => setDetailEvent(ev)}
                  className="fv-btn !h-6 !px-2 !text-[11px]"
                >
                  {t('r5b45.prediction.openDetail')}
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      <PredictionEventDetailModal
        event={detailEvent}
        onClose={() => setDetailEvent(null)}
        onToggleBookmark={(id) => void handleToggleBookmark(id)}
        initialSeries={initialDetailSeries}
      />
    </section>
  )
}
