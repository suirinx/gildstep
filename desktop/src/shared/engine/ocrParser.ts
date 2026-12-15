// Pure Offline OCR Text -> Candidate Rows & Preview CSV parser.
// Strictly read-only: NEVER writes to the ledger; outputs CSV text for `csv:previewPaste`.

import type {
  AssetClass,
  CurrencyCode,
  LedgerEventType,
  Market,
  OcrCandidateRow,
  OcrWatchlistCandidate,
  PriceUnit
} from '../types/domain'
import { toScaledPrice } from './money'

export interface OcrTextParseOutput {
  candidates: OcrCandidateRow[]
  csvTextForPreview: string
}

const CN_CODE_RE = /\b((?:60|68|00|30|51|15|58|16|11|12)\d{4})\b/
const HK_CODE_RE = /\b(0\d{4})(?:\.HK)?\b/i
const US_TICKER_RE = /\b([A-Z]{1,5}(?:\.[A-Z])?)\b/g

const NON_TICKER_WORDS = new Set([
  'BUY',
  'SELL',
  'DIV',
  'USD',
  'CNY',
  'HKD',
  'EUR',
  'JPY',
  'GBP',
  'SGD',
  'KRW',
  'RMB',
  'ETF',
  'NAV',
  'QTY',
  'AMT',
  'FEE',
  'TAX',
  'AVG',
  'COST',
  'PNL',
  'TOT',
  'SUM',
  'DATE',
  'TIME',
  'TYPE',
  'CODE',
  'NAME',
  'PRICE',
  'SHARES',
  'TOTAL',
  'STOCK',
  'FUND',
  'CASH',
  'HOLD',
  'OPEN',
  'CLOSE'
])

function detectEventType(line: string): LedgerEventType | 'CALIBRATION' {
  const upper = line.toUpperCase()
  if (/卖出|减仓|\bSELL\b|赎回/.test(upper)) return 'SELL'
  if (/买入|建仓|加仓|\bBUY\b|申购/.test(upper)) return 'BUY'
  if (/分红|派息|股息|\bDIVIDEND\b|\bDIV\b/.test(upper)) return 'DIVIDEND'
  if (/利息|\bINTEREST\b/.test(upper)) return 'INTEREST'
  if (/校准|余额|\bCALIBRATION\b/.test(upper)) return 'CALIBRATION'
  return 'OPENING_POSITION'
}

function detectCurrency(line: string, symbol: string | null): CurrencyCode {
  const upper = line.toUpperCase()
  if (/KRW|₩|韩元|韩币|\.(?:KS|KQ)\b/.test(upper)) return 'KRW'
  if (/JPY|JP¥|日元|\.T\b/.test(upper)) return 'JPY'
  if (/HKD|HK\$|港币|港元|\.HK\b/.test(upper)) return 'HKD'
  if (/USD|US\$|\$|美元/.test(upper)) return 'USD'
  if (/CNY|RMB|¥|￥|人民币/.test(upper)) return 'CNY'
  if (symbol) {
    if (/^\d{6}\.(?:KS|KQ)$/.test(symbol)) return 'KRW'
    if (/^\d{4}\.T$/.test(symbol)) return 'JPY'
    if (/^\d{6}$/.test(symbol)) return 'CNY'
    if (/^0\d{4}$/.test(symbol)) return 'HKD'
    if (/^[A-Z]{1,5}(\.[A-Z])?$/.test(symbol)) return 'USD'
  }
  return 'CNY'
}

function extractSymbol(line: string): { symbol: string | null; matchedToken: string | null } {
  const cnMatch = line.match(CN_CODE_RE)
  if (cnMatch) {
    return { symbol: cnMatch[1], matchedToken: cnMatch[0] }
  }

  const hkMatch = line.match(HK_CODE_RE)
  if (hkMatch) {
    return { symbol: hkMatch[1], matchedToken: hkMatch[0] }
  }

  US_TICKER_RE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = US_TICKER_RE.exec(line)) !== null) {
    const candidate = m[1]
    if (candidate.length >= 2 && !NON_TICKER_WORDS.has(candidate)) {
      return { symbol: candidate, matchedToken: m[0] }
    }
  }

  return { symbol: null, matchedToken: null }
}

