import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { computeAnnualAttributionPure } from '../src/shared/engine/annualAttribution'
import { computePortfolioSummary } from '../src/shared/engine/accounting'
import {
  FX_SCALE,
  PRICE_SCALE,
  QTY_SCALE,
  toFxMicros,
  toMinorUnits,
  toScaledPrice,
  toScaledQty
} from '../src/shared/engine/money'
import {
  ALL_GROUP_SCOPE_KEY,
  type PortfolioSnapshotRecord
} from '../src/shared/types/domain'
import {
  ensureStorageDirectories,
  ProfileManager,
  resolveStoragePaths
} from '../src/main/db/profiles'
import { createRepositories } from '../src/main/db/repositories'

const tempDirs: string[] = []
const managersToClose: ProfileManager[] = []

function makeTempDir(prefix = 'hf-v171-golden-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (managersToClose.length > 0) {
    try {
      managersToClose.pop()!.close()
    } catch {
      // ignore cleanup errors
    }
  }
  while (tempDirs.length > 0) {
    try {
      fs.rmSync(tempDirs.pop()!, { recursive: true, force: true, maxRetries: 5, retryDelay: 30 })
    } catch {
      // ignore cleanup errors
    }
  }
})

function createSqliteHarness(anchorDateIso: string) {
  let currentDateIso = anchorDateIso
  const tmpDir = makeTempDir()
  const storagePaths = resolveStoragePaths(tmpDir)
  ensureStorageDirectories(storagePaths)

  const profileManager = new ProfileManager(storagePaths)
  managersToClose.push(profileManager)

  const openRes = profileManager.openProfile('real', { demoAnchorDate: anchorDateIso })
  const engine = openRes.engine!
  const repos = createRepositories(engine, {
    nowProvider: () => new Date(`${currentDateIso}T10:00:00.000Z`)
  })

  const setDate = (isoDate: string) => {
    currentDateIso = isoDate
  }

  return { engine, repos, setDate }
}

function makeSnapshotRecord(
  date: string,
  netWorthMinor: number,
  bodExternalCashflowMinor = 0,
  valuationAuditJson: string | null = null
): PortfolioSnapshotRecord {
  return {
    id: `snap_${date}`,
    scope: 'investment',
    groupScopeKey: ALL_GROUP_SCOPE_KEY,
    snapshotDate: date,
    baseCurrency: 'CNY',
    version: 1,
    valuationAsOf: `${date}T16:00:00.000Z`,
    totalAssetsMinor: netWorthMinor,
    totalLiabilitiesMinor: 0,
    netWorthMinor,
    bodExternalCashflowMinor,
    navUnitMicros: null,
    recalcDirty: false,
    valuationAuditJson
  }
}

