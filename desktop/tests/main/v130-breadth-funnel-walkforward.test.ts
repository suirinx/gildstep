import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SqliteEngine } from '../../src/main/db/engine'
import { MarketCacheDb } from '../../src/main/db/marketCacheDb'
import { initializeFreshDatabase } from '../../src/main/db/migrations'
import { createRepositories } from '../../src/main/db/repositories'
import {
  MARKET_BREADTH_TTL_MS,
  MarketBreadthService,
  buildEastMoneyBoardUrls
} from '../../src/main/services/market/marketBreadthService'
import {
  QuoteSessionClient,
  type ElectronSessionLike
} from '../../src/main/services/quotes/sessionClient'
import { toMinorUnits, toScaledPrice, toScaledQty } from '../../src/shared/engine/money'
import {
  computeEtfDualMomentumRotationPure,
  runCostAwareBacktestPure,
  runMultiFactorScreenerPure
} from '../../src/shared/engine/quantLab'
import {
  BUILTIN_L4_SECTOR_UNIVERSE,
  evaluateReserveSafetyStatus,
  getLocalizedL4SectorName,
  runControlledScreeningFunnelPure,
  type ScreeningFunnelEntryInput
} from '../../src/shared/engine/screeningFunnel'
import type {
  CurrencyCode,
  LookthroughResult,
  Market,
  OhlcvBarRecord
} from '../../src/shared/types/domain'

const EMOJI_RE = /\p{Extended_Pictographic}/u
const HAN_RE = /[\u4E00-\u9FFF]/

const tempDirs: string[] = []
const openCaches: MarketCacheDb[] = []
const openEngines: SqliteEngine[] = []

function makeTempDir(prefix = 'hf-v130-bfw-'): string {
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

function makeWeekdayDates(count: number, startIso = '2025-01-02'): string[] {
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

function makeBars(
  dates: readonly string[],
  closes: readonly number[],
  opts: {
    symbol: string
    market: Market
    currency?: CurrencyCode
    volume?: number | readonly number[]
    barStatuses?: ReadonlyArray<'confirmed' | 'provisional'>
    openMultiplier?: number
  }
): OhlcvBarRecord[] {
  const currency = opts.currency ?? (opts.market === 'US' ? 'USD' : 'CNY')
  return dates.map((barDate, idx) => {
    const close = closes[idx]
    const open = close * (opts.openMultiplier ?? 0.995)
    const high = Math.max(open, close) * 1.008
    const low = Math.min(open, close) * 0.992
    const vol = Array.isArray(opts.volume) ? (opts.volume[idx] ?? 1_500_000) : (opts.volume ?? 1_500_000)
    return {
      market: opts.market,
      symbol: opts.symbol,
      adjMode: 'qfq',
      barDate,
      openScaled: toScaledPrice(open),
      highScaled: toScaledPrice(high),
      lowScaled: toScaledPrice(low),
      closeScaled: toScaledPrice(close),
      adjCloseScaled: toScaledPrice(close),
      volume: vol,
      turnoverMinor: Math.round(close * vol * 100),
      barStatus: opts.barStatuses?.[idx] ?? 'confirmed',
      currency,
      source: 'test_fixture',
      fetchedAt: '2026-12-14T08:00:00.000Z'
    }
  })
}

function makeMockQuoteClient(
  handler: (url: string, init?: RequestInit) => Response | Promise<Response>
): QuoteSessionClient {
  const session: ElectronSessionLike = {
    fetch: async (url, init) => handler(url, init),
    setProxy: async () => undefined,
    closeAllConnections: async () => undefined
  }
  return new QuoteSessionClient({ session })
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' }
  })
}

// ---------------------------------------------------------------------------
// 1. QuantLab Walk-Forward Validation + Provisional & Split-Jump Guards
// ---------------------------------------------------------------------------

