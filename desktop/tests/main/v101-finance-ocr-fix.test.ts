import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { SqliteEngine } from '../../src/main/db/engine'
import { initializeFreshDatabase } from '../../src/main/db/migrations'
import { createRepositories } from '../../src/main/db/repositories'
import { DecisionWorkbenchService } from '../../src/main/services/decision/decisionWorkbenchService'
import { toMinorUnits, toScaledPrice, toScaledQty } from '../../src/shared/engine/money'
import { parseOcrWatchlistCandidates } from '../../src/shared/engine/ocrParser'
import { simulatePreTradeImpactPure } from '../../src/shared/engine/preTradeSimulator'
import { runCostAwareBacktestPure } from '../../src/shared/engine/quantLab'
import type {
  AssetClass,
  AssetRecord,
  ComputedPosition,
  CurrencyCode,
  Market,
  OhlcvBarRecord,
  PortfolioSummary
} from '../../src/shared/types/domain'

const EMOJI_RE = /\p{Extended_Pictographic}/u
const HAN_RE = /[\u4E00-\u9FFF]/

const tempDirs: string[] = []
const openEngines: SqliteEngine[] = []

function makeTempDir(prefix = 'hf-v101-finance-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function trackEngine(engine: SqliteEngine): SqliteEngine {
  openEngines.push(engine)
  return engine
}

afterEach(() => {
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
})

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

function makeBars(
  dates: readonly string[],
  closes: readonly number[],
  opts: { symbol: string; market: Market; currency?: CurrencyCode }
): OhlcvBarRecord[] {
  const currency = opts.currency ?? (opts.market === 'US' ? 'USD' : 'CNY')
  return dates.map((barDate, idx) => {
    const c = closes[idx]
    const scaled = toScaledPrice(c)
    return {
      market: opts.market,
      symbol: opts.symbol,
      adjMode: 'qfq',
      barDate,
      openScaled: scaled,
      highScaled: scaled,
      lowScaled: scaled,
      closeScaled: scaled,
      adjCloseScaled: scaled,
      volume: 2_000_000,
      turnoverMinor: Math.round(c * 2_000_000 * 100),
      currency,
      source: 'test_fixture',
      fetchedAt: '2026-12-13T10:00:00.000Z'
    }
  })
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
  feeBps?: number
}): ComputedPosition {
  const currency = params.currency ?? 'CNY'
  const priceScaled = toScaledPrice(params.price ?? 10)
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
    quoteAt: '2026-12-13T08:00:00.000Z',
    navDate: '2026-12-13',
    isManualOverride: false,
    marketValueMinor: params.mvBaseMinor,
    marketValueBaseMinor: params.mvBaseMinor,
    fxRateToBaseMicros: 1_000_000,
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
    asOf: '2026-12-13',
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
    twr: { points: [], cumulativeTwr: null, maxDrawdown: 0.02, hasBreaks: false },
    assetClassBreakdown: [],
    currencyExposure: []
  }
}

// ---------------------------------------------------------------------------
// P1-08: Pre-Trade Oversell Cap & Conservation Invariant
// ---------------------------------------------------------------------------

