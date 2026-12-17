// Real Public Macro & Earnings Calendar Service with Strict Portfolio Isolation
// (Round 5 Batches 3-5 Foundation).
//
// HARD TRUTHFULNESS & ISOLATION INVARIANTS:
// 1. ZERO `today + N` synthetic calendar fabrication! Events come strictly from verified official
//    public endpoints (`www.federalreserve.gov`, `www.bls.gov`, `api.nasdaq.com`) via `MarketIntelPolicy`.
// 2. Every event carries Beijing time (`Asia/Shanghai`, UTC+8) + original timezone + official URL +
//    explicit `verificationState` (`confirmed | estimated | unverified`) & `isIcsEligible`.
// 3. Portfolio relevance strictly isolates `heldFundCodes`, `watchlistFundCodes`, and `comparisonFundCodes`:
//    - Watchlist and comparison funds NEVER pollute `isHeldRelated` ("与我相关")!
//    - Same fund held across multiple accounts is strictly deduplicated by `fundCode` so `heldFundCount`
//      never double-counts across accounts!

import {
  createCredibilityMetadata,
  createUnavailableCredibility,
  type DataCredibilityMetadata
} from '../../../shared/engine/dataCredibility'
import { normalizeUnderlyingKey } from '../../../shared/engine/lookthrough'
import type { RealCalendarEventRecord } from '../../../shared/schemas/round5Contracts'
import { APP_USER_AGENT } from '../../appVersion'
import { createPolicyScopedFetch, type PolicyFetchFn } from '../sync/NetworkPolicies'

export const FED_FOMC_CALENDAR_URL = 'https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm' as const
export const BLS_SCHEDULE_URL = 'https://www.bls.gov/schedule/news_release/cpi.htm' as const
export const NASDAQ_EARNINGS_CALENDAR_BASE = 'https://api.nasdaq.com/api/calendar/earnings' as const

export interface EnrichedRealCalendarEvent extends RealCalendarEventRecord {
  originalTimezone: string
  originalTimeDisplay: string
  beijingTimeDisplay: string
  /** Strictly true ONLY when matched by `heldDirectSymbols` or `heldFunds` (NEVER watchlist/comparison!). */
  isHeldRelated: boolean
  matchedDirectly: boolean
  /** Deduplicated across accounts by canonical `fundCode`. */
  matchedHeldFundCodes: string[]
  matchedHeldFundNames: string[]
  heldFundCount: number
  /** Strictly isolated from `isHeldRelated` — never pollutes "与我相关". */
  matchedWatchlistFundCodes: string[]
  matchedComparisonFundCodes: string[]
}

export interface CalendarFundOwnershipInput {
  fundCode: string
  fundName: string
  /** Account ID (multiple accounts holding the same fundCode are strictly deduplicated!). */
  accountId?: string
  holdings: ReadonlyArray<{ underlyingSymbol?: string; symbol?: string }>
}

export interface CalendarRelevanceScope {
  heldDirectSymbols?: readonly string[]
  heldFunds?: readonly CalendarFundOwnershipInput[]
  watchlistFunds?: readonly CalendarFundOwnershipInput[]
  comparisonFunds?: readonly CalendarFundOwnershipInput[]
}

export interface RealCalendarFetchResult {
  events: EnrichedRealCalendarEvent[]
  retryable: boolean
  credibility: DataCredibilityMetadata
}

export interface RealCalendarServiceOptions {
  fetchFn?: PolicyFetchFn
  nowProvider?: () => Date
  timeoutMs?: number
}

const MONTH_NAME_TO_NUM: Readonly<Record<string, number>> = {
  january: 1, jan: 1,
  february: 2, feb: 2,
  march: 3, mar: 3,
  april: 4, apr: 4,
  may: 5,
  june: 6, jun: 6,
  july: 7, jul: 7,
  august: 8, aug: 8,
  september: 9, sep: 9, sept: 9,
  october: 10, oct: 10,
  november: 11, nov: 11,
  december: 12, dec: 12
}

/**
 * Computes US Eastern Time UTC offset (-4 EDT or -5 EST) deterministically without host TZ reliance.
 * US DST: second Sunday in March -> first Sunday in November.
 */
