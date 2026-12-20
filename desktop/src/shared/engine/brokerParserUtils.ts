// Shared Broker Sync Normalization, OCC Option Parsing, CSV/XML Scanning Helpers.
// Extracted from brokerSyncParsers.ts for modular maintainability (zero behavior change).
// Zero Electron / DOM / Node-FS dependencies. All monetary math uses exact BigInt scaling.

import type {
  BrokerParsedCashBalance,
  BrokerParsedPosition,
  BrokerParsedTransaction,
  BrokerSyncProviderId,
  CurrencyCode,
  LedgerEventType,
  Market
} from '../types/domain'
import { CURRENCIES } from '../types/domain'
import { buildContentFingerprint } from './csvFingerprint'
import { normalizeInstrumentIdentity } from './instrumentIdentity'
import {
  PRICE_SCALE_BIGINT,
  QTY_SCALE_BIGINT,
  calcGrossMinor,
  currencyMinorFactor,
  mulDivHalfEven,
  toMinorUnits,
  toSafeNumber,
  toScaledPrice,
  toScaledQty
} from './money'

// ---------------------------------------------------------------------------
// 1. Public Normalized Snapshot & Read-Only US Equity Option Types
// ---------------------------------------------------------------------------

export type BrokerOptionPutCall = 'CALL' | 'PUT'
export type BrokerOptionSide = 'LONG' | 'SHORT'
export type BrokerOptionStrategyHint =
  | 'covered_call'
  | 'cash_secured_put'
  | 'long_call'
  | 'long_put'
  | 'short_call'
  | 'short_put'

export interface ParsedOccOptionSymbol {
  brokerSymbol: string
  underlyingSymbol: string
  expirationDate: string
  putCall: BrokerOptionPutCall
  strikeMinor: number
}

export interface BrokerNormalizedOptionPosition {
  brokerSymbol: string
  underlyingSymbol: string
  putCall: BrokerOptionPutCall
  strikeMinor: number
  expirationDate: string
  contracts: number
  side: BrokerOptionSide
  strategyHint: BrokerOptionStrategyHint
  marketValueMinor: number | null
  costBasisMinor: number | null
  unrealizedPnlMinor: number | null
  currency: CurrencyCode
  dteDays?: number | null
}

export interface BrokerNormalizedSnapshot {
  provider: BrokerSyncProviderId
  sourceLabel: string
  positions: BrokerParsedPosition[]
  optionPositions?: BrokerNormalizedOptionPosition[]
  transactions: BrokerParsedTransaction[]
  cashBalances: BrokerParsedCashBalance[]
  warnings: string[]
  /** Distinct broker-native account identifiers observed in this statement/snapshot (e.g., IBKR U-account or Schwab hashValue). */
  brokerAccountIds?: string[]
  /** Explicit flag indicating whether snapshot is complete and single-account eligible for cash calibration checkpoints. */
  calibrationEligible?: boolean
}

// ---------------------------------------------------------------------------
// 2. Shared Pure, ReDoS-Free Normalization Helpers
// ---------------------------------------------------------------------------

const VALID_CURRENCY_SET = new Set<string>(CURRENCIES)

const EXTRA_CURRENCY_ALIASES: Readonly<Record<string, CurrencyCode>> = {
  CNY: 'CNY',
  CNH: 'CNY',
  RMB: 'CNY',
  USD: 'USD',
  US$: 'USD',
  $: 'USD',
  HKD: 'HKD',
  HK$: 'HKD',
  EUR: 'EUR',
  '€': 'EUR',
  JPY: 'JPY',
  'JP¥': 'JPY',
  GBP: 'GBP',
  '£': 'GBP',
  SGD: 'SGD',
  'S$': 'SGD',
  KRW: 'KRW',
  '₩': 'KRW',
  'KR₩': 'KRW'
}

const UNSUPPORTED_DERIVATIVE_CATEGORIES = new Set<string>([
  'OPT',
  'OPTION',
  'OPTIONS',
  'FUT',
  'FUTURE',
  'FUTURES',
  'FOP',
  'WAR',
  'WARRANT',
  'WARRANTS',
  'CFD',
  'CASH',
  'FX',
  'FOREX',
  'CRYPTO_DERIVATIVE'
])

const HK_EXCHANGES = new Set<string>(['SEHK', 'HKEX', 'HKFE', 'HKG', 'HK'])
const CN_EXCHANGES = new Set<string>([
  'SEHKNTL',
  'SEHKSZSE',
  'SSE',
  'SZSE',
  'SHH',
  'SHZ',
  'BSE',
  'SH',
  'SZ',
  'SS'
])
const JP_EXCHANGES = new Set<string>(['TSEJ', 'TYO', 'JPX', 'OSE'])
const KR_EXCHANGES = new Set<string>(['KRX', 'KSE', 'KOSPI', 'KOSDAQ'])
const US_EXCHANGES = new Set<string>([
  'NASDAQ',
  'NYSE',
  'ARCA',
  'AMEX',
  'BATS',
  'IEX',
  'ISLAND',
  'DRCTEDGE',
  'MEMX',
  'PINK',
  'OTC',
  'OTCBB',
  'OTCMKT',
  'NYSEARCA',
  'NYSENAT'
])

export function normalizeBrokerCurrency(
  raw: string | null | undefined,
  fallback?: CurrencyCode
): CurrencyCode | null {
  const trimmed = (raw ?? '').trim()
  if (trimmed.length === 0) return fallback ?? null
  const upper = trimmed.toUpperCase()
  if (VALID_CURRENCY_SET.has(upper)) {
    return upper as CurrencyCode
  }
  const alias = EXTRA_CURRENCY_ALIASES[trimmed] ?? EXTRA_CURRENCY_ALIASES[upper]
  if (alias) return alias
  return null
}

