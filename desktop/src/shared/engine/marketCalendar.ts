// Pure deterministic Market Holiday, Close-Buffer Confirmation & Split-Jump Detection Calendar
// for Gildstep v1.1.0 (P1-15 & P1-20).
// Covers 2025-2027 official exchange holidays for CN (SSE/SZSE), HK (HKEX), US (NYSE/NASDAQ),
// JP (TSE), and KR (KRX), plus timezone-aware intraday bar confirmation and split-jump checks.
// Zero Electron, DOM, SQLite, or Node-FS dependencies.

import type { Market } from '../types/domain'
import { BPS_SCALE_BIGINT, mulDivHalfEven, toSafeNumber } from './money'
import { addDaysIso, parseIsoDate } from './obligations'
import { normalizeUnderlyingKey } from './lookthrough'

export interface MarketCalendarSchedule {
  timeZone: string
  closeHour: number
  closeMinute: number
  tradesOnWeekends: boolean
  holidayCalendarKey: 'CN' | 'HK' | 'US' | 'JP' | 'KR' | null
}

export interface MarketLocalDateTime {
  isoDate: string
  hour: number
  minute: number
  /** 0 = Sunday, 6 = Saturday */
  dayOfWeek: number
}

export interface SplitLikeJumpFinding {
  barDate: string
  prevDate: string
  /** Signed single-day close change ratio `(close - prevClose) / prevClose` (e.g. -0.5 for 2:1 split). */
  jumpRatio: number
}

export interface DetectSplitJumpOptions {
  /**
   * Optional symmetric magnitude threshold override (e.g. `0.35` checks drops `<= -0.35` and jumps `>= +0.35`).
   * When omitted, uses asymmetric real-market defaults: `dropThresholdRatio = 0.38` (`>= 38%` drop)
   * and `riseThresholdRatio = 0.80` (`>= 80%` jump).
   */
  thresholdRatio?: number
  dropThresholdRatio?: number
  riseThresholdRatio?: number
}

export const DEFAULT_SPLIT_DROP_THRESHOLD_RATIO = 0.38
export const DEFAULT_SPLIT_RISE_THRESHOLD_RATIO = 0.8

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/

// ---------------------------------------------------------------------------
// 1. Official Exchange Public Holiday Sets (2025 - 2027)
// ---------------------------------------------------------------------------

/** China SSE / SZSE / BSE & SGE public trading holidays (2025-2027). */
const CN_HOLIDAYS: ReadonlySet<string> = new Set<string>([
  // 2025
  '2025-01-01',
  '2025-01-28',
  '2025-01-29',
  '2025-01-30',
  '2025-01-31',
  '2025-02-03',
  '2025-02-04',
  '2025-04-04',
  '2025-05-01',
  '2025-05-02',
  '2025-05-05',
  '2025-06-02',
  '2025-10-01',
  '2025-10-02',
  '2025-10-03',
  '2025-10-06',
  '2025-10-07',
  '2025-10-08',
  // 2026
  '2026-01-01',
  '2026-01-02',
  '2026-02-16',
  '2026-02-17',
  '2026-02-18',
  '2026-02-19',
  '2026-02-20',
  '2026-02-23',
  '2026-04-06',
  '2026-05-01',
  '2026-05-04',
  '2026-05-05',
  '2026-06-19',
  '2026-09-25',
  '2026-10-01',
  '2026-10-02',
  '2026-10-05',
  '2026-10-06',
  '2026-10-07',
  // 2027
  '2027-01-01',
  '2027-02-05',
  '2027-02-08',
  '2027-02-09',
  '2027-02-10',
  '2027-02-11',
  '2027-04-05',
  '2027-05-03',
  '2027-05-04',
  '2027-05-05',
  '2027-06-09',
  '2027-06-10',
  '2027-06-11',
  '2027-09-15',
  '2027-10-01',
  '2027-10-04',
  '2027-10-05',
  '2027-10-06',
  '2027-10-07'
])

