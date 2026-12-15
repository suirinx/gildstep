import { describe, expect, it } from 'vitest'
import { toScaledPrice } from '../src/shared/engine/money'
import {
  runCustomStrategyBacktestPure,
  type CustomStrategyBacktestResult
} from '../src/shared/engine/quantLab'
import {
  BUILTIN_BACKTESTABLE_STRATEGIES,
  DECLARATIVE_STRATEGY_IDS,
  customStrategyDefinitionSchema,
  evaluateCustomStrategyBarSignals,
  parseCustomStrategyDocument,
  precomputeBarIndicatorSeries,
  resolveBacktestableDeclarativeStrategy,
  serializeStrategiesToJson,
  serializeStrategiesToYaml,
  type CustomStrategyDefinition
} from '../src/shared/engine/strategyRegistry'
import { computeTechnicalIndicators } from '../src/shared/engine/technicalIndicators'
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

interface BarSpec {
  open?: number
  high?: number
  low?: number
  close: number
  volume?: number | null
  barStatus?: 'confirmed' | 'provisional'
}

function makeBarsFromSpecs(
  specs: readonly BarSpec[],
  opts: {
    symbol?: string
    market?: Market
    currency?: CurrencyCode
    startIso?: string
  } = {}
): OhlcvBarRecord[] {
  const symbol = opts.symbol ?? 'SPY'
  const market: Market = opts.market ?? 'US'
  const currency: CurrencyCode = opts.currency ?? (market === 'US' ? 'USD' : 'CNY')
  const dates = makeWeekdayDates(specs.length, opts.startIso ?? '2025-01-02')

  return specs.map((spec, idx) => {
    const close = spec.close
    const open = spec.open ?? close * 0.998
    const high = spec.high ?? Math.max(open, close) * 1.006
    const low = spec.low ?? Math.min(open, close) * 0.994
    const volume = spec.volume === undefined ? 1_200_000 : spec.volume
    return {
      market,
      symbol,
      adjMode: 'qfq',
      barDate: dates[idx],
      openScaled: toScaledPrice(open),
      highScaled: toScaledPrice(high),
      lowScaled: toScaledPrice(low),
      closeScaled: toScaledPrice(close),
      adjCloseScaled: toScaledPrice(close),
      volume,
      turnoverMinor: volume !== null ? Math.round(close * volume * 100) : null,
      barStatus: spec.barStatus ?? 'confirmed',
      currency,
      source: 'test_fixture',
      fetchedAt: '2026-12-14T08:00:00.000Z'
    }
  })
}

function makeBarsFromCloses(
  closes: readonly number[],
  opts: {
    symbol?: string
    market?: Market
    currency?: CurrencyCode
    startIso?: string
    volume?: number | null | ReadonlyArray<number | null>
    barStatuses?: ReadonlyArray<'confirmed' | 'provisional'>
  } = {}
): OhlcvBarRecord[] {
  const specs: BarSpec[] = closes.map((close, idx) => {
    const vol = Array.isArray(opts.volume)
      ? (opts.volume[idx] ?? null)
      : opts.volume === undefined
        ? 1_200_000
        : opts.volume
    return {
      close,
      volume: vol,
      barStatus: opts.barStatuses?.[idx] ?? 'confirmed'
    }
  })
  return makeBarsFromSpecs(specs, opts)
}

function makeCustomStrategy(
  overrides: Partial<CustomStrategyDefinition> = {}
): CustomStrategyDefinition {
  return customStrategyDefinitionSchema.parse({
    strategyId: 'custom_trend_ma5_20',
    nameEn: 'Custom MA5/MA20 Trend',
    nameZh: '自定义 MA5/MA20 趋势策略',
    category: 'trend',
    minBars: 20,
    requiresFundamentals: false,
    enabled: true,
    descriptionEn: 'Enters when MA5 stays above MA20 and exits when MA5 falls below MA20.',
    descriptionZh: '当 MA5 位于 MA20 上方时持仓，跌破 MA20 时离场。',
    invalidationEn: 'Invalidated if MA5 drops back below MA20.',
    invalidationZh: '若 MA5 跌破 MA20 则策略失效。',
    ruleCombinator: 'all',
    rules: [{ metric: 'ma5', operator: 'gt', compareMetric: 'ma20', weight: 100 }],
    version: 1,
    tags: ['trend', 'ma'],
    ...overrides
  })
}

function assertAllNumbersFinite(res: CustomStrategyBacktestResult): void {
  const nums: Array<number | null> = [
    res.initialCapitalMinor,
    res.commissionBps,
    res.slippageBps,
    res.positionSizePct,
    res.barCount,
    res.summary.totalReturnBps,
    res.summary.cagrBps,
    res.summary.maxDrawdownBps,
    res.summary.sharpeRatio,
    res.summary.winRatePct,
    res.summary.profitFactor,
    res.summary.tradesCount,
    res.summary.avgHoldingDays,
    res.summary.benchmarkReturnBps,
    res.summary.excessReturnBps,
    res.summary.exposurePct,
    res.summary.finalEquityMinor,
    res.summary.totalCostBps,
    res.walkForward.inSample.returnBps,
    res.walkForward.inSample.maxDrawdownBps,
    res.walkForward.inSample.sharpeRatio,
    res.walkForward.inSample.winRatePct,
    res.walkForward.inSample.tradesCount,
    res.walkForward.outOfSample.returnBps,
    res.walkForward.outOfSample.maxDrawdownBps,
    res.walkForward.outOfSample.sharpeRatio,
    res.walkForward.outOfSample.winRatePct,
    res.walkForward.outOfSample.tradesCount,
    res.walkForward.degradationRatio
  ]
  for (const val of nums) {
    if (val !== null) {
      expect(Number.isFinite(val)).toBe(true)
    }
  }
}