function isCnEtfCandidate(symbolUpper: string, description?: string | null, assetCategory?: string | null): boolean {
  const code = symbolUpper
    .replace(/^(?:SH|SZ|BJ)[.:]?/, '')
    .replace(/\.(?:SH|SZ|SS|BJ)$/, '')
  if (/^(?:51|56|58|15|16)\d{4}$/.test(code)) {
    return true
  }
  const descUpper = (description ?? '').toUpperCase()
  const catUpper = (assetCategory ?? '').toUpperCase()
  return catUpper === 'ETF' || descUpper.includes('ETF')
}

export function inferBrokerMarket(input: {
  symbol?: string | null
  listingExchange?: string | null
  exchange?: string | null
  currency?: CurrencyCode | null
  rawCurrency?: string | null
  assetCategory?: string | null
  description?: string | null
}): Market {
  const sym = (input.symbol ?? '').trim().toUpperCase()
  const primaryEx = (input.listingExchange ?? '').trim().toUpperCase()
  const secondaryEx = (input.exchange ?? '').trim().toUpperCase()
  const ex = primaryEx && primaryEx !== 'SMART' ? primaryEx : secondaryEx && secondaryEx !== 'SMART' ? secondaryEx : ''
  const rawCur = (input.rawCurrency ?? input.currency ?? '').trim().toUpperCase()

  if (ex.length > 0) {
    if (HK_EXCHANGES.has(ex)) return 'HK'
    if (CN_EXCHANGES.has(ex)) {
      return isCnEtfCandidate(sym, input.description, input.assetCategory) ? 'CN_ETF' : 'CN_A'
    }
    if (JP_EXCHANGES.has(ex) || (ex === 'TSE' && rawCur === 'JPY')) return 'JP'
    if (KR_EXCHANGES.has(ex)) return 'KR'
    if (US_EXCHANGES.has(ex)) return 'US'
  }

  if (sym.endsWith('.HK') || sym.startsWith('HK.') || sym.startsWith('HK:')) return 'HK'
  if (sym.endsWith('.T') || sym.endsWith('.JP') || sym.startsWith('JP.')) return 'JP'
  if (sym.endsWith('.KS') || sym.endsWith('.KQ') || sym.startsWith('KR.')) return 'KR'
  if (
    /\.(?:SH|SS|SZ|BJ)$/.test(sym) ||
    /^(?:SH|SZ|BJ)[.:]?\d{6}$/.test(sym)
  ) {
    return isCnEtfCandidate(sym, input.description, input.assetCategory) ? 'CN_ETF' : 'CN_A'
  }

  if (rawCur === 'HKD') return 'HK'
  if (rawCur === 'CNH' || rawCur === 'CNY') {
    return isCnEtfCandidate(sym, input.description, input.assetCategory) ? 'CN_ETF' : 'CN_A'
  }
  if (rawCur === 'JPY') return 'JP'
  if (rawCur === 'KRW') return 'KR'
  return 'US'
}

export function normalizeBrokerSymbol(rawSymbol: string | null | undefined, market: Market): string {
  const raw = (rawSymbol ?? '').trim().toUpperCase()
  if (raw.length === 0) return ''

  let prepped = raw
  if (market === 'US') {
    // Normalize US share-class separators from IBKR ("BRK B") and Schwab ("BRK/B") -> "BRK.B"
    const classMatch = /^([A-Z]{1,4})[\s/-]([A-Z])$/.exec(prepped)
    if (classMatch) {
      prepped = `${classMatch[1]}.${classMatch[2]}`
    }
  }

  return normalizeInstrumentIdentity({ symbol: prepped, market }).canonicalSymbol
}

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (year < 1970 || year > 2200 || month < 1 || month > 12 || day < 1) return false
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
  const maxDays = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1]
  return day <= maxDays
}

function formatIsoDate(year: number, month: number, day: number): string | null {
  if (!isValidCalendarDate(year, month, day)) return null
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

function parseSingleDateToken(token: string): string | null {
  const s = token.trim()
  if (s.length === 0) return null

  // ISO or slash YYYY-MM-DD / YYYY/M/D (optionally followed by time, T, comma, semicolon)
  const ymd = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[\sT,;].*)?$/.exec(s)
  if (ymd) {
    return formatIsoDate(
      Number.parseInt(ymd[1], 10),
      Number.parseInt(ymd[2], 10),
      Number.parseInt(ymd[3], 10)
    )
  }

  // US MM/DD/YYYY or M/D/YYYY (optionally followed by time)
  const mdy = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s.*)?$/.exec(s)
  if (mdy) {
    return formatIsoDate(
      Number.parseInt(mdy[3], 10),
      Number.parseInt(mdy[1], 10),
      Number.parseInt(mdy[2], 10)
    )
  }

  // Compact YYYYMMDD (IBKR Flex XML `20261201`, `20261201;093000`, OFX `20261201120000[-5:EST]`)
  const compact = /^(\d{4})(\d{2})(\d{2})(?:$|[\s;T.\d[-])/.exec(s)
  if (compact) {
    return formatIsoDate(
      Number.parseInt(compact[1], 10),
      Number.parseInt(compact[2], 10),
      Number.parseInt(compact[3], 10)
    )
  }

  return null
}

