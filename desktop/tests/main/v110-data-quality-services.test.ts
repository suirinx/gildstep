import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SqliteEngine } from '../../src/main/db/engine'
import { MarketCacheDb } from '../../src/main/db/marketCacheDb'
import { initializeFreshDatabase } from '../../src/main/db/migrations'
import { createRepositories } from '../../src/main/db/repositories'
import { DecisionWorkbenchService } from '../../src/main/services/decision/decisionWorkbenchService'
import {
  FUNDAMENTALS_MACRO_TTL_MS,
  FundamentalsMacroService
} from '../../src/main/services/fundamentals/fundamentalsMacroService'
import {
  OhlcvService,
  YAHOO_HFQ_UNSUPPORTED_WARNING
} from '../../src/main/services/quotes/ohlcvService'
import {
  QuoteFetchError,
  QuoteSessionClient,
  type ElectronSessionLike,
  type QuoteHttpResponse
} from '../../src/main/services/quotes/sessionClient'
import { ShortTermDataService } from '../../src/main/services/shortTerm/shortTermDataService'
import { toMinorUnits, toScaledPrice, toScaledQty } from '../../src/shared/engine/money'
import type { CurrencyCode, Market, OhlcvAdjustmentMode, OhlcvBarRecord } from '../../src/shared/types/domain'

const tempDirs: string[] = []
const openCaches: MarketCacheDb[] = []
const openEngines: SqliteEngine[] = []

function makeTempDir(prefix = 'hf-v110-data-quality-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function trackCache(db: MarketCacheDb): MarketCacheDb {
  openCaches.push(db)
  return db
}

function trackEngine(engine: SqliteEngine): SqliteEngine {
  openEngines.push(engine)
  return engine
}

function makeResponse(body: unknown, status = 200): Response {
  const text = typeof body === 'string' ? body : JSON.stringify(body)
  return new Response(text, {
    status,
    headers: new Headers({ 'content-type': 'application/json; charset=utf-8' })
  })
}

function makeQuoteHttpResponse(payload: unknown, url: string, status = 200): QuoteHttpResponse {
  const text = typeof payload === 'string' ? payload : JSON.stringify(payload)
  const bytes = new TextEncoder().encode(text)
  return {
    status,
    headers: new Headers({ 'content-type': 'application/json; charset=utf-8' }),
    finalUrl: url,
    bytes,
    text: () => text,
    json: <T = unknown>() => JSON.parse(text) as T
  }
}

function makeMockSession(
  handler: (url: string, init?: RequestInit) => Promise<Response> | Response
): ElectronSessionLike {
  return {
    fetch: vi.fn(async (url: string, init?: RequestInit) => handler(url, init)),
    setProxy: vi.fn(async () => undefined),
    closeAllConnections: vi.fn(async () => undefined)
  }
}

function makeBar(
  barDate: string,
  close: number,
  overrides: {
    market?: Market
    symbol?: string
    adjMode?: OhlcvAdjustmentMode
    open?: number
    high?: number
    low?: number
    volume?: number | null
    turnoverMinor?: number | null
    turnoverRatePct?: number | null
    barStatus?: 'confirmed' | 'provisional'
    instrumentType?: OhlcvBarRecord['instrumentType']
    currency?: CurrencyCode
    source?: string
  } = {}
): OhlcvBarRecord {
  const open = overrides.open ?? close
  const high = overrides.high ?? Math.max(open, close)
  const low = overrides.low ?? Math.min(open, close)
  return {
    market: overrides.market ?? 'CN_A',
    symbol: overrides.symbol ?? '000922',
    adjMode: overrides.adjMode ?? 'qfq',
    barDate,
    openScaled: toScaledPrice(open),
    highScaled: toScaledPrice(high),
    lowScaled: toScaledPrice(low),
    closeScaled: toScaledPrice(close),
    adjCloseScaled: toScaledPrice(close),
    volume: overrides.volume === undefined ? 1_000_000 : overrides.volume,
    turnoverMinor: overrides.turnoverMinor ?? null,
    turnoverRatePct: overrides.turnoverRatePct ?? null,
    barStatus: overrides.barStatus ?? 'confirmed',
    instrumentType: overrides.instrumentType,
    currency: overrides.currency ?? 'CNY',
    source: overrides.source ?? 'test',
    fetchedAt: '2026-12-10T10:00:00.000Z'
  }
}

afterEach(() => {
  while (openCaches.length > 0) {
    try {
      openCaches.pop()!.close()
    } catch {
      // ignore
    }
  }
  while (openEngines.length > 0) {
    try {
      openEngines.pop()!.close()
    } catch {
      // ignore
    }
  }
  while (tempDirs.length > 0) {
    try {
      fs.rmSync(tempDirs.pop()!, { recursive: true, force: true, maxRetries: 5, retryDelay: 30 })
    } catch {
      // ignore
    }
  }
  vi.restoreAllMocks()
})

// ---------------------------------------------------------------------------
// 1. MarketCacheDb (P1-14, P1-15, P1-21)
// ---------------------------------------------------------------------------

