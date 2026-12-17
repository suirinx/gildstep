// Round 4 Public Market Radar Service (G1–G8) for Gildstep Desktop.
// STRICT PRIVACY INVARIANT: All outbound requests are strictly read-only public market feeds
// (Yahoo Finance, Tencent Public US Quote, CNN Fear & Greed JSON) with ZERO user ledger,
// account, holding, or credential data ever sent.
// STRICT VALUATION INVARIANT: US Index Futures (`ES=F`, `NQ=F`, `YM=F`) are strictly tagged
// `isReferenceFuturesOnly: true` for pre-market/overnight sentiment reference ONLY and NEVER
// touch `quoteService` spot holding valuations.

import fs from 'node:fs'
import path from 'node:path'
import {
  BASELINE_13F_INSTITUTIONS,
  BASELINE_CONGRESS_DISCLOSURES,
  BASELINE_INSIDER_FORM4_DISCLOSURES,
  HOT_QDII_ESTIMATE_FUNDS,
  US_HEATMAP_CATALOG,
  US_HOT_CONCEPT_THEMES,
  US_INDEX_FUTURES_SPECS,
  classifyFearGreedZone,
  computeConceptThemePerformance,
  computeFallbackFearGreedFromMarketData,
  computeMonthlyReturnsMatrix,
  FEAR_GREED_ZONE_META,
  type ConceptQuoteSnapshot,
  type ConceptThemePerformanceItem,
  type CongressTradeDisclosure,
  type FearGreedFactorItem,
  type FearGreedSnapshot,
  type InsiderForm4Disclosure,
  type Institutional13FInstitution,
  type MonthlyMatrixBenchmarkSymbol,
  type MonthlyReturnBarInput,
  type MonthlyReturnsMatrixResult,
  type UsHeatmapCategory
} from '../../../shared/engine/marketIntelligencePack'
import {
  computeSafeChangeMetrics,
  encodeYahooChartSymbolOnce,
  resolveYahooSafePreviousClose
} from '../../../shared/engine/marketQuoteNormalizer'
import type { Market } from '../../../shared/types/domain'
import type { QuoteSessionClient } from './sessionClient'
import {
  buildQdiiReferenceEstimate,
  formatBeijingTimestamp,
  type QdiiReferenceEstimate
} from './wavecPublicMarketService'

export type MarketRadarSessionMode = 'current' | 'last_close'

export interface RadarIndexQuoteCard {
  symbol: string
  nameZh: string
  nameEn: string
  shortLabelZh: string
  shortLabelEn: string
  market: Market
  currency: 'USD'
  price: number | null
  prevClose: number | null
  changePct: number | null
  changeBps: number | null
  isReferenceFuturesOnly: boolean
  observedAt: string | null
  source: string
}

export interface RadarHeatmapTile {
  symbol: string
  name: string
  category: UsHeatmapCategory
  monogram: string
  accentColor: string
  isEtf: boolean
  price: number | null
  prevClose: number | null
  changeBps: number | null
  changePct: number | null
  sessionMode: MarketRadarSessionMode
  source: string
}

export type { MonthlyMatrixBenchmarkSymbol }

export interface MarketRadarSnapshot {
  fetchedAt: string
  sessionMode: MarketRadarSessionMode
  usBenchmarks: RadarIndexQuoteCard[]
  usIndexFutures: RadarIndexQuoteCard[]
  fearGreed: FearGreedSnapshot
  heatmapTiles: RadarHeatmapTile[]
  conceptThemes: ConceptThemePerformanceItem[]
  monthlyMatrixSymbol: MonthlyMatrixBenchmarkSymbol
  monthlyMatrices: {
    '^NDX': MonthlyReturnsMatrixResult
    '^XNDX'?: MonthlyReturnsMatrixResult
    '^GSPC': MonthlyReturnsMatrixResult
    QQQ?: MonthlyReturnsMatrixResult
  }
  disclosures13f: readonly Institutional13FInstitution[]
  congressDisclosures: readonly CongressTradeDisclosure[]
  insiderForm4Disclosures: readonly InsiderForm4Disclosure[]
  hotQdiiEstimates: QdiiReferenceEstimate[]
  liveUsQuotesBySymbol: Record<string, { price: number; changeBps: number; changePct: number }>
  usdCnyFx: {
    rate: number | null
    changeBps: number | null
    observedAt: string | null
    source: string
  }
  offlineFallback: boolean
}