/**
 * Normalizes broker date strings into canonical `YYYY-MM-DD`.
 * Supports ISO (`YYYY-MM-DD`), compact (`YYYYMMDD`), OFX timestamps (`YYYYMMDDHHMMSS[-5:EST]`),
 * US slash (`MM/DD/YYYY`), and Schwab `"MM/DD/YYYY as of MM/DD/YYYY"` (uses effective "as of" date).
 */
export function normalizeBrokerDate(raw: string | null | undefined): string | null {
  const trimmed = (raw ?? '').trim()
  if (trimmed.length === 0) return null

  const lower = trimmed.toLowerCase()
  const asOfIdx = lower.indexOf(' as of ')
  if (asOfIdx >= 0) {
    const effectivePart = trimmed.slice(asOfIdx + ' as of '.length).trim()
    const effectiveDate = parseSingleDateToken(effectivePart)
    if (effectiveDate) return effectiveDate
    return parseSingleDateToken(trimmed.slice(0, asOfIdx).trim())
  }

  return parseSingleDateToken(trimmed)
}

const CURRENCY_PREFIXES = [
  'US$',
  'HK$',
  'S$',
  'JP¥',
  'KR₩',
  'RMB',
  'CNY',
  'CNH',
  'USD',
  'HKD',
  'JPY',
  'EUR',
  'GBP',
  'SGD',
  'KRW',
  '$',
  '¥',
  '€',
  '£',
  '₩'
] as const

/**
 * Cleans accounting-formatted numeric tokens (e.g. `"($1,234.56)"`, `"-$42.10"`, `"+1,000.00"`)
 * into a strict decimal string suitable for exact BigInt scaling. Returns `null` if blank/invalid.
 */
export function cleanNumericToken(raw: unknown): string | null {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return null
    return Object.is(raw, -0) ? '0' : String(raw)
  }
  if (typeof raw !== 'string') return null

  let s = raw.trim()
  if (s.length === 0 || s === '--' || s === '-' || s.toUpperCase() === 'N/A') {
    return null
  }

  let isNegative = false
  if (s.startsWith('(') && s.endsWith(')')) {
    isNegative = true
    s = s.slice(1, -1).trim()
  }

  if (s.startsWith('-')) {
    isNegative = !isNegative
    s = s.slice(1).trim()
  } else if (s.startsWith('+')) {
    s = s.slice(1).trim()
  }

  const upper = s.toUpperCase()
  for (const prefix of CURRENCY_PREFIXES) {
    if (upper.startsWith(prefix)) {
      s = s.slice(prefix.length).trim()
      break
    }
  }

  if (s.startsWith('-')) {
    isNegative = !isNegative
    s = s.slice(1).trim()
  } else if (s.startsWith('+')) {
    s = s.slice(1).trim()
  }

  // Remove thousands separators and inner spaces
  s = s.replace(/,/g, '').replace(/\s+/g, '')
  if (s.length === 0) return null

  if (!/^(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(s)) {
    return null
  }

  // Check if all significant digits are zero so we never emit "-0"
  const mantissa = s.split(/[eE]/)[0]
  if (/^[0.]+$/.test(mantissa)) {
    return '0'
  }

  return isNegative ? `-${s}` : s
}

export function tryToScaledQty(raw: unknown): number | null {
  const token = cleanNumericToken(raw)
  if (token === null) return null
  try {
    return toScaledQty(token)
  } catch {
    return null
  }
}

export function tryToScaledPrice(raw: unknown): number | null {
  const token = cleanNumericToken(raw)
  if (token === null) return null
  try {
    return toScaledPrice(token)
  } catch {
    return null
  }
}

export function tryToMinorUnits(raw: unknown, currency: CurrencyCode): number | null {
  const token = cleanNumericToken(raw)
  if (token === null) return null
  try {
    return toMinorUnits(token, currency)
  } catch {
    return null
  }
}

export function deriveUnitPriceFromTotalMinor(
  totalMinor: number,
  quantityScaled: number,
  currency: CurrencyCode
): number | null {
  const absQty = Math.abs(quantityScaled)
  if (absQty <= 0 || !Number.isSafeInteger(totalMinor)) return null
  try {
    const minorFactor = BigInt(currencyMinorFactor(currency))
    const unitScaled = mulDivHalfEven(
      BigInt(Math.abs(totalMinor)) * PRICE_SCALE_BIGINT,
      QTY_SCALE_BIGINT,
      BigInt(absQty) * minorFactor
    )
    return toSafeNumber(unitScaled, 'deriveUnitPriceFromTotalMinor')
  } catch {
    return null
  }
}

export function makeTxFingerprint(
  provider: BrokerSyncProviderId,
  tx: {
    eventDate: string
    eventType: LedgerEventType
    symbol: string | null
    quantityScaled: number | null
    unitPriceScaled: number | null
    grossAmountMinor: number
    currency: CurrencyCode
    feeMinor: number
    taxMinor: number
  }
): string {
  return buildContentFingerprint({
    accountId: provider,
    eventDate: tx.eventDate,
    eventType: tx.eventType,
    symbol: tx.symbol ?? '',
    quantityScaled: Math.abs(tx.quantityScaled ?? 0),
    unitPriceScaled: Math.abs(tx.unitPriceScaled ?? 0),
    grossAmountMinor: Math.abs(tx.grossAmountMinor),
    currency: tx.currency,
    feeMinor: Math.abs(tx.feeMinor),
    taxMinor: Math.abs(tx.taxMinor)
  })
}

