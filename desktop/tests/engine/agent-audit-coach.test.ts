// Unit Tests for 12-Rule Historical Order Contradiction Auditor
// & Beginner-Friendly Portfolio Coaching Pack (with Privacy Canary 8362517 verification)

import { describe, expect, it } from 'vitest'
import {
  CONTRADICTION_RULE_CODES,
  auditLedgerContradictions,
  redactAuditReportForPrivacy
} from '../../src/shared/engine/ledgerContradictionAuditor'
import { buildBeginnerPortfolioBrief } from '../../src/shared/engine/beginnerCoachBrief'
import { PRICE_SCALE, QTY_SCALE } from '../../src/shared/engine/money'
import type {
  AccountRecord,
  AssetRecord,
  CardStatementRecord,
  CashEntryRecord,
  ComputedPosition,
  CreditCardRecord,
  LedgerEventWithEntries,
  PortfolioSnapshotRecord,
  PositionEntryRecord,
  ReconciliationLockRecord,
  RepaymentPaymentRecord,
  StatementRemainingInfo
} from '../../src/shared/types/domain'

function makeAccount(overrides: Partial<AccountRecord> = {}): AccountRecord {
  return {
    id: 'acc-1',
    name: 'Canary Broker 8362517',
    institution: 'LocalBroker',
    accountType: 'broker',
    defaultCurrency: 'CNY',
    isLiquidCash: true,
    includeInInvestment: true,
    groupId: 'grp-1',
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
    lotSizeScaled: QTY_SCALE,
    allowFractional: true,
    minTradeMinor: 0,
    defaultFeeBps: 0,
    includeInInvestment: true,
    accountId: 'acc-1',
    groupId: 'grp-1',
    metadataJson: null,
    archived: false,
    ...overrides
  }
}

function makeEvent(input: {
  id: string
  eventType: LedgerEventWithEntries['event']['eventType']
  eventDate: string
  seqInDay?: number
  reversesEventId?: string | null
  note?: string | null
  createdAt?: string
  positionEntries?: PositionEntryRecord[]
  cashEntries?: CashEntryRecord[]
}): LedgerEventWithEntries {
  return {
    event: {
      id: input.id,
      eventType: input.eventType,
      eventDate: input.eventDate,
      seqInDay: input.seqInDay ?? 1,
      reversesEventId: input.reversesEventId ?? null,
      transferPairId: null,
      source: 'manual',
      institutionCode: null,
      externalAccountRef: null,
      externalTxId: null,
      contentFingerprint: `fp-${input.id}`,
      note: input.note ?? null,
      createdAt: input.createdAt ?? `${input.eventDate}T10:00:00.000Z`
    },
    positionEntries: input.positionEntries ?? [],
    cashEntries: input.cashEntries ?? [],
    cashCheckpoints: [],
    calibrationEntries: [],
    journal: null
  }
}

function makePosEntry(overrides: Partial<PositionEntryRecord> = {}): PositionEntryRecord {
  return {
    id: `pe-${Math.random().toString(36).slice(2, 8)}`,
    eventId: 'ev-1',
    assetId: 'asset-aapl',
    accountId: 'acc-1',
    groupIdSnapshot: 'grp-1',
    includeInInvestmentSnapshot: true,
    quantityDeltaScaled: 10 * QTY_SCALE,
    unitPriceScaled: 100 * PRICE_SCALE,
    grossAmountMinor: 100_000,
    feeMinor: 100,
    taxMinor: 0,
    currency: 'USD',
    txFxRateMicros: 7_200_000,
    baseAmountMinor: 720_000,
    costBasisOverrideMinor: null,
    pendingStatus: 'settled',
    splitRatioMicros: null,
    ...overrides
  }
}

function makeCashEntry(overrides: Partial<CashEntryRecord> = {}): CashEntryRecord {
  return {
    id: `ce-${Math.random().toString(36).slice(2, 8)}`,
    eventId: 'ev-1',
    accountId: 'acc-1',
    groupIdSnapshot: 'grp-1',
    includeInInvestmentSnapshot: true,
    currency: 'CNY',
    amountDeltaMinor: 1_000_000,
    txFxRateMicros: 1_000_000,
    baseAmountMinor: 1_000_000,
    settlementStatus: 'settled',
    entryRole: 'deposit_withdraw',
    ...overrides
  }
}

