import { describe, expect, it } from 'vitest'
import {
  BASELINE_13F_INSTITUTIONS,
  BASELINE_CONGRESS_DISCLOSURES,
  BASELINE_INSIDER_FORM4_DISCLOSURES,
  EXPANDED_QDII_FUND_BY_CODE,
  EXPANDED_QDII_FUND_CATALOG,
  FEAR_GREED_ZONE_META,
  HOT_QDII_ESTIMATE_FUNDS,
  MAX_QDII_BIAS_CALIBRATION_BPS,
  US_HEATMAP_BY_SYMBOL,
  US_HEATMAP_CATALOG,
  US_HEATMAP_CATEGORY_LABELS,
  US_HEATMAP_CATEGORY_ORDER,
  US_HOT_CONCEPT_THEMES,
  US_INDEX_FUTURES_SPECS,
  US_INDEX_FUTURES_SYMBOL_SET,
  classifyFearGreedZone,
  computeConceptThemePerformance,
  computeCustomFundsOverlap,
  computeFallbackFearGreedFromMarketData,
  computeMonthlyReturnsMatrix,
  computeQdiiPortfolioEstimateSummary,
  filterDisclosuresByPortfolioRelevance,
  isReferenceFuturesSymbol,
  mergeManualFundDisclosures
} from '../../src/shared/engine/marketIntelligencePack'
import { PRICE_SCALE } from '../../src/shared/engine/money'
import {
  getMarketRadarSnapshotSchema,
  saveManualFundDisclosureSchema
} from '../../src/shared/schemas/ipc'

const HAN_RE = /\p{Script=Han}/u

