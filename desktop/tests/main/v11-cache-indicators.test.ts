import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SqliteEngine } from '../../src/main/db/engine'
import { MarketCacheDb } from '../../src/main/db/marketCacheDb'
import { initializeFreshDatabase } from '../../src/main/db/migrations'
import { ensureStorageDirectories, resolveStoragePaths } from '../../src/main/db/profiles'
import { OhlcvService } from '../../src/main/services/quotes/ohlcvService'
import {
  QuoteSessionClient,
  type ElectronSessionLike
} from '../../src/main/services/quotes/sessionClient'
import { computeMarketRegimeSnapshot } from '../../src/shared/engine/marketRegime'
import { toScaledPrice } from '../../src/shared/engine/money'
import {
  computeTechnicalIndicators,
  toAgentTechnicalContext
} from '../../src/shared/engine/technicalIndicators'
import type { CurrencyCode, Market, OhlcvAdjustmentMode, OhlcvBarRecord } from '../../src/shared/types/domain'

const tempDirs: string[] = []
const openCaches: MarketCacheDb[] = []
const openEngines: SqliteEngine[] = []

function makeTempDir(prefix: string): string {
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

function makeResponse(
  body: string,
  init: { status?: number; headers?: Record<string, string> } = {}
): Response {
  return new Response(body, {
    status: init.status ?? 200,
    headers: new Headers(init.headers)
  })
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

function makeWeekdayDates(count: number, startIso = '2026-01-05'): string[] {
  const [y, m, d] = startIso.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d))
  const out: string[] = []
  while (out.length < count) {
    const dow = dt.getUTCDay()
    if (dow !== 0 && dow !== 6) {
      out.push(dt.toISOString().slice(0, 10))
    }
    dt.setUTCDate(dt.getUTCDate() + 1)
  }
  return out
}

function makeOhlcvBar(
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
    currency?: CurrencyCode
    source?: string
  } = {}
): OhlcvBarRecord {
  const open = overrides.open ?? close
  const high = overrides.high ?? Math.max(open, close)
  const low = overrides.low ?? Math.min(open, close)
  return {
    market: overrides.market ?? 'US',
    symbol: overrides.symbol ?? 'AAPL',
    adjMode: overrides.adjMode ?? 'qfq',
    barDate,
    openScaled: toScaledPrice(open),
    highScaled: toScaledPrice(high),
    lowScaled: toScaledPrice(low),
    closeScaled: toScaledPrice(close),
    adjCloseScaled: toScaledPrice(close),
    volume: overrides.volume === undefined ? 1_000_000 : overrides.volume,
    turnoverMinor: overrides.turnoverMinor ?? null,
    currency: overrides.currency ?? 'USD',
    source: overrides.source ?? 'test',
    fetchedAt: '2026-12-12T10:00:00.000Z'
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
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true, maxRetries: 5, retryDelay: 30 })
  }
  vi.restoreAllMocks()
})