describe('v1.1.0 MarketCacheDb migration & index/stock namespace isolation', () => {
  it('idempotently migrates legacy v1 ohlcv_bars table with turnover_rate_pct and bar_status while preserving existing rows', () => {
    const dir = makeTempDir('hf-v110-cache-mig-')
    const dbPath = path.join(dir, 'market-cache.db')

    // Create a legacy v1 DB WITHOUT turnover_rate_pct or bar_status columns
    const rawDb = new DatabaseSync(dbPath)
    rawDb.exec(`
      CREATE TABLE cache_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL);
      INSERT INTO cache_meta (key, value, updated_at) VALUES ('schema_version', '1', '2026-01-01T00:00:00.000Z');
      CREATE TABLE ohlcv_bars (
        market TEXT NOT NULL,
        symbol TEXT NOT NULL,
        adj_mode TEXT NOT NULL CHECK (adj_mode IN ('none', 'qfq', 'hfq')),
        bar_date TEXT NOT NULL,
        open_scaled INTEGER NOT NULL,
        high_scaled INTEGER NOT NULL,
        low_scaled INTEGER NOT NULL,
        close_scaled INTEGER NOT NULL,
        adj_close_scaled INTEGER,
        volume REAL,
        turnover_minor INTEGER,
        currency TEXT NOT NULL,
        source TEXT NOT NULL,
        fetched_at TEXT NOT NULL,
        PRIMARY KEY (market, symbol, adj_mode, bar_date)
      );
      INSERT INTO ohlcv_bars VALUES (
        'CN_A', '600519', 'qfq', '2026-12-08',
        1500000000, 1530000000, 1495000000, 1520000000, 1520000000,
        20000, 304000000000, 'CNY', 'eastmoney_kline', '2026-12-08T08:00:00.000Z'
      );
    `)
    rawDb.close()

    // First open migrates columns safely
    const cache1 = trackCache(new MarketCacheDb(dbPath))
    const legacyBars = cache1.getBars({ market: 'CN_A', symbol: '600519', adjMode: 'qfq' })
    expect(legacyBars).toHaveLength(1)
    expect(legacyBars[0].closeScaled).toBe(1520000000)
    expect(legacyBars[0].barStatus).toBe('confirmed')
    expect(legacyBars[0].turnoverRatePct).toBeNull()

    // Upsert new bars with turnoverRatePct + provisional barStatus
    cache1.upsertBars([
      makeBar('2026-12-09', 1535, {
        symbol: '600519',
        turnoverRatePct: 0.42,
        barStatus: 'confirmed'
      }),
      makeBar('2026-12-10', 1548, {
        symbol: '600519',
        turnoverRatePct: 0.19,
        barStatus: 'provisional'
      })
    ])
    cache1.close()

    // Second open MUST be idempotent without errors and preserve all rows
    const cache2 = trackCache(new MarketCacheDb(dbPath))
    const allBars = cache2.getBars({ market: 'CN_A', symbol: '600519', adjMode: 'qfq' })
    expect(allBars).toHaveLength(3)
    expect(allBars[1].turnoverRatePct).toBeCloseTo(0.42, 4)
    expect(allBars[1].barStatus).toBe('confirmed')
    expect(allBars[2].turnoverRatePct).toBeCloseTo(0.19, 4)
    expect(allBars[2].barStatus).toBe('provisional')
  })

  it('strictly isolates CN_A index 000922 from CN_A stock 000922 without overwriting or leaking IDX: prefix', () => {
    const dir = makeTempDir('hf-v110-idx-iso-')
    const cacheDb = trackCache(new MarketCacheDb(path.join(dir, 'market-cache.db')))

    // Upsert CSI Dividend Index (000922, ~5300 pts)
    cacheDb.upsertBars(
      [
        makeBar('2026-12-08', 5300, { symbol: '000922', instrumentType: 'index' }),
        makeBar('2026-12-09', 5340, { symbol: '000922', instrumentType: 'index' })
      ],
      { market: 'CN_A', symbol: '000922', instrumentType: 'index', source: 'eastmoney_kline' }
    )

    // Upsert SZ stock 000922 (~12.50 CNY) on the EXACT SAME dates
    cacheDb.upsertBars(
      [
        makeBar('2026-12-08', 12.5, { symbol: '000922', instrumentType: 'stock' }),
        makeBar('2026-12-09', 12.8, { symbol: '000922', instrumentType: 'stock' })
      ],
      { market: 'CN_A', symbol: '000922', instrumentType: 'stock', source: 'eastmoney_kline' }
    )

    // Reading as index returns ONLY index bars, stripping internal IDX: prefix and tagging instrumentType: 'index'
    const indexBars = cacheDb.getBars({
      market: 'CN_A',
      symbol: '000922',
      adjMode: 'qfq',
      instrumentType: 'index'
    })
    expect(indexBars).toHaveLength(2)
    expect(indexBars[0].symbol).toBe('000922')
    expect(indexBars[0].instrumentType).toBe('index')
    expect(indexBars[0].closeScaled).toBe(toScaledPrice(5300))
    expect(indexBars[1].closeScaled).toBe(toScaledPrice(5340))

    // Reading without instrumentType (legacy/stock caller) returns ONLY stock bars (~12.50)
    const stockBars = cacheDb.getBars({ market: 'CN_A', symbol: '000922', adjMode: 'qfq' })
    expect(stockBars).toHaveLength(2)
    expect(stockBars[0].symbol).toBe('000922')
    expect(stockBars[0].closeScaled).toBe(toScaledPrice(12.5))
    expect(stockBars[1].closeScaled).toBe(toScaledPrice(12.8))

    // Sync meta is also isolated and strips IDX: when queried
    const indexMeta = cacheDb.getSyncMeta('CN_A', '000922', 'qfq', 'index')
    const stockMeta = cacheDb.getSyncMeta('CN_A', '000922', 'qfq')
    expect(indexMeta?.symbol).toBe('000922')
    expect(indexMeta?.barCount).toBe(2)
    expect(stockMeta?.symbol).toBe('000922')
    expect(stockMeta?.barCount).toBe(2)

    // Both distinct namespaces counted in status
    const status = cacheDb.getStatus()
    expect(status.symbolCount).toBe(2)
    expect(status.totalBars).toBe(4)
  })
})

// ---------------------------------------------------------------------------
// 2. OhlcvService (P1-14, P1-15, P1-16, P1-21)
// ---------------------------------------------------------------------------

