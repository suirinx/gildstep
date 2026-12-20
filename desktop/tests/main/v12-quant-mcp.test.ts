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
  type DecisionWorkbenchServiceReadLike,
  type McpReposAccess
} from '../../src/main/services/mcp/mcpService'
import { QuantService } from '../../src/main/services/quant/quantService'
import { OhlcvService } from '../../src/main/services/quotes/ohlcvService'
import {
  QuoteFetchError,
  QuoteSessionClient,
  type ElectronSessionLike
} from '../../src/main/services/quotes/sessionClient'
import { toMinorUnits, toScaledPrice, toScaledQty } from '../../src/shared/engine/money'
import {
  BUILTIN_QUANT_ETF_UNIVERSE,
  computeEtfDualMomentumRotationPure,
  getLocalizedBuiltinQuantEtfName,
  runCostAwareBacktestPure,
  runMultiFactorScreenerPure
} from '../../src/shared/engine/quantLab'
import type {
  CurrencyCode,
  Market,
  OhlcvAdjustmentMode,
  OhlcvBarRecord,
  PreTradeImpactResult,
  TradingBehaviorReviewResult
} from '../../src/shared/types/domain'

const tempDirs: string[] = []
const openCaches: MarketCacheDb[] = []
const openEngines: SqliteEngine[] = []
const activeMcps: McpService[] = []