describe('v1.7.1 Public Pure-Synthetic Golden Financial Verification Suite (10 Scenarios)', () => {
  it('1. Single-currency zero-flow: exact appreciation, zero residual, honest reconciliation, zero timing gap', () => {
    const report = computeAnnualAttributionPure({
      year: 2026,
      baseCurrency: 'CNY',
      snapshots: [
        { date: '2025-12-31', netWorthMinor: toMinorUnits(100_000, 'CNY'), bodExternalCashflowMinor: 0 },
        { date: '2026-06-30', netWorthMinor: toMinorUnits(106_000, 'CNY'), bodExternalCashflowMinor: 0 },
        { date: '2026-12-31', netWorthMinor: toMinorUnits(112_000, 'CNY'), bodExternalCashflowMinor: 0 }
      ],
      startHoldings: [
        { symbol: '510300', market: 'CN_ETF', currency: 'CNY', quantity: 20_000, localPrice: 4.0 },
        { symbol: 'CNY', currency: 'CNY', isCash: true, marketValueLocalMinor: toMinorUnits(20_000, 'CNY') }
      ],
      endHoldings: [
        { symbol: '510300', market: 'CN_ETF', currency: 'CNY', quantity: 20_000, localPrice: 4.6 },
        { symbol: 'CNY', currency: 'CNY', isCash: true, marketValueLocalMinor: toMinorUnits(20_000, 'CNY') }
      ]
    })

    expect(report.startNetWorthMinor).toBe(10_000_000)
    expect(report.endNetWorthMinor).toBe(11_200_000)
    expect(report.netExternalFlowMinor).toBe(0)
    expect(report.totalGainMinor).toBe(1_200_000)
    expect(report.marketPriceContributionMinor).toBe(1_200_000)
    expect(report.fxCurrencyContributionMinor).toBe(0)
    expect(report.dividendInterestMinor).toBe(0)
    expect(report.feesAndWithholdingTaxMinor).toBe(0)
    expect(report.reconciliationResidualMinor).toBe(0)
    expect(report.arithmeticBalanced).toBe(true)
    expect(report.economicallyExplained).toBe(true)
    expect(report.valuationIncomplete).toBe(false)
    expect(report.reconcilesExactly).toBe(true)
    expect(report.incompleteReasons).toEqual([])
    expect(report.missingFxCurrencies).toEqual([])
    expect(report.missingPriceSymbols).toEqual([])
    expect(report.twrBps).toBe(1200)
    expect(report.xirrBps).toBe(1200)
    expect(report.periodMwrBps).toBe(1200)
    expect(report.timingCashflowGapBps).toBe(0)
  })

  it('2. Cross-year deposit/withdraw: unified audited external cashflows shared by netExternalFlow, TWR & XIRR', () => {
    // 2025-12-31 baseline: ¥100,000 (10,000 sh @ ¥10)
    // 2026-04-01: deposit ¥50,000 (cash), price still ¥10 -> NW ¥150,000
    // 2026-07-01: buy 5,000 sh @ ¥10 (internal) + price rises to ¥12 -> NW ¥180,000 (+20%)
    // 2026-10-01: withdraw ¥30,000 (sell 2,500 sh @ ¥12 + withdraw cash) -> NW ¥150,000
    // 2026-12-31: 12,500 sh @ ¥12 -> NW ¥150,000
    // Net external flow = +¥50,000 - ¥30,000 = +¥20,000
    // Total gain = 150k - 100k - 20k = +¥30,000 (all from market price: 15,000 * +¥2 = +¥30,000)
    const report = computeAnnualAttributionPure({
      year: 2026,
      baseCurrency: 'CNY',
      snapshots: [
        { date: '2025-12-31', netWorthMinor: 10_000_000, bodExternalCashflowMinor: 0 },
        { date: '2026-04-01', netWorthMinor: 15_000_000, bodExternalCashflowMinor: 5_000_000 },
        { date: '2026-07-01', netWorthMinor: 18_000_000, bodExternalCashflowMinor: 0 },
        { date: '2026-10-01', netWorthMinor: 15_000_000, bodExternalCashflowMinor: -3_000_000 },
        { date: '2026-12-31', netWorthMinor: 15_000_000, bodExternalCashflowMinor: 0 }
      ],
      startHoldings: [
        { symbol: '510300', market: 'CN_ETF', currency: 'CNY', quantity: 10_000, localPrice: 10 }
      ],
      endHoldings: [
        { symbol: '510300', market: 'CN_ETF', currency: 'CNY', quantity: 12_500, localPrice: 12 }
      ],
      transactions: [
        // Prior-year 2025 deposit MUST NOT enter 2026 netExternalFlowMinor
        { id: 'dep_2025', date: '2025-06-01', type: 'DEPOSIT', currency: 'CNY', amountLocalMinor: 10_000_000 },
        { id: 'dep_2026', date: '2026-04-01', type: 'DEPOSIT', currency: 'CNY', amountLocalMinor: 5_000_000 },
        { id: 'buy_2026', date: '2026-07-01', type: 'BUY', market: 'CN_ETF', symbol: '510300', currency: 'CNY', quantity: 5_000, unitPriceLocal: 10 },
        { id: 'sell_2026', date: '2026-10-01', type: 'SELL', market: 'CN_ETF', symbol: '510300', currency: 'CNY', quantity: 2_500, unitPriceLocal: 12 },
        { id: 'wd_2026', date: '2026-10-01', type: 'WITHDRAW', currency: 'CNY', amountLocalMinor: 3_000_000 }
      ]
    })

    expect(report.netExternalFlowMinor).toBe(2_000_000)
    expect(report.totalGainMinor).toBe(3_000_000)
    expect(report.marketPriceContributionMinor).toBe(3_000_000)
    expect(report.reconciliationResidualMinor).toBe(0)
    expect(report.arithmeticBalanced).toBe(true)
    expect(report.economicallyExplained).toBe(true)
    expect(report.reconcilesExactly).toBe(true)
    expect(report.twrBps).toBe(2000)
    expect(report.xirrBps).not.toBeNull()
    expect(report.periodMwrBps).not.toBeNull()
    expect(report.timingCashflowGapBps).not.toBeNull()
  })

  it('3. Credit-card partial repayment (¥1000 + ¥100 - ¥50): gain=0 / TWR=0 / XIRR=0 in SQLite investment & net_worth scopes, and unexplained residual NEVER reconcilesExactly', () => {
    const { repos, setDate } = createSqliteHarness('2026-01-01')
    const { portfolio, obligations } = repos
    const invGroup = portfolio.listGroups().find((g) => g.scope === 'investment')!

    const invCashAcc = portfolio.upsertAccount({
      name: 'Investment Checking',
      institution: 'Synthetic Bank',
      accountType: 'bank',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: invGroup.id
    })
    const cardAcc = portfolio.upsertAccount({
      name: 'Credit Card Account',
      institution: 'Synthetic Bank',
      accountType: 'credit_card',
      defaultCurrency: 'CNY',
      isLiquidCash: false,
      includeInInvestment: false,
      groupId: invGroup.id
    })

    const card = obligations.upsertCard({
      accountId: cardAcc.id,
      cardName: 'Synthetic Platinum',
      issuer: 'Synthetic Bank',
      last4: '1710',
      creditLimitMinor: toMinorUnits(20_000, 'CNY'),
      currency: 'CNY',
      statementDay: 1,
      dueDayType: 'fixed_day',
      dueDayValue: 25,
      dueMonthOffset: 'same_month',
      defaultCashAccountId: invCashAcc.id,
      repayMode: 'manual',
      remindDays: [3, 1, 0],
      remindTimeHhmm: '09:00'
    })

    // Day 1 (2026-01-01): ¥1,000 opening cash + ¥50 card statement billed on 2026-01-01
    portfolio.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: '2026-01-01',
      accountId: invCashAcc.id,
      linkCashAccount: true,
      grossAmountMinor: toMinorUnits(1_000, 'CNY'),
      currency: 'CNY'
    })
    const stmt = obligations.upsertStatement({
      cardId: card.id,
      cycleKey: '2026-01',
      statementDate: '2026-01-01',
      dueDate: '2026-01-25',
      currency: 'CNY',
      linkedCashAccountIdSnapshot: invCashAcc.id,
      priorBalanceCarriedMinor: 0,
      newChargesMinor: toMinorUnits(50, 'CNY')
    })
    portfolio.recordDailySnapshot('2026-01-01')

    // Day 15 (2026-01-15): Deposit +¥100 into investment cash account
    setDate('2026-01-15')
    portfolio.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: '2026-01-15',
      accountId: invCashAcc.id,
      linkCashAccount: true,
      grossAmountMinor: toMinorUnits(100, 'CNY'),
      currency: 'CNY'
    })
    portfolio.recordDailySnapshot('2026-01-15')

    // Day 20 (2026-01-20): Credit card repayment -¥50 paid from investment cash account
    setDate('2026-01-20')
    obligations.recordRepayment({
      targetKind: 'card_statement',
      cardId: card.id,
      statementId: stmt.id,
      cashAccountId: invCashAcc.id,
      billCurrency: 'CNY',
      billOffsetMinor: toMinorUnits(50, 'CNY'),
      cashCurrency: 'CNY',
      cashDeductedMinor: toMinorUnits(50, 'CNY'),
      fxRateMicros: toFxMicros(1),
      paidDate: '2026-01-20',
      idempotencyKey: 'golden-repay-50'
    })
    portfolio.recordDailySnapshot('2026-01-20')

    // Day 31 (2026-01-31): Final closing snapshot (30-day span)
    setDate('2026-01-31')
    portfolio.recordDailySnapshot('2026-01-31')

    // A) Investment scope: REPAYMENT is an external outflow (-¥50) -> net flow = +¥100 - ¥50 = +¥50
    const invReport = portfolio.getAnnualAttribution({
      period: 2026,
      scope: 'investment',
      groupScopeKey: ALL_GROUP_SCOPE_KEY,
      asOfDate: '2026-01-31'
    })
    expect(invReport.startNetWorthMinor).toBe(100_000)
    expect(invReport.endNetWorthMinor).toBe(105_000)
    expect(invReport.netExternalFlowMinor).toBe(5_000)
    expect(invReport.totalGainMinor).toBe(0)
    expect(invReport.reconciliationResidualMinor).toBe(0)
    expect(invReport.twrBps).toBe(0)
    expect(invReport.xirrBps).toBe(0)
    expect(invReport.periodMwrBps).toBe(0)
    expect(invReport.timingCashflowGapBps).toBe(0)
    expect(invReport.arithmeticBalanced).toBe(true)
    expect(invReport.economicallyExplained).toBe(true)
    expect(invReport.valuationIncomplete).toBe(false)
    expect(invReport.reconcilesExactly).toBe(true)

    // B) Full net_worth scope: REPAYMENT reduces cash & card debt equally -> internal transfer (0 external flow!)
    // Start NW = ¥1,000 cash - ¥50 debt = ¥950; Deposit = +¥100; End NW = ¥1,050 cash - ¥0 debt = ¥1,050; Gain = 0!
    const nwReport = portfolio.getAnnualAttribution({
      period: 2026,
      scope: 'net_worth',
      groupScopeKey: ALL_GROUP_SCOPE_KEY,
      asOfDate: '2026-01-31'
    })
    expect(nwReport.startNetWorthMinor).toBe(95_000)
    expect(nwReport.endNetWorthMinor).toBe(105_000)
    expect(nwReport.netExternalFlowMinor).toBe(10_000)
    expect(nwReport.totalGainMinor).toBe(0)
    expect(nwReport.reconciliationResidualMinor).toBe(0)
    expect(nwReport.twrBps).toBe(0)
    expect(nwReport.xirrBps).toBe(0)
    expect(nwReport.timingCashflowGapBps).toBe(0)
    expect(nwReport.reconcilesExactly).toBe(true)

    // C) Negative guard: stuffing an unexplained -¥50 repayment into residual NEVER yields reconcilesExactly: true!
    const stuffedResidual = computeAnnualAttributionPure({
      year: 2026,
      baseCurrency: 'CNY',
      snapshots: [
        { date: '2026-01-01', netWorthMinor: 100_000, bodExternalCashflowMinor: 0 },
        { date: '2026-01-15', netWorthMinor: 110_000, bodExternalCashflowMinor: 10_000 },
        { date: '2026-01-20', netWorthMinor: 105_000, bodExternalCashflowMinor: 0 },
        { date: '2026-01-31', netWorthMinor: 105_000, bodExternalCashflowMinor: 0 }
      ],
      startHoldings: [{ symbol: 'CNY', currency: 'CNY', isCash: true, marketValueLocalMinor: 100_000 }],
      endHoldings: [{ symbol: 'CNY', currency: 'CNY', isCash: true, marketValueLocalMinor: 105_000 }],
      transactions: [
        // Missing the -¥50 repayment so totalGainMinor becomes -5_000 and residual becomes -5_000
        { id: 'only_dep', date: '2026-01-15', type: 'DEPOSIT', currency: 'CNY', amountLocalMinor: 10_000 }
      ]
    })
    expect(stuffedResidual.reconciliationResidualMinor).toBe(-5_000)
    expect(stuffedResidual.arithmeticBalanced).toBe(true)
    expect(stuffedResidual.economicallyExplained).toBe(false)
    expect(stuffedResidual.reconcilesExactly).toBe(false)
  })

  it('4. Inter-account transfer: same-scope internal transfer has 0 external flow; cross-boundary transfer classifies cleanly by scope', () => {
    const { repos, setDate } = createSqliteHarness('2026-01-01')
    const { portfolio } = repos
    const invGroup = portfolio.listGroups().find((g) => g.scope === 'investment')!

    const invAccA = portfolio.upsertAccount({
      name: 'Broker A',
      institution: 'Synthetic A',
      accountType: 'broker',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: invGroup.id
    })
    const invAccB = portfolio.upsertAccount({
      name: 'Broker B',
      institution: 'Synthetic B',
      accountType: 'broker',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: invGroup.id
    })
    const personalBank = portfolio.upsertAccount({
      name: 'Personal Living Bank',
      institution: 'Synthetic Living',
      accountType: 'bank',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: false,
      groupId: invGroup.id
    })

    // 2026-01-01: Deposit ¥10,000 in Broker A
    portfolio.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: '2026-01-01',
      accountId: invAccA.id,
      linkCashAccount: true,
      grossAmountMinor: toMinorUnits(10_000, 'CNY'),
      currency: 'CNY'
    })
    portfolio.recordDailySnapshot('2026-01-01')

    // 2026-01-10: Same-scope internal cash transfer ¥4,000 from Broker A -> Broker B (CF = 0 in BOTH scopes!)
    setDate('2026-01-10')
    portfolio.recordTrade({
      eventType: 'TRANSFER_INTERNAL',
      eventDate: '2026-01-10',
      accountId: invAccA.id,
      targetAccountId: invAccB.id,
      linkCashAccount: true,
      grossAmountMinor: toMinorUnits(4_000, 'CNY'),
      currency: 'CNY'
    })
    portfolio.recordDailySnapshot('2026-01-10')

    // 2026-01-20: Cross-boundary transfer ¥2,000 from Broker B (investment) -> Personal Living Bank (non-investment)
    // Investment scope = -¥2,000 outflow; Net worth scope = ¥0 internal transfer!
    setDate('2026-01-20')
    portfolio.recordTrade({
      eventType: 'TRANSFER_INTERNAL',
      eventDate: '2026-01-20',
      accountId: invAccB.id,
      targetAccountId: personalBank.id,
      linkCashAccount: true,
      grossAmountMinor: toMinorUnits(2_000, 'CNY'),
      currency: 'CNY'
    })
    portfolio.recordDailySnapshot('2026-01-20')

    setDate('2026-01-31')
    portfolio.recordDailySnapshot('2026-01-31')

    const invAttr = portfolio.getAnnualAttribution({
      period: 2026,
      scope: 'investment',
      asOfDate: '2026-01-31'
    })
    expect(invAttr.startNetWorthMinor).toBe(1_000_000)
    expect(invAttr.endNetWorthMinor).toBe(800_000)
    expect(invAttr.netExternalFlowMinor).toBe(-200_000)
    expect(invAttr.totalGainMinor).toBe(0)
    expect(invAttr.twrBps).toBe(0)
    expect(invAttr.xirrBps).toBe(0)
    expect(invAttr.reconcilesExactly).toBe(true)

    const nwAttr = portfolio.getAnnualAttribution({
      period: 2026,
      scope: 'net_worth',
      asOfDate: '2026-01-31'
    })
    expect(nwAttr.startNetWorthMinor).toBe(1_000_000)
    expect(nwAttr.endNetWorthMinor).toBe(1_000_000)
    expect(nwAttr.netExternalFlowMinor).toBe(0)
    expect(nwAttr.totalGainMinor).toBe(0)
    expect(nwAttr.twrBps).toBe(0)
    expect(nwAttr.xirrBps).toBe(0)
    expect(nwAttr.reconcilesExactly).toBe(true)
  })

  it('5. Multi-currency FX drift: exact USD/HKD/JPY price vs FX decomposition with zero residual', () => {
    const report = computeAnnualAttributionPure({
      year: 2026,
      baseCurrency: 'CNY',
      snapshots: [
        { date: '2025-12-31', netWorthMinor: 10_660_000, bodExternalCashflowMinor: 0 },
        { date: '2026-12-31', netWorthMinor: 12_466_000, bodExternalCashflowMinor: 0 }
      ],
      startHoldings: [
        { symbol: 'AAPL', market: 'US', currency: 'USD', quantity: 100, localPrice: 100, fxRate: 7.0 }, // ¥70,000
        { symbol: '00700', market: 'HK', currency: 'HKD', quantity: 100, localPrice: 300, fxRate: 0.9 }, // ¥27,000
        { symbol: '7203', market: 'JP', currency: 'JPY', quantity: 100, localPrice: 2000, fxRate: 0.048 } // ¥9,600
      ],
      endHoldings: [
        { symbol: 'AAPL', market: 'US', currency: 'USD', quantity: 100, localPrice: 120, fxRate: 7.2 }, // ¥86,400
        { symbol: '00700', market: 'HK', currency: 'HKD', quantity: 100, localPrice: 280, fxRate: 0.92 }, // ¥25,760
        { symbol: '7203', market: 'JP', currency: 'JPY', quantity: 100, localPrice: 2500, fxRate: 0.05 } // ¥12,500
      ]
    })

    // Price: +$2k*7.1 (+14,200) - HK$2k*0.91 (-1,820) + ¥50k JPY*0.049 (+2,450) = +¥14,830
    // FX: $11k*0.2 (+2,200) + HK$29k*0.02 (+580) + ¥225k JPY*0.002 (+450) = +¥3,230
    // Total gain: +¥18,060 -> Residual = 0 exact!
    expect(report.totalGainMinor).toBe(1_806_000)
    expect(report.marketPriceContributionMinor).toBe(1_483_000)
    expect(report.fxCurrencyContributionMinor).toBe(323_000)
    expect(report.reconciliationResidualMinor).toBe(0)
    expect(report.reconcilesExactly).toBe(true)
    expect(report.valuationIncomplete).toBe(false)
    expect(report.fxBreakdown).toHaveLength(3)
    expect(report.fxBreakdown.reduce((sum, item) => sum + item.fxGainMinor, 0)).toBe(323_000)
  })

  it('6. Missing FX & missing price break invariant: NEVER falls back to 1:1 or live FX; sets TWR/XIRR null & valuationIncomplete=true', () => {
    // 6A. Pure engine: missing historical FX for USD holding -> NO 1:1 fallback!
    const missingFxPure = computeAnnualAttributionPure({
      year: 2026,
      baseCurrency: 'CNY',
      snapshots: [
        { date: '2025-12-31', netWorthMinor: 7_000_000 },
        { date: '2026-12-31', netWorthMinor: 7_500_000 }
      ],
      startHoldings: [
        { symbol: 'AAPL', market: 'US', currency: 'USD', quantity: 100, localPrice: 100 }
      ],
      endHoldings: [
        { symbol: 'AAPL', market: 'US', currency: 'USD', quantity: 100, localPrice: 105, fxRate: 7.2 }
      ]
    })
    expect(missingFxPure.valuationIncomplete).toBe(true)
    expect(missingFxPure.missingFxCurrencies).toContain('USD')
    expect(missingFxPure.incompleteReasons).toContain('missing_fx:USD')
    expect(missingFxPure.twrBps).toBeNull()
    expect(missingFxPure.xirrBps).toBeNull()
    expect(missingFxPure.periodMwrBps).toBeNull()
    expect(missingFxPure.timingCashflowGapBps).toBeNull()
    expect(missingFxPure.economicallyExplained).toBe(false)
    expect(missingFxPure.reconcilesExactly).toBe(false)

    // 6B. Pure engine: intermediate snapshot with missingPrice & missingAssets propagates cleanly
    const missingPriceSnap = computeAnnualAttributionPure({
      year: 2026,
      baseCurrency: 'CNY',
      snapshots: [
        { date: '2025-12-31', netWorthMinor: 5_000_000 },
        {
          date: '2026-06-15',
          netWorthMinor: 4_200_000,
          missingPrice: true,
          missingAssets: ['00700']
        },
        { date: '2026-12-31', netWorthMinor: 5_500_000 }
      ]
    })
    expect(missingPriceSnap.valuationIncomplete).toBe(true)
    expect(missingPriceSnap.missingPriceSymbols).toContain('00700')
    expect(missingPriceSnap.incompleteReasons).toContain('missing_price:00700')
    expect(missingPriceSnap.twrBps).toBeNull()
    expect(missingPriceSnap.xirrBps).toBeNull()
    expect(missingPriceSnap.timingCashflowGapBps).toBeNull()
    expect(missingPriceSnap.reconcilesExactly).toBe(false)

    // 6C. SQLite DB: USD cash exists on 2026-01-01 WITHOUT historical FX, while live FX (7.30) is only set on 2026-01-31!
    // Must NEVER silently fall back to 1:1 or 2026-01-31 live FX for 2026-01-01!
    const { repos, setDate } = createSqliteHarness('2026-01-01')
    const { portfolio } = repos
    const invGroup = portfolio.listGroups().find((g) => g.scope === 'investment')!
    const usdBroker = portfolio.upsertAccount({
      name: 'USD Broker',
      institution: 'Synthetic US',
      accountType: 'broker',
      defaultCurrency: 'USD',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: invGroup.id
    })

    // Seed USD deposit on 2026-01-01 with NO fx_history on 2026-01-01
    portfolio.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: '2026-01-01',
      accountId: usdBroker.id,
      linkCashAccount: true,
      grossAmountMinor: toMinorUnits(1_000, 'USD'),
      currency: 'USD',
      txFxRateMicros: Math.round(7.1 * FX_SCALE)
    })
    // Record 2026-01-01 snapshot while USD/CNY FX is completely missing in fx_rates/fx_history
    portfolio.recordDailySnapshot('2026-01-01')

    // Later on 2026-01-31, live FX 7.30 arrives
    setDate('2026-01-31')
    portfolio.setManualFxOverride('USD/CNY', Math.round(7.3 * FX_SCALE))
    portfolio.recordDailySnapshot('2026-01-31')

    const dbReport = portfolio.getAnnualAttribution({
      period: 2026,
      scope: 'investment',
      asOfDate: '2026-01-31'
    })
    expect(dbReport.valuationIncomplete).toBe(true)
    expect(dbReport.missingFxCurrencies).toContain('USD')
    expect(dbReport.incompleteReasons?.some((r) => r.includes('missing_fx'))).toBe(true)
    expect(dbReport.twrBps).toBeNull()
    expect(dbReport.xirrBps).toBeNull()
    expect(dbReport.periodMwrBps).toBeNull()
    expect(dbReport.timingCashflowGapBps).toBeNull()
    expect(dbReport.reconcilesExactly).toBe(false)
  })

  it('7. Dividend / interest / tax / fee reconciliation: exact waterfall conservation with zero residual', () => {
    // Start (2025-12-31): 100 sh AAPL @ $100 (FX=7.0 -> ¥70,000) + ¥10,000 CNY cash = ¥80,000
    // In 2026:
    //   - US Dividend: $300 @ FX=7.0 (+¥2,100), inline WHT $30 (-¥210), fee $5 (-¥35) -> net +$265 USD cash
    //   - Tax refund adjustment: -$10 WHT @ FX=7.0 (+¥70 tax refund -> +$10 USD cash => total $275 USD cash)
    //   - CNY Cash Interest: +¥400
    //   - Standalone CNY Fee: -¥50 -> net CNY cash = ¥10,350
    // End (2026-12-31): 100 sh AAPL @ $100 (FX=7.0 -> ¥70,000) + $275 USD cash (FX=7.0 -> ¥1,925) + ¥10,350 CNY cash = ¥82,275
    // Total gain = +¥2,275 = dividends/interest (+¥2,500) + fees/taxes (-¥225) + price (0) + fx (0) + residual (0)!
    const report = computeAnnualAttributionPure({
      year: 2026,
      baseCurrency: 'CNY',
      snapshots: [
        { date: '2025-12-31', netWorthMinor: 8_000_000, bodExternalCashflowMinor: 0 },
        { date: '2026-12-31', netWorthMinor: 8_227_500, bodExternalCashflowMinor: 0 }
      ],
      startHoldings: [
        { symbol: 'AAPL', market: 'US', currency: 'USD', quantity: 100, localPrice: 100, fxRate: 7.0 },
        { symbol: 'CNY', currency: 'CNY', isCash: true, marketValueLocalMinor: 1_000_000, fxRate: 1.0 }
      ],
      endHoldings: [
        { symbol: 'AAPL', market: 'US', currency: 'USD', quantity: 100, localPrice: 100, fxRate: 7.0 },
        { symbol: 'USD', currency: 'USD', isCash: true, marketValueLocalMinor: 27_500, fxRate: 7.0 },
        { symbol: 'CNY', currency: 'CNY', isCash: true, marketValueLocalMinor: 1_035_000, fxRate: 1.0 }
      ],
      transactions: [
        {
          id: 'div_us',
          date: '2026-03-15',
          type: 'DIVIDEND',
          market: 'US',
          symbol: 'AAPL',
          currency: 'USD',
          amountLocalMinor: 30_000,
          taxLocalMinor: 3_000,
          feeLocalMinor: 500,
          fxRate: 7.0
        },
        {
          id: 'tax_refund',
          date: '2026-04-10',
          type: 'DIVIDEND_TAX_ADJUSTMENT',
          market: 'US',
          symbol: 'AAPL',
          currency: 'USD',
          amountLocalMinor: 0,
          taxLocalMinor: -1_000,
          fxRate: 7.0
        },
        {
          id: 'cny_int',
          date: '2026-06-30',
          type: 'INTEREST',
          market: 'CN_A',
          currency: 'CNY',
          amountLocalMinor: 40_000
        },
        {
          id: 'cny_fee',
          date: '2026-09-01',
          type: 'FEE',
          market: 'CN_A',
          currency: 'CNY',
          amountLocalMinor: 5_000
        }
      ]
    })

    expect(report.totalGainMinor).toBe(227_500)
    expect(report.marketPriceContributionMinor).toBe(0)
    expect(report.fxCurrencyContributionMinor).toBe(0)
    expect(report.dividendInterestMinor).toBe(250_000) // ¥2,100 + ¥400
    expect(report.feesAndWithholdingTaxMinor).toBe(-22_500) // -(¥210 - ¥70 + ¥35 + ¥50)
    expect(report.reconciliationResidualMinor).toBe(0)
    expect(report.reconcilesExactly).toBe(true)
    expect(report.estimatedUsWithholdingTaxMinor).toBe(0)
  })

  it('8. Split, reversal & same-date snapshot version deduplication preserve exact FIFO & net external flow', () => {
    // 8A. SQLite: BUY + 2:1 SPLIT + erroneous DEPOSIT followed by REVERSAL + partial SELL
    const { repos, setDate } = createSqliteHarness('2026-01-01')
    const { portfolio } = repos
    const invGroup = portfolio.listGroups().find((g) => g.scope === 'investment')!
    const acc = portfolio.upsertAccount({
      name: 'CN Broker',
      institution: 'Synthetic CN',
      accountType: 'broker',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: invGroup.id
    })
    const stock = portfolio.upsertAsset({
      symbol: '600519',
      market: 'CN_A',
      assetClass: 'equity_cn',
      name: 'Synthetic Equity',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'manual',
      trackingMode: 'ledger',
      includeInInvestment: true,
      accountId: acc.id,
      groupId: invGroup.id
    })

    // Deposit ¥20,000, buy 100 sh @ ¥100 (= ¥10,000)
    portfolio.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: '2026-01-01',
      accountId: acc.id,
      linkCashAccount: true,
      grossAmountMinor: toMinorUnits(20_000, 'CNY'),
      currency: 'CNY'
    })
    portfolio.recordTrade({
      eventType: 'BUY',
      eventDate: '2026-01-01',
      accountId: acc.id,
      assetId: stock.id,
      linkCashAccount: true,
      quantityScaled: toScaledQty(100),
      unitPriceScaled: toScaledPrice(100),
      grossAmountMinor: toMinorUnits(10_000, 'CNY'),
      currency: 'CNY'
    })
    portfolio.setManualQuoteOverride(stock.id, toScaledPrice(100))
    portfolio.recordDailySnapshot('2026-01-01')

    // 2026-01-10: Erroneous deposit ¥5,000 immediately reversed on same day -> net external flow MUST be 0!
    setDate('2026-01-10')
    const badDep = portfolio.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: '2026-01-10',
      accountId: acc.id,
      linkCashAccount: true,
      grossAmountMinor: toMinorUnits(5_000, 'CNY'),
      currency: 'CNY'
    })
    portfolio.reverseEvent(badDep.event.id, 'Duplicate entry reversed')

    // 2026-01-15: 2:1 split -> 200 shares with ¥50 split-adjusted cost basis
    setDate('2026-01-15')
    portfolio.recordTrade({
      eventType: 'SPLIT',
      eventDate: '2026-01-15',
      accountId: acc.id,
      assetId: stock.id,
      linkCashAccount: false,
      grossAmountMinor: 0,
      currency: 'CNY',
      splitRatioNumerator: 2,
      splitRatioDenominator: 1
    })

    // 2026-01-31: Sell 100 post-split shares @ ¥60 (= ¥6,000 proceeds - ¥5,000 cost = +¥1,000 realized gain)
    // Remaining 100 shares @ ¥60 (= ¥6,000) + cash (¥10,000 + ¥6,000 = ¥16,000) = ¥22,000 NW (+¥2,000 total gain)
    setDate('2026-01-31')
    portfolio.recordTrade({
      eventType: 'SELL',
      eventDate: '2026-01-31',
      accountId: acc.id,
      assetId: stock.id,
      linkCashAccount: true,
      quantityScaled: toScaledQty(100),
      unitPriceScaled: toScaledPrice(60),
      grossAmountMinor: toMinorUnits(6_000, 'CNY'),
      currency: 'CNY'
    })
    portfolio.setManualQuoteOverride(stock.id, toScaledPrice(60))
    portfolio.recordDailySnapshot('2026-01-31')

    const dbReport = portfolio.getAnnualAttribution({
      period: 2026,
      scope: 'investment',
      asOfDate: '2026-01-31'
    })
    expect(dbReport.netExternalFlowMinor).toBe(0)
    expect(dbReport.startNetWorthMinor).toBe(2_000_000)
    expect(dbReport.endNetWorthMinor).toBe(2_200_000)
    expect(dbReport.totalGainMinor).toBe(200_000)
    expect(dbReport.realizedPnl.byMarketMap.CN_A.realizedGainMinor).toBe(100_000)
    expect(dbReport.reconciliationResidualMinor).toBe(0)
    expect(dbReport.reconcilesExactly).toBe(true)

    // 8B. Pure engine: same-date snapshot version deduplication keeps highest version only
    const deduped = computeAnnualAttributionPure({
      year: 2026,
      baseCurrency: 'CNY',
      snapshots: [
        { date: '2026-01-01', netWorthMinor: 1_000_000, version: 1 },
        { date: '2026-01-31', netWorthMinor: 900_000, version: 1 },
        { date: '2026-01-31', netWorthMinor: 1_100_000, version: 3 },
        { date: '2026-01-31', netWorthMinor: 950_000, version: 2 }
      ]
    })
    expect(deduped.endNetWorthMinor).toBe(1_100_000)
    expect(deduped.twrBps).toBe(1000)
  })

  it('9. Stale snapshot date detection in accounting.ts & explicit rebalance trade tagging in portfolioAttributionHelpers.ts (P1-04)', () => {
    // 9A. Stale daily change guard: latest snapshot is 4 days old (2026-12-10 vs asOf 2026-12-14)
    const staleSummary = computePortfolioSummary(
      'investment',
      ALL_GROUP_SCOPE_KEY,
      [],
      [],
      0,
      0,
      new Map(),
      'CNY',
      'CNY',
      {
        asOf: '2026-12-14',
        snapshots: [
          makeSnapshotRecord('2026-12-09', 10_000_000),
          makeSnapshotRecord('2026-12-10', 10_250_000)
        ]
      }
    )
    expect(staleSummary.dailyChangeBaseMinor).toBe(250_000)
    expect(staleSummary.dailyChangeRatio).toBeCloseTo(0.025, 8)
    expect(staleSummary.dailyChangeIsStale).toBe(true)
    expect(staleSummary.dailyChangeFromDate).toBe('2026-12-09')
    expect(staleSummary.dailyChangeToDate).toBe('2026-12-10')

    // 9B. Fresh daily change: latest snapshot matches asOfDate (2026-12-14)
    const freshSummary = computePortfolioSummary(
      'investment',
      ALL_GROUP_SCOPE_KEY,
      [],
      [],
      0,
      0,
      new Map(),
      'CNY',
      'CNY',
      {
        asOf: '2026-12-14',
        snapshots: [
          makeSnapshotRecord('2026-12-13', 10_000_000),
          makeSnapshotRecord('2026-12-14', 10_100_000)
        ]
      }
    )
    expect(freshSummary.dailyChangeBaseMinor).toBe(100_000)
    expect(freshSummary.dailyChangeIsStale).toBe(false)
    expect(freshSummary.dailyChangeFromDate).toBe('2026-12-13')
    expect(freshSummary.dailyChangeToDate).toBe('2026-12-14')

    // 9C. Explicit rebalance trade tagging: ordinary BUY/SELL is NOT marked as rebalance trade;
    // ONLY trades with explicit rebalance note/tag count toward rebalance progress!
    const { repos, setDate } = createSqliteHarness('2026-12-01')
    const { portfolio } = repos
    const invGroup = portfolio.listGroups().find((g) => g.scope === 'investment')!
    const acc = portfolio.upsertAccount({
      name: 'Rebalance Broker',
      institution: 'Synthetic Broker',
      accountType: 'broker',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: invGroup.id
    })
    const etf = portfolio.upsertAsset({
      symbol: '510300',
      market: 'CN_ETF',
      assetClass: 'equity_cn',
      name: 'CSI 300 ETF',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'manual',
      trackingMode: 'ledger',
      includeInInvestment: true,
      accountId: acc.id,
      groupId: invGroup.id
    })

    portfolio.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: '2026-12-01',
      accountId: acc.id,
      linkCashAccount: true,
      grossAmountMinor: toMinorUnits(100_000, 'CNY'),
      currency: 'CNY'
    })

    // Ordinary buy WITHOUT rebalance note/tag -> equity_cn = 20% vs target 60% (underweight)
    setDate('2026-12-05')
    portfolio.recordTrade({
      eventType: 'BUY',
      eventDate: '2026-12-05',
      accountId: acc.id,
      assetId: etf.id,
      linkCashAccount: true,
      quantityScaled: 5_000 * QTY_SCALE,
      unitPriceScaled: 4 * PRICE_SCALE,
      grossAmountMinor: toMinorUnits(20_000, 'CNY'),
      currency: 'CNY',
      note: 'Regular monthly purchase'
    })
    portfolio.setManualQuoteOverride(etf.id, 4 * PRICE_SCALE)
    portfolio.saveRebalanceTarget({
      groupScopeKey: ALL_GROUP_SCOPE_KEY,
      targetLevel: 'asset_class',
      templateName: '60/40',
      targetWeightsBps: { equity_cn: 6000, cash: 4000 },
      driftThresholdBps: 200,
      minTradeMinor: 100_000
    })

    setDate('2026-12-14')
    const reportOrdinaryOnly = portfolio.getAnnualAttribution({
      period: 2026,
      scope: 'investment',
      asOfDate: '2026-12-14',
      rebalanceLookbackDays: 30
    })
    const eqBucketBefore = reportOrdinaryOnly.rebalanceProgress!.buckets.find(
      (b) => b.bucketKey === 'equity_cn'
    )!
    expect(eqBucketBefore.recentRebalanceTradesCount).toBe(0)
    expect(eqBucketBefore.status).toBe('needs_buy')
    expect(reportOrdinaryOnly.rebalanceProgress!.totalRecentRebalanceTradesCount).toBe(0)

    // Now add an explicit rebalance trade (note mentions 调仓) -> counted as 1 rebalance trade & bucket becomes in_progress!
    portfolio.recordTrade({
      eventType: 'BUY',
      eventDate: '2026-12-10',
      accountId: acc.id,
      assetId: etf.id,
      linkCashAccount: true,
      quantityScaled: 2_500 * QTY_SCALE,
      unitPriceScaled: 4 * PRICE_SCALE,
      grossAmountMinor: toMinorUnits(10_000, 'CNY'),
      currency: 'CNY',
      note: '季度调仓补仓'
    })
    const reportWithRebal = portfolio.getAnnualAttribution({
      period: 2026,
      scope: 'investment',
      asOfDate: '2026-12-14',
      rebalanceLookbackDays: 30
    })
    const eqBucketAfter = reportWithRebal.rebalanceProgress!.buckets.find(
      (b) => b.bucketKey === 'equity_cn'
    )!
    expect(eqBucketAfter.recentRebalanceTradesCount).toBe(1)
    expect(eqBucketAfter.status).toBe('in_progress')
    expect(reportWithRebal.rebalanceProgress!.totalRecentRebalanceTradesCount).toBe(1)
  })

  it('10. 30-day zero-flow ¥1000 -> ¥1010 timing gap === 0, and short-horizon cashflow period compares de-annualized periodMwr vs TWR (P1-03)', () => {
    // 10A. 30-day zero-flow: ¥1,000 -> ¥1,010 (+1.00% over 30 days)
    // Annualized XIRR is ~+12.87% (~1287 bps), whereas TWR is +1.00% (100 bps).
    // Comparing same-period MWR vs TWR (with 0 external flows) MUST give periodMwrBps=100 and timingCashflowGapBps=0!
    const thirtyDayZeroFlow = computeAnnualAttributionPure({
      year: 2026,
      baseCurrency: 'CNY',
      snapshots: [
        { date: '2026-01-01', netWorthMinor: 100_000, bodExternalCashflowMinor: 0 },
        { date: '2026-01-31', netWorthMinor: 101_000, bodExternalCashflowMinor: 0 }
      ],
      startHoldings: [
        { symbol: '510300', market: 'CN_ETF', currency: 'CNY', quantity: 100, localPrice: 10.0 }
      ],
      endHoldings: [
        { symbol: '510300', market: 'CN_ETF', currency: 'CNY', quantity: 100, localPrice: 10.1 }
      ]
    })

    expect(thirtyDayZeroFlow.twrBps).toBe(100)
    expect(thirtyDayZeroFlow.xirrBps).not.toBeNull()
    expect(thirtyDayZeroFlow.xirrBps!).toBeGreaterThan(1200) // ~1287 bps annualized
    expect(thirtyDayZeroFlow.periodMwrBps).toBe(100)
    expect(thirtyDayZeroFlow.timingCashflowGapBps).toBe(0)
    expect(thirtyDayZeroFlow.reconcilesExactly).toBe(true)

    // 10B. 90-day WITH mid-period deposit (buying high before drawdown):
    // Day 0 (2026-01-01): ¥100,000; Day 45 (2026-02-15): rises +10% to ¥110,000, then deposit +¥390,000 -> ¥500,000;
    // Day 90 (2026-04-01): drops -5% to ¥475,000.
    // TWR = 1.10 * 0.95 - 1 = +4.50% (+450 bps).
    // Period MWR is negative (same 90-day horizon!), NOT distorted by 4x annualization of XIRR!
    const ninetyDayWithFlow = computeAnnualAttributionPure({
      year: 2026,
      baseCurrency: 'CNY',
      snapshots: [
        { date: '2026-01-01', netWorthMinor: 10_000_000 },
        { date: '2026-02-14', netWorthMinor: 11_000_000 },
        { date: '2026-02-15', netWorthMinor: 50_000_000 },
        { date: '2026-04-01', netWorthMinor: 47_500_000 }
      ],
      transactions: [
        { id: 'dep_d45', date: '2026-02-15', type: 'DEPOSIT', currency: 'CNY', amountLocalMinor: 39_000_000 }
      ]
    })

    expect(ninetyDayWithFlow.twrBps).toBe(450)
    expect(ninetyDayWithFlow.xirrBps).not.toBeNull()
    expect(ninetyDayWithFlow.periodMwrBps).not.toBeNull()
    expect(ninetyDayWithFlow.timingCashflowGapBps).not.toBeNull()

    const xirrDec = ninetyDayWithFlow.xirrBps! / 10_000
    const expectedPeriodMwr = Math.pow(1 + xirrDec, 90 / 365) - 1
    const expectedGapBps = Math.round((expectedPeriodMwr - 0.045) * 10_000)
    expect(Math.abs(ninetyDayWithFlow.periodMwrBps! - Math.round(expectedPeriodMwr * 10_000))).toBeLessThanOrEqual(2)
    expect(Math.abs(ninetyDayWithFlow.timingCashflowGapBps! - expectedGapBps)).toBeLessThanOrEqual(2)
    // Verify it is NOT the raw annualized difference (xirrBps - twrBps would be roughly 4x larger in magnitude!)
    expect(Math.abs(ninetyDayWithFlow.timingCashflowGapBps!)).toBeLessThan(
      Math.abs(ninetyDayWithFlow.xirrBps! - ninetyDayWithFlow.twrBps!) / 2
    )
  })
})
