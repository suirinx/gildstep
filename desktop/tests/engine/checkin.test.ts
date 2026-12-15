import { describe, expect, it } from 'vitest'
import type { QuickCheckinCommitInput, QuickCheckinDraft } from '../../src/shared/types/domain'
import {
  buildInstrumentCanonicalKey,
  computeQuickCheckinPreview,
  normalizeInstrumentSymbol
} from '../../src/shared/engine/checkin'
import { toMinorUnits } from '../../src/shared/engine/money'
import {
  createImportRuleSchema,
  previewPasteCsvSchema,
  quickCheckinCommitSchema
} from '../../src/shared/schemas/ipc'

function makeSampleDraft(): QuickCheckinDraft {
  return {
    asOfDate: '2026-12-31',
    baseGeneration: 12,
    cashItems: [
      {
        accountId: 'acc-cmb',
        accountName: '招商银行储蓄卡',
        institution: 'CMB',
        currency: 'CNY',
        lastObservedDate: '2026-11-30',
        lastObservedTotalMinor: toMinorUnits('100000', 'CNY'),
        lastFrozenMinor: toMinorUnits('5000', 'CNY'),
        currentComputedTotalMinor: toMinorUnits('100000', 'CNY'),
        currentAvailableMinor: toMinorUnits('95000', 'CNY'),
        expectedPriorTotalMinor: toMinorUnits('100000', 'CNY'),
        expectedPriorFrozenMinor: toMinorUnits('5000', 'CNY')
      }
    ],
    calibrationItems: [
      {
        assetId: 'asset-cd-1',
        assetName: '招行三年定期存款',
        symbol: 'CD-CMB-3Y',
        assetClass: 'fixed_income',
        accountId: 'acc-cmb',
        accountName: '招商银行储蓄卡',
        currency: 'CNY',
        lastObservedDate: '2026-11-30',
        lastObservedBalanceMinor: toMinorUnits('50000', 'CNY'),
        lastPrincipalCostMinor: toMinorUnits('50000', 'CNY'),
        expectedPriorBalanceMinor: toMinorUnits('50000', 'CNY'),
        isDepositOrFixed: true
      }
    ],
    cardItems: [
      {
        cardId: 'card-cmb',
        cardName: '招行经典白',
        issuer: 'CMB',
        last4: '8888',
        currency: 'CNY',
        cycleKey: '2026-12',
        statementId: 'stmt-2026-12',
        statementStatus: 'billed',
        statementDate: '2026-12-20',
        dueDate: '2027-01-08',
        priorBalanceCarriedMinor: toMinorUnits('1000', 'CNY'),
        newChargesMinor: toMinorUnits('3500', 'CNY'),
        statementTotalMinor: toMinorUnits('4500', 'CNY'),
        currentUnbilledMinor: toMinorUnits('200', 'CNY'),
        unbilledObservedAt: '2026-12-25',
        unbilledIncludesPrepayment: false,
        hasFormalStatement: true
      }
    ]
  }
}

