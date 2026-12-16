// Round 5 Live Public Market Feed Service (Batches 3-5).
// Strictly separates outbound hosts across `MarketQuotePolicy` (Yahoo chart/quotes, marketCap/AUM,
// XNDX/NDX/SPX bars, categorized indices, overnight/extended quotes) vs `MarketIntelPolicy`
// (CNN Fear & Greed 1Y history, EastMoney F10 full/quarterly fund holdings disclosures).
//
// HARD TRUTHFULNESS INVARIANTS:
// - Overnight unavailable -> honestly degrades to extended/regular close with explicit session tag.
// - CNN 1Y F&G unavailable -> uses real market bars only if supplied; NEVER +/- offset fabrication!
// - XNDX unavailable -> NEVER lets NDX price-return masquerade as XNDX total-return!
// - Market Cap / ETF AUM unavailable -> gracefully degrades via `computeGroupedSquarifiedTreemap` fallback.
// - Index futures (`NQ=F`, `ES=F`, `YM=F`) strictly tagged `isReferenceFuturesOnly: true`.

import type { CurrencyCode, Market } from '../../../shared/types/domain'
import {
  combineDataQuality,
  createCredibilityMetadata,
  createUnavailableCredibility
} from '../../../shared/engine/dataCredibility'
import {
  computeMonthlyReturnsMatrix,
  type MonthlyReturnBarInput,
  type MonthlyMatrixBenchmarkSymbol
} from '../../../shared/engine/marketIntelligencePack'
import { computeGroupedSquarifiedTreemap } from '../../../shared/engine/squarifiedTreemap'
import {
  computeFundQuarterlyHoldingsEvolution,
  type FundQuarterlyDisclosureSnapshot
} from '../../../shared/engine/fundDiscoveryEngine'
import type {
  CategorizedIndicesBundle,
  CategorizedMarketIndexRow,
  ExtendedMarketSessionState,
  FearGreedHistoryPoint,
  FearGreedTrendResult,
  FearGreedZoneId,
  FundHoldingsReportSnapshot,
  FundQuarterlyHistoryBundle,
  HeatmapInstrumentEnrichment,
  HeatmapWithMarketCapResult,
  MarketIndexDirectoryCategory,
  OvernightQuoteItem,
  OvernightQuotesBundle,
  XndxMatrixBundle,
  XndxMatrixEntry
} from '../../../shared/schemas/round5PreloadTypes'
import { APP_USER_AGENT } from '../../appVersion'
import { computeDrawdownFromPeakBps } from '../wealth/proAlertsAndBriefService'
import { createPolicyScopedFetch, type PolicyFetchFn } from '../sync/NetworkPolicies'

export interface Round5MarketFeedServiceOptions {
  /** Base fetch used behind `MarketQuotePolicy`. */
  quoteFetchFn?: PolicyFetchFn
  /** Base fetch used behind `MarketIntelPolicy`. */
  intelFetchFn?: PolicyFetchFn
  nowProvider?: () => Date
  timeoutMs?: number
}

interface IndexDirectorySpec {
  readonly symbol: string
  readonly nameZh: string
  readonly nameEn: string
  readonly category: MarketIndexDirectoryCategory
  readonly currency: CurrencyCode
  readonly isReferenceFuturesOnly: boolean
}

export const CATEGORIZED_MARKET_INDEX_DIRECTORY: readonly IndexDirectorySpec[] = [
  // US Broad
  { symbol: '^NDX', nameZh: '纳斯达克100', nameEn: 'Nasdaq-100', category: 'us_broad', currency: 'USD', isReferenceFuturesOnly: false },
  { symbol: '^GSPC', nameZh: '标普500', nameEn: 'S&P 500', category: 'us_broad', currency: 'USD', isReferenceFuturesOnly: false },
  { symbol: '^DJI', nameZh: '道琼斯工业', nameEn: 'Dow Jones Industrial', category: 'us_broad', currency: 'USD', isReferenceFuturesOnly: false },
  { symbol: '^RUT', nameZh: '罗素2000', nameEn: 'Russell 2000', category: 'us_broad', currency: 'USD', isReferenceFuturesOnly: false },

  // US Sectors
  { symbol: '^SOX', nameZh: '费城半导体', nameEn: 'PHLX Semiconductor', category: 'us_sectors', currency: 'USD', isReferenceFuturesOnly: false },
  { symbol: 'XLK', nameZh: '科技精选 ETF', nameEn: 'Technology Select Sector SPDR', category: 'us_sectors', currency: 'USD', isReferenceFuturesOnly: false },
  { symbol: 'SMH', nameZh: '半导体 ETF', nameEn: 'VanEck Semiconductor ETF', category: 'us_sectors', currency: 'USD', isReferenceFuturesOnly: false },
  { symbol: 'VGT', nameZh: '先锋信息技术 ETF', nameEn: 'Vanguard Information Tech ETF', category: 'us_sectors', currency: 'USD', isReferenceFuturesOnly: false },
  { symbol: 'XLF', nameZh: '金融精选 ETF', nameEn: 'Financial Select Sector SPDR', category: 'us_sectors', currency: 'USD', isReferenceFuturesOnly: false },
  { symbol: 'XLV', nameZh: '医疗精选 ETF', nameEn: 'Health Care Select Sector SPDR', category: 'us_sectors', currency: 'USD', isReferenceFuturesOnly: false },
  { symbol: 'XLE', nameZh: '能源精选 ETF', nameEn: 'Energy Select Sector SPDR', category: 'us_sectors', currency: 'USD', isReferenceFuturesOnly: false },

  // Index Futures Reference (STRICTLY isReferenceFuturesOnly: true)
  { symbol: 'NQ=F', nameZh: '纳指100期货（参考）', nameEn: 'Nasdaq-100 Futures (Ref)', category: 'index_futures', currency: 'USD', isReferenceFuturesOnly: true },
  { symbol: 'ES=F', nameZh: '标普500期货（参考）', nameEn: 'S&P 500 Futures (Ref)', category: 'index_futures', currency: 'USD', isReferenceFuturesOnly: true },
  { symbol: 'YM=F', nameZh: '道指期货（参考）', nameEn: 'Dow Futures (Ref)', category: 'index_futures', currency: 'USD', isReferenceFuturesOnly: true },

  // Global
  { symbol: '000300.SS', nameZh: '沪深300', nameEn: 'CSI 300', category: 'global', currency: 'CNY', isReferenceFuturesOnly: false },
  { symbol: '^HSI', nameZh: '恒生指数', nameEn: 'Hang Seng Index', category: 'global', currency: 'HKD', isReferenceFuturesOnly: false },
  { symbol: '^HSTECH', nameZh: '恒生科技指数', nameEn: 'Hang Seng Tech Index', category: 'global', currency: 'HKD', isReferenceFuturesOnly: false },
  { symbol: '^N225', nameZh: '日经225', nameEn: 'Nikkei 225', category: 'global', currency: 'JPY', isReferenceFuturesOnly: false },
  { symbol: '^GDAXI', nameZh: '德国DAX', nameEn: 'DAX Performance Index', category: 'global', currency: 'EUR', isReferenceFuturesOnly: false },
  { symbol: '^FTSE', nameZh: '英国富时100', nameEn: 'FTSE 100', category: 'global', currency: 'GBP', isReferenceFuturesOnly: false }
] as const

