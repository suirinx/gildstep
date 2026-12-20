// Pure Quick Monthly Check-in (月底 3 分钟快速盘点) preview/validation engine
// and cross-account Instrument canonical key normalization for 星阶 · Gildstep v0.2 (Schema v3).
// Zero Electron / DOM / Node-FS dependencies.

import { getAppLocale, tShared } from '../i18n/core'
import type {
  CurrencyCode,
  Market,
  PriceUnit,
  QuickCheckinCommitInput,
  QuickCheckinDraft
} from '../types/domain'
import { toSafeNumber } from './money'
import { parseIsoDate } from './obligations'

// ---------------------------------------------------------------------------
// 1. Cross-Account Shared Instrument Symbol & Canonical Key Normalization
// ---------------------------------------------------------------------------

/**
 * Normalizes a market-qualified security/fund/commodity symbol deterministically so
 * identical holdings held across multiple accounts link to a single Instrument record.
 * - Trims & uppercases
 * - HK numeric tickers padded to 5 digits (`700` / `0700.HK` / `HK.9988` -> `00700` / `09988`)
 * - CN_A / CN_ETF strips `SH`/`SZ`/`BJ` prefixes and `.SH`/`.SZ`/`.SS`/`.BJ` suffixes consistently
 * - CN_OTC_FUND strips `OF.` / `.OF` and pads 1-5 digit numeric fund codes to 6 digits
 * - US strips `US.` prefix / `.US` suffix while preserving share-class dots (e.g. `BRK.B`)
 */
export function normalizeInstrumentSymbol(market: Market, symbol: string): string {
  const trimmed = symbol.trim().toUpperCase()
  if (trimmed.length === 0) return ''

  switch (market) {
    case 'HK': {
      let core = trimmed
      if (core.startsWith('HK.')) {
        core = core.slice(3)
      } else if (/^HK\d+$/.test(core)) {
        core = core.slice(2)
      } else if (core.endsWith('.HK')) {
        core = core.slice(0, -3)
      }
      if (/^\d+$/.test(core)) {
        if (core.length <= 5) {
          return core.padStart(5, '0')
        }
        const stripped = core.replace(/^0+/, '')
        if (stripped.length > 0 && stripped.length <= 5) {
          return stripped.padStart(5, '0')
        }
      }
      return core
    }

    case 'CN_A':
    case 'CN_ETF': {
      const prefixMatch = /^(?:SH|SZ|BJ)\.?(\d{6})$/.exec(trimmed)
      if (prefixMatch) return prefixMatch[1]
      const suffixMatch = /^(\d{6})\.(?:SH|SZ|SS|BJ)$/.exec(trimmed)
      if (suffixMatch) return suffixMatch[1]
      return trimmed
    }

    case 'CN_OTC_FUND': {
      let core = trimmed
      if (core.startsWith('OF.')) {
        core = core.slice(3)
      } else if (core.startsWith('F.')) {
        core = core.slice(2)
      } else if (core.endsWith('.OF')) {
        core = core.slice(0, -3)
      }
      if (/^\d{1,6}$/.test(core)) {
        return core.padStart(6, '0')
      }
      return core
    }

    case 'US': {
      if (trimmed.startsWith('US.')) {
        return trimmed.slice(3)
      }
      if (trimmed.endsWith('.US')) {
        return trimmed.slice(0, -3)
      }
      return trimmed
    }

    case 'JP': {
      if (trimmed.startsWith('^')) {
        return trimmed
      }
      let core = trimmed
      if (/^(?:JP|TYO)[.:]/.test(core)) {
        core = core.replace(/^(?:JP|TYO)[.:]/, '')
      }
      if (core.endsWith('.T')) {
        core = core.slice(0, -2)
      }
      return core
    }

    case 'KR': {
      if (trimmed.startsWith('^')) {
        return trimmed
      }
      let core = trimmed
      if (/^(?:KR|KRX)[.:]/.test(core)) {
        core = core.replace(/^(?:KR|KRX)[.:]/, '')
      }
      if (core.endsWith('.KR') || core.endsWith('.KRX')) {
        core = core.replace(/\.(?:KR|KRX)$/, '')
      }
      const suffixMatch = /^(\d{1,6})\.(KS|KQ)$/.exec(core)
      if (suffixMatch) {
        return `${suffixMatch[1].padStart(6, '0')}.${suffixMatch[2]}`
      }
      if (/^\d{1,6}$/.test(core)) {
        return core.padStart(6, '0')
      }
      return core
    }

    default:
      return trimmed
  }
}

