import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SqliteEngine } from '../../src/main/db/engine'
import { MarketCacheDb } from '../../src/main/db/marketCacheDb'
import { initializeFreshDatabase } from '../../src/main/db/migrations'
import { createRepositories } from '../../src/main/db/repositories'
import { DecisionWorkbenchService } from '../../src/main/services/decision/decisionWorkbenchService'
import { OhlcvService } from '../../src/main/services/quotes/ohlcvService'
import {
  QuoteSessionClient,
  type ElectronSessionLike
} from '../../src/main/services/quotes/sessionClient'
import { toMinorUnits, toScaledPrice, toScaledQty } from '../../src/shared/engine/money'
import { simulatePreTradeImpactPure } from '../../src/shared/engine/preTradeSimulator'
import { computeTechnicalIndicators } from '../../src/shared/engine/technicalIndicators'
import {
  computeTradingBehaviorReviewPure,
  makeBehaviorSeriesKey,
  type BehaviorTradeInput
} from '../../src/shared/engine/tradingBehavior'
import type {
  AssetClass,
  AssetRecord,
  ComputedPosition,
  CurrencyCode,
  DecisionSignalRecord,
  FundDisclosureRecord,
  Market,
  OhlcvBarRecord,
  PortfolioSummary,
  PriceObservationRecord,
  RebalanceTargetRecord,
  TechnicalIndicatorSnapshot
} from '../../src/shared/types/domain'
import { RISK_FLAG_IDS } from '../../src/shared/types/domain'

const EMOJI_RE = /\p{Extended_Pictographic}/u

const tempDirs: string[] = []
const openEngines: SqliteEngine[] = []
const openCaches: MarketCacheDb[] = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function trackEngine(engine: SqliteEngine): SqliteEngine {
  openEngines.push(engine)
  return engine
}

function trackCache(cache: MarketCacheDb): MarketCacheDb {
  openCaches.push(cache)
  return cache
}

function makeWeekdayDates(count: number, startIso = '2026-01-05'): string[] {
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

function makeBar(
  barDate: string,
  close: number,
  overrides: {
    market?: Market
    symbol?: string
    currency?: CurrencyCode
    volume?: number | null
  } = {}
): OhlcvBarRecord {
  const scaled = toScaledPrice(close)
  return {
    market: overrides.market ?? 'CN_A',
    symbol: overrides.symbol ?? '600519',
    adjMode: 'qfq',
    barDate,
    openScaled: scaled,
    highScaled: scaled,
    lowScaled: scaled,
    closeScaled: scaled,
    adjCloseScaled: scaled,
    volume: overrides.volume === undefined ? 1_000_000 : overrides.volume,
    turnoverMinor: null,
    currency: overrides.currency ?? 'CNY',
    source: 'test_fixture',
    fetchedAt: '2026-12-12T10:00:00.000Z'
  }
}

function makePosition(params: {
  assetId: string
  symbol: string
  name: string
  market: Market
  assetClass: AssetClass
  currency?: CurrencyCode
  mvBaseMinor: number
  price?: number
  qty?: number
  fxMicros?: number
  feeBps?: number
}): ComputedPosition {
  const currency = params.currency ?? 'CNY'
  const priceScaled = toScaledPrice(params.price ?? 100)
  const qtyScaled = toScaledQty(params.qty ?? 100)
  const asset: AssetRecord = {
    id: params.assetId,
    symbol: params.symbol,
    market: params.market,
    assetClass: params.assetClass,
    name: params.name,
    currency,
    priceUnit: 'share',
    quoteMode: 'auto',
    trackingMode: 'ledger',
    lotSizeScaled: toScaledQty(1),
    allowFractional: true,
    minTradeMinor: 0,
    defaultFeeBps: params.feeBps ?? 10,
    includeInInvestment: true,
    accountId: 'acc-1',
    groupId: 'grp-default-invest',
    instrumentId: `inst-${params.assetId}`,
    metadataJson: null,
    archived: false
  }
  return {
    assetId: params.assetId,
    asset,
    accountId: 'acc-1',
    effectiveGroupId: 'grp-default-invest',
    includeInInvestment: true,
    quantityScaled: qtyScaled,
    pendingBuyAmountMinor: 0,
    avgCostUnitPriceScaled: priceScaled,
    costBasisMinor: params.mvBaseMinor,
    costBasisBaseMinor: params.mvBaseMinor,
    marketPriceScaled: priceScaled,
    priceSource: 'test',
    priceUnit: 'share',
    quoteAt: '2026-12-12T08:00:00.000Z',
    navDate: '2026-12-12',
    isManualOverride: false,
    marketValueMinor: params.mvBaseMinor,
    marketValueBaseMinor: params.mvBaseMinor,
    fxRateToBaseMicros: params.fxMicros ?? 1_000_000,
    missingPrice: false,
    missingFx: false,
    pricePnlBaseMinor: 0,
    fxPnlBaseMinor: 0,
    dividendBaseMinor: 0,
    interestBaseMinor: 0,
    uncapitalizedFeeBaseMinor: 0,
    realizedPnlBaseMinor: 0,
    unrealizedPnlBaseMinor: 0,
    totalNetPnlBaseMinor: 0,
    returnRatio: 0
  }
}

function makeSummary(params: {
  totalAssetsBaseMinor: number
  cashAvailableBaseMinor: number
  cashFrozenBaseMinor?: number
  totalLiabilitiesBaseMinor?: number
  baseCurrency?: CurrencyCode
}): PortfolioSummary {
  const frozen = params.cashFrozenBaseMinor ?? 0
  const liab = params.totalLiabilitiesBaseMinor ?? 0
  const baseCurrency = params.baseCurrency ?? 'CNY'
  return {
    scope: 'net_worth',
    groupScopeKey: 'ALL',
    baseCurrency,
    displayCurrency: 'CNY',
    displayFxRateMicros: 1_000_000,
    asOf: '2026-12-12',
    totalAssetsBaseMinor: params.totalAssetsBaseMinor,
    totalLiabilitiesBaseMinor: liab,
    netWorthBaseMinor: params.totalAssetsBaseMinor - liab,
    cashTotalBaseMinor: params.cashAvailableBaseMinor + frozen,
    cashFrozenBaseMinor: frozen,
    cashAvailableBaseMinor: params.cashAvailableBaseMinor,
    creditCardDebtBaseMinor: liab,
    otherLiabilitiesBaseMinor: 0,
    dailyChangeBaseMinor: 0,
    dailyChangeRatio: 0,
    attribution: {
      pricePnlBaseMinor: 0,
      fxPnlBaseMinor: 0,
      dividendBaseMinor: 0,
      interestBaseMinor: 0,
      uncapitalizedFeeBaseMinor: 0,
      totalNetPnlBaseMinor: 0
    },
    xirr: { rate: null, status: 'too_short' },
    twr: { points: [], cumulativeTwr: null, maxDrawdown: 0.04, hasBreaks: false },
    assetClassBreakdown: [],
    currencyExposure: []
  }
}

function makeMockSession(): ElectronSessionLike {
  return {
    fetch: vi.fn(async () => new Response('{}', { status: 200 })),
    setProxy: vi.fn(async () => undefined),
    closeAllConnections: vi.fn(async () => undefined)
  }
}

afterEach(() => {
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
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true, maxRetries: 5, retryDelay: 30 })
  }
  vi.restoreAllMocks()
})

// ---------------------------------------------------------------------------
// 1. Pure Engine Tests: Pre-Trade Portfolio Impact Simulator
// ---------------------------------------------------------------------------