function isUsEasternDst(year: number, month: number, day: number): boolean {
  if (month < 3 || month > 11) return false
  if (month > 3 && month < 11) return true
  if (month === 3) {
    const firstDayDow = new Date(Date.UTC(year, 2, 1)).getUTCDay()
    const secondSunday = 1 + ((7 - firstDayDow) % 7) + 7
    return day >= secondSunday
  }
  const firstDayDow = new Date(Date.UTC(year, 10, 1)).getUTCDay()
  const firstSunday = 1 + ((7 - firstDayDow) % 7)
  return day < firstSunday
}

function buildEasternEventTimes(
  dateIso: string,
  easternHour: number,
  easternMinute: number,
  durationMinutes: number
): {
  startUtcIso: string
  endUtcIso: string
  originalTimeDisplay: string
  beijingTimeDisplay: string
} {
  const [y, m, d] = dateIso.split('-').map((n) => Number.parseInt(n, 10))
  const dst = isUsEasternDst(y, m, d)
  const utcOffsetHours = dst ? 4 : 5 // ET -> UTC add 4h (EDT) or 5h (EST)
  const startMs = Date.UTC(y, m - 1, d, easternHour + utcOffsetHours, easternMinute, 0)
  const endMs = startMs + durationMinutes * 60_000
  const startUtcIso = new Date(startMs).toISOString()
  const endUtcIso = new Date(endMs).toISOString()

  const bj = new Date(startMs + 8 * 3600_000)
  const bjStr = `${bj.getUTCFullYear()}-${String(bj.getUTCMonth() + 1).padStart(2, '0')}-${String(bj.getUTCDate()).padStart(2, '0')} ${String(bj.getUTCHours()).padStart(2, '0')}:${String(bj.getUTCMinutes()).padStart(2, '0')} (北京时间)`
  const origStr = `${dateIso} ${String(easternHour).padStart(2, '0')}:${String(easternMinute).padStart(2, '0')} ${dst ? 'EDT' : 'EST'}`

  return {
    startUtcIso,
    endUtcIso,
    originalTimeDisplay: origStr,
    beijingTimeDisplay: bjStr
  }
}

/**
 * Parses Nasdaq earnings `marketCap` strings (e.g. "$3,450,000,000,000", "$125.4B", "$840M") into USD.
 */
export function parseNasdaqMarketCapUsd(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) return raw
  if (typeof raw !== 'string') return null
  const clean = raw.replace(/[$,\s]/g, '').toUpperCase()
  if (!clean || clean === 'N/A' || clean === '--') return null
  const m = clean.match(/^(\d+(?:\.\d+)?)([TBMK])?$/)
  if (!m) return null
  const num = Number.parseFloat(m[1])
  if (!Number.isFinite(num) || num < 0) return null
  const unit = m[2]
  const mult = unit === 'T' ? 1e12 : unit === 'B' ? 1e9 : unit === 'M' ? 1e6 : unit === 'K' ? 1e3 : 1
  return Math.round(num * mult)
}

/**
 * Priority sorter for Market Calendar (Round 6):
 * 1. Held-related (`isHeldRelated === true`, direct match first, then `heldFundCount` desc)
 * 2. Watchlist-related (`matchedWatchlistFundCodes.length > 0`)
 * 3. Major macro (`MACRO_FOMC` / `MACRO_CPI` / `MACRO_NFP` / high importance)
 * 4. Major market-cap earnings descending (`marketCapUsd` desc, NEVER alphabetical AACG!)
 * 5. Date ascending (`dateIso`), then id.
 */
export function sortCalendarEventsByPriority(
  events: readonly EnrichedRealCalendarEvent[]
): EnrichedRealCalendarEvent[] {
  const rankOf = (ev: EnrichedRealCalendarEvent): number => {
    if (ev.isHeldRelated) return 0
    if (ev.matchedWatchlistFundCodes.length > 0) return 1
    if (ev.kind === 'MACRO_FOMC' || ev.kind === 'MACRO_CPI' || ev.kind === 'MACRO_NFP' || ev.importance === 'high') {
      return 2
    }
    if (ev.kind === 'EARNINGS') return 3
    return 4
  }

  return [...events].sort((a, b) => {
    const ra = rankOf(a)
    const rb = rankOf(b)
    if (ra !== rb) return ra - rb
    if (ra === 0) {
      if (a.matchedDirectly !== b.matchedDirectly) return a.matchedDirectly ? -1 : 1
      if (b.heldFundCount !== a.heldFundCount) return b.heldFundCount - a.heldFundCount
    }
    if (a.kind === 'EARNINGS' && b.kind === 'EARNINGS') {
      const capA = a.marketCapUsd ?? -1
      const capB = b.marketCapUsd ?? -1
      if (capB !== capA) return capB - capA
    }
    if (a.dateIso !== b.dateIso) return a.dateIso.localeCompare(b.dateIso)
    return a.id.localeCompare(b.id)
  })
}