/** Hong Kong HKEX public trading holidays (2025-2027). */
const HK_HOLIDAYS: ReadonlySet<string> = new Set<string>([
  // 2025
  '2025-01-01',
  '2025-01-29',
  '2025-01-30',
  '2025-01-31',
  '2025-04-04',
  '2025-04-18',
  '2025-04-21',
  '2025-05-01',
  '2025-05-05',
  '2025-07-01',
  '2025-10-01',
  '2025-10-07',
  '2025-10-29',
  '2025-12-25',
  '2025-12-26',
  // 2026
  '2026-01-01',
  '2026-02-17',
  '2026-02-18',
  '2026-02-19',
  '2026-04-03',
  '2026-04-06',
  '2026-04-07',
  '2026-05-01',
  '2026-05-25',
  '2026-06-19',
  '2026-07-01',
  '2026-10-01',
  '2026-10-19',
  '2026-12-25',
  // 2027
  '2027-01-01',
  '2027-02-08',
  '2027-02-09',
  '2027-03-26',
  '2027-03-29',
  '2027-04-05',
  '2027-05-13',
  '2027-06-09',
  '2027-07-01',
  '2027-09-16',
  '2027-10-01',
  '2027-10-08',
  '2027-12-27'
])

/** United States NYSE / NASDAQ full-day market holidays (2025-2027). */
const US_HOLIDAYS: ReadonlySet<string> = new Set<string>([
  // 2025
  '2025-01-01',
  '2025-01-09',
  '2025-01-20',
  '2025-02-17',
  '2025-04-18',
  '2025-05-26',
  '2025-06-19',
  '2025-07-04',
  '2025-09-01',
  '2025-11-27',
  '2025-12-25',
  // 2026
  '2026-01-01',
  '2026-01-19',
  '2026-02-16',
  '2026-04-03',
  '2026-05-25',
  '2026-06-19',
  '2026-07-03',
  '2026-09-07',
  '2026-11-26',
  '2026-12-25',
  // 2027
  '2027-01-01',
  '2027-01-18',
  '2027-02-15',
  '2027-03-26',
  '2027-05-31',
  '2027-06-18',
  '2027-07-05',
  '2027-09-06',
  '2027-11-25',
  '2027-12-24'
])

/** Japan Tokyo Stock Exchange (TSE) public market holidays (2025-2027). */
const JP_HOLIDAYS: ReadonlySet<string> = new Set<string>([
  // 2025
  '2025-01-01',
  '2025-01-02',
  '2025-01-03',
  '2025-01-13',
  '2025-02-11',
  '2025-02-24',
  '2025-03-20',
  '2025-04-29',
  '2025-05-05',
  '2025-05-06',
  '2025-07-21',
  '2025-08-11',
  '2025-09-15',
  '2025-09-23',
  '2025-10-13',
  '2025-11-03',
  '2025-11-24',
  '2025-12-31',
  // 2026
  '2026-01-01',
  '2026-01-02',
  '2026-01-12',
  '2026-02-11',
  '2026-02-23',
  '2026-03-20',
  '2026-04-29',
  '2026-05-04',
  '2026-05-05',
  '2026-05-06',
  '2026-07-20',
  '2026-08-11',
  '2026-09-21',
  '2026-09-22',
  '2026-09-23',
  '2026-10-12',
  '2026-11-03',
  '2026-11-23',
  '2026-12-31',
  // 2027
  '2027-01-01',
  '2027-01-11',
  '2027-02-11',
  '2027-02-23',
  '2027-03-22',
  '2027-04-29',
  '2027-05-03',
  '2027-05-04',
  '2027-05-05',
  '2027-07-19',
  '2027-08-11',
  '2027-09-20',
  '2027-09-23',
  '2027-10-11',
  '2027-11-03',
  '2027-11-23',
  '2027-12-31'
])

