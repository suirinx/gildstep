import { describe, expect, it } from 'vitest'
import type {
  AccountShortfallItem,
  AssetRecord,
  ComputedPosition,
  PortfolioSummary,
  StatementRemainingInfo
} from '../../src/shared/types/domain'
import { generateMonthlyMarkdownReport } from '../../src/shared/engine/report'
import { FX_SCALE, toMinorUnits, toScaledPrice, toScaledQty } from '../../src/shared/engine/money'

function makeFixture(): {
  summary: PortfolioSummary
  positions: ComputedPosition[]
  upcomingObligations: StatementRemainingInfo[]
  accountShortfalls: AccountShortfallItem[]
} {
  const summary: PortfolioSummary = {
    scope: 'investment',
    groupScopeKey: 'ALL',
    baseCurrency: 'CNY',
    displayCurrency: 'CNY',
    displayFxRateMicros: FX_SCALE,
    asOf: '2026-12-11',
    totalAssetsBaseMinor: toMinorUnits('250000', 'CNY'),
    totalLiabilitiesBaseMinor: toMinorUnits('12400', 'CNY'),
    netWorthBaseMinor: toMinorUnits('237600', 'CNY'),
    cashTotalBaseMinor: toMinorUnits('50000', 'CNY'),
    cashFrozenBaseMinor: toMinorUnits('6000', 'CNY'),
    cashAvailableBaseMinor: toMinorUnits('44000', 'CNY'),
    creditCardDebtBaseMinor: toMinorUnits('12400', 'CNY'),
    otherLiabilitiesBaseMinor: 0,
    dailyChangeBaseMinor: toMinorUnits('2150', 'CNY'),
    dailyChangeRatio: 0.0086,
    attribution: {
      pricePnlBaseMinor: toMinorUnits('18000', 'CNY'),
      fxPnlBaseMinor: toMinorUnits('2400', 'CNY'),
      dividendBaseMinor: toMinorUnits('1200', 'CNY'),
      uncapitalizedFeeBaseMinor: toMinorUnits('350', 'CNY'),
      totalNetPnlBaseMinor: toMinorUnits('21250', 'CNY')
    },
    xirr: { rate: 0.1145, status: 'ok' },
    twr: {
      points: [],
      cumulativeTwr: 0.0982,
      maxDrawdown: -0.0435,
      hasBreaks: false
    },
    assetClassBreakdown: [
      { assetClass: 'equity_us', valueBaseMinor: toMinorUnits('150000', 'CNY'), weightBps: 6000 },
      { assetClass: 'fixed_income', valueBaseMinor: toMinorUnits('50000', 'CNY'), weightBps: 2000 },
      { assetClass: 'cash', valueBaseMinor: toMinorUnits('50000', 'CNY'), weightBps: 2000 }
    ],
    currencyExposure: [
      { currency: 'USD', valueBaseMinor: toMinorUnits('150000', 'CNY'), weightBps: 6000 },
      { currency: 'CNY', valueBaseMinor: toMinorUnits('100000', 'CNY'), weightBps: 4000 }
    ]
  }

  const asset: AssetRecord = {
    id: 'asset-voo',
    symbol: 'VOO',
    market: 'US',
    assetClass: 'equity_us',
    name: 'Vanguard S&P 500 ETF',
    currency: 'USD',
    priceUnit: 'share',
    quoteMode: 'auto',
    trackingMode: 'ledger',
    lotSizeScaled: toScaledQty('1'),
    allowFractional: true,
    minTradeMinor: 0,
    defaultFeeBps: 0,
    includeInInvestment: true,
    accountId: 'acc-ibkr',
    groupId: 'grp-us',
    metadataJson: null,
    archived: false
  }

  const positions: ComputedPosition[] = [
    {
      assetId: 'asset-voo',
      asset,
      accountId: 'acc-ibkr',
      effectiveGroupId: 'grp-us',
      includeInInvestment: true,
      quantityScaled: toScaledQty('42'),
      pendingBuyAmountMinor: 0,
      avgCostUnitPriceScaled: toScaledPrice('450'),
      costBasisMinor: toMinorUnits('18900', 'USD'),
      costBasisBaseMinor: toMinorUnits('132000', 'CNY'),
      marketPriceScaled: toScaledPrice('500'),
      priceSource: 'eastmoney',
      priceUnit: 'share',
      quoteAt: '2026-12-11T08:00:00Z',
      navDate: null,
      isManualOverride: false,
      marketValueMinor: toMinorUnits('21000', 'USD'),
      marketValueBaseMinor: toMinorUnits('150000', 'CNY'),
      fxRateToBaseMicros: 7_142_857,
      missingPrice: false,
      missingFx: false,
      pricePnlBaseMinor: toMinorUnits('15000', 'CNY'),
      fxPnlBaseMinor: toMinorUnits('2400', 'CNY'),
      dividendBaseMinor: toMinorUnits('1200', 'CNY'),
      uncapitalizedFeeBaseMinor: toMinorUnits('350', 'CNY'),
      realizedPnlBaseMinor: 0,
      unrealizedPnlBaseMinor: toMinorUnits('18000', 'CNY'),
      totalNetPnlBaseMinor: toMinorUnits('18250', 'CNY'),
      returnRatio: 0.1383
    }
  ]

  const upcomingObligations: StatementRemainingInfo[] = [
    {
      statementId: 'stmt-1',
      cardId: 'card-1',
      cycleKey: '2026-11',
      dueDate: '2026-12-20',
      currency: 'CNY',
      linkedCashAccountId: 'acc-bank',
      priorBalanceCarriedMinor: 0,
      newChargesMinor: toMinorUnits('12400', 'CNY'),
      adjustmentsMinor: 0,
      statementTotalMinor: toMinorUnits('12400', 'CNY'),
      allocatedPaidMinor: 0,
      remainingMinor: toMinorUnits('12400', 'CNY'),
      isOverdue: false,
      status: 'billed'
    }
  ]

  const accountShortfalls: AccountShortfallItem[] = [
    {
      accountId: 'acc-bank',
      currency: 'CNY',
      availableCashMinor: toMinorUnits('10000', 'CNY'),
      frozenCashMinor: toMinorUnits('6000', 'CNY'),
      totalDueMinor: toMinorUnits('12400', 'CNY'),
      shortfallMinor: toMinorUnits('2400', 'CNY'),
      items: []
    }
  ]

  return { summary, positions, upcomingObligations, accountShortfalls }
}