export function decodeXmlEntities(value: string): string {
  if (!value.includes('&')) return value
  let out = ''
  let i = 0
  while (i < value.length) {
    if (value[i] === '&') {
      const semi = value.indexOf(';', i + 1)
      if (semi > i + 1 && semi - i <= 12) {
        const entity = value.slice(i + 1, semi)
        if (entity === 'amp') {
          out += '&'
          i = semi + 1
          continue
        }
        if (entity === 'lt') {
          out += '<'
          i = semi + 1
          continue
        }
        if (entity === 'gt') {
          out += '>'
          i = semi + 1
          continue
        }
        if (entity === 'quot') {
          out += '"'
          i = semi + 1
          continue
        }
        if (entity === 'apos') {
          out += "'"
          i = semi + 1
          continue
        }
        if (entity.startsWith('#x') || entity.startsWith('#X')) {
          const cp = Number.parseInt(entity.slice(2), 16)
          if (Number.isInteger(cp) && cp > 0 && cp <= 0x10ffff) {
            out += String.fromCodePoint(cp)
            i = semi + 1
            continue
          }
        } else if (entity.startsWith('#')) {
          const cp = Number.parseInt(entity.slice(1), 10)
          if (Number.isInteger(cp) && cp > 0 && cp <= 0x10ffff) {
            out += String.fromCodePoint(cp)
            i = semi + 1
            continue
          }
        }
      }
    }
    out += value[i]
    i += 1
  }
  return out
}

export function normalizeHeaderKey(header: string): string {
  return header.trim().toLowerCase().replace(/[^a-z0-9]/g, '')
}

export function findColumnIndex(headers: ReadonlyArray<string>, aliases: ReadonlyArray<string>): number {
  const normAliases = new Set(aliases.map(normalizeHeaderKey))
  for (let i = 0; i < headers.length; i++) {
    if (normAliases.has(normalizeHeaderKey(headers[i]))) {
      return i
    }
  }
  return -1
}

export function getCell(row: ReadonlyArray<string>, col: number): string {
  if (col < 0 || col >= row.length) return ''
  return row[col].trim()
}

export function isUnsupportedDerivativeCategory(rawCategory: string | null | undefined): boolean {
  const cat = (rawCategory ?? '').trim().toUpperCase()
  if (cat.length === 0) return false
  if (UNSUPPORTED_DERIVATIVE_CATEGORIES.has(cat)) return true
  return (
    cat.includes('OPTION') ||
    cat.includes('FUTURE') ||
    cat.includes('WARRANT') ||
    cat.includes('FOREX') ||
    cat.includes('CFD')
  )
}

export function isEquityOptionCategory(rawCategory: string | null | undefined): boolean {
  const cat = (rawCategory ?? '').trim().toUpperCase()
  if (cat.length === 0) return false
  if (cat === 'FOP' || cat.includes('FUTURE') || cat.includes('WARRANT') || cat.includes('FX') || cat.includes('FOREX') || cat.includes('CFD')) {
    return false
  }
  return cat === 'OPT' || cat === 'OPTION' || cat === 'OPTIONS' || cat.includes('OPTION')
}

const MONTH_NAME_TO_NUMBER: Readonly<Record<string, number>> = {
  JAN: 1,
  FEB: 2,
  MAR: 3,
  APR: 4,
  MAY: 5,
  JUN: 6,
  JUL: 7,
  AUG: 8,
  SEP: 9,
  OCT: 10,
  NOV: 11,
  DEC: 12
}

function parseOptionStrikeToMinor(rawStrike: string, allowOccThousandths: boolean): number | null {
  const cleaned = rawStrike.trim().replace(/^\$/, '').replace(/,/g, '')
  if (cleaned.length === 0) return null
  if (allowOccThousandths && /^\d{8}$/.test(cleaned)) {
    try {
      const thousandths = BigInt(cleaned)
      if (thousandths <= 0n) return null
      const minor = toSafeNumber(mulDivHalfEven(thousandths, 1n, 10n), 'parseOccOptionSymbol.strike')
      return minor > 0 ? minor : null
    } catch {
      return null
    }
  }
  const minor = tryToMinorUnits(cleaned, 'USD')
  return minor !== null && minor > 0 ? minor : null
}

function normalizeOptionPutCall(raw: string | null | undefined): BrokerOptionPutCall | null {
  const u = (raw ?? '').trim().toUpperCase()
  if (u === 'C' || u === 'CALL') return 'CALL'
  if (u === 'P' || u === 'PUT') return 'PUT'
  return null
}

function normalizeOptionUnderlying(raw: string): string | null {
  const trimmed = raw.trim().toUpperCase()
  if (trimmed.length === 0 || trimmed.length > 10) return null
  const normalized = normalizeBrokerSymbol(trimmed, 'US')
  if (!/^[A-Z][A-Z0-9]{0,5}(?:\.[A-Z])?$/.test(normalized)) return null
  return normalized
}

/**
 * Pure, ReDoS-free OCC & broker US equity option symbol parser.
 * Supports:
 * - Standard 21-char OCC symbols (`AAPL  270115C00250000`, `AAPL 261218C00250000`, `BRK.B 270115P00450000`)
 * - Compact OCC formats (`AAPL270115C250`, `AAPL270115C250.5`, `-AAPL270115C00250000`)
 * - Broker readable formats (`NVDA 01/15/2027 150.00 C`, `NVDA 2027-01-15 150 CALL`, `AAPL 15JAN27 250 C`, `AAPL Jan 15 2027 250.00 Put`)
 */
