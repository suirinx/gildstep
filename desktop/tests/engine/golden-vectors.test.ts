import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  BPS_SCALE,
  FX_SCALE,
  MoneyMathError,
  OVERSELL_ERROR,
  PRICE_SCALE,
  QTY_SCALE,
  calcFeeMinor,
  calcGrossMinor,
  convertMinorCurrency,
  currencyMinorDecimals,
  currencyMinorFactor,
  formatMoneyErrorLocalized,
  formatScaledBigInt,
  fromFxMicros,
  fromMinorUnits,
  fromScaledPrice,
  fromScaledQty,
  mulDivHalfEven,
  normalizePer100FxMicros,
  parseStrictMinorUnits,
  parseStrictScaledPrice,
  sanitizeFinancialPasteInput,
  toFxMicros,
  toMinorUnits,
  toScaledPrice,
  toScaledQty
} from '../../src/shared/engine/money'
import {
  areSameInstrument,
  normalizeInstrumentIdentity
} from '../../src/shared/engine/instrumentIdentity'
import {
  compareIntradayOperations,
  computeXirrAvailability,
  detectOpeningSnapshotOverlap,
  sortOperationsDeterministically,
  type CanonicalIntradayOperation
} from '../../src/shared/engine/ordering'
import { computeAssetPositions, resolveFxRateMicros } from '../../src/shared/engine/accounting'
import type {
  AccountRecord,
  AssetRecord,
  CurrencyCode,
  InstrumentType,
  LedgerEventRecord,
  Market,
  PositionEntryRecord
} from '../../src/shared/types/domain'

const GOLDEN_PATH = path.resolve(__dirname, '../../../docs/financial-golden-vectors.json')
const GOLDEN = JSON.parse(fs.readFileSync(GOLDEN_PATH, 'utf8'))