/**
 * Parses official Federal Reserve FOMC calendar HTML into confirmed timed macro events.
 * Strictly ignores malformed or unparseable rows; NEVER invents `today + N` dates.
 */
export function parseFedFomcCalendarHtml(
  html: string,
  fetchedAt: string
): EnrichedRealCalendarEvent[] {
  const events: EnrichedRealCalendarEvent[] = []
  const seenDates = new Set<string>()

  // Match official Fed panel blocks: <h4>2026 FOMC Meetings</h4> ... fomc-meeting__month / fomc-meeting__date
  const yearSections = html.split(/(?=<div[^>]*class="[^"]*panel[^"]*"[^>]*>|<h4[^>]*>\s*20\d{2}\s+FOMC)/i)

  for (const section of yearSections) {
    const yearMatch = section.match(/\b(20\d{2})\s+FOMC\s+Meetings/i)
    if (!yearMatch) continue
    const year = Number.parseInt(yearMatch[1], 10)

    const rowRegex =
      /fomc-meeting__month[^>]*>[\s\S]*?<strong>([^<]+)<\/strong>[\s\S]*?fomc-meeting__date[^>]*>([^<]+)</gi
    let m: RegExpExecArray | null
    while ((m = rowRegex.exec(section)) !== null) {
      const monthRaw = m[1].trim()
      const dayRaw = m[2].replace(/\*/g, '').trim()

      // Handle cross-month meetings e.g. "April/May" + "30-1" or "Jan/Feb" + "31-1"
      const monthParts = monthRaw.split(/[/-]/).map((s) => s.trim().toLowerCase())
      const dayParts = dayRaw.split(/[-–—]/).map((s) => Number.parseInt(s.replace(/\D/g, ''), 10))
      const decisionMonthName = monthParts[monthParts.length - 1]
      const decisionDay = dayParts[dayParts.length - 1]
      const monthNum = MONTH_NAME_TO_NUM[decisionMonthName]

      if (!monthNum || !Number.isFinite(decisionDay) || decisionDay < 1 || decisionDay > 31) {
        continue
      }

      const dateIso = `${year}-${String(monthNum).padStart(2, '0')}-${String(decisionDay).padStart(2, '0')}`
      if (seenDates.has(dateIso)) continue
      seenDates.add(dateIso)

      const hasSep = m[2].includes('*')
      // FOMC policy statement releases at 14:00 US Eastern
      const times = buildEasternEventTimes(dateIso, 14, 0, 60)

      events.push({
        id: `macro-fomc-${dateIso}`,
        kind: 'MACRO_FOMC',
        verificationState: 'confirmed',
        isIcsEligible: true,
        session: 'EXACT',
        marketCapUsd: null,
        dateIso,
        startUtcIso: times.startUtcIso,
        endUtcIso: times.endUtcIso,
        symbol: '^GSPC',
        market: 'US',
        titleZh: hasSep ? '美联储 FOMC 利率决议与经济预测点阵图' : '美联储 FOMC 利率决议',
        titleEn: hasSep ? 'Federal Reserve FOMC Rate Decision & SEP Dot Plot' : 'Federal Reserve FOMC Rate Decision',
        descriptionZh: `官方美联储 FOMC 政策声明发布时间：${times.originalTimeDisplay}（${times.beijingTimeDisplay}）`,
        descriptionEn: `Official Federal Reserve FOMC statement release at ${times.originalTimeDisplay} (${times.beijingTimeDisplay})`,
        importance: 'high',
        credibility: createCredibilityMetadata({
          source: 'federal_reserve_official',
          sourceUrl: FED_FOMC_CALENDAR_URL,
          fetchedAt,
          observedAt: fetchedAt,
          effectiveDate: dateIso,
          dataQuality: 'CONFIRMED',
          methodology: 'fed-fomc-official-html'
        }),
        originalTimezone: 'America/New_York',
        originalTimeDisplay: times.originalTimeDisplay,
        beijingTimeDisplay: times.beijingTimeDisplay,
        isHeldRelated: false,
        matchedDirectly: false,
        matchedHeldFundCodes: [],
        matchedHeldFundNames: [],
        heldFundCount: 0,
        matchedWatchlistFundCodes: [],
        matchedComparisonFundCodes: []
      })
    }
  }

  return events.sort((a, b) => a.dateIso.localeCompare(b.dateIso))
}