describe('12-Rule Historical Order Contradiction Auditor', () => {
  it('detects all 12 contradiction rules with bilingual beginner explanations and repair suggestions', () => {
    const brokerAcc = makeAccount({ id: 'acc-broker', name: 'Broker Secret 8362517', defaultCurrency: 'CNY' })
    const cardAcc = makeAccount({
      id: 'acc-card',
      name: 'Card Account 8362517',
      accountType: 'credit_card',
      defaultCurrency: 'CNY',
      isLiquidCash: false,
      includeInInvestment: false
    })

    const cnAsset = makeAsset({
      id: 'asset-cn',
      symbol: '600519',
      market: 'CN_A',
      name: 'Kweichow Moutai',
      currency: 'CNY',
      accountId: brokerAcc.id
    })
    const cnDupAsset = makeAsset({
      id: 'asset-cn-dup',
      symbol: '600519',
      market: 'CN_A',
      name: 'Kweichow Moutai Duplicate',
      currency: 'CNY',
      accountId: brokerAcc.id
    })
    const usAsset = makeAsset({
      id: 'asset-us',
      symbol: 'NVDA',
      market: 'US',
      name: 'NVIDIA Corp',
      currency: 'USD',
      accountId: brokerAcc.id
    })
    const fundAsset = makeAsset({
      id: 'asset-fund',
      symbol: '110011',
      market: 'CN_OTC_FUND',
      assetClass: 'mutual_fund',
      name: 'Sample OTC Fund',
      currency: 'CNY',
      accountId: brokerAcc.id
    })

    const events: LedgerEventWithEntries[] = [
      // Initial cash deposit of 100,000 CNY (10,000,000 minor)
      makeEvent({
        id: 'ev-dep-1',
        eventType: 'DEPOSIT',
        eventDate: '2026-01-05',
        cashEntries: [
          makeCashEntry({
            eventId: 'ev-dep-1',
            accountId: brokerAcc.id,
            currency: 'CNY',
            amountDeltaMinor: 10_000_000,
            baseAmountMinor: 10_000_000
          })
        ]
      }),
      // Rule 4: exact duplicate DEPOSIT on same day & same amount
      makeEvent({
        id: 'ev-dep-dup',
        eventType: 'DEPOSIT',
        eventDate: '2026-01-05',
        seqInDay: 2,
        cashEntries: [
          makeCashEntry({
            eventId: 'ev-dep-dup',
            accountId: brokerAcc.id,
            currency: 'CNY',
            amountDeltaMinor: 10_000_000,
            baseAmountMinor: 10_000_000
          })
        ]
      }),
      // Rule 1: amount_formula_mismatch (10 shares * 100 CNY = 1,000 CNY = 100,000 minor, recorded as 100x = 10,000,000 minor!)
      // Rule 2: price_vs_ohlcv_outlier (unitPrice 100 vs OHLCV [1450, 1520])
      // Rule 9: abnormal_fee_or_tax_ratio (fee 2,000,000 minor = 20% of gross)
      makeEvent({
        id: 'ev-r1-r2-r9',
        eventType: 'BUY',
        eventDate: '2026-02-10',
        positionEntries: [
          makePosEntry({
            eventId: 'ev-r1-r2-r9',
            assetId: cnAsset.id,
            accountId: brokerAcc.id,
            quantityDeltaScaled: 10 * QTY_SCALE,
            unitPriceScaled: 100 * PRICE_SCALE,
            grossAmountMinor: 10_000_000,
            feeMinor: 2_000_000,
            taxMinor: 0,
            currency: 'CNY',
            txFxRateMicros: 1_000_000,
            baseAmountMinor: 10_000_000
          })
        ],
        cashEntries: [
          makeCashEntry({
            eventId: 'ev-r1-r2-r9',
            accountId: brokerAcc.id,
            currency: 'CNY',
            amountDeltaMinor: -12_000_000,
            baseAmountMinor: -12_000_000
          })
        ]
      }),
      // Rule 3: split_unadjusted_ledger_jump (pre-split 10 shares @ $1000, then post-split 100 shares @ $100 without STOCK_SPLIT)
      // Rule 8: missing_or_stale_tx_fx (USD trade with txFxRateMicros === 1_000_000 and baseAmountMinor === 0)
      // Rule 6: intermediate_negative_cash (missing expected cash leg on BUY + huge cash outflow spike)
      makeEvent({
        id: 'ev-split-pre',
        eventType: 'BUY',
        eventDate: '2026-03-01',
        positionEntries: [
          makePosEntry({
            eventId: 'ev-split-pre',
            assetId: usAsset.id,
            accountId: brokerAcc.id,
            quantityDeltaScaled: 10 * QTY_SCALE,
            unitPriceScaled: 1000 * PRICE_SCALE,
            grossAmountMinor: 1_000_000,
            feeMinor: 0,
            taxMinor: 0,
            currency: 'USD',
            txFxRateMicros: 1_000_000,
            baseAmountMinor: 0
          })
        ],
        cashEntries: [] // missing cash leg
      }),
      makeEvent({
        id: 'ev-split-post',
        eventType: 'BUY',
        eventDate: '2026-06-15',
        positionEntries: [
          makePosEntry({
            eventId: 'ev-split-post',
            assetId: usAsset.id,
            accountId: brokerAcc.id,
            quantityDeltaScaled: 100 * QTY_SCALE,
            unitPriceScaled: 100 * PRICE_SCALE,
            grossAmountMinor: 1_000_000,
            feeMinor: 0,
            taxMinor: 0,
            currency: 'USD',
            txFxRateMicros: 7_200_000,
            baseAmountMinor: 7_200_000
          })
        ],
        cashEntries: [
          makeCashEntry({
            eventId: 'ev-split-post',
            accountId: brokerAcc.id,
            currency: 'USD',
            amountDeltaMinor: -1_000_000,
            txFxRateMicros: 7_200_000,
            baseAmountMinor: -7_200_000
          })
        ]
      }),
      // Rule 5: chronological_oversell_or_same_day_order (same-day SELL seq 1 before BUY seq 2)
      makeEvent({
        id: 'ev-same-day-sell',
        eventType: 'SELL',
        eventDate: '2026-07-10',
        seqInDay: 1,
        positionEntries: [
          makePosEntry({
            eventId: 'ev-same-day-sell',
            assetId: cnAsset.id,
            accountId: brokerAcc.id,
            quantityDeltaScaled: -50 * QTY_SCALE,
            unitPriceScaled: 1500 * PRICE_SCALE,
            grossAmountMinor: 7_500_000,
            feeMinor: 100,
            taxMinor: 0,
            currency: 'CNY',
            txFxRateMicros: 1_000_000,
            baseAmountMinor: 7_500_000
          })
        ],
        cashEntries: [
          makeCashEntry({
            eventId: 'ev-same-day-sell',
            accountId: brokerAcc.id,
            currency: 'CNY',
            amountDeltaMinor: 7_499_900,
            baseAmountMinor: 7_499_900
          })
        ]
      }),
      makeEvent({
        id: 'ev-same-day-buy',
        eventType: 'BUY',
        eventDate: '2026-07-10',
        seqInDay: 2,
        positionEntries: [
          makePosEntry({
            eventId: 'ev-same-day-buy',
            assetId: cnAsset.id,
            accountId: brokerAcc.id,
            quantityDeltaScaled: 50 * QTY_SCALE,
            unitPriceScaled: 1500 * PRICE_SCALE,
            grossAmountMinor: 7_500_000,
            feeMinor: 100,
            taxMinor: 0,
            currency: 'CNY',
            txFxRateMicros: 1_000_000,
            baseAmountMinor: 7_500_000
          })
        ],
        cashEntries: [
          makeCashEntry({
            eventId: 'ev-same-day-buy',
            accountId: brokerAcc.id,
            currency: 'CNY',
            amountDeltaMinor: -7_500_100,
            baseAmountMinor: -7_500_100
          })
        ]
      }),
      // Rule 7: orphan zero-leg event, dangling reversal, stuck FUND_SUBSCRIBE_PENDING (> 7 trading days)
      makeEvent({
        id: 'ev-orphan-empty',
        eventType: 'BUY',
        eventDate: '2026-08-01',
        positionEntries: [],
        cashEntries: []
      }),
      makeEvent({
        id: 'ev-dangling-rev',
        eventType: 'REVERSAL',
        eventDate: '2026-08-02',
        reversesEventId: 'ev-does-not-exist'
      }),
      makeEvent({
        id: 'ev-stuck-fund',
        eventType: 'FUND_SUBSCRIBE_PENDING',
        eventDate: '2026-09-01',
        positionEntries: [
          makePosEntry({
            eventId: 'ev-stuck-fund',
            assetId: fundAsset.id,
            accountId: brokerAcc.id,
            quantityDeltaScaled: 0,
            unitPriceScaled: 0,
            grossAmountMinor: 500_000,
            feeMinor: 0,
            taxMinor: 0,
            currency: 'CNY',
            txFxRateMicros: 1_000_000,
            baseAmountMinor: 500_000,
            pendingStatus: 'pending_confirm'
          })
        ],
        cashEntries: [
          makeCashEntry({
            eventId: 'ev-stuck-fund',
            accountId: brokerAcc.id,
            currency: 'CNY',
            amountDeltaMinor: -500_000,
            baseAmountMinor: -500_000
          })
        ]
      }),
      // Rule 12: reconciliation_lock_breach — event dated <= lockedThroughDate (2026-05-31) created AFTER lock (2026-06-05)
      makeEvent({
        id: 'ev-retro-breach',
        eventType: 'DIVIDEND',
        eventDate: '2026-05-20',
        createdAt: '2026-10-01T08:00:00.000Z',
        note: 'Retroactive dividend 8362517',
        cashEntries: [
          makeCashEntry({
            eventId: 'ev-retro-breach',
            accountId: brokerAcc.id,
            currency: 'CNY',
            amountDeltaMinor: 8_362_517,
            baseAmountMinor: 8_362_517
          })
        ]
      })
    ]

    // Rule 10: credit card statement drift + unallocated repayment + overdue unpaid statement
    const creditCards: CreditCardRecord[] = [
      {
        id: 'card-1',
        accountId: cardAcc.id,
        cardName: 'Secret Visa 8362517',
        issuer: 'BankCanary',
        last4: '4321',
        creditLimitMinor: 5_000_000,
        currency: 'CNY',
        calendarTz: 'Asia/Shanghai',
        statementDay: 1,
        dueDayType: 'fixed_day',
        dueDayValue: 20,
        dueMonthOffset: 'same_month',
        defaultCashAccountId: brokerAcc.id,
        repayMode: 'manual',
        remindDaysJson: '[3,1,0]',
        remindTimeHhmm: '09:00',
        active: true,
        notes: null
      }
    ]
    const cardStatements: CardStatementRecord[] = [
      {
        id: 'stmt-1',
        cardId: 'card-1',
        cycleKey: '2026-10',
        statementDate: '2026-11-01',
        dueDate: '2026-11-20',
        currency: 'CNY',
        linkedCashAccountIdSnapshot: brokerAcc.id,
        priorBalanceCarriedMinor: 0,
        newChargesMinor: 836_251,
        adjustmentsMinor: 0,
        statementTotalMinor: 836_251,
        unbilledAmountMinor: 0,
        status: 'overdue'
      }
    ]
    const statementsWithRemaining: StatementRemainingInfo[] = [
      {
        statementId: 'stmt-1',
        cardId: 'card-1',
        cycleKey: '2026-10',
        dueDate: '2026-11-20',
        currency: 'CNY',
        linkedCashAccountId: brokerAcc.id,
        priorBalanceCarriedMinor: 0,
        newChargesMinor: 836_251,
        adjustmentsMinor: 0,
        statementTotalMinor: 836_251,
        allocatedPaidMinor: 0,
        remainingMinor: 836_251,
        isOverdue: true,
        status: 'overdue'
      }
    ]
    const repaymentPayments: RepaymentPaymentRecord[] = [
      {
        id: 'pay-unalloc-1',
        targetKind: 'card_statement',
        statementId: 'stmt-1',
        obligationInstanceId: null,
        cycleKey: '2026-10',
        ledgerEventId: 'ev-repay-1',
        idempotencyKey: 'idem-repay-1',
        billCurrency: 'CNY',
        billOffsetMinor: 500_000,
        cashCurrency: 'CNY',
        cashDeductedMinor: 500_000,
        fxRateMicros: 1_000_000,
        paidAt: '2026-11-18T10:00:00.000Z',
        status: 'active',
        reversesPaymentId: null
      }
    ]

    // Rule 11: snapshot_vs_replay_drift (non-dirty snapshot massively diverges from replay)
    const snapshots: PortfolioSnapshotRecord[] = [
      {
        id: 'snap-1',
        scope: 'net_worth',
        groupScopeKey: 'ALL',
        snapshotDate: '2026-12-10',
        baseCurrency: 'CNY',
        version: 1,
        valuationAsOf: '2026-12-10T16:00:00.000Z',
        totalAssetsMinor: 999_999_999,
        totalLiabilitiesMinor: 0,
        netWorthMinor: 999_999_999,
        bodExternalCashflowMinor: 0,
        navUnitMicros: 1_000_000,
        recalcDirty: false,
        valuationAuditJson: null
      }
    ]

    // Rule 12: reconciliation lock
    const reconciliationLocks: ReconciliationLockRecord[] = [
      {
        id: 'lock-1',
        scope: 'investment',
        groupScopeKey: 'ALL',
        lockedThroughDate: '2026-05-31',
        expectedNetWorthBaseMinor: 10_000_000,
        observedNetWorthBaseMinor: 10_000_000,
        diffBaseMinor: 0,
        explainedBaseMinor: 0,
        unexplainedBaseMinor: 0,
        diffItems: [],
        note: null,
        lockedAt: '2026-06-05T00:00:00.000Z',
        updatedAt: '2026-06-05T00:00:00.000Z'
      }
    ]

    const report = auditLedgerContradictions({
      events,
      accounts: [brokerAcc, cardAcc],
      assets: [cnAsset, cnDupAsset, usAsset, fundAsset],
      baseCurrency: 'CNY',
      asOfDate: '2026-12-15',
      fxRates: [
        {
          pair: 'USD/CNY',
          rateMicros: 7_200_000,
          quoteAt: '2026-12-15T00:00:00.000Z',
          fetchedAt: '2026-12-15T00:00:00.000Z',
          source: 'test',
          manualOverrideMicros: null
        }
      ],
      ohlcvBySymbol: new Map([
        ['CN_A:600519', [{ barDate: '2026-02-10', open: 1480, high: 1520, low: 1450, close: 1500 }]]
      ]),
      creditCards,
      cardStatements,
      statementsWithRemaining,
      repaymentPayments,
      repaymentAllocations: [],
      snapshots,
      reconciliationLocks,
      nowIso: '2026-12-15T12:00:00.000Z'
    })

    // ALL 12 rule codes must have fired!
    const triggeredRules = new Set(report.findings.map((f) => f.ruleCode))
    for (const rule of CONTRADICTION_RULE_CODES) {
      expect(triggeredRules.has(rule), `Expected rule "${rule}" to fire`).toBe(true)
    }

    // Verify bilingual C-end beginner explanations on every finding
    for (const f of report.findings) {
      expect(f.titleZh.length).toBeGreaterThan(2)
      expect(f.titleEn.length).toBeGreaterThan(2)
      expect(f.plainExplanationZh.length).toBeGreaterThan(5)
      expect(f.plainExplanationEn.length).toBeGreaterThan(5)
    }

    // Verify rulesFilter restricts output cleanly
    const filtered = auditLedgerContradictions({
      events,
      accounts: [brokerAcc, cardAcc],
      assets: [cnAsset, cnDupAsset, usAsset, fundAsset],
      baseCurrency: 'CNY',
      asOfDate: '2026-12-15',
      rulesFilter: ['amount_formula_mismatch', 'reconciliation_lock_breach'],
      reconciliationLocks,
      nowIso: '2026-12-15T12:00:00.000Z'
    })
    expect(filtered.findings.length).toBeGreaterThanOrEqual(2)
    expect(
      filtered.findings.every(
        (f) => f.ruleCode === 'amount_formula_mismatch' || f.ruleCode === 'reconciliation_lock_breach'
      )
    ).toBe(true)

    // Privacy Redaction Canary Check: ZERO 8362517 / account names / card names / raw monetary fields
    const redacted = redactAuditReportForPrivacy(report, {
      sensitiveLabels: ['Broker Secret 8362517', 'Card Account 8362517', 'Secret Visa 8362517'],
      trustedNumericTickers: new Set(['600519', '110011'])
    })
    expect(redacted.redacted).toBe(true)
    const json = JSON.stringify(redacted)
    expect(json).not.toContain('8362517')
    expect(json).not.toContain('83625.17')
    expect(json).not.toContain('83,625.17')
    expect(json).not.toContain('836251')
    expect(json).not.toContain('Broker Secret')
    expect(json).not.toContain('Secret Visa')
    expect(json).not.toContain('999999999')
  })
})

