// Pure Market Intel, RSS/Atom XXE-safe parser, SEC 13F XML parser & KOL Sandbox engine.
// Zero Electron / DOM / Node fs dependencies.

import { getAppLocale, tShared, type AppLocale } from '../i18n/core'
import {
  type IntelFeedSourceRecord,
  type IntelItemRecord,
  type IntelRegion,
  type IntelSourceKind,
  type KolHoldingItem,
  type KolPortfolioRecord,
  type KolSimulationComparisonRow,
  type KolSimulationInput,
  type KolSimulationResult,
  type Market
} from '../types/domain'

// ---------------------------------------------------------------------------
// Built-in Clean / Official Feeds & Public SEC 13F Filers
// ---------------------------------------------------------------------------

export interface BuiltinIntelFeedDef {
  id: string
  name: string
  url: string
  kind: IntelSourceKind
  region: IntelRegion
  licenseNote: string
}

export function getBuiltinIntelFeeds(locale: AppLocale = getAppLocale()): readonly BuiltinIntelFeedDef[] {
  return [
    {
      id: 'feed-nbs-cn',
      name: tShared(locale, 'market:nbsFeed'),
      url: 'https://www.stats.gov.cn/wzgl/rss/tjsj/zxfb/index.xml',
      kind: 'official_rss',
      region: 'cn',
      licenseNote: tShared(locale, 'market:nbsLicense')
    },
    {
      id: 'feed-bls-cpi',
      name: locale === 'zh-CN' ? '美国劳工统计局 · CPI 宏观发布' : 'U.S. BLS · CPI News Releases',
      url: 'https://www.bls.gov/feed/cpi.rss',
      kind: 'official_rss',
      region: 'global',
      licenseNote:
        locale === 'zh-CN'
          ? '美国劳工统计局公有领域官方宏观信息源。'
          : 'U.S. Bureau of Labor Statistics public domain official macro RSS feed.'
    },
    {
      id: 'feed-yahoo-finance',
      name: locale === 'zh-CN' ? '雅虎财经 · 焦点资讯' : 'Yahoo Finance · Top News',
      url: 'https://finance.yahoo.com/news/rssindex',
      kind: 'finance_rss',
      region: 'global',
      licenseNote:
        locale === 'zh-CN'
          ? '雅虎财经公开资讯摘要；仅展示纯文本标题与摘要，点击跳转原文。'
          : 'Yahoo Finance public RSS headlines; plain-text title & summary only, link opens original source.'
    },
    {
      id: 'feed-coindesk',
      name: locale === 'zh-CN' ? 'CoinDesk · 加密市场资讯' : 'CoinDesk · Markets RSS',
      url: 'https://www.coindesk.com/arc/outboundfeeds/rss/',
      kind: 'finance_rss',
      region: 'global',
      licenseNote:
        locale === 'zh-CN'
          ? 'CoinDesk 公开资讯摘要；仅展示纯文本标题与摘要，点击跳转原文。'
          : 'CoinDesk public RSS headlines; plain-text title & summary only, link opens original source.'
    }
  ]
}

// Keep source identities deterministic for migrations and existing imports.
export const BUILTIN_INTEL_FEEDS = getBuiltinIntelFeeds('zh-CN')

export interface Builtin13fFilerDef {
  id: string
  name: string
  cik: string
  description: string
}

export function getBuiltin13fFilers(locale: AppLocale = getAppLocale()): readonly Builtin13fFilerDef[] {
  return [
    {
      id: 'kol-13f-berkshire',
      name:
        locale === 'zh-CN'
          ? '伯克希尔·哈撒韦（沃伦·巴菲特）'
          : 'Berkshire Hathaway (Warren Buffett)',
      cik: '0001067983',
      description: tShared(locale, 'market:berkshire13f')
    },
    {
      id: 'kol-13f-hh-duan',
      name: tShared(locale, 'market:hhName'),
      cik: '0001759760',
      description: tShared(locale, 'market:hh13f')
    },
    {
      id: 'kol-13f-bridgewater',
      name: tShared(locale, 'market:bridgewaterName'),
      cik: '0001350694',
      description: tShared(locale, 'market:bridgewater13f')
    },
    {
      id: 'kol-13f-himalaya',
      name: tShared(locale, 'market:himalayaName'),
      cik: '0001709323',
      description: tShared(locale, 'market:himalaya13f')
    }
  ]
}

