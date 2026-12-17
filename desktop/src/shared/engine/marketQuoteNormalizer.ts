// Unified Market Quote Normalizer, Safe Yahoo PrevClose Resolver & Real Exchange Session Clock
// (Round 6 Batch 1 — R6-01..R6-04).
// Pure deterministic TypeScript — ZERO Electron, DOM, SQLite, or Node-FS dependencies.

import type { DataQualityLevel } from './dataCredibility'

export type CanonicalMarketSessionState =
  | 'PRE_MARKET'
  | 'REGULAR'
  | 'POST_MARKET'
  | 'OVERNIGHT'
  | 'CLOSED'
  | 'UNKNOWN'

export type ExchangeCalendarMarket = 'US' | 'CN' | 'HK' | 'JP' | 'EU' | 'UK' | 'US_FUTURES' | 'GLOBAL'

export interface UnifiedMarketQuoteSnapshot {
  symbol: string
  nameZh?: string
  nameEn?: string
  currency: string
  price: number | null
  prevClose: number | null
  changePct: number | null
  changeBps: number | null
  fiftyTwoWeekHigh: number | null
  drawdownFrom52wHighBps: number | null
  marketState: CanonicalMarketSessionState
  isReferenceFuturesOnly?: boolean
  observedAt: string | null
  fetchedAt: string
  source: string
  dataQuality: DataQualityLevel
}

export interface YahooPrevCloseInput {
  meta?: Record<string, unknown> | null
  timestamps?: ReadonlyArray<number | null | undefined> | null
  closes?: ReadonlyArray<number | null | undefined> | null
  /** Chart range query param (e.g. '1d', '5d', '1mo', '6mo', '1y', '5y', 'max'). */
  range?: string | null
  /** Chart interval query param (e.g. '1m', '5m', '15m', '1d', '1wk', '1mo'). */
  interval?: string | null
}

function positiveFinite(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return raw
  if (typeof raw === 'string' && raw.trim().length > 0) {
    const n = Number.parseFloat(raw.trim())
    if (Number.isFinite(n) && n > 0) return n
  }
  return null
}

function isIntradayInterval(interval: string | null | undefined): boolean {
  if (!interval) return false
  const clean = interval.trim().toLowerCase()
  return clean.endsWith('m') || clean.endsWith('h')
}

/**
 * Safely URL-encodes a Yahoo Finance chart symbol exactly ONCE (R6-04).
 * Prevents double-encoding (`^GSPC` -> `%5EGSPC`, NEVER `%255EGSPC`) and guards malformed `%` inputs.
 */
export function encodeYahooChartSymbolOnce(rawSymbol: string): string {
  const trimmed = rawSymbol.trim()
  if (!trimmed) return ''
  let canonical = trimmed
  if (trimmed.includes('%')) {
    try {
      canonical = decodeURIComponent(trimmed)
    } catch {
      canonical = trimmed
    }
  }
  return encodeURIComponent(canonical)
}

