// Read-Only Polymarket Prediction Market Service (Round 5/6).
// Strictly routes all outbound requests through `MarketIntelPolicy` (`gamma-api.polymarket.com`
// and `clob.polymarket.com`).
// Strictly read-only: ZERO wallet connection, ZERO order signing, ZERO trade execution.
//
// Round 6 Hardening (R6-10, R6-11):
// - Strictly filters `closed === true || active === false` on BOTH multi-outcome AND single-market events.
// - Extracts exact `'Yes'` outcome index & matching `clobTokenIds` even when `['No', 'Yes']` is reversed.
// - Filters non-finance sports/entertainment out of the Finance Hot tab.
// - Provides deterministic offline Chinese title/outcome templates preserving exact English (`questionEn`, `questionZh`).
// - Fetches bookmarked event IDs independently by ID so bookmarks falling off Hot still render cleanly.

import {
  createCredibilityMetadata,
  createUnavailableCredibility,
  type DataCredibilityMetadata
} from '../../../shared/engine/dataCredibility'
import { APP_USER_AGENT } from '../../appVersion'
import { createPolicyScopedFetch, type PolicyFetchFn } from '../sync/NetworkPolicies'

export const POLYMARKET_GAMMA_BASE = 'https://gamma-api.polymarket.com' as const
export const POLYMARKET_CLOB_BASE = 'https://clob.polymarket.com' as const
export const POLYMARKET_MAX_HISTORY_OUTCOMES = 4 as const

export type PredictionMarketCategory = 'hot' | 'us_economy' | 'stocks_companies' | 'tech'
export type PredictionPriceHistoryRange = '1D' | '1W' | '1M' | 'ALL'

export interface PredictionMarketOutcomeView {
  tokenId: string | null
  label: string
  labelZh?: string
  /** Implied probability in basis points (0..10000; 6250 = 62.50%). */
  probabilityBps: number
  priceUsd: number
  /** 24-hour probability shift in basis points (null when upstream omits delta). */
  change24hBps: number | null
}

export interface PredictionMarketEventView {
  id: string
  slug: string
  /** Original English question (kept for backwards compatibility; equals `questionEn`). */
  question: string
  questionEn: string
  questionZh: string
  category: PredictionMarketCategory
  endDateIso: string | null
  /** Deterministic UTC+8 Beijing deadline string (e.g. '2026-12-31 08:00 (CST/UTC+8)'). */
  deadlineBeijing: string | null
  outcomes: PredictionMarketOutcomeView[]
  volume24hUsd: number | null
  totalVolumeUsd: number | null
  liquidityUsd: number | null
  marketUrl: string
  isBookmarked: boolean
  credibility: DataCredibilityMetadata
}

export interface PredictionMarketFeedResult {
  category: PredictionMarketCategory
  events: PredictionMarketEventView[]
  bookmarkedCount: number
  retryable: boolean
  credibility: DataCredibilityMetadata
}

export interface PredictionPricePoint {
  timestampUnix: number
  timestampIso: string
  probabilityBps: number
  priceUsd: number
}

export interface PredictionOutcomeHistorySeries {
  tokenId: string
  label: string
  points: PredictionPricePoint[]
  latestProbabilityBps: number | null
  periodChangeBps: number | null
  credibility: DataCredibilityMetadata
}

export interface PredictionEventHistoryResult {
  eventId: string
  range: PredictionPriceHistoryRange
  series: PredictionOutcomeHistorySeries[]
  retryable: boolean
  credibility: DataCredibilityMetadata
}

export interface PredictionMarketServiceOptions {
  fetchFn?: PolicyFetchFn
  nowProvider?: () => Date
  timeoutMs?: number
  initialBookmarks?: readonly string[]
}

const CATEGORY_TAG_SLUGS: Readonly<Record<PredictionMarketCategory, readonly string[]>> = {
  hot: [],
  us_economy: ['economy', 'fed', 'macro', 'economics', 'finance', 'inflation'],
  stocks_companies: ['stocks', 'business', 'earnings', 'companies', 'finance'],
  tech: ['tech', 'ai', 'technology', 'semiconductors', 'science']
}

