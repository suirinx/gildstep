import { describe, expect, it } from 'vitest'
import type {
  AccountRecord,
  AssetRecord,
  BenchmarkDefinitionRecord,
  BenchmarkPointRecord,
  ComputedPosition,
  LedgerEventWithEntries,
  TwrPoint
} from '@shared/types/domain'
import { CURRENT_SCHEMA_VERSION } from '@shared/types/domain'
import {
  createBlendBenchmarkSchema,
  importBenchmarkPointsSchema
} from '@shared/schemas/ipc'
import {
  BUILTIN_BENCHMARK_DEFINITIONS,
  computeAccountToClassSankey,
  computeBenchmarkComparison,
  computeBuyAndHoldShadow,
  computeHoldingContributions,
  computeMonthlyHeatmap,
  computeRiskMetrics,
  computeStaticXrayAndFeeDrag,
  computeUnderwaterDrawdown,
  type HoldingContributionDailySlice,
  type SankeyCashBalanceInput
} from '@shared/engine/analytics'
import { PRICE_SCALE, toMinorUnits, toScaledPrice, toScaledQty } from '@shared/engine/money'

function makeTwrPoint(
  snapshotDate: string,
  navUnit: number | null,
  dailyReturn: number | null,
  breakReason: string | null = null,
  bodExternalCashflowBaseMinor = 0
): TwrPoint {
  return {
    snapshotDate,
    totalAssetsBaseMinor: navUnit !== null ? Math.round(navUnit * 100_000) : 0,
    netWorthBaseMinor: navUnit !== null ? Math.round(navUnit * 100_000) : 0,
    bodExternalCashflowBaseMinor,
    dailyReturn,
    navUnit,
    breakReason
  }
}

function makeBenchPoint(
  benchmarkId: string,
  pointDate: string,
  level: number,
  currency: BenchmarkPointRecord['currency'] = 'CNY'
): BenchmarkPointRecord {
  return {
    benchmarkId,
    pointDate,
    valueScaled: Math.round(level * PRICE_SCALE),
    currency,
    source: 'test',
    isManual: false,
    firstAvailableAt: `${pointDate}T16:00:00.000Z`
  }
}

function makeAsset(overrides: Partial<AssetRecord> & { id: string; symbol: string }): AssetRecord {
  return {
    id: overrides.id,
    symbol: overrides.symbol,
    market: overrides.market ?? 'CN_A',
    assetClass: overrides.assetClass ?? 'equity_cn',
    name: overrides.name ?? overrides.symbol,
    currency: overrides.currency ?? 'CNY',
    priceUnit: overrides.priceUnit ?? 'share',
    quoteMode: overrides.quoteMode ?? 'auto',
    trackingMode: overrides.trackingMode ?? 'ledger',
    lotSizeScaled: overrides.lotSizeScaled ?? toScaledQty(100),
    allowFractional: overrides.allowFractional ?? false,
    minTradeMinor: overrides.minTradeMinor ?? 0,
    defaultFeeBps: overrides.defaultFeeBps ?? 3,
    includeInInvestment: overrides.includeInInvestment ?? true,
    accountId: overrides.accountId ?? 'acc-1',
    groupId: overrides.groupId ?? 'grp-main',
    instrumentId: overrides.instrumentId ?? null,
    metadataJson: overrides.metadataJson ?? null,
    archived: overrides.archived ?? false
  }
}

function makePosition(
  asset: AssetRecord,
  marketValueBaseMinor: number | null,
  overrides?: Partial<ComputedPosition>
): ComputedPosition {
  return {
    assetId: asset.id,
    asset,
    accountId: asset.accountId,
    effectiveGroupId: asset.groupId ?? 'grp-main',
    includeInInvestment: asset.includeInInvestment,
    quantityScaled: overrides?.quantityScaled ?? toScaledQty(100),
    pendingBuyAmountMinor: overrides?.pendingBuyAmountMinor ?? 0,
    avgCostUnitPriceScaled: overrides?.avgCostUnitPriceScaled ?? toScaledPrice(10),
    costBasisMinor: overrides?.costBasisMinor ?? (marketValueBaseMinor ?? 0),
    costBasisBaseMinor: overrides?.costBasisBaseMinor ?? (marketValueBaseMinor ?? 0),
    marketPriceScaled: overrides?.marketPriceScaled ?? toScaledPrice(10),
    priceSource: overrides?.priceSource ?? 'test',
    priceUnit: asset.priceUnit,
    quoteAt: overrides?.quoteAt !== undefined ? overrides.quoteAt : '2026-06-10T15:00:00.000Z',
    navDate: overrides?.navDate ?? null,
    isManualOverride: overrides?.isManualOverride ?? false,
    marketValueMinor: overrides?.marketValueMinor ?? marketValueBaseMinor,
    marketValueBaseMinor,
    fxRateToBaseMicros: overrides?.fxRateToBaseMicros ?? 1_000_000,
    missingPrice: overrides?.missingPrice ?? false,
    missingFx: overrides?.missingFx ?? false,
    pricePnlBaseMinor: 0,
    fxPnlBaseMinor: 0,
    dividendBaseMinor: 0,
    uncapitalizedFeeBaseMinor: 0,
    realizedPnlBaseMinor: 0,
    unrealizedPnlBaseMinor: 0,
    totalNetPnlBaseMinor: 0,
    returnRatio: 0
  }
}

