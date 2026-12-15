import { describe, expect, it } from 'vitest'
import type {
  CardStatementRecord,
  CashAccountBalance,
  CreditCardRecord,
  PaymentAllocationRecord,
  RecurringObligationRecord,
  RepaymentPaymentRecord
} from '../../src/shared/types/domain'
import {
  OVERPAYMENT_ERROR,
  ObligationEngineError,
  addDaysIso,
  allocatePaymentFifo,
  assertStatementFloorValid,
  buildFrozenObligationInstance,
  computeAccountCashSchedules,
  computeAutoDebitCheckStatus,
  computeCardDebtAndAllocations,
  computeCashMetricsAndShortfalls,
  computePortfolioDeployableCashBaseMinor,
  computeRecurringDueDate,
  computeStatementDates,
  computeStatementTotalMinor,
  getTodayIsoInTimezone,
  planRepayment
} from '../../src/shared/engine/obligations'
import { FX_SCALE, toFxMicros, toMinorUnits } from '../../src/shared/engine/money'

function makeCard(overrides: Partial<CreditCardRecord> = {}): CreditCardRecord {
  return {
    id: 'card-1',
    accountId: 'acc-card-1',
    cardName: '招商银行白金卡',
    issuer: 'CMB',
    last4: '8888',
    creditLimitMinor: toMinorUnits('50000', 'CNY'),
    currency: 'CNY',
    calendarTz: 'Asia/Shanghai',
    statementDay: 25,
    dueDayType: 'fixed_day',
    dueDayValue: 13,
    dueMonthOffset: 'next_month',
    defaultCashAccountId: 'acc-cash-1',
    repayMode: 'manual',
    remindDaysJson: '[3,1,0]',
    remindTimeHhmm: '09:00',
    active: true,
    ...overrides
  }
}

function makeStatement(overrides: Partial<CardStatementRecord> = {}): CardStatementRecord {
  const prior = overrides.priorBalanceCarriedMinor ?? 0
  const newCharges = overrides.newChargesMinor ?? toMinorUnits('1000', 'CNY')
  const adjustments = overrides.adjustmentsMinor ?? 0
  return {
    id: 'stmt-1',
    cardId: 'card-1',
    cycleKey: '2026-11',
    statementDate: '2026-11-25',
    dueDate: '2026-12-13',
    currency: 'CNY',
    linkedCashAccountIdSnapshot: 'acc-cash-1',
    priorBalanceCarriedMinor: prior,
    newChargesMinor: newCharges,
    adjustmentsMinor: adjustments,
    statementTotalMinor: overrides.statementTotalMinor ?? computeStatementTotalMinor(prior, newCharges, adjustments),
    unbilledAmountMinor: 0,
    status: 'billed',
    ...overrides
  }
}