export function parseOccOptionSymbol(raw: string | null | undefined): ParsedOccOptionSymbol | null {
  const brokerSymbol = (raw ?? '').trim()
  if (brokerSymbol.length === 0 || brokerSymbol.length > 128) return null

  const candidate = brokerSymbol.replace(/^[.-]+/, '').trim().toUpperCase()
  if (candidate.length < 10) return null

  // 1. Spaced OCC format: `<ROOT> <YYMMDD><C|P><STRIKE>` or `<ROOT> <YYMMDD> <C|P> <STRIKE>`
  const spacedOcc =
    /^([A-Z][A-Z0-9./-]{0,5}(?:\s[A-Z])?)\s+(\d{2})(\d{2})(\d{2})\s*([CP])\s*\$?(\d{1,8}(?:\.\d{1,4})?)$/.exec(
      candidate
    )
  if (spacedOcc) {
    const underlyingSymbol = normalizeOptionUnderlying(spacedOcc[1])
    const expirationDate = formatIsoDate(
      2000 + Number.parseInt(spacedOcc[2], 10),
      Number.parseInt(spacedOcc[3], 10),
      Number.parseInt(spacedOcc[4], 10)
    )
    const putCall = normalizeOptionPutCall(spacedOcc[5])
    const strikeMinor = parseOptionStrikeToMinor(spacedOcc[6], true)
    if (underlyingSymbol && expirationDate && putCall && strikeMinor !== null) {
      return { brokerSymbol, underlyingSymbol, expirationDate, putCall, strikeMinor }
    }
  }

  // 2. Compact OCC format without space: `AAPL270115C00250000`, `AAPL270115C250`, `BRK.B270115P450.5`
  const compactOcc =
    /^([A-Z]{1,6}(?:[./-][A-Z])?)(\d{2})(\d{2})(\d{2})([CP])(\d{1,8}(?:\.\d{1,4})?)$/.exec(
      candidate
    )
  if (compactOcc) {
    const underlyingSymbol = normalizeOptionUnderlying(compactOcc[1])
    const expirationDate = formatIsoDate(
      2000 + Number.parseInt(compactOcc[2], 10),
      Number.parseInt(compactOcc[3], 10),
      Number.parseInt(compactOcc[4], 10)
    )
    const putCall = normalizeOptionPutCall(compactOcc[5])
    const strikeMinor = parseOptionStrikeToMinor(compactOcc[6], true)
    if (underlyingSymbol && expirationDate && putCall && strikeMinor !== null) {
      return { brokerSymbol, underlyingSymbol, expirationDate, putCall, strikeMinor }
    }
  }

  // 3. Readable slash or ISO date formats:
  //    `NVDA 01/15/2027 150.00 C`, `NVDA 01/15/27 150 PUT`, `NVDA 2027-01-15 150.00 CALL`,
  //    or put/call before strike: `NVDA 01/15/2027 C 150.00`
  const readableSlashOrIso =
    /^([A-Z][A-Z0-9./-]{0,5}(?:\s[A-Z])?)\s+(\d{1,2}\/\d{1,2}\/\d{2,4}|\d{4}-\d{1,2}-\d{1,2})\s+(?:\$?(\d{1,7}(?:\.\d{1,4})?)\s+(CALL|PUT|C|P)|(CALL|PUT|C|P)\s+\$?(\d{1,7}(?:\.\d{1,4})?))$/.exec(
      candidate
    )
  if (readableSlashOrIso) {
    const underlyingSymbol = normalizeOptionUnderlying(readableSlashOrIso[1])
    const dateToken = readableSlashOrIso[2]
    let expirationDate: string | null = null
    const shortMdy = /^(\d{1,2})\/(\d{1,2})\/(\d{2})$/.exec(dateToken)
    if (shortMdy) {
      expirationDate = formatIsoDate(
        2000 + Number.parseInt(shortMdy[3], 10),
        Number.parseInt(shortMdy[1], 10),
        Number.parseInt(shortMdy[2], 10)
      )
    } else {
      expirationDate = parseSingleDateToken(dateToken)
    }
    const rawStrike = readableSlashOrIso[3] ?? readableSlashOrIso[6] ?? ''
    const rawPc = readableSlashOrIso[4] ?? readableSlashOrIso[5] ?? ''
    const putCall = normalizeOptionPutCall(rawPc)
    const strikeMinor = parseOptionStrikeToMinor(rawStrike, false)
    if (underlyingSymbol && expirationDate && putCall && strikeMinor !== null) {
      return { brokerSymbol, underlyingSymbol, expirationDate, putCall, strikeMinor }
    }
  }

  // 4. IBKR / Firstrade month-name formats:
  //    `AAPL 15JAN27 250 C`, `AAPL 15 JAN 2027 250.00 PUT`, `AAPL JAN 15 2027 $250 Call`
  const dayMonthYear =
    /^([A-Z][A-Z0-9./-]{0,5}(?:\s[A-Z])?)\s+(\d{1,2})\s*([A-Z]{3})\s*(\d{2}|\d{4})\s+(?:\$?(\d{1,7}(?:\.\d{1,4})?)\s+(CALL|PUT|C|P)|(CALL|PUT|C|P)\s+\$?(\d{1,7}(?:\.\d{1,4})?))$/.exec(
      candidate
    )
  if (dayMonthYear) {
    const underlyingSymbol = normalizeOptionUnderlying(dayMonthYear[1])
    const day = Number.parseInt(dayMonthYear[2], 10)
    const month = MONTH_NAME_TO_NUMBER[dayMonthYear[3]]
    const rawYear = Number.parseInt(dayMonthYear[4], 10)
    const year = dayMonthYear[4].length === 2 ? 2000 + rawYear : rawYear
    const expirationDate = month ? formatIsoDate(year, month, day) : null
    const rawStrike = dayMonthYear[5] ?? dayMonthYear[8] ?? ''
    const rawPc = dayMonthYear[6] ?? dayMonthYear[7] ?? ''
    const putCall = normalizeOptionPutCall(rawPc)
    const strikeMinor = parseOptionStrikeToMinor(rawStrike, false)
    if (underlyingSymbol && expirationDate && putCall && strikeMinor !== null) {
      return { brokerSymbol, underlyingSymbol, expirationDate, putCall, strikeMinor }
    }
  }

  const monthDayYear =
    /^([A-Z][A-Z0-9./-]{0,5}(?:\s[A-Z])?)\s+([A-Z]{3})\s+(\d{1,2}),?\s+(\d{2}|\d{4})\s+(?:\$?(\d{1,7}(?:\.\d{1,4})?)\s+(CALL|PUT|C|P)|(CALL|PUT|C|P)\s+\$?(\d{1,7}(?:\.\d{1,4})?))$/.exec(
      candidate
    )
  if (monthDayYear) {
    const underlyingSymbol = normalizeOptionUnderlying(monthDayYear[1])
    const month = MONTH_NAME_TO_NUMBER[monthDayYear[2]]
    const day = Number.parseInt(monthDayYear[3], 10)
    const rawYear = Number.parseInt(monthDayYear[4], 10)
    const year = monthDayYear[4].length === 2 ? 2000 + rawYear : rawYear
    const expirationDate = month ? formatIsoDate(year, month, day) : null
    const rawStrike = monthDayYear[5] ?? monthDayYear[8] ?? ''
    const rawPc = monthDayYear[6] ?? monthDayYear[7] ?? ''
    const putCall = normalizeOptionPutCall(rawPc)
    const strikeMinor = parseOptionStrikeToMinor(rawStrike, false)
    if (underlyingSymbol && expirationDate && putCall && strikeMinor !== null) {
      return { brokerSymbol, underlyingSymbol, expirationDate, putCall, strikeMinor }
    }
  }

  return null
}