/**
 * Builds the canonical cross-account instrument key (`market:normalizedSymbol:currency:priceUnit`),
 * guaranteeing strict unit & currency isolation (e.g. GOLD_CN CNY/gram vs GOLD_INTL USD/oz).
 */
export function buildInstrumentCanonicalKey(
  market: Market,
  symbol: string,
  currency: CurrencyCode,
  priceUnit: PriceUnit
): string {
  const normalizedSymbol = normalizeInstrumentSymbol(market, symbol)
  return `${market}:${normalizedSymbol}:${currency}:${priceUnit}`
}

// ---------------------------------------------------------------------------
// 2. Quick Monthly Check-in (月底 3 分钟快速盘点) Validation & Preview Engine
// ---------------------------------------------------------------------------

export type QuickCheckinValidationErrorCode =
  | 'INVALID_DATE'
  | 'EMPTY_IDEMPOTENCY_KEY'
  | 'STALE_GENERATION'
  | 'UNKNOWN_ITEM'
  | 'DUPLICATE_ITEM'
  | 'STALE_BASELINE'
  | 'NEGATIVE_FROZEN'
  | 'FROZEN_EXCEEDS_TOTAL'
  | 'NEGATIVE_BALANCE'
  | 'NEGATIVE_INTEREST'
  | 'PRINCIPAL_BELOW_ZERO'
  | 'NEGATIVE_UNBILLED'
  | 'STATEMENT_TOTAL_MISMATCH'

export interface QuickCheckinValidationError {
  code: QuickCheckinValidationErrorCode
  section: 'global' | 'cash' | 'calibration' | 'card'
  targetKey: string
  message: string
}

export type QuickCheckinWarningCode =
  | 'UNEXPLAINED_CASH_GAP'
  | 'DEPOSIT_ZERO_WITH_REMAINING_PRINCIPAL'
  | 'POSSIBLE_DOUBLE_COUNT_WITH_STATEMENT'
  | 'INTEREST_WITHOUT_LINKED_CASH'

export interface QuickCheckinWarning {
  code: QuickCheckinWarningCode
  section: 'cash' | 'calibration' | 'card'
  targetKey: string
  message: string
}

export interface QuickCheckinCashPreviewItem {
  accountId: string
  currency: CurrencyCode
  changed: boolean
  priorTotalMinor: number
  priorFrozenMinor: number
  priorAvailableMinor: number
  observedTotalMinor: number
  frozenBalanceMinor: number
  /** Single-deduction available balance: observedTotalMinor - frozenBalanceMinor (NEVER deducted twice) */
  newAvailableMinor: number
  rawCashDeltaMinor: number
  availableDeltaMinor: number
  linkedCalibrationCashFlowMinor: number
  expectedPostCalibrationTotalMinor: number
  unexplainedGapMinor: number
}

export interface QuickCheckinCalibrationPreviewItem {
  assetId: string
  currency: CurrencyCode
  isDepositOrFixed: boolean
  changed: boolean
  priorBalanceMinor: number
  observedBalanceMinor: number
  balanceDeltaMinor: number
  priorPrincipalCostMinor: number
  principalDeltaMinor: number
  nextPrincipalCostMinor: number
  maturedInterestMinor: number
  /** Retained valuation change inside the asset itself (balanceDelta - principalDelta) */
  impliedValuationDeltaMinor: number
  /** Total period economic return (retained valuation change + cash-paid matured interest) */
  totalPeriodReturnMinor: number
  linkedCashAccountId: string | null
}