describe('Schema v4 Built-in Benchmarks & Zod Contracts', () => {
  it('keeps CURRENT_SCHEMA_VERSION at canonical v1 and exposes all 10 built-in benchmarks', () => {
    expect(CURRENT_SCHEMA_VERSION).toBe(1)
    expect(BUILTIN_BENCHMARK_DEFINITIONS).toHaveLength(10)
    const ids = BUILTIN_BENCHMARK_DEFINITIONS.map((b) => b.id)
    expect(ids).toEqual([
      'bm-csi300',
      'bm-csidiv',
      'bm-sp500',
      'bm-ndx100',
      'bm-hsi',
      'bm-n225',
      'bm-kospi',
      'bm-gold-cn',
      'bm-gold-intl',
      'bm-cpi-cn'
    ])

    const n225 = BUILTIN_BENCHMARK_DEFINITIONS.find((b) => b.id === 'bm-n225')!
    const kospi = BUILTIN_BENCHMARK_DEFINITIONS.find((b) => b.id === 'bm-kospi')!
    expect(n225.symbol).toBe('^N225')
    expect(n225.market).toBe('JP')
    expect(n225.currency).toBe('JPY')
    expect(n225.providerSource).toBe('yahoo_v8')
    expect(kospi.symbol).toBe('^KS11')
    expect(kospi.market).toBe('KR')
    expect(kospi.currency).toBe('KRW')
    expect(kospi.providerSource).toBe('yahoo_v8')

    const goldCn = BUILTIN_BENCHMARK_DEFINITIONS.find((b) => b.id === 'bm-gold-cn')!
    const goldIntl = BUILTIN_BENCHMARK_DEFINITIONS.find((b) => b.id === 'bm-gold-intl')!
    const cpi = BUILTIN_BENCHMARK_DEFINITIONS.find((b) => b.id === 'bm-cpi-cn')!
    expect(goldCn.currency).toBe('CNY')
    expect(goldCn.priceUnit).toBe('gram')
    expect(goldIntl.currency).toBe('USD')
    expect(goldIntl.priceUnit).toBe('oz')
    expect(cpi.kind).toBe('cpi_monthly')
  })

  it('strictly validates custom blend weights sum === 10000 bps in createBlendBenchmarkSchema', () => {
    const valid = createBlendBenchmarkSchema.safeParse({
      name: '股债60/40',
      currency: 'CNY',
      rebalanceFreq: 'quarterly',
      components: [
        { benchmarkId: 'bm-csi300', weightBps: 6000 },
        { benchmarkId: 'bm-gold-cn', weightBps: 4000 }
      ]
    })
    expect(valid.success).toBe(true)

    const badSum = createBlendBenchmarkSchema.safeParse({
      name: '无效权重',
      currency: 'CNY',
      rebalanceFreq: 'monthly',
      components: [
        { benchmarkId: 'bm-csi300', weightBps: 6000 },
        { benchmarkId: 'bm-gold-cn', weightBps: 3999 }
      ]
    })
    expect(badSum.success).toBe(false)

    const dupComp = createBlendBenchmarkSchema.safeParse({
      name: '重复成分',
      currency: 'CNY',
      rebalanceFreq: 'none',
      components: [
        { benchmarkId: 'bm-csi300', weightBps: 5000 },
        { benchmarkId: 'bm-csi300', weightBps: 5000 }
      ]
    })
    expect(dupComp.success).toBe(false)

    const importOk = importBenchmarkPointsSchema.safeParse({
      benchmarkId: 'bm-cpi-cn',
      points: [{ pointDate: '2026-01-31', valueScaled: 100_000_000 }]
    })
    expect(importOk.success).toBe(true)
  })
})

describe('1. Benchmark Comparison (Alignment, Missing Gaps, Custom Blend & CPI)', () => {
  const csi300 = BUILTIN_BENCHMARK_DEFINITIONS.find((b) => b.id === 'bm-csi300')!
  const cpiCn = BUILTIN_BENCHMARK_DEFINITIONS.find((b) => b.id === 'bm-cpi-cn')!

  it('aligns from commonStartDate, normalizes both NAVs to 1.0, and leaves explicit nulls on missing dates', () => {
    const twrPoints: TwrPoint[] = [
      makeTwrPoint('2026-01-01', 1.0, null), // benchmark doesn't start until 01-02
      makeTwrPoint('2026-01-02', 1.2, 0.2),
      makeTwrPoint('2026-01-03', 1.26, 0.05), // benchmark missing here -> must NOT fabricate 0%
      makeTwrPoint('2026-01-04', 1.32, 1.32 / 1.26 - 1)
    ]
    const benchPoints: BenchmarkPointRecord[] = [
      makeBenchPoint('bm-csi300', '2026-01-02', 4000),
      // 2026-01-03 intentionally missing
      makeBenchPoint('bm-csi300', '2026-01-04', 4200) // +5% vs 01-02
    ]

    const res = computeBenchmarkComparison({
      benchmark: csi300,
      twrPoints,
      benchmarkPoints: benchPoints
    })

    expect(res.status).toBe('ok')
    expect(res.commonStartDate).toBe('2026-01-02')
    expect(res.missingDates).toEqual(['2026-01-03'])
    expect(res.points).toHaveLength(3)

    // Day 0 of overlap (01-02) normalized to 1.000
    expect(res.points[0].portfolioNav).toBeCloseTo(1.0, 10)
    expect(res.points[0].benchmarkNav).toBeCloseTo(1.0, 10)
    expect(res.points[0].excessBps).toBe(0)

    // Missing benchmark date (01-03) explicitly null (not fabricated 0%!)
    expect(res.points[1].benchmarkNav).toBeNull()
    expect(res.points[1].excessBps).toBeNull()
    expect(res.points[1].gapReason).toBe('missing_benchmark_data')

    // End date (01-04): portfolio 1.32/1.2 = 1.10 (+10%), benchmark 4200/4000 = 1.05 (+5%)
    expect(res.portfolioTotalReturn).toBeCloseTo(0.1, 10)
    expect(res.benchmarkTotalReturn).toBeCloseTo(0.05, 10)
    expect(res.alpha).toBeCloseTo(0.05, 10)
    expect(res.points[2].excessBps).toBe(500)
  })

  it('computes custom blend accurately and differentiates none vs monthly rebalancing', () => {
    const twrPoints: TwrPoint[] = [
      makeTwrPoint('2026-01-31', 1.0, null),
      makeTwrPoint('2026-02-28', 1.2, 0.2),
      makeTwrPoint('2026-03-31', 1.2, 0.0)
    ]

    // Component A: 100 -> 200 -> 100; Component B: 100 -> 100 -> 100
    // 50/50 weights:
    //   rebalance='none':    Feb = 0.5*2 + 0.5*1 = 1.5; Mar = 0.5*1 + 0.5*1 = 1.000
    //   rebalance='monthly': Feb = 1.5 (rebalanced to 0.75 A / 0.75 B);
    //                        Mar = 0.75*(100/200) + 0.75*(100/100) = 0.375 + 0.75 = 1.125!
    const compPoints = {
      'bm-a': [
        makeBenchPoint('bm-a', '2026-01-31', 100),
        makeBenchPoint('bm-a', '2026-02-28', 200),
        makeBenchPoint('bm-a', '2026-03-31', 100)
      ],
      'bm-b': [
        makeBenchPoint('bm-b', '2026-01-31', 100),
        makeBenchPoint('bm-b', '2026-02-28', 100),
        makeBenchPoint('bm-b', '2026-03-31', 100)
      ]
    }

    const baseBlend: BenchmarkDefinitionRecord = {
      id: 'bm-blend-1',
      code: 'BLEND_50_50',
      name: '50/50 复合基准',
      kind: 'custom_blend',
      currency: 'CNY',
      priceUnit: 'share',
      symbol: null,
      market: null,
      providerSource: 'custom_blend',
      licenseNote: '自定义复合基准',
      blendComponentsJson: JSON.stringify([
        { benchmarkId: 'bm-a', weightBps: 5000 },
        { benchmarkId: 'bm-b', weightBps: 5000 }
      ]),
      rebalanceFreq: 'none',
      isBuiltin: false,
      active: true,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z'
    }

    const noRebal = computeBenchmarkComparison({
      benchmark: { ...baseBlend, rebalanceFreq: 'none' },
      twrPoints,
      componentPointsByBenchmarkId: compPoints
    })
    expect(noRebal.status).toBe('ok')
    expect(noRebal.points[1].benchmarkNav).toBeCloseTo(1.5, 10)
    expect(noRebal.points[2].benchmarkNav).toBeCloseTo(1.0, 10)
    expect(noRebal.benchmarkTotalReturn).toBeCloseTo(0.0, 10)

    const monthlyRebal = computeBenchmarkComparison({
      benchmark: { ...baseBlend, rebalanceFreq: 'monthly' },
      twrPoints,
      componentPointsByBenchmarkId: compPoints
    })
    expect(monthlyRebal.status).toBe('ok')
    expect(monthlyRebal.points[1].benchmarkNav).toBeCloseTo(1.5, 10)
    expect(monthlyRebal.points[2].benchmarkNav).toBeCloseTo(1.125, 10)
    expect(monthlyRebal.benchmarkTotalReturn).toBeCloseTo(0.125, 10)
  })

  it('steps CPI monthly purchasing power index cleanly by YYYY-MM and flags missing months', () => {
    const twrPoints: TwrPoint[] = [
      makeTwrPoint('2026-01-15', 1.0, null),
      makeTwrPoint('2026-01-31', 1.02, 0.02),
      makeTwrPoint('2026-02-28', 1.05, 1.05 / 1.02 - 1),
      makeTwrPoint('2026-03-31', 1.08, 1.08 / 1.05 - 1) // March CPI missing!
    ]
    // Stored as purchasing power index levels (base 100.00 -> 100.50 = +0.50% MoM)
    const cpiPoints: BenchmarkPointRecord[] = [
      makeBenchPoint('bm-cpi-cn', '2026-01-31', 100.0),
      makeBenchPoint('bm-cpi-cn', '2026-02-28', 100.5)
    ]

    const res = computeBenchmarkComparison({
      benchmark: cpiCn,
      twrPoints,
      benchmarkPoints: cpiPoints
    })

    expect(res.status).toBe('ok')
    expect(res.commonStartDate).toBe('2026-01-15')
    // Both Jan dates share Jan CPI level 100.0 => benchmarkNav = 1.0
    expect(res.points[0].benchmarkNav).toBeCloseTo(1.0, 10)
    expect(res.points[1].benchmarkNav).toBeCloseTo(1.0, 10)
    // Feb steps cleanly to 100.5 / 100.0 = 1.005 (+0.5%)
    expect(res.points[2].benchmarkNav).toBeCloseTo(1.005, 10)
    // March CPI not published -> explicit null gap, NOT 0%
    expect(res.points[3].benchmarkNav).toBeNull()
    expect(res.points[3].gapReason).toBe('missing_cpi_month')
    expect(res.missingDates).toEqual(['2026-03-31'])
    // Total return computed up to last valid overlapping date (2026-02-28)
    expect(res.benchmarkTotalReturn).toBeCloseTo(0.005, 10)
    expect(res.portfolioTotalReturn).toBeCloseTo(0.05, 10)
  })
})