function extractNumbers(line: string, excludeToken: string | null): string[] {
  let working = line
  if (excludeToken) {
    working = working.replace(excludeToken, ' ')
  }
  // Remove ISO dates like 2026-03-15 or 2026/03/15 so they don't get treated as prices/quantities
  working = working.replace(/\b\d{4}[-/]\d{1,2}[-/]\d{1,2}\b/g, ' ')
  // Remove times like 14:30:00
  working = working.replace(/\b\d{1,2}:\d{2}(?::\d{2})?\b/g, ' ')
  // Remove percentage strings like +12.34% or -5.2%
  working = working.replace(/[+-]?\d+(?:\.\d+)?%/g, ' ')

  const matches = working.match(/\b\d{1,3}(?:,\d{3})+(?:\.\d+)?\b|\b\d+(?:\.\d+)?\b/g) ?? []
  return matches.map((n) => n.replace(/,/g, ''))
}

function extractName(line: string, symbol: string | null): string {
  // Prefer CJK security name if present
  const cjkTokens = line.match(/[\u4e00-\u9fffA-Za-z0-9·-]{2,24}/g) ?? []
  for (const tok of cjkTokens) {
    if (/[\u4e00-\u9fff]/.test(tok)) {
      const cleaned = tok.replace(/(买入|卖出|持仓|分红|市值|成本)$/g, '').trim()
      if (cleaned.length >= 2) return cleaned
    }
  }
  if (symbol) return symbol
  return line.slice(0, 24).trim()
}