export interface QuickCheckinCardPreviewItem {
  cardId: string
  cycleKey: string
  currency: CurrencyCode
  changed: boolean
  hasFormalStatement: boolean
  priorBalanceCarriedMinor: number
  newChargesMinor: number
  formalStatementTotalMinor: number
  /** Own cycle formal principal only (excludes priorBalanceCarriedMinor to prevent cross-cycle double-count) */
  formalOwnCyclePrincipalMinor: number
  priorUnbilledMinor: number
  unbilledAmountMinor: number
  unbilledDeltaMinor: number
  unbilledIncludesPrepayment: boolean
  /** Formal statement total + post-statement unbilled (NEVER double-counts priorBalanceCarriedMinor or statementTotal) */
  combinedCycleExposureMinor: number
  /** Own cycle new charges + post-statement unbilled */
  ownCycleExposureMinor: number
}

export interface QuickCheckinPreviewResult {
  ok: boolean
  errors: QuickCheckinValidationError[]
  warnings: QuickCheckinWarning[]
  cashPreviews: QuickCheckinCashPreviewItem[]
  calibrationPreviews: QuickCheckinCalibrationPreviewItem[]
  cardPreviews: QuickCheckinCardPreviewItem[]
  unexplainedGapAccounts: Array<{
    accountId: string
    currency: CurrencyCode
    gapMinor: number
  }>
  changedCounts: {
    cash: number
    calibration: number
    card: number
    total: number
  }
}

/**
 * Pure validation and preview computation for a Quick Monthly Check-in batch:
 * 1. Enforces optimistic concurrency (`expectedGeneration === draft.baseGeneration`) and per-row baselines.
 * 2. Enforces cash invariants: `frozenBalanceMinor >= 0`, `frozenBalanceMinor <= observedTotalMinor`
 *    (when total >= 0), single frozen deduction (`available = total - frozen`), and unexplained gap
 *    accounting after linked calibration principal/interest cashflows.
 * 3. Enforces deposit/fixed-income principal vs matured-interest separation (`nextPrincipal >= 0`,
 *    `maturedInterest >= 0`).
 * 4. Enforces credit card formal statement equation (`priorBalanceCarried + newCharges === statementTotal`)
 *    and prevents unbilled estimates from double-counting formal billed statements.
 */