const CATEGORY_KEYWORDS: Readonly<Record<Exclude<PredictionMarketCategory, 'hot'>, readonly string[]>> = {
  us_economy: ['fed', 'fomc', 'cpi', 'inflation', 'recession', 'gdp', 'rate cut', 'interest rate', 'payroll', 'treasury', 'tariff', 'federal reserve'],
  stocks_companies: ['stock', 's&p', 'nasdaq', 'earnings', 'ipo', 'market cap', 'apple', 'nvidia', 'tesla', 'amazon', 'microsoft', 'meta', 'alphabet', 'berkshire', 'largest company'],
  tech: ['ai', 'openai', 'anthropic', 'nvidia', 'chip', 'semiconductor', 'quantum', 'spacex', 'starship', 'robot', 'iphone', 'llm', 'gpu', 'deepseek', 'gemini']
}

const SPORTS_OR_ENTERTAINMENT_TAG_SLUGS: ReadonlySet<string> = new Set([
  'sports',
  'nba',
  'nfl',
  'mlb',
  'nhl',
  'soccer',
  'football',
  'basketball',
  'tennis',
  'golf',
  'ufc',
  'mma',
  'boxing',
  'f1',
  'formula-1',
  'cricket',
  'esports',
  'pop-culture',
  'entertainment',
  'music',
  'movies',
  'awards',
  'oscars',
  'grammys',
  'celebrities',
  'tv'
])

const SPORTS_OR_ENTERTAINMENT_REGEX =
  /\b(nba|nfl|mlb|nhl|ncaa|ufc|mma|fifa|uefa|premier league|champions league|la liga|serie a|bundesliga|world cup|super bowl|stanley cup|world series|wimbledon|us open tennis|grand slam|playoffs|mvp|finals|oscar|oscars|grammy|grammys|emmy|box office|album|taylor swift|eurovision|bachelor|survivor)\b|\bvs\.?\b/i

const RANGE_TO_CLOB_INTERVAL: Readonly<Record<PredictionPriceHistoryRange, { interval: string; fidelity: number }>> = {
  '1D': { interval: '1d', fidelity: 15 },
  '1W': { interval: '1w', fidelity: 60 },
  '1M': { interval: '1m', fidelity: 360 },
  ALL: { interval: 'max', fidelity: 1440 }
}

/**
 * Formats an ISO timestamp deterministically in UTC+8 (Asia/Shanghai / Beijing time)
 * without depending on OS local timezone.
 */
export function formatUtcIsoToBeijingDeadline(isoTimestamp: string | null | undefined): string | null {
  if (!isoTimestamp) return null
  const ms = Date.parse(isoTimestamp)
  if (!Number.isFinite(ms)) return null
  const shifted = new Date(ms + 8 * 60 * 60 * 1000)
  const yyyy = shifted.getUTCFullYear()
  const mm = String(shifted.getUTCMonth() + 1).padStart(2, '0')
  const dd = String(shifted.getUTCDate()).padStart(2, '0')
  const hh = String(shifted.getUTCHours()).padStart(2, '0')
  const min = String(shifted.getUTCMinutes()).padStart(2, '0')
  return `${yyyy}-${mm}-${dd} ${hh}:${min} (CST/UTC+8)`
}

/**
 * Deterministic offline Chinese translator for common Fed/macro/US-equity/tech Polymarket questions,
 * always preserving the authentic English title alongside it in `questionEn`.
 */