/**
 * Computes integer calendar days to expiration (DTE) relative to a reference UTC date.
 */
export function computeOptionDteDays(
  expirationDate: string,
  referenceDate: Date | string = new Date()
): number | null {
  const expMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(expirationDate.trim())
  if (!expMatch) return null
  const expYear = Number.parseInt(expMatch[1], 10)
  const expMonth = Number.parseInt(expMatch[2], 10)
  const expDay = Number.parseInt(expMatch[3], 10)
  if (!isValidCalendarDate(expYear, expMonth, expDay)) return null

  let refUtcMidnightMs: number
  if (typeof referenceDate === 'string') {
    const normalizedRef = normalizeBrokerDate(referenceDate)
    if (!normalizedRef) return null
    const rm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(normalizedRef)
    if (!rm) return null
    refUtcMidnightMs = Date.UTC(
      Number.parseInt(rm[1], 10),
      Number.parseInt(rm[2], 10) - 1,
      Number.parseInt(rm[3], 10)
    )
  } else {
    if (!Number.isFinite(referenceDate.getTime())) return null
    refUtcMidnightMs = Date.UTC(
      referenceDate.getUTCFullYear(),
      referenceDate.getUTCMonth(),
      referenceDate.getUTCDate()
    )
  }

  const expUtcMidnightMs = Date.UTC(expYear, expMonth - 1, expDay)
  return Math.floor((expUtcMidnightMs - refUtcMidnightMs) / 86_400_000)
}

export interface RawOptionPositionBuildInput {
  brokerSymbol: string
  underlyingSymbol?: string | null
  putCall?: string | null
  strikeRaw?: unknown
  expirationRaw?: string | null
  signedContracts: number
  multiplier?: number | null
  currency: CurrencyCode
  marketValueMinor?: number | null
  markPriceScaled?: number | null
  costBasisTotalMinor?: number | null
  avgCostPriceScaled?: number | null
  explicitUnrealizedPnlMinor?: number | null
}

