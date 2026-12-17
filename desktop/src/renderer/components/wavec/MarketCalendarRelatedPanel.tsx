import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertTriangle, Calendar, Download, ExternalLink, Filter, RefreshCw, Sparkles } from 'lucide-react'
import type {
  UsTop50EarningsResponseDto,
  UsTop50EarningsRowDto
} from '@shared/schemas/round5PreloadTypes'
import type { AgentGenerateTop50EarningsBriefResult } from '@shared/types/domain'
import { useAppStore } from '../../stores/useAppStore'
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

export type CalendarCategoryFilter = 'all' | 'macro' | 'earnings' | 'top50'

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
  initialTop50Earnings?: UsTop50EarningsResponseDto | null
  loading?: boolean
  dataQuality?: CalendarDataQuality
  unavailableReason?: string | null
  onRetry?: () => void
}

/**
 * Formats an event's clock time cleanly without ever leaking raw ISO `2027-01-27T19:00:00.000Z UTC` strings.
 */
export function formatCleanCalendarClock(event: MarketCalendarEventItem): string | null {
  if (event.beijingTimeDisplay && !/T\d{2}:\d{2}:\d{2}\.\d{3}Z/.test(event.beijingTimeDisplay)) {
    return event.beijingTimeDisplay
  }
  const raw = event.startTimeUtc
  if (!raw) return null
  if (/^\d{2}:\d{2}(?::\d{2})?$/.test(raw.trim())) {
    return `${raw.trim().slice(0, 5)} UTC`
  }
  const ms = Date.parse(raw)
  if (!Number.isFinite(ms)) return null
  const d = new Date(ms)
  const hh = String(d.getUTCHours()).padStart(2, '0')
  const mm = String(d.getUTCMinutes()).padStart(2, '0')
  return `${hh}:${mm} UTC`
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

export function shouldAutoLoadTop50Earnings(params: {
  categoryFilter: CalendarCategoryFilter
  attempted: boolean
  hasData: boolean
  loading: boolean
}): boolean {
  return params.categoryFilter === 'top50' && !params.attempted && !params.hasData && !params.loading
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/

export interface Top50Next7DaysResult {
  within7Days: UsTop50EarningsRowDto[]
  nextUpcoming: UsTop50EarningsRowDto | null
  windowEndIso: string
  datedRowCount: number
}

export function getCurrentMarketDateIso(now: Date = new Date()): string {
  try {
    const formatted = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/New_York',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).format(now)
    if (ISO_DATE_RE.test(formatted)) return formatted
  } catch {
    // Fallback to local calendar date
  }
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

/**
 * Strictly 7 calendar days inclusive: [todayIso, todayIso + 6d] (equivalently todayIso <= d < todayIso + 7d).
 * Rows on todayIso + 7d or later are surfaced in `nextUpcoming`.
 */
export function filterTop50Next7Days(
  rows: readonly UsTop50EarningsRowDto[],
  todayIso: string
): Top50Next7DaysResult {
  const safeToday = ISO_DATE_RE.test(todayIso) ? todayIso : getCurrentMarketDateIso()
  const endMs = Date.parse(`${safeToday}T00:00:00Z`) + 6 * 86_400_000
  const windowEndIso = Number.isFinite(endMs)
    ? new Date(endMs).toISOString().slice(0, 10)
    : safeToday

  const cmp = (a: UsTop50EarningsRowDto, b: UsTop50EarningsRowDto): number => {
    const da = a.nextEarningsDate ?? '9999-99-99'
    const db = b.nextEarningsDate ?? '9999-99-99'
    if (da !== db) return da.localeCompare(db)
    return a.marketCapRank - b.marketCapRank
  }

  const validDated = rows.filter(
    (r): r is UsTop50EarningsRowDto & { nextEarningsDate: string } =>
      typeof r.nextEarningsDate === 'string' && ISO_DATE_RE.test(r.nextEarningsDate)
  )

  const within7Days = validDated
    .filter((r) => r.nextEarningsDate >= safeToday && r.nextEarningsDate <= windowEndIso)
    .sort(cmp)

  const afterWindow = validDated
    .filter((r) => r.nextEarningsDate > windowEndIso)
    .sort(cmp)

  return {
    within7Days,
    nextUpcoming: afterWindow[0] ?? null,
    windowEndIso,
    datedRowCount: validDated.length
  }
}

export type Top50WindowState = 'unavailable' | 'partial_coverage' | 'has_rows' | 'verified_empty_7d'

export function isTop50CoverageIncomplete(top50Data: UsTop50EarningsResponseDto | null): boolean {
  if (!top50Data) return true
  const failed = top50Data.failedCount ?? 0
  const timedOut = top50Data.timedOutCount ?? 0
  if (failed > 0 || timedOut > 0) return true
  if (
    typeof top50Data.totalCount === 'number' &&
    top50Data.totalCount > 0 &&
    typeof top50Data.coveredCount === 'number' &&
    top50Data.coveredCount < top50Data.totalCount
  ) {
    return true
  }
  return false
}

export function classifyTop50WindowState(
  top50Data: UsTop50EarningsResponseDto | null,
  filtered: Top50Next7DaysResult,
  top50Error: string | null
): Top50WindowState {
  if (!top50Data || top50Error) return 'unavailable'
  if (top50Data.credibility?.dataQuality === 'UNAVAILABLE') return 'unavailable'
  if (top50Data.rows.length === 0) return 'unavailable'
  const incomplete = isTop50CoverageIncomplete(top50Data)
  if (filtered.within7Days.length > 0) return 'has_rows'
  if (incomplete) return 'partial_coverage'
  if (filtered.datedRowCount === 0) return 'unavailable'
  return 'verified_empty_7d'
}

export function MarketCalendarRelatedPanel({
  events,
  directSymbols,
  fundDisclosures,
  onExportIcs,
  initialRelatedOnly = false,
  initialCategory = 'all',
  initialTop50Earnings = null,
  loading = false,
  dataQuality,
  unavailableReason = null,
  onRetry
}: MarketCalendarRelatedPanelProps) {
  const { t, i18n } = useTranslation('v1')
  const isZh = i18n.language.toLowerCase().startsWith('zh')
  const agentFeatureConfig = useAppStore((s) => s.agentFeatureConfig)
  const [relatedOnly, setRelatedOnly] = useState(initialRelatedOnly)
  const [categoryFilter, setCategoryFilter] = useState<CalendarCategoryFilter>(initialCategory)
  const [todayOnly, setTodayOnly] = useState(false)
  const [showAllEarnings, setShowAllEarnings] = useState(false)
  const [top50Data, setTop50Data] = useState<UsTop50EarningsResponseDto | null>(initialTop50Earnings)
  const [top50Loading, setTop50Loading] = useState(false)
  const [top50Error, setTop50Error] = useState<string | null>(null)
  const top50AttemptedRef = useRef<boolean>(Boolean(initialTop50Earnings))
  const [agentBrief, setAgentBrief] = useState<AgentGenerateTop50EarningsBriefResult | null>(null)
  const [briefLoading, setBriefLoading] = useState(false)
  const todayIso = top50Data?.marketDateNy && ISO_DATE_RE.test(top50Data.marketDateNy)
    ? top50Data.marketDateNy
    : getCurrentMarketDateIso()
  const top50Next7 = useMemo(
    () => filterTop50Next7Days(top50Data?.rows ?? [], todayIso),
    [top50Data, todayIso]
  )
  const top50WindowState = classifyTop50WindowState(top50Data, top50Next7, top50Error)
  const top50HasPartialCoverage = isTop50CoverageIncomplete(top50Data)

  const canUseAgentBrief = Boolean(
    agentFeatureConfig.enhancementsEnabled && agentFeatureConfig.toggles.top50EarningsBrief
  )

  const loadTop50 = useCallback(async (forceRefresh = false) => {
    top50AttemptedRef.current = true
    setTop50Error(null)
    setAgentBrief(null)
    const r5 = typeof window !== 'undefined' ? window.gildstepRound5 : undefined
    if (!r5?.fetchUsTop50Earnings) {
      setTop50Error('BRIDGE_UNAVAILABLE')
      return
    }
    setTop50Loading(true)
    try {
      const res = await r5.fetchUsTop50Earnings({ forceRefresh })
      if (res && res.ok && res.data) {
        setTop50Data(res.data)
      } else {
        setTop50Error(res && !res.ok ? res.message : 'FETCH_FAILED')
      }
    } catch {
      setTop50Error('FETCH_FAILED')
    } finally {
      setTop50Loading(false)
    }
  }, [])

  const handleRetryTop50 = useCallback(() => {
    top50AttemptedRef.current = false
    void loadTop50(true)
  }, [loadTop50])

  useEffect(() => {
    if (
      shouldAutoLoadTop50Earnings({
        categoryFilter,
        attempted: top50AttemptedRef.current,
        hasData: Boolean(top50Data),
        loading: top50Loading
      })
    ) {
      void loadTop50(false)
    }
  }, [categoryFilter, loadTop50, top50Data, top50Loading])

  const visibleTop50Rows = useMemo(() => {
    const directSet = new Set(directSymbols.map(normalizeSymbol))
    const disclosedSymbols = new Set<string>()
    for (const fund of fundDisclosures) {
      for (const h of fund.holdings) {
        disclosedSymbols.add(normalizeSymbol(h.symbol))
      }
    }
    return top50Next7.within7Days.filter((row) => {
      if (todayOnly && row.nextEarningsDate !== todayIso) return false
      if (relatedOnly) {
        const key = normalizeSymbol(row.symbol)
        if (!directSet.has(key) && !disclosedSymbols.has(key)) return false
      }
      return true
    })
  }, [directSymbols, fundDisclosures, relatedOnly, todayIso, todayOnly, top50Next7.within7Days])

  const visibleTop50CalendarEvents = useMemo<MarketCalendarEventItem[]>(
    () =>
      visibleTop50Rows
        .filter((row): row is UsTop50EarningsRowDto & { nextEarningsDate: string } =>
          typeof row.nextEarningsDate === 'string' && ISO_DATE_RE.test(row.nextEarningsDate)
        )
        .map((row) => ({
          id: `top50:${row.symbol}:${row.nextEarningsDate}`,
          title: `${row.name} (${row.symbol}) Earnings`,
          date: row.nextEarningsDate,
          kind: 'earnings' as const,
          market: 'US',
          symbol: row.symbol,
          source: top50Data?.credibility?.source ?? 'yahoo',
          verified: row.dateStatus === 'confirmed',
          isIcsEligible: row.dateStatus === 'confirmed',
          dataQuality: row.dateStatus === 'confirmed' ? 'CONFIRMED' : 'REALTIME_ESTIMATE'
        })),
    [top50Data?.credibility?.source, visibleTop50Rows]
  )

  const handleGenerateAgentBrief = async () => {
    const api = typeof window !== 'undefined' ? window.folioApi : undefined
    if (!api?.generateTop50EarningsBrief || !visibleTop50Rows.length) return
    setBriefLoading(true)
    try {
      const res = await api.generateTop50EarningsBrief({
        entries: visibleTop50Rows.map((r) => ({
          symbol: r.symbol,
          name: r.name,
          marketCapRank: r.marketCapRank,
          nextEarningsDate: r.nextEarningsDate,
          dateStatus: r.dateStatus,
          lastReportDate: r.lastReportDate,
          fiscalQuarter: r.fiscalQuarter,
          epsForecast: r.epsForecast
        })),
        focusTickers: directSymbols.slice(0, 12),
        locale: isZh ? 'zh-CN' : 'en'
      })
      if (res && res.ok && res.data) {
        setAgentBrief(res.data)
      }
    } catch {
      // ignore transient error
    } finally {
      setBriefLoading(false)
    }
  }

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

  const exportableVerifiedEvents = useMemo(() => {
    const sourceEvents =
      categoryFilter === 'top50'
        ? visibleTop50CalendarEvents
        : visibleEntries.map((item) => item.event)
    return sourceEvents.filter(isCalendarEventVerifiedForExport)
  }, [categoryFilter, visibleEntries, visibleTop50CalendarEvents])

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
            ) : formatCleanCalendarClock(event) ? (
              <div className="text-[10px]" style={{ color: 'var(--ink-muted)' }}>
                {formatCleanCalendarClock(event)}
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
              count: String(categoryFilter === 'top50' ? visibleTop50Rows.length : visibleEntries.length)
            })}
          </Badge>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="fv-segmented" role="tablist">
            {(
              [
                { id: 'all' as const, label: t('v1:r7.calendar.tab48h') },
                { id: 'macro' as const, label: t('v1:r7.calendar.tabMacro') },
                { id: 'earnings' as const, label: t('v1:calendarR4.tabEarnings') },
                { id: 'top50' as const, label: t('v1:r7.calendar.tabTop50Earnings') }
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

      {categoryFilter === 'top50' ? (
        <div data-testid="calendar-top50-earnings-pane" className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-[13px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                {t('v1:r7.calendar.top50Title')}
              </div>
              <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                {t('v1:r7.calendar.top50Subtitle')}
              </div>
            </div>
            <div className="flex items-center gap-1.5">
              {canUseAgentBrief ? (
                <button
                  type="button"
                  data-testid="calendar-top50-agent-brief-btn"
                  disabled={briefLoading || visibleTop50Rows.length === 0}
                  onClick={() => void handleGenerateAgentBrief()}
                  className="fv-btn !h-7 !px-2.5 !text-[11px]"
                  style={{
                    backgroundColor: 'var(--accent-soft)',
                    borderColor: 'var(--accent-border)',
                    color: 'var(--accent)'
                  }}
                >
                  <Sparkles size={12} />
                  <span>
                    {briefLoading ? t('v1:r7.calendar.agentBriefing') : t('v1:r7.calendar.agentBriefBtn')}
                  </span>
                </button>
              ) : (
                <Badge tone="neutral">{t('v1:r7.agentEnhancements.canEnhanceBadge')}</Badge>
              )}
              <button
                type="button"
                data-testid="calendar-top50-refresh-btn"
                disabled={top50Loading}
                onClick={handleRetryTop50}
                className="fv-icon-btn !h-7 !w-7"
              >
                <RefreshCw size={12} className={top50Loading ? 'animate-spin' : ''} />
              </button>
            </div>
          </div>

          {agentBrief ? (
            <div
              data-testid="calendar-top50-agent-brief-card"
              className="flex flex-col gap-1.5 rounded-[8px] border p-3 text-[12px]"
              style={{
                backgroundColor: 'var(--accent-soft)',
                borderColor: 'var(--accent-border)',
                color: 'var(--ink-primary)'
              }}
            >
              <div className="font-semibold" style={{ color: 'var(--accent)' }}>
                {t('v1:r7.calendar.agentBriefTitle')}
              </div>
              <div>{isZh ? agentBrief.headlineZh : agentBrief.headlineEn}</div>
              {agentBrief.upcomingHighlights.length > 0 ? (
                <ul className="m-0 list-disc pl-4 text-[11.5px]">
                  {agentBrief.upcomingHighlights.slice(0, 8).map((hi) => (
                    <li key={`${hi.symbol}-${hi.nextEarningsDate}`}>
                      <strong className="font-mono">{hi.symbol}</strong> ({hi.nextEarningsDate}): {hi.note}
                    </li>
                  ))}
                </ul>
              ) : null}
              {agentBrief.pendingWatchlist.length > 0 ? (
                <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                  {t('v1:r7.calendar.pendingWatchlistLabel')}: {agentBrief.pendingWatchlist.join(', ')}
                </div>
              ) : null}
            </div>
          ) : null}

          {top50WindowState === 'has_rows' && top50HasPartialCoverage && top50Data ? (
            <div
              data-testid="calendar-top50-partial-coverage-banner"
              className="flex flex-wrap items-center justify-between gap-2 rounded-[8px] border px-3 py-2 text-[11.5px]"
              style={{
                backgroundColor: 'var(--status-warn-soft)',
                borderColor: 'var(--status-warn-border)',
                color: 'var(--ink-primary)'
              }}
            >
              <div className="flex min-w-0 items-center gap-1.5">
                <AlertTriangle size={13} strokeWidth={1.9} style={{ color: 'var(--status-warn)' }} />
                <span>
                  {t('v1:r73.calendar.partialCoverageTitle', {
                    covered: top50Data.coveredCount ?? top50Data.rows.length,
                    total: top50Data.totalCount ?? 50
                  })}
                </span>
              </div>
              <button
                type="button"
                data-testid="calendar-top50-partial-retry-btn"
                disabled={top50Loading}
                onClick={handleRetryTop50}
                className="fv-btn !h-6 !px-2 !text-[11px]"
              >
                <RefreshCw size={11.5} strokeWidth={1.85} />
                <span>{t('v1:truthP0.calendarRetryBtn')}</span>
              </button>
            </div>
          ) : null}

          {top50Loading && !top50Data ? (
            <div className="py-6 text-center text-[12px]" style={{ color: 'var(--ink-muted)' }}>
              {t('v1:truthP0.calendarLoading')}
            </div>
          ) : top50WindowState === 'has_rows' && visibleTop50Rows.length > 0 ? (
            <div className="max-h-[420px] overflow-auto rounded-[8px] border" style={{ borderColor: 'var(--border-hairline)' }}>
              <table className="w-full border-collapse text-[11.5px]">
                <thead>
                  <tr className="border-b text-left" style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)', color: 'var(--ink-muted)' }}>
                    <th className="px-2.5 py-1.5 font-medium">{t('v1:r7.calendar.colRank')}</th>
                    <th className="px-2.5 py-1.5 font-medium">{t('v1:r7.calendar.colCompany')}</th>
                    <th className="px-2.5 py-1.5 font-medium">{t('v1:r7.calendar.colNextDate')}</th>
                    <th className="px-2.5 py-1.5 font-medium">{t('v1:r7.calendar.colStatus')}</th>
                    <th className="px-2.5 py-1.5 font-medium">{t('v1:r7.calendar.colQuarter')}</th>
                    <th className="px-2.5 py-1.5 text-right font-medium">{t('v1:r7.calendar.colEps')}</th>
                    <th className="px-2.5 py-1.5 text-right font-medium">{t('v1:r7.calendar.colLastReport')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y font-mono tabular-nums" style={{ borderColor: 'var(--border-hairline)' }}>
                  {visibleTop50Rows.map((row: UsTop50EarningsRowDto) => (
                    <tr key={row.symbol} data-testid={`top50-earnings-row-${row.symbol}`} className="fv-table-row">
                      <td className="px-2.5 py-1.5" style={{ color: 'var(--ink-muted)' }}>{row.marketCapRank}</td>
                      <td className="px-2.5 py-1.5 font-sans">
                        <div className="flex items-center gap-1.5">
                          <span className="font-mono font-semibold" style={{ color: 'var(--accent)' }}>{row.symbol}</span>
                          <span className="truncate" style={{ color: 'var(--ink-primary)' }}>{row.name}</span>
                          {row.sourceUrl ? (
                            <button
                              type="button"
                              onClick={() => void window.gildstepRound5?.openPublicUrl?.(row.sourceUrl)}
                              style={{ color: 'var(--ink-muted)' }}
                              aria-label={row.symbol}
                            >
                              <ExternalLink size={10.5} />
                            </button>
                          ) : null}
                        </div>
                      </td>
                      <td className="px-2.5 py-1.5" style={{ color: 'var(--ink-primary)' }}>
                        {row.nextEarningsDate ?? '—'}
                      </td>
                      <td className="px-2.5 py-1.5 font-sans">
                        <Badge
                          tone={
                            row.dateStatus === 'confirmed'
                              ? 'ok'
                              : row.dateStatus === 'estimated'
                                ? 'warn'
                                : 'neutral'
                          }
                        >
                          {row.dateStatus === 'confirmed'
                            ? t('v1:r7.calendar.statusConfirmed')
                            : row.dateStatus === 'estimated'
                              ? t('v1:r7.calendar.statusEstimated')
                              : t('v1:r7.calendar.statusPending')}
                        </Badge>
                      </td>
                      <td className="px-2.5 py-1.5" style={{ color: 'var(--ink-secondary)' }}>
                        {row.fiscalQuarter ?? '—'}
                      </td>
                      <td className="px-2.5 py-1.5 text-right" style={{ color: 'var(--ink-primary)' }}>
                        {row.epsForecast ?? '—'}
                      </td>
                      <td className="px-2.5 py-1.5 text-right" style={{ color: 'var(--ink-muted)' }}>
                        {row.lastReportDate ?? '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : top50WindowState === 'partial_coverage' && top50Data ? (
            <div
              data-testid="calendar-top50-partial-coverage-state"
              className="flex flex-col items-center gap-2 rounded-[8px] border px-4 py-6 text-center"
              style={{
                backgroundColor: 'var(--status-warn-soft)',
                borderColor: 'var(--status-warn-border)'
              }}
            >
              <AlertTriangle size={18} strokeWidth={1.85} style={{ color: 'var(--status-warn)' }} />
              <div className="text-[13px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                {t('v1:r73.calendar.partialCoverageTitle', {
                  covered: top50Data.coveredCount ?? top50Data.rows.length,
                  total: top50Data.totalCount ?? 50
                })}
              </div>
              <p className="m-0 max-w-[520px] text-[12px]" style={{ color: 'var(--ink-secondary)' }}>
                {t('v1:r73.calendar.partialCoverageDesc', {
                  failed: top50Data.failedCount ?? 0,
                  timedOut: top50Data.timedOutCount ?? 0
                })}
              </p>
              <button
                type="button"
                data-testid="calendar-top50-partial-retry-btn"
                disabled={top50Loading}
                onClick={handleRetryTop50}
                className="fv-btn !h-7 px-3 text-[12px]"
              >
                <RefreshCw size={12.5} strokeWidth={1.85} />
                <span>{t('v1:truthP0.calendarRetryBtn')}</span>
              </button>
            </div>
          ) : top50WindowState === 'has_rows' && visibleTop50Rows.length === 0 ? (
            <div
              data-testid="calendar-top50-filtered-empty"
              className="flex flex-col items-center gap-2 rounded-[8px] border px-4 py-6 text-center"
              style={{
                backgroundColor: 'var(--bg-subtle)',
                borderColor: 'var(--border-hairline)'
              }}
            >
              <Filter size={18} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
              <div className="text-[13px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                {t('v1:r73.calendar.filteredEmptyTitle')}
              </div>
              <p className="m-0 max-w-[520px] text-[12px]" style={{ color: 'var(--ink-secondary)' }}>
                {t('v1:r73.calendar.filteredEmptyDesc', {
                  total: top50Next7.within7Days.length
                })}
              </p>
              <button
                type="button"
                data-testid="calendar-top50-clear-filters-btn"
                onClick={() => {
                  setTodayOnly(false)
                  setRelatedOnly(false)
                }}
                className="fv-btn fv-btn-primary !h-7 px-3 text-[12px]"
              >
                <span>{t('v1:r73.calendar.clearFiltersBtn')}</span>
              </button>
            </div>
          ) : top50WindowState === 'verified_empty_7d' ? (
            <div
              data-testid="calendar-top50-empty-7d"
              className="flex flex-col items-center gap-2 rounded-[8px] border px-4 py-6 text-center"
              style={{
                backgroundColor: 'var(--bg-subtle)',
                borderColor: 'var(--border-hairline)'
              }}
            >
              <Calendar size={18} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
              <div className="text-[13px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                {t('v1:r73.calendar.empty7dTitle')}
              </div>
              <Badge tone="neutral">
                {t('v1:r73.calendar.windowBadge', {
                  start: todayIso,
                  end: top50Next7.windowEndIso
                })}
              </Badge>
              {top50Next7.nextUpcoming ? (
                <p
                  data-testid="calendar-top50-next-upcoming"
                  className="m-0 text-[12px]"
                  style={{ color: 'var(--ink-secondary)' }}
                >
                  {t('v1:r73.calendar.empty7dNextHint', {
                    symbol: top50Next7.nextUpcoming.symbol,
                    name: top50Next7.nextUpcoming.name,
                    date: top50Next7.nextUpcoming.nextEarningsDate ?? '—'
                  })}
                </p>
              ) : null}
              <button
                type="button"
                data-testid="calendar-top50-empty-refresh-btn"
                disabled={top50Loading}
                onClick={handleRetryTop50}
                className="fv-btn !h-7 px-3 text-[12px]"
              >
                <RefreshCw size={12.5} strokeWidth={1.85} />
                <span>{t('v1:truthP0.calendarRetryBtn')}</span>
              </button>
            </div>
          ) : (
            <div
              data-testid="calendar-top50-unavailable"
              className="flex flex-col items-center gap-2 rounded-[8px] border px-4 py-6 text-center"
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
                {top50Error ? ` (${top50Error})` : ''}
              </p>
              <button
                type="button"
                data-testid="calendar-top50-retry-btn"
                disabled={top50Loading}
                onClick={handleRetryTop50}
                className="fv-btn !h-7 px-3 text-[12px]"
              >
                <RefreshCw size={12.5} strokeWidth={1.85} />
                <span>{t('v1:truthP0.calendarRetryBtn')}</span>
              </button>
            </div>
          )}
        </div>
      ) : loading ? (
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