/** South Korea KRX public market holidays (2025-2027). */
const KR_HOLIDAYS: ReadonlySet<string> = new Set<string>([
  // 2025
  '2025-01-01',
  '2025-01-27',
  '2025-01-28',
  '2025-01-29',
  '2025-01-30',
  '2025-03-03',
  '2025-05-01',
  '2025-05-05',
  '2025-05-06',
  '2025-06-03',
  '2025-06-06',
  '2025-08-15',
  '2025-10-03',
  '2025-10-06',
  '2025-10-07',
  '2025-10-08',
  '2025-10-09',
  '2025-12-25',
  '2025-12-31',
  // 2026
  '2026-01-01',
  '2026-02-16',
  '2026-02-17',
  '2026-02-18',
  '2026-03-02',
  '2026-05-01',
  '2026-05-05',
  '2026-05-25',
  '2026-06-03',
  '2026-08-17',
  '2026-09-24',
  '2026-09-25',
  '2026-10-05',
  '2026-10-09',
  '2026-12-25',
  '2026-12-31',
  // 2027
  '2027-01-01',
  '2027-02-08',
  '2027-02-09',
  '2027-03-01',
  '2027-05-05',
  '2027-05-13',
  '2027-08-16',
  '2027-09-14',
  '2027-09-15',
  '2027-09-16',
  '2027-10-04',
  '2027-10-11',
  '2027-12-27',
  '2027-12-31'
])

const HOLIDAY_MAP: Readonly<Record<'CN' | 'HK' | 'US' | 'JP' | 'KR', ReadonlySet<string>>> = {
  CN: CN_HOLIDAYS,
  HK: HK_HOLIDAYS,
  US: US_HOLIDAYS,
  JP: JP_HOLIDAYS,
  KR: KR_HOLIDAYS
}

export function getMarketCalendarSchedule(market: Market): MarketCalendarSchedule {
  switch (market) {
    case 'CN_A':
    case 'CN_ETF':
    case 'CN_OTC_FUND':
    case 'GOLD_CN':
      return {
        timeZone: 'Asia/Shanghai',
        closeHour: 15,
        closeMinute: 5,
        tradesOnWeekends: false,
        holidayCalendarKey: 'CN'
      }
    case 'HK':
      return {
        timeZone: 'Asia/Hong_Kong',
        closeHour: 16,
        closeMinute: 10,
        tradesOnWeekends: false,
        holidayCalendarKey: 'HK'
      }
    case 'US':
      return {
        timeZone: 'America/New_York',
        closeHour: 16,
        closeMinute: 15,
        tradesOnWeekends: false,
        holidayCalendarKey: 'US'
      }
    case 'JP':
      return {
        timeZone: 'Asia/Tokyo',
        closeHour: 15,
        closeMinute: 35,
        tradesOnWeekends: false,
        holidayCalendarKey: 'JP'
      }
    case 'KR':
      return {
        timeZone: 'Asia/Seoul',
        closeHour: 15,
        closeMinute: 35,
        tradesOnWeekends: false,
        holidayCalendarKey: 'KR'
      }
    case 'CRYPTO':
      return {
        timeZone: 'UTC',
        closeHour: 23,
        closeMinute: 59,
        tradesOnWeekends: true,
        holidayCalendarKey: null
      }
    case 'GOLD_INTL':
      return {
        timeZone: 'UTC',
        closeHour: 23,
        closeMinute: 59,
        tradesOnWeekends: false,
        holidayCalendarKey: null
      }
    case 'CASH_FI':
    case 'NON_STANDARD':
    default:
      return {
        timeZone: 'Asia/Shanghai',
        closeHour: 15,
        closeMinute: 5,
        tradesOnWeekends: false,
        holidayCalendarKey: 'CN'
      }
  }
}

function getIsoDayOfWeekUtc(isoDate: string): number {
  const { year, month, day } = parseIsoDate(isoDate)
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay()
}