export interface MarketRadarFetchInput {
  sessionMode?: MarketRadarSessionMode
  monthlyMatrixSymbol?: MonthlyMatrixBenchmarkSymbol
  forceRefresh?: boolean
  locale?: 'zh-CN' | 'en'
}

export interface MarketRadarServiceDeps {
  sessionClient: QuoteSessionClient
  /** Dedicated MarketIntelPolicy client for CNN Fear & Greed (never mixed into MarketQuotePolicy). */
  intelSessionClient?: QuoteSessionClient
  nowProvider?: () => Date
  signal?: AbortSignal
  cacheTtlMs?: number
}

interface YahooChartMeta {
  regularMarketPrice?: number | null
  previousClose?: number | null
  chartPreviousClose?: number | null
  preMarketPrice?: number | null
  postMarketPrice?: number | null
  regularMarketTime?: number | null
}

interface YahooChartPayload {
  chart?: {
    result?: Array<{
      meta?: YahooChartMeta
      timestamp?: Array<number | null>
      indicators?: {
        quote?: Array<{
          close?: Array<number | null>
        }>
      }
    }>
  }
}

interface CnnFearGreedPayload {
  fear_and_greed?: {
    score?: number | null
    rating?: string | null
    timestamp?: string | null
    previous_close?: number | null
    previous_1_week?: number | null
    previous_1_month?: number | null
    previous_1_year?: number | null
  }
  market_momentum_sp500?: { score?: number | null; rating?: string | null }
  stock_price_strength?: { score?: number | null; rating?: string | null }
  stock_price_breadth?: { score?: number | null; rating?: string | null }
  put_call_options?: { score?: number | null; rating?: string | null }
  market_volatility_vix?: { score?: number | null; rating?: string | null }
  junk_bond_demand?: { score?: number | null; rating?: string | null }
  safe_haven_demand?: { score?: number | null; rating?: string | null }
}

const US_SPOT_INDEX_SPECS = [
  {
    symbol: '^NDX',
    nameZh: '纳斯达克 100',
    nameEn: 'Nasdaq-100',
    shortLabelZh: '纳指 100',
    shortLabelEn: 'Nasdaq-100'
  },
  {
    symbol: '^GSPC',
    nameZh: '标普 500',
    nameEn: 'S&P 500',
    shortLabelZh: '标普 500',
    shortLabelEn: 'S&P 500'
  },
  {
    symbol: '^DJI',
    nameZh: '道琼斯工业',
    nameEn: 'Dow Jones',
    shortLabelZh: '道指',
    shortLabelEn: 'Dow'
  }
] as const

const CNN_FEAR_GREED_URL = 'https://production.dataviz.cnn.io/index/fearandgreed/graphdata'

function safePos(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) && v > 0 ? v : null
  if (typeof v === 'string') {
    const n = Number(v.trim())
    return Number.isFinite(n) && n > 0 ? n : null
  }
  return null
}

function safeFinite(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  if (typeof v === 'string') {
    const n = Number(v.trim())
    return Number.isFinite(n) ? n : null
  }
  return null
}

/**
 * Pure parser for CNN Fear & Greed JSON (`production.dataviz.cnn.io/index/fearandgreed/graphdata`).
 */
