// Reddit & X Social Channel Sentiment + US Stock Sentiment Leaderboard Service
// (Round 5 Batches 3-5 Foundation).
// Strictly routes all outbound calls through `MarketIntelPolicy`.
//
// Channel Strategy (Honest Provenance — ZERO Fabricated Scores):
// - Priority 1 (Zero-key public): ApeWisdom Reddit/WSB trending aggregation, Stocktwits public
//   trending/sentiment streams, and public Reddit JSON feeds.
// - Optional User-Configured Credentials: User-supplied Reddit OAuth access token or X API v2
//   Bearer Token (strictly in-memory/caller-provided, NEVER logged, NEVER persisted in Git).
// - Per-channel explicit status: `AVAILABLE | KEY_REQUIRED | RATE_LIMITED | UNAVAILABLE`
//   with sample size, covered stock count, dedupe method, timestamp, and bilingual reason.

import {
  combineDataQuality,
  createCredibilityMetadata,
  createUnavailableCredibility,
  type DataCredibilityMetadata
} from '../../../shared/engine/dataCredibility'
import { resolveCanonicalDisplayName } from '../../../shared/engine/usStockNamePolicy'
import { APP_USER_AGENT } from '../../appVersion'
import { createPolicyScopedFetch, type PolicyFetchFn } from '../sync/NetworkPolicies'

export type SocialSentimentChannelId = 'reddit' | 'x' | 'stocktwits'
export type SocialChannelStatus = 'AVAILABLE' | 'KEY_REQUIRED' | 'RATE_LIMITED' | 'UNAVAILABLE'

export const SOCIAL_DEDUPE_METHOD = 'canonical_post_id_and_ticker_author_window' as const

export interface SocialSentimentMentionSample {
  id: string
  channel: SocialSentimentChannelId
  symbol: string
  authorKey: string
  polarity: 'bullish' | 'bearish' | 'neutral'
  mentionsWeight: number
  observedAt: string
  sourceUrl?: string
}

export interface SocialChannelReport {
  channel: SocialSentimentChannelId
  labelZh: string
  labelEn: string
  status: SocialChannelStatus
  provider: string
  sampleSize: number
  coveredStockCount: number
  dedupeMethod: string
  fetchedAt: string
  reasonZh: string | null
  reasonEn: string | null
  credibility: DataCredibilityMetadata
}

export interface SocialSentimentTickerRow {
  symbol: string
  companyName: string
  mentionCount: number
  sampleSize: number
  bullishCount: number
  bearishCount: number
  neutralCount: number
  bullishRatioBps: number
  bearishRatioBps: number
  /** Net bullish minus bearish ratio in basis points (-10000..+10000). */
  netSentimentBps: number
  channels: SocialSentimentChannelId[]
}

export interface SocialSentimentLeaderboardSnapshot {
  fetchedAt: string
  dedupeMethod: string
  channels: SocialChannelReport[]
  bullishTop15: SocialSentimentTickerRow[]
  bearishTop15: SocialSentimentTickerRow[]
  byMentionVolume: SocialSentimentTickerRow[]
  byStockCount: Array<{
    channel: SocialSentimentChannelId
    status: SocialChannelStatus
    coveredStockCount: number
    sampleSize: number
  }>
  totalSampleSize: number
  totalCoveredStocks: number
  credibility: DataCredibilityMetadata
}

export interface SocialSentimentProviderCredentials {
  /** Optional user-configured X API v2 Bearer Token (never logged). */
  xBearerToken?: string | null
  /** Optional user-configured Reddit OAuth Access Token (never logged). */
  redditAccessToken?: string | null
}

export interface SocialSentimentServiceOptions {
  fetchFn?: PolicyFetchFn
  nowProvider?: () => Date
  timeoutMs?: number
  /** Minimum mention sample size to rank in bullishTop15 / bearishTop15 (default 1). */
  minLeaderboardSamples?: number
}

const VALID_US_TICKER_RE = /^[A-Z]{1,5}(?:\.[A-Z])?$/
const TICKER_STOPWORDS = new Set([
  'USD', 'CEO', 'CFO', 'IPO', 'ETF', 'GDP', 'CPI', 'FOMC', 'SEC', 'FED', 'ATH', 'DD', 'YOLO',
  'BUY', 'SELL', 'HOLD', 'CALL', 'PUT', 'ALL', 'FOR', 'THE', 'AND', 'ARE', 'NOT', 'YOU', 'THIS',
  'THAT', 'WITH', 'FROM', 'HAVE', 'WILL', 'JUST', 'WHAT', 'WHEN', 'LONG', 'SHORT', 'EDIT', 'NEWS',
  'USA', 'AI', 'EPS', 'PE', 'PB', 'ROE', 'YOY', 'QOQ', 'APR', 'APY', 'APR', 'NEW', 'NOW', 'OUT',
  'TOP', 'BIG', 'LOW', 'HIGH', 'RED', 'GREEN', 'OPEN', 'NEXT', 'WEEK', 'YEAR', 'TODAY', 'AFTER'
])

