// Pure deterministic Market Holiday, Close-Buffer Confirmation & Split-Jump Detection Calendar
// for Gildstep v1.1.0 (P1-15 & P1-20).
// Covers 2025-2027 official exchange holidays for CN (SSE/SZSE), HK (HKEX), US (NYSE/NASDAQ),
// JP (TSE), and KR (KRX), plus timezone-aware intraday bar confirmation and split-jump checks.
// Zero Electron, DOM, SQLite, or Node-FS dependencies.

import type { Market } from '../types/domain'
import { addDaysIso, parseIsoDate } from './obligations'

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