export function getMarketLocalDateTime(market: Market, now: Date = new Date()): MarketLocalDateTime {
  const schedule = getMarketCalendarSchedule(market)
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: schedule.timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23'
    }).formatToParts(now)
    const year = parts.find((p) => p.type === 'year')?.value
    const month = parts.find((p) => p.type === 'month')?.value
    const day = parts.find((p) => p.type === 'day')?.value
    const rawHour = parts.find((p) => p.type === 'hour')?.value
    const rawMinute = parts.find((p) => p.type === 'minute')?.value
    if (year && month && day && rawHour !== undefined && rawMinute !== undefined) {
      const isoDate = `${year}-${month}-${day}`
      const parsedHour = Number.parseInt(rawHour, 10)
      const hour = parsedHour === 24 ? 0 : parsedHour
      const minute = Number.parseInt(rawMinute, 10)
      return {
        isoDate,
        hour: Number.isFinite(hour) ? hour : 0,
        minute: Number.isFinite(minute) ? minute : 0,
        dayOfWeek: getIsoDayOfWeekUtc(isoDate)
      }
    }
  } catch {
    // Fallback to UTC
  }
  const isoDate = `${String(now.getUTCFullYear()).padStart(4, '0')}-${String(now.getUTCMonth() + 1).padStart(2, '0')}-${String(now.getUTCDate()).padStart(2, '0')}`
  return {
    isoDate,
    hour: now.getUTCHours(),
    minute: now.getUTCMinutes(),
    dayOfWeek: now.getUTCDay()
  }
}

export function isMarketWeekend(market: Market, isoDate: string): boolean {
  const schedule = getMarketCalendarSchedule(market)
  if (schedule.tradesOnWeekends) return false
  if (!ISO_DATE_RE.test(isoDate)) return false
  try {
    const dow = getIsoDayOfWeekUtc(isoDate)
    return dow === 0 || dow === 6
  } catch {
    return false
  }
}

/**
 * Returns `true` when `isoDate` (YYYY-MM-DD) is a known 2025-2027 official exchange public holiday
 * for the given market (separate from Sat/Sun weekends).
 */
export function isTradingHoliday(market: Market, isoDate: string): boolean {
  const normalized = isoDate.trim()
  if (!ISO_DATE_RE.test(normalized)) return false
  const key = getMarketCalendarSchedule(market).holidayCalendarKey
  if (!key) return false
  return HOLIDAY_MAP[key].has(normalized)
}

/** Returns `true` when `isoDate` is a valid non-weekend, non-holiday session date for `market`. */
export function isTradingDay(market: Market, isoDate: string): boolean {
  const normalized = isoDate.trim()
  if (!ISO_DATE_RE.test(normalized)) return false
  try {
    parseIsoDate(normalized)
  } catch {
    return false
  }
  return !isMarketWeekend(market, normalized) && !isTradingHoliday(market, normalized)
}

/**
 * Determines whether a daily OHLCV bar dated `barDate` is confirmed closed (P1-15):
 * - Strictly before market's local today -> `true`
 * - Strictly after market's local today -> `false`
 * - Equal to market's local today -> `true` ONLY when market local time is at/past
 *   the exchange close buffer (e.g. CN 15:05, HK 16:10, US 16:15, JP/KR 15:35, CRYPTO/GOLD_INTL UTC close)
 *   and today is a valid trading session (not a weekend/holiday for closed-weekend markets).
 */
export function isDailyBarConfirmed(
  market: Market,
  barDate: string,
  now: Date = new Date()
): boolean {
  const normalized = barDate.trim()
  if (!ISO_DATE_RE.test(normalized)) return false
  try {
    parseIsoDate(normalized)
  } catch {
    return false
  }

  const local = getMarketLocalDateTime(market, now)
  if (normalized < local.isoDate) return true
  if (normalized > local.isoDate) return false

  // barDate === marketLocalToday
  const schedule = getMarketCalendarSchedule(market)
  if (market !== 'CRYPTO') {
    if (isMarketWeekend(market, normalized) || isTradingHoliday(market, normalized)) {
      return false
    }
  }
  const nowMinutes = local.hour * 60 + local.minute
  const closeMinutes = schedule.closeHour * 60 + schedule.closeMinute
  return nowMinutes >= closeMinutes
}

/**
 * Returns the latest confirmed closed trading date (`YYYY-MM-DD`) for `market` as of `now`,
 * cleanly skipping weekends AND official 2025-2027 exchange holidays.
 */
export function getLatestClosedTradeDate(market: Market, now: Date = new Date()): string {
  const local = getMarketLocalDateTime(market, now)
  let candidate = isDailyBarConfirmed(market, local.isoDate, now)
    ? local.isoDate
    : addDaysIso(local.isoDate, -1)

  for (let steps = 0; steps < 30; steps += 1) {
    if (isTradingDay(market, candidate)) {
      return candidate
    }
    candidate = addDaysIso(candidate, -1)
  }
  return candidate
}