describe('2. Buy-and-Hold Counterfactual Shadow Engine', () => {
  it('canonical sanity check: initial 100 + BOD external inflow 100 -> ending 220 yields exact +10.00%', () => {
    // Initial: 10 shares @ 10.00 CNY = 100.00 CNY (10,000 minor)
    // Day 1: BOD inflow +100.00 CNY (+10,000 minor) -> shadow scales to 20 shares; price rises 10 -> 11 => ending 220.00 CNY
    // Actual portfolio also had 100 + 100 BOD -> 220 => actualNav = 1.10
    const res = computeBuyAndHoldShadow({
      baseCurrency: 'CNY',
      initialHoldings: [
        {
          instrumentId: 'inst-a',
          symbol: '600519',
          currency: 'CNY',
          quantityScaled: toScaledQty(10)
        }
      ],
      initialCash: [],
      days: [
        {
          date: '2026-01-01',
          actualNav: 1.0,
          bodExternalCashflowBaseMinor: 0,
          pricesByInstrumentId: { 'inst-a': toScaledPrice(10) },
          fxToBaseByCurrency: { CNY: 1_000_000 }
        },
        {
          date: '2026-01-02',
          actualNav: 1.1,
          bodExternalCashflowBaseMinor: toMinorUnits(100, 'CNY'),
          pricesByInstrumentId: { 'inst-a': toScaledPrice(11) },
          fxToBaseByCurrency: { CNY: 1_000_000 }
        }
      ]
    })

    expect(res.status).toBe('ok')
    expect(res.frozenHoldingsCount).toBe(1)
    expect(res.actualTotalReturn).toBeCloseTo(0.1, 10)
    expect(res.shadowTotalReturn).toBeCloseTo(0.1, 10)
    expect(res.timingAlpha).toBeCloseTo(0, 10)
    expect(res.points[1].alphaBps).toBe(0)
  })

  it('keeps valuing sold-out real holdings in shadow and handles SPLIT + cash DIVIDEND accurately', () => {
    // Day 0: 10 shares of inst-a @ 100 CNY (1000 CNY) + 0 cash.
    // Suppose investor sold inst-a early in real portfolio so actual NAV stayed flat at 1.05.
    // Meanwhile in shadow:
    //   Day 1: 2:1 SPLIT (qty 10 -> 20), price becomes 60 (effective +20% vs 50 post-split => value 1200, NAV 1.20)
    //   Day 2: Cash DIVIDEND of 2.00 CNY/share on 20 shares = +40 CNY cash; price stays 60 => 1200 + 40 = 1240, NAV 1.24
    const res = computeBuyAndHoldShadow({
      baseCurrency: 'CNY',
      initialHoldings: [
        {
          instrumentId: 'inst-a',
          symbol: 'AAPL',
          currency: 'CNY',
          quantityScaled: toScaledQty(10)
        }
      ],
      initialCash: [],
      corporateActions: [
        {
          date: '2026-01-02',
          instrumentId: 'inst-a',
          type: 'SPLIT',
          splitRatioMicros: 2_000_000
        },
        {
          date: '2026-01-03',
          instrumentId: 'inst-a',
          type: 'DIVIDEND',
          dividendPerUnitScaled: toScaledPrice(2),
          currency: 'CNY'
        }
      ],
      days: [
        {
          date: '2026-01-01',
          actualNav: 1.0,
          bodExternalCashflowBaseMinor: 0,
          pricesByInstrumentId: { 'inst-a': toScaledPrice(100) },
          fxToBaseByCurrency: {}
        },
        {
          date: '2026-01-02',
          actualNav: 1.05,
          bodExternalCashflowBaseMinor: 0,
          pricesByInstrumentId: { 'inst-a': toScaledPrice(60) },
          fxToBaseByCurrency: {}
        },
        {
          date: '2026-01-03',
          actualNav: 1.05,
          bodExternalCashflowBaseMinor: 0,
          pricesByInstrumentId: { 'inst-a': toScaledPrice(60) },
          fxToBaseByCurrency: {}
        }
      ]
    })

    expect(res.status).toBe('ok')
    expect(res.points[1].shadowNav).toBeCloseTo(1.2, 10)
    expect(res.points[2].shadowNav).toBeCloseTo(1.24, 10)
    expect(res.shadowTotalReturn).toBeCloseTo(0.24, 10)
    expect(res.actualTotalReturn).toBeCloseTo(0.05, 10)
    expect(res.timingAlpha).toBeCloseTo(-0.19, 10)
    expect(res.points[2].alphaBps).toBe(-1900)
  })

  it('breaks chain cleanly on shadow over-redemption or missing shadow price without fabricating prices', () => {
    // Case A: Over-redemption
    const overRedeem = computeBuyAndHoldShadow({
      baseCurrency: 'CNY',
      initialHoldings: [
        {
          instrumentId: 'inst-a',
          symbol: '600519',
          currency: 'CNY',
          quantityScaled: toScaledQty(10)
        }
      ],
      initialCash: [],
      days: [
        {
          date: '2026-01-01',
          actualNav: 1.0,
          bodExternalCashflowBaseMinor: 0,
          pricesByInstrumentId: { 'inst-a': toScaledPrice(10) }, // value 100 CNY
          fxToBaseByCurrency: {}
        },
        {
          date: '2026-01-02',
          actualNav: 1.05,
          bodExternalCashflowBaseMinor: -toMinorUnits(120, 'CNY'), // pulls shadow below 0!
          pricesByInstrumentId: { 'inst-a': toScaledPrice(11) },
          fxToBaseByCurrency: {}
        }
      ]
    })
    expect(overRedeem.status).toBe('broken_chain')
    expect(overRedeem.points[1].shadowNav).toBeNull()
    expect(overRedeem.points[1].gapReason).toBe('shadow_over_redemption')
    expect(overRedeem.shadowTotalReturn).toBeNull()

    // Case B: Missing price on held shadow instrument
    const missingPrice = computeBuyAndHoldShadow({
      baseCurrency: 'CNY',
      initialHoldings: [
        {
          instrumentId: 'inst-a',
          symbol: '600519',
          currency: 'CNY',
          quantityScaled: toScaledQty(10)
        }
      ],
      initialCash: [],
      days: [
        {
          date: '2026-01-01',
          actualNav: 1.0,
          bodExternalCashflowBaseMinor: 0,
          pricesByInstrumentId: { 'inst-a': toScaledPrice(10) },
          fxToBaseByCurrency: {}
        },
        {
          date: '2026-01-02',
          actualNav: 1.02,
          bodExternalCashflowBaseMinor: 0,
          pricesByInstrumentId: {}, // missing inst-a price!
          fxToBaseByCurrency: {}
        }
      ]
    })
    expect(missingPrice.status).toBe('broken_chain')
    expect(missingPrice.points[1].shadowNav).toBeNull()
    expect(missingPrice.points[1].gapReason).toBe('missing_shadow_price:600519')
  })
})

