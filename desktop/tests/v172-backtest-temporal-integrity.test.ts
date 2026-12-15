import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { build as viteBuild } from 'vite'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { MarketCacheDb } from '../src/main/db/marketCacheDb'
import {
  CUSTOM_BACKTEST_WORKER_MIN_BARS,
  runCostAwareBacktestWithWorker,
  runCustomStrategyBacktestWithWorker,
  type CustomBacktestWorkerExecutionMode
} from '../src/main/services/quant/quantBacktestWorker'
import { QuantService, type QuantReposReadAccess } from '../src/main/services/quant/quantService'
import { toScaledPrice } from '../src/shared/engine/money'
import {
  computeWalkForwardSplitPure,
  runCostAwareBacktestPure,
  runCustomStrategyBacktestPure,
  type CustomStrategyBacktestInput,
  type CustomStrategyBacktestResult,
  type PointInTimeFundamentalRecord
} from '../src/shared/engine/quantLab'
import {
  customStrategyDefinitionSchema,
  evaluateCustomStrategyBarSignals,
  resolveBacktestableDeclarativeStrategy,
  type CustomStrategyDefinition
} from '../src/shared/engine/strategyRegistry'
import type {
  CurrencyCode,
  FundamentalsSnapshotRecord,
  Market,
  OhlcvBarRecord
} from '../src/shared/types/domain'

const EMOJI_RE = /\p{Extended_Pictographic}/u
const HAN_RE = /[\u4E00-\u9FFF]/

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

function makeBarsFromCloses(
  closes: readonly number[],
  opts: {
    symbol?: string
    market?: Market
    startIso?: string
    flatOhlc?: boolean
    volume?: number | null
  } = {}
): OhlcvBarRecord[] {
  const symbol = opts.symbol ?? '600900'
  const market: Market = opts.market ?? 'CN_A'
  const currency: CurrencyCode = market === 'US' ? 'USD' : market === 'HK' ? 'HKD' : 'CNY'
  const dates = makeWeekdayDates(closes.length, opts.startIso ?? '2025-01-02')
  return dates.map((barDate, i) => {
    const close = closes[i]
    const open = opts.flatOhlc ? close : i === 0 ? close : closes[i - 1]
    const high = opts.flatOhlc ? close : Math.max(open, close) * 1.005
    const low = opts.flatOhlc ? close : Math.min(open, close) * 0.995
    const vol = opts.volume === undefined ? 1_200_000 : opts.volume
    return {
      market,
      symbol,
      adjMode: 'qfq',
      barDate,
      openScaled: toScaledPrice(open),
      highScaled: toScaledPrice(high),
      lowScaled: toScaledPrice(low),
      closeScaled: toScaledPrice(close),
      adjCloseScaled: toScaledPrice(close),
      volume: vol,
      turnoverMinor: vol !== null ? Math.round(close * vol * 100) : null,
      barStatus: 'confirmed',
      currency,
      source: 'test_fixture',
      fetchedAt: '2026-12-14T08:00:00.000Z'
    }
  })
}

function makeAlwaysInStrategy(strategyId = 'custom_always_in_v172'): CustomStrategyDefinition {
  return customStrategyDefinitionSchema.parse({
    strategyId,
    nameEn: 'Always In Boundary Probe',
    nameZh: '全天候边界探针策略',
    category: 'trend',
    minBars: 1,
    requiresFundamentals: false,
    enabled: true,
    descriptionEn: 'Enters immediately on any positive price and stays invested for boundary checks.',
    descriptionZh: '在任意正价格下立即入场并持续持有，用于验证边界切分准确性。',
    invalidationEn: 'Never exits under positive price series.',
    invalidationZh: '正价格序列下不主动离场。',
    ruleCombinator: 'all',
    rules: [{ metric: 'close', operator: 'gt', value: 0, weight: 100 }],
    exitRuleCombinator: 'all',
    exitRules: [{ metric: 'close', operator: 'lt', value: 0, weight: 100 }],
    version: 1,
    tags: ['test', 'boundary']
  })
}

function makeLowThenHighVolCloses(): number[] {
  const closes: number[] = []
  for (let i = 0; i < 45; i += 1) {
    closes.push(100 + i * 0.1 + (i % 2 === 0 ? 0.15 : -0.15))
  }
  for (let i = 45; i < 85; i += 1) {
    closes.push(105 * (i % 2 === 0 ? 1.045 : 0.955))
  }
  return closes
}