describe('checkin engine — instrument canonical key & Quick Monthly Check-in validation', () => {
  it('normalizes cross-account instrument symbols and preserves strict market/currency/unit canonical keys', () => {
    // HK 1-4 digit numeric padding
    expect(normalizeInstrumentSymbol('HK', '700')).toBe('00700')
    expect(normalizeInstrumentSymbol('HK', '0700.hk')).toBe('00700')
    expect(normalizeInstrumentSymbol('HK', 'HK.9988')).toBe('09988')
    expect(normalizeInstrumentSymbol('HK', 'hk00700')).toBe('00700')

    // CN A-share & ETF consistent SH/SZ prefix & suffix stripping
    expect(normalizeInstrumentSymbol('CN_A', 'sh600519')).toBe('600519')
    expect(normalizeInstrumentSymbol('CN_A', '600519.SH')).toBe('600519')
    expect(normalizeInstrumentSymbol('CN_ETF', 'SZ.159915')).toBe('159915')
    expect(normalizeInstrumentSymbol('CN_ETF', '510300.SS')).toBe('510300')

    // CN OTC fund 6-digit padding
    expect(normalizeInstrumentSymbol('CN_OTC_FUND', '5827')).toBe('005827')
    expect(normalizeInstrumentSymbol('CN_OTC_FUND', 'OF.005827')).toBe('005827')

    // US preserves class share dots while trimming US. prefix
    expect(normalizeInstrumentSymbol('US', ' us.brk.b ')).toBe('BRK.B')

    // Cross-account identical holdings resolve to the exact same canonical key
    const k1 = buildInstrumentCanonicalKey('CN_A', 'SH600519', 'CNY', 'share')
    const k2 = buildInstrumentCanonicalKey('CN_A', '600519.sh', 'CNY', 'share')
    expect(k1).toBe('CN_A:600519:CNY:share')
    expect(k1).toBe(k2)

    const hk1 = buildInstrumentCanonicalKey('HK', '700', 'HKD', 'share')
    const hk2 = buildInstrumentCanonicalKey('HK', 'HK.00700', 'HKD', 'share')
    expect(hk1).toBe('HK:00700:HKD:share')
    expect(hk1).toBe(hk2)

    // Gold unit separation: GOLD_CN CNY/gram NEVER collides with GOLD_INTL USD/oz
    const goldCn = buildInstrumentCanonicalKey('GOLD_CN', 'AU9999', 'CNY', 'gram')
    const goldIntl = buildInstrumentCanonicalKey('GOLD_INTL', 'XAU', 'USD', 'oz')
    expect(goldCn).toBe('GOLD_CN:AU9999:CNY:gram')
    expect(goldIntl).toBe('GOLD_INTL:XAU:USD:oz')
    expect(goldCn).not.toBe(goldIntl)
  })

  it('enforces single frozen-balance deduction and rejects frozen > total or negative frozen', () => {
    const draft = makeSampleDraft()

    // Valid: total 110,000, frozen 8,000 -> available MUST be 102,000 (frozen deducted ONCE, never 94,000!)
    const validInput: QuickCheckinCommitInput = {
      asOfDate: '2026-12-31',
      expectedGeneration: 12,
      idempotencyKey: 'checkin-2026-12-01',
      cashUpdates: [
        {
          accountId: 'acc-cmb',
          currency: 'CNY',
          unchanged: false,
          observedTotalMinor: toMinorUnits('110000', 'CNY'),
          frozenBalanceMinor: toMinorUnits('8000', 'CNY'),
          expectedPriorTotalMinor: toMinorUnits('100000', 'CNY'),
          expectedPriorFrozenMinor: toMinorUnits('5000', 'CNY')
        }
      ],
      calibrationUpdates: [],
      cardUpdates: [],
      takeSnapshotAfter: true
    }

    const preview = computeQuickCheckinPreview(draft, validInput)
    expect(preview.ok).toBe(true)
    expect(preview.cashPreviews).toHaveLength(1)
    expect(preview.cashPreviews[0]).toMatchObject({
      observedTotalMinor: toMinorUnits('110000', 'CNY'),
      frozenBalanceMinor: toMinorUnits('8000', 'CNY'),
      newAvailableMinor: toMinorUnits('102000', 'CNY'),
      rawCashDeltaMinor: toMinorUnits('10000', 'CNY'),
      unexplainedGapMinor: toMinorUnits('10000', 'CNY')
    })
    expect(preview.unexplainedGapAccounts).toEqual([
      { accountId: 'acc-cmb', currency: 'CNY', gapMinor: toMinorUnits('10000', 'CNY') }
    ])

    // Invalid: frozen > observedTotal
    const badFrozen = computeQuickCheckinPreview(draft, {
      ...validInput,
      cashUpdates: [
        {
          ...validInput.cashUpdates[0],
          observedTotalMinor: toMinorUnits('5000', 'CNY'),
          frozenBalanceMinor: toMinorUnits('6000', 'CNY')
        }
      ]
    })
    expect(badFrozen.ok).toBe(false)
    expect(badFrozen.errors.some((e) => e.code === 'FROZEN_EXCEEDS_TOTAL')).toBe(true)

    // Invalid: negative frozen
    const negFrozen = computeQuickCheckinPreview(draft, {
      ...validInput,
      cashUpdates: [
        {
          ...validInput.cashUpdates[0],
          frozenBalanceMinor: -100
        }
      ]
    })
    expect(negFrozen.ok).toBe(false)
    expect(negFrozen.errors.some((e) => e.code === 'NEGATIVE_FROZEN')).toBe(true)
  })

  it('separates deposit principal delta vs matured interest and explains linked cash account inflows with zero gap', () => {
    const draft = makeSampleDraft()

    // Matured CD: 50,000 principal redeemed (-50,000) + 1,500 matured interest paid into acc-cmb => +51,500 to acc-cmb!
    // acc-cmb rises from 100,000 -> 151,500 => unexplainedGapMinor MUST be 0!
    const input: QuickCheckinCommitInput = {
      asOfDate: '2026-12-31',
      expectedGeneration: 12,
      idempotencyKey: 'checkin-2026-12-cd',
      cashUpdates: [
        {
          accountId: 'acc-cmb',
          currency: 'CNY',
          unchanged: false,
          observedTotalMinor: toMinorUnits('151500', 'CNY'),
          frozenBalanceMinor: toMinorUnits('5000', 'CNY'),
          expectedPriorTotalMinor: toMinorUnits('100000', 'CNY'),
          expectedPriorFrozenMinor: toMinorUnits('5000', 'CNY')
        }
      ],
      calibrationUpdates: [
        {
          assetId: 'asset-cd-1',
          unchanged: false,
          observedBalanceMinor: 0,
          principalDeltaMinor: -toMinorUnits('50000', 'CNY'),
          maturedInterestMinor: toMinorUnits('1500', 'CNY'),
          linkedCashAccountId: 'acc-cmb',
          expectedPriorBalanceMinor: toMinorUnits('50000', 'CNY')
        }
      ],
      cardUpdates: [],
      takeSnapshotAfter: true
    }

    const preview = computeQuickCheckinPreview(draft, input)
    expect(preview.ok).toBe(true)
    expect(preview.calibrationPreviews[0]).toMatchObject({
      priorPrincipalCostMinor: toMinorUnits('50000', 'CNY'),
      principalDeltaMinor: -toMinorUnits('50000', 'CNY'),
      nextPrincipalCostMinor: 0,
      maturedInterestMinor: toMinorUnits('1500', 'CNY'),
      impliedValuationDeltaMinor: 0,
      totalPeriodReturnMinor: toMinorUnits('1500', 'CNY')
    })
    expect(preview.cashPreviews[0]).toMatchObject({
      linkedCalibrationCashFlowMinor: toMinorUnits('51500', 'CNY'),
      expectedPostCalibrationTotalMinor: toMinorUnits('151500', 'CNY'),
      unexplainedGapMinor: 0
    })
    expect(preview.unexplainedGapAccounts).toEqual([])

    // Reject subtracting interest from principal (principal would become -1,500)
    const badPrincipal = computeQuickCheckinPreview(draft, {
      ...input,
      calibrationUpdates: [
        {
          ...input.calibrationUpdates[0],
          principalDeltaMinor: -toMinorUnits('51500', 'CNY'),
          maturedInterestMinor: 0
        }
      ]
    })
    expect(badPrincipal.ok).toBe(false)
    expect(badPrincipal.errors.some((e) => e.code === 'PRINCIPAL_BELOW_ZERO')).toBe(true)

    // Reject negative maturedInterestMinor
    const badInterest = computeQuickCheckinPreview(draft, {
      ...input,
      calibrationUpdates: [
        {
          ...input.calibrationUpdates[0],
          maturedInterestMinor: -100
        }
      ]
    })
    expect(badInterest.ok).toBe(false)
    expect(badInterest.errors.some((e) => e.code === 'NEGATIVE_INTEREST')).toBe(true)
  })

  it('prevents credit card unbilled estimates from double-counting formal statements and validates statement equation', () => {
    const draft = makeSampleDraft()

    // Formal statement: prior 1,000 + newCharges 3,500 = statementTotal 4,500.
    // Post-statement unbilled estimate updated from 200 -> 800.
    // combinedCycleExposure = 4,500 + 800 = 5,300 (NEVER 1,000 + 4,500 + 800);
    // ownCycleExposure = 3,500 + 800 = 4,300 (strictly non-double-counted!).
    const okPreview = computeQuickCheckinPreview(draft, {
      asOfDate: '2026-12-31',
      expectedGeneration: 12,
      idempotencyKey: 'checkin-card-1',
      cashUpdates: [],
      calibrationUpdates: [],
      cardUpdates: [
        {
          cardId: 'card-cmb',
          cycleKey: '2026-12',
          unchanged: false,
          unbilledAmountMinor: toMinorUnits('800', 'CNY'),
          unbilledIncludesPrepayment: false,
          expectedPriorUnbilledMinor: toMinorUnits('200', 'CNY')
        }
      ],
      takeSnapshotAfter: false
    })

    expect(okPreview.ok).toBe(true)
    expect(okPreview.cardPreviews[0]).toMatchObject({
      formalStatementTotalMinor: toMinorUnits('4500', 'CNY'),
      formalOwnCyclePrincipalMinor: toMinorUnits('3500', 'CNY'),
      unbilledAmountMinor: toMinorUnits('800', 'CNY'),
      combinedCycleExposureMinor: toMinorUnits('5300', 'CNY'),
      ownCycleExposureMinor: toMinorUnits('4300', 'CNY')
    })

    // Warn if user mistakenly enters exact formal statement total (4,500) into unbilledAmountMinor
    const warnDoubleCount = computeQuickCheckinPreview(draft, {
      asOfDate: '2026-12-31',
      expectedGeneration: 12,
      idempotencyKey: 'checkin-card-warn',
      cashUpdates: [],
      calibrationUpdates: [],
      cardUpdates: [
        {
          cardId: 'card-cmb',
          cycleKey: '2026-12',
          unchanged: false,
          unbilledAmountMinor: toMinorUnits('4500', 'CNY'),
          unbilledIncludesPrepayment: false,
          expectedPriorUnbilledMinor: toMinorUnits('200', 'CNY')
        }
      ],
      takeSnapshotAfter: false
    })
    expect(warnDoubleCount.ok).toBe(true)
    expect(warnDoubleCount.warnings.some((w) => w.code === 'POSSIBLE_DOUBLE_COUNT_WITH_STATEMENT')).toBe(
      true
    )

    // Reject corrupted formal statement where priorBalanceCarried + newCharges !== statementTotal
    const corruptedDraft = makeSampleDraft()
    corruptedDraft.cardItems[0].statementTotalMinor = toMinorUnits('9999', 'CNY')
    const badStmt = computeQuickCheckinPreview(corruptedDraft, {
      asOfDate: '2026-12-31',
      expectedGeneration: 12,
      idempotencyKey: 'checkin-card-bad-stmt',
      cashUpdates: [],
      calibrationUpdates: [],
      cardUpdates: [
        {
          cardId: 'card-cmb',
          cycleKey: '2026-12',
          unchanged: false,
          unbilledAmountMinor: toMinorUnits('500', 'CNY'),
          unbilledIncludesPrepayment: false,
          expectedPriorUnbilledMinor: toMinorUnits('200', 'CNY')
        }
      ],
      takeSnapshotAfter: false
    })
    expect(badStmt.ok).toBe(false)
    expect(badStmt.errors.some((e) => e.code === 'STATEMENT_TOTAL_MISMATCH')).toBe(true)
  })

  it('rejects stale generation, stale baselines, and validates v0.2 Zod IPC schemas strictly', () => {
    const draft = makeSampleDraft()
    const staleGen = computeQuickCheckinPreview(draft, {
      asOfDate: '2026-12-31',
      expectedGeneration: 11,
      idempotencyKey: 'checkin-stale',
      cashUpdates: [],
      calibrationUpdates: [],
      cardUpdates: [],
      takeSnapshotAfter: false
    })
    expect(staleGen.ok).toBe(false)
    expect(staleGen.errors.some((e) => e.code === 'STALE_GENERATION')).toBe(true)

    // Zod schema checks
    expect(
      createImportRuleSchema.safeParse({
        name: 'Rule without positive bps',
        matchField: 'note',
        matchOperator: 'contains',
        pattern: '定投',
        actionFeeHandling: 'rule_added_bps',
        actionFeeBps: 0
      }).success
    ).toBe(false)

    expect(
      quickCheckinCommitSchema.safeParse({
        asOfDate: '2026-12-31',
        expectedGeneration: 12,
        idempotencyKey: 'idem-1',
        cashUpdates: [
          {
            accountId: 'acc-1',
            currency: 'CNY',
            unchanged: false,
            observedTotalMinor: 1000,
            frozenBalanceMinor: 2000, // exceeds total!
            expectedPriorTotalMinor: 1000,
            expectedPriorFrozenMinor: 0
          }
        ],
        calibrationUpdates: [],
        cardUpdates: [],
        takeSnapshotAfter: true
      }).success
    ).toBe(false)

    expect(
      previewPasteCsvSchema.safeParse({
        rawText: '日期\t操作\t代码\n2026-12-01\tBUY\tAAPL',
        presetId: 'generic'
      }).success
    ).toBe(true)
  })
})
