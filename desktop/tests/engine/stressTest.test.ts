import { describe, expect, it } from 'vitest'
import type {
  ComputedPosition,
  PortfolioSummary,
  PriceObservationRecord
} from '../../src/shared/types/domain'
import {
  BUILTIN_STRESS_SCENARIOS,
  computeAssetCorrelationMatrix,
  getStressScenarioById,
  runPortfolioStressTest
} from '../../src/shared/engine/stressTest'

function makePosition(overrides: {
  assetId: string
  instrumentId: string
  symbol: string
  name: string
  assetClass: ComputedPosition['asset']['assetClass']
  market: ComputedPosition['asset']['market']
  currency: ComputedPosition['asset']['currency']
  marketValueBaseMinor: number
}): ComputedPosition {
  return {
    assetId: overrides.assetId,
    asset: {
      id: overrides.assetId,
      instrumentId: overrides.instrumentId,
      symbol: overrides.symbol,
      market: overrides.market,
      assetClass: overrides.assetClass,
      name: overrides.name,
      currency: overrides.currency,
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      lotSizeScaled: 1_000_000,
      allowFractional: true,
      minTradeMinor: 0,
      defaultFeeBps: 0,
      includeInInvestment: overrides.assetClass !== 'real_estate',
      accountId: 'acc-1',
      groupId: 'grp-1',
      metadataJson: null,
      archived: false
    },
    accountId: 'acc-1',
    effectiveGroupId: 'grp-1',
    includeInInvestment: overrides.assetClass !== 'real_estate',
    quantityScaled: 1_000_000,
    pendingBuyAmountMinor: 0,
    avgCostUnitPriceScaled: 1_000_000,
    costBasisMinor: overrides.marketValueBaseMinor,
    costBasisBaseMinor: overrides.marketValueBaseMinor,
    marketPriceScaled: 1_000_000,
    priceSource: 'eastmoney',
    priceUnit: 'share',
    quoteAt: '2026-12-12T00:00:00Z',
    navDate: null,
    isManualOverride: false,
    marketValueMinor: overrides.marketValueBaseMinor,
    marketValueBaseMinor: overrides.marketValueBaseMinor,
    fxRateToBaseMicros: 1_000_000,
    missingPrice: false,
    missingFx: false,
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

const SAMPLE_SUMMARY: PortfolioSummary = {
  scope: 'net_worth',
  groupScopeKey: 'ALL',
  baseCurrency: 'CNY',
  displayCurrency: 'CNY',
  displayFxRateMicros: 1_000_000,
  asOf: '2026-12-12T00:00:00Z',
  totalAssetsBaseMinor: 100_000_000, // ¥1,000,000
  totalLiabilitiesBaseMinor: 10_000_000, // ¥100,000
  netWorthBaseMinor: 90_000_000, // ¥900,000
  cashTotalBaseMinor: 20_000_000,
  cashFrozenBaseMinor: 0,
  cashAvailableBaseMinor: 20_000_000,
  creditCardDebtBaseMinor: 10_000_000,
  otherLiabilitiesBaseMinor: 0,
  dailyChangeBaseMinor: 0,
  dailyChangeRatio: 0,
  attribution: {
    pricePnlBaseMinor: 0,
    fxPnlBaseMinor: 0,
    dividendBaseMinor: 0,
    uncapitalizedFeeBaseMinor: 0,
    totalNetPnlBaseMinor: 0
  },
  xirr: { rate: null, status: 'insufficient_cashflows' },
  twr: { points: [], cumulativeTwr: null, maxDrawdown: null, hasBreaks: false },
  assetClassBreakdown: [],
  currencyExposure: []
}

describe('v0.6.0 Portfolio Stress Test & Asset Correlation Matrix', () => {
  it('applies multiplicative price + FX shocks, keeps liabilities invariant, and flags cash shortfall cleanly', () => {
    const positions = [
      makePosition({
        assetId: 'ast-cn',
        instrumentId: 'inst-cn',
        symbol: '510300',
        name: '沪深300ETF',
        assetClass: 'etf',
        market: 'CN_ETF',
        currency: 'CNY',
        marketValueBaseMinor: 40_000_000
      }),
      makePosition({
        assetId: 'ast-us',
        instrumentId: 'inst-us',
        symbol: 'QQQ',
        name: '纳指100ETF',
        assetClass: 'equity_us',
        market: 'US',
        currency: 'USD',
        marketValueBaseMinor: 40_000_000
      })
    ]

    const res = runPortfolioStressTest({
      summary: SAMPLE_SUMMARY,
      positions,
      cashByCurrencyBaseMinor: [
        { currency: 'CNY', availableBaseMinor: 10_000_000, frozenBaseMinor: 0 },
        { currency: 'USD', availableBaseMinor: 10_000_000, frozenBaseMinor: 0 }
      ],
      mandatoryReservedBaseMinor: 19_500_000,
      scenario: getStressScenarioById('fx_cny_appreciate') // all FX -8%, asset prices 0%
    })

    // CN ETF (CNY): unchanged 40M
    // US QQQ (USD): 40M * 0.92 = 36.8M (-3.2M)
    // CNY Cash: unchanged 10M; USD Cash: 10M * 0.92 = 9.2M (-0.8M)
    // Total assets shocked: 96.0M; Liabilities INVARIANT at 10M -> Shocked net worth 86.0M (-4.0M)
    expect(res.shockedTotalAssetsBaseMinor).toBe(96_000_000)
    expect(res.currentLiabilitiesBaseMinor).toBe(10_000_000)
    expect(res.shockedNetWorthBaseMinor).toBe(86_000_000)
    expect(res.netWorthDeltaBaseMinor).toBe(-4_000_000)
    // Shocked cash 19.2M < 19.5M mandatory reserve -> triggersCashShortfall!
    expect(res.shockedAvailableCashBaseMinor).toBe(19_200_000)
    expect(res.cashBufferAfterShockBaseMinor).toBe(-300_000)
    expect(res.triggersCashShortfall).toBe(true)
    expect(BUILTIN_STRESS_SCENARIOS.length).toBe(5)
  })

  it('computes exact Pearson correlation from real price_observations and marks insufficient overlap honestly', () => {
    const positions = [
      makePosition({
        assetId: 'ast-a',
        instrumentId: 'inst-a',
        symbol: '510300',
        name: '沪深300ETF',
        assetClass: 'etf',
        market: 'CN_ETF',
        currency: 'CNY',
        marketValueBaseMinor: 30_000_000
      }),
      makePosition({
        assetId: 'ast-b',
        instrumentId: 'inst-b',
        symbol: '510500',
        name: '中证500ETF',
        assetClass: 'etf',
        market: 'CN_ETF',
        currency: 'CNY',
        marketValueBaseMinor: 25_000_000
      }),
      makePosition({
        assetId: 'ast-gold',
        instrumentId: 'inst-gold',
        symbol: 'AU9999',
        name: '人民币黄金',
        assetClass: 'gold',
        market: 'GOLD_CN',
        currency: 'CNY',
        marketValueBaseMinor: 20_000_000
      }),
      makePosition({
        assetId: 'ast-sparse',
        instrumentId: 'inst-sparse',
        symbol: 'NEW',
        name: '新买入标的',
        assetClass: 'equity_cn',
        market: 'CN_A',
        currency: 'CNY',
        marketValueBaseMinor: 10_000_000
      })
    ]

    const dates = [
      '2026-12-01',
      '2026-12-02',
      '2026-12-03',
      '2026-12-04',
      '2026-12-05',
      '2026-12-06',
      '2026-12-07'
    ]
    const pricesA = [100, 102, 99, 103, 105, 101, 106]
    const pricesB = [200, 204, 198, 206, 210, 202, 212] // perfectly correlated (+1.0) with A
    const pricesGold = [500, 490, 505, 485, 476, 495, 472] // strongly negatively correlated with A

    const toObs = (instId: string, arr: number[]): PriceObservationRecord[] =>
      arr.map((p, idx) => ({
        id: `${instId}-${idx}`,
        instrumentId: instId,
        tradeDate: dates[idx],
        observedAt: `${dates[idx]}T07:00:00Z`,
        firstAvailableAt: `${dates[idx]}T07:00:00Z`,
        priceScaled: p * 1_000_000,
        prevCloseScaled: null,
        currency: 'CNY',
        priceUnit: 'share',
        priceType: 'close',
        source: 'eastmoney',
        isStale: false,
        isManual: false,
        createdAt: `${dates[idx]}T07:00:00Z`
      }))

    const obsMap = new Map<string, PriceObservationRecord[]>([
      ['inst-a', toObs('inst-a', pricesA)],
      ['inst-b', toObs('inst-b', pricesB)],
      ['inst-gold', toObs('inst-gold', pricesGold)],
      ['inst-sparse', toObs('inst-sparse', [10, 11, 12])] // only 2 returns < 5 required
    ])

    const matrix = computeAssetCorrelationMatrix({
      asOfDate: '2026-12-07',
      positions,
      observationsByInstrumentId: obsMap,
      minOverlapRequired: 5
    })

    const cellAB = matrix.matrix.find((c) => c.assetAId === 'ast-a' && c.assetBId === 'ast-b')
    const cellAGold = matrix.matrix.find((c) => c.assetAId === 'ast-a' && c.assetBId === 'ast-gold')
    const cellASparse = matrix.matrix.find(
      (c) => c.assetAId === 'ast-a' && c.assetBId === 'ast-sparse'
    )

    expect(cellAB?.status).toBe('ok')
    expect(cellAB?.correlation).toBeCloseTo(1, 3)
    expect(cellAGold?.status).toBe('ok')
    expect(cellAGold?.correlation!).toBeLessThan(-0.9)
    expect(cellASparse?.status).toBe('insufficient_data')
    expect(cellASparse?.correlation).toBeNull()

    expect(matrix.highCorrelationPairs).toHaveLength(1)
    expect(matrix.highCorrelationPairs[0].symbolA).toBe('510300')
    expect(matrix.highCorrelationPairs[0].symbolB).toBe('510500')
  })

  it('[P1-01] excludes positive-valued liability holdings from asset summation: 0% shock yields exact baseline net worth and zero delta', () => {
    const positions: ComputedPosition[] = [
      makePosition({
        assetId: 'ast-eq',
        instrumentId: 'inst-eq',
        symbol: 'AAPL',
        name: 'Apple Inc.',
        assetClass: 'equity_us',
        market: 'US',
        currency: 'USD',
        marketValueBaseMinor: 30_000_000 // ¥300,000
      }),
      makePosition({
        assetId: 'ast-mortgage',
        instrumentId: 'inst-mortgage',
        symbol: 'MORTGAGE',
        name: '住房按揭贷款',
        assetClass: 'liability',
        market: 'NON_STANDARD',
        currency: 'CNY',
        marketValueBaseMinor: 20_000_000 // ¥200,000 positive-valued liability holding
      })
    ]

    const summary: PortfolioSummary = {
      ...SAMPLE_SUMMARY,
      totalAssetsBaseMinor: 50_000_000, // ¥300,000 equity + ¥200,000 cash (liability NOT in assets)
      totalLiabilitiesBaseMinor: 20_000_000, // ¥200,000 mortgage liability
      netWorthBaseMinor: 30_000_000, // ¥500,000 - ¥200,000
      cashTotalBaseMinor: 20_000_000,
      cashAvailableBaseMinor: 20_000_000,
      creditCardDebtBaseMinor: 0
    }

    const zeroShockRes = runPortfolioStressTest({
      summary,
      positions,
      cashByCurrencyBaseMinor: [
        { currency: 'CNY', availableBaseMinor: 20_000_000, frozenBaseMinor: 0 }
      ],
      mandatoryReservedBaseMinor: 2_000_000,
      scenario: {
        scenarioId: 'custom',
        name: '0% 基准校验',
        description: 'Zero price & FX shock invariant check',
        assetClassShockBps: {},
        fxShockBpsByCurrency: {}
      }
    })

    expect(zeroShockRes.shockedTotalAssetsBaseMinor).toBe(zeroShockRes.currentTotalAssetsBaseMinor)
    expect(zeroShockRes.shockedNetWorthBaseMinor).toBe(zeroShockRes.currentNetWorthBaseMinor)
    expect(zeroShockRes.netWorthDeltaBaseMinor).toBe(0)
    expect(zeroShockRes.byAssetClass.some((c) => c.assetClass === 'liability')).toBe(false)
    expect(zeroShockRes.topImpactedHoldings.some((h) => h.assetClass === 'liability')).toBe(false)

    // With -20% US equity shock, only equity drops (-¥60,000); liability remains invariant at ¥200,000
    const drawdownRes = runPortfolioStressTest({
      summary,
      positions,
      cashByCurrencyBaseMinor: [
        { currency: 'CNY', availableBaseMinor: 20_000_000, frozenBaseMinor: 0 }
      ],
      mandatoryReservedBaseMinor: 2_000_000,
      scenario: {
        scenarioId: 'custom',
        name: '美股 -20%',
        description: 'Equity drawdown with invariant liability',
        assetClassShockBps: { equity_us: -2000 },
        fxShockBpsByCurrency: {}
      }
    })

    expect(drawdownRes.shockedTotalAssetsBaseMinor).toBe(44_000_000)
    expect(drawdownRes.shockedNetWorthBaseMinor).toBe(24_000_000)
    expect(drawdownRes.netWorthDeltaBaseMinor).toBe(-6_000_000)
  })

  it('[P1-02] strictly filters price observations to tradeDate <= asOfDate (eliminating correlation lookahead bias)', () => {
    const positions: ComputedPosition[] = [
      makePosition({
        assetId: 'ast-1',
        instrumentId: 'inst-1',
        symbol: '510300',
        name: '沪深300ETF',
        assetClass: 'etf',
        market: 'CN_ETF',
        currency: 'CNY',
        marketValueBaseMinor: 10_000_000
      }),
      makePosition({
        assetId: 'ast-2',
        instrumentId: 'inst-2',
        symbol: '510500',
        name: '中证500ETF',
        assetClass: 'etf',
        market: 'CN_ETF',
        currency: 'CNY',
        marketValueBaseMinor: 10_000_000
      })
    ]

    const dates = [
      '2026-01-01',
      '2026-01-02',
      '2026-01-03',
      '2026-01-04',
      '2026-01-05',
      '2026-01-06'
    ]
    const makeObs = (instId: string, base: number): PriceObservationRecord[] =>
      dates.map((dt, idx) => ({
        id: `${instId}-${dt}`,
        instrumentId: instId,
        tradeDate: dt,
        observedAt: `${dt}T07:00:00Z`,
        firstAvailableAt: `${dt}T07:00:00Z`,
        priceScaled: (base + idx * 5) * 1_000_000,
        prevCloseScaled: null,
        currency: 'CNY',
        priceUnit: 'share',
        priceType: 'close',
        source: 'eastmoney',
        isStale: false,
        isManual: false,
        createdAt: `${dt}T07:00:00Z`
      }))

    const obsMap = new Map<string, PriceObservationRecord[]>([
      ['inst-1', makeObs('inst-1', 100)],
      ['inst-2', makeObs('inst-2', 200)]
    ])

    // As of 2026-01-01, only 1 observation exists per asset -> MUST be insufficient_data (NOT correlation = 1!)
    const asOfDay1 = computeAssetCorrelationMatrix({
      asOfDate: '2026-01-01',
      positions,
      observationsByInstrumentId: obsMap,
      minOverlapRequired: 5
    })
    expect(asOfDay1.assets.every((a) => a.observationCount === 1)).toBe(true)
    const pairDay1 = asOfDay1.matrix.find((c) => c.assetAId === 'ast-1' && c.assetBId === 'ast-2')
    expect(pairDay1?.status).toBe('insufficient_data')
    expect(pairDay1?.correlation).toBeNull()
    expect(pairDay1?.overlapReturns).toBe(0)
    expect(asOfDay1.avgPairwiseCorrelation).toBeNull()
    expect(asOfDay1.highCorrelationPairs).toHaveLength(0)

    // As of 2026-01-06, all 6 observations (5 return intervals) are in scope -> correlation = 1
    const asOfDay6 = computeAssetCorrelationMatrix({
      asOfDate: '2026-01-06',
      positions,
      observationsByInstrumentId: obsMap,
      minOverlapRequired: 5
    })
    const pairDay6 = asOfDay6.matrix.find((c) => c.assetAId === 'ast-1' && c.assetBId === 'ast-2')
    expect(pairDay6?.status).toBe('ok')
    expect(pairDay6?.overlapReturns).toBe(5)
    expect(pairDay6?.correlation).toBeCloseTo(1, 3)

    // Next-day published NAV (firstAvailableAt = 2026-01-07) MUST NOT leak into 2026-01-06 correlation!
    const nextDayObs = new Map<string, PriceObservationRecord[]>([
      [
        'inst-1',
        makeObs('inst-1', 100).map((o) =>
          o.tradeDate === '2026-01-06'
            ? { ...o, firstAvailableAt: '2026-01-07T01:00:00Z' }
            : o
        )
      ],
      [
        'inst-2',
        makeObs('inst-2', 200).map((o) =>
          o.tradeDate === '2026-01-06'
            ? { ...o, firstAvailableAt: '2026-01-07T01:00:00Z' }
            : o
        )
      ]
    ])
    const asOfDay6NextDayNav = computeAssetCorrelationMatrix({
      asOfDate: '2026-01-06',
      positions,
      observationsByInstrumentId: nextDayObs,
      minOverlapRequired: 5
    })
    const pairDay6Blocked = asOfDay6NextDayNav.matrix.find(
      (c) => c.assetAId === 'ast-1' && c.assetBId === 'ast-2'
    )
    expect(pairDay6Blocked?.status).toBe('insufficient_data')
    expect(pairDay6Blocked?.correlation).toBeNull()
    expect(pairDay6Blocked?.overlapReturns).toBe(4)

    const asOfDay7NextDayNav = computeAssetCorrelationMatrix({
      asOfDate: '2026-01-07',
      positions,
      observationsByInstrumentId: nextDayObs,
      minOverlapRequired: 5
    })
    const pairDay7Ok = asOfDay7NextDayNav.matrix.find(
      (c) => c.assetAId === 'ast-1' && c.assetBId === 'ast-2'
    )
    expect(pairDay7Ok?.status).toBe('ok')
    expect(pairDay7Ok?.overlapReturns).toBe(5)
    expect(pairDay7Ok?.correlation).toBeCloseTo(1, 3)

    // Timezone-safe cutoff: 2026-01-06T17:00:00Z is 2026-01-07 01:00 Asia/Shanghai (UTC+8) -> MUST NOT leak into 2026-01-06!
    const utcCrossDayObs = new Map<string, PriceObservationRecord[]>([
      [
        'inst-1',
        makeObs('inst-1', 100).map((o) =>
          o.tradeDate === '2026-01-06'
            ? { ...o, firstAvailableAt: '2026-01-06T17:00:00Z' }
            : o
        )
      ],
      [
        'inst-2',
        makeObs('inst-2', 200).map((o) =>
          o.tradeDate === '2026-01-06'
            ? { ...o, firstAvailableAt: '2026-01-06T17:00:00Z' }
            : o
        )
      ]
    ])
    const asOfDay6UtcCross = computeAssetCorrelationMatrix({
      asOfDate: '2026-01-06',
      positions,
      observationsByInstrumentId: utcCrossDayObs,
      minOverlapRequired: 5
    })
    const pairDay6UtcCross = asOfDay6UtcCross.matrix.find(
      (c) => c.assetAId === 'ast-1' && c.assetBId === 'ast-2'
    )
    expect(pairDay6UtcCross?.status).toBe('insufficient_data')
    expect(pairDay6UtcCross?.correlation).toBeNull()
    expect(pairDay6UtcCross?.overlapReturns).toBe(4)

    const asOfDay7UtcCross = computeAssetCorrelationMatrix({
      asOfDate: '2026-01-07',
      positions,
      observationsByInstrumentId: utcCrossDayObs,
      minOverlapRequired: 5
    })
    const pairDay7UtcCross = asOfDay7UtcCross.matrix.find(
      (c) => c.assetAId === 'ast-1' && c.assetBId === 'ast-2'
    )
    expect(pairDay7UtcCross?.status).toBe('ok')
    expect(pairDay7UtcCross?.overlapReturns).toBe(5)
  })

  it('[P1-01] preserves exact 0-cent delta at 0% shock for split-rounded FX cash (rate=7.6, avail=1c, frozen=1c -> total=15c)', () => {
    // At USD/CNY = 7.6: avail(1c)=8c, frozen(1c)=8c, while total(2c)=round(15.2)=15c
    const summary: PortfolioSummary = {
      ...SAMPLE_SUMMARY,
      totalAssetsBaseMinor: 15,
      totalLiabilitiesBaseMinor: 0,
      netWorthBaseMinor: 15,
      cashTotalBaseMinor: 15,
      cashAvailableBaseMinor: 8,
      cashFrozenBaseMinor: 8,
      creditCardDebtBaseMinor: 0
    }
    const res = runPortfolioStressTest({
      summary,
      positions: [],
      cashByCurrencyBaseMinor: [
        {
          currency: 'USD',
          availableBaseMinor: 8,
          frozenBaseMinor: 8,
          totalBaseMinor: 15
        }
      ],
      mandatoryReservedBaseMinor: 0,
      scenario: {
        scenarioId: 'custom',
        name: '0% 舍入一致性',
        description: 'Exact zero-shock rounding check',
        assetClassShockBps: {},
        fxShockBpsByCurrency: {}
      }
    })
    expect(res.shockedTotalAssetsBaseMinor).toBe(15)
    expect(res.shockedNetWorthBaseMinor).toBe(15)
    expect(res.netWorthDeltaBaseMinor).toBe(0)
  })
})