const BULLISH_TERMS = ['bull', 'bullish', 'calls', 'long', 'moon', 'breakout', 'buy', 'undervalued', 'beat', 'surge', 'rally', 'upgrade']
const BEARISH_TERMS = ['bear', 'bearish', 'puts', 'short', 'crash', 'dump', 'sell', 'overvalued', 'miss', 'plunge', 'downgrade', 'bubble']

function scrubSecretFromMessage(msg: string, secrets: readonly (string | null | undefined)[]): string {
  let clean = msg
  for (const s of secrets) {
    if (s && s.trim().length >= 4) {
      clean = clean.split(s.trim()).join('[REDACTED]')
    }
  }
  return clean
}

function classifyTextPolarity(text: string): 'bullish' | 'bearish' | 'neutral' {
  const lower = text.toLowerCase()
  let bullHits = 0
  let bearHits = 0
  for (const w of BULLISH_TERMS) {
    if (lower.includes(w)) bullHits += 1
  }
  for (const w of BEARISH_TERMS) {
    if (lower.includes(w)) bearHits += 1
  }
  if (bullHits > bearHits) return 'bullish'
  if (bearHits > bullHits) return 'bearish'
  return 'neutral'
}

function extractCashtagSymbols(text: string): string[] {
  const matches = text.match(/\$([A-Z]{1,5}(?:\.[A-Z])?)\b/g) ?? []
  const out = new Set<string>()
  for (const m of matches) {
    const sym = m.slice(1).toUpperCase()
    if (VALID_US_TICKER_RE.test(sym) && !TICKER_STOPWORDS.has(sym)) {
      out.add(sym)
    }
  }
  return Array.from(out)
}

/**
 * Pure deterministic leaderboard aggregator & deduplicator.
 * Deduplicates by `(channel, id, symbol)` and computes exact bps ratios with zero fabricated scores.
 */