describe('3. Monthly Heatmap, Underwater Drawdown & Monthly Risk Metrics', () => {
  it('compounds daily returns geometrically, flags partial current month & missing broken month', () => {
    const twrPoints: TwrPoint[] = [
      makeTwrPoint('2026-01-01', 1.0, null), // Day 0 anchor
      makeTwrPoint('2026-01-15', 1.1, 0.1),
      makeTwrPoint('2026-01-31', 1.21, 0.1), // Jan compounded = 1.1*1.1 - 1 = 0.21
      makeTwrPoint('2026-02-15', null, null, 'missing_price'), // Feb has interior break => missing
      makeTwrPoint('2026-02-28', 1.05, 0.05),
      makeTwrPoint('2026-03-10', 1.071, 0.02) // Current month (today is 2026-03-15, month not ended)
    ]

    const heatmap = computeMonthlyHeatmap(twrPoints, '2026-03-15')
    expect(heatmap.years).toEqual([2026])
    expect(heatmap.cells).toHaveLength(12)

    const jan = heatmap.cells.find((c) => c.year === 2026 && c.month === 1)!
    const feb = heatmap.cells.find((c) => c.year === 2026 && c.month === 2)!
    const mar = heatmap.cells.find((c) => c.year === 2026 && c.month === 3)!

    expect(jan.status).toBe('complete')
    expect(jan.returnRatio).toBeCloseTo(0.21, 10)
    expect(jan.snapshotCount).toBe(3)

    expect(feb.status).toBe('missing')
    expect(feb.returnRatio).toBeNull()

    expect(mar.status).toBe('partial_current_month')
    expect(mar.returnRatio).toBeCloseTo(0.02, 10)

    // Interior gap (Feb missing between Jan & Mar) -> yearly total return is null, completeMonths = 1
    expect(heatmap.yearlyTotals[2026].completeMonths).toBe(1)
    expect(heatmap.yearlyTotals[2026].isCompleteYear).toBe(false)
    expect(heatmap.yearlyTotals[2026].returnRatio).toBeNull()
  })

  it('tracks underwater drawdown recovery days and unrecovered current streak', () => {
    const recoveredSeries: TwrPoint[] = [
      makeTwrPoint('2026-01-01', 1.0, null),
      makeTwrPoint('2026-01-05', 1.2, 0.2), // Peak 1.2 on Jan 5
      makeTwrPoint('2026-01-10', 0.96, -0.2), // -20% drawdown on Jan 10 (5 days underwater)
      makeTwrPoint('2026-01-25', 1.25, 1.25 / 0.96 - 1) // Recovered after 20 days (Jan 5 -> Jan 25)
    ]
    const uw1 = computeUnderwaterDrawdown(recoveredSeries)
    expect(uw1.maxDrawdownRatio).toBeCloseTo(-0.2, 10)
    expect(uw1.maxDrawdownPeakDate).toBe('2026-01-05')
    expect(uw1.maxDrawdownTroughDate).toBe('2026-01-10')
    expect(uw1.maxRecoveryDays).toBe(20)
    expect(uw1.isRecovered).toBe(true)
    expect(uw1.currentDaysUnderWater).toBe(0)

    const unrecoveredSeries: TwrPoint[] = [
      ...recoveredSeries,
      makeTwrPoint('2026-02-04', 1.125, -0.1) // -10% from Jan 25 peak, 10 days underwater & unrecovered
    ]
    const uw2 = computeUnderwaterDrawdown(unrecoveredSeries)
    expect(uw2.maxDrawdownRatio).toBeCloseTo(-0.2, 10)
    expect(uw2.maxRecoveryDays).toBe(20)
    expect(uw2.isRecovered).toBe(false)
    expect(uw2.currentDrawdownRatio).toBeCloseTo(-0.1, 10)
    expect(uw2.currentDaysUnderWater).toBe(10)
  })

  it('enforces strict 12-month winRate & 24-month risk ratio sample gates and zero-denominator reasons', () => {
    const buildMonthlyTwr = (monthlyReturns: number[], startYear = 2023): TwrPoint[] => {
      const pts: TwrPoint[] = [makeTwrPoint(`${startYear - 1}-12-31`, 1.0, null)]
      let nav = 1.0
      for (let i = 0; i < monthlyReturns.length; i += 1) {
        const year = startYear + Math.floor(i / 12)
        const month = (i % 12) + 1
        const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate()
        const date = `${year}-${String(month).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`
        nav *= 1 + monthlyReturns[i]
        pts.push(makeTwrPoint(date, nav, monthlyReturns[i]))
      }
      return pts
    }

    // Gate 1: 11 complete months -> winRate ineligible, risk metrics ineligible
    const pts11 = buildMonthlyTwr([0.02, -0.01, 0.03, 0.01, -0.02, 0.04, 0.01, 0.02, -0.01, 0.02, 0.01])
    const hm11 = computeMonthlyHeatmap(pts11, '2024-06-01')
    const uw11 = computeUnderwaterDrawdown(pts11)
    const risk11 = computeRiskMetrics(hm11, uw11)
    expect(risk11.completeMonthCount).toBe(11)
    expect(risk11.monthlyWinRateEligible).toBe(false)
    expect(risk11.monthlyWinRate).toBeNull()
    expect(risk11.riskMetricsEligible).toBe(false)
    expect(risk11.annualizedVolatility).toBeNull()
    expect(risk11.sharpeRatio).toBeNull()
    expect(risk11.sortinoRatio).toBeNull()
    expect(risk11.calmarRatio).toBeNull()
    expect(risk11.eligibilityNote).toContain('还差 1 个月')

    // Gate 2: 12 complete months (+ 1 partial current month ignored!) -> winRate eligible, risk metrics still ineligible
    const pts12PlusPartial = [
      ...buildMonthlyTwr([0.02, -0.01, 0.03, 0.01, -0.02, 0.04, 0.01, 0.02, -0.01, 0.02, 0.01, 0.03]),
      makeTwrPoint('2024-01-10', 1.2, 0.05) // partial current month on 2024-01-15
    ]
    const hm12 = computeMonthlyHeatmap(pts12PlusPartial, '2024-01-15')
    const uw12 = computeUnderwaterDrawdown(pts12PlusPartial)
    const risk12 = computeRiskMetrics(hm12, uw12)
    expect(risk12.completeMonthCount).toBe(12)
    expect(risk12.monthlyWinRateEligible).toBe(true)
    expect(risk12.monthlyWinRate).toBeCloseTo(9 / 12, 10)
    expect(risk12.riskMetricsEligible).toBe(false)
    expect(risk12.sharpeRatio).toBeNull()
    expect(risk12.sortinoRatio).toBeNull()
    expect(risk12.calmarRatio).toBeNull()
    expect(risk12.annualizedVolatility).toBeNull()

    // Gate 3: 24 complete months with realistic +/- returns -> exact Sharpe, Sortino, Vol, Calmar
    const rets24 = [
      0.03, -0.02, 0.04, 0.01, -0.03, 0.05, 0.02, -0.01, 0.03, 0.02, -0.02, 0.04,
      0.02, -0.01, 0.03, -0.02, 0.04, 0.01, 0.02, -0.03, 0.05, 0.01, -0.01, 0.03
    ]
    const pts24 = buildMonthlyTwr(rets24)
    const hm24 = computeMonthlyHeatmap(pts24, '2026-01-01')
    const uw24 = computeUnderwaterDrawdown(pts24)
    const risk24 = computeRiskMetrics(hm24, uw24, {
      riskFreeRateAnnualBps: 200,
      targetReturnAnnualBps: 0
    })
    expect(risk24.completeMonthCount).toBe(24)
    expect(risk24.monthlyWinRateEligible).toBe(true)
    expect(risk24.riskMetricsEligible).toBe(true)

    const mean = rets24.reduce((a, b) => a + b, 0) / 24
    const std = Math.sqrt(rets24.reduce((a, r) => a + (r - mean) ** 2, 0) / 23)
    const rfM = Math.pow(1.02, 1 / 12) - 1
    const downside = Math.sqrt(rets24.reduce((a, r) => a + Math.min(0, r) ** 2, 0) / 24)
    const annRet = Math.pow(rets24.reduce((a, r) => a * (1 + r), 1), 12 / 24) - 1

    expect(risk24.annualizedVolatility).toBeCloseTo(std * Math.sqrt(12), 10)
    expect(risk24.sharpeRatio).toBeCloseTo(((mean - rfM) / std) * Math.sqrt(12), 10)
    expect(risk24.sortinoRatio).toBeCloseTo((mean / downside) * Math.sqrt(12), 10)
    expect(risk24.calmarRatio).toBeCloseTo(annRet / Math.abs(uw24.maxDrawdownRatio!), 10)
    expect(Object.keys(risk24.nonComputableReasons)).toHaveLength(0)

    // Gate 4: Zero denominators (24 constant positive months -> stdDev = 0, downside = 0, maxDrawdown = 0)
    const flat24 = Array.from({ length: 24 }, () => 0.01)
    const ptsFlat = buildMonthlyTwr(flat24)
    const hmFlat = computeMonthlyHeatmap(ptsFlat, '2026-01-01')
    const uwFlat = computeUnderwaterDrawdown(ptsFlat)
    const riskFlat = computeRiskMetrics(hmFlat, uwFlat)
    expect(riskFlat.riskMetricsEligible).toBe(true)
    expect(riskFlat.annualizedVolatility).toBeCloseTo(0, 10)
    expect(riskFlat.sharpeRatio).toBeNull()
    expect(riskFlat.sortinoRatio).toBeNull()
    expect(riskFlat.calmarRatio).toBeNull()
    expect(riskFlat.nonComputableReasons.sharpeRatio).toBeTruthy()
    expect(riskFlat.nonComputableReasons.sortinoRatio).toBeTruthy()
    expect(riskFlat.nonComputableReasons.calmarRatio).toBeTruthy()
  })
})