function roundRatio(value: number): number {
  if (!Number.isFinite(value)) return 0
  const rounded = Math.round(value * 10_000) / 10_000
  return Object.is(rounded, -0) ? 0 : rounded
}

/**
 * Scans chronological daily bars for suspicious single-day unadjusted split-like discontinuities
 * (P1-20), defaulting to `>= 38%` drop (`jumpRatio <= -0.38`) or `>= 80%` jump (`jumpRatio >= 0.80`).
 */
export function detectSplitLikeDailyJumps(
  bars: ReadonlyArray<{ barDate: string; close: number; open?: number }>,
  options?: DetectSplitJumpOptions
): SplitLikeJumpFinding[] {
  if (bars.length < 2) return []

  const hasCustomThreshold =
    options?.thresholdRatio !== undefined &&
    Number.isFinite(options.thresholdRatio) &&
    options.thresholdRatio > 0
  const dropThreshold =
    options?.dropThresholdRatio !== undefined &&
    Number.isFinite(options.dropThresholdRatio) &&
    options.dropThresholdRatio > 0
      ? options.dropThresholdRatio
      : hasCustomThreshold
        ? options!.thresholdRatio!
        : DEFAULT_SPLIT_DROP_THRESHOLD_RATIO
  const riseThreshold =
    options?.riseThresholdRatio !== undefined &&
    Number.isFinite(options.riseThresholdRatio) &&
    options.riseThresholdRatio > 0
      ? options.riseThresholdRatio
      : hasCustomThreshold
        ? options!.thresholdRatio!
        : DEFAULT_SPLIT_RISE_THRESHOLD_RATIO

  // Deduplicate by barDate and sort chronologically
  const byDate = new Map<string, { barDate: string; close: number; open?: number }>()
  for (const bar of bars) {
    if (!bar || typeof bar.barDate !== 'string' || !ISO_DATE_RE.test(bar.barDate.trim())) {
      continue
    }
    if (!Number.isFinite(bar.close) || bar.close <= 0) continue
    byDate.set(bar.barDate.trim(), {
      barDate: bar.barDate.trim(),
      close: bar.close,
      open: bar.open
    })
  }

  const sorted = Array.from(byDate.values()).sort((a, b) => a.barDate.localeCompare(b.barDate))
  const findings: SplitLikeJumpFinding[] = []

  for (let i = 1; i < sorted.length; i += 1) {
    const prev = sorted[i - 1]
    const curr = sorted[i]
    const rawRatio = (curr.close - prev.close) / prev.close
    if (rawRatio <= -dropThreshold || rawRatio >= riseThreshold) {
      findings.push({
        barDate: curr.barDate,
        prevDate: prev.barDate,
        jumpRatio: roundRatio(rawRatio)
      })
    }
  }

  return findings
}

// ---------------------------------------------------------------------------
// Wave C (C04 + C11): "与我相关" Calendar Matcher, Index Drawdown from High,
// 5-Market Holiday/Session Status, and RFC 5545 .ics Builder
// ---------------------------------------------------------------------------

export type MajorMarketRegion = 'CN' | 'HK' | 'US' | 'JP' | 'KR'

export type MarketCalendarEventKind =
  | 'EARNINGS'
  | 'DIVIDEND'
  | 'EX_DIVIDEND'
  | 'MACRO'
  | 'HOLIDAY'
  | 'FUND_REPORT'
  | 'IPO'

export interface MarketCalendarEventItem {
  id: string
  /** ISO date YYYY-MM-DD */
  dateIso: string
  /** Optional inclusive end date YYYY-MM-DD (defaults to dateIso). */
  endDateIso?: string | null
  kind: MarketCalendarEventKind
  symbol?: string | null
  market?: Market | MajorMarketRegion | null
  title: string
  summary?: string | null
  location?: string | null
}

export interface FundDisclosureSymbolsInput {
  fundCode: string
  fundName: string
  topHoldingSymbols: readonly string[]
}

