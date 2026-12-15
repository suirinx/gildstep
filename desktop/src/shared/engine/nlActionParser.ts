// Pure deterministic Bilingual (Chinese & English) Natural Language Bookkeeping
// & Financial Action Draft Parser for Gildstep v1.9.0.
// Zero network, zero Electron, zero DOM, zero SQLite/FS dependencies.

import type {
  AccountRecord,
  AssetClass,
  CurrencyCode,
  Market,
  NlActionDraftKind,
  ParseNlActionsResult,
  ParsedNlActionDraft,
  PriceUnit
} from '../types/domain'
import { BUILTIN_INSTRUMENT_CATALOG, resolveInstrumentQueryPure } from './nameToCodeResolver'
import { normalizeInstrumentIdentity } from './instrumentIdentity'

export interface NlParserAccountHint {
  id: string
  name: string
  institution?: string | null
  accountType?: AccountRecord['accountType']
  defaultCurrency?: CurrencyCode
}

export interface NlParserAssetHint {
  id: string
  accountId: string
  symbol: string
  name: string
  market: Market
  assetClass: AssetClass
  currency: CurrencyCode
  priceUnit: PriceUnit
}

export interface ParseNlActionsOptions {
  referenceDate?: string // YYYY-MM-DD
  defaultCurrency?: CurrencyCode
  accounts?: readonly NlParserAccountHint[]
  assets?: readonly NlParserAssetHint[]
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/

const ACCOUNT_ALIAS_GROUPS: readonly (readonly string[])[] = [
  ['招行', '招商银行', '招商', 'cmb', 'china merchants bank'],
  ['工行', '工商银行', 'icbc'],
  ['建行', '建设银行', 'ccb'],
  ['农行', '农业银行', 'abc'],
  ['中行', '中国银行', 'boc'],
  ['交行', '交通银行', 'bocom'],
  ['平安银行', '平安卡', 'pingan bank'],
  ['浦发', '浦发银行', 'spdb'],
  ['兴业', '兴业银行', 'cib'],
  ['富途', '富途牛牛', 'futu', 'moomoo'],
  ['老虎', '老虎证券', 'tiger', 'tiger brokers'],
  ['长桥', '长桥证券', 'longbridge'],
  ['嘉信', '嘉信理财', 'schwab', 'charles schwab'],
  ['盈透', '盈透证券', 'ibkr', 'interactive brokers'],
  ['第一证券', 'firstrade'],
  ['华泰', '华泰证券', '涨乐财富通', 'huatai'],
  ['中信', '中信证券', 'citic'],
  ['东方财富', '东财', '天天基金', 'eastmoney'],
  ['同花顺', 'ths'],
  ['雪球', '蛋卷', 'xueqiu'],
  ['支付宝', '蚂蚁财富', '余额宝', 'alipay'],
  ['微信', '理财通', '零钱通', 'wechat'],
  ['okx', '欧易', 'okex'],
  ['binance', '币安'],
  ['coinbase']
]

const CURRENCY_PATTERNS: ReadonlyArray<{ re: RegExp; code: CurrencyCode }> = [
  { re: /(?:\bHKD\b|HK\$|港币|港元)/i, code: 'HKD' },
  { re: /(?:\bUSD\b|US\$|\$|美元|美金|美刀)/i, code: 'USD' },
  { re: /(?:\bEUR\b|€|欧元)/i, code: 'EUR' },
  { re: /(?:\bJPY\b|JP¥|日元)/i, code: 'JPY' },
  { re: /(?:\bGBP\b|£|英镑)/i, code: 'GBP' },
  { re: /(?:\bSGD\b|S\$|新币|新加坡元)/i, code: 'SGD' },
  { re: /(?:\bKRW\b|₩|韩元)/i, code: 'KRW' },
  { re: /(?:\bCNY\b|\bRMB\b|¥|￥|人民币|元|块)/i, code: 'CNY' }
]

const ENGLISH_STOP_UPPER = new Set([
  'BUY',
  'BOUGHT',
  'SELL',
  'SOLD',
  'AT',
  'FOR',
  'IN',
  'ON',
  'TO',
  'OF',
  'BY',
  'IF',
  'OR',
  'AS',
  'ME',
  'MY',
  'THE',
  'AND',
  'INTO',
  'FROM',
  'WITH',
  'FEE',
  'TAX',
  'USD',
  'CNY',
  'RMB',
  'HKD',
  'EUR',
  'JPY',
  'GBP',
  'SGD',
  'KRW',
  'SIP',
  'DCA',
  'ALERT',
  'WARN',
  'NOTIFY',
  'ABOVE',
  'BELOW',
  'OVER',
  'UNDER',
  'PRICE',
  'COST',
  'SHARES',
  'SHARE',
  'GOAL',
  'FIRE',
  'HOLD',
  'HOLDING',
  'TODAY',
  'YESTERDAY',
  'DEPOSIT',
  'WITHDRAW',
  'TRANSFER',
  'MONTHLY',
  'WEEKLY',
  'BIWEEKLY',
  'EVERY',
  'MONTH',
  'WEEK',
  'NEW',
  'SET',
  'ADD',
  'CREATE',
  'OPENING',
  'BALANCE',
  'POSITION',
  'GOES',
  'DROPS',
  'FALLS',
  'RISES',
  'BREAKS',
  'CASH'
])

function addDaysIso(isoDate: string, deltaDays: number): string {
  const [y, m, d] = isoDate.split('-').map(Number)
  const dt = new Date(Date.UTC(y, (m || 1) - 1, d || 1))
  dt.setUTCDate(dt.getUTCDate() + deltaDays)
  const yy = dt.getUTCFullYear()
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0')
  const dd = String(dt.getUTCDate()).padStart(2, '0')
  return `${yy}-${mm}-${dd}`
}

function isValidIsoCalendarDate(raw: string): boolean {
  if (!ISO_DATE_RE.test(raw)) return false
  const [y, m, d] = raw.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d))
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d
}

function roundTo(val: number, decimals = 6): number {
  const factor = Math.pow(10, decimals)
  return Math.round(val * factor) / factor
}

function parseScaledNumber(rawNum: string, unitRaw?: string | null): number | null {
  const cleaned = rawNum.replace(/,/g, '').trim()
  const base = Number(cleaned)
  if (!Number.isFinite(base) || base <= 0) return null
  const unit = (unitRaw ?? '').trim().toLowerCase()
  let mult = 1
  if (unit === '亿') mult = 100_000_000
  else if (unit === '万' || unit === 'w') mult = 10_000
  else if (unit === '千' || unit === 'k') mult = 1_000
  else if (unit === '百') mult = 100
  else if (unit === 'm' || unit === 'million') mult = 1_000_000
  return roundTo(base * mult, 6)
}

function splitClauses(rawText: string): string[] {
  const normalized = rawText.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  const out: string[] = []
  for (const line of normalized.split('\n')) {
    const subParts = line.split(/[；;。]+/)
    for (const part of subParts) {
      const cleaned = part
        .trim()
        .replace(/^(?:\d+[.)、]\s*|[-*•·]\s+)/, '')
        .trim()
      if (cleaned.length > 0) {
        out.push(cleaned)
      }
    }
  }
  return out
}