describe('v0.12.0 Pre-Trade Portfolio Impact Simulator (pure engine)', () => {
  it('computes exact BigInt cash & 30-day obligation reserve breach verdict on BUY and relief on SELL', () => {
    const posA = makePosition({
      assetId: 'asset-a',
      symbol: '510300',
      name: '沪深300ETF',
      market: 'CN_ETF',
      assetClass: 'etf',
      mvBaseMinor: toMinorUnits(100_000, 'CNY'),
      price: 4
    })
    const posB = makePosition({
      assetId: 'asset-b',
      symbol: '511010',
      name: '国债ETF',
      market: 'CN_ETF',
      assetClass: 'fixed_income',
      mvBaseMinor: toMinorUnits(400_000, 'CNY'),
      price: 100
    })

    // Available cash = 60,000 CNY, 30d reserve = 40,000 CNY -> personal real investable = 20,000 CNY
    const summary = makeSummary({
      totalAssetsBaseMinor: toMinorUnits(560_000, 'CNY'),
      cashAvailableBaseMinor: toMinorUnits(60_000, 'CNY')
    })

    // Case 1: Safe BUY of 10,000 CNY (fee 10 bps = 10 CNY) -> availAfter = 49,990 >= 40,000 -> CLEAR
    const clearRes = simulatePreTradeImpactPure(
      {
        request: {
          symbol: '510300',
          market: 'CN_ETF',
          assetId: 'asset-a',
          action: 'buy',
          plannedAmountMinor: toMinorUnits(10_000, 'CNY'),
          unitPriceScaled: toScaledPrice(4)
        },
        asOfDate: '2026-12-12',
        computedAt: '2026-12-12T10:00:00.000Z',
        baseCurrency: 'CNY',
        summary,
        positions: [posA, posB],
        availableCashBaseMinor: toMinorUnits(60_000, 'CNY'),
        reserve30dBaseMinor: toMinorUnits(40_000, 'CNY')
      },
      'zh-CN'
    )

    expect(clearRes.estimatedFeeBaseMinor).toBe(toMinorUnits(10, 'CNY'))
    expect(clearRes.cashImpact.availableCashBeforeBaseMinor).toBe(toMinorUnits(60_000, 'CNY'))
    expect(clearRes.cashImpact.availableCashAfterBaseMinor).toBe(toMinorUnits(49_990, 'CNY'))
    expect(clearRes.cashImpact.realInvestableBeforeBaseMinor).toBe(toMinorUnits(20_000, 'CNY'))
    expect(clearRes.cashImpact.realInvestableAfterBaseMinor).toBe(toMinorUnits(9_990, 'CNY'))
    expect(clearRes.cashImpact.breachesReserveRedline).toBe(false)
    expect(clearRes.cashImpact.shortfallDeltaBaseMinor).toBe(0)
    expect(clearRes.overallVerdict).toBe('clear')
    expect(clearRes.riskFlagChanges.map((f) => f.id)).toEqual([...RISK_FLAG_IDS])

    // Case 2: BUY of 30,000 CNY (fee 30 CNY) -> availAfter = 29,970 < 40,000 reserve -> shortfall +10,030 -> BLOCKED_RECOMMENDED
    const breachRes = simulatePreTradeImpactPure(
      {
        request: {
          symbol: '510300',
          market: 'CN_ETF',
          assetId: 'asset-a',
          action: 'buy',
          plannedAmountMinor: toMinorUnits(30_000, 'CNY'),
          unitPriceScaled: toScaledPrice(4)
        },
        asOfDate: '2026-12-12',
        computedAt: '2026-12-12T10:00:00.000Z',
        baseCurrency: 'CNY',
        summary,
        positions: [posA, posB],
        availableCashBaseMinor: toMinorUnits(60_000, 'CNY'),
        reserve30dBaseMinor: toMinorUnits(40_000, 'CNY')
      },
      'zh-CN'
    )

    expect(breachRes.cashImpact.availableCashAfterBaseMinor).toBe(toMinorUnits(29_970, 'CNY'))
    expect(breachRes.cashImpact.realInvestableAfterBaseMinor).toBe(0)
    expect(breachRes.cashImpact.breachesReserveRedline).toBe(true)
    expect(breachRes.cashImpact.shortfallDeltaBaseMinor).toBe(toMinorUnits(10_030, 'CNY'))
    expect(breachRes.overallVerdict).toBe('blocked_recommended')
    expect(breachRes.warnings.some((w) => w.includes('个人'))).toBe(true)
    expect(breachRes.warnings.every((w) => !w.includes('家庭') && !EMOJI_RE.test(w))).toBe(true)

    // Case 3: SELL when already in shortfall (avail 30,000 < reserve 40,000) -> reduces shortfall & never breaches redline
    const sellRes = simulatePreTradeImpactPure(
      {
        request: {
          symbol: '510300',
          market: 'CN_ETF',
          assetId: 'asset-a',
          action: 'sell',
          plannedAmountMinor: toMinorUnits(20_000, 'CNY'),
          unitPriceScaled: toScaledPrice(4)
        },
        asOfDate: '2026-12-12',
        computedAt: '2026-12-12T10:00:00.000Z',
        baseCurrency: 'CNY',
        summary: makeSummary({
          totalAssetsBaseMinor: toMinorUnits(530_000, 'CNY'),
          cashAvailableBaseMinor: toMinorUnits(30_000, 'CNY')
        }),
        positions: [posA, posB],
        availableCashBaseMinor: toMinorUnits(30_000, 'CNY'),
        reserve30dBaseMinor: toMinorUnits(40_000, 'CNY')
      },
      'en'
    )

    expect(sellRes.cashImpact.availableCashAfterBaseMinor).toBe(toMinorUnits(49_980, 'CNY'))
    expect(sellRes.cashImpact.realInvestableBeforeBaseMinor).toBe(0)
    expect(sellRes.cashImpact.realInvestableAfterBaseMinor).toBe(toMinorUnits(9_980, 'CNY'))
    expect(sellRes.cashImpact.shortfallDeltaBaseMinor).toBe(-toMinorUnits(10_000, 'CNY'))
    expect(sellRes.cashImpact.breachesReserveRedline).toBe(false)
    expect(sellRes.overallVerdict).toBe('clear')
  })

  it('tracks concentration, rebalance max-drift shift, 6-flag risk escalation, and defensive AI sell signal escalation', () => {
    const posCn = makePosition({
      assetId: 'asset-cn',
      symbol: '600519',
      name: '贵州茅台',
      market: 'CN_A',
      assetClass: 'equity_cn',
      mvBaseMinor: toMinorUnits(150_000, 'CNY'),
      price: 1500
    })
    const posBond1 = makePosition({
      assetId: 'asset-bond-1',
      symbol: '511010',
      name: '国债ETF',
      market: 'CN_ETF',
      assetClass: 'fixed_income',
      mvBaseMinor: toMinorUnits(150_000, 'CNY'),
      price: 100
    })
    const posBond2 = makePosition({
      assetId: 'asset-bond-2',
      symbol: '511260',
      name: '十年国债ETF',
      market: 'CN_ETF',
      assetClass: 'fixed_income',
      mvBaseMinor: toMinorUnits(150_000, 'CNY'),
      price: 100
    })
    const posBond3 = makePosition({
      assetId: 'asset-bond-3',
      symbol: '511090',
      name: '三十年国债ETF',
      market: 'CN_ETF',
      assetClass: 'fixed_income',
      mvBaseMinor: toMinorUnits(150_000, 'CNY'),
      price: 100
    })
    const baselinePositions = [posCn, posBond1, posBond2, posBond3]
    // Total assets = 1,000,000 CNY (each holding 15% -> normal!).
    // Buying 100k pushes 600519 to 25% (normal -> warning -> caution).
    // Buying 200k pushes 600519 to 35% (normal -> alert -> blocked_recommended).
    const summary = makeSummary({
      totalAssetsBaseMinor: toMinorUnits(1_000_000, 'CNY'),
      cashAvailableBaseMinor: toMinorUnits(400_000, 'CNY')
    })

    const rebalanceTarget: RebalanceTargetRecord = {
      id: 'rb-1',
      groupScopeKey: 'ALL',
      targetLevel: 'asset_class',
      templateName: 'balanced',
      targetWeightsJson: JSON.stringify({
        equity_cn: 3000,
        fixed_income: 5000,
        cash: 2000
      }),
      driftThresholdBps: 300,
      minTradeMinor: 100_00,
      updatedAt: '2026-12-01T00:00:00.000Z'
    }

    const warnRes = simulatePreTradeImpactPure(
      {
        request: {
          symbol: '600519',
          market: 'CN_A',
          assetId: 'asset-cn',
          action: 'buy',
          plannedAmountMinor: toMinorUnits(100_000, 'CNY'),
          unitPriceScaled: toScaledPrice(1500)
        },
        asOfDate: '2026-12-12',
        baseCurrency: 'CNY',
        summary,
        positions: baselinePositions,
        availableCashBaseMinor: toMinorUnits(400_000, 'CNY'),
        reserve30dBaseMinor: toMinorUnits(50_000, 'CNY'),
        rebalanceTarget
      },
      'en'
    )
    const warnSingleFlag = warnRes.riskFlagChanges.find((f) => f.id === 'single_concentration')!
    expect(warnSingleFlag.statusBefore).toBe('normal')
    expect(warnSingleFlag.statusAfter).toBe('warning')
    expect(warnSingleFlag.escalated).toBe(true)
    expect(warnRes.overallVerdict).toBe('caution')

    const res = simulatePreTradeImpactPure(
      {
        request: {
          symbol: '600519',
          market: 'CN_A',
          assetId: 'asset-cn',
          action: 'buy',
          plannedAmountMinor: toMinorUnits(200_000, 'CNY'),
          unitPriceScaled: toScaledPrice(1500)
        },
        asOfDate: '2026-12-12',
        baseCurrency: 'CNY',
        summary,
        positions: baselinePositions,
        availableCashBaseMinor: toMinorUnits(400_000, 'CNY'),
        reserve30dBaseMinor: toMinorUnits(50_000, 'CNY'),
        rebalanceTarget
      },
      'en'
    )

    expect(res.concentrationImpact.symbolWeightBeforeBps).toBe(1500)
    expect(res.concentrationImpact.symbolWeightAfterBps).toBe(3501) // 350,000 / 999,800 = 35.01%
    expect(res.concentrationImpact.assetClass).toBe('equity_cn')
    expect(res.concentrationImpact.assetClassWeightBeforeBps).toBe(1500)
    expect(res.concentrationImpact.assetClassWeightAfterBps).toBe(3501)
    expect(res.concentrationImpact.maxDriftBeforeBps).toBe(2000) // cash 40% vs target 20% = 2000 bps
    expect(res.concentrationImpact.maxDriftAfterBps).toBe(501) // equity_cn 35.01% vs 30% = 501 bps

    const singleFlag = res.riskFlagChanges.find((f) => f.id === 'single_concentration')!
    expect(singleFlag.statusBefore).toBe('normal')
    expect(singleFlag.statusAfter).toBe('alert')
    expect(singleFlag.escalated).toBe(true)
    expect(res.overallVerdict).toBe('blocked_recommended')

    // Also test buying a NEW US stock with an active 'sell' AI decision signal -> defensive_ai_signal escalates
    const sellSignal: DecisionSignalRecord = {
      id: 'sig-1',
      reportId: 'rep-1',
      assetId: null,
      symbol: 'NVDA',
      name: 'NVIDIA',
      market: 'US',
      currency: 'USD',
      priceUnit: 'share',
      strategyLens: 'trend_anti_chase',
      rawScore: 20,
      adjustedScore: 20,
      rawAction: 'sell',
      finalAction: 'sell',
      guardrailApplied: false,
      guardrailReason: null,
      confidence: 'high',
      thesis: 'Valuation stretched',
      invalidationCondition: null,
      status: 'active',
      statusReason: null,
      supersededBySignalId: null,
      entryDate: '2026-12-10',
      entryPriceScaled: toScaledPrice(140),
      targetPriceScaled: null,
      stopLossPriceScaled: null,
      expiresAtDate: '2027-01-10',
      outcomes: {} as DecisionSignalRecord['outcomes'],
      createdAt: '2026-12-10T00:00:00.000Z',
      updatedAt: '2026-12-10T00:00:00.000Z'
    }

    const aiRes = simulatePreTradeImpactPure(
      {
        request: {
          symbol: 'NVDA',
          market: 'US',
          action: 'buy',
          plannedQuantityScaled: toScaledQty(10),
          unitPriceScaled: toScaledPrice(140),
          currency: 'USD'
        },
        asOfDate: '2026-12-12',
        baseCurrency: 'CNY',
        summary,
        positions: baselinePositions,
        availableCashBaseMinor: toMinorUnits(400_000, 'CNY'),
        reserve30dBaseMinor: toMinorUnits(50_000, 'CNY'),
        fxRateToBaseMicros: 7_200_000,
        activeSignals: [sellSignal]
      },
      'en'
    )

    // 10 shares * $140 = $1,400 USD -> 10,080 CNY
    expect(aiRes.plannedAmountMinor).toBe(toMinorUnits(1400, 'USD'))
    expect(aiRes.plannedAmountBaseMinor).toBe(toMinorUnits(10_080, 'CNY'))
    const aiFlag = aiRes.riskFlagChanges.find((f) => f.id === 'defensive_ai_signal')!
    expect(aiFlag.statusBefore).toBe('unavailable')
    expect(aiFlag.statusAfter).toBe('alert')
    expect(aiFlag.escalated).toBe(true)
    expect(aiRes.overallVerdict).toBe('blocked_recommended')
  })

  it('detects look-through underlying overlap hits (both stock-into-fund and fund-into-fund) and triggers caution when deltaBps >= 200', () => {
    const etf300 = makePosition({
      assetId: 'asset-300',
      symbol: '510300',
      name: '沪深300ETF',
      market: 'CN_ETF',
      assetClass: 'etf',
      mvBaseMinor: toMinorUnits(300_000, 'CNY'),
      price: 4
    })
    const bond = makePosition({
      assetId: 'asset-bond',
      symbol: '511010',
      name: '国债ETF',
      market: 'CN_ETF',
      assetClass: 'fixed_income',
      mvBaseMinor: toMinorUnits(500_000, 'CNY'),
      price: 100
    })

    const disclosures: FundDisclosureRecord[] = [
      {
        id: 'disc-300',
        instrumentId: etf300.asset.instrumentId ?? null,
        fundSymbol: '510300',
        fundName: '沪深300ETF',
        reportPeriod: '2026Q3',
        disclosedAt: '2026-10-25',
        templateVersion: 'standard-v1',
        weightDenominator: 'nav',
        coverageBps: 2000,
        sourceUrl: null,
        sourceName: 'test',
        holdings: [
          {
            rank: 1,
            underlyingSymbol: '600519',
            underlyingName: '贵州茅台',
            market: 'CN_A',
            weightBps: 1000 // 10% of 510300 -> 30,000 / 1,000,000 = 300 bps
          }
        ],
        createdAt: '2026-10-25T00:00:00.000Z'
      },
      {
        id: 'disc-110011',
        instrumentId: null,
        fundSymbol: '110011',
        fundName: '易方达中小盘',
        reportPeriod: '2026Q3',
        disclosedAt: '2026-10-25',
        templateVersion: 'standard-v1',
        weightDenominator: 'nav',
        coverageBps: 2500,
        sourceUrl: null,
        sourceName: 'test',
        holdings: [
          {
            rank: 1,
            underlyingSymbol: '600519.SH',
            underlyingName: '贵州茅台',
            market: 'CN_A',
            weightBps: 1500 // 15% of 110011
          }
        ],
        createdAt: '2026-10-25T00:00:00.000Z'
      }
    ]

    const summary = makeSummary({
      totalAssetsBaseMinor: toMinorUnits(1_000_000, 'CNY'),
      cashAvailableBaseMinor: toMinorUnits(200_000, 'CNY')
    })

    // Case A: Buy direct 600519 (50,000 CNY -> +500 bps direct on top of existing 300 bps indirect via 510300)
    const stockIntoFund = simulatePreTradeImpactPure(
      {
        request: {
          symbol: '600519',
          market: 'CN_A',
          action: 'buy',
          plannedAmountMinor: toMinorUnits(50_000, 'CNY'),
          unitPriceScaled: toScaledPrice(1500)
        },
        asOfDate: '2026-12-12',
        baseCurrency: 'CNY',
        summary,
        positions: [etf300, bond],
        availableCashBaseMinor: toMinorUnits(200_000, 'CNY'),
        reserve30dBaseMinor: 0,
        fundDisclosures: disclosures
      },
      'zh-CN'
    )

    expect(stockIntoFund.overlapHits).toHaveLength(1)
    expect(stockIntoFund.overlapHits[0].underlyingSymbol).toBe('600519')
    expect(stockIntoFund.overlapHits[0].existingWeightBps).toBe(300)
    expect(stockIntoFund.overlapHits[0].projectedWeightBps).toBe(800)
    expect(stockIntoFund.overlapHits[0].deltaBps).toBe(500)
    expect(stockIntoFund.overlapHits[0].sharedByFunds).toEqual(['510300'])
    expect(stockIntoFund.overallVerdict).toBe('caution')

    // Case B: Buy Fund 110011 (150,000 CNY -> +22,500 CNY indirect 600519 = +225 bps overlap with 510300)
    const fundIntoFund = simulatePreTradeImpactPure(
      {
        request: {
          symbol: '110011',
          market: 'CN_OTC_FUND',
          action: 'buy',
          plannedAmountMinor: toMinorUnits(150_000, 'CNY'),
          unitPriceScaled: toScaledPrice(5)
        },
        asOfDate: '2026-12-12',
        baseCurrency: 'CNY',
        summary,
        positions: [etf300, bond],
        availableCashBaseMinor: toMinorUnits(200_000, 'CNY'),
        reserve30dBaseMinor: 0,
        fundDisclosures: disclosures
      },
      'en'
    )

    expect(fundIntoFund.overlapHits).toHaveLength(1)
    expect(fundIntoFund.overlapHits[0].existingWeightBps).toBe(300)
    expect(fundIntoFund.overlapHits[0].projectedWeightBps).toBe(525)
    expect(fundIntoFund.overlapHits[0].deltaBps).toBe(225)
    expect(fundIntoFund.overlapHits[0].sharedByFunds).toEqual(['110011', '510300'])
    expect(fundIntoFund.overallVerdict).toBe('caution')
  })

  it('computes top-3 stress-test deltas and MA5 anti-chase staged tranches with exact remainder on tranche 1', () => {
    const posCn = makePosition({
      assetId: 'asset-cn',
      symbol: '510300',
      name: '沪深300ETF',
      market: 'CN_ETF',
      assetClass: 'etf',
      mvBaseMinor: toMinorUnits(100_000, 'CNY'),
      price: 4
    })
    const summary = makeSummary({
      totalAssetsBaseMinor: toMinorUnits(300_000, 'CNY'),
      cashAvailableBaseMinor: toMinorUnits(200_000, 'CNY')
    })

    // Build an overextended technical snapshot (+8.5% above MA5)
    const overextendedSnap: TechnicalIndicatorSnapshot = {
      symbol: '510300',
      market: 'CN_ETF',
      adjMode: 'qfq',
      barCount: 60,
      asOfDate: '2026-12-12',
      latestClose: 4.34,
      ma5: 4.0,
      ma10: 3.9,
      ma20: 3.75,
      ma60: 3.6,
      maAlignment: 'bullish_aligned',
      biasMa5Pct: 8.5,
      biasMa20Pct: 15.73,
      overextendedAboveMa5: true,
      rsi14: 74,
      rsiZone: 'overbought',
      macdDif: 0.12,
      macdDea: 0.08,
      macdHist: 0.08,
      macdCross: 'none',
      bollUpper: 4.4,
      bollMid: 3.75,
      bollLower: 3.1,
      bollPositionPct: 95,
      atr14: 0.1,
      atrPct: 2.3,
      volumeRatio5d: 1.4,
      volumeRatio20d: 1.5,
      support60d: 3.4,
      resistance60d: 4.4,
      high180d: 4.4,
      low180d: 3.2,
      drawdownFrom180dHighPct: -1.36,
      buyZoneSignal: 'overextended_chase_risk'
    }

    // Amount = 10,000.01 CNY (1,000,001 minor units) split across 3 tranches -> 333,335 + 333,333 + 333,333
    const resZh = simulatePreTradeImpactPure(
      {
        request: {
          symbol: '510300',
          market: 'CN_ETF',
          assetId: 'asset-cn',
          action: 'buy',
          plannedAmountMinor: 1_000_001,
          unitPriceScaled: toScaledPrice(4.34),
          tranches: 3
        },
        asOfDate: '2026-12-12',
        baseCurrency: 'CNY',
        summary,
        positions: [posCn],
        availableCashBaseMinor: toMinorUnits(200_000, 'CNY'),
        reserve30dBaseMinor: toMinorUnits(20_000, 'CNY'),
        technicalSnapshot: overextendedSnap
      },
      'zh-CN'
    )

    // Verify top 3 stress deltas (signed PnL delta: negative = loss, deeper loss => negative lossDeltaMinor)
    expect(resZh.stressDeltas).toHaveLength(3)
    const cnShock = resZh.stressDeltas.find((s) => s.scenarioId === 'cn_hk_selloff')!
    expect(cnShock).toBeDefined()
    expect(cnShock.lossBeforeMinor).toBeLessThan(0)
    expect(cnShock.lossAfterMinor).toBeLessThan(cnShock.lossBeforeMinor)
    expect(cnShock.lossDeltaMinor).toBe(cnShock.lossAfterMinor - cnShock.lossBeforeMinor)
    expect(cnShock.lossDeltaMinor).toBeLessThan(0)
    expect(Math.abs(cnShock.drawdownAfterBps)).toBeGreaterThan(Math.abs(cnShock.drawdownBeforeBps))

    // Verify MA5 anti-chase guardrail & exact tranche split with remainder on tranche 1
    expect(resZh.technicalGuardrail.available).toBe(true)
    expect(resZh.technicalGuardrail.overextendedAboveMa5).toBe(true)
    expect(resZh.technicalGuardrail.biasMa5Pct).toBe(8.5)
    expect(resZh.technicalGuardrail.recommendedTranches).toHaveLength(3)
    const [t1, t2, t3] = resZh.technicalGuardrail.recommendedTranches
    expect(t1.amountMinor).toBe(333_335)
    expect(t2.amountMinor).toBe(333_333)
    expect(t3.amountMinor).toBe(333_333)
    expect(t1.amountMinor + t2.amountMinor + t3.amountMinor).toBe(1_000_001)
    // Pullback prices must be strictly below current overextended price (4.34) and stepped down
    expect(t1.suggestedPriceScaled).toBe(toScaledPrice(4.0)) // MA5
    expect(t2.suggestedPriceScaled).toBe(toScaledPrice(3.9)) // MA10
    expect(t3.suggestedPriceScaled).toBe(toScaledPrice(3.75)) // MA20
    expect(t1.label).toContain('第 1/3 批')
    expect(t1.rationale).toContain('防追高')
    expect(EMOJI_RE.test(t1.rationale)).toBe(false)

    // Verify English output has zero Han characters and zero Emoji
    const resEn = simulatePreTradeImpactPure(
      {
        request: {
          symbol: '510300',
          market: 'CN_ETF',
          assetId: 'asset-cn',
          action: 'buy',
          plannedAmountMinor: 1_000_001,
          unitPriceScaled: toScaledPrice(4.34),
          tranches: 3
        },
        asOfDate: '2026-12-12',
        baseCurrency: 'CNY',
        summary,
        positions: [posCn],
        availableCashBaseMinor: toMinorUnits(200_000, 'CNY'),
        reserve30dBaseMinor: toMinorUnits(20_000, 'CNY'),
        technicalSnapshot: overextendedSnap
      },
      'en'
    )
    expect(resEn.technicalGuardrail.recommendedTranches[0].label).toBe('Tranche 1/3')
    expect(resEn.technicalGuardrail.recommendedTranches[0].rationale).toContain('Anti-chase')
    for (const w of resEn.warnings) {
      expect(/[\u4E00-\u9FFF]/.test(w)).toBe(false)
      expect(EMOJI_RE.test(w)).toBe(false)
    }

    // Buying GOLD should REDUCE cn_hk_selloff loss (gold has +500 bps shock -> positive lossDeltaMinor improvement)
    const goldHedge = simulatePreTradeImpactPure(
      {
        request: {
          symbol: 'AU99.99',
          market: 'GOLD_CN',
          action: 'buy',
          plannedAmountMinor: toMinorUnits(50_000, 'CNY'),
          unitPriceScaled: toScaledPrice(600)
        },
        asOfDate: '2026-12-12',
        baseCurrency: 'CNY',
        summary,
        positions: [posCn],
        availableCashBaseMinor: toMinorUnits(200_000, 'CNY'),
        reserve30dBaseMinor: 0
      },
      'en'
    )
    const goldCnShock = goldHedge.stressDeltas.find((s) => s.scenarioId === 'cn_hk_selloff')!
    expect(goldCnShock.lossDeltaMinor).toBeGreaterThan(0)
  })
})