/**
 * Parses official BLS CPI release schedule HTML table into confirmed timed macro events (08:30 US Eastern).
 */
export function parseBlsCpiScheduleHtml(
  html: string,
  fetchedAt: string
): EnrichedRealCalendarEvent[] {
  const events: EnrichedRealCalendarEvent[] = []
  const seenDates = new Set<string>()
  const dateRe = /\b(January|February|March|April|May|June|July|August|September|October|November|December|Jan\.|Feb\.|Mar\.|Apr\.|Aug\.|Sep\.|Sept\.|Oct\.|Nov\.|Dec\.)\s+(\d{1,2}),\s+(20\d{2})\b/gi

  let m: RegExpExecArray | null
  while ((m = dateRe.exec(html)) !== null) {
    const monthKey = m[1].replace(/\.$/, '').toLowerCase()
    const monthNum = MONTH_NAME_TO_NUM[monthKey]
    const day = Number.parseInt(m[2], 10)
    const year = Number.parseInt(m[3], 10)
    if (!monthNum || day < 1 || day > 31) continue

    const dateIso = `${year}-${String(monthNum).padStart(2, '0')}-${String(day).padStart(2, '0')}`
    if (seenDates.has(dateIso)) continue
    seenDates.add(dateIso)

    const times = buildEasternEventTimes(dateIso, 8, 30, 30)
    events.push({
      id: `macro-bls-cpi-${dateIso}`,
      kind: 'MACRO_CPI',
      verificationState: 'confirmed',
      isIcsEligible: true,
      session: 'EXACT',
      marketCapUsd: null,
      dateIso,
      startUtcIso: times.startUtcIso,
      endUtcIso: times.endUtcIso,
      symbol: '^NDX',
      market: 'US',
      titleZh: '美国劳工统计局 CPI 通胀数据发布',
      titleEn: 'U.S. BLS Consumer Price Index (CPI) Release',
      descriptionZh: `官方 BLS CPI 发布时间：${times.originalTimeDisplay}（${times.beijingTimeDisplay}）`,
      descriptionEn: `Official U.S. BLS CPI release at ${times.originalTimeDisplay} (${times.beijingTimeDisplay})`,
      importance: 'high',
      credibility: createCredibilityMetadata({
        source: 'us_bls_official',
        sourceUrl: BLS_SCHEDULE_URL,
        fetchedAt,
        observedAt: fetchedAt,
        effectiveDate: dateIso,
        dataQuality: 'CONFIRMED',
        methodology: 'bls-official-cpi-schedule'
      }),
      originalTimezone: 'America/New_York',
      originalTimeDisplay: times.originalTimeDisplay,
      beijingTimeDisplay: times.beijingTimeDisplay,
      isHeldRelated: false,
      matchedDirectly: false,
      matchedHeldFundCodes: [],
      matchedHeldFundNames: [],
      heldFundCount: 0,
      matchedWatchlistFundCodes: [],
      matchedComparisonFundCodes: []
    })
  }

  return events.sort((a, b) => a.dateIso.localeCompare(b.dateIso))
}

/**
 * Strictly annotates calendar events with portfolio relevance:
 * - `isHeldRelated` reflects ONLY `heldDirectSymbols` and `heldFunds`.
 * - `watchlistFunds` and `comparisonFunds` NEVER set `isHeldRelated = true` (zero pollution!).
 * - Multiple accounts holding the same fund code are strictly deduplicated by `fundCode` so
 *   `heldFundCount` counts distinct held funds, not duplicate account rows!
 */
