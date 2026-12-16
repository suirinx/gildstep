import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { PortfolioSnapshotRecord } from '../src/shared/types/domain'
import { PRICE_SCALE, QTY_SCALE } from '../src/shared/engine/money'
import {
  createCredibilityMetadata,
  createUnavailableCredibility
} from '../src/shared/engine/dataCredibility'
import {
  MAX_CALIBRATION_BIAS_SHIFT_BPS,
  MIN_CALIBRATION_CONFIRMED_SAMPLES,
  aggregateFundHoldingsAcrossAccounts,
  computeRealFundValuation,
  computeRealPortfolioValuationSummary,
  evaluateCalibrationModel,
  pairEstimateVsOfficialResiduals
} from '../src/shared/engine/valuationCalibrationEngine'
import { runDcaBacktest } from '../src/shared/engine/dcaBacktest'
import {
  EXPANDED_QDII_FUND_CATALOG,
  computeMonthlyReturnsMatrix
} from '../src/shared/engine/marketIntelligencePack'
import {
  CANONICAL_MONTHLY_TWR_FORMULA_VERSION,
  computeCanonicalCompoundedReturnPct,
  computeHistoricalFxAttributionDay,
  computeReturnCalendar
} from '../src/shared/engine/wealthPlanner'
import {
  MAX_OVERLAP_COMPARE_FUNDS,
  computeFundQuarterlyHoldingsEvolution,
  computeTenFundOverlapComparison
} from '../src/shared/engine/fundDiscoveryEngine'
import { SqliteEngine } from '../src/main/db/engine'
import { initializeFreshDatabase } from '../src/main/db/migrations'
import { APP_ID } from '../src/main/db/schema'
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
import {
  decodeGsbackupArchive,
  encodeGsbackupArchive
} from '../src/main/services/sync/KeyManager'
import { EstimateCalibrationRepository } from '../src/main/db/repositories/estimateCalibrationRepo'
import { FundDisclosureRepository } from '../src/main/db/repositories/fundDisclosureRepo'
import { RecurringInvestmentRepository } from '../src/main/db/repositories/recurringInvestmentRepo'
import { ValuationHistoryRepository } from '../src/main/db/repositories/valuationHistoryRepo'
import type { RepositoryWriteGate } from '../src/main/db/repositories'
import type { SecurityGuard } from '../src/main/security/guard'
import type { IpcRegisterFn } from '../src/main/ipc/registerIpc'
import { registerRound5IpcHandlers } from '../src/main/ipc/registerRound5Ipc'
import { createGildstepRound5Api, type IpcRendererLike } from '../src/preload/index'
import { DisclosureDirectoryService } from '../src/main/services/intel/disclosureDirectoryService'
import { annotateCalendarPortfolioRelevance } from '../src/main/services/intel/realCalendarService'
import { SocialSentimentService } from '../src/main/services/intel/socialSentimentService'
import {
  evaluateAndSettleRecurringSipPlans,
  resolveNextTradingDayIso
} from '../src/main/services/wealth/recurringSipSettlementService'
import {
  detectQdiiQuotaChanges,
  generateMorningDailyBrief
} from '../src/main/services/wealth/proAlertsAndBriefService'
import {
  assertNotificationPrivacySafe,
  buildSafeNotificationPayload
} from '../src/main/services/notifier'
import {
  classifySafeConsoleErrorCode,
  formatTraySummaryLine
} from '../src/main/window/desktopShell'
import type { IndependentQdiiQuotaRow } from '../src/shared/schemas/round5Contracts'

const PRIVACY_CANARY = '8362517'
const PRIVACY_CANARY_FORMATTED = '83,625.17'

function makeSnapshot(
  date: string,
  netWorthMinor: number,
  bodExternalCashflowMinor: number
): PortfolioSnapshotRecord {
  return {
    id: `snap-${date}`,
    scope: 'investment',
    groupScopeKey: 'ALL',
    snapshotDate: date,
    baseCurrency: 'CNY',
    version: 1,
    valuationAsOf: `${date}T16:00:00Z`,
    totalAssetsMinor: netWorthMinor,
    totalLiabilitiesMinor: 0,
    netWorthMinor,
    bodExternalCashflowMinor,
    navUnitMicros: null,
    recalcDirty: false,
    valuationAuditJson: null
  }
}