describe('4. Holding Contributions (Carino Multi-Period Linking)', () => {
  it('reconciles multi-period Carino contributions strictly to totalTwrBps including closed holdings', () => {
    const slices: HoldingContributionDailySlice[] = [
      {
        date: '2026-01-02',
        prevTotalBaseMinor: 100_000,
        bodExternalFlowBaseMinor: 0,
        periodReturnRatio: 0.1, // +10,000 total
        components: [
          {
            key: 'asset-a',
            label: '贵州茅台',
            kind: 'asset',
            assetId: 'asset-a',
            symbol: '600519',
            isClosed: false,
            pnlBaseMinor: 7_000
          },
          {
            key: 'asset-b',
            label: '已清仓标的',
            kind: 'asset',
            assetId: 'asset-b',
            symbol: '000001',
            isClosed: true,
            pnlBaseMinor: 3_500
          },
          {
            key: 'standalone-fee',
            label: '独立费用',
            kind: 'standalone_fee',
            isClosed: false,
            pnlBaseMinor: -500
          }
        ]
      },
      {
        date: '2026-01-03',
        prevTotalBaseMinor: 110_000,
        bodExternalFlowBaseMinor: 0,
        periodReturnRatio: 5_500 / 110_000, // +5% -> compounded TWR = 1.1 * 1.05 - 1 = 15.50% (1550 bps)
        components: [
          {
            key: 'asset-a',
            label: '贵州茅台',
            kind: 'asset',
            assetId: 'asset-a',
            symbol: '600519',
            isClosed: false,
            pnlBaseMinor: 6_000
          },
          {
            key: 'cash-fx',
            label: '现金汇兑损益',
            kind: 'cash_fx',
            isClosed: false,
            pnlBaseMinor: -500
          }
        ]
      }
    ]

    const res = computeHoldingContributions(slices)
    expect(res.status).toBe('ok')
    expect(res.totalTwrBps).toBe(1550)
    expect(res.sumContributionBps).toBe(1550)
    expect(res.reconciliationDeltaBps).toBe(0)

    // Closed holding from Day 1 is preserved with its full positive contribution
    const closedItem = res.items.find((it) => it.key === 'asset-b')!
    expect(closedItem).toBeDefined()
    expect(closedItem.isClosed).toBe(true)
    expect(closedItem.contributionBps).toBeGreaterThan(300)
  })

  it('handles totalTwr === 0 with offsetting +10% / -10% holdings without zeroing out contributors', () => {
    // Single-day exact 0% total return with +10% / -10% offsetting holdings
    const singleDayZero: HoldingContributionDailySlice[] = [
      {
        date: '2026-02-01',
        prevTotalBaseMinor: 100_000,
        bodExternalFlowBaseMinor: 0,
        periodReturnRatio: 0,
        components: [
          {
            key: 'winner',
            label: '上涨标的',
            kind: 'asset',
            assetId: 'winner',
            symbol: 'WIN',
            isClosed: false,
            pnlBaseMinor: 10_000
          },
          {
            key: 'loser',
            label: '下跌标的',
            kind: 'asset',
            assetId: 'loser',
            symbol: 'LOSE',
            isClosed: false,
            pnlBaseMinor: -10_000
          }
        ]
      }
    ]

    const res1 = computeHoldingContributions(singleDayZero)
    expect(res1.status).toBe('ok')
    expect(res1.totalTwrBps).toBe(0)
    expect(res1.sumContributionBps).toBe(0)
    expect(res1.reconciliationDeltaBps).toBe(0)
    expect(res1.items.find((i) => i.key === 'winner')!.contributionBps).toBe(1000)
    expect(res1.items.find((i) => i.key === 'loser')!.contributionBps).toBe(-1000)

    // Multi-day exact 0% total return: Day 1 +20% (winner), Day 2 -16.6666667% (loser) => (1.2)*(5/6) - 1 = 0
    const multiDayZero: HoldingContributionDailySlice[] = [
      {
        date: '2026-02-01',
        prevTotalBaseMinor: 100_000,
        bodExternalFlowBaseMinor: 0,
        periodReturnRatio: 0.2,
        components: [
          {
            key: 'winner',
            label: '上涨标的',
            kind: 'asset',
            isClosed: false,
            pnlBaseMinor: 20_000
          }
        ]
      },
      {
        date: '2026-02-02',
        prevTotalBaseMinor: 120_000,
        bodExternalFlowBaseMinor: 0,
        periodReturnRatio: -20_000 / 120_000,
        components: [
          {
            key: 'loser',
            label: '下跌标的',
            kind: 'asset',
            isClosed: false,
            pnlBaseMinor: -20_000
          }
        ]
      }
    ]

    const res2 = computeHoldingContributions(multiDayZero)
    expect(res2.status).toBe('ok')
    expect(res2.totalTwrBps).toBe(0)
    expect(res2.sumContributionBps).toBe(0)
    expect(res2.reconciliationDeltaBps).toBe(0)
    const w = res2.items.find((i) => i.key === 'winner')!.contributionBps
    const l = res2.items.find((i) => i.key === 'loser')!.contributionBps
    expect(w).toBeGreaterThan(1800)
    expect(l).toBe(-w)
  })
})