function extractDate(
  text: string,
  referenceDate: string
): { eventDate: string; cleanedText: string; isFuture: boolean } {
  let eventDate = referenceDate
  let cleaned = text

  // 1. Explicit YYYY-MM-DD or YYYY/MM/DD
  const isoMatch = /\b(20\d{2})[-/](\d{1,2})[-/](\d{1,2})\b/.exec(cleaned)
  if (isoMatch) {
    const cand = `${isoMatch[1]}-${isoMatch[2].padStart(2, '0')}-${isoMatch[3].padStart(2, '0')}`
    if (isValidIsoCalendarDate(cand)) {
      eventDate = cand
      cleaned = cleaned.replace(isoMatch[0], ' ')
      return { eventDate, cleanedText: cleaned, isFuture: eventDate > referenceDate }
    }
  }

  // 2. Chinese YYYY年M月D日
  const cnFullDate = /(20\d{2})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]?/.exec(cleaned)
  if (cnFullDate) {
    const cand = `${cnFullDate[1]}-${cnFullDate[2].padStart(2, '0')}-${cnFullDate[3].padStart(2, '0')}`
    if (isValidIsoCalendarDate(cand)) {
      eventDate = cand
      cleaned = cleaned.replace(cnFullDate[0], ' ')
      return { eventDate, cleanedText: cleaned, isFuture: eventDate > referenceDate }
    }
  }

  // 3. Chinese M月D日 (without year) — skip if preceded by 每 (e.g. 每月15号)
  const cnShortDate = /(?<!每)(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]/.exec(cleaned)
  if (cnShortDate) {
    const year = referenceDate.slice(0, 4)
    const cand = `${year}-${cnShortDate[1].padStart(2, '0')}-${cnShortDate[2].padStart(2, '0')}`
    if (isValidIsoCalendarDate(cand)) {
      eventDate = cand
      cleaned = cleaned.replace(cnShortDate[0], ' ')
      return { eventDate, cleanedText: cleaned, isFuture: eventDate > referenceDate }
    }
  }

  // 4. Relative Chinese/English expressions
  const daysAgoCn = /(\d{1,3})\s*天前/.exec(cleaned)
  if (daysAgoCn) {
    const days = Number(daysAgoCn[1])
    if (Number.isInteger(days) && days >= 0 && days <= 3650) {
      eventDate = addDaysIso(referenceDate, -days)
      cleaned = cleaned.replace(daysAgoCn[0], ' ')
      return { eventDate, cleanedText: cleaned, isFuture: false }
    }
  }
  const daysAgoEn = /\b(\d{1,3})\s*days?\s+ago\b/i.exec(cleaned)
  if (daysAgoEn) {
    const days = Number(daysAgoEn[1])
    if (Number.isInteger(days) && days >= 0 && days <= 3650) {
      eventDate = addDaysIso(referenceDate, -days)
      cleaned = cleaned.replace(daysAgoEn[0], ' ')
      return { eventDate, cleanedText: cleaned, isFuture: false }
    }
  }
  if (/前天|day\s+before\s+yesterday/i.test(cleaned)) {
    eventDate = addDaysIso(referenceDate, -2)
    cleaned = cleaned.replace(/前天|day\s+before\s+yesterday/gi, ' ')
  } else if (/昨天|昨日|\byesterday\b/i.test(cleaned)) {
    eventDate = addDaysIso(referenceDate, -1)
    cleaned = cleaned.replace(/昨天|昨日|\byesterday\b/gi, ' ')
  } else if (/今天|今日|\btoday\b/i.test(cleaned)) {
    eventDate = referenceDate
    cleaned = cleaned.replace(/今天|今日|\btoday\b/gi, ' ')
  } else if (/上周|\blast\s+week\b/i.test(cleaned)) {
    eventDate = addDaysIso(referenceDate, -7)
    cleaned = cleaned.replace(/上周|\blast\s+week\b/gi, ' ')
  }

  return { eventDate, cleanedText: cleaned, isFuture: eventDate > referenceDate }
}

function detectCurrency(text: string): CurrencyCode | null {
  for (const { re, code } of CURRENCY_PATTERNS) {
    if (re.test(text)) return code
  }
  return null
}

function inferDefaultsForMarket(market: Market): {
  currency: CurrencyCode
  assetClass: AssetClass
  priceUnit: PriceUnit
} {
  switch (market) {
    case 'CN_A':
      return { currency: 'CNY', assetClass: 'equity_cn', priceUnit: 'share' }
    case 'CN_ETF':
      return { currency: 'CNY', assetClass: 'etf', priceUnit: 'share' }
    case 'CN_OTC_FUND':
      return { currency: 'CNY', assetClass: 'mutual_fund', priceUnit: 'unit_nav' }
    case 'HK':
      return { currency: 'HKD', assetClass: 'equity_hk', priceUnit: 'share' }
    case 'US':
      return { currency: 'USD', assetClass: 'equity_us', priceUnit: 'share' }
    case 'JP':
      return { currency: 'JPY', assetClass: 'equity_global', priceUnit: 'share' }
    case 'KR':
      return { currency: 'KRW', assetClass: 'equity_global', priceUnit: 'share' }
    case 'GOLD_CN':
      return { currency: 'CNY', assetClass: 'gold', priceUnit: 'gram' }
    case 'GOLD_INTL':
      return { currency: 'USD', assetClass: 'gold', priceUnit: 'oz' }
    case 'CRYPTO':
      return { currency: 'USD', assetClass: 'crypto', priceUnit: 'coin' }
    case 'CASH_FI':
      return { currency: 'CNY', assetClass: 'cash', priceUnit: 'fiat' }
    case 'NON_STANDARD':
    default:
      return { currency: 'CNY', assetClass: 'other', priceUnit: 'share' }
  }
}

function canonicalAccountKey(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/(?:银行卡|借记卡|储蓄卡|证券账户|证券|账户|卡|account|brokerage|broker)$/i, '')
    .trim()
}

function findAliasGroupFor(name: string): readonly string[] | null {
  const lower = name.trim().toLowerCase()
  const canon = canonicalAccountKey(lower)
  for (const group of ACCOUNT_ALIAS_GROUPS) {
    if (group.some((alias) => lower.includes(alias) || (canon.length > 0 && alias === canon))) {
      return group
    }
  }
  return null
}