function formatEpochToExchangeDate(
  epochSec: number,
  exchangeTimezoneName?: string | null,
  gmtOffsetSec?: number | null
): string | null {
  if (!Number.isFinite(epochSec) || epochSec <= 0) return null
  const date = new Date(epochSec * 1000)
  if (exchangeTimezoneName && exchangeTimezoneName.trim().length > 0) {
    try {
      const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: exchangeTimezoneName.trim(),
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
      }).formatToParts(date)
      const y = parts.find((p) => p.type === 'year')?.value
      const m = parts.find((p) => p.type === 'month')?.value
      const d = parts.find((p) => p.type === 'day')?.value
      if (y && m && d) return `${y}-${m}-${d}`
    } catch {
      // Fall back to gmtoffset below
    }
  }
  const offset = typeof gmtOffsetSec === 'number' && Number.isFinite(gmtOffsetSec) ? gmtOffsetSec : 0
  const shifted = new Date((epochSec + offset) * 1000)
  const y = shifted.getUTCFullYear()
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0')
  const d = String(shifted.getUTCDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

/**
 * Safe Yahoo Finance v8 `prevClose` resolver (R6-01, R6-02, R6-03).
 *
 * Resolution priority:
 * 1. Explicit `meta.regularMarketPreviousClose` (always the true prior trading session close)
 * 2. Timestamp-paired bars collapsed by exchange trading date: picks the last valid close strictly
 *    before the latest trading date (`meta.regularMarketTime` date or latest bar date)
 * 3. Explicit `meta.previousClose`
 * 4. `meta.chartPreviousClose` ONLY when `range === '1d'` (explicit single-day chart).
 *    NEVER uses `meta.chartPreviousClose` on multi-day ranges (`5d`, `1mo`, `6mo`, `1y`, `max`, etc.)!
 *    When no reliable prior-day close exists on multi-day ranges, returns `null` so `changeBps = null`.
 */
export function resolveYahooSafePreviousClose(input: YahooPrevCloseInput): number | null {
  const meta = input.meta ?? {}

  // 1. Explicit regularMarketPreviousClose is always authoritative
  const regPrevClose = positiveFinite(meta.regularMarketPreviousClose)
  if (regPrevClose !== null) {
    return regPrevClose
  }

  const tzName = typeof meta.exchangeTimezoneName === 'string' ? meta.exchangeTimezoneName : null
  const gmtOffset =
    typeof meta.gmtoffset === 'number' && Number.isFinite(meta.gmtoffset) ? meta.gmtoffset : null
  const regularMarketTime =
    typeof meta.regularMarketTime === 'number' && Number.isFinite(meta.regularMarketTime) && meta.regularMarketTime > 0
      ? meta.regularMarketTime
      : null
  const metaMarketDate = regularMarketTime
    ? formatEpochToExchangeDate(regularMarketTime, tzName, gmtOffset)
    : null

  const normalizedInterval = (input.interval ?? '').trim().toLowerCase()
  const isWeeklyOrMonthly =
    normalizedInterval === '1w' ||
    normalizedInterval === '1wk' ||
    normalizedInterval === '1mo' ||
    normalizedInterval === '3mo'

  const timestamps = input.timestamps ?? []
  const closes = input.closes ?? []

  // 2. Pair timestamps + valid closes in exchange timezone, collapsing to last close per trading date.
  // NEVER derive daily prevClose from adjacent weekly (`1w`/`1wk`) or monthly (`1mo`/`3mo`) bars!
  if (!isWeeklyOrMonthly && timestamps.length > 0 && closes.length > 0) {
    const closeByDate = new Map<string, number>()
    const len = Math.min(timestamps.length, closes.length)
    for (let i = 0; i < len; i += 1) {
      const ts = timestamps[i]
      const c = positiveFinite(closes[i])
      if (typeof ts !== 'number' || !Number.isFinite(ts) || ts <= 0 || c === null) continue
      const dateStr = formatEpochToExchangeDate(ts, tzName, gmtOffset)
      if (!dateStr) continue
      closeByDate.set(dateStr, c)
    }

    const orderedDates = Array.from(closeByDate.keys()).sort()
    if (orderedDates.length > 0) {
      const latestBarDate = orderedDates[orderedDates.length - 1]
      const anchorDate =
        metaMarketDate && metaMarketDate > latestBarDate ? metaMarketDate : latestBarDate

      for (let i = orderedDates.length - 1; i >= 0; i -= 1) {
        if (orderedDates[i] < anchorDate) {
          return closeByDate.get(orderedDates[i])!
        }
      }
    }
  } else if (!isWeeklyOrMonthly && !isIntradayInterval(input.interval) && closes.length >= 2) {
    // Fallback when caller provides clean daily closes without timestamps (e.g. unit test fixtures)
    const validCloses: number[] = []
    for (const raw of closes) {
      const c = positiveFinite(raw)
      if (c !== null) validCloses.push(c)
    }
    if (validCloses.length >= 2) {
      return validCloses[validCloses.length - 2]
    }
  }

  // 3. Explicit meta.previousClose (distinct from chartPreviousClose)
  const explicitPrevClose = positiveFinite(meta.previousClose)
  if (explicitPrevClose !== null) {
    return explicitPrevClose
  }

  // 4. ONLY allow chartPreviousClose on explicit single-day range ('1d')!
  const normalizedRange = (input.range ?? (typeof meta.range === 'string' ? meta.range : '')).trim().toLowerCase()
  if (normalizedRange === '1d') {
    const chartPrev = positiveFinite(meta.chartPreviousClose)
    if (chartPrev !== null) {
      return chartPrev
    }
  }

  return null
}

/**
 * Computes safe daily change percentage and basis points.
 * Returns `{ changePct: null, changeBps: null }` whenever price or prevClose is missing/invalid.
 */
export function computeSafeChangeMetrics(
  price: number | null | undefined,
  prevClose: number | null | undefined
): { changePct: number | null; changeBps: number | null } {
  if (
    typeof price !== 'number' ||
    typeof prevClose !== 'number' ||
    !Number.isFinite(price) ||
    !Number.isFinite(prevClose) ||
    price <= 0 ||
    prevClose <= 0
  ) {
    return { changePct: null, changeBps: null }
  }
  const ratio = (price - prevClose) / prevClose
  const changeBps = Math.round(ratio * 10_000)
  const changePct = Math.round(ratio * 10_000) / 100
  return { changePct, changeBps }
}

/**
 * Infers canonical exchange calendar market from ticker symbol.
 */
export function inferExchangeCalendarMarket(symbol: string): ExchangeCalendarMarket {
  const s = symbol.trim().toUpperCase()
  if (!s) return 'US'
  if (s.endsWith('=F')) return 'US_FUTURES'
  if (s.endsWith('.SS') || s.endsWith('.SZ') || s.endsWith('.BJ')) return 'CN'
  if (s === '^HSI' || s === '^HSTECH' || s.endsWith('.HK')) return 'HK'
  if (s === '^N225' || s.endsWith('.T')) return 'JP'
  if (s === '^GDAXI' || s === '^FCHI' || s.endsWith('.DE') || s.endsWith('.PA')) return 'EU'
  if (s === '^FTSE' || s.endsWith('.L')) return 'UK'
  return 'US'
}

function getTimeZoneForMarket(market: ExchangeCalendarMarket): string {
  switch (market) {
    case 'CN':
      return 'Asia/Shanghai'
    case 'HK':
      return 'Asia/Hong_Kong'
    case 'JP':
      return 'Asia/Tokyo'
    case 'EU':
      return 'Europe/Berlin'
    case 'UK':
      return 'Europe/London'
    case 'US':
    case 'US_FUTURES':
    default:
      return 'America/New_York'
  }
}

const WEEKDAY_MAP: Readonly<Record<string, number>> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6
}