function csvEscape(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`
  }
  return value
}

export function parseOcrTextToCandidates(
  rawText: string,
  defaultDateIso?: string
): OcrTextParseOutput {
  const todayIso = defaultDateIso ?? new Date().toISOString().slice(0, 10)
  const lines = rawText
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0)

  const candidates: OcrCandidateRow[] = []

  for (let i = 0; i < lines.length; i += 1) {
    const rawLine = lines[i]
    // Skip pure header lines with no digits and no ticker
    if (/^(名称|代码|证券|标的|持仓|市值|盈亏|Name|Symbol|Ticker|Qty|Price)/i.test(rawLine) && !/\d/.test(rawLine)) {
      continue
    }

    const { symbol, matchedToken } = extractSymbol(rawLine)
    const nums = extractNumbers(rawLine, matchedToken)

    // Skip noise lines that have neither a symbol nor at least 2 numeric values
    if (!symbol && nums.length < 2) continue

    let quantityText: string | null = null
    let priceText: string | null = null
    let amountText: string | null = null

    if (nums.length >= 3) {
      // Heuristic: check if first two multiply close to third (qty * price ≈ amount)
      const n0 = Number.parseFloat(nums[0])
      const n1 = Number.parseFloat(nums[1])
      const n2 = Number.parseFloat(nums[2])
      if (n0 > 0 && n1 > 0 && n2 > 0 && Math.abs(n0 * n1 - n2) / n2 <= 0.05) {
        quantityText = nums[0]
        priceText = nums[1]
        amountText = nums[2]
      } else if (n0 > 0 && n1 > 0 && n2 > 0 && Math.abs(n1 * n2 - n0) / n0 <= 0.05) {
        amountText = nums[0]
        quantityText = nums[1]
        priceText = nums[2]
      } else {
        quantityText = nums[0]
        priceText = nums[1]
        amountText = nums[2]
      }
    } else if (nums.length === 2) {
      quantityText = nums[0]
      priceText = nums[1]
      const q = Number.parseFloat(nums[0])
      const p = Number.parseFloat(nums[1])
      if (Number.isFinite(q) && Number.isFinite(p) && q > 0 && p > 0) {
        amountText = (q * p).toFixed(2)
      }
    } else if (nums.length === 1) {
      amountText = nums[0]
    }

    const eventTypeGuess = detectEventType(rawLine)
    const currencyGuess = detectCurrency(rawLine, symbol)
    const name = extractName(rawLine, symbol)

    const confidence: OcrCandidateRow['confidence'] =
      symbol && nums.length >= 2
        ? 'high'
        : symbol || nums.length >= 2
          ? 'medium'
          : 'low'

    candidates.push({
      rowIndex: candidates.length,
      symbol,
      name,
      quantityText,
      priceText,
      amountText,
      eventTypeGuess,
      currencyGuess,
      confidence,
      rawLine
    })
  }

  const csvLines = ['date,event_type,symbol,quantity,unit_price,gross_amount,currency,note']
  for (const row of candidates) {
    const csvEventType = row.eventTypeGuess === 'CALIBRATION' ? 'OPENING_POSITION' : row.eventTypeGuess
    csvLines.push(
      [
        todayIso,
        csvEventType,
        row.symbol ?? '',
        row.quantityText ?? '',
        row.priceText ?? '',
        row.amountText ?? '',
        row.currencyGuess,
        `OCR:${row.name}`
      ]
        .map(csvEscape)
        .join(',')
    )
  }

  return {
    candidates,
    csvTextForPreview: csvLines.join('\n')
  }
}

// ---------------------------------------------------------------------------
// v1.0.0: Multi-Market Watchlist OCR Batch Ticker Extractor (Strictly Read-Only)
// ---------------------------------------------------------------------------

const MAX_WATCHLIST_OCR_CANDIDATES = 50
const MIN_WATCHLIST_TARGET_PRICE = 0.01
const MAX_WATCHLIST_TARGET_PRICE = 1_000_000

const WATCHLIST_NON_TICKER_WORDS = new Set<string>([
  ...NON_TICKER_WORDS,
  'I',
  'TARGET',
  'WATCH',
  'LIST',
  'PE',
  'PB',
  'ROE',
  'EPS',
  'TTM',
  'YOY',
  'QOQ',
  'HK',
  'CN',
  'US',
  'JP',
  'KR',
  'SH',
  'SZ',
  'BJ',
  'KS',
  'KQ',
  'RSI',
  'MACD',
  'MA',
  'BOLL',
  'ATR',
  'VOL',
  'CAP',
  'HIGH',
  'LOW',
  'MIN',
  'MAX',
  'LIMIT',
  'STOP',
  'LOSS',
  'NOTE',
  'TAG',
  'OCR',
  'CSV',
  'PDF',
  'PNG',
  'JPG',
  'HTTP',
  'HTTPS',
  'PER',
  'SHARE'
])

interface WatchlistTickerMatch {
  symbol: string
  market: Market
  currency: CurrencyCode
  priceUnit: PriceUnit
  assetClass: AssetClass
  confidence: 'high' | 'medium'
  matchedToken: string
  index: number
}

function maskRange(input: string, start: number, length: number): string {
  return `${input.slice(0, start)}${' '.repeat(length)}${input.slice(start + length)}`
}

/**
 * Strips genuine leading list bullets or index numbering (e.g. "1. ", "2) ", "3、", "- ", "• ")
 * from the ORIGINAL segment while preserving character indices via space-masking.
 * Requires non-digit + whitespace after "." so decimal prices like "3.85" are never stripped.
 */
function stripLeadingListPrefixPreservingLength(segment: string): string {
  const m = /^\s*(?:\d{1,2}\.(?!\d)\s+|\d{1,2}\s*[)）、]\s*|[-•*]\s+)/.exec(segment)
  if (!m) return segment
  return maskRange(segment, 0, m[0].length)
}

function extractWatchlistTickersFromSegment(segment: string): WatchlistTickerMatch[] {
  let working = segment
  const matches: WatchlistTickerMatch[] = []

  const collectMatches = (
    regex: RegExp,
    build: (m: RegExpExecArray) => Omit<WatchlistTickerMatch, 'matchedToken' | 'index'> | null
  ): void => {
    regex.lastIndex = 0
    const found: Array<{ start: number; length: number; item: WatchlistTickerMatch }> = []
    let m: RegExpExecArray | null
    while ((m = regex.exec(working)) !== null) {
      const built = build(m)
      if (!built) continue
      found.push({
        start: m.index,
        length: m[0].length,
        item: {
          ...built,
          matchedToken: m[0],
          index: m.index
        }
      })
    }
    for (const f of found) {
      matches.push(f.item)
      working = maskRange(working, f.start, f.length)
    }
  }

  // 1. KR: explicit KR:005930 / KR.005930 or 6-digit + .KS/.KQ (must run before CN_A so KR:005930 is never misclassified as CN_A)
  collectMatches(
    /(?<![A-Za-z0-9.])(?:KR[.:](\d{6})(?:\.(KS|KQ))?|(\d{6})\.(KS|KQ))(?![A-Za-z0-9])/gi,
    (m) => {
      const code = m[1] ?? m[3]
      const suffix = (m[2] ?? m[4] ?? 'KS').toUpperCase()
      return {
        symbol: `${code}.${suffix}`,
        market: 'KR',
        currency: 'KRW',
        priceUnit: 'share',
        assetClass: 'equity_global',
        confidence: 'high'
      }
    }
  )

  // 2. JP: explicit JP:7203 / JP.7203 or 4-digit + .T
  collectMatches(
    /(?<![A-Za-z0-9.])(?:JP[.:](\d{4})(?:\.T)?|(\d{4})\.T)(?![A-Za-z0-9])/gi,
    (m) => {
      const code = m[1] ?? m[2]
      return {
        symbol: `${code}.T`,
        market: 'JP',
        currency: 'JPY',
        priceUnit: 'share',
        assetClass: 'equity_global',
        confidence: 'high'
      }
    }
  )

  // 3. HK with explicit HK: / HK. prefix or .HK suffix (supports 3-5 digits like HK:700, HK:0700, 00700.HK)
  collectMatches(
    /(?<![A-Za-z0-9.])(?:HK[.:](\d{3,5})|(0?\d{4})\.HK)(?![A-Za-z0-9])/gi,
    (m) => {
      const digits = (m[1] ?? m[2] ?? '').padStart(5, '0')
      if (!/^0\d{4}$/.test(digits) || Number(digits) <= 0) return null
      return {
        symbol: digits,
        market: 'HK',
        currency: 'HKD',
        priceUnit: 'share',
        assetClass: 'equity_hk',
        confidence: 'high'
      }
    }
  )

  // 4. Explicit US market-coded tickers (US:MA, US:AAPL, US.MA, MA.US) — accepted BEFORE stopword filtering
  collectMatches(
    /(?<![A-Za-z0-9.])(?:(?:US|us):([A-Za-z]{1,5}(?:\.[ABab])?)|US\.([A-Z]{1,5}(?:\.[AB])?)|([A-Z]{1,5}(?:\.[AB])?)\.US)(?![A-Za-z0-9])/g,
    (m) => {
      const sym = (m[1] ?? m[2] ?? m[3] ?? '').toUpperCase()
      if (!sym) return null
      return {
        symbol: sym,
        market: 'US',
        currency: 'USD',
        priceUnit: 'share',
        assetClass: 'equity_us',
        confidence: 'high'
      }
    }
  )

  // 5. CN_ETF: 6-digit starting with 51/15/56/58/16 (supports CN:/SH:/SZ: prefixes and .SH/.SZ/.SS/.CN suffixes)
  collectMatches(
    /(?<![A-Za-z0-9.])(?:(?:CN|SH|SZ)[.:]?)?((?:51|15|56|58|16)\d{4})(?:\.(?:SH|SZ|SS|CN))?(?![A-Za-z0-9])/gi,
    (m) => ({
      symbol: m[1],
      market: 'CN_ETF',
      currency: 'CNY',
      priceUnit: 'share',
      assetClass: 'etf',
      confidence: 'high'
    })
  )

  // 6. CN_A: 6-digit starting with 60/68/00/30 (supports CN:/SH:/SZ:/BJ: prefixes and .SH/.SZ/.SS/.BJ/.CN suffixes)
  collectMatches(
    /(?<![A-Za-z0-9.])(?:(?:CN|SH|SZ|BJ)[.:]?)?((?:60|68|00|30)\d{4})(?:\.(?:SH|SZ|SS|BJ|CN))?(?![A-Za-z0-9])/gi,
    (m) => ({
      symbol: m[1],
      market: 'CN_A',
      currency: 'CNY',
      priceUnit: 'share',
      assetClass: 'equity_cn',
      confidence: 'high'
    })
  )

  // 7. HK bare 5-digit starting with 0 (0xxxx)
  collectMatches(/(?<![A-Za-z0-9.])(0\d{4})(?![A-Za-z0-9])/g, (m) => ({
    symbol: m[1],
    market: 'HK',
    currency: 'HKD',
    priceUnit: 'share',
    assetClass: 'equity_hk',
    confidence: 'high'
  }))

  // 8. Bare US alpha tickers (1-5 uppercase letters, optional .A/.B) when no explicit market ticker matched this segment
  if (matches.length === 0) {
    collectMatches(/(?<![A-Za-z0-9.])([A-Z]{1,5}(?:\.[AB])?)(?![A-Za-z0-9])/g, (m) => {
      const sym = m[1]
      if (WATCHLIST_NON_TICKER_WORDS.has(sym)) return null
      return {
        symbol: sym,
        market: 'US',
        currency: 'USD',
        priceUnit: 'share',
        assetClass: 'equity_us',
        confidence: 'medium'
      }
    })
  }

  matches.sort((a, b) => a.index - b.index)
  return matches
}

function parsePlausibleWatchlistPrice(rawNum: string): number | null {
  const cleaned = rawNum.replace(/,/g, '').trim()
  if (!/^\d+(?:\.\d+)?$/.test(cleaned)) return null
  const num = Number.parseFloat(cleaned)
  if (!Number.isFinite(num) || num < MIN_WATCHLIST_TARGET_PRICE || num > MAX_WATCHLIST_TARGET_PRICE) {
    return null
  }
  try {
    const scaled = toScaledPrice(cleaned)
    return scaled > 0 ? scaled : null
  } catch {
    return null
  }
}

const CJK_ACCOUNT_ID_RE =
  /(?:账户|账号|资金账号|卡号|尾号|余额|可用余额|总资产|资产|现金|客户号|股东号|编号|单号|流水号|身份证|手机号|电话)\s*[:：#\-]?\s*\d[\d,.*-]*/g
const EN_ACCOUNT_ID_RE =
  /\b(?:account|acct|balance|bal|card|id|no\.?|ref|order|uid|phone)\s*[:：#\-]?\s*\d[\d,.*-]*/gi
const DISALLOWED_WATCHLIST_NAME_RE =
  /^(?:账户|账号|资金账号|卡号|尾号|余额|可用余额|总资产|资产|现金|客户号|股东号|编号|单号|流水号|身份证|手机号|电话|目标价|目标|买入价|买入|买价|买|卖出|持仓|自选|观察|关注|account|acct|balance|bal|card|id|uid|user|cash|total|price|target|buy|sell)$/i

function extractWatchlistTargetBuyPriceScaled(
  segment: string,
  matchIndex: number,
  matchedTokenLength: number
): number | null {
  // P1-27: Strip genuine leading list numbering/bullets on the ORIGINAL segment BEFORE masking ticker
  // so "510300 3.85" never turns into "       3.85" where "3." gets eaten as a list bullet!
  let working = stripLeadingListPrefixPreservingLength(segment)
  working = maskRange(working, matchIndex, matchedTokenLength)
  // Remove account/balance/ID numeric fields so they are never treated as prices
  working = working.replace(CJK_ACCOUNT_ID_RE, ' ')
  working = working.replace(EN_ACCOUNT_ID_RE, ' ')
  // Remove ISO dates (2026-12-13, 2026/12/13) and compact 8-digit dates (20261213)
  working = working.replace(/\b\d{4}[-/]\d{1,2}[-/]\d{1,2}\b/g, ' ')
  working = working.replace(/\b(?:19|20)\d{6}\b/g, ' ')
  // Remove timestamps like 14:30 or 14:30:00
  working = working.replace(/\b\d{1,2}:\d{2}(?::\d{2})?\b/g, ' ')
  // Remove percentages like +12.34% or -5.2%
  working = working.replace(/[+-]?\d+(?:\.\d+)?%/g, ' ')

  // Priority 1: Explicit target buy cues (目标 / target / @ / <= / ≤ / 买)
  const labeledRe =
    /(?:目标买?价?|target(?:\s*(?:buy|price))?|买入价?|买价?|买|@|<=|≤)\s*[:：=]?\s*(?:HK\$|JP¥|US\$|¥|￥|\$|₩|CNY|USD|HKD|JPY|KRW)?\s*(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)/i
  const labeledMatch = labeledRe.exec(working)
  if (labeledMatch) {
    const scaled = parsePlausibleWatchlistPrice(labeledMatch[1])
    if (scaled !== null) return scaled
  }

  // Priority 2: Single unambiguous standalone price token (not embedded inside CJK/ASCII identifiers like "沪深300ETF")
  // When multiple unlabeled numbers appear (e.g. "AAPL 100 185.25"), never blindly pick the first integer!
  const standaloneRe =
    /(?:^|[\s(:：=@≤<]|(HK\$|JP¥|US\$|¥|￥|\$|₩))(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)(?=$|[\s元块)）,;；])/g
  const standaloneTokens: Array<{ hasCurrencyCue: boolean; scaled: number | null }> = []
  let m: RegExpExecArray | null
  while ((m = standaloneRe.exec(working)) !== null) {
    const trailingChar = working[m.index + m[0].length] ?? ''
    const hasCurrencyCue = Boolean(m[1]) || trailingChar === '元' || trailingChar === '块'
    standaloneTokens.push({
      hasCurrencyCue,
      scaled: parsePlausibleWatchlistPrice(m[2])
    })
  }

  if (standaloneTokens.length === 1) {
    return standaloneTokens[0].scaled
  }

  if (standaloneTokens.length >= 2) {
    const currencyTagged = standaloneTokens.filter((t) => t.hasCurrencyCue && t.scaled !== null)
    if (currencyTagged.length === 1) {
      return currencyTagged[0].scaled
    }
    return null
  }

  return null
}

function extractWatchlistName(
  segment: string,
  symbol: string,
  matchIndex: number,
  matchedTokenLength: number
): string {
  const withoutPrefix = stripLeadingListPrefixPreservingLength(segment)
  const withoutTicker = maskRange(withoutPrefix, matchIndex, matchedTokenLength)
  // P1-27: Sanitize numeric account/balance identifiers and 6+ digit numeric strings
  const sanitized = withoutTicker
    .replace(CJK_ACCOUNT_ID_RE, ' ')
    .replace(EN_ACCOUNT_ID_RE, ' ')
    .replace(/\d{6,}/g, ' ')
    .trim()

  const cjkTokens = sanitized.match(/[\u4e00-\u9fffA-Za-z0-9·-]{2,24}/g) ?? []
  for (const tok of cjkTokens) {
    if (/[\u4e00-\u9fff]/.test(tok)) {
      if (/\d{6,}/.test(tok)) continue
      const cleaned = tok
        .replace(
          /(目标价|目标|买入价|买入|买价|买|卖出|持仓|分红|市值|成本|自选|观察|关注|账户|账号|余额|资产)$/g,
          ''
        )
        .replace(/^(目标价|目标|买入价|买入|买价|买|账户|账号|余额)/g, '')
        .trim()
      if (
        cleaned.length >= 2 &&
        !/\d{6,}/.test(cleaned) &&
        !DISALLOWED_WATCHLIST_NAME_RE.test(cleaned)
      ) {
        return cleaned
      }
    }
  }

  // Try mixed-case / multi-character non-CJK company name if present (e.g. "Toyota Motor")
  const stripped = sanitized
    .replace(/(?:target(?:\s*(?:buy|price))?|buy|sell|price|@|<=|≤)\s*[:：=]?\s*[\d.,$¥￥₩]*/gi, ' ')
    .replace(/\b(?:USD|CNY|HKD|JPY|KRW|EUR|GBP|SGD|RMB)\b/gi, ' ')
    .replace(/[+-]?\d[\d,./:-]*%?/g, ' ')
    .replace(/[^A-Za-z\s.&'-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

  if (
    stripped.length >= 2 &&
    stripped.length <= 32 &&
    !DISALLOWED_WATCHLIST_NAME_RE.test(stripped) &&
    !WATCHLIST_NON_TICKER_WORDS.has(stripped.toUpperCase())
  ) {
    return stripped
  }

  return symbol
}

/**
 * Pure read-only multi-market watchlist batch ticker extractor for pasted broker / OCR text.
 * Supports CN_A, CN_ETF, HK, US, JP (.T), and KR (.KS/.KQ), optional target buy price
 * extraction (`PRICE_SCALE = 1e6` via `toScaledPrice`), deduplication by `${market}:${symbol}`,
 * and a hard cap of 50 candidates.
 */
export function parseOcrWatchlistCandidates(rawText: string): OcrWatchlistCandidate[] {
  if (!rawText || typeof rawText !== 'string') return []

  const lines = rawText
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)

  const results: OcrWatchlistCandidate[] = []
  const seenKeys = new Set<string>()

  for (const rawLine of lines) {
    if (results.length >= MAX_WATCHLIST_OCR_CANDIDATES) break

    // Skip pure header lines with no digits and no uppercase ticker tokens
    if (
      /^(名称|代码|证券|标的|持仓|市值|盈亏|自选|观察|Name|Symbol|Ticker|Qty|Price|Watchlist)/i.test(
        rawLine
      ) &&
      !/\d/.test(rawLine) &&
      !/\b[A-Z]{2,5}\b/.test(rawLine)
    ) {
      continue
    }

    // Split comma/semicolon/pipe separated multi-ticker lines while preserving thousands commas like 1,450.50
    const segments = rawLine
      .split(/(?<=[^0-9]),|,(?!\d{3}(?!\d))|[，;；|]/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0)

    for (const segment of segments) {
      if (results.length >= MAX_WATCHLIST_OCR_CANDIDATES) break

      const tickers = extractWatchlistTickersFromSegment(segment)
      if (tickers.length === 0) continue

      const singleTicker = tickers.length === 1
      for (const match of tickers) {
        if (results.length >= MAX_WATCHLIST_OCR_CANDIDATES) break

        const dedupeKey = `${match.market}:${match.symbol}`
        if (seenKeys.has(dedupeKey)) continue
        seenKeys.add(dedupeKey)

        const name = singleTicker
          ? extractWatchlistName(segment, match.symbol, match.index, match.matchedToken.length)
          : match.symbol
        const targetBuyPriceScaled = singleTicker
          ? extractWatchlistTargetBuyPriceScaled(segment, match.index, match.matchedToken.length)
          : null

        results.push({
          symbol: match.symbol,
          market: match.market,
          name,
          currency: match.currency,
          priceUnit: match.priceUnit,
          assetClass: match.assetClass,
          targetBuyPriceScaled,
          confidence: match.confidence,
          sourceLine: rawLine
        })
      }
    }
  }

  return results
}