export interface MatchedPortfolioCalendarEvent {
  event: MarketCalendarEventItem
  isDirectHolding: boolean
  heldByFundCount: number
  heldByFundNames: string[]
  isRelatedToMe: boolean
}

function normalizeCalendarSymbolKey(symbol: string, market?: Market | MajorMarketRegion | null): string {
  const mkt: Market | null =
    market === 'CN'
      ? 'CN_A'
      : market === 'HK' || market === 'US' || market === 'JP' || market === 'KR'
        ? market
        : (market as Market | null | undefined) ?? null
  return normalizeUnderlyingKey(symbol, mkt)
}

/**
 * Matches market/earnings/dividend/macro calendar events against the user's direct holdings
 * AND Top-10 fund disclosures for the "与我相关" toggle (C11).
 */
export function matchCalendarEventsToPortfolio(
  events: readonly MarketCalendarEventItem[],
  directHoldingSymbols: readonly string[],
  fundDisclosures: readonly FundDisclosureSymbolsInput[],
  options?: { onlyRelated?: boolean }
): MatchedPortfolioCalendarEvent[] {
  const directSet = new Set<string>()
  for (const sym of directHoldingSymbols) {
    const key = normalizeCalendarSymbolKey(sym)
    if (key) directSet.add(key)
  }

  const fundsByUnderlyingKey = new Map<string, string[]>()
  for (const fund of fundDisclosures) {
    const label = fund.fundName.trim() || fund.fundCode.trim()
    for (const sym of fund.topHoldingSymbols) {
      const key = normalizeCalendarSymbolKey(sym)
      if (!key) continue
      const list = fundsByUnderlyingKey.get(key) ?? []
      if (!list.includes(label)) list.push(label)
      fundsByUnderlyingKey.set(key, list)
    }
  }

  const matched: MatchedPortfolioCalendarEvent[] = []
  for (const event of events) {
    const symKey = event.symbol ? normalizeCalendarSymbolKey(event.symbol, event.market) : ''
    const isDirectHolding = symKey.length > 0 && directSet.has(symKey)
    const heldByFundNames = symKey.length > 0 ? [...(fundsByUnderlyingKey.get(symKey) ?? [])] : []
    const heldByFundCount = heldByFundNames.length
    const isRelatedToMe = isDirectHolding || heldByFundCount > 0

    if (options?.onlyRelated && !isRelatedToMe) continue
    matched.push({
      event,
      isDirectHolding,
      heldByFundCount,
      heldByFundNames,
      isRelatedToMe
    })
  }

  return matched.sort((a, b) =>
    a.event.dateIso === b.event.dateIso
      ? a.event.id.localeCompare(b.event.id)
      : a.event.dateIso.localeCompare(b.event.dateIso)
  )
}

export interface IndexDrawdownFromHighResult {
  /** Signed drawdown from peak in basis points (0 at/above peak, negative below peak, e.g. -1250 = -12.50%). */
  drawdownBps: number
  /** Percentage value (e.g. -12.5 for -12.50%). */
  drawdownPct: number
  isAtPeak: boolean
}

/**
 * Pure fixed-scale calculator for Major Index drawdown from 52W / cycle high (C04 / C11).
 */
export function computeIndexDrawdownFromHigh(input: {
  currentPriceScaled: number
  peakPriceScaled: number
}): IndexDrawdownFromHighResult {
  const curr = BigInt(Math.max(0, Math.trunc(input.currentPriceScaled)))
  const peak = BigInt(Math.max(0, Math.trunc(input.peakPriceScaled)))
  if (peak <= 0n || curr >= peak) {
    return { drawdownBps: 0, drawdownPct: 0, isAtPeak: peak > 0n }
  }
  const diff = curr - peak // negative
  const drawdownBps = toSafeNumber(
    mulDivHalfEven(diff, BPS_SCALE_BIGINT, peak),
    'calendar.indexDrawdownBps'
  )
  return {
    drawdownBps,
    drawdownPct: Math.round(drawdownBps) / 100,
    isAtPeak: false
  }
}

export type MarketSessionPhase =
  | 'open'
  | 'lunch_break'
  | 'pre_market'
  | 'after_hours'
  | 'closed'
  | 'holiday'
  | 'weekend'