export function parseCnnFearGreedPayload(
  payload: unknown,
  nowIso: string
): FearGreedSnapshot | null {
  if (!payload || typeof payload !== 'object') return null
  const root = payload as CnnFearGreedPayload
  const fg = root.fear_and_greed
  if (!fg || typeof fg.score !== 'number' || !Number.isFinite(fg.score)) return null

  const score = Math.max(0, Math.min(100, Math.round(fg.score)))
  const zone = classifyFearGreedZone(score)
  const meta = FEAR_GREED_ZONE_META[zone]

  const factorDefs: Array<{
    key: keyof Omit<CnnFearGreedPayload, 'fear_and_greed'>
    id: string
    nameZh: string
    nameEn: string
  }> = [
    { key: 'market_momentum_sp500', id: 'momentum_sp500', nameZh: '市场动量 (标普500)', nameEn: 'Market Momentum (S&P 500)' },
    { key: 'stock_price_strength', id: 'price_strength', nameZh: '股价强度 (52周新高)', nameEn: 'Stock Price Strength' },
    { key: 'stock_price_breadth', id: 'price_breadth', nameZh: '市场广度', nameEn: 'Stock Price Breadth' },
    { key: 'put_call_options', id: 'put_call', nameZh: '期权看跌/看涨比', nameEn: 'Put and Call Options' },
    { key: 'market_volatility_vix', id: 'volatility_vix', nameZh: '市场波动率 (VIX)', nameEn: 'Market Volatility (VIX)' },
    { key: 'junk_bond_demand', id: 'junk_bond', nameZh: '高收益债需求', nameEn: 'Junk Bond Demand' },
    { key: 'safe_haven_demand', id: 'safe_haven', nameZh: '避险资产需求', nameEn: 'Safe Haven Demand' }
  ]

  const factors: FearGreedFactorItem[] = []
  for (const def of factorDefs) {
    const raw = root[def.key]
    const fScore = safeFinite(raw?.score)
    if (fScore === null) continue
    const clamped = Math.max(0, Math.min(100, Math.round(fScore)))
    const fZone = classifyFearGreedZone(clamped)
    factors.push({
      id: def.id,
      nameZh: def.nameZh,
      nameEn: def.nameEn,
      score: clamped,
      zone: fZone,
      signalValueLabel: `${clamped}/100`
    })
  }

  const roundNullable = (v: unknown): number | null => {
    const n = safeFinite(v)
    return n === null ? null : Math.max(0, Math.min(100, Math.round(n)))
  }

  return {
    score,
    zone,
    labelZh: meta.zh,
    labelEn: meta.en,
    previousClose: roundNullable(fg.previous_close),
    oneWeekAgo: roundNullable(fg.previous_1_week),
    oneMonthAgo: roundNullable(fg.previous_1_month),
    oneYearAgo: roundNullable(fg.previous_1_year),
    factors,
    source: 'cnn_fear_greed',
    isFallback: false,
    asOfIso: typeof fg.timestamp === 'string' && fg.timestamp.trim() ? fg.timestamp : nowIso
  }
}

/**
 * Pure parser for Tencent Public US Batch Quote (`https://qt.gtimg.cn/q=usNVDA,usAAPL,...`).
 * Format: `v_usNVDA="200~NVIDIA~NVDA.OQ~138.50~135.00~136.20~...~3.50~2.59~...";`
 */
export function parseTencentUsBatchResponse(
  rawBody: string
): Map<string, { price: number; prevClose: number; changeBps: number; changePct: number }> {
  const out = new Map<string, { price: number; prevClose: number; changeBps: number; changePct: number }>()
  if (!rawBody) return out
  const lineRe = /v_us([A-Za-z0-9._-]+)="([^"]*)";/g
  let match: RegExpExecArray | null
  while ((match = lineRe.exec(rawBody)) !== null) {
    const symKey = match[1].trim().toUpperCase().replace(/_/g, '.')
    const fields = match[2].split('~')
    if (fields.length < 6) continue
    const price = safePos(fields[3])
    const prevClose = safePos(fields[4])
    if (price === null || prevClose === null) continue
    const rawPct = safeFinite(fields[32])
    const changePct =
      rawPct !== null
        ? Math.round(rawPct * 100) / 100
        : Math.round(((price - prevClose) / prevClose) * 10_000) / 100
    const changeBps = Math.round(changePct * 100)
    out.set(symKey, { price, prevClose, changeBps, changePct })
  }
  return out
}

/**
 * Pure parser extracting an accurate latest quote & previous daily close from Yahoo `/v8/finance/chart`.
 * Round 6 (R6-01..R6-03): NEVER uses `chartPreviousClose` on multi-day ranges (`5d`, `1y`, etc.);
 * returns `prevClose: null, changePct: null, changeBps: null` when no reliable prior-day close exists.
 */