function getLocalClockInTimeZone(
  now: Date,
  timeZone: string
): { weekday: number; minutesOfDay: number; dateIso: string } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    weekday: 'short',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).formatToParts(now)

  const weekdayStr = parts.find((p) => p.type === 'weekday')?.value ?? 'Mon'
  const y = parts.find((p) => p.type === 'year')?.value ?? '1970'
  const m = parts.find((p) => p.type === 'month')?.value ?? '01'
  const d = parts.find((p) => p.type === 'day')?.value ?? '01'
  const rawHour = Number.parseInt(parts.find((p) => p.type === 'hour')?.value ?? '0', 10)
  const hour = rawHour === 24 ? 0 : rawHour
  const minute = Number.parseInt(parts.find((p) => p.type === 'minute')?.value ?? '0', 10)

  return {
    weekday: WEEKDAY_MAP[weekdayStr] ?? 1,
    minutesOfDay: hour * 60 + minute,
    dateIso: `${y}-${m}-${d}`
  }
}

function isBuiltInFixedHoliday(market: ExchangeCalendarMarket, dateIso: string): boolean {
  const mmdd = dateIso.slice(5, 10)
  if (market === 'US' || market === 'US_FUTURES') {
    // Major fixed US market holidays (New Year's Day, Juneteenth, Independence Day, Christmas)
    return mmdd === '01-01' || mmdd === '06-19' || mmdd === '07-04' || mmdd === '12-25'
  }
  if (market === 'CN') {
    return mmdd === '01-01' || mmdd === '05-01' || mmdd === '10-01' || mmdd === '10-02' || mmdd === '10-03'
  }
  if (market === 'HK') {
    return mmdd === '01-01' || mmdd === '10-01' || mmdd === '12-25' || mmdd === '12-26'
  }
  if (market === 'JP') {
    return mmdd === '01-01' || mmdd === '01-02' || mmdd === '01-03' || mmdd === '12-31'
  }
  return false
}

export function normalizeProviderMarketState(
  rawState: string | null | undefined
): CanonicalMarketSessionState | null {
  if (!rawState) return null
  const upper = rawState.trim().toUpperCase()
  switch (upper) {
    case 'REGULAR':
      return 'REGULAR'
    case 'PRE':
    case 'PRE_MARKET':
    case 'PREPRE':
      return 'PRE_MARKET'
    case 'POST':
    case 'POST_MARKET':
      return 'POST_MARKET'
    case 'OVERNIGHT':
      return 'OVERNIGHT'
    case 'POSTPOST':
      return null // Yahoo uses POSTPOST for both overnight & weekend; resolve via exchange clock!
    case 'CLOSED':
      return 'CLOSED'
    default:
      return null
  }
}

/**
 * Computes real exchange market-session status from exchange timezone + DST + weekday/holiday calendar
 * (supplemented by explicit provider `marketState` when valid).
 * HARD RULE: On network failure (`isNetworkError: true`), ALWAYS returns `'UNKNOWN'` — NEVER `'CLOSED'`!
 */
