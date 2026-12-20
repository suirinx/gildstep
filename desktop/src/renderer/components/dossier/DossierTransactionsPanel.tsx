import { useEffect, useMemo, useState } from 'react'
import { AlertTriangle, BookOpen, Calendar, SlidersHorizontal } from 'lucide-react'
import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceDot,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis
} from 'recharts'
import type { AssetReviewDrawerData, AssetReviewTradeMarker } from '@shared/types/domain'
import { useTranslation } from 'react-i18next'
import { PRICE_SCALE } from '@shared/engine/money'
import {
  formatDate,
  formatMoney,
  formatPrice,
  formatQuantity,
  type AppLocale
} from '@shared/i18n/runtime'
import { useLedgerText } from '../../i18n'
import { Badge } from '../common/Badge'
import { MaskedValue, maskAmountText } from '../common/MaskedValue'
import { formatPriceTick, MARKER_META } from './dossierHelpers'

export interface DossierTransactionsPanelProps {
  locale: AppLocale
  reviewData: AssetReviewDrawerData | null
  isLoading: boolean
  privacyBlur: boolean
  onToggleSplitAdjusted: () => void
  quoteSource: (source: string) => string
}

export function DossierTransactionsPanel({
  locale,
  reviewData,
  isLoading,
  privacyBlur,
  onToggleSplitAdjusted,
  quoteSource
}: DossierTransactionsPanelProps) {
  const { t } = useTranslation('entryDialogs')
  const ledgerText = useLedgerText()
  const [selectedEventId, setSelectedEventId] = useState<string | null>(null)

  // Auto-select latest trade marker (preferring one with a journal) whenever review data loads
  useEffect(() => {
    if (!reviewData || reviewData.tradeMarkers.length === 0) {
      setSelectedEventId(null)
      return
    }
    const ordered = [...reviewData.tradeMarkers].sort((a, b) =>
      b.eventDate.localeCompare(a.eventDate)
    )
    const withJournal = ordered.find((m) => m.journal !== null)
    setSelectedEventId((withJournal ?? ordered[0]).eventId)
  }, [reviewData])

  const chartData = useMemo(() => {
    if (!reviewData) return []
    const markersByDate = new Map<string, AssetReviewTradeMarker[]>()
    for (const m of reviewData.tradeMarkers) {
      const list = markersByDate.get(m.eventDate) ?? []
      list.push(m)
      markersByDate.set(m.eventDate, list)
    }

    return reviewData.priceSeries.map((pt) => ({
      date: pt.date,
      price: pt.priceScaled / PRICE_SCALE,
      priceScaled: pt.priceScaled,
      source: pt.source,
      isManual: pt.isManual,
      markers: markersByDate.get(pt.date) ?? []
    }))
  }, [reviewData])

  const priceByDate = useMemo(() => {
    const map = new Map<string, number>()
    for (const pt of chartData) map.set(pt.date, pt.price)
    return map
  }, [chartData])

  const plottableMarkers = useMemo(() => {
    if (!reviewData) return []
    return reviewData.tradeMarkers
      .map((m) => {
        const seriesPrice = priceByDate.get(m.eventDate)
        const fallbackPrice =
          m.unitPriceScaled !== null && m.unitPriceScaled > 0
            ? m.unitPriceScaled / PRICE_SCALE
            : null
        const y = seriesPrice ?? fallbackPrice
        if (y === null || !priceByDate.has(m.eventDate)) return null
        return { marker: m, x: m.eventDate, y }
      })
      .filter(
        (item): item is { marker: AssetReviewTradeMarker; x: string; y: number } => item !== null
      )
  }, [reviewData, priceByDate])

  const orderedTimeline = useMemo(
    () =>
      [...(reviewData?.tradeMarkers ?? [])].sort((a, b) => b.eventDate.localeCompare(a.eventDate)),
    [reviewData?.tradeMarkers]
  )

  const selectedMarker = useMemo(
    () => orderedTimeline.find((m) => m.eventId === selectedEventId) ?? orderedTimeline[0] ?? null,
    [orderedTimeline, selectedEventId]
  )

  const missingDates = (limit: number) => {
    const dates = reviewData?.missingPriceDates ?? []
    const preview = dates
      .slice(0, limit)
      .map((date) => formatDate(locale, date))
      .join(' · ')
    return dates.length > limit ? preview + ' …' : preview
  }

  if (!reviewData) {
    return (
      <div
        className="rounded-[6px] border border-dashed p-6 text-center text-[12.5px]"
        style={{ borderColor: 'var(--border-strong)', color: 'var(--ink-muted)' }}
      >
        {t('review.noData')}
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-4">
      {/* Split-adjusted status & toggle bar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge tone={reviewData.splitAdjusted ? 'accent' : 'neutral'}>
            {reviewData.splitAdjusted ? t('review.adjusted') : t('review.original')}
          </Badge>
        </div>
        <button
          type="button"
          disabled={isLoading}
          onClick={onToggleSplitAdjusted}
          className="fv-btn !h-7 !px-2 !text-[11.5px]"
          title={t('review.toggle')}
        >
          <SlidersHorizontal size={12} strokeWidth={1.75} />
          <span>
            {reviewData.splitAdjusted ? t('review.showOriginal') : t('review.showAdjusted')}
          </span>
        </button>
      </div>

      {/* Missing Price Observations Notice */}
      {reviewData.missingPriceDates.length > 0 ? (
        <div
          className="flex items-start gap-2 rounded-[6px] border px-3 py-2 text-[11.5px]"
          style={{
            backgroundColor: 'var(--status-warn-soft)',
            borderColor: 'var(--status-warn-border)',
            color: 'var(--status-warn)'
          }}
        >
          <AlertTriangle size={14} strokeWidth={1.85} className="mt-0.5 shrink-0" />
          <div>
            <span className="font-medium">
              {t('review.missing', { total: reviewData.missingPriceDates.length })}
            </span>
            <span className="ml-1 font-mono">{missingDates(6)}</span>
          </div>
        </div>
      ) : null}

      {/* Price Curve & Interactive Trade Markers */}
      <div
        className="rounded-[6px] border p-3.5"
        style={{
          borderColor: 'var(--border-hairline)',
          backgroundColor: 'var(--bg-canvas)'
        }}
      >
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-[11.5px]">
          <span className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
            {t('review.chart', {
              total: reviewData.priceSeries.length,
              currency: reviewData.currency
            })}
          </span>
          <div className="flex flex-wrap items-center gap-2.5" style={{ color: 'var(--ink-muted)' }}>
            <span className="inline-flex items-center gap-1">
              <span
                className="inline-block h-2 w-2 rounded-full"
                style={{ backgroundColor: 'var(--pnl-up)' }}
              />
              {t('holdings:event.BUY')}
            </span>
            <span className="inline-flex items-center gap-1">
              <span
                className="inline-block h-2 w-2 rounded-full"
                style={{ backgroundColor: 'var(--pnl-down)' }}
              />
              {t('holdings:event.SELL')}
            </span>
            <span className="inline-flex items-center gap-1">
              <span
                className="inline-block h-2 w-2 rounded-full"
                style={{ backgroundColor: 'var(--accent)' }}
              />
              {t('review.dividends')}
            </span>
            <span className="inline-flex items-center gap-1">
              <span
                className="inline-block h-2 w-2 rounded-full"
                style={{ backgroundColor: 'var(--status-warn)' }}
              />
              {t('holdings:event.SPLIT')}
            </span>
          </div>
        </div>

        <div className="h-[240px] w-full">
          {chartData.length > 0 ? (
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={chartData} margin={{ top: 10, right: 12, left: 4, bottom: 2 }}>
                <CartesianGrid
                  stroke="var(--border-hairline)"
                  strokeDasharray="3 3"
                  vertical={false}
                />
                <XAxis
                  dataKey="date"
                  minTickGap={34}
                  interval="preserveStartEnd"
                  tickFormatter={(d: string) =>
                    formatDate(locale, d, { month: 'short', day: 'numeric' })
                  }
                  tick={{ fontSize: 11, fill: 'var(--ink-muted)' }}
                  axisLine={{ stroke: 'var(--border-hairline)' }}
                  tickLine={false}
                />
                <YAxis
                  width={108}
                  domain={['auto', 'auto']}
                  tick={{ fontSize: 11, fill: 'var(--ink-muted)' }}
                  axisLine={false}
                  tickLine={false}
                  tickFormatter={(val: number) =>
                    maskAmountText(
                      `${reviewData.currency} ${formatPriceTick(locale, val)}`,
                      privacyBlur
                    )
                  }
                />
                <Tooltip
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
                        <div className="font-semibold">{formatDate(locale, row.date)}</div>
                        <div className="mt-1 flex flex-col gap-0.5">
                          <div>
                            <span style={{ color: 'var(--ink-muted)' }}>{t('review.price')}</span>{' '}
                            <span>
                              {maskAmountText(
                                formatPrice(locale, row.priceScaled, reviewData.currency, 2),
                                privacyBlur
                              )}
                            </span>
                          </div>
                          <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                            {t('review.source', {
                              source: row.isManual
                                ? t('holdings:source.manual')
                                : quoteSource(row.source)
                            })}
                          </div>
                          {row.markers.length > 0 ? (
                            <div
                              className="mt-1 border-t pt-1"
                              style={{ borderColor: 'var(--border-hairline)' }}
                            >
                              {row.markers.map((m) => (
                                <div key={m.eventId} className="text-[11.5px]">
                                  <strong>{t(`holdings:event.${m.eventType}`)}</strong>{' '}
                                  {maskAmountText(
                                    formatMoney(locale, m.amountMinor, m.currency),
                                    privacyBlur
                                  )}
                                </div>
                              ))}
                            </div>
                          ) : null}
                        </div>
                      </div>
                    )
                  }}
                />
                <Line
                  type="monotone"
                  dataKey="price"
                  stroke="var(--accent)"
                  strokeWidth={1.75}
                  dot={false}
                  activeDot={{ r: 4, strokeWidth: 0, fill: 'var(--accent)' }}
                  isAnimationActive={false}
                />
                {plottableMarkers.map(({ marker, x, y }) => {
                  const meta = MARKER_META[marker.eventType]
                  const isSelected = selectedMarker?.eventId === marker.eventId
                  return (
                    <ReferenceDot
                      key={marker.eventId}
                      x={x}
                      y={y}
                      r={isSelected ? 6.5 : 4.5}
                      fill={meta?.dotColor ?? 'var(--accent)'}
                      stroke="var(--bg-surface)"
                      strokeWidth={isSelected ? 2.5 : 1.5}
                      style={{ cursor: 'pointer' }}
                      onClick={() => setSelectedEventId(marker.eventId)}
                    />
                  )
                })}
              </LineChart>
            </ResponsiveContainer>
          ) : (
            <div
              className="flex h-full flex-col items-center justify-center gap-1 text-center text-[12px]"
              style={{ color: 'var(--ink-muted)' }}
            >
              <span>{t('review.noData')}</span>
              {reviewData.missingPriceDates.length > 0 ? (
                <span className="font-mono text-[11px]">
                  {t('review.missingDates', { dates: missingDates(5) })}
                </span>
              ) : null}
            </div>
          )}
        </div>
      </div>

      {/* Linked Trade Journal Inspection Card */}
      <div
        className="rounded-[6px] border p-3.5"
        style={{
          borderColor: 'var(--border-hairline)',
          backgroundColor: 'var(--bg-surface)'
        }}
      >
        <div className="mb-2 flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <BookOpen size={14} strokeWidth={1.75} style={{ color: 'var(--accent)' }} />
            <span className="text-[12.5px] font-semibold">{t('review.journal')}</span>
          </div>
          {selectedMarker ? (
            <Badge tone={MARKER_META[selectedMarker.eventType]?.tone ?? 'neutral'}>
              {formatDate(locale, selectedMarker.eventDate)} ·{' '}
              {t(`holdings:event.${selectedMarker.eventType}`)}
            </Badge>
          ) : null}
        </div>

        {!selectedMarker ? (
          <div className="text-[12px]" style={{ color: 'var(--ink-muted)' }}>
            {t('review.noTrades')}
          </div>
        ) : selectedMarker.journal ? (
          <div className="flex flex-col gap-2 text-[12px]">
            <div className="flex flex-wrap items-center gap-1.5">
              {selectedMarker.journal.strategyTag ? (
                <Badge tone="accent">
                  {t('review.strategy', {
                    tag: ledgerText(selectedMarker.journal.strategyTag)
                  })}
                </Badge>
              ) : null}
              {selectedMarker.journal.emotionTag ? (
                <Badge tone="neutral">
                  {t('review.emotion', {
                    tag: ledgerText(selectedMarker.journal.emotionTag)
                  })}
                </Badge>
              ) : null}
              {selectedMarker.journal.targetPriceScaled !== null ? (
                <Badge tone="ok">
                  {t('review.target')}{' '}
                  <MaskedValue
                    forceMask={privacyBlur}
                    value={formatPrice(
                      locale,
                      selectedMarker.journal.targetPriceScaled,
                      selectedMarker.currency,
                      2
                    )}
                  />
                </Badge>
              ) : null}
              {selectedMarker.journal.stopLossPriceScaled !== null ? (
                <Badge tone="danger">
                  {t('review.stopLoss')}{' '}
                  <MaskedValue
                    forceMask={privacyBlur}
                    value={formatPrice(
                      locale,
                      selectedMarker.journal.stopLossPriceScaled,
                      selectedMarker.currency,
                      2
                    )}
                  />
                </Badge>
              ) : null}
            </div>

            {selectedMarker.journal.thesis ? (
              <div>
                <div className="text-[11px] font-medium" style={{ color: 'var(--ink-muted)' }}>
                  {t('review.thesis')}
                </div>
                <p className="mt-0.5 mb-0 whitespace-pre-wrap leading-relaxed">
                  <MaskedValue
                    forceMask={privacyBlur}
                    value={ledgerText(selectedMarker.journal.thesis)}
                  />
                </p>
              </div>
            ) : null}

            {selectedMarker.journal.reviewNotes ? (
              <div
                className="rounded-[5px] border px-2.5 py-2"
                style={{
                  borderColor: 'var(--border-hairline)',
                  backgroundColor: 'var(--bg-subtle)'
                }}
              >
                <div className="text-[11px] font-medium" style={{ color: 'var(--ink-muted)' }}>
                  {t('review.reviewNotes')}
                </div>
                <p className="mt-0.5 mb-0 whitespace-pre-wrap leading-relaxed">
                  <MaskedValue
                    forceMask={privacyBlur}
                    value={ledgerText(selectedMarker.journal.reviewNotes)}
                  />
                </p>
              </div>
            ) : null}
          </div>
        ) : (
          <div className="text-[12px]" style={{ color: 'var(--ink-muted)' }}>
            {t('review.noNote', { date: formatDate(locale, selectedMarker.eventDate) })}
          </div>
        )}
      </div>

      {/* Chronological Trade & Journal Timeline */}
      <div>
        <div className="mb-2 flex items-center justify-between text-[12.5px] font-semibold">
          <span className="inline-flex items-center gap-1.5">
            <Calendar size={13.5} strokeWidth={1.75} style={{ color: 'var(--ink-muted)' }} />
            <span>{t('review.timeline', { total: orderedTimeline.length })}</span>
          </span>
          <span className="text-[11px] font-normal" style={{ color: 'var(--ink-muted)' }}>
            {t('review.timelineHint')}
          </span>
        </div>

        {orderedTimeline.length === 0 ? (
          <div
            className="rounded-[6px] border border-dashed px-4 py-5 text-center text-[12px]"
            style={{ borderColor: 'var(--border-strong)', color: 'var(--ink-muted)' }}
          >
            {t('review.emptyTimeline')}
          </div>
        ) : (
          <div
            className="divide-y overflow-hidden rounded-[6px] border"
            style={{ borderColor: 'var(--border-hairline)' }}
          >
            {orderedTimeline.map((m) => {
              const meta = MARKER_META[m.eventType]
              const isSelected = selectedMarker?.eventId === m.eventId
              return (
                <button
                  key={m.eventId}
                  type="button"
                  onClick={() => setSelectedEventId(m.eventId)}
                  className="flex w-full items-start justify-between gap-3 px-3.5 py-2.5 text-left text-[12px] transition-colors"
                  style={{
                    backgroundColor: isSelected ? 'var(--accent-soft)' : 'var(--bg-surface)'
                  }}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className="font-mono text-[11.5px] tabular-nums"
                        style={{ color: 'var(--ink-secondary)' }}
                      >
                        {formatDate(locale, m.eventDate)}
                      </span>
                      <Badge tone={meta?.tone ?? 'neutral'}>
                        {t(`holdings:event.${m.eventType}`)}
                      </Badge>
                      {m.journal ? <Badge tone="accent">{t('review.notes')}</Badge> : null}
                    </div>
                    {m.journal?.thesis ? (
                      <div
                        className="mt-1 truncate text-[11.5px]"
                        style={{ color: 'var(--ink-secondary)' }}
                      >
                        <MaskedValue forceMask={privacyBlur} value={ledgerText(m.journal.thesis)} />
                      </div>
                    ) : null}
                  </div>

                  <div className="shrink-0 text-right tabular-nums whitespace-nowrap">
                    <div className="font-semibold">
                      <MaskedValue
                        forceMask={privacyBlur}
                        value={formatMoney(locale, m.amountMinor, m.currency)}
                      />
                    </div>
                    <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                      {t('trade.quantity')}{' '}
                      <MaskedValue
                        forceMask={privacyBlur}
                        value={formatQuantity(locale, m.quantityScaled)}
                      />
                      {m.unitPriceScaled !== null ? (
                        <>
                          {' '}
                          · {t('review.unitPrice')}{' '}
                          <MaskedValue
                            forceMask={privacyBlur}
                            value={formatPrice(locale, m.unitPriceScaled, m.currency, 2)}
                          />
                        </>
                      ) : null}
                    </div>
                  </div>
                </button>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