export interface MarketHolidaySessionStatus {
  region: MajorMarketRegion
  market: Market
  timeZone: string
  localDate: string
  localTime: string
  isOpenNow: boolean
  isHoliday: boolean
  isWeekend: boolean
  phase: MarketSessionPhase
}

const REGION_TRADING_HOURS: Readonly<
  Record<
    MajorMarketRegion,
    {
      market: Market
      openMin: number
      lunchStartMin: number | null
      lunchEndMin: number | null
      closeMin: number
      preMarketMin: number | null
      afterHoursEndMin: number | null
    }
  >
> = {
  CN: { market: 'CN_A', openMin: 9 * 60 + 30, lunchStartMin: 11 * 60 + 30, lunchEndMin: 13 * 60, closeMin: 15 * 60, preMarketMin: 9 * 60 + 15, afterHoursEndMin: null },
  HK: { market: 'HK', openMin: 9 * 60 + 30, lunchStartMin: 12 * 60, lunchEndMin: 13 * 60, closeMin: 16 * 60, preMarketMin: 9 * 60, afterHoursEndMin: null },
  US: { market: 'US', openMin: 9 * 60 + 30, lunchStartMin: null, lunchEndMin: null, closeMin: 16 * 60, preMarketMin: 4 * 60, afterHoursEndMin: 20 * 60 },
  JP: { market: 'JP', openMin: 9 * 60, lunchStartMin: 11 * 60 + 30, lunchEndMin: 12 * 60 + 30, closeMin: 15 * 60 + 30, preMarketMin: null, afterHoursEndMin: null },
  KR: { market: 'KR', openMin: 9 * 60, lunchStartMin: null, lunchEndMin: null, closeMin: 15 * 60 + 30, preMarketMin: 8 * 60 + 30, afterHoursEndMin: null }
}

/**
 * Evaluates live holiday / weekend / open / lunch-break / pre-market / after-hours status
 * for CN, HK, US, JP, or KR using official 2025-2027 holiday tables and exchange timezones.
 */
export function getMarketHolidayAndSessionStatus(
  region: MajorMarketRegion,
  now: Date = new Date()
): MarketHolidaySessionStatus {
  const cfg = REGION_TRADING_HOURS[region]
  const schedule = getMarketCalendarSchedule(cfg.market)
  const local = getMarketLocalDateTime(cfg.market, now)
  const localTime = `${String(local.hour).padStart(2, '0')}:${String(local.minute).padStart(2, '0')}`
  const weekend = isMarketWeekend(cfg.market, local.isoDate)
  const holiday = isTradingHoliday(cfg.market, local.isoDate)

  if (weekend) {
    return {
      region,
      market: cfg.market,
      timeZone: schedule.timeZone,
      localDate: local.isoDate,
      localTime,
      isOpenNow: false,
      isHoliday: holiday,
      isWeekend: true,
      phase: 'weekend'
    }
  }
  if (holiday) {
    return {
      region,
      market: cfg.market,
      timeZone: schedule.timeZone,
      localDate: local.isoDate,
      localTime,
      isOpenNow: false,
      isHoliday: true,
      isWeekend: false,
      phase: 'holiday'
    }
  }

  const mins = local.hour * 60 + local.minute
  let phase: MarketSessionPhase = 'closed'
  let isOpenNow = false

  if (mins >= cfg.openMin && mins < cfg.closeMin) {
    if (
      cfg.lunchStartMin !== null &&
      cfg.lunchEndMin !== null &&
      mins >= cfg.lunchStartMin &&
      mins < cfg.lunchEndMin
    ) {
      phase = 'lunch_break'
    } else {
      phase = 'open'
      isOpenNow = true
    }
  } else if (cfg.preMarketMin !== null && mins >= cfg.preMarketMin && mins < cfg.openMin) {
    phase = 'pre_market'
  } else if (cfg.afterHoursEndMin !== null && mins >= cfg.closeMin && mins < cfg.afterHoursEndMin) {
    phase = 'after_hours'
  }

  return {
    region,
    market: cfg.market,
    timeZone: schedule.timeZone,
    localDate: local.isoDate,
    localTime,
    isOpenNow,
    isHoliday: false,
    isWeekend: false,
    phase
  }
}