export function computeExchangeMarketSession(input: {
  symbol?: string
  market?: ExchangeCalendarMarket
  now?: Date
  providerMarketState?: string | null
  isNetworkError?: boolean
  holidays?: ReadonlySet<string>
}): CanonicalMarketSessionState {
  if (input.isNetworkError === true) {
    return 'UNKNOWN'
  }

  const providerMapped = normalizeProviderMarketState(input.providerMarketState)
  if (providerMapped && providerMapped !== 'CLOSED') {
    return providerMapped
  }

  const market = input.market ?? inferExchangeCalendarMarket(input.symbol ?? '')
  const now = input.now ?? new Date()
  const tz = getTimeZoneForMarket(market)
  const { weekday, minutesOfDay, dateIso } = getLocalClockInTimeZone(now, tz)

  const isHoliday =
    Boolean(input.holidays?.has(dateIso)) || isBuiltInFixedHoliday(market, dateIso)

  if (market === 'US_FUTURES') {
    // CME/CBOT equity index futures: Sun 18:00 ET -> Fri 17:00 ET with daily 17:00-18:00 maintenance break
    if (weekday === 6 || isHoliday) return 'CLOSED'
    if (weekday === 0) {
      return minutesOfDay >= 18 * 60 ? 'OVERNIGHT' : 'CLOSED'
    }
    if (weekday === 5 && minutesOfDay >= 17 * 60) return 'CLOSED'
    if (minutesOfDay >= 17 * 60 && minutesOfDay < 18 * 60) return 'CLOSED'
    if (minutesOfDay >= 9 * 60 + 30 && minutesOfDay < 16 * 60) return 'REGULAR'
    if (minutesOfDay >= 4 * 60 && minutesOfDay < 9 * 60 + 30) return 'PRE_MARKET'
    if (minutesOfDay >= 16 * 60 && minutesOfDay < 17 * 60) return 'POST_MARKET'
    return 'OVERNIGHT'
  }

  if (market === 'US') {
    if (isHoliday || weekday === 6) return 'CLOSED'
    if (weekday === 0) {
      // Sunday evening Blue Ocean / US overnight session starts 20:00 ET
      return minutesOfDay >= 20 * 60 ? 'OVERNIGHT' : 'CLOSED'
    }
    // Monday..Friday
    if (minutesOfDay >= 9 * 60 + 30 && minutesOfDay < 16 * 60) return 'REGULAR'
    if (minutesOfDay >= 4 * 60 && minutesOfDay < 9 * 60 + 30) return 'PRE_MARKET'
    if (minutesOfDay >= 16 * 60 && minutesOfDay < 20 * 60) return 'POST_MARKET'
    if (minutesOfDay < 4 * 60) return 'OVERNIGHT'
    // Evening >= 20:00 ET: Mon-Thu enters overnight, Fri >= 20:00 is weekend closed
    return weekday >= 1 && weekday <= 4 ? 'OVERNIGHT' : 'CLOSED'
  }

  // Non-US cash markets (Mon..Fri only)
  if (weekday === 0 || weekday === 6 || isHoliday) return 'CLOSED'

  if (market === 'CN') {
    if (minutesOfDay >= 9 * 60 + 15 && minutesOfDay < 9 * 60 + 30) return 'PRE_MARKET'
    if (
      (minutesOfDay >= 9 * 60 + 30 && minutesOfDay < 11 * 60 + 30) ||
      (minutesOfDay >= 13 * 60 && minutesOfDay < 15 * 60)
    ) {
      return 'REGULAR'
    }
    if (minutesOfDay >= 15 * 60 && minutesOfDay < 15 * 60 + 30) return 'POST_MARKET'
    return 'CLOSED'
  }

  if (market === 'HK') {
    if (minutesOfDay >= 9 * 60 && minutesOfDay < 9 * 60 + 30) return 'PRE_MARKET'
    if (
      (minutesOfDay >= 9 * 60 + 30 && minutesOfDay < 12 * 60) ||
      (minutesOfDay >= 13 * 60 && minutesOfDay < 16 * 60)
    ) {
      return 'REGULAR'
    }
    if (minutesOfDay >= 16 * 60 && minutesOfDay < 16 * 60 + 10) return 'POST_MARKET'
    return 'CLOSED'
  }

  if (market === 'JP') {
    if (
      (minutesOfDay >= 9 * 60 && minutesOfDay < 11 * 60 + 30) ||
      (minutesOfDay >= 12 * 60 + 30 && minutesOfDay < 15 * 60 + 30)
    ) {
      return 'REGULAR'
    }
    return 'CLOSED'
  }

  if (market === 'EU') {
    return minutesOfDay >= 9 * 60 && minutesOfDay < 17 * 60 + 30 ? 'REGULAR' : 'CLOSED'
  }

  if (market === 'UK') {
    return minutesOfDay >= 8 * 60 && minutesOfDay < 16 * 60 + 30 ? 'REGULAR' : 'CLOSED'
  }

  return providerMapped ?? 'CLOSED'
}

export function mapCanonicalSessionToExtended(
  state: CanonicalMarketSessionState
): 'PRE' | 'REGULAR' | 'POST' | 'OVERNIGHT' | 'CLOSED' | 'UNKNOWN' {
  switch (state) {
    case 'PRE_MARKET':
      return 'PRE'
    case 'POST_MARKET':
      return 'POST'
    default:
      return state
  }
}