describe('v1.0.1 P1-08 Pre-Trade Oversell Cap & Conservation Invariant', () => {
  it('caps selling ¥10,000 of a ¥1,000 holding to <= ¥999 net cash, never creates phantom cash, and never returns clear', () => {
    const posHeld = makePosition({
      assetId: 'asset-etf',
      symbol: '510300',
      name: '沪深300ETF',
      market: 'CN_ETF',
      assetClass: 'etf',
      mvBaseMinor: toMinorUnits(1_000, 'CNY'),
      price: 4,
      qty: 250,
      feeBps: 10 // 0.10% -> fee on ¥1,000 = ¥1.00 -> net proceeds = ¥999.00
    })

    const summary = makeSummary({
      totalAssetsBaseMinor: toMinorUnits(1_000, 'CNY'),
      cashAvailableBaseMinor: 0
    })

    // Case A: With ¥5,000 reserve -> selling ¥10,000 of ¥1,000 holding must cap proceeds to ¥999,
    // realInvestableAfterBaseMinor === 0, breachesReserveRedline === true, overallVerdict !== 'clear'
    const resZh = simulatePreTradeImpactPure(
      {
        request: {
          symbol: '510300',
          market: 'CN_ETF',
          assetId: 'asset-etf',
          action: 'sell',
          plannedAmountMinor: toMinorUnits(10_000, 'CNY'),
          unitPriceScaled: toScaledPrice(4)
        },
        asOfDate: '2026-12-13',
        computedAt: '2026-12-13T10:00:00.000Z',
        baseCurrency: 'CNY',
        summary,
        positions: [posHeld],
        availableCashBaseMinor: 0,
        reserve30dBaseMinor: toMinorUnits(5_000, 'CNY')
      },
      'zh-CN'
    )

    expect(resZh.cashImpact.sellCappedToHolding).toBe(true)
    expect(resZh.cashImpact.effectivePlannedAmountBaseMinor).toBe(toMinorUnits(1_000, 'CNY'))
    expect(resZh.estimatedFeeBaseMinor).toBe(toMinorUnits(1, 'CNY'))
    expect(resZh.cashImpact.availableCashAfterBaseMinor).toBe(toMinorUnits(999, 'CNY'))
    expect(resZh.cashImpact.availableCashAfterBaseMinor).toBeLessThanOrEqual(
      toMinorUnits(999, 'CNY')
    )
    expect(resZh.cashImpact.realInvestableAfterBaseMinor).toBe(0)
    expect(resZh.cashImpact.breachesReserveRedline).toBe(true)
    expect(resZh.concentrationImpact.symbolWeightAfterBps).toBe(0)
    expect(resZh.overallVerdict).not.toBe('clear')
    expect(resZh.warnings.length).toBeGreaterThanOrEqual(2)
    expect(resZh.warnings.every((w) => !w.includes('家庭') && !EMOJI_RE.test(w))).toBe(true)

    // Case B: Even with ¥0 reserve, overselling ¥10,000 of ¥1,000 holding is NEVER 'clear'
    const noReserveRes = simulatePreTradeImpactPure(
      {
        request: {
          symbol: '510300',
          market: 'CN_ETF',
          assetId: 'asset-etf',
          action: 'sell',
          plannedAmountMinor: toMinorUnits(10_000, 'CNY'),
          unitPriceScaled: toScaledPrice(4)
        },
        asOfDate: '2026-12-13',
        baseCurrency: 'CNY',
        summary,
        positions: [posHeld],
        availableCashBaseMinor: 0,
        reserve30dBaseMinor: 0
      },
      'en'
    )
    expect(noReserveRes.cashImpact.sellCappedToHolding).toBe(true)
    expect(noReserveRes.cashImpact.availableCashAfterBaseMinor).toBe(toMinorUnits(999, 'CNY'))
    expect(noReserveRes.overallVerdict).toBe('caution')
    expect(noReserveRes.warnings.every((w) => !HAN_RE.test(w) && !EMOJI_RE.test(w))).toBe(true)

    // Case C: Selling an unheld symbol (0 sellable holding) creates ¥0 cash and returns 'blocked_recommended'
    const zeroHeldRes = simulatePreTradeImpactPure(
      {
        request: {
          symbol: '600519',
          market: 'CN_A',
          action: 'sell',
          plannedAmountMinor: toMinorUnits(10_000, 'CNY'),
          unitPriceScaled: toScaledPrice(1500)
        },
        asOfDate: '2026-12-13',
        baseCurrency: 'CNY',
        summary,
        positions: [posHeld],
        availableCashBaseMinor: toMinorUnits(2_000, 'CNY'),
        reserve30dBaseMinor: 0
      },
      'en'
    )
    expect(zeroHeldRes.cashImpact.sellCappedToHolding).toBe(true)
    expect(zeroHeldRes.cashImpact.effectivePlannedAmountBaseMinor).toBe(0)
    expect(zeroHeldRes.estimatedFeeBaseMinor).toBe(0)
    expect(zeroHeldRes.cashImpact.availableCashAfterBaseMinor).toBe(toMinorUnits(2_000, 'CNY'))
    expect(zeroHeldRes.overallVerdict).toBe('blocked_recommended')
    expect(zeroHeldRes.warnings.every((w) => !HAN_RE.test(w) && !EMOJI_RE.test(w))).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// P1-09: Reserve Redline Unity, No Non-Liquid Fallback & Missing FX Safety
// ---------------------------------------------------------------------------

describe('v1.0.1 P1-09 Reserve Redline & Missing FX Unity', () => {
  it('flags remaining shortfall on SELL (never clear / never green safe) and flags missing FX on obligations', () => {
    const pos = makePosition({
      assetId: 'asset-a',
      symbol: '510300',
      name: '沪深300ETF',
      market: 'CN_ETF',
      assetClass: 'etf',
      mvBaseMinor: toMinorUnits(50_000, 'CNY'),
      price: 4,
      qty: 12_500
    })
    const summary = makeSummary({
      totalAssetsBaseMinor: toMinorUnits(60_000, 'CNY'),
      cashAvailableBaseMinor: toMinorUnits(10_000, 'CNY')
    })

    // Sell ¥5,000 when avail = ¥10,000 and reserve = ¥40,000 -> availAfter = ¥14,995 < ¥40,000 (shortfall still ¥25,005 > 0!)
    const stillShort = simulatePreTradeImpactPure(
      {
        request: {
          symbol: '510300',
          market: 'CN_ETF',
          assetId: 'asset-a',
          action: 'sell',
          plannedAmountMinor: toMinorUnits(5_000, 'CNY'),
          unitPriceScaled: toScaledPrice(4)
        },
        asOfDate: '2026-12-13',
        baseCurrency: 'CNY',
        summary,
        positions: [pos],
        availableCashBaseMinor: toMinorUnits(10_000, 'CNY'),
        reserve30dBaseMinor: toMinorUnits(40_000, 'CNY'),
        reserveWindowDays: 45
      },
      'zh-CN'
    )

    expect(stillShort.cashImpact.availableCashAfterBaseMinor).toBe(toMinorUnits(14_995, 'CNY'))
    expect(stillShort.cashImpact.realInvestableAfterBaseMinor).toBe(0)
    expect(stillShort.cashImpact.reserveWindowDays).toBe(45)
    expect(stillShort.cashImpact.breachesReserveRedline).toBe(true)
    expect(stillShort.overallVerdict).not.toBe('clear')
    expect(stillShort.warnings.some((w) => w.includes('45') && w.includes('缺口'))).toBe(true)
    expect(stillShort.warnings.every((w) => !w.includes('家庭') && !EMOJI_RE.test(w))).toBe(true)
  })

  it('unifies reserve window with Overview, refuses non-liquid cash fallback, and blocks clear verdict on missing obligation FX', () => {
    const dir = makeTempDir('hf-v101-p109-')
    const dbPath = path.join(dir, 'real.db')
    const fixedNow = new Date('2026-06-15T10:00:00.000Z')
    const engine = trackEngine(new SqliteEngine(dbPath))
    initializeFreshDatabase(engine, {
      profile: 'real',
      baseCurrency: 'CNY',
      nowIso: fixedNow.toISOString()
    })
    const repos = createRepositories(engine, { nowProvider: () => fixedNow })
    const service = new DecisionWorkbenchService({ nowProvider: () => fixedNow })

    // Configure custom 60-day obligation reserve window in settings
    repos.portfolio.updateSettings({ obligationReserveWindowDays: 60 })

    // 1. Seed ONLY a NON-LIQUID cash account (isLiquidCash: false) with ¥100,000 + a credit card bill due in 45 days (¥15,000)
    const accNonLiquid = repos.portfolio.upsertAccount({
      name: '封闭理财账户',
      institution: '招商银行',
      accountType: 'broker',
      defaultCurrency: 'CNY',
      isLiquidCash: false,
      includeInInvestment: true,
      groupId: 'grp-default-invest'
    })
    const accCard = repos.portfolio.upsertAccount({
      name: '招行信用卡',
      institution: '招商银行',
      accountType: 'credit_card',
      defaultCurrency: 'CNY',
      isLiquidCash: false,
      includeInInvestment: false,
      groupId: 'grp-default-invest'
    })
    repos.portfolio.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: '2026-06-01',
      accountId: accNonLiquid.id,
      linkCashAccount: true,
      grossAmountMinor: toMinorUnits(100_000, 'CNY'),
      currency: 'CNY'
    })
    const cardCny = repos.obligations.upsertCard({
      accountId: accCard.id,
      cardName: '主卡',
      issuer: '招商银行',
      last4: '1234',
      creditLimitMinor: toMinorUnits(100_000, 'CNY'),
      currency: 'CNY',
      statementDay: 1,
      dueDayType: 'fixed_day',
      dueDayValue: 30,
      dueMonthOffset: 'next_month',
      defaultCashAccountId: accNonLiquid.id,
      repayMode: 'manual',
      remindDays: [3, 1],
      remindTimeHhmm: '09:00'
    })
    // Due 2026-07-30 = 45 days after 2026-06-15 -> outside 30d, INSIDE 60d window!
    repos.obligations.upsertStatement({
      cardId: cardCny.id,
      cycleKey: '2026-07',
      statementDate: '2026-06-10',
      dueDate: '2026-07-30',
      currency: 'CNY',
      linkedCashAccountIdSnapshot: accNonLiquid.id,
      priorBalanceCarriedMinor: 0,
      newChargesMinor: toMinorUnits(15_000, 'CNY')
    })

    const overviewCashMetrics = repos.obligations.getCashMetrics('2026-06-15', 60)
    expect(overviewCashMetrics.totalMandatoryReservedBaseMinor).toBe(toMinorUnits(15_000, 'CNY'))
    expect(overviewCashMetrics.personalRealInvestableBaseMinor).toBe(0)

    const nonLiquidRes = service.simulatePreTradeImpact(
      repos,
      {
        symbol: '510300',
        market: 'CN_ETF',
        action: 'buy',
        plannedAmountMinor: toMinorUnits(5_000, 'CNY'),
        unitPriceScaled: toScaledPrice(4)
      },
      'en'
    )

    // Must NOT fall back to the ¥100,000 non-liquid account!
    expect(nonLiquidRes.cashImpact.availableCashBeforeBaseMinor).toBe(0)
    expect(nonLiquidRes.cashImpact.reserve30dBaseMinor).toBe(
      overviewCashMetrics.totalMandatoryReservedBaseMinor
    )
    expect(nonLiquidRes.cashImpact.reserveWindowDays).toBe(60)
    expect(nonLiquidRes.cashImpact.realInvestableBeforeBaseMinor).toBe(0)
    expect(nonLiquidRes.cashImpact.breachesReserveRedline).toBe(true)
    expect(nonLiquidRes.overallVerdict).toBe('blocked_recommended')

    // 2. Now add a LIQUID account with ¥200,000 CNY AND a USD card bill with MISSING USD/CNY FX!
    const accLiquid = repos.portfolio.upsertAccount({
      name: '个人活期',
      institution: '工商银行',
      accountType: 'bank',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: 'grp-default-invest'
    })
    repos.portfolio.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: '2026-06-01',
      accountId: accLiquid.id,
      linkCashAccount: true,
      grossAmountMinor: toMinorUnits(200_000, 'CNY'),
      currency: 'CNY'
    })
    const cardUsd = repos.obligations.upsertCard({
      accountId: accCard.id,
      cardName: '全币种美元卡',
      issuer: '招商银行',
      last4: '5678',
      creditLimitMinor: toMinorUnits(20_000, 'USD'),
      currency: 'USD',
      statementDay: 5,
      dueDayType: 'fixed_day',
      dueDayValue: 25,
      dueMonthOffset: 'same_month',
      defaultCashAccountId: accLiquid.id,
      repayMode: 'manual',
      remindDays: [3, 1],
      remindTimeHhmm: '09:00'
    })
    repos.obligations.upsertStatement({
      cardId: cardUsd.id,
      cycleKey: '2026-06',
      statementDate: '2026-06-05',
      dueDate: '2026-06-25',
      currency: 'USD',
      linkedCashAccountIdSnapshot: accLiquid.id,
      priorBalanceCarriedMinor: 0,
      newChargesMinor: toMinorUnits(2_000, 'USD')
    })

    const missingFxMetrics = repos.obligations.getCashMetrics('2026-06-15', 60)
    expect(missingFxMetrics.obligationFxComplete).toBe(false)
    expect(missingFxMetrics.personalRealInvestableBaseMinor).toBeNull()

    const missingFxBuy = service.simulatePreTradeImpact(
      repos,
      {
        symbol: '510300',
        market: 'CN_ETF',
        action: 'buy',
        plannedAmountMinor: toMinorUnits(1_000, 'CNY'),
        unitPriceScaled: toScaledPrice(4)
      },
      'zh-CN'
    )

    expect(missingFxBuy.cashImpact.fxComplete).toBe(false)
    expect(missingFxBuy.cashImpact.breachesReserveRedline).toBe(true)
    expect(missingFxBuy.cashImpact.realInvestableBeforeBaseMinor).toBe(0)
    expect(missingFxBuy.cashImpact.realInvestableAfterBaseMinor).toBe(0)
    expect(missingFxBuy.overallVerdict).not.toBe('clear')
    expect(missingFxBuy.warnings.some((w) => w.includes('汇率') && w.includes('USD'))).toBe(true)
    expect(missingFxBuy.warnings.every((w) => !w.includes('家庭') && !EMOJI_RE.test(w))).toBe(true)

    const missingFxEn = service.simulatePreTradeImpact(
      repos,
      {
        symbol: '510300',
        market: 'CN_ETF',
        action: 'buy',
        plannedAmountMinor: toMinorUnits(1_000, 'CNY'),
        unitPriceScaled: toScaledPrice(4)
      },
      'en'
    )
    expect(missingFxEn.cashImpact.fxComplete).toBe(false)
    expect(missingFxEn.overallVerdict).not.toBe('clear')
    expect(missingFxEn.warnings.every((w) => !HAN_RE.test(w) && !EMOJI_RE.test(w))).toBe(true)

    // Also verify SELL under missing obligation FX never reports clear or green safe-reserve status
    const missingFxSell = service.simulatePreTradeImpact(
      repos,
      {
        symbol: '510300',
        market: 'CN_ETF',
        action: 'sell',
        plannedAmountMinor: toMinorUnits(1_000, 'CNY'),
        unitPriceScaled: toScaledPrice(4)
      },
      'en'
    )
    expect(missingFxSell.cashImpact.fxComplete).toBe(false)
    expect(missingFxSell.cashImpact.breachesReserveRedline).toBe(true)
    expect(missingFxSell.overallVerdict).not.toBe('clear')
  })
})

