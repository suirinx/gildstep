// Single Source of Truth for Authentic Official US Stock & US ETF English Naming (Rule #2).
// Guarantees US stocks/ETFs ALWAYS render & persist authentic official English names
// (e.g. "NVIDIA Corp.", "Apple Inc.", "Invesco QQQ Trust") while Chinese/pinyin aliases
// remain strictly search-only, and protects US entity names during real-time translation.
// Zero Electron, DOM, SQLite, or Node-FS dependencies.

import type { AppLocale } from '../i18n/types'
import type { Market } from '../types/domain'

const HAN_CHAR_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/

export const CANONICAL_US_STOCK_NAMES: Readonly<Record<string, string>> = {
  // Megacap US Equities & ADRs
  AAPL: 'Apple Inc.',
  NVDA: 'NVIDIA Corp.',
  MSFT: 'Microsoft Corp.',
  AMZN: 'Amazon.com Inc.',
  GOOGL: 'Alphabet Inc.',
  GOOG: 'Alphabet Inc.',
  META: 'Meta Platforms',
  TSLA: 'Tesla Inc.',
  AVGO: 'Broadcom Inc.',
  AMD: 'Advanced Micro Devices',
  INTC: 'Intel Corp.',
  ORCL: 'Oracle Corp.',
  NFLX: 'Netflix Inc.',
  'BRK.B': 'Berkshire Hathaway B',
  'BRK.A': 'Berkshire Hathaway A',
  LLY: 'Eli Lilly',
  JPM: 'JPMorgan Chase',
  COST: 'Costco Wholesale',
  TSM: 'Taiwan Semiconductor (TSM)',
  UBER: 'Uber Technologies',
  MCD: "McDonald's Corp.",
  PLTR: 'Palantir Technologies',
  CRM: 'Salesforce Inc.',
  ADBE: 'Adobe Inc.',
  QCOM: 'Qualcomm Inc.',
  TXN: 'Texas Instruments',
  MU: 'Micron Technology',
  V: 'Visa Inc.',
  MA: 'Mastercard Inc.',
  UNH: 'UnitedHealth Group',
  JNJ: 'Johnson & Johnson',
  WMT: 'Walmart Inc.',
  PG: 'Procter & Gamble',
  KO: 'Coca-Cola Co.',
  PEP: 'PepsiCo Inc.',
  HD: 'Home Depot Inc.',
  DIS: 'Walt Disney Co.',
  CSCO: 'Cisco Systems',
  IBM: 'IBM Corp.',
  ARM: 'Arm Holdings',
  ASML: 'ASML Holding',
  PANW: 'Palo Alto Networks',
  CRWD: 'CrowdStrike Holdings',
  SNOW: 'Snowflake Inc.',
  NOW: 'ServiceNow Inc.',
  BABA: 'Alibaba Group (ADR)',
  PDD: 'PDD Holdings',
  JD: 'JD.com Inc.',
  BIDU: 'Baidu Inc.',
  NIO: 'NIO Inc.',

  // US Index, Sector, Commodity, Bond & Spot ETFs
  QQQ: 'Invesco QQQ Trust',
  QQQM: 'Invesco NASDAQ 100 ETF',
  SPY: 'SPDR S&P 500 ETF',
  VOO: 'Vanguard S&P 500 ETF',
  IVV: 'iShares Core S&P 500 ETF',
  VTI: 'Vanguard Total Stock Market ETF',
  VT: 'Vanguard Total World Stock ETF',
  SCHD: 'Schwab US Dividend Equity ETF',
  SMH: 'VanEck Semiconductor ETF',
  SOXX: 'iShares Semiconductor ETF',
  SOXL: 'Direxion Daily Semiconductor Bull 3X',
  TQQQ: 'ProShares UltraPro QQQ',
  GLD: 'SPDR Gold Shares',
  IAU: 'iShares Gold Trust',
  SLV: 'iShares Silver Trust',
  TLT: 'iShares 20+ Year Treasury ETF',
  BND: 'Vanguard Total Bond Market ETF',
  SGOV: 'iShares 0-3 Month Treasury Bond ETF',
  IBIT: 'iShares Bitcoin Trust ETF',
  FBTC: 'Fidelity Wise Origin Bitcoin Fund',
  ARKK: 'ARK Innovation ETF',
  XLK: 'Technology Select Sector SPDR',
  XLF: 'Financial Select Sector SPDR',
  XLV: 'Health Care Select Sector SPDR',
  XLE: 'Energy Select Sector SPDR'
}

function normalizeUsSymbolKey(symbol: string): string {
  const cleaned = symbol
    .trim()
    .toUpperCase()
    .replace(/\.US$/i, '')
    .replace(/^US[.:]/i, '')
  if (cleaned === 'BRK-B') return 'BRK.B'
  if (cleaned === 'BRK-A') return 'BRK.A'
  return cleaned
}

export function containsHanCharacters(text: string | null | undefined): boolean {
  if (!text) return false
  return HAN_CHAR_RE.test(text)
}

export function lookupCanonicalUsStockName(symbol: string): string | null {
  const key = normalizeUsSymbolKey(symbol)
  return CANONICAL_US_STOCK_NAMES[key] ?? null
}

export interface ResolveCanonicalDisplayNameInput {
  symbol: string
  market?: Market | string | null
  nameZh?: string | null
  nameEn?: string | null
  rawName?: string | null
  locale?: AppLocale
}

/**
 * Resolves the canonical user-facing display name under Scheme A + Rule #2:
 * - For `market === 'US'`: ALWAYS returns the authentic official English name
 *   (canonical map -> non-Han `nameEn` -> non-Han `rawName` -> symbol). NEVER returns Chinese.
 * - For non-US markets in `en` locale: prefers non-Han `nameEn` -> non-Han `rawName` -> symbol.
 * - For non-US markets in `zh-CN` locale: prefers `nameZh` -> `rawName` -> `nameEn` -> symbol.
 */