export const BUILTIN_13F_FILERS = getBuiltin13fFilers('zh-CN')

export const SEC_13F_WEIGHT_SCOPE_NOTE = tShared('zh-CN', 'market:weightScope')

export function getSec13fWeightScopeNote(locale: AppLocale = getAppLocale()): string {
  return locale === 'zh-CN' ? SEC_13F_WEIGHT_SCOPE_NOTE : tShared(locale, 'market:weightScope')
}

export function getIntelDisclaimer(locale: AppLocale = getAppLocale()): string {
  return tShared(locale, 'market:intelDisclaimer')
}

// ---------------------------------------------------------------------------
// XXE Guard & Plain-Text Sanitization Helpers
// ---------------------------------------------------------------------------

const UNSAFE_XML_DECL_RE = /<!\s*(DOCTYPE|ENTITY)\b/i

export function assertSafeXmlNoDtd(xmlText: string): void {
  if (UNSAFE_XML_DECL_RE.test(xmlText)) {
    throw new Error('Unsafe XML rejected: DOCTYPE and ENTITY declarations are forbidden (XXE protection)')
  }
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_m, dec: string) => {
      const code = Number.parseInt(dec, 10)
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
    })
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex: string) => {
      const code = Number.parseInt(hex, 16)
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
    })
}

export function stripHtmlToPlainText(raw: string, maxLen = 400): string {
  if (!raw) return ''
  let text = raw.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
  // Remove script/style/iframe/object blocks before decoding
  text = text.replace(/<\s*(script|style|iframe|object|svg|noscript)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, ' ')
  // Remove all HTML tags
  text = text.replace(/<[^>]+>/g, ' ')
  // Decode entities and run a second strip pass so entity-encoded tags like &lt;img src=...&gt; are also removed
  text = decodeHtmlEntities(text)
  text = text.replace(/<\s*(script|style|iframe|object|svg|noscript)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, ' ')
  text = text.replace(/<[^>]+>/g, ' ')
  // Collapse whitespace
  text = text.replace(/\s+/g, ' ').trim()
  if (text.length > maxLen) {
    return `${text.slice(0, maxLen - 1).trimEnd()}…`
  }
  return text
}

export function normalizeHttpsUrl(raw: string): string | null {
  const trimmed = decodeHtmlEntities(raw.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')).trim()
  if (!trimmed) return null
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'https:') return null
    return parsed.toString()
  } catch {
    return null
  }
}

function stableShortHash(input: string): string {
  let h = 2166136261
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return (h >>> 0).toString(16).padStart(8, '0')
}

function extractFirstTagContent(block: string, tagNames: string[]): string {
  for (const tag of tagNames) {
    const re = new RegExp(`<(?:[\\w-]+:)?${tag}\\b[^>]*>([\\s\\S]*?)<\\/(?:[\\w-]+:)?${tag}>`, 'i')
    const match = block.match(re)
    if (match && match[1] != null) {
      return match[1]
    }
  }
  return ''
}

