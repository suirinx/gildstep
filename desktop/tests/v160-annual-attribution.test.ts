import { describe, expect, it } from 'vitest'
import {
  ANNUAL_ATTRIBUTION_PRIVACY_MASK,
  ANNUAL_REPORT_MARKET_GROUPS,
  DEFAULT_REBALANCE_DRIFT_TOLERANCE_BPS,
  DEFAULT_US_DIVIDEND_WITHHOLDING_RATE_BPS,
  US_WASH_SALE_WINDOW_DAYS,
  computeAnnualAttributionPure,
  computeRebalanceExecutionProgressPure,
  formatAnnualAttributionCsv,
  formatAnnualAttributionMarkdown,
  getAnnualAttributionTaxDisclaimer,
  normalizeAnnualReportMarketGroup,
  type AnnualAttributionReport,
  type ComputeAnnualAttributionInput
} from '../src/shared/engine/annualAttribution'
import { parseCsvTable } from '../src/shared/engine/csv'

const EMOJI_RE = /\p{Extended_Pictographic}/u

describe('v1.6.0 Annual Attribution, Multi-Currency FX, FIFO Tax & Wash Sale, and Rebalance Progress Engine', () => {
  it('1. decomposes multi-currency price vs FX gains (USD/HKD/JPY + foreign cash) with zero reconciliation residual', () => {
    // Base currency: CNY (2 decimals)
    // Start holdings (2025-12-31):
    //   1) US AAPL: 100 sh @ $100 = $10,000, USD/CNY = 7.00 -> ¥70,000.00 (7_000_000)
    //   2) USD Cash: $5,000, USD/CNY = 7.00 -> ¥35,000.00 (3_500_000)
    //   3) HK 00700: 100 sh @ HK$300 = HK$30,000, HKD/CNY = 0.90 -> ¥27,000.00 (2_700_000)
    //   4) JP 7203: 100 sh @ ¥2,000 JPY = ¥200,000 JPY (0-decimal minor!), JPY/CNY = 0.048 -> ¥9,600.00 (960_000)
    // Start total = ¥141,600.00 (14_160_000)
    //
    // End holdings (2026-12-31):
    //   1) US AAPL: 100 sh @ $120 = $12,000, USD/CNY = 7.20 -> ¥86,400.00 (8_640_000)
    //   2) USD Cash: $5,000, USD/CNY = 7.20 -> ¥36,000.00 (3_600_000)
    //   3) HK 00700: 100 sh @ HK$280 = HK$28,000, HKD/CNY = 0.92 -> ¥25,760.00 (2_576_000)
    //   4) JP 7203: 100 sh @ ¥2,500 JPY = ¥250,000 JPY, JPY/CNY = 0.050 -> ¥12,500.00 (1_250_000)
    // End total = ¥160,660.00 (16_066_000)
    // Total gain = +¥19,060.00 (+1_906_000)
    //
    // Exact midpoint math:
    //   AAPL price: +$2,000 * 7.10 = +¥14,200.00 (+1_420_000)
    //   HK 00700 price: -HK$2,000 * 0.91 = -¥1,820.00 (-182_000)
    //   JP 7203 price: +¥50,000 JPY * 0.049 = +¥2,450.00 (+245_000)
    //   Total Market Price = +¥14,830.00 (+1_483_000)
    //
    //   USD FX (AAPL + USD Cash): avg local = ($15,000 + $17,000)/2 = $16,000 * (7.20 - 7.00) = +¥3,200.00 (+320_000)
    //   HKD FX: avg local = (30,000 + 28,000)/2 = HK$29,000 * (0.92 - 0.90) = +¥580.00 (+58_000)
    //   JPY FX: avg local = (200,000 + 250,000)/2 = ¥225,000 JPY * (0.050 - 0.048) = +¥450.00 (+45_000)
    //   Total FX = +¥4,230.00 (+423_000)
    //
    //   Price + FX = 14,830 + 4,230 = +¥19,060.00 => Residual = 0!
    const report = computeAnnualAttributionPure({
      year: 2026,
      baseCurrency: 'CNY',
      snapshots: [
        { date: '2025-12-31', netWorthMinor: 14_160_000 },
        { date: '2026-12-31', netWorthMinor: 16_066_000 }
      ],
      startHoldings: [
        { symbol: 'AAPL', market: 'US', currency: 'USD', quantity: 100, localPrice: 100, fxRate: 7.0 },
        { symbol: 'USD_CASH', currency: 'USD', isCash: true, marketValueLocalMinor: 500_000, fxRate: 7.0 },
        { symbol: '00700', market: 'HK', currency: 'HKD', quantity: 100, localPrice: 300, fxRate: 0.9 },
        { symbol: '7203.T', market: 'JP', currency: 'JPY', quantity: 100, localPrice: 2000, fxRate: 0.048 }
      ],
      endHoldings: [
        { symbol: 'AAPL', market: 'US', currency: 'USD', quantity: 100, localPrice: 120, fxRate: 7.2 },
        { symbol: 'USD_CASH', currency: 'USD', isCash: true, marketValueLocalMinor: 500_000, fxRate: 7.2 },
        { symbol: '00700', market: 'HK', currency: 'HKD', quantity: 100, localPrice: 280, fxRate: 0.92 },
        { symbol: '7203', market: 'JP', currency: 'JPY', quantity: 100, localPrice: 2500, fxRate: 0.05 }
      ]
    })

    expect(report.startNetWorthMinor).toBe(14_160_000)
    expect(report.endNetWorthMinor).toBe(16_066_000)
    expect(report.netExternalFlowMinor).toBe(0)
    expect(report.totalGainMinor).toBe(1_906_000)
    expect(report.marketPriceContributionMinor).toBe(1_483_000)
    expect(report.fxCurrencyContributionMinor).toBe(423_000)
    expect(report.dividendInterestMinor).toBe(0)
    expect(report.feesAndWithholdingTaxMinor).toBe(0)
    expect(report.reconciliationResidualMinor).toBe(0)
    expect(report.reconcilesExactly).toBe(true)

    expect(report.fxBreakdown).toHaveLength(3)
    const usdFx = report.fxBreakdown.find((x) => x.currency === 'USD')
    const hkdFx = report.fxBreakdown.find((x) => x.currency === 'HKD')
    const jpyFx = report.fxBreakdown.find((x) => x.currency === 'JPY')
    expect(usdFx).toMatchObject({
      currency: 'USD',
      startFxRate: 7,
      endFxRate: 7.2,
      fxGainMinor: 320_000
    })
    expect(hkdFx?.fxGainMinor).toBe(58_000)
    expect(jpyFx?.fxGainMinor).toBe(45_000)
    expect(report.fxBreakdown.reduce((sum, x) => sum + x.fxGainMinor, 0)).toBe(
      report.fxCurrencyContributionMinor
    )
  })

  it('2. attributes dividends, interest, explicit fees & withholding tax drag, and always preserves waterfall conservation', () => {
    // Start: 100 sh AAPL @ $100, FX=7.0 -> ¥70,000
    // Mid-year:
    //   - Dividend $200 @ FX=7.1 (+¥1,420), explicit US WHT $20 (-¥142), fee $10 (-¥71) -> net cash $170
    //   - Standalone interest ¥500.00 CNY (+50_000), standalone fee ¥30.00 CNY (-3_000) -> net CNY cash +¥470
    // End: 100 sh AAPL @ $110 (FX=7.2 -> ¥79,200) + $170 USD cash (FX=7.2 -> ¥1,224) + ¥470 CNY cash
    // End net worth = ¥80,894.00 (8_089_400)
    const report = computeAnnualAttributionPure({
      year: 2026,
      baseCurrency: 'CNY',
      snapshots: [
        { date: '2025-12-31', netWorthMinor: 7_000_000 },
        { date: '2026-12-31', netWorthMinor: 8_089_400 }
      ],
      startHoldings: [
        { symbol: 'AAPL', market: 'US', currency: 'USD', quantity: 100, localPrice: 100, fxRate: 7.0 }
      ],
      endHoldings: [
        { symbol: 'AAPL', market: 'US', currency: 'USD', quantity: 100, localPrice: 110, fxRate: 7.2 },
        { symbol: 'USD_CASH', currency: 'USD', isCash: true, marketValueLocalMinor: 17_000, fxRate: 7.2 },
        { symbol: 'CNY_CASH', currency: 'CNY', isCash: true, marketValueLocalMinor: 47_000, fxRate: 1.0 }
      ],
      transactions: [
        {
          id: 'div1',
          date: '2026-06-15',
          type: 'dividend',
          market: 'US',
          symbol: 'AAPL',
          currency: 'USD',
          amountLocalMinor: 20_000,
          taxLocalMinor: 2_000,
          feeLocalMinor: 1_000,
          fxRate: 7.1
        },
        {
          id: 'int1',
          date: '2026-09-30',
          type: 'interest',
          market: 'CN_A',
          currency: 'CNY',
          amountLocalMinor: 50_000
        },
        {
          id: 'fee1',
          date: '2026-10-01',
          type: 'fee',
          market: 'CN_A',
          currency: 'CNY',
          amountLocalMinor: 3_000
        }
      ]
    })

    expect(report.totalGainMinor).toBe(1_089_400)
    expect(report.marketPriceContributionMinor).toBe(710_000) // $1,000 * 7.1
    expect(report.fxCurrencyContributionMinor).toBe(211_700) // ($10,500 + $85) * 0.2
    expect(report.dividendInterestMinor).toBe(192_000) // ¥1,420 + ¥500
    expect(report.feesAndWithholdingTaxMinor).toBe(-24_300) // -(¥142 + ¥71 + ¥30)
    expect(report.reconciliationResidualMinor).toBe(0)
    expect(report.reconcilesExactly).toBe(true)
    // Explicit tax was already recorded on div1, so informational fallback estimate is 0
    expect(report.estimatedUsWithholdingTaxMinor).toBe(0)

    const usRow = report.realizedPnl.byMarketMap.US
    expect(usRow.grossDividendsMinor).toBe(142_000)
    expect(usRow.withholdingTaxMinor).toBe(14_200)
    expect(usRow.feesMinor).toBe(7_100)

    // Verify reconciliation residual absorbs unexplained snapshot adjustments without hiding discrepancy
    const withUnexplained = computeAnnualAttributionPure({
      year: 2026,
      baseCurrency: 'CNY',
      snapshots: [
        { date: '2025-12-31', netWorthMinor: 7_000_000 },
        { date: '2026-12-31', netWorthMinor: 8_100_000 } // +¥106.00 extra unexplained adjustment
      ],
      startHoldings: [
        { symbol: 'AAPL', market: 'US', currency: 'USD', quantity: 100, localPrice: 100, fxRate: 7.0 }
      ],
      endHoldings: [
        { symbol: 'AAPL', market: 'US', currency: 'USD', quantity: 100, localPrice: 110, fxRate: 7.2 },
        { symbol: 'USD_CASH', currency: 'USD', isCash: true, marketValueLocalMinor: 17_000, fxRate: 7.2 },
        { symbol: 'CNY_CASH', currency: 'CNY', isCash: true, marketValueLocalMinor: 47_000, fxRate: 1.0 }
      ],
      transactions: [
        {
          id: 'div1',
          date: '2026-06-15',
          type: 'dividend',
          market: 'US',
          symbol: 'AAPL',
          currency: 'USD',
          amountLocalMinor: 20_000,
          taxLocalMinor: 2_000,
          feeLocalMinor: 1_000,
          fxRate: 7.1
        },
        {
          id: 'int1',
          date: '2026-09-30',
          type: 'interest',
          market: 'CN_A',
          currency: 'CNY',
          amountLocalMinor: 50_000
        },
        {
          id: 'fee1',
          date: '2026-10-01',
          type: 'fee',
          market: 'CN_A',
          currency: 'CNY',
          amountLocalMinor: 3_000
        }
      ]
    })
    expect(withUnexplained.reconciliationResidualMinor).toBe(10_600)
    expect(
      withUnexplained.marketPriceContributionMinor +
        withUnexplained.fxCurrencyContributionMinor +
        withUnexplained.dividendInterestMinor +
        withUnexplained.feesAndWithholdingTaxMinor +
        withUnexplained.reconciliationResidualMinor
    ).toBe(withUnexplained.totalGainMinor)
  })

  it('3. estimates informational US dividend withholding tax (default 10% and custom rate) only when explicit tax is absent', () => {
    const baseInput: ComputeAnnualAttributionInput = {
      year: 2026,
      baseCurrency: 'USD',
      snapshots: [
        { date: '2025-12-31', netWorthMinor: 10_000_000 },
        { date: '2026-12-31', netWorthMinor: 10_250_000 }
      ],
      transactions: [
        {
          id: 'us_div_untaxed',
          date: '2026-03-15',
          type: 'DIVIDEND',
          market: 'US',
          symbol: 'MSFT',
          currency: 'USD',
          amountLocalMinor: 100_000 // $1,000.00 -> default 10% est = $100.00 (10_000)
        },
        {
          id: 'us_div_explicit',
          date: '2026-06-15',
          type: 'DIVIDEND',
          market: 'US',
          symbol: 'AAPL',
          currency: 'USD',
          amountLocalMinor: 50_000, // $500.00 with explicit $50 tax
          taxLocalMinor: 5_000
        },
        {
          id: 'hk_div',
          date: '2026-08-20',
          type: 'DIVIDEND',
          market: 'HK',
          symbol: '00700',
          currency: 'USD',
          amountLocalMinor: 100_000 // Non-US -> must NOT trigger US WHT estimate
        }
      ]
    }

    const defaultReport = computeAnnualAttributionPure(baseInput)
    expect(defaultReport.usDividendWithholdingRateBps).toBe(DEFAULT_US_DIVIDEND_WITHHOLDING_RATE_BPS)
    expect(defaultReport.estimatedUsWithholdingTaxMinor).toBe(10_000)
    expect(defaultReport.feesAndWithholdingTaxMinor).toBe(-5_000) // Only explicit tax reduces accounting gain
    expect(defaultReport.realizedPnl.byMarketMap.US.estimatedWithholdingTaxMinor).toBe(10_000)
    expect(defaultReport.realizedPnl.byMarketMap.HK.estimatedWithholdingTaxMinor).toBe(0)

    const custom30Report = computeAnnualAttributionPure({
      ...baseInput,
      usDividendWithholdingRateBps: 3000
    })
    expect(custom30Report.usDividendWithholdingRateBps).toBe(3000)
    expect(custom30Report.estimatedUsWithholdingTaxMinor).toBe(30_000)
  })

  it('4. computes TWR vs XIRR and detects both negative (buying high) and positive (buying the dip) timingCashflowGapBps', () => {
    // Poor timing: H1 +20% (100k -> 120k), deposit +380k on Jul 1 (to 500k), H2 -10% (500k -> 450k)
    // TWR = 1.20 * 0.90 - 1 = +8.00% (+800 bps)
    // Investor put in 480k and ended with 450k (-30k net loss) => XIRR < 0 => timingCashflowGapBps << 0
    const poorTiming = computeAnnualAttributionPure({
      year: 2026,
      baseCurrency: 'USD',
      snapshots: [
        { date: '2025-12-31', netWorthMinor: 10_000_000 },
        { date: '2026-06-30', netWorthMinor: 12_000_000 },
        { date: '2026-07-01', netWorthMinor: 50_000_000 },
        { date: '2026-12-31', netWorthMinor: 45_000_000 }
      ],
      transactions: [
        {
          id: 'dep_mid',
          date: '2026-07-01',
          type: 'deposit',
          currency: 'USD',
          amountLocalMinor: 38_000_000
        }
      ]
    })

    expect(poorTiming.netExternalFlowMinor).toBe(38_000_000)
    expect(poorTiming.totalGainMinor).toBe(-3_000_000)
    expect(poorTiming.twrBps).toBe(800)
    expect(poorTiming.xirrBps).not.toBeNull()
    expect(poorTiming.xirrBps!).toBeLessThan(-900)
    expect(poorTiming.timingCashflowGapBps).toBe(poorTiming.xirrBps! - poorTiming.twrBps!)
    expect(poorTiming.timingCashflowGapBps!).toBeLessThan(-1700)

    // Good timing: H1 -10% (100k -> 90k), deposit +410k on Jul 1 (to 500k), H2 +20% (500k -> 600k)
    // TWR = 0.90 * 1.20 - 1 = +8.00% (+800 bps), XIRR >> +800 bps => timingCashflowGapBps >> 0
    const goodTiming = computeAnnualAttributionPure({
      year: 2026,
      baseCurrency: 'USD',
      snapshots: [
        { date: '2025-12-31', netWorthMinor: 10_000_000, bodExternalCashflowMinor: 0 },
        { date: '2026-06-30', netWorthMinor: 9_000_000, bodExternalCashflowMinor: 0 },
        { date: '2026-07-01', netWorthMinor: 50_000_000, bodExternalCashflowMinor: 41_000_000 },
        { date: '2026-12-31', netWorthMinor: 60_000_000, bodExternalCashflowMinor: 0 }
      ]
    })

    expect(goodTiming.netExternalFlowMinor).toBe(41_000_000)
    expect(goodTiming.totalGainMinor).toBe(9_000_000)
    expect(goodTiming.twrBps).toBe(800)
    expect(goodTiming.xirrBps).not.toBeNull()
    expect(goodTiming.xirrBps!).toBeGreaterThan(2500)
    expect(goodTiming.timingCashflowGapBps).toBe(goodTiming.xirrBps! - goodTiming.twrBps!)
    expect(goodTiming.timingCashflowGapBps!).toBeGreaterThan(1700)
  })

  it('5. returns honest null TWR/XIRR/timingCashflowGapBps when snapshots are insufficient, span < 7d, or valuation breaks occur', () => {
    const noSnaps = computeAnnualAttributionPure({
      year: 2026,
      baseCurrency: 'CNY',
      snapshots: []
    })
    expect(noSnaps.twrBps).toBeNull()
    expect(noSnaps.xirrBps).toBeNull()
    expect(noSnaps.timingCashflowGapBps).toBeNull()

    const singleSnap = computeAnnualAttributionPure({
      year: 2026,
      baseCurrency: 'CNY',
      snapshots: [{ date: '2026-06-01', netWorthMinor: 5_000_000 }]
    })
    expect(singleSnap.twrBps).toBeNull()
    expect(singleSnap.xirrBps).toBeNull()
    expect(singleSnap.timingCashflowGapBps).toBeNull()

    const shortSpan = computeAnnualAttributionPure({
      year: 2026,
      baseCurrency: 'CNY',
      snapshots: [
        { date: '2026-06-01', netWorthMinor: 5_000_000 },
        { date: '2026-06-04', netWorthMinor: 5_100_000 }
      ]
    })
    expect(shortSpan.twrBps).toBe(200)
    expect(shortSpan.xirrBps).toBeNull()
    expect(shortSpan.timingCashflowGapBps).toBeNull()

    const brokenValuation = computeAnnualAttributionPure({
      year: 2026,
      baseCurrency: 'CNY',
      snapshots: [
        { date: '2025-12-31', netWorthMinor: 5_000_000 },
        { date: '2026-06-01', netWorthMinor: 5_200_000, valuationBreakReason: 'missing_price' },
        { date: '2026-12-31', netWorthMinor: 5_600_000 }
      ]
    })
    expect(brokenValuation.twrBps).toBeNull()
    expect(brokenValuation.timingCashflowGapBps).toBeNull()
  })

  it('6. supports calendar year, trailing_12m, and all_time periods accurately', () => {
    const snapshots = [
      { date: '2024-12-31', netWorthMinor: 10_000_000 },
      { date: '2025-06-30', netWorthMinor: 11_000_000 },
      { date: '2025-12-31', netWorthMinor: 12_000_000 },
      { date: '2026-06-30', netWorthMinor: 13_200_000 }
    ]

    const ttm = computeAnnualAttributionPure({
      year: 'trailing_12m',
      asOfDate: '2026-06-30',
      baseCurrency: 'USD',
      snapshots
    })
    expect(ttm.periodStartDate).toBe('2025-07-01')
    expect(ttm.periodEndDate).toBe('2026-06-30')
    expect(ttm.startNetWorthMinor).toBe(11_000_000) // Uses 2025-06-30 prior baseline
    expect(ttm.endNetWorthMinor).toBe(13_200_000)
    expect(ttm.twrBps).toBe(2000) // +20.00%

    const allTime = computeAnnualAttributionPure({
      year: 'all_time',
      baseCurrency: 'USD',
      snapshots
    })
    expect(allTime.periodStartDate).toBe('2024-12-31')
    expect(allTime.periodEndDate).toBe('2026-06-30')
    expect(allTime.startNetWorthMinor).toBe(10_000_000)
    expect(allTime.endNetWorthMinor).toBe(13_200_000)
    expect(allTime.twrBps).toBe(3200) // +32.00% cumulative
  })

  it('7. performs exact FIFO lot matching across multi-year history with <=365d short-term vs >365d long-term split & stock split', () => {
    const report = computeAnnualAttributionPure({
      year: 2026,
      baseCurrency: 'USD',
      transactions: [
        // US AAPL Lot 1: bought 2024-01-10, 50 sh @ $100 ($5,000), consumed by 2025 sell -> MUST NOT enter 2026!
        {
          id: 'b1',
          date: '2024-01-10',
          type: 'BUY',
          market: 'US',
          symbol: 'AAPL',
          currency: 'USD',
          quantity: 50,
          unitPriceLocal: 100
        },
        // US AAPL Lot 2: bought 2025-05-31, 100 sh @ $120 ($12,000) -> sold 2026-06-01 (366 days => LONG-TERM!)
        {
          id: 'b2',
          date: '2025-05-31',
          type: 'BUY',
          market: 'US',
          symbol: 'AAPL',
          currency: 'USD',
          quantity: 100,
          unitPriceLocal: 120
        },
        // 2025 sell consumes Lot 1 completely
        {
          id: 's_prior',
          date: '2025-06-01',
          type: 'SELL',
          market: 'US',
          symbol: 'AAPL',
          currency: 'USD',
          quantity: 50,
          unitPriceLocal: 130
        },
        // US AAPL Lot 3: bought 2025-06-01, 100 sh @ $140 ($14,000) -> sold 2026-06-01 (365 days => SHORT-TERM!)
        {
          id: 'b3',
          date: '2025-06-01',
          type: 'BUY',
          market: 'US',
          symbol: 'AAPL',
          currency: 'USD',
          quantity: 100,
          unitPriceLocal: 140
        },
        // 2026-06-01: sell 150 sh @ $160 ($24,000):
        //   - First 100 sh closes Lot 2 (366d, long-term): $16,000 - $12,000 = +$4,000 (+400_000)
        //   - Next 50 sh closes half of Lot 3 (365d, short-term): $8,000 - $7,000 = +$1,000 (+100_000)
        {
          id: 's2026',
          date: '2026-06-01',
          type: 'SELL',
          market: 'US',
          symbol: 'AAPL',
          currency: 'USD',
          quantity: 150,
          unitPriceLocal: 160
        },
        // CN_ETF maps to CN_A market group + 2-for-1 split test
        {
          id: 'cn_b',
          date: '2025-01-01',
          type: 'BUY',
          market: 'CN_ETF',
          symbol: '510300.SH',
          currency: 'USD',
          quantity: 100,
          unitPriceLocal: 10 // cost = $1,000
        },
        {
          id: 'cn_split',
          date: '2026-01-15',
          type: 'SPLIT',
          market: 'CN_ETF',
          symbol: '510300',
          currency: 'USD',
          quantity: 2 // now 200 sh, still $1,000 cost
        },
        {
          id: 'cn_s',
          date: '2026-03-01',
          type: 'SELL',
          market: 'CN_ETF',
          symbol: 'SH510300',
          currency: 'USD',
          quantity: 100,
          unitPriceLocal: 7 // proceeds $700 - cost $500 = +$200 (+20_000), long-term (>365d)
        }
      ]
    })

    const us = report.realizedPnl.byMarketMap.US
    expect(us.closedLotsCount).toBe(2)
    expect(us.longTermGainMinor).toBe(400_000)
    expect(us.shortTermGainMinor).toBe(100_000)
    expect(us.realizedGainMinor).toBe(500_000)

    const cn = report.realizedPnl.byMarketMap.CN_A
    expect(cn.closedLotsCount).toBe(1)
    expect(cn.longTermGainMinor).toBe(20_000)
    expect(cn.shortTermGainMinor).toBe(0)
    expect(cn.realizedGainMinor).toBe(20_000)

    expect(report.realizedPnl.totals.realizedGainMinor).toBe(520_000)
    expect(report.realizedPnl.totals.closedLotsCount).toBe(3)
    expect(normalizeAnnualReportMarketGroup('CN_OTC_FUND')).toBe('CN_A')
    expect(normalizeAnnualReportMarketGroup('CRYPTO')).toBe('OTHER')
    expect(ANNUAL_REPORT_MARKET_GROUPS).toEqual(['CN_A', 'HK', 'US', 'JP', 'KR', 'OTHER'])
  })

  it('8. detects US 30-day post-sale wash sales (including exact +30d boundary and partial replacement) and ignores +31d', () => {
    const report = computeAnnualAttributionPure({
      year: 2026,
      baseCurrency: 'USD',
      transactions: [
        // TSLA: bought 2025-01-10 (100 sh @ $200 = $20,000)
        // Sold 2026-06-01 (100 sh @ $150 = $15,000 -> -$5,000 loss)
        // Partial re-buy 2026-07-01 (+30d exact boundary!, 40 sh @ $155) -> 40% ($2,000) disallowed!
        {
          id: 'tsla_orig',
          date: '2025-01-10',
          type: 'BUY',
          market: 'US',
          symbol: 'TSLA',
          currency: 'USD',
          quantity: 100,
          unitPriceLocal: 200
        },
        {
          id: 'tsla_sell',
          date: '2026-06-01',
          type: 'SELL',
          market: 'US',
          symbol: 'TSLA',
          currency: 'USD',
          quantity: 100,
          unitPriceLocal: 150
        },
        {
          id: 'tsla_rebuy_30d',
          date: '2026-07-01',
          type: 'BUY',
          market: 'US',
          symbol: 'TSLA',
          currency: 'USD',
          quantity: 40,
          unitPriceLocal: 155
        },
        // NVDA: bought 2025-01-10, sold at loss 2026-06-01, re-bought 2026-07-02 (+31d -> SAFE!)
        {
          id: 'nvda_orig',
          date: '2025-01-10',
          type: 'BUY',
          market: 'US',
          symbol: 'NVDA',
          currency: 'USD',
          quantity: 50,
          unitPriceLocal: 120
        },
        {
          id: 'nvda_sell',
          date: '2026-06-01',
          type: 'SELL',
          market: 'US',
          symbol: 'NVDA',
          currency: 'USD',
          quantity: 50,
          unitPriceLocal: 100
        },
        {
          id: 'nvda_rebuy_31d',
          date: '2026-07-02',
          type: 'BUY',
          market: 'US',
          symbol: 'NVDA',
          currency: 'USD',
          quantity: 50,
          unitPriceLocal: 102
        }
      ]
    })

    expect(US_WASH_SALE_WINDOW_DAYS).toBe(30)
    expect(report.washSaleFlags).toHaveLength(1)
    expect(report.washSaleFlags[0]).toEqual({
      symbol: 'TSLA',
      saleDate: '2026-06-01',
      realizedLossMinor: 500_000,
      replacementBuyDate: '2026-07-01',
      daysApart: 30,
      windowDirection: 'post_sale',
      affectedQuantity: 40,
      estimatedDisallowedLossMinor: 200_000
    })
  })

  it('9. detects US pre-sale (-30d) wash sales, cross-year replacement buys, DRIP, and canonical ticker aliases (BRK-B === US.BRK.B)', () => {
    const report = computeAnnualAttributionPure({
      year: 2026,
      baseCurrency: 'USD',
      transactions: [
        // Pre-sale wash sale with ticker alias normalization:
        // Lot 1 bought 2024-06-01 ('BRK-B', 100 sh @ $400)
        // Lot 2 bought 2026-03-03 ('US.BRK.B', 60 sh @ $360) -> 12 days BEFORE loss sale!
        // Lot 1 sold 2026-03-15 ('brk.b', 100 sh @ $350 -> -$5,000 loss)
        {
          id: 'brk_orig',
          date: '2024-06-01',
          type: 'BUY',
          market: 'US',
          symbol: 'BRK-B',
          currency: 'USD',
          quantity: 100,
          unitPriceLocal: 400
        },
        {
          id: 'brk_presale_buy',
          date: '2026-03-03',
          type: 'BUY',
          market: 'US',
          symbol: 'US.BRK.B',
          currency: 'USD',
          quantity: 60,
          unitPriceLocal: 360
        },
        {
          id: 'brk_sell_loss',
          date: '2026-03-15',
          type: 'SELL',
          market: 'US',
          symbol: 'brk.b',
          currency: 'USD',
          quantity: 100,
          unitPriceLocal: 350
        },
        // Cross-year post-sale DRIP wash sale:
        // Bought 2025-01-01 (100 sh @ $100), sold at loss 2026-12-20 (100 sh @ $80 -> -$2,000),
        // DRIP on 2027-01-10 (+21d in NEXT year, 25 sh) -> 25% ($500) disallowed!
        {
          id: 'voo_orig',
          date: '2025-01-01',
          type: 'BUY',
          market: 'US',
          symbol: 'VOO',
          currency: 'USD',
          quantity: 100,
          unitPriceLocal: 100
        },
        {
          id: 'voo_sell_dec',
          date: '2026-12-20',
          type: 'SELL',
          market: 'US',
          symbol: 'VOO',
          currency: 'USD',
          quantity: 100,
          unitPriceLocal: 80
        },
        {
          id: 'voo_drip_jan_next_yr',
          date: '2027-01-10',
          type: 'DRIP',
          market: 'US',
          symbol: 'VOO',
          currency: 'USD',
          quantity: 25,
          unitPriceLocal: 82
        }
      ]
    })

    expect(report.washSaleFlags).toHaveLength(2)

    const brkFlag = report.washSaleFlags.find((f) => f.symbol === 'BRK.B')
    expect(brkFlag).toEqual({
      symbol: 'BRK.B',
      saleDate: '2026-03-15',
      realizedLossMinor: 500_000,
      replacementBuyDate: '2026-03-03',
      daysApart: -12,
      windowDirection: 'pre_sale',
      affectedQuantity: 60,
      estimatedDisallowedLossMinor: 300_000
    })

    const vooFlag = report.washSaleFlags.find((f) => f.symbol === 'VOO')
    expect(vooFlag).toEqual({
      symbol: 'VOO',
      saleDate: '2026-12-20',
      realizedLossMinor: 200_000,
      replacementBuyDate: '2027-01-10',
      daysApart: 21,
      windowDirection: 'post_sale',
      affectedQuantity: 25,
      estimatedDisallowedLossMinor: 50_000
    })
  })

  it('10. enforces zero false-positive wash sales for non-US markets, gain sales, single-lot full exits, and already-closed prior lots', () => {
    const report = computeAnnualAttributionPure({
      year: 2026,
      baseCurrency: 'USD',
      transactions: [
        // 1) Non-US markets (CN_A, HK, JP, KR) loss sale + immediate re-buy 3 days later -> NEVER US wash sale
        { id: 'cn1', date: '2025-01-01', type: 'BUY', market: 'CN_A', symbol: '600519', currency: 'USD', quantity: 10, unitPriceLocal: 200 },
        { id: 'cn2', date: '2026-04-01', type: 'SELL', market: 'CN_A', symbol: '600519', currency: 'USD', quantity: 10, unitPriceLocal: 150 },
        { id: 'cn3', date: '2026-04-04', type: 'BUY', market: 'CN_A', symbol: '600519', currency: 'USD', quantity: 10, unitPriceLocal: 152 },
        { id: 'hk1', date: '2025-01-01', type: 'BUY', market: 'HK', symbol: '00700', currency: 'USD', quantity: 100, unitPriceLocal: 50 },
        { id: 'hk2', date: '2026-04-01', type: 'SELL', market: 'HK', symbol: '00700', currency: 'USD', quantity: 100, unitPriceLocal: 40 },
        { id: 'hk3', date: '2026-04-03', type: 'BUY', market: 'HK', symbol: '00700', currency: 'USD', quantity: 100, unitPriceLocal: 41 },
        { id: 'jp1', date: '2025-01-01', type: 'BUY', market: 'JP', symbol: '7203.T', currency: 'USD', quantity: 100, unitPriceLocal: 20 },
        { id: 'jp2', date: '2026-04-01', type: 'SELL', market: 'JP', symbol: '7203.T', currency: 'USD', quantity: 100, unitPriceLocal: 15 },
        { id: 'jp3', date: '2026-04-05', type: 'BUY', market: 'JP', symbol: '7203.T', currency: 'USD', quantity: 100, unitPriceLocal: 16 },
        { id: 'kr1', date: '2025-01-01', type: 'BUY', market: 'KR', symbol: '005930.KS', currency: 'USD', quantity: 100, unitPriceLocal: 60 },
        { id: 'kr2', date: '2026-04-01', type: 'SELL', market: 'KR', symbol: '005930.KS', currency: 'USD', quantity: 100, unitPriceLocal: 50 },
        { id: 'kr3', date: '2026-04-05', type: 'BUY', market: 'KR', symbol: '005930.KS', currency: 'USD', quantity: 100, unitPriceLocal: 51 },

        // 2) US GAIN sale + immediate re-buy -> NOT a wash sale
        { id: 'usg1', date: '2025-01-01', type: 'BUY', market: 'US', symbol: 'MSFT', currency: 'USD', quantity: 50, unitPriceLocal: 300 },
        { id: 'usg2', date: '2026-05-01', type: 'SELL', market: 'US', symbol: 'MSFT', currency: 'USD', quantity: 50, unitPriceLocal: 400 },
        { id: 'usg3', date: '2026-05-05', type: 'BUY', market: 'US', symbol: 'MSFT', currency: 'USD', quantity: 50, unitPriceLocal: 405 },

        // 3) Single US lot bought 10d earlier and completely sold at a loss with NO other buy -> NOT a wash sale
        { id: 'uss1', date: '2026-07-01', type: 'BUY', market: 'US', symbol: 'AMZN', currency: 'USD', quantity: 20, unitPriceLocal: 200 },
        { id: 'uss2', date: '2026-07-11', type: 'SELL', market: 'US', symbol: 'AMZN', currency: 'USD', quantity: 20, unitPriceLocal: 180 },

        // 4) Prior lot bought & ALREADY closed before second lot was bought & sold at loss -> NOT a wash sale
        { id: 'seq1', date: '2026-08-01', type: 'BUY', market: 'US', symbol: 'META', currency: 'USD', quantity: 10, unitPriceLocal: 500 },
        { id: 'seq2', date: '2026-08-05', type: 'SELL', market: 'US', symbol: 'META', currency: 'USD', quantity: 10, unitPriceLocal: 520 },
        { id: 'seq3', date: '2026-08-10', type: 'BUY', market: 'US', symbol: 'META', currency: 'USD', quantity: 10, unitPriceLocal: 515 },
        { id: 'seq4', date: '2026-08-20', type: 'SELL', market: 'US', symbol: 'META', currency: 'USD', quantity: 10, unitPriceLocal: 480 }
      ]
    })

    expect(report.washSaleFlags).toHaveLength(0)
    expect(report.realizedPnl.byMarketMap.CN_A.realizedGainMinor).toBe(-50_000)
    expect(report.realizedPnl.byMarketMap.HK.realizedGainMinor).toBe(-100_000)
    expect(report.realizedPnl.byMarketMap.JP.realizedGainMinor).toBe(-50_000)
    expect(report.realizedPnl.byMarketMap.KR.realizedGainMinor).toBe(-100_000)
    expect(report.taxDisclaimer.en).toContain('NOT tax')
    expect(report.taxDisclaimer.zh).toContain('不构成税务')
    expect(EMOJI_RE.test(report.taxDisclaimer.en)).toBe(false)
    expect(EMOJI_RE.test(report.taxDisclaimer.zh)).toBe(false)
  })

  it('11. tracks rebalance execution progress across all 4 bucket statuses, alignmentScore, maxAbsDriftBps, and lookback filtering', () => {
    // Total portfolio = 10,000,000 (100,000.00 CNY)
    // Targets: equity_us 4000, equity_cn 2000, fixed_income 3000, gold 1000
    // Current:
    //   equity_us: 4,100,000 (4100 bps, drift +100 <= 200) -> 'on_target', suggestedDeltaMinor = 0
    //   equity_cn: 1,400,000 (1400 bps, drift -600 < -200) + recent rebalance BUY -> 'in_progress', suggestedDeltaMinor = +600_000
    //   fixed_income: 2,500,000 (2500 bps, drift -500 < -200), no recent buy (only stale trade > 30d ago) -> 'needs_buy', suggestedDeltaMinor = +500_000
    //   gold: 2,000,000 (2000 bps, drift +1000 > +200), non-corrective buy trade does NOT make it in_progress -> 'needs_trim', suggestedDeltaMinor = -1_000_000
    // One-way drift = (100 + 600 + 500 + 1000) / 2 = 1100 bps => alignmentScore = 100 - 11 = 89
    const progress = computeRebalanceExecutionProgressPure({
      baseCurrency: 'CNY',
      driftToleranceBps: DEFAULT_REBALANCE_DRIFT_TOLERANCE_BPS,
      asOfDate: '2026-12-14',
      lookbackDays: 30,
      locale: 'en',
      targets: {
        equity_us: 4000,
        equity_cn: 2000,
        fixed_income: 3000,
        gold: 1000
      },
      currentBuckets: {
        equity_us: 4_100_000,
        equity_cn: 1_400_000,
        fixed_income: 2_500_000,
        gold: 2_000_000
      },
      recentTrades: [
        { id: 't1', date: '2026-12-10', bucketKey: 'equity_cn', side: 'buy', amountBaseMinor: 200_000 },
        { id: 't2', date: '2026-10-01', bucketKey: 'fixed_income', side: 'buy', amountBaseMinor: 100_000 }, // stale > 30d
        { id: 't3', date: '2026-12-12', bucketKey: 'gold', side: 'buy', amountBaseMinor: 50_000 }, // wrong direction for overweight!
        { id: 't4', date: '2026-12-12', bucketKey: 'gold', side: 'sell', amountBaseMinor: 50_000, isRebalanceTrade: false } // excluded non-rebalance
      ]
    })

    expect(progress.totalPortfolioValueMinor).toBe(10_000_000)
    expect(progress.maxAbsDriftBps).toBe(1000)
    expect(progress.alignmentScore).toBe(89)
    expect(progress.onTargetCount).toBe(1)
    expect(progress.inProgressCount).toBe(1)
    expect(progress.needsActionCount).toBe(2)

    const byKey = new Map(progress.buckets.map((b) => [b.bucketKey, b]))
    expect(byKey.get('equity_us')).toMatchObject({
      targetWeightBps: 4000,
      currentWeightBps: 4100,
      driftBps: 100,
      status: 'on_target',
      suggestedDeltaMinor: 0,
      recentRebalanceTradesCount: 0
    })
    expect(byKey.get('equity_cn')).toMatchObject({
      targetWeightBps: 2000,
      currentWeightBps: 1400,
      driftBps: -600,
      status: 'in_progress',
      suggestedDeltaMinor: 600_000,
      recentRebalanceTradesCount: 1
    })
    expect(byKey.get('fixed_income')).toMatchObject({
      targetWeightBps: 3000,
      currentWeightBps: 2500,
      driftBps: -500,
      status: 'needs_buy',
      suggestedDeltaMinor: 500_000,
      recentRebalanceTradesCount: 0
    })
    expect(byKey.get('gold')).toMatchObject({
      targetWeightBps: 1000,
      currentWeightBps: 2000,
      driftBps: 1000,
      status: 'needs_trim',
      suggestedDeltaMinor: -1_000_000,
      recentRebalanceTradesCount: 1
    })

    // Boundary checks: perfect alignment => 100; total mismatch => 0
    const perfect = computeRebalanceExecutionProgressPure({
      baseCurrency: 'USD',
      targets: [
        { bucketKey: 'equity_us', label: 'US Equity', targetWeightBps: 6000 },
        { bucketKey: 'fixed_income', label: 'Bonds', targetWeightBps: 4000 }
      ],
      currentBuckets: [
        { bucketKey: 'equity_us', valueBaseMinor: 6_000_000 },
        { bucketKey: 'fixed_income', valueBaseMinor: 4_000_000 }
      ]
    })
    expect(perfect.alignmentScore).toBe(100)
    expect(perfect.maxAbsDriftBps).toBe(0)

    const totallyMisaligned = computeRebalanceExecutionProgressPure({
      baseCurrency: 'USD',
      targets: { equity_us: 10_000, cash: 0 },
      currentBuckets: { equity_us: 0, cash: 5_000_000 }
    })
    expect(totallyMisaligned.alignmentScore).toBe(0)
    expect(totallyMisaligned.maxAbsDriftBps).toBe(10_000)
  })

  it('12. formats clean bilingual CSV and Markdown reports with spreadsheet formula injection neutralization and zero emoji/forbidden copy', () => {
    const report = computeAnnualAttributionPure({
      year: 2026,
      baseCurrency: 'CNY',
      snapshots: [
        { date: '2025-12-31', netWorthMinor: 10_000_000 },
        { date: '2026-12-31', netWorthMinor: 11_500_000 }
      ],
      startHoldings: [
        { symbol: 'AAPL', market: 'US', currency: 'USD', quantity: 100, localPrice: 100, fxRate: 7.0 },
        { symbol: 'CNY_CASH', currency: 'CNY', isCash: true, marketValueLocalMinor: 3_000_000, fxRate: 1.0 }
      ],
      endHoldings: [
        { symbol: 'AAPL', market: 'US', currency: 'USD', quantity: 100, localPrice: 115, fxRate: 7.2 },
        { symbol: 'CNY_CASH', currency: 'CNY', isCash: true, marketValueLocalMinor: 3_220_000, fxRate: 1.0 }
      ],
      transactions: [
        {
          id: 'orig_tsla',
          date: '2025-01-10',
          type: 'BUY',
          market: 'US',
          symbol: 'TSLA',
          currency: 'USD',
          quantity: 10,
          unitPriceLocal: 250,
          fxRate: 7.0
        },
        {
          id: 'sell_tsla',
          date: '2026-05-10',
          type: 'SELL',
          market: 'US',
          symbol: 'TSLA',
          currency: 'USD',
          quantity: 10,
          unitPriceLocal: 200,
          fxRate: 7.0
        },
        {
          id: 'rebuy_tsla',
          date: '2026-05-20',
          type: 'BUY',
          market: 'US',
          symbol: 'TSLA',
          currency: 'USD',
          quantity: 10,
          unitPriceLocal: 205,
          fxRate: 7.0
        }
      ],
      rebalanceInput: {
        baseCurrency: 'CNY',
        targets: [
          { bucketKey: 'equity_us', label: '=HYPERLINK("https://evil.example","US")', targetWeightBps: 7000 },
          { bucketKey: 'cash', label: 'Cash Reserve', targetWeightBps: 3000 }
        ],
        currentBuckets: { equity_us: 8_280_000, cash: 3_220_000 }
      }
    })

    const csvEn = formatAnnualAttributionCsv(report, 'en')
    const csvZh = formatAnnualAttributionCsv(report, 'zh-CN', { includeUtf8Bom: true })
    const mdEn = formatAnnualAttributionMarkdown(report, 'en')
    const mdZh = formatAnnualAttributionMarkdown(report, 'zh-CN')

    expect(csvZh.startsWith('\uFEFF')).toBe(true)
    const parsedEn = parseCsvTable(csvEn)
    expect(parsedEn.headers).toEqual([
      'section',
      'key',
      'label',
      'currency',
      'amount',
      'bps',
      'rate_or_pct',
      'count',
      'detail'
    ])
    // Every parsed CSV row has uniform 9 columns
    for (const row of parsedEn.rows) {
      expect(row).toHaveLength(9)
    }

    // Spreadsheet formula injection in bucket label MUST be neutralized with leading apostrophe
    const injectedBucketRow = parsedEn.rows.find(
      (r) => r[0] === 'rebalance_bucket' && r[1] === 'equity_us'
    )
    expect(injectedBucketRow).toBeDefined()
    expect(injectedBucketRow![2].startsWith("'=HYPERLINK(")).toBe(true)

    expect(mdEn).toContain('## 1. Return Attribution Waterfall')
    expect(mdEn).toContain('## 2. Multi-Currency FX Breakdown')
    expect(mdEn).toContain('## 3. Realized P&L (FIFO) & Income Summary by Market')
    expect(mdEn).toContain('## 4. US 30-Day Wash Sale Flags')
    expect(mdEn).toContain('## 5. Rebalance Execution Progress')
    expect(mdEn).toContain(getAnnualAttributionTaxDisclaimer('en'))

    expect(mdZh).toContain('## 1. 收益归因瀑布分解')
    expect(mdZh).toContain('## 4. 美股 30 天洗售（Wash Sale）提醒')
    expect(mdZh).toContain(getAnnualAttributionTaxDisclaimer('zh-CN'))

    for (const output of [csvEn, csvZh, mdEn, mdZh]) {
      expect(output.length).toBeGreaterThan(0)
      expect(EMOJI_RE.test(output)).toBe(false)
    }
  })

  it('13. privacyMask: true redacts ALL monetary amounts as *** with ZERO amount leakage while keeping percentages/bps/ratios/counts intact', () => {
    // Construct a report using distinctive canary monetary numbers across EVERY section
    const report: AnnualAttributionReport = computeAnnualAttributionPure({
      year: 2026,
      baseCurrency: 'CNY',
      snapshots: [
        { date: '2025-12-31', netWorthMinor: 87_654_321 }, // ¥876,543.21
        { date: '2026-06-30', netWorthMinor: 92_345_678 }, // ¥923,456.78
        { date: '2026-12-31', netWorthMinor: 104_321_987 } // ¥1,043,219.87
      ],
      startHoldings: [
        { symbol: 'AAPL', market: 'US', currency: 'USD', marketValueLocalMinor: 7_654_321, fxRate: 7.12 },
        { symbol: 'CNY_CASH', currency: 'CNY', isCash: true, marketValueLocalMinor: 33_155_555, fxRate: 1.0 }
      ],
      endHoldings: [
        { symbol: 'AAPL', market: 'US', currency: 'USD', marketValueLocalMinor: 8_876_543, fxRate: 7.34 },
        { symbol: 'CNY_CASH', currency: 'CNY', isCash: true, marketValueLocalMinor: 39_168_161, fxRate: 1.0 }
      ],
      transactions: [
        {
          id: 'dep_canary',
          date: '2026-04-15',
          type: 'DEPOSIT',
          currency: 'CNY',
          amountLocalMinor: 5_432_199 // ¥54,321.99
        },
        {
          id: 'div_canary',
          date: '2026-06-20',
          type: 'DIVIDEND',
          market: 'US',
          symbol: 'AAPL',
          currency: 'USD',
          amountLocalMinor: 432_187, // $4,321.87 -> no explicit tax => triggers informational WHT estimate!
          fxRate: 7.25
        },
        {
          id: 'fee_canary',
          date: '2026-08-01',
          type: 'FEE',
          market: 'US',
          currency: 'CNY',
          amountLocalMinor: 98_765 // ¥987.65
        },
        {
          id: 'ws_buy_old',
          date: '2024-03-01',
          type: 'BUY',
          market: 'US',
          symbol: 'NVDA',
          currency: 'USD',
          quantity: 100,
          amountLocalMinor: 2_468_135,
          fxRate: 7.1
        },
        {
          id: 'ws_sell_loss',
          date: '2026-09-10',
          type: 'SELL',
          market: 'US',
          symbol: 'NVDA',
          currency: 'USD',
          quantity: 100,
          amountLocalMinor: 1_975_311,
          fxRate: 7.2
        },
        {
          id: 'ws_rebuy',
          date: '2026-09-25',
          type: 'BUY',
          market: 'US',
          symbol: 'NVDA',
          currency: 'USD',
          quantity: 75,
          amountLocalMinor: 1_512_345,
          fxRate: 7.2
        }
      ],
      rebalanceInput: {
        baseCurrency: 'CNY',
        targets: { equity_us: 6000, cash: 4000 },
        currentBuckets: { equity_us: 65_153_826, cash: 39_168_161 },
        recentTrades: [
          { id: 'rt1', date: '2026-12-10', bucketKey: 'cash', side: 'buy', amountBaseMinor: 1_111_111 }
        ]
      }
    })

    // Collect every single monetary amount (both minor integer strings & formatted major strings) as privacy canaries
    const monetaryMinors: number[] = [
      report.startNetWorthMinor,
      report.endNetWorthMinor,
      report.netExternalFlowMinor,
      report.totalGainMinor,
      report.marketPriceContributionMinor,
      report.fxCurrencyContributionMinor,
      report.dividendInterestMinor,
      report.feesAndWithholdingTaxMinor,
      report.reconciliationResidualMinor,
      report.estimatedUsWithholdingTaxMinor,
      ...report.fxBreakdown.flatMap((f) => [f.exposureAvgMinor, f.fxGainMinor]),
      ...report.realizedPnl.byMarket.flatMap((m) => [
        m.realizedGainMinor,
        m.shortTermGainMinor,
        m.longTermGainMinor,
        m.grossDividendsMinor,
        m.withholdingTaxMinor,
        m.feesMinor
      ]),
      ...report.washSaleFlags.flatMap((w) => [w.realizedLossMinor, w.estimatedDisallowedLossMinor]),
      ...(report.rebalanceProgress
        ? [
            report.rebalanceProgress.totalPortfolioValueMinor,
            ...report.rebalanceProgress.buckets.map((b) => b.suggestedDeltaMinor)
          ]
        : [])
    ].filter((n) => Math.abs(n) >= 100) // Non-trivial amounts (>= ¥1.00)

    const forbiddenStrings = new Set<string>()
    for (const m of monetaryMinors) {
      const abs = Math.abs(m)
      forbiddenStrings.add(String(abs))
      const majorPlain = (abs / 100).toFixed(2)
      forbiddenStrings.add(majorPlain)
      const [intPart, fracPart] = majorPlain.split('.')
      const grouped = `${intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${fracPart}`
      forbiddenStrings.add(grouped)
    }

    const maskedOutputs = [
      formatAnnualAttributionCsv(report, 'en', { privacyMask: true }),
      formatAnnualAttributionCsv(report, 'zh-CN', { privacyMask: true }),
      formatAnnualAttributionMarkdown(report, 'en', { privacyMask: true }),
      formatAnnualAttributionMarkdown(report, 'zh-CN', { privacyMask: true })
    ]

    for (const out of maskedOutputs) {
      expect(out).toContain(ANNUAL_ATTRIBUTION_PRIVACY_MASK)
      for (const canary of forbiddenStrings) {
        expect(out).not.toContain(canary)
      }
      // Currency symbols must NOT prefix *** (no ¥*** or $***)
      expect(out).not.toMatch(/[¥$€£₩]\*\*\*/)
    }

    // Verify percentages, bps, FX rates, counts, and alignment score remain INTACT under privacyMask: true!
    const maskedCsvEn = maskedOutputs[0]
    const maskedMdEn = maskedOutputs[2]
    expect(report.twrBps).not.toBeNull()
    expect(report.xirrBps).not.toBeNull()
    expect(report.timingCashflowGapBps).not.toBeNull()
    expect(maskedCsvEn).toContain(`${report.twrBps}`)
    expect(maskedCsvEn).toContain(`${report.xirrBps}`)
    expect(maskedCsvEn).toContain(`${report.rebalanceProgress!.alignmentScore}/100`)
    expect(maskedCsvEn).toContain('+15d') // Wash sale daysApart preserved
    expect(maskedCsvEn).toContain(',75,') // Wash sale affectedQuantity count preserved

    expect(maskedMdEn).toContain(`${report.twrBps} bps`)
    expect(maskedMdEn).toContain(`${report.xirrBps} bps`)
    expect(maskedMdEn).toContain(`${report.timingCashflowGapBps} bps`)
    expect(maskedMdEn).toContain('7.1200') // Start FX rate preserved
    expect(maskedMdEn).toContain('7.3400') // End FX rate preserved
    expect(maskedMdEn).toContain(`${report.rebalanceProgress!.alignmentScore} / 100`)
    expect(maskedMdEn).toContain('+15d')
  })

  it('14. conserves disallowed wash sale loss across multiple partial replacements with zero rounding dust and caps over-sized replacement buys', () => {
    const report = computeAnnualAttributionPure({
      year: 2026,
      baseCurrency: 'USD',
      transactions: [
        // 30 sh sold at -$100.00 loss (10_000 minor), matched by three 10-share buys -> 3333 + 3333 + 3334 = 10_000 exact!
        { id: 'a_orig', date: '2025-01-01', type: 'BUY', market: 'US', symbol: 'AMD', currency: 'USD', quantity: 30, amountLocalMinor: 40_000 },
        { id: 'a_sell', date: '2026-06-01', type: 'SELL', market: 'US', symbol: 'AMD', currency: 'USD', quantity: 30, amountLocalMinor: 30_000 },
        { id: 'a_r1', date: '2026-06-05', type: 'BUY', market: 'US', symbol: 'AMD', currency: 'USD', quantity: 10, amountLocalMinor: 10_000 },
        { id: 'a_r2', date: '2026-06-12', type: 'BUY', market: 'US', symbol: 'AMD', currency: 'USD', quantity: 10, amountLocalMinor: 10_000 },
        { id: 'a_r3', date: '2026-06-20', type: 'BUY', market: 'US', symbol: 'AMD', currency: 'USD', quantity: 10, amountLocalMinor: 10_000 },

        // 50 sh sold at -$500.00 loss, over-sized 120-share re-buy -> capped at 50 sh & 100% loss
        { id: 'b_orig', date: '2025-01-01', type: 'BUY', market: 'US', symbol: 'INTC', currency: 'USD', quantity: 50, amountLocalMinor: 150_000 },
        { id: 'b_sell', date: '2026-07-01', type: 'SELL', market: 'US', symbol: 'INTC', currency: 'USD', quantity: 50, amountLocalMinor: 100_000 },
        { id: 'b_rebuy', date: '2026-07-08', type: 'BUY', market: 'US', symbol: 'INTC', currency: 'USD', quantity: 120, amountLocalMinor: 240_000 }
      ]
    })

    const amdFlags = report.washSaleFlags.filter((f) => f.symbol === 'AMD')
    expect(amdFlags).toHaveLength(3)
    expect(amdFlags.reduce((sum, f) => sum + f.affectedQuantity, 0)).toBe(30)
    expect(amdFlags.reduce((sum, f) => sum + f.estimatedDisallowedLossMinor, 0)).toBe(10_000)

    const intcFlags = report.washSaleFlags.filter((f) => f.symbol === 'INTC')
    expect(intcFlags).toHaveLength(1)
    expect(intcFlags[0].affectedQuantity).toBe(50)
    expect(intcFlags[0].estimatedDisallowedLossMinor).toBe(50_000)
  })

  it('15. catches same-day US wash sale (daysApart === 0) and preserves exact FIFO cost basis across partial lot exits', () => {
    const report = computeAnnualAttributionPure({
      year: 2026,
      baseCurrency: 'USD',
      transactions: [
        // 30 sh bought for $3,000 + $1 fee = 300_100 cost basis; sold in 3 equal tranches of 10 sh
        { id: 'p_buy', date: '2025-01-10', type: 'BUY', market: 'US', symbol: 'GOOGL', currency: 'USD', quantity: 30, amountLocalMinor: 300_000, feeLocalMinor: 100 },
        { id: 'p_s1', date: '2026-04-01', type: 'SELL', market: 'US', symbol: 'GOOGL', currency: 'USD', quantity: 10, amountLocalMinor: 110_000 },
        { id: 'p_s2', date: '2026-05-01', type: 'SELL', market: 'US', symbol: 'GOOGL', currency: 'USD', quantity: 10, amountLocalMinor: 110_000 },
        { id: 'p_s3', date: '2026-06-01', type: 'SELL', market: 'US', symbol: 'GOOGL', currency: 'USD', quantity: 10, amountLocalMinor: 110_000 },

        // Same-day replacement buy (seqInDay: sell first, re-buy same day)
        { id: 'sd_orig', date: '2025-01-01', type: 'BUY', market: 'US', symbol: 'QQQ', currency: 'USD', quantity: 20, unitPriceLocal: 500 },
        { id: 'sd_sell', date: '2026-08-15', seqInDay: 1, type: 'SELL', market: 'US', symbol: 'QQQ', currency: 'USD', quantity: 20, unitPriceLocal: 450 },
        { id: 'sd_rebuy', date: '2026-08-15', seqInDay: 2, type: 'BUY', market: 'US', symbol: 'QQQ', currency: 'USD', quantity: 20, unitPriceLocal: 451 }
      ]
    })

    const googlLots = report.realizedPnl.closedLots.filter((l) => l.symbol === 'GOOGL')
    expect(googlLots).toHaveLength(3)
    expect(googlLots.reduce((sum, l) => sum + l.costBasisBaseMinor, 0)).toBe(300_100)
    expect(googlLots.reduce((sum, l) => sum + l.gainBaseMinor, 0)).toBe(330_000 - 300_100)

    const qqqFlags = report.washSaleFlags.filter((f) => f.symbol === 'QQQ')
    expect(qqqFlags).toHaveLength(1)
    expect(qqqFlags[0]).toMatchObject({
      symbol: 'QQQ',
      saleDate: '2026-08-15',
      replacementBuyDate: '2026-08-15',
      daysApart: 0,
      windowDirection: 'same_day',
      affectedQuantity: 20,
      realizedLossMinor: 100_000,
      estimatedDisallowedLossMinor: 100_000
    })
  })
})
