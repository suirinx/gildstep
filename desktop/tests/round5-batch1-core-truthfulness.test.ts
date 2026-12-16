import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { SqliteEngine } from '../src/main/db/engine'
import { initializeFreshDatabase } from '../src/main/db/migrations'
import {
  GSBACKUP_MAGIC,
  GSBACKUP_SCRYPT_MAXMEM,
  GSBACKUP_SCRYPT_N,
  GSBACKUP_SCRYPT_P,
  GSBACKUP_SCRYPT_R,
  decryptEncryptedBackupToFile,
  exportEncryptedBackup,
  isPortableGsbackupHeader,
  parseEncryptedBackupHeader
} from '../src/main/db/backup'
import { APP_ID } from '../src/main/db/schema'
import { decodeGsbackupArchive, encodeGsbackupArchive } from '../src/main/services/sync/KeyManager'
import {
  MARKET_INTEL_ALLOWED_HOSTS,
  MARKET_QUOTE_ALLOWED_HOSTS,
  assertPolicyOutboundUrl
} from '../src/main/services/sync/NetworkPolicies'
import { RecurringInvestmentRepository } from '../src/main/db/repositories/recurringInvestmentRepo'
import { ValuationHistoryRepository } from '../src/main/db/repositories/valuationHistoryRepo'
import { EstimateCalibrationRepository } from '../src/main/db/repositories/estimateCalibrationRepo'
import { MarketWatchlistRepository } from '../src/main/db/repositories/marketWatchlistRepo'
import {
  MarketAlertsRepository,
  evaluateMarketAlertHysteresis
} from '../src/main/db/repositories/marketAlertsRepo'
import { FundDisclosureRepository } from '../src/main/db/repositories/fundDisclosureRepo'
import {
  PortfolioRiskRepository,
  computePortfolioConcentrationRisk
} from '../src/main/db/repositories/portfolioRiskRepo'
import {
  DATA_QUALITY_LEVELS,
  combineDataQuality,
  createCredibilityMetadata,
  createUnavailableCredibility
} from '../src/shared/engine/dataCredibility'
import {
  MIN_CALIBRATION_CONFIRMED_SAMPLES,
  aggregateFundHoldingsAcrossAccounts,
  computeRealFundValuation,
  computeRealPortfolioValuationSummary,
  evaluateCalibrationModel,
  pairEstimateVsOfficialResiduals
} from '../src/shared/engine/valuationCalibrationEngine'
import { runDcaBacktest } from '../src/shared/engine/dcaBacktest'
import {
  MONTHLY_MATRIX_BENCHMARK_SPECS,
  computeFallbackFearGreedFromMarketData,
  computeMonthlyReturnsMatrix
} from '../src/shared/engine/marketIntelligencePack'
import {
  CANONICAL_MONTHLY_TWR_FORMULA_VERSION,
  computeCanonicalCompoundedReturnPct,
  computeDailyFundContributionBreakdown,
  computeHistoricalFxAttributionDay
} from '../src/shared/engine/wealthPlanner'
import { PRICE_SCALE, QTY_SCALE } from '../src/shared/engine/money'
import {
  alertHysteresisRuleSchema,
  dailyBriefRecordSchema,
  dataCredibilityMetadataSchema,
  disclosureDirectoryEntrySchema,
  disclosureInboxItemSchema,
  disclosureSubscriptionSchema,
  getMarketRadarSnapshotSchema,
  independentQdiiQuotaRowSchema,
  predictionMarketSnapshotSchema,
  realCalendarEventSchema,
  recurringSipPlanSchema,
  socialSentimentSummarySchema,
  uiCustomizationPreferencesSchema
} from '../src/shared/schemas/ipc'

const HAN_RE = /\p{Script=Han}/u
const tempDirs: string[] = []
const engines: SqliteEngine[] = []