export function computeQuickCheckinPreview(
  draft: QuickCheckinDraft,
  input: QuickCheckinCommitInput
): QuickCheckinPreviewResult {
  const errors: QuickCheckinValidationError[] = []
  const warnings: QuickCheckinWarning[] = []
  const cashPreviews: QuickCheckinCashPreviewItem[] = []
  const calibrationPreviews: QuickCheckinCalibrationPreviewItem[] = []
  const cardPreviews: QuickCheckinCardPreviewItem[] = []
  const unexplainedGapAccounts: Array<{
    accountId: string
    currency: CurrencyCode
    gapMinor: number
  }> = []

  // 1. Global checks
  try {
    parseIsoDate(input.asOfDate)
  } catch {
    errors.push({
      code: 'INVALID_DATE',
      section: 'global',
      targetKey: 'asOfDate',
      message: tShared(getAppLocale(), 'ledger:checkinDate')
    })
  }

  if (!input.idempotencyKey || input.idempotencyKey.trim().length === 0) {
    errors.push({
      code: 'EMPTY_IDEMPOTENCY_KEY',
      section: 'global',
      targetKey: 'idempotencyKey',
      message: tShared(getAppLocale(), 'ledger:checkinId')
    })
  }

  if (input.expectedGeneration !== draft.baseGeneration) {
    errors.push({
      code: 'STALE_GENERATION',
      section: 'global',
      targetKey: 'expectedGeneration',
      message: tShared(getAppLocale(), 'ledger:checkinVersion')
    })
  }

  // Index draft items for O(1) lookup
  const cashDraftByKey = new Map(draft.cashItems.map((c) => [`${c.accountId}:${c.currency}`, c]))
  const calibDraftByAssetId = new Map(draft.calibrationItems.map((c) => [c.assetId, c]))
  const cardDraftByKey = new Map(draft.cardItems.map((c) => [`${c.cardId}:${c.cycleKey}`, c]))

  // 2. Process calibration updates FIRST so linked principal/interest cashflows can explain cash deltas
  const linkedCashFlowByKey = new Map<string, bigint>()
  const seenCalibAssetIds = new Set<string>()
  let calibrationChangedCount = 0

  for (const update of input.calibrationUpdates) {
    if (seenCalibAssetIds.has(update.assetId)) {
      errors.push({
        code: 'DUPLICATE_ITEM',
        section: 'calibration',
        targetKey: update.assetId,
        message: tShared(getAppLocale(), 'ledger:checkinDuplicateAsset')
      })
      continue
    }
    seenCalibAssetIds.add(update.assetId)

    const item = calibDraftByAssetId.get(update.assetId)
    if (!item) {
      errors.push({
        code: 'UNKNOWN_ITEM',
        section: 'calibration',
        targetKey: update.assetId,
        message: tShared(getAppLocale(), 'ledger:checkinUnknownAsset')
      })
      continue
    }

    if (update.expectedPriorBalanceMinor !== item.expectedPriorBalanceMinor) {
      errors.push({
        code: 'STALE_BASELINE',
        section: 'calibration',
        targetKey: update.assetId,
        message: tShared(getAppLocale(), 'ledger:checkinAssetChanged')
      })
      continue
    }

    const priorPrincipalCostMinor =
      item.lastPrincipalCostMinor ?? item.lastObservedBalanceMinor ?? item.expectedPriorBalanceMinor

    if (update.unchanged) {
      calibrationPreviews.push({
        assetId: item.assetId,
        currency: item.currency,
        isDepositOrFixed: item.isDepositOrFixed,
        changed: false,
        priorBalanceMinor: item.expectedPriorBalanceMinor,
        observedBalanceMinor: item.expectedPriorBalanceMinor,
        balanceDeltaMinor: 0,
        priorPrincipalCostMinor,
        principalDeltaMinor: 0,
        nextPrincipalCostMinor: priorPrincipalCostMinor,
        maturedInterestMinor: 0,
        impliedValuationDeltaMinor: 0,
        totalPeriodReturnMinor: 0,
        linkedCashAccountId: null
      })
      continue
    }

    let itemHasError = false
    const principalDeltaMinor = update.principalDeltaMinor ?? 0
    const maturedInterestMinor = update.maturedInterestMinor ?? 0

    if (!Number.isSafeInteger(update.observedBalanceMinor)) {
      errors.push({
        code: 'NEGATIVE_BALANCE',
        section: 'calibration',
        targetKey: item.assetId,
        message: tShared(getAppLocale(), 'ledger:checkinInteger')
      })
      itemHasError = true
    } else if (update.observedBalanceMinor < 0 && item.assetClass !== 'liability') {
      errors.push({
        code: 'NEGATIVE_BALANCE',
        section: 'calibration',
        targetKey: item.assetId,
        message: tShared(getAppLocale(), 'ledger:checkinNegativeAsset')
      })
      itemHasError = true
    }

    if (!Number.isSafeInteger(maturedInterestMinor) || maturedInterestMinor < 0) {
      errors.push({
        code: 'NEGATIVE_INTEREST',
        section: 'calibration',
        targetKey: item.assetId,
        message: tShared(getAppLocale(), 'ledger:checkinNegativeInterest')
      })
      itemHasError = true
    }

    const nextPrincipalBig = BigInt(priorPrincipalCostMinor) + BigInt(principalDeltaMinor)
    if (nextPrincipalBig < 0n) {
      errors.push({
        code: 'PRINCIPAL_BELOW_ZERO',
        section: 'calibration',
        targetKey: item.assetId,
        message: tShared(getAppLocale(), 'ledger:checkinPrincipal')
      })
      itemHasError = true
    }

    if (itemHasError) continue

    const nextPrincipalCostMinor = toSafeNumber(nextPrincipalBig, 'nextPrincipalCostMinor')
    const balanceDeltaMinor = toSafeNumber(
      BigInt(update.observedBalanceMinor) - BigInt(item.expectedPriorBalanceMinor),
      'balanceDeltaMinor'
    )
    const impliedValuationDeltaMinor = toSafeNumber(
      BigInt(balanceDeltaMinor) - BigInt(principalDeltaMinor),
      'impliedValuationDeltaMinor'
    )
    const linkedCashAccountId = update.linkedCashAccountId ?? null
    const totalPeriodReturnMinor = toSafeNumber(
      BigInt(impliedValuationDeltaMinor) + (linkedCashAccountId ? BigInt(maturedInterestMinor) : 0n),
      'totalPeriodReturnMinor'
    )

    if (item.isDepositOrFixed && update.observedBalanceMinor === 0 && nextPrincipalCostMinor > 0) {
      warnings.push({
        code: 'DEPOSIT_ZERO_WITH_REMAINING_PRINCIPAL',
        section: 'calibration',
        targetKey: item.assetId,
        message: tShared(getAppLocale(), 'ledger:checkinRedemption')
      })
    }

    if (maturedInterestMinor > 0 && !linkedCashAccountId) {
      warnings.push({
        code: 'INTEREST_WITHOUT_LINKED_CASH',
        section: 'calibration',
        targetKey: item.assetId,
        message: tShared(getAppLocale(), 'ledger:checkinMissingCash')
      })
    }

    if (linkedCashAccountId) {
      const cashKey = `${linkedCashAccountId}:${item.currency}`
      // Principal added to deposit leaves cash (-principalDelta); principal redeemed returns to cash (-negative = +);
      // matured interest paid out credits cash (+maturedInterest).
      const cashFlowDelta = BigInt(maturedInterestMinor) - BigInt(principalDeltaMinor)
      linkedCashFlowByKey.set(cashKey, (linkedCashFlowByKey.get(cashKey) ?? 0n) + cashFlowDelta)
    }

    calibrationChangedCount += 1
    calibrationPreviews.push({
      assetId: item.assetId,
      currency: item.currency,
      isDepositOrFixed: item.isDepositOrFixed,
      changed: true,
      priorBalanceMinor: item.expectedPriorBalanceMinor,
      observedBalanceMinor: update.observedBalanceMinor,
      balanceDeltaMinor,
      priorPrincipalCostMinor,
      principalDeltaMinor,
      nextPrincipalCostMinor,
      maturedInterestMinor,
      impliedValuationDeltaMinor,
      totalPeriodReturnMinor,
      linkedCashAccountId
    })
  }

  // 3. Process cash account updates (single frozen deduction, unexplained gap accounting)
  const seenCashKeys = new Set<string>()
  let cashChangedCount = 0

  for (const update of input.cashUpdates) {
    const key = `${update.accountId}:${update.currency}`
    if (seenCashKeys.has(key)) {
      errors.push({
        code: 'DUPLICATE_ITEM',
        section: 'cash',
        targetKey: key,
        message: tShared(getAppLocale(), 'ledger:checkinDuplicateCash')
      })
      continue
    }
    seenCashKeys.add(key)

    const item = cashDraftByKey.get(key)
    if (!item) {
      errors.push({
        code: 'UNKNOWN_ITEM',
        section: 'cash',
        targetKey: key,
        message: tShared(getAppLocale(), 'ledger:checkinUnknownCash')
      })
      continue
    }

    if (
      update.expectedPriorTotalMinor !== item.expectedPriorTotalMinor ||
      update.expectedPriorFrozenMinor !== item.expectedPriorFrozenMinor
    ) {
      errors.push({
        code: 'STALE_BASELINE',
        section: 'cash',
        targetKey: key,
        message: tShared(getAppLocale(), 'ledger:checkinCashChanged')
      })
      continue
    }

    const linkedCashFlowBig = linkedCashFlowByKey.get(key) ?? 0n
    const linkedCalibrationCashFlowMinor = toSafeNumber(
      linkedCashFlowBig,
      'linkedCalibrationCashFlowMinor'
    )
    const expectedPostCalibrationTotalMinor = toSafeNumber(
      BigInt(item.currentComputedTotalMinor) + linkedCashFlowBig,
      'expectedPostCalibrationTotalMinor'
    )

    if (update.unchanged) {
      const priorAvailableMinor = toSafeNumber(
        BigInt(item.currentComputedTotalMinor) - BigInt(item.lastFrozenMinor),
        'priorAvailableMinor'
      )
      cashPreviews.push({
        accountId: item.accountId,
        currency: item.currency,
        changed: false,
        priorTotalMinor: item.currentComputedTotalMinor,
        priorFrozenMinor: item.lastFrozenMinor,
        priorAvailableMinor,
        observedTotalMinor: item.currentComputedTotalMinor,
        frozenBalanceMinor: item.lastFrozenMinor,
        newAvailableMinor: priorAvailableMinor,
        rawCashDeltaMinor: 0,
        availableDeltaMinor: 0,
        linkedCalibrationCashFlowMinor,
        expectedPostCalibrationTotalMinor,
        unexplainedGapMinor: 0
      })
      continue
    }

    if (!Number.isSafeInteger(update.frozenBalanceMinor) || update.frozenBalanceMinor < 0) {
      errors.push({
        code: 'NEGATIVE_FROZEN',
        section: 'cash',
        targetKey: key,
        message: tShared(getAppLocale(), 'ledger:checkinNegativeFrozen')
      })
      continue
    }

    if (update.observedTotalMinor >= 0 && update.frozenBalanceMinor > update.observedTotalMinor) {
      errors.push({
        code: 'FROZEN_EXCEEDS_TOTAL',
        section: 'cash',
        targetKey: key,
        message: tShared(getAppLocale(), 'ledger:checkinFrozenLimit')
      })
      continue
    }

    // Frozen deducted ONCE: available = observedTotal - frozenBalance (NEVER double-deducted!)
    const newAvailableMinor = toSafeNumber(
      BigInt(update.observedTotalMinor) - BigInt(update.frozenBalanceMinor),
      'newAvailableMinor'
    )
    const rawCashDeltaMinor = toSafeNumber(
      BigInt(update.observedTotalMinor) - BigInt(item.currentComputedTotalMinor),
      'rawCashDeltaMinor'
    )
    const availableDeltaMinor = toSafeNumber(
      BigInt(newAvailableMinor) - BigInt(item.currentAvailableMinor),
      'availableDeltaMinor'
    )
    const unexplainedGapMinor = toSafeNumber(
      BigInt(update.observedTotalMinor) - BigInt(expectedPostCalibrationTotalMinor),
      'unexplainedGapMinor'
    )

    if (unexplainedGapMinor !== 0) {
      unexplainedGapAccounts.push({
        accountId: item.accountId,
        currency: item.currency,
        gapMinor: unexplainedGapMinor
      })
      warnings.push({
        code: 'UNEXPLAINED_CASH_GAP',
        section: 'cash',
        targetKey: key,
        message: tShared(getAppLocale(), 'ledger:checkinCashDelta')
      })
    }

    cashChangedCount += 1
    cashPreviews.push({
      accountId: item.accountId,
      currency: item.currency,
      changed: true,
      priorTotalMinor: item.currentComputedTotalMinor,
      priorFrozenMinor: item.lastFrozenMinor,
      priorAvailableMinor: item.currentAvailableMinor,
      observedTotalMinor: update.observedTotalMinor,
      frozenBalanceMinor: update.frozenBalanceMinor,
      newAvailableMinor,
      rawCashDeltaMinor,
      availableDeltaMinor,
      linkedCalibrationCashFlowMinor,
      expectedPostCalibrationTotalMinor,
      unexplainedGapMinor
    })
  }

  // 4. Process credit card unbilled updates (anti-double-count against formal billed statement)
  const seenCardKeys = new Set<string>()
  let cardChangedCount = 0

  for (const update of input.cardUpdates) {
    const key = `${update.cardId}:${update.cycleKey}`
    if (seenCardKeys.has(key)) {
      errors.push({
        code: 'DUPLICATE_ITEM',
        section: 'card',
        targetKey: key,
        message: tShared(getAppLocale(), 'ledger:checkinDuplicateCycle')
      })
      continue
    }
    seenCardKeys.add(key)

    const item = cardDraftByKey.get(key)
    if (!item) {
      errors.push({
        code: 'UNKNOWN_ITEM',
        section: 'card',
        targetKey: key,
        message: tShared(getAppLocale(), 'ledger:checkinMissingCycle')
      })
      continue
    }

    if (item.hasFormalStatement) {
      const expectedStmtTotal = toSafeNumber(
        BigInt(item.priorBalanceCarriedMinor) + BigInt(item.newChargesMinor),
        'expectedStmtTotal'
      )
      if (expectedStmtTotal !== item.statementTotalMinor) {
        errors.push({
          code: 'STATEMENT_TOTAL_MISMATCH',
          section: 'card',
          targetKey: key,
          message: tShared(getAppLocale(), 'ledger:checkinStatement')
        })
        continue
      }
    }

    if (update.expectedPriorUnbilledMinor !== item.currentUnbilledMinor) {
      errors.push({
        code: 'STALE_BASELINE',
        section: 'card',
        targetKey: key,
        message: tShared(getAppLocale(), 'ledger:checkinUnbilledChanged')
      })
      continue
    }

    const formalStatementTotalMinor = item.hasFormalStatement ? item.statementTotalMinor : 0
    const formalOwnCyclePrincipalMinor = item.hasFormalStatement ? item.newChargesMinor : 0

    if (update.unchanged) {
      cardPreviews.push({
        cardId: item.cardId,
        cycleKey: item.cycleKey,
        currency: item.currency,
        changed: false,
        hasFormalStatement: item.hasFormalStatement,
        priorBalanceCarriedMinor: item.priorBalanceCarriedMinor,
        newChargesMinor: item.newChargesMinor,
        formalStatementTotalMinor,
        formalOwnCyclePrincipalMinor,
        priorUnbilledMinor: item.currentUnbilledMinor,
        unbilledAmountMinor: item.currentUnbilledMinor,
        unbilledDeltaMinor: 0,
        unbilledIncludesPrepayment: item.unbilledIncludesPrepayment,
        combinedCycleExposureMinor: toSafeNumber(
          BigInt(formalStatementTotalMinor) + BigInt(item.currentUnbilledMinor),
          'combinedCycleExposureMinor'
        ),
        ownCycleExposureMinor: toSafeNumber(
          BigInt(formalOwnCyclePrincipalMinor) + BigInt(item.currentUnbilledMinor),
          'ownCycleExposureMinor'
        )
      })
      continue
    }

    if (!Number.isSafeInteger(update.unbilledAmountMinor) || update.unbilledAmountMinor < 0) {
      errors.push({
        code: 'NEGATIVE_UNBILLED',
        section: 'card',
        targetKey: key,
        message: tShared(getAppLocale(), 'ledger:checkinNegativeUnbilled')
      })
      continue
    }

    if (
      item.hasFormalStatement &&
      item.statementTotalMinor > 0 &&
      update.unbilledAmountMinor === item.statementTotalMinor
    ) {
      warnings.push({
        code: 'POSSIBLE_DOUBLE_COUNT_WITH_STATEMENT',
        section: 'card',
        targetKey: key,
        message: tShared(getAppLocale(), 'ledger:checkinDoubleCount')
      })
    }

    const unbilledDeltaMinor = toSafeNumber(
      BigInt(update.unbilledAmountMinor) - BigInt(item.currentUnbilledMinor),
      'unbilledDeltaMinor'
    )

    cardChangedCount += 1
    cardPreviews.push({
      cardId: item.cardId,
      cycleKey: item.cycleKey,
      currency: item.currency,
      changed: true,
      hasFormalStatement: item.hasFormalStatement,
      priorBalanceCarriedMinor: item.priorBalanceCarriedMinor,
      newChargesMinor: item.newChargesMinor,
      formalStatementTotalMinor,
      formalOwnCyclePrincipalMinor,
      priorUnbilledMinor: item.currentUnbilledMinor,
      unbilledAmountMinor: update.unbilledAmountMinor,
      unbilledDeltaMinor,
      unbilledIncludesPrepayment: update.unbilledIncludesPrepayment,
      combinedCycleExposureMinor: toSafeNumber(
        BigInt(formalStatementTotalMinor) + BigInt(update.unbilledAmountMinor),
        'combinedCycleExposureMinor'
      ),
      ownCycleExposureMinor: toSafeNumber(
        BigInt(formalOwnCyclePrincipalMinor) + BigInt(update.unbilledAmountMinor),
        'ownCycleExposureMinor'
      )
    })
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    cashPreviews,
    calibrationPreviews,
    cardPreviews,
    unexplainedGapAccounts,
    changedCounts: {
      cash: cashChangedCount,
      calibration: calibrationChangedCount,
      card: cardChangedCount,
      total: cashChangedCount + calibrationChangedCount + cardChangedCount
    }
  }
}