const DEFAULT_HEATMAP_UNIVERSE: ReadonlyArray<{
  symbol: string
  name: string
  groupId: string
  groupLabel: string
  instrumentKind: 'equity' | 'etf'
}> = [
  { symbol: 'NVDA', name: 'NVIDIA Corp.', groupId: 'semi', groupLabel: 'Semiconductors', instrumentKind: 'equity' },
  { symbol: 'AVGO', name: 'Broadcom Inc.', groupId: 'semi', groupLabel: 'Semiconductors', instrumentKind: 'equity' },
  { symbol: 'TSM', name: 'Taiwan Semiconductor', groupId: 'semi', groupLabel: 'Semiconductors', instrumentKind: 'equity' },
  { symbol: 'AMD', name: 'Advanced Micro Devices', groupId: 'semi', groupLabel: 'Semiconductors', instrumentKind: 'equity' },
  { symbol: 'AAPL', name: 'Apple Inc.', groupId: 'mega_tech', groupLabel: 'Big Tech', instrumentKind: 'equity' },
  { symbol: 'MSFT', name: 'Microsoft Corp.', groupId: 'mega_tech', groupLabel: 'Big Tech', instrumentKind: 'equity' },
  { symbol: 'AMZN', name: 'Amazon.com Inc.', groupId: 'mega_tech', groupLabel: 'Big Tech', instrumentKind: 'equity' },
  { symbol: 'GOOGL', name: 'Alphabet Inc.', groupId: 'mega_tech', groupLabel: 'Big Tech', instrumentKind: 'equity' },
  { symbol: 'META', name: 'Meta Platforms', groupId: 'mega_tech', groupLabel: 'Big Tech', instrumentKind: 'equity' },
  { symbol: 'QQQ', name: 'Invesco QQQ Trust', groupId: 'us_etf', groupLabel: 'Core ETFs', instrumentKind: 'etf' },
  { symbol: 'SPY', name: 'SPDR S&P 500 ETF', groupId: 'us_etf', groupLabel: 'Core ETFs', instrumentKind: 'etf' },
  { symbol: 'SMH', name: 'VanEck Semiconductor ETF', groupId: 'us_etf', groupLabel: 'Core ETFs', instrumentKind: 'etf' }
]

function finiteOrNull(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v
  if (typeof v === 'string' && v.trim().length > 0) {
    const n = Number.parseFloat(v)
    if (Number.isFinite(n)) return n
  }
  return null
}

function classifyFearGreedZone(score: number): FearGreedZoneId {
  if (score <= 25) return 'extreme_fear'
  if (score <= 45) return 'fear'
  if (score <= 55) return 'neutral'
  if (score <= 75) return 'greed'
  return 'extreme_greed'
}

function detectSessionFromYahooMeta(meta: Record<string, unknown>): {
  sessionState: ExtendedMarketSessionState
  activePrice: number | null
  overnightPrice: number | null
  preMarketPrice: number | null
  postMarketPrice: number | null
  regularMarketPrice: number | null
  previousClose: number | null
  degradedFromOvernight: boolean
} {
  const regularMarketPrice = finiteOrNull(meta.regularMarketPrice)
  const previousClose = finiteOrNull(meta.chartPreviousClose ?? meta.previousClose)
  const preMarketPrice = finiteOrNull(meta.preMarketPrice)
  const postMarketPrice = finiteOrNull(meta.postMarketPrice)
  const overnightPrice = finiteOrNull(meta.overnightMarketPrice ?? meta.overnightPrice)
  const marketState = String(meta.marketState ?? '').toUpperCase()

  if (overnightPrice !== null && (marketState === 'OVERNIGHT' || marketState === 'POSTPOST')) {
    return {
      sessionState: 'OVERNIGHT',
      activePrice: overnightPrice,
      overnightPrice,
      preMarketPrice,
      postMarketPrice,
      regularMarketPrice,
      previousClose,
      degradedFromOvernight: false
    }
  }
  if (preMarketPrice !== null && (marketState === 'PRE' || marketState === 'PREPRE')) {
    return {
      sessionState: 'PRE',
      activePrice: preMarketPrice,
      overnightPrice,
      preMarketPrice,
      postMarketPrice,
      regularMarketPrice,
      previousClose,
      degradedFromOvernight: overnightPrice === null
    }
  }
  if (postMarketPrice !== null && (marketState === 'POST' || marketState === 'POSTPOST')) {
    return {
      sessionState: 'POST',
      activePrice: postMarketPrice,
      overnightPrice,
      preMarketPrice,
      postMarketPrice,
      regularMarketPrice,
      previousClose,
      degradedFromOvernight: overnightPrice === null
    }
  }
  if (regularMarketPrice !== null && marketState === 'REGULAR') {
    return {
      sessionState: 'REGULAR',
      activePrice: regularMarketPrice,
      overnightPrice,
      preMarketPrice,
      postMarketPrice,
      regularMarketPrice,
      previousClose,
      degradedFromOvernight: false
    }
  }

  // Fallback to latest available extended/regular price honestly tagged
  if (postMarketPrice !== null) {
    return {
      sessionState: 'POST',
      activePrice: postMarketPrice,
      overnightPrice,
      preMarketPrice,
      postMarketPrice,
      regularMarketPrice,
      previousClose,
      degradedFromOvernight: true
    }
  }
  if (preMarketPrice !== null) {
    return {
      sessionState: 'PRE',
      activePrice: preMarketPrice,
      overnightPrice,
      preMarketPrice,
      postMarketPrice,
      regularMarketPrice,
      previousClose,
      degradedFromOvernight: true
    }
  }

  return {
    sessionState: 'CLOSED',
    activePrice: regularMarketPrice,
    overnightPrice,
    preMarketPrice,
    postMarketPrice,
    regularMarketPrice,
    previousClose,
    degradedFromOvernight: true
  }
}