export function computeSocialSentimentLeaderboard(
  samples: readonly SocialSentimentMentionSample[],
  channels: readonly SocialChannelReport[],
  fetchedAt: string,
  options?: { minLeaderboardSamples?: number }
): SocialSentimentLeaderboardSnapshot {
  const minSamples = Math.max(1, Math.trunc(options?.minLeaderboardSamples ?? 1))
  const seenKey = new Set<string>()

  interface TickerAgg {
    symbol: string
    mentionCount: number
    sampleSize: number
    bullishCount: number
    bearishCount: number
    neutralCount: number
    channels: Set<SocialSentimentChannelId>
  }

  const byTicker = new Map<string, TickerAgg>()

  for (const sample of samples) {
    const sym = sample.symbol.trim().toUpperCase()
    if (!VALID_US_TICKER_RE.test(sym) || TICKER_STOPWORDS.has(sym)) continue
    const dedupeKey = `${sample.channel}::${sample.id}::${sym}::${sample.authorKey}`
    if (seenKey.has(dedupeKey)) continue
    seenKey.add(dedupeKey)

    const weight = Math.max(1, Math.trunc(sample.mentionsWeight || 1))
    let agg = byTicker.get(sym)
    if (!agg) {
      agg = {
        symbol: sym,
        mentionCount: 0,
        sampleSize: 0,
        bullishCount: 0,
        bearishCount: 0,
        neutralCount: 0,
        channels: new Set()
      }
      byTicker.set(sym, agg)
    }
    agg.mentionCount += weight
    agg.sampleSize += 1
    if (sample.polarity === 'bullish') agg.bullishCount += weight
    else if (sample.polarity === 'bearish') agg.bearishCount += weight
    else agg.neutralCount += weight
    agg.channels.add(sample.channel)
  }

  const rows: SocialSentimentTickerRow[] = Array.from(byTicker.values()).map((agg) => {
    const denom = Math.max(1, agg.mentionCount)
    const bullishRatioBps = Math.round((agg.bullishCount / denom) * 10_000)
    const bearishRatioBps = Math.round((agg.bearishCount / denom) * 10_000)
    return {
      symbol: agg.symbol,
      companyName: resolveCanonicalDisplayName({
        symbol: agg.symbol,
        market: 'US',
        rawName: agg.symbol,
        locale: 'en'
      }),
      mentionCount: agg.mentionCount,
      sampleSize: agg.sampleSize,
      bullishCount: agg.bullishCount,
      bearishCount: agg.bearishCount,
      neutralCount: agg.neutralCount,
      bullishRatioBps,
      bearishRatioBps,
      netSentimentBps: bullishRatioBps - bearishRatioBps,
      channels: Array.from(agg.channels).sort()
    }
  })

  const eligible = rows.filter((r) => r.sampleSize >= minSamples || r.mentionCount >= minSamples)

  const bullishTop15 = [...eligible]
    .filter((r) => r.netSentimentBps > 0)
    .sort((a, b) => {
      if (b.netSentimentBps !== a.netSentimentBps) return b.netSentimentBps - a.netSentimentBps
      if (b.mentionCount !== a.mentionCount) return b.mentionCount - a.mentionCount
      return a.symbol.localeCompare(b.symbol)
    })
    .slice(0, 15)

  const bearishTop15 = [...eligible]
    .filter((r) => r.netSentimentBps < 0)
    .sort((a, b) => {
      if (a.netSentimentBps !== b.netSentimentBps) return a.netSentimentBps - b.netSentimentBps
      if (b.mentionCount !== a.mentionCount) return b.mentionCount - a.mentionCount
      return a.symbol.localeCompare(b.symbol)
    })
    .slice(0, 15)

  const byMentionVolume = [...rows]
    .sort((a, b) => {
      if (b.mentionCount !== a.mentionCount) return b.mentionCount - a.mentionCount
      return a.symbol.localeCompare(b.symbol)
    })
    .slice(0, 30)

  const byStockCount = channels.map((c) => ({
    channel: c.channel,
    status: c.status,
    coveredStockCount: c.coveredStockCount,
    sampleSize: c.sampleSize
  }))

  const availableChannels = channels.filter((c) => c.status === 'AVAILABLE')
  const totalSampleSize = channels.reduce((acc, c) => acc + c.sampleSize, 0)

  const credibility: DataCredibilityMetadata =
    availableChannels.length === 0
      ? createUnavailableCredibility({
          source: 'social_sentiment_aggregator',
          fetchedAt,
          reasonCode: 'ALL_SOCIAL_CHANNELS_UNAVAILABLE',
          reasonZh: '当前所有社交情绪渠道均不可用或需要配置 API 凭证，未生成虚假评分',
          reasonEn: 'All social sentiment channels are unavailable or require credentials; no synthetic scores generated'
        })
      : createCredibilityMetadata({
          source: availableChannels.map((c) => c.provider).join('+'),
          fetchedAt,
          observedAt: fetchedAt,
          dataQuality:
            availableChannels.length === channels.length
              ? combineDataQuality(availableChannels.map((c) => c.credibility.dataQuality))
              : 'PARTIAL',
          methodology: SOCIAL_DEDUPE_METHOD
        })

  return {
    fetchedAt,
    dedupeMethod: SOCIAL_DEDUPE_METHOD,
    channels: [...channels],
    bullishTop15,
    bearishTop15,
    byMentionVolume,
    byStockCount,
    totalSampleSize,
    totalCoveredStocks: rows.length,
    credibility
  }
}

export class SocialSentimentService {
  private readonly scopedFetch: PolicyFetchFn
  private readonly nowProvider: () => Date
  private readonly timeoutMs: number
  private readonly minLeaderboardSamples: number

  constructor(options: SocialSentimentServiceOptions = {}) {
    this.scopedFetch = createPolicyScopedFetch('MarketIntelPolicy', options.fetchFn)
    this.nowProvider = options.nowProvider ?? (() => new Date())
    this.timeoutMs = Math.max(1_000, Math.min(30_000, options.timeoutMs ?? 10_000))
    this.minLeaderboardSamples = Math.max(1, Math.trunc(options.minLeaderboardSamples ?? 1))
  }

