import { describe, expect, it } from 'vitest'
import type {
  AccountRecord,
  AssetRecord,
  CalibrationEntryRecord,
  CashCheckpointRecord,
  CashEntryRecord,
  FxRateRecord,
  LedgerEventRecord,
  PositionEntryRecord,
  QuoteCacheRecord
} from '@shared/types/domain'
import { ALL_GROUP_SCOPE_KEY } from '@shared/types/domain'
import {
  FX_SCALE,
  MoneyMathError,
  OVERSELL_ERROR,
  toFxMicros,
  toMinorUnits,
  toScaledPrice,
  toScaledQty
} from '@shared/engine/money'
import {
  buildCalibrationEventPlan,
  buildCashCheckpointPlan,
  buildConfirmPendingFundPlan,
  buildReversalPlan,
  buildTradeEventPlan,
  classifyExternalCashflow,
  computeAllCashAccountBalances,
  computeCashAccountBalance,
  extractExternalCashflows
} from '@shared/engine/ledger'
import {
  computeAssetPositions,
  computePortfolioSummary,
  computeStandaloneAccountFeeBaseMinor
} from '@shared/engine/accounting'
import { computeForwardTwrSeries } from '@shared/engine/returns'

// ---------------------------------------------------------------------------
// Test Fixtures
// ---------------------------------------------------------------------------

function makeAccount(overrides: Partial<AccountRecord> & { id: string }): AccountRecord {
  return {
    name: overrides.id,
    institution: 'TestBank',
    accountType: 'broker',
    defaultCurrency: 'CNY',
    isLiquidCash: true,
    includeInInvestment: true,
    groupId: 'group-a',
    notes: null,
    archived: false,
    ...overrides
  }
}

function makeAsset(
  overrides: Partial<AssetRecord> & { id: string; accountId: string }
): AssetRecord {
  return {
    symbol: overrides.id.toUpperCase(),
    market: 'CN_A',
    assetClass: 'equity_cn',
    name: overrides.id,
    currency: 'CNY',
    priceUnit: 'share',
    quoteMode: 'auto',
    trackingMode: 'ledger',
    lotSizeScaled: toScaledQty(100),
    allowFractional: false,
    minTradeMinor: 0,
    defaultFeeBps: 0,
    includeInInvestment: true,
    groupId: null,
    metadataJson: null,
    archived: false,
    ...overrides
  }
}

function makeQuote(
  assetId: string,
  price: number | string,
  currency: QuoteCacheRecord['currency'] = 'CNY',
  overrides?: Partial<QuoteCacheRecord>
): QuoteCacheRecord {
  return {
    assetId,
    officialPriceScaled: toScaledPrice(price),
    prevCloseScaled: null,
    changeBps: null,
    currency,
    priceUnit: 'share',
    quoteAt: '2026-01-10T15:00:00Z',
    fetchedAt: '2026-01-10T15:01:00Z',
    navDate: null,
    source: 'eastmoney',
    manualOverridePriceScaled: null,
    manualOverrideAt: null,
    ...overrides
  }
}

function makeIdGen(prefix = 'id'): () => string {
  let n = 0
  return () => `${prefix}-${++n}`
}

interface LedgerStore {
  events: LedgerEventRecord[]
  positionEntries: PositionEntryRecord[]
  cashEntries: CashEntryRecord[]
  cashCheckpoints: CashCheckpointRecord[]
  calibrationEntries: CalibrationEntryRecord[]
}

function createStore(): LedgerStore {
  return {
    events: [],
    positionEntries: [],
    cashEntries: [],
    cashCheckpoints: [],
    calibrationEntries: []
  }
}

function applyPlan(
  store: LedgerStore,
  plan: {
    events: LedgerEventRecord[]
    positionEntries: PositionEntryRecord[]
    cashEntries: CashEntryRecord[]
    cashCheckpoints: CashCheckpointRecord[]
    calibrationEntries: CalibrationEntryRecord[]
  }
): void {
  store.events.push(...plan.events)
  store.positionEntries.push(...plan.positionEntries)
  store.cashEntries.push(...plan.cashEntries)
  store.cashCheckpoints.push(...plan.cashCheckpoints)
  store.calibrationEntries.push(...plan.calibrationEntries)
}

// ---------------------------------------------------------------------------
// Spec V2.2 Acceptance Tests — Unified Ledger & Weighted-Average Accounting
// ---------------------------------------------------------------------------

