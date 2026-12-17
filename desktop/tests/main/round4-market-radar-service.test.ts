import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  MarketRadarPublicService,
  parseCnnFearGreedPayload,
  parseTencentUsBatchResponse,
  parseYahooChartLatestQuote,
  parseYahooMonthlyBars,
  saveManualFundDisclosureToCache
} from '../../src/main/services/quotes/marketRadarPublicService'
import {
  ALLOWED_INTEL_HOSTS,
  ALLOWED_QUOTE_HOSTS,
  QuoteSessionClient
} from '../../src/main/services/quotes/sessionClient'
import {
  CURATED_QDII_QUOTA_CATALOG,
  fetchQdiiQuotaBoard
} from '../../src/main/services/quotes/wavecPublicMarketService'

function buildMockYahooChart(opts: {
  regularMarketPrice: number
  previousClose: number
  preMarketPrice?: number
  closes?: number[]
  timestamps?: number[]
}) {
  return {
    chart: {
      result: [
        {
          meta: {
            regularMarketPrice: opts.regularMarketPrice,
            previousClose: opts.previousClose,
            chartPreviousClose: opts.previousClose * 0.85,
            preMarketPrice: opts.preMarketPrice,
            regularMarketTime: 1765800000
          },
          timestamp: opts.timestamps ?? [1765600000, 1765700000, 1765800000],
          indicators: {
            quote: [
              {
                close: opts.closes ?? [opts.previousClose * 0.98, opts.previousClose, opts.regularMarketPrice]
              }
            ]
          }
        }
      ]
    }
  }
}