describe('v1.1.0 OhlcvService identity routing, f61 turnover, provisional guard & Yahoo adjustment guard', () => {
  it('routes index 000922 (1.000922) vs stock 000922 (0.000922) cleanly and parses EastMoney f61 turnoverRatePct', async () => {
    const dir = makeTempDir('hf-v110-ohlcv-id-')
    const cacheDb = trackCache(new MarketCacheDb(path.join(dir, 'market-cache.db')))
    const requestedUrls: string[] = []
    // Post-close Asia/Shanghai (2026-12-10 16:30 CST = 08:30Z)
    const fixedNow = new Date('2026-12-10T08:30:00.000Z')

    const session = makeMockSession((url) => {
      requestedUrls.push(url)
      if (url.includes('secid=1.000922')) {
        return makeResponse({
          data: {
            code: '000922',
            market: 1,
            klines: [
              '2026-12-08,5290.00,5310.00,5330.00,5280.00,100000,530000000.00,0.95,0.38,20.00,0.65',
              '2026-12-09,5312.00,5350.00,5360.00,5305.00,110000,588500000.00,1.03,0.75,40.00,0.72'
            ]
          }
        })
      }
      if (url.includes('secid=0.000922')) {
        return makeResponse({
          data: {
            code: '000922',
            market: 0,
            klines: [
              '2026-12-08,12.10,12.40,12.55,12.05,50000,62000000.00,4.13,2.48,0.30,3.85',
              '2026-12-09,12.45,12.75,12.88,12.38,62000,79050000.00,4.03,2.82,0.35,4.62'
            ]
          }
        })
      }
      return makeResponse({}, 404)
    })

    const service = new OhlcvService({
      cacheDb,
      sessionClient: new QuoteSessionClient({ session }),
      nowProvider: () => fixedNow
    })

    const idxSync = await service.syncSymbolOhlcv({
      symbol: '000922',
      market: 'CN_A',
      instrumentType: 'index'
    })
    const stkSync = await service.syncSymbolOhlcv({
      symbol: '000922',
      market: 'CN_A',
      instrumentType: 'stock'
    })

    expect(idxSync.errorMessage).toBeNull()
    expect(stkSync.errorMessage).toBeNull()
    expect(requestedUrls.some((u) => u.includes('secid=1.000922'))).toBe(true)
    expect(requestedUrls.some((u) => u.includes('secid=0.000922'))).toBe(true)

    const idxRes = service.getOhlcvWithIndicators({
      symbol: '000922',
      market: 'CN_A',
      instrumentType: 'index'
    })
    const stkRes = service.getOhlcvWithIndicators({
      symbol: '000922',
      market: 'CN_A'
    })

    expect(idxRes.snapshot.latestClose).toBe(5350)
    expect(idxRes.bars[0].turnoverRatePct).toBeCloseTo(0.65, 4)
    expect(idxRes.bars[1].turnoverRatePct).toBeCloseTo(0.72, 4)
    expect(idxRes.dataQuality?.identityKey).toBe('CN_A:SH:index:000922')
    expect(idxRes.dataQuality?.status).toBe('fresh')

    expect(stkRes.snapshot.latestClose).toBe(12.75)
    expect(stkRes.bars[0].turnoverRatePct).toBeCloseTo(3.85, 4)
    expect(stkRes.bars[1].turnoverRatePct).toBeCloseTo(4.62, 4)
    expect(stkRes.dataQuality?.identityKey).toBe('CN_A:SZ:stock:000922')
  })

  it('feeds persisted EastMoney f61 turnoverRatePct into CYQ exchange_turnover and routes JP/KR identities on Yahoo', async () => {
    const dir = makeTempDir('hf-v110-f61-cyq-jpkr-')
    const cacheDb = trackCache(new MarketCacheDb(path.join(dir, 'market-cache.db')))
    const fixedNow = new Date('2026-12-12T10:00:00.000Z')
    const ts1 = Date.UTC(2026, 11, 7) / 1000
    const ts2 = Date.UTC(2026, 11, 8) / 1000
    const requestedUrls: string[] = []

    const session = makeMockSession((url) => {
      requestedUrls.push(url)
      if (url.includes('secid=1.600519')) {
        return makeResponse({
          data: {
            code: '600519',
            market: 1,
            klines: [
              '2026-12-01,1500,1505,1515,1495,20000,3000000000,1.3,0.3,5.0,1.25',
              '2026-12-02,1505,1512,1520,1500,22000,3320000000,1.3,0.5,7.0,1.40',
              '2026-12-03,1512,1518,1525,1508,21000,3180000000,1.1,0.4,6.0,1.32',
              '2026-12-04,1518,1524,1532,1514,25000,3810000000,1.2,0.4,6.0,1.55',
              '2026-12-07,1524,1530,1538,1520,24000,3670000000,1.2,0.4,6.0,1.48',
              '2026-12-08,1530,1536,1542,1526,23000,3530000000,1.0,0.4,6.0,1.35'
            ]
          }
        })
      }
      if (url.includes('/chart/7203.T')) {
        return makeResponse({
          chart: {
            result: [
              {
                meta: { symbol: '7203.T', currency: 'JPY', instrumentType: 'EQUITY', gmtoffset: 32400 },
                timestamp: [ts1, ts2],
                indicators: {
                  quote: [{ open: [2800, 2820], high: [2840, 2860], low: [2790, 2810], close: [2820, 2850], volume: [1000, 1200] }],
                  adjclose: [{ adjclose: [2820, 2850] }]
                }
              }
            ]
          }
        })
      }
      if (url.includes('/chart/247540.KQ')) {
        return makeResponse({
          chart: {
            result: [
              {
                meta: { symbol: '247540.KQ', currency: 'KRW', instrumentType: 'EQUITY', gmtoffset: 32400 },
                timestamp: [ts1, ts2],
                indicators: {
                  quote: [{ open: [120000, 121000], high: [122000, 124000], low: [119000, 120500], close: [121000, 123000], volume: [500, 600] }],
                  adjclose: [{ adjclose: [121000, 123000] }]
                }
              }
            ]
          }
        })
      }
      return makeResponse({}, 404)
    })

    const sessionClient = new QuoteSessionClient({ session })
    const ohlcv = new OhlcvService({ cacheDb, sessionClient, nowProvider: () => fixedNow })
    const shortTerm = new ShortTermDataService({ cacheDb, sessionClient, nowProvider: () => fixedNow })

    const cnSync = await ohlcv.syncSymbolOhlcv({ symbol: '600519', market: 'CN_A' })
    expect(cnSync.insertedOrUpdatedBars).toBe(6)

    const cyq = shortTerm.getChipDistribution({ symbol: '600519', market: 'CN_A' })
    expect(cyq.turnoverSource).toBe('exchange_turnover')
    expect(cyq.barCount).toBe(6)
    expect(cyq.bins.length).toBeGreaterThan(0)

    const jpSync = await ohlcv.syncSymbolOhlcv({ symbol: '7203', market: 'JP' })
    const krSync = await ohlcv.syncSymbolOhlcv({ symbol: '247540.KQ', market: 'KR' })
    expect(jpSync.errorMessage).toBeNull()
    expect(krSync.errorMessage).toBeNull()
    expect(requestedUrls.some((u) => u.includes('/chart/7203.T'))).toBe(true)
    expect(requestedUrls.some((u) => u.includes('/chart/247540.KQ'))).toBe(true)
  })

  it('tags intraday bars as provisional (P1-15) and excludes them from technical indicators deterministically', async () => {
    const dir = makeTempDir('hf-v110-provisional-')
    const cacheDb = trackCache(new MarketCacheDb(path.join(dir, 'market-cache.db')))
    // 2026-12-10 11:00 Asia/Shanghai (03:00 UTC) -> CN_A intraday BEFORE 15:05 close!
    let now = new Date('2026-12-10T03:00:00.000Z')

    const session = makeMockSession((url) => {
      if (url.includes('secid=1.600519')) {
        return makeResponse({
          data: {
            code: '600519',
            market: 1,
            klines: [
              '2026-12-03,1500,1500,1510,1490,10000,1500000000,1.3,0.0,0.0,0.20',
              '2026-12-04,1500,1510,1515,1495,11000,1661000000,1.3,0.6,10.0,0.21',
              '2026-12-07,1510,1520,1525,1505,12000,1824000000,1.3,0.6,10.0,0.22',
              '2026-12-08,1520,1530,1535,1515,13000,1989000000,1.3,0.6,10.0,0.23',
              '2026-12-09,1530,1540,1545,1525,14000,2156000000,1.3,0.6,10.0,0.24',
              // Intraday provisional spike on 2026-12-10 (would distort MA5 & latestClose if included!)
              '2026-12-10,1540,1680,1690,1540,4000,650000000,9.7,9.1,140.0,0.05'
            ]
          }
        })
      }
      return makeResponse({}, 404)
    })

    const service = new OhlcvService({
      cacheDb,
      sessionClient: new QuoteSessionClient({ session }),
      nowProvider: () => now
    })

    const syncRes = await service.syncSymbolOhlcv({ symbol: '600519', market: 'CN_A' })
    expect(syncRes.insertedOrUpdatedBars).toBe(6)

    // Raw cache holds 5 confirmed + 1 provisional bar
    const rawCached = cacheDb.getBars({ market: 'CN_A', symbol: '600519' })
    expect(rawCached).toHaveLength(6)
    expect(rawCached[4].barStatus).toBe('confirmed')
    expect(rawCached[5].barStatus).toBe('provisional')

    // Indicator calculation MUST exclude the provisional bar!
    const intradayInd = service.getOhlcvWithIndicators({ symbol: '600519', market: 'CN_A' })
    expect(intradayInd.provisionalBarExcluded).toBe(true)
    expect(intradayInd.bars).toHaveLength(5)
    expect(intradayInd.series).toHaveLength(5)
    expect(intradayInd.snapshot.asOfDate).toBe('2026-12-09')
    expect(intradayInd.snapshot.latestClose).toBe(1540)
    expect(intradayInd.snapshot.ma5).toBe(1520) // (1500+1510+1520+1530+1540)/5 = 1520
    expect(intradayInd.dataQuality?.status).toBe('intraday')

    // After CN close (15:30 Shanghai = 07:30 UTC), re-syncing confirms 2026-12-10
    now = new Date('2026-12-10T07:30:00.000Z')
    await service.syncSymbolOhlcv({ symbol: '600519', market: 'CN_A' })
    const postCloseInd = service.getOhlcvWithIndicators({ symbol: '600519', market: 'CN_A' })
    expect(postCloseInd.provisionalBarExcluded).toBe(false)
    expect(postCloseInd.bars).toHaveLength(6)
    expect(postCloseInd.snapshot.asOfDate).toBe('2026-12-10')
    expect(postCloseInd.snapshot.latestClose).toBe(1680)
    expect(postCloseInd.dataQuality?.status).toBe('fresh')
  })

  it('guards Yahoo hfq as unsupported, drops Yahoo qfq adjclose null holes without mixing raw close, and attaches splitJumpWarnings (P1-16)', async () => {
    const dir = makeTempDir('hf-v110-yahoo-guard-')
    const cacheDb = trackCache(new MarketCacheDb(path.join(dir, 'market-cache.db')))
    const fixedNow = new Date('2026-12-12T10:00:00.000Z')
    const ts1 = Date.UTC(2026, 11, 7) / 1000
    const ts2 = Date.UTC(2026, 11, 8) / 1000
    const ts3 = Date.UTC(2026, 11, 9) / 1000
    const fetchedUrls: string[] = []

    const session = makeMockSession((url) => {
      fetchedUrls.push(url)
      if (url.includes('/chart/NVDA')) {
        // Mid-series null adjclose on day 2 where raw close is 204 (2x unadjusted!)
        return makeResponse({
          chart: {
            result: [
              {
                meta: { symbol: 'NVDA', currency: 'USD', instrumentType: 'EQUITY', gmtoffset: 0 },
                timestamp: [ts1, ts2, ts3],
                indicators: {
                  quote: [
                    {
                      open: [200, 202, 102],
                      high: [204, 206, 106],
                      low: [198, 200, 101],
                      close: [200, 204, 105],
                      volume: [1_000_000, 1_100_000, 1_200_000]
                    }
                  ],
                  adjclose: [{ adjclose: [100, null, 105] }]
                }
              }
            ]
          }
        })
      }
      if (url.includes('/chart/NOADJ')) {
        return makeResponse({
          chart: {
            result: [
              {
                meta: { symbol: 'NOADJ', currency: 'USD', instrumentType: 'EQUITY', gmtoffset: 0 },
                timestamp: [ts1, ts2],
                indicators: {
                  quote: [
                    {
                      open: [50, 52],
                      high: [51, 53],
                      low: [49, 51],
                      close: [50, 52],
                      volume: [100_000, 120_000]
                    }
                  ]
                }
              }
            ]
          }
        })
      }
      return makeResponse({}, 404)
    })

    const service = new OhlcvService({
      cacheDb,
      sessionClient: new QuoteSessionClient({ session }),
      nowProvider: () => fixedNow
    })

    // 1. Yahoo hfq MUST fail closed with explicit unsupported warning and zero network calls / zero written bars
    const hfqSync = await service.syncSymbolOhlcv({ symbol: 'AAPL', market: 'US', adjMode: 'hfq' })
    expect(hfqSync.insertedOrUpdatedBars).toBe(0)
    expect(hfqSync.errorMessage).toBe(YAHOO_HFQ_UNSUPPORTED_WARNING)
    expect(fetchedUrls).toHaveLength(0)
    expect(cacheDb.getBars({ market: 'US', symbol: 'AAPL', adjMode: 'hfq' })).toHaveLength(0)

    const hfqInd = service.getOhlcvWithIndicators({ symbol: 'AAPL', market: 'US', adjMode: 'hfq' })
    expect(hfqInd.dataQuality?.status).toBe('unsupported')
    expect(hfqInd.dataQuality?.warnings).toContain(YAHOO_HFQ_UNSUPPORTED_WARNING)

    // 2. Yahoo qfq with mid-series null adjclose hole MUST drop broken bar rather than mixing raw close=204!
    const nvdaSync = await service.syncSymbolOhlcv({ symbol: 'NVDA', market: 'US', adjMode: 'qfq' })
    expect(nvdaSync.errorMessage).toBeNull()
    expect(nvdaSync.insertedOrUpdatedBars).toBe(2)

    const nvdaInd = service.getOhlcvWithIndicators({ symbol: 'NVDA', market: 'US', adjMode: 'qfq' })
    expect(nvdaInd.bars.map((b) => b.barDate)).toEqual(['2026-12-07', '2026-12-09'])
    expect(nvdaInd.bars[0].closeScaled).toBe(toScaledPrice(100))
    expect(nvdaInd.bars[1].closeScaled).toBe(toScaledPrice(105))
    expect(nvdaInd.splitJumpWarnings).toEqual([])
    expect(nvdaInd.dataQuality?.status).toBe('partial')
    expect(nvdaInd.dataQuality?.warnings.some((w) => w.includes('missing adjclose'))).toBe(true)

    // 3. Yahoo equity qfq with NO adjclose array at all MUST fail closed
    const noAdjSync = await service.syncSymbolOhlcv({ symbol: 'NOADJ', market: 'US', adjMode: 'qfq' })
    expect(noAdjSync.insertedOrUpdatedBars).toBe(0)
    expect(noAdjSync.errorMessage).toContain('adjclose')

    // 4. Split-like daily jump detection attaches splitJumpWarnings and marks dataQuality.status === 'invalid'
    cacheDb.upsertBars([
      makeBar('2026-12-07', 200, { market: 'US', symbol: 'SPLIT', adjMode: 'none', currency: 'USD' }),
      makeBar('2026-12-08', 100, { market: 'US', symbol: 'SPLIT', adjMode: 'none', currency: 'USD' }),
      makeBar('2026-12-09', 102, { market: 'US', symbol: 'SPLIT', adjMode: 'none', currency: 'USD' })
    ])
    const splitInd = service.getOhlcvWithIndicators({
      symbol: 'SPLIT',
      market: 'US',
      adjMode: 'none'
    })
    expect(splitInd.splitJumpWarnings?.length).toBe(1)
    expect(splitInd.splitJumpWarnings?.[0]).toContain('2026-12-08')
    expect(splitInd.dataQuality?.status).toBe('invalid')
  })
})