export function parseYahooChartLatestQuote(
  payload: unknown,
  sessionMode: MarketRadarSessionMode = 'current',
  rangeHint: string = '5d'
): {
  price: number | null
  prevClose: number | null
  changePct: number | null
  changeBps: number | null
  observedAt: string | null
  closes: number[]
} {
  if (!payload || typeof payload !== 'object') {
    return { price: null, prevClose: null, changePct: null, changeBps: null, observedAt: null, closes: [] }
  }
  const result = (payload as YahooChartPayload).chart?.result?.[0]
  if (!result) {
    return { price: null, prevClose: null, changePct: null, changeBps: null, observedAt: null, closes: [] }
  }
  const meta = (result.meta ?? {}) as Record<string, unknown>
  const timestamps = Array.isArray(result.timestamp) ? result.timestamp : []
  const rawCloses = result.indicators?.quote?.[0]?.close ?? []
  const closes = rawCloses.filter((c): c is number => typeof c === 'number' && Number.isFinite(c) && c > 0)

  const regularPrice = safePos(meta.regularMarketPrice) ?? (closes.length > 0 ? closes[closes.length - 1] : null)
  const extendedPrice =
    sessionMode === 'current'
      ? (safePos(meta.preMarketPrice) ?? safePos(meta.postMarketPrice) ?? regularPrice)
      : regularPrice

  const prevClose = resolveYahooSafePreviousClose({
    meta,
    timestamps,
    closes: rawCloses,
    range: rangeHint,
    interval: '1d'
  })

  const price = extendedPrice
  const { changePct, changeBps } = computeSafeChangeMetrics(price, prevClose)
  const observedAt =
    typeof meta.regularMarketTime === 'number' && meta.regularMarketTime > 0
      ? new Date(meta.regularMarketTime * 1000).toISOString()
      : null

  return { price, prevClose, changePct, changeBps, observedAt, closes }
}

/**
 * Pure parser converting Yahoo 10-year monthly `/v8/finance/chart?interval=1mo&range=10y`
 * into `MonthlyReturnBarInput[]` for `computeMonthlyReturnsMatrix`.
 */
export function parseYahooMonthlyBars(payload: unknown): MonthlyReturnBarInput[] {
  if (!payload || typeof payload !== 'object') return []
  const result = (payload as YahooChartPayload).chart?.result?.[0]
  if (!result) return []
  const timestamps = Array.isArray(result.timestamp) ? result.timestamp : []
  const closes = result.indicators?.quote?.[0]?.close ?? []
  const bars: MonthlyReturnBarInput[] = []
  for (let i = 0; i < timestamps.length; i += 1) {
    const ts = timestamps[i]
    const close = safePos(closes[i])
    if (typeof ts !== 'number' || !Number.isFinite(ts) || ts <= 0 || close === null) continue
    const barDate = new Date(ts * 1000).toISOString().slice(0, 10)
    bars.push({ barDate, close })
  }
  return bars
}

async function fetchYahooChartRaw(
  symbol: string,
  interval: string,
  range: string,
  sessionClient: QuoteSessionClient,
  signal?: AbortSignal
): Promise<unknown | null> {
  const hosts = ['query1.finance.yahoo.com', 'query2.finance.yahoo.com'] as const
  for (const host of hosts) {
    const url = `https://${host}/v8/finance/chart/${encodeYahooChartSymbolOnce(symbol)}?interval=${encodeURIComponent(interval)}&range=${encodeURIComponent(range)}`
    try {
      const res = await sessionClient.fetch(url, {
        headers: { Accept: 'application/json' },
        timeoutMs: 5_000,
        signal
      })
      if (res.status >= 200 && res.status < 300) {
        return res.json()
      }
    } catch {
      // try next host
    }
  }
  return null
}

