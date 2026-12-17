import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertTriangle, Calendar, Download, Filter, RefreshCw, Sparkles } from 'lucide-react'
import { Badge, type BadgeTone } from '../common/Badge'

export type MarketCalendarEventKind =
  | 'earnings'
  | 'dividend'
  | 'ex_dividend'
  | 'macro'
  | 'holiday'
  | 'ipo'
  | 'fund_report'

export type CalendarDataQuality =
  | 'CONFIRMED'
  | 'REALTIME_ESTIMATE'
  | 'DELAYED'
  | 'CACHED'
  | 'PARTIAL'
  | 'UNAVAILABLE'

export interface MarketCalendarEventItem {
  id: string
  title: string
  date: string
  startTimeUtc?: string
  endTimeUtc?: string
  session?: 'BMO' | 'AMC' | 'TBD' | 'EXACT' | null
  beijingTimeDisplay?: string | null
  isIcsEligible?: boolean
  marketCapUsd?: number | null
  importance?: 'high' | 'medium' | 'low'
  isHeldRelated?: boolean
  matchedHeldFundNames?: readonly string[]
  kind: MarketCalendarEventKind
  market?: string
  symbol?: string
  description?: string
  source?: string
  verified?: boolean
  dataQuality?: CalendarDataQuality
}

export interface FundDisclosureLite {
  fundCode: string
  fundName: string
  holdings: ReadonlyArray<{ symbol: string; name?: string; weightBps: number }>
}

export type CalendarCategoryFilter = 'all' | 'macro' | 'earnings'

export interface MarketCalendarRelatedPanelProps {
  events: readonly MarketCalendarEventItem[]
  directSymbols: readonly string[]
  fundDisclosures: readonly FundDisclosureLite[]
  onExportIcs?: (
    icsContent: string,
    exportedEvents: readonly MarketCalendarEventItem[]
  ) => void
  initialRelatedOnly?: boolean
  initialCategory?: CalendarCategoryFilter
  loading?: boolean
  dataQuality?: CalendarDataQuality
  unavailableReason?: string | null
  onRetry?: () => void
}

/**
 * Only explicitly verified / confirmed events are eligible for RFC 5545 .ics export.
 * Unverified, estimated, or unavailable rows must never be pushed into the user's OS calendar.
 */
export function isCalendarEventVerifiedForExport(event: MarketCalendarEventItem): boolean {
  if (event.verified === false) return false
  if (event.isIcsEligible === false) return false
  if (
    (event.session === 'BMO' || event.session === 'AMC' || event.session === 'TBD') &&
    !event.startTimeUtc
  ) {
    return false
  }
  if (
    event.dataQuality === 'UNAVAILABLE' ||
    event.dataQuality === 'REALTIME_ESTIMATE' ||
    event.dataQuality === 'PARTIAL'
  ) {
    return false
  }
  return /^\d{4}-\d{2}-\d{2}$/.test(event.date)
}

function normalizeSymbol(symbol: string): string {
  const upper = symbol.trim().toUpperCase()
  const idx = upper.indexOf('.')
  return idx > 0 ? upper.slice(0, idx) : upper
}