function matchAccountHint(
  rawAccountName: string | null,
  accounts: readonly NlParserAccountHint[],
  preferredCurrency?: CurrencyCode | null,
  preferredTypes?: ReadonlyArray<AccountRecord['accountType']>
): {
  accountId: string | null
  accountName: string | null
  suggestCreateAccount: boolean
} {
  if (rawAccountName && rawAccountName.trim().length > 0) {
    const query = rawAccountName.trim()
    const qLower = query.toLowerCase()
    const qCanon = canonicalAccountKey(qLower)
    const qGroup = findAliasGroupFor(query)

    for (const acc of accounts) {
      const aName = acc.name.toLowerCase()
      const aInst = (acc.institution ?? '').toLowerCase()
      if (aName === qLower || (aInst && aInst === qLower)) {
        return { accountId: acc.id, accountName: acc.name, suggestCreateAccount: false }
      }
    }
    for (const acc of accounts) {
      const aName = acc.name.toLowerCase()
      const aInst = (acc.institution ?? '').toLowerCase()
      const aCanon = canonicalAccountKey(aName)
      if (
        (qCanon.length >= 2 && (aName.includes(qCanon) || aInst.includes(qCanon))) ||
        (aCanon.length >= 2 && qLower.includes(aCanon))
      ) {
        return { accountId: acc.id, accountName: acc.name, suggestCreateAccount: false }
      }
      if (qGroup) {
        const accGroup = findAliasGroupFor(`${acc.name} ${acc.institution ?? ''}`)
        if (accGroup === qGroup) {
          return { accountId: acc.id, accountName: acc.name, suggestCreateAccount: false }
        }
      }
    }

    return {
      accountId: null,
      accountName: query,
      suggestCreateAccount: true
    }
  }

  // No explicit account mentioned — select best existing account matching type/currency
  if (accounts.length === 0) {
    return {
      accountId: null,
      accountName: preferredCurrency === 'USD' ? 'Default USD Account' : '默认综合账户',
      suggestCreateAccount: true
    }
  }

  const byTypeAndCurrency = accounts.find(
    (a) =>
      (!preferredTypes || !a.accountType || preferredTypes.includes(a.accountType)) &&
      (!preferredCurrency || a.defaultCurrency === preferredCurrency)
  )
  if (byTypeAndCurrency) {
    return { accountId: byTypeAndCurrency.id, accountName: byTypeAndCurrency.name, suggestCreateAccount: false }
  }
  const byType = preferredTypes
    ? accounts.find((a) => a.accountType && preferredTypes.includes(a.accountType))
    : undefined
  if (byType) {
    return { accountId: byType.id, accountName: byType.name, suggestCreateAccount: false }
  }
  const byCurrency = preferredCurrency
    ? accounts.find((a) => a.defaultCurrency === preferredCurrency)
    : undefined
  if (byCurrency) {
    return { accountId: byCurrency.id, accountName: byCurrency.name, suggestCreateAccount: false }
  }
  return { accountId: accounts[0].id, accountName: accounts[0].name, suggestCreateAccount: false }
}

interface ExtractedAccount {
  accountName: string | null
  remainder: string
}