async function fetchUsQuotesBatch(
  symbols: readonly string[],
  sessionMode: MarketRadarSessionMode,
  sessionClient: QuoteSessionClient,
  signal?: AbortSignal
): Promise<Map<string, { price: number; prevClose: number; changeBps: number; changePct: number; source: string }>> {
  const resultMap = new Map<
    string,
    { price: number; prevClose: number; changeBps: number; changePct: number; source: string }
  >()
  const unique = Array.from(new Set(symbols.map((s) => s.trim().toUpperCase()).filter(Boolean)))
  const chunkSize = 35
  const chunks: string[][] = []
  for (let i = 0; i < unique.length; i += chunkSize) {
    chunks.push(unique.slice(i, i + chunkSize))
  }

  // Primary ultra-fast public batch via Tencent US quotes (`qt.gtimg.cn`)
  await Promise.all(
    chunks.map(async (chunk) => {
      const qList = chunk.map((sym) => `us${sym.replace(/\./g, '_')}`).join(',')
      const url = `https://qt.gtimg.cn/q=${encodeURIComponent(qList)}`
      try {
        const res = await sessionClient.fetch(url, {
          headers: { Referer: 'https://gu.qq.com/' },
          timeoutMs: 4_500,
          signal
        })
        if (res.status < 200 || res.status >= 300) return
        const parsed = parseTencentUsBatchResponse(res.text())
        for (const [sym, q] of parsed.entries()) {
          resultMap.set(sym, { ...q, source: 'tencent_qt' })
        }
      } catch {
        // fall through to Yahoo selective fallback below
      }
    })
  )

  // Selective Yahoo fallback for flagship symbols missed by Tencent (bounded <= 12 symbols)
  const missingFlagships = unique
    .filter((sym) => !resultMap.has(sym))
    .slice(0, 12)

  if (missingFlagships.length > 0) {
    let idx = 0
    const workers = Array.from({ length: Math.min(4, missingFlagships.length) }, async () => {
      while (idx < missingFlagships.length) {
        const cur = missingFlagships[idx]
        idx += 1
        const payload = await fetchYahooChartRaw(cur.replace(/\./g, '-'), '1d', '5d', sessionClient, signal)
        const q = parseYahooChartLatestQuote(payload, sessionMode)
        if (q.price !== null && q.prevClose !== null && q.changeBps !== null && q.changePct !== null) {
          resultMap.set(cur, {
            price: q.price,
            prevClose: q.prevClose,
            changeBps: q.changeBps,
            changePct: q.changePct,
            source: 'yahoo_v8'
          })
        }
      }
    })
    await Promise.all(workers)
  }

  return resultMap
}

function computePriceVsMaPct(closes: readonly number[], period = 125): number | null {
  if (closes.length < 10) return null
  const slice = closes.slice(-Math.min(period, closes.length))
  const ma = slice.reduce((acc, v) => acc + v, 0) / slice.length
  const latest = closes[closes.length - 1]
  if (ma <= 0 || latest <= 0) return null
  return Math.round(((latest - ma) / ma) * 10_000) / 100
}

export class MarketRadarPublicService {
  private readonly sessionClient: QuoteSessionClient
  private readonly intelSessionClient: QuoteSessionClient
  private readonly nowProvider: () => Date
  private readonly cacheTtlMs: number
  private cachedSnapshot: { key: string; expiresAtMs: number; snapshot: MarketRadarSnapshot } | null = null

  constructor(deps: MarketRadarServiceDeps) {
    this.sessionClient = deps.sessionClient
    this.intelSessionClient =
      deps.intelSessionClient ??
      (typeof deps.sessionClient.createIntelPolicyClient === 'function'
        ? deps.sessionClient.createIntelPolicyClient()
        : deps.sessionClient)
    this.nowProvider = deps.nowProvider ?? (() => new Date())
    this.cacheTtlMs = Math.max(5_000, deps.cacheTtlMs ?? 60_000)
  }

  public clearCache(): void {
    this.cachedSnapshot = null
  }