export function buildNormalizedOptionPosition(
  input: RawOptionPositionBuildInput
): BrokerNormalizedOptionPosition | null {
  if (!Number.isFinite(input.signedContracts) || input.signedContracts === 0) {
    return null
  }
  const parsedOcc = parseOccOptionSymbol(input.brokerSymbol)
  const underlyingSymbol =
    parsedOcc?.underlyingSymbol ??
    (input.underlyingSymbol ? normalizeOptionUnderlying(input.underlyingSymbol) : null)
  const putCall = parsedOcc?.putCall ?? normalizeOptionPutCall(input.putCall)
  const expirationDate =
    parsedOcc?.expirationDate ?? normalizeBrokerDate(input.expirationRaw ?? null)
  const strikeMinor =
    parsedOcc?.strikeMinor ??
    (input.strikeRaw !== undefined && input.strikeRaw !== null
      ? (() => {
          const token = cleanNumericToken(input.strikeRaw)
          return token ? parseOptionStrikeToMinor(token, false) : null
        })()
      : null)

  if (!underlyingSymbol || !putCall || !expirationDate || strikeMinor === null || strikeMinor <= 0) {
    return null
  }

  const contracts = Math.abs(input.signedContracts)
  const side: BrokerOptionSide = input.signedContracts < 0 ? 'SHORT' : 'LONG'
  const multiplier =
    typeof input.multiplier === 'number' && Number.isFinite(input.multiplier) && input.multiplier > 0
      ? Math.trunc(input.multiplier)
      : 100

  const contractsScaled = tryToScaledQty(contracts)
  const totalUnitsScaled =
    contractsScaled !== null
      ? toSafeNumber(BigInt(Math.abs(contractsScaled)) * BigInt(multiplier), 'option.totalUnits')
      : null

  let marketValueMinor =
    input.marketValueMinor !== undefined ? input.marketValueMinor : null
  if (marketValueMinor === null && input.markPriceScaled !== null && input.markPriceScaled !== undefined && totalUnitsScaled !== null) {
    const absMktVal = calcGrossMinor(totalUnitsScaled, Math.abs(input.markPriceScaled), input.currency)
    marketValueMinor = side === 'SHORT' ? -absMktVal : absMktVal
  }

  let costBasisMinor: number | null = null
  if (input.costBasisTotalMinor !== null && input.costBasisTotalMinor !== undefined) {
    costBasisMinor = Math.abs(input.costBasisTotalMinor)
  } else if (
    input.avgCostPriceScaled !== null &&
    input.avgCostPriceScaled !== undefined &&
    totalUnitsScaled !== null
  ) {
    costBasisMinor = calcGrossMinor(totalUnitsScaled, Math.abs(input.avgCostPriceScaled), input.currency)
  }

  let unrealizedPnlMinor =
    input.explicitUnrealizedPnlMinor !== undefined ? input.explicitUnrealizedPnlMinor : null
  if (unrealizedPnlMinor === null && marketValueMinor !== null && costBasisMinor !== null) {
    const absMkt = Math.abs(marketValueMinor)
    const absCost = Math.abs(costBasisMinor)
    unrealizedPnlMinor = side === 'SHORT' ? absCost - absMkt : absMkt - absCost
  }

  const defaultStrategyHint: BrokerOptionStrategyHint =
    side === 'LONG'
      ? putCall === 'CALL'
        ? 'long_call'
        : 'long_put'
      : putCall === 'PUT'
        ? 'cash_secured_put'
        : 'short_call'

  return {
    brokerSymbol: input.brokerSymbol.trim(),
    underlyingSymbol,
    putCall,
    strikeMinor,
    expirationDate,
    contracts,
    side,
    strategyHint: defaultStrategyHint,
    marketValueMinor,
    costBasisMinor,
    unrealizedPnlMinor,
    currency: input.currency,
    dteDays: computeOptionDteDays(expirationDate)
  }
}

/**
 * Classifies read-only option strategy hints using spot equity shares from the same snapshot:
 * - Short call covered by `>= contracts * 100` matching spot shares -> `covered_call` (otherwise `short_call`)
 * - Short put -> `cash_secured_put`
 * - Long call / Long put -> `long_call` / `long_put`
 */
export function classifyOptionPositions(
  optionPositions: ReadonlyArray<BrokerNormalizedOptionPosition>,
  spotPositions: ReadonlyArray<BrokerParsedPosition>,
  referenceDate?: Date | string
): BrokerNormalizedOptionPosition[] {
  if (optionPositions.length === 0) return []

  const availableSpotSharesScaledBySymbol = new Map<string, bigint>()
  for (const pos of spotPositions) {
    if (pos.quantityScaled <= 0) continue
    const key = normalizeBrokerSymbol(pos.symbol, pos.market === 'US' ? 'US' : pos.market)
    const prev = availableSpotSharesScaledBySymbol.get(key) ?? 0n
    availableSpotSharesScaledBySymbol.set(key, prev + BigInt(Math.trunc(pos.quantityScaled)))
  }

  return optionPositions.map((opt) => {
    let strategyHint: BrokerOptionStrategyHint
    if (opt.side === 'LONG') {
      strategyHint = opt.putCall === 'CALL' ? 'long_call' : 'long_put'
    } else if (opt.putCall === 'PUT') {
      strategyHint = 'cash_secured_put'
    } else {
      const underlyingKey = normalizeBrokerSymbol(opt.underlyingSymbol, 'US')
      const availableScaled = availableSpotSharesScaledBySymbol.get(underlyingKey) ?? 0n
      const contractsScaled = tryToScaledQty(opt.contracts)
      const requiredSharesScaled =
        contractsScaled !== null && contractsScaled > 0
          ? BigInt(Math.abs(contractsScaled)) * 100n
          : 0n
      if (requiredSharesScaled > 0n && availableScaled >= requiredSharesScaled) {
        strategyHint = 'covered_call'
        availableSpotSharesScaledBySymbol.set(
          underlyingKey,
          availableScaled - requiredSharesScaled
        )
      } else {
        strategyHint = 'short_call'
      }
    }

    return {
      ...opt,
      strategyHint,
      dteDays:
        referenceDate !== undefined
          ? computeOptionDteDays(opt.expirationDate, referenceDate)
          : opt.dteDays ?? computeOptionDteDays(opt.expirationDate)
    }
  })
}

export function mergeCashBalances(
  entries: ReadonlyArray<BrokerParsedCashBalance>
): BrokerParsedCashBalance[] {
  const sums = new Map<CurrencyCode, bigint>()
  for (const item of entries) {
    sums.set(item.currency, (sums.get(item.currency) ?? 0n) + BigInt(item.balanceMinor))
  }
  return Array.from(sums.entries())
    .map(([currency, total]) => ({
      currency,
      balanceMinor: toSafeNumber(total, `cashBalance(${currency})`)
    }))
    .sort((a, b) => a.currency.localeCompare(b.currency))
}