function escapeIcs(raw: string): string {
  return raw
    .replace(/\\/g, '\\\\')
    .replace(/\r\n/g, '\\n')
    .replace(/\r/g, '\\n')
    .replace(/\n/g, '\\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
}

function foldLine(line: string): string {
  if (line.length <= 75) return line
  const chunks: string[] = []
  let i = 0
  while (i < line.length) {
    const len = i === 0 ? 75 : 74
    chunks.push((i === 0 ? '' : ' ') + line.slice(i, i + len))
    i += len
  }
  return chunks.join('\r\n')
}

function buildIcsPayload(events: readonly MarketCalendarEventItem[]): string {
  const dtStamp = new Date()
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d+Z$/, 'Z')

  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Gildstep//Market Calendar//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH'
  ]

  for (const ev of events) {
    const uid = ev.id.replace(/[^A-Za-z0-9._-]/g, '_') || 'event'
    const compact = ev.date.replace(/[^0-9]/g, '').slice(0, 8) || '20260101'
    const nextMs = Date.parse(`${ev.date}T00:00:00Z`) + 24 * 60 * 60 * 1000
    const nextCompact = Number.isFinite(nextMs)
      ? new Date(nextMs).toISOString().slice(0, 10).replace(/-/g, '')
      : compact

    lines.push('BEGIN:VEVENT')
    lines.push(foldLine(`UID:${uid}@gildstep.local`))
    lines.push(`DTSTAMP:${dtStamp}`)
    if (ev.startTimeUtc) {
      const start = ev.startTimeUtc.replace(/[^0-9]/g, '').padEnd(6, '0').slice(0, 6)
      const end = (ev.endTimeUtc ?? ev.startTimeUtc)
        .replace(/[^0-9]/g, '')
        .padEnd(6, '0')
        .slice(0, 6)
      lines.push(`DTSTART:${compact}T${start}Z`)
      lines.push(`DTEND:${compact}T${end}Z`)
    } else {
      lines.push(`DTSTART;VALUE=DATE:${compact}`)
      lines.push(`DTEND;VALUE=DATE:${nextCompact}`)
    }
    const prefix = ev.symbol ? `[${ev.symbol}] ` : ''
    lines.push(foldLine(`SUMMARY:${escapeIcs(prefix + ev.title)}`))
    if (ev.description) {
      lines.push(foldLine(`DESCRIPTION:${escapeIcs(ev.description)}`))
    }
    lines.push(foldLine(`CATEGORIES:${escapeIcs(ev.kind.toUpperCase())}`))
    lines.push('END:VEVENT')
  }

  lines.push('END:VCALENDAR')
  return lines.join('\r\n') + '\r\n'
}

function kindTone(kind: MarketCalendarEventKind): BadgeTone {
  switch (kind) {
    case 'earnings':
      return 'accent'
    case 'dividend':
    case 'ex_dividend':
      return 'ok'
    case 'macro':
    case 'fund_report':
      return 'warn'
    case 'holiday':
    case 'ipo':
      return 'neutral'
  }
}

