import { describe, expect, it } from 'vitest'
import {
  BPS_SCALE,
  FX_SCALE,
  MoneyMathError,
  OVERSELL_ERROR,
  PRICE_SCALE,
  QTY_SCALE,
  assertNonNegativeQty,
  calcFeeMinor,
  calcGrossMinor,
  convertMinorCurrency,
  currencyMinorFactor,
  formatMoneyErrorLocalized,
  fromFxMicros,
  fromMinorUnits,
  fromScaledPrice,
  fromScaledQty,
  mulDivHalfEven,
  toFxMicros,
  toMinorUnits,
  toScaledPrice,
  toScaledQty,
  validateRepaymentConservation
} from '../../src/shared/engine/money'
import {
  csvRepaymentResolutionSchema,
  encryptedBackupHeaderSchema,
  ipcClientContextSchema,
  proxyConfigSchema,
  recordCashCheckpointSchema,
  recordRepaymentSchema,
  recordTradeSchema,
  saveRebalanceTargetSchema,
  upsertAssetSchema,
  upsertRecurringObligationSchema
} from '../../src/shared/schemas/ipc'

describe('money exact precision & BigInt-safe kernel', () => {
  it('exports exact scaling constants', () => {
    expect(QTY_SCALE).toBe(100_000_000)
    expect(PRICE_SCALE).toBe(1_000_000)
    expect(FX_SCALE).toBe(1_000_000)
    expect(BPS_SCALE).toBe(10_000)
  })

  it('returns exact currency minor factors (JPY = 1, others = 100)', () => {
    expect(currencyMinorFactor('JPY')).toBe(1)
    expect(currencyMinorFactor('CNY')).toBe(100)
    expect(currencyMinorFactor('USD')).toBe(100)
    expect(currencyMinorFactor('HKD')).toBe(100)
    expect(currencyMinorFactor('EUR')).toBe(100)
    expect(currencyMinorFactor('GBP')).toBe(100)
    expect(currencyMinorFactor('SGD')).toBe(100)
  })

  it('preserves 1 satoshi (0.00000001) without truncation to 0', () => {
    expect(toScaledQty('0.00000001')).toBe(1)
    expect(toScaledQty(1e-8)).toBe(1)
    expect(fromScaledQty(1)).toBe('0.00000001')
    expect(toScaledQty('1.00000001')).toBe(100_000_001)
    expect(fromScaledQty(100_000_001)).toBe('1.00000001')
    expect(toScaledQty('21000000')).toBe(2_100_000_000_000_000)
  })

  it('converts minor units accurately for 2-decimal currencies and 0-decimal JPY', () => {
    expect(toMinorUnits('123.45', 'CNY')).toBe(12345)
    expect(toMinorUnits(123.45, 'USD')).toBe(12345)
    expect(toMinorUnits('1.005', 'USD')).toBe(100) // Half-Even: 100.5 -> 100
    expect(toMinorUnits('1.015', 'USD')).toBe(102) // Half-Even: 101.5 -> 102
    expect(toMinorUnits('1000', 'JPY')).toBe(1000)
    expect(toMinorUnits('1000.5', 'JPY')).toBe(1000) // Half-Even
    expect(toMinorUnits('1001.5', 'JPY')).toBe(1002) // Half-Even
    expect(toMinorUnits('-0.05', 'HKD')).toBe(-5)

    expect(fromMinorUnits(12345, 'CNY')).toBe('123.45')
    expect(fromMinorUnits(-5, 'HKD')).toBe('-0.05')
    expect(fromMinorUnits(1000, 'JPY')).toBe('1000')
    expect(fromMinorUnits(0, 'CNY')).toBe('0.00')
  })

  it('implements Banker rounding (Half-Even) accurately for positive and negative ties', () => {
    expect(mulDivHalfEven(5n, 1n, 2n)).toBe(2n) // 2.5 -> 2
    expect(mulDivHalfEven(7n, 1n, 2n)).toBe(4n) // 3.5 -> 4
    expect(mulDivHalfEven(-5n, 1n, 2n)).toBe(-2n) // -2.5 -> -2
    expect(mulDivHalfEven(-7n, 1n, 2n)).toBe(-4n) // -3.5 -> -4
    expect(mulDivHalfEven(1n, 1n, 2n)).toBe(0n) // 0.5 -> 0
    expect(mulDivHalfEven(-1n, 1n, 2n)).toBe(0n) // -0.5 -> 0
    expect(mulDivHalfEven(3n, 1n, 2n)).toBe(2n) // 1.5 -> 2
    expect(mulDivHalfEven(11n, 1n, 4n)).toBe(3n) // 2.75 -> 3
    expect(mulDivHalfEven(9n, 1n, 4n)).toBe(2n) // 2.25 -> 2
    expect(() => mulDivHalfEven(10n, 1n, 0n)).toThrow(MoneyMathError)
  })

  it('handles Review Focus #1: BigInt-safe intermediate products for satoshi + ¥50,000,000 without overflow', () => {
    // 1 satoshi at $100,000.00 / BTC -> $0.001 -> rounds Half-Even to 0 cents cleanly without float corruption
    const oneSatoshi = toScaledQty('0.00000001')
    const btcPrice = toScaledPrice('100000') // 100_000_000_000
    expect(oneSatoshi).toBe(1)
    expect(btcPrice).toBe(100_000_000_000)
    expect(calcGrossMinor(oneSatoshi, btcPrice, 'USD')).toBe(0)

    // 10 satoshis at $100,000.00 / BTC -> exact $0.01 (1 cent)
    expect(calcGrossMinor(10, btcPrice, 'USD')).toBe(1)

    // Large BTC position whose qtyScaled * unitPriceScaled exceeds Number.MAX_SAFE_INTEGER (9.007e15)
    // 100.00000001 BTC at $100,000.00 = $10,000,000.001 -> 1,000,000,000 cents
    const hugeBtcQty = toScaledQty('100.00000001') // 10_000_000_001
    expect(calcGrossMinor(hugeBtcQty, btcPrice, 'USD')).toBe(1_000_000_000)

    // ¥50,000,000.00 real-estate asset converted across FX (intermediate > Number.MAX_SAFE_INTEGER)
    const fiftyMillionCnyMinor = toMinorUnits('50000000', 'CNY') // 5_000_000_000
    const cnyToUsdMicros = toFxMicros('0.138889') // 138_889
    // 50,000,000 * 0.138889 = 6,944,450.00 USD = 694,445,000 cents
    expect(convertMinorCurrency(fiftyMillionCnyMinor, 'CNY', 'USD', cnyToUsdMicros)).toBe(694_445_000)

    // Converting ¥50,000,000.00 CNY to JPY (0-decimal currency) at 21.345678
    const cnyToJpyMicros = toFxMicros('21.345678')
    // 50,000,000 * 21.345678 = 1,067,283,900 JPY
    expect(convertMinorCurrency(fiftyMillionCnyMinor, 'CNY', 'JPY', cnyToJpyMicros)).toBe(1_067_283_900)

    // Converting 10,000 JPY to CNY at 0.047500 -> ¥475.00 (47,500 fen)
    expect(convertMinorCurrency(10_000, 'JPY', 'CNY', toFxMicros('0.0475'))).toBe(47_500)

    // Same-currency identity
    expect(convertMinorCurrency(fiftyMillionCnyMinor, 'CNY', 'CNY', FX_SCALE)).toBe(fiftyMillionCnyMinor)
  })

  it('rejects oversell with explicit OVERSELL_ERROR and never clamps to 0', () => {
    expect(assertNonNegativeQty(100, -100)).toBe(0)
    expect(assertNonNegativeQty(1, -1)).toBe(0)
    expect(assertNonNegativeQty(100, 50)).toBe(150)

    let caught: unknown
    try {
      assertNonNegativeQty(100, -101)
    } catch (err) {
      caught = err
    }
    expect(caught).toBeInstanceOf(MoneyMathError)
    expect((caught as MoneyMathError).code).toBe(OVERSELL_ERROR)
    expect((caught as MoneyMathError).message).toContain(OVERSELL_ERROR)
  })

  it('formats scaled prices, FX micros, and computes bps fees cleanly', () => {
    expect(fromScaledPrice(toScaledPrice('12.3456'))).toBe('12.3456')
    expect(fromFxMicros(toFxMicros('7.20'))).toBe('7.200000')
    // 3,000.00 (300_000 minor) * 2.5 bps (use 3 bps = 0.03%) -> 90 minor (0.90)
    expect(calcFeeMinor(300_000, 3)).toBe(90)
  })

  it('Hardening: MoneyMathError never leaks raw user digits and provides fixed localized copy', () => {
    let caught: unknown
    try {
      toMinorUnits('12345.6.7', 'CNY')
    } catch (err) {
      caught = err
    }
    expect(caught).toBeInstanceOf(MoneyMathError)
    const mathErr = caught as MoneyMathError
    expect(mathErr.code).toBe('INVALID_DECIMAL')
    expect(mathErr.message).not.toContain('12345')
    expect(mathErr.message).not.toContain('6.7')

    const localized = formatMoneyErrorLocalized(mathErr.code, '成交金额')
    expect(localized).toContain('成交金额')
    expect(localized).not.toContain('12345')

    // Overflow & invalid FX rate also must not leak raw digits
    let fxErr: unknown
    try {
      convertMinorCurrency(10_000, 'USD', 'CNY', -987654)
    } catch (err) {
      fxErr = err
    }
    expect(fxErr).toBeInstanceOf(MoneyMathError)
    expect((fxErr as MoneyMathError).message).not.toContain('987654')
  })

  it('Hardening: enforces same-currency equality & cross-currency conservation in repayment schema and helper', () => {
    // 1-cent cash settling a ¥100 CNY bill MUST be rejected!
    const oneCentAttack = {
      targetKind: 'obligation_instance' as const,
      obligationInstanceId: 'inst-1',
      cashAccountId: 'acc-1',
      billCurrency: 'CNY' as const,
      billOffsetMinor: 10_000,
      cashCurrency: 'CNY' as const,
      cashDeductedMinor: 1,
      fxRateMicros: 1_000_000,
      paidDate: '2026-06-01',
      idempotencyKey: 'pay-one-cent'
    }
    expect(recordRepaymentSchema.safeParse(oneCentAttack).success).toBe(false)
    expect(validateRepaymentConservation(oneCentAttack).ok).toBe(false)

    // Same-currency non-1.0 FX rate MUST be rejected
    expect(
      recordRepaymentSchema.safeParse({
        ...oneCentAttack,
        cashDeductedMinor: 10_000,
        fxRateMicros: 7_200_000
      }).success
    ).toBe(false)

    // Valid cross-currency repayment: ¥720 CNY bill settled with $100 USD @ 1 CNY = 0.138889 USD
    const validCross = {
      ...oneCentAttack,
      billCurrency: 'CNY' as const,
      billOffsetMinor: 72_000,
      cashCurrency: 'USD' as const,
      cashDeductedMinor: 10_000,
      fxRateMicros: 138_889
    }
    expect(recordRepaymentSchema.safeParse(validCross).success).toBe(true)
    expect(validateRepaymentConservation(validCross).ok).toBe(true)

    // Contradictory cross-currency repayment (cash deducted off by $50) MUST be rejected
    expect(
      recordRepaymentSchema.safeParse({
        ...validCross,
        cashDeductedMinor: 5_000
      }).success
    ).toBe(false)

    // R2 #27 & #06 schema checks
    expect(csvRepaymentResolutionSchema.safeParse('skip').success).toBe(true)
    expect(
      ipcClientContextSchema.safeParse({ expectedProfile: 'demo', expectedGeneration: 3 }).success
    ).toBe(true)
  })
})

