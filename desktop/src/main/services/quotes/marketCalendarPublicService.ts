// Round 5 Batch 1 (P0-03): Honest Public Market & Earnings Calendar Service.
// STRICT REDLINES:
// 1. Runs strictly on MarketIntelPolicy (`intelSessionClient` — ZERO naked global fetch).
// 2. NEVER fabricates `today + N` dates or placeholder events when offline/unavailable.
// 3. ZERO personal ledger, account, or holding data is ever sent in outbound URLs.

import type { QuoteSessionClient } from './sessionClient'

export type PublicCalendarEventKind =
  | 'earnings'
  | 'dividend'
  | 'ex_dividend'
  | 'macro'
  | 'holiday'
  | 'ipo'
  | 'fund_report'

export type PublicCalendarDataQuality =
  | 'CONFIRMED'
  | 'REALTIME_ESTIMATE'
  | 'DELAYED'
  | 'CACHED'
  | 'PARTIAL'
  | 'UNAVAILABLE'

export interface PublicMarketCalendarEvent {
  id: string
  title: string
  date: string // YYYY-MM-DD
  startTimeUtc?: string
  endTimeUtc?: string
  kind: PublicCalendarEventKind
  market?: string
  symbol?: string
  description?: string
  source: string
  sourceUrl?: string
  verified: boolean
  dataQuality: PublicCalendarDataQuality
}

export interface PublicMarketCalendarResponse {
  events: PublicMarketCalendarEvent[]
  dataQuality: PublicCalendarDataQuality
  sourcesTried: string[]
  unavailableReason: string | null
  fetchedAt: string
}

const FED_FOMC_CALENDAR_URL = 'https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm'
const NASDAQ_EARNINGS_BASE_URL = 'https://api.nasdaq.com/api/calendar/earnings'