export function MarketCalendarRelatedPanel({
  events,
  directSymbols,
  fundDisclosures,
  onExportIcs,
  initialRelatedOnly = false,
  initialCategory = 'all',
  loading = false,
  dataQuality,
  unavailableReason = null,
  onRetry
}: MarketCalendarRelatedPanelProps) {
  const { t } = useTranslation('v1')
  const [relatedOnly, setRelatedOnly] = useState(initialRelatedOnly)
  const [categoryFilter, setCategoryFilter] = useState<CalendarCategoryFilter>(initialCategory)
  const [todayOnly, setTodayOnly] = useState(false)
  const [showAllEarnings, setShowAllEarnings] = useState(false)
  const todayIso = useMemo(() => new Date().toISOString().slice(0, 10), [])

  const matchedEvents = useMemo(() => {
    const directSet = new Set(directSymbols.map(normalizeSymbol))
    const bySymbol = new Map<
      string,
      Array<{ fundCode: string; fundName: string; weightBps: number }>
    >()
    for (const fund of fundDisclosures) {
      for (const h of fund.holdings) {
        const key = normalizeSymbol(h.symbol)
        const arr = bySymbol.get(key) ?? []
        arr.push({
          fundCode: fund.fundCode,
          fundName: fund.fundName,
          weightBps: h.weightBps
        })
        bySymbol.set(key, arr)
      }
    }

    return [...events]
      .sort((a, b) => {
        if (a.isHeldRelated !== b.isHeldRelated) return a.isHeldRelated ? -1 : 1
        if (a.date !== b.date) return a.date.localeCompare(b.date)
        return (b.marketCapUsd ?? 0) - (a.marketCapUsd ?? 0)
      })
      .map((event) => {
        if (!event.symbol) {
          return {
            event,
            isRelated: Boolean(event.isHeldRelated),
            isDirectMatch: false,
            viaFunds: (event.matchedHeldFundNames ?? []).map((name, i) => ({
              fundCode: `held-${i}`,
              fundName: name,
              weightBps: 0
            }))
          }
        }
        const key = normalizeSymbol(event.symbol)
        const isDirectMatch = directSet.has(key)
        const viaFunds = [...(bySymbol.get(key) ?? [])].sort(
          (a, b) => b.weightBps - a.weightBps
        )
        const fallbackViaFunds =
          viaFunds.length > 0
            ? viaFunds
            : (event.matchedHeldFundNames ?? []).map((name, i) => ({
                fundCode: `held-${i}`,
                fundName: name,
                weightBps: 0
              }))
        return {
          event,
          isRelated: Boolean(event.isHeldRelated) || isDirectMatch || fallbackViaFunds.length > 0,
          isDirectMatch,
          viaFunds: fallbackViaFunds
        }
      })
  }, [events, directSymbols, fundDisclosures])

  const relatedCount = useMemo(
    () => matchedEvents.filter((m) => m.isRelated).length,
    [matchedEvents]
  )

  const visibleEntries = useMemo(() => {
    return matchedEvents.filter((m) => {
      if (relatedOnly && !m.isRelated) return false
      if (categoryFilter === 'macro' && m.event.kind !== 'macro' && m.event.kind !== 'holiday') {
        return false
      }
      if (categoryFilter === 'earnings' && m.event.kind !== 'earnings') {
        return false
      }
      if (todayOnly && m.event.date !== todayIso) {
        return false
      }
      return true
    })
  }, [categoryFilter, matchedEvents, relatedOnly, todayIso, todayOnly])

  const kindLabel = (kind: MarketCalendarEventKind): string => {
    switch (kind) {
      case 'earnings':
        return t('v1:wavec.calendar.kindEarnings', { defaultValue: 'Earnings' })
      case 'dividend':
        return t('v1:wavec.calendar.kindDividend', { defaultValue: 'Dividend' })
      case 'ex_dividend':
        return t('v1:wavec.calendar.kindExDividend', { defaultValue: 'Ex-Dividend' })
      case 'macro':
        return t('v1:wavec.calendar.kindMacro', { defaultValue: 'Macro' })
      case 'holiday':
        return t('v1:wavec.calendar.kindHoliday', { defaultValue: 'Market Holiday' })
      case 'ipo':
        return t('v1:wavec.calendar.kindIpo', { defaultValue: 'IPO' })
      case 'fund_report':
        return t('v1:wavec.calendar.kindFundReport', { defaultValue: 'Fund Report' })
    }
  }

  const exportableVerifiedEvents = useMemo(
    () => visibleEntries.map((item) => item.event).filter(isCalendarEventVerifiedForExport),
    [visibleEntries]
  )

  const handleExportIcs = () => {
    if (exportableVerifiedEvents.length === 0) return
    const icsText = buildIcsPayload(exportableVerifiedEvents)
    if (onExportIcs) {
      onExportIcs(icsText, exportableVerifiedEvents)
      return
    }
    if (typeof document !== 'undefined' && typeof Blob !== 'undefined') {
      const blob = new Blob([icsText], { type: 'text/calendar;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = 'gildstep-market-calendar.ics'
      document.body.appendChild(anchor)
      anchor.click()
      document.body.removeChild(anchor)
      URL.revokeObjectURL(url)
    }
  }

  const sessionBadgeLabel = (event: MarketCalendarEventItem): string | null => {
    if (event.session === 'BMO') return t('v1:r6.calendar.sessionBmo')
    if (event.session === 'AMC') return t('v1:r6.calendar.sessionAmc')
    if (event.session === 'TBD') return t('v1:r6.calendar.sessionTbd')
    return null
  }

  const groupedNoviceSections = useMemo(() => {
    if (relatedOnly || categoryFilter !== 'all') return null
    const related = visibleEntries.filter((e) => e.isRelated)
    const relatedIds = new Set(related.map((e) => e.event.id))
    const macro = visibleEntries.filter(
      (e) => !relatedIds.has(e.event.id) && (e.event.kind === 'macro' || e.event.kind === 'holiday')
    )
    const macroIds = new Set(macro.map((e) => e.event.id))
    const earnings = visibleEntries
      .filter((e) => !relatedIds.has(e.event.id) && !macroIds.has(e.event.id))
      .sort((a, b) => {
        const capDiff = (b.event.marketCapUsd ?? 0) - (a.event.marketCapUsd ?? 0)
        if (capDiff !== 0) return capDiff
        return a.event.date.localeCompare(b.event.date)
      })
    return { related, macro, earnings }
  }, [categoryFilter, relatedOnly, visibleEntries])

  const renderEventRow = ({
    event,
    isDirectMatch,
    viaFunds
  }: (typeof visibleEntries)[number]) => {
    const sessionText = sessionBadgeLabel(event)
    return (
      <div
        key={event.id}
        data-testid={`calendar-event-row-${event.id}`}
        className="fv-table-row flex flex-wrap items-start justify-between gap-2 py-2.5 px-2"
      >
        <div className="flex min-w-0 flex-1 items-start gap-3">
          <div
            className="shrink-0 rounded-[var(--radius-xs)] border px-2 py-1 text-center font-mono-num tabular-nums"
            style={{
              backgroundColor: 'var(--bg-subtle)',
              borderColor: 'var(--border-hairline)'
            }}
          >
            <div className="text-[11.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
              {event.date}
            </div>
            {sessionText ? (
              <div
                data-testid={`calendar-session-label-${event.id}`}
                className="text-[10px]"
                style={{ color: 'var(--accent)' }}
              >
                {sessionText}
              </div>
            ) : event.startTimeUtc ? (
              <div className="text-[10px]" style={{ color: 'var(--ink-muted)' }}>
                {event.startTimeUtc} UTC
              </div>
            ) : null}
          </div>

          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge tone={kindTone(event.kind)}>{kindLabel(event.kind)}</Badge>
              {!isCalendarEventVerifiedForExport(event) ? (
                <Badge tone="warn">
                  <span data-testid={`calendar-unverified-badge-${event.id}`}>
                    {t('v1:truthP0.calendarUnverifiedBadge')}
                  </span>
                </Badge>
              ) : null}
              {event.symbol ? (
                <span
                  className="font-mono-num text-[12px] font-semibold"
                  style={{ color: 'var(--ink-primary)' }}
                >
                  {event.symbol}
                </span>
              ) : null}
              <span className="text-[13px] font-medium" style={{ color: 'var(--ink-primary)' }}>
                {event.title}
              </span>
            </div>

            {event.description ? (
              <p className="mt-1 mb-0 text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                {event.description}
              </p>
            ) : null}

            {isDirectMatch || viaFunds.length > 0 ? (
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                {isDirectMatch ? (
                  <Badge tone="accent">
                    <Sparkles size={10} strokeWidth={1.9} />
                    <span>
                      {t('v1:wavec.calendar.chipDirect', { defaultValue: 'Direct' })}
                    </span>
                  </Badge>
                ) : null}
                {viaFunds.length > 0 ? (
                  <Badge tone="warn">
                    <span data-testid={`calendar-held-funds-count-${event.id}`}>
                      {t('v1:calendarR4.heldFundsDisclosureBadge', {
                        count: String(viaFunds.length)
                      })}
                    </span>
                  </Badge>
                ) : null}
                {viaFunds.map((fund) => (
                  <Badge key={fund.fundCode} tone="neutral">
                    {t('v1:wavec.calendar.chipViaFund', {
                      defaultValue: 'Via Fund: {{fundName}}',
                      fundName: fund.fundName
                    })}
                  </Badge>
                ))}
              </div>
            ) : null}
          </div>
        </div>
      </div>
    )
  }

  return (
    <section
      data-testid="market-calendar-related-panel"
      className="fv-panel flex flex-col gap-3.5 p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Calendar size={16} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
          <h3
            className="m-0 text-[14px] font-semibold tracking-[-0.01em]"
            style={{ color: 'var(--ink-primary)' }}
          >
            {t('v1:wavec.calendar.title', { defaultValue: 'Market & Earnings Calendar' })}
          </h3>
          <Badge tone="neutral">
            {t('v1:wavec.calendar.eventCount', {
              defaultValue: '{{count}} events',
              count: String(visibleEntries.length)
            })}
          </Badge>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="fv-segmented" role="tablist">
            {(
              [
                { id: 'all' as const, label: t('v1:calendarR4.tabAll') },
                { id: 'macro' as const, label: t('v1:calendarR4.tabMacro') },
                { id: 'earnings' as const, label: t('v1:calendarR4.tabEarnings') }
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                data-testid={`calendar-category-${tab.id}`}
                aria-selected={categoryFilter === tab.id}
                data-active={categoryFilter === tab.id}
                onClick={() => setCategoryFilter(tab.id)}
                className="fv-segmented-btn"
              >
                <span>{tab.label}</span>
              </button>
            ))}
          </div>

          <button
            type="button"
            data-testid="calendar-today-btn"
            aria-pressed={todayOnly}
            onClick={() => setTodayOnly((prev) => !prev)}
            className={`fv-btn !h-7 px-2.5 text-[12px] ${todayOnly ? 'fv-btn-primary' : ''}`}
          >
            <span>{t('v1:calendarR4.todayBtn')}</span>
          </button>

          <button
            type="button"
            data-testid="calendar-related-toggle"
            aria-pressed={relatedOnly}
            onClick={() => setRelatedOnly((prev) => !prev)}
            className={`fv-btn !h-7 px-2.5 text-[12px] ${
              relatedOnly ? 'fv-btn-primary' : ''
            }`}
          >
            <Filter size={13} strokeWidth={1.85} />
            <span>
              {t('v1:wavec.calendar.relatedToMeBtn', {
                defaultValue: 'Related to Me ({{count}})',
                count: String(relatedCount)
              })}
            </span>
          </button>

          <button
            type="button"
            data-testid="calendar-export-ics-btn"
            disabled={exportableVerifiedEvents.length === 0}
            onClick={handleExportIcs}
            className="fv-btn !h-7 px-2.5 text-[12px]"
          >
            <Download size={13} strokeWidth={1.85} />
            <span>
              {t('v1:wavec.calendar.exportIcsBtn', { defaultValue: 'Export .ics' })}
            </span>
          </button>
        </div>
      </div>

      {loading ? (
        <div
          data-testid="calendar-loading-state"
          className="rounded-[var(--radius-sm)] border px-4 py-6 text-center text-[12.5px]"
          style={{
            backgroundColor: 'var(--bg-subtle)',
            borderColor: 'var(--border-hairline)',
            color: 'var(--ink-muted)'
          }}
        >
          {t('v1:truthP0.calendarLoading')}
        </div>
      ) : dataQuality === 'UNAVAILABLE' && visibleEntries.length === 0 ? (
        <div
          data-testid="calendar-unavailable-state"
          className="flex flex-col items-center gap-2 rounded-[var(--radius-sm)] border px-4 py-6 text-center"
          style={{
            backgroundColor: 'var(--status-warn-soft)',
            borderColor: 'var(--status-warn-border)'
          }}
        >
          <AlertTriangle size={18} strokeWidth={1.85} style={{ color: 'var(--status-warn)' }} />
          <div className="text-[13px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
            {t('v1:truthP0.calendarUnavailableTitle')}
          </div>
          <p className="m-0 max-w-[520px] text-[12px]" style={{ color: 'var(--ink-secondary)' }}>
            {t('v1:truthP0.calendarUnavailableHint')}
            {unavailableReason ? ` (${unavailableReason})` : ''}
          </p>
          {onRetry ? (
            <button
              type="button"
              data-testid="calendar-retry-btn"
              onClick={onRetry}
              className="fv-btn !h-7 px-3 text-[12px]"
            >
              <RefreshCw size={12.5} strokeWidth={1.85} />
              <span>{t('v1:truthP0.calendarRetryBtn')}</span>
            </button>
          ) : null}
        </div>
      ) : visibleEntries.length === 0 ? (
        <div
          className="rounded-[var(--radius-sm)] border px-4 py-6 text-center text-[12.5px]"
          style={{
            backgroundColor: 'var(--bg-subtle)',
            borderColor: 'var(--border-hairline)',
            color: 'var(--ink-muted)'
          }}
        >
          {relatedOnly
            ? t('v1:wavec.calendar.emptyRelated', {
                defaultValue:
                  'No upcoming calendar events match your direct holdings or fund Top-10 lookthrough.'
              })
            : t('v1:wavec.calendar.emptyAll', {
                defaultValue: 'No upcoming market events scheduled.'
              })}
        </div>
      ) : groupedNoviceSections ? (
        <div className="flex flex-col gap-3">
          {groupedNoviceSections.related.length > 0 ? (
            <div data-testid="calendar-group-related" className="flex flex-col gap-1">
              <div className="text-[11.5px] font-semibold" style={{ color: 'var(--accent)' }}>
                {t('v1:r6.calendar.groupRelated')} ({groupedNoviceSections.related.length})
              </div>
              <div className="flex flex-col divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
                {groupedNoviceSections.related.map(renderEventRow)}
              </div>
            </div>
          ) : null}

          {groupedNoviceSections.macro.length > 0 ? (
            <div data-testid="calendar-group-macro" className="flex flex-col gap-1">
              <div className="text-[11.5px] font-semibold" style={{ color: 'var(--ink-secondary)' }}>
                {t('v1:r6.calendar.groupMacro')} ({groupedNoviceSections.macro.length})
              </div>
              <div className="flex flex-col divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
                {groupedNoviceSections.macro.map(renderEventRow)}
              </div>
            </div>
          ) : null}

          {groupedNoviceSections.earnings.length > 0 ? (
            <div data-testid="calendar-group-earnings" className="flex flex-col gap-1">
              <div className="flex items-center justify-between gap-2">
                <div className="text-[11.5px] font-semibold" style={{ color: 'var(--ink-secondary)' }}>
                  {t('v1:r6.calendar.groupEarnings')} ({groupedNoviceSections.earnings.length})
                </div>
                {groupedNoviceSections.earnings.length > 8 ? (
                  <button
                    type="button"
                    data-testid="calendar-earnings-expand-btn"
                    onClick={() => setShowAllEarnings((v) => !v)}
                    className="fv-btn fv-btn-ghost !h-6 !px-2 !text-[11px]"
                    style={{ color: 'var(--accent)' }}
                  >
                    {showAllEarnings
                      ? t('v1:r6.calendar.collapseAll')
                      : t('v1:r6.calendar.showAllCount', {
                          count: String(groupedNoviceSections.earnings.length)
                        })}
                  </button>
                ) : null}
              </div>
              <div className="flex flex-col divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
                {(showAllEarnings
                  ? groupedNoviceSections.earnings
                  : groupedNoviceSections.earnings.slice(0, 8)
                ).map(renderEventRow)}
              </div>
            </div>
          ) : null}
        </div>
      ) : (
        <div className="flex flex-col divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
          {visibleEntries.map(renderEventRow)}
        </div>
      )}
    </section>
  )
}
