import { fromMinorUnits, fromScaledPrice, fromScaledQty } from '../engine/money'
import type { CurrencyCode } from '../types/domain'
import type { AppLocale } from './types'

const intlLocale = (locale: AppLocale): string => locale === 'en' ? 'en-US' : 'zh-CN'

export function formatNumber(
  locale: AppLocale,
  value: number | bigint,
  options?: Intl.NumberFormatOptions
): string {
  return new Intl.NumberFormat(intlLocale(locale), options).format(value)
}

/** Ratio input, e.g. 0.0525 represents 5.25%. Never use this result in ledger arithmetic. */
export function formatPercent(locale: AppLocale, ratio: number, digits = 2): string {
  return formatNumber(locale, ratio, {
    style: 'percent',
    minimumFractionDigits: digits,
    maximumFractionDigits: digits
  })
}

/** Group only the integer part. Converting minor units through a float loses cents near MAX_SAFE_INTEGER. */
function formatDecimal(locale: AppLocale, decimal: string, prefix = ''): string {
  const [whole, fraction] = decimal.replace(/^-/, '').split('.')
  const grouped = formatNumber(locale, BigInt(whole))
  const sign = decimal.startsWith('-') ? '-' : ''
  return `${sign}${prefix}${grouped}${fraction ? '.' + fraction : ''}`
}

export function formatMoney(locale: AppLocale, minor: number, currency: CurrencyCode): string {
  return formatDecimal(locale, fromMinorUnits(minor, currency), currency + ' ')
}

/** Preserve all significant price decimals, even for a sub-cent quote. */
export function formatPrice(locale: AppLocale, scaled: number, currency: CurrencyCode, minFractionDigits = 0): string {
  return formatDecimal(locale, fromScaledPrice(scaled, minFractionDigits), currency + ' ')
}

export function formatQuantity(locale: AppLocale, scaled: number): string {
  return formatDecimal(locale, fromScaledQty(scaled, true))
}

export const formatAmount = formatMoney

export function formatDate(
  locale: AppLocale,
  value: Date | string | number,
  options?: Intl.DateTimeFormatOptions
): string {
  // A ledger date is a calendar day, not an instant in the machine's time zone.
  const dayOnly = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
  const date = value instanceof Date ? value : new Date(value)
  const format: Intl.DateTimeFormatOptions = options ?? { year: 'numeric', month: 'short', day: 'numeric' }
  return new Intl.DateTimeFormat(intlLocale(locale), dayOnly ? { ...format, timeZone: 'UTC' } : format)
    .format(date)
}
