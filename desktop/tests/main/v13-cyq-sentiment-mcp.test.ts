import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SqliteEngine } from '../../src/main/db/engine'
import { MarketCacheDb } from '../../src/main/db/marketCacheDb'
import { initializeFreshDatabase } from '../../src/main/db/migrations'
import { ensureStorageDirectories, resolveStoragePaths } from '../../src/main/db/profiles'
import { createRepositories } from '../../src/main/db/repositories'
import { SecurityGuard } from '../../src/main/security/guard'
import { DeviceLockStore, resolveLockConfigPath } from '../../src/main/security/lockStore'
import {
  MCP_READ_ONLY_TOOLS,
  MCP_SUPPORTED_TOOLS,
  McpService,
  type McpReposAccess
} from '../../src/main/services/mcp/mcpService'
import {
  QuoteFetchError,
  QuoteSessionClient,
  type ElectronSessionLike
} from '../../src/main/services/quotes/sessionClient'
import { ShortTermDataService } from '../../src/main/services/shortTerm/shortTermDataService'
import { computeChipDistributionPure } from '../../src/shared/engine/chipDistribution'
import { toScaledPrice, toScaledQty } from '../../src/shared/engine/money'
import { buildShortTermSentimentSnapshotPure } from '../../src/shared/engine/shortTermSentiment'
import type {
  CurrencyCode,
  LimitUpStockItem,
  Market,
  OhlcvAdjustmentMode,
  OhlcvBarRecord
} from '../../src/shared/types/domain'

const tempDirs: string[] = []
const openCaches: MarketCacheDb[] = []
const openEngines: SqliteEngine[] = []
const activeMcps: McpService[] = []