  private async fetchWithTimeout(
    url: string,
    headers: Record<string, string>,
    signal?: AbortSignal
  ): Promise<Response> {
    const controller = new AbortController()
    const onAbort = (): void => controller.abort()
    signal?.addEventListener('abort', onAbort, { once: true })
    const timer = setTimeout(() => controller.abort(), this.timeoutMs)
    try {
      return await this.scopedFetch(url, {
        method: 'GET',
        headers,
        signal: controller.signal
      })
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
  }

  private async fetchRedditChannel(
    creds: SocialSentimentProviderCredentials,
    fetchedAt: string,
    signal?: AbortSignal
  ): Promise<{ report: SocialChannelReport; samples: SocialSentimentMentionSample[] }> {
    const samples: SocialSentimentMentionSample[] = []
    const secrets = [creds.redditAccessToken]

    // Priority 1a: Free ApeWisdom Reddit/WSB aggregation
    const apeUrl = 'https://apewisdom.io/api/v1.0/filter/all-stocks/page/1'
    try {
      const res = await this.fetchWithTimeout(
        apeUrl,
        { Accept: 'application/json', 'User-Agent': APP_USER_AGENT },
        signal
      )
      if (res.status === 429) {
        return {
          samples: [],
          report: {
            channel: 'reddit',
            labelZh: 'Reddit 社区情绪',
            labelEn: 'Reddit Sentiment',
            status: 'RATE_LIMITED',
            provider: 'apewisdom_reddit',
            sampleSize: 0,
            coveredStockCount: 0,
            dedupeMethod: SOCIAL_DEDUPE_METHOD,
            fetchedAt,
            reasonZh: 'Reddit 公开聚合接口触发限流（HTTP 429），请稍后重试',
            reasonEn: 'Public Reddit aggregation rate-limited (HTTP 429); retry later',
            credibility: createUnavailableCredibility({
              source: 'apewisdom_reddit',
              sourceUrl: apeUrl,
              fetchedAt,
              reasonCode: 'RATE_LIMITED',
              reasonZh: '接口触发限流（HTTP 429）',
              reasonEn: 'Upstream rate limited (HTTP 429)'
            })
          }
        }
      }

      if (res.ok) {
        const json = (await res.json()) as {
          results?: Array<{
            ticker?: string
            mentions?: number
            upvotes?: number
            rank?: number
            rank_24h_ago?: number | null
            mentions_24h_ago?: number | null
          }>
        }
        const results = json.results ?? []
        const tickers = new Set<string>()
        for (const r of results) {
          const sym = (r.ticker ?? '').trim().toUpperCase()
          const mentions = Math.max(0, Math.trunc(Number(r.mentions ?? 0)))
          if (!VALID_US_TICKER_RE.test(sym) || TICKER_STOPWORDS.has(sym) || mentions <= 0) continue
          tickers.add(sym)
          const prevMentions = Number(r.mentions_24h_ago ?? mentions)
          const upvotes = Number(r.upvotes ?? 0)
          const polarity: 'bullish' | 'bearish' | 'neutral' =
            mentions > prevMentions * 1.15 && upvotes >= mentions
              ? 'bullish'
              : mentions < prevMentions * 0.75
                ? 'bearish'
                : 'neutral'
          samples.push({
            id: `ape-${sym}-${fetchedAt.slice(0, 13)}`,
            channel: 'reddit',
            symbol: sym,
            authorKey: 'apewisdom-agg',
            polarity,
            mentionsWeight: mentions,
            observedAt: fetchedAt,
            sourceUrl: apeUrl
          })
        }

        if (samples.length > 0) {
          return {
            samples,
            report: {
              channel: 'reddit',
              labelZh: 'Reddit 社区情绪',
              labelEn: 'Reddit Sentiment',
              status: 'AVAILABLE',
              provider: 'apewisdom_reddit',
              sampleSize: samples.reduce((acc, s) => acc + s.mentionsWeight, 0),
              coveredStockCount: tickers.size,
              dedupeMethod: SOCIAL_DEDUPE_METHOD,
              fetchedAt,
              reasonZh: null,
              reasonEn: null,
              credibility: createCredibilityMetadata({
                source: 'apewisdom_reddit',
                sourceUrl: apeUrl,
                fetchedAt,
                observedAt: fetchedAt,
                dataQuality: 'DELAYED',
                methodology: SOCIAL_DEDUPE_METHOD
              })
            }
          }
        }
      }
    } catch {
      // Fall through to Reddit direct JSON / OAuth endpoint
    }

    // Priority 1b: Direct Reddit JSON (or user-configured Reddit OAuth token)
    const hasToken = Boolean(creds.redditAccessToken && creds.redditAccessToken.trim().length > 0)
    const redditUrl = hasToken
      ? 'https://oauth.reddit.com/r/wallstreetbets+stocks+investing/hot?limit=50'
      : 'https://www.reddit.com/r/wallstreetbets+stocks+investing/hot.json?limit=50'
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'User-Agent': APP_USER_AGENT
    }
    if (hasToken) {
      headers.Authorization = `Bearer ${creds.redditAccessToken!.trim()}`
    }

    try {
      const res = await this.fetchWithTimeout(redditUrl, headers, signal)
      if (res.status === 429) {
        return {
          samples: [],
          report: {
            channel: 'reddit',
            labelZh: 'Reddit 社区情绪',
            labelEn: 'Reddit Sentiment',
            status: 'RATE_LIMITED',
            provider: hasToken ? 'reddit_oauth' : 'reddit_public_json',
            sampleSize: 0,
            coveredStockCount: 0,
            dedupeMethod: SOCIAL_DEDUPE_METHOD,
            fetchedAt,
            reasonZh: 'Reddit 接口触发频率限制（HTTP 429），请稍后重试',
            reasonEn: 'Reddit API rate-limited (HTTP 429); retry later',
            credibility: createUnavailableCredibility({
              source: hasToken ? 'reddit_oauth' : 'reddit_public_json',
              sourceUrl: redditUrl,
              fetchedAt,
              reasonCode: 'RATE_LIMITED',
              reasonZh: 'Reddit 限流（HTTP 429）',
              reasonEn: 'Reddit rate limited (HTTP 429)'
            })
          }
        }
      }
      if (!res.ok) {
        throw new Error(`Reddit HTTP ${res.status}`)
      }
      const json = (await res.json()) as {
        data?: {
          children?: Array<{
            data?: { id?: string; title?: string; selftext?: string; author?: string; permalink?: string }
          }>
        }
      }
      const tickers = new Set<string>()
      for (const child of json.data?.children ?? []) {
        const post = child.data
        if (!post?.id || !post.title) continue
        const fullText = `${post.title} ${post.selftext ?? ''}`
        const syms = extractCashtagSymbols(fullText)
        if (syms.length === 0) continue
        const polarity = classifyTextPolarity(fullText)
        for (const sym of syms) {
          tickers.add(sym)
          samples.push({
            id: `rd-${post.id}`,
            channel: 'reddit',
            symbol: sym,
            authorKey: post.author || 'anon',
            polarity,
            mentionsWeight: 1,
            observedAt: fetchedAt,
            sourceUrl: post.permalink ? `https://www.reddit.com${post.permalink}` : redditUrl
          })
        }
      }

      if (samples.length === 0) {
        return {
          samples: [],
          report: {
            channel: 'reddit',
            labelZh: 'Reddit 社区情绪',
            labelEn: 'Reddit Sentiment',
            status: 'UNAVAILABLE',
            provider: hasToken ? 'reddit_oauth' : 'reddit_public_json',
            sampleSize: 0,
            coveredStockCount: 0,
            dedupeMethod: SOCIAL_DEDUPE_METHOD,
            fetchedAt,
            reasonZh: '本次拉取未识别到带美股代码的讨论样本',
            reasonEn: 'No US ticker cashtags extracted from current Reddit feed batch',
            credibility: createUnavailableCredibility({
              source: hasToken ? 'reddit_oauth' : 'reddit_public_json',
              sourceUrl: redditUrl,
              fetchedAt,
              reasonCode: 'NO_SAMPLES',
              reasonZh: '未提取到有效样本',
              reasonEn: 'No valid ticker samples extracted'
            })
          }
        }
      }

      return {
        samples,
        report: {
          channel: 'reddit',
          labelZh: 'Reddit 社区情绪',
          labelEn: 'Reddit Sentiment',
          status: 'AVAILABLE',
          provider: hasToken ? 'reddit_oauth' : 'reddit_public_json',
          sampleSize: samples.length,
          coveredStockCount: tickers.size,
          dedupeMethod: SOCIAL_DEDUPE_METHOD,
          fetchedAt,
          reasonZh: null,
          reasonEn: null,
          credibility: createCredibilityMetadata({
            source: hasToken ? 'reddit_oauth' : 'reddit_public_json',
            sourceUrl: redditUrl,
            fetchedAt,
            observedAt: fetchedAt,
            dataQuality: 'DELAYED',
            methodology: SOCIAL_DEDUPE_METHOD
          })
        }
      }
    } catch (err) {
      const msg = scrubSecretFromMessage(err instanceof Error ? err.message : String(err), secrets)
      return {
        samples: [],
        report: {
          channel: 'reddit',
          labelZh: 'Reddit 社区情绪',
          labelEn: 'Reddit Sentiment',
          status: 'UNAVAILABLE',
          provider: hasToken ? 'reddit_oauth' : 'reddit_public_json',
          sampleSize: 0,
          coveredStockCount: 0,
          dedupeMethod: SOCIAL_DEDUPE_METHOD,
          fetchedAt,
          reasonZh: `Reddit 通道暂不可用（${msg}）`,
          reasonEn: `Reddit channel unavailable (${msg})`,
          credibility: createUnavailableCredibility({
            source: hasToken ? 'reddit_oauth' : 'reddit_public_json',
            sourceUrl: redditUrl,
            fetchedAt,
            reasonCode: 'CHANNEL_UNAVAILABLE',
            reasonZh: `Reddit 通道暂不可用（${msg}）`,
            reasonEn: `Reddit channel unavailable (${msg})`
          })
        }
      }
    }
  }

