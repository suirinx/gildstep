import { describe, expect, it } from 'vitest'
import {
  CURRENT_SCHEMA_VERSION,
  type AccountRecord,
  AssetRecord,
  CalibrationEntryRecord,
  CashCheckpointRecord,
  CashEntryRecord,
  IncomeAnnouncementRecord,
  LedgerEventRecord,
  PositionEntryRecord,
  QuoteCacheRecord
} from '../../src/shared/types/domain'
import {
  buildReversalPlan,
  buildTaxAdjustmentPlan,
  buildTradeEventPlan,
  computeAllCashAccountBalances,
  computeCashAccountBalance,
  extractExternalCashflows,
  type LedgerWritePlan
} from '../../src/shared/engine/ledger'
import {
  computeAssetPositions,
  computePortfolioSummary
} from '../../src/shared/engine/accounting'
import {
  DIVIDEND_TAX_PRESETS,
  INCOME_FORECAST_DISCLAIMER,
  computeIncomeCalendar
} from '../../src/shared/engine/income'
import { toFxMicros, toMinorUnits, toScaledPrice, toScaledQty } from '../../src/shared/engine/money'

interface Store {
  events: LedgerEventRecord[]
  positionEntries: PositionEntryRecord[]
  cashEntries: CashEntryRecord[]
  cashCheckpoints: CashCheckpointRecord[]
  calibrationEntries: CalibrationEntryRecord[]
}

function createStore(): Store {
  return {
    events: [],
    positionEntries: [],
    cashEntries: [],
    cashCheckpoints: [],
    calibrationEntries: []
  }
}

function applyPlan(store: Store, plan: LedgerWritePlan): void {
  store.events.push(...plan.events)
  store.positionEntries.push(...plan.positionEntries)
  store.cashEntries.push(...plan.cashEntries)
  store.cashCheckpoints.push(...plan.cashCheckpoints)
  store.calibrationEntries.push(...plan.calibrationEntries)
}

function makeIdGen(prefix: string): () => string {
  let n = 0
  return () => {
    n += 1
    return `${prefix}-${n}`
  }
}

function makeAccount(overrides: Partial<AccountRecord> = {}): AccountRecord {
  return {
    id: 'acc-1',
    name: 'US Broker',
    institution: 'IBKR',
    accountType: 'broker',
    defaultCurrency: 'USD',
    isLiquidCash: true,
    includeInInvestment: true,
    groupId: 'grp-inv',
    notes: null,
    archived: false,
    ...overrides
  }
}

function makeAsset(overrides: Partial<AssetRecord> = {}): AssetRecord {
  return {
    id: 'asset-aapl',
    symbol: 'AAPL',
    market: 'US',
    assetClass: 'equity_us',
    name: 'Apple Inc.',
    currency: 'USD',
    priceUnit: 'share',
    quoteMode: 'auto',
    trackingMode: 'ledger',
    lotSizeScaled: toScaledQty(1),
    allowFractional: true,
    minTradeMinor: 0,
    defaultFeeBps: 0,
    includeInInvestment: true,
    accountId: 'acc-1',
    groupId: 'grp-inv',
    metadataJson: null,
    archived: false,
    ...overrides
  }
}

function makeQuote(assetId: string, price: number, currency: 'USD' | 'CNY' = 'USD'): QuoteCacheRecord {
  return {
    assetId,
    officialPriceScaled: toScaledPrice(price),
    prevCloseScaled: toScaledPrice(price),
    changeBps: 0,
    currency,
    priceUnit: 'share',
    quoteAt: '2026-06-15T16:00:00Z',
    fetchedAt: '2026-06-15T16:00:00Z',
    navDate: null,
    source: 'test',
    manualOverridePriceScaled: null,
    manualOverrideAt: null
  }
}