function extractAccountPhrase(text: string, accounts: readonly NlParserAccountHint[]): ExtractedAccount {
  // 1. Chinese preposition: 在/用/从/向/给/到 <AccountName> (before action verb)
  const cnPreMatch =
    /(?:^|[\s,，])(?:在|用|通过|从|向|往|到)\s*([\u4e00-\u9fa5A-Za-z0-9_-]{2,16}?)(?=(?:账户|证券|卡)?(?:买入|买了|买进|加仓|建仓|申购|购入|买|卖出|卖了|减仓|清仓|赎回|卖|转入|存入|充值|入金|转出|取出|提现|出金|定投|持有|\s))/.exec(
      text
    )
  if (cnPreMatch && cnPreMatch[1]) {
    const rawName = cnPreMatch[1].trim()
    const suffixMatch = new RegExp(`${escapeRegex(rawName)}(?:账户|证券|卡)?`).exec(text)
    const fullMatchText = suffixMatch ? suffixMatch[0] : rawName
    return {
      accountName: fullMatchText,
      remainder: text.replace(cnPreMatch[0], ' ').replace(fullMatchText, ' ')
    }
  }

  // 2. Chinese "<BankName>卡 / <Name>账户" anywhere before cash verbs
  const cnCardMatch =
    /([\u4e00-\u9fa5A-Za-z0-9]{2,12}(?:银行卡|储蓄卡|借记卡|证券账户|账户|卡))/.exec(text)
  if (cnCardMatch && cnCardMatch[1]) {
    return {
      accountName: cnCardMatch[1].trim(),
      remainder: text.replace(cnCardMatch[0], ' ')
    }
  }

  // 3. English preposition: into / from / in / via / on <AccountName>
  const enPreMatch =
    /\b(?:into|from|in|via|using|to)\s+([A-Za-z][A-Za-z0-9._ -]{1,28}?)(?=\s+(?:account|brokerage|bank|yesterday|today|fee|commission|at|on|for|$)|$)/i.exec(
      text
    )
  if (enPreMatch && enPreMatch[1]) {
    const cand = enPreMatch[1].trim()
    if (!ENGLISH_STOP_UPPER.has(cand.toUpperCase())) {
      return {
        accountName: cand,
        remainder: text.replace(enPreMatch[0], ' ')
      }
    }
  }

  // 4. Direct match against user's existing accounts when clause is a cash flow or mentions account explicitly
  for (const acc of accounts) {
    if (acc.name.length >= 2 && text.toLowerCase().includes(acc.name.toLowerCase())) {
      return {
        accountName: acc.name,
        remainder: text.replace(new RegExp(escapeRegex(acc.name), 'i'), ' ')
      }
    }
  }

  return { accountName: null, remainder: text }
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

interface ResolvedSymbolCandidate {
  assetId: string | null
  symbol: string
  assetName: string
  market: Market
  assetClass: AssetClass
  priceUnit: PriceUnit
  currency: CurrencyCode
  suggestCreateAsset: boolean
  matchedToken: string
}

function classifySixDigitCnMarket(code: string): Market {
  if (/^(?:51|56|58|15|16)\d{4}$/.test(code)) return 'CN_ETF'
  return 'CN_A'
}

function matchExistingAsset(
  symbol: string,
  market: Market | null,
  assets: readonly NlParserAssetHint[]
): NlParserAssetHint | null {
  const normSym = symbol.trim().toUpperCase()
  const normId = market ? normalizeInstrumentIdentity({ symbol: normSym, market }).identityKey : null
  for (const asset of assets) {
    if (normId) {
      const aId = normalizeInstrumentIdentity({ symbol: asset.symbol, market: asset.market }).identityKey
      if (aId === normId) return asset
    }
    if (asset.symbol.trim().toUpperCase() === normSym && (!market || asset.market === market)) {
      return asset
    }
  }
  return null
}

function resolveInstrumentFromText(
  text: string,
  assets: readonly NlParserAssetHint[],
  hintCurrency?: CurrencyCode | null
): ResolvedSymbolCandidate | null {
  const localAssets = assets.map((a) => ({
    symbol: a.symbol,
    market: a.market,
    name: a.name,
    currency: a.currency,
    priceUnit: a.priceUnit,
    assetClass: a.assetClass
  }))

  // 1. Explicit exchange-suffixed ticker: e.g. 510300.SH, 600519.SS, 000858.SZ, 00700.HK, 700.HK, 7203.T
  const suffixedMatch = /\b(\d{4,6})\.(SH|SS|SZ|BJ|HK|T|KS|KQ)\b/i.exec(text)
  if (suffixedMatch) {
    const rawDigits = suffixedMatch[1]
    const suffix = suffixedMatch[2].toUpperCase()
    let symbol = rawDigits
    let market: Market = 'CN_A'
    if (suffix === 'HK') {
      symbol = rawDigits.padStart(5, '0')
      market = 'HK'
    } else if (suffix === 'T') {
      market = 'JP'
    } else if (suffix === 'KS' || suffix === 'KQ') {
      market = 'KR'
    } else {
      market = classifySixDigitCnMarket(rawDigits)
    }

    const existing = matchExistingAsset(symbol, market, assets)
    if (existing) {
      return {
        assetId: existing.id,
        symbol: existing.symbol,
        assetName: existing.name,
        market: existing.market,
        assetClass: existing.assetClass,
        priceUnit: existing.priceUnit,
        currency: existing.currency,
        suggestCreateAsset: false,
        matchedToken: suffixedMatch[0]
      }
    }
    const resolved = resolveInstrumentQueryPure({ query: symbol, market, limit: 1, localAssets })[0]
    const defaults = inferDefaultsForMarket(market)
    return {
      assetId: null,
      symbol: resolved?.symbol ?? symbol,
      assetName: resolved?.name ?? suffixedMatch[0].toUpperCase(),
      market: resolved?.market ?? market,
      assetClass: resolved?.assetClass ?? defaults.assetClass,
      priceUnit: resolved?.priceUnit ?? defaults.priceUnit,
      currency: resolved?.currency ?? defaults.currency,
      suggestCreateAsset: true,
      matchedToken: suffixedMatch[0]
    }
  }

  // 2. Crypto ticker e.g. BTC-USD, ETH-USDT, BTC, ETH
  const cryptoMatch = /\b(BTC|ETH|SOL|BNB|XRP|DOGE)(?:-(?:USD|USDT|USDC))?\b/i.exec(text)
  if (cryptoMatch) {
    const base = cryptoMatch[1].toUpperCase()
    const symbol = `${base}-USD`
    const existing = matchExistingAsset(symbol, 'CRYPTO', assets) ?? matchExistingAsset(base, 'CRYPTO', assets)
    if (existing) {
      return {
        assetId: existing.id,
        symbol: existing.symbol,
        assetName: existing.name,
        market: existing.market,
        assetClass: existing.assetClass,
        priceUnit: existing.priceUnit,
        currency: existing.currency,
        suggestCreateAsset: false,
        matchedToken: cryptoMatch[0]
      }
    }
    return {
      assetId: null,
      symbol,
      assetName: base,
      market: 'CRYPTO',
      assetClass: 'crypto',
      priceUnit: 'coin',
      currency: 'USD',
      suggestCreateAsset: true,
      matchedToken: cryptoMatch[0]
    }
  }

  // 3. Direct match against user's existing assets (by symbol or name, longest first)
  const sortedAssets = [...assets].sort((a, b) => Math.max(b.name.length, b.symbol.length) - Math.max(a.name.length, a.symbol.length))
  for (const asset of sortedAssets) {
    if (asset.name.length >= 2 && text.toLowerCase().includes(asset.name.toLowerCase())) {
      return {
        assetId: asset.id,
        symbol: asset.symbol,
        assetName: asset.name,
        market: asset.market,
        assetClass: asset.assetClass,
        priceUnit: asset.priceUnit,
        currency: asset.currency,
        suggestCreateAsset: false,
        matchedToken: asset.name
      }
    }
    const symRe = new RegExp(`(?<![A-Za-z0-9])${escapeRegex(asset.symbol)}(?![A-Za-z0-9])`, 'i')
    if (asset.symbol.length >= 2 && symRe.test(text)) {
      return {
        assetId: asset.id,
        symbol: asset.symbol,
        assetName: asset.name,
        market: asset.market,
        assetClass: asset.assetClass,
        priceUnit: asset.priceUnit,
        currency: asset.currency,
        suggestCreateAsset: false,
        matchedToken: asset.symbol
      }
    }
  }

  // 4. Direct match against BUILTIN_INSTRUMENT_CATALOG (name, aliases, nameEn, symbol)
  // Collect all matching entries and prefer longest matched alias/name & non-index instruments
  interface CatalogHit {
    entry: (typeof BUILTIN_INSTRUMENT_CATALOG)[number]
    token: string
    score: number
  }
  const hits: CatalogHit[] = []
  const lowerText = text.toLowerCase()
  for (const entry of BUILTIN_INSTRUMENT_CATALOG) {
    const candidates = [entry.name, ...(entry.aliases ?? []), entry.nameEn]
    for (const alias of candidates) {
      if (!alias || alias.length < 2) continue
      const isAscii = /^[A-Za-z0-9 ._-]+$/.test(alias)
      let matched = false
      if (isAscii) {
        if (ENGLISH_STOP_UPPER.has(alias.toUpperCase())) continue
        const re = new RegExp(`(?<![A-Za-z0-9])${escapeRegex(alias)}(?![A-Za-z0-9])`, 'i')
        matched = re.test(text)
      } else {
        matched = lowerText.includes(alias.toLowerCase())
      }
      if (matched) {
        const currencyBoost = hintCurrency && entry.currency === hintCurrency ? 20 : 0
        const nonIndexBoost = entry.isIndex ? 0 : 15
        hits.push({
          entry,
          token: alias,
          score: alias.length * 10 + currencyBoost + nonIndexBoost
        })
      }
    }
  }
  if (hits.length > 0) {
    hits.sort((a, b) => b.score - a.score)
    const best = hits[0]
    const existing = matchExistingAsset(best.entry.symbol, best.entry.market, assets)
    return {
      assetId: existing?.id ?? null,
      symbol: existing?.symbol ?? best.entry.symbol,
      assetName: existing?.name ?? best.entry.name,
      market: existing?.market ?? best.entry.market,
      assetClass: existing?.assetClass ?? best.entry.assetClass,
      priceUnit: existing?.priceUnit ?? best.entry.priceUnit,
      currency: existing?.currency ?? best.entry.currency,
      suggestCreateAsset: !existing,
      matchedToken: best.token
    }
  }

  // 5. Bare 6-digit CN code (e.g. 510300, 600519) or 5-digit HK code (00700)
  const bareCodeMatch = /(?<!\d)(6\d{5}|00\d{4}|30\d{4}|51\d{4}|56\d{4}|58\d{4}|15\d{4}|16\d{4}|0\d{4})(?!\d)/.exec(
    text
  )
  if (bareCodeMatch) {
    const code = bareCodeMatch[1]
    const market: Market = code.length === 5 ? 'HK' : classifySixDigitCnMarket(code)
    const existing = matchExistingAsset(code, market, assets)
    const resolved = resolveInstrumentQueryPure({ query: code, market, limit: 1, localAssets })[0]
    const defaults = inferDefaultsForMarket(market)
    return {
      assetId: existing?.id ?? null,
      symbol: existing?.symbol ?? resolved?.symbol ?? code,
      assetName: existing?.name ?? resolved?.name ?? code,
      market: existing?.market ?? resolved?.market ?? market,
      assetClass: existing?.assetClass ?? resolved?.assetClass ?? defaults.assetClass,
      priceUnit: existing?.priceUnit ?? resolved?.priceUnit ?? defaults.priceUnit,
      currency: existing?.currency ?? resolved?.currency ?? defaults.currency,
      suggestCreateAsset: !existing,
      matchedToken: code
    }
  }

  // 6. Bare uppercase US/global ticker (e.g. AAPL, NVDA, VOO, MSFT, BRK.B)
  const upperMatches = text.match(/\b[A-Z]{1,5}(?:\.[A-Z])?\b/g) ?? []
  for (const tok of upperMatches) {
    if (ENGLISH_STOP_UPPER.has(tok)) continue
    if (tok.length === 1) continue
    const existing = matchExistingAsset(tok, null, assets)
    if (existing) {
      return {
        assetId: existing.id,
        symbol: existing.symbol,
        assetName: existing.name,
        market: existing.market,
        assetClass: existing.assetClass,
        priceUnit: existing.priceUnit,
        currency: existing.currency,
        suggestCreateAsset: false,
        matchedToken: tok
      }
    }
    const resolved = resolveInstrumentQueryPure({ query: tok, limit: 1, localAssets })[0]
    if (resolved && resolved.symbol.toUpperCase() === tok) {
      return {
        assetId: null,
        symbol: resolved.symbol,
        assetName: resolved.name,
        market: resolved.market,
        assetClass: resolved.assetClass,
        priceUnit: resolved.priceUnit,
        currency: resolved.currency,
        suggestCreateAsset: true,
        matchedToken: tok
      }
    }
    // Accept plausible uppercase US ticker token (2-5 chars)
    return {
      assetId: null,
      symbol: tok,
      assetName: tok,
      market: 'US',
      assetClass: 'equity_us',
      priceUnit: 'share',
      currency: hintCurrency ?? 'USD',
      suggestCreateAsset: true,
      matchedToken: tok
    }
  }

  return null
}

function classifyClauseKind(clause: string): { kind: NlActionDraftKind; side?: 'BUY' | 'SELL' } | null {
  // 1. Wealth Goal
  if (/(?:新建目标|设立目标|添加目标|理财目标|存钱目标|财富目标|\bnew\s+goal\b|\bcreate\s+goal\b|\bsaving\s+goal\b|\bfire\s+goal\b)/i.test(clause)) {
    return { kind: 'create_goal' }
  }

  // 2. Recurring SIP / DCA Plan
  if (/(?:定投|每月投|每周投|双周投|定期买入|\bsip\b|\bdca\b|\brecurring\s+buy\b|\bauto[- ]?invest\b|\bmonthly\s+invest\b|\bweekly\s+invest\b)/i.test(clause)) {
    return { kind: 'create_sip' }
  }

  // 3. Price / Risk Alert
  if (/(?:预警|提醒|告警|报警|\balert\b|\bnotify\b|\bwarn\b)/i.test(clause) ||
      /(?:跌破|涨破|突破|低于|高于|\bdrops?\s+below\b|\bfalls?\s+below\b|\bgoes?\s+above\b|\brises?\s+above\b|\bbreaks?\s+above\b)/i.test(clause)) {
    return { kind: 'create_alert' }
  }

  // 4. Holding Snapshot / Opening Balance
  if (/(?:目前持有|当前持有|现持有|现有持仓|期初持仓|期初余额|持有\s*\d|\bcurrently\s+hold(?:ing)?\b|\bopening\s+(?:balance|position)\b|\bhold(?:ing)?\s+\d)/i.test(clause)) {
    return { kind: 'holding_opening' }
  }

  // 5. Buy / Sell Trade
  if (/(?:卖出|卖了|减仓|清仓|赎回|抛售|\bsell\b|\bsold\b)/i.test(clause)) {
    return { kind: 'record_trade', side: 'SELL' }
  }
  if (/(?:买入|买了|买进|加仓|建仓|申购|购入|\bbuy\b|\bbought\b|\bpurchase[d]?\b)/i.test(clause)) {
    return { kind: 'record_trade', side: 'BUY' }
  }

  // 6. Cash Deposit / Withdrawal
  if (/(?:转出|取出|提现|出金|提取|\bwithdraw(?:al)?\b|\btransfer\s+out\b|\bcash\s+out\b)/i.test(clause)) {
    return { kind: 'cash_withdrawal' }
  }
  if (/(?:转入|存入|充值|入金|打入|进账|存了|\bdeposit(?:ed)?\b|\btop\s+up\b|\btransfer\s+in\b|\badd\s+cash\b|\bfund\b)/i.test(clause)) {
    return { kind: 'cash_deposit' }
  }

  // Fallback loose buy/sell verbs with share quantity (e.g. "买 100 股茅台 1500")
  if (/(?:^|\s)卖\s*\d/.test(clause)) {
    return { kind: 'record_trade', side: 'SELL' }
  }
  if (/(?:^|\s)买\s*\d/.test(clause)) {
    return { kind: 'record_trade', side: 'BUY' }
  }

  return null
}

function extractFee(text: string): { fee: number | null; remainder: string } {
  const re =
    /(?:手续费|佣金|费用|\bfee\b|\bcommission\b)\s*[:：=]?\s*(?:[¥￥$€£₩]|HK\$|US\$)?\s*(\d[\d,]*(?:\.\d+)?)\s*(万|千|百|w|k)?\s*(?:元|美元|美金|港币|港元|CNY|USD|HKD|EUR)?/i
  const match = re.exec(text)
  if (!match) return { fee: null, remainder: text }
  const val = parseScaledNumber(match[1], match[2])
  return {
    fee: val,
    remainder: text.replace(match[0], ' ')
  }
}

function inferGoalCategory(text: string): 'emergency' | 'home' | 'education' | 'fire' | 'custom' {
  if (/应急|备用|紧急|emergency|rainy/i.test(text)) return 'emergency'
  if (/买房|首付|购房|房产|房贷|home|house|down\s*payment|mortgage/i.test(text)) return 'home'
  if (/教育|留学|学费|大学|education|college|tuition/i.test(text)) return 'education'
  if (/退休|养老|财务自由|提前退休|\bfire\b|retire/i.test(text)) return 'fire'
  return 'custom'
}

function extractAmountNumbers(text: string): number[] {
  const nums: number[] = []
  const re = /(?:[¥￥$€£₩]|HK\$|US\$)?\s*(\d[\d,]*(?:\.\d+)?)\s*(亿|万|千|百|w|k|m)?/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    const v = parseScaledNumber(m[1], m[2])
    if (v !== null) nums.push(v)
  }
  return nums
}