describe('Unified Economic Event Ledger & Weighted-Average Accounting (Spec V2.2)', () => {
  it('Acceptance #1: Cash 10,000 -> BUY 3,000 + fee 5 (linked cash) => cash 6,995, net worth 9,995; calibrating to 6,995 keeps both unchanged with 0 discrepancy', () => {
    const idGen = makeIdGen('acc1')
    const store = createStore()
    const brokerAcc = makeAccount({ id: 'acc-broker', groupId: 'group-a', defaultCurrency: 'CNY' })
    const stock = makeAsset({ id: 'asset-600519', accountId: brokerAcc.id, symbol: '600519' })

    // 1. Deposit 10,000 CNY
    const depPlan = buildTradeEventPlan({
      input: {
        eventType: 'DEPOSIT',
        eventDate: '2026-01-01',
        accountId: brokerAcc.id,
        linkCashAccount: true,
        grossAmountMinor: toMinorUnits(10000, 'CNY'),
        currency: 'CNY'
      },
      sourceAccount: brokerAcc,
      cashAccount: brokerAcc,
      baseCurrency: 'CNY',
      seqInDay: 1,
      idGenerator: idGen,
      nowIso: '2026-01-01T10:00:00Z'
    })
    applyPlan(store, depPlan)

    // 2. BUY 300 shares @ 10.00 = 3,000 + fee 5 (linked cash)
    const buyPlan = buildTradeEventPlan({
      input: {
        eventType: 'BUY',
        eventDate: '2026-01-02',
        accountId: brokerAcc.id,
        assetId: stock.id,
        cashAccountId: brokerAcc.id,
        linkCashAccount: true,
        quantityScaled: toScaledQty(300),
        unitPriceScaled: toScaledPrice(10),
        grossAmountMinor: toMinorUnits(3000, 'CNY'),
        feeMinor: toMinorUnits(5, 'CNY'),
        currency: 'CNY'
      },
      sourceAccount: brokerAcc,
      cashAccount: brokerAcc,
      asset: stock,
      baseCurrency: 'CNY',
      seqInDay: 1,
      idGenerator: idGen,
      nowIso: '2026-01-02T10:00:00Z'
    })
    applyPlan(store, buyPlan)

    // Check balances BEFORE bank calibration
    const cashBefore = computeCashAccountBalance(store.cashCheckpoints, store.cashEntries, {
      events: store.events,
      accountId: brokerAcc.id,
      currency: 'CNY'
    })
    expect(cashBefore.totalMinor).toBe(699500) // 6,995.00
    expect(cashBefore.availableMinor).toBe(699500)
    expect(cashBefore.reconciliationDiscrepancyMinor).toBe(0)

    const quotes = new Map<string, QuoteCacheRecord>([[stock.id, makeQuote(stock.id, 10, 'CNY')]])
    const fxMap = new Map<string, number>()

    const positionsBefore = computeAssetPositions(
      [stock],
      store.events,
      store.positionEntries,
      store.calibrationEntries,
      quotes,
      fxMap,
      'CNY',
      { accounts: [brokerAcc] }
    )
    expect(positionsBefore).toHaveLength(1)
    expect(positionsBefore[0].costBasisMinor).toBe(300500) // 3,005.00 capitalized cost
    expect(positionsBefore[0].marketValueMinor).toBe(300000) // 3,000.00 market value
    expect(positionsBefore[0].pricePnlBaseMinor).toBe(-500)
    expect(positionsBefore[0].uncapitalizedFeeBaseMinor).toBe(0)
    expect(positionsBefore[0].totalNetPnlBaseMinor).toBe(-500)

    const allCashBefore = computeAllCashAccountBalances(
      [brokerAcc],
      store.events,
      store.cashCheckpoints,
      store.cashEntries
    )
    const summaryBefore = computePortfolioSummary(
      'net_worth',
      ALL_GROUP_SCOPE_KEY,
      positionsBefore,
      allCashBefore,
      0,
      0,
      fxMap,
      'CNY',
      'CNY'
    )
    expect(summaryBefore.cashTotalBaseMinor).toBe(699500)
    expect(summaryBefore.netWorthBaseMinor).toBe(999500) // 9,995.00

    // 3. Calibrate bank balance to 6,995.00
    const calPlan = buildCashCheckpointPlan({
      input: {
        accountId: brokerAcc.id,
        currency: 'CNY',
        observedDate: '2026-01-02',
        observedTotalBalanceMinor: toMinorUnits(6995, 'CNY'),
        frozenBalanceMinor: 0,
        note: 'Bank statement sync'
      },
      account: brokerAcc,
      seqInDay: 2,
      idGenerator: idGen,
      nowIso: '2026-01-02T18:00:00Z'
    })
    applyPlan(store, calPlan)

    const cashAfter = computeCashAccountBalance(store.cashCheckpoints, store.cashEntries, {
      events: store.events,
      accountId: brokerAcc.id,
      currency: 'CNY'
    })
    expect(cashAfter.totalMinor).toBe(699500)
    expect(cashAfter.availableMinor).toBe(699500)
    expect(cashAfter.reconciliationDiscrepancyMinor).toBe(0)

    const allCashAfter = computeAllCashAccountBalances(
      [brokerAcc],
      store.events,
      store.cashCheckpoints,
      store.cashEntries
    )
    const summaryAfter = computePortfolioSummary(
      'net_worth',
      ALL_GROUP_SCOPE_KEY,
      positionsBefore,
      allCashAfter,
      0,
      0,
      fxMap,
      'CNY',
      'CNY'
    )
    expect(summaryAfter.cashTotalBaseMinor).toBe(699500)
    expect(summaryAfter.netWorthBaseMinor).toBe(999500)
  })

  it('Acceptance #2: Backdated cash entry BEFORE latest checkpoint computes reconciliationDiscrepancyMinor without altering verified balance or faking return', () => {
    const idGen = makeIdGen('acc2')
    const store = createStore()
    const bankAcc = makeAccount({ id: 'acc-bank', groupId: 'group-a', defaultCurrency: 'CNY' })

    // Deposit 10,000 on Jan 1, calibrate to 10,000 on Jan 5
    applyPlan(
      store,
      buildTradeEventPlan({
        input: {
          eventType: 'DEPOSIT',
          eventDate: '2026-01-01',
          accountId: bankAcc.id,
          linkCashAccount: true,
          grossAmountMinor: toMinorUnits(10000, 'CNY'),
          currency: 'CNY'
        },
        sourceAccount: bankAcc,
        cashAccount: bankAcc,
        baseCurrency: 'CNY',
        seqInDay: 1,
        idGenerator: idGen,
        nowIso: '2026-01-01T09:00:00Z'
      })
    )

    applyPlan(
      store,
      buildCashCheckpointPlan({
        input: {
          accountId: bankAcc.id,
          currency: 'CNY',
          observedDate: '2026-01-05',
          observedTotalBalanceMinor: toMinorUnits(10000, 'CNY'),
          frozenBalanceMinor: 0
        },
        account: bankAcc,
        seqInDay: 1,
        idGenerator: idGen,
        nowIso: '2026-01-05T18:00:00Z'
      })
    )

    // Backdate a withdrawal of 200 on Jan 3 (STRICTLY BEFORE Jan 5 checkpoint)
    applyPlan(
      store,
      buildTradeEventPlan({
        input: {
          eventType: 'WITHDRAW',
          eventDate: '2026-01-03',
          accountId: bankAcc.id,
          linkCashAccount: true,
          grossAmountMinor: toMinorUnits(200, 'CNY'),
          currency: 'CNY'
        },
        sourceAccount: bankAcc,
        cashAccount: bankAcc,
        baseCurrency: 'CNY',
        seqInDay: 1,
        idGenerator: idGen,
        nowIso: '2026-01-08T10:00:00Z'
      })
    )

    const bal = computeCashAccountBalance(store.cashCheckpoints, store.cashEntries, {
      events: store.events,
      accountId: bankAcc.id,
      currency: 'CNY'
    })
    // Current verified balance MUST NOT be altered by backdated entry before checkpoint
    expect(bal.totalMinor).toBe(1000000)
    expect(bal.availableMinor).toBe(1000000)
    // Observed (10,000) - Ledger Sum up to checkpoint (9,800) = +200.00 (+20,000 minor)
    expect(bal.reconciliationDiscrepancyMinor).toBe(20000)

    // And portfolio summary attribution must NOT fabricate fake return from the backdated cash discrepancy
    const summary = computePortfolioSummary(
      'investment',
      ALL_GROUP_SCOPE_KEY,
      [],
      computeAllCashAccountBalances([bankAcc], store.events, store.cashCheckpoints, store.cashEntries),
      0,
      0,
      new Map(),
      'CNY',
      'CNY'
    )
    expect(summary.netWorthBaseMinor).toBe(1000000)
    expect(summary.attribution.totalNetPnlBaseMinor).toBe(0)
  })

  it('Acceptance #3: Cash checkpoint observed_total_balance_minor = 1000, frozen_balance_minor = 600 => availableMinor = 400', () => {
    const idGen = makeIdGen('acc3')
    const bankAcc = makeAccount({ id: 'acc-bank', defaultCurrency: 'CNY' })
    const plan = buildCashCheckpointPlan({
      input: {
        accountId: bankAcc.id,
        currency: 'CNY',
        observedDate: '2026-01-10',
        observedTotalBalanceMinor: 1000,
        frozenBalanceMinor: 600
      },
      account: bankAcc,
      seqInDay: 1,
      idGenerator: idGen
    })

    const bal = computeCashAccountBalance(plan.cashCheckpoints, plan.cashEntries, {
      events: plan.events,
      accountId: bankAcc.id,
      currency: 'CNY'
    })
    expect(bal.totalMinor).toBe(1000)
    expect(bal.frozenMinor).toBe(600)
    expect(bal.availableMinor).toBe(400)
    expect(bal.reconciliationDiscrepancyMinor).toBe(0)
  })

  it('Acceptance #4: Portfolio cash 100 -> same-group fixed deposit 100 (CONTRIBUTION) => portfolio value stays 100, external CF = 0', () => {
    const idGen = makeIdGen('acc4')
    const store = createStore()
    const bankAcc = makeAccount({
      id: 'acc-cash-a',
      groupId: 'group-a',
      includeInInvestment: true,
      defaultCurrency: 'CNY'
    })
    const fixedDeposit = makeAsset({
      id: 'asset-fd-a',
      accountId: bankAcc.id,
      groupId: 'group-a',
      market: 'CASH_FI',
      assetClass: 'fixed_income',
      priceUnit: 'fiat',
      quoteMode: 'manual',
      trackingMode: 'calibration',
      includeInInvestment: true,
      currency: 'CNY'
    })

    // Seed 100.00 cash in Group A
    applyPlan(
      store,
      buildTradeEventPlan({
        input: {
          eventType: 'DEPOSIT',
          eventDate: '2026-01-01',
          accountId: bankAcc.id,
          linkCashAccount: true,
          grossAmountMinor: toMinorUnits(100, 'CNY'),
          currency: 'CNY'
        },
        sourceAccount: bankAcc,
        cashAccount: bankAcc,
        baseCurrency: 'CNY',
        seqInDay: 1,
        idGenerator: idGen
      })
    )

    // Transfer 100.00 from Group A cash into same-group fixed deposit
    const contribPlan = buildCalibrationEventPlan({
      input: {
        assetId: fixedDeposit.id,
        entryKind: 'CONTRIBUTION',
        observedDate: '2026-01-02',
        observedBalanceMinor: toMinorUnits(100, 'CNY'),
        principalCostMinor: toMinorUnits(100, 'CNY'),
        flowAmountMinor: toMinorUnits(100, 'CNY'),
        linkedCashAccountId: bankAcc.id
      },
      asset: fixedDeposit,
      assetAccount: bankAcc,
      linkedCashAccount: bankAcc,
      baseCurrency: 'CNY',
      seqInDay: 1,
      idGenerator: idGen
    })
    applyPlan(store, contribPlan)

    // External CF of the CONTRIBUTION event within Group A investment scope MUST be 0
    const contribCfs = classifyExternalCashflow(
      contribPlan.events[0],
      contribPlan.positionEntries,
      contribPlan.cashEntries,
      { scope: 'investment', groupScopeKey: 'group-a' },
      {
        calibrationEntries: contribPlan.calibrationEntries,
        assetsById: new Map([[fixedDeposit.id, fixedDeposit]]),
        accountsById: new Map([[bankAcc.id, bankAcc]]),
        baseCurrency: 'CNY'
      }
    )
    expect(contribCfs).toEqual([])

    const positions = computeAssetPositions(
      [fixedDeposit],
      store.events,
      store.positionEntries,
      store.calibrationEntries,
      new Map(),
      new Map(),
      'CNY',
      { accounts: [bankAcc] }
    )
    const cashBalances = computeAllCashAccountBalances(
      [bankAcc],
      store.events,
      store.cashCheckpoints,
      store.cashEntries
    )
    expect(cashBalances[0].totalMinor).toBe(0)
    expect(positions[0].marketValueBaseMinor).toBe(10000)

    const summary = computePortfolioSummary(
      'investment',
      'group-a',
      positions,
      cashBalances,
      0,
      0,
      new Map(),
      'CNY',
      'CNY'
    )
    expect(summary.totalAssetsBaseMinor).toBe(10000)
    expect(summary.netWorthBaseMinor).toBe(10000)
  })

  it('Acceptance #6: DRIP splits into cash dividend + same-amount BUY and preserves exact accounting identity with zero double-counting', () => {
    const idGen = makeIdGen('acc6')
    const store = createStore()
    const brokerAcc = makeAccount({ id: 'acc-us', groupId: 'group-a', defaultCurrency: 'USD' })
    const etf = makeAsset({
      id: 'asset-voo',
      accountId: brokerAcc.id,
      market: 'US',
      assetClass: 'equity_us',
      currency: 'USD',
      allowFractional: true,
      lotSizeScaled: 1
    })

    // Initial deposit $100 @ 7.00 -> BUY 10 shares @ $10.00
    applyPlan(
      store,
      buildTradeEventPlan({
        input: {
          eventType: 'DEPOSIT',
          eventDate: '2025-01-01',
          accountId: brokerAcc.id,
          linkCashAccount: true,
          grossAmountMinor: toMinorUnits(100, 'USD'),
          currency: 'USD',
          txFxRateMicros: toFxMicros(7.0)
        },
        sourceAccount: brokerAcc,
        cashAccount: brokerAcc,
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
          eventDate: '2025-01-01',
          accountId: brokerAcc.id,
          assetId: etf.id,
          cashAccountId: brokerAcc.id,
          linkCashAccount: true,
          quantityScaled: toScaledQty(10),
          unitPriceScaled: toScaledPrice(10),
          grossAmountMinor: toMinorUnits(100, 'USD'),
          currency: 'USD',
          txFxRateMicros: toFxMicros(7.0)
        },
        sourceAccount: brokerAcc,
        cashAccount: brokerAcc,
        asset: etf,
        baseCurrency: 'CNY',
        seqInDay: 2,
        idGenerator: idGen
      })
    )

    // DRIP: $5.00 dividend reinvested at $10.00 -> +0.5 shares, FX 7.00
    const dripPlan = buildTradeEventPlan({
      input: {
        eventType: 'DRIP',
        eventDate: '2025-07-01',
        accountId: brokerAcc.id,
        assetId: etf.id,
        cashAccountId: brokerAcc.id,
        linkCashAccount: true,
        quantityScaled: toScaledQty(0.5),
        unitPriceScaled: toScaledPrice(10),
        grossAmountMinor: toMinorUnits(5, 'USD'),
        feeMinor: 0,
        taxMinor: 0,
        currency: 'USD',
        txFxRateMicros: toFxMicros(7.0)
      },
      sourceAccount: brokerAcc,
      cashAccount: brokerAcc,
      asset: etf,
      baseCurrency: 'CNY',
      seqInDay: 1,
      idGenerator: idGen
    })

    // Verify atomic split: 1 DIVIDEND event + 1 BUY event with matching transferPairId
    expect(dripPlan.events).toHaveLength(2)
    expect(dripPlan.events[0].eventType).toBe('DIVIDEND')
    expect(dripPlan.events[1].eventType).toBe('BUY')
    expect(dripPlan.events[0].transferPairId).toBeTruthy()
    expect(dripPlan.events[0].transferPairId).toBe(dripPlan.events[1].transferPairId)
    expect(dripPlan.cashEntries).toHaveLength(2)
    expect(dripPlan.cashEntries[0].amountDeltaMinor + dripPlan.cashEntries[1].amountDeltaMinor).toBe(0)

    applyPlan(store, dripPlan)

    // External cashflow of DRIP pair inside investment scope is ZERO
    const allExternalCfs = extractExternalCashflows(
      store.events,
      store.positionEntries,
      store.cashEntries,
      { scope: 'investment', groupScopeKey: 'group-a' }
    )
    // Only the initial deposit of $100 (70,000 fen) should be an external flow
    expect(allExternalCfs).toHaveLength(1)
    expect(allExternalCfs[0].amountBaseMinor).toBe(70000)

    // Mark to market at $12.00 and USD/CNY = 7.20
    const quotes = new Map<string, QuoteCacheRecord>([[etf.id, makeQuote(etf.id, 12, 'USD')]])
    const fxMap = new Map<string, number>([['USD/CNY', toFxMicros(7.2)]])

    const positions = computeAssetPositions(
      [etf],
      store.events,
      store.positionEntries,
      store.calibrationEntries,
      quotes,
      fxMap,
      'CNY',
      { accounts: [brokerAcc] }
    )
    const pos = positions[0]
    expect(pos.quantityScaled).toBe(toScaledQty(10.5))
    expect(pos.costBasisMinor).toBe(10500) // $105.00
    expect(pos.marketValueMinor).toBe(12600) // 10.5 * $12 = $126.00
    expect(pos.marketValueBaseMinor).toBe(90720) // 126 * 7.20 = ¥907.20
    expect(pos.dividendBaseMinor).toBe(3500) // $5 * 7.00 = ¥35.00

    // Exact Spec V2.2 accounting identity:
    // pricePnl + fxPnl + dividend - uncapitalizedFee === totalNetPnl
    expect(
      pos.pricePnlBaseMinor +
        pos.fxPnlBaseMinor +
        pos.dividendBaseMinor -
        pos.uncapitalizedFeeBaseMinor
    ).toBe(pos.totalNetPnlBaseMinor)
    // Economic profit check: Ending ¥907.20 - External Deposit ¥700.00 = +¥207.20 (+20,720 fen)
    expect(pos.totalNetPnlBaseMinor).toBe(90720 - 70000)
  })

  it('Acceptance #7: TRANSFER_INTERNAL between Group A & B carries cost basis, realizedPnl === 0, family net CF === 0', () => {
    const idGen = makeIdGen('acc7')
    const store = createStore()
    const accA = makeAccount({ id: 'acc-a', groupId: 'group-a', includeInInvestment: true })
    const accB = makeAccount({ id: 'acc-b', groupId: 'group-b', includeInInvestment: true })
    const assetA = makeAsset({ id: 'asset-a', accountId: accA.id, groupId: 'group-a', symbol: '510300' })
    const assetB = makeAsset({ id: 'asset-b', accountId: accB.id, groupId: 'group-b', symbol: '510300' })

    // Group A deposits 10,000 and buys 1000 shares @ 10.00
    applyPlan(
      store,
      buildTradeEventPlan({
        input: {
          eventType: 'DEPOSIT',
          eventDate: '2026-01-01',
          accountId: accA.id,
          linkCashAccount: true,
          grossAmountMinor: toMinorUnits(10000, 'CNY'),
          currency: 'CNY'
        },
        sourceAccount: accA,
        cashAccount: accA,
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
          eventDate: '2026-01-01',
          accountId: accA.id,
          assetId: assetA.id,
          cashAccountId: accA.id,
          linkCashAccount: true,
          quantityScaled: toScaledQty(1000),
          unitPriceScaled: toScaledPrice(10),
          grossAmountMinor: toMinorUnits(10000, 'CNY'),
          currency: 'CNY'
        },
        sourceAccount: accA,
        cashAccount: accA,
        asset: assetA,
        baseCurrency: 'CNY',
        seqInDay: 2,
        idGenerator: idGen
      })
    )

    // Transfer all 1000 shares from Group A -> Group B on Jan 15 at fair value 12.00 (12,000 CNY)
    const transferPlan = buildTradeEventPlan({
      input: {
        eventType: 'TRANSFER_INTERNAL',
        eventDate: '2026-01-15',
        accountId: accA.id,
        assetId: assetA.id,
        targetAccountId: accB.id,
        linkCashAccount: false,
        quantityScaled: toScaledQty(1000),
        unitPriceScaled: toScaledPrice(12),
        grossAmountMinor: toMinorUnits(12000, 'CNY'),
        currency: 'CNY'
      },
      sourceAccount: accA,
      targetAccount: accB,
      asset: assetA,
      targetAsset: assetB,
      currentPositionQtyScaled: toScaledQty(1000),
      currentPositionCostBasisMinor: toMinorUnits(10000, 'CNY'),
      baseCurrency: 'CNY',
      seqInDay: 1,
      idGenerator: idGen
    })
    applyPlan(store, transferPlan)

    const quotes = new Map<string, QuoteCacheRecord>([
      [assetA.id, makeQuote(assetA.id, 12, 'CNY')],
      [assetB.id, makeQuote(assetB.id, 12, 'CNY')]
    ])
    const positions = computeAssetPositions(
      [assetA, assetB],
      store.events,
      store.positionEntries,
      store.calibrationEntries,
      quotes,
      new Map(),
      'CNY',
      { accounts: [accA, accB] }
    )
    const posA = positions.find((p) => p.assetId === assetA.id)!
    const posB = positions.find((p) => p.assetId === assetB.id)!

    // Source Group A: 0 qty, 0 cost, 0 realized PnL
    expect(posA.quantityScaled).toBe(0)
    expect(posA.costBasisMinor).toBe(0)
    expect(posA.realizedPnlBaseMinor).toBe(0)
    expect(posA.totalNetPnlBaseMinor).toBe(0)

    // Target Group B: 1000 qty, carried historical cost 10,000, unrealized gain +2,000 at 12.00
    expect(posB.quantityScaled).toBe(toScaledQty(1000))
    expect(posB.costBasisMinor).toBe(1000000)
    expect(posB.costBasisBaseMinor).toBe(1000000)
    expect(posB.realizedPnlBaseMinor).toBe(0)
    expect(posB.unrealizedPnlBaseMinor).toBe(200000)

    // External CF checks on the TRANSFER_INTERNAL event:
    // Group A sees outflow -12,000; Group B sees inflow +12,000; Family / ALL sees 0!
    const cfGroupA = classifyExternalCashflow(
      transferPlan.events[0],
      transferPlan.positionEntries,
      transferPlan.cashEntries,
      { scope: 'investment', groupScopeKey: 'group-a' }
    )
    expect(cfGroupA).toHaveLength(1)
    expect(cfGroupA[0].amountBaseMinor).toBe(-1200000)
    expect(cfGroupA[0].direction).toBe('outflow')

    const cfGroupB = classifyExternalCashflow(
      transferPlan.events[0],
      transferPlan.positionEntries,
      transferPlan.cashEntries,
      { scope: 'investment', groupScopeKey: 'group-b' }
    )
    expect(cfGroupB).toHaveLength(1)
    expect(cfGroupB[0].amountBaseMinor).toBe(1200000)
    expect(cfGroupB[0].direction).toBe('inflow')

    const cfAllInv = classifyExternalCashflow(
      transferPlan.events[0],
      transferPlan.positionEntries,
      transferPlan.cashEntries,
      { scope: 'investment', groupScopeKey: ALL_GROUP_SCOPE_KEY }
    )
    expect(cfAllInv).toEqual([])

    const cfFamily = classifyExternalCashflow(
      transferPlan.events[0],
      transferPlan.positionEntries,
      transferPlan.cashEntries,
      { scope: 'net_worth', groupScopeKey: ALL_GROUP_SCOPE_KEY }
    )
    expect(cfFamily).toEqual([])
  })

  it('Acceptance #8: Pure cash historical replay invariance — Group A USD account pays $100 credit card then moves to Group B; historical replay still attributes -$100 to Group A', () => {
    const usdAcc = makeAccount({
      id: 'acc-usd',
      groupId: 'group-a',
      defaultCurrency: 'USD',
      includeInInvestment: true
    })

    // Frozen REPAYMENT event & cash entry created while account was in Group A
    const repayEvent: LedgerEventRecord = {
      id: 'ev-repay-1',
      eventType: 'REPAYMENT',
      eventDate: '2026-01-20',
      seqInDay: 1,
      reversesEventId: null,
      transferPairId: null,
      source: 'repayment',
      institutionCode: null,
      externalAccountRef: null,
      externalTxId: null,
      contentFingerprint: 'repay-usd-100',
      note: 'Credit card repayment $100',
      createdAt: '2026-01-20T10:00:00Z'
    }
    const repayCashEntry: CashEntryRecord = {
      id: 'ce-repay-1',
      eventId: repayEvent.id,
      accountId: usdAcc.id,
      groupIdSnapshot: usdAcc.groupId, // Frozen = 'group-a'
      includeInInvestmentSnapshot: usdAcc.includeInInvestment, // Frozen = true
      currency: 'USD',
      amountDeltaMinor: -toMinorUnits(100, 'USD'), // -$100.00
      txFxRateMicros: toFxMicros(7.0),
      baseAmountMinor: -toMinorUnits(700, 'CNY'), // -¥700.00 frozen
      settlementStatus: 'settled',
      entryRole: 'repayment'
    }

    // Next month: user reassigns acc-usd to Group B!
    usdAcc.groupId = 'group-b'

    // Replay Group A investment scope -> STILL attributes -$100 (-¥700) to Group A!
    const groupACfs = classifyExternalCashflow(repayEvent, [], [repayCashEntry], {
      scope: 'investment',
      groupScopeKey: 'group-a'
    })
    expect(groupACfs).toHaveLength(1)
    expect(groupACfs[0].amountBaseMinor).toBe(-70000)
    expect(groupACfs[0].direction).toBe('outflow')

    // Replay Group B investment scope -> ZERO attributed to Group B!
    const groupBCfs = classifyExternalCashflow(repayEvent, [], [repayCashEntry], {
      scope: 'investment',
      groupScopeKey: 'group-b'
    })
    expect(groupBCfs).toEqual([])

    // Replay ALL investment scope -> outflow -$100 (-¥700) leaving investment portfolio to pay household card
    const allInvCfs = classifyExternalCashflow(repayEvent, [], [repayCashEntry], {
      scope: 'investment',
      groupScopeKey: ALL_GROUP_SCOPE_KEY
    })
    expect(allInvCfs).toHaveLength(1)
    expect(allInvCfs[0].amountBaseMinor).toBe(-70000)

    // Replay ALL personal net worth scope (v1.3.0+): credit card liabilities are removed, so
    // REPAYMENT leaving an in-scope cash account is consistently an external outflow (-$100 / -¥700).
    const familyCfs = classifyExternalCashflow(repayEvent, [], [repayCashEntry], {
      scope: 'net_worth',
      groupScopeKey: ALL_GROUP_SCOPE_KEY
    })
    expect(familyCfs).toHaveLength(1)
    expect(familyCfs[0].amountBaseMinor).toBe(-70000)
    expect(familyCfs[0].direction).toBe('outflow')
  })

  it('Acceptance #10: FX attribution — hold $100 unchanged while USD/CNY moves 7.00 -> 7.20 => total CNY gain +¥20, pricePnlMinor = 0, fxPnlMinor = 2000', () => {
    const idGen = makeIdGen('acc10')
    const store = createStore()
    const usAcc = makeAccount({ id: 'acc-us', groupId: 'group-a', defaultCurrency: 'USD' })
    const stock = makeAsset({
      id: 'asset-aapl',
      accountId: usAcc.id,
      market: 'US',
      assetClass: 'equity_us',
      currency: 'USD'
    })

    applyPlan(
      store,
      buildTradeEventPlan({
        input: {
          eventType: 'OPENING_POSITION',
          eventDate: '2026-01-01',
          accountId: usAcc.id,
          assetId: stock.id,
          linkCashAccount: false,
          quantityScaled: toScaledQty(1),
          unitPriceScaled: toScaledPrice(100),
          grossAmountMinor: toMinorUnits(100, 'USD'),
          currency: 'USD',
          txFxRateMicros: toFxMicros(7.0)
        },
        sourceAccount: usAcc,
        asset: stock,
        baseCurrency: 'CNY',
        seqInDay: 1,
        idGenerator: idGen
      })
    )

    const quotes = new Map<string, QuoteCacheRecord>([[stock.id, makeQuote(stock.id, 100, 'USD')]])
    const fxMap = new Map<string, FxRateRecord>([
      [
        'USD/CNY',
        {
          pair: 'USD/CNY',
          rateMicros: toFxMicros(7.2),
          quoteAt: '2026-02-01T00:00:00Z',
          fetchedAt: '2026-02-01T00:00:00Z',
          source: 'eastmoney',
          manualOverrideMicros: null
        }
      ]
    ])

    const positions = computeAssetPositions(
      [stock],
      store.events,
      store.positionEntries,
      store.calibrationEntries,
      quotes,
      fxMap,
      'CNY',
      { accounts: [usAcc] }
    )
    const pos = positions[0]
    expect(pos.marketValueMinor).toBe(10000) // $100.00
    expect(pos.marketValueBaseMinor).toBe(72000) // ¥720.00
    expect(pos.costBasisBaseMinor).toBe(70000) // ¥700.00
    expect(pos.pricePnlBaseMinor).toBe(0)
    expect(pos.fxPnlBaseMinor).toBe(2000) // +¥20.00
    expect(pos.dividendBaseMinor).toBe(0)
    expect(pos.uncapitalizedFeeBaseMinor).toBe(0)
    expect(pos.totalNetPnlBaseMinor).toBe(2000)
    expect(
      pos.pricePnlBaseMinor +
        pos.fxPnlBaseMinor +
        pos.dividendBaseMinor -
        pos.uncapitalizedFeeBaseMinor
    ).toBe(pos.totalNetPnlBaseMinor)
  })

  it('Acceptance #11: OTC Fund FUND_SUBSCRIBE_PENDING keeps net worth unchanged until FUND_SUBSCRIBE_CONFIRM converts to official NAV shares', () => {
    const idGen = makeIdGen('acc11')
    const store = createStore()
    const fundAcc = makeAccount({
      id: 'acc-fund',
      accountType: 'fund_platform',
      groupId: 'group-a',
      defaultCurrency: 'CNY'
    })
    const otcFund = makeAsset({
      id: 'asset-110011',
      accountId: fundAcc.id,
      symbol: '110011',
      market: 'CN_OTC_FUND',
      assetClass: 'mutual_fund',
      priceUnit: 'unit_nav',
      allowFractional: true,
      lotSizeScaled: 1
    })

    // Seed ¥10,000 cash
    applyPlan(
      store,
      buildTradeEventPlan({
        input: {
          eventType: 'DEPOSIT',
          eventDate: '2026-01-01',
          accountId: fundAcc.id,
          linkCashAccount: true,
          grossAmountMinor: toMinorUnits(10000, 'CNY'),
          currency: 'CNY'
        },
        sourceAccount: fundAcc,
        cashAccount: fundAcc,
        baseCurrency: 'CNY',
        seqInDay: 1,
        idGenerator: idGen
      })
    )

    // Subscribe ¥1,000 pending
    const pendingPlan = buildTradeEventPlan({
      input: {
        eventType: 'FUND_SUBSCRIBE_PENDING',
        eventDate: '2026-01-02',
        accountId: fundAcc.id,
        assetId: otcFund.id,
        cashAccountId: fundAcc.id,
        linkCashAccount: true,
        grossAmountMinor: toMinorUnits(1000, 'CNY'),
        feeMinor: 0,
        currency: 'CNY'
      },
      sourceAccount: fundAcc,
      cashAccount: fundAcc,
      asset: otcFund,
      baseCurrency: 'CNY',
      seqInDay: 1,
      idGenerator: idGen
    })
    applyPlan(store, pendingPlan)

    // While pending (even with NO quote yet), cash is 9,000 + pending buy 1,000 => net worth UNCHANGED at 10,000!
    const posPending = computeAssetPositions(
      [otcFund],
      store.events,
      store.positionEntries,
      store.calibrationEntries,
      new Map(),
      new Map(),
      'CNY',
      { accounts: [fundAcc] }
    )
    expect(posPending[0].quantityScaled).toBe(0)
    expect(posPending[0].pendingBuyAmountMinor).toBe(100000)
    expect(posPending[0].marketValueBaseMinor).toBe(100000)
    expect(posPending[0].totalNetPnlBaseMinor).toBe(0)

    const cashPending = computeAllCashAccountBalances(
      [fundAcc],
      store.events,
      store.cashCheckpoints,
      store.cashEntries
    )
    expect(cashPending[0].totalMinor).toBe(900000)

    const summaryPending = computePortfolioSummary(
      'net_worth',
      ALL_GROUP_SCOPE_KEY,
      posPending,
      cashPending,
      0,
      0,
      new Map(),
      'CNY',
      'CNY'
    )
    expect(summaryPending.netWorthBaseMinor).toBe(1000000) // Unchanged ¥10,000!

    // Confirm subscription at official NAV ¥1.2500 -> 800.00000000 units
    const confirmPlan = buildConfirmPendingFundPlan({
      input: {
        pendingEventId: pendingPlan.events[0].id,
        confirmDate: '2026-01-03',
        officialNavScaled: toScaledPrice(1.25),
        confirmedUnitsScaled: toScaledQty(800),
        feeMinor: 0,
        status: 'confirmed'
      },
      pendingEvent: pendingPlan.events[0],
      pendingPositionEntry: pendingPlan.positionEntries[0],
      pendingCashEntry: pendingPlan.cashEntries[0],
      baseCurrency: 'CNY',
      seqInDay: 1,
      idGenerator: idGen
    })
    applyPlan(store, confirmPlan)

    // Official NAV updates to ¥1.30 on Jan 4
    const quotes = new Map<string, QuoteCacheRecord>([
      [
        otcFund.id,
        makeQuote(otcFund.id, 1.3, 'CNY', { priceUnit: 'unit_nav', navDate: '2026-01-04' })
      ]
    ])
    const posConfirmed = computeAssetPositions(
      [otcFund],
      store.events,
      store.positionEntries,
      store.calibrationEntries,
      quotes,
      new Map(),
      'CNY',
      { accounts: [fundAcc] }
    )
    expect(posConfirmed[0].pendingBuyAmountMinor).toBe(0)
    expect(posConfirmed[0].quantityScaled).toBe(toScaledQty(800))
    expect(posConfirmed[0].costBasisMinor).toBe(100000)
    expect(posConfirmed[0].marketValueMinor).toBe(104000) // 800 * 1.30 = 1,040.00
    expect(posConfirmed[0].pricePnlBaseMinor).toBe(4000)

    const summaryConfirmed = computePortfolioSummary(
      'net_worth',
      ALL_GROUP_SCOPE_KEY,
      posConfirmed,
      cashPending,
      0,
      0,
      new Map(),
      'CNY',
      'CNY'
    )
    expect(summaryConfirmed.netWorthBaseMinor).toBe(1004000) // 9,000 + 1,040 = 10,040!
  })

  it('Acceptance #12: Unlinked holding backfill requires explicit classification (OPENING_POSITION / LEGACY_MATCHED / TRANSFER_EXTERNAL) and creates zero Day-1 gain', () => {
    const idGen = makeIdGen('acc12')
    const brokerAcc = makeAccount({ id: 'acc-broker', groupId: 'group-a' })
    const stock = makeAsset({ id: 'asset-s', accountId: brokerAcc.id })

    // Unlinked BUY must be rejected!
    expect(() =>
      buildTradeEventPlan({
        input: {
          eventType: 'BUY',
          eventDate: '2026-01-01',
          accountId: brokerAcc.id,
          assetId: stock.id,
          linkCashAccount: false,
          quantityScaled: toScaledQty(10),
          unitPriceScaled: toScaledPrice(100),
          grossAmountMinor: toMinorUnits(1000, 'CNY'),
          currency: 'CNY'
        },
        sourceAccount: brokerAcc,
        asset: stock,
        baseCurrency: 'CNY',
        seqInDay: 1,
        idGenerator: idGen
      })
    ).toThrow()

    // Each of the 3 explicit backfill types produces external inflow = cost basis, 0 cash change, 0 Day-1 gain
    for (const eventType of ['OPENING_POSITION', 'LEGACY_MATCHED', 'TRANSFER_EXTERNAL'] as const) {
      const store = createStore()
      const plan = buildTradeEventPlan({
        input: {
          eventType,
          eventDate: '2026-01-01',
          accountId: brokerAcc.id,
          assetId: stock.id,
          linkCashAccount: false,
          quantityScaled: toScaledQty(10),
          unitPriceScaled: toScaledPrice(100),
          grossAmountMinor: toMinorUnits(1000, 'CNY'),
          costBasisOverrideMinor: toMinorUnits(1000, 'CNY'),
          currency: 'CNY'
        },
        sourceAccount: brokerAcc,
        asset: stock,
        baseCurrency: 'CNY',
        seqInDay: 1,
        idGenerator: idGen
      })
      expect(plan.cashEntries).toEqual([])
      applyPlan(store, plan)

      const cfs = extractExternalCashflows(
        store.events,
        store.positionEntries,
        store.cashEntries,
        { scope: 'investment', groupScopeKey: 'group-a' }
      )
      expect(cfs).toHaveLength(1)
      expect(cfs[0].amountBaseMinor).toBe(100000)
      expect(cfs[0].direction).toBe('inflow')

      const positions = computeAssetPositions(
        [stock],
        store.events,
        store.positionEntries,
        store.calibrationEntries,
        new Map([[stock.id, makeQuote(stock.id, 100, 'CNY')]]),
        new Map(),
        'CNY',
        { accounts: [brokerAcc] }
      )
      expect(positions[0].costBasisBaseMinor).toBe(100000)
      expect(positions[0].marketValueBaseMinor).toBe(100000)
      expect(positions[0].totalNetPnlBaseMinor).toBe(0)
    }
  })

  it('Full exit allocates final rounding tail cleanly (cost === 0), oversell throws OVERSELL_ERROR, and reversal restores prior cost basis cleanly', () => {
    const idGen = makeIdGen('edge')
    const store = createStore()
    const brokerAcc = makeAccount({ id: 'acc-b', groupId: 'group-a' })
    const stock = makeAsset({ id: 'asset-s', accountId: brokerAcc.id, allowFractional: true, lotSizeScaled: 1 })

    // Buy 3 shares for 100 minor (33.333... minor per share)
    applyPlan(
      store,
      buildTradeEventPlan({
        input: {
          eventType: 'OPENING_POSITION',
          eventDate: '2026-01-01',
          accountId: brokerAcc.id,
          assetId: stock.id,
          linkCashAccount: false,
          quantityScaled: toScaledQty(3),
          unitPriceScaled: toScaledPrice(0.333333),
          grossAmountMinor: 100,
          costBasisOverrideMinor: 100,
          currency: 'CNY'
        },
        sourceAccount: brokerAcc,
        asset: stock,
        baseCurrency: 'CNY',
        seqInDay: 1,
        idGenerator: idGen
      })
    )

    // Overselling 4 shares MUST throw explicit OVERSELL_ERROR
    expect(() =>
      buildTradeEventPlan({
        input: {
          eventType: 'SELL',
          eventDate: '2026-01-02',
          accountId: brokerAcc.id,
          assetId: stock.id,
          linkCashAccount: true,
          quantityScaled: toScaledQty(4),
          unitPriceScaled: toScaledPrice(1),
          grossAmountMinor: 400,
          currency: 'CNY'
        },
        sourceAccount: brokerAcc,
        cashAccount: brokerAcc,
        asset: stock,
        currentPositionQtyScaled: toScaledQty(3),
        baseCurrency: 'CNY',
        seqInDay: 1,
        idGenerator: idGen
      })
    ).toThrowError(MoneyMathError)

    try {
      buildTradeEventPlan({
        input: {
          eventType: 'SELL',
          eventDate: '2026-01-02',
          accountId: brokerAcc.id,
          assetId: stock.id,
          linkCashAccount: true,
          quantityScaled: toScaledQty(4),
          unitPriceScaled: toScaledPrice(1),
          grossAmountMinor: 400,
          currency: 'CNY'
        },
        sourceAccount: brokerAcc,
        cashAccount: brokerAcc,
        asset: stock,
        currentPositionQtyScaled: toScaledQty(3),
        baseCurrency: 'CNY',
        seqInDay: 1,
        idGenerator: idGen
      })
    } catch (err) {
      expect((err as MoneyMathError).code).toBe(OVERSELL_ERROR)
    }

    // Sell 1 share for 50 minor (cost removed = round(100 * 1/3) = 33)
    const sell1 = buildTradeEventPlan({
      input: {
        eventType: 'SELL',
        eventDate: '2026-01-02',
        accountId: brokerAcc.id,
        assetId: stock.id,
        cashAccountId: brokerAcc.id,
        linkCashAccount: true,
        quantityScaled: toScaledQty(1),
        unitPriceScaled: toScaledPrice(0.5),
        grossAmountMinor: 50,
        feeMinor: 2,
        currency: 'CNY'
      },
      sourceAccount: brokerAcc,
      cashAccount: brokerAcc,
      asset: stock,
      currentPositionQtyScaled: toScaledQty(3),
      baseCurrency: 'CNY',
      seqInDay: 1,
      idGenerator: idGen
    })
    applyPlan(store, sell1)

    // Sell 1 share for 50 minor (remaining cost 67 -> removed = round(67 * 1/2) = 34 Half-Even)
    applyPlan(
      store,
      buildTradeEventPlan({
        input: {
          eventType: 'SELL',
          eventDate: '2026-01-03',
          accountId: brokerAcc.id,
          assetId: stock.id,
          cashAccountId: brokerAcc.id,
          linkCashAccount: true,
          quantityScaled: toScaledQty(1),
          unitPriceScaled: toScaledPrice(0.5),
          grossAmountMinor: 50,
          feeMinor: 2,
          currency: 'CNY'
        },
        sourceAccount: brokerAcc,
        cashAccount: brokerAcc,
        asset: stock,
        currentPositionQtyScaled: toScaledQty(2),
        baseCurrency: 'CNY',
        seqInDay: 1,
        idGenerator: idGen
      })
    )

    // Final exit: sell last 1 share for 50 minor -> allocates exact remaining tail so costBasis === 0!
    applyPlan(
      store,
      buildTradeEventPlan({
        input: {
          eventType: 'SELL',
          eventDate: '2026-01-04',
          accountId: brokerAcc.id,
          assetId: stock.id,
          cashAccountId: brokerAcc.id,
          linkCashAccount: true,
          quantityScaled: toScaledQty(1),
          unitPriceScaled: toScaledPrice(0.5),
          grossAmountMinor: 50,
          feeMinor: 2,
          currency: 'CNY'
        },
        sourceAccount: brokerAcc,
        cashAccount: brokerAcc,
        asset: stock,
        currentPositionQtyScaled: toScaledQty(1),
        baseCurrency: 'CNY',
        seqInDay: 1,
        idGenerator: idGen
      })
    )

    const closedPos = computeAssetPositions(
      [stock],
      store.events,
      store.positionEntries,
      store.calibrationEntries,
      new Map([[stock.id, makeQuote(stock.id, 0.5, 'CNY')]]),
      new Map(),
      'CNY',
      { accounts: [brokerAcc] }
    )[0]
    expect(closedPos.quantityScaled).toBe(0)
    expect(closedPos.costBasisMinor).toBe(0)
    expect(closedPos.costBasisBaseMinor).toBe(0)
    // Total proceeds = 150, total cost = 100, total sell fees = 6 => net PnL = +44 exact!
    expect(closedPos.pricePnlBaseMinor).toBe(50)
    expect(closedPos.uncapitalizedFeeBaseMinor).toBe(6)
    expect(closedPos.totalNetPnlBaseMinor).toBe(44)
    expect(
      closedPos.pricePnlBaseMinor +
        closedPos.fxPnlBaseMinor +
        closedPos.dividendBaseMinor -
        closedPos.uncapitalizedFeeBaseMinor
    ).toBe(closedPos.totalNetPnlBaseMinor)

    // Reverse sell1 -> restores 1 share cleanly with zero error
    const revPlan = buildReversalPlan(
      sell1.events[0],
      {
        positionEntries: sell1.positionEntries,
        cashEntries: sell1.cashEntries
      },
      { reversalDate: '2026-01-05', seqInDay: 1, idGenerator: idGen }
    )
    applyPlan(store, revPlan)

    const restoredPos = computeAssetPositions(
      [stock],
      store.events,
      store.positionEntries,
      store.calibrationEntries,
      new Map([[stock.id, makeQuote(stock.id, 0.5, 'CNY')]]),
      new Map(),
      'CNY',
      { accounts: [brokerAcc] }
    )[0]
    expect(restoredPos.quantityScaled).toBe(toScaledQty(1))
    expect(restoredPos.costBasisMinor).toBe(33) // 100 - 33 - 34 = 33
  })

  it('Enforces dual-view scope isolation: real_estate & credit card debt appear in net_worth but never pollute investment scope', () => {
    const idGen = makeIdGen('scope')
    const store = createStore()
    const invAcc = makeAccount({ id: 'acc-inv', groupId: 'group-inv', includeInInvestment: true })
    const nwAcc = makeAccount({ id: 'acc-nw', groupId: 'group-nw', includeInInvestment: false })
    const equity = makeAsset({ id: 'asset-eq', accountId: invAcc.id, groupId: 'group-inv', includeInInvestment: true })
    const house = makeAsset({
      id: 'asset-house',
      accountId: nwAcc.id,
      groupId: 'group-nw',
      market: 'NON_STANDARD',
      assetClass: 'real_estate',
      priceUnit: 'fiat',
      quoteMode: 'manual',
      trackingMode: 'calibration',
      includeInInvestment: false
    })

    applyPlan(
      store,
      buildTradeEventPlan({
        input: {
          eventType: 'OPENING_POSITION',
          eventDate: '2026-01-01',
          accountId: invAcc.id,
          assetId: equity.id,
          linkCashAccount: false,
          quantityScaled: toScaledQty(100),
          unitPriceScaled: toScaledPrice(10),
          grossAmountMinor: toMinorUnits(1000, 'CNY'),
          currency: 'CNY'
        },
        sourceAccount: invAcc,
        asset: equity,
        baseCurrency: 'CNY',
        seqInDay: 1,
        idGenerator: idGen
      })
    )
    applyPlan(
      store,
      buildCalibrationEventPlan({
        input: {
          assetId: house.id,
          entryKind: 'VALUATION',
          observedDate: '2026-01-01',
          observedBalanceMinor: toMinorUnits(5000000, 'CNY'),
          principalCostMinor: toMinorUnits(4000000, 'CNY')
        },
        asset: house,
        assetAccount: nwAcc,
        baseCurrency: 'CNY',
        seqInDay: 1,
        idGenerator: idGen
      })
    )

    const positions = computeAssetPositions(
      [equity, house],
      store.events,
      store.positionEntries,
      store.calibrationEntries,
      new Map([[equity.id, makeQuote(equity.id, 10, 'CNY')]]),
      new Map(),
      'CNY',
      { accounts: [invAcc, nwAcc] }
    )

    const invSummary = computePortfolioSummary(
      'investment',
      ALL_GROUP_SCOPE_KEY,
      positions,
      [],
      toMinorUnits(5000, 'CNY'), // credit card debt
      0,
      new Map(),
      'CNY',
      'CNY'
    )
    expect(invSummary.totalAssetsBaseMinor).toBe(100000)
    expect(invSummary.totalLiabilitiesBaseMinor).toBe(0)
    expect(invSummary.creditCardDebtBaseMinor).toBe(0)
    expect(invSummary.netWorthBaseMinor).toBe(100000)

    const nwSummary = computePortfolioSummary(
      'net_worth',
      ALL_GROUP_SCOPE_KEY,
      positions,
      [],
      toMinorUnits(5000, 'CNY'),
      0,
      new Map(),
      'CNY',
      'CNY'
    )
    expect(nwSummary.totalAssetsBaseMinor).toBe(500100000)
    expect(nwSummary.creditCardDebtBaseMinor).toBe(500000)
    expect(nwSummary.netWorthBaseMinor).toBe(499600000)
    expect(nwSummary.displayFxRateMicros).toBe(FX_SCALE)
  })

  it('Multi-currency round-trip (USD BUY+fee -> DIVIDEND+tax -> SELL+fee across FX 7.00 -> 7.10 -> 7.20) satisfies exact accounting identity to the single fen', () => {
    const idGen = makeIdGen('mcfx')
    const store = createStore()
    const usAcc = makeAccount({ id: 'acc-us', groupId: 'group-us', defaultCurrency: 'USD' })
    const stock = makeAsset({
      id: 'asset-msft',
      accountId: usAcc.id,
      market: 'US',
      assetClass: 'equity_us',
      currency: 'USD'
    })

    // Deposit $2,000 @ 7.00
    applyPlan(
      store,
      buildTradeEventPlan({
        input: {
          eventType: 'DEPOSIT',
          eventDate: '2026-01-01',
          accountId: usAcc.id,
          linkCashAccount: true,
          grossAmountMinor: toMinorUnits(2000, 'USD'),
          currency: 'USD',
          txFxRateMicros: toFxMicros(7.0)
        },
        sourceAccount: usAcc,
        cashAccount: usAcc,
        baseCurrency: 'CNY',
        seqInDay: 1,
        idGenerator: idGen
      })
    )

    // Day 1: BUY 10 shares @ $100 (gross $1,000 + fee $10 = $1,010) @ FX 7.00 => base cost ¥7,070.00
    applyPlan(
      store,
      buildTradeEventPlan({
        input: {
          eventType: 'BUY',
          eventDate: '2026-01-01',
          accountId: usAcc.id,
          assetId: stock.id,
          cashAccountId: usAcc.id,
          linkCashAccount: true,
          quantityScaled: toScaledQty(10),
          unitPriceScaled: toScaledPrice(100),
          grossAmountMinor: toMinorUnits(1000, 'USD'),
          feeMinor: toMinorUnits(10, 'USD'),
          currency: 'USD',
          txFxRateMicros: toFxMicros(7.0)
        },
        sourceAccount: usAcc,
        cashAccount: usAcc,
        asset: stock,
        baseCurrency: 'CNY',
        seqInDay: 2,
        idGenerator: idGen
      })
    )

    // Day 2: DIVIDEND gross $50 - tax $5 = net $45 @ FX 7.10 => net ¥319.50 (gross ¥355.00, tax ¥35.50)
    applyPlan(
      store,
      buildTradeEventPlan({
        input: {
          eventType: 'DIVIDEND',
          eventDate: '2026-02-01',
          accountId: usAcc.id,
          assetId: stock.id,
          cashAccountId: usAcc.id,
          linkCashAccount: true,
          grossAmountMinor: toMinorUnits(50, 'USD'),
          taxMinor: toMinorUnits(5, 'USD'),
          currency: 'USD',
          txFxRateMicros: toFxMicros(7.1)
        },
        sourceAccount: usAcc,
        cashAccount: usAcc,
        asset: stock,
        baseCurrency: 'CNY',
        seqInDay: 1,
        idGenerator: idGen
      })
    )

    // Day 3: SELL 10 shares @ $120 (gross $1,200 - fee $12 = net $1,188) @ FX 7.20
    applyPlan(
      store,
      buildTradeEventPlan({
        input: {
          eventType: 'SELL',
          eventDate: '2026-03-01',
          accountId: usAcc.id,
          assetId: stock.id,
          cashAccountId: usAcc.id,
          linkCashAccount: true,
          quantityScaled: toScaledQty(10),
          unitPriceScaled: toScaledPrice(120),
          grossAmountMinor: toMinorUnits(1200, 'USD'),
          feeMinor: toMinorUnits(12, 'USD'),
          currency: 'USD',
          txFxRateMicros: toFxMicros(7.2)
        },
        sourceAccount: usAcc,
        cashAccount: usAcc,
        asset: stock,
        currentPositionQtyScaled: toScaledQty(10),
        baseCurrency: 'CNY',
        seqInDay: 1,
        idGenerator: idGen
      })
    )

    const pos = computeAssetPositions(
      [stock],
      store.events,
      store.positionEntries,
      store.calibrationEntries,
      new Map([[stock.id, makeQuote(stock.id, 120, 'USD')]]),
      new Map([['USD/CNY', toFxMicros(7.2)]]),
      'CNY',
      { accounts: [usAcc] }
    )[0]

    expect(pos.quantityScaled).toBe(0)
    expect(pos.costBasisMinor).toBe(0)
    expect(pos.costBasisBaseMinor).toBe(0)
    expect(pos.pricePnlBaseMinor).toBe(136800) // +$190 * 7.20 = ¥1,368.00
    expect(pos.fxPnlBaseMinor).toBe(20200) // $1,010 * 0.20 = ¥202.00
    expect(pos.dividendBaseMinor).toBe(35500) // $50 * 7.10 = ¥355.00
    expect(pos.uncapitalizedFeeBaseMinor).toBe(12190) // $5*7.10 + $12*7.20 = ¥35.50 + ¥86.40 = ¥121.90
    expect(pos.totalNetPnlBaseMinor).toBe(180310) // -¥7,070 + ¥319.50 + ¥8,553.60 = +¥1,803.10
    expect(
      pos.pricePnlBaseMinor +
        pos.fxPnlBaseMinor +
        pos.dividendBaseMinor -
        pos.uncapitalizedFeeBaseMinor
    ).toBe(pos.totalNetPnlBaseMinor)
  })

  it('Handles SPLIT (2-for-1), OTC fund cancellation refund, opening-checkpoint backdate, and USD Track B FX attribution cleanly', () => {
    const idGen = makeIdGen('extra')
    const store = createStore()
    const acc = makeAccount({ id: 'acc-1', groupId: 'group-a', defaultCurrency: 'CNY' })
    const stock = makeAsset({ id: 'asset-split', accountId: acc.id })

    // Opening 100 shares @ ¥20 = ¥2,000 -> 2-for-1 split => 200 shares @ avg ¥10, cost unchanged
    applyPlan(
      store,
      buildTradeEventPlan({
        input: {
          eventType: 'OPENING_POSITION',
          eventDate: '2026-01-01',
          accountId: acc.id,
          assetId: stock.id,
          linkCashAccount: false,
          quantityScaled: toScaledQty(100),
          unitPriceScaled: toScaledPrice(20),
          grossAmountMinor: toMinorUnits(2000, 'CNY'),
          currency: 'CNY'
        },
        sourceAccount: acc,
        asset: stock,
        baseCurrency: 'CNY',
        seqInDay: 1,
        idGenerator: idGen
      })
    )
    applyPlan(
      store,
      buildTradeEventPlan({
        input: {
          eventType: 'SPLIT',
          eventDate: '2026-01-10',
          accountId: acc.id,
          assetId: stock.id,
          linkCashAccount: false,
          grossAmountMinor: 0,
          currency: 'CNY',
          splitRatioNumerator: 2,
          splitRatioDenominator: 1
        },
        sourceAccount: acc,
        asset: stock,
        currentPositionQtyScaled: toScaledQty(100),
        baseCurrency: 'CNY',
        seqInDay: 1,
        idGenerator: idGen
      })
    )

    const splitPos = computeAssetPositions(
      [stock],
      store.events,
      store.positionEntries,
      [],
      new Map([[stock.id, makeQuote(stock.id, 10, 'CNY')]]),
      new Map(),
      'CNY',
      { accounts: [acc] }
    )[0]
    expect(splitPos.quantityScaled).toBe(toScaledQty(200))
    expect(splitPos.costBasisMinor).toBe(200000)
    expect(splitPos.avgCostUnitPriceScaled).toBe(toScaledPrice(10))
    expect(splitPos.totalNetPnlBaseMinor).toBe(0)

    // OTC Fund pending subscription -> CANCELLED refunds cash & clears pendingBuyAmountMinor
    const fundStore = createStore()
    const fund = makeAsset({
      id: 'asset-fund-cancel',
      accountId: acc.id,
      market: 'CN_OTC_FUND',
      assetClass: 'mutual_fund',
      priceUnit: 'unit_nav'
    })
    applyPlan(
      fundStore,
      buildTradeEventPlan({
        input: {
          eventType: 'DEPOSIT',
          eventDate: '2026-01-01',
          accountId: acc.id,
          linkCashAccount: true,
          grossAmountMinor: toMinorUnits(5000, 'CNY'),
          currency: 'CNY'
        },
        sourceAccount: acc,
        cashAccount: acc,
        baseCurrency: 'CNY',
        seqInDay: 1,
        idGenerator: idGen
      })
    )
    const pending = buildTradeEventPlan({
      input: {
        eventType: 'FUND_SUBSCRIBE_PENDING',
        eventDate: '2026-01-02',
        accountId: acc.id,
        assetId: fund.id,
        cashAccountId: acc.id,
        linkCashAccount: true,
        grossAmountMinor: toMinorUnits(1000, 'CNY'),
        currency: 'CNY'
      },
      sourceAccount: acc,
      cashAccount: acc,
      asset: fund,
      baseCurrency: 'CNY',
      seqInDay: 1,
      idGenerator: idGen
    })
    applyPlan(fundStore, pending)
    applyPlan(
      fundStore,
      buildConfirmPendingFundPlan({
        input: {
          pendingEventId: pending.events[0].id,
          confirmDate: '2026-01-03',
          officialNavScaled: 0,
          confirmedUnitsScaled: 0,
          status: 'cancelled'
        },
        pendingEvent: pending.events[0],
        pendingPositionEntry: pending.positionEntries[0],
        pendingCashEntry: pending.cashEntries[0],
        baseCurrency: 'CNY',
        seqInDay: 1,
        idGenerator: idGen
      })
    )
    const cancelledPos = computeAssetPositions(
      [fund],
      fundStore.events,
      fundStore.positionEntries,
      [],
      new Map(),
      new Map(),
      'CNY',
      { accounts: [acc] }
    )[0]
    expect(cancelledPos.pendingBuyAmountMinor).toBe(0)
    expect(cancelledPos.quantityScaled).toBe(0)
    const restoredCash = computeCashAccountBalance(fundStore.cashCheckpoints, fundStore.cashEntries, {
      events: fundStore.events,
      accountId: acc.id,
      currency: 'CNY'
    })
    expect(restoredCash.totalMinor).toBe(500000)

    // Backdated entry BEFORE opening checkpoint (created after checkpoint) reports exact backdate discrepancy
    const cpStore = createStore()
    applyPlan(
      cpStore,
      buildCashCheckpointPlan({
        input: {
          accountId: acc.id,
          currency: 'CNY',
          observedDate: '2026-01-10',
          observedTotalBalanceMinor: 100000,
          frozenBalanceMinor: 0
        },
        account: acc,
        seqInDay: 1,
        idGenerator: idGen,
        nowIso: '2026-01-10T10:00:00Z'
      })
    )
    applyPlan(
      cpStore,
      buildTradeEventPlan({
        input: {
          eventType: 'WITHDRAW',
          eventDate: '2026-01-05',
          accountId: acc.id,
          linkCashAccount: true,
          grossAmountMinor: 15000,
          currency: 'CNY'
        },
        sourceAccount: acc,
        cashAccount: acc,
        baseCurrency: 'CNY',
        seqInDay: 1,
        idGenerator: idGen,
        nowIso: '2026-01-12T10:00:00Z'
      })
    )
    const cpBal = computeCashAccountBalance(cpStore.cashCheckpoints, cpStore.cashEntries, {
      events: cpStore.events,
      accountId: acc.id,
      currency: 'CNY'
    })
    expect(cpBal.totalMinor).toBe(100000) // verified balance untouched
    expect(cpBal.reconciliationDiscrepancyMinor).toBe(15000) // exact backdated delta

    // USD Track B fixed deposit FX attribution (funded at 7.00, revalued at 7.20 => fxPnl = +2000)
    const usdStore = createStore()
    const usdBank = makeAccount({ id: 'acc-usd-bank', defaultCurrency: 'USD', groupId: 'group-a' })
    const usdCd = makeAsset({
      id: 'asset-usd-cd',
      accountId: usdBank.id,
      market: 'CASH_FI',
      assetClass: 'fixed_income',
      currency: 'USD',
      priceUnit: 'fiat',
      quoteMode: 'manual',
      trackingMode: 'calibration'
    })
    applyPlan(
      usdStore,
      buildCalibrationEventPlan({
        input: {
          assetId: usdCd.id,
          entryKind: 'CONTRIBUTION',
          observedDate: '2026-01-01',
          observedBalanceMinor: toMinorUnits(100, 'USD'),
          principalCostMinor: toMinorUnits(100, 'USD'),
          flowAmountMinor: toMinorUnits(100, 'USD'),
          linkedCashAccountId: usdBank.id,
          txFxRateMicros: toFxMicros(7.0)
        },
        asset: usdCd,
        assetAccount: usdBank,
        linkedCashAccount: usdBank,
        baseCurrency: 'CNY',
        seqInDay: 1,
        idGenerator: idGen
      })
    )
    const usdCdPos = computeAssetPositions(
      [usdCd],
      usdStore.events,
      usdStore.positionEntries,
      usdStore.calibrationEntries,
      new Map(),
      new Map([['USD/CNY', toFxMicros(7.2)]]),
      'CNY',
      { accounts: [usdBank], cashEntries: usdStore.cashEntries }
    )[0]
    expect(usdCdPos.costBasisBaseMinor).toBe(70000)
    expect(usdCdPos.marketValueBaseMinor).toBe(72000)
    expect(usdCdPos.pricePnlBaseMinor).toBe(0)
    expect(usdCdPos.fxPnlBaseMinor).toBe(2000)
  })

  it('Invariant: SPLIT rejects zero prior quantity, asOfCutoff excludes same-day later events, and confirmPendingFund rejects confirmDate < eventDate', () => {
    const idGen = makeIdGen('split-and-fund-cutoffs')
    const store = createStore()
    const broker = makeAccount({ id: 'acc-b', groupId: 'group-a', defaultCurrency: 'CNY' })
    const stock = makeAsset({ id: 'asset-s', accountId: broker.id, symbol: '600000' })

    // Zero holding SPLIT rejected
    expect(() =>
      buildTradeEventPlan({
        input: {
          eventType: 'SPLIT',
          eventDate: '2026-01-02',
          accountId: broker.id,
          assetId: stock.id,
          linkCashAccount: false,
          grossAmountMinor: 0,
          currency: 'CNY',
          splitRatioNumerator: 2,
          splitRatioDenominator: 1
        },
        sourceAccount: broker,
        asset: stock,
        baseCurrency: 'CNY',
        seqInDay: 1,
        currentPositionQtyScaled: 0,
        idGenerator: idGen
      })
    ).toThrow(/zero/i)

    // Day 1 BUY 100, Day 3 BUY 100 -> asOfCutoff strictly before (Day 2, seq 1) sees exactly 100
    applyPlan(
      store,
      buildTradeEventPlan({
        input: {
          eventType: 'BUY',
          eventDate: '2026-01-01',
          accountId: broker.id,
          assetId: stock.id,
          cashAccountId: broker.id,
          linkCashAccount: true,
          quantityScaled: toScaledQty(100),
          unitPriceScaled: toScaledPrice(10),
          grossAmountMinor: toMinorUnits(1000, 'CNY'),
          currency: 'CNY'
        },
        sourceAccount: broker,
        cashAccount: broker,
        asset: stock,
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
          eventDate: '2026-01-03',
          accountId: broker.id,
          assetId: stock.id,
          cashAccountId: broker.id,
          linkCashAccount: true,
          quantityScaled: toScaledQty(100),
          unitPriceScaled: toScaledPrice(10),
          grossAmountMinor: toMinorUnits(1000, 'CNY'),
          currency: 'CNY'
        },
        sourceAccount: broker,
        cashAccount: broker,
        asset: stock,
        baseCurrency: 'CNY',
        seqInDay: 1,
        idGenerator: idGen
      })
    )

    const beforeDay2 = computeAssetPositions(
      [stock],
      store.events,
      store.positionEntries,
      [],
      new Map(),
      new Map(),
      'CNY',
      { accounts: [broker], asOfCutoff: { date: '2026-01-02', seqInDay: 1, inclusive: false } }
    )[0]
    expect(beforeDay2.quantityScaled).toBe(toScaledQty(100))

    // confirmPendingFund with confirmDate < pendingEvent.eventDate MUST be rejected
    const pending = buildTradeEventPlan({
      input: {
        eventType: 'FUND_SUBSCRIBE_PENDING',
        eventDate: '2026-01-10',
        accountId: broker.id,
        assetId: stock.id,
        cashAccountId: broker.id,
        linkCashAccount: true,
        grossAmountMinor: toMinorUnits(1000, 'CNY'),
        currency: 'CNY'
      },
      sourceAccount: broker,
      cashAccount: broker,
      asset: stock,
      baseCurrency: 'CNY',
      seqInDay: 1,
      idGenerator: idGen
    })
    expect(() =>
      buildConfirmPendingFundPlan({
        input: {
          pendingEventId: pending.events[0].id,
          confirmDate: '2026-01-09',
          officialNavScaled: toScaledPrice(1),
          confirmedUnitsScaled: toScaledQty(1000),
          status: 'confirmed'
        },
        pendingEvent: pending.events[0],
        pendingPositionEntry: pending.positionEntries[0],
        pendingCashEntry: pending.cashEntries[0],
        baseCurrency: 'CNY',
        seqInDay: 1,
        idGenerator: idGen
      })
    ).toThrow(/precede/i)
  })

  it('Invariant: Standalone account FEE attributes to uncapitalizedFeeBaseMinor & totalNetPnlBaseMinor without double-counting asset-linked FEEs, and reverses cleanly', () => {
    const idGen = makeIdGen('account-fee-reversal')
    const store = createStore()
    const broker = makeAccount({ id: 'acc-fee', groupId: 'group-a', defaultCurrency: 'CNY' })
    const stock = makeAsset({ id: 'asset-fee', accountId: broker.id, symbol: '510300' })

    // Deposit 100
    applyPlan(
      store,
      buildTradeEventPlan({
        input: {
          eventType: 'DEPOSIT',
          eventDate: '2026-01-01',
          accountId: broker.id,
          linkCashAccount: true,
          grossAmountMinor: toMinorUnits(100, 'CNY'),
          currency: 'CNY'
        },
        sourceAccount: broker,
        cashAccount: broker,
        baseCurrency: 'CNY',
        seqInDay: 1,
        idGenerator: idGen
      })
    )

    // Standalone account FEE 10 (no assetId)
    const standaloneFeePlan = buildTradeEventPlan({
      input: {
        eventType: 'FEE',
        eventDate: '2026-01-02',
        accountId: broker.id,
        assetId: null,
        cashAccountId: broker.id,
        linkCashAccount: true,
        grossAmountMinor: toMinorUnits(10, 'CNY'),
        currency: 'CNY'
      },
      sourceAccount: broker,
      cashAccount: broker,
      asset: null,
      baseCurrency: 'CNY',
      seqInDay: 1,
      idGenerator: idGen
    })
    applyPlan(store, standaloneFeePlan)

    // Also add an asset-linked FEE 5 (with assetId) to verify zero double-counting!
    const assetFeePlan = buildTradeEventPlan({
      input: {
        eventType: 'FEE',
        eventDate: '2026-01-03',
        accountId: broker.id,
        assetId: stock.id,
        cashAccountId: broker.id,
        linkCashAccount: true,
        grossAmountMinor: toMinorUnits(5, 'CNY'),
        currency: 'CNY'
      },
      sourceAccount: broker,
      cashAccount: broker,
      asset: stock,
      baseCurrency: 'CNY',
      seqInDay: 1,
      idGenerator: idGen
    })
    applyPlan(store, assetFeePlan)

    const accountFeeOnly = computeStandaloneAccountFeeBaseMinor(
      store.events,
      store.positionEntries,
      store.cashEntries,
      { scope: 'investment', groupScopeKey: 'group-a' }
    )
    expect(accountFeeOnly).toBe(1000n) // ONLY the ¥10 standalone fee, NOT the ¥5 asset-linked fee!

    const positions = computeAssetPositions(
      [stock],
      store.events,
      store.positionEntries,
      [],
      new Map(),
      new Map(),
      'CNY',
      { accounts: [broker] }
    )
    const cashBalances = computeAllCashAccountBalances(
      [broker],
      store.events,
      store.cashCheckpoints,
      store.cashEntries
    )
    expect(cashBalances[0].totalMinor).toBe(8500) // 100 - 10 - 5

    const summary = computePortfolioSummary(
      'investment',
      'group-a',
      positions,
      cashBalances,
      0,
      0,
      new Map(),
      'CNY',
      'CNY',
      {
        asOf: '2026-01-05',
        events: store.events,
        positionEntries: store.positionEntries,
        cashEntries: store.cashEntries
      }
    )
    expect(summary.attribution.uncapitalizedFeeBaseMinor).toBe(1500) // 1000 standalone + 500 asset-linked
    expect(summary.attribution.totalNetPnlBaseMinor).toBe(-1500)
    expect(
      summary.attribution.pricePnlBaseMinor +
        summary.attribution.fxPnlBaseMinor +
        summary.attribution.dividendBaseMinor -
        summary.attribution.uncapitalizedFeeBaseMinor
    ).toBe(summary.attribution.totalNetPnlBaseMinor)

    // Reverse the standalone FEE -> fee drops back to 500
    const revPlan = buildReversalPlan(
      standaloneFeePlan.events[0],
      {
        positionEntries: standaloneFeePlan.positionEntries,
        cashEntries: standaloneFeePlan.cashEntries,
        cashCheckpoints: [],
        calibrationEntries: []
      },
      { reversalDate: '2026-01-02', seqInDay: 2, idGenerator: idGen }
    )
    applyPlan(store, revPlan)
    const afterRev = computeStandaloneAccountFeeBaseMinor(
      store.events,
      store.positionEntries,
      store.cashEntries,
      { scope: 'investment', groupScopeKey: 'group-a' }
    )
    expect(afterRev).toBe(0n)
  })

  it('Invariant: Unlinked USD Track B calibration principal 100 -> 110 @ constant FX 7.00 extracts exact +¥70 BOD cashflow on Day 2 (0.00% TWR, NOT -4.94%)', () => {
    const idGen = makeIdGen('usd-calibration-fx')
    const store = createStore()
    const usdBank = makeAccount({ id: 'acc-usd-tb', groupId: 'group-a', defaultCurrency: 'USD' })
    const usdWealth = makeAsset({
      id: 'asset-usd-wealth',
      accountId: usdBank.id,
      groupId: 'group-a',
      market: 'CASH_FI',
      assetClass: 'fixed_income',
      currency: 'USD',
      priceUnit: 'fiat',
      quoteMode: 'manual',
      trackingMode: 'calibration',
      includeInInvestment: true
    })

    // Day 1: Unlinked opening calibration $100 @ FX 7.00 (¥700)
    const cal1 = buildCalibrationEventPlan({
      input: {
        assetId: usdWealth.id,
        entryKind: 'CONTRIBUTION',
        observedDate: '2026-01-01',
        observedBalanceMinor: toMinorUnits(100, 'USD'),
        principalCostMinor: toMinorUnits(100, 'USD'),
        flowAmountMinor: toMinorUnits(100, 'USD'),
        linkedCashAccountId: null,
        txFxRateMicros: toFxMicros(7.0)
      },
      asset: usdWealth,
      assetAccount: usdBank,
      linkedCashAccount: null,
      baseCurrency: 'CNY',
      seqInDay: 1,
      previousCalibration: null,
      idGenerator: idGen
    })
    applyPlan(store, cal1)

    // Day 2: Unlinked top-up $10 -> balance $110, principal $110 @ FX 7.00 (¥770)
    const cal2 = buildCalibrationEventPlan({
      input: {
        assetId: usdWealth.id,
        entryKind: 'CONTRIBUTION',
        observedDate: '2026-01-02',
        observedBalanceMinor: toMinorUnits(110, 'USD'),
        principalCostMinor: toMinorUnits(110, 'USD'),
        linkedCashAccountId: null,
        txFxRateMicros: toFxMicros(7.0)
      },
      asset: usdWealth,
      assetAccount: usdBank,
      linkedCashAccount: null,
      baseCurrency: 'CNY',
      seqInDay: 1,
      previousCalibration: cal1.calibrationEntries[0],
      idGenerator: idGen
    })
    applyPlan(store, cal2)

    // Extract Day 2 cashflow ONLY (fromDate = toDate = '2026-01-02')
    const day2Cfs = extractExternalCashflows(
      store.events,
      store.positionEntries,
      store.cashEntries,
      { scope: 'investment', groupScopeKey: 'group-a' },
      {
        calibrationEntries: store.calibrationEntries,
        assetsById: new Map([[usdWealth.id, usdWealth]]),
        accountsById: new Map([[usdBank.id, usdBank]]),
        baseCurrency: 'CNY',
        fxRatesByPair: { 'USD/CNY': toFxMicros(7.0) },
        fromDate: '2026-01-02',
        toDate: '2026-01-02'
      }
    )
    expect(day2Cfs).toHaveLength(1)
    expect(day2Cfs[0].amountBaseMinor).toBe(7000) // Exact +¥70.00 (NOT +$10 = 1000 or +$110 = 11000!)

    // Also test legacy calibration WITHOUT frozen position_entries (warms up previousCalibrationByAssetId + FX converts!)
    const legacyDay2Cfs = extractExternalCashflows(
      store.events,
      [], // simulate pre-hardening DB without frozen Track B position_entries
      store.cashEntries,
      { scope: 'investment', groupScopeKey: 'group-a' },
      {
        calibrationEntries: store.calibrationEntries,
        assetsById: new Map([[usdWealth.id, usdWealth]]),
        accountsById: new Map([[usdBank.id, usdBank]]),
        baseCurrency: 'CNY',
        fxRatesByPair: { 'USD/CNY': toFxMicros(7.0) },
        fromDate: '2026-01-02',
        toDate: '2026-01-02'
      }
    )
    expect(legacyDay2Cfs).toHaveLength(1)
    expect(legacyDay2Cfs[0].amountBaseMinor).toBe(7000)

    // Verify Forward TWR across Day 1 (¥700) -> Day 2 (¥770, BOD CF = +¥70) is EXACTLY 0.00%!
    const twr = computeForwardTwrSeries([
      {
        id: 's1',
        scope: 'investment',
        groupScopeKey: 'group-a',
        snapshotDate: '2026-01-01',
        baseCurrency: 'CNY',
        version: 1,
        valuationAsOf: '2026-01-01T16:00:00Z',
        totalAssetsMinor: 70000,
        totalLiabilitiesMinor: 0,
        netWorthMinor: 70000,
        bodExternalCashflowMinor: 70000,
        navUnitMicros: null,
        recalcDirty: false,
        valuationAuditJson: null
      },
      {
        id: 's2',
        scope: 'investment',
        groupScopeKey: 'group-a',
        snapshotDate: '2026-01-02',
        baseCurrency: 'CNY',
        version: 1,
        valuationAsOf: '2026-01-02T16:00:00Z',
        totalAssetsMinor: 77000,
        totalLiabilitiesMinor: 0,
        netWorthMinor: 77000,
        bodExternalCashflowMinor: day2Cfs[0].amountBaseMinor,
        navUnitMicros: null,
        recalcDirty: false,
        valuationAuditJson: null
      }
    ])
    expect(twr.points[1].dailyReturn).toBeCloseTo(0, 12)
  })

  it('Invariant: Summary attribution stays exact in BigInt near MAX_SAFE_INTEGER and missing FX never fabricates 1:1 parity', () => {
    const acc = makeAccount({ id: 'acc-bi', groupId: 'group-a', defaultCurrency: 'CNY' })
    const asset = makeAsset({ id: 'asset-bi', accountId: acc.id, groupId: 'group-a', currency: 'CNY' })

    // Invariant:counterexample: pricePnl = MAX_SAFE_INTEGER, uncapitalizedFee = MAX_SAFE_INTEGER, dividend = 2
    // In IEEE-754 number: (MAX_SAFE_INTEGER + 2) - MAX_SAFE_INTEGER === 1 (WRONG!); in BigInt === 2 (EXACT!)
    const bigPos = {
      assetId: asset.id,
      asset,
      accountId: acc.id,
      effectiveGroupId: 'group-a',
      includeInInvestment: true,
      quantityScaled: toScaledQty(1),
      pendingBuyAmountMinor: 0,
      avgCostUnitPriceScaled: toScaledPrice(1),
      costBasisMinor: 100,
      costBasisBaseMinor: 100,
      marketPriceScaled: toScaledPrice(1),
      priceSource: 'manual',
      priceUnit: 'share' as const,
      quoteAt: null,
      navDate: null,
      isManualOverride: false,
      marketValueMinor: 100,
      marketValueBaseMinor: 100,
      fxRateToBaseMicros: FX_SCALE,
      missingPrice: false,
      missingFx: false,
      pricePnlBaseMinor: Number.MAX_SAFE_INTEGER,
      fxPnlBaseMinor: 0,
      dividendBaseMinor: 2,
      uncapitalizedFeeBaseMinor: Number.MAX_SAFE_INTEGER,
      realizedPnlBaseMinor: 2,
      unrealizedPnlBaseMinor: 0,
      totalNetPnlBaseMinor: 2,
      returnRatio: null
    }
    const bigSummary = computePortfolioSummary(
      'investment',
      'group-a',
      [bigPos],
      [],
      0,
      0,
      new Map(),
      'CNY',
      'CNY'
    )
    expect(bigSummary.attribution.totalNetPnlBaseMinor).toBe(2)

    // Invariant: Missing CNY/USD display FX MUST set displayFxMissing = true & displayFxRateMicros = 0 (NEVER FX_SCALE)
    const missingDisplayFxSummary = computePortfolioSummary(
      'net_worth',
      ALL_GROUP_SCOPE_KEY,
      [],
      [
        {
          accountId: acc.id,
          currency: 'USD',
          groupId: 'group-a',
          includeInInvestment: true,
          isLiquidCash: true,
          totalMinor: 10000,
          frozenMinor: 0,
          availableMinor: 10000,
          reconciliationDiscrepancyMinor: 0,
          latestCheckpointDate: null
        }
      ],
      0,
      0,
      new Map(), // empty FX map!
      'CNY',
      'USD', // cross-currency display!
      {
        asOf: '2026-06-01',
        externalCashflows: [
          {
            eventId: 'e1',
            eventDate: '2026-01-01',
            seqInDay: 1,
            amountBaseMinor: 70000,
            direction: 'inflow',
            reason: 'deposit'
          }
        ],
        missingFxCurrencies: ['EUR']
      }
    )
    expect(missingDisplayFxSummary.displayFxMissing).toBe(true)
    expect(missingDisplayFxSummary.displayFxRateMicros).toBe(0)
    expect(missingDisplayFxSummary.missingFxCurrencies).toEqual(['EUR', 'USD'])
    expect(missingDisplayFxSummary.xirr).toEqual({ rate: null, status: 'missing_valuation' })
  })

  it('Hardening: Replayable SPLIT ratio eliminates phantom shares on prior-buy reversal (0 shares, 0 cost) and scales backdated buys before split cleanly (400 shares)', () => {
    const idGen = makeIdGen('r2-11')
    const acc = makeAccount({ id: 'acc-sp', groupId: 'group-a', defaultCurrency: 'CNY' })
    const stock = makeAsset({ id: 'asset-sp', accountId: acc.id, symbol: '600519' })

    // Case A: Buy 100 -> 2:1 Split -> Reverse original buy => 0 shares, 0 cost (NOT 100 phantom shares!)
    const storeA = createStore()
    const buyA = buildTradeEventPlan({
      input: {
        eventType: 'BUY',
        eventDate: '2026-01-01',
        accountId: acc.id,
        assetId: stock.id,
        cashAccountId: acc.id,
        linkCashAccount: true,
        quantityScaled: toScaledQty(100),
        unitPriceScaled: toScaledPrice(10),
        grossAmountMinor: toMinorUnits(1000, 'CNY'),
        currency: 'CNY'
      },
      sourceAccount: acc,
      cashAccount: acc,
      asset: stock,
      baseCurrency: 'CNY',
      seqInDay: 1,
      idGenerator: idGen
    })
    applyPlan(storeA, buyA)
    const splitA = buildTradeEventPlan({
      input: {
        eventType: 'SPLIT',
        eventDate: '2026-01-03',
        accountId: acc.id,
        assetId: stock.id,
        linkCashAccount: false,
        grossAmountMinor: 0,
        currency: 'CNY',
        splitRatioNumerator: 2,
        splitRatioDenominator: 1
      },
      sourceAccount: acc,
      asset: stock,
      baseCurrency: 'CNY',
      seqInDay: 1,
      currentPositionQtyScaled: toScaledQty(100),
      idGenerator: idGen
    })
    expect(splitA.positionEntries[0].splitRatioMicros).toBe(2_000_000)
    applyPlan(storeA, splitA)

    const revBuyA = buildReversalPlan(
      buyA.events[0],
      { positionEntries: buyA.positionEntries, cashEntries: buyA.cashEntries },
      { reversalDate: '2026-01-01', seqInDay: 2, idGenerator: idGen }
    )
    applyPlan(storeA, revBuyA)

    const posA = computeAssetPositions(
      [stock],
      storeA.events,
      storeA.positionEntries,
      [],
      new Map(),
      new Map(),
      'CNY',
      { accounts: [acc] }
    )[0]
    expect(posA.quantityScaled).toBe(0)
    expect(posA.costBasisMinor).toBe(0)

    // Case B: Buy 100 Day 1 -> 2:1 Split Day 3 -> backdate Buy 100 Day 2 => 400 shares (NOT 300!)
    const storeB = createStore()
    applyPlan(storeB, buyA)
    applyPlan(storeB, splitA)
    applyPlan(
      storeB,
      buildTradeEventPlan({
        input: {
          eventType: 'BUY',
          eventDate: '2026-01-02',
          accountId: acc.id,
          assetId: stock.id,
          cashAccountId: acc.id,
          linkCashAccount: true,
          quantityScaled: toScaledQty(100),
          unitPriceScaled: toScaledPrice(10),
          grossAmountMinor: toMinorUnits(1000, 'CNY'),
          currency: 'CNY'
        },
        sourceAccount: acc,
        cashAccount: acc,
        asset: stock,
        baseCurrency: 'CNY',
        seqInDay: 1,
        idGenerator: idGen
      })
    )
    const posB = computeAssetPositions(
      [stock],
      storeB.events,
      storeB.positionEntries,
      [],
      new Map(),
      new Map(),
      'CNY',
      { accounts: [acc] }
    )[0]
    expect(posB.quantityScaled).toBe(toScaledQty(400))
    expect(posB.costBasisMinor).toBe(200000)
  })

  it('Hardening: Foreign-currency cash FX attribution (+¥20 on $100 @ 7.00 -> 7.20) & Track B calibration partial/full redemption realized PnL + reversal', () => {
    const idGen = makeIdGen('r2-1617')

    // R2 #16: Deposit $100 USD @ 7.00 -> next day FX 7.20 => fxPnl = +2000, totalNetPnl = +2000
    const fxStore = createStore()
    const usdAcc = makeAccount({ id: 'acc-usd-fx', groupId: 'group-a', defaultCurrency: 'USD' })
    const usdAcc2 = makeAccount({ id: 'acc-usd-fx2', groupId: 'group-a', defaultCurrency: 'USD' })
    applyPlan(
      fxStore,
      buildTradeEventPlan({
        input: {
          eventType: 'DEPOSIT',
          eventDate: '2026-01-01',
          accountId: usdAcc.id,
          linkCashAccount: true,
          grossAmountMinor: toMinorUnits(100, 'USD'),
          currency: 'USD',
          txFxRateMicros: toFxMicros(7.0)
        },
        sourceAccount: usdAcc,
        cashAccount: usdAcc,
        baseCurrency: 'CNY',
        seqInDay: 1,
        idGenerator: idGen
      })
    )
    const cashHold = computeAllCashAccountBalances(
      [usdAcc, usdAcc2],
      fxStore.events,
      [],
      fxStore.cashEntries
    )
    const summaryHold = computePortfolioSummary(
      'investment',
      'group-a',
      [],
      cashHold,
      0,
      0,
      new Map([['USD/CNY', toFxMicros(7.2)]]),
      'CNY',
      'CNY',
      {
        asOf: '2026-01-02',
        events: fxStore.events,
        positionEntries: fxStore.positionEntries,
        cashEntries: fxStore.cashEntries
      }
    )
    expect(summaryHold.netWorthBaseMinor).toBe(72000)
    expect(summaryHold.attribution.fxPnlBaseMinor).toBe(2000)
    expect(summaryHold.attribution.totalNetPnlBaseMinor).toBe(2000)

    // Internal transfer of $50 to same-group usdAcc2 @ 7.20 carries cost basis cleanly, then withdraw $50 @ 7.20 realizes +¥10,
    // remaining $50 @ 7.40 has unrealized +¥20 => total fxPnl = +¥30 (3000 fen)
    applyPlan(
      fxStore,
      buildTradeEventPlan({
        input: {
          eventType: 'TRANSFER_INTERNAL',
          eventDate: '2026-01-02',
          accountId: usdAcc.id,
          assetId: null,
          targetAccountId: usdAcc2.id,
          linkCashAccount: true,
          grossAmountMinor: toMinorUnits(50, 'USD'),
          currency: 'USD',
          txFxRateMicros: toFxMicros(7.2)
        },
        sourceAccount: usdAcc,
        targetAccount: usdAcc2,
        baseCurrency: 'CNY',
        seqInDay: 1,
        idGenerator: idGen
      })
    )
    const wdPlan = buildTradeEventPlan({
      input: {
        eventType: 'WITHDRAW',
        eventDate: '2026-01-02',
        accountId: usdAcc2.id,
        linkCashAccount: true,
        grossAmountMinor: toMinorUnits(50, 'USD'),
        currency: 'USD',
        txFxRateMicros: toFxMicros(7.2)
      },
      sourceAccount: usdAcc2,
      cashAccount: usdAcc2,
      baseCurrency: 'CNY',
      seqInDay: 2,
      idGenerator: idGen
    })
    applyPlan(fxStore, wdPlan)

    const summaryAfterWd = computePortfolioSummary(
      'investment',
      'group-a',
      [],
      computeAllCashAccountBalances([usdAcc, usdAcc2], fxStore.events, [], fxStore.cashEntries),
      0,
      0,
      new Map([['USD/CNY', toFxMicros(7.4)]]),
      'CNY',
      'CNY',
      {
        asOf: '2026-01-03',
        events: fxStore.events,
        positionEntries: fxStore.positionEntries,
        cashEntries: fxStore.cashEntries
      }
    )
    expect(summaryAfterWd.attribution.fxPnlBaseMinor).toBe(3000) // +1000 realized + +2000 unrealized
    expect(summaryAfterWd.attribution.totalNetPnlBaseMinor).toBe(3000)

    // Reverse withdrawal -> $100 held @ 7.40 => exact +¥40 (4000 fen)
    applyPlan(
      fxStore,
      buildReversalPlan(
        wdPlan.events[0],
        { cashEntries: wdPlan.cashEntries },
        { reversalDate: '2026-01-02', seqInDay: 3, idGenerator: idGen }
      )
    )
    const summaryAfterRev = computePortfolioSummary(
      'investment',
      'group-a',
      [],
      computeAllCashAccountBalances([usdAcc, usdAcc2], fxStore.events, [], fxStore.cashEntries),
      0,
      0,
      new Map([['USD/CNY', toFxMicros(7.4)]]),
      'CNY',
      'CNY',
      {
        asOf: '2026-01-03',
        events: fxStore.events,
        positionEntries: fxStore.positionEntries,
        cashEntries: fxStore.cashEntries
      }
    )
    expect(summaryAfterRev.attribution.fxPnlBaseMinor).toBe(4000)

    // R2 #17: Calibration asset partial redemption, full redemption, and reversal
    const calStore = createStore()
    const bankAcc = makeAccount({ id: 'acc-cal-bank', groupId: 'group-a', defaultCurrency: 'CNY' })
    const fd = makeAsset({
      id: 'asset-fd-r2',
      accountId: bankAcc.id,
      groupId: 'group-a',
      market: 'CASH_FI',
      assetClass: 'fixed_income',
      currency: 'CNY',
      priceUnit: 'fiat',
      quoteMode: 'manual',
      trackingMode: 'calibration',
      includeInInvestment: true
    })
    applyPlan(
      calStore,
      buildTradeEventPlan({
        input: {
          eventType: 'DEPOSIT',
          eventDate: '2026-01-01',
          accountId: bankAcc.id,
          linkCashAccount: true,
          grossAmountMinor: toMinorUnits(100, 'CNY'),
          currency: 'CNY'
        },
        sourceAccount: bankAcc,
        cashAccount: bankAcc,
        baseCurrency: 'CNY',
        seqInDay: 1,
        idGenerator: idGen
      })
    )
    const c1 = buildCalibrationEventPlan({
      input: {
        assetId: fd.id,
        entryKind: 'CONTRIBUTION',
        observedDate: '2026-01-01',
        observedBalanceMinor: toMinorUnits(100, 'CNY'),
        principalCostMinor: toMinorUnits(100, 'CNY'),
        flowAmountMinor: toMinorUnits(100, 'CNY'),
        linkedCashAccountId: bankAcc.id
      },
      asset: fd,
      assetAccount: bankAcc,
      linkedCashAccount: bankAcc,
      baseCurrency: 'CNY',
      seqInDay: 2,
      idGenerator: idGen
    })
    applyPlan(calStore, c1)
    const c2 = buildCalibrationEventPlan({
      input: {
        assetId: fd.id,
        entryKind: 'VALUATION',
        observedDate: '2026-01-10',
        observedBalanceMinor: toMinorUnits(110, 'CNY'),
        principalCostMinor: toMinorUnits(100, 'CNY')
      },
      asset: fd,
      assetAccount: bankAcc,
      baseCurrency: 'CNY',
      seqInDay: 1,
      previousCalibration: c1.calibrationEntries[0],
      idGenerator: idGen
    })
    applyPlan(calStore, c2)

    // Partial redeem 55 (retiring 50 principal) -> realized +5, unrealized +5, total +10!
    const cPartial = buildCalibrationEventPlan({
      input: {
        assetId: fd.id,
        entryKind: 'REDEMPTION',
        observedDate: '2026-01-12',
        observedBalanceMinor: toMinorUnits(55, 'CNY'),
        principalCostMinor: toMinorUnits(50, 'CNY'),
        flowAmountMinor: toMinorUnits(55, 'CNY'),
        linkedCashAccountId: bankAcc.id
      },
      asset: fd,
      assetAccount: bankAcc,
      linkedCashAccount: bankAcc,
      baseCurrency: 'CNY',
      seqInDay: 1,
      previousCalibration: c2.calibrationEntries[0],
      idGenerator: idGen
    })
    applyPlan(calStore, cPartial)
    const posPartial = computeAssetPositions(
      [fd],
      calStore.events,
      calStore.positionEntries,
      calStore.calibrationEntries,
      new Map(),
      new Map(),
      'CNY',
      { accounts: [bankAcc], cashEntries: calStore.cashEntries }
    )[0]
    expect(posPartial.realizedPnlBaseMinor).toBe(500)
    expect(posPartial.unrealizedPnlBaseMinor).toBe(500)
    expect(posPartial.totalNetPnlBaseMinor).toBe(1000)

    // Remaining full redeem 55 (retiring remaining 50 principal) -> realized +10, unrealized 0, total +10, net worth 110!
    const cFull = buildCalibrationEventPlan({
      input: {
        assetId: fd.id,
        entryKind: 'REDEMPTION',
        observedDate: '2026-01-15',
        observedBalanceMinor: 0,
        principalCostMinor: 0,
        flowAmountMinor: toMinorUnits(55, 'CNY'),
        linkedCashAccountId: bankAcc.id
      },
      asset: fd,
      assetAccount: bankAcc,
      linkedCashAccount: bankAcc,
      baseCurrency: 'CNY',
      seqInDay: 1,
      previousCalibration: cPartial.calibrationEntries[0],
      idGenerator: idGen
    })
    applyPlan(calStore, cFull)
    const posFull = computeAssetPositions(
      [fd],
      calStore.events,
      calStore.positionEntries,
      calStore.calibrationEntries,
      new Map(),
      new Map(),
      'CNY',
      { accounts: [bankAcc], cashEntries: calStore.cashEntries }
    )[0]
    expect(posFull.marketValueBaseMinor).toBe(0)
    expect(posFull.realizedPnlBaseMinor).toBe(1000)
    expect(posFull.unrealizedPnlBaseMinor).toBe(0)
    expect(posFull.totalNetPnlBaseMinor).toBe(1000)

    const summaryFullRedeem = computePortfolioSummary(
      'investment',
      'group-a',
      [posFull],
      computeAllCashAccountBalances([bankAcc], calStore.events, [], calStore.cashEntries),
      0,
      0,
      new Map(),
      'CNY',
      'CNY',
      { asOf: '2026-01-15', events: calStore.events, cashEntries: calStore.cashEntries }
    )
    expect(summaryFullRedeem.netWorthBaseMinor).toBe(11000)
    expect(summaryFullRedeem.attribution.totalNetPnlBaseMinor).toBe(1000)

    // Reverse full redemption -> reverts cleanly back to partial state (realized +5, unrealized +5, total +10)
    applyPlan(
      calStore,
      buildReversalPlan(
        cFull.events[0],
        {
          positionEntries: cFull.positionEntries,
          cashEntries: cFull.cashEntries,
          calibrationEntries: cFull.calibrationEntries
        },
        { reversalDate: '2026-01-15', seqInDay: 2, idGenerator: idGen }
      )
    )
    const posAfterRev = computeAssetPositions(
      [fd],
      calStore.events,
      calStore.positionEntries,
      calStore.calibrationEntries,
      new Map(),
      new Map(),
      'CNY',
      { accounts: [bankAcc], cashEntries: calStore.cashEntries }
    )[0]
    expect(posAfterRev.realizedPnlBaseMinor).toBe(500)
    expect(posAfterRev.unrealizedPnlBaseMinor).toBe(500)
    expect(posAfterRev.totalNetPnlBaseMinor).toBe(1000)
  })
})