describe('5. Single-Snapshot Sankey Flow Conservation & Liabilities Isolation', () => {
  it('conserves exact Account -> AssetClass flow sum and isolates liabilities', () => {
    const accounts: AccountRecord[] = [
      {
        id: 'acc-broker',
        name: '招商证券',
        institution: '招商证券',
        accountType: 'broker',
        defaultCurrency: 'CNY',
        isLiquidCash: true,
        includeInInvestment: true,
        groupId: 'grp-main',
        notes: null,
        archived: false
      },
      {
        id: 'acc-bank',
        name: '招商银行',
        institution: '招商银行',
        accountType: 'bank',
        defaultCurrency: 'CNY',
        isLiquidCash: true,
        includeInInvestment: true,
        groupId: 'grp-main',
        notes: null,
        archived: false
      },
      {
        id: 'acc-cc',
        name: '招行信用卡',
        institution: '招商银行',
        accountType: 'credit_card',
        defaultCurrency: 'CNY',
        isLiquidCash: false,
        includeInInvestment: false,
        groupId: 'grp-nw',
        notes: null,
        archived: false
      }
    ]

    const stockAsset = makeAsset({
      id: 'a-stock',
      symbol: '600519',
      accountId: 'acc-broker',
      assetClass: 'equity_cn'
    })
    const goldAsset = makeAsset({
      id: 'a-gold',
      symbol: 'AU9999',
      market: 'GOLD_CN',
      priceUnit: 'gram',
      accountId: 'acc-broker',
      assetClass: 'gold'
    })
    const debtAsset = makeAsset({
      id: 'a-debt',
      symbol: 'DEBT',
      market: 'NON_STANDARD',
      accountId: 'acc-cc',
      assetClass: 'liability',
      includeInInvestment: false
    })

    const positions: ComputedPosition[] = [
      makePosition(stockAsset, 500_000),
      makePosition(goldAsset, 200_000),
      makePosition(debtAsset, 80_000) // MUST be excluded from Sankey asset flows!
    ]

    const cashBalances: SankeyCashBalanceInput[] = [
      {
        accountId: 'acc-bank',
        currency: 'CNY',
        groupId: 'grp-main',
        includeInInvestment: true,
        isLiquidCash: true,
        totalMinor: 300_000,
        frozenMinor: 0,
        availableMinor: 300_000,
        reconciliationDiscrepancyMinor: 0,
        latestCheckpointDate: '2026-06-10'
      },
      {
        accountId: 'acc-cc',
        currency: 'CNY',
        groupId: 'grp-nw',
        includeInInvestment: false,
        isLiquidCash: false,
        totalMinor: 10_000, // credit card account must not enter positive asset flow
        frozenMinor: 0,
        availableMinor: 0,
        reconciliationDiscrepancyMinor: 0,
        latestCheckpointDate: null
      }
    ]

    const sankey = computeAccountToClassSankey(
      positions,
      cashBalances,
      accounts,
      80_000,
      '2026-06-10'
    )

    expect(sankey.totalAssetsBaseMinor).toBe(1_000_000)
    expect(sankey.totalLiabilitiesBaseMinor).toBe(80_000)

    const linkSum = sankey.links.reduce((acc, l) => acc + l.valueBaseMinor, 0)
    const col0Sum = sankey.nodes
      .filter((n) => n.column === 0)
      .reduce((acc, n) => acc + n.valueBaseMinor, 0)
    const col1Sum = sankey.nodes
      .filter((n) => n.column === 1)
      .reduce((acc, n) => acc + n.valueBaseMinor, 0)

    expect(linkSum).toBe(sankey.totalAssetsBaseMinor)
    expect(col0Sum).toBe(sankey.totalAssetsBaseMinor)
    expect(col1Sum).toBe(sankey.totalAssetsBaseMinor)
    expect(sankey.nodes.some((n) => n.id === 'class:liability')).toBe(false)
  })
})