function parseTradeOrOpeningDraft(args: {
  id: string
  kind: 'record_trade' | 'holding_opening'
  side: 'BUY' | 'SELL' | null
  sourceText: string
  workingText: string
  eventDate: string
  isFuture: boolean
  defaultCurrency: CurrencyCode
  accounts: readonly NlParserAccountHint[]
  assets: readonly NlParserAssetHint[]
}): ParsedNlActionDraft {
  const warnings: string[] = []
  if (args.isFuture) {
    warnings.push(`Future date "${args.eventDate}" detected; please verify before committing.`)
  }

  const explicitCurrency = detectCurrency(args.workingText)
  const { fee, remainder: afterFee } = extractFee(args.workingText)
  const { accountName: rawAccountName, remainder: afterAccount } = extractAccountPhrase(
    afterFee,
    args.accounts
  )
  const resolvedSymbol = resolveInstrumentFromText(afterAccount, args.assets, explicitCurrency)

  // Mask matched ticker/name so numbers in symbol codes (e.g., 510300, 00700) are NEVER parsed as qty/price!
  let numericScanText = afterAccount
  if (resolvedSymbol) {
    numericScanText = numericScanText.replace(new RegExp(escapeRegex(resolvedSymbol.matchedToken), 'i'), ' ')
    numericScanText = numericScanText.replace(new RegExp(`(?<![A-Za-z0-9])${escapeRegex(resolvedSymbol.symbol)}(?![A-Za-z0-9])`, 'i'), ' ')
  }

  // Extract explicit quantity (e.g., "100 股", "200 份", "20 AAPL", "buy 20 ...")
  let quantity: number | null = null
  const qtyUnitRe = /(\d[\d,]*(?:\.\d+)?)\s*(万|千|百|w|k)?\s*(?:股|份|手|枚|克|盎司|\bshares?\b|\bunits?\b|\bcoins?\b)/i
  const qtyUnitMatch = qtyUnitRe.exec(numericScanText)
  if (qtyUnitMatch) {
    const rawQty = parseScaledNumber(qtyUnitMatch[1], qtyUnitMatch[2])
    if (rawQty !== null) {
      // Note: 1 手 in CN_A/ETF = 100 shares
      const isLot = /手/.test(qtyUnitMatch[0])
      quantity = isLot ? roundTo(rawQty * 100, 6) : rawQty
      numericScanText = numericScanText.replace(qtyUnitMatch[0], ' ')
    }
  } else {
    // English pattern: "Buy 20 AAPL at 240" or "Hold 50 NVDA"
    const enQtyRe =
      /\b(?:buy|bought|purchase|sell|sold|hold|holding)\s+(\d[\d,]*(?:\.\d+)?)\s*(k|w)?\b/i
    const enQtyMatch = enQtyRe.exec(afterAccount)
    if (enQtyMatch) {
      quantity = parseScaledNumber(enQtyMatch[1], enQtyMatch[2])
      numericScanText = numericScanText.replace(enQtyMatch[0], ' ')
    }
  }

  // Extract explicit unit price (e.g., "成本 1480", "价格 4.12", "均价 100", "at 240", "@ 410")
  let unitPrice: number | null = null
  const explicitPriceRe =
    /(?:成本价?|均价|单价|价格|成交价|每股|@|\bat\b|\bprice\b|\bcost\b)\s*[:：=]?\s*(?:[¥￥$€£₩]|HK\$|US\$)?\s*(\d[\d,]*(?:\.\d+)?)\s*(万|千|百|w|k)?/i
  const explicitPriceMatch = explicitPriceRe.exec(numericScanText)
  if (explicitPriceMatch) {
    unitPrice = parseScaledNumber(explicitPriceMatch[1], explicitPriceMatch[2])
    numericScanText = numericScanText.replace(explicitPriceMatch[0], ' ')
  }

  // Extract explicit total amount if stated (e.g., "总价 41000", "金额 5000", "共 10000 元")
  let explicitAmount: number | null = null
  const explicitAmtRe =
    /(?:总价|总额|金额|合计|共计|共花了?|花了?|\btotal\b|\bamount\b)\s*[:：=]?\s*(?:[¥￥$€£₩]|HK\$|US\$)?\s*(\d[\d,]*(?:\.\d+)?)\s*(亿|万|千|百|w|k|m)?/i
  const explicitAmtMatch = explicitAmtRe.exec(numericScanText)
  if (explicitAmtMatch) {
    explicitAmount = parseScaledNumber(explicitAmtMatch[1], explicitAmtMatch[2])
    numericScanText = numericScanText.replace(explicitAmtMatch[0], ' ')
  }

  // Remaining unlabeled numbers
  const leftoverNums = extractAmountNumbers(numericScanText)
  if (quantity !== null && unitPrice === null && leftoverNums.length > 0) {
    unitPrice = leftoverNums[0]
  } else if (quantity === null && unitPrice !== null && leftoverNums.length > 0) {
    quantity = leftoverNums[0]
  } else if (quantity === null && unitPrice === null && leftoverNums.length >= 2) {
    quantity = leftoverNums[0]
    unitPrice = leftoverNums[1]
  } else if (quantity === null && unitPrice === null && explicitAmount === null && leftoverNums.length === 1) {
    explicitAmount = leftoverNums[0]
  }

  // Derive missing third variable where two of (quantity, unitPrice, amount) are present
  let amount = explicitAmount
  if (quantity !== null && unitPrice !== null && amount === null) {
    amount = roundTo(quantity * unitPrice, 2)
  } else if (quantity !== null && amount !== null && unitPrice === null && quantity > 0) {
    unitPrice = roundTo(amount / quantity, 6)
  } else if (unitPrice !== null && amount !== null && quantity === null && unitPrice > 0) {
    quantity = roundTo(amount / unitPrice, 6)
  }

  const currency: CurrencyCode =
    explicitCurrency ?? resolvedSymbol?.currency ?? args.defaultCurrency

  const matchedAccount = matchAccountHint(
    rawAccountName,
    args.accounts,
    currency,
    ['broker', 'fund_platform', 'crypto_exchange', 'bank']
  )

  if (!resolvedSymbol) {
    warnings.push('Could not identify security ticker/name; please specify symbol before committing.')
  }
  if (quantity === null || quantity <= 0) {
    warnings.push('Missing quantity; please enter share/unit quantity.')
  }
  if (unitPrice === null || unitPrice <= 0) {
    warnings.push('Missing unit price/cost; please enter execution or cost price.')
  }
  if (matchedAccount.suggestCreateAccount) {
    warnings.push(`Account "${matchedAccount.accountName}" not found; will create automatically on commit.`)
  }
  if (resolvedSymbol?.suggestCreateAsset) {
    warnings.push(`Asset "${resolvedSymbol.symbol}" not found; will create automatically on commit.`)
  }

  const confidence: 'high' | 'medium' | 'low' =
    resolvedSymbol && quantity !== null && unitPrice !== null
      ? 'high'
      : resolvedSymbol && (quantity !== null || amount !== null)
        ? 'medium'
        : 'low'

  return {
    id: args.id,
    kind: args.kind,
    sourceText: args.sourceText,
    confidence,
    eventDate: args.eventDate,
    side: args.side,
    accountId: matchedAccount.accountId,
    accountName: matchedAccount.accountName,
    suggestCreateAccount: matchedAccount.suggestCreateAccount,
    assetId: resolvedSymbol?.assetId ?? null,
    symbol: resolvedSymbol?.symbol ?? null,
    assetName: resolvedSymbol?.assetName ?? null,
    market: resolvedSymbol?.market ?? null,
    assetClass: resolvedSymbol?.assetClass ?? null,
    priceUnit: resolvedSymbol?.priceUnit ?? null,
    suggestCreateAsset: resolvedSymbol?.suggestCreateAsset ?? false,
    quantity,
    unitPrice,
    amount,
    fee: fee ?? 0,
    currency,
    note: args.sourceText,
    warnings
  }
}