export function translatePolymarketQuestionToZh(questionEn: string): string {
  const q = questionEn.trim()
  if (!q) return ''
  const lower = q.toLowerCase()

  const fedMeetingMatch = q.match(/fed\s+decision\s+in\s+([A-Za-z]+)(?:\s+(20\d{2}))?/i)
  if (fedMeetingMatch) {
    return `美联储 ${fedMeetingMatch[2] ? `${fedMeetingMatch[2]}年` : ''}${fedMeetingMatch[1]} 议息会议利率决议`
  }
  const rateCutsYear = q.match(/how many fed rate cuts in (20\d{2})/i)
  if (rateCutsYear) {
    return `美联储 ${rateCutsYear[1]} 年全年降息次数预测`
  }
  if (/fed.*(rate cut|cut interest rates|cut rates)/i.test(q)) {
    return `美联储降息预期：${q}`
  }
  if (/us recession|recession in (20\d{2})/i.test(lower)) {
    const yr = q.match(/(20\d{2})/)?.[1]
    return yr ? `美国 ${yr} 年是否陷入经济衰退` : `美国经济衰退概率预测`
  }
  if (/cpi|inflation/i.test(lower)) {
    return `美国 CPI / 通胀数据预测：${q}`
  }
  if (/tariff/i.test(lower)) {
    return `关税与贸易政策预测：${q}`
  }
  if (/largest company.*market cap/i.test(lower)) {
    return `全球最高市值公司预测：${q}`
  }
  if (/s&p 500|spx/i.test(lower)) {
    return `标普500指数走势预测：${q}`
  }
  if (/nasdaq|ndx/i.test(lower)) {
    return `纳斯达克指数走势预测：${q}`
  }
  if (/nvidia|nvda/i.test(lower)) {
    return `英伟达 (NVDA) 市场预期：${q}`
  }
  if (/apple|aapl/i.test(lower)) {
    return `苹果 (AAPL) 市场预期：${q}`
  }
  if (/tesla|tsla/i.test(lower)) {
    return `特斯拉 (TSLA) 市场预期：${q}`
  }
  if (/bitcoin|btc/i.test(lower)) {
    return `比特币 (BTC) 价格预测：${q}`
  }
  if (/gold/i.test(lower)) {
    return `黄金价格走势预测：${q}`
  }
  if (/artificial intelligence|\bai\b|llm|ai model|semiconductor|gpu/i.test(lower)) {
    return `AI 行业前沿预测：${q}`
  }
  return q
}

export function translatePolymarketOutcomeToZh(label: string): string {
  const clean = label.trim()
  const lower = clean.toLowerCase()
  if (lower === 'yes') return '是 (Yes)'
  if (lower === 'no') return '否 (No)'
  if (/no change|unchanged|hold/i.test(lower)) return '维持利率不变'
  const bpsCut = clean.match(/(\d+)\s*\+?\s*bps?\s*(cut|decrease)/i)
  if (bpsCut) return `降息 ${bpsCut[1]} 基点`
  const bpsHike = clean.match(/(\d+)\s*\+?\s*bps?\s*(hike|increase)/i)
  if (bpsHike) return `加息 ${bpsHike[1]} 基点`
  return clean
}

function isSportsOrEntertainmentEvent(title: string, tagSlugs: readonly string[]): boolean {
  if (tagSlugs.some((slug) => SPORTS_OR_ENTERTAINMENT_TAG_SLUGS.has(slug))) {
    return true
  }
  return SPORTS_OR_ENTERTAINMENT_REGEX.test(title)
}

function parseJsonStringArray(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.map((x) => String(x)).filter((s) => s.length > 0)
  }
  if (typeof raw === 'string' && raw.trim().startsWith('[')) {
    try {
      const parsed = JSON.parse(raw)
      if (Array.isArray(parsed)) {
        return parsed.map((x) => String(x)).filter((s) => s.length > 0)
      }
    } catch {
      return []
    }
  }
  return []
}

function toFiniteNumber(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw
  if (typeof raw === 'string' && raw.trim().length > 0) {
    const n = Number.parseFloat(raw)
    if (Number.isFinite(n)) return n
  }
  return null
}

function classifyPolymarketCategory(
  title: string,
  tags: readonly string[],
  requestedCategory: PredictionMarketCategory
): PredictionMarketCategory {
  if (requestedCategory !== 'hot') return requestedCategory
  const lowerTags = tags.map((t) => t.toLowerCase())
  const lowerTitle = title.toLowerCase()

  for (const cat of ['us_economy', 'stocks_companies', 'tech'] as const) {
    if (CATEGORY_TAG_SLUGS[cat].some((slug) => lowerTags.includes(slug))) {
      return cat
    }
    if (CATEGORY_KEYWORDS[cat].some((kw) => lowerTitle.includes(kw))) {
      return cat
    }
  }
  return 'hot'
}