const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0, tempDirs.length)) {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('Round 4 — MarketRadarPublicService, 52-Fund QDII Board & Manual Disclosure Cache', () => {
  it('1. isolates CNN Fear & Greed JSON host strictly under MarketIntelPolicy while excluding legacy blocked fund hosts', () => {
    expect(ALLOWED_QUOTE_HOSTS.has('production.dataviz.cnn.io')).toBe(false)
    expect(ALLOWED_INTEL_HOSTS.has('production.dataviz.cnn.io')).toBe(true)
    expect(ALLOWED_QUOTE_HOSTS.has('fundgz.1234567.com.cn')).toBe(false)
    expect(ALLOWED_INTEL_HOSTS.has('fundgz.1234567.com.cn')).toBe(false)
    expect(ALLOWED_QUOTE_HOSTS.has('fundf10.eastmoney.com')).toBe(false)
    expect(ALLOWED_INTEL_HOSTS.has('fundf10.eastmoney.com')).toBe(true)
  })

  it('2. parses CNN Fear & Greed JSON payload into 7 factors + comparison anchors (isFallback: false)', () => {
    const parsed = parseCnnFearGreedPayload(
      {
        fear_and_greed: {
          score: 64.6,
          rating: 'greed',
          timestamp: '2026-12-16T14:30:00Z',
          previous_close: 60.2,
          previous_1_week: 55.4,
          previous_1_month: 48.1,
          previous_1_year: 71.9
        },
        market_momentum_sp500: { score: 72.1 },
        stock_price_strength: { score: 66.0 },
        stock_price_breadth: { score: 58.3 },
        put_call_options: { score: 61.5 },
        market_volatility_vix: { score: 70.2 },
        junk_bond_demand: { score: 59.8 },
        safe_haven_demand: { score: 63.4 }
      },
      '2026-12-16T15:00:00Z'
    )
    expect(parsed).not.toBeNull()
    expect(parsed!.score).toBe(65)
    expect(parsed!.zone).toBe('greed')
    expect(parsed!.isFallback).toBe(false)
    expect(parsed!.source).toBe('cnn_fear_greed')
    expect(parsed!.previousClose).toBe(60)
    expect(parsed!.oneWeekAgo).toBe(55)
    expect(parsed!.oneMonthAgo).toBe(48)
    expect(parsed!.oneYearAgo).toBe(72)
    expect(parsed!.factors).toHaveLength(7)
  })

  it('3. parses Tencent US batch quotes and Yahoo chart latest quotes with accurate daily prevClose', () => {
    const tencentRaw = [
      'v_usNVDA="200~NVIDIA~NVDA.OQ~142.50~138.00~139.10~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~4.50~3.26~143.00~138.50";',
      'v_usBRK_B="200~Berkshire~BRK_B.N~462.00~460.00~460.50~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~2.00~0.43~463.00~459.00";'
    ].join('\n')
    const parsedBatch = parseTencentUsBatchResponse(tencentRaw)
    expect(parsedBatch.get('NVDA')?.price).toBe(142.5)
    expect(parsedBatch.get('NVDA')?.changeBps).toBe(326)
    expect(parsedBatch.get('BRK.B')?.price).toBe(462)
    expect(parsedBatch.get('BRK.B')?.changeBps).toBe(43)

    // Yahoo daily prevClose must ignore multi-day range chartPreviousClose when previousClose/closes exist
    const yahooPayload = buildMockYahooChart({
      regularMarketPrice: 605,
      previousClose: 600,
      preMarketPrice: 609
    })
    const currentQ = parseYahooChartLatestQuote(yahooPayload, 'current')
    expect(currentQ.price).toBe(609)
    expect(currentQ.prevClose).toBe(600)
    expect(currentQ.changePct).toBeCloseTo(1.5, 2)

    const lastCloseQ = parseYahooChartLatestQuote(yahooPayload, 'last_close')
    expect(lastCloseQ.price).toBe(605)
    expect(lastCloseQ.prevClose).toBe(600)
    expect(lastCloseQ.changePct).toBeCloseTo(0.83, 2)

    // Monthly bars parser
    const monthlyBars = parseYahooMonthlyBars({
      chart: {
        result: [
          {
            timestamp: [Date.UTC(2025, 0, 15) / 1000, Date.UTC(2025, 1, 15) / 1000],
            indicators: { quote: [{ close: [20000, 20600] }] }
          }
        ]
      }
    })
    expect(monthlyBars).toHaveLength(2)
    expect(monthlyBars[0]).toEqual({ barDate: '2025-01-15', close: 20000 })
    expect(monthlyBars[1]).toEqual({ barDate: '2025-02-15', close: 20600 })
  })

  it('4. fetches full G1–G8 MarketRadarSnapshot via live feeds and falls back cleanly when CNN is unavailable', async () => {
    const seenUrls: string[] = []
    let failCnn = false

    const mockFetch = async (input: string | URL): Promise<Response> => {
      const url = typeof input === 'string' ? input : input.toString()
      seenUrls.push(url)

      if (url.includes('production.dataviz.cnn.io')) {
        if (failCnn) {
          return new Response('Service Unavailable', { status: 503 })
        }
        return new Response(
          JSON.stringify({
            fear_and_greed: {
              score: 68,
              rating: 'greed',
              timestamp: '2026-12-16T15:00:00Z',
              previous_close: 64,
              previous_1_week: 59,
              previous_1_month: 52,
              previous_1_year: 70
            },
            market_momentum_sp500: { score: 74 },
            market_volatility_vix: { score: 66 }
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      }

      if (url.includes('qt.gtimg.cn')) {
        const body = [
          'v_usNVDA="200~NVIDIA~NVDA.OQ~142.50~138.00~139.00~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~4.50~3.26";',
          'v_usAAPL="200~Apple~AAPL.OQ~235.00~230.00~231.00~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~5.00~2.17";',
          'v_usMSFT="200~Microsoft~MSFT.OQ~448.00~440.00~441.00~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~8.00~1.82";',
          'v_usSPY="200~SPY~SPY.N~605.00~600.00~601.00~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~5.00~0.83";',
          'v_usQQQ="200~QQQ~QQQ.OQ~525.00~520.00~521.00~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~5.00~0.96";'
        ].join('\n')
        return new Response(body, { status: 200 })
      }

      if (url.includes('interval=1mo')) {
        const ts: number[] = []
        const closes: number[] = []
        let val = 10000
        for (let y = 2024; y <= 2025; y++) {
          for (let m = 0; m < 12; m++) {
            ts.push(Date.UTC(y, m, 15) / 1000)
            val = Math.round(val * 1.015)
            closes.push(val)
          }
        }
        return new Response(
          JSON.stringify({
            chart: { result: [{ timestamp: ts, indicators: { quote: [{ close: closes }] } }] }
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      }

      if (url.includes('%5EVIX')) {
        return new Response(
          JSON.stringify(buildMockYahooChart({ regularMarketPrice: 15.2, previousClose: 16.0 })),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      }

      if (url.includes('ES%3DF') || url.includes('NQ%3DF') || url.includes('YM%3DF')) {
        return new Response(
          JSON.stringify(buildMockYahooChart({ regularMarketPrice: 6120, previousClose: 6080 })),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      }

      if (url.includes('CNY%3DX')) {
        return new Response(
          JSON.stringify(buildMockYahooChart({ regularMarketPrice: 7.265, previousClose: 7.25 })),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      }

      if (url.includes('range=6mo')) {
        const closes = Array.from({ length: 130 }, (_, idx) => 500 + idx * 0.4)
        const timestamps = closes.map((_, idx) => 1750000000 + idx * 86_400)
        return new Response(
          JSON.stringify(
            buildMockYahooChart({
              regularMarketPrice: closes[closes.length - 1],
              previousClose: closes[closes.length - 2],
              closes,
              timestamps
            })
          ),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      }

      return new Response(
        JSON.stringify(buildMockYahooChart({ regularMarketPrice: 520, previousClose: 515 })),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    }

    const client = new QuoteSessionClient({
      session: {
        fetch: mockFetch,
        setProxy: async () => {},
        closeAllConnections: async () => {}
      }
    })
    const service = new MarketRadarPublicService({
      sessionClient: client,
      nowProvider: () => new Date('2026-12-16T15:00:00Z'),
      cacheTtlMs: 60_000
    })

    // Primary CNN live path
    const snap = await service.getSnapshot({ sessionMode: 'current', monthlyMatrixSymbol: '^NDX' })
    expect(snap.offlineFallback).toBe(false)
    expect(snap.usBenchmarks).toHaveLength(3)
    expect(snap.usIndexFutures).toHaveLength(3)
    // G1 strict futures isolation invariant
    expect(snap.usIndexFutures.every((f) => f.isReferenceFuturesOnly === true)).toBe(true)
    expect(snap.usBenchmarks.every((b) => b.isReferenceFuturesOnly === false)).toBe(true)
    // G3 94 heatmap tiles & G4 10 concepts + monthly matrices
    expect(snap.heatmapTiles).toHaveLength(94)
    expect(snap.heatmapTiles.find((t) => t.symbol === 'NVDA')?.changeBps).toBe(326)
    expect(snap.conceptThemes).toHaveLength(10)
    expect(snap.monthlyMatrices['^NDX'].years.length).toBeGreaterThanOrEqual(2)
    expect(snap.monthlyMatrices['^GSPC'].years.length).toBeGreaterThanOrEqual(2)
    // G5 CNN live
    expect(snap.fearGreed.score).toBe(68)
    expect(snap.fearGreed.isFallback).toBe(false)
    // G6 disclosures & G2/G7 29 hot QDII estimates from canonical 52 live-verified catalog
    expect(snap.disclosures13f.length).toBeGreaterThanOrEqual(4)
    expect(snap.congressDisclosures.length).toBeGreaterThanOrEqual(4)
    expect(snap.insiderForm4Disclosures.length).toBeGreaterThanOrEqual(4)
    expect(snap.hotQdiiEstimates).toHaveLength(29)
    expect(snap.hotQdiiEstimates.every((q) => q.isOfficialNav === false && q.quoteKind === 'reference_estimate')).toBe(true)

    // Privacy invariant: zero personal/ledger parameters ever sent in any public URL
    expect(seenUrls.every((u) => !u.includes('account') && !u.includes('holding'))).toBe(true)

    // G5 seamless fallback when CNN returns 503
    failCnn = true
    const fallbackSnap = await service.getSnapshot({
      sessionMode: 'current',
      monthlyMatrixSymbol: '^NDX',
      forceRefresh: true
    })
    expect(fallbackSnap.fearGreed.isFallback).toBe(true)
    expect(fallbackSnap.fearGreed.source).toBe('market_data_fallback')
    expect(fallbackSnap.fearGreed.score).toBeGreaterThanOrEqual(0)
    expect(fallbackSnap.fearGreed.score).toBeLessThanOrEqual(100)
    expect(fallbackSnap.fearGreed.factors.length).toBeGreaterThanOrEqual(3)
  })

  it('5. expands QDII Quota Board to 52 curated funds with bounded concurrency and persists manual disclosure overrides', async () => {
    expect(CURATED_QDII_QUOTA_CATALOG).toHaveLength(52)

    // Offline fallback still returns all 52 funds cleanly
    const offlineItems = await fetchQdiiQuotaBoard({
      fetcher: async () => {
        throw new Error('offline')
      }
    })
    expect(offlineItems).toHaveLength(52)
    expect(offlineItems.every((item) => item.fundCompanyZh && item.fundCompanyEn)).toBe(true)
    expect(offlineItems.every((item) => item.status === 'unknown' && item.limitChangeNoticeZh === null)).toBe(true)

    // Live bounded concurrency respects max <= 6 in-flight requests
    let activeCount = 0
    let maxActive = 0
    const liveItems = await fetchQdiiQuotaBoard({
      fetcher: async () => {
        activeCount += 1
        maxActive = Math.max(maxActive, activeCount)
        await new Promise((r) => setTimeout(r, 1))
        activeCount -= 1
        return new Response(
          '<div>限制大额申购 单日累计申购上限 500元 — 公开申购规则说明页面内容</div>',
          { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } }
        )
      }
    })
    expect(liveItems).toHaveLength(52)
    expect(maxActive).toBeLessThanOrEqual(6)
    expect(liveItems[0].status).toBe('limited')
    expect(liveItems[0].dailyLimitMinor).toBe(50_000)

    // G8 Manual fund disclosure persistence in isolated cache dir
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gildstep-r4-disc-'))
    tempDirs.push(tmpDir)
    const saved = saveManualFundDisclosureToCache(
      tmpDir,
      {
        fundCode: '161125',
        fundName: 'E Fund S&P 500',
        disclosureDate: '2026-09-30',
        holdings: [
          { underlyingSymbol: 'NVDA', underlyingName: 'NVIDIA Corp.', weightBps: 850 },
          { underlyingSymbol: 'AAPL', underlyingName: 'Apple Inc.', weightBps: 720 }
        ]
      },
      '2026-12-16T15:10:00Z'
    )
    expect(saved.source).toBe('user_calibrated')
    expect(saved.fundCode).toBe('161125')
    const persistedRaw = JSON.parse(
      fs.readFileSync(path.join(tmpDir, 'manual-fund-disclosures.json'), 'utf8')
    ) as Record<string, { source: string; holdings: Array<{ underlyingSymbol: string }> }>
    expect(persistedRaw['161125'].source).toBe('user_calibrated')
    expect(persistedRaw['161125'].holdings[0].underlyingSymbol).toBe('NVDA')
  })
})