function parseCashFlowDraft(args: {
  id: string
  kind: 'cash_deposit' | 'cash_withdrawal'
  sourceText: string
  workingText: string
  eventDate: string
  isFuture: boolean
  defaultCurrency: CurrencyCode
  accounts: readonly NlParserAccountHint[]
}): ParsedNlActionDraft {
  const warnings: string[] = []
  if (args.isFuture) {
    warnings.push(`Future date "${args.eventDate}" detected; please verify before committing.`)
  }
  const explicitCurrency = detectCurrency(args.workingText)
  const { accountName: rawAccountName, remainder } = extractAccountPhrase(
    args.workingText,
    args.accounts
  )

  const nums = extractAmountNumbers(remainder)
  const amount = nums.length > 0 ? nums[0] : null
  const matchedAccount = matchAccountHint(
    rawAccountName,
    args.accounts,
    explicitCurrency ?? args.defaultCurrency,
    ['bank', 'broker', 'cash_wallet']
  )
  const accountRecord = matchedAccount.accountId
    ? args.accounts.find((a) => a.id === matchedAccount.accountId)
    : undefined
  const currency: CurrencyCode =
    explicitCurrency ?? accountRecord?.defaultCurrency ?? args.defaultCurrency

  if (amount === null || amount <= 0) {
    warnings.push('Missing cash amount; please enter deposit/withdrawal amount.')
  }
  if (matchedAccount.suggestCreateAccount) {
    warnings.push(`Account "${matchedAccount.accountName}" not found; will create automatically on commit.`)
  }

  return {
    id: args.id,
    kind: args.kind,
    sourceText: args.sourceText,
    confidence: amount !== null && amount > 0 ? 'high' : 'low',
    eventDate: args.eventDate,
    accountId: matchedAccount.accountId,
    accountName: matchedAccount.accountName,
    suggestCreateAccount: matchedAccount.suggestCreateAccount,
    amount,
    currency,
    note: args.sourceText,
    warnings
  }
}