afterEach(() => {
  while (engines.length > 0) engines.pop()!.close()
  while (tempDirs.length > 0) fs.rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

describe('Round 5 Batch 1 — Core Truthfulness, Safety, Modular Repos & Portable Backup Contracts', () => {
  it('1. Unified DataCredibility metadata & conservative worst-quality propagation', () => {
    expect(DATA_QUALITY_LEVELS).toEqual([
      'CONFIRMED',
      'REALTIME_ESTIMATE',
      'DELAYED',
      'CACHED',
      'PARTIAL',
      'UNAVAILABLE'
    ])
    expect(combineDataQuality([])).toBe('UNAVAILABLE')
    expect(combineDataQuality(['UNAVAILABLE', 'UNAVAILABLE'])).toBe('UNAVAILABLE')
    expect(combineDataQuality(['CONFIRMED', 'UNAVAILABLE'])).toBe('PARTIAL')
    expect(combineDataQuality(['CONFIRMED', 'REALTIME_ESTIMATE', 'CACHED'])).toBe('CACHED')

    const unavail = createUnavailableCredibility({
      source: 'eastmoney_nav',
      reasonCode: 'OFFLINE',
      reasonZh: '离线不可用',
      reasonEn: 'Offline unavailable'
    })
    expect(unavail.dataQuality).toBe('UNAVAILABLE')
    expect(HAN_RE.test(unavail.unavailableReasonEn ?? '')).toBe(false)
    expect(dataCredibilityMetadataSchema.safeParse(unavail).success).toBe(true)
  })

  it('2. Real multi-account fund aggregation (no 4-holding cap), strict FX/NAV refusal, and anti-lookahead >=10-sample calibration', () => {
    // 12 distinct funds + duplicate fund across 2 accounts -> ZERO truncation!
    const holdingsInput = [
      {
        accountId: 'acc-1',
        assetId: 'a-1',
        fundCode: '270042',
        fundName: 'GF Nasdaq-100 A',
        shareClass: 'A',
        currency: 'CNY' as const,
        quantityScaled: 1000 * QTY_SCALE,
        costBasisNativeMinor: 200_000,
        officialNavScaled: 2 * PRICE_SCALE,
        officialNavDate: '2026-12-15'
      },
      {
        accountId: 'acc-2',
        assetId: 'a-2',
        fundCode: '270042',
        fundName: 'GF Nasdaq-100 A',
        shareClass: 'A',
        currency: 'CNY' as const,
        quantityScaled: 500 * QTY_SCALE,
        costBasisNativeMinor: 110_000,
        officialNavScaled: 2 * PRICE_SCALE,
        officialNavDate: '2026-12-15'
      },
      ...Array.from({ length: 11 }, (_, idx) => ({
        accountId: 'acc-1',
        assetId: `a-extra-${idx}`,
        fundCode: `0100${String(idx).padStart(2, '0')}`,
        fundName: `Global Fund ${idx}`,
        shareClass: 'A',
        currency: 'USD' as const,
        quantityScaled: 100 * QTY_SCALE,
        officialNavScaled: 1 * PRICE_SCALE,
        officialNavDate: '2026-12-15'
      }))
    ]

    const aggregated = aggregateFundHoldingsAcrossAccounts(holdingsInput)
    expect(aggregated).toHaveLength(12)
    const gf270042 = aggregated.find((a) => a.fundCode === '270042')!
    expect(gf270042.totalQuantityScaled).toBe(1500 * QTY_SCALE)
    expect(gf270042.totalCostBasisNativeMinor).toBe(310_000)
    expect(gf270042.accountIds).toEqual(['acc-1', 'acc-2'])

    // Cross-currency USD fund WITHOUT FX strictly refuses valuation (NO hardcoded 7.25 fallback!)
    const usdFund = aggregated.find((a) => a.currency === 'USD')!
    const missingFxCard = computeRealFundValuation({
      holding: usdFund,
      baseCurrency: 'CNY',
      session: 'intraday',
      effectiveDate: '2026-12-16',
      observedAt: '2026-12-16T06:00:00Z',
      basketConstituents: [{ symbol: 'NVDA', weightBps: 5000, liveChangeBps: 200 }],
      fxContext: null
    })
    expect(missingFxCard.credibility.dataQuality).toBe('UNAVAILABLE')
    expect(missingFxCard.credibility.unavailableReasonCode).toBe('MISSING_FX_RATE')
    expect(missingFxCard.estimatedPnlBaseMinor).toBeNull()
    expect(HAN_RE.test(missingFxCard.credibility.unavailableReasonEn ?? '')).toBe(false)

    // Unknown fund without basket quotes & without explicit proxy refuses valuation (NO default NDX!)
    const missingQuotesCard = computeRealFundValuation({
      holding: gf270042,
      baseCurrency: 'CNY',
      session: 'intraday',
      effectiveDate: '2026-12-16',
      observedAt: '2026-12-16T06:00:00Z',
      basketConstituents: [],
      explicitProxy: null
    })
    expect(missingQuotesCard.credibility.dataQuality).toBe('UNAVAILABLE')
    expect(missingQuotesCard.credibility.unavailableReasonCode).toBe('MISSING_LIVE_QUOTES')

    // Valid real valuation with real basket + real FX
    const okCard = computeRealFundValuation({
      holding: gf270042,
      baseCurrency: 'CNY',
      session: 'intraday',
      effectiveDate: '2026-12-16',
      observedAt: '2026-12-16T06:00:00Z',
      basketConstituents: [
        { symbol: 'NVDA', weightBps: 5000, liveChangeBps: 200 },
        { symbol: 'AAPL', weightBps: 5000, liveChangeBps: 100 }
      ],
      fxContext: {
        fxPair: 'USD/CNY',
        fxToBaseMicros: 7_200_000,
        fxChangeBps: 10
      }
    })
    expect(okCard.credibility.dataQuality).toBe('REALTIME_ESTIMATE')
    // (1 + 1.50%) * (1 + 0.10%) - 1 = +1.6015% -> 160 bps
    expect(okCard.estimatedChangeBps).toBe(160)
    // 1500 shares * 2.00 = 3000.00 CNY (300_000 minor) * 1.60% = +48.00 CNY (+4800 minor)
    expect(okCard.priorValueBaseMinor).toBe(300_000)
    expect(okCard.estimatedPnlBaseMinor).toBe(4_800)

    // Portfolio summary degrades to PARTIAL when 1 estimable + 1 unavailable (no fabricated totals!)
    const summary = computeRealPortfolioValuationSummary(
      [okCard, missingFxCard],
      'CNY',
      '2026-12-16',
      '2026-12-16T06:01:00Z'
    )
    expect(summary.estimableFundCount).toBe(1)
    expect(summary.unavailableFundCount).toBe(1)
    expect(summary.credibility.dataQuality).toBe('PARTIAL')
    expect(summary.totalEstimatedPnlBaseMinor).toBe(4_800)

    // Anti-lookahead residual pairing + >=10-sample calibration gate
    const snapshots = [
      // Valid pre-NAV estimates (9 samples -> NOT yet eligible!)
      ...Array.from({ length: 9 }, (_, i) => ({
        id: `s-${i}`,
        fundCode: '270042',
        shareClass: 'A',
        tradeDate: `2026-11-${String(i + 1).padStart(2, '0')}`,
        session: 'close_estimate' as const,
        observedAt: `2026-11-${String(i + 1).padStart(2, '0')}T14:00:00Z`,
        estimatedChangeBps: 140
      })),
      // Lookahead violation (observed AFTER official NAV published -> MUST BE REJECTED!)
      {
        id: 's-lookahead',
        fundCode: '270042',
        shareClass: 'A',
        tradeDate: '2026-11-10',
        session: 'close_estimate' as const,
        observedAt: '2026-11-10T23:00:00Z',
        estimatedChangeBps: 100
      }
    ]
    const officials = Array.from({ length: 10 }, (_, i) => ({
      fundCode: '270042',
      shareClass: 'A',
      tradeDate: `2026-11-${String(i + 1).padStart(2, '0')}`,
      publishedAt: `2026-11-${String(i + 1).padStart(2, '0')}T21:00:00Z`,
      officialChangeBps: 100
    }))

    const paired9 = pairEstimateVsOfficialResiduals(snapshots, officials)
    expect(paired9.rejectedLookaheadCount).toBe(1)
    expect(paired9.pairs).toHaveLength(9)

    const eval9 = evaluateCalibrationModel('270042', 'A', paired9.pairs)
    expect(eval9.minSamplesRequired).toBe(MIN_CALIBRATION_CONFIRMED_SAMPLES)
    expect(eval9.eligibleForCalibration).toBe(false)
    expect(eval9.recommendedShiftBps).toBe(0)
    expect(HAN_RE.test(eval9.diagnosticSummaryEn)).toBe(false)

    // Add 10th valid pre-NAV sample -> calibration unlocks cleanly!
    const paired10 = pairEstimateVsOfficialResiduals(
      [
        ...snapshots,
        {
          id: 's-10-valid',
          fundCode: '270042',
          shareClass: 'A',
          tradeDate: '2026-11-10',
          session: 'close_estimate',
          observedAt: '2026-11-10T14:00:00Z',
          estimatedChangeBps: 140
        }
      ],
      officials
    )
    const eval10 = evaluateCalibrationModel('270042', 'A', paired10.pairs)
    expect(eval10.sampleCount).toBe(10)
    expect(eval10.eligibleForCalibration).toBe(true)
    expect(eval10.signedBiasBps).toBe(40)
    expect(eval10.maeBps).toBe(40)
    expect(eval10.recommendedShiftBps).toBe(-40)
  })

  it('3. Honest DCA Backtest: rejects empty prices & missing cross-currency FX; supports optional lump sum & DAILY_TRADING_DAY', () => {
    // Empty priceSeries MUST fail honestly (zero synthetic sin/cos fallback!)
    const emptyRes = runDcaBacktest({
      periodicAmountMinor: 100_00,
      frequency: 'monthly',
      windowYears: 3,
      currency: 'CNY',
      baseCurrency: 'CNY'
    })
    expect(emptyRes.status).toBe('missing_price_series')
    expect(emptyRes.dataQuality).toBe('UNAVAILABLE')
    expect(emptyRes.errorCode).toBe('MISSING_HISTORICAL_PRICES')
    expect(emptyRes.curve).toHaveLength(0)
    expect(HAN_RE.test(emptyRes.errorMessageEn ?? '')).toBe(false)

    // Cross-currency missing FX MUST fail honestly (NO silent 1:1 FX_SCALE fallback!)
    const missingFxRes = runDcaBacktest({
      periodicAmountMinor: 100_00,
      frequency: 'monthly',
      windowYears: 1,
      currency: 'USD',
      baseCurrency: 'CNY',
      priceSeries: [
        { date: '2026-01-02', priceScaled: 100 * PRICE_SCALE, fxToBaseMicros: 7_200_000 },
        { date: '2026-02-02', priceScaled: 110 * PRICE_SCALE } // missing FX!
      ]
    })
    expect(missingFxRes.status).toBe('missing_historical_fx')
    expect(missingFxRes.dataQuality).toBe('UNAVAILABLE')
    expect(missingFxRes.errorCode).toBe('MISSING_HISTORICAL_FX')
    expect(missingFxRes.missingFxDates).toEqual(['2026-02-02'])

    // Optional initialLumpSumMinor omitted (defaults to 0) + DAILY_TRADING_DAY cadence
    const dailyRes = runDcaBacktest({
      periodicAmountMinor: 10_000, // 100.00 CNY per trading day
      frequency: 'DAILY_TRADING_DAY',
      windowYears: 1,
      currency: 'CNY',
      baseCurrency: 'CNY',
      priceSeries: [
        { date: '2026-01-05', priceScaled: 100 * PRICE_SCALE },
        { date: '2026-01-06', priceScaled: 102 * PRICE_SCALE },
        { date: '2026-01-07', priceScaled: 104 * PRICE_SCALE },
        { date: '2026-01-08', priceScaled: 106 * PRICE_SCALE }
      ]
    })
    expect(dailyRes.status).toBe('ok')
    expect(dailyRes.dataQuality).toBe('CONFIRMED')
    expect(dailyRes.installmentCount).toBe(4)
    expect(dailyRes.totalInvestedBaseMinor).toBe(40_000)
    expect(dailyRes.endingValueBaseMinor).toBeGreaterThan(40_000)
  })

  it('4. Honest Fear & Greed UNAVAILABLE guard, Monthly Matrix gap/YTD/median/best/worst stats & XNDX support', () => {
    const emptyFg = computeFallbackFearGreedFromMarketData({ asOfIso: '2026-12-16T00:00:00Z' })
    expect(emptyFg.dataQuality).toBe('UNAVAILABLE')
    expect(emptyFg.isAvailable).toBe(false)
    expect(emptyFg.validScore).toBeNull()
    expect(emptyFg.score).not.toBe(50)
    expect(emptyFg.labelEn).toBe('Unavailable')
    expect(HAN_RE.test(emptyFg.unavailableReasonEn ?? '')).toBe(false)

    // XNDX total-return benchmark spec + Zod schema support
    expect(MONTHLY_MATRIX_BENCHMARK_SPECS.map((s) => s.symbol)).toEqual(['^NDX', '^XNDX', '^GSPC'])
    expect(getMarketRadarSnapshotSchema.safeParse({ monthlyMatrixSymbol: '^XNDX' }).success).toBe(true)

    // Monthly matrix with 2024 completed (12 months), 2025 gap in Feb/Mar, and 2026-03 in-progress YTD
    const bars = [
      { barDate: '2023-12-31', close: 100 },
      { barDate: '2024-01-31', close: 102 },
      { barDate: '2024-02-29', close: 104 },
      { barDate: '2024-03-31', close: 106 },
      { barDate: '2024-04-30', close: 105 },
      { barDate: '2024-05-31', close: 108 },
      { barDate: '2024-06-30', close: 110 },
      { barDate: '2024-07-31', close: 112 },
      { barDate: '2024-08-31', close: 111 },
      { barDate: '2024-09-30', close: 114 },
      { barDate: '2024-10-31', close: 116 },
      { barDate: '2024-11-30', close: 118 },
      { barDate: '2024-12-31', close: 120 }, // 2024 full year = +2000 bps
      { barDate: '2025-01-31', close: 126 }, // +500 bps
      // Missing 2025-02 -> 2025-03 MUST be null (blank gap preserved!)
      { barDate: '2025-03-31', close: 130 },
      { barDate: '2025-12-31', close: 140 },
      { barDate: '2026-01-31', close: 147 }, // +500 bps (completed)
      { barDate: '2026-02-28', close: 140 }, // -476 bps (completed)
      { barDate: '2026-03-15', close: 154 } // +1000 bps (in-progress!)
    ]
    const matrix = computeMonthlyReturnsMatrix(bars, { asOfDate: '2026-03-16' })
    expect(matrix.dataQuality).toBe('CONFIRMED')
    expect(matrix.inProgressYearMonth).toBe('2026-03')
    expect(matrix.completedYearsCount).toBe(1)

    const y2026 = matrix.years.find((y) => y.year === 2026)!
    expect(y2026.isYtdInProgress).toBe(true)
    expect(y2026.completedMonthsCount).toBe(2) // Jan & Feb completed; Mar in-progress
    expect(y2026.months[2]).toBe(1000)

    const y2025 = matrix.years.find((y) => y.year === 2025)!
    expect(y2025.months[1]).toBeNull()
    expect(y2025.months[2]).toBeNull() // gap preserved, never bridged!

    // Historical March seasonal stats exclude in-progress 2026-03 (+1000 bps), using only 2024-03!
    expect(matrix.medianByMonthBps[2]).toBe(Math.round((106 / 104 - 1) * 10_000))
    expect(matrix.bestYear?.year).toBe(2024)
    expect(matrix.medianAnnualReturnBps).toBe(2000)
  })

  it('5. Canonical WealthPlanner TWR, historical-FX attribution & per-day fund contribution breakdown', () => {
    expect(CANONICAL_MONTHLY_TWR_FORMULA_VERSION).toBe('twr-daily-compounded-v1')
    expect(computeCanonicalCompoundedReturnPct([0.02, -0.01, 0.03])).toBe(4.01)

    // Historical FX missing strictly fails
    const fxMiss = computeHistoricalFxAttributionDay({
      date: '2026-12-10',
      assetCurrency: 'USD',
      baseCurrency: 'CNY',
      prevNativeValueMinor: 100_000,
      currNativeValueMinor: 105_000,
      bodNativeCashflowMinor: 0,
      prevFxToBaseMicros: null,
      currFxToBaseMicros: 7_200_000
    })
    expect(fxMiss.fxMissing).toBe(true)
    expect(fxMiss.totalPnlBaseMinor).toBeNull()

    // Exact additive conservation: totalPnlBaseMinor === pricePnlBaseMinor + fxPnlBaseMinor
    const attr = computeHistoricalFxAttributionDay({
      date: '2026-12-10',
      assetCurrency: 'USD',
      baseCurrency: 'CNY',
      prevNativeValueMinor: 100_000, // $1,000
      currNativeValueMinor: 110_000, // $1,100 (+$100 price gain)
      bodNativeCashflowMinor: 0,
      prevFxToBaseMicros: 7_000_000, // 7.00 -> 7,000 CNY
      currFxToBaseMicros: 7_100_000 // 7.10 -> 7,810 CNY (total +810 CNY: price +710 + fx +100)
    })
    expect(attr.fxMissing).toBe(false)
    expect(attr.totalPnlBaseMinor).toBe(81_000)
    expect(attr.pricePnlBaseMinor).toBe(71_000)
    expect(attr.fxPnlBaseMinor).toBe(10_000)
    expect(attr.pricePnlBaseMinor! + attr.fxPnlBaseMinor!).toBe(attr.totalPnlBaseMinor)

    const contrib = computeDailyFundContributionBreakdown('2026-12-10', [
      { assetId: 'a1', symbol: '270042', name: 'GF Nasdaq-100', prevBaseValueMinor: 600_000, pnlBaseMinor: 12_000 },
      { assetId: 'a2', symbol: '050025', name: 'Bosera S&P 500', prevBaseValueMinor: 400_000, pnlBaseMinor: -4_000 }
    ])
    expect(contrib.totalPnlBaseMinor).toBe(8_000)
    expect(contrib.portfolioReturnBps).toBe(80)
    expect(contrib.items[0].symbol).toBe('270042')
    expect(contrib.items[0].contributionBps).toBe(120)
    expect(contrib.items[1].contributionBps).toBe(-40)
  })

  it('6. Round 5 Zod contracts & all 7 brand-new modular repositories work end-to-end (with portfolioRepo.ts frozen <= 4000 lines)', () => {
    // Verify portfolioRepo.ts remains untouched and strictly <= 4000 lines
    const repoPath = path.resolve(__dirname, '../src/main/db/repositories/portfolioRepo.ts')
    const lineCount = fs.readFileSync(repoPath, 'utf8').split(/\r?\n/).length
    expect(lineCount).toBeLessThanOrEqual(4000)

    // Validate Round 5 Zod schemas
    const baseCred = createCredibilityMetadata({
      source: 'test_public_api',
      dataQuality: 'CONFIRMED',
      fetchedAt: '2026-12-16T00:00:00Z'
    })
    expect(
      independentQdiiQuotaRowSchema.safeParse({
        fundCode: '270042',
        fundNameZh: '广发纳斯达克100ETF联接(QDII)A',
        fundNameEn: 'GF Nasdaq-100 ETF Feeder (QDII) A',
        category: 'nasdaq100',
        currency: 'CNY',
        statusField: { value: 'open_limit_unverified', quality: 'PARTIAL', verifiedAt: '2026-12-16T00:00:00Z' },
        dailyLimitMinorField: { value: null, quality: 'UNAVAILABLE' },
        ytdReturnBpsField: { value: 2480, quality: 'CACHED' },
        oneYearReturnBpsField: { value: null, quality: 'UNAVAILABLE' },
        credibility: baseCred
      }).success
    ).toBe(true)
    expect(
      realCalendarEventSchema.safeParse({
        id: 'fomc-2026-12',
        kind: 'MACRO_FOMC',
        verificationState: 'confirmed',
        isIcsEligible: true,
        dateIso: '2026-12-18',
        startUtcIso: '2026-12-18T19:00:00Z',
        endUtcIso: '2026-12-18T20:00:00Z',
        titleZh: '美联储利率决议',
        titleEn: 'FOMC Rate Decision',
        credibility: baseCred
      }).success
    ).toBe(true)
    expect(
      predictionMarketSnapshotSchema.safeParse({
        contracts: [
          {
            id: 'pm-1',
            slug: 'fed-rate-cut-dec',
            questionZh: '美联储 12 月降息 25 基点？',
            questionEn: 'Fed cuts 25 bps in December?',
            category: 'macro_rates',
            outcomes: [
              { label: 'Yes', probabilityBps: 7200 },
              { label: 'No', probabilityBps: 2800 }
            ],
            marketUrl: 'https://gamma-api.polymarket.com/markets/pm-1',
            credibility: baseCred
          }
        ],
        credibility: baseCred
      }).success
    ).toBe(true)
    expect(
      socialSentimentSummarySchema.safeParse({
        symbol: 'NVDA',
        sampleSize: 1,
        bullishRatioBps: 10000,
        bearishRatioBps: 0,
        neutralRatioBps: 0,
        posts: [
          {
            id: 'sp-1',
            platform: 'public_forum',
            authorHandle: 'analyst_demo',
            symbols: ['NVDA'],
            title: 'NVIDIA Corp. datacenter demand update',
            polarity: 'bullish',
            publishedAt: '2026-12-16T00:00:00Z',
            sourceUrl: 'https://api.stocktwits.com/api/2/streams/symbol/NVDA.json',
            credibility: baseCred
          }
        ],
        credibility: baseCred
      }).success
    ).toBe(true)
    expect(
      disclosureDirectoryEntrySchema.safeParse({
        entityId: 'inst-berkshire',
        entityKind: 'institution_13f',
        displayNameZh: '伯克希尔·哈撒韦',
        displayNameEn: 'Berkshire Hathaway',
        externalIdentifier: '0001067983',
        credibility: baseCred
      }).success
    ).toBe(true)
    expect(uiCustomizationPreferencesSchema.safeParse({ compactDensity: true }).success).toBe(true)

    // Exercise all 7 modular SQLite repositories on a freshly initialized DB
    const engine = new SqliteEngine(':memory:')
    engines.push(engine)
    initializeFreshDatabase(engine, { profile: 'real', baseCurrency: 'CNY' })

    // Seed 1 account & 1 asset for FK constraints on sip_plans
    const groupRow = engine.get<{ id: string }>('SELECT id FROM portfolio_groups LIMIT 1')!
    const nowIso = '2026-12-16T08:00:00.000Z'
    engine.run(
      `INSERT INTO accounts (id, name, institution, account_type, default_currency, is_liquid_cash, include_in_investment, group_id, archived)
       VALUES ('acc-r5', 'Broker A', 'Local', 'broker', 'CNY', 0, 1, ?, 0)`,
      groupRow.id
    )
    engine.run(
      `INSERT INTO assets (id, symbol, name, market, asset_class, currency, price_unit, quote_mode, tracking_mode, lot_size_scaled, allow_fractional, default_fee_bps, include_in_investment, account_id, archived)
       VALUES ('asset-r5', '270042', 'GF Nasdaq-100 A', 'CN_OTC_FUND', 'mutual_fund', 'CNY', 'unit_nav', 'auto', 'ledger', 100000000, 1, 15, 1, 'acc-r5', 0)`
    )

    // 6a. RecurringInvestmentRepository (DAILY_TRADING_DAY + active & paused query)
    const recurringRepo = new RecurringInvestmentRepository(engine)
    const planActive = recurringRepo.upsertPlan({
      assetId: 'asset-r5',
      accountId: 'acc-r5',
      amountMinor: 50_000,
      currency: 'CNY',
      frequency: 'DAILY_TRADING_DAY',
      nextRunDate: '2026-12-17',
      active: true,
      autoPostOnNav: true
    })
    const planPaused = recurringRepo.upsertPlan({
      assetId: 'asset-r5',
      accountId: 'acc-r5',
      amountMinor: 100_000,
      currency: 'CNY',
      frequency: 'weekly',
      nextRunDate: '2026-12-21',
      active: false,
      autoPostOnNav: false
    })
    expect(recurringSipPlanSchema.safeParse(planActive).success).toBe(true)
    expect(recurringRepo.listPlans()).toHaveLength(2) // includes paused!
    expect(recurringRepo.listPlans({ activeOnly: true })).toHaveLength(1)
    expect(planPaused.active).toBe(false)
    const afterExec = recurringRepo.recordSettledExecution(
      planActive.id,
      { executedDate: '2026-12-16', settledNavDate: '2026-12-16', amountMinor: 50_000, status: 'posted' },
      '2026-12-17'
    )!
    expect(afterExec.lastSettledNavDate).toBe('2026-12-16')
    expect(afterExec.planHistory).toHaveLength(1)

    // 6b & 6c. ValuationHistoryRepository + EstimateCalibrationRepository (anti-lookahead & >=10 gate)
    const valRepo = new ValuationHistoryRepository(engine)
    const calRepo = new EstimateCalibrationRepository(engine)
    for (let i = 1; i <= 10; i += 1) {
      const day = `2026-11-${String(i).padStart(2, '0')}`
      valRepo.recordSnapshot({
        fundCode: '270042',
        shareClass: 'A',
        tradeDate: day,
        session: 'close_estimate',
        observedAt: `${day}T14:00:00.000Z`,
        estimatedNavScaled: 2_030_000,
        estimatedChangeBps: 150,
        coverageBps: 8500,
        dataQuality: 'REALTIME_ESTIMATE'
      })
      const updated = valRepo.recordOfficialNavConfirmation({
        fundCode: '270042',
        shareClass: 'A',
        tradeDate: day,
        officialNavScaled: 2_020_000,
        officialChangeBps: 100,
        officialPublishedAt: `${day}T21:00:00.000Z`
      })
      expect(updated).toBe(1)
    }
    const { persisted, evaluation } = calRepo.recomputeFromHistory(valRepo, '270042', 'A')
    expect(evaluation.eligibleForCalibration).toBe(true)
    expect(persisted.sampleCount).toBe(10)
    expect(persisted.recommendedShiftBps).toBe(-50)

    // 6d. MarketWatchlistRepository (strict pool isolation)
    const wlRepo = new MarketWatchlistRepository(engine)
    wlRepo.upsertItem({ listKind: 'watchlist', symbol: 'NVDA', market: 'US', displayName: 'NVIDIA Corp.', currency: 'USD' })
    wlRepo.upsertItem({ listKind: 'comparison', symbol: '050025', market: 'CN_OTC_FUND', displayName: 'Bosera S&P 500 A', currency: 'CNY' })
    expect(wlRepo.listItems('watchlist')).toHaveLength(1)
    expect(wlRepo.listItems('comparison')).toHaveLength(1)

    // 6e. MarketAlertsRepository (hysteresis anti-flap + cooldown + quiet hours)
    const alertsRepo = new MarketAlertsRepository(engine)
    const alert = alertsRepo.upsertAlert({
      symbol: 'NVDA',
      market: 'US',
      ruleType: 'price_above',
      triggerThreshold: 150 * PRICE_SCALE,
      hysteresisBand: 5 * PRICE_SCALE,
      cooldownMinutes: 60,
      quietHoursStart: '23:00',
      quietHoursEnd: '07:00'
    })
    expect(alertHysteresisRuleSchema.safeParse(alert).success).toBe(true)
    // Quiet hours suppresses trigger
    const qSuppress = evaluateMarketAlertHysteresis(alert, 152 * PRICE_SCALE, {
      nowIso: '2026-12-16T15:00:00Z',
      localHhMm: '23:30'
    })
    expect(qSuppress.shouldFire).toBe(false)
    expect(qSuppress.suppressedReason).toBe('quiet_hours')
    // Active hours triggers -> enters triggered_waiting_reset
    const fired = alertsRepo.evaluateAndPersist(alert.id, 152 * PRICE_SCALE, {
      nowIso: '2026-12-16T15:00:00Z',
      localHhMm: '14:00'
    })!
    expect(fired.shouldFire).toBe(true)
    expect(fired.nextArmedState).toBe('triggered_waiting_reset')
    // Still inside hysteresis band (148 > 145) -> does NOT re-arm or fire!
    const heldWait = alertsRepo.evaluateAndPersist(alert.id, 148 * PRICE_SCALE, {
      nowIso: '2026-12-16T17:00:00Z',
      localHhMm: '16:00'
    })!
    expect(heldWait.shouldFire).toBe(false)
    expect(heldWait.nextArmedState).toBe('triggered_waiting_reset')
    // Drops below trigger - band (144 <= 145) -> re-arms!
    const rearmed = alertsRepo.evaluateAndPersist(alert.id, 144 * PRICE_SCALE, {
      nowIso: '2026-12-16T18:00:00Z',
      localHhMm: '17:00'
    })!
    expect(rearmed.nextArmedState).toBe('armed')

    // 6f. FundDisclosureRepository (subscriptions + inbox)
    const discRepo = new FundDisclosureRepository(engine)
    const sub = discRepo.upsertSubscription({
      entityKind: 'institution_13f',
      entityId: 'inst-berkshire',
      displayName: 'Berkshire Hathaway',
      externalIdentifier: '0001067983'
    })
    expect(disclosureSubscriptionSchema.safeParse(sub).success).toBe(true)
    const inboxItem = discRepo.upsertInboxItem({
      subscriptionId: sub.id,
      entityKind: 'institution_13f',
      entityId: 'inst-berkshire',
      symbol: 'AAPL',
      titleZh: '伯克希尔 13F 季度更新',
      titleEn: 'Berkshire Hathaway 13F Quarterly Update',
      filingDate: '2026-11-14',
      disclosedAt: '2026-11-14T21:30:00Z',
      isPortfolioRelated: true
    })
    expect(disclosureInboxItemSchema.safeParse(inboxItem).success).toBe(true)
    expect(discRepo.listInboxItems({ unreadOnly: true, portfolioRelatedOnly: true })).toHaveLength(1)
    discRepo.markInboxRead(inboxItem.id, true)
    expect(discRepo.listInboxItems({ unreadOnly: true })).toHaveLength(0)

    // 6g. PortfolioRiskRepository (concentration HHI + daily brief persistence)
    const riskRepo = new PortfolioRiskRepository(engine)
    const risk = computePortfolioConcentrationRisk([
      { assetId: '1', symbol: 'NVDA', name: 'NVIDIA Corp.', currency: 'USD', marketValueBaseMinor: 600_000 },
      { assetId: '2', symbol: '270042', name: 'GF Nasdaq-100', currency: 'CNY', marketValueBaseMinor: 400_000 }
    ])
    expect(risk.topHoldingWeightBps).toBe(6000)
    expect(risk.hhiBps).toBe(5200) // 0.6^2 + 0.4^2 = 0.52 = 5200 bps
    expect(risk.currencyExposureBps.USD).toBe(6000)
    const brief = riskRepo.saveDailyBrief({
      briefDate: '2026-12-16',
      locale: 'en',
      headlineZh: '每日投研简报',
      headlineEn: 'Daily Market & Portfolio Brief',
      sections: [
        {
          id: 'macro',
          titleZh: '宏观动态',
          titleEn: 'Macro Pulse',
          summaryZh: '摘要',
          summaryEn: 'Real public data summary',
          dataQuality: 'CONFIRMED'
        }
      ],
      credibility: baseCred,
      generatedAt: nowIso
    })
    expect(dailyBriefRecordSchema.safeParse(brief).success).toBe(true)
    expect(riskRepo.getDailyBrief('2026-12-16', 'en')?.headlineEn).toBe('Daily Market & Portfolio Brief')
  })

  it('7. Strict NetworkPolicy separation between MarketQuotePolicy and MarketIntelPolicy (zero sync/broker leakage)', () => {
    expect(MARKET_QUOTE_ALLOWED_HOSTS.has('query1.finance.yahoo.com')).toBe(true)
    expect(MARKET_INTEL_ALLOWED_HOSTS.has('production.dataviz.cnn.io')).toBe(true)
    expect(MARKET_INTEL_ALLOWED_HOSTS.has('gamma-api.polymarket.com')).toBe(true)
    expect(MARKET_INTEL_ALLOWED_HOSTS.has('clob.polymarket.com')).toBe(true)
    expect(MARKET_INTEL_ALLOWED_HOSTS.has('data.sec.gov')).toBe(true)
    expect(MARKET_INTEL_ALLOWED_HOSTS.has('www.federalreserve.gov')).toBe(true)

    // Allowed on MarketQuotePolicy
    expect(assertPolicyOutboundUrl('MarketQuotePolicy', 'https://query1.finance.yahoo.com/v8/finance/chart/NVDA').hostname).toBe('query1.finance.yahoo.com')
    expect(assertPolicyOutboundUrl('MarketQuotePolicy', 'https://api.frankfurter.app/latest').hostname).toBe('api.frankfurter.app')

    // Intel / Prediction / SEC / Fed / Broker / Sync hosts STRICTLY REJECTED on MarketQuotePolicy!
    expect(() => assertPolicyOutboundUrl('MarketQuotePolicy', 'https://production.dataviz.cnn.io/index/fearandgreed/graphdata')).toThrow()
    expect(() => assertPolicyOutboundUrl('MarketQuotePolicy', 'https://gamma-api.polymarket.com/markets')).toThrow()
    expect(() => assertPolicyOutboundUrl('MarketQuotePolicy', 'https://data.sec.gov/submissions/CIK0001067983.json')).toThrow()
    expect(() => assertPolicyOutboundUrl('MarketQuotePolicy', 'https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm')).toThrow()
    expect(() => assertPolicyOutboundUrl('MarketQuotePolicy', 'https://api.schwabapi.com/marketdata/v1/quotes')).toThrow()
    expect(() => assertPolicyOutboundUrl('MarketQuotePolicy', 'https://www.googleapis.com/drive/v3/files')).toThrow()

    // Allowed on MarketIntelPolicy
    expect(assertPolicyOutboundUrl('MarketIntelPolicy', 'https://production.dataviz.cnn.io/index/fearandgreed/graphdata').hostname).toBe('production.dataviz.cnn.io')
    expect(assertPolicyOutboundUrl('MarketIntelPolicy', 'https://gamma-api.polymarket.com/markets').hostname).toBe('gamma-api.polymarket.com')
    expect(assertPolicyOutboundUrl('MarketIntelPolicy', 'https://clob.polymarket.com/prices').hostname).toBe('clob.polymarket.com')
    expect(assertPolicyOutboundUrl('MarketIntelPolicy', 'https://data.sec.gov/submissions/CIK0001067983.json').hostname).toBe('data.sec.gov')
    expect(assertPolicyOutboundUrl('MarketIntelPolicy', 'https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm').hostname).toBe('www.federalreserve.gov')

    // Broker / Sync / Private hosts STRICTLY REJECTED on MarketIntelPolicy!
    expect(() => assertPolicyOutboundUrl('MarketIntelPolicy', 'https://api.schwabapi.com/trader/v1/accounts')).toThrow()
    expect(() => assertPolicyOutboundUrl('MarketIntelPolicy', 'https://www.googleapis.com/drive/v3/files')).toThrow()
    expect(() => assertPolicyOutboundUrl('MarketIntelPolicy', 'https://127.0.0.1/internal')).toThrow()
  })

  it('8. Portable GSBACKUP parity: Desktop manual export <-> KeyManager/Android SyncCrypto + legacy Desktop archive read compatibility', async () => {
    const dir = makeTempDir('gildstep-gsbackup-interop-')
    const dbPath = path.join(dir, 'live.db')
    const engine = new SqliteEngine(dbPath)
    engines.push(engine)
    initializeFreshDatabase(engine, { profile: 'real', baseCurrency: 'CNY' })

    const passphrase = 'Round5-Portable-Backup-Pass-2026!'
    const portableOutPath = path.join(dir, 'desktop-export.gsbackup')
    const exported = await exportEncryptedBackup(engine, portableOutPath, passphrase, {
      profile: 'real'
    })

    // 8a. Desktop export now writes portable HKDF-SHA256 GSBACKUP header
    const rawExport = fs.readFileSync(portableOutPath)
    const parsedFrame = parseEncryptedBackupHeader(rawExport)
    expect(isPortableGsbackupHeader(parsedFrame.header)).toBe(true)
    expect(exported.header.profile).toBe('real')

    // 8b. KeyManager.decodeGsbackupArchive (byte-for-byte identical to Android SyncCrypto.kt!) decrypts Desktop export!
    const decodedBySyncCrypto = decodeGsbackupArchive(rawExport, passphrase)
    expect(decodedBySyncCrypto.header.cipher).toBe('aes-256-gcm')
    expect(decodedBySyncCrypto.plaintext.subarray(0, 16).toString('ascii')).toBe('SQLite format 3\0')

    // 8c. Desktop decryptEncryptedBackupToFile decrypts Android-style gzipped GSBACKUP (no `profile` field in header!)
    const androidArchive = encodeGsbackupArchive(decodedBySyncCrypto.plaintext, passphrase, {
      compression: 'gzip',
      createdAt: '2026-12-16T10:00:00.000Z'
    })
    const androidPath = path.join(dir, 'from-android.gsbackup')
    fs.writeFileSync(androidPath, androidArchive.frame)
    const restoredFromAndroidPath = path.join(dir, 'restored-from-android.db')
    const decAndroid = decryptEncryptedBackupToFile(androidPath, passphrase, restoredFromAndroidPath, {
      expectedProfile: 'real'
    })
    expect(decAndroid.header.profile).toBe('real')
    expect(fs.readFileSync(restoredFromAndroidPath).equals(decodedBySyncCrypto.plaintext)).toBe(true)

    // 8d. Legacy pre-HKDF Desktop manual .gsbackup (without `cipher` field) STILL decrypts cleanly!
    const legacySalt = crypto.randomBytes(16)
    const legacyIv = crypto.randomBytes(12)
    const legacyHeader = {
      magic: 'GSBACKUP',
      version: 1,
      kdf: 'scrypt',
      scryptN: GSBACKUP_SCRYPT_N,
      scryptR: GSBACKUP_SCRYPT_R,
      scryptP: GSBACKUP_SCRYPT_P,
      keyLen: 32,
      saltBase64: legacySalt.toString('base64'),
      ivBase64: legacyIv.toString('base64'),
      createdAt: '2026-12-01T00:00:00.000Z',
      appId: APP_ID,
      schemaVersion: 1,
      profile: 'real'
    }
    const legacyHeaderBytes = Buffer.from(JSON.stringify(legacyHeader), 'utf8')
    const legacyLen = Buffer.alloc(4)
    legacyLen.writeUInt32BE(legacyHeaderBytes.length, 0)
    const legacyAad = Buffer.concat([GSBACKUP_MAGIC, legacyLen, legacyHeaderBytes])
    const legacyKey = crypto.scryptSync(passphrase, legacySalt, 32, {
      N: GSBACKUP_SCRYPT_N,
      r: GSBACKUP_SCRYPT_R,
      p: GSBACKUP_SCRYPT_P,
      maxmem: GSBACKUP_SCRYPT_MAXMEM
    })
    const legacyCipher = crypto.createCipheriv('aes-256-gcm', legacyKey, legacyIv)
    legacyCipher.setAAD(legacyAad)
    const legacyCt = Buffer.concat([
      legacyCipher.update(decodedBySyncCrypto.plaintext),
      legacyCipher.final()
    ])
    const legacyTag = legacyCipher.getAuthTag()
    const legacyPath = path.join(dir, 'legacy-desktop.gsbackup')
    fs.writeFileSync(legacyPath, Buffer.concat([legacyAad, legacyCt, legacyTag]))

    const restoredLegacyPath = path.join(dir, 'restored-legacy.db')
    const decLegacy = decryptEncryptedBackupToFile(legacyPath, passphrase, restoredLegacyPath, {
      expectedProfile: 'real'
    })
    expect(decLegacy.header.profile).toBe('real')
    expect(fs.readFileSync(restoredLegacyPath).equals(decodedBySyncCrypto.plaintext)).toBe(true)
  })
})