export function extractLeadingTickerFromDescription(desc: string): string | null {
  const trimmed = desc.trim().toUpperCase()
  const parenMatch = /^([A-Z0-9.]{1,12})\(/.exec(trimmed)
  if (parenMatch) return parenMatch[1]
  return null
}

// ---------------------------------------------------------------------------
// 3. Linear-Time O(n) ReDoS-Free XML Element Scanner (for IBKR Flex XML)
// ---------------------------------------------------------------------------

export interface ScannedXmlElement {
  tagName: string
  attrs: Record<string, string>
}

function isXmlWhitespace(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13
}

function isXmlNameChar(code: number): boolean {
  return (
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    (code >= 48 && code <= 57) ||
    code === 95 ||
    code === 45 ||
    code === 58 ||
    code === 46
  )
}

export function scanXmlElements(xml: string, targetTags: ReadonlySet<string>): ScannedXmlElement[] {
  const results: ScannedXmlElement[] = []
  const len = xml.length
  let i = 0

  while (i < len) {
    const lt = xml.indexOf('<', i)
    if (lt === -1) break
    i = lt + 1
    if (i >= len) break

    // Skip comments <!-- ... -->
    if (xml.startsWith('!--', i)) {
      const endComment = xml.indexOf('-->', i + 3)
      i = endComment === -1 ? len : endComment + 3
      continue
    }

    // Skip CDATA <![CDATA[ ... ]]>
    if (xml.startsWith('![CDATA[', i)) {
      const endCdata = xml.indexOf(']]>', i + 8)
      i = endCdata === -1 ? len : endCdata + 3
      continue
    }

    // Skip processing instructions <? ... ?>
    if (xml[i] === '?') {
      const endPi = xml.indexOf('?>', i + 1)
      i = endPi === -1 ? len : endPi + 2
      continue
    }

    // Skip closing tags </ ... > and declarations <! ... >
    if (xml[i] === '/' || xml[i] === '!') {
      const gt = xml.indexOf('>', i + 1)
      i = gt === -1 ? len : gt + 1
      continue
    }

    // Read tag name
    const tagStart = i
    while (i < len && isXmlNameChar(xml.charCodeAt(i))) {
      i += 1
    }
    const tagName = xml.slice(tagStart, i)
    if (tagName.length === 0) {
      continue
    }

    const wantAttrs = targetTags.has(tagName)
    const attrs: Record<string, string> = {}

    // Scan attributes until unquoted '>'
    while (i < len) {
      while (i < len && isXmlWhitespace(xml.charCodeAt(i))) {
        i += 1
      }
      if (i >= len) break

      const ch = xml[i]
      if (ch === '>') {
        i += 1
        break
      }
      if (ch === '/' && i + 1 < len && xml[i + 1] === '>') {
        i += 2
        break
      }

      const attrStart = i
      while (i < len && isXmlNameChar(xml.charCodeAt(i))) {
        i += 1
      }
      const attrName = xml.slice(attrStart, i)
      if (attrName.length === 0) {
        i += 1
        continue
      }

      while (i < len && isXmlWhitespace(xml.charCodeAt(i))) {
        i += 1
      }
      if (i >= len || xml[i] !== '=') {
        continue
      }
      i += 1 // skip '='
      while (i < len && isXmlWhitespace(xml.charCodeAt(i))) {
        i += 1
      }
      if (i >= len) break

      const quote = xml[i]
      let attrVal = ''
      if (quote === '"' || quote === "'") {
        i += 1
        const valStart = i
        const closeQuote = xml.indexOf(quote, i)
        if (closeQuote === -1) {
          attrVal = xml.slice(valStart)
          i = len
        } else {
          attrVal = xml.slice(valStart, closeQuote)
          i = closeQuote + 1
        }
      } else {
        const valStart = i
        while (i < len && !isXmlWhitespace(xml.charCodeAt(i)) && xml[i] !== '>' && xml[i] !== '/') {
          i += 1
        }
        attrVal = xml.slice(valStart, i)
      }

      if (wantAttrs) {
        attrs[attrName] = decodeXmlEntities(attrVal)
      }
    }

    if (wantAttrs) {
      results.push({ tagName, attrs })
    }
  }

  return results
}

export function readXmlSimpleElementText(xml: string, tagName: string): string | null {
  const openTag = `<${tagName}>`
  const closeTag = `</${tagName}>`
  const startIdx = xml.indexOf(openTag)
  if (startIdx === -1) return null
  const contentStart = startIdx + openTag.length
  const endIdx = xml.indexOf(closeTag, contentStart)
  if (endIdx === -1) return null
  return decodeXmlEntities(xml.slice(contentStart, endIdx).trim())
}


export function parseSignedNumber(raw: unknown): number | null {
  const token = cleanNumericToken(raw)
  if (token === null) return null
  const num = Number.parseFloat(token)
  return Number.isFinite(num) ? num : null
}

export function locateCsvHeaderRow(
  allRows: ReadonlyArray<ReadonlyArray<string>>,
  predicate: (headers: ReadonlyArray<string>) => boolean
): { headerIdx: number; headers: ReadonlyArray<string>; dataRows: ReadonlyArray<ReadonlyArray<string>> } | null {
  const limit = Math.min(allRows.length, 12)
  for (let i = 0; i < limit; i++) {
    const candidate = allRows[i]
    if (predicate(candidate)) {
      return {
        headerIdx: i,
        headers: candidate,
        dataRows: allRows.slice(i + 1)
      }
    }
  }
  return null
}