function parseAlertDraft(args: {
  id: string
  sourceText: string
  workingText: string
  eventDate: string
  defaultCurrency: CurrencyCode
  assets: readonly NlParserAssetHint[]
}): ParsedNlActionDraft {
  const warnings: string[] = []
  const explicitCurrency = detectCurrency(args.workingText)
  const resolvedSymbol = resolveInstrumentFromText(args.workingText, args.assets, explicitCurrency)

  let direction: 'above' | 'below' = 'below'
  if (/(?:高于|涨破|突破|超过|涨到|升破|\babove\b|\bover\b|\bgoes?\s+above\b|\brises?\s+above\b|\bbreaks?\s+above\b)/i.test(args.workingText)) {
    direction = 'above'
  } else if (/(?:跌破|低于|跌到|降到|\bbelow\b|\bunder\b|\bdrops?\s+below\b|\bfalls?\s+below\b)/i.test(args.workingText)) {
    direction = 'below'
  }

  let scanText = args.workingText
  if (resolvedSymbol) {
    scanText = scanText.replace(new RegExp(escapeRegex(resolvedSymbol.matchedToken), 'i'), ' ')
    scanText = scanText.replace(
      new RegExp(`(?<![A-Za-z0-9])${escapeRegex(resolvedSymbol.symbol)}(?![A-Za-z0-9])`, 'i'),
      ' '
    )
  }

  const nums = extractAmountNumbers(scanText)
  const threshold = nums.length > 0 ? nums[0] : null
  const currency: CurrencyCode =
    explicitCurrency ?? resolvedSymbol?.currency ?? args.defaultCurrency

  if (!resolvedSymbol) {
    warnings.push('Could not identify security for price alert.')
  }
  if (threshold === null || threshold <= 0) {
    warnings.push('Missing alert threshold price.')
  }

  return {
    id: args.id,
    kind: 'create_alert',
    sourceText: args.sourceText,
    confidence: resolvedSymbol && threshold !== null ? 'high' : resolvedSymbol ? 'medium' : 'low',
    eventDate: args.eventDate,
    assetId: resolvedSymbol?.assetId ?? null,
    symbol: resolvedSymbol?.symbol ?? null,
    assetName: resolvedSymbol?.assetName ?? null,
    market: resolvedSymbol?.market ?? null,
    assetClass: resolvedSymbol?.assetClass ?? null,
    priceUnit: resolvedSymbol?.priceUnit ?? null,
    suggestCreateAsset: resolvedSymbol?.suggestCreateAsset ?? false,
    alertDirection: direction,
    alertThresholdPrice: threshold,
    currency,
    note: args.sourceText,
    warnings
  }
}

function parseSipDraft(args: {
  id: string
  sourceText: string
  workingText: string
  eventDate: string
  defaultCurrency: CurrencyCode
  accounts: readonly NlParserAccountHint[]
  assets: readonly NlParserAssetHint[]
}): ParsedNlActionDraft {
  const warnings: string[] = []
  const explicitCurrency = detectCurrency(args.workingText)
  const { accountName: rawAccountName, remainder: afterAccount } = extractAccountPhrase(
    args.workingText,
    args.accounts
  )
  const resolvedSymbol = resolveInstrumentFromText(afterAccount, args.assets, explicitCurrency)

  let frequency: 'weekly' | 'biweekly' | 'monthly' = 'monthly'
  if (/(?:每两周|双周|\bbiweekly\b|\bevery\s+two\s+weeks?\b)/i.test(afterAccount)) {
    frequency = 'biweekly'
  } else if (/(?:每周|\bweekly\b|\bevery\s+week\b)/i.test(afterAccount)) {
    frequency = 'weekly'
  }

  let dayOfPeriod = 1
  const cnDayMatch = /(?:每月|每两周)\s*(\d{1,2})\s*[号日]/.exec(afterAccount)
  const enDayMatch = /\bon\s+day\s+(\d{1,2})\b/i.exec(afterAccount)
  let scanText = afterAccount
  if (cnDayMatch) {
    dayOfPeriod = Math.max(1, Math.min(28, Number(cnDayMatch[1])))
    scanText = scanText.replace(cnDayMatch[0], ' ')
  } else if (enDayMatch) {
    dayOfPeriod = Math.max(1, Math.min(28, Number(enDayMatch[1])))
    scanText = scanText.replace(enDayMatch[0], ' ')
  }

  if (resolvedSymbol) {
    scanText = scanText.replace(new RegExp(escapeRegex(resolvedSymbol.matchedToken), 'i'), ' ')
    scanText = scanText.replace(
      new RegExp(`(?<![A-Za-z0-9])${escapeRegex(resolvedSymbol.symbol)}(?![A-Za-z0-9])`, 'i'),
      ' '
    )
  }

  const nums = extractAmountNumbers(scanText)
  const amount = nums.length > 0 ? nums[0] : null
  const currency: CurrencyCode =
    explicitCurrency ?? resolvedSymbol?.currency ?? args.defaultCurrency
  const matchedAccount = matchAccountHint(
    rawAccountName,
    args.accounts,
    currency,
    ['broker', 'fund_platform', 'bank']
  )

  if (!resolvedSymbol) {
    warnings.push('Could not identify target security for SIP plan.')
  }
  if (amount === null || amount <= 0) {
    warnings.push('Missing recurring SIP amount.')
  }

  return {
    id: args.id,
    kind: 'create_sip',
    sourceText: args.sourceText,
    confidence: resolvedSymbol && amount !== null ? 'high' : amount !== null ? 'medium' : 'low',
    eventDate: args.eventDate,
    accountId: matchedAccount.accountId,
    accountName: matchedAccount.accountName,
    suggestCreateAccount: matchedAccount.suggestCreateAccount,
    assetId: resolvedSymbol?.assetId ?? null,
    symbol: resolvedSymbol?.symbol ?? null,
    assetName: resolvedSymbol?.assetName ?? null,
    market: resolvedSymbol?.market ?? null,
    assetClass: resolvedSymbol?.assetClass ?? null,
    priceUnit: resolvedSymbol?.priceUnit ?? null,
    suggestCreateAsset: resolvedSymbol?.suggestCreateAsset ?? false,
    amount,
    currency,
    sipFrequency: frequency,
    sipDayOfPeriod: dayOfPeriod,
    note: args.sourceText,
    warnings
  }
}