describe('Round 4 Market Intelligence Pack (G1–G8)', () => {
  it('G1: defines isolated US Equity Index Futures reference specs (ES=F, NQ=F, YM=F) with zero Han in EN', () => {
    expect(US_INDEX_FUTURES_SPECS).toHaveLength(3)
    expect(US_INDEX_FUTURES_SPECS.map((s) => s.symbol)).toEqual(['ES=F', 'NQ=F', 'YM=F'])
    expect(US_INDEX_FUTURES_SYMBOL_SET.size).toBe(3)

    for (const spec of US_INDEX_FUTURES_SPECS) {
      expect(spec.isReferenceFuturesOnly).toBe(true)
      expect(spec.currency).toBe('USD')
      expect(HAN_RE.test(spec.nameEn)).toBe(false)
      expect(HAN_RE.test(spec.shortLabelEn)).toBe(false)
      expect(isReferenceFuturesSymbol(spec.symbol)).toBe(true)
    }

    expect(isReferenceFuturesSymbol('SPY')).toBe(false)
    expect(isReferenceFuturesSymbol('AAPL')).toBe(false)
    expect(isReferenceFuturesSymbol('es=f')).toBe(true)
  })

  it('G2: computes QDII portfolio 3-state summary, USD-share count, and ±150 bps capped bias calibration (never official NAV)', () => {
    const estimates = [
      {
        fundCode: '270042',
        fundName: '广发纳斯达克100ETF联接(QDII)A',
        currency: 'CNY' as const,
        session: 'close_estimate' as const,
        estimatedChangeBps: 150, // +1.50%
        extendedOvernightChangeBps: 45, // +0.45%
        officialNavStatus: 'pending' as const,
        officialChangeBps: null
      },
      {
        fundCode: '006478',
        fundName: '广发纳斯达克100ETF联接(QDII)美元C',
        currency: 'USD' as const,
        session: 'overnight' as const,
        estimatedChangeBps: 200, // +2.00%
        officialNavStatus: 'updated' as const,
        officialChangeBps: 192
      }
    ]

    const holdingsMeta = [
      {
        fundCode: '270042',
        holdingValueBaseMinor: 100_000_00, // 100,000.00 CNY
        fundCurrency: 'CNY' as const,
        deviationBiasBps: 40 // historically overestimated by +40 bps -> shift -40 bps
      },
      {
        fundCode: '006478',
        holdingValueNativeMinor: 10_000_00, // 10,000.00 USD
        fxToBaseMicros: 7_200_000, // 7.20 -> 72,000.00 CNY
        fundCurrency: 'USD' as const,
        isUsdShare: true,
        deviationBiasBps: -300 // historically underestimated by -300 bps -> shift capped at +150 bps!
      }
    ]

    const rawSummary = computeQdiiPortfolioEstimateSummary(estimates, holdingsMeta, {
      applyBiasCalibration: false
    })
    expect(rawSummary.isOfficialNav).toBe(false)
    expect(rawSummary.quoteKind).toBe('reference_estimate')
    expect(rawSummary.isCalibratedReference).toBe(false)
    expect(rawSummary.usdShareFundCount).toBe(1)
    expect(rawSummary.fundCount).toBe(2)
    // 100,000 * 1.50% = 1,500.00 CNY (150_000) + 72,000 * 2.00% = 1,440.00 CNY (144_000) => 294_000
    expect(rawSummary.totalEstimatedPnlMinor).toBe(294_000)
    expect(rawSummary.totalEstimatedValueMinor).toBe(172_000_00 + 294_000)
    // Weighted change: 294,000 / 17,200,000 * 10,000 = 170.93 -> 171 bps
    expect(rawSummary.totalEstimatedChangeBps).toBe(171)
    // Overnight: 100,000 * 0.45% = 45,000 + 72,000 * 2.00% = 144,000 => 189,000
    expect(rawSummary.overnightEstimatedPnlMinor).toBe(189_000)
    expect(rawSummary.cards[0].officialNavStatus).toBe('pending')
    expect(rawSummary.cards[1].officialNavStatus).toBe('updated')
    expect(rawSummary.cards[1].officialChangeBps).toBe(192)

    const calibrated = computeQdiiPortfolioEstimateSummary(estimates, holdingsMeta, {
      applyBiasCalibration: true
    })
    expect(calibrated.isOfficialNav).toBe(false)
    expect(calibrated.isCalibratedReference).toBe(true)
    expect(calibrated.appliedBiasCapBps).toBe(MAX_QDII_BIAS_CALIBRATION_BPS)
    // Fund 1: 150 + (-40) = 110 bps; Fund 2: 200 + min(150, 300) = 350 bps
    expect(calibrated.cards[0].biasAdjustmentBps).toBe(-40)
    expect(calibrated.cards[0].closeOrIntradayChangeBps).toBe(110)
    expect(calibrated.cards[1].biasAdjustmentBps).toBe(150)
    expect(calibrated.cards[1].closeOrIntradayChangeBps).toBe(350)
    // Calibrated P&L: 100,000 * 1.10% (110,000) + 72,000 * 3.50% (252,000) = 362,000
    expect(calibrated.totalEstimatedPnlMinor).toBe(362_000)
  })

  it('G3: provides 80+ flagship US heatmap stocks/ETFs across all 9 categories with authentic English names', () => {
    expect(US_HEATMAP_CATALOG.length).toBeGreaterThanOrEqual(80)
    expect(US_HEATMAP_BY_SYMBOL.size).toBe(US_HEATMAP_CATALOG.length)

    const counts: Record<string, number> = {}
    for (const item of US_HEATMAP_CATALOG) {
      counts[item.category] = (counts[item.category] ?? 0) + 1
      expect(item.market).toBe('US')
      expect(item.currency).toBe('USD')
      expect(HAN_RE.test(item.name), `US heatmap item ${item.symbol} has Han in name`).toBe(false)
      expect(item.monogram.length).toBeGreaterThanOrEqual(2)
      expect(item.accentColor).toMatch(/^#[0-9A-Fa-f]{6}$/)
    }

    expect(counts.popular).toBeGreaterThanOrEqual(15)
    expect(counts.etf).toBeGreaterThanOrEqual(10)
    expect(counts.tech).toBeGreaterThanOrEqual(22)
    expect(counts.comms).toBeGreaterThanOrEqual(6)
    expect(counts.consumer).toBeGreaterThanOrEqual(10)
    expect(counts.finance).toBeGreaterThanOrEqual(7)
    expect(counts.healthcare).toBeGreaterThanOrEqual(6)
    expect(counts.industrial_energy).toBeGreaterThanOrEqual(8)
    expect(counts.china_adr).toBeGreaterThanOrEqual(10)

    for (const cat of US_HEATMAP_CATEGORY_ORDER) {
      expect(HAN_RE.test(US_HEATMAP_CATEGORY_LABELS[cat].en)).toBe(false)
      expect(US_HEATMAP_CATEGORY_LABELS[cat].zh.length).toBeGreaterThan(0)
    }
  })

  it('G4: computes 10 hot US concept theme returns and deterministic Monthly Returns Matrix', () => {
    expect(US_HOT_CONCEPT_THEMES).toHaveLength(10)
    for (const theme of US_HOT_CONCEPT_THEMES) {
      expect(HAN_RE.test(theme.nameEn)).toBe(false)
      expect(HAN_RE.test(theme.descriptionEn)).toBe(false)
      expect(theme.symbols.length).toBeGreaterThanOrEqual(6)
    }

    const perf = computeConceptThemePerformance(US_HOT_CONCEPT_THEMES, {
      NVDA: { price: 142.5, changePct: 4.2 },
      AVGO: { price: 215.0, changeBps: 280 },
      AMD: { price: 158.0, changeBps: -100 },
      CEG: { price: 260.0, changeBps: 500 },
      VST: { price: 155.0, changeBps: 300 }
    })
    expect(perf).toHaveLength(10)
    // Nuclear power avg = (500 + 300) / 2 = +400 bps -> ranked #1
    expect(perf[0].id).toBe('nuclear_power')
    expect(perf[0].avgChangeBps).toBe(400)
    expect(perf[0].leaderSymbol).toBe('CEG')
    expect(perf[0].advancingCount).toBe(2)

    const ai = perf.find((p) => p.id === 'ai_compute')!
    expect(ai.avgChangeBps).toBe(200) // (420 + 280 - 100) / 3 = 200
    expect(ai.coveredCount).toBe(3)
    expect(ai.constituents.every((c) => !HAN_RE.test(c.name))).toBe(true)

    // Monthly Returns Matrix across 2024 Dec -> 2026 Feb (tests both float close & closeScaled + dedup)
    const bars = [
      { barDate: '2024-12-31', close: 100 },
      { barDate: '2025-01-15', close: 105 }, // earlier intra-month bar superseded by Jan 31
      { barDate: '2025-01-31', close: 110 }, // +10.00% (+1000 bps)
      { barDate: '2025-02-28', closeScaled: Math.round(99 * PRICE_SCALE) }, // -10.00% (-1000 bps)
      { barDate: '2025-03-31', close: 108.9 }, // +10.00% (+1000 bps)
      { barDate: '2025-12-31', close: 120 }, // gap after Mar -> Dec not paired with Mar
      { barDate: '2026-01-31', close: 126 } // +5.00% (+500 bps)
    ]

    const matrix = computeMonthlyReturnsMatrix(bars)
    expect(matrix.years.map((y) => y.year)).toEqual([2026, 2025])
    expect(matrix.years[0].months).toHaveLength(12)
    expect(matrix.years[0].months[0]).toBe(500)
    expect(matrix.years[0].annualReturnBps).toBe(500)

    expect(matrix.years[1].months[0]).toBe(1000)
    expect(matrix.years[1].months[1]).toBe(-1000)
    expect(matrix.years[1].months[2]).toBe(1000)
    // Compounded 2025: 1.1 * 0.9 * 1.1 = 1.089 -> +890 bps
    expect(matrix.years[1].annualReturnBps).toBe(890)

    // Jan avg across 2025 (+1000) and 2026 (+500) = +750 bps; win rate = 100%
    expect(matrix.avgByMonthBps[0]).toBe(750)
    expect(matrix.winRateByMonthPct[0]).toBe(100)
    // Feb: 1 negative year -> 0% win rate
    expect(matrix.avgByMonthBps[1]).toBe(-1000)
    expect(matrix.winRateByMonthPct[1]).toBe(0)
    expect(matrix.avgByMonthBps[11]).toBeNull()
  })

  it('G5: classifies Fear & Greed zones and computes deterministic market-data fallback', () => {
    expect(classifyFearGreedZone(12)).toBe('extreme_fear')
    expect(classifyFearGreedZone(35)).toBe('fear')
    expect(classifyFearGreedZone(50)).toBe('neutral')
    expect(classifyFearGreedZone(65)).toBe('greed')
    expect(classifyFearGreedZone(88)).toBe('extreme_greed')

    for (const meta of Object.values(FEAR_GREED_ZONE_META)) {
      expect(HAN_RE.test(meta.en)).toBe(false)
    }

    const fearful = computeFallbackFearGreedFromMarketData({
      vixLevel: 34,
      spyPriceVsMa125Pct: -6.5,
      qqqPriceVsMa125Pct: -9.0,
      stock52wHighRatioPct: 18,
      safeHavenSpreadPct: -5.0,
      asOfIso: '2026-12-16T00:00:00.000Z'
    })
    expect(fearful.source).toBe('market_data_fallback')
    expect(fearful.isFallback).toBe(true)
    expect(fearful.score).toBeLessThanOrEqual(28)
    expect(['extreme_fear', 'fear']).toContain(fearful.zone)
    expect(fearful.factors).toHaveLength(5)
    expect(HAN_RE.test(fearful.labelEn)).toBe(false)
    expect(fearful.factors.every((f) => !HAN_RE.test(f.nameEn))).toBe(true)

    const greedy = computeFallbackFearGreedFromMarketData({
      vixLevel: 12.5,
      spyPriceVsMa125Pct: 8.0,
      qqqPriceVsMa125Pct: 11.5,
      stock52wHighRatioPct: 84,
      safeHavenSpreadPct: 6.0
    })
    expect(greedy.score).toBeGreaterThanOrEqual(75)
    expect(greedy.zone).toBe('extreme_greed')

    // Empty inputs degrade honestly to UNAVAILABLE (NEVER fabricate fake 50!)
    const unavailable = computeFallbackFearGreedFromMarketData({})
    expect(unavailable.dataQuality).toBe('UNAVAILABLE')
    expect(unavailable.isAvailable).toBe(false)
    expect(unavailable.validScore).toBeNull()
    expect(unavailable.score).not.toBe(50)
    expect(unavailable.labelEn).toBe('Unavailable')
  })

  it('G6: supplies clean 13F, Congress, and Insider Form 4 disclosures with direct + fund look-through relevance matching', () => {
    expect(BASELINE_13F_INSTITUTIONS.length).toBeGreaterThanOrEqual(5)
    expect(BASELINE_CONGRESS_DISCLOSURES.length).toBeGreaterThanOrEqual(8)
    expect(BASELINE_INSIDER_FORM4_DISCLOSURES.length).toBeGreaterThanOrEqual(8)

    for (const inst of BASELINE_13F_INSTITUTIONS) {
      expect(HAN_RE.test(inst.nameEn)).toBe(false)
      expect(HAN_RE.test(inst.managerEn)).toBe(false)
      for (const pos of inst.topPositions) {
        expect(HAN_RE.test(pos.companyName)).toBe(false)
      }
    }
    for (const c of BASELINE_CONGRESS_DISCLOSURES) {
      expect(HAN_RE.test(c.representativeNameEn)).toBe(false)
      expect(HAN_RE.test(c.chamberPartyEn)).toBe(false)
      expect(HAN_RE.test(c.companyName)).toBe(false)
    }
    for (const ins of BASELINE_INSIDER_FORM4_DISCLOSURES) {
      expect(HAN_RE.test(ins.roleEn)).toBe(false)
      expect(HAN_RE.test(ins.companyName)).toBe(false)
    }

    const relevantCongress = filterDisclosuresByPortfolioRelevance(
      BASELINE_CONGRESS_DISCLOSURES,
      ['NVDA'],
      [
        {
          fundCode: '270042',
          fundName: 'GF Nasdaq-100 Feeder A',
          holdings: [
            { underlyingSymbol: 'NVDA', market: 'US' },
            { underlyingSymbol: 'AVGO', market: 'US' },
            { underlyingSymbol: 'MSFT', market: 'US' }
          ]
        }
      ]
    )
    expect(relevantCongress.length).toBe(3)
    expect(relevantCongress[0].symbol).toBe('NVDA')
    expect(relevantCongress[0].matchedDirectly).toBe(true)
    expect(relevantCongress[0].matchedViaFunds).toEqual(['GF Nasdaq-100 Feeder A'])
    expect(relevantCongress.some((r) => r.symbol === 'AVGO' && !r.matchedDirectly)).toBe(true)
  })

  it('G7: exposes 52 unique QDII funds across all 5 categories with 22+ hot estimate funds and 0 Han in EN', () => {
    expect(EXPANDED_QDII_FUND_CATALOG.length).toBe(52)
    expect(EXPANDED_QDII_FUND_BY_CODE.size).toBe(52)
    expect(HOT_QDII_ESTIMATE_FUNDS.length).toBeGreaterThanOrEqual(22)

    const byCat: Record<string, number> = {}
    let usdShares = 0
    for (const f of EXPANDED_QDII_FUND_CATALOG) {
      byCat[f.category] = (byCat[f.category] ?? 0) + 1
      if (f.currency === 'USD') usdShares += 1
      expect(HAN_RE.test(f.fundNameEn), `QDII EN name ${f.fundCode}`).toBe(false)
      expect(HAN_RE.test(f.fundCompanyEn), `QDII EN company ${f.fundCode}`).toBe(false)
      if (f.limitChangeNoticeEn) {
        expect(HAN_RE.test(f.limitChangeNoticeEn)).toBe(false)
      }
      expect(f.topHoldings.length).toBeGreaterThanOrEqual(3)
      for (const h of f.topHoldings) {
        if (h.market === 'US') {
          expect(HAN_RE.test(h.name), `US holding ${h.symbol} in ${f.fundCode}`).toBe(false)
        }
      }
    }

    expect(byCat.nasdaq100).toBeGreaterThanOrEqual(20)
    expect(byCat.sp500).toBeGreaterThanOrEqual(8)
    expect(byCat.tech).toBeGreaterThanOrEqual(14)
    expect(byCat.global).toBeGreaterThanOrEqual(8)
    expect(byCat.gold).toBeGreaterThanOrEqual(2)
    expect(usdShares).toBeGreaterThanOrEqual(3)
  })

  it('G8: computes custom multi-fund overlap selector, sector/region breakdown, and manual disclosure override merge', () => {
    const baseDisclosures = [
      {
        fundCode: '270042',
        fundName: 'GF Nasdaq-100 A',
        disclosureDate: '2026-09-30',
        holdings: [
          { underlyingSymbol: 'NVDA', underlyingName: 'NVIDIA Corp.', weightBps: 900, market: 'US' as const, sector: 'Semiconductors', region: 'United States' },
          { underlyingSymbol: 'AAPL', underlyingName: 'Apple Inc.', weightBps: 850, market: 'US' as const, sector: 'Technology', region: 'United States' },
          { underlyingSymbol: 'MSFT', underlyingName: 'Microsoft Corp.', weightBps: 800, market: 'US' as const, sector: 'Technology', region: 'United States' }
        ]
      },
      {
        fundCode: '050025',
        fundName: 'Bosera S&P 500 A',
        disclosureDate: '2026-09-30',
        holdings: [
          { underlyingSymbol: 'NVDA', underlyingName: 'NVIDIA Corp.', weightBps: 700, market: 'US' as const, sector: 'Semiconductors', region: 'United States' },
          { underlyingSymbol: 'AAPL', underlyingName: 'Apple Inc.', weightBps: 720, market: 'US' as const, sector: 'Technology', region: 'United States' },
          { underlyingSymbol: 'JPM', underlyingName: 'JPMorgan Chase', weightBps: 150, market: 'US' as const, sector: 'Financials', region: 'United States' }
        ]
      },
      {
        fundCode: '017093',
        fundName: 'Invesco Global Semis A',
        disclosureDate: '2026-09-30',
        holdings: [
          { underlyingSymbol: 'NVDA', underlyingName: 'NVIDIA Corp.', weightBps: 1800, market: 'US' as const, sector: 'Semiconductors', region: 'United States' },
          { underlyingSymbol: 'TSM', underlyingName: 'Taiwan Semiconductor', weightBps: 1200, market: 'US' as const, sector: 'Semiconductors', region: 'United States' }
        ]
      }
    ]

    const overlap = computeCustomFundsOverlap(['270042', '050025', '017093'], baseDisclosures)
    expect(overlap.selectedFunds).toHaveLength(3)
    expect(overlap.pairwise.pairs).toHaveLength(3)
    // NVDA is in all 3 selected funds with min weight 700 bps
    const nvda = overlap.multiFundSharedHoldings.find((h) => h.symbol === 'NVDA')!
    expect(nvda.fundCount).toBe(3)
    expect(nvda.inAllSelectedFunds).toBe(true)
    expect(nvda.minWeightBps).toBe(700)
    expect(overlap.allFundsIntersectionBps).toBe(700)
    expect(overlap.combinedPortfolioOverlapBps).toBeGreaterThan(0)
    expect(overlap.sectorBreakdown.some((s) => s.label === 'Semiconductors')).toBe(true)
    expect(overlap.regionBreakdown.some((r) => r.label === 'United States')).toBe(true)

    // Manual override merges cleanly, sanitizes Chinese US name -> official English, and tags source: 'user_calibrated'
    const merged = mergeManualFundDisclosures(baseDisclosures, [
      {
        fundCode: '270042',
        disclosureDate: '2026-12-31',
        holdings: [
          { underlyingSymbol: 'NVDA', underlyingName: '英伟达', weightBps: 1050, market: 'US', sector: 'Semiconductors' },
          { underlyingSymbol: 'AVGO', underlyingName: '博通', weightBps: 600, market: 'US', sector: 'Semiconductors' }
        ]
      }
    ])
    const updated270042 = merged.find((d) => d.fundCode === '270042')!
    expect(updated270042.source).toBe('user_calibrated')
    expect(updated270042.isUserCalibrated).toBe(true)
    expect(updated270042.disclosureDate).toBe('2026-12-31')
    expect(updated270042.holdings[0].underlyingName).toBe('NVIDIA Corp.')
    expect(updated270042.holdings[1].underlyingName).toBe('Broadcom Inc.')
    expect(HAN_RE.test(JSON.stringify(updated270042.holdings))).toBe(false)

    // IPC Zod schemas validate clean payloads and reject invalid ones
    expect(
      getMarketRadarSnapshotSchema.safeParse({
        sessionMode: 'current',
        monthlyMatrixSymbol: '^NDX',
        locale: 'en'
      }).success
    ).toBe(true)
    expect(
      saveManualFundDisclosureSchema.safeParse({
        fundCode: '270042',
        disclosureDate: '2026-12-31',
        holdings: [
          { underlyingSymbol: 'NVDA', underlyingName: 'NVIDIA Corp.', weightBps: 1050, market: 'US' }
        ]
      }).success
    ).toBe(true)
    expect(
      saveManualFundDisclosureSchema.safeParse({
        fundCode: '270042',
        disclosureDate: '2026-12-31',
        holdings: []
      }).success
    ).toBe(false)
  })
})