// ---------------------------------------------------------------------------
// 2. Pure Engine Tests: Personal Trading Behavior Analytics
// ---------------------------------------------------------------------------

describe('v0.12.0 Personal Trading Behavior Analytics (pure engine)', () => {
  it('computes exact 5/20/60d post-buy, MA5 chase detection, post-sell regret, Emotion x Strategy matrix, friction audit, and bilingual insights', () => {
    // 90 weekday trading days starting Mon 2026-01-05
    const dates = makeWeekdayDates(90, '2026-01-05')
    // Build controlled close series for CN_A:600519
    // Days 0..4 = 100 (pre-trade MA5 = 100)
    // Day 5 (BUY #1 calm @ 100 -> NOT chase):
    //   +5d = Day 10 -> 110 (+1000 bps)
    //   +20d = Day 25 -> 120 (+2000 bps)
    //   +60d = Day 65 -> 130 (+3000 bps)
    // Day 15 (BUY #2 FOMO chase @ 121 when days 10..14 = 110 -> MA5=110, 121/110 = +10% > 5% -> CHASE!):
    //   +5d = Day 20 -> 108.9 (-1000 bps)
    //   +20d = Day 35 -> 96.8 (-2000 bps)
    //   +60d = Day 75 -> 108.9 (-1000 bps)
    // Day 25 (SELL #1 @ 120 -> sold early! +20d = Day 45 -> 132 (+1000 bps > +500 bps)):
    //   +5d = Day 30 -> 126 (+500 bps)
    //   +20d = Day 45 -> 132 (+1000 bps -> sold early!)
    //   +60d = Day 85 -> 144 (+2000 bps)
    // Day 45 (SELL #2 @ 132 -> good sell! +20d = Day 65 -> 118.8? Wait, Day 65 is used by Buy #1, so put SELL #2 on Day 50 @ 140):
    //   +5d = Day 55 -> 133 (-500 bps)
    //   +20d = Day 70 -> 126 (-1000 bps -> good sell, NOT sold early!)
    //   +60d = Day 110 -> beyond asOfDate (pending, not evaluated!)
    const closes = new Array<number>(90).fill(110)
    for (let i = 0; i <= 5; i += 1) closes[i] = 100
    for (let i = 10; i <= 14; i += 1) closes[i] = 110
    closes[15] = 121
    closes[20] = 108.9
    closes[25] = 120
    closes[30] = 126
    closes[35] = 96.8
    closes[45] = 132
    closes[50] = 140
    closes[55] = 133
    closes[65] = 130
    closes[70] = 126
    closes[75] = 108.9
    closes[85] = 144

    const bars = dates.map((d, i) => makeBar(d, closes[i], { market: 'CN_A', symbol: '600519' }))
    // Also inject a Saturday bar with wild price (999) to prove weekends are NEVER picked!
    bars.push(makeBar('2026-01-17', 999, { market: 'CN_A', symbol: '600519' }))

    const ohlcvMap = new Map<string, OhlcvBarRecord[]>([
      [makeBehaviorSeriesKey('CN_A', '600519'), bars]
    ])

    const trades: BehaviorTradeInput[] = [
      {
        eventId: 'ev-buy-1',
        eventType: 'BUY',
        eventDate: dates[5],
        seqInDay: 1,
        assetId: 'asset-mt',
        instrumentId: 'inst-mt',
        symbol: '600519',
        market: 'CN_A',
        currency: 'CNY',
        quantityScaled: toScaledQty(100),
        unitPriceScaled: toScaledPrice(100),
        grossAmountMinor: toMinorUnits(10_000, 'CNY'),
        grossAmountBaseMinor: toMinorUnits(10_000, 'CNY'),
        feeMinor: toMinorUnits(15, 'CNY'),
        taxMinor: 0,
        feeAndTaxBaseMinor: toMinorUnits(15, 'CNY'),
        hasJournal: true,
        emotionTag: '冷静计划内',
        strategyTag: '核心底仓'
      },
      {
        eventId: 'ev-buy-2',
        eventType: 'BUY',
        eventDate: dates[15],
        seqInDay: 1,
        assetId: 'asset-mt',
        instrumentId: 'inst-mt',
        symbol: '600519',
        market: 'CN_A',
        currency: 'CNY',
        quantityScaled: toScaledQty(100),
        unitPriceScaled: toScaledPrice(121),
        grossAmountMinor: toMinorUnits(12_100, 'CNY'),
        grossAmountBaseMinor: toMinorUnits(12_100, 'CNY'),
        feeMinor: toMinorUnits(18, 'CNY'),
        taxMinor: 0,
        feeAndTaxBaseMinor: toMinorUnits(18, 'CNY'),
        hasJournal: true,
        emotionTag: 'FOMO 追高',
        strategyTag: null // tests bilingual unlabeled fallback!
      },
      {
        eventId: 'ev-sell-1',
        eventType: 'SELL',
        eventDate: dates[25],
        seqInDay: 1,
        assetId: 'asset-mt',
        instrumentId: 'inst-mt',
        symbol: '600519',
        market: 'CN_A',
        currency: 'CNY',
        quantityScaled: toScaledQty(100),
        unitPriceScaled: toScaledPrice(120),
        grossAmountMinor: toMinorUnits(12_000, 'CNY'),
        grossAmountBaseMinor: toMinorUnits(12_000, 'CNY'),
        feeMinor: toMinorUnits(12, 'CNY'),
        taxMinor: toMinorUnits(12, 'CNY'),
        feeAndTaxBaseMinor: toMinorUnits(24, 'CNY'),
        hasJournal: true,
        emotionTag: '冷静计划内',
        strategyTag: '核心底仓'
      },
      {
        eventId: 'ev-sell-2',
        eventType: 'SELL',
        eventDate: dates[50],
        seqInDay: 1,
        assetId: 'asset-mt',
        instrumentId: 'inst-mt',
        symbol: '600519',
        market: 'CN_A',
        currency: 'CNY',
        quantityScaled: toScaledQty(100),
        unitPriceScaled: toScaledPrice(140),
        grossAmountMinor: toMinorUnits(14_000, 'CNY'),
        grossAmountBaseMinor: toMinorUnits(14_000, 'CNY'),
        feeMinor: toMinorUnits(14, 'CNY'),
        taxMinor: toMinorUnits(14, 'CNY'),
        feeAndTaxBaseMinor: toMinorUnits(28, 'CNY'),
        hasJournal: false,
        emotionTag: null,
        strategyTag: null
      }
    ]

    const asOfDate = dates[89]
    const resZh = computeTradingBehaviorReviewPure(
      {
        asOfDate,
        computedAt: '2026-05-15T10:00:00.000Z',
        scope: 'net_worth',
        baseCurrency: 'CNY',
        trades,
        ohlcvBarsByKey: ohlcvMap
      },
      'zh-CN'
    )

    // Post-buy 5d/20d/60d:
    // 5d: (+1000, -1000) -> avg 0, win 5000 bps, chaseCount 1, chaseAvg -1000
    expect(resZh.buyOutcomes['5d'].sampleCount).toBe(2)
    expect(resZh.buyOutcomes['5d'].evaluatedCount).toBe(2)
    expect(resZh.buyOutcomes['5d'].avgReturnBps).toBe(0)
    expect(resZh.buyOutcomes['5d'].winRateBps).toBe(5000)
    expect(resZh.buyOutcomes['5d'].chaseEntryCount).toBe(1)
    expect(resZh.buyOutcomes['5d'].chaseAvgReturnBps).toBe(-1000)

    // 20d: (+2000, -2000) -> avg 0, win 5000 bps, chaseAvg -2000
    expect(resZh.buyOutcomes['20d'].avgReturnBps).toBe(0)
    expect(resZh.buyOutcomes['20d'].winRateBps).toBe(5000)
    expect(resZh.buyOutcomes['20d'].chaseEntryCount).toBe(1)
    expect(resZh.buyOutcomes['20d'].chaseAvgReturnBps).toBe(-2000)

    // 60d: (+3000, -1000) -> avg +1000, win 5000 bps, chaseAvg -1000
    expect(resZh.buyOutcomes['60d'].avgReturnBps).toBe(1000)
    expect(resZh.buyOutcomes['60d'].winRateBps).toBe(5000)
    expect(resZh.buyOutcomes['60d'].chaseAvgReturnBps).toBe(-1000)

    // Post-sell regret 5d/20d/60d:
    // 5d: (+500, -500) -> avg 0, win 5000 bps
    expect(resZh.sellRegretOutcomes['5d'].evaluatedCount).toBe(2)
    expect(resZh.sellRegretOutcomes['5d'].avgReturnBps).toBe(0)
    expect(resZh.sellRegretOutcomes['5d'].winRateBps).toBe(5000)
    // 20d: (+1000 sold early, -1000 good sell) -> avg 0, win 5000 bps
    expect(resZh.sellRegretOutcomes['20d'].evaluatedCount).toBe(2)
    expect(resZh.sellRegretOutcomes['20d'].avgReturnBps).toBe(0)
    expect(resZh.sellRegretOutcomes['20d'].winRateBps).toBe(5000)
    // 60d: only SELL #1 elapsed (+2000), SELL #2 pending (anti-lookahead!)
    expect(resZh.sellRegretOutcomes['60d'].sampleCount).toBe(2)
    expect(resZh.sellRegretOutcomes['60d'].evaluatedCount).toBe(1)
    expect(resZh.sellRegretOutcomes['60d'].avgReturnBps).toBe(2000)

    // Emotion x Strategy matrix (only the 3 journaled trades):
    expect(resZh.tagMatrix).toHaveLength(2)
    const calmCell = resZh.tagMatrix.find(
      (c) => c.emotionTag === '冷静计划内' && c.strategyTag === '核心底仓'
    )!
    expect(calmCell).toBeDefined()
    expect(calmCell.tradeCount).toBe(2)
    expect(calmCell.buyCount).toBe(1)
    expect(calmCell.sellCount).toBe(1)
    expect(calmCell.evaluated20dCount).toBe(2)
    // Buy #1 (+2000) and Sell #1 (regret -> decisionReturn = -1000) => avg = +500, winRate = 5000
    expect(calmCell.avg20dReturnBps).toBe(500)
    expect(calmCell.winRate20dBps).toBe(5000)

    const fomoCell = resZh.tagMatrix.find(
      (c) => c.emotionTag === 'FOMO 追高' && c.strategyTag === '未标注'
    )!
    expect(fomoCell).toBeDefined()
    expect(fomoCell.tradeCount).toBe(1)
    expect(fomoCell.avg20dReturnBps).toBe(-2000)
    expect(fomoCell.winRate20dBps).toBe(0)

    // Friction audit:
    // totalFeeAndTaxBaseMinor = 15 + 18 + 24 + 28 = 85 CNY = 8,500 minor
    // totalGrossBaseMinor = 10,000 + 12,100 + 12,000 + 14,000 = 48,100 CNY = 4,810,000 minor
    // feeDragBps = roundHalfEven(8500 * 10000 / 4810000) = 18 bps
    expect(resZh.frictionAudit.totalTrades).toBe(4)
    expect(resZh.frictionAudit.buyCount).toBe(2)
    expect(resZh.frictionAudit.sellCount).toBe(2)
    expect(resZh.frictionAudit.journalCoveragePct).toBe(75)
    expect(resZh.frictionAudit.totalFeeAndTaxBaseMinor).toBe(toMinorUnits(85, 'CNY'))
    expect(resZh.frictionAudit.feeDragBps).toBe(18)
    expect(resZh.frictionAudit.chaseBuyRatioPct).toBe(50)
    expect(resZh.frictionAudit.soldEarlyRatioPct).toBe(50)
    expect(resZh.frictionAudit.avgHoldingDaysEstimate).toBeGreaterThan(20)

    // Insights hygiene (2-4 insights, strictly 个人, zero 家庭, zero Emoji)
    expect(resZh.topInsights.length).toBeGreaterThanOrEqual(2)
    expect(resZh.topInsights.length).toBeLessThanOrEqual(4)
    expect(resZh.topInsights.some((s) => s.includes('个人'))).toBe(true)
    for (const s of resZh.topInsights) {
      expect(s.includes('家庭')).toBe(false)
      expect(EMOJI_RE.test(s)).toBe(false)
    }

    // English locale check: unlabeled fallback is 'Untagged', zero Han characters in insights with EN tags
    const enTrades = trades.map((t) => ({
      ...t,
      emotionTag:
        t.emotionTag === '冷静计划内'
          ? 'Calm and on plan'
          : t.emotionTag === 'FOMO 追高'
            ? 'Chasing gains (FOMO)'
            : t.emotionTag,
      strategyTag: t.strategyTag === '核心底仓' ? 'Core holding' : t.strategyTag
    }))
    const resEn = computeTradingBehaviorReviewPure(
      {
        asOfDate,
        scope: 'net_worth',
        baseCurrency: 'CNY',
        trades: enTrades,
        ohlcvBarsByKey: ohlcvMap
      },
      'en'
    )
    expect(resEn.tagMatrix.some((c) => c.strategyTag === 'Untagged')).toBe(true)
    expect(resEn.topInsights.length).toBeGreaterThanOrEqual(2)
    expect(resEn.topInsights.length).toBeLessThanOrEqual(4)
    for (const s of resEn.topInsights) {
      expect(/[\u4E00-\u9FFF]/.test(s)).toBe(false)
      expect(EMOJI_RE.test(s)).toBe(false)
    }
  })

  it('falls back to price_observations when OHLCV is missing and handles empty trades cleanly', () => {
    // Friday 2026-06-05 -> +5 weekday trading days = Friday 2026-06-12 (skips Sat/Sun!)
    const obsMap = new Map<string, PriceObservationRecord[]>([
      [
        'inst-obs-1',
        [
          {
            id: 'obs-weekend',
            instrumentId: 'inst-obs-1',
            tradeDate: '2026-06-13', // Saturday -> must be ignored!
            observedAt: '2026-06-13T08:00:00.000Z',
            firstAvailableAt: '2026-06-13T08:00:00.000Z',
            priceScaled: toScaledPrice(999),
            prevCloseScaled: null,
            currency: 'USD',
            priceUnit: 'share',
            priceType: 'close',
            source: 'test',
            isStale: false,
            isManual: false,
            createdAt: '2026-06-13T08:00:00.000Z'
          },
          {
            id: 'obs-5d',
            instrumentId: 'inst-obs-1',
            tradeDate: '2026-06-12', // Friday (+5 trading days from 2026-06-05)
            observedAt: '2026-06-12T16:00:00.000Z',
            firstAvailableAt: '2026-06-12T16:00:00.000Z',
            priceScaled: toScaledPrice(115),
            prevCloseScaled: null,
            currency: 'USD',
            priceUnit: 'share',
            priceType: 'close',
            source: 'test',
            isStale: false,
            isManual: false,
            createdAt: '2026-06-12T16:00:00.000Z'
          }
        ]
      ]
    ])

    const res = computeTradingBehaviorReviewPure(
      {
        asOfDate: '2026-06-20',
        scope: 'investment',
        baseCurrency: 'CNY',
        trades: [
          {
            eventId: 'ev-obs-buy',
            eventType: 'BUY',
            eventDate: '2026-06-05',
            seqInDay: 1,
            assetId: 'asset-obs',
            instrumentId: 'inst-obs-1',
            symbol: 'MSFT',
            market: 'US',
            currency: 'USD',
            quantityScaled: toScaledQty(10),
            unitPriceScaled: toScaledPrice(100),
            grossAmountMinor: toMinorUnits(1000, 'USD'),
            grossAmountBaseMinor: toMinorUnits(7200, 'CNY'),
            feeMinor: toMinorUnits(1, 'USD'),
            taxMinor: 0,
            feeAndTaxBaseMinor: toMinorUnits(7.2, 'CNY'),
            hasJournal: false,
            emotionTag: null,
            strategyTag: null
          }
        ],
        ohlcvBarsByKey: new Map(),
        priceObservationsByInstrumentId: obsMap
      },
      'en'
    )

    // 100 -> 115 = +1500 bps via price_observations fallback!
    expect(res.buyOutcomes['5d'].evaluatedCount).toBe(1)
    expect(res.buyOutcomes['5d'].avgReturnBps).toBe(1500)
    expect(res.buyOutcomes['5d'].winRateBps).toBe(10000)
    expect(res.frictionAudit.chaseBuyRatioPct).toBeNull() // no OHLCV for MA5 check

    // Empty trade ledger check
    const emptyRes = computeTradingBehaviorReviewPure(
      {
        asOfDate: '2026-12-12',
        scope: 'net_worth',
        baseCurrency: 'CNY',
        trades: []
      },
      'zh-CN'
    )
    expect(emptyRes.frictionAudit.totalTrades).toBe(0)
    expect(emptyRes.frictionAudit.journalCoveragePct).toBe(0)
    expect(emptyRes.frictionAudit.avgHoldingDaysEstimate).toBeNull()
    expect(emptyRes.tagMatrix).toEqual([])
    expect(emptyRes.topInsights).toHaveLength(2)
    expect(emptyRes.topInsights.every((s) => !s.includes('家庭') && !EMOJI_RE.test(s))).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// 3. Integration Tests: DecisionWorkbenchService (Real SQLite + MarketCacheDb + Zero DB Mutation)
// ---------------------------------------------------------------------------

describe('v0.12.0 DecisionWorkbenchService integration & strict read-only invariant', () => {
  it('runs simulatePreTradeImpact and getTradingBehaviorReview end-to-end with ZERO SQLite or cache DB mutations', () => {
    const dir = makeTempDir('gildstep-v12-decision-')
    const dbPath = path.join(dir, 'real.db')
    const cachePath = path.join(dir, 'market-cache.db')

    const fixedNow = new Date('2026-06-15T10:00:00.000Z')
    const engine = trackEngine(new SqliteEngine(dbPath))
    initializeFreshDatabase(engine, {
      profile: 'real',
      baseCurrency: 'CNY',
      nowIso: fixedNow.toISOString()
    })
    const repos = createRepositories(engine, { nowProvider: () => fixedNow })

    const cacheDb = trackCache(new MarketCacheDb(cachePath, { nowProvider: () => fixedNow }))
    const sessionClient = new QuoteSessionClient({ session: makeMockSession() })
    const ohlcvService = new OhlcvService({
      cacheDb,
      sessionClient,
      nowProvider: () => fixedNow
    })

    // Seed accounts & assets
    const accCash = repos.portfolio.upsertAccount({
      name: '个人活期账户',
      institution: '招商银行',
      accountType: 'bank',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: 'grp-default-invest'
    })
    const accCard = repos.portfolio.upsertAccount({
      name: '信用卡账户',
      institution: '招商银行',
      accountType: 'credit_card',
      defaultCurrency: 'CNY',
      isLiquidCash: false,
      includeInInvestment: false,
      groupId: 'grp-default-invest'
    })

    const assetEtf = repos.portfolio.upsertAsset({
      symbol: '510300',
      market: 'CN_ETF',
      assetClass: 'etf',
      name: '沪深300ETF',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      defaultFeeBps: 10,
      includeInInvestment: true,
      accountId: accCash.id,
      groupId: 'grp-default-invest'
    })
    const assetStock = repos.portfolio.upsertAsset({
      symbol: '600519',
      market: 'CN_A',
      assetClass: 'equity_cn',
      name: '贵州茅台',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      defaultFeeBps: 10,
      includeInInvestment: true,
      accountId: accCash.id,
      groupId: 'grp-default-invest'
    })
    const assetUs = repos.portfolio.upsertAsset({
      symbol: 'AAPL',
      market: 'US',
      assetClass: 'equity_us',
      name: 'Apple Inc.',
      currency: 'USD',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      defaultFeeBps: 10,
      includeInInvestment: true,
      accountId: accCash.id,
      groupId: 'grp-default-invest'
    })

    // Seed FX & quotes
    repos.portfolio.saveFxBatch(
      [
        {
          pair: 'USD/CNY',
          rateMicros: 7_200_000,
          quoteAt: '2026-06-15T09:00:00.000Z',
          fetchedAt: '2026-06-15T09:00:00.000Z',
          source: 'test',
          manualOverrideMicros: null
        }
      ],
      '2026-06-15'
    )

    // Seed cash deposit = 100,000 CNY + 2,005 USD (for linked AAPL BUY)
    repos.portfolio.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: '2026-01-05',
      accountId: accCash.id,
      linkCashAccount: true,
      grossAmountMinor: toMinorUnits(100_000, 'CNY'),
      currency: 'CNY'
    })
    repos.portfolio.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: '2026-01-05',
      accountId: accCash.id,
      linkCashAccount: true,
      grossAmountMinor: toMinorUnits(2_005, 'USD'),
      currency: 'USD',
      txFxRateMicros: 7_200_000
    })

    // Seed 75 weekday OHLCV bars for 600519 ending with an overextended spike above MA5 (+8%)
    const dates = makeWeekdayDates(75, '2026-01-05')
    const mtBars: OhlcvBarRecord[] = dates.map((d, idx) => {
      let close = 100
      if (idx >= 10 && idx < 30) close = 110
      else if (idx >= 30 && idx < 70) close = 120
      else if (idx >= 70 && idx < 74) close = 120
      else if (idx === 74) close = 132 // spike > +5% above MA5 (~122.4)
      return makeBar(d, close, { market: 'CN_A', symbol: '600519', currency: 'CNY' })
    })
    cacheDb.upsertBars(mtBars, { market: 'CN_A', symbol: '600519', source: 'test' })
    // Verify fixture snap is indeed overextended
    expect(
      computeTechnicalIndicators({ symbol: '600519', market: 'CN_A', bars: mtBars }).snapshot
        .overextendedAboveMa5
    ).toBe(true)

    // Seed real BUY & SELL trades + a REVERSED BUY trade (which MUST be excluded!)
    repos.portfolio.recordTrade({
      eventType: 'BUY',
      eventDate: dates[5],
      accountId: accCash.id,
      assetId: assetEtf.id,
      cashAccountId: accCash.id,
      linkCashAccount: true,
      quantityScaled: toScaledQty(10_000),
      unitPriceScaled: toScaledPrice(4),
      grossAmountMinor: toMinorUnits(40_000, 'CNY'),
      feeMinor: toMinorUnits(40, 'CNY'),
      currency: 'CNY',
      journal: {
        thesis: 'Core broad ETF allocation',
        strategyTag: '核心底仓',
        emotionTag: '冷静计划内'
      }
    })

    repos.portfolio.recordTrade({
      eventType: 'BUY',
      eventDate: dates[5],
      accountId: accCash.id,
      assetId: assetStock.id,
      cashAccountId: accCash.id,
      linkCashAccount: true,
      quantityScaled: toScaledQty(100),
      unitPriceScaled: toScaledPrice(100),
      grossAmountMinor: toMinorUnits(10_000, 'CNY'),
      feeMinor: toMinorUnits(10, 'CNY'),
      currency: 'CNY',
      journal: {
        thesis: 'Quality consumer staple',
        strategyTag: '核心底仓',
        emotionTag: '冷静计划内'
      }
    })

    // Reversed trade: must NOT count in trading behavior review!
    const reversedBuy = repos.portfolio.recordTrade({
      eventType: 'BUY',
      eventDate: dates[8],
      accountId: accCash.id,
      assetId: assetStock.id,
      cashAccountId: accCash.id,
      linkCashAccount: true,
      quantityScaled: toScaledQty(50),
      unitPriceScaled: toScaledPrice(100),
      grossAmountMinor: toMinorUnits(5_000, 'CNY'),
      feeMinor: toMinorUnits(500, 'CNY'), // large sentinel fee that must disappear after reversal!
      currency: 'CNY'
    })
    repos.portfolio.reverseEvent(reversedBuy.event.id, 'Duplicate test entry')

    // Record a SELL of half the 600519 position on dates[15] @ 110 (after 20 trading days dates[35] = 120 -> +909 bps > +500 bps -> sold early!)
    repos.portfolio.recordTrade({
      eventType: 'SELL',
      eventDate: dates[15],
      accountId: accCash.id,
      assetId: assetStock.id,
      cashAccountId: accCash.id,
      linkCashAccount: true,
      quantityScaled: toScaledQty(50),
      unitPriceScaled: toScaledPrice(110),
      grossAmountMinor: toMinorUnits(5_500, 'CNY'),
      feeMinor: toMinorUnits(5, 'CNY'),
      taxMinor: toMinorUnits(5, 'CNY'),
      currency: 'CNY',
      journal: {
        thesis: 'Trimmed on rally',
        strategyTag: '止盈降仓',
        emotionTag: '谨慎乐观'
      }
    })

    // Record a USD BUY on AAPL (no OHLCV cached -> tests price_observations fallback & USD->CNY fee conversion!)
    repos.portfolio.recordTrade({
      eventType: 'BUY',
      eventDate: dates[10],
      accountId: accCash.id,
      assetId: assetUs.id,
      cashAccountId: accCash.id,
      linkCashAccount: true,
      quantityScaled: toScaledQty(10),
      unitPriceScaled: toScaledPrice(200),
      grossAmountMinor: toMinorUnits(2_000, 'USD'),
      feeMinor: toMinorUnits(5, 'USD'), // 5 USD * 7.2 = 36 CNY
      currency: 'USD',
      txFxRateMicros: 7_200_000
    })

    // Seed AAPL price observation at +5 trading days (dates[15]) = $220 (+1000 bps)
    const aaplFresh = repos.portfolio.getAssetById(assetUs.id)!
    repos.portfolio.recordPriceObservation({
      instrumentId: aaplFresh.instrumentId!,
      tradeDate: dates[15],
      observedAt: `${dates[15]}T16:00:00.000Z`,
      priceScaled: toScaledPrice(220),
      currency: 'USD',
      priceUnit: 'share',
      priceType: 'close',
      source: 'test_obs'
    })

    // Seed latest quotes
    repos.portfolio.saveQuotesBatch([
      {
        assetId: assetEtf.id,
        officialPriceScaled: toScaledPrice(4.2),
        prevCloseScaled: toScaledPrice(4.1),
        changeBps: 244,
        currency: 'CNY',
        priceUnit: 'share',
        quoteAt: '2026-06-15T07:00:00.000Z',
        fetchedAt: '2026-06-15T07:00:00.000Z',
        navDate: '2026-06-15',
        source: 'test',
        manualOverridePriceScaled: null,
        manualOverrideAt: null
      },
      {
        assetId: assetStock.id,
        officialPriceScaled: toScaledPrice(132),
        prevCloseScaled: toScaledPrice(120),
        changeBps: 1000,
        currency: 'CNY',
        priceUnit: 'share',
        quoteAt: '2026-06-15T07:00:00.000Z',
        fetchedAt: '2026-06-15T07:00:00.000Z',
        navDate: '2026-06-15',
        source: 'test',
        manualOverridePriceScaled: null,
        manualOverrideAt: null
      },
      {
        assetId: assetUs.id,
        officialPriceScaled: toScaledPrice(220),
        prevCloseScaled: toScaledPrice(218),
        changeBps: 92,
        currency: 'USD',
        priceUnit: 'share',
        quoteAt: '2026-06-15T07:00:00.000Z',
        fetchedAt: '2026-06-15T07:00:00.000Z',
        navDate: '2026-06-15',
        source: 'test',
        manualOverridePriceScaled: null,
        manualOverrideAt: null
      }
    ])

    // Seed fund disclosure for 510300 containing 600519 at 12% weight (for look-through overlap)
    repos.portfolio.importFundDisclosure({
      fundSymbol: '510300',
      fundName: '沪深300ETF',
      instrumentId: repos.portfolio.getAssetById(assetEtf.id)!.instrumentId,
      reportPeriod: '2026Q1',
      disclosedAt: '2026-04-25',
      holdings: [
        {
          rank: 1,
          underlyingSymbol: '600519',
          underlyingName: '贵州茅台',
          market: 'CN_A',
          weightBps: 1200
        }
      ]
    })

    // Seed credit card with a 30,000 CNY statement due in 10 days (2026-06-25) -> 30d obligation reserve = 30,000 CNY
    const card = repos.obligations.upsertCard({
      accountId: accCard.id,
      cardName: '招行主卡',
      issuer: '招商银行',
      last4: '8888',
      creditLimitMinor: toMinorUnits(100_000, 'CNY'),
      currency: 'CNY',
      statementDay: 5,
      dueDayType: 'fixed_day',
      dueDayValue: 25,
      dueMonthOffset: 'same_month',
      defaultCashAccountId: accCash.id,
      repayMode: 'manual',
      remindDays: [3, 1, 0],
      remindTimeHhmm: '09:00'
    })
    repos.obligations.upsertStatement({
      cardId: card.id,
      cycleKey: '2026-06',
      statementDate: '2026-06-05',
      dueDate: '2026-06-25',
      currency: 'CNY',
      linkedCashAccountIdSnapshot: accCash.id,
      priorBalanceCarriedMinor: 0,
      newChargesMinor: toMinorUnits(30_000, 'CNY')
    })

    // Seed rebalance target
    repos.portfolio.saveRebalanceTarget({
      groupScopeKey: 'ALL',
      targetLevel: 'asset_class',
      templateName: 'custom',
      targetWeightsBps: {
        etf: 4000,
        equity_cn: 2000,
        equity_us: 2000,
        cash: 2000
      },
      driftThresholdBps: 300,
      minTradeMinor: toMinorUnits(100, 'CNY')
    })

    // Snapshot DB state BEFORE running read-only DecisionWorkbenchService methods
    const snapshotDbState = () => ({
      totalChanges: engine.get<{ c: number }>('SELECT total_changes() AS c')!,
      ledgerEvents: engine.get<{ c: number }>('SELECT COUNT(*) AS c FROM ledger_events')!.c,
      positionEntries: engine.get<{ c: number }>('SELECT COUNT(*) AS c FROM position_entries')!.c,
      cashEntries: engine.get<{ c: number }>('SELECT COUNT(*) AS c FROM cash_entries')!.c,
      journals: engine.get<{ c: number }>('SELECT COUNT(*) AS c FROM trade_journals')!.c,
      appMeta: engine.all<{ key: string; value_json: string }>(
        'SELECT key, value_json FROM app_meta ORDER BY key ASC'
      ),
      cacheStatus: cacheDb.getStatus()
    })

    const stateBefore = snapshotDbState()

    const service = new DecisionWorkbenchService({
      ohlcvService,
      cacheDb,
      nowProvider: () => fixedNow
    })

    // 1. Run Pre-Trade Simulation: BUY 40,000 CNY of overextended 600519
    // Available cash = 100,000 - 40,040 - 10,010 + 5,490 = 55,440 CNY; reserve = 30,000 CNY -> realInvestable = 25,440 CNY
    // Buying 40,000 CNY (+40 fee) leaves 15,400 < 30,000 -> breaches reserve redline!
    const preTradeRes = service.simulatePreTradeImpact(
      repos,
      {
        symbol: '600519',
        market: 'CN_A',
        assetId: assetStock.id,
        action: 'buy',
        plannedAmountMinor: toMinorUnits(40_000, 'CNY'),
        tranches: 3
      },
      'zh-CN'
    )

    expect(preTradeRes.cashImpact.availableCashBeforeBaseMinor).toBe(toMinorUnits(55_440, 'CNY'))
    expect(preTradeRes.cashImpact.reserve30dBaseMinor).toBe(toMinorUnits(30_000, 'CNY'))
    expect(preTradeRes.cashImpact.realInvestableBeforeBaseMinor).toBe(toMinorUnits(25_440, 'CNY'))
    expect(preTradeRes.cashImpact.breachesReserveRedline).toBe(true)
    expect(preTradeRes.overallVerdict).toBe('blocked_recommended')
    expect(preTradeRes.overlapHits.length).toBeGreaterThanOrEqual(1)
    expect(preTradeRes.overlapHits[0].sharedByFunds).toContain('510300')
    expect(preTradeRes.technicalGuardrail.available).toBe(true)
    expect(preTradeRes.technicalGuardrail.overextendedAboveMa5).toBe(true)
    expect(preTradeRes.technicalGuardrail.recommendedTranches).toHaveLength(3)
    expect(preTradeRes.stressDeltas).toHaveLength(3)
    expect(preTradeRes.concentrationImpact.maxDriftBeforeBps).not.toBeNull()
    expect(preTradeRes.concentrationImpact.maxDriftAfterBps).not.toBeNull()

    // 2. Run Trading Behavior Review (zh-CN + en)
    const behaviorZh = service.getTradingBehaviorReview(repos, { scope: 'net_worth' }, 'zh-CN')
    const behaviorEn = service.getTradingBehaviorReview(repos, { scope: 'net_worth' }, 'en')

    // 4 active trades: 3 BUYs (510300, 600519, AAPL) + 1 SELL (600519); reversed BUY MUST be excluded!
    expect(behaviorZh.frictionAudit.totalTrades).toBe(4)
    expect(behaviorZh.frictionAudit.buyCount).toBe(3)
    expect(behaviorZh.frictionAudit.sellCount).toBe(1)
    expect(behaviorZh.frictionAudit.journalCoveragePct).toBe(75) // 3 of 4 journaled
    // Exact base fees: 40 + 10 + (5+5) + 36 (5 USD * 7.2) = 96 CNY (reversed 500 CNY sentinel excluded!)
    expect(behaviorZh.frictionAudit.totalFeeAndTaxBaseMinor).toBe(toMinorUnits(96, 'CNY'))
    // BUY 600519 (OHLCV: 100->110 @ +5d = +1000 bps) + BUY AAPL (price_observations fallback: 200->220 @ +5d = +1000 bps)
    expect(behaviorZh.buyOutcomes['5d'].evaluatedCount).toBe(2)
    expect(behaviorZh.buyOutcomes['5d'].avgReturnBps).toBe(1000)
    expect(behaviorZh.buyOutcomes['5d'].winRateBps).toBe(10000)
    // SELL 600519 on dates[15] @ 110 -> dates[35] = 120 (+909 bps > +500 bps -> 100% sold early!)
    expect(behaviorZh.sellRegretOutcomes['20d'].evaluatedCount).toBe(1)
    expect(behaviorZh.sellRegretOutcomes['20d'].avgReturnBps).toBe(909)
    expect(behaviorZh.frictionAudit.soldEarlyRatioPct).toBe(100)
    expect(behaviorZh.tagMatrix.length).toBe(2)
    expect(behaviorZh.topInsights.length).toBeGreaterThanOrEqual(2)
    expect(behaviorZh.topInsights.length).toBeLessThanOrEqual(4)
    expect(behaviorZh.topInsights.every((s) => !s.includes('家庭') && !EMOJI_RE.test(s))).toBe(true)
    expect(behaviorEn.topInsights.length).toBeGreaterThanOrEqual(2)
    expect(behaviorEn.topInsights.every((s) => !EMOJI_RE.test(s))).toBe(true)

    // Verify STRICT ZERO DB MUTATION on both user SQLite DB and market-cache.db!
    const stateAfter = snapshotDbState()
    expect(stateAfter.totalChanges.c).toBe(stateBefore.totalChanges.c)
    expect(stateAfter.ledgerEvents).toBe(stateBefore.ledgerEvents)
    expect(stateAfter.positionEntries).toBe(stateBefore.positionEntries)
    expect(stateAfter.cashEntries).toBe(stateBefore.cashEntries)
    expect(stateAfter.journals).toBe(stateBefore.journals)
    expect(stateAfter.appMeta).toEqual(stateBefore.appMeta)
    expect(stateAfter.cacheStatus.totalBars).toBe(stateBefore.cacheStatus.totalBars)
    expect(stateAfter.cacheStatus.symbolCount).toBe(stateBefore.cacheStatus.symbolCount)

    // Verify fromDate/toDate slicing preserves prior BUY lots for FIFO holding days without inflating window buyCount,
    // and works with cacheDb-only (no ohlcvService) as well as with zero cache!
    const cacheOnlyService = new DecisionWorkbenchService({
      ohlcvService: null,
      cacheDb,
      nowProvider: () => fixedNow
    })
    const slicedReview = cacheOnlyService.getTradingBehaviorReview(
      repos,
      { fromDate: dates[14], toDate: dates[74] },
      'en'
    )
    expect(slicedReview.frictionAudit.buyCount).toBe(0)
    expect(slicedReview.frictionAudit.sellCount).toBe(1)
    expect(slicedReview.frictionAudit.totalTrades).toBe(1)
    expect(slicedReview.frictionAudit.avgHoldingDaysEstimate).toBeGreaterThanOrEqual(14)

    const noCacheService = new DecisionWorkbenchService({
      ohlcvService: null,
      cacheDb: null,
      nowProvider: () => fixedNow
    })
    const noCachePreTrade = noCacheService.simulatePreTradeImpact(
      repos,
      {
        symbol: '600519',
        market: 'CN_A',
        assetId: assetStock.id,
        action: 'buy',
        plannedAmountMinor: 100_003,
        tranches: 5
      },
      'en'
    )
    expect(noCachePreTrade.technicalGuardrail.available).toBe(false)
    expect(noCachePreTrade.technicalGuardrail.overextendedAboveMa5).toBe(false)
    expect(noCachePreTrade.technicalGuardrail.recommendedTranches).toHaveLength(5)
    expect(noCachePreTrade.technicalGuardrail.recommendedTranches[0].amountMinor).toBe(20_003)
    expect(noCachePreTrade.technicalGuardrail.recommendedTranches[1].amountMinor).toBe(20_000)
    expect(
      noCachePreTrade.technicalGuardrail.recommendedTranches.reduce((s, t) => s + t.amountMinor, 0)
    ).toBe(100_003)
  })

  it('enforces exact strict threshold boundaries (>5% MA5 chase and >+500 bps sold-early)', () => {
    const dates = makeWeekdayDates(35, '2026-02-02')
    const closes = new Array<number>(35).fill(100)
    // Pre-trade days 0..4 = 100 -> MA5 = 100
    // Day 5: BUY #1 @ 105 (exactly +5.00% -> NOT chase), BUY #2 @ 105.01 (> +5% -> chase!)
    // Day 5: SELL #1 @ 100 -> Day 25 (+20d) = 105 (+500 bps exact -> NOT sold early!)
    // Day 6: SELL #2 @ 100 -> Day 26 (+20d) = 105.01 (+501 bps -> sold early!)
    closes[25] = 105
    closes[26] = 105.01

    const bars = dates.map((d, idx) => makeBar(d, closes[idx], { market: 'US', symbol: 'TEST' }))
    const ohlcvMap = new Map([[makeBehaviorSeriesKey('US', 'TEST'), bars]])

    const res = computeTradingBehaviorReviewPure(
      {
        asOfDate: dates[34],
        scope: 'net_worth',
        baseCurrency: 'USD',
        trades: [
          {
            eventId: 'b-eq',
            eventType: 'BUY',
            eventDate: dates[5],
            seqInDay: 1,
            assetId: 'a1',
            symbol: 'TEST',
            market: 'US',
            currency: 'USD',
            quantityScaled: toScaledQty(10),
            unitPriceScaled: toScaledPrice(105),
            grossAmountMinor: toMinorUnits(1050, 'USD'),
            grossAmountBaseMinor: toMinorUnits(1050, 'USD'),
            feeMinor: 0,
            taxMinor: 0,
            feeAndTaxBaseMinor: 0,
            hasJournal: false,
            emotionTag: null,
            strategyTag: null
          },
          {
            eventId: 'b-gt',
            eventType: 'BUY',
            eventDate: dates[5],
            seqInDay: 2,
            assetId: 'a1',
            symbol: 'TEST',
            market: 'US',
            currency: 'USD',
            quantityScaled: toScaledQty(10),
            unitPriceScaled: toScaledPrice(105.01),
            grossAmountMinor: toMinorUnits(1050.1, 'USD'),
            grossAmountBaseMinor: toMinorUnits(1050.1, 'USD'),
            feeMinor: 0,
            taxMinor: 0,
            feeAndTaxBaseMinor: 0,
            hasJournal: false,
            emotionTag: null,
            strategyTag: null
          },
          {
            eventId: 's-eq',
            eventType: 'SELL',
            eventDate: dates[5],
            seqInDay: 3,
            assetId: 'a1',
            symbol: 'TEST',
            market: 'US',
            currency: 'USD',
            quantityScaled: toScaledQty(5),
            unitPriceScaled: toScaledPrice(100),
            grossAmountMinor: toMinorUnits(500, 'USD'),
            grossAmountBaseMinor: toMinorUnits(500, 'USD'),
            feeMinor: 0,
            taxMinor: 0,
            feeAndTaxBaseMinor: 0,
            hasJournal: false,
            emotionTag: null,
            strategyTag: null
          },
          {
            eventId: 's-gt',
            eventType: 'SELL',
            eventDate: dates[6],
            seqInDay: 1,
            assetId: 'a1',
            symbol: 'TEST',
            market: 'US',
            currency: 'USD',
            quantityScaled: toScaledQty(5),
            unitPriceScaled: toScaledPrice(100),
            grossAmountMinor: toMinorUnits(500, 'USD'),
            grossAmountBaseMinor: toMinorUnits(500, 'USD'),
            feeMinor: 0,
            taxMinor: 0,
            feeAndTaxBaseMinor: 0,
            hasJournal: false,
            emotionTag: null,
            strategyTag: null
          }
        ],
        ohlcvBarsByKey: ohlcvMap
      },
      'en'
    )

    // Exactly 1 of 2 buys (>5%) is chase -> 50%, exactly 1 of 2 sells (>+500 bps) is sold early -> 50%
    expect(res.buyOutcomes['20d'].chaseEntryCount).toBe(1)
    expect(res.frictionAudit.chaseBuyRatioPct).toBe(50)
    expect(res.frictionAudit.soldEarlyRatioPct).toBe(50)
  })
})