export function annotateCalendarPortfolioRelevance(
  events: readonly EnrichedRealCalendarEvent[],
  scope: CalendarRelevanceScope
): EnrichedRealCalendarEvent[] {
  const heldDirectSet = new Set<string>()
  for (const s of scope.heldDirectSymbols ?? []) {
    const key = normalizeUnderlyingKey(s)
    if (key) heldDirectSet.add(key)
  }

  const buildFundLookup = (funds: readonly CalendarFundOwnershipInput[] | undefined) => {
    // Map underlyingKey -> Map<canonicalFundCode, fundName> (strictly deduplicates across accounts!)
    const byUnderlying = new Map<string, Map<string, string>>()
    for (const fund of funds ?? []) {
      const fCode = fund.fundCode.trim().toUpperCase()
      if (!fCode) continue
      const fName = fund.fundName.trim() || fCode
      for (const h of fund.holdings ?? []) {
        const rawSym = h.underlyingSymbol ?? h.symbol ?? ''
        const key = normalizeUnderlyingKey(rawSym)
        if (!key) continue
        let fMap = byUnderlying.get(key)
        if (!fMap) {
          fMap = new Map<string, string>()
          byUnderlying.set(key, fMap)
        }
        if (!fMap.has(fCode)) {
          fMap.set(fCode, fName)
        }
      }
    }
    return byUnderlying
  }

  const heldFundsByUnderlying = buildFundLookup(scope.heldFunds)
  const watchlistFundsByUnderlying = buildFundLookup(scope.watchlistFunds)
  const comparisonFundsByUnderlying = buildFundLookup(scope.comparisonFunds)

  return events.map((ev) => {
    const symKey = ev.symbol ? normalizeUnderlyingKey(ev.symbol) : ''
    if (!symKey) {
      return {
        ...ev,
        isHeldRelated: false,
        matchedDirectly: false,
        matchedHeldFundCodes: [],
        matchedHeldFundNames: [],
        heldFundCount: 0,
        matchedWatchlistFundCodes: [],
        matchedComparisonFundCodes: []
      }
    }

    const matchedDirectly = heldDirectSet.has(symKey)
    const heldMap = heldFundsByUnderlying.get(symKey)
    const matchedHeldFundCodes = heldMap ? Array.from(heldMap.keys()).sort() : []
    const matchedHeldFundNames = heldMap
      ? matchedHeldFundCodes.map((code) => heldMap.get(code)!)
      : []

    const watchMap = watchlistFundsByUnderlying.get(symKey)
    const compMap = comparisonFundsByUnderlying.get(symKey)

    const matchedWatchlistFundCodes = watchMap ? Array.from(watchMap.keys()).sort() : []
    const matchedComparisonFundCodes = compMap ? Array.from(compMap.keys()).sort() : []

    return {
      ...ev,
      isHeldRelated: matchedDirectly || matchedHeldFundCodes.length > 0,
      matchedDirectly,
      matchedHeldFundCodes,
      matchedHeldFundNames,
      heldFundCount: matchedHeldFundCodes.length,
      matchedWatchlistFundCodes,
      matchedComparisonFundCodes
    }
  })
}

export class RealCalendarService {
  private readonly scopedFetch: PolicyFetchFn
  private readonly nowProvider: () => Date
  private readonly timeoutMs: number

  constructor(options: RealCalendarServiceOptions = {}) {
    this.scopedFetch = createPolicyScopedFetch('MarketIntelPolicy', options.fetchFn)
    this.nowProvider = options.nowProvider ?? (() => new Date())
    this.timeoutMs = Math.max(1_000, Math.min(30_000, options.timeoutMs ?? 10_000))
  }