describe('Task 3: Cross-Language Financial Golden Vectors (docs/financial-golden-vectors.json)', () => {
  it('locks fixed-scale constants and currency minor tables identically to golden vectors', () => {
    expect(QTY_SCALE).toBe(GOLDEN.constants.QTY_SCALE)
    expect(PRICE_SCALE).toBe(GOLDEN.constants.PRICE_SCALE)
    expect(FX_SCALE).toBe(GOLDEN.constants.FX_SCALE)
    expect(BPS_SCALE).toBe(GOLDEN.constants.BPS_SCALE)

    for (const [curr, dec] of Object.entries(GOLDEN.constants.currencyMinorDecimals)) {
      expect(currencyMinorDecimals(curr as CurrencyCode)).toBe(dec)
      expect(currencyMinorFactor(curr as CurrencyCode)).toBe(
        GOLDEN.constants.currencyMinorFactors[curr]
      )
    }
  })

  it('passes all scaling, round-trip, 12.34 at 1e6, and JPY/100 FX normalization vectors', () => {
    for (const vec of GOLDEN.scalingAndRoundTrip) {
      if (vec.kind === 'price') {
        const scaled = parseStrictScaledPrice(vec.input)
        expect(scaled, vec.id).toBe(vec.expectedScaled)
        expect(toScaledPrice(vec.input), vec.id).toBe(vec.expectedScaled)
        expect(formatScaledBigInt(BigInt(scaled), 6), vec.id).toBe(vec.expectedCanonicalWire)
        if (vec.expectedDisplay) {
          expect(fromScaledPrice(scaled, 2), vec.id).toBe(vec.expectedDisplay)
        }
      } else if (vec.kind === 'quantity') {
        const scaled = toScaledQty(vec.input)
        expect(scaled, vec.id).toBe(vec.expectedScaled)
        expect(fromScaledQty(scaled, false), vec.id).toBe(vec.expectedCanonicalWire)
      } else if (vec.kind === 'fx') {
        const micros = toFxMicros(vec.input)
        expect(micros, vec.id).toBe(vec.expectedScaled)
        expect(fromFxMicros(micros), vec.id).toBe(vec.expectedCanonicalWire)
      } else if (vec.kind === 'fx_per_100_normalization') {
        const micros = normalizePer100FxMicros(vec.rawPer100Quote, vec.divisor)
        expect(micros, vec.id).toBe(vec.expectedFxMicros)
        expect(fromFxMicros(micros), vec.id).toBe(vec.expectedCanonicalWire)
      }
    }
  })

  it('rejects >6 decimal prices & JPY/KRW decimals with PRECISION_EXCEEDED and zero raw digits in localized copy', () => {
    for (const tc of GOLDEN.precisionRejection) {
      if (tc.sanitizedInput !== undefined) {
        expect(sanitizeFinancialPasteInput(tc.rawInput), tc.id).toBe(tc.sanitizedInput)
      }

      if (tc.expectedErrorCode) {
        let caught: unknown = null
        try {
          if (tc.field === 'price') {
            parseStrictScaledPrice(tc.rawInput)
          } else {
            parseStrictMinorUnits(tc.rawInput, tc.currency as CurrencyCode)
          }
        } catch (err) {
          caught = err
        }

        expect(caught, tc.id).toBeInstanceOf(MoneyMathError)
        const err = caught as MoneyMathError
        expect(err.code, tc.id).toBe(tc.expectedErrorCode)

        for (const locale of ['zh-CN', 'en'] as const) {
          const localized = formatMoneyErrorLocalized(err.code, undefined, locale)
          for (const forbidden of tc.forbiddenSubstringsInLocalizedError ?? []) {
            expect(localized, `${tc.id} (${locale}) leaked "${forbidden}"`).not.toContain(forbidden)
          }
          expect(localized, `${tc.id} (${locale}) leaked canary 8362517`).not.toContain('8362517')
        }
      } else if (tc.expectedOk) {
        const minor = parseStrictMinorUnits(tc.rawInput, tc.currency as CurrencyCode)
        expect(minor, tc.id).toBe(tc.expectedMinor)
        expect(fromMinorUnits(minor, tc.currency as CurrencyCode), tc.id).toBe(
          tc.expectedCanonicalWire
        )
      }
    }
  })

  it('passes all Half-Even Banker rounding, gross, fee, and cross-currency conversion vectors', () => {
    for (const tc of GOLDEN.halfEvenMulDiv) {
      const actual = mulDivHalfEven(BigInt(tc.a), BigInt(tc.b), BigInt(tc.denom)).toString()
      expect(actual, tc.id).toBe(tc.expected)
    }

    for (const tc of GOLDEN.grossAndFeeRounding) {
      if (tc.kind === 'fee') {
        expect(calcFeeMinor(tc.grossMinor, tc.feeBps), tc.id).toBe(tc.expectedFeeMinor)
      } else {
        const gross = calcGrossMinor(tc.qtyScaled, tc.unitPriceScaled, tc.currency as CurrencyCode)
        expect(gross, tc.id).toBe(tc.expectedGrossMinor)
        expect(fromMinorUnits(gross, tc.currency as CurrencyCode), tc.id).toBe(
          tc.expectedGrossCanonical
        )
      }
    }

    for (const tc of GOLDEN.currencyConversions) {
      const converted = convertMinorCurrency(
        tc.amountMinor,
        tc.fromCurrency as CurrencyCode,
        tc.toCurrency as CurrencyCode,
        tc.fxRateMicros
      )
      expect(converted, tc.id).toBe(tc.expectedMinor)
      expect(fromMinorUnits(converted, tc.toCurrency as CurrencyCode), tc.id).toBe(
        tc.expectedCanonical
      )
    }
  })

  it('passes all 8-field InstrumentIdentity vectors including BSE 920xxx -> BJ and CN index collision guard', () => {
    const assertIdentity = (
      input: { symbol: string; market: Market; assetType?: InstrumentType; isIndex?: boolean },
      expected: Record<string, unknown>,
      label: string
    ): void => {
      const actual = normalizeInstrumentIdentity({
        symbol: input.symbol,
        market: input.market,
        instrumentType: input.assetType,
        isIndex: input.isIndex
      })
      expect(actual.market, label).toBe(expected.market)
      expect(actual.exchange, label).toBe(expected.exchange)
      expect(actual.standardSymbol, label).toBe(expected.standardSymbol)
      expect(actual.canonicalSymbol, label).toBe(expected.standardSymbol)
      expect(actual.assetType, label).toBe(expected.assetType)
      expect(actual.instrumentType, label).toBe(expected.assetType)
      expect(actual.currency, label).toBe(expected.currency)
      expect(actual.quoteUnit, label).toBe(expected.quoteUnit)
      expect(actual.tradingTimezone, label).toBe(expected.tradingTimezone)
      expect(actual.providerSymbolMap, label).toEqual(expected.providerSymbolMap)
      expect(actual.displaySymbol, label).toBe(expected.displaySymbol)
      expect(actual.identityKey, label).toBe(expected.identityKey)
    }

    for (const vec of GOLDEN.instrumentIdentityVectors) {
      if (vec.input) {
        assertIdentity(vec.input, vec.expected, vec.id)
      }
      if (vec.equivalentInputs) {
        for (const variant of vec.equivalentInputs) {
          assertIdentity(variant, vec.expected, `${vec.id}:${variant.symbol}`)
          expect(areSameInstrument(vec.equivalentInputs[0], variant), vec.id).toBe(true)
        }
      }
      if (vec.mustNotMatch) {
        expect(areSameInstrument(vec.input, vec.mustNotMatch), vec.id).toBe(false)
      }
      if (vec.companionKosdaq) {
        assertIdentity(
          vec.companionKosdaq.input,
          vec.companionKosdaq.expected,
          `${vec.id}:kosdaq`
        )
      }
    }
  })

  it('passes all clock-free intraday total ordering vectors independent of skewed clocks & arrival permutations', () => {
    for (const tc of GOLDEN.intradayOrdering.cases) {
      const ops = tc.operations as CanonicalIntradayOperation[]
      const sortedForward = sortOperationsDeterministically(ops).map((o) => o.operationId)
      const sortedReversed = sortOperationsDeterministically([...ops].reverse()).map(
        (o) => o.operationId
      )
      expect(sortedForward, tc.id).toEqual(tc.expectedOrder)
      expect(sortedReversed, `${tc.id} (reversed arrival)`).toEqual(tc.expectedOrder)
    }

    // Direct pairwise comparator check for non-causal ops
    const [a, b] = GOLDEN.intradayOrdering.cases[3].operations as CanonicalIntradayOperation[]
    expect(compareIntradayOperations(b, a)).toBeLessThan(0)
    expect(compareIntradayOperations(a, b)).toBeGreaterThan(0)
  })

  it('passes WAC cost basis, Price+FX realized PnL, 2:1 split, zero-decimal JPY, and oversell detection vectors', () => {
    const runAccountingScenario = (scenario: {
      currency: CurrencyCode
      baseCurrency: CurrencyCode
      steps: Array<Record<string, unknown>>
    }) => {
      const account: AccountRecord = {
        id: 'acc-1',
        name: 'Test Broker',
        institution: 'Broker',
        accountType: 'broker',
        defaultCurrency: scenario.currency,
        defaultTrackingMode: 'transactions_full',
        isLiquidCash: true,
        includeInInvestment: true,
        groupId: 'grp-1',
        notes: null,
        archived: false
      }
      const asset: AssetRecord = {
        id: 'asset-1',
        symbol: 'TEST',
        market: scenario.currency === 'JPY' ? 'JP' : scenario.currency === 'USD' ? 'US' : 'CN_A',
        assetClass: 'equity_cn',
        name: 'Test Asset',
        currency: scenario.currency,
        priceUnit: 'share',
        quoteMode: 'auto',
        trackingMode: 'ledger',
        lotSizeScaled: QTY_SCALE,
        allowFractional: true,
        minTradeMinor: 0,
        defaultFeeBps: 0,
        includeInInvestment: true,
        accountId: account.id,
        groupId: 'grp-1',
        metadataJson: null,
        archived: false
      }

      const events: LedgerEventRecord[] = []
      const entries: PositionEntryRecord[] = []
      const checkpoints: Array<Record<string, unknown>> = []

      for (let i = 0; i < scenario.steps.length; i += 1) {
        const s = scenario.steps[i]
        const opType = s.opType as LedgerEventRecord['eventType']
        const txFx = (s.txFxRateMicros as number | undefined) ?? FX_SCALE
        const evId = `ev-${s.id as string}`
        events.push({
          id: evId,
          eventType: opType,
          eventDate: s.businessDate as string,
          seqInDay: i + 1,
          reversesEventId: null,
          transferPairId: null,
          source: 'manual',
          institutionCode: null,
          externalAccountRef: null,
          externalTxId: null,
          contentFingerprint: `fp-${i}`,
          note: null,
          createdAt: '2026-01-01T00:00:00Z'
        })

        const qty = (s.quantityScaled as number | undefined) ?? 0
        const price = (s.unitPriceScaled as number | undefined) ?? 0
        const fee = (s.feeMinor as number | undefined) ?? 0
        const tax = (s.taxMinor as number | undefined) ?? 0
        const gross =
          opType === 'DIVIDEND'
            ? (s.grossAmountMinor as number)
            : opType === 'SPLIT'
              ? 0
              : calcGrossMinor(qty, price, scenario.currency)

        const baseAmount =
          opType === 'BUY'
            ? convertMinorCurrency(gross + fee + tax, scenario.currency, scenario.baseCurrency, txFx)
            : opType === 'SELL'
              ? convertMinorCurrency(gross, scenario.currency, scenario.baseCurrency, txFx)
              : opType === 'DIVIDEND'
                ? convertMinorCurrency(gross - fee - tax, scenario.currency, scenario.baseCurrency, txFx)
                : 0

        entries.push({
          id: `pe-${s.id as string}`,
          eventId: evId,
          assetId: asset.id,
          accountId: account.id,
          groupIdSnapshot: 'grp-1',
          includeInInvestmentSnapshot: true,
          quantityDeltaScaled: opType === 'SELL' ? -qty : opType === 'BUY' ? qty : 0,
          unitPriceScaled: price,
          grossAmountMinor: gross,
          feeMinor: fee,
          taxMinor: tax,
          currency: scenario.currency,
          txFxRateMicros: txFx,
          baseAmountMinor: baseAmount,
          costBasisOverrideMinor: null,
          splitRatioMicros: opType === 'SPLIT' ? (s.splitRatioMicros as number) : null,
          pendingStatus: 'settled'
        })

        const [pos] = computeAssetPositions(
          [asset],
          events,
          entries,
          [],
          [],
          {},
          scenario.baseCurrency,
          { accounts: [account] }
        )

        checkpoints.push({
          afterStepId: s.id,
          qtyScaled: pos.quantityScaled,
          costBasisNativeMinor: pos.costBasisMinor,
          costBasisBaseMinor: pos.costBasisBaseMinor,
          avgCostUnitPriceScaled: pos.avgCostUnitPriceScaled,
          realizedPricePnlBaseMinor: pos.pricePnlBaseMinor,
          realizedFxPnlBaseMinor: pos.fxPnlBaseMinor,
          dividendGrossBaseMinor: pos.dividendBaseMinor,
          uncapitalizedFeeBaseMinor: pos.uncapitalizedFeeBaseMinor,
          netRealizedPnlBaseMinor: pos.realizedPnlBaseMinor
        })
      }
      return checkpoints
    }

    expect(runAccountingScenario(GOLDEN.ledgerAccounting.wacCnyWithSplitAndFullClose)).toEqual(
      GOLDEN.ledgerAccounting.wacCnyWithSplitAndFullClose.expected.checkpoints
    )
    expect(runAccountingScenario(GOLDEN.ledgerAccounting.wacUsdInCnyPriceAndFxAttribution)).toEqual(
      GOLDEN.ledgerAccounting.wacUsdInCnyPriceAndFxAttribution.expected.checkpoints
    )
    expect(runAccountingScenario(GOLDEN.ledgerAccounting.wacJpyZeroDecimalInCny)).toEqual(
      GOLDEN.ledgerAccounting.wacJpyZeroDecimalInCny.expected.checkpoints
    )

    // Oversell MUST throw OVERSELL_ERROR (never clamp to 0)
    expect(() =>
      runAccountingScenario(GOLDEN.ledgerAccounting.oversellDetectionAndQuarantine)
    ).toThrowError(expect.objectContaining({ code: OVERSELL_ERROR }))
  })

  it('passes opening holdings snapshot overlap calibration & XIRR / missing-FX policies', () => {
    for (const tc of GOLDEN.overlapCalibration) {
      const preview = detectOpeningSnapshotOverlap(tc.snapshot, tc.candidateTrade)
      expect(preview.overlapDetected, tc.id).toBe(tc.expectedPreview.overlapDetected)
      if (tc.expectedPreview.overlapDetected) {
        expect(preview.exceedsSnapshotQty, tc.id).toBe(tc.expectedPreview.exceedsSnapshotQty)
        if (!tc.expectedPreview.exceedsSnapshotQty) {
          expect(preview.calibratedResidualOpeningQtyScaled, tc.id).toBe(
            tc.expectedPreview.calibratedResidualOpeningQtyScaled
          )
          expect(preview.calibratedResidualOpeningCostMinor, tc.id).toBe(
            tc.expectedPreview.calibratedResidualOpeningCostMinor
          )
          expect(preview.resultingAsOfQtyIfIncludedInSnapshotScaled, tc.id).toBe(
            tc.expectedPreview.resultingAsOfQtyIfIncludedInSnapshotScaled
          )
          expect(preview.naiveDoubleCountQtyScaled, tc.id).toBe(
            tc.expectedPreview.naiveDoubleCountQtyScaled
          )
        } else {
          expect(preview.excessQtyScaled, tc.id).toBe(tc.expectedPreview.excessQtyScaled)
          expect(preview.recommendedAction, tc.id).toBe(tc.expectedPreview.recommendedAction)
        }
      } else {
        expect(preview.resultingQtyAfterTradeScaled, tc.id).toBe(
          tc.expectedPreview.resultingQtyAfterTradeScaled
        )
        expect(preview.resultingCostAfterTradeMinor, tc.id).toBe(
          tc.expectedPreview.resultingCostAfterTradeMinor
        )
      }
    }

    const xirrPol = GOLDEN.valuationAndReturnsPolicies.xirrHiddenOnIncompleteSnapshotHistory
    const avail = computeXirrAvailability({
      accountTrackingMode: xirrPol.accountTrackingMode,
      hasCompleteExternalCashflowHistory: xirrPol.hasCompleteExternalCashflowHistory
    })
    expect(avail.available).toBe(xirrPol.expectedXirrAvailable)
    expect(avail.reasonCode).toBe(xirrPol.expectedReasonCode)

    // Missing FX MUST return null (never 1:1 fallback)
    expect(resolveFxRateMicros('USD', 'CNY', {})).toBeNull()
    expect(toMinorUnits('15000', 'JPY')).toBe(15000)
  })
})