// ---------------------------------------------------------------------------
// P1-11: DCA Periodic Backtest TWR + Capital-Weighted Return + XIRR
// ---------------------------------------------------------------------------

describe('v1.0.1 P1-11 DCA Periodic Backtest TWR & XIRR Math', () => {
  it('produces 0.00% drawdown on zero-fee flat-price cash injection (100 -> 200 -> 200) and computes exact capitalWeightedReturnBps', () => {
    const dates = makeWeekdayDates(30, '2025-01-02')
    // Day 0: 100, Days 1..29: flat 200. Installments at t = 0, 10, 20.
    // Old buggy formula produced fake -25% drawdown on t=10 when totalInvested doubled from 1 to 2!
    const closes = dates.map((_, idx) => (idx === 0 ? 100 : 200))
    const bars = makeBars(dates, closes, { symbol: '510300', market: 'CN_ETF' })

    const res = runCostAwareBacktestPure({
      request: {
        strategyId: 'dca_periodic',
        symbol: '510300',
        market: 'CN_ETF',
        rebalanceIntervalDays: 10,
        commissionBps: 0,
        slippageBps: 0
      },
      seriesByKey: new Map([['CN_ETF:510300', bars]]),
      locale: 'en'
    })

    expect(res.status).toBe('ok')
    expect(res.tradeCount).toBe(3)
    expect(res.maxDrawdownBps).toBe(0)
    expect(res.totalReturnBps).toBe(10_000) // Exact TWR: 100 -> 200 = +100.00%
    expect(res.benchmarkReturnBps).toBe(10_000)
    expect(res.excessReturnBps).toBe(0)
    // Shares = 1/100 + 1/200 + 1/200 = 0.02, finalValue = 4.0, totalInvested = 3.0 -> +33.33%
    expect(res.capitalWeightedReturnBps).toBe(3333)
    expect(res.equityCurve[0].strategyNav).toBe(1)
    for (let i = 1; i < res.equityCurve.length; i += 1) {
      expect(res.equityCurve[i].strategyNav).toBe(2)
      expect(res.equityCurve[i].drawdownBps).toBe(0)
    }
  })

  it('computes exact annualized xirrBps on a smooth 10% CAGR DCA path and enforces cost drag monotonicity', () => {
    const dates = makeWeekdayDates(252, '2025-01-02')
    const startMs = Date.parse(`${dates[0]}T00:00:00Z`)
    const closes = dates.map((d) => {
      const elapsedYears = (Date.parse(`${d}T00:00:00Z`) - startMs) / (365 * 86_400_000)
      return 100 * Math.pow(1.1, elapsedYears)
    })
    const bars = makeBars(dates, closes, { symbol: 'SPY', market: 'US' })

    const zeroFee = runCostAwareBacktestPure({
      request: {
        strategyId: 'dca_periodic',
        symbol: 'SPY',
        market: 'US',
        rebalanceIntervalDays: 21,
        commissionBps: 0,
        slippageBps: 0
      },
      seriesByKey: new Map([['US:SPY', bars]]),
      locale: 'en'
    })

    const withFee = runCostAwareBacktestPure({
      request: {
        strategyId: 'dca_periodic',
        symbol: 'SPY',
        market: 'US',
        rebalanceIntervalDays: 21,
        commissionBps: 40,
        slippageBps: 40
      },
      seriesByKey: new Map([['US:SPY', bars]]),
      locale: 'en'
    })

    expect(zeroFee.status).toBe('ok')
    expect(zeroFee.maxDrawdownBps).toBe(0)
    expect(zeroFee.xirrBps).not.toBeNull()
    expect(Math.abs(zeroFee.xirrBps! - 1000)).toBeLessThanOrEqual(2)
    expect(zeroFee.capitalWeightedReturnBps!).toBeGreaterThan(400)
    expect(zeroFee.capitalWeightedReturnBps!).toBeLessThan(1000)

    expect(withFee.totalReturnBps!).toBeLessThan(zeroFee.totalReturnBps!)
    expect(withFee.capitalWeightedReturnBps!).toBeLessThan(zeroFee.capitalWeightedReturnBps!)
    expect(withFee.xirrBps!).toBeLessThan(zeroFee.xirrBps!)
  })
})

