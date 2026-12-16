import { describe, expect, it } from 'vitest'
import {
  CURATED_MULTI_MARKET_SEED_CATALOG,
  findFundsByHolding,
  findFundsByTheme,
  mergeLocalAndRemoteSearchResults,
  searchMultiMarketCatalog
} from '../../src/shared/engine/instrumentSearch'
import {
  computeDeviationStats,
  computeQdiiReferenceEstimate,
  recordEstimateVsOfficial
} from '../../src/shared/engine/qdiiEstimator'
import {
  aggregateLookthroughBySectorAndRegion,
  computeMultiFundOverlapMatrix,
  computeQuarterlyHoldingsDiff,
  computeRecursiveLookthrough
} from '../../src/shared/engine/lookthrough'
import {
  buildCalendarIcs,
  computeIndexDrawdownFromHigh,
  getAllMajorMarketStatuses,
  getMarketHolidayAndSessionStatus,
  matchCalendarEventsToPortfolio
} from '../../src/shared/engine/marketCalendar'
import {
  buildRepresentativeDcaSeries,
  runDcaBacktest
} from '../../src/shared/engine/dcaBacktest'
import { PRICE_SCALE, QTY_SCALE } from '../../src/shared/engine/money'

describe('Wave C Shared Analytics & Parity Engines (A06 / C01 / C02 / C03 / C07 / C09 / C11 / DCA)', () => {
  it('A06 + C09: multi-market catalog matches code, CN/EN name, full pinyin, initials, BSE 920xxx, themes, companies, and merges remote results', () => {
    expect(CURATED_MULTI_MARKET_SEED_CATALOG.length).toBeGreaterThanOrEqual(55)

    // BSE 920xxx maps cleanly to BJ exchange
    const bseRes = searchMultiMarketCatalog('920001')
    expect(bseRes[0].symbol).toBe('920001')
    expect(bseRes[0].exchange).toBe('BJ')
    expect(bseRes[0].identityKey).toBe('CN_A:BJ:stock:920001')

    // Full pinyin & initials search
    const byInitials = searchMultiMarketCatalog('gzmt')
    expect(byInitials[0].symbol).toBe('600519')
    const byFullPinyin = searchMultiMarketCatalog('guizhoumaotai')
    expect(byFullPinyin[0].symbol).toBe('600519')
    const byEnglish = searchMultiMarketCatalog('nvidia')
    expect(byEnglish[0].symbol).toBe('NVDA')

    // Local holding ranks first
    const withLocal = searchMultiMarketCatalog('nvda', {
      localHoldings: [
        {
          symbol: 'NVDA',
          name: 'NVIDIA Corp',
          market: 'US',
          assetClass: 'equity_us',
          currency: 'USD'
        }
      ]
    })
    expect(withLocal[0].source).toBe('local_holding')

    // "按方向找基金" (findFundsByTheme)
    const nasdaqFunds = findFundsByTheme('纳指')
    expect(nasdaqFunds.some((f) => f.symbol === '270042')).toBe(true)
    expect(nasdaqFunds.some((f) => f.symbol === '513100')).toBe(true)

    // "按公司找基金" (findFundsByHolding)
    const nvdaFunds = findFundsByHolding('英伟达')
    expect(nvdaFunds.some((f) => f.symbol === '270042')).toBe(true)
    expect(nvdaFunds.some((f) => f.symbol === 'QQQ')).toBe(true)
    expect(nvdaFunds.some((f) => f.symbol === 'SMH')).toBe(true)

    const tencentFunds = findFundsByHolding('00700')
    expect(tencentFunds.some((f) => f.symbol === '513050')).toBe(true)

    // Merge local & remote without duplicating canonical identityKey
    const merged = mergeLocalAndRemoteSearchResults(withLocal.slice(0, 2), [
      {
        symbol: 'NVDA',
        name: 'NVIDIA Corporation',
        market: 'US',
        exchange: 'NASDAQ',
        assetClass: 'equity_us',
        currency: 'USD',
        identityKey: withLocal[0].identityKey,
        score: 900,
        source: 'remote_online',
        themes: [],
        topHoldings: []
      },
      {
        symbol: 'PLTR',
        name: 'Palantir Technologies',
        market: 'US',
        exchange: 'NYSE',
        assetClass: 'equity_us',
        currency: 'USD',
        identityKey: 'US:NYSE:stock:PLTR',
        score: 750,
        source: 'remote_online',
        themes: ['ai'],
        topHoldings: []
      }
    ])
    expect(merged.filter((m) => m.symbol === 'NVDA')).toHaveLength(1)
    expect(merged.some((m) => m.symbol === 'PLTR' && m.source === 'remote_online')).toBe(true)
  })

  it('C01 + C07: QDII Reference Estimator is strictly isolated from official NAV, blends holdings + proxy + FX, and tracks deviation stats', () => {
    const est = computeQdiiReferenceEstimate({
      fundCode: '270042',
      fundName: 'GF Nasdaq 100 QDII A',
      currency: 'CNY',
      prevOfficialNavScaled: 2 * PRICE_SCALE, // 2.000000
      session: 'overnight',
      holdings: [
        { symbol: 'NVDA', weightBps: 1000, changeBps: 400 }, // 10% * +4%
        { symbol: 'AAPL', weightBps: 1000, changeBps: 200 }, // 10% * +2%
        { symbol: 'MSFT', weightBps: 1000, changeBps: 0 } // 10% * 0%
      ], // 30% disclosed avg +2.00%
      proxy: { proxySymbol: 'QQQ', proxyName: 'Nasdaq 100 ETF', changeBps: 100 }, // 70% * +1.00% => blended asset = 0.60 + 0.70 = +1.30% (130 bps)
      fxPair: 'USD/CNY',
      fxChangeBps: 50, // +0.50% -> compounded = (1.013)*(1.005) - 1 = +1.8065% => 181 bps
      disclosureDate: '2025-12-31',
      asOfBeijingTime: '2026-03-15 08:30 CST',
      heldQuantityScaled: 1000 * QTY_SCALE, // prev value = 2000.00 CNY = 200000 minor
      costBasisMinor: 180000,
      ytdStartNavScaled: 1_900_000
    })

    // Hard isolation guarantee
    expect(est.quoteKind).toBe('reference_estimate')
    expect(est.isOfficialNav).toBe(false)
    expect(est.officialNavStatus).toBe('pending')
    expect(est.usedProxyFallback).toBe(true)
    expect(est.coverageBps).toBe(3000)
    expect(est.coveragePct).toBe(30)
    expect(est.estimatedChangeBps).toBe(181)
    expect(est.estimatedChangePct).toBe(1.81)
    expect(est.estimatedNavScaled).toBe(2_036_200)
    expect(est.estimatedPnlMinor).toBe(3620) // +36.20 CNY
    expect(est.holdingReturnBps).toBeGreaterThan(0)
    expect(est.ytdReturnBps).toBeGreaterThan(0)

    // C07 Deviation Tracker
    const r1 = recordEstimateVsOfficial({
      tradeDate: '2026-03-11',
      fundCode: '270042',
      session: 'close_estimate',
      estimatedChangeBps: 180,
      officialChangeBps: 160
    })
    const r2 = recordEstimateVsOfficial({
      tradeDate: '2026-03-12',
      fundCode: '270042',
      session: 'close_estimate',
      estimatedChangeBps: -90,
      officialChangeBps: -110
    })
    const r3 = recordEstimateVsOfficial({
      tradeDate: '2026-03-13',
      fundCode: '270042',
      session: 'close_estimate',
      estimatedChangeBps: 250,
      officialChangeBps: 170
    })
    expect(r1.errorBps).toBe(20)
    expect(r1.within50Bps).toBe(true)
    expect(r3.errorBps).toBe(80)
    expect(r3.within50Bps).toBe(false)

    const stats = computeDeviationStats([r1, r2, r3])
    expect(stats.sampleCount).toBe(3)
    expect(stats.meanAbsErrorBps).toBe(40) // (20 + 20 + 80) / 3 = 40
    expect(stats.signedBiasBps).toBe(40) // (+20 +20 +80) / 3 = +40
    expect(stats.maxAbsErrorBps).toBe(80)
    expect(stats.within50BpsCount).toBe(2)
    expect(stats.within50BpsHitRatePct).toBeCloseTo(66.67, 1)
  })

  it('C02 + C03 + C09: Top-10 QoQ diff, recursive ETF/feeder look-through without double-counting, multi-fund overlap matrix, and sector/region aggregation', () => {
    // 1. QoQ diff
    const qoq = computeQuarterlyHoldingsDiff(
      [
        { underlyingSymbol: 'NVDA', underlyingName: 'NVIDIA', market: 'US', weightBps: 1100 },
        { underlyingSymbol: 'AAPL', underlyingName: 'Apple', market: 'US', weightBps: 850 },
        { underlyingSymbol: 'MSFT', underlyingName: 'Microsoft', market: 'US', weightBps: 800 },
        { underlyingSymbol: 'AVGO', underlyingName: 'Broadcom', market: 'US', weightBps: 450 }
      ],
      [
        { underlyingSymbol: 'NVDA', underlyingName: 'NVIDIA', market: 'US', weightBps: 900 },
        { underlyingSymbol: 'AAPL', underlyingName: 'Apple', market: 'US', weightBps: 950 },
        { underlyingSymbol: 'MSFT', underlyingName: 'Microsoft', market: 'US', weightBps: 800 },
        { underlyingSymbol: 'INTC', underlyingName: 'Intel', market: 'US', weightBps: 300 }
      ]
    )
    expect(qoq.find((h) => h.underlyingKey === 'NVDA')?.changeTag).toBe('INCREASED')
    expect(qoq.find((h) => h.underlyingKey === 'NVDA')?.deltaBps).toBe(200)
    expect(qoq.find((h) => h.underlyingKey === 'AAPL')?.changeTag).toBe('DECREASED')
    expect(qoq.find((h) => h.underlyingKey === 'MSFT')?.changeTag).toBe('UNCHANGED')
    expect(qoq.find((h) => h.underlyingKey === 'AVGO')?.changeTag).toBe('NEW')
    expect(qoq.find((h) => h.underlyingKey === 'INTC')?.changeTag).toBe('EXITED')
    expect(qoq.find((h) => h.underlyingKey === 'INTC')?.deltaBps).toBe(-300)

    // 2. Recursive feeder -> ETF -> stock look-through (ZERO net-worth double-counting!)
    const lt = computeRecursiveLookthrough({
      directHoldings: [
        { symbol: 'NVDA', name: 'NVIDIA', market: 'US', valueBaseMinor: 20000, sector: 'Tech', region: 'US' },
        { symbol: '270042', name: 'GF Nasdaq Feeder', market: 'CN_OTC_FUND', valueBaseMinor: 80000 }
      ],
      fundDisclosures: [
        {
          fundSymbol: '270042',
          fundName: 'GF Nasdaq Feeder',
          market: 'CN_OTC_FUND',
          holdings: [{ underlyingSymbol: '513100', underlyingName: 'Nasdaq ETF', market: 'CN_ETF', weightBps: 9000 }]
        },
        {
          fundSymbol: '513100',
          fundName: 'Nasdaq ETF',
          market: 'CN_ETF',
          holdings: [
            { underlyingSymbol: 'NVDA', underlyingName: 'NVIDIA', market: 'US', weightBps: 1000, sector: 'Tech', region: 'US' },
            { underlyingSymbol: 'AAPL', underlyingName: 'Apple', market: 'US', weightBps: 1000, sector: 'Tech', region: 'US' }
          ]
        }
      ]
    })

    // Exact portfolio conservation: 20,000 + 80,000 = 100,000; NO double-counting!
    expect(lt.totalPortfolioBaseMinor).toBe(100000)
    expect(lt.knownExposedBaseMinor + lt.undisclosedSleeveBaseMinor).toBe(100000)
    expect(lt.totalLookthroughWeightBps).toBeLessThanOrEqual(10_000)
    const nvdaExp = lt.items.find((i) => i.underlyingKey === 'NVDA')!
    expect(nvdaExp.directValueBaseMinor).toBe(20000)
    // Feeder 80,000 * 90% = 72,000 -> ETF * 10% = 7,200 indirect NVDA
    expect(nvdaExp.indirectValueBaseMinor).toBe(7200)
    expect(nvdaExp.totalValueBaseMinor).toBe(27200)
    expect(nvdaExp.heldByFundNames).toEqual(['GF Nasdaq Feeder', 'Nasdaq ETF'])

    const agg = aggregateLookthroughBySectorAndRegion(lt.items, lt.totalPortfolioBaseMinor)
    expect(agg.sectors[0].label).toBe('Tech')
    expect(agg.regions[0].label).toBe('US')

    // 3. Multi-Fund Overlap Matrix: overlap = sum(min(wA, wB))
    const overlap = computeMultiFundOverlapMatrix([
      {
        fundCode: '270042',
        fundName: 'Nasdaq 100 QDII',
        holdings: [
          { underlyingSymbol: 'NVDA', underlyingName: 'NVIDIA', market: 'US', weightBps: 1000 },
          { underlyingSymbol: 'AAPL', underlyingName: 'Apple', market: 'US', weightBps: 900 },
          { underlyingSymbol: 'TSLA', underlyingName: 'Tesla', market: 'US', weightBps: 400 }
        ]
      },
      {
        fundCode: '050025',
        fundName: 'S&P 500 QDII',
        holdings: [
          { underlyingSymbol: 'NVDA', underlyingName: 'NVIDIA', market: 'US', weightBps: 700 },
          { underlyingSymbol: 'AAPL', underlyingName: 'Apple', market: 'US', weightBps: 650 },
          { underlyingSymbol: 'BRK.B', underlyingName: 'Berkshire B', market: 'US', weightBps: 200 }
        ]
      }
    ])
    expect(overlap.pairs).toHaveLength(1)
    // min(1000,700) + min(900,650) = 700 + 650 = 1350 bps (13.50%)
    expect(overlap.pairs[0].overlapBps).toBe(1350)
    expect(overlap.pairs[0].overlapPct).toBe(13.5)
    expect(overlap.pairs[0].sharedStockCount).toBe(2)
    expect(overlap.pairs[0].coverageNoticeBps).toBe(1550) // min(2300, 1550)
    expect(overlap.matrixBps['270042']['050025']).toBe(1350)
  })

  it('C11: "与我相关" calendar matcher, major index drawdown, 5-market holiday status, and RFC 5545 .ics export', () => {
    const events = [
      {
        id: 'ev-nvda-q4',
        dateIso: '2026-03-20',
        kind: 'EARNINGS' as const,
        symbol: 'NVDA',
        market: 'US' as const,
        title: 'NVIDIA Q4 Earnings, FY26',
        summary: 'After market close; check guidance'
      },
      {
        id: 'ev-moutai-div',
        dateIso: '2026-03-22',
        kind: 'DIVIDEND' as const,
        symbol: '600519.SH',
        market: 'CN_A' as const,
        title: 'Moutai Cash Dividend'
      },
      {
        id: 'ev-unrelated',
        dateIso: '2026-03-25',
        kind: 'EARNINGS' as const,
        symbol: 'XYZ',
        market: 'US' as const,
        title: 'Unrelated Co Earnings'
      }
    ]

    const matchedAll = matchCalendarEventsToPortfolio(
      events,
      ['600519'],
      [
        { fundCode: '270042', fundName: 'GF Nasdaq 100', topHoldingSymbols: ['NVDA', 'AAPL'] },
        { fundCode: '050025', fundName: 'Bosera S&P 500', topHoldingSymbols: ['NVDA', 'MSFT'] }
      ]
    )
    const nvdaMatch = matchedAll.find((m) => m.event.id === 'ev-nvda-q4')!
    expect(nvdaMatch.isDirectHolding).toBe(false)
    expect(nvdaMatch.heldByFundCount).toBe(2)
    expect(nvdaMatch.heldByFundNames).toEqual(['GF Nasdaq 100', 'Bosera S&P 500'])
    expect(nvdaMatch.isRelatedToMe).toBe(true)

    const relatedOnly = matchCalendarEventsToPortfolio(
      events,
      ['600519'],
      [{ fundCode: '270042', fundName: 'GF Nasdaq 100', topHoldingSymbols: ['NVDA'] }],
      { onlyRelated: true }
    )
    expect(relatedOnly.map((m) => m.event.id)).toEqual(['ev-nvda-q4', 'ev-moutai-div'])

    // Index Drawdown from High
    const dd = computeIndexDrawdownFromHigh({
      currentPriceScaled: 17500 * PRICE_SCALE,
      peakPriceScaled: 20000 * PRICE_SCALE
    })
    expect(dd.drawdownBps).toBe(-1250)
    expect(dd.drawdownPct).toBe(-12.5)
    expect(dd.isAtPeak).toBe(false)

    // 5-Market Holiday / Session Status (2026-05-01 is CN/HK/KR holiday, US open at 14:00 UTC = 10:00 EDT)
    const mayDay = new Date('2026-05-01T14:00:00.000Z')
    const cnMayDay = getMarketHolidayAndSessionStatus('CN', mayDay)
    expect(cnMayDay.isHoliday).toBe(true)
    expect(cnMayDay.isOpenNow).toBe(false)
    expect(cnMayDay.phase).toBe('holiday')
    const usMayDay = getMarketHolidayAndSessionStatus('US', mayDay)
    expect(usMayDay.isOpenNow).toBe(true)
    expect(usMayDay.phase).toBe('open')
    expect(getAllMajorMarketStatuses(mayDay)).toHaveLength(5)

    // RFC 5545 .ics export
    const ics = buildCalendarIcs(events.slice(0, 1))
    expect(ics).toContain('BEGIN:VCALENDAR\r\n')
    expect(ics).toContain('VERSION:2.0\r\n')
    expect(ics).toContain('PRODID:-//Gildstep//Market Calendar//EN\r\n')
    expect(ics).toContain('DTSTART;VALUE=DATE:20260320\r\n')
    expect(ics).toContain('DTEND;VALUE=DATE:20260321\r\n')
    expect(ics).toContain('SUMMARY:NVIDIA Q4 Earnings\\, FY26\r\n')
    expect(ics).toContain('DESCRIPTION:After market close\\; check guidance\r\n')
    expect(ics).toContain('END:VCALENDAR\r\n')
  })

  it('DCA Historical Backtest: computes fixed-scale installments, FX conversion, simple return, XIRR, and max drawdown', () => {
    // Controlled 1-year monthly series with a mid-year 20% drawdown and strong recovery
    const series = [
      { date: '2025-01-01', priceScaled: 100 * PRICE_SCALE, fxToBaseMicros: 7_000_000 },
      { date: '2025-02-01', priceScaled: 110 * PRICE_SCALE, fxToBaseMicros: 7_000_000 },
      { date: '2025-03-01', priceScaled: 88 * PRICE_SCALE, fxToBaseMicros: 7_000_000 }, // -20% from 110
      { date: '2025-04-01', priceScaled: 95 * PRICE_SCALE, fxToBaseMicros: 7_100_000 },
      { date: '2025-05-01', priceScaled: 105 * PRICE_SCALE, fxToBaseMicros: 7_100_000 },
      { date: '2025-06-01', priceScaled: 115 * PRICE_SCALE, fxToBaseMicros: 7_200_000 },
      { date: '2025-07-01', priceScaled: 120 * PRICE_SCALE, fxToBaseMicros: 7_200_000 },
      { date: '2025-08-01', priceScaled: 125 * PRICE_SCALE, fxToBaseMicros: 7_200_000 },
      { date: '2025-09-01', priceScaled: 130 * PRICE_SCALE, fxToBaseMicros: 7_200_000 },
      { date: '2025-10-01', priceScaled: 132 * PRICE_SCALE, fxToBaseMicros: 7_200_000 },
      { date: '2025-11-01', priceScaled: 135 * PRICE_SCALE, fxToBaseMicros: 7_200_000 },
      { date: '2025-12-01', priceScaled: 140 * PRICE_SCALE, fxToBaseMicros: 7_200_000 }
    ]

    const res = runDcaBacktest({
      initialLumpSumMinor: 100000, // $1,000
      periodicAmountMinor: 10000, // $100/month
      frequency: 'monthly',
      windowYears: 1,
      currency: 'USD',
      baseCurrency: 'CNY',
      priceSeries: series
    })

    expect(res.isHistoricalSample).toBe(false)
    expect(res.installmentCount).toBe(12)
    expect(res.totalInvestedBaseMinor).toBeGreaterThan(1_500_000)
    expect(res.endingValueBaseMinor).toBeGreaterThan(res.totalInvestedBaseMinor)
    expect(res.totalProfitBaseMinor).toBe(res.endingValueBaseMinor - res.totalInvestedBaseMinor)
    expect(res.simpleReturnPct).toBeGreaterThan(20)
    expect(res.xirrAnnualizedPct).not.toBeNull()
    expect(res.xirrAnnualizedPct!).toBeGreaterThan(20)
    expect(res.maxDrawdownBps).toBe(2000) // exact 20.00% peak-to-trough drop from 110 -> 88
    expect(res.curve).toHaveLength(12)

    // Missing priceSeries degrades honestly to UNAVAILABLE (never synthesizes fake prices!)
    const missing = runDcaBacktest({
      initialLumpSumMinor: 0,
      periodicAmountMinor: 100000,
      frequency: 'biweekly',
      windowYears: 5,
      currency: 'CNY',
      baseCurrency: 'CNY',
      presetId: 'nasdaq100'
    })
    expect(missing.status).toBe('missing_price_series')
    expect(missing.dataQuality).toBe('UNAVAILABLE')
    expect(missing.curve).toHaveLength(0)
    expect(buildRepresentativeDcaSeries('gold', 3).length).toBe(157)
  })
})