  private async fetchStocktwitsChannel(
    fetchedAt: string,
    signal?: AbortSignal
  ): Promise<{ report: SocialChannelReport; samples: SocialSentimentMentionSample[] }> {
    const url = 'https://api.stocktwits.com/api/2/trending/symbols/equities.json'
    try {
      const res = await this.fetchWithTimeout(
        url,
        { Accept: 'application/json', 'User-Agent': APP_USER_AGENT },
        signal
      )
      if (res.status === 429) {
        return {
          samples: [],
          report: {
            channel: 'stocktwits',
            labelZh: 'Stocktwits 实时讨论',
            labelEn: 'Stocktwits Public Stream',
            status: 'RATE_LIMITED',
            provider: 'stocktwits_public',
            sampleSize: 0,
            coveredStockCount: 0,
            dedupeMethod: SOCIAL_DEDUPE_METHOD,
            fetchedAt,
            reasonZh: 'Stocktwits 公开接口触发限流（HTTP 429）',
            reasonEn: 'Stocktwits public API rate-limited (HTTP 429)',
            credibility: createUnavailableCredibility({
              source: 'stocktwits_public',
              sourceUrl: url,
              fetchedAt,
              reasonCode: 'RATE_LIMITED',
              reasonZh: 'Stocktwits 限流（HTTP 429）',
              reasonEn: 'Stocktwits rate limited (HTTP 429)'
            })
          }
        }
      }
      if (!res.ok) {
        throw new Error(`Stocktwits HTTP ${res.status}`)
      }

      const json = (await res.json()) as {
        symbols?: Array<{
          symbol?: string
          watchlist_count?: number
          sentiment?: string
          bullish_count?: number
          bearish_count?: number
        }>
      }

      const samples: SocialSentimentMentionSample[] = []
      const tickers = new Set<string>()
      for (const item of json.symbols ?? []) {
        const sym = (item.symbol ?? '').trim().toUpperCase()
        if (!VALID_US_TICKER_RE.test(sym) || TICKER_STOPWORDS.has(sym)) continue
        tickers.add(sym)

        const bull = Math.max(0, Math.trunc(Number(item.bullish_count ?? 0)))
        const bear = Math.max(0, Math.trunc(Number(item.bearish_count ?? 0)))
        if (bull > 0 || bear > 0) {
          if (bull > 0) {
            samples.push({
              id: `st-bull-${sym}-${fetchedAt.slice(0, 13)}`,
              channel: 'stocktwits',
              symbol: sym,
              authorKey: 'stocktwits-bull',
              polarity: 'bullish',
              mentionsWeight: bull,
              observedAt: fetchedAt,
              sourceUrl: url
            })
          }
          if (bear > 0) {
            samples.push({
              id: `st-bear-${sym}-${fetchedAt.slice(0, 13)}`,
              channel: 'stocktwits',
              symbol: sym,
              authorKey: 'stocktwits-bear',
              polarity: 'bearish',
              mentionsWeight: bear,
              observedAt: fetchedAt,
              sourceUrl: url
            })
          }
        } else {
          const s = (item.sentiment ?? '').toLowerCase()
          const polarity: 'bullish' | 'bearish' | 'neutral' =
            s === 'bullish' ? 'bullish' : s === 'bearish' ? 'bearish' : 'neutral'
          samples.push({
            id: `st-trend-${sym}-${fetchedAt.slice(0, 13)}`,
            channel: 'stocktwits',
            symbol: sym,
            authorKey: 'stocktwits-trending',
            polarity,
            mentionsWeight: Math.max(1, Math.min(500, Math.round(Number(item.watchlist_count ?? 10) / 1000))),
            observedAt: fetchedAt,
            sourceUrl: url
          })
        }
      }

      if (samples.length === 0) {
        return {
          samples: [],
          report: {
            channel: 'stocktwits',
            labelZh: 'Stocktwits 实时讨论',
            labelEn: 'Stocktwits Public Stream',
            status: 'UNAVAILABLE',
            provider: 'stocktwits_public',
            sampleSize: 0,
            coveredStockCount: 0,
            dedupeMethod: SOCIAL_DEDUPE_METHOD,
            fetchedAt,
            reasonZh: 'Stocktwits 未返回有效美股趋势样本',
            reasonEn: 'Stocktwits returned no valid US equity trending samples',
            credibility: createUnavailableCredibility({
              source: 'stocktwits_public',
              sourceUrl: url,
              fetchedAt,
              reasonCode: 'EMPTY_RESPONSE',
              reasonZh: '返回为空',
              reasonEn: 'Empty response'
            })
          }
        }
      }

      return {
        samples,
        report: {
          channel: 'stocktwits',
          labelZh: 'Stocktwits 实时讨论',
          labelEn: 'Stocktwits Public Stream',
          status: 'AVAILABLE',
          provider: 'stocktwits_public',
          sampleSize: samples.reduce((acc, s) => acc + s.mentionsWeight, 0),
          coveredStockCount: tickers.size,
          dedupeMethod: SOCIAL_DEDUPE_METHOD,
          fetchedAt,
          reasonZh: null,
          reasonEn: null,
          credibility: createCredibilityMetadata({
            source: 'stocktwits_public',
            sourceUrl: url,
            fetchedAt,
            observedAt: fetchedAt,
            dataQuality: 'DELAYED',
            methodology: SOCIAL_DEDUPE_METHOD
          })
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      return {
        samples: [],
        report: {
          channel: 'stocktwits',
          labelZh: 'Stocktwits 实时讨论',
          labelEn: 'Stocktwits Public Stream',
          status: 'UNAVAILABLE',
          provider: 'stocktwits_public',
          sampleSize: 0,
          coveredStockCount: 0,
          dedupeMethod: SOCIAL_DEDUPE_METHOD,
          fetchedAt,
          reasonZh: `Stocktwits 通道暂不可用（${msg}）`,
          reasonEn: `Stocktwits channel unavailable (${msg})`,
          credibility: createUnavailableCredibility({
            source: 'stocktwits_public',
            sourceUrl: url,
            fetchedAt,
            reasonCode: 'CHANNEL_UNAVAILABLE',
            reasonZh: `Stocktwits 通道暂不可用（${msg}）`,
            reasonEn: `Stocktwits channel unavailable (${msg})`
          })
        }
      }
    }
  }

  private async fetchXChannel(
    creds: SocialSentimentProviderCredentials,
    fetchedAt: string,
    signal?: AbortSignal
  ): Promise<{ report: SocialChannelReport; samples: SocialSentimentMentionSample[] }> {
    const token = creds.xBearerToken?.trim() ?? ''
    if (!token) {
      return {
        samples: [],
        report: {
          channel: 'x',
          labelZh: 'X (Twitter) 情绪通道',
          labelEn: 'X (Twitter) Sentiment',
          status: 'KEY_REQUIRED',
          provider: 'x_api_v2',
          sampleSize: 0,
          coveredStockCount: 0,
          dedupeMethod: SOCIAL_DEDUPE_METHOD,
          fetchedAt,
          reasonZh: 'X 平台公开检索需配置用户自备 Bearer Token（设置 -> 数据源），未配置时不展示模拟评分',
          reasonEn: 'X API search requires a user-provided Bearer Token in Settings; no synthetic scores generated',
          credibility: createUnavailableCredibility({
            source: 'x_api_v2',
            fetchedAt,
            reasonCode: 'KEY_REQUIRED',
            reasonZh: '需配置 X API Bearer Token',
            reasonEn: 'X API Bearer Token required'
          })
        }
      }
    }

    const query = encodeURIComponent('($NVDA OR $AAPL OR $MSFT OR $TSLA OR $AMZN OR $META OR $GOOGL OR $AMD OR $QQQ OR $SPY) lang:en -is:retweet')
    const url = `https://api.x.com/2/tweets/search/recent?query=${query}&max_results=50&tweet.fields=author_id,created_at`
    try {
      const res = await this.fetchWithTimeout(
        url,
        {
          Accept: 'application/json',
          Authorization: `Bearer ${token}`,
          'User-Agent': APP_USER_AGENT
        },
        signal
      )
      if (res.status === 429) {
        return {
          samples: [],
          report: {
            channel: 'x',
            labelZh: 'X (Twitter) 情绪通道',
            labelEn: 'X (Twitter) Sentiment',
            status: 'RATE_LIMITED',
            provider: 'x_api_v2',
            sampleSize: 0,
            coveredStockCount: 0,
            dedupeMethod: SOCIAL_DEDUPE_METHOD,
            fetchedAt,
            reasonZh: 'X API 触发频率限制（HTTP 429），请稍后重试',
            reasonEn: 'X API rate-limited (HTTP 429); retry later',
            credibility: createUnavailableCredibility({
              source: 'x_api_v2',
              sourceUrl: 'https://api.x.com/2/tweets/search/recent',
              fetchedAt,
              reasonCode: 'RATE_LIMITED',
              reasonZh: 'X API 触发限流',
              reasonEn: 'X API rate-limited'
            })
          }
        }
      }
      if (res.status === 401 || res.status === 403) {
        return {
          samples: [],
          report: {
            channel: 'x',
            labelZh: 'X (Twitter) 情绪通道',
            labelEn: 'X (Twitter) Sentiment',
            status: 'KEY_REQUIRED',
            provider: 'x_api_v2',
            sampleSize: 0,
            coveredStockCount: 0,
            dedupeMethod: SOCIAL_DEDUPE_METHOD,
            fetchedAt,
            reasonZh: `X API 凭证无效或权限不足（HTTP ${res.status}），请检查 Token`,
            reasonEn: `X API token rejected (HTTP ${res.status}); please verify your Bearer Token`,
            credibility: createUnavailableCredibility({
              source: 'x_api_v2',
              fetchedAt,
              reasonCode: 'INVALID_CREDENTIALS',
              reasonZh: `X API 鉴权失败（HTTP ${res.status}）`,
              reasonEn: `X API authentication failed (HTTP ${res.status})`
            })
          }
        }
      }
      if (!res.ok) {
        throw new Error(`X API HTTP ${res.status}`)
      }

      const json = (await res.json()) as {
        data?: Array<{ id?: string; text?: string; author_id?: string; created_at?: string }>
      }

      const samples: SocialSentimentMentionSample[] = []
      const tickers = new Set<string>()
      for (const tweet of json.data ?? []) {
        if (!tweet.id || !tweet.text) continue
        const syms = extractCashtagSymbols(tweet.text)
        if (syms.length === 0) continue
        const polarity = classifyTextPolarity(tweet.text)
        for (const sym of syms) {
          tickers.add(sym)
          samples.push({
            id: `x-${tweet.id}`,
            channel: 'x',
            symbol: sym,
            authorKey: tweet.author_id || 'x-user',
            polarity,
            mentionsWeight: 1,
            observedAt: tweet.created_at || fetchedAt,
            sourceUrl: `https://x.com/i/web/status/${tweet.id}`
          })
        }
      }

      return {
        samples,
        report: {
          channel: 'x',
          labelZh: 'X (Twitter) 情绪通道',
          labelEn: 'X (Twitter) Sentiment',
          status: samples.length > 0 ? 'AVAILABLE' : 'UNAVAILABLE',
          provider: 'x_api_v2',
          sampleSize: samples.length,
          coveredStockCount: tickers.size,
          dedupeMethod: SOCIAL_DEDUPE_METHOD,
          fetchedAt,
          reasonZh: samples.length > 0 ? null : '未检索到含有效美股代码的推文样本',
          reasonEn: samples.length > 0 ? null : 'No valid US equity cashtag posts returned',
          credibility:
            samples.length > 0
              ? createCredibilityMetadata({
                  source: 'x_api_v2',
                  sourceUrl: 'https://api.x.com/2/tweets/search/recent',
                  fetchedAt,
                  observedAt: fetchedAt,
                  dataQuality: 'REALTIME_ESTIMATE',
                  methodology: SOCIAL_DEDUPE_METHOD
                })
              : createUnavailableCredibility({
                  source: 'x_api_v2',
                  fetchedAt,
                  reasonCode: 'NO_SAMPLES',
                  reasonZh: '暂无有效推文样本',
                  reasonEn: 'No valid X samples returned'
                })
        }
      }
    } catch (err) {
      const msg = scrubSecretFromMessage(err instanceof Error ? err.message : String(err), [token])
      return {
        samples: [],
        report: {
          channel: 'x',
          labelZh: 'X (Twitter) 情绪通道',
          labelEn: 'X (Twitter) Sentiment',
          status: 'UNAVAILABLE',
          provider: 'x_api_v2',
          sampleSize: 0,
          coveredStockCount: 0,
          dedupeMethod: SOCIAL_DEDUPE_METHOD,
          fetchedAt,
          reasonZh: `X 情绪通道请求失败（${msg}）`,
          reasonEn: `X sentiment fetch failed (${msg})`,
          credibility: createUnavailableCredibility({
            source: 'x_api_v2',
            fetchedAt,
            reasonCode: 'CHANNEL_UNAVAILABLE',
            reasonZh: `X 情绪通道请求失败（${msg}）`,
            reasonEn: `X sentiment fetch failed (${msg})`
          })
        }
      }
    }
  }

  /**
   * Fetches all configured social channels in parallel via `MarketIntelPolicy` and returns
   * the unified US stock sentiment leaderboard (`bullishTop15`, `bearishTop15`, `byStockCount`, `byMentionVolume`).
   */
  public async fetchLeaderboard(
    credentials: SocialSentimentProviderCredentials = {},
    options?: { signal?: AbortSignal }
  ): Promise<SocialSentimentLeaderboardSnapshot> {
    const fetchedAt = this.nowProvider().toISOString()
    const [redditRes, stocktwitsRes, xRes] = await Promise.all([
      this.fetchRedditChannel(credentials, fetchedAt, options?.signal),
      this.fetchStocktwitsChannel(fetchedAt, options?.signal),
      this.fetchXChannel(credentials, fetchedAt, options?.signal)
    ])

    const allSamples = [...redditRes.samples, ...stocktwitsRes.samples, ...xRes.samples]
    const channels = [redditRes.report, stocktwitsRes.report, xRes.report]
    return computeSocialSentimentLeaderboard(allSamples, channels, fetchedAt, {
      minLeaderboardSamples: this.minLeaderboardSamples
    })
  }
}