describe('Round 5 — 15 Cross-Platform Audit Golden Vectors', () => {
  const engines: SqliteEngine[] = []
  const tempDirs: string[] = []

  const makeTempDir = (prefix: string): string => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
    tempDirs.push(dir)
    return dir
  }

  afterEach(() => {
    while (engines.length > 0) {
      try {
        engines.pop()?.close()
      } catch {
        // ignore
      }
    }
    while (tempDirs.length > 0) {
      try {
        fs.rmSync(tempDirs.pop()!, { recursive: true, force: true })
      } catch {
        // ignore
      }
    }
  })

  it('GV-01: Same fund across 3 distinct accounts -> combined valuation, multi-account aggregation & deduplicated calendar fund count', () => {
    const aggregated = aggregateFundHoldingsAcrossAccounts([
      {
        accountId: 'acc-cmb',
        assetId: 'a-1',
        fundCode: '270042',
        fundName: 'GF Nasdaq-100 ETF Feeder A',
        shareClass: 'A',
        currency: 'CNY',
        quantityScaled: 1_000 * QTY_SCALE,
        costBasisNativeMinor: 200_000,
        officialNavScaled: 2 * PRICE_SCALE,
        officialNavDate: '2026-12-15'
      },
      {
        accountId: 'acc-ant',
        assetId: 'a-2',
        fundCode: '270042',
        fundName: 'GF Nasdaq-100 ETF Feeder A',
        shareClass: 'A',
        currency: 'CNY',
        quantityScaled: 500 * QTY_SCALE,
        costBasisNativeMinor: 105_000,
        officialNavScaled: 2 * PRICE_SCALE,
        officialNavDate: '2026-12-15'
      },
      {
        accountId: 'acc-tt',
        assetId: 'a-3',
        fundCode: '270042',
        fundName: 'GF Nasdaq-100 ETF Feeder A',
        shareClass: 'A',
        currency: 'CNY',
        quantityScaled: 1_500 * QTY_SCALE,
        costBasisNativeMinor: 315_000,
        officialNavScaled: 2 * PRICE_SCALE,
        officialNavDate: '2026-12-15'
      }
    ])

    expect(aggregated).toHaveLength(1)
    const combined = aggregated[0]
    expect(combined.accountIds).toEqual(['acc-ant', 'acc-cmb', 'acc-tt'])
    expect(combined.accountSlices).toHaveLength(3)
    expect(combined.totalQuantityScaled).toBe(3_000 * QTY_SCALE)
    expect(combined.totalCostBasisNativeMinor).toBe(620_000)

    const card = computeRealFundValuation({
      holding: combined,
      baseCurrency: 'CNY',
      session: 'intraday',
      effectiveDate: '2026-12-16',
      observedAt: '2026-12-16T06:00:00Z',
      basketConstituents: [
        { symbol: 'NVDA', weightBps: 5000, liveChangeBps: 200 },
        { symbol: 'AAPL', weightBps: 5000, liveChangeBps: 200 }
      ]
    })
    expect(card.credibility.dataQuality).toBe('REALTIME_ESTIMATE')
    expect(card.priorValueBaseMinor).toBe(600_000) // 3,000 * 2.00 = 6,000.00 CNY
    expect(card.estimatedPnlBaseMinor).toBe(12_000) // +2.00% = +120.00 CNY

    // Calendar relevance across all 3 accounts holding 270042 MUST deduplicate to heldFundCount === 1
    const baseCalCred = createCredibilityMetadata({ source: 'nasdaq', dataQuality: 'CONFIRMED' })
    const annotated = annotateCalendarPortfolioRelevance(
      [
        {
          id: 'ev-nvda',
          kind: 'EARNINGS',
          verificationState: 'confirmed',
          isIcsEligible: true,
          dateIso: '2026-12-17',
          symbol: 'NVDA',
          market: 'US',
          titleZh: 'NVDA 财报',
          titleEn: 'NVDA Earnings',
          importance: 'high',
          credibility: baseCalCred,
          originalTimezone: 'America/New_York',
          originalTimeDisplay: '2026-12-17 16:15 EST',
          beijingTimeDisplay: '2026-12-18 05:15 (北京时间)',
          isHeldRelated: false,
          matchedDirectly: false,
          matchedHeldFundCodes: [],
          matchedHeldFundNames: [],
          heldFundCount: 0,
          matchedWatchlistFundCodes: [],
          matchedComparisonFundCodes: []
        }
      ],
      {
        heldFunds: [
          { fundCode: '270042', fundName: 'GF Nasdaq-100 A', accountId: 'acc-cmb', holdings: [{ symbol: 'NVDA' }] },
          { fundCode: '270042', fundName: 'GF Nasdaq-100 A', accountId: 'acc-ant', holdings: [{ symbol: 'NVDA' }] },
          { fundCode: '270042', fundName: 'GF Nasdaq-100 A', accountId: 'acc-tt', holdings: [{ symbol: 'NVDA' }] }
        ]
      }
    )
    expect(annotated[0].isHeldRelated).toBe(true)
    expect(annotated[0].heldFundCount).toBe(1)
    expect(annotated[0].matchedHeldFundCodes).toEqual(['270042'])
  })

  it('GV-02: Portfolio holding >10 funds -> full portfolio valuation (zero 4/6 cap) + 10-fund overlap comparison', () => {
    const twelveFunds = EXPANDED_QDII_FUND_CATALOG.slice(0, 12)
    const aggregated = aggregateFundHoldingsAcrossAccounts(
      twelveFunds.map((f, idx) => ({
        accountId: 'acc-main',
        assetId: `asset-${idx}`,
        fundCode: f.fundCode,
        fundName: f.fundNameEn,
        shareClass: f.shareClass,
        currency: 'CNY' as const,
        quantityScaled: 100 * QTY_SCALE,
        officialNavScaled: 1 * PRICE_SCALE,
        officialNavDate: '2026-12-15'
      }))
    )
    expect(aggregated).toHaveLength(12)

    const cards = aggregated.map((h) =>
      computeRealFundValuation({
        holding: h,
        baseCurrency: 'CNY',
        session: 'intraday',
        effectiveDate: '2026-12-16',
        observedAt: '2026-12-16T06:00:00Z',
        basketConstituents: [{ symbol: 'NVDA', weightBps: 10_000, liveChangeBps: 100 }]
      })
    )
    const summary = computeRealPortfolioValuationSummary(cards, 'CNY', '2026-12-16', '2026-12-16T06:01:00Z')
    expect(summary.estimableFundCount).toBe(12)
    expect(summary.totalEstimatedPnlBaseMinor).toBe(12 * 100) // 12 funds * 100 CNY * 1% = 12 CNY = 1200 minor

    const overlap = computeTenFundOverlapComparison(
      twelveFunds.map((f) => f.fundCode),
      twelveFunds.map((f) => ({
        fundCode: f.fundCode,
        fundName: f.fundNameEn,
        disclosureDate: '2026-09-30',
        holdings: f.topHoldings.map((h) => ({
          underlyingSymbol: h.symbol,
          underlyingName: h.name,
          weightBps: h.weightBps,
          market: h.market
        }))
      }))
    )
    expect(overlap.maxFundsAllowed).toBe(MAX_OVERLAP_COMPARE_FUNDS)
    expect(overlap.selectedFunds).toHaveLength(10)
    expect(overlap.truncatedFundCodes).toHaveLength(2)
    expect(overlap.pairwise.pairs).toHaveLength(45) // C(10, 2)
  })

  it('GV-03: Simultaneous CNY & USD share classes -> independent share-class aggregation, FX conversion & separate calibration', () => {
    const aggregated = aggregateFundHoldingsAcrossAccounts([
      {
        accountId: 'acc-1',
        assetId: 'a-cny',
        fundCode: '270042',
        fundName: 'GF Nasdaq-100 CNY A',
        shareClass: 'A',
        currency: 'CNY',
        quantityScaled: 1_000 * QTY_SCALE,
        officialNavScaled: 2 * PRICE_SCALE,
        officialNavDate: '2026-12-15'
      },
      {
        accountId: 'acc-1',
        assetId: 'a-usd',
        fundCode: '270042',
        fundName: 'GF Nasdaq-100 USD',
        shareClass: 'USD',
        currency: 'USD',
        quantityScaled: 1_000 * QTY_SCALE,
        officialNavScaled: 1 * PRICE_SCALE,
        officialNavDate: '2026-12-15'
      }
    ])
    expect(aggregated).toHaveLength(2)

    const cnyHold = aggregated.find((a) => a.shareClass === 'A')!
    const usdHold = aggregated.find((a) => a.shareClass === 'USD')!

    const cnyVal = computeRealFundValuation({
      holding: cnyHold,
      baseCurrency: 'CNY',
      session: 'intraday',
      effectiveDate: '2026-12-16',
      observedAt: '2026-12-16T06:00:00Z',
      basketConstituents: [{ symbol: 'QQQ', weightBps: 10_000, liveChangeBps: 100 }]
    })
    const usdVal = computeRealFundValuation({
      holding: usdHold,
      baseCurrency: 'CNY',
      session: 'intraday',
      effectiveDate: '2026-12-16',
      observedAt: '2026-12-16T06:00:00Z',
      basketConstituents: [{ symbol: 'QQQ', weightBps: 10_000, liveChangeBps: 100 }],
      fxContext: { fxPair: 'USD/CNY', fxToBaseMicros: 7_180_000, fxChangeBps: 0 }
    })
    expect(cnyVal.priorValueBaseMinor).toBe(200_000) // 2,000 CNY
    expect(usdVal.priorValueBaseMinor).toBe(718_000) // $1,000 * 7.18 = 7,180 CNY

    // Independent per-share-class calibration in SQLite repositories
    const engine = new SqliteEngine(':memory:')
    engines.push(engine)
    initializeFreshDatabase(engine, { profile: 'real', baseCurrency: 'CNY' })
    const valRepo = new ValuationHistoryRepository(engine)
    const calRepo = new EstimateCalibrationRepository(engine)

    for (let i = 1; i <= 10; i += 1) {
      const dd = String(i).padStart(2, '0')
      // Class A has +30 bps bias
      valRepo.recordSnapshot({
        fundCode: '270042',
        shareClass: 'A',
        tradeDate: `2026-11-${dd}`,
        session: 'close_estimate',
        observedAt: `2026-11-${dd}T14:00:00Z`,
        estimatedNavScaled: 2 * PRICE_SCALE,
        estimatedChangeBps: 130,
        coverageBps: 8000,
        dataQuality: 'CONFIRMED',
        modelVersion: 'gv-v1'
      })
      valRepo.recordOfficialNavConfirmation({
        fundCode: '270042',
        shareClass: 'A',
        tradeDate: `2026-11-${dd}`,
        officialNavScaled: 2 * PRICE_SCALE,
        officialChangeBps: 100,
        officialPublishedAt: `2026-11-${dd}T20:00:00Z`
      })
      // Class USD has -50 bps bias
      valRepo.recordSnapshot({
        fundCode: '270042',
        shareClass: 'USD',
        tradeDate: `2026-11-${dd}`,
        session: 'close_estimate',
        observedAt: `2026-11-${dd}T14:00:00Z`,
        estimatedNavScaled: 1 * PRICE_SCALE,
        estimatedChangeBps: 50,
        coverageBps: 8000,
        dataQuality: 'CONFIRMED',
        modelVersion: 'gv-v1'
      })
      valRepo.recordOfficialNavConfirmation({
        fundCode: '270042',
        shareClass: 'USD',
        tradeDate: `2026-11-${dd}`,
        officialNavScaled: 1 * PRICE_SCALE,
        officialChangeBps: 100,
        officialPublishedAt: `2026-11-${dd}T20:00:00Z`
      })
    }

    const calA = calRepo.recomputeFromHistory(valRepo, '270042', 'A', 'gv-v1')
    const calUsd = calRepo.recomputeFromHistory(valRepo, '270042', 'USD', 'gv-v1')
    expect(calA.evaluation.signedBiasBps).toBe(30)
    expect(calA.evaluation.recommendedShiftBps).toBe(-30)
    expect(calUsd.evaluation.signedBiasBps).toBe(-50)
    expect(calUsd.evaluation.recommendedShiftBps).toBe(50)
  })

  it('GV-04: Missing FX rate -> fail-closed UNAVAILABLE (zero 7.25 or 1:1 fallback) across valuation, DCA backtest & historical attribution', () => {
    const [usdHolding] = aggregateFundHoldingsAcrossAccounts([
      {
        accountId: 'acc-1',
        assetId: 'a-usd',
        fundCode: '006478',
        fundName: 'GF Nasdaq-100 USD C',
        shareClass: 'USD',
        currency: 'USD',
        quantityScaled: 100 * QTY_SCALE,
        officialNavScaled: 1 * PRICE_SCALE,
        officialNavDate: '2026-12-15'
      }
    ])

    const valMissingFx = computeRealFundValuation({
      holding: usdHolding,
      baseCurrency: 'CNY',
      session: 'intraday',
      effectiveDate: '2026-12-16',
      observedAt: '2026-12-16T06:00:00Z',
      basketConstituents: [{ symbol: 'NVDA', weightBps: 10_000, liveChangeBps: 150 }],
      fxContext: null
    })
    expect(valMissingFx.credibility.dataQuality).toBe('UNAVAILABLE')
    expect(valMissingFx.credibility.unavailableReasonCode).toBe('MISSING_FX_RATE')
    expect(valMissingFx.estimatedPnlBaseMinor).toBeNull()

    const dcaMissingFx = runDcaBacktest({
      periodicAmountMinor: 100_00,
      frequency: 'monthly',
      windowYears: 1,
      currency: 'USD',
      baseCurrency: 'CNY',
      priceSeries: [
        { date: '2026-01-05', priceScaled: 100 * PRICE_SCALE, fxToBaseMicros: 7_200_000 },
        { date: '2026-02-05', priceScaled: 105 * PRICE_SCALE }
      ]
    })
    expect(dcaMissingFx.status).toBe('missing_historical_fx')
    expect(dcaMissingFx.dataQuality).toBe('UNAVAILABLE')
    expect(dcaMissingFx.missingFxDates).toEqual(['2026-02-05'])

    const attrMissingFx = computeHistoricalFxAttributionDay({
      date: '2026-12-16',
      assetCurrency: 'USD',
      baseCurrency: 'CNY',
      prevNativeValueMinor: 100_000,
      currNativeValueMinor: 102_000,
      bodNativeCashflowMinor: 0,
      prevFxToBaseMicros: 7_200_000,
      currFxToBaseMicros: null
    })
    expect(attrMissingFx.fxMissing).toBe(true)
    expect(attrMissingFx.totalPnlBaseMinor).toBeNull()
    expect(attrMissingFx.pricePnlBaseMinor).toBeNull()
    expect(attrMissingFx.fxPnlBaseMinor).toBeNull()
  })

  it('GV-05: QDII cross-timezone delayed official NAV -> strict observedAt < publishedAt anti-lookahead residual pairing', () => {
    const pairing = pairEstimateVsOfficialResiduals(
      [
        // Valid: observed before next-day delayed QDII official NAV publication
        {
          id: 'snap-valid',
          fundCode: '270042',
          shareClass: 'A',
          tradeDate: '2026-12-10',
          session: 'close_estimate',
          observedAt: '2026-12-10T14:30:00Z',
          estimatedChangeBps: 145
        },
        // Invalid: observed AT exact publishedAt timestamp (strict < required!)
        {
          id: 'snap-equal',
          fundCode: '270042',
          shareClass: 'A',
          tradeDate: '2026-12-10',
          session: 'close_estimate',
          observedAt: '2026-12-11T09:00:00Z',
          estimatedChangeBps: 120
        },
        // Invalid: observed AFTER official NAV publication (look-ahead!)
        {
          id: 'snap-after',
          fundCode: '270042',
          shareClass: 'A',
          tradeDate: '2026-12-10',
          session: 'close_estimate',
          observedAt: '2026-12-11T10:30:00Z',
          estimatedChangeBps: 120
        }
      ],
      [
        {
          fundCode: '270042',
          shareClass: 'A',
          tradeDate: '2026-12-10',
          publishedAt: '2026-12-11T09:00:00Z',
          officialChangeBps: 120
        }
      ]
    )

    expect(pairing.pairs).toHaveLength(1)
    expect(pairing.pairs[0].estimateObservedAt).toBe('2026-12-10T14:30:00Z')
    expect(pairing.pairs[0].residualBps).toBe(25)
    expect(pairing.rejectedLookaheadCount).toBe(2)
  })

  it('GV-06: Large mid-month external deposit & withdrawal -> canonical compounded-daily TWR monthly return invariance', () => {
    expect(CANONICAL_MONTHLY_TWR_FORMULA_VERSION).toBe('twr-daily-compounded-v1')

    // Day 0 (Nov 30): 100,000
    // Dec 01: +2% => 102,000 (CF = 0)
    // Dec 10: +500,000 deposit + 3% gain on (102,000 + 500,000 = 602,000) => 620,060
    // Dec 20: -300,000 withdrawal - 1% loss on (620,060 - 300,000 = 320,060) => 316,859 (exact ~ -1.00012%)
    const snapshots: PortfolioSnapshotRecord[] = [
      makeSnapshot('2026-11-30', 100_000, 0),
      makeSnapshot('2026-12-01', 102_000, 0),
      makeSnapshot('2026-12-10', 620_060, 500_000),
      makeSnapshot('2026-12-20', 316_859, -300_000)
    ]

    const cal = computeReturnCalendar({
      snapshots,
      currency: 'CNY',
      scope: 'investment',
      year: 2026,
      month: 12
    })
    const expectedTwrPct = computeCanonicalCompoundedReturnPct([0.02, 0.03, -0.01])!
    expect(expectedTwrPct).toBe(4.01)
    // Monthly return must be ~4.01% (completely unaffected by +500k deposit or -300k withdrawal!)
    expect(cal.monthSummary.returnPct).not.toBeNull()
    expect(Math.abs(cal.monthSummary.returnPct! - expectedTwrPct)).toBeLessThanOrEqual(0.02)
    // Monthly PnL equals pure investment gain (2,000 + 18,060 - 3,201 = 16,859), NOT net asset change!
    expect(cal.monthSummary.totalPnlBaseMinor).toBe(16_859)
  })

  it('GV-07: Weekends/holidays with missing bars -> blank gaps preserved in monthly matrix & DAILY_TRADING_DAY SIP deferral', () => {
    const matrix = computeMonthlyReturnsMatrix(
      [
        { barDate: '2025-03-31', close: 100 },
        { barDate: '2025-04-30', close: 105 }, // +500 bps
        // Missing 2025-05!
        { barDate: '2025-06-30', close: 115 }, // non-consecutive -> MUST remain null!
        { barDate: '2025-07-31', close: 120.75 } // consecutive from June -> +500 bps
      ],
      { asOfDate: '2025-08-05' }
    )
    const y2025 = matrix.years.find((y) => y.year === 2025)!
    expect(y2025.months[3]).toBe(500) // Apr
    expect(y2025.months[4]).toBeNull() // May missing
    expect(y2025.months[5]).toBeNull() // Jun blank gap preserved!
    expect(y2025.months[6]).toBe(500) // Jul

    // Weekend (Sat Dec 19, Sun Dec 20) + Monday holiday (Dec 21) -> defers to Tuesday Dec 22
    const nextTrade = resolveNextTradingDayIso('2026-12-19', new Set(['2026-12-21']))
    expect(nextTrade).toEqual({ effectiveDate: '2026-12-22', deferred: true })
  })

  it('GV-08: Holding exiting Top-10 vs confirmed exit -> accurate dropped_from_top10 vs confirmed_exit classification', () => {
    const top10Diff = computeFundQuarterlyHoldingsEvolution([
      {
        fundCode: '270042',
        reportDate: '2026-06-30',
        quarterLabel: '2026Q2',
        disclosureScope: 'top10',
        holdings: [
          { underlyingSymbol: 'NVDA', underlyingName: 'NVIDIA Corp.', weightBps: 900, market: 'US' },
          { underlyingSymbol: 'COST', underlyingName: 'Costco Wholesale', weightBps: 240, market: 'US' }
        ]
      },
      {
        fundCode: '270042',
        reportDate: '2026-09-30',
        quarterLabel: '2026Q3',
        disclosureScope: 'top10',
        holdings: [{ underlyingSymbol: 'NVDA', underlyingName: 'NVIDIA Corp.', weightBps: 940, market: 'US' }]
      }
    ])
    const q3 = top10Diff.transitions[1]
    expect(q3.droppedFromTop10Count).toBe(1)
    expect(q3.confirmedExitCount).toBe(0)
    expect(q3.holdingsDiff.find((h) => h.symbol === 'COST')?.changeStatus).toBe('dropped_from_top10')

    const fullDiff = computeFundQuarterlyHoldingsEvolution([
      {
        fundCode: '270042',
        reportDate: '2026-06-30',
        quarterLabel: '2026H1',
        disclosureScope: 'full_portfolio',
        holdings: [
          { underlyingSymbol: 'NVDA', underlyingName: 'NVIDIA Corp.', weightBps: 900, market: 'US' },
          { underlyingSymbol: 'COST', underlyingName: 'Costco Wholesale', weightBps: 240, market: 'US' }
        ]
      },
      {
        fundCode: '270042',
        reportDate: '2026-12-31',
        quarterLabel: '2026FY',
        disclosureScope: 'full_portfolio',
        holdings: [{ underlyingSymbol: 'NVDA', underlyingName: 'NVIDIA Corp.', weightBps: 940, market: 'US' }]
      }
    ])
    const fy = fullDiff.transitions[1]
    expect(fy.droppedFromTop10Count).toBe(0)
    expect(fy.confirmedExitCount).toBe(1)
    expect(fy.holdingsDiff.find((h) => h.symbol === 'COST')?.changeStatus).toBe('confirmed_exit')
  })

  it('GV-09: Missing prior-quarter report -> no_comparable_prior_report (NEVER tagging all holdings as NEW)', () => {
    // Both first quarter AND >200-day gap must emit no_comparable_prior_report
    const evo = computeFundQuarterlyHoldingsEvolution([
      {
        fundCode: '270042',
        reportDate: '2025-03-31',
        quarterLabel: '2025Q1',
        disclosureScope: 'top10',
        holdings: [{ underlyingSymbol: 'AAPL', underlyingName: 'Apple Inc.', weightBps: 800, market: 'US' }]
      },
      {
        fundCode: '270042',
        reportDate: '2026-09-30',
        quarterLabel: '2026Q3',
        disclosureScope: 'top10',
        holdings: [
          { underlyingSymbol: 'NVDA', underlyingName: 'NVIDIA Corp.', weightBps: 920, market: 'US' },
          { underlyingSymbol: 'MSFT', underlyingName: 'Microsoft Corp.', weightBps: 810, market: 'US' }
        ]
      }
    ])

    for (const tr of evo.transitions) {
      expect(tr.comparisonStatus).toBe('no_comparable_prior_report')
      expect(tr.enteredOrNewCount).toBe(0)
      expect(tr.holdingsDiff.every((h) => h.changeStatus === 'uncomparable_no_prior')).toBe(true)
    }
  })

  it('GV-10: QDII quota suspended -> outage (UNAVAILABLE) -> restored -> outage never triggers false alert and real restore triggers exactly once', () => {
    const okCred = createCredibilityMetadata({ source: 'eastmoney_f10', dataQuality: 'CONFIRMED' })
    const errCred = createUnavailableCredibility({
      source: 'eastmoney_f10',
      reasonCode: 'NETWORK_TIMEOUT',
      reasonZh: '网络超时',
      reasonEn: 'Network timeout'
    })
    const makeRow = (
      status: IndependentQdiiQuotaRow['statusField']['value'],
      limitMinor: number | null,
      quality: 'CONFIRMED' | 'UNAVAILABLE'
    ): IndependentQdiiQuotaRow => ({
      fundCode: '161130',
      fundNameZh: '易方达纳斯达克100',
      fundNameEn: 'E Fund Nasdaq-100',
      category: 'nasdaq100',
      currency: 'CNY',
      statusField: { value: status, quality },
      dailyLimitMinorField: { value: limitMinor, quality },
      ytdReturnBpsField: { value: 2300, quality },
      oneYearReturnBpsField: { value: 2800, quality },
      credibility: quality === 'CONFIRMED' ? okCred : errCred
    })

    const suspendedRow = makeRow('suspended', 0, 'CONFIRMED')
    const outageRow = makeRow('unknown', null, 'UNAVAILABLE')
    const restoredRow = makeRow('limited', 50_000, 'CONFIRMED')

    // 1. Suspended -> Outage MUST NOT fire
    expect(detectQdiiQuotaChanges([suspendedRow], [outageRow], '2026-12-16T01:00:00Z')).toHaveLength(0)
    // 2. Outage -> Restored MUST NOT fire (prev unknown)
    expect(detectQdiiQuotaChanges([outageRow], [restoredRow], '2026-12-16T02:00:00Z')).toHaveLength(0)
    // 3. Last verified Suspended -> verified Restored fires EXACTLY once
    const realRestore = detectQdiiQuotaChanges([suspendedRow], [restoredRow], '2026-12-16T03:00:00Z')
    expect(realRestore).toHaveLength(1)
    expect(realRestore[0].changeKind).toBe('quota_reopened')
    // 4. Subsequent Restored -> Restored (unchanged) fires 0 times
    expect(detectQdiiQuotaChanges([restoredRow], [restoredRow], '2026-12-16T04:00:00Z')).toHaveLength(0)
  })

  it('GV-11: Valuation calibration sample gate: < 10 confirmed samples blocks calibration; >= 10 enables +/-150 bps bounded calibration', async () => {
    const engine = new SqliteEngine(':memory:')
    engines.push(engine)
    initializeFreshDatabase(engine, { profile: 'real', baseCurrency: 'CNY' })

    const guard = { isPrivacyBlurred: () => false } as unknown as SecurityGuard
    const writeGateBridge: RepositoryWriteGate = {
      getState: () => 'open',
      enterDraining: async () => undefined,
      enterFrozenReadOnly: () => undefined,
      releaseToOpen: () => undefined,
      acquireWriteLease: () => () => undefined
    }
    const handlers = new Map<string, (payload: unknown) => Promise<unknown>>()
    const register: IpcRegisterFn = (ch, _opts, fn) => {
      handlers.set(ch, async (payload) => {
        try {
          return { ok: true, data: await fn(payload, { profile: 'real', ledgerGeneration: 1 } as never) }
        } catch (err) {
          return { ok: false, error: { code: 'VALIDATION_ERROR', message: err instanceof Error ? err.message : String(err) } }
        }
      })
    }
    registerRound5IpcHandlers({
      register,
      getEngine: () => engine,
      getRepositories: () => null,
      writeGateBridge,
      guard
    })
    const api = createGildstepRound5Api({
      invoke: async (ch, payload) => handlers.get(ch)!(payload),
      on: () => undefined,
      removeListener: () => undefined
    } as IpcRendererLike)

    // Record 9 confirmed samples with +280 bps systematic bias
    for (let i = 1; i <= 9; i += 1) {
      const dd = String(i).padStart(2, '0')
      await api.recordValuationSnapshot({
        fundCode: '017436',
        tradeDate: `2026-11-${dd}`,
        session: 'close_estimate',
        observedAt: `2026-11-${dd}T13:00:00Z`,
        estimatedNavScaled: 2 * PRICE_SCALE,
        estimatedChangeBps: 380,
        officialNavScaled: 2 * PRICE_SCALE,
        officialChangeBps: 100,
        officialPublishedAt: `2026-11-${dd}T20:00:00Z`,
        coverageBps: 7500,
        dataQuality: 'CONFIRMED',
        modelVersion: 'r5-v1'
      })
    }

    const blocked9 = await api.toggleFundCalibration({ fundCode: '017436', enabled: true })
    expect(blocked9.ok).toBe(false)

    // Add 10th sample -> unlocks calibration AND clamps recommendedShiftBps at -150 bps!
    await api.recordValuationSnapshot({
      fundCode: '017436',
      tradeDate: '2026-11-10',
      session: 'close_estimate',
      observedAt: '2026-11-10T13:00:00Z',
      estimatedNavScaled: 2 * PRICE_SCALE,
      estimatedChangeBps: 380,
      officialNavScaled: 2 * PRICE_SCALE,
      officialChangeBps: 100,
      officialPublishedAt: '2026-11-10T20:00:00Z',
      coverageBps: 7500,
      dataQuality: 'CONFIRMED',
      modelVersion: 'r5-v1'
    })

    const unlocked10 = await api.toggleFundCalibration({ fundCode: '017436', enabled: true })
    expect(unlocked10.ok && unlocked10.data.enabled && unlocked10.data.sampleCount === MIN_CALIBRATION_CONFIRMED_SAMPLES).toBe(true)

    const review = await api.getDeviationReview({ fundCode: '017436' })
    expect(review.ok).toBe(true)
    if (review.ok) {
      expect(review.data.evaluation.signedBiasBps).toBe(280)
      expect(review.data.evaluation.recommendedShiftBps).toBe(-MAX_CALIBRATION_BIAS_SHIFT_BPS)
    }
    expect(evaluateCalibrationModel('017436', 'DEFAULT', []).eligibleForCalibration).toBe(false)
  })

  it('GV-12: DCA backtest crossing month-end/holidays + missing historical prices -> honest UNAVAILABLE failure (zero synthetic sin/cos)', () => {
    const crossed = runDcaBacktest({
      initialLumpSumMinor: 100_000,
      periodicAmountMinor: 10_000,
      frequency: 'DAILY_TRADING_DAY',
      windowYears: 1,
      currency: 'CNY',
      baseCurrency: 'CNY',
      priceSeries: [
        { date: '2026-04-29', priceScaled: 100 * PRICE_SCALE },
        { date: '2026-04-30', priceScaled: 101 * PRICE_SCALE },
        // May 1-5 Labor Day holiday gap -> next trading day May 6
        { date: '2026-05-06', priceScaled: 104 * PRICE_SCALE },
        { date: '2026-05-07', priceScaled: 106 * PRICE_SCALE }
      ]
    })
    expect(crossed.status).toBe('ok')
    expect(crossed.dataQuality).toBe('CONFIRMED')
    expect(crossed.installmentCount).toBe(4)
    expect(crossed.totalInvestedBaseMinor).toBe(140_000)

    const missing = runDcaBacktest({
      periodicAmountMinor: 10_000,
      frequency: 'monthly',
      windowYears: 3,
      currency: 'CNY',
      baseCurrency: 'CNY',
      priceSeries: []
    })
    expect(missing.status).toBe('missing_price_series')
    expect(missing.dataQuality).toBe('UNAVAILABLE')
    expect(missing.curve).toEqual([])
  })

  it('GV-13: Idempotent SIP auto-settlement (lastSettledNavDate) + disclosure inbox idempotency', async () => {
    const engine = new SqliteEngine(':memory:')
    engines.push(engine)
    initializeFreshDatabase(engine, { profile: 'real', baseCurrency: 'CNY' })
    const groupRow = engine.get<{ id: string }>('SELECT id FROM portfolio_groups LIMIT 1')!
    engine.run(
      `INSERT INTO accounts (id, name, institution, account_type, default_currency, is_liquid_cash, include_in_investment, group_id, archived)
       VALUES ('acc-gv13', 'Fund Acc', 'Local', 'fund_platform', 'CNY', 0, 1, ?, 0)`,
      groupRow.id
    )
    engine.run(
      `INSERT INTO assets (id, symbol, name, market, asset_class, currency, price_unit, quote_mode, tracking_mode, lot_size_scaled, allow_fractional, default_fee_bps, include_in_investment, account_id, archived)
       VALUES ('asset-gv13', '270042', 'GF Nasdaq-100 A', 'CN_OTC_FUND', 'mutual_fund', 'CNY', 'unit_nav', 'auto', 'ledger', 100000000, 1, 15, 1, 'acc-gv13', 0)`
    )

    const sipRepo = new RecurringInvestmentRepository(engine)
    const plan = sipRepo.upsertPlan({
      assetId: 'asset-gv13',
      accountId: 'acc-gv13',
      amountMinor: 50_000,
      currency: 'CNY',
      frequency: 'DAILY_TRADING_DAY',
      nextRunDate: '2026-12-16',
      active: true,
      autoPostOnNav: true
    })

    let postCalls = 0
    const run1 = await evaluateAndSettleRecurringSipPlans([plan], {
      asOfDate: '2026-12-16',
      officialNavLookup: () => ({
        assetId: 'asset-gv13',
        navDate: '2026-12-16',
        navScaled: 2 * PRICE_SCALE,
        currency: 'CNY',
        isOfficialNav: true,
        dataQuality: 'CONFIRMED'
      }),
      postLedgerBuy: () => {
        postCalls += 1
        return `evt-gv13-${postCalls}`
      },
      repo: sipRepo
    })
    expect(run1[0].status).toBe('settled')
    expect(postCalls).toBe(1)

    // Re-running same NAV date after persistence MUST hit idempotency guard with ZERO duplicate posts
    const persisted = sipRepo.getPlanById(plan.id)!
    const run2 = await evaluateAndSettleRecurringSipPlans(
      [{ ...persisted, nextRunDate: '2026-12-16' }],
      {
        asOfDate: '2026-12-16',
        officialNavLookup: () => ({
          assetId: 'asset-gv13',
          navDate: '2026-12-16',
          navScaled: 2 * PRICE_SCALE,
          currency: 'CNY',
          isOfficialNav: true,
          dataQuality: 'CONFIRMED'
        }),
        postLedgerBuy: () => {
          postCalls += 1
          return 'evt-dup'
        }
      }
    )
    expect(run2[0].status).toBe('already_settled')
    expect(postCalls).toBe(1)

    // Disclosure inbox idempotency
    const discRepo = new FundDisclosureRepository(engine)
    discRepo.upsertSubscription({
      entityKind: 'institution_13f',
      entityId: 'inst-berkshire',
      displayName: 'Berkshire Hathaway',
      notifyOnNewFiling: true
    })
    const discSvc = new DisclosureDirectoryService()
    const notice = [
      {
        entityKind: 'institution_13f' as const,
        entityId: 'inst-berkshire',
        filingKey: '0000950123-26-999999',
        symbol: 'AAPL',
        titleZh: '伯克希尔 Q3 披露',
        titleEn: 'Berkshire Q3 Disclosure',
        filingDate: '2026-11-14',
        disclosedAt: '2026-11-14T21:00:00Z'
      }
    ]
    expect(discSvc.checkDisclosureSubscriptionUpdates(discRepo, notice).newInboxItemsWritten).toBe(1)
    expect(discSvc.checkDisclosureSubscriptionUpdates(discRepo, notice).newInboxItemsWritten).toBe(0)
    expect(discRepo.listInboxItems()).toHaveLength(1)
  })

  it('GV-14: Encrypted GSBACKUP portable v1 (scrypt + HKDF-SHA256 + AES-256-GCM) round-trip + legacy read + wrong-password & tamper rejection', async () => {
    const dir = makeTempDir('gildstep-gv14-')
    const dbPath = path.join(dir, 'live.db')
    const engine = new SqliteEngine(dbPath)
    engines.push(engine)
    initializeFreshDatabase(engine, { profile: 'real', baseCurrency: 'CNY' })

    const pass = 'Gildstep-GV14-StrongPass-2026!'
    const portablePath = path.join(dir, 'portable.gsbackup')
    await exportEncryptedBackup(engine, portablePath, pass, { profile: 'real' })

    const rawBytes = fs.readFileSync(portablePath)
    expect(isPortableGsbackupHeader(parseEncryptedBackupHeader(rawBytes).header)).toBe(true)

    // Portable round-trip via KeyManager (Android SyncCrypto.kt parity) & Desktop decryptor
    const decoded = decodeGsbackupArchive(rawBytes, pass)
    expect(decoded.plaintext.subarray(0, 16).toString('ascii')).toBe('SQLite format 3\0')

    const gzipAndroid = encodeGsbackupArchive(decoded.plaintext, pass, { compression: 'gzip' })
    const androidPath = path.join(dir, 'android-gz.gsbackup')
    fs.writeFileSync(androidPath, gzipAndroid.frame)
    const outAndroidDb = path.join(dir, 'out-android.db')
    decryptEncryptedBackupToFile(androidPath, pass, outAndroidDb, { expectedProfile: 'real' })
    expect(fs.readFileSync(outAndroidDb).equals(decoded.plaintext)).toBe(true)

    // Legacy pre-HKDF Desktop archive read compatibility
    const salt = crypto.randomBytes(16)
    const iv = crypto.randomBytes(12)
    const legacyHeader = {
      magic: 'GSBACKUP',
      version: 1,
      kdf: 'scrypt',
      scryptN: GSBACKUP_SCRYPT_N,
      scryptR: GSBACKUP_SCRYPT_R,
      scryptP: GSBACKUP_SCRYPT_P,
      keyLen: 32,
      saltBase64: salt.toString('base64'),
      ivBase64: iv.toString('base64'),
      createdAt: '2026-12-01T00:00:00.000Z',
      appId: APP_ID,
      schemaVersion: 1,
      profile: 'real'
    }
    const headerBytes = Buffer.from(JSON.stringify(legacyHeader), 'utf8')
    const lenBuf = Buffer.alloc(4)
    lenBuf.writeUInt32BE(headerBytes.length, 0)
    const aad = Buffer.concat([GSBACKUP_MAGIC, lenBuf, headerBytes])
    const legacyKey = crypto.scryptSync(pass, salt, 32, {
      N: GSBACKUP_SCRYPT_N,
      r: GSBACKUP_SCRYPT_R,
      p: GSBACKUP_SCRYPT_P,
      maxmem: GSBACKUP_SCRYPT_MAXMEM
    })
    const cipher = crypto.createCipheriv('aes-256-gcm', legacyKey, iv)
    cipher.setAAD(aad)
    const ct = Buffer.concat([cipher.update(decoded.plaintext), cipher.final()])
    const legacyPath = path.join(dir, 'legacy.gsbackup')
    fs.writeFileSync(legacyPath, Buffer.concat([aad, ct, cipher.getAuthTag()]))
    const outLegacyDb = path.join(dir, 'out-legacy.db')
    decryptEncryptedBackupToFile(legacyPath, pass, outLegacyDb, { expectedProfile: 'real' })
    expect(fs.readFileSync(outLegacyDb).equals(decoded.plaintext)).toBe(true)

    // Wrong password rejection
    expect(() => decodeGsbackupArchive(rawBytes, 'Wrong-Passphrase-999!')).toThrow()
    expect(() =>
      decryptEncryptedBackupToFile(portablePath, 'Wrong-Passphrase-999!', path.join(dir, 'bad-pw.db'))
    ).toThrow()

    // Single-bit tampered ciphertext rejection
    const tampered = Buffer.from(rawBytes)
    tampered[tampered.length - 20] ^= 0x01
    const tamperedPath = path.join(dir, 'tampered.gsbackup')
    fs.writeFileSync(tamperedPath, tampered)
    expect(() => decodeGsbackupArchive(tampered, pass)).toThrow()
    expect(() =>
      decryptEncryptedBackupToFile(tamperedPath, pass, path.join(dir, 'bad-ct.db'))
    ).toThrow()
  })

  it('GV-15: Privacy Canary 8362517 zero-leak across Windows Tray, Morning Daily Brief, OS Notifications & error logs', async () => {
    // 1. Windows Tray masked & locked
    const trayMasked = formatTraySummaryLine(
      {
        totalText: `¥${PRIVACY_CANARY_FORMATTED}`,
        todayPnlText: `+¥${PRIVACY_CANARY}`,
        qdiiEstimateText: `+¥${PRIVACY_CANARY}`,
        qdiiSessionLabel: '盘中',
        privacyBlur: false
      },
      { isLocked: false, privacyBlur: true },
      'zh-CN'
    )
    expect(trayMasked).toBe('金额已隐藏')
    expect(trayMasked).not.toContain(PRIVACY_CANARY)

    const trayLocked = formatTraySummaryLine(
      {
        totalText: `¥${PRIVACY_CANARY}`,
        todayPnlText: `+¥${PRIVACY_CANARY}`,
        qdiiEstimateText: `+¥${PRIVACY_CANARY}`,
        privacyBlur: false
      },
      { isLocked: true, privacyBlur: false },
      'en'
    )
    expect(trayLocked).toBe('Amounts Hidden')
    expect(trayLocked).not.toContain(PRIVACY_CANARY)

    // 2. Morning Daily Brief in Privacy Mode
    const brief = generateMorningDailyBrief({
      briefDate: '2026-12-16',
      locale: 'zh-CN',
      baseCurrency: 'CNY',
      privacyMode: true,
      confirmedTotalPnlBaseMinor: Number(PRIVACY_CANARY),
      confirmedPortfolioReturnBps: 180,
      confirmedFundsCount: 2,
      totalTrackedFundsCount: 2,
      fundContributions: [
        {
          fundCode: '270042',
          fundNameZh: '广发纳指100A',
          fundNameEn: 'GF Nasdaq-100 A',
          confirmedPnlBaseMinor: Number(PRIVACY_CANARY),
          confirmedChangeBps: 180
        }
      ],
      indices: [],
      todayRelatedEarnings: [],
      quotaAlerts: [],
      upcomingSipCount: 1,
      settledSipCount: 1
    })
    const briefText = [
      brief.record.headlineZh,
      brief.record.headlineEn,
      ...brief.record.sections.flatMap((s) => [s.summaryZh, s.summaryEn]),
      brief.notificationTitleZh,
      brief.notificationTitleEn,
      brief.notificationBodyZh,
      brief.notificationBodyEn
    ].join(' ')
    expect(briefText).not.toContain(PRIVACY_CANARY)
    expect(briefText).not.toContain(PRIVACY_CANARY_FORMATTED)

    // 3. OS PrivacyNotifier payload check
    const osNotif = buildSafeNotificationPayload(
      { category: 'alert', itemCount: 2, unsafeMetaForAuditOnly: `Balance ¥${PRIVACY_CANARY_FORMATTED}` },
      'zh-CN'
    )
    expect(() => assertNotificationPrivacySafe(osNotif)).not.toThrow()
    expect(`${osNotif.title} ${osNotif.body}`).not.toContain(PRIVACY_CANARY)

    // 4. Console error log sanitizer & Social secret error scrubber
    const safeCode = classifySafeConsoleErrorCode(`TypeError: failed parsing balance ¥${PRIVACY_CANARY_FORMATTED}`)
    expect(safeCode).toBe('TYPE_ERROR')
    expect(safeCode).not.toContain(PRIVACY_CANARY)

    const socialSvc = new SocialSentimentService({
      fetchFn: async () => {
        throw new Error(`Auth failed for token canary-${PRIVACY_CANARY}`)
      }
    })
    const socialRes = await socialSvc.fetchLeaderboard({ xBearerToken: `canary-${PRIVACY_CANARY}` })
    const xChannel = socialRes.channels.find((c) => c.channel === 'x')!
    expect(xChannel.reasonEn).not.toContain(PRIVACY_CANARY)
    expect(xChannel.reasonZh).not.toContain(PRIVACY_CANARY)
  })
})