function inferMarketFromFundStockCode(code: string): Market {
  const clean = code.trim().toUpperCase()
  if (/^\d{6}$/.test(clean)) return 'CN_A'
  if (/^\d{4,5}$/.test(clean)) return 'HK'
  if (/^[A-Z]{1,5}(\.[A-Z])?$/.test(clean)) return 'US'
  return 'US'
}

/**
 * Pure parser for EastMoney F10 `FundArchivesDatas.aspx?type=jjcc` HTML tables
 * extracting multi-quarter top-10 and full semi-annual/annual stock holdings.
 */
export function parseEastMoneyF10HoldingsHtml(
  fundCode: string,
  rawHtml: string,
  fetchedAt: string
): FundHoldingsReportSnapshot[] {
  // Unwrap `var apidata={ content:"..." ... };` if wrapped in JS assignment
  let html = rawHtml
  const contentMatch = rawHtml.match(/content\s*:\s*"([\s\S]*?)"\s*,\s*arryear/i)
  if (contentMatch && contentMatch[1]) {
    html = contentMatch[1].replace(/\\"/g, '"').replace(/\\\//g, '/')
  }

  const reports: FundHoldingsReportSnapshot[] = []
  const boxBlocks = html.split(/(?=<div[^>]*class=["'][^"']*box[^"']*["'])/i)

  for (const box of boxBlocks) {
    // Match report heading e.g. "2026年3季度股票投资明细" or "2026年2季度股票投资明细" or "2026年中期报告" / "2025年年度报告"
    const titleMatch = box.match(/(20\d{2})\s*年\s*(?:([1-4])\s*季度|(中期|半年|年度))/i)
    if (!titleMatch) continue

    const year = titleMatch[1]
    const quarterDigit = titleMatch[2]
    const periodKind = titleMatch[3]

    let reportDate: string
    let quarterLabel: string
    let isFullPeriodHeading = false

    if (quarterDigit) {
      const q = Number.parseInt(quarterDigit, 10)
      const mmdd = q === 1 ? '03-31' : q === 2 ? '06-30' : q === 3 ? '09-30' : '12-31'
      reportDate = `${year}-${mmdd}`
      quarterLabel = `${year}Q${q}`
    } else if (periodKind === '中期' || periodKind === '半年') {
      reportDate = `${year}-06-30`
      quarterLabel = `${year}H1`
      isFullPeriodHeading = true
    } else {
      reportDate = `${year}-12-31`
      quarterLabel = `${year}FY`
      isFullPeriodHeading = true
    }

    const rowMatches = box.match(/<tr\b[^>]*>[\s\S]*?<\/tr>/gi) ?? []
    const holdings: FundHoldingsReportSnapshot['holdings'] = []
    const seenSymbols = new Set<string>()

    for (const tr of rowMatches) {
      if (/<th\b/i.test(tr)) continue
      const tdMatches = tr.match(/<td\b[^>]*>([\s\S]*?)<\/td>/gi) ?? []
      if (tdMatches.length < 4) continue
      const cells = tdMatches.map((td) =>
        td
          .replace(/<[^>]+>/g, ' ')
          .replace(/&nbsp;/gi, ' ')
          .replace(/\s+/g, ' ')
          .trim()
      )

      const rank = Number.parseInt(cells[0], 10)
      const symbol = cells[1]?.trim().toUpperCase()
      const name = cells[2]?.trim()
      // Find first cell containing percentage like "9.45%"
      const pctCell = cells.find((c) => /^\d+(?:\.\d+)?%$/.test(c))
      if (!Number.isFinite(rank) || !symbol || !pctCell) continue

      const pct = Number.parseFloat(pctCell.replace('%', ''))
      if (!Number.isFinite(pct) || pct <= 0) continue
      const weightBps = Math.round(pct * 100)
      if (seenSymbols.has(symbol)) continue
      seenSymbols.add(symbol)

      holdings.push({
        rank,
        underlyingSymbol: symbol,
        underlyingName: name || symbol,
        weightBps,
        market: inferMarketFromFundStockCode(symbol)
      })
    }

    if (holdings.length === 0) continue

    const disclosureScope: 'top10' | 'full_portfolio' =
      isFullPeriodHeading || holdings.length > 10 ? 'full_portfolio' : 'top10'
    const totalDisclosedWeightBps = Math.min(
      10_000,
      holdings.reduce((acc, h) => acc + h.weightBps, 0)
    )

    reports.push({
      fundCode: fundCode.trim().toUpperCase(),
      reportDate,
      quarterLabel,
      disclosureScope,
      totalDisclosedWeightBps,
      holdings: holdings.sort((a, b) => a.rank - b.rank),
      credibility: createCredibilityMetadata({
        source: 'eastmoney_f10_disclosure',
        sourceUrl: `https://fundf10.eastmoney.com/ccmx_${encodeURIComponent(fundCode.trim())}.html`,
        fetchedAt,
        observedAt: fetchedAt,
        effectiveDate: reportDate,
        dataQuality: 'CONFIRMED',
        coverageBps: totalDisclosedWeightBps,
        methodology:
          disclosureScope === 'full_portfolio' ? 'f10-full-portfolio-report' : 'f10-quarterly-top10'
      })
    })
  }

  return reports.sort((a, b) => b.reportDate.localeCompare(a.reportDate))
}

export class Round5MarketFeedService {
  private readonly quoteFetch: PolicyFetchFn
  private readonly intelFetch: PolicyFetchFn
  private readonly nowProvider: () => Date
  private readonly timeoutMs: number

  constructor(options: Round5MarketFeedServiceOptions = {}) {
    this.quoteFetch = createPolicyScopedFetch('MarketQuotePolicy', options.quoteFetchFn)
    this.intelFetch = createPolicyScopedFetch('MarketIntelPolicy', options.intelFetchFn)
    this.nowProvider = options.nowProvider ?? (() => new Date())
    this.timeoutMs = Math.max(1_000, Math.min(30_000, options.timeoutMs ?? 10_000))
  }

  private async fetchWithPolicy(
    policy: 'quote' | 'intel',
    url: string,
    accept: string,
    signal?: AbortSignal
  ): Promise<Response> {
    const controller = new AbortController()
    const onAbort = (): void => controller.abort()
    signal?.addEventListener('abort', onAbort, { once: true })
    const timer = setTimeout(() => controller.abort(), this.timeoutMs)
    try {
      const fn = policy === 'quote' ? this.quoteFetch : this.intelFetch
      return await fn(url, {
        method: 'GET',
        headers: { Accept: accept, 'User-Agent': APP_USER_AGENT },
        signal: controller.signal
      })
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
  }

  /**
   * 1. Pro P1 US Overnight & Extended-Hours Quotes (`MarketQuotePolicy`).
   * Degrades honestly to extended/close with explicit session tag when overnight is unavailable.
   */
  public async fetchOvernightQuotes(
    symbols: readonly string[],
    options?: { signal?: AbortSignal }
  ): Promise<OvernightQuotesBundle> {
    const fetchedAt = this.nowProvider().toISOString()
    const cleanSyms = Array.from(
      new Set(symbols.map((s) => s.trim().toUpperCase()).filter(Boolean))
    ).slice(0, 30)

    const quotes: OvernightQuoteItem[] = []
    let validChangeSum = 0
    let validChangeCount = 0

    for (const sym of cleanSyms) {
      const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?interval=1m&range=1d&includePrePost=true`
      try {
        const res = await this.fetchWithPolicy('quote', url, 'application/json', options?.signal)
        if (!res.ok) throw new Error(`Yahoo chart HTTP ${res.status}`)
        const json = (await res.json()) as {
          chart?: { result?: Array<{ meta?: Record<string, unknown> }> }
        }
        const meta = json.chart?.result?.[0]?.meta
        if (!meta) throw new Error('Empty chart metadata')

        const parsed = detectSessionFromYahooMeta(meta)
        const changeBps =
          parsed.activePrice !== null && parsed.previousClose !== null && parsed.previousClose > 0
            ? Math.round(((parsed.activePrice - parsed.previousClose) / parsed.previousClose) * 10_000)
            : null

        if (changeBps !== null) {
          validChangeSum += changeBps
          validChangeCount += 1
        }

        const marketTimeSec = finiteOrNull(meta.regularMarketTime)
        const observedAt = marketTimeSec ? new Date(marketTimeSec * 1000).toISOString() : fetchedAt

        quotes.push({
          symbol: sym,
          currency: String(meta.currency ?? 'USD'),
          sessionState: parsed.sessionState,
          regularMarketPrice: parsed.regularMarketPrice,
          previousClose: parsed.previousClose,
          preMarketPrice: parsed.preMarketPrice,
          postMarketPrice: parsed.postMarketPrice,
          overnightPrice: parsed.overnightPrice,
          activeReferencePrice: parsed.activePrice,
          activeChangeBps: changeBps,
          degradedFromOvernight: parsed.degradedFromOvernight,
          degradedReasonZh: parsed.degradedFromOvernight
            ? `夜盘实时源暂不可用，已诚实降级为 ${parsed.sessionState} 时段参考价`
            : null,
          degradedReasonEn: parsed.degradedFromOvernight
            ? `Overnight feed unavailable; honestly degraded to ${parsed.sessionState} session quote`
            : null,
          observedAt,
          credibility:
            parsed.activePrice !== null
              ? createCredibilityMetadata({
                  source: 'yahoo_v8_extended',
                  sourceUrl: url,
                  fetchedAt,
                  observedAt,
                  dataQuality: parsed.sessionState === 'CLOSED' ? 'DELAYED' : 'REALTIME_ESTIMATE',
                  methodology: `yahoo-session-${parsed.sessionState.toLowerCase()}`
                })
              : createUnavailableCredibility({
                  source: 'yahoo_v8_extended',
                  sourceUrl: url,
                  fetchedAt,
                  reasonCode: 'MISSING_PRICE',
                  reasonZh: `未获取到 ${sym} 有效行情报价`,
                  reasonEn: `No valid quote price returned for ${sym}`
                })
        })
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        quotes.push({
          symbol: sym,
          currency: 'USD',
          sessionState: 'CLOSED',
          regularMarketPrice: null,
          previousClose: null,
          preMarketPrice: null,
          postMarketPrice: null,
          overnightPrice: null,
          activeReferencePrice: null,
          activeChangeBps: null,
          degradedFromOvernight: true,
          degradedReasonZh: `夜盘及盘后行情接口暂不可用（${msg}）`,
          degradedReasonEn: `Extended/overnight quote endpoint unavailable (${msg})`,
          observedAt: null,
          credibility: createUnavailableCredibility({
            source: 'yahoo_v8_extended',
            sourceUrl: url,
            fetchedAt,
            reasonCode: 'QUOTE_UNAVAILABLE',
            reasonZh: `行情请求失败（${msg}）`,
            reasonEn: `Quote fetch failed (${msg})`
          })
        })
      }
    }

    const available = quotes.filter((q) => q.credibility.dataQuality !== 'UNAVAILABLE')
    return {
      quotes,
      qdiiOvernightReferenceBps: validChangeCount > 0 ? Math.round(validChangeSum / validChangeCount) : null,
      fetchedAt,
      credibility:
        available.length === 0
          ? createUnavailableCredibility({
              source: 'yahoo_v8_extended',
              fetchedAt,
              reasonCode: 'ALL_OVERNIGHT_QUOTES_UNAVAILABLE',
              reasonZh: '所有扩展时段与夜盘行情请求均失败',
              reasonEn: 'All extended-hours and overnight quote requests failed'
            })
          : createCredibilityMetadata({
              source: 'yahoo_v8_extended',
              fetchedAt,
              observedAt: fetchedAt,
              dataQuality: available.length === quotes.length ? 'REALTIME_ESTIMATE' : 'PARTIAL',
              methodology: 'us-extended-overnight-v1'
            })
    }
  }

  /**
   * 2. CNN Fear & Greed 1-Year Continuous History (`MarketIntelPolicy`).
   * Strictly parses real `fear_and_greed_historical.data`; NEVER fabricates +/- offsets!
   */
  public async fetchFearGreedTrend(options?: {
    lookbackDays?: number
    realMarketBarsFallback?: ReadonlyArray<{ date: string; spxClose: number; vixClose?: number | null }>
    signal?: AbortSignal
  }): Promise<FearGreedTrendResult> {
    const now = this.nowProvider()
    const fetchedAt = now.toISOString()
    const lookbackDays = Math.max(30, Math.min(400, Math.trunc(options?.lookbackDays ?? 365)))
    const startMs = now.getTime() - lookbackDays * 86_400_000
    const startDate = new Date(startMs).toISOString().slice(0, 10)
    const cnnUrl = `https://production.dataviz.cnn.io/index/fearandgreed/graphdata/${startDate}`

    try {
      const res = await this.fetchWithPolicy('intel', cnnUrl, 'application/json', options?.signal)
      if (!res.ok) throw new Error(`CNN F&G HTTP ${res.status}`)
      const json = (await res.json()) as {
        fear_and_greed?: {
          score?: number
          previous_close?: number
          previous_1_week?: number
          previous_1_month?: number
          previous_1_year?: number
        }
        fear_and_greed_historical?: {
          data?: Array<{ x?: number; y?: number; rating?: string }>
        }
      }

      const byDate = new Map<string, FearGreedHistoryPoint>()
      for (const row of json.fear_and_greed_historical?.data ?? []) {
        const ts = finiteOrNull(row.x)
        const y = finiteOrNull(row.y)
        if (ts === null || y === null || y < 0 || y > 100) continue
        const ms = ts > 1e11 ? ts : ts * 1000
        const date = new Date(ms).toISOString().slice(0, 10)
        const score = Math.round(y * 10) / 10
        byDate.set(date, {
          date,
          score,
          zone: classifyFearGreedZone(score),
          ratingLabel: String(row.rating ?? classifyFearGreedZone(score))
        })
      }

      const points = Array.from(byDate.values()).sort((a, b) => a.date.localeCompare(b.date))
      const latestPt = points[points.length - 1] ?? null
      const currentScore =
        finiteOrNull(json.fear_and_greed?.score) !== null
          ? Math.round((json.fear_and_greed!.score as number) * 10) / 10
          : latestPt?.score ?? null

      if (currentScore === null && points.length === 0) {
        throw new Error('CNN response contained zero historical points')
      }

      const findOnOrBefore = (daysAgo: number): number | null => {
        if (points.length === 0) return null
        const targetIso = new Date(now.getTime() - daysAgo * 86_400_000).toISOString().slice(0, 10)
        for (let i = points.length - 1; i >= 0; i -= 1) {
          if (points[i].date <= targetIso) return points[i].score
        }
        return null
      }

      return {
        currentScore,
        currentZone: currentScore !== null ? classifyFearGreedZone(currentScore) : null,
        oneDayAgoScore: finiteOrNull(json.fear_and_greed?.previous_close) ?? findOnOrBefore(1),
        oneWeekAgoScore: finiteOrNull(json.fear_and_greed?.previous_1_week) ?? findOnOrBefore(7),
        oneMonthAgoScore: finiteOrNull(json.fear_and_greed?.previous_1_month) ?? findOnOrBefore(30),
        oneYearAgoScore: finiteOrNull(json.fear_and_greed?.previous_1_year) ?? findOnOrBefore(365),
        points,
        sourceKind: 'cnn_historical',
        fetchedAt,
        credibility: createCredibilityMetadata({
          source: 'cnn_fear_and_greed',
          sourceUrl: cnnUrl,
          fetchedAt,
          observedAt: latestPt ? `${latestPt.date}T21:00:00Z` : fetchedAt,
          dataQuality: 'CONFIRMED',
          methodology: 'cnn-fear-greed-1y-historical'
        })
      }
    } catch {
      // Optional honest real-bars proxy ONLY when caller provides real historical market bars (never +/- fake offsets!)
      const bars = (options?.realMarketBarsFallback ?? [])
        .filter((b) => Number.isFinite(b.spxClose) && b.spxClose > 0)
        .sort((a, b) => a.date.localeCompare(b.date))

      if (bars.length >= 21) {
        const proxyPoints: FearGreedHistoryPoint[] = []
        for (let i = 20; i < bars.length; i += 1) {
          const slice = bars.slice(i - 20, i + 1)
          const ma20 = slice.reduce((acc, b) => acc + b.spxClose, 0) / slice.length
          const momPct = ((bars[i].spxClose - ma20) / ma20) * 100
          let score = Math.max(0, Math.min(100, 50 + momPct * 8))
          const vix = bars[i].vixClose
          if (typeof vix === 'number' && Number.isFinite(vix) && vix > 0) {
            const vixScore = Math.max(0, Math.min(100, 100 - (vix - 10) * 2.5))
            score = score * 0.5 + vixScore * 0.5
          }
          const rounded = Math.round(score * 10) / 10
          const zone = classifyFearGreedZone(rounded)
          proxyPoints.push({ date: bars[i].date, score: rounded, zone, ratingLabel: zone })
        }

        const last = proxyPoints[proxyPoints.length - 1]
        return {
          currentScore: last.score,
          currentZone: last.zone,
          oneDayAgoScore: proxyPoints.length >= 2 ? proxyPoints[proxyPoints.length - 2].score : null,
          oneWeekAgoScore: proxyPoints.length >= 6 ? proxyPoints[proxyPoints.length - 6].score : null,
          oneMonthAgoScore: proxyPoints.length >= 22 ? proxyPoints[proxyPoints.length - 22].score : null,
          oneYearAgoScore: proxyPoints.length >= 240 ? proxyPoints[0].score : null,
          points: proxyPoints,
          sourceKind: 'real_market_bars_proxy',
          fetchedAt,
          credibility: createCredibilityMetadata({
            source: 'real_market_bars_sentiment_proxy',
            fetchedAt,
            observedAt: `${last.date}T21:00:00Z`,
            dataQuality: 'REALTIME_ESTIMATE',
            methodology: 'real-bars-20d-momentum-and-vix-proxy'
          })
        }
      }

      return {
        currentScore: null,
        currentZone: null,
        oneDayAgoScore: null,
        oneWeekAgoScore: null,
        oneMonthAgoScore: null,
        oneYearAgoScore: null,
        points: [],
        sourceKind: 'unavailable',
        fetchedAt,
        credibility: createUnavailableCredibility({
          source: 'cnn_fear_and_greed',
          sourceUrl: cnnUrl,
          fetchedAt,
          reasonCode: 'CNN_FEAR_GREED_UNAVAILABLE',
          reasonZh: 'CNN 恐惧与贪婪历史曲线暂不可达，且无真实历史行情可计算代理值（不生成虚假偏移曲线）',
          reasonEn: 'CNN Fear & Greed 1Y history unavailable and no real bars provided (zero synthetic offset history)'
        })
      }
    }
  }

  /**
   * 3. XNDX Total-Return Monthly Matrix (plus optional ^NDX & ^GSPC price-return comparisons).
   * Strictly tags `methodology: 'TOTAL_RETURN' | 'PRICE_RETURN'` so ^NDX NEVER masquerades as ^XNDX!
   */
  public async fetchXndxMatrix(options?: {
    primarySymbol?: MonthlyMatrixBenchmarkSymbol
    includeComparisons?: boolean
    signal?: AbortSignal
  }): Promise<XndxMatrixBundle> {
    const now = this.nowProvider()
    const fetchedAt = now.toISOString()
    const currentYm = fetchedAt.slice(0, 7)
    const primarySymbol: MonthlyMatrixBenchmarkSymbol = options?.primarySymbol ?? '^XNDX'

    const fetchSingleMatrix = async (sym: MonthlyMatrixBenchmarkSymbol): Promise<XndxMatrixEntry> => {
      const methodology = sym === '^XNDX' ? 'TOTAL_RETURN' : 'PRICE_RETURN'
      const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?interval=1mo&range=20y`
      try {
        const res = await this.fetchWithPolicy('quote', url, 'application/json', options?.signal)
        if (!res.ok) throw new Error(`Yahoo monthly chart HTTP ${res.status}`)
        const json = (await res.json()) as {
          chart?: {
            result?: Array<{
              timestamp?: number[]
              indicators?: { quote?: Array<{ close?: Array<number | null> }> }
            }>
          }
        }
        const result = json.chart?.result?.[0]
        const timestamps = result?.timestamp ?? []
        const closes = result?.indicators?.quote?.[0]?.close ?? []
        const bars: MonthlyReturnBarInput[] = []
        for (let i = 0; i < timestamps.length && i < closes.length; i += 1) {
          const c = closes[i]
          if (typeof c !== 'number' || !Number.isFinite(c) || c <= 0) continue
          const barDate = new Date(timestamps[i] * 1000).toISOString().slice(0, 10)
          bars.push({ barDate, close: c })
        }

        if (bars.length < 2) {
          throw new Error(`Insufficient monthly bars for ${sym}`)
        }

        const matrix = computeMonthlyReturnsMatrix(bars, {
          currentYearMonth: currentYm
        })

        return {
          symbol: sym,
          methodology,
          matrix,
          credibility: createCredibilityMetadata({
            source: 'yahoo_v8_monthly_chart',
            sourceUrl: url,
            fetchedAt,
            observedAt: fetchedAt,
            dataQuality: 'CONFIRMED',
            methodology: methodology === 'TOTAL_RETURN' ? 'xndx-total-return-monthly' : 'index-price-return-monthly'
          })
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        return {
          symbol: sym,
          methodology,
          matrix: null,
          credibility: createUnavailableCredibility({
            source: 'yahoo_v8_monthly_chart',
            sourceUrl: url,
            fetchedAt,
            reasonCode: 'MATRIX_SERIES_UNAVAILABLE',
            reasonZh:
              sym === '^XNDX'
                ? `纳斯达克100全收益指数 (^XNDX) 历史数据暂不可达，已拒绝用价格指数 (^NDX) 冒充（${msg}）`
                : `${sym} 月度历史序列暂不可达（${msg}）`,
            reasonEn:
              sym === '^XNDX'
                ? `Nasdaq-100 Total Return (^XNDX) history unavailable; refusing to substitute price-return ^NDX (${msg})`
                : `Monthly history unavailable for ${sym} (${msg})`
          })
        }
      }
    }

    const primary = await fetchSingleMatrix(primarySymbol)
    const comparisons: XndxMatrixEntry[] = []
    if (options?.includeComparisons !== false) {
      const compSyms = (['^XNDX', '^NDX', '^GSPC'] as const).filter((s) => s !== primarySymbol)
      for (const cs of compSyms) {
        comparisons.push(await fetchSingleMatrix(cs))
      }
    }

    return {
      primarySymbol,
      primary,
      comparisons,
      fetchedAt
    }
  }

  /**
   * 4. Market Cap (equities) & ETF AUM Enrichment feeding `computeGroupedSquarifiedTreemap`.
   * Gracefully falls back to equal-weight grid when area weights are unavailable.
   */
  public async fetchHeatmapWithMarketCap(options?: {
    width?: number
    height?: number
    symbols?: ReadonlyArray<{
      symbol: string
      name: string
      groupId: string
      groupLabel: string
      instrumentKind: 'equity' | 'etf'
    }>
    signal?: AbortSignal
  }): Promise<HeatmapWithMarketCapResult> {
    const fetchedAt = this.nowProvider().toISOString()
    const universe = options?.symbols && options.symbols.length > 0 ? options.symbols : DEFAULT_HEATMAP_UNIVERSE
    const width = Math.max(200, Math.trunc(options?.width ?? 1000))
    const height = Math.max(150, Math.trunc(options?.height ?? 600))

    const items: HeatmapInstrumentEnrichment[] = []
    const symList = universe.map((u) => u.symbol.trim().toUpperCase()).join(',')
    const quoteUrl = `https://query1.finance.yahoo.com/v7/finance/quote?symbols=${encodeURIComponent(symList)}`

    const quoteBySym = new Map<string, Record<string, unknown>>()
    let fetchedQuoteOk = false
    try {
      const res = await this.fetchWithPolicy('quote', quoteUrl, 'application/json', options?.signal)
      if (res.ok) {
        const json = (await res.json()) as { quoteResponse?: { result?: Array<Record<string, unknown>> } }
        for (const row of json.quoteResponse?.result ?? []) {
          const s = String(row.symbol ?? '').trim().toUpperCase()
          if (s) quoteBySym.set(s, row)
        }
        fetchedQuoteOk = quoteBySym.size > 0
      }
    } catch {
      // Handled honestly via fallback layout
    }

    for (const u of universe) {
      const sym = u.symbol.trim().toUpperCase()
      const row = quoteBySym.get(sym)
      const marketCap = u.instrumentKind === 'equity' ? finiteOrNull(row?.marketCap) : null
      const etfAum =
        u.instrumentKind === 'etf'
          ? finiteOrNull(row?.totalAssets ?? row?.netAssets ?? row?.marketCap)
          : null
      const changePct = finiteOrNull(row?.regularMarketChangePercent)
      const changeBps = changePct !== null ? Math.round(changePct * 100) : null
      const aumAsOfDate = etfAum !== null ? fetchedAt.slice(0, 10) : null

      items.push({
        symbol: sym,
        name: u.name,
        groupId: u.groupId,
        groupLabel: u.groupLabel,
        instrumentKind: u.instrumentKind,
        marketCapUsd: marketCap,
        etfAumUsd: etfAum,
        aumAsOfDate,
        changeBps,
        dataQuality:
          marketCap !== null || etfAum !== null
            ? 'CONFIRMED'
            : changeBps !== null
              ? 'PARTIAL'
              : 'UNAVAILABLE'
      })
    }

    const layout = computeGroupedSquarifiedTreemap(
      items.map((it) => ({
        id: it.symbol,
        label: it.symbol,
        secondaryLabel: it.name,
        groupId: it.groupId,
        groupLabel: it.groupLabel,
        weight: it.instrumentKind === 'etf' ? it.etfAumUsd : it.marketCapUsd,
        changeBps: it.changeBps,
        meta: it
      })),
      { x: 0, y: 0, width, height },
      { groupHeaderHeight: 20, tilePadding: 1, missingWeightBehavior: 'equal_floor' }
    )

    return {
      items,
      layout,
      fetchedAt,
      credibility: fetchedQuoteOk
        ? createCredibilityMetadata({
            source: 'yahoo_v7_marketcap_aum',
            sourceUrl: quoteUrl,
            fetchedAt,
            observedAt: fetchedAt,
            dataQuality: layout.usedFallbackWeights ? 'PARTIAL' : 'CONFIRMED',
            currency: 'USD',
            methodology: layout.usedFallbackWeights
              ? 'treemap-partial-equal-fallback'
              : 'treemap-marketcap-and-etf-aum'
          })
        : createUnavailableCredibility({
            source: 'yahoo_v7_marketcap_aum',
            sourceUrl: quoteUrl,
            fetchedAt,
            reasonCode: 'MARKET_CAP_AUM_UNAVAILABLE',
            reasonZh: '市值与 ETF 规模接口暂不可达，已降级为等权重分组热力图',
            reasonEn: 'Market cap & ETF AUM feed unavailable; degraded to equal-weight grouped layout'
          })
    }
  }

  /**
   * 5. Categorized Market Indices Directory with true 52W Peak Drawdown (`MarketQuotePolicy`).
   */
  public async fetchCategorizedIndices(options?: {
    signal?: AbortSignal
  }): Promise<CategorizedIndicesBundle> {
    const fetchedAt = this.nowProvider().toISOString()
    const categories: Record<MarketIndexDirectoryCategory, CategorizedMarketIndexRow[]> = {
      us_broad: [],
      us_sectors: [],
      index_futures: [],
      global: []
    }

    let okCount = 0
    for (const spec of CATEGORIZED_MARKET_INDEX_DIRECTORY) {
      const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(spec.symbol)}?interval=1d&range=5d`
      try {
        const res = await this.fetchWithPolicy('quote', url, 'application/json', options?.signal)
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const json = (await res.json()) as {
          chart?: { result?: Array<{ meta?: Record<string, unknown> }> }
        }
        const meta = json.chart?.result?.[0]?.meta
        if (!meta) throw new Error('Empty chart meta')

        const price = finiteOrNull(meta.regularMarketPrice)
        const previousClose = finiteOrNull(meta.chartPreviousClose ?? meta.previousClose)
        const fiftyTwoWeekHigh = finiteOrNull(meta.fiftyTwoWeekHigh)
        const changeBps =
          price !== null && previousClose !== null && previousClose > 0
            ? Math.round(((price - previousClose) / previousClose) * 10_000)
            : null
        const drawdownFrom52wPeakBps = computeDrawdownFromPeakBps(price, fiftyTwoWeekHigh)

        if (price !== null) okCount += 1

        categories[spec.category].push({
          symbol: spec.symbol,
          nameZh: spec.nameZh,
          nameEn: spec.nameEn,
          category: spec.category,
          currency: spec.currency,
          isReferenceFuturesOnly: spec.isReferenceFuturesOnly,
          price,
          previousClose,
          changeBps,
          fiftyTwoWeekHigh,
          drawdownFrom52wPeakBps,
          credibility:
            price !== null
              ? createCredibilityMetadata({
                  source: 'yahoo_v8_index_chart',
                  sourceUrl: url,
                  fetchedAt,
                  observedAt: fetchedAt,
                  dataQuality: 'DELAYED',
                  currency: spec.currency,
                  methodology: spec.isReferenceFuturesOnly
                    ? 'index-futures-reference-only'
                    : 'spot-index-52w-drawdown'
                })
              : createUnavailableCredibility({
                  source: 'yahoo_v8_index_chart',
                  sourceUrl: url,
                  fetchedAt,
                  reasonCode: 'MISSING_INDEX_PRICE',
                  reasonZh: `${spec.nameZh} 报价缺失`,
                  reasonEn: `Missing quote for ${spec.nameEn}`
                })
        })
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        categories[spec.category].push({
          symbol: spec.symbol,
          nameZh: spec.nameZh,
          nameEn: spec.nameEn,
          category: spec.category,
          currency: spec.currency,
          isReferenceFuturesOnly: spec.isReferenceFuturesOnly,
          price: null,
          previousClose: null,
          changeBps: null,
          fiftyTwoWeekHigh: null,
          drawdownFrom52wPeakBps: null,
          credibility: createUnavailableCredibility({
            source: 'yahoo_v8_index_chart',
            sourceUrl: url,
            fetchedAt,
            reasonCode: 'INDEX_FETCH_FAILED',
            reasonZh: `${spec.nameZh} 行情暂不可用（${msg}）`,
            reasonEn: `${spec.nameEn} quote unavailable (${msg})`
          })
        })
      }
    }

    const total = CATEGORIZED_MARKET_INDEX_DIRECTORY.length
    return {
      categories,
      fetchedAt,
      credibility:
        okCount === 0
          ? createUnavailableCredibility({
              source: 'yahoo_v8_index_chart',
              fetchedAt,
              reasonCode: 'ALL_INDICES_UNAVAILABLE',
              reasonZh: '市场指数目录行情暂不可用，请稍后重试',
              reasonEn: 'Market index directory quotes currently unavailable'
            })
          : createCredibilityMetadata({
              source: 'yahoo_v8_index_chart',
              fetchedAt,
              observedAt: fetchedAt,
              dataQuality: okCount === total ? 'DELAYED' : 'PARTIAL',
              methodology: 'categorized-market-indices-52w'
            })
    }
  }

  /**
   * 6a. Pro P3 Single-Fund Full Holdings (Semi-Annual / Annual) via EastMoney F10 (`MarketIntelPolicy`).
   */
  public async fetchFundFullHoldings(
    fundCode: string,
    options?: { year?: number; signal?: AbortSignal }
  ): Promise<FundHoldingsReportSnapshot> {
    const cleanCode = fundCode.trim().toUpperCase()
    const fetchedAt = this.nowProvider().toISOString()
    const year = options?.year ?? this.nowProvider().getUTCFullYear()
    const url = `https://fundf10.eastmoney.com/FundArchivesDatas.aspx?type=jjcc&code=${encodeURIComponent(cleanCode)}&topline=200&year=${year}`

    try {
      const res = await this.fetchWithPolicy('intel', url, 'text/html', options?.signal)
      if (!res.ok) throw new Error(`F10 HTTP ${res.status}`)
      const html = await res.text()
      const reports = parseEastMoneyF10HoldingsHtml(cleanCode, html, fetchedAt)
      const preferred =
        reports.find((r) => r.disclosureScope === 'full_portfolio') ?? reports[0] ?? null
      if (!preferred) {
        throw new Error('No disclosed holdings rows found in F10 page')
      }
      return preferred
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      return {
        fundCode: cleanCode,
        reportDate: '',
        quarterLabel: '',
        disclosureScope: 'top10',
        totalDisclosedWeightBps: 0,
        holdings: [],
        credibility: createUnavailableCredibility({
          source: 'eastmoney_f10_disclosure',
          sourceUrl: url,
          fetchedAt,
          reasonCode: 'F10_HOLDINGS_UNAVAILABLE',
          reasonZh: `未能获取基金 ${cleanCode} 公开持仓明细（${msg}）`,
          reasonEn: `Failed to fetch public holdings disclosure for fund ${cleanCode} (${msg})`
        })
      }
    }
  }

  /**
   * 6b. Pro P13 Multi-Quarter Holdings History & Region Evolution (`MarketIntelPolicy`).
   */
  public async fetchFundQuarterlyHistory(
    fundCode: string,
    options?: { years?: readonly number[]; signal?: AbortSignal }
  ): Promise<FundQuarterlyHistoryBundle> {
    const cleanCode = fundCode.trim().toUpperCase()
    const fetchedAt = this.nowProvider().toISOString()
    const curYear = this.nowProvider().getUTCFullYear()
    const years =
      options?.years && options.years.length > 0 ? [...options.years] : [curYear, curYear - 1]

    const byDate = new Map<string, FundHoldingsReportSnapshot>()
    for (const yr of years) {
      const url = `https://fundf10.eastmoney.com/FundArchivesDatas.aspx?type=jjcc&code=${encodeURIComponent(cleanCode)}&topline=20&year=${yr}`
      try {
        const res = await this.fetchWithPolicy('intel', url, 'text/html', options?.signal)
        if (!res.ok) continue
        const html = await res.text()
        const parsed = parseEastMoneyF10HoldingsHtml(cleanCode, html, fetchedAt)
        for (const r of parsed) {
          if (!byDate.has(r.reportDate)) {
            byDate.set(r.reportDate, r)
          }
        }
      } catch {
        // Continue trying other years
      }
    }

    const reports = Array.from(byDate.values()).sort((a, b) => a.reportDate.localeCompare(b.reportDate))
    const evolutionInputs: FundQuarterlyDisclosureSnapshot[] = reports.map((r) => ({
      fundCode: r.fundCode,
      reportDate: r.reportDate,
      quarterLabel: r.quarterLabel,
      disclosureScope: r.disclosureScope,
      holdings: r.holdings.map((h) => ({
        underlyingSymbol: h.underlyingSymbol,
        underlyingName: h.underlyingName,
        weightBps: h.weightBps,
        market: h.market
      }))
    }))

    const evolution = computeFundQuarterlyHoldingsEvolution(evolutionInputs)

    return {
      fundCode: cleanCode,
      reports,
      evolution,
      credibility:
        reports.length > 0
          ? createCredibilityMetadata({
              source: 'eastmoney_f10_disclosure',
              fetchedAt,
              observedAt: fetchedAt,
              effectiveDate: reports[reports.length - 1].reportDate,
              dataQuality: combineDataQuality(reports.map((r) => r.credibility.dataQuality)),
              methodology: 'f10-multi-quarter-evolution'
            })
          : createUnavailableCredibility({
              source: 'eastmoney_f10_disclosure',
              fetchedAt,
              reasonCode: 'NO_QUARTERLY_HISTORY',
              reasonZh: `未能获取到基金 ${cleanCode} 历史季度持仓披露`,
              reasonEn: `No multi-quarter holdings disclosures available for fund ${cleanCode}`
            })
    }
  }
}