describe('Beginner-Friendly Portfolio Coaching Pack', () => {
  it('computes health score, risks, 7-day held earnings, due bills, and strips all canary values in privacyRatioOnly', () => {
    const aaplAsset = makeAsset({
      id: 'asset-aapl',
      symbol: 'AAPL',
      market: 'US',
      name: 'Secret Apple 8362517',
      currency: 'USD'
    })
    const vooAsset = makeAsset({
      id: 'asset-voo',
      symbol: 'VOO',
      market: 'US',
      assetClass: 'etf',
      name: 'S&P 500 ETF',
      currency: 'USD'
    })

    const positions: ComputedPosition[] = [
      {
        assetId: aaplAsset.id,
        asset: aaplAsset,
        accountId: 'acc-1',
        effectiveGroupId: 'grp-1',
        includeInInvestment: true,
        quantityScaled: 100 * QTY_SCALE,
        pendingBuyAmountMinor: 0,
        avgCostUnitPriceScaled: 180 * PRICE_SCALE,
        costBasisMinor: 1_800_000,
        costBasisBaseMinor: 12_960_000,
        marketPriceScaled: 220 * PRICE_SCALE,
        priceSource: 'yahoo',
        priceType: 'close',
        isStale: true,
        priceUnit: 'share',
        quoteAt: '2026-12-01T00:00:00.000Z',
        navDate: null,
        isManualOverride: false,
        marketValueMinor: 8_362_517,
        marketValueBaseMinor: 8_362_517,
        fxRateToBaseMicros: 7_200_000,
        missingPrice: false,
        missingFx: false,
        pricePnlBaseMinor: 8_362_517,
        fxPnlBaseMinor: 0,
        dividendBaseMinor: 0,
        uncapitalizedFeeBaseMinor: 0,
        realizedPnlBaseMinor: 0,
        unrealizedPnlBaseMinor: 8_362_517,
        totalNetPnlBaseMinor: 8_362_517,
        returnRatio: 0.2222
      },
      {
        assetId: vooAsset.id,
        asset: vooAsset,
        accountId: 'acc-1',
        effectiveGroupId: 'grp-1',
        includeInInvestment: true,
        quantityScaled: 10 * QTY_SCALE,
        pendingBuyAmountMinor: 0,
        avgCostUnitPriceScaled: 500 * PRICE_SCALE,
        costBasisMinor: 500_000,
        costBasisBaseMinor: 3_600_000,
        marketPriceScaled: null,
        priceSource: null,
        priceType: null,
        isStale: false,
        priceUnit: 'share',
        quoteAt: null,
        navDate: null,
        isManualOverride: false,
        marketValueMinor: null,
        marketValueBaseMinor: 2_787_500,
        fxRateToBaseMicros: null,
        missingPrice: true,
        missingFx: true,
        pricePnlBaseMinor: 0,
        fxPnlBaseMinor: 0,
        dividendBaseMinor: 0,
        uncapitalizedFeeBaseMinor: 0,
        realizedPnlBaseMinor: 0,
        unrealizedPnlBaseMinor: 0,
        totalNetPnlBaseMinor: 0,
        returnRatio: null
      }
    ]

    const creditCards: CreditCardRecord[] = [
      {
        id: 'card-canary',
        accountId: 'acc-cc',
        cardName: 'Canary Card 8362517',
        issuer: 'Bank',
        last4: '8888',
        creditLimitMinor: 10_000_000,
        currency: 'CNY',
        calendarTz: 'Asia/Shanghai',
        statementDay: 1,
        dueDayType: 'fixed_day',
        dueDayValue: 18,
        dueMonthOffset: 'same_month',
        defaultCashAccountId: 'acc-1',
        repayMode: 'manual',
        remindDaysJson: '[3,1,0]',
        remindTimeHhmm: '09:00',
        active: true,
        notes: null
      }
    ]

    const statementsWithRemaining: StatementRemainingInfo[] = [
      {
        statementId: 'stmt-due',
        cardId: 'card-canary',
        cycleKey: '2026-12',
        dueDate: '2026-12-18',
        currency: 'CNY',
        linkedCashAccountId: 'acc-1',
        priorBalanceCarriedMinor: 0,
        newChargesMinor: 8_362_517,
        adjustmentsMinor: 0,
        statementTotalMinor: 8_362_517,
        allocatedPaidMinor: 0,
        remainingMinor: 8_362_517,
        isOverdue: false,
        status: 'billed'
      }
    ]

    const fullBrief = buildBeginnerPortfolioBrief({
      asOfDate: '2026-12-15',
      baseCurrency: 'CNY',
      privacyRatioOnly: false,
      positions,
      creditCards,
      statementsWithRemaining,
      upcomingEarnings: [
        { symbol: 'AAPL', companyName: 'Apple Inc.', earningsDate: '2026-12-19', timing: 'after_close' },
        { symbol: 'MSFT', companyName: 'Microsoft', earningsDate: '2026-12-17', timing: 'before_open' }, // not held
        { symbol: 'VOO', companyName: 'VOO Far', earningsDate: '2027-01-20', timing: null } // > 7 days
      ],
      nowIso: '2026-12-15T10:00:00.000Z'
    })

    expect(fullBrief.healthScore).toBeGreaterThanOrEqual(0)
    expect(fullBrief.healthScore).toBeLessThanOrEqual(100)
    expect(fullBrief.topRisks.some((r) => r.code === 'single_concentration')).toBe(true)
    expect(fullBrief.topRisks.some((r) => r.code === 'missing_price_or_fx')).toBe(true)
    expect(fullBrief.quoteFreshnessWarnings.some((w) => w.symbol === 'AAPL' && w.reason === 'stale_quote')).toBe(true)
    expect(fullBrief.quoteFreshnessWarnings.some((w) => w.symbol === 'VOO' && w.reason === 'missing_price')).toBe(true)
    expect(fullBrief.upcomingEarnings7d).toHaveLength(1)
    expect(fullBrief.upcomingEarnings7d[0].symbol).toBe('AAPL')
    expect(fullBrief.creditCardBillsDueSoon).toHaveLength(1)
    expect(fullBrief.creditCardBillsDueSoon[0].remainingMinor).toBe(8_362_517)
    expect(fullBrief.nextRecommendedActions.length).toBeGreaterThan(0)

    // Privacy Ratio-Only mode: ZERO canary 8362517, ZERO raw amounts, ZERO card/asset custom names
    const privBrief = buildBeginnerPortfolioBrief({
      asOfDate: '2026-12-15',
      baseCurrency: 'CNY',
      privacyRatioOnly: true,
      positions,
      creditCards,
      statementsWithRemaining,
      upcomingEarnings: [
        { symbol: 'AAPL', companyName: 'Apple Inc.', earningsDate: '2026-12-19', timing: 'after_close' }
      ],
      sensitiveLabels: ['Secret Apple 8362517', 'Canary Card 8362517'],
      nowIso: '2026-12-15T10:00:00.000Z'
    })

    expect(privBrief.privacyRatioOnly).toBe(true)
    expect(privBrief.creditCardBillsDueSoon[0].remainingMinor).toBeUndefined()
    expect(privBrief.topMovers[0].unrealizedPnlBaseMinor).toBeUndefined()
    const serialized = JSON.stringify(privBrief)
    expect(serialized).not.toContain('8362517')
    expect(serialized).not.toContain('83625.17')
    expect(serialized).not.toContain('Secret Apple')
    expect(serialized).not.toContain('Canary Card')
  })
})