describe('report engine — privacy-aware Markdown monthly report', () => {
  it('masks ALL monetary amounts with •••••• when privacyBlur is true while keeping percentages & weights readable', () => {
    const fixture = makeFixture()
    const md = generateMonthlyMarkdownReport({
      ...fixture,
      periodLabel: '2026-12',
      privacyBlur: true
    })

    // Privacy mask present
    expect(md).toContain('••••••')

    // ZERO monetary amounts or currency-prefixed figures leaked anywhere!
    const forbiddenAmounts = [
      '250,000',
      '237,600',
      '150,000',
      '132,000',
      '50,000',
      '44,000',
      '21,250',
      '18,250',
      '18,000',
      '12,400',
      '6,000',
      '2,400',
      '2,150',
      '1,200',
      '350.00',
      '¥',
      '$'
    ]
    for (const secret of forbiddenAmounts) {
      expect(md).not.toContain(secret)
    }

    // Percentages, weights, ratios, and structural dates remain readable!
    expect(md).toContain('11.45%') // XIRR
    expect(md).toContain('9.82%') // TWR
    expect(md).toContain('-4.35%') // Max drawdown
    expect(md).toContain('60.00%') // equity_us & USD weight
    expect(md).toContain('20.00%') // fixed_income & cash weight
    expect(md).toContain('40.00%') // CNY exposure weight
    expect(md).toContain('13.83%') // VOO return ratio
    expect(md).toContain('2026-12-20') // due date
  })

  it('renders exact formatted monetary amounts when privacyBlur is false', () => {
    const fixture = makeFixture()
    const md = generateMonthlyMarkdownReport({
      ...fixture,
      periodLabel: '2026-12',
      privacyBlur: false
    })

    expect(md).not.toContain('••••••')
    expect(md).toContain('¥237,600.00')
    expect(md).toContain('¥250,000.00')
    expect(md).toContain('¥12,400.00')
    expect(md).toContain('¥2,400.00')
    expect(md).toContain('11.45%')
    expect(md).toContain('60.00%')
    expect(md).toContain('VOO')
  })

  it('converts display currency cleanly when unblurred and hides converted figures when privacyBlur is true', () => {
    const fixture = makeFixture()
    fixture.summary.displayCurrency = 'USD'
    fixture.summary.displayFxRateMicros = 140_000 // 0.14 USD per CNY
    fixture.summary.xirr = { rate: null, status: 'too_short' }

    const clearUsd = generateMonthlyMarkdownReport({
      ...fixture,
      periodLabel: '2026-12',
      privacyBlur: false
    })
    // 250,000 CNY * 0.14 = $35,000.00
    expect(clearUsd).toContain('$35,000.00')
    expect(clearUsd).toContain('暂不年化（持仓跨度不足 7 天）')

    const blurredUsd = generateMonthlyMarkdownReport({
      ...fixture,
      periodLabel: '2026-12',
      privacyBlur: true
    })
    expect(blurredUsd).not.toContain('35,000')
    expect(blurredUsd).not.toContain('$')
    expect(blurredUsd).not.toContain('¥')
    expect(blurredUsd).toContain('••••••')
    expect(blurredUsd).toContain('60.00%')
    // Invariant: explicitly distinguishes title periodLabel from actual valuation As-Of date
    expect(blurredUsd).toContain('报告标题期次')
    expect(blurredUsd).toContain('实际估值基准日 (As-Of)')
    expect(blurredUsd).toContain('2026-12-11')
  })

  it('uses personal wealth terminology (全口径个人净资产 / 个人净资产) without legacy household labels', () => {
    const fixture = makeFixture()
    fixture.summary.scope = 'net_worth'
    const md = generateMonthlyMarkdownReport({
      ...fixture,
      periodLabel: '2026-12',
      privacyBlur: false
    })

    expect(md).toContain('全口径个人净资产')
    expect(md).toContain('| 个人净资产 |')
    expect(md).not.toContain('家庭净资产')
    expect(md).not.toContain('全口径家庭净资产')
  })
})