// ---------------------------------------------------------------------------
// 3. FundamentalsMacroService (P1-17, P1-18, P1-19 + Capital Flow)
// ---------------------------------------------------------------------------

describe('v1.1.0 FundamentalsMacroService (P1-17 PE-TTM, P1-18 metric/TTL guard, P1-19 Yahoo macro & Capital Flow)', () => {
  it('maps EastMoney f164 to peTtm, f162 to peDynamic, f163 to peStatic, and warns on f164->f162 fallback (P1-17)', async () => {
    const requestedUrls: string[] = []
    const fetchMock = vi.fn(async (url: string) => {
      requestedUrls.push(url)
      if (url.includes('secid=1.600519')) {
        // f164 (PE-TTM) = 22.50 (fair), while f162 (PE-Dynamic) = 13.80 (would falsely trigger undervalued!)
        return makeQuoteHttpResponse(
          {
            data: {
              f57: '600519',
              f58: '贵州茅台',
              f162: 1380,
              f163: 2490,
              f164: 2250,
              f167: 320,
              f116: 2150000000000,
              f117: 2150000000000,
              f173: 31.45
            }
          },
          url
        )
      }
      if (url.includes('secid=0.000001')) {
        // f164 missing ('-'), falls back to f162 with explicit warning
        return makeQuoteHttpResponse(
          {
            data: {
              f57: '000001',
              f58: '平安银行',
              f162: 560,
              f163: 590,
              f164: '-',
              f167: 60,
              f116: 220000000000
            }
          },
          url
        )
      }
      return makeQuoteHttpResponse({ data: null }, url)
    })

    const svc = new FundamentalsMacroService({
      sessionClient: { fetch: fetchMock },
      nowProvider: () => new Date('2026-12-10T08:00:00.000Z')
    })

    const mt = await svc.getFundamentalsSnapshot({ symbol: '600519', market: 'CN_A' })
    expect(requestedUrls[0]).toContain('fields=f57,f58,f162,f163,f164,f167,f116,f117,f173,f183,f184')
    expect(mt.peTtm).toBe(22.5)
    expect(mt.peDynamic).toBe(13.8)
    expect(mt.peStatic).toBe(24.9)
    expect(mt.valuationBand).toBe('fair') // Uses true peTtm (22.5), NOT peDynamic (13.8)
    expect(mt.dataQuality?.status).toBe('fresh')
    expect(mt.dataQuality?.warnings).toEqual([])

    const pab = await svc.getFundamentalsSnapshot({ symbol: '000001', market: 'CN_A' })
    expect(pab.peTtm).toBe(5.6)
    expect(pab.peDynamic).toBe(5.6)
    expect(pab.peStatic).toBe(5.9)
    expect(pab.valuationBand).toBe('undervalued')
    expect(pab.dataQuality?.warnings.some((w) => w.includes('f164') && w.includes('f162'))).toBe(true)
  })

  it('rejects empty-metrics EastMoney & Yahoo responses as unavailable and enforces 15m TTL in getCachedFundamentals() (P1-18)', async () => {
    let nowMs = Date.parse('2026-12-10T08:00:00.000Z')
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes('secid=105.EMPTY') || url.includes('secid=106.EMPTY') || url.includes('secid=107.EMPTY')) {
        // EastMoney returns name only, all metrics '-'
        return makeQuoteHttpResponse(
          {
            data: {
              f57: 'EMPTY',
              f58: 'Empty Corp',
              f162: '-',
              f163: '-',
              f164: '-',
              f167: '-',
              f116: '-',
              f117: '-',
              f173: '-'
            }
          },
          url
        )
      }
      if (url.includes('/chart/EMPTY')) {
        // Yahoo returns symbol, shortName, regularMarketPrice only — ZERO fundamental metrics!
        return makeQuoteHttpResponse(
          {
            chart: {
              result: [
                {
                  meta: {
                    symbol: 'EMPTY',
                    shortName: 'Empty Corp',
                    currency: 'USD',
                    regularMarketPrice: 123.45
                  }
                }
              ]
            }
          },
          url
        )
      }
      if (url.includes('secid=1.600519')) {
        return makeQuoteHttpResponse(
          { data: { f57: '600519', f58: '贵州茅台', f164: 2100, f167: 650 } },
          url
        )
      }
      return makeQuoteHttpResponse({}, url, 404)
    })

    const svc = new FundamentalsMacroService({
      sessionClient: { fetch: fetchMock },
      nowProvider: () => new Date(nowMs)
    })

    const emptyRes = await svc.getFundamentalsSnapshot({ symbol: 'EMPTY', market: 'US' })
    expect(emptyRes.valuationBand).toBe('unavailable')
    expect(emptyRes.source).toBeNull()
    expect(emptyRes.dataQuality?.status).toBe('unavailable')
    expect(svc.getCachedFundamentals('EMPTY', 'US')).toBeNull()

    // Valid snapshot cached within 15m TTL, then expires in getCachedFundamentals() after 15m!
    const valid = await svc.getFundamentalsSnapshot({ symbol: '600519', market: 'CN_A' })
    expect(valid.dataQuality?.status).toBe('fresh')
    expect(svc.getCachedFundamentals('600519', 'CN_A')?.peTtm).toBe(21)

    nowMs += FUNDAMENTALS_MACRO_TTL_MS - 1_000
    expect(svc.getCachedFundamentals('600519', 'CN_A')?.peTtm).toBe(21)

    nowMs += 1_000
    expect(svc.getCachedFundamentals('600519', 'CN_A')).toBeNull()
  })

  it('index-pairs Yahoo macro timestamps with closes, computes single-day changePct, and blocks calm summary on partial coverage (P1-19)', async () => {
    const t0 = Date.UTC(2026, 11, 7) / 1000 // 2026-12-07
    const t1 = Date.UTC(2026, 11, 8) / 1000 // 2026-12-08
    const t2 = Date.UTC(2026, 11, 9) / 1000 // 2026-12-09 (null close!)

    // Scenario A: Only 3 CN calm indicators succeed; VIX/US10Y/DXY fail -> partial coverage, summaryLevel MUST be 'unavailable' (NEVER 'calm'!)
    const partialCalmMock = vi.fn(async (url: string) => {
      if (url.includes('secid=1.000905')) {
        return makeQuoteHttpResponse({ data: { f43: 580000, f170: 50, f86: t1 } }, url)
      }
      if (url.includes('secid=0.399006')) {
        return makeQuoteHttpResponse({ data: { f43: 220000, f170: 35, f86: t1 } }, url)
      }
      if (url.includes('secid=1.000688')) {
        return makeQuoteHttpResponse({ data: { f43: 101000, f170: 20, f86: t1 } }, url)
      }
      return makeQuoteHttpResponse({}, url, 503)
    })

    const svcA = new FundamentalsMacroService({
      sessionClient: { fetch: partialCalmMock },
      nowProvider: () => new Date('2026-12-10T08:00:00.000Z')
    })
    const snapA = await svcA.getMacroRiskIndicators(undefined, 'en')
    expect(snapA.coverageCount).toBe(3)
    expect(snapA.totalCount).toBe(6)
    expect(snapA.dataQuality?.status).toBe('partial')
    expect(snapA.summaryLevel).toBe('unavailable')

    // Scenario B: Yahoo macro with trailing null close (timestamps[2]=2026-12-09, closes[2]=null)
    // and stale multi-day chartPreviousClose=10.0; VIX is stressed (30.0) while only 2/6 succeed -> preserves 'stress'!
    const pairedStressMock = vi.fn(async (url: string) => {
      if (url.includes('%5EVIX')) {
        return makeQuoteHttpResponse(
          {
            chart: {
              result: [
                {
                  meta: {
                    chartPreviousClose: 10.0 // stale 5-day prior close — MUST NOT be used!
                  },
                  timestamp: [t0, t1, t2],
                  indicators: {
                    quote: [{ close: [25.0, 30.0, null] }]
                  }
                }
              ]
            }
          },
          url
        )
      }
      if (url.includes('%5ETNX')) {
        return makeQuoteHttpResponse(
          {
            chart: {
              result: [
                {
                  meta: {
                    regularMarketPrice: 44.0,
                    chartPreviousClose: 39.0,
                    regularMarketTime: t1
                  },
                  timestamp: [t0, t1],
                  indicators: {
                    quote: [{ close: [42.0, 44.0] }]
                  }
                }
              ]
            }
          },
          url
        )
      }
      return makeQuoteHttpResponse({}, url, 503)
    })

    const svcB = new FundamentalsMacroService({
      sessionClient: { fetch: pairedStressMock },
      nowProvider: () => new Date('2026-12-10T08:00:00.000Z')
    })
    const snapB = await svcB.getMacroRiskIndicators(undefined, 'en')
    const vix = snapB.items.find((i) => i.code === 'VIX')!
    const us10y = snapB.items.find((i) => i.code === 'US10Y')!

    // Paired timestamp MUST be t1 (2026-12-08), NOT t2 (2026-12-09)!
    expect(vix.asOfDate).toBe('2026-12-08')
    expect(vix.value).toBe(30)
    // Single-day change: (30 - 25) / 25 = +20%, NOT (30 - 10) / 10 = +200%!
    expect(vix.changePct).toBe(20)
    expect(vix.stressLevel).toBe('stress')

    // US10Y single-day change: (4.4 - 4.2) / 4.2 = +4.76%, NOT vs chartPreviousClose=3.9!
    expect(us10y.value).toBe(4.4)
    expect(us10y.changePct).toBe(4.76)

    expect(snapB.coverageCount).toBe(2)
    expect(snapB.totalCount).toBe(6)
    expect(snapB.dataQuality?.status).toBe('partial')
    expect(snapB.summaryLevel).toBe('stress')
  })

  it('returns CapitalFlowSnapshot across available, empty, unsupported, fetch_failed states with 15m TTL caching', async () => {
    let nowMs = Date.parse('2026-12-10T06:00:00.000Z') // 14:00 Shanghai trading day
    let mainFlow = 185_400_000
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes('secid=1.600519')) {
        return makeQuoteHttpResponse(
          {
            rc: 0,
            data: {
              f57: '600519',
              f58: '贵州茅台',
              f62: mainFlow,
              f66: 120_000_000,
              f72: 65_400_000,
              f184: 525 // integer * 100 -> 5.25%
            }
          },
          url
        )
      }
      if (url.includes('secid=116.00700')) {
        return makeQuoteHttpResponse(
          {
            rc: 0,
            data: {
              f57: '00700',
              f58: '腾讯控股',
              f62: '-',
              f66: '-',
              f72: '-',
              f184: '-'
            }
          },
          url
        )
      }
      if (url.includes('secid=0.000001')) {
        throw new QuoteFetchError('PROXY_UNREACHABLE', 'Proxy unreachable')
      }
      return makeQuoteHttpResponse({}, url, 500)
    })

    const svc = new FundamentalsMacroService({
      sessionClient: { fetch: fetchMock },
      nowProvider: () => new Date(nowMs)
    })

    // 1. Available CN_A flow + 15m TTL cache + forceRefresh
    const cnFlow = await svc.getCapitalFlowSnapshot({ symbol: 'SH600519', market: 'CN_A' })
    expect(cnFlow).toMatchObject({
      symbol: '600519',
      market: 'CN_A',
      asOfDate: '2026-12-10',
      mainNetInflow: 185_400_000,
      superLargeNetInflow: 120_000_000,
      largeNetInflow: 65_400_000,
      mainNetInflowPct: 5.25,
      status: 'available',
      reason: null,
      source: 'eastmoney_push2'
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // Served from 15m cache
    nowMs += 5 * 60 * 1000
    mainFlow = -90_000_000
    const cachedFlow = await svc.getCapitalFlowSnapshot({ symbol: '600519', market: 'CN_A' })
    expect(cachedFlow.mainNetInflow).toBe(185_400_000)
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // forceRefresh refreshes live value
    const refreshedFlow = await svc.getCapitalFlowSnapshot({
      symbol: '600519',
      market: 'CN_A',
      forceRefresh: true
    })
    expect(refreshedFlow.mainNetInflow).toBe(-90_000_000)
    expect(fetchMock).toHaveBeenCalledTimes(2)

    // 2. Empty response (all '-') -> status 'empty', NEVER fake zeros
    const emptyHk = await svc.getCapitalFlowSnapshot({ symbol: '700.HK', market: 'HK' })
    expect(emptyHk.status).toBe('empty')
    expect(emptyHk.mainNetInflow).toBeNull()
    expect(emptyHk.superLargeNetInflow).toBeNull()
    expect(emptyHk.largeNetInflow).toBeNull()
    expect(emptyHk.mainNetInflowPct).toBeNull()

    // 3. Fetch failed -> status 'fetch_failed', NOT cached
    const failedCn = await svc.getCapitalFlowSnapshot({ symbol: '000001', market: 'CN_A' })
    expect(failedCn.status).toBe('fetch_failed')
    expect(failedCn.mainNetInflow).toBeNull()
    expect(failedCn.reason).toContain('Proxy unreachable')
    expect(svc.getCachedCapitalFlow('000001', 'CN_A')).toBeNull()

    // 4. Unsupported markets -> zero extra network calls, status 'unsupported', NEVER fake zeros!
    const callsBeforeUnsupported = fetchMock.mock.calls.length
    for (const market of ['US', 'JP', 'KR', 'CRYPTO', 'GOLD_CN', 'GOLD_INTL'] as const) {
      const res = await svc.getCapitalFlowSnapshot({ symbol: 'TEST', market })
      expect(res.status).toBe('unsupported')
      expect(res.mainNetInflow).toBeNull()
      expect(res.superLargeNetInflow).toBeNull()
      expect(res.largeNetInflow).toBeNull()
      expect(res.mainNetInflowPct).toBeNull()
      expect(res.reason).toBeTruthy()
      expect(res.source).toBeNull()
    }
    expect(fetchMock.mock.calls.length).toBe(callsBeforeUnsupported)
  })
})