function parseGoalDraft(args: {
  id: string
  sourceText: string
  workingText: string
  eventDate: string
  defaultCurrency: CurrencyCode
}): ParsedNlActionDraft {
  const warnings: string[] = []
  const explicitCurrency = detectCurrency(args.workingText)
  const currency: CurrencyCode = explicitCurrency ?? args.defaultCurrency
  const category = inferGoalCategory(args.workingText)

  // Extract optional target year/date (e.g. "2030年底", "by 2030-12-31", "5年后")
  let goalTargetDate: string | null = null
  let scanText = args.workingText
  const targetYearMatch = /(?:到|by\s+)?(20\d{2})\s*年(?:底)?/i.exec(scanText)
  if (targetYearMatch) {
    goalTargetDate = `${targetYearMatch[1]}-12-31`
    scanText = scanText.replace(targetYearMatch[0], ' ')
  } else {
    const yearsLater = /(\d{1,2})\s*年后/.exec(scanText)
    if (yearsLater) {
      const yr = Number(args.eventDate.slice(0, 4)) + Number(yearsLater[1])
      goalTargetDate = `${yr}-${args.eventDate.slice(5)}`
      scanText = scanText.replace(yearsLater[0], ' ')
    }
  }

  const nums = extractAmountNumbers(scanText)
  const amount = nums.length > 0 ? nums[0] : null

  // Extract clean goal name by removing command keywords, numbers, and currency markers
  let goalName = scanText
    .replace(/(?:新建目标|设立目标|添加目标|理财目标|存钱目标|财富目标|目标|\bnew\s+goal\b|\bcreate\s+goal\b|\bsaving\s+goal\b|\bfire\s+goal\b|\bgoal\b|\bfor\b)/gi, ' ')
    .replace(/(?:[¥￥$€£₩]|HK\$|US\$)?\s*\d[\d,]*(?:\.\d+)?\s*(?:亿|万|千|百|w|k|m)?\s*(?:人民币|美元|美金|港币|港元|欧元|日元|英镑|新币|韩元|元|块|CNY|RMB|USD|HKD|EUR|JPY|GBP|SGD|KRW)?/gi, ' ')
    .replace(/[:：,，]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

  if (!goalName) {
    goalName =
      category === 'emergency'
        ? '应急金'
        : category === 'home'
          ? '购房首付'
          : category === 'education'
            ? '教育储备'
            : category === 'fire'
              ? 'FIRE 自由目标'
              : '理财目标'
  }

  if (amount === null || amount <= 0) {
    warnings.push('Missing target amount for wealth goal.')
  }

  return {
    id: args.id,
    kind: 'create_goal',
    sourceText: args.sourceText,
    confidence: amount !== null && amount > 0 ? 'high' : 'low',
    eventDate: args.eventDate,
    amount,
    currency,
    goalName,
    goalCategory: category,
    goalTargetDate,
    note: args.sourceText,
    warnings
  }
}

/**
 * Deterministic, zero-network Natural Language Bookkeeping & Action Draft Parser.
 * Splits multi-line or multi-sentence notes into individual financial commands and matches
 * against existing accounts, assets, and the built-in bilingual instrument catalog.
 */
export function parseNaturalLanguageActions(
  rawText: string,
  options: ParseNlActionsOptions = {}
): ParseNlActionsResult {
  const referenceDate =
    options.referenceDate && isValidIsoCalendarDate(options.referenceDate)
      ? options.referenceDate
      : new Date().toISOString().slice(0, 10)
  const defaultCurrency: CurrencyCode = options.defaultCurrency ?? 'CNY'
  const accounts = options.accounts ?? []
  const assets = options.assets ?? []

  if (typeof rawText !== 'string' || !rawText.trim()) {
    return {
      drafts: [],
      warnings: ['Input text is empty.'],
      unmatchedLines: []
    }
  }

  const clauses = splitClauses(rawText)
  const drafts: ParsedNlActionDraft[] = []
  const warnings: string[] = []
  const unmatchedLines: string[] = []

  for (const clause of clauses) {
    const classified = classifyClauseKind(clause)
    if (!classified) {
      unmatchedLines.push(clause)
      continue
    }

    const id = `nl-draft-${drafts.length + 1}`
    const { eventDate, cleanedText, isFuture } = extractDate(clause, referenceDate)

    if (classified.kind === 'record_trade' || classified.kind === 'holding_opening') {
      const draft = parseTradeOrOpeningDraft({
        id,
        kind: classified.kind,
        side: classified.kind === 'record_trade' ? (classified.side ?? 'BUY') : null,
        sourceText: clause,
        workingText: cleanedText,
        eventDate,
        isFuture,
        defaultCurrency,
        accounts,
        assets
      })
      drafts.push(draft)
    } else if (classified.kind === 'cash_deposit' || classified.kind === 'cash_withdrawal') {
      const draft = parseCashFlowDraft({
        id,
        kind: classified.kind,
        sourceText: clause,
        workingText: cleanedText,
        eventDate,
        isFuture,
        defaultCurrency,
        accounts
      })
      drafts.push(draft)
    } else if (classified.kind === 'create_alert') {
      const draft = parseAlertDraft({
        id,
        sourceText: clause,
        workingText: cleanedText,
        eventDate,
        defaultCurrency,
        assets
      })
      drafts.push(draft)
    } else if (classified.kind === 'create_sip') {
      const draft = parseSipDraft({
        id,
        sourceText: clause,
        workingText: cleanedText,
        eventDate,
        defaultCurrency,
        accounts,
        assets
      })
      drafts.push(draft)
    } else if (classified.kind === 'create_goal') {
      const draft = parseGoalDraft({
        id,
        sourceText: clause,
        workingText: cleanedText,
        eventDate,
        defaultCurrency
      })
      drafts.push(draft)
    }
  }

  if (unmatchedLines.length > 0) {
    warnings.push(`Could not recognize ${unmatchedLines.length} line(s) as actionable financial commands.`)
  }
  if (drafts.length === 0 && warnings.length === 0) {
    warnings.push('No actionable financial commands detected.')
  }

  return {
    drafts,
    warnings,
    unmatchedLines
  }
}