describe('v1.3.0 QuantLab Walk-Forward Validation & Data-Quality Guards', () => {
  it('computes 70/30 Walk-Forward IS/OOS split and classifies sustained uptrend as robust', () => {
    const dates = makeWeekdayDates(180, '2025-01-02')
    // Steady constructive uptrend with realistic gentle oscillation across all 180 bars
    const closes = dates.map((_, i) => 100 * Math.pow(1.0022, i) * (1 + 0.006 * Math.sin(i / 4)))
    const bars = makeBars(dates, closes, { symbol: 'SPY', market: 'US' })

    const res = runCostAwareBacktestPure({
      request: {
        strategyId: 'dca_periodic',
        symbol: 'SPY',
        market: 'US',
        rebalanceIntervalDays: 10,
        commissionBps: 5,
        slippageBps: 5,
        enableWalkForward: true
      },
      seriesByKey: new Map([['US:SPY', bars]]),
      locale: 'en',
      nowIso: '2026-12-14T10:00:00.000Z'
    })

    expect(res.status).toBe('ok')
    expect(res.tradingDays).toBe(180)
    expect(res.walkForward).toBeDefined()
    const wf = res.walkForward!
    expect(wf.splitDate).toBe(dates[Math.floor(180 * 0.7)])
    expect(wf.inSampleReturnBps).toBeGreaterThan(1500)
    expect(wf.outOfSampleReturnBps).toBeGreaterThan(500)
    expect(wf.inSampleSharpe).not.toBeNull()
    expect(wf.outOfSampleSharpe).not.toBeNull()
    expect(wf.outOfSampleSharpe!).toBeGreaterThanOrEqual(0.5)
    expect(wf.outOfSampleMaxDrawdownBps).toBeLessThanOrEqual(0)
    expect(wf.degradationRatio).not.toBeNull()
    expect(wf.robustnessVerdict).toBe('robust')
  })

  it('classifies strong in-sample rally followed by severe OOS drawdown as overfit_risk', () => {
    const dates = makeWeekdayDates(180, '2025-01-02')
    const splitIdx = Math.floor(180 * 0.7) // 126
    const closes = dates.map((_, i) => {
      if (i <= splitIdx) {
        return 100 * Math.pow(1.004, i)
      }
      const peak = 100 * Math.pow(1.004, splitIdx)
      const oosStep = i - splitIdx
      return peak * Math.pow(0.993, oosStep)
    })
    const bars = makeBars(dates, closes, { symbol: 'QQQ', market: 'US' })

    const res = runCostAwareBacktestPure({
      request: {
        strategyId: 'dca_periodic',
        symbol: 'QQQ',
        market: 'US',
        rebalanceIntervalDays: 10,
        commissionBps: 5,
        slippageBps: 5,
        enableWalkForward: true
      },
      seriesByKey: new Map([['US:QQQ', bars]]),
      locale: 'en',
      nowIso: '2026-12-14T10:00:00.000Z'
    })

    expect(res.status).toBe('ok')
    expect(res.walkForward).toBeDefined()
    const wf = res.walkForward!
    expect(wf.splitDate).toBe(dates[splitIdx])
    expect(wf.inSampleReturnBps).toBeGreaterThan(500)
    expect(wf.outOfSampleReturnBps).toBeLessThanOrEqual(-500)
    expect(wf.outOfSampleMaxDrawdownBps).toBeLessThan(-1000)
    expect(wf.degradationRatio).not.toBeNull()
    expect(wf.degradationRatio!).toBeLessThan(0)
    expect(wf.robustnessVerdict).toBe('overfit_risk')
  })

  it('returns insufficient walkForward verdict when aligned simulation length is < 120 bars', () => {
    const dates = makeWeekdayDates(90, '2025-05-01')
    const closes = dates.map((_, i) => 50 + i * 0.2)
    const bars = makeBars(dates, closes, { symbol: '510300', market: 'CN_ETF' })

    const res = runCostAwareBacktestPure({
      request: {
        strategyId: 'dca_periodic',
        symbol: '510300',
        market: 'CN_ETF',
        rebalanceIntervalDays: 10,
        enableWalkForward: true
      },
      seriesByKey: new Map([['CN_ETF:510300', bars]]),
      locale: 'zh-CN'
    })

    expect(res.status).toBe('ok')
    expect(res.tradingDays).toBe(90)
    expect(res.walkForward).toBeDefined()
    expect(res.walkForward!.robustnessVerdict).toBe('insufficient')
    expect(res.walkForward!.degradationRatio).toBeNull()
    expect(res.walkForward!.inSampleSharpe).toBeNull()
    expect(res.walkForward!.outOfSampleSharpe).toBeNull()

    // Omitting enableWalkForward preserves backwards-compatible undefined walkForward
    const resWithoutWf = runCostAwareBacktestPure({
      request: {
        strategyId: 'dca_periodic',
        symbol: '510300',
        market: 'CN_ETF',
        rebalanceIntervalDays: 10
      },
      seriesByKey: new Map([['CN_ETF:510300', bars]]),
      locale: 'en'
    })
    expect(resWithoutWf.walkForward).toBeUndefined()
  })

  it('strictly excludes provisional intraday bars across Screener, ETF Rotation, and Backtester', () => {
    const dates = makeWeekdayDates(81, '2025-01-02')
    const confirmedDates = dates.slice(0, 80)
    const confirmedCloses = confirmedDates.map((_, i) => 100 + i * 0.5)
    const confirmedBars = makeBars(confirmedDates, confirmedCloses, {
      symbol: '510300',
      market: 'CN_ETF'
    })

    // Append an extreme provisional intraday crash bar (-45%!) on day 81
    const withProvisional: OhlcvBarRecord[] = [
      ...confirmedBars,
      ...makeBars([dates[80]], [75], {
        symbol: '510300',
        market: 'CN_ETF',
        barStatuses: ['provisional']
      })
    ]

    // 1. Multi-factor Screener
    const screenerClean = runMultiFactorScreenerPure({
      strategyId: 'momentum_anti_chase',
      entries: [
        { symbol: '510300', market: 'CN_ETF', name: 'CSI 300 ETF', sourceBucket: 'builtin_etf', bars: confirmedBars }
      ],
      locale: 'en',
      nowIso: '2026-12-14T10:00:00.000Z'
    })
    const screenerProv = runMultiFactorScreenerPure({
      strategyId: 'momentum_anti_chase',
      entries: [
        { symbol: '510300', market: 'CN_ETF', name: 'CSI 300 ETF', sourceBucket: 'builtin_etf', bars: withProvisional }
      ],
      locale: 'en',
      nowIso: '2026-12-14T10:00:00.000Z'
    })
    expect(screenerProv.items[0]).toEqual(screenerClean.items[0])
    expect(screenerProv.items[0].barCount).toBe(80)
    expect(screenerProv.items[0].asOfDate).toBe(confirmedDates[79])

    // 2. ETF Dual-Momentum Rotation
    const rotClean = computeEtfDualMomentumRotationPure({
      entries: [{ symbol: '510300', market: 'CN_ETF', name: 'CSI 300 ETF', bars: confirmedBars }],
      locale: 'en',
      nowIso: '2026-12-14T10:00:00.000Z'
    })
    const rotProv = computeEtfDualMomentumRotationPure({
      entries: [{ symbol: '510300', market: 'CN_ETF', name: 'CSI 300 ETF', bars: withProvisional }],
      locale: 'en',
      nowIso: '2026-12-14T10:00:00.000Z'
    })
    expect(rotProv).toEqual(rotClean)

    // 3. Cost-Aware Backtester
    const btClean = runCostAwareBacktestPure({
      request: { strategyId: 'ma_trend_filter', symbol: '510300', market: 'CN_ETF', fastMa: 5, slowMa: 20 },
      seriesByKey: new Map([['CN_ETF:510300', confirmedBars]]),
      locale: 'en',
      nowIso: '2026-12-14T10:00:00.000Z'
    })
    const btProv = runCostAwareBacktestPure({
      request: { strategyId: 'ma_trend_filter', symbol: '510300', market: 'CN_ETF', fastMa: 5, slowMa: 20 },
      seriesByKey: new Map([['CN_ETF:510300', withProvisional]]),
      locale: 'en',
      nowIso: '2026-12-14T10:00:00.000Z'
    })
    expect(btProv).toEqual(btClean)
    expect(btProv.endDate).toBe(confirmedDates[79])
  })

  it('emits transparent bilingual split-like jump warnings in Screener and Backtester without Emoji or Han in EN', () => {
    const dates = makeWeekdayDates(70, '2025-01-02')
    // Unadjusted 2:1 stock split drop (-50%) at bar 45
    const closes = dates.map((_, i) => (i < 45 ? 100 + i * 0.2 : 52 + (i - 45) * 0.1))
    const bars = makeBars(dates, closes, { symbol: 'NVDA', market: 'US' })

    const scrEn = runMultiFactorScreenerPure({
      entries: [{ symbol: 'NVDA', market: 'US', name: 'NVIDIA', sourceBucket: 'watchlist', bars }],
      locale: 'en'
    })
    expect(scrEn.items[0].whyCaution.some((c) => /split-like|QFQ/i.test(c))).toBe(true)
    expect(HAN_RE.test(scrEn.items[0].whyCaution.join(' '))).toBe(false)
    expect(EMOJI_RE.test(scrEn.items[0].whyCaution.join(' '))).toBe(false)

    const btEn = runCostAwareBacktestPure({
      request: { strategyId: 'dca_periodic', symbol: 'NVDA', market: 'US', rebalanceIntervalDays: 10 },
      seriesByKey: new Map([['US:NVDA', bars]]),
      locale: 'en'
    })
    expect(btEn.disclaimer).toContain('Historical backtest')
    expect(btEn.disclaimer).toMatch(/split-like/i)
    expect(HAN_RE.test(btEn.disclaimer)).toBe(false)
    expect(EMOJI_RE.test(btEn.disclaimer)).toBe(false)

    const btZh = runCostAwareBacktestPure({
      request: { strategyId: 'dca_periodic', symbol: 'NVDA', market: 'US', rebalanceIntervalDays: 10 },
      seriesByKey: new Map([['US:NVDA', bars]]),
      locale: 'zh-CN'
    })
    expect(btZh.disclaimer).toContain('历史回测')
    expect(btZh.disclaimer).toContain('除权跳变')
    expect(EMOJI_RE.test(btZh.disclaimer)).toBe(false)
  })

  it('supports Walk-Forward on ma_trend_filter and etf_dual_momentum including moderate verdict classification', () => {
    // 200 bars -> ma_trend_filter (slowMa=40) has 161 aligned simulation bars (>= 120!)
    // Mildly choppy sideways-slight-dip OOS produces 'moderate' verdict (OOS return >= -500 bps, not robust)
    const dates = makeWeekdayDates(200, '2025-01-02')
    const flatOscCloses = dates.map((_, i) => 100 + 2 * Math.sin(i / 6))
    const barsA = makeBars(dates, flatOscCloses, { symbol: '510300', market: 'CN_ETF' })

    const maRes = runCostAwareBacktestPure({
      request: {
        strategyId: 'ma_trend_filter',
        symbol: '510300',
        market: 'CN_ETF',
        fastMa: 10,
        slowMa: 40,
        commissionBps: 2,
        slippageBps: 2,
        enableWalkForward: true
      },
      seriesByKey: new Map([['CN_ETF:510300', barsA]]),
      locale: 'en'
    })
    expect(maRes.status).toBe('ok')
    expect(maRes.tradingDays).toBeGreaterThanOrEqual(120)
    expect(maRes.walkForward).toBeDefined()
    expect(['moderate', 'robust', 'overfit_risk']).toContain(maRes.walkForward!.robustnessVerdict)
    expect(maRes.walkForward!.robustnessVerdict).toBe('moderate')

    // ETF Dual Momentum across 2 assets over 200 bars (lookback=40 -> 160 aligned simulation bars >= 120)
    const steadyUpCloses = dates.map((_, i) => 50 * Math.pow(1.0025, i) * (1 + 0.005 * Math.cos(i / 3)))
    const steadyDownCloses = dates.map((_, i) => 80 * Math.pow(0.999, i))
    const rotRes = runCostAwareBacktestPure({
      request: {
        strategyId: 'etf_dual_momentum',
        universe: [
          { symbol: '510300', market: 'CN_ETF' },
          { symbol: '518880', market: 'CN_ETF' }
        ],
        lookbackDays: 40,
        rebalanceIntervalDays: 15,
        commissionBps: 3,
        slippageBps: 3,
        enableWalkForward: true
      },
      seriesByKey: new Map([
        ['CN_ETF:510300', makeBars(dates, steadyUpCloses, { symbol: '510300', market: 'CN_ETF' })],
        ['CN_ETF:518880', makeBars(dates, steadyDownCloses, { symbol: '518880', market: 'CN_ETF' })]
      ]),
      locale: 'en'
    })
    expect(rotRes.status).toBe('ok')
    expect(rotRes.tradingDays).toBeGreaterThanOrEqual(120)
    expect(rotRes.walkForward).toBeDefined()
    expect(rotRes.walkForward!.robustnessVerdict).toBe('robust')
    expect(rotRes.walkForward!.outOfSampleReturnBps).toBeGreaterThan(0)
  })
})