describe('shared IPC Zod schemas (Spec V2.2 invariants)', () => {
  it('enforces real_estate and liability exclusion from investment portfolio', () => {
    const baseAsset = {
      symbol: 'HOME-1',
      market: 'NON_STANDARD' as const,
      assetClass: 'real_estate' as const,
      name: '自住房产',
      currency: 'CNY' as const,
      priceUnit: 'fiat' as const,
      quoteMode: 'manual' as const,
      trackingMode: 'calibration' as const,
      includeInInvestment: true,
      accountId: 'acc-1'
    }
    expect(upsertAssetSchema.safeParse(baseAsset).success).toBe(false)
    expect(upsertAssetSchema.safeParse({ ...baseAsset, includeInInvestment: false }).success).toBe(true)

    expect(
      upsertAssetSchema.safeParse({ ...baseAsset, assetClass: 'liability', includeInInvestment: true }).success
    ).toBe(false)
  })

  it('enforces domestic CNY/gram vs international USD/oz gold separation', () => {
    const cnGold = {
      symbol: 'Au99.99',
      market: 'GOLD_CN' as const,
      assetClass: 'gold' as const,
      name: '上海金',
      currency: 'CNY' as const,
      priceUnit: 'gram' as const,
      quoteMode: 'auto' as const,
      trackingMode: 'ledger' as const,
      includeInInvestment: true,
      accountId: 'acc-1'
    }
    expect(upsertAssetSchema.safeParse(cnGold).success).toBe(true)
    expect(upsertAssetSchema.safeParse({ ...cnGold, priceUnit: 'oz' }).success).toBe(false)
    expect(upsertAssetSchema.safeParse({ ...cnGold, currency: 'USD' }).success).toBe(false)
  })

  it('requires explicit backfill eventType when BUY does not link cash', () => {
    const unlinkedBuy = {
      eventType: 'BUY' as const,
      eventDate: '2026-06-01',
      accountId: 'acc-1',
      assetId: 'asset-1',
      linkCashAccount: false,
      quantityScaled: 100_000_000,
      unitPriceScaled: 10_000_000,
      grossAmountMinor: 1000,
      currency: 'CNY' as const
    }
    expect(recordTradeSchema.safeParse(unlinkedBuy).success).toBe(false)
    expect(
      recordTradeSchema.safeParse({ ...unlinkedBuy, eventType: 'OPENING_POSITION', costBasisOverrideMinor: 1000 })
        .success
    ).toBe(true)
    expect(recordTradeSchema.safeParse({ ...unlinkedBuy, linkCashAccount: true }).success).toBe(true)
  })

  it('excludes mortgage from recurring obligations (Spec V2.2)', () => {
    const valid = {
      name: '标普500定投',
      kind: 'dca',
      linkedCashAccountId: 'acc-1',
      amountMinor: 200_000,
      currency: 'CNY',
      dayOfMonth: 15,
      repayMode: 'manual',
      remindDays: [3, 1, 0],
      remindTimeHhmm: '09:00'
    }
    expect(upsertRecurringObligationSchema.safeParse(valid).success).toBe(true)
    expect(upsertRecurringObligationSchema.safeParse({ ...valid, kind: 'mortgage' }).success).toBe(false)
  })

  it('validates cash checkpoint frozen <= total, repayment allocations sum, rebalance weights = 10000 bps, custom proxy & backup KDF bounds', () => {
    expect(
      recordCashCheckpointSchema.safeParse({
        accountId: 'acc-1',
        currency: 'CNY',
        observedDate: '2026-06-01',
        observedTotalBalanceMinor: 100_000,
        frozenBalanceMinor: 120_000
      }).success
    ).toBe(false)

    expect(
      recordRepaymentSchema.safeParse({
        targetKind: 'card_statement',
        cardId: 'card-1',
        cashAccountId: 'acc-1',
        billCurrency: 'CNY',
        billOffsetMinor: 70_000,
        cashCurrency: 'CNY',
        cashDeductedMinor: 70_000,
        fxRateMicros: 1_000_000,
        paidDate: '2026-06-01',
        idempotencyKey: 'pay-1',
        manualAllocations: [
          { statementId: 'st-1', allocatedMinor: 60_000 },
          { statementId: 'st-2', allocatedMinor: 5_000 }
        ]
      }).success
    ).toBe(false)

    expect(
      saveRebalanceTargetSchema.safeParse({
        groupScopeKey: 'ALL',
        targetLevel: 'asset_class',
        targetWeightsBps: { equity_us: 6000, fixed_income: 3999 },
        driftThresholdBps: 500,
        minTradeMinor: 10_000
      }).success
    ).toBe(false)

    expect(
      saveRebalanceTargetSchema.safeParse({
        groupScopeKey: 'ALL',
        targetLevel: 'asset_class',
        targetWeightsBps: { equity_us: 6000, fixed_income: 4000 },
        driftThresholdBps: 500,
        minTradeMinor: 10_000
      }).success
    ).toBe(true)

    expect(
      proxyConfigSchema.safeParse({ mode: 'custom', protocol: 'socks5', host: '', port: 1080 }).success
    ).toBe(false)

    expect(
      encryptedBackupHeaderSchema.safeParse({
        magic: 'GSBACKUP',
        version: 1,
        kdf: 'scrypt',
        scryptN: 16_777_216, // DoS attempt
        scryptR: 8,
        scryptP: 1,
        keyLen: 32,
        saltBase64: 'AAAAAAAAAAAAAAAAAAAAAA==',
        ivBase64: 'AAAAAAAAAAAAAAAA',
        createdAt: '2026-12-11T00:00:00Z',
        appId: 'io.github.suirinx.gildstep',
        schemaVersion: 1,
        profile: 'real'
      }).success
    ).toBe(false)
  })
})