const MONTH_NAME_MAP: Readonly<Record<string, number>> = {
  january: 1,
  jan: 1,
  february: 2,
  feb: 2,
  march: 3,
  mar: 3,
  april: 4,
  apr: 4,
  may: 5,
  june: 6,
  jun: 6,
  july: 7,
  jul: 7,
  august: 8,
  aug: 8,
  september: 9,
  sep: 9,
  sept: 9,
  october: 10,
  oct: 10,
  november: 11,
  nov: 11,
  december: 12,
  dec: 12
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

function isValidIsoDate(iso: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return false
  const ms = Date.parse(`${iso}T00:00:00Z`)
  if (!Number.isFinite(ms)) return false
  return new Date(ms).toISOString().slice(0, 10) === iso
}

/**
 * Pure parser extracting official scheduled FOMC policy-decision dates from
 * `https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm`.
 * Returns ONLY verifiable dates explicitly listed on the official calendar (zero synthetic dates).
 */
export function parseFederalReserveFomcHtml(
  html: string,
  fromDateIso: string,
  maxDateIso?: string
): PublicMarketCalendarEvent[] {
  if (!html || html.length < 40) return []
  const out: PublicMarketCalendarEvent[] = []
  const seen = new Set<string>()

  // Locate year sections (`2026 FOMC Meetings`, `2027 FOMC Meetings`, etc.)
  const yearHeaderRe = /(20\d{2})\s+FOMC\s+Meetings/gi
  const sections: Array<{ year: number; start: number; end: number }> = []
  let ym: RegExpExecArray | null
  while ((ym = yearHeaderRe.exec(html)) !== null) {
    const year = Number.parseInt(ym[1], 10)
    if (sections.length > 0) {
      sections[sections.length - 1].end = ym.index
    }
    sections.push({ year, start: ym.index, end: html.length })
  }

  for (const sec of sections) {
    const chunk = html.slice(sec.start, sec.end)
    // Matches patterns like:
    // <div class="fomc-meeting__month ..."><strong>January</strong></div>
    // <div class="fomc-meeting__date ...">27-28*</div>
    // OR plain text "March 17-18" / "April/May 28-29"
    const rowRe =
      /fomc-meeting__month[^>]*>\s*(?:<[^>]+>\s*)*([A-Za-z]+)(?:\/([A-Za-z]+))?[\s\S]{0,240}?fomc-meeting__date[^>]*>\s*(?:<[^>]+>\s*)*(\d{1,2})(?:\s*[-–]\s*(\d{1,2}))?/gi
    let rm: RegExpExecArray | null
    while ((rm = rowRe.exec(chunk)) !== null) {
      const m1 = MONTH_NAME_MAP[rm[1].toLowerCase()]
      const m2 = rm[2] ? MONTH_NAME_MAP[rm[2].toLowerCase()] : m1
      const d1 = Number.parseInt(rm[3], 10)
      const d2 = rm[4] ? Number.parseInt(rm[4], 10) : d1
      const decisionMonth = rm[2] && d2 < d1 ? m2 : m1
      if (!decisionMonth || !Number.isInteger(d2) || d2 < 1 || d2 > 31) continue
      const isoDate = `${sec.year}-${pad2(decisionMonth)}-${pad2(d2)}`
      if (!isValidIsoDate(isoDate)) continue
      if (isoDate < fromDateIso) continue
      if (maxDateIso && isoDate > maxDateIso) continue
      if (seen.has(isoDate)) continue
      seen.add(isoDate)

      // US DST roughly March..October -> 18:00 UTC (2:00 PM EDT); standard -> 19:00 UTC (2:00 PM EST)
      const isDst = decisionMonth >= 4 && decisionMonth <= 10
      out.push({
        id: `fomc-${isoDate}`,
        title: 'Federal Reserve FOMC Rate Decision',
        date: isoDate,
        startTimeUtc: isDst ? '18:00' : '19:00',
        endTimeUtc: isDst ? '19:00' : '20:00',
        kind: 'macro',
        market: 'US',
        description: 'Official Federal Open Market Committee policy statement release.',
        source: 'federalreserve.gov',
        sourceUrl: FED_FOMC_CALENDAR_URL,
        verified: true,
        dataQuality: 'CONFIRMED'
      })
    }
  }

  return out.sort((a, b) => a.date.localeCompare(b.date))
}

interface NasdaqEarningsRow {
  symbol?: string | null
  name?: string | null
  time?: string | null
  fiscalQuarterEnding?: string | null
  epsForecast?: string | null
}

interface NasdaqEarningsPayload {
  data?: {
    rows?: NasdaqEarningsRow[] | null
  } | null
}

/**
 * Pure parser for public Nasdaq earnings calendar JSON (`api.nasdaq.com/api/calendar/earnings?date=YYYY-MM-DD`).
 * Marks rows with confirmed schedule time (`time-pre-market` / `time-after-hours`) as CONFIRMED;
 * rows with `time-not-supplied` remain verified=false / DELAYED so unverified times never pollute ICS exports.
 */
export function parseNasdaqEarningsJson(
  payload: unknown,
  dateIso: string,
  maxItems: number = 30
): PublicMarketCalendarEvent[] {
  if (!isValidIsoDate(dateIso) || !payload || typeof payload !== 'object') return []
  const rows = (payload as NasdaqEarningsPayload).data?.rows
  if (!Array.isArray(rows)) return []

  const out: PublicMarketCalendarEvent[] = []
  const seen = new Set<string>()
  for (const row of rows) {
    if (out.length >= maxItems) break
    const symbol = typeof row.symbol === 'string' ? row.symbol.trim().toUpperCase() : ''
    if (!symbol || !/^[A-Z0-9.-]{1,12}$/.test(symbol) || seen.has(symbol)) continue
    seen.add(symbol)

    const company = typeof row.name === 'string' && row.name.trim() ? row.name.trim() : symbol
    const rawTime = typeof row.time === 'string' ? row.time.trim().toLowerCase() : ''
    let startTimeUtc: string | undefined
    let endTimeUtc: string | undefined
    let verified = false
    if (rawTime.includes('pre-market')) {
      startTimeUtc = '12:00'
      endTimeUtc = '13:30'
      verified = true
    } else if (rawTime.includes('after-hours')) {
      startTimeUtc = '20:30'
      endTimeUtc = '22:00'
      verified = true
    }

    const quarter =
      typeof row.fiscalQuarterEnding === 'string' && row.fiscalQuarterEnding.trim()
        ? row.fiscalQuarterEnding.trim()
        : null
    const descParts: string[] = []
    if (quarter) descParts.push(`Fiscal Quarter Ending ${quarter}`)
    if (typeof row.epsForecast === 'string' && row.epsForecast.trim()) {
      descParts.push(`Consensus EPS ${row.epsForecast.trim()}`)
    }

    out.push({
      id: `nasdaq-earn-${dateIso}-${symbol}`,
      title: `${company} (${symbol}) Earnings`,
      date: dateIso,
      startTimeUtc,
      endTimeUtc,
      kind: 'earnings',
      market: 'US',
      symbol,
      description: descParts.length > 0 ? descParts.join(' · ') : undefined,
      source: 'api.nasdaq.com',
      sourceUrl: `${NASDAQ_EARNINGS_BASE_URL}?date=${dateIso}`,
      verified,
      dataQuality: verified ? 'CONFIRMED' : 'PARTIAL'
    })
  }
  return out
}

function listUpcomingWeekdayDates(fromIso: string, count: number): string[] {
  const out: string[] = []
  const baseMs = Date.parse(`${fromIso}T00:00:00Z`)
  if (!Number.isFinite(baseMs)) return out
  let offset = 0
  while (out.length < count && offset < 30) {
    const dt = new Date(baseMs + offset * 86_400_000)
    const day = dt.getUTCDay()
    if (day !== 0 && day !== 6) {
      out.push(dt.toISOString().slice(0, 10))
    }
    offset += 1
  }
  return out
}

export async function fetchPublicMarketCalendar(options: {
  intelSessionClient?: QuoteSessionClient
  nowProvider?: () => Date
  daysAhead?: number
  signal?: AbortSignal
}): Promise<PublicMarketCalendarResponse> {
  const now = (options.nowProvider ?? (() => new Date()))()
  const nowIso = now.toISOString()
  const todayIso = nowIso.slice(0, 10)
  const daysAhead = Math.max(1, Math.min(30, Math.floor(options.daysAhead ?? 10)))
  const maxMacroIso = new Date(now.getTime() + 180 * 86_400_000).toISOString().slice(0, 10)

  if (!options.intelSessionClient) {
    return {
      events: [],
      dataQuality: 'UNAVAILABLE',
      sourcesTried: [],
      unavailableReason: 'NO_INTEL_POLICY_CLIENT',
      fetchedAt: nowIso
    }
  }

  const client = options.intelSessionClient
  const sourcesTried: string[] = []
  const allEvents: PublicMarketCalendarEvent[] = []
  let anySourceSucceeded = false

  // 1. Official Federal Reserve FOMC Calendar
  const fomcPromise = (async () => {
    sourcesTried.push('federalreserve.gov')
    try {
      const resp = await client.fetch(FED_FOMC_CALENDAR_URL, {
        timeoutMs: 5_000,
        signal: options.signal,
        headers: { Accept: 'text/html,application/xhtml+xml' }
      })
      if (resp.status >= 200 && resp.status < 300) {
        anySourceSucceeded = true
        const parsed = parseFederalReserveFomcHtml(resp.text(), todayIso, maxMacroIso)
        allEvents.push(...parsed)
      }
    } catch {
      // Honest degradation handled below
    }
  })()

  // 2. Public Nasdaq Earnings Calendar for the next upcoming trading weekdays (max 5 probes)
  const earningDates = listUpcomingWeekdayDates(todayIso, Math.min(5, daysAhead))
  const earningsPromise = (async () => {
    sourcesTried.push('api.nasdaq.com')
    await Promise.all(
      earningDates.map(async (dateIso) => {
        try {
          const resp = await client.fetch(
            `${NASDAQ_EARNINGS_BASE_URL}?date=${encodeURIComponent(dateIso)}`,
            {
              timeoutMs: 4_500,
              signal: options.signal,
              headers: {
                Accept: 'application/json, text/plain, */*'
              }
            }
          )
          if (resp.status >= 200 && resp.status < 300) {
            anySourceSucceeded = true
            const parsed = parseNasdaqEarningsJson(resp.json(), dateIso, 20)
            allEvents.push(...parsed)
          }
        } catch {
          // Honest degradation handled below
        }
      })
    )
  })()

  await Promise.all([fomcPromise, earningsPromise])

  const deduped = Array.from(new Map(allEvents.map((ev) => [ev.id, ev])).values()).sort(
    (a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id)
  )

  if (!anySourceSucceeded) {
    return {
      events: [],
      dataQuality: 'UNAVAILABLE',
      sourcesTried,
      unavailableReason: 'PUBLIC_CALENDAR_FETCH_UNAVAILABLE',
      fetchedAt: nowIso
    }
  }

  const hasConfirmed = deduped.some((e) => e.verified && e.dataQuality === 'CONFIRMED')
  return {
    events: deduped,
    dataQuality: deduped.length === 0 ? 'CONFIRMED' : hasConfirmed ? 'CONFIRMED' : 'PARTIAL',
    sourcesTried,
    unavailableReason: null,
    fetchedAt: nowIso
  }
}