describe('v0.11.0 MarketCacheDb isolation, corruption self-heal, calendar & rebuild', () => {
  it('stores cache strictly under cache/ outside data/ & backups/, self-heals corruption without touching personal ledger, and supports rebuild()', () => {
    const userDataDir = makeTempDir('gildstep-v11-cache-')
    const paths = resolveStoragePaths(userDataDir)
    ensureStorageDirectories(paths)

    expect(paths.cacheDir).toBe(path.join(path.resolve(userDataDir), 'cache'))
    expect(paths.marketCacheDbPath).toBe(
      path.join(path.resolve(userDataDir), 'cache', 'market-cache.db')
    )
    expect(paths.marketCacheDbPath!.startsWith(paths.dataDir)).toBe(false)
    expect(paths.marketCacheDbPath!.startsWith(paths.backupsDir)).toBe(false)

    // Initialize a real personal ledger DB to verify zero impact from cache corruption/rebuild
    const personalEngine = trackEngine(new SqliteEngine(paths.realDbPath))
    initializeFreshDatabase(personalEngine, {
      profile: 'real',
      baseCurrency: 'CNY',
      nowIso: '2026-12-12T00:00:00.000Z'
    })
    personalEngine.close()

    const cachePath = paths.marketCacheDbPath!
    const fixedNow = new Date('2026-12-12T12:00:00.000Z')
    const cacheDb = trackCache(new MarketCacheDb(cachePath, { nowProvider: () => fixedNow }))

    const dates = makeWeekdayDates(10, '2026-11-02')
    const bars = dates.map((d, idx) =>
      makeOhlcvBar(d, 100 + idx, { market: 'CN_A', symbol: '600519', currency: 'CNY' })
    )
    const upserted = cacheDb.upsertBars(bars, { source: 'eastmoney_kline' })
    expect(upserted).toBe(10)

    const loadedLatest5 = cacheDb.getBars({ market: 'CN_A', symbol: '600519', limit: 5 })
    expect(loadedLatest5).toHaveLength(5)
    // Latest 5 bars returned in ascending chronological order
    expect(loadedLatest5[0].barDate).toBe(dates[5])
    expect(loadedLatest5[4].barDate).toBe(dates[9])

    const statusBefore = cacheDb.getStatus()
    expect(statusBefore.healthy).toBe(true)
    expect(statusBefore.schemaVersion).toBe(1)
    expect(statusBefore.symbolCount).toBe(1)
    expect(statusBefore.totalBars).toBe(10)
    expect(statusBefore.calendarDaysCount).toBe(10)
    expect(statusBefore.cacheSizeBytes).toBeGreaterThan(0)
    expect(statusBefore.rebuiltAt).toBeNull()
    // Must NEVER expose raw local filesystem paths in status
    expect(JSON.stringify(statusBefore)).not.toContain(userDataDir)
    expect(JSON.stringify(statusBefore)).not.toContain('market-cache.db')

    // Explicit rebuild() wipes bars and records rebuiltAt cleanly
    const rebuiltStatus = cacheDb.rebuild()
    expect(rebuiltStatus.healthy).toBe(true)
    expect(rebuiltStatus.totalBars).toBe(0)
    expect(rebuiltStatus.symbolCount).toBe(0)
    expect(rebuiltStatus.calendarDaysCount).toBe(0)
    expect(rebuiltStatus.rebuiltAt).toBe(fixedNow.toISOString())
    cacheDb.close()

    // Corrupt market-cache.db + companion WAL/SHM files with garbage bytes
    fs.writeFileSync(cachePath, Buffer.from('CORRUPTED_NOT_A_VALID_SQLITE_FILE_HEADER_1234567890'))
    fs.writeFileSync(`${cachePath}-wal`, Buffer.from('GARBAGE_WAL'))
    fs.writeFileSync(`${cachePath}-shm`, Buffer.from('GARBAGE_SHM'))

    // Constructor MUST self-heal automatically without throwing DB_READONLY_CORRUPTED
    const healedNow = new Date('2026-12-12T13:30:00.000Z')
    const healedCache = trackCache(new MarketCacheDb(cachePath, { nowProvider: () => healedNow }))
    const healedStatus = healedCache.getStatus()
    expect(healedStatus.healthy).toBe(true)
    expect(healedStatus.totalBars).toBe(0)
    expect(healedStatus.rebuiltAt).toBe(healedNow.toISOString())

    // Confirm personal ledger DB is 100% untouched and healthy
    const verifiedPersonal = trackEngine(new SqliteEngine(paths.realDbPath))
    expect(verifiedPersonal.pragmaIntegrityCheck().ok).toBe(true)
  })

  it('advances trading days using market_calendars when available and falls back to Mon-Fri weekdays (never Sat/Sun)', () => {
    const dir = makeTempDir('gildstep-v11-cal-')
    const cacheDb = trackCache(new MarketCacheDb(path.join(dir, 'market-cache.db')))

    // Weekday fallback when calendar has no future dates:
    // 2026-12-11 is Friday -> +3 trading days = Wed 2026-12-16 (skipping Sat Dec 12 & Sun Dec 13)
    const fallback3d = cacheDb.addTradingDays('US', '2026-12-11', 3)
    expect(fallback3d).toEqual({ targetDate: '2026-12-16', calendarMode: 'trading_day' })

    // Record CN_A calendar with Mon 2026-12-14 as an exchange holiday (skipped)
    cacheDb.recordCalendarDates(
      'CN_A',
      ['2026-12-11', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18'],
      'eastmoney_kline'
    )
    const calBacked3d = cacheDb.addTradingDays('CN_A', '2026-12-11', 3)
    expect(calBacked3d).toEqual({ targetDate: '2026-12-17', calendarMode: 'trading_day' })

    // Verify weekend start dates with 0 trading days never return Saturday/Sunday
    const satZero = cacheDb.addTradingDays('US', '2026-12-12', 0)
    expect(satZero).toEqual({ targetDate: '2026-12-14', calendarMode: 'trading_day' })
  })
})

describe('v0.11.0 OhlcvService EastMoney & Yahoo v8 fetching and validation', () => {
  it('syncs CN_A (EastMoney), US, JP (^N225) & KR (^KS11) via QuoteSessionClient and rejects spoofed codes/types', async () => {
    const dir = makeTempDir('gildstep-v11-ohlcv-')
    const cacheDb = trackCache(new MarketCacheDb(path.join(dir, 'market-cache.db')))
    const fixedNow = new Date('2026-12-12T10:00:00.000Z')
    const requestedUrls: string[] = []

    const ts1 = Date.UTC(2026, 11, 7) / 1000 // 2026-12-07
    const ts2 = Date.UTC(2026, 11, 8) / 1000 // 2026-12-08
    const ts3 = Date.UTC(2026, 11, 9) / 1000 // 2026-12-09

    const session = makeMockSession((url) => {
      requestedUrls.push(url)

      // 1. EastMoney CN_A 600519
      if (url.includes('push2his.eastmoney.com') && url.includes('secid=1.600519')) {
        return makeResponse(
          JSON.stringify({
            data: {
              code: '600519',
              market: 1,
              name: '贵州茅台',
              klines: [
                // f51=date, f52=open, f53=close, f54=high, f55=low, f56=vol, f57=turnover
                '2026-12-07,1500.00,1520.00,1530.00,1495.00,20000,3040000000.00,2.33,1.33,20.00,0.16',
                '2026-12-08,1522.00,1545.00,1550.00,1518.00,25000,3862500000.00,2.10,1.64,25.00,0.20'
              ]
            }
          })
        )
      }

      // 2. EastMoney CN index 000300 (audited 1.000300)
      if (url.includes('push2his.eastmoney.com') && url.includes('secid=1.000300')) {
        return makeResponse(
          JSON.stringify({
            data: {
              code: '000300',
              market: 1,
              klines: [
                '2026-12-07,3980.00,4005.50,4012.00,3975.00,120000000,250000000000.00',
                '2026-12-08,4010.00,4030.25,4040.00,4002.00,135000000,275000000000.00'
              ]
            }
          })
        )
      }

      // 3. EastMoney spoofed code mismatch (requested 000001 SZ -> returns 600000)
      if (url.includes('push2his.eastmoney.com') && url.includes('secid=0.000001')) {
        return makeResponse(
          JSON.stringify({
            data: {
              code: '600000',
              market: 1,
              klines: ['2026-12-07,10.00,10.50,10.60,9.90,1000,10000.00']
            }
          })
        )
      }

      // 4. Yahoo US stock AAPL
      if (url.includes('query1.finance.yahoo.com/v8/finance/chart/AAPL')) {
        return makeResponse(
          JSON.stringify({
            chart: {
              result: [
                {
                  meta: { symbol: 'AAPL', currency: 'USD', instrumentType: 'EQUITY', gmtoffset: 0 },
                  timestamp: [ts1, ts2, ts3],
                  indicators: {
                    quote: [
                      {
                        open: [230, 232, 235],
                        high: [234, 236, 238],
                        low: [229, 231, 234],
                        close: [232, 235, 237],
                        volume: [50_000_000, 52_000_000, 60_000_000]
                      }
                    ],
                    adjclose: [{ adjclose: [232, 235, 237] }]
                  }
                }
              ]
            }
          })
        )
      }

      // 5. Yahoo JP index ^N225
      if (url.includes('query1.finance.yahoo.com/v8/finance/chart/%5EN225')) {
        return makeResponse(
          JSON.stringify({
            chart: {
              result: [
                {
                  meta: {
                    symbol: '^N225',
                    currency: 'JPY',
                    instrumentType: 'INDEX',
                    gmtoffset: 32400
                  },
                  timestamp: [ts1, ts2],
                  indicators: {
                    quote: [
                      {
                        open: [39100, 39300],
                        high: [39450, 39600],
                        low: [39000, 39250],
                        close: [39350, 39550],
                        volume: [90_000_000, 95_000_000]
                      }
                    ],
                    adjclose: [{ adjclose: [39350, 39550] }]
                  }
                }
              ]
            }
          })
        )
      }

      // 6. Yahoo KR index ^KS11
      if (url.includes('query1.finance.yahoo.com/v8/finance/chart/%5EKS11')) {
        return makeResponse(
          JSON.stringify({
            chart: {
              result: [
                {
                  meta: {
                    symbol: '^KS11',
                    currency: 'KRW',
                    instrumentType: 'INDEX',
                    gmtoffset: 32400
                  },
                  timestamp: [ts1, ts2],
                  indicators: {
                    quote: [
                      {
                        open: [2510, 2530],
                        high: [2540, 2560],
                        low: [2500, 2520],
                        close: [2535, 2555],
                        volume: [400_000, 420_000]
                      }
                    ],
                    adjclose: [{ adjclose: [2535, 2555] }]
                  }
                }
              ]
            }
          })
        )
      }

      // 7. Yahoo spoofed currency / FUTURE rejection on GOLD_INTL
      if (url.includes('query1.finance.yahoo.com/v8/finance/chart/XAUUSD%3DX')) {
        return makeResponse(
          JSON.stringify({
            chart: {
              result: [
                {
                  meta: { symbol: 'GC=F', currency: 'USD', instrumentType: 'FUTURE' },
                  timestamp: [ts1],
                  indicators: { quote: [{ open: [2650], high: [2660], low: [2640], close: [2655] }] }
                }
              ]
            }
          })
        )
      }

      return makeResponse('Not Found', { status: 404 })
    })

    const sessionClient = new QuoteSessionClient({
      session,
      initialProxyConfig: { mode: 'direct', protocol: 'http', host: '', port: 0 }
    })
    const service = new OhlcvService({
      cacheDb,
      sessionClient,
      nowProvider: () => fixedNow
    })

    // CN_A stock sync (verify EastMoney open/close/high/low column mapping!)
    const cnRes = await service.syncSymbolOhlcv({
      symbol: 'SH600519',
      market: 'CN_A',
      adjMode: 'qfq',
      rangeDays: 365
    })
    expect(cnRes.errorMessage).toBeNull()
    expect(cnRes.insertedOrUpdatedBars).toBe(2)
    expect(cnRes.source).toBe('eastmoney_kline')
    expect(cnRes.latestBarDate).toBe('2026-12-08')

    const cnIndicators = service.getOhlcvWithIndicators({
      symbol: '600519',
      market: 'CN_A',
      adjMode: 'qfq'
    })
    expect(cnIndicators.bars).toHaveLength(2)
    expect(cnIndicators.bars[0].openScaled).toBe(toScaledPrice(1500))
    expect(cnIndicators.bars[0].closeScaled).toBe(toScaledPrice(1520))
    expect(cnIndicators.bars[0].highScaled).toBe(toScaledPrice(1530))
    expect(cnIndicators.bars[0].lowScaled).toBe(toScaledPrice(1495))
    expect(cnIndicators.bars[0].turnoverMinor).toBe(304_000_000_000)

    // CN index 000300
    const csiRes = await service.syncSymbolOhlcv({
      symbol: '000300',
      market: 'CN_A',
      isIndex: true
    })
    expect(csiRes.insertedOrUpdatedBars).toBe(2)
    expect(requestedUrls.some((u) => u.includes('secid=1.000300') && u.includes('klt=101'))).toBe(
      true
    )

    // US stock AAPL
    const usRes = await service.syncSymbolOhlcv({ symbol: 'AAPL', market: 'US' })
    expect(usRes.errorMessage).toBeNull()
    expect(usRes.insertedOrUpdatedBars).toBe(3)
    expect(usRes.source).toBe('yahoo_v8')

    // JP index ^N225
    const jpRes = await service.syncSymbolOhlcv({ symbol: '^N225', market: 'JP', isIndex: true })
    expect(jpRes.errorMessage).toBeNull()
    expect(jpRes.insertedOrUpdatedBars).toBe(2)
    expect(jpRes.source).toBe('yahoo_v8')

    // KR index ^KS11
    const krRes = await service.syncSymbolOhlcv({ symbol: '^KS11', market: 'KR', isIndex: true })
    expect(krRes.errorMessage).toBeNull()
    expect(krRes.insertedOrUpdatedBars).toBe(2)
    expect(krRes.source).toBe('yahoo_v8')

    // Spoofed EastMoney data.code mismatch MUST be rejected
    const spoofCn = await service.syncSymbolOhlcv({ symbol: '000001', market: 'CN_A' })
    expect(spoofCn.insertedOrUpdatedBars).toBe(0)
    expect(spoofCn.errorMessage).toBeTruthy()

    // Spoofed Yahoo FUTURE instrumentType MUST be rejected
    const spoofGold = await service.syncSymbolOhlcv({ symbol: 'XAU', market: 'GOLD_INTL' })
    expect(spoofGold.insertedOrUpdatedBars).toBe(0)
    expect(spoofGold.errorMessage).toBeTruthy()

    // Verify status reflects all 5 validly synced symbols (600519, 000300, AAPL, ^N225, ^KS11 = 11 bars)
    const status = service.getStatus()
    expect(status.symbolCount).toBe(5)
    expect(status.totalBars).toBe(11)
  })

  it('applies Yahoo adjclose qfq scaling, enforces audited CN index 1.000922, preserves cache on PROXY_UNREACHABLE, and warms up MA60 before slicing limitBars', async () => {
    const dir = makeTempDir('gildstep-v11-ohlcv-extra-')
    const cacheDb = trackCache(new MarketCacheDb(path.join(dir, 'market-cache.db')))
    const fixedNow = new Date('2026-12-12T10:00:00.000Z')
    const ts1 = Date.UTC(2026, 11, 7) / 1000
    const ts2 = Date.UTC(2026, 11, 8) / 1000

    const session = makeMockSession((url) => {
      // Yahoo stock with 2:1 split/dividend adjustment ratio (adjclose = 0.5 * close on day 1)
      if (url.includes('query1.finance.yahoo.com/v8/finance/chart/NVDA')) {
        return makeResponse(
          JSON.stringify({
            chart: {
              result: [
                {
                  meta: { symbol: 'NVDA', currency: 'USD', instrumentType: 'EQUITY', gmtoffset: 0 },
                  timestamp: [ts1, ts2],
                  indicators: {
                    quote: [
                      {
                        open: [200, 102],
                        high: [210, 106],
                        low: [196, 100],
                        close: [200, 105],
                        volume: [1_000_000, 1_200_000]
                      }
                    ],
                    adjclose: [{ adjclose: [100, 105] }]
                  }
                }
              ]
            }
          })
        )
      }
      // EastMoney 000922 audited index 1.000922
      if (url.includes('push2his.eastmoney.com') && url.includes('secid=1.000922')) {
        return makeResponse(
          JSON.stringify({
            data: {
              code: '000922',
              market: 1,
              klines: ['2026-12-07,5300.00,5340.00,5360.00,5290.00,100000,534000000.00']
            }
          })
        )
      }
      return makeResponse('Not Found', { status: 404 })
    })

    const sessionClient = new QuoteSessionClient({
      session,
      initialProxyConfig: { mode: 'direct', protocol: 'http', host: '', port: 0 }
    })
    const service = new OhlcvService({
      cacheDb,
      sessionClient,
      nowProvider: () => fixedNow
    })

    // Verify qfq adjustment scales OHLC proportionally by adjclose/close
    const nvdaQfq = await service.syncSymbolOhlcv({ symbol: 'NVDA', market: 'US', adjMode: 'qfq' })
    expect(nvdaQfq.insertedOrUpdatedBars).toBe(2)
    const nvdaBars = cacheDb.getBars({ market: 'US', symbol: 'NVDA', adjMode: 'qfq' })
    expect(nvdaBars[0].openScaled).toBe(toScaledPrice(100))
    expect(nvdaBars[0].highScaled).toBe(toScaledPrice(105))
    expect(nvdaBars[0].lowScaled).toBe(toScaledPrice(98))
    expect(nvdaBars[0].closeScaled).toBe(toScaledPrice(100))

    // Verify audited 000922 index routing
    const divRes = await service.syncSymbolOhlcv({ symbol: '000922', market: 'CN_A', isIndex: true })
    expect(divRes.insertedOrUpdatedBars).toBe(1)

    // Verify unconfirmed custom proxy returns offlineMode: true and preserves existing cached bars
    const offlineClient = new QuoteSessionClient({
      session,
      initialProxyConfig: { mode: 'custom', protocol: 'http', host: '127.0.0.1', port: 19999 }
    })
    const offlineService = new OhlcvService({
      cacheDb,
      sessionClient: offlineClient,
      nowProvider: () => fixedNow
    })
    const offlineRes = await offlineService.syncSymbolOhlcv({
      symbol: 'NVDA',
      market: 'US',
      adjMode: 'qfq'
    })
    expect(offlineRes.offlineMode).toBe(true)
    expect(offlineRes.insertedOrUpdatedBars).toBe(0)
    expect(offlineRes.totalBars).toBe(2)

    // Verify warmup bars before slicing limitBars: 250 bars -> limitBars=180 has non-null ma60 at index 0
    const dates250 = makeWeekdayDates(250, '2025-10-01')
    cacheDb.upsertBars(
      dates250.map((d, i) => makeOhlcvBar(d, 100 + i * 0.5, { market: 'US', symbol: 'SPY' }))
    )
    const sliced = service.getOhlcvWithIndicators({
      symbol: 'SPY',
      market: 'US',
      adjMode: 'qfq',
      limitBars: 180
    })
    expect(sliced.bars).toHaveLength(180)
    expect(sliced.series).toHaveLength(180)
    expect(sliced.series[0].ma60).not.toBeNull()
    expect(sliced.snapshot.maAlignment).toBe('bullish_aligned')
  })

  it('builds MarketRegimeSnapshot from cached OHLCV and gracefully falls back to benchmark_points', () => {
    const dir = makeTempDir('gildstep-v11-regime-svc-')
    const cacheDb = trackCache(new MarketCacheDb(path.join(dir, 'market-cache.db')))
    const session = makeMockSession(() => makeResponse('{}', { status: 500 }))
    const sessionClient = new QuoteSessionClient({ session })
    const service = new OhlcvService({
      cacheDb,
      sessionClient,
      nowProvider: () => new Date('2026-12-12T00:00:00.000Z')
    })

    const dates = makeWeekdayDates(30, '2026-10-15')
    // Cache CSI300 directly in MarketCacheDb (strong uptrend)
    cacheDb.upsertBars(
      dates.map((d, i) =>
        makeOhlcvBar(d, 3800 + i * 15, { market: 'CN_A', symbol: '000300', currency: 'CNY' })
      )
    )

    // Provide fallback benchmark_points for SP500 (uptrend) & HSI (uptrend) & N225 (downtrend)
    const fallback = new Map<string, Array<{ date: string; valueScaled: number }>>([
      ['SP500', dates.map((d, i) => ({ date: d, valueScaled: toScaledPrice(5500 + i * 20) }))],
      ['HSI', dates.map((d, i) => ({ date: d, valueScaled: toScaledPrice(19000 + i * 70) }))],
      ['N225', dates.map((d, i) => ({ date: d, valueScaled: toScaledPrice(40000 - i * 120) }))]
    ])

    const regime = service.getMarketRegimeSnapshot('en', fallback)
    expect(regime.totalIndices).toBe(8)
    expect(regime.advancingCount).toBe(3)
    expect(regime.decliningCount).toBe(1)
    expect(regime.breadthPct).toBe(75)
    expect(regime.regime).toBe('risk_on')
    expect(regime.asOfDate).toBe(dates[dates.length - 1])
  })
})

describe('v0.11.0 Deterministic Technical Indicators & Zero-Price Agent Context Purity', () => {
  it('computes exact MA5/10/20/60, Bollinger(20,2), Wilder ATR(14), Volume Ratios, and 60d/180d levels', () => {
    const dates = makeWeekdayDates(200, '2026-01-05')
    // Construct 200 bars: linear uptrend 100..299 with constant high-low = 4,
    // plus an earlier 180d spike at index 50 (outside last 60 bars, inside last 180 bars!)
    const bars: OhlcvBarRecord[] = dates.map((d, i) => {
      const close = 100 + i
      const isSpike = i === 50
      const isLast5Prior = i >= 194 && i <= 198
      const isLatest = i === 199
      const volume = isLatest ? 4000 : isLast5Prior ? 2000 : 1000
      return makeOhlcvBar(d, close, {
        open: close - 1,
        high: isSpike ? 500 : close + 2,
        low: close - 2,
        volume
      })
    })

    // Pass reversed bars to verify sorting ascending by barDate
    const { series, snapshot } = computeTechnicalIndicators({
      symbol: 'AAPL',
      market: 'US',
      adjMode: 'qfq',
      bars: [...bars].reverse()
    })

    expect(series).toHaveLength(200)
    expect(series[0].barDate).toBe(dates[0])
    expect(series[199].barDate).toBe(dates[199])

    // Latest close = 299
    expect(snapshot.latestClose).toBe(299)
    expect(snapshot.ma5).toBeCloseTo(297, 6)
    expect(snapshot.ma10).toBeCloseTo(294.5, 6)
    expect(snapshot.ma20).toBeCloseTo(289.5, 6)
    expect(snapshot.ma60).toBeCloseTo(269.5, 6)
    expect(snapshot.maAlignment).toBe('bullish_aligned')

    // Bias vs MA5 & MA20
    expect(snapshot.biasMa5Pct).toBeCloseTo(((299 - 297) / 297) * 100, 3)
    expect(snapshot.biasMa20Pct).toBeCloseTo(((299 - 289.5) / 289.5) * 100, 3)
    expect(snapshot.overextendedAboveMa5).toBe(false)

    // Bollinger(20, 2) on 280..299: std = sqrt(33.25) = 5.766281297...
    const expectedStd = Math.sqrt(33.25)
    expect(snapshot.bollMid).toBeCloseTo(289.5, 5)
    expect(snapshot.bollUpper).toBeCloseTo(289.5 + 2 * expectedStd, 5)
    expect(snapshot.bollLower).toBeCloseTo(289.5 - 2 * expectedStd, 5)
    expect(snapshot.bollPositionPct).toBeCloseTo(
      ((299 - (289.5 - 2 * expectedStd)) / (4 * expectedStd)) * 100,
      2
    )

    // Wilder RSI(14) on strictly increasing closes = 100
    expect(snapshot.rsi14).toBe(100)
    expect(snapshot.rsiZone).toBe('overbought')

    // MACD(12, 26, 9): Hist = 2 * (DIF - DEA), positive in steady uptrend
    expect(snapshot.macdDif).not.toBeNull()
    expect(snapshot.macdDea).not.toBeNull()
    expect(snapshot.macdHist).toBeCloseTo(2 * (snapshot.macdDif! - snapshot.macdDea!), 5)
    expect(snapshot.macdDif!).toBeGreaterThan(0)

    // Volume Ratio: latest=4000, prior 5 avg=2000 -> 2.0; prior 20 avg=(15*1000+5*2000)/20=1250 -> 3.2
    expect(snapshot.volumeRatio5d).toBeCloseTo(2.0, 4)
    expect(snapshot.volumeRatio20d).toBeCloseTo(3.2, 4)

    // Support60d (indices 140..199 -> min low = 240-2 = 238), Resistance60d (max high = 299+2 = 301)
    expect(snapshot.support60d).toBe(238)
    expect(snapshot.resistance60d).toBe(301)

    // High180d includes index 50 spike (indices 20..199 -> high180d = 500)
    expect(snapshot.high180d).toBe(500)
    expect(snapshot.low180d).toBe(118) // index 20 low = 120 - 2
    expect(snapshot.drawdownFrom180dHighPct).toBeCloseTo(((299 - 500) / 500) * 100, 3)

    // ATR14: bars 140..199 all have TR=4 (and earlier spike at i=50 decayed exponentially over 149 bars)
    expect(snapshot.atr14).toBeCloseTo(4, 2)
    expect(snapshot.atrPct).toBeCloseTo((4 / 299) * 100, 2)
  })

  it('computes exact Wilder RSI(14) smoothing & Wilder ATR(14) on hand-verified step sequences', () => {
    const dates = makeWeekdayDates(16, '2026-06-01')
    // Build 16 closes with 14 initial deltas: 7 gains (+2) and 7 losses (-1), then 15th delta (+3)
    const deltas = [2, -1, 2, -1, 2, -1, 2, -1, 2, -1, 2, -1, 2, -1, 3]
    const closes = [100]
    for (const d of deltas) {
      closes.push(closes[closes.length - 1] + d)
    }

    const bars = dates.map((d, i) =>
      makeOhlcvBar(d, closes[i], {
        high: i === 15 ? closes[i - 1] + 10 : closes[i] + 2,
        low: closes[i] - 2
      })
    )

    const { series, snapshot } = computeTechnicalIndicators({
      symbol: 'MSFT',
      market: 'US',
      bars
    })

    // First 14 points (indices 0..13) have null rsi14 & atr14
    expect(series[13].rsi14).toBeNull()
    expect(series[13].atr14).toBeNull()

    // Index 14: initialAvgGain = 1.0, initialAvgLoss = 0.5 -> RS = 2 -> RSI = 66.6667
    expect(series[14].rsi14).toBeCloseTo(66.6667, 3)
    // Index 15: Wilder smoothed avgGain = 16/14, avgLoss = 6.5/14 -> RSI = (16/22.5)*100 = 71.1111
    expect(snapshot.rsi14).toBeCloseTo(71.1111, 3)
    expect(snapshot.rsiZone).toBe('overbought')

    // Wilder ATR(14): indices 1..14 all have TR = 4 -> series[14].atr14 = 4.0
    // Index 15 has high - prevClose = 10 -> atr14 = (4 * 13 + 10) / 14 = 62 / 14 = 4.428571
    expect(series[14].atr14).toBeCloseTo(4.0, 5)
    expect(snapshot.atr14).toBeCloseTo(62 / 14, 5)
    expect(snapshot.maAlignment).toBe('insufficient') // < 20 bars
  })

  it('detects anti-chase overextension above MA5, oversold pullback, downtrend caution, and MACD golden/death cross', () => {
    const dates = makeWeekdayDates(40, '2026-03-02')

    // 1. Overextended chase risk (> 5% above MA5)
    const chaseCloses = dates.map((_, i) => (i < 39 ? 100 : 112))
    const chaseSnap = computeTechnicalIndicators({
      symbol: 'NVDA',
      market: 'US',
      bars: dates.map((d, i) => makeOhlcvBar(d, chaseCloses[i]))
    }).snapshot
    expect(chaseSnap.overextendedAboveMa5).toBe(true)
    expect(chaseSnap.biasMa5Pct!).toBeGreaterThan(5)
    expect(chaseSnap.buyZoneSignal).toBe('overextended_chase_risk')

    // 2. Oversold pullback (RSI <= 32)
    const oversoldCloses = dates.map((_, i) => 200 - i * 2)
    const oversoldSnap = computeTechnicalIndicators({
      symbol: 'BABA',
      market: 'US',
      bars: dates.map((d, i) => makeOhlcvBar(d, oversoldCloses[i]))
    }).snapshot
    expect(oversoldSnap.maAlignment).toBe('bearish_aligned')
    expect(oversoldSnap.rsi14!).toBeLessThanOrEqual(30)
    expect(oversoldSnap.rsiZone).toBe('oversold')
    expect(oversoldSnap.buyZoneSignal).toBe('oversold_pullback')

    // 3. MACD golden cross + high volume breakout watch:
    // Drift downward slowly then rebound sharply so DIF crosses above DEA on the final bar
    const crossDates = makeWeekdayDates(60, '2026-01-05')
    const baseCloses = crossDates.map((_, i) => {
      if (i < 40) return 100
      if (i < 52) return 100 - (i - 39) * 1.2 // gentle decline so DIF < DEA
      return 85.6 + (i - 51) * 1.1 // recovery approaching crossover
    })
    // Find exact bar where golden cross occurs
    const fullSeries = computeTechnicalIndicators({
      symbol: '00700',
      market: 'HK',
      bars: crossDates.map((d, i) =>
        makeOhlcvBar(d, baseCloses[i], { market: 'HK', symbol: '00700', currency: 'HKD' })
      )
    }).series
    const goldenIdx = fullSeries.findIndex(
      (pt, i) =>
        i > 26 &&
        fullSeries[i - 1].macdDif !== null &&
        fullSeries[i - 1].macdDea !== null &&
        pt.macdDif !== null &&
        pt.macdDea !== null &&
        fullSeries[i - 1].macdDif! <= fullSeries[i - 1].macdDea! &&
        pt.macdDif > pt.macdDea
    )
    expect(goldenIdx).toBeGreaterThan(26)

    const goldenBars = crossDates.slice(0, goldenIdx + 1).map((d, i) =>
      makeOhlcvBar(d, baseCloses[i], {
        market: 'HK',
        symbol: '00700',
        currency: 'HKD',
        volume: i === goldenIdx ? 2_000_000 : 1_000_000
      })
    )
    const goldenSnap = computeTechnicalIndicators({
      symbol: '00700',
      market: 'HK',
      bars: goldenBars
    }).snapshot
    expect(goldenSnap.macdCross).toBe('golden_cross')
    expect(goldenSnap.volumeRatio5d).toBeCloseTo(2.0, 4)
    expect(goldenSnap.buyZoneSignal).toBe('breakout_watch')

    // 4. Trend pullback: bullish MA alignment with gentle pullback near MA5 (biasMa5Pct <= 1.5, biasMa20Pct >= -2, RSI in 32..75)
    const pullbackDates = makeWeekdayDates(65, '2026-01-05')
    const pullbackCloses = pullbackDates.map((_, i) => 100 + i * 0.5 + (i % 2 === 0 ? 1.2 : -1.2))
    // Index 63 is odd (-1.2 dip near MA5 while MA5 > MA10 > MA20 > MA60 and RSI is moderate)
    const pullbackSnap = computeTechnicalIndicators({
      symbol: 'MSFT',
      market: 'US',
      bars: pullbackDates.slice(0, 64).map((d, i) => makeOhlcvBar(d, pullbackCloses[i]))
    }).snapshot
    expect(pullbackSnap.maAlignment).toBe('bullish_aligned')
    expect(pullbackSnap.biasMa5Pct!).toBeLessThanOrEqual(1.5)
    expect(pullbackSnap.biasMa20Pct!).toBeGreaterThanOrEqual(-2)
    expect(pullbackSnap.rsi14!).toBeGreaterThan(32)
    expect(pullbackSnap.rsi14!).toBeLessThan(75)
    expect(pullbackSnap.buyZoneSignal).toBe('trend_pullback')

    // 5. Downtrend caution: bearish MA alignment with RSI > 32 (slow alternating grind lower)
    const downDates = makeWeekdayDates(65, '2026-01-05')
    const downCloses = downDates.map((_, i) => 200 - i * 0.5 + (i % 2 === 0 ? 1.2 : -1.2))
    const downSnap = computeTechnicalIndicators({
      symbol: 'INTC',
      market: 'US',
      bars: downDates.map((d, i) => makeOhlcvBar(d, downCloses[i]))
    }).snapshot
    expect(downSnap.maAlignment).toBe('bearish_aligned')
    expect(downSnap.rsi14!).toBeGreaterThan(32)
    expect(downSnap.buyZoneSignal).toBe('downtrend_caution')

    // 6. MACD death cross: uptrend reversing downward so DIF crosses below DEA
    const deathCloses = crossDates.map((_, i) => {
      if (i < 40) return 100
      if (i < 52) return 100 + (i - 39) * 1.2
      return 114.4 - (i - 51) * 1.1
    })
    const deathSeries = computeTechnicalIndicators({
      symbol: 'TSLA',
      market: 'US',
      bars: crossDates.map((d, i) => makeOhlcvBar(d, deathCloses[i]))
    }).series
    const deathIdx = deathSeries.findIndex(
      (pt, i) =>
        i > 26 &&
        deathSeries[i - 1].macdDif !== null &&
        deathSeries[i - 1].macdDea !== null &&
        pt.macdDif !== null &&
        pt.macdDea !== null &&
        deathSeries[i - 1].macdDif! >= deathSeries[i - 1].macdDea! &&
        pt.macdDif < pt.macdDea
    )
    expect(deathIdx).toBeGreaterThan(26)
    const deathSnap = computeTechnicalIndicators({
      symbol: 'TSLA',
      market: 'US',
      bars: crossDates.slice(0, deathIdx + 1).map((d, i) => makeOhlcvBar(d, deathCloses[i]))
    }).snapshot
    expect(deathSnap.macdCross).toBe('death_cross')
  })

  it('enforces zero-price purity in toAgentTechnicalContext (synthetic canary 8362517 never leaks)', () => {
    const dates = makeWeekdayDates(30, '2026-08-03')
    const canaryPrice = 8362.517 // scaled = 8,362,517,000
    const bars = dates.map((d, i) =>
      makeOhlcvBar(d, canaryPrice * (1 + i * 0.002), {
        symbol: 'CANARY',
        market: 'US',
        volume: 500_000
      })
    )
    const { snapshot } = computeTechnicalIndicators({ symbol: 'CANARY', market: 'US', bars })
    const agentCtx = toAgentTechnicalContext(snapshot)

    const keys = Object.keys(agentCtx)
    const forbiddenPriceKeys = [
      'latestClose',
      'ma5',
      'ma10',
      'ma20',
      'ma60',
      'bollUpper',
      'bollMid',
      'bollLower',
      'atr14',
      'support60d',
      'resistance60d',
      'high180d',
      'low180d'
    ]
    for (const forbidden of forbiddenPriceKeys) {
      expect(keys).not.toContain(forbidden)
    }
    const serialized = JSON.stringify(agentCtx)
    expect(serialized).not.toContain('8362517')
    expect(serialized).not.toContain('8362')
    expect(agentCtx.maAlignment).toBe('bullish_aligned')
    expect(agentCtx.biasMa5Pct).not.toBeNull()
    expect(agentCtx.rsi14).not.toBeNull()
  })
})

describe('v0.11.0 computeMarketRegimeSnapshot classification', () => {
  it('classifies risk_on, balanced, cautious, risk_off and insufficient accurately across multi-market indices', () => {
    const dates = makeWeekdayDates(65, '2026-05-01')
    const makeUptrend = (code: string, symbol: string, market: Market, currency: CurrencyCode) => ({
      code,
      name: code,
      symbol,
      market,
      currency,
      bars: dates.map((d, i) => makeOhlcvBar(d, 1000 + i * 5, { market, symbol, currency }))
    })
    const makeDowntrend = (code: string, symbol: string, market: Market, currency: CurrencyCode) => ({
      code,
      name: code,
      symbol,
      market,
      currency,
      bars: dates.map((d, i) => makeOhlcvBar(d, 2000 - i * 8, { market, symbol, currency }))
    })

    // 1. Insufficient when all indices have < 2 bars
    const emptyMap = new Map([
      [
        'CSI300',
        {
          code: 'CSI300',
          name: 'CSI 300',
          symbol: '000300',
          market: 'CN_A' as Market,
          currency: 'CNY' as CurrencyCode,
          bars: [makeOhlcvBar('2026-12-11', 4000, { market: 'CN_A', symbol: '000300', currency: 'CNY' })]
        }
      ]
    ])
    const insufficientRes = computeMarketRegimeSnapshot({
      asOfDate: '2026-12-11',
      seriesByCode: emptyMap
    })
    expect(insufficientRes.regime).toBe('insufficient')
    expect(insufficientRes.breadthPct).toBeNull()
    expect(insufficientRes.indices[0].trend).toBe('insufficient')

    // 2. Risk-On: 3 uptrend / 1 downtrend = 75% >= 65%
    const riskOnMap = new Map([
      ['CSI300', makeUptrend('CSI300', '000300', 'CN_A', 'CNY')],
      ['SP500', makeUptrend('SP500', '^GSPC', 'US', 'USD')],
      ['N225', makeUptrend('N225', '^N225', 'JP', 'JPY')],
      ['KOSPI', makeDowntrend('KOSPI', '^KS11', 'KR', 'KRW')]
    ])
    const riskOn = computeMarketRegimeSnapshot({
      asOfDate: dates[dates.length - 1],
      seriesByCode: riskOnMap
    })
    expect(riskOn.regime).toBe('risk_on')
    expect(riskOn.advancingCount).toBe(3)
    expect(riskOn.decliningCount).toBe(1)
    expect(riskOn.breadthPct).toBe(75)
    expect(riskOn.indices.find((i) => i.code === 'N225')?.aboveMa20).toBe(true)
    expect(riskOn.indices.find((i) => i.code === 'N225')?.aboveMa60).toBe(true)

    // 3. Balanced: 2 uptrend / 2 downtrend = 50%
    const balancedMap = new Map([
      ['CSI300', makeUptrend('CSI300', '000300', 'CN_A', 'CNY')],
      ['SP500', makeUptrend('SP500', '^GSPC', 'US', 'USD')],
      ['N225', makeDowntrend('N225', '^N225', 'JP', 'JPY')],
      ['KOSPI', makeDowntrend('KOSPI', '^KS11', 'KR', 'KRW')]
    ])
    const balanced = computeMarketRegimeSnapshot({
      asOfDate: dates[dates.length - 1],
      seriesByCode: balancedMap
    })
    expect(balanced.regime).toBe('balanced')
    expect(balanced.breadthPct).toBe(50)

    // 4. Cautious: 1 uptrend / 3 downtrend = 25%
    const cautiousMap = new Map([
      ['CSI300', makeUptrend('CSI300', '000300', 'CN_A', 'CNY')],
      ['SP500', makeDowntrend('SP500', '^GSPC', 'US', 'USD')],
      ['N225', makeDowntrend('N225', '^N225', 'JP', 'JPY')],
      ['KOSPI', makeDowntrend('KOSPI', '^KS11', 'KR', 'KRW')]
    ])
    const cautious = computeMarketRegimeSnapshot({
      asOfDate: dates[dates.length - 1],
      seriesByCode: cautiousMap
    })
    expect(cautious.regime).toBe('cautious')
    expect(cautious.breadthPct).toBe(25)

    // 5. Risk-Off: 0 uptrend / 4 downtrend = 0%
    const riskOffMap = new Map([
      ['CSI300', makeDowntrend('CSI300', '000300', 'CN_A', 'CNY')],
      ['SP500', makeDowntrend('SP500', '^GSPC', 'US', 'USD')],
      ['N225', makeDowntrend('N225', '^N225', 'JP', 'JPY')],
      ['KOSPI', makeDowntrend('KOSPI', '^KS11', 'KR', 'KRW')]
    ])
    const riskOff = computeMarketRegimeSnapshot({
      asOfDate: dates[dates.length - 1],
      seriesByCode: riskOffMap
    })
    expect(riskOff.regime).toBe('risk_off')
    expect(riskOff.breadthPct).toBe(0)
  })
})