describe('v1.7.0 O(N) Bar Indicator Series & Custom Strategy Bar Signals', () => {
  it('precomputes all O(N) indicator series accurately and matches computeTechnicalIndicators on final bar', () => {
    const closes = Array.from(
      { length: 90 },
      (_, i) => 100 + i * 0.35 + Math.sin(i / 4) * 3.5 + (i % 7 === 0 ? 1.2 : 0)
    )
    const volumes = Array.from({ length: 90 }, (_, i) => 1_000_000 + (i % 11) * 120_000)
    const bars = makeBarsFromCloses(closes, { symbol: '600519', market: 'CN_A', volume: volumes })

    const pre = precomputeBarIndicatorSeries(bars)
    const { snapshot } = computeTechnicalIndicators({
      symbol: '600519',
      market: 'CN_A',
      bars
    })

    const last = pre.dates.length - 1
    expect(pre.dates.length).toBe(90)
    expect(pre.closes[last]).toBeCloseTo(snapshot.latestClose!, 4)
    expect(pre.ma5[last]).toBeCloseTo(snapshot.ma5!, 4)
    expect(pre.ma10[last]).toBeCloseTo(snapshot.ma10!, 4)
    expect(pre.ma20[last]).toBeCloseTo(snapshot.ma20!, 4)
    expect(pre.ma60[last]).toBeCloseTo(snapshot.ma60!, 4)
    expect(pre.biasMa5Pct[last]).toBeCloseTo(snapshot.biasMa5Pct!, 3)
    expect(pre.biasMa20Pct[last]).toBeCloseTo(snapshot.biasMa20Pct!, 3)
    expect(pre.rsi14[last]).toBeCloseTo(snapshot.rsi14!, 3)
    expect(pre.macdDif[last]).toBeCloseTo(snapshot.macdDif!, 4)
    expect(pre.macdDea[last]).toBeCloseTo(snapshot.macdDea!, 4)
    expect(pre.macdHist[last]).toBeCloseTo(snapshot.macdHist!, 4)
    expect(pre.bollPositionPct[last]).toBeCloseTo(snapshot.bollPositionPct!, 3)
    expect(pre.atrPct[last]).toBeCloseTo(snapshot.atrPct!, 3)
    expect(pre.volumeRatio5d[last]).toBeCloseTo(snapshot.volumeRatio5d!, 3)
    expect(pre.volumeRatio20d[last]).toBeCloseTo(snapshot.volumeRatio20d!, 3)
    expect(pre.drawdown180dPct[last]).toBeCloseTo(snapshot.drawdownFrom180dHighPct!, 3)

    // Additional v1.7.0 series are populated with exact warmup bounds
    expect(pre.bollWidthPct[18]).toBeNull()
    expect(pre.bollWidthPct[19]).not.toBeNull()
    expect(pre.bollWidthPercentile60d[37]).toBeNull()
    expect(pre.bollWidthPercentile60d[38]).not.toBeNull()
    expect(pre.low10d[9]).toBeNull()
    expect(pre.low10d[10]).not.toBeNull()
    expect(pre.high20d[19]).toBeNull()
    expect(pre.high20d[20]).not.toBeNull()
    expect(pre.breakout20dPct[20]).not.toBeNull()
    expect(pre.high60d[59]).toBeNull()
    expect(pre.high60d[60]).not.toBeNull()
    expect(pre.breakout60dPct[60]).not.toBeNull()
    expect(pre.drawdown60dPct[last]).toBeLessThanOrEqual(0)
    expect(pre.annualizedVolPct[18]).toBeNull()
    expect(pre.annualizedVolPct[19]).not.toBeNull()
  })

  it('guarantees strict zero-lookahead invariance in evaluateCustomStrategyBarSignals when extreme future bars are appended', () => {
    const baseCloses = Array.from(
      { length: 85 },
      (_, i) => 100 + Math.sin(i / 5) * 10 + i * 0.18
    )
    const extremeFutureCloses = [
      ...baseCloses,
      ...Array.from({ length: 45 }, (_, j) => (j % 2 === 0 ? 950 : 12))
    ]
    const baseBars = makeBarsFromCloses(baseCloses, { symbol: 'NVDA', market: 'US' })
    const extendedBars = makeBarsFromCloses(extremeFutureCloses, { symbol: 'NVDA', market: 'US' })

    const multiRuleStrategy = makeCustomStrategy({
      strategyId: 'custom_multi_indicator_lookahead_check',
      minBars: 25,
      ruleCombinator: 'any',
      rules: [
        { metric: 'ma5', operator: 'cross_above', compareMetric: 'ma20', weight: 25 },
        { metric: 'rsi14', operator: 'lte', value: 38, weight: 25 },
        { metric: 'macd_hist', operator: 'gt', value: 0.4, weight: 25 },
        { metric: 'breakout_20d_pct', operator: 'gt', value: 0, weight: 25 }
      ],
      exitRuleCombinator: 'any',
      exitRules: [
        { metric: 'ma5', operator: 'cross_below', compareMetric: 'ma20', weight: 50 },
        { metric: 'drawdown_60d_pct', operator: 'lte', value: -8, weight: 50 }
      ]
    })

    const sigShort = evaluateCustomStrategyBarSignals(multiRuleStrategy, baseBars)
    const sigLong = evaluateCustomStrategyBarSignals(multiRuleStrategy, extendedBars)

    expect(sigShort.confirmedBarCount).toBe(85)
    expect(sigLong.confirmedBarCount).toBe(130)
    expect(sigLong.entrySignals.slice(0, 85)).toEqual(sigShort.entrySignals)
    expect(sigLong.exitSignals.slice(0, 85)).toEqual(sigShort.exitSignals)

    // Verify indicator arrays themselves are bit-for-bit identical for every index < 85
    expect(sigLong.indicators.ma5.slice(0, 85)).toEqual(sigShort.indicators.ma5)
    expect(sigLong.indicators.ma60.slice(0, 85)).toEqual(sigShort.indicators.ma60)
    expect(sigLong.indicators.rsi14.slice(0, 85)).toEqual(sigShort.indicators.rsi14)
    expect(sigLong.indicators.macdHist.slice(0, 85)).toEqual(sigShort.indicators.macdHist)
    expect(sigLong.indicators.bollWidthPct.slice(0, 85)).toEqual(sigShort.indicators.bollWidthPct)
    expect(sigLong.indicators.bollWidthPercentile60d.slice(0, 85)).toEqual(
      sigShort.indicators.bollWidthPercentile60d
    )
    expect(sigLong.indicators.volumeRatio5d.slice(0, 85)).toEqual(sigShort.indicators.volumeRatio5d)
    expect(sigLong.indicators.breakout20dPct.slice(0, 85)).toEqual(sigShort.indicators.breakout20dPct)
    expect(sigLong.indicators.drawdown60dPct.slice(0, 85)).toEqual(sigShort.indicators.drawdown60dPct)
    expect(sigLong.indicators.annualizedVolPct.slice(0, 85)).toEqual(
      sigShort.indicators.annualizedVolPct
    )
  })

  it('resolves all 22 built-in declarative strategies & custom strategies via resolveBacktestableDeclarativeStrategy without built-in shadowing', () => {
    expect(BUILTIN_BACKTESTABLE_STRATEGIES).toHaveLength(22)

    const collidingCustom = makeCustomStrategy({
      strategyId: 'ma_golden_cross',
      nameEn: 'Hijacked Builtin'
    })
    const userCustom = makeCustomStrategy({
      strategyId: 'custom_alpha_pulse',
      nameEn: 'User Alpha Pulse',
      enabled: false // Backtester should still allow testing draft custom strategies
    })

    for (const builtinId of DECLARATIVE_STRATEGY_IDS) {
      const resolved = resolveBacktestableDeclarativeStrategy(builtinId, [
        collidingCustom,
        userCustom
      ])
      expect(resolved).not.toBeNull()
      expect(resolved!.strategyId).toBe(builtinId)
      expect(resolved!.rules.length).toBeGreaterThan(0)
      expect(resolved!.exitRules && resolved!.exitRules.length > 0).toBe(true)
    }

    // Built-in ma_golden_cross is immutable and never overwritten by colliding custom strategy
    const golden = resolveBacktestableDeclarativeStrategy('ma_golden_cross', [collidingCustom])!
    expect(golden.nameEn).not.toBe('Hijacked Builtin')
    expect(golden.nameEn).toBe('MA5/MA20 Golden Cross')

    // User custom resolves cleanly; unknown returns null
    expect(
      resolveBacktestableDeclarativeStrategy('custom_alpha_pulse', [userCustom])?.nameEn
    ).toBe('User Alpha Pulse')
    expect(resolveBacktestableDeclarativeStrategy('nonexistent_strategy', [userCustom])).toBeNull()

    // Smoke-test all 7 pure-technical built-in adapters end-to-end through runCustomStrategyBacktestPure
    const closes = Array.from({ length: 120 }, (_, i) => 100 + i * 0.25 + Math.sin(i / 6) * 6)
    const bars = makeBarsFromCloses(closes, { symbol: '510300', market: 'CN_ETF' })
    const pureTechBuiltins = [
      'ma_golden_cross',
      'rsi_mean_reversion',
      'volume_breakout',
      'shrink_pullback',
      'bollinger_squeeze',
      'turtle_donchian',
      'vcp_breakout'
    ] as const
    for (const id of pureTechBuiltins) {
      const strat = resolveBacktestableDeclarativeStrategy(id)!
      const bt = runCustomStrategyBacktestPure({
        strategy: strat,
        symbol: '510300',
        market: 'CN_ETF',
        bars,
        locale: 'en'
      })
      expect(bt.insufficientData).toBe(false)
      expect(bt.equityCurve).toHaveLength(120)
      assertAllNumbersFinite(bt)
    }
  })

  it('derives clean non-churning exit modes when custom strategies omit explicit exitRules', () => {
    const closes = Array.from({ length: 80 }, (_, i) => 100 + Math.sin(i / 6) * 8 + i * 0.1)
    const bars = makeBarsFromCloses(closes)

    const crossStrat = makeCustomStrategy({
      strategyId: 'custom_cross_only',
      rules: [{ metric: 'ma5', operator: 'cross_above', compareMetric: 'ma20', weight: 100 }]
    })
    expect(evaluateCustomStrategyBarSignals(crossStrat, bars).effectiveExitMode).toBe(
      'derived_crossover_exit'
    )

    const breakoutStrat = makeCustomStrategy({
      strategyId: 'custom_breakout_only',
      category: 'breakout',
      rules: [{ metric: 'breakout_20d_pct', operator: 'gt', value: 0, weight: 100 }]
    })
    expect(evaluateCustomStrategyBarSignals(breakoutStrat, bars).effectiveExitMode).toBe(
      'derived_breakout_exit'
    )

    const meanRevStrat = makeCustomStrategy({
      strategyId: 'custom_rsi_only',
      category: 'mean_reversion',
      rules: [{ metric: 'rsi14', operator: 'lte', value: 35, weight: 100 }]
    })
    expect(evaluateCustomStrategyBarSignals(meanRevStrat, bars).effectiveExitMode).toBe(
      'derived_mean_reversion_exit'
    )

    const stateStrat = makeCustomStrategy({
      strategyId: 'custom_state_only',
      rules: [{ metric: 'close', operator: 'gt', compareMetric: 'ma20', weight: 100 }]
    })
    expect(evaluateCustomStrategyBarSignals(stateStrat, bars).effectiveExitMode).toBe(
      'derived_state_exit'
    )
  })
})