// ---------------------------------------------------------------------------
// P1-12: ETF Dual-Momentum Lookahead Elimination & Prefix Time-Consistency
// ---------------------------------------------------------------------------

describe('v1.0.1 P1-12 ETF Dual-Momentum Prefix Time-Consistency (Zero Lookahead)', () => {
  it('produces bit-for-bit identical historical equity curves up to cutoff T when future bars are appended (including holiday on T+1 and late-IPO ETF)', () => {
    const allDates = makeWeekdayDates(180, '2025-01-02')
    const lookbackDays = 20
    const rebalanceIntervalDays = 10

    // Series A (510300): strong momentum leader around index 40, has a holiday gap at index 41 (right after rebalance t=40!)
    // and another gap at index 81, then rallies/drops later
    const datesA: string[] = []
    const closesA: number[] = []
    for (let i = 0; i < allDates.length; i += 1) {
      if (i === 41 || i === 81) continue // holiday right after rebalance day!
      datesA.push(allDates[i])
      const price =
        i < 60
          ? 100 + i * 0.8 + Math.sin(i / 5) * 1.2
          : i < 120
            ? 148 - (i - 60) * 0.4 + Math.cos(i / 6) * 2
            : 124 + (i - 120) * 1.1
      closesA.push(price)
    }

    // Series B (SPY): trades every day, weaker momentum at t=40, stronger around t=90
    const closesB = allDates.map((_, i) =>
      i < 60 ? 100 + i * 0.25 : i < 120 ? 115 + (i - 60) * 0.7 : 157 - (i - 120) * 0.5
    )

    // Series C (GLD): late-IPO ETF starting only at index 100 (after cutoff T1 = index 81!)
    const datesC = allDates.slice(100)
    const closesC = datesC.map((_, i) => 200 + i * 0.9)

    const fullBarsA = makeBars(datesA, closesA, { symbol: '510300', market: 'CN_ETF' })
    const fullBarsB = makeBars(allDates, closesB, { symbol: 'SPY', market: 'US' })
    const fullBarsC = makeBars(datesC, closesC, { symbol: 'GLD', market: 'US' })

    const fullMap = new Map<string, OhlcvBarRecord[]>([
      ['CN_ETF:510300', fullBarsA],
      ['US:SPY', fullBarsB],
      ['US:GLD', fullBarsC]
    ])

    const fullRes = runCostAwareBacktestPure({
      request: {
        strategyId: 'etf_dual_momentum',
        lookbackDays,
        rebalanceIntervalDays,
        commissionBps: 5,
        slippageBps: 10
      },
      seriesByKey: fullMap,
      locale: 'en'
    })
    expect(fullRes.status).toBe('ok')
    expect(fullRes.equityCurve.length).toBeGreaterThan(100)

    // Check strict bit-for-bit prefix consistency at multiple cutoffs:
    // - cutoffIdx = 41: exact day where winning ETF A has a holiday gap right after rebalance t=40!
    // - cutoffIdx = 81: second holiday gap before late-IPO ETF C starts!
    // - cutoffIdx = 135: after ETF C has launched and entered rotation!
    for (const cutoffIdx of [41, 81, 135]) {
      const cutoffDate = allDates[cutoffIdx]
      const truncatedMap = new Map<string, OhlcvBarRecord[]>([
        ['CN_ETF:510300', fullBarsA.filter((b) => b.barDate <= cutoffDate)],
        ['US:SPY', fullBarsB.filter((b) => b.barDate <= cutoffDate)],
        ['US:GLD', fullBarsC.filter((b) => b.barDate <= cutoffDate)]
      ])

      const truncRes = runCostAwareBacktestPure({
        request: {
          strategyId: 'etf_dual_momentum',
          lookbackDays,
          rebalanceIntervalDays,
          commissionBps: 5,
          slippageBps: 10
        },
        seriesByKey: truncatedMap,
        locale: 'en'
      })

      expect(truncRes.status).toBe('ok')
      expect(truncRes.endDate).toBe(cutoffDate)

      const fullPrefix = fullRes.equityCurve.filter((pt) => pt.date <= cutoffDate)
      expect(truncRes.equityCurve).toEqual(fullPrefix)
    }
  })

  it('handles a selected symbol that stops trading after rebalance day t without NaN or altering day-t ranking', () => {
    const allDates = makeWeekdayDates(90, '2025-01-02')
    // Leader stops trading after day 40 (delisted on day 41..89)
    const leaderBars = makeBars(
      allDates.slice(0, 41),
      allDates.slice(0, 41).map((_, i) => 100 + i * 1.5),
      { symbol: '510300', market: 'CN_ETF' }
    )
    const steadyBars = makeBars(
      allDates,
      allDates.map((_, i) => 100 + i * 0.2),
      { symbol: 'SPY', market: 'US' }
    )

    const res = runCostAwareBacktestPure({
      request: {
        strategyId: 'etf_dual_momentum',
        lookbackDays: 20,
        rebalanceIntervalDays: 10,
        commissionBps: 5,
        slippageBps: 5
      },
      seriesByKey: new Map([
        ['CN_ETF:510300', leaderBars],
        ['US:SPY', steadyBars]
      ]),
      locale: 'en'
    })

    expect(res.status).toBe('ok')
    expect(Number.isFinite(res.totalReturnBps!)).toBe(true)
    for (const pt of res.equityCurve) {
      expect(Number.isFinite(pt.strategyNav)).toBe(true)
      expect(pt.strategyNav).toBeGreaterThan(0)
    }
  })
})