describe('Income, Interest, Dividend Tax Adjustment & YoC Engine (v0.4)', () => {
  it('keeps CURRENT_SCHEMA_VERSION at least 5 (v0.4+)', () => {
    expect(CURRENT_SCHEMA_VERSION).toBeGreaterThanOrEqual(5)
  })

  it('Canonical dividend tax adjustment: gross 100 / tax 10 -> cash +90, net +90; later refund 2 -> cash +92, net +92; supplement 3 -> cash +89, net +89', () => {
    const idGen = makeIdGen('taxadj')
    const store = createStore()
    const acc = makeAccount({ id: 'acc-cny', defaultCurrency: 'CNY' })
    const stock = makeAsset({
      id: 'asset-600519',
      symbol: '600519',
      market: 'CN_A',
      assetClass: 'equity_cn',
      name: '贵州茅台',
      currency: 'CNY',
      accountId: acc.id
    })

    // Initial deposit ¥10,000 and BUY 10 shares @ ¥1,000
    applyPlan(
      store,
      buildTradeEventPlan({
        input: {
          eventType: 'DEPOSIT',
          eventDate: '2025-01-01',
          accountId: acc.id,
          linkCashAccount: true,
          grossAmountMinor: toMinorUnits(10000, 'CNY'),
          currency: 'CNY'
        },
        sourceAccount: acc,
        baseCurrency: 'CNY',
        seqInDay: 1,
        idGenerator: idGen
      })
    )
    applyPlan(
      store,
      buildTradeEventPlan({
        input: {
          eventType: 'BUY',
          eventDate: '2025-01-02',
          accountId: acc.id,
          assetId: stock.id,
          linkCashAccount: true,
          quantityScaled: toScaledQty(10),
          unitPriceScaled: toScaledPrice(1000),
          grossAmountMinor: toMinorUnits(10000, 'CNY'),
          currency: 'CNY'
        },
        sourceAccount: acc,
        asset: stock,
        baseCurrency: 'CNY',
        seqInDay: 1,
        idGenerator: idGen
      })
    )

    // Dividend: gross ¥100.00, withheld tax ¥10.00 -> net cash +¥90.00, net PnL +¥90.00
    const divPlan = buildTradeEventPlan({
      input: {
        eventType: 'DIVIDEND',
        eventDate: '2025-07-01',
        accountId: acc.id,
        assetId: stock.id,
        linkCashAccount: true,
        grossAmountMinor: toMinorUnits(100, 'CNY'),
        taxMinor: toMinorUnits(10, 'CNY'),
        currency: 'CNY'
      },
      sourceAccount: acc,
      asset: stock,
      baseCurrency: 'CNY',
      seqInDay: 1,
      idGenerator: idGen
    })
    applyPlan(store, divPlan)

    const quotes = new Map<string, QuoteCacheRecord>([[stock.id, makeQuote(stock.id, 1000, 'CNY')]])
    const fxMap = new Map<string, number>()

    const cashAfterDiv = computeCashAccountBalance(store.cashCheckpoints, store.cashEntries, {
      events: store.events,
      accountId: acc.id,
      currency: 'CNY'
    })
    expect(cashAfterDiv.totalMinor).toBe(toMinorUnits(90, 'CNY'))

    const posAfterDiv = computeAssetPositions(
      [stock],
      store.events,
      store.positionEntries,
      store.calibrationEntries,
      quotes,
      fxMap,
      'CNY',
      { accounts: [acc] }
    )[0]
    expect(posAfterDiv.dividendBaseMinor).toBe(toMinorUnits(100, 'CNY'))
    expect(posAfterDiv.uncapitalizedFeeBaseMinor).toBe(toMinorUnits(10, 'CNY'))
    expect(posAfterDiv.totalNetPnlBaseMinor).toBe(toMinorUnits(90, 'CNY'))

    // Later tax refund of ¥2.00 -> cash +¥92.00, fee/tax = ¥8.00, net PnL +¥92.00
    const refundPlan = buildTaxAdjustmentPlan({
      input: {
        originalDividendEventId: divPlan.events[0].id,
        eventDate: '2025-08-15',
        adjustmentKind: 'refund',
        amountMinor: toMinorUnits(2, 'CNY'),
        currency: 'CNY',
        txFxRateMicros: toFxMicros(1),
        linkedCashAccountId: acc.id,
        note: '红利税退税'
      },
      originalEvent: divPlan.events[0],
      originalPositionEntry: divPlan.positionEntries[0],
      linkedCashAccount: acc,
      baseCurrency: 'CNY',
      seqInDay: 1,
      idGenerator: idGen
    })
    applyPlan(store, refundPlan)

    const cashAfterRefund = computeCashAccountBalance(store.cashCheckpoints, store.cashEntries, {
      events: store.events,
      accountId: acc.id,
      currency: 'CNY'
    })
    expect(cashAfterRefund.totalMinor).toBe(toMinorUnits(92, 'CNY'))

    const posAfterRefund = computeAssetPositions(
      [stock],
      store.events,
      store.positionEntries,
      store.calibrationEntries,
      quotes,
      fxMap,
      'CNY',
      { accounts: [acc] }
    )[0]
    expect(posAfterRefund.dividendBaseMinor).toBe(toMinorUnits(100, 'CNY'))
    expect(posAfterRefund.uncapitalizedFeeBaseMinor).toBe(toMinorUnits(8, 'CNY'))
    expect(posAfterRefund.totalNetPnlBaseMinor).toBe(toMinorUnits(92, 'CNY'))
    expect(
      posAfterRefund.pricePnlBaseMinor +
        posAfterRefund.fxPnlBaseMinor +
        posAfterRefund.dividendBaseMinor +
        (posAfterRefund.interestBaseMinor ?? 0) -
        posAfterRefund.uncapitalizedFeeBaseMinor
    ).toBe(posAfterRefund.totalNetPnlBaseMinor)

    // External cashflow of retained dividend & refund stays ZERO
    const cfs = extractExternalCashflows(store.events, store.positionEntries, store.cashEntries, {
      scope: 'investment',
      groupScopeKey: 'ALL'
    })
    expect(cfs).toHaveLength(1) // Only the initial ¥10,000 deposit

    // Supplemental tax of ¥3.00 -> cash +¥89.00, fee/tax = ¥11.00, net PnL +¥89.00
    const suppPlan = buildTaxAdjustmentPlan({
      input: {
        originalDividendEventId: divPlan.events[0].id,
        eventDate: '2025-09-01',
        adjustmentKind: 'supplement',
        amountMinor: toMinorUnits(3, 'CNY'),
        currency: 'CNY',
        txFxRateMicros: toFxMicros(1),
        linkedCashAccountId: acc.id,
        note: '红利税补扣'
      },
      originalEvent: divPlan.events[0],
      originalPositionEntry: divPlan.positionEntries[0],
      linkedCashAccount: acc,
      baseCurrency: 'CNY',
      seqInDay: 1,
      idGenerator: idGen
    })
    applyPlan(store, suppPlan)

    const cashAfterSupp = computeCashAccountBalance(store.cashCheckpoints, store.cashEntries, {
      events: store.events,
      accountId: acc.id,
      currency: 'CNY'
    })
    expect(cashAfterSupp.totalMinor).toBe(toMinorUnits(89, 'CNY'))

    const posAfterSupp = computeAssetPositions(
      [stock],
      store.events,
      store.positionEntries,
      store.calibrationEntries,
      quotes,
      fxMap,
      'CNY',
      { accounts: [acc] }
    )[0]
    expect(posAfterSupp.uncapitalizedFeeBaseMinor).toBe(toMinorUnits(11, 'CNY'))
    expect(posAfterSupp.totalNetPnlBaseMinor).toBe(toMinorUnits(89, 'CNY'))

    // Reversing supplemental tax restores exact ¥92.00
    applyPlan(
      store,
      buildReversalPlan(suppPlan.events[0], {
        positionEntries: suppPlan.positionEntries,
        cashEntries: suppPlan.cashEntries
      })
    )
    const cashAfterRev = computeCashAccountBalance(store.cashCheckpoints, store.cashEntries, {
      events: store.events,
      accountId: acc.id,
      currency: 'CNY'
    })
    expect(cashAfterRev.totalMinor).toBe(toMinorUnits(92, 'CNY'))
  })

  it('INTEREST (asset-linked + standalone cash account) preserves exact attribution identity price + fx + dividend + interest - fee === netPnl', () => {
    const idGen = makeIdGen('int')
    const store = createStore()
    const acc = makeAccount({ id: 'acc-cny', defaultCurrency: 'CNY' })
    const bond = makeAsset({
      id: 'asset-bond',
      symbol: '511010',
      market: 'CN_ETF',
      assetClass: 'fixed_income',
      name: '国债ETF',
      currency: 'CNY',
      accountId: acc.id
    })

    // Standalone bank cash interest: +¥50.00 (no asset)
    applyPlan(
      store,
      buildTradeEventPlan({
        input: {
          eventType: 'INTEREST',
          eventDate: '2026-03-21',
          accountId: acc.id,
          linkCashAccount: true,
          grossAmountMinor: toMinorUnits(50, 'CNY'),
          currency: 'CNY',
          note: '活期季度结息'
        },
        sourceAccount: acc,
        baseCurrency: 'CNY',
        seqInDay: 1,
        idGenerator: idGen
      })
    )

    // Asset-linked bond coupon interest: gross ¥120.00, tax ¥20.00 -> net +¥100.00
    applyPlan(
      store,
      buildTradeEventPlan({
        input: {
          eventType: 'INTEREST',
          eventDate: '2026-04-15',
          accountId: acc.id,
          assetId: bond.id,
          linkCashAccount: true,
          grossAmountMinor: toMinorUnits(120, 'CNY'),
          taxMinor: toMinorUnits(20, 'CNY'),
          currency: 'CNY',
          note: '债券付息'
        },
        sourceAccount: acc,
        asset: bond,
        baseCurrency: 'CNY',
        seqInDay: 1,
        idGenerator: idGen
      })
    )

    const quotes = new Map<string, QuoteCacheRecord>([[bond.id, makeQuote(bond.id, 100, 'CNY')]])
    const fxMap = new Map<string, number>()
    const positions = computeAssetPositions(
      [bond],
      store.events,
      store.positionEntries,
      store.calibrationEntries,
      quotes,
      fxMap,
      'CNY',
      { accounts: [acc] }
    )
    const cashBalances = computeAllCashAccountBalances(
      [acc],
      store.events,
      store.cashCheckpoints,
      store.cashEntries
    )

    // Cash received: ¥50 standalone + ¥100 net bond interest = ¥150.00
    expect(cashBalances[0].totalMinor).toBe(toMinorUnits(150, 'CNY'))

    // Bond position interest attribution: gross ¥120 - tax ¥20 = net ¥100
    expect(positions[0].interestBaseMinor).toBe(toMinorUnits(120, 'CNY'))
    expect(positions[0].uncapitalizedFeeBaseMinor).toBe(toMinorUnits(20, 'CNY'))
    expect(positions[0].totalNetPnlBaseMinor).toBe(toMinorUnits(100, 'CNY'))

    // Portfolio summary includes standalone cash interest without double-counting bond interest
    const summary = computePortfolioSummary(
      'investment',
      'ALL',
      positions,
      cashBalances,
      0,
      0,
      fxMap,
      'CNY',
      'CNY',
      {
        asOf: '2026-06-01',
        events: store.events,
        positionEntries: store.positionEntries,
        cashEntries: store.cashEntries
      }
    )
    expect(summary.attribution.interestBaseMinor).toBe(toMinorUnits(170, 'CNY')) // 120 + 50
    expect(summary.attribution.uncapitalizedFeeBaseMinor).toBe(toMinorUnits(20, 'CNY'))
    expect(summary.attribution.totalNetPnlBaseMinor).toBe(toMinorUnits(150, 'CNY'))
    expect(
      summary.attribution.pricePnlBaseMinor +
        summary.attribution.fxPnlBaseMinor +
        summary.attribution.dividendBaseMinor +
        (summary.attribution.interestBaseMinor ?? 0) -
        summary.attribution.uncapitalizedFeeBaseMinor
    ).toBe(summary.attribution.totalNetPnlBaseMinor)
  })

  it('DRIP strictly reinvests net after tax & fee and rejects tax+fee >= gross', () => {
    const idGen = makeIdGen('drip')
    const acc = makeAccount({ id: 'acc-us', defaultCurrency: 'USD' })
    const etf = makeAsset({ id: 'asset-schd', symbol: 'SCHD', accountId: acc.id })

    // Gross $100, tax $10, reinvestment fee $1 -> share principal reinvested = $89, cash delta = 0
    const dripPlan = buildTradeEventPlan({
      input: {
        eventType: 'DRIP',
        eventDate: '2026-03-25',
        accountId: acc.id,
        assetId: etf.id,
        linkCashAccount: true,
        quantityScaled: toScaledQty(8.9),
        unitPriceScaled: toScaledPrice(10),
        grossAmountMinor: toMinorUnits(100, 'USD'),
        taxMinor: toMinorUnits(10, 'USD'),
        feeMinor: toMinorUnits(1, 'USD'),
        currency: 'USD',
        txFxRateMicros: toFxMicros(7.0)
      },
      sourceAccount: acc,
      asset: etf,
      baseCurrency: 'CNY',
      seqInDay: 1,
      idGenerator: idGen
    })

    expect(dripPlan.events).toHaveLength(2)
    expect(dripPlan.positionEntries[0].grossAmountMinor).toBe(toMinorUnits(100, 'USD'))
    expect(dripPlan.positionEntries[0].taxMinor).toBe(toMinorUnits(10, 'USD'))
    // Reinvested share principal is strictly gross - tax - fee = $89
    expect(dripPlan.positionEntries[1].grossAmountMinor).toBe(toMinorUnits(89, 'USD'))
    expect(dripPlan.positionEntries[1].feeMinor).toBe(toMinorUnits(1, 'USD'))
    expect(dripPlan.cashEntries[0].amountDeltaMinor + dripPlan.cashEntries[1].amountDeltaMinor).toBe(0)

    // Reject DRIP when tax + fee consumes 100% of gross
    expect(() =>
      buildTradeEventPlan({
        input: {
          eventType: 'DRIP',
          eventDate: '2026-03-25',
          accountId: acc.id,
          assetId: etf.id,
          linkCashAccount: true,
          quantityScaled: toScaledQty(1),
          unitPriceScaled: toScaledPrice(10),
          grossAmountMinor: toMinorUnits(10, 'USD'),
          taxMinor: toMinorUnits(9, 'USD'),
          feeMinor: toMinorUnits(1, 'USD'),
          currency: 'USD',
          txFxRateMicros: toFxMicros(7.0)
        },
        sourceAccount: acc,
        asset: etf,
        baseCurrency: 'CNY',
        seqInDay: 2,
        idGenerator: idGen
      })
    ).toThrow(/DRIP/)
  })

  it('Income Calendar & YoC: excludes special dividends, scales forward by remaining qty, sets closed position forecast = null, and never adds forecasts to cash', () => {
    const idGen = makeIdGen('inc')
    const store = createStore()
    const acc = makeAccount({ id: 'acc-cny', defaultCurrency: 'CNY' })
    const openStock = makeAsset({
      id: 'asset-open',
      symbol: '601398',
      market: 'CN_A',
      assetClass: 'equity_cn',
      name: '工商银行',
      currency: 'CNY',
      accountId: acc.id
    })
    const closedStock = makeAsset({
      id: 'asset-closed',
      symbol: '600036',
      market: 'CN_A',
      assetClass: 'equity_cn',
      name: '招商银行',
      currency: 'CNY',
      accountId: acc.id
    })

    // Deposit ¥20,000
    applyPlan(
      store,
      buildTradeEventPlan({
        input: {
          eventType: 'DEPOSIT',
          eventDate: '2025-01-01',
          accountId: acc.id,
          linkCashAccount: true,
          grossAmountMinor: toMinorUnits(20000, 'CNY'),
          currency: 'CNY'
        },
        sourceAccount: acc,
        baseCurrency: 'CNY',
        seqInDay: 1,
        idGenerator: idGen
      })
    )

    // Buy 100 shares of openStock @ ¥100 = ¥10,000
    applyPlan(
      store,
      buildTradeEventPlan({
        input: {
          eventType: 'BUY',
          eventDate: '2025-01-10',
          accountId: acc.id,
          assetId: openStock.id,
          linkCashAccount: true,
          quantityScaled: toScaledQty(100),
          unitPriceScaled: toScaledPrice(100),
          grossAmountMinor: toMinorUnits(10000, 'CNY'),
          currency: 'CNY'
        },
        sourceAccount: acc,
        asset: openStock,
        baseCurrency: 'CNY',
        seqInDay: 1,
        idGenerator: idGen
      })
    )

    // Buy 50 shares of closedStock @ ¥100 = ¥5,000
    applyPlan(
      store,
      buildTradeEventPlan({
        input: {
          eventType: 'BUY',
          eventDate: '2025-01-10',
          accountId: acc.id,
          assetId: closedStock.id,
          linkCashAccount: true,
          quantityScaled: toScaledQty(50),
          unitPriceScaled: toScaledPrice(100),
          grossAmountMinor: toMinorUnits(5000, 'CNY'),
          currency: 'CNY'
        },
        sourceAccount: acc,
        asset: closedStock,
        baseCurrency: 'CNY',
        seqInDay: 2,
        idGenerator: idGen
      })
    )

    // openStock: 2 regular semi-annual dividends of ¥2.00/share (¥200 each on 100 shares, 10% tax -> net ¥180 each)
    applyPlan(
      store,
      buildTradeEventPlan({
        input: {
          eventType: 'DIVIDEND',
          eventDate: '2025-09-15',
          accountId: acc.id,
          assetId: openStock.id,
          linkCashAccount: true,
          grossAmountMinor: toMinorUnits(200, 'CNY'),
          taxMinor: toMinorUnits(20, 'CNY'),
          currency: 'CNY'
        },
        sourceAccount: acc,
        asset: openStock,
        baseCurrency: 'CNY',
        seqInDay: 1,
        idGenerator: idGen
      })
    )
    applyPlan(
      store,
      buildTradeEventPlan({
        input: {
          eventType: 'DIVIDEND',
          eventDate: '2026-03-15',
          accountId: acc.id,
          assetId: openStock.id,
          linkCashAccount: true,
          grossAmountMinor: toMinorUnits(200, 'CNY'),
          taxMinor: toMinorUnits(20, 'CNY'),
          currency: 'CNY'
        },
        sourceAccount: acc,
        asset: openStock,
        baseCurrency: 'CNY',
        seqInDay: 1,
        idGenerator: idGen
      })
    )

    // openStock: HUGE special dividend of ¥1,000 (MUST be excluded from YoC & forward estimate!)
    applyPlan(
      store,
      buildTradeEventPlan({
        input: {
          eventType: 'DIVIDEND',
          eventDate: '2026-04-01',
          accountId: acc.id,
          assetId: openStock.id,
          linkCashAccount: true,
          grossAmountMinor: toMinorUnits(1000, 'CNY'),
          taxMinor: 0,
          currency: 'CNY',
          isSpecialDistribution: true,
          note: '特别分红'
        },
        sourceAccount: acc,
        asset: openStock,
        baseCurrency: 'CNY',
        seqInDay: 1,
        idGenerator: idGen
      })
    )

    // Sell HALF of openStock (50 of 100 shares) -> remaining qty = 50!
    applyPlan(
      store,
      buildTradeEventPlan({
        input: {
          eventType: 'SELL',
          eventDate: '2026-05-01',
          accountId: acc.id,
          assetId: openStock.id,
          linkCashAccount: true,
          quantityScaled: toScaledQty(50),
          unitPriceScaled: toScaledPrice(100),
          grossAmountMinor: toMinorUnits(5000, 'CNY'),
          currency: 'CNY'
        },
        sourceAccount: acc,
        asset: openStock,
        baseCurrency: 'CNY',
        seqInDay: 1,
        idGenerator: idGen
      })
    )

    // closedStock receives regular dividend ¥150, then is FULLY SOLD (remaining qty = 0)
    applyPlan(
      store,
      buildTradeEventPlan({
        input: {
          eventType: 'DIVIDEND',
          eventDate: '2025-10-10',
          accountId: acc.id,
          assetId: closedStock.id,
          linkCashAccount: true,
          grossAmountMinor: toMinorUnits(150, 'CNY'),
          taxMinor: 0,
          currency: 'CNY'
        },
        sourceAccount: acc,
        asset: closedStock,
        baseCurrency: 'CNY',
        seqInDay: 1,
        idGenerator: idGen
      })
    )
    applyPlan(
      store,
      buildTradeEventPlan({
        input: {
          eventType: 'SELL',
          eventDate: '2026-02-01',
          accountId: acc.id,
          assetId: closedStock.id,
          linkCashAccount: true,
          quantityScaled: toScaledQty(50),
          unitPriceScaled: toScaledPrice(100),
          grossAmountMinor: toMinorUnits(5000, 'CNY'),
          currency: 'CNY'
        },
        sourceAccount: acc,
        asset: closedStock,
        baseCurrency: 'CNY',
        seqInDay: 1,
        idGenerator: idGen
      })
    )

    const quotes = new Map<string, QuoteCacheRecord>([
      [openStock.id, makeQuote(openStock.id, 100, 'CNY')],
      [closedStock.id, makeQuote(closedStock.id, 100, 'CNY')]
    ])
    const fxMap = new Map<string, number>()
    const positions = computeAssetPositions(
      [openStock, closedStock],
      store.events,
      store.positionEntries,
      store.calibrationEntries,
      quotes,
      fxMap,
      'CNY',
      { accounts: [acc] }
    )

    const cashBeforeCalendar = computeCashAccountBalance(store.cashCheckpoints, store.cashEntries, {
      events: store.events,
      accountId: acc.id,
      currency: 'CNY'
    })

    // Announced payout for openStock in 2026-09 (should replace estimated entry in 2026-09!)
    const announcements: IncomeAnnouncementRecord[] = [
      {
        id: 'ann-1',
        assetId: openStock.id,
        instrumentId: null,
        kind: 'dividend',
        exDate: '2026-09-10',
        payDate: '2026-09-20',
        perUnitGrossScaled: toScaledPrice(2.2),
        estimatedTotalGrossMinor: toMinorUnits(110, 'CNY'),
        currency: 'CNY',
        isSpecial: false,
        source: 'manual',
        note: '中期派息公告',
        createdAt: '2026-06-10T00:00:00Z'
      }
    ]

    const calendar = computeIncomeCalendar({
      asOfDate: '2026-06-15',
      baseCurrency: 'CNY',
      assets: [openStock, closedStock],
      positions,
      events: store.events,
      positionEntries: store.positionEntries,
      cashEntries: store.cashEntries,
      announcements,
      fxMap
    })

    expect(calendar.months).toHaveLength(24)
    expect(calendar.forecastDisclaimer).toBe(INCOME_FORECAST_DISCLAIMER)
    expect(DIVIDEND_TAX_PRESETS.every((p) => p.disclaimer.includes('对账单实扣决定账本'))).toBe(true)

    // Total received 12m includes openStock regular (180 + 180) + special (1000) + closedStock (150) = ¥1,510
    expect(calendar.totalReceived12mBaseMinor).toBe(toMinorUnits(1510, 'CNY'))
    expect(calendar.totalTax12mBaseMinor).toBe(toMinorUnits(40, 'CNY'))

    const openYoc = calendar.yocSummaries.find((y) => y.assetId === openStock.id)!
    // Special ¥1,000 is strictly excluded from TTM regular!
    expect(openYoc.ttmRegularGrossMinor).toBe(toMinorUnits(400, 'CNY'))
    expect(openYoc.ttmRegularNetMinor).toBe(toMinorUnits(360, 'CNY'))
    // Remaining qty is 50 (half of 100), so forward12mGross = 50 * (2.00 + 2.00) = ¥200 (NOT ¥400, NOT ¥1,400!)
    expect(openYoc.forward12mGrossMinor).toBe(toMinorUnits(200, 'CNY'))
    // Effective historical tax rate = 40/400 = 10%, so forward12mNet = ¥180
    expect(openYoc.forward12mNetMinor).toBe(toMinorUnits(180, 'CNY'))
    expect(openYoc.confidence).toBe('high')

    // Closed position MUST have null forward forecast and ZERO estimated calendar entries
    const closedYoc = calendar.yocSummaries.find((y) => y.assetId === closedStock.id)!
    expect(closedYoc.forward12mGrossMinor).toBeNull()
    expect(closedYoc.forward12mNetMinor).toBeNull()
    expect(closedYoc.confidence).toBe('none')
    expect(calendar.entries.filter((e) => e.assetId === closedStock.id && e.status === 'estimated')).toHaveLength(0)

    // 2026-09 should have ONLY the announced payout (50 * 2.20 = ¥110 gross, 10% tax -> ¥99 net), NOT a duplicate estimated entry
    const sepEntries = calendar.entries.filter((e) => e.monthKey === '2026-09')
    expect(sepEntries).toHaveLength(1)
    expect(sepEntries[0].status).toBe('announced')
    expect(sepEntries[0].netMinor).toBe(toMinorUnits(99, 'CNY'))

    // 2027-03 should have the estimated entry (¥100 gross, 10% tax -> ¥90 net)
    const mar27Entries = calendar.entries.filter((e) => e.monthKey === '2027-03')
    expect(mar27Entries).toHaveLength(1)
    expect(mar27Entries[0].status).toBe('estimated')
    expect(mar27Entries[0].netMinor).toBe(toMinorUnits(90, 'CNY'))

    // Forecast NEVER alters cash balance or investable cash
    const cashAfterCalendar = computeCashAccountBalance(store.cashCheckpoints, store.cashEntries, {
      events: store.events,
      accountId: acc.id,
      currency: 'CNY'
    })
    expect(cashAfterCalendar.totalMinor).toBe(cashBeforeCalendar.totalMinor)
    expect(store.cashEntries.every((c) => c.eventId !== 'ann-1')).toBe(true)
  })
})