function makeFutureFundamentalsSnapshot(dividendYieldPct: number): FundamentalsSnapshotRecord {
  return {
    symbol: '600900',
    market: 'CN_A',
    name: 'Yangtze Power',
    currency: 'CNY',
    peTtm: 15.2,
    pbRatio: 2.8,
    dividendYieldPct,
    roePct: 16.5,
    totalMarketCap: 600_000_000_000,
    floatMarketCap: 600_000_000_000,
    valuationBand: 'fair',
    source: 'test_snapshot',
    offlineFallback: false,
    fetchedAt: '2026-12-14T08:00:00.000Z'
  }
}

function stripWorkerMeta(
  res: CustomStrategyBacktestResult
): Omit<CustomStrategyBacktestResult, 'computeExecutionMode' | 'workerExecution'> {
  const { computeExecutionMode: _c, workerExecution: _w, ...rest } = res
  return rest
}

const tempDirs: string[] = []
const openCaches: MarketCacheDb[] = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (openCaches.length > 0) {
    try {
      openCaches.pop()!.close()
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

describe('Gildstep v1.7.2 P0-03 — Point-in-Time Fundamental & Portfolio-State Temporal Integrity', () => {
  it('guarantees 100% trade and equity invariance on 2025-01-02..2025-04-30 when 2026-12-14 fundamentals mutate (4.2% -> 0.2%)', () => {
    const bars = makeBarsFromCloses(makeLowThenHighVolCloses(), {
      symbol: '600900',
      market: 'CN_A',
      startIso: '2025-01-02'
    })
    expect(bars[0].barDate).toBe('2025-01-02')
    expect(bars[bars.length - 1].barDate).toBe('2025-04-30')

    const lowVolDiv = resolveBacktestableDeclarativeStrategy('low_vol_dividend')!

    const pitBase: PointInTimeFundamentalRecord[] = [
      {
        availableAt: '2025-01-02',
        periodEnd: '2024-12-31',
        peTtm: 15.2,
        pb: 2.8,
        roePct: 16.5,
        dividendYieldPct: 4.2
      },
      {
        availableAt: '2026-12-14',
        periodEnd: '2026-09-30',
        peTtm: 15.2,
        pb: 2.8,
        roePct: 16.5,
        dividendYieldPct: 4.2
      }
    ]

    const pitMutatedFuture: PointInTimeFundamentalRecord[] = [
      {
        availableAt: '2025-01-02',
        periodEnd: '2024-12-31',
        peTtm: 15.2,
        pb: 2.8,
        roePct: 16.5,
        dividendYieldPct: 4.2
      },
      {
        availableAt: '2026-12-14',
        periodEnd: '2026-09-30',
        peTtm: 99.0,
        pb: 12.0,
        roePct: 1.0,
        dividendYieldPct: 0.2
      }
    ]

    const baseRes = runCustomStrategyBacktestPure({
      strategy: lowVolDiv,
      symbol: '600900',
      market: 'CN_A',
      bars,
      fundamentals: makeFutureFundamentalsSnapshot(4.2),
      pointInTimeFundamentals: pitBase,
      locale: 'en',
      nowIso: '2026-12-14T10:00:00.000Z'
    })

    const mutatedRes = runCustomStrategyBacktestPure({
      strategy: lowVolDiv,
      symbol: '600900',
      market: 'CN_A',
      bars,
      fundamentals: makeFutureFundamentalsSnapshot(0.2),
      pointInTimeFundamentals: pitMutatedFuture,
      locale: 'en',
      nowIso: '2026-12-14T10:00:00.000Z'
    })

    expect(baseRes.insufficientData).toBe(false)
    expect(baseRes.blockedReason).toBeNull()
    expect(baseRes.simulationMode).toBe('historical_strict')
    expect(baseRes.isStaticScenarioSimulation).toBe(false)
    expect(baseRes.trades.length).toBeGreaterThanOrEqual(1)
    expect(baseRes.trades.some((t) => t.exitReason === 'strategy_exit')).toBe(true)

    // Exact invariance: future fundamental mutation MUST NOT alter a single trade, NAV, or metric in 2025
    expect(mutatedRes).toEqual(baseRes)
  })

  it('applies historical pointInTimeFundamentals causally on bar.barDate >= availableAt and supports pb alias', () => {
    const closes = Array.from({ length: 65 }, (_, i) => 100 + i * 0.1)
    const bars = makeBarsFromCloses(closes, {
      symbol: '600900',
      market: 'CN_A',
      startIso: '2025-01-02',
      flatOhlc: true
    })

    const cutoverIdx = 35
    const cutoverDate = bars[cutoverIdx].barDate
    const growthQuality = resolveBacktestableDeclarativeStrategy('growth_quality')!

    const sig = evaluateCustomStrategyBarSignals(growthQuality, bars, {
      pointInTimeFundamentals: [
        // Record becomes available on bar 20 (strong quality value: ROE 18%, PE 15, PB 2.5 -> entry!)
        {
          availableAt: bars[20].barDate,
          periodEnd: '2024-12-31',
          peTtm: 15,
          pb: 2.5,
          roePct: 18
        },
        // Record becomes available on bar 35 (deteriorates: ROE 6%, PE 55 -> exit!)
        {
          availableAt: cutoverDate,
          periodEnd: '2025-03-31',
          peTtm: 55,
          pb: 9.5,
          roePct: 6
        }
      ]
    })

    expect(sig.simulationMode).toBe('historical_strict')
    expect(sig.missingPointInTimeMetrics).toEqual([])
    expect(sig.pointInTimeFundamentalsUsed).toBe(true)
    // Before availableAt (bars 0..19): strictly unavailable -> no entry or exit signal
    for (let t = 0; t < 20; t += 1) {
      expect(sig.entrySignals[t]).toBe(false)
      expect(sig.exitSignals[t]).toBe(false)
    }
    // Between bar 20 and cutoverIdx - 1: entry active, exit false
    expect(sig.entrySignals[20]).toBe(true)
    expect(sig.exitSignals[cutoverIdx - 1]).toBe(false)
    // Strictly starting on cutoverIdx: deteriorated fundamentals trigger exit, NOT earlier!
    expect(sig.entrySignals[cutoverIdx]).toBe(false)
    expect(sig.exitSignals[cutoverIdx]).toBe(true)
  })

  it('blocks formal historical backtest when point-in-time history is missing or future-only, and allows explicit static_fundamental_scenario with disclaimer', () => {
    const bars = makeBarsFromCloses(makeLowThenHighVolCloses(), {
      symbol: '600900',
      market: 'CN_A',
      startIso: '2025-01-02'
    })
    const lowVolDiv = resolveBacktestableDeclarativeStrategy('low_vol_dividend')!
    const portfolioRebalance = resolveBacktestableDeclarativeStrategy('portfolio_rebalance')!
    const futureSnapshot = makeFutureFundamentalsSnapshot(4.2)

    // 1. Default historical_strict with only future current snapshot -> cleanly refused (EN & ZH)
    const blockedEn = runCustomStrategyBacktestPure({
      strategy: lowVolDiv,
      symbol: '600900',
      market: 'CN_A',
      bars,
      fundamentals: futureSnapshot,
      locale: 'en'
    })
    expect(blockedEn.insufficientData).toBe(true)
    expect(blockedEn.blockedReason).toBe('missing_point_in_time_fundamentals')
    expect(blockedEn.simulationMode).toBe('historical_strict')
    expect(blockedEn.isStaticScenarioSimulation).toBe(false)
    expect(blockedEn.trades).toEqual([])
    expect(blockedEn.equityCurve).toEqual([])
    expect(blockedEn.warnings.some((w) => /point-in-time/i.test(w) && /dividend_yield_pct/i.test(w))).toBe(true)
    expect(HAN_RE.test(blockedEn.warnings.join(' '))).toBe(false)
    expect(EMOJI_RE.test(blockedEn.warnings.join(' '))).toBe(false)

    const blockedZh = runCustomStrategyBacktestPure({
      strategy: lowVolDiv,
      symbol: '600900',
      market: 'CN_A',
      bars,
      pointInTimeFundamentals: [{ availableAt: '2026-12-14', dividendYieldPct: 4.2 }],
      locale: 'zh-CN'
    })
    expect(blockedZh.insufficientData).toBe(true)
    expect(blockedZh.blockedReason).toBe('missing_point_in_time_fundamentals')
    expect(blockedZh.trades).toEqual([])
    expect(blockedZh.warnings.some((w) => w.includes('时点历史基本面') && w.includes('dividend_yield_pct'))).toBe(true)
    expect(EMOJI_RE.test(blockedZh.warnings.join(' '))).toBe(false)

    // 2. Portfolio-state strategy (weight_drift_bps) with live weights under default historical_strict -> refused!
    const blockedPortfolio = runCustomStrategyBacktestPure({
      strategy: portfolioRebalance,
      symbol: '600900',
      market: 'CN_A',
      bars,
      currentWeightBps: 500,
      targetWeightBps: 1000,
      locale: 'en'
    })
    expect(blockedPortfolio.insufficientData).toBe(true)
    expect(blockedPortfolio.blockedReason).toBe('missing_point_in_time_fundamentals')
    expect(blockedPortfolio.trades).toEqual([])

    // 3. Explicit opt-in simulationMode: 'static_fundamental_scenario' executes with isStaticScenarioSimulation: true & prominent warning
    const staticEn = runCustomStrategyBacktestPure({
      strategy: lowVolDiv,
      symbol: '600900',
      market: 'CN_A',
      bars,
      fundamentals: futureSnapshot,
      simulationMode: 'static_fundamental_scenario',
      locale: 'en'
    })
    expect(staticEn.insufficientData).toBe(false)
    expect(staticEn.blockedReason).toBeNull()
    expect(staticEn.simulationMode).toBe('static_fundamental_scenario')
    expect(staticEn.isStaticScenarioSimulation).toBe(true)
    expect(staticEn.trades.length).toBeGreaterThanOrEqual(1)
    expect(staticEn.warnings.some((w) => /static fundamental scenario/i.test(w))).toBe(true)
    expect(staticEn.disclaimer).toMatch(/STATIC SCENARIO SIMULATION DISCLAIMER/i)
    expect(HAN_RE.test([staticEn.disclaimer, ...staticEn.warnings].join(' '))).toBe(false)
    expect(EMOJI_RE.test([staticEn.disclaimer, ...staticEn.warnings].join(' '))).toBe(false)

    const staticZh = runCustomStrategyBacktestPure({
      strategy: lowVolDiv,
      symbol: '600900',
      market: 'CN_A',
      bars,
      fundamentals: futureSnapshot,
      simulationMode: 'static_fundamental_scenario',
      locale: 'zh-CN'
    })
    expect(staticZh.isStaticScenarioSimulation).toBe(true)
    expect(staticZh.warnings.some((w) => w.includes('静态基本面情景模拟'))).toBe(true)
    expect(staticZh.disclaimer).toContain('静态情景模拟免责声明')
    expect(EMOJI_RE.test([staticZh.disclaimer, ...staticZh.warnings].join(' '))).toBe(false)
  })

  it('prevents QuantService from injecting live cached fundamentals or live portfolio weights under default historical_strict', async () => {
    const dir = makeTempDir('hf-v172-qs-pit-')
    const cacheDb = new MarketCacheDb(path.join(dir, 'market-cache.db'))
    openCaches.push(cacheDb)

    const bars = makeBarsFromCloses(makeLowThenHighVolCloses(), {
      symbol: '600900',
      market: 'CN_A',
      startIso: '2025-01-02'
    })
    cacheDb.upsertBars(bars)

    const getCachedFundamentals = vi.fn(() => makeFutureFundamentalsSnapshot(4.2))
    const listPositions = vi.fn(() => [])
    const getRebalanceTarget = vi.fn(() => null)
    const repos = {
      portfolio: {
        listPositions,
        getRebalanceTarget
      }
    } as unknown as QuantReposReadAccess

    const quantService = new QuantService({
      cacheDb,
      ohlcvService: { syncBatchOhlcv: vi.fn() },
      fundamentalsMacroService: { getCachedFundamentals },
      nowProvider: () => new Date('2026-12-14T10:00:00.000Z')
    })

    // Default historical_strict MUST NOT query live cached fundamentals or live portfolio state
    const strictBlocked = await quantService.runCustomStrategyBacktestAsync(
      repos,
      {
        strategyId: 'low_vol_dividend',
        symbol: '600900',
        market: 'CN_A'
      },
      'en'
    )
    expect(getCachedFundamentals).not.toHaveBeenCalled()
    expect(listPositions).not.toHaveBeenCalled()
    expect(strictBlocked.insufficientData).toBe(true)
    expect(strictBlocked.blockedReason).toBe('missing_point_in_time_fundamentals')
    expect(strictBlocked.trades).toEqual([])

    // Explicit static_fundamental_scenario loads live cached fundamentals and marks isStaticScenarioSimulation: true
    const staticScenario = await quantService.runCustomStrategyBacktestAsync(
      repos,
      {
        strategyId: 'low_vol_dividend',
        symbol: '600900',
        market: 'CN_A',
        simulationMode: 'static_fundamental_scenario'
      },
      'en'
    )
    expect(getCachedFundamentals).toHaveBeenCalledTimes(1)
    expect(staticScenario.insufficientData).toBe(false)
    expect(staticScenario.isStaticScenarioSimulation).toBe(true)
    expect(staticScenario.trades.length).toBeGreaterThanOrEqual(1)
  })
})

describe('Gildstep v1.7.2 P0-04 — 70/30 Holdout Boundary Integrity & 3-Fold Rolling OOS Validation', () => {
  it('passes exact 100-bar jump-at-bar-70 counterexample with inSample=0 bps, outOfSample=+1000 bps, and overfitRisk != high', () => {
    // 100 bars: bars 0..69 price=100, bars 70..99 jump to 110 and stay 110
    const closes = Array.from({ length: 100 }, (_, i) => (i < 70 ? 100 : 110))
    const bars = makeBarsFromCloses(closes, {
      symbol: 'SPY',
      market: 'US',
      startIso: '2025-01-02',
      flatOhlc: true
    })
    const alwaysIn = makeAlwaysInStrategy()

    for (const executionMode of ['next_open', 'same_close'] as const) {
      const res = runCustomStrategyBacktestPure({
        strategy: alwaysIn,
        symbol: 'SPY',
        market: 'US',
        bars,
        commissionBps: 0,
        slippageBps: 0,
        executionMode,
        locale: 'en'
      })

      expect(res.insufficientData).toBe(false)
      expect(res.summary.totalReturnBps).toBe(1000)
      expect(res.walkForward.splitDate).toBe(bars[70].barDate)
      expect(res.walkForward.inSample.startDate).toBe(bars[0].barDate)
      expect(res.walkForward.inSample.endDate).toBe(bars[69].barDate)
      expect(res.walkForward.inSample.barCount).toBe(70)
      expect(res.walkForward.outOfSample.startDate).toBe(bars[70].barDate)
      expect(res.walkForward.outOfSample.endDate).toBe(bars[99].barDate)
      expect(res.walkForward.outOfSample.barCount).toBe(30)

      // Zero boundary leakage: bar 70 jump (+10%) belongs strictly to OOS, NEVER to IS!
      expect(res.walkForward.inSample.returnBps).toBe(0)
      expect(res.walkForward.outOfSample.returnBps).toBe(1000)
      expect(res.walkForward.outOfSample.maxDrawdownBps).toBe(0)
      expect(res.walkForward.overfitRisk).not.toBe('high')
      expect(res.walkForward.overfitRisk).toBe('low')
      expect(res.walkForward.validationKind).toBe('holdout_70_30')
      expect(res.walkForward.rollingWindows).toEqual([])
    }

    // Also verify computeWalkForwardSplitPure on a 120-bar jump right at splitIdx (84)
    const dates120 = makeWeekdayDates(120, '2025-01-02')
    const navs120 = Array.from({ length: 120 }, (_, i) => (i < 84 ? 100 : 110))
    const wfSplit = computeWalkForwardSplitPure(dates120, navs120)
    expect(wfSplit.splitDate).toBe(dates120[84])
    expect(wfSplit.inSampleReturnBps).toBe(0)
    expect(wfSplit.outOfSampleReturnBps).toBe(1000)
    expect(wfSplit.robustnessVerdict).not.toBe('overfit_risk')
  })

  it('computes 3-fold expanding rolling out-of-sample windows cleanly on >= 120 bars with zero fold-boundary leakage', () => {
    // 1. Oscillating 150-bar uptrend with multiple trades across all 3 folds
    const closes150 = Array.from(
      { length: 150 },
      (_, i) => 100 * Math.pow(1.0018, i) * (1 + 0.04 * Math.sin(i / 5))
    )
    const bars150 = makeBarsFromCloses(closes150, {
      symbol: '510300',
      market: 'CN_ETF',
      startIso: '2024-06-03'
    })
    const trendStrat = customStrategyDefinitionSchema.parse({
      strategyId: 'custom_rolling_wf_trend',
      nameEn: 'Rolling WF MA Cross',
      nameZh: '滚动验证均线策略',
      category: 'trend',
      minBars: 20,
      requiresFundamentals: false,
      enabled: true,
      descriptionEn: 'Enters when MA5 > MA20 and exits when MA5 < MA20.',
      descriptionZh: '当 MA5 高于 MA20 时入场，低于 MA20 时离场。',
      invalidationEn: 'Invalidated on MA5 drop below MA20.',
      invalidationZh: 'MA5 跌破 MA20 时失效。',
      ruleCombinator: 'all',
      rules: [{ metric: 'ma5', operator: 'gt', compareMetric: 'ma20', weight: 100 }],
      exitRuleCombinator: 'all',
      exitRules: [{ metric: 'ma5', operator: 'lt', compareMetric: 'ma20', weight: 100 }],
      version: 1
    })

    const res = runCustomStrategyBacktestPure({
      strategy: trendStrat,
      symbol: '510300',
      market: 'CN_ETF',
      bars: bars150,
      commissionBps: 5,
      slippageBps: 5,
      locale: 'en'
    })

    expect(res.insufficientData).toBe(false)
    expect(res.walkForward.validationKind).toBe('holdout_70_30_plus_rolling')
    expect(res.walkForward.rollingWindows).toBeDefined()
    const folds = res.walkForward.rollingWindows!
    expect(folds).toHaveLength(3)

    expect(folds.map((f) => f.foldIndex)).toEqual([1, 2, 3])
    for (let i = 0; i < folds.length; i += 1) {
      const f = folds[i]
      expect(f.trainStartDate).toBe(bars150[0].barDate)
      expect(f.trainEndDate < f.testStartDate).toBe(true)
      expect(f.testStartDate <= f.testEndDate).toBe(true)
      expect(Number.isFinite(f.inSampleReturnBps)).toBe(true)
      expect(Number.isFinite(f.outOfSampleReturnBps)).toBe(true)
      expect(f.outOfSampleMaxDrawdownBps).toBeLessThanOrEqual(0)
      expect(f.outOfSampleTradesCount).toBeGreaterThanOrEqual(1)
      if (i > 0) {
        expect(folds[i - 1].testEndDate < f.testStartDate).toBe(true)
      }
    }
    expect(folds[2].testEndDate).toBe(bars150[149].barDate)

    // 2. Exact boundary leak test on rolling fold 2 boundary (120 bars -> b1=48, b2=72, b3=96)
    const jumpAtFold2Closes = Array.from({ length: 120 }, (_, i) => (i < 72 ? 100 : 110))
    const bars120 = makeBarsFromCloses(jumpAtFold2Closes, {
      symbol: 'SPY',
      market: 'US',
      startIso: '2025-01-02',
      flatOhlc: true
    })
    const jumpRes = runCustomStrategyBacktestPure({
      strategy: makeAlwaysInStrategy('custom_rolling_jump_probe'),
      symbol: 'SPY',
      market: 'US',
      bars: bars120,
      commissionBps: 0,
      slippageBps: 0,
      locale: 'en'
    })

    expect(jumpRes.walkForward.validationKind).toBe('holdout_70_30_plus_rolling')
    const jumpFolds = jumpRes.walkForward.rollingWindows!
    expect(jumpFolds).toHaveLength(3)
    // Fold 1 (test 48..71): strictly 0% before bar 72 jump
    expect(jumpFolds[0].inSampleReturnBps).toBe(0)
    expect(jumpFolds[0].outOfSampleReturnBps).toBe(0)
    // Fold 2 (train 0..71, test 72..95): IS sees 0%, OOS captures exact +10% jump at bar 72!
    expect(jumpFolds[1].inSampleReturnBps).toBe(0)
    expect(jumpFolds[1].outOfSampleReturnBps).toBe(1000)
    // Fold 3 (train 0..95, test 96..119): IS has +10%, OOS flat 0%
    expect(jumpFolds[2].inSampleReturnBps).toBe(1000)
    expect(jumpFolds[2].outOfSampleReturnBps).toBe(0)
  })
})

describe('Gildstep v1.7.2 P1-04 — Custom Strategy Backtest Worker Offload (> 400 Bars)', () => {
  let workerBuildDir: string
  let compiledWorkerPath: string

  beforeAll(async () => {
    workerBuildDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-v172-custom-worker-'))
    const entryPath = path.resolve(
      __dirname,
      '../src/main/services/quant/quantBacktestWorker.ts'
    )
    await viteBuild({
      configFile: false,
      logLevel: 'silent',
      build: {
        outDir: workerBuildDir,
        emptyOutDir: true,
        target: 'node22',
        minify: false,
        lib: {
          entry: entryPath,
          formats: ['cjs'],
          fileName: () => 'quant-backtest-worker.cjs'
        },
        rollupOptions: {
          external: [/^node:/],
          output: {
            entryFileNames: 'quant-backtest-worker.cjs'
          }
        }
      }
    })
    compiledWorkerPath = path.join(workerBuildDir, 'quant-backtest-worker.cjs')
    expect(fs.existsSync(compiledWorkerPath)).toBe(true)
  }, 30_000)

  afterAll(() => {
    if (workerBuildDir) {
      fs.rmSync(workerBuildDir, { recursive: true, force: true })
    }
  })

  it('offloads custom strategy backtest to quant-backtest-worker when bars.length > 400 with bit-for-bit parity, and stays inline at <= 400 bars', async () => {
    expect(CUSTOM_BACKTEST_WORKER_MIN_BARS).toBe(401)
    const goldenCross = resolveBacktestableDeclarativeStrategy('ma_golden_cross')!

    const closes400 = Array.from(
      { length: 400 },
      (_, i) => 100 * Math.pow(1.0008, i) * (1 + 0.05 * Math.sin(i / 8))
    )
    const closes450 = Array.from(
      { length: 450 },
      (_, i) => 100 * Math.pow(1.0008, i) * (1 + 0.05 * Math.sin(i / 8))
    )
    const bars400 = makeBarsFromCloses(closes400, {
      symbol: 'SPY',
      market: 'US',
      startIso: '2024-01-02'
    })
    const bars450 = makeBarsFromCloses(closes450, {
      symbol: 'SPY',
      market: 'US',
      startIso: '2024-01-02'
    })

    // 1. Exactly 400 bars -> runs inline (threshold is > 400)
    let mode400: CustomBacktestWorkerExecutionMode | null = null
    const input400: CustomStrategyBacktestInput = {
      strategy: goldenCross,
      symbol: 'SPY',
      market: 'US',
      bars: bars400,
      commissionBps: 5,
      slippageBps: 5,
      locale: 'en',
      nowIso: '2026-12-14T11:00:00.000Z'
    }
    const res400 = await runCustomStrategyBacktestWithWorker(input400, {
      workerScriptPath: compiledWorkerPath,
      onExecutionMode: (m) => {
        mode400 = m
      }
    })
    expect(mode400).toBe('inline')
    expect(res400.computeExecutionMode).toBe('inline')
    expect(res400.workerExecution).toEqual({ executionMode: 'inline', fallbackUsed: false })
    expect(stripWorkerMeta(res400)).toEqual(runCustomStrategyBacktestPure(input400))

    // 2. 450 bars (> 400) -> executes in real worker thread with bit-for-bit parity
    let mode450: CustomBacktestWorkerExecutionMode | null = null
    const input450: CustomStrategyBacktestInput = {
      strategy: goldenCross,
      symbol: 'SPY',
      market: 'US',
      bars: bars450,
      commissionBps: 5,
      slippageBps: 5,
      locale: 'en',
      nowIso: '2026-12-14T11:00:00.000Z'
    }
    const pure450 = runCustomStrategyBacktestPure(input450)
    const worker450 = await runCustomStrategyBacktestWithWorker(input450, {
      workerScriptPath: compiledWorkerPath,
      onExecutionMode: (m) => {
        mode450 = m
      }
    })
    expect(mode450).toBe('worker')
    expect(worker450.executionMode).toBe('next_open')
    expect(worker450.computeExecutionMode).toBe('worker')
    expect(worker450.workerExecution).toEqual({ executionMode: 'worker', fallbackUsed: false })
    expect(worker450.walkForward.validationKind).toBe('holdout_70_30_plus_rolling')
    expect(worker450.walkForward.rollingWindows).toHaveLength(3)
    expect(stripWorkerMeta(worker450)).toEqual(pure450)

    // 3. QuantService.runCustomStrategyBacktestAsync & runCustomStrategyBacktest route > 400 bars via worker
    const dir = makeTempDir('hf-v172-qs-worker-')
    const cacheDb = new MarketCacheDb(path.join(dir, 'market-cache.db'))
    openCaches.push(cacheDb)
    cacheDb.upsertBars(bars450)

    const repos = {
      portfolio: {
        listPositions: () => [],
        getRebalanceTarget: () => null
      }
    } as unknown as QuantReposReadAccess

    const quantService = new QuantService({
      cacheDb,
      ohlcvService: { syncBatchOhlcv: vi.fn() },
      workerScriptPath: compiledWorkerPath,
      nowProvider: () => new Date('2026-12-14T11:00:00.000Z')
    })

    const svcAsyncRes = await quantService.runCustomStrategyBacktestAsync(
      repos,
      {
        strategyId: 'ma_golden_cross',
        symbol: 'SPY',
        market: 'US',
        commissionBps: 5,
        slippageBps: 5
      },
      'en'
    )
    expect(svcAsyncRes.computeExecutionMode).toBe('worker')
    expect(svcAsyncRes.workerExecution).toEqual({ executionMode: 'worker', fallbackUsed: false })
    expect(stripWorkerMeta(svcAsyncRes)).toEqual(pure450)

    const svcDefaultRes = await quantService.runCustomStrategyBacktest(
      repos,
      {
        strategyId: 'ma_golden_cross',
        symbol: 'SPY',
        market: 'US',
        commissionBps: 5,
        slippageBps: 5
      },
      'en'
    )
    expect(svcDefaultRes.computeExecutionMode).toBe('worker')
    expect(svcDefaultRes.workerExecution).toEqual({ executionMode: 'worker', fallbackUsed: false })
    expect(stripWorkerMeta(svcDefaultRes)).toEqual(pure450)

    // 4. Broken worker script falls back gracefully to inline with fallbackUsed: true
    const brokenScript = path.join(workerBuildDir, 'broken-custom-worker.cjs')
    fs.writeFileSync(brokenScript, 'throw new Error("simulated worker boot crash");\n', 'utf8')
    let fallbackMode: CustomBacktestWorkerExecutionMode | null = null
    const fallbackRes = await runCustomStrategyBacktestWithWorker(input450, {
      workerScriptPath: brokenScript,
      onExecutionMode: (m) => {
        fallbackMode = m
      }
    })
    expect(fallbackMode).toBe('inline')
    expect(fallbackRes.computeExecutionMode).toBe('inline')
    expect(fallbackRes.workerExecution).toEqual({ executionMode: 'inline', fallbackUsed: true })
    expect(stripWorkerMeta(fallbackRes)).toEqual(pure450)

    // 5. Existing cost-aware backtest worker path remains 100% functional on the shared worker bundle
    let costAwareMode = ''
    const costInput = {
      request: {
        strategyId: 'ma_trend_filter' as const,
        symbol: 'SPY',
        market: 'US' as const,
        fastMa: 20,
        slowMa: 60,
        commissionBps: 5,
        slippageBps: 5
      },
      seriesByKey: new Map([['US:SPY', bars450]]),
      benchmarkBars: null,
      locale: 'en' as const,
      nowIso: '2026-12-14T11:00:00.000Z'
    }
    const costWorkerRes = await runCostAwareBacktestWithWorker(costInput, {
      workerScriptPath: compiledWorkerPath,
      onExecutionMode: (m) => {
        costAwareMode = m
      }
    })
    expect(costAwareMode).toBe('worker')
    expect(costWorkerRes).toEqual(runCostAwareBacktestPure(costInput))
  })
})