describe('obligations engine — Spec V2.2 3-layer credit cards & cumulative shortfalls', () => {
  it('handles Review Focus #2: leap-year clamping & year-boundary cycle keys accurately', () => {
    const endOfMonthCard = makeCard({
      statementDay: 31,
      dueDayType: 'fixed_day',
      dueDayValue: 10,
      dueMonthOffset: 'next_month'
    })

    // Non-leap Feb 2026 -> clamped to 2026-02-28 (never rolls into March)
    const feb2026 = computeStatementDates(endOfMonthCard, 2026, 2)
    expect(feb2026.cycleKey).toBe('2026-02')
    expect(feb2026.statementDate).toBe('2026-02-28')
    expect(feb2026.dueDate).toBe('2026-03-10')

    // Leap Feb 2028 -> clamped to 2028-02-29
    const feb2028 = computeStatementDates(endOfMonthCard, 2028, 2)
    expect(feb2028.cycleKey).toBe('2028-02')
    expect(feb2028.statementDate).toBe('2028-02-29')
    expect(feb2028.dueDate).toBe('2028-03-10')

    // Year boundary: 2026-12-31 statement + fixed due_day = 10 (next_month) => dueDate 2027-01-10, cycleKey 2026-12
    const dec2026 = computeStatementDates(endOfMonthCard, 2026, 12)
    expect(dec2026.cycleKey).toBe('2026-12')
    expect(dec2026.statementDate).toBe('2026-12-31')
    expect(dec2026.dueDate).toBe('2027-01-10')

    // Also verify auto offset across year boundary
    const autoOffsetDec = computeStatementDates(
      makeCard({ statementDay: 31, dueDayType: 'fixed_day', dueDayValue: 10, dueMonthOffset: 'auto' }),
      2026,
      12
    )
    expect(autoOffsetDec).toEqual({
      cycleKey: '2026-12',
      statementDate: '2026-12-31',
      dueDate: '2027-01-10'
    })

    // Fixed due_day = 31 rolling from Jan into Feb clamps cleanly (never March)
    const janIntoFeb2026 = computeStatementDates(
      makeCard({ statementDay: 15, dueDayType: 'fixed_day', dueDayValue: 31, dueMonthOffset: 'next_month' }),
      2026,
      1
    )
    expect(janIntoFeb2026.dueDate).toBe('2026-02-28')

    const janIntoFeb2028 = computeStatementDates(
      makeCard({ statementDay: 15, dueDayType: 'fixed_day', dueDayValue: 31, dueMonthOffset: 'next_month' }),
      2028,
      1
    )
    expect(janIntoFeb2028.dueDate).toBe('2028-02-29')

    // Days-after-statement rule across year boundary
    const daysAfterCard = makeCard({
      statementDay: 20,
      dueDayType: 'days_after_statement',
      dueDayValue: 20,
      dueMonthOffset: 'auto'
    })
    const decDaysAfter = computeStatementDates(daysAfterCard, 2026, 12)
    expect(decDaysAfter.cycleKey).toBe('2026-12')
    expect(decDaysAfter.statementDate).toBe('2026-12-20')
    expect(decDaysAfter.dueDate).toBe('2027-01-09')

    // Recurring day-of-month clamping
    expect(computeRecurringDueDate(31, 2026, 2)).toEqual({ cycleKey: '2026-02', dueDate: '2026-02-28' })
    expect(computeRecurringDueDate(31, 2028, 2)).toEqual({ cycleKey: '2028-02', dueDate: '2028-02-29' })
    expect(addDaysIso('2026-12-31', 1)).toBe('2027-01-01')
  })

  it('handles partial repayments, single-payment reversal, and duplicate idempotency_key suppression', () => {
    // Spec §4.3: bill 1,000 -> pay 400 -> pay 300 -> reverse first 400 => paid 300, unpaid 700
    const stmt = makeStatement({
      id: 'stmt-1',
      newChargesMinor: toMinorUnits('1000', 'CNY'),
      dueDate: '2026-12-20'
    })

    const p1: RepaymentPaymentRecord = {
      id: 'pay-1',
      targetKind: 'card_statement',
      statementId: 'stmt-1',
      obligationInstanceId: null,
      cycleKey: '2026-11',
      ledgerEventId: 'ev-1',
      idempotencyKey: 'idem-pay-1',
      billCurrency: 'CNY',
      billOffsetMinor: toMinorUnits('400', 'CNY'),
      cashCurrency: 'CNY',
      cashDeductedMinor: toMinorUnits('400', 'CNY'),
      fxRateMicros: FX_SCALE,
      paidAt: '2026-12-05T10:00:00Z',
      status: 'reversed', // first 400 reversed
      reversesPaymentId: null
    }
    const p2: RepaymentPaymentRecord = {
      id: 'pay-2',
      targetKind: 'card_statement',
      statementId: 'stmt-1',
      obligationInstanceId: null,
      cycleKey: '2026-11',
      ledgerEventId: 'ev-2',
      idempotencyKey: 'idem-pay-2',
      billCurrency: 'CNY',
      billOffsetMinor: toMinorUnits('300', 'CNY'),
      cashCurrency: 'CNY',
      cashDeductedMinor: toMinorUnits('300', 'CNY'),
      fxRateMicros: FX_SCALE,
      paidAt: '2026-12-06T10:00:00Z',
      status: 'active',
      reversesPaymentId: null
    }
    // Duplicate submission with same idempotencyKey as p2
    const p2Dup: RepaymentPaymentRecord = {
      ...p2,
      id: 'pay-2-dup',
      ledgerEventId: 'ev-2-dup'
    }

    const allocations: PaymentAllocationRecord[] = [
      { paymentId: 'pay-1', statementId: 'stmt-1', allocatedMinor: toMinorUnits('400', 'CNY') },
      { paymentId: 'pay-2', statementId: 'stmt-1', allocatedMinor: toMinorUnits('300', 'CNY') },
      { paymentId: 'pay-2-dup', statementId: 'stmt-1', allocatedMinor: toMinorUnits('300', 'CNY') }
    ]

    const result = computeCardDebtAndAllocations([stmt], [p1, p2, p2Dup], allocations, '2026-12-10')
    expect(result.totalUnpaidMinor).toBe(toMinorUnits('700', 'CNY'))
    expect(result.perStatementRemaining).toHaveLength(1)
    expect(result.perStatementRemaining[0].allocatedPaidMinor).toBe(toMinorUnits('300', 'CNY'))
    expect(result.perStatementRemaining[0].remainingMinor).toBe(toMinorUnits('700', 'CNY'))
    expect(result.perStatementRemaining[0].status).toBe('partial')

    // Planning a duplicate repayment with existing idempotencyKey is ignored cleanly
    const dupPlan = planRepayment({
      existingPayments: [p1, p2],
      openStatements: result.perStatementRemaining,
      paymentId: 'pay-dup-attempt',
      ledgerEventId: 'ev-dup',
      targetKind: 'card_statement',
      statementId: 'stmt-1',
      cycleKey: '2026-11',
      billCurrency: 'CNY',
      billOffsetMinor: toMinorUnits('300', 'CNY'),
      cashCurrency: 'CNY',
      cashDeductedMinor: toMinorUnits('300', 'CNY'),
      fxRateMicros: FX_SCALE,
      paidAt: '2026-12-06T10:01:00Z',
      idempotencyKey: 'idem-pay-2'
    })
    expect(dupPlan.isDuplicate).toBe(true)
    expect(dupPlan.allocations).toEqual([])
    expect(dupPlan.existingPayment?.id).toBe('pay-2')
  })

  it('prevents rollover double-counting and allocates payment FIFO across cycles', () => {
    // Spec §4.3: Cycle 1 unpaid 600; Cycle 2 bank bill total 1,100 (prior_balance_carried = 600, new_charges = 500)
    // => total card debt = 1,100 (NOT 1,700), Cycle 1 retains original due date;
    // paying 700 allocates 600 to Cycle 1 + 100 to Cycle 2 => remaining 400.
    const cycle1 = makeStatement({
      id: 'stmt-c1',
      cycleKey: '2026-10',
      statementDate: '2026-10-25',
      dueDate: '2026-11-13',
      priorBalanceCarriedMinor: 0,
      newChargesMinor: toMinorUnits('600', 'CNY'),
      adjustmentsMinor: 0
    })
    const cycle2 = makeStatement({
      id: 'stmt-c2',
      cycleKey: '2026-11',
      statementDate: '2026-11-25',
      dueDate: '2026-12-13',
      priorBalanceCarriedMinor: toMinorUnits('600', 'CNY'),
      newChargesMinor: toMinorUnits('500', 'CNY'),
      adjustmentsMinor: 0,
      statementTotalMinor: toMinorUnits('1100', 'CNY')
    })

    const beforePay = computeCardDebtAndAllocations([cycle1, cycle2], [], [], '2026-11-26')
    expect(beforePay.totalUnpaidMinor).toBe(toMinorUnits('1100', 'CNY')) // NEVER 1,700!
    const c1Info = beforePay.perStatementRemaining.find((s) => s.statementId === 'stmt-c1')!
    const c2Info = beforePay.perStatementRemaining.find((s) => s.statementId === 'stmt-c2')!
    expect(c1Info.remainingMinor).toBe(toMinorUnits('600', 'CNY'))
    expect(c1Info.dueDate).toBe('2026-11-13') // Retains original due date!
    expect(c1Info.isOverdue).toBe(true)
    expect(c2Info.remainingMinor).toBe(toMinorUnits('500', 'CNY'))
    expect(c2Info.dueDate).toBe('2026-12-13')
    expect(c2Info.isOverdue).toBe(false)

    // Pay 700 -> FIFO allocates 600 to Cycle 1 + 100 to Cycle 2
    const fifoAllocs = allocatePaymentFifo(beforePay.perStatementRemaining, toMinorUnits('700', 'CNY'), 'pay-700')
    expect(fifoAllocs).toEqual([
      { paymentId: 'pay-700', statementId: 'stmt-c1', allocatedMinor: toMinorUnits('600', 'CNY') },
      { paymentId: 'pay-700', statementId: 'stmt-c2', allocatedMinor: toMinorUnits('100', 'CNY') }
    ])

    const pay700: RepaymentPaymentRecord = {
      id: 'pay-700',
      targetKind: 'card_statement',
      statementId: null,
      obligationInstanceId: null,
      cycleKey: '2026-11',
      ledgerEventId: 'ev-700',
      idempotencyKey: 'idem-700',
      billCurrency: 'CNY',
      billOffsetMinor: toMinorUnits('700', 'CNY'),
      cashCurrency: 'CNY',
      cashDeductedMinor: toMinorUnits('700', 'CNY'),
      fxRateMicros: FX_SCALE,
      paidAt: '2026-11-26T12:00:00Z',
      status: 'active',
      reversesPaymentId: null
    }

    const afterPay = computeCardDebtAndAllocations([cycle1, cycle2], [pay700], fifoAllocs, '2026-11-26')
    expect(afterPay.totalUnpaidMinor).toBe(toMinorUnits('400', 'CNY'))
    expect(afterPay.perStatementRemaining.find((s) => s.statementId === 'stmt-c1')?.remainingMinor).toBe(0)
    expect(afterPay.perStatementRemaining.find((s) => s.statementId === 'stmt-c1')?.status).toBe('paid')
    expect(afterPay.perStatementRemaining.find((s) => s.statementId === 'stmt-c2')?.remainingMinor).toBe(
      toMinorUnits('400', 'CNY')
    )
    expect(afterPay.perStatementRemaining.find((s) => s.statementId === 'stmt-c2')?.status).toBe('partial')
  })

  it('preserves frozen obligation_instances across template updates and excludes dca & fixed_maturity', () => {
    // Spec §3.3 & §4.3: Dec mandatory bill 1,000 unpaid + Jan template updated to 1,200 => total reserved 2,200
    // dca & fixed_maturity are EXCLUDED from mandatory reserve (only other_mandatory reserves cash)
    const mandatoryTemplateV1: RecurringObligationRecord = {
      id: 'ob-rent',
      name: '物业与保费',
      kind: 'other_mandatory',
      targetAssetId: null,
      linkedCashAccountId: 'acc-bank-1',
      amountMinor: toMinorUnits('1000', 'CNY'),
      currency: 'CNY',
      dayOfMonth: 15,
      repayMode: 'manual',
      remindDaysJson: '[3,1,0]',
      remindTimeHhmm: '09:00',
      active: true
    }

    const decInstance = buildFrozenObligationInstance(mandatoryTemplateV1, 2026, 12, 'inst-2026-12')
    // Template amount later updated to 1,200 for January onward
    const mandatoryTemplateV2: RecurringObligationRecord = {
      ...mandatoryTemplateV1,
      amountMinor: toMinorUnits('1200', 'CNY')
    }
    const janInstance = buildFrozenObligationInstance(mandatoryTemplateV2, 2027, 1, 'inst-2027-01')

    // Dec instance remains frozen at 1,000 even though template is now 1,200
    expect(decInstance.expectedAmountMinor).toBe(toMinorUnits('1000', 'CNY'))
    expect(janInstance.expectedAmountMinor).toBe(toMinorUnits('1200', 'CNY'))

    const dcaTemplate: RecurringObligationRecord = {
      id: 'ob-dca',
      name: '标普500定投',
      kind: 'dca',
      targetAssetId: 'asset-voo',
      linkedCashAccountId: 'acc-bank-1',
      amountMinor: toMinorUnits('3000', 'CNY'),
      currency: 'CNY',
      dayOfMonth: 10,
      repayMode: 'manual',
      remindDaysJson: '[1,0]',
      remindTimeHhmm: '09:00',
      active: true
    }
    const maturityTemplate: RecurringObligationRecord = {
      id: 'ob-maturity',
      name: '大额存单到期',
      kind: 'fixed_maturity',
      targetAssetId: 'asset-cd',
      linkedCashAccountId: 'acc-bank-1',
      amountMinor: toMinorUnits('50000', 'CNY'),
      currency: 'CNY',
      dayOfMonth: 20,
      repayMode: 'manual',
      remindDaysJson: '[3,0]',
      remindTimeHhmm: '09:00',
      active: true
    }

    const dcaInst = buildFrozenObligationInstance(dcaTemplate, 2027, 1, 'inst-dca-jan')
    const maturityInst = buildFrozenObligationInstance(maturityTemplate, 2027, 1, 'inst-mat-jan')

    const cashBalances: CashAccountBalance[] = [
      {
        accountId: 'acc-bank-1',
        currency: 'CNY',
        groupId: 'grp-1',
        includeInInvestment: true,
        isLiquidCash: true,
        totalMinor: toMinorUnits('5000', 'CNY'),
        frozenMinor: 0,
        availableMinor: toMinorUnits('5000', 'CNY'),
        reconciliationDiscrepancyMinor: 0,
        latestCheckpointDate: '2027-01-01'
      }
    ]

    const metrics = computeCashMetricsAndShortfalls({
      cashBalances,
      statements: [],
      recurringObligations: [mandatoryTemplateV2, dcaTemplate, maturityTemplate],
      obligationInstances: [decInstance, janInstance, dcaInst, maturityInst],
      asOfDate: '2027-01-05',
      windowDays: 30,
      fxRates: {},
      baseCurrency: 'CNY'
    })

    // Dec (overdue 1,000) + Jan (due within 30d 1,200) = 2,200; DCA (3,000) & fixed_maturity (50,000) excluded!
    expect(metrics.totalMandatoryReservedBaseMinor).toBe(toMinorUnits('2200', 'CNY'))
    expect(metrics.reservedByAccountCurrency['acc-bank-1:CNY']).toBe(toMinorUnits('2200', 'CNY'))
    expect(metrics.familyRealInvestableBaseMinor).toBe(toMinorUnits('2800', 'CNY'))
    expect(metrics.accountShortfalls).toEqual([])
  })

  it('detects shared account cumulative shortfall accounting for frozen balance & overdue bills from yesterday', () => {
    // Spec §4.3: account total 1,600 with frozen 600 (available 1,000), two cards due same day for 700 & 600
    // => alerts account shortfall 300; overdue unpaid bills from yesterday ALWAYS included.
    const cashBalances: CashAccountBalance[] = [
      {
        accountId: 'acc-shared',
        currency: 'CNY',
        groupId: 'grp-1',
        includeInInvestment: true,
        isLiquidCash: true,
        totalMinor: toMinorUnits('1600', 'CNY'),
        frozenMinor: toMinorUnits('600', 'CNY'),
        availableMinor: toMinorUnits('1000', 'CNY'),
        reconciliationDiscrepancyMinor: 0,
        latestCheckpointDate: '2026-12-10'
      }
    ]

    const stmtCardA = makeStatement({
      id: 'stmt-a',
      cardId: 'card-a',
      cycleKey: '2026-11',
      dueDate: '2026-12-15',
      linkedCashAccountIdSnapshot: 'acc-shared',
      newChargesMinor: toMinorUnits('700', 'CNY')
    })
    const stmtCardB = makeStatement({
      id: 'stmt-b',
      cardId: 'card-b',
      cycleKey: '2026-11',
      dueDate: '2026-12-15',
      linkedCashAccountIdSnapshot: 'acc-shared',
      newChargesMinor: toMinorUnits('600', 'CNY')
    })

    const metricsSameDay = computeCashMetricsAndShortfalls({
      cashBalances,
      cards: [
        makeCard({ id: 'card-a', cardName: '招行卡' }),
        makeCard({ id: 'card-b', cardName: '中信卡' })
      ],
      statements: [stmtCardA, stmtCardB],
      recurringObligations: [],
      obligationInstances: [],
      asOfDate: '2026-12-11',
      windowDays: 30,
      fxRates: {},
      baseCurrency: 'CNY'
    })

    expect(metricsSameDay.accountShortfalls).toHaveLength(1)
    expect(metricsSameDay.accountShortfalls[0]).toMatchObject({
      accountId: 'acc-shared',
      currency: 'CNY',
      availableCashMinor: toMinorUnits('1000', 'CNY'),
      frozenCashMinor: toMinorUnits('600', 'CNY'),
      totalDueMinor: toMinorUnits('1300', 'CNY'),
      shortfallMinor: toMinorUnits('300', 'CNY')
    })
    expect(metricsSameDay.accountShortfalls[0].items).toHaveLength(2)
    // Clamped to 0 at family level while shortfall stays explicit
    expect(metricsSameDay.familyRealInvestableBaseMinor).toBe(0)

    // Now add an overdue bill from yesterday (even with windowDays = 1, yesterday's overdue bill MUST be included)
    const overdueYesterday = makeStatement({
      id: 'stmt-overdue',
      cardId: 'card-c',
      cycleKey: '2026-10',
      dueDate: '2026-12-10',
      linkedCashAccountIdSnapshot: 'acc-shared',
      newChargesMinor: toMinorUnits('200', 'CNY')
    })
    const metricsWithOverdue = computeCashMetricsAndShortfalls({
      cashBalances,
      statements: [stmtCardA, stmtCardB, overdueYesterday],
      recurringObligations: [],
      obligationInstances: [],
      asOfDate: '2026-12-11',
      windowDays: 1, // Future 12-15 excluded, but 12-10 overdue MUST be included!
      fxRates: {},
      baseCurrency: 'CNY'
    })
    expect(metricsWithOverdue.reservedByAccountCurrency['acc-shared:CNY']).toBe(toMinorUnits('200', 'CNY'))
    const schedules = computeAccountCashSchedules({
      cashBalances,
      statements: [stmtCardA, stmtCardB, overdueYesterday],
      recurringObligations: [],
      obligationInstances: [],
      asOfDate: '2026-12-11',
      windowDays: 30,
      fxRates: {},
      baseCurrency: 'CNY'
    })
    expect(schedules[0].totalDueMinor).toBe(toMinorUnits('1500', 'CNY'))
    expect(schedules[0].shortfallMinor).toBe(toMinorUnits('500', 'CNY'))
    expect(schedules[0].items[0].isOverdue).toBe(true)
    expect(schedules[0].items[0].dueDate).toBe('2026-12-10')
  })

  it('preserves explicit cross-currency repayment bill_offset_minor, cash_deducted_minor & fx_rate_micros', () => {
    const usdStmt = makeStatement({
      id: 'stmt-usd-1',
      cardId: 'card-usd',
      currency: 'USD',
      newChargesMinor: toMinorUnits('100', 'USD'),
      dueDate: '2026-12-20'
    })
    const openBefore = computeCardDebtAndAllocations([usdStmt], [], [], '2026-12-10')

    // User pays $100.00 USD bill using ¥724.50 CNY bank cash at actual bank FX 7.245000
    const planned = planRepayment({
      existingPayments: [],
      openStatements: openBefore.perStatementRemaining,
      paymentId: 'pay-fx-1',
      ledgerEventId: 'ev-fx-1',
      targetKind: 'card_statement',
      statementId: 'stmt-usd-1',
      cycleKey: '2026-11',
      billCurrency: 'USD',
      billOffsetMinor: toMinorUnits('100', 'USD'),
      cashCurrency: 'CNY',
      cashDeductedMinor: toMinorUnits('724.50', 'CNY'),
      fxRateMicros: toFxMicros('7.245000'),
      paidAt: '2026-12-10T09:30:00Z',
      idempotencyKey: 'idem-fx-1'
    })

    expect(planned.isDuplicate).toBe(false)
    expect(planned.payment).not.toBeNull()
    expect(planned.payment?.billCurrency).toBe('USD')
    expect(planned.payment?.billOffsetMinor).toBe(10_000)
    expect(planned.payment?.cashCurrency).toBe('CNY')
    expect(planned.payment?.cashDeductedMinor).toBe(72_450)
    expect(planned.payment?.fxRateMicros).toBe(7_245_000)
    expect(planned.allocations).toEqual([
      { paymentId: 'pay-fx-1', statementId: 'stmt-usd-1', allocatedMinor: 10_000 }
    ])

    const after = computeCardDebtAndAllocations([usdStmt], [planned.payment!], planned.allocations, '2026-12-10')
    expect(after.totalUnpaidMinor).toBe(0)
    expect(after.perStatementRemaining[0].status).toBe('paid')
  })

  it('computes portfolio deployable cash after bill reserve & auto-debit check boundaries', () => {
    const cashBalances: CashAccountBalance[] = [
      {
        accountId: 'acc-inv',
        currency: 'CNY',
        groupId: 'grp-core',
        includeInInvestment: true,
        isLiquidCash: true,
        totalMinor: toMinorUnits('2000', 'CNY'),
        frozenMinor: 0,
        availableMinor: toMinorUnits('2000', 'CNY'),
        reconciliationDiscrepancyMinor: 0,
        latestCheckpointDate: '2026-12-10'
      },
      {
        accountId: 'acc-non-inv',
        currency: 'CNY',
        groupId: 'grp-home',
        includeInInvestment: false,
        isLiquidCash: true,
        totalMinor: toMinorUnits('9000', 'CNY'),
        frozenMinor: 0,
        availableMinor: toMinorUnits('9000', 'CNY'),
        reconciliationDiscrepancyMinor: 0,
        latestCheckpointDate: '2026-12-10'
      }
    ]
    const reserved = { 'acc-inv:CNY': toMinorUnits('1000', 'CNY') }
    const deployable = computePortfolioDeployableCashBaseMinor(cashBalances, reserved, 'ALL', {}, 'CNY')
    expect(deployable.totalPortfolioCashBaseMinor).toBe(toMinorUnits('2000', 'CNY'))
    expect(deployable.reservedPortfolioBillsBaseMinor).toBe(toMinorUnits('1000', 'CNY'))
    expect(deployable.deployableCashBaseMinor).toBe(toMinorUnits('1000', 'CNY'))

    // Auto-debit never silently writes off; on dueDate enters pending_verification
    expect(computeAutoDebitCheckStatus('2026-12-11', '2026-12-11', 0)).toBe('pending_verification')
    expect(computeAutoDebitCheckStatus('2026-12-10', '2026-12-11', 0)).toBe('overdue_unverified')
    expect(computeAutoDebitCheckStatus('2026-12-14', '2026-12-11', 30_000)).toBe('projected_shortfall')
    expect(computeAutoDebitCheckStatus('2026-12-14', '2026-12-11', 0)).toBe('projected_covered')
  })

  it('handles timezone date resolution, reversal via reversesPaymentId, multi-currency accounts & partial obligation repayment', () => {
    // UTC 18:00 on Dec 31 is Jan 1 in Asia/Shanghai (UTC+8)
    expect(getTodayIsoInTimezone('2026-12-31T18:00:00Z', 'Asia/Shanghai')).toBe('2027-01-01')
    expect(getTodayIsoInTimezone('2026-12-31T18:00:00Z', 'UTC')).toBe('2026-12-31')

    // Same-month due rule & 30-day month clamping
    const sameMonthCard = makeCard({
      statementDay: 5,
      dueDayType: 'fixed_day',
      dueDayValue: 31,
      dueMonthOffset: 'auto'
    })
    expect(computeStatementDates(sameMonthCard, 2026, 4)).toEqual({
      cycleKey: '2026-04',
      statementDate: '2026-04-05',
      dueDate: '2026-04-30'
    })

    // Reversal via linked reversal record (reversesPaymentId) cancels original payment cleanly
    const stmt = makeStatement({ id: 'stmt-rev', newChargesMinor: toMinorUnits('1000', 'CNY'), adjustmentsMinor: -toMinorUnits('100', 'CNY') })
    const origPay: RepaymentPaymentRecord = {
      id: 'p-orig',
      targetKind: 'card_statement',
      statementId: 'stmt-rev',
      obligationInstanceId: null,
      cycleKey: '2026-11',
      ledgerEventId: 'ev-a',
      idempotencyKey: 'k-orig',
      billCurrency: 'CNY',
      billOffsetMinor: toMinorUnits('400', 'CNY'),
      cashCurrency: 'CNY',
      cashDeductedMinor: toMinorUnits('400', 'CNY'),
      fxRateMicros: FX_SCALE,
      paidAt: '2026-12-01T00:00:00Z',
      status: 'active',
      reversesPaymentId: null
    }
    const revPay: RepaymentPaymentRecord = {
      ...origPay,
      id: 'p-rev',
      ledgerEventId: 'ev-b',
      idempotencyKey: 'k-rev',
      reversesPaymentId: 'p-orig'
    }
    const debt = computeCardDebtAndAllocations([stmt], [origPay, revPay], [], '2026-12-05')
    // 1,000 newCharges - 100 refund adjustment = 900 unpaid after payment reversal
    expect(debt.totalUnpaidMinor).toBe(toMinorUnits('900', 'CNY'))

    // Multi-currency single bank account + abundant second account still flags shortfall on Account 1
    const obTemplate: RecurringObligationRecord = {
      id: 'ob-usd',
      name: '海外保险',
      kind: 'other_mandatory',
      targetAssetId: null,
      linkedCashAccountId: 'acc-multi',
      amountMinor: toMinorUnits('100', 'USD'),
      currency: 'USD',
      dayOfMonth: 15,
      repayMode: 'manual',
      remindDaysJson: '[3,0]',
      remindTimeHhmm: '09:00',
      active: true
    }
    const obInst = buildFrozenObligationInstance(obTemplate, 2026, 12, 'inst-usd-12')
    const partialObPay: RepaymentPaymentRecord = {
      id: 'p-ob-1',
      targetKind: 'obligation_instance',
      statementId: null,
      obligationInstanceId: 'inst-usd-12',
      cycleKey: '2026-12',
      ledgerEventId: 'ev-ob-1',
      idempotencyKey: 'k-ob-1',
      billCurrency: 'USD',
      billOffsetMinor: toMinorUnits('40', 'USD'),
      cashCurrency: 'USD',
      cashDeductedMinor: toMinorUnits('40', 'USD'),
      fxRateMicros: FX_SCALE,
      paidAt: '2026-12-05T00:00:00Z',
      status: 'active',
      reversesPaymentId: null
    }

    const metrics = computeCashMetricsAndShortfalls({
      cashBalances: [
        {
          accountId: 'acc-multi',
          currency: 'USD',
          groupId: 'grp-1',
          includeInInvestment: true,
          isLiquidCash: true,
          totalMinor: toMinorUnits('20', 'USD'),
          frozenMinor: 0,
          availableMinor: toMinorUnits('20', 'USD'),
          reconciliationDiscrepancyMinor: 0,
          latestCheckpointDate: '2026-12-10'
        },
        {
          accountId: 'acc-multi',
          currency: 'CNY',
          groupId: 'grp-1',
          includeInInvestment: true,
          isLiquidCash: true,
          totalMinor: toMinorUnits('10000', 'CNY'),
          frozenMinor: 0,
          availableMinor: toMinorUnits('10000', 'CNY'),
          reconciliationDiscrepancyMinor: 0,
          latestCheckpointDate: '2026-12-10'
        }
      ],
      statements: [],
      payments: [partialObPay],
      recurringObligations: [obTemplate],
      obligationInstances: [obInst],
      asOfDate: '2026-12-11',
      windowDays: 30,
      fxRates: { 'USD/CNY': toFxMicros('7.20') },
      baseCurrency: 'CNY'
    })

    // Remaining USD obligation = 100 - 40 = $60; USD available = $20 => USD shortfall = $40 even though CNY has ¥10,000!
    expect(metrics.accountShortfalls).toHaveLength(1)
    expect(metrics.accountShortfalls[0]).toMatchObject({
      accountId: 'acc-multi',
      currency: 'USD',
      totalDueMinor: toMinorUnits('60', 'USD'),
      availableCashMinor: toMinorUnits('20', 'USD'),
      shortfallMinor: toMinorUnits('40', 'USD')
    })
    // Family investable: (20*7.2 + 10000) - (60*7.2) = 10144 - 432 = ¥9,712.00
    expect(metrics.totalMandatoryReservedBaseMinor).toBe(toMinorUnits('432', 'CNY'))
    expect(metrics.familyRealInvestableBaseMinor).toBe(toMinorUnits('9712', 'CNY'))
  })

  it('Invariant: rejects over-repayment on settled statements & obligation instances with OVERPAYMENT_ERROR', () => {
    const stmt = makeStatement({ id: 'stmt-100', newChargesMinor: toMinorUnits('100', 'CNY') })
    const firstPlan = planRepayment({
      existingPayments: [],
      openStatements: computeCardDebtAndAllocations([stmt], [], [], '2026-12-10').perStatementRemaining,
      paymentId: 'pay-a',
      ledgerEventId: 'ev-a',
      targetKind: 'card_statement',
      cardId: 'card-1',
      statementId: 'stmt-100',
      cycleKey: '2026-11',
      billCurrency: 'CNY',
      billOffsetMinor: toMinorUnits('100', 'CNY'),
      cashCurrency: 'CNY',
      cashDeductedMinor: toMinorUnits('100', 'CNY'),
      fxRateMicros: FX_SCALE,
      paidAt: '2026-12-10T10:00:00Z',
      idempotencyKey: 'idem-a'
    })
    expect(firstPlan.isDuplicate).toBe(false)

    // After first payment settles the 100 bill, remaining is 0 -> second payment with NEW idempotencyKey MUST throw!
    const afterFirst = computeCardDebtAndAllocations(
      [stmt],
      [firstPlan.payment!],
      firstPlan.allocations,
      '2026-12-10'
    )
    expect(afterFirst.totalUnpaidMinor).toBe(0)

    let caughtSettled: unknown
    try {
      planRepayment({
        existingPayments: [firstPlan.payment!],
        openStatements: afterFirst.perStatementRemaining,
        paymentId: 'pay-b',
        ledgerEventId: 'ev-b',
        targetKind: 'card_statement',
        cardId: 'card-1',
        statementId: 'stmt-100',
        cycleKey: '2026-11',
        billCurrency: 'CNY',
        billOffsetMinor: toMinorUnits('100', 'CNY'),
        cashCurrency: 'CNY',
        cashDeductedMinor: toMinorUnits('100', 'CNY'),
        fxRateMicros: FX_SCALE,
        paidAt: '2026-12-10T10:05:00Z',
        idempotencyKey: 'idem-b'
      })
    } catch (err) {
      caughtSettled = err
    }
    expect(caughtSettled).toBeInstanceOf(ObligationEngineError)
    expect((caughtSettled as ObligationEngineError).code).toBe(OVERPAYMENT_ERROR)

    // Empty openStatements array must ALSO throw (never fall back to blind full allocation)
    expect(() =>
      planRepayment({
        existingPayments: [],
        openStatements: [],
        paymentId: 'pay-c',
        ledgerEventId: 'ev-c',
        targetKind: 'card_statement',
        statementId: 'stmt-100',
        cycleKey: '2026-11',
        billCurrency: 'CNY',
        billOffsetMinor: toMinorUnits('100', 'CNY'),
        cashCurrency: 'CNY',
        cashDeductedMinor: toMinorUnits('100', 'CNY'),
        fxRateMicros: FX_SCALE,
        paidAt: '2026-12-10T10:06:00Z',
        idempotencyKey: 'idem-c'
      })
    ).toThrow(OVERPAYMENT_ERROR)

    // Obligation instance paid/skipped or over-paid rejected cleanly
    expect(() =>
      planRepayment({
        existingPayments: [],
        paymentId: 'pay-ob-over',
        ledgerEventId: 'ev-ob-over',
        targetKind: 'obligation_instance',
        obligationInstanceId: 'inst-1',
        instanceStatus: 'skipped',
        instanceRemainingMinor: toMinorUnits('50', 'CNY'),
        cycleKey: '2026-12',
        billCurrency: 'CNY',
        billOffsetMinor: toMinorUnits('50', 'CNY'),
        cashCurrency: 'CNY',
        cashDeductedMinor: toMinorUnits('50', 'CNY'),
        fxRateMicros: FX_SCALE,
        paidAt: '2026-12-10T10:07:00Z',
        idempotencyKey: 'idem-ob-over'
      })
    ).toThrow(OVERPAYMENT_ERROR)
  })

  it('Invariant: includes zero-cash investment accounts in portfolio deployable & bill shortfall union', () => {
    // Account has ZERO cash entries (not present in cashBalances), yet has ¥100 due bill reserved
    const reserved = { 'acc-zero-cash:CNY': toMinorUnits('100', 'CNY') }
    const metrics = computePortfolioDeployableCashBaseMinor(
      [],
      reserved,
      'grp-core',
      {},
      'CNY',
      [{ id: 'acc-zero-cash', groupId: 'grp-core', includeInInvestment: true }]
    )
    expect(metrics.totalPortfolioCashBaseMinor).toBe(0)
    expect(metrics.availablePortfolioCashBaseMinor).toBe(0)
    expect(metrics.reservedPortfolioBillsBaseMinor).toBe(toMinorUnits('100', 'CNY'))
    expect(metrics.shortfallPortfolioBillsBaseMinor).toBe(toMinorUnits('100', 'CNY'))
    expect(metrics.deployableCashBaseMinor).toBe(0)
  })

  it('Hardening: assertStatementFloorValid rejects lowering statement principal below active allocated payments', () => {
    // 100 bill already paid 100 -> editing newChargesMinor to 50 MUST throw OVERPAYMENT_ERROR
    expect(() =>
      assertStatementFloorValid(toMinorUnits('50', 'CNY'), 0, toMinorUnits('100', 'CNY'))
    ).toThrow(OVERPAYMENT_ERROR)

    // Negative adjustment pulling principal from 100 down to 80 below paid 100 MUST also throw
    expect(() =>
      assertStatementFloorValid(
        toMinorUnits('100', 'CNY'),
        -toMinorUnits('20', 'CNY'),
        toMinorUnits('100', 'CNY')
      )
    ).toThrow(OVERPAYMENT_ERROR)

    // Exact match (principal === allocated) or higher principal succeeds cleanly
    expect(() =>
      assertStatementFloorValid(toMinorUnits('100', 'CNY'), 0, toMinorUnits('100', 'CNY'))
    ).not.toThrow()
    expect(() =>
      assertStatementFloorValid(toMinorUnits('120', 'CNY'), 0, toMinorUnits('100', 'CNY'))
    ).not.toThrow()

    // R2 #20 defense-in-depth: planRepayment rejects 1 cent settling ¥100 same-currency bill
    const stmt100 = makeStatement({ id: 'stmt-cons', newChargesMinor: toMinorUnits('100', 'CNY') })
    const open = computeCardDebtAndAllocations([stmt100], [], [], '2026-12-10').perStatementRemaining
    expect(() =>
      planRepayment({
        existingPayments: [],
        openStatements: open,
        paymentId: 'pay-bad-cons',
        ledgerEventId: 'ev-bad-cons',
        targetKind: 'card_statement',
        statementId: 'stmt-cons',
        cycleKey: '2026-11',
        billCurrency: 'CNY',
        billOffsetMinor: toMinorUnits('100', 'CNY'),
        cashCurrency: 'CNY',
        cashDeductedMinor: 1, // 1 cent cannot settle ¥100!
        fxRateMicros: FX_SCALE,
        paidAt: '2026-12-10T10:00:00Z',
        idempotencyKey: 'idem-bad-cons'
      })
    ).toThrow('INVALID_ALLOCATION')
  })

  it('Hardening: historical asOfDate queries exclude future repayments for both card statements and obligation instances', () => {
    // Exact Hardening:counterexample: 100 bill paid on Jan 20, queried as of Jan 15 => remaining 100, reserve 100!
    const stmt = makeStatement({
      id: 'stmt-jan',
      cycleKey: '2026-01',
      statementDate: '2026-01-05',
      dueDate: '2026-01-25',
      linkedCashAccountIdSnapshot: 'acc-cash-1',
      newChargesMinor: toMinorUnits('100', 'CNY'),
      status: 'paid'
    })
    const futurePay: RepaymentPaymentRecord = {
      id: 'pay-jan-20',
      targetKind: 'card_statement',
      statementId: 'stmt-jan',
      obligationInstanceId: null,
      cycleKey: '2026-01',
      ledgerEventId: 'ev-jan-20',
      idempotencyKey: 'idem-jan-20',
      billCurrency: 'CNY',
      billOffsetMinor: toMinorUnits('100', 'CNY'),
      cashCurrency: 'CNY',
      cashDeductedMinor: toMinorUnits('100', 'CNY'),
      fxRateMicros: FX_SCALE,
      paidAt: '2026-01-20T09:00:00Z',
      status: 'active',
      reversesPaymentId: null
    }
    const allocs: PaymentAllocationRecord[] = [
      { paymentId: 'pay-jan-20', statementId: 'stmt-jan', allocatedMinor: toMinorUnits('100', 'CNY') }
    ]

    // As of Jan 15 (before payment): remaining MUST be 100 and status NOT paid
    const asOfJan15 = computeCardDebtAndAllocations([stmt], [futurePay], allocs, '2026-01-15')
    expect(asOfJan15.totalUnpaidMinor).toBe(toMinorUnits('100', 'CNY'))
    expect(asOfJan15.perStatementRemaining[0].allocatedPaidMinor).toBe(0)
    expect(asOfJan15.perStatementRemaining[0].remainingMinor).toBe(toMinorUnits('100', 'CNY'))
    expect(asOfJan15.perStatementRemaining[0].status).toBe('billed')

    // As of Jan 20 (on payment date): remaining becomes 0 and status paid
    const asOfJan20 = computeCardDebtAndAllocations([stmt], [futurePay], allocs, '2026-01-20')
    expect(asOfJan20.totalUnpaidMinor).toBe(0)
    expect(asOfJan20.perStatementRemaining[0].allocatedPaidMinor).toBe(toMinorUnits('100', 'CNY'))
    expect(asOfJan20.perStatementRemaining[0].status).toBe('paid')

    // Also verify cash metrics / mandatory reserve as of Jan 15 includes BOTH the card bill AND a mandatory obligation paid Jan 20
    const rentTpl: RecurringObligationRecord = {
      id: 'ob-rent-jan',
      name: '物业费',
      kind: 'other_mandatory',
      targetAssetId: null,
      linkedCashAccountId: 'acc-cash-1',
      amountMinor: toMinorUnits('50', 'CNY'),
      currency: 'CNY',
      dayOfMonth: 25,
      repayMode: 'manual',
      remindDaysJson: '[3,0]',
      remindTimeHhmm: '09:00',
      active: true
    }
    const rentInst = {
      ...buildFrozenObligationInstance(rentTpl, 2026, 1, 'inst-rent-jan'),
      status: 'paid' as const
    }
    const futureObPay: RepaymentPaymentRecord = {
      id: 'pay-ob-jan-20',
      targetKind: 'obligation_instance',
      statementId: null,
      obligationInstanceId: 'inst-rent-jan',
      cycleKey: '2026-01',
      ledgerEventId: 'ev-ob-jan-20',
      idempotencyKey: 'idem-ob-jan-20',
      billCurrency: 'CNY',
      billOffsetMinor: toMinorUnits('50', 'CNY'),
      cashCurrency: 'CNY',
      cashDeductedMinor: toMinorUnits('50', 'CNY'),
      fxRateMicros: FX_SCALE,
      paidAt: '2026-01-20T09:05:00Z',
      status: 'active',
      reversesPaymentId: null
    }
    const cashBalances: CashAccountBalance[] = [
      {
        accountId: 'acc-cash-1',
        currency: 'CNY',
        groupId: 'grp-1',
        includeInInvestment: true,
        isLiquidCash: true,
        totalMinor: toMinorUnits('300', 'CNY'),
        frozenMinor: 0,
        availableMinor: toMinorUnits('300', 'CNY'),
        reconciliationDiscrepancyMinor: 0,
        latestCheckpointDate: '2026-01-15'
      }
    ]

    const metricsJan15 = computeCashMetricsAndShortfalls({
      cashBalances,
      statements: [stmt],
      payments: [futurePay, futureObPay],
      allocations: allocs,
      recurringObligations: [rentTpl],
      obligationInstances: [rentInst],
      asOfDate: '2026-01-15',
      windowDays: 30,
      fxRates: {},
      baseCurrency: 'CNY'
    })
    expect(metricsJan15.totalMandatoryReservedBaseMinor).toBe(toMinorUnits('150', 'CNY'))
    expect(metricsJan15.reservedByAccountCurrency['acc-cash-1:CNY']).toBe(toMinorUnits('150', 'CNY'))
    expect(metricsJan15.familyRealInvestableBaseMinor).toBe(toMinorUnits('150', 'CNY'))

    const metricsJan20 = computeCashMetricsAndShortfalls({
      cashBalances,
      statements: [stmt],
      payments: [futurePay, futureObPay],
      allocations: allocs,
      recurringObligations: [rentTpl],
      obligationInstances: [rentInst],
      asOfDate: '2026-01-20',
      windowDays: 30,
      fxRates: {},
      baseCurrency: 'CNY'
    })
    expect(metricsJan20.totalMandatoryReservedBaseMinor).toBe(0)
    expect(metricsJan20.familyRealInvestableBaseMinor).toBe(toMinorUnits('300', 'CNY'))
  })

  it('Hardening: preserves signed negative cash balances in portfolio deployable & family cash metrics (+100 / -80 => 20)', () => {
    // Exact Hardening:counterexample ①: Account A = +100 CNY, Account B = -80 CNY => net portfolio cash MUST be 20, NOT 100!
    const balances: CashAccountBalance[] = [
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

    const portfolioMetrics = computePortfolioDeployableCashBaseMinor(balances, {}, 'ALL', {}, 'CNY')
    expect(portfolioMetrics.totalPortfolioCashBaseMinor).toBe(toMinorUnits('20', 'CNY'))
    expect(portfolioMetrics.availablePortfolioCashBaseMinor).toBe(toMinorUnits('20', 'CNY'))
    expect(portfolioMetrics.deployableCashBaseMinor).toBe(toMinorUnits('20', 'CNY'))

    const cashMetrics = computeCashMetricsAndShortfalls({
      cashBalances: balances,
      statements: [],
      recurringObligations: [],
      obligationInstances: [],
      asOfDate: '2026-12-11',
      windowDays: 30,
      fxRates: {},
      baseCurrency: 'CNY'
    })
    expect(cashMetrics.familyRealInvestableBaseMinor).toBe(toMinorUnits('20', 'CNY'))

    // When negative balance exceeds positive (+100 and -120 => net -20), deployable is 0 while signed available stays -20
    const deepNegMetrics = computePortfolioDeployableCashBaseMinor(
      [
        balances[0],
        { ...balances[1], totalMinor: -toMinorUnits('120', 'CNY'), availableMinor: -toMinorUnits('120', 'CNY') }
      ],
      {},
      'ALL',
      {},
      'CNY'
    )
    expect(deepNegMetrics.totalPortfolioCashBaseMinor).toBe(-toMinorUnits('20', 'CNY'))
    expect(deepNegMetrics.availablePortfolioCashBaseMinor).toBe(-toMinorUnits('20', 'CNY'))
    expect(deepNegMetrics.deployableCashBaseMinor).toBe(0)
  })
})