interface RawGammaMarket {
  id?: string | number
  question?: string
  groupItemTitle?: string
  slug?: string
  outcomes?: unknown
  outcomePrices?: unknown
  clobTokenIds?: unknown
  oneDayPriceChange?: unknown
  volume24hr?: unknown
  volumeNum?: unknown
  volume?: unknown
  liquidityNum?: unknown
  liquidity?: unknown
  endDate?: string
  endDateIso?: string
  active?: boolean
  closed?: boolean
}

interface RawGammaEvent {
  id?: string | number
  slug?: string
  title?: string
  endDate?: string
  active?: boolean
  closed?: boolean
  volume24hr?: unknown
  volume?: unknown
  liquidity?: unknown
  tags?: Array<{ slug?: string; label?: string }>
  markets?: RawGammaMarket[]
  outcomes?: unknown
  outcomePrices?: unknown
  clobTokenIds?: unknown
  oneDayPriceChange?: unknown
}

/**
 * Pure extractor for Polymarket outcomes (R6-10, R6-11):
 * - Filters `closed === true || active === false` on BOTH multi-outcome AND single-market events.
 * - Matches the exact `'Yes'` index (even when outcomes are reversed `['No', 'Yes']`) for both price AND `clobTokenIds`!
 */
export function extractOutcomesFromEvent(raw: RawGammaEvent): PredictionMarketOutcomeView[] {
  if (raw.closed === true || raw.active === false) {
    return []
  }

  const outcomes: PredictionMarketOutcomeView[] = []

  if (Array.isArray(raw.markets) && raw.markets.length > 1) {
    // Multi-outcome event: skip any closed or inactive sub-market (R6-10)
    for (const m of raw.markets) {
      if (m.closed === true || m.active === false) continue
      const names = parseJsonStringArray(m.outcomes)
      const prices = parseJsonStringArray(m.outcomePrices)
      const tokenIds = parseJsonStringArray(m.clobTokenIds)
      const exactYesIdx = names.findIndex((n) => n.trim().toLowerCase() === 'yes')
      const yesIdx = exactYesIdx >= 0 ? exactYesIdx : 0
      const priceUsd = toFiniteNumber(prices[yesIdx])
      if (priceUsd === null || priceUsd < 0 || priceUsd > 1.0001) continue
      const clampedPrice = Math.max(0, Math.min(1, priceUsd))
      const deltaRaw = toFiniteNumber(m.oneDayPriceChange)
      const label = (m.groupItemTitle || m.question || names[yesIdx] || 'Outcome').trim()
      outcomes.push({
        tokenId: tokenIds[yesIdx] ?? null,
        label,
        labelZh: translatePolymarketOutcomeToZh(label),
        probabilityBps: Math.round(clampedPrice * 10_000),
        priceUsd: Math.round(clampedPrice * 10_000) / 10_000,
        change24hBps: deltaRaw !== null ? Math.round(deltaRaw * 10_000) : null
      })
    }
  } else {
    // Binary or single-market event: strictly honor closed/active flags on the single market too (R6-10)!
    const singleMarket = Array.isArray(raw.markets) && raw.markets.length === 1 ? raw.markets[0] : null
    if (singleMarket && (singleMarket.closed === true || singleMarket.active === false)) {
      return []
    }
    const source = singleMarket ?? raw
    const names = parseJsonStringArray(source.outcomes)
    const prices = parseJsonStringArray(source.outcomePrices)
    const tokenIds = parseJsonStringArray(source.clobTokenIds)
    const deltaRaw = toFiniteNumber(source.oneDayPriceChange)
    const exactYesIdx = names.findIndex((n) => n.trim().toLowerCase() === 'yes')
    const anchorIdx = exactYesIdx >= 0 ? exactYesIdx : 0

    for (let i = 0; i < names.length && i < prices.length; i += 1) {
      const priceUsd = toFiniteNumber(prices[i])
      if (priceUsd === null || priceUsd < 0 || priceUsd > 1.0001) continue
      const clampedPrice = Math.max(0, Math.min(1, priceUsd))
      const signedDelta =
        deltaRaw !== null
          ? i === anchorIdx
            ? Math.round(deltaRaw * 10_000)
            : Math.round(-deltaRaw * 10_000)
          : null
      const label = names[i].trim()
      outcomes.push({
        tokenId: tokenIds[i] ?? null,
        label,
        labelZh: translatePolymarketOutcomeToZh(label),
        probabilityBps: Math.round(clampedPrice * 10_000),
        priceUsd: Math.round(clampedPrice * 10_000) / 10_000,
        change24hBps: signedDelta
      })
    }
  }

  return outcomes
    .sort((a, b) => b.probabilityBps - a.probabilityBps || a.label.localeCompare(b.label))
    .slice(0, 8)
}