  private async fetchText(url: string, accept: string, signal?: AbortSignal): Promise<string> {
    const controller = new AbortController()
    const onAbort = (): void => controller.abort()
    signal?.addEventListener('abort', onAbort, { once: true })
    const timer = setTimeout(() => controller.abort(), this.timeoutMs)
    try {
      const res = await this.scopedFetch(url, {
        method: 'GET',
        headers: {
          Accept: accept,
          'User-Agent': APP_USER_AGENT
        },
        signal: controller.signal
      })
      if (!res.ok) {
        throw new Error(`Calendar upstream HTTP ${res.status}`)
      }
      return await res.text()
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
  }

  /**
   * Fetches official Federal Reserve FOMC & BLS CPI macro calendar schedules strictly via `MarketIntelPolicy`.
   * Zero `today + N` synthetic fallback when offline!
   */
  public async fetchPublicMacroCalendar(options?: {
    fromDateIso?: string
    toDateIso?: string
    signal?: AbortSignal
  }): Promise<RealCalendarFetchResult> {
    const fetchedAt = this.nowProvider().toISOString()
    const events: EnrichedRealCalendarEvent[] = []
    let fedOk = false
    let blsOk = false

    try {
      const fedHtml = await this.fetchText(FED_FOMC_CALENDAR_URL, 'text/html', options?.signal)
      const fomcEvents = parseFedFomcCalendarHtml(fedHtml, fetchedAt)
      if (fomcEvents.length > 0) {
        fedOk = true
        events.push(...fomcEvents)
      }
    } catch {
      // Handled honestly below
    }

    try {
      const blsHtml = await this.fetchText(BLS_SCHEDULE_URL, 'text/html', options?.signal)
      const cpiEvents = parseBlsCpiScheduleHtml(blsHtml, fetchedAt)
      if (cpiEvents.length > 0) {
        blsOk = true
        events.push(...cpiEvents)
      }
    } catch {
      // Handled honestly below
    }

    const filtered = events
      .filter((e) => {
        if (options?.fromDateIso && e.dateIso < options.fromDateIso) return false
        if (options?.toDateIso && e.dateIso > options.toDateIso) return false
        return true
      })
      .sort((a, b) => a.dateIso.localeCompare(b.dateIso) || a.id.localeCompare(b.id))

    if (!fedOk && !blsOk) {
      return {
        events: [],
        retryable: true,
        credibility: createUnavailableCredibility({
          source: 'official_macro_calendar',
          sourceUrl: FED_FOMC_CALENDAR_URL,
          fetchedAt,
          reasonCode: 'MACRO_CALENDAR_UNAVAILABLE',
          reasonZh: '美联储/BLS 官方宏观日程暂不可达，未生成任何估算日期，请检查网络后重试',
          reasonEn: 'Official Federal Reserve / BLS macro calendars unavailable; no synthetic dates generated'
        })
      }
    }

    return {
      events: filtered,
      retryable: !fedOk || !blsOk,
      credibility: createCredibilityMetadata({
        source: [fedOk ? 'federal_reserve_official' : null, blsOk ? 'us_bls_official' : null]
          .filter(Boolean)
          .join('+'),
        sourceUrl: FED_FOMC_CALENDAR_URL,
        fetchedAt,
        observedAt: fetchedAt,
        dataQuality: fedOk && blsOk ? 'CONFIRMED' : 'PARTIAL',
        methodology: 'official-macro-release-schedule'
      })
    }
  }

  /**
   * Fetches real public US earnings calendar for a date (`YYYY-MM-DD`) via Nasdaq public API on `MarketIntelPolicy`,
   * applying strict `heldFunds` vs `watchlistFunds` vs `comparisonFunds` isolation.
   */
  public async fetchPublicEarningsCalendar(
    dateIso: string,
    scope: CalendarRelevanceScope = {},
    options?: { signal?: AbortSignal }
  ): Promise<RealCalendarFetchResult> {
    const fetchedAt = this.nowProvider().toISOString()
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateIso)) {
      return {
        events: [],
        retryable: false,
        credibility: createUnavailableCredibility({
          source: 'nasdaq_earnings_calendar',
          fetchedAt,
          reasonCode: 'INVALID_DATE',
          reasonZh: '财报日历查询日期格式无效',
          reasonEn: 'Invalid YYYY-MM-DD date for earnings calendar'
        })
      }
    }