export function resolveCanonicalDisplayName(input: ResolveCanonicalDisplayNameInput): string {
  const symbol = input.symbol.trim()
  const normUsSym = normalizeUsSymbolKey(symbol)
  const market = (input.market ?? '').toString().trim().toUpperCase()
  const locale: AppLocale = input.locale ?? 'zh-CN'
  const cleanEn = input.nameEn?.trim() || ''
  const cleanZh = input.nameZh?.trim() || ''
  const cleanRaw = input.rawName?.trim() || ''

  if (market === 'US') {
    const canonical = CANONICAL_US_STOCK_NAMES[normUsSym]
    if (canonical) return canonical
    if (cleanEn && !containsHanCharacters(cleanEn)) return cleanEn
    if (cleanRaw && !containsHanCharacters(cleanRaw)) return cleanRaw
    return normUsSym || symbol
  }

  if (locale === 'en') {
    if (cleanEn && !containsHanCharacters(cleanEn)) return cleanEn
    if (cleanRaw && !containsHanCharacters(cleanRaw)) return cleanRaw
    return symbol
  }

  // zh-CN non-US
  if (cleanZh) return cleanZh
  if (cleanRaw) return cleanRaw
  if (cleanEn) return cleanEn
  return symbol
}

// ---------------------------------------------------------------------------
// US Company & Ticker Anchor Protection for Bidirectional Real-Time Translation
// ---------------------------------------------------------------------------

export type ProtectedTokenMap = Record<string, string>

const PROTECTED_US_PHRASES: readonly string[] = (() => {
  const phrases = new Set<string>(Object.values(CANONICAL_US_STOCK_NAMES))
  // Add well-known short corporate forms that frequently appear in news headlines
  const shortForms = [
    'NVIDIA',
    'Apple',
    'Microsoft',
    'Amazon.com',
    'Amazon',
    'Alphabet',
    'Google',
    'Meta Platforms',
    'Tesla',
    'Broadcom',
    'Advanced Micro Devices',
    'Intel',
    'Oracle',
    'Netflix',
    'Berkshire Hathaway',
    'Eli Lilly',
    'JPMorgan Chase',
    'JPMorgan',
    'Costco Wholesale',
    'Costco',
    'Taiwan Semiconductor',
    'TSMC',
    'Uber Technologies',
    "McDonald's",
    'Palantir Technologies',
    'Palantir',
    'Salesforce',
    'Adobe',
    'Qualcomm',
    'Texas Instruments',
    'Micron Technology',
    'Micron',
    'Invesco QQQ',
    'SPDR S&P 500',
    'Vanguard S&P 500',
    'iShares Core S&P 500',
    'SPDR Gold',
    'iShares Bitcoin Trust',
    'CrowdStrike',
    'Palo Alto Networks',
    'ServiceNow',
    'Snowflake',
    'ASML'
  ]
  for (const s of shortForms) phrases.add(s)
  // Sort longest-first so "NVIDIA Corp." is always protected before "NVIDIA"
  return Array.from(phrases).sort((a, b) => b.length - a.length)
})()

// Multi-letter uppercase US tickers (exclude ambiguous single-letter English words like "V" or "A")
const PROTECTED_US_TICKERS: readonly string[] = Object.keys(CANONICAL_US_STOCK_NAMES)
  .filter((sym) => sym.length >= 2)
  .sort((a, b) => b.length - a.length)

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

const PHRASE_REGEX = new RegExp(
  `(?<![A-Za-z0-9_])(?:${PROTECTED_US_PHRASES.map(escapeRegExp).join('|')})(?![A-Za-z0-9_])`,
  'g'
)

const TICKER_REGEX = new RegExp(
  `(?<![A-Za-z0-9_])(?:${PROTECTED_US_TICKERS.map(escapeRegExp).join('|')})(?![A-Za-z0-9_])`,
  'g'
)

/**
 * Replaces authentic US company names and uppercase US tickers with immutable tokens
 * (`__GSUS0__`, `__GSUS1__`, ...) before machine translation so they are never corrupted or
 * translated into Chinese/alternate spellings.
 */
export function protectUsStockNamesForTranslation(text: string): {
  protectedText: string
  tokens: ProtectedTokenMap
} {
  if (!text) return { protectedText: text, tokens: {} }
  const tokens: ProtectedTokenMap = {}
  let idx = 0

  const stash = (match: string): string => {
    const token = `__GSUS${idx}__`
    idx += 1
    tokens[token] = match
    return token
  }

  // Pass 1: Protect official & short US company/ETF names (longest first)
  let result = text.replace(PHRASE_REGEX, (match) => stash(match))
  // Pass 2: Protect uppercase US tickers (exact case so ordinary lowercase words like "cost" or "now" stay untouched)
  result = result.replace(TICKER_REGEX, (match) => stash(match))

  return { protectedText: result, tokens }
}

/**
 * Restores protected US company names and tickers verbatim after machine translation,
 * tolerating minor whitespace or casing changes that translation APIs occasionally inject around tokens.
 */
export function restoreProtectedUsStockNames(
  translated: string,
  tokens: ProtectedTokenMap
): string {
  if (!translated || Object.keys(tokens).length === 0) return translated
  // Normalize any spaced/lowercased token variant like "__ gsus 0 __", "__ gsus0 __", or "__gsus0__"
  return translated.replace(/__\s*GSUS\s*(\d+)\s*__/gi, (fullMatch, numStr: string) => {
    const key = `__GSUS${numStr}__`
    return tokens[key] ?? fullMatch
  })
}