export class PredictionMarketService {
  private readonly scopedFetch: PolicyFetchFn
  private readonly nowProvider: () => Date
  private readonly timeoutMs: number
  private readonly bookmarks: Set<string>

  constructor(options: PredictionMarketServiceOptions = {}) {
    this.scopedFetch = createPolicyScopedFetch('MarketIntelPolicy', options.fetchFn)
    this.nowProvider = options.nowProvider ?? (() => new Date())
    this.timeoutMs = Math.max(1_000, Math.min(30_000, options.timeoutMs ?? 10_000))
    this.bookmarks = new Set((options.initialBookmarks ?? []).map((id) => id.trim()).filter(Boolean))
  }

  public listBookmarkedIds(): string[] {
    return Array.from(this.bookmarks).sort()
  }

  public toggleBookmark(eventId: string): boolean {
    const clean = eventId.trim()
    if (!clean) return false
    if (this.bookmarks.has(clean)) {
      this.bookmarks.delete(clean)
      return false
    }
    this.bookmarks.add(clean)
    return true
  }

  public isBookmarked(eventId: string): boolean {
    return this.bookmarks.has(eventId.trim())
  }

  private async fetchJson<T>(url: string, signal?: AbortSignal): Promise<T> {
    const controller = new AbortController()
    const onAbort = (): void => controller.abort()
    signal?.addEventListener('abort', onAbort, { once: true })
    const timer = setTimeout(() => controller.abort(), this.timeoutMs)
    try {
      const res = await this.scopedFetch(url, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'User-Agent': APP_USER_AGENT
        },
        signal: controller.signal
      })
      if (!res.ok) {
        throw new Error(`Polymarket upstream HTTP ${res.status}`)
      }
      return (await res.json()) as T
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
  }

  private mapRawEvent(
    raw: RawGammaEvent,
    requestedCategory: PredictionMarketCategory,
    fetchedAt: string,
    options?: { skipCategoryFilter?: boolean }
  ): PredictionMarketEventView | null {
    if (raw.closed === true || raw.active === false) return null
    const id = String(raw.id ?? raw.slug ?? '').trim()
    const slug = String(raw.slug ?? id).trim()
    const questionEn = String(raw.title ?? raw.markets?.[0]?.question ?? '').trim()
    if (!id || !slug || !questionEn) return null

    const outcomes = extractOutcomesFromEvent(raw)
    if (outcomes.length === 0) return null

    const tagSlugs = (raw.tags ?? []).map((t) => (t.slug || t.label || '').toLowerCase()).filter(Boolean)

    if (!options?.skipCategoryFilter) {
      // Filter sports & entertainment out of Finance Hot tab
      if (requestedCategory === 'hot' && isSportsOrEntertainmentEvent(questionEn, tagSlugs)) {
        return null
      }
      if (requestedCategory !== 'hot') {
        const lowerQ = questionEn.toLowerCase()
        const matchesTag = CATEGORY_TAG_SLUGS[requestedCategory].some((s) => tagSlugs.includes(s))
        const matchesKw = CATEGORY_KEYWORDS[requestedCategory].some((kw) => lowerQ.includes(kw))
        if (tagSlugs.length > 0 && !matchesTag && !matchesKw) return null
      }
    }

    const resolvedCat = classifyPolymarketCategory(questionEn, tagSlugs, requestedCategory)
    const endDateIso = raw.endDate ?? raw.markets?.[0]?.endDate ?? raw.markets?.[0]?.endDateIso ?? null
    const marketUrl = `https://polymarket.com/event/${encodeURIComponent(slug)}`
    const isBookmarked = this.bookmarks.has(id) || this.bookmarks.has(slug)

    return {
      id,
      slug,
      question: questionEn,
      questionEn,
      questionZh: translatePolymarketQuestionToZh(questionEn),
      category: resolvedCat,
      endDateIso,
      deadlineBeijing: formatUtcIsoToBeijingDeadline(endDateIso),
      outcomes,
      volume24hUsd: toFiniteNumber(raw.volume24hr ?? raw.markets?.[0]?.volume24hr),
      totalVolumeUsd: toFiniteNumber(raw.volume ?? raw.markets?.[0]?.volumeNum ?? raw.markets?.[0]?.volume),
      liquidityUsd: toFiniteNumber(raw.liquidity ?? raw.markets?.[0]?.liquidityNum ?? raw.markets?.[0]?.liquidity),
      marketUrl,
      isBookmarked,
      credibility: createCredibilityMetadata({
        source: 'polymarket_gamma_public',
        sourceUrl: marketUrl,
        fetchedAt,
        observedAt: fetchedAt,
        dataQuality: 'REALTIME_ESTIMATE',
        currency: 'USD',
        methodology: 'polymarket-read-only-orderbook-mid'
      })
    }
  }

  /**
   * Fetches individual bookmarked events independently by event ID so bookmarked markets
   * that fall out of the top Hot list remain accessible!
   */
  public async fetchBookmarkedEventsByIds(
    eventIds: readonly string[],
    options?: { signal?: AbortSignal }
  ): Promise<PredictionMarketEventView[]> {
    const fetchedAt = this.nowProvider().toISOString()
    const cleanIds = Array.from(new Set(eventIds.map((id) => id.trim()).filter(Boolean))).slice(0, 25)
    if (cleanIds.length === 0) return []

    const resolved: PredictionMarketEventView[] = []
    await Promise.all(
      cleanIds.map(async (id) => {
        try {
          const url = `${POLYMARKET_GAMMA_BASE}/events?id=${encodeURIComponent(id)}`
          const payload = await this.fetchJson<unknown>(url, options?.signal)
          const rows: RawGammaEvent[] = Array.isArray(payload)
            ? (payload as RawGammaEvent[])
            : payload && typeof payload === 'object'
              ? [payload as RawGammaEvent]
              : []
          for (const raw of rows) {
            const rawId = String(raw.id ?? '').trim()
            const rawSlug = String(raw.slug ?? '').trim()
            if (rawId !== id && rawSlug !== id) continue
            const mapped = this.mapRawEvent(raw, 'hot', fetchedAt, { skipCategoryFilter: true })
            if (mapped) {
              resolved.push({ ...mapped, isBookmarked: true })
              break
            }
          }
        } catch {
          // Non-fatal for individual stale/deleted bookmark IDs
        }
      })
    )
    return resolved
  }

  /**
   * Fetches read-only Polymarket events for one of the 4 categories (`hot`, `us_economy`,
   * `stocks_companies`, `tech`). Returns honest `UNAVAILABLE` on upstream/network failure.
   */
  public async fetchEventsByCategory(
    category: PredictionMarketCategory,
    options?: { limit?: number; bookmarkedOnly?: boolean; signal?: AbortSignal }
  ): Promise<PredictionMarketFeedResult> {
    const fetchedAt = this.nowProvider().toISOString()
    const limit = Math.max(1, Math.min(50, Math.trunc(options?.limit ?? 20)))

    const params = new URLSearchParams({
      active: 'true',
      closed: 'false',
      order: 'volume24hr',
      ascending: 'false',
      limit: String(category === 'hot' ? Math.min(60, limit * 2) : Math.min(60, limit * 3))
    })
    const primaryTag = CATEGORY_TAG_SLUGS[category][0]
    if (primaryTag) {
      params.set('tag_slug', primaryTag)
    }

    const requestUrl = `${POLYMARKET_GAMMA_BASE}/events?${params.toString()}`

    try {
      const payload = await this.fetchJson<unknown>(requestUrl, options?.signal)
      const rawList: RawGammaEvent[] = Array.isArray(payload)
        ? (payload as RawGammaEvent[])
        : payload && typeof payload === 'object' && Array.isArray((payload as { data?: unknown }).data)
          ? ((payload as { data: RawGammaEvent[] }).data)
          : []

      const events: PredictionMarketEventView[] = []
      const seenIds = new Set<string>()
      for (const raw of rawList) {
        const mapped = this.mapRawEvent(raw, category, fetchedAt)
        if (!mapped) continue
        if (options?.bookmarkedOnly && !mapped.isBookmarked) continue
        if (seenIds.has(mapped.id)) continue
        seenIds.add(mapped.id)
        events.push(mapped)
        if (events.length >= limit) break
      }

      // If `bookmarkedOnly` requested, independently fetch any bookmarked IDs missing from the Hot feed!
      if (options?.bookmarkedOnly && this.bookmarks.size > 0) {
        const missingBookmarkIds = Array.from(this.bookmarks).filter((bid) => !seenIds.has(bid))
        if (missingBookmarkIds.length > 0) {
          const extraBookmarks = await this.fetchBookmarkedEventsByIds(missingBookmarkIds, {
            signal: options?.signal
          })
          for (const ev of extraBookmarks) {
            if (!seenIds.has(ev.id) && events.length < limit) {
              seenIds.add(ev.id)
              events.push(ev)
            }
          }
        }
      }

      const bookmarkedCount = events.filter((e) => e.isBookmarked).length

      if (events.length === 0) {
        return {
          category,
          events: [],
          bookmarkedCount: 0,
          retryable: !options?.bookmarkedOnly,
          credibility: createUnavailableCredibility({
            source: 'polymarket_gamma_public',
            sourceUrl: requestUrl,
            fetchedAt,
            reasonCode: 'NO_ACTIVE_EVENTS',
            reasonZh: '当前分类暂无活跃预测市场事件，可稍后重试',
            reasonEn: 'No active prediction market events found for this category; retry later'
          })
        }
      }

      return {
        category,
        events,
        bookmarkedCount,
        retryable: false,
        credibility: createCredibilityMetadata({
          source: 'polymarket_gamma_public',
          sourceUrl: requestUrl,
          fetchedAt,
          observedAt: fetchedAt,
          dataQuality: 'REALTIME_ESTIMATE',
          currency: 'USD',
          methodology: 'polymarket-gamma-read-only-v1'
        })
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      return {
        category,
        events: [],
        bookmarkedCount: 0,
        retryable: true,
        credibility: createUnavailableCredibility({
          source: 'polymarket_gamma_public',
          sourceUrl: requestUrl,
          fetchedAt,
          reasonCode: 'UPSTREAM_UNAVAILABLE',
          reasonZh: `预测市场公开接口暂不可用，请检查网络后重试（${msg}）`,
          reasonEn: `Prediction market public endpoint unavailable; please retry (${msg})`
        })
      }
    }
  }

  /**
   * Fetches CLOB price history (`1D | 1W | 1M | ALL`) for 1..4 selectable outcomes of an event.
   */
  public async fetchEventPriceHistory(input: {
    eventId: string
    range: PredictionPriceHistoryRange
    outcomes: ReadonlyArray<{ tokenId: string; label: string }>
    signal?: AbortSignal
  }): Promise<PredictionEventHistoryResult> {
    const fetchedAt = this.nowProvider().toISOString()
    const selected = input.outcomes
      .filter((o) => o.tokenId.trim().length > 0)
      .slice(0, POLYMARKET_MAX_HISTORY_OUTCOMES)

    if (selected.length === 0) {
      return {
        eventId: input.eventId,
        range: input.range,
        series: [],
        retryable: false,
        credibility: createUnavailableCredibility({
          source: 'polymarket_clob_public',
          fetchedAt,
          reasonCode: 'MISSING_OUTCOME_TOKENS',
          reasonZh: '缺少可查询历史概率的选项 Token ID',
          reasonEn: 'No outcome CLOB token IDs available for price history'
        })
      }
    }

    const cfg = RANGE_TO_CLOB_INTERVAL[input.range]
    const series: PredictionOutcomeHistorySeries[] = []
    let succeeded = 0

    for (const outcome of selected) {
      const url = `${POLYMARKET_CLOB_BASE}/prices-history?market=${encodeURIComponent(outcome.tokenId)}&interval=${cfg.interval}&fidelity=${cfg.fidelity}`
      try {
        const raw = await this.fetchJson<{ history?: Array<{ t?: number; p?: number | string }> }>(
          url,
          input.signal
        )
        const points: PredictionPricePoint[] = []
        for (const pt of raw.history ?? []) {
          const ts = toFiniteNumber(pt.t)
          const price = toFiniteNumber(pt.p)
          if (ts === null || price === null || price < 0 || price > 1.0001) continue
          const clamped = Math.max(0, Math.min(1, price))
          points.push({
            timestampUnix: Math.trunc(ts),
            timestampIso: new Date(Math.trunc(ts) * 1000).toISOString(),
            probabilityBps: Math.round(clamped * 10_000),
            priceUsd: Math.round(clamped * 10_000) / 10_000
          })
        }
        points.sort((a, b) => a.timestampUnix - b.timestampUnix)

        const first = points[0] ?? null
        const last = points[points.length - 1] ?? null
        const periodChangeBps =
          first && last ? last.probabilityBps - first.probabilityBps : null

        if (points.length > 0) succeeded += 1

        series.push({
          tokenId: outcome.tokenId,
          label: outcome.label,
          points,
          latestProbabilityBps: last?.probabilityBps ?? null,
          periodChangeBps,
          credibility:
            points.length > 0
              ? createCredibilityMetadata({
                  source: 'polymarket_clob_public',
                  sourceUrl: url,
                  fetchedAt,
                  observedAt: last?.timestampIso ?? fetchedAt,
                  dataQuality: 'CONFIRMED',
                  currency: 'USD',
                  methodology: 'polymarket-clob-prices-history'
                })
              : createUnavailableCredibility({
                  source: 'polymarket_clob_public',
                  sourceUrl: url,
                  fetchedAt,
                  reasonCode: 'EMPTY_HISTORY',
                  reasonZh: '该时间区间暂无历史成交概率点',
                  reasonEn: 'No historical price points returned for this interval'
                })
        })
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        series.push({
          tokenId: outcome.tokenId,
          label: outcome.label,
          points: [],
          latestProbabilityBps: null,
          periodChangeBps: null,
          credibility: createUnavailableCredibility({
            source: 'polymarket_clob_public',
            sourceUrl: url,
            fetchedAt,
            reasonCode: 'HISTORY_FETCH_FAILED',
            reasonZh: `获取历史概率走势失败，请稍后重试（${msg}）`,
            reasonEn: `Failed to fetch outcome price history; retry later (${msg})`
          })
        })
      }
    }

    if (succeeded === 0) {
      return {
        eventId: input.eventId,
        range: input.range,
        series,
        retryable: true,
        credibility: createUnavailableCredibility({
          source: 'polymarket_clob_public',
          fetchedAt,
          reasonCode: 'ALL_OUTCOMES_UNAVAILABLE',
          reasonZh: '无法获取预测市场历史概率走势，请检查网络后重试',
          reasonEn: 'Unable to load prediction market price history; please retry'
        })
      }
    }

    return {
      eventId: input.eventId,
      range: input.range,
      series,
      retryable: succeeded < selected.length,
      credibility: createCredibilityMetadata({
        source: 'polymarket_clob_public',
        fetchedAt,
        observedAt: fetchedAt,
        dataQuality: succeeded === selected.length ? 'CONFIRMED' : 'PARTIAL',
        currency: 'USD',
        methodology: 'polymarket-clob-prices-history'
      })
    }
  }
}