// ---------------------------------------------------------------------------
// 4. ShortTermDataService (P1-20)
// ---------------------------------------------------------------------------

describe('v1.1.0 ShortTermDataService holiday rollback, partial failure guard & LHB date filter (P1-20)', () => {
  it('rolls back across official CN holidays, prevents fake 100% seal rate/climax when broken-board pool fails, and strictly filters LHB rows to target tradeDate', async () => {
    const dir = makeTempDir('hf-v110-shortterm-')
    const cacheDb = trackCache(new MarketCacheDb(path.join(dir, 'market-cache.db')))
    // 2026-10-05 is Monday during CN National Day holiday (Oct 1-7 closed!) -> latest closed trade date is 2026-09-30!
    const holidayNow = new Date('2026-10-05T08:00:00.000Z')
    const requestedUrls: string[] = []

    const session = makeMockSession((url) => {
      requestedUrls.push(url)
      if (url.includes('getTopicZTPool')) {
        // Return 95 limit-up stocks with 6-board leader (would classify as 'climax' & 100% seal rate if ZB failure ignored!)
        return makeResponse({
          rc: 0,
          data: {
            tc: 165, // > 150 page size to verify limitUpTotalCount captures tc!
            qdate: 20260930,
            pool: Array.from({ length: 95 }, (_, idx) => ({
              c: String(600001 + idx),
              n: `LimitUp ${idx + 1}`,
              p: 15000,
              zdp: 10.0,
              hs: 8.5,
              fund: 80000000,
              fbt: 93000 + idx,
              lbt: 93000 + idx,
              zbc: 0,
              lbc: idx === 0 ? 6 : 1,
              hybk: 'AI Compute'
            }))
          }
        })
      }
      if (url.includes('getTopicZBPool')) {
        // Broken-board pool returns EastMoney error rc != 0!
        return makeResponse({ rc: 102, data: null })
      }
      if (url.includes('getTopicDTPool')) {
        return makeResponse({
          rc: 0,
          data: { tc: 2, qdate: 20260930, pool: [{ c: '002001' }, { c: '002002' }] }
        })
      }
      if (url.includes('RPT_DAILYBILLBOARD_DETAILSNEW')) {
        // Mix rows from 2026-09-30 (target) and stale 2026-09-29 / 2026-09-28 (MUST be filtered out!)
        return makeResponse({
          success: true,
          result: {
            data: [
              {
                SECURITY_CODE: '600001',
                SECURITY_NAME_ABBR: 'Target Day Stock',
                TRADE_DATE: '2026-09-30 00:00:00',
                CLOSE_PRICE: 15.0,
                CHANGE_RATE: 10.0,
                BILLBOARD_NET_AMT: 95000000,
                EXPLANATION: '机构席位买入'
              },
              {
                SECURITY_CODE: '600002',
                SECURITY_NAME_ABBR: 'Stale Prior Day Stock',
                TRADE_DATE: '2026-09-29 00:00:00',
                CLOSE_PRICE: 20.0,
                CHANGE_RATE: 10.0,
                BILLBOARD_NET_AMT: 120000000,
                EXPLANATION: '机构席位买入'
              }
            ]
          }
        })
      }
      return makeResponse({}, 404)
    })

    const svc = new ShortTermDataService({
      cacheDb,
      sessionClient: new QuoteSessionClient({ session }),
      nowProvider: () => holidayNow
    })

    const snap = await svc.refreshSentiment(undefined, 'en')

    // 1. Holiday rollback skipped Oct 1-5 -> queried 20260930!
    expect(requestedUrls.some((u) => u.includes('getTopicZTPool') && u.includes('date=20260930'))).toBe(
      true
    )
    expect(snap.tradeDate).toBe('2026-09-30')

    // 2. Total count parsed from data.tc
    expect(snap.limitUpTotalCount).toBe(165)
    expect(snap.brokenBoardTotalCount).toBeNull()

    // 3. Broken-board pool failed -> NEVER fabricate 100% seal rate or climax!
    expect(snap.partialSourceFailure).toBe(true)
    expect(snap.dataQuality?.status).toBe('partial')
    expect(snap.sealRatePct).toBeNull()
    expect(snap.brokenBoardRatePct).toBeNull()
    expect(snap.emotionPhase).toBe('insufficient')
    expect(snap.emotionScore).toBe(0)

    // 4. LHB strictly filtered to target tradeDate (2026-09-29 row excluded!)
    expect(snap.dragonTigerList).toHaveLength(1)
    expect(snap.dragonTigerList[0].symbol).toBe('600001')
    expect(snap.dragonTigerList[0].tradeDate).toBe('2026-09-30')
  })
})

