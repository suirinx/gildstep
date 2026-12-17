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
  originalTimeDisplay?: string
  beijingTimeDisplay?: string
  session?: 'BMO' | 'AMC' | 'TBD' | 'EXACT'
  marketCapUsd?: number | null
  kind: PublicCalendarEventKind
  market?: string
  symbol?: string
  description?: string
  source: string
  sourceUrl?: string
  verified: boolean
  isIcsEligible?: boolean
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
      const startUtcHour = isDst ? 18 : 19
      const bjDate = new Date(
        Date.UTC(sec.year, decisionMonth - 1, d2, startUtcHour, 0, 0) + 8 * 3600_000
      )
      const bjDisplay = `${bjDate.getUTCFullYear()}-${pad2(bjDate.getUTCMonth() + 1)}-${pad2(bjDate.getUTCDate())} ${pad2(bjDate.getUTCHours())}:00 (北京时间)`
      const origDisplay = `${isoDate} 14:00 ${isDst ? 'EDT' : 'EST'}`
      out.push({
        id: `fomc-${isoDate}`,
        title: 'Federal Reserve FOMC Rate Decision',
        date: isoDate,
        startTimeUtc: isDst ? '18:00' : '19:00',
        endTimeUtc: isDst ? '19:00' : '20:00',
        originalTimeDisplay: origDisplay,
        beijingTimeDisplay: bjDisplay,
        session: 'EXACT',
        marketCapUsd: null,
        kind: 'macro',
        market: 'US',
        description: `FOMC policy statement release · ${origDisplay} · ${bjDisplay}`,
        source: 'federalreserve.gov',
        sourceUrl: FED_FOMC_CALENDAR_URL,
        verified: true,
        isIcsEligible: true,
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
  marketCap?: string | number | null
  fiscalQuarterEnding?: string | null
  epsForecast?: string | null
}

function parsePublicNasdaqCap(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) return raw
  if (typeof raw !== 'string') return null
  const clean = raw.replace(/[$,\s]/g, '').toUpperCase()
  if (!clean || clean === 'N/A' || clean === '--') return null
  const m = clean.match(/^(\d+(?:\.\d+)?)([TBMK])?$/)
  if (!m) return null
  const n = Number.parseFloat(m[1])
  if (!Number.isFinite(n) || n < 0) return null
  const mult = m[2] === 'T' ? 1e12 : m[2] === 'B' ? 1e9 : m[2] === 'M' ? 1e6 : m[2] === 'K' ? 1e3 : 1
  return Math.round(n * mult)
}

interface NasdaqEarningsPayload {
  data?: {
    rows?: NasdaqEarningsRow[] | null
  } | null
}

/**
 * Pure parser for public Nasdaq earnings calendar JSON (`api.nasdaq.com/api/calendar/earnings?date=YYYY-MM-DD`).
 * Round 6 Truthfulness:
 * - Sorts earnings by marketCap descending (NOT alphabetical `AACG`!).
 * - NEVER fabricates exact clock times (`12:00`/`20:30`) as verified for BMO/AMC:
 *   tags `session: 'BMO' | 'AMC' | 'TBD'`, `verified: false`, `isIcsEligible: false` so unverified clocks
 *   never pollute exact-time ICS exports!
 */
export function parseNasdaqEarningsJson(
  payload: unknown,
  dateIso: string,
  maxItems: number = 30
): PublicMarketCalendarEvent[] {
  if (!isValidIsoDate(dateIso) || !payload || typeof payload !== 'object') return []
  const rows = (payload as NasdaqEarningsPayload).data?.rows
  if (!Array.isArray(rows)) return []

  const candidates: Array<{ row: NasdaqEarningsRow; symbol: string; marketCapUsd: number | null }> = []
  const seen = new Set<string>()
  for (const row of rows) {
    const symbol = typeof row.symbol === 'string' ? row.symbol.trim().toUpperCase() : ''
    if (!symbol || !/^[A-Z0-9.-]{1,12}$/.test(symbol) || seen.has(symbol)) continue
    seen.add(symbol)
    candidates.push({ row, symbol, marketCapUsd: parsePublicNasdaqCap(row.marketCap) })
  }

  candidates.sort((a, b) => {
    const capDiff = (b.marketCapUsd ?? -1) - (a.marketCapUsd ?? -1)
    if (capDiff !== 0) return capDiff
    return a.symbol.localeCompare(b.symbol)
  })

  const out: PublicMarketCalendarEvent[] = []
  for (const { row, symbol, marketCapUsd } of candidates.slice(0, maxItems)) {
    const company = typeof row.name === 'string' && row.name.trim() ? row.name.trim() : symbol
    const rawTime = typeof row.time === 'string' ? row.time.trim().toLowerCase() : ''
    const session: 'BMO' | 'AMC' | 'TBD' = rawTime.includes('pre-market')
      ? 'BMO'
      : rawTime.includes('after-hours')
        ? 'AMC'
        : 'TBD'

    const quarter =
      typeof row.fiscalQuarterEnding === 'string' && row.fiscalQuarterEnding.trim()
        ? row.fiscalQuarterEnding.trim()
        : null
    const descParts: string[] = [
      session === 'BMO' ? 'Pre-Market (BMO, exact clock TBD)' : session === 'AMC' ? 'After-Hours (AMC, exact clock TBD)' : 'Session TBD'
    ]
    if (quarter) descParts.push(`Fiscal Quarter Ending ${quarter}`)
    if (typeof row.epsForecast === 'string' && row.epsForecast.trim()) {
      descParts.push(`Consensus EPS ${row.epsForecast.trim()}`)
    }

    out.push({
      id: `nasdaq-earn-${dateIso}-${symbol}`,
      title: `${company} (${symbol}) Earnings`,
      date: dateIso,
      session,
      marketCapUsd,
      kind: 'earnings',
      market: 'US',
      symbol,
      description: descParts.join(' · '),
      source: 'api.nasdaq.com',
      sourceUrl: `${NASDAQ_EARNINGS_BASE_URL}?date=${dateIso}`,
      verified: false,
      isIcsEligible: false,
      dataQuality: 'PARTIAL'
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

  const deduped = Array.from(new Map(allEvents.map((ev) => [ev.id, ev])).values()).sort((a, b) => {
    const aMacro = a.kind === 'macro' ? 0 : 1
    const bMacro = b.kind === 'macro' ? 0 : 1
    if (aMacro !== bMacro) return aMacro - bMacro
    if (a.kind === 'earnings' && b.kind === 'earnings') {
      const capDiff = (b.marketCapUsd ?? -1) - (a.marketCapUsd ?? -1)
      if (capDiff !== 0) return capDiff
    }
    return a.date.localeCompare(b.date) || a.id.localeCompare(b.id)
  })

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