export function getAllMajorMarketStatuses(now: Date = new Date()): MarketHolidaySessionStatus[] {
  const regions: readonly MajorMarketRegion[] = ['CN', 'HK', 'US', 'JP', 'KR']
  return regions.map((r) => getMarketHolidayAndSessionStatus(r, now))
}

function escapeIcsText(raw: string): string {
  return raw
    .replace(/\\/g, '\\\\')
    .replace(/\r\n|\r|\n/g, '\\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
}

function isoDateToIcsCompact(isoDate: string): string {
  return isoDate.trim().slice(0, 10).replace(/-/g, '')
}

function isoTimestampToIcsUtc(isoTimestamp: string): string {
  const d = new Date(isoTimestamp)
  if (!Number.isFinite(d.getTime())) return '20260101T000000Z'
  const yyyy = String(d.getUTCFullYear()).padStart(4, '0')
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0')
  const dd = String(d.getUTCDate()).padStart(2, '0')
  const hh = String(d.getUTCHours()).padStart(2, '0')
  const mi = String(d.getUTCMinutes()).padStart(2, '0')
  const ss = String(d.getUTCSeconds()).padStart(2, '0')
  return `${yyyy}${mm}${dd}T${hh}${mi}${ss}Z`
}

/**
 * Pure RFC 5545 `.ics` calendar builder (C11).
 * Uses CRLF (`\r\n`) line endings, proper text escaping, exclusive `DTEND;VALUE=DATE`,
 * and deterministic UIDs for clean import into Apple Calendar, Outlook, and Google Calendar.
 */
export function buildCalendarIcs(
  events: readonly MarketCalendarEventItem[],
  options?: {
    calendarName?: string
    prodId?: string
    nowIso?: string
  }
): string {
  const prodId = options?.prodId ?? '-//Gildstep//Market Calendar//EN'
  const calName = options?.calendarName ?? 'Gildstep Market Calendar'
  const dtStamp = isoTimestampToIcsUtc(options?.nowIso ?? '2026-03-15T00:00:00.000Z')

  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    `PRODID:${prodId}`,
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeIcsText(calName)}`
  ]

  const sorted = [...events].sort((a, b) =>
    a.dateIso === b.dateIso ? a.id.localeCompare(b.id) : a.dateIso.localeCompare(b.dateIso)
  )

  for (const ev of sorted) {
    if (!ISO_DATE_RE.test(ev.dateIso.trim())) continue
    const startIso = ev.dateIso.trim().slice(0, 10)
    const endInclusive =
      ev.endDateIso && ISO_DATE_RE.test(ev.endDateIso.trim())
        ? ev.endDateIso.trim().slice(0, 10)
        : startIso
    // RFC 5545 VALUE=DATE DTEND is non-inclusive, so add 1 day
    const dtEndExclusive = addDaysIso(endInclusive, 1)
    const safeUid = ev.id.replace(/[^A-Za-z0-9._-]/g, '-')

    lines.push('BEGIN:VEVENT')
    lines.push(`UID:${safeUid}@gildstep.local`)
    lines.push(`DTSTAMP:${dtStamp}`)
    lines.push(`DTSTART;VALUE=DATE:${isoDateToIcsCompact(startIso)}`)
    lines.push(`DTEND;VALUE=DATE:${isoDateToIcsCompact(dtEndExclusive)}`)
    lines.push(`SUMMARY:${escapeIcsText(ev.title)}`)
    if (ev.summary && ev.summary.trim().length > 0) {
      lines.push(`DESCRIPTION:${escapeIcsText(ev.summary.trim())}`)
    }
    if (ev.location && ev.location.trim().length > 0) {
      lines.push(`LOCATION:${escapeIcsText(ev.location.trim())}`)
    }
    lines.push(`CATEGORIES:${escapeIcsText(ev.kind)}`)
    lines.push('END:VEVENT')
  }

  lines.push('END:VCALENDAR')
  return `${lines.join('\r\n')}\r\n`
}