function extractAtomLink(block: string): string {
  // Prefer <link rel="alternate" href="https://..."/> or any <link href="https://..."/>
  const linkTags = block.match(/<(?:[\w-]+:)?link\b[^>]*>/gi) ?? []
  let fallbackHref = ''
  for (const tag of linkTags) {
    const hrefMatch = tag.match(/\bhref\s*=\s*["']([^"']+)["']/i)
    if (!hrefMatch) continue
    const href = hrefMatch[1]
    if (/\brel\s*=\s*["']alternate["']/i.test(tag)) {
      return href
    }
    if (!fallbackHref) fallbackHref = href
  }
  if (fallbackHref) return fallbackHref
  return extractFirstTagContent(block, ['link'])
}

function normalizeIsoTimestamp(raw: string, fallbackIso: string): string {
  const cleaned = stripHtmlToPlainText(raw, 80)
  if (!cleaned) return fallbackIso
  const parsed = Date.parse(cleaned)
  if (!Number.isNaN(parsed)) {
    return new Date(parsed).toISOString()
  }
  return fallbackIso
}

// ---------------------------------------------------------------------------
// Safe RSS 2.0 & Atom Parser
// ---------------------------------------------------------------------------

export interface ParseRssFeedMeta {
  feedId: string
  feedName: string
  region: IntelRegion
  fetchedAt?: string
  maxItems?: number
}

export function parseSafeRssAtomXml(
  xmlText: string,
  feedMeta: ParseRssFeedMeta
): IntelItemRecord[] {
  assertSafeXmlNoDtd(xmlText)

  const fetchedAt = feedMeta.fetchedAt ?? new Date().toISOString()
  const maxItems = feedMeta.maxItems ?? 50
  const items: IntelItemRecord[] = []
  const seenKeys = new Set<string>()

  const rssBlocks = xmlText.match(/<(?:[\w-]+:)?item\b[^>]*>[\s\S]*?<\/(?:[\w-]+:)?item>/gi) ?? []
  const atomBlocks =
    rssBlocks.length === 0
      ? (xmlText.match(/<(?:[\w-]+:)?entry\b[^>]*>[\s\S]*?<\/(?:[\w-]+:)?entry>/gi) ?? [])
      : []

  const blocks = rssBlocks.length > 0 ? rssBlocks : atomBlocks
  const isAtom = rssBlocks.length === 0 && atomBlocks.length > 0

  for (const block of blocks) {
    if (items.length >= maxItems) break

    const rawTitle = extractFirstTagContent(block, ['title'])
    const title = stripHtmlToPlainText(rawTitle, 200)
    if (!title) continue

    const rawLink = isAtom ? extractAtomLink(block) : extractFirstTagContent(block, ['link'])
    const linkUrl = normalizeHttpsUrl(rawLink)
    // Strict security rule: enforce https: links only
    if (!linkUrl) continue

    const rawSummary = extractFirstTagContent(block, [
      'description',
      'summary',
      'content',
      'encoded'
    ])
    const summaryText = stripHtmlToPlainText(rawSummary, 360)

    const rawDate = extractFirstTagContent(block, ['pubDate', 'published', 'updated', 'date'])
    const publishedAt = normalizeIsoTimestamp(rawDate, fetchedAt)

    const dedupKey = `${feedMeta.feedId}::${linkUrl}`
    if (seenKeys.has(dedupKey)) continue
    seenKeys.add(dedupKey)

    items.push({
      id: `intel-${stableShortHash(dedupKey)}`,
      feedId: feedMeta.feedId,
      feedName: feedMeta.feedName,
      region: feedMeta.region,
      title,
      summaryText,
      linkUrl,
      publishedAt,
      matchedSymbols: [],
      fetchedAt
    })
  }

  return items
}

// ---------------------------------------------------------------------------
// 100% Local Holding / Watchlist Keyword Matching
// ---------------------------------------------------------------------------

export interface LocalHoldingKeyword {
  symbol: string
  name?: string | null
  aliases?: string[]
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function containsCjk(text: string): boolean {
  return /[\u4e00-\u9fff]/.test(text)
}

function matchSingleKeyword(haystack: string, haystackLower: string, keyword: string): boolean {
  const trimmed = keyword.trim()
  if (!trimmed) return false
  if (containsCjk(trimmed)) {
    if (trimmed.length < 2) return false
    return haystack.includes(trimmed)
  }
  if (trimmed.length < 2) return false
  const escaped = escapeRegExp(trimmed.toLowerCase())
  const re = new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`, 'i')
  return re.test(haystackLower)
}

export function matchLocalHoldingKeywords(
  items: IntelItemRecord[],
  heldSymbolsAndNames: LocalHoldingKeyword[]
): IntelItemRecord[] {
  if (items.length === 0 || heldSymbolsAndNames.length === 0) {
    return items.map((item) => ({ ...item, matchedSymbols: [...item.matchedSymbols] }))
  }

  return items.map((item) => {
    const haystack = `${item.title} ${item.summaryText}`
    const haystackLower = haystack.toLowerCase()
    const matched = new Set<string>()

    for (const entry of heldSymbolsAndNames) {
      const canonical = entry.symbol.trim().toUpperCase()
      if (!canonical) continue

      const candidates: string[] = [canonical]
      // Strip exchange suffixes like .HK / .SH / .SZ / .US for matching
      const baseSym = canonical.replace(/\.(HK|SH|SZ|SS|US|OF)$/i, '')
      if (baseSym && baseSym !== canonical) candidates.push(baseSym)
      if (entry.name && entry.name.trim().length >= 2) {
        candidates.push(entry.name.trim())
      }
      if (entry.aliases) {
        for (const alias of entry.aliases) {
          if (alias.trim().length >= 2) candidates.push(alias.trim())
        }
      }

      for (const kw of candidates) {
        if (matchSingleKeyword(haystack, haystackLower, kw)) {
          matched.add(canonical)
          break
        }
      }
    }

    return {
      ...item,
      matchedSymbols: Array.from(matched)
    }
  })
}

// ---------------------------------------------------------------------------
// SEC 13F InfoTable XML Parser (XXE-proof, 13F-NT safe, 10,000 bps normalized)
// ---------------------------------------------------------------------------

const WELL_KNOWN_CUSIP_TO_TICKER: Record<string, string> = {
  '037833100': 'AAPL',
  '025816109': 'AXP',
  '060505104': 'BAC',
  '191216100': 'KO',
  '166764100': 'CVX',
  '674599105': 'OXY',
  '594918104': 'MSFT',
  '02079K305': 'GOOGL',
  '02079K107': 'GOOG',
  '023135106': 'AMZN',
  '67066G104': 'NVDA',
  '30303M102': 'META',
  '084670702': 'BRK.B',
  '78462F103': 'SPY',
  '464287200': 'IVV',
  '922908363': 'VOO',
  '722304102': 'PDD',
  '01609W102': 'BABA',
  '09857L108': 'BKNG',
  '500754106': 'KHC',
  '615369105': 'MCO'
}

export interface Sec13fParseMeta {
  cik: string
  filerName: string
  reportPeriod: string
  accessionNo?: string | null
  amendmentType?: string | null
  disclosedAt: string
  sourceUrl?: string | null
}

export interface Sec13fParseResult {
  isNoticeOnly: boolean
  weightScopeNote: string
  holdings: KolHoldingItem[]
  totalReportedValueThousands: number
}

function normalizeWeightsTo10000Bps(rawWeights: number[]): number[] {
  const total = rawWeights.reduce((acc, w) => acc + w, 0)
  if (total <= 0) return rawWeights.map(() => 0)

  const exact = rawWeights.map((w) => (w / total) * 10_000)
  const floored = exact.map((e) => Math.floor(e))
  let remainder = 10_000 - floored.reduce((acc, v) => acc + v, 0)

  const order = exact
    .map((e, idx) => ({ idx, frac: e - floored[idx] }))
    .sort((a, b) => b.frac - a.frac || a.idx - b.idx)

  for (let i = 0; i < remainder && i < order.length; i += 1) {
    floored[order[i].idx] += 1
  }
  return floored
}

export function parseSec13fInfoTableXml(
  xmlText: string,
  meta: Sec13fParseMeta,
  // The importer persists these notes. Keep their legacy representation by default.
  locale: AppLocale = 'zh-CN'
): Sec13fParseResult {
  assertSafeXmlNoDtd(xmlText)

  const amendmentUpper = (meta.amendmentType ?? '').toUpperCase()
  const formTypeTag = stripHtmlToPlainText(extractFirstTagContent(xmlText, ['formType', 'submissionType']), 40).toUpperCase()
  const isNoticeOnly =
    amendmentUpper.includes('13F-NT') || formTypeTag.includes('13F-NT')

  if (isNoticeOnly) {
    return {
      isNoticeOnly: true,
      weightScopeNote: tShared(locale, 'market:notice13f'),
      holdings: [],
      totalReportedValueThousands: 0
    }
  }

  const rowBlocks =
    xmlText.match(/<(?:[\w-]+:)?infoTable\b[^>]*>[\s\S]*?<\/(?:[\w-]+:)?infoTable>/gi) ?? []

  if (rowBlocks.length === 0) {
    return {
      isNoticeOnly: false,
      weightScopeNote: getSec13fWeightScopeNote(locale),
      holdings: [],
      totalReportedValueThousands: 0
    }
  }

  const aggregated = new Map<
    string,
    { symbol: string; name: string; cusip: string; value: number; hasOption: boolean }
  >()

  for (const block of rowBlocks) {
    const rawIssuer = stripHtmlToPlainText(extractFirstTagContent(block, ['nameOfIssuer']), 120)
    const rawCusip = stripHtmlToPlainText(extractFirstTagContent(block, ['cusip']), 20)
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '')
    const rawValueStr = stripHtmlToPlainText(extractFirstTagContent(block, ['value']), 40).replace(
      /,/g,
      ''
    )
    const putCall = stripHtmlToPlainText(extractFirstTagContent(block, ['putCall']), 20).toUpperCase()

    const numericVal = Number.parseFloat(rawValueStr)
    if (!rawIssuer || !Number.isFinite(numericVal) || numericVal <= 0) continue

    const key = rawCusip || rawIssuer.toUpperCase()
    const mappedSymbol =
      (rawCusip && WELL_KNOWN_CUSIP_TO_TICKER[rawCusip]) ||
      rawCusip ||
      rawIssuer.replace(/[^A-Za-z0-9.]/g, '').slice(0, 12).toUpperCase()

    const existing = aggregated.get(key)
    if (existing) {
      existing.value += numericVal
      if (putCall === 'PUT' || putCall === 'CALL') existing.hasOption = true
    } else {
      aggregated.set(key, {
        symbol: mappedSymbol,
        name: rawIssuer,
        cusip: rawCusip,
        value: numericVal,
        hasOption: putCall === 'PUT' || putCall === 'CALL'
      })
    }
  }

  const sorted = Array.from(aggregated.values()).sort((a, b) => b.value - a.value)
  const totalReportedValueThousands = sorted.reduce((acc, item) => acc + item.value, 0)
  const weightsBps = normalizeWeightsTo10000Bps(sorted.map((item) => item.value))

  const holdings: KolHoldingItem[] = sorted.map((item, idx) => ({
    symbol: item.symbol,
    name: item.name,
    market: 'US',
    cusip: item.cusip || null,
    weightBps: weightsBps[idx],
    changeKind: null,
    weightNote: item.hasOption ? tShared(locale, 'market:options13f') : null
  }))

  return {
    isNoticeOnly: false,
    weightScopeNote: getSec13fWeightScopeNote(locale),
    holdings,
    totalReportedValueThousands
  }
}

// ---------------------------------------------------------------------------
// Custom KOL Template Text Parser (CSV / TSV: symbol,name,weight_pct)
// ---------------------------------------------------------------------------

function inferMarketFromSymbol(symbol: string): Market | null {
  const s = symbol.trim().toUpperCase()
  if (/^\d{6}(\.(SH|SZ|SS))?$/.test(s)) {
    return s.startsWith('51') || s.startsWith('15') || s.startsWith('58') ? 'CN_ETF' : 'CN_A'
  }
  if (/^\d{5}(\.HK)?$/.test(s)) return 'HK'
  if (/^[A-Z]{1,6}(\.[A-Z])?$/.test(s)) return 'US'
  return null
}

export function parseCustomKolTemplateText(rawText: string): KolHoldingItem[] {
  const lines = rawText
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith('#'))

  if (lines.length === 0) return []

  const parsedRows: Array<{ symbol: string; name: string; weightPct: number }> = []

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    const delimiter = line.includes('\t') ? '\t' : line.includes(';') ? ';' : ','
    const cols = line.split(delimiter).map((c) => c.trim().replace(/^["']|["']$/g, ''))
    if (cols.length < 2) continue

    // Skip header row
    const firstLower = cols[0].toLowerCase()
    if (
      i === 0 &&
      (firstLower === 'symbol' ||
        firstLower === 'ticker' ||
        firstLower === '代码' ||
        firstLower === '标的')
    ) {
      continue
    }

    const symbol = cols[0].toUpperCase()
    const name = cols.length >= 3 ? cols[1] || symbol : symbol
    const rawWeight = cols.length >= 3 ? cols[2] : cols[1]
    const cleanedWeight = rawWeight.replace(/%/g, '').trim()
    const pct = Number.parseFloat(cleanedWeight)

    if (!symbol || !Number.isFinite(pct) || pct <= 0) continue
    parsedRows.push({ symbol, name, weightPct: pct })
  }

  if (parsedRows.length === 0) return []

  // Merge duplicate symbols
  const merged = new Map<string, { symbol: string; name: string; weightPct: number }>()
  for (const row of parsedRows) {
    const prev = merged.get(row.symbol)
    if (prev) {
      prev.weightPct += row.weightPct
    } else {
      merged.set(row.symbol, { ...row })
    }
  }

  const list = Array.from(merged.values()).sort((a, b) => b.weightPct - a.weightPct)
  const totalPct = list.reduce((acc, r) => acc + r.weightPct, 0)

  // If sum exceeds 100% or is within [99%, 101%], normalize cleanly to 10,000 bps;
  // otherwise keep exact declared bps (e.g., partial template with remaining cash)
  let weightsBps: number[]
  if (totalPct > 100 || (totalPct >= 99 && totalPct <= 101)) {
    weightsBps = normalizeWeightsTo10000Bps(list.map((r) => r.weightPct))
  } else {
    weightsBps = list.map((r) => Math.round(r.weightPct * 100))
  }

  return list.map((row, idx) => ({
    symbol: row.symbol,
    name: row.name,
    market: inferMarketFromSymbol(row.symbol),
    cusip: null,
    weightBps: weightsBps[idx],
    changeKind: null,
    weightNote: null
  }))
}

// ---------------------------------------------------------------------------
// Read-Only KOL Sandbox Simulation
// ---------------------------------------------------------------------------

export interface UserSimulationPosition {
  symbol: string
  name?: string
  valueBaseMinor: number
}

function nextWeekdayIso(isoDate: string): string {
  const m = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (!m) return isoDate
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])))
  d.setUTCDate(d.getUTCDate() + 1)
  while (d.getUTCDay() === 0 || d.getUTCDay() === 6) {
    d.setUTCDate(d.getUTCDate() + 1)
  }
  return d.toISOString().slice(0, 10)
}

function normalizeSymbolKey(symbol: string): string {
  return symbol
    .trim()
    .toUpperCase()
    .replace(/\.(HK|SH|SZ|SS|US|OF)$/i, '')
}

export function computeKolSimulation(
  kol: KolPortfolioRecord,
  userPositions: UserSimulationPosition[],
  input: KolSimulationInput,
  locale: AppLocale = getAppLocale()
): KolSimulationResult {
  const frozenBudgetBaseMinor = Math.max(0, Math.round(input.budgetBaseMinor))
  const frozenFeeBps = Math.max(0, Math.min(500, Math.round(input.feeBps ?? 10)))

  const startDateBasis: KolSimulationResult['startDateBasis'] =
    kol.sourceKind === 'sec_13f' ? 'post_disclosure_next_tradable' : 'local_import_time'

  const simulationStartDate =
    startDateBasis === 'post_disclosure_next_tradable'
      ? nextWeekdayIso(kol.disclosedAt)
      : input.asOfDate ?? kol.createdAt.slice(0, 10)

  // Aggregate user portfolio weights in bps
  const totalUserBaseMinor = userPositions.reduce(
    (acc, p) => acc + Math.max(0, p.valueBaseMinor),
    0
  )
  const userWeightMap = new Map<string, { symbol: string; name: string; weightBps: number }>()
  if (totalUserBaseMinor > 0) {
    for (const pos of userPositions) {
      if (pos.valueBaseMinor <= 0) continue
      const key = normalizeSymbolKey(pos.symbol)
      const bps = Math.round((pos.valueBaseMinor / totalUserBaseMinor) * 10_000)
      const existing = userWeightMap.get(key)
      if (existing) {
        existing.weightBps += bps
      } else {
        userWeightMap.set(key, {
          symbol: pos.symbol.toUpperCase(),
          name: pos.name ?? pos.symbol.toUpperCase(),
          weightBps: bps
        })
      }
    }
  }

  const unmappedOrNonTradable: string[] = []
  const kolMap = new Map<string, KolHoldingItem>()

  for (const h of kol.holdings) {
    if (h.changeKind === 'sold_out' || h.weightBps <= 0) {
      unmappedOrNonTradable.push(`${h.symbol} (${h.name})`)
      continue
    }
    const key = normalizeSymbolKey(h.symbol)
    if (!key) {
      unmappedOrNonTradable.push(h.name)
      continue
    }
    const prev = kolMap.get(key)
    if (prev) {
      kolMap.set(key, { ...prev, weightBps: prev.weightBps + h.weightBps })
    } else {
      kolMap.set(key, h)
    }
  }

  // Union of KOL and user symbols
  const allKeys = new Set<string>([...kolMap.keys(), ...userWeightMap.keys()])
  let overlapWithUserBps = 0
  const comparisonRows: KolSimulationComparisonRow[] = []

  for (const key of allKeys) {
    const kolItem = kolMap.get(key)
    const userItem = userWeightMap.get(key)
    const kolWeightBps = kolItem?.weightBps ?? 0
    const userWeightBps = userItem?.weightBps ?? 0
    overlapWithUserBps += Math.min(kolWeightBps, userWeightBps)

    const simulatedAllocBaseMinor = Math.round((frozenBudgetBaseMinor * kolWeightBps) / 10_000)
    const simulatedEstFeeMinor = Math.round((simulatedAllocBaseMinor * frozenFeeBps) / 10_000)

    comparisonRows.push({
      symbol: kolItem?.symbol ?? userItem?.symbol ?? key,
      name: kolItem?.name ?? userItem?.name ?? key,
      kolWeightBps,
      userWeightBps,
      diffBps: kolWeightBps - userWeightBps,
      simulatedAllocBaseMinor,
      simulatedEstFeeMinor
    })
  }

  comparisonRows.sort((a, b) => b.kolWeightBps - a.kolWeightBps || b.userWeightBps - a.userWeightBps)

  const note =
    startDateBasis === 'post_disclosure_next_tradable'
      ? tShared(locale, 'market:filingSimulation', { date: kol.disclosedAt, start: simulationStartDate })
      : tShared(locale, 'market:localSimulation', { start: simulationStartDate })

  return {
    kolPortfolioId: kol.id,
    kolName: kol.name,
    disclaimer: getIntelDisclaimer(locale),
    simulationStartDate,
    startDateBasis,
    frozenBudgetBaseMinor,
    frozenFeeBps,
    overlapWithUserBps,
    comparisonRows,
    unmappedOrNonTradable,
    note
  }
}

export function createBuiltinIntelFeedRecords(
  createdAtIso: string,
  locale: AppLocale = getAppLocale()
): IntelFeedSourceRecord[] {
  return getBuiltinIntelFeeds(locale).map((def) => ({
    id: def.id,
    name: def.name,
    url: def.url,
    kind: def.kind,
    region: def.region,
    licenseNote: def.licenseNote,
    isBuiltin: true,
    enabled: true,
    etag: null,
    lastModified: null,
    lastSuccessAt: null,
    pausedUntil: null,
    lastError: null,
    createdAt: createdAtIso
  }))
}