    const url = `${NASDAQ_EARNINGS_CALENDAR_BASE}?date=${encodeURIComponent(dateIso)}`
    try {
      const text = await this.fetchText(url, 'application/json', options?.signal)
      const json = JSON.parse(text) as {
        data?: {
          rows?: Array<{
            symbol?: string
            name?: string
            time?: string
            marketCap?: string | number
            epsForecast?: string
            fiscalQuarterEnding?: string
          }> | null
        }
      }

      const rawRows = json.data?.rows ?? []
      const baseEvents: EnrichedRealCalendarEvent[] = []
      const seenSyms = new Set<string>()

      for (const row of rawRows) {
        const sym = (row.symbol ?? '').trim().toUpperCase()
        const name = (row.name ?? '').trim() || sym
        if (!sym || seenSyms.has(sym)) continue
        seenSyms.add(sym)

        const rawTime = (row.time ?? '').toLowerCase()
        const isPre = rawTime.includes('pre-market')
        const isAfter = rawTime.includes('after-hours')
        const session: 'BMO' | 'AMC' | 'TBD' = isPre ? 'BMO' : isAfter ? 'AMC' : 'TBD'
        // Round 6 Truthfulness: NEVER fabricate exact 07:30 / 16:15 confirmed clock times from BMO/AMC!
        // Mark BMO/AMC honestly as `estimated` with `isIcsEligible: false` and `startUtcIso: null`
        // so unverified-clock events NEVER pollute exact-time ICS calendar exports!
        const verificationState: RealCalendarEventRecord['verificationState'] =
          isPre || isAfter ? 'estimated' : 'unverified'
        const marketCapUsd = parseNasdaqMarketCapUsd(row.marketCap)

        const sessionZh = isPre ? '美股盘前 (BMO)' : isAfter ? '美股盘后 (AMC)' : '时段待定 (TBD)'
        const sessionEn = isPre ? 'Pre-Market (BMO)' : isAfter ? 'After-Hours (AMC)' : 'Time TBD'
        const originalTimeDisplay = isPre
          ? `${dateIso} BMO (Pre-Market, exact time TBD)`
          : isAfter
            ? `${dateIso} AMC (After-Hours, exact time TBD)`
            : `${dateIso} Time TBD`
        const beijingTimeDisplay = isPre
          ? `${dateIso} 美股盘前（具体时刻待公司公告）`
          : isAfter
            ? `${dateIso} 美股盘后（具体时刻待公司公告）`
            : `${dateIso} 时间待确认`
        const epsNote = row.epsForecast ? ` · EPS Est ${row.epsForecast}` : ''

        baseEvents.push({
          id: `earnings-${dateIso}-${sym}`,
          kind: 'EARNINGS',
          verificationState,
          isIcsEligible: false,
          session,
          marketCapUsd,
          dateIso,
          startUtcIso: null,
          endUtcIso: null,
          symbol: sym,
          market: 'US',
          titleZh: `${name} (${sym}) 财报发布（${sessionZh}）`,
          titleEn: `${name} (${sym}) Earnings Release (${sessionEn})`,
          descriptionZh: `报告期：${row.fiscalQuarterEnding ?? '近期财季'}${epsNote} · ${beijingTimeDisplay}`,
          descriptionEn: `Period: ${row.fiscalQuarterEnding ?? 'Latest Quarter'}${epsNote} · ${originalTimeDisplay}`,
          importance: marketCapUsd !== null && marketCapUsd >= 100_000_000_000 ? 'high' : 'medium',
          credibility: createCredibilityMetadata({
            source: 'nasdaq_earnings_calendar',
            sourceUrl: `https://www.nasdaq.com/market-activity/stocks/${encodeURIComponent(sym.toLowerCase())}/earnings`,
            fetchedAt,
            observedAt: fetchedAt,
            effectiveDate: dateIso,
            dataQuality: isPre || isAfter ? 'PARTIAL' : 'DELAYED',
            methodology: 'nasdaq-public-earnings-session-only'
          }),
          originalTimezone: 'America/New_York',
          originalTimeDisplay,
          beijingTimeDisplay,
          isHeldRelated: false,
          matchedDirectly: false,
          matchedHeldFundCodes: [],
          matchedHeldFundNames: [],
          heldFundCount: 0,
          matchedWatchlistFundCodes: [],
          matchedComparisonFundCodes: []
        })
      }

      const annotated = sortCalendarEventsByPriority(annotateCalendarPortfolioRelevance(baseEvents, scope))
      return {
        events: annotated,
        retryable: false,
        credibility: createCredibilityMetadata({
          source: 'nasdaq_earnings_calendar',
          sourceUrl: url,
          fetchedAt,
          observedAt: fetchedAt,
          effectiveDate: dateIso,
          dataQuality: 'CONFIRMED',
          methodology: 'nasdaq-public-earnings-calendar'
        })
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      return {
        events: [],
        retryable: true,
        credibility: createUnavailableCredibility({
          source: 'nasdaq_earnings_calendar',
          sourceUrl: url,
          fetchedAt,
          reasonCode: 'EARNINGS_CALENDAR_UNAVAILABLE',
          reasonZh: `公开财报日历获取失败，未生成占位事件，请稍后重试（${msg}）`,
          reasonEn: `Public earnings calendar unavailable; no synthetic events created (${msg})`
        })
      }
    }
  }
}