  public async getSnapshot(
    input: MarketRadarFetchInput = {},
    signal?: AbortSignal
  ): Promise<MarketRadarSnapshot> {
    const sessionMode: MarketRadarSessionMode = input.sessionMode === 'last_close' ? 'last_close' : 'current'
    const monthlyMatrixSymbol: MonthlyMatrixBenchmarkSymbol =
      input.monthlyMatrixSymbol === '^GSPC'
        ? '^GSPC'
        : input.monthlyMatrixSymbol === '^XNDX'
          ? '^XNDX'
          : input.monthlyMatrixSymbol === 'QQQ'
            ? 'QQQ'
            : '^NDX'
    const locale: 'zh-CN' | 'en' = input.locale === 'en' ? 'en' : 'zh-CN'
    const now = this.nowProvider()
    const nowMs = now.getTime()
    const cacheKey = `${sessionMode}:${locale}`

    if (
      !input.forceRefresh &&
      this.cachedSnapshot &&
      this.cachedSnapshot.key === cacheKey &&
      nowMs < this.cachedSnapshot.expiresAtMs
    ) {
      return {
        ...this.cachedSnapshot.snapshot,
        monthlyMatrixSymbol
      }
    }

    const nowIso = now.toISOString()

    // Collect all symbols needed for Heatmap (94) + Concept Themes + Hot QDII proxies
    const allUsSymbols = new Set<string>()
    for (const item of US_HEATMAP_CATALOG) allUsSymbols.add(item.symbol)
    for (const theme of US_HOT_CONCEPT_THEMES) {
      for (const sym of theme.symbols) allUsSymbols.add(sym)
    }
    for (const qdii of HOT_QDII_ESTIMATE_FUNDS) {
      for (const h of qdii.topHoldings) {
        if (h.market === 'US') allUsSymbols.add(h.symbol)
      }
    }

    // Parallel public fetches:
    // 1. US Spot Benchmarks (^NDX, ^GSPC, ^DJI) + US Index Futures (NQ=F, ES=F, YM=F)
    // 2. CNN Fear & Greed JSON (strictly via MarketIntelPolicy, with Yahoo ^VIX + SPY + QQQ fallback)
    // 3. Batch US Heatmap & Concept Quotes
    // 4. 10-year monthly bars for ^NDX & ^GSPC
    // 5. Real USD/CNY FX quote (CNY=X) for honest QDII currency adjustment
    const [
      spotPayloads,
      futuresPayloads,
      cnnPayload,
      usQuoteMap,
      ndxMonthlyPayload,
      xndxMonthlyPayload,
      spxMonthlyPayload,
      usdCnyFxPayload
    ] = await Promise.all([
      Promise.all(
        US_SPOT_INDEX_SPECS.map((spec) =>
          fetchYahooChartRaw(spec.symbol, '1d', '5d', this.sessionClient, signal)
        )
      ),
      Promise.all(
        US_INDEX_FUTURES_SPECS.map((spec) =>
          fetchYahooChartRaw(spec.symbol, '1d', '5d', this.sessionClient, signal)
        )
      ),
      (async () => {
        try {
          const res = await this.intelSessionClient.fetch(CNN_FEAR_GREED_URL, {
            headers: {
              Accept: 'application/json',
              Referer: 'https://www.cnn.com/markets/fear-and-greed',
              'User-Agent':
                'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
            },
            timeoutMs: 4_000,
            signal
          })
          if (res.status >= 200 && res.status < 300) {
            return parseCnnFearGreedPayload(res.json(), nowIso)
          }
        } catch {
          // Graceful fallback below
        }
        return null
      })(),
      fetchUsQuotesBatch(Array.from(allUsSymbols), sessionMode, this.sessionClient, signal),
      fetchYahooChartRaw('^NDX', '1mo', '10y', this.sessionClient, signal),
      fetchYahooChartRaw('^XNDX', '1mo', '10y', this.sessionClient, signal),
      fetchYahooChartRaw('^GSPC', '1mo', '10y', this.sessionClient, signal),
      fetchYahooChartRaw('CNY=X', '1d', '5d', this.sessionClient, signal)
    ])

    const usBenchmarks: RadarIndexQuoteCard[] = US_SPOT_INDEX_SPECS.map((spec, idx) => {
      const q = parseYahooChartLatestQuote(spotPayloads[idx], sessionMode)
      return {
        symbol: spec.symbol,
        nameZh: spec.nameZh,
        nameEn: spec.nameEn,
        shortLabelZh: spec.shortLabelZh,
        shortLabelEn: spec.shortLabelEn,
        market: 'US',
        currency: 'USD',
        price: q.price,
        prevClose: q.prevClose,
        changePct: q.changePct,
        changeBps: q.changeBps,
        isReferenceFuturesOnly: false,
        observedAt: q.observedAt,
        source: q.price !== null ? 'yahoo_v8' : 'offline_unavailable'
      }
    })

    const usIndexFutures: RadarIndexQuoteCard[] = US_INDEX_FUTURES_SPECS.map((spec, idx) => {
      const q = parseYahooChartLatestQuote(futuresPayloads[idx], 'current')
      return {
        symbol: spec.symbol,
        nameZh: spec.nameZh,
        nameEn: spec.nameEn,
        shortLabelZh: spec.shortLabelZh,
        shortLabelEn: spec.shortLabelEn,
        market: 'US',
        currency: 'USD',
        price: q.price,
        prevClose: q.prevClose,
        changePct: q.changePct,
        changeBps: q.changeBps,
        isReferenceFuturesOnly: true,
        observedAt: q.observedAt,
        source: q.price !== null ? 'yahoo_v8' : 'offline_unavailable'
      }
    })

    // Fear & Greed: live CNN primary -> deterministic market-data fallback from live ^VIX + SPY + QQQ
    let fearGreed: FearGreedSnapshot
    if (cnnPayload) {
      fearGreed = cnnPayload
    } else {
      const [vixRaw, spyRaw, qqqRaw] = await Promise.all([
        fetchYahooChartRaw('^VIX', '1d', '5d', this.sessionClient, signal),
        fetchYahooChartRaw('SPY', '1d', '6mo', this.sessionClient, signal),
        fetchYahooChartRaw('QQQ', '1d', '6mo', this.sessionClient, signal)
      ])
      const vixQ = parseYahooChartLatestQuote(vixRaw, 'current')
      const spyQ = parseYahooChartLatestQuote(spyRaw, 'current')
      const qqqQ = parseYahooChartLatestQuote(qqqRaw, 'current')
      fearGreed = computeFallbackFearGreedFromMarketData({
        vixLevel: vixQ.price,
        spyPriceVsMa125Pct: computePriceVsMaPct(spyQ.closes, 125),
        qqqPriceVsMa125Pct: computePriceVsMaPct(qqqQ.closes, 125),
        asOfIso: nowIso
      })
    }

    // 94-instrument US Heatmap tiles
    const heatmapTiles: RadarHeatmapTile[] = US_HEATMAP_CATALOG.map((item) => {
      const q = usQuoteMap.get(item.symbol)
      return {
        symbol: item.symbol,
        name: item.name,
        category: item.category,
        monogram: item.monogram,
        accentColor: item.accentColor,
        isEtf: Boolean(item.isEtf),
        price: q?.price ?? null,
        prevClose: q?.prevClose ?? null,
        changeBps: q?.changeBps ?? null,
        changePct: q?.changePct ?? null,
        sessionMode,
        source: q?.source ?? 'offline_unavailable'
      }
    })

    // 10 Hot Concept Themes rollup
    const conceptQuoteMap = new Map<string, ConceptQuoteSnapshot>()
    for (const [sym, q] of usQuoteMap.entries()) {
      conceptQuoteMap.set(sym, {
        symbol: sym,
        price: q.price,
        changeBps: q.changeBps,
        changePct: q.changePct
      })
    }
    const conceptThemes = computeConceptThemePerformance(US_HOT_CONCEPT_THEMES, conceptQuoteMap)

    // Monthly Returns Matrices (^NDX, ^XNDX total-return & ^GSPC)
    const ndxMatrix = computeMonthlyReturnsMatrix(parseYahooMonthlyBars(ndxMonthlyPayload))
    const xndxMatrix = computeMonthlyReturnsMatrix(parseYahooMonthlyBars(xndxMonthlyPayload))
    const spxMatrix = computeMonthlyReturnsMatrix(parseYahooMonthlyBars(spxMonthlyPayload))

    // Real USD/CNY FX quote (NEVER fabricate 0 bps or hardcoded 7.25 when unavailable!)
    const parsedFx = parseYahooChartLatestQuote(usdCnyFxPayload, 'current')
    const usdCnyFx = {
      rate: parsedFx.price,
      changeBps: parsedFx.changeBps,
      observedAt: parsedFx.observedAt,
      source: parsedFx.price !== null ? 'yahoo_v8' : 'offline_unavailable'
    }

    const liveUsQuotesBySymbol: Record<string, { price: number; changeBps: number; changePct: number }> = {}
    for (const [sym, q] of usQuoteMap.entries()) {
      liveUsQuotesBySymbol[sym] = {
        price: q.price,
        changeBps: q.changeBps,
        changePct: q.changePct
      }
    }

    // Hot 28 QDII Multi-Session Estimates (strictly reference-only, live-quoted constituents only!)
    const beijingTime = formatBeijingTimestamp(now, locale)
    const hotQdiiEstimates: QdiiReferenceEstimate[] = HOT_QDII_ESTIMATE_FUNDS.map((fund) => {
      const isUsdShare = fund.currency === 'USD'
      // Only include constituents that actually have a live quote (never inject 0% for unquoted tickers!)
      const liveConstituents = fund.topHoldings
        .map((h) => {
          const live = usQuoteMap.get(h.symbol.toUpperCase())
          if (!live) return null
          return {
            symbol: h.symbol,
            weightBps: h.weightBps,
            changeBps: live.changeBps
          }
        })
        .filter((x): x is { symbol: string; weightBps: number; changeBps: number } => x !== null)

      const fxUnavailable = !isUsdShare && usdCnyFx.changeBps === null
      const unavailableReason =
        liveConstituents.length === 0
          ? 'MISSING_CONSTITUENT_QUOTES'
          : fxUnavailable
            ? 'MISSING_FX_RATE'
            : null

      return buildQdiiReferenceEstimate({
        fundCode: fund.fundCode,
        fundName: locale === 'en' ? fund.fundNameEn : fund.fundNameZh,
        fundNameZh: fund.fundNameZh,
        fundNameEn: fund.fundNameEn,
        session: sessionMode === 'current' ? 'intraday' : 'close_estimate',
        // Catalog hot-list items do not invent a fake official NAV (0 renders as '--')
        prevOfficialNavScaled: 0,
        constituents: liveConstituents,
        fxPair: isUsdShare ? 'USD/USD' : 'USD/CNY',
        fxChangeBps: isUsdShare ? 0 : (usdCnyFx.changeBps ?? 0),
        ytdReturnBps: fund.defaultYtdReturnBps ?? undefined,
        disclosureDate: '2026-09-30',
        asOfBeijingTime: beijingTime,
        locale,
        officialNavStatus: 'pending',
        isUsdShare,
        dataQuality: unavailableReason
          ? 'UNAVAILABLE'
          : liveConstituents.length < fund.topHoldings.length
            ? 'PARTIAL'
            : 'REALTIME_ESTIMATE',
        unavailableReason
      })
    })

    const anyLive =
      usBenchmarks.some((b) => b.price !== null) ||
      usIndexFutures.some((f) => f.price !== null) ||
      usQuoteMap.size > 0 ||
      Boolean(cnnPayload)

    const snapshot: MarketRadarSnapshot = {
      fetchedAt: nowIso,
      sessionMode,
      usBenchmarks,
      usIndexFutures,
      fearGreed,
      heatmapTiles,
      conceptThemes,
      monthlyMatrixSymbol,
      monthlyMatrices: {
        '^NDX': ndxMatrix,
        '^XNDX': xndxMatrix,
        '^GSPC': spxMatrix
      },
      disclosures13f: BASELINE_13F_INSTITUTIONS,
      congressDisclosures: BASELINE_CONGRESS_DISCLOSURES,
      insiderForm4Disclosures: BASELINE_INSIDER_FORM4_DISCLOSURES,
      hotQdiiEstimates,
      liveUsQuotesBySymbol,
      usdCnyFx,
      offlineFallback: !anyLive
    }

    this.cachedSnapshot = {
      key: cacheKey,
      expiresAtMs: nowMs + this.cacheTtlMs,
      snapshot
    }
    return snapshot
  }
}