// ---------------------------------------------------------------------------
// 5. DecisionWorkbenchService (P1-13)
// ---------------------------------------------------------------------------

describe('v1.1.0 DecisionWorkbenchService pre-window BUY & SELL priorTradeHistory FIFO accuracy (P1-13)', () => {
  it('passes both pre-window BUY and SELL events so closed prior lots do not inflate in-window FIFO holding days', () => {
    const dir = makeTempDir('hf-v110-decision-fifo-')
    const dbPath = path.join(dir, 'ledger.db')
    const engine = trackEngine(new SqliteEngine(dbPath))
    initializeFreshDatabase(engine, {
      profile: 'real',
      baseCurrency: 'CNY',
      nowIso: '2026-05-01T00:00:00.000Z'
    })
    const fixedNow = new Date('2026-05-01T08:00:00.000Z')
    const repos = createRepositories(engine, { nowProvider: () => fixedNow })

    const acc = repos.portfolio.upsertAccount({
      name: 'Main Broker',
      institution: 'Test Broker',
      accountType: 'broker',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: 'grp-default-invest'
    })
    const asset = repos.portfolio.upsertAsset({
      symbol: '600519',
      market: 'CN_A',
      assetClass: 'equity_cn',
      name: '贵州茅台',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      includeInInvestment: true,
      accountId: acc.id,
      groupId: 'grp-default-invest'
    })

    // Seed sufficient cash
    repos.portfolio.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: '2026-01-02',
      accountId: acc.id,
      cashAccountId: acc.id,
      linkCashAccount: true,
      grossAmountMinor: toMinorUnits(500_000, 'CNY'),
      currency: 'CNY'
    })

    // Pre-window round-trip (completely closed BEFORE 2026-03-01!):
    // BUY 100 @ 100 on 2026-01-05, SELL 100 @ 105 on 2026-01-10
    repos.portfolio.recordTrade({
      eventType: 'BUY',
      eventDate: '2026-01-05',
      accountId: acc.id,
      assetId: asset.id,
      cashAccountId: acc.id,
      linkCashAccount: true,
      quantityScaled: toScaledQty(100),
      unitPriceScaled: toScaledPrice(100),
      grossAmountMinor: toMinorUnits(10_000, 'CNY'),
      currency: 'CNY'
    })
    repos.portfolio.recordTrade({
      eventType: 'SELL',
      eventDate: '2026-01-10',
      accountId: acc.id,
      assetId: asset.id,
      cashAccountId: acc.id,
      linkCashAccount: true,
      quantityScaled: toScaledQty(100),
      unitPriceScaled: toScaledPrice(105),
      grossAmountMinor: toMinorUnits(10_500, 'CNY'),
      currency: 'CNY'
    })

    // In-window round-trip (held EXACTLY 5 calendar days: 2026-04-01 -> 2026-04-06):
    repos.portfolio.recordTrade({
      eventType: 'BUY',
      eventDate: '2026-04-01',
      accountId: acc.id,
      assetId: asset.id,
      cashAccountId: acc.id,
      linkCashAccount: true,
      quantityScaled: toScaledQty(100),
      unitPriceScaled: toScaledPrice(110),
      grossAmountMinor: toMinorUnits(11_000, 'CNY'),
      currency: 'CNY'
    })
    repos.portfolio.recordTrade({
      eventType: 'SELL',
      eventDate: '2026-04-06',
      accountId: acc.id,
      assetId: asset.id,
      cashAccountId: acc.id,
      linkCashAccount: true,
      quantityScaled: toScaledQty(100),
      unitPriceScaled: toScaledPrice(115),
      grossAmountMinor: toMinorUnits(11_500, 'CNY'),
      currency: 'CNY'
    })

    const svc = new DecisionWorkbenchService({ nowProvider: () => fixedNow })
    const review = svc.getTradingBehaviorReview(
      repos,
      { fromDate: '2026-03-01', toDate: '2026-04-30' },
      'en'
    )

    expect(review.frictionAudit.buyCount).toBe(1)
    expect(review.frictionAudit.sellCount).toBe(1)
    // Without pre-window SELL in priorTradeHistory, this would erroneously report 91 days (2026-01-05 -> 2026-04-06)!
    expect(review.frictionAudit.avgHoldingDaysEstimate).toBe(5)
  })
})