describe('6. Static X-Ray Thresholds & Zero-Double-Count Fee Drag', () => {
  it('flags concentration, stale valuation (>7d), and cash buffer thresholds and avoids double-counting buy fees', () => {
    const accounts: AccountRecord[] = [
      {
        id: 'acc-1',
        name: '主券商',
        institution: '华泰证券',
        accountType: 'broker',
        defaultCurrency: 'CNY',
        isLiquidCash: true,
        includeInInvestment: true,
        groupId: 'grp-main',
        notes: null,
        archived: false
      }
    ]

    const bigStock = makeAsset({
      id: 'a-big',
      symbol: '600519',
      name: '贵州茅台',
      market: 'CN_A',
      currency: 'CNY',
      accountId: 'acc-1'
    })
    const smallStock = makeAsset({
      id: 'a-small',
      symbol: '000858',
      name: '五粮液',
      market: 'CN_A',
      currency: 'CNY',
      accountId: 'acc-1'
    })

    const positions: ComputedPosition[] = [
      makePosition(bigStock, 800_000, { quoteAt: '2026-06-09T15:00:00.000Z' }), // 80% single holding (>25% danger)
      makePosition(smallStock, 150_000, { quoteAt: '2026-05-20T15:00:00.000Z' }) // 21 days stale (>7d warn)
    ]

    const cashBalances: SankeyCashBalanceInput[] = [
      {
        accountId: 'acc-1',
        currency: 'CNY',
        groupId: 'grp-main',
        includeInInvestment: true,
        isLiquidCash: true,
        totalMinor: 50_000, // 500 CNY
        frozenMinor: 0,
        availableMinor: 50_000,
        reconciliationDiscrepancyMinor: 0,
        latestCheckpointDate: '2026-06-10'
      }
    ]

    // Ledger events:
    // 1. BUY with fee 500 minor (capitalized into cost basis)
    // 2. SELL with commission 600 minor + stamp tax 1200 minor (uncapitalized)
    // 3. Standalone FEE event 2000 minor (uncapitalized)
    // 4. Reversed BUY with fee 9999 minor (MUST be ignored!)
    const ledgerEvents: LedgerEventWithEntries[] = [
      {
        event: {
          id: 'ev-buy',
          eventType: 'BUY',
          eventDate: '2026-01-10',
          seqInDay: 1,
          reversesEventId: null,
          transferPairId: null,
          source: 'manual',
          institutionCode: null,
          externalAccountRef: null,
          externalTxId: null,
          contentFingerprint: 'fp-1',
          note: null,
          createdAt: '2026-01-10T00:00:00.000Z'
        },
        positionEntries: [
          {
            id: 'pe-1',
            eventId: 'ev-buy',
            assetId: 'a-big',
            accountId: 'acc-1',
            groupIdSnapshot: 'grp-main',
            includeInInvestmentSnapshot: true,
            quantityDeltaScaled: toScaledQty(100),
            unitPriceScaled: toScaledPrice(100),
            grossAmountMinor: 1_000_000,
            feeMinor: 500,
            taxMinor: 0,
            currency: 'CNY',
            txFxRateMicros: 1_000_000,
            baseAmountMinor: 1_000_500,
            costBasisOverrideMinor: null,
            pendingStatus: 'settled'
          }
        ],
        cashEntries: [],
        cashCheckpoints: [],
        calibrationEntries: [],
        journal: null
      },
      {
        event: {
          id: 'ev-sell',
          eventType: 'SELL',
          eventDate: '2026-02-10',
          seqInDay: 1,
          reversesEventId: null,
          transferPairId: null,
          source: 'manual',
          institutionCode: null,
          externalAccountRef: null,
          externalTxId: null,
          contentFingerprint: 'fp-2',
          note: null,
          createdAt: '2026-02-10T00:00:00.000Z'
        },
        positionEntries: [
          {
            id: 'pe-2',
            eventId: 'ev-sell',
            assetId: 'a-big',
            accountId: 'acc-1',
            groupIdSnapshot: 'grp-main',
            includeInInvestmentSnapshot: true,
            quantityDeltaScaled: -toScaledQty(20),
            unitPriceScaled: toScaledPrice(110),
            grossAmountMinor: 220_000,
            feeMinor: 600,
            taxMinor: 1200,
            currency: 'CNY',
            txFxRateMicros: 1_000_000,
            baseAmountMinor: 218_200,
            costBasisOverrideMinor: null,
            pendingStatus: 'settled'
          }
        ],
        cashEntries: [],
        cashCheckpoints: [],
        calibrationEntries: [],
        journal: null
      },
      {
        event: {
          id: 'ev-fee',
          eventType: 'FEE',
          eventDate: '2026-03-01',
          seqInDay: 1,
          reversesEventId: null,
          transferPairId: null,
          source: 'manual',
          institutionCode: null,
          externalAccountRef: null,
          externalTxId: null,
          contentFingerprint: 'fp-3',
          note: '托管费',
          createdAt: '2026-03-01T00:00:00.000Z'
        },
        positionEntries: [],
        cashEntries: [
          {
            id: 'ce-3',
            eventId: 'ev-fee',
            accountId: 'acc-1',
            groupIdSnapshot: 'grp-main',
            includeInInvestmentSnapshot: true,
            currency: 'CNY',
            amountDeltaMinor: -2000,
            txFxRateMicros: 1_000_000,
            baseAmountMinor: -2000,
            settlementStatus: 'settled',
            entryRole: 'fee_tax'
          }
        ],
        cashCheckpoints: [],
        calibrationEntries: [],
        journal: null
      },
      {
        event: {
          id: 'ev-buy-rev-target',
          eventType: 'BUY',
          eventDate: '2026-03-02',
          seqInDay: 1,
          reversesEventId: null,
          transferPairId: null,
          source: 'manual',
          institutionCode: null,
          externalAccountRef: null,
          externalTxId: null,
          contentFingerprint: 'fp-4',
          note: null,
          createdAt: '2026-03-02T00:00:00.000Z'
        },
        positionEntries: [
          {
            id: 'pe-4',
            eventId: 'ev-buy-rev-target',
            assetId: 'a-big',
            accountId: 'acc-1',
            groupIdSnapshot: 'grp-main',
            includeInInvestmentSnapshot: true,
            quantityDeltaScaled: toScaledQty(10),
            unitPriceScaled: toScaledPrice(100),
            grossAmountMinor: 100_000,
            feeMinor: 9999,
            taxMinor: 0,
            currency: 'CNY',
            txFxRateMicros: 1_000_000,
            baseAmountMinor: 109_999,
            costBasisOverrideMinor: null,
            pendingStatus: 'settled'
          }
        ],
        cashEntries: [],
        cashCheckpoints: [],
        calibrationEntries: [],
        journal: null
      },
      {
        event: {
          id: 'ev-reversal',
          eventType: 'REVERSAL',
          eventDate: '2026-03-03',
          seqInDay: 1,
          reversesEventId: 'ev-buy-rev-target',
          transferPairId: null,
          source: 'manual',
          institutionCode: null,
          externalAccountRef: null,
          externalTxId: null,
          contentFingerprint: 'fp-5',
          note: '撤回误录',
          createdAt: '2026-03-03T00:00:00.000Z'
        },
        positionEntries: [],
        cashEntries: [],
        cashCheckpoints: [],
        calibrationEntries: [],
        journal: null
      }
    ]

    const { xrayChecks, feeDrag } = computeStaticXrayAndFeeDrag({
      positions,
      cashBalances,
      accounts,
      asOfDate: '2026-06-10',
      monthlyExpenseBaseMinor: 30_000, // 50,000 / (30,000/30) = 50 days (< 90 danger)
      navBaseMinor: 1_000_000,
      ledgerEvents
    })

    const byCat = Object.fromEntries(xrayChecks.map((c) => [c.category, c]))
    expect(byCat.single_holding.severity).toBe('danger') // 80% > 25%
    expect(byCat.currency.severity).toBe('warn') // 100% CNY > 75%
    expect(byCat.market.severity).toBe('warn') // 95% CN_A > 70%
    expect(byCat.institution.severity).toBe('warn') // 100% 华泰证券 > 60%
    expect(byCat.stale_valuation.severity).toBe('warn') // 21 days stale > 7d
    expect(byCat.cash_buffer.severity).toBe('danger') // 50 days < 90d
    expect(byCat.cash_buffer.metricText).toBe('50 天')

    // Zero double-counting verification:
    // Commissions = 500 (buy) + 600 (sell) = 1100; Tax = 1200; Standalone = 2000
    // Capitalized = 500 (disclosed subset — NOT added again!)
    // Total explicit friction = 1100 + 1200 + 2000 = 4300 (NOT 4800!)
    expect(feeDrag.totalCommissionMinor).toBe(1100)
    expect(feeDrag.totalTaxMinor).toBe(1200)
    expect(feeDrag.totalStandaloneFeeMinor).toBe(2000)
    expect(feeDrag.totalCapitalizedFeeMinor).toBe(500)
    expect(feeDrag.totalExplicitFrictionMinor).toBe(4300)
    expect(feeDrag.frictionToNavBps).toBe(43) // 4300 / 1,000,000 * 10,000 = 43 bps
    expect(feeDrag.note).toMatch(/管理费\/托管费|TER/)
  })
})