export interface PersistedManualFundDisclosure {
  fundCode: string
  fundName?: string
  disclosureDate: string
  source: 'user_calibrated'
  updatedAt: string
  holdings: Array<{
    underlyingSymbol: string
    underlyingName: string
    weightBps: number
    market?: Market | null
    sector?: string
    region?: string
  }>
}

/**
 * Persists a user-calibrated quarterly Top-10 fund disclosure override strictly inside
 * the isolated `<cacheDir>/manual-fund-disclosures.json` store (zero personal ledger mutation).
 */
export function saveManualFundDisclosureToCache(
  cacheDir: string,
  input: Omit<PersistedManualFundDisclosure, 'source' | 'updatedAt'>,
  nowIso: string = new Date().toISOString()
): PersistedManualFundDisclosure {
  fs.mkdirSync(cacheDir, { recursive: true })
  const filePath = path.join(cacheDir, 'manual-fund-disclosures.json')
  let map: Record<string, PersistedManualFundDisclosure> = {}
  try {
    if (fs.existsSync(filePath)) {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as unknown
      if (parsed && typeof parsed === 'object') {
        map = parsed as Record<string, PersistedManualFundDisclosure>
      }
    }
  } catch {
    map = {}
  }

  const record: PersistedManualFundDisclosure = {
    fundCode: input.fundCode.trim().toUpperCase(),
    fundName: input.fundName?.trim() || undefined,
    disclosureDate: input.disclosureDate,
    holdings: input.holdings,
    source: 'user_calibrated',
    updatedAt: nowIso
  }
  map[record.fundCode] = record

  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(tmpPath, JSON.stringify(map, null, 2), 'utf8')
  fs.renameSync(tmpPath, filePath)
  return record
}