describe('v1.7.0 Custom Strategy Historical + Walk-Forward 70/30 Backtest Engine', () => {
  it('enforces strict zero-lookahead equity curve invariance and excludes provisional bars', () => {
    const baseCloses = Array.from({ length: 95 }, (_, i) => 100 + Math.sin(i / 5) * 9 + i * 0.15)
    const baseBars = makeBarsFromCloses(baseCloses, { symbol: 'AAPL', market: 'US' })

    const futureShockCloses = [
      ...baseCloses,
      ...Array.from({ length: 45 }, (_, j) => 100 * (j % 3 === 0 ? 3.5 : 0.25))
    ]
    const extendedBars = makeBarsFromCloses(futureShockCloses, { symbol: 'AAPL', market: 'US' })

    const withProvisional: OhlcvBarRecord[] = [
      ...baseBars,
      ...makeBarsFromSpecs([{ close: 15, open: 15, high: 16, low: 14, barStatus: 'provisional' }], {
        symbol: 'AAPL',
        market: 'US',
        startIso: '2026-06-01'
      })
    ]

    const strat = makeCustomStrategy({
      strategyId: 'custom_causal_backtest',
      minBars: 20,
      rules: [{ metric: 'ma5', operator: 'gt', compareMetric: 'ma20', weight: 100 }]
    })

    const resShort = runCustomStrategyBacktestPure({
      strategy: strat,
      symbol: 'AAPL',
      market: 'US',
      bars: baseBars,
      executionMode: 'next_open',
      locale: 'en',
      nowIso: '2026-12-14T10:00:00.000Z'
    })
    const resLong = runCustomStrategyBacktestPure({
      strategy: strat,
      symbol: 'AAPL',
      market: 'US',
      bars: extendedBars,
      executionMode: 'next_open',
      locale: 'en',
      nowIso: '2026-12-14T10:00:00.000Z'
    })
    const resProv = runCustomStrategyBacktestPure({
      strategy: strat,
      symbol: 'AAPL',
      market: 'US',
      bars: withProvisional,
      executionMode: 'next_open',
      locale: 'en',
      nowIso: '2026-12-14T10:00:00.000Z'
    })

    // Zero lookahead: every single bar 0..94 on equityCurve is bit-for-bit identical!
    expect(resLong.equityCurve.slice(0, 95)).toEqual(resShort.equityCurve)
    const closedShort = resShort.trades.filter((t) => t.exitReason !== 'end_of_window')
    expect(resLong.trades.slice(0, closedShort.length)).toEqual(closedShort)

    // Provisional bar strictly filtered out -> identical equityCurve, summary & trades
    expect(resProv.barCount).toBe(resShort.barCount)
    expect(resProv.equityCurve).toEqual(resShort.equityCurve)
    expect(resProv.summary).toEqual(resShort.summary)
    expect(resProv.trades).toEqual(resShort.trades)
    expect(resProv.warnings.some((w) => /provisional/i.test(w))).toBe(true)
  })

  it('computes exact deterministic next_open vs same_close fills, commission/slippage math, and positionSizePct scaling', () => {
    // 35 bars: bars 0..19 flat at 100 (MA5=100, MA20=100),
    // bar 20 jumps close=110 -> entry signal fires at bar 20 (close > ma20),
    // bar 21 opens at 112 -> next_open enters at 112 (whereas same_close entered at bar 20 close 110),
    // bars 21..27 hold above MA20,
    // bar 28 drops to close=90 -> exit signal fires at bar 28 (close < ma20),
    // bar 29 opens at 120 (deliberately distinct open to prove next_open fills at bar 29 open!),
    // bars 29..34 stay below MA20 at 85.
    const specs: BarSpec[] = []
    for (let i = 0; i < 20; i += 1) {
      specs.push({ open: 100, high: 100.5, low: 99.5, close: 100 })
    }
    // bar 20: signal bar -> close=110 > ma20 (~100.5)
    specs.push({ open: 100, high: 110.5, low: 99.5, close: 110 })
    // bar 21: next_open entry bar -> open=112, close=114
    specs.push({ open: 112, high: 115, low: 111, close: 114 })
    for (let i = 22; i < 28; i += 1) {
      specs.push({ open: 115, high: 116, low: 114, close: 115 })
    }
    // bar 28: exit signal bar -> close=90 < ma20 (~104.7)
    specs.push({ open: 114, high: 114.5, low: 89.5, close: 90 })
    // bar 29: next_open exit bar -> open=120, close=85 (stays below ma20)
    specs.push({ open: 120, high: 121, low: 84.5, close: 85 })
    for (let i = 30; i < 35; i += 1) {
      specs.push({ open: 85, high: 86, low: 84, close: 85 })
    }

    const bars = makeBarsFromSpecs(specs, { symbol: 'MSFT', market: 'US' })
    const strat = makeCustomStrategy({
      strategyId: 'custom_exact_math',
      minBars: 20,
      rules: [{ metric: 'close', operator: 'gt', compareMetric: 'ma20', weight: 100 }],
      exitRules: [{ metric: 'close', operator: 'lt', compareMetric: 'ma20', weight: 100 }]
    })

    // 1. Zero-cost next_open: enters bar 21 at 112, exits bar 29 at 120 -> exact +714 bps (+7.1429%)
    const zeroCostNextOpen = runCustomStrategyBacktestPure({
      strategy: strat,
      symbol: 'MSFT',
      market: 'US',
      bars,
      initialCapitalMinor: 100_000_00,
      commissionBps: 0,
      slippageBps: 0,
      executionMode: 'next_open',
      locale: 'en'
    })
    expect(zeroCostNextOpen.trades).toHaveLength(1)
    expect(zeroCostNextOpen.trades[0]).toMatchObject({
      entryDate: bars[21].barDate,
      exitDate: bars[29].barDate,
      entryPrice: 112,
      exitPrice: 120,
      returnBps: Math.round((120 / 112 - 1) * 10_000),
      holdingDays: 8,
      exitReason: 'strategy_exit'
    })
    expect(zeroCostNextOpen.summary.totalReturnBps).toBe(Math.round((120 / 112 - 1) * 10_000))
    expect(zeroCostNextOpen.equityCurve[0].strategyNav).toBe(100)
    expect(zeroCostNextOpen.equityCurve[0].benchmarkNav).toBe(100)

    // 2. With 10 bps commission + 10 bps slippage (40 bps round-trip friction)
    const withCostNextOpen = runCustomStrategyBacktestPure({
      strategy: strat,
      symbol: 'MSFT',
      market: 'US',
      bars,
      initialCapitalMinor: 100_000_00,
      commissionBps: 10,
      slippageBps: 10,
      executionMode: 'next_open',
      locale: 'en'
    })
    const expectedBuyPx = 112 * 1.001
    const expectedSellPx = 120 * 0.999
    const expectedNetRatio = ((1 - 0.001) / expectedBuyPx) * expectedSellPx * (1 - 0.001)
    expect(withCostNextOpen.trades[0].entryPrice).toBeCloseTo(expectedBuyPx, 3)
    expect(withCostNextOpen.trades[0].exitPrice).toBeCloseTo(expectedSellPx, 3)
    expect(withCostNextOpen.trades[0].returnBps).toBe(Math.round((expectedNetRatio - 1) * 10_000))
    expect(withCostNextOpen.summary.totalReturnBps).toBeLessThan(
      zeroCostNextOpen.summary.totalReturnBps - 30
    )
    expect(withCostNextOpen.summary.totalCostBps).toBeGreaterThan(0)

    // 3. positionSizePct = 50 halves portfolio return impact cleanly
    const halfSized = runCustomStrategyBacktestPure({
      strategy: strat,
      symbol: 'MSFT',
      market: 'US',
      bars,
      initialCapitalMinor: 100_000_00,
      commissionBps: 0,
      slippageBps: 0,
      positionSizePct: 50,
      executionMode: 'next_open',
      locale: 'en'
    })
    expect(halfSized.summary.totalReturnBps).toBe(Math.round(((120 / 112 - 1) * 0.5) * 10_000))

    // 4. same_close fills on bar 20 close (110) and exits on bar 28 close (90) -> -1818 bps
    const sameClose = runCustomStrategyBacktestPure({
      strategy: strat,
      symbol: 'MSFT',
      market: 'US',
      bars,
      commissionBps: 0,
      slippageBps: 0,
      executionMode: 'same_close',
      locale: 'en'
    })
    expect(sameClose.trades[0]).toMatchObject({
      entryDate: bars[20].barDate,
      exitDate: bars[28].barDate,
      entryPrice: 110,
      exitPrice: 90,
      returnBps: Math.round((90 / 110 - 1) * 10_000),
      holdingDays: 8,
      exitReason: 'strategy_exit'
    })
    expect(sameClose.warnings.some((w) => /same_close/i.test(w))).toBe(true)
  })

  it('triggers stop-loss accurately, respects gap-down open fills, and prioritizes stop-loss over take-profit on same bar', () => {
    const specs: BarSpec[] = []
    for (let i = 0; i < 20; i += 1) {
      specs.push({ open: 100, high: 100.5, low: 99.5, close: 100 })
    }
    // bar 20: entry trigger close=105 > ma20
    specs.push({ open: 100, high: 105.5, low: 99.8, close: 105 })
    // bar 21: next_open entry at 100 (clean round entry price!)
    specs.push({ open: 100, high: 102, low: 98, close: 101 })
    // bar 22: touches BOTH -5% stop (low=93) AND +10% target (high=115) -> MUST fire stop_loss conservatively!
    specs.push({ open: 101, high: 115, low: 93, close: 104 })
    // bars 23..32: calm sideways below entry trigger so no extra trades complicate verification
    for (let i = 23; i < 33; i += 1) {
      specs.push({ open: 95, high: 96, low: 94, close: 95 })
    }

    const bars = makeBarsFromSpecs(specs, { symbol: 'TSLA', market: 'US' })
    const strat = makeCustomStrategy({
      strategyId: 'custom_sl_priority',
      minBars: 20,
      rules: [{ metric: 'close', operator: 'gt', value: 104, weight: 100 }],
      exitRules: [{ metric: 'close', operator: 'lt', value: 50, weight: 100 }]
    })

    const res = runCustomStrategyBacktestPure({
      strategy: strat,
      symbol: 'TSLA',
      market: 'US',
      bars,
      commissionBps: 0,
      slippageBps: 0,
      stopLossPct: 5,
      takeProfitPct: 10,
      executionMode: 'next_open',
      locale: 'en'
    })

    expect(res.trades).toHaveLength(1)
    expect(res.trades[0]).toMatchObject({
      entryDate: bars[21].barDate,
      exitDate: bars[22].barDate,
      entryPrice: 100,
      exitPrice: 95,
      returnBps: -500,
      exitReason: 'stop_loss'
    })

    // Gap-down below stopLoss (open=88 < stopPrice=95) MUST fill at open=88, never 95!
    const gapSpecs = specs.map((s) => ({ ...s }))
    gapSpecs[22] = { open: 88, high: 91, low: 87, close: 89 }
    const gapBars = makeBarsFromSpecs(gapSpecs, { symbol: 'TSLA', market: 'US' })
    const gapRes = runCustomStrategyBacktestPure({
      strategy: strat,
      symbol: 'TSLA',
      market: 'US',
      bars: gapBars,
      commissionBps: 0,
      slippageBps: 0,
      stopLossPct: 5,
      executionMode: 'next_open',
      locale: 'en'
    })
    expect(gapRes.trades[0]).toMatchObject({
      entryPrice: 100,
      exitPrice: 88,
      returnBps: -1200,
      exitReason: 'stop_loss'
    })
  })

  it('triggers take-profit accurately and marks open positions at end_of_window', () => {
    const specs: BarSpec[] = []
    for (let i = 0; i < 20; i += 1) {
      specs.push({ open: 100, high: 100.5, low: 99.5, close: 100 })
    }
    // bar 20: signal bar -> close=106
    specs.push({ open: 100, high: 106.5, low: 99.8, close: 106 })
    // bar 21: next_open entry at 100
    specs.push({ open: 100, high: 103, low: 99, close: 102 })
    // bar 22: intraday rally hits +12% take-profit (high=114 >= 112)
    specs.push({ open: 103, high: 114, low: 102, close: 108 })
    // bars 23..29: quiet below trigger
    for (let i = 23; i < 30; i += 1) {
      specs.push({ open: 99, high: 100, low: 98, close: 99 })
    }
    // bar 30: second signal -> close=106
    specs.push({ open: 99, high: 106.5, low: 99, close: 106 })
    // bar 31: next_open entry at 105
    specs.push({ open: 105, high: 107, low: 104, close: 106 })
    // bar 32 (final bar): still open, closes at 110 -> end_of_window mark-to-market
    specs.push({ open: 106, high: 111, low: 105.5, close: 110 })

    const bars = makeBarsFromSpecs(specs, { symbol: 'NVDA', market: 'US' })
    const strat = makeCustomStrategy({
      strategyId: 'custom_tp_and_eow',
      minBars: 20,
      rules: [{ metric: 'close', operator: 'gt', value: 105, weight: 100 }],
      exitRules: [{ metric: 'close', operator: 'lt', value: 50, weight: 100 }]
    })

    const res = runCustomStrategyBacktestPure({
      strategy: strat,
      symbol: 'NVDA',
      market: 'US',
      bars,
      commissionBps: 0,
      slippageBps: 0,
      takeProfitPct: 12,
      executionMode: 'next_open',
      locale: 'en'
    })

    expect(res.trades).toHaveLength(2)
    expect(res.trades[0]).toMatchObject({
      entryDate: bars[21].barDate,
      exitDate: bars[22].barDate,
      entryPrice: 100,
      exitPrice: 112,
      returnBps: 1200,
      exitReason: 'take_profit'
    })
    expect(res.trades[1]).toMatchObject({
      entryDate: bars[31].barDate,
      exitDate: bars[32].barDate,
      entryPrice: 105,
      exitPrice: 110,
      returnBps: Math.round((110 / 105 - 1) * 10_000),
      exitReason: 'end_of_window'
    })
    // Compounded equity matches 1.12 * (110/105) = 1.17333 -> 117.3333 NAV
    expect(res.equityCurve[res.equityCurve.length - 1].strategyNav).toBeCloseTo(
      100 * 1.12 * (110 / 105),
      2
    )
    expect(res.summary.winRatePct).toBe(100)
    expect(res.summary.profitFactor).toBe(99.99)
  })

  it('classifies consistent IS and OOS performance in 70/30 walk-forward as low overfitRisk with clean bilingual verdicts', () => {
    const closes = Array.from(
      { length: 160 },
      (_, i) => 100 * Math.pow(1.0025, i) * (1 + 0.008 * Math.sin(i / 4))
    )
    const bars = makeBarsFromCloses(closes, { symbol: 'SPY', market: 'US' })
    const strat = makeCustomStrategy({
      strategyId: 'custom_wf_robust',
      minBars: 20,
      rules: [{ metric: 'ma5', operator: 'gt', compareMetric: 'ma20', weight: 100 }]
    })

    const enRes = runCustomStrategyBacktestPure({
      strategy: strat,
      symbol: 'SPY',
      market: 'US',
      bars,
      commissionBps: 5,
      slippageBps: 5,
      locale: 'en'
    })
    const zhRes = runCustomStrategyBacktestPure({
      strategy: strat,
      symbol: 'SPY',
      market: 'US',
      bars,
      commissionBps: 5,
      slippageBps: 5,
      locale: 'zh-CN'
    })

    const splitIdx = Math.floor(160 * 0.7) // 112
    expect(enRes.walkForward.splitDate).toBe(bars[splitIdx].barDate)
    expect(enRes.walkForward.inSample.barCount).toBe(112)
    expect(enRes.walkForward.outOfSample.barCount).toBe(48)
    expect(enRes.walkForward.inSample.returnBps).toBeGreaterThan(1000)
    expect(enRes.walkForward.outOfSample.returnBps).toBeGreaterThan(500)
    expect(enRes.walkForward.outOfSample.tradesCount).toBeGreaterThanOrEqual(1)
    expect(enRes.walkForward.overfitRisk).toBe('low')
    expect(enRes.walkForward.verdict).toMatch(/Low overfit risk/i)
    expect(HAN_RE.test(enRes.walkForward.verdict)).toBe(false)
    expect(EMOJI_RE.test(enRes.walkForward.verdict)).toBe(false)

    expect(zhRes.walkForward.overfitRisk).toBe('low')
    expect(zhRes.walkForward.verdict).toContain('过拟合风险较低')
    expect(EMOJI_RE.test(zhRes.walkForward.verdict)).toBe(false)
  })

  it('classifies strong IS rally followed by severe OOS collapse as high overfitRisk', () => {
    const splitIdx = Math.floor(160 * 0.7) // 112
    const closes = Array.from({ length: 160 }, (_, i) => {
      if (i <= splitIdx) {
        return 100 * Math.pow(1.0045, i)
      }
      const peak = 100 * Math.pow(1.0045, splitIdx)
      const step = i - splitIdx
      // Sharp choppy whipsaw decline so trend filter enters/holds into drawdown
      return peak * Math.pow(0.992, step) * (1 + 0.04 * Math.sin(step * 0.9))
    })
    const bars = makeBarsFromCloses(closes, { symbol: 'QQQ', market: 'US' })
    const strat = makeCustomStrategy({
      strategyId: 'custom_wf_overfit',
      minBars: 20,
      rules: [{ metric: 'close', operator: 'gt', value: 1, weight: 100 }],
      exitRules: [{ metric: 'close', operator: 'lt', value: 0.01, weight: 100 }]
    })

    const enRes = runCustomStrategyBacktestPure({
      strategy: strat,
      symbol: 'QQQ',
      market: 'US',
      bars,
      locale: 'en'
    })
    const zhRes = runCustomStrategyBacktestPure({
      strategy: strat,
      symbol: 'QQQ',
      market: 'US',
      bars,
      locale: 'zh-CN'
    })

    expect(enRes.walkForward.inSample.returnBps).toBeGreaterThan(1500)
    expect(enRes.walkForward.outOfSample.returnBps).toBeLessThan(-1000)
    expect(enRes.walkForward.outOfSample.maxDrawdownBps).toBeLessThan(-1200)
    expect(enRes.walkForward.overfitRisk).toBe('high')
    expect(enRes.walkForward.verdict).toMatch(/High overfit risk/i)
    expect(HAN_RE.test(enRes.walkForward.verdict)).toBe(false)
    expect(zhRes.walkForward.overfitRisk).toBe('high')
    expect(zhRes.walkForward.verdict).toContain('过拟合风险较高')
  })

  it('classifies moderate decay as moderate and short (<60 bar) or zero-trade runs as insufficient_sample', () => {
    // 1. Short 45-bar dataset -> main backtest runs (>= 30), but walk-forward is insufficient_sample (< 60)
    const shortCloses = Array.from({ length: 45 }, (_, i) => 100 + i * 0.4)
    const shortBars = makeBarsFromCloses(shortCloses, { symbol: '510300', market: 'CN_ETF' })
    const strat = makeCustomStrategy({
      strategyId: 'custom_wf_short_check',
      minBars: 20,
      rules: [{ metric: 'close', operator: 'gt', compareMetric: 'ma20', weight: 100 }]
    })
    const shortRes = runCustomStrategyBacktestPure({
      strategy: strat,
      symbol: '510300',
      market: 'CN_ETF',
      bars: shortBars,
      locale: 'en'
    })
    expect(shortRes.insufficientData).toBe(false)
    expect(shortRes.walkForward.overfitRisk).toBe('insufficient_sample')
    expect(shortRes.walkForward.verdict).toMatch(/Insufficient sample/i)

    // 2. Moderate OOS decay: strong steady IS (+0.3%/day) -> very soft flat-to-slightly-up OOS (+0.08%/day with noise)
    const splitIdx = Math.floor(150 * 0.7) // 105
    const modCloses = Array.from({ length: 150 }, (_, i) => {
      if (i <= splitIdx) {
        return 100 * Math.pow(1.003, i) * (1 + 0.008 * Math.sin(i / 3))
      }
      const peak = 100 * Math.pow(1.003, splitIdx)
      const step = i - splitIdx
      return peak * Math.pow(1.0008, step) * (1 + 0.025 * Math.sin(step / 2))
    })
    const modBars = makeBarsFromCloses(modCloses, { symbol: '510300', market: 'CN_ETF' })
    const alwaysHoldStrat = makeCustomStrategy({
      strategyId: 'custom_wf_moderate',
      minBars: 20,
      rules: [{ metric: 'close', operator: 'gt', value: 1, weight: 100 }],
      exitRules: [{ metric: 'close', operator: 'lt', value: 0.01, weight: 100 }]
    })
    const modRes = runCustomStrategyBacktestPure({
      strategy: alwaysHoldStrat,
      symbol: '510300',
      market: 'CN_ETF',
      bars: modBars,
      locale: 'en'
    })
    expect(modRes.walkForward.overfitRisk).toBe('moderate')
    expect(modRes.walkForward.verdict).toMatch(/Moderate overfit risk/i)
    expect(HAN_RE.test(modRes.walkForward.verdict)).toBe(false)
  })

  it('rejects insufficient history (< 30 confirmed bars or < strategy.minBars) gracefully without throwing or NaN', () => {
    const strat20 = makeCustomStrategy({ strategyId: 'custom_short_guard', minBars: 20 })
    const strat60 = makeCustomStrategy({ strategyId: 'custom_ma60_guard', minBars: 60 })

    // 0 bars
    const res0 = runCustomStrategyBacktestPure({
      strategy: strat20,
      symbol: 'AAPL',
      market: 'US',
      bars: [],
      locale: 'en'
    })
    expect(res0.insufficientData).toBe(true)
    expect(res0.insufficientDataReason).toMatch(/at least 30/i)
    expect(res0.equityCurve).toEqual([])
    expect(res0.trades).toEqual([])
    expect(res0.walkForward.overfitRisk).toBe('insufficient_sample')
    assertAllNumbersFinite(res0)

    // 29 confirmed + 5 provisional = STILL < 30 confirmed -> MUST reject!
    const bars29Plus5Prov = makeBarsFromCloses(
      Array.from({ length: 34 }, (_, i) => 100 + i),
      {
        symbol: 'AAPL',
        market: 'US',
        barStatuses: Array.from({ length: 34 }, (_, i) => (i < 29 ? 'confirmed' : 'provisional'))
      }
    )
    const res29 = runCustomStrategyBacktestPure({
      strategy: strat20,
      symbol: 'AAPL',
      market: 'US',
      bars: bars29Plus5Prov,
      locale: 'zh-CN'
    })
    expect(res29.insufficientData).toBe(true)
    expect(res29.barCount).toBe(29)
    expect(res29.insufficientDataReason).toContain('30')
    expect(EMOJI_RE.test(res29.insufficientDataReason!)).toBe(false)
    assertAllNumbersFinite(res29)

    // 45 confirmed bars with minBars=60 strategy -> graceful insufficientData
    const bars45 = makeBarsFromCloses(Array.from({ length: 45 }, (_, i) => 100 + i * 0.2))
    const res45 = runCustomStrategyBacktestPure({
      strategy: strat60,
      symbol: 'AAPL',
      market: 'US',
      bars: bars45,
      locale: 'en'
    })
    expect(res45.insufficientData).toBe(true)
    expect(res45.insufficientDataReason).toMatch(/at least 60/i)
    assertAllNumbersFinite(res45)
  })

  it('never fabricates fundamental or volume signals when underlying data is missing, and evaluates fundamentals when supplied', () => {
    const closes = Array.from({ length: 80 }, (_, i) => 100 + i * 0.25)
    const noVolBars = makeBarsFromCloses(closes, {
      symbol: '600519',
      market: 'CN_A',
      volume: null
    })

    // 1. growth_quality without PIT fundamentals -> strict P0-03 refusal, 0 trades, warns about missing metrics
    const growthStrat = resolveBacktestableDeclarativeStrategy('growth_quality')!
    const growthNoFund = runCustomStrategyBacktestPure({
      strategy: growthStrat,
      symbol: '600519',
      market: 'CN_A',
      bars: noVolBars,
      locale: 'en'
    })
    expect(growthNoFund.insufficientData).toBe(true)
    expect(growthNoFund.blockedReason).toBe('missing_point_in_time_fundamentals')
    expect(growthNoFund.trades).toHaveLength(0)
    expect(growthNoFund.summary.totalReturnBps).toBe(0)
    expect(growthNoFund.warnings.some((w) => /roe_pct/i.test(w) && /pe_ttm/i.test(w))).toBe(true)

    // 2. volume_breakout with null volumes -> 0 fabricated trades
    const volBreakout = resolveBacktestableDeclarativeStrategy('volume_breakout')!
    const volNoData = runCustomStrategyBacktestPure({
      strategy: volBreakout,
      symbol: '600519',
      market: 'CN_A',
      bars: noVolBars,
      locale: 'en'
    })
    expect(volNoData.trades).toHaveLength(0)
    expect(volNoData.warnings.some((w) => /volume_ratio_20d/i.test(w))).toBe(true)

    // 3. low_vol_dividend WITH explicit static_fundamental_scenario enters during low-vol and exits when volatility spikes > 30%
    const lowThenHighVolCloses: number[] = []
    for (let i = 0; i < 45; i += 1) {
      lowThenHighVolCloses.push(100 + i * 0.1 + (i % 2 === 0 ? 0.15 : -0.15))
    }
    for (let i = 45; i < 85; i += 1) {
      lowThenHighVolCloses.push(105 * (i % 2 === 0 ? 1.045 : 0.955))
    }
    const volRegimeBars = makeBarsFromCloses(lowThenHighVolCloses, {
      symbol: '600900',
      market: 'CN_A'
    })
    const fundamentals: FundamentalsSnapshotRecord = {
      symbol: '600900',
      market: 'CN_A',
      name: 'Yangtze Power',
      currency: 'CNY',
      peTtm: 15.2,
      pbRatio: 2.8,
      dividendYieldPct: 4.2,
      roePct: 16.5,
      totalMarketCap: 600_000_000_000,
      floatMarketCap: 600_000_000_000,
      valuationBand: 'fair',
      source: 'test',
      offlineFallback: false,
      fetchedAt: '2026-12-14T08:00:00.000Z'
    }
    const lowVolDiv = resolveBacktestableDeclarativeStrategy('low_vol_dividend')!
    const divRes = runCustomStrategyBacktestPure({
      strategy: lowVolDiv,
      symbol: '600900',
      market: 'CN_A',
      bars: volRegimeBars,
      fundamentals,
      simulationMode: 'static_fundamental_scenario',
      locale: 'en'
    })
    expect(divRes.isStaticScenarioSimulation).toBe(true)
    expect(divRes.trades.length).toBeGreaterThanOrEqual(1)
    expect(divRes.trades.some((t) => t.exitReason === 'strategy_exit')).toBe(true)
  })

  it('round-trips a custom strategy (with explicit exitRules) through JSON & YAML into identical backtest results', () => {
    const original = customStrategyDefinitionSchema.parse({
      strategyId: 'custom_json_yaml_bt',
      nameEn: 'Momentum Breakout & Drawdown Guard',
      nameZh: '动量突破与回撤守护策略',
      category: 'breakout',
      minBars: 25,
      requiresFundamentals: false,
      enabled: true,
      descriptionEn: 'Enters when MACD histogram turns positive above MA20 and exits on MA5/MA20 cross below.',
      descriptionZh: '当 MACD 柱体转正且收盘位于 MA20 上方时入场，MA5 下穿 MA20 时离场。',
      invalidationEn: 'Invalidated if MA5 crosses below MA20 or drawdown exceeds 8%.',
      invalidationZh: '若 MA5 下穿 MA20 或回撤超过 8% 则策略失效。',
      ruleCombinator: 'all',
      rules: [
        { metric: 'close', operator: 'gt', compareMetric: 'ma20', weight: 50 },
        { metric: 'macd_hist', operator: 'gt', value: 0, weight: 50 }
      ],
      exitRuleCombinator: 'any',
      exitRules: [
        { metric: 'ma5', operator: 'cross_below', compareMetric: 'ma20', weight: 60 },
        { metric: 'drawdown_60d_pct', operator: 'lte', value: -8, weight: 40 }
      ],
      version: 2,
      tags: ['momentum', 'backtest']
    })

    const jsonDoc = serializeStrategiesToJson([original])
    const yamlDoc = serializeStrategiesToYaml([original])
    const fromJson = parseCustomStrategyDocument(jsonDoc)
    const fromYaml = parseCustomStrategyDocument(yamlDoc)

    expect(fromJson.ok).toBe(true)
    expect(fromYaml.ok).toBe(true)
    if (!fromJson.ok || !fromYaml.ok) return

    expect(fromJson.strategies[0]).toEqual(original)
    expect(fromYaml.strategies[0]).toEqual(original)

    const resolvedJson = resolveBacktestableDeclarativeStrategy(
      'custom_json_yaml_bt',
      fromJson.strategies
    )!
    const resolvedYaml = resolveBacktestableDeclarativeStrategy(
      'custom_json_yaml_bt',
      fromYaml.strategies
    )!

    const closes = Array.from({ length: 120 }, (_, i) => 100 + i * 0.22 + Math.sin(i / 7) * 9)
    const bars = makeBarsFromCloses(closes, { symbol: 'QQQ', market: 'US' })

    const btJson = runCustomStrategyBacktestPure({
      strategy: resolvedJson,
      symbol: 'QQQ',
      market: 'US',
      bars,
      commissionBps: 5,
      slippageBps: 5,
      stopLossPct: 7,
      takeProfitPct: 18,
      locale: 'en',
      nowIso: '2026-12-14T10:00:00.000Z'
    })
    const btYaml = runCustomStrategyBacktestPure({
      strategy: resolvedYaml,
      symbol: 'QQQ',
      market: 'US',
      bars,
      commissionBps: 5,
      slippageBps: 5,
      stopLossPct: 7,
      takeProfitPct: 18,
      locale: 'en',
      nowIso: '2026-12-14T10:00:00.000Z'
    })

    expect(btYaml).toEqual(btJson)
    expect(btJson.insufficientData).toBe(false)
    expect(btJson.trades.length).toBeGreaterThanOrEqual(1)
    assertAllNumbersFinite(btJson)
  })

  it('aligns external benchmarkBars to 100.0, reports split-like jump warnings, and obeys bilingual & zero-Emoji hygiene', () => {
    const closes = Array.from({ length: 80 }, (_, i) => (i < 45 ? 100 + i * 0.3 : 56 + (i - 45) * 0.4))
    const benchCloses = Array.from({ length: 80 }, (_, i) => 400 + i * 0.5)
    const bars = makeBarsFromCloses(closes, { symbol: 'NVDA', market: 'US' })
    const benchBars = makeBarsFromCloses(benchCloses, { symbol: '^GSPC', market: 'US' })

    const strat = makeCustomStrategy({
      strategyId: 'custom_bench_hygiene',
      minBars: 20,
      rules: [{ metric: 'ma5', operator: 'gt', compareMetric: 'ma20', weight: 100 }]
    })

    const enRes = runCustomStrategyBacktestPure({
      strategy: strat,
      symbol: 'NVDA',
      market: 'US',
      bars,
      benchmarkBars: benchBars,
      locale: 'en'
    })
    const zhRes = runCustomStrategyBacktestPure({
      strategy: strat,
      symbol: 'NVDA',
      market: 'US',
      bars,
      benchmarkBars: benchBars,
      locale: 'zh-CN'
    })

    expect(enRes.equityCurve[0].benchmarkNav).toBe(100)
    expect(enRes.summary.benchmarkReturnBps).toBe(
      Math.round((benchCloses[79] / benchCloses[0] - 1) * 10_000)
    )
    expect(enRes.summary.excessReturnBps).toBe(
      enRes.summary.totalReturnBps - enRes.summary.benchmarkReturnBps
    )
    expect(enRes.summary.maxDrawdownBps).toBeLessThanOrEqual(0)
    expect(enRes.summary.exposurePct).toBeGreaterThanOrEqual(0)
    expect(enRes.summary.exposurePct).toBeLessThanOrEqual(100)
    expect(enRes.warnings.some((w) => /split-like|QFQ/i.test(w))).toBe(true)
    expect(zhRes.warnings.some((w) => w.includes('除权跳变'))).toBe(true)

    const enAllText = [
      enRes.strategyName,
      enRes.disclaimer,
      enRes.walkForward.verdict,
      ...enRes.warnings
    ].join(' ')
    expect(HAN_RE.test(enAllText)).toBe(false)
    expect(EMOJI_RE.test(enAllText)).toBe(false)

    const zhAllText = [
      zhRes.strategyName,
      zhRes.disclaimer,
      zhRes.walkForward.verdict,
      ...zhRes.warnings
    ].join(' ')
    expect(EMOJI_RE.test(zhAllText)).toBe(false)
  })

  it('tracks multi-trade summary metrics (profitFactor, winRatePct, avgHoldingDays, exposurePct) accurately across winning and losing trades', () => {
    // Construct 2 full cycles: 1 winning trade (+15%) and 1 losing trade (-10%)
    const specs: BarSpec[] = []
    // Warmup 20 flat bars at 100
    for (let i = 0; i < 20; i += 1) specs.push({ open: 100, high: 100.2, low: 99.8, close: 100 })
    // Cycle 1 entry signal bar 20 (close=106 > 105)
    specs.push({ open: 100, high: 106.5, low: 99.8, close: 106 })
    // Bar 21: enter at open=100, hold 5 bars
    specs.push({ open: 100, high: 105, low: 99.5, close: 104 })
    specs.push({ open: 104, high: 109, low: 103.5, close: 108 })
    specs.push({ open: 108, high: 112, low: 107.5, close: 111 })
    specs.push({ open: 111, high: 115, low: 110.5, close: 114 })
    // Bar 25: exit signal bar (close=94 < 95)
    specs.push({ open: 114, high: 114.5, low: 93.5, close: 94 })
    // Bar 26: exit at open=115 (+1500 bps winner, holdingDays = 5)
    specs.push({ open: 115, high: 115.5, low: 95, close: 96 })
    // Cool-down bars 27..30
    for (let i = 27; i < 31; i += 1) specs.push({ open: 97, high: 98, low: 96, close: 97 })
    // Cycle 2 entry signal bar 31 (close=106 > 105)
    specs.push({ open: 98, high: 106.5, low: 97.5, close: 106 })
    // Bar 32: enter at open=100, hold 3 bars
    specs.push({ open: 100, high: 101, low: 98, close: 99 })
    specs.push({ open: 99, high: 100, low: 96, close: 97 })
    // Bar 34: exit signal bar (close=94 < 95)
    specs.push({ open: 97, high: 97.5, low: 93.5, close: 94 })
    // Bar 35: exit at open=90 (-1000 bps loser, holdingDays = 3)
    specs.push({ open: 90, high: 91, low: 89, close: 90 })
    // Tail bars 36..39 flat out of position
    for (let i = 36; i < 40; i += 1) specs.push({ open: 90, high: 91, low: 89, close: 90 })

    const bars = makeBarsFromSpecs(specs, { symbol: 'AMD', market: 'US' })
    const strat = makeCustomStrategy({
      strategyId: 'custom_two_trades_pf',
      minBars: 20,
      rules: [{ metric: 'close', operator: 'gt', value: 105, weight: 100 }],
      exitRules: [{ metric: 'close', operator: 'lt', value: 95, weight: 100 }]
    })

    const res = runCustomStrategyBacktestPure({
      strategy: strat,
      symbol: 'AMD',
      market: 'US',
      bars,
      initialCapitalMinor: 100_000_00,
      commissionBps: 0,
      slippageBps: 0,
      executionMode: 'next_open',
      locale: 'en'
    })

    expect(res.trades).toHaveLength(2)
    expect(res.trades[0].returnBps).toBe(1500)
    expect(res.trades[0].holdingDays).toBe(5)
    expect(res.trades[1].returnBps).toBe(-1000)
    expect(res.trades[1].holdingDays).toBe(3)

    expect(res.summary.tradesCount).toBe(2)
    expect(res.summary.winRatePct).toBe(50)
    expect(res.summary.avgHoldingDays).toBe(4)
    // Trade 1 profit = +15,000; Trade 2 loss = 10% of 115,000 = -11,500 -> PF = 15000 / 11500 = 1.30
    expect(res.summary.profitFactor).toBeCloseTo(15_000 / 11_500, 2)
    // Total compounded return: 1.15 * 0.90 = 1.035 -> +350 bps
    expect(res.summary.totalReturnBps).toBe(350)
    // Held on bars 21..25 (5 bars) + bars 32..34 (3 bars) = 8 / 40 = 20%
    expect(res.summary.exposurePct).toBe(20)
  })

  it('executes built-in ma_golden_cross and turtle_donchian adapters cleanly through entry and strategy_exit cycles', () => {
    // Construct a 110-bar cycle: steady 60-bar uptrend (MA20 >= MA60), mild pullback so MA5 dips below MA20,
    // fresh rally triggering MA5 cross_above MA20, followed by reversal triggering MA5 cross_below MA20.
    const closes: number[] = []
    for (let i = 0; i < 60; i += 1) closes.push(80 + i * 0.5) // 80 -> 109.5 (MA20 > MA60)
    for (let i = 0; i < 10; i += 1) closes.push(108 - i * 0.9) // pullback to 99.9 (MA5 dips below MA20)
    for (let i = 0; i < 20; i += 1) closes.push(102 + i * 1.4) // strong rally (MA5 crosses above MA20 + 20D breakout!)
    for (let i = 0; i < 20; i += 1) closes.push(128 - i * 2.0) // reversal breakdown (MA5 crosses below MA20 + < 10D low!)

    const bars = makeBarsFromCloses(closes, { symbol: '510300', market: 'CN_ETF' })

    const goldenCross = resolveBacktestableDeclarativeStrategy('ma_golden_cross')!
    const goldenRes = runCustomStrategyBacktestPure({
      strategy: goldenCross,
      symbol: '510300',
      market: 'CN_ETF',
      bars,
      locale: 'en'
    })
    expect(goldenRes.insufficientData).toBe(false)
    expect(goldenRes.trades.length).toBeGreaterThanOrEqual(1)
    expect(goldenRes.trades.some((t) => t.exitReason === 'strategy_exit')).toBe(true)

    const turtle = resolveBacktestableDeclarativeStrategy('turtle_donchian')!
    const turtleRes = runCustomStrategyBacktestPure({
      strategy: turtle,
      symbol: '510300',
      market: 'CN_ETF',
      bars,
      locale: 'en'
    })
    expect(turtleRes.insufficientData).toBe(false)
    expect(turtleRes.trades.length).toBeGreaterThanOrEqual(1)
    expect(turtleRes.trades.some((t) => t.exitReason === 'strategy_exit')).toBe(true)
    assertAllNumbersFinite(goldenRes)
    assertAllNumbersFinite(turtleRes)
  })
})