// ---------------------------------------------------------------------------
// P1-27: OCR Watchlist Parser Bug Fixes
// ---------------------------------------------------------------------------

describe('v1.0.1 P1-27 OCR Watchlist Parser Fixes', () => {
  it('never eats leading decimal digits as list bullets ("510300 3.85" -> 3_850_000, not 85_000_000)', () => {
    const raw = `
510300 3.85
1. 510500 5.42
2) 510880 2.95
3、518880 6.18
- 511010 101.25
• 513100 1.65
`
    const items = parseOcrWatchlistCandidates(raw)
    expect(items).toHaveLength(6)
    expect(items[0]).toMatchObject({
      symbol: '510300',
      market: 'CN_ETF',
      targetBuyPriceScaled: 3_850_000
    })
    expect(items[1]).toMatchObject({
      symbol: '510500',
      market: 'CN_ETF',
      targetBuyPriceScaled: 5_420_000
    })
    expect(items[2]).toMatchObject({
      symbol: '510880',
      market: 'CN_ETF',
      targetBuyPriceScaled: 2_950_000
    })
    expect(items[3]).toMatchObject({
      symbol: '518880',
      market: 'CN_ETF',
      targetBuyPriceScaled: 6_180_000
    })
    expect(items[4]).toMatchObject({
      symbol: '511010',
      market: 'CN_ETF',
      targetBuyPriceScaled: 101_250_000
    })
    expect(items[5]).toMatchObject({
      symbol: '513100',
      market: 'CN_ETF',
      targetBuyPriceScaled: 1_650_000
    })
  })

  it('extracts explicit exchange prefixes (US:MA, HK:0700, CN:600519, JP:7203, KR:005930) before stopword filtering', () => {
    const raw = `
US:MA @ 480.5
US:COST <= 920
HK:0700 腾讯控股 @ 380
CN:600519 贵州茅台 1500.5
JP:7203 Toyota Motor 2850
KR:005930 三星电子 72000
`
    const items = parseOcrWatchlistCandidates(raw)
    expect(items).toHaveLength(6)

    expect(items[0]).toMatchObject({
      symbol: 'MA',
      market: 'US',
      currency: 'USD',
      targetBuyPriceScaled: toScaledPrice('480.5'),
      confidence: 'high'
    })
    expect(items[1]).toMatchObject({
      symbol: 'COST',
      market: 'US',
      currency: 'USD',
      targetBuyPriceScaled: toScaledPrice('920'),
      confidence: 'high'
    })
    expect(items[2]).toMatchObject({
      symbol: '00700',
      market: 'HK',
      name: '腾讯控股',
      currency: 'HKD',
      targetBuyPriceScaled: toScaledPrice('380'),
      confidence: 'high'
    })
    expect(items[3]).toMatchObject({
      symbol: '600519',
      market: 'CN_A',
      name: '贵州茅台',
      currency: 'CNY',
      targetBuyPriceScaled: toScaledPrice('1500.5'),
      confidence: 'high'
    })
    expect(items[4]).toMatchObject({
      symbol: '7203.T',
      market: 'JP',
      name: 'Toyota Motor',
      currency: 'JPY',
      targetBuyPriceScaled: toScaledPrice('2850'),
      confidence: 'high'
    })
    expect(items[5]).toMatchObject({
      symbol: '005930.KS',
      market: 'KR',
      name: '三星电子',
      currency: 'KRW',
      targetBuyPriceScaled: toScaledPrice('72000'),
      confidence: 'high'
    })
  })

  it('refuses to blindly pick share quantity on multi-number unlabeled lines and sanitizes account/ID numbers from names', () => {
    const raw = `
AAPL 100 185.25
MSFT 200 410.00 82000.00
NVDA 50 target 118.50
GOOG 10 $172.40
META 账户8362517
TSLA 账号:99887766 余额1234567
苹果公司 AMZN 账户8362517
`
    const items = parseOcrWatchlistCandidates(raw)
    expect(items).toHaveLength(7)

    // Ambiguous multiple unlabeled numbers -> NEVER picks 100!
    expect(items[0].symbol).toBe('AAPL')
    expect(items[0].targetBuyPriceScaled).not.toBe(toScaledPrice('100'))
    expect(items[0].targetBuyPriceScaled).toBeNull()

    expect(items[1].symbol).toBe('MSFT')
    expect(items[1].targetBuyPriceScaled).toBeNull()

    // Explicit target cue still wins over prior share count
    expect(items[2]).toMatchObject({
      symbol: 'NVDA',
      targetBuyPriceScaled: toScaledPrice('118.50')
    })

    // Unique currency-prefixed price wins over bare share count
    expect(items[3]).toMatchObject({
      symbol: 'GOOG',
      targetBuyPriceScaled: toScaledPrice('172.40')
    })

    // Privacy / account-ID sanitization: NEVER leak 8362517 or account IDs into display name!
    expect(items[4].symbol).toBe('META')
    expect(items[4].name).toBe('META')
    expect(items[4].name).not.toContain('8362517')
    expect(items[4].targetBuyPriceScaled).toBeNull()

    expect(items[5].symbol).toBe('TSLA')
    expect(items[5].name).toBe('TSLA')
    expect(items[5].name).not.toContain('99887766')
    expect(items[5].name).not.toContain('1234567')
    expect(items[5].targetBuyPriceScaled).toBeNull()

    // Preserves legitimate CJK name while stripping trailing account ID
    expect(items[6].symbol).toBe('AMZN')
    expect(items[6].name).toBe('苹果公司')
    expect(items[6].name).not.toContain('8362517')

    // Exact canary case from specification: "AAPL 账户8362517"
    const aaplAccount = parseOcrWatchlistCandidates('AAPL 账户8362517')
    expect(aaplAccount).toHaveLength(1)
    expect(aaplAccount[0].symbol).toBe('AAPL')
    expect(aaplAccount[0].name).toBe('AAPL')
    expect(aaplAccount[0].name).not.toContain('8362517')
    expect(aaplAccount[0].targetBuyPriceScaled).toBeNull()
  })
})