function makeTempDir(prefix = 'hf-v12-quant-mcp-'): string {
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

function makeWeekdayDates(count: number, startIso = '2024-01-02'): string[] {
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

function makeBarsFromCloses(
  closes: readonly number[],
  options: {
    symbol: string
    market: Market
    currency?: CurrencyCode
    adjMode?: OhlcvAdjustmentMode
    startIso?: string
    volume?: number
    turnoverMinor?: number | null
  }
): OhlcvBarRecord[] {
  const dates = makeWeekdayDates(closes.length, options.startIso ?? '2025-01-02')
  const currency = options.currency ?? (options.market === 'US' ? 'USD' : 'CNY')
  const adjMode = options.adjMode ?? 'qfq'
  const volume = options.volume ?? 5_000_000

  return closes.map((close, idx) => {
    const prev = idx > 0 ? closes[idx - 1] : close
    const open = prev
    const high = Math.max(open, close) * 1.005
    const low = Math.min(open, close) * 0.995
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
      turnoverMinor:
        options.turnoverMinor !== undefined
          ? options.turnoverMinor
          : Math.round(close * volume * 100),
      currency,
      source: 'test_fixture',
      fetchedAt: '2026-12-10T08:00:00.000Z'
    }
  })
}

function makeResponse(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: new Headers({ 'content-type': 'application/json' })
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

describe('v0.12.0 Zero-LLM Quant Lab: Multi-Factor Screener, ETF Dual-Momentum Rotation & Cost-Aware Backtest', () => {
  it('exposes the 12 curated cross-market built-in ETFs with bilingual names', () => {
    const symbols = BUILTIN_QUANT_ETF_UNIVERSE.map((e) => e.symbol)
    expect(symbols).toEqual([
      '510300',
      '510500',
      '510880',
      '518880',
      '511010',
      '513100',
      '2800',
      'SPY',
      'QQQ',
      'TLT',
      'GLD',
      'SCHD'
    ])
    const csi300 = BUILTIN_QUANT_ETF_UNIVERSE[0]
    expect(getLocalizedBuiltinQuantEtfName(csi300, 'zh-CN')).toContain('沪深300')
    expect(getLocalizedBuiltinQuantEtfName(csi300, 'en')).toContain('CSI 300')
  })

  it('scores all 3 screener strategies deterministically, filters <20 bars, enforces MA5 anti-chase, and emits bilingual evidence', () => {
    // 1. Healthy uptrend pullback: rises smoothly from 100 to 125 then pulls back gently to ~123.5 (near MA5, bullish aligned)
    const pullbackCloses: number[] = []
    for (let i = 0; i < 80; i += 1) {
      if (i < 75) {
        pullbackCloses.push(100 + i * 0.34 + Math.sin(i / 4) * 0.4)
      } else {
        // gentle pullback right onto MA5
        pullbackCloses.push(125.5 - (i - 74) * 0.3)
      }
    }

    // 2. Stretched chase breakout: spikes +18% in final 2 days -> overextendedAboveMa5 = true!
    const chaseCloses: number[] = []
    for (let i = 0; i < 80; i += 1) {
      if (i < 78) {
        chaseCloses.push(100 + i * 0.25 + (i % 2 === 0 ? 1.5 : -1.2))
      } else if (i === 78) {
        chaseCloses.push(132)
      } else {
        chaseCloses.push(145)
      }
    }

    // 3. Low-volatility dividend/bond defense ETF: ultra-smooth gentle rise from 100 to 105
    const lowVolBondCloses: number[] = Array.from({ length: 80 }, (_, i) => 100 + i * 0.06)

    // 4. Insufficient data (<20 bars)
    const shortCloses: number[] = Array.from({ length: 12 }, (_, i) => 10 + i * 0.1)

    const entries = [
      {
        symbol: '510300',
        market: 'CN_ETF' as Market,
        name: 'CSI 300 ETF',
        sourceBucket: 'holding' as const,
        bars: makeBarsFromCloses(pullbackCloses, { symbol: '510300', market: 'CN_ETF' })
      },
      {
        symbol: 'QQQ',
        market: 'US' as Market,
        name: 'Invesco QQQ Trust',
        sourceBucket: 'watchlist' as const,
        bars: makeBarsFromCloses(chaseCloses, { symbol: 'QQQ', market: 'US' })
      },
      {
        symbol: '511010',
        market: 'CN_ETF' as Market,
        name: 'China Treasury Bond ETF',
        sourceBucket: 'builtin_etf' as const,
        assetClass: 'fixed_income' as const,
        isDividendOrBondHint: true,
        bars: makeBarsFromCloses(lowVolBondCloses, { symbol: '511010', market: 'CN_ETF' })
      },
      {
        symbol: 'NEW1',
        market: 'US' as Market,
        name: 'Too Short IPO',
        sourceBucket: 'watchlist' as const,
        bars: makeBarsFromCloses(shortCloses, { symbol: 'NEW1', market: 'US' })
      }
    ]

    // Strategy 1: momentum_anti_chase -> healthy pullback 510300 beats stretched chase QQQ!
    const momRes = runMultiFactorScreenerPure({
      strategyId: 'momentum_anti_chase',
      entries,
      locale: 'en',
      nowIso: '2026-12-10T08:00:00.000Z'
    })
    expect(momRes.universeCount).toBe(4)
    expect(momRes.qualifiedCount).toBe(3)
    expect(momRes.insufficientDataCount).toBe(1)
    expect(momRes.items.map((i) => i.rank)).toEqual([1, 2, 3])
    const pullbackItem = momRes.items.find((i) => i.symbol === '510300')!
    const chaseItem = momRes.items.find((i) => i.symbol === 'QQQ')!
    expect(pullbackItem.score).toBeGreaterThan(chaseItem.score)
    expect(pullbackItem.factorScores.pullbackScore).toBeGreaterThan(chaseItem.factorScores.pullbackScore)
    expect(chaseItem.metrics.biasMa5Pct!).toBeGreaterThan(5)
    expect(chaseItem.whyCaution.some((c) => c.toLowerCase().includes('ma5'))).toBe(true)
    expect(pullbackItem.whySelected.length).toBeGreaterThan(0)

    // Strategy 2: low_vol_dividend -> ultra-low-vol bond ETF 511010 ranks #1
    const lowVolRes = runMultiFactorScreenerPure({
      strategyId: 'low_vol_dividend',
      entries,
      locale: 'zh-CN',
      nowIso: '2026-12-10T08:00:00.000Z'
    })
    expect(lowVolRes.items[0].symbol).toBe('511010')
    expect(lowVolRes.items[0].factorScores.volatilityScore).toBeGreaterThanOrEqual(90)
    expect(lowVolRes.items[0].factorScores.incomeOrYieldScore).toBeGreaterThanOrEqual(85)
    expect(lowVolRes.items[0].whySelected.some((w) => /波动|红利|防守/.test(w))).toBe(true)

    // Strategy 3: quality_value -> respects limit and keeps qualifiedCount intact
    const qvRes = runMultiFactorScreenerPure({
      strategyId: 'quality_value',
      entries,
      limit: 2,
      locale: 'en',
      nowIso: '2026-12-10T08:00:00.000Z'
    })
    expect(qvRes.qualifiedCount).toBe(3)
    expect(qvRes.items).toHaveLength(2)
    expect(qvRes.items[0].rank).toBe(1)
    expect(qvRes.items[1].rank).toBe(2)
    for (const item of qvRes.items) {
      expect(item.score).toBeGreaterThanOrEqual(0)
      expect(item.score).toBeLessThanOrEqual(100)
    }
  })

  it('computes ETF dual-momentum rotation for invested, defensive_cash, and insufficient_data regimes with exact turnover & switch cost', () => {
    // 61 bars so exact 20d & 60d returns are computable
    // ETF A: +10% over 60d, +5% over 20d -> composite = round(500*0.4 + 1000*0.6) = 800 bps
    const closesA = Array.from({ length: 61 }, (_, i) =>
      i < 40 ? 100 + (i / 40) * 4.76190476 : 104.76190476 + ((i - 40) / 20) * 5.23809524
    )
    // ETF B: +20% over 60d, +10% over 20d -> composite = round(1000*0.4 + 2000*0.6) = 1600 bps (Rank #1)
    const closesB = Array.from({ length: 61 }, (_, i) =>
      i < 40 ? 100 + (i / 40) * 9.09090909 : 109.09090909 + ((i - 40) / 20) * 10.90909091
    )
    // ETF C: -15% over 60d, -6% over 20d -> negative momentum (fails abs threshold)
    const closesC = Array.from({ length: 61 }, (_, i) => 100 - (i / 60) * 15)

    // Invested mode: currently holding 100% ETF C (10000 bps), rotating to Top 2 (B: 5000, A: 5000)
    // sum(|target - current|) = |5000-0| + |5000-0| + |0-10000| = 20000 -> turnover = 10000 bps (100%)
    // roundTripCostBps = 30 -> switchCost = 30 bps
    const invested = computeEtfDualMomentumRotationPure({
      config: {
        lookbackShortDays: 20,
        lookbackLongDays: 60,
        topN: 2,
        absMomentumThresholdBps: 0,
        roundTripCostBps: 30
      },
      entries: [
        {
          symbol: '510300',
          market: 'CN_ETF',
          name: 'CSI 300 ETF',
          bars: makeBarsFromCloses(closesA, { symbol: '510300', market: 'CN_ETF' }),
          isHeld: false,
          currentWeightBps: 0
        },
        {
          symbol: 'SPY',
          market: 'US',
          name: 'SPDR S&P 500 ETF',
          bars: makeBarsFromCloses(closesB, { symbol: 'SPY', market: 'US' }),
          isHeld: false,
          currentWeightBps: 0
        },
        {
          symbol: 'TLT',
          market: 'US',
          name: 'Treasury Bond ETF',
          bars: makeBarsFromCloses(closesC, { symbol: 'TLT', market: 'US' }),
          isHeld: true,
          currentWeightBps: 10_000
        }
      ],
      locale: 'en',
      nowIso: '2026-12-10T08:00:00.000Z'
    })

    expect(invested.regimeMode).toBe('invested')
    expect(invested.recommendedSymbols).toEqual(['SPY', '510300'])
    expect(invested.candidates[0].symbol).toBe('SPY')
    expect(invested.candidates[0].rank).toBe(1)
    expect(invested.candidates[0].compositeScoreBps).toBe(1600)
    expect(invested.candidates[0].targetWeightBps).toBe(5000)
    expect(invested.candidates[1].symbol).toBe('510300')
    expect(invested.candidates[1].compositeScoreBps).toBe(800)
    expect(invested.candidates[1].targetWeightBps).toBe(5000)
    expect(invested.candidates[2].symbol).toBe('TLT')
    expect(invested.candidates[2].absMomentumPass).toBe(false)
    expect(invested.candidates[2].targetWeightBps).toBe(0)
    expect(invested.estimatedTurnoverBps).toBe(10_000)
    expect(invested.estimatedSwitchCostBps).toBe(30)
    expect(invested.netExpectedEdgeNote.length).toBeGreaterThan(10)

    // Verify Top 3 equal-weight remainder lands on rank 1 (3334 + 3333 + 3333 = 10000)
    const investedTop3 = computeEtfDualMomentumRotationPure({
      config: { topN: 3, absMomentumThresholdBps: -5000 },
      entries: [
        {
          symbol: 'SPY',
          market: 'US',
          name: 'SPY',
          bars: makeBarsFromCloses(closesB, { symbol: 'SPY', market: 'US' })
        },
        {
          symbol: '510300',
          market: 'CN_ETF',
          name: '510300',
          bars: makeBarsFromCloses(closesA, { symbol: '510300', market: 'CN_ETF' })
        },
        {
          symbol: 'TLT',
          market: 'US',
          name: 'TLT',
          bars: makeBarsFromCloses(closesC, { symbol: 'TLT', market: 'US' })
        }
      ],
      locale: 'zh-CN'
    })
    expect(investedTop3.candidates.map((c) => c.targetWeightBps)).toEqual([3334, 3333, 3333])

    // Defensive cash mode: all candidates falling
    const falling1 = Array.from({ length: 61 }, (_, i) => 100 - i * 0.3)
    const falling2 = Array.from({ length: 61 }, (_, i) => 100 - i * 0.2)
    const defensive = computeEtfDualMomentumRotationPure({
      config: { lookbackShortDays: 20, lookbackLongDays: 60, topN: 2, roundTripCostBps: 40 },
      entries: [
        {
          symbol: '510300',
          market: 'CN_ETF',
          name: '510300',
          bars: makeBarsFromCloses(falling1, { symbol: '510300', market: 'CN_ETF' }),
          isHeld: true,
          currentWeightBps: 10_000
        },
        {
          symbol: 'SPY',
          market: 'US',
          name: 'SPY',
          bars: makeBarsFromCloses(falling2, { symbol: 'SPY', market: 'US' })
        }
      ],
      locale: 'zh-CN'
    })
    expect(defensive.regimeMode).toBe('defensive_cash')
    expect(defensive.recommendedSymbols).toEqual([])
    expect(defensive.candidates.every((c) => c.targetWeightBps === 0)).toBe(true)
    expect(defensive.estimatedTurnoverBps).toBe(5000)
    expect(defensive.estimatedSwitchCostBps).toBe(20)
    expect(defensive.netExpectedEdgeNote).toContain('防守现金')

    // Insufficient data mode (<60 bars)
    const insuff = computeEtfDualMomentumRotationPure({
      config: { lookbackShortDays: 20, lookbackLongDays: 60 },
      entries: [
        {
          symbol: '510300',
          market: 'CN_ETF',
          name: '510300',
          bars: makeBarsFromCloses(Array.from({ length: 25 }, () => 100), {
            symbol: '510300',
            market: 'CN_ETF'
          })
        }
      ],
      locale: 'en'
    })
    expect(insuff.regimeMode).toBe('insufficient_data')
    expect(insuff.recommendedSymbols).toEqual([])
  })

  it('runs all 3 cost-aware backtests, enforces strict cost drag, downsamples >400 points preserving ends, and builds 3x3 stability grids', () => {
    // Build 520-day oscillating trend series to test >400 downsampling AND multiple MA crossovers / rotations
    const len = 520
    const trendCloses = Array.from({ length: len }, (_, i) => {
      const cycle = Math.sin(i / 28) * 18
      return Math.max(20, 100 + i * 0.14 + cycle)
    })
    const altCloses = Array.from({ length: len }, (_, i) => {
      const cycle = Math.cos(i / 26) * 16
      return Math.max(20, 100 + i * 0.1 + cycle)
    })
    const benchCloses = Array.from({ length: len }, (_, i) => 100 + i * 0.08 + Math.sin(i / 35) * 6)

    const barsA = makeBarsFromCloses(trendCloses, {
      symbol: '510300',
      market: 'CN_ETF',
      startIso: '2024-01-02'
    })
    const barsB = makeBarsFromCloses(altCloses, {
      symbol: '518880',
      market: 'CN_ETF',
      startIso: '2024-01-02'
    })
    const benchBars = makeBarsFromCloses(benchCloses, {
      symbol: '000300',
      market: 'CN_A',
      startIso: '2024-01-02'
    })

    const seriesByKey = new Map<string, OhlcvBarRecord[]>([
      ['CN_ETF:510300', barsA],
      ['CN_ETF:518880', barsB]
    ])

    // 1. MA Trend Filter: zero-cost vs high-cost drag + >400 downsampling + 3x3 stability grid
    const maZeroCost = runCostAwareBacktestPure({
      request: {
        strategyId: 'ma_trend_filter',
        symbol: '510300',
        market: 'CN_ETF',
        fastMa: 10,
        slowMa: 30,
        commissionBps: 0,
        slippageBps: 0
      },
      seriesByKey,
      benchmarkBars: benchBars,
      locale: 'en'
    })
    const maHighCost = runCostAwareBacktestPure({
      request: {
        strategyId: 'ma_trend_filter',
        symbol: '510300',
        market: 'CN_ETF',
        fastMa: 10,
        slowMa: 30,
        commissionBps: 30,
        slippageBps: 30
      },
      seriesByKey,
      benchmarkBars: benchBars,
      locale: 'zh-CN'
    })

    expect(maZeroCost.status).toBe('ok')
    expect(maHighCost.status).toBe('ok')
    expect(maZeroCost.tradeCount).toBeGreaterThan(2)
    expect(maZeroCost.totalCostBps).toBe(0)
    expect(maHighCost.totalCostBps).toBeGreaterThan(0)
    expect(maHighCost.totalReturnBps!).toBeLessThan(maZeroCost.totalReturnBps!)
    expect(maZeroCost.tradingDays).toBeGreaterThan(400)
    expect(maZeroCost.equityCurve.length).toBeLessThanOrEqual(400)
    expect(maZeroCost.equityCurve[0].strategyNav).toBe(1)
    expect(maZeroCost.equityCurve[0].date).toBe(maZeroCost.startDate)
    expect(maZeroCost.equityCurve[maZeroCost.equityCurve.length - 1].date).toBe(maZeroCost.endDate)
    expect(maZeroCost.excessReturnBps).toBe(
      maZeroCost.totalReturnBps! - maZeroCost.benchmarkReturnBps!
    )
    expect(maZeroCost.maxDrawdownBps!).toBeLessThanOrEqual(0)
    expect(maZeroCost.parameterStability).toHaveLength(9)
    expect(maZeroCost.disclaimer).toContain('Historical backtest')
    expect(maHighCost.disclaimer).toContain('历史回测')

    // 2. ETF Dual-Momentum Backtest: cost drag + 3x3 stability grid
    const rotLowCost = runCostAwareBacktestPure({
      request: {
        strategyId: 'etf_dual_momentum',
        lookbackDays: 40,
        rebalanceIntervalDays: 20,
        commissionBps: 2,
        slippageBps: 3
      },
      seriesByKey,
      benchmarkBars: benchBars,
      locale: 'en'
    })
    const rotHighCost = runCostAwareBacktestPure({
      request: {
        strategyId: 'etf_dual_momentum',
        lookbackDays: 40,
        rebalanceIntervalDays: 20,
        commissionBps: 40,
        slippageBps: 40
      },
      seriesByKey,
      benchmarkBars: benchBars,
      locale: 'en'
    })

    expect(rotLowCost.status).toBe('ok')
    expect(rotLowCost.tradeCount).toBeGreaterThan(1)
    expect(rotHighCost.totalCostBps).toBeGreaterThan(rotLowCost.totalCostBps)
    expect(rotHighCost.totalReturnBps!).toBeLessThan(rotLowCost.totalReturnBps!)
    expect(rotLowCost.parameterStability).toHaveLength(9)
    expect(rotLowCost.equityCurve[0].strategyNav).toBe(1)
    expect(rotLowCost.equityCurve.length).toBeLessThanOrEqual(400)

    // 3. Periodic DCA Backtest: cost drag + 3x3 stability grid + >400 downsampling
    const dcaLowCost = runCostAwareBacktestPure({
      request: {
        strategyId: 'dca_periodic',
        symbol: '510300',
        market: 'CN_ETF',
        rebalanceIntervalDays: 20,
        commissionBps: 0,
        slippageBps: 0
      },
      seriesByKey,
      benchmarkBars: benchBars,
      locale: 'en'
    })
    const dcaHighCost = runCostAwareBacktestPure({
      request: {
        strategyId: 'dca_periodic',
        symbol: '510300',
        market: 'CN_ETF',
        rebalanceIntervalDays: 20,
        commissionBps: 50,
        slippageBps: 50
      },
      seriesByKey,
      benchmarkBars: benchBars,
      locale: 'en'
    })

    expect(dcaLowCost.status).toBe('ok')
    expect(dcaLowCost.tradeCount).toBe(Math.ceil(len / 20))
    expect(dcaHighCost.totalCostBps).toBe(100)
    expect(dcaHighCost.totalReturnBps!).toBeLessThan(dcaLowCost.totalReturnBps!)
    expect(dcaLowCost.parameterStability).toHaveLength(9)
    expect(dcaLowCost.equityCurve.length).toBe(400)
    expect(dcaLowCost.equityCurve[0].date).toBe(barsA[0].barDate)
    expect(dcaLowCost.equityCurve[399].date).toBe(barsA[len - 1].barDate)

    // 4. Insufficient data returns cleanly without throwing
    const shortRes = runCostAwareBacktestPure({
      request: {
        strategyId: 'ma_trend_filter',
        symbol: '510300',
        market: 'CN_ETF',
        fastMa: 20,
        slowMa: 60
      },
      seriesByKey: new Map([
        ['CN_ETF:510300', makeBarsFromCloses([10, 11, 12], { symbol: '510300', market: 'CN_ETF' })]
      ])
    })
    expect(shortRes.status).toBe('insufficient_data')
    expect(shortRes.equityCurve).toEqual([])
  })
})

describe('v0.12.0 OhlcvService.syncBatchOhlcv & QuantService Integration', () => {
  it('deduplicates canonical symbols, honors maxSymbols cap, syncs valid targets, and aborts fail-closed on offline proxy error', async () => {
    const dir = makeTempDir('hf-v12-batch-')
    const cacheDb = trackCache(new MarketCacheDb(path.join(dir, 'market-cache.db')))
    const fixedNow = new Date('2026-12-10T10:00:00.000Z')

    const fetchedUrls: string[] = []
    const okSession = makeMockSession(async (url) => {
      fetchedUrls.push(url)
      if (url.includes('eastmoney.com') && url.includes('1.510300')) {
        return makeResponse(
          JSON.stringify({
            data: {
              code: '510300',
              market: 1,
              klines: [
                '2026-12-08,4.00,4.05,4.08,3.98,100000,405000',
                '2026-12-09,4.05,4.10,4.12,4.03,110000,451000'
              ]
            }
          })
        )
      }
      if (url.includes('finance.yahoo.com') && url.includes('SPY')) {
        return makeResponse(
          JSON.stringify({
            chart: {
              result: [
                {
                  meta: { symbol: 'SPY', currency: 'USD', instrumentType: 'ETF', gmtoffset: 0 },
                  timestamp: [1796688000, 1796774400],
                  indicators: {
                    quote: [
                      {
                        open: [580, 582],
                        high: [585, 588],
                        low: [579, 581],
                        close: [584, 587],
                        volume: [50000000, 52000000]
                      }
                    ],
                    adjclose: [{ adjclose: [584, 587] }]
                  }
                }
              ]
            }
          })
        )
      }
      if (url.includes('finance.yahoo.com') && url.includes('2800.HK')) {
        return makeResponse(
          JSON.stringify({
            chart: {
              result: [
                {
                  meta: { symbol: '2800.HK', currency: 'HKD', instrumentType: 'ETF', gmtoffset: 0 },
                  timestamp: [1796688000],
                  indicators: {
                    quote: [{ open: [20], high: [20.5], low: [19.8], close: [20.2], volume: [1000000] }],
                    adjclose: [{ adjclose: [20.2] }]
                  }
                }
              ]
            }
          })
        )
      }
      return makeResponse('{}', 404)
    })

    const sessionClient = new QuoteSessionClient({ session: okSession })
    const ohlcvService = new OhlcvService({
      cacheDb,
      sessionClient,
      nowProvider: () => fixedNow
    })

    // Deduplicates SH510300 / 510300.SH / 510300 -> 1 target; 2800 / 02800 -> 1 target; caps at maxSymbols=3
    const batchRes = await ohlcvService.syncBatchOhlcv(
      [
        { symbol: 'SH510300', market: 'CN_ETF', currency: 'CNY' },
        { symbol: '510300.SH', market: 'CN_ETF', currency: 'CNY' },
        { symbol: '510300', market: 'CN_ETF', currency: 'CNY' },
        { symbol: 'SPY', market: 'US', currency: 'USD' },
        { symbol: '2800', market: 'HK', currency: 'HKD' },
        { symbol: '02800', market: 'HK', currency: 'HKD' },
        { symbol: 'QQQ', market: 'US', currency: 'USD' } // dropped by maxSymbols: 3
      ],
      { maxSymbols: 3, rangeDays: 365, adjMode: 'qfq' }
    )

    expect(batchRes.requestedCount).toBe(3)
    expect(batchRes.succeededCount).toBe(3)
    expect(batchRes.failedCount).toBe(0)
    expect(batchRes.skippedCount).toBe(0)
    expect(batchRes.totalBarsUpserted).toBe(5)
    expect(batchRes.offlineAborted).toBe(false)
    expect(batchRes.items.map((i) => i.symbol)).toEqual(['510300', 'SPY', '02800'])
    expect(fetchedUrls).toHaveLength(3)

    // Offline fail-closed abort: first fetch returns PROXY_UNREACHABLE -> remaining 3 targets skipped with ONLY 1 network attempt!
    let offlineCallCount = 0
    const offlineSession = makeMockSession(async () => {
      offlineCallCount += 1
      throw new QuoteFetchError('PROXY_UNREACHABLE', 'Proxy connection refused')
    })
    const offlineClient = new QuoteSessionClient({ session: offlineSession })
    const offlineOhlcv = new OhlcvService({
      cacheDb,
      sessionClient: offlineClient,
      nowProvider: () => fixedNow
    })

    const offlineRes = await offlineOhlcv.syncBatchOhlcv([
      { symbol: '510300', market: 'CN_ETF' },
      { symbol: 'SPY', market: 'US' },
      { symbol: 'QQQ', market: 'US' },
      { symbol: 'GLD', market: 'US' }
    ])

    expect(offlineCallCount).toBe(1)
    expect(offlineRes.offlineAborted).toBe(true)
    expect(offlineRes.requestedCount).toBe(4)
    expect(offlineRes.failedCount).toBe(1)
    expect(offlineRes.skippedCount).toBe(3)
    expect(offlineRes.succeededCount).toBe(0)
    expect(offlineRes.items[0].status).toBe('failed')
    expect(offlineRes.items.slice(1).every((i) => i.status === 'skipped')).toBe(true)

    // Mid-batch consecutive offline abort + unsupported market skipped cleanly
    let midCallCount = 0
    const midOfflineSession = makeMockSession(async (url) => {
      midCallCount += 1
      if (url.includes('1.510300')) {
        return makeResponse(
          JSON.stringify({
            data: {
              code: '510300',
              market: 1,
              klines: ['2026-12-09,4.05,4.10,4.12,4.03,110000,451000']
            }
          })
        )
      }
      throw new QuoteFetchError('NETWORK_ERROR', 'Network dropped mid-batch')
    })
    const midClient = new QuoteSessionClient({ session: midOfflineSession })
    const midOhlcv = new OhlcvService({
      cacheDb,
      sessionClient: midClient,
      nowProvider: () => fixedNow
    })

    const midRes = await midOhlcv.syncBatchOhlcv([
      { symbol: 'CASH_CNY', market: 'CASH_FI' }, // unsupported -> skipped before fetch
      { symbol: '510300', market: 'CN_ETF' }, // probe succeeds
      { symbol: 'SPY', market: 'US' }, // batch 2 fails offline
      { symbol: 'QQQ', market: 'US' }, // batch 2 fails offline -> consecutiveOffline = 2 -> abort
      { symbol: 'GLD', market: 'US' }, // skipped!
      { symbol: 'TLT', market: 'US' } // skipped!
    ])
    expect(midCallCount).toBe(3)
    expect(midRes.offlineAborted).toBe(true)
    expect(midRes.succeededCount).toBe(1)
    expect(midRes.failedCount).toBe(2)
    expect(midRes.skippedCount).toBe(3)
    expect(midRes.items[0].status).toBe('skipped')
    expect(midRes.items[1].status).toBe('ok')
    expect(midRes.items[4].status).toBe('skipped')
    expect(midRes.items[5].status).toBe('skipped')
  })

  it('wires QuantService over real SQLite repos & MarketCacheDb for screener, rotation, backtest, and batch sync', async () => {
    const dir = makeTempDir('hf-v12-qsvc-')
    const paths = resolveStoragePaths(dir)
    ensureStorageDirectories(paths)
    const engine = trackEngine(new SqliteEngine(paths.realDbPath))
    initializeFreshDatabase(engine, { profile: 'real', baseCurrency: 'CNY' })
    const nowDate = new Date('2026-12-10T09:00:00.000Z')
    const repos = createRepositories(engine, { nowProvider: () => nowDate })

    const acc = repos.portfolio.upsertAccount({
      name: 'Quant Broker',
      institution: 'Broker',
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
      name: '沪深300ETF',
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
      eventDate: '2026-08-01',
      accountId: acc.id,
      assetId: asset.id,
      linkCashAccount: false,
      quantityScaled: toScaledQty(1000),
      unitPriceScaled: toScaledPrice(4.0),
      grossAmountMinor: toMinorUnits(4000, 'CNY'),
      currency: 'CNY',
      txFxRateMicros: 1_000_000
    })
    repos.portfolio.addWatchlistItem({
      symbol: 'SPY',
      market: 'US',
      name: 'SPDR S&P 500 ETF',
      currency: 'USD',
      assetClass: 'etf',
      priceUnit: 'share'
    })

    const cacheDb = trackCache(new MarketCacheDb(paths.marketCacheDbPath!))
    const bars510300 = makeBarsFromCloses(
      Array.from({ length: 120 }, (_, i) => 4.0 + i * 0.008),
      { symbol: '510300', market: 'CN_ETF', currency: 'CNY' }
    )
    const barsSpy = makeBarsFromCloses(
      Array.from({ length: 120 }, (_, i) => 500 + i * 0.6),
      { symbol: 'SPY', market: 'US', currency: 'USD' }
    )
    cacheDb.upsertBars([...bars510300, ...barsSpy], { source: 'test' })

    const syncSpy = vi.fn(async (targets) => ({
      requestedCount: targets.length,
      succeededCount: targets.length,
      failedCount: 0,
      skippedCount: 0,
      totalBarsUpserted: targets.length * 10,
      offlineAborted: false,
      items: targets.map((t: { symbol: string; market: Market }) => ({
        symbol: t.symbol,
        market: t.market,
        status: 'ok' as const,
        barsUpserted: 10,
        totalBars: 120,
        errorMessage: null
      })),
      completedAt: nowDate.toISOString()
    }))

    const quantService = new QuantService({
      cacheDb,
      ohlcvService: { syncBatchOhlcv: syncSpy },
      nowProvider: () => nowDate
    })

    const screener = quantService.screenUniverse(repos, { strategyId: 'quality_value' }, 'en')
    expect(screener.qualifiedCount).toBe(2)
    expect(screener.items[0].sourceBucket).toBeDefined()

    const rotation = quantService.computeEtfRotation(repos, { topN: 2 }, 'en')
    expect(rotation.regimeMode).toBe('invested')
    const heldEntry = rotation.candidates.find((c) => c.symbol === '510300')!
    expect(heldEntry.isHeld).toBe(true)
    expect(heldEntry.currentWeightBps).toBe(10_000)

    const bt = quantService.runBacktest(
      repos,
      { strategyId: 'ma_trend_filter', symbol: '510300', market: 'CN_ETF', fastMa: 10, slowMa: 30 },
      'en'
    )
    expect(bt.status).toBe('ok')
    expect(bt.parameterStability).toHaveLength(9)

    // Batch sync gathers holdings + watchlist + built-in benchmarks (or excludes benchmarks when requested)
    await quantService.syncBatchOhlcv(repos, {
      includeHoldings: true,
      includeWatchlist: true,
      includeBuiltinBenchmarks: false
    })
    expect(syncSpy).toHaveBeenCalledTimes(1)
    const calledTargets = syncSpy.mock.calls[0][0] as Array<{ symbol: string; market: Market }>
    expect(calledTargets.map((t) => `${t.market}:${t.symbol}`)).toEqual(['CN_ETF:510300', 'US:SPY'])

    await quantService.syncBatchOhlcv(repos, {
      includeHoldings: true,
      includeWatchlist: true,
      includeBuiltinBenchmarks: true
    })
    const withBenchTargets = syncSpy.mock.calls[1][0] as Array<{
      symbol: string
      market: Market
      isIndex?: boolean
    }>
    expect(withBenchTargets.length).toBeGreaterThan(2)
    expect(withBenchTargets.some((t) => t.symbol === '000300' && t.isIndex === true)).toBe(true)
    expect(withBenchTargets.some((t) => t.market === 'CASH_FI')).toBe(false)
  })
})

describe('v0.12.0 Guarded Read-Only MCP Server (18 Tools, Privacy Canary 8362517 & Lock Revocation)', () => {
  it('registers all 18 read-only tools, enforces privacy canary 8362517 zero-leakage, allowlists behavior tags, enforces lock/mid-flight revocation, and degrades gracefully', async () => {
    expect(MCP_SUPPORTED_TOOLS).toHaveLength(64)
    const v12Tools = [
      'simulate_pretrade_impact',
      'get_quant_signals_snapshot',
      'get_trading_behavior_summary'
    ] as const
    for (const tool of v12Tools) {
      expect(MCP_SUPPORTED_TOOLS).toContain(tool)
    }

    const dir = makeTempDir('hf-v12-mcp-')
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

    const cacheDb = trackCache(new MarketCacheDb(paths.marketCacheDbPath!))
    cacheDb.upsertBars(
      makeBarsFromCloses(
        Array.from({ length: 80 }, (_, i) => 83.62517 + i * 0.1),
        { symbol: '510300', market: 'CN_ETF', currency: 'CNY' }
      ),
      { source: 'test' }
    )
    const quantService = new QuantService({
      cacheDb,
      ohlcvService: {
        syncBatchOhlcv: vi.fn()
      },
      nowProvider: () => nowDate
    })

    const mockDecisionService: DecisionWorkbenchServiceReadLike = {
      simulatePreTradeImpact: (): PreTradeImpactResult => ({
        symbol: '510300',
        market: 'CN_ETF',
        assetName: 'CSI300 ETF Canary 8362517',
        currency: 'CNY',
        baseCurrency: 'CNY',
        action: 'buy',
        plannedAmountMinor: 8362517,
        plannedAmountBaseMinor: 8362517,
        estimatedUnitPriceScaled: 8362517,
        estimatedQuantityScaled: 8362517,
        estimatedFeeBaseMinor: 83625,
        cashImpact: {
          availableCashBeforeBaseMinor: 8362517,
          availableCashAfterBaseMinor: 100000,
          realInvestableBeforeBaseMinor: 8362517,
          realInvestableAfterBaseMinor: 0,
          reserve30dBaseMinor: 8362517,
          breachesReserveRedline: true,
          shortfallDeltaBaseMinor: 8362517
        },
        concentrationImpact: {
          symbolWeightBeforeBps: 2500,
          symbolWeightAfterBps: 4200,
          assetClass: 'etf',
          assetClassWeightBeforeBps: 5000,
          assetClassWeightAfterBps: 6500,
          marketWeightBeforeBps: 6000,
          marketWeightAfterBps: 7200,
          currencyWeightBeforeBps: 7000,
          currencyWeightAfterBps: 8000,
          maxDriftBeforeBps: 400,
          maxDriftAfterBps: 1100
        },
        riskFlagChanges: [
          {
            id: 'single_concentration',
            statusBefore: 'warning',
            statusAfter: 'alert',
            metricBefore: 'CSI300 ETF Canary 8362517 25.0%',
            metricAfter: 'CSI300 ETF Canary 8362517 42.0%',
            escalated: true
          }
        ],
        overlapHits: [
          {
            underlyingSymbol: '600519',
            underlyingName: 'Kweichow Moutai Secret 8362517',
            existingWeightBps: 600,
            projectedWeightBps: 950,
            deltaBps: 350,
            sharedByFunds: ['CSI300 ETF Canary 8362517']
          }
        ],
        stressDeltas: [
          {
            scenarioId: 'cn_hk_selloff',
            scenarioName: 'CN/HK Equity Selloff',
            lossBeforeMinor: -8362517,
            lossAfterMinor: -16725034,
            lossDeltaMinor: -8362517,
            drawdownBeforeBps: -1200,
            drawdownAfterBps: -1850
          }
        ],
        technicalGuardrail: {
          available: true,
          biasMa5Pct: 6.8,
          overextendedAboveMa5: true,
          buyZoneSignal: 'overextended_chase_risk',
          maAlignment: 'bullish_aligned',
          recommendedTranches: [
            {
              index: 1,
              label: 'Tranche 1 (50%)',
              amountMinor: 4181259,
              quantityScaled: 50000000,
              suggestedPriceScaled: 8362517,
              rationale: 'Enter 50% near MA5 at ¥83,625.17'
            },
            {
              index: 2,
              label: 'Tranche 2 (50%)',
              amountMinor: 4181258,
              quantityScaled: 50000000,
              suggestedPriceScaled: 8100000,
              rationale: 'Wait for pullback below MA5'
            }
          ]
        },
        overallVerdict: 'blocked_recommended',
        warnings: [
          'Purchase of CSI300 ETF Canary 8362517 (¥83,625.17) breaches 30d reserve redline'
        ],
        computedAt: nowDate.toISOString()
      }),
      getTradingBehaviorReview: (): TradingBehaviorReviewResult => ({
        asOfDate: '2026-12-10',
        scope: 'investment',
        baseCurrency: 'CNY',
        buyOutcomes: {
          '5d': {
            horizon: '5d',
            sampleCount: 10,
            evaluatedCount: 8,
            avgReturnBps: 180,
            winRateBps: 6250,
            chaseEntryCount: 2,
            chaseAvgReturnBps: -220
          },
          '20d': {
            horizon: '20d',
            sampleCount: 10,
            evaluatedCount: 7,
            avgReturnBps: 450,
            winRateBps: 7143,
            chaseEntryCount: 2,
            chaseAvgReturnBps: -310
          },
          '60d': {
            horizon: '60d',
            sampleCount: 10,
            evaluatedCount: 5,
            avgReturnBps: 900,
            winRateBps: 8000,
            chaseEntryCount: 1,
            chaseAvgReturnBps: -150
          }
        },
        sellRegretOutcomes: {
          '5d': {
            horizon: '5d',
            sampleCount: 4,
            evaluatedCount: 4,
            avgReturnBps: 120,
            winRateBps: 5000,
            chaseEntryCount: 0,
            chaseAvgReturnBps: null
          },
          '20d': {
            horizon: '20d',
            sampleCount: 4,
            evaluatedCount: 4,
            avgReturnBps: 650,
            winRateBps: 7500,
            chaseEntryCount: 0,
            chaseAvgReturnBps: null
          },
          '60d': {
            horizon: '60d',
            sampleCount: 4,
            evaluatedCount: 3,
            avgReturnBps: 1100,
            winRateBps: 6667,
            chaseEntryCount: 0,
            chaseAvgReturnBps: null
          }
        },
        tagMatrix: [
          {
            emotionTag: '冷静',
            strategyTag: '核心底仓',
            tradeCount: 5,
            buyCount: 4,
            sellCount: 1,
            evaluated20dCount: 4,
            avg20dReturnBps: 600,
            winRate20dBps: 7500
          },
          {
            emotionTag: 'CUSTOM_EMOTION_8362517',
            strategyTag: 'SECRET_STRAT_8362517',
            tradeCount: 3,
            buyCount: 3,
            sellCount: 0,
            evaluated20dCount: 2,
            avg20dReturnBps: -400,
            winRate20dBps: 5000
          },
          {
            emotionTag: 'ANOTHER_PRIVATE_TAG',
            strategyTag: 'ANOTHER_PRIVATE_STRAT',
            tradeCount: 2,
            buyCount: 1,
            sellCount: 1,
            evaluated20dCount: 2,
            avg20dReturnBps: -200,
            winRate20dBps: 0
          }
        ],
        frictionAudit: {
          totalTrades: 14,
          buyCount: 10,
          sellCount: 4,
          journalCoveragePct: 78.5,
          totalFeeAndTaxBaseMinor: 8362517,
          feeDragBps: 18,
          chaseBuyRatioPct: 20,
          soldEarlyRatioPct: 50,
          avgHoldingDaysEstimate: 42
        },
        topInsights: [
          'Trades tagged CUSTOM_EMOTION_8362517 incurred fees of ¥83,625.17 in Secret Account 8362517.'
        ],
        computedAt: nowDate.toISOString()
      })
    }

    const lockStore = new DeviceLockStore(resolveLockConfigPath(paths.securityDir))
    await lockStore.setupPin('246810')
    const guard = new SecurityGuard({
      lockStore,
      getTrustedMainFrame: () => ({ url: 'file:///app/index.html' }),
      isPackaged: true
    })

    let slowHook: (() => Promise<void>) | null = null
    let wireV12Services = true
    const mcp = new McpService({
      securityDir: paths.securityDir,
      appVersion: '0.12.0',
      guard,
      withAuthorizedRepos: async (fn) => {
        if (slowHook) await slowHook()
        const access: McpReposAccess = {
          portfolio: repos.portfolio,
          obligations: repos.obligations,
          settingsAlerts: repos.settingsAlerts,
          ...(wireV12Services
            ? {
                decisionWorkbenchService: mockDecisionService,
                quantService
              }
            : {})
        }
        return fn(access)
      }
    })
    activeMcps.push(mcp)

    await mcp.updateSettings({ enabled: true, accessMode: 'privacy_ratio_only' })

    const v12ArgsMap: Record<(typeof v12Tools)[number], Record<string, unknown>> = {
      simulate_pretrade_impact: {
        symbol: '510300',
        market: 'CN_ETF',
        action: 'buy',
        plannedAmountMinor: 8362517,
        tranches: 2
      },
      get_quant_signals_snapshot: {
        strategyId: 'momentum_anti_chase',
        limit: 10,
        topN: 2
      },
      get_trading_behavior_summary: {
        scope: 'investment'
      }
    }

    // 1. Locked refusal on all 3 new tools
    expect(guard.isLocked()).toBe(true)
    for (const tool of v12Tools) {
      expect(
        await mcp.handleReadOnlyToolCall(tool, v12ArgsMap[tool], { callerAuthOk: true })
      ).toMatchObject({ ok: false, error: 'LOCKED_OR_REVOKED' })
    }

    // 2. Unlock and verify privacy_ratio_only leaks ZERO canary '8362517' / '8362.517' / '83,625.17' / '*Minor' / '*Scaled' across ALL 18 tools!
    expect((await guard.unlock('246810')).ok).toBe(true)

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
      get_chip_distribution: { symbol: '510300', market: 'CN_ETF' },
      get_short_term_sentiment: {},
      get_fundamentals_snapshot: { symbol: '510300', market: 'CN_ETF' },
      get_symbol_catalysts: { symbol: '510300', market: 'CN_ETF' },
      get_annual_attribution: { period: 'trailing_12m' },
      get_cross_asset_context: { market: 'CN_A' },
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
      ...v12ArgsMap
    }

    for (const tool of MCP_READ_ONLY_TOOLS) {
      const res = await mcp.handleReadOnlyToolCall(tool, allToolArgs[tool], { callerAuthOk: true })
      expect(res.ok).toBe(true)
      const json = JSON.stringify(res)
      expect(json).not.toContain('8362517')
      expect(json).not.toContain('8362.517')
      expect(json).not.toContain('83,625.17')
      expect(json).not.toContain('83.62517')
      expect(json).not.toContain('CSI300 ETF Canary')
      expect(json).not.toContain('Secret Account')
      expect(json).not.toContain('CUSTOM_EMOTION_')
      expect(json).not.toContain('SECRET_STRAT_')
      expect(json).not.toMatch(/Minor"|Scaled"|Micros"/)
    }

    // Deep structural assertions on the 3 new tools in privacy_ratio_only
    const preTradePriv = await mcp.handleReadOnlyToolCall(
      'simulate_pretrade_impact',
      v12ArgsMap.simulate_pretrade_impact,
      { callerAuthOk: true }
    )
    expect(preTradePriv.ok).toBe(true)
    if (preTradePriv.ok) {
      expect(preTradePriv.data.breachesReserveRedline).toBe(true)
      expect(preTradePriv.data.overallVerdict).toBe('blocked_recommended')
      const ci = preTradePriv.data.concentrationImpact as Record<string, unknown>
      expect(ci.symbolWeightBeforeBps).toBe(2500)
      expect(ci.symbolWeightAfterBps).toBe(4200)
      expect(ci.symbolWeightDeltaBps).toBe(1700)
      const stress = preTradePriv.data.stressDeltas as Array<Record<string, unknown>>
      expect(stress[0].drawdownBeforeBps).toBe(-1200)
      expect(stress[0].drawdownAfterBps).toBe(-1850)
      expect(stress[0].lossBeforeMinor).toBeUndefined()
      const tg = preTradePriv.data.technicalGuardrail as {
        overextendedAboveMa5: boolean
        recommendedTranches: Array<Record<string, unknown>>
      }
      expect(tg.overextendedAboveMa5).toBe(true)
      expect(tg.recommendedTranches).toHaveLength(2)
      expect(tg.recommendedTranches[0].amountMinor).toBeUndefined()
      expect(tg.recommendedTranches[0].suggestedPriceScaled).toBeUndefined()
      expect(tg.recommendedTranches[0].weightBps).toBe(5000)
    }

    const quantPriv = await mcp.handleReadOnlyToolCall(
      'get_quant_signals_snapshot',
      v12ArgsMap.get_quant_signals_snapshot,
      { callerAuthOk: true }
    )
    expect(quantPriv.ok).toBe(true)
    if (quantPriv.ok) {
      const scr = quantPriv.data.screener as {
        qualifiedCount: number
        items: Array<Record<string, unknown>>
      }
      expect(scr.qualifiedCount).toBe(1)
      expect(scr.items[0].symbol).toBe('510300')
      expect(scr.items[0].name).toBeUndefined()
      const rot = quantPriv.data.etfRotation as { regimeMode: string }
      expect(rot.regimeMode).toBe('invested')
    }

    const behPriv = await mcp.handleReadOnlyToolCall(
      'get_trading_behavior_summary',
      v12ArgsMap.get_trading_behavior_summary,
      { callerAuthOk: true }
    )
    expect(behPriv.ok).toBe(true)
    if (behPriv.ok) {
      const fa = behPriv.data.frictionAudit as Record<string, unknown>
      expect(fa.totalFeeAndTaxBaseMinor).toBeUndefined()
      expect(fa.feeDragBps).toBe(18)
      const matrix = behPriv.data.tagMatrix as Array<{
        emotionTag: string
        strategyTag: string
        tradeCount: number
        avg20dReturnBps: number | null
      }>
      expect(matrix).toHaveLength(2)
      const allowedCell = matrix.find((c) => c.emotionTag === '冷静' && c.strategyTag === '核心底仓')
      const collapsedOther = matrix.find((c) => c.emotionTag === 'other' && c.strategyTag === 'other')
      expect(allowedCell?.tradeCount).toBe(5)
      // 2 unallowlisted rows (3 trades + 2 trades) merged into single ('other', 'other') row
      expect(collapsedOther?.tradeCount).toBe(5)
      expect(collapsedOther?.avg20dReturnBps).toBe(-300)
    }

    // 3. Full amounts mode exposes raw monetary fields cleanly
    await mcp.updateSettings({ accessMode: 'full_amounts' })
    const behFull = await mcp.handleReadOnlyToolCall(
      'get_trading_behavior_summary',
      v12ArgsMap.get_trading_behavior_summary,
      { callerAuthOk: true }
    )
    expect(behFull.ok).toBe(true)
    if (behFull.ok) {
      const review = behFull.data.review as TradingBehaviorReviewResult
      expect(review.frictionAudit.totalFeeAndTaxBaseMinor).toBe(8362517)
    }

    // 4. Mid-flight revocation suppresses response
    slowHook = async () => {
      mcp.revokeAllInFlight('midflight_v12')
    }
    const revoked = await mcp.handleReadOnlyToolCall(
      'get_quant_signals_snapshot',
      v12ArgsMap.get_quant_signals_snapshot,
      { callerAuthOk: true }
    )
    slowHook = null
    expect(revoked).toMatchObject({ ok: false, error: 'LOCKED_OR_REVOKED' })

    // 5. Graceful degradation when v12 services are not wired
    wireV12Services = false
    for (const tool of v12Tools) {
      const degraded = await mcp.handleReadOnlyToolCall(tool, v12ArgsMap[tool], {
        callerAuthOk: true
      })
      expect(degraded.ok).toBe(true)
      if (degraded.ok) {
        expect(degraded.data.available).toBe(false)
      }
    }

    // 6. HTTP JSON-RPC tools/list exposes all 18 read-only tools & enforces Host/Origin/Bearer auth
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

    // Cross-origin rejected (403)
    const badOrigin = await sendRpc(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }), {
      Host: `127.0.0.1:${port}`,
      Origin: 'https://evil.example',
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json'
    })
    expect(badOrigin.status).toBe(403)

    // Bad Bearer token rejected (401)
    const badAuth = await sendRpc(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }), {
      Host: `127.0.0.1:${port}`,
      Authorization: 'Bearer wrong-token',
      'Content-Type': 'application/json'
    })
    expect(badAuth.status).toBe(401)

    // Authorized tools/list returns all 18 tools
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
    for (const def of parsedList.result?.tools ?? []) {
      expect(def.inputSchema?.type).toBe('object')
    }

    // Re-wire v12 services and verify HTTP JSON-RPC tools/call works with zero canary leakage
    wireV12Services = true
    const okCall = await sendRpc(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'simulate_pretrade_impact',
          arguments: { symbol: '510300', market: 'CN_ETF', action: 'buy', plannedAmountMinor: 8362517 }
        }
      }),
      {
        Host: `127.0.0.1:${port}`,
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json'
      }
    )
    expect(okCall.status).toBe(200)
    expect(okCall.text).not.toContain('8362517')
    expect(okCall.text).not.toContain('83,625.17')
    const parsedCall = JSON.parse(okCall.text) as {
      result?: { structuredContent?: { overallVerdict?: string; breachesReserveRedline?: boolean } }
    }
    expect(parsedCall.result?.structuredContent?.overallVerdict).toBe('blocked_recommended')
    expect(parsedCall.result?.structuredContent?.breachesReserveRedline).toBe(true)
  })
})
