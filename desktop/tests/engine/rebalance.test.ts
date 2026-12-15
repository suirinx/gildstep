import { describe, expect, it } from 'vitest'
import type { AssetRecord, CashAccountBalance, ComputedPosition } from '../../src/shared/types/domain'
import { computePortfolioDeployableCashBaseMinor } from '../../src/shared/engine/obligations'
import {
  REBALANCE_TEMPLATES,
  computeRebalancePlan,
  formatRebalanceChecklistMarkdown,
  validateTargetWeightsBps
} from '../../src/shared/engine/rebalance'
import { BPS_SCALE, FX_SCALE, toMinorUnits, toScaledPrice, toScaledQty } from '../../src/shared/engine/money'

function makePosition(overrides: {
  assetId: string
  symbol: string
  name: string
  assetClass: AssetRecord['assetClass']
  market?: AssetRecord['market']
  currency?: AssetRecord['currency']
  quantityScaled: number
  marketPriceScaled: number
  marketValueBaseMinor: number
  lotSizeScaled?: number
  allowFractional?: boolean
  minTradeMinor?: number
  defaultFeeBps?: number
  includeInInvestment?: boolean
  fxRateToBaseMicros?: number
}): ComputedPosition {
  const currency = overrides.currency ?? 'CNY'
  const asset: AssetRecord = {
    id: overrides.assetId,
    symbol: overrides.symbol,
    market: overrides.market ?? 'CN_ETF',
    assetClass: overrides.assetClass,
    name: overrides.name,
    currency,
    priceUnit: 'share',
    quoteMode: 'auto',
    trackingMode: 'ledger',
    lotSizeScaled: overrides.lotSizeScaled ?? toScaledQty('100'),
    allowFractional: overrides.allowFractional ?? false,
    minTradeMinor: overrides.minTradeMinor ?? 0,
    defaultFeeBps: overrides.defaultFeeBps ?? 5,
    includeInInvestment: overrides.includeInInvestment ?? true,
    accountId: 'acc-broker',
    groupId: 'grp-core',
    metadataJson: null,
    archived: false
  }
  return {
    assetId: asset.id,
    asset,
    accountId: asset.accountId,
    effectiveGroupId: 'grp-core',
    includeInInvestment: asset.includeInInvestment,
    quantityScaled: overrides.quantityScaled,
    pendingBuyAmountMinor: 0,
    avgCostUnitPriceScaled: overrides.marketPriceScaled,
    costBasisMinor: overrides.marketValueBaseMinor,
    costBasisBaseMinor: overrides.marketValueBaseMinor,
    marketPriceScaled: overrides.marketPriceScaled,
    priceSource: 'eastmoney',
    priceUnit: 'share',
    quoteAt: '2026-12-11T07:00:00Z',
    navDate: null,
    isManualOverride: false,
    marketValueMinor: overrides.marketValueBaseMinor,
    marketValueBaseMinor: overrides.marketValueBaseMinor,
    fxRateToBaseMicros: overrides.fxRateToBaseMicros ?? FX_SCALE,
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

describe('rebalance engine — portfolio cash boundary, dual-mode & post-rounding reserve safety', () => {
  it('provides 5 built-in templates whose weights strictly sum to 10,000 bps (100%)', () => {
    expect(REBALANCE_TEMPLATES).toHaveLength(5)
    for (const tpl of REBALANCE_TEMPLATES) {
      expect(() => validateTargetWeightsBps(tpl.weightsBps)).not.toThrow()
      const sum = Object.values(tpl.weightsBps).reduce((acc, w) => acc + w, 0)
      expect(sum).toBe(BPS_SCALE)
    }

    expect(() => validateTargetWeightsBps({ equity_us: 6000, fixed_income: 3999 })).toThrow()
    expect(() => validateTargetWeightsBps({ equity_us: 10001, fixed_income: -1 })).toThrow()
  })

  it('enforces Spec §4.3 portfolio cash boundary: 8,000 securities + 2,000 cash (1,000 reserved) => max deploy 1,000, post-total stays 10,000', () => {
    const eqPos = makePosition({
      assetId: 'asset-eq',
      symbol: '510300',
      name: '沪深300ETF',
      assetClass: 'equity_cn',
      quantityScaled: toScaledQty('1000'),
      marketPriceScaled: toScaledPrice('4'),
      marketValueBaseMinor: toMinorUnits('4000', 'CNY'),
      defaultFeeBps: 0
    })
    const bondPos = makePosition({
      assetId: 'asset-bond',
      symbol: '511010',
      name: '国债ETF',
      assetClass: 'fixed_income',
      quantityScaled: toScaledQty('40'),
      marketPriceScaled: toScaledPrice('100'),
      marketValueBaseMinor: toMinorUnits('4000', 'CNY'),
      defaultFeeBps: 0
    })
    // Non-investment real estate MUST be excluded from rebalance
    const housePos = makePosition({
      assetId: 'asset-house',
      symbol: 'HOME',
      name: '自住房产',
      assetClass: 'real_estate',
      quantityScaled: toScaledQty('1'),
      marketPriceScaled: toScaledPrice('5000000'),
      marketValueBaseMinor: toMinorUnits('5000000', 'CNY'),
      includeInInvestment: false
    })

    // Mode 1: portfolio_cash -> max deployable capped at 1,000; post-rebalance total stays strictly 10,000!
    const portfolioCashPlan = computeRebalancePlan({
      mode: 'asset_class',
      fundingSource: 'portfolio_cash',
      strategy: 'incremental_buy_only',
      positions: [eqPos, bondPos, housePos],
      portfolioCashTotalBaseMinor: toMinorUnits('2000', 'CNY'),
      portfolioCashAvailableBaseMinor: toMinorUnits('2000', 'CNY'),
      reservedBillsBaseMinor: toMinorUnits('1000', 'CNY'),
      requestedCashBaseMinor: toMinorUnits('1800', 'CNY'), // tries to exceed 1,000 cap
      targetWeightsBps: { equity_cn: 6000, fixed_income: 4000 },
      driftThresholdBps: 0,
      minTradeMinor: 0,
      baseCurrency: 'CNY'
    })

    expect(portfolioCashPlan.preTotalBaseMinor).toBe(toMinorUnits('10000', 'CNY'))
    expect(portfolioCashPlan.postTotalBaseMinor).toBe(toMinorUnits('10000', 'CNY'))
    expect(portfolioCashPlan.maxDeployableCashBaseMinor).toBe(toMinorUnits('1000', 'CNY'))
    expect(portfolioCashPlan.usedCashBaseMinor).toBeLessThanOrEqual(toMinorUnits('1000', 'CNY'))
    expect(portfolioCashPlan.usedCashBaseMinor).toBe(toMinorUnits('1000', 'CNY'))
    expect(portfolioCashPlan.billReserveSafe).toBe(true)
    expect(portfolioCashPlan.warnings.length).toBeGreaterThan(0)
    expect(portfolioCashPlan.orders.find((o) => o.targetKey === 'real_estate')).toBeUndefined()

    const eqOrder = portfolioCashPlan.orders.find((o) => o.targetKey === 'equity_cn')!
    expect(eqOrder.action).toBe('BUY')
    expect(eqOrder.suggestedAmountBaseMinor).toBe(toMinorUnits('1000', 'CNY'))

    // Mode 2: external_cash -> increases postTotalBaseMinor by injected new cash
    const externalCashPlan = computeRebalancePlan({
      mode: 'asset_class',
      fundingSource: 'external_cash',
      strategy: 'incremental_buy_only',
      positions: [eqPos, bondPos, housePos],
      portfolioCashTotalBaseMinor: toMinorUnits('2000', 'CNY'),
      portfolioCashAvailableBaseMinor: toMinorUnits('2000', 'CNY'),
      reservedBillsBaseMinor: toMinorUnits('1000', 'CNY'),
      requestedCashBaseMinor: toMinorUnits('2000', 'CNY'),
      targetWeightsBps: { equity_cn: 6000, fixed_income: 4000 },
      driftThresholdBps: 0,
      minTradeMinor: 0,
      baseCurrency: 'CNY'
    })

    expect(externalCashPlan.preTotalBaseMinor).toBe(toMinorUnits('10000', 'CNY'))
    expect(externalCashPlan.postTotalBaseMinor).toBe(toMinorUnits('12000', 'CNY'))
    expect(externalCashPlan.maxDeployableCashBaseMinor).toBe(toMinorUnits('2000', 'CNY'))
    expect(externalCashPlan.usedCashBaseMinor).toBe(toMinorUnits('2000', 'CNY'))
    expect(externalCashPlan.billReserveSafe).toBe(true)
  })

  it('rounds holding-level lots (100-share A-share ETF + fee bps) and re-checks outlay + fees + reserved <= available cash', () => {
    // ETF A: ¥3.50/share -> 100-share lot = ¥350.00; fee = 50 bps (0.50% -> ¥1.75/lot -> ¥351.75 all-in)
    // ETF B: ¥4.00/share -> 100-share lot = ¥400.00; fee = 50 bps (0.50% -> ¥2.00/lot -> ¥402.00 all-in)
    // Available portfolio cash = 2,000, reserved for bills = 1,000 => max deployable = 1,000!
    // Check that post-rounding outlay + fees + 1,000 reserved NEVER exceeds 2,000 available!
    const etfA = makePosition({
      assetId: 'etf-a',
      symbol: '510300',
      name: '沪深300ETF',
      assetClass: 'etf',
      quantityScaled: toScaledQty('1000'),
      marketPriceScaled: toScaledPrice('3.50'),
      marketValueBaseMinor: toMinorUnits('3500', 'CNY'),
      lotSizeScaled: toScaledQty('100'),
      allowFractional: false,
      defaultFeeBps: 50
    })
    const etfB = makePosition({
      assetId: 'etf-b',
      symbol: '510500',
      name: '中证500ETF',
      assetClass: 'etf',
      quantityScaled: toScaledQty('1000'),
      marketPriceScaled: toScaledPrice('4.00'),
      marketValueBaseMinor: toMinorUnits('4000', 'CNY'),
      lotSizeScaled: toScaledQty('100'),
      allowFractional: false,
      defaultFeeBps: 50
    })

    const plan = computeRebalancePlan({
      mode: 'holding',
      fundingSource: 'portfolio_cash',
      strategy: 'incremental_buy_only',
      positions: [etfA, etfB],
      portfolioCashTotalBaseMinor: toMinorUnits('2000', 'CNY'),
      portfolioCashAvailableBaseMinor: toMinorUnits('2000', 'CNY'),
      reservedBillsBaseMinor: toMinorUnits('1000', 'CNY'),
      targetWeightsBps: { 'etf-a': 5000, 'etf-b': 5000 },
      driftThresholdBps: 0,
      minTradeMinor: toMinorUnits('100', 'CNY'),
      baseCurrency: 'CNY'
    })

    // Exact lot multiples of 100 shares (10_000_000_000 scaled)
    for (const order of plan.orders) {
      if (order.action === 'BUY' && order.suggestedQtyScaled !== null) {
        expect(order.suggestedQtyScaled % toScaledQty('100')).toBe(0)
      }
    }

    const totalBuyGross = plan.orders
      .filter((o) => o.action === 'BUY')
      .reduce((acc, o) => acc + o.suggestedAmountBaseMinor, 0)
    const totalFees = plan.estimatedTotalFeeBaseMinor

    expect(totalBuyGross + totalFees).toBe(plan.usedCashBaseMinor)
    // Hard Spec §4.3 post-rounding invariant: outlay + fees + reserved <= available cash
    expect(totalBuyGross + totalFees + plan.reservedBillsBaseMinor).toBeLessThanOrEqual(
      toMinorUnits('2000', 'CNY')
    )
    expect(plan.usedCashBaseMinor).toBeLessThanOrEqual(toMinorUnits('1000', 'CNY'))
    expect(plan.leftoverCashBaseMinor).toBe(toMinorUnits('1000', 'CNY') - plan.usedCashBaseMinor)
    expect(plan.leftoverCashBaseMinor).toBeGreaterThan(0) // uninvestable lot remainder stays cash
    expect(plan.billReserveSafe).toBe(true)
    expect(plan.postTotalBaseMinor).toBe(plan.preTotalBaseMinor)
  })

  it('re-trims lots when tight cash plus fee bps would breach bill reserve and supports full_rebalance sells', () => {
    // Tight boundary: 1 lot costs exactly 1,000.00 + 5.00 fee = 1,005.00 > 1,000.00 available after bill reserve!
    // Must trim down to 0 lots (HOLD) so bill reserve is NEVER breached!
    const expensiveEtf = makePosition({
      assetId: 'etf-big',
      symbol: '511010',
      name: '高价ETF',
      assetClass: 'etf',
      quantityScaled: toScaledQty('100'),
      marketPriceScaled: toScaledPrice('10.00'),
      marketValueBaseMinor: toMinorUnits('1000', 'CNY'),
      lotSizeScaled: toScaledQty('100'),
      allowFractional: false,
      defaultFeeBps: 50 // ¥1,000 lot -> ¥5 fee -> ¥1,005 all-in
    })

    const tightPlan = computeRebalancePlan({
      mode: 'holding',
      fundingSource: 'portfolio_cash',
      strategy: 'incremental_buy_only',
      positions: [expensiveEtf],
      portfolioCashTotalBaseMinor: toMinorUnits('2000', 'CNY'),
      portfolioCashAvailableBaseMinor: toMinorUnits('2000', 'CNY'),
      reservedBillsBaseMinor: toMinorUnits('1000', 'CNY'), // only 1,000 deployable, 1,005 won't fit!
      targetWeightsBps: { 'etf-big': 10000 },
      driftThresholdBps: 0,
      minTradeMinor: 0,
      baseCurrency: 'CNY'
    })

    expect(tightPlan.usedCashBaseMinor).toBe(0)
    expect(tightPlan.leftoverCashBaseMinor).toBe(toMinorUnits('1000', 'CNY'))
    expect(tightPlan.billReserveSafe).toBe(true)
    expect(tightPlan.orders[0].action).toBe('HOLD')

    // Markdown checklist honors privacyBlur
    const blurredMd = formatRebalanceChecklistMarkdown(tightPlan, { baseCurrency: 'CNY', privacyBlur: true })
    expect(blurredMd).toContain('••••••')
    expect(blurredMd).not.toContain('1,000.00')
    expect(blurredMd).not.toContain('¥')
  })

  it('supports full_rebalance sells capped at held quantity and fractional multi-currency holdings', () => {
    const overweightCn = makePosition({
      assetId: 'etf-over',
      symbol: '510300',
      name: '沪深300ETF',
      assetClass: 'equity_cn',
      quantityScaled: toScaledQty('1000'),
      marketPriceScaled: toScaledPrice('5.00'),
      marketValueBaseMinor: toMinorUnits('5000', 'CNY'),
      lotSizeScaled: toScaledQty('100'),
      allowFractional: false,
      defaultFeeBps: 5
    })
    const underweightUs = makePosition({
      assetId: 'us-voo',
      symbol: 'VOO',
      name: 'S&P 500 ETF',
      assetClass: 'equity_us',
      market: 'US',
      currency: 'USD',
      quantityScaled: toScaledQty('1'),
      marketPriceScaled: toScaledPrice('500.00'),
      marketValueBaseMinor: toMinorUnits('3600', 'CNY'),
      lotSizeScaled: toScaledQty('1'),
      allowFractional: true,
      defaultFeeBps: 10,
      fxRateToBaseMicros: 7_200_000
    })

    const fullPlan = computeRebalancePlan({
      mode: 'holding',
      fundingSource: 'portfolio_cash',
      strategy: 'full_rebalance',
      positions: [overweightCn, underweightUs],
      portfolioCashTotalBaseMinor: toMinorUnits('1400', 'CNY'),
      portfolioCashAvailableBaseMinor: toMinorUnits('1400', 'CNY'),
      reservedBillsBaseMinor: toMinorUnits('400', 'CNY'), // 1,000 deployable
      targetWeightsBps: { 'etf-over': 2000, 'us-voo': 8000 },
      driftThresholdBps: 100,
      minTradeMinor: toMinorUnits('100', 'CNY'),
      baseCurrency: 'CNY'
    })

    const sellOrder = fullPlan.orders.find((o) => o.assetId === 'etf-over')!
    const buyOrder = fullPlan.orders.find((o) => o.assetId === 'us-voo')!
    expect(sellOrder.action).toBe('SELL')
    expect(sellOrder.suggestedQtyScaled!).toBeLessThanOrEqual(overweightCn.quantityScaled)
    expect(sellOrder.suggestedQtyScaled! % toScaledQty('100')).toBe(0)
    expect(buyOrder.action).toBe('BUY')
    expect(buyOrder.suggestedQtyScaled!).toBeGreaterThan(0)
    expect(fullPlan.billReserveSafe).toBe(true)
    expect(fullPlan.usedCashBaseMinor + fullPlan.reservedBillsBaseMinor).toBeLessThanOrEqual(
      toMinorUnits('1400', 'CNY')
    )
    expect(fullPlan.postTotalBaseMinor).toBe(fullPlan.preTotalBaseMinor)
  })

  it('Invariant: full_rebalance covers bill shortfall from sell proceeds FIRST (holding 100 + cash 0 + bill 100 => 0 buy)', () => {
    const posA = makePosition({
      assetId: 'asset-a',
      symbol: '510300',
      name: '沪深300ETF',
      assetClass: 'equity_cn',
      quantityScaled: toScaledQty('100'),
      marketPriceScaled: toScaledPrice('1.00'),
      marketValueBaseMinor: toMinorUnits('100', 'CNY'),
      defaultFeeBps: 0
    })

    // Exact Invariant:counterexample: Holding 100, cash 0, reserved bills 100, target 100% fixed_income
    const planCovered = computeRebalancePlan({
      mode: 'asset_class',
      fundingSource: 'portfolio_cash',
      strategy: 'full_rebalance',
      positions: [posA],
      portfolioCashTotalBaseMinor: 0,
      portfolioCashAvailableBaseMinor: 0,
      reservedBillsBaseMinor: toMinorUnits('100', 'CNY'),
      targetWeightsBps: { fixed_income: 10000 },
      driftThresholdBps: 0,
      minTradeMinor: 0,
      baseCurrency: 'CNY',
      defaultAssetClassFeeBps: 0
    })

    const sellOrder = planCovered.orders.find((o) => o.targetKey === 'equity_cn')!
    const buyOrder = planCovered.orders.find((o) => o.targetKey === 'fixed_income')!
    expect(sellOrder.action).toBe('SELL')
    expect(sellOrder.suggestedAmountBaseMinor).toBe(toMinorUnits('100', 'CNY'))
    // Sell proceeds go 100% to cover the 100 bill shortfall -> ZERO buy generated!
    expect(buyOrder.action).toBe('HOLD')
    expect(buyOrder.suggestedAmountBaseMinor).toBe(0)
    expect(planCovered.billReserveSafe).toBe(true)

    // With trading fees (50 bps), net sell proceeds = 99.50 < 100 bill reserve -> STILL 0 buy and billReserveSafe === false
    const planShortWithFee = computeRebalancePlan({
      mode: 'asset_class',
      fundingSource: 'portfolio_cash',
      strategy: 'full_rebalance',
      positions: [posA],
      portfolioCashTotalBaseMinor: 0,
      portfolioCashAvailableBaseMinor: 0,
      reservedBillsBaseMinor: toMinorUnits('100', 'CNY'),
      targetWeightsBps: { fixed_income: 10000 },
      driftThresholdBps: 0,
      minTradeMinor: 0,
      baseCurrency: 'CNY',
      defaultAssetClassFeeBps: 50
    })
    expect(planShortWithFee.orders.filter((o) => o.action === 'BUY')).toHaveLength(0)
    expect(planShortWithFee.billReserveSafe).toBe(false)

    // When holding is 150 + cash 0 + bill 100 -> sell 150 covers 100 shortfall FIRST, leaving max 50 to buy
    const posBig = makePosition({
      assetId: 'asset-big',
      symbol: '510300',
      name: '沪深300ETF',
      assetClass: 'equity_cn',
      quantityScaled: toScaledQty('150'),
      marketPriceScaled: toScaledPrice('1.00'),
      marketValueBaseMinor: toMinorUnits('150', 'CNY'),
      defaultFeeBps: 0
    })
    const planSurplus = computeRebalancePlan({
      mode: 'asset_class',
      fundingSource: 'portfolio_cash',
      strategy: 'full_rebalance',
      positions: [posBig],
      portfolioCashTotalBaseMinor: 0,
      portfolioCashAvailableBaseMinor: 0,
      reservedBillsBaseMinor: toMinorUnits('100', 'CNY'),
      targetWeightsBps: { fixed_income: 10000 },
      driftThresholdBps: 0,
      minTradeMinor: 0,
      baseCurrency: 'CNY',
      defaultAssetClassFeeBps: 0
    })
    const surplusBuy = planSurplus.orders.find((o) => o.targetKey === 'fixed_income')!
    expect(surplusBuy.action).toBe('BUY')
    expect(surplusBuy.suggestedAmountBaseMinor).toBe(toMinorUnits('50', 'CNY'))
    expect(planSurplus.billReserveSafe).toBe(true)
  })

  it('Hardening:(counterexample 1): +100 and -80 cash accounts yield net 20 deployable and NEVER mark buying 100 safe', () => {
    const cashBalances: CashAccountBalance[] = [
      {
        accountId: 'acc-a',
        currency: 'CNY',
        groupId: 'grp-core',
        includeInInvestment: true,
        isLiquidCash: true,
        totalMinor: toMinorUnits('100', 'CNY'),
        frozenMinor: 0,
        availableMinor: toMinorUnits('100', 'CNY'),
        reconciliationDiscrepancyMinor: 0,
        latestCheckpointDate: '2026-12-10'
      },
      {
        accountId: 'acc-b',
        currency: 'CNY',
        groupId: 'grp-core',
        includeInInvestment: true,
        isLiquidCash: true,
        totalMinor: -toMinorUnits('80', 'CNY'),
        frozenMinor: 0,
        availableMinor: -toMinorUnits('80', 'CNY'),
        reconciliationDiscrepancyMinor: 0,
        latestCheckpointDate: '2026-12-10'
      }
    ]
    const deployable = computePortfolioDeployableCashBaseMinor(cashBalances, {}, 'grp-core', {}, 'CNY')
    expect(deployable.totalPortfolioCashBaseMinor).toBe(toMinorUnits('20', 'CNY'))
    expect(deployable.availablePortfolioCashBaseMinor).toBe(toMinorUnits('20', 'CNY'))
    expect(deployable.deployableCashBaseMinor).toBe(toMinorUnits('20', 'CNY'))

    // Even if user requests 100, net cash is 20 -> maxDeployable capped at 20, BUY cannot exceed 20!
    const plan = computeRebalancePlan({
      mode: 'asset_class',
      fundingSource: 'portfolio_cash',
      strategy: 'incremental_buy_only',
      positions: [],
      portfolioCashTotalBaseMinor: deployable.totalPortfolioCashBaseMinor,
      portfolioCashAvailableBaseMinor: deployable.availablePortfolioCashBaseMinor,
      reservedBillsBaseMinor: deployable.reservedPortfolioBillsBaseMinor,
      portfolioBillShortfallBaseMinor: deployable.shortfallPortfolioBillsBaseMinor,
      requestedCashBaseMinor: toMinorUnits('100', 'CNY'),
      targetWeightsBps: { equity_cn: 10000 },
      driftThresholdBps: 0,
      minTradeMinor: 0,
      baseCurrency: 'CNY'
    })

    expect(plan.maxDeployableCashBaseMinor).toBe(toMinorUnits('20', 'CNY'))
    expect(plan.usedCashBaseMinor).toBe(toMinorUnits('20', 'CNY'))
    expect(plan.orders.find((o) => o.targetKey === 'equity_cn')?.suggestedAmountBaseMinor).toBe(
      toMinorUnits('20', 'CNY')
    )
    expect(plan.warnings.length).toBeGreaterThan(0)

    // When net portfolio cash is negative (-20), zero buys emitted and billReserveSafe === false
    const negPlan = computeRebalancePlan({
      mode: 'asset_class',
      fundingSource: 'portfolio_cash',
      strategy: 'incremental_buy_only',
      positions: [],
      portfolioCashTotalBaseMinor: -toMinorUnits('20', 'CNY'),
      portfolioCashAvailableBaseMinor: -toMinorUnits('20', 'CNY'),
      reservedBillsBaseMinor: 0,
      targetWeightsBps: { equity_cn: 10000 },
      driftThresholdBps: 0,
      minTradeMinor: 0,
      baseCurrency: 'CNY'
    })
    expect(negPlan.maxDeployableCashBaseMinor).toBe(0)
    expect(negPlan.orders.filter((o) => o.action === 'BUY')).toHaveLength(0)
    expect(negPlan.billReserveSafe).toBe(false)
  })

  it('Hardening:(counterexample 2): 100 cash + unvalued FX-missing USD holding blocks executable BUY orders and sets valuationIncomplete', () => {
    const unvaluedUsdPos: ComputedPosition = {
      ...makePosition({
        assetId: 'asset-voo',
        symbol: 'VOO',
        name: 'Vanguard S&P 500 ETF',
        assetClass: 'equity_us',
        market: 'US',
        currency: 'USD',
        quantityScaled: toScaledQty('10'),
        marketPriceScaled: toScaledPrice('500'),
        marketValueBaseMinor: 0
      }),
      marketValueMinor: toMinorUnits('5000', 'USD'),
      marketValueBaseMinor: null,
      fxRateToBaseMicros: null,
      missingPrice: false,
      missingFx: true
    }

    const plan = computeRebalancePlan({
      mode: 'asset_class',
      fundingSource: 'portfolio_cash',
      strategy: 'incremental_buy_only',
      positions: [unvaluedUsdPos],
      portfolioCashTotalBaseMinor: toMinorUnits('100', 'CNY'),
      portfolioCashAvailableBaseMinor: toMinorUnits('100', 'CNY'),
      reservedBillsBaseMinor: 0,
      targetWeightsBps: { equity_us: 5000, cash: 5000 },
      driftThresholdBps: 0,
      minTradeMinor: 0,
      baseCurrency: 'CNY'
    })

    expect(plan.valuationIncomplete).toBe(true)
    expect(plan.unvaluedAssetSymbols).toEqual(['VOO'])
    expect(plan.billReserveSafe).toBe(false)
    expect(plan.orders.filter((o) => o.action === 'BUY')).toHaveLength(0)
    expect(plan.orders.filter((o) => o.action === 'SELL')).toHaveLength(0)
    expect(plan.usedCashBaseMinor).toBe(0)
    expect(plan.warnings.some((w) => w.includes('VOO'))).toBe(true)
  })
})