// ---------------------------------------------------------------------------
// 2. 5-Tier Controlled Screening Funnel Engine
// ---------------------------------------------------------------------------

describe('v1.3.0 Controlled 5-Tier Screening Funnel Engine', () => {
  it('exposes curated 84-instrument BUILTIN_L4_SECTOR_UNIVERSE spanning all 6 presets and required symbols', () => {
    expect(BUILTIN_L4_SECTOR_UNIVERSE.length).toBe(84)

    const symbolSet = new Set(BUILTIN_L4_SECTOR_UNIVERSE.map((d) => `${d.market}:${d.symbol}`))
    expect(symbolSet.size).toBe(BUILTIN_L4_SECTOR_UNIVERSE.length)

    const requiredSymbols = [
      'NVDA', 'AAPL', 'MSFT', 'AVGO', 'TSM', 'XLK', 'SMH', '300750', '688981',
      'LLY', 'UNH', 'JNJ', 'XLV', '600276',
      'JPM', 'BRK.B', 'V', 'XLF', '600036', '601318',
      'AMZN', 'COST', 'WMT', 'XLY', '600519', '000858',
      'XOM', 'CAT', 'XLE', 'XLI', '601899',
      'SCHD', 'XLP', 'XLU', '600900', '601088'
    ]
    const rawSymSet = new Set(BUILTIN_L4_SECTOR_UNIVERSE.map((d) => d.symbol))
    for (const sym of requiredSymbols) {
      expect(rawSymSet.has(sym), `missing required L4 symbol ${sym}`).toBe(true)
    }

    const sectorsPresent = new Set(BUILTIN_L4_SECTOR_UNIVERSE.map((d) => d.usSector))
    expect(Array.from(sectorsPresent).sort()).toEqual([
      'consumer',
      'dividend_defensive',
      'energy_industrial',
      'financials',
      'healthcare',
      'tech_semi'
    ])

    for (const def of BUILTIN_L4_SECTOR_UNIVERSE) {
      expect(getLocalizedL4SectorName(def, 'en')).toBe(def.nameEn)
      expect(getLocalizedL4SectorName(def, 'zh-CN')).toBe(def.nameZh)
      expect(HAN_RE.test(def.nameEn)).toBe(false)
      expect(EMOJI_RE.test(def.nameEn)).toBe(false)
      expect(EMOJI_RE.test(def.nameZh)).toBe(false)
    }
  })

  it('evaluates L1-L4 tiers with confirmed-bar enforcement, exact coveragePct, and degradedNotes', () => {
    const dates65 = makeWeekdayDates(65, '2025-01-02')
    const dates24 = makeWeekdayDates(24, '2025-05-01')

    // Breakout uptrend series (65 confirmed bars -> triggers turtle_donchian)
    const breakoutCloses = dates65.map((_, i) => (i < 64 ? 100 + i * 0.15 : 118))
    const breakoutVols = dates65.map((_, i) => (i < 64 ? 1_000_000 : 2_500_000))

    // 19 confirmed + 5 provisional bars -> MUST be skipped as < 20 confirmed bars!
    const almostEnoughBars = makeBars(
      dates24,
      dates24.map((_, i) => 50 + i * 0.2),
      {
        symbol: '688981',
        market: 'CN_A',
        barStatuses: dates24.map((_, i) => (i < 19 ? 'confirmed' : 'provisional'))
      }
    )

    const entries: ScreeningFunnelEntryInput[] = [
      {
        symbol: '600519',
        market: 'CN_A',
        name: 'Kweichow Moutai',
        tier: 'L1_holdings',
        bars: makeBars(dates65, breakoutCloses, { symbol: '600519', market: 'CN_A', volume: breakoutVols })
      },
      {
        // Duplicate in L4 -> must deduplicate keeping L1_holdings!
        symbol: '600519',
        market: 'CN_A',
        name: 'Kweichow Moutai',
        tier: 'L4_cn_us_sectors',
        usSector: 'consumer',
        bars: []
      },
      {
        symbol: 'AAPL',
        market: 'US',
        name: 'Apple',
        tier: 'L2_watchlist',
        usSector: 'tech_semi',
        bars: makeBars(dates65, dates65.map((_, i) => 180 + i * 0.3), { symbol: 'AAPL', market: 'US' })
      },
      {
        symbol: '510300',
        market: 'CN_ETF',
        name: 'CSI 300 ETF',
        tier: 'L3_core_etfs',
        bars: [] // unsynced
      },
      {
        symbol: '688981',
        market: 'CN_A',
        name: 'SMIC',
        tier: 'L4_cn_us_sectors',
        usSector: 'tech_semi',
        bars: almostEnoughBars
      },
      {
        symbol: 'LLY',
        market: 'US',
        name: 'Eli Lilly',
        tier: 'L4_cn_us_sectors',
        usSector: 'healthcare',
        bars: [] // unsynced
      },
      {
        symbol: 'XOM',
        market: 'US',
        name: 'Exxon Mobil',
        tier: 'L4_cn_us_sectors',
        usSector: 'energy_industrial',
        bars: [] // unsynced
      }
    ]

    const result = runControlledScreeningFunnelPure({
      request: {
        tiers: ['L1_holdings', 'L2_watchlist', 'L3_core_etfs', 'L4_cn_us_sectors'],
        usSector: 'all',
        strategyFilter: 'all'
      },
      entries,
      personalRealInvestableBaseMinor: toMinorUnits(50_000, 'CNY'),
      reserveWindowDays: 30,
      locale: 'en',
      nowIso: '2026-12-14T10:00:00.000Z'
    })

    // 6 unique symbols after deduping 600519 (L1 wins over L4)
    expect(result.totalUniverseCount).toBe(6)
    // Only 600519 and AAPL have >= 20 confirmed bars (688981 has only 19 confirmed!)
    expect(result.coveredWithBarsCount).toBe(2)
    expect(result.skippedInsufficientCount).toBe(4)
    expect(result.coveragePct).toBe(Math.round((2 / 6) * 100)) // 33%
    expect(result.candidates.length).toBe(2)

    const moutai = result.candidates.find((c) => c.symbol === '600519')!
    expect(moutai.tier).toBe('L1_holdings')
    expect(moutai.userAlreadyHeld).toBe(true)
    expect(moutai.matchedStrategies).toContain('volume_breakout')
    expect(moutai.matchedStrategies).toContain('turtle_donchian')
    expect(moutai.strategyScore).toBeGreaterThanOrEqual(80)

    // Degraded notes disclose both <50% coverage and unsynced L4 symbols, with 0 Han / 0 Emoji
    expect(result.degradedNotes.some((n) => /33%/.test(n))).toBe(true)
    expect(result.degradedNotes.some((n) => /L4 sector/i.test(n))).toBe(true)
    expect(HAN_RE.test(result.degradedNotes.join(' '))).toBe(false)
    expect(EMOJI_RE.test(result.degradedNotes.join(' '))).toBe(false)
  })

  it('filters US/L4 items strictly by usSector preset (tech_semi vs healthcare) and optional strategyFilter', () => {
    const dates = makeWeekdayDates(65, '2025-01-02')
    const breakoutCloses = dates.map((_, i) => (i < 64 ? 100 + i * 0.2 : 125))
    const flatCloses = dates.map((_, i) => 100 + (i % 2 === 0 ? 0.3 : -0.3))

    const entries: ScreeningFunnelEntryInput[] = [
      {
        symbol: 'NVDA',
        market: 'US',
        name: 'NVIDIA',
        tier: 'L4_cn_us_sectors',
        usSector: 'tech_semi',
        bars: makeBars(dates, breakoutCloses, { symbol: 'NVDA', market: 'US' })
      },
      {
        symbol: 'SMH',
        market: 'US',
        name: 'VanEck Semiconductor ETF',
        tier: 'L4_cn_us_sectors',
        usSector: 'tech_semi',
        bars: makeBars(dates, flatCloses, { symbol: 'SMH', market: 'US' })
      },
      {
        symbol: 'LLY',
        market: 'US',
        name: 'Eli Lilly',
        tier: 'L4_cn_us_sectors',
        usSector: 'healthcare',
        bars: makeBars(dates, breakoutCloses, { symbol: 'LLY', market: 'US' })
      },
      {
        symbol: '600276',
        market: 'CN_A',
        name: 'Hengrui Pharma',
        tier: 'L4_cn_us_sectors',
        usSector: 'healthcare',
        bars: makeBars(dates, flatCloses, { symbol: '600276', market: 'CN_A' })
      }
    ]

    const techRes = runControlledScreeningFunnelPure({
      request: { tiers: ['L4_cn_us_sectors'], usSector: 'tech_semi' },
      entries,
      personalRealInvestableBaseMinor: toMinorUnits(100_000, 'CNY'),
      locale: 'en'
    })
    expect(techRes.usSector).toBe('tech_semi')
    expect(techRes.totalUniverseCount).toBe(2)
    expect(techRes.candidates.map((c) => c.symbol).sort()).toEqual(['NVDA', 'SMH'])

    const healthRes = runControlledScreeningFunnelPure({
      request: { tiers: ['L4_cn_us_sectors'], usSector: 'healthcare' },
      entries,
      personalRealInvestableBaseMinor: toMinorUnits(100_000, 'CNY'),
      locale: 'en'
    })
    expect(healthRes.usSector).toBe('healthcare')
    expect(healthRes.totalUniverseCount).toBe(2)
    expect(healthRes.candidates.map((c) => c.symbol).sort()).toEqual(['600276', 'LLY'])

    // Apply strategyFilter: 'turtle_donchian' -> only breakout NVDA passes, flat SMH is excluded
    const filteredTech = runControlledScreeningFunnelPure({
      request: {
        tiers: ['L4_cn_us_sectors'],
        usSector: 'tech_semi',
        strategyFilter: 'turtle_donchian'
      },
      entries,
      personalRealInvestableBaseMinor: toMinorUnits(100_000, 'CNY'),
      locale: 'en'
    })
    expect(filteredTech.coveredWithBarsCount).toBe(2)
    expect(filteredTech.candidates.map((c) => c.symbol)).toEqual(['NVDA'])
    expect(filteredTech.candidates[0].matchedStrategies).toContain('turtle_donchian')
  })

  it('attaches direct weight, look-through overlap bps, and exact reserveSafetyStatus (safe/caution/shortfall/unknown)', () => {
    // Unit-check all reserveSafetyStatus branches
    expect(evaluateReserveSafetyStatus(10_000, null)).toBe('unknown')
    expect(evaluateReserveSafetyStatus(10_000, 0)).toBe('shortfall')
    expect(evaluateReserveSafetyStatus(10_000, -500)).toBe('shortfall')
    expect(evaluateReserveSafetyStatus(12_000, 10_000)).toBe('shortfall')
    expect(evaluateReserveSafetyStatus(6_001, 10_000)).toBe('caution')
    expect(evaluateReserveSafetyStatus(6_000, 10_000)).toBe('safe')
    expect(evaluateReserveSafetyStatus(undefined, 10_000)).toBe('safe')

    const dates = makeWeekdayDates(30, '2025-03-01')
    const bars = makeBars(dates, dates.map((_, i) => 120 + i * 0.4), { symbol: 'NVDA', market: 'US' })

    const lookthrough: LookthroughResult = {
      asOfDate: '2026-12-14',
      totalPortfolioBaseMinor: toMinorUnits(100_000, 'CNY'),
      knownDisclosedBps: 8000,
      unknownUndisclosedBps: 2000,
      items: [
        {
          underlyingKey: 'NVDA',
          underlyingSymbol: 'NVDA',
          underlyingName: 'NVIDIA',
          directWeightBps: 450,
          indirectWeightBps: 320,
          totalKnownWeightBps: 770,
          directValueBaseMinor: toMinorUnits(4_500, 'CNY'),
          indirectValueBaseMinor: toMinorUnits(3_200, 'CNY'),
          totalKnownValueBaseMinor: toMinorUnits(7_700, 'CNY'),
          contributors: []
        }
      ],
      disclosuresUsed: [],
      staleOrMissingFunds: []
    }

    const baseInput = {
      entries: [
        {
          symbol: 'NVDA',
          market: 'US' as Market,
          name: 'NVIDIA',
          tier: 'L4_cn_us_sectors' as const,
          usSector: 'tech_semi' as const,
          bars
        }
      ],
      lookthrough,
      reserveWindowDays: 30,
      locale: 'zh-CN' as const
    }

    const resSafe = runControlledScreeningFunnelPure({
      ...baseInput,
      request: { plannedAmountBaseMinor: toMinorUnits(4_000, 'CNY') },
      personalRealInvestableBaseMinor: toMinorUnits(10_000, 'CNY')
    })
    expect(resSafe.candidates[0].userAlreadyHeld).toBe(true)
    expect(resSafe.candidates[0].userWeightBps).toBe(450)
    expect(resSafe.candidates[0].lookThroughOverlapBps).toBe(320)
    expect(resSafe.candidates[0].reserveSafetyStatus).toBe('safe')
    expect(resSafe.candidates[0].cautions.some((c) => c.includes('穿透持仓重叠'))).toBe(true)

    const resCaution = runControlledScreeningFunnelPure({
      ...baseInput,
      request: { plannedAmountBaseMinor: toMinorUnits(7_500, 'CNY') },
      personalRealInvestableBaseMinor: toMinorUnits(10_000, 'CNY')
    })
    expect(resCaution.candidates[0].reserveSafetyStatus).toBe('caution')

    const resShortfall = runControlledScreeningFunnelPure({
      ...baseInput,
      request: { plannedAmountBaseMinor: toMinorUnits(12_000, 'CNY') },
      personalRealInvestableBaseMinor: toMinorUnits(10_000, 'CNY')
    })
    expect(resShortfall.candidates[0].reserveSafetyStatus).toBe('shortfall')

    const resUnknown = runControlledScreeningFunnelPure({
      ...baseInput,
      request: { plannedAmountBaseMinor: toMinorUnits(5_000, 'CNY') },
      personalRealInvestableBaseMinor: null
    })
    expect(resUnknown.candidates[0].reserveSafetyStatus).toBe('unknown')
    expect(resUnknown.degradedNotes.some((n) => n.includes('unknown'))).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// 3. MarketBreadthService (EastMoney Boards + TTL + Offline + OHLCV + Personal Overlay)
// ---------------------------------------------------------------------------

describe('v1.3.0 MarketBreadthService', () => {
  const sampleIndustryPayload = {
    rc: 0,
    data: {
      total: 86,
      diff: [
        {
          f12: 'BK1036',
          f14: '半导体',
          f3: 3.42,
          f62: 2_850_000_000,
          f104: 112,
          f105: 18,
          f128: '中芯国际',
          f140: '688981'
        },
        {
          f12: 'BK0475',
          f14: '银行',
          f3: 1.15,
          f62: 920_000_000,
          f104: 34,
          f105: 8,
          f128: '招商银行',
          f140: '600036'
        },
        {
          f12: 'BK0477',
          f14: '酿酒行业',
          f3: -0.68,
          f62: -410_000_000,
          f104: 9,
          f105: 27,
          f128: '贵州茅台',
          f140: '600519'
        },
        {
          f12: 'BK0428',
          f14: '电力行业',
          f3: 0.45,
          f62: 150_000_000,
          f104: 41,
          f105: 25,
          f128: '长江电力',
          f140: '600900'
        }
      ]
    }
  }

  const sampleConceptPayload = {
    rc: 0,
    data: {
      total: 320,
      diff: [
        {
          f12: 'BK0800',
          f14: '人工智能',
          f3: 4.18,
          f62: 3_600_000_000,
          f104: 185,
          f105: 32,
          f128: '寒武纪',
          f140: '688256'
        },
        {
          f12: 'BK1090',
          f14: '人形机器人',
          f3: 2.76,
          f62: 1_120_000_000,
          f104: 76,
          f105: 14,
          f128: '拓普集团',
          f140: '601689'
        }
      ]
    }
  }

  it('fetches & parses EastMoney industry and concept boards via QuoteSessionClient with 15-min TTL cache', async () => {
    const cacheDb = trackCache(new MarketCacheDb(':memory:'))
    const requestedUrls: string[] = []
    let clockMs = Date.parse('2026-12-14T09:00:00.000Z')

    const sessionClient = makeMockQuoteClient((url) => {
      requestedUrls.push(url)
      if (url.includes('fs=m:90+t:2+f:!50')) {
        return jsonResponse(sampleIndustryPayload)
      }
      if (url.includes('fs=m:90+t:3+f:!50')) {
        return jsonResponse(sampleConceptPayload)
      }
      return jsonResponse({ rc: -1, data: null }, 404)
    })

    const urls = buildEastMoneyBoardUrls()
    expect(urls.industryUrl).toContain('https://push2.eastmoney.com/api/qt/clist/get')
    expect(urls.industryUrl).toContain('fs=m:90+t:2+f:!50')
    expect(urls.industryUrl).toContain('fields=f12,f14,f3,f62,f104,f105,f128,f140')
    expect(urls.conceptUrl).toContain('fs=m:90+t:3+f:!50')

    const service = new MarketBreadthService({
      sessionClient,
      cacheDb,
      nowProvider: () => new Date(clockMs)
    })

    // First call hits both EastMoney endpoints
    const snap1 = await service.getBreadthAndSectors(null, {}, 'en')
    expect(requestedUrls.length).toBe(2)
    expect(snap1.offlineFallback).toBe(false)
    expect(snap1.dataQuality.status).toBe('fresh')
    expect(snap1.dataQuality.coveragePct).toBe(100)
    expect(snap1.sectors.length).toBe(4)
    expect(snap1.concepts.length).toBe(2)

    // Sorted by changePct DESC
    expect(snap1.sectors[0]).toMatchObject({
      code: 'BK1036',
      name: '半导体',
      kind: 'industry',
      changePct: 3.42,
      mainNetInflow: 2_850_000_000,
      leadingStockName: '中芯国际',
      leadingStockSymbol: '688981',
      risingCount: 112,
      fallingCount: 18
    })
    expect(snap1.concepts[0]).toMatchObject({
      code: 'BK0800',
      name: '人工智能',
      kind: 'concept',
      changePct: 4.18
    })

    // CN_A breadth aggregates rising/falling counts from industry boards
    const cnBreadth = snap1.breadth.find((b) => b.market === 'CN_A')!
    expect(cnBreadth.risingCount).toBe(112 + 34 + 9 + 41)
    expect(cnBreadth.fallingCount).toBe(18 + 8 + 27 + 25)
    expect(cnBreadth.breadthScore).not.toBeNull()
    expect(HAN_RE.test(cnBreadth.regimeNote)).toBe(false)
    expect(EMOJI_RE.test(cnBreadth.regimeNote)).toBe(false)

    // Second call 5 minutes later uses TTL cache (0 new HTTP fetches)
    clockMs += 5 * 60 * 1000
    const snap2 = await service.getBreadthAndSectors(null, {}, 'en')
    expect(requestedUrls.length).toBe(2)
    expect(snap2.fetchedAt).toBe(snap1.fetchedAt)

    // forceRefresh bypasses TTL cache
    const snap3 = await service.getBreadthAndSectors(null, { forceRefresh: true }, 'en')
    expect(requestedUrls.length).toBe(4)
    expect(snap3.fetchedAt).toBe(new Date(clockMs).toISOString())

    // Advancing past 15-minute TTL refreshes automatically
    clockMs += MARKET_BREADTH_TTL_MS + 1000
    await service.getBreadthAndSectors(null, {}, 'en')
    expect(requestedUrls.length).toBe(6)
  })

  it('degrades gracefully when offline (both empty-cache unavailable and stale-cache fallback) and handles partial failures', async () => {
    const cacheDb = trackCache(new MarketCacheDb(':memory:'))
    let mode: 'offline' | 'partial' | 'online' = 'offline'
    let clockMs = Date.parse('2026-12-14T10:00:00.000Z')

    const sessionClient = makeMockQuoteClient((url) => {
      if (mode === 'offline') {
        throw new Error('Network unreachable')
      }
      if (mode === 'partial' && url.includes('fs=m:90+t:3+f:!50')) {
        return jsonResponse({ rc: -1, data: null }, 503)
      }
      if (url.includes('fs=m:90+t:2+f:!50')) {
        return jsonResponse(sampleIndustryPayload)
      }
      return jsonResponse(sampleConceptPayload)
    })

    const service = new MarketBreadthService({
      sessionClient,
      cacheDb,
      nowProvider: () => new Date(clockMs)
    })

    // 1. Cold offline -> never throws, returns unavailable quality + empty boards
    const offlineSnap = await service.getBreadthAndSectors(null, {}, 'en')
    expect(offlineSnap.offlineFallback).toBe(true)
    expect(offlineSnap.sectors).toEqual([])
    expect(offlineSnap.concepts).toEqual([])
    expect(offlineSnap.dataQuality.status).toBe('unavailable')
    expect(offlineSnap.dataQuality.coveragePct).toBe(0)

    // 2. Partial failure (industry succeeds, concept returns HTTP 503)
    mode = 'partial'
    const partialSnap = await service.getBreadthAndSectors(null, { forceRefresh: true }, 'en')
    expect(partialSnap.offlineFallback).toBe(false)
    expect(partialSnap.sectors.length).toBe(4)
    expect(partialSnap.concepts.length).toBe(0)
    expect(partialSnap.dataQuality.status).toBe('partial')
    expect(partialSnap.dataQuality.coveragePct).toBe(50)

    // 3. Full online refresh populates cache
    mode = 'online'
    clockMs += 60_000
    const onlineSnap = await service.getBreadthAndSectors(null, { forceRefresh: true }, 'en')
    expect(onlineSnap.sectors.length).toBe(4)
    expect(onlineSnap.concepts.length).toBe(2)

    // 4. Subsequent offline forceRefresh serves stale cached boards instead of wiping them
    mode = 'offline'
    clockMs += 60_000
    const staleSnap = await service.getBreadthAndSectors(null, { forceRefresh: true }, 'en')
    expect(staleSnap.offlineFallback).toBe(true)
    expect(staleSnap.dataQuality.status).toBe('stale')
    expect(staleSnap.sectors.length).toBe(4)
    expect(staleSnap.concepts.length).toBe(2)
    expect(staleSnap.fetchedAt).toBe(onlineSnap.fetchedAt)
  })

  it('computes CN_A & US cached OHLCV aboveMa20Pct, aboveMa60Pct, newHigh60dCount, newLow60dCount while excluding provisional bars and indices', async () => {
    const cacheDb = trackCache(new MarketCacheDb(':memory:'))
    const dates = makeWeekdayDates(65, '2025-01-02')

    // CN_A stock 1: steady uptrend -> above MA20, above MA60, 60d new high!
    // Plus add a crashing provisional bar on day 66 which MUST be ignored!
    const cnUpBars = [
      ...makeBars(dates, dates.map((_, i) => 10 + i * 0.2), { symbol: '600036', market: 'CN_A' }),
      ...makeBars(['2025-04-10'], [5], {
        symbol: '600036',
        market: 'CN_A',
        barStatuses: ['provisional']
      })
    ]
    // CN_A stock 2: steady downtrend -> below MA20, below MA60, 60d new low!
    const cnDownBars = makeBars(
      dates,
      dates.map((_, i) => 50 - i * 0.3),
      { symbol: '600519', market: 'CN_A' }
    )
    // CN_A index (IDX:000300) -> MUST be excluded from stock breadth!
    const cnIndexBars = makeBars(
      dates,
      dates.map((_, i) => 3500 + i * 5),
      { symbol: '000300', market: 'CN_A' }
    )

    cacheDb.upsertBars(cnUpBars)
    cacheDb.upsertBars(cnDownBars)
    cacheDb.upsertBars(cnIndexBars, { market: 'CN_A', symbol: '000300', instrumentType: 'index' })

    // US stock 1: strong uptrend -> above MA20, above MA60, 60d new high
    cacheDb.upsertBars(
      makeBars(dates, dates.map((_, i) => 100 + i * 1.2), { symbol: 'NVDA', market: 'US' })
    )
    // US stock 2: strong uptrend -> above MA20, above MA60, 60d new high
    cacheDb.upsertBars(
      makeBars(dates, dates.map((_, i) => 200 + i * 0.8), { symbol: 'MSFT', market: 'US' })
    )
    // US stock 3: short 25-bar bounce above MA20 (not eligible for MA60)
    const dates25 = makeWeekdayDates(25, '2025-02-03')
    cacheDb.upsertBars(
      makeBars(dates25, dates25.map((_, i) => 80 + i * 0.5), { symbol: 'LLY', market: 'US' })
    )
    // US stock 4: steady downtrend -> below MA20, below MA60, 60d new low
    cacheDb.upsertBars(
      makeBars(dates, dates.map((_, i) => 150 - i * 0.9), { symbol: 'XOM', market: 'US' })
    )
    // US index (^GSPC) -> MUST be excluded!
    cacheDb.upsertBars(
      makeBars(dates, dates.map((_, i) => 5000 - i * 10), { symbol: '^GSPC', market: 'US' }),
      { market: 'US', symbol: '^GSPC', instrumentType: 'index' }
    )

    const sessionClient = makeMockQuoteClient(() => {
      throw new Error('Offline test')
    })
    const service = new MarketBreadthService({ sessionClient, cacheDb })
    const snap = await service.getBreadthAndSectors(null, {}, 'en')

    const cn = snap.breadth.find((b) => b.market === 'CN_A')!
    expect(cn.aboveMa20Pct).toBe(50) // 1 of 2 stocks
    expect(cn.aboveMa60Pct).toBe(50) // 1 of 2 stocks
    expect(cn.newHigh60dCount).toBe(1) // 600036 (provisional crash ignored!)
    expect(cn.newLow60dCount).toBe(1) // 600519
    expect(cn.risingCount).toBe(1)
    expect(cn.fallingCount).toBe(1)
    expect(cn.breadthScore).toBe(50)

    const us = snap.breadth.find((b) => b.market === 'US')!
    expect(us.aboveMa20Pct).toBe(75) // 3 of 4 (NVDA, MSFT, LLY)
    expect(us.aboveMa60Pct).toBe(66.7) // 2 of 3 (NVDA, MSFT; LLY < 60 bars)
    expect(us.newHigh60dCount).toBe(2)
    expect(us.newLow60dCount).toBe(1)
    expect(us.risingCount).toBe(3)
    expect(us.fallingCount).toBe(1)
    expect(us.breadthScore).toBeGreaterThanOrEqual(70)
  })

  it('overlays Personal Sector Exposure (direct symbols, taxonomy match, and ETF look-through overlap) from real SQLite repos', async () => {
    const dir = makeTempDir('hf-v130-breadth-overlay-')
    const engine = trackEngine(new SqliteEngine(path.join(dir, 'ledger.db')))
    initializeFreshDatabase(engine, {
      profile: 'real',
      baseCurrency: 'CNY',
      nowIso: '2026-12-14T10:00:00.000Z'
    })
    const repos = createRepositories(engine, {
      nowProvider: () => new Date('2026-12-14T10:00:00.000Z')
    })

    const defaultGroup = repos.portfolio.listGroups().find((g) => g.scope === 'investment')!
    const brokerAcc = repos.portfolio.upsertAccount({
      name: 'CN Broker',
      institution: 'CICC',
      accountType: 'broker',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: defaultGroup.id
    })

    // 1. Direct Bank Holding: 600036 (招商银行) = ¥25,000 (25% = 2500 bps)
    const bankAsset = repos.portfolio.upsertAsset({
      symbol: '600036',
      market: 'CN_A',
      assetClass: 'equity_cn',
      name: '招商银行',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      accountId: brokerAcc.id,
      includeInInvestment: true
    })
    repos.portfolio.recordTrade({
      eventType: 'OPENING_POSITION',
      eventDate: '2026-01-10',
      assetId: bankAsset.id,
      accountId: brokerAcc.id,
      linkCashAccount: false,
      quantityScaled: toScaledQty(1000),
      unitPriceScaled: toScaledPrice(25),
      grossAmountMinor: toMinorUnits(25_000, 'CNY'),
      currency: 'CNY'
    })

    // 2. Direct Semi Holding tagged via Taxonomy: 688981 (中芯国际) = ¥15,000 (15% = 1500 bps)
    const semiAsset = repos.portfolio.upsertAsset({
      symbol: '688981',
      market: 'CN_A',
      assetClass: 'equity_cn',
      name: '中芯国际',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      accountId: brokerAcc.id,
      includeInInvestment: true
    })
    repos.portfolio.recordTrade({
      eventType: 'OPENING_POSITION',
      eventDate: '2026-01-10',
      assetId: semiAsset.id,
      accountId: brokerAcc.id,
      linkCashAccount: false,
      quantityScaled: toScaledQty(300),
      unitPriceScaled: toScaledPrice(50),
      grossAmountMinor: toMinorUnits(15_000, 'CNY'),
      currency: 'CNY'
    })
    repos.portfolio.setAssetTaxonomyAssignments({
      assetId: semiAsset.id,
      dimensionId: 'dim-sector',
      assignments: [{ nodeId: 'node-sec-tech', weightBps: 10_000 }]
    })

    // 3. Broad ETF Holding: 510300 (沪深300ETF) = ¥60,000 (60% = 6000 bps)
    // With Q3 fund disclosure holding 10% 贵州茅台 (600519) -> indirect 600 bps in 酿酒行业!
    const etfAsset = repos.portfolio.upsertAsset({
      symbol: '510300',
      market: 'CN_ETF',
      assetClass: 'etf',
      name: '沪深300ETF',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      accountId: brokerAcc.id,
      includeInInvestment: true
    })
    repos.portfolio.recordTrade({
      eventType: 'OPENING_POSITION',
      eventDate: '2026-01-10',
      assetId: etfAsset.id,
      accountId: brokerAcc.id,
      linkCashAccount: false,
      quantityScaled: toScaledQty(15_000),
      unitPriceScaled: toScaledPrice(4),
      grossAmountMinor: toMinorUnits(60_000, 'CNY'),
      currency: 'CNY'
    })
    repos.portfolio.importFundDisclosure({
      instrumentId: etfAsset.instrumentId ?? undefined,
      fundSymbol: '510300',
      fundName: '沪深300ETF',
      reportPeriod: '2026Q3',
      disclosedAt: '2026-10-25',
      holdings: [
        {
          rank: 1,
          underlyingSymbol: '600519',
          underlyingName: '贵州茅台',
          market: 'CN_A',
          weightBps: 1000 // 10% of ETF => 600 bps of total ¥100,000 portfolio!
        },
        {
          rank: 2,
          underlyingSymbol: '600036',
          underlyingName: '招商银行',
          market: 'CN_A',
          weightBps: 500 // 5% of ETF => 300 bps indirect + 2500 bps direct = 2800 bps!
        }
      ]
    })

    // Save quotes matching exact prices so total MV = 25k + 15k + 60k = ¥100,000
    repos.portfolio.saveQuotesBatch([
      {
        assetId: bankAsset.id,
        officialPriceScaled: toScaledPrice(25),
        prevCloseScaled: toScaledPrice(25),
        changeBps: 0,
        currency: 'CNY',
        priceUnit: 'share',
        quoteAt: '2026-12-14T07:00:00.000Z',
        fetchedAt: '2026-12-14T07:00:00.000Z',
        navDate: null,
        source: 'test',
        manualOverridePriceScaled: null,
        manualOverrideAt: null
      },
      {
        assetId: semiAsset.id,
        officialPriceScaled: toScaledPrice(50),
        prevCloseScaled: toScaledPrice(50),
        changeBps: 0,
        currency: 'CNY',
        priceUnit: 'share',
        quoteAt: '2026-12-14T07:00:00.000Z',
        fetchedAt: '2026-12-14T07:00:00.000Z',
        navDate: null,
        source: 'test',
        manualOverridePriceScaled: null,
        manualOverrideAt: null
      },
      {
        assetId: etfAsset.id,
        officialPriceScaled: toScaledPrice(4),
        prevCloseScaled: toScaledPrice(4),
        changeBps: 0,
        currency: 'CNY',
        priceUnit: 'share',
        quoteAt: '2026-12-14T07:00:00.000Z',
        fetchedAt: '2026-12-14T07:00:00.000Z',
        navDate: null,
        source: 'test',
        manualOverridePriceScaled: null,
        manualOverrideAt: null
      }
    ])

    const cacheDb = trackCache(new MarketCacheDb(':memory:'))
    const sessionClient = makeMockQuoteClient((url) => {
      if (url.includes('fs=m:90+t:2+f:!50')) return jsonResponse(sampleIndustryPayload)
      return jsonResponse(sampleConceptPayload)
    })

    const service = new MarketBreadthService({
      sessionClient,
      cacheDb,
      nowProvider: () => new Date('2026-12-14T10:00:00.000Z')
    })

    const snap = await service.getBreadthAndSectors(repos, {}, 'zh-CN')

    // 1. 半导体 board: matched directly via 688981 (leadingStockSymbol + taxonomy), 1500 bps
    const semiBoard = snap.sectors.find((s) => s.code === 'BK1036')!
    expect(semiBoard.userDirectSymbols).toEqual(['688981'])
    expect(semiBoard.userExposureBps).toBe(1500)
    expect(semiBoard.userLookThroughOverlap).toBe(false)

    // 2. 银行 board: direct 600036 (2500 bps) + indirect via 510300 (300 bps) = 2800 bps!
    const bankBoard = snap.sectors.find((s) => s.code === 'BK0475')!
    expect(bankBoard.userDirectSymbols).toEqual(['600036'])
    expect(bankBoard.userLookThroughOverlap).toBe(true)
    expect(bankBoard.userExposureBps).toBe(2800)

    // 3. 酿酒行业 board: NO direct holding, purely indirect look-through via 510300 -> 600519 (600 bps)!
    const liquorBoard = snap.sectors.find((s) => s.code === 'BK0477')!
    expect(liquorBoard.userDirectSymbols).toEqual([])
    expect(liquorBoard.userLookThroughOverlap).toBe(true)
    expect(liquorBoard.userExposureBps).toBe(600)

    // 4. 电力行业 board: zero exposure
    const powerBoard = snap.sectors.find((s) => s.code === 'BK0428')!
    expect(powerBoard.userDirectSymbols).toEqual([])
    expect(powerBoard.userLookThroughOverlap).toBe(false)
    expect(powerBoard.userExposureBps).toBe(0)
  })

  it('parses EastMoney object-keyed diff payloads (np=0 style) and caps rankings to top 15 sorted by changePct DESC', async () => {
    const cacheDb = trackCache(new MarketCacheDb(':memory:'))
    const diffMap: Record<string, Record<string, unknown>> = {}
    for (let i = 0; i < 20; i += 1) {
      diffMap[String(i)] = {
        f12: `BK${1000 + i}`,
        f14: `板块${i}`,
        f3: Number((i * 0.35 - 1).toFixed(2)),
        f62: i * 10_000_000,
        f104: 20 + i,
        f105: 10,
        f128: `龙头${i}`,
        f140: `6000${String(i).padStart(2, '0')}`
      }
    }

    const sessionClient = makeMockQuoteClient(() => jsonResponse({ rc: 0, data: { diff: diffMap } }))
    const service = new MarketBreadthService({ sessionClient, cacheDb })
    const snap = await service.getBreadthAndSectors({ forceRefresh: true, locale: 'en' })

    expect(snap.sectors.length).toBe(15)
    expect(snap.concepts.length).toBe(15)
    expect(snap.sectors[0].code).toBe('BK1019')
    expect(snap.sectors[0].changePct).toBeGreaterThan(snap.sectors[14].changePct)
  })
})