function makeTempDir(prefix = 'hf-v13-cyq-mcp-'): string {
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

afterEach(async () => {
  while (activeMcps.length > 0) {
    await activeMcps.pop()!.stop()
  }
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

interface BarSpec {
  open?: number
  high?: number
  low?: number
  close: number
  volume?: number | null
}

function makeOhlcvBars(
  specs: readonly BarSpec[],
  options: {
    symbol: string
    market: Market
    currency?: CurrencyCode
    adjMode?: OhlcvAdjustmentMode
    startIso?: string
  }
): OhlcvBarRecord[] {
  const dates = makeWeekdayDates(specs.length, options.startIso ?? '2026-01-05')
  const currency = options.currency ?? (options.market === 'US' ? 'USD' : 'CNY')
  const adjMode = options.adjMode ?? 'qfq'

  return specs.map((spec, idx) => {
    const close = spec.close
    const open = spec.open ?? (idx > 0 ? specs[idx - 1].close : close)
    const high = spec.high ?? Math.max(open, close) * 1.01
    const low = spec.low ?? Math.min(open, close) * 0.99
    const volume = spec.volume === undefined ? 1_000_000 : spec.volume
    return {
      market: options.market,
      symbol: options.symbol,
      adjMode,
      barDate: dates[idx],
      openScaled: toScaledPrice(open),
      highScaled: toScaledPrice(high),
      lowScaled: toScaledPrice(low),
      closeScaled: toScaledPrice(close),
      adjCloseScaled: toScaledPrice(close),
      volume,
      turnoverMinor: volume !== null ? Math.round(close * volume * 100) : null,
      currency,
      source: 'test_fixture',
      fetchedAt: '2026-12-10T08:00:00.000Z'
    }
  })
}

function makeLimitUpStock(overrides: Partial<LimitUpStockItem> & { symbol: string }): LimitUpStockItem {
  return {
    symbol: overrides.symbol,
    name: overrides.name ?? `Stock ${overrides.symbol}`,
    market: overrides.market ?? 'CN_A',
    changePct: overrides.changePct ?? 10.0,
    latestPrice: overrides.latestPrice ?? 15.0,
    consecutiveBoards: overrides.consecutiveBoards ?? 1,
    firstSealTime: overrides.firstSealTime ?? '09:35:00',
    lastSealTime: overrides.lastSealTime ?? '09:35:00',
    reopenCount: overrides.reopenCount ?? 0,
    turnoverRatePct: overrides.turnoverRatePct ?? 6.5,
    sealedAmountYuan: overrides.sealedAmountYuan ?? 50_000_000,
    industryOrTheme: overrides.industryOrTheme ?? 'AI Compute',
    isBrokenBoard: overrides.isBrokenBoard ?? false
  }
}

function makeResponse(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: new Headers({ 'content-type': 'application/json; charset=utf-8' })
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

describe('v0.13.0 CYQ Deterministic Chip Distribution Engine', () => {
  it('returns insufficient state and null metrics when fewer than 5 OHLCV bars are provided', () => {
    const empty = computeChipDistributionPure({
      symbol: '000001',
      market: 'CN_A',
      bars: []
    })
    expect(empty.chipState).toBe('insufficient')
    expect(empty.bins).toEqual([])
    expect(empty.barCount).toBe(0)
    expect(empty.asOfDate).toBeNull()
    expect(empty.currentPrice).toBeNull()
    expect(empty.winnerRatioPct).toBeNull()
    expect(empty.avgCostPrice).toBeNull()
    expect(empty.concentration90Pct).toBeNull()
    expect(empty.mainPeakPrice).toBeNull()

    const fourBars = makeOhlcvBars(
      [{ close: 10 }, { close: 10.2 }, { close: 10.1 }, { close: 10.3 }],
      { symbol: '000001', market: 'CN_A' }
    )
    const shortRes = computeChipDistributionPure({
      symbol: '000001',
      market: 'CN_A',
      bars: fourBars
    })
    expect(shortRes.chipState).toBe('insufficient')
    expect(shortRes.bins).toEqual([])
    expect(shortRes.barCount).toBe(4)
    expect(shortRes.winnerRatioPct).toBeNull()
    expect(shortRes.cost90Low).toBeNull()
    expect(shortRes.cost90High).toBeNull()
    expect(shortRes.supportPeakPrice).toBeNull()
    expect(shortRes.resistancePeakPrice).toBeNull()
  })

  it('classifies all 4 active chip states accurately with exact mass normalization, quantiles, and support/resistance peaks', () => {
    // 1. low_concentration_accumulating: tight base around 10.00 +/- 0.25, ending near 10.05
    const accumSpecs: BarSpec[] = Array.from({ length: 60 }, (_, i) => {
      const wave = Math.sin(i / 3) * 0.22
      const close = i === 59 ? 10.05 : 10.0 + wave
      return {
        open: 10.0 - wave * 0.4,
        high: close + 0.14,
        low: close - 0.14,
        close,
        volume: 1_000_000
      }
    })
    const accum = computeChipDistributionPure({
      symbol: '600519',
      market: 'CN_A',
      bars: makeOhlcvBars(accumSpecs, { symbol: '600519', market: 'CN_A' })
    })
    expect(accum.chipState).toBe('low_concentration_accumulating')
    expect(accum.bins).toHaveLength(60)
    expect(accum.winnerRatioPct!).toBeGreaterThanOrEqual(35)
    expect(accum.winnerRatioPct!).toBeLessThanOrEqual(80)
    expect(accum.concentration90Pct!).toBeLessThanOrEqual(14)
    expect(accum.concentration70Pct!).toBeLessThanOrEqual(accum.concentration90Pct!)
    expect(accum.cost90Low!).toBeLessThanOrEqual(accum.cost70Low!)
    expect(accum.cost70Low!).toBeLessThanOrEqual(accum.cost70High!)
    expect(accum.cost70High!).toBeLessThanOrEqual(accum.cost90High!)
    const accumExpectedConc90 =
      Math.round(
        (((accum.cost90High! - accum.cost90Low!) / (accum.cost90High! + accum.cost90Low!)) * 100) *
          100
      ) / 100
    expect(accum.concentration90Pct).toBeCloseTo(accumExpectedConc90, 2)
    const massSum = accum.bins.reduce((acc, b) => acc + b.chipPct, 0)
    expect(massSum).toBeCloseTo(100, 1)
    for (const bin of accum.bins) {
      expect(bin.isProfit).toBe(bin.price <= accum.currentPrice!)
    }
    expect(accum.mainPeakPrice).not.toBeNull()
    expect(accum.supportPeakPrice!).toBeLessThan(accum.currentPrice!)
    expect(accum.resistancePeakPrice!).toBeGreaterThan(accum.currentPrice!)

    // 2. breakout_profit_locked: tight low base on heavy volume, then light-volume breakout
    const breakoutSpecs: BarSpec[] = []
    for (let i = 0; i < 55; i += 1) {
      const c = 10.0 + Math.sin(i / 4) * 0.2
      breakoutSpecs.push({
        open: c - 0.05,
        high: c + 0.15,
        low: c - 0.15,
        close: c,
        volume: 2_500_000
      })
    }
    for (let j = 1; j <= 4; j += 1) {
      const c = 10.2 + j * 0.55
      breakoutSpecs.push({
        open: c - 0.2,
        high: c + 0.08,
        low: c - 0.22,
        close: c,
        volume: 250_000
      })
    }
    const breakout = computeChipDistributionPure({
      symbol: '300750',
      market: 'CN_A',
      bars: makeOhlcvBars(breakoutSpecs, { symbol: '300750', market: 'CN_A' })
    })
    expect(breakout.chipState).toBe('breakout_profit_locked')
    expect(breakout.winnerRatioPct!).toBeGreaterThan(80)
    expect(breakout.concentration90Pct!).toBeLessThanOrEqual(22)
    expect(breakout.supportPeakPrice!).toBeLessThan(breakout.currentPrice!)

    // 3. high_divergence_distribution: chips spread broadly across 10 -> 28 (ratio > 1.56x so conc90 > 22%), closing near top
    const distSpecs: BarSpec[] = []
    for (let i = 0; i < 30; i += 1) {
      const low = 10.0
      const high = 28.0
      const c = i === 29 ? 27.6 : i % 2 === 0 ? 12.0 : 25.0
      distSpecs.push({
        open: 19.0,
        high,
        low,
        close: c,
        volume: 2_500_000
      })
    }
    const distrib = computeChipDistributionPure({
      symbol: '002230',
      market: 'CN_A',
      bars: makeOhlcvBars(distSpecs, { symbol: '002230', market: 'CN_A' })
    })
    expect(distrib.chipState).toBe('high_divergence_distribution')
    expect(distrib.winnerRatioPct!).toBeGreaterThan(80)
    expect(distrib.concentration90Pct!).toBeGreaterThan(22)

    // 4. overhead_trapped: prolonged high plateau followed by drop far below average cost
    const trappedSpecs: BarSpec[] = []
    for (let i = 0; i < 50; i += 1) {
      const c = 20.0 + Math.sin(i / 3) * 0.4
      trappedSpecs.push({
        open: c + 0.1,
        high: c + 0.3,
        low: c - 0.3,
        close: c,
        volume: 3_000_000
      })
    }
    for (let j = 1; j <= 6; j += 1) {
      const c = 19.0 - j * 1.1
      trappedSpecs.push({
        open: c + 0.5,
        high: c + 0.6,
        low: c - 0.1,
        close: c,
        volume: 400_000
      })
    }
    const trapped = computeChipDistributionPure({
      symbol: '000002',
      market: 'CN_A',
      bars: makeOhlcvBars(trappedSpecs, { symbol: '000002', market: 'CN_A' })
    })
    expect(trapped.chipState).toBe('overhead_trapped')
    expect(trapped.winnerRatioPct!).toBeLessThan(35)
    expect(trapped.resistancePeakPrice!).toBeGreaterThan(trapped.currentPrice!)
  })

  it('caps lookback at 180 bars, marks all-null-volume as insufficient (P1-21), and handles flat positive-volume prices deterministically', () => {
    const nullVolBars = makeOhlcvBars(
      Array.from({ length: 210 }, () => ({
        open: 12.0,
        high: 12.0,
        low: 12.0,
        close: 12.0,
        volume: null
      })),
      { symbol: '510300', market: 'CN_ETF', startIso: '2025-01-02' }
    )
    const nullRun1 = computeChipDistributionPure({
      symbol: '510300',
      market: 'CN_ETF',
      bars: nullVolBars,
      bucketCount: 40,
      decayFactor: 0.9
    })
    const nullRun2 = computeChipDistributionPure({
      symbol: '510300',
      market: 'CN_ETF',
      bars: [...nullVolBars].reverse(),
      bucketCount: 40,
      decayFactor: 0.9
    })
    expect(nullRun1).toEqual(nullRun2)
    expect(nullRun1.barCount).toBe(180)
    expect(nullRun1.chipState).toBe('insufficient')
    expect(nullRun1.bins).toEqual([])
    expect(nullRun1.turnoverSource).toBe('unavailable')
    expect(nullRun1.zeroVolumeSkippedBars).toBe(180)
    expect(nullRun1.winnerRatioPct).toBeNull()
    expect(nullRun1.avgCostPrice).toBeNull()
    expect(nullRun1.currentPrice).toBe(12)

    // With valid positive volume, 180-bar lookback cap and deterministic 40-bin histogram still hold
    const positiveVolFlatBars = makeOhlcvBars(
      Array.from({ length: 210 }, () => ({
        open: 12.0,
        high: 12.0,
        low: 12.0,
        close: 12.0,
        volume: 1_000_000
      })),
      { symbol: '510300', market: 'CN_ETF', startIso: '2025-01-02' }
    )
    const posRun1 = computeChipDistributionPure({
      symbol: '510300',
      market: 'CN_ETF',
      bars: positiveVolFlatBars,
      bucketCount: 40,
      decayFactor: 0.9
    })
    const posRun2 = computeChipDistributionPure({
      symbol: '510300',
      market: 'CN_ETF',
      bars: [...positiveVolFlatBars].reverse(),
      bucketCount: 40,
      decayFactor: 0.9
    })
    expect(posRun1).toEqual(posRun2)
    expect(posRun1.barCount).toBe(180)
    expect(posRun1.bins).toHaveLength(40)
    expect(posRun1.bins.reduce((s, b) => s + b.chipPct, 0)).toBeCloseTo(100, 1)
    expect(posRun1.turnoverSource).toBe('relative_volume')
    expect(posRun1.zeroVolumeSkippedBars).toBe(0)
    expect(posRun1.currentPrice).toBe(12)
  })
})

describe('v0.13.0 Short-Term Limit-Up Ladder, Space Dragon & 5-Phase Emotion Cycle Engine', () => {
  it('groups descending board ladder, resolves spaceDragon tie-breakers, caps top 6 themes, and computes exact seal/broken rates', () => {
    const limitUpStocks: LimitUpStockItem[] = [
      // 5-board tie: 000002 seals earlier than 000001; 000003 seals same time as 000002 with higher sealedAmountYuan -> 000003 wins!
      makeLimitUpStock({
        symbol: '000001',
        name: 'Late 5B',
        consecutiveBoards: 5,
        firstSealTime: '09:35:00',
        sealedAmountYuan: 200_000_000,
        industryOrTheme: 'AI Compute'
      }),
      makeLimitUpStock({
        symbol: '000002',
        name: 'Early Small 5B',
        consecutiveBoards: 5,
        firstSealTime: '09:25:00',
        sealedAmountYuan: 90_000_000,
        industryOrTheme: 'AI Compute'
      }),
      makeLimitUpStock({
        symbol: '000003',
        name: 'Space Dragon 5B',
        consecutiveBoards: 5,
        firstSealTime: '09:25:00',
        sealedAmountYuan: 180_000_000,
        industryOrTheme: 'AI Compute'
      }),
      // 3-board tier
      makeLimitUpStock({
        symbol: '000004',
        name: 'Semi Leader',
        consecutiveBoards: 3,
        industryOrTheme: 'Semiconductor'
      }),
      makeLimitUpStock({
        symbol: '000005',
        name: 'Semi Follower',
        consecutiveBoards: 2,
        industryOrTheme: 'Semiconductor'
      }),
      // Additional themes so there are 7 distinct themes -> capped to top 6
      makeLimitUpStock({ symbol: '000006', consecutiveBoards: 2, industryOrTheme: 'Robotics' }),
      makeLimitUpStock({ symbol: '000007', consecutiveBoards: 1, industryOrTheme: 'Robotics' }),
      makeLimitUpStock({ symbol: '000008', consecutiveBoards: 1, industryOrTheme: 'Low-Altitude' }),
      makeLimitUpStock({ symbol: '000009', consecutiveBoards: 1, industryOrTheme: 'Solid-State' }),
      makeLimitUpStock({ symbol: '000010', consecutiveBoards: 1, industryOrTheme: 'Quantum' }),
      makeLimitUpStock({ symbol: '000011', consecutiveBoards: 1, industryOrTheme: 'Biotech' })
    ]
    const brokenBoardStocks: LimitUpStockItem[] = [
      makeLimitUpStock({ symbol: '300001', isBrokenBoard: true, consecutiveBoards: 0, reopenCount: 2 }),
      makeLimitUpStock({ symbol: '300002', isBrokenBoard: true, consecutiveBoards: 0, reopenCount: 1 }),
      makeLimitUpStock({ symbol: '300003', isBrokenBoard: true, consecutiveBoards: 0, reopenCount: 3 }),
      makeLimitUpStock({ symbol: '300004', isBrokenBoard: true, consecutiveBoards: 0, reopenCount: 1 })
    ]

    const snap = buildShortTermSentimentSnapshotPure({
      tradeDate: '2026-12-10',
      limitUpStocks,
      brokenBoardStocks,
      limitDownCount: 3,
      dragonTigerList: [],
      source: 'test',
      offlineFallback: false,
      locale: 'en',
      fetchedAt: '2026-12-10T07:10:00.000Z'
    })

    expect(snap.limitUpCount).toBe(11)
    expect(snap.brokenBoardCount).toBe(4)
    expect(snap.limitDownCount).toBe(3)
    // 11 / (11 + 4) = 73.333% -> 73.3%, broken = 26.7%
    expect(snap.sealRatePct).toBe(73.3)
    expect(snap.brokenBoardRatePct).toBe(26.7)
    expect(snap.maxConsecutiveBoards).toBe(5)
    expect(snap.spaceDragon?.symbol).toBe('000003')
    expect(snap.boardLadder.map((t) => t.boards)).toEqual([5, 3, 2, 1])
    expect(snap.boardLadder[0].stocks.map((s) => s.symbol)).toEqual(['000003', '000002', '000001'])
    expect(snap.topThemes).toHaveLength(6)
    expect(snap.topThemes[0]).toMatchObject({
      theme: 'AI Compute',
      limitUpCount: 3,
      maxBoards: 5,
      leaderSymbol: '000003',
      leaderName: 'Space Dragon 5B'
    })
  })

  it('classifies all 6 emotion phases cleanly with bounded 0..100 score and crisp bilingual copy (zero Han in en, zero Emoji)', () => {
    const buildPool = (count: number, maxBoards: number): LimitUpStockItem[] =>
      Array.from({ length: count }, (_, idx) =>
        makeLimitUpStock({
          symbol: String(600000 + idx),
          consecutiveBoards: idx === 0 ? maxBoards : 1,
          industryOrTheme: idx % 2 === 0 ? 'AI' : 'Semi'
        })
      )
    const buildBroken = (count: number): LimitUpStockItem[] =>
      Array.from({ length: count }, (_, idx) =>
        makeLimitUpStock({
          symbol: String(300000 + idx),
          isBrokenBoard: true,
          consecutiveBoards: 0,
          reopenCount: 1
        })
      )

    const insufficient = buildShortTermSentimentSnapshotPure({
      tradeDate: '2026-12-10',
      limitUpStocks: [],
      brokenBoardStocks: [],
      limitDownCount: 0,
      locale: 'en'
    })
    expect(insufficient.emotionPhase).toBe('insufficient')
    expect(insufficient.emotionScore).toBe(0)
    expect(insufficient.sealRatePct).toBeNull()

    const icePointLowCount = buildShortTermSentimentSnapshotPure({
      tradeDate: '2026-12-10',
      limitUpStocks: buildPool(18, 2),
      brokenBoardStocks: buildBroken(10),
      limitDownCount: 12,
      locale: 'en'
    })
    expect(icePointLowCount.emotionPhase).toBe('ice_point')

    const icePointHighDown = buildShortTermSentimentSnapshotPure({
      tradeDate: '2026-12-10',
      limitUpStocks: buildPool(30, 3),
      brokenBoardStocks: buildBroken(10),
      limitDownCount: 22,
      locale: 'zh-CN'
    })
    expect(icePointHighDown.emotionPhase).toBe('ice_point')

    const repair = buildShortTermSentimentSnapshotPure({
      tradeDate: '2026-12-10',
      limitUpStocks: buildPool(38, 3),
      brokenBoardStocks: buildBroken(12),
      limitDownCount: 5,
      locale: 'en'
    })
    expect(repair.emotionPhase).toBe('repair')

    const fermentation = buildShortTermSentimentSnapshotPure({
      tradeDate: '2026-12-10',
      limitUpStocks: buildPool(60, 4),
      brokenBoardStocks: buildBroken(20),
      limitDownCount: 4,
      locale: 'zh-CN'
    })
    expect(fermentation.emotionPhase).toBe('fermentation')

    const climax = buildShortTermSentimentSnapshotPure({
      tradeDate: '2026-12-10',
      limitUpStocks: buildPool(92, 6),
      brokenBoardStocks: buildBroken(15),
      limitDownCount: 2,
      locale: 'en'
    })
    expect(climax.emotionPhase).toBe('climax')

    const retreatBroken = buildShortTermSentimentSnapshotPure({
      tradeDate: '2026-12-10',
      limitUpStocks: buildPool(52, 5),
      brokenBoardStocks: buildBroken(38),
      limitDownCount: 8,
      locale: 'en'
    })
    expect(retreatBroken.emotionPhase).toBe('divergence_retreat')

    const retreatLimitDown = buildShortTermSentimentSnapshotPure({
      tradeDate: '2026-12-10',
      limitUpStocks: buildPool(45, 4),
      brokenBoardStocks: buildBroken(10),
      limitDownCount: 19,
      locale: 'zh-CN'
    })
    expect(retreatLimitDown.emotionPhase).toBe('divergence_retreat')

    // Monotonic score ordering: climax > fermentation > repair > ice_point > insufficient
    expect(climax.emotionScore).toBeGreaterThan(fermentation.emotionScore)
    expect(fermentation.emotionScore).toBeGreaterThan(repair.emotionScore)
    expect(repair.emotionScore).toBeGreaterThan(icePointLowCount.emotionScore)

    const emojiRe = /\p{Extended_Pictographic}/u
    const hanRe = /[\u4e00-\u9fff]/
    for (const snap of [insufficient, icePointLowCount, repair, climax, retreatBroken]) {
      expect(snap.emotionScore).toBeGreaterThanOrEqual(0)
      expect(snap.emotionScore).toBeLessThanOrEqual(100)
      expect(emojiRe.test(snap.riskDisciplineNote)).toBe(false)
      expect(emojiRe.test(snap.disclaimer)).toBe(false)
      expect(hanRe.test(snap.riskDisciplineNote)).toBe(false)
      expect(hanRe.test(snap.disclaimer)).toBe(false)
    }
    for (const snapZh of [icePointHighDown, fermentation, retreatLimitDown]) {
      expect(emojiRe.test(snapZh.riskDisciplineNote)).toBe(false)
      expect(emojiRe.test(snapZh.disclaimer)).toBe(false)
      expect(hanRe.test(snapZh.riskDisciplineNote)).toBe(true)
      expect(hanRe.test(snapZh.disclaimer)).toBe(true)
    }
  })
})

describe('v0.13.0 ShortTermDataService (MarketCacheDb + EastMoney Public Parsing & Offline Fallback)', () => {
  it('loads cached OHLCV bars via canonicalizeSymbol for CYQ and parses all 4 EastMoney endpoints through QuoteSessionClient', async () => {
    const dir = makeTempDir('hf-v13-svc-')
    const cacheDb = trackCache(new MarketCacheDb(path.join(dir, 'market-cache.db')))
    const bars = makeOhlcvBars(
      Array.from({ length: 40 }, (_, i) => ({
        close: i === 39 ? 4.02 : 4.0 + Math.sin(i / 4) * 0.08,
        volume: 1_500_000
      })),
      { symbol: '510300', market: 'CN_ETF', currency: 'CNY' }
    )
    cacheDb.upsertBars(bars, { source: 'test' })

    const fetchedUrls: string[] = []
    const session = makeMockSession(async (url) => {
      fetchedUrls.push(url)
      if (url.includes('push2ex.eastmoney.com/getTopicZTPool')) {
        return makeResponse(
          JSON.stringify({
            data: {
              tc: 2,
              qdate: 20261210,
              pool: [
                {
                  c: '000001',
                  n: 'Dragon Tech',
                  m: 0,
                  p: 15800,
                  zdp: 10.03,
                  hs: 7.45,
                  fund: 120000000,
                  fbt: 92500,
                  lbt: 92500,
                  zbc: 0,
                  lbc: 5,
                  hybk: 'AI Compute'
                },
                {
                  c: '600100',
                  n: 'Chip Core',
                  m: 1,
                  p: 22450,
                  zdp: 10.0,
                  hs: 9.1,
                  fund: 65000000,
                  fbt: 93812,
                  lbt: 101205,
                  zbc: 1,
                  lbc: 3,
                  hybk: 'Semiconductor'
                }
              ]
            }
          })
        )
      }
      if (url.includes('push2ex.eastmoney.com/getTopicZBPool')) {
        return makeResponse(
          JSON.stringify({
            data: {
              tc: 1,
              qdate: 20261210,
              pool: [
                {
                  c: '300123',
                  n: 'Broken Star',
                  m: 0,
                  p: 18500,
                  zdp: 6.4,
                  hs: 18.2,
                  fbt: 94210,
                  zbc: 2,
                  hybk: 'AI Compute'
                }
              ]
            }
          })
        )
      }
      if (url.includes('push2ex.eastmoney.com/getTopicDTPool')) {
        return makeResponse(
          JSON.stringify({
            data: {
              tc: 4,
              qdate: 20261210,
              pool: [{ c: '002999' }, { c: '002998' }, { c: '002997' }, { c: '002996' }]
            }
          })
        )
      }
      if (url.includes('datacenter-web.eastmoney.com/api/data/v1/get')) {
        return makeResponse(
          JSON.stringify({
            success: true,
            result: {
              data: [
                {
                  SECURITY_CODE: '000001',
                  SECURITY_NAME_ABBR: 'Dragon Tech',
                  TRADE_DATE: '2026-12-10 00:00:00',
                  CLOSE_PRICE: 15.8,
                  CHANGE_RATE: 10.03,
                  BILLBOARD_NET_AMT: 88000000,
                  BILLBOARD_BUY_AMT: 135000000,
                  BILLBOARD_SELL_AMT: 47000000,
                  EXPLANATION: '日涨幅偏离值达到7%且含机构席位买入'
                }
              ]
            }
          })
        )
      }
      return makeResponse('{}', 404)
    })

    const sessionClient = new QuoteSessionClient({ session })
    const fixedNow = new Date('2026-12-10T07:30:00.000Z')
    const svc = new ShortTermDataService({
      cacheDb,
      sessionClient,
      nowProvider: () => fixedNow
    })

    // Canonical symbol lookup (SH510300 -> 510300)
    const cyq = svc.getChipDistribution({ symbol: 'SH510300', market: 'CN_ETF', adjMode: 'qfq' })
    expect(cyq.symbol).toBe('510300')
    expect(cyq.barCount).toBe(40)
    expect(cyq.chipState).toBe('low_concentration_accumulating')

    expect(svc.getCachedSentiment()).toBeNull()

    const snap = await svc.refreshSentiment({ tradeDate: '2026-12-10' }, 'en')
    expect(fetchedUrls).toHaveLength(4)
    expect(fetchedUrls.some((u) => u.includes('getTopicZTPool') && u.includes('date=20261210'))).toBe(
      true
    )
    expect(fetchedUrls.some((u) => u.includes('getTopicZBPool') && u.includes('date=20261210'))).toBe(
      true
    )
    expect(fetchedUrls.some((u) => u.includes('getTopicDTPool') && u.includes('date=20261210'))).toBe(
      true
    )
    expect(fetchedUrls.some((u) => u.includes('RPT_DAILYBILLBOARD_DETAILSNEW'))).toBe(true)

    expect(snap.offlineFallback).toBe(false)
    expect(snap.tradeDate).toBe('2026-12-10')
    expect(snap.limitUpCount).toBe(2)
    expect(snap.brokenBoardCount).toBe(1)
    expect(snap.limitDownCount).toBe(4)
    expect(snap.maxConsecutiveBoards).toBe(5)
    expect(snap.spaceDragon).toMatchObject({
      symbol: '000001',
      name: 'Dragon Tech',
      latestPrice: 15.8,
      firstSealTime: '09:25:00',
      sealedAmountYuan: 120000000,
      consecutiveBoards: 5
    })
    expect(snap.brokenBoardList).toHaveLength(1)
    expect(snap.brokenBoardList[0].latestPrice).toBe(18.5)
    expect(snap.dragonTigerList).toHaveLength(1)
    expect(snap.dragonTigerList[0]).toMatchObject({
      symbol: '000001',
      netBuyYuan: 88000000,
      buyAmountYuan: 135000000,
      sellAmountYuan: 47000000
    })
    expect(snap.dragonTigerList[0].seatTags).toContain('Net Buy >= 50M')
    expect(snap.dragonTigerList[0].seatTags).toContain('Institution')
    expect(svc.getCachedSentiment()).toEqual(snap)
  })

  it('degrades gracefully on partial upstream failure and full offline/proxy-blocked errors without throwing', async () => {
    const dir = makeTempDir('hf-v13-offline-')
    const cacheDb = trackCache(new MarketCacheDb(path.join(dir, 'market-cache.db')))
    const fixedNow = new Date('2026-12-10T08:00:00.000Z')

    // 1. Full offline on fresh service -> offlineFallback: true, emotionPhase: insufficient, never throws
    const offlineSession = makeMockSession(async () => {
      throw new QuoteFetchError('PROXY_UNREACHABLE', 'Proxy connection refused')
    })
    const offlineSvc = new ShortTermDataService({
      cacheDb,
      sessionClient: new QuoteSessionClient({ session: offlineSession }),
      nowProvider: () => fixedNow
    })
    const offlineSnap = await offlineSvc.refreshSentiment(undefined, 'zh-CN')
    expect(offlineSnap.offlineFallback).toBe(true)
    expect(offlineSnap.emotionPhase).toBe('insufficient')
    expect(offlineSnap.limitUpCount).toBe(0)
    expect(offlineSnap.boardLadder).toEqual([])
    expect(offlineSvc.getCachedSentiment()?.offlineFallback).toBe(true)

    // 2. Partial failure (ZTPool succeeds, LHB fails 503) -> offlineFallback: true, keeps ZTPool data!
    const partialSession = makeMockSession(async (url) => {
      if (url.includes('getTopicZTPool')) {
        return makeResponse(
          JSON.stringify({
            data: {
              tc: 1,
              qdate: 20261210,
              pool: [
                {
                  c: '000888',
                  n: 'Partial Leader',
                  p: 10500,
                  zdp: 10.0,
                  fbt: 93000,
                  lbc: 4,
                  fund: 50000000,
                  hybk: 'Robotics'
                }
              ]
            }
          })
        )
      }
      return makeResponse('Upstream unavailable', 503)
    })
    const partialSvc = new ShortTermDataService({
      cacheDb,
      sessionClient: new QuoteSessionClient({ session: partialSession }),
      nowProvider: () => fixedNow
    })
    const partialSnap = await partialSvc.refreshSentiment({ tradeDate: '2026-12-10' }, 'en')
    expect(partialSnap.offlineFallback).toBe(true)
    expect(partialSnap.source).toBe('eastmoney_partial_fallback')
    expect(partialSnap.limitUpCount).toBe(1)
    expect(partialSnap.spaceDragon?.symbol).toBe('000888')
    expect(partialSnap.dragonTigerList).toEqual([])
  })
})

describe('v0.13.0 Guarded Read-Only MCP Server (20 Tools, Privacy Canary 8362517 & Lock Revocation)', () => {
  it('registers all 20 read-only tools, enforces privacy canary 8362517 zero-leakage, strips CYQ raw prices, enforces lock/mid-flight revocation, and exposes 20 tools via HTTP JSON-RPC', async () => {
    expect(MCP_SUPPORTED_TOOLS).toHaveLength(64)
    expect(MCP_SUPPORTED_TOOLS).toContain('get_chip_distribution')
    expect(MCP_SUPPORTED_TOOLS).toContain('get_short_term_sentiment')

    const dir = makeTempDir('hf-v13-mcp-')
    const paths = resolveStoragePaths(dir)
    ensureStorageDirectories(paths)
    const engine = trackEngine(new SqliteEngine(paths.realDbPath))
    initializeFreshDatabase(engine, { profile: 'real', baseCurrency: 'CNY' })
    const nowDate = new Date('2026-12-10T09:00:00.000Z')
    const repos = createRepositories(engine, { nowProvider: () => nowDate })

    const acc = repos.portfolio.upsertAccount({
      name: 'Secret Account 8362517',
      institution: 'Canary Broker 8362517',
      accountType: 'broker',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: 'grp-default-invest'
    })
    const asset = repos.portfolio.upsertAsset({
      symbol: '510300',
      market: 'CN_ETF',
      assetClass: 'etf',
      name: 'CSI300 ETF Canary 8362517',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      includeInInvestment: true,
      accountId: acc.id,
      groupId: 'grp-default-invest'
    })
    repos.portfolio.recordTrade({
      eventType: 'OPENING_POSITION',
      eventDate: '2026-09-01',
      accountId: acc.id,
      assetId: asset.id,
      linkCashAccount: false,
      quantityScaled: toScaledQty(100),
      unitPriceScaled: toScaledPrice(83.62517),
      grossAmountMinor: 8362517,
      currency: 'CNY',
      txFxRateMicros: 1_000_000
    })

    // Populate MarketCacheDb with bars centered at canary price 83.62517
    const cacheDb = trackCache(new MarketCacheDb(paths.marketCacheDbPath!))
    cacheDb.upsertBars(
      makeOhlcvBars(
        Array.from({ length: 45 }, (_, i) => ({
          open: 83.62517 - 0.1,
          high: 83.62517 + 0.5,
          low: 83.62517 - 0.5,
          close: i === 44 ? 83.62517 : 83.62517 + Math.sin(i / 4) * 0.2,
          volume: 1_200_000
        })),
        { symbol: '510300', market: 'CN_ETF', currency: 'CNY' }
      ),
      { source: 'test' }
    )

    const mockSentimentSession = makeMockSession(async (url) => {
      if (url.includes('getTopicZTPool')) {
        return makeResponse(
          JSON.stringify({
            data: {
              tc: 55,
              qdate: 20261210,
              pool: Array.from({ length: 55 }, (_, i) => ({
                c: String(600001 + i),
                n: `Leader ${i + 1}`,
                p: 83625, // canary-like price that MUST be stripped in privacy_ratio_only!
                zdp: 10.0,
                hs: 8.5,
                fund: 8362517, // canary sealedAmountYuan that MUST be stripped in privacy_ratio_only!
                fbt: 93000 + i,
                lbt: 93000 + i,
                zbc: 0,
                lbc: i === 0 ? 5 : i < 4 ? 3 : 1,
                hybk: i < 20 ? 'AI Compute' : 'Semiconductor'
              }))
            }
          })
        )
      }
      if (url.includes('getTopicZBPool')) {
        return makeResponse(
          JSON.stringify({
            data: {
              tc: 15,
              qdate: 20261210,
              pool: Array.from({ length: 15 }, (_, i) => ({
                c: String(300001 + i),
                n: `Broken ${i + 1}`,
                p: 83625,
                zdp: 5.5,
                fbt: 94000,
                zbc: 1,
                hybk: 'AI Compute'
              }))
            }
          })
        )
      }
      if (url.includes('getTopicDTPool')) {
        return makeResponse(JSON.stringify({ data: { tc: 2, qdate: 20261210, pool: [{ c: '002001' }, { c: '002002' }] } }))
      }
      return makeResponse(JSON.stringify({ success: true, result: { data: [] } }))
    })

    const shortTermDataService = new ShortTermDataService({
      cacheDb,
      sessionClient: new QuoteSessionClient({ session: mockSentimentSession }),
      nowProvider: () => nowDate
    })

    const lockStore = new DeviceLockStore(resolveLockConfigPath(paths.securityDir))
    await lockStore.setupPin('246810')
    const guard = new SecurityGuard({
      lockStore,
      getTrustedMainFrame: () => ({ url: 'file:///app/index.html' }),
      isPackaged: true
    })

    let slowHook: (() => Promise<void>) | null = null
    let wireShortTerm = true
    const mcp = new McpService({
      securityDir: paths.securityDir,
      appVersion: '0.13.0',
      guard,
      withAuthorizedRepos: async (fn) => {
        if (slowHook) await slowHook()
        const access: McpReposAccess = {
          portfolio: repos.portfolio,
          obligations: repos.obligations,
          settingsAlerts: repos.settingsAlerts,
          ...(wireShortTerm ? { shortTermDataService } : {})
        }
        return fn(access)
      }
    })
    activeMcps.push(mcp)

    await mcp.updateSettings({ enabled: true, accessMode: 'privacy_ratio_only' })

    const v13Tools = ['get_chip_distribution', 'get_short_term_sentiment'] as const
    const v13ArgsMap: Record<(typeof v13Tools)[number], Record<string, unknown>> = {
      get_chip_distribution: { symbol: '510300', market: 'CN_ETF', adjMode: 'qfq', bucketCount: 60 },
      get_short_term_sentiment: {}
    }

    // 1. Locked refusal on both new tools
    expect(guard.isLocked()).toBe(true)
    for (const tool of v13Tools) {
      expect(
        await mcp.handleReadOnlyToolCall(tool, v13ArgsMap[tool], { callerAuthOk: true })
      ).toMatchObject({ ok: false, error: 'LOCKED_OR_REVOKED' })
    }

    // 2. Unlock: before sentiment refresh, get_short_term_sentiment returns available:true, cached:false
    expect((await guard.unlock('246810')).ok).toBe(true)
    const uncachedRes = await mcp.handleReadOnlyToolCall('get_short_term_sentiment', {}, { callerAuthOk: true })
    expect(uncachedRes.ok).toBe(true)
    if (uncachedRes.ok) {
      expect(uncachedRes.data.available).toBe(true)
      expect(uncachedRes.data.cached).toBe(false)
    }

    // Refresh sentiment so cache is populated with 55 limit-ups (fermentation)
    await shortTermDataService.refreshSentiment({ tradeDate: '2026-12-10' }, 'en')

    // 3. Verify ALL 20 MCP tools succeed in privacy_ratio_only with ZERO 8362517 canary leakage!
    const allToolArgs: Record<(typeof MCP_READ_ONLY_TOOLS)[number], Record<string, unknown>> = {
      get_portfolio_ratios: {},
      get_allocation_breakdown: {},
      get_risk_and_performance: {},
      get_cashflow_status: {},
      get_anonymized_journals: {},
      get_watchlist_status: {},
      get_risk_exposure: {},
      get_analysis_context_pack: {},
      list_research_reports: {},
      get_instrument_dossier: { symbol: '510300', market: 'CN_ETF' },
      get_ohlcv_indicators: { symbol: '510300', market: 'CN_ETF' },
      get_signal_evaluation_stats: {},
      get_research_memory: {},
      get_market_regime_snapshot: {},
      get_data_diagnostics: {},
      simulate_pretrade_impact: {
        symbol: '510300',
        market: 'CN_ETF',
        action: 'buy',
        plannedAmountMinor: 8362517
      },
      get_quant_signals_snapshot: {},
      get_trading_behavior_summary: {},
      get_fundamentals_snapshot: { symbol: '510300', market: 'CN_ETF' },
      get_symbol_catalysts: { symbol: '510300', market: 'CN_ETF' },
      get_annual_attribution: { period: 'trailing_12m' },
      get_cross_asset_context: { market: 'CN_A', sector: 'tech' },
      parse_nl_bookkeeping_drafts: { rawText: 'Alert me if AAPL drops below 200' },
      get_portfolio_xray: {},
      get_broker_live_status: {},
      get_broker_live_positions_and_analytics: {},
      get_broker_live_orders: {},
      get_broker_live_quotes_or_options: { provider: 'schwab', mode: 'quotes', symbols: ['AAPL'] },
      preview_broker_order_whatif: {
        provider: 'ibkr',
        accountId: 'U-TEST-1',
        action: 'BUY',
        symbol: 'AAPL',
        quantity: 10,
        orderType: 'LMT',
        limitPrice: 185
      },
      trigger_broker_sync_preview: {},
      list_ledger_events: {},
      audit_ledger_contradictions: {},
      get_beginner_portfolio_brief: {},
      get_runtime_health_feed: {},
      get_ui_runtime_state: {},
      run_system_doctor: {},
      ...v13ArgsMap
    }

    for (const tool of MCP_READ_ONLY_TOOLS) {
      const res = await mcp.handleReadOnlyToolCall(tool, allToolArgs[tool], { callerAuthOk: true })
      expect(res.ok).toBe(true)
      const json = JSON.stringify(res)
      expect(json).not.toContain('8362517')
      expect(json).not.toContain('8362.517')
      expect(json).not.toContain('83,625.17')
      expect(json).not.toContain('83.62517')
      expect(json).not.toContain('83.625')
      expect(json).not.toContain('Secret Account')
      expect(json).not.toContain('CSI300 ETF Canary')
      expect(json).not.toMatch(/Minor"|Scaled"|Micros"/)
    }

    // 4. Deep structural check on get_chip_distribution in privacy_ratio_only
    const chipPriv = await mcp.handleReadOnlyToolCall(
      'get_chip_distribution',
      v13ArgsMap.get_chip_distribution,
      { callerAuthOk: true }
    )
    expect(chipPriv.ok).toBe(true)
    if (chipPriv.ok) {
      expect(chipPriv.data.mode).toBe('privacy_ratio_only')
      expect(chipPriv.data.available).toBe(true)
      expect(chipPriv.data.winnerRatioPct).toBeTypeOf('number')
      expect(chipPriv.data.concentration90Pct).toBeTypeOf('number')
      expect(chipPriv.data.concentration70Pct).toBeTypeOf('number')
      expect(chipPriv.data.chipState).toBe('low_concentration_accumulating')
      expect(chipPriv.data.barCount).toBe(45)
      expect(chipPriv.data.asOfDate).toBeTypeOf('string')
      // Raw price fields & bins MUST be stripped!
      expect(chipPriv.data.currentPrice).toBeUndefined()
      expect(chipPriv.data.avgCostPrice).toBeUndefined()
      expect(chipPriv.data.cost90Low).toBeUndefined()
      expect(chipPriv.data.cost90High).toBeUndefined()
      expect(chipPriv.data.cost70Low).toBeUndefined()
      expect(chipPriv.data.cost70High).toBeUndefined()
      expect(chipPriv.data.mainPeakPrice).toBeUndefined()
      expect(chipPriv.data.supportPeakPrice).toBeUndefined()
      expect(chipPriv.data.resistancePeakPrice).toBeUndefined()
      expect(chipPriv.data.bins).toBeUndefined()
    }

    // 5. Deep structural check on get_short_term_sentiment in privacy_ratio_only
    const sentPriv = await mcp.handleReadOnlyToolCall(
      'get_short_term_sentiment',
      {},
      { callerAuthOk: true }
    )
    expect(sentPriv.ok).toBe(true)
    if (sentPriv.ok) {
      expect(sentPriv.data.available).toBe(true)
      expect(sentPriv.data.cached).toBe(true)
      expect(sentPriv.data.emotionPhase).toBe('fermentation')
      expect(sentPriv.data.emotionScore).toBeGreaterThan(50)
      expect(sentPriv.data.limitUpCount).toBe(55)
      expect(sentPriv.data.brokenBoardCount).toBe(15)
      expect(sentPriv.data.limitDownCount).toBe(2)
      expect(sentPriv.data.sealRatePct).toBe(78.6)
      expect(sentPriv.data.brokenBoardRatePct).toBe(21.4)
      expect(sentPriv.data.maxConsecutiveBoards).toBe(5)
      expect(Array.isArray(sentPriv.data.topThemes)).toBe(true)
      expect((sentPriv.data.topThemes as unknown[]).length).toBeGreaterThan(0)
      expect(Array.isArray(sentPriv.data.boardLadderSummary)).toBe(true)
      const dragon = sentPriv.data.spaceDragon as Record<string, unknown>
      expect(dragon.symbol).toBe('600001')
      expect(dragon.latestPrice).toBeUndefined()
      expect(dragon.sealedAmountYuan).toBeUndefined()
    }

    // 6. full_amounts mode exposes full CYQ prices and bins
    await mcp.updateSettings({ accessMode: 'full_amounts' })
    const chipFull = await mcp.handleReadOnlyToolCall(
      'get_chip_distribution',
      v13ArgsMap.get_chip_distribution,
      { callerAuthOk: true }
    )
    expect(chipFull.ok).toBe(true)
    if (chipFull.ok) {
      expect(chipFull.data.currentPrice).toBeTypeOf('number')
      expect(chipFull.data.avgCostPrice).toBeTypeOf('number')
      expect(Array.isArray(chipFull.data.bins)).toBe(true)
      expect((chipFull.data.bins as unknown[]).length).toBe(60)
    }

    // 7. Mid-flight revocation suppresses response
    slowHook = async () => {
      mcp.revokeAllInFlight('midflight_v13')
    }
    const revoked = await mcp.handleReadOnlyToolCall(
      'get_chip_distribution',
      v13ArgsMap.get_chip_distribution,
      { callerAuthOk: true }
    )
    slowHook = null
    expect(revoked).toMatchObject({ ok: false, error: 'LOCKED_OR_REVOKED' })

    // 8. Graceful degradation when shortTermDataService is not wired
    wireShortTerm = false
    for (const tool of v13Tools) {
      const degraded = await mcp.handleReadOnlyToolCall(tool, v13ArgsMap[tool], {
        callerAuthOk: true
      })
      expect(degraded.ok).toBe(true)
      if (degraded.ok) {
        expect(degraded.data.available).toBe(false)
      }
    }

    // 9. Loopback HTTP JSON-RPC tools/list returns all 20 tools & tools/call enforces privacy_ratio_only
    wireShortTerm = true
    await mcp.updateSettings({
      enabled: true,
      httpEnabled: true,
      httpPort: 0,
      accessMode: 'privacy_ratio_only'
    })
    const { token } = mcp.rotateToken()
    const port = mcp.getBoundHttpPort()!

    const sendRpc = (
      body: string,
      headers: Record<string, string>
    ): Promise<{ status: number; text: string }> =>
      new Promise((resolve, reject) => {
        const req = http.request(
          {
            hostname: '127.0.0.1',
            port,
            path: '/mcp',
            method: 'POST',
            headers
          },
          (res) => {
            let buf = ''
            res.on('data', (c) => {
              buf += c.toString()
            })
            res.on('end', () => resolve({ status: res.statusCode ?? 0, text: buf }))
          }
        )
        req.on('error', reject)
        req.end(body)
      })

    const badOrigin = await sendRpc(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }), {
      Host: `127.0.0.1:${port}`,
      Origin: 'https://evil.example',
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json'
    })
    expect(badOrigin.status).toBe(403)

    const badAuth = await sendRpc(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }), {
      Host: `127.0.0.1:${port}`,
      Authorization: 'Bearer invalid-token',
      'Content-Type': 'application/json'
    })
    expect(badAuth.status).toBe(401)

    const okList = await sendRpc(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }), {
      Host: `127.0.0.1:${port}`,
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json'
    })
    expect(okList.status).toBe(200)
    const parsedList = JSON.parse(okList.text) as {
      result?: { tools?: Array<{ name: string; inputSchema?: { type?: string } }> }
    }
    expect(parsedList.result?.tools).toHaveLength(64)
    expect(parsedList.result?.tools?.map((t) => t.name)).toContain('get_chip_distribution')
    expect(parsedList.result?.tools?.map((t) => t.name)).toContain('get_short_term_sentiment')
    for (const def of parsedList.result?.tools ?? []) {
      expect(def.inputSchema?.type).toBe('object')
    }

    const okCallChip = await sendRpc(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'get_chip_distribution',
          arguments: { symbol: '510300', market: 'CN_ETF', adjMode: 'qfq' }
        }
      }),
      {
        Host: `127.0.0.1:${port}`,
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json'
      }
    )
    expect(okCallChip.status).toBe(200)
    expect(okCallChip.text).not.toContain('8362517')
    expect(okCallChip.text).not.toContain('83.62517')
    const parsedChipCall = JSON.parse(okCallChip.text) as {
      result?: { structuredContent?: { chipState?: string; currentPrice?: unknown; bins?: unknown } }
    }
    expect(parsedChipCall.result?.structuredContent?.chipState).toBe('low_concentration_accumulating')
    expect(parsedChipCall.result?.structuredContent?.currentPrice).toBeUndefined()
    expect(parsedChipCall.result?.structuredContent?.bins).toBeUndefined()

    const okCallSent = await sendRpc(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'get_short_term_sentiment',
          arguments: {}
        }
      }),
      {
        Host: `127.0.0.1:${port}`,
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json'
      }
    )
    expect(okCallSent.status).toBe(200)
    expect(okCallSent.text).not.toContain('8362517')
    const parsedSentCall = JSON.parse(okCallSent.text) as {
      result?: { structuredContent?: { emotionPhase?: string; limitUpCount?: number } }
    }
    expect(parsedSentCall.result?.structuredContent?.emotionPhase).toBe('fermentation')
    expect(parsedSentCall.result?.structuredContent?.limitUpCount).toBe(55)
  })
})
